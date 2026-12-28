/**
 * 安装「单品毛利走势」看板（定义见 src/bi-templates/item-margin.js）：
 *   npm run install-bi-item-margin                        只试运行：只读查询，打印结果和对账，不写库
 *   npm run install-bi-item-margin -- --install           试运行全部通过后写入
 *   可选：--item=Y01-002                                  试运行用的物料（不写 = 毛利最高的那个）
 *   可选：--month=2026-11 --months=6                      试运行的截止月份、连续月数
 *   可选：--roles=management                              除管理员外还能看的角色标识，多个用逗号分隔（不写 = 自动找名称为「管理层」的角色）
 *   可选：--force                                         更新同名的查询 / 图表 / 看板（默认保留已有的）；角色、首页设置与启用状态沿用现有的；
 *                                                         旧版的「加权价构成」「加权价变动过程」没有别处引用时一并删除
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), override: true });

const { getPool, sql } = require('../src/db');
const { loadAppRoles } = require('../src/roles');
const { validateQueryInput, listAllQueries, upsertQuery, deleteQuery } = require('../src/bi-queries');
const { validateChartInput, listAllCharts, upsertChart, deleteChart, chartUsesQuery } = require('../src/bi-charts');
const { validateDashboardInput, getDashboard, listAllDashboards, upsertDashboard } = require('../src/bi-dashboards');
const { executeQuery } = require('../src/bi-exec');
const { resolveParams } = require('../src/bi-params');
const tpl = require('../src/bi-templates/item-margin');

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const opt = (name, fallback) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) || fallback;
const KEY = 'item_margin';

function must(r, what) {
  if (!r.ok) throw new Error(`${what}：${r.error}`);
  return r.value;
}

/** 可见角色：只接受系统里已有的角色 */
async function pickRoles(pool) {
  const all = await loadAppRoles(pool);
  const text = all.map((r) => `${r.roleKey}（${r.label}）`).join('、');
  const wanted = opt('roles', '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const unknown = wanted.filter((k) => !all.some((r) => r.roleKey === k));
  if (unknown.length) throw new Error(`没有这些角色：${unknown.join('、')}；现有角色：${text}`);
  const roles = wanted.length ? wanted : all.filter((r) => r.label.trim() === '管理层').map((r) => r.roleKey);
  console.log(roles.length ? `可见角色：管理员、${roles.join('、')}` : `没有名称为「管理层」的角色，装好后只有管理员能看。现有角色：${text}\n请先在「角色定义」里新增管理层角色，再用 --roles=角色标识 安装。`);
  return roles;
}

/** 会影响算法是否适用的情况，先打印出来 */
async function checkBasics(pool) {
  const show = async (title, text) => {
    console.log(`\n${title}`);
    console.table((await pool.request().query(text)).recordset);
  };
  await show('计价方法（A 移动平均 / S 标准成本 / F 先进先出 / B 批次）', "SELECT EvalSystem, COUNT(*) AS Items, SUM(CASE WHEN OnHand <> 0 THEN 1 ELSE 0 END) AS InStock FROM OITM WHERE InvntItem = 'Y' GROUP BY EvalSystem");
  await show('负库存（物料 × 仓库）、各仓库成本不同的物料数', `SELECT (SELECT COUNT(*) FROM OITW WHERE OnHand < 0) AS NegativeStock,
    (SELECT COUNT(*) FROM (SELECT ItemCode FROM OITW WHERE OnHand > 0 AND AvgPrice > 0 GROUP BY ItemCode HAVING MAX(AvgPrice) - MIN(AvgPrice) > 0.001) X) AS CostByWarehouse`);
}

/** 删掉旧版定义；还有别处引用（别的图表 / 看板 / 预警规则）就保留并说明 */
async function removeRetired(pool) {
  for (const key of tpl.retired) {
    const users = (await listAllDashboards(pool)).filter((d) => d.cards.some((c) => c.chartKey === key)).map((d) => `看板「${d.label}」`);
    if (users.length) console.log(`旧图表 ${key} 保留：${users.join('、')}还在用（取数已停用，请手工去掉）`);
    else if (await deleteChart(pool, key)) console.log(`已删除旧图表 ${key}`);
    const refs = (await listAllCharts(pool)).filter((c) => chartUsesQuery(c, key)).map((c) => `图表「${c.label}」`);
    const alerts = await pool.request().input('k', sql.NVarChar(80), `%"${key}"%`).query("IF COL_LENGTH('dbo.alert_rules', 'bi_check_json') IS NOT NULL EXEC sp_executesql N'SELECT name FROM dbo.alert_rules WHERE bi_check_json LIKE @k', N'@k nvarchar(80)', @k = @k");
    refs.push(...(alerts.recordset || []).map((r) => `预警「${r.name}」`));
    if (refs.length) console.log(`旧查询 ${key} 保留：${refs.join('、')}还在用（取数已停用，请手工去掉）`);
    else if (await deleteQuery(pool, key)) console.log(`已删除旧查询 ${key}`);
  }
}

async function main() {
  const force = has('--force');
  const by = { code: 'template', name: '看板模板' };
  const pool = await getPool();
  const roles = await pickRoles(pool);
  await checkBasics(pool);

  // 已有的同名定义默认保留；试运行与引用校验都按最终会生效的那一份
  const queryMap = new Map((await listAllQueries(pool)).map((q) => [q.queryKey, q]));
  const chartMap = new Map((await listAllCharts(pool)).map((c) => [c.chartKey, c]));
  const oldDashboard = await getDashboard(pool, KEY);
  const keepDashboard = !force && oldDashboard;
  const newQueries = tpl.queries.filter((q) => force || !queryMap.has(q.queryKey)).map((q) => {
    const old = queryMap.get(q.queryKey);
    return must(validateQueryInput(old ? { ...q, roles: old.roles, enabled: old.enabled } : { ...q, roles }), q.label);
  });
  for (const q of newQueries) queryMap.set(q.queryKey, q);
  const newCharts = tpl.charts.filter((c) => force || !chartMap.has(c.chartKey)).map((c) => must(validateChartInput(c, queryMap), c.label));
  for (const c of newCharts) chartMap.set(c.chartKey, c);
  const settings = oldDashboard ? { homeRoles: oldDashboard.homeRoles, homeSort: oldDashboard.homeSort, enabled: oldDashboard.enabled } : { homeRoles: ['admin', ...roles] };
  const dashboard = must(validateDashboardInput({ ...tpl.buildDashboard(), ...settings }, { charts: chartMap, queries: queryMap }), '看板');

  const sample = { endMonth: opt('month', '$thisMonth'), months: Number(opt('months', '6')), itemCode: opt('item', '') };
  const results = {};
  let failed = 0;
  for (const { queryKey } of tpl.queries) {
    const q = queryMap.get(queryKey);
    try {
      const t0 = Date.now();
      const r = await executeQuery(pool, q, resolveParams(q.params, sample));
      results[queryKey] = r.rows;
      console.log(`\n✓ ${q.label}（${queryKey}）：${r.rowCount}${r.truncated ? '+' : ''} 行，${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
      // 没指定物料：拿毛利最高的真实物料试
      if (queryKey === 'margin_items' && !sample.itemCode) sample.itemCode = r.rows.find((x) => x.Uom != null && x.Qty > 0)?.ItemCode || '';
      if (queryKey === 'margin_items') console.log(`  单品查询用物料：${sample.itemCode || '（没有找到，请用 --item= 指定）'}`);
      const cols = (q.columns || []).map((c) => c.column).filter((c) => !/^[ML]\d+$/.test(c));
      if (r.rows.length) console.table(r.rows.slice(0, 20), cols);
    } catch (err) {
      failed += 1;
      console.error(`\n✗ ${q.label}（${queryKey}）：${err.message}`);
    }
  }
  if (failed) throw new Error(`${failed} 条查询试运行失败，未写入任何内容`);

  // 对账：同一口径的几条查询必须互相对得上
  const sum = (rows, c) => (rows || []).reduce((s, r) => s + (Number(r[c]) || 0), 0);
  const total = results.margin_summary?.[0] || {};
  const now = results.item_cost_now?.[0] || {};
  const close = results.item_stock_audit?.at(-1) || {};
  const checks = [
    ['收入：合计 = 逐月相加', Number(total.Rev) || 0, sum(results.margin_monthly, 'Rev')],
    ['成本：合计 = 逐月相加', Number(total.Cost) || 0, sum(results.margin_monthly, 'Cost')],
    ['单品毛利：合计 = 单据相加', Number(results.item_margin_summary?.[0]?.Margin) || 0, sum(results.item_sale_lines, 'Margin')],
    ['库存审计：期末数量 = 结存数量', Number(close.CumQty) || 0, Number(now.Qty) || 0],
    ['库存审计：期末金额 = 结存金额（调拨改过价时会不同）', Number(close.CumAmount) || 0, Number(now.Amount) || 0],
    ...(sample.endMonth === '$thisMonth' ? [['加权价 = SAP 物料成本（按仓库核算时会不同）', Number(now.AvgPrice) || 0, Number(now.SapAvg) || 0]] : []),
  ];
  console.log('\n对账');
  console.table(checks.map(([name, a, b]) => ({ 检查: name, 左: a, 右: b, 结果: Math.abs(a - b) <= Math.max(0.01, Math.abs(a) * 0.001) ? '一致' : '不一致，请核对' })));

  if (!has('--install')) {
    console.log('\n试运行全部通过，未写入。确认数字没问题后加 --install 安装。');
    return;
  }
  for (const q of newQueries) await upsertQuery(pool, q, by);
  for (const c of newCharts) await upsertChart(pool, c, by);
  if (!keepDashboard) await upsertDashboard(pool, dashboard, by);
  if (force) await removeRetired(pool);
  console.log(`\n已写入：查询 ${newQueries.length}、图表 ${newCharts.length}、看板 ${keepDashboard ? 0 : 1}（已有的同名项${force ? '已更新，角色与首页设置沿用' : '保留不动'}）。`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
