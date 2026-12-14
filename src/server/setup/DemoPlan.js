/**
 * DemoPlan — builds realistic test data for the page-by-page review (pure, no sheet
 * access; DemoData.js writes it). About two years of work: ~60 items, ~250 sizes,
 * four supply batches (summer / winter), ~1,500 issues on working days, a few
 * late registrations and cancellations. Deterministic for a given seed.
 *
 * The balances are simulated in business-date order exactly as the system counts
 * them (an issue never takes more than is available), and the expected totals are
 * returned so the screens can be checked against numbers computed independently.
 *
 * Temporary ids («I1», «K1») are replaced by real codes by the caller.
 */
var DemoPlan = (function () {
  'use strict';

  // [name, category, kind, unit, season, minStock, sizes (letters/shoes subset), aliases]
  // kind: L = letter sizes, S = shoe sizes, A = age sizes, N = no size
  var LET5 = ['S', 'M', 'L', 'XL', '2XL'], LET6 = ['S', 'M', 'L', 'XL', '2XL', '3XL'], LET3 = ['M', 'L', 'XL'];
  var SHOE_M = ['39', '40', '41', '42', '43', '44', '45'], SHOE_F = ['36', '37', '38', '39', '40', '41'];
  var AGES = ['11-12', '13-14', '15-16'];
  var TEMPLATES = [
    ['ثوب رجالي صيفي', 'M', 'L', 'قطعة', 'صيفي', 10, LET6],
    ['ثوب رجالي شتوي', 'M', 'L', 'قطعة', 'شتوي', 10, LET6],
    ['سروال قطني رجالي', 'M', 'L', 'قطعة', 'جميع المواسم', 10, LET5],
    ['فانيلة داخلية رجالية', 'M', 'L', 'درزن', 'جميع المواسم', 3, LET5],
    ['ملابس داخلية رجالية', 'M', 'L', 'درزن', 'جميع المواسم', 3, LET5],
    ['شماغ أحمر', 'M', 'N', 'قطعة', 'شتوي', 15],
    ['شماغ أبيض', 'M', 'N', 'قطعة', 'صيفي', 15, null, 'غترة'],
    ['طاقية', 'M', 'N', 'درزن', 'جميع المواسم', 2],
    ['جوارب رجالية', 'M', 'N', 'درزن', 'جميع المواسم', 3, null, 'شراب رجالي'],
    ['حذاء رجالي', 'M', 'S', 'قطعة', 'جميع المواسم', 3, SHOE_M],
    ['حذاء رياضي رجالي', 'M', 'S', 'قطعة', 'جميع المواسم', 3, SHOE_M],
    ['شبشب رجالي', 'M', 'S', 'قطعة', 'صيفي', 3, SHOE_M],
    ['صندل رجالي', 'M', 'S', 'قطعة', 'صيفي', 3, SHOE_M],
    ['بيجامة رجالية قطن', 'M', 'L', 'قطعة', 'صيفي', 5, LET5],
    ['بيجامة رجالية شتوية', 'M', 'L', 'قطعة', 'شتوي', 5, LET5],
    ['جاكيت شتوي رجالي', 'M', 'L', 'قطعة', 'شتوي', 5, LET5],
    ['فروة', 'M', 'L', 'قطعة', 'شتوي', 3, LET3],
    ['تيشيرت رجالي', 'M', 'L', 'قطعة', 'صيفي', 10, LET6, 'تي شيرت رجالي'],
    ['بنطلون رياضي رجالي', 'M', 'L', 'قطعة', 'جميع المواسم', 5, LET5],
    ['شورت رجالي', 'M', 'L', 'قطعة', 'صيفي', 5, LET5],
    ['كنزة صوف رجالية', 'M', 'L', 'قطعة', 'شتوي', 5, LET5],
    ['رداء مرضى رجالي', 'M', 'L', 'قطعة', 'جميع المواسم', 10, LET6],
    ['بشت', 'M', 'L', 'قطعة', 'شتوي', 2, LET3],
    ['حزام رجالي', 'M', 'N', 'قطعة', 'جميع المواسم', 5],
    ['قبعة صوف', 'M', 'N', 'قطعة', 'شتوي', 5],
    ['قفازات صوف رجالية', 'M', 'N', 'درزن', 'شتوي', 2],
    ['شال رجالي', 'M', 'N', 'قطعة', 'شتوي', 5],
    ['ثوب أولاد', 'M', 'A', 'قطعة', 'جميع المواسم', 5, AGES],
    ['تيشيرت أولاد', 'M', 'A', 'قطعة', 'صيفي', 5, AGES],
    ['عباءة نسائية', 'F', 'L', 'قطعة', 'جميع المواسم', 10, LET5],
    ['طرحة سوداء', 'F', 'N', 'قطعة', 'جميع المواسم', 15, null, 'شيلة'],
    ['حجاب قطني', 'F', 'N', 'درزن', 'جميع المواسم', 3],
    ['نقاب', 'F', 'N', 'قطعة', 'جميع المواسم', 10],
    ['إسدال صلاة', 'F', 'N', 'قطعة', 'جميع المواسم', 5],
    ['جلابية نسائية صيفية', 'F', 'L', 'قطعة', 'صيفي', 8, LET6],
    ['جلابية نسائية شتوية', 'F', 'L', 'قطعة', 'شتوي', 8, LET6],
    ['بيجامة نسائية قطن', 'F', 'L', 'قطعة', 'صيفي', 5, LET5],
    ['بيجامة نسائية شتوية', 'F', 'L', 'قطعة', 'شتوي', 5, LET5],
    ['فستان منزلي', 'F', 'L', 'قطعة', 'صيفي', 5, LET5],
    ['تنورة طويلة', 'F', 'L', 'قطعة', 'جميع المواسم', 5, LET5],
    ['بلوزة نسائية', 'F', 'L', 'قطعة', 'جميع المواسم', 5, LET5],
    ['بنطلون قطني نسائي', 'F', 'L', 'قطعة', 'جميع المواسم', 5, LET5],
    ['قميص نوم', 'F', 'L', 'قطعة', 'صيفي', 5, LET5],
    ['روب منزلي', 'F', 'L', 'قطعة', 'شتوي', 3, LET3],
    ['طقم رياضي نسائي', 'F', 'L', 'قطعة', 'جميع المواسم', 3, LET5],
    ['جاكيت شتوي نسائي', 'F', 'L', 'قطعة', 'شتوي', 5, LET5],
    ['كنزة صوف نسائية', 'F', 'L', 'قطعة', 'شتوي', 5, LET5],
    ['رداء مرضى نسائي', 'F', 'L', 'قطعة', 'جميع المواسم', 10, LET6],
    ['ملابس داخلية نسائية', 'F', 'L', 'درزن', 'جميع المواسم', 3, LET5],
    ['جوارب نسائية', 'F', 'N', 'درزن', 'جميع المواسم', 3, null, 'شراب نسائي'],
    ['بونيه قطني', 'F', 'N', 'درزن', 'جميع المواسم', 2],
    ['شال نسائي', 'F', 'N', 'قطعة', 'شتوي', 5],
    ['قفازات نسائية', 'F', 'N', 'درزن', 'شتوي', 2],
    ['حذاء نسائي', 'F', 'S', 'قطعة', 'جميع المواسم', 3, SHOE_F],
    ['حذاء رياضي نسائي', 'F', 'S', 'قطعة', 'جميع المواسم', 3, SHOE_F],
    ['شبشب نسائي', 'F', 'S', 'قطعة', 'صيفي', 3, SHOE_F],
    ['صندل نسائي', 'F', 'S', 'قطعة', 'صيفي', 3, SHOE_F],
    ['فستان بنات', 'F', 'A', 'قطعة', 'جميع المواسم', 5, AGES],
    ['تيشيرت بنات', 'F', 'A', 'قطعة', 'صيفي', 5, AGES],
    ['معطف مطر', 'M', 'L', 'قطعة', 'شتوي', 3, LET3],   // added late: first supply in the 3rd batch
    ['كمامة قماشية', 'F', 'N', 'درزن', 'جميع المواسم', 2], // added last month: never supplied («لم يُورَّد بعد»)
    ['ثوب صلاة رجالي', 'M', 'L', 'قطعة', 'جميع المواسم', 3, LET3] // added last month: never supplied
  ];
  var LATE = { 'معطف مطر': 2 };                                  // first batch index
  var NEVER = { 'كمامة قماشية': true, 'ثوب صلاة رجالي': true };

  var SIZE_W = { XS: 0.3, S: 0.7, M: 1.2, L: 1.3, XL: 1, '2XL': 0.7, '3XL': 0.4, '4XL': 0.2 };
  var OUT_NOTES = ['صرف شهري', 'كسوة مستفيد جديد', 'استبدال مقاس', 'صرف عاجل', 'جناح الرجال', 'جناح النساء'];
  var CANCEL_REASONS = ['كمية خاطئة', 'صنف خاطئ', 'سُجّلت مرتين', 'مقاس خاطئ'];

  // ---------------------------------------------------------------- helpers
  function rng(seed) { // mulberry32
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function toUtc(iso) { var p = iso.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  function addDays(iso, n) { return new Date(toUtc(iso) + n * 86400000).toISOString().slice(0, 10); }
  function dow(iso) { return new Date(toUtc(iso)).getUTCDay(); } // 5 = Friday, 6 = Saturday
  function working(iso) { var d = dow(iso); return d !== 5 && d !== 6; }
  function nextWorking(iso) { while (!working(iso)) iso = addDays(iso, 1); return iso; }
  function month(iso) { return +iso.slice(5, 7); }
  /** Riyadh wall-clock time on a business date -> ISO timestamp. */
  function at(iso, hour, minute) {
    return new Date(toUtc(iso) + ((hour - 3) * 60 + minute) * 60000).toISOString();
  }
  function pickWeighted(r, list, weightOf) {
    var total = 0, i;
    for (i = 0; i < list.length; i++) total += weightOf(list[i]);
    var x = r() * total;
    for (i = 0; i < list.length; i++) { x -= weightOf(list[i]); if (x <= 0) return list[i]; }
    return list[list.length - 1];
  }
  function seasonFactor(season, m) {
    var summer = m >= 4 && m <= 9;
    if (season === 'صيفي') return summer ? 1.6 : 0.4;
    if (season === 'شتوي') return summer ? 0.4 : 1.6;
    return 1;
  }

  /**
   * input: { today, seed, norm(name)->key, units:[{id,name}], seasons:[{id,name}],
   *          groups:[{id,name,isSystem,sizes:[{id,label}]}], existingKeys:{key:true},
   *          users:[userId] (first = admin), counters:{ key: lastNo },
   *          txnNo(type, year, seq), counterKey(type, year), stockStatus(qty, min, moved) }
   */
  function build(input) {
    var r = rng(input.seed || 2026);
    var today = input.today, start = addDays(today, -730), end = addDays(today, -1);
    var norm = input.norm;
    var admin = input.users[0];
    var byName = function (list, name) {
      var k = norm(name);
      return list.filter(function (x) { return norm(x.name) === k; })[0] || null;
    };
    var unitOf = { 'قطعة': byName(input.units, 'قطعة') || input.units[0], 'درزن': byName(input.units, 'درزن') || input.units[0] };
    var defaultSeason = byName(input.seasons, 'غير محدد') || input.seasons[0];
    var system = input.groups.filter(function (g) { return g.isSystem; })[0];
    var groupOf = {
      L: byName(input.groups, 'مقاسات حرفية'), S: byName(input.groups, 'مقاسات أحذية'),
      A: byName(input.groups, 'مقاسات أعمار'), N: system
    };

    // ---- items and sizes
    var items = [], skus = [], skipped = [], sku = {};
    TEMPLATES.forEach(function (t) {
      var name = t[0], kind = t[2];
      if (input.existingKeys[norm(name)] || (t[7] && input.existingKeys[norm(t[7])])) { skipped.push(name); return; }
      var group = groupOf[kind] || system, sizes = [];
      if (group && !group.isSystem) {
        sizes = (t[6] || []).map(function (lbl) {
          return group.sizes.filter(function (z) { return norm(z.label) === norm(lbl); })[0];
        }).filter(Boolean);
        if (!sizes.length) group = system; // the group exists but none of these sizes: no size
      }
      if (!group) { skipped.push(name); return; }
      var created = NEVER[name] ? addDays(today, -25) : LATE[name] !== undefined ? addDays(start, 365 - 7) : addDays(start, -5);
      var it = { tmp: 'I' + (items.length + 1), name: name, category: t[1], unit: unitOf[t[3]], season: byName(input.seasons, t[4]) || defaultSeason,
                 seasonName: t[4], minStock: t[5], aliases: t[7] || '', group: group, created: created,
                 firstBatch: NEVER[name] ? 99 : LATE[name] || 0, pop: 0.5 + r() };
      items.push(it);
      var list = group.isSystem ? [{ id: '', label: '' }] : sizes;
      list.forEach(function (z, i) {
        // letter sizes: M/L most asked; shoes: the middle sizes; others even
        var sw = kind === 'L' ? (SIZE_W[z.label] || 0.5) : kind === 'S' ? 1 - Math.abs(i - (list.length - 1) / 2) * 0.2 : 1;
        var k = { tmp: 'K' + (skus.length + 1), item: it, sizeId: z.id, label: z.label, qty: 0, last: '', received: 0, issued: 0, w: it.pop * sw };
        skus.push(k);
        sku[k.tmp] = k;
      });
    });

    // ---- operations, day by day (business-date order = the order the system counts in)
    var ops = [];
    function op(type, date, createdAt, user, notes, lines, cancelled) {
      var o = { type: type, date: date, createdAt: createdAt, user: user, notes: notes || '', lines: lines, cancel: cancelled || null };
      ops.push(o);
      return o;
    }
    function apply(lines, dir, date) {
      lines.forEach(function (l) {
        var k = sku[l.k];
        k.qty += dir * l.qty;
        if (dir > 0) k.received += l.qty; else k.issued += l.qty;
      });
    }
    function touch(lines, date) { lines.forEach(function (l) { var k = sku[l.k]; if (date > k.last) k.last = date; }); }

    var batchDays = [0, 182, 365, 547].map(function (d) { return nextWorking(addDays(start, d)); });
    var opsPerHalf = 375, avgLines = 2.8;
    var totalW = skus.reduce(function (s, k) { return s + k.w; }, 0);
    function supplyBatch(b) {
      var date = batchDays[b], label = (month(date) >= 4 && month(date) <= 9 ? 'دفعة الصيف ' : 'دفعة الشتاء ') + date.slice(0, 4);
      var due = items.filter(function (it) { return it.firstBatch <= b; });
      var chunks = [], cur = [];
      due.forEach(function (it) {
        var its = skus.filter(function (k) { return k.item === it; });
        if (cur.length + its.length > 30) { chunks.push(cur); cur = []; }
        its.forEach(function (k) {
          var avgQty = k.item.unit === unitOf['درزن'] ? 1.4 : 2.3;
          var demand = opsPerHalf * avgLines * (k.w / totalW) * avgQty * seasonFactor(k.item.seasonName, month(addDays(date, 90)));
          var q = Math.max(1, Math.round(demand * (0.8 + r() * 0.9)));
          if (k.item.unit !== unitOf['درزن']) q = Math.max(5, Math.round(q / 5) * 5);
          cur.push({ k: k.tmp, qty: q });
        });
      });
      if (cur.length) chunks.push(cur);
      chunks.forEach(function (lines, i) {
        op('IN', date, at(date, 9, 10 + i * 7), admin, label, lines);
        apply(lines, 1, date); touch(lines, date);
        if (b === 1 && i === 0) { // registered twice by mistake, cancelled the same hour
          var dup = op('IN', date, at(date, 9, 12), admin, label, lines.map(function (l) { return { k: l.k, qty: l.qty }; }),
                       { reason: 'سُجّلت مرتين', at: at(date, 10, 5), by: admin });
          touch(dup.lines, date);
        }
      });
    }

    var outUsers = input.users.length > 1 ? input.users.slice(1).concat([admin]) : [admin];
    for (var day = start, b = 0; day <= end; day = addDays(day, 1)) {
      while (b < batchDays.length && batchDays[b] === day) { supplyBatch(b); b++; }
      if (!working(day) || day === start) continue;
      var n = pickWeighted(r, [1, 2, 3, 4, 5], function (x) { return [0.1, 0.3, 0.3, 0.2, 0.1][x - 1]; });
      for (var j = 0; j < n; j++) {
        var m = month(day);
        var avail = skus.filter(function (k) { return k.qty > 0; });
        if (!avail.length) continue;
        var want = pickWeighted(r, [1, 2, 3, 4, 5], function (x) { return [0.15, 0.3, 0.25, 0.18, 0.12][x - 1]; });
        var lines = [], used = {};
        for (var t = 0; t < want * 3 && lines.length < want; t++) {
          var k = pickWeighted(r, avail, function (x) { return x.w * seasonFactor(x.item.seasonName, m); });
          if (used[k.tmp]) continue;
          used[k.tmp] = true;
          var q = k.item.unit === unitOf['درزن'] ? 1 + (r() < 0.3 ? 1 : 0) : pickWeighted(r, [1, 2, 3, 4], function (x) { return [0.35, 0.3, 0.2, 0.15][x - 1]; });
          lines.push({ k: k.tmp, qty: Math.min(q, k.qty) });
        }
        if (!lines.length) continue;
        var user = outUsers[Math.floor(r() * outUsers.length)];
        var late = r() < 0.03; // registered 1–3 days after the date it happened
        var lateDay = addDays(day, 1 + Math.floor(r() * 3));
        if (lateDay > end) lateDay = end;
        var created = late && lateDay > day ? at(lateDay, 8, 30 + j) : at(day, 9 + j * 2, Math.floor(r() * 50));
        var x = r();
        var notes = x < 0.02 ? 'تالف' : x < 0.03 ? 'عجز جرد' : x < 0.15 ? OUT_NOTES[Math.floor(r() * OUT_NOTES.length)] : '';
        if (r() < 0.02) { // cancelled («إلغاء وتصحيح»): nothing taken; the corrected issue follows
          var reason = CANCEL_REASONS[Math.floor(r() * CANCEL_REASONS.length)];
          var c = op('OUT', day, created, user, notes, lines, { reason: reason, at: new Date(new Date(created).getTime() + 3600000).toISOString(), by: admin });
          touch(c.lines, day);
          lines = lines.map(function (l) { return { k: l.k, qty: Math.max(1, l.qty - (reason === 'كمية خاطئة' ? 1 : 0)) }; });
          created = new Date(new Date(created).getTime() + 3700000).toISOString();
        }
        op('OUT', day, created, user, notes, lines);
        apply(lines, -1, day); touch(lines, day);
      }
    }

    // ---- numbers in registration order (the year of registration, as the system does)
    var counters = {};
    Object.keys(input.counters || {}).forEach(function (key) { counters[key] = input.counters[key]; });
    ops.slice().sort(function (a, b2) { return a.createdAt < b2.createdAt ? -1 : a.createdAt > b2.createdAt ? 1 : 0; }).forEach(function (o) {
      var year = +o.createdAt.slice(0, 4); // 08:00–17:00 Riyadh = same UTC date
      var key = input.counterKey(o.type, year);
      counters[key] = (counters[key] || 0) + 1;
      o.txnNo = input.txnNo(o.type, year, counters[key]);
    });

    // ---- rows
    var headers = [], lines = [];
    ops.forEach(function (o) {
      var c = o.cancel;
      headers.push({ TxnNo: o.txnNo, Type: o.type, TxnDate: o.date, Notes: o.notes, Status: c ? 'CANCELLED' : 'ACTIVE', LineCount: o.lines.length,
                     IdempotencyKey: '', Version: c ? 2 : 1, CreatedBy: o.user, CreatedAt: o.createdAt,
                     UpdatedBy: c ? c.by : '', UpdatedAt: c ? c.at : '', CancelledBy: c ? c.by : '', CancelledAt: c ? c.at : '', CancelReason: c ? c.reason : '' });
      o.lines.forEach(function (l, i) {
        var k = sku[l.k];
        lines.push({ TxnNo: o.txnNo, LineNo: i + 1, SkuID: l.k, Qty: l.qty, Direction: o.type === 'IN' ? 1 : -1, TxnDate: o.date,
                     Status: c ? 'CANCELLED' : 'ACTIVE', UnitID: k.item.unit.id, Category: k.item.category });
      });
    });
    var nowIso = at(today, 7, 0);
    var itemRows = items.map(function (it) {
      return { ItemID: it.tmp, Name: it.name, Category: it.category, UnitID: it.unit.id, SizeGroupID: it.group.id, SeasonID: it.season ? it.season.id : '',
               MinStock: it.minStock, Aliases: it.aliases, Notes: '', Status: 'ACTIVE', Version: 1, CreatedBy: admin, CreatedAt: at(it.created, 8, 0) };
    });
    var skuRows = skus.map(function (k) {
      return { SkuID: k.tmp, ItemID: k.item.tmp, SizeID: k.sizeId, MinStockOverride: '', Status: 'ACTIVE', Version: 1, CreatedBy: admin, CreatedAt: at(k.item.created, 8, 0) };
    });
    var balRows = skus.map(function (k) { return { SkuID: k.tmp, Qty: k.qty, LastTxnDate: k.last, UpdatedAt: nowIso }; });

    // ---- what the screens must show (computed here, independently of the system)
    var from = addDays(today, -200), perUnit = {}, status = { OK: 0, LOW: 0, OUT: 0, NEW: 0 };
    skus.forEach(function (k) {
      var u = k.item.unit.name;
      var p = perUnit[u] = perUnit[u] || { unit: u, received: 0, issued: 0, remaining: 0, receivedSince: 0, issuedSince: 0 };
      p.received += k.received; p.issued += k.issued; p.remaining += k.qty;
      status[input.stockStatus(k.qty, k.item.minStock, k.last !== '')]++;
    });
    ops.forEach(function (o) {
      if (o.cancel || o.date < from) return;
      o.lines.forEach(function (l) {
        var p = perUnit[sku[l.k].item.unit.name];
        if (o.type === 'IN') p.receivedSince += l.qty; else p.issuedSince += l.qty;
      });
    });
    var count = function (type, cancelled) { return ops.filter(function (o) { return o.type === type && !!o.cancel === cancelled; }).length; };
    var samples = [];
    [3, 17, 41, 88, 130].forEach(function (i) {
      var k = skus[i % skus.length];
      samples.push({ item: k.item.name, size: k.label || 'بدون مقاس', unit: k.item.unit.name, received: k.received, issued: k.issued, remaining: k.qty });
    });

    return {
      items: itemRows, skus: skuRows, balances: balRows, headers: headers, lines: lines, counters: counters, skipped: skipped,
      expected: {
        period: { start: start, end: end }, from: from,
        items: items.length, skus: skus.length,
        inActive: count('IN', false), inCancelled: count('IN', true), outActive: count('OUT', false), outCancelled: count('OUT', true),
        lateRegistrations: ops.filter(function (o) { return o.createdAt.slice(0, 10) > o.date; }).length,
        lines: lines.length, perUnit: Object.keys(perUnit).map(function (u) { return perUnit[u]; }), status: status, samples: samples
      }
    };
  }

  return { build: build, TEMPLATES: TEMPLATES, addDays: addDays };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = DemoPlan;
}
