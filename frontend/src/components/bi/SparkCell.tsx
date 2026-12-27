/** 表格行内迷你走势（列格式 spark）：没有数的位置断开，最后一个有数的点标出来 */
import { formatValue, parseSpark, sparkSegments } from '../../utils/bi'

const W = 92
const H = 22

export default function SparkCell({ value, names }: { value: unknown; /** 各点的名称（如月份） */ names?: string[] }) {
  const vals = parseSpark(value)
  const segments = sparkSegments(vals, W, H)
  if (segments.length === 0) return <span className="text-subtle">—</span>
  const last = segments[segments.length - 1]
  const end = last[last.length - 1]
  const text = vals.map((v, i) => `${names?.[i] ?? `第 ${i + 1} 个`}：${v == null ? '—' : formatValue(v)}`).join('\n')
  return (
    <span title={text} className="inline-block align-middle text-primary">
      <svg width={W} height={H} role="img" aria-label={`走势 ${text.replace(/\n/g, '，')}`}>
        {segments.map((s, i) =>
          s.length > 1 ? (
            <path key={i} d={s.map((p, k) => `${k ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('')} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
          ) : (
            <circle key={i} cx={s[0].x} cy={s[0].y} r={1.5} fill="currentColor" />
          ),
        )}
        <circle cx={end.x} cy={end.y} r={2.5} fill="currentColor" />
      </svg>
    </span>
  )
}
