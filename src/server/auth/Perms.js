/**
 * Permission model (pure). A user's permissions are a map { key: level }.
 * Admin role implicitly has everything, including admin-only areas.
 */
var Perms = (function () {
  'use strict';

  // Resolved lazily: Apps Script does not guarantee file load order.
  function C_() { return typeof Config !== 'undefined' ? Config : require('../core/Config.js'); }
  var DEFS_ = null;
  function defs() {
    if (!DEFS_) { DEFS_ = {}; C_().PERMISSIONS.forEach(function (d) { DEFS_[d.key] = d; }); }
    return DEFS_;
  }

  /**
   * Clean a requested permission map:
   *  - drop unknown keys and invalid levels
   *  - granting anything that depends on a view also grants that view
   */
  function normalize(input) {
    var out = {};
    if (!input || typeof input !== 'object') return out;
    Object.keys(input).forEach(function (k) {
      var d = defs()[k];
      var lvl = input[k];
      if (!d || !lvl) return;
      if (d.levels.indexOf(lvl) < 0) return;
      out[k] = lvl;
    });
    Object.keys(out).forEach(function (k) {
      var req = defs()[k].requires;
      if (req && !out[req]) out[req] = 'YES';
    });
    return out;
  }

  /**
   * May this user perform `key`? For OWN/ALL permissions pass the record's
   * creator in `ownerId` (omit it to ask "any level at all?").
   */
  function can(user, perms, key, ownerId) {
    if (!user) return false;
    if (user.role === C_().ROLES.ADMIN) return true;
    var lvl = perms && perms[key];
    if (!lvl) return false;
    if (lvl === 'YES' || lvl === 'ALL') return true;
    if (lvl === 'OWN') return ownerId === undefined || ownerId === user.userId;
    return false;
  }

  function preset(name) {
    var p = C_().PRESETS[name];
    return p ? normalize(p.perms) : null;
  }

  /** Map -> rows for the Permissions table. */
  function toRows(userId, map, actorId, now) {
    return Object.keys(map).sort().map(function (k) {
      return { UserID: userId, PermissionKey: k, Level: map[k], UpdatedBy: actorId, UpdatedAt: now };
    });
  }

  return { normalize: normalize, can: can, preset: preset, toRows: toRows, defs: defs };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Perms;
}
