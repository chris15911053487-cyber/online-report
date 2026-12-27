/**
 * 命名查询的「取数后计算」：SQL 难写或老版本 SQL Server 写不了的算法（如多层 BOM 齐套）放在这里。
 *
 * 用法：SQL 里写注释 `-- @compute <名称>`，SQL 只负责把明细取全，执行后由对应函数换算成最终的列和行。
 * 在 bi-exec.executeQuery 里统一调用，所以看板、下钻、Agent、预警、导出拿到的都是算好的结果。
 */
const { BiParamError } = require('./bi-params');
const kit = require('./kit-explode');
const cost = require('./cost-trace');

/** 名称 → { columns: { 列名: 数据库类型 }, run(rows, params) → rows } */
const PROCESSORS = {
  'kit-summary': { columns: kit.SUMMARY_COLUMNS, run: (rows, params) => [kit.summarize(rows, params.itemCode)] },
  'kit-lines': { columns: kit.LINE_COLUMNS, run: (rows, params) => kit.explodeLines(rows, params.itemCode) },
  'cost-summary': { columns: cost.SUMMARY_COLUMNS, run: (rows) => cost.summarize(rows) },
  'cost-lines': { columns: cost.LINE_COLUMNS, run: (rows, params) => cost.lines(rows, params) },
  'cost-sources': { columns: cost.SOURCE_COLUMNS, run: (rows) => cost.composition(rows) },
};

/** 算法要用全部明细，不受看板 / 试运行的限行影响 */
const COMPUTE_INPUT_ROWS = 20000;

/** SQL 声明的计算；没声明返回 null，名称不认识时报错（不把半成品明细当结果给人看） */
function computeOf(sqlText) {
  const m = /--[ \t]*@compute[ \t]+([\w-]+)/.exec(String(sqlText || ''));
  if (!m) return null;
  const p = Object.hasOwn(PROCESSORS, m[1]) ? PROCESSORS[m[1]] : null;
  if (!p) throw new BiParamError(`SQL 里的 @compute ${m[1]} 不存在`);
  return p;
}

/** 把 runSqlLimited 的明细换算成最终结果（同一结构） */
function applyCompute(processor, raw, params, maxRows) {
  if (raw.truncated) throw new BiParamError(`明细超过 ${COMPUTE_INPUT_ROWS} 行，无法计算`);
  const rows = processor.run(raw.rows, params);
  return {
    columns: Object.keys(processor.columns),
    columnTypes: { ...processor.columns },
    rows: rows.slice(0, maxRows),
    truncated: rows.length > maxRows,
  };
}

module.exports = { computeOf, applyCompute, COMPUTE_INPUT_ROWS };
