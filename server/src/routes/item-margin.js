/**
 * 工作台菜单「单品毛利分析」。权限跟菜单走：nav_menu_items 里 route_key = item-margin 的可见角色（后端每次校验）。
 *   - GET  /item-margin/options  物料组、客户组下拉
 *   - POST /item-margin/run      物料 × 月份
 *   - POST /item-margin/lines    一个物料的单据行
 *   - POST /item-margin/audit    一个物料的库存审计（逐笔过账 + 累计结存）
 *   - POST /item-margin/export   导出页面上看到的表（另需 export-excel 角色）
 */
const { getPool, sql } = require('../db');
const { resolveUserRoles, canAccessMenu, parseMenuRolesJson, isAdminUser } = require('../roles');
const { BiParamError } = require('../bi-params');
const { normalizeExportInput, buildDetailWorkbook, safeFileName, BiExportError } = require('../bi-export');
const { runTrend, runLines, runAudit, loadOptions } = require('../item-margin');

const ROUTE_KEY = 'item-margin';

async function itemMarginRoutes(fastify) {
  const handle = (fn) => async (request, reply) => {
    const pool = await getPool();
    const [rs, roles] = await Promise.all([
      pool.request().input('k', sql.NVarChar(64), ROUTE_KEY).query('SELECT TOP 1 enabled, roles_json FROM dbo.nav_menu_items WHERE route_key = @k'),
      resolveUserRoles(pool, request.user?.username),
    ]);
    const menu = rs.recordset?.[0];
    if (!menu || !menu.enabled || !canAccessMenu(roles, parseMenuRolesJson(menu.roles_json))) {
      return reply.code(403).send({ error: '您没有查看单品毛利分析的权限', code: 'MARGIN_FORBIDDEN' });
    }
    try {
      return await fn(pool, request, reply, roles);
    } catch (err) {
      if (err instanceof BiParamError || err instanceof BiExportError) return reply.code(400).send({ error: err.message, code: 'MARGIN_BAD_REQUEST' });
      request.log.error(err, '[item-margin] 查询失败');
      const timeout = err?.code === 'ETIMEOUT';
      return reply.code(500).send({
        error: timeout ? '查询超时，请缩短月数或加上条件' : '查询失败，请稍后再试',
        code: 'MARGIN_QUERY_FAILED',
        ...(isAdminUser(request.user) ? { detail: err.message } : {}),
      });
    }
  };
  const auth = { preHandler: [fastify.authenticate] };

  fastify.get('/item-margin/options', auth, handle((pool) => loadOptions(pool)));
  fastify.post('/item-margin/run', auth, handle((pool, request) => runTrend(pool, request.body)));
  fastify.post('/item-margin/lines', auth, handle((pool, request) => runLines(pool, request.body)));
  fastify.post('/item-margin/audit', auth, handle((pool, request) => runAudit(pool, request.body)));
  fastify.post(
    '/item-margin/export',
    { ...auth, bodyLimit: 30 * 1024 * 1024 },
    handle(async (_pool, request, reply, roles) => {
      if (!roles.includes('admin') && !roles.includes('export-excel')) {
        return reply.code(403).send({ error: '您没有导出 Excel 的权限', code: 'EXPORT_FORBIDDEN' });
      }
      // 库存审计最多 20000 笔 + 期初、期末两行
      const input = normalizeExportInput(request.body, { maxRows: 20002 });
      return reply
        .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeFileName(input.title))}`)
        .send(await buildDetailWorkbook(input));
    }),
  );
}

module.exports = itemMarginRoutes;
