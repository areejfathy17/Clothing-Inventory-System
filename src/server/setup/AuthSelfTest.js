/**
 * runAuthSelfTest — end-to-end checks of login, lockout, sessions,
 * password policy, user management, permissions and the API gateway.
 * Runs against temporary "_TEST_" copies of the security tables and a
 * separate cache namespace; production data is never touched.
 */
function runAuthSelfTest() {
  Guard.assertEditor();
  var results = [];
  function check(name, cond, note) {
    results.push({ name: name, ok: !!cond });
    console.log((cond ? 'PASS ' : 'FAIL ') + name + (note ? ' — ' + note : ''));
  }
  function code(res) { return res && !res.ok && res.error ? res.error.code : (res && res.ok ? 'OK' : String(res)); }
  function call(action, payload, token, idem) {
    return api({ action: action, payload: payload || {}, token: token, idem: idem || Utilities.getUuid() });
  }
  function expectCode(name, res, want) { check(name, code(res) === want, 'got ' + code(res)); }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var TABLES = { Users: '_TEST_Users', Permissions: '_TEST_Permissions', Sessions: '_TEST_Sessions',
                 AuditLog: '_TEST_AuditLog', OpJournal: '_TEST_OpJournal', Counters: '_TEST_Counters' };
  var secretsSeen = [];

  try {
    cleanupTestSheets_(ss);
    Db.useAliases(TABLES);
    Cache.setPrefix('T' + Utilities.getUuid().slice(0, 8) + ':');
    Object.keys(TABLES).forEach(function (t) { Db.createTable(t); });

    // Simulated admin context for direct service calls.
    var adminCtx = { user: { userId: 'USR-T-ADMIN', role: 'ADMIN', fullName: 'مدير تجريبي' },
                     req: { idem: Utilities.getUuid() } };
    Audit.setActor({ userId: 'USR-T-ADMIN', name: 'مدير تجريبي' });

    // 1. Create user (temp password generated, hashed, shown once)
    var created = Users.create(adminCtx, { username: '  Test.User ', fullName: '  مستخدم   تجريبي ', preset: 'DATA_ENTRY' });
    var temp = created.tempPassword;
    secretsSeen.push(temp);
    check('create.tempFormat', /^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/.test(temp), temp ? 'ok' : 'missing');
    var row = Db.readAll('Users')[0];
    check('create.normalized', row.Username === 'test.user' && row.FullName === 'مستخدم تجريبي');
    check('create.hashOnly', row.PasswordHash.length === 64 && row.PasswordHash.indexOf(temp) < 0 && row.Salt.length === 32);
    check('create.mustChange', row.MustChangePassword === true && row.TempExpiresAt instanceof Date);
    check('create.permissions', Db.readAll('Permissions').length === Object.keys(Perms.preset('DATA_ENTRY')).length);
    var dup = Users.create(adminCtx, { username: 'test.user', fullName: 'x', preset: 'VIEWER' });
    check('create.idempotentDuplicate', dup.duplicate === true && !dup.tempPassword && dup.userId === created.userId);
    var taken = null, bad = null, reserved = null;
    try { Users.create({ user: adminCtx.user, req: { idem: Utilities.getUuid() } }, { username: 'TEST.USER', fullName: 'x' }); } catch (e) { taken = e.code; }
    try { Users.create({ user: adminCtx.user, req: { idem: Utilities.getUuid() } }, { username: 'نورة', fullName: 'x' }); } catch (e) { bad = e.code; }
    try { Users.create({ user: adminCtx.user, req: { idem: Utilities.getUuid() } }, { username: 'admin', fullName: 'x' }); } catch (e) { reserved = e.code; }
    check('create.usernameTaken', taken === 'ERR-USR-TAKEN', taken);
    check('create.usernameFormat', bad === 'ERR-USR-FORMAT', bad);
    check('create.adminReserved', reserved === 'ERR-USR-TAKEN', reserved);

    // 2. First login with temp password -> restricted session
    var t0 = Date.now();
    var r = call('auth.login', { username: ' TEST.user ', password: temp });
    check('login.temp', r.ok && r.data.user.mustChangePassword === true, code(r) + ' in ' + (Date.now() - t0) + ' ms');
    var tok1 = r.ok ? r.data.token : null;
    check('login.noDatesInResponse', JSON.stringify(r).indexOf('"lastLoginAt":null') >= 0 || typeof r.data.lastLoginAt !== 'object');
    expectCode('mustChange.blocksOtherActions', call('users.list', {}, tok1), 'ERR-AUTH-MUSTCHANGE');
    check('mustChange.meAllowed', call('auth.me', {}, tok1).ok);

    // 3. Password policy on change
    expectCode('change.wrongCurrent', call('auth.changePassword', { current: 'nope-nope-nope', next: 'blue-tea-window-7' }, tok1), 'ERR-PWD-CURRENT');
    expectCode('change.short', call('auth.changePassword', { current: temp, next: 'short1' }, tok1), 'ERR-PWD-SHORT');
    expectCode('change.common', call('auth.changePassword', { current: temp, next: 'Password2026!' }, tok1), 'ERR-PWD-COMMON');
    expectCode('change.context', call('auth.changePassword', { current: temp, next: 'test.user-strong-99' }, tok1), 'ERR-PWD-CONTEXT');
    var newPw = 'نخلة-زرقاء-تمشي-7';
    secretsSeen.push(newPw);
    expectCode('change.ok', call('auth.changePassword', { current: temp, next: newPw }, tok1), 'OK');
    expectCode('afterChange.notAdmin', call('users.list', {}, tok1), 'ERR-AUTH-FORBIDDEN');

    // 4. Lockout after 5 failures; correct password refused while locked
    for (var i = 1; i <= 4; i++) expectCode('wrong#' + i, call('auth.login', { username: 'test.user', password: 'wrong-pass-' + i }), 'ERR-AUTH-INVALID');
    expectCode('wrong#5.locks', call('auth.login', { username: 'test.user', password: 'wrong-pass-5' }), 'ERR-AUTH-LOCKED');
    expectCode('locked.correctRefused', call('auth.login', { username: 'test.user', password: newPw }), 'ERR-AUTH-LOCKED');
    Users.unlock({ user: adminCtx.user, req: { idem: Utilities.getUuid() } }, { userId: created.userId });

    // 5. Single session: a new login replaces the old one
    var r2 = call('auth.login', { username: 'test.user', password: newPw });
    check('login.afterUnlock', r2.ok && r2.data.lastLoginAt, code(r2));
    var tok2 = r2.ok ? r2.data.token : null;
    expectCode('session.oldReplaced', call('auth.ping', {}, tok1), 'ERR-AUTH-REPLACED');
    expectCode('session.newWorks', call('auth.ping', {}, tok2), 'OK');

    // 6. Unknown usernames behave the same (incl. lockout)
    for (var j = 1; j <= 4; j++) expectCode('unknown#' + j, call('auth.login', { username: 'ghost.user', password: 'x-x-x-x-x-x' }), 'ERR-AUTH-INVALID');
    expectCode('unknown#5.locks', call('auth.login', { username: 'ghost.user', password: 'x-x-x-x-x-x' }), 'ERR-AUTH-LOCKED');

    // 7. Disable -> sessions revoked; "disabled" only shown with the correct password
    var ver = Db.readAll('Users')[0].Version;
    Users.disable({ user: adminCtx.user, req: { idem: Utilities.getUuid() } }, { userId: created.userId, version: ver });
    expectCode('disable.sessionRevoked', call('auth.ping', {}, tok2), 'ERR-AUTH-SESSION');
    expectCode('disable.correctPassword', call('auth.login', { username: 'test.user', password: newPw }), 'ERR-AUTH-DISABLED');
    expectCode('disable.wrongPassword', call('auth.login', { username: 'test.user', password: 'wrong-pass-x' }), 'ERR-AUTH-INVALID');
    var stale = null;
    try { Users.enable({ user: adminCtx.user, req: { idem: Utilities.getUuid() } }, { userId: created.userId, version: ver }); } catch (e) { stale = e.code; }
    check('optimisticLock.staleVersion', stale === 'ERR-SYS-CONFLICT', stale);
    Users.enable({ user: adminCtx.user, req: { idem: Utilities.getUuid() } }, { userId: created.userId });
    var r3 = call('auth.login', { username: 'test.user', password: newPw });
    check('enable.loginWorks', r3.ok, code(r3));

    // 8. Permissions: normalization + immediate effect
    var setRes = Users.setPermissions({ user: adminCtx.user, req: { idem: Utilities.getUuid() } },
                                      { userId: created.userId, permissions: { 'out.add': 'YES', 'bogus': 'YES' } });
    check('perms.normalized', setRes.permissions['out.view'] === 'YES' && !setRes.permissions.bogus && !setRes.permissions['in.add']);
    var me = call('auth.me', {}, r3.ok ? r3.data.token : null);
    check('perms.immediate', me.ok && me.data.permissions['out.add'] === 'YES' && !me.data.permissions['in.add']);

    // 9. Admin reset -> new temp, sessions ended
    var reset = Users.resetPassword({ user: adminCtx.user, req: { idem: Utilities.getUuid() } }, { userId: created.userId });
    secretsSeen.push(reset.tempPassword);
    expectCode('reset.sessionEnded', call('auth.ping', {}, r3.ok ? r3.data.token : null), 'ERR-AUTH-SESSION');
    var r4 = call('auth.login', { username: 'test.user', password: reset.tempPassword });
    check('reset.tempLogin', r4.ok && r4.data.user.mustChangePassword === true, code(r4));
    var selfErr = null;
    try { Users.disable({ user: { userId: created.userId, role: 'ADMIN' }, req: { idem: Utilities.getUuid() } }, { userId: created.userId }); } catch (e) { selfErr = e.code; }
    check('guard.noSelfDisable', selfErr === 'ERR-USR-SELF', selfErr);

    // 9b. Smart delete of users + login still correct after rows move
    var tmpA = Users.create({ user: adminCtx.user, req: { idem: Utilities.getUuid() } }, { username: 'tmp.first', fullName: 'مؤقت أول' });
    var tmpB = Users.create({ user: adminCtx.user, req: { idem: Utilities.getUuid() } }, { username: 'tmp.second', fullName: 'مؤقت ثان' });
    secretsSeen.push(tmpA.tempPassword, tmpB.tempPassword);
    var loginB1 = call('auth.login', { username: 'tmp.second', password: tmpB.tempPassword });
    check('delete.prepLogin', loginB1.ok, code(loginB1));
    var dA = Users.deleteUser({ user: adminCtx.user, req: { idem: Utilities.getUuid() } }, { userId: tmpA.userId });
    check('delete.neverUsedIsPermanent', dA.mode === 'DELETED' && !Db.readAll('Users').some(function (u) { return u.UserID === tmpA.userId; }) &&
      !Db.readAll('Permissions').some(function (x) { return x.UserID === tmpA.userId; }));
    var loginB2 = call('auth.login', { username: 'tmp.second', password: tmpB.tempPassword }); // its row moved up by one
    var rowB = Db.readAll('Users').filter(function (u) { return u.UserID === tmpB.userId; })[0];
    check('delete.loginAfterRowsMoved', loginB2.ok && rowB && rowB.LastLoginAt instanceof Date && rowB.Username === 'tmp.second', code(loginB2));
    check('delete.neighbourUntouched', Db.readAll('Users').filter(function (u) { return u.UserID === created.userId; })[0].Username === 'test.user');
    var dB = Users.deleteUser({ user: adminCtx.user, req: { idem: Utilities.getUuid() } }, { userId: tmpB.userId });
    check('delete.withHistoryDisables', dB.mode === 'DISABLED' &&
      Db.readAll('Users').filter(function (u) { return u.UserID === tmpB.userId; })[0].Status === 'DISABLED');
    var selfDel = null;
    try { Users.deleteUser({ user: { userId: created.userId, role: 'ADMIN' }, req: { idem: Utilities.getUuid() } }, { userId: created.userId }); } catch (e) { selfDel = e.code; }
    check('delete.notSelf', selfDel === 'ERR-USR-SELF', selfDel);

    // 10. Gateway hygiene
    expectCode('api.unknownAction', call('users.dropTable', {}, null), 'ERR-API-BAD');
    expectCode('api.noToken', call('auth.me', {}, null), 'ERR-AUTH-SESSION');
    expectCode('api.badToken', call('auth.me', {}, 'abc'), 'ERR-AUTH-SESSION');
    expectCode('api.writeNeedsIdem', api({ action: 'auth.changePassword', token: r4.ok ? r4.data.token : null, payload: {} }), 'ERR-API-BAD');
    var sysErr = call('auth.me', {}, 'f'.repeat(64));
    check('api.noInternalDetails', !sysErr.ok && !sysErr.error.details);

    // 11. Audit trail present and free of secrets
    var audit = Db.readAll('AuditLog');
    var events = {};
    audit.forEach(function (a) { events[a.EventType] = true; });
    ['USER_CREATED', 'LOGIN_SUCCESS', 'LOGIN_FAILED', 'ACCOUNT_LOCKED', 'PASSWORD_CHANGED', 'USER_DISABLED',
     'USER_ENABLED', 'PERMISSIONS_CHANGED', 'USER_PASSWORD_RESET', 'USER_UNLOCKED', 'LOGIN_FAILED_UNKNOWN']
      .forEach(function (e) { check('audit.' + e, !!events[e]); });
    var dump = JSON.stringify(ss.getSheetByName('_TEST_AuditLog').getDataRange().getValues()) +
               JSON.stringify(ss.getSheetByName('_TEST_OpJournal').getDataRange().getValues()) +
               JSON.stringify(ss.getSheetByName('_TEST_Users').getDataRange().getValues());
    check('noSecretsStored', secretsSeen.every(function (s) { return dump.indexOf(s) < 0; }));
    check('tokensHashedOnly', Db.readAll('Sessions').every(function (s) { return /^[0-9a-f]{64}$/.test(s.TokenHash); }) &&
          dump.indexOf(String(tok2)) < 0);
  } catch (e) {
    check('UNEXPECTED', false, (e && (e.code || '')) + ' ' + (e && e.message) + ' ' + (e && e.stack));
  } finally {
    Audit.setActor(null);
    Cache.setPrefix('');
    Db.useAliases({});
    cleanupTestSheets_(ss);
  }

  var failed = results.filter(function (x) { return !x.ok; });
  console.log('==== AUTH SELF-TEST: ' + (results.length - failed.length) + '/' + results.length + ' passed ====');
  if (failed.length) console.log('FAILED: ' + failed.map(function (f) { return f.name; }).join(', '));
  return { passed: results.length - failed.length, total: results.length };
}
