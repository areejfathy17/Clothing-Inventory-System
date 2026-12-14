/**
 * Db + Retry wiring: the real Db.js runs against a fake sheet whose service
 * fails transiently, as Google Sheets sometimes does.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Config = require('../src/server/core/Config.js');
const { AppError } = require('../src/server/core/Errors.js');
const Text = require('../src/server/core/Text.js');

const SHEETS_ERR = 'حدث خطأ أثناء وصول خدمة جداول البيانات إلى مستند رقم تعريفه X.';

function loadDb(sheet) {
  const ctx = vm.createContext({
    Config, AppError, Text, console: { warn: () => {}, log: () => {} },
    Utilities: { sleep: () => {} },
    Prof: { track: (n, f) => f() },
    Cache: { get: () => null, put: () => {} },
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: () => sheet }) }
  });
  for (const f of ['Retry.js', 'Db.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/server/core', f), 'utf8'), ctx);
  return ctx.Db;
}

/** Fake "Units" sheet: header + rows; `failNext.<op>` = how many calls of that op fail first. */
function fakeSheet(rows, failNext) {
  const header = Config.SCHEMA.Units.columns.map((c) => c.name);
  const data = [header].concat(rows);
  const writes = [];
  const maybeFail = (op) => { if (failNext[op] > 0) { failNext[op]--; throw new Error(SHEETS_ERR); } };
  return {
    writes,
    getLastColumn: () => header.length,
    getLastRow: () => { maybeFail('getLastRow'); return data.length; },
    getMaxRows: () => 101,
    getDataRange: () => ({ getValues: () => { maybeFail('readAll'); return data.map((r) => r.slice()); } }),
    getRange: (r, c, nr, nc) => ({
      getValues: () => { maybeFail('getValues'); return data.slice(r - 1, r - 1 + nr).map((x) => x.slice(c - 1, c - 1 + nc)); },
      setValues: (v) => { maybeFail('setValues'); writes.push({ r, c, v }); }
    })
  };
}

test('Db.readAll retries a transient Sheets error and returns the rows', () => {
  const fail = { readAll: 2 };
  const Db = loadDb(fakeSheet([['UNT-01', 'قطعة', 1, 'ACTIVE']], fail));
  const rows = Db.readAll('Units');
  assert.equal(fail.readAll, 0);           // both failures consumed
  assert.equal(rows.length, 1);
  assert.equal(rows[0].Name, 'قطعة');
});

test('Db.append retries the write and writes the row exactly once, at the same place', () => {
  const sh = fakeSheet([['UNT-01', 'قطعة', 1, 'ACTIVE']], { getLastRow: 1, setValues: 2 });
  const Db = loadDb(sh);
  const start = Db.append('Units', [{ UnitID: 'UNT-02', Name: 'درزن', SortOrder: 2, Status: 'ACTIVE' }]);
  assert.equal(start, 3);
  assert.equal(sh.writes.length, 1);
  assert.equal(sh.writes[0].r, 3);
});

test('Db read gives up after 2 retries (Google really down): the error reaches the caller', () => {
  const Db = loadDb(fakeSheet([], { readAll: 3 }));
  assert.throws(() => Db.readAll('Units'), /خدمة جداول البيانات/);
});

test('Db.writeSpan writes contiguous columns of the changed span in ONE call, unchanged rows as read', () => {
  const sh = fakeSheet([['UNT-01', 'قطعة', 1, 'ACTIVE'], ['UNT-02', 'زوج', 2, 'ACTIVE'], ['UNT-03', 'درزن', 3, 'ACTIVE']], { setValues: 1 });
  const Db = loadDb(sh);
  const all = Db.readAll('Units');
  all[0].Name = 'قطعة مفردة'; all[2].SortOrder = 9;
  Db.writeSpan('Units', all, [all[0], all[2]], ['Name', 'SortOrder']);
  assert.equal(sh.writes.length, 1);                       // one write (after one transient retry)
  assert.equal(sh.writes[0].r, 2);
  assert.equal(sh.writes[0].c, 2);
  assert.equal(JSON.stringify(sh.writes[0].v), JSON.stringify([['قطعة مفردة', 1], ['زوج', 2], ['درزن', 9]])); // vm realm: compare as JSON
  assert.throws(() => Db.writeSpan('Units', all, [all[0]], ['UnitID', 'SortOrder']), /contiguous/);
  assert.throws(() => Db.writeSpan('Units', [all[0]], [all[0], all[2]], ['Name']), /was not read/);
});

// ---------------------------------------------------------------- Lock release (2026-12-03)

const LOCK_ERR = 'عذرًا، حدث خطأ في الخادم. يُرجى الانتظار قليلاً والمحاولة مرة أخرى.';

function loadInfra(lock) {
  const warns = [];
  const ctx = vm.createContext({
    Config, AppError, Text, console: { warn: (m) => warns.push(m), log: () => {}, error: () => {} },
    Utilities: { sleep: () => {} },
    LockService: { getScriptLock: () => lock },
    SpreadsheetApp: { flush: () => {} }
  });
  for (const f of ['Retry.js', 'Infra.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/server/core', f), 'utf8'), ctx);
  return { Lock: vm.runInContext('Lock', ctx), warns };
}
function fakeLock(releaseFailures, message) {
  const l = { released: 0, releaseCalls: 0, tryLock: () => true,
    releaseLock: () => { l.releaseCalls++; if (releaseFailures-- > 0) throw new Error(message || LOCK_ERR); l.released++; } };
  return l;
}

test('Lock.run: a transient release error is retried and the saved result is returned', () => {
  const lock = fakeLock(1);
  const { Lock, warns } = loadInfra(lock);
  assert.equal(Lock.run(() => 'saved', { recover: false }), 'saved');
  assert.equal(lock.released, 1);
  assert.deepEqual(warns.map((m) => m.slice(0, 18)), ['retry 1/2 [unlock]']); // retried once, not given up
  assert.equal(Lock.isHeld(), false);
});

test('Lock.run: a release that keeps failing never turns a saved operation into an error', () => {
  const lock = fakeLock(99);
  const { Lock, warns } = loadInfra(lock);
  assert.equal(Lock.run(() => 'saved', { recover: false }), 'saved');
  assert.equal(lock.releaseCalls, 3);                       // first try + 2 retries
  assert.ok(warns.some((m) => m.includes('release failed')));
  assert.equal(Lock.isHeld(), false);
});

test('Lock.run: the operation\'s own error still wins over a failed release', () => {
  const lock = fakeLock(99, 'boom');
  const { Lock } = loadInfra(lock);
  assert.throws(() => Lock.run(() => { throw new Error('ERR in work'); }, { recover: false }), /ERR in work/);
});

// ---------------------------------------------------------------- Db.findRows (Level 1 performance)

/** Fake sheet with the sheet's own search (TextFinder) on a column range. */
function findSheet(rows) {
  const header = Config.SCHEMA.Units.columns.map((c) => c.name);
  const data = [header].concat(rows);
  const reads = [];
  return {
    reads,
    getLastColumn: () => header.length,
    getLastRow: () => data.length,
    getMaxRows: () => data.length + 10,
    getDataRange: () => ({ getValues: () => { reads.push('all'); return data.map((r) => r.slice()); } }),
    getRange: (r, c, nr, nc) => ({
      getValues: () => { reads.push(r + ':' + nr); return data.slice(r - 1, r - 1 + nr).map((x) => x.slice(c - 1, c - 1 + nc)); },
      createTextFinder: (text) => {
        const f = { entire: false, matchEntireCell: (v) => { f.entire = v; return f; }, matchCase: () => f,
          findAll: () => {
            const out = [];
            for (let i = r; i < r + nr; i++) {
              const v = String(data[i - 1][c - 1]);
              if (f.entire ? v === text : v.includes(text)) out.push({ getRow: () => i });
            }
            return out;
          } };
        return f;
      }
    })
  };
}

test('Db.findRows: exact matches only, read in ONE block when close together (no full-table read)', () => {
  const rows = [];
  for (let i = 1; i <= 300; i++) rows.push(['UNT-' + i, 'اسم ' + i, i, 'ACTIVE']);
  rows[150][1] = 'بحث'; rows[151][1] = 'بحث'; rows[152][1] = 'بحث x';
  const sh = findSheet(rows);
  const Db = loadDb(sh);
  const found = Db.findRows('Units', 'Name', 'بحث');
  assert.deepEqual(found.map((x) => x.UnitID), ['UNT-151', 'UNT-152']);
  assert.deepEqual(found.map((x) => x._row), [152, 153]);
  assert.ok(!sh.reads.includes('all'));
  assert.deepEqual(sh.reads.filter((x) => x !== '1:1'), ['152:2']); // one 2-row block (1:1 = the one-time header check)
  assert.deepEqual(Db.findRows('Units', 'UnitID', 'UNT-1').map((x) => x.UnitID), ['UNT-1']); // not UNT-10..UNT-199
  assert.equal(Db.findRows('Units', 'Name', 'لا يوجد').length, 0);
  assert.equal(Db.findRows('Units', 'Name', '').length, 0);
});

test('Db.findRows: hits far apart are read one row at a time, not the whole span', () => {
  const rows = [];
  for (let i = 1; i <= 400; i++) rows.push(['UNT-' + i, i === 3 || i === 390 ? 'بعيد' : 'x', i, 'ACTIVE']);
  const sh = findSheet(rows);
  const Db = loadDb(sh);
  sh.reads.length = 0;
  assert.deepEqual(Db.findRows('Units', 'Name', 'بعيد').map((x) => x.UnitID), ['UNT-3', 'UNT-390']);
  assert.deepEqual(sh.reads.filter((x) => x !== '1:1'), ['4:1', '391:1']);
});
