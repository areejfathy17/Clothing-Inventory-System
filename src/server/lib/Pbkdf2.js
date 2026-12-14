/**
 * PBKDF2-HMAC-SHA256 in pure JavaScript.
 *
 * HMAC inner/outer states are precomputed once per derivation, so each
 * iteration costs exactly two SHA-256 compressions. Stage 0 benchmark:
 * ~684 iterations/ms in Apps Script V8 (600k iterations ~0.9 s); the
 * Utilities-based alternative was ~300x slower and was dropped.
 *
 * Pure functions (no Sheets I/O): runs in Apps Script and in Node tests.
 * Inputs and outputs are Uint8Array / arrays of unsigned bytes (0..255).
 */
var Pbkdf2 = (function () {
  'use strict';

  var K = new Int32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  var IV = new Int32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ]);

  /** One SHA-256 compression. H (8 words) is updated in place; W[0..15] must hold the block. */
  function compress_(H, W) {
    var t, a, b, c, d, e, f, g, h, s0, s1, t1, t2, w15, w2;
    for (t = 16; t < 64; t++) {
      w15 = W[t - 15];
      w2 = W[t - 2];
      s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
    }
    a = H[0]; b = H[1]; c = H[2]; d = H[3]; e = H[4]; f = H[5]; g = H[6]; h = H[7];
    for (t = 0; t < 64; t++) {
      s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      t1 = (h + s1 + ((e & f) ^ (~e & g)) + K[t] + W[t]) | 0;
      s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }

  /** Continue hashing `msg` from `state`, given `prefixLen` bytes already absorbed. Returns 8 words. */
  function finish_(state, prefixLen, msg) {
    var H = new Int32Array(state);
    var W = new Int32Array(64);
    var total = prefixLen + msg.length;
    var padded = new Uint8Array(((msg.length + 9 + 63) >> 6) << 6);
    padded.set(msg);
    padded[msg.length] = 0x80;
    var bits = total * 8;
    var n = padded.length;
    padded[n - 4] = (bits >>> 24) & 0xff;
    padded[n - 3] = (bits >>> 16) & 0xff;
    padded[n - 2] = (bits >>> 8) & 0xff;
    padded[n - 1] = bits & 0xff;
    // High 32 bits of the bit length: zero for any realistic input (< 512 MB).
    for (var off = 0; off < n; off += 64) {
      for (var i = 0; i < 16; i++) {
        var j = off + i * 4;
        W[i] = (padded[j] << 24) | (padded[j + 1] << 16) | (padded[j + 2] << 8) | padded[j + 3];
      }
      compress_(H, W);
    }
    return H;
  }

  function wordsToBytes_(words, out, outOffset, count) {
    for (var i = 0; i < count; i++) {
      var w = words[i >> 2];
      out[outOffset + i] = (w >>> (24 - (i & 3) * 8)) & 0xff;
    }
  }

  /** SHA-256 of a byte array. Returns Uint8Array(32). */
  function sha256(bytes) {
    var H = finish_(IV, 0, toU8_(bytes));
    var out = new Uint8Array(32);
    wordsToBytes_(H, out, 0, 32);
    return out;
  }

  /** Precompute HMAC inner/outer states for a key. */
  function hmacStates_(key) {
    var k = toU8_(key);
    if (k.length > 64) k = sha256(k);
    var block = new Uint8Array(64);
    block.set(k);
    var W = new Int32Array(64);
    var inner = new Int32Array(IV);
    var outer = new Int32Array(IV);
    var i, j;
    for (i = 0; i < 16; i++) {
      j = i * 4;
      W[i] = ((block[j] ^ 0x36) << 24) | ((block[j + 1] ^ 0x36) << 16) |
             ((block[j + 2] ^ 0x36) << 8) | (block[j + 3] ^ 0x36);
    }
    compress_(inner, W);
    for (i = 0; i < 16; i++) {
      j = i * 4;
      W[i] = ((block[j] ^ 0x5c) << 24) | ((block[j + 1] ^ 0x5c) << 16) |
             ((block[j + 2] ^ 0x5c) << 8) | (block[j + 3] ^ 0x5c);
    }
    compress_(outer, W);
    return { inner: inner, outer: outer };
  }

  /** HMAC-SHA256 for an arbitrary message using precomputed states. Returns 8 words. */
  function hmacWords_(states, msg) {
    var innerHash = finish_(states.inner, 64, msg);
    var innerBytes = new Uint8Array(32);
    wordsToBytes_(innerHash, innerBytes, 0, 32);
    return finish_(states.outer, 64, innerBytes);
  }

  /** HMAC-SHA256 (convenience, used by tests and later for password peppering). */
  function hmacSha256(key, msg) {
    var out = new Uint8Array(32);
    wordsToBytes_(hmacWords_(hmacStates_(key), toU8_(msg)), out, 0, 32);
    return out;
  }

  /** PBKDF2-HMAC-SHA256 in pure JavaScript. */
  function deriveJs(password, salt, iterations, dkLen) {
    validate_(iterations, dkLen);
    var states = hmacStates_(password);
    var s = toU8_(salt);
    var out = new Uint8Array(dkLen);
    var blocks = Math.ceil(dkLen / 32);

    var W = new Int32Array(64);
    var H = new Int32Array(8);
    var U = new Int32Array(8);
    var T = new Int32Array(8);
    var k;

    for (var block = 1; block <= blocks; block++) {
      var msg = new Uint8Array(s.length + 4);
      msg.set(s);
      msg[s.length] = (block >>> 24) & 0xff;
      msg[s.length + 1] = (block >>> 16) & 0xff;
      msg[s.length + 2] = (block >>> 8) & 0xff;
      msg[s.length + 3] = block & 0xff;

      var u1 = hmacWords_(states, msg);
      for (k = 0; k < 8; k++) { U[k] = u1[k]; T[k] = u1[k]; }

      for (var it = 1; it < iterations; it++) {
        // Inner: H(ipad-state || U), where U is 32 bytes -> one padded block.
        H.set(states.inner);
        for (k = 0; k < 8; k++) W[k] = U[k];
        W[8] = 0x80000000;
        W[9] = 0; W[10] = 0; W[11] = 0; W[12] = 0; W[13] = 0; W[14] = 0;
        W[15] = 768; // (64 + 32) * 8 bits
        compress_(H, W);
        // Outer: H(opad-state || innerHash).
        for (k = 0; k < 8; k++) W[k] = H[k];
        W[8] = 0x80000000;
        W[9] = 0; W[10] = 0; W[11] = 0; W[12] = 0; W[13] = 0; W[14] = 0;
        W[15] = 768;
        H.set(states.outer);
        compress_(H, W);
        for (k = 0; k < 8; k++) { U[k] = H[k]; T[k] ^= H[k]; }
      }

      var offset = (block - 1) * 32;
      wordsToBytes_(T, out, offset, Math.min(32, dkLen - offset));
    }
    return out;
  }

  // ---------- helpers ----------

  function validate_(iterations, dkLen) {
    if (!(iterations >= 1) || Math.floor(iterations) !== iterations) {
      throw new Error('PBKDF2: iterations must be a positive integer');
    }
    if (!(dkLen >= 1 && dkLen <= 1024) || Math.floor(dkLen) !== dkLen) {
      throw new Error('PBKDF2: dkLen must be an integer in 1..1024');
    }
  }

  function toU8_(bytes) {
    if (bytes instanceof Uint8Array) return bytes;
    var out = new Uint8Array(bytes.length);
    for (var i = 0; i < bytes.length; i++) out[i] = bytes[i] & 0xff;
    return out;
  }


  /** UTF-8 encode a JS string (handles surrogate pairs, e.g. emoji). */
  function utf8(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        var c2 = str.charCodeAt(i + 1);
        if (c2 >= 0xdc00 && c2 <= 0xdfff) {
          c = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
          i++;
        }
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return new Uint8Array(out);
  }

  function toHex(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += ((bytes[i] & 0xff) + 0x100).toString(16).slice(1);
    return s;
  }

  function fromHex(hex) {
    if (hex.length % 2) throw new Error('fromHex: odd length');
    var out = new Uint8Array(hex.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }

  /** Constant-time comparison of two byte arrays (or two hex strings). */
  function timingSafeEqual(a, b) {
    if (a.length !== b.length) return false;
    var diff = 0;
    for (var i = 0; i < a.length; i++) {
      var x = typeof a === 'string' ? a.charCodeAt(i) : a[i];
      var y = typeof b === 'string' ? b.charCodeAt(i) : b[i];
      diff |= x ^ y;
    }
    return diff === 0;
  }

  return {
    deriveJs: deriveJs,
    hmacSha256: hmacSha256,
    sha256: sha256,
    utf8: utf8,
    toHex: toHex,
    fromHex: fromHex,
    timingSafeEqual: timingSafeEqual
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Pbkdf2;
}
