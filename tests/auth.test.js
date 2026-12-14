'use strict';
/**
 * Unit tests for auth/Password.js and auth/Perms.js (pure logic).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Password = require('../src/server/auth/Password.js');
const Perms = require('../src/server/auth/Perms.js');
const Config = require('../src/server/core/Config.js');
const Pbkdf2 = require('../src/server/lib/Pbkdf2.js');

// ---------------------------------------------------------------- policy

test('policy: length limits (characters, not bytes)', () => {
  assert.equal(Password.check('Sh0rt-pw', { minLength: 10 }).code, 'ERR-PWD-SHORT');
  assert.deepEqual(Password.check('Sh0rt-pw', { minLength: 10 }).params, { min: 10 });
  assert.equal(Password.check('x'.repeat(65) + 'Y7!').code, 'ERR-PWD-LONG');
  assert.equal(Password.check('نخلة زرقاء تمشي ببطء'), null);          // Arabic passphrase accepted
  assert.equal(Password.check('😀😀😀😀😀😀😀😀😀', { minLength: 10 }).code, 'ERR-PWD-SHORT'); // 9 chars
});

test('policy: common and leaked passwords are rejected', () => {
  for (const pw of ['password2026', 'Password2026!', 'P@ssw0rd123', 'qwertyuiop', '1234567890', '0987654321',
    'aaaaaaaaaaaa', 'abcabcabcabc', 'administrator1', 'welcome12345', 'bismillah2026', 'بسم الله الرحمن الرحيم',
    'السلام عليكم', 'كلمة المرور 2026', '0501234567', 'abcdefghijk', 'iloveyou2026']) {
    const r = Password.check(pw, { minLength: 10 });
    assert.ok(r && r.code === 'ERR-PWD-COMMON', `${pw} -> ${JSON.stringify(r)}`);
  }
});

test('policy: username and system name are not allowed inside the password', () => {
  assert.equal(Password.check('noura.otaibi-2026-x', { username: 'noura.otaibi' }).code, 'ERR-PWD-CONTEXT');
  assert.equal(Password.check('Kiswah-Store-Strong-9').code, 'ERR-PWD-CONTEXT');
  assert.equal(Password.check('مستودع الكسوة الجديد 9').code, 'ERR-PWD-CONTEXT');
});

test('policy: good passwords pass', () => {
  for (const pw of ['blue-tea-window-7', 'Tr4ck!ng-Socks-Winter', 'نخلة-زرقاء-تمشي-7', 'correct horse battery staple']) {
    assert.equal(Password.check(pw, { minLength: 10, username: 'test.user' }), null, pw);
  }
});

test('strength meter: 0 for common, higher for long and varied', () => {
  assert.equal(Password.strength('password2026'), 0);
  assert.equal(Password.strength(''), 0);
  assert.ok(Password.strength('blue-tea-window-7') >= 2);
  assert.ok(Password.strength('Tr4ck!ng-Socks-Winter-2026') >= 3);
});

// ---------------------------------------------------------------- temp passwords

test('temp password: format, alphabet without ambiguous chars, unbiased sampling', () => {
  const seen = new Set();
  for (let i = 0; i < 300; i++) {
    const t = Password.generateTemp(Array.from(crypto.randomBytes(64)));
    assert.match(t, /^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/);
    assert.doesNotMatch(t, /[0O1lIo]/);
    seen.add(t);
  }
  assert.equal(seen.size, 300);
  assert.throws(() => Password.generateTemp([1, 2, 3]));
  // Rejection sampling: bytes >= limit are skipped
  const n = Password.TEMP_ALPHABET.length;
  const limit = 256 - (256 % n);
  const t = Password.generateTemp([limit, 255, ...Array(20).fill(0)]);
  assert.equal(t, 'AAAA-AAAA-AAAA');
});

// ---------------------------------------------------------------- hashing

test('hash: deterministic, pepper and salt change the result, verify works', () => {
  // Use a cheap hash version for test speed; v1 parameters are checked separately.
  Config.HASH_VERSIONS[99] = { iterations: 1000, dkLen: 32 };
  const salt = crypto.randomBytes(16);
  const pepper = crypto.randomBytes(32);
  const h1 = Password.hash('blue-tea-window-7', salt, pepper, 99);
  assert.equal(h1, Password.hash('blue-tea-window-7', salt, pepper, 99));
  assert.notEqual(h1, Password.hash('blue-tea-window-7', crypto.randomBytes(16), pepper, 99));
  assert.notEqual(h1, Password.hash('blue-tea-window-7', salt, crypto.randomBytes(32), 99));
  assert.equal(Password.verify('blue-tea-window-7', h1, salt.toString('hex'), pepper, 99), true);
  assert.equal(Password.verify('blue-tea-window-8', h1, salt.toString('hex'), pepper, 99), false);
  assert.equal(Password.verify('x', '', '', pepper, 99), false);
  // Construction = PBKDF2(HMAC(pepper, pw), salt): cross-check with Node crypto
  const pre = crypto.createHmac('sha256', pepper).update('blue-tea-window-7').digest();
  assert.equal(h1, crypto.pbkdf2Sync(pre, salt, 1000, 32, 'sha256').toString('hex'));
  delete Config.HASH_VERSIONS[99];
});

test('hash v1 uses the approved 600,000 iterations', () => {
  assert.equal(Config.HASH_VERSIONS[1].iterations, 600000);
  assert.equal(Config.CURRENT_HASH_VERSION, 1);
});

// ---------------------------------------------------------------- permissions

test('Perms.normalize: drops unknown keys/levels, adds required view', () => {
  const p = Perms.normalize({ 'in.add': 'YES', 'out.cancel': 'OWN', 'bogus': 'YES', 'in.cancel': 'YES', 'stock.print': 'YES' });
  assert.deepEqual(p, { 'in.add': 'YES', 'in.view': 'YES', 'out.cancel': 'OWN', 'out.view': 'YES',
    'stock.print': 'YES', 'stock.view': 'YES' });
  assert.deepEqual(Perms.normalize(null), {});
  assert.deepEqual(Perms.normalize({ admin: 'YES', 'users.manage': 'YES' }), {}); // admin areas not grantable
});

test('dashboard/reports/edit permissions removed (scope review items 3-5): old stored rows are ignored', () => {
  const removed = ['dashboard.view', 'reports.view', 'reports.print', 'in.edit', 'out.edit'];
  for (const r of removed) {
    assert.ok(!Config.PERMISSIONS.some((d) => d.key === r), r);
    for (const k of Object.keys(Config.PRESETS)) assert.equal(Perms.preset(k)[r], undefined, k + ' ' + r);
  }
  assert.deepEqual(Perms.normalize({ 'dashboard.view': 'YES', 'reports.view': 'YES', 'reports.print': 'YES', 'in.edit': 'OWN', 'stock.view': 'YES' }),
    { 'stock.view': 'YES' });
});

test('Perms.can: YES / OWN / ALL and admin', () => {
  const user = { userId: 'USR-0002', role: 'USER' };
  const perms = { 'in.view': 'YES', 'out.cancel': 'OWN', 'in.cancel': 'ALL' };
  assert.equal(Perms.can(user, perms, 'in.view'), true);
  assert.equal(Perms.can(user, perms, 'out.view'), false);
  assert.equal(Perms.can(user, perms, 'out.cancel', 'USR-0002'), true);
  assert.equal(Perms.can(user, perms, 'out.cancel', 'USR-0003'), false);
  assert.equal(Perms.can(user, perms, 'out.cancel'), true);           // "has any level"
  assert.equal(Perms.can(user, perms, 'in.cancel', 'USR-0003'), true);
  assert.equal(Perms.can({ userId: 'USR-0001', role: 'ADMIN' }, {}, 'anything'), true);
  assert.equal(Perms.can(null, perms, 'in.view'), false);
});

test('presets are valid and ordered by power', () => {
  const v = Perms.preset('VIEWER'), d = Perms.preset('DATA_ENTRY'), s = Perms.preset('STOREKEEPER');
  assert.ok(Object.keys(v).every((k) => k.endsWith('.view')));
  assert.equal(d['in.add'], 'YES');
  assert.equal(d['in.cancel'], 'OWN'); // data entry can cancel & correct its own mistakes
  assert.equal(d['out.cancel'], 'OWN');
  assert.equal(s['in.cancel'], 'ALL');
  assert.equal(s['txn.backdate'], 'YES');
  assert.equal(Object.keys(s).length, Config.PERMISSIONS.length);
  for (const k of Object.keys(v)) assert.ok(d[k], `DATA_ENTRY includes ${k}`);
  for (const k of Object.keys(d)) assert.ok(s[k], `STOREKEEPER includes ${k}`);
  assert.equal(Perms.preset('NOPE'), null);
});

test('Perms.toRows produces one sorted row per permission', () => {
  const now = new Date();
  const rows = Perms.toRows('USR-0002', { 'out.view': 'YES', 'in.view': 'YES' }, 'USR-0001', now);
  assert.deepEqual(rows.map((r) => r.PermissionKey), ['in.view', 'out.view']);
  assert.equal(rows[0].UpdatedBy, 'USR-0001');
});

test('Pbkdf2 helpers used by sessions: sha256 of token is 64 hex chars', () => {
  const token = crypto.randomBytes(32).toString('hex');
  const h = Pbkdf2.toHex(Pbkdf2.sha256(Pbkdf2.utf8(token)));
  assert.equal(h, crypto.createHash('sha256').update(token).digest('hex'));
});
