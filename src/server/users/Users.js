/**
 * User management (ADMIN only through the gateway) + cached user lookups.
 * Never returns password hashes, salts or temporary passwords except the
 * freshly generated temporary password, exactly once.
 */
var Users = (function () {
  'use strict';

  var CACHE_SECONDS = 300;

  // ------------------------------------------------------------ views & cache

  /** Safe projection of a Users row (no secrets). */
  function view_(r) {
    var now = Date.now();
    var locked = !!(r.LockedUntil && r.LockedUntil.getTime() > now);
    var state;
    if (r.Status !== Config.STATUS.ACTIVE) state = 'DISABLED';
    else if (r.MustChangePassword && r.TempExpiresAt && r.TempExpiresAt.getTime() < now) state = 'TEMP_EXPIRED';
    else if (r.MustChangePassword) state = 'PENDING_FIRST_LOGIN';
    else state = 'ACTIVE';
    return {
      userId: r.UserID, username: r.Username, fullName: r.FullName, jobTitle: r.JobTitle || '',
      role: r.Role, status: r.Status, state: state, locked: locked,
      lockedUntil: locked ? r.LockedUntil : null, mustChangePassword: !!r.MustChangePassword,
      lastLoginAt: r.LastLoginAt || null, version: r.Version || 1
    };
  }

  function getCached(userId) {
    var u = Cache.get('user:' + userId);
    if (u) return u;
    var row = Db.findByKey('Users', userId);
    if (!row) return null;
    u = JSON.parse(JSON.stringify(view_(row)));
    Cache.put('user:' + userId, u, CACHE_SECONDS);
    return u;
  }

  /** Row with updates applied (for returning the fresh view without re-reading). */
  function applied_(row, upd) {
    var o = {}, k;
    for (k in row) o[k] = row[k];
    for (k in upd) o[k] = upd[k] === '' ? null : upd[k];
    return o;
  }

  /** Put a freshly written row in the cache (saves a re-read on the next request). */
  function cacheRow(row) {
    var u = JSON.parse(JSON.stringify(view_(row)));
    Cache.put('user:' + row.UserID, u, CACHE_SECONDS);
    return u;
  }

  function invalidateCache(userId) {
    Cache.removeAll(['user:' + userId, 'perm:' + userId, 'users:list']);
  }

  /** Effective permission map. Admin gets every permission at its widest level. */
  function permissionsOf(user) {
    if (!user) return {};
    if (user.role === Config.ROLES.ADMIN) {
      var all = { admin: 'YES' };
      Config.PERMISSIONS.forEach(function (d) { all[d.key] = d.levels[d.levels.length - 1]; });
      return all;
    }
    var cached = Cache.get('perm:' + user.userId);
    if (cached) return cached;
    var map = {};
    Db.readAll('Permissions').forEach(function (r) { if (r.UserID === user.userId) map[r.PermissionKey] = r.Level; });
    map = Perms.normalize(map);
    Cache.put('perm:' + user.userId, map, CACHE_SECONDS);
    return map;
  }

  // ------------------------------------------------------------ helpers

  function rowOrThrow_(userId) {
    var row = Db.findByKey('Users', String(userId || ''));
    if (!row) throw new AppError('ERR-USR-NOTFOUND');
    return row;
  }

  function checkVersion_(row, version) {
    if (version !== undefined && version !== null && Number(version) !== Number(row.Version || 1)) {
      throw new AppError('ERR-SYS-CONFLICT');
    }
  }

  function notSelf_(ctx, userId) {
    if (ctx.user.userId === userId) throw new AppError('ERR-USR-SELF');
  }

  function notAdmin_(row) {
    if (row.Role === Config.ROLES.ADMIN) throw new AppError('ERR-USR-ADMIN');
  }

  function activeCount_(rows) {
    return rows.filter(function (r) { return r.Status === Config.STATUS.ACTIVE; }).length;
  }

  function newTempCredentials_() {
    var temp = Password.generateTemp(Rand.bytes(64));
    var salt = Rand.hex(16);
    var hash = Prof.track('PBKDF2', function () { return Password.hash(temp, Pbkdf2.fromHex(salt), Auth.pepper()); });
    return { temp: temp, salt: salt, hash: hash };
  }

  function tempExpiry_() {
    return new Date(Date.now() + Settings.getNumber('TEMP_PASSWORD_HOURS') * 3600000);
  }

  function cleanName_(value, field, max, required) {
    var s = Text.cleanDisplay(value);
    if (required && !s) throw new AppError('ERR-VAL-REQUIRED', { field: field });
    if (s.length > max) throw new AppError('ERR-VAL-LENGTH', { field: field, max: max });
    return s;
  }

  // ------------------------------------------------------------ admin actions

  /** Users list (safe views only, no secrets) cached until any user changes. */
  function list() {
    var cached = Cache.get('users:list');
    if (cached) return cached;
    var views = JSON.parse(JSON.stringify(Db.readAll('Users').map(view_)));
    Cache.put('users:list', views, 600);
    return views;
  }

  function meta() {
    return {
      permissions: Config.PERMISSIONS,
      presets: Object.keys(Config.PRESETS).map(function (k) {
        return { key: k, label: Config.PRESETS[k].label, perms: Perms.preset(k) };
      }),
      maxActiveUsers: Settings.getNumber('MAX_ACTIVE_USERS')
    };
  }

  /** Users screen in ONE round trip. */
  function page() {
    return { users: list(), meta: meta() };
  }

  function create(ctx, p) {
    var username = String((p && p.username) || '').trim().toLowerCase();
    if (!Config.AUTH.USERNAME_PATTERN.test(username)) throw new AppError('ERR-USR-FORMAT');
    var fullName = cleanName_(p.fullName, 'الاسم الكامل', 100, true);
    var jobTitle = cleanName_(p.jobTitle || '', 'المسمى الوظيفي', 100, false);
    var perms = p.preset ? (Perms.preset(p.preset) || {}) : Perms.normalize(p.permissions);
    var cred = newTempCredentials_(); // ~0.9 s, outside the lock

    var result = Writes.run(ctx, 'USER_CREATE', function () {
      var all = Db.readAll('Users');
      var taken = username === Config.ADMIN_USERNAME ||
        all.some(function (u) { return u.Username === username; }); // reserved forever, incl. disabled users
      if (taken) throw new AppError('ERR-USR-TAKEN');
      var max = Settings.getNumber('MAX_ACTIVE_USERS');
      if (activeCount_(all) >= max) throw new AppError('ERR-USR-LIMIT', { max: max });
      var userId = Counters.nextCode('USR');
      var now = new Date();
      var newRow = {
        UserID: userId, Username: username, FullName: fullName, JobTitle: jobTitle,
        Role: Config.ROLES.USER, Status: Config.STATUS.ACTIVE,
        PasswordHash: cred.hash, Salt: cred.salt, HashVersion: Config.CURRENT_HASH_VERSION,
        MustChangePassword: true, TempExpiresAt: tempExpiry_(), FailedCount: 0,
        Version: 1, CreatedBy: ctx.user.userId, CreatedAt: now
      };
      Db.append('Users', [newRow]);
      if (Object.keys(perms).length) Db.append('Permissions', Perms.toRows(userId, perms, ctx.user.userId, now));
      Audit.log({ event: 'USER_CREATED', entity: 'User', entityId: userId,
                  after: { username: username, fullName: fullName, jobTitle: jobTitle, permissions: perms } });
      Cache.remove('users:list');
      return { userId: userId, username: username, tempPassword: cred.temp, user: view_(newRow) };
    }, { secret: ['tempPassword'] });
    return result;
  }

  function update(ctx, p) {
    var fullName = cleanName_(p.fullName, 'الاسم الكامل', 100, true);
    var jobTitle = cleanName_(p.jobTitle || '', 'المسمى الوظيفي', 100, false);
    var res = Writes.run(ctx, 'USER_UPDATE', function () {
      var row = rowOrThrow_(p.userId);
      checkVersion_(row, p.version);
      var before = { fullName: row.FullName, jobTitle: row.JobTitle };
      var upd = { FullName: fullName, JobTitle: jobTitle, Version: (row.Version || 1) + 1,
                  UpdatedBy: ctx.user.userId, UpdatedAt: new Date() };
      Db.writeCells('Users', row._row, upd);
      Audit.log({ event: 'USER_UPDATED', entity: 'User', entityId: row.UserID, before: before,
                  after: { fullName: fullName, jobTitle: jobTitle } });
      return { userId: row.UserID, user: view_(applied_(row, upd)) };
    });
    invalidateCache(p.userId);
    return res;
  }

  function setStatus_(ctx, p, status) {
    var res = Writes.run(ctx, status === Config.STATUS.ACTIVE ? 'USER_ENABLE' : 'USER_DISABLE', function () {
      var row = rowOrThrow_(p.userId);
      notSelf_(ctx, row.UserID);
      notAdmin_(row);
      checkVersion_(row, p.version);
      if (row.Status === status) return { userId: row.UserID, user: view_(row) };
      if (status === Config.STATUS.ACTIVE) {
        var max = Settings.getNumber('MAX_ACTIVE_USERS');
        if (activeCount_(Db.readAll('Users')) >= max) throw new AppError('ERR-USR-LIMIT', { max: max });
      }
      var supd = { Status: status, Version: (row.Version || 1) + 1, UpdatedBy: ctx.user.userId, UpdatedAt: new Date() };
      Db.writeCells('Users', row._row, supd);
      if (status !== Config.STATUS.ACTIVE) Sessions.revokeUser(row.UserID, 'REVOKED'); // signed out immediately
      Audit.log({ event: status === Config.STATUS.ACTIVE ? 'USER_ENABLED' : 'USER_DISABLED', entity: 'User',
                  entityId: row.UserID, before: { status: row.Status }, after: { status: status } });
      return { userId: row.UserID, user: view_(applied_(row, supd)) };
    });
    invalidateCache(p.userId);
    return res;
  }

  function disable(ctx, p) { return setStatus_(ctx, p, Config.STATUS.DISABLED); }

  /**
   * "Smart delete" (client asked for deleting users):
   *  - never logged in and never acted in the system -> permanently deleted
   *  - otherwise -> disabled (name stays visible in history)
   * Returns { userId, mode: 'DELETED' | 'DISABLED', user? }.
   */
  function deleteUser(ctx, p) {
    var res = Writes.run(ctx, 'USER_DELETE', function () {
      var row = rowOrThrow_(p.userId);
      notSelf_(ctx, row.UserID);
      notAdmin_(row);
      checkVersion_(row, p.version);
      var acted = !!row.LastLoginAt || Db.readColumns('AuditLog', ['UserID']).some(function (a) { return a.UserID === row.UserID; });
      if (acted) {
        var now = new Date();
        var upd = { Status: Config.STATUS.DISABLED, Version: (row.Version || 1) + 1, UpdatedBy: ctx.user.userId, UpdatedAt: now };
        if (row.Status !== Config.STATUS.DISABLED) {
          Db.writeCells('Users', row._row, upd);
          Sessions.revokeUser(row.UserID, 'REVOKED');
        }
        Audit.log({ event: 'USER_DISABLED', entity: 'User', entityId: row.UserID, before: { status: row.Status },
                    after: { status: Config.STATUS.DISABLED }, details: 'طُلب الحذف؛ تم التعطيل لأن للمستخدم سجلًا في النظام' });
        return { userId: row.UserID, mode: 'DISABLED', user: view_(applied_(row, upd)) };
      }
      var perms = Db.readAll('Permissions');
      var rest = perms.filter(function (x) { return x.UserID !== row.UserID; }).map(function (x) { delete x._row; return x; });
      Db.deleteRows('Users', [row._row]);
      if (rest.length !== perms.length) Db.replaceAll('Permissions', rest);
      Audit.log({ event: 'USER_DELETED', entity: 'User', entityId: row.UserID,
                  before: { username: row.Username, fullName: row.FullName } });
      return { userId: row.UserID, mode: 'DELETED' };
    });
    invalidateCache(p.userId);
    return res;
  }
  function enable(ctx, p) { return setStatus_(ctx, p, Config.STATUS.ACTIVE); }

  function resetPassword(ctx, p) {
    var pre = rowOrThrow_(p.userId);
    notSelf_(ctx, pre.UserID);
    notAdmin_(pre); // the admin's own reset is done from the editor (resetAdminPassword)
    var cred = newTempCredentials_();
    var res = Writes.run(ctx, 'USER_RESET_PASSWORD', function () {
      var row = rowOrThrow_(p.userId);
      var rupd = {
        PasswordHash: cred.hash, Salt: cred.salt, HashVersion: Config.CURRENT_HASH_VERSION,
        MustChangePassword: true, TempExpiresAt: tempExpiry_(), FailedCount: 0, LockedUntil: '',
        Version: (row.Version || 1) + 1, UpdatedBy: ctx.user.userId, UpdatedAt: new Date()
      };
      Db.writeCells('Users', row._row, rupd);
      Sessions.revokeUser(row.UserID, 'REVOKED');
      Audit.log({ event: 'USER_PASSWORD_RESET', entity: 'User', entityId: row.UserID });
      return { userId: row.UserID, tempPassword: cred.temp, user: view_(applied_(row, rupd)) };
    }, { secret: ['tempPassword'] });
    invalidateCache(p.userId);
    return res;
  }

  function unlock(ctx, p) {
    var res = Writes.run(ctx, 'USER_UNLOCK', function () {
      var row = rowOrThrow_(p.userId);
      var uupd = { FailedCount: 0, LockedUntil: '' };
      Db.writeCells('Users', row._row, uupd);
      Audit.log({ event: 'USER_UNLOCKED', entity: 'User', entityId: row.UserID });
      return { userId: row.UserID, user: view_(applied_(row, uupd)) };
    });
    invalidateCache(p.userId);
    return res;
  }

  function getPermissions(ctx, p) {
    var row = rowOrThrow_(p.userId);
    var u = view_(row);
    return { userId: row.UserID, role: row.Role, version: row.Version || 1, permissions: permissionsOf(u) };
  }

  function setPermissions(ctx, p) {
    var perms = p.preset ? (Perms.preset(p.preset) || {}) : Perms.normalize(p.permissions);
    var res = Writes.run(ctx, 'USER_SET_PERMISSIONS', function () {
      var row = rowOrThrow_(p.userId);
      notAdmin_(row);
      checkVersion_(row, p.version);
      var all = Db.readAll('Permissions');
      var before = {};
      var others = all.filter(function (r) {
        if (r.UserID === row.UserID) { before[r.PermissionKey] = r.Level; return false; }
        return true;
      }).map(function (r) { delete r._row; return r; });
      Db.replaceAll('Permissions', others.concat(Perms.toRows(row.UserID, perms, ctx.user.userId, new Date())));
      var pupd = { Version: (row.Version || 1) + 1, UpdatedBy: ctx.user.userId, UpdatedAt: new Date() };
      Db.writeCells('Users', row._row, pupd);
      Audit.log({ event: 'PERMISSIONS_CHANGED', entity: 'User', entityId: row.UserID, before: before, after: perms });
      return { userId: row.UserID, permissions: perms, user: view_(applied_(row, pupd)) };
    });
    invalidateCache(p.userId);
    return res;
  }

  return {
    getCached: getCached, invalidateCache: invalidateCache, cacheRow: cacheRow, permissionsOf: permissionsOf,
    list: list, meta: meta, page: page, create: create, update: update, disable: disable, enable: enable, deleteUser: deleteUser,
    resetPassword: resetPassword, unlock: unlock, getPermissions: getPermissions, setPermissions: setPermissions,
    newTempCredentials: newTempCredentials_, tempExpiry: tempExpiry_
  };
})();
