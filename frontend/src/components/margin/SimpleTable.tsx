/** 抽屉里的只读小表：第一列与表头固定 */
import type { CSSProperties, ReactNode } from 'react'
import { tv } from '../../theme'
import { cn, tableClass } from '../../ui/classes'

export interface CellBar {
  pct: number
  token: string
}

function barStyle(bar: CellBar | null | undefined): CSSProperties | undefined {
  if (!bar?.pct) return undefined
  const color = tv(bar.token, 0.24)
  return { backgroundImage: `linear-gradient(${color}, ${color})`, backgroundSize: `calc((100% - 6px) * ${bar.pct / 100}) calc(100% - 6px)`, backgroundPosition: 'left center', backgroundRepeat: 'no-repeat' }
}

export interface SimpleCol<T> {
  key: string
  label: string
  num?: boolean
  render: (row: T) => ReactNode
  /** 单元格背景条：pct = 长度 %，token = 颜色变量名 */
  bar?: (row: T) => CellBar | null
}

export default function SimpleTable<T>({ cols, rows, empty, rowClass, maxHeight }: { cols: SimpleCol<T>[]; rows: T[]; empty: string; rowClass?: (row: T) => string; maxHeight?: string }) {
  if (!rows.length) return <div className="py-8 text-center text-sm text-subtle">{empty}</div>
  return (
    <div className={cn('overflow-auto rounded-lg border border-line', maxHeight)}>
      <table className={cn(tableClass, 'text-[13px]')}>
        <thead>
          <tr>
            {cols.map((c, i) => (
              <th key={c.key} className={cn('sticky top-0 z-[1] bg-surface-2 border-b border-line px-2.5 py-2 text-xs font-medium text-muted whitespace-nowrap', c.num ? 'text-right' : 'text-left', i === 0 && 'left-0 z-[2]')}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} className={rowClass?.(r)}>
              {cols.map((c, i) => (
                <td key={c.key} style={barStyle(c.bar?.(r))} className={cn('border-b border-line px-2.5 py-1.5 whitespace-nowrap text-fg-2', c.num && 'text-right num', i === 0 && 'sticky left-0 bg-surface')}>
                  {c.render(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
