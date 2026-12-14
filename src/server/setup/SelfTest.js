/**
 * runSelfTest — integration tests for the core layer, run from the editor.
 * Uses ONLY temporary sheets prefixed "_TEST_" (deleted at the end).
 * Production tables are never touched.
 */
function runSelfTest() {
  Guard.assertEditor();
  var results = [];
  function check(name, cond, note) {
    results.push({ name: name, ok: !!cond, note: note || '' });
    console.log((cond ? 'PASS ' : 'FAIL ') + name + (note ? ' — ' + note : ''));
  }
  function expectError(name, code, fn) {
    try { fn(); check(name, false, 'no error thrown'); }
    catch (e) { check(name, e && e.code === code, 'got ' + (e && (e.code || e.message))); }
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var TEST_TABLES = { OpJournal: '_TEST_OpJournal', AuditLog: '_TEST_AuditLog', Counters: '_TEST_Counters' };

  Db.registerSchema('_TEST_Db', { key: 'Id', columns: [
    { name: 'Id', type: 'text', max: null }, { name: 'Label', type: 'text', max: 20 },
    { name: 'Qty', type: 'num', max: null }, { name: 'Flag', type: 'bool', max: null },
    { name: 'At', type: 'ts', max: null }, { name: 'Data', type: 'json', max: null }
  ] });
  Db.registerSchema('_TEST_Bad', { key: null, columns: [{ name: 'Expected', type: 'text', max: null }] });

  try {
    cleanupTestSheets_(ss);
    Db.useAliases(TEST_TABLES);
    Object.keys(TEST_TABLES).forEach(function (t) { Db.createTable(t); });
    Db.createTable('_TEST_Db');

    // 1. Round trip of tricky values.
    var tricky = ['11-12', '=1+1', '+966500000000', '-5', '@user', 'صدرية نسائي', '3/4', '001', 'TRUE'];
    var now = new Date();
    Db.append('_TEST_Db', tricky.map(function (v, i) {
      return { Id: 'R' + i, Label: v, Qty: i * 1.5, Flag: i % 2 === 0, At: now, Data: { v: v, list: [1, 2] } };
    }));
    SpreadsheetApp.flush();
    Db.resetCache();
    var back = Db.readAll('_TEST_Db');
    check('roundTrip.count', back.length === tricky.length, back.length + ' rows');
    tricky.forEach(function (v, i) {
      check('roundTrip.text[' + v + ']', back[i].Label === v, JSON.stringify(back[i].Label));
    });
    check('roundTrip.num', back[3].Qty === 4.5);
    check('roundTrip.bool', back[0].Flag === true && back[1].Flag === false);
    check('roundTrip.ts', back[0].At instanceof Date && Math.abs(back[0].At - now) < 2000);
    check('roundTrip.json', back[2].Data && back[2].Data.list && back[2].Data.list[1] === 2);
    var formulas = ss.getSheetByName('_TEST_Db').getRange(2, 2, tricky.length, 1).getFormulas()
      .filter(function (r) { return r[0] !== ''; });
    check('formulaInjectionBlocked', formulas.length === 0, formulas.length + ' formulas found');

    // 2. Table growth keeps plain-text format (row > initial 100).
    var many = [];
    for (var i = 0; i < 600; i++) many.push({ Id: 'G' + i, Label: '13-14', Qty: 1 });
    Db.append('_TEST_Db', many);
    SpreadsheetApp.flush();
    Db.resetCache();
    var grown = Db.readLast('_TEST_Db', 5);
    check('growth.textStaysText', grown.every(function (r) { return r.Label === '13-14'; }), JSON.stringify(grown[0].Label));
    check('growth.readColumns', Db.readColumns('_TEST_Db', ['Id', 'Qty']).length === tricky.length + 600);

    // 3. Validation.
    expectError('lengthLimit', 'ERR-VAL-LENGTH', function () {
      Db.append('_TEST_Db', [{ Id: 'X', Label: new Array(30).join('ا') }]);
    });
    expectError('numberType', 'ERR-VAL-TYPE', function () {
      Db.append('_TEST_Db', [{ Id: 'X', Qty: 'abc' }]);
    });

    // 4. Header verification.
    var bad = ss.insertSheet('_TEST_Bad');
    bad.getRange(1, 1).setValue('Wrong');
    Db.resetCache();
    expectError('schemaMismatchDetected', 'ERR-SYS-SCHEMA', function () { Db.readAll('_TEST_Bad'); });

    // 5. Counters and IDs (inside the lock).
    var seq = Lock.run(function () {
      return [Counters.nextTxnNo('IN', 2026), Counters.nextTxnNo('IN', 2026), Counters.nextTxnNo('OUT', 2026),
              Counters.nextCode('ITM'), Counters.nextCode('ITM')];
    }, { recover: false });
    check('counters.sequence', seq.join(',') === 'IN-2026-000001,IN-2026-000002,OUT-2026-000001,ITM-0001,ITM-0002',
          seq.join(','));
    var outside = false;
    try { Counters.next('X'); } catch (e) { outside = true; }
    check('counters.requireLock', outside);

    // 6. Journal: crash recovery, unknown op type, idempotency.
    Journal.register('TEST_ROLLBACK', { recover: function () { return 'ROLLED_BACK'; } });
    Journal.register('TEST_FORWARD', { recover: function () { return 'RECOVERED'; } });
    Lock.run(function () {
      Journal.begin('TEST_ROLLBACK', 'k1', { a: 1 });       // simulated crash: never committed
      Journal.begin('TEST_FORWARD', 'k2', { b: 2 });        // simulated crash
      Journal.begin('TEST_UNKNOWN', 'k3', {});              // no handler
      var ok = Journal.begin('TEST_FORWARD', 'k4', {});
      Journal.commit(ok, { txnNo: 'IN-2026-000009' });
    }, { recover: false });
    var rep = Lock.run(function () { return Journal.recoverPending(); }, { recover: false });
    check('journal.recovery', rep.processed === 3 && rep.rolledBack === 1 && rep.recovered === 1 && rep.needsReview === 1,
          JSON.stringify(rep));
    var rep2 = Lock.run(function () { return Journal.recoverPending(); }, { recover: false });
    check('journal.idempotentRecovery', rep2.processed === 0);
    var found = Lock.run(function () { return Journal.findCommitted('k4'); }, { recover: false });
    check('journal.idempotencyKey', found && found.txnNo === 'IN-2026-000009', JSON.stringify(found));
    check('journal.unknownKeyNull', Lock.run(function () { return Journal.findCommitted('nope'); }, { recover: false }) === null);

    // 7. Audit: actor snapshot and oversized JSON.
    Audit.log({ event: 'TEST', entity: 'X', entityId: '1', before: { big: new Array(60000).join('x') },
                after: { ok: true }, actor: { userId: 'USR-0001', name: 'اختبار' } });
    var lastAudit = Db.readLast('AuditLog', 1)[0];
    check('audit.actorSnapshot', lastAudit.UserName === 'اختبار');
    check('audit.truncatesLargeJson', lastAudit.Before && lastAudit.Before._truncated === true);
    check('audit.recoveryLogged', Db.readAll('AuditLog').filter(function (r) { return r.EventType === 'RECOVERY'; }).length === 3);

    // 8. Pure helpers inside Apps Script.
    check('dates.todayIso', Dates.isIso(Dates.todayIso()), Dates.todayIso());
    check('text.normalize', Text.normalizeKey('تي - شيرتٌ') === Text.normalizeKey('تيشيرت'));
    check('guard.editorAccepted', (function () { try { Guard.assertEditor(); return true; } catch (e) { return false; } })());
  } catch (e) {
    check('UNEXPECTED', false, (e && (e.code || '')) + ' ' + (e && e.message) + ' ' + JSON.stringify(e && e.details));
  } finally {
    Db.useAliases({});
    cleanupTestSheets_(ss);
  }

  var failed = results.filter(function (r) { return !r.ok; });
  console.log('==== SELF-TEST: ' + (results.length - failed.length) + '/' + results.length + ' passed ====');
  if (failed.length) console.log('FAILED: ' + failed.map(function (f) { return f.name; }).join(', '));
  return { passed: results.length - failed.length, total: results.length, failed: failed };
}

function cleanupTestSheets_(ss) {
  ss.getSheets().forEach(function (sh) {
    if (sh.getName().indexOf('_TEST_') === 0) ss.deleteSheet(sh);
  });
  Db.resetCache();
}
