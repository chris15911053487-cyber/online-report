/**
 * BI 图表库：bi_charts 的校验与增删改查，以及「看板引用 → 完整卡片」的展开。
 *
 * 三层：查询（数据与口径）→ 图表（怎么展示：引用一个查询 + 类型 + 列映射 + 下钻）→ 看板（筛选 + 选哪些图表 + 排版）。
 * 图表不认识任何看板：参数只能写固定值，其余由看板里**同名筛选自动提供**（大小写不敏感）；
 * 看板引用图表时可按需覆盖个别参数（$filter.xxx 或固定值）、标题与尺寸。
 * 运行时由 expandDashboard() 把引用展开成完整卡片，前端渲染、下钻、AI 上下文都只认展开后的卡片。
 */
const { sql } = require('./db');
const { SQL_CHINA_LOCAL_NOW_EXPR } = require('./china-datetime');
const { coerceParam } = require('./bi-params');

const CHART_KEY_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const COLUMN_RE = /^[^\s[\]"'`;]{1,128}$/;
const CARD_TYPES = new Set(['kpi', 'bar', 'line', 'pie', 'waterfall', 'sankey', 'table']);
/** 有维度 + 数值列的图表类型 */
const CHART_TYPES = new Set(['bar', 'line', 'pie', 'waterfall', 'sankey']);
const FORMATS = new Set(['number', 'money', 'price', 'percent', 'integer']);
/** 只用于表格列：行内迷你走势，单元格值是逗号分隔的数字（空 = 没有数） */
const COLUMN_FORMATS = new Set([...FORMATS, 'spark']);
const MAX_DRILL = 5;

function sqlErrorNumber(err) {
  return err?.number ?? err?.originalError?.info?.number ?? err?.originalError?.number;
}
function isMissingTable(err) {
  return sqlErrorNumber(err) === 208;
}
function safeParseJson(s, fallback) {
  try {
    const v = JSON.parse(s);
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const str = (v, max) => String(v ?? '').trim().slice(0, max);

function fail(error) {
  return { ok: false, error };
}

// ─── 校验：参数映射 / 列映射 / 下钻（看板引用覆盖参数时也用 normalizeParamMap） ───

/**
 * 参数映射：值为简单常量，或 "$filter.xxx"（须为 filterNames 中的筛选项）。
 * filterNames 为 null 表示不在看板里（图表本身），此时不允许 $filter 引用。
 */
function normalizeParamMap(input, filterNames, where) {
  if (input == null) return { ok: true, value: {} };
  if (!isPlainObject(input)) return fail(`${where} params 须为对象`);
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (!NAME_RE.test(k)) return fail(`${where} 参数名非法：「${k}」`);
    // 多选参数的固定值可写数组
    const ok = isScalar(v) || (Array.isArray(v) && v.length <= 200 && v.every((x) => x !== null && isScalar(x)));
    if (!ok) return fail(`${where} 参数「${k}」须为简单值（多选参数可写数组）或 $filter.xxx`);
    if (typeof v === 'string' && v.startsWith('$filter.')) {
      if (!filterNames) return fail(`${where} 参数「${k}」只能写固定值；看板筛选按同名自动提供`);
      const f = v.slice('$filter.'.length);
      if (!filterNames.has(f)) return fail(`${where} 参数「${k}」引用了不存在的筛选项：${f}`);
    }
    out[k] = v;
  }
  return { ok: true, value: out };
}

function column(v, where, field) {
  if (v == null || v === '') return { ok: true, value: undefined };
  const s = String(v).trim();
  if (!COLUMN_RE.test(s)) return fail(`${where} encoding.${field} 列名非法：「${s}」`);
  return { ok: true, value: s };
}

/** 涨跌颜色：up-good 上涨为好（销售）、up-bad 上涨为坏（成本）；不写 = 中性色 */
const TRENDS = new Set(['up-good', 'up-bad']);

/** 右轴的结构问题（与前端 utils/biAdmin.ts 的 cardProblems 一致）；没有问题返回 '' */
function rightAxisProblem(enc, type) {
  if (!enc.rightAxis || enc.rightAxis.length === 0) return '';
  if (type !== 'bar' && type !== 'line') return '只有柱状 / 折线图能设置右轴';
  if (enc.series) return '按系列列拆分时不能设置右轴';
  if (enc.horizontal) return '横向条形图不能设置右轴';
  const values = enc.values && enc.values.length ? enc.values : enc.value ? [enc.value] : [];
  const stray = enc.rightAxis.filter((c) => !values.includes(c));
  if (stray.length) return `右轴列「${stray.join('、')}」须是数值列之一`;
  if (values.every((c) => enc.rightAxis.includes(c))) return '至少留一个数值列在左轴';
  return '';
}

/** 堆叠：normal 数值堆叠、percent 百分比堆叠（每根柱子 = 100%） */
const STACKS = new Set(['normal', 'percent']);

/** 堆叠的结构问题（与前端 utils/biAdmin.ts 的 stackProblem 一致）；没有问题返回 '' */
function stackProblem(enc, type) {
  if (!enc.stack) return '';
  if (type !== 'bar') return '只有柱状图能堆叠';
  if (enc.series) return '';
  const values = enc.values && enc.values.length ? enc.values : enc.value ? [enc.value] : [];
  const left = values.filter((c) => !(enc.rightAxis || []).includes(c));
  if (left.length < 2) return '堆叠需要至少两个柱状数值列，或设置系列列';
  return '';
}

/** 各类型可选的合计方式（与前端 utils/bi.ts 的 sumModesFor 一致） */
const SUM_MODES = { bar: ['legend', 'header'], line: ['legend', 'header'], pie: ['header'], table: ['row'] };

/** 合计的结构问题（与前端 utils/biAdmin.ts 的 sumProblem 一致）；没有问题返回 '' */
function sumProblem(enc, type) {
  if (!enc.sumMode) return '';
  const modes = SUM_MODES[type] || [];
  if (!modes.includes(enc.sumMode)) return modes.length ? `该类型的合计方式须为 ${modes.join(' / ')}` : '该类型不能设置合计';
  const cols = enc.sumColumns || [];
  if (!cols.length) return '';
  if (type === 'table') {
    const shown = enc.columns ? enc.columns.map((c) => c.column) : null;
    const stray = shown ? cols.filter((c) => !shown.includes(c)) : [];
    return stray.length ? `合计列「${stray.join('、')}」不在表格的显示列中` : '';
  }
  const values = enc.values && enc.values.length ? enc.values : enc.value ? [enc.value] : [];
  const stray = cols.filter((c) => !values.includes(c));
  return stray.length ? `合计列「${stray.join('、')}」须是数值列之一` : '';
}

/** 瀑布图的结构问题（与前端 utils/biAdmin.ts 的 waterfallProblem 一致）；没有问题返回 '' */
function waterfallProblem(enc, type) {
  if (type !== 'waterfall') {
    if (enc.total || (enc.subtotals && enc.subtotals.length)) return '只有瀑布图能设置合计 / 小计';
    return '';
  }
  if (enc.values && enc.values.length > 1) return '瀑布图只能选一个数值列';
  if (enc.series && !enc.horizontal) return '瀑布图按分栏列拆开（如每年一栏）需要选横向';
  return '';
}

/** 桑基图的结构问题（与前端 utils/biAdmin.ts 的 sankeyProblem 一致）；没有问题返回 '' */
function sankeyProblem(enc, type) {
  if (type !== 'sankey') return enc.target ? '只有桑基图能设置去向列' : '';
  if (!enc.target) return '桑基图须设置去向列';
  if (enc.target === enc.dimension) return '桑基图的来源列和去向列不能是同一列';
  if (enc.values && enc.values.length > 1) return '桑基图只能选一个数值列';
  return '';
}

const LIST_TONES = new Set(['danger', 'warning', 'success', 'muted']);

/** 表格的列表样式 { title, note?, subtitle?, metrics?, level?, tones?, groups? }（与前端 utils/bi.ts 的 BiListDef 一致） */
function normalizeList(input, where) {
  if (!isPlainObject(input)) return fail(`${where} encoding.list 须为对象`);
  const out = {};
  for (const f of ['title', 'note', 'subtitle', 'level']) {
    const c = column(input[f], where, `list.${f}`);
    if (!c.ok) return c;
    if (c.value) out[f] = c.value;
  }
  if (!out.title) return fail(`${where} 列表样式须设置标题列`);
  if (input.metrics != null) {
    if (!Array.isArray(input.metrics) || input.metrics.length > 4) return fail(`${where} encoding.list.metrics 须为 ≤4 项的数组`);
    out.metrics = [];
    for (const m of input.metrics) {
      const c = column(m?.column, where, 'list.metrics');
      if (!c.ok) return c;
      if (!c.value) return fail(`${where} encoding.list.metrics 须写列名`);
      const u = column(m.unitColumn, where, 'list.metrics');
      if (!u.ok) return u;
      out.metrics.push({ column: c.value, ...(m.label ? { label: str(m.label, 32) } : {}), ...(m.unit ? { unit: str(m.unit, 16) } : {}), ...(u.value ? { unitColumn: u.value } : {}) });
    }
  }
  if (out.level && input.tones != null) {
    if (!isPlainObject(input.tones) || Object.keys(input.tones).length > 20) return fail(`${where} encoding.list.tones 须为对象`);
    for (const v of Object.values(input.tones)) if (!LIST_TONES.has(v)) return fail(`${where} encoding.list.tones 须为 ${[...LIST_TONES].join(' / ')}`);
    out.tones = { ...input.tones };
  }
  if (out.level && input.groups != null) {
    const ok = Array.isArray(input.groups) && input.groups.length <= 8 && input.groups.every((g) => isPlainObject(g) && str(g.label, 16) && Array.isArray(g.values) && g.values.length <= 20);
    if (!ok) return fail(`${where} encoding.list.groups 须为 ≤8 项的 { label, values }`);
    out.groups = input.groups.map((g) => ({ label: str(g.label, 16), values: g.values.map((v) => str(v, 64)) }));
  }
  return { ok: true, value: out };
}

function normalizeEncoding(input, type, where) {
  const e = isPlainObject(input) ? input : {};
  const out = {};
  for (const f of ['dimension', 'target', 'value', 'compare', 'series', 'label']) {
    const c = column(e[f], where, f);
    if (!c.ok) return c;
    if (c.value) out[f] = c.value;
  }
  if (e.values != null) {
    if (!Array.isArray(e.values) || e.values.length > 10) return fail(`${where} encoding.values 须为 ≤10 个列名的数组`);
    out.values = [];
    for (const v of e.values) {
      const c = column(v, where, 'values');
      if (!c.ok) return c;
      if (c.value) out.values.push(c.value);
    }
  }
  if (e.columns != null) {
    if (!Array.isArray(e.columns) || e.columns.length > 50) return fail(`${where} encoding.columns 须为 ≤50 项的数组`);
    out.columns = [];
    for (const c0 of e.columns) {
      const name = isPlainObject(c0) ? c0.column : c0;
      const c = column(name, where, 'columns');
      if (!c.ok) return c;
      const item = { column: c.value };
      if (isPlainObject(c0)) {
        if (c0.label) item.label = str(c0.label, 64);
        if (c0.format) {
          if (!COLUMN_FORMATS.has(c0.format)) return fail(`${where} 列「${c.value}」format 不支持`);
          item.format = c0.format;
        }
        // 表头取自数据：第一行 labelColumn 列的值（如动态月份）；为空时不显示这一列
        const lc = column(c0.labelColumn, where, 'columns.labelColumn');
        if (!lc.ok) return lc;
        if (lc.value) item.labelColumn = lc.value;
        // 本列下面用小字显示的另一列（如名称下的规格）
        const sc = column(c0.subColumn, where, 'columns.subColumn');
        if (!sc.ok) return sc;
        if (sc.value) item.subColumn = sc.value;
        if (c0.unit) item.unit = str(c0.unit, 16);
        if (c0.scale != null && c0.scale !== '') {
          const n = Number(c0.scale);
          if (!Number.isFinite(n) || n <= 0) return fail(`${where} 列「${c.value}」scale 须为正数（如 10000 表示按万显示）`);
          item.scale = n;
        }
      }
      out.columns.push(item);
    }
  }
  if (e.format != null && e.format !== '') {
    if (!FORMATS.has(e.format)) return fail(`${where} encoding.format 须为 ${[...FORMATS].join(' / ')}`);
    out.format = e.format;
  }
  if (e.unit) out.unit = str(e.unit, 16);
  if (e.scale != null) {
    const n = Number(e.scale);
    if (!Number.isFinite(n) || n <= 0) return fail(`${where} encoding.scale 须为正数（如 10000 表示按万显示）`);
    out.scale = n;
  }
  if (e.topN != null) {
    const n = Math.floor(Number(e.topN));
    if (!Number.isFinite(n) || n < 1 || n > 500) return fail(`${where} encoding.topN 须为 1~500`);
    out.topN = n;
  }
  if (e.horizontal != null) out.horizontal = !!e.horizontal;
  if (e.stack != null && e.stack !== '' && e.stack !== false) {
    const v = e.stack === true ? 'normal' : e.stack;
    if (!STACKS.has(v)) return fail(`${where} encoding.stack 须为 normal / percent`);
    out.stack = v;
  }
  // 右轴（柱 / 线组合）：values 里的一部分画成折线走右轴，如增长率与金额同图
  const listField = (field, max) => {
    if (e[field] == null) return { ok: true };
    if (!Array.isArray(e[field]) || e[field].length > max) return fail(`${where} encoding.${field} 须为 ≤${max} 个列名的数组`);
    const list = [];
    for (const v of e[field]) {
      const c = column(v, where, field);
      if (!c.ok) return c;
      if (c.value && !list.includes(c.value)) list.push(c.value);
    }
    if (list.length) out[field] = list;
    return { ok: true };
  };
  for (const [field, max] of [['rightAxis', 10], ['deltaColumns', 50], ['barColumns', 50], ['sumColumns', 50]]) {
    const r = listField(field, max);
    if (!r.ok) return r;
  }
  if (e.barShared) out.barShared = true;
  // 数据条画法：不写 = 条在左、数字在条末端；cell = 画成单元格背景，数字靠右，不占额外宽度
  if (e.barStyle != null && e.barStyle !== '') {
    if (e.barStyle !== 'cell') return fail(`${where} encoding.barStyle 须为 cell，不写为条 + 数字`);
    if (type === 'table') out.barStyle = 'cell';
  }
  if (e.negativeRed && (type === 'table' || type === 'kpi')) out.negativeRed = true;
  // 明细面板合计上方按某列正负分开小计（如卖出 / 退货）；ratios：小计行里按「分子合计 ÷ 分母合计」算的列
  if (e.splitTotals != null && type === 'table') {
    const s = e.splitTotals;
    if (!isPlainObject(s)) return fail(`${where} encoding.splitTotals 须为 { column, positive, negative, zero?, ratios? }`);
    const by = column(s.column, where, 'splitTotals.column');
    if (!by.ok) return by;
    const positive = str(s.positive, 32);
    const negative = str(s.negative, 32);
    const zero = str(s.zero, 32);
    if (!by.value || !positive || !negative) return fail(`${where} encoding.splitTotals 须设置 column、positive、negative`);
    if (s.ratios != null && (!Array.isArray(s.ratios) || s.ratios.length > 10)) return fail(`${where} encoding.splitTotals.ratios 须为 ≤10 项的数组`);
    const ratios = [];
    for (const r of s.ratios || []) {
      const item = {};
      for (const f of ['column', 'top', 'bottom']) {
        const c = column(r?.[f], where, `splitTotals.ratios.${f}`);
        if (!c.ok) return c;
        if (!c.value) return fail(`${where} encoding.splitTotals.ratios 每项须有 column、top、bottom`);
        item[f] = c.value;
      }
      ratios.push(item);
    }
    out.splitTotals = { column: by.value, positive, negative, ...(zero ? { zero } : {}), ...(ratios.length ? { ratios } : {}) };
  }
  // 表格：搜索框；点一行把该行某列的值写进看板筛选（选中联动其它卡片）
  if (e.searchable && type === 'table') out.searchable = true;
  // 单条信息样式：只显示第一行，title 列作标题，columns 排成「列名 值」
  if (e.record != null && type === 'table') {
    const c = column(e.record?.title, where, 'record.title');
    if (!c.ok) return c;
    if (!c.value) return fail(`${where} encoding.record 须设置 title`);
    out.record = { title: c.value };
  }
  if (e.list != null && type === 'table') {
    const l = normalizeList(e.list, where);
    if (!l.ok) return l;
    out.list = l.value;
  }
  if (e.selectFilter != null && e.selectFilter !== '' && type === 'table') {
    if (!isPlainObject(e.selectFilter)) return fail(`${where} encoding.selectFilter 须为 { filter, column }`);
    const filter = str(e.selectFilter.filter, 64);
    if (!NAME_RE.test(filter)) return fail(`${where} 点行联动的筛选名非法：「${filter}」`);
    const c = column(e.selectFilter.column, where, 'selectFilter');
    if (!c.ok) return c;
    if (!c.value) return fail(`${where} 点行联动须选择取值列`);
    // tab：选中后切到这个页签（明细卡片放在另一个页签时用）
    const tab = str(e.selectFilter.tab, 32);
    out.selectFilter = { filter, column: c.value, ...(tab ? { tab } : {}) };
  }
  // 合计：legend 图例上 / header 标题下方（饼图环中间）/ row 表格合计行；不显示合计时不留合计列
  if (e.sumMode != null && e.sumMode !== '' && e.sumMode !== 'none') out.sumMode = String(e.sumMode);
  if (!out.sumMode) delete out.sumColumns;
  // 表格合计列里有空值时，「合计」后面写「N 行 + 这段文字」（如「没有成本价，合计偏低」）
  if (out.sumMode === 'row' && str(e.sumMissing, 32)) out.sumMissing = str(e.sumMissing, 32);
  // 瀑布图：末尾合计柱的名称、画成小计柱的项目（维度列的值，不是列名）
  if (e.total != null && String(e.total).trim()) out.total = str(e.total, 32);
  if (e.subtotals != null) {
    if (!Array.isArray(e.subtotals) || e.subtotals.length > 20) return fail(`${where} encoding.subtotals 须为 ≤20 个名称的数组`);
    const list = [...new Set(e.subtotals.map((v) => str(v, 64)).filter(Boolean))];
    if (list.length) out.subtotals = list;
  }
  if (e.fromZero) out.fromZero = true;
  if (e.trend != null && e.trend !== '') {
    if (!TRENDS.has(e.trend)) return fail(`${where} encoding.trend 须为 ${[...TRENDS].join(' / ')}`);
    out.trend = e.trend;
  }
  if (e.labels != null && e.labels !== '' && e.labels !== 'auto') {
    if (type === 'pie') {
      if (!['value', 'both', 'hide'].includes(e.labels)) return fail(`${where} 饼图 encoding.labels 须为 auto（比例）/ value（金额）/ both（金额 + 比例）/ hide`);
    } else if (!['show', 'hide'].includes(e.labels)) return fail(`${where} encoding.labels 须为 auto / show / hide`);
    out.labels = e.labels;
  }
  // 桑基图纵向排布：不写 = 居中展开，top = 顶部对齐
  if (e.flowAlign != null && e.flowAlign !== '' && e.flowAlign !== 'center') {
    if (e.flowAlign !== 'top') return fail(`${where} encoding.flowAlign 须为 top（顶部对齐），不写为居中展开`);
    if (type === 'sankey') out.flowAlign = 'top';
  }
  // 必需字段
  if (type === 'kpi' && !out.value) return fail(`${where} KPI 须设置 encoding.value`);
  if (CHART_TYPES.has(type)) {
    if (!out.dimension) return fail(`${where} 图表须设置 encoding.dimension`);
    if (!out.value && !(out.values && out.values.length)) return fail(`${where} 图表须设置 encoding.value 或 values`);
  }
  if (out.rightAxis) {
    const problem = rightAxisProblem(out, type);
    if (problem) return fail(`${where} ${problem}`);
  }
  const sp = stackProblem(out, type);
  if (sp) return fail(`${where} ${sp}`);
  const sm = sumProblem(out, type);
  if (sm) return fail(`${where} ${sm}`);
  const wp = waterfallProblem(out, type);
  if (wp) return fail(`${where} ${wp}`);
  const kp = sankeyProblem(out, type);
  if (kp) return fail(`${where} ${kp}`);
  return { ok: true, value: out };
}

/**
 * 去掉没有权限的列（hidden = 小写列名集合）之后的 encoding。
 * 表格去掉对应的列；数值 / 维度等缺了就画不出来的列受限时返回 null（整张卡片不显示）。
 */
function restrictEncoding(enc, type, hidden) {
  if (!enc || hidden.size === 0) return enc;
  const off = (c) => c != null && hidden.has(String(c).toLowerCase());
  const out = { ...enc };
  if (['value', 'dimension', 'target', 'series'].some((f) => off(enc[f]))) return null;
  for (const f of ['compare', 'label']) if (off(enc[f])) delete out[f];
  if (enc.values) {
    out.values = enc.values.filter((c) => !off(c));
    if (enc.values.length && !out.values.length && !enc.value) return null;
  }
  if (enc.columns) {
    out.columns = enc.columns.filter((c) => !off(c.column)).map((c) => {
      const item = { ...c };
      for (const f of ['subColumn', 'labelColumn']) if (off(item[f])) delete item[f];
      return item;
    });
    if (enc.columns.length && !out.columns.length && type === 'table') return null;
  }
  for (const f of ['rightAxis', 'deltaColumns', 'barColumns', 'sumColumns']) {
    if (!enc[f]) continue;
    out[f] = enc[f].filter((c) => !off(c));
    if (out[f].length) continue;
    delete out[f];
    // 指定的合计列全看不到：不能退回「自动合计其它列」
    if (f === 'sumColumns' && enc.sumColumns.length) delete out.sumMode;
  }
  if (!out.sumColumns && enc.sumColumns) delete out.sumMissing;
  if (enc.splitTotals) {
    if (off(enc.splitTotals.column)) delete out.splitTotals;
    else if (enc.splitTotals.ratios) out.splitTotals = { ...enc.splitTotals, ratios: enc.splitTotals.ratios.filter((r) => ![r.column, r.top, r.bottom].some(off)) };
  }
  if (enc.record && off(enc.record.title)) return null;
  if (enc.selectFilter && off(enc.selectFilter.column)) delete out.selectFilter;
  if (enc.list) {
    const l = { ...enc.list };
    if (off(l.title)) return null;
    for (const f of ['note', 'subtitle']) if (off(l[f])) delete l[f];
    if (off(l.level)) for (const f of ['level', 'tones', 'groups']) delete l[f];
    if (l.metrics) l.metrics = l.metrics.filter((m) => !off(m.column) && !off(m.unitColumn));
    out.list = l;
  }
  return out;
}

function normalizeDrill(input, knownQueries, where) {
  if (input == null) return { ok: true, value: [] };
  if (!Array.isArray(input)) return fail(`${where} drill 须为数组`);
  if (input.length > MAX_DRILL) return fail(`${where} 下钻不能超过 ${MAX_DRILL} 级`);
  const out = [];
  for (let i = 0; i < input.length; i++) {
    const d = input[i];
    const w = `${where} 第 ${i + 1} 级下钻`;
    if (!isPlainObject(d)) return fail(`${w} 须为对象`);
    const queryKey = str(d.queryKey, 64).toLowerCase();
    if (!knownQueries.has(queryKey)) return fail(`${w} 引用了不存在的查询：「${queryKey}」`);
    const bind = isPlainObject(d.bind) ? d.bind : {};
    const outBind = {};
    for (const [p, c] of Object.entries(bind)) {
      if (!NAME_RE.test(p)) return fail(`${w} bind 参数名非法：「${p}」`);
      const cc = String(c ?? '').trim();
      if (!COLUMN_RE.test(cc)) return fail(`${w} bind「${p}」列名非法`);
      outBind[p] = cc;
    }
    const pm = normalizeParamMap(d.params, null, w);
    if (!pm.ok) return pm;
    const type = str(d.type || 'table', 16).toLowerCase();
    if (!CARD_TYPES.has(type) || type === 'kpi') return fail(`${w} type 须为 bar / line / pie / waterfall / sankey / table`);
    const enc = normalizeEncoding(d.encoding, type, w);
    if (!enc.ok) return enc;
    const level = { queryKey, label: str(d.label || queryKey, 32), bind: outBind, params: pm.value, type, encoding: enc.value };
    // 打开方式：不写 = 自动（表格在明细面板，图表在卡片里）
    if (d.open != null && d.open !== '') {
      if (d.open !== 'inline' && d.open !== 'panel') return fail(`${w} open 须为 inline / panel`);
      level.open = d.open;
    }
    out.push(level);
  }
  return { ok: true, value: out };
}

/** 按类型的默认宽度（12 栅格）：KPI 1/4；折线 / 表格 / 桑基图整行；饼图 1/3；柱状半宽；瀑布图 2/3（与前端 defaultChartSize 一致） */
const DEFAULT_WIDTH = { kpi: 3, line: 12, table: 12, pie: 4, bar: 6, waterfall: 8, sankey: 12 };
/** 默认高度档位：桑基图节点多、要高一档，其余 2 */
const DEFAULT_HEIGHT = { sankey: 3 };

function normalizeSize(input, type) {
  const s = isPlainObject(input) ? input : {};
  const w = Math.min(12, Math.max(1, Math.floor(Number(s.w) || DEFAULT_WIDTH[type] || 6)));
  const h = type === 'kpi' ? 1 : Math.min(4, Math.max(1, Math.floor(Number(s.h) || DEFAULT_HEIGHT[type] || 2)));
  return { w, h };
}

/**
 * 校验图表。knownQueries：Set 或 Map<queryKey, 查询定义>（传 Map 时还会做引用完整性检查，
 * 但不要求必填参数有来源——那由看板的同名筛选提供，保存看板时再查）。
 * 返回 { ok, error?, value? }
 */
function validateChartInput(input, knownQueries) {
  const chartKey = str(input?.chartKey, 64).toLowerCase();
  if (!CHART_KEY_RE.test(chartKey)) {
    return fail('chartKey 须为小写字母开头、仅含小写字母/数字/下划线/连字符、≤64 字符');
  }
  const label = str(input?.label, 200);
  if (!label) return fail('标题不能为空');
  if (label.length > 64) return fail('标题不能超过 64 字符');
  const subtitle = str(input?.subtitle, 128);
  const description = String(input?.description || '').trim();
  if (description.length > 1024) return fail('说明不能超过 1024 字符');
  const type = str(input?.type, 16).toLowerCase();
  if (!CARD_TYPES.has(type)) return fail(`type 须为 ${[...CARD_TYPES].join(' / ')}`);
  const byKey = knownQueries instanceof Map ? knownQueries : null;
  const known = byKey ? new Set(byKey.keys()) : knownQueries instanceof Set ? knownQueries : new Set(knownQueries || []);
  const queryKey = str(input?.queryKey, 64).toLowerCase();
  if (!known.has(queryKey)) return fail(`引用了不存在的查询：「${queryKey}」`);
  const where = '图表';
  const pm = normalizeParamMap(input?.params, null, where);
  if (!pm.ok) return pm;
  const enc = normalizeEncoding(input?.encoding, type, where);
  if (!enc.ok) return enc;
  const drill = normalizeDrill(input?.drill, known, where);
  if (!drill.ok) return drill;
  const value = {
    chartKey,
    label,
    subtitle,
    description,
    type,
    queryKey,
    params: pm.value,
    encoding: enc.value,
    drill: drill.value,
    size: normalizeSize(input?.size, type),
    enabled: input?.enabled !== false,
  };
  if (byKey) {
    const problems = checkChartRefs(value, byKey);
    if (problems.length > 0) return fail(problems.slice(0, 5).join('；'));
  }
  return { ok: true, value };
}

// ─── 引用完整性 ─────────────────────────────────────────────────────────────

/** encoding 里引用的全部列名 */
function encodingColumns(enc) {
  const cols = [];
  for (const f of ['dimension', 'target', 'value', 'compare', 'series', 'label']) if (enc[f]) cols.push(enc[f]);
  for (const v of enc.values || []) cols.push(v);
  for (const v of enc.rightAxis || []) cols.push(v);
  for (const v of enc.deltaColumns || []) cols.push(v);
  for (const v of enc.barColumns || []) cols.push(v);
  for (const v of enc.sumColumns || []) cols.push(v);
  if (enc.selectFilter) cols.push(enc.selectFilter.column);
  if (enc.splitTotals) cols.push(enc.splitTotals.column, ...(enc.splitTotals.ratios || []).flatMap((r) => [r.column, r.top, r.bottom]));
  if (enc.record) cols.push(enc.record.title);
  if (enc.list) cols.push(...[enc.list.title, enc.list.note, enc.list.subtitle, enc.list.level, ...(enc.list.metrics || []).flatMap((m) => [m.column, m.unitColumn])].filter(Boolean));
  for (const c of enc.columns || []) cols.push(c.column, ...[c.labelColumn, c.subColumn].filter(Boolean));
  return cols;
}

/**
 * 卡片（图表或展开后的看板卡片）与查询定义是否对得上。queriesByKey：Map<queryKey, { label, params, columns }>。
 * - params / bind 的参数名须是该查询声明的参数；
 * - requireSources：必填且无默认值的参数须有来源（卡片：params；下钻：本级 params + 各级 bind 累积）；
 * - 查询登记了输出列时：encoding 用到的列、bind 取值的列须在其中（未登记列的旧查询跳过列检查）。
 * 返回问题列表（空 = 通过）。
 */
function checkCardRefs(card, queriesByKey, where, { requireSources = true, filters = null } = {}) {
  const problems = [];
  const paramNames = (q) => new Set((q.params || []).map((p) => p.name.toLowerCase()));
  const columnSet = (q) => ((q.columns || []).length > 0 ? new Set(q.columns.map((c) => c.column)) : null);
  const filterByName = new Map((filters || []).map((f) => [f.name, f]));
  const checkLevel = (w, q, params, encoding, provided) => {
    const names = paramNames(q);
    const defs = new Map((q.params || []).map((p) => [p.name.toLowerCase(), p]));
    for (const [k, v] of Object.entries(params || {})) {
      const def = defs.get(k.toLowerCase());
      if (!names.has(k.toLowerCase())) {
        problems.push(`${w}：「${k}」不是查询「${q.label}」的参数`);
        continue;
      }
      if (typeof v === 'string' && v.startsWith('$filter.')) {
        // 多选筛选的值是一组，只能传给多选参数
        const f = filterByName.get(v.slice('$filter.'.length));
        if (f?.multiple && def.type !== 'list') problems.push(`${w}：筛选「${f.label || f.name}」是多选，参数「${def.label || def.name}」不是多选参数`);
        continue;
      }
      // 固定值按参数的类型 / 可选值 / 范围检查
      try {
        coerceParam(def, v);
      } catch (err) {
        problems.push(`${w}：${err.message}`);
      }
    }
    if (requireSources) {
      const have = new Set([...Object.keys(params || {}), ...provided].map((k) => k.toLowerCase()));
      for (const p of q.params || []) {
        if (p.required && p.default == null && !have.has(p.name.toLowerCase())) {
          problems.push(`${w}：查询「${q.label}」的必填参数「${p.label || p.name}」没有取值来源`);
        }
      }
    }
    const cols = columnSet(q);
    if (cols) {
      for (const c of encodingColumns(encoding || {})) {
        if (!cols.has(c)) problems.push(`${w}：列「${c}」不在查询「${q.label}」的输出列中`);
      }
    }
  };
  const q = queriesByKey.get(card.queryKey);
  if (!q) return [`${where}：查询「${card.queryKey}」不存在`];
  checkLevel(where, q, card.params, card.encoding, []);
  let source = q;
  const bound = [];
  (card.drill || []).forEach((d, i) => {
    const w = `${where} 第 ${i + 1} 级下钻「${d.label}」`;
    const target = queriesByKey.get(d.queryKey);
    if (!target) {
      problems.push(`${w}：查询「${d.queryKey}」不存在`);
      return;
    }
    const names = paramNames(target);
    const srcCols = columnSet(source);
    for (const [p, col] of Object.entries(d.bind || {})) {
      if (!names.has(p.toLowerCase())) problems.push(`${w}：「${p}」不是查询「${target.label}」的参数`);
      if (srcCols && !srcCols.has(col)) problems.push(`${w}：取值列「${col}」不在上一级查询「${source.label}」的输出列中`);
      bound.push(p);
    }
    checkLevel(w, target, d.params, d.encoding, bound);
    source = target;
  });
  return problems;
}

/** 图表自身的检查：不要求必填参数有来源（由看板同名筛选提供） */
function checkChartRefs(chart, queriesByKey) {
  return checkCardRefs(chart, queriesByKey, `图表「${chart.label}」`, { requireSources: false });
}

// ─── 展开：看板引用 + 图表 → 完整卡片 ───────────────────────────────────────

/** 查询参数里没取值的，按名称（大小写不敏感）找同名筛选，绑定为 $filter.xxx */
function autoBindFilters(paramDefs, filters, taken) {
  const byLower = new Map((filters || []).map((f) => [f.name.toLowerCase(), f.name]));
  const out = {};
  for (const p of paramDefs || []) {
    const k = p.name.toLowerCase();
    if (taken.has(k)) continue;
    const f = byLower.get(k);
    if (f) out[p.name] = `$filter.${f}`;
  }
  return out;
}

const lowerKeys = (o) => new Set(Object.keys(o || {}).map((k) => k.toLowerCase()));
const withoutKeys = (o, keys) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => !keys.has(k.toLowerCase())));

/**
 * 看板里的一项引用 { id, chartKey, title?, params?, layout? } + 图表定义 → 完整卡片
 * { id, chartKey, type, title, subtitle, queryKey, params, encoding, drill, layout }。
 * 参数优先级：看板覆盖 > 图表固定值 > 同名筛选自动绑定。
 * 下钻：上一级点中行的列（bind）最优先；看板覆盖同样作用于下钻里同名的参数；其后为该级固定值、同名筛选。
 */
function resolveCard(ref, chart, filters, queriesByKey) {
  const overrides = ref.params || {};
  const overrideKeys = lowerKeys(overrides);
  const fixed = withoutKeys(chart.params, overrideKeys);
  const q = queriesByKey.get(chart.queryKey);
  const taken = new Set([...overrideKeys, ...lowerKeys(fixed)]);
  const params = { ...fixed, ...autoBindFilters(q?.params, filters, taken), ...overrides };
  const bound = new Set();
  const drill = (chart.drill || []).map((d) => {
    for (const k of Object.keys(d.bind || {})) bound.add(k.toLowerCase());
    const target = queriesByKey.get(d.queryKey);
    const targetNames = new Set((target?.params || []).map((p) => p.name.toLowerCase()));
    const over = Object.fromEntries(
      Object.entries(overrides).filter(([k]) => targetNames.has(k.toLowerCase()) && !bound.has(k.toLowerCase())),
    );
    const own = withoutKeys(d.params, new Set([...lowerKeys(over), ...bound]));
    const t = new Set([...bound, ...lowerKeys(own), ...lowerKeys(over)]);
    return { ...d, params: { ...own, ...autoBindFilters(target?.params, filters, t), ...over } };
  });
  return {
    id: ref.id,
    chartKey: chart.chartKey,
    type: chart.type,
    title: ref.title || chart.label,
    subtitle: chart.subtitle || '',
    queryKey: chart.queryKey,
    params,
    encoding: chart.encoding,
    drill,
    layout: ref.layout || chart.size || normalizeSize(null, chart.type),
    ...(ref.tab ? { tab: ref.tab } : {}),
  };
}

/**
 * 把看板的图表引用展开成完整卡片。引用了不存在 / 已停用图表的项跳过（计入 missingCharts）。
 * charts：图表数组或 Map<chartKey, 图表>；queries：查询数组或 Map。
 */
function expandDashboard(dashboard, charts, queries) {
  const chartMap = charts instanceof Map ? charts : new Map((charts || []).map((c) => [c.chartKey, c]));
  const queryMap = queries instanceof Map ? queries : new Map((queries || []).map((q) => [q.queryKey, q]));
  const cards = [];
  let missingCharts = 0;
  for (const ref of dashboard.cards || []) {
    const chart = chartMap.get(ref.chartKey);
    if (!chart || chart.enabled === false) {
      missingCharts += 1;
      continue;
    }
    cards.push(resolveCard(ref, chart, dashboard.filters || [], queryMap));
  }
  return { ...dashboard, cards, missingCharts };
}

// ─── 增删改查 ───────────────────────────────────────────────────────────────

function rowToChart(row) {
  const type = String(row.chart_type || 'table');
  return {
    id: Number(row.id),
    chartKey: String(row.chart_key),
    label: String(row.label || ''),
    subtitle: String(row.subtitle || ''),
    description: String(row.description || ''),
    type,
    queryKey: String(row.query_key || ''),
    params: safeParseJson(row.params_json, {}),
    encoding: safeParseJson(row.encoding_json, {}),
    drill: safeParseJson(row.drill_json, []),
    size: normalizeSize(safeParseJson(row.size_json, null), type),
    enabled: !!row.enabled,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    updatedBy: row.updated_by_name || row.updated_by || null,
  };
}

const COLS = 'id, chart_key, label, subtitle, description, chart_type, query_key, params_json, encoding_json, drill_json, size_json, enabled, updated_at, updated_by, updated_by_name';

async function listAllCharts(pool) {
  try {
    const rs = await pool.request().query(`SELECT ${COLS} FROM dbo.bi_charts ORDER BY chart_key ASC`);
    return (rs.recordset || []).map(rowToChart);
  } catch (err) {
    if (isMissingTable(err)) return [];
    throw err;
  }
}

async function getChart(pool, chartKey) {
  const k = str(chartKey, 64).toLowerCase();
  if (!k) return null;
  try {
    const rs = await pool.request().input('k', sql.NVarChar(64), k).query(`SELECT ${COLS} FROM dbo.bi_charts WHERE chart_key = @k`);
    const row = rs.recordset && rs.recordset[0];
    return row ? rowToChart(row) : null;
  } catch (err) {
    if (isMissingTable(err)) return null;
    throw err;
  }
}

/** @param {{ code: string, name: string } | null} [by] 操作人 */
async function upsertChart(pool, value, by = null) {
  await pool
    .request()
    .input('chart_key', sql.NVarChar(64), value.chartKey)
    .input('label', sql.NVarChar(64), value.label)
    .input('subtitle', sql.NVarChar(128), value.subtitle)
    .input('description', sql.NVarChar(1024), value.description)
    .input('chart_type', sql.NVarChar(16), value.type)
    .input('query_key', sql.NVarChar(64), value.queryKey)
    .input('params_json', sql.NVarChar(sql.MAX), JSON.stringify(value.params))
    .input('encoding_json', sql.NVarChar(sql.MAX), JSON.stringify(value.encoding))
    .input('drill_json', sql.NVarChar(sql.MAX), JSON.stringify(value.drill))
    .input('size_json', sql.NVarChar(64), JSON.stringify(value.size))
    .input('enabled', sql.Bit, value.enabled)
    .input('updated_by', sql.NVarChar(64), by?.code || null)
    .input('updated_by_name', sql.NVarChar(128), by?.name || null)
    .query(`
      MERGE dbo.bi_charts AS t
      USING (SELECT @chart_key AS chart_key) AS s ON t.chart_key = s.chart_key
      WHEN MATCHED THEN UPDATE SET
        label = @label, subtitle = @subtitle, description = @description, chart_type = @chart_type,
        query_key = @query_key, params_json = @params_json, encoding_json = @encoding_json,
        drill_json = @drill_json, size_json = @size_json, enabled = @enabled, updated_at = ${SQL_CHINA_LOCAL_NOW_EXPR},
        updated_by = @updated_by, updated_by_name = @updated_by_name
      WHEN NOT MATCHED THEN
        INSERT (chart_key, label, subtitle, description, chart_type, query_key, params_json, encoding_json, drill_json, size_json, enabled, updated_by, updated_by_name)
        VALUES (@chart_key, @label, @subtitle, @description, @chart_type, @query_key, @params_json, @encoding_json, @drill_json, @size_json, @enabled, @updated_by, @updated_by_name);
    `);
  return getChart(pool, value.chartKey);
}

async function deleteChart(pool, chartKey) {
  const rs = await pool
    .request()
    .input('k', sql.NVarChar(64), str(chartKey, 64).toLowerCase())
    .query(`DELETE FROM dbo.bi_charts WHERE chart_key = @k`);
  return rs.rowsAffected && rs.rowsAffected[0] > 0;
}

/** 图表是否用到某查询（主查询或任一级下钻） */
function chartUsesQuery(chart, queryKey) {
  return chart.queryKey === queryKey || (chart.drill || []).some((d) => d.queryKey === queryKey);
}

module.exports = {
  CHART_KEY_RE,
  CARD_TYPES,
  normalizeParamMap,
  normalizeEncoding,
  normalizeDrill,
  normalizeSize,
  validateChartInput,
  checkCardRefs,
  checkChartRefs,
  encodingColumns,
  restrictEncoding,
  resolveCard,
  expandDashboard,
  rowToChart,
  listAllCharts,
  getChart,
  upsertChart,
  deleteChart,
  chartUsesQuery,
};
