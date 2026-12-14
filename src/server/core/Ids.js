/**
 * Pure ID formatting. Sequence numbers come from Counters (inside the lock).
 */
var Ids = (function () {
  'use strict';

  function pad(n, width) {
    var s = String(n);
    while (s.length < width) s = '0' + s;
    return s;
  }

  /** ("IN", 2026, 123) -> "IN-2026-000123" */
  function txnNo(type, year, seq) {
    if (type !== 'IN' && type !== 'OUT') throw new Error('Ids.txnNo: invalid type ' + type);
    if (!(seq >= 1) || Math.floor(seq) !== seq) throw new Error('Ids.txnNo: invalid sequence');
    return type + '-' + year + '-' + pad(seq, 6);
  }

  /** Counter key for transaction numbers, reset per year and type. */
  function txnCounterKey(type, year) {
    return 'TXN:' + type + ':' + year;
  }

  /** ("ITM", 7, 4) -> "ITM-0007" */
  function code(prefix, seq, width) {
    if (!(seq >= 1) || Math.floor(seq) !== seq) throw new Error('Ids.code: invalid sequence');
    return prefix + '-' + pad(seq, width || 4);
  }

  return { pad: pad, txnNo: txnNo, txnCounterKey: txnCounterKey, code: code };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Ids;
}
