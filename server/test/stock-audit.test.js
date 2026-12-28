const test = require('node:test');
const assert = require('node:assert/strict');
const { audit, auditTable, auditSql, COLUMNS } = require('../src/stock-audit');
const { computeOf, applyCompute } = require('../src/bi-compute');

const open = (InQty, OutQty, TransValue) => ({ IsOpen: 1, TransType: 0, InQty, OutQty, TransValue });
const row = (TransType, DocDate, qty, TransValue, extra = {}) => ({ IsOpen: 0, TransType, DocDate, DocNum: '1', Warehouse: '01', InQty: qty > 0 ? qty : 0, OutQty: qty < 0 ? -qty : 0, TransValue, ...extra });

test('期初 + 逐笔累计 = 期末', () => {
  const r = audit([open(500, 400, 1000), row(20, '2026-12-01', 100, 1200, { Party: '甲' }), row(15, '2026-12-02', -50, -550), row(69, '2026-12-03', 0, 150)]);
  assert.deepEqual(r.open, { CumQty: 100, CumAmount: 1000, CumPrice: 10 });
  assert.deepEqual(r.rows.map((x) => [x.DocType, x.InQty, x.OutQty, x.UnitCost, x.Amount, x.CumQty, x.CumAmount, x.CumPrice]), [
    ['采购收货', 100, null, 12, 1200, 200, 2200, 11],
    ['销售交货', null, 50, 11, -550, 150, 1650, 11],
    ['到岸成本', null, null, null, 150, 150, 1800, 12],
  ]);
  assert.deepEqual([r.inQty, r.outQty, r.amount, r.close.CumQty, r.close.CumAmount], [100, 50, 800, 150, 1800]);
});

test('调拨一出一入抵消；生产收发写生产订单号；负库存没有结存单价', () => {
  const r = audit([open(null, null, null), row(60, '2026-12-01', -5, -50, { WorkOrder: '777' }), row(59, '2026-12-01', 10, 100, { WorkOrder: '778' }), row(67, '2026-12-02', -3, -30), row(67, '2026-12-02', 3, 30, { Warehouse: '02' })]);
  assert.deepEqual(r.rows.map((x) => [x.DocType, x.Party, x.CumQty, x.CumPrice]), [['生产发料', '生产订单 777', -5, null], ['生产入库', '生产订单 778', 5, 10], ['库存转储', '', 2, 10], ['库存转储', '', 5, 10]]);
});

test('看板表格：首尾是期初、期末；区间内没有过账也列出结存；完全没有流水为空', () => {
  const c = computeOf(`${auditSql('@a', '@b')}\n-- @compute stock-audit`);
  const out = applyCompute(c, { rows: [open(10, 0, 100)], truncated: false }, {}, 2000);
  assert.deepEqual(out.rows.map((r) => [r.DocType, r.CumQty]), [['期初结存', 10], ['期末结存', 10]]);
  assert.deepEqual(Object.keys(out.rows[0]).sort(), Object.keys(COLUMNS).sort());
  assert.deepEqual(auditTable([open(null, null, null)]), []);
});
