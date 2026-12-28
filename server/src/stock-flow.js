/** 库存流水（OINM）的公共部分：单据类型名称、对方、数值处理。stock-audit.js 与 cost-trace.js 共用 */
const EPS = 1e-6;

const TYPES = {
  '-2': '期初余额', 13: '应收发票', 14: '应收贷项', 15: '销售交货', 16: '销售退货', 18: '采购发票', 19: '采购贷项', 20: '采购收货', 21: '采购退货',
  58: '库存更新', 59: '收货', 60: '发货', 67: '库存转储', 69: '到岸成本', 162: '库存重估', 10000071: '盘点过账', 310000001: '期初余额',
};

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round = (n, d = 6) => (n == null || !Number.isFinite(n) ? null : Number(n.toFixed(d)));
const isZero = (n) => Math.abs(n) < EPS;

function typeName(r) {
  if (r.WorkOrder && Number(r.TransType) === 59) return '生产入库';
  if (r.WorkOrder && Number(r.TransType) === 60) return '生产发料';
  // 采购发票只动金额 = 与收货价的差额
  if (Number(r.TransType) === 18 && isZero(num(r.InQty) - num(r.OutQty))) return '发票价差';
  return TYPES[r.TransType] || `其他（${r.TransType}）`;
}
/** 对方：生产收发写生产订单号，其余写供应商 / 客户 */
const partyOf = (r) => (r.WorkOrder ? `生产订单 ${r.WorkOrder}` : String(r.Party || ''));

module.exports = { EPS, num, round, isZero, typeName, partyOf };
