/**
 * runScreenBench — how long each screen's request takes on the REAL data, and where
 * the time goes (which sheet reads). Read-only: calls the same route handlers the
 * browser does, as the admin, and writes nothing.
 *
 * Server time only: every browser request also pays ~0.8 s of platform round trip
 * (Stage 0), and the session check (~0.1–0.3 s) is not included either.
 * Each call starts cold, like a new request (in-memory caches cleared; the shared
 * CacheService entries stay, as they do between real requests).
 */
function runScreenBench() {
  Guard.assertEditor();
  var REPEAT = 3;
  var admin = Db.readAll('Users').filter(function (u) { return u.Role === Config.ROLES.ADMIN && u.Status === 'ACTIVE'; })[0];
  if (!admin) throw new Error('لا يوجد مدير نظام نشط.');
  var ctx = { user: { userId: admin.UserID, role: admin.Role, fullName: admin.FullName }, perms: { admin: 'YES' }, req: {} };
  var routes = routes_();
  var today = Dates.todayIso(new Date(), Config.TZ);
  var from200 = DemoPlan.addDays(today, -200), from30 = DemoPlan.addDays(today, -30);

  function cold() { Db.resetCache(); Settings.resetMemo(); Catalog.resetMemo(); }
  function median(a) { var s = a.slice().sort(function (x, y) { return x - y; }); return s[Math.floor(s.length / 2)]; }
  function call(action, payload) {
    var data = routes[action].handler(payload || {}, ctx);
    return JSON.stringify({ ok: true, data: data }); // the api() round trip does the same
  }
  var results = [];
  function bench(label, action, payload) {
    var times = [], json = '', breakdown = '';
    for (var i = 0; i < REPEAT; i++) {
      cold();
      Prof.start();
      var t0 = Date.now();
      json = call(action, payload);
      times.push(Date.now() - t0);
      breakdown = Prof.format(Prof.report(), 4);
    }
    results.push({ label: label, ms: median(times), kb: Math.round(json.length / 102.4) / 10, where: breakdown });
    return JSON.parse(json).data;
  }

  var sizes = ['Items', 'ItemSizes', 'Balances', 'TxnHeaders', 'TxnLines', 'Users', 'AuditLog'].map(function (t) {
    return Config.TABLE_AR[t] + ' ' + Db.count(t);
  });

  bench('الأصناف (items.page)', 'items.page');
  bench('المخزون بدون «من تاريخ» (stock.page)', 'stock.page', { from: '' });
  bench('المخزون مع «من تاريخ» (stock.page)', 'stock.page', { from: from200 });
  bench('قائمة التوريد (in.page)', 'in.page', {});
  var outList = bench('قائمة الصرف (out.page)', 'out.page', {});
  bench('بحث في الصرف «ثوب» (out.page)', 'out.page', { q: 'ثوب' });
  bench('طباعة الصرف آخر 30 يومًا (out.page all)', 'out.page', { from: from30, all: true });
  if (outList.rows.length) bench('تفاصيل عملية صرف (out.get)', 'out.get', { txnNo: outList.rows[0].txnNo });
  var activeItems = Catalog.load().items.filter(function (it) { return it.Status === 'ACTIVE'; });
  var busiest = activeItems.filter(function (it) { return Text.normalizeKey(it.Name) === Text.normalizeKey('ثوب رجالي صيفي'); })[0] || activeItems[0];
  if (busiest) bench('حركات الصنف (items.history)', 'items.history', { itemId: busiest.ItemID });
  bench('نموذج الصرف (out.form)', 'out.form');
  bench('نموذج التوريد (in.form)', 'in.form');
  bench('المستخدمون (users.page)', 'users.page');
  bench('القوائم المرجعية (catalog.ref)', 'catalog.ref');

  console.log('==== قياس سرعة الشاشات: وقت السيرفر فقط (يُضاف ~0.8 ث لكل طلب من المتصفح) ====');
  console.log('حجم البيانات: ' + sizes.join('، '));
  results.forEach(function (r) {
    console.log(r.label + ': ' + r.ms + ' ms · حجم الرد ' + r.kb + ' KB · ' + r.where);
  });
}
