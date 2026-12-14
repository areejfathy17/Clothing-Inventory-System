/**
 * The single public gateway. google.script.run can call any top-level
 * function, so this is the ONLY intended entry point for the browser:
 * every other server function ends with "_" or lives inside a module, and
 * editor-only functions are protected by Guard.assertEditor().
 *
 * Request:  { action, token?, payload?, idem? }
 * Response: { ok: true, data } | { ok: false, error: { code, message } }
 */
var ROUTES_ = null;

function routes_() {
  if (ROUTES_) return ROUTES_;
  ROUTES_ = {
    // ---- public
    'auth.login':          { public: true, handler: function (p) { return Auth.login(p); } },
    // ---- any signed-in user (also while a password change is pending)
    'auth.me':             { mustChangeOk: true, handler: function (p, ctx) { return Auth.me(ctx); } },
    'auth.ping':           { mustChangeOk: true, handler: function () { return { alive: true }; } },
    'auth.logout':         { mustChangeOk: true, handler: function (p, ctx) { return Auth.logout(ctx); } },
    'auth.changePassword': { mustChangeOk: true, write: true, handler: function (p, ctx) { return Auth.changePassword(ctx, p); } },
    // ---- admin only
    'users.meta':           { admin: true, handler: function () { return Users.meta(); } },
    'users.list':           { admin: true, handler: function () { return Users.list(); } },
    'users.page':           { admin: true, handler: function () { return Users.page(); } },
    'users.create':         { admin: true, write: true, handler: function (p, ctx) { return Users.create(ctx, p); } },
    'users.update':         { admin: true, write: true, handler: function (p, ctx) { return Users.update(ctx, p); } },
    'users.disable':        { admin: true, write: true, handler: function (p, ctx) { return Users.disable(ctx, p); } },
    'users.enable':         { admin: true, write: true, handler: function (p, ctx) { return Users.enable(ctx, p); } },
    'users.resetPassword':  { admin: true, write: true, handler: function (p, ctx) { return Users.resetPassword(ctx, p); } },
    'users.delete':         { admin: true, write: true, handler: function (p, ctx) { return Users.deleteUser(ctx, p); } },
    'users.unlock':         { admin: true, write: true, handler: function (p, ctx) { return Users.unlock(ctx, p); } },
    'users.getPermissions': { admin: true, handler: function (p, ctx) { return Users.getPermissions(ctx, p); } },
    'users.setPermissions': { admin: true, write: true, handler: function (p, ctx) { return Users.setPermissions(ctx, p); } },
    // ---- catalog (Stage 3)
    'catalog.ref':        { handler: function () { return Catalog.ref(); } },
    'items.page':         { perm: 'items.view', handler: function () { return { items: Catalog.itemsList(), ref: Catalog.ref() }; } },
    'stock.page':         { perm: 'stock.view', handler: function (p) { return { rows: Catalog.stockList(p.from), ref: Catalog.ref(), from: p.from || '' }; } },
    'items.create':       { perm: 'items.manage', write: true, handler: function (p, ctx) { return Catalog.createItem(ctx, p); } },
    'items.update':       { perm: 'items.manage', write: true, handler: function (p, ctx) { return Catalog.updateItem(ctx, p); } },
    'items.setSizes':     { perm: 'items.manage', write: true, handler: function (p, ctx) { return Catalog.setItemSizes(ctx, p); } },
    // whoever records IN may switch on a size of the item's group that arrives for the first time (add only)
    'items.addSizes':     { perm: 'in.add', write: true, handler: function (p, ctx) { return Catalog.addItemSizes(ctx, p); } },
    'items.delete':       { perm: 'items.manage', write: true, handler: function (p, ctx) { return Catalog.deleteItem(ctx, p); } },
    'items.archive':      { perm: 'items.manage', write: true, handler: function (p, ctx) { return Catalog.archiveItem(ctx, p); } },
    'items.reactivate':   { perm: 'items.manage', write: true, handler: function (p, ctx) { return Catalog.reactivateItem(ctx, p); } },
    'sizes.createGroup':  { perm: 'items.manage', write: true, handler: function (p, ctx) { return Catalog.createGroup(ctx, p); } },
    'sizes.updateGroup':  { perm: 'items.manage', write: true, handler: function (p, ctx) { return Catalog.updateGroup(ctx, p); } },
    'sizes.create':       { perm: 'items.manage', write: true, handler: function (p, ctx) { return Catalog.createSize(ctx, p); } },
    'sizes.update':       { perm: 'items.manage', write: true, handler: function (p, ctx) { return Catalog.updateSize(ctx, p); } },
    'sizes.reorder':      { perm: 'items.manage', write: true, handler: function (p, ctx) { return Catalog.reorderSizes(ctx, p); } },
    'sizes.delete':       { perm: 'items.manage', write: true, handler: function (p, ctx) { return Catalog.deleteSize(ctx, p); } },
    'sizes.deleteGroup':  { perm: 'items.manage', write: true, handler: function (p, ctx) { return Catalog.deleteGroup(ctx, p); } },
    'lists.save':         { admin: true, write: true, handler: function (p, ctx) { return Catalog.saveListValue(ctx, p); } },
    'lists.delete':       { admin: true, write: true, handler: function (p, ctx) { return Catalog.deleteListValue(ctx, p); } },
    // ---- transactions (Stage 4: IN)
    'in.form':            { perm: 'in.add', handler: function (p, ctx) { return Txn.formData(ctx, 'IN'); } },
    'in.page':            { perm: 'in.view', handler: function (p) { return Txn.page('IN', p); } },
    'in.get':             { perm: 'in.view', handler: function (p) { return Txn.get('IN', String(p.txnNo || '')); } },
    'in.create':          { perm: 'in.add', write: true, handler: function (p, ctx) { return Txn.createIn(ctx, p); } },
    'in.cancel':          { perm: 'in.cancel', write: true, handler: function (p, ctx) { return Txn.cancel(ctx, p, 'IN'); } },
    // in.view or out.view, checked inside (each side sees only its own lines)
    'items.history':      { handler: function (p, ctx) { return Txn.itemHistory(ctx, p); } },
    // ---- Stage 7: «فحص سلامة الأرصدة» (read-only, Admin)
    'system.integrity':   { admin: true, handler: function () { return Txn.integrity(); } },
    // ---- Stage 5: OUT
    'out.form':           { perm: 'out.add', handler: function (p, ctx) { return Txn.formData(ctx, 'OUT'); } },
    'out.page':           { perm: 'out.view', handler: function (p) { return Txn.page('OUT', p); } },
    'out.get':            { perm: 'out.view', handler: function (p) { return Txn.get('OUT', String(p.txnNo || '')); } },
    'out.create':         { perm: 'out.add', write: true, handler: function (p, ctx) { return Txn.createOut(ctx, p); } },
    'out.cancel':         { perm: 'out.cancel', write: true, handler: function (p, ctx) { return Txn.cancel(ctx, p, 'OUT'); } }
  };
  return ROUTES_;
}

function api(req) {
  var action = req && req.action;
  var started = Date.now();
  Prof.start();
  try {
    var routes = routes_();
    if (!req || typeof req !== 'object' || typeof action !== 'string' ||
        !Object.prototype.hasOwnProperty.call(routes, action)) {
      throw new AppError('ERR-API-BAD');
    }
    if (JSON.stringify(req).length > 300000) throw new AppError('ERR-API-BAD');
    var route = routes[action];
    var ctx = { req: req };

    if (!route.public) {
      var session = Sessions.validate(req.token);
      var user = Users.getCached(session.userId);
      if (!user || user.status !== Config.STATUS.ACTIVE) throw new AppError('ERR-AUTH-SESSION');
      if (user.mustChangePassword && !route.mustChangeOk) throw new AppError('ERR-AUTH-MUSTCHANGE');
      ctx.session = session;
      ctx.user = user;
      ctx.perms = Users.permissionsOf(user);
      Audit.setActor({ userId: user.userId, name: user.fullName });
      if (route.admin && user.role !== Config.ROLES.ADMIN) throw new AppError('ERR-AUTH-FORBIDDEN');
      if (route.perm && !Perms.can(user, ctx.perms, route.perm)) throw new AppError('ERR-AUTH-FORBIDDEN');
    }
    if (route.write && !(typeof req.idem === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(req.idem))) {
      throw new AppError('ERR-API-BAD');
    }

    var data = route.handler(req.payload || {}, ctx);
    // JSON round-trip: Dates -> ISO strings (google.script.run cannot return Date objects).
    var ms = Date.now() - started;
    if (ms > 2500) console.warn('slow api[' + action + '] ' + ms + ' ms :: ' + Prof.format(Prof.report(), 8));
    return JSON.parse(JSON.stringify({ ok: true, data: data === undefined ? null : data, ms: ms }));
  } catch (e) {
    if (!Errors.isAppError(e) || /^ERR-SYS-/.test(e.code)) {
      console.error('api[' + action + '] ' + ((e && e.stack) || e) +
                    (e && e.details ? ' details=' + JSON.stringify(e.details) : ''));
    }
    return { ok: false, error: Errors.toClient(e), ms: Date.now() - started };
  } finally {
    Audit.setActor(null);
  }
}

/**
 * Idempotent, journaled write. Inside the lock: a request whose key was
 * already committed returns the stored result instead of running again.
 * Secret fields (e.g. tempPassword) are never stored in the journal.
 */
var Writes = (function () {
  'use strict';
  function strip_(result, secret) {
    var stored = {};
    Object.keys(result).forEach(function (k) { if (secret.indexOf(k) < 0) stored[k] = result[k]; });
    return stored;
  }

  function run(ctx, opType, fn, opts) {
    var key = ctx && ctx.req ? ctx.req.idem : null;
    var secret = (opts && opts.secret) || [];
    // User/admin operations are safe to stop half-way (see Journal SAFE_ handler), so
    // they skip the journal and the recovery scan; duplicates are still refused via the cache.
    if (Config.PERF.lightUserOps && /^(USER|ADMIN|ITEM|SIZE|LIST)_/.test(opType)) {
      return Lock.run(function () {
        var prior = key ? Cache.get('idem:' + key) : null;
        if (prior) { prior.duplicate = true; return prior; }
        var result = fn() || {};
        if (key) Cache.put('idem:' + key, strip_(result, secret), 21600);
        return result;
      }, { recover: false });
    }
    return Lock.run(function () {
      var prior = Journal.findCommitted(key);
      if (prior) { prior.duplicate = true; return prior; }
      var op = Journal.begin(opType, key, { by: ctx && ctx.user ? ctx.user.userId : 'SYSTEM' });
      var result = fn(op) || {}; // fn may Journal.note(op, …) what its recovery needs
      var stored = {};
      Object.keys(result).forEach(function (k) { if (secret.indexOf(k) < 0) stored[k] = result[k]; });
      Journal.commit(op, stored);
      return result;
    });
  }
  return { run: run };
})();
