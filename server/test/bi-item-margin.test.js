const test = require('node:test');
const assert = require('node:assert/strict');
const { validateQueryInput } = require('../src/bi-queries');
const { validateChartInput } = require('../src/bi-charts');
const { validateDashboardInput } = require('../src/bi-dashboards');
const { computeOf } = require('../src/bi-compute');
const tpl = require('../src/bi-templates/item-margin');

test('单品毛利模板：查询、图表、看板都通过保存时的校验', () => {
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
  assert.deepEqual([...new Set(r.value.cards.map((c) => c.tab))], ['全部物料', '单品明细']);
  const enc = charts.get('margin_items').encoding;
  assert.deepEqual(enc.selectFilter, { filter: 'itemCode', column: 'ItemCode', tab: '单品明细' });
  assert.equal(enc.columns.find((c) => c.column === 'Trend').format, 'spark');
  assert.equal(enc.columns.find((c) => c.column === 'M12').labelColumn, 'L12');
  assert.equal(enc.columns.find((c) => c.column === 'ItemName').subColumn, 'Spec');
  const drill = charts.get('item_month_table').drill[0].encoding;
  assert.equal(drill.barStyle, 'cell');
  // 数字卡和数据表的负数都标红
  for (const c of charts.values()) if (c.type === 'kpi' || (c.type === 'table' && !c.encoding.record)) assert.equal(c.encoding.negativeRed, true, c.chartKey);
  // 单品明细最上面是物料信息
  assert.equal(r.value.cards.find((c) => c.tab === '单品明细').chartKey, 'item_info');
  assert.deepEqual(charts.get('item_info').encoding.record, { title: 'ItemName' });
  assert.equal(drill.splitTotals.ratios.length, 3);
  const bad = { ...tpl.charts.find((c) => c.chartKey === 'item_month_table'), drill: undefined };
  assert.match(validateChartInput({ ...bad, encoding: { ...bad.encoding, barStyle: 'x' } }, queries).error, /barStyle/);
  assert.match(validateChartInput({ ...bad, encoding: { ...bad.encoding, splitTotals: { column: 'Qty' } } }, queries).error, /splitTotals/);
  // 价格敏感：模板自身不放开任何角色，由安装脚本按现有角色设置
  for (const q of queries.values()) assert.deepEqual(q.roles, []);
});

test('单品毛利模板：声明的输出列都在 SQL 里', () => {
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

test('单品毛利模板：不用 SQL Server 2016 以上才有的函数（客户库版本较低）', () => {
  for (const q of tpl.queries) {
    assert.doesNotMatch(q.sqlText, /\b(OPENJSON|JSON_VALUE|STRING_SPLIT|STRING_AGG|CONCAT_WS|TRIM|GREATEST|LEAST)\s*\(/i, q.queryKey);
  }
});
