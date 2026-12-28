/** 单品抽屉「库存审计」：仿 SAP 库存审计报表，按过账日期和仓库逐笔列出库存过账，带累计数量 / 金额 */
import { useEffect, useMemo, useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import { useStore } from '../../store'
import { Button, Field, KpiCard, Notice } from '../../ui'
import { DatePicker, SelectPicker, type PickerOption } from '../../ui/pickers'
import { cn, inputClass } from '../../ui/classes'
import { apiFetch } from '../../utils/api'
import { postDownload } from '../../utils/download'
import { auditBarMax, auditTable, barWidth, formatMetric, monthRange, SLOT_TOKENS, type AuditResult, type AuditRow, type MarginItem } from '../../utils/itemMargin'
import SimpleTable, { type SimpleCol } from './SimpleTable'

/** 一次最多画这么多行，其余点「显示更多」 */
const PAGE = 300

type AuditCol = SimpleCol<AuditRow> & { key: keyof AuditRow; format?: 'number' | 'price' | 'money' }
const text = (key: keyof AuditRow, label: string): AuditCol => ({ key, label, render: (r) => r[key] })
const number = (key: keyof AuditRow, label: string, format: 'number' | 'price' | 'money'): AuditCol => ({
  key,
  label,
  num: true,
  format,
  render: (r) => {
    const v = r[key]
    if (typeof v !== 'number') return ''
    return <span className={v < 0 ? 'text-danger' : undefined}>{formatMetric(v, { number: '数量', price: '单位成本', money: '收入' }[format])}</span>
  },
})
const COLS: AuditCol[] = [
  text('DocDate', '过账日期'),
  text('CreateDate', '系统日期'),
  text('DocType', '单据'),
  text('DocNum', '单号'),
  text('Warehouse', '仓库'),
  text('Party', '业务伙伴 / 生产订单'),
  number('InQty', '入库数量', 'number'),
  number('OutQty', '出库数量', 'number'),
  number('UnitCost', '单位成本', 'price'),
  number('Amount', '交易金额', 'money'),
  number('CumQty', '累计数量', 'number'),
  number('CumAmount', '累计金额', 'money'),
  number('CumPrice', '结存单价', 'price'),
]

/** 这两列画背景条，颜色与抽屉里其他页签的单价、成本一致 */
const BAR_TOKEN: Partial<Record<keyof AuditRow, string>> = { UnitCost: SLOT_TOKENS[0], CumPrice: SLOT_TOKENS[1] }

export default function StockAudit({ item, months }: { item: MarginItem; months: string[] }) {
  const showToast = useStore((s) => s.showToast)
  const roles = useStore((s) => s.user?.roles)
  const canExport = !!roles && (roles.includes('admin') || roles.includes('export-excel'))
  const [cond, setCond] = useState(() => ({ ...monthRange(months), whs: '' }))
  const [data, setData] = useState<AuditResult & { warehouses: PickerOption[] }>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [limit, setLimit] = useState(PAGE)
  const [exporting, setExporting] = useState(false)

  const change = (p: Partial<typeof cond>) => {
    setCond((c) => ({ ...c, ...p }))
    setLoading(true)
    setLimit(PAGE)
  }
  useEffect(() => {
    let live = true
    apiFetch('/item-margin/audit', { method: 'POST', body: JSON.stringify({ ...cond, itemCode: item.code }) })
      .then((d) => {
        if (!live) return
        setData(d)
        setError('')
      })
      .catch((err: Error) => live && setError(err.message))
      .finally(() => live && setLoading(false))
    return () => {
      live = false
    }
  }, [cond, item.code])

  const rows = useMemo(() => (data ? auditTable(data) : []), [data])
  const cols = useMemo(() => {
    const max = auditBarMax(rows)
    return COLS.map((c): AuditCol => {
      const token = BAR_TOKEN[c.key]
      return token ? { ...c, bar: (r) => ({ pct: barWidth(r[c.key] as number | null, max), token }) } : c
    })
  }, [rows])
  const doExport = async () => {
    setExporting(true)
    try {
      const title = `库存审计 ${item.code} ${cond.from}至${cond.to}${cond.whs ? ` 仓库${cond.whs}` : ''}`
      await postDownload('/item-margin/export', { title, columns: COLS.map((c) => ({ column: c.key, label: c.label, format: c.format })), rows }, `${title}.xlsx`)
      showToast('导出成功')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导出失败')
    } finally {
      setExporting(false)
    }
  }

  const red = (v: number, s: string) => (v < 0 ? <span className="text-danger">{s}</span> : s)
  const qty = (v: number) => red(v, formatMetric(v, '数量'))
  const money = (v: number, label = '金额') => <>{label} {red(v, formatMetric(v, '收入'))}</>
  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-[1fr_1fr_1fr_auto] gap-2.5 items-end">
        <Field label="过账日期从"><DatePicker className={inputClass} value={cond.from} max={cond.to} clearable={false} onChange={(v) => change({ from: v })} title="过账日期从" aria-label="过账日期从" /></Field>
        <Field label="到"><DatePicker className={inputClass} value={cond.to} min={cond.from} clearable={false} onChange={(v) => change({ to: v })} title="过账日期到" aria-label="过账日期到" /></Field>
        <Field label="仓库"><SelectPicker className={inputClass} value={cond.whs} options={data?.warehouses ?? []} emptyLabel="全部仓库" onChange={(v) => change({ whs: v })} title="仓库" aria-label="仓库" /></Field>
        {canExport && (
          <Button variant="secondary" disabled={exporting || loading || !!error || !rows.length} icon={<Download className="w-3.5 h-3.5" />} onClick={() => void doExport()}>
            {exporting ? '导出中…' : '导出 Excel'}
          </Button>
        )}
      </div>
      {error ? (
        <Notice tone="danger">{error}</Notice>
      ) : !data ? (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-subtle"><Loader2 className="w-4 h-4 animate-spin" />加载中…</div>
      ) : (
        <div className={cn('flex flex-col gap-2.5 transition-opacity', loading && 'opacity-50')} aria-busy={loading}>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <KpiCard label="期初结存" value={qty(data.open.CumQty)} unit={item.uom} delta={money(data.open.CumAmount)} />
            <KpiCard label="入库" value={qty(data.inQty)} unit={item.uom} />
            <KpiCard label="出库" value={qty(data.outQty)} unit={item.uom} delta={money(data.amount, '期间交易金额')} />
            <KpiCard label="期末结存" value={qty(data.close.CumQty)} unit={item.uom} delta={money(data.close.CumAmount)} />
          </div>
          <p className="text-xs text-muted">
            共 {data.rows.length} 笔，直接取 SAP 库存流水，按过账日期排，不受客户、口径条件影响。含仓库间调拨：看全部仓库时一出一入抵消。结存单价 = 累计金额 ÷ 累计数量。
          </p>
          <SimpleTable
            cols={cols}
            rows={rows.slice(0, limit)}
            empty="这个物料没有库存流水（服务或不管库存的物料），或所选仓库没有过账"
            maxHeight="max-h-[65vh]"
            rowClass={(r) => (r.edge ? 'font-semibold [&>td]:bg-surface-2' : '')}
          />
          {rows.length > limit && (
            <button type="button" className="self-start text-[13px] text-primary hover:underline" onClick={() => setLimit((n) => n + PAGE)}>
              还有 {rows.length - limit} 行，显示更多（上方合计已包含全部）
            </button>
          )}
        </div>
      )}
    </>
  )
}
