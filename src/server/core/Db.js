/**
 * Data Access Layer — the ONLY module that reads or writes sheets.
 *
 * - Columns are addressed by header name; the header row is verified against
 *   Config.SCHEMA before any access (a mismatch stops the operation).
 * - Batch reads/writes only (one getValues/setValues per call).
 * - Every text value passes the formula-injection guard and length limits.
 * - Text columns are formatted as plain text so values like "11-12" are
 *   never auto-converted to dates.
 * - Transient Sheets service errors are retried (Retry.run): every read in
 *   full, and only the idempotent steps of writes (same values to the same
 *   range); never row insertion/deletion.
 */
var Db = (function () {
  'use strict';

  var INITIAL_ROWS = 100;   // data rows created with a new table
  var GROW_BY = 500;        // rows added when a table runs out of space

  var aliases = {};         // logical table -> physical sheet (used by self-tests)
  var extraSchemas = {};    // schemas registered at runtime (self-tests only)
  var sheetCache = {};      // per-execution cache: physical name -> Sheet

  // ------------------------------------------------------------ schema / sheets

  function schemaOf_(table) {
    var s = extraSchemas[table] || Config.SCHEMA[table];
    if (!s) throw new Error('Db: unknown table ' + table);
    return s;
  }

  function physical_(table) {
    return aliases[table] || table;
  }

  function ss_() {
    return SpreadsheetApp.getActiveSpreadsheet();
  }

  function exists(table) {
    return !!ss_().getSheetByName(physical_(table));
  }

  // Tables whose header has been verified recently (shared across executions via CacheService).
  var verifiedMemo = null;
  function verifiedKey_() { return 'schema-ok:v' + Config.SCHEMA_VERSION; }
  function verifiedMap_() {
    if (!verifiedMemo) verifiedMemo = (Config.PERF.schemaCache && Cache.get(verifiedKey_())) || {};
    return verifiedMemo;
  }
  function markVerified_(name) {
    var m = verifiedMap_();
    if (m[name]) return;
    m[name] = 1;
    if (Config.PERF.schemaCache) Cache.put(verifiedKey_(), m, 21600);
  }

  function sheet_(table) {
    var name = physical_(table);
    if (sheetCache[name]) return sheetCache[name];
    var sh = Prof.track('Db.getSheet', function () { return ss_().getSheetByName(name); });
    if (!sh) throw new AppError('ERR-SYS-NOTABLE', { table: name });
    // The header is verified once and remembered for 6 h (data sheets are protected
    // from manual edits; setupDatabase and the integrity check always re-verify).
    if (!(Config.PERF.schemaCache && verifiedMap_()[name])) {
      Prof.track('Db.verifyHeader', function () { verify_(table, sh); });
      markVerified_(name);
    }
    sheetCache[name] = sh;
    return sh;
  }

  /** Header row must match the schema exactly (names and order). */
  function verify_(table, sh) {
    var cols = schemaOf_(table).columns;
    var lastCol = Math.max(sh.getLastColumn(), 1);
    var header = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    var expected = cols.map(function (c) { return c.name; });
    var actual = header.map(String);
    while (actual.length > expected.length && actual[actual.length - 1] === '') actual.pop();
    if (actual.join('|') !== expected.join('|')) {
      throw new AppError('ERR-SYS-SCHEMA', { table: physical_(table) },
        { expected: expected, actual: actual });
    }
  }

  /** Explicit verification (setup, integrity check): always reads the header. */
  function verify(table) {
    verify_(table, ss_().getSheetByName(physical_(table)));
    markVerified_(physical_(table));
  }

  function columns_(table) {
    return schemaOf_(table).columns;
  }

  function formatFor_(type) {
    if (type === 'text' || type === 'json') return '@';
    if (type === 'ts') return 'yyyy-mm-dd hh:mm:ss';
    return null;
  }

  function applyFormats_(sh, cols, startRow, numRows) {
    cols.forEach(function (c, i) {
      var f = formatFor_(c.type);
      if (f) sh.getRange(startRow, i + 1, numRows, 1).setNumberFormat(f);
    });
  }

  /** Create a table sheet with header, formats and a compact footprint. */
  function createTable(table) {
    var name = physical_(table);
    var cols = columns_(table);
    var sh = ss_().insertSheet(name);
    // Trim to the schema's columns and a small number of rows (cells count toward the 10M limit).
    if (sh.getMaxColumns() > cols.length) sh.deleteColumns(cols.length + 1, sh.getMaxColumns() - cols.length);
    var wantRows = INITIAL_ROWS + 1;
    if (sh.getMaxRows() > wantRows) sh.deleteRows(wantRows + 1, sh.getMaxRows() - wantRows);
    sh.getRange(1, 1, 1, cols.length)
      .setValues([cols.map(function (c) { return c.name; })])
      .setFontWeight('bold')
      .setBackground('#eef2f7')
      .setNumberFormat('@')
      // Arabic meaning as a hover note; notes are never read by the code.
      .setNotes([cols.map(function (c) { return (Config.COLUMN_AR && Config.COLUMN_AR[c.name]) || ''; })]);
    sh.setFrozenRows(1);
    applyFormats_(sh, cols, 2, INITIAL_ROWS);
    sheetCache[name] = sh;
    markVerified_(name);
    return sh;
  }

  function ensureRows_(sh, cols, neededLastRow) {
    var max = sh.getMaxRows();
    if (neededLastRow <= max) return;
    var add = Math.max(neededLastRow - max, GROW_BY);
    sh.insertRowsAfter(max, add);
    applyFormats_(sh, cols, max + 1, add);
  }

  // ------------------------------------------------------------ conversions

  function toCell_(col, v) {
    if (v === undefined || v === null || v === '') return '';
    switch (col.type) {
      case 'text': {
        var s = String(v);
        if (col.max && s.length > col.max) {
          throw new AppError('ERR-VAL-LENGTH', { field: col.name, max: col.max });
        }
        return Text.sanitizeCell(s);
      }
      case 'num': {
        var n = Number(v);
        if (!isFinite(n)) throw new AppError('ERR-VAL-TYPE', { field: col.name });
        return n;
      }
      case 'bool':
        return v === true || v === 'TRUE' || v === 'true';
      case 'ts': {
        var d = v instanceof Date ? v : new Date(v);
        if (isNaN(d.getTime())) throw new AppError('ERR-VAL-TYPE', { field: col.name });
        return d;
      }
      case 'json': {
        var j = typeof v === 'string' ? v : JSON.stringify(v);
        if (j.length > 49000) throw new AppError('ERR-VAL-LENGTH', { field: col.name, max: 49000 });
        return j;
      }
      default:
        throw new Error('Db: unknown column type ' + col.type);
    }
  }

  function fromCell_(col, v) {
    var empty = v === '' || v === null || v === undefined;
    switch (col.type) {
      case 'text':
        if (empty) return '';
        return v instanceof Date ? Utilities.formatDate(v, Config.TZ, 'yyyy-MM-dd') : String(v);
      case 'num':
        return empty ? null : Number(v);
      case 'bool':
        return v === true || String(v).toUpperCase() === 'TRUE';
      case 'ts':
        if (empty) return null;
        return v instanceof Date ? v : new Date(v);
      case 'json':
        if (empty) return null;
        try { return JSON.parse(v); } catch (e) { return v; }
      default:
        return v;
    }
  }

  function rowToObj_(cols, row, rowIndex) {
    var o = { _row: rowIndex };
    for (var i = 0; i < cols.length; i++) o[cols[i].name] = fromCell_(cols[i], row[i]);
    return o;
  }

  function objToRow_(cols, obj) {
    return cols.map(function (c) { return toCell_(c, obj[c.name]); });
  }

  // ------------------------------------------------------------ reads

  function readAll(table) {
    var sh = sheet_(table), cols = columns_(table);
    if (Config.PERF.singleRead) {
      // One call instead of two (getLastRow + getRange). Short rows = trailing empty cells.
      var all = sh.getDataRange().getValues();
      var out = [];
      for (var r = 1; r < all.length; r++) out.push(rowToObj_(cols, all[r], r + 1));
      return out;
    }
    var n = sh.getLastRow() - 1;
    if (n <= 0) return [];
    var values = sh.getRange(2, 1, n, cols.length).getValues();
    return values.map(function (r, i) { return rowToObj_(cols, r, i + 2); });
  }

  /** The last `count` rows (most recent appends). */
  function readLast(table, count) {
    var sh = sheet_(table), cols = columns_(table);
    var last = sh.getLastRow();
    if (last < 2) return [];
    var start = Math.max(2, last - count + 1);
    var values = sh.getRange(start, 1, last - start + 1, cols.length).getValues();
    return values.map(function (r, i) { return rowToObj_(cols, r, start + i); });
  }

  /** Read only some columns (one contiguous block from the first to the last requested). */
  function readColumns(table, names) {
    var sh = sheet_(table), cols = columns_(table);
    var idx = names.map(function (n) {
      for (var i = 0; i < cols.length; i++) if (cols[i].name === n) return i;
      throw new Error('Db: unknown column ' + n + ' in ' + table);
    });
    var n = sh.getLastRow() - 1;
    if (n <= 0) return [];
    var lo = Math.min.apply(null, idx), hi = Math.max.apply(null, idx);
    var values = sh.getRange(2, lo + 1, n, hi - lo + 1).getValues();
    return values.map(function (r, k) {
      var o = { _row: k + 2 };
      idx.forEach(function (ci, j) { o[names[j]] = fromCell_(cols[ci], r[ci - lo]); });
      return o;
    });
  }

  /** One row by index (cheap single-row read). */
  function readRow(table, rowIndex) {
    var sh = sheet_(table), cols = columns_(table);
    if (!(rowIndex >= 2) || rowIndex > sh.getMaxRows()) return null;
    return rowToObj_(cols, sh.getRange(rowIndex, 1, 1, cols.length).getValues()[0], rowIndex);
  }

  /**
   * Rows whose `column` equals `value` exactly, located by the sheet's own search
   * (TextFinder) instead of reading the whole table, so the cost does not grow with
   * the table. The hits are read in one block when they are close together (the
   * lines of one transaction are appended together), else one row at a time.
   */
  function findRows(table, column, value) {
    var sh = sheet_(table), cols = columns_(table), ci = -1;
    for (var i = 0; i < cols.length; i++) if (cols[i].name === column) ci = i;
    if (ci < 0) throw new Error('Db: unknown column ' + column + ' in ' + table);
    var want = String(value === undefined || value === null ? '' : value);
    var n = sh.getLastRow() - 1;
    if (n <= 0 || !want) return [];
    var hits = sh.getRange(2, ci + 1, n, 1).createTextFinder(want).matchEntireCell(true).matchCase(true).findAll();
    if (!hits.length) return [];
    var rows = hits.map(function (r) { return r.getRow(); }).sort(function (a, b) { return a - b; });
    var lo = rows[0], hi = rows[rows.length - 1], out;
    if (hi - lo + 1 <= rows.length * 4 + 50) {
      out = sh.getRange(lo, 1, hi - lo + 1, cols.length).getValues().map(function (r, k) { return rowToObj_(cols, r, lo + k); });
    } else {
      out = rows.map(function (rw) { return rowToObj_(cols, sh.getRange(rw, 1, 1, cols.length).getValues()[0], rw); });
    }
    return out.filter(function (o) { return String(o[column]) === want; });
  }

  function findByKey(table, value) {
    var key = schemaOf_(table).key;
    if (!key) throw new Error('Db: table ' + table + ' has no primary key');
    var rows = readAll(table);
    for (var i = 0; i < rows.length; i++) if (rows[i][key] === value) return rows[i];
    return null;
  }

  function count(table) {
    return Math.max(sheet_(table).getLastRow() - 1, 0);
  }

  // ------------------------------------------------------------ writes

  /** Append objects as rows in ONE write. Returns the first row index written. */
  function append(table, objects) {
    if (!objects || !objects.length) return null;
    var sh = sheet_(table), cols = columns_(table);
    var rows = objects.map(function (o) { return objToRow_(cols, o); });
    var start = Retry.run(function () { return sh.getLastRow() + 1; }, { label: 'append ' + table });
    ensureRows_(sh, cols, start + rows.length - 1);
    Retry.run(function () { sh.getRange(start, 1, rows.length, cols.length).setValues(rows); }, { label: 'append ' + table });
    return start;
  }

  /** Overwrite a full row (object must carry _row). */
  function updateRow(table, obj) {
    if (!(obj && obj._row >= 2)) throw new Error('Db.updateRow: missing _row');
    var sh = sheet_(table), cols = columns_(table);
    var row = objToRow_(cols, obj);
    Retry.run(function () { sh.getRange(obj._row, 1, 1, cols.length).setValues([row]); }, { label: 'updateRow ' + table });
  }

  /** Update some cells of one row. Contiguous columns are written together. */
  function writeCells(table, rowIndex, partial) {
    if (!(rowIndex >= 2)) throw new Error('Db.writeCells: invalid row');
    var sh = sheet_(table), cols = columns_(table);
    var targets = [];
    cols.forEach(function (c, i) {
      if (Object.prototype.hasOwnProperty.call(partial, c.name)) targets.push({ i: i, v: toCell_(c, partial[c.name]) });
    });
    for (var k = 0; k < targets.length;) {
      var startI = targets[k].i, vals = [targets[k].v];
      while (k + 1 < targets.length && targets[k + 1].i === targets[k].i + 1) { vals.push(targets[k + 1].v); k++; }
      writeRange_(sh, rowIndex, startI + 1, vals, table);
      k++;
    }
  }

  function writeRange_(sh, row, col, vals, table) {
    Retry.run(function () { sh.getRange(row, col, 1, vals.length).setValues([vals]); }, { label: 'writeCells ' + table });
  }

  /**
   * Write some CONTIGUOUS columns for every row between the first and the last
   * row of `changed`, in ONE call (e.g. 100 balance updates = 1 write instead of 100).
   * `all` must be the table rows read inside the same lock (rows in the span that
   * did not change are written back unchanged). Idempotent, so it is retried.
   */
  function writeSpan(table, all, changed, fields) {
    if (!changed || !changed.length) return;
    var sh = sheet_(table), cols = columns_(table);
    var idx = fields.map(function (n) {
      for (var i = 0; i < cols.length; i++) if (cols[i].name === n) return i;
      throw new Error('Db.writeSpan: unknown column ' + n + ' in ' + table);
    });
    for (var k = 1; k < idx.length; k++) if (idx[k] !== idx[k - 1] + 1) throw new Error('Db.writeSpan: columns must be contiguous');
    var lo = Infinity, hi = -Infinity;
    changed.forEach(function (r) { lo = Math.min(lo, r._row); hi = Math.max(hi, r._row); });
    if (!(lo >= 2)) throw new Error('Db.writeSpan: invalid row');
    var byRow = {};
    all.forEach(function (r) { byRow[r._row] = r; });
    changed.forEach(function (r) { byRow[r._row] = r; });
    var values = [];
    for (var r = lo; r <= hi; r++) {
      var o = byRow[r];
      if (!o) throw new Error('Db.writeSpan: row ' + r + ' of ' + table + ' was not read');
      values.push(idx.map(function (ci) { return toCell_(cols[ci], o[cols[ci].name]); }));
    }
    Retry.run(function () { sh.getRange(lo, idx[0] + 1, values.length, idx.length).setValues(values); }, { label: 'writeSpan ' + table });
  }

  /**
   * Rewrite ALL data rows of a SMALL table (Permissions, Sessions) in one go.
   * Only for technical/config tables whose history is kept in the audit log.
   */
  function replaceAll(table, objects) {
    var sh = sheet_(table), cols = columns_(table);
    var label = { label: 'replaceAll ' + table };
    var last = Retry.run(function () { return sh.getLastRow(); }, label);
    if (last >= 2) Retry.run(function () { sh.getRange(2, 1, last - 1, cols.length).clearContent(); }, label);
    if (!objects || !objects.length) return;
    var rows = objects.map(function (o) { return objToRow_(cols, o); });
    ensureRows_(sh, cols, rows.length + 1);
    Retry.run(function () { sh.getRange(2, 1, rows.length, cols.length).setValues(rows); }, label);
  }

  /**
   * Physically delete rows (lock must be held). Contiguous rows are removed in
   * one call, bottom-up so earlier indices stay valid. Used ONLY by the "smart
   * delete" of records that never had any history.
   */
  function deleteRows(table, rowIndexes) {
    var sh = sheet_(table);
    var rows = (rowIndexes || []).filter(function (r) { return r >= 2; }).sort(function (a, b) { return b - a; });
    var i = 0;
    while (i < rows.length) {
      var end = rows[i], start = end;
      while (i + 1 < rows.length && rows[i + 1] === start - 1) { start--; i++; }
      sh.deleteRows(start, end - start + 1);
      i++;
    }
  }

  // ------------------------------------------------------------ test support

  function useAliases(map) { aliases = map || {}; sheetCache = {}; verifiedMemo = null; }
  function registerSchema(name, schema) { extraSchemas[name] = schema; }
  function resetCache() { sheetCache = {}; verifiedMemo = null; }

  /** Retry a whole read (reads change nothing, so repeating one is always safe). */
  function retried_(name, fn) {
    return function (table) {
      var args = arguments;
      return Retry.run(function () { return fn.apply(null, args); }, { label: name + ' ' + table });
    };
  }

  /** Wrap a public I/O function so the profiler records "Db.<name>(<table>)". Internal calls are not double-counted. */
  function timed_(name, fn) {
    return function (table) {
      var args = arguments;
      return Prof.track('Db.' + name + '(' + table + ')', function () { return fn.apply(null, args); });
    };
  }

  return {
    exists: timed_('exists', retried_('exists', exists)),
    verify: verify,
    createTable: createTable,
    readAll: timed_('readAll', retried_('readAll', readAll)),
    readLast: timed_('readLast', retried_('readLast', readLast)),
    readRow: timed_('readRow', retried_('readRow', readRow)),
    readColumns: timed_('readColumns', retried_('readColumns', readColumns)),
    findByKey: timed_('findByKey', retried_('findByKey', findByKey)),
    findRows: timed_('findRows', retried_('findRows', findRows)),
    count: timed_('count', retried_('count', count)),
    append: timed_('append', append),
    updateRow: timed_('updateRow', updateRow),
    writeCells: timed_('writeCells', writeCells),
    writeSpan: timed_('writeSpan', writeSpan),
    replaceAll: timed_('replaceAll', replaceAll),
    deleteRows: timed_('deleteRows', deleteRows),
    useAliases: useAliases,
    registerSchema: registerSchema,
    resetCache: resetCache,
    physicalName: physical_
  };
})();
