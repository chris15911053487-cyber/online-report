/** 工作台「单品毛利分析」：条件解析、SQL 参数绑定、数据整形，以及路由权限（真实 fastify，db 换成假 pool） */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const fakeSql = new Proxy({}, { get: (_t, k) => (k === 'MAX' ? -1 : (...a) => ({ type: k, a })) });
const state = { menu: { enabled: true, roles_json: '["admin","leader"]' }, roles: [], calls: [], rows: [], fail: null };
function fakePool() {
  return {
    request() {
      const inputs = {};
      const req = {
        input(n, _t, v) { inputs[n] = v; return req; },
        async query(text) {
          if (/nav_menu_items/.test(text)) return { recordset: state.menu ? [state.menu] : [] };
          if (/user_roles/.test(text)) return { recordset: state.roles.map((r) => ({ role_key: r })) };
          state.calls.push({ text, inputs });
          if (state.fail) throw state.fail;
          return { recordset: state.rows };
        },
      };
      return req;
    },
  };
}
const dbFile = require.resolve(path.join('../src', 'db'));
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { getPool: async () => fakePool(), sql: fakeSql } };

const m = require('../src/item-margin');
const Fastify = require('fastify');

async function app() {
  const f = Fastify();
  f.decorate('authenticate', async (request) => { request.user = { username: 'u1', roles: state.roles }; });
  await f.register(require('../src/routes/item-margin'));
  return f;
}
const post = async (url, payload) => {
  const f = await app();
  const r = await f.inject({ method: 'POST', url, payload });
  await f.close();
  return r;
};
const reset = (p) => Object.assign(state, { menu: { enabled: true, roles_json: '["admin","leader"]' }, roles: ['leader'], calls: [], rows: [], fail: null }, p);

test('物料条件：逗号分隔、开头匹配、= 精确、去重', () => {
  assert.deepEqual(m.parseTokens(' Y01, =J011-028，Y01 ,, = ', '物料'), [{ exact: false, value: 'Y01' }, { exact: true, value: 'J011-028' }]);
  assert.throws(() => m.parseTokens(Array.from({ length: 51 }, (_, i) => `A${i}`).join(','), '物料'), /最多填 50/);
});

test('条件全部参数绑定，通配符转义', () => {
  const input = m.parseInput({ endMonth: '2026-12', months: 6, item: "A_1%,=B'2", itemGroup: ['101'], customer: 'C1', customerGroup: '105', basis: 'invoiced', zeroPrice: false });
  const { where, params } = m.whereOf(input);
  assert.deepEqual(params.map((p) => p.value), ['A~_1~%%', "B'2", 101, 'C1%', 105]);
  assert.doesNotMatch(where, /B'2|A_1/);
  assert.match(where, /E\.Invoiced = 1/);
  assert.match(where, /NOT \(E\.Qty <> 0 AND E\.Rev = 0\)/);
  assert.equal(m.whereOf(m.parseInput({ endMonth: '2026-12' })).where, '');
});

test('条件校验：月数 2~36、口径、组代码', () => {
  assert.throws(() => m.parseInput({ endMonth: '2026-12', months: 37 }), /连续月数/);
  assert.throws(() => m.parseInput({ endMonth: '2026-12', months: 2.5 }), /整数/);
  assert.throws(() => m.parseInput({ endMonth: '2026-13' }));
  assert.throws(() => m.parseInput({ endMonth: '2026-12', basis: 'x' }), /口径/);
  assert.throws(() => m.parseInput({ endMonth: '2026-12', itemGroup: ['1 OR 1=1'] }), /物料组/);
});

test('月份连续、跨年；长表按物料归并', () => {
  assert.deepEqual(m.monthList('2026-02', 4), ['2025-11', '2025-12', '2026-01', '2026-02']);
  assert.equal(m.monthList('2026-12', 36)[0], '2024-01');
  const base = { ItemName: '甲', Spec: '20kg/桶', GroupName: '成品', Uom: '个', AccRev: 0, NoCost: 0, NoPrice: 0, SoldQty: 3, SoldRev: 30, SoldCost: 18 };
  const items = m.shapeItems([{ ...base, ItemCode: 'A', Idx: 0, Qty: 1, Rev: 10, Cost: 6 }, { ...base, ItemCode: 'A', Idx: 2, Qty: 2, Rev: 20, Cost: 12, NoCost: 1 }]);
  assert.deepEqual(items, [{ code: 'A', name: '甲', spec: '20kg/桶', group: '成品', uom: '个', cells: [[0, 1, 10, 6, 0, 0, 0, 3, 30, 18], [2, 2, 20, 12, 0, 1, 0, 3, 30, 18]] }]);
});

const stockRow = (ItemCode, Idx, Qty, Val, p) => ({ ItemCode, Idx, Qty, Val, LastPrice: 5, LastDate: '2026-10-08', ItemName: '乙', Spec: null, GroupName: '原材料', Uom: 'kg', ...p });

test('月底结存 = 首月以前 + 逐月累加；没动过也没结存的不列', () => {
  const s = m.shapeStock([stockRow('R', 0, 100, 500), stockRow('R', 2, -40, -200), stockRow('Z', 0, 0, 0), stockRow('M', 1, 0, 0)], 3);
  assert.deepEqual(s.get('R').stock, { qty: [100, 60, 60], amt: [500, 300, 300], last: 5, lastDate: '2026-10-08' });
  assert.deepEqual(['R', 'Z', 'M'].map((c) => s.get(c).listed), [true, false, true]);
});

test('物料范围：全部 / 有销售 / 没销售；填了客户只列有销售的', () => {
  const items = [{ code: 'A', cells: [[0, 1]] }];
  const stocks = m.shapeStock([stockRow('A', 0, 1, 2), stockRow('R', 0, 100, 500), stockRow('Z', 0, 0, 0)], 2);
  const codes = (b) => m.mergeStock(items, stocks, m.parseInput({ endMonth: '2026-12', months: 2, ...b })).map((x) => x.code);
  assert.deepEqual(codes({}), ['A', 'R']);
  assert.deepEqual(codes({ scope: 'sold' }), ['A']);
  assert.deepEqual(codes({ scope: 'unsold' }), ['R']);
  assert.deepEqual(codes({ customer: 'C1' }), ['A']);
  assert.throws(() => codes({ scope: 'unsold', customerGroup: '105' }), /对不上客户/);
  assert.throws(() => codes({ scope: 'x' }), /物料范围/);
});

test('库存查询只带物料、物料组条件，参数绑定', () => {
  const q = m.stockQuery(m.parseInput({ endMonth: '2026-12', item: "=B'2", itemGroup: '101', customer: 'C1', basis: 'invoiced' }));
  assert.deepEqual(q.params.map((p) => p.value), ["B'2", 101]);
  assert.doesNotMatch(q.text, /B'2/);
});

test('权限跟菜单走：角色不符、菜单停用或不存在都 403，且不取数', async () => {
  for (const p of [{ roles: ['operator'] }, { menu: { enabled: false, roles_json: '["leader"]' } }, { menu: null }]) {
    reset(p);
    for (const url of ['run', 'lines', 'audit', 'export']) assert.equal((await post(`/item-margin/${url}`, {})).statusCode, 403);
    assert.equal(state.calls.length, 0);
  }
  reset({});
  const r = await post('/item-margin/run', { endMonth: '2026-12', months: 3 });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.json(), { months: ['2026-10', '2026-11', '2026-12'], items: [] });
  assert.deepEqual(state.calls[0].inputs, { endMonth: '2026-12', months: 3 });
});

test('参数不对 400；SQL 出错只给管理员看详情', async () => {
  reset({});
  assert.equal((await post('/item-margin/run', { endMonth: '2026-12', months: 1 })).statusCode, 400);
  assert.equal((await post('/item-margin/lines', { endMonth: '2026-12' })).statusCode, 400);
  reset({ fail: new Error('Invalid column name X') });
  let r = await post('/item-margin/run', { endMonth: '2026-12' });
  assert.equal(r.statusCode, 500);
  assert.equal(r.json().detail, undefined);
  reset({ fail: new Error('Invalid column name X'), roles: ['admin'] });
  r = await post('/item-margin/run', { endMonth: '2026-12' });
  assert.match(r.json().detail, /Invalid column/);
});

test('库存审计：日期和仓库参数绑定，返回期初、逐笔累计、期末', async () => {
  reset({ rows: [{ IsOpen: 1, InQty: 100, OutQty: 40, TransValue: 600 }, { IsOpen: 0, TransType: 15, DocDate: '2026-12-03', CreateDate: '2026-12-04', DocNum: '9', Warehouse: '01', Party: '甲', InQty: 0, OutQty: 10, TransValue: -100 }] });
  const d = (await post('/item-margin/audit', { itemCode: 'A', from: '2026-12-01', to: '2026-12-31', whs: "0'1" })).json();
  assert.equal(d.open.CumQty, 60);
  assert.equal(d.rows[0].CumQty, 50);
  assert.deepEqual(d.close, { CumQty: 50, CumAmount: 500, CumPrice: 10 });
  const call = state.calls.find((c) => /IsOpen/.test(c.text));
  assert.deepEqual(call.inputs, { itemCode: 'A', from: '2026-12-01', to: '2026-12-31', whs: "0'1" });
  assert.match(call.text, /^SELECT TOP \(20002\) X\.IsOpen/);
  assert.equal((await post('/item-margin/audit', { itemCode: 'A', from: '2026-12-31', to: '2026-12-01' })).statusCode, 400);
  assert.equal((await post('/item-margin/audit', { itemCode: 'A' })).statusCode, 400);
});

test('导出：另需导出权限，行数可超过看板的 2000 行', async () => {
  const body = { title: '单品毛利', columns: [{ column: 'a', label: '物料' }], rows: Array.from({ length: 2500 }, () => ({ a: 'x' })) };
  reset({});
  assert.equal((await post('/item-margin/export', body)).json().code, 'EXPORT_FORBIDDEN');
  reset({ roles: ['leader', 'export-excel'] });
  const r = await post('/item-margin/export', body);
  assert.equal(r.statusCode, 200);
  assert.match(r.headers['content-type'], /spreadsheetml/);
});
