/**
 * runHandoverSelfTest — checks «تجهيز النظام للتسليم» (handoverClear_) on temporary
 * "_TEST_" tables: what must be cleared is cleared, what must stay stays, numbering
 * restarts, unused settings go, cached accounts are forgotten. The real data, the
 * sheets' protection and PRODUCTION_MODE are never touched.
 */
function runHandoverSelfTest() {
  Guard.assertEditor();
  var results = [];
  function check(name, cond, note) {
    results.push({ name: name, ok: !!cond });
    console.log((cond ? 'PASS ' : 'FAIL ') + name + (note ? ' — ' + note : ''));
  }
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var KEEP = ['Settings', 'Units', 'Seasons', 'SizeGroups', 'Sizes', 'Counters'];
  var T = HANDOVER.CLEAR.concat(KEEP);
  var aliases = {};
  T.forEach(function (t) { aliases[t] = '_TEST_' + t; });
  var prodBefore = Props.isProductionMode();

  try {
    cleanupTestSheets_(ss);
    Db.useAliases(aliases);
    Cache.setPrefix('H' + Utilities.getUuid().slice(0, 8) + ':');
    T.forEach(function (t) { Db.createTable(t); });
    var now = new Date();
    var base = { Status: 'ACTIVE', Version: 1, CreatedBy: 'TEST', CreatedAt: now };
    function m(a, b) { var o = {}, k; for (k in a) o[k] = a[k]; for (k in b) o[k] = b[k]; return o; }

    // A small "trial" system.
    Db.append('Settings', [['MAX_ACTIVE_USERS', '20'], ['PBKDF2_ITERATIONS', '600000'], ['SESSION_IDLE_MINUTES', '30'], ['JOURNAL_RETENTION_DAYS', '30']]
      .map(function (s) { return { Key: s[0], Value: s[1], Description: '', UpdatedBy: 'TEST', UpdatedAt: now }; }));
    Db.append('Units', [m(base, { UnitID: 'UNT-01', Name: 'قطعة', SortOrder: 1 })]);
    Db.append('Seasons', [m(base, { SeasonID: 'SSN-01', Name: 'صيفي', SortOrder: 1 })]);
    Db.append('SizeGroups', [m(base, { GroupID: 'SG-0001', Name: 'مقاسات حرفية', SortOrder: 1, IsSystem: false })]);
    Db.append('Sizes', [m(base, { SizeID: 'SZ-0001', GroupID: 'SG-0001', Label: 'S', Aliases: '', SortOrder: 1 })]);
    Db.append('Items', [m(base, { ItemID: 'ITM-0001', Name: 'صنف', Category: 'F', UnitID: 'UNT-01', SizeGroupID: 'SG-0001', SeasonID: 'SSN-01', MinStock: 0 })]);
    Db.append('ItemSizes', [m(base, { SkuID: 'SKU-00001', ItemID: 'ITM-0001', SizeID: 'SZ-0001' })]);
    Db.append('Balances', [{ SkuID: 'SKU-00001', Qty: 5, LastTxnDate: '2026-12-01', UpdatedAt: now }]);
    Db.append('TxnHeaders', [{ TxnNo: 'IN-2026-000001', Type: 'IN', TxnDate: '2026-12-01', Status: 'ACTIVE', LineCount: 1, Version: 1, CreatedBy: 'USR-T1', CreatedAt: now }]);
    Db.append('TxnLines', [{ TxnNo: 'IN-2026-000001', LineNo: 1, SkuID: 'SKU-00001', Qty: 5, Direction: 1, TxnDate: '2026-12-01', Status: 'ACTIVE' }]);
    Db.append('Users', [{ UserID: 'USR-T1', Username: 'trial.user', FullName: 'تجربة', Role: 'USER', Status: 'ACTIVE', Version: 1 }]);
    Db.append('Permissions', [{ UserID: 'USR-T1', PermissionKey: 'in.add', Level: 'YES', UpdatedBy: 'TEST', UpdatedAt: now }]);
    Db.append('Counters', [['UNT', 1], ['SZ', 1], ['USR', 7], ['ITM', 62], ['SKU', 243], ['TXN:IN:2026', 40], ['TXN:OUT:2025', 900]]
      .map(function (c) { return { Key: c[0], LastNo: c[1], UpdatedAt: now }; }));
    Audit.log({ event: 'TEST', entity: 'System', entityId: 'trial', actor: { userId: 'TEST', name: 'TEST' } });
    Cache.put('user:USR-T1', { userId: 'USR-T1', role: 'USER' }, 300);
    SpreadsheetApp.flush();

    var r = Lock.run(function () { return handoverClear_(); }, { recover: false });
    SpreadsheetApp.flush();

    var counts = {};
    T.forEach(function (t) { counts[t] = Db.count(t); });
    check('handover.trialDataCleared', HANDOVER.CLEAR.every(function (t) { return counts[t] === 0; }), JSON.stringify(counts));
    check('handover.reportCountsRows', r.cleared.Items === 1 && r.cleared.TxnLines === 1 && r.cleared.Users === 1 && r.cleared.AuditLog === 1);
    check('handover.referenceListsKept', counts.Units === 1 && counts.Seasons === 1 && counts.SizeGroups === 1 && counts.Sizes === 1);
    var keys = Db.readAll('Counters').map(function (c) { return c.Key; }).sort().join(',');
    check('handover.numberingRestarts', keys === 'SZ,UNT,USR' && r.counters.length === 4, keys);
    var setKeys = Db.readAll('Settings').map(function (s) { return s.Key; }).sort().join(',');
    check('handover.unusedSettingsDropped', setKeys === 'MAX_ACTIVE_USERS,SESSION_IDLE_MINUTES' && r.settings.length === 2, setKeys);
    check('handover.cachedAccountForgotten', Cache.get('user:USR-T1') === null);
    check('handover.productionModeUntouched', Props.isProductionMode() === prodBefore);
    var next = Lock.run(function () { return Counters.nextCode('ITM') + ' ' + Counters.nextTxnNo('IN', 2026); }, { recover: false });
    check('handover.firstRealNumbers', next === 'ITM-0001 IN-2026-000001', next);
  } catch (e) {
    check('UNEXPECTED', false, (e && (e.code || '')) + ' ' + (e && e.message) + ' ' + (e && e.stack));
  } finally {
    Cache.setPrefix('');
    Db.useAliases({});
    cleanupTestSheets_(ss);
    Catalog.invalidate();
    Settings.invalidate();
  }
  var failed = results.filter(function (x) { return !x.ok; });
  console.log('==== HANDOVER SELF-TEST: ' + (results.length - failed.length) + '/' + results.length + ' passed ====');
  if (failed.length) console.log('FAILED: ' + failed.map(function (f) { return f.name; }).join(', '));
  return { passed: results.length - failed.length, total: results.length };
}
