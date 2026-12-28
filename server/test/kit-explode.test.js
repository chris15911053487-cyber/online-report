const test = require('node:test');
const assert = require('node:assert/strict');
const { summarize, explodeLines, LINE_COLUMNS } = require('../src/kit-explode');
const { computeOf, applyCompute } = require('../src/bi-compute');

/** edges: [父, 子, 用量]；stock: { 物料: 可用 }；noStock: 不管库存的物料 */
function rowsOf(edges, stock = {}, noStock = []) {
  const fathers = new Set(edges.map((e) => e[0]));
  const lvl = (code, seen = []) => (seen.includes(code) ? 0 : Math.max(0, ...edges.filter((e) => e[1] === code).map((e) => lvl(e[0], [...seen, code]) + 1)));
  return edges.map(([Father, ItemCode, UnitQty]) => ({
    Father, ItemCode, UnitQty, ItemName: `${ItemCode}名`, Spec: ItemCode === 'C' ? '5kg' : null, Uom: '个', InvntItem: noStock.includes(ItemCode) ? 'N' : 'Y',
    Available: stock[ItemCode] ?? 0, HasBom: fathers.has(ItemCode) ? 1 : 0, Lvl: lvl(ItemCode),
  }));
}
const max = (...a) => summarize(rowsOf(...a), 'A').MaxBuild;

test('半成品先用现有的，不够再拆到原料', () => {
  const rows = rowsOf([['A', 'B', 1], ['A', 'C', 2], ['B', 'D', 3]], { B: 5, C: 100, D: 300 });
  const r = summarize(rows, 'A');
  assert.equal(r.MaxBuild, 50);
  assert.equal(r.Bottleneck, 'C C名');
  assert.deepEqual([r.SemiCount, r.MakeCount], [1, 1]);
  assert.equal(r.BuildText, '瓶颈：C C名；要现做 1 种半成品');
  const lines = explodeLines(rows, 'A');
  assert.deepEqual(lines.map((l) => [l.ItemCode, l.MaxBuild, l.NeedQty, l.MakeQty, l.Note]), [
    ['C', 50, 100, null, '瓶颈'], ['D', 105, 135, null, ''], ['B', null, 50, 45, '要现做'],
  ]);
  assert.deepEqual(Object.keys(lines[0]), Object.keys(LINE_COLUMNS));
  assert.deepEqual(lines.map((l) => l.Spec), ['5kg', null, null]);
});

test('同一种料在几层都用到：需求合并，只扣一次库存', () => {
  // 每个 A 直接用 1 个 D，另经 B 用 2 个 D
  assert.equal(max([['A', 'D', 1], ['A', 'B', 1], ['B', 'D', 2]], { D: 30 }), 10);
  // 有 4 个现成的 B：Q + 2(Q - 4) = 30
  assert.equal(max([['A', 'D', 1], ['A', 'B', 1], ['B', 'D', 2]], { D: 30, B: 4 }), 12.666667);
  // 半成品 S 被两个父件共用，只有 6 个：2Q - 6 = 10
  assert.equal(max([['A', 'B', 1], ['A', 'C', 1], ['B', 'S', 1], ['C', 'S', 1], ['S', 'R', 1]], { S: 6, R: 10 }), 8);
});

test('虚拟件直接往下拆；不管库存又没有下级的不参与；可用为负按 0', () => {
  assert.equal(max([['A', 'V', 1], ['V', 'D', 2], ['A', 'FEE', 1]], { D: 8, V: 99 }, ['V', 'FEE']), 4);
  assert.equal(max([['A', 'B', 1], ['B', 'D', 1]], { B: -5, D: 7 }), 7);
  const zero = summarize(rowsOf([['A', 'D', 1]], { D: -2 }), 'A');
  assert.deepEqual([zero.MaxBuild, zero.BuildText], [0, '瓶颈：D D名；没有半成品']);
});

test('无 BOM、循环引用、没有受限的料：给说明，不给数字', () => {
  assert.deepEqual([summarize([], 'A').MaxBuild, summarize([], 'A').BuildText], [null, '无 BOM']);
  const loop = rowsOf([['A', 'B', 1], ['B', 'C', 1], ['C', 'B', 1]], { B: 1 });
  assert.equal(summarize(loop, 'A').MaxBuild, null);
  assert.match(summarize(loop, 'A').BuildText, /循环引用/);
  assert.deepEqual(explodeLines(loop, 'A'), []);
  assert.equal(summarize(rowsOf([['A', 'FEE', 1]], {}, ['FEE']), 'A').BuildText, '没有受库存限制的料');
});

test('物料编码大小写与参数不一致也能算', () => {
  assert.equal(summarize(rowsOf([['A', 'D', 2]], { D: 10 }), 'a').MaxBuild, 5);
});

test('随机 BOM：与逐个产量模拟领料（二分）的结果一致，且不小于只算一层', () => {
  let seed = 7;
  const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let t = 0; t < 300; t++) {
    const N = 4 + rnd(8);
    const names = ['A', ...Array.from({ length: N }, (_, i) => `P${i}`)];
    const edges = [];
    for (let i = 1; i < names.length; i++) {
      const ps = new Set([names[rnd(i)], ...(rnd(2) ? [names[rnd(i)]] : [])]);
      for (const p of ps) edges.push([p, names[i], 1 + rnd(4)]);
    }
    const stock = Object.fromEntries(names.slice(1).map((n) => [n, rnd(3) ? rnd(60) : 0]));
    const leaf = (n) => !edges.some((e) => e[0] === n);
    // names 本身就是拓扑顺序
    const ok = (Q) => {
      const need = { A: Q };
      for (const n of names) {
        const short = (need[n] || 0) - (n === 'A' ? 0 : stock[n]);
        if (short <= 1e-9) continue;
        if (leaf(n)) return false;
        for (const [, c, q] of edges.filter((e) => e[0] === n)) need[c] = (need[c] || 0) + short * q;
      }
      return true;
    };
    let lo = 0;
    let hi = 1e4;
    for (let i = 0; i < 60; i++) ok((lo + hi) / 2) ? (lo = (lo + hi) / 2) : (hi = (lo + hi) / 2);
    const got = max(edges, stock);
    assert.ok(Math.abs(got - lo) < 1e-4, `第 ${t} 组：${got} ≠ ${lo} ${JSON.stringify({ edges, stock })}`);
    const single = Math.min(...edges.filter((e) => e[0] === 'A').map(([, c, q]) => stock[c] / q));
    assert.ok(got >= single - 1e-6);
  }
});

test('@compute：识别注释、未知名称报错、明细读不全时不给结果', () => {
  assert.equal(computeOf('SELECT 1 AS x'), null);
  assert.throws(() => computeOf('SELECT 1 -- @compute nope'), /不存在/);
  assert.throws(() => computeOf('SELECT 1 -- @compute constructor'), /不存在/);
  const p = computeOf('SELECT 1\n-- @compute kit-lines');
  const rows = rowsOf([['A', 'C', 1], ['A', 'D', 1]], { C: 1, D: 2 });
  const r = applyCompute(p, { rows, truncated: false }, { itemCode: 'A' }, 1);
  assert.deepEqual([r.rows.length, r.truncated, r.columns[0]], [1, true, 'ItemCode']);
  assert.throws(() => applyCompute(p, { rows, truncated: true }, { itemCode: 'A' }, 1), /无法计算/);
});
