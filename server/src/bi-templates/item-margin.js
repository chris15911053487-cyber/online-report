/**
 * 看板模板「单品毛利走势」：查询 + 图表 + 看板定义，由 scripts/install-bi-item-margin.js 安装到 bi_* 表。
 *
 * 口径（各查询共用 EVENTS，改这里就全改）：
 * - 收入 = 本币未税行金额，扣整单折扣。当月 = 当月发票 − 当月贷项 + 当月交货中至今未开票的部分（独立退货同理为负）。
 *   开票后这笔货从交货月移到开票月，不会算两遍，但以前月份的数会变
 * - 成本 = SAP 实际过账的库存成本（OINM.TransValue）：基于交货开的发票取原交货行的成本；直接开票取发票自己的出库；
 *   预留发票取后来交货的成本；不动库存的贷项（只退钱）没有成本
 * - 数量折算为库存单位；已取消的单据和取消单都不算；手工关闭、不会再开票的交货不计收入，成本照算
 * - 没有销售的物料也列（范围 scope）：期内有库存流水，或期末有结存。收入、成本、毛利为空，只有结存和加权价
 * - 期末结存、各月月底加权价（stockCte）与下面的 cost-trace.js 同一口径
 * - 月底加权价由 src/cost-trace.js 累加库存流水（全部仓库合并，不含调拨）；库存审计见 src/stock-audit.js（含调拨，可选仓库）
 */
const { auditSql } = require('../stock-audit');

const TODAY_MONTH = '$thisMonth';
const END = "CAST(@endMonth + '-01' AS date)";
const FIRST = `DATEADD(MONTH, 1 - CAST(@months AS int), ${END})`;
const NEXT = `DATEADD(MONTH, 1, ${END})`;
const inWindow = (c) => `${c} >= ${FIRST} AND ${c} < ${NEXT}`;
const NO_ITEM = "N'(无物料编码)'";
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

const METRICS = [
  ['margin', '毛利'], ['margin_pct', '毛利率 %'], ['rev', '收入'], ['cost', '成本'], ['qty', '数量'], ['unit_price', '单位售价'], ['unit_cost', '单位成本'], ['avg_cost', '月底加权价'],
].map(([value, label]) => ({ value, label }));
const MONTH_OPTIONS = [3, 6, 12].map((n) => ({ value: n, label: `近 ${n} 个月` }));

const P_END = { name: 'endMonth', type: 'month', label: '截止月份', required: true, default: TODAY_MONTH };
const P_MONTHS = { name: 'months', type: 'number', label: '连续月数', required: true, default: 6, options: MONTH_OPTIONS };
/** 单据明细按一个月或整段看，月数不限于下拉的几档 */
const P_SPAN = { name: 'months', type: 'number', label: '连续月数', required: true, default: 6, min: 1, max: 12 };
const P_METRIC = { name: 'metric', type: 'string', label: '月份列显示', required: true, default: 'margin', options: METRICS };
const P_ITEM = { name: 'itemCode', type: 'string', label: '物料编码', required: true };
const SCOPES = [['all', '全部'], ['sold', '只看有销售'], ['unsold', '只看没销售']].map(([value, label]) => ({ value, label }));
const P_SCOPE = { name: 'scope', type: 'string', label: '物料范围', required: true, default: 'all', options: SCOPES };
const GROUP_OPTIONS = { queryKey: 'margin_item_groups', valueColumn: 'GroupCode', labelColumn: 'GroupName' };
const P_GROUP = { name: 'itemGroup', type: 'number', label: '物料组', required: false, optionsQuery: GROUP_OPTIONS };
const WHS_OPTIONS = { queryKey: 'audit_warehouses', valueColumn: 'WhsCode', labelColumn: 'WhsName' };
const P_WHS = { name: 'whs', type: 'string', label: '仓库', required: false, optionsQuery: WHS_OPTIONS };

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
  SELECT CASE WHEN L.BaseType = 16 OR S.Val IS NOT NULL THEN N'退货（应收贷项）' ELSE N'仅退款（应收贷项）' END, 1, H.DocNum, H.DocDate, L.ItemCode, H.CardCode, H.CardName, CASE WHEN L.BaseType = 16 OR S.Val IS NOT NULL THEN I.InvntItem END,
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

/** 期末有结存：数量不为 0，或还挂着金额 */
const hasStock = (q, v) => `(ABS(${q}) > 0.000001 OR ABS(${v}) >= 0.01)`;
/**
 * 库存（全部仓库合并，不含调拨）：
 *   SB = 物料 × 月份的净变动，Idx 0 = 首月以前合计，1 = 首月；累加到第 k 月就是当月月底的结存
 *   LI = 截止月底以前最近一笔入库（采购收货 / 采购发票 / 收货、生产入库，同 cost-trace.js 的 INBOUND）
 */
const STOCK_IDX = `CASE WHEN M.DocDate < ${FIRST} THEN 0 ELSE DATEDIFF(MONTH, ${FIRST}, M.DocDate) + 1 END`;
const stockCte = () => `SB AS (
  SELECT M.ItemCode, ${STOCK_IDX} AS Idx, SUM(M.InQty - M.OutQty) AS Qty, SUM(M.TransValue) AS Val
  FROM OINM M WHERE M.TransType <> 67 AND M.DocDate < ${NEXT}
  GROUP BY M.ItemCode, ${STOCK_IDX}
), LI AS (
  SELECT X.ItemCode, CONVERT(char(10), X.DocDate, 120) AS LastDate, X.TransValue / (X.InQty - X.OutQty) AS LastPrice
  FROM (
    SELECT M.ItemCode, M.DocDate, M.InQty, M.OutQty, M.TransValue, ROW_NUMBER() OVER (PARTITION BY M.ItemCode ORDER BY M.TransNum DESC) AS Rn
    FROM OINM M WHERE M.TransType IN (18, 20, 59) AND M.InQty - M.OutQty > 0.000001 AND M.DocDate < ${NEXT}
  ) X WHERE X.Rn = 1
)`;
/** 物料组条件（E = 销售事件）；选了物料组就不含没有物料编码的行 */
const IN_GROUP = '(@itemGroup IS NULL OR EXISTS (SELECT 1 FROM OITM GI WHERE GI.ItemCode = E.ItemCode AND GI.ItmsGrpCod = @itemGroup))';

const TOTALS = `SUM(E.Qty) AS Qty, SUM(E.Rev) AS Rev, SUM(E.Cost) AS Cost, SUM(E.Rev - E.Cost) AS Margin,
  SUM(E.Rev - E.Cost) / CASE WHEN SUM(E.Rev) > 0 THEN SUM(E.Rev) END AS MarginPct, SUM(CASE WHEN E.Invoiced = 0 THEN E.Rev ELSE 0 END) AS AccRev, SUM(E.NoCost) AS NoCost`;
/** 单位售价、单位成本只算卖出的行：混进退货时，退的那批成本不同会把平均值拉歪（净数量很小时尤其离谱） */
const sold = (c) => `SUM(CASE WHEN E.Qty > 0 THEN E.${c} ELSE 0 END)`;
const UNITS = `${sold('Rev')} / NULLIF(${sold('Qty')}, 0) AS UnitPrice, ${sold('Cost')} / NULLIF(${sold('Qty')}, 0) AS UnitCost`;
const MARGIN_NOTE = '收入 = 本币未税、扣整单折扣，含当月交货至今未开票的部分（开票后移到开票月，往月数字会变）；成本 = SAP 过账的库存成本；毛利率 = 毛利 ÷ 收入。不含已取消的单据；手工关闭的未开票交货不计收入、成本照算。净收入不大于 0 时没有毛利率。';
const UNIT_NOTE = `${MARGIN_NOTE} 单位售价、单位成本只算卖出的行，不含退货，所以有退货时「数量 × 单位成本」不等于成本。`;
const MEASURES = [num('Qty', '数量'), num('Rev', '收入', 'money'), num('Cost', '成本', 'money'), num('Margin', '毛利', 'money'), num('MarginPct', '毛利率', 'percent')];
const EXTRA = [num('AccRev', '其中未开票收入', 'money'), num('NoCost', '没有成本的行数', 'integer')];
const UNIT_COLS = [num('UnitPrice', '单位售价', 'price'), num('UnitCost', '单位成本', 'price')];

const summarySql = (byItem) => `${eventsCte(byItem)}
SELECT ${TOTALS}${byItem ? `, ${UNITS}` : ''},
  CASE WHEN SUM(E.NoCost) > 0 THEN N'有 ' + CONVERT(nvarchar(20), SUM(E.NoCost)) + N' 行没有成本，毛利偏高' ELSE N'' END AS CostText,
  N'其中未开票 ' + CONVERT(nvarchar(40), CAST(SUM(CASE WHEN E.Invoiced = 0 THEN E.Rev ELSE 0 END) AS money), 1) AS RevText
FROM Ev E${byItem ? '' : ` WHERE ${IN_GROUP}`} HAVING COUNT(*) > 0`;

const monthlySql = (byItem) => `${eventsCte(byItem)}, Mon AS (
  SELECT DATEADD(MONTH, N.n, ${FIRST}) AS D FROM (VALUES (0), (1), (2), (3), (4), (5), (6), (7), (8), (9), (10), (11)) AS N(n) WHERE N.n < @months
)
SELECT CONVERT(char(7), M.D, 120) AS SaleMonth, ${TOTALS}${byItem ? `, ${UNITS}` : ''}
FROM Mon M LEFT JOIN Ev E ON E.DocDate >= M.D AND E.DocDate < DATEADD(MONTH, 1, M.D)${byItem ? '' : ` AND ${IN_GROUP}`}
GROUP BY M.D ORDER BY M.D`;

const trendSql = MONTHS.map((k) => {
  const v = `ISNULL(CONVERT(nvarchar(40), CAST(P.M${k} AS DECIMAL(28, 4))), N'')`;
  return k === 1 ? v : `CASE WHEN @months >= ${k} THEN N',' + ${v} ELSE N'' END`;
}).join(' + ');

/** 库存流水：相邻的普通出库合并成一行（不影响结果，行数少很多）；顺序 = 过账先后 */
const flowSql = `WITH F AS (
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
ORDER BY X.TransNum
-- @compute cost-summary`;
const FLOW_NOTE = '按库存流水累加，全部仓库合并，不含仓库间调拨；加权价 = 结存金额 ÷ 结存数量。';

const STOCK_COLS = [
  num('StockQty', '期末结存数量'), num('StockAmt', '期末结存金额', 'money'), num('AvgPrice', '月底加权价', 'price'), num('LastPrice', '最近入库价', 'price'), attr('LastDate', '最近入库日期'),
];
const STOCK_NOTE = '没有销售的物料也列（期内有出入库或期末有结存的），收入、成本、毛利为空。月底加权价 = 期末结存金额 ÷ 结存数量（全部仓库，不含调拨），结存为 0 时没有；最近入库价 = 截止月底以前最近一笔采购收货或生产入库的单价。';

const queries = [
  {
    queryKey: 'margin_summary', label: '销售毛利合计', description: '近几个月全部物料的收入、成本、毛利和毛利率合计',
    sqlText: summarySql(false), params: [P_END, P_MONTHS, P_GROUP],
    columns: [...MEASURES, ...EXTRA, attr('CostText', '成本提示'), attr('RevText', '未开票说明')],
    caliberNote: MARGIN_NOTE, sampleQuestions: ['近 6 个月总共赚了多少毛利？'],
  },
  {
    queryKey: 'margin_monthly', label: '销售毛利逐月', description: '全部物料每个月的收入、成本、毛利和毛利率',
    sqlText: monthlySql(false), params: [P_END, P_MONTHS, P_GROUP],
    columns: [time('SaleMonth', '月份'), ...MEASURES, ...EXTRA],
    caliberNote: MARGIN_NOTE, sampleQuestions: ['最近半年毛利率是升还是降？'],
  },
  {
    queryKey: 'margin_items', label: '单品毛利与成本价', description: '每个物料（含没有销售的原材料、半成品）近几个月的收入、成本、毛利、单位售价、单位成本，期末结存数量、金额、加权价，最近入库价，以及选定指标的逐月数值',
    sqlText: `${eventsCte(false)}, ${stockCte()}, A AS (
  SELECT E.ItemCode, DATEDIFF(MONTH, ${FIRST}, E.DocDate) + 1 AS Idx, SUM(E.Qty) AS Qty, SUM(E.Rev) AS Rev, SUM(E.Cost) AS Cost,
    ${sold('Qty')} AS SoldQty, ${sold('Rev')} AS SoldRev, ${sold('Cost')} AS SoldCost
  FROM Ev E GROUP BY E.ItemCode, DATEDIFF(MONTH, ${FIRST}, E.DocDate) + 1
), V AS (
  SELECT A.ItemCode, A.Idx, CASE @metric WHEN 'rev' THEN A.Rev WHEN 'cost' THEN A.Cost WHEN 'qty' THEN A.Qty
    WHEN 'margin_pct' THEN (A.Rev - A.Cost) * 100.0 / CASE WHEN A.Rev > 0 THEN A.Rev END WHEN 'unit_price' THEN A.SoldRev / NULLIF(A.SoldQty, 0)
    WHEN 'unit_cost' THEN A.SoldCost / NULLIF(A.SoldQty, 0) ELSE A.Rev - A.Cost END AS Val
  FROM A WHERE @metric <> 'avg_cost'
  UNION ALL
  SELECT S.ItemCode, N.n, SUM(S.Val) / NULLIF(SUM(S.Qty), 0)
  FROM SB S INNER JOIN (VALUES ${MONTHS.map((k) => `(${k})`).join(', ')}) AS N(n) ON S.Idx <= N.n
  WHERE @metric = 'avg_cost' AND N.n <= @months
  GROUP BY S.ItemCode, N.n HAVING SUM(S.Qty) > 0.000001
), P AS (
  SELECT V.ItemCode, ${MONTHS.map((k) => `MAX(CASE WHEN V.Idx = ${k} THEN V.Val END) AS M${k}`).join(', ')}
  FROM V GROUP BY V.ItemCode
), T AS (
  SELECT E.ItemCode, ${TOTALS}, ${UNITS} FROM Ev E GROUP BY E.ItemCode
), St AS (
  SELECT SB.ItemCode, SUM(SB.Qty) AS StockQty, SUM(SB.Val) AS StockAmt, MAX(CASE WHEN SB.Idx > 0 THEN 1 ELSE 0 END) AS Moved FROM SB GROUP BY SB.ItemCode
), K AS (
  SELECT ISNULL(T.ItemCode, St.ItemCode) AS ItemCode, CASE WHEN T.ItemCode IS NULL THEN N'无' ELSE N'有' END AS HasSales,
    T.Qty, T.Rev, T.Cost, T.Margin, T.MarginPct, T.UnitPrice, T.UnitCost, T.AccRev, T.NoCost, St.StockQty, St.StockAmt
  FROM T FULL OUTER JOIN St ON St.ItemCode = T.ItemCode
  WHERE (T.ItemCode IS NOT NULL AND @scope <> 'unsold')
    OR (T.ItemCode IS NULL AND @scope <> 'sold' AND (St.Moved = 1 OR ${hasStock('St.StockQty', 'St.StockAmt')}))
)
SELECT K.ItemCode, ISNULL(I.ItemName, N'服务 / 费用类') AS ItemName, NULLIF(LTRIM(RTRIM(I.Spec)), N'') AS Spec, G.ItmsGrpNam AS GroupName, I.InvntryUom AS Uom,
  ${trendSql} AS Trend,
  K.HasSales, K.Qty, K.Rev, K.Cost, K.Margin, K.MarginPct, K.UnitPrice, K.UnitCost, K.AccRev, K.NoCost,
  K.StockQty, K.StockAmt, CASE WHEN K.StockQty > 0.000001 THEN K.StockAmt / K.StockQty END AS AvgPrice, LI.LastPrice, LI.LastDate,
  ${MONTHS.map((k) => `P.M${k}`).join(', ')},
  ${MONTHS.map((k) => `CASE WHEN @months >= ${k} THEN CONVERT(char(7), DATEADD(MONTH, ${k - 1}, ${FIRST}), 120) END AS L${k}`).join(', ')}
FROM K LEFT JOIN P ON P.ItemCode = K.ItemCode
LEFT JOIN LI ON LI.ItemCode = K.ItemCode
LEFT JOIN OITM I ON I.ItemCode = K.ItemCode
LEFT JOIN OITB G ON G.ItmsGrpCod = I.ItmsGrpCod
WHERE @itemGroup IS NULL OR I.ItmsGrpCod = @itemGroup
ORDER BY CASE WHEN K.Rev IS NULL THEN 1 ELSE 0 END, K.Margin DESC, K.StockAmt DESC, K.ItemCode`,
    params: [P_END, P_MONTHS, P_METRIC, P_SCOPE, P_GROUP],
    columns: [
      attr('ItemCode', '物料编码'), dim('ItemName', '物料名称'), attr('Spec', '规格'), dim('GroupName', '物料组'), attr('Uom', '单位'), attr('Trend', '走势'),
      dim('HasSales', '期内有无销售'), ...MEASURES, ...UNIT_COLS, ...STOCK_COLS, ...EXTRA,
      ...MONTHS.map((k) => num(`M${k}`, `第 ${k} 个月`)), ...MONTHS.map((k) => attr(`L${k}`, `第 ${k} 个月是哪月`)),
    ],
    caliberNote: `${UNIT_NOTE} ${STOCK_NOTE} M1～M12 是选定指标从最早到最晚的逐月数值，对应月份在 L1～L12。`,
    sampleQuestions: ['近 6 个月哪些物料毛利最高？', '哪些物料在亏本卖？', '原材料现在的成本价各是多少？', '哪些没有销售的物料压的库存金额最多？'],
  },
  {
    queryKey: 'item_margin_summary', label: '单个物料毛利合计', description: '某个物料近几个月的收入、成本、毛利、单位售价和单位成本',
    sqlText: summarySql(true), params: [P_ITEM, P_END, P_MONTHS],
    columns: [...MEASURES, ...UNIT_COLS, ...EXTRA, attr('CostText', '成本提示'), attr('RevText', '未开票说明')],
    caliberNote: UNIT_NOTE, sampleQuestions: ['Y01-002 近半年毛利多少？'],
  },
  {
    queryKey: 'item_margin_monthly', label: '单个物料毛利逐月', description: '某个物料每个月的数量、收入、成本、毛利、毛利率、单位售价和单位成本',
    sqlText: monthlySql(true), params: [P_ITEM, P_END, P_MONTHS],
    columns: [time('SaleMonth', '月份'), ...MEASURES, ...UNIT_COLS, ...EXTRA],
    caliberNote: UNIT_NOTE, sampleQuestions: ['Y01-002 的单位成本是哪个月涨上去的？'],
  },
  {
    queryKey: 'item_sale_lines', label: '单个物料销售单据', description: '某个物料的发票、贷项、未开票交货和退货逐行，含单价、成本和毛利',
    sqlText: `${eventsCte(true)}
SELECT CONVERT(char(10), E.DocDate, 120) AS DocDate, E.DocType, E.DocNum, E.CardName, E.Qty, E.Rev, E.Cost, E.Rev - E.Cost AS Margin,
  CASE WHEN E.Qty <> 0 THEN (E.Rev - E.Cost) / NULLIF(E.Rev, 0) END AS MarginPct, E.Rev / NULLIF(E.Qty, 0) AS UnitPrice, E.Cost / NULLIF(E.Qty, 0) AS UnitCost
FROM Ev E ORDER BY E.DocDate DESC, E.DocNum DESC`,
    params: [P_ITEM, P_END, P_SPAN],
    columns: [time('DocDate', '日期'), dim('DocType', '单据'), attr('DocNum', '单号'), dim('CardName', '客户'), ...MEASURES, ...UNIT_COLS],
    caliberNote: `${MARGIN_NOTE} 退货的数量为负；只退钱不退货的贷项数量为 0。`, sampleQuestions: ['Y01-002 卖给哪些客户，单价各是多少？'],
  },
  {
    queryKey: 'item_info', label: '物料信息', description: '某个物料的名称、规格、单位、物料组',
    sqlText: `SELECT I.ItemCode, I.ItemName, NULLIF(LTRIM(RTRIM(I.Spec)), N'') AS Spec, I.InvntryUom AS Uom, G.ItmsGrpNam AS GroupName
FROM OITM I LEFT JOIN OITB G ON G.ItmsGrpCod = I.ItmsGrpCod
WHERE I.ItemCode = @itemCode
UNION ALL
SELECT ${NO_ITEM}, N'服务 / 费用类', NULL, NULL, NULL WHERE @itemCode = ${NO_ITEM}`,
    params: [P_ITEM],
    columns: [attr('ItemCode', '物料编码'), dim('ItemName', '物料名称'), attr('Spec', '规格'), attr('Uom', '单位'), dim('GroupName', '物料组')],
    caliberNote: '取 SAP 物料主数据；单位为库存单位。', sampleQuestions: ['Y01-002 是什么物料，什么规格？'],
  },
  {
    queryKey: 'item_cost_now', label: '物料加权价', description: '某个物料截止月底的加权价、结存数量和金额、最近入库价',
    sqlText: flowSql, params: [P_ITEM, P_END],
    columns: [
      num('AvgPrice', '加权价', 'price'), num('Qty', '结存数量'), num('Amount', '结存金额', 'money'), num('SapAvg', 'SAP 现在的物料成本', 'price'),
      dim('Method', '计价方法'), num('LastPrice', '最近入库价', 'price'), attr('NowText', '说明'),
    ],
    caliberNote: FLOW_NOTE, sampleQuestions: ['Y01-002 现在的加权价是多少？'],
  },
  {
    queryKey: 'item_stock_audit', label: '库存审计', description: '某个物料的库存过账逐笔明细：期初结存、每笔入库 / 出库 / 金额调整后的累计数量和累计金额、期末结存（同 SAP 库存审计报表）',
    sqlText: `${auditSql(FIRST, NEXT)}\n-- @compute stock-audit`, params: [P_ITEM, P_END, P_SPAN, P_WHS],
    columns: [
      time('DocDate', '过账日期'), time('CreateDate', '系统日期'), dim('DocType', '单据'), attr('DocNum', '单号'), dim('Warehouse', '仓库'), dim('Party', '业务伙伴 / 生产订单'),
      num('Qty', '交易数量'), num('UnitCost', '单位成本', 'price'), num('Amount', '交易金额', 'money'),
      num('CumQty', '累计数量'), num('CumAmount', '累计金额', 'money'), num('CumPrice', '结存单价', 'price'),
    ],
    caliberNote: '直接取 SAP 库存流水，按过账日期排；交易数量入库为正、出库为负；含仓库间调拨（看全部仓库时一出一入抵消）；结存单价 = 累计金额 ÷ 累计数量。第一行是期初结存，最后一行是期末结存。',
    sampleQuestions: ['Y01-002 这个月的库存审计', 'Y01-002 的库存是哪张单变少的？'],
  },
  {
    queryKey: 'stock_value_by_group', label: '各物料组结存金额', description: '截止月底每个物料组的结存金额和有结存的物料数，不分有没有销售',
    sqlText: `SELECT ISNULL(G.ItmsGrpNam, N'未分组') AS GroupName, SUM(S.Val) AS StockAmt, COUNT(*) AS Items
FROM (
  SELECT M.ItemCode, SUM(M.InQty - M.OutQty) AS Qty, SUM(M.TransValue) AS Val
  FROM OINM M WHERE M.TransType <> 67 AND M.DocDate < ${NEXT} GROUP BY M.ItemCode
) S LEFT JOIN OITM I ON I.ItemCode = S.ItemCode LEFT JOIN OITB G ON G.ItmsGrpCod = I.ItmsGrpCod
WHERE ${hasStock('S.Qty', 'S.Val')} AND (@itemGroup IS NULL OR I.ItmsGrpCod = @itemGroup)
GROUP BY ISNULL(G.ItmsGrpNam, N'未分组') ORDER BY SUM(S.Val) DESC`,
    params: [P_END, P_GROUP],
    columns: [dim('GroupName', '物料组'), num('StockAmt', '期末结存金额', 'money'), num('Items', '有结存的物料数', 'integer')],
    caliberNote: '按库存流水累加到截止月底，全部仓库合并，不含调拨。', sampleQuestions: ['哪个物料组压的库存金额最大？'],
  },
  {
    queryKey: 'margin_item_groups', label: '物料组清单', description: '物料组下拉选项',
    sqlText: 'SELECT G.ItmsGrpCod AS GroupCode, G.ItmsGrpNam AS GroupName FROM OITB G ORDER BY G.ItmsGrpNam', params: [],
    columns: [attr('GroupCode', '物料组代码'), dim('GroupName', '物料组')], sampleQuestions: [],
  },
  {
    queryKey: 'audit_warehouses', label: '仓库清单', description: '库存审计的仓库下拉选项',
    sqlText: "SELECT W.WhsCode, W.WhsCode + N' ' + ISNULL(W.WhsName, N'') AS WhsName FROM OWHS W ORDER BY W.WhsCode", params: [],
    columns: [attr('WhsCode', '仓库编码'), dim('WhsName', '仓库')], sampleQuestions: [],
  },
].map((q) => ({ cacheSecs: 300, roles: [], enabled: true, ...q }));

const kpi = (chartKey, label, queryKey, value, labelCol) => ({
  chartKey, label, type: 'kpi', queryKey, encoding: { value, negativeRed: true, ...(labelCol ? { label: labelCol } : {}) }, size: { w: 3, h: 1 },
});
const moneyChart = (chartKey, label, queryKey, w = 6) => ({
  chartKey, label, type: 'bar', queryKey, encoding: { dimension: 'SaleMonth', values: ['Rev', 'Cost', 'Margin'] }, size: { w, h: 2 },
});

const ALL = '全部物料';
const ONE = '单品明细';
const allCharts = [
  kpi('margin_kpi_rev', '收入', 'margin_summary', 'Rev', 'RevText'),
  kpi('margin_kpi_cost', '成本', 'margin_summary', 'Cost', 'CostText'),
  kpi('margin_kpi_margin', '毛利', 'margin_summary', 'Margin'),
  kpi('margin_kpi_pct', '毛利率', 'margin_summary', 'MarginPct'),
  moneyChart('margin_month_amount', '收入 / 成本 / 毛利', 'margin_monthly', 4),
  { chartKey: 'margin_month_pct', label: '毛利率走势', type: 'line', queryKey: 'margin_monthly', encoding: { dimension: 'SaleMonth', value: 'MarginPct' }, size: { w: 4, h: 2 } },
  { chartKey: 'stock_value_by_group', label: '各物料组期末结存金额', subtitle: '含没有销售的物料', type: 'bar', queryKey: 'stock_value_by_group', encoding: { dimension: 'GroupName', value: 'StockAmt' }, size: { w: 4, h: 2 } },
  {
    chartKey: 'margin_items', label: '单品毛利与成本价', subtitle: '点一行看这个物料的逐月明细和库存审计；月份列和走势显示上方选的指标；没有销售的物料排在后面，只有结存和加权价', type: 'table', queryKey: 'margin_items',
    encoding: {
      columns: [
        'ItemCode', { column: 'ItemName', subColumn: 'Spec' }, { column: 'Trend', format: 'spark' }, 'Rev', 'Cost', 'Margin', 'MarginPct', 'Qty', 'UnitPrice', 'UnitCost', 'StockQty', 'StockAmt', 'AvgPrice', 'LastPrice', 'LastDate',
        ...MONTHS.map((k) => ({ column: `M${k}`, labelColumn: `L${k}` })), 'NoCost',
      ],
      negativeRed: true, searchable: true, selectFilter: { filter: 'itemCode', column: 'ItemCode', tab: ONE },
    },
    size: { w: 12, h: 4 },
  },
];
/** 两列单价画背景条，同一把尺子 */
const UNIT_BARS = { barColumns: ['UnitPrice', 'UnitCost'], barShared: true, barStyle: 'cell' };
const oneCharts = [
  {
    chartKey: 'item_info', label: '物料信息', type: 'table', queryKey: 'item_info',
    encoding: { columns: ['ItemCode', 'Spec', 'Uom', 'GroupName'], record: { title: 'ItemName' } }, size: { w: 12, h: 1 },
  },
  kpi('item_kpi_margin', '毛利', 'item_margin_summary', 'Margin', 'RevText'),
  kpi('item_kpi_price', '单位售价', 'item_margin_summary', 'UnitPrice'),
  kpi('item_kpi_cost', '单位成本（已售）', 'item_margin_summary', 'UnitCost', 'CostText'),
  kpi('item_kpi_avg', '月底加权价', 'item_cost_now', 'AvgPrice', 'NowText'),
  moneyChart('item_month_amount', '收入 / 成本 / 毛利', 'item_margin_monthly'),
  { chartKey: 'item_month_unit', label: '单位售价与单位成本', type: 'line', queryKey: 'item_margin_monthly', encoding: { dimension: 'SaleMonth', values: ['UnitPrice', 'UnitCost'] }, size: { w: 6, h: 2 } },
  {
    chartKey: 'item_month_table', label: '逐月明细', subtitle: '点一行看当月的单据；单位售价、单位成本只算卖出的，不含退货', type: 'table', queryKey: 'item_margin_monthly',
    encoding: { columns: ['SaleMonth', 'Qty', 'Rev', 'AccRev', 'Cost', 'Margin', 'MarginPct', 'UnitPrice', 'UnitCost'], ...UNIT_BARS, negativeRed: true },
    drill: [{
      queryKey: 'item_sale_lines', label: '销售单据', type: 'table', bind: { endMonth: 'SaleMonth' }, params: { months: 1 },
      encoding: {
        columns: ['DocDate', 'DocType', 'DocNum', 'CardName', 'Qty', 'UnitPrice', 'UnitCost', 'Rev', 'Cost', 'Margin', 'MarginPct'], ...UNIT_BARS, negativeRed: true,
        // 合计上方分开列出卖出和退货，看得出当月的净额是怎么来的
        splitTotals: {
          column: 'Qty', positive: '卖出', negative: '退货', zero: '仅退款',
          ratios: [{ column: 'UnitPrice', top: 'Rev', bottom: 'Qty' }, { column: 'UnitCost', top: 'Cost', bottom: 'Qty' }, { column: 'MarginPct', top: 'Margin', bottom: 'Rev' }],
        },
      },
    }],
    size: { w: 12, h: 2 },
  },
  {
    chartKey: 'item_stock_audit', label: '库存审计', subtitle: '每笔库存过账和累计结存，同 SAP 库存审计报表；可在上方选仓库', type: 'table', queryKey: 'item_stock_audit',
    encoding: {
      columns: ['DocDate', 'CreateDate', 'DocType', 'DocNum', 'Warehouse', 'Party', 'Qty', 'UnitCost', 'Amount', 'CumQty', 'CumAmount', 'CumPrice'],
      sumMode: 'row', sumColumns: ['Qty', 'Amount'], searchable: true,
      negativeRed: true, barColumns: ['UnitCost', 'CumPrice'], barShared: true, barStyle: 'cell',
    },
    size: { w: 12, h: 4 },
  },
];
const charts = [...allCharts, ...oneCharts];

function buildDashboard() {
  return {
    dashboardKey: 'item_margin',
    label: '单品毛利走势',
    description: '每个物料近几个月的收入、成本、毛利，以及没有销售的物料的结存和加权价；点一个物料看单位成本和库存审计',
    filters: [
      { name: 'endMonth', label: '截止月份', type: 'month', default: TODAY_MONTH },
      { name: 'months', label: '连续月数', type: 'select', default: 6, options: MONTH_OPTIONS },
      { name: 'metric', label: '月份列显示', type: 'select', default: 'margin', options: METRICS },
      { name: 'scope', label: '物料范围', type: 'select', default: 'all', options: SCOPES },
      { name: 'itemGroup', label: '物料组', type: 'select', optionsQuery: GROUP_OPTIONS },
      { name: 'itemCode', label: '单品（物料编码）', type: 'string' },
      { name: 'whs', label: '库存审计的仓库', type: 'select', optionsQuery: WHS_OPTIONS },
    ],
    cards: [...allCharts.map((c) => ({ chartKey: c.chartKey, tab: ALL })), ...oneCharts.map((c) => ({ chartKey: c.chartKey, tab: ONE }))],
    homeRoles: ['admin'],
    homeSort: 60,
    enabled: true,
  };
}

/** 旧版有、现在不用的定义：安装脚本加 --force 时，没有别处引用就删掉 */
const retired = ['item_cost_sources', 'item_cost_lines'];

// 独立页面「单品毛利分析」（src/item-margin.js）共用同一套取数，保证两边口径一致
module.exports = { queries, charts, retired, buildDashboard, eventsCte, stockCte, sold, FIRST, NO_ITEM, P_END, P_ITEM };
