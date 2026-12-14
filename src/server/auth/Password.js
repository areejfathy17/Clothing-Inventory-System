/**
 * Password policy, hashing and temporary-password generation. Pure: the
 * caller supplies random bytes and the pepper, so this runs in Node tests too.
 *
 * Policy (NIST SP 800-63B, approved): min length (setting, default 10),
 * max 64, any characters, no composition rules, block common/leaked
 * passwords and context words (username, system name), no periodic expiry.
 *
 * Hash v1: PBKDF2-HMAC-SHA256( HMAC-SHA256(pepper, utf8(password)), salt, 600k, 32 )
 * The pepper lives in Script Properties, outside the spreadsheet.
 */
var Password = (function () {
  'use strict';

  // Dependencies are resolved lazily: Apps Script does not guarantee file load order.
  function P_() { return typeof Pbkdf2 !== 'undefined' ? Pbkdf2 : require('../lib/Pbkdf2.js'); }
  function T_() { return typeof Text !== 'undefined' ? Text : require('../core/Text.js'); }
  function C_() { return typeof Config !== 'undefined' ? Config : require('../core/Config.js'); }

  // Most common leaked passwords (lower-case) + local patterns. Compared after
  // stripping trailing digits/symbols, so "password2026!" is also blocked.
  var COMMON = [
    'password', 'passw0rd', 'p@ssw0rd', 'p@ssword', 'pass', 'passwort', 'motdepasse', 'contrasena',
    'qwerty', 'qwertyuiop', 'asdfgh', 'asdfghjkl', 'zxcvbnm', 'qazwsx', 'qweasd', '1q2w3e4r', '1qaz2wsx',
    'abc', 'abcd', 'abcdef', 'abcdefgh', 'abcdefghij', 'admin', 'administrator', 'root', 'user', 'guest',
    'welcome', 'letmein', 'login', 'master', 'secret', 'changeme', 'default', 'test', 'testing', 'temp',
    'iloveyou', 'love', 'princess', 'sunshine', 'dragon', 'monkey', 'football', 'baseball', 'superman',
    'batman', 'starwars', 'shadow', 'michael', 'jennifer', 'charlie', 'freedom', 'whatever', 'trustno1',
    'hello', 'hellohello', 'google', 'facebook', 'whatsapp', 'samsung', 'iphone', 'apple', 'microsoft',
    'windows', 'computer', 'internet', 'mypassword', 'yourpassword', 'newpassword', 'oldpassword',
    'saudi', 'saudiarabia', 'ksa', 'riyadh', 'jeddah', 'makkah', 'mecca', 'madinah', 'dammam', 'vision',
    'allah', 'mohammed', 'muhammad', 'mohamed', 'ahmed', 'ahmad', 'abdullah', 'khalid', 'fahad', 'faisal',
    'salman', 'sultan', 'saud', 'nora', 'noura', 'sara', 'sarah', 'fatima', 'aisha', 'maryam', 'reem',
    'bismillah', 'alhamdulillah', 'subhanallah', 'mashallah', 'inshallah', 'islam', 'muslim',
    'كلمةالمرور', 'كلمهالمرور', 'كلمةسر', 'كلمهسر', 'باسورد', 'الرقمالسري', 'مرحبا', 'السلامعليكم',
    'بسماللهالرحمنالرحيم', 'بسمالله', 'الحمدلله', 'سبحانالله', 'ماشاءالله', 'اللهاكبر', 'لااللهالاالله',
    'محمد', 'احمد', 'عبدالله', 'خالد', 'فهد', 'فيصل', 'سلمان', 'سعود', 'نوره', 'ساره', 'فاطمه', 'عايشه',
    'مريم', 'ريم', 'السعوديه', 'الرياض', 'جده', 'مكه', 'المدينه', 'الدمام', 'حبيبي', 'حبيبتي', 'احبك',
    'ضصثقفغعهخح', 'شسيبلاتنمك', 'ئءؤرلاىةوزظ'
  ];

  // Context words: the service itself (NIST "context-specific words").
  var CONTEXT = ['kiswa', 'kiswah', 'kiswah', 'clothing', 'inventory', 'كسوه', 'الكسوه'];

  var COMMON_SET = null;
  function commonSet_() {
    if (!COMMON_SET) {
      COMMON_SET = {};
      COMMON.forEach(function (w) { COMMON_SET[T_().normalizeKey(w)] = true; });
    }
    return COMMON_SET;
  }

  var SEQUENCES = ['0123456789', '9876543210', 'abcdefghijklmnopqrstuvwxyz', 'zyxwvutsrqponmlkjihgfedcba',
                   'qwertyuiop', 'asdfghjkl', 'zxcvbnm', 'ابتثجحخدذرزسشصضطظعغفقكلمنهوي'];

  function isCommon(pw) {
    var k = T_().normalizeKey(pw);
    if (!k) return true;
    if (commonSet_()[k]) return true;
    var stripped = k.replace(/[^a-z؀-ۿ]+$/g, '').replace(/^[^a-z؀-ۿ]+/g, '');
    if (stripped && commonSet_()[stripped]) return true;
    if (/^(.)\1+$/.test(k)) return true;                       // aaaaaaaaaa / 1111111111
    if (/^(..?.?)\1+$/.test(k)) return true;                    // ababababab / 123123123
    for (var i = 0; i < SEQUENCES.length; i++) {               // 1234567890 / qwertyuiop...
      if (k.length >= 6 && SEQUENCES[i].indexOf(k) >= 0) return true;
    }
    if (/^\d+$/.test(k) && k.length < 12) return true;         // short all-digit (phone/date-like)
    return false;
  }

  /** Returns the FIRST policy violation as {code, params}, or null if acceptable. */
  function check(pw, opts) {
    opts = opts || {};
    var min = opts.minLength || 10;
    var max = C_().AUTH.PASSWORD_MAX_LENGTH;
    var s = typeof pw === 'string' ? pw : '';
    var len = Array.from(s).length; // count characters, not UTF-16 units
    if (len < min) return { code: 'ERR-PWD-SHORT', params: { min: min } };
    if (len > max) return { code: 'ERR-PWD-LONG', params: { max: max } };
    if (isCommon(s)) return { code: 'ERR-PWD-COMMON' };
    var k = T_().normalizeKey(s);
    var u = T_().normalizeKey(opts.username || '');
    if (u && u.length >= 3 && k.indexOf(u) >= 0) return { code: 'ERR-PWD-CONTEXT' };
    for (var i = 0; i < CONTEXT.length; i++) {
      if (k.indexOf(T_().normalizeKey(CONTEXT[i])) >= 0) return { code: 'ERR-PWD-CONTEXT' };
    }
    return null;
  }

  /** 0 (weak) .. 4 (strong) — for the on-screen meter only. */
  function strength(pw) {
    var s = typeof pw === 'string' ? pw : '';
    var len = Array.from(s).length;
    if (!len || isCommon(s)) return 0;
    var score = len >= 18 ? 3 : len >= 14 ? 2 : len >= 10 ? 1 : 0;
    var classes = 0;
    if (/[a-z]/.test(s)) classes++;
    if (/[A-Z]/.test(s)) classes++;
    if (/\d/.test(s)) classes++;
    if (/[؀-ۿ]/.test(s)) classes++;
    if (/[^A-Za-z0-9؀-ۿ]/.test(s)) classes++;
    if (classes >= 3 || /\s\S+\s/.test(s)) score++;
    return Math.min(score, 4);
  }

  // No 0/O/o, 1/l/I to avoid misreading when handed over on paper.
  var TEMP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

  /** "Kp7m-Rx4w-Tz9q" from an unbiased sample of `randomBytes` (array of 0..255). */
  function generateTemp(randomBytes) {
    var out = '', i = 0, n = TEMP_ALPHABET.length, limit = 256 - (256 % n);
    while (out.replace(/-/g, '').length < 12) {
      if (i >= randomBytes.length) throw new Error('generateTemp: not enough random bytes');
      var b = randomBytes[i++] & 0xff;
      if (b >= limit) continue; // rejection sampling: no modulo bias
      out += TEMP_ALPHABET.charAt(b % n);
      if (out.length === 4 || out.length === 9) out += '-';
    }
    return out;
  }

  function hash(password, saltBytes, pepperBytes, version) {
    var C = C_(), P = P_();
    var v = C.HASH_VERSIONS[version || C.CURRENT_HASH_VERSION];
    if (!v) throw new Error('Password.hash: unknown hash version');
    var pre = P.hmacSha256(pepperBytes, P.utf8(String(password)));
    return P.toHex(P.deriveJs(pre, saltBytes, v.iterations, v.dkLen));
  }

  function verify(password, storedHex, saltHex, pepperBytes, version) {
    if (!storedHex || !saltHex) return false;
    var candidate = hash(password, P_().fromHex(saltHex), pepperBytes, version);
    return P_().timingSafeEqual(candidate, String(storedHex));
  }

  return { check: check, strength: strength, isCommon: isCommon, generateTemp: generateTemp,
           hash: hash, verify: verify, TEMP_ALPHABET: TEMP_ALPHABET };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Password;
}
