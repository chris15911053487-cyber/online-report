/**
 * 看板卡片：自己取数（POST /bi/query，走服务端缓存），按类型渲染 KPI / 图表 / 表格。
 * 下钻：配成「卡片内」的一级在卡片里切换（面包屑返回）；配成「明细面板」的一级交给上层打开面板（onOpenPanel），
 * 面板开着时卡片上高亮来源项（selectedRow）。点中元素时把 BiPick 交给上层（显示点击浮层）；
 * 按住 Ctrl / ⌘ 点击直接在新标签页打开下一级（onOpenTab）。
 * 图表 / 表格卡片可单独全屏：同一个卡片原地铺满视口（不卸载，保留下钻），Esc 退出。
 * 手机上由看板接管全屏（onRequestFullscreen → LandscapeViewer 横屏、左右滑动切换），查看器里的卡片为嵌入模式（embedded）。
 */
import { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Info, Maximize2, Minimize2, RotateCw, Search } from 'lucide-react'
import { usePageFullscreen } from '../../hooks/usePageFullscreen'
import { BI_CARD_HEIGHT, cellFormat, changeRatio, columnHeader, dataBarScale, fillPlaceholders, formatValue, isChartType, toNumber, withColumnSemantics, type BiCard, type BiColumnDef, type BiColumnSemantic, type BiFilterValues, type BiQueryMeta, type BiTrend, hhmm, resolveColumnLabels } from '../../utils/bi'
import { cellBarStyle } from '../../utils/cellBar'
import { barWidth, SLOT_TOKENS } from '../../utils/itemMargin'
import { filterRows, missingCount, summableColumns, sumColumns } from '../../utils/biTable'
import { buildChartModel, columnLabel, highlightPoint, sameRow, type BiRow } from '../../utils/biOption'
import { canDrillFrom, levelView, nextDrillLabel, nextOpensInPanel, popDrillTo, pushDrill, rootStack, type DrillFrame } from '../../utils/biDrill'
import type { BiPick } from '../../utils/biContext'
import BiChart from './BiChart'
import SparkCell from './SparkCell'
import BiListView, { type BiSelection } from './BiListView'
import { useBiQuery } from './useBiQuery'


interface Props {
  card: BiCard
  filters: BiFilterValues
  queries: Record<string, BiQueryMeta>
  /** 筛选当前值的显示文字（filterDisplayText），替换标题 / 列名里的 {筛选名} */
  filterText?: Record<string, string>
  onPick?: (pick: BiPick) => void
  /** 下一级配成「明细面板」时：交给上层打开面板（stack 为含下一级的完整路径） */
  onOpenPanel?: (stack: DrillFrame[]) => void
  /** Ctrl / ⌘ + 点击：在新标签页打开下一级 */
  onOpenTab?: (stack: DrillFrame[]) => void
  /** 明细面板正显示这张卡片哪一行的明细（高亮） */
  selectedRow?: BiRow | null
  /** 点行联动（encoding.selectFilter）：当前选中的值与选中回调；看板没有对应筛选时不传 */
  selection?: BiSelection
  /** 列表样式的高度（分栏时由看板给定）；不写 = 按卡片高度 */
  listHeight?: number | string
  /** KPI 画成「关键数字」卡里的一行（无边框）；刷新与截至时间由上层统一显示 */
  asRow?: { refreshSignal: number; onAsOf: (asOf: string) => void }
  /** 全屏按钮交给上层（手机横屏查看器）；不传 = 卡片自己原地全屏 */
  onRequestFullscreen?: () => void
  /** 嵌入横屏查看器：铺满父容器，全屏按钮变成「退出」 */
  embedded?: { onExit: () => void }
  /** 顶层（未下钻）取到数据时回调结果行（图表编辑器据此给配置提示） */
  onRootRows?: (cardId: string, rows: BiRow[]) => void
}

/** 涨跌颜色：up-good 涨绿跌红、up-bad 涨红跌绿；不写用中性色（主色 / 警示色） */
function deltaTone(n: number, trend?: BiTrend): string {
  if (n === 0) return 'text-muted'
  if (trend === 'up-good') return n > 0 ? 'text-success' : 'text-danger'
  if (trend === 'up-bad') return n > 0 ? 'text-danger' : 'text-success'
  return n > 0 ? 'text-primary' : 'text-warning'
}

export default function BiCardView({ card, filters, queries, filterText, onPick, onOpenPanel, onOpenTab, selectedRow, selection, listHeight, asRow, onRequestFullscreen, embedded, onRootRows }: Props) {
  const [stack, setStack] = useState<DrillFrame[]>(() => rootStack(card))
  const view = levelView(card, stack, filters)
  // 参数变化（筛选、下钻）即取数
  const { reqKey, loading, data, error, refreshing, refresh } = useBiQuery(view.queryKey, view.params)
  const own = usePageFullscreen()
  const fullscreen = !!embedded || own.fullscreen
  const exitFullscreen = embedded ? embedded.onExit : own.exit
  const toggleFullscreen = embedded ? embedded.onExit : onRequestFullscreen ?? own.toggle

  const meta = queries[view.queryKey]
  const drillLabel = nextDrillLabel(card, stack)
  const clickable = !!onPick && (view.type !== 'table' || canDrillFrom(card, stack))

  // 标题 / 列名里的 {名称}：筛选显示文字优先（如「去年同期」），其次本级参数值
  // （依赖 reqKey 而不是每次渲染都新建的 view.params，保证 encoding / 图表 option 引用稳定）
  const vars = useMemo(() => ({ ...(JSON.parse(reqKey)[1] as Record<string, unknown>), ...filterText }), [reqKey, filterText])
  const title = fillPlaceholders(card.title, vars)
  const subtitle = card.subtitle ? fillPlaceholders(card.subtitle, vars) : ''

  /** 进入下一级：明细面板的一级交给上层（并退出单卡全屏；横屏查看器不关，面板盖在上面，关掉面板回到查看器），其余在卡片里切换 */
  const drillInto = (row: BiRow) => {
    const next = pushDrill(card, stack, row, view.encoding)
    if (onOpenPanel && nextOpensInPanel(card, stack)) {
      if (!embedded) exitFullscreen()
      onOpenPanel(next)
    } else {
      setStack(next)
    }
  }

  const pick = (row: BiRow | null, x: number, y: number, newTab = false) => {
    if (!row || !onPick || !data) return
    if (newTab && onOpenTab && canDrillFrom(card, stack)) {
      onOpenTab(pushDrill(card, stack, row, view.encoding))
      return
    }
    onPick({
      card: title === card.title ? card : { ...card, title },
      stack,
      view,
      row,
      columns: data.columns,
      x,
      y,
      drillLabel,
      drill: () => drillInto(row),
      exitFullscreen,
    })
  }

  const rows = useMemo(() => (data?.rows ?? []) as BiRow[], [data])
  const atRoot = stack.length === 1
  // 点行联动只在卡片顶层生效
  const selectColumn = atRoot && view.type === 'table' && selection ? card.encoding.selectFilter?.column : undefined
  const list = atRoot && view.type === 'table' ? card.encoding.list : undefined
  const selectRow = (row: BiRow) => {
    const v = selectColumn ? row[selectColumn] : null
    if (v == null || v === '') return
    exitFullscreen()
    selection?.onSelect(String(v))
  }
  // 上层点了统一刷新
  const refreshSignal = asRow?.refreshSignal ?? 0
  useEffect(() => {
    if (refreshSignal > 0) refresh()
    // 只响应刷新信号；refresh 每次渲染新建，不作依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal])
  const asOf = data?.asOf
  const onAsOf = asRow?.onAsOf
  useEffect(() => {
    if (asOf) onAsOf?.(asOf)
  }, [asOf, onAsOf])
  const cardId = card.id
  useEffect(() => {
    if (data && atRoot) onRootRows?.(cardId, rows)
  }, [data, rows, atRoot, cardId, onRootRows])
  // 卡片没写的格式 / 单位 / 列名从查询的列语义继承；view.encoding 直接引用 card 里的对象，引用稳定
  const semantics = meta?.columns
  const resultColumns = data?.columns
  const encoding = useMemo(() => {
    const enc = withColumnSemantics(view.encoding, semantics, resultColumns)
    return enc.columns ? { ...enc, columns: resolveColumnLabels(enc.columns, rows).map((c) => (c.label ? { ...c, label: fillPlaceholders(c.label, vars) } : c)) } : enc
  }, [view.encoding, semantics, resultColumns, rows, vars])
  const chart = useMemo(
    () =>
      isChartType(view.type)
        ? buildChartModel(view.type, encoding, rows, { clickable })
        : null,
    [rows, view.type, encoding, clickable],
  )
  // 明细面板开着：高亮来源项（来源行不在当前级的结果里时不高亮）
  const chartOption = useMemo(
    () => (chart && selectedRow ? highlightPoint(chart.option, chart.indexOf?.(selectedRow) ?? null) : chart?.option),
    [chart, selectedRow],
  )

  // 合计显示在标题下方（柱 / 线；饼图画在环中间）。单项只写「合计 金额」，多项带系列名
  const headerTotals =
    chart && !error && encoding.sumMode === 'header' && view.type !== 'pie' && chart.totals.length
      ? `合计 ${chart.totals.length === 1 ? chart.totals[0].text : chart.totals.map((t) => `${t.name} ${t.text}`).join(' · ')}`
      : ''

  const height = BI_CARD_HEIGHT[card.layout.h] ?? BI_CARD_HEIGHT[2]
  // 全屏时图表 / 表格铺满内容区（内容区是 flex-1，高度确定）
  const bodyHeight: number | string = fullscreen ? '100%' : height

  // 在卡片内下钻后（面包屑、图表）一行放不下，回到普通卡片
  if (asRow && atRoot && view.type === 'kpi') {
    return (
      <KpiRow
        title={title}
        caliber={meta?.caliberNote}
        enc={encoding}
        row={rows[0]}
        loading={loading || refreshing}
        stale={!!data?.stale}
        error={error}
        onRetry={refresh}
        onClick={onPick ? (x, y, newTab) => pick(rows[0], x, y, newTab) : undefined}
      />
    )
  }

  if (view.type === 'table' && encoding.record && atRoot && !fullscreen) {
    return <RecordCard title={title} titleColumn={encoding.record.title} columns={encoding.columns ?? []} row={rows[0]} loading={loading} error={error} onRetry={refresh} />
  }

  return (
    <section
      className={
        embedded
          ? 'h-full bg-surface px-4 pt-3 pb-1 flex flex-col min-w-0'
          : fullscreen
          ? 'fixed inset-0 z-[95] bg-surface p-4 lg:p-6 safe-bottom flex flex-col min-w-0'
          : 'bg-surface rounded-2xl border border-line shadow-sm p-4 flex flex-col min-w-0'
      }
      style={!embedded ? own.frame : undefined}
      aria-label={title}
      aria-modal={(fullscreen && !embedded) || undefined}
      role={fullscreen && !embedded ? 'dialog' : undefined}
    >
      {/* 标题行 */}
      <header className="flex items-start justify-between gap-2 mb-2">
        <div className="min-w-0">
          <h3 className="text-[13.5px] font-semibold text-fg truncate flex items-center gap-1">
            {title}
            {meta?.caliberNote && (
              <span title={`口径：${meta.caliberNote}`} className="text-subtle cursor-help">
                <Info className="w-3.5 h-3.5" aria-label={`口径：${meta.caliberNote}`} />
              </span>
            )}
          </h3>
          {subtitle && stack.length === 1 && <p className="text-[11.5px] text-subtle truncate">{subtitle}</p>}
          {headerTotals && (
            <p className="text-[11.5px] text-muted truncate num" title={headerTotals}>
              {headerTotals}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0 text-[10.5px] text-subtle">
          {data?.stale && <span className="text-warning" title="缓存已过期，后台正在更新">更新中</span>}
          {/* KPI 卡较窄（手机半宽），时间放到底部，保证标题完整 */}
          {data?.asOf && card.type !== 'kpi' && <span title={data.cached ? '来自缓存' : '刚刚查询'}>截至 {hhmm(data.asOf)}</span>}
          <button
            type="button"
            onClick={refresh}
            disabled={refreshing || loading}
            className="p-1 rounded hover:bg-surface-2 disabled:opacity-40"
            title="刷新（跳过缓存）"
            aria-label={`刷新 ${title}`}
          >
            <RotateCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
          {card.type !== 'kpi' && !list && (
            <button
              type="button"
              onClick={toggleFullscreen}
              className="p-1 rounded hover:bg-surface-2"
              title={fullscreen ? '退出全屏（Esc）' : '全屏查看'}
              aria-label={fullscreen ? `退出全屏 ${title}` : `全屏查看 ${title}`}
              aria-pressed={fullscreen}
            >
              {fullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>
      </header>

      {/* 下钻面包屑 */}
      {stack.length > 1 && (
        <nav className="flex items-center gap-1 flex-wrap mb-2 text-[11.5px]" aria-label="下钻路径">
          <button type="button" onClick={() => setStack((s) => popDrillTo(s, s.length - 2))} className="flex items-center text-muted hover:text-primary mr-1" aria-label="返回上一级">
            <ChevronLeft className="w-3.5 h-3.5" />
            返回
          </button>
          {stack.map((f, i) => (
            <span key={i} className="flex items-center gap-1 min-w-0">
              {i > 0 && <ChevronRight className="w-3 h-3 text-subtle shrink-0" />}
              {i < stack.length - 1 ? (
                <button type="button" onClick={() => setStack((s) => popDrillTo(s, i))} className="text-primary hover:underline truncate max-w-[160px]">
                  {f.crumb}
                </button>
              ) : (
                <span className="text-fg-2 font-medium truncate max-w-[200px]" aria-current="page">{f.crumb}</span>
              )}
            </span>
          ))}
        </nav>
      )}

      {/* 内容 */}
      <div className={`relative flex-1 min-h-0 ${fullscreen ? 'flex flex-col' : ''} ${loading && data ? 'opacity-60' : ''}`}>
        {loading && !data && <div className="rounded-xl animate-pulse bg-surface-2" style={{ height: view.type === 'kpi' ? 56 : bodyHeight }} />}
        {error && (
          <div className="text-[12px] text-danger py-3">
            {error}
            <button type="button" onClick={refresh} className="ml-2 underline">重试</button>
          </div>
        )}
        {data && !error && rows.length === 0 && <p className="text-[12px] text-subtle py-6 text-center">暂无数据</p>}
        {data && !error && rows.length > 0 && (
          <>
            {view.type === 'kpi' && <KpiBody title={title} enc={encoding} row={rows[0]} onClick={(x, y, newTab) => pick(rows[0], x, y, newTab)} clickable={!!onPick} />}
            {(chart || view.type === 'table') && (
              <div className={fullscreen ? 'flex-1 min-h-0' : undefined}>
                {chart?.problem && <p className="text-[12px] text-danger py-3">{chart.problem}</p>}
                {chart && !chart.problem && (
                  <BiChart
                    option={chartOption ?? chart.option}
                    height={bodyHeight}
                    ariaLabel={`${title}图表，共 ${chart.plotted} 项`}
                    onPick={clickable ? (e) => pick(chart.rowAt(e.dataIndex, e.seriesName, e.dataType), e.x, e.y, e.newTab) : undefined}
                    pickIndex={chart.pickIndex}
                  />
                )}
                {list && <BiListView rows={rows} list={list} valueColumn={card.encoding.selectFilter?.column} selection={selection} semantics={semantics} height={listHeight ?? bodyHeight} />}
                {view.type === 'table' && !list && (
                  <TableBody
                    rows={rows}
                    columns={data.columns}
                    encoding={encoding}
                    maxHeight={bodyHeight}
                    selectedRow={selectedRow}
                    semantics={semantics}
                    truncated={!!data.truncated}
                    isSelected={selectColumn ? (r) => String(r[selectColumn] ?? '') === selection?.value : undefined}
                    onRow={selectColumn ? selectRow : clickable ? (row, x, y, newTab) => pick(row, x, y, newTab) : undefined}
                  />
                )}
              </div>
            )}
            {data.truncated && <p className="text-[10.5px] text-subtle mt-1">仅显示前 {data.rowCount} 行</p>}
          </>
        )}
      </div>

      {card.type === 'kpi' && data?.asOf && (
        <p className="text-[10.5px] text-subtle mt-1.5" title={data.cached ? '来自缓存' : '刚刚查询'}>数据截至 {hhmm(data.asOf)}</p>
      )}
    </section>
  )
}

/** 单条信息（encoding.record）：标题 + 一排「列名 值」；没填的值显示 —，看得出是没填而不是漏了 */
function RecordCard({ title, titleColumn, columns, row, loading, error, onRetry }: { title: string; titleColumn: string; columns: BiColumnDef[]; row?: BiRow; loading: boolean; error?: string; onRetry: () => void }) {
  const text = (c: BiColumnDef) => {
    const v = row?.[c.column]
    return v == null || v === '' ? '—' : c.format || c.scale ? formatValue(v, cellFormat(c)) : String(v)
  }
  return (
    <section className={`bg-surface rounded-2xl border border-line shadow-sm px-4 py-3 min-w-0 ${loading && row ? 'opacity-60' : ''}`} aria-label={title}>
      {error ? (
        <p className="text-[12px] text-danger">
          {error}
          <button type="button" onClick={onRetry} className="ml-2 underline">重试</button>
        </p>
      ) : row ? (
        <>
          <h3 className="font-display text-[16px] font-semibold leading-snug text-fg break-words">{String(row[titleColumn] ?? '') || '—'}</h3>
          <dl className="flex flex-wrap gap-x-6 gap-y-1 mt-1 text-[12.5px]">
            {columns.map((c) => (
              <div key={c.column} className="flex gap-1.5 min-w-0">
                <dt className="shrink-0 text-subtle">{c.label || c.column}</dt>
                <dd className="min-w-0 break-words text-fg-2">{text(c)}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : loading ? (
        <div className="h-11 rounded-lg animate-pulse bg-surface-2" />
      ) : (
        <p className="text-[12.5px] text-subtle">{title}：没有找到，请核对编码</p>
      )}
    </section>
  )
}

/** KPI 的补充信息：较对比期的涨跌 + 说明文字 */
const kpiTone = (enc: BiCard['encoding'], v: unknown) => (enc.negativeRed && (toNumber(v) ?? 0) < 0 ? 'text-danger' : 'text-fg')

function KpiMeta({ enc, row }: { enc: BiCard['encoding']; row: BiRow }) {
  const value = enc.value ? row[enc.value] : undefined
  const prev = enc.compare ? row[enc.compare] : undefined
  const ratio = enc.compare ? changeRatio(value, prev) : null
  // 对比列的显示名（如「去年同期」「上月」，可用 {筛选名} 占位符随对比方式变化）
  const compareLabel = (enc.compare && enc.columns?.find((c) => c.column === enc.compare)?.label) || '对比期'
  const label = enc.label && row[enc.label] != null ? String(row[enc.label]) : ''
  return (
    <>
      {ratio != null && (
        <span className={`num ${deltaTone(ratio, enc.trend)}`}>
          {ratio > 0 ? '▲' : ratio < 0 ? '▼' : ''} {Math.abs(ratio * 100).toFixed(1)}%
        </span>
      )}
      {enc.compare && toNumber(prev) != null && (
        <span className="text-subtle">
          {ratio != null ? '较' : ''}
          {compareLabel} <span className="num">{formatValue(prev, enc)}</span>
        </span>
      )}
      {label && <span className="text-subtle line-clamp-2" title={label}>{label}</span>}
    </>
  )
}

/** 「关键数字」卡里的一行：名称 | 数值 | 说明；窄了说明换到下一行 */
function KpiRow({ title, caliber, enc, row, loading, stale, error, onRetry, onClick }: { title: string; caliber?: string; enc: BiCard['encoding']; row?: BiRow; loading: boolean; stale: boolean; error?: string; onRetry: () => void; onClick?: (x: number, y: number, newTab: boolean) => void }) {
  const value = row && enc.value ? row[enc.value] : undefined
  const cls = 'w-full flex items-center gap-x-3 px-4 py-2.5 text-left'
  const name = <span className="w-[6rem] shrink-0 text-[13px] text-fg-2" title={caliber && `口径：${caliber}`}>{title}</span>
  if (error) {
    return (
      <div className={cls}>
        {name}
        <span className="text-[12px] text-danger">
          {error}
          <button type="button" onClick={onRetry} className="ml-2 underline">重试</button>
        </span>
      </div>
    )
  }
  const body = (
    <span className="flex-1 min-w-0 flex flex-wrap items-center gap-x-4 gap-y-0.5">
      {name}
      <span className={`num w-[5.5rem] shrink-0 text-right text-[20px] font-semibold leading-tight ${kpiTone(enc, value)}`}>
        {row ? formatValue(value, enc, { withUnit: false }) : loading ? <span className="inline-block h-5 w-12 rounded bg-surface-2 animate-pulse align-middle" /> : '—'}
        {row && enc.unit && enc.format !== 'percent' && <span className="ml-1 text-[12px] font-normal text-subtle">{enc.unit}</span>}
      </span>
      <span className="flex-1 min-w-[9rem] flex flex-wrap items-center gap-x-2 text-[12px]">
        {row && <KpiMeta enc={enc} row={row} />}
        {stale && <span className="text-warning" title="缓存已过期，后台正在更新">更新中</span>}
      </span>
    </span>
  )
  const fade = loading && row ? ' opacity-60' : ''
  if (!onClick || !row) return <div className={cls + fade}>{body}</div>
  return (
    <button
      type="button"
      className={`${cls}${fade} hover:bg-primary-soft/60 transition-colors`}
      onClick={(e) => onClick(e.clientX, e.clientY, e.ctrlKey || e.metaKey)}
      aria-label={`${title}：${formatValue(value, enc)}，点击查看操作`}
    >
      {body}
      <ChevronRight className="w-4 h-4 shrink-0 text-subtle" aria-hidden />
    </button>
  )
}

function KpiBody({ title, enc, row, onClick, clickable }: { title: string; enc: BiCard['encoding']; row: BiRow; onClick: (x: number, y: number, newTab: boolean) => void; clickable: boolean }) {
  const value = enc.value ? row[enc.value] : undefined
  const body = (
    <>
      <div className={`num text-[26px] font-semibold leading-tight ${kpiTone(enc, value)}`}>
        {formatValue(value, enc, { withUnit: false })}
        {enc.unit && enc.format !== 'percent' && <span className="text-[13px] font-normal text-subtle ml-1">{enc.unit}</span>}
      </div>
      <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 mt-1 text-[11.5px]">
        <KpiMeta enc={enc} row={row} />
      </div>
    </>
  )
  if (!clickable) return <div>{body}</div>
  return (
    <button
      type="button"
      className="text-left w-full rounded-lg -m-1 p-1 hover:bg-primary-soft/60 transition-colors"
      onClick={(e) => onClick(e.clientX, e.clientY, e.ctrlKey || e.metaKey)}
      aria-label={`${title}：${formatValue(value, enc)}，点击查看操作`}
    >
      {body}
    </button>
  )
}

function TableBody({
  rows: allRows,
  columns,
  encoding,
  maxHeight,
  selectedRow,
  semantics,
  truncated,
  isSelected,
  onRow,
}: {
  rows: BiRow[]
  columns: string[]
  encoding: BiCard['encoding']
  maxHeight: number | string
  selectedRow?: BiRow | null
  semantics?: BiColumnSemantic[]
  truncated: boolean
  /** 点行联动时的选中行；不传 = 按 selectedRow（明细面板来源行） */
  isSelected?: (row: BiRow) => boolean
  onRow?: (row: BiRow, x: number, y: number, newTab: boolean) => void
}) {
  const [search, setSearch] = useState('')
  const cols: BiColumnDef[] = encoding.columns?.length ? encoding.columns : columns.map((c) => ({ column: c }))
  const rows = encoding.searchable ? filterRows(allRows, cols, search, {}) : allRows
  const selected = (r: BiRow) => (isSelected ? isSelected(r) : !!selectedRow && sameRow(r, selectedRow))
  // 底部合计行：sumColumns 不写时取可合计的度量列（与明细面板一致）
  const sumCols =
    encoding.sumMode !== 'row'
      ? []
      : encoding.sumColumns?.length
        ? encoding.sumColumns.filter((c) => cols.some((x) => x.column === c))
        : summableColumns(cols, rows, semantics)
  const totals = sumCols.length ? sumColumns(rows, sumCols) : null
  // 合计列有空值：「合计」后面写 N 行…，这一格横跨到第一个合计列之前，不撑宽表格
  const missing = encoding.sumMissing ? Math.max(0, ...sumCols.map((c) => missingCount(rows, c))) : 0
  const noteSpan = missing > 0 ? cols.findIndex((c) => sumCols.includes(c.column)) : 0
  const delta = new Set(encoding.deltaColumns || [])
  const barCols = (encoding.barColumns || []).filter((c) => cols.some((x) => x.column === c))
  const cellBar = encoding.barStyle === 'cell'
  const scale = dataBarScale(rows, barCols, encoding.barShared)
  const barMax = cellBar ? {} : scale
  // 迷你走势各点的名称：与表头取自数据的列（月份）一一对应
  const sparkNames = cols.filter((c) => c.labelColumn).map((c) => c.label || c.column)
  const isNum = (v: unknown) => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)))
  // 表头与单元格同向对齐：数字列靠右（数据条列的条从左画起，表头仍靠左）
  const numeric = new Set(
    cols.filter((c) => c.format !== 'spark' && !(c.column in barMax) && (c.format != null || isNum(allRows.find((r) => r[c.column] != null && r[c.column] !== '')?.[c.column]))).map((c) => c.column),
  )
  const table = (
    <div className="overflow-auto border border-line rounded-lg min-h-0" style={{ maxHeight }}>
      <table className="min-w-full text-[12px]">
        <thead className="bg-surface-2 sticky top-0 z-[1]">
          <tr>
            {cols.map((c) => (
              <th key={c.column} scope="col" className={`px-2.5 py-1.5 font-medium text-muted whitespace-nowrap ${numeric.has(c.column) ? 'text-right' : 'text-left'}`}>
                {columnHeader(c.label || columnLabel(encoding, c.column), c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr
              key={i}
              className={`border-t border-line ${selected(r) ? 'bg-primary-soft' : ''} ${onRow ? 'cursor-pointer hover:bg-primary-soft/60' : ''}`}
              aria-selected={isSelected || selectedRow ? selected(r) : undefined}
              onClick={onRow ? (e) => onRow(r, e.clientX, e.clientY, e.ctrlKey || e.metaKey) : undefined}
              onKeyDown={onRow ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                  onRow(r, rect.left + 40, rect.bottom, false)
                }
              } : undefined}
              tabIndex={onRow ? 0 : undefined}
            >
              {cols.map((c) => {
                const v = r[c.column]
                if (c.format === 'spark') {
                  return (
                    <td key={c.column} className="px-2.5 py-1 whitespace-nowrap">
                      <SparkCell value={v} names={sparkNames} />
                    </td>
                  )
                }
                const num = c.format != null || isNum(v)
                if (c.column in barMax) {
                  const b = toNumber(v)
                  const ratio = b != null && barMax[c.column] > 0 ? Math.abs(b) / barMax[c.column] : 0
                  const text = delta.has(c.column) && b != null ? `${b > 0 ? '▲ ' : b < 0 ? '▼ ' : ''}${formatValue(Math.abs(b), cellFormat(c))}` : formatValue(v, cellFormat(c))
                  return (
                    <td key={c.column} className="px-2.5 py-1.5 min-w-[10rem]">
                      {/* 条长按 (单元格宽 - 数字宽) × 比例，数字紧跟在条的末端 */}
                      <div className="flex items-center gap-1.5">
                        <span
                          aria-hidden
                          className={`h-3.5 rounded-sm shrink-0 ${b != null && b < 0 ? 'bg-danger/60' : 'bg-primary/70'}`}
                          style={{ width: `calc((100% - 5rem) * ${ratio})` }}
                        />
                        <span className={`whitespace-nowrap tabular-nums ${delta.has(c.column) && b != null ? deltaTone(b, encoding.trend) : 'text-fg-2'}`}>{text}</span>
                      </div>
                    </td>
                  )
                }
                const n = delta.has(c.column) ? toNumber(v) : null
                if (n != null) {
                  return (
                    <td key={c.column} className={`px-2.5 py-1.5 whitespace-nowrap text-right tabular-nums ${deltaTone(n, encoding.trend)}`}>
                      {n > 0 ? '▲ ' : n < 0 ? '▼ ' : ''}
                      {formatValue(Math.abs(n), cellFormat(c))}
                    </td>
                  )
                }
                return (
                  // 文字列限宽，个别超长名称不撑开整列；鼠标停留看全文
                  <td
                    key={c.column}
                    title={!num && v != null ? [v, c.subColumn && r[c.subColumn]].filter(Boolean).join('\n') : undefined}
                    style={cellBar && c.column in scale ? cellBarStyle({ pct: barWidth(toNumber(v), scale[c.column]), token: SLOT_TOKENS[barCols.indexOf(c.column) % SLOT_TOKENS.length] }) : undefined}
                    className={`px-2.5 py-1.5 whitespace-nowrap ${encoding.negativeRed && num && (toNumber(v) ?? 0) < 0 ? 'text-danger' : 'text-fg-2'} ${num ? 'text-right tabular-nums' : 'max-w-[16rem] truncate'}`}
                  >
                    {c.format || c.scale ? formatValue(v, cellFormat(c)) : v == null ? '' : String(v)}
                    {c.subColumn && r[c.subColumn] != null && r[c.subColumn] !== '' && <span className="block text-[11px] leading-4 text-subtle truncate">{String(r[c.subColumn])}</span>}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
        {totals && (
          <tfoot className="sticky bottom-0 z-[1]">
            <tr>
              {cols.map((c, i) => (i > 0 && i < noteSpan ? null : (
                <td
                  key={c.column}
                  colSpan={i === 0 && noteSpan > 1 ? noteSpan : undefined}
                  className={`bg-surface-2 border-t border-line px-2.5 py-1.5 whitespace-nowrap font-medium ${c.column in totals ? `text-right tabular-nums ${encoding.negativeRed && totals[c.column] < 0 ? 'text-danger' : 'text-fg'}` : 'text-muted'}`}
                >
                  {c.column in totals ? formatValue(totals[c.column], cellFormat(c)) : i === 0 ? (truncated ? '合计（已显示的行）' : '合计') : ''}
                  {i === 0 && missing > 0 && <span className="ml-2 text-[11px] font-normal text-warning">{`${missing} 行${encoding.sumMissing}`}</span>}
                </td>
              )))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
  if (!encoding.searchable) return table
  return (
    <div className={`flex flex-col gap-2 ${maxHeight === '100%' ? 'h-full' : ''}`}>
      <div className="flex items-center gap-2 shrink-0">
        <label className="relative flex-1 max-w-[320px]">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-subtle" aria-hidden />
          <input
            type="search"
            className="w-full h-8 pl-8 pr-2.5 rounded-lg border border-line bg-surface text-[12.5px] text-fg focus:outline-none focus:border-primary"
            placeholder="搜索编码、名称…"
            aria-label="搜索表格"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <span className="text-[11.5px] text-subtle num">{search.trim() ? `${rows.length} / ${allRows.length}` : `共 ${allRows.length}`} 行</span>
      </div>
      {rows.length === 0 ? <p className="text-[12px] text-subtle py-6 text-center">没有找到「{search.trim()}」</p> : table}
    </div>
  )
}
