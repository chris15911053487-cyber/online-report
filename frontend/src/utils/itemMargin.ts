/**
 * 单品毛利分析（views/ItemMarginView）的数据与计算：后端返回「物料 × 月份」明细，合计、毛利率、单价都在这里汇总。
 * 毛利率用百分数值（40.12 = 40.12%），差值就是百分点。
 */
import { sparkSegments } from './bi'

export const METRICS = ['毛利', '毛利率 %', '收入', '成本', '数量', '单位售价', '单位成本', '月底加权价'] as const
export type Metric = (typeof METRICS)[number]
/** 主表里固定显示的走势，不随「月份列显示」变化 */
export const FIXED_SPARKS: Metric[] = ['收入', '成本', '毛利', '毛利率 %', '单位售价', '单位成本', '月底加权价']
export const SUM_METRICS: Metric[] = ['收入', '成本', '毛利', '毛利率 %']
/** 没有物料编码的单据行（服务、费用），与后端 bi-templates/item-margin.js 的 NO_ITEM 一致 */
export const NO_ITEM = '(无物料编码)'

/** 对比图最多几个物料：颜色 + 形状能区分的数量 */
export const MAX_PICK = 6
/** 相邻两色尽量拉开 */
export const SLOT_TOKENS = ['chart-1', 'chart-6', 'chart-5', 'chart-4', 'chart-3', 'chart-2']

export interface Agg {
  qty: number
  rev: number
  cost: number
  accRev: number
  noCost: number
  noPrice: number
  /** 卖出的行（数量 > 0，不含退货）：单位售价、单位成本按它算，免得退货把平均值拉歪 */
  soldQty: number
  soldRev: number
  soldCost: number
}
export interface MarginItem {
  code: string
  name: string
  /** 规格；没填为空 */
  spec: string
  group: string
  uom: string
  tot: Agg
  /** 与 months 对应；没有销售的月份为 null */
  m: (Agg | null)[]
  /** 期内有没有符合条件的销售；没有的只看结存和加权价 */
  sold: boolean
  /** 没有库存流水的（服务、费用）为 null */
  stock: Stock | null
}
/** 各月底的结存（全部仓库，不含调拨）和最近入库价 */
export interface Stock {
  qty: (number | null)[]
  amt: number[]
  last: number | null
  lastDate: string
}
export interface MarginData {
  months: string[]
  items: MarginItem[]
  all: { tot: Agg; m: (Agg | null)[] }
  /** 一笔销售都没有的月份 */
  empty: string[]
}
export interface MarginResponse {
  months: string[]
  items: { code: string; name: string; spec?: string; group: string; uom: string; cells: number[][]; stock?: Stock | null }[]
}

export const zeroAgg = (): Agg => ({ qty: 0, rev: 0, cost: 0, accRev: 0, noCost: 0, noPrice: 0, soldQty: 0, soldRev: 0, soldCost: 0 })
function add(o: Agg, x: Agg): Agg {
  for (const k of Object.keys(o) as (keyof Agg)[]) o[k] += x[k]
  return o
}
export function sumAggs(list: (Agg | null)[]): Agg | null {
  const got = list.filter((x): x is Agg => !!x)
  return got.length ? got.reduce(add, zeroAgg()) : null
}

export function buildMargin(res: MarginResponse): MarginData {
  const n = res.months.length
  const all = { tot: zeroAgg(), m: Array.from({ length: n }, (): Agg | null => null) }
  const items = res.items.map((it) => {
    const out: MarginItem = { code: it.code, name: it.name, spec: it.spec || '', group: it.group, uom: it.uom, tot: zeroAgg(), m: Array.from({ length: n }, () => null), sold: it.cells.length > 0, stock: it.stock ?? null }
    for (const [idx, qty, rev, cost, accRev, noCost, noPrice, soldQty, soldRev, soldCost] of it.cells) {
      if (idx < 0 || idx >= n) continue
      const x = { qty, rev, cost, accRev, noCost, noPrice, soldQty, soldRev, soldCost }
      out.m[idx] = add(out.m[idx] ?? zeroAgg(), x)
      add(out.tot, x)
      all.m[idx] = add(all.m[idx] ?? zeroAgg(), x)
      add(all.tot, x)
    }
    return out
  })
  // 没有销售的排在后面，结存金额大的在前
  items.sort((a, b) => Number(b.sold) - Number(a.sold) || b.tot.rev - b.tot.cost - (a.tot.rev - a.tot.cost) || (a.sold ? 0 : stockAmt(b) - stockAmt(a)) || a.code.localeCompare(b.code))
  return { months: res.months, items, all, empty: res.months.filter((_, i) => !all.m[i]) }
}

/** 期末结存金额 */
const stockAmt = (it: MarginItem) => it.stock?.amt.at(-1) ?? 0
export const stockTotal = (items: MarginItem[]) => round(items.reduce((s, it) => s + stockAmt(it), 0), 2) ?? 0

const round = (v: number, d: number) => (Number.isFinite(v) ? Number(v.toFixed(d)) : null)
const EPS = 1e-6

export function metricValue(o: Agg | null, metric: Metric): number | null {
  if (!o) return null
  switch (metric) {
    case '毛利':
      return round(o.rev - o.cost, 2)
    case '毛利率 %':
      // 退货多于卖出、净收入为负时，比例没有意义
      return o.rev > EPS ? round(((o.rev - o.cost) * 100) / o.rev, 2) : null
    case '收入':
      return round(o.rev, 2)
    case '成本':
      return round(o.cost, 2)
    case '数量':
      return round(o.qty, 6)
    case '单位售价':
      return o.soldQty > EPS ? round(o.soldRev / o.soldQty, 4) : null
    case '单位成本':
      return o.soldQty > EPS ? round(o.soldCost / o.soldQty, 4) : null
    // 来自库存，不在销售汇总里，见 itemSeries
    case '月底加权价':
      return null
  }
}

/** 第 i 个月底的加权价 = 结存金额 ÷ 结存数量；结存为 0 或负数时没有 */
export function avgPrice(it: MarginItem, i: number): number | null {
  const q = it.stock?.qty.at(i)
  return it.stock && q != null && q > EPS ? round((it.stock.amt.at(i) ?? 0) / q, 4) : null
}
/** 一个物料某指标的逐月数值 */
export const itemSeries = (it: MarginItem, m: Metric) => it.m.map((x, i) => (m === '月底加权价' ? avgPrice(it, i) : metricValue(x, m)))
/** 整段时间的数；加权价取期末，没有销售的物料其余指标为空 */
export const itemTotal = (it: MarginItem, m: Metric) => (m === '月底加权价' ? avgPrice(it, -1) : it.sold ? metricValue(it.tot, m) : null)

export interface DocAmount {
  Qty: number
  Rev: number
  Cost: number
}
/** 一张单（或同方向的几张单小计）的指标：退货行的单价、毛利率按退的那批货算；只退钱的没有 */
export function docMetric(r: DocAmount, metric: Metric): number | null {
  const s = Math.abs(r.Qty) < EPS ? 0 : (isUnit(metric) || isPct(metric)) && r.Qty < 0 ? -1 : 1
  if (!s && (isUnit(metric) || isPct(metric))) return null
  const k = s || 1
  return metricValue({ ...zeroAgg(), qty: r.Qty * k, rev: r.Rev * k, cost: r.Cost * k, soldQty: r.Qty * k, soldRev: r.Rev * k, soldCost: r.Cost * k }, metric)
}
/** 单据行按卖出 / 退货 / 仅退款分开小计；全是卖出时为空 */
export function docSplit<T extends DocAmount>(rows: T[]): ({ label: string } & DocAmount)[] {
  const out = ([['卖出', 1], ['退货', -1], ['仅退款', 0]] as const).flatMap(([label, s]) => {
    const list = rows.filter((r) => (Math.abs(r.Qty) < EPS ? 0 : Math.sign(r.Qty)) === s)
    return list.length ? [{ label, ...docSum(list) }] : []
  })
  return out.some((x) => x.label !== '卖出') ? out : []
}
export const docSum = (rows: DocAmount[]): DocAmount => rows.reduce<DocAmount>((a, r) => ({ Qty: a.Qty + r.Qty, Rev: a.Rev + r.Rev, Cost: a.Cost + r.Cost }), { Qty: 0, Rev: 0, Cost: 0 })

export const isPct = (m: string) => m.includes('%')
export const isUnit = (m: string) => m.startsWith('单位') || m === '月底加权价'

export function formatMetric(v: number | null | undefined, metric: string): string {
  if (v == null) return '—'
  if (isPct(metric)) return `${v.toFixed(2)}%`
  const [min, max] = isUnit(metric) ? [4, 4] : metric === '数量' ? [0, 2] : [2, 2]
  return v.toLocaleString('zh-CN', { minimumFractionDigits: min, maximumFractionDigits: max })
}

/** 末月较首月：取有数的第一个月和最后一个月；只有一个月有数时没有 */
export function changeOf(vals: (number | null)[]): number | null {
  const got = vals.filter((v): v is number => v != null)
  return got.length > 1 ? round(got[got.length - 1] - got[0], 4) : null
}

export function warnText(t: Agg): string {
  return [t.noCost && `缺成本 ${t.noCost} 行`, t.noPrice && `售价为 0 有 ${t.noPrice} 行`].filter(Boolean).join('；')
}

/** 主表「提示」列 */
export function itemWarn(it: MarginItem): string {
  const q = it.stock?.qty.at(-1) ?? 0
  return [!it.sold && '没有销售', warnText(it.tot), q > EPS && Math.abs(stockAmt(it)) < 0.01 && '有结存但没有成本', q < -EPS && '结存为负'].filter(Boolean).join('；')
}

/** 单元格背景条的刻度上限：同一组单价共用，长短才能互相比 */
export const barMax = (vals: (number | null | undefined)[]) => Math.max(0, ...vals.map((v) => v ?? 0))
/** 背景条长度（占单元格宽度的 %），从 0 起算；没有数、0 和负数不画 */
export const barWidth = (v: number | null | undefined, max: number) => (v != null && v > 0 && max > 0 ? Math.min(100, Number(((v / max) * 100).toFixed(1))) : 0)

// ─── 库存审计 ─────────────────────────────────────────────────────────────────

/** 与 server/src/stock-audit.js 的输出一致 */
interface AuditBalance {
  CumQty: number
  CumAmount: number
  /** 结存为 0 或负数时没有 */
  CumPrice: number | null
}
export interface AuditRow extends AuditBalance {
  DocDate: string
  CreateDate: string
  DocType: string
  DocNum: string
  Warehouse: string
  Party: string
  /** 交易数量：入库为正、出库为负；只动金额的为空 */
  Qty: number | null
  UnitCost: number | null
  Amount: number | null
  /** 期初 / 期末结存行 */
  edge?: boolean
}
export interface AuditResult {
  open: AuditBalance
  rows: AuditRow[]
  inQty: number
  outQty: number
  amount: number
  close: AuditBalance
}

/** 首尾加上期初、期末结存；没有流水也没有结存时为空 */
export function auditTable(d: AuditResult): AuditRow[] {
  if (!d.rows.length && !d.open.CumQty && !d.open.CumAmount) return []
  const edge = (DocType: string, b: AuditBalance): AuditRow => ({ DocDate: '', CreateDate: '', DocType, DocNum: '', Warehouse: '', Party: '', Qty: null, UnitCost: null, Amount: null, ...b, edge: true })
  return [edge('期初结存', d.open), ...d.rows, edge('期末结存', d.close)]
}

/** 单位成本、结存单价共用的背景条刻度；结存接近 0 时结存单价会大得离谱，最多按单位成本的 2 倍算，免得其他条都看不见 */
export function auditBarMax(rows: AuditRow[]): number {
  const unit = barMax(rows.map((r) => r.UnitCost))
  const cum = barMax(rows.map((r) => r.CumPrice))
  return unit > 0 ? Math.max(unit, Math.min(cum, unit * 2)) : cum
}

/** 月份列表 → 首月 1 日到末月最后一天 */
export function monthRange(months: string[]): { from: string; to: string } {
  const last = months[months.length - 1]
  const [y, m] = last.split('-').map(Number)
  return { from: `${months[0]}-01`, to: `${last}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}` }
}

// ─── 对比图勾选 ───────────────────────────────────────────────────────────────

/** 物料编码 → 颜色 / 形状序号；去掉别的物料时不换色 */
export type Picks = [string, number][]

/** 沿用上次勾选里这次还在的；一个都没有时取毛利绝对值最大的 5 个（都没有销售时取结存金额最大的） */
export function defaultPicks(d: MarginData, old: Picks): Picks {
  const codes = new Set(d.items.map((x) => x.code))
  const seen = new Set<number>()
  const keep = old.filter(([c, s]) => codes.has(c) && s >= 0 && s < MAX_PICK && !seen.has(s) && seen.add(s))
  if (keep.length) return keep
  const anySold = d.items.some((x) => x.sold && x.code !== NO_ITEM)
  const abs = (x: MarginItem) => Math.abs(x.tot.rev - x.tot.cost)
  return d.items
    .filter((x) => x.code !== NO_ITEM && (x.sold || !anySold))
    .sort((a, b) => abs(b) - abs(a) || stockAmt(b) - stockAmt(a))
    .slice(0, 5)
    .map((x, i) => [x.code, i])
}

/** 加入 / 去掉；已满返回 null */
export function togglePick(picks: Picks, code: string): Picks | null {
  if (picks.some(([c]) => c === code)) return picks.filter(([c]) => c !== code)
  const used = new Set(picks.map(([, s]) => s))
  for (let i = 0; i < MAX_PICK; i++) if (!used.has(i)) return [...picks, [code, i]]
  return null
}

// ─── 图 ───────────────────────────────────────────────────────────────────────

/** 整齐的刻度（约 4 格） */
export function niceTicks(lo: number, hi: number): number[] {
  if (lo === hi) {
    lo -= Math.abs(lo) * 0.1 || 1
    hi += Math.abs(hi) * 0.1 || 1
  }
  const raw = (hi - lo) / 4
  const p = 10 ** Math.floor(Math.log10(raw))
  const f = raw / p
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p
  const out: number[] = []
  const end = Math.ceil(hi / step - 1e-9)
  for (let k = Math.floor(lo / step + 1e-9); k <= end; k++) out.push(Number((k * step).toFixed(6)))
  return out
}

export function axisText(v: number, metric: string): string {
  if (isPct(metric)) return `${v}%`
  const a = Math.abs(v)
  return a >= 1e8 ? `${Number((v / 1e8).toFixed(2))}亿` : a >= 1e4 ? `${Number((v / 1e4).toFixed(2))}万` : String(v)
}

export interface LineSeries {
  name: string
  /** 线尾显示的短名 */
  label: string
  slot: number
  vals: (number | null)[]
}

const SYMBOLS = ['circle', 'rect', 'triangle', 'diamond', 'path://M0,0L10,0L5,9Z', 'path://M5,0L9.4,2.5L9.4,7.5L5,10L0.6,7.5L0.6,2.5Z']
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const TOP = 12
const BOTTOM = 26

/** 折线图 option（一根 y 轴）：金额 / 数量从 0 起，单价和百分比按数据范围；不超过 4 条线时线尾标名称 */
export function lineOption(o: { months: string[]; metric: string; series: LineSeries[]; height: number; endLabels: boolean }): Record<string, unknown> | null {
  const xs = o.series.flatMap((s) => s.vals.filter((v): v is number => v != null))
  if (xs.length === 0) return null
  const fromZero = !isPct(o.metric) && !isUnit(o.metric)
  const ticks = niceTicks(Math.min(...xs, ...(fromZero ? [0] : [])), Math.max(...xs, ...(fromZero ? [0] : [])))
  const y0 = ticks[0]
  const y1 = ticks[ticks.length - 1]
  const showEnd = o.endLabels && o.series.length <= 4
  // 线尾名称挤在一起时往下错开
  const plotH = o.height - TOP - BOTTOM
  const ends = o.series
    .map((s, i) => {
      const last = [...s.vals].reverse().find((v) => v != null)
      const y = last == null ? 0 : ((y1 - last) / (y1 - y0)) * plotH
      return { i, y, at: y }
    })
    .sort((a, b) => a.y - b.y)
  ends.forEach((e, k) => {
    if (k && e.at - ends[k - 1].at < 14) e.at = ends[k - 1].at + 14
  })
  const shift = new Map(ends.map((e) => [e.i, e.at - e.y]))
  return {
    grid: { left: 58, right: showEnd ? 26 + 12 * Math.max(...o.series.map((s) => short(s.label, 7).length)) : 32, top: TOP, bottom: BOTTOM },
    animation: false,
    legend: { show: false },
    tooltip: { trigger: 'axis', confine: true, order: 'valueDesc', valueFormatter: (v: unknown) => formatMetric(typeof v === 'number' ? v : null, o.metric) },
    xAxis: { type: 'category', data: o.months, boundaryGap: false, axisTick: { show: false }, axisLabel: { hideOverlap: true, formatter: (m: string) => (o.months.length > 12 ? m.slice(2) : m) } },
    yAxis: { type: 'value', min: y0, max: y1, interval: ticks[1] - ticks[0], axisLabel: { formatter: (v: number) => axisText(Number(v.toFixed(6)), o.metric) } },
    series: o.series.map((s, i) => ({
      type: 'line',
      name: s.name,
      data: s.vals,
      colorToken: SLOT_TOKENS[s.slot],
      symbol: SYMBOLS[s.slot],
      symbolSize: 8,
      showSymbol: true,
      showAllSymbol: true,
      lineStyle: { width: 2 },
      ...(showEnd ? { endLabel: { show: true, formatter: short(s.label, 7), distance: 8, offset: [0, shift.get(i) ?? 0] } } : {}),
    })),
  }
}

/** 行内迷你走势：每行自己的刻度；幅度至少取数值的 20%，百分比指标至少 10 个百分点，小波动画出来是平缓的线 */
export const sparkOf = (vals: (number | null)[], metric: string, w: number, h: number) => sparkSegments(vals, w, h, 4, isPct(metric) ? 10 : undefined)
