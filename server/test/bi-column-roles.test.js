const test = require('node:test');
const assert = require('node:assert/strict');
const { validateQueryInput, rowToQuery } = require('../src/bi-queries');
const { validateChartInput, restrictEncoding, expandDashboard } = require('../src/bi-charts');
const { validateDashboardInput, filterDashboardForRoles } = require('../src/bi-dashboards');
const { createBiExecutor } = require('../src/bi-exec');
const { previewAgentCatalog } = require('../src/agent-context');
const tpl = require('../src/bi-templates/stock-kit');

const queries = tpl.queries.map((q) => {
  const columns = q.columns.map((c) => (c.roles ? { ...c, roles: ['management'] } : c));
  const r = validateQueryInput({ ...q, columns, roles: ['warehouse', 'management'] });
  assert.ok(r.ok, r.error);
  return r.value;
});
const byKey = new Map(queries.map((q) => [q.queryKey, q]));
const kit = byKey.get('bom_kit_lines');
const charts = tpl.charts.map((c) => validateChartInput(c, byKey).value);
const dashboard = expandDashboard(validateDashboardInput(tpl.buildDashboard()).value, charts, queries);
const COST = /CostPrice|CostAmt/;

test('列的可见角色：保存、读回都保留；不写 = 不限制', () => {
  const row = { query_key: 'q', columns_json: JSON.stringify(kit.columns) };
  const cols = rowToQuery(row).columns;
  assert.deepEqual(cols.find((c) => c.column === 'CostAmt').roles, ['management']);
  assert.equal('roles' in cols.find((c) => c.column === 'OnHand'), false);
});

test('取数：没有权限的角色拿不到成本列，缓存也不串', async () => {
  let calls = 0;
  const execute = async () => {
    calls += 1;
    return { columns: ['ItemCode', 'CostPrice', 'CostAmt'], columnTypes: { ItemCode: 'nvarchar', CostPrice: 'decimal' }, rows: [{ ItemCode: 'A', CostPrice: 2, CostAmt: 4 }], rowCount: 1 };
  };
  const exec = createBiExecutor({ execute });
  const run = (roles) => exec.run({ pool: null, query: kit, params: { itemCode: 'X' }, roles });
  for (const roles of [['management'], ['admin']]) assert.equal((await run(roles)).rows[0].CostAmt, 4);
  for (let i = 0; i < 2; i++) {
    const r = await run(['warehouse']);
    assert.deepEqual(r.rows, [{ ItemCode: 'A' }]);
    assert.deepEqual(r.columns, ['ItemCode']);
    assert.deepEqual(r.columnTypes, { ItemCode: 'nvarchar' });
  }
  assert.equal(calls, 3);
  assert.equal((await run([])).rows[0].CostPrice, undefined);
});

test('看板：没有权限时表格、下钻、合计、列语义里都没有成本列，其余照旧', () => {
  const low = filterDashboardForRoles(dashboard, queries, ['warehouse']);
  assert.doesNotMatch(JSON.stringify(low), COST);
  const card = low.cards.find((c) => c.id === 'kit_lines');
  assert.equal(card.drill.length, 2);
  assert.equal(card.encoding.sumMode, undefined, '不能退回自动合计其它列');
  assert.equal(low.cards.length, dashboard.cards.length);

  const high = filterDashboardForRoles(dashboard, queries, ['management']).cards.find((c) => c.id === 'kit_lines');
  for (const v of [high, ...high.drill]) {
    assert.deepEqual(v.encoding.sumColumns, ['CostAmt']);
    assert.match(v.encoding.sumMissing, /没有成本价/);
  }
});

test('AI 查询目录：输出列按角色过滤，预览提示缺哪些列', () => {
  const p = previewAgentCatalog({ dashboard: { ...dashboard, enabled: true }, queries }, ['warehouse', 'management']);
  assert.doesNotMatch(p.views[0].catalog, COST);
  assert.match(p.views[0].hidden.map((h) => h.reason).join(), /成本价、成本金额/);
  assert.match(p.views[1].catalog, COST);
});

test('restrictEncoding：数值列受限时整张卡片不显示；多系列只去掉受限的', () => {
  const hidden = new Set(['cost']);
  assert.equal(restrictEncoding({ value: 'Cost' }, 'kpi', hidden), null);
  assert.equal(restrictEncoding({ dimension: 'M', values: ['Cost'] }, 'bar', hidden), null);
  assert.deepEqual(restrictEncoding({ dimension: 'M', values: ['Cost', 'Rev'] }, 'bar', hidden), { dimension: 'M', values: ['Rev'] });
});
