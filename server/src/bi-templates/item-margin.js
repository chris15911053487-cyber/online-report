/**
 * 看板模板「单品毛利走势」：查询 + 图表 + 看板定义，由 scripts/install-bi-item-margin.js 安装到 bi_* 表。
 *
 * 口径（各查询共用 EVENTS，改这里就全改）：
 * - 收入 = 本币未税行金额，扣整单折扣。当月 = 当月发票 − 当月贷项 + 当月交货中至今未开票的部分（独立退货同理为负）。
 *   开票后这笔货从交货月移到开票月，不会算两遍，但以前月份的数会变
 * - 成本 = SAP 实际过账的库存成本（OINM.TransValue）：基于交货开的发票取原交货行的成本；直接开票取发票自己的出库；
 *   预留发票取后来交货的成本；不动库存的贷项（只退钱）没有成本
 * - 数量折算为库存单位；已取消的单据和取消单都不算；手工关闭、不会再开票的交货不计收入，成本照算
 * - 加权价来源由 src/cost-trace.js 逐笔推算库存流水（全部仓库合并，不含调拨）
 */
const TODAY_MONTH = '$thisMonth';
const END = "CAST(@endMonth + '-01' AS date)";
const FIRST = `DATEADD(MONTH, 1 - CAST(@months AS int), ${END})`;
const NEXT = `DATEADD(MONTH, 1, ${END})`;
const inWindow = (c) => `${c} >= ${FIRST} AND ${c} < ${NEXT}`;
const NO_ITEM = "N'(无物料编码)'";
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

const METRICS = [
  ['margin', '毛利'], ['margin_pct', '毛利率 %'], ['rev', '收入'], ['cost', '成本'], ['qty', '数量'], ['unit_price', '单位售价'], ['unit_cost', '单位成本'],
].map(([value, label]) => ({ value, label }));
const MONTH_OPTIONS = [3, 6, 12].map((n) => ({ value: n, label: `近 ${n} 个月` }));

const P_END = { name: 'endMonth', type: 'month', label: '截止月份', required: true, default: TODAY_MONTH };
const P_MONTHS = { name: 'months', type: 'number', label: '连续月数', required: true, default: 6, options: MONTH_OPTIONS };
/** 单据明细按一个月或整段看，月数不限于下拉的几档 */
const P_SPAN = { name: 'months', type: 'number', label: '连续月数', required: true, default: 6, min: 1, max: 12 };
const P_METRIC = { name: 'metric', type: 'string', label: '月份列显示', required: true, default: 'margin', options: METRICS };
const P_ITEM = { name: 'itemCode', type: 'string', label: '物料编码', required: true };

const attr = (column, label) => ({ column, label, role: 'attr' });
const dim = (column, label) => ({ column, label, role: 'dimension' });
const time = (column, label) => ({ column, label, role: 'time' });
const num = (column, label, format = 'number') => ({ column, label, role: 'measure', format });

const stockQty = (t) => `${t}.Quantity * ISNULL(NULLIF(${t}.NumPerMsr, 0), 1)`;
const netAmt = (h, l) => `${l}.LineTotal * (1 - ISNULL(${h}.DiscPrcnt, 0) / 100.0)`;

/** 销售事件：一行 = 一笔收入 / 成本。byItem = 只取 @itemCode */
function eventsCte(byItem) {
  const item = (t) => (byItem ? ` AND ${t}.ItemCode = @itemCode` : '');
  const used = (name, line, head, baseType) => `${name} AS (
  SELECT L.BaseEntry, L.BaseLine, SUM(${stockQty('L')}) AS Qty
  FROM ${line} L INNER JOIN ${head} H ON H.DocEntry = L.DocEntry
  WHERE L.BaseType = ${baseType} AND H.CANCELED = 'N'${item('L')}
  GROUP BY L.BaseEntry, L.BaseLine
)`;
  return `WITH Cst AS (
  SELECT M.TransType, M.CreatedBy AS DocEntry, M.DocLineNum AS LineNum, M.ItemCode, SUM(M.TransValue) AS Val,
    SUM(M.TransValue) / NULLIF(SUM(M.InQty - M.OutQty), 0) AS UnitCost
  FROM OINM M WHERE M.TransType IN (13, 14, 15, 16)${item('M')}
  GROUP BY M.TransType, M.CreatedBy, M.DocLineNum, M.ItemCode
), ${used('DlnInv', 'INV1', 'OINV', 15)}, ${used('RdnCrd', 'RIN1', 'ORIN', 16)}, DlnRet AS (
  SELECT L.BaseEntry, L.BaseLine, SUM(${stockQty('L')} - ISNULL(C.Qty, 0)) AS Qty
  FROM RDN1 L INNER JOIN ORDN H ON H.DocEntry = L.DocEntry
  LEFT JOIN RdnCrd C ON C.BaseEntry = L.DocEntry AND C.BaseLine = L.LineNum
  WHERE L.BaseType = 15 AND H.CANCELED = 'N'${item('L')}
  GROUP BY L.BaseEntry, L.BaseLine
), RsvCst AS (
  SELECT L.BaseEntry, L.BaseLine, SUM(C.Val) / NULLIF(SUM(-1.0 * ${stockQty('L')}), 0) AS UnitCost
  FROM DLN1 L INNER JOIN ODLN H ON H.DocEntry = L.DocEntry
  INNER JOIN Cst C ON C.TransType = 15 AND C.DocEntry = L.DocEntry AND C.LineNum = L.LineNum AND C.ItemCode = L.ItemCode
  WHERE L.BaseType = 13 AND H.CANCELED = 'N'
  GROUP BY L.BaseEntry, L.BaseLine
), Raw AS (
  SELECT N'应收发票' AS DocType, 1 AS Invoiced, H.DocNum, H.DocDate, L.ItemCode, H.CardCode, H.CardName, I.InvntItem, ${stockQty('L')} AS Qty, ${netAmt('H', 'L')} AS Rev,
    CASE WHEN I.InvntItem = 'Y' THEN CASE WHEN L.BaseType = 15 THEN ${stockQty('L')} * D.UnitCost WHEN H.isIns = 'Y' THEN ${stockQty('L')} * R.UnitCost ELSE -S.Val END END AS Cost
  FROM OINV H INNER JOIN INV1 L ON L.DocEntry = H.DocEntry
  LEFT JOIN OITM I ON I.ItemCode = L.ItemCode
  LEFT JOIN Cst D ON L.BaseType = 15 AND D.TransType = 15 AND D.DocEntry = L.BaseEntry AND D.LineNum = L.BaseLine AND D.ItemCode = L.ItemCode
  LEFT JOIN Cst S ON S.TransType = 13 AND S.DocEntry = L.DocEntry AND S.LineNum = L.LineNum AND S.ItemCode = L.ItemCode
  LEFT JOIN RsvCst R ON R.BaseEntry = L.DocEntry AND R.BaseLine = L.LineNum
  WHERE H.CANCELED = 'N' AND ${inWindow('H.DocDate')}${item('L')}
  UNION ALL
  SELECT N'应收贷项', 1, H.DocNum, H.DocDate, L.ItemCode, H.CardCode, H.CardName, CASE WHEN L.BaseType = 16 OR S.Val IS NOT NULL THEN I.InvntItem END,
    CASE WHEN L.BaseType = 16 OR S.Val IS NOT NULL THEN -${stockQty('L')} ELSE 0 END, -${netAmt('H', 'L')},
    CASE WHEN L.BaseType = 16 THEN -${stockQty('L')} * D.UnitCost ELSE -S.Val END
  FROM ORIN H INNER JOIN RIN1 L ON L.DocEntry = H.DocEntry
  LEFT JOIN OITM I ON I.ItemCode = L.ItemCode
  LEFT JOIN Cst D ON L.BaseType = 16 AND D.TransType = 16 AND D.DocEntry = L.BaseEntry AND D.LineNum = L.BaseLine AND D.ItemCode = L.ItemCode
  LEFT JOIN Cst S ON S.TransType = 14 AND S.DocEntry = L.DocEntry AND S.LineNum = L.LineNum AND S.ItemCode = L.ItemCode
  WHERE H.CANCELED = 'N' AND ${inWindow('H.DocDate')}${item('L')}
  UNION ALL
  SELECT N'交货未开票', 0, H.DocNum, H.DocDate, L.ItemCode, H.CardCode, H.CardName, I.InvntItem, O.OpenQty,
    CASE WHEN L.LineStatus = 'C' AND O.OpenQty > 0 THEN 0 ELSE O.OpenQty * ${netAmt('H', 'L')} / NULLIF(${stockQty('L')}, 0) END, O.OpenQty * D.UnitCost
  FROM ODLN H INNER JOIN DLN1 L ON L.DocEntry = H.DocEntry
  INNER JOIN OITM I ON I.ItemCode = L.ItemCode AND I.InvntItem = 'Y'
  LEFT JOIN DlnInv V ON V.BaseEntry = L.DocEntry AND V.BaseLine = L.LineNum
  LEFT JOIN DlnRet T ON T.BaseEntry = L.DocEntry AND T.BaseLine = L.LineNum
  LEFT JOIN Cst D ON D.TransType = 15 AND D.DocEntry = L.DocEntry AND D.LineNum = L.LineNum AND D.ItemCode = L.ItemCode
  CROSS APPLY (SELECT ${stockQty('L')} - ISNULL(V.Qty, 0) - ISNULL(T.Qty, 0) AS OpenQty) O
  WHERE H.CANCELED = 'N' AND ISNULL(L.BaseType, -1) <> 13 AND ABS(O.OpenQty) > 0.000001 AND ${inWindow('H.DocDate')}${item('L')}
  UNION ALL
  SELECT N'退货未贷项', 0, H.DocNum, H.DocDate, L.ItemCode, H.CardCode, H.CardName, I.InvntItem, -O.OpenQty, -O.OpenQty * ${netAmt('H', 'L')} / NULLIF(${stockQty('L')}, 0), -O.OpenQty * D.UnitCost
  FROM ORDN H INNER JOIN RDN1 L ON L.DocEntry = H.DocEntry
  INNER JOIN OITM I ON I.ItemCode = L.ItemCode AND I.InvntItem = 'Y'
  LEFT JOIN RdnCrd V ON V.BaseEntry = L.DocEntry AND V.BaseLine = L.LineNum
  LEFT JOIN Cst D ON D.TransType = 16 AND D.DocEntry = L.DocEntry AND D.LineNum = L.LineNum AND D.ItemCode = L.ItemCode
  CROSS APPLY (SELECT ${stockQty('L')} - ISNULL(V.Qty, 0) AS OpenQty) O
  WHERE H.CANCELED = 'N' AND ISNULL(L.BaseType, -1) <> 15 AND ABS(O.OpenQty) > 0.000001 AND ${inWindow('H.DocDate')}${item('L')}
), Ev AS (
  SELECT R.DocType, R.Invoiced, R.DocNum, R.DocDate, ISNULL(R.ItemCode, ${NO_ITEM}) AS ItemCode, R.CardCode, R.CardName,
    CAST(ISNULL(R.Qty, 0) AS DECIMAL(28, 6)) AS Qty, CAST(ISNULL(R.Rev, 0) AS DECIMAL(28, 6)) AS Rev, CAST(ISNULL(R.Cost, 0) AS DECIMAL(28, 6)) AS Cost,
    CASE WHEN R.InvntItem = 'Y' AND R.Qty <> 0 AND ISNULL(R.Cost, 0) = 0 THEN 1 ELSE 0 END AS NoCost
  FROM Raw R
)`;
}

const TOTALS = `SUM(E.Qty) AS Qty, SUM(E.Rev) AS Rev, SUM(E.Cost) AS Cost, SUM(E.Rev - E.Cost) AS Margin,
  SUM(E.Rev - E.Cost) / NULLIF(SUM(E.Rev), 0) AS MarginPct, SUM(CASE WHEN E.Invoiced = 0 THEN E.Rev ELSE 0 END) AS AccRev, SUM(E.NoCost) AS NoCost`;
const UNITS = 'SUM(E.Rev) / NULLIF(SUM(E.Qty), 0) AS UnitPrice, SUM(E.Cost) / NULLIF(SUM(E.Qty), 0) AS UnitCost';
const MARGIN_NOTE = '收入 = 本币未税、扣整单折扣，含当月交货至今未开票的部分（开票后移到开票月，往月数字会变）；成本 = SAP 过账的库存成本；毛利率 = 毛利 ÷ 收入。不含已取消的单据；手工关闭的未开票交货不计收入、成本照算。';
const MEASURES = [num('Qty', '数量'), num('Rev', '收入', 'money'), num('Cost', '成本', 'money'), num('Margin', '毛利', 'money'), num('MarginPct', '毛利率', 'percent')];
const EXTRA = [num('AccRev', '其中未开票收入', 'money'), num('NoCost', '没有成本的行数', 'integer')];
const UNIT_COLS = [num('UnitPrice', '单位售价', 'price'), num('UnitCost', '单位成本', 'price')];

const summarySql = (byItem) => `${eventsCte(byItem)}
SELECT ${TOTALS}${byItem ? `, ${UNITS}` : ''},
  CASE WHEN SUM(E.NoCost) > 0 THEN N'有 ' + CONVERT(nvarchar(20), SUM(E.NoCost)) + N' 行没有成本，毛利偏高' ELSE N'' END AS CostText,
  N'其中未开票 ' + CONVERT(nvarchar(40), CAST(SUM(CASE WHEN E.Invoiced = 0 THEN E.Rev ELSE 0 END) AS money), 1) AS RevText
FROM Ev E HAVING COUNT(*) > 0`;

const monthlySql = (byItem) => `${eventsCte(byItem)}, Mon AS (
  SELECT DATEADD(MONTH, N.n, ${FIRST}) AS D FROM (VALUES (0), (1), (2), (3), (4), (5), (6), (7), (8), (9), (10), (11)) AS N(n) WHERE N.n < @months
)
SELECT CONVERT(char(7), M.D, 120) AS SaleMonth, ${TOTALS}${byItem ? `, ${UNITS}` : ''}
FROM Mon M LEFT JOIN Ev E ON E.DocDate >= M.D AND E.DocDate < DATEADD(MONTH, 1, M.D)
GROUP BY M.D ORDER BY M.D`;

const trendSql = MONTHS.map((k) => {
  const v = `ISNULL(CONVERT(nvarchar(40), CAST(P.M${k} AS DECIMAL(28, 4))), N'')`;
  return k === 1 ? v : `CASE WHEN @months >= ${k} THEN N',' + ${v} ELSE N'' END`;
}).join(' + ');

/** 库存流水：相邻的普通出库合并成一行（不影响结果，行数少很多）；顺序 = 过账先后 */
const flowSql = (compute) => `WITH F AS (
  SELECT M.TransNum, M.TransType, CONVERT(char(10), M.DocDate, 120) AS DocDate, CONVERT(nvarchar(50), M.BASE_REF) AS DocNum, M.CardName AS Party,
    M.CreatedBy, M.DocLineNum, M.InQty, M.OutQty, M.TransValue,
    CASE WHEN M.TransType IN (13, 15, 60) AND M.OutQty > 0 THEN 1 ELSE 0 END AS IsOut
  FROM OINM M WHERE M.ItemCode = @itemCode AND M.TransType <> 67 AND M.DocDate < ${NEXT}
), G AS (
  SELECT F.*, ROW_NUMBER() OVER (ORDER BY F.TransNum) - ROW_NUMBER() OVER (PARTITION BY F.IsOut ORDER BY F.TransNum) AS Grp FROM F
), X AS (
  SELECT MIN(G.TransNum) AS TransNum, MIN(G.TransType) AS TransType, MIN(G.DocDate) AS DocDate, N'' AS DocNum, N'' AS Party, N'' AS WorkOrder,
    SUM(G.InQty) AS InQty, SUM(G.OutQty) AS OutQty, SUM(G.TransValue) AS TransValue
  FROM G WHERE G.IsOut = 1 GROUP BY G.Grp
  UNION ALL
  SELECT G.TransNum, G.TransType, G.DocDate, G.DocNum, G.Party, W.WorkOrder, G.InQty, G.OutQty, G.TransValue
  FROM G OUTER APPLY (
    SELECT TOP 1 CONVERT(nvarchar(50), O.DocNum) AS WorkOrder FROM IGN1 L INNER JOIN OWOR O ON O.DocEntry = L.BaseEntry
    WHERE G.TransType = 59 AND L.DocEntry = G.CreatedBy AND L.LineNum = G.DocLineNum AND L.BaseType = 202
  ) W
  WHERE G.IsOut = 0
)
SELECT X.TransType, X.DocDate, X.DocNum, X.Party, X.WorkOrder, X.InQty, X.OutQty, X.TransValue, I.EvalSystem, I.AvgPrice AS SapAvg
FROM X INNER JOIN OITM I ON I.ItemCode = @itemCode
ORDER BY X.TransNum${compute ? `\n-- @compute ${compute}` : ''}`;
const FLOW_NOTE = '按库存流水逐笔推算，全部仓库合并，不含仓库间调拨；加权价 = 结存金额 ÷ 结存数量。';

const queries = [
  {
    queryKey: 'margin_summary', label: '销售毛利合计', description: '近几个月全部物料的收入、成本、毛利和毛利率合计',
    sqlText: summarySql(false), params: [P_END, P_MONTHS],
    columns: [...MEASURES, ...EXTRA, attr('CostText', '成本提示'), attr('RevText', '未开票说明')],
    caliberNote: MARGIN_NOTE, sampleQuestions: ['近 6 个月总共赚了多少毛利？'],
  },
  {
    queryKey: 'margin_monthly', label: '销售毛利逐月', description: '全部物料每个月的收入、成本、毛利和毛利率',
    sqlText: monthlySql(false), params: [P_END, P_MONTHS],
    columns: [time('SaleMonth', '月份'), ...MEASURES, ...EXTRA],
    caliberNote: MARGIN_NOTE, sampleQuestions: ['最近半年毛利率是升还是降？'],
  },
  {
    queryKey: 'margin_items', label: '单品毛利', description: '每个物料近几个月的收入、成本、毛利、毛利率、单位售价、单位成本，以及选定指标的逐月数值',
    sqlText: `${eventsCte(false)}, A AS (
  SELECT E.ItemCode, DATEDIFF(MONTH, ${FIRST}, E.DocDate) + 1 AS Idx, SUM(E.Qty) AS Qty, SUM(E.Rev) AS Rev, SUM(E.Cost) AS Cost
  FROM Ev E GROUP BY E.ItemCode, DATEDIFF(MONTH, ${FIRST}, E.DocDate) + 1
), V AS (
  SELECT A.ItemCode, A.Idx, CASE @metric WHEN 'rev' THEN A.Rev WHEN 'cost' THEN A.Cost WHEN 'qty' THEN A.Qty
    WHEN 'margin_pct' THEN (A.Rev - A.Cost) * 100.0 / NULLIF(A.Rev, 0) WHEN 'unit_price' THEN A.Rev / NULLIF(A.Qty, 0)
    WHEN 'unit_cost' THEN A.Cost / NULLIF(A.Qty, 0) ELSE A.Rev - A.Cost END AS Val
  FROM A
), P AS (
  SELECT V.ItemCode, ${MONTHS.map((k) => `MAX(CASE WHEN V.Idx = ${k} THEN V.Val END) AS M${k}`).join(', ')}
  FROM V GROUP BY V.ItemCode
), T AS (
  SELECT E.ItemCode, ${TOTALS}, ${UNITS} FROM Ev E GROUP BY E.ItemCode
)
SELECT T.ItemCode, ISNULL(I.ItemName, N'服务 / 费用类') AS ItemName, G.ItmsGrpNam AS GroupName, I.InvntryUom AS Uom,
  ${trendSql} AS Trend,
  T.Qty, T.Rev, T.Cost, T.Margin, T.MarginPct, T.UnitPrice, T.UnitCost, T.AccRev, T.NoCost,
  ${MONTHS.map((k) => `P.M${k}`).join(', ')},
  ${MONTHS.map((k) => `CASE WHEN @months >= ${k} THEN CONVERT(char(7), DATEADD(MONTH, ${k - 1}, ${FIRST}), 120) END AS L${k}`).join(', ')}
FROM T INNER JOIN P ON P.ItemCode = T.ItemCode
LEFT JOIN OITM I ON I.ItemCode = T.ItemCode
LEFT JOIN OITB G ON G.ItmsGrpCod = I.ItmsGrpCod
ORDER BY T.Margin DESC, T.ItemCode`,
    params: [P_END, P_MONTHS, P_METRIC],
    columns: [
      attr('ItemCode', '物料编码'), dim('ItemName', '物料名称'), dim('GroupName', '物料组'), attr('Uom', '单位'), attr('Trend', '走势'),
      ...MEASURES, ...UNIT_COLS, ...EXTRA,
      ...MONTHS.map((k) => num(`M${k}`, `第 ${k} 个月`)), ...MONTHS.map((k) => attr(`L${k}`, `第 ${k} 个月是哪月`)),
    ],
    caliberNote: `${MARGIN_NOTE} M1～M12 是选定指标从最早到最晚的逐月数值，对应月份在 L1～L12。`,
    sampleQuestions: ['近 6 个月哪些物料毛利最高？', '哪些物料在亏本卖？'],
  },
  {
    queryKey: 'item_margin_summary', label: '单个物料毛利合计', description: '某个物料近几个月的收入、成本、毛利、单位售价和单位成本',
    sqlText: summarySql(true), params: [P_ITEM, P_END, P_MONTHS],
    columns: [...MEASURES, ...UNIT_COLS, ...EXTRA, attr('CostText', '成本提示'), attr('RevText', '未开票说明')],
    caliberNote: MARGIN_NOTE, sampleQuestions: ['Y01-002 近半年毛利多少？'],
  },
  {
    queryKey: 'item_margin_monthly', label: '单个物料毛利逐月', description: '某个物料每个月的数量、收入、成本、毛利、毛利率、单位售价和单位成本',
    sqlText: monthlySql(true), params: [P_ITEM, P_END, P_MONTHS],
    columns: [time('SaleMonth', '月份'), ...MEASURES, ...UNIT_COLS, ...EXTRA],
    caliberNote: MARGIN_NOTE, sampleQuestions: ['Y01-002 的单位成本是哪个月涨上去的？'],
  },
  {
    queryKey: 'item_sale_lines', label: '单个物料销售单据', description: '某个物料的发票、贷项、未开票交货和退货逐行，含单价、成本和毛利',
    sqlText: `${eventsCte(true)}
SELECT CONVERT(char(10), E.DocDate, 120) AS DocDate, E.DocType, E.DocNum, E.CardName, E.Qty, E.Rev, E.Cost, E.Rev - E.Cost AS Margin,
  (E.Rev - E.Cost) / NULLIF(E.Rev, 0) AS MarginPct, E.Rev / NULLIF(E.Qty, 0) AS UnitPrice, E.Cost / NULLIF(E.Qty, 0) AS UnitCost
FROM Ev E ORDER BY E.DocDate DESC, E.DocNum DESC`,
    params: [P_ITEM, P_END, P_SPAN],
    columns: [time('DocDate', '日期'), dim('DocType', '单据'), attr('DocNum', '单号'), dim('CardName', '客户'), ...MEASURES, ...UNIT_COLS],
    caliberNote: MARGIN_NOTE, sampleQuestions: ['Y01-002 卖给哪些客户，单价各是多少？'],
  },
  {
    queryKey: 'item_cost_now', label: '物料加权价', description: '某个物料截止月底的加权价、结存数量和金额、最近入库价',
    sqlText: flowSql('cost-summary'), params: [P_ITEM, P_END],
    columns: [
      num('AvgPrice', '加权价', 'price'), num('Qty', '结存数量'), num('Amount', '结存金额', 'money'), num('SapAvg', 'SAP 现在的物料成本', 'price'),
      dim('Method', '计价方法'), num('LastPrice', '最近入库价', 'price'), attr('NowText', '说明'),
    ],
    caliberNote: FLOW_NOTE, sampleQuestions: ['Y01-002 现在的加权价是多少？'],
  },
  {
    queryKey: 'item_cost_lines', label: '加权价变动过程', description: '某个物料每笔入库、到岸成本、发票价差、重估前后的加权价，看哪张单把价格拉高或拉低',
    sqlText: flowSql('cost-lines'), params: [P_ITEM, P_END, P_MONTHS],
    columns: [
      time('DocDate', '日期'), dim('SourceType', '来源'), attr('DocNum', '单号'), dim('Party', '供应商 / 来源'), num('Qty', '数量'), num('UnitPrice', '单价', 'price'),
      num('Amount', '金额', 'money'), num('QtyAfter', '之后结存'), num('AvgBefore', '之前加权价', 'price'), num('AvgAfter', '之后加权价', 'price'), num('AvgChange', '加权价变化', 'price'),
    ],
    caliberNote: `${FLOW_NOTE} 普通出库不改变加权价，不列出；所选月份以前的合成一行「期初结存」。`, sampleQuestions: ['Y01-002 的加权价是被哪张收货单拉高的？'],
  },
  {
    queryKey: 'item_cost_sources', label: '加权价构成（推算）', description: '某个物料截止月底的加权价由哪些入库单构成，各占多少',
    sqlText: flowSql('cost-sources'), params: [P_ITEM, P_END],
    columns: [
      dim('SourceType', '来源'), attr('DocNum', '单号'), time('DocDate', '日期'), dim('Party', '供应商 / 来源'), num('RemainQty', '推算剩余数量'), num('UnitPrice', '单价', 'price'),
      num('Amount', '金额', 'money'), num('QtyShare', '数量占比', 'percent'), num('Contribution', '对加权价的贡献', 'price'),
    ],
    caliberNote: `${FLOW_NOTE} 移动平均不记录出的是哪一批，这里按每次出库各来源同比例减少推算；各来源的贡献相加 = 加权价。`,
    sampleQuestions: ['Y01-002 的加权价由哪些入库单构成？'],
  },
].map((q) => ({ cacheSecs: 300, roles: [], enabled: true, ...q }));

const kpi = (chartKey, label, queryKey, value, labelCol) => ({
  chartKey, label, type: 'kpi', queryKey, encoding: { value, ...(labelCol ? { label: labelCol } : {}) }, size: { w: 3, h: 1 },
});
const moneyChart = (chartKey, label, queryKey) => ({
  chartKey, label, type: 'bar', queryKey, encoding: { dimension: 'SaleMonth', values: ['Rev', 'Cost', 'Margin'] }, size: { w: 6, h: 2 },
});

const ALL = '全部物料';
const ONE = '单品明细';
const allCharts = [
  kpi('margin_kpi_rev', '收入', 'margin_summary', 'Rev', 'RevText'),
  kpi('margin_kpi_cost', '成本', 'margin_summary', 'Cost', 'CostText'),
  kpi('margin_kpi_margin', '毛利', 'margin_summary', 'Margin'),
  kpi('margin_kpi_pct', '毛利率', 'margin_summary', 'MarginPct'),
  moneyChart('margin_month_amount', '收入 / 成本 / 毛利', 'margin_monthly'),
  { chartKey: 'margin_month_pct', label: '毛利率走势', type: 'line', queryKey: 'margin_monthly', encoding: { dimension: 'SaleMonth', value: 'MarginPct' }, size: { w: 6, h: 2 } },
  {
    chartKey: 'margin_items', label: '单品毛利', subtitle: '点一行看这个物料的逐月明细和加权价来源；月份列和走势显示上方选的指标', type: 'table', queryKey: 'margin_items',
    encoding: {
      columns: [
        'ItemCode', 'ItemName', { column: 'Trend', format: 'spark' }, 'Rev', 'Cost', 'Margin', 'MarginPct', 'Qty', 'UnitPrice', 'UnitCost',
        ...MONTHS.map((k) => ({ column: `M${k}`, labelColumn: `L${k}` })), 'NoCost',
      ],
      searchable: true, selectFilter: { filter: 'itemCode', column: 'ItemCode', tab: ONE },
    },
    size: { w: 12, h: 4 },
  },
];
const oneCharts = [
  kpi('item_kpi_margin', '毛利', 'item_margin_summary', 'Margin', 'RevText'),
  kpi('item_kpi_price', '单位售价', 'item_margin_summary', 'UnitPrice'),
  kpi('item_kpi_cost', '单位成本（已售）', 'item_margin_summary', 'UnitCost', 'CostText'),
  kpi('item_kpi_avg', '月底加权价', 'item_cost_now', 'AvgPrice', 'NowText'),
  moneyChart('item_month_amount', '收入 / 成本 / 毛利', 'item_margin_monthly'),
  { chartKey: 'item_month_unit', label: '单位售价与单位成本', type: 'line', queryKey: 'item_margin_monthly', encoding: { dimension: 'SaleMonth', values: ['UnitPrice', 'UnitCost'] }, size: { w: 6, h: 2 } },
  {
    chartKey: 'item_month_table', label: '逐月明细', subtitle: '点一行看当月的单据', type: 'table', queryKey: 'item_margin_monthly',
    encoding: { columns: ['SaleMonth', 'Qty', 'Rev', 'AccRev', 'Cost', 'Margin', 'MarginPct', 'UnitPrice', 'UnitCost'] },
    drill: [{
      queryKey: 'item_sale_lines', label: '销售单据', type: 'table', bind: { endMonth: 'SaleMonth' }, params: { months: 1 },
      encoding: { columns: ['DocDate', 'DocType', 'DocNum', 'CardName', 'Qty', 'UnitPrice', 'UnitCost', 'Rev', 'Cost', 'Margin', 'MarginPct'] },
    }],
    size: { w: 12, h: 2 },
  },
  {
    chartKey: 'item_cost_sources', label: '加权价由哪些单子构成（推算）', subtitle: '贡献相加 = 月底加权价；出库按各来源同比例减少推算', type: 'table', queryKey: 'item_cost_sources',
    encoding: { columns: ['SourceType', 'DocNum', 'DocDate', 'Party', 'RemainQty', 'UnitPrice', 'QtyShare', 'Contribution'], sumMode: 'row', sumColumns: ['RemainQty', 'Contribution'] },
    size: { w: 12, h: 3 },
  },
  {
    chartKey: 'item_cost_lines', label: '加权价变动过程', subtitle: '每笔入库前后的加权价，新的在前', type: 'table', queryKey: 'item_cost_lines',
    encoding: { columns: ['DocDate', 'SourceType', 'DocNum', 'Party', 'Qty', 'UnitPrice', 'Amount', 'QtyAfter', 'AvgBefore', 'AvgAfter', 'AvgChange'], deltaColumns: ['AvgChange'], trend: 'up-bad' },
    size: { w: 12, h: 4 },
  },
];
const charts = [...allCharts, ...oneCharts];

function buildDashboard() {
  return {
    dashboardKey: 'item_margin',
    label: '单品毛利走势',
    description: '每个物料近几个月的收入、成本、毛利；点一个物料看单位成本和加权价由哪些入库单来',
    filters: [
      { name: 'endMonth', label: '截止月份', type: 'month', default: TODAY_MONTH },
      { name: 'months', label: '连续月数', type: 'select', default: 6, options: MONTH_OPTIONS },
      { name: 'metric', label: '月份列显示', type: 'select', default: 'margin', options: METRICS },
      { name: 'itemCode', label: '单品（物料编码）', type: 'string' },
    ],
    cards: [...allCharts.map((c) => ({ chartKey: c.chartKey, tab: ALL })), ...oneCharts.map((c) => ({ chartKey: c.chartKey, tab: ONE }))],
    homeRoles: ['admin'],
    homeSort: 60,
    enabled: true,
  };
}

// 独立页面「单品毛利分析」（src/item-margin.js）共用同一套取数，保证两边口径一致
module.exports = { queries, charts, buildDashboard, eventsCte, flowSql, FIRST, NEXT, NO_ITEM, P_END, P_ITEM };
