/** 单品抽屉：逐月明细（两张图 + 指标 × 月份）、单据行、加权价来源。PC 从右侧滑出，手机全屏 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Loader2, X } from 'lucide-react'
import { Badge, Button, IconButton, KpiCard, Notice, Tabs } from '../../ui'
import { cn } from '../../ui/classes'
import { apiFetch } from '../../utils/api'
import { barMax, barWidth, formatMetric, metricValue, METRICS, SLOT_TOKENS, type Agg, type MarginData, type MarginItem, type Metric } from '../../utils/itemMargin'
import MarginLines from './MarginLines'
import SimpleTable, { type SimpleCol } from './SimpleTable'

type Tab = 'month' | 'docs' | 'cost'
/** 查询时用的条件；抽屉里的单据行要用同一组，才和主表对得上 */
export type MarginCond = Record<string, unknown>

interface Props {
  item: MarginItem
  data: MarginData
  cond: MarginCond
  picked: boolean
  onToggle: (code: string) => void
  onClose: () => void
  /** 手机横屏全屏时的外框，抽屉方向与表格一致 */
  frame?: CSSProperties
}

function useItemQuery<T>(path: string, cond: MarginCond, itemCode: string) {
  const [state, setState] = useState<{ data?: T; error?: string }>({})
  useEffect(() => {
    let live = true
    apiFetch(path, { method: 'POST', body: JSON.stringify({ ...cond, itemCode }) })
      .then((data: T) => live && setState({ data }))
      .catch((err: Error) => live && setState({ error: err.message }))
    return () => {
      live = false
    }
  }, [path, cond, itemCode])
  return state
}

const Waiting = ({ error }: { error?: string }) =>
  error ? (
    <Notice tone="danger">{error}</Notice>
  ) : (
    <div className="flex items-center justify-center gap-2 py-16 text-sm text-subtle">
      <Loader2 className="w-4 h-4 animate-spin" />
      加载中…
    </div>
  )
const H = ({ children }: { children: React.ReactNode }) => <h3 className="font-semibold text-sm text-fg mt-1">{children}</h3>
const money = (v: number | null) => formatMetric(v, '收入')
const qty = (v: number | null) => formatMetric(v, '数量')
const price = (v: number | null) => formatMetric(v, '单位成本')

/** 背景条颜色与抽屉里的折线一致：售价同「收入」，成本同「成本」 */
const PRICE_TOKEN = SLOT_TOKENS[0]
const COST_TOKEN = SLOT_TOKENS[1]
const UNIT_TOKEN: Partial<Record<Metric, string>> = { 单位售价: PRICE_TOKEN, 单位成本: COST_TOKEN }

const lineOf = (item: MarginItem, m: Metric, name: string, slot: number) => ({ name, label: name, slot, vals: item.m.map((x) => metricValue(x, m)) })

function MonthTab({ item, data }: { item: MarginItem; data: MarginData }) {
  const amount = useMemo(() => [lineOf(item, '收入', '收入', 0), lineOf(item, '成本', '成本', 1)], [item])
  const pct = useMemo(() => [lineOf(item, '毛利率 %', '毛利率', 0)], [item])
  const rows: { label: string; metric?: Metric; get: (o: Agg | null) => string }[] = useMemo(() => {
    const of = (m: Metric) => ({ label: m as string, metric: m, get: (o: Agg | null) => formatMetric(metricValue(o, m), m) })
    const order: Metric[] = ['数量', '收入', '成本', ...METRICS.filter((m) => !['数量', '收入', '成本'].includes(m))]
    const list: { label: string; metric?: Metric; get: (o: Agg | null) => string }[] = order.map(of)
    list.splice(2, 0, { label: '其中未开票收入', get: (o) => money(o ? o.accRev : null) })
    return list
  }, [])
  const max = barMax([item.tot, ...item.m].flatMap((o) => [metricValue(o, '单位售价'), metricValue(o, '单位成本')]))
  const bar = (r: (typeof rows)[number], o: Agg | null) => {
    const token = r.metric && UNIT_TOKEN[r.metric]
    return token && r.metric ? { pct: barWidth(metricValue(o, r.metric), max), token } : null
  }
  const cols: SimpleCol<(typeof rows)[number]>[] = [
    { key: 'k', label: item.uom ? `指标（数量单位：${item.uom}）` : '指标', render: (r) => r.label },
    ...data.months.map((m, i) => ({ key: m, label: m, num: true, render: (r: (typeof rows)[number]) => r.get(item.m[i]), bar: (r: (typeof rows)[number]) => bar(r, item.m[i]) })),
    { key: 'tot', label: '合计', num: true, render: (r) => <b>{r.get(item.tot)}</b>, bar: (r) => bar(r, item.tot) },
  ]
  return (
    <>
      <H>收入和成本</H>
      <MarginLines months={data.months} metric="金额" series={amount} height={200} />
      <H>毛利率</H>
      <MarginLines months={data.months} metric="毛利率 %" series={pct} height={180} />
      <H>逐月明细</H>
      <SimpleTable cols={cols} rows={rows} empty="没有数据" />
    </>
  )
}

interface DocRow {
  DocDate: string
  DocType: string
  DocNum: number
  CardCode: string
  CardName: string
  Qty: number
  Rev: number
  Cost: number
}

function DocsTab({ item, cond }: { item: MarginItem; cond: MarginCond }) {
  const { data, error } = useItemQuery<{ rows: DocRow[]; truncated: boolean }>('/item-margin/lines', cond, item.code)
  if (!data) return <Waiting error={error} />
  const agg = (r: DocRow): Agg => ({ qty: r.Qty, rev: r.Rev, cost: r.Cost, accRev: 0, noCost: 0, noPrice: 0 })
  const max = barMax(data.rows.flatMap((r) => [metricValue(agg(r), '单位售价'), metricValue(agg(r), '单位成本')]))
  const m = (r: DocRow, k: Metric) => formatMetric(metricValue(agg(r), k), k)
  const cols: SimpleCol<DocRow>[] = [
    { key: 'd', label: '日期', render: (r) => r.DocDate },
    { key: 't', label: '单据', render: (r) => r.DocType },
    { key: 'n', label: '单号', render: (r) => r.DocNum },
    { key: 'c', label: '客户', render: (r) => <span title={r.CardCode}>{r.CardName}</span> },
    ...(['数量', '单位售价', '单位成本', '收入', '成本', '毛利', '毛利率 %'] as Metric[]).map((k) => ({ key: k, label: k, num: true, render: (r: DocRow) => m(r, k), bar: (r: DocRow) => (UNIT_TOKEN[k] ? { pct: barWidth(metricValue(agg(r), k), max), token: UNIT_TOKEN[k] } : null) })),
  ]
  return (
    <>
      <p className="text-xs text-muted">
        共 {data.rows.length} 行，条件与主表相同，相加等于主表的收入和成本。{data.truncated && '行数太多，只显示最近的这些，相加会小于主表。'}
      </p>
      <SimpleTable cols={cols} rows={data.rows} empty="没有单据" maxHeight="max-h-[70vh]" />
    </>
  )
}

interface CostSource {
  SourceType: string
  DocNum: string
  DocDate: string
  Party: string
  RemainQty: number | null
  UnitPrice: number | null
  Amount: number | null
  QtyShare: number | null
  Contribution: number | null
}
interface CostLine {
  DocDate: string
  SourceType: string
  DocNum: string
  Party: string
  Qty: number | null
  UnitPrice: number | null
  Amount: number | null
  QtyAfter: number | null
  AvgBefore: number | null
  AvgAfter: number | null
  AvgChange: number | null
}
interface CostData {
  summary: { AvgPrice: number | null; Qty: number; Amount: number; SapAvg: number; LastPrice: number | null; NowText: string } | null
  sources: CostSource[]
  sourcesNote: string
  lines: CostLine[]
}

function CostTab({ item, data: d, cond }: { item: MarginItem; data: MarginData; cond: MarginCond }) {
  const { data, error } = useItemQuery<CostData>('/item-margin/cost', cond, item.code)
  if (!data) return <Waiting error={error} />
  const s = data.summary
  if (!s) return <div className="py-12 text-center text-sm text-subtle">这个物料没有库存流水（服务或不管库存的物料），没有加权价。</div>
  const end = d.months[d.months.length - 1]
  const srcMax = barMax(data.sources.map((r) => r.UnitPrice))
  const partMax = barMax(data.sources.map((r) => r.Contribution))
  const lineMax = barMax(data.lines.flatMap((r) => [r.UnitPrice, r.AvgBefore, r.AvgAfter]))
  const costBar = (v: number | null, max: number, token = COST_TOKEN) => ({ pct: barWidth(v, max), token })
  const srcCols: SimpleCol<CostSource>[] = [
    { key: 't', label: '来源', render: (r) => r.SourceType },
    { key: 'n', label: '单号', render: (r) => r.DocNum },
    { key: 'd', label: '日期', render: (r) => r.DocDate },
    { key: 'p', label: '供应商 / 来源', render: (r) => r.Party },
    { key: 'q', label: '推算剩余数量', num: true, render: (r) => qty(r.RemainQty) },
    { key: 'u', label: '入库单价', num: true, render: (r) => price(r.UnitPrice), bar: (r) => costBar(r.UnitPrice, srcMax, PRICE_TOKEN) },
    { key: 's', label: '数量占比', num: true, render: (r) => formatMetric(r.QtyShare == null ? null : r.QtyShare * 100, '%') },
    { key: 'c', label: '对加权价的贡献', num: true, render: (r) => <b>{price(r.Contribution)}</b>, bar: (r) => costBar(r.Contribution, partMax) },
  ]
  const lineCols: SimpleCol<CostLine>[] = [
    { key: 'd', label: '日期', render: (r) => r.DocDate || '以前' },
    { key: 't', label: '来源', render: (r) => r.SourceType },
    { key: 'n', label: '单号', render: (r) => r.DocNum },
    { key: 'p', label: '供应商 / 来源', render: (r) => r.Party },
    { key: 'q', label: '数量', num: true, render: (r) => qty(r.Qty) },
    { key: 'u', label: '单价', num: true, render: (r) => price(r.UnitPrice), bar: (r) => costBar(r.UnitPrice, lineMax, PRICE_TOKEN) },
    { key: 'a', label: '金额', num: true, render: (r) => money(r.Amount) },
    { key: 'k', label: '之后结存', num: true, render: (r) => qty(r.QtyAfter) },
    { key: 'b', label: '之前加权价', num: true, render: (r) => price(r.AvgBefore), bar: (r) => costBar(r.AvgBefore, lineMax) },
    { key: 'f', label: '之后加权价', num: true, render: (r) => price(r.AvgAfter), bar: (r) => costBar(r.AvgAfter, lineMax) },
    {
      key: 'g',
      label: '变化',
      num: true,
      render: (r) => {
        const v = r.AvgChange
        if (v == null || Math.abs(v) < 0.00005) return v == null ? '—' : '0'
        return <span className={v > 0 ? 'text-danger' : 'text-success'}>{v > 0 ? '▲' : '▼'} {price(Math.abs(v))}</span>
      },
    },
  ]
  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <KpiCard label={`${end} 月底加权价`} value={price(s.AvgPrice)} />
        <KpiCard label="结存数量" value={qty(s.Qty)} unit={item.uom} />
        <KpiCard label="结存金额" value={money(s.Amount)} />
        <KpiCard label="SAP 现在的物料成本" value={price(s.SapAvg)} />
      </div>
      <p className="text-xs text-muted">{s.NowText}。按库存流水逐笔推算，全部仓库合并，不含仓库间调拨；不受客户、口径条件影响。</p>
      <H>加权价由哪些入库单构成（推算）</H>
      {data.sourcesNote ? (
        <Notice tone="warning">{data.sourcesNote}</Notice>
      ) : (
        <>
          <p className="text-xs text-muted">移动平均不记录出的是哪一批，这里按每次出库各来源同比例减少推算；各来源的贡献相加 = 加权价。</p>
          <SimpleTable cols={srcCols} rows={data.sources} empty="结存为 0，没有构成" />
        </>
      )}
      <H>加权价变动过程</H>
      <p className="text-xs text-muted">新的在前；普通出库不改变加权价，不列出。</p>
      <SimpleTable cols={lineCols} rows={data.lines} empty="这段时间没有入库" maxHeight="max-h-[60vh]" />
    </>
  )
}

export default function MarginDrawer({ item, data, cond, picked, onToggle, onClose, frame }: Props) {
  const [tab, setTab] = useState<Tab>('month')
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    ref.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // 一次 Esc 只关抽屉，不连带退出表格全屏
      e.preventDefault()
      onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-[90] bg-black/30" onClick={onClose} data-margin-drawer>
      <aside
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={`单品明细 ${item.code}`}
        onClick={(e) => e.stopPropagation()}
        style={frame}
        className={cn('absolute inset-y-0 right-0 w-full lg:w-[min(1040px,92vw)] bg-surface lg:border-l border-line shadow-2xl flex flex-col safe-bottom focus:outline-none', !frame && 'bi-drawer-in')}
      >
        <header className="flex items-center gap-2 px-4 py-3 border-b border-line">
          <h2 className="flex-1 min-w-0 truncate font-display font-semibold text-fg" title={`${item.code} ${item.name}`}>
            {item.code} {item.name}
          </h2>
          {item.group && <span className="hidden sm:inline"><Badge>{item.group}</Badge></span>}
          <Button variant="secondary" size="sm" onClick={() => onToggle(item.code)}>{picked ? '从对比图去掉' : '加入对比图'}</Button>
          <IconButton label="关闭" onClick={onClose}><X className="w-4 h-4" /></IconButton>
        </header>
        <div className="px-4 pt-2">
          <Tabs<Tab> value={tab} onChange={setTab} options={[{ value: 'month', label: '逐月明细' }, { value: 'docs', label: '看单据行' }, { value: 'cost', label: '加权价来源' }]} />
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-2.5 [&>*]:shrink-0">
          {tab === 'month' && <MonthTab item={item} data={data} />}
          {tab === 'docs' && <DocsTab item={item} cond={cond} />}
          {tab === 'cost' && <CostTab item={item} data={data} cond={cond} />}
        </div>
      </aside>
    </div>
  )
}
