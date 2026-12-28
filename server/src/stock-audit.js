/**
 * 库存审计：仿 SAP 的库存审计报表，逐笔列出一个物料的库存过账和累计结存。
 * 看板模板「单品毛利走势」（@compute stock-audit）与工作台「单品毛利分析」共用同一段 SQL 和累计算法。
 *
 * - 期初结存 = 起始日以前全部流水之和；区间内按过账日期、过账先后排，逐笔累计；期末结存 = 最后一笔之后
 * - 数量、金额直接取库存流水（OINM），含仓库间调拨：看全部仓库时一出一入抵消，只看一个仓库时影响结存
 * - 单位成本 = 交易金额 ÷ 数量；只动金额的（到岸成本、发票价差、重估）没有单位成本
 * - 累计在程序里算，不用窗口函数累加：客户库的 SQL Server 版本可能较低
 */
const { num, round, isZero, typeName, partyOf } = require('./stock-flow');

const COLUMNS = {
  DocDate: 'nvarchar', CreateDate: 'nvarchar', DocType: 'nvarchar', DocNum: 'nvarchar', Warehouse: 'nvarchar', Party: 'nvarchar',
  InQty: 'decimal', OutQty: 'decimal', UnitCost: 'decimal', Amount: 'decimal', CumQty: 'decimal', CumAmount: 'decimal', CumPrice: 'decimal',
};

/**
 * 参数：@itemCode、@whs（NULL = 全部仓库）
 * @param {string} from 起始日（含）的 SQL 表达式
 * @param {string} next 截止日次日（不含）的 SQL 表达式
 */
const auditSql = (from, next) => `SELECT X.IsOpen, X.TransType, X.DocDate, X.CreateDate, X.DocNum, X.Warehouse, X.Party, X.WorkOrder, X.InQty, X.OutQty, X.TransValue
FROM (
  SELECT 1 AS IsOpen, 0 AS TransNum, 0 AS TransType, CONVERT(char(10), NULL) AS DocDate, CONVERT(char(10), NULL) AS CreateDate, CONVERT(nvarchar(50), NULL) AS DocNum,
    CONVERT(nvarchar(8), NULL) AS Warehouse, CONVERT(nvarchar(100), NULL) AS Party, CONVERT(nvarchar(50), NULL) AS WorkOrder,
    SUM(M.InQty) AS InQty, SUM(M.OutQty) AS OutQty, SUM(M.TransValue) AS TransValue
  FROM OINM M WHERE M.ItemCode = @itemCode AND (@whs IS NULL OR M.Warehouse = @whs) AND M.DocDate < ${from}
  UNION ALL
  SELECT 0, M.TransNum, M.TransType, CONVERT(char(10), M.DocDate, 120), CONVERT(char(10), M.CreateDate, 120), CONVERT(nvarchar(50), M.BASE_REF),
    M.Warehouse, M.CardName, CASE M.TransType WHEN 59 THEN R.WorkOrder WHEN 60 THEN S.WorkOrder END, M.InQty, M.OutQty, M.TransValue
  FROM OINM M
  OUTER APPLY (
    SELECT TOP 1 CONVERT(nvarchar(50), O.DocNum) AS WorkOrder FROM IGN1 L INNER JOIN OWOR O ON O.DocEntry = L.BaseEntry
    WHERE M.TransType = 59 AND L.DocEntry = M.CreatedBy AND L.LineNum = M.DocLineNum AND L.BaseType = 202
  ) R
  OUTER APPLY (
    SELECT TOP 1 CONVERT(nvarchar(50), O.DocNum) AS WorkOrder FROM IGE1 L INNER JOIN OWOR O ON O.DocEntry = L.BaseEntry
    WHERE M.TransType = 60 AND L.DocEntry = M.CreatedBy AND L.LineNum = M.DocLineNum AND L.BaseType = 202
  ) S
  WHERE M.ItemCode = @itemCode AND (@whs IS NULL OR M.Warehouse = @whs) AND M.DocDate >= ${from} AND M.DocDate < ${next}
) X
ORDER BY X.IsOpen DESC, X.DocDate, X.TransNum`;

const balance = (qty, amount) => ({ CumQty: round(qty) || 0, CumAmount: round(amount, 2) || 0, CumPrice: qty > 1e-6 ? round(amount / qty) : null });

/** 流水（第一行为期初合计）→ { open, rows, inQty, outQty, amount, close } */
function audit(raw) {
  let qty = 0;
  let amount = 0;
  let open = balance(0, 0);
  const sum = { inQty: 0, outQty: 0, amount: 0 };
  const rows = [];
  for (const r of raw) {
    const inQty = num(r.InQty);
    const outQty = num(r.OutQty);
    const value = num(r.TransValue);
    qty += inQty - outQty;
    amount += value;
    if (Number(r.IsOpen) === 1) {
      open = balance(qty, amount);
      continue;
    }
    if (isZero(inQty) && isZero(outQty) && isZero(value)) continue;
    sum.inQty += inQty;
    sum.outQty += outQty;
    sum.amount += value;
    const dq = inQty - outQty;
    rows.push({
      DocDate: String(r.DocDate || ''), CreateDate: String(r.CreateDate || ''), DocType: typeName(r), DocNum: String(r.DocNum ?? ''), Warehouse: String(r.Warehouse ?? ''), Party: partyOf(r),
      InQty: isZero(inQty) ? null : round(inQty), OutQty: isZero(outQty) ? null : round(outQty), UnitCost: isZero(dq) ? null : round(value / dq), Amount: round(value, 2),
      ...balance(qty, amount),
    });
  }
  return { open, rows, inQty: round(sum.inQty), outQty: round(sum.outQty), amount: round(sum.amount, 2), close: balance(qty, amount) };
}

/** 看板表格用：首尾加「期初结存」「期末结存」两行；没有流水时为空 */
function auditTable(raw) {
  const r = audit(raw);
  if (!r.rows.length && isZero(r.open.CumQty) && isZero(r.open.CumAmount)) return [];
  const edge = (DocType, b) => ({ DocDate: '', CreateDate: '', DocType, DocNum: '', Warehouse: '', Party: '', InQty: null, OutQty: null, UnitCost: null, Amount: null, ...b });
  return [edge('期初结存', r.open), ...r.rows, edge('期末结存', r.close)];
}

module.exports = { auditSql, audit, auditTable, COLUMNS };
