/**
 * 安装「物料库存与齐套」看板（定义见 src/bi-templates/stock-kit.js）：
 *   npm run install-bi-stock-kit                        只试运行：只读查询，打印结果，不写库
 *   npm run install-bi-stock-kit -- --install           试运行全部通过后写入
 *   可选：--item=Y01-002                                试运行用的物料
 *   可选：--cost-roles=management                       除管理员外还能看成本价、成本金额的角色（不写 = 自动找名称为「管理层」的角色；已设过的沿用）
 *   可选：--force                                       更新同名的查询 / 图表 / 看板（默认保留已有的）；
 *                                                       查询可见角色、看板首页设置与启用状态沿用现有的
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), override: true });

const { getPool } = require('../src/db');
const { validateQueryInput, listAllQueries, upsertQuery } = require('../src/bi-queries');
const { validateChartInput, listAllCharts, upsertChart } = require('../src/bi-charts');
const { validateDashboardInput, getDashboard, upsertDashboard } = require('../src/bi-dashboards');
const { executeQuery } = require('../src/bi-exec');
const { resolveParams } = require('../src/bi-params');
const tpl = require('../src/bi-templates/stock-kit');
const { pickRoles } = require('./pick-roles');

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const opt = (name, fallback) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) || fallback;

function must(r, what) {
  if (!r.ok) throw new Error(`${what}：${r.error}`);
  return r.value;
}

async function main() {
  const itemCode = opt('item', 'Y01-002');
  const force = has('--force');
  const by = { code: 'template', name: '看板模板' };

  const pool = await getPool();
  const costRoles = await pickRoles(pool, opt('cost-roles', ''), { what: '成本列', flag: 'cost-roles' });

  // 已有的同名定义默认保留；试运行与引用校验都按最终会生效的那一份
  const queryMap = new Map((await listAllQueries(pool)).map((q) => [q.queryKey, q]));
  const chartMap = new Map((await listAllCharts(pool)).map((c) => [c.chartKey, c]));
  const oldDashboard = await getDashboard(pool, 'stock_kit');
  const keepDashboard = !force && oldDashboard;
  const newQueries = tpl.queries.filter((q) => force || !queryMap.has(q.queryKey)).map((q) => {
    const old = queryMap.get(q.queryKey);
    // 受限的列：命令行指定的优先，其次沿用后台已设的，再次默认角色
    const columns = q.columns.map((c) => {
      if (!c.roles) return c;
      const kept = opt('cost-roles', '') ? null : old?.columns.find((x) => x.column === c.column)?.roles;
      return { ...c, roles: kept || costRoles };
    });
    const cannotOpen = old && columns.some((c) => c.roles) ? costRoles.filter((r) => !old.roles.includes(r)) : [];
    if (cannotOpen.length) console.log(`注意：角色 ${cannotOpen.join('、')} 还不在查询「${q.label}」的可见角色里，看不到这张表，请在「BI 看板管理」里加上。`);
    return must(validateQueryInput({ ...q, columns, ...(old ? { roles: old.roles, enabled: old.enabled } : {}) }), q.label);
  });
  for (const q of newQueries) queryMap.set(q.queryKey, q);
  const newCharts = tpl.charts.filter((c) => force || !chartMap.has(c.chartKey)).map((c) => must(validateChartInput(c, queryMap), c.label));
  for (const c of newCharts) chartMap.set(c.chartKey, c);
  const keepSettings = oldDashboard ? { homeRoles: oldDashboard.homeRoles, homeSort: oldDashboard.homeSort, enabled: oldDashboard.enabled } : {};
  const dashboard = must(validateDashboardInput({ ...tpl.buildDashboard(), ...keepSettings }, { charts: chartMap, queries: queryMap }), '看板');

  console.log(`试运行：物料 ${itemCode}（只读）`);
  const sample = { itemCode, partCode: itemCode };
  let failed = 0;
  for (const { queryKey } of tpl.queries) {
    const q = queryMap.get(queryKey);
    try {
      const t0 = Date.now();
      const r = await executeQuery(pool, q, resolveParams(q.params, sample));
      console.log(`\n✓ ${q.label}（${queryKey}）：${r.rowCount}${r.truncated ? '+' : ''} 行，${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
      if (queryKey === 'fg_overview') {
        const byLevel = r.rows.reduce((m, x) => ({ ...m, [x.StockLevel]: (m[x.StockLevel] || 0) + 1 }), {});
        console.log(`  库存等级：${Object.entries(byLevel).map(([k, n]) => `${k} ${n}`).join('，')}`);
        console.log(`  其中含半成品（子件还有下级 BOM）的成品：${r.rows.filter((x) => x.HasSemi).length} 个，没有 BOM 的：${r.rows.filter((x) => x.MaxBuild == null).length} 个`);
      }
      // 「用到某子件的成品」拿查到的第一个共用子件试
      if (queryKey === 'fg_shared_parts' && r.rows[0]) sample.partCode = r.rows[0].ItemCode;
      if (queryKey !== 'stock_warehouses' && r.rows.length) console.table(r.rows.slice(0, 30));
    } catch (err) {
      failed += 1;
      console.error(`\n✗ ${q.label}（${queryKey}）：${err.message}`);
    }
  }
  if (failed) throw new Error(`${failed} 条查询试运行失败，未写入任何内容`);

  if (!has('--install')) {
    console.log('\n试运行全部通过，未写入。确认数字没问题后加 --install 安装。');
    return;
  }
  for (const q of newQueries) await upsertQuery(pool, q, by);
  for (const c of newCharts) await upsertChart(pool, c, by);
  if (!keepDashboard) await upsertDashboard(pool, dashboard, by);
  console.log(`\n已写入：查询 ${newQueries.length}、图表 ${newCharts.length}、看板 ${keepDashboard ? 0 : 1}（已有的同名项${force ? '已更新，角色与首页设置沿用' : '保留不动'}）。`);
  if (!oldDashboard) console.log('管理员登录后在首页「我的工作台」就能看到「物料库存与齐套」；给其他角色用，在「BI 看板管理」里给查询和看板加角色。');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
