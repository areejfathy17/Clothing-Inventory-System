/**
 * Sessions: random 256-bit token given to the browser; only its SHA-256 is
 * stored. One active session per user. Idle timeout and absolute maximum
 * come from Settings. Hot state lives in CacheService; the sheet is the
 * durable record (LastActivityAt persisted at most every 2 minutes).
 */
var Sessions = (function () {
  'use strict';

  function hashToken_(token) {
    return Pbkdf2.toHex(Pbkdf2.sha256(Pbkdf2.utf8(token)));
  }
  function idleMs_() { return Settings.getNumber('SESSION_IDLE_MINUTES') * 60000; }
  function maxMs_() { return Settings.getNumber('SESSION_MAX_HOURS') * 3600000; }
  function ttl_() { return Math.ceil(maxMs_() / 1000) + 60; }
  function key_(th) { return 'sess:' + th; }

  function fromRow_(r) {
    return {
      userId: r.UserID,
      status: r.Status,
      createdAt: r.CreatedAt ? r.CreatedAt.getTime() : 0,
      lastActivity: r.LastActivityAt ? r.LastActivityAt.getTime() : 0,
      lastPersist: r.LastActivityAt ? r.LastActivityAt.getTime() : 0,
      expiresAt: r.ExpiresAt ? r.ExpiresAt.getTime() : 0
    };
  }

  function findRow_(th) {
    var rows = Db.readAll('Sessions');
    for (var i = rows.length - 1; i >= 0; i--) if (rows[i].TokenHash === th) return rows[i];
    return null;
  }

  /**
   * Create a session (lock must be held). Ends the user's other active session.
   * Fast path: the cache remembers where the user's active session row is
   * (verified by reading that one row); on a cache miss we scan the table.
   */
  function create(userId) {
    Lock.assertHeld();
    var ptr = Cache.get('usess:' + userId);
    var row = ptr ? Db.readRow('Sessions', ptr.row) : null;
    if (ptr && row && row.TokenHash === ptr.th && row.UserID === userId) {
      if (row.Status === 'ACTIVE') {
        Db.writeCells('Sessions', row._row, { Status: 'REPLACED' });
        var old = fromRow_(row); old.status = 'REPLACED';
        Cache.put(key_(row.TokenHash), old, ttl_());
      }
    } else {
      revokeUser(userId, 'REPLACED');
    }
    var now = new Date();
    var token = Rand.hex(32);
    var th = hashToken_(token);
    var expires = new Date(now.getTime() + maxMs_());
    var newRow = Db.append('Sessions', [{ TokenHash: th, UserID: userId, CreatedAt: now, LastActivityAt: now,
                                          ExpiresAt: expires, Status: 'ACTIVE' }]);
    var sessionState = { userId: userId, status: 'ACTIVE', createdAt: now.getTime(), lastActivity: now.getTime(),
                         lastPersist: now.getTime(), expiresAt: expires.getTime() };
    // Purge decision from the row index we just wrote (no extra count() call).
    var puts = {};
    puts[key_(th)] = sessionState;
    if (newRow > Config.AUTH.SESSION_PURGE_THRESHOLD + 1) purge_();
    else puts['usess:' + userId] = { th: th, row: newRow };
    Cache.putAll(puts, ttl_()); // session + pointer in one cache call
    return token;
  }

  /**
   * Validate a token and refresh its idle timer. Throws ERR-AUTH-SESSION or
   * ERR-AUTH-REPLACED. Returns { tokenHash, userId, expiresAt, idleMs }.
   */
  function validate(token) {
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) throw new AppError('ERR-AUTH-SESSION');
    var th = hashToken_(token);
    var now = Date.now();
    var s = Cache.get(key_(th));
    var fromSheet = false;
    if (!s) {
      var row = findRow_(th);
      if (!row) throw new AppError('ERR-AUTH-SESSION');
      s = fromRow_(row);
      fromSheet = true;
    }
    if (s.status === 'REPLACED') throw new AppError('ERR-AUTH-REPLACED');
    if (s.status !== 'ACTIVE') throw new AppError('ERR-AUTH-SESSION');
    var idle = idleMs_();
    if (now > s.expiresAt || now - s.lastActivity > idle) {
      s.status = 'EXPIRED';
      Cache.put(key_(th), s, ttl_());
      throw new AppError('ERR-AUTH-SESSION');
    }
    // Refresh the cached timer at most every 30 s (idle precision of 30 s is plenty
    // for a 30-minute timeout) to avoid a cache write on every single request.
    var dirty = fromSheet || now - s.lastActivity > 30000;
    s.lastActivity = now;
    if (now - s.lastPersist > Config.AUTH.SESSION_TOUCH_SECONDS * 1000) {
      if (persistActivity_(th, now)) s.lastPersist = now;
      dirty = true;
    }
    if (dirty) Cache.put(key_(th), s, ttl_());
    return { tokenHash: th, userId: s.userId, expiresAt: s.expiresAt, idleMs: idle };
  }

  /** Best effort: never blocks a request if the lock is busy (the cache still has the timer). */
  function persistActivity_(th, now) {
    try {
      return Lock.run(function () {
        var row = findRow_(th);
        if (row && row.Status === 'ACTIVE') Db.writeCells('Sessions', row._row, { LastActivityAt: new Date(now) });
        return true;
      }, { recover: false, timeoutMs: 2000 });
    } catch (e) {
      return false;
    }
  }

  /** Mark every active session of a user (lock must be held). */
  function revokeUser(userId, status, exceptTokenHash) {
    Lock.assertHeld();
    if (!exceptTokenHash) Cache.remove('usess:' + userId);
    Db.readAll('Sessions').forEach(function (r) {
      if (r.UserID === userId && r.Status === 'ACTIVE' && r.TokenHash !== exceptTokenHash) {
        Db.writeCells('Sessions', r._row, { Status: status || 'REVOKED' });
        var s = fromRow_(r);
        s.status = status || 'REVOKED';
        Cache.put(key_(r.TokenHash), s, ttl_());
      }
    });
  }

  function logout(tokenHash) {
    Lock.run(function () {
      var row = findRow_(tokenHash);
      if (row && row.Status === 'ACTIVE') Db.writeCells('Sessions', row._row, { Status: 'LOGGED_OUT' });
      if (row) {
        var s = fromRow_(row);
        s.status = 'LOGGED_OUT';
        Cache.put(key_(tokenHash), s, ttl_());
      }
    }, { recover: false });
  }

  /** Expired/ended sessions are technical data: drop them when the table grows. */
  function purge_() {
    var now = Date.now();
    var keep = Db.readAll('Sessions').filter(function (r) {
      return r.Status === 'ACTIVE' && r.ExpiresAt && r.ExpiresAt.getTime() > now;
    });
    Db.replaceAll('Sessions', keep);
    // Row positions changed: drop every pointer (they are re-validated anyway).
    keep.forEach(function (r) { Cache.remove('usess:' + r.UserID); });
  }

  return { create: create, validate: validate, revokeUser: revokeUser, logout: logout, hashToken: hashToken_ };
})();
