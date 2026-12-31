/**
 * BI 命名查询执行器：参数化执行 + 结果缓存。
 *
 * - 参数：按查询定义的类型转换并 .input() 绑定，未声明的入参忽略，缺必填报错；
 * - 会话变量：SQL 里的 @_loginUser / @_loginDisplayName / @_user_<OUSR字段> 按调用方传入的当前用户绑定
 *   （客户端不可改；用户属性执行时从 OUSR 现查），用到时缓存 key 额外含用户；
 * - 取数后计算：SQL 注释 `-- @compute 名称` 声明的，读全明细后由 bi-compute.js 换算成最终结果；
 * - 限行：流式读取，最多 BI_MAX_ROWS 行（默认 2000），超过只标记 truncated；
 * - 缓存 key = 查询 + 规范化参数 + 排序后的角色集合：不同角色组合绝不共享结果
 *   （同一条查询按角色返回不同的列，例如成本，宁可多查也不串数据）；
 * - 列级权限：columns[].roles 限制的列，没有权限的角色在写入缓存前就去掉；
 * - 同 key 并发只查一次；过期后在 stale 窗口内先返回旧数据并后台刷新；
 * - 查询定义变更时（bi-queries onQueryChanged）立即清掉该查询的缓存。
 *
 * 返回对象被多个请求共享，调用方不要修改。
 */
const { sql } = require('./db');
const { runSqlLimited } = require('./agent-sql');
const { onQueryChanged, hiddenColumnsFor, SESSION_PARAMS, sessionParamsUsed, userAttrColumn, USER_ATTR_DENY_RE } = require('./bi-queries');
const { BiParamError, coerceParam, resolveParams, MAX_STRING_PARAM } = require('./bi-params');
const { computeOf, applyCompute, COMPUTE_INPUT_ROWS } = require('./bi-compute');

function envInt(name, fallback, min = 0) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
}

/**
 * 会话（当前登录用户）规范化：接受 { userCode, displayName } 或 JWT 用户 { username, displayName }。
 * 返回 null 表示没有用户。
 */
function normalizeSession(session) {
  if (!session || typeof session !== 'object') return null;
  const userCode = String(session.userCode ?? session.username ?? '').trim();
  if (!userCode) return null;
  const displayName = String(session.displayName ?? '').trim() || userCode;
  return { userCode, displayName };
}

/**
 * 读当前用户在 OUSR 上的属性（@_user_<字段>）。字段名已经过 userAttrColumn 校验（字母数字下划线），
 * 加方括号拼进列清单；字段不存在报参数错误（给管理员看得懂的提示），不当作 SQL 故障。
 */
async function loadUserAttrs(pool, userCode, columns) {
  const denied = columns.filter((c) => USER_ATTR_DENY_RE.test(c));
  if (denied.length > 0) throw new BiParamError(`不允许按登录用户的「${denied.join('、')}」取数`);
  let row;
  try {
    const rs = await pool
      .request()
      .input('u', sql.NVarChar(128), userCode)
      .query(`SELECT ${columns.map((c) => `[${c}]`).join(', ')} FROM dbo.OUSR WHERE [USER_CODE] = @u`);
    row = rs.recordset && rs.recordset[0];
  } catch (err) {
    const n = err?.number ?? err?.originalError?.info?.number;
    if (n === 207) throw new BiParamError(`用户表 OUSR 没有字段：${columns.join('、')}（@_user_ 后须为 OUSR 字段名）`);
    throw err;
  }
  const out = {};
  for (const c of columns) {
    const v = row ? row[c] : null;
    // 取不到值绝不绑空：空值要么查不到数据（用户以为没任务），要么 IS NULL 写法把别人的数据带出来
    if (v == null || (typeof v === 'string' && v.trim() === '')) {
      throw new BiParamError(`您的账号未设置「${c}」，无法按本人取数，请联系管理员在用户资料中补充`);
    }
    out[c] = v;
  }
  return out;
}

function userAttrSqlType(v) {
  if (typeof v === 'number') return Number.isSafeInteger(v) ? sql.BigInt : sql.Decimal(38, 10);
  if (typeof v === 'boolean') return sql.Bit;
  if (v instanceof Date) return sql.DateTime2(0);
  return sql.NVarChar(256);
}

/**
 * 绑定 SQL 用到的会话变量（@_loginUser / @_loginDisplayName / @_user_<字段>）。
 * 用到了却没有登录用户 → 报参数错误，绝不绑空值把别人的数据查出来或静默返回空。
 */
async function bindSession(pool, request, query, session) {
  const used = sessionParamsUsed(query.sqlText);
  if (used.length === 0) return;
  const s = normalizeSession(session);
  if (!s) throw new BiParamError('该查询按当前登录用户取数，但没有登录用户信息');
  for (const def of SESSION_PARAMS) {
    if (!used.includes(def.name)) continue;
    const v = def.name === '_loginUser' ? s.userCode : s.displayName;
    request.input(def.name, sql.NVarChar(def.maxLen), v.slice(0, def.maxLen));
  }
  const attrs = used.filter((n) => userAttrColumn(n));
  if (attrs.length === 0) return;
  const values = await loadUserAttrs(pool, s.userCode, attrs.map(userAttrColumn));
  for (const n of attrs) {
    const v = values[userAttrColumn(n)];
    request.input(n, userAttrSqlType(v), typeof v === 'string' ? v.slice(0, 256) : v);
  }
}

/** 整数值绑 BigInt（TOP (@n)、OFFSET/FETCH 等只接受整数）；其余数字绑 Decimal，避免浮点误差 */
function sqlTypeFor(def, value) {
  switch (def.type) {
    case 'number':
      return Number.isSafeInteger(Number(value)) ? sql.BigInt : sql.Decimal(38, 10);
    case 'bool':
      return sql.Bit;
    case 'date':
      return sql.DateTime2(0);
    case 'month':
      return sql.NVarChar(7);
    // 多选：JSON 数组文本，SQL 里 CHARINDEX(N'"' + 列 + N'"', @x) > 0（兼容 2016 以下）
    case 'list':
      return sql.NVarChar(sql.MAX);
    default:
      return sql.NVarChar(MAX_STRING_PARAM);
  }
}

/** 真正执行：绑定参数 + 会话变量 + 流式限行 */
async function executeQuery(pool, query, params, opts = {}) {
  const maxRows = opts.maxRows > 0 ? opts.maxRows : envInt('BI_MAX_ROWS', 2000, 1);
  const compute = computeOf(query.sqlText);
  const request = pool.request();
  request.timeout = envInt('BI_QUERY_TIMEOUT_MS', 30000, 1000);
  for (const def of query.params || []) {
    const v = params[def.name];
    const isInt = def.type === 'number' && v != null && Number.isSafeInteger(Number(v));
    let bound = v;
    if (def.type === 'number' && v != null) bound = isInt ? Number(v) : String(v);
    else if (def.type === 'list' && v != null) bound = JSON.stringify(v);
    request.input(def.name, sqlTypeFor(def, v), bound);
  }
  await bindSession(pool, request, query, opts.session);
  // hardCap = maxRows + 1：只需知道「是否超出」，不为统计总数扫完大结果集
  const limit = compute ? COMPUTE_INPUT_ROWS : maxRows;
  const raw = await runSqlLimited(request, query.sqlText, { limit, hardCap: limit + 1 });
  const r = compute ? applyCompute(compute, raw, params, maxRows) : raw;
  return {
    columns: r.columns,
    columnTypes: r.columnTypes || {},
    rows: r.rows,
    rowCount: r.rows.length,
    truncated: r.truncated,
  };
}

/**
 * 缓存 key：查询 + 参数 + 角色集合；SQL 用了会话变量时再加上用户（按人取数的结果绝不跨用户共享）。
 * 没用会话变量的查询不含用户，同角色的人仍共享缓存。
 */
function cacheKey(query, params, roles, session) {
  const r = [...new Set((roles || []).map((x) => String(x).toLowerCase()))].sort().join(',');
  const used = sessionParamsUsed(query.sqlText);
  const s = used.length > 0 ? normalizeSession(session) : null;
  // 用户属性（@_user_*）的值随用户而定：key 含用户编码即可区分
  const u = s ? `|u=${JSON.stringify(used.map((n) => (n === '_loginDisplayName' ? s.displayName : s.userCode)))}` : '';
  return `${query.queryKey}|${query.updatedAt || ''}|${JSON.stringify(params)}|${r}${u}`;
}

/** 去掉没有权限的列（列名、类型、每行的值） */
function dropColumns(data, hidden) {
  if (hidden.size === 0) return data;
  const shown = (c) => !hidden.has(String(c).toLowerCase());
  const pick = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => shown(k)));
  return { ...data, columns: (data.columns || []).filter(shown), columnTypes: pick(data.columnTypes), rows: data.rows.map(pick) };
}

/**
 * 创建执行器（测试可注入 execute / now）。
 * @param {{ execute?: Function, now?: () => number, maxEntries?: number, staleSecs?: number, log?: object }} [deps]
 */
function createBiExecutor(deps = {}) {
  const execute = deps.execute || executeQuery;
  const now = deps.now || (() => Date.now());
  const maxEntries = deps.maxEntries ?? envInt('BI_CACHE_MAX_ENTRIES', 500, 1);
  // 过期后仍可「先返回旧数据」的时长；超过则必须等新数据
  const staleSecs = deps.staleSecs ?? envInt('BI_CACHE_STALE_SECS', 3600, 0);
  const log = deps.log || console;

  const cache = new Map(); // key -> { result, at, queryKey }
  const inflight = new Map(); // key -> Promise<result>

  function store(key, queryKey, result) {
    cache.delete(key);
    cache.set(key, { result, at: now(), queryKey });
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
  }

  function fetchFresh(key, pool, query, params, ttlSecs, session, roles) {
    const existing = inflight.get(key);
    if (existing) return existing;
    const p = Promise.resolve()
      .then(() => execute(pool, query, params, { session }))
      .then((data) => {
        const result = { ...dropColumns(data, hiddenColumnsFor(query, roles)), asOf: new Date(now()).toISOString() };
        if (ttlSecs > 0) store(key, query.queryKey, result);
        return result;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  /**
   * @param {{ pool, query, params?, roles?, session?: { userCode, displayName } | object, refresh?: boolean }} args
   *   session：当前登录用户（JWT 用户对象也可），SQL 用了 @_loginUser 等会话变量时必填
   * @returns {Promise<{columns, rows, rowCount, truncated, asOf, cached, stale, params}>}
   */
  async function run({ pool, query, params, roles, session, refresh = false }) {
    const resolved = resolveParams(query.params, params);
    // 按人取数却没有用户：在查缓存之前就拒绝（否则 key 不含用户，可能拿到别人的结果）
    if (sessionParamsUsed(query.sqlText).length > 0 && !normalizeSession(session)) {
      throw new BiParamError('该查询按当前登录用户取数，但没有登录用户信息');
    }
    const ttlSecs = Math.max(0, Number(query.cacheSecs) || 0);
    const key = cacheKey(query, resolved, roles, session);
    const decorate = (result, cached, stale) => ({ ...result, cached, stale, params: resolved });

    if (ttlSecs > 0 && !refresh) {
      const hit = cache.get(key);
      if (hit) {
        const age = (now() - hit.at) / 1000;
        if (age < ttlSecs) return decorate(hit.result, true, false);
        if (age < ttlSecs + staleSecs) {
          // 先返回旧数据，后台刷新（失败保留旧数据，下次再试）
          fetchFresh(key, pool, query, resolved, ttlSecs, session, roles).catch((err) => {
            log.warn?.(`[bi] 后台刷新失败 ${query.queryKey}: ${err.message}`);
          });
          return decorate(hit.result, true, true);
        }
      }
    }
    const result = await fetchFresh(key, pool, query, resolved, ttlSecs, session, roles);
    return decorate(result, false, false);
  }

  function invalidate(queryKey) {
    if (!queryKey) {
      cache.clear();
      return;
    }
    const k = String(queryKey).toLowerCase();
    for (const [key, entry] of cache) if (entry.queryKey === k) cache.delete(key);
  }

  return { run, invalidate, stats: () => ({ entries: cache.size, inflight: inflight.size }) };
}

// 默认实例：定义变更即清缓存
const defaultExecutor = createBiExecutor();
onQueryChanged((queryKey) => defaultExecutor.invalidate(queryKey));

/** 不走缓存的试运行（管理侧）；session = 试运行的管理员本人 */
async function testRunQuery(pool, query, params, maxRows = 50, session = null) {
  const resolved = resolveParams(query.params, params);
  const started = Date.now();
  const data = await executeQuery(pool, query, resolved, { maxRows, session });
  return { ...data, params: resolved, durationMs: Date.now() - started };
}

module.exports = {
  BiParamError,
  coerceParam,
  resolveParams,
  normalizeSession,
  executeQuery,
  createBiExecutor,
  runNamedQuery: (args) => defaultExecutor.run(args),
  invalidateBiCache: (queryKey) => defaultExecutor.invalidate(queryKey),
  testRunQuery,
};
