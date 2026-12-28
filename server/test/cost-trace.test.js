const test = require('node:test');
const assert = require('node:assert/strict');
const { summarize } = require('../src/cost-trace');

const row = (TransType, DocDate, qty, TransValue, extra = {}) => ({ TransType, DocDate, InQty: qty > 0 ? qty : 0, OutQty: qty < 0 ? -qty : 0, TransValue, EvalSystem: 'A', SapAvg: 12, ...extra });

test('加权价 = 结存金额 ÷ 结存数量，带最近入库价', () => {
  const [s] = summarize([row(310000001, '2026-01-01', 100, 1000), row(20, '2026-03-05', 100, 1200), row(60, '2026-03-06', -50, -550), row(69, '2026-03-07', 0, 150)]);
  assert.deepEqual([s.AvgPrice, s.Qty, s.Amount, s.LastPrice, s.SapAvg], [12, 150, 1800, 12, 12]);
  assert.equal(s.NowText, '移动平均；最近入库 2026-03-05 采购收货');
});

test('结存为 0 或负数时没有加权价；没有流水时为空', () => {
  assert.equal(summarize([row(20, '2026-01-01', 10, 100), row(15, '2026-01-02', -10, -100)])[0].AvgPrice, null);
  assert.equal(summarize([row(15, '2026-01-02', -10, -100)])[0].AvgPrice, null);
  assert.deepEqual(summarize([]), []);
});
