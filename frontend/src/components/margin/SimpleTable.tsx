/** 抽屉里的只读小表：第一列与表头固定 */
import type { ReactNode } from 'react'
import { cn, tableClass } from '../../ui/classes'
import { cellBarStyle, type CellBar } from '../../utils/cellBar'

export interface SimpleCol<T> {
  key: string
  label: string
  num?: boolean
  render: (row: T) => ReactNode
  /** 单元格背景条：pct = 长度 %，token = 颜色变量名 */
  bar?: (row: T) => CellBar | null
}

export default function SimpleTable<T>({ cols, rows, empty, rowClass, maxHeight, foot }: { cols: SimpleCol<T>[]; rows: T[]; empty: string; rowClass?: (row: T) => string; maxHeight?: string; /** 底部小计 / 合计行，固定在表格底部 */ foot?: T[] }) {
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
                <td key={c.key} style={cellBarStyle(c.bar?.(r))} className={cn('border-b border-line px-2.5 py-1.5 whitespace-nowrap text-fg-2', c.num && 'text-right num', i === 0 && 'sticky left-0 bg-surface')}>
                  {c.render(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {!!foot?.length && (
          <tfoot className="sticky bottom-0 z-[2]">
            {foot.map((r, ri) => (
              <tr key={ri}>
                {cols.map((c, i) => (
                  <td key={c.key} className={cn('border-t border-line bg-surface-2 px-2.5 py-1.5 whitespace-nowrap text-fg', c.num && 'text-right num', i === 0 && 'sticky left-0', ri === foot.length - 1 && 'font-semibold')}>
                    {c.render(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tfoot>
        )}
      </table>
    </div>
  )
}
