/**
 * BI 卡片 → ECharts option（纯函数，便于测试）。
 *
 * option 只在这里由代码生成，不接受配置里的函数字符串（ChartRenderer 的 reviveFunctions 会执行
 * "function(...)" 字符串，看板配置不能走那条路）。
 *
 * 颜色不在这里设置：渲染时由 utils/chartTheme.ts 按当前主题统一套用。
 *
 * 同时返回 rowAt(dataIndex, seriesName)：把 ECharts 点击事件映射回结果集里的那一行，
 * 供下钻（bind 取列值）和「问 AI」（组装上下文）使用。
 */
import { formatValue, sumModesFor, toNumber, valueFormat, type BiEncoding } from './bi'

export type BiRow = Record<string, unknown>
export type BiChartType = 'bar' | 'line' | 'pie' | 'waterfall' | 'sankey'

export interface ChartModel {
  option: Record<string, unknown>
  /** 点击事件 → 对应的结果行；找不到返回 null。dataType：桑基图点中的是节点还是连线 */
  rowAt: (dataIndex: number, seriesName?: string, dataType?: 'node' | 'edge') => BiRow | null
  /** 实际参与绘图的行数（topN 截断后） */
  plotted: number
  /** 点在图形之间的空白处：坐标轴上的值 [x, y] → dataIndex（不写 = 按类目序号）；找不到返回 null */
  pickIndex?: (value: number[]) => number | null
  /** 结果行 → 图上的位置（明细面板打开时高亮来源项）；不支持的图（瀑布图）不提供 */
  indexOf?: (row: BiRow) => ChartPoint | null
  /** 合计（encoding.sumMode 为 legend / header 时）：每个系列或数值列一项，按全部行合计 */
  totals: ChartTotal[]
  /** 数据画不出来时的说明（如桑基图有循环流向）；有值时不渲染图表，显示这段文字 */
  problem?: string
}

export interface ChartTotal {
  /** 系列名（多系列）或数值列显示名 */
  name: string
  value: number
  /** 按该列格式化后的文字（含单位） */
  text: string
}

export interface ChartPoint {
  dataIndex: number
  /** 长表透视（多系列）时是哪个系列；不写 = 该类目的所有系列 */
  seriesName?: string
}

/** 数值列：values 优先，其次 value */
export function valueColumns(enc: BiEncoding): string[] {
  if (enc.values && enc.values.length > 0) return enc.values
  return enc.value ? [enc.value] : []
}

/** 列的显示名：encoding.columns 里配置的 label，否则列名本身 */
export function columnLabel(enc: BiEncoding, col: string): string {
  return enc.columns?.find((c) => c.column === col)?.label || col
}

const str = (v: unknown) => (v == null ? '' : String(v))

/** 数值列的格式：列上单独配置的格式与整张图不同时用列的（右轴增长率等），否则用整张图的 format / unit / scale */
function columnFormat(enc: BiEncoding, col: string): Pick<BiEncoding, 'format' | 'unit' | 'scale'> {
  const f = valueFormat(enc.columns?.find((c) => c.column === col)?.format)
  return f && f !== enc.format ? { format: f } : enc
}

/**
 * topN 截断：一般取前 N 行；长表多系列（series，饼图除外）取前 N 个类目，每个类目的各系列都保留
 * （按行截会把后面的系列整条截掉，或只剩几个类目）。
 */
export function topRows(type: BiChartType, enc: BiEncoding, rows: BiRow[]): BiRow[] {
  if (!enc.topN) return rows
  if (!enc.series || type === 'pie') return rows.slice(0, enc.topN)
  const keep = new Set<string>()
  for (const r of rows) {
    if (keep.size >= enc.topN) break
    keep.add(str(r[enc.dimension || '']))
  }
  return rows.filter((r) => keep.has(str(r[enc.dimension || ''])))
}

/** 默认参与合计的列：左轴（不含右轴折线）上不是百分比的数值列；长表多系列只有第一个数值列 */
export function defaultSumColumns(type: BiChartType, enc: BiEncoding): string[] {
  const cols = valueColumns(enc)
  const candidates = enc.series || type === 'pie' ? cols.slice(0, 1) : cols.filter((c) => !rightAxisColumns(type, enc).includes(c))
  return candidates.filter((c) => columnFormat(enc, c).format !== 'percent')
}

/**
 * 图表合计：按全部行（topN 截断前）合计。
 * - 长表多系列（series）：每个系列一项，合计第一个数值列，顺序与图上的系列一致（只列图上画出来的系列）
 * - 其余：sumColumns（不写 = defaultSumColumns）里每列一项
 */
export function chartTotals(type: BiChartType, enc: BiEncoding, allRows: BiRow[]): ChartTotal[] {
  if (!enc.sumMode || !sumModesFor(type).includes(enc.sumMode)) return []
  const cols = valueColumns(enc)
  const wanted = (enc.sumColumns?.length ? enc.sumColumns : defaultSumColumns(type, enc)).filter((c) => cols.includes(c))
  const sum = (rs: BiRow[], col: string) => rs.reduce((a, r) => a + (toNumber(r[col]) ?? 0), 0)
  if (enc.series && type !== 'pie') {
    const col = cols[0]
    if (!col || !wanted.includes(col)) return []
    const plotted = new Set(topRows(type, enc, allRows).map((r) => str(r[enc.series!])))
    const groups = new Map<string, BiRow[]>()
    for (const r of allRows) {
      const k = str(r[enc.series])
      if (!plotted.has(k)) continue
      if (!groups.has(k)) groups.set(k, [])
      groups.get(k)!.push(r)
    }
    return [...groups].map(([name, rs]) => {
      const value = sum(rs, col)
      return { name, value, text: formatValue(value, enc) }
    })
  }
  return wanted.map((col) => {
    const value = sum(allRows, col)
    return { name: columnLabel(enc, col), value, text: formatValue(value, columnFormat(enc, col)) }
  })
}

/** 「自动」时标数值的上限：竖柱 ≤12 根、横向条形 ≤20 根（再多会挤） */
export const AUTO_LABEL_MAX_BARS = 12
export const AUTO_LABEL_MAX_HBARS = 20

/**
 * 柱/线上的数值标签：
 * - show：全部标；hide：不标
 * - auto：单系列柱形图且柱子不多时标；多系列、柱子很多不标；折线只标最后一个点（最新值）
 */
export function labelPlan(type: 'bar' | 'line', enc: BiEncoding, seriesCount: number, categoryCount: number): 'all' | 'last' | 'none' {
  const mode = enc.labels || 'auto'
  if (mode === 'show') return 'all'
  if (mode === 'hide') return 'none'
  if (seriesCount !== 1) return 'none'
  if (type === 'line') return categoryCount > 0 ? 'last' : 'none'
  const max = enc.horizontal ? AUTO_LABEL_MAX_HBARS : AUTO_LABEL_MAX_BARS
  return categoryCount > 0 && categoryCount <= max ? 'all' : 'none'
}

/** 坐标轴用紧凑格式（不带单位，单位放在轴名上；金额不显示小数位） */
function axisFormatter(enc: Pick<BiEncoding, 'format' | 'scale'>) {
  const format = enc.format === 'money' ? 'number' : enc.format
  return (v: number) => formatValue(v, { format, scale: enc.scale }, { withUnit: false })
}

/**
 * 实际生效的右轴列：只在柱 / 线、未按系列拆分、非横向时生效，且至少留一列在左轴
 * （与后端 bi-charts.js 的 rightAxisProblem 一致；配置不合法时退回单轴）。
 */
export function rightAxisColumns(type: BiChartType, enc: BiEncoding): string[] {
  if (type === 'pie' || enc.series || enc.horizontal || !enc.rightAxis?.length) return []
  const cols = valueColumns(enc)
  const right = enc.rightAxis.filter((c) => cols.includes(c))
  return right.length < cols.length ? right : []
}

/** 向上取「好看」的步长：1 / 2 / 2.5 / 5 × 10^n */
function niceStep(x: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(x)))
  const m = [1, 2, 2.5, 5, 10].find((s) => s * p >= x * (1 - 1e-9)) ?? 10
  return Number((m * p).toPrecision(12))
}

export interface AxisRange {
  min: number
  max: number
  interval: number
}

/**
 * 双轴共用同样的格数，且 0 落在同一条格线上（左轴金额、右轴增长率有负数时，0% 与柱子底边对齐，
 * 负增长的点不会画在柱子底边上方）。逐个试总格数（4~6）和「0 以下几格」，取两根轴留白之和最小的方案。
 * 任一轴没有数值时返回 null（交给 ECharts 自动定刻度）。
 */
export function alignedAxisRanges(left: (number | null)[], right: (number | null)[]): [AxisRange, AxisRange] | null {
  const bounds = (vals: (number | null)[]) => {
    const nums = vals.filter((v): v is number => v != null && Number.isFinite(v))
    if (nums.length === 0) return null
    const lo = Math.min(0, ...nums)
    const hi = Math.max(0, ...nums)
    return lo === hi ? { lo: 0, hi: 1 } : { lo, hi }
  }
  const axes = [bounds(left), bounds(right)]
  if (!axes[0] || !axes[1]) return null
  const b = axes as { lo: number; hi: number }[]

  let best: { score: number; ranges: [AxisRange, AxisRange] } | null = null
  // 先试 5 格，留白相同时保留 5 格
  for (const splits of [5, 6, 4]) {
    for (let k = 0; k <= splits; k++) {
      if (b.some((a) => (a.lo < 0 && k === 0) || (a.hi > 0 && k === splits))) continue
      const ranges = b.map(({ lo, hi }) => {
        const step = niceStep(Math.max(hi > 0 ? hi / (splits - k) : 0, lo < 0 ? -lo / k : 0))
        return { min: k === 0 ? 0 : -Number((k * step).toPrecision(12)), max: Number(((splits - k) * step).toPrecision(12)), interval: step }
      }) as [AxisRange, AxisRange]
      const score = ranges.reduce((s, r, i) => s + 1 - (b[i].hi - b[i].lo) / (r.max - r.min), 0)
      if (!best || score < best.score - 1e-9) best = { score, ranges }
    }
  }
  return best?.ranges ?? null
}

interface TooltipParam {
  axisValueLabel?: string
  marker?: string
  seriesName?: string
  seriesIndex: number
  dataIndex: number
  value: unknown
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function percentTooltip(
  ps: TooltipParam[],
  rawData: (number | null)[][],
  isRight: (i: number) => boolean,
  enc: BiEncoding,
  rightFormat: BiEncoding['format'],
): string {
  const head = ps[0]?.axisValueLabel ?? ''
  const lines = ps.map((p) => {
    const raw = rawData[p.seriesIndex]?.[p.dataIndex]
    const text = isRight(p.seriesIndex)
      ? formatValue(raw, { format: rightFormat })
      : raw == null
        ? '—'
        : `${formatValue(toNumber(p.value), { format: 'percent' })}（${formatValue(raw, enc)}）`
    return `${p.marker ?? ''}${escapeHtml(p.seriesName ?? '')}&nbsp;&nbsp;<b>${escapeHtml(text)}</b>`
  })
  return [escapeHtml(head), ...lines].join('<br/>')
}

const pieShare = (percent: number | undefined) => `${percent == null ? 0 : percent}%`

/** 饼图扇区标签：auto（默认）比例、value 金额、both 金额 + 比例、hide 不显示 */
export function pieLabel(enc: BiEncoding): Record<string, unknown> {
  const mode = enc.labels || 'auto'
  if (mode === 'hide') return { show: false }
  const value = (v: unknown) => formatValue(v, enc)
  const formatter = (p: { name?: string; value?: unknown; percent?: number }) => {
    const name = p.name ?? ''
    if (mode === 'value') return `${name}\n${value(p.value)}`
    if (mode === 'both') return `${name}\n${value(p.value)} · ${pieShare(p.percent)}`
    return `${name}\n${pieShare(p.percent)}`
  }
  return { formatter, fontSize: 11 }
}

export function buildChartModel(
  type: BiChartType,
  enc: BiEncoding,
  allRows: BiRow[],
  opts: { clickable?: boolean } = {},
): ChartModel {
  if (type === 'waterfall') return buildWaterfallModel(enc, allRows, opts)
  if (type === 'sankey') return buildSankeyModel(enc, allRows, opts)
  const cursor = opts.clickable ? 'pointer' : 'default'
  const rows = topRows(type, enc, allRows)
  const dim = enc.dimension || ''
  const cols = valueColumns(enc)
  const tooltipValue = (v: unknown) => formatValue(v, enc)

  const totals = chartTotals(type, enc, allRows)

  if (type === 'pie') {
    const col = cols[0] || ''
    const total = totals[0]
    return {
      plotted: rows.length,
      totals,
      rowAt: (i) => rows[i] ?? null,
      indexOf: (row) => indexIn(rows, row),
      option: {
        tooltip: {
          trigger: 'item',
          formatter: (p: TooltipParam & { name?: string; percent?: number }) =>
            `${p.marker ?? ''}${escapeHtml(p.name ?? '')}&nbsp;&nbsp;<b>${escapeHtml(tooltipValue(p.value))}</b>（${pieShare(p.percent)}）`,
        },
        legend: { type: 'scroll', bottom: 0, textStyle: { fontSize: 11 } },
        // 合计画在环中间（与 center 的 45% 对齐）
        ...(total
          ? {
              title: {
                text: total.text,
                subtext: '合计',
                left: 'center',
                top: '45%',
                textVerticalAlign: 'middle',
                itemGap: 2,
                textStyle: { fontSize: 14, fontWeight: 600 },
                subtextStyle: { fontSize: 11 },
              },
            }
          : {}),
        series: [
          {
            type: 'pie',
            radius: ['42%', '70%'],
            center: ['50%', '45%'],
            avoidLabelOverlap: true,
            cursor,
            label: pieLabel(enc),
            data: rows.map((r) => ({ name: str(r[dim]), value: toNumber(r[col]) })),
          },
        ],
      },
    }
  }

  const horizontal = type === 'bar' && !!enc.horizontal
  let categories: string[]
  let series: Record<string, unknown>[]
  let rowAt: ChartModel['rowAt']
  let indexOf: ChartModel['indexOf']

  if (enc.series) {
    // 长表透视：dimension × series → value（只取第一个数值列）
    const sCol = enc.series
    const col = cols[0] || ''
    categories = []
    const seriesNames: string[] = []
    const cell = new Map<string, BiRow>()
    for (const r of rows) {
      const c = str(r[dim])
      const s = str(r[sCol])
      if (!categories.includes(c)) categories.push(c)
      if (!seriesNames.includes(s)) seriesNames.push(s)
      cell.set(`${c}\u0000${s}`, r)
    }
    series = seriesNames.map((s) => ({
      name: s,
      type,
      data: categories.map((c) => toNumber(cell.get(`${c}\u0000${s}`)?.[col])),
    }))
    rowAt = (i, s) => (categories[i] != null && s != null ? cell.get(`${categories[i]}\u0000${s}`) ?? null : null)
    indexOf = (row) => {
      const hit = indexIn(rows, row)
      if (hit == null) return null
      const r = rows[hit.dataIndex]
      return { dataIndex: categories.indexOf(str(r[dim])), seriesName: str(r[sCol]) }
    }
  } else {
    categories = rows.map((r) => str(r[dim]))
    series = cols.map((col) => ({
      name: columnLabel(enc, col),
      type,
      data: rows.map((r) => toNumber(r[col])),
    }))
    rowAt = (i) => rows[i] ?? null
    indexOf = (row) => indexIn(rows, row)
  }

  // 右轴：增长率等画成折线，有自己的格式（列语义里的 format，通常是百分比）
  const right = enc.series ? [] : rightAxisColumns(type, enc)
  const rightFormat = valueFormat(enc.columns?.find((c) => c.column === right[0])?.format)
  const isRight = (i: number) => right.includes(cols[i])
  const leftCount = series.length - right.length

  // 堆叠（仅柱状图）：左轴的柱子叠成一根；百分比堆叠把每个类目换算成占比（0~1），原值留给 tooltip
  const stack = type === 'bar' && leftCount > 1 ? enc.stack : undefined
  const percent = stack === 'percent'
  const rawData = series.map((s) => s.data as (number | null)[])
  if (stack) {
    series.forEach((s, i) => {
      if (!isRight(i)) s.stack = 'total'
    })
  }
  if (percent) {
    const totals = categories.map((_, j) => series.reduce((sum, _s, i) => (isRight(i) ? sum : sum + Math.abs(rawData[i][j] ?? 0)), 0))
    series.forEach((s, i) => {
      if (!isRight(i)) s.data = rawData[i].map((v, j) => (v == null || !totals[j] ? v : v / totals[j]))
    })
  }
  const leftFormatter = percent ? axisFormatter({ format: 'percent' }) : axisFormatter(enc)

  const plan = labelPlan(type, enc, leftCount, categories.length)
  // 右轴折线：自动时只标最新值（如本月增长率）
  const rightPlan = enc.labels === 'show' ? 'all' : enc.labels === 'hide' || categories.length === 0 ? 'none' : 'last'
  // 标签与坐标轴同样用紧凑格式（单位在轴名上）
  const makeLabel = (fmt: (v: number) => string) => ({
    show: true,
    position: horizontal ? 'right' : 'top',
    fontSize: 11,
    formatter: (p: { value: unknown }) => {
      const n = toNumber(Array.isArray(p.value) ? p.value[p.value.length - 1] : p.value)
      return n == null ? '' : fmt(n)
    },
  })
  const label = { ...makeLabel(leftFormatter), ...(stack ? { position: 'inside' } : {}) }
  const rightLabel = makeLabel(axisFormatter({ format: rightFormat }))

  series.forEach((s, i) => {
    const onRight = isRight(i)
    const p = onRight ? rightPlan : plan
    const l = onRight ? rightLabel : label
    s.cursor = cursor
    if (onRight) {
      Object.assign(s, {
        type: 'line',
        yAxisIndex: 1,
        // 增长率逐月跳动，平滑曲线会在两点之间画出不存在的起伏，用折线
        smooth: false,
        symbolSize: 6,
        z: 3,
        tooltip: { valueFormatter: (v: unknown) => formatValue(v, { format: rightFormat }) },
      })
    } else {
      if (type === 'line') Object.assign(s, { smooth: true, symbolSize: 6 })
      if (type === 'bar') Object.assign(s, { barMaxWidth: 28 })
    }
    if (p === 'all') s.label = l
    if (p === 'last') {
      // 最后一个有值的点（本月还没数据时末尾是空值）
      const data = s.data as (number | null)[]
      let last = data.length - 1
      while (last >= 0 && data[last] == null) last--
      s.data = data.map((v, j) => (j === last && v != null ? { value: v, label: l } : v))
    }
  })

  const categoryAxis = {
    type: 'category',
    data: categories,
    inverse: horizontal, // 横向条形图：第一名在最上面
    axisLabel: { fontSize: 11, hideOverlap: true },
    axisTick: { alignWithLabel: true },
  }
  const valueAxis = {
    type: 'value',
    name: enc.unit && enc.format !== 'percent' && !percent ? enc.unit : '',
    nameTextStyle: { fontSize: 11 },
    axisLabel: { fontSize: 11, formatter: leftFormatter },
    ...(percent ? { max: 1 } : {}),
    splitLine: { show: true },
  }
  const rightAxis = {
    type: 'value',
    position: 'right',
    axisLabel: { fontSize: 11, formatter: axisFormatter({ format: rightFormat }) },
    splitLine: { show: false },
  }
  if (right.length) {
    // 两轴的 0 对齐：0% 正好在柱子底边那条线上，线上为正增长、线下为负增长
    // 自动标数值时最后一个点已包成 { value, label }
    const plain = (v: unknown) => (v != null && typeof v === 'object' ? (v as { value: number | null }).value : (v as number | null))
    const values = (onRight: boolean) =>
      series.filter((_, i) => isRight(i) === onRight).flatMap((s) => (s.data as unknown[]).map(plain))
    // 堆叠时左轴的范围看叠起来的高度（正数、负数分别累加）
    const stackedLeft = () =>
      categories.flatMap((_, j) => {
        const vals = series.filter((_, i) => !isRight(i)).map((s) => plain((s.data as unknown[])[j]) ?? 0)
        return [vals.filter((v) => v > 0).reduce((a, b) => a + b, 0), vals.filter((v) => v < 0).reduce((a, b) => a + b, 0)]
      })
    const aligned = alignedAxisRanges(stack ? stackedLeft() : values(false), values(true))
    if (aligned) {
      Object.assign(valueAxis, aligned[0])
      Object.assign(rightAxis, aligned[1])
      // 左轴本身没有负数（只是为对齐往下延伸）时，0 以下不标数字，免得出现「-2,000 万」
      if (!values(false).some((v) => v != null && v < 0)) {
        const fmt = leftFormatter
        valueAxis.axisLabel.formatter = (v: number) => (v < 0 ? '' : fmt(v))
      }
    }
  }

  // 合计写在图例上：「今年 1,234 万」；单系列也显示图例
  const legendTotals = enc.sumMode === 'legend' ? new Map(totals.map((t) => [t.name, t.text])) : null
  const showLegend = series.length > 1 || !!legendTotals?.size
  const legend = showLegend
    ? {
        top: 0,
        type: 'scroll',
        textStyle: { fontSize: 11 },
        ...(legendTotals?.size ? { formatter: (name: string) => (legendTotals.has(name) ? `${name}  ${legendTotals.get(name)}` : name) } : {}),
      }
    : undefined

  return {
    plotted: rows.length,
    rowAt,
    indexOf,
    totals,
    option: {
      grid: { left: 8, right: plan !== 'none' && horizontal ? 40 : 16, top: showLegend ? 32 : plan !== 'none' && !horizontal ? 24 : 20, bottom: 8, containLabel: true },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: type === 'bar' ? 'shadow' : 'line' },
        valueFormatter: tooltipValue,
        // 百分比堆叠：占比 + 原值
        ...(percent ? { formatter: (ps: TooltipParam[]) => percentTooltip(ps, rawData, isRight, enc, rightFormat) } : {}),
      },
      legend,
      xAxis: horizontal ? valueAxis : categoryAxis,
      yAxis: horizontal ? categoryAxis : right.length ? [valueAxis, rightAxis] : valueAxis,
      series,
    },
  }
}

// ─── 瀑布图 ──────────────────────────────────────────────────────────────────

export type WaterfallKind = 'up' | 'down' | 'total'

export interface WaterfallStep {
  name: string
  kind: WaterfallKind
  /** 本步的数值：增减项为增减额，合计 / 小计为累计 */
  value: number
  /** 柱子从 start 画到 end；end 即本步之后的累计（fromZero 时增减项从 0 画到本项数值，end 不是累计） */
  start: number
  end: number
  /** 对应的结果行；自动追加的合计柱为 null */
  row: BiRow | null
}

/** 瀑布图「自动」时标数值的上限 */
export const AUTO_LABEL_MAX_STEPS = 16

/**
 * 结果行 → 瀑布图的各步：第一行是起点（从 0 画起）；subtotals 里的行画成小计（从 0 画到当前累计，
 * 该行的数值不用）；其余行按正负接着上一步的累计往上 / 往下画；设了 total 时末尾追加合计柱。
 * fromZero 时增减项也从 0 画到本项数值（负数在 0 的另一侧），小计 / 合计仍取累计。
 * 数值为空的行按 0 计。
 */
export function waterfallSteps(enc: BiEncoding, rows: BiRow[]): WaterfallStep[] {
  const dim = enc.dimension || ''
  const col = valueColumns(enc)[0] || ''
  const subtotals = new Set(enc.subtotals || [])
  const steps: WaterfallStep[] = []
  let running = 0
  rows.forEach((r, i) => {
    const name = str(r[dim])
    if (i > 0 && subtotals.has(name)) {
      steps.push({ name, kind: 'total', value: running, start: 0, end: running, row: r })
      return
    }
    const v = toNumber(r[col]) ?? 0
    if (i === 0) {
      running = v
      steps.push({ name, kind: 'total', value: v, start: 0, end: v, row: r })
      return
    }
    steps.push({ name, kind: v < 0 ? 'down' : 'up', value: v, start: enc.fromZero ? 0 : running, end: enc.fromZero ? v : running + v, row: r })
    running += v
  })
  if (enc.total && steps.length > 0) steps.push({ name: enc.total, kind: 'total', value: running, start: 0, end: running, row: null })
  return steps
}

/**
 * 最后一行像「期末」结果却没设成小计时返回它的项目名（编辑器提示用），否则返回 ''：
 * 该行数值不为 0 且等于它前面各步的累计（如 期初 + 各项发生 = 期末余额）——这样的行按增减项画会翻倍。
 * 分栏、从 0 画起、少于 3 行时不判断。
 */
export function waterfallClosingRow(enc: BiEncoding, rows: BiRow[]): string {
  if (enc.series || enc.fromZero || rows.length < 3) return ''
  const steps = waterfallSteps({ ...enc, total: undefined }, rows)
  const last = steps[steps.length - 1]
  if (last.kind === 'total' || last.value === 0) return ''
  const before = last.start
  return Math.abs(last.value - before) <= Math.max(0.005, Math.abs(before) * 1e-6) ? last.name : ''
}

/** 各类柱子的颜色 token：默认增绿减红；up-bad（成本类）增红减绿；合计用 info（有的主题主色偏红，会和「减少」混淆） */
export function waterfallColors(trend?: BiEncoding['trend']): Record<WaterfallKind, string> {
  return trend === 'up-bad' ? { up: 'danger', down: 'success', total: 'info' } : { up: 'success', down: 'danger', total: 'info' }
}

/** 标在柱子下方的数值：往下走的（减少、负的合计） */
const labelBelow = (s: WaterfallStep) => s.kind === 'down' || (s.kind === 'total' && s.value < 0)

/**
 * 最低处的柱子要在下方标数值时，Y 轴往下多留一截（约 12% 的量程，取整到刻度），免得数字压到 X 轴文字上；
 * 不需要时返回 undefined（交给 ECharts 自动定刻度）。
 */
export function waterfallAxisMin(steps: WaterfallStep[]): number | undefined {
  if (steps.length === 0) return undefined
  const lo = Math.min(0, ...steps.map((s) => Math.min(s.start, s.end)))
  const hi = Math.max(0, ...steps.map((s) => Math.max(s.start, s.end)))
  const range = hi - lo
  if (range <= 0) return undefined
  const crowded = steps.some((s) => labelBelow(s) && Math.min(s.start, s.end) - lo < range * 0.08)
  if (!crowded) return undefined
  const step = niceStep(range / 5)
  return Math.floor((lo - range * 0.12) / step) * step
}

const KIND_LABEL: Record<WaterfallKind, string> = { up: '增加', down: '减少', total: '合计' }

/** 横向瀑布图按分栏列拆开时最多画几栏（年份再多就挤了） */
export const MAX_WATERFALL_PANELS = 6

export interface WaterfallPanel {
  /** 分栏列的值（如年份）；不分栏时为空串 */
  name: string
  steps: WaterfallStep[]
}

/**
 * 横向瀑布图的分栏：设了 series（如年份）时按它的值分组（按首次出现的顺序），每组各算一套台阶；
 * 不分栏时只有一栏。超过 MAX_WATERFALL_PANELS 栏的截掉。
 */
export function waterfallPanels(enc: BiEncoding, rows: BiRow[]): WaterfallPanel[] {
  if (!enc.horizontal || !enc.series) return [{ name: '', steps: waterfallSteps(enc, rows) }]
  const groups = new Map<string, BiRow[]>()
  for (const r of rows) {
    const k = str(r[enc.series])
    const g = groups.get(k)
    if (g) g.push(r)
    else groups.set(k, [r])
  }
  return [...groups].slice(0, MAX_WATERFALL_PANELS).map(([name, rs]) => ({ name, steps: waterfallSteps(enc, rs) }))
}

/** ECharts 自定义系列的绘图接口（只用到的部分） */
interface CustomApi {
  value: (dim: number) => number
  coord: (v: number[]) => number[]
  size: (v: number[]) => number[]
  visual: (key: string) => string
}

/**
 * 瀑布图：每类柱子（增加 / 减少 / 合计）一个自定义系列，另有一个不响应鼠标的系列画相邻柱子之间的虚线。
 * 颜色由 colorToken 标出，渲染时 chartTheme 按当前主题换成实际颜色；数值标签与柱子同色。
 *
 * fromZero：每项都从 0 画起、不画连接虚线，数值标签不加 + 号。
 *
 * 竖向（默认）：项目从左到右。横向（horizontal）：项目从上到下，增减项的数值标在柱子右边 / 左边。
 * 横向且设了分栏列（series，如年份）：每年一栏左右并排，共用一根数值轴——第 p 栏整体平移 p 个栏宽，
 * 各栏比例尺相同，横着看就能比出同一项目各年的长短；数值轴隐藏，栏顶标年份、每栏画一条 0 线。
 *
 * 数据按「栏 × 项目」铺开：第 p 栏第 j 个项目的 dataIndex = p × 项目数 + j（不属于本类的位置留空），
 * 点击事件的 dataIndex 经 rowAt 映射回结果行。
 */
function buildWaterfallModel(enc: BiEncoding, allRows: BiRow[], opts: { clickable?: boolean }): ChartModel {
  const horizontal = !!enc.horizontal
  const panels = waterfallPanels(enc, allRows)
  const multi = horizontal && !!enc.series
  // 各栏项目取并集（按首次出现的顺序）；某年缺的项目留空。
  // 同一栏里重名的项目按第几次出现区分（第 2 个「其他」对上别的栏的第 2 个「其他」），不会只画第一个
  const stepKeys = panels.map((p) => {
    const seen = new Map<string, number>()
    return p.steps.map((s) => {
      const k = seen.get(s.name) ?? 0
      seen.set(s.name, k + 1)
      return `${s.name}\u0000${k}`
    })
  })
  const keys: string[] = []
  for (const ks of stepKeys) for (const k of ks) if (!keys.includes(k)) keys.push(k)
  const categories = keys.map((k) => k.slice(0, k.lastIndexOf('\u0000')))
  const n = keys.length
  const at: (WaterfallStep | null)[] = panels.flatMap((p, pi) => keys.map((k) => p.steps[stepKeys[pi].indexOf(k)] ?? null))
  const all = panels.flatMap((p) => p.steps)

  // 分栏时第 p 栏平移 offset(p)：每栏宽 = 全部栏的数值范围 + 两侧留给数值标签的空白
  const lo = Math.min(0, ...all.map((s) => Math.min(s.start, s.end)))
  const hi = Math.max(0, ...all.map((s) => Math.max(s.start, s.end)))
  const range = hi - lo || 1
  const pad = multi ? range * 0.3 : 0
  const span = range + pad * 2
  const offset = (p: number) => (multi ? p * span + pad - lo : 0)

  const fmt = axisFormatter(enc)
  const showLabels = enc.labels === 'show' || (enc.labels !== 'hide' && n <= AUTO_LABEL_MAX_STEPS)
  const fromZero = !!enc.fromZero
  const signed = (s: WaterfallStep) =>
    s.kind === 'total' || fromZero ? fmt(s.value) : `${s.value > 0 ? '+' : s.value < 0 ? '−' : ''}${fmt(Math.abs(s.value))}`
  const colors = waterfallColors(enc.trend)
  const band = (api: CustomApi) => (horizontal ? api.size([0, 1])[1] : api.size([1, 0])[0])
  const barWidth = (api: CustomApi) => Math.min(horizontal ? 28 : 48, band(api) * 0.6)
  // 数值 + 类目 → 像素坐标（横向时数值在 X 轴）
  const pt = (api: CustomApi, v: number, j: number) => api.coord(horizontal ? [v, j] : [j, v])
  const valueDims = horizontal ? { y: 0, x: [1, 2] } : { x: 0, y: [1, 2] }

  // 数据维度：[类目序号, 柱底, 柱顶, 本步数值, 累计]（柱底 / 柱顶已加上本栏的平移）
  const series: Record<string, unknown>[] = (['total', 'up', 'down'] as const)
    .filter((kind) => all.some((s) => s.kind === kind))
    .map((kind) => ({
      type: 'custom',
      name: KIND_LABEL[kind],
      colorToken: colors[kind],
      cursor: opts.clickable ? 'pointer' : 'default',
      encode: valueDims,
      data: at.map((s, i) => {
        const j = i % Math.max(1, n)
        if (!s || s.kind !== kind) return [j, null, null, null, null]
        const o = offset(Math.floor(i / n))
        return [j, Math.min(s.start, s.end) + o, Math.max(s.start, s.end) + o, s.value, s.end]
      }),
      renderItem: (params: { dataIndex?: number }, api: CustomApi) => {
        const a = api.value(1)
        const b = api.value(2)
        if (!Number.isFinite(a) || !Number.isFinite(b)) return null
        const j = api.value(0)
        const w = barWidth(api)
        const p1 = pt(api, a, j)
        const p2 = pt(api, b, j)
        const color = api.visual('color')
        const rect = horizontal
          ? { x: p1[0], y: p1[1] - w / 2, width: Math.max(1, p2[0] - p1[0]), height: w, r: 2 }
          : { x: p2[0] - w / 2, y: p2[1], width: w, height: Math.max(1, p1[1] - p2[1]), r: 2 }
        const children: Record<string, unknown>[] = [{ type: 'rect', shape: rect, style: { fill: color } }]
        const step = at[params.dataIndex ?? j]
        if (showLabels && step) {
          // 往下走的（减少、负的合计）：竖向标在柱子下方，横向标在左边；其余标在上方 / 右边
          const below = labelBelow(step)
          const style = { text: signed(step), fill: color, fontSize: 11 }
          children.push(
            horizontal
              ? { type: 'text', silent: true, x: below ? p1[0] - 4 : p2[0] + 4, y: p1[1], style: { ...style, align: below ? 'right' : 'left', verticalAlign: 'middle' } }
              : { type: 'text', silent: true, x: p2[0], y: below ? p1[1] + 4 : p2[1] - 4, style: { ...style, align: 'center', verticalAlign: below ? 'top' : 'bottom' } },
          )
        }
        return { type: 'group', children }
      },
    }))

  // 相邻柱子之间的连接虚线：画在上一步的累计处，连到同一栏的下一根柱子。数据：[本柱类目, 累计, 下一柱类目]
  // 每项从 0 画起时柱子不衔接，不画
  const links = fromZero ? [] : panels.flatMap((p, pi) =>
    p.steps.slice(0, -1).map((s, k) => [keys.indexOf(stepKeys[pi][k]), s.end + offset(pi), keys.indexOf(stepKeys[pi][k + 1])]),
  )
  if (links.length > 0) {
    series.push({
      type: 'custom',
      name: '连接线',
      silent: true,
      colorToken: 'line-strong',
      encode: horizontal ? { y: 0, x: 1 } : { x: 0, y: 1 },
      tooltip: { show: false },
      data: links,
      renderItem: (_params: unknown, api: CustomApi) => {
        const v = api.value(1)
        const a = pt(api, v, api.value(0))
        const b = pt(api, v, api.value(2))
        const w = barWidth(api)
        const shape = horizontal ? { x1: a[0], y1: a[1] + w / 2, x2: b[0], y2: b[1] - w / 2 } : { x1: a[0] + w / 2, y1: a[1], x2: b[0] - w / 2, y2: b[1] }
        return { type: 'line', shape, style: { stroke: api.visual('color'), lineDash: [4, 3], lineWidth: 1 } }
      },
    })
  }

  // 分栏：每栏一条 0 线、栏顶标分栏名（年份）。数据：[栏序号, 本栏 0 点]
  if (multi && n > 0) {
    const panelData = panels.map((_, p) => [p, offset(p)])
    series.push({
      type: 'custom',
      name: '零线',
      silent: true,
      colorToken: 'line-strong',
      encode: { x: 1 },
      tooltip: { show: false },
      data: panelData,
      renderItem: (_params: unknown, api: CustomApi) => {
        const top = pt(api, api.value(1), 0)
        const bottom = pt(api, api.value(1), n - 1)
        const h = band(api) / 2
        return { type: 'line', shape: { x1: top[0], y1: top[1] - h, x2: top[0], y2: bottom[1] + h }, style: { stroke: api.visual('color'), lineWidth: 1 } }
      },
    })
    series.push({
      type: 'custom',
      name: '分栏',
      silent: true,
      colorToken: 'fg-2',
      encode: { x: 1 },
      tooltip: { show: false },
      data: panelData,
      renderItem: (_params: unknown, api: CustomApi) => {
        const p = api.value(0)
        const c = pt(api, p * span + span / 2, 0)
        return {
          type: 'text',
          x: c[0],
          y: c[1] - band(api) / 2 - 6,
          style: { text: panels[p]?.name ?? '', fill: api.visual('color'), fontSize: 12, fontWeight: 600, align: 'center', verticalAlign: 'bottom' },
        }
      },
    })
  }

  const axisMin = showLabels && !multi ? waterfallAxisMin(all) : undefined
  const categoryAxis = {
    type: 'category',
    data: categories,
    inverse: horizontal, // 横向：第一项在最上面
    axisLabel: { fontSize: 11, hideOverlap: true },
    axisTick: { alignWithLabel: true },
  }
  const valueAxis = multi
    ? { type: 'value', min: 0, max: panels.length * span, show: false, splitLine: { show: false } }
    : {
        type: 'value',
        name: enc.unit && enc.format !== 'percent' ? enc.unit : '',
        nameTextStyle: { fontSize: 11 },
        axisLabel: { fontSize: 11, formatter: fmt },
        ...(axisMin != null ? { min: axisMin } : {}),
        splitLine: { show: true },
      }

  return {
    plotted: all.length,
    totals: [],
    rowAt: (i) => at[i]?.row ?? null,
    // 点在柱子之间的空白处：按所在的栏和项目算
    pickIndex: (v) => {
      const j = Math.round(v[horizontal ? 1 : 0])
      const p = multi ? Math.floor(v[0] / span) : 0
      return j >= 0 && j < n && p >= 0 && p < panels.length ? p * n + j : null
    },
    option: {
      grid: { left: 8, right: horizontal && !multi && showLabels ? 48 : 16, top: multi ? 28 : showLabels && !horizontal ? 24 : 20, bottom: 8, containLabel: true },
      tooltip: {
        trigger: 'item',
        formatter: (p: { dataIndex: number; marker?: string }) => {
          const s = at[p.dataIndex]
          if (!s) return ''
          const panel = multi ? panels[Math.floor(p.dataIndex / n)]?.name : ''
          const name = panel ? `${panel} · ${s.name}` : s.name
          const lines = [`${p.marker ?? ''}${escapeHtml(name)}&nbsp;&nbsp;<b>${escapeHtml(s.kind === 'total' ? formatValue(s.value, enc) : signed(s) + (enc.unit && enc.format !== 'percent' ? ` ${enc.unit}` : ''))}</b>`]
          if (s.kind !== 'total' && !fromZero) lines.push(`累计&nbsp;&nbsp;${escapeHtml(formatValue(s.end, enc))}`)
          return lines.join('<br/>')
        },
      },
      xAxis: horizontal ? valueAxis : categoryAxis,
      yAxis: horizontal ? categoryAxis : valueAxis,
      series,
    },
  }
}

// ─── 桑基图 ──────────────────────────────────────────────────────────────────

export interface SankeyNode {
  name: string
  /** 流入、流出合计（取绝对值后） */
  inflow: number
  outflow: number
  /** 第几列（0 = 最左） */
  depth: number
}

export interface SankeyLink {
  source: string
  target: string
  value: number
  row: BiRow
}

export interface SankeyGraph {
  /** 按在结果里第一次出现的顺序（同一列里从上到下就是这个顺序） */
  nodes: SankeyNode[]
  links: SankeyLink[]
  /** 有循环流向时的路径，如 ['A', 'B', 'A']；没有为 null */
  cycle: string[] | null
}

/**
 * 结果行 → 桑基图：每行一条「来源 → 去向」的流向，数值取绝对值（成本在利润表里常是负数，方向由来源 → 去向表达）。
 * 来源 / 去向为空、数值为空的行跳过。
 *
 * 分列：有流入的节点排在它所有来源的右边一列（最长路径）；只有流出的起点节点紧挨在它最靠左的去向左边
 * ——这样「服务 → 营收」的服务和「iPhone → 产品 → 营收」的产品在同一列，而不是都挤到最左边。
 */
export function sankeyGraph(enc: BiEncoding, rows: BiRow[]): SankeyGraph {
  const src = enc.dimension || ''
  const tgt = enc.target || ''
  const col = valueColumns(enc)[0] || ''
  const byName = new Map<string, SankeyNode>()
  const node = (name: string) => {
    let n = byName.get(name)
    if (!n) byName.set(name, (n = { name, inflow: 0, outflow: 0, depth: 0 }))
    return n
  }
  const links: SankeyLink[] = []
  for (const r of rows) {
    const a = str(r[src]).trim()
    const b = str(r[tgt]).trim()
    const v = toNumber(r[col])
    if (!a || !b || v == null) continue
    const value = Math.abs(v)
    node(a).outflow += value
    node(b).inflow += value
    links.push({ source: a, target: b, value, row: r })
  }
  const nodes = [...byName.values()]
  const outs = new Map<string, string[]>()
  for (const l of links) outs.set(l.source, [...(outs.get(l.source) ?? []), l.target])

  // 找循环（深度优先，灰 = 在当前路径上）
  const state = new Map<string, 'gray' | 'black'>()
  const path: string[] = []
  const visit = (name: string): string[] | null => {
    state.set(name, 'gray')
    path.push(name)
    for (const next of outs.get(name) ?? []) {
      if (state.get(next) === 'gray') return [...path.slice(path.indexOf(next)), next]
      if (!state.has(next)) {
        const c = visit(next)
        if (c) return c
      }
    }
    path.pop()
    state.set(name, 'black')
    return null
  }
  let cycle: string[] | null = null
  for (const n of nodes) if (!state.has(n.name) && (cycle = visit(n.name))) break
  if (cycle) return { nodes, links, cycle }

  // 最长路径分列（拓扑序），再把起点节点往右挪到去向的左边一列
  const indeg = new Map(nodes.map((n) => [n.name, 0]))
  for (const l of links) indeg.set(l.target, indeg.get(l.target)! + 1)
  const queue = nodes.filter((n) => indeg.get(n.name) === 0)
  for (let i = 0; i < queue.length; i++) {
    const n = queue[i]
    for (const t of outs.get(n.name) ?? []) {
      const m = byName.get(t)!
      m.depth = Math.max(m.depth, n.depth + 1)
      indeg.set(t, indeg.get(t)! - 1)
      if (indeg.get(t) === 0) queue.push(m)
    }
  }
  const hasIn = new Set(links.map((l) => l.target))
  for (const n of nodes) {
    if (hasIn.has(n.name) || !outs.has(n.name)) continue
    n.depth = Math.max(0, Math.min(...outs.get(n.name)!.map((t) => byName.get(t)!.depth)) - 1)
  }
  return { nodes, links, cycle: null }
}

/** 节点流入 ≠ 流出时允许的误差（四舍五入） */
const sankeyTolerance = (a: number, b: number) => Math.max(0.005, Math.max(a, b) * 1e-6)

/**
 * 桑基图数据的问题（编辑器提示用）：循环流向；中间节点（既有流入又有流出）流入 ≠ 流出（利润表拆分漏项 / 口径不一致）。
 * 最多返回 limit 条。
 */
export function sankeyProblems(enc: BiEncoding, rows: BiRow[], limit = 3): string[] {
  const g = sankeyGraph(enc, rows)
  if (g.cycle) return [`有循环流向：${g.cycle.join(' → ')}，桑基图画不出来`]
  const fmt = (v: number) => formatValue(v, enc)
  return g.nodes
    .filter((n) => n.inflow > 0 && n.outflow > 0 && Math.abs(n.inflow - n.outflow) > sankeyTolerance(n.inflow, n.outflow))
    .slice(0, limit)
    .map((n) => `「${n.name}」流入 ${fmt(n.inflow)}，流出 ${fmt(n.outflow)}，相差 ${fmt(Math.abs(n.inflow - n.outflow))}`)
}

export interface SankeyCenterLayout {
  /** 各节点（同 g.nodes 顺序）顶边的位置，占绘图区高度的比例（0 = 顶，1 = 底），给 ECharts 的 localY */
  y: number[]
  /** 每单位流量占绘图区高度的比例 */
  k: number
  /** 节点间距（占高度的比例） */
  gap: number
}

/**
 * 桑基图「居中展开」的纵向排布（不依赖画布像素，全部按占高度的比例算）：
 * 每列先居中，再左右来回几轮把节点拉向与它相连的连线端点（按流量加权），同一列始终保持查询结果里的顺序、互不重叠。
 * 效果是「营收」居中，「毛利 / 营业成本」在它两侧分开，后面各级跟着自己的上一级走，而不是都挤在顶部。
 *
 * 连线在节点上的落点顺序与 ECharts 一致：按另一端节点「从顶部依次排下」时的位置排序（buildSankeyModel 里 nodeGap = 0，
 * ECharts 内部就是这样堆的），这样连线画出来和这里算的落点对得上。
 */
export function sankeyCenterLayout(g: SankeyGraph): SankeyCenterLayout | null {
  const value = g.nodes.map((n) => Math.max(n.inflow, n.outflow))
  const index = new Map(g.nodes.map((n, i) => [n.name, i]))
  const cols: number[][] = []
  g.nodes.forEach((n, i) => (cols[n.depth] ??= []).push(i))
  const columns = cols.filter((c) => c?.length)
  const sums = columns.map((c) => c.reduce((a, i) => a + value[i], 0))
  const maxSum = Math.max(0, ...sums)
  if (!(maxSum > 0)) return null
  const maxN = Math.max(...columns.map((c) => c.length))
  const gap = maxN > 1 ? Math.min(0.04, 0.3 / (maxN - 1)) : 0
  // 最满的一列也放得下；且最多占 80% 高度，留出上下展开的空间
  let k = 0.8 / maxSum
  columns.forEach((c, ci) => {
    if (sums[ci] > 0) k = Math.min(k, (1 - (c.length - 1) * gap) / sums[ci])
  })
  const h = value.map((v) => v * k)

  // ECharts 内部「从顶部堆」的位置 → 每条连线在两端节点上的落点偏移
  const stacked: number[] = []
  for (const c of columns) c.reduce((y, i) => ((stacked[i] = y), y + h[i]), 0)
  const links = g.links.map((l) => ({ s: index.get(l.source)!, t: index.get(l.target)!, h: l.value * k, sy: 0, ty: 0 }))
  const outs = g.nodes.map(() => [] as typeof links)
  const ins = g.nodes.map(() => [] as typeof links)
  for (const l of links) {
    outs[l.s].push(l)
    ins[l.t].push(l)
  }
  for (let i = 0; i < g.nodes.length; i++) {
    outs[i].sort((a, b) => stacked[a.t] - stacked[b.t]).reduce((y, l) => ((l.sy = y), y + l.h), 0)
    ins[i].sort((a, b) => stacked[a.s] - stacked[b.s]).reduce((y, l) => ((l.ty = y), y + l.h), 0)
  }

  // 每列居中
  const y: number[] = []
  for (const c of columns) {
    const total = c.reduce((a, i) => a + h[i], 0) + (c.length - 1) * gap
    c.reduce((top, i) => ((y[i] = top), top + h[i] + gap), (1 - total) / 2)
  }
  // 同一列按顺序排开、不出界
  const resolve = (c: number[]) => {
    let top = 0
    for (const i of c) {
      if (y[i] < top) y[i] = top
      top = y[i] + h[i] + gap
    }
    let bottom = 1
    for (let j = c.length - 1; j >= 0; j--) {
      const i = c[j]
      if (y[i] + h[i] > bottom) y[i] = bottom - h[i]
      bottom = y[i] - gap
    }
  }
  // 拉向连线另一端的落点（按流量加权）
  const pull = (i: number, ls: typeof links, other: (l: (typeof links)[number]) => number, alpha: number) => {
    let w = 0
    let sum = 0
    for (const l of ls) {
      const v = l.h || 1e-9
      w += v
      sum += v * other(l)
    }
    if (w > 0) y[i] += (sum / w - y[i]) * alpha
  }
  for (let it = 0; it < 32; it++) {
    const alpha = Math.pow(0.99, it)
    for (const c of columns.slice(1)) {
      for (const i of c) if (ins[i].length) pull(i, ins[i], (l) => y[l.s] + l.sy - l.ty, alpha)
      resolve(c)
    }
    for (const c of columns.slice(0, -1).reverse()) {
      for (const i of c) if (outs[i].length) pull(i, outs[i], (l) => y[l.t] + l.ty - l.sy, alpha)
      resolve(c)
    }
  }
  return { y, k, gap }
}

/** 估算标签文字宽度（px）：中文按一个字号宽，其余按 0.6 个 */
function textWidth(s: string, fontSize: number): number {
  let w = 0
  for (const ch of s) w += ch.charCodeAt(0) < 0x100 ? fontSize * 0.6 : fontSize
  return w
}

/**
 * 桑基图：节点按查询结果里第一次出现的顺序从上到下排（不自动重排，SQL 的行顺序决定「毛利在上、成本在下」）；
 * 默认居中展开（sankeyCenterLayout），flowAlign = top 时每列从顶部依次排下；
 * 颜色按节点轮流取主题系列色，连线取来源节点的颜色调淡。最左一列的标签在节点左边，其余在右边。
 *
 * 点连线 = 那一行；点节点 = 以该节点为来源和去向的一行（数值为节点流量），下钻按来源列或去向列取值都是节点名。
 */
function buildSankeyModel(enc: BiEncoding, allRows: BiRow[], opts: { clickable?: boolean }): ChartModel {
  const g = sankeyGraph(enc, allRows)
  const src = enc.dimension || ''
  const tgt = enc.target || ''
  const col = valueColumns(enc)[0] || ''
  const base = { plotted: g.links.length, totals: [] as ChartTotal[] }
  if (g.cycle) return { ...base, option: {}, rowAt: () => null, problem: `数据里有循环流向（${g.cycle.join(' → ')}），桑基图画不出来，请检查查询的来源 / 去向` }

  const nodeValue = (n: SankeyNode) => Math.max(n.inflow, n.outflow)
  // 标签与瀑布图同样：金额不显示小数位
  const labelFmt = (v: unknown) => formatValue(v, { ...enc, format: enc.format === 'money' ? 'number' : enc.format })
  const showValue = enc.labels !== 'hide'
  const fontSize = 11
  const maxDepth = Math.max(0, ...g.nodes.map((n) => n.depth))
  const labelText = (n: SankeyNode) => (showValue ? [n.name, labelFmt(nodeValue(n))] : [n.name])
  const margin = (ns: SankeyNode[]) => Math.min(160, Math.max(24, ...ns.map((n) => Math.max(...labelText(n).map((t) => textWidth(t, fontSize))) + 10)))
  const firstCol = g.nodes.filter((n) => n.depth === 0)
  const lastCol = g.nodes.filter((n) => n.depth === maxDepth && maxDepth > 0)

  // 居中展开：节点位置自己算好（localY），ECharts 只管横向分列与画连线。
  // ECharts 按「最满的一列铺满高度」定比例，所以在最左列补一个看不见的占位节点，把比例压到与这里算的一致
  const center = enc.flowAlign === 'top' ? null : sankeyCenterLayout(g)
  const col0 = g.nodes.reduce((a, n) => (n.depth === 0 ? a + nodeValue(n) : a), 0)
  const padding = center ? 1 / center.k - col0 : 0
  const padNode =
    padding > 0
      ? [{ name: '\u0000sankey-padding', value: padding, depth: 0, localY: 2, itemStyle: { opacity: 0 }, label: { show: false }, tooltip: { show: false }, emphasis: { disabled: true } }]
      : []

  const nodeRow = (n: SankeyNode): BiRow => {
    const sample = g.links.find((l) => l.target === n.name)?.row ?? g.links.find((l) => l.source === n.name)?.row ?? {}
    return { ...sample, [src]: n.name, [tgt]: n.name, [col]: nodeValue(n) }
  }

  return {
    ...base,
    rowAt: (i, _s, dataType) => {
      if (dataType === 'node') return g.nodes[i] ? nodeRow(g.nodes[i]) : null
      return g.links[i]?.row ?? null
    },
    option: {
      tooltip: {
        trigger: 'item',
        formatter: (p: { dataType?: string; dataIndex: number; marker?: string }) => {
          if (p.dataType === 'edge') {
            const l = g.links[p.dataIndex]
            return l ? `${escapeHtml(l.source)} → ${escapeHtml(l.target)}&nbsp;&nbsp;<b>${escapeHtml(formatValue(l.value, enc))}</b>` : ''
          }
          const n = g.nodes[p.dataIndex]
          if (!n) return ''
          const lines = [`${p.marker ?? ''}${escapeHtml(n.name)}&nbsp;&nbsp;<b>${escapeHtml(formatValue(nodeValue(n), enc))}</b>`]
          // 流入流出对不上时两个都写出来
          if (n.inflow > 0 && n.outflow > 0 && Math.abs(n.inflow - n.outflow) > sankeyTolerance(n.inflow, n.outflow)) {
            lines.push(`流入&nbsp;&nbsp;${escapeHtml(formatValue(n.inflow, enc))}`, `流出&nbsp;&nbsp;${escapeHtml(formatValue(n.outflow, enc))}`)
          }
          return lines.join('<br/>')
        },
      },
      series: [
        {
          type: 'sankey',
          left: firstCol.length ? margin(firstCol) : 8,
          right: lastCol.length ? margin(lastCol) : 8,
          top: 8,
          bottom: 8,
          nodeWidth: 12,
          nodeGap: center ? 0 : 10,
          nodeAlign: 'left',
          layoutIterations: 0,
          draggable: false,
          cursor: opts.clickable ? 'pointer' : 'default',
          emphasis: { focus: 'adjacency' },
          label: { fontSize, formatter: (p: { dataIndex: number }) => (g.nodes[p.dataIndex] ? labelText(g.nodes[p.dataIndex]).join('\n') : '') },
          // 很小的节点（如「其他 0」）标签会压到相邻节点上：重叠的藏起来，悬停仍有提示
          labelLayout: { hideOverlap: true },
          lineStyle: { color: 'source', opacity: 0.35, curveness: 0.5 },
          data: [
            ...g.nodes.map((n, i) => ({
              name: n.name,
              value: nodeValue(n),
              depth: n.depth,
              ...(center ? { localY: center.y[i] } : {}),
              ...(n.depth === 0 && maxDepth > 0 ? { label: { position: 'left' } } : {}),
            })),
            ...padNode,
          ],
          links: g.links.map((l) => ({ source: l.source, target: l.target, value: l.value })),
        },
      ],
    },
  }
}

/** 同一行：同一个对象，或各列值都相同（卡片刷新后结果行是新对象） */
export function sameRow(a: BiRow, b: BiRow): boolean {
  if (a === b) return true
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  return ka.every((k) => a[k] === b[k] || (a[k] instanceof Date && b[k] instanceof Date && (a[k] as Date).getTime() === (b[k] as Date).getTime()))
}

function indexIn(rows: BiRow[], row: BiRow): ChartPoint | null {
  const i = rows.findIndex((r) => sameRow(r, row))
  return i < 0 ? null : { dataIndex: i }
}

const DIM_OPACITY = 0.3

/**
 * 高亮一个点（明细面板打开时标出来源项）：柱状 / 饼图把其余项调淡，折线把该点放大。
 * 右轴折线、自定义系列（瀑布图）不动。返回新的 option，不改原对象。
 */
export function highlightPoint(option: Record<string, unknown>, point: ChartPoint | null): Record<string, unknown> {
  if (!point || !Array.isArray(option.series)) return option
  const series = (option.series as Record<string, unknown>[]).map((s) => {
    if (!Array.isArray(s.data) || s.yAxisIndex === 1) return s
    const hitSeries = point.seriesName == null || s.name === point.seriesName
    const data = (s.data as unknown[]).map((item, i) => {
      const obj = item != null && typeof item === 'object' ? (item as Record<string, unknown>) : { value: item }
      const style = (obj.itemStyle as Record<string, unknown> | undefined) ?? {}
      const hit = hitSeries && i === point.dataIndex
      if (s.type === 'line') return hit ? { ...obj, symbolSize: 12, itemStyle: { ...style, borderWidth: 3 } } : item
      if (s.type !== 'bar' && s.type !== 'pie') return item
      return hit ? item : { ...obj, itemStyle: { ...style, opacity: DIM_OPACITY } }
    })
    return { ...s, data }
  })
  return { ...option, series }
}
