/**
 * Transaction rules (pure, unit-tested): line validation, quantities, dates,
 * balance updates. No sheet access here; Txn.js does the I/O.
 *
 * A line is one SKU (item x size): { itemId, sizeId, qty }. sizeId is '' for
 * an item without sizes.
 */
var TxnLogic = (function () {
  'use strict';

  var ACTIVE = 'ACTIVE';

  /** Positive whole number, or NaN. Accepts 12 and "12"; refuses 0, -1, 1.5, "1e3", "". */
  function parseQty(v) {
    if (typeof v === 'number') return v >= 1 && Math.floor(v) === v && v <= 1e7 ? v : NaN;
    var s = String(v === undefined || v === null ? '' : v).trim();
    if (!/^\d{1,8}$/.test(s)) return NaN;
    var n = Number(s);
    return n >= 1 ? n : NaN;
  }

  /** '«تيشيرت»' or '«تيشيرت» مقاس XL' — how a line is named in messages. */
  function lineName(name, label) {
    return '«' + name + '»' + (label ? ' مقاس ' + label : '');
  }

  /**
   * Index the catalog rows needed to resolve lines.
   * rows: { items: Items[], skus: ItemSizes[], sizes: Sizes[], groups: SizeGroups[] }
   */
  function indexCatalog(rows) {
    var items = {}, sizes = {}, groups = {}, skuByKey = {};
    rows.items.forEach(function (it) { items[it.ItemID] = it; });
    rows.sizes.forEach(function (z) { sizes[z.SizeID] = z; });
    rows.groups.forEach(function (g) { groups[g.GroupID] = g; });
    rows.skus.forEach(function (k) { skuByKey[k.ItemID + '|' + (k.SizeID || '')] = k; });
    return { items: items, sizes: sizes, groups: groups, skuByKey: skuByKey };
  }

  /**
   * Validate raw lines against the catalog. Returns ALL problems at once.
   * opts: { maxLines, largeQty }
   * -> { lines: [{ skuId, itemId, sizeId, qty, unitId, category, name, label }],
   *      errors: [{ index, itemId, sizeId, code, params }],
   *      large:  [{ index, itemId, sizeId, qty, what }],
   *      fatal:  null | { code, params } }   (fatal: no line-level detail makes sense)
   */
  function validateLines(raw, cat, opts) {
    opts = opts || {};
    var out = { lines: [], errors: [], large: [], fatal: null };
    if (!Array.isArray(raw) || !raw.length) { out.fatal = { code: 'ERR-TXN-EMPTY' }; return out; }
    if (opts.maxLines && raw.length > opts.maxLines) { out.fatal = { code: 'ERR-TXN-MAXLINES', params: { max: opts.maxLines } }; return out; }
    var seen = {};
    raw.forEach(function (l, index) {
      l = l || {};
      var itemId = String(l.itemId || ''), sizeId = String(l.sizeId || '');
      function err(code, what) { out.errors.push({ index: index, itemId: itemId, sizeId: sizeId, code: code, params: { what: what } }); }
      var it = cat.items[itemId];
      if (!it || it.Status !== ACTIVE) { err('ERR-TXN-ITEM', '«' + (it ? it.Name : itemId || '?') + '»'); return; }
      var g = cat.groups[it.SizeGroupID];
      var noSize = !!(g && g.IsSystem);
      var z = sizeId ? cat.sizes[sizeId] : null;
      var label = z ? z.Label : '';
      var what = lineName(it.Name, label);
      if (!noSize && !sizeId) { err('ERR-TXN-SIZEREQ', lineName(it.Name, '')); return; }
      if (noSize && sizeId) { err('ERR-TXN-SIZE', what); return; }
      var sku = cat.skuByKey[itemId + '|' + sizeId];
      if (!sku || sku.Status !== ACTIVE || (z && z.Status !== ACTIVE)) { err('ERR-TXN-SIZE', what); return; }
      if (seen[sku.SkuID]) { err('ERR-TXN-DUP', what); return; }
      seen[sku.SkuID] = true;
      var qty = parseQty(l.qty);
      if (qty !== qty) { err('ERR-TXN-QTY', what); return; } // NaN
      if (opts.largeQty && qty > opts.largeQty) out.large.push({ index: index, itemId: itemId, sizeId: sizeId, qty: qty, what: what });
      out.lines.push({ skuId: sku.SkuID, itemId: itemId, sizeId: sizeId, qty: qty, unitId: it.UnitID,
                       category: it.Category, name: it.Name, label: label });
    });
    return out;
  }

  /**
   * Business-date check. -> null | error code.
   * Future dates are never allowed; a past date needs the "txn.backdate" permission.
   */
  function checkDate(date, today, canBackdate, isIso) {
    if (!isIso(date)) return 'ERR-TXN-DATE';
    if (date > today) return 'ERR-TXN-FUTURE';
    if (date < today && !canBackdate) return 'ERR-TXN-BACKDATE';
    return null;
  }

  /** { unitId: totalQty } over the lines (never summed across units). */
  function totalsByUnit(lines) {
    var t = {};
    lines.forEach(function (l) { t[l.unitId] = (t[l.unitId] || 0) + l.qty; });
    return t;
  }

  /**
   * New balance values after applying lines with `direction` (+1 IN, -1 OUT)
   * on `date`. balances: { skuId: { Qty, LastTxnDate } } -> { skuId: { Qty, LastTxnDate } }
   * LastTxnDate keeps the LATEST business date (a back-dated line does not move it back).
   */
  function applyLines(balances, lines, direction, date) {
    var next = {};
    lines.forEach(function (l) {
      var b = next[l.skuId] || balances[l.skuId] || { Qty: 0, LastTxnDate: '' };
      var last = b.LastTxnDate || '';
      next[l.skuId] = { Qty: (Number(b.Qty) || 0) + direction * l.qty, LastTxnDate: date > last ? date : last };
    });
    return next;
  }

  /**
   * Chronological stock check (end-of-day balances). `lines` = the ACTIVE movements
   * as they would be AFTER the change: [{ skuId, qty, direction, date }].
   * Returns { skuId: firstDate } for each SKU in `skus` whose balance would be
   * negative on some date >= fromDate (earlier dates are not affected by the change).
   * Used to refuse cancelling an IN whose stock was already issued, and (Stage 5)
   * a back-dated OUT that would have issued stock that did not exist yet.
   */
  function firstNegative(lines, skus, fromDate) {
    var want = {}, net = {};
    skus.forEach(function (s) { want[s] = true; net[s] = {}; });
    lines.forEach(function (l) {
      if (!want[l.skuId]) return;
      var d = net[l.skuId];
      d[l.date] = (d[l.date] || 0) + l.direction * (Number(l.qty) || 0);
    });
    var out = {};
    skus.forEach(function (s) {
      var cum = 0;
      Object.keys(net[s]).sort().some(function (date) {
        cum += net[s][date];
        if (date >= fromDate && cum < 0) { out[s] = date; return true; }
        return false;
      });
    });
    return out;
  }

  /**
   * OUT lines asking for more than the current balance.
   * balances: { skuId: qty } -> [{ index, available }]
   */
  function shortages(lines, balances) {
    var out = [];
    lines.forEach(function (l, i) {
      var available = Number(balances[l.skuId]) || 0;
      if (l.qty > available) out.push({ index: i, available: Math.max(available, 0) });
    });
    return out;
  }

  /**
   * Filter transaction headers for the IN/OUT lists (Stage 6).
   * f: { q, from, to, by, showCancelled }  — q matches the number, a note, or any item in it.
   * itemKeys: { txnNo: ['normalized item name', 'normalized alias', ...] }
   * norm: the text normalizer (Text.normalizeKey). Returns newest first.
   */
  function filterHeaders(headers, itemKeys, f, norm) {
    f = f || {};
    var q = f.q ? norm(f.q) : '';
    var qNo = f.q ? String(f.q).trim().toUpperCase() : '';
    return headers.filter(function (h) {
      if (!f.showCancelled && h.Status !== 'ACTIVE') return false;
      if (f.from && h.TxnDate < f.from) return false;
      if (f.to && h.TxnDate > f.to) return false;
      if (f.by && h.CreatedBy !== f.by) return false;
      if (!q) return true;
      if (String(h.TxnNo).toUpperCase().indexOf(qNo) >= 0) return true;
      if (h.Notes && norm(h.Notes).indexOf(q) >= 0) return true;
      return (itemKeys[h.TxnNo] || []).some(function (k) { return k.indexOf(q) >= 0; });
    }).sort(function (a, b) { return a.TxnNo < b.TxnNo ? 1 : a.TxnNo > b.TxnNo ? -1 : 0; });
  }

  /**
   * Item history (Stage 6): movements in business order, oldest first (date, then
   * registration time, then line number). lines: [{ date, createdAt, lineNo }] -> new array.
   */
  function sortMovements(lines) {
    return lines.slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      var ta = a.createdAt ? new Date(a.createdAt).getTime() : 0, tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      if (ta !== tb) return ta - tb;
      return (a.lineNo || 0) - (b.lineNo || 0);
    });
  }

  /**
   * «فحص سلامة الأرصدة» (Stage 7): each recorded balance against the balance the
   * ACTIVE movements give, plus transactions whose rows disagree.
   * in: { balances: [{ SkuID, Qty }], lines: [{ TxnNo, SkuID, Qty, Direction, Status }],
   *       headers: [{ TxnNo, Status, LineCount }] }
   * -> { checked, balances: [{ skuId, recorded, expected }], txns: [{ txnNo, reason }] }
   *    recorded = null: movements exist but the balance row is missing.
   *    reason: NO_HEADER (rows without a transaction), STATUS (rows not in the
   *    transaction's state), COUNT (row count differs from the transaction's).
   */
  function reconcile(d) {
    var expected = {}, recorded = {}, byTxn = {};
    d.balances.forEach(function (b) { recorded[b.SkuID] = Number(b.Qty) || 0; });
    d.lines.forEach(function (l) {
      (byTxn[l.TxnNo] = byTxn[l.TxnNo] || []).push(l);
      if (l.Status !== 'ACTIVE') return;
      expected[l.SkuID] = (expected[l.SkuID] || 0) + Number(l.Direction) * (Number(l.Qty) || 0);
    });
    var skus = {};
    Object.keys(recorded).concat(Object.keys(expected)).forEach(function (k) { skus[k] = true; });
    var bad = Object.keys(skus).sort().filter(function (k) {
      return !recorded.hasOwnProperty(k) || recorded[k] !== (expected[k] || 0) || recorded[k] < 0;
    }).map(function (k) {
      return { skuId: k, recorded: recorded.hasOwnProperty(k) ? recorded[k] : null, expected: expected[k] || 0 };
    });
    var headers = {}, txns = [];
    d.headers.forEach(function (h) { headers[h.TxnNo] = h; });
    Object.keys(byTxn).sort().forEach(function (no) {
      var h = headers[no], rows = byTxn[no];
      if (!h) txns.push({ txnNo: no, reason: 'NO_HEADER' });
      else if (rows.some(function (l) { return l.Status !== h.Status; })) txns.push({ txnNo: no, reason: 'STATUS' });
      else if (Number(h.LineCount) !== rows.length) txns.push({ txnNo: no, reason: 'COUNT' });
    });
    d.headers.forEach(function (h) { if (!byTxn[h.TxnNo]) txns.push({ txnNo: h.TxnNo, reason: 'COUNT' }); });
    return { checked: Object.keys(skus).length, balances: bad, txns: txns };
  }

  /**
   * Lists without a search (speed, level 1b): how many rows from the END of the lines
   * sheet to read for the transactions on screen. Their lines are recent, so twice
   * what they hold plus 100 covers the lines of other transactions saved meanwhile.
   */
  function tailWindow(slice) {
    var need = slice.reduce(function (s, h) { return s + (Number(h.LineCount) || 0); }, 0);
    return need ? need * 2 + 100 : 0;
  }

  /** True when every transaction of `slice` has all its lines (LineCount) in `lines`. */
  function linesComplete(lines, slice) {
    var got = {};
    lines.forEach(function (l) { got[l.TxnNo] = (got[l.TxnNo] || 0) + 1; });
    return slice.every(function (h) { return (got[h.TxnNo] || 0) === (Number(h.LineCount) || 0); });
  }

  /** Cancel reason: trimmed, required, at most 500 characters. -> text | null */
  function cleanReason(v) {
    var s = String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim();
    return s.length >= 3 && s.length <= 500 ? s : null;
  }

  return {
    parseQty: parseQty, lineName: lineName, indexCatalog: indexCatalog, validateLines: validateLines,
    checkDate: checkDate, totalsByUnit: totalsByUnit, applyLines: applyLines, firstNegative: firstNegative, shortages: shortages,
    filterHeaders: filterHeaders, sortMovements: sortMovements, reconcile: reconcile, tailWindow: tailWindow, linesComplete: linesComplete,
    cleanReason: cleanReason
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = TxnLogic;
}
