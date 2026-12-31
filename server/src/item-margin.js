/**
 * 工作台菜单「单品毛利分析」的取数（路由 routes/item-margin.js，前端 views/ItemMarginView.tsx）。
 *
 * 收入 / 成本口径与看板模板「单品毛利走势」共用同一段 SQL（bi-templates/item-margin.js 的 eventsCte），
 * 期末结存和月底加权价共用 stockCte，库存审计共用 stock-audit.js。没有销售的物料也返回（范围 scope）。
 * 这里返回「物料 × 月份」的全部明细，合计、毛利率、单价都由页面汇总。
 */
const { sql } = require('./db');
const { BiParamError, resolveParams } = require('./bi-params');
const { eventsCte, stockCte, sold, FIRST, NO_ITEM, P_END, P_ITEM } = require('./bi-templates/item-margin');
const { auditSql, audit } = require('./stock-audit');

const MAX_MONTHS = 36;
const MAX_TOKENS = 50;
/** 物料 × 月份、单据行、库存流水的行数上限（防止条件过宽拖垮页面） */
const MAX_CELLS = 100000;
const MAX_LINES = 5000;
const MAX_FLOW = 20000;

const P_SPAN = { name: 'months', type: 'number', label: '连续月数', required: true, default: 6, min: 1, max: MAX_MONTHS };
const BASIS = ['all', 'invoiced'];
const SCOPES = ['all', 'sold', 'unsold'];
const EPS = 1e-6;

/** 「开头匹配，多个用逗号；= 开头精确匹配」 */
function parseTokens(text, label) {
  const out = [...new Set(String(text ?? '').split(/[,，;；\n]+/).map((t) => t.trim()).filter(Boolean))];
  if (out.length > MAX_TOKENS) throw new BiParamError(`「${label}」一次最多填 ${MAX_TOKENS} 个`);
  return out
    .map((t) => (t.startsWith('=') ? { exact: true, value: t.slice(1).trim() } : { exact: false, value: t }))
    .filter((t) => t.value)
    .map((t) => ({ ...t, value: t.value.slice(0, 100) }));
}

const escapeLike = (s) => s.replace(/[~%_[]/g, (c) => `~${c}`);

function parseCodes(list, label) {
  const raw = Array.isArray(list) ? list : list == null || list === '' ? [] : [list];
  if (raw.length > MAX_TOKENS) throw new BiParamError(`「${label}」一次最多选 ${MAX_TOKENS} 个`);
  return raw.map((v) => {
    const n = v === '' || v == null ? NaN : Number(v);
    if (!Number.isInteger(n) || Math.abs(n) > 32767) throw new BiParamError(`「${label}」不正确`);
    return n;
  });
}

/** 请求体 → 规范化条件 */
function parseInput(body, { needItem = false } = {}) {
  const b = body && typeof body === 'object' ? body : {};
  const defs = needItem ? [P_END, P_SPAN, P_ITEM] : [P_END, P_SPAN];
  const p = resolveParams(defs, { endMonth: b.endMonth, months: b.months, ...(needItem ? { itemCode: b.itemCode } : {}) });
  if (!Number.isInteger(Number(p.months))) throw new BiParamError('「连续月数」须为整数');
  const basis = b.basis == null || b.basis === '' ? 'all' : b.basis;
  if (!BASIS.includes(basis)) throw new BiParamError('「口径」不正确');
  const scope = b.scope == null || b.scope === '' ? 'all' : b.scope;
  if (!SCOPES.includes(scope)) throw new BiParamError('「物料范围」不正确');
  const input = {
    endMonth: p.endMonth,
    months: Number(p.months),
    itemCode: needItem ? p.itemCode : undefined,
    basis,
    scope,
    zeroPrice: b.zeroPrice !== false,
    items: needItem ? [] : parseTokens(b.item, '物料'),
    itemGroups: needItem ? [] : parseCodes(b.itemGroup, '物料组'),
    customers: parseTokens(b.customer, '客户'),
    customerGroups: parseCodes(b.customerGroup, '客户组'),
  };
  if (scope === 'unsold' && byCustomer(input)) throw new BiParamError('没有销售的物料对不上客户，请清空客户、客户组，或把「物料范围」改成别的');
  return input;
}

const byCustomer = (input) => input.customers.length > 0 || input.customerGroups.length > 0;

function binder() {
  const params = [];
  const add = (type, value) => {
    const name = `f${params.length}`;
    params.push({ name, type, value });
    return `@${name}`;
  };
  const tokens = (col, list) =>
    list.map((t) => (t.exact ? `${col} = ${add(sql.NVarChar(100), t.value)}` : `${col} LIKE ${add(sql.NVarChar(210), `${escapeLike(t.value)}%`)} ESCAPE N'~'`)).join(' OR ');
  const codes = (col, list) => `${col} IN (${list.map((n) => add(sql.Int, n)).join(', ')})`;
  return { params, tokens, codes };
}

/** 条件 → WHERE（全部参数绑定）；E = 销售事件，I = OITM，C = OCRD */
function whereOf(input) {
  const { params, tokens, codes } = binder();
  const cond = [];
  if (input.items.length) cond.push(`(${tokens('E.ItemCode', input.items)})`);
  if (input.itemGroups.length) cond.push(codes('I.ItmsGrpCod', input.itemGroups));
  if (input.customers.length) cond.push(`(${tokens('E.CardCode', input.customers)})`);
  if (input.customerGroups.length) cond.push(codes('C.GroupCode', input.customerGroups));
  if (input.basis === 'invoiced') cond.push('E.Invoiced = 1');
  if (!input.zeroPrice) cond.push('NOT (E.Qty <> 0 AND E.Rev = 0)');
  return { where: cond.length ? `WHERE ${cond.join(' AND ')}` : '', params };
}

const JOINS = 'LEFT JOIN OITM I ON I.ItemCode = E.ItemCode LEFT JOIN OCRD C ON C.CardCode = E.CardCode';

function cellsQuery(input) {
  const { where, params } = whereOf(input);
  return {
    params,
    text: `${eventsCte(false)}, A AS (
  SELECT E.ItemCode, DATEDIFF(MONTH, ${FIRST}, E.DocDate) AS Idx, SUM(E.Qty) AS Qty, SUM(E.Rev) AS Rev, SUM(E.Cost) AS Cost,
    SUM(CASE WHEN E.Invoiced = 0 THEN E.Rev ELSE 0 END) AS AccRev, SUM(E.NoCost) AS NoCost,
    SUM(CASE WHEN E.Qty <> 0 AND E.Rev = 0 THEN 1 ELSE 0 END) AS NoPrice,
    ${sold('Qty')} AS SoldQty, ${sold('Rev')} AS SoldRev, ${sold('Cost')} AS SoldCost
  FROM Ev E ${JOINS} ${where}
  GROUP BY E.ItemCode, DATEDIFF(MONTH, ${FIRST}, E.DocDate)
)
SELECT TOP (${MAX_CELLS + 1}) A.ItemCode, A.Idx, A.Qty, A.Rev, A.Cost, A.AccRev, A.NoCost, A.NoPrice, A.SoldQty, A.SoldRev, A.SoldCost,
  ISNULL(N.ItemName, N'服务 / 费用类') AS ItemName, NULLIF(LTRIM(RTRIM(N.Spec)), N'') AS Spec, G.ItmsGrpNam AS GroupName, N.InvntryUom AS Uom
FROM A LEFT JOIN OITM N ON N.ItemCode = A.ItemCode LEFT JOIN OITB G ON G.ItmsGrpCod = N.ItmsGrpCod
ORDER BY A.ItemCode, A.Idx`,
  };
}

/** 库存：物料 × 月份的净变动（Idx 0 = 首月以前），只按物料、物料组筛；客户、口径与库存无关 */
function stockQuery(input) {
  const { params, tokens, codes } = binder();
  const cond = [];
  if (input.items.length) cond.push(`(${tokens('S.ItemCode', input.items)})`);
  if (input.itemGroups.length) cond.push(codes('N.ItmsGrpCod', input.itemGroups));
  return {
    params,
    text: `WITH ${stockCte()}
SELECT TOP (${MAX_CELLS + 1}) S.ItemCode, S.Idx, S.Qty, S.Val, L.LastPrice, L.LastDate,
  N.ItemName, NULLIF(LTRIM(RTRIM(N.Spec)), N'') AS Spec, G.ItmsGrpNam AS GroupName, N.InvntryUom AS Uom
FROM SB S LEFT JOIN LI L ON L.ItemCode = S.ItemCode LEFT JOIN OITM N ON N.ItemCode = S.ItemCode LEFT JOIN OITB G ON G.ItmsGrpCod = N.ItmsGrpCod
${cond.length ? `WHERE ${cond.join(' AND ')}` : ''}
ORDER BY S.ItemCode, S.Idx`,
  };
}

function linesQuery(input) {
  const { where, params } = whereOf(input);
  // 「(无物料编码)」是服务 / 费用行，单据上物料为空，只能全量取后再筛
  const byItem = `N'${input.itemCode}'` !== NO_ITEM;
  return {
    params,
    text: `${eventsCte(byItem)}
SELECT TOP (${MAX_LINES + 1}) CONVERT(char(10), E.DocDate, 120) AS DocDate, E.DocType, E.DocNum, E.CardCode, E.CardName, E.Qty, E.Rev, E.Cost
FROM Ev E ${JOINS} ${where ? `${where} AND` : 'WHERE'} E.ItemCode = @itemCode
ORDER BY E.DocDate DESC, E.DocNum DESC`,
  };
}

async function runQuery(pool, { text, params = [] }, input) {
  const request = pool.request();
  const t = Number(process.env.BI_QUERY_TIMEOUT_MS);
  request.timeout = Number.isFinite(t) && t >= 1000 ? Math.floor(t) : 30000;
  if (input.endMonth) request.input('endMonth', sql.NVarChar(7), input.endMonth).input('months', sql.Int, input.months);
  if (input.itemCode != null) request.input('itemCode', sql.NVarChar(100), input.itemCode);
  for (const p of params) request.input(p.name, p.type, p.value);
  return (await request.query(text)).recordset || [];
}

/** 截止月往前连续 n 个月，早的在前 */
function monthList(endMonth, n) {
  const [y, m] = endMonth.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => {
    const t = y * 12 + m - n + i;
    return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
  });
}

const n6 = (v) => Number(Number(v || 0).toFixed(6));

/** 长表 → 物料列表；cells 每项 = [月份序号, 数量, 收入, 成本, 未开票收入, 无成本行数, 零价行数, 卖出数量, 卖出收入, 卖出成本]（卖出 = 不含退货，单价按它算） */
function shapeItems(rows) {
  const map = new Map();
  for (const r of rows) {
    // SQL Server 比较不分大小写，GROUP BY 出来同一编码只有一种写法
    if (!map.has(r.ItemCode)) map.set(r.ItemCode, { code: r.ItemCode, name: r.ItemName || '', spec: r.Spec || '', group: r.GroupName || '', uom: r.Uom || '', cells: [] });
    map.get(r.ItemCode).cells.push([Number(r.Idx), n6(r.Qty), n6(r.Rev), n6(r.Cost), n6(r.AccRev), Number(r.NoCost) || 0, Number(r.NoPrice) || 0, n6(r.SoldQty), n6(r.SoldRev), n6(r.SoldCost)]);
  }
  return [...map.values()];
}

/** 库存净变动 → 物料编码 → 每个月底的结存数量、金额，最近入库价；moved = 期内有出入库 */
function shapeStock(rows, months) {
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.ItemCode)) {
      map.set(r.ItemCode, {
        info: { code: r.ItemCode, name: r.ItemName || '', spec: r.Spec || '', group: r.GroupName || '', uom: r.Uom || '' },
        moved: false,
        delta: Array.from({ length: months + 1 }, () => [0, 0]),
        last: r.LastPrice == null ? null : n6(r.LastPrice),
        lastDate: r.LastDate || '',
      });
    }
    const it = map.get(r.ItemCode);
    const d = it.delta[Number(r.Idx)];
    if (!d) continue;
    if (Number(r.Idx) > 0) it.moved = true;
    d[0] += Number(r.Qty) || 0;
    d[1] += Number(r.Val) || 0;
  }
  const out = new Map();
  for (const [code, { info, moved, delta, last, lastDate }] of map) {
    let [qty, amt] = delta[0];
    const stock = { qty: [], amt: [], last, lastDate };
    for (const [q, v] of delta.slice(1)) {
      qty += q;
      amt += v;
      stock.qty.push(n6(qty) || 0);
      stock.amt.push(Number(amt.toFixed(2)) || 0);
    }
    out.set(code, { info, stock, listed: moved || Math.abs(qty) > EPS || Math.abs(amt) >= 0.01 });
  }
  return out;
}

/** 有销售的物料带上库存；按范围补上没有销售的（cells 为空） */
function mergeStock(items, stocks, input) {
  const sold = new Set(items.map((x) => x.code));
  const out = input.scope === 'unsold' ? [] : items.map((x) => ({ ...x, stock: stocks.get(x.code)?.stock ?? null }));
  if (input.scope === 'sold' || byCustomer(input)) return out;
  for (const [code, { info, stock, listed }] of stocks) if (listed && !sold.has(code)) out.push({ ...info, cells: [], stock });
  return out;
}

async function runTrend(pool, body) {
  const input = parseInput(body);
  if (input.months < 2) throw new BiParamError('「连续月数」最少 2 个月');
  const [rows, stockRows] = await Promise.all([runQuery(pool, cellsQuery(input), input), runQuery(pool, stockQuery(input), input)]);
  if (rows.length > MAX_CELLS || stockRows.length > MAX_CELLS) throw new BiParamError('数据太多，请缩短月数或加上物料、物料组条件');
  return { months: monthList(input.endMonth, input.months), items: mergeStock(shapeItems(rows), shapeStock(stockRows, input.months), input) };
}

async function runLines(pool, body) {
  const input = parseInput(body, { needItem: true });
  const rows = await runQuery(pool, linesQuery(input), input);
  return {
    truncated: rows.length > MAX_LINES,
    rows: rows.slice(0, MAX_LINES).map((r) => ({ ...r, Qty: n6(r.Qty), Rev: n6(r.Rev), Cost: n6(r.Cost) })),
  };
}

const AUDIT_PARAMS = [
  P_ITEM,
  { name: 'from', type: 'date', label: '起始日期', required: true },
  { name: 'to', type: 'date', label: '截止日期', required: true },
  { name: 'whs', type: 'string', label: '仓库' },
];

/** 库存审计：按过账日期区间和仓库；warehouses = 这个物料有过库存流水的仓库（下拉用） */
async function runAudit(pool, body) {
  const p = resolveParams(AUDIT_PARAMS, body);
  const [from, to] = [p.from.slice(0, 10), p.to.slice(0, 10)];
  if (from > to) throw new BiParamError('「起始日期」不能晚于「截止日期」');
  const params = [
    { name: 'from', type: sql.NVarChar(10), value: from },
    { name: 'to', type: sql.NVarChar(10), value: to },
    { name: 'whs', type: sql.NVarChar(8), value: p.whs },
  ];
  const input = { itemCode: p.itemCode };
  const text = auditSql('CONVERT(date, @from, 120)', 'DATEADD(DAY, 1, CONVERT(date, @to, 120))');
  const [flow, whs] = await Promise.all([
    runQuery(pool, { text: text.replace(/^SELECT /, `SELECT TOP (${MAX_FLOW + 2}) `), params }, input),
    runQuery(pool, { text: `SELECT W.WhsCode, W.WhsName FROM OWHS W WHERE EXISTS (SELECT 1 FROM OINM M WHERE M.ItemCode = @itemCode AND M.Warehouse = W.WhsCode) ORDER BY W.WhsCode` }, input),
  ]);
  // 多出的一行是期初合计
  if (flow.length > MAX_FLOW + 1) throw new BiParamError(`这段时间的库存流水超过 ${MAX_FLOW} 行，请缩短日期范围或选一个仓库`);
  return { ...audit(flow), warehouses: whs.map((w) => ({ value: w.WhsCode, label: `${w.WhsCode} ${w.WhsName || ''}`.trim() })) };
}

async function loadOptions(pool) {
  const list = async (text) => ((await pool.request().query(text)).recordset || []).map((r) => ({ value: String(r.V), label: String(r.L ?? r.V) }));
  const [itemGroups, customerGroups] = await Promise.all([
    list('SELECT ItmsGrpCod AS V, ItmsGrpNam AS L FROM OITB ORDER BY ItmsGrpNam'),
    list("SELECT GroupCode AS V, GroupName AS L FROM OCRG WHERE GroupType = 'C' ORDER BY GroupName"),
  ]);
  return { itemGroups, customerGroups };
}

module.exports = { parseTokens, parseInput, whereOf, cellsQuery, stockQuery, linesQuery, monthList, shapeItems, shapeStock, mergeStock, runTrend, runLines, runAudit, loadOptions, MAX_LINES };
