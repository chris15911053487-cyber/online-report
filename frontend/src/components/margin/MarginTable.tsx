/**
 * 单品毛利主表：一行一个物料。勾选放进对比图；走势、近 N 月合计、固定走势、选定指标的月份列、末月较首月、提示。
 * 搜索、点表头排序、列显隐、复制、导出、全屏都在页面上处理，不重新查询。
 */
import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Columns3, Copy, Download, Maximize2, Minimize2, Search } from 'lucide-react'
import { useStore } from '../../store'
import { useIsPc } from '../../hooks/useMediaQuery'
import { Button, Checkbox } from '../../ui'
import { cn } from '../../ui/classes'
import { postDownload } from '../../utils/download'
import { changeOf, FIXED_SPARKS, formatMetric, isPct, isUnit, itemSeries, itemTotal, itemWarn, avgPrice, stockTotal, sumAggs, SUM_METRICS, zeroAgg, type MarginData, type MarginItem, type Metric } from '../../utils/itemMargin'
import { MarginSpark, SparkTip } from './MarginSpark'

interface Col {
  key: string
  /** 表头分两行：小字 + 主标题 */
  group?: string
  label: string
  kind: 'text' | 'num' | 'spark'
  metric: string
  value: (it: MarginItem) => string | number | null
  tip?: string
}

const SPEC_COL: Col = { key: 'spec', label: '规格', kind: 'text', metric: '', value: (it) => it.spec }

const STOCK_TIP = '截止月底，全部仓库合并，不含调拨'
const STOCK_COLS: Col[] = [
  { key: 'st-qty', group: '期末结存', label: '数量', kind: 'num', metric: '数量', value: (it) => it.stock?.qty.at(-1) ?? null, tip: STOCK_TIP },
  { key: 'st-amt', group: '期末结存', label: '金额', kind: 'num', metric: '收入', value: (it) => it.stock?.amt.at(-1) ?? null, tip: STOCK_TIP },
  { key: 'st-avg', group: '期末结存', label: '加权价', kind: 'num', metric: '月底加权价', value: (it) => avgPrice(it, -1), tip: '结存金额 ÷ 结存数量；结存为 0 时没有，可参考最近入库价' },
  { key: 'st-last', group: '最近入库', label: '单价', kind: 'num', metric: '月底加权价', value: (it) => it.stock?.last ?? null, tip: '截止月底以前最近一笔采购收货或生产入库的单价' },
  { key: 'st-date', group: '最近入库', label: '日期', kind: 'text', metric: '', value: (it) => it.stock?.lastDate ?? '' },
]

/** 一次最多画这么多行，其余点「显示更多」 */
const PAGE = 200
const FROZEN_W = [150, 170, 112]
const HIDDEN_KEY = 'online_report_margin_hidden'

function readHidden(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(HIDDEN_KEY) || 'null')
    return Array.isArray(v) ? v : ['group']
  } catch {
    return ['group']
  }
}

function buildCols(d: MarginData, metric: Metric): Col[] {
  const span = `近${d.months.length}月`
  const sparkTip = (m: string) => `${m}，每行用自己的刻度；波动不到数值的 20%（百分比指标 10 个百分点）时按这个幅度画，线平表示变化小`
  return [
    { key: 'code', label: '物料', kind: 'text', metric: '', value: (it) => it.code },
    { key: 'name', label: '物料名称', kind: 'text', metric: '', value: (it) => it.name },
    { key: 'spark', group: '走势', label: metric, kind: 'spark', metric, value: (it) => changeOf(itemSeries(it, metric)), tip: `${sparkTip(metric)}；跟「月份列显示」走，点表头按末月较首月排序` },
    { key: 'group', label: '物料组', kind: 'text', metric: '', value: (it) => it.group },
    ...SUM_METRICS.map((m): Col => ({ key: `sum-${m}`, group: span, label: m, kind: 'num', metric: m, value: (it) => itemTotal(it, m) })),
    ...STOCK_COLS,
    ...FIXED_SPARKS.map((m): Col => ({ key: `spark-${m}`, group: `${span}走势`, label: m, kind: 'spark', metric: m, value: (it) => changeOf(itemSeries(it, m)), tip: `${sparkTip(m)}；固定显示，点表头按末月较首月排序` })),
    ...d.months.map((mo, i): Col => ({ key: `m-${mo}`, group: metric, label: mo, kind: 'num', metric, value: (it) => itemSeries(it, metric)[i] })),
    { key: 'chg', group: metric, label: isPct(metric) ? '末月较首月（百分点）' : '末月较首月', kind: 'num', metric: 'chg', value: (it) => changeOf(itemSeries(it, metric)) },
    { key: 'warn', label: '提示', kind: 'text', metric: '', value: itemWarn },
  ]
}

const cellText = (c: Col, v: string | number | null, metric: string) =>
  c.kind === 'num' ? (typeof v === 'number' ? (c.key === 'chg' && isPct(metric) ? v.toFixed(2) : formatMetric(v, c.key === 'chg' ? metric : c.metric)) : '—') : String(v ?? '')

interface RowProps {
  it: MarginItem
  cols: Col[]
  metric: Metric
  checked: boolean
  selected: boolean
  isPc: boolean
  onToggle: (code: string) => void
  onOpen: (code: string) => void
  onSelect: (code: string) => void
}

const Row = memo(function Row({ it, cols, metric, checked, selected, isPc, onToggle, onOpen, onSelect }: RowProps) {
  const bg = selected ? 'bg-primary-soft' : 'bg-surface group-hover:bg-surface-2'
  return (
    <tr
      className="group cursor-pointer focus:outline-none"
      tabIndex={0}
      aria-selected={selected}
      onClick={() => (isPc ? onSelect(it.code) : onOpen(it.code))}
      onDoubleClick={() => isPc && onOpen(it.code)}
      onFocus={(e) => e.target === e.currentTarget && onSelect(it.code)}
      onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && onOpen(it.code)}
    >
      {cols.map((c, i) => {
        const v = c.value(it)
        const neg = c.kind === 'num' && typeof v === 'number' && v < 0
        return (
          <td key={c.key} style={frozenStyle(i, isPc)} className={cn('border-b border-line px-2.5 py-1.5 whitespace-nowrap', bg, frozenClass(i, isPc), c.kind === 'num' && 'text-right num', neg ? 'text-danger' : 'text-fg-2')}>
            {c.key === 'code' ? (
              <span className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  className="w-4 h-4 accent-primary cursor-pointer shrink-0"
                  checked={checked}
                  onChange={() => onToggle(it.code)}
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  title="加入 / 去掉对比图"
                  aria-label={`对比 ${it.code}`}
                />
                <span className="truncate" title={it.code}>{it.code}</span>
              </span>
            ) : c.kind === 'spark' ? (
              <MarginSpark code={it.code} metric={c.metric} vals={itemSeries(it, c.metric as Metric)} />
            ) : c.key === 'name' ? (
              <span className="block" title={[it.name, it.spec].filter(Boolean).join('\n')}>
                <span className="block truncate">{it.name}</span>
                {it.spec && <span className="block truncate text-[11px] leading-4 text-subtle">{it.spec}</span>}
              </span>
            ) : c.key === 'warn' ? (
              <span className="text-warning">{String(v ?? '')}</span>
            ) : (
              cellText(c, v, metric)
            )}
          </td>
        )
      })}
    </tr>
  )
})

/** PC 冻结前 3 列，手机只冻结物料列 */
const isFrozen = (i: number, isPc: boolean) => i < (isPc ? 3 : 1)
function frozenStyle(i: number, isPc: boolean): React.CSSProperties | undefined {
  if (i > 2) return undefined
  const w = FROZEN_W[i]
  return { width: w, minWidth: w, maxWidth: w, ...(isFrozen(i, isPc) ? { left: FROZEN_W.slice(0, i).reduce((a, b) => a + b, 0) } : {}) }
}
const frozenClass = (i: number, isPc: boolean) => cn(isFrozen(i, isPc) && 'sticky z-[1]', i === (isPc ? 2 : 0) && 'border-r')

interface Props {
  data: MarginData
  metric: Metric
  picked: Set<string>
  onToggle: (code: string) => void
  onOpen: (code: string) => void
  /** 全屏由页面持有：手机上单品抽屉要跟着一起横过来 */
  fs: { fullscreen: boolean; frame?: React.CSSProperties; toggle: () => void }
}

export default function MarginTable({ data, metric, picked, onToggle, onOpen, fs }: Props) {
  const full = fs.fullscreen
  const isPc = useIsPc()
  const showToast = useStore((s) => s.showToast)
  const roles = useStore((s) => s.user?.roles)
  const canExport = !!roles && (roles.includes('admin') || roles.includes('export-excel'))
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<{ key: string; desc: boolean } | null>(null)
  const [hidden, setHidden] = useState<string[]>(readHidden)
  const [colsOpen, setColsOpen] = useState(false)
  const [selected, setSelected] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const [exporting, setExporting] = useState(false)
  const hostRef = useRef<HTMLDivElement>(null)

  const allCols = useMemo(() => buildCols(data, metric), [data, metric])
  const cols = useMemo(() => allCols.filter((c) => !hidden.includes(c.key)), [allCols, hidden])
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = q ? data.items.filter((it) => [it.code, it.name, it.spec, it.group, itemWarn(it)].some((s) => s.toLowerCase().includes(q))) : data.items
    const col = sort && allCols.find((c) => c.key === sort.key)
    if (!sort || !col) return list
    return list
      .map((it) => ({ it, v: col.value(it) }))
      .sort((a, b) => {
        // 空值总在最后
        if (a.v == null || a.v === '') return b.v == null || b.v === '' ? 0 : 1
        if (b.v == null || b.v === '') return -1
        const r = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : String(a.v).localeCompare(String(b.v), 'zh-CN', { numeric: true })
        return sort.desc ? -r : r
      })
      .map((x) => x.it)
  }, [data, search, sort, allCols])
  /** 合计行：毛利率按合计重算；单价和各物料单位不同的结存数量混在一起没有意义，不算 */
  const total = useMemo<MarginItem>(
    () => ({ code: '合计', name: '', spec: '', group: '', uom: '', tot: sumAggs(rows.map((r) => r.tot)) ?? zeroAgg(), m: data.months.map((_, i) => sumAggs(rows.map((r) => r.m[i]))), sold: rows.some((r) => r.sold), stock: { qty: [null], amt: [stockTotal(rows)], last: null, lastDate: '' } }),
    [rows, data.months],
  )

  const byCode = useMemo(() => new Map(data.items.map((x) => [x.code, x])), [data])
  const valuesOf = useCallback(
    (code: string, m: string) => {
      const it = byCode.get(code)
      return it ? itemSeries(it, m as Metric) : []
    },
    [byCode],
  )

  const clickHead = (key: string, kind: Col['kind']) =>
    setSort((s) => {
      const first = kind !== 'text'
      if (s?.key !== key) return { key, desc: first }
      return s.desc === first ? { key, desc: !first } : null
    })
  const toggleCol = (key: string) => {
    const next = hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key]
    setHidden(next)
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify(next))
    } catch {
      /* 不可写时只在本次生效 */
    }
  }
  const headText = (c: Col) => (c.group ? `${c.group}·${c.label}` : c.label)
  // 规格在页面上写在名称下面，复制、导出时单独一列
  const outCols = cols.filter((c) => c.kind !== 'spark').flatMap((c) => (c.key === 'name' ? [c, SPEC_COL] : [c]))
  const copy = async () => {
    const clean = (v: string | number | null) => String(v ?? '').replace(/[\t\r\n]+/g, ' ')
    try {
      await navigator.clipboard.writeText([outCols.map(headText).join('\t'), ...rows.map((r) => outCols.map((c) => clean(c.value(r))).join('\t'))].join('\n'))
      showToast(`已复制 ${rows.length} 行，可直接粘贴到 Excel`)
    } catch {
      showToast('复制失败：浏览器不允许访问剪贴板')
    }
  }
  const doExport = async () => {
    setExporting(true)
    try {
      const fmt = (c: Col) => {
        const m = c.key === 'chg' ? metric : c.metric
        return c.kind !== 'num' ? undefined : isPct(m) ? 'points' : isUnit(m) ? 'price' : m === '数量' ? 'number' : 'money'
      }
      const title = `单品毛利分析 ${data.months[0]}至${data.months[data.months.length - 1]}`
      await postDownload(
        '/item-margin/export',
        { title, columns: outCols.map((c) => ({ column: c.key, label: headText(c), format: fmt(c) })), rows: rows.map((r) => Object.fromEntries(outCols.map((c) => [c.key, c.value(r)]))) },
        `${title}.xlsx`,
      )
      showToast('导出成功')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导出失败')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className={full ? 'fixed inset-0 z-[85] bg-bg p-3 flex flex-col gap-2' : 'flex flex-col gap-2'} style={fs.frame}>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs text-muted num">{rows.length === data.items.length ? `${rows.length} 行` : `${rows.length} / ${data.items.length} 行`}</span>
        <label className="relative w-44 sm:w-56">
          <Search className="w-3.5 h-3.5 text-subtle absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden />
          <input
            className="w-full h-8 pl-8 pr-2 rounded-lg border border-line bg-surface text-[13px] text-fg focus:outline-none focus:border-primary"
            placeholder="在本表中筛选…"
            aria-label="在本表中筛选"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setLimit(PAGE)
            }}
          />
        </label>
        <span className="flex-1" />
        <Button variant="secondary" size="sm" icon={<Copy className="w-3.5 h-3.5" />} onClick={() => void copy()}>复制</Button>
        {canExport && <Button variant="secondary" size="sm" disabled={exporting} icon={<Download className="w-3.5 h-3.5" />} onClick={() => void doExport()}>{exporting ? '导出中…' : '导出 Excel'}</Button>}
        <Button variant="secondary" size="sm" aria-expanded={colsOpen} icon={<Columns3 className="w-3.5 h-3.5" />} onClick={() => setColsOpen((v) => !v)}>列</Button>
        <Button variant="secondary" size="sm" icon={full ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />} onClick={fs.toggle}>{full ? '退出全屏' : '全屏'}</Button>
      </div>
      {colsOpen && (
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 max-h-40 overflow-auto shrink-0 rounded-lg border border-line bg-surface p-2.5 text-[13px]">
          {allCols.filter((c) => c.key !== 'code').map((c) => (
            <Checkbox key={c.key} label={headText(c)} checked={!hidden.includes(c.key)} onChange={() => toggleCol(c.key)} />
          ))}
        </div>
      )}

      <div ref={hostRef} className={cn('overflow-auto rounded-lg border border-line bg-surface', full ? 'flex-1 min-h-0 overscroll-contain' : 'max-h-[75vh]')}>
        <table className="border-separate border-spacing-0 text-[13px] min-w-full">
          <thead>
            <tr>
              {cols.map((c, i) => {
                const on = sort?.key === c.key
                return (
                  <th
                    key={c.key}
                    title={c.tip}
                    style={frozenStyle(i, isPc)}
                    aria-sort={on ? (sort.desc ? 'descending' : 'ascending') : undefined}
                    className={cn('sticky top-0 bg-surface-2 border-b border-line p-0 text-xs font-medium text-muted whitespace-nowrap', isFrozen(i, isPc) ? 'z-[3]' : 'z-[2]', i === (isPc ? 2 : 0) && 'border-r')}
                  >
                    <button type="button" onClick={() => clickHead(c.key, c.kind)} className={cn('w-full px-2.5 py-1.5 hover:text-fg', c.kind === 'num' ? 'text-right' : 'text-left')}>
                      {c.group && <span className="block text-[11px] leading-4 text-subtle font-normal">{c.group}</span>}
                      <span className={cn('inline-flex items-center gap-0.5', on && 'text-primary')}>
                        {c.label}
                        {on && (sort.desc ? <ArrowDown className="w-3 h-3" /> : <ArrowUp className="w-3 h-3" />)}
                      </span>
                    </button>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((it) => (
              <Row key={it.code} it={it} cols={cols} metric={metric} checked={picked.has(it.code)} selected={selected === it.code} isPc={isPc} onToggle={onToggle} onOpen={onOpen} onSelect={setSelected} />
            ))}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              <tr>
                {cols.map((c, i) => (
                  <td key={c.key} style={frozenStyle(i, isPc)} className={cn('sticky bottom-0 bg-surface-2 border-t border-line px-2.5 py-2 font-semibold whitespace-nowrap', c.kind === 'num' && Number(c.value(total)) < 0 ? 'text-danger' : 'text-fg', isFrozen(i, isPc) ? 'z-[3]' : 'z-[2]', i === (isPc ? 2 : 0) && 'border-r', c.kind === 'num' && 'text-right num')}>
                    {c.key === 'code' ? '合计' : c.kind === 'num' && !isUnit(c.key === 'chg' ? metric : c.metric) ? cellText(c, c.value(total), metric) : ''}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
        {rows.length === 0 && <div className="py-10 text-center text-sm text-subtle">没有符合条件的物料</div>}
        {rows.length > limit && (
          <button type="button" className="sticky left-0 block px-4 py-3 text-[13px] text-primary hover:underline" onClick={() => setLimit((n) => n + PAGE)}>
            还有 {rows.length - limit} 行，显示更多（合计已包含全部行）
          </button>
        )}
      </div>
      <SparkTip host={hostRef} months={data.months} valuesOf={valuesOf} />
    </div>
  )
}
