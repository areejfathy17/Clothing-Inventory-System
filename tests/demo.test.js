'use strict';
/**
 * DemoPlan: the realistic test data must itself be correct, or it would "find"
 * bugs that are not there (or hide real ones).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const DemoPlan = require('../src/server/setup/DemoPlan.js');
const L = require('../src/server/txn/TxnLogic.js');
const CatalogLogic = require('../src/server/catalog/CatalogLogic.js');
const Ids = require('../src/server/core/Ids.js');
const Text = require('../src/server/core/Text.js');
const Config = require('../src/server/core/Config.js');

const letters = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'].map((l, i) => ({ id: 'SZ-L' + i, label: l }));
const shoes = [];
for (let n = 33; n <= 47; n++) shoes.push({ id: 'SZ-S' + n, label: String(n) });
function input(extra) {
  return Object.assign({
    today: '2026-12-05', seed: 2026, norm: Text.normalizeKey,
    units: [{ id: 'UNT-01', name: 'قطعة' }, { id: 'UNT-02', name: 'درزن' }],
    seasons: [{ id: 'SSN-01', name: 'صيفي' }, { id: 'SSN-02', name: 'شتوي' }, { id: 'SSN-03', name: 'جميع المواسم' }, { id: 'SSN-04', name: 'غير محدد' }],
    groups: [{ id: 'SG-0001', name: 'بدون مقاس', isSystem: true, sizes: [] },
             { id: 'SG-0002', name: 'مقاسات حرفية', isSystem: false, sizes: letters },
             { id: 'SG-0003', name: 'مقاسات أحذية', isSystem: false, sizes: shoes },
             { id: 'SG-0004', name: 'مقاسات أعمار', isSystem: false, sizes: [{ id: 'SZ-A1', label: '11-12' }, { id: 'SZ-A2', label: '13-14' }, { id: 'SZ-A3', label: '15-16' }] }],
    existingKeys: {}, users: ['USR-0001', 'USR-0002', 'USR-0003'], counters: { 'TXN:IN:2026': 4 },
    txnNo: Ids.txnNo, counterKey: Ids.txnCounterKey, stockStatus: CatalogLogic.stockStatus
  }, extra || {});
}
const plan = DemoPlan.build(input());

test('DemoPlan: about the agreed size (60 items, ~250 sizes, ~1,500 issues, 2 years)', () => {
  const e = plan.expected;
  assert.ok(e.items >= 58 && e.items <= 62, `items ${e.items}`);
  assert.ok(e.skus >= 220 && e.skus <= 320, `skus ${e.skus}`);
  assert.ok(e.outActive >= 1200 && e.outActive <= 1900, `out ${e.outActive}`);
  assert.ok(e.inActive >= 12 && e.inActive <= 40, `in ${e.inActive}`);
  assert.ok(e.outCancelled > 0 && e.inCancelled === 1 && e.lateRegistrations > 0);
  assert.equal(e.period.start, '2024-12-05');
  assert.equal(e.period.end, '2026-12-04');
  assert.ok(Object.values(e.status).every((n) => n > 0), JSON.stringify(e.status)); // OK, LOW, OUT and NEW all appear
});

test('DemoPlan: balances agree with the movements, nothing ever negative (end of each day)', () => {
  const r = L.reconcile({ balances: plan.balances, lines: plan.lines, headers: plan.headers });
  assert.deepEqual(r.balances, []);
  assert.deepEqual(r.txns, []);
  const timeline = plan.lines.filter((l) => l.Status === 'ACTIVE').map((l) => ({ skuId: l.SkuID, qty: l.Qty, direction: l.Direction, date: l.TxnDate }));
  const skus = plan.skus.map((k) => k.SkuID);
  assert.deepEqual(L.firstNegative(timeline, skus, '2000-01-01'), {});
});

test('DemoPlan: rows are what the system itself writes', () => {
  const cols = (t) => Config.SCHEMA[t].columns.map((c) => c.name);
  const only = (rows, t) => rows.every((r) => Object.keys(r).every((k) => cols(t).includes(k)));
  assert.ok(only(plan.items, 'Items') && only(plan.skus, 'ItemSizes') && only(plan.balances, 'Balances') &&
            only(plan.headers, 'TxnHeaders') && only(plan.lines, 'TxnLines'));
  const days = new Set(plan.headers.map((h) => h.TxnDate));
  assert.ok([...days].every((d) => d >= '2024-12-05' && d <= '2026-12-04'));
  assert.ok(plan.headers.filter((h) => h.Type === 'OUT').every((h) => { const w = new Date(h.TxnDate + 'T00:00:00Z').getUTCDay(); return w !== 5 && w !== 6; }));
  assert.ok(plan.headers.every((h) => h.CreatedAt.slice(0, 10) >= h.TxnDate && h.CreatedAt < '2026-12-05'));
  assert.ok(plan.lines.every((l) => Number.isInteger(l.Qty) && l.Qty > 0));
  // no transaction repeats a size, none exceeds the line limit
  const byTxn = {};
  plan.lines.forEach((l) => (byTxn[l.TxnNo] = byTxn[l.TxnNo] || []).push(l.SkuID));
  assert.ok(Object.values(byTxn).every((s) => new Set(s).size === s.length && s.length <= 200));
  // cancelled = with reason, who and when
  assert.ok(plan.headers.filter((h) => h.Status === 'CANCELLED').every((h) => h.CancelReason && h.CancelledBy && h.CancelledAt && h.Version === 2));
});

test('DemoPlan: numbers continue the counters, in registration order, by registration year', () => {
  const nos = plan.headers.map((h) => h.TxnNo);
  assert.equal(new Set(nos).size, nos.length);
  const in2026 = plan.headers.filter((h) => h.TxnNo.startsWith('IN-2026-')).map((h) => h.TxnNo).sort();
  assert.equal(in2026[0], 'IN-2026-000005'); // after the 4 already in the sheet
  assert.ok(plan.headers.every((h) => h.TxnNo.slice(h.Type.length + 1, h.Type.length + 5) === h.CreatedAt.slice(0, 4)));
  const out = plan.headers.filter((h) => h.Type === 'OUT').sort((a, b) => (a.CreatedAt < b.CreatedAt ? -1 : 1));
  assert.ok(out.every((h, i) => i === 0 || h.TxnNo.slice(4, 8) !== out[i - 1].TxnNo.slice(4, 8) || h.TxnNo > out[i - 1].TxnNo));
  assert.equal(plan.counters['TXN:IN:2026'], 4 + in2026.length);
});

test('DemoPlan: expected totals = sums of the rows; same seed = same data; existing names are skipped', () => {
  const unitName = { 'UNT-01': 'قطعة', 'UNT-02': 'درزن' };
  const sum = {};
  plan.lines.filter((l) => l.Status === 'ACTIVE').forEach((l) => {
    const u = unitName[l.UnitID];
    sum[u] = sum[u] || { received: 0, issued: 0 };
    sum[u][l.Direction > 0 ? 'received' : 'issued'] += l.Qty;
  });
  plan.expected.perUnit.forEach((p) => {
    assert.equal(p.received, sum[p.unit].received);
    assert.equal(p.issued, sum[p.unit].issued);
    assert.equal(p.remaining, p.received - p.issued);
  });
  assert.deepEqual(DemoPlan.build(input()).expected, plan.expected);
  const again = DemoPlan.build(input({ existingKeys: { [Text.normalizeKey('عباءه نسائيه')]: true } }));
  assert.deepEqual(again.skipped, ['عباءة نسائية']);
  assert.ok(!again.items.some((i) => i.Name === 'عباءة نسائية'));
});
