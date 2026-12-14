/**
 * Authentication: login (8 approved protections), logout, change password.
 * PBKDF2 (~0.9 s) always runs OUTSIDE the lock; only the short writes lock.
 */
var Auth = (function () {
  'use strict';

  var DUMMY_SALT = 'a3f1c2e4b5d60718293a4b5c6d7e8f90';

  function pepper_() {
    var h = Props.get('PEPPER');
    if (!h) throw new Error('PEPPER missing: run setupDatabase first');
    return Pbkdf2.fromHex(h);
  }

  function lockedError_(ms) {
    return new AppError('ERR-AUTH-LOCKED', { minutes: Math.max(1, Math.ceil(ms / 60000)) });
  }

  // ---------- system-wide throttle (protection 5): approximate counter per time window
  function windowId_() {
    return Math.floor(Date.now() / (Config.AUTH.GLOBAL_WINDOW_MINUTES * 60000));
  }
  function globalFails_() { return Cache.get('gfail:' + windowId_()) || 0; }
  function addGlobalFail_() {
    Cache.put('gfail:' + windowId_(), globalFails_() + 1, Config.AUTH.GLOBAL_WINDOW_MINUTES * 60 + 60);
  }

  /** Unknown usernames are logged as a periodic summary, not one row per attempt. */
  function logUnknownSummary_() {
    var k = 'ufailsum:' + windowId_();
    var n = (Cache.get(k) || 0) + 1;
    Cache.put(k, n, Config.AUTH.GLOBAL_WINDOW_MINUTES * 60 + 60);
    if ([1, 10, 50, 100, 500, 1000].indexOf(n) >= 0) {
      try {
        Lock.run(function () {
          Audit.log({ event: 'LOGIN_FAILED_UNKNOWN', entity: 'Auth', entityId: 'window-' + windowId_(),
                      details: n + ' محاولة دخول فاشلة بأسماء مستخدمين غير موجودة خلال الفترة الحالية',
                      actor: Audit.SYSTEM });
        }, { recover: false, timeoutMs: 5000 });
      } catch (e) { /* logging must never block login */ }
    }
  }

  function findByUsername_(username) {
    var rows = Db.readAll('Users');
    for (var i = 0; i < rows.length; i++) if (rows[i].Username === username) return rows[i];
    return null;
  }

  function actorOf_(u) { return { userId: u.UserID, name: u.FullName }; }

  // ------------------------------------------------------------ login

  function login(p) {
    var username = String((p && p.username) || '').trim().toLowerCase();
    var password = p && typeof p.password === 'string' ? p.password : '';
    if (password.length > 256) password = password.slice(0, 256);
    if (globalFails_() >= Config.AUTH.GLOBAL_FAIL_LIMIT) throw new AppError('ERR-AUTH-THROTTLED');

    var pepper = pepper_();
    var maxAttempts = Settings.getNumber('LOCKOUT_ATTEMPTS');
    var lockMs = Settings.getNumber('LOCKOUT_MINUTES') * 60000;
    var now = Date.now();
    var user = Config.AUTH.USERNAME_PATTERN.test(username) ? findByUsername_(username) : null;

    // ---- unknown username: same cost, same messages, same lockout behaviour (protections 1, 3, 4)
    if (!user) {
      Prof.track('PBKDF2', function () { Password.hash(password, Pbkdf2.fromHex(DUMMY_SALT), pepper); });
      var key = 'ufail:' + Text.normalizeKey(username).slice(0, 60);
      var st = Cache.get(key) || { count: 0, lockedUntil: 0 };
      if (st.lockedUntil > now) throw lockedError_(st.lockedUntil - now);
      st.count++;
      var lockNow = st.count >= maxAttempts;
      if (lockNow) { st.count = 0; st.lockedUntil = now + lockMs; }
      Cache.put(key, st, Math.ceil(lockMs / 1000) + 60);
      addGlobalFail_();
      logUnknownSummary_();
      if (lockNow) throw lockedError_(lockMs);
      throw new AppError('ERR-AUTH-INVALID');
    }

    // ---- known username: always compute the hash first (equal timing)
    var ok = Prof.track('PBKDF2', function () { return Password.verify(password, user.PasswordHash, user.Salt, pepper, user.HashVersion || 1); });
    var lockedUntil = user.LockedUntil ? user.LockedUntil.getTime() : 0;
    if (lockedUntil > now) {
      if (!ok) addGlobalFail_();
      throw lockedError_(lockedUntil - now); // protection 2: even a correct password is refused
    }

    if (!ok) {
      addGlobalFail_();
      var lockedNow = Lock.run(function () {
        var fresh = Db.findByKey('Users', user.UserID);
        var count = (fresh.FailedCount || 0) + 1;
        var lock = count >= maxAttempts;
        Db.writeCells('Users', fresh._row, lock
          ? { FailedCount: 0, LockedUntil: new Date(now + lockMs) }
          : { FailedCount: count });
        Audit.log({ event: 'LOGIN_FAILED', entity: 'User', entityId: user.UserID, actor: actorOf_(user),
                    details: 'محاولة رقم ' + count });
        if (lock) Audit.log({ event: 'ACCOUNT_LOCKED', entity: 'User', entityId: user.UserID, actor: actorOf_(user) });
        return lock;
      }, { recover: false });
      Users.invalidateCache(user.UserID);
      if (lockedNow) throw lockedError_(lockMs);
      throw new AppError('ERR-AUTH-INVALID');
    }

    // ---- correct password
    if (user.Status !== Config.STATUS.ACTIVE) throw new AppError('ERR-AUTH-DISABLED'); // protection 6
    if (user.MustChangePassword && user.TempExpiresAt && user.TempExpiresAt.getTime() < now) {
      throw new AppError('ERR-AUTH-TEMPEXP');
    }

    var rehash = (user.HashVersion || 1) !== Config.CURRENT_HASH_VERSION;
    var newSalt = rehash ? Rand.hex(16) : null;
    var newHash = rehash ? Password.hash(password, Pbkdf2.fromHex(newSalt), pepper) : null;
    var previousLogin = user.LastLoginAt;

    var done = Lock.run(function () {
      // Rows can move (smart delete of users without history), so confirm the row
      // index still points at this user with a cheap single-row read before writing.
      var fresh = Db.readRow('Users', user._row);
      if (!fresh || fresh.UserID !== user.UserID) fresh = Db.findByKey('Users', user.UserID);
      if (!fresh) throw new AppError('ERR-AUTH-INVALID');
      var upd = { FailedCount: 0, LockedUntil: '', LastLoginAt: new Date(now) };
      if (rehash) { upd.PasswordHash = newHash; upd.Salt = newSalt; upd.HashVersion = Config.CURRENT_HASH_VERSION; }
      Db.writeCells('Users', fresh._row, upd);
      var t = Sessions.create(user.UserID); // single session: older ones become REPLACED
      Audit.log({ event: 'LOGIN_SUCCESS', entity: 'User', entityId: user.UserID, actor: actorOf_(user) });
      Object.keys(upd).forEach(function (k) { fresh[k] = upd[k] === '' ? null : upd[k]; });
      return { token: t, row: fresh };
    }, { recover: false });

    Cache.removeAll(['perm:' + user.UserID, 'users:list']); // last-login column changed
    var u = Users.cacheRow(done.row); // fresh view straight into the cache: no re-read
    var token = done.token;
    return {
      token: token,
      user: u,
      lastLoginAt: previousLogin,           // protection 7: "آخر تسجيل دخول"
      permissions: Users.permissionsOf(u),
      session: sessionInfo_()
    };
  }

  function sessionInfo_() {
    return { idleMinutes: Settings.getNumber('SESSION_IDLE_MINUTES'), maxHours: Settings.getNumber('SESSION_MAX_HOURS') };
  }

  // ------------------------------------------------------------ session-bound actions

  function me(ctx) {
    return { user: ctx.user, permissions: ctx.perms, session: sessionInfo_() };
  }

  function logout(ctx) {
    Sessions.logout(ctx.session.tokenHash);
    return { loggedOut: true };
  }

  function changePassword(ctx, p) {
    var current = p && typeof p.current === 'string' ? p.current : '';
    var next = p && typeof p.next === 'string' ? p.next : '';
    var row = Db.findByKey('Users', ctx.user.userId);
    var pepper = pepper_();
    if (!Password.verify(current, row.PasswordHash, row.Salt, pepper, row.HashVersion || 1)) {
      throw new AppError('ERR-PWD-CURRENT');
    }
    var violation = Password.check(next, { minLength: Settings.getNumber('PASSWORD_MIN_LENGTH'), username: row.Username });
    if (violation) throw new AppError(violation.code, violation.params);
    if (next === current) throw new AppError('ERR-PWD-SAME');

    var salt = Rand.hex(16);
    var hash = Password.hash(next, Pbkdf2.fromHex(salt), pepper);
    Writes.run(ctx, 'USER_PASSWORD_CHANGE', function () {
      var fresh = Db.findByKey('Users', ctx.user.userId);
      Db.writeCells('Users', fresh._row, {
        PasswordHash: hash, Salt: salt, HashVersion: Config.CURRENT_HASH_VERSION,
        MustChangePassword: false, TempExpiresAt: '', Version: (fresh.Version || 0) + 1,
        UpdatedBy: ctx.user.userId, UpdatedAt: new Date()
      });
      Sessions.revokeUser(ctx.user.userId, 'REVOKED', ctx.session.tokenHash); // other devices are signed out
      Audit.log({ event: 'PASSWORD_CHANGED', entity: 'User', entityId: ctx.user.userId });
      return { changed: true };
    });
    Users.invalidateCache(ctx.user.userId);
    return { changed: true };
  }

  return { login: login, me: me, logout: logout, changePassword: changePassword, pepper: pepper_ };
})();
