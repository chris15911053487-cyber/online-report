import type { CSSProperties } from 'react'
import { tv } from '../theme'

/** 单元格背景条：pct = 长度 %，token = 颜色变量名；数字照常靠右，不占额外宽度 */
export interface CellBar {
  pct: number
  token: string
}

export function cellBarStyle(bar: CellBar | null | undefined): CSSProperties | undefined {
  if (!bar?.pct) return undefined
  const color = tv(bar.token, 0.24)
  return { backgroundImage: `linear-gradient(${color}, ${color})`, backgroundSize: `calc((100% - 6px) * ${bar.pct / 100}) calc(100% - 6px)`, backgroundPosition: 'left center', backgroundRepeat: 'no-repeat' }
}
