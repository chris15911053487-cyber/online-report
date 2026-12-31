/**
 * 工作台菜单「单品毛利分析」：条件 → 汇总数字 → 全部物料两张图 → 单品对比两张图 → 主表 → 双击看单品。
 * 一次取回「物料 × 月份」，换指标、勾选、排序都在页面上算。口径见 server/src/item-margin.js。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { useStore } from '../store'
import { usePageFullscreen } from '../hooks/usePageFullscreen'
import { openHistoryOverlay, type OverlayHandle } from '../router'
import { Button, Card, EmptyState, Field, Input, KpiCard, Notice } from '../ui'
import { DatePicker, SelectPicker, type PickerOption } from '../ui/pickers'
import { compactInputClass, inputClass } from '../ui/classes'
import { apiFetch } from '../utils/api'
import { buildMargin, defaultPicks, formatMetric, itemSeries, MAX_PICK, metricValue, METRICS, NO_ITEM, stockTotal, togglePick, type LineSeries, type MarginData, type Metric, type Picks } from '../utils/itemMargin'
import MarginDrawer, { type MarginCond } from '../components/margin/MarginDrawer'
import MarginLines, { SlotKey } from '../components/margin/MarginLines'
import MarginTable from '../components/margin/MarginTable'

interface Form {
  endMonth: string
  scope: string
  months: string
  basis: string
  item: string
  itemGroup: string
  customer: string
  customerGroup: string
  zeroPrice: string
}

const KEY = 'online_report_margin_'
function read<T>(k: string, d: T): T {
  try {
    const s = localStorage.getItem(KEY + k)
    return s == null ? d : (JSON.parse(s) as T)
  } catch {
    return d
  }
}
function save(k: string, v: unknown) {
  try {
    localStorage.setItem(KEY + k, JSON.stringify(v))
  } catch {
    /* 不可写时只在本次生效 */
  }
}

const fullName = (it: { code: string; name: string; spec: string }) => [it.code, it.name, it.spec].filter(Boolean).join(' ')

function thisMonth() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
const defaults = (): Form => ({ endMonth: thisMonth(), scope: 'all', months: '6', basis: 'all', item: '', itemGroup: '', customer: '', customerGroup: '', zeroPrice: 'Y' })
/** 截止月份不沿用上次的：隔月再打开默认看本月 */
const savedForm = (): Form => ({ ...defaults(), ...read<Partial<Form>>('form', {}), endMonth: thisMonth() })
const asMetric = (v: unknown, d: Metric): Metric => (METRICS.includes(v as Metric) ? (v as Metric) : d)
const metricOptions = METRICS.map((m) => ({ value: m, label: m }))
const BASIS = [{ value: 'all', label: '随时看（含未开票）' }, { value: 'invoiced', label: '只看已开票' }]
const SCOPES = [{ value: 'all', label: '全部' }, { value: 'sold', label: '只看有销售' }, { value: 'unsold', label: '只看没销售' }]
const YES_NO = [{ value: 'Y', label: '是' }, { value: 'N', label: '否' }]

const COST: Metric = '月底加权价'
/** 结果里都没有销售时，图和月份列直接看加权价；不改记住的选择 */
const metricFor = (d?: MarginData): Metric => (d && !d.items.some((x) => x.sold) ? COST : asMetric(read('metric', '毛利'), '毛利'))
function chartsFor(d?: MarginData): [Metric, Metric] {
  const v = read<unknown[]>('charts', [])
  const saved: [Metric, Metric] = [asMetric(v?.[0], '毛利'), asMetric(v?.[1], '毛利率 %')]
  return d && !d.items.some((x) => x.sold) ? [COST, saved[1]] : saved
}

interface Result {
  user: string
  data: MarginData
  cond: MarginCond
  form: Form
}
/** 这次打开过的结果：切到别的页面再回来还在；换了账号不沿用 */
let last: Result | null = null

export default function ItemMarginView() {
  const showToast = useStore((s) => s.showToast)
  const user = useStore((s) => s.user?.username ?? '')
  const [result, setResult] = useState<Result | null>(() => (last?.user === user ? last : null))
  const [form, setForm] = useState<Form>(() => result?.form ?? savedForm())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [opts, setOpts] = useState<{ itemGroups: PickerOption[]; customerGroups: PickerOption[]; error?: string }>({ itemGroups: [], customerGroups: [] })
  const [metric, setMetric] = useState<Metric>(() => metricFor(result?.data))
  const [charts, setCharts] = useState<[Metric, Metric]>(() => chartsFor(result?.data))
  const [picks, setPicks] = useState<Picks>(() => {
    const v = read<Picks>('picks', [])
    return Array.isArray(v) ? v : []
  })
  const [openCode, setOpenCode] = useState('')
  // 抽屉开着时 Esc / 系统退出全屏只关抽屉
  const fs = usePageFullscreen({ pcNative: false, hold: () => !!openCode })
  const overlay = useRef<OverlayHandle | null>(null)
  const seq = useRef(0)

  useEffect(() => {
    let live = true
    apiFetch('/item-margin/options')
      .then((d) => live && setOpts(d))
      .catch((err: Error) => live && setOpts({ itemGroups: [], customerGroups: [], error: err.message }))
    return () => {
      live = false
    }
  }, [])

  const set = (p: Partial<Form>) => setForm((f) => ({ ...f, ...p }))
  const run = async () => {
    const months = Math.max(2, Math.min(36, Math.round(Number(form.months)) || 6))
    const f = { ...form, months: String(months), endMonth: form.endMonth || thisMonth() }
    setForm(f)
    save('form', f)
    const cond: MarginCond = { ...f, months, zeroPrice: f.zeroPrice === 'Y' }
    const my = ++seq.current
    setLoading(true)
    setError('')
    try {
      const data = buildMargin(await apiFetch('/item-margin/run', { method: 'POST', body: JSON.stringify(cond) }))
      if (my !== seq.current) return
      last = { user, data, cond, form: f }
      setResult(last)
      setMetric(metricFor(data))
      setCharts(chartsFor(data))
      setPicks((p) => defaultPicks(data, p))
    } catch (err) {
      if (my === seq.current) setError(err instanceof Error ? err.message : '查询失败')
    } finally {
      if (my === seq.current) setLoading(false)
    }
  }
  const reset = () => {
    seq.current++
    last = null
    try {
      localStorage.removeItem(`${KEY}form`)
    } catch {
      /* 忽略 */
    }
    setForm(defaults())
    setResult(null)
    setError('')
    setLoading(false)
  }

  const toggle = useCallback(
    (code: string) => {
      const next = togglePick(picks, code)
      if (!next) return showToast(`对比图最多放 ${MAX_PICK} 个物料，先去掉一个`)
      setPicks(next)
      save('picks', next)
    },
    [picks, showToast],
  )
  const closeItem = useCallback(() => {
    overlay.current?.close()
    overlay.current = null
    setOpenCode('')
  }, [])
  const openItem = useCallback((code: string) => {
    setOpenCode(code)
    overlay.current ??= openHistoryOverlay('', () => {
      overlay.current = null
      setOpenCode('')
    })
  }, [])

  const data = result?.data
  const picked = useMemo(() => new Set(picks.map(([c]) => c)), [picks])
  const pickedItems = useMemo(() => {
    const by = new Map(data?.items.map((x) => [x.code, x]))
    return picks.flatMap(([code, slot]) => {
      const it = by.get(code)
      return it ? [{ it, slot }] : []
    })
  }, [data, picks])
  const compare = useMemo(
    () => charts.map((m) => pickedItems.map(({ it, slot }): LineSeries => ({ name: fullName(it), label: it.name || it.code, slot, vals: itemSeries(it, m) }))),
    [charts, pickedItems],
  )
  const overall = useMemo(() => {
    if (!data) return null
    const line = (m: Metric, name: string, slot: number): LineSeries => ({ name, label: name, slot, vals: data.all.m.map((x) => metricValue(x, m)) })
    return { amount: [line('收入', '收入', 0), line('成本', '成本', 1), line('毛利', '毛利', 2)], pct: [line('毛利率 %', '毛利率', 0)] }
  }, [data])
  const opened = data?.items.find((x) => x.code === openCode)

  // 手机两列时千万级金额放得下
  const kpi = (m: Metric) => <span className={`text-lg sm:text-[22px] ${(metricValue(data!.all.tot, m) ?? 0) < 0 ? 'text-danger' : ''}`}>{formatMetric(metricValue(data!.all.tot, m), m)}</span>
  const stockAmount = useMemo(() => (data ? stockTotal(data.items) : 0), [data])
  const noCostItems = data?.items.filter((x) => x.tot.noCost > 0).length ?? 0
  const soldCount = data?.items.filter((x) => x.sold).length ?? 0
  const unsoldPicked = soldCount > 0 && charts.some((m) => m !== COST) && pickedItems.some(({ it }) => !it.sold)
  const hasNoItem = !!data?.items.some((x) => x.code === NO_ITEM)

  return (
    <div className="px-4 lg:px-6 py-4 flex flex-col gap-4">
      <details className="text-[13px] text-muted">
        <summary className="cursor-pointer select-none">物料每个月的收入、成本和毛利，以及没有销售的物料的成本价，月份做列看走势。点这里看口径</summary>
        <ul className="mt-2 list-disc pl-5 space-y-1 leading-relaxed">
          <li>收入：本币未税，已扣整单折扣。当月 = 当月发票 − 贷项 + 当月交货中至今未开票的部分；开票后移到开票月，所以以前月份的数会变。选「只看已开票」就不算未开票的交货。</li>
          <li>成本：SAP 过账的库存成本；毛利率 = 毛利 ÷ 收入。已取消的单据不算；手工关闭、不会再开票的交货不计收入，成本照算。</li>
          <li>单位售价、单位成本只算卖出的，不含退货，所以有退货时「数量 × 单位成本」不等于成本；退货多于卖出、净收入为负的月份没有毛利率。</li>
          <li>没有销售的物料（原材料、半成品等）只要这段时间有出入库、或期末有结存就会列出，收入、成本、毛利显示「—」。填了客户或客户组时，只列有销售的物料。</li>
          <li>月底加权价 = 月底结存金额 ÷ 结存数量，全部仓库合并，不含调拨；它是库里货的价格，和「单位成本」（已卖出货的平均成本）不是一个数。结存为 0 时没有加权价，看「最近入库」的单价。</li>
          <li>服务、费用等没有物料编码的行放在「{NO_ITEM}」一行。「近 N 月」从截止月份往前连续数，没有销售的月份留空。「含零价行」选「否」时，不算售价为 0 的行（多为样品、赠品）。</li>
        </ul>
      </details>

      <Card className="p-3.5">
        <form
          className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-9 gap-3 items-end"
          onSubmit={(e) => {
            e.preventDefault()
            void run()
          }}
        >
          <Field label="截止月份"><DatePicker className={inputClass} mode="month" value={form.endMonth} max={thisMonth()} clearable={false} onChange={(v) => set({ endMonth: v })} title="截止月份" aria-label="截止月份" /></Field>
          <Field label="连续月数"><Input inputMode="numeric" maxLength={2} value={form.months} title="从截止月份往前连续几个月，2–36" onChange={(e) => set({ months: e.target.value.replace(/\D/g, '') })} /></Field>
          <Field label="口径"><SelectPicker className={inputClass} value={form.basis} options={BASIS} onChange={(v) => set({ basis: v })} title="口径" aria-label="口径" /></Field>
          <Field label="物料范围"><SelectPicker className={inputClass} value={form.scope} options={SCOPES} onChange={(v) => set({ scope: v })} title="物料范围" aria-label="物料范围" /></Field>
          <Field label="物料"><Input value={form.item} placeholder="编码开头，多个用逗号" title="编码开头匹配，多个用逗号；=开头精确匹配" onChange={(e) => set({ item: e.target.value })} /></Field>
          <Field label="物料组"><SelectPicker className={inputClass} value={form.itemGroup} options={opts.itemGroups} emptyLabel="全部" error={opts.error} onChange={(v) => set({ itemGroup: v })} title="物料组" aria-label="物料组" /></Field>
          <Field label="客户"><Input value={form.customer} placeholder="编码开头，多个用逗号" title="客户编码开头匹配，多个用逗号；=开头精确匹配" onChange={(e) => set({ customer: e.target.value })} /></Field>
          <Field label="客户组"><SelectPicker className={inputClass} value={form.customerGroup} options={opts.customerGroups} emptyLabel="全部" error={opts.error} onChange={(v) => set({ customerGroup: v })} title="客户组" aria-label="客户组" /></Field>
          <Field label="含零价行"><SelectPicker className={inputClass} value={form.zeroPrice} options={YES_NO} onChange={(v) => set({ zeroPrice: v })} title="含零价行（样品、赠品）" aria-label="含零价行" /></Field>
          <div className="col-span-full flex gap-2">
            <Button type="submit" disabled={loading}>{loading ? '查询中…' : '查询'}</Button>
            <Button variant="secondary" onClick={reset}>恢复默认条件</Button>
          </div>
        </form>
      </Card>

      {error && <Notice tone="danger">{error}</Notice>}
      {!data && !error && <EmptyState title={loading ? '查询中…' : '设好条件后点「查询」'} />}
      {data && data.items.length === 0 && <EmptyState title="这段时间没有符合条件的物料" />}

      {data && overall && data.items.length > 0 && (
        <div className={`flex flex-col gap-4 transition-opacity ${loading ? 'opacity-50' : ''}`} aria-busy={loading}>
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2.5">
            {soldCount > 0 && (
              <>
                <KpiCard label={`近${data.months.length}月收入`} value={kpi('收入')} />
                <KpiCard label="成本" value={kpi('成本')} />
                <KpiCard label="毛利" value={kpi('毛利')} />
                <KpiCard label="毛利率" value={kpi('毛利率 %')} />
              </>
            )}
            <KpiCard label="期末结存金额" value={<span className={`text-lg sm:text-[22px] ${stockAmount < 0 ? 'text-danger' : ''}`}>{formatMetric(stockAmount, '收入')}</span>} />
            <KpiCard label={soldCount < data.items.length ? `物料数（没有销售 ${data.items.length - soldCount}）` : '物料数'} value={data.items.length - (hasNoItem ? 1 : 0)} />
          </div>
          {noCostItems > 0 && <Notice tone="warning">{noCostItems} 个物料有缺成本的行，这些物料的成本偏低、毛利偏高，见表格「提示」列。</Notice>}
          {soldCount > 0 && data.empty.length > 0 && <p className="text-xs text-muted">{data.empty.join('、')} 没有销售。</p>}

          {soldCount > 0 && (
            <section>
              <h2 className="font-semibold text-sm text-fg mb-2">
                全部物料汇总 <span className="font-normal text-xs text-muted">与上面的合计同一范围{hasNoItem ? '，含无物料编码的行' : ''}</span>
              </h2>
              <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-3">
                <Card className="p-3 min-w-0">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-1.5 text-[13px] font-semibold text-fg">
                    收入、成本、毛利
                    <span className="flex gap-3 font-normal text-xs text-muted">
                      {overall.amount.map((s) => <span key={s.name} className="inline-flex items-center gap-1"><SlotKey slot={s.slot} />{s.name}</span>)}
                    </span>
                  </div>
                  <MarginLines months={data.months} metric="金额" series={overall.amount} height={220} />
                </Card>
                <Card className="p-3 min-w-0">
                  <div className="mb-1.5 text-[13px] font-semibold text-fg">毛利率</div>
                  <MarginLines months={data.months} metric="毛利率 %" series={overall.pct} height={220} />
                </Card>
              </div>
            </section>
          )}

          <section>
            <h2 className="font-semibold text-sm text-fg mb-2">单品对比</h2>
            <div className="flex flex-wrap gap-2 mb-2">
              {pickedItems.map(({ it, slot }) => (
                <span key={it.code} className="inline-flex items-center gap-1.5 pl-2 pr-0.5 py-0.5 rounded-lg border border-line bg-surface text-[12.5px] text-fg-2" title={fullName(it)}>
                  <SlotKey slot={slot} />
                  <span className="max-w-[11rem] truncate">{it.name || it.code}{it.spec && <span className="text-subtle"> {it.spec}</span>}</span>
                  <button type="button" className="p-1 rounded text-muted hover:text-fg hover:bg-surface-2" aria-label={`从对比图去掉 ${it.code}`} onClick={() => toggle(it.code)}><X className="w-3 h-3" /></button>
                </span>
              ))}
              {pickedItems.length === 0 && <span className="text-xs text-muted">在下面的表格里勾选物料，加入对比。</span>}
            </div>
            {unsoldPicked && <p className="mb-2 text-xs text-muted">没有销售的物料只在「月底加权价」里有线，可在图的左上角切换。</p>}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {([0, 1] as const).filter((k) => k === 0 || soldCount > 0).map((k) => (
                <Card key={k} className="p-3 min-w-0">
                  <div className="w-36 mb-1.5">
                    <SelectPicker
                      className={compactInputClass}
                      value={charts[k]}
                      options={metricOptions}
                      title={`图 ${k + 1} 的指标`}
                      aria-label={`图 ${k + 1} 的指标`}
                      onChange={(v) => {
                        const next: [Metric, Metric] = [...charts]
                        next[k] = v as Metric
                        setCharts(next)
                        save('charts', next)
                      }}
                    />
                  </div>
                  <MarginLines months={data.months} metric={charts[k]} series={compare[k]} />
                </Card>
              ))}
            </div>
          </section>

          <section className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-fg-2">
              月份列显示
              <div className="w-36">
                <SelectPicker
                      className={compactInputClass}
                  value={metric}
                  options={metricOptions}
                  title="月份列显示"
                  aria-label="月份列显示"
                  onChange={(v) => {
                    setMetric(v as Metric)
                    save('metric', v)
                  }}
                />
              </div>
              <span className="text-xs text-muted">
                勾选物料放进上面的对比图（最多 {MAX_PICK} 个），<span className="hidden lg:inline">双击</span><span className="lg:hidden">点</span>一行看这个物料的逐月明细、单据和库存审计。
              </span>
            </div>
            <MarginTable data={data} metric={metric} picked={picked} onToggle={toggle} onOpen={openItem} fs={fs} />
          </section>
        </div>
      )}

      {data && result && opened && <MarginDrawer item={opened} data={data} cond={result.cond} picked={picked.has(opened.code)} onToggle={toggle} onClose={closeItem} frame={fs.frame} />}
    </div>
  )
}
