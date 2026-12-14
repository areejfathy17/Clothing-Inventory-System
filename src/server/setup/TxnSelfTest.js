/**
 * runTxnSelfTest — end-to-end checks of IN transactions (Stage 4) on temporary
 * "_TEST_" tables (production data untouched): numbering, balances, dates and
 * permissions, idempotency, all-errors-at-once validation, item + quantity in
 * one operation, and crash recovery (rollback / roll-forward).
 */
function runTxnSelfTest() {
  Guard.assertEditor();
  var results = [];
  function check(name, cond, note) {
    results.push({ name: name, ok: !!cond });
    console.log((cond ? 'PASS ' : 'FAIL ') + name + (note ? ' — ' + note : ''));
  }
  function expectCode(name, want, fn) {
    try { fn(); check(name, false, 'no error'); }
    catch (e) { check(name, e && e.code === want, 'got ' + (e && (e.code || e.message))); }
    return null;
  }
  var ADMIN = { userId: 'USR-T-ADM', role: 'ADMIN', fullName: 'مدير تجريبي' };
  var KEEPER = { userId: 'USR-T-KPR', role: 'USER', fullName: 'أمين مخزن تجريبي' };
  var KEEPER_PERMS = { 'items.view': 'YES', 'items.manage': 'YES', 'in.view': 'YES', 'in.add': 'YES', 'in.cancel': 'OWN',
                       'out.view': 'YES', 'out.add': 'YES', 'out.cancel': 'OWN' };
  var OTHER = { userId: 'USR-T-OTH', role: 'USER', fullName: 'موظف آخر' };
  var OTHER_PERMS = { 'in.view': 'YES', 'in.add': 'YES', 'in.cancel': 'OWN' };
  var CLERK_PERMS = { 'items.view': 'YES', 'items.manage': 'YES' }; // no in.add
  function ctx(u, perms, idem) {
    return { user: u || KEEPER, perms: perms || (u === ADMIN ? { admin: 'YES' } : KEEPER_PERMS), req: { idem: idem || Utilities.getUuid() } };
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var T = ['Units', 'Seasons', 'SizeGroups', 'Sizes', 'Items', 'ItemSizes', 'Balances', 'TxnHeaders', 'TxnLines',
           'AuditLog', 'OpJournal', 'Counters', 'Users'];
  var aliases = {};
  T.forEach(function (t) { aliases[t] = '_TEST_' + t; });

  try {
    cleanupTestSheets_(ss);
    Db.useAliases(aliases);
    Cache.setPrefix('T' + Utilities.getUuid().slice(0, 8) + ':');
    T.forEach(function (t) { Db.createTable(t); });
    Audit.setActor({ userId: KEEPER.userId, name: KEEPER.fullName });

    var now = new Date();
    var base = { Status: 'ACTIVE', Version: 1, CreatedBy: 'TEST', CreatedAt: now };
    function m(a, b) { var o = {}, k; for (k in a) o[k] = a[k]; for (k in b) o[k] = b[k]; return o; }
    Db.append('Units', [m(base, { UnitID: 'UNT-01', Name: 'قطعة', SortOrder: 1 }), m(base, { UnitID: 'UNT-03', Name: 'درزن', SortOrder: 2 })]);
    Db.append('Seasons', [m(base, { SeasonID: 'SSN-04', Name: 'غير محدد', SortOrder: 1 })]);
    Db.append('SizeGroups', [m(base, { GroupID: 'SG-0001', Name: 'بدون مقاس', SortOrder: 1, IsSystem: true }),
                             m(base, { GroupID: 'SG-0002', Name: 'مقاسات حرفية', SortOrder: 2, IsSystem: false })]);
    Db.append('Sizes', ['S', 'M', 'L'].map(function (l, i) {
      return m(base, { SizeID: 'SZ-000' + (i + 1), GroupID: 'SG-0002', Label: l, Aliases: '', SortOrder: i + 1 });
    }));
    Db.append('Users', [{ UserID: KEEPER.userId, Username: 'keeper.test', FullName: KEEPER.fullName, Role: 'USER', Status: 'ACTIVE', Version: 1 }]);
    Db.append('Counters', [['UNT', 3], ['SSN', 4], ['SG', 2], ['SZ', 3]].map(function (c) { return { Key: c[0], LastNo: c[1], UpdatedAt: now }; }));
    SpreadsheetApp.flush();

    var today = Dates.todayIso(new Date(), Config.TZ);
    var year = Dates.yearOf(today);
    var shirt = Catalog.createItem(ctx(), { name: 'تيشيرت تجريبي', category: 'F', unitId: 'UNT-01', groupId: 'SG-0002', minStock: 5 });
    var scarf = Catalog.createItem(ctx(), { name: 'حجاب تجريبي', category: 'F', unitId: 'UNT-03', groupId: 'SG-0001' });
    function skuOf(itemId, sizeId) {
      return Db.readAll('ItemSizes').filter(function (k) { return k.ItemID === itemId && (k.SizeID || '') === (sizeId || ''); })[0].SkuID;
    }
    function bal(itemId, sizeId) {
      var sku = skuOf(itemId, sizeId);
      return Db.readAll('Balances').filter(function (b) { return b.SkuID === sku; })[0];
    }

    // 1. Basic IN
    var r1 = Txn.createIn(ctx(), { notes: 'دفعة الشتاء', lines: [
      { itemId: shirt.itemId, sizeId: 'SZ-0001', qty: 10 }, { itemId: shirt.itemId, sizeId: 'SZ-0002', qty: '4' },
      { itemId: scarf.itemId, sizeId: '', qty: 3 }] });
    check('in.number', r1.txnNo === 'IN-' + year + '-000001', r1.txnNo);
    check('in.balances', bal(shirt.itemId, 'SZ-0001').Qty === 10 && bal(shirt.itemId, 'SZ-0002').Qty === 4 && bal(scarf.itemId, '').Qty === 3);
    check('in.lastTxnDate', bal(shirt.itemId, 'SZ-0001').LastTxnDate === today);
    check('in.untouchedSize', bal(shirt.itemId, 'SZ-0003').Qty === 0 && !bal(shirt.itemId, 'SZ-0003').LastTxnDate);
    var h1 = Db.readAll('TxnHeaders')[0];
    check('in.header', h1.TxnNo === r1.txnNo && h1.Type === 'IN' && h1.TxnDate === today && h1.LineCount === 3 &&
          h1.Status === 'ACTIVE' && h1.CreatedBy === KEEPER.userId && h1.Notes === 'دفعة الشتاء');
    var l1 = Db.readAll('TxnLines');
    check('in.linesSnapshot', l1.length === 3 && l1.every(function (l) { return l.Direction === 1 && l.TxnDate === today && l.Status === 'ACTIVE'; }) &&
          l1[2].UnitID === 'UNT-03' && l1[0].Category === 'F');
    check('in.totalsPerUnit', r1.totals['UNT-01'] === 14 && r1.totals['UNT-03'] === 3);
    check('in.journalCommitted', Db.readAll('OpJournal').filter(function (j) { return j.OpType === 'TXN_IN'; })
      .every(function (j) { return j.Status === 'COMMITTED'; }));

    // 2. Numbering, idempotency
    var idem = Utilities.getUuid();
    var r2 = Txn.createIn(ctx(KEEPER, null, idem), { lines: [{ itemId: shirt.itemId, sizeId: 'SZ-0001', qty: 1 }] });
    var r2b = Txn.createIn(ctx(KEEPER, null, idem), { lines: [{ itemId: shirt.itemId, sizeId: 'SZ-0001', qty: 1 }] });
    check('in.sequential', r2.txnNo === 'IN-' + year + '-000002', r2.txnNo);
    check('in.idempotent', r2b.duplicate === true && r2b.txnNo === r2.txnNo && bal(shirt.itemId, 'SZ-0001').Qty === 11 &&
          Db.readAll('TxnHeaders').length === 2);

    // 3. Validation (all at once, nothing written)
    var headersBefore = Db.readAll('TxnHeaders').length;
    try {
      Txn.createIn(ctx(), { lines: [{ itemId: shirt.itemId, sizeId: 'SZ-0001', qty: 0 }, { itemId: shirt.itemId, sizeId: 'SZ-0002', qty: 2 },
                                    { itemId: shirt.itemId, sizeId: 'SZ-0002', qty: 2 }, { itemId: 'ITM-NOPE', sizeId: '', qty: 1 }] });
      check('val.allErrors', false, 'no error');
    } catch (e) {
      check('val.allErrors', e.code === 'ERR-TXN-LINES' && e.details && e.details.lines.length === 3, e.code + ' ' + JSON.stringify(e.details));
    }
    expectCode('val.empty', 'ERR-TXN-EMPTY', function () { Txn.createIn(ctx(), { lines: [] }); });
    var tomorrow = Utilities.formatDate(new Date(Date.now() + 36 * 3600 * 1000), Config.TZ, 'yyyy-MM-dd');
    var lastWeek = Utilities.formatDate(new Date(Date.now() - 7 * 86400 * 1000), Config.TZ, 'yyyy-MM-dd');
    expectCode('date.future', 'ERR-TXN-FUTURE', function () { Txn.createIn(ctx(), { date: tomorrow, lines: [{ itemId: scarf.itemId, sizeId: '', qty: 1 }] }); });
    expectCode('date.backdateNeedsPerm', 'ERR-TXN-BACKDATE', function () {
      Txn.createIn(ctx(), { date: lastWeek, lines: [{ itemId: scarf.itemId, sizeId: '', qty: 1 }] });
    });
    expectCode('val.largeNeedsConfirm', 'ERR-TXN-LARGE', function () {
      Txn.createIn(ctx(), { lines: [{ itemId: scarf.itemId, sizeId: '', qty: 5000 }] });
    });
    check('val.nothingWritten', Db.readAll('TxnHeaders').length === headersBefore && bal(scarf.itemId, '').Qty === 3);
    var rBack = Txn.createIn(ctx(ADMIN), { date: lastWeek, lines: [{ itemId: scarf.itemId, sizeId: '', qty: 2 }] });
    check('date.backdatedSaved', !!rBack.txnNo && Db.readAll('TxnHeaders').filter(function (x) { return x.TxnNo === rBack.txnNo; })[0].TxnDate === lastWeek);
    check('date.lastTxnDateKeepsLatest', bal(scarf.itemId, '').LastTxnDate === today && bal(scarf.itemId, '').Qty === 5);
    var rLarge = Txn.createIn(ctx(), { confirmLarge: true, lines: [{ itemId: scarf.itemId, sizeId: '', qty: 600 }] });
    check('val.largeConfirmed', !!rLarge.txnNo && bal(scarf.itemId, '').Qty === 605);
    var arch = Catalog.createItem(ctx(), { name: 'صنف سيؤرشف', category: 'M', unitId: 'UNT-01', groupId: 'SG-0001' });
    Catalog.archiveItem(ctx(), { itemId: arch.itemId });
    expectCode('val.archivedItemRefused', 'ERR-TXN-LINES', function () { Txn.createIn(ctx(), { lines: [{ itemId: arch.itemId, sizeId: '', qty: 1 }] }); });

    // 4. Stock view follows
    var st = Catalog.stockList().filter(function (r) { return r.itemId === shirt.itemId; });
    check('stock.statusAfterIn', st.filter(function (r) { return r.size === 'S'; })[0].status === 'OK' &&
          st.filter(function (r) { return r.size === 'M'; })[0].status === 'LOW' && st.filter(function (r) { return r.size === 'L'; })[0].status === 'NEW');

    // 5. New item + quantity in one operation (decision C)
    var withQty = Catalog.createItem(ctx(), { name: 'بنطلون تجريبي', category: 'M', unitId: 'UNT-01', groupId: 'SG-0002',
      sizeIds: ['SZ-0001', 'SZ-0003'], initialQty: [{ sizeId: 'SZ-0001', qty: 7 }, { sizeId: 'SZ-0003', qty: '' }] });
    var hW = Db.readAll('TxnHeaders').filter(function (x) { return x.TxnNo === withQty.txnNo; })[0];
    check('itemQty.created', !!withQty.itemId && !!withQty.txnNo && hW && hW.Notes === 'توريد مع إضافة الصنف' && hW.LineCount === 1);
    check('itemQty.balances', bal(withQty.itemId, 'SZ-0001').Qty === 7 && bal(withQty.itemId, 'SZ-0003').Qty === 0);
    check('itemQty.audited', ['ITEM_CREATED', 'TXN_CREATED'].every(function (ev) {
      return Db.readAll('AuditLog').some(function (a) { return a.EventType === ev && (a.EntityID === withQty.itemId || a.EntityID === withQty.txnNo); });
    }));
    expectCode('itemQty.needsInAdd', 'ERR-AUTH-FORBIDDEN', function () {
      Catalog.createItem(ctx(KEEPER, CLERK_PERMS), { name: 'صنف بلا صلاحية توريد', category: 'M', unitId: 'UNT-01', groupId: 'SG-0001',
        initialQty: [{ sizeId: '', qty: 3 }] });
    });
    check('itemQty.refusedLeavesNoItem', !Db.readAll('Items').some(function (x) { return x.Name === 'صنف بلا صلاحية توريد'; }));
    var noQty = Catalog.createItem(ctx(KEEPER, CLERK_PERMS), { name: 'صنف بلا كمية', category: 'M', unitId: 'UNT-01', groupId: 'SG-0001',
      initialQty: [{ sizeId: '', qty: '' }] });
    check('itemQty.emptyQtyIsPlainCreate', !!noQty.itemId && !noQty.txnNo);

    // 6. Crash recovery
    var shBefore = bal(shirt.itemId, 'SZ-0002');
    Txn.hooks.crashAfter = 'balances';
    try { Txn.createIn(ctx(), { lines: [{ itemId: shirt.itemId, sizeId: 'SZ-0002', qty: 50 }] }); } catch (e) { /* simulated crash */ }
    Txn.hooks.crashAfter = null;
    var crashedNo = 'IN-' + year + '-' + Ids.pad(Db.readAll('Counters').filter(function (c) { return c.Key === 'TXN:IN:' + year; })[0].LastNo, 6);
    check('crash.leftPartialWrites', bal(shirt.itemId, 'SZ-0002').Qty === shBefore.Qty + 50 &&
          Db.readAll('TxnLines').some(function (l) { return l.TxnNo === crashedNo; }));
    Lock.run(function () { /* next write: recovery runs first */ });
    check('crash.rolledBack', bal(shirt.itemId, 'SZ-0002').Qty === shBefore.Qty && bal(shirt.itemId, 'SZ-0002').LastTxnDate === shBefore.LastTxnDate &&
          !Db.readAll('TxnLines').some(function (l) { return l.TxnNo === crashedNo; }) &&
          !Db.readAll('TxnHeaders').some(function (x) { return x.TxnNo === crashedNo; }));
    check('crash.journalRolledBack', Db.readAll('OpJournal').some(function (j) { return j.Status === 'ROLLED_BACK' && j.OpType === 'TXN_IN'; }));

    Txn.hooks.crashAfter = 'header';
    try { Txn.createIn(ctx(), { lines: [{ itemId: shirt.itemId, sizeId: 'SZ-0002', qty: 2 }] }); } catch (e) { /* simulated crash */ }
    Txn.hooks.crashAfter = null;
    Lock.run(function () {});
    check('crash.afterHeaderRollsForward', bal(shirt.itemId, 'SZ-0002').Qty === shBefore.Qty + 2 &&
          Db.readAll('OpJournal').some(function (j) { return j.Status === 'RECOVERED' && j.OpType === 'TXN_IN'; }));

    Txn.hooks.crashAfter = 'lines';
    try {
      Catalog.createItem(ctx(), { name: 'صنف سيتراجع', category: 'F', unitId: 'UNT-01', groupId: 'SG-0002', initialQty: [{ sizeId: 'SZ-0002', qty: 9 }] });
    } catch (e) { /* simulated crash */ }
    Txn.hooks.crashAfter = null;
    Lock.run(function () {});
    check('crash.itemWithQtyRolledBack', !Db.readAll('Items').some(function (x) { return x.Name === 'صنف سيتراجع'; }) &&
          Db.readAll('Balances').length === Db.readAll('ItemSizes').length);

    // 6b. Cancel (scope decision 5) — and the real case: wrong unit -> cancel -> change unit
    function hdr(no) { return Db.readAll('TxnHeaders').filter(function (x) { return x.TxnNo === no; })[0]; }
    var rc = Txn.createIn(ctx(), { lines: [{ itemId: shirt.itemId, sizeId: 'SZ-0003', qty: 7 }] });
    expectCode('cancel.reasonRequired', 'ERR-TXN-REASON', function () { Txn.cancel(ctx(), { txnNo: rc.txnNo, reason: ' ' }, 'IN'); });
    expectCode('cancel.ownOnly', 'ERR-TXN-OWN', function () { Txn.cancel(ctx(OTHER, OTHER_PERMS), { txnNo: rc.txnNo, reason: 'ليست لي' }, 'IN'); });
    expectCode('cancel.staleVersion', 'ERR-SYS-CONFLICT', function () { Txn.cancel(ctx(), { txnNo: rc.txnNo, reason: 'نسخة قديمة', version: 99 }, 'IN'); });
    var cx = Txn.cancel(ctx(), { txnNo: rc.txnNo, reason: 'كمية خاطئة', version: 1 }, 'IN');
    var hc = hdr(rc.txnNo);
    check('cancel.done', cx.status === 'CANCELLED' && hc.Status === 'CANCELLED' && hc.CancelReason === 'كمية خاطئة' &&
          hc.CancelledBy === KEEPER.userId && hc.Version === 2);
    check('cancel.balanceBack', bal(shirt.itemId, 'SZ-0003').Qty === 0);
    check('cancel.linesMarked', Db.readAll('TxnLines').filter(function (l) { return l.TxnNo === rc.txnNo; })
      .every(function (l) { return l.Status === 'CANCELLED'; }));
    check('cancel.audited', Db.readAll('AuditLog').some(function (a) { return a.EventType === 'TXN_CANCELLED' && a.EntityID === rc.txnNo && a.Reason === 'كمية خاطئة'; }));
    expectCode('cancel.twiceRefused', 'ERR-TXN-CANCELLED', function () { Txn.cancel(ctx(ADMIN), { txnNo: rc.txnNo, reason: 'مرة ثانية' }, 'IN'); });

    var wrongUnit = Catalog.createItem(ctx(), { name: 'جوارب بوحدة خاطئة', category: 'M', unitId: 'UNT-03', groupId: 'SG-0001',
      initialQty: [{ sizeId: '', qty: 4 }] });
    expectCode('unitFix.lockedWhileActive', 'ERR-ITM-LOCKED', function () { Catalog.updateItem(ctx(), { itemId: wrongUnit.itemId, unitId: 'UNT-01' }); });
    Txn.cancel(ctx(), { txnNo: wrongUnit.txnNo, reason: 'الوحدة خاطئة' }, 'IN');
    expectCode('unitFix.adminOnlyAfterCancel', 'ERR-ITM-ADMINONLY', function () { Catalog.updateItem(ctx(), { itemId: wrongUnit.itemId, unitId: 'UNT-01' }); });
    Catalog.updateItem(ctx(ADMIN), { itemId: wrongUnit.itemId, unitId: 'UNT-01' });
    check('unitFix.adminChangedUnit', Db.readAll('Items').filter(function (x) { return x.ItemID === wrongUnit.itemId; })[0].UnitID === 'UNT-01');

    // Cancelling an IN whose stock was already issued is refused (an OUT line is simulated; OUT itself is Stage 5).
    var sBal = bal(shirt.itemId, 'SZ-0001');
    Db.append('TxnLines', [{ TxnNo: 'OUT-' + year + '-999999', LineNo: 1, SkuID: skuOf(shirt.itemId, 'SZ-0001'), Qty: 10, Direction: -1,
                             TxnDate: today, Status: 'ACTIVE', UnitID: 'UNT-01', Category: 'F' }]);
    Db.writeCells('Balances', sBal._row, { Qty: sBal.Qty - 10 });
    try {
      Txn.cancel(ctx(ADMIN), { txnNo: r1.txnNo, reason: 'تجربة الرفض' }, 'IN');
      check('cancel.negativeRefused', false, 'no error');
    } catch (e) {
      check('cancel.negativeRefused', e.code === 'ERR-TXN-CANCELNEG' && e.message.indexOf('OUT-' + year + '-999999') >= 0, e.code + ' ' + e.message);
    }
    check('cancel.refusedChangesNothing', hdr(r1.txnNo).Status === 'ACTIVE' && bal(shirt.itemId, 'SZ-0001').Qty === sBal.Qty - 10);

    // Interrupted cancel: before the header -> undone; after it -> completed.
    var rk = Txn.createIn(ctx(), { lines: [{ itemId: scarf.itemId, sizeId: '', qty: 4 }] });
    var scarfQty = bal(scarf.itemId, '').Qty;
    Txn.hooks.crashAfter = 'cancel.balances';
    try { Txn.cancel(ctx(), { txnNo: rk.txnNo, reason: 'انقطاع' }, 'IN'); } catch (e) { /* simulated crash */ }
    Txn.hooks.crashAfter = null;
    Lock.run(function () {});
    check('cancelCrash.rolledBack', hdr(rk.txnNo).Status === 'ACTIVE' && bal(scarf.itemId, '').Qty === scarfQty &&
          Db.readAll('TxnLines').filter(function (l) { return l.TxnNo === rk.txnNo; }).every(function (l) { return l.Status === 'ACTIVE'; }));
    Txn.hooks.crashAfter = 'cancel.header';
    try { Txn.cancel(ctx(), { txnNo: rk.txnNo, reason: 'انقطاع بعد الحفظ' }, 'IN'); } catch (e) { /* simulated crash */ }
    Txn.hooks.crashAfter = null;
    Lock.run(function () {});
    check('cancelCrash.completed', hdr(rk.txnNo).Status === 'CANCELLED' && bal(scarf.itemId, '').Qty === scarfQty - 4);

    // 6c. OUT (Stage 5): what was issued and what remains
    var pants = Catalog.createItem(ctx(), { name: 'سروال تجريبي', category: 'M', unitId: 'UNT-01', groupId: 'SG-0002',
      sizeIds: ['SZ-0001', 'SZ-0002'], initialQty: [{ sizeId: 'SZ-0001', qty: 10 }, { sizeId: 'SZ-0002', qty: 5 }] });
    var o1 = Txn.createOut(ctx(), { notes: 'صرف تجريبي', lines: [{ itemId: pants.itemId, sizeId: 'SZ-0001', qty: 4 }, { itemId: pants.itemId, sizeId: 'SZ-0002', qty: 5 }] });
    check('out.number', o1.txnNo === 'OUT-' + year + '-000001', o1.txnNo);
    check('out.balances', bal(pants.itemId, 'SZ-0001').Qty === 6 && bal(pants.itemId, 'SZ-0002').Qty === 0);
    check('out.remainingReturned', o1.lines.length === 2 && o1.lines[0].remaining === 6 && o1.lines[1].remaining === 0 && o1.lines[0].qty === 4);
    var ho = hdr(o1.txnNo);
    check('out.header', ho.Type === 'OUT' && ho.LineCount === 2 && Db.readAll('TxnLines').filter(function (l) { return l.TxnNo === o1.txnNo; })
      .every(function (l) { return l.Direction === -1; }));
    var headersBeforeOut = Db.readAll('TxnHeaders').length;
    try {
      Txn.createOut(ctx(), { lines: [{ itemId: pants.itemId, sizeId: 'SZ-0001', qty: 7 }, { itemId: pants.itemId, sizeId: 'SZ-0002', qty: 1 }] });
      check('out.insufficientRefused', false, 'no error');
    } catch (e) {
      check('out.insufficientRefused', e.code === 'ERR-TXN-STOCK' && e.details.lines.length === 2 && e.details.lines[0].available === 6 &&
            e.details.lines[1].available === 0, e.code + ' ' + JSON.stringify(e.details));
    }
    check('out.refusedWritesNothing', Db.readAll('TxnHeaders').length === headersBeforeOut && bal(pants.itemId, 'SZ-0001').Qty === 6 &&
          Db.readAll('Counters').filter(function (c) { return c.Key === 'TXN:OUT:' + year; })[0].LastNo === 1);
    // S has 6 now, but nothing existed last week (it all arrived today).
    try {
      Txn.createOut(ctx(ADMIN), { date: lastWeek, lines: [{ itemId: pants.itemId, sizeId: 'SZ-0001', qty: 1 }] });
      check('out.backdatedBeforeStockRefused', false, 'no error');
    } catch (e) {
      check('out.backdatedBeforeStockRefused', e.code === 'ERR-TXN-STOCK' && /لم يكن الرصيد كافيًا/.test(e.details.lines[0].message), e.code);
    }
    var o2 = Txn.createOut(ctx(), { lines: [{ itemId: pants.itemId, sizeId: 'SZ-0001', qty: 6 }] });
    check('out.exactBalanceAllowed', o2.lines[0].remaining === 0 && bal(pants.itemId, 'SZ-0001').Qty === 0);
    // scarf: 2 arrived last week (back-dated IN above), the rest today.
    var oBack = Txn.createOut(ctx(ADMIN), { date: lastWeek, lines: [{ itemId: scarf.itemId, sizeId: '', qty: 2 }] });
    check('out.backdatedWithinStock', !!oBack.txnNo && hdr(oBack.txnNo).TxnDate === lastWeek);
    expectCode('out.backdatedOverStockRefused', 'ERR-TXN-STOCK', function () {
      Txn.createOut(ctx(ADMIN), { date: lastWeek, lines: [{ itemId: scarf.itemId, sizeId: '', qty: 1 }] });
    });
    Txn.cancel(ctx(), { txnNo: o1.txnNo, reason: 'صرف خاطئ' }, 'OUT');
    check('out.cancelRestores', bal(pants.itemId, 'SZ-0001').Qty === 4 && bal(pants.itemId, 'SZ-0002').Qty === 5 && hdr(o1.txnNo).Status === 'CANCELLED');
    try {
      Txn.cancel(ctx(ADMIN), { txnNo: pants.txnNo, reason: 'اختبار' }, 'IN');
      check('out.cancelIssuedInRefused', false, 'no error');
    } catch (e) {
      check('out.cancelIssuedInRefused', e.code === 'ERR-TXN-CANCELNEG' && e.message.indexOf(o2.txnNo) >= 0, e.code + ' ' + e.message);
    }
    var stP = Catalog.stockList('').filter(function (r) { return r.itemId === pants.itemId && r.size === 'S'; })[0];
    check('report.receivedIssuedRemaining', stP.received === 10 && stP.issued === 6 && stP.qty === 4, JSON.stringify(stP));
    var stLater = Catalog.stockList('2099-01-01').filter(function (r) { return r.itemId === pants.itemId && r.size === 'S'; })[0];
    check('report.fromDate', stLater.received === 0 && stLater.issued === 0 && stLater.qty === 4);
    var fo = Txn.formData(ctx(), 'OUT');
    var foShirt = fo.items.filter(function (x) { return x.itemId === shirt.itemId; })[0];
    check('outForm.onlyInStock', !fo.items.some(function (x) { return x.itemId === noQty.itemId; }) &&
          foShirt && foShirt.zero.indexOf('L') >= 0 && !foShirt.sizes.some(function (z) { return z.label === 'L'; }) &&
          fo.items.filter(function (x) { return x.itemId === pants.itemId; })[0].sizes.every(function (z) { return z.qty > 0; }));
    Txn.hooks.crashAfter = 'balances';
    try { Txn.createOut(ctx(), { lines: [{ itemId: pants.itemId, sizeId: 'SZ-0001', qty: 1 }] }); } catch (e) { /* simulated crash */ }
    Txn.hooks.crashAfter = null;
    Lock.run(function () {});
    check('out.crashRolledBack', bal(pants.itemId, 'SZ-0001').Qty === 4);

    // 7. Reads for the screens
    var pg = Txn.page('IN', { showCancelled: true });
    var row1 = pg.rows.filter(function (r) { return r.txnNo === r1.txnNo; })[0];
    check('page.newestFirst', pg.rows[0].txnNo > pg.rows[pg.rows.length - 1].txnNo);
    check('page.row', row1 && row1.itemCount === 2 && row1.createdBy === KEEPER.userId && row1.items.join('|') === 'تيشيرت تجريبي|حجاب تجريبي' && row1.by === KEEPER.fullName &&
          row1.totals.some(function (t) { return t.unit === 'قطعة' && t.qty === 14; }) && row1.totals.some(function (t) { return t.unit === 'درزن' && t.qty === 3; }));
    var g1 = Txn.get('IN', r1.txnNo);
    check('get.groupedByItem', g1.items.length === 2 && g1.items[0].name === 'تيشيرت تجريبي' && g1.items[0].total === 14 &&
          g1.items[0].sizes.map(function (z) { return z.size + ':' + z.qty; }).join(' ') === 'S:10 M:4' &&
          g1.items[1].sizes.length === 0 && g1.items[1].unit === 'درزن' && g1.items[1].total === 3);
    expectCode('get.notFound', 'ERR-TXN-NOTFOUND', function () { Txn.get('IN', 'IN-1999-000001'); });
    var fd = Txn.formData(ctx(), 'IN');
    check('form.items', fd.items.some(function (x) { return x.itemId === shirt.itemId && x.sizes.length === 3; }) &&
          !fd.items.some(function (x) { return x.itemId === arch.itemId; }) && fd.today === today && fd.canBackdate === false);

    // 7b. Stage 6: list filters on the server
    function nos(f) { return Txn.page('IN', f).rows.map(function (x) { return x.txnNo; }); }
    var allIn = Txn.page('IN', { showCancelled: true });
    check('list.cancelledHiddenByDefault', nos({}).indexOf(rc.txnNo) < 0 && nos({ showCancelled: true }).indexOf(rc.txnNo) >= 0 &&
          allIn.total === Db.readAll('TxnHeaders').filter(function (x) { return x.Type === 'IN'; }).length);
    check('list.searchByNumber', nos({ q: r1.txnNo.slice(-6) })[0] === r1.txnNo);
    check('list.searchByItemAlias', nos({ q: 'تيشيرت  تجريبى' }).indexOf(r1.txnNo) >= 0 && nos({ q: 'سروال' }).indexOf(r1.txnNo) < 0);
    check('list.searchByNote', nos({ q: 'دفعة الشتاء' })[0] === r1.txnNo);
    check('list.dateRange', nos({ from: lastWeek, to: lastWeek }).join('|') === rBack.txnNo && nos({ from: tomorrow }).length === 0);
    check('list.byUser', nos({ by: ADMIN.userId }).every(function (no) { return hdr(no).CreatedBy === ADMIN.userId; }) &&
          nos({ by: ADMIN.userId }).indexOf(rBack.txnNo) >= 0 && allIn.users.some(function (u) { return u.userId === KEEPER.userId && u.name === KEEPER.fullName; }));
    var pAll = Txn.page('IN', { showCancelled: true, all: true });
    check('list.printAllWithFullItems', pAll.rows.length === allIn.total && pAll.rows.every(function (x) { return x.items.length === x.itemCount; }));
    check('list.paging', allIn.pageSize === 50 && allIn.page === 0 && Txn.page('IN', { page: 99 }).rows.length === 0);
    // Speed 1b: without a search only the end of the lines sheet is read; same rows as reading it all.
    var same = function (f) { return JSON.stringify(Txn.page('IN', f).rows) === JSON.stringify(Txn.page('IN', Object.assign({ forceFull: true }, f)).rows); };
    check('list.tailReadSameAsFull', same({}) && same({ showCancelled: true }) && same({ from: lastWeek, to: lastWeek }) &&
          same({ showCancelled: true, all: true }) && Txn.page('IN', {}).rows.every(function (r) { return r.items.length > 0; }));

    // 7c. «حركات الصنف»
    var hist = Txn.itemHistory(ctx(), { itemId: pants.itemId });
    var hs = hist.lines.filter(function (l) { return l.size === 'S'; });
    check('history.activeOnlyOldestFirst', hist.item.name === 'سروال تجريبي' && hist.lines.every(function (l) { return l.txnNo !== o1.txnNo; }) &&
          hs.length === 2 && hs[0].type === 'IN' && hs[0].qty === 10 && hs[1].type === 'OUT' && hs[1].qty === 6 && !('balance' in hs[0]));
    check('history.sizesListed', hist.item.sizes.map(function (z) { return z.label; }).join(',') === 'S,M' && hist.partial === false);
    var histOut = Txn.itemHistory(ctx(OTHER, { 'out.view': 'YES' }), { itemId: pants.itemId });
    check('history.permissionsSplit', histOut.lines.length > 0 && histOut.lines.every(function (l) { return l.type === 'OUT'; }) && histOut.partial === true);
    expectCode('history.needsAView', 'ERR-AUTH-FORBIDDEN', function () { Txn.itemHistory(ctx(OTHER, { 'items.view': 'YES' }), { itemId: pants.itemId }); });

    // 7d. «فحص سلامة الأرصدة» (Stage 7). Every balance so far came from real operations,
    // except the simulated OUT line of step 4 (rows without a transaction, balance adjusted by hand).
    var ig = Txn.integrity();
    check('integrity.balancesMatchMovements', ig.balances.length === 0 && ig.checked > 0, JSON.stringify(ig.balances).slice(0, 300));
    check('integrity.flagsRowsWithoutTxn', ig.txns.length === 1 && ig.txns[0].txnNo === 'OUT-' + year + '-999999' && ig.txns[0].reason === 'NO_HEADER',
          JSON.stringify(ig.txns).slice(0, 300));
    var pm = bal(pants.itemId, 'SZ-0001');
    Db.writeCells('Balances', pm._row, { Qty: pm.Qty + 3 }); // a hand edit in the sheet
    var ig2 = Txn.integrity();
    check('integrity.detectsWrongBalance', ig2.ok === false && ig2.balances.length === 1 && ig2.balances[0].item === 'سروال تجريبي' &&
          ig2.balances[0].size === 'S' && ig2.balances[0].recorded === pm.Qty + 3 && ig2.balances[0].expected === pm.Qty,
          JSON.stringify(ig2.balances));
    Db.writeCells('Balances', pm._row, { Qty: pm.Qty });
    check('integrity.readOnlyAndAudited', bal(pants.itemId, 'SZ-0001').Qty === pm.Qty &&
          Db.readAll('AuditLog').filter(function (a) { return a.EventType === 'INTEGRITY_CHECK'; }).length === 2);

    // 7e. «+ مقاس وصل لأول مرة» (items.addSizes, in.add): add only, from the item's own group
    var vest = Catalog.createItem(ctx(), { name: 'صدرية تجريبية', category: 'F', unitId: 'UNT-01', groupId: 'SG-0002', sizeIds: ['SZ-0001'], confirmSimilar: true });
    var vestRow = function () { return Db.readAll('Items').filter(function (x) { return x.ItemID === vest.itemId; })[0]; };
    var vestOn = function () { return Db.readAll('ItemSizes').filter(function (k) { return k.ItemID === vest.itemId && k.Status === 'ACTIVE'; }).map(function (k) { return k.SizeID; }).sort().join(','); };
    var v0 = vestRow().Version;
    var moreOf = function () { return Txn.formData(ctx(), 'IN').items.filter(function (x) { return x.itemId === vest.itemId; })[0].more.map(function (z) { return z.label; }).join(','); };
    check('addSizes.formListsSizesNotOn', moreOf() === 'M,L');
    var added = Catalog.addItemSizes(ctx(OTHER, OTHER_PERMS), { itemId: vest.itemId, sizeIds: ['SZ-0002', 'SZ-9999'] });
    check('addSizes.addsFromGroupOnly', added.added.join() === 'SZ-0002' && vestOn() === 'SZ-0001,SZ-0002' && bal(vest.itemId, 'SZ-0002').Qty === 0 &&
          vestRow().Version === v0 + 1 && moreOf() === 'L');
    var again = Catalog.addItemSizes(ctx(OTHER, OTHER_PERMS), { itemId: vest.itemId, sizeIds: ['SZ-0001'] });
    check('addSizes.neverSwitchesOff', again.added.length === 0 && vestOn() === 'SZ-0001,SZ-0002');
    expectCode('addSizes.otherGroupRefused', 'ERR-ITM-NOSIZES', function () { Catalog.addItemSizes(ctx(OTHER, OTHER_PERMS), { itemId: vest.itemId, sizeIds: ['SZ-9999'] }); });
    expectCode('addSizes.noSizeItemRefused', 'ERR-ITM-NOSIZES', function () { Catalog.addItemSizes(ctx(OTHER, OTHER_PERMS), { itemId: scarf.itemId, sizeIds: ['SZ-0001'] }); });
    var vIn = Txn.createIn(ctx(OTHER, OTHER_PERMS), { lines: [{ itemId: vest.itemId, sizeId: 'SZ-0002', qty: 4 }] });
    check('addSizes.thenReceived', !!vIn.txnNo && bal(vest.itemId, 'SZ-0002').Qty === 4);

    // 8. Routes
    var r = routes_();
    check('routes.permissions', r['in.create'].perm === 'in.add' && r['in.create'].write === true && r['in.page'].perm === 'in.view' &&
          r['in.get'].perm === 'in.view' && r['in.form'].perm === 'in.add' && r['in.cancel'].perm === 'in.cancel' && r['in.cancel'].write === true &&
          r['out.create'].perm === 'out.add' && r['out.create'].write === true && r['out.page'].perm === 'out.view' && r['out.get'].perm === 'out.view' &&
          r['out.form'].perm === 'out.add' && r['out.cancel'].perm === 'out.cancel' && r['out.cancel'].write === true &&
          !!r['items.history'] && !r['items.history'].write && r['system.integrity'].admin === true && !r['system.integrity'].write &&
          r['items.addSizes'].perm === 'in.add' && r['items.addSizes'].write === true && r['items.setSizes'].perm === 'items.manage');
    var gc = Txn.get('IN', rc.txnNo);
    check('get.cancelInfo', gc.status === 'CANCELLED' && gc.cancelReason === 'كمية خاطئة' && gc.cancelledBy === KEEPER.fullName &&
          gc.createdBy === KEEPER.userId && gc.version === 2 && gc.items[0].lines[0].sizeId === 'SZ-0003' && gc.items[0].lines[0].qty === 7);
  } catch (e) {
    check('UNEXPECTED', false, (e && (e.code || '')) + ' ' + (e && e.message) + ' ' + (e && e.stack));
  } finally {
    Txn.hooks.crashAfter = null;
    Audit.setActor(null);
    Cache.setPrefix('');
    Db.useAliases({});
    cleanupTestSheets_(ss);
  }
  var failed = results.filter(function (x) { return !x.ok; });
  console.log('==== TXN SELF-TEST: ' + (results.length - failed.length) + '/' + results.length + ' passed ====');
  if (failed.length) console.log('FAILED: ' + failed.map(function (f) { return f.name; }).join(', '));
  return { passed: results.length - failed.length, total: results.length };
}
