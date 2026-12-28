/**
 * 表格的「列表」样式（encoding.list）：每行一条 = 标题（下面可带一行小字，如规格）+ 副标题 + 几个关键数 + 等级标记，用作看板左侧的选择列表。
 * 上方分类页签按等级列分组（默认停在第一个有数据的分类）+ 单个等级筛选（再点一次取消）+ 搜索框；搜索时在全部行里找，不受筛选限制。
 * 每列可再筛选（表头点列名；窄了没有表头，改为一排按钮），与分类 / 搜索叠加。
 * 够宽时一条一行（带表头），窄了改成多行。
 * 还没选中任何一条时自动选当前分类的第一条（auto = true，手机上不因此跳进明细）。
 */
import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { formatValue, type BiColumnSemantic, type BiListDef, type BiListTone } from '../../utils/bi'
import { applyColumnFilters, filterRows, isColumnFilterOn, listFilters, type ColumnFilterValue, type ListGroup } from '../../utils/biTable'
import type { BiRow } from '../../utils/biOption'
import ColumnFilter from './ColumnFilter'
import { useWidth } from '../../hooks/useWidth'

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
/** 列表达到这个宽度时一条一行 */
const ONE_LINE_MIN_W = 420
/** 一列按内容估的宽度（px，约 12px 字号：中文 12、其余 6.8），把余下的宽度都留给标题 */
const fitWidth = (texts: string[]) => `${Math.min(110, Math.ceil(Math.max(24, ...texts.map((t) => [...t].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 12 : 6.8), 0)))) + 2)}px`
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
  const { groups, levels } = listFilters(rows, list)
  const group = [...groups, ...levels].find((g) => g.label === picked) ?? groups.find((g) => g.rows.length > 0)
  const base = search.trim() ? filterRows(rows, Object.keys(rows[0] || {}).map((column) => ({ column })), search, {}) : (group?.rows ?? rows)
  const [colFilters, setColFilters] = useState<Record<string, ColumnFilterValue>>({})
  const shown = applyColumnFilters(base, colFilters, semantics)
  const colFiltered = Object.values(colFilters).some(isColumnFilterOn)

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
  const noteOf = (r: BiRow) => (list.note ? text(r[list.note]) : '')
  const subtitle = current ? [list.subtitle && text(current[list.subtitle]), noteOf(current)].filter(Boolean).join(' · ') : ''
  useEffect(() => {
    selection?.onInfo?.(title || subtitle ? { title, subtitle } : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, subtitle])

  const { ref, width } = useWidth()
  const oneLine = width >= ONE_LINE_MIN_W
  const metrics = (list.metrics ?? []).map((m) => {
    const sem = semantics.find((x) => x.column === m.column)
    return {
      column: m.column,
      fixedUnit: m.unit,
      label: m.label || sem?.label || m.column,
      value: (r: BiRow) => formatValue(r[m.column], { format: sem?.format, scale: sem?.scale }),
      unit: (r: BiRow) => (r[m.column] == null ? '' : m.unit || (m.unitColumn ? text(r[m.unitColumn]) : '')),
    }
  })
  const labelOf = (c?: string) => semantics.find((x) => x.column === c)?.label || c
  // 按全部行估宽，切换筛选时列不跳动
  const columns = [
    ...(list.level ? [fitWidth(['状态  ', ...rows.map((r) => `${levelOf(r)} `)])] : []),
    'minmax(0,1fr)',
    ...(list.subtitle ? [fitWidth([`${labelOf(list.subtitle)}  `, ...rows.map((r) => text(r[list.subtitle!]))])] : []),
    ...metrics.map((m) => fitWidth([`${m.label}  `, ...rows.map((r) => `${m.value(r)} ${m.unit(r)}`)])),
  ].join(' ')

  const setColFilter = (column: string) => (v: ColumnFilterValue) => setColFilters((f) => ({ ...f, [column]: v }))
  const filterOf = (column: string) => ({ value: colFilters[column], onChange: setColFilter(column) })
  // 状态只列当前分类里有的；已勾选的始终保留，方便取消
  const levelCount = new Map((list.level ? colFilters[list.level]?.values ?? [] : []).map((v) => [v, 0]))
  if (list.level) for (const r of base) levelCount.set(levelOf(r), (levelCount.get(levelOf(r)) ?? 0) + 1)
  const headers = (
    <>
      {list.level && <ColumnFilter label="状态" kind="values" options={[...levelCount].map(([value, count]) => ({ value, count }))} {...filterOf(list.level)} />}
      <ColumnFilter label={labelOf(list.title) ?? ''} kind="text" {...filterOf(list.title)} />
      {list.subtitle && <ColumnFilter label={labelOf(list.subtitle) ?? ''} kind="text" {...filterOf(list.subtitle)} />}
      {metrics.map((m) => <ColumnFilter key={m.column} label={m.label} kind="number" unit={m.fixedUnit} className="justify-end" {...filterOf(m.column)} />)}
    </>
  )

  const chip = (g: ListGroup, isLevel: boolean) => {
    const on = !search.trim() && g.label === group?.label
    return (
      <button
        key={g.label}
        type="button"
        aria-pressed={on}
        onClick={() => {
          setPicked(isLevel && on ? null : g.label)
          setSearch('')
          // 换了分类，原来勾的状态多半对不上，清掉；其它列的条件保留
          if (list.level) setColFilter(list.level)({})
        }}
        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[12px] whitespace-nowrap transition-colors ${on ? 'bg-primary text-primary-fg font-medium' : 'bg-surface-2 text-muted hover:text-fg'}`}
      >
        {isLevel && <span className={`w-2 h-2 rounded-full ${DOT[list.tones?.[g.label] ?? 'muted']}`} aria-hidden />}
        {g.label} <span className="num">{g.rows.length}</span>
      </button>
    )
  }

  return (
    <div ref={ref} className="flex flex-col gap-2 min-h-0" style={{ maxHeight: height }}>
      {groups.length > 0 && (
        <div role="group" aria-label="分类" className="flex flex-wrap gap-1.5 shrink-0">
          {groups.map((g) => chip(g, false))}
        </div>
      )}
      {levels.length > 0 && (
        <div role="group" aria-label={labelOf(list.level)} className="flex flex-wrap gap-1.5 shrink-0">
          {levels.map((g) => chip(g, true))}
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
      {!oneLine && rows.length > 0 && <div role="group" aria-label="按列筛选" className="flex flex-wrap gap-x-4 gap-y-1 shrink-0 px-1 text-[12px] leading-7 text-muted">{headers}</div>}
      <ul className="min-h-0 overflow-y-auto border border-line rounded-lg divide-y divide-line" aria-label="列表">
        {oneLine && rows.length > 0 && (
          <li className="sticky top-0 z-[1] grid gap-x-2 pl-[15px] pr-3 py-1.5 bg-surface-2 text-[11.5px] text-muted" style={{ gridTemplateColumns: columns }}>
            {headers}
          </li>
        )}
        {shown.length === 0 && <li className="text-[12px] text-subtle py-8 text-center">{colFiltered && base.length > 0 ? '没有符合列筛选条件的' : search.trim() ? `没有找到「${search.trim()}」` : '这一类暂时没有'}</li>}
        {shown.map((r, i) => {
          const key = keyOf(r)
          const on = !!key && key === selection?.value
          const level = levelOf(r)
          const tone = list.tones?.[level] ?? 'muted'
          const name = text(r[list.title]) || key
          const note = noteOf(r) && <span className="block truncate text-[11px] leading-4 font-normal text-subtle" title={noteOf(r)}>{noteOf(r)}</span>
          const tag = level && <span className={`shrink-0 justify-self-start px-1.5 py-0.5 rounded text-[10.5px] whitespace-nowrap ${TAG[tone]}`}>{level}</span>
          return (
            <li key={key || i}>
              <button
                type="button"
                aria-current={on || undefined}
                disabled={!selection}
                onClick={() => key && selection?.onSelect(key)}
                style={oneLine ? { gridTemplateColumns: columns } : undefined}
                className={`w-full text-left px-3 border-l-[3px] transition-colors ${oneLine ? 'grid items-center gap-x-2 py-2' : 'py-2.5'} ${on ? 'bg-primary-soft border-primary' : 'border-transparent hover:bg-surface-2'}`}
              >
                {oneLine ? (
                  <>
                    {list.level && (tag || <span />)}
                    <span className="min-w-0">
                      <span className="line-clamp-2 break-words text-[13px] leading-snug font-medium text-fg" title={name}>{name}</span>
                      {note}
                    </span>
                    {list.subtitle && <span className="truncate text-[11.5px] text-subtle" title={text(r[list.subtitle])}>{text(r[list.subtitle])}</span>}
                    {metrics.map((m) => (
                      <span key={m.column} className="text-right text-[12px] text-muted whitespace-nowrap truncate" title={`${m.label} ${m.value(r)} ${m.unit(r)}`.trim()}>
                        <b className="num font-semibold text-fg-2">{m.value(r)}</b> {m.unit(r)}
                      </span>
                    ))}
                  </>
                ) : (
                  <>
                    <span className="flex items-center gap-2">
                      {level && <span className={`w-2 h-2 rounded-full shrink-0 ${DOT[tone]}`} aria-hidden />}
                      <span className="flex-1 min-w-0 line-clamp-2 break-words text-[13px] leading-snug font-medium text-fg" title={name}>{name}</span>
                      {tag}
                    </span>
                    {note}
                    {list.subtitle && <span className="block mt-0.5 text-[11.5px] text-subtle truncate">{text(r[list.subtitle])}</span>}
                    {metrics.length > 0 && (
                      <span className="flex flex-wrap gap-x-3 mt-1 text-[12px] text-muted">
                        {metrics.map((m) => (
                          <span key={m.column}>
                            {m.label} <b className="num font-semibold text-fg-2">{m.value(r)}</b> {m.unit(r)}
                          </span>
                        ))}
                      </span>
                    )}
                  </>
                )}
              </button>
            </li>
          )
        })}
      </ul>
      {colFiltered && (
        <p className="flex items-center justify-between shrink-0 px-1 text-[12px] text-muted">
          <span>
            列筛选后 <b className="num font-semibold text-fg-2">{shown.length}</b> / <span className="num">{base.length}</span> 条
          </span>
          <button type="button" className="text-primary" onClick={() => setColFilters({})}>清除列筛选</button>
        </p>
      )}
    </div>
  )
}
