/**
 * Core infrastructure: Guard, Props, Settings, Lock, Counters, Audit, Journal.
 * Kept in one file because they are small and tightly related.
 */

// ============================================================ Prof (per-execution profiler)

var Prof = (function () {
  'use strict';
  var data = {}, t0 = 0, on = false;
  /** Start collecting for the current request (called by api()). */
  function start() { data = {}; t0 = Date.now(); on = true; }
  /** Time fn() under `label`; near-zero overhead. */
  function track(label, fn) {
    if (!on) return fn();
    var s = Date.now();
    try { return fn(); } finally {
      var e = data[label] || (data[label] = { n: 0, ms: 0 });
      e.n++; e.ms += Date.now() - s;
    }
  }
  /** Sorted breakdown: [{label, n, ms}] plus total and untracked time. */
  function report() {
    var total = Date.now() - t0;
    var list = Object.keys(data).map(function (k) { return { label: k, n: data[k].n, ms: data[k].ms }; })
      .sort(function (a, b) { return b.ms - a.ms; });
    var tracked = list.reduce(function (s, x) { return s + x.ms; }, 0);
    return { total: total, items: list, other: Math.max(0, total - tracked) };
  }
  function format(r, top) {
    return r.items.slice(0, top || 10).map(function (x) { return x.label + ' ' + x.ms + 'ms×' + x.n; }).join(' | ') +
           ' | other ' + r.other + 'ms';
  }
  return { start: start, track: track, report: report, format: format };
})();

// ============================================================ Guard

var Guard = (function () {
  'use strict';
  /**
   * Editor-only functions (setup, admin recovery, data reset) must refuse
   * calls made through the web app (google.script.run can reach any top-level
   * function). Validated in Stage 0, test S0-11.
   */
  function assertEditor() {
    var active = '';
    try { active = Session.getActiveUser().getEmail(); } catch (e) { active = ''; }
    var effective = Session.getEffectiveUser().getEmail();
    if (!active || active !== effective) throw new AppError('ERR-SYS-EDITOR');
  }
  return { assertEditor: assertEditor };
})();

// ============================================================ Rand (cryptographic randomness)

var Rand = (function () {
  'use strict';
  var counter = 0;
  /**
   * n random bytes (0..255). Utilities.getUuid() is backed by Java's
   * SecureRandom; several UUIDs are hashed with SHA-256 to whiten the
   * fixed version/variant bits.
   */
  function bytes(n) {
    var out = [];
    while (out.length < n) {
      var seed = Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid() + (counter++);
      var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed, Utilities.Charset.UTF_8);
      for (var i = 0; i < d.length && out.length < n; i++) out.push(d[i] & 0xff);
    }
    return out;
  }
  function hex(n) {
    return bytes(n).map(function (b) { return (b + 0x100).toString(16).slice(1); }).join('');
  }
  return { bytes: bytes, hex: hex };
})();

// ============================================================ Cache (namespaced)

var Cache = (function () {
  'use strict';
  var prefix = '';
  function c_() { return CacheService.getScriptCache(); }
  function get(k) {
    return Prof.track('Cache.get', function () { var v = c_().get(prefix + k); return v ? JSON.parse(v) : null; });
  }
  function put(k, v, seconds) {
    Prof.track('Cache.put', function () { c_().put(prefix + k, JSON.stringify(v), Math.min(seconds || 600, 21600)); });
  }
  function remove(k) { Prof.track('Cache.remove', function () { c_().remove(prefix + k); }); }
  /** Several removes in ONE cache call (each call costs ~60 ms). */
  function removeAll(keys) {
    Prof.track('Cache.removeAll', function () { c_().removeAll(keys.map(function (k) { return prefix + k; })); });
  }
  /** Several puts in ONE cache call. */
  function putAll(map, seconds) {
    var out = {};
    Object.keys(map).forEach(function (k) { out[prefix + k] = JSON.stringify(map[k]); });
    Prof.track('Cache.putAll', function () { c_().putAll(out, Math.min(seconds || 600, 21600)); });
  }
  /** Self-tests use a separate namespace so they never touch real cache entries. */
  function setPrefix(p) { prefix = p || ''; }
  function getPrefix() { return prefix; }
  /**
   * Values above CacheService's 100 KB limit are split into chunks written
   * and read in ONE call each. getBig returns null if any chunk is missing.
   */
  var CHUNK = 90000;
  function putBig(k, v, seconds) {
    var s = JSON.stringify(v), parts = Math.max(1, Math.ceil(s.length / CHUNK)), map = {};
    for (var i = 0; i < parts; i++) map[prefix + k + ':' + i] = s.slice(i * CHUNK, (i + 1) * CHUNK);
    map[prefix + k + ':n'] = String(parts);
    Prof.track('Cache.putBig', function () { c_().putAll(map, Math.min(seconds || 600, 21600)); });
  }
  function getBig(k) {
    return Prof.track('Cache.getBig', function () {
      var n = Number(c_().get(prefix + k + ':n') || 0);
      if (!n) return null;
      var keys = [];
      for (var i = 0; i < n; i++) keys.push(prefix + k + ':' + i);
      var got = c_().getAll(keys), s = '';
      for (var j = 0; j < n; j++) { if (got[keys[j]] === undefined || got[keys[j]] === null) return null; s += got[keys[j]]; }
      try { return JSON.parse(s); } catch (e) { return null; }
    });
  }
  function removeBig(k) { remove(k + ':n'); } // without the count key the chunks are ignored

  return { get: get, put: put, remove: remove, removeAll: removeAll, putAll: putAll,
           putBig: putBig, getBig: getBig, removeBig: removeBig, setPrefix: setPrefix, getPrefix: getPrefix };
})();

// ============================================================ Script Properties

var Props = (function () {
  'use strict';
  function store_() { return PropertiesService.getScriptProperties(); }
  function get(k) { return store_().getProperty(k); }
  function set(k, v) { store_().setProperty(k, String(v)); }
  function del(k) { store_().deleteProperty(k); }
  function keys() { return store_().getKeys(); }

  /** Secret mixed into password hashes; lives outside the spreadsheet. Created once. */
  function ensurePepper() {
    if (get('PEPPER')) return false;
    var seed = Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid() + Date.now();
    var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed, Utilities.Charset.UTF_8);
    set('PEPPER', bytes.map(function (b) { return ((b & 0xff) + 0x100).toString(16).slice(1); }).join(''));
    return true;
  }

  function isProductionMode() { return get('PRODUCTION_MODE') === 'true'; }
  function schemaVersion() { return Number(get('SCHEMA_VERSION') || 0); }

  return { get: get, set: set, del: del, keys: keys, ensurePepper: ensurePepper,
           isProductionMode: isProductionMode, schemaVersion: schemaVersion };
})();

// ============================================================ Settings

var Settings = (function () {
  'use strict';
  var CACHE_KEY = 'settings:v1';
  var memo = null;

  function load_() {
    if (memo) return memo;
    var cache = CacheService.getScriptCache();
    var cached = cache.get(CACHE_KEY);
    if (cached) { memo = JSON.parse(cached); return memo; }
    memo = {};
    Config.SETTINGS_DEFAULTS.forEach(function (d) { memo[d[0]] = d[1]; });
    if (Db.exists('Settings')) {
      Db.readAll('Settings').forEach(function (r) { memo[r.Key] = r.Value; });
    }
    cache.put(CACHE_KEY, JSON.stringify(memo), 600);
    return memo;
  }

  function get(key) {
    var v = load_()[key];
    if (v === undefined) throw new Error('Settings: unknown key ' + key);
    return v;
  }

  var warned = {};

  /** Number setting; a wrong value in the sheet falls back to the default (Config.settingNumber). */
  function getNumber(key) {
    var r = Config.settingNumber(key, get(key));
    if (!isFinite(r.value)) throw new Error('Settings: not a number ' + key);
    if (!r.valid && !warned[key]) {
      warned[key] = true;
      console.warn('Settings: invalid value for ' + key + ' («' + get(key) + '») -> default ' + r.value);
    }
    return r.value;
  }

  /** Settings whose sheet value is ignored (shown by the integrity check). -> [{ key, label, written, used }] */
  function invalid() {
    var all = load_();
    return Config.SETTINGS_DEFAULTS.filter(function (d) { return !Config.settingNumber(d[0], all[d[0]]).valid; })
      .map(function (d) { return { key: d[0], label: d[2], written: String(all[d[0]] === undefined ? '' : all[d[0]]), used: Number(d[1]) }; });
  }

  function invalidate() {
    memo = null;
    CacheService.getScriptCache().remove(CACHE_KEY);
  }

  /** Forget the in-execution copy only (used by runScreenBench to mimic a fresh request). */
  function resetMemo() { memo = null; }

  return { get: get, getNumber: getNumber, invalid: invalid, invalidate: invalidate, resetMemo: resetMemo };
})();

// ============================================================ Lock

var Lock = (function () {
  'use strict';
  var held = false;

  /**
   * Run `fn` while holding the script lock. Recovery of unfinished operations
   * runs first. Pending writes are flushed BEFORE the lock is released.
   * Re-entrant within one execution.
   */
  function run(fn, opts) {
    opts = opts || {};
    if (held) return fn();
    var lock = LockService.getScriptLock();
    // LockService itself sometimes fails transiently («حدث خطأ في الخادم»): retried like the sheet calls.
    // A failed tryLock holds nothing, so trying again is safe.
    var got = Prof.track('Lock.acquire', function () {
      return Retry.run(function () { return lock.tryLock(opts.timeoutMs || Config.LOCK_TIMEOUT_MS); }, { label: 'lock' });
    });
    if (!got) throw new AppError('ERR-SYS-BUSY');
    held = true;
    try {
      if (opts.recover !== false) Prof.track('Journal.recover', function () { Journal.recoverPending(); });
      var result = fn();
      Prof.track('Sheets.flush', function () { Retry.run(function () { SpreadsheetApp.flush(); }, { label: 'flush' }); });
      return result;
    } finally {
      held = false;
      release_(lock);
    }
  }

  /**
   * Releasing can fail transiently too («حدث خطأ في الخادم», seen 2026-12-03). By then
   * the work is committed and flushed, so the error must never turn a saved operation
   * into a reported failure: retry, then log. Apps Script frees the lock when the
   * execution ends anyway.
   */
  function release_(lock) {
    try { Retry.run(function () { lock.releaseLock(); }, { label: 'unlock' }); }
    catch (e) { console.warn('Lock: release failed (freed when the execution ends): ' + ((e && e.message) || e)); }
  }

  function assertHeld() {
    if (!held) throw new Error('Lock: this operation must run inside Lock.run');
  }

  return { run: run, assertHeld: assertHeld, isHeld: function () { return held; } };
})();

// ============================================================ Counters

var Counters = (function () {
  'use strict';
  /** Next value of a named sequence. Must run inside the lock (no duplicates). */
  function next(key) {
    Lock.assertHeld();
    var rows = Db.readAll('Counters');
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].Key === key) {
        var n = (rows[i].LastNo || 0) + 1;
        Db.writeCells('Counters', rows[i]._row, { LastNo: n, UpdatedAt: new Date() });
        return n;
      }
    }
    Db.append('Counters', [{ Key: key, LastNo: 1, UpdatedAt: new Date() }]);
    return 1;
  }

  /** e.g. nextCode('ITM') -> "ITM-0001" */
  function nextCode(prefix) {
    var width = Config.ID_FORMATS[prefix];
    if (!width) throw new Error('Counters: unknown prefix ' + prefix);
    return Ids.code(prefix, next(prefix), width);
  }

  /** Reserve `n` consecutive codes in ONE read + ONE write, e.g. nextCodes('SKU', 10). */
  function nextCodes(prefix, n) {
    Lock.assertHeld();
    var width = Config.ID_FORMATS[prefix];
    if (!width) throw new Error('Counters: unknown prefix ' + prefix);
    if (!(n > 0)) return [];
    var rows = Db.readAll('Counters'), start = 0, found = null;
    for (var i = 0; i < rows.length; i++) if (rows[i].Key === prefix) { found = rows[i]; break; }
    start = found ? (found.LastNo || 0) : 0;
    if (found) Db.writeCells('Counters', found._row, { LastNo: start + n, UpdatedAt: new Date() });
    else Db.append('Counters', [{ Key: prefix, LastNo: n, UpdatedAt: new Date() }]);
    var out = [];
    for (var k = 1; k <= n; k++) out.push(Ids.code(prefix, start + k, width));
    return out;
  }

  /** e.g. nextTxnNo('IN', 2026) -> "IN-2026-000001" */
  function nextTxnNo(type, year) {
    return Ids.txnNo(type, year, next(Ids.txnCounterKey(type, year)));
  }

  return { next: next, nextCode: nextCode, nextCodes: nextCodes, nextTxnNo: nextTxnNo };
})();

// ============================================================ Audit

var Audit = (function () {
  'use strict';
  var SYSTEM = { userId: 'SYSTEM', name: 'النظام' };
  var actor = null;

  /** Set the current user for this execution (done by the API gateway). */
  function setActor(a) { actor = a; }
  function getActor() { return actor || SYSTEM; }

  /** Keep JSON within one cell; never store secrets (callers must not pass them). */
  function fit_(v) {
    if (v === undefined || v === null || v === '') return '';
    var s = typeof v === 'string' ? v : JSON.stringify(v);
    if (s.length <= Config.AUDIT_JSON_MAX) return s;
    return JSON.stringify({ _truncated: true, length: s.length, preview: s.slice(0, 2000) });
  }

  /**
   * log({event, entity, entityId, before, after, reason, details, actor})
   * The actor's display name is stored as a snapshot (decision 7c).
   */
  function log(e) {
    var a = e.actor || getActor();
    Db.append('AuditLog', [{
      Timestamp: new Date(),
      UserID: a.userId,
      UserName: a.name,
      EventType: e.event,
      Entity: e.entity || '',
      EntityID: e.entityId || '',
      Before: fit_(e.before),
      After: fit_(e.after),
      Reason: e.reason || '',
      Details: e.details ? String(e.details).slice(0, 2000) : ''
    }]);
  }

  return { log: log, setActor: setActor, getActor: getActor, SYSTEM: SYSTEM };
})();

// ============================================================ Operation Journal

var Journal = (function () {
  'use strict';
  var handlers = {};
  var SAFE_ = { recover: function () { return 'RECOVERED'; } };
  // After a crash, the unfinished op is always among the most recent rows:
  // recovery runs at the very next lock acquisition, before any new op.
  var RECENT = 10;
  var IDEMPOTENCY_WINDOW = 300;

  /** handler: { recover(payload) -> 'ROLLED_BACK' | 'RECOVERED' } */
  function register(opType, handler) { handlers[opType] = handler; }

  function begin(opType, idempotencyKey, payload) {
    Lock.assertHeld();
    var opId = Utilities.getUuid();
    var row = Db.append('OpJournal', [{
      OpID: opId, IdempotencyKey: idempotencyKey || '', OpType: opType, Payload: payload || {},
      Status: 'PENDING', StartedAt: new Date()
    }]);
    return { opId: opId, row: row, key: idempotencyKey || '' };
  }

  /** Replace the payload of a running op (what recovery needs once it is known, e.g. the txn number). */
  function note(op, payload) {
    Lock.assertHeld();
    Db.writeCells('OpJournal', op.row, { Payload: payload || {} });
  }

  function commit(op, result) {
    Db.writeCells('OpJournal', op.row, { Status: 'COMMITTED', CompletedAt: new Date(), Result: result || {} });
    if (op.key && Config.PERF.idemCache) Cache.put('idem:' + op.key, result || {}, 21600);
  }

  /**
   * Result of an already-committed operation with this key, or null.
   * Duplicates arrive within seconds (double click, network retry), so the
   * cache answers almost always; a short tail read of the journal covers a
   * cache miss.
   */
  function findCommitted(idempotencyKey) {
    if (!idempotencyKey) return null;
    if (Config.PERF.idemCache) {
      var cached = Cache.get('idem:' + idempotencyKey);
      if (cached) return cached;
    }
    var rows = Db.readLast('OpJournal', Config.PERF.idemCache ? 30 : IDEMPOTENCY_WINDOW);
    for (var i = rows.length - 1; i >= 0; i--) {
      if (rows[i].IdempotencyKey === idempotencyKey && rows[i].Status === 'COMMITTED') return rows[i].Result || {};
    }
    return null;
  }

  /** Called by Lock.run before every write operation. Idempotent. */
  function recoverPending() {
    if (!Db.exists('OpJournal')) return { processed: 0 };
    var pending = Db.readLast('OpJournal', RECENT).filter(function (r) { return r.Status === 'PENDING'; });
    var report = { processed: 0, rolledBack: 0, recovered: 0, needsReview: 0 };
    pending.forEach(function (r) {
      var status, details = '';
      // User/admin operations are made of independent, safe-to-keep writes
      // (a partially created user simply has no permissions = deny by default).
      var h = handlers[r.OpType] ||
        (/^TXN_/.test(r.OpType) && typeof Txn !== 'undefined' ? Txn.recovery : null) || // resolved lazily (load order)
        (/^(USER|ADMIN|ITEM|SIZE|LIST)_/.test(r.OpType) ? SAFE_ : null);
      try {
        status = h ? h.recover(r.Payload || {}) : 'NEEDS_REVIEW';
        if (!h) details = 'no recovery handler for ' + r.OpType;
      } catch (e) {
        status = 'NEEDS_REVIEW';
        details = String((e && e.message) || e);
      }
      Db.writeCells('OpJournal', r._row, { Status: status, CompletedAt: new Date() });
      Audit.log({ event: 'RECOVERY', entity: 'OpJournal', entityId: r.OpID,
                  after: { opType: r.OpType, status: status }, details: details, actor: Audit.SYSTEM });
      report.processed++;
      if (status === 'ROLLED_BACK') report.rolledBack++;
      else if (status === 'RECOVERED') report.recovered++;
      else report.needsReview++;
    });
    return report;
  }

  return { register: register, begin: begin, note: note, commit: commit, findCommitted: findCommitted,
           recoverPending: recoverPending };
})();
