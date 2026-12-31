/**
 * 看板模板「物料库存与齐套」：查询 + 图表 + 看板定义，由 scripts/install-bi-stock-kit.js 安装到 bi_* 表。
 *
 * 口径（各查询共用，改这里就全改）：
 * - 可用量 = 现存 - 已承诺（已下达工单、销售订单占用的不能再用）；在途 / 在产单独列，不算进可用量
 * - 单位用量 = BOM 行用量 / BOM 基准数量（OITT.Qauntity，SAP 字段名本身就是这个拼写），同一子件多行先合并
 * - 计划数量可不填：不填时需求量、缺口为空，状态按「够不够做 1 个」判断；可产量与计划数量无关，始终有值
 * - 「齐套还能加工」只展开一层（半成品按现有库存算）；「含现做半成品」逐层拆到原料（multiSql + src/kit-explode.js）
 * - 成品 = 物料组编码 FINISHED_GROUP；各成品的可加工数量都按「只做这一个」算，共用子件时不能相加
 * - 成本价 = SAP 物料主数据的当前物料成本（OITM.AvgPrice，为 0 当作没有）；成本金额 = 精确单位用量 × 成本价，合计 = 做 1 个的材料成本。
 *   半成品用自己的成本价、不再往下拆；不含资源（人工、机器）。这两列只给管理员和安装时选定的角色看（columns[].roles）
 * - 看板按全部仓库算；查询保留可选参数 whs（不传 = 全部），供下钻批次、Agent 提问限定仓库
 */
const { MAX_LEVEL } = require('../kit-explode');

const TODAY = 'CAST(DATEADD(HOUR, 8, SYSUTCDATETIME()) AS date)';
// 多选参数绑定为 JSON 数组文本 ["01","02"]；按带引号的编码查找，不用 OPENJSON（SQL Server 2016 / 兼容级别 130 以下没有）
const whsIn = (col) => `(@whs IS NULL OR CHARINDEX(N'"' + ${col} + N'"', @whs) > 0)`;
// 消耗：销售交货 / 发票、退货冲减、发货（含生产领料）；不含调拨。出 - 入 可自动抵掉取消单据
const USAGE_TYPES = '(13, 14, 15, 16, 60)';

// 近 12 个月净消耗的条件（OINM 别名 M）
const USED_WHERE = `M.TransType IN ${USAGE_TYPES} AND M.DocDate > DATEADD(YEAR, -1, ${TODAY}) AND ${whsIn('M.Warehouse')}`;
/** 成品的物料组编码（OITM.ItmsGrpCod） */
const FINISHED_GROUP = 100;
/** 常用品：近 12 个月里至少有这么多个月出过库；常用品按库存够用天数分等级 */
const COMMON_MIN_MONTHS = 6;
const URGENT_DAYS = 15;
const LOW_DAYS = 30;
const isFinished = (t) => `${t}.ItmsGrpCod = ${FINISHED_GROUP} AND ISNULL(${t}.frozenFor, 'N') <> 'Y'`;

const P_ITEM = { name: 'itemCode', type: 'string', label: '物料编码', required: true };
const P_QTY = { name: 'planQty', type: 'number', label: '计划生产数量', required: false, min: 0 };
const P_WHS = {
  name: 'whs', type: 'list', label: '仓库', required: false,
  optionsQuery: { queryKey: 'stock_warehouses', valueColumn: 'WhsCode', labelColumn: 'WhsName' },
};

const attr = (column, label) => ({ column, label, role: 'attr' });
const dim = (column, label) => ({ column, label, role: 'dimension' });
const time = (column, label) => ({ column, label, role: 'time' });
const num = (column, label, format = 'number') => ({ column, label, role: 'measure', format });

/** BOM 一层 + 各子件库存；明细与汇总共用，保证两处数字一致 */
const KIT_CTE = `WITH Bom AS (
  SELECT T1.Code AS ItemCode, MIN(T1.ChildNum) AS Seq,
    CAST(SUM(T1.Quantity / NULLIF(T0.Qauntity, 0)) AS DECIMAL(28, 12)) AS UnitQty
  FROM OITT T0 INNER JOIN ITT1 T1 ON T1.Father = T0.Code
  WHERE T0.Code = @itemCode AND T1.Type = 4 AND T1.Quantity > 0
  GROUP BY T1.Code
), Stock AS (
  SELECT W.ItemCode, SUM(W.OnHand) AS OnHand, SUM(W.IsCommited) AS Committed, SUM(W.OnOrder) AS OnOrder
  FROM OITW W
  WHERE W.ItemCode IN (SELECT ItemCode FROM Bom) AND ${whsIn('W.WhsCode')}
  GROUP BY W.ItemCode
), Base AS (
  SELECT B.Seq, B.ItemCode, I.ItemName, NULLIF(LTRIM(RTRIM(I.Spec)), N'') AS Spec, I.InvntryUom AS Uom, I.InvntItem, B.UnitQty,
    CASE WHEN I.AvgPrice > 0 THEN I.AvgPrice END AS CostPrice,
    CAST(B.UnitQty * ISNULL(@planQty, 1) AS DECIMAL(28, 6)) AS CheckQty,
    ISNULL(S.OnHand, 0) AS OnHand, ISNULL(S.Committed, 0) AS Committed, ISNULL(S.OnOrder, 0) AS OnOrder,
    ISNULL(S.OnHand, 0) - ISNULL(S.Committed, 0) AS Available
  FROM Bom B
  LEFT JOIN OITM I ON I.ItemCode = B.ItemCode
  LEFT JOIN Stock S ON S.ItemCode = B.ItemCode
), Kit AS (
  SELECT B.*,
    CASE WHEN @planQty IS NULL THEN NULL ELSE B.CheckQty END AS NeedQty,
    CASE WHEN @planQty IS NULL THEN NULL
      WHEN B.InvntItem = 'N' OR B.CheckQty <= 0 OR B.CheckQty <= B.Available THEN 0
      ELSE B.CheckQty - B.Available END AS Shortage,
    CASE WHEN B.InvntItem = 'N' THEN NULL WHEN B.Available <= 0 THEN 0 ELSE B.Available / B.UnitQty END AS MaxBuild,
    CASE WHEN B.InvntItem = 'N' THEN N'不管库存'
      WHEN B.CheckQty <= 0 OR B.CheckQty <= B.Available THEN N'齐套'
      WHEN B.CheckQty <= B.Available + B.OnOrder THEN N'在途可补'
      ELSE N'缺料' END AS KitStatus
  FROM Base B
)`;

/**
 * 成品可供量：成品可用 + 按子件齐套还能加工。单个物料与成品总览共用，只是 Fg 的范围不同，保证两处数字一致
 * @param {string} fgWhere OITM（别名 T0）的过滤条件
 */
const supplyCte = (fgWhere) => `WITH Fg AS (
  SELECT T0.ItemCode, T0.ItemName, NULLIF(LTRIM(RTRIM(T0.Spec)), N'') AS Spec, T0.InvntryUom AS Uom FROM OITM T0 WHERE ${fgWhere}
), Stock AS (
  SELECT W.ItemCode, SUM(W.OnHand) AS OnHand, SUM(W.IsCommited) AS Committed
  FROM OITW W WHERE ${whsIn('W.WhsCode')}
  GROUP BY W.ItemCode
), Used AS (
  SELECT M.ItemCode, SUM(M.OutQty - M.InQty) AS UsedQty,
    COUNT(DISTINCT CASE WHEN M.TransType IN (13, 15, 60) AND M.OutQty > 0 THEN CONVERT(char(7), M.DocDate, 120) END) AS OutMonths
  FROM OINM M INNER JOIN Fg F ON F.ItemCode = M.ItemCode
  WHERE ${USED_WHERE}
  GROUP BY M.ItemCode
), Shared AS (
  SELECT T1.Code AS ItemCode, COUNT(DISTINCT T1.Father) AS FgCount
  FROM ITT1 T1 INNER JOIN OITM P ON P.ItemCode = T1.Father
  WHERE T1.Type = 4 AND T1.Quantity > 0 AND ${isFinished('P')}
  GROUP BY T1.Code
), Bom AS (
  SELECT T0.Code AS Father, T1.Code AS ItemCode, MIN(T1.ChildNum) AS Seq,
    CAST(SUM(T1.Quantity / NULLIF(T0.Qauntity, 0)) AS DECIMAL(28, 12)) AS UnitQty
  FROM Fg F INNER JOIN OITT T0 ON T0.Code = F.ItemCode INNER JOIN ITT1 T1 ON T1.Father = T0.Code
  WHERE T1.Type = 4 AND T1.Quantity > 0
  GROUP BY T0.Code, T1.Code
), Part AS (
  SELECT B.Father, B.ItemCode, I.ItemName, B.Seq,
    CASE WHEN ISNULL(S.OnHand, 0) - ISNULL(S.Committed, 0) <= 0 THEN 0
      ELSE (ISNULL(S.OnHand, 0) - ISNULL(S.Committed, 0)) / B.UnitQty END AS MaxBuild,
    CASE WHEN EXISTS (SELECT 1 FROM OITT X WHERE X.Code = B.ItemCode) THEN 1 ELSE 0 END AS IsSemi
  FROM Bom B
  INNER JOIN OITM I ON I.ItemCode = B.ItemCode
  LEFT JOIN Stock S ON S.ItemCode = B.ItemCode
  WHERE I.InvntItem = 'Y'
), Ranked AS (
  SELECT P.*, ROW_NUMBER() OVER (PARTITION BY P.Father ORDER BY P.MaxBuild, P.Seq) AS Rn,
    SUM(P.IsSemi) OVER (PARTITION BY P.Father) AS SemiCount
  FROM Part P
), Calc AS (
  SELECT F.ItemCode, F.ItemName, F.Spec, F.Uom, ISNULL(S.OnHand, 0) AS OnHand, ISNULL(S.Committed, 0) AS Committed,
    ISNULL(S.OnHand, 0) - ISNULL(S.Committed, 0) AS Available, R.MaxBuild,
    ISNULL(S.OnHand, 0) - ISNULL(S.Committed, 0) + ISNULL(R.MaxBuild, 0) AS TotalSupply,
    ISNULL(U.UsedQty, 0) AS UsedQty, ISNULL(U.OutMonths, 0) AS OutMonths,
    CASE WHEN R.ItemCode IS NULL THEN N'无 BOM' ELSE R.ItemCode + N' ' + ISNULL(R.ItemName, N'') END AS Bottleneck,
    ISNULL(H.FgCount, 0) AS SharedBy, ISNULL(R.SemiCount, 0) AS SemiCount
  FROM Fg F
  LEFT JOIN Stock S ON S.ItemCode = F.ItemCode
  LEFT JOIN Used U ON U.ItemCode = F.ItemCode
  LEFT JOIN Ranked R ON R.Father = F.ItemCode AND R.Rn = 1
  LEFT JOIN Shared H ON H.ItemCode = R.ItemCode
), Supply AS (
  SELECT C.*, C.UsedQty / 12.0 AS MonthlyUse,
    CASE WHEN C.UsedQty > 0 THEN CASE WHEN C.Available <= 0 THEN 0 ELSE C.Available * 365.0 / C.UsedQty END END AS StockDays,
    CASE WHEN C.UsedQty > 0 THEN CASE WHEN C.TotalSupply <= 0 THEN 0 ELSE C.TotalSupply * 365.0 / C.UsedQty END END AS SupplyDays
  FROM Calc C
), Leveled AS (
  SELECT S.*, CASE WHEN S.OutMonths < ${COMMON_MIN_MONTHS} THEN 4 WHEN S.StockDays < ${URGENT_DAYS} THEN 1 WHEN S.StockDays < ${LOW_DAYS} THEN 2 ELSE 3 END AS LevelNo
  FROM Supply S
)`;
const SUPPLY_NOTE = '可用 = 现存 - 已承诺；齐套可加工 = 各子件「可用 ÷ 单位用量」的最小值，只算 BOM 直接子件的现有库存，不含在途，半成品不再往下拆；合计可供 = 可用 + 齐套可加工；月均消耗 = 近 12 个月销售出库与发货（含生产领料）扣退货后 ÷ 12，不含调拨。';

const KIT_NOTE = '可用量 = 现存 - 已承诺；计划数量不填时不算需求量和缺口，状态按够不够做 1 个判断；缺口 = 需求量 - 可用量（小于 0 按 0）；BOM 只展开一层，按基准数量折算单位用量；资源、文本行和用量为负的副产品不计；不管库存的物料不参与齐套判断。未单独计入 BOM 损耗。';

const COST_NOTE = '成本价 = SAP 当前物料成本；成本金额 = 单位用量 × 成本价，合计 = 做 1 个（库存单位）的材料成本；半成品按自己的成本价，不含人工、机器等资源。成本列仅限有权限的角色。';

/**
 * 多层 BOM 明细：每行一条「父件 → 子件」关系 + 子件库存，逐层往下取；抵扣与求最大值在 kit-explode.js。
 * 递归里不能聚合 / 去重，所以先只递归取关系，再按「父件 + 子件」合并用量；层数上限同时截断循环引用。
 * @param {string} compute bi-compute.js 里的计算名
 */
const multiSql = (compute) => `WITH Tree AS (
  SELECT T1.Father, T1.Code AS ItemCode, 1 AS Lvl
  FROM ITT1 T1 WHERE T1.Father = @itemCode AND T1.Type = 4 AND T1.Quantity > 0
  UNION ALL
  SELECT T1.Father, T1.Code, R.Lvl + 1
  FROM Tree R INNER JOIN ITT1 T1 ON T1.Father = R.ItemCode
  WHERE T1.Type = 4 AND T1.Quantity > 0 AND R.Lvl < ${MAX_LEVEL}
), Edge AS (
  SELECT Father, ItemCode, MAX(Lvl) AS Lvl FROM Tree GROUP BY Father, ItemCode
), Stock AS (
  SELECT W.ItemCode, SUM(W.OnHand - W.IsCommited) AS Available
  FROM OITW W WHERE W.ItemCode IN (SELECT ItemCode FROM Edge) AND ${whsIn('W.WhsCode')}
  GROUP BY W.ItemCode
), Qty AS (
  SELECT E.Father, E.ItemCode, E.Lvl, CAST(SUM(T1.Quantity / NULLIF(T0.Qauntity, 0)) AS DECIMAL(28, 12)) AS UnitQty
  FROM Edge E INNER JOIN OITT T0 ON T0.Code = E.Father
  INNER JOIN ITT1 T1 ON T1.Father = E.Father AND T1.Code = E.ItemCode
  WHERE T1.Type = 4 AND T1.Quantity > 0
  GROUP BY E.Father, E.ItemCode, E.Lvl
)
SELECT Q.Father, Q.ItemCode, Q.UnitQty, Q.Lvl, I.ItemName, NULLIF(LTRIM(RTRIM(I.Spec)), N'') AS Spec, I.InvntryUom AS Uom, I.InvntItem, ISNULL(S.Available, 0) AS Available,
  CASE WHEN EXISTS (SELECT 1 FROM OITT X WHERE X.Code = Q.ItemCode) THEN 1 ELSE 0 END AS HasBom
FROM Qty Q
INNER JOIN OITM I ON I.ItemCode = Q.ItemCode
LEFT JOIN Stock S ON S.ItemCode = Q.ItemCode
ORDER BY Q.Lvl, Q.Father, Q.ItemCode
-- @compute ${compute}`;
const MULTI_NOTE = `半成品先用现有可用库存，不够的按它自己的 BOM 继续往下拆，直到原料（最多 ${MAX_LEVEL} 层）；同一种料在几处用到时合并后只扣一次库存；不管库存但有 BOM 的虚拟件直接往下拆。可用 = 现存 - 已承诺，不含在途。没考虑现做半成品的时间、产能和损耗；每个成品按「只做这一个」算，共用料时不能相加。`;

const queries = [
  {
    queryKey: 'stock_warehouses',
    label: '仓库清单',
    description: '仓库编码与名称，供看板的仓库下拉使用',
    sqlText: `SELECT T0.WhsCode, T0.WhsCode + N' ' + ISNULL(T0.WhsName, N'') AS WhsName
FROM OWHS T0
ORDER BY T0.WhsCode`,
    params: [],
    columns: [attr('WhsCode', '仓库编码'), dim('WhsName', '仓库')],
    caliberNote: '全部仓库',
    sampleQuestions: [],
  },
  {
    queryKey: 'item_supply',
    label: '物料可供量',
    description: '某个物料现在可用多少、现有子件齐套还能加工多少、合计能供多少、够用多少天、瓶颈料是哪个',
    sqlText: `${supplyCte('T0.ItemCode = @itemCode')}
SELECT T0.ItemCode, T0.ItemName, T0.Spec, T0.Uom, T0.OnHand, T0.Committed, T0.Available, T0.MaxBuild, T0.TotalSupply,
  T0.MonthlyUse, T0.StockDays, T0.SupplyDays, T0.Bottleneck, T0.SharedBy,
  CASE WHEN T0.SupplyDays IS NULL THEN N'近 12 个月没有消耗'
    ELSE N'约够 ' + CAST(CAST(T0.SupplyDays AS INT) AS NVARCHAR(20)) + N' 天' END AS SupplyText,
  CASE WHEN T0.StockDays IS NULL THEN N'近 12 个月没有消耗'
    ELSE N'约够 ' + CAST(CAST(T0.StockDays AS INT) AS NVARCHAR(20)) + N' 天，月均用 ' + CAST(CAST(T0.MonthlyUse AS DECIMAL(18, 1)) AS NVARCHAR(30)) + N' ' + ISNULL(T0.Uom, N'') END AS StockText,
  CASE WHEN T0.SharedBy > 1 THEN N'瓶颈：' + T0.Bottleneck + N'（' + CAST(T0.SharedBy AS NVARCHAR(20)) + N' 个成品共用）'
    WHEN T0.MaxBuild IS NULL THEN T0.Bottleneck ELSE N'瓶颈：' + T0.Bottleneck END AS BottleneckText,
  CASE WHEN T0.Committed > 0 THEN N'其中已承诺 ' + CAST(CAST(T0.Committed AS DECIMAL(18, 1)) AS NVARCHAR(30)) + N' ' + ISNULL(T0.Uom, N'')
    ELSE N'没有被订单或工单占用' END AS OnHandText
FROM Supply T0`,
    params: [P_ITEM, P_WHS],
    columns: [
      attr('ItemCode', '物料编码'), dim('ItemName', '物料名称'), attr('Spec', '规格'), attr('Uom', '单位'), num('OnHand', '现存'),
      num('Committed', '已承诺'), num('Available', '可用'), num('MaxBuild', '齐套可加工'), num('TotalSupply', '合计可供'),
      num('MonthlyUse', '月均消耗'), num('StockDays', '库存够用天数', 'integer'), num('SupplyDays', '合计够用天数', 'integer'),
      attr('Bottleneck', '瓶颈料'), num('SharedBy', '瓶颈料被几个成品用', 'integer'), attr('SupplyText', '合计够用多久'),
      attr('StockText', '库存够用多久'), attr('BottleneckText', '瓶颈说明'), attr('OnHandText', '占用说明'),
    ],
    caliberNote: SUPPLY_NOTE,
    sampleQuestions: ['Y01-002 还有多少库存，还能加工多少？', 'AS168 的库存还能用多少天？', '生产 AS168 的瓶颈料是什么？'],
  },
  {
    queryKey: 'item_supply_multi',
    label: '多层齐套可加工',
    description: '半成品不够时也现做，把 BOM 逐层拆到原料，某个成品最多能加工多少、真正的瓶颈原料是哪个',
    sqlText: multiSql('kit-summary'),
    params: [P_ITEM, P_WHS],
    columns: [
      num('MaxBuild', '含现做半成品可加工'), dim('Bottleneck', '瓶颈原料'), num('SemiCount', '半成品种数', 'integer'),
      num('MakeCount', '要现做的半成品种数', 'integer'), attr('BuildText', '说明'),
    ],
    caliberNote: MULTI_NOTE,
    sampleQuestions: ['把半成品也现做，AS168 最多能做多少？', '生产 AS168 真正缺的原料是什么？'],
  },
  {
    queryKey: 'bom_multi_lines',
    label: '多层 BOM 用料',
    description: '某个成品拆到各层的全部用料：每种原料够做多少成品、哪些半成品要现做多少',
    sqlText: multiSql('kit-lines'),
    params: [P_ITEM, P_WHS],
    columns: [
      attr('ItemCode', '物料编码'), dim('ItemName', '物料名称'), attr('Spec', '规格'), attr('Lvl', '层级'), dim('Kind', '类型'),
      num('MaxBuild', '够做成品数'), num('Available', '可用量'), num('UnitQty', '每个成品总用量'), num('NeedQty', '做到最多时需要'),
      num('MakeQty', '要现做'), attr('Uom', '单位'), dim('Note', '提示'),
    ],
    caliberNote: `${MULTI_NOTE}够做成品数 = 只看这一种原料时最多能做的成品数，已算上现有半成品能顶掉的部分；每个成品总用量 = 不用现有半成品、全部从头做时的用量。`,
    sampleQuestions: ['做 AS168 要先做哪些半成品？'],
  },
  {
    queryKey: 'fg_overview',
    label: '成品总览',
    description: '所有成品各有多少可用库存、齐套还能加工多少、够用多少天、瓶颈料是哪个',
    sqlText: `${supplyCte(isFinished('T0'))}
SELECT T0.ItemCode, T0.ItemName, T0.Spec, T0.Uom, T0.OnHand, T0.Available, T0.MaxBuild, T0.TotalSupply, T0.MonthlyUse,
  T0.StockDays, T0.SupplyDays, T0.Bottleneck, T0.SharedBy,
  CASE WHEN T0.SemiCount > 0 THEN N'有' ELSE N'' END AS HasSemi,
  CASE T0.LevelNo WHEN 1 THEN N'紧急' WHEN 2 THEN N'偏低' WHEN 3 THEN N'充足' ELSE N'不常用' END AS StockLevel, T0.OutMonths
FROM Leveled T0
WHERE T0.OnHand <> 0 OR T0.Committed <> 0 OR T0.UsedQty > 0
ORDER BY T0.LevelNo, CASE WHEN T0.StockDays IS NULL THEN 1 ELSE 0 END, T0.StockDays, T0.ItemCode`,
    params: [P_WHS],
    columns: [
      attr('ItemCode', '成品编码'), dim('ItemName', '成品名称'), attr('Spec', '规格'), attr('Uom', '单位'), num('OnHand', '现存'), num('Available', '可用'),
      num('MaxBuild', '齐套可加工'), num('TotalSupply', '合计可供'), num('MonthlyUse', '月均消耗'),
      num('StockDays', '库存够用天数', 'integer'), num('SupplyDays', '合计够用天数', 'integer'),
      dim('Bottleneck', '瓶颈料'), num('SharedBy', '瓶颈料被几个成品用', 'integer'), attr('HasSemi', '含半成品'),
      dim('StockLevel', '库存等级'), num('OutMonths', '近一年出库月数', 'integer'),
    ],
    caliberNote: `库存等级：近 12 个月有 ${COMMON_MIN_MONTHS} 个月以上出库的算常用品，可用库存够用不到 ${URGENT_DAYS} 天为紧急、${URGENT_DAYS}～${LOW_DAYS} 天为偏低、${LOW_DAYS} 天以上为充足，其余为不常用。成品 = 物料组编码 ${FINISHED_GROUP}（不含已冻结）；没有库存、没有承诺、近 12 个月也没消耗的不列。每个成品的可加工数量按「只做这一个」算，瓶颈料共用时不能相加。${SUPPLY_NOTE}`,
    sampleQuestions: ['哪些常用成品快断货了？', '所有成品各还能加工多少？'],
  },
  {
    queryKey: 'fg_shared_parts',
    label: '共用子件',
    description: '被两个以上成品共用的子件，还有多少库存、够用多少天',
    sqlText: `WITH Shared AS (
  SELECT T1.Code AS ItemCode, COUNT(DISTINCT T1.Father) AS FgCount
  FROM ITT1 T1 INNER JOIN OITM P ON P.ItemCode = T1.Father
  WHERE T1.Type = 4 AND T1.Quantity > 0 AND ${isFinished('P')}
  GROUP BY T1.Code
  HAVING COUNT(DISTINCT T1.Father) >= 2
), Stock AS (
  SELECT W.ItemCode, SUM(W.OnHand - W.IsCommited) AS Available, SUM(W.OnOrder) AS OnOrder
  FROM OITW W INNER JOIN Shared H ON H.ItemCode = W.ItemCode WHERE ${whsIn('W.WhsCode')}
  GROUP BY W.ItemCode
), Used AS (
  SELECT M.ItemCode, SUM(M.OutQty - M.InQty) AS UsedQty
  FROM OINM M INNER JOIN Shared H ON H.ItemCode = M.ItemCode
  WHERE ${USED_WHERE}
  GROUP BY M.ItemCode
), Calc AS (
  SELECT H.ItemCode, I.ItemName, NULLIF(LTRIM(RTRIM(I.Spec)), N'') AS Spec, I.InvntryUom AS Uom, H.FgCount, ISNULL(S.Available, 0) AS Available,
    ISNULL(S.OnOrder, 0) AS OnOrder, ISNULL(U.UsedQty, 0) / 12.0 AS MonthlyUse,
    CASE WHEN U.UsedQty > 0 THEN CASE WHEN ISNULL(S.Available, 0) <= 0 THEN 0 ELSE S.Available * 365.0 / U.UsedQty END END AS StockDays
  FROM Shared H
  INNER JOIN OITM I ON I.ItemCode = H.ItemCode
  LEFT JOIN Stock S ON S.ItemCode = H.ItemCode
  LEFT JOIN Used U ON U.ItemCode = H.ItemCode
  WHERE I.InvntItem = 'Y'
)
SELECT C.ItemCode, C.ItemName, C.Spec, C.Uom, C.FgCount, C.Available, C.OnOrder, C.MonthlyUse, C.StockDays
FROM Calc C
ORDER BY CASE WHEN C.StockDays IS NULL THEN 1 ELSE 0 END, C.StockDays, C.ItemCode`,
    params: [P_WHS],
    columns: [
      attr('ItemCode', '子件编码'), dim('ItemName', '子件名称'), attr('Spec', '规格'), attr('Uom', '单位'), num('FgCount', '用它的成品数', 'integer'),
      num('Available', '可用'), num('OnOrder', '在途/在产'), num('MonthlyUse', '月均消耗'), num('StockDays', '够用天数', 'integer'),
    ],
    caliberNote: `只列被 2 个及以上成品（物料组 ${FINISHED_GROUP}，不含已冻结）的 BOM 直接用到的子件。可用 = 现存 - 已承诺；月均消耗为该子件全部用途近 12 个月的净出库 ÷ 12，不含调拨。`,
    sampleQuestions: ['哪些共用子件快用完了？'],
  },
  {
    queryKey: 'fg_using_part',
    label: '用到某子件的成品',
    description: '某个子件被哪些成品使用，每个成品的用量、库存和月均消耗',
    sqlText: `WITH Bom AS (
  SELECT T0.Code AS Father, SUM(T1.Quantity / NULLIF(T0.Qauntity, 0)) AS UnitQty
  FROM OITT T0 INNER JOIN ITT1 T1 ON T1.Father = T0.Code
  WHERE T1.Code = @partCode AND T1.Type = 4 AND T1.Quantity > 0
  GROUP BY T0.Code
), Stock AS (
  SELECT W.ItemCode, SUM(W.OnHand - W.IsCommited) AS Available
  FROM OITW W INNER JOIN Bom B ON B.Father = W.ItemCode WHERE ${whsIn('W.WhsCode')}
  GROUP BY W.ItemCode
), Used AS (
  SELECT M.ItemCode, SUM(M.OutQty - M.InQty) AS UsedQty
  FROM OINM M INNER JOIN Bom B ON B.Father = M.ItemCode
  WHERE ${USED_WHERE}
  GROUP BY M.ItemCode
)
SELECT T0.ItemCode, T0.ItemName, NULLIF(LTRIM(RTRIM(T0.Spec)), N'') AS Spec, T0.InvntryUom AS Uom, B.UnitQty, ISNULL(S.Available, 0) AS Available,
  ISNULL(U.UsedQty, 0) / 12.0 AS MonthlyUse
FROM Bom B
INNER JOIN OITM T0 ON T0.ItemCode = B.Father
LEFT JOIN Stock S ON S.ItemCode = B.Father
LEFT JOIN Used U ON U.ItemCode = B.Father
WHERE ${isFinished('T0')}
ORDER BY MonthlyUse DESC, T0.ItemCode`,
    params: [{ name: 'partCode', type: 'string', label: '子件编码', required: true }, P_WHS],
    columns: [
      attr('ItemCode', '成品编码'), dim('ItemName', '成品名称'), attr('Spec', '规格'), attr('Uom', '单位'), num('UnitQty', '单位用量'),
      num('Available', '成品可用'), num('MonthlyUse', '成品月均消耗'),
    ],
    caliberNote: `只列物料组 ${FINISHED_GROUP} 且未冻结的成品，按月均消耗从高到低。`,
    sampleQuestions: ['Y01-104-1 被哪些成品用到？'],
  },
  {
    queryKey: 'stock_by_warehouse',
    label: '物料分仓库存',
    description: '某个物料在各仓库的现存、已承诺、在途和可用量',
    sqlText: `SELECT T0.WhsCode, T1.WhsName, T0.OnHand, T0.IsCommited AS Committed, T0.OnOrder,
  T0.OnHand - T0.IsCommited AS Available
FROM OITW T0 INNER JOIN OWHS T1 ON T1.WhsCode = T0.WhsCode
WHERE T0.ItemCode = @itemCode AND ${whsIn('T0.WhsCode')}
  AND (T0.OnHand <> 0 OR T0.IsCommited <> 0 OR T0.OnOrder <> 0)
ORDER BY T0.OnHand DESC, T0.WhsCode`,
    params: [P_ITEM, P_WHS],
    columns: [
      attr('WhsCode', '仓库编码'), dim('WhsName', '仓库'),
      num('OnHand', '现存量'), num('Committed', '已承诺'), num('OnOrder', '在途/在产'), num('Available', '可用量'),
    ],
    caliberNote: '只列现存、已承诺、在途不全为 0 的仓库。',
    sampleQuestions: ['Y01-002 的库存分布在哪些仓库？'],
  },
  {
    queryKey: 'stock_monthly_flow',
    label: '物料近 12 个月出入库',
    description: '某个物料近 12 个月每月入库和出库数量',
    sqlText: `WITH Flow AS (
  SELECT CONVERT(char(7), M.DocDate, 120) AS FlowMonth, SUM(M.InQty) AS InQty, SUM(M.OutQty) AS OutQty
  FROM OINM M
  WHERE M.ItemCode = @itemCode AND M.TransType <> 67 AND ${whsIn('M.Warehouse')}
    AND M.DocDate >= DATEADD(MONTH, -12, ${TODAY})
  GROUP BY CONVERT(char(7), M.DocDate, 120)
), Months AS (
  SELECT CONVERT(char(7), DATEADD(MONTH, -N.n, ${TODAY}), 120) AS FlowMonth
  FROM (VALUES (0), (1), (2), (3), (4), (5), (6), (7), (8), (9), (10), (11)) AS N(n)
)
SELECT T0.FlowMonth, ISNULL(T1.InQty, 0) AS InQty, ISNULL(T1.OutQty, 0) AS OutQty
FROM Months T0 LEFT JOIN Flow T1 ON T1.FlowMonth = T0.FlowMonth
ORDER BY T0.FlowMonth`,
    params: [P_ITEM, P_WHS],
    columns: [time('FlowMonth', '月份'), num('InQty', '入库'), num('OutQty', '出库')],
    caliberNote: '按过账日期，含本月；不含仓库间调拨。没有出入库的月份显示 0。',
    sampleQuestions: ['Y01-002 近一年每个月出库多少？'],
  },
  {
    queryKey: 'stock_batches',
    label: '物料批次库存',
    description: '某个物料现存批次的数量、入库日期、库龄和有效期',
    sqlText: `SELECT T1.DistNumber AS BatchNo, T2.WhsName, T0.Quantity,
  CONVERT(char(10), T1.InDate, 120) AS InDate, DATEDIFF(DAY, T1.InDate, ${TODAY}) AS AgeDays,
  CONVERT(char(10), T1.ExpDate, 120) AS ExpDate, DATEDIFF(DAY, ${TODAY}, T1.ExpDate) AS DaysLeft
FROM OBTQ T0
INNER JOIN OBTN T1 ON T1.AbsEntry = T0.MdAbsEntry
LEFT JOIN OWHS T2 ON T2.WhsCode = T0.WhsCode
WHERE T0.ItemCode = @itemCode AND T0.Quantity > 0 AND ${whsIn('T0.WhsCode')}
ORDER BY CASE WHEN T1.ExpDate IS NULL THEN 1 ELSE 0 END, T1.ExpDate, T1.InDate`,
    params: [P_ITEM, P_WHS],
    columns: [
      dim('BatchNo', '批次号'), dim('WhsName', '仓库'), num('Quantity', '数量'), time('InDate', '入库日期'),
      num('AgeDays', '库龄（天）', 'integer'), time('ExpDate', '有效期至'), num('DaysLeft', '剩余天数', 'integer'),
    ],
    caliberNote: '只列还有库存的批次，先到期的在前；剩余天数为负 = 已过期。物料没启用批次管理时为空。',
    sampleQuestions: ['Y01-002 有没有快过期的批次？'],
  },
  {
    queryKey: 'bom_kit_lines',
    label: 'BOM 齐套明细',
    description: '按 BOM 拆解看每个子件的库存、可用量和够做多少；填了计划数量再看需要多少、缺多少',
    sqlText: `${KIT_CTE}
SELECT K.ItemCode, K.ItemName, K.Spec, K.Uom, K.KitStatus, K.UnitQty, K.NeedQty, K.Available, K.Shortage, K.OnOrder,
  K.MaxBuild, K.OnHand, K.Committed,
  CASE WHEN EXISTS (SELECT 1 FROM OITT B WHERE B.Code = K.ItemCode) THEN N'有' ELSE N'' END AS HasBom,
  K.CostPrice, K.UnitQty * K.CostPrice AS CostAmt
FROM Kit K
ORDER BY CASE WHEN K.MaxBuild IS NULL THEN 1 ELSE 0 END, K.MaxBuild, K.Seq`,
    params: [P_ITEM, P_QTY, P_WHS],
    columns: [
      attr('ItemCode', '子件编码'), dim('ItemName', '子件名称'), attr('Spec', '规格'), attr('Uom', '单位'), dim('KitStatus', '状态'),
      num('UnitQty', '单位用量'), num('NeedQty', '需求量'), num('Available', '可用量'), num('Shortage', '缺口'),
      num('OnOrder', '在途/在产'), num('MaxBuild', '够做数量'), num('OnHand', '现存量'), num('Committed', '已承诺'),
      attr('HasBom', '下级 BOM'),
      // 空数组 = 只有管理员；安装脚本按「管理层」或 --cost-roles 填上
      { ...num('CostPrice', '成本价', 'price'), roles: [] }, { ...num('CostAmt', '成本金额', 'price'), roles: [] },
    ],
    caliberNote: `${KIT_NOTE}${COST_NOTE}`,
    sampleQuestions: ['生产 500 个 AS168 缺哪些料？', 'Y01-002 的 BOM 齐套情况怎么样？'],
  },
  {
    queryKey: 'bom_open_supply',
    label: 'BOM 子件在途明细',
    description: 'BOM 各子件未到货的采购订单和未完工的生产订单，什么时候到',
    sqlText: `WITH Bom AS (
  SELECT DISTINCT T1.Code AS ItemCode FROM ITT1 T1 WHERE T1.Father = @itemCode AND T1.Type = 4 AND T1.Quantity > 0
), Supply AS (
  SELECT N'采购订单' AS SourceType, T0.DocNum, T1.ItemCode, T0.CardName AS Supplier,
    T1.OpenQty * T1.NumPerMsr AS OpenQty, T1.ShipDate AS DueDate, T1.WhsCode
  FROM OPOR T0 INNER JOIN POR1 T1 ON T1.DocEntry = T0.DocEntry
  WHERE T0.CANCELED = 'N' AND T1.LineStatus = 'O' AND T1.OpenQty > 0
  UNION ALL
  SELECT N'生产订单', T0.DocNum, T0.ItemCode, N'', T0.PlannedQty - T0.CmpltQty, T0.DueDate, T0.Warehouse
  FROM OWOR T0
  WHERE T0.Status = 'R' AND T0.Type <> 'D' AND T0.PlannedQty > T0.CmpltQty
)
SELECT S.ItemCode, I.ItemName, NULLIF(LTRIM(RTRIM(I.Spec)), N'') AS Spec, S.SourceType, S.DocNum, S.Supplier, S.OpenQty,
  CONVERT(char(10), S.DueDate, 120) AS DueDate,
  CASE WHEN S.DueDate < ${TODAY} THEN DATEDIFF(DAY, S.DueDate, ${TODAY}) ELSE 0 END AS OverdueDays
FROM Supply S
INNER JOIN Bom B ON B.ItemCode = S.ItemCode
LEFT JOIN OITM I ON I.ItemCode = S.ItemCode
WHERE ${whsIn('S.WhsCode')}
ORDER BY S.ItemCode, S.DueDate`,
    params: [P_ITEM, P_WHS],
    columns: [
      attr('ItemCode', '子件编码'), dim('ItemName', '子件名称'), attr('Spec', '规格'), dim('SourceType', '来源'), attr('DocNum', '单号'),
      dim('Supplier', '供应商'), num('OpenQty', '未交数量'), time('DueDate', '预计到货/完工'), num('OverdueDays', '已超期（天）', 'integer'),
    ],
    caliberNote: '采购订单取未清行（折算为库存单位），生产订单取已下达未完工数量；不含采购申请和计划状态的生产订单。',
    sampleQuestions: ['AS168 缺的料什么时候到货？'],
  },
].map((q) => ({ cacheSecs: 60, roles: [], enabled: true, ...q }));

/** 名称下面用小字带出规格 */
const ITEM_NAME = { column: 'ItemName', subColumn: 'Spec' };
// 够做数量紧跟名称：明细区窄，放后面要横向滚动才看得到
const KIT_COLS = ['ItemCode', ITEM_NAME, 'MaxBuild', 'Available', 'OnHand', 'UnitQty', 'Uom', 'HasBom', 'CostPrice', 'CostAmt'];
const KIT_TABLE = { queryKey: 'bom_kit_lines', type: 'table', encoding: { columns: KIT_COLS, barColumns: ['MaxBuild'], barStyle: 'cell', sumMode: 'row', sumColumns: ['CostAmt'], sumMissing: '没有成本价，合计偏低' } };
const nextLevel = (label) => ({ ...KIT_TABLE, label, bind: { itemCode: 'ItemCode' } });

/** 当前库存、成品可用：点开看分仓，再点看批次 */
const STOCK_DRILL = [
  { queryKey: 'stock_by_warehouse', label: '分仓库存', type: 'table', encoding: { columns: ['WhsCode', 'WhsName', 'OnHand', 'Committed', 'Available'] } },
  {
    queryKey: 'stock_batches', label: '批次与有效期', type: 'table', bind: { whs: 'WhsCode' },
    encoding: { columns: ['BatchNo', 'WhsName', 'Quantity', 'InDate', 'AgeDays', 'ExpDate', 'DaysLeft'] },
  },
];

const charts = [
  {
    chartKey: 'fg_overview', label: '成品', type: 'table', queryKey: 'fg_overview',
    encoding: {
      columns: ['ItemCode', ITEM_NAME, 'StockLevel', 'Uom', 'OnHand', 'Available', 'MaxBuild', 'TotalSupply', 'MonthlyUse', 'StockDays', 'Bottleneck', 'SharedBy', 'HasSemi'],
      selectFilter: { filter: 'itemCode', column: 'ItemCode' },
      list: {
        title: 'ItemName', note: 'Spec', subtitle: 'ItemCode', level: 'StockLevel',
        metrics: [{ column: 'OnHand', label: '库存', unitColumn: 'Uom' }, { column: 'Available', label: '可用' }, { column: 'StockDays', label: '够用', unit: '天' }],
        tones: { 紧急: 'danger', 偏低: 'warning', 充足: 'success', 不常用: 'muted' },
        groups: [
          { label: '需关注', values: ['紧急', '偏低'] },
          { label: '常用', values: ['紧急', '偏低', '充足'] },
          { label: '不常用', values: ['不常用'] },
        ],
      },
    },
    size: { w: 12, h: 4 },
  },
  {
    chartKey: 'stock_onhand', label: '当前库存', type: 'kpi', queryKey: 'item_supply',
    encoding: { value: 'OnHand', label: 'OnHandText' }, size: { w: 3, h: 1 },
    drill: STOCK_DRILL,
  },
  {
    chartKey: 'stock_available', label: '成品可用', type: 'kpi', queryKey: 'item_supply',
    encoding: { value: 'Available', label: 'StockText' }, size: { w: 3, h: 1 },
    drill: STOCK_DRILL,
  },
  {
    chartKey: 'kit_max_build', label: '齐套还能加工', type: 'kpi', queryKey: 'item_supply',
    encoding: { value: 'MaxBuild', label: 'BottleneckText' }, size: { w: 3, h: 1 },
    drill: [{
      queryKey: 'bom_open_supply', label: '子件在途明细', type: 'table',
      encoding: { columns: ['ItemCode', ITEM_NAME, 'SourceType', 'DocNum', 'Supplier', 'OpenQty', 'DueDate', 'OverdueDays'] },
    }],
  },
  {
    chartKey: 'kit_total_supply', label: '合计可供', type: 'kpi', queryKey: 'item_supply',
    encoding: { value: 'TotalSupply', label: 'SupplyText' }, size: { w: 3, h: 1 },
    drill: [{
      queryKey: 'stock_monthly_flow', label: '近 12 个月出入库', type: 'bar', open: 'panel',
      encoding: { dimension: 'FlowMonth', values: ['InQty', 'OutQty'] },
    }],
  },
  {
    chartKey: 'kit_max_build_multi', label: '含现做半成品', type: 'kpi', queryKey: 'item_supply_multi',
    encoding: { value: 'MaxBuild', label: 'BuildText' }, size: { w: 3, h: 1 },
    drill: [{
      queryKey: 'bom_multi_lines', label: '各层用料', type: 'table',
      encoding: { columns: ['ItemCode', ITEM_NAME, 'Note', 'MaxBuild', 'Available', 'NeedQty', 'MakeQty', 'UnitQty', 'Uom', 'Kind', 'Lvl'], barColumns: ['MaxBuild'] },
    }],
  },
  {
    chartKey: 'kit_lines', label: '子件库存与够做多少', subtitle: '条最短、排最前的是瓶颈料；有下级 BOM 的行可以点开', ...KIT_TABLE,
    drill: [nextLevel('下级 BOM'), nextLevel('再下一级 BOM')],
  },
  {
    chartKey: 'fg_shared_parts', label: '共用子件', subtitle: '被 2 个以上成品使用的料，快用完的排最前；点一行看哪些成品在用',
    type: 'table', queryKey: 'fg_shared_parts',
    encoding: { columns: ['ItemCode', ITEM_NAME, 'Uom', 'FgCount', 'Available', 'OnOrder', 'MonthlyUse', 'StockDays'], searchable: true },
    drill: [{
      queryKey: 'fg_using_part', label: '用到它的成品', type: 'table', bind: { partCode: 'ItemCode' },
      encoding: { columns: ['ItemCode', ITEM_NAME, 'Uom', 'UnitQty', 'Available', 'MonthlyUse'] },
    }], size: { w: 12, h: 4 },
  },
];

function buildDashboard() {
  return {
    dashboardKey: 'stock_kit',
    label: '物料库存与齐套',
    description: '选一个成品，看库存和可用多少、齐套还能加工多少、子件够不够',
    filters: [
      // 不显示在筛选条：由左侧列表选中；没有默认值 = 打开时选当前分类的第一个
      { name: 'itemCode', label: '当前物料', type: 'string', hidden: true },
    ],
    cards: charts.map((c) => ({ chartKey: c.chartKey, tab: c.chartKey === 'fg_shared_parts' ? '共用子件' : '成品' })),
    homeRoles: ['admin'],
    homeSort: 50,
    enabled: true,
  };
}

module.exports = { queries, charts, buildDashboard, FINISHED_GROUP };
