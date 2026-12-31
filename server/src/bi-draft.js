/**
 * AI 起草 BI 查询 + 1~3 张图表：管理员说一句需求，AI 读表结构写 SQL、试运行、自我修正，返回草稿（不保存）。
 * 草稿由前端填进查询 / 图表编辑器，人确认后才保存。
 *
 * 流程：
 *   1. 选表：AI 按 SAP B1 常识 + 本库自定义业务表清单，挑出需要的表（≤ MAX_TABLES）
 *   2. 读结构：从 INFORMATION_SCHEMA 取这些表的真实列与类型，附 CUFD 中用户自定义字段的说明
 *   3. 生成：查询（SQL、参数、列语义、口径、示例问法）+ 图表（类型、列映射）
 *   4. 校验与试运行：只读校验（validateQueryInput）→ 用示例参数试运行 → 图表引用检查；
 *      任一步失败把错误交回 AI 修正，最多 MAX_ATTEMPTS 轮
 *
 * 安全：仅管理员可调；SQL 仍走只读校验与参数绑定；用户 / 权限 / 本系统配置等表不给 AI 看，SQL 引用即拒绝。
 */
const { sql } = require('./db');
const { validateQueryInput, normalizeColumns, QUERY_KEY_RE } = require('./bi-queries');
const { validateChartInput, CHART_KEY_RE } = require('./bi-charts');

const MAX_TABLES = 6;
const MAX_COLUMNS_PER_TABLE = 500;
const MAX_ATTEMPTS = 3;
const MAX_CHARTS = 3;
const SAMPLE_ROWS = 20;
const MAX_CUSTOM_TABLES = 200;

// 不给 AI 看、SQL 也不许引用的表：SAP 用户与权限、本系统自身的配置 / 日志表
const DENY_EXACT = new Set(
  ['OUSR', 'USR1', 'USR2', 'USR3', 'USR4', 'USR5', 'USR6', 'USR7', 'OUPT', 'UPT1', 'OHPS', 'UGR1', 'OUGR', 'AUSR', 'OUBR', 'nav_menu_items', 'agents', 'X_task_logs', 'user_preferences', 'user_roles', 'app_roles', 'app_settings'].map((s) => s.toLowerCase()),
);
const DENY_PREFIX = ['@tb_ousr', '@tb_usr', 'ai_', 'agent_', 'bi_', 'bot_', 'alert_', 'message_', 'scheduled_report', 'returnpro_', 'pro_sign_'];
// SAP B1 标准表 / 视图名（OINV、INV1、B1_xxxView 等），AI 自己认识，不必列出
const SAP_STD_RE = /^([A-Z][A-Z0-9]{2,4}|B1_\w+|DOC\d_\w+|\w+_LINK)$/;

function isDeniedTable(name) {
  const n = String(name || '').replace(/[[\]]/g, '').replace(/^dbo\./i, '').toLowerCase();
  return DENY_EXACT.has(n) || DENY_PREFIX.some((p) => n.startsWith(p));
}

/** SQL 里引用了禁用表（按 FROM / JOIN 后的标识符判断） */
function referencedDeniedTables(sqlText) {
  const out = new Set();
  const re = /\b(?:FROM|JOIN)\s+((?:\[?dbo\]?\.)?(\[[^\]]+\]|[@#\w]+))/gi;
  let m;
  while ((m = re.exec(String(sqlText || '')))) {
    const name = m[2].replace(/[[\]]/g, '');
    if (isDeniedTable(name)) out.add(name);
  }
  return [...out];
}

/** 从模型输出里取 JSON 对象（容忍 ```json 包裹和前后说明文字） */
function parseJsonObject(text) {
  const s = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(s);
  } catch {
    const i = s.indexOf('{');
    const j = s.lastIndexOf('}');
    if (i >= 0 && j > i) {
      try {
        return JSON.parse(s.slice(i, j + 1));
      } catch {
        /* fallthrough */
      }
    }
    return null;
  }
}

/** 中国本地当月 YYYY-MM / 当天 YYYY-MM-DD（示例参数兜底） */
function chinaToday() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const ymd = d.toISOString().slice(0, 10);
  return { ymd, ym: ymd.slice(0, 7) };
}

/** 试运行用的参数：AI 给的示例值优先，其次默认值；必填的期间 / 日期兜底为本月 / 今天 */
function sampleParamsFor(params, given) {
  const out = {};
  const { ymd, ym } = chinaToday();
  const g = given && typeof given === 'object' ? given : {};
  for (const p of params || []) {
    const hit = Object.entries(g).find(([k]) => k.toLowerCase() === p.name.toLowerCase());
    if (hit && hit[1] !== '' && hit[1] != null) out[p.name] = hit[1];
    else if (p.default != null) continue;
    else if (p.type === 'date') out[p.name] = ymd;
    else if (p.type === 'month' || /period|month|ym/i.test(p.name)) out[p.name] = ym;
    else if (p.options?.length) out[p.name] = p.options[0].value;
  }
  return out;
}

function uniqueKey(base, taken, re) {
  let k = String(base || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_').replace(/^[^a-z]+/, '');
  if (!re.test(k)) k = `ai_${Date.now().toString(36)}`;
  k = k.slice(0, 56);
  if (!taken.has(k)) return k;
  for (let n = 2; ; n++) if (!taken.has(`${k}_${n}`)) return `${k}_${n}`;
}

// ─── 读库 ───────────────────────────────────────────────────────────────────

/** 本库的自定义业务表 / 视图（非 SAP 标准命名、非本系统表），给 AI 选表参考 */
async function listCustomTables(pool) {
  const rs = await pool.request().query(`
    SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM INFORMATION_SCHEMA.TABLES
    WHERE TABLE_SCHEMA = 'dbo' ORDER BY TABLE_NAME`);
  return (rs.recordset || [])
    .filter((r) => !SAP_STD_RE.test(r.name) && !isDeniedTable(r.name))
    .slice(0, MAX_CUSTOM_TABLES)
    .map((r) => (r.type === 'VIEW' ? `${r.name}(视图)` : r.name));
}

/** 指定表的列结构（存在的才返回）+ 用户自定义字段说明 */
async function describeTables(pool, names) {
  const wanted = [...new Set(names.map((n) => String(n).replace(/[[\]]/g, '').replace(/^dbo\./i, '').trim()).filter(Boolean))]
    .filter((n) => !isDeniedTable(n))
    .slice(0, MAX_TABLES);
  if (wanted.length === 0) return [];
  const req = pool.request();
  const ph = wanted.map((n, i) => {
    req.input(`t${i}`, sql.NVarChar(128), n);
    return `@t${i}`;
  });
  const rs = await req.query(`
    SELECT c.TABLE_NAME AS tbl, c.COLUMN_NAME AS col, c.DATA_TYPE AS type, c.ORDINAL_POSITION AS pos
    FROM INFORMATION_SCHEMA.COLUMNS c
    WHERE c.TABLE_SCHEMA = 'dbo' AND c.TABLE_NAME IN (${ph.join(', ')})
    ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION`);
  // 用户自定义字段说明（SAP B1 的 CUFD；不存在则忽略）
  const udf = new Map();
  try {
    const r2 = pool.request();
    const ph2 = wanted.map((n, i) => {
      r2.input(`u${i}`, sql.NVarChar(128), n);
      return `@u${i}`;
    });
    const u = await r2.query(`SELECT TableID AS tbl, 'U_' + AliasID AS col, Descr AS descr FROM CUFD WHERE TableID IN (${ph2.join(', ')})`);
    for (const row of u.recordset || []) udf.set(`${row.tbl}.${row.col}`, row.descr);
  } catch {
    /* 非 SAP 库 */
  }
  const byTable = new Map();
  for (const r of rs.recordset || []) {
    if (!byTable.has(r.tbl)) byTable.set(r.tbl, []);
    const list = byTable.get(r.tbl);
    if (list.length < MAX_COLUMNS_PER_TABLE) {
      const d = udf.get(`${r.tbl}.${r.col}`);
      list.push(d ? `${r.col}:${r.type}(${d})` : `${r.col}:${r.type}`);
    }
  }
  return [...byTable.entries()].map(([table, columns]) => ({ table, columns }));
}

// ─── 提示词 ─────────────────────────────────────────────────────────────────

const PICK_SYSTEM = `你是 SAP Business One（SQL Server）数据专家。根据用户的报表需求，挑出写 SQL 需要的表。
可以用 SAP B1 标准表（如 OINV/INV1 销售发票、ORIN 贷项、ORDR/RDR1 销售订单、ODLN 交货、OCRD 业务伙伴、OITM 物料、OSLP 销售员、OWOR 生产订单、OPCH 采购发票、OJDT/JDT1 日记账、OITW 仓库库存 等），也可以用下面列出的本库自定义表。
只返回 JSON：{"tables": ["OINV", "OCRD"], "reason": "一句话"}，最多 ${MAX_TABLES} 张表。`;

const SQL_RULES = `## SQL 规则（必须遵守）
- 只能是一条 SELECT 或 WITH ... SELECT；禁止 DECLARE / SET / INSERT / UPDATE / DELETE / EXEC / INTO / 临时表 / 多语句 / GO
- 只用给出的表与列；参数一律写 @name（如 @period），不要拼接常量；不要用 @@ 系统变量
- SAP 自定义表以 @ 开头，表名必须加方括号：FROM [@U_OHEC] T0（不加会被当成参数 / 变量）
- 需要按「当前登录用户」过滤时（我的订单、本人负责的客户等）直接写 @_loginUser（OUSR.USER_CODE）/ @_loginDisplayName，由系统按看的人自动代入；它们不是参数，不要写进 params
- 期间参数类型 month（值为 'YYYY-MM' 文本），例如 CONVERT(char(7), T0.DocDate, 120) = @period；日期参数类型 date；年份 number
- 只有几个固定取值的参数（如 cmp、periodType、单据状态）写 options：[{"value": "yoy", "label": "同比"}, ...]，传错值会直接报错，不会落进 ELSE 分支
- 可多选的条件（多个仓库 / 客户 / 物料组）用 list 类型，SQL 写 (@whs IS NULL OR CHARINDEX(N'"' + T0.WhsCode + N'"', @whs) > 0)（值是 JSON 数组文本，按带双引号的编码查找；不要用 OPENJSON / STRING_SPLIT / STRING_AGG，数据库版本可能低于 2016），不传 = 全部
- 参数 type 为 string / number / date / bool / month / list；number 参数可写 min / max 限定范围（如 top：min 1，max 100）
- 排除已取消单据（CANCELED = 'N'）；金额按本币（DocTotal / LineTotal 等），说明里写清口径
- 输出列别名用英文字母开头、无空格（如 CardName、Amount、Qty），中文名写在 columns 的 label 里
- Top N 用 TOP (@top) 并给 top 参数默认值；结果行数通常 ≤ 200
- 期间 / 年份 / 日期参数不要写死默认值（会过时），设为必填，由看板筛选提供；示例值写在 sampleParams

## 同比 / 环比（需求提到同比、环比、去年同期、上月、增长率时）
- 输出固定三列：Cur（本期）、Prev（对比期）、GrowthRate（增长率 = (Cur - Prev) / NULLIF(ABS(Prev), 0)，基数为 0 时为 NULL）
- 加参数 cmp（string，options 为 yoy=同比 / mom=环比，默认 'yoy'）：SQL 按它决定对比期取哪段，列名不变，看板「对比方式」筛选切换即可
- 按客户 / 产品等对比时再加 periodType（string，options 为 month=当月 / ytd=年累计，默认 'month'）；用条件聚合 SUM(CASE WHEN 日期在本期 THEN 金额 ELSE 0 END) 同时算两段，只在一期有数的也不会丢
- 按月趋势用 @year（number）：先按月汇总（取数从上一年 1 月开始，1 月的环比也有上期），再自连接 ON 对比月 = CASE @cmp WHEN 'mom' THEN DATEADD(MONTH, -1, 月) ELSE DATEADD(YEAR, -1, 月) END
- columns：Prev 的 label 写 "{cmp}"（显示时换成筛选选项文字「去年同期 / 上月」），GrowthRate 的 format 为 percent
- 合计行的增长率按合计后的 Cur / Prev 计算，不要对各行增长率求和或平均

## 列语义 columns
每个输出列一项：{"column": 别名, "label": 中文名, "role": "dimension|measure|time|attr", "format": "money|number|integer|percent"(度量才填), "unit": 可选, "scale": 可选(10000 = 按万显示)}
- dimension：可分组的名称（客户名、物料名）；time：日期 / 期间；measure：可汇总的数值；attr：编码等其它`;

const GEN_SYSTEM = `你是 SAP Business One（SQL Server）BI 建模专家。根据需求与真实表结构，写一条「命名查询」和一张展示它的「图表」。

${SQL_RULES}

## 图表 charts（1~3 张，从不同角度展示同一条查询，不要重复）
- 例如排名类查询：横向条形（排名）+ 饼图（占比）+ 表格（明细）；趋势类：折线 + 当期 KPI；单值类：KPI
- type：kpi（单个数，取第一行）/ bar / line（时间趋势）/ pie（占比，类别 ≤ 8）/ waterfall（瀑布图：从起点经各项增减到结果，如收入 → 成本 → 费用 → 利润）/ sankey（桑基图：金额从哪里流到哪里，如各产品线 → 营收 → 毛利 / 营业成本 → 净利润 / 费用）/ table
- encoding：kpi 用 {"value": 度量列}；bar/line/pie 用 {"dimension": 维度列, "value": 度量列}，可加 "horizontal": true（横向条形，适合排名）、"labels": "show"/"hide"（柱/线上是否标数值，不写 = 自动；饼图改用 "value" 标金额 / "both" 标金额 + 比例 / "hide"，不写 = 标比例）、"stack": "normal"/"percent"（仅 bar 且有多个数值列或 series 时：看合计用 normal，看构成占比用 percent）、"topN"
- waterfall：查询每行一个项目（按 SortNo 排好序），第一行是起点（如收入），之后增加为正、减少为负（成本、费用在 SQL 里取负）；encoding {"dimension": 项目列, "value": 金额列, "total": "营业利润"}（末尾自动加合计柱），中间小计行写 "subtotals": ["毛利"]（该行数值可为 NULL）；成本类用 "trend": "up-bad"；多年对比利润构成时查询加年份列（按 年份, 序号 排序），encoding 加 "horizontal": true, "series": 年份列（每年一栏并排，最多 6 栏）；要每项柱子都从 0 画起（不接着累计、负数在 0 另一侧）时加 "fromZero": true
- sankey：查询每行一条流向，输出 来源、去向、金额 三列（多段 SELECT 用 UNION ALL 拼起来，加序号列 ORDER BY，同一列节点按第一次出现的顺序从上到下排：利润放在成本前面）；金额取正数；不能有循环（A → B → A）；中间节点的流入合计须等于流出合计（营收 = 毛利 + 营业成本）；encoding {"dimension": 来源列, "target": 去向列, "value": 金额列}
- table 可加 "barColumns": [数值列...]（单元格内数据条，适合按年 / 月对比多个金额）；同单位的多列加 "barShared": true（各列同一比例）
- 合计：按月 / 按类别的金额、数量图表可加 "sumMode"：bar/line 用 "legend"（写在图例上）或 "header"（标题下方显示总数），pie 用 "header"（环中间），table 用 "row"（底部合计行）；"sumColumns": [列...] 指定合计列（不写 = 金额 / 数量类列，百分比不合计）
- 同比 / 环比查询：按月趋势用 bar {"dimension": "Month", "values": ["Cur", "Prev", "GrowthRate"], "rightAxis": ["GrowthRate"]}（增长率画折线走右轴）；按客户 / 产品用 table {"deltaColumns": ["GrowthRate"], "trend": "up-good"}（增长率涨绿跌红；成本类用 "up-bad"）；KPI 用 {"value": "Cur", "compare": "Prev", "trend": "up-good"}
- 列名必须是 SQL 的输出列别名
- params 只写固定值（一般留空 {}）；@period 等参数由看板上的同名筛选提供

## 输出（只返回 JSON，不要其它文字）
{
  "query": {
    "queryKey": "小写英文_下划线，如 sales_by_customer",
    "label": "中文名称",
    "description": "这条查询回答什么问题",
    "sqlText": "SELECT ...",
    "params": [{"name": "period", "type": "month", "label": "期间", "required": true, "default": null}, {"name": "top", "type": "number", "label": "前 N 名", "required": false, "default": 10, "min": 1, "max": 100}],
    "columns": [...],
    "caliberNote": "口径说明：取数范围、时间字段、是否含税、排除了什么",
    "sampleQuestions": ["用户可能怎么问，3~5 条"]
  },
  "sampleParams": {"period": "2026-08"},
  "charts": [{"chartKey": "小写英文", "label": "图表标题", "type": "bar", "params": {}, "encoding": {...}}],
  "notes": "给管理员的说明：做了哪些假设，需要确认什么"
}`;


/**
 * 校验一份查询定义并试运行：只读校验 → 禁用表 → 示例参数试运行 → 列语义以实际输出列为准（AI 标注过的保留，缺的补上）。
 * 返回 { ok: true, query, result, sampleParams, missing } 或 { ok: false, error }（error 用来交回 AI 修正）。
 */
async function checkAndRun(input, givenParams, testRun) {
  const qv = validateQueryInput(input);
  if (!qv.ok) return { ok: false, error: `查询校验失败：${qv.error}` };
  const denied = referencedDeniedTables(qv.value.sqlText);
  if (denied.length > 0) return { ok: false, error: `不允许使用这些表：${denied.join('、')}。` };
  const sampleParams = sampleParamsFor(qv.value.params, givenParams);
  let result;
  try {
    result = await testRun(qv.value, sampleParams);
  } catch (err) {
    return { ok: false, error: `SQL 试运行报错：${String(err?.message || err).slice(0, 500)}（示例参数：${JSON.stringify(sampleParams)}）` };
  }
  const given = new Map((qv.value.columns || []).map((c) => [c.column, c]));
  const missing = result.columns.filter((c) => !given.has(c));
  const columns = result.columns.map((c) => given.get(c) || { column: c, label: '', role: 'attr' });
  return { ok: true, query: { ...qv.value, columns }, result, sampleParams, missing };
}

const sampleOf = (result) => ({
  columns: result.columns,
  columnTypes: result.columnTypes || {},
  rows: (result.rows || []).slice(0, SAMPLE_ROWS),
  rowCount: result.rowCount ?? (result.rows || []).length,
});

// ─── 主流程 ─────────────────────────────────────────────────────────────────

/**
 * @param {object} deps
 *   - pool：mssql 连接池
 *   - llm(messages) → Promise<string>：调用模型，返回文本
 *   - existingQueries / existingCharts：已有定义（避免 key 冲突、提示可复用）
 *   - testRun(query, params) → Promise<{ columns, columnTypes, rows, rowCount }>
 *   - onProgress?(stage)：进度回调
 * @param {string} requirement 需求描述
 */
async function draftQueryAndChart(deps, requirement) {
  const { pool, llm, existingQueries = [], onProgress = () => {} } = deps;
  const need = String(requirement || '').trim();
  if (need.length < 4) throw new DraftError('请用一句话描述想看什么，比如「本月各客户销售额前 10」');
  if (need.length > 1000) throw new DraftError('需求描述不能超过 1000 字');

  // 1. 选表
  onProgress('选表');
  const custom = await listCustomTables(pool);
  const pickText = await llm([
    { role: 'system', content: PICK_SYSTEM },
    { role: 'user', content: `需求：${need}\n\n本库自定义表 / 视图：${custom.join('、') || '（无）'}` },
  ]);
  const pick = parseJsonObject(pickText);
  const tables = Array.isArray(pick?.tables) ? pick.tables.map(String) : [];
  if (tables.length === 0) throw new DraftError('AI 没有选出需要的表，请把需求说具体些（看什么数、按什么分）');

  // 2. 读结构
  onProgress('读表结构');
  const schema = await describeTables(pool, tables);
  if (schema.length === 0) throw new DraftError(`AI 选的表在库里都不存在或不允许使用：${tables.join('、')}`);
  const schemaText = schema.map((t) => `### ${t.table}\n${t.columns.join(', ')}`).join('\n\n');
  const existing = existingQueries.slice(0, 50).map((q) => `${q.queryKey}（${q.label}）`).join('、') || '（无）';

  // 3~4. 生成 → 校验 → 试运行 → 修正
  const messages = [
    { role: 'system', content: GEN_SYSTEM },
    { role: 'user', content: `需求：${need}\n\n已有命名查询（不要重复 queryKey）：${existing}\n\n可用表结构（列:类型(自定义字段说明)）：\n${schemaText}` },
  ];
  return generateDraft(deps, messages, schema.map((t) => t.table));
}

/**
 * 生成 → 校验 → 试运行 → 修正（最多 MAX_ATTEMPTS 轮）。messages 已含 system 与第一条 user。
 * 返回 { query, charts, sample, sampleParams, notes, unlabeledColumns, tables, attempts }。
 */
async function generateDraft(deps, messages, tables) {
  const { llm, existingQueries = [], existingCharts = [], testRun, onProgress = () => {} } = deps;
  const queryKeys = new Set(existingQueries.map((q) => q.queryKey));
  const chartKeys = new Set(existingCharts.map((c) => c.chartKey));
  let lastError = '';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    onProgress(attempt === 1 ? '生成查询与图表' : `第 ${attempt} 次修正`);
    const text = await llm(messages);
    messages.push({ role: 'assistant', content: text });
    const out = parseJsonObject(text);
    const fix = (msg) => {
      lastError = msg;
      messages.push({ role: 'user', content: `${msg}\n请修正后按同样的 JSON 格式完整返回。` });
    };
    const chartsIn = Array.isArray(out?.charts) ? out.charts.slice(0, MAX_CHARTS) : out?.chart ? [out.chart] : []
    if (!out || !out.query || chartsIn.length === 0) {
      fix('返回内容不是要求的 JSON（需要 query 和 charts 两部分）。');
      continue;
    }
    const q = { ...out.query, queryKey: uniqueKey(out.query.queryKey, queryKeys, QUERY_KEY_RE), roles: [], cacheSecs: 300, enabled: true };
    onProgress('试运行');
    const run = await checkAndRun(q, out.sampleParams, testRun);
    if (!run.ok) {
      fix(run.error);
      continue;
    }
    const { query, result, sampleParams, missing } = run;
    // 图表逐张校验：全部通过直接返回；有错且还能修正就交回 AI；最后一轮只要有一张对就返回对的
    const queryMap = new Map([[query.queryKey, query]]);
    const taken = new Set(chartKeys);
    const charts = [];
    const chartErrors = [];
    chartsIn.forEach((raw, i) => {
      const input = { ...raw, chartKey: uniqueKey(raw?.chartKey || `${query.queryKey}_${i + 1}`, taken, CHART_KEY_RE), queryKey: query.queryKey, drill: [] };
      const cv = validateChartInput(input, queryMap);
      if (cv.ok) {
        taken.add(cv.value.chartKey);
        charts.push(cv.value);
      } else chartErrors.push(`第 ${i + 1} 张「${raw?.label || ''}」：${cv.error}`);
    });
    if (chartErrors.length > 0 && (attempt < MAX_ATTEMPTS || charts.length === 0)) {
      fix(`图表配置有误：${chartErrors.join('；')}。SQL 的实际输出列为：${result.columns.join(', ')}。`);
      continue;
    }
    return {
      query,
      charts,
      sample: sampleOf(result),
      sampleParams,
      notes: String(out.notes || '').slice(0, 1000),
      unlabeledColumns: missing,
      tables,
      attempts: attempt,
    };
  }
  throw new DraftError(`AI 修正 ${MAX_ATTEMPTS} 次仍未成功：${lastError}`);
}


// ─── 对话结果收藏：把 Agent 临时写的 SQL 改成可复用的命名查询 ─────────────────

const FROM_SQL_SYSTEM = `${GEN_SYSTEM}

## 这次的任务：把对话里的临时 SQL 收藏成命名查询
用户在 AI 对话里问了一个问题，AI 当场写了下面这条 SQL 并得到了答案。把它整理成一条**可复用**的命名查询（以后每月 / 每天都能看）：
- 保持原 SQL 的取数逻辑与口径不变，只做必要改写（DECLARE / 变量 / 多语句改成单条 SELECT）
- 把写死的、会随时间或对象变化的常量改成参数：月份 / 年份 → @period（month 类型，'YYYY-MM'）/ @year（number），日期区间 → @dateFrom / @dateTo（date），GETDATE() 推算的当月 / 上月 → @period，具体客户 / 物料编码 → 对应参数；原值写进 sampleParams
- 原 SQL 里写死的用户编码就是提问人自己（见下面「提问人用户编码」）时，改成 @_loginUser，这样每个人看到的是自己的数据
- 固定的业务口径（如排除取消单、只看某类单据）保留为常量
- TOP 10 这类改成 TOP (@top) 并给默认值
- sampleQuestions 第一条用用户原来的问法（去掉具体月份等会过时的字眼）`;

/**
 * 从对话 SQL 起草：读 SQL 引用的表结构 → AI 参数化并补语义、推荐图表 → 试运行与修正（同 draftQueryAndChart）。
 * @param {{ sql: string, question?: string }} input
 */
async function draftFromSql(deps, input) {
  const { pool, existingQueries = [], onProgress = () => {} } = deps;
  const sqlText = String(input?.sql || '').trim();
  const question = String(input?.question || '').trim().slice(0, 500);
  if (!sqlText) throw new DraftError('缺少 SQL');
  if (sqlText.length > 20000) throw new DraftError('SQL 太长（超过 20000 字）');
  const denied = referencedDeniedTables(sqlText);
  if (denied.length > 0) throw new DraftError(`这条 SQL 用到了不允许收藏的表：${denied.join('、')}`);

  onProgress('读表结构');
  const tables = referencedTables(sqlText).slice(0, MAX_TABLES * 2);
  const schema = tables.length > 0 ? await describeTables(pool, tables) : [];
  const schemaText = schema.map((t) => `### ${t.table}\n${t.columns.join(', ')}`).join('\n\n') || '（未识别到表）';
  const existing = existingQueries.slice(0, 50).map((q) => `${q.queryKey}（${q.label}）`).join('、') || '（无）';
  // 收藏的是本人对话里的 SQL：告诉 AI 提问人编码，写死的本人编码改成 @_loginUser
  const asker = String(deps.userCode || '').trim().slice(0, 64);
  const messages = [
    { role: 'system', content: FROM_SQL_SYSTEM },
    {
      role: 'user',
      content: `用户的问题：${question || '（未提供）'}\n提问人用户编码：${asker || '（未知）'}\n\n对话里的 SQL：\n\`\`\`sql\n${sqlText}\n\`\`\`\n\n已有命名查询（不要重复 queryKey）：${existing}\n\n相关表结构（列:类型(自定义字段说明)）：\n${schemaText}`,
    },
  ];
  return generateDraft(deps, messages, schema.map((t) => t.table));
}

// ─── 按一句话修改已有查询 ───────────────────────────────────────────────────

const REVISE_SYSTEM = `你是 SAP Business One（SQL Server）BI 建模专家。用户要修改一条已有的「命名查询」，按要求改 SQL，并同步更新参数、列语义、口径。

${SQL_RULES}

## 修改原则
- 只改用户要求的部分；没要求的输出列、参数名尽量保持不变（看板和图表引用了它们）
- 改了口径就同步改 caliberNote；新增 / 删除的输出列同步 columns
- 需要用到给出结构以外的 SAP B1 标准表时可以直接用，但列名必须准确

## 输出（只返回 JSON）
{
  "query": {"sqlText": "...", "params": [...], "columns": [...], "caliberNote": "...", "description": "...", "sampleQuestions": [...]},
  "sampleParams": {"period": "2026-08"},
  "changes": "一两句话：改了什么",
  "notes": "需要管理员确认的地方（没有可留空）"
}`;

/** SQL 里 FROM / JOIN 引用的表名 */
function referencedTables(sqlText) {
  const out = new Set();
  const re = /\b(?:FROM|JOIN)\s+((?:\[?dbo\]?\.)?(\[[^\]]+\]|[@#\w]+))/gi;
  let m;
  while ((m = re.exec(String(sqlText || '')))) out.add(m[2].replace(/[[\]]/g, ''));
  return [...out];
}

/**
 * 按指令修改查询：current 为编辑器里（可未保存）的定义；queryKey / 名称 / 角色 / 缓存不变。
 * 返回 { query, sample, sampleParams, changes, notes, unlabeledColumns, attempts }。
 */
async function reviseQuery(deps, current, instruction) {
  const { pool, llm, testRun } = deps;
  const need = String(instruction || '').trim();
  if (need.length < 2) throw new DraftError('请说明要怎么改，比如「扣掉退货」「改成不含税」「加一个销售员参数」');
  if (need.length > 1000) throw new DraftError('修改说明不能超过 1000 字');
  const base = validateQueryInput(current || {});
  if (!base.ok) throw new DraftError(`当前查询有误，先修好再让 AI 改：${base.error}`);
  const schema = await describeTables(pool, referencedTables(base.value.sqlText));
  const schemaText = schema.map((t) => `### ${t.table}\n${t.columns.join(', ')}`).join('\n\n') || '（未识别到表）';
  const cur = base.value;
  const messages = [
    { role: 'system', content: REVISE_SYSTEM },
    {
      role: 'user',
      content:
        `修改要求：${need}\n\n当前查询：\n` +
        JSON.stringify({ label: cur.label, description: cur.description, sqlText: cur.sqlText, params: cur.params, columns: cur.columns, caliberNote: cur.caliberNote, sampleQuestions: cur.sampleQuestions }, null, 1) +
        `\n\n涉及表的结构（列:类型(自定义字段说明)）：\n${schemaText}`,
    },
  ];
  let lastError = '';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const text = await llm(messages);
    messages.push({ role: 'assistant', content: text });
    const out = parseJsonObject(text);
    const fix = (msg) => {
      lastError = msg;
      messages.push({ role: 'user', content: `${msg}\n请修正后按同样的 JSON 格式完整返回。` });
    };
    if (!out?.query?.sqlText) {
      fix('返回内容不是要求的 JSON（需要 query.sqlText）。');
      continue;
    }
    const merged = {
      ...cur,
      ...out.query,
      queryKey: cur.queryKey,
      label: cur.label,
      roles: cur.roles,
      cacheSecs: cur.cacheSecs,
      enabled: cur.enabled,
      sampleQuestions: Array.isArray(out.query.sampleQuestions) && out.query.sampleQuestions.length ? out.query.sampleQuestions : cur.sampleQuestions,
    };
    const run = await checkAndRun(merged, out.sampleParams, testRun);
    if (!run.ok) {
      fix(run.error);
      continue;
    }
    // 原有输出列被删掉时提醒（图表 / 看板可能引用）
    const removed = cur.columns.map((c) => c.column).filter((c) => !run.result.columns.includes(c));
    // 列的可见角色不交给 AI 决定：沿用原来的设置
    const roleOf = new Map(cur.columns.filter((c) => c.roles).map((c) => [c.column, c.roles]));
    const columns = run.query.columns.map(({ roles: _drop, ...c }) => (roleOf.has(c.column) ? { ...c, roles: roleOf.get(c.column) } : c));
    return {
      query: { ...run.query, columns },
      sample: sampleOf(run.result),
      sampleParams: run.sampleParams,
      changes: String(out.changes || '').slice(0, 500),
      notes: String(out.notes || '').slice(0, 1000),
      removedColumns: removed,
      unlabeledColumns: run.missing,
      attempts: attempt,
    };
  }
  throw new DraftError(`AI 修正 ${MAX_ATTEMPTS} 次仍未成功：${lastError}`);
}

// ─── 补全语义层 ─────────────────────────────────────────────────────────────

const ENRICH_SYSTEM = `你是 SAP Business One BI 语义层专家。根据一条命名查询的 SQL、实际输出列与样例数据，补全它的语义说明，让人和 AI 都能看懂、选对。

- description：这条查询回答什么问题（一句话）
- caliberNote：口径——数据来源单据、时间字段、是否含税、排除了什么（从 SQL 推断，不要编造 SQL 里没有的条件）
- columns：每个输出列 {"column", "label": 中文名, "role": "dimension|measure|time|attr", "format": "money|number|integer|percent"(度量才填), "unit"?: "元", "scale"?: 10000}
  dimension：可分组的名称；time：日期 / 期间；measure：可汇总的数值；attr：编码等
- sampleQuestions：业务人员可能怎么问，3~5 条，口语化

只返回 JSON：{"description": "...", "caliberNote": "...", "columns": [...], "sampleQuestions": [...]}`;

/**
 * 补全语义层：试运行拿到实际输出列与样例，交给 AI 补中文名、角色、格式、说明、口径、示例问法。
 * 不改 SQL 与参数。返回 { description, caliberNote, columns, sampleQuestions }。
 */
async function enrichQuery(deps, current, givenParams) {
  const { llm, testRun } = deps;
  const base = validateQueryInput(current || {});
  if (!base.ok) throw new DraftError(`当前查询有误：${base.error}`);
  const params = sampleParamsFor(base.value.params, givenParams);
  let result;
  try {
    result = await testRun(base.value, params);
  } catch (err) {
    throw new DraftError(`查询试运行失败，先让它能跑通：${String(err?.message || err).slice(0, 300)}`);
  }
  const rows = (result.rows || []).slice(0, 5);
  const text = await llm([
    { role: 'system', content: ENRICH_SYSTEM },
    {
      role: 'user',
      content:
        `名称：${base.value.label}\nSQL：\n${base.value.sqlText}\n\n参数：${JSON.stringify(base.value.params)}\n` +
        `输出列（列名:数据库类型）：${result.columns.map((c) => `${c}:${(result.columnTypes || {})[c] || '?'}`).join(', ')}\n` +
        `样例数据（前 ${rows.length} 行）：${JSON.stringify(rows).slice(0, 3000)}`,
    },
  ]);
  const out = parseJsonObject(text);
  if (!out) throw new DraftError('AI 返回格式异常，请重试');
  const cols = normalizeColumns((Array.isArray(out.columns) ? out.columns : []).filter((c) => result.columns.includes(c?.column)));
  if (!cols.ok) throw new DraftError(`AI 给的列语义不合法：${cols.error}`);
  const samples = (Array.isArray(out.sampleQuestions) ? out.sampleQuestions : []).map((q) => String(q).trim()).filter(Boolean).slice(0, 10);
  return {
    description: String(out.description || '').trim().slice(0, 1024),
    caliberNote: String(out.caliberNote || '').trim().slice(0, 1024),
    columns: cols.value,
    sampleQuestions: samples,
    outputColumns: result.columns,
  };
}

class DraftError extends Error {
  constructor(message) {
    super(message);
    this.code = 'BI_DRAFT_FAILED';
  }
}

module.exports = {
  PICK_SYSTEM,
  draftFromSql,
  draftQueryAndChart,
  reviseQuery,
  enrichQuery,
  referencedTables,
  DraftError,
  isDeniedTable,
  referencedDeniedTables,
  parseJsonObject,
  sampleParamsFor,
  uniqueKey,
  describeTables,
  listCustomTables,
};
