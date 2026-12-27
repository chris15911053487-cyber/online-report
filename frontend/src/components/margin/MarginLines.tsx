/** 单品毛利分析的折线图（ECharts）与图例小标：颜色 + 形状跟着序号（slot）走 */
import { useMemo } from 'react'
import { useIsPc } from '../../hooks/useMediaQuery'
import { tv } from '../../theme'
import { lineOption, SLOT_TOKENS, type LineSeries } from '../../utils/itemMargin'
import BiChart from '../bi/BiChart'

const poly = (pts: [number, number][]) => pts.map(([x, y]) => `${11 + x * 4},${6 + y * 4}`).join(' ')
const SHAPES: ([number, number][] | null)[] = [
  null,
  [[-0.9, -0.9], [0.9, -0.9], [0.9, 0.9], [-0.9, 0.9]],
  [[0, -1.2], [1.1, 0.8], [-1.1, 0.8]],
  [[0, -1.3], [1.3, 0], [0, 1.3], [-1.3, 0]],
  [[0, 1.2], [1.1, -0.8], [-1.1, -0.8]],
  [[0, -1.2], [1.05, -0.6], [1.05, 0.6], [0, 1.2], [-1.05, 0.6], [-1.05, -0.6]],
]

export function SlotKey({ slot }: { slot: number }) {
  const color = tv(SLOT_TOKENS[slot])
  const shape = SHAPES[slot]
  return (
    <svg width={22} height={12} aria-hidden className="shrink-0">
      <line x1={0} x2={22} y1={6} y2={6} stroke={color} strokeWidth={2} />
      {shape ? <polygon points={poly(shape)} fill={color} /> : <circle cx={11} cy={6} r={4} fill={color} />}
    </svg>
  )
}

export default function MarginLines({ months, metric, series, height = 240 }: { months: string[]; metric: string; series: LineSeries[]; height?: number }) {
  const isPc = useIsPc()
  const option = useMemo(() => lineOption({ months, metric, series, height, endLabels: isPc }), [months, metric, series, height, isPc])
  if (!option) return <div className="flex items-center justify-center text-sm text-subtle" style={{ height }}>这个指标没有数据</div>
  return <BiChart option={option} height={height} ariaLabel={`${metric}，${months[0]} 到 ${months[months.length - 1]}`} />
}
