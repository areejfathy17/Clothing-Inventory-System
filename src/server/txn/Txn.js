/**
 * Transactions (IN now; OUT in Stage 5). One write path for every quantity
 * that enters the stock: a numbered transaction with a date and a user.
 * Balances are never written any other way.
 *
 * Write order inside the lock (journaled, see Txn.recovery):
 *   journal note {txnNo, before} -> TxnLines -> Balances -> TxnHeaders (commit point) -> audit
 * A crash before the header rolls everything back; after it, the transaction stands.
 * (A rolled-back transaction leaves a gap in the numbering; this only happens on a crash.)
 */
var Txn = (function () {
  'use strict';

  var ACTIVE = 'ACTIVE';
  var NOTE_WITH_ITEM = 'توريد مع إضافة الصنف';
  var hooks = { crashAfter: null }; // self-test only: simulate a crash after a given step

  function crash_(step) {
    if (hooks.crashAfter === step) throw new Error('SIMULATED CRASH after ' + step);
  }

  function today_() { return Dates.todayIso(new Date(), Config.TZ); }

  function linesError_(errors) {
    return new AppError('ERR-TXN-LINES', { count: errors.length }, {
      lines: errors.map(function (e) {
        return { index: e.index, itemId: e.itemId, sizeId: e.sizeId, message: Messages.format(e.code, e.params) };
      })
    });
  }

  function largeError_(large) {
    return new AppError('ERR-TXN-LARGE', {
      max: Settings.getNumber('LARGE_QTY_WARN'),
      list: large.map(function (l) { return l.what + ' (' + l.qty + ')'; }).join('، ')
    }, { lines: large.map(function (l) { return { index: l.index, itemId: l.itemId, sizeId: l.sizeId }; }) });
  }

  /** Validate lines; throw everything wrong at once. snapRows: catalog rows to resolve against. */
  function resolveLines_(raw, snapRows, confirmLarge) {
    var v = TxnLogic.validateLines(raw, TxnLogic.indexCatalog(snapRows),
      { maxLines: Settings.getNumber('MAX_TXN_LINES'), largeQty: Settings.getNumber('LARGE_QTY_WARN') });
    if (v.fatal) throw new AppError(v.fatal.code, v.fatal.params);
    if (v.errors.length) throw linesError_(v.errors);
    if (v.large.length && !confirmLarge) throw largeError_(v.large);
    return v.lines;
  }

  function checkDate_(ctx, date) {
    var code = TxnLogic.checkDate(date, today_(), Perms.can(ctx.user, ctx.perms, 'txn.backdate'), Dates.isIso);
    if (code) throw new AppError(code);
  }

  var DIRECTION = { IN: 1, OUT: -1 };
  var LINE_COLS = ['TxnNo', 'LineNo', 'SkuID', 'Qty', 'Direction', 'TxnDate', 'Status'];

  /**
   * OUT only: every line must be covered by stock — now, and (back-dated OUT) on
   * its date and every later date. Throws ERR-TXN-STOCK with one entry per line.
   */
  function checkStock_(lines, bySku, date) {
    var cur = {};
    Object.keys(bySku).forEach(function (s) { cur[s] = Number(bySku[s].Qty) || 0; });
    var problems = TxnLogic.shortages(lines, cur).map(function (x) {
      var l = lines[x.index];
      return { index: x.index, itemId: l.itemId, sizeId: l.sizeId, available: x.available,
               message: Messages.format('ERR-TXN-NOSTOCK', { what: TxnLogic.lineName(l.name, l.label), qty: l.qty, available: x.available }) };
    });
    // Fast path (CON-08): not back-dated for any SKU -> the current balance is enough.
    var backdated = lines.some(function (l) { var b = bySku[l.skuId]; return b && b.LastTxnDate && date < b.LastTxnDate; });
    if (!problems.length && backdated) {
      var skus = lines.map(function (l) { return l.skuId; });
      var want = {};
      skus.forEach(function (s) { want[s] = true; });
      var timeline = Db.readColumns('TxnLines', LINE_COLS)
        .filter(function (l) { return l.Status === ACTIVE && want[l.SkuID]; })
        .map(function (l) { return { skuId: l.SkuID, qty: l.Qty, direction: l.Direction, date: l.TxnDate }; })
        .concat(lines.map(function (l) { return { skuId: l.skuId, qty: l.qty, direction: -1, date: date }; }));
      var neg = TxnLogic.firstNegative(timeline, skus, date);
      lines.forEach(function (l, i) {
        if (!neg[l.skuId]) return;
        problems.push({ index: i, itemId: l.itemId, sizeId: l.sizeId, available: cur[l.skuId],
                        message: Messages.format('ERR-TXN-BACKSTOCK', { what: TxnLogic.lineName(l.name, l.label), date: Dates.toDmy(neg[l.skuId]) }) });
      });
    }
    if (problems.length) throw new AppError('ERR-TXN-STOCK', { count: problems.length }, { lines: problems });
  }

  /**
   * Write a transaction (lock held, inside Writes.run). `extraNote` is merged into
   * the journal payload (e.g. the item created in the same operation).
   * Nothing is written (not even the number) until an OUT is known to be covered.
   */
  function applyTxn_(ctx, op, type, date, notes, lines, extraNote) {
    var dir = DIRECTION[type];
    var now = new Date();
    var balRows = Db.readAll('Balances');
    var bySku = {};
    balRows.forEach(function (b) { bySku[b.SkuID] = b; });
    lines.forEach(function (l) { if (!bySku[l.skuId]) throw new Error('Txn: balance row missing for ' + l.skuId); });
    if (dir < 0) checkStock_(lines, bySku, date);

    var txnNo = Counters.nextTxnNo(type, Dates.yearOf(today_()));
    var before = {};
    lines.forEach(function (l) { before[l.skuId] = [Number(bySku[l.skuId].Qty) || 0, bySku[l.skuId].LastTxnDate || '']; });
    var payload = { txnNo: txnNo, before: before };
    Object.keys(extraNote || {}).forEach(function (k) { payload[k] = extraNote[k]; });
    Journal.note(op, payload);

    Db.append('TxnLines', lines.map(function (l, i) {
      return { TxnNo: txnNo, LineNo: i + 1, SkuID: l.skuId, Qty: l.qty, Direction: dir, TxnDate: date,
               Status: ACTIVE, UnitID: l.unitId, Category: l.category };
    }));
    crash_('lines');

    var next = TxnLogic.applyLines(bySku, lines, dir, date);
    var changed = Object.keys(next).map(function (sku) {
      var b = bySku[sku];
      b.Qty = next[sku].Qty; b.LastTxnDate = next[sku].LastTxnDate; b.UpdatedAt = now;
      return b;
    });
    Db.writeSpan('Balances', balRows, changed, ['Qty', 'LastTxnDate', 'UpdatedAt']);
    crash_('balances');

    Db.append('TxnHeaders', [{ TxnNo: txnNo, Type: type, TxnDate: date, Notes: notes, Status: ACTIVE, LineCount: lines.length,
                               IdempotencyKey: (ctx.req && ctx.req.idem) || '', Version: 1, CreatedBy: ctx.user.userId, CreatedAt: now }]);
    crash_('header');

    var totals = TxnLogic.totalsByUnit(lines);
    Audit.log({ event: 'TXN_CREATED', entity: 'Txn', entityId: txnNo,
                after: { type: type, date: date, lines: lines.length, totals: totals, notes: notes } });
    return {
      txnNo: txnNo, date: date, lineCount: lines.length, totals: totals,
      // What was moved and what remains now, per line (the client's «المتبقي»).
      lines: lines.map(function (l) { return { itemId: l.itemId, sizeId: l.sizeId, qty: l.qty, remaining: next[l.skuId].Qty }; })
    };
  }

  function snapRows_() {
    var s = Catalog.load();
    return { items: s.items, skus: s.skus, sizes: s.sizes, groups: s.groups };
  }

  // ================================================================ IN / OUT

  /** in.create / out.create: { date?, notes?, lines: [{itemId, sizeId, qty}], confirmLarge? } */
  function create(ctx, p, type) {
    if (!DIRECTION[type]) throw new AppError('ERR-API-BAD');
    var date = p.date ? String(p.date) : today_();
    checkDate_(ctx, date);
    var notes = Text.cleanDisplay(p.notes || '');
    if (notes.length > 500) throw new AppError('ERR-VAL-LENGTH', { field: 'ملاحظات', max: 500 });
    var snap = snapRows_();
    resolveLines_(p.lines, snap, !!p.confirmLarge); // before the lock: fast feedback, nothing held
    return Writes.run(ctx, 'TXN_' + type, function (op) {
      // Inside the lock: items/SKUs may have changed since (archived, size disabled),
      // and for OUT the balances are re-read and checked by applyTxn_.
      var fresh = { items: Db.readAll('Items'), skus: Db.readAll('ItemSizes'), sizes: snap.sizes, groups: snap.groups };
      var lines = resolveLines_(p.lines, fresh, true);
      return applyTxn_(ctx, op, type, date, notes, lines, null);
    });
  }
  function createIn(ctx, p) { return create(ctx, p, 'IN'); }
  function createOut(ctx, p) { return create(ctx, p, 'OUT'); }

  /**
   * New item + its first quantities in ONE operation (decision C). Called by
   * Catalog.createItem when initial quantities are given. `build(op)` writes the
   * item (lock held) and returns { itemId, skuBySize }.
   */
  function createItemWithIn(ctx, prepared, build) {
    if (!Perms.can(ctx.user, ctx.perms, 'in.add')) throw new AppError('ERR-AUTH-FORBIDDEN');
    return Writes.run(ctx, 'TXN_ITEM_IN', function (op) {
      var made = build(op);
      var lines = prepared.lines.map(function (l) {
        return { skuId: made.skuBySize[l.sizeId], itemId: made.itemId, sizeId: l.sizeId, qty: l.qty,
                 unitId: prepared.unitId, category: prepared.category };
      });
      var res = applyTxn_(ctx, op, 'IN', today_(), NOTE_WITH_ITEM, lines, { itemId: made.itemId });
      return { itemId: made.itemId, txnNo: res.txnNo, totals: res.totals };
    });
  }

  /** Initial quantities from the item form -> [{sizeId, qty}] (empty entries skipped). Throws on bad values. */
  function initialLines(raw, sizeIds, name, sizeLabels, confirmLarge) {
    if (!Array.isArray(raw)) return [];
    var allowed = {}, seen = {}, out = [], errors = [], large = [];
    sizeIds.forEach(function (s) { allowed[s] = true; });
    var largeQty = Settings.getNumber('LARGE_QTY_WARN');
    raw.forEach(function (l, index) {
      l = l || {};
      if (l.qty === '' || l.qty === null || l.qty === undefined) return;
      var sizeId = String(l.sizeId || '');
      var what = TxnLogic.lineName(name, sizeLabels[sizeId] || '');
      if (!allowed[sizeId] || seen[sizeId]) { errors.push({ index: index, itemId: '', sizeId: sizeId, code: 'ERR-TXN-SIZE', params: { what: what } }); return; }
      seen[sizeId] = true;
      var q = TxnLogic.parseQty(l.qty);
      if (q !== q) { errors.push({ index: index, itemId: '', sizeId: sizeId, code: 'ERR-TXN-QTY', params: { what: what } }); return; }
      if (largeQty && q > largeQty) large.push({ index: index, itemId: '', sizeId: sizeId, qty: q, what: what });
      out.push({ sizeId: sizeId, qty: q });
    });
    if (errors.length) throw linesError_(errors);
    if (large.length && !confirmLarge) throw largeError_(large);
    return out;
  }

  // ================================================================ cancel (scope decision 5: never edited, cancelled + re-entered)

  var CANCEL_PERM = { IN: 'in.cancel', OUT: 'out.cancel' };

  /**
   * Cancel a transaction: { txnNo, reason, version }. The number stays, marked
   * CANCELLED; its quantities are taken back out of (IN) / put back into (OUT)
   * the balances. Refused when cancelling an IN would make any balance negative
   * on its date or later (its stock was already issued).
   * Write order: journal note -> lines CANCELLED -> balances -> header (commit point) -> audit.
   */
  function cancel(ctx, p, type) {
    var reason = TxnLogic.cleanReason(p.reason);
    if (!reason) throw new AppError('ERR-TXN-REASON');
    var txnNo = String(p.txnNo || '');
    return Writes.run(ctx, 'TXN_CANCEL', function (op) {
      var h = Db.readAll('TxnHeaders').filter(function (x) { return x.TxnNo === txnNo && x.Type === type; })[0];
      if (!h) throw new AppError('ERR-TXN-NOTFOUND');
      if (!Perms.can(ctx.user, ctx.perms, CANCEL_PERM[type], h.CreatedBy)) throw new AppError('ERR-TXN-OWN');
      if (h.Status === 'CANCELLED') throw new AppError('ERR-TXN-CANCELLED', { txnNo: txnNo });
      if (p.version !== undefined && p.version !== null && Number(p.version) !== Number(h.Version || 1)) throw new AppError('ERR-SYS-CONFLICT');

      var all = Db.readColumns('TxnLines', LINE_COLS);
      var mine = all.filter(function (l) { return l.TxnNo === txnNo && l.Status === ACTIVE; });
      var skus = {};
      mine.forEach(function (l) { skus[l.SkuID] = true; });

      // Removing stock that came IN: the timeline without this transaction must never go negative.
      if (mine.some(function (l) { return l.Direction === 1; })) {
        var others = all.filter(function (l) { return l.Status === ACTIVE && l.TxnNo !== txnNo && skus[l.SkuID]; })
          .map(function (l) { return { skuId: l.SkuID, qty: l.Qty, direction: l.Direction, date: l.TxnDate }; });
        var neg = TxnLogic.firstNegative(others, Object.keys(skus), h.TxnDate);
        var bad = Object.keys(neg);
        if (bad.length) {
          var cat = catalogMaps_();
          var k = cat.skus[bad[0]] || {}, it = cat.items[k.ItemID] || {}, z = cat.sizes[k.SizeID];
          var outs = {};
          all.forEach(function (l) {
            if (l.Status === ACTIVE && l.Direction === -1 && skus[l.SkuID] && l.TxnDate >= h.TxnDate) outs[l.TxnNo] = true;
          });
          var outList = Object.keys(outs).sort().slice(0, 5);
          throw new AppError('ERR-TXN-CANCELNEG', {
            what: TxnLogic.lineName(it.Name || bad[0], z ? z.Label : ''), date: Dates.toDmy(neg[bad[0]]),
            outs: outList.length ? ' (عمليات الصرف: ' + outList.join('، ') + ')' : ''
          });
        }
      }

      var balRows = Db.readAll('Balances');
      var bySku = {};
      balRows.forEach(function (b) { bySku[b.SkuID] = b; });
      var before = {};
      Object.keys(skus).forEach(function (s) {
        var b = bySku[s];
        if (!b) throw new Error('Txn: balance row missing for ' + s);
        before[s] = [Number(b.Qty) || 0, b.LastTxnDate || ''];
      });
      Journal.note(op, { cancel: true, txnNo: txnNo, before: before, lineRows: mine.map(function (l) { return l._row; }) });

      if (mine.length) {
        mine.forEach(function (l) { l.Status = 'CANCELLED'; });
        Db.writeSpan('TxnLines', all, mine, ['Status']);
      }
      crash_('cancel.lines');

      // Undo each line's effect. LastTxnDate stays: it means "has ever moved" (item locks)
      // and keeping it only makes the Stage 5 fast path more conservative, never unsafe.
      var now = new Date(), changed = [];
      mine.forEach(function (l) {
        var b = bySku[l.SkuID];
        b.Qty = (Number(b.Qty) || 0) - l.Direction * (Number(l.Qty) || 0);
        b.UpdatedAt = now;
        if (changed.indexOf(b) < 0) changed.push(b);
      });
      Db.writeSpan('Balances', balRows, changed, ['Qty', 'LastTxnDate', 'UpdatedAt']);
      crash_('cancel.balances');

      Db.writeCells('TxnHeaders', h._row, { Status: 'CANCELLED', Version: (h.Version || 1) + 1, UpdatedBy: ctx.user.userId, UpdatedAt: now,
                                            CancelledBy: ctx.user.userId, CancelledAt: now, CancelReason: reason });
      crash_('cancel.header');
      Audit.log({ event: 'TXN_CANCELLED', entity: 'Txn', entityId: txnNo, before: { status: h.Status }, after: { status: 'CANCELLED' },
                  reason: reason });
      return { txnNo: txnNo, status: 'CANCELLED' };
    });
  }

  // ================================================================ reads

  /** userId -> full name, from the cached users list (no sheet read on most requests). */
  function userNames_() {
    var m = {};
    Users.list().forEach(function (u) { m[u.userId] = u.fullName; });
    return m;
  }

  /** The header columns the lists and the item history use (not the cancel/update ones). */
  var LIST_HEADER_COLS = ['TxnNo', 'Type', 'TxnDate', 'Notes', 'Status', 'LineCount', 'IdempotencyKey', 'Version', 'CreatedBy', 'CreatedAt'];

  function unitNames_() {
    var m = {};
    Catalog.load().units.forEach(function (u) { m[u.UnitID] = u.Name; });
    return m;
  }

  function totalsView_(totals, units) {
    return Object.keys(totals).map(function (u) { return { unit: units[u] || u, qty: totals[u] }; });
  }

  /** Data for the IN form: active items with their active sizes, today, and what this user may do. */
  /**
   * Data for the IN / OUT form: active items with their active sizes, today, and
   * what this user may do. OUT: each size carries its balance (qty); only sizes in
   * stock can be issued, the empty ones are listed by name (zero), and items with
   * nothing in stock are left out.
   */
  function formData(ctx, type) {
    var fd = formItems_(ctx);
    if (type !== 'OUT') return fd;
    var bal = {};
    Db.readAll('Balances').forEach(function (b) { bal[b.SkuID] = Number(b.Qty) || 0; });
    fd.items = fd.items.map(function (it) {
      var all = it.sizes.map(function (z) { return { sizeId: z.sizeId, label: z.label, qty: bal[z.skuId] || 0 }; });
      return { itemId: it.itemId, name: it.name, aliases: it.aliases, category: it.category, unit: it.unit, noSize: it.noSize,
               sizes: all.filter(function (z) { return z.qty > 0; }),
               zero: all.filter(function (z) { return z.qty <= 0 && z.label; }).map(function (z) { return z.label; }) };
    }).filter(function (it) { return it.sizes.length; });
    return fd;
  }

  function formItems_(ctx) {
    var s = Catalog.load();
    var units = {}, groups = {}, sizes = {};
    s.units.forEach(function (u) { units[u.UnitID] = u.Name; });
    s.groups.forEach(function (g) { groups[g.GroupID] = g; });
    s.sizes.forEach(function (z) { sizes[z.SizeID] = z; });
    var skusByItem = {};
    s.skus.forEach(function (k) { if (k.Status === ACTIVE) (skusByItem[k.ItemID] = skusByItem[k.ItemID] || []).push(k); });
    var items = s.items.filter(function (it) { return it.Status === ACTIVE && skusByItem[it.ItemID]; }).map(function (it) {
      var g = groups[it.SizeGroupID];
      var list = skusByItem[it.ItemID].map(function (k) {
        var z = sizes[k.SizeID];
        return { sizeId: k.SizeID || '', skuId: k.SkuID, label: z ? z.Label : '', order: z ? z.SortOrder : 0 };
      }).filter(function (x) { return !x.sizeId || (sizes[x.sizeId] && sizes[x.sizeId].Status === ACTIVE); })
        .sort(function (a, b) { return a.order - b.order; });
      var on = {};
      list.forEach(function (x) { on[x.sizeId] = true; });
      // sizes of the item's group not on yet («+ مقاس وصل لأول مرة» in the IN form)
      var more = g && !g.IsSystem ? s.sizes.filter(function (z) { return z.GroupID === g.GroupID && z.Status === ACTIVE && !on[z.SizeID]; })
        .sort(function (a, b) { return a.SortOrder - b.SortOrder; }).map(function (z) { return { sizeId: z.SizeID, label: z.Label }; }) : [];
      return { itemId: it.ItemID, name: it.Name, aliases: it.Aliases || '', category: it.Category,
               unit: units[it.UnitID] || '', noSize: !!(g && g.IsSystem), sizes: list, more: more };
    }).filter(function (it) { return it.sizes.length; })
      .sort(function (a, b) { return a.name.localeCompare(b.name, 'ar'); });
    return { items: items, today: today_(), canBackdate: Perms.can(ctx.user, ctx.perms, 'txn.backdate'),
             largeQty: Settings.getNumber('LARGE_QTY_WARN'), maxLines: Settings.getNumber('MAX_TXN_LINES') };
  }

  /** Lookups to describe lines: SKU -> item and size. */
  function catalogMaps_() {
    var s = Catalog.load();
    var items = {}, sizes = {}, skus = {};
    s.items.forEach(function (it) { items[it.ItemID] = it; });
    s.sizes.forEach(function (z) { sizes[z.SizeID] = z; });
    s.skus.forEach(function (k) { skus[k.SkuID] = k; });
    return { items: items, sizes: sizes, skus: skus };
  }

  var PAGE_SIZE = 50, PRINT_MAX = 2000;

  /**
   * IN / OUT list, described the way people read it: WHICH items, how much per
   * unit, who recorded it. Filtered and paged on the server (Stage 6).
   * f: { q, from, to, by, showCancelled, page (0-based), all (print: every match, capped) }
   */
  function page(type, f) {
    f = f || {};
    var iso = function (v) { return Dates.isIso(String(v || '')) ? String(v) : ''; };
    var filt = { q: String(f.q || '').slice(0, 100), from: iso(f.from), to: iso(f.to), by: String(f.by || ''), showCancelled: !!f.showCancelled };
    var allHeaders = Db.readColumns('TxnHeaders', LIST_HEADER_COLS).filter(function (h) { return h.Type === type; });
    var pageNo = Math.max(0, Math.floor(Number(f.page) || 0));
    function sliceOf(list) { return f.all ? list.slice(0, PRINT_MAX) : list.slice(pageNo * PAGE_SIZE, (pageNo + 1) * PAGE_SIZE); }
    var LIST_LINE_COLS = ['TxnNo', 'LineNo', 'SkuID', 'Qty', 'Direction', 'TxnDate', 'Status', 'UnitID'];
    var matched = null, slice = null, lineRows = null;
    if (!filt.q && !f.forceFull) {
      // No search: only the transactions on screen need their lines, and those are
      // recent, so the END of the lines sheet is enough (checked; else read it all).
      matched = TxnLogic.filterHeaders(allHeaders, {}, filt, Text.normalizeKey);
      slice = sliceOf(matched);
      var win = TxnLogic.tailWindow(slice);
      var tail = win ? Db.readLast('TxnLines', win) : [];
      if (TxnLogic.linesComplete(tail, slice)) lineRows = tail;
    }
    if (!lineRows) lineRows = Db.readColumns('TxnLines', LIST_LINE_COLS);
    var mine = {};
    (slice || allHeaders).forEach(function (h) { mine[h.TxnNo] = { totals: {}, items: [], seen: {}, keys: [] }; });
    var cat = catalogMaps_();
    lineRows
      .sort(function (a, b) { return a.LineNo - b.LineNo; })
      .forEach(function (l) {
        var t = mine[l.TxnNo];
        if (!t) return;
        t.totals[l.UnitID] = (t.totals[l.UnitID] || 0) + (Number(l.Qty) || 0);
        var k = cat.skus[l.SkuID];
        var itemId = k ? k.ItemID : l.SkuID;
        if (t.seen[itemId]) return;
        t.seen[itemId] = true;
        var it = cat.items[itemId];
        t.items.push(it ? it.Name : '—');
        if (it) {
          t.keys.push(Text.normalizeKey(it.Name));
          Text.splitAliases(it.Aliases || '').forEach(function (a) { t.keys.push(Text.normalizeKey(a)); });
        }
      });
    if (!matched) {
      var keys = {};
      Object.keys(mine).forEach(function (no) { keys[no] = mine[no].keys; });
      matched = TxnLogic.filterHeaders(allHeaders, keys, filt, Text.normalizeKey);
      slice = sliceOf(matched);
    }

    var users = userNames_(), units = unitNames_();
    var byList = {};
    allHeaders.forEach(function (h) { byList[h.CreatedBy] = users[h.CreatedBy] || h.CreatedBy; });
    return {
      total: matched.length, page: pageNo, pageSize: PAGE_SIZE, filters: filt,
      users: Object.keys(byList).map(function (id) { return { userId: id, name: byList[id] }; })
        .sort(function (a, b) { return a.name.localeCompare(b.name, 'ar'); }),
      rows: slice.map(function (h) {
        var t = mine[h.TxnNo];
        return { txnNo: h.TxnNo, date: h.TxnDate, notes: h.Notes || '', status: h.Status,
                 itemCount: t.items.length, items: f.all ? t.items : t.items.slice(0, 3), createdBy: h.CreatedBy, version: h.Version || 1,
                 totals: totalsView_(t.totals, units), by: users[h.CreatedBy] || h.CreatedBy, createdAt: h.CreatedAt };
      })
    };
  }

  /**
   * «حركات الصنف» (client: «تاريخ إدخال الصنف وتاريخ صرفه»): every active movement of
   * one item, oldest first. IN lines need in.view, OUT lines need out.view
   * (`partial` = the user sees only one of the two). No running balance: the
   * current balance is on the stock screen (decision 2026-12-03).
   */
  function itemHistory(ctx, p) {
    var canIn = Perms.can(ctx.user, ctx.perms, 'in.view'), canOut = Perms.can(ctx.user, ctx.perms, 'out.view');
    if (!canIn && !canOut) throw new AppError('ERR-AUTH-FORBIDDEN');
    var s = Catalog.load();
    var it = s.items.filter(function (x) { return x.ItemID === p.itemId; })[0];
    if (!it) throw new AppError('ERR-ITM-NOTFOUND');
    var sizes = {}, units = unitNames_(), groups = {};
    s.sizes.forEach(function (z) { sizes[z.SizeID] = z; });
    s.groups.forEach(function (g) { groups[g.GroupID] = g; });
    var skuSize = {};
    s.skus.filter(function (k) { return k.ItemID === it.ItemID; }).forEach(function (k) { skuSize[k.SkuID] = k.SizeID || ''; });
    var headers = {};
    Db.readColumns('TxnHeaders', LIST_HEADER_COLS).forEach(function (h) { headers[h.TxnNo] = h; });
    var lines = Db.readColumns('TxnLines', LINE_COLS)
      .filter(function (l) { return l.Status === ACTIVE && skuSize.hasOwnProperty(l.SkuID); })
      .map(function (l) {
        var h = headers[l.TxnNo] || {};
        return { skuId: l.SkuID, qty: Number(l.Qty) || 0, dir: l.Direction, date: l.TxnDate, createdAt: h.CreatedAt || null,
                 lineNo: l.LineNo, txnNo: l.TxnNo, by: h.CreatedBy || '', notes: h.Notes || '' };
      });
    var users = userNames_();
    var sizeOrder = function (id) { return sizes[id] ? sizes[id].SortOrder : 0; };
    var sizeList = Object.keys(skuSize).map(function (k) { return skuSize[k]; }).filter(function (id) { return id; })
      .sort(function (a, b) { return sizeOrder(a) - sizeOrder(b); })
      .map(function (id) { return { sizeId: id, label: sizes[id] ? sizes[id].Label : id }; });
    return {
      item: { itemId: it.ItemID, name: it.Name, category: it.Category, unit: units[it.UnitID] || '',
              noSize: !!(groups[it.SizeGroupID] && groups[it.SizeGroupID].IsSystem), sizes: sizeList },
      partial: !(canIn && canOut),
      lines: TxnLogic.sortMovements(lines).filter(function (l) { return l.dir > 0 ? canIn : canOut; }).map(function (l) {
        var sz = skuSize[l.skuId];
        return { date: l.date, txnNo: l.txnNo, type: l.dir > 0 ? 'IN' : 'OUT', sizeId: sz, size: sz && sizes[sz] ? sizes[sz].Label : '',
                 qty: l.qty, by: users[l.by] || l.by, notes: l.notes };
      })
    };
  }

  /**
   * «فحص سلامة الأرصدة» (Admin, Stage 7). Read-only: shows, never repairs (a silent
   * repair would hide the cause). Runs inside the lock so unfinished operations are
   * recovered first and no write is half-way while reading.
   * -> { ok, checked, balances: [{ item, size, unit, recorded, expected }], txns: [{ txnNo, reason }],
   *      settings: [{ key, label, written, used }], checkedAt }
   */
  function integrity() {
    return Lock.run(function () {
      var r = TxnLogic.reconcile({
        balances: Db.readColumns('Balances', ['SkuID', 'Qty']),
        lines: Db.readColumns('TxnLines', ['TxnNo', 'SkuID', 'Qty', 'Direction', 'Status']),
        headers: Db.readColumns('TxnHeaders', ['TxnNo', 'Status', 'LineCount'])
      });
      var s = Catalog.load(), units = unitNames_(), items = {}, sizes = {}, skus = {};
      s.items.forEach(function (x) { items[x.ItemID] = x; });
      s.sizes.forEach(function (z) { sizes[z.SizeID] = z; });
      s.skus.forEach(function (k) { skus[k.SkuID] = k; });
      var balances = r.balances.map(function (b) {
        var k = skus[b.skuId], it = k && items[k.ItemID];
        return { skuId: b.skuId, item: it ? it.Name : b.skuId, size: k && k.SizeID && sizes[k.SizeID] ? sizes[k.SizeID].Label : '',
                 unit: it ? units[it.UnitID] || '' : '', recorded: b.recorded, expected: b.expected };
      });
      var settings = Settings.invalid();
      var ok = !balances.length && !r.txns.length && !settings.length;
      Audit.log({ event: 'INTEGRITY_CHECK', entity: 'System', entityId: ok ? 'OK' : 'ISSUES',
                  details: 'checked=' + r.checked + ' balances=' + balances.length + ' txns=' + r.txns.length + ' settings=' + settings.length });
      return { ok: ok, checked: r.checked, balances: balances, txns: r.txns, settings: settings, checkedAt: new Date().toISOString() };
    });
  }

  /** One transaction, grouped by item: { items: [{ name, category, unit, sizes: [{size, qty}], total }] }. */
  function get(type, txnNo) {
    var h = Db.findRows('TxnHeaders', 'TxnNo', txnNo).filter(function (x) { return x.Type === type; })[0];
    if (!h) throw new AppError('ERR-TXN-NOTFOUND');
    var cat = catalogMaps_(), units = unitNames_();
    var groups = [], byItem = {}, totals = {};
    Db.findRows('TxnLines', 'TxnNo', txnNo)
      .sort(function (a, b) { return a.LineNo - b.LineNo; })
      .forEach(function (l) {
        var k = cat.skus[l.SkuID] || {}, it = cat.items[k.ItemID] || {}, z = cat.sizes[k.SizeID];
        var unit = units[l.UnitID] || '';
        var key = k.ItemID || l.SkuID;
        var g = byItem[key];
        if (!g) {
          g = byItem[key] = { itemId: k.ItemID || '', name: it.Name || '—', category: l.Category, unit: unit, sizes: [], lines: [], total: 0 };
          groups.push(g);
        }
        var q = Number(l.Qty) || 0;
        g.lines.push({ sizeId: k.SizeID || '', qty: q });
        if (z) g.sizes.push({ size: z.Label, qty: q });
        g.total += q;
        totals[unit] = (totals[unit] || 0) + q;
      });
    var users = userNames_();
    return {
      txnNo: h.TxnNo, type: h.Type, date: h.TxnDate, notes: h.Notes || '', status: h.Status, version: h.Version || 1,
      createdBy: h.CreatedBy, by: users[h.CreatedBy] || h.CreatedBy, createdAt: h.CreatedAt, items: groups,
      totals: Object.keys(totals).map(function (u) { return { unit: u, qty: totals[u] }; }),
      cancelledBy: h.CancelledBy ? users[h.CancelledBy] || h.CancelledBy : '', cancelledAt: h.CancelledAt || null,
      cancelReason: h.CancelReason || ''
    };
  }

  // ================================================================ recovery

  function restoreBalances_(before) {
    before = before || {};
    var bal = Db.readAll('Balances'), now = new Date();
    var changed = bal.filter(function (b) { return before[b.SkuID]; }).map(function (b) {
      b.Qty = before[b.SkuID][0]; b.LastTxnDate = before[b.SkuID][1]; b.UpdatedAt = now;
      return b;
    });
    Db.writeSpan('Balances', bal, changed, ['Qty', 'LastTxnDate', 'UpdatedAt']);
  }

  /** Interrupted cancel: header already CANCELLED -> done; otherwise reactivate its lines and restore balances. */
  function recoverCancel_(payload) {
    var h = Db.readAll('TxnHeaders').filter(function (x) { return x.TxnNo === payload.txnNo; })[0];
    if (h && h.Status === 'CANCELLED') return 'RECOVERED';
    var rows = {};
    (payload.lineRows || []).forEach(function (r) { rows[r] = true; });
    var all = Db.readColumns('TxnLines', LINE_COLS);
    var back = all.filter(function (l) { return l.TxnNo === payload.txnNo && rows[l._row] && l.Status !== ACTIVE; });
    back.forEach(function (l) { l.Status = ACTIVE; });
    if (back.length) Db.writeSpan('TxnLines', all, back, ['Status']);
    restoreBalances_(payload.before);
    return 'ROLLED_BACK';
  }

  /**
   * Journal recovery for TXN_* ops interrupted by a crash (runs inside the lock).
   * Header written -> the transaction is complete: RECOVERED.
   * Otherwise -> undo: delete its lines, restore the balances, and remove the
   * item created in the same operation (if any): ROLLED_BACK.
   */
  var recovery = {
    recover: function (payload) {
      payload = payload || {};
      if (payload.cancel) return recoverCancel_(payload);
      if (payload.txnNo && Db.readColumns('TxnHeaders', ['TxnNo']).some(function (x) { return x.TxnNo === payload.txnNo; })) {
        return 'RECOVERED';
      }
      if (payload.txnNo) {
        var lineRows = Db.readColumns('TxnLines', ['TxnNo']).filter(function (l) { return l.TxnNo === payload.txnNo; })
          .map(function (l) { return l._row; });
        Db.deleteRows('TxnLines', lineRows);
        restoreBalances_(payload.before);
      }
      if (payload.itemId) {
        var skus = Db.readAll('ItemSizes').filter(function (k) { return k.ItemID === payload.itemId; });
        var ids = {};
        skus.forEach(function (k) { ids[k.SkuID] = true; });
        Db.deleteRows('Items', Db.readAll('Items').filter(function (x) { return x.ItemID === payload.itemId; }).map(function (x) { return x._row; }));
        Db.deleteRows('ItemSizes', skus.map(function (k) { return k._row; }));
        Db.deleteRows('Balances', Db.readAll('Balances').filter(function (b) { return ids[b.SkuID]; }).map(function (b) { return b._row; }));
        Catalog.invalidate();
      }
      return 'ROLLED_BACK';
    }
  };

  return {
    create: create, createIn: createIn, createOut: createOut, createItemWithIn: createItemWithIn, initialLines: initialLines, cancel: cancel,
    formData: formData, page: page, get: get, itemHistory: itemHistory, integrity: integrity, recovery: recovery, hooks: hooks
  };
})();
