const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/server/txn/TxnLogic.js');
const Dates = require('../src/server/core/Dates.js');
const Messages = require('../src/server/core/Messages.js');

const cat = L.indexCatalog({
  items: [
    { ItemID: 'ITM-1', Name: 'تيشيرت', Category: 'F', UnitID: 'UNT-01', SizeGroupID: 'SG-2', Status: 'ACTIVE' },
    { ItemID: 'ITM-2', Name: 'حجاب', Category: 'F', UnitID: 'UNT-03', SizeGroupID: 'SG-1', Status: 'ACTIVE' },
    { ItemID: 'ITM-3', Name: 'شال قديم', Category: 'M', UnitID: 'UNT-01', SizeGroupID: 'SG-1', Status: 'ARCHIVED' }
  ],
  groups: [{ GroupID: 'SG-1', IsSystem: true }, { GroupID: 'SG-2', IsSystem: false }],
  sizes: [
    { SizeID: 'SZ-S', GroupID: 'SG-2', Label: 'S', Status: 'ACTIVE' },
    { SizeID: 'SZ-M', GroupID: 'SG-2', Label: 'M', Status: 'ACTIVE' },
    { SizeID: 'SZ-X', GroupID: 'SG-2', Label: 'XL', Status: 'ARCHIVED' }
  ],
  skus: [
    { SkuID: 'SKU-1', ItemID: 'ITM-1', SizeID: 'SZ-S', Status: 'ACTIVE' },
    { SkuID: 'SKU-2', ItemID: 'ITM-1', SizeID: 'SZ-M', Status: 'ACTIVE' },
    { SkuID: 'SKU-3', ItemID: 'ITM-1', SizeID: 'SZ-X', Status: 'ARCHIVED' },
    { SkuID: 'SKU-9', ItemID: 'ITM-2', SizeID: '', Status: 'ACTIVE' },
    { SkuID: 'SKU-7', ItemID: 'ITM-3', SizeID: '', Status: 'ACTIVE' }
  ]
});

test('parseQty: positive whole numbers only', () => {
  assert.equal(L.parseQty(12), 12);
  assert.equal(L.parseQty(' 40 '), 40);
  for (const bad of [0, -1, 1.5, '1.5', '1e3', '', ' ', null, undefined, 'abc', '٣']) assert.ok(Number.isNaN(L.parseQty(bad)), String(bad));
});

test('validateLines: valid lines resolve to SKUs with unit/category snapshot', () => {
  const v = L.validateLines([{ itemId: 'ITM-1', sizeId: 'SZ-S', qty: '10' }, { itemId: 'ITM-2', sizeId: '', qty: 5 }], cat, { maxLines: 200, largeQty: 500 });
  assert.equal(v.fatal, null);
  assert.deepEqual(v.errors, []);
  assert.deepEqual(v.lines.map((l) => [l.skuId, l.qty, l.unitId, l.category, l.label]),
    [['SKU-1', 10, 'UNT-01', 'F', 'S'], ['SKU-9', 5, 'UNT-03', 'F', '']]);
});

test('validateLines: reports ALL problems at once, by item and size', () => {
  const v = L.validateLines([
    { itemId: 'ITM-1', sizeId: 'SZ-S', qty: 0 },      // bad qty
    { itemId: 'ITM-1', sizeId: 'SZ-M', qty: 3 },      // ok
    { itemId: 'ITM-1', sizeId: 'SZ-M', qty: 4 },      // duplicate
    { itemId: 'ITM-3', sizeId: '', qty: 1 },          // archived item
    { itemId: 'ITM-1', sizeId: '', qty: 1 },          // size required
    { itemId: 'ITM-1', sizeId: 'SZ-X', qty: 1 },      // disabled size
    { itemId: 'ITM-2', sizeId: 'SZ-S', qty: 1 }       // no-size item given a size
  ], cat, { maxLines: 200 });
  assert.deepEqual(v.errors.map((e) => [e.index, e.code]), [
    [0, 'ERR-TXN-QTY'], [2, 'ERR-TXN-DUP'], [3, 'ERR-TXN-ITEM'], [4, 'ERR-TXN-SIZEREQ'], [5, 'ERR-TXN-SIZE'], [6, 'ERR-TXN-SIZE']
  ]);
  assert.equal(v.lines.length, 1);
  assert.equal(Messages.format(v.errors[0].code, v.errors[0].params), '«تيشيرت» مقاس S: الكمية يجب أن تكون عددًا صحيحًا أكبر من صفر.');
});

test('validateLines: empty, too many lines, large quantities', () => {
  assert.equal(L.validateLines([], cat).fatal.code, 'ERR-TXN-EMPTY');
  assert.equal(L.validateLines(null, cat).fatal.code, 'ERR-TXN-EMPTY');
  const many = Array.from({ length: 3 }, () => ({ itemId: 'ITM-2', sizeId: '', qty: 1 }));
  assert.deepEqual(L.validateLines(many, cat, { maxLines: 2 }).fatal, { code: 'ERR-TXN-MAXLINES', params: { max: 2 } });
  const v = L.validateLines([{ itemId: 'ITM-1', sizeId: 'SZ-S', qty: 501 }, { itemId: 'ITM-1', sizeId: 'SZ-M', qty: 500 }], cat, { largeQty: 500 });
  assert.equal(v.errors.length, 0);
  assert.deepEqual(v.large.map((l) => [l.index, l.qty]), [[0, 501]]); // "more than" 500, not 500 itself
});

test('checkDate: no future, past needs permission', () => {
  const today = '2026-12-02';
  assert.equal(L.checkDate('2026-12-02', today, false, Dates.isIso), null);
  assert.equal(L.checkDate('2026-12-03', today, true, Dates.isIso), 'ERR-TXN-FUTURE');
  assert.equal(L.checkDate('2026-11-30', today, false, Dates.isIso), 'ERR-TXN-BACKDATE');
  assert.equal(L.checkDate('2026-11-30', today, true, Dates.isIso), null);
  assert.equal(L.checkDate('2026-02-30', today, true, Dates.isIso), 'ERR-TXN-DATE');
  assert.equal(L.checkDate('', today, true, Dates.isIso), 'ERR-TXN-DATE');
});

test('applyLines: adds quantities, keeps the LATEST date, totals per unit', () => {
  const bal = { 'SKU-1': { Qty: 5, LastTxnDate: '2026-12-01' }, 'SKU-9': { Qty: 0, LastTxnDate: '' } };
  const lines = [{ skuId: 'SKU-1', qty: 10, unitId: 'UNT-01' }, { skuId: 'SKU-9', qty: 3, unitId: 'UNT-03' }];
  assert.deepEqual(L.applyLines(bal, lines, 1, '2026-11-20'), {
    'SKU-1': { Qty: 15, LastTxnDate: '2026-12-01' },   // back-dated IN does not move the date back
    'SKU-9': { Qty: 3, LastTxnDate: '2026-11-20' }
  });
  assert.equal(L.applyLines(bal, [{ skuId: 'SKU-1', qty: 2 }], -1, '2026-12-02')['SKU-1'].Qty, 3);
  assert.deepEqual(L.totalsByUnit(lines.concat([{ skuId: 'SKU-2', qty: 4, unitId: 'UNT-01' }])), { 'UNT-01': 14, 'UNT-03': 3 });
  assert.equal(bal['SKU-1'].Qty, 5); // input not mutated
});

test('firstNegative: cancelling an IN whose stock was issued later is refused', () => {
  const others = [  // the cancelled IN of 10 on 2026-12-01 is already removed from this list
    { skuId: 'A', qty: 5, direction: 1, date: '2026-11-20' },
    { skuId: 'A', qty: 8, direction: -1, date: '2026-12-03' },   // issued 8 after the cancelled IN
    { skuId: 'A', qty: 20, direction: 1, date: '2026-12-10' },
    { skuId: 'B', qty: 3, direction: 1, date: '2026-12-01' }
  ];
  assert.deepEqual(L.firstNegative(others, ['A', 'B'], '2026-12-01'), { A: '2026-12-03' });
});

test('firstNegative: end-of-day balance, earlier dates ignored, no OUT = always fine', () => {
  // same day IN 5 and OUT 5 -> end of day 0: fine
  assert.deepEqual(L.firstNegative([{ skuId: 'A', qty: 5, direction: 1, date: '2026-12-01' },
                                    { skuId: 'A', qty: 5, direction: -1, date: '2026-12-01' }], ['A'], '2026-12-01'), {});
  // a pre-existing negative before fromDate is not blamed on this change
  assert.deepEqual(L.firstNegative([{ skuId: 'A', qty: 2, direction: -1, date: '2026-11-01' },
                                    { skuId: 'A', qty: 5, direction: 1, date: '2026-11-15' }], ['A'], '2026-12-01'), {});
  assert.deepEqual(L.firstNegative([], ['A'], '2026-12-01'), {});
});

test('cleanReason: required, trimmed, 3..500 chars', () => {
  assert.equal(L.cleanReason('  خطأ   في الوحدة '), 'خطأ في الوحدة');
  assert.equal(L.cleanReason(''), null);
  assert.equal(L.cleanReason('  ab '), null);
  assert.equal(L.cleanReason('x'.repeat(501)), null);
});

test('shortages: OUT lines above the current balance, with what is available', () => {
  const lines = [{ skuId: 'A', qty: 5 }, { skuId: 'B', qty: 4 }, { skuId: 'C', qty: 1 }, { skuId: 'A2', qty: 3 }];
  assert.deepEqual(L.shortages(lines, { A: 5, B: 3, A2: -2 }), [
    { index: 1, available: 3 }, { index: 2, available: 0 }, { index: 3, available: 0 }
  ]);
  assert.deepEqual(L.shortages([{ skuId: 'A', qty: 5 }], { A: 5 }), []); // exactly the balance is allowed
});

test('firstNegative: back-dated OUT before the stock arrived is caught', () => {
  const timeline = [
    { skuId: 'A', qty: 10, direction: 1, date: '2026-12-05' },     // stock arrived on the 5th
    { skuId: 'A', qty: 3, direction: -1, date: '2026-12-01' }       // OUT back-dated to the 1st
  ];
  assert.deepEqual(L.firstNegative(timeline, ['A'], '2026-12-01'), { A: '2026-12-01' });
});

const Text = require('../src/server/core/Text.js');
const H = (no, date, status, by, notes) => ({ TxnNo: no, TxnDate: date, Status: status || 'ACTIVE', CreatedBy: by || 'U1', Notes: notes || '' });

test('filterHeaders: cancelled hidden by default, dates, user, newest first', () => {
  const hs = [H('OUT-2026-000001', '2026-11-01'), H('OUT-2026-000002', '2026-11-15', 'CANCELLED'), H('OUT-2026-000003', '2026-12-01', 'ACTIVE', 'U2')];
  assert.deepEqual(L.filterHeaders(hs, {}, {}, Text.normalizeKey).map((h) => h.TxnNo), ['OUT-2026-000003', 'OUT-2026-000001']);
  assert.equal(L.filterHeaders(hs, {}, { showCancelled: true }, Text.normalizeKey).length, 3);
  assert.deepEqual(L.filterHeaders(hs, {}, { from: '2026-11-10', to: '2026-12-31', showCancelled: true }, Text.normalizeKey).map((h) => h.TxnNo),
    ['OUT-2026-000003', 'OUT-2026-000002']);
  assert.deepEqual(L.filterHeaders(hs, {}, { by: 'U2' }, Text.normalizeKey).map((h) => h.TxnNo), ['OUT-2026-000003']);
});

test('filterHeaders: search by number, note, or any item (normalized, aliases)', () => {
  const hs = [H('IN-2026-000007', '2026-12-01', 'ACTIVE', 'U1', 'دفعة الشتاء'), H('IN-2026-000008', '2026-12-02')];
  const keys = { 'IN-2026-000007': [Text.normalizeKey('تيشيرت')], 'IN-2026-000008': [Text.normalizeKey('حجاب'), Text.normalizeKey('طرحة')] };
  const q = (s) => L.filterHeaders(hs, keys, { q: s }, Text.normalizeKey).map((h) => h.TxnNo);
  assert.deepEqual(q('000007'), ['IN-2026-000007']);
  assert.deepEqual(q('in-2026-000008'), ['IN-2026-000008']);
  assert.deepEqual(q('الشتا'), ['IN-2026-000007']);
  assert.deepEqual(q('طرحه'), ['IN-2026-000008']);          // alias, ة/ه normalized
  assert.deepEqual(q('تي شيرت'), ['IN-2026-000007']);       // spaces ignored
});

test('sortMovements: business date order, back-dated entries in place, input untouched', () => {
  const input = [
    { skuId: 'S', qty: 4, dir: -1, date: '2026-12-03', createdAt: '2026-12-03T09:00:00Z' },
    { skuId: 'S', qty: 10, dir: 1, date: '2026-12-01', createdAt: '2026-12-01T09:00:00Z' },
    { skuId: 'M', qty: 5, dir: 1, date: '2026-12-01', createdAt: '2026-12-01T09:00:00Z' },
    { skuId: 'S', qty: 2, dir: 1, date: '2026-12-02', createdAt: '2026-12-05T09:00:00Z' }   // registered later, dated earlier
  ];
  const r = L.sortMovements(input);
  assert.deepEqual(r.map((x) => [x.skuId, x.date, x.qty]),
    [['S', '2026-12-01', 10], ['M', '2026-12-01', 5], ['S', '2026-12-02', 2], ['S', '2026-12-03', 4]]);
  assert.equal(input[0].date, '2026-12-03');
  assert.equal('balance' in r[0], false);
});

test('reconcile: recorded balances against ACTIVE movements, inconsistent transactions', () => {
  const lines = [
    { TxnNo: 'IN-1', SkuID: 'A', Qty: 10, Direction: 1, Status: 'ACTIVE' },
    { TxnNo: 'IN-1', SkuID: 'B', Qty: 5, Direction: 1, Status: 'ACTIVE' },
    { TxnNo: 'OUT-1', SkuID: 'A', Qty: 4, Direction: -1, Status: 'ACTIVE' },
    { TxnNo: 'IN-2', SkuID: 'A', Qty: 7, Direction: 1, Status: 'CANCELLED' }      // cancelled: not counted
  ];
  const headers = [{ TxnNo: 'IN-1', Status: 'ACTIVE', LineCount: 2 }, { TxnNo: 'OUT-1', Status: 'ACTIVE', LineCount: 1 },
                   { TxnNo: 'IN-2', Status: 'CANCELLED', LineCount: 1 }];
  const ok = L.reconcile({ balances: [{ SkuID: 'A', Qty: 6 }, { SkuID: 'B', Qty: 5 }, { SkuID: 'C', Qty: 0 }], lines, headers });
  assert.deepEqual(ok, { checked: 3, balances: [], txns: [] });

  const bad = L.reconcile({
    balances: [{ SkuID: 'A', Qty: 9 }, { SkuID: 'C', Qty: -2 }],                // A edited by hand, B row missing, C negative
    lines: lines.concat([{ TxnNo: 'IN-9', SkuID: 'C', Qty: 1, Direction: 1, Status: 'CANCELLED' },   // rows without a transaction
                         { TxnNo: 'OUT-1', SkuID: 'B', Qty: 0, Direction: -1, Status: 'CANCELLED' }]), // state differs from header
    headers: headers.concat([{ TxnNo: 'OUT-7', Status: 'ACTIVE', LineCount: 1 }])                     // header without rows
  });
  assert.deepEqual(bad.balances, [
    { skuId: 'A', recorded: 9, expected: 6 },
    { skuId: 'B', recorded: null, expected: 5 },
    { skuId: 'C', recorded: -2, expected: 0 }]);
  assert.deepEqual(bad.txns, [{ txnNo: 'IN-9', reason: 'NO_HEADER' }, { txnNo: 'OUT-1', reason: 'STATUS' }, { txnNo: 'OUT-7', reason: 'COUNT' }]);
});

test('tailWindow / linesComplete: lists read only the end of the lines sheet, and check it', () => {
  const slice = [{ TxnNo: 'OUT-1', LineCount: 3 }, { TxnNo: 'OUT-2', LineCount: 2 }];
  assert.equal(L.tailWindow(slice), 5 * 2 + 100);
  assert.equal(L.tailWindow([]), 0);
  const lines = [{ TxnNo: 'IN-9' }, { TxnNo: 'OUT-1' }, { TxnNo: 'OUT-1' }, { TxnNo: 'OUT-1' }, { TxnNo: 'OUT-2' }, { TxnNo: 'OUT-2' }];
  assert.equal(L.linesComplete(lines, slice), true);
  assert.equal(L.linesComplete(lines.slice(2), slice), false); // OUT-1 cut off at the start of the window -> read it all
  assert.equal(L.linesComplete([], []), true);
});
