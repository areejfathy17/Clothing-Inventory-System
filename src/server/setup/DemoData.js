/**
 * seedDemoData — fills the system with realistic test data (DemoPlan) for the
 * page-by-page review: ~60 items, ~250 sizes, two years of supply and issues.
 * Run once from the Apps Script editor. Refused in production, and a second time.
 *
 * Writes in bulk (1,500 operations one by one would take ~40 minutes), in the same
 * row format and order the system uses, then runs «فحص سلامة الأرصدة» on the result.
 * The log lists the numbers the screens must show. «تجهيز النظام للتسليم» (Stage 8)
 * removes all of it.
 */
function seedDemoData() {
  Guard.assertEditor();
  if (Props.isProductionMode()) throw new Error('النظام في وضع التشغيل الفعلي: لا تُضاف بيانات تجربة.');
  if (Props.get('DEMO_SEEDED')) {
    console.log('بيانات التجربة مضافة بالفعل (' + Props.get('DEMO_SEEDED') + '). لا تُضاف مرة ثانية.');
    return;
  }
  var log = function (m) { console.log(m); };
  var t0 = Date.now();

  var report = Lock.run(function () {
    var s = Catalog.load();
    var active = function (x) { return x.Status === 'ACTIVE'; };
    var sizesByGroup = {};
    s.sizes.filter(active).forEach(function (z) { (sizesByGroup[z.GroupID] = sizesByGroup[z.GroupID] || []).push({ id: z.SizeID, label: z.Label }); });
    var existingKeys = {};
    s.items.forEach(function (it) {
      existingKeys[Text.normalizeKey(it.Name)] = true;
      String(it.Aliases || '').split(/[،,]/).forEach(function (a) { if (a.trim()) existingKeys[Text.normalizeKey(a)] = true; });
    });
    var users = Db.readAll('Users').filter(active);
    var admin = users.filter(function (u) { return u.Role === Config.ROLES.ADMIN; })[0];
    if (!admin) throw new Error('لا يوجد مدير نظام نشط.');
    var userIds = [admin.UserID].concat(users.filter(function (u) { return u !== admin; }).map(function (u) { return u.UserID; }));
    var counterRows = Db.readAll('Counters'), counters = {};
    counterRows.forEach(function (c) { if (/^TXN:/.test(c.Key)) counters[c.Key] = Number(c.LastNo) || 0; });

    var today = Dates.todayIso(new Date(), Config.TZ);
    var plan = DemoPlan.build({
      today: today, seed: 2026, norm: Text.normalizeKey,
      units: s.units.filter(active).map(function (u) { return { id: u.UnitID, name: u.Name }; }),
      seasons: s.seasons.filter(active).map(function (x) { return { id: x.SeasonID, name: x.Name }; }),
      groups: s.groups.filter(active).map(function (g) { return { id: g.GroupID, name: g.Name, isSystem: !!g.IsSystem, sizes: sizesByGroup[g.GroupID] || [] }; }),
      existingKeys: existingKeys, users: userIds, counters: counters,
      txnNo: Ids.txnNo, counterKey: Ids.txnCounterKey, stockStatus: CatalogLogic.stockStatus
    });
    if (!plan.items.length) throw new Error('لم يُبنَ أي صنف (كل الأسماء موجودة بالفعل).');

    // What the stock screen shows BEFORE: added to the plan's own numbers below.
    var before = { all: Catalog.stockList(''), since: Catalog.stockList(plan.expected.from) };

    // Real codes for the temporary ids.
    var itemId = {}, skuId = {};
    Counters.nextCodes('ITM', plan.items.length).forEach(function (c, i) { itemId[plan.items[i].ItemID] = c; });
    Counters.nextCodes('SKU', plan.skus.length).forEach(function (c, i) { skuId[plan.skus[i].SkuID] = c; });
    plan.items.forEach(function (r) { r.ItemID = itemId[r.ItemID]; });
    plan.skus.forEach(function (r) { r.SkuID = skuId[r.SkuID]; r.ItemID = itemId[r.ItemID]; });
    plan.balances.forEach(function (r) { r.SkuID = skuId[r.SkuID]; });
    plan.lines.forEach(function (r) { r.SkuID = skuId[r.SkuID]; });

    // Same order as the system: sizes + balances, movements, transactions, items last.
    Db.append('ItemSizes', plan.skus);
    Db.append('Balances', plan.balances);
    Db.append('TxnLines', plan.lines);
    Db.append('TxnHeaders', plan.headers);
    Db.append('Items', plan.items);
    Object.keys(plan.counters).forEach(function (key) {
      var row = counterRows.filter(function (c) { return c.Key === key; })[0];
      if (row) Db.writeCells('Counters', row._row, { LastNo: plan.counters[key], UpdatedAt: new Date() });
      else Db.append('Counters', [{ Key: key, LastNo: plan.counters[key], UpdatedAt: new Date() }]);
    });
    Catalog.invalidate();
    var e = plan.expected;
    Audit.log({ event: 'DEMO_DATA_SEEDED', entity: 'System', entityId: 'demo',
                details: 'items=' + e.items + ' skus=' + e.skus + ' in=' + e.inActive + ' out=' + e.outActive + ' lines=' + e.lines });
    Props.set('DEMO_SEEDED', new Date().toISOString());
    return { plan: plan, before: before, integrity: Txn.integrity() };
  });

  // ---------------------------------------------------------------- report
  var e = report.plan.expected, dmy = Dates.toDmy;
  function sum(rows, unit, f) { return rows.filter(function (r) { return r.unit === unit; }).reduce(function (a, r) { return a + (Number(r[f]) || 0); }, 0); }
  function count(rows, st) { return rows.filter(function (r) { return r.status === st; }).length; }
  var STATUS_AR = { OK: 'متوفر', LOW: 'منخفض', OUT: 'نفد', NEW: 'لم يُورَّد بعد' };

  log('==== بيانات التجربة: تمت الإضافة في ' + Math.round((Date.now() - t0) / 1000) + ' ثانية ====');
  log('الفترة: من ' + dmy(e.period.start) + ' إلى ' + dmy(e.period.end));
  log('أُضيف: ' + e.items + ' صنفًا، و' + e.skus + ' مقاسًا (رصيدًا).');
  log('التوريد: ' + e.inActive + ' عملية فعّالة + ' + e.inCancelled + ' ملغاة. الصرف: ' + e.outActive + ' عملية فعّالة + ' + e.outCancelled + ' ملغاة.');
  log('منها ' + e.lateRegistrations + ' عملية سُجّلت بعد تاريخها بيوم إلى 3 أيام. مجموع السطور: ' + e.lines + '.');
  if (report.plan.skipped.length) log('لم يُضَف (الاسم موجود بالفعل): ' + report.plan.skipped.join('، '));
  var ig = report.integrity;
  log('فحص سلامة الأرصدة بعد الإضافة: ' + (ig.ok ? 'كل الأرصدة سليمة ✓' :
      'توجد مشكلات! أرصدة: ' + ig.balances.length + '، عمليات: ' + ig.txns.length + '، إعدادات: ' + ig.settings.length));
  log('');
  log('---- ما يجب أن تعرضه شاشة «المخزون والأرصدة» (كل البيانات: الموجودة قبل + التجربة) ----');
  e.perUnit.forEach(function (p) {
    var u = p.unit, b = report.before;
    log('[' + u + '] بدون «من تاريخ»: الوارد ' + (p.received + sum(b.all, u, 'received')) + '، المصروف ' + (p.issued + sum(b.all, u, 'issued')) +
        '، المتبقي (المتوفر الآن) ' + (p.remaining + sum(b.all, u, 'qty')));
    log('[' + u + '] مع «من تاريخ» = ' + dmy(e.from) + ': الوارد ' + (p.receivedSince + sum(b.since, u, 'received')) +
        '، المصروف ' + (p.issuedSince + sum(b.since, u, 'issued')));
  });
  log('حالات المقاسات: ' + Object.keys(STATUS_AR).map(function (st) { return STATUS_AR[st] + ' ' + (e.status[st] + count(report.before.all, st)); }).join('، '));
  log('');
  log('---- أمثلة تُبحث بالاسم في شاشة المخزون (بدون «من تاريخ») ----');
  e.samples.forEach(function (x) {
    log(x.item + ' — ' + x.size + ': الوارد ' + x.received + '، المصروف ' + x.issued + '، المتبقي ' + x.remaining + ' ' + x.unit);
  });
  log('');
  log('قائمة التوريد تعرض ' + e.inActive + ' عملية (+' + e.inCancelled + ' مع «إظهار الملغاة»)، وقائمة الصرف ' + e.outActive +
      ' (+' + e.outCancelled + ')، زائد ما كان موجودًا قبل الإضافة.');
}
