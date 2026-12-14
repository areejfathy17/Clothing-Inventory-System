/**
 * runCatalogSelfTest — end-to-end checks of items, sizes, units, seasons and
 * the stock view on temporary "_TEST_" tables (production data untouched).
 */
function runCatalogSelfTest() {
  Guard.assertEditor();
  var results = [];
  function check(name, cond, note) {
    results.push({ name: name, ok: !!cond });
    console.log((cond ? 'PASS ' : 'FAIL ') + name + (note ? ' — ' + note : ''));
  }
  function expectCode(name, want, fn) {
    try { fn(); check(name, false, 'no error'); }
    catch (e) { check(name, e && e.code === want, 'got ' + (e && (e.code || e.message))); }
  }
  var ADMIN = { userId: 'USR-T-ADM', role: 'ADMIN', fullName: 'مدير تجريبي' };
  var MANAGER = { userId: 'USR-T-MGR', role: 'USER', fullName: 'أمين مخزن تجريبي' };
  function ctx(u) { return { user: u || MANAGER, req: { idem: Utilities.getUuid() } }; }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var T = ['Units', 'Seasons', 'SizeGroups', 'Sizes', 'Items', 'ItemSizes', 'Balances', 'TxnLines',
           'AuditLog', 'OpJournal', 'Counters'];
  var aliases = {};
  T.forEach(function (t) { aliases[t] = '_TEST_' + t; });

  try {
    cleanupTestSheets_(ss);
    Db.useAliases(aliases);
    Cache.setPrefix('C' + Utilities.getUuid().slice(0, 8) + ':');
    T.forEach(function (t) { Db.createTable(t); });
    Audit.setActor({ userId: MANAGER.userId, name: MANAGER.fullName });

    // Minimal reference data (same shape as setupDatabase seeds).
    var now = new Date();
    var base = { Status: 'ACTIVE', Version: 1, CreatedBy: 'TEST', CreatedAt: now };
    function m(a, b) { var o = {}, k; for (k in a) o[k] = a[k]; for (k in b) o[k] = b[k]; return o; }
    Db.append('Units', [m(base, { UnitID: 'UNT-01', Name: 'قطعة', SortOrder: 1 }), m(base, { UnitID: 'UNT-03', Name: 'درزن', SortOrder: 2 })]);
    Db.append('Seasons', [m(base, { SeasonID: 'SSN-01', Name: 'صيفي', SortOrder: 1 }), m(base, { SeasonID: 'SSN-04', Name: 'غير محدد', SortOrder: 2 })]);
    Db.append('SizeGroups', [m(base, { GroupID: 'SG-0001', Name: 'بدون مقاس', SortOrder: 1, IsSystem: true }),
                             m(base, { GroupID: 'SG-0002', Name: 'مقاسات حرفية', SortOrder: 2, IsSystem: false })]);
    Db.append('Sizes', ['S', 'M', 'L', 'XL', '2XL'].map(function (l, i) {
      return m(base, { SizeID: 'SZ-000' + (i + 1), GroupID: 'SG-0002', Label: l, Aliases: l === '2XL' ? 'XXL' : '', SortOrder: i + 1 });
    }));
    // Counters aligned with the seeded codes (setupDatabase does this through Counters itself).
    Db.append('Counters', [['UNT', 3], ['SSN', 4], ['SG', 2], ['SZ', 5]].map(function (c) {
      return { Key: c[0], LastNo: c[1], UpdatedAt: now };
    }));
    SpreadsheetApp.flush();

    // 1. Create items
    var a = Catalog.createItem(ctx(), { name: 'صدرية نسائي', category: 'F', unitId: 'UNT-01', groupId: 'SG-0002', minStock: 10 });
    var skusA = Db.readAll('ItemSizes').filter(function (k) { return k.ItemID === a.itemId; });
    check('create.allGroupSizes', skusA.length === 5, skusA.length + ' SKUs');
    check('create.zeroBalances', Db.readAll('Balances').length === 5 && Db.readAll('Balances').every(function (b) { return b.Qty === 0; }));
    check('create.defaultSeason', Db.readAll('Items')[0].SeasonID === 'SSN-04');
    var b = Catalog.createItem(ctx(), { name: 'تيشيرت', category: 'F', unitId: 'UNT-01', groupId: 'SG-0002', sizeIds: ['SZ-0003', 'SZ-0004'] });
    check('create.subsetSizes', Db.readAll('ItemSizes').filter(function (k) { return k.ItemID === b.itemId; }).length === 2);
    var c = Catalog.createItem(ctx(), { name: 'حجاب', category: 'F', unitId: 'UNT-03', groupId: 'SG-0001', aliases: 'طرحة' });
    var skuC = Db.readAll('ItemSizes').filter(function (k) { return k.ItemID === c.itemId; });
    check('create.noSizeSingleSku', skuC.length === 1 && skuC[0].SizeID === '');

    // 2. Duplicate layers
    expectCode('dup.normalized', 'ERR-ITM-DUP', function () { Catalog.createItem(ctx(), { name: 'صدريه  نسائى', category: 'F', unitId: 'UNT-01', groupId: 'SG-0002' }); });
    expectCode('dup.aliasAsName', 'ERR-ITM-ALIAS', function () { Catalog.createItem(ctx(), { name: 'طرحه', category: 'F', unitId: 'UNT-03', groupId: 'SG-0001' }); });
    var other = Catalog.createItem(ctx(), { name: 'حجاب', category: 'M', unitId: 'UNT-03', groupId: 'SG-0001' });
    check('dup.otherCategoryAllowed', !!other.itemId);
    expectCode('similar.needsConfirm', 'ERR-ITM-SIMILAR', function () { Catalog.createItem(ctx(), { name: 'تشيرت', category: 'F', unitId: 'UNT-01', groupId: 'SG-0002' }); });
    var sim = Catalog.createItem(ctx(), { name: 'تشيرت', category: 'F', unitId: 'UNT-01', groupId: 'SG-0002', confirmSimilar: true });
    check('similar.confirmedSaved', !!sim.itemId);
    check('similar.audited', Db.readAll('AuditLog').some(function (r) { return r.EntityID === sim.itemId && /رغم وجود تشابه/.test(r.Details); }));

    // 3. Validation
    expectCode('val.nameRequired', 'ERR-VAL-REQUIRED', function () { Catalog.createItem(ctx(), { name: '  ', category: 'F', unitId: 'UNT-01', groupId: 'SG-0002' }); });
    expectCode('val.badUnit', 'ERR-REF-INVALID', function () { Catalog.createItem(ctx(), { name: 'x1', category: 'F', unitId: 'NOPE', groupId: 'SG-0002' }); });
    expectCode('val.badCategory', 'ERR-REF-INVALID', function () { Catalog.createItem(ctx(), { name: 'x2', category: 'X', unitId: 'UNT-01', groupId: 'SG-0002' }); });
    expectCode('val.badMin', 'ERR-VAL-TYPE', function () { Catalog.createItem(ctx(), { name: 'x3', category: 'F', unitId: 'UNT-01', groupId: 'SG-0002', minStock: -2 }); });
    expectCode('val.noSizes', 'ERR-ITM-NOSIZES', function () { Catalog.createItem(ctx(), { name: 'x4', category: 'F', unitId: 'UNT-01', groupId: 'SG-0002', sizeIds: [] }); });

    // 4. Update + optimistic lock
    Catalog.updateItem(ctx(), { itemId: a.itemId, version: 1, minStock: 12, notes: 'قطن 100%', seasonId: 'SSN-01' });
    var rowA = Db.readAll('Items').filter(function (x) { return x.ItemID === a.itemId; })[0];
    check('update.saved', rowA.MinStock === 12 && rowA.Notes === 'قطن 100%' && rowA.Version === 2);
    expectCode('update.staleVersion', 'ERR-SYS-CONFLICT', function () { Catalog.updateItem(ctx(), { itemId: a.itemId, version: 1, notes: 'x' }); });

    // 5. Locked fields
    Catalog.updateItem(ctx(), { itemId: b.itemId, unitId: 'UNT-03' });
    check('locked.freeWithoutHistory', Db.readAll('Items').filter(function (x) { return x.ItemID === b.itemId; })[0].UnitID === 'UNT-03');
    var skuB = Db.readAll('ItemSizes').filter(function (k) { return k.ItemID === b.itemId; })[0];
    var balB = Db.readAll('Balances').filter(function (x) { return x.SkuID === skuB.SkuID; })[0];
    Db.writeCells('Balances', balB._row, { LastTxnDate: '2026-11-01' });
    Db.append('TxnLines', [{ TxnNo: 'IN-2026-000001', LineNo: 1, SkuID: skuB.SkuID, Qty: 5, Direction: 1, TxnDate: '2026-11-01', Status: 'ACTIVE', UnitID: 'UNT-03', Category: 'F' }]);
    Cache.removeBig('catalog:v1');
    expectCode('locked.activeHistory', 'ERR-ITM-LOCKED', function () { Catalog.updateItem(ctx(), { itemId: b.itemId, unitId: 'UNT-01' }); });
    var line = Db.readAll('TxnLines')[0];
    Db.writeCells('TxnLines', line._row, { Status: 'CANCELLED' });
    expectCode('locked.cancelledOnly.nonAdmin', 'ERR-ITM-ADMINONLY', function () { Catalog.updateItem(ctx(), { itemId: b.itemId, unitId: 'UNT-01' }); });
    Catalog.updateItem(ctx(ADMIN), { itemId: b.itemId, unitId: 'UNT-01' });
    check('locked.cancelledOnly.admin', Db.readAll('Items').filter(function (x) { return x.ItemID === b.itemId; })[0].UnitID === 'UNT-01');
    check('locked.nameStillEditable', (function () {
      try { Catalog.updateItem(ctx(), { itemId: b.itemId, name: 'تيشيرت قطني' }); return true; } catch (e) { return false; }
    })());

    // 6. Sizes of an item
    var skuAM = Db.readAll('ItemSizes').filter(function (k) { return k.ItemID === a.itemId && k.SizeID === 'SZ-0002'; })[0];
    var balAM = Db.readAll('Balances').filter(function (x) { return x.SkuID === skuAM.SkuID; })[0];
    Db.writeCells('Balances', balAM._row, { Qty: 5 });
    expectCode('sizes.disableWithStock', 'ERR-ITM-SIZEBAL', function () {
      Catalog.setItemSizes(ctx(), { itemId: a.itemId, sizeIds: ['SZ-0001', 'SZ-0003'] });
    });
    Catalog.setItemSizes(ctx(), { itemId: a.itemId, sizeIds: ['SZ-0001', 'SZ-0002', 'SZ-0003'] }); // disable XL, 2XL (zero stock)
    var activeA = Db.readAll('ItemSizes').filter(function (k) { return k.ItemID === a.itemId && k.Status === 'ACTIVE'; });
    check('sizes.disabledZeroStock', activeA.length === 3);
    var countBefore = Db.readAll('ItemSizes').length;
    Catalog.setItemSizes(ctx(), { itemId: a.itemId, sizeIds: ['SZ-0001', 'SZ-0002', 'SZ-0003', 'SZ-0004'] });
    check('sizes.reenableReusesSku', Db.readAll('ItemSizes').length === countBefore);
    Catalog.setItemSizes(ctx(), { itemId: a.itemId, minOverrides: (function () { var o = {}; o[skuAM.SkuID] = 3; return o; })() });
    var itemA = Catalog.itemsList().filter(function (x) { return x.itemId === a.itemId; })[0];
    var sizeM = itemA.sizes.filter(function (z) { return z.skuId === skuAM.SkuID; })[0];
    check('stock.overrideMin', sizeM.min === 3 && sizeM.status === 'OK', JSON.stringify(sizeM));
    var sizeS = itemA.sizes.filter(function (z) { return z.sizeId === 'SZ-0001'; })[0];
    check('stock.neverReceivedIsNew', sizeS.status === 'NEW' && itemA.newCount === 3 && itemA.outCount === 0);
    var skuAS = Db.readAll('ItemSizes').filter(function (k) { return k.ItemID === a.itemId && k.SizeID === 'SZ-0001'; })[0];
    Db.writeCells('Balances', Db.readAll('Balances').filter(function (x) { return x.SkuID === skuAS.SkuID; })[0]._row, { LastTxnDate: '2026-11-02' });
    itemA = Catalog.itemsList().filter(function (x) { return x.itemId === a.itemId; })[0];
    sizeS = itemA.sizes.filter(function (z) { return z.sizeId === 'SZ-0001'; })[0];
    check('stock.outWhenZero', sizeS.status === 'OUT');
    check('stock.totals', itemA.totalQty === 5 && itemA.outCount === 1 && itemA.newCount === 2);
    Db.writeCells('Balances', balAM._row, { Qty: 3 });
    check('stock.lowAtMin', Catalog.stockList().filter(function (r) { return r.skuId === skuAM.SkuID; })[0].status === 'LOW');
    check('stock.reportFields', Catalog.stockList('').every(function (r) { return typeof r.received === 'number' && typeof r.issued === 'number'; }) &&
          Catalog.stockList('').filter(function (r) { return r.skuId === skuB.SkuID; }).every(function (r) { return r.received === 0; })); // its only line is cancelled

    // 7. Archive / reactivate
    expectCode('archive.withStock', 'ERR-ITM-HASBAL', function () { Catalog.archiveItem(ctx(), { itemId: a.itemId }); });
    Db.writeCells('Balances', balAM._row, { Qty: 0 });
    Catalog.archiveItem(ctx(), { itemId: a.itemId });
    check('archive.done', Db.readAll('Items').filter(function (x) { return x.ItemID === a.itemId; })[0].Status === 'ARCHIVED');
    check('archive.hiddenFromStock', !Catalog.stockList().some(function (r) { return r.itemId === a.itemId; }));
    expectCode('archive.sameNameSuggestsReactivate', 'ERR-ITM-ARCHIVED', function () {
      Catalog.createItem(ctx(), { name: 'صدرية نسائي', category: 'F', unitId: 'UNT-01', groupId: 'SG-0002' });
    });
    expectCode('archive.noEdit', 'ERR-ITM-ARCHIVEDEDIT', function () { Catalog.updateItem(ctx(), { itemId: a.itemId, notes: 'x' }); });
    Catalog.reactivateItem(ctx(), { itemId: a.itemId });
    check('reactivate.done', Db.readAll('Items').filter(function (x) { return x.ItemID === a.itemId; })[0].Status === 'ACTIVE');

    // 8. Size groups and sizes
    expectCode('group.duplicate', 'ERR-GRP-DUP', function () { Catalog.createGroup(ctx(), { name: 'مقاسات  حرفيه' }); });
    var g = Catalog.createGroup(ctx(), { name: 'مقاسات أعمار' });
    check('group.created', !!g.groupId);
    expectCode('group.systemLocked', 'ERR-GRP-SYSTEM', function () { Catalog.updateGroup(ctx(), { groupId: 'SG-0001', name: 'x' }); });
    expectCode('size.duplicate', 'ERR-SIZE-DUP', function () { Catalog.createSize(ctx(), { groupId: 'SG-0002', label: 'm' }); });
    expectCode('size.aliasClash', 'ERR-SIZE-ALIAS', function () { Catalog.createSize(ctx(), { groupId: 'SG-0002', label: 'xxl' }); });
    var nz = Catalog.createSize(ctx(), { groupId: 'SG-0002', label: '3XL', aliases: 'XXXL', itemIds: [a.itemId] });
    check('size.createdAndEnabled', nz.enabledFor === 1 &&
      Db.readAll('ItemSizes').some(function (k) { return k.ItemID === a.itemId && k.SizeID === nz.sizeId; }));
    var ageSize = Catalog.createSize(ctx(), { groupId: g.groupId, label: '11-12' });
    check('size.labelStaysText', Db.readAll('Sizes').filter(function (z) { return z.SizeID === ageSize.sizeId; })[0].Label === '11-12');
    Db.writeCells('Balances', Db.readAll('Balances').filter(function (x) { return x.SkuID === skuAM.SkuID; })[0]._row, { Qty: 2 });
    expectCode('size.archiveInUse', 'ERR-SIZE-INUSE', function () { Catalog.updateSize(ctx(), { sizeId: 'SZ-0002', status: 'ARCHIVED' }); });

    // 9. Units / seasons
    expectCode('list.duplicate', 'ERR-LST-DUP', function () { Catalog.saveListValue(ctx(ADMIN), { kind: 'unit', name: 'قطعه' }); });
    var nu = Catalog.saveListValue(ctx(ADMIN), { kind: 'unit', name: 'زوج' });
    check('list.created', !!nu.id);
    expectCode('list.archiveInUse', 'ERR-LST-INUSE', function () { Catalog.saveListValue(ctx(ADMIN), { kind: 'unit', id: 'UNT-01', status: 'ARCHIVED' }); });

    // 9b. Smart delete of sizes, groups, units and seasons
    var xs = Catalog.createSize(ctx(), { groupId: 'SG-0002', label: 'XS' });
    var dXs = Catalog.deleteSize(ctx(), { sizeId: xs.sizeId });
    check('sizeDel.unusedIsPermanent', dXs.mode === 'DELETED' && dXs.removedFrom === 0 &&
      !Db.readAll('Sizes').some(function (z) { return z.SizeID === xs.sizeId; }));
    var nzSkus = Db.readAll('ItemSizes').filter(function (k) { return k.SizeID === nz.sizeId; }).map(function (k) { return k.SkuID; });
    var dNz = Catalog.deleteSize(ctx(), { sizeId: nz.sizeId }); // enabled for item a, never moved
    check('sizeDel.removedFromItems', dNz.mode === 'DELETED' && dNz.removedFrom === 1 && nzSkus.length === 1 &&
      !Db.readAll('ItemSizes').some(function (k) { return k.SizeID === nz.sizeId; }) &&
      !Db.readAll('Balances').some(function (x) { return nzSkus.indexOf(x.SkuID) >= 0; }) &&
      Db.readAll('Balances').length === Db.readAll('ItemSizes').length);
    expectCode('sizeDel.withStockRefused', 'ERR-SIZE-INUSE', function () { Catalog.deleteSize(ctx(), { sizeId: 'SZ-0002' }); });
    var dL = Catalog.deleteSize(ctx(), { sizeId: 'SZ-0003' }); // item b has a (cancelled) movement on it
    check('sizeDel.withHistoryArchives', dL.mode === 'ARCHIVED' &&
      Db.readAll('Sizes').filter(function (z) { return z.SizeID === 'SZ-0003'; })[0].Status === 'ARCHIVED' &&
      Db.readAll('ItemSizes').filter(function (k) { return k.SizeID === 'SZ-0003'; }).every(function (k) { return k.Status === 'ARCHIVED'; }));
    var only = Catalog.createSize(ctx(), { groupId: 'SG-0002', label: 'XXS' });
    Catalog.createItem(ctx(), { name: 'صنف بمقاس واحد', category: 'M', unitId: 'UNT-01', groupId: 'SG-0002', sizeIds: [only.sizeId] });
    expectCode('sizeDel.lastSizeRefused', 'ERR-SIZE-LASTSIZE', function () { Catalog.deleteSize(ctx(), { sizeId: only.sizeId }); });
    expectCode('sizeDel.staleVersion', 'ERR-SYS-CONFLICT', function () { Catalog.deleteSize(ctx(), { sizeId: 'SZ-0001', version: 99 }); });

    var dG = Catalog.deleteGroup(ctx(), { groupId: g.groupId }); // no items; holds size 11-12
    check('groupDel.unusedIsPermanent', dG.mode === 'DELETED' &&
      !Db.readAll('SizeGroups').some(function (x) { return x.GroupID === g.groupId; }) &&
      !Db.readAll('Sizes').some(function (z) { return z.GroupID === g.groupId; }));
    expectCode('groupDel.inUseRefused', 'ERR-GRP-INUSE', function () { Catalog.deleteGroup(ctx(), { groupId: 'SG-0002' }); });
    expectCode('groupDel.systemRefused', 'ERR-GRP-SYSTEM', function () { Catalog.deleteGroup(ctx(), { groupId: 'SG-0001' }); });

    var dU = Catalog.deleteListValue(ctx(ADMIN), { kind: 'unit', id: nu.id });
    check('listDel.unusedIsPermanent', dU.mode === 'DELETED' && !Db.readAll('Units').some(function (u) { return u.UnitID === nu.id; }));
    expectCode('listDel.inUseRefused', 'ERR-LST-INUSE', function () { Catalog.deleteListValue(ctx(ADMIN), { kind: 'unit', id: 'UNT-01' }); });
    var season = Catalog.saveListValue(ctx(ADMIN), { kind: 'season', name: 'موسم للحذف' });
    check('listDel.season', Catalog.deleteListValue(ctx(ADMIN), { kind: 'season', id: season.id }).mode === 'DELETED');
    check('smartDel.audited', ['SIZE_DELETED', 'SIZE_GROUP_DELETED', 'LIST_VALUE_DELETED'].every(function (ev) {
      return Db.readAll('AuditLog').some(function (x) { return x.EventType === ev; });
    }));
    check('smartDel.cacheFresh', !Catalog.ref().groups.some(function (x) { return x.groupId === g.groupId; }));

    // 10. Smart delete
    var tmp =Catalog.createItem(ctx(), { name: 'صنف للحذف', category: 'M', unitId: 'UNT-01', groupId: 'SG-0002', sizeIds: ['SZ-0001', 'SZ-0002'] });
    var tmpSkus = Db.readAll('ItemSizes').filter(function (k) { return k.ItemID === tmp.itemId; }).map(function (k) { return k.SkuID; });
    var del = Catalog.deleteItem(ctx(), { itemId: tmp.itemId });
    check('delete.noHistoryIsPermanent', del.mode === 'DELETED' &&
      !Db.readAll('Items').some(function (x) { return x.ItemID === tmp.itemId; }) &&
      !Db.readAll('ItemSizes').some(function (k) { return k.ItemID === tmp.itemId; }) &&
      !Db.readAll('Balances').some(function (b) { return tmpSkus.indexOf(b.SkuID) >= 0; }));
    check('delete.otherRowsIntact', Db.readAll('Items').filter(function (x) { return x.ItemID === b.itemId; }).length === 1 &&
      Db.readAll('Balances').length === Db.readAll('ItemSizes').length);
    var delB = Catalog.deleteItem(ctx(), { itemId: b.itemId }); // has (cancelled) history, zero stock
    check('delete.withHistoryArchives', delB.mode === 'ARCHIVED' &&
      Db.readAll('Items').filter(function (x) { return x.ItemID === b.itemId; })[0].Status === 'ARCHIVED');
    expectCode('delete.withStockRefused', 'ERR-ITM-HASBAL', function () { Catalog.deleteItem(ctx(), { itemId: a.itemId }); });
    check('delete.audited', Db.readAll('AuditLog').some(function (x) { return x.EventType === 'ITEM_DELETED' && x.EntityID === tmp.itemId; }));

    // 11. Cache coherence + routes/permissions wiring
    var cnt = Catalog.itemsList().length;
    Catalog.createItem(ctx(), { name: 'جوارب شتوية', category: 'F', unitId: 'UNT-03', groupId: 'SG-0001' });
    check('cache.invalidatedOnWrite', Catalog.itemsList().length === cnt + 1);
    var r = routes_();
    check('routes.permissions', r['items.create'].perm === 'items.manage' && r['items.page'].perm === 'items.view' &&
          r['stock.page'].perm === 'stock.view' && r['lists.save'].admin === true && r['items.create'].write === true &&
          r['sizes.delete'].perm === 'items.manage' && r['sizes.deleteGroup'].perm === 'items.manage' &&
          r['lists.delete'].admin === true && r['sizes.delete'].write === true);
    check('audit.trail', ['ITEM_CREATED', 'ITEM_UPDATED', 'ITEM_SIZES_CHANGED', 'ITEM_ARCHIVED', 'ITEM_REACTIVATED',
      'SIZE_GROUP_CREATED', 'SIZE_CREATED', 'LIST_VALUE_CREATED'].every(function (ev) {
        return Db.readAll('AuditLog').some(function (x) { return x.EventType === ev; });
      }));
  } catch (e) {
    check('UNEXPECTED', false, (e && (e.code || '')) + ' ' + (e && e.message) + ' ' + (e && e.stack));
  } finally {
    Audit.setActor(null);
    Cache.setPrefix('');
    Db.useAliases({});
    cleanupTestSheets_(ss);
  }
  var failed = results.filter(function (x) { return !x.ok; });
  console.log('==== CATALOG SELF-TEST: ' + (results.length - failed.length) + '/' + results.length + ' passed ====');
  if (failed.length) console.log('FAILED: ' + failed.map(function (f) { return f.name; }).join(', '));
  return { passed: results.length - failed.length, total: results.length };
}
