/**
 * Retry of transient Google service errors: Sheets ("Service Spreadsheets failed
 * while accessing document…" / «حدث خطأ أثناء وصول خدمة جداول البيانات…») and
 * LockService ("We're sorry, a server error occurred. Please wait a bit and try again."
 * / «عذرًا، حدث خطأ في الخادم. يُرجى الانتظار قليلاً والمحاولة مرة أخرى.»).
 *
 * ONLY for idempotent operations: writing the same values to the same range,
 * reading, or flushing. Never wrap row insertion/deletion (a repeat would
 * insert/delete again).
 */
var Retry = (function () {
  'use strict';

  var DELAYS_MS = [500, 1000];   // 2 retries after the first attempt

  var TRANSIENT = /(Service Spreadsheets|خدمة جداول البيانات|Service error|Internal error|server error occurred|timed out|timeout|انتهت المهلة|خطأ داخلي|خطأ في الخادم|Please try again|try again|المحاولة مرة أخرى|حاول مرة أخرى)/i;

  /** True for errors worth retrying: not our own AppError, message looks like a service hiccup. */
  function isTransient(e) {
    if (!e || e.code) return false; // AppError (business rule) or similar: never retried
    return TRANSIENT.test(String(e.message || e));
  }

  function sleep_(ms) { Utilities.sleep(ms); }

  /**
   * run(fn, opts) -> fn's result. opts: { label, sleep(ms), log(msg) } (sleep/log injectable for tests).
   * The final error is re-thrown unchanged.
   */
  function run(fn, opts) {
    opts = opts || {};
    var sleep = opts.sleep || sleep_;
    var log = opts.log || function (m) { console.warn(m); };
    for (var attempt = 0; ; attempt++) {
      try {
        return fn();
      } catch (e) {
        if (attempt >= DELAYS_MS.length || !isTransient(e)) throw e;
        log('retry ' + (attempt + 1) + '/' + DELAYS_MS.length + ' [' + (opts.label || 'sheets') + ']: ' + (e && e.message));
        sleep(DELAYS_MS[attempt]);
      }
    }
  }

  return { run: run, isTransient: isTransient, DELAYS_MS: DELAYS_MS };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Retry;
}
