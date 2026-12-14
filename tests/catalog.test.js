'use strict';
/** Unit tests for catalog/CatalogLogic.js (pure rules). */
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/server/catalog/CatalogLogic.js');

const items = [
  { ItemID: 'ITM-0001', Name: 'بجامة نوم', Category: 'F', Aliases: '', Status: 'ACTIVE' },
  { ItemID: 'ITM-0002', Name: 'سليبر', Category: 'F', Aliases: 'شبشب، نعال', Status: 'ACTIVE' },
  { ItemID: 'ITM-0003', Name: 'شال شتوي', Category: 'F', Aliases: '', Status: 'ARCHIVED' },
  { ItemID: 'ITM-0004', Name: 'تيشيرت', Category: 'M', Aliases: '', Status: 'ACTIVE' },
  { ItemID: 'ITM-0005', Name: 'عطر', Category: 'M', Aliases: '', Status: 'ACTIVE' }
];
const cand = (o) => Object.assign({ ItemID: null, Aliases: '' }, o);

test('itemConflict: exact duplicate after normalization (same category) is blocked', () => {
  for (const name of ['بجامه نوم', '  بجامة   نوم ', 'بـجـامة نوم', 'بجامة-نوم']) {
    const r = L.itemConflict(cand({ Name: name, Category: 'F' }), items);
    assert.equal(r && r.code, 'ERR-ITM-DUP', name);
    assert.equal(r.params.category, 'الإناث');
  }
});

test('itemConflict: same name in the other category is allowed', () => {
  assert.equal(L.itemConflict(cand({ Name: 'عطر', Category: 'F' }), items), null);
  assert.equal(L.itemConflict(cand({ Name: 'تي شيرت', Category: 'F' }), items), null);
});

test('itemConflict: name equal to another item alias is blocked', () => {
  const r = L.itemConflict(cand({ Name: 'شبشب', Category: 'F' }), items);
  assert.equal(r.code, 'ERR-ITM-ALIAS');
  assert.equal(r.params.name, 'سليبر');
});

test('itemConflict: my alias equal to another item name is blocked', () => {
  const r = L.itemConflict(cand({ Name: 'بيجامة قطن', Category: 'F', Aliases: 'بجامه نوم' }), items);
  assert.equal(r.code, 'ERR-ITM-ALIAS');
});

test('itemConflict: archived item with the same name -> suggest reactivation', () => {
  const r = L.itemConflict(cand({ Name: 'شال  شتوى', Category: 'F' }), items);
  assert.equal(r.code, 'ERR-ITM-ARCHIVED');
  assert.equal(r.itemId, 'ITM-0003');
});

test('itemConflict: editing an item does not conflict with itself', () => {
  assert.equal(L.itemConflict(cand({ ItemID: 'ITM-0001', Name: 'بجامة نوم', Category: 'F' }), items), null);
});

test('similarItems: near-duplicates in the same category produce a warning list', () => {
  const s = L.similarItems(cand({ Name: 'بيجامة نوم', Category: 'F' }), items);
  assert.deepEqual(s.map((x) => x.itemId), ['ITM-0001']);
  assert.equal(L.similarItems(cand({ Name: 'جوارب شتوية', Category: 'F' }), items).length, 0);
  assert.equal(L.similarItems(cand({ Name: 'تشيرت', Category: 'M' }), items)[0].itemId, 'ITM-0004');
  assert.equal(L.similarItems(cand({ Name: 'تشيرت', Category: 'F' }), items).length, 0);
});

test('sizeConflict: labels and aliases unique within a group', () => {
  const sizes = [
    { SizeID: 'SZ-1', GroupID: 'SG-2', Label: '2XL', Aliases: 'XXL' },
    { SizeID: 'SZ-2', GroupID: 'SG-2', Label: 'M', Aliases: '' },
    { SizeID: 'SZ-3', GroupID: 'SG-3', Label: '40', Aliases: '' }
  ];
  assert.equal(L.sizeConflict({ SizeID: null, GroupID: 'SG-2', Label: 'xxl', Aliases: '' }, sizes).code, 'ERR-SIZE-ALIAS');
  assert.equal(L.sizeConflict({ SizeID: null, GroupID: 'SG-2', Label: 'm', Aliases: '' }, sizes).code, 'ERR-SIZE-DUP');
  assert.equal(L.sizeConflict({ SizeID: null, GroupID: 'SG-2', Label: '40', Aliases: '' }, sizes), null); // other group
  assert.equal(L.sizeConflict({ SizeID: 'SZ-2', GroupID: 'SG-2', Label: 'M', Aliases: '' }, sizes), null); // itself
  assert.equal(L.sizeConflict({ SizeID: null, GroupID: 'SG-2', Label: 'L', Aliases: '2 XL' }, sizes).code, 'ERR-SIZE-ALIAS');
});

test('nameTaken for units / seasons / groups', () => {
  const rows = [{ UnitID: 'U1', Name: 'قطعة' }, { UnitID: 'U2', Name: 'درزن' }];
  assert.equal(L.nameTaken('قطعه', rows, 'UnitID', null), true);
  assert.equal(L.nameTaken('قطعة', rows, 'UnitID', 'U1'), false);
  assert.equal(L.nameTaken('زوج', rows, 'UnitID', null), false);
});

test('stock status follows the approved definition', () => {
  assert.equal(L.stockStatus(0, 10), 'OUT');
  assert.equal(L.stockStatus(-1, 10), 'OUT');
  assert.equal(L.stockStatus(1, 10), 'LOW');
  assert.equal(L.stockStatus(10, 10), 'LOW');   // reaching the minimum counts as low
  assert.equal(L.stockStatus(11, 10), 'OK');
  assert.equal(L.stockStatus(5, 0), 'OK');      // default min 0: never "low", only OK/OUT
});

test('stock status: never-received zero stock is NEW, not OUT', () => {
  assert.equal(L.stockStatus(0, 10, false), 'NEW');
  assert.equal(L.stockStatus(0, 10, true), 'OUT');   // received before, now empty
  assert.equal(L.stockStatus(3, 10, false), 'LOW');  // stock present: normal rules
  assert.equal(L.stockStatus(0, 10), 'OUT');         // unknown history: stay conservative
});

test('effective minimum: size override wins, else item minimum', () => {
  assert.equal(L.effectiveMin(10, null), 10);
  assert.equal(L.effectiveMin(10, ''), 10);
  assert.equal(L.effectiveMin(10, 25), 25);
  assert.equal(L.effectiveMin(10, 0), 0);
  assert.equal(L.effectiveMin(null, null), 0);
});

test('locked fields: free before any transaction, admin-only after all cancelled, locked otherwise', () => {
  assert.equal(L.lockedFieldCheck('الوحدة', 'NONE', false), null);
  assert.equal(L.lockedFieldCheck('الوحدة', 'CANCELLED_ONLY', true), null);
  assert.equal(L.lockedFieldCheck('الوحدة', 'CANCELLED_ONLY', false).code, 'ERR-ITM-ADMINONLY');
  assert.equal(L.lockedFieldCheck('الوحدة', 'ACTIVE', true).code, 'ERR-ITM-LOCKED');
});

test('parseMin accepts empty or non-negative integers only', () => {
  assert.equal(L.parseMin(''), null);
  assert.equal(L.parseMin(null), null);
  assert.equal(L.parseMin('12'), 12);
  assert.equal(L.parseMin(0), 0);
  assert.ok(Number.isNaN(L.parseMin(-1)));
  assert.ok(Number.isNaN(L.parseMin(2.5)));
  assert.ok(Number.isNaN(L.parseMin('abc')));
});
