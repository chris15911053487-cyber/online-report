import { describe, expect, it } from 'vitest'
import { avgPrice, itemSeries, itemTotal, itemWarn, stockTotal, auditBarMax, auditTable, barMax, barWidth, buildMargin, changeOf, defaultPicks, docMetric, docSplit, formatMetric, lineOption, metricValue, monthRange, niceTicks, sparkOf, sumAggs, togglePick, warnText, zeroAgg, type AuditRow, type Picks } from './itemMargin'

const res = {
  months: ['2026-10', '2026-11', '2026-12'],
  items: [
    { code: 'A', name: '甲', group: '成品', uom: '个', cells: [[0, 10, 100, 60, 0, 0, 0, 10, 100, 60], [2, 10, 120, 90, 20, 1, 0, 10, 120, 90]] },
    { code: 'B', name: '乙', group: '成品', uom: '个', cells: [[0, 5, 50, 250, 0, 0, 1, 5, 50, 250]] },
    { code: '(无物料编码)', name: '服务 / 费用类', group: '', uom: '', cells: [[0, 0, 9999, 0, 0, 0, 0, 0, 0, 0]] },
  ],
}

describe('库存审计', () => {
  const zero = { CumQty: 0, CumAmount: 0, CumPrice: null }
  it('首尾加期初、期末；没有流水也没有结存时为空', () => {
    const open = { CumQty: 5, CumAmount: 50, CumPrice: 10 }
    expect(auditTable({ open, rows: [], inQty: 0, outQty: 0, amount: 0, close: open }).map((r) => [r.DocType, r.CumQty])).toEqual([['期初结存', 5], ['期末结存', 5]])
    expect(auditTable({ open: zero, rows: [], inQty: 0, outQty: 0, amount: 0, close: zero })).toEqual([])
  })
  it('背景条刻度：两列共用，离谱的结存单价不把其他条压没', () => {
    const rows = (list: [number | null, number][]) => list.map(([UnitCost, CumPrice]) => ({ UnitCost, CumPrice }) as AuditRow)
    expect(auditBarMax(rows([[10, 12], [null, 11]]))).toBe(12)
    expect(auditBarMax(rows([[10, 66266]]))).toBe(20)
    expect(auditBarMax(rows([[null, 9]]))).toBe(9)
  })
  it('日期区间 = 首月 1 日到末月最后一天', () => {
    expect(monthRange(['2025-12', '2026-01', '2026-02'])).toEqual({ from: '2025-12-01', to: '2026-02-28' })
  })
})

describe('汇总', () => {
  const d = buildMargin(res)
  it('按毛利从高到低，合计 = 各月相加，没销售的月份为空', () => {
    expect(d.items.map((x) => x.code)).toEqual(['(无物料编码)', 'A', 'B'])
    const a = d.items[1]
    expect(a.tot).toEqual({ qty: 20, rev: 220, cost: 150, accRev: 20, noCost: 1, noPrice: 0, soldQty: 20, soldRev: 220, soldCost: 150 })
    expect(a.m[1]).toBeNull()
    expect(d.empty).toEqual(['2026-11'])
    expect(d.all.tot.rev).toBe(10269)
  })
  it('毛利率按合计算，不是各月平均；单价除以数量', () => {
    const t = d.items[1].tot
    expect(metricValue(t, '毛利率 %')).toBe(31.82)
    expect(metricValue(t, '单位售价')).toBe(11)
    expect(metricValue(t, '单位成本')).toBe(7.5)
    expect(metricValue(d.items[0].tot, '单位售价')).toBeNull()
    expect(metricValue(null, '毛利')).toBeNull()
    expect(sumAggs([null, null])).toBeNull()
  })
  it('末月较首月、提示、格式', () => {
    expect(changeOf([null, 10, null, 12.5])).toBe(2.5)
    expect(changeOf([null, 10])).toBeNull()
    expect(warnText(d.items[1].tot)).toBe('缺成本 1 行')
    expect(formatMetric(1234.5, '收入')).toBe('1,234.50')
    expect(formatMetric(27.26214, '单位成本')).toBe('27.2621')
    expect(formatMetric(40.1, '毛利率 %')).toBe('40.10%')
    expect(formatMetric(null, '收入')).toBe('—')
  })
})

describe('没有销售的物料', () => {
  const stock = (qty: number[], amt: number[]) => ({ qty, amt, last: 5, lastDate: '2026-10-08' })
  const info = { name: '', group: '原材料', uom: 'kg', cells: [] }
  const d = buildMargin({
    months: res.months,
    items: [
      { ...res.items[1], stock: stock([0, 0, -2], [0, 0, -10]) },
      { ...info, code: 'R1', stock: stock([100, 60, 0], [500, 330, 0]) },
      { ...info, code: 'R2', stock: stock([10, 10, 10], [40, 40, 45]) },
      { ...info, code: 'R3', stock: stock([1, 1, 1], [0, 0, 0]) },
    ],
  })
  const by = (c: string) => d.items.find((x) => x.code === c)!
  it('排在有销售的后面（亏本的也在前），按结存金额从大到小；不影响收入合计', () => {
    expect(d.items.map((x) => x.code)).toEqual(['B', 'R2', 'R1', 'R3'])
    expect(d.all.tot.rev).toBe(50)
    expect(stockTotal(d.items)).toBe(35)
  })
  it('收入、毛利为空，不是 0；加权价 = 结存金额 ÷ 结存数量，结存不大于 0 时没有', () => {
    expect([itemTotal(by('R2'), '收入'), itemTotal(by('R2'), '毛利')]).toEqual([null, null])
    expect(itemSeries(by('R1'), '月底加权价')).toEqual([5, 5.5, null])
    expect(itemTotal(by('R2'), '月底加权价')).toBe(4.5)
    expect(avgPrice(by('B'), -1)).toBeNull()
  })
  it('提示、默认对比', () => {
    expect([itemWarn(by('R1')), itemWarn(by('R3')), itemWarn(by('B'))]).toEqual(['没有销售', '没有销售；有结存但没有成本', '售价为 0 有 1 行；结存为负'])
    expect(defaultPicks(d, []).map(([c]) => c)).toEqual(['B'])
    expect(defaultPicks({ ...d, items: d.items.filter((x) => !x.sold) }, []).map(([c]) => c)).toEqual(['R2', 'R1', 'R3'])
  })
})

describe('退货（真实单据 Y01-011，2026-07）', () => {
  const docs = [[100, 1327.43, 856.59], [20, 265.49, 171.32], [300, 3982.3, 3268.06], [-200, -2654.87, -3047.55], [20, 265.49, 304.75]].map(([Qty, Rev, Cost]) => ({ Qty, Rev, Cost }))
  it('单位成本只算卖出的；净收入为负时没有毛利率', () => {
    const m = { ...zeroAgg(), qty: 240, rev: 3185.84, cost: 1553.17, soldQty: 440, soldRev: 5840.71, soldCost: 4600.72 }
    expect(metricValue(m, '单位成本')).toBe(10.4562)
    expect(metricValue(m, '成本')).toBe(1553.17)
    const neg = { ...zeroAgg(), qty: -240, rev: -2477.87, cost: -2754.11 }
    expect([metricValue(neg, '毛利率 %'), metricValue(neg, '单位成本'), metricValue(neg, '毛利')]).toEqual([null, null, 276.24])
  })
  it('卖出、退货分开小计；退货行的单价照常显示，只退钱的没有', () => {
    const s = docSplit(docs)
    expect(s.map((x) => [x.label, x.Qty, docMetric(x, '单位成本')])).toEqual([['卖出', 440, 10.4562], ['退货', -200, 15.2378]])
    expect(docMetric(s[1], '毛利率 %')).toBe(-14.79)
    expect(docSplit(docs.slice(0, 3))).toEqual([])
    expect(docMetric({ Qty: 0, Rev: -50, Cost: 0 }, '毛利率 %')).toBeNull()
  })
})

describe('单元格背景条', () => {
  it('从 0 起按同一上限算；空、0、负数不画', () => {
    const max = barMax([20, null, 5, -3])
    expect(max).toBe(20)
    expect([20, 5, null, 0, -3].map((v) => barWidth(v, max))).toEqual([100, 25, 0, 0, 0])
    expect(barWidth(1, barMax([null]))).toBe(0)
  })
})

describe('对比勾选', () => {
  const d = buildMargin(res)
  it('默认取毛利绝对值最大的，不含无物料编码；沿用上次的颜色', () => {
    expect(defaultPicks(d, [])).toEqual([['B', 0], ['A', 1]])
    expect(defaultPicks(d, [['A', 3], ['没有了', 0]])).toEqual([['A', 3]])
  })
  it('去掉后空出的颜色给下一个；最多 6 个', () => {
    const p: Picks = [['A', 0], ['B', 1], ['C', 2]]
    expect(togglePick(p, 'B')).toEqual([['A', 0], ['C', 2]])
    expect(togglePick([['A', 0], ['C', 2]], 'D')).toEqual([['A', 0], ['C', 2], ['D', 1]])
    expect(togglePick(['A', 'B', 'C', 'D', 'E', 'F'].map((c, i) => [c, i]), 'G')).toBeNull()
  })
})

describe('图', () => {
  it('刻度整齐并包住数据', () => {
    expect(niceTicks(0, 97)).toEqual([0, 25, 50, 75, 100])
    expect(niceTicks(5, 5).length).toBeGreaterThan(1)
    const t = niceTicks(-3, 12)
    expect(t[0]).toBeLessThanOrEqual(-3)
    expect(t).toContain(0)
  })
  it('金额从 0 起，单价不从 0 起；线尾名称错开；没有数返回空', () => {
    const series = [0, 1].map((slot) => ({ name: `n${slot}`, label: `l${slot}`, slot, vals: [100, 101 + slot * 0.01] }))
    const o = { months: ['2026-11', '2026-12'], series, height: 220, endLabels: true }
    expect((lineOption({ ...o, metric: '收入' }) as { yAxis: { min: number } }).yAxis.min).toBe(0)
    const u = lineOption({ ...o, metric: '单位成本' }) as { yAxis: { min: number }; series: { endLabel: { offset: number[] } }[] }
    expect(u.yAxis.min).toBeGreaterThan(90)
    expect(Math.abs(u.series[0].endLabel.offset[1] - u.series[1].endLabel.offset[1])).toBeGreaterThan(10)
    expect(lineOption({ ...o, metric: '收入', series: [{ name: 'x', label: 'x', slot: 0, vals: [null, null] }] })).toBeNull()
  })
  it('迷你走势：百分比至少按 10 个百分点画，小波动是平缓的线', () => {
    const ys = sparkOf([40, 41], '毛利率 %', 92, 20)[0].map((p) => p.y)
    expect(Math.abs(ys[0] - ys[1])).toBeCloseTo(1.2)
  })
})
