/**
 * Catalog rules (pure, Node-testable): duplicate/similar detection for items
 * and sizes, stock status, and the "locked after first transaction" rule.
 *
 * Items passed in are plain objects:
 *   { ItemID, Name, Category, Aliases, Status }
 * Sizes: { SizeID, GroupID, Label, Aliases, Status }
 */
var CatalogLogic = (function () {
  'use strict';

  function T_() { return typeof Text !== 'undefined' ? Text : require('../core/Text.js'); }

  /** All comparison keys of a record: its name plus its aliases. */
  function keysOf_(name, aliases) {
    var T = T_();
    var out = [{ key: T.normalizeKey(name), value: name, isAlias: false }];
    T.splitAliases(aliases).forEach(function (a) { out.push({ key: T.normalizeKey(a), value: a, isAlias: true }); });
    return out.filter(function (k) { return k.key; });
  }

  /**
   * Hard duplicate check for an item name (+ its aliases) within a category.
   * Returns null or { code, params } with code ERR-ITM-DUP / ERR-ITM-ALIAS / ERR-ITM-ARCHIVED.
   */
  function itemConflict(candidate, items) {
    var mine = keysOf_(candidate.Name, candidate.Aliases);
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.ItemID === candidate.ItemID || it.Category !== candidate.Category) continue;
      var theirs = keysOf_(it.Name, it.Aliases);
      for (var a = 0; a < mine.length; a++) {
        for (var b = 0; b < theirs.length; b++) {
          if (mine[a].key !== theirs[b].key) continue;
          if (it.Status === 'ARCHIVED' && !theirs[b].isAlias && !mine[a].isAlias) {
            return { code: 'ERR-ITM-ARCHIVED', params: { name: it.Name }, itemId: it.ItemID };
          }
          if (!mine[a].isAlias && !theirs[b].isAlias) {
            return { code: 'ERR-ITM-DUP', params: { name: it.Name, category: categoryLabel(it.Category) }, itemId: it.ItemID };
          }
          return { code: 'ERR-ITM-ALIAS', params: { value: mine[a].value, name: it.Name }, itemId: it.ItemID };
        }
      }
    }
    return null;
  }

  /** Similar (not identical) names in the same category -> warning list. */
  function similarItems(candidate, items) {
    var T = T_();
    var out = [];
    items.forEach(function (it) {
      if (it.ItemID === candidate.ItemID || it.Category !== candidate.Category) return;
      var hit = keysOf_(it.Name, it.Aliases).some(function (k) { return T.isSimilar(candidate.Name, k.value); });
      if (hit) out.push({ itemId: it.ItemID, name: it.Name, archived: it.Status === 'ARCHIVED' });
    });
    return out;
  }

  /** Size label (+ aliases) must be unique within its group. */
  function sizeConflict(candidate, sizes) {
    var mine = keysOf_(candidate.Label, candidate.Aliases);
    for (var i = 0; i < sizes.length; i++) {
      var s = sizes[i];
      if (s.SizeID === candidate.SizeID || s.GroupID !== candidate.GroupID) continue;
      var theirs = keysOf_(s.Label, s.Aliases);
      for (var a = 0; a < mine.length; a++) {
        for (var b = 0; b < theirs.length; b++) {
          if (mine[a].key !== theirs[b].key) continue;
          if (!mine[a].isAlias && !theirs[b].isAlias) return { code: 'ERR-SIZE-DUP', params: { label: s.Label } };
          return { code: 'ERR-SIZE-ALIAS', params: { label: mine[a].value, other: s.Label } };
        }
      }
    }
    return null;
  }

  /** Name uniqueness for simple lists (units, seasons, size groups). */
  function nameTaken(name, rows, idField, excludeId) {
    var k = T_().normalizeKey(name);
    return rows.some(function (r) { return r[idField] !== excludeId && T_().normalizeKey(r.Name) === k; });
  }

  // ------------------------------------------------------------ stock status

  /** Effective minimum for a SKU: its override if set, else the item's minimum. */
  function effectiveMin(itemMin, skuOverride) {
    if (skuOverride !== null && skuOverride !== undefined && skuOverride !== '') return Number(skuOverride);
    return Number(itemMin) || 0;
  }

  /**
   * OUT (0), LOW (0 < qty <= min), OK (qty > min). Approved definition (MIN-03).
   * NEW: zero stock on a SKU that never had any movement ("لم يُورَّد بعد"), so newly
   * added items are not flagged as run out. Pass `moved` = the SKU has a LastTxnDate.
   */
  function stockStatus(qty, min, moved) {
    qty = Number(qty) || 0;
    if (qty <= 0) return moved === false ? 'NEW' : 'OUT';
    if (qty <= (Number(min) || 0)) return 'LOW';
    return 'OK';
  }

  // ------------------------------------------------------------ locking rules

  /**
   * Which locked fields (category / unit / size group) may change?
   *  history: 'NONE' (never had a transaction) | 'CANCELLED_ONLY' | 'ACTIVE'
   * Returns null if allowed, else { code, params }.
   */
  function lockedFieldCheck(field, history, isAdmin) {
    if (history === 'NONE') return null;
    if (history === 'CANCELLED_ONLY') return isAdmin ? null : { code: 'ERR-ITM-ADMINONLY', params: { field: field } };
    return { code: 'ERR-ITM-LOCKED', params: { field: field } };
  }

  function categoryLabel(c) { return c === 'M' ? 'الذكور' : c === 'F' ? 'الإناث' : c; }

  /** Non-negative integer or null (empty). */
  function parseMin(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    if (!isFinite(n) || n < 0 || Math.floor(n) !== n) return NaN;
    return n;
  }

  return {
    itemConflict: itemConflict, similarItems: similarItems, sizeConflict: sizeConflict, nameTaken: nameTaken,
    effectiveMin: effectiveMin, stockStatus: stockStatus, lockedFieldCheck: lockedFieldCheck,
    categoryLabel: categoryLabel, parseMin: parseMin
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = CatalogLogic;
}
