/** 单品毛利主表的迷你走势，以及整张表共用的一个悬停提示（逐月列出数值，高亮鼠标所在的月份） */
import { memo, useEffect, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '../../ui/classes'
import { formatMetric, sparkOf } from '../../utils/itemMargin'

const W = 92
const H = 20

export const MarginSpark = memo(function MarginSpark({ code, metric, vals }: { code: string; metric: string; vals: (number | null)[] }) {
  const segs = sparkOf(vals, metric, W, H)
  if (!segs.length) return <span className="text-subtle">—</span>
  const tail = segs[segs.length - 1]
  const end = tail[tail.length - 1]
  return (
    <svg width={W} height={H} role="img" aria-label={`${metric}走势`} data-spark={metric} data-code={code} className="block text-muted">
      {/* 透明底：空白处也能触发提示 */}
      <rect width={W} height={H} fill="transparent" />
      {segs.map((s, i) =>
        s.length > 1 ? (
          <path key={i} d={s.map((p, k) => `${k ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('')} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
        ) : (
          <circle key={i} cx={s[0].x} cy={s[0].y} r={1.5} fill="currentColor" />
        ),
      )}
      <circle cx={end.x} cy={end.y} r={3} className="fill-primary" />
    </svg>
  )
})

interface Tip {
  x: number
  y: number
  metric: string
  vals: (number | null)[]
  at: number
}

export function SparkTip({ host, months, valuesOf }: { host: RefObject<HTMLElement | null>; months: string[]; valuesOf: (code: string, metric: string) => (number | null)[] }) {
  const [tip, setTip] = useState<Tip | null>(null)
  useEffect(() => {
    const el = host.current
    if (!el) return
    const hide = () => setTip(null)
    const move = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      const sp = (e.target as Element).closest<SVGElement>('[data-spark]')
      if (!sp) return hide()
      const { spark = '', code = '' } = sp.dataset
      const r = sp.getBoundingClientRect()
      const n = months.length
      const at = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left - 4) / (r.width - 8)) * (n - 1))))
      setTip({ x: e.clientX, y: e.clientY, metric: spark, vals: valuesOf(code, spark), at })
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerleave', hide)
    el.addEventListener('scroll', hide, true)
    return () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerleave', hide)
      el.removeEventListener('scroll', hide, true)
    }
  }, [host, months, valuesOf])
  if (!tip) return null
  // 月份多时分栏，提示框不超出屏幕
  const cols = Math.ceil(months.length / 12)
  const w = 180 * cols
  const h = 36 + Math.min(12, months.length) * 20
  return createPortal(
    <div
      className="fixed z-[120] pointer-events-none rounded-lg border border-line bg-surface shadow-lg px-2 py-1.5 text-xs"
      style={{ width: w, left: Math.max(4, Math.min(window.innerWidth - w - 4, tip.x + 14)), top: Math.max(4, Math.min(window.innerHeight - h - 4, tip.y + 14)) }}
    >
      <div className="px-1 mb-0.5 text-muted">{tip.metric}</div>
      <div style={{ columnCount: cols, columnGap: 8 }}>
        {months.map((m, i) => (
          <div key={m} className={cn('flex justify-between gap-3 px-1 leading-5 rounded', i === tip.at && 'bg-surface-3')}>
            <span className="text-muted num">{m}</span>
            <b className="font-semibold text-fg num">{formatMetric(tip.vals[i], tip.metric)}</b>
          </div>
        ))}
      </div>
    </div>,
    document.body,
  )
}
