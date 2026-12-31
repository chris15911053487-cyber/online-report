/**
 * 明细表（下钻明细面板）的纯逻辑：搜索、按列筛选、多列排序、合计、复制为 TSV。
 * 只处理已取回的结果行（≤ BI_MAX_ROWS），不再查库。
 */
import { formatValue, toNumber, type BiColumnDef, type BiColumnSemantic, type BiListDef, type BiSplitTotals } from './bi'
import type { BiRow } from './biOption'

export interface SortKey {
  column: string
  dir: 'asc' | 'desc'
}

/** 单元格的显示文字（搜索、复制都按它，和用户看到的一致） */
export function cellText(v: unknown, col: Pick<BiColumnDef, 'format'>): string {
  if (v == null) return ''
  if (col.format && col.format !== 'spark') return formatValue(v, { format: col.format })
  return String(v)
}

/**
 * 点表头：没排 → 升序 → 降序 → 取消。
 * additive（Shift + 点击）：在已有排序后追加 / 切换这一列；否则只按这一列排。
 */
export function toggleSort(sorts: SortKey[], column: string, additive: boolean): SortKey[] {
  const cur = sorts.find((s) => s.column === column)
  const next: SortKey | null = !cur ? { column, dir: 'asc' } : cur.dir === 'asc' ? { column, dir: 'desc' } : null
  if (!additive) return next ? [next] : []
  const rest = sorts.filter((s) => s.column !== column)
  if (!next) return rest
  return cur ? sorts.map((s) => (s.column === column ? next : s)) : [...rest, next]
}

function compare(a: unknown, b: unknown): number {
  // 空值总在最后（不论升降序，由调用方处理）
  const na = toNumber(a)
  const nb = toNumber(b)
  if (na != null && nb != null) return na - nb
  return String(a).localeCompare(String(b), 'zh-CN', { numeric: true })
}

/** 多列排序（稳定）；空值始终排在最后 */
export function sortRows(rows: BiRow[], sorts: SortKey[]): BiRow[] {
  if (sorts.length === 0) return rows
  return rows
    .map((r, i) => ({ r, i }))
    .sort((x, y) => {
      for (const s of sorts) {
        const a = x.r[s.column]
        const b = y.r[s.column]
        const ea = a == null || a === ''
        const eb = b == null || b === ''
        if (ea || eb) {
          if (ea && eb) continue
          return ea ? 1 : -1
        }
        const c = compare(a, b)
        if (c !== 0) return s.dir === 'asc' ? c : -c
      }
      return x.i - y.i
    })
    .map((x) => x.r)
}

/** 单元格文字，带上下面的小字列（搜索、筛选用） */
const fullText = (r: BiRow, c: BiColumnDef) => (c.subColumn ? `${cellText(r[c.column], c)} ${cellText(r[c.subColumn], {})}` : cellText(r[c.column], c))

/** 小字列拆成紧跟在后的单独一列（复制、导出用） */
export const expandSubColumns = (cols: BiColumnDef[]): BiColumnDef[] =>
  cols.flatMap((c) => (c.subColumn && !cols.some((x) => x.column === c.subColumn) ? [c, { column: c.subColumn, label: c.subLabel || c.subColumn }] : [c]))

/**
 * 搜索（任一列包含）+ 按列筛选（每列包含，全部满足）；不区分大小写，按显示文字匹配。
 */
export function filterRows(rows: BiRow[], cols: BiColumnDef[], search: string, colFilters: Record<string, string>): BiRow[] {
  const q = search.trim().toLowerCase()
  const per = Object.entries(colFilters)
    .map(([c, v]) => [c, v.trim().toLowerCase()] as const)
    .filter(([, v]) => v)
  if (!q && per.length === 0) return rows
  const byName = new Map(cols.map((c) => [c.column, c]))
  return rows.filter((r) => {
    for (const [c, v] of per) {
      if (!fullText(r, byName.get(c) ?? { column: c }).toLowerCase().includes(v)) return false
    }
    if (!q) return true
    return cols.some((c) => fullText(r, c).toLowerCase().includes(q))
  })
}

/**
 * 可合计的列：列语义为度量（measure）且不是百分比 / 单价；没登记语义的列，全部非空值都是数字才算。
 * 维度 / 时间 / 属性列（编码、年份、单号）不合计。
 */
export function summableColumns(cols: BiColumnDef[], rows: BiRow[], semantics: BiColumnSemantic[] = []): string[] {
  const sem = new Map(semantics.map((s) => [s.column, s]))
  return cols
    .filter((c) => {
      if (c.format === 'percent' || c.format === 'price' || c.format === 'spark') return false
      const s = sem.get(c.column)
      if (s) return s.role === 'measure' && s.format !== 'percent' && s.format !== 'price'
      let seen = false
      for (const r of rows) {
        const v = r[c.column]
        if (v == null || v === '') continue
        if (typeof v === 'boolean' || toNumber(v) == null) return false
        seen = true
      }
      return seen
    })
    .map((c) => c.column)
}

export function sumColumns(rows: BiRow[], columns: string[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const c of columns) out[c] = rows.reduce((s, r) => s + (toNumber(r[c]) ?? 0), 0)
  return out
}

/** 某列没有数值的行数（合计行提示「N 行没有…」） */
export const missingCount = (rows: BiRow[], column: string): number => rows.filter((r) => toNumber(r[column]) == null).length

/** 按某列的正负分开小计；没有负数和 0 时不需要（返回空） */
export function splitTotalRows(rows: BiRow[], sumCols: string[], def?: BiSplitTotals): { label: string; values: Record<string, number> }[] {
  if (!def) return []
  const sign = (r: BiRow) => Math.sign(toNumber(r[def.column]) ?? 0)
  const groups = [[1, def.positive], [-1, def.negative], ...(def.zero ? [[0, def.zero]] : [])] as [number, string][]
  const out = groups.flatMap(([s, label]) => {
    const list = rows.filter((r) => sign(r) === s)
    if (!list.length) return []
    const values = sumColumns(list, sumCols)
    for (const r of def.ratios || []) {
      const t = sumColumns(list, [r.top, r.bottom])
      if (Math.abs(t[r.bottom]) > 1e-6) values[r.column] = t[r.top] / t[r.bottom]
    }
    return [{ label, values, s }]
  })
  return out.some((g) => g.s !== 1) ? out.map(({ label, values }) => ({ label, values })) : []
}

/** 复制为 TSV（粘到 Excel 自动分列）：表头用显示名，数值保留原值不加千分位 */
export function toTsv(cols: BiColumnDef[], rows: BiRow[], label: (c: BiColumnDef) => string): string {
  const clean = (s: string) => s.replace(/[\t\r\n]+/g, ' ')
  const cell = (v: unknown, c: BiColumnDef) => {
    if (v == null) return ''
    const n = toNumber(v)
    if (n != null && c.format !== 'percent') return String(n)
    return clean(cellText(v, c))
  }
  return [cols.map((c) => clean(label(c))).join('\t'), ...rows.map((r) => cols.map((c) => cell(r[c.column], c)).join('\t'))].join('\n')
}

export interface ListGroup {
  label: string
  rows: BiRow[]
}

/**
 * 列表样式的筛选项：groups = 分类（配置的分类 + 全部）；levels = 单个等级（按 tones 的顺序，已有同名分类的不重复列）。
 */
export function listFilters(rows: BiRow[], list: BiListDef): { groups: ListGroup[]; levels: ListGroup[] } {
  const col = list.level
  if (!col || !list.groups?.length) return { groups: [], levels: [] }
  const pick = (values: string[]) => rows.filter((r) => values.includes(r[col] == null ? '' : String(r[col])))
  const groups = [...list.groups.map((g) => ({ label: g.label, rows: pick(g.values) })), { label: '全部', rows }]
  const levels = Object.keys(list.tones ?? {})
    .filter((v) => !groups.some((g) => g.label === v))
    .map((v) => ({ label: v, rows: pick([v]) }))
  return { groups, levels }
}

/** 列表表头的单列筛选值：文字包含 / 数字从～到（输入框原文）/ 勾选的值 */
export interface ColumnFilterValue {
  text?: string
  min?: string
  max?: string
  values?: string[]
}

export const isColumnFilterOn = (f?: ColumnFilterValue): boolean =>
  !!f && (!!f.text?.trim() || toNumber(f.min) != null || toNumber(f.max) != null || !!f.values?.length)

/** 数值按显示口径换算（万元、百分数、取整），筛选填的数和看到的一致 */
function shownNumber(v: unknown, sem?: BiColumnSemantic): number | null {
  const n = toNumber(v)
  if (n == null) return null
  const scaled = sem?.scale ? n / sem.scale : n
  return sem?.format === 'percent' ? scaled * 100 : sem?.format === 'integer' ? Math.round(scaled) : scaled
}

/** 各列条件全部满足；设了数字范围时空值不算满足 */
export function applyColumnFilters(rows: BiRow[], filters: Record<string, ColumnFilterValue>, semantics: BiColumnSemantic[] = []): BiRow[] {
  const active = Object.entries(filters).filter(([, f]) => isColumnFilterOn(f))
  if (active.length === 0) return rows
  return rows.filter((r) =>
    active.every(([col, f]) => {
      const s = r[col] == null ? '' : String(r[col])
      if (f.values?.length && !f.values.includes(s)) return false
      const q = f.text?.trim().toLowerCase()
      if (q && !s.toLowerCase().includes(q)) return false
      const min = toNumber(f.min)
      const max = toNumber(f.max)
      if (min == null && max == null) return true
      const n = shownNumber(r[col], semantics.find((x) => x.column === col))
      return n != null && (min == null || n >= min) && (max == null || n <= max)
    }),
  )
}
