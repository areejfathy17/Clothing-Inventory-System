/**
 * Pure text helpers (no Apps Script calls).
 *  - normalizeKey: canonical form used to detect duplicate names/sizes
 *  - sanitizeCell: blocks spreadsheet formula injection
 *  - similarity:   bounded Levenshtein distance for "similar name" warnings
 */
var Text = (function () {
  'use strict';

  var TASHKEEL = /[ؐ-ًؚ-ٰٟۖ-ۭ]/g;
  var TATWEEL = /ـ/g;
  // Whitespace and separators ignored when comparing names ("تي-شيرت" == "تيشيرت").
  var SEPARATORS = /[\s​-‏‪-‮⁦-⁩\-_.,،؛;:\/\\()\[\]{}'"`«»]+/g;

  /** Canonical comparison key for names, aliases and size labels. */
  function normalizeKey(value) {
    if (value === null || value === undefined) return '';
    var s = String(value);
    s = s.replace(TASHKEEL, '').replace(TATWEEL, '');
    s = s.replace(/[أإآٱ]/g, 'ا') // أ إ آ ٱ -> ا
         .replace(/ى/g, 'ي')                     // ى -> ي
         .replace(/ة/g, 'ه')                     // ة -> ه
         .replace(/ؤ/g, 'و')                     // ؤ -> و
         .replace(/ئ/g, 'ي');                    // ئ -> ي
    s = s.replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
         .replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); });
    s = s.toLowerCase().replace(SEPARATORS, '');
    return s;
  }

  /** Trim and collapse internal whitespace for display values (does not change letters). */
  function cleanDisplay(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[​-‏‪-‮⁦-⁩]/g, '').replace(/\s+/g, ' ').trim();
  }

  /**
   * Formula-injection guard: a leading = + - @ (or tab/CR) would make Sheets
   * treat user text as a formula. Prefixing an apostrophe forces literal text;
   * Sheets strips the apostrophe when the value is read back.
   */
  function sanitizeCell(value) {
    if (typeof value !== 'string' || value === '') return value;
    return /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
  }

  /** Levenshtein distance, stopping early once it exceeds `max`. Returns max+1 if exceeded. */
  function distance(a, b, max) {
    a = String(a); b = String(b);
    if (max === undefined) max = Math.max(a.length, b.length);
    if (Math.abs(a.length - b.length) > max) return max + 1;
    var prev = new Array(b.length + 1), cur = new Array(b.length + 1), i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur[0] = i;
      var rowMin = cur[0];
      for (j = 1; j <= b.length; j++) {
        var cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        if (cur[j] < rowMin) rowMin = cur[j];
      }
      if (rowMin > max) return max + 1;
      var t = prev; prev = cur; cur = t;
    }
    return prev[b.length] > max ? max + 1 : prev[b.length];
  }

  /**
   * Are two names "similar" (warning, not a block)?
   * Compares normalized keys: containment, or edit distance 1 (short) / 2 (longer).
   */
  function isSimilar(a, b) {
    var ka = normalizeKey(a), kb = normalizeKey(b);
    if (!ka || !kb || ka === kb) return false;
    if (ka.length >= 3 && kb.length >= 3 && (ka.indexOf(kb) >= 0 || kb.indexOf(ka) >= 0)) return true;
    var limit = Math.min(ka.length, kb.length) <= 5 ? 1 : 2;
    return distance(ka, kb, limit) <= limit;
  }

  /** Split an aliases string ("XXL، 2XL; xx") into clean display values. */
  function splitAliases(value) {
    if (!value) return [];
    return String(value).split(/[,،;؛\n]+/).map(cleanDisplay).filter(function (x) { return x; });
  }

  return {
    normalizeKey: normalizeKey,
    cleanDisplay: cleanDisplay,
    sanitizeCell: sanitizeCell,
    distance: distance,
    isSimilar: isSimilar,
    splitAliases: splitAliases
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Text;
}
