/**
 * AppError: an expected, user-presentable error with a stable code.
 * Anything that is NOT an AppError is treated as unexpected (ERR-SYS-001)
 * and its technical details are logged, never shown to the user.
 */
function AppError(code, params, details) {
  // Reachable from google.script.run like any top-level function: make a bare call inert.
  if (!(this instanceof AppError)) return null;
  this.name = 'AppError';
  this.code = code;
  this.params = params || {};
  this.details = details || null;
  this.message = (typeof Messages !== 'undefined' ? Messages : require('./Messages.js')).format(code, params);
  this.stack = new Error(this.message).stack;
}
AppError.prototype = Object.create(Error.prototype);
AppError.prototype.constructor = AppError;

var Errors = (function () {
  'use strict';

  function isAppError(e) {
    return !!e && e.name === 'AppError' && typeof e.code === 'string';
  }

  /** Convert any thrown value into a safe {code, message} for the client. */
  function toClient(e) {
    // Technical details of system errors (e.g. schema mismatch) stay in the server log.
    if (isAppError(e)) {
      var out = { code: e.code, message: e.message };
      if (e.details && !/^ERR-SYS-/.test(e.code)) out.details = e.details;
      return out;
    }
    var M = typeof Messages !== 'undefined' ? Messages : require('./Messages.js');
    return { code: 'ERR-SYS-001', message: M.format('ERR-SYS-001') };
  }

  return { isAppError: isAppError, toClient: toClient };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { AppError: AppError, Errors: Errors };
}
