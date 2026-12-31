/** 单品抽屉：逐月明细（两张图 + 指标 × 月份）、单据行、库存审计。PC 从右侧滑出，手机全屏 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Loader2, X } from 'lucide-react'
import { Badge, Button, IconButton, Notice, Tabs } from '../../ui'
import { cn } from '../../ui/classes'
import { apiFetch } from '../../utils/api'
import { barMax, barWidth, docMetric, docSplit, docSum, formatMetric, isPct, isUnit, itemSeries, itemTotal, metricValue, METRICS, SLOT_TOKENS, zeroAgg, type DocAmount, type MarginData, type MarginItem, type Metric } from '../../utils/itemMargin'
import MarginLines from './MarginLines'
import SimpleTable, { type SimpleCol } from './SimpleTable'
import StockAudit from './StockAudit'

type Tab = 'month' | 'docs' | 'audit'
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

/** 背景条颜色与抽屉里的折线一致：售价同「收入」，成本同「成本」 */
const PRICE_TOKEN = SLOT_TOKENS[0]
const COST_TOKEN = SLOT_TOKENS[1]
const UNIT_TOKEN: Partial<Record<Metric, string>> = { 单位售价: PRICE_TOKEN, 单位成本: COST_TOKEN, 月底加权价: SLOT_TOKENS[2] }

const lineOf = (item: MarginItem, m: Metric, name: string, slot: number) => ({ name, label: name, slot, vals: itemSeries(item, m) })

/** 负数标红 */
const redNeg = (v: number | null, m: Metric): ReactNode => (v != null && v < 0 ? <span className="text-danger">{formatMetric(v, m)}</span> : formatMetric(v, m))

function MonthTab({ item, data }: { item: MarginItem; data: MarginData }) {
  const amount = useMemo(() => [lineOf(item, '收入', '收入', 0), lineOf(item, '成本', '成本', 1)], [item])
  const pct = useMemo(() => [lineOf(item, '毛利率 %', '毛利率', 0)], [item])
  const avg = useMemo(() => [lineOf(item, '月底加权价', '月底加权价', 2)], [item])
  // i = 第几个月，-1 = 合计
  const rows: { label: string; metric: Metric; get: (i: number) => number | null }[] = useMemo(() => {
    const of = (m: Metric) => ({ label: m as string, metric: m, get: (i: number) => (i < 0 ? itemTotal(item, m) : itemSeries(item, m)[i]) })
    const stock = item.stock
      ? [
          { label: '月底结存数量', metric: '数量' as Metric, get: (i: number) => item.stock?.qty.at(i) ?? null },
          { label: '月底结存金额', metric: '收入' as Metric, get: (i: number) => item.stock?.amt.at(i) ?? null },
          of('月底加权价'),
        ]
      : []
    if (!item.sold) return stock
    const order: Metric[] = ['数量', '收入', '成本', ...METRICS.filter((m) => !['数量', '收入', '成本', '月底加权价'].includes(m))]
    const list = order.map(of)
    list.splice(2, 0, { label: '其中未开票收入', metric: '收入', get: (i) => (i < 0 ? item.tot : item.m[i])?.accRev ?? null })
    return [...list, ...stock]
  }, [item])
  const max = barMax(rows.filter((r) => UNIT_TOKEN[r.metric]).flatMap((r) => [r.get(-1), ...item.m.map((_, i) => r.get(i))]))
  const bar = (r: (typeof rows)[number], i: number) => {
    const token = UNIT_TOKEN[r.metric]
    return token ? { pct: barWidth(r.get(i), max), token } : null
  }
  const cols: SimpleCol<(typeof rows)[number]>[] = [
    { key: 'k', label: item.uom ? `指标（数量单位：${item.uom}）` : '指标', render: (r) => r.label },
    ...data.months.map((m, i) => ({ key: m, label: m, num: true, render: (r: (typeof rows)[number]) => redNeg(r.get(i), r.metric), bar: (r: (typeof rows)[number]) => bar(r, i) })),
    { key: 'tot', label: item.sold ? '合计 / 期末' : '期末', num: true, render: (r) => <b>{redNeg(r.get(-1), r.metric)}</b>, bar: (r) => bar(r, -1) },
  ]
  return (
    <>
      {item.sold && (
        <>
          <H>收入和成本</H>
          <MarginLines months={data.months} metric="金额" series={amount} height={200} />
          <H>毛利率</H>
          <MarginLines months={data.months} metric="毛利率 %" series={pct} height={180} />
        </>
      )}
      {item.stock && (
        <>
          <H>月底加权价</H>
          <MarginLines months={data.months} metric="月底加权价" series={avg} height={180} />
        </>
      )}
      <H>逐月明细</H>
      <p className="text-xs text-muted">{item.sold ? '数量、收入、成本、毛利已扣掉退货；单位售价、单位成本只算卖出的，不含退货。' : '这段时间没有符合条件的销售。'}{item.stock && '月底加权价 = 结存金额 ÷ 结存数量，全部仓库合并，不含调拨。'}</p>
      <SimpleTable cols={cols} rows={rows} empty="没有数据" />
    </>
  )
}

interface DocRow {
  DocDate: string
  DocType: string
  DocNum: number | null
  CardCode: string
  CardName: string
  Qty: number
  Rev: number
  Cost: number
}

function DocsTab({ item, cond }: { item: MarginItem; cond: MarginCond }) {
  const { data, error } = useItemQuery<{ rows: DocRow[]; truncated: boolean }>('/item-margin/lines', cond, item.code)
  if (!data) return <Waiting error={error} />
  const max = barMax(data.rows.flatMap((r) => [docMetric(r, '单位售价'), docMetric(r, '单位成本')]))
  // 合计行混着卖出和退货，单价没有意义，不显示
  const m = (r: DocRow, k: Metric) => {
    if (r.DocDate === '合计' && isUnit(k)) return ''
    const v = r.DocDate === '合计' && isPct(k) ? metricValue({ ...zeroAgg(), rev: r.Rev, cost: r.Cost }, k) : docMetric(r, k)
    return redNeg(v, k)
  }
  const footRow = (label: string, x: DocAmount): DocRow => ({ ...x, DocDate: label, DocType: '', DocNum: null, CardCode: '', CardName: '' })
  const foot = data.rows.length ? [...docSplit(data.rows).map((x) => footRow(x.label, x)), footRow('合计', docSum(data.rows))] : []
  const cols: SimpleCol<DocRow>[] = [
    { key: 'd', label: '日期', render: (r) => r.DocDate },
    { key: 't', label: '单据', render: (r) => r.DocType },
    { key: 'n', label: '单号', render: (r) => r.DocNum },
    { key: 'c', label: '客户', render: (r) => <span title={r.CardCode}>{r.CardName}</span> },
    ...(['数量', '单位售价', '单位成本', '收入', '成本', '毛利', '毛利率 %'] as Metric[]).map((k) => ({ key: k, label: k, num: true, render: (r: DocRow) => m(r, k), bar: (r: DocRow) => (UNIT_TOKEN[k] ? { pct: barWidth(docMetric(r, k), max), token: UNIT_TOKEN[k] } : null) })),
  ]
  return (
    <>
      <p className="text-xs text-muted">
        共 {data.rows.length} 行，条件与主表相同，相加等于主表的收入和成本。{data.truncated && '行数太多，只显示最近的这些，相加会小于主表。'}
      </p>
      <SimpleTable cols={cols} rows={data.rows} empty="没有单据" maxHeight="max-h-[70vh]" foot={foot} />
    </>
  )
}

export default function MarginDrawer({ item, data, cond, picked, onToggle, onClose, frame }: Props) {
  const [tab, setTab] = useState<Tab>(item.sold ? 'month' : 'audit')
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
        className={cn('absolute inset-y-0 right-0 w-full lg:w-[min(1140px,92vw)] bg-surface lg:border-l border-line shadow-2xl flex flex-col safe-bottom focus:outline-none', !frame && 'bi-drawer-in')}
      >
        <header className="flex items-center gap-2 px-4 py-3 border-b border-line">
          <h2 className="flex-1 min-w-0 truncate font-display font-semibold text-fg" title={[item.code, item.name, item.spec].filter(Boolean).join(' ')}>
            {item.code} {item.name}
            {item.spec && <span className="block truncate font-sans text-xs font-normal text-muted">{item.spec}</span>}
          </h2>
          {item.group && <span className="hidden sm:inline"><Badge>{item.group}</Badge></span>}
          <Button variant="secondary" size="sm" onClick={() => onToggle(item.code)}>{picked ? '从对比图去掉' : '加入对比图'}</Button>
          <IconButton label="关闭" onClick={onClose}><X className="w-4 h-4" /></IconButton>
        </header>
        <div className="px-4 pt-2">
          <Tabs<Tab> value={tab} onChange={setTab} options={[{ value: 'month', label: '逐月明细' }, ...(item.sold ? [{ value: 'docs' as const, label: '看单据行' }] : []), { value: 'audit', label: '库存审计' }]} />
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-2.5 [&>*]:shrink-0">
          {tab === 'month' && <MonthTab item={item} data={data} />}
          {tab === 'docs' && <DocsTab item={item} cond={cond} />}
          {tab === 'audit' && <StockAudit item={item} months={data.months} />}
        </div>
      </aside>
    </div>
  )
}
