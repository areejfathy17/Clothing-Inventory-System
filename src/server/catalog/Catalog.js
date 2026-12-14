/**
 * Catalog service: units, seasons, size groups, sizes, items, SKUs (item x size)
 * and the stock view. Reference data is cached (one CacheService read per
 * request); every write invalidates it. Balances are read fresh.
 *
 * Write order keeps partial failures harmless: SKU and balance rows first,
 * the item row last (an item only becomes visible once it is complete).
 */
var Catalog = (function () {
  'use strict';

  var CACHE_KEY = 'catalog:v1';
  var ACTIVE = 'ACTIVE', ARCHIVED = 'ARCHIVED';

  // ================================================================ snapshot & cache

  // The snapshot is kept for the rest of this request too (one cache read instead of
  // two or three). Keyed by the cache prefix: self-tests switch to their own tables.
  var memo = null, memoPrefix = null;

  function load() {
    if (memo && memoPrefix === Cache.getPrefix()) return memo;
    var snap = Cache.getBig(CACHE_KEY);
    if (snap) { memo = snap; memoPrefix = Cache.getPrefix(); return snap; }
    snap = {
      units: Db.readAll('Units'), seasons: Db.readAll('Seasons'), groups: Db.readAll('SizeGroups'),
      sizes: Db.readAll('Sizes'), items: Db.readAll('Items'), skus: Db.readAll('ItemSizes')
    };
    snap = JSON.parse(JSON.stringify(snap)); // dates -> strings, same shape as from cache
    Cache.putBig(CACHE_KEY, snap, 21600);
    memo = snap; memoPrefix = Cache.getPrefix();
    return snap;
  }

  function invalidate() { memo = null; Cache.removeBig(CACHE_KEY); }
  /** Forget the in-request copy only (runScreenBench: every call starts like a new request). */
  function resetMemo() { memo = null; }

  function index_(rows, key) {
    var m = {};
    rows.forEach(function (r) { m[r[key]] = r; });
    return m;
  }

  function balances_() {
    var m = {};
    Db.readAll('Balances').forEach(function (b) { m[b.SkuID] = b; });
    return m;
  }

  function sortBy_(rows, field) {
    return rows.slice().sort(function (a, b) { return (a[field] || 0) - (b[field] || 0); });
  }

  // ================================================================ views (no internal fields)

  /** Reference lists for forms (any signed-in user). */
  function ref() {
    var s = load();
    var sizesByGroup = {};
    sortBy_(s.sizes, 'SortOrder').forEach(function (z) {
      (sizesByGroup[z.GroupID] = sizesByGroup[z.GroupID] || []).push({
        sizeId: z.SizeID, label: z.Label, aliases: z.Aliases || '', sortOrder: z.SortOrder, status: z.Status, version: z.Version
      });
    });
    return {
      units: sortBy_(s.units, 'SortOrder').map(function (u) { return { unitId: u.UnitID, name: u.Name, status: u.Status, version: u.Version }; }),
      seasons: sortBy_(s.seasons, 'SortOrder').map(function (x) { return { seasonId: x.SeasonID, name: x.Name, status: x.Status, version: x.Version }; }),
      groups: sortBy_(s.groups, 'SortOrder').map(function (g) {
        return { groupId: g.GroupID, name: g.Name, isSystem: !!g.IsSystem, status: g.Status, version: g.Version, sizes: sizesByGroup[g.GroupID] || [] };
      })
    };
  }

  /** Items with their sizes, balances and status (items.view). */
  function itemsList() {
    var s = load(), bal = balances_();
    var units = index_(s.units, 'UnitID'), seasons = index_(s.seasons, 'SeasonID');
    var groups = index_(s.groups, 'GroupID'), sizes = index_(s.sizes, 'SizeID');
    var skusByItem = {};
    s.skus.forEach(function (k) { (skusByItem[k.ItemID] = skusByItem[k.ItemID] || []).push(k); });
    return s.items.map(function (it) {
      var hasHistory = false, total = 0, low = 0, out = 0, fresh = 0;
      var list = (skusByItem[it.ItemID] || []).map(function (k) {
        var b = bal[k.SkuID] || {};
        var qty = Number(b.Qty) || 0;
        if (b.LastTxnDate) hasHistory = true;
        var min = CatalogLogic.effectiveMin(it.MinStock, k.MinStockOverride);
        var st = CatalogLogic.stockStatus(qty, min, !!b.LastTxnDate);
        if (k.Status === ACTIVE) { total += qty; if (st === 'LOW') low++; if (st === 'OUT') out++; if (st === 'NEW') fresh++; }
        var z = sizes[k.SizeID];
        return { skuId: k.SkuID, sizeId: k.SizeID || '', label: z ? z.Label : '—', sortOrder: z ? z.SortOrder : 0,
                 qty: qty, min: min, override: k.MinStockOverride, status: st, skuStatus: k.Status };
      }).sort(function (a, b) { return a.sortOrder - b.sortOrder; });
      return {
        itemId: it.ItemID, name: it.Name, category: it.Category,
        unitId: it.UnitID, unit: units[it.UnitID] ? units[it.UnitID].Name : '',
        seasonId: it.SeasonID, season: seasons[it.SeasonID] ? seasons[it.SeasonID].Name : '',
        groupId: it.SizeGroupID, group: groups[it.SizeGroupID] ? groups[it.SizeGroupID].Name : '',
        noSize: !!(groups[it.SizeGroupID] && groups[it.SizeGroupID].IsSystem),
        minStock: it.MinStock || 0, aliases: it.Aliases || '', notes: it.Notes || '', status: it.Status,
        version: it.Version || 1, createdAt: it.CreatedAt, hasHistory: hasHistory,
        totalQty: total, lowCount: low, outCount: out, newCount: fresh, sizes: list
      };
    });
  }

  /**
   * One row per active SKU of an active item (stock.view) — the client's «ما صُرف
   * وما تبقّى» report: received and issued since `from` (YYYY-MM-DD, '' = since the
   * start), and what remains now. Cancelled transactions are not counted.
   */
  function stockList(from) {
    var fromDate = Dates.isIso(String(from || '')) ? String(from) : '';
    var moved = {};
    Db.readColumns('TxnLines', ['SkuID', 'Qty', 'Direction', 'TxnDate', 'Status']).forEach(function (l) {
      if (l.Status !== ACTIVE || (fromDate && l.TxnDate < fromDate)) return;
      var m = moved[l.SkuID] || (moved[l.SkuID] = { received: 0, issued: 0 });
      if (l.Direction > 0) m.received += Number(l.Qty) || 0; else m.issued += Number(l.Qty) || 0;
    });
    var rows = [];
    itemsList().forEach(function (it) {
      if (it.status !== ACTIVE) return;
      it.sizes.forEach(function (z) {
        if (z.skuStatus !== ACTIVE) return;
        var m = moved[z.skuId] || { received: 0, issued: 0 };
        rows.push({ skuId: z.skuId, itemId: it.itemId, item: it.name, category: it.category, season: it.season,
                    seasonId: it.seasonId, size: z.label, sizeOrder: z.sortOrder, unit: it.unit, qty: z.qty,
                    received: m.received, issued: m.issued, min: z.min, status: z.status });
      });
    });
    return rows.sort(function (a, b) {
      return a.category.localeCompare(b.category) || a.item.localeCompare(b.item, 'ar') || a.sizeOrder - b.sizeOrder;
    });
  }

  // ================================================================ validation helpers

  function clean_(v, field, max, required) {
    var s = Text.cleanDisplay(v);
    if (required && !s) throw new AppError('ERR-VAL-REQUIRED', { field: field });
    if (max && s.length > max) throw new AppError('ERR-VAL-LENGTH', { field: field, max: max });
    return s;
  }

  function aliases_(v) {
    var list = Text.splitAliases(v);
    var s = list.join('، ');
    if (s.length > 300) throw new AppError('ERR-VAL-LENGTH', { field: 'الأسماء البديلة', max: 300 });
    return s;
  }

  function active_(rows, idField, id, label) {
    var r = rows.filter(function (x) { return x[idField] === id; })[0];
    if (!r || r.Status !== ACTIVE) throw new AppError('ERR-REF-INVALID', { field: label });
    return r;
  }

  function minOf_(v) {
    var n = CatalogLogic.parseMin(v);
    if (n !== n) throw new AppError('ERR-VAL-TYPE', { field: 'الحد الأدنى' }); // NaN
    return n === null ? 0 : n;
  }

  function checkVersion_(row, version) {
    if (version !== undefined && version !== null && Number(version) !== Number(row.Version || 1)) {
      throw new AppError('ERR-SYS-CONFLICT');
    }
  }

  function throwConflict_(c) { throw new AppError(c.code, c.params, c.itemId ? { itemId: c.itemId } : null); }

  /** 'NONE' | 'CANCELLED_ONLY' | 'ACTIVE' for an item's transaction history. */
  function historyState_(itemId, skus, bal) {
    var mine = skus.filter(function (k) { return k.ItemID === itemId; }).map(function (k) { return k.SkuID; });
    var touched = mine.some(function (id) { return bal[id] && bal[id].LastTxnDate; });
    if (!touched) return 'NONE';
    var set = {};
    mine.forEach(function (id) { set[id] = true; });
    var activeLine = Db.readColumns('TxnLines', ['SkuID', 'Status']).some(function (l) { return set[l.SkuID] && l.Status === ACTIVE; });
    return activeLine ? 'ACTIVE' : 'CANCELLED_ONLY';
  }

  /** New SKU + zero-balance rows for (itemId, sizeIds). Lock must be held. */
  function addSkus_(itemId, sizeIds, actor, now) {
    if (!sizeIds.length) return [];
    var ids = Counters.nextCodes('SKU', sizeIds.length);
    var skuRows = sizeIds.map(function (sz, i) {
      return { SkuID: ids[i], ItemID: itemId, SizeID: sz, MinStockOverride: '', Status: ACTIVE, Version: 1,
               CreatedBy: actor, CreatedAt: now };
    });
    Db.append('ItemSizes', skuRows);
    Db.append('Balances', ids.map(function (id) { return { SkuID: id, Qty: 0, LastTxnDate: '', UpdatedAt: now }; }));
    return ids;
  }

  function defaultSeason_(seasons) {
    var k = Text.normalizeKey('غير محدد');
    var s = seasons.filter(function (x) { return Text.normalizeKey(x.Name) === k && x.Status === ACTIVE; })[0];
    return s ? s.SeasonID : '';
  }

  // ================================================================ items

  function createItem(ctx, p) {
    var ref0 = load();
    var name = clean_(p.name, 'اسم الصنف', 100, true);
    if (p.category !== 'M' && p.category !== 'F') throw new AppError('ERR-REF-INVALID', { field: 'الفئة' });
    var unit = active_(ref0.units, 'UnitID', p.unitId, 'الوحدة');
    var group = active_(ref0.groups, 'GroupID', p.groupId, 'مجموعة المقاسات');
    var seasonId = p.seasonId ? active_(ref0.seasons, 'SeasonID', p.seasonId, 'الموسم').SeasonID : defaultSeason_(ref0.seasons);
    var aliases = aliases_(p.aliases);
    var notes = clean_(p.notes || '', 'ملاحظات', 500, false);
    var minStock = minOf_(p.minStock);

    var groupSizes = ref0.sizes.filter(function (z) { return z.GroupID === group.GroupID && z.Status === ACTIVE; });
    var sizeIds;
    if (group.IsSystem) sizeIds = [''];
    else {
      var allowed = {};
      groupSizes.forEach(function (z) { allowed[z.SizeID] = true; });
      sizeIds = Array.isArray(p.sizeIds) ? p.sizeIds.filter(function (id) { return allowed[id]; })
                                         : groupSizes.map(function (z) { return z.SizeID; });
      if (!sizeIds.length) throw new AppError('ERR-ITM-NOSIZES');
    }

    // Optional first quantities (decision C): item + a real IN transaction in one operation.
    var labels = {};
    groupSizes.forEach(function (z) { labels[z.SizeID] = z.Label; });
    var initial = Txn.initialLines(p.initialQty, sizeIds, name, labels, !!p.confirmLarge);

    function writeItem_(op) {
      var items = Db.readAll('Items'); // fresh, inside the lock (duplicate layer 3)
      var cand = { ItemID: null, Name: name, Category: p.category, Aliases: aliases };
      var c = CatalogLogic.itemConflict(cand, items);
      if (c) throwConflict_(c);
      var similar = CatalogLogic.similarItems(cand, items);
      if (similar.length && !p.confirmSimilar) {
        throw new AppError('ERR-ITM-SIMILAR', { names: similar.map(function (x) { return '«' + x.name + '»'; }).join('، ') },
                           { similar: similar });
      }
      var now = new Date(), actor = ctx.user.userId;
      var itemId = Counters.nextCodes('ITM', 1)[0];
      if (op) Journal.note(op, { itemId: itemId }); // recovery removes the item if the IN part fails
      var skuIds = addSkus_(itemId, sizeIds, actor, now);
      var row = { ItemID: itemId, Name: name, Category: p.category, UnitID: unit.UnitID, SizeGroupID: group.GroupID,
                  SeasonID: seasonId, MinStock: minStock, Aliases: aliases, Notes: notes, Status: ACTIVE, Version: 1,
                  CreatedBy: actor, CreatedAt: now };
      Db.append('Items', [row]); // commit point: the item becomes visible only now
      Audit.log({ event: 'ITEM_CREATED', entity: 'Item', entityId: itemId,
                  after: { name: name, category: p.category, unit: unit.Name, group: group.Name, sizes: sizeIds.length,
                           minStock: minStock, aliases: aliases },
                  details: similar.length ? 'حُفظ رغم وجود تشابه مع: ' + similar.map(function (x) { return x.name; }).join('، ') : '' });
      var skuBySize = {};
      sizeIds.forEach(function (sz, i) { skuBySize[sz] = skuIds[i]; });
      return { itemId: itemId, skuBySize: skuBySize };
    }

    var result;
    try {
      result = initial.length
        ? Txn.createItemWithIn(ctx, { lines: initial, unitId: unit.UnitID, category: p.category }, writeItem_)
        : Writes.run(ctx, 'ITEM_CREATE', function () { return { itemId: writeItem_(null).itemId }; });
    } finally {
      invalidate();
    }
    return result;
  }

  function updateItem(ctx, p) {
    var ref0 = load();
    var isAdmin = ctx.user.role === Config.ROLES.ADMIN;
    var res = Writes.run(ctx, 'ITEM_UPDATE', function () {
      var items = Db.readAll('Items');
      var row = items.filter(function (x) { return x.ItemID === p.itemId; })[0];
      if (!row) throw new AppError('ERR-ITM-NOTFOUND');
      if (row.Status !== ACTIVE) throw new AppError('ERR-ITM-ARCHIVEDEDIT');
      checkVersion_(row, p.version);

      var upd = {}, before = {}, after = {};
      function set(field, value, label) {
        if (value === undefined || value === row[field]) return;
        upd[field] = value; before[label] = row[field]; after[label] = value;
      }
      if (p.name !== undefined) set('Name', clean_(p.name, 'اسم الصنف', 100, true), 'name');
      if (p.aliases !== undefined) set('Aliases', aliases_(p.aliases), 'aliases');
      if (p.notes !== undefined) set('Notes', clean_(p.notes, 'ملاحظات', 500, false), 'notes');
      if (p.minStock !== undefined) set('MinStock', minOf_(p.minStock), 'minStock');
      if (p.seasonId !== undefined) set('SeasonID', active_(ref0.seasons, 'SeasonID', p.seasonId, 'الموسم').SeasonID, 'season');

      // Locked after the first transaction: category, unit, size group.
      var lockedChanges = [];
      if (p.category !== undefined && p.category !== row.Category) {
        if (p.category !== 'M' && p.category !== 'F') throw new AppError('ERR-REF-INVALID', { field: 'الفئة' });
        lockedChanges.push(['Category', p.category, 'الفئة']);
      }
      if (p.unitId !== undefined && p.unitId !== row.UnitID) {
        lockedChanges.push(['UnitID', active_(ref0.units, 'UnitID', p.unitId, 'الوحدة').UnitID, 'الوحدة']);
      }
      var newGroup = null;
      if (p.groupId !== undefined && p.groupId !== row.SizeGroupID) {
        newGroup = active_(ref0.groups, 'GroupID', p.groupId, 'مجموعة المقاسات');
        lockedChanges.push(['SizeGroupID', newGroup.GroupID, 'مجموعة المقاسات']);
      }
      var skus = Db.readAll('ItemSizes');
      if (lockedChanges.length) {
        var history = historyState_(row.ItemID, skus, balances_());
        lockedChanges.forEach(function (lc) {
          var err = CatalogLogic.lockedFieldCheck(lc[2], history, isAdmin);
          if (err) throw new AppError(err.code, err.params);
          set(lc[0], lc[1], lc[0]);
        });
      }

      if (upd.Name !== undefined || upd.Aliases !== undefined || upd.Category !== undefined) {
        var cand = { ItemID: row.ItemID, Name: upd.Name || row.Name, Category: upd.Category || row.Category,
                     Aliases: upd.Aliases !== undefined ? upd.Aliases : row.Aliases };
        var c = CatalogLogic.itemConflict(cand, items);
        if (c) throwConflict_(c);
        var similar = CatalogLogic.similarItems(cand, items);
        if (similar.length && !p.confirmSimilar && upd.Name !== undefined) {
          throw new AppError('ERR-ITM-SIMILAR', { names: similar.map(function (x) { return '«' + x.name + '»'; }).join('، ') },
                             { similar: similar });
        }
      }
      if (!Object.keys(upd).length) return { itemId: row.ItemID, unchanged: true };

      var now = new Date();
      if (newGroup) {
        // Allowed only without active history: retire the old sizes, create the new ones.
        skus.filter(function (k) { return k.ItemID === row.ItemID && k.Status === ACTIVE; }).forEach(function (k) {
          Db.writeCells('ItemSizes', k._row, { Status: ARCHIVED, UpdatedBy: ctx.user.userId, UpdatedAt: now });
        });
        var ids = newGroup.IsSystem ? [''] : ref0.sizes.filter(function (z) { return z.GroupID === newGroup.GroupID && z.Status === ACTIVE; })
          .map(function (z) { return z.SizeID; });
        addSkus_(row.ItemID, ids, ctx.user.userId, now);
      }
      upd.Version = (row.Version || 1) + 1;
      upd.UpdatedBy = ctx.user.userId;
      upd.UpdatedAt = now;
      Db.writeCells('Items', row._row, upd);
      Audit.log({ event: 'ITEM_UPDATED', entity: 'Item', entityId: row.ItemID, before: before, after: after });
      return { itemId: row.ItemID };
    });
    invalidate();
    return res;
  }

  /** Enable/disable sizes of an item; set per-size minimums. */
  /**
   * «+ مقاس وصل لأول مرة» (in.add): switch ON sizes of the item's own size group — nothing
   * else. No switching off, no minimums: those stay with items.manage (setItemSizes).
   * Sizes already on are ignored, so a repeated request changes nothing.
   */
  function addItemSizes(ctx, p) {
    var ref0 = load();
    var res = Writes.run(ctx, 'ITEM_SIZES_ADD', function () {
      var row = Db.readAll('Items').filter(function (x) { return x.ItemID === p.itemId; })[0];
      if (!row) throw new AppError('ERR-ITM-NOTFOUND');
      if (row.Status !== ACTIVE) throw new AppError('ERR-ITM-ARCHIVEDEDIT');
      var group = ref0.groups.filter(function (g) { return g.GroupID === row.SizeGroupID; })[0];
      if (!group || group.IsSystem) throw new AppError('ERR-ITM-NOSIZES');
      var allowed = {};
      ref0.sizes.forEach(function (z) { if (z.GroupID === group.GroupID && z.Status === ACTIVE) allowed[z.SizeID] = true; });
      var want = (Array.isArray(p.sizeIds) ? p.sizeIds : []).filter(function (id) { return allowed[id]; });
      if (!want.length) throw new AppError('ERR-ITM-NOSIZES');
      var bySize = {};
      Db.readAll('ItemSizes').filter(function (k) { return k.ItemID === row.ItemID; }).forEach(function (k) { bySize[k.SizeID] = k; });
      var now = new Date(), actor = ctx.user.userId, added = [], toCreate = [];
      want.forEach(function (id) {
        var k = bySize[id];
        if (k && k.Status === ACTIVE) return;
        if (k) Db.writeCells('ItemSizes', k._row, { Status: ACTIVE, UpdatedBy: actor, UpdatedAt: now });
        else toCreate.push(id);
        added.push(id);
      });
      if (!added.length) return { itemId: row.ItemID, added: [] };
      addSkus_(row.ItemID, toCreate, actor, now);
      // A full sizes window opened earlier must not silently undo this: its version is now stale.
      Db.writeCells('Items', row._row, { Version: (row.Version || 1) + 1, UpdatedBy: actor, UpdatedAt: now });
      Audit.log({ event: 'ITEM_SIZES_CHANGED', entity: 'Item', entityId: row.ItemID, after: { enabled: added, disabled: [], mins: [] },
                  details: 'مقاس وصل لأول مرة (من نموذج التوريد)' });
      return { itemId: row.ItemID, added: added };
    });
    invalidate();
    return res;
  }

  function setItemSizes(ctx, p) {
    var ref0 = load();
    var res = Writes.run(ctx, 'ITEM_SIZES', function () {
      var items = Db.readAll('Items');
      var row = items.filter(function (x) { return x.ItemID === p.itemId; })[0];
      if (!row) throw new AppError('ERR-ITM-NOTFOUND');
      if (row.Status !== ACTIVE) throw new AppError('ERR-ITM-ARCHIVEDEDIT');
      checkVersion_(row, p.version);
      var group = ref0.groups.filter(function (g) { return g.GroupID === row.SizeGroupID; })[0];
      var skus = Db.readAll('ItemSizes').filter(function (k) { return k.ItemID === row.ItemID; });
      var bal = balances_();
      var now = new Date(), actor = ctx.user.userId;
      var changes = { enabled: [], disabled: [], mins: [] };

      if (!group.IsSystem && Array.isArray(p.sizeIds)) {
        var allowed = {};
        ref0.sizes.forEach(function (z) { if (z.GroupID === group.GroupID && z.Status === ACTIVE) allowed[z.SizeID] = z; });
        var want = {};
        p.sizeIds.forEach(function (id) { if (allowed[id]) want[id] = true; });
        if (!Object.keys(want).length) throw new AppError('ERR-ITM-NOSIZES');
        var bySize = {};
        skus.forEach(function (k) { bySize[k.SizeID] = k; });
        skus.forEach(function (k) {
          if (k.Status === ACTIVE && !want[k.SizeID]) {
            var qty = bal[k.SkuID] ? Number(bal[k.SkuID].Qty) || 0 : 0;
            if (qty !== 0) {
              var z = ref0.sizes.filter(function (s) { return s.SizeID === k.SizeID; })[0];
              throw new AppError('ERR-ITM-SIZEBAL', { size: z ? z.Label : k.SizeID, qty: qty });
            }
            Db.writeCells('ItemSizes', k._row, { Status: ARCHIVED, UpdatedBy: actor, UpdatedAt: now });
            changes.disabled.push(k.SizeID);
          }
        });
        var toCreate = [];
        Object.keys(want).forEach(function (id) {
          var k = bySize[id];
          if (k && k.Status !== ACTIVE) {
            Db.writeCells('ItemSizes', k._row, { Status: ACTIVE, UpdatedBy: actor, UpdatedAt: now });
            changes.enabled.push(id);
          } else if (!k) { toCreate.push(id); changes.enabled.push(id); }
        });
        addSkus_(row.ItemID, toCreate, actor, now);
      }

      if (p.minOverrides && typeof p.minOverrides === 'object') {
        skus.forEach(function (k) {
          if (!Object.prototype.hasOwnProperty.call(p.minOverrides, k.SkuID)) return;
          var v = CatalogLogic.parseMin(p.minOverrides[k.SkuID]);
          if (v !== v) throw new AppError('ERR-VAL-TYPE', { field: 'الحد الأدنى للمقاس' });
          var cur = k.MinStockOverride === null || k.MinStockOverride === undefined ? '' : k.MinStockOverride;
          var next = v === null ? '' : v;
          if (String(cur) === String(next)) return;
          Db.writeCells('ItemSizes', k._row, { MinStockOverride: next, UpdatedBy: actor, UpdatedAt: now });
          changes.mins.push({ skuId: k.SkuID, before: cur, after: next });
        });
      }
      Db.writeCells('Items', row._row, { Version: (row.Version || 1) + 1, UpdatedBy: actor, UpdatedAt: now });
      Audit.log({ event: 'ITEM_SIZES_CHANGED', entity: 'Item', entityId: row.ItemID, after: changes });
      return { itemId: row.ItemID };
    });
    invalidate();
    return res;
  }

  function setItemStatus_(ctx, p, status) {
    var res = Writes.run(ctx, status === ACTIVE ? 'ITEM_REACTIVATE' : 'ITEM_ARCHIVE', function () {
      var items = Db.readAll('Items');
      var row = items.filter(function (x) { return x.ItemID === p.itemId; })[0];
      if (!row) throw new AppError('ERR-ITM-NOTFOUND');
      checkVersion_(row, p.version);
      if (row.Status === status) return { itemId: row.ItemID };
      if (status === ARCHIVED) {
        var bal = balances_();
        var hasStock = Db.readAll('ItemSizes').some(function (k) {
          return k.ItemID === row.ItemID && bal[k.SkuID] && Number(bal[k.SkuID].Qty) !== 0;
        });
        if (hasStock) throw new AppError('ERR-ITM-HASBAL');
      } else {
        var c = CatalogLogic.itemConflict({ ItemID: row.ItemID, Name: row.Name, Category: row.Category, Aliases: row.Aliases },
          items.filter(function (x) { return x.Status === ACTIVE; }));
        if (c) throwConflict_(c);
      }
      Db.writeCells('Items', row._row, { Status: status, Version: (row.Version || 1) + 1, UpdatedBy: ctx.user.userId, UpdatedAt: new Date() });
      Audit.log({ event: status === ACTIVE ? 'ITEM_REACTIVATED' : 'ITEM_ARCHIVED', entity: 'Item', entityId: row.ItemID,
                  before: { status: row.Status }, after: { status: status } });
      return { itemId: row.ItemID };
    });
    invalidate();
    return res;
  }

  /**
   * "Smart delete" (client asked for delete):
   *  - never had any movement (even cancelled) -> permanently deleted
   *  - has history -> archived instead (history kept); requires zero stock
   * Returns { itemId, mode: 'DELETED' | 'ARCHIVED' }.
   */
  function deleteItem(ctx, p) {
    var res = Writes.run(ctx, 'ITEM_DELETE', function () {
      var items = Db.readAll('Items');
      var row = items.filter(function (x) { return x.ItemID === p.itemId; })[0];
      if (!row) throw new AppError('ERR-ITM-NOTFOUND');
      checkVersion_(row, p.version);
      var skus = Db.readAll('ItemSizes').filter(function (k) { return k.ItemID === row.ItemID; });
      var ids = {};
      skus.forEach(function (k) { ids[k.SkuID] = true; });
      var balRows = Db.readAll('Balances').filter(function (b) { return ids[b.SkuID]; });
      // Defensive: any non-zero balance also counts as history (stock is never deleted).
      var touched = balRows.some(function (b) { return b.LastTxnDate || Number(b.Qty) !== 0; }) ||
        Db.readColumns('TxnLines', ['SkuID']).some(function (l) { return ids[l.SkuID]; });

      if (touched) {
        if (balRows.some(function (b) { return Number(b.Qty) !== 0; })) throw new AppError('ERR-ITM-HASBAL');
        if (row.Status !== ARCHIVED) {
          Db.writeCells('Items', row._row, { Status: ARCHIVED, Version: (row.Version || 1) + 1, UpdatedBy: ctx.user.userId, UpdatedAt: new Date() });
        }
        Audit.log({ event: 'ITEM_ARCHIVED', entity: 'Item', entityId: row.ItemID, before: { status: row.Status },
                    after: { status: ARCHIVED }, details: 'طُلب الحذف؛ تمت الأرشفة لأن الصنف مرتبط بحركات' });
        return { itemId: row.ItemID, mode: 'ARCHIVED' };
      }
      // No history at all: remove the item first (it disappears at once), then its SKUs and balances.
      Db.deleteRows('Items', [row._row]);
      Db.deleteRows('ItemSizes', skus.map(function (k) { return k._row; }));
      Db.deleteRows('Balances', balRows.map(function (b) { return b._row; }));
      Audit.log({ event: 'ITEM_DELETED', entity: 'Item', entityId: row.ItemID,
                  before: { name: row.Name, category: row.Category, unitId: row.UnitID, sizes: skus.length } });
      return { itemId: row.ItemID, mode: 'DELETED' };
    });
    invalidate();
    return res;
  }

  // ================================================================ size groups & sizes

  function createGroup(ctx, p) {
    var name = clean_(p.name, 'اسم المجموعة', 100, true);
    var res = Writes.run(ctx, 'SIZE_GROUP_CREATE', function () {
      var groups = Db.readAll('SizeGroups');
      if (CatalogLogic.nameTaken(name, groups, 'GroupID', null)) throw new AppError('ERR-GRP-DUP');
      var id = Counters.nextCodes('SG', 1)[0];
      var order = groups.reduce(function (m, g) { return Math.max(m, g.SortOrder || 0); }, 0) + 1;
      Db.append('SizeGroups', [{ GroupID: id, Name: name, Aliases: '', SortOrder: order, Status: ACTIVE, IsSystem: false,
                                 Version: 1, CreatedBy: ctx.user.userId, CreatedAt: new Date() }]);
      Audit.log({ event: 'SIZE_GROUP_CREATED', entity: 'SizeGroup', entityId: id, after: { name: name } });
      return { groupId: id };
    });
    invalidate();
    return res;
  }

  function updateGroup(ctx, p) {
    var res = Writes.run(ctx, 'SIZE_GROUP_UPDATE', function () {
      var groups = Db.readAll('SizeGroups');
      var g = groups.filter(function (x) { return x.GroupID === p.groupId; })[0];
      if (!g) throw new AppError('ERR-GRP-NOTFOUND');
      if (g.IsSystem) throw new AppError('ERR-GRP-SYSTEM');
      checkVersion_(g, p.version);
      var now = new Date(), upd = { Version: (g.Version || 1) + 1, UpdatedBy: ctx.user.userId, UpdatedAt: now };
      if (p.name !== undefined) {
        upd.Name = clean_(p.name, 'اسم المجموعة', 100, true);
        if (CatalogLogic.nameTaken(upd.Name, groups, 'GroupID', g.GroupID)) throw new AppError('ERR-GRP-DUP');
      }
      if (p.status === ARCHIVED || p.status === ACTIVE) {
        if (p.status === ARCHIVED) {
          var inUse = Db.readAll('Items').some(function (it) { return it.SizeGroupID === g.GroupID && it.Status === ACTIVE; });
          if (inUse) throw new AppError('ERR-GRP-INUSE');
        }
        upd.Status = p.status;
      }
      Db.writeCells('SizeGroups', g._row, upd);
      Audit.log({ event: 'SIZE_GROUP_UPDATED', entity: 'SizeGroup', entityId: g.GroupID,
                  before: { name: g.Name, status: g.Status }, after: { name: upd.Name || g.Name, status: upd.Status || g.Status } });
      return { groupId: g.GroupID };
    });
    invalidate();
    return res;
  }

  /** New size in a group; optionally enable it for some items of that group right away. */
  function createSize(ctx, p) {
    var label = clean_(p.label, 'المقاس', 30, true);
    var aliases = aliases_(p.aliases);
    var res = Writes.run(ctx, 'SIZE_CREATE', function () {
      var g = Db.readAll('SizeGroups').filter(function (x) { return x.GroupID === p.groupId; })[0];
      if (!g || g.Status !== ACTIVE) throw new AppError('ERR-GRP-NOTFOUND');
      if (g.IsSystem) throw new AppError('ERR-GRP-SYSTEM');
      var sizes = Db.readAll('Sizes');
      var c = CatalogLogic.sizeConflict({ SizeID: null, GroupID: g.GroupID, Label: label, Aliases: aliases }, sizes);
      if (c) throw new AppError(c.code, c.params);
      var id = Counters.nextCodes('SZ', 1)[0];
      var order = sizes.filter(function (z) { return z.GroupID === g.GroupID; })
        .reduce(function (m, z) { return Math.max(m, z.SortOrder || 0); }, 0) + 1;
      var now = new Date();
      Db.append('Sizes', [{ SizeID: id, GroupID: g.GroupID, Label: label, Aliases: aliases, SortOrder: order, Status: ACTIVE,
                            Version: 1, CreatedBy: ctx.user.userId, CreatedAt: now }]);
      var targets = Array.isArray(p.itemIds) ? Db.readAll('Items').filter(function (it) {
        return p.itemIds.indexOf(it.ItemID) >= 0 && it.SizeGroupID === g.GroupID && it.Status === ACTIVE;
      }) : [];
      targets.forEach(function (it) { addSkus_(it.ItemID, [id], ctx.user.userId, now); });
      Audit.log({ event: 'SIZE_CREATED', entity: 'Size', entityId: id,
                  after: { group: g.Name, label: label, aliases: aliases, enabledFor: targets.map(function (t) { return t.ItemID; }) } });
      return { sizeId: id, enabledFor: targets.length };
    });
    invalidate();
    return res;
  }

  function updateSize(ctx, p) {
    var res = Writes.run(ctx, 'SIZE_UPDATE', function () {
      var sizes = Db.readAll('Sizes');
      var z = sizes.filter(function (x) { return x.SizeID === p.sizeId; })[0];
      if (!z) throw new AppError('ERR-REF-INVALID', { field: 'المقاس' });
      checkVersion_(z, p.version);
      var now = new Date(), upd = { Version: (z.Version || 1) + 1, UpdatedBy: ctx.user.userId, UpdatedAt: now };
      if (p.label !== undefined || p.aliases !== undefined) {
        upd.Label = p.label !== undefined ? clean_(p.label, 'المقاس', 30, true) : z.Label;
        upd.Aliases = p.aliases !== undefined ? aliases_(p.aliases) : z.Aliases;
        var c = CatalogLogic.sizeConflict({ SizeID: z.SizeID, GroupID: z.GroupID, Label: upd.Label, Aliases: upd.Aliases }, sizes);
        if (c) throw new AppError(c.code, c.params);
      }
      if (p.status === ARCHIVED || p.status === ACTIVE) {
        if (p.status === ARCHIVED) {
          var bal = balances_();
          var skus = Db.readAll('ItemSizes').filter(function (k) { return k.SizeID === z.SizeID; });
          if (skus.some(function (k) { return bal[k.SkuID] && Number(bal[k.SkuID].Qty) !== 0; })) throw new AppError('ERR-SIZE-INUSE');
          skus.forEach(function (k) { if (k.Status === ACTIVE) Db.writeCells('ItemSizes', k._row, { Status: ARCHIVED, UpdatedAt: now }); });
        }
        upd.Status = p.status;
      }
      Db.writeCells('Sizes', z._row, upd);
      Audit.log({ event: 'SIZE_UPDATED', entity: 'Size', entityId: z.SizeID,
                  before: { label: z.Label, aliases: z.Aliases, status: z.Status },
                  after: { label: upd.Label || z.Label, aliases: upd.Aliases !== undefined ? upd.Aliases : z.Aliases, status: upd.Status || z.Status } });
      return { sizeId: z.SizeID };
    });
    invalidate();
    return res;
  }

  /** Display order of the sizes of one group (array of sizeIds, first = 1). */
  function reorderSizes(ctx, p) {
    var res = Writes.run(ctx, 'SIZE_REORDER', function () {
      var sizes = Db.readAll('Sizes').filter(function (z) { return z.GroupID === p.groupId; });
      var order = Array.isArray(p.sizeIds) ? p.sizeIds : [];
      sizes.forEach(function (z) {
        var pos = order.indexOf(z.SizeID);
        if (pos >= 0 && pos + 1 !== z.SortOrder) Db.writeCells('Sizes', z._row, { SortOrder: pos + 1 });
      });
      Audit.log({ event: 'SIZES_REORDERED', entity: 'SizeGroup', entityId: p.groupId, after: order });
      return { groupId: p.groupId };
    });
    invalidate();
    return res;
  }

  // ================================================================ smart delete (sizes, groups, units, seasons)
  // Same rule as items: never used -> permanently deleted; used by history -> archived;
  // anything holding stock -> refused. Lock must be held for the helpers.

  /** Balance rows of these SKUs, whether any holds stock, whether any was ever moved. */
  function skuUse_(skus) {
    var ids = {};
    skus.forEach(function (k) { ids[k.SkuID] = true; });
    var balRows = skus.length ? Db.readAll('Balances').filter(function (b) { return ids[b.SkuID]; }) : [];
    var hasStock = balRows.some(function (b) { return Number(b.Qty) !== 0; });
    var touched = hasStock || balRows.some(function (b) { return !!b.LastTxnDate; }) ||
      (skus.length > 0 && Db.readColumns('TxnLines', ['SkuID']).some(function (l) { return ids[l.SkuID]; }));
    return { balRows: balRows, hasStock: hasStock, touched: touched };
  }

  /**
   * Delete a size: refused if any item holds stock in it, or if it is the only
   * active size of an item; archived if it was ever moved; otherwise removed
   * permanently together with its (empty, never-moved) SKUs.
   * Returns { sizeId, mode: 'DELETED' | 'ARCHIVED', removedFrom }.
   */
  function deleteSize(ctx, p) {
    var res = Writes.run(ctx, 'SIZE_DELETE', function () {
      var z = Db.readAll('Sizes').filter(function (x) { return x.SizeID === p.sizeId; })[0];
      if (!z) throw new AppError('ERR-REF-INVALID', { field: 'المقاس' });
      checkVersion_(z, p.version);
      var allSkus = Db.readAll('ItemSizes');
      var skus = allSkus.filter(function (k) { return k.SizeID === z.SizeID; });
      var use = skuUse_(skus);
      if (use.hasStock) throw new AppError('ERR-SIZE-INUSE');
      var now = new Date();
      if (use.touched) {
        skus.forEach(function (k) { if (k.Status === ACTIVE) Db.writeCells('ItemSizes', k._row, { Status: ARCHIVED, UpdatedAt: now }); });
        if (z.Status !== ARCHIVED) {
          Db.writeCells('Sizes', z._row, { Status: ARCHIVED, Version: (z.Version || 1) + 1, UpdatedBy: ctx.user.userId, UpdatedAt: now });
        }
        Audit.log({ event: 'SIZE_UPDATED', entity: 'Size', entityId: z.SizeID, before: { status: z.Status },
                    after: { status: ARCHIVED }, details: 'طُلب الحذف؛ تمت الأرشفة لأن المقاس مرتبط بحركات' });
        return { sizeId: z.SizeID, mode: 'ARCHIVED', removedFrom: 0 };
      }
      // An item must keep at least one active size.
      var itemIds = {};
      skus.forEach(function (k) { itemIds[k.ItemID] = true; });
      var lonelyId = Object.keys(itemIds).filter(function (id) {
        return !allSkus.some(function (k) { return k.ItemID === id && k.SizeID !== z.SizeID && k.Status === ACTIVE; });
      })[0];
      if (lonelyId) {
        var lonely = Db.readAll('Items').filter(function (it) { return it.ItemID === lonelyId; })[0];
        throw new AppError('ERR-SIZE-LASTSIZE', { label: z.Label, item: lonely ? lonely.Name : lonelyId });
      }
      // SKUs and balances first, the size row last (a partial failure leaves only harmless leftovers).
      Db.deleteRows('ItemSizes', skus.map(function (k) { return k._row; }));
      Db.deleteRows('Balances', use.balRows.map(function (b) { return b._row; }));
      Db.deleteRows('Sizes', [z._row]);
      var removedFrom = Object.keys(itemIds).length;
      Audit.log({ event: 'SIZE_DELETED', entity: 'Size', entityId: z.SizeID,
                  before: { group: z.GroupID, label: z.Label, aliases: z.Aliases, removedFromItems: Object.keys(itemIds) } });
      return { sizeId: z.SizeID, mode: 'DELETED', removedFrom: removedFrom };
    });
    invalidate();
    return res;
  }

  /**
   * Delete a size group: the system group never; refused while active items use it;
   * archived if only archived items use it; otherwise removed with its sizes.
   * Returns { groupId, mode: 'DELETED' | 'ARCHIVED' }.
   */
  function deleteGroup(ctx, p) {
    var res = Writes.run(ctx, 'SIZE_GROUP_DELETE', function () {
      var g = Db.readAll('SizeGroups').filter(function (x) { return x.GroupID === p.groupId; })[0];
      if (!g) throw new AppError('ERR-GRP-NOTFOUND');
      if (g.IsSystem) throw new AppError('ERR-GRP-SYSTEM');
      checkVersion_(g, p.version);
      var users = Db.readAll('Items').filter(function (it) { return it.SizeGroupID === g.GroupID; });
      if (users.some(function (it) { return it.Status === ACTIVE; })) throw new AppError('ERR-GRP-INUSE');
      var sizes = Db.readAll('Sizes').filter(function (z) { return z.GroupID === g.GroupID; });
      var sizeIds = {};
      sizes.forEach(function (z) { sizeIds[z.SizeID] = true; });
      // Defensive: SKUs pointing at these sizes also mean "in use".
      var hasSkus = Db.readAll('ItemSizes').some(function (k) { return sizeIds[k.SizeID]; });
      if (users.length || hasSkus) {
        if (g.Status !== ARCHIVED) {
          Db.writeCells('SizeGroups', g._row, { Status: ARCHIVED, Version: (g.Version || 1) + 1, UpdatedBy: ctx.user.userId, UpdatedAt: new Date() });
        }
        Audit.log({ event: 'SIZE_GROUP_UPDATED', entity: 'SizeGroup', entityId: g.GroupID, before: { status: g.Status },
                    after: { status: ARCHIVED }, details: 'طُلب الحذف؛ تمت الأرشفة لأن المجموعة مرتبطة بأصناف مؤرشفة' });
        return { groupId: g.GroupID, mode: 'ARCHIVED' };
      }
      Db.deleteRows('Sizes', sizes.map(function (z) { return z._row; }));
      Db.deleteRows('SizeGroups', [g._row]);
      Audit.log({ event: 'SIZE_GROUP_DELETED', entity: 'SizeGroup', entityId: g.GroupID,
                  before: { name: g.Name, sizes: sizes.map(function (z) { return z.Label; }) } });
      return { groupId: g.GroupID, mode: 'DELETED' };
    });
    invalidate();
    return res;
  }

  // ================================================================ units & seasons (admin)

  var LISTS = {
    unit: { table: 'Units', id: 'UnitID', prefix: 'UNT', itemField: 'UnitID', label: 'الوحدة' },
    season: { table: 'Seasons', id: 'SeasonID', prefix: 'SSN', itemField: 'SeasonID', label: 'الموسم' }
  };

  function saveListValue(ctx, p) {
    var def = LISTS[p.kind];
    if (!def) throw new AppError('ERR-API-BAD');
    var res = Writes.run(ctx, 'LIST_SAVE', function () {
      var rows = Db.readAll(def.table);
      var now = new Date();
      if (!p.id) {
        var name = clean_(p.name, def.label, 50, true);
        if (CatalogLogic.nameTaken(name, rows, def.id, null)) throw new AppError('ERR-LST-DUP', { name: name });
        var id = Counters.nextCodes(def.prefix, 1)[0];
        var obj = { Name: name, SortOrder: rows.length + 1, Status: ACTIVE, Version: 1, CreatedBy: ctx.user.userId, CreatedAt: now };
        obj[def.id] = id;
        Db.append(def.table, [obj]);
        Audit.log({ event: 'LIST_VALUE_CREATED', entity: def.table, entityId: id, after: { name: name } });
        return { id: id };
      }
      var row = rows.filter(function (r) { return r[def.id] === p.id; })[0];
      if (!row) throw new AppError('ERR-REF-INVALID', { field: def.label });
      checkVersion_(row, p.version);
      var upd = { Version: (row.Version || 1) + 1, UpdatedBy: ctx.user.userId, UpdatedAt: now };
      if (p.name !== undefined) {
        upd.Name = clean_(p.name, def.label, 50, true);
        if (CatalogLogic.nameTaken(upd.Name, rows, def.id, row[def.id])) throw new AppError('ERR-LST-DUP', { name: upd.Name });
      }
      if (p.status === ARCHIVED) {
        var used = Db.readAll('Items').some(function (it) { return it[def.itemField] === row[def.id] && it.Status === ACTIVE; });
        if (used) throw new AppError('ERR-LST-INUSE', { name: row.Name });
        upd.Status = ARCHIVED;
      } else if (p.status === ACTIVE) upd.Status = ACTIVE;
      Db.writeCells(def.table, row._row, upd);
      Audit.log({ event: 'LIST_VALUE_UPDATED', entity: def.table, entityId: row[def.id],
                  before: { name: row.Name, status: row.Status }, after: { name: upd.Name || row.Name, status: upd.Status || row.Status } });
      return { id: row[def.id] };
    });
    invalidate();
    return res;
  }

  /**
   * Delete a unit or season: refused while active items use it; archived if only
   * archived items (or, for units, transaction-line snapshots) refer to it;
   * otherwise removed permanently. Returns { id, mode: 'DELETED' | 'ARCHIVED' }.
   */
  function deleteListValue(ctx, p) {
    var def = LISTS[p.kind];
    if (!def) throw new AppError('ERR-API-BAD');
    var res = Writes.run(ctx, 'LIST_DELETE', function () {
      var row = Db.readAll(def.table).filter(function (r) { return r[def.id] === p.id; })[0];
      if (!row) throw new AppError('ERR-REF-INVALID', { field: def.label });
      checkVersion_(row, p.version);
      var id = row[def.id];
      var users = Db.readAll('Items').filter(function (it) { return it[def.itemField] === id; });
      if (users.some(function (it) { return it.Status === ACTIVE; })) throw new AppError('ERR-LST-INUSE', { name: row.Name });
      var inLines = def.table === 'Units' && Db.readColumns('TxnLines', ['UnitID']).some(function (l) { return l.UnitID === id; });
      if (users.length || inLines) {
        if (row.Status !== ARCHIVED) {
          Db.writeCells(def.table, row._row, { Status: ARCHIVED, Version: (row.Version || 1) + 1, UpdatedBy: ctx.user.userId, UpdatedAt: new Date() });
        }
        Audit.log({ event: 'LIST_VALUE_UPDATED', entity: def.table, entityId: id, before: { status: row.Status },
                    after: { status: ARCHIVED }, details: 'طُلب الحذف؛ تمت الأرشفة لأن القيمة مرتبطة بأصناف مؤرشفة أو بحركات' });
        return { id: id, mode: 'ARCHIVED' };
      }
      Db.deleteRows(def.table, [row._row]);
      Audit.log({ event: 'LIST_VALUE_DELETED', entity: def.table, entityId: id, before: { name: row.Name } });
      return { id: id, mode: 'DELETED' };
    });
    invalidate();
    return res;
  }

  return {
    load: load, invalidate: invalidate, resetMemo: resetMemo, ref: ref, itemsList: itemsList, stockList: stockList,
    createItem: createItem, updateItem: updateItem, setItemSizes: setItemSizes, addItemSizes: addItemSizes,
    archiveItem: function (ctx, p) { return setItemStatus_(ctx, p, ARCHIVED); },
    reactivateItem: function (ctx, p) { return setItemStatus_(ctx, p, ACTIVE); },
    deleteItem: deleteItem,
    createGroup: createGroup, updateGroup: updateGroup, createSize: createSize, updateSize: updateSize,
    reorderSizes: reorderSizes, saveListValue: saveListValue,
    deleteSize: deleteSize, deleteGroup: deleteGroup, deleteListValue: deleteListValue
  };
})();
