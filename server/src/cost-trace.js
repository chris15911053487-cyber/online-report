/**
 * 加权价来源：把一个物料的库存流水从头推一遍，算每笔入库前后的加权价，以及当前加权价由哪些入库单构成。
 *
 * 输入行（SQL 已按过账先后排好；相邻的普通出库已合并成一行）：
 *   TransType, DocDate（YYYY-MM-DD）, DocNum, Party, WorkOrder, InQty, OutQty, TransValue（入为正、出为负）, EvalSystem, SapAvg
 *
 * 规则：
 * - 结存数量 / 金额直接累加流水，加权价 = 结存金额 ÷ 结存数量，不另外套公式，所以和 SAP 过账一致
 * - 当前构成：移动平均不记录出的是哪一批，按「每次出库各来源同比例减少」推算；各来源对加权价的贡献相加 = 加权价
 * - 只动金额不动数量的（到岸成本、发票价差、重估）单独作为来源；出库金额与当时加权价的差记入「出库价差」
 * - 结存到 0 或负数时来源清空；负库存后再入库，剩下的数量全部算这张入库单的
 */
const { BiParamError } = require('./bi-params');

const EPS = 1e-6;
/** 构成里最多逐张列出的来源数，其余合并成一行 */
const MAX_SOURCES = 30;

const SUMMARY_COLUMNS = { AvgPrice: 'decimal', Qty: 'decimal', Amount: 'decimal', SapAvg: 'decimal', Method: 'nvarchar', LastPrice: 'decimal', NowText: 'nvarchar' };
const LINE_COLUMNS = {
  DocDate: 'nvarchar', SourceType: 'nvarchar', DocNum: 'nvarchar', Party: 'nvarchar', Qty: 'decimal', UnitPrice: 'decimal', Amount: 'decimal',
  QtyAfter: 'decimal', AvgBefore: 'decimal', AvgAfter: 'decimal', AvgChange: 'decimal',
};
const SOURCE_COLUMNS = {
  SourceType: 'nvarchar', DocNum: 'nvarchar', DocDate: 'nvarchar', Party: 'nvarchar', RemainQty: 'decimal', UnitPrice: 'decimal', Amount: 'decimal',
  QtyShare: 'decimal', Contribution: 'decimal',
};

const METHODS = { A: '移动平均', S: '标准成本', F: '先进先出', B: '批次 / 序列号' };
const TYPES = {
  '-2': '期初余额', 13: '应收发票', 14: '应收贷项', 15: '销售交货', 16: '销售退货', 18: '采购发票', 19: '采购贷项', 20: '采购收货', 21: '采购退货',
  58: '库存更新', 59: '收货', 60: '发货', 69: '到岸成本', 162: '库存重估', 10000071: '盘点过账', 310000001: '期初余额',
};

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round = (n, d = 6) => (n == null || !Number.isFinite(n) ? null : Number(n.toFixed(d)));
const isZero = (n) => Math.abs(n) < EPS;

function typeName(r) {
  if (Number(r.TransType) === 59 && r.WorkOrder) return '生产入库';
  // 采购发票只动金额 = 与收货价的差额
  if (Number(r.TransType) === 18 && isZero(num(r.InQty) - num(r.OutQty))) return '发票价差';
  return TYPES[r.TransType] || `其他（${r.TransType}）`;
}
/** 对方：生产入库写生产订单号，其余写供应商 / 客户 */
const partyOf = (r) => (Number(r.TransType) === 59 && r.WorkOrder ? `生产订单 ${r.WorkOrder}` : String(r.Party || ''));

/** 逐笔推算：steps = 会影响加权价的流水，sources = 现存来源 */
function replay(rows) {
  let qty = 0;
  let value = 0;
  let sources = [];
  const steps = [];
  const avg = () => (qty > EPS ? value / qty : null);
  for (const r of rows) {
    const dq = num(r.InQty) - num(r.OutQty);
    const dv = num(r.TransValue);
    if (isZero(dq) && isZero(dv)) continue;
    const before = { qty, value, avg: avg() };
    qty += dq;
    value += dv;
    if (isZero(qty)) qty = 0;
    const src = { type: typeName(r), docNum: String(r.DocNum ?? ''), date: String(r.DocDate || ''), party: partyOf(r) };
    if (qty <= EPS) sources = [];
    else if (before.qty <= EPS) sources = [{ ...src, qty, value }];
    else if (dq > EPS) sources.push({ ...src, qty: dq, value: dv });
    else if (isZero(dq)) sources.push({ ...src, qty: 0, value: dv });
    else {
      const keep = qty / before.qty;
      sources = sources.map((s) => ({ ...s, qty: s.qty * keep, value: s.value * keep }));
      const diff = value - before.value * keep;
      if (!isZero(diff)) {
        const adj = sources.find((s) => s.adj);
        if (adj) adj.value += diff;
        else sources.push({ type: '出库价差', docNum: '', date: '', party: '', qty: 0, value: diff, adj: true });
      }
    }
    const after = avg();
    // 普通出库按加权价走，不改变加权价，不列
    const ordinary = dq < 0 && [13, 15, 60].includes(Number(r.TransType));
    if (!ordinary) steps.push({ ...src, qty: dq, value: dv, before, after: { qty, value, avg: after } });
  }
  return { qty, value, avg: avg(), sources, steps };
}

const firstRow = (rows) => rows[0] || {};
const methodOf = (rows) => METHODS[firstRow(rows).EvalSystem] || String(firstRow(rows).EvalSystem || '');

/** 窗口第一天：截止月往前数 months 个月 */
function windowStart(params) {
  const m = /^(\d{4})-(\d{2})/.exec(String(params?.endMonth || ''));
  if (!m) return '';
  const t = Number(m[1]) * 12 + Number(m[2]) - 1 - (Math.max(1, num(params.months) || 1) - 1);
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}-01`;
}

function summarize(rows) {
  if (rows.length === 0) return [];
  const r = replay(rows);
  const last = [...r.steps].reverse().find((s) => s.qty > EPS && ['采购收货', '采购发票', '生产入库', '收货'].includes(s.type));
  const lastPrice = last ? last.value / last.qty : null;
  const text = r.qty > EPS ? `${methodOf(rows)}；最近入库 ${last ? `${last.date} ${last.type}` : '无'}` : `${methodOf(rows)}；结存为 0 或负数，没有加权价`;
  return [{
    AvgPrice: round(r.avg), Qty: round(r.qty), Amount: round(r.value, 2), SapAvg: round(num(firstRow(rows).SapAvg)), Method: methodOf(rows),
    LastPrice: round(lastPrice), NowText: text,
  }];
}

/** 变动过程：窗口内的逐笔（新的在前），窗口以前的合成一行「期初结存」 */
function lines(rows, params) {
  const { steps } = replay(rows);
  const start = windowStart(params);
  // 按过账顺序找分界：第一笔日期进入窗口的流水
  const at = steps.findIndex((s) => s.date >= start);
  const shown = at < 0 ? [] : steps.slice(at);
  const open = at < 0 ? steps[steps.length - 1]?.after : shown[0].before;
  const out = shown.map((s) => ({
    DocDate: s.date, SourceType: s.type, DocNum: s.docNum, Party: s.party, Qty: round(s.qty), UnitPrice: isZero(s.qty) ? null : round(s.value / s.qty), Amount: round(s.value, 2),
    QtyAfter: round(s.after.qty), AvgBefore: round(s.before.avg), AvgAfter: round(s.after.avg),
    AvgChange: s.before.avg == null || s.after.avg == null ? null : round(s.after.avg - s.before.avg),
  }));
  if (open && !isZero(open.qty)) {
    out.unshift({
      DocDate: '', SourceType: '期初结存', DocNum: '', Party: '', Qty: round(open.qty), UnitPrice: round(open.avg), Amount: round(open.value, 2),
      QtyAfter: round(open.qty), AvgBefore: null, AvgAfter: round(open.avg), AvgChange: null,
    });
  }
  return out.reverse();
}

/** 当前构成：各来源剩多少、对加权价贡献多少（相加 = 加权价） */
function composition(rows) {
  if (rows.length === 0) return [];
  const ev = firstRow(rows).EvalSystem;
  if (ev !== 'A') throw new BiParamError(`该物料按「${methodOf(rows)}」计价，不是移动平均，没有加权构成；请看上面的入库记录`);
  const r = replay(rows);
  if (r.qty <= EPS) return [];
  const row = (s) => ({
    SourceType: s.type, DocNum: s.docNum, DocDate: s.date, Party: s.party, RemainQty: s.qty > EPS ? round(s.qty) : null,
    UnitPrice: s.qty > EPS ? round(s.value / s.qty) : null, Amount: round(s.value, 2), QtyShare: round(s.qty / r.qty), Contribution: round(s.value / r.qty),
  });
  // 舍入造成的极小差额不单独列
  const sorted = r.sources.filter((s) => !s.adj || Math.abs(s.value / r.qty) >= 0.00005).sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  const rest = sorted.slice(MAX_SOURCES);
  const out = sorted.slice(0, MAX_SOURCES).map(row);
  if (rest.length) {
    out.push(row({ type: `其余 ${rest.length} 笔`, docNum: '', date: '', party: '', qty: rest.reduce((a, s) => a + s.qty, 0), value: rest.reduce((a, s) => a + s.value, 0) }));
  }
  return out;
}

module.exports = { replay, summarize, lines, composition, windowStart, SUMMARY_COLUMNS, LINE_COLUMNS, SOURCE_COLUMNS };
