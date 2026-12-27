const test = require('node:test');
const assert = require('node:assert/strict');
const { summarize, lines, composition, windowStart } = require('../src/cost-trace');

const row = (TransType, DocDate, DocNum, qty, TransValue, extra = {}) => ({
  TransType, DocDate, DocNum, Party: '', InQty: qty > 0 ? qty : 0, OutQty: qty < 0 ? -qty : 0, TransValue, EvalSystem: 'A', SapAvg: 0, ...extra,
});
const base = [row(310000001, '2026-01-01', '1', 100, 1000), row(20, '2026-03-05', '1023', 100, 1200, { Party: 'A' }), row(20, '2026-03-18', '1051', 200, 2600, { Party: 'B' })];
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, `${a} ≠ ${b}`);
const total = (rows, k) => rows.reduce((s, r) => s + (r[k] || 0), 0);

test('加权价：逐笔入库前后与期初合并', () => {
  const out = lines(base, { endMonth: '2026-03', months: 1 });
  assert.deepEqual(out.map((r) => [r.SourceType, r.AvgBefore, r.AvgAfter]), [['采购收货', 11, 12], ['采购收货', 10, 11], ['期初结存', null, 10]]);
  assert.deepEqual(lines(base, { endMonth: '2026-06', months: 1 }).map((r) => [r.SourceType, r.Qty, r.AvgAfter]), [['期初结存', 400, 12]]);
});

test('构成：各来源占比，贡献相加 = 加权价；出库后按同比例减少', () => {
  const c = composition(base);
  assert.deepEqual(c.map((r) => [r.DocNum, r.QtyShare]), [['1051', 0.5], ['1023', 0.25], ['1', 0.25]]);
  close(total(c, 'Contribution'), 12);
  const after = composition([...base, row(15, '2026-04-01', '9', -200, -2400), row(20, '2026-04-02', '1060', 200, 2800)]);
  assert.deepEqual(after.map((r) => [r.DocNum, r.RemainQty]), [['1060', 200], ['1051', 100], ['1023', 50], ['1', 50]]);
  close(total(after, 'Contribution'), 13);
  close(total(after, 'QtyShare'), 1);
});

test('只动金额的到岸成本单独成一行，普通出库不列', () => {
  const rows = [...base, row(60, '2026-04-01', '', -100, -1200), row(69, '2026-04-03', '7', 0, 300)];
  const out = lines(rows, { endMonth: '2026-04', months: 1 });
  assert.deepEqual(out.map((r) => r.SourceType), ['到岸成本', '期初结存']);
  assert.equal(out[0].AvgAfter, 13);
  assert.equal(out[0].UnitPrice, null);
  close(total(composition(rows), 'Contribution'), 13);
});

test('采购退货按原价退：差额记入出库价差，贡献仍等于加权价', () => {
  const rows = [...base, row(21, '2026-04-01', '5', -100, -1300)];
  const c = composition(rows);
  assert.ok(c.some((r) => r.SourceType === '出库价差'));
  close(total(c, 'Contribution'), (4800 - 1300) / 300);
});

test('负库存后再入库：剩余全部算这张单；结存为 0 时没有构成', () => {
  const rows = [row(15, '2026-01-01', '', -50, -500), row(20, '2026-01-02', '8', 150, 1800)];
  const c = composition(rows);
  assert.deepEqual(c.map((r) => [r.DocNum, r.RemainQty]), [['8', 100]]);
  close(c[0].Contribution, 13);
  const zero = [row(20, '2026-01-01', '8', 10, 100), row(15, '2026-01-02', '', -10, -100)];
  assert.deepEqual(composition(zero), []);
  assert.equal(summarize(zero)[0].AvgPrice, null);
});

test('生产入库带生产订单号；非移动平均不给构成', () => {
  const rows = [row(59, '2026-01-01', '30', 10, 55, { WorkOrder: '777' })];
  assert.deepEqual([composition(rows)[0].SourceType, composition(rows)[0].DocNum, composition(rows)[0].Party], ['生产入库', '30', '生产订单 777']);
  assert.throws(() => composition(rows.map((r) => ({ ...r, EvalSystem: 'F' }))), /先进先出/);
  assert.deepEqual(composition([]), []);
});

test('来源很多时合并尾部，合计不变', () => {
  const rows = Array.from({ length: 50 }, (_, i) => row(20, '2026-01-01', String(i), 10, 100 + i));
  const c = composition(rows);
  assert.equal(c.length, 31);
  assert.equal(c[30].SourceType, '其余 20 笔');
  close(total(c, 'Contribution'), summarize(rows)[0].AvgPrice);
});

test('窗口第一天跨年', () => {
  assert.equal(windowStart({ endMonth: '2026-02', months: 6 }), '2025-09-01');
});
