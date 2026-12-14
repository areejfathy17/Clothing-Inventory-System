/**
 * Date helpers. Business dates are ISO strings "YYYY-MM-DD" (Riyadh calendar day).
 * Only todayIso()/nowTs() touch Apps Script; everything else is pure.
 */
var Dates = (function () {
  'use strict';

  var ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

  function isIso(s) {
    if (typeof s !== 'string') return false;
    var m = ISO.exec(s);
    if (!m) return false;
    var y = +m[1], mo = +m[2], d = +m[3];
    if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1) return false;
    var dim = [31, (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return d <= dim[mo - 1];
  }

  /** Today's date in Riyadh as "YYYY-MM-DD". `tz` and `now` are injectable for tests. */
  function todayIso(now, tz) {
    var d = now || new Date();
    if (typeof Utilities !== 'undefined') {
      return Utilities.formatDate(d, tz || 'Asia/Riyadh', 'yyyy-MM-dd');
    }
    // Node fallback (tests): use Intl with the requested timezone.
    var parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(d);
    return parts; // en-CA formats as YYYY-MM-DD
  }

  /** -1, 0, 1 comparison of two ISO dates (string order == date order). */
  function compare(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  function isFuture(iso, today) {
    return compare(iso, today) > 0;
  }

  /** "2026-11-29" -> "29/11/2026" (display format used in Saudi Arabia). */
  function toDmy(iso) {
    var m = ISO.exec(iso || '');
    return m ? m[3] + '/' + m[2] + '/' + m[1] : '';
  }

  function yearOf(iso) {
    return +String(iso).slice(0, 4);
  }

  /** "2026-11-29" -> "2026-11" */
  function yearMonth(iso) {
    return String(iso).slice(0, 7);
  }

  return {
    isIso: isIso,
    todayIso: todayIso,
    compare: compare,
    isFuture: isFuture,
    toDmy: toDmy,
    yearOf: yearOf,
    yearMonth: yearMonth
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Dates;
}
