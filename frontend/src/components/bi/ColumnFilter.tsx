/**
 * 列表表头的单列筛选：点列名弹出（PC 浮层 / 手机底部面板），输入即生效。
 * text = 包含文字；number = 从～到（按显示的数）；values = 勾选几个值。
 */
import { useState } from 'react'
import { Check, Filter } from 'lucide-react'
import { PickerPopup } from '../../ui/pickers'
import { cn } from '../../ui/classes'
import { isColumnFilterOn, type ColumnFilterValue } from '../../utils/biTable'

const INPUT = 'h-9 w-full min-w-0 rounded-lg border border-line bg-surface px-2.5 text-[13px] text-fg placeholder:text-subtle focus:border-primary focus:outline-none'

export default function ColumnFilter({
  label,
  kind,
  unit,
  options = [],
  value = {},
  onChange,
  className,
}: {
  label: string
  kind: 'text' | 'number' | 'values'
  unit?: string
  options?: { value: string; count: number }[]
  value?: ColumnFilterValue
  onChange: (v: ColumnFilterValue) => void
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const on = isColumnFilterOn(value)
  const picked = value.values ?? []
  const close = () => setOpen(false)
  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') close()
  }
  return (
    <>
      <button
        ref={setAnchor}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`按${label}筛选${on ? '（已筛选）' : ''}`}
        onClick={() => setOpen((v) => !v)}
        className={cn('inline-flex min-w-0 items-center gap-0.5 whitespace-nowrap hover:text-fg', on && 'font-medium text-primary', className)}
      >
        <span className="truncate">{label}</span>
        <Filter className={cn('h-2.5 w-2.5 shrink-0', on && 'fill-current')} aria-hidden />
      </button>
      {open && (
        <PickerPopup
          anchor={anchor}
          onClose={close}
          title={`按${label}筛选`}
          minWidth={220}
          footer={
            <>
              <button type="button" className="px-1 py-1 text-sm text-muted hover:text-fg disabled:opacity-50" disabled={!on} onClick={() => onChange({})}>
                清除
              </button>
              <button type="button" className="px-1 py-1 text-sm font-medium text-primary" onClick={close}>
                完成
              </button>
            </>
          }
        >
          {kind === 'values' ? (
            <ul className="min-h-0 flex-1 overflow-y-auto p-1">
              {options.map((o) => {
                const checked = picked.includes(o.value)
                return (
                  <li key={o.value}>
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      onClick={() => onChange({ values: checked ? picked.filter((v) => v !== o.value) : [...picked, o.value] })}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-2.5 text-left text-[13px] text-fg-2 hover:bg-surface-2 lg:py-1.5"
                    >
                      <span className={cn('flex h-4 w-4 shrink-0 items-center justify-center rounded border', checked ? 'border-primary bg-primary text-primary-fg' : 'border-line-strong')}>
                        {checked && <Check className="h-3 w-3" aria-hidden />}
                      </span>
                      <span className="flex-1">{o.value || '（空）'}</span>
                      <span className="num text-[12px] text-subtle">{o.count}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : kind === 'number' ? (
            <div className="flex items-center gap-1.5 p-2.5 text-[12px] text-muted">
              <input autoFocus type="number" inputMode="decimal" className={INPUT} placeholder="最小" aria-label={`${label}最小`} value={value.min ?? ''} onChange={(e) => onChange({ ...value, min: e.target.value })} onKeyDown={onEnter} />
              ～
              <input type="number" inputMode="decimal" className={INPUT} placeholder="最大" aria-label={`${label}最大`} value={value.max ?? ''} onChange={(e) => onChange({ ...value, max: e.target.value })} onKeyDown={onEnter} />
              {unit}
            </div>
          ) : (
            <div className="p-2.5">
              <input autoFocus className={INPUT} placeholder={`${label}包含…`} aria-label={`${label}包含`} value={value.text ?? ''} onChange={(e) => onChange({ text: e.target.value })} onKeyDown={onEnter} />
            </div>
          )}
        </PickerPopup>
      )}
    </>
  )
}
