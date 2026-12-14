'use strict';
/**
 * Unit tests for src/server/lib/Pbkdf2.js
 * Reference: Node's built-in crypto (OpenSSL) and RFC 7914 §11 test vectors.
 * Run with: npm test
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Pbkdf2 = require('../src/server/lib/Pbkdf2.js');

const ref = (p, s, c, dk) => crypto.pbkdf2Sync(Buffer.from(p), Buffer.from(s), c, dk, 'sha256').toString('hex');

test('RFC 7914 vector: passwd / salt / c=1 / dkLen=64', () => {
  const expected =
    '55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc' +
    '49ca9cccf179b645991664b39d77ef317c71b845b1e30bd509112041d3a19783';
  const p = Pbkdf2.utf8('passwd');
  const s = Pbkdf2.utf8('salt');
  assert.equal(Pbkdf2.toHex(Pbkdf2.deriveJs(p, s, 1, 64)), expected);
});

test('RFC 7914 vector: Password / NaCl / c=80000 / dkLen=64 (pure JS)', () => {
  const expected =
    '4ddcd8f60b98be21830cee5ef22701f9641a4418d04c0414aeff08876b34ab56' +
    'a1d425a1225833549adb841b51c9b3176a272bdebba1d078478f62b397f33c8d';
  assert.equal(Pbkdf2.toHex(Pbkdf2.deriveJs(Pbkdf2.utf8('Password'), Pbkdf2.utf8('NaCl'), 80000, 64)), expected);
});

test('Arabic + emoji password matches Node crypto ', () => {
  const pw = 'كلمة مرور 2026 ✓';
  const salt = Pbkdf2.fromHex('00112233445566778899aabbccddeeff');
  const expected = 'd57a95b327018c80c8e8e29e8699354f85924f76664a4c43a8f1bd5c35469468';
  assert.equal(Pbkdf2.toHex(Pbkdf2.deriveJs(Pbkdf2.utf8(pw), salt, 1000, 32)), expected);
});

test('key longer than 64 bytes is hashed first (HMAC rule)', () => {
  const pw = 'x'.repeat(100);
  const salt = Pbkdf2.fromHex('a1b2c3d4e5f60718293a4b5c6d7e8f90');
  const expected = 'bdb37a223b2d8396ca570839cffd87866afef8820ac260255904126532b43e8c';
  assert.equal(Pbkdf2.toHex(Pbkdf2.deriveJs(Pbkdf2.utf8(pw), salt, 10000, 32)), expected);
});

test('randomized cross-check against Node crypto (200 cases)', () => {
  for (let i = 0; i < 200; i++) {
    const p = crypto.randomBytes(Math.floor(Math.random() * 150));
    const s = crypto.randomBytes(1 + Math.floor(Math.random() * 40));
    const c = 1 + Math.floor(Math.random() * 50);
    const dk = 1 + Math.floor(Math.random() * 80);
    const want = ref(p, s, c, dk);
    assert.equal(Pbkdf2.toHex(Pbkdf2.deriveJs(p, s, c, dk)), want, `deriveJs case ${i}`);
  }
});

test('sha256 and hmacSha256 match Node crypto', () => {
  for (const len of [0, 1, 55, 56, 63, 64, 65, 119, 120, 200, 1000]) {
    const m = crypto.randomBytes(len);
    const k = crypto.randomBytes(len % 90);
    assert.equal(Pbkdf2.toHex(Pbkdf2.sha256(m)), crypto.createHash('sha256').update(m).digest('hex'), `sha len ${len}`);
    assert.equal(
      Pbkdf2.toHex(Pbkdf2.hmacSha256(k, m)),
      crypto.createHmac('sha256', k).update(m).digest('hex'),
      `hmac len ${len}`
    );
  }
});

test('utf8 encoder matches Buffer for mixed scripts and surrogate pairs', () => {
  for (const s of ['', 'abc', 'مخزن الكسوة', 'é ü ß', '😀🚀', 'mix عربي 123 ✓ 😀']) {
    assert.equal(Pbkdf2.toHex(Pbkdf2.utf8(s)), Buffer.from(s, 'utf8').toString('hex'), s);
  }
});

test('timingSafeEqual', () => {
  assert.equal(Pbkdf2.timingSafeEqual('abcd', 'abcd'), true);
  assert.equal(Pbkdf2.timingSafeEqual('abcd', 'abce'), false);
  assert.equal(Pbkdf2.timingSafeEqual('abc', 'abcd'), false);
  assert.equal(Pbkdf2.timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2])), true);
});

test('rejects invalid parameters', () => {
  const p = Pbkdf2.utf8('a');
  assert.throws(() => Pbkdf2.deriveJs(p, p, 0, 32));
  assert.throws(() => Pbkdf2.deriveJs(p, p, 1.5, 32));
  assert.throws(() => Pbkdf2.deriveJs(p, p, 1, 0));
});
