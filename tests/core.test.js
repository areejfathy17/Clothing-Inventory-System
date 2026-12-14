'use strict';
/**
 * Unit tests for pure core modules: Text, Dates, Ids, Config, Messages, Errors.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Text = require('../src/server/core/Text.js');
const Dates = require('../src/server/core/Dates.js');
const Ids = require('../src/server/core/Ids.js');
const Config = require('../src/server/core/Config.js');
const Messages = require('../src/server/core/Messages.js');
const { AppError, Errors } = require('../src/server/core/Errors.js');

// ---------------------------------------------------------------- Text.normalizeKey

test('normalizeKey: spelling variants of the same name collapse to one key', () => {
  const same = [
    ['بجامة نوم', 'بجامه نوم', '  بجامة   نوم ', 'بـجـامة نوم', 'بِجامةُ نوم'],
    ['أحذية', 'احذية', 'إحذية', 'آحذية'],
    ['صيفى', 'صيفي'],
    ['تي شيرت', 'تيشيرت', 'تي-شيرت', 'تي_شيرت', 'تي.شيرت'],
    ['T-Shirt', 't shirt', 'TSHIRT'],
    ['مقاس ١٢', 'مقاس 12', 'مقاس ۱۲'],
    ['جوارب (شتوية)', 'جوارب شتوية', 'جوارب، شتوية'],
    ['XXL', 'xxl', 'X X L']
  ];
  for (const group of same) {
    const k = Text.normalizeKey(group[0]);
    for (const v of group) assert.equal(Text.normalizeKey(v), k, `${v} vs ${group[0]}`);
  }
});

test('normalizeKey: genuinely different names stay different', () => {
  const pairs = [['بجامة', 'بجامة نوم'], ['صدرية', 'كلوت'], ['XL', 'XXL'], ['2XL', 'XXL'], ['شال', 'شالات']];
  for (const [a, b] of pairs) assert.notEqual(Text.normalizeKey(a), Text.normalizeKey(b), `${a} vs ${b}`);
});

test('normalizeKey: empty and invisible characters', () => {
  assert.equal(Text.normalizeKey(null), '');
  assert.equal(Text.normalizeKey(undefined), '');
  assert.equal(Text.normalizeKey('‏حجاب‎'), Text.normalizeKey('حجاب'));
});

// ---------------------------------------------------------------- Text.sanitizeCell

test('sanitizeCell: blocks formula injection, leaves normal text untouched', () => {
  for (const v of ['=HYPERLINK("x")', '+966', '-5', '@SUM(A1)', '\t=1', '\r=1']) {
    assert.equal(Text.sanitizeCell(v), "'" + v, JSON.stringify(v));
  }
  for (const v of ['صدرية', '11-12', 'a=b', '', '5-']) assert.equal(Text.sanitizeCell(v), v);
  assert.equal(Text.sanitizeCell(42), 42);
  assert.equal(Text.sanitizeCell(null), null);
});

// ---------------------------------------------------------------- similarity

test('distance: classic Levenshtein with early exit', () => {
  assert.equal(Text.distance('kitten', 'sitting'), 3);
  assert.equal(Text.distance('abc', 'abc'), 0);
  assert.equal(Text.distance('abc', 'abcdefgh', 2), 3); // exceeds max -> max+1
});

test('isSimilar: warns for near-duplicates, not for identical or unrelated', () => {
  assert.equal(Text.isSimilar('تيشيرت', 'تشيرت'), true);     // one letter missing
  assert.equal(Text.isSimilar('بجامة', 'بيجامة'), true);     // one letter added
  assert.equal(Text.isSimilar('بجامة', 'بجامة نوم'), true);  // containment
  assert.equal(Text.isSimilar('صدرية', 'جوارب'), false);
  assert.equal(Text.isSimilar('تيشيرت', 'تي شيرت'), false);  // identical after normalization -> blocked, not "similar"
});

test('splitAliases', () => {
  assert.deepEqual(Text.splitAliases('XXL، 2XL; xx\n  yy '), ['XXL', '2XL', 'xx', 'yy']);
  assert.deepEqual(Text.splitAliases(''), []);
});

// ---------------------------------------------------------------- Dates

test('Dates.isIso validates real calendar dates', () => {
  assert.equal(Dates.isIso('2026-11-29'), true);
  assert.equal(Dates.isIso('2028-02-29'), true);
  assert.equal(Dates.isIso('2026-02-29'), false);
  assert.equal(Dates.isIso('2026-13-01'), false);
  assert.equal(Dates.isIso('29/11/2026'), false);
  assert.equal(Dates.isIso(''), false);
  assert.equal(Dates.isIso(null), false);
});

test('Dates.todayIso uses Riyadh time (UTC+3)', () => {
  // 2026-11-29 22:30 UTC is already 2026-11-30 in Riyadh.
  assert.equal(Dates.todayIso(new Date(Date.UTC(2026, 10, 29, 22, 30)), 'Asia/Riyadh'), '2026-11-30');
  assert.equal(Dates.todayIso(new Date(Date.UTC(2026, 10, 29, 20, 59)), 'Asia/Riyadh'), '2026-11-29');
});

test('Dates helpers', () => {
  assert.equal(Dates.toDmy('2026-11-29'), '29/11/2026');
  assert.equal(Dates.isFuture('2026-11-30', '2026-11-29'), true);
  assert.equal(Dates.isFuture('2026-11-29', '2026-11-29'), false);
  assert.equal(Dates.yearOf('2026-01-03'), 2026);
  assert.equal(Dates.yearMonth('2026-01-03'), '2026-01');
});

// ---------------------------------------------------------------- Ids

test('Ids formatting', () => {
  assert.equal(Ids.txnNo('IN', 2026, 123), 'IN-2026-000123');
  assert.equal(Ids.txnNo('OUT', 2027, 1), 'OUT-2027-000001');
  assert.equal(Ids.txnCounterKey('OUT', 2027), 'TXN:OUT:2027');
  assert.equal(Ids.code('ITM', 7, 4), 'ITM-0007');
  assert.throws(() => Ids.txnNo('ADJ', 2026, 1));
  assert.throws(() => Ids.txnNo('IN', 2026, 0));
  assert.throws(() => Ids.code('ITM', 1.5, 4));
});

// ---------------------------------------------------------------- Config sanity

test('Config: 16 tables, unique columns, valid types, keys exist', () => {
  const types = new Set(['text', 'num', 'bool', 'ts', 'json']);
  assert.equal(Config.TABLE_ORDER.length, 16); // the two unused summary tables were dropped (Stage 8)
  for (const [name, t] of Object.entries(Config.SCHEMA)) {
    const names = t.columns.map((c) => c.name);
    assert.equal(new Set(names).size, names.length, `duplicate column in ${name}`);
    for (const c of t.columns) assert.ok(types.has(c.type), `${name}.${c.name} type ${c.type}`);
    if (t.key) assert.ok(names.includes(t.key), `${name} key ${t.key}`);
  }
});

test('Config: every table and column has an Arabic label', () => {
  for (const [name, t] of Object.entries(Config.SCHEMA)) {
    assert.match(Config.TABLE_AR[name] || '', /[؀-ۿ]/, `table ${name}`);
    for (const c of t.columns) assert.match(Config.COLUMN_AR[c.name] || '', /[؀-ۿ]/, `${name}.${c.name}`);
  }
});

test('Config: business dates are text, approved limits are present', () => {
  const col = (t, n) => Config.SCHEMA[t].columns.find((c) => c.name === n);
  assert.equal(col('TxnHeaders', 'TxnDate').type, 'text');
  assert.equal(col('TxnLines', 'TxnDate').type, 'text');
  assert.equal(col('Balances', 'LastTxnDate').type, 'text');
  assert.equal(col('Items', 'Name').max, 100);
  assert.equal(col('Items', 'Notes').max, 500);
  const settings = Object.fromEntries(Config.SETTINGS_DEFAULTS.map((d) => [d[0], d[1]]));
  assert.equal(settings.MAX_TXN_LINES, '200');
  assert.equal(settings.LARGE_QTY_WARN, '500');
  assert.equal(settings.PBKDF2_ITERATIONS, undefined); // dropped at handover: it never changed anything
  assert.equal(settings.MAX_ACTIVE_USERS, '20');
  assert.equal(settings.LOCKOUT_ATTEMPTS, '5');
  assert.equal(settings.LOCKOUT_MINUTES, '15');
  assert.equal(settings.SESSION_IDLE_MINUTES, '30');
  assert.equal(settings.SESSION_MAX_HOURS, '8');
  assert.equal(settings.PASSWORD_MIN_LENGTH, '10');
});

test('settingNumber: a typo in the settings sheet never stops the system', () => {
  const v = (k, raw) => Config.settingNumber(k, raw);
  assert.deepEqual(v('SESSION_IDLE_MINUTES', '45'), { value: 45, valid: true });
  assert.deepEqual(v('SESSION_IDLE_MINUTES', 45), { value: 45, valid: true });
  assert.deepEqual(v('SESSION_IDLE_MINUTES', ' ٤٥ '), { value: 45, valid: true });   // Arabic digits
  assert.deepEqual(v('MAX_ACTIVE_USERS', '۳۰'), { value: 30, valid: true });         // Persian digits
  for (const bad of ['', '   ', null, undefined, '0', 'ثلاثين', '30 دقيقة', '2.5', '-5', '1e3', '9999']) {
    assert.deepEqual(v('SESSION_IDLE_MINUTES', bad), { value: 30, valid: false }, String(bad));
  }
  assert.deepEqual(v('LOCKOUT_ATTEMPTS', '0'), { value: 5, valid: false });          // 0 attempts would lock everyone
  assert.deepEqual(v('MAX_ACTIVE_USERS', '101'), { value: 20, valid: false });
  assert.deepEqual(v('PASSWORD_MIN_LENGTH', '4'), { value: 10, valid: false });
  assert.ok(Number.isNaN(v('NO_SUCH_KEY', 'x').value));
});

test('settingNumber: every default is inside its own limits, every setting has limits', () => {
  for (const [k, def] of Config.SETTINGS_DEFAULTS) {
    assert.ok(Config.SETTING_LIMITS[k], `limits for ${k}`);
    assert.equal(Config.settingNumber(k, def).valid, true, k);
  }
});

test('Config seeds: no duplicate names/sizes after normalization', () => {
  const keys = (arr) => arr.map(Text.normalizeKey);
  const uniq = (arr) => new Set(arr).size === arr.length;
  assert.ok(uniq(keys(Config.SEEDS.Units)));
  assert.ok(uniq(keys(Config.SEEDS.Seasons)));
  assert.ok(uniq(keys(Config.SEEDS.SizeGroups.map((g) => g.name))));
  for (const g of Config.SEEDS.SizeGroups) {
    const all = g.sizes.flat();
    assert.ok(uniq(keys(all)), `duplicate size or alias in ${g.name}`);
  }
  assert.equal(Config.SEEDS.SizeGroups.filter((g) => g.system).length, 1);
});

// ---------------------------------------------------------------- Messages / Errors

test('Messages: formatting and every message is non-empty Arabic text', () => {
  assert.equal(Messages.format('ERR-VAL-LENGTH', { field: 'الاسم', max: 100 }),
    'النص في الحقل "الاسم" أطول من المسموح (100 حرفًا).');
  for (const [code, text] of Object.entries(Messages.CATALOG)) {
    assert.match(code, /^ERR-[A-Z]+-[A-Z0-9]+$/);
    assert.match(text, /[؀-ۿ]/, code);
  }
  assert.equal(Messages.format('UNKNOWN-CODE'), Messages.CATALOG['ERR-SYS-001']);
});

test('Errors.toClient never leaks internal details', () => {
  const app = new AppError('ERR-SYS-BUSY');
  assert.equal(app.code, 'ERR-SYS-BUSY');
  assert.ok(app instanceof Error);
  assert.deepEqual(Errors.toClient(app).code, 'ERR-SYS-BUSY');
  const raw = Errors.toClient(new TypeError('Cannot read properties of undefined (reading x) at Db.js:42'));
  assert.equal(raw.code, 'ERR-SYS-001');
  assert.ok(!raw.message.includes('Db.js'));
});

// ---------------------------------------------------------------- Retry (transient Sheets errors)
const Retry = require('../src/server/core/Retry.js');
const sheetsErr = (m) => new Error(m || 'حدث خطأ أثناء وصول خدمة جداول البيانات إلى مستند رقم تعريفه X.');

test('Retry: transient Sheets error succeeds on a later attempt, runs the write once', () => {
  let calls = 0, writes = 0; const slept = [], logs = [];
  const r = Retry.run(() => { calls++; if (calls < 3) throw sheetsErr(); writes++; return 'ok'; },
    { sleep: (ms) => slept.push(ms), log: (m) => logs.push(m) });
  assert.equal(r, 'ok');
  assert.equal(calls, 3);
  assert.equal(writes, 1);
  assert.deepEqual(slept, [500, 1000]);
  assert.equal(logs.length, 2);
});

test('Retry: gives up after 2 retries and rethrows the original error', () => {
  let calls = 0; const e0 = sheetsErr('Service Spreadsheets failed while accessing document with id X.');
  assert.throws(() => Retry.run(() => { calls++; throw e0; }, { sleep: () => {}, log: () => {} }), (e) => e === e0);
  assert.equal(calls, 3);
});

test('Retry: business errors and programming errors are never retried', () => {
  let calls = 0;
  assert.throws(() => Retry.run(() => { calls++; throw new AppError('ERR-STOCK-001'); }, { sleep: () => {}, log: () => {} }));
  assert.equal(calls, 1);
  calls = 0;
  assert.throws(() => Retry.run(() => { calls++; throw new TypeError('x is undefined'); }, { sleep: () => {}, log: () => {} }));
  assert.equal(calls, 1);
  assert.equal(Retry.isTransient(sheetsErr()), true);
  assert.equal(Retry.isTransient(new Error('Exceeded maximum execution time')), false);
});

test('Retry: LockService transient server error is retried (Arabic and English)', () => {
  assert.equal(Retry.isTransient(new Error('عذرًا، حدث خطأ في الخادم. يُرجى الانتظار قليلاً والمحاولة مرة أخرى.')), true);
  assert.equal(Retry.isTransient(new Error("We're sorry, a server error occurred. Please wait a bit and try again.")), true);
  let calls = 0;
  const got = Retry.run(() => { calls++; if (calls === 1) throw new Error('عذرًا، حدث خطأ في الخادم. يُرجى الانتظار قليلاً والمحاولة مرة أخرى.'); return true; },
    { sleep: () => {}, log: () => {} });
  assert.equal(got, true);
  assert.equal(calls, 2);
});
