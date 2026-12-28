const test = require('node:test');
const assert = require('node:assert/strict');
const { validateQueryInput } = require('../src/bi-queries');
const { validateChartInput } = require('../src/bi-charts');
const { validateDashboardInput } = require('../src/bi-dashboards');
const { computeOf } = require('../src/bi-compute');
const tpl = require('../src/bi-templates/stock-kit');

test('库存与齐套模板：查询、图表、看板都通过保存时的校验', () => {
  const queries = new Map();
  for (const q of tpl.queries) {
    const r = validateQueryInput(q);
    assert.ok(r.ok, `${q.queryKey}: ${r.error}`);
    queries.set(q.queryKey, r.value);
  }
  const charts = new Map();
  for (const c of tpl.charts) {
    const r = validateChartInput(c, queries);
    assert.ok(r.ok, `${c.chartKey}: ${r.error}`);
    charts.set(c.chartKey, r.value);
  }
  const r = validateDashboardInput(tpl.buildDashboard(), { charts, queries });
  assert.ok(r.ok, r.error);
  assert.equal(r.value.cards.length, tpl.charts.length);
  assert.equal(charts.get('fg_overview').encoding.list.title, 'ItemName');
  assert.equal(charts.get('fg_overview').encoding.list.note, 'Spec');
  // 凡是显示物料名称的表格都带规格；引用了查询里没有的列会报错
  const tables = [...charts.values()].flatMap((c) => [c, ...(c.drill || [])]).flatMap((c) => c.encoding.columns || []).filter((c) => c.column === 'ItemName');
  assert.ok(tables.length >= 6 && tables.every((c) => c.subColumn === 'Spec'));
  const fg = tpl.charts.find((c) => c.chartKey === 'fg_shared_parts');
  const bad = validateChartInput({ ...fg, encoding: { columns: [{ column: 'ItemName', subColumn: 'Nope' }] } }, queries);
  assert.match(bad.error || JSON.stringify(bad.value.warnings || ''), /Nope/);
  assert.deepEqual(charts.get('fg_overview').encoding.list.metrics.map((m) => m.column), ['OnHand', 'Available', 'StockDays']);
  assert.deepEqual([...charts.values()].filter((c) => c.type === 'kpi').map((c) => c.encoding.value), ['OnHand', 'Available', 'MaxBuild', 'TotalSupply', 'MaxBuild']);
  assert.deepEqual([...new Set(r.value.cards.map((c) => c.tab))], ['成品', '共用子件']);
  assert.deepEqual(r.value.filters.map((f) => [f.name, f.hidden]), [['itemCode', true]]);
  for (const q of queries.values()) for (const p of q.params) if (p.name === 'planQty') assert.equal(p.required, false);
});

test('库存与齐套模板：声明的输出列都在 SQL 里', () => {
  for (const q of tpl.queries) {
    // 取数后计算的查询：最终列由 bi-compute 给出
    const compute = computeOf(q.sqlText);
    if (compute) {
      assert.deepEqual(q.columns.map((c) => c.column).sort(), Object.keys(compute.columns).sort(), q.queryKey);
      continue;
    }
    for (const c of q.columns) assert.match(q.sqlText, new RegExp(`\\b${c.column}\\b`), `${q.queryKey}.${c.column}`);
  }
});

test('库存与齐套模板：不用 SQL Server 2016 以上才有的函数（客户库版本较低）', () => {
  for (const q of tpl.queries) {
    assert.doesNotMatch(q.sqlText, /\b(OPENJSON|JSON_VALUE|STRING_SPLIT|STRING_AGG|CONCAT_WS|TRIM|GREATEST|LEAST)\s*\(/i, q.queryKey);
  }
});
