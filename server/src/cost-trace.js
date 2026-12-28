/**
 * 物料加权价：把一个物料的库存流水从头累加，算截止月底的结存数量、金额、加权价和最近入库价（@compute cost-summary）。
 *
 * 输入行（SQL 已按过账先后排好；相邻的普通出库已合并成一行）：
 *   TransType, DocDate（YYYY-MM-DD）, DocNum, Party, WorkOrder, InQty, OutQty, TransValue（入为正、出为负）, EvalSystem, SapAvg
 *
 * 结存数量 / 金额直接累加流水，加权价 = 结存金额 ÷ 结存数量，不另外套公式，所以和 SAP 过账一致。
 * 逐笔过账和累计结存见 stock-audit.js。
 */
const { EPS, num, round, isZero, typeName } = require('./stock-flow');

const SUMMARY_COLUMNS = { AvgPrice: 'decimal', Qty: 'decimal', Amount: 'decimal', SapAvg: 'decimal', Method: 'nvarchar', LastPrice: 'decimal', NowText: 'nvarchar' };
const METHODS = { A: '移动平均', S: '标准成本', F: '先进先出', B: '批次 / 序列号' };
const INBOUND = ['采购收货', '采购发票', '生产入库', '收货'];

function summarize(rows) {
  if (rows.length === 0) return [];
  let qty = 0;
  let value = 0;
  let last = null;
  for (const r of rows) {
    const dq = num(r.InQty) - num(r.OutQty);
    const dv = num(r.TransValue);
    qty += dq;
    value += dv;
    if (dq > EPS && INBOUND.includes(typeName(r))) last = { date: String(r.DocDate || ''), type: typeName(r), price: dv / dq };
  }
  if (isZero(qty)) qty = 0;
  const { EvalSystem, SapAvg } = rows[0];
  const method = METHODS[EvalSystem] || String(EvalSystem || '');
  return [{
    AvgPrice: qty > EPS ? round(value / qty) : null, Qty: round(qty), Amount: round(value, 2), SapAvg: round(num(SapAvg)), Method: method,
    LastPrice: last ? round(last.price) : null,
    NowText: qty > EPS ? `${method}；最近入库 ${last ? `${last.date} ${last.type}` : '无'}` : `${method}；结存为 0 或负数，没有加权价`,
  }];
}

module.exports = { summarize, SUMMARY_COLUMNS };
