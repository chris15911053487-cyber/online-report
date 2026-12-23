/**
 * 表格的「列表」样式（encoding.list）：每行一条 = 标题 + 副标题 + 几个关键数 + 等级标记，用作看板左侧的选择列表。
 * 上方分类页签按等级列分组（默认停在第一个有数据的分类）+ 搜索框；搜索时在全部行里找，不受分类限制。
 * 还没选中任何一条时自动选当前分类的第一条（auto = true，手机上不因此跳进明细）。
 */
import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { formatValue, type BiColumnSemantic, type BiListDef, type BiListTone } from '../../utils/bi'
import { filterRows } from '../../utils/biTable'
import type { BiRow } from '../../utils/biOption'

export interface BiSelection {
  value: string
  onSelect: (value: string, auto?: boolean) => void
  /** 选中行的标题 / 副标题（明细区抬头用） */
  onInfo?: (info: { title: string; subtitle: string } | null) => void
}

const DOT: Record<BiListTone, string> = { danger: 'bg-danger', warning: 'bg-warning', success: 'bg-success', muted: 'bg-line-strong' }
const TAG: Record<BiListTone, string> = {
  danger: 'bg-danger-soft text-danger',
  warning: 'bg-warning-soft text-warning',
  success: 'bg-success-soft text-success',
  muted: 'bg-surface-2 text-muted',
}
const ALL = '全部'
const text = (v: unknown) => (v == null ? '' : String(v))

export default function BiListView({
  rows,
  list,
  valueColumn,
  selection,
  semantics = [],
  height,
}: {
  rows: BiRow[]
  list: BiListDef
  valueColumn?: string
  selection?: BiSelection
  semantics?: BiColumnSemantic[]
  height: number | string
}) {
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const levelOf = (r: BiRow) => (list.level ? text(r[list.level]) : '')
  const groups = list.level && list.groups?.length
    ? [...list.groups.map((g) => ({ label: g.label, rows: rows.filter((r) => g.values.includes(levelOf(r))) })), { label: ALL, rows }]
    : []
  const group = groups.find((g) => g.label === picked) ?? groups.find((g) => g.rows.length > 0)
  const shown = search.trim() ? filterRows(rows, Object.keys(rows[0] || {}).map((column) => ({ column })), search, {}) : (group?.rows ?? rows)

  const keyOf = (r?: BiRow) => (r && valueColumn ? text(r[valueColumn]) : '')
  const current = selection?.value ? rows.find((r) => keyOf(r) === selection.value) : undefined
  const firstKey = keyOf(shown[0])
  const needsPick = !!selection && !selection.value && !!firstKey
  useEffect(() => {
    if (needsPick) selection?.onSelect(firstKey, true)
    // 只在「没有选中」时执行一次；selection 每次渲染新建，不作依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsPick, firstKey])
  const title = current ? text(current[list.title]) : ''
  const subtitle = current && list.subtitle ? text(current[list.subtitle]) : ''
  useEffect(() => {
    selection?.onInfo?.(title || subtitle ? { title, subtitle } : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, subtitle])

  return (
    <div className="flex flex-col gap-2 min-h-0" style={{ maxHeight: height }}>
      {groups.length > 0 && (
        <div role="tablist" aria-label="分类" className="flex flex-wrap gap-1.5 shrink-0">
          {groups.map((g) => {
            const on = !search.trim() && g.label === group?.label
            return (
              <button
                key={g.label}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => {
                  setPicked(g.label)
                  setSearch('')
                }}
                className={`px-2.5 py-1 rounded-full text-[12px] whitespace-nowrap transition-colors ${on ? 'bg-primary text-primary-fg font-medium' : 'bg-surface-2 text-muted hover:text-fg'}`}
              >
                {g.label} <span className="num">{g.rows.length}</span>
              </button>
            )
          })}
        </div>
      )}
      <label className="relative shrink-0">
        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-subtle" aria-hidden />
        <input
          type="search"
          className="w-full h-9 pl-8 pr-2.5 rounded-lg border border-line bg-surface text-[13px] text-fg focus:outline-none focus:border-primary"
          placeholder={`在全部 ${rows.length} 条里搜索`}
          aria-label="搜索列表"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>
      <ul className="min-h-0 overflow-y-auto border border-line rounded-lg divide-y divide-line" aria-label="列表">
        {shown.length === 0 && <li className="text-[12px] text-subtle py-8 text-center">{search.trim() ? `没有找到「${search.trim()}」` : '这一类暂时没有'}</li>}
        {shown.map((r, i) => {
          const key = keyOf(r)
          const on = !!key && key === selection?.value
          const level = levelOf(r)
          const tone = list.tones?.[level] ?? 'muted'
          return (
            <li key={key || i}>
              <button
                type="button"
                aria-current={on || undefined}
                disabled={!selection}
                onClick={() => key && selection?.onSelect(key)}
                className={`w-full text-left px-3 py-2.5 border-l-[3px] transition-colors ${on ? 'bg-primary-soft border-primary' : 'border-transparent hover:bg-surface-2'}`}
              >
                <span className="flex items-center gap-2">
                  {level && <span className={`w-2 h-2 rounded-full shrink-0 ${DOT[tone]}`} aria-hidden />}
                  <span className="flex-1 min-w-0 truncate text-[13px] font-medium text-fg" title={text(r[list.title])}>
                    {text(r[list.title]) || key}
                  </span>
                  {level && <span className={`shrink-0 px-1.5 py-0.5 rounded text-[10.5px] ${TAG[tone]}`}>{level}</span>}
                </span>
                {list.subtitle && <span className="block mt-0.5 text-[11.5px] text-subtle truncate">{text(r[list.subtitle])}</span>}
                {!!list.metrics?.length && (
                  <span className="flex flex-wrap gap-x-3 mt-1 text-[12px] text-muted">
                    {list.metrics.map((m) => {
                      const s = semantics.find((x) => x.column === m.column)
                      const unit = m.unit || (m.unitColumn ? text(r[m.unitColumn]) : '')
                      const v = formatValue(r[m.column], { format: s?.format, scale: s?.scale })
                      return (
                        <span key={m.column}>
                          {m.label || s?.label || m.column} <b className="num font-semibold text-fg-2">{v}</b>
                          {unit && r[m.column] != null && ` ${unit}`}
                        </span>
                      )
                    })}
                  </span>
                )}
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
