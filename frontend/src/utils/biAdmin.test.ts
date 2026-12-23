import { describe, expect, it } from 'vitest'
import {
  autoBindDrill,
  chartProblems,
  rightAxisProblem,
  waterfallProblem,
  sankeyProblem,
  stackProblem,
  sumProblem,
  suggestRightAxis,
  effectiveSource,
  newChart,
  nextRefId,
  refProblems,
  renameFilterRefs,
  resolveCard,
  suggestFilterParams,
  autoBindParams,
  bareTableRefs,
  cardProblems,
  cleanEncoding,
  defaultEncoding,
  extractSqlParams,
  filterFromParam,
  guessColumnRole,
  mergeDetectedColumns,
  sessionParamsUsed,
  syncParamsWithSql,
  type QueryRef,
} from './biAdmin'
import { withColumnSemantics, type BiCard, type BiChartDef, type BiColumnSemantic } from './bi'

describe('SQL 参数', () => {
  it('提取 @参数，忽略字符串、注释、标识符与 @@系统变量', () => {
    const sql = `SELECT '@x', [@y], N'@z' -- @c\n FROM T /* @d */ WHERE A = @Period AND B = @cardCode AND C = @period AND D = @@ROWCOUNT`
    expect(extractSqlParams(sql)).toEqual(['Period', 'cardCode'])
  })

  it('@_loginUser / @_loginDisplayName 是系统变量：不进参数表，单独识别', () => {
    const sql = `SELECT @_loginDisplayName AS n FROM ORDR WHERE U_Owner = @_LoginUser AND P = @period -- @x`
    expect(extractSqlParams(sql)).toEqual(['period'])
    expect(sessionParamsUsed(sql)).toEqual(['_loginUser', '_loginDisplayName'])
    expect(sessionParamsUsed(`SELECT '@_loginUser'`)).toEqual([])
    // 用户属性 @_user_<OUSR字段>：与服务端同规则，同字段大小写不同只算一次，不算参数
    const attrSql = 'SELECT 1 FROM ORDR WHERE SlpCode = @_user_U_SlpCode AND x = @_USER_u_slpcode AND y = @p'
    expect(sessionParamsUsed(attrSql)).toEqual(['_user_U_SlpCode'])
    expect(extractSqlParams(attrSql)).toEqual(['p'])
    expect(syncParamsWithSql([], sql).params.map((p) => p.name)).toEqual(['period'])
    // 旧数据里误声明的系统变量参数直接去掉（不显示「SQL 未使用」，也不用手动删）
    const legacy = syncParamsWithSql([{ name: '_loginUser', type: 'string' }, { name: 'period', type: 'string' }], sql)
    expect(legacy.params.map((p) => p.name)).toEqual(['period'])
    expect(legacy.unused).toEqual([])
  })

  it('自定义表 @U_xxx：括号 / 双引号里的不算；不加括号的识别成表名，不进参数表', () => {
    expect(extractSqlParams(`SELECT 1 FROM [@U_OHEC] T0 JOIN "@U_X" T1 ON 1=1 WHERE T0.U_P = @period`)).toEqual(['period'])
    expect(bareTableRefs(`SELECT 1 FROM [@U_OHEC] T0 JOIN "@U_X" T1 ON 1=1`)).toEqual([])
    const bare = `SELECT 1 FROM @U_OHEC T0 LEFT JOIN dbo.@U_B T1 ON 1=1 WHERE T0.U_P = @period AND TRIM(' ' FROM @code) = 'a'`
    expect(bareTableRefs(bare)).toEqual(['U_OHEC', 'U_B'])
    expect(extractSqlParams(bare)).toEqual(['period', 'code'])
  })

  it('同步参数：保留已有定义、补新参数、标出未使用的', () => {
    const r = syncParamsWithSql(
      [
        { name: 'period', type: 'string', label: '期间', required: true },
        { name: 'old', type: 'string' },
      ],
      'SELECT 1 WHERE p = @Period AND d >= @dateFrom',
    )
    expect(r.params.map((p) => p.name)).toEqual(['period', 'dateFrom', 'old'])
    expect(r.params[0].label).toBe('期间')
    expect(r.params[1].type).toBe('date')
    expect(r.unused).toEqual(['old'])
  })
})

describe('输出列识别', () => {
  it('按数据库类型与列名猜角色', () => {
    expect(guessColumnRole('Balance', 'decimal')).toBe('measure')
    expect(guessColumnRole('DocEntry', 'int')).toBe('attr')
    expect(guessColumnRole('DocDate', 'datetime')).toBe('time')
    expect(guessColumnRole('Period', 'nvarchar')).toBe('time')
    expect(guessColumnRole('CardCode', 'nvarchar')).toBe('attr')
    expect(guessColumnRole('CardName', 'nvarchar')).toBe('dimension')
    expect(guessColumnRole('Qty', undefined, 3)).toBe('measure')
  })

  it('合并：保留已登记设置，新列猜格式，报告被移除的列', () => {
    const existing: BiColumnSemantic[] = [
      { column: 'CardName', label: '客户', role: 'dimension' },
      { column: 'Gone', role: 'measure' },
    ]
    const r = mergeDetectedColumns(existing, ['CardName', 'Balance', 'Rate'], { Balance: 'decimal', Rate: 'float' })
    expect(r.columns[0]).toBe(existing[0])
    expect(r.columns[1]).toMatchObject({ column: 'Balance', role: 'measure', format: 'money' })
    expect(r.columns[2]).toMatchObject({ column: 'Rate', format: 'percent' })
    expect(r.added).toEqual(['Balance', 'Rate'])
    expect(r.removed).toEqual(['Gone'])
  })
})

describe('筛选与绑定', () => {
  it('由参数生成筛选：期间 → month，日期 → date', () => {
    expect(filterFromParam({ name: 'period', type: 'string', label: '期间' })).toEqual({ name: 'period', label: '期间', type: 'month', default: '$thisMonth' })
    expect(filterFromParam({ name: 'dateFrom', type: 'date' }).type).toBe('date')
    expect(filterFromParam({ name: 'whs', type: 'string' }).type).toBe('string')
    expect(filterFromParam({ name: 'year', type: 'string', label: '年份' })).toEqual({ name: 'year', label: '年份', type: 'year', default: '$thisYear' })
    expect(filterFromParam({ name: 'fiscalYear', type: 'string' }).type).toBe('string')
  })

  it('卡片参数自动绑定同名筛选，已设置的不动', () => {
    const filters = [{ name: 'period', label: '期间', type: 'month' as const }]
    expect(autoBindParams([{ name: 'Period', type: 'string' }, { name: 'x', type: 'string' }], filters, {})).toEqual({ Period: '$filter.period' })
    expect(autoBindParams([{ name: 'period', type: 'string' }], filters, { period: '2026-01' })).toEqual({ period: '2026-01' })
  })

  it('下钻自动绑定：同名列优先，其次同名筛选', () => {
    const r = autoBindDrill(
      [{ name: 'cardCode', type: 'string' }, { name: 'period', type: 'string' }, { name: 'other', type: 'string' }],
      ['CardCode', 'CardName'],
      [{ name: 'period', label: '期间', type: 'month' }],
      { bind: {}, params: {} },
    )
    expect(r).toEqual({ bind: { cardCode: 'CardCode' }, params: { period: '$filter.period' } })
  })
})

describe('卡片', () => {
  const cols: BiColumnSemantic[] = [
    { column: 'Month', role: 'time' },
    { column: 'CardName', role: 'dimension' },
    { column: 'Amount', role: 'measure' },
  ]

  it('默认 encoding：折线优先时间维度，柱状优先普通维度', () => {
    expect(defaultEncoding('line', cols)).toEqual({ dimension: 'Month', value: 'Amount' })
    expect(defaultEncoding('bar', cols)).toEqual({ dimension: 'CardName', value: 'Amount' })
    expect(defaultEncoding('kpi', cols)).toEqual({ value: 'Amount' })
  })

  it('切换类型时清掉无关字段', () => {
    expect(cleanEncoding('kpi', { dimension: 'A', value: 'B', horizontal: true, topN: 5 })).toEqual({ value: 'B' })
    expect(cleanEncoding('line', { dimension: 'A', value: 'B', horizontal: true })).toEqual({ dimension: 'A', value: 'B' })
  })

  it('看板卡片 id 优先用图表标识，重复时加序号', () => {
    expect(nextRefId('sales_kpi', [])).toBe('sales_kpi')
    expect(nextRefId('sales_kpi', ['sales_kpi', 'sales_kpi_2'])).toBe('sales_kpi_3')
  })

  it('引用检查与后端规则一致', () => {
    const queries = new Map<string, QueryRef>([
      ['ar', { queryKey: 'ar', label: '应收', params: [{ name: 'period', type: 'string', required: true }], columns: [{ column: 'CardCode', role: 'attr' }, { column: 'Balance', role: 'measure' }] }],
      ['docs', { queryKey: 'docs', label: '单据', params: [{ name: 'cardCode', type: 'string', required: true }] }],
    ])
    const card: BiCard = {
      id: 'c',
      type: 'bar',
      title: '应收',
      queryKey: 'ar',
      params: {},
      encoding: { dimension: 'CardName', value: 'Balance' },
      drill: [{ queryKey: 'docs', label: '单据', bind: { cardCode: 'CardCode' }, params: {}, type: 'table', encoding: {} }],
      layout: { w: 6, h: 2 },
    }
    expect(cardProblems(card, queries)).toEqual(['必填参数「period」没有取值来源', '列「CardName」不在查询的输出列中'])
    expect(cardProblems({ ...card, params: { period: '$filter.period' }, encoding: { dimension: 'CardCode', value: 'Balance' } }, queries)).toEqual([])
  })
})

describe('列语义继承', () => {
  it('卡片没写的格式/单位从主度量列继承，列名补中文', () => {
    const sem: BiColumnSemantic[] = [
      { column: 'CardName', label: '客户', role: 'dimension' },
      { column: 'Balance', label: '余额', role: 'measure', format: 'money', unit: '万', scale: 10000 },
    ]
    const enc = withColumnSemantics({ dimension: 'CardName', value: 'Balance', unit: '元' }, sem)
    expect(enc).toMatchObject({ format: 'money', scale: 10000, unit: '元' })
    expect(enc.columns).toEqual([
      { column: 'CardName', label: '客户' },
      { column: 'Balance', label: '余额', format: 'money', unit: '万', scale: 10000 },
    ])
    expect(withColumnSemantics({ value: 'X' }, undefined)).toEqual({ value: 'X' })
    expect(withColumnSemantics({}, sem, ['Balance', 'Extra']).columns).toEqual([{ column: 'Balance', label: '余额', format: 'money', unit: '万', scale: 10000 }, { column: 'Extra' }])
  })
})

describe('筛选维护', () => {
  const queries = new Map<string, QueryRef>([
    ['ar', { queryKey: 'ar', label: '应收', params: [{ name: 'period', type: 'string', required: true }, { name: 'whs', type: 'string' }] }],
  ])
  const card: BiCard = { id: 'c', type: 'kpi', title: 'K', queryKey: 'ar', params: { period: '$filter.p' }, encoding: { value: 'X' }, drill: [], layout: { w: 3, h: 1 } }

  it('改名同步引用，删除时去掉映射', () => {
    expect(renameFilterRefs([card], 'p', 'period')[0].params).toEqual({ period: '$filter.period' })
    expect(renameFilterRefs([card], 'p', null)[0].params).toEqual({})
  })

  it('建议筛选：未绑定且无同名筛选的参数', () => {
    expect(suggestFilterParams([card], queries, []).map((p) => p.name)).toEqual(['whs'])
    expect(suggestFilterParams([{ ...card, params: {} }], queries, []).map((p) => p.name)).toEqual(['period', 'whs'])
    const withDefault = new Map<string, QueryRef>([['ar', { ...queries.get('ar')!, params: [...queries.get('ar')!.params, { name: 'top', type: 'number', default: 10 }] }]])
    expect(suggestFilterParams([card], withDefault, []).map((p) => p.name)).toEqual(['whs'])
  })


  it('引用不存在的筛选会被检查出来', () => {
    expect(cardProblems(card, queries, new Set(['period']))).toContain('参数「period」引用的筛选「p」不存在')
  })
})

describe('图表与看板引用（与后端 bi-charts.js 一致）', () => {
  const queries = new Map<string, QueryRef>([
    ['sales', { queryKey: 'sales', label: '销售', params: [{ name: 'period', type: 'string', required: true }, { name: 'top', type: 'number', default: 20 }], columns: [{ column: 'CardCode', role: 'attr' }, { column: 'CardName', role: 'dimension' }, { column: 'Amount', role: 'measure' }] }],
    ['docs', { queryKey: 'docs', label: '单据', params: [{ name: 'Period', type: 'string', required: true }, { name: 'cardCode', type: 'string', required: true }] }],
  ])
  const chart: BiChartDef = {
    ...newChart(),
    chartKey: 'top_cust',
    label: '客户 Top',
    queryKey: 'sales',
    params: { top: 10 },
    encoding: { dimension: 'CardName', value: 'Amount' },
    drill: [{ queryKey: 'docs', label: '单据', bind: { cardCode: 'CardCode' }, params: {}, type: 'table', encoding: {} }],
  }
  const filters = [{ name: 'period', label: '期间', type: 'month' as const }, { name: 'cardcode', label: '客户', type: 'string' as const }]

  it('图表自身不要求必填参数有来源', () => {
    expect(chartProblems(chart, queries)).toEqual([])
    expect(chartProblems({ ...chart, chartKey: 'Bad' }, queries)[0]).toMatch(/图表标识/)
  })

  it('展开：同名筛选自动绑定，图表固定值优先，下钻 bind 优先于筛选', () => {
    const card = resolveCard({ id: 'a', chartKey: 'top_cust' }, chart, filters, queries)
    expect(card.params).toEqual({ top: 10, period: '$filter.period' })
    expect(card.drill[0].params).toEqual({ Period: '$filter.period' })
    expect(card.layout).toEqual({ w: 6, h: 2 })
    const over = resolveCard({ id: 'a', chartKey: 'top_cust', title: 'T', params: { TOP: 5, period: '2026-01' } }, chart, filters, queries)
    expect(over.params).toEqual({ TOP: 5, period: '2026-01' })
    expect(over.drill[0].params).toEqual({ period: '2026-01' })
    expect(over.title).toBe('T')
  })

  it('看板卡片问题：缺图表、缺筛选来源', () => {
    expect(refProblems({ id: 'a', chartKey: '' }, undefined, filters, queries)).toEqual(['未选择图表'])
    expect(refProblems({ id: 'a', chartKey: 'x' }, undefined, filters, queries)).toEqual(['图表「x」不存在'])
    expect(refProblems({ id: 'a', chartKey: 'top_cust' }, chart, filters, queries)).toEqual([])
    expect(refProblems({ id: 'a', chartKey: 'top_cust' }, chart, [], queries).join()).toMatch(/必填参数「period」没有取值来源/)
  })

  it('参数实际来源：覆盖 > 图表固定 > 同名筛选 > 查询默认', () => {
    const [period, top] = queries.get('sales')!.params
    expect(effectiveSource(period, { id: 'a', chartKey: 'top_cust' }, chart, filters)).toEqual({ kind: 'filter', filter: 'period' })
    expect(effectiveSource(top, { id: 'a', chartKey: 'top_cust' }, chart, filters)).toEqual({ kind: 'fixed', value: 10 })
    expect(effectiveSource(top, { id: 'a', chartKey: 'top_cust' }, { ...chart, params: {} }, filters)).toEqual({ kind: 'default', value: 20 })
    expect(effectiveSource(period, { id: 'a', chartKey: 'top_cust', params: { period: 'x' } }, chart, filters)).toEqual({ kind: 'override', value: 'x' })
    expect(effectiveSource(period, { id: 'a', chartKey: 'top_cust' }, chart, [])).toEqual({ kind: 'none' })
  })
})

describe('桑基图（与后端 bi-charts.js 的 sankeyProblem 一致）', () => {
  it('默认取前两个维度列为来源 / 去向；切换类型时去掉无关字段', () => {
    const cols: BiColumnSemantic[] = [{ column: '来源', role: 'dimension' }, { column: '去向', role: 'dimension' }, { column: '金额', role: 'measure' }]
    expect(defaultEncoding('sankey', cols)).toEqual({ dimension: '来源', target: '去向', value: '金额' })
    expect(cleanEncoding('sankey', { dimension: '来源', target: '去向', values: ['金额', '去年'], topN: 5, sumMode: 'header', stack: 'normal' })).toEqual({ dimension: '来源', target: '去向', value: '金额' })
    expect(cleanEncoding('bar', { dimension: '来源', target: '去向', value: '金额' })).toEqual({ dimension: '来源', value: '金额' })
  })

  it('结构问题', () => {
    expect(sankeyProblem({ dimension: '来源', target: '去向', value: '金额' }, 'sankey')).toBe('')
    expect(sankeyProblem({ dimension: '来源', value: '金额' }, 'sankey')).toMatch(/去向列/)
    expect(sankeyProblem({ dimension: '来源', target: '来源', value: '金额' }, 'sankey')).toMatch(/同一列/)
    expect(sankeyProblem({ dimension: '来源', target: '去向', values: ['金额', '去年'] }, 'sankey')).toMatch(/一个数值列/)
    expect(sankeyProblem({ dimension: '来源', target: '去向' }, 'bar')).toMatch(/只有桑基图/)
    expect(sumProblem({ sumMode: 'header' }, 'sankey')).toBe('该类型不能设置合计')
  })
})

describe('右轴 / 涨跌着色', () => {
  const cols = [
    { column: '月份', role: 'time' as const },
    { column: '本期', role: 'measure' as const, format: 'money' as const },
    { column: '对比期', role: 'measure' as const, format: 'money' as const },
    { column: '增长率', role: 'measure' as const, format: 'percent' as const },
  ]

  it('rightAxisProblem 与后端规则一致', () => {
    const enc = { dimension: '月份', values: ['本期', '增长率'], rightAxis: ['增长率'] }
    expect(rightAxisProblem(enc, 'bar')).toBe('')
    expect(rightAxisProblem(enc, 'pie')).toMatch(/只有柱状/)
    expect(rightAxisProblem({ ...enc, series: '月份' }, 'bar')).toMatch(/系列列/)
    expect(rightAxisProblem({ ...enc, horizontal: true }, 'bar')).toMatch(/横向/)
    expect(rightAxisProblem({ ...enc, rightAxis: ['本期', '增长率'] }, 'line')).toMatch(/左轴/)
    expect(rightAxisProblem({ ...enc, values: ['本期'] }, 'bar')).toMatch(/须是数值列之一/)
  })

  it('stackProblem 与后端规则一致', () => {
    const enc = { dimension: '月份', values: ['本期', '对比期'], stack: 'normal' as const }
    expect(stackProblem(enc, 'bar')).toBe('')
    expect(stackProblem(enc, 'line')).toMatch(/只有柱状图/)
    expect(stackProblem({ ...enc, values: ['本期'] }, 'bar')).toMatch(/至少两个/)
    expect(stackProblem({ ...enc, values: ['本期', '增长率'], rightAxis: ['增长率'] }, 'bar')).toMatch(/至少两个/)
    expect(stackProblem({ dimension: '月份', value: '本期', series: '客户', stack: 'percent' }, 'bar')).toBe('')
    expect(cleanEncoding('line', enc)).not.toHaveProperty('stack')
  })

  it('suggestRightAxis：新选的百分比列自动放右轴；保留已有；只剩一列或全是百分比时不设', () => {
    expect(suggestRightAxis(['本期', '对比期', '增长率'], { value: '本期' }, cols)).toEqual(['增长率'])
    expect(suggestRightAxis(['本期', '增长率'], { values: ['本期', '对比期', '增长率'], rightAxis: ['增长率'] }, cols)).toEqual(['增长率'])
    expect(suggestRightAxis(['本期', '对比期'], { values: ['本期', '对比期', '增长率'], rightAxis: ['增长率'] }, cols)).toBeUndefined()
    expect(suggestRightAxis(['增长率'], {}, cols)).toBeUndefined()
    expect(suggestRightAxis(['本期', '对比期'], { value: '本期' }, cols)).toBeUndefined()
  })

  it('cleanEncoding：切到表格保留涨跌列，切到饼图去掉右轴，KPI 保留涨跌颜色', () => {
    const enc = { dimension: '月份', values: ['本期', '增长率'], rightAxis: ['增长率'], deltaColumns: ['增长率'], trend: 'up-good' as const }
    expect(cleanEncoding('pie', enc).rightAxis).toBeUndefined()
    expect(cleanEncoding('line', enc).rightAxis).toEqual(['增长率'])
    expect(cleanEncoding('table', enc)).toEqual({ dimension: '月份', deltaColumns: ['增长率'], trend: 'up-good' })
    expect(cleanEncoding('kpi', enc).trend).toBe('up-good')
  })

  it('chartProblems 报告右轴问题和不存在的涨跌列', () => {
    const queries = new Map([['yoy', { queryKey: 'yoy', label: '同比', params: [], columns: cols }]])
    const chart = { ...newChart(), chartKey: 'c', label: '同比', queryKey: 'yoy', type: 'bar' as const, encoding: { dimension: '月份', values: ['本期', '增长率'], rightAxis: ['本期', '增长率'] } }
    expect(chartProblems(chart, queries)).toContain('至少留一个数值列在左轴')
    const table = { ...chart, type: 'table' as const, encoding: { deltaColumns: ['不存在'] } }
    expect(chartProblems(table, queries).join()).toMatch(/列「不存在」不在查询的输出列中/)
  })
})

describe('瀑布图 / 数据条', () => {
  it('waterfallProblem 与后端规则一致', () => {
    expect(waterfallProblem({ dimension: '项目', value: '金额', total: '利润' }, 'waterfall')).toBe('')
    expect(waterfallProblem({ dimension: '项目', values: ['a', 'b'] }, 'waterfall')).toMatch(/只能选一个/)
    expect(waterfallProblem({ dimension: '项目', value: 'a', series: 'b' }, 'waterfall')).toMatch(/需要选横向/)
    expect(waterfallProblem({ dimension: '项目', value: 'a', series: 'b', horizontal: true }, 'waterfall')).toBe('')
    expect(waterfallProblem({ dimension: '项目', value: 'a', subtotals: ['毛利'] }, 'bar')).toMatch(/只有瀑布图/)
  })

  it('cleanEncoding：切到瀑布图只留一个数值列与瀑布字段；表格保留数据条', () => {
    const enc = { dimension: '项目', values: ['金额', '去年'], horizontal: true, stack: 'normal' as const, total: '利润', subtotals: ['毛利'], trend: 'up-bad' as const, barColumns: ['金额'] }
    expect(cleanEncoding('waterfall', enc)).toEqual({ dimension: '项目', value: '金额', horizontal: true, total: '利润', subtotals: ['毛利'], trend: 'up-bad' })
    // 分栏只在横向时保留
    expect(cleanEncoding('waterfall', { ...enc, series: '年份' }).series).toBe('年份')
    expect(cleanEncoding('waterfall', { ...enc, horizontal: false, series: '年份' }).series).toBeUndefined()
    expect(cleanEncoding('waterfall', { ...enc, fromZero: true }).fromZero).toBe(true)
    expect(cleanEncoding('bar', { dimension: '项目', value: '金额', fromZero: true }).fromZero).toBeUndefined()
    expect(cleanEncoding('bar', enc).total).toBeUndefined()
    expect(cleanEncoding('table', { ...enc, barShared: true })).toEqual({ dimension: '项目', trend: 'up-bad', barColumns: ['金额'], barShared: true })
    expect(cleanEncoding('table', { barShared: true })).toEqual({})
    const pickable = { searchable: true, selectFilter: { filter: 'itemCode', column: 'ItemCode' } }
    expect(cleanEncoding('table', pickable)).toEqual(pickable)
    expect(cleanEncoding('pie', pickable)).toEqual({})
  })

  it('chartProblems：数据条列须在输出列中', () => {
    const chart = { ...newChart(), chartKey: 'c', label: '表', queryKey: 'yoy', type: 'table' as const, encoding: { barColumns: ['不存在'] } }
    const queries = new Map([['yoy', { queryKey: 'yoy', label: '同比', params: [], columns: [{ column: '月份', role: 'time' as const }] }]])
    expect(chartProblems(chart, queries).join()).toMatch(/不存在/)
  })
})

describe('合计设置', () => {
  it('sumProblem 与后端规则一致', () => {
    expect(sumProblem({ dimension: 'm', values: ['a', 'b'], sumMode: 'legend', sumColumns: ['a'] }, 'bar')).toBe('')
    expect(sumProblem({ dimension: 'm', value: 'a', sumMode: 'legend' }, 'pie')).toMatch(/合计方式须为 header/)
    expect(sumProblem({ value: 'a', sumMode: 'header' }, 'kpi')).toMatch(/不能设置合计/)
    expect(sumProblem({ dimension: 'm', value: 'a', sumMode: 'header', sumColumns: ['b'] }, 'line')).toMatch(/须是数值列之一/)
    expect(sumProblem({ columns: [{ column: 'm' }], sumMode: 'row', sumColumns: ['a'] }, 'table')).toMatch(/不在表格的显示列中/)
    expect(sumProblem({ sumMode: 'row', sumColumns: ['a'] }, 'table')).toBe('')
  })

  it('cleanEncoding：切换类型去掉不支持的合计方式，不显示合计时不留列', () => {
    expect(cleanEncoding('pie', { dimension: 'm', value: 'a', sumMode: 'legend', sumColumns: ['a'] })).toEqual({ dimension: 'm', value: 'a' })
    expect(cleanEncoding('line', { dimension: 'm', value: 'a', sumMode: 'header' }).sumMode).toBe('header')
    expect(cleanEncoding('waterfall', { dimension: 'm', value: 'a', sumMode: 'header' }).sumMode).toBeUndefined()
    expect(cleanEncoding('table', { sumMode: 'row', sumColumns: ['a'] })).toEqual({ sumMode: 'row', sumColumns: ['a'] })
  })
})
