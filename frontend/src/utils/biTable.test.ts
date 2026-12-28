import { describe, expect, it } from 'vitest'
import { applyColumnFilters, expandSubColumns, filterRows, isColumnFilterOn, listFilters, sortRows, splitTotalRows, sumColumns, summableColumns, toggleSort, toTsv } from './biTable'

const rows = [
  { No: 'A-10', Name: '客户乙', Amt: '1200.5', Rate: 0.1, Code: '007' },
  { No: 'A-2', Name: '客户甲', Amt: 300, Rate: 0.2, Code: '010' },
  { No: 'A-3', Name: null, Amt: null, Rate: null, Code: '' },
]
const cols = [{ column: 'No' }, { column: 'Name' }, { column: 'Amt', format: 'money' as const }, { column: 'Rate', format: 'percent' as const }, { column: 'Code' }]

describe('toggleSort', () => {
  it('升序 → 降序 → 取消；Shift 追加多列', () => {
    let s = toggleSort([], 'Amt', false)
    expect(s).toEqual([{ column: 'Amt', dir: 'asc' }])
    s = toggleSort(s, 'Amt', false)
    expect(s).toEqual([{ column: 'Amt', dir: 'desc' }])
    expect(toggleSort(s, 'Amt', false)).toEqual([])
    s = toggleSort(s, 'Name', true)
    expect(s).toEqual([{ column: 'Amt', dir: 'desc' }, { column: 'Name', dir: 'asc' }])
    expect(toggleSort(s, 'Name', false)).toEqual([{ column: 'Name', dir: 'desc' }])
  })
})

describe('sortRows', () => {
  it('数字按数值（含数字文本）、文本按自然顺序，空值总在最后', () => {
    expect(sortRows(rows, [{ column: 'Amt', dir: 'asc' }]).map((r) => r.No)).toEqual(['A-2', 'A-10', 'A-3'])
    expect(sortRows(rows, [{ column: 'Amt', dir: 'desc' }]).map((r) => r.No)).toEqual(['A-10', 'A-2', 'A-3'])
    expect(sortRows(rows, [{ column: 'No', dir: 'asc' }]).map((r) => r.No)).toEqual(['A-2', 'A-3', 'A-10'])
  })
  it('不排序时原样返回', () => {
    expect(sortRows(rows, [])).toBe(rows)
  })
})

describe('filterRows', () => {
  it('搜索任一列（按显示文字）+ 按列筛选，不区分大小写', () => {
    expect(filterRows(rows, cols, '甲', {}).map((r) => r.No)).toEqual(['A-2'])
    expect(filterRows(rows, cols, '1,200.50', {}).map((r) => r.No)).toEqual(['A-10']) // 金额按千分位显示
    expect(filterRows(rows, cols, 'a-', { Name: '乙' }).map((r) => r.No)).toEqual(['A-10'])
    expect(filterRows(rows, cols, '', { Name: '  ' })).toBe(rows)
  })
})

describe('名称下的小字列（规格）', () => {
  const cs = [{ column: 'Name', subColumn: 'Spec', subLabel: '规格' }]
  const rs = [{ Name: '胶水', Spec: '20g/支' }, { Name: '胶带', Spec: null }]
  it('搜索和按列筛选都认；复制时单独一列', () => {
    expect(filterRows(rs, cs, '20G', {})).toEqual([rs[0]])
    expect(filterRows(rs, cs, '', { Name: '20g' })).toEqual([rs[0]])
    expect(toTsv(expandSubColumns(cs), rs, (c) => ('label' in c && c.label) || c.column)).toBe('Name\t规格\n胶水\t20g/支\n胶带\t')
    expect(expandSubColumns([...cs, { column: 'Spec' }])).toHaveLength(2)
  })
})

describe('合计', () => {
  it('有语义按语义（度量、非百分比）；没有语义时全是数字才合计；编码文本也算数字，所以有语义时以语义为准', () => {
    expect(summableColumns(cols, rows)).toEqual(['Amt', 'Code'])
    const sem = [
      { column: 'Amt', role: 'measure' as const },
      { column: 'Code', role: 'dimension' as const },
      { column: 'Rate', role: 'measure' as const, format: 'percent' as const },
    ]
    expect(summableColumns(cols, rows, sem)).toEqual(['Amt'])
    expect(sumColumns(rows, ['Amt'])).toEqual({ Amt: 1500.5 })
  })
})

describe('toTsv', () => {
  it('表头用显示名，数字不加千分位，制表符 / 换行替换掉', () => {
    const t = toTsv(cols.slice(0, 3), [{ No: 'A\t1', Name: '多\n行', Amt: '1200.5' }], (c) => (c.column === 'Amt' ? '金额' : c.column))
    expect(t).toBe('No\tName\t金额\nA 1\t多 行\t1200.5')
  })
})

describe('listFilters', () => {
  const data = ['紧急', '紧急', '偏低', '充足', '不常用'].map((Level, i) => ({ No: i, Level }))
  const groups = [{ label: '需关注', values: ['紧急', '偏低'] }, { label: '不常用', values: ['不常用'] }]
  const count = (gs: { label: string; rows: unknown[] }[]) => gs.map((g) => [g.label, g.rows.length])
  it('分类 + 全部，单个等级另列，与分类同名的不重复', () => {
    const r = listFilters(data, { title: 'No', level: 'Level', groups, tones: { 紧急: 'danger', 偏低: 'warning', 充足: 'success', 不常用: 'muted' } })
    expect(count(r.groups)).toEqual([['需关注', 3], ['不常用', 1], ['全部', 5]])
    expect(count(r.levels)).toEqual([['紧急', 2], ['偏低', 1], ['充足', 1]])
  })
  it('没配等级列或分类时没有筛选项', () => {
    expect(listFilters(data, { title: 'No', groups })).toEqual({ groups: [], levels: [] })
  })
})

describe('applyColumnFilters', () => {
  const data = [
    { No: 'B501-01', Lv: '紧急', Days: 0, Rate: 0.05 },
    { No: 'B501-02', Lv: '偏低', Days: '14.6', Rate: 0.2 },
    { No: 'F511-01', Lv: '充足', Days: 90, Rate: 0.5 },
    { No: 'F511-02', Lv: null, Days: null, Rate: null },
  ]
  const nos = (f: Parameters<typeof applyColumnFilters>[1], sem?: Parameters<typeof applyColumnFilters>[2]) => applyColumnFilters(data, f, sem).map((r) => r.No)
  it('文字包含、勾选值、数字范围，多列同时满足', () => {
    expect(nos({ No: { text: ' b501 ' } })).toEqual(['B501-01', 'B501-02'])
    expect(nos({ Lv: { values: ['紧急', '充足'] } })).toEqual(['B501-01', 'F511-01'])
    expect(nos({ No: { text: 'b501' }, Days: { min: '1' } })).toEqual(['B501-02'])
  })
  it('数字含边界，0 有效，空值不满足范围；按显示口径比较', () => {
    expect(nos({ Days: { max: '0' } })).toEqual(['B501-01'])
    expect(nos({ Days: { min: '15' } }, [{ column: 'Days', role: 'measure', format: 'integer' }])).toEqual(['B501-02', 'F511-01'])
    expect(nos({ Rate: { min: '20' } }, [{ column: 'Rate', role: 'measure', format: 'percent' }])).toEqual(['B501-02', 'F511-01'])
  })
  it('空条件不筛', () => {
    expect(isColumnFilterOn({ text: ' ', min: '', values: [] })).toBe(false)
    expect(nos({ No: { text: '' }, Days: {} })).toHaveLength(4)
  })
})

describe('按正负分开小计', () => {
  const def = { column: 'q', positive: '卖出', negative: '退货', zero: '仅退款', ratios: [{ column: 'u', top: 'c', bottom: 'q' }] }
  it('小计行的比例按合计算；全是正数时不显示', () => {
    const rows = [{ q: 100, c: 800 }, { q: 300, c: 3200 }, { q: -200, c: -3000 }]
    expect(splitTotalRows(rows, ['q', 'c'], def)).toEqual([{ label: '卖出', values: { q: 400, c: 4000, u: 10 } }, { label: '退货', values: { q: -200, c: -3000, u: 15 } }])
    expect(splitTotalRows(rows.slice(0, 2), ['q'], def)).toEqual([])
    expect(splitTotalRows(rows, ['q'], undefined)).toEqual([])
  })
})
