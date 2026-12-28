/**
 * 多层 BOM 齐套：半成品先用现有库存，不够的部分再往下拆到原料，算最多能做多少个成品。
 *
 * 输入行（每行一条 BOM 关系，已按「父件 + 子件」合并）：
 *   Father, ItemCode, UnitQty（做 1 个父件的用量）, ItemName, Spec, Uom, InvntItem（'Y' / 'N'）, Available, HasBom, Lvl
 *
 * 规则：
 * - 有下级的物料 = 半成品：需求先扣现有可用，差额按它的 BOM 展开；没有下级的 = 原料，差额就是缺料
 * - 不管库存但有下级（虚拟件）：没有库存可扣，直接往下拆；不管库存又没有下级（费用、服务）：不参与
 * - 同一物料出现在多层 / 多个父件下时，需求合并后只扣一次库存，所以必须按拓扑顺序（父件都算完再算子件）
 * - 可用为负按 0
 *
 * 求最大值：某原料的需求是产量 Q 的凸分段线性函数（扣库存 = max(0, ·)）。从 Q = ∞ 起，取当前线段的解析式
 * a·Q + b 解出需求 = 可用的 Q，再换到新 Q 所在的线段重解；凸函数保证单调下降、有限步到达精确解，不用试数。
 */
const EPS = 1e-9;
/** SQL 往下展开的最大层数，与 stock-kit.js 一致；也用来截断循环引用 */
const MAX_LEVEL = 10;

const SUMMARY_COLUMNS = { MaxBuild: 'decimal', Bottleneck: 'nvarchar', SemiCount: 'int', MakeCount: 'int', BuildText: 'nvarchar' };
const LINE_COLUMNS = {
  ItemCode: 'nvarchar', ItemName: 'nvarchar', Spec: 'nvarchar', Lvl: 'int', Kind: 'nvarchar', MaxBuild: 'decimal', Available: 'decimal',
  UnitQty: 'decimal', NeedQty: 'decimal', MakeQty: 'decimal', Uom: 'nvarchar', Note: 'nvarchar',
};

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round = (n) => Math.round(n * 1e6) / 1e6;

/** 整理成按拓扑顺序排列的节点；有循环引用时 cycle = 涉及的物料 */
function buildGraph(rows, rootCode) {
  // SQL Server 默认不分大小写，参数的写法可能和 BOM 里的不一样
  const keyOf = (c) => String(c ?? '').trim().toUpperCase();
  const root = { key: keyOf(rootCode), kids: [], parents: 0 };
  const nodes = new Map([[root.key, root]]);
  const nodeOf = (code) => {
    const key = keyOf(code);
    if (!nodes.has(key)) nodes.set(key, { key, kids: [], parents: 0 });
    return nodes.get(key);
  };
  for (const r of rows) {
    const child = nodeOf(r.ItemCode);
    if (child !== root) {
      Object.assign(child, {
        code: r.ItemCode, name: r.ItemName || '', spec: r.Spec || null, uom: r.Uom || '', stocked: r.InvntItem !== 'N',
        hasBom: !!r.HasBom, lvl: Math.max(child.lvl || 0, num(r.Lvl)),
      });
      child.available = child.stocked ? num(r.Available) : 0;
      child.usable = Math.max(0, child.available);
    }
    const qty = num(r.UnitQty);
    if (qty <= 0) continue;
    nodeOf(r.Father).kids.push({ node: child, qty });
    child.parents += 1;
  }
  const order = [];
  const left = new Map([...nodes.values()].map((n) => [n, n.parents]));
  const queue = left.get(root) === 0 ? [root] : [];
  while (queue.length) {
    const n = queue.pop();
    order.push(n);
    for (const k of n.kids) {
      left.set(k.node, left.get(k.node) - 1);
      if (left.get(k.node) === 0) queue.push(k.node);
    }
  }
  const cycle = [...nodes.values()].filter((n) => left.get(n) > 0).map((n) => n.code ?? String(rootCode));
  return { root, order, items: order.filter((n) => n !== root), cycle };
}

const isLeaf = (n) => n.kids.length === 0 && n.stocked;
const isSemi = (n) => n.kids.length > 0 && n.stocked;

/** 产量为 Q 时各物料的需求，写成 a·Q + b；netting = false 时不扣库存（用来算单位总用量） */
function demand({ root, order }, Q, netting = true) {
  const need = new Map(order.map((n) => [n, { a: 0, b: 0, value: 0, short: 0 }]));
  need.get(root).a = 1;
  for (const n of order) {
    const d = need.get(n);
    const usable = n === root || !netting ? 0 : n.usable;
    d.value = d.a > 0 ? d.a * Q + d.b : 0;
    d.short = d.value > usable + EPS * Math.max(1, usable) ? d.value - usable : 0;
    if (d.short <= 0) continue;
    for (const k of n.kids) {
      const c = need.get(k.node);
      c.a += d.a * k.qty;
      c.b += (d.b - usable) * k.qty;
    }
  }
  return need;
}

/** 只看这一种原料时最多能做多少 */
function maxByLeaf(graph, leaf) {
  let Q = Infinity;
  for (let i = 0; i <= graph.order.length + 1; i++) {
    const d = demand(graph, Q).get(leaf);
    if (d.short <= 0) break;
    const next = Math.max(0, (leaf.usable - d.b) / d.a);
    if (!(next < Q)) break;
    Q = next;
  }
  return Q;
}

function solve(rows, rootCode) {
  const graph = buildGraph(rows, rootCode);
  if (graph.cycle.length) return { graph, limits: new Map(), max: null, leaf: null };
  const limits = new Map(graph.items.filter(isLeaf).map((n) => [n, maxByLeaf(graph, n)]));
  let leaf = null;
  for (const [n, q] of limits) if (!leaf || q < limits.get(leaf)) leaf = n;
  return { graph, limits, leaf, max: leaf ? limits.get(leaf) : null };
}

const nameOf = (n) => `${n.code} ${n.name}`.trim();

/** 一行汇总：最多能做多少、瓶颈料、要现做几种半成品 */
function summarize(rows, rootCode) {
  const { graph, leaf, max } = solve(rows, rootCode);
  const out = { MaxBuild: null, Bottleneck: null, SemiCount: graph.items.filter(isSemi).length, MakeCount: 0, BuildText: '' };
  if (rows.length === 0) return { ...out, BuildText: '无 BOM' };
  if (graph.cycle.length) return { ...out, BuildText: `BOM 有循环引用，算不了：${graph.cycle.slice(0, 3).join('、')}` };
  if (!leaf) return { ...out, BuildText: '没有受库存限制的料' };
  const need = demand(graph, max);
  out.MaxBuild = round(max);
  out.Bottleneck = nameOf(leaf);
  out.MakeCount = graph.items.filter((n) => isSemi(n) && need.get(n).short > 0).length;
  const parts = [`瓶颈：${out.Bottleneck}${leaf.lvl > 1 ? `（第 ${leaf.lvl} 层）` : ''}`];
  if (out.SemiCount === 0) parts.push('没有半成品');
  else if (out.MakeCount > 0) parts.push(`要现做 ${out.MakeCount} 种半成品`);
  if (graph.items.some((n) => n.hasBom && n.kids.length === 0 && n.lvl >= MAX_LEVEL)) parts.push(`超过 ${MAX_LEVEL} 层的没再往下拆`);
  return { ...out, BuildText: parts.join('；') };
}

/** 各层用料：原料按够做数量从少到多（第一行就是瓶颈），然后是半成品 / 虚拟件 */
function explodeLines(rows, rootCode) {
  const { graph, limits, max } = solve(rows, rootCode);
  if (graph.cycle.length) return [];
  const need = demand(graph, max ?? 0);
  const full = demand(graph, 1, false);
  const tight = max == null ? -1 : max + Math.max(1e-6, max * 1e-9);
  return graph.items
    .filter((n) => n.stocked || n.kids.length > 0)
    .map((n) => {
      const d = need.get(n);
      const limit = limits.get(n);
      const making = n.kids.length > 0 && d.short > 0;
      return {
        ItemCode: n.code,
        ItemName: n.name,
        Spec: n.spec,
        Lvl: n.lvl,
        Kind: isLeaf(n) ? '原料' : n.stocked ? '半成品' : '虚拟件',
        MaxBuild: limit == null ? null : round(limit),
        Available: n.stocked ? round(n.available) : null,
        UnitQty: round(full.get(n).value),
        NeedQty: round(d.value),
        MakeQty: making && n.stocked ? round(d.short) : null,
        Uom: n.uom,
        Note: limit != null && limit <= tight ? '瓶颈' : making && n.stocked ? '要现做' : '',
      };
    })
    .sort((x, y) => (x.MaxBuild == null) - (y.MaxBuild == null) || (x.MaxBuild ?? 0) - (y.MaxBuild ?? 0) || x.Lvl - y.Lvl || String(x.ItemCode).localeCompare(String(y.ItemCode)));
}

module.exports = { summarize, explodeLines, SUMMARY_COLUMNS, LINE_COLUMNS, MAX_LEVEL };
