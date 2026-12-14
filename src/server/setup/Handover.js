/**
 * «تجهيز النظام للتسليم» (Stage 8) — run ONCE by the developer, from the «إدارة النظام»
 * menu, just before the client takes the system over.
 *
 *  - clears every trial record: items, sizes per item, balances, transactions,
 *    users and their permissions, sessions, the audit log and the operation journal;
 *  - restarts the visible numbering (items, SKUs, IN-/OUT- numbers);
 *  - keeps the reference lists (units, seasons, size groups and sizes) and the settings;
 *  - drops what is not used (two summary sheets, two settings, leftover _TEST_ sheets);
 *  - warns before any manual edit of the data sheets (Settings excepted) and hides the
 *    technical ones;
 *  - then locks itself for good (PRODUCTION_MODE): the menu item disappears, a second
 *    run is refused, and the demo-data tool refuses too.
 *
 * The clearing part (handoverClear_) works through Db only, so runHandoverSelfTest can
 * run it on "_TEST_" tables without touching anything real.
 */
var HANDOVER = {
  CLEAR: ['Items', 'ItemSizes', 'Balances', 'TxnHeaders', 'TxnLines', 'Users', 'Permissions', 'Sessions', 'AuditLog', 'OpJournal'],
  RESET_COUNTERS: /^(ITM|SKU|TXN:)/,      // USR is kept on purpose: a new admin never reuses an old (possibly cached) user id
  DROP_SETTINGS: ['PBKDF2_ITERATIONS', 'JOURNAL_RETENTION_DAYS'],
  DROP_SHEETS: ['MonthlySummary', 'DailySummary'],
  HIDE: ['OpJournal', 'Sessions', 'Counters'],
  PHRASE: 'امسح بيانات التجربة'
};

/** Clears the trial data (rows only). Lock must be held. -> { cleared: {table: rows}, counters: [keys], settings: [keys] } */
function handoverClear_() {
  Lock.assertHeld();
  var report = { cleared: {}, counters: [], settings: [] };
  // Forget every cached account before its row goes (sessions are cleared below as well).
  Db.readAll('Users').forEach(function (u) { Users.invalidateCache(u.UserID); });
  HANDOVER.CLEAR.forEach(function (t) {
    report.cleared[t] = Db.count(t);
    Db.replaceAll(t, []);
  });
  var counters = Db.readAll('Counters').filter(function (c) { return HANDOVER.RESET_COUNTERS.test(c.Key); });
  Db.deleteRows('Counters', counters.map(function (c) { return c._row; }));
  report.counters = counters.map(function (c) { return c.Key; });
  var unused = Db.readAll('Settings').filter(function (s) { return HANDOVER.DROP_SETTINGS.indexOf(s.Key) >= 0; });
  Db.deleteRows('Settings', unused.map(function (s) { return s._row; }));
  report.settings = unused.map(function (s) { return s.Key; });
  Catalog.invalidate();
  Settings.invalidate();
  return report;
}

/** The whole handover preparation. -> { cleared, counters, settings, droppedSheets, protectedSheets, hidden } */
function prepareForHandover_() {
  Guard.assertEditor();
  if (Props.isProductionMode()) throw new AppError('ERR-SYS-PRODUCTION');
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var report = Lock.run(function () {
    var r = handoverClear_();
    Audit.log({ event: 'HANDOVER_PREPARED', entity: 'System', entityId: 'handover', after: r, actor: ADMIN_ACTOR_ });
    return r;
  });

  report.droppedSheets = [];
  HANDOVER.DROP_SHEETS.forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (sh) { ss.deleteSheet(sh); report.droppedSheets.push(name); }
  });
  ss.getSheets().forEach(function (sh) {
    if (sh.getName().indexOf('_TEST_') === 0) { report.droppedSheets.push(sh.getName()); ss.deleteSheet(sh); }
  });
  Db.resetCache();

  report.protectedSheets = [];
  report.hidden = [];
  Config.TABLE_ORDER.forEach(function (t) {
    var sh = ss.getSheetByName(t);
    if (!sh) return;
    if (t !== 'Settings' && !sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).length) {
      sh.protect().setDescription('بيانات النظام: تُعدَّل من خلال النظام فقط').setWarningOnly(true);
      report.protectedSheets.push(t);
    }
    if (HANDOVER.HIDE.indexOf(t) >= 0 && !sh.isSheetHidden()) { sh.hideSheet(); report.hidden.push(t); }
  });

  // Last: a failure above leaves the command available to run again.
  Props.del('DEMO_SEEDED');
  Props.set('PRODUCTION_MODE', 'true');
  console.log('HANDOVER ' + JSON.stringify(report));
  return report;
}

/** «إدارة النظام» ← «تجهيز النظام للتسليم (مرة واحدة)». */
function menuPrepareHandover() {
  Guard.assertEditor();
  var ui = SpreadsheetApp.getUi();
  if (Props.isProductionMode()) {
    ui.alert('تجهيز النظام للتسليم', 'تم تجهيز النظام للتسليم مسبقًا، ولا يمكن تكرار ذلك.', ui.ButtonSet.OK);
    return;
  }
  var ok = ui.alert('تجهيز النظام للتسليم',
    'سيُمسح نهائيًا: الأصناف، وعمليات التوريد والصرف، والأرصدة، والمستخدمون وصلاحياتهم، والجلسات، وسجل التدقيق.\n' +
    'ويبقى: الوحدات، والمواسم، ومجموعات المقاسات والمقاسات، والإعدادات.\n' +
    'ثم تُحمى أوراق البيانات من التعديل اليدوي، ويختفي هذا الأمر ولا يمكن تكراره.\n\n' +
    'هل أخذت نسخة احتياطية من الملف (ملف ← إنشاء نسخة)؟',
    ui.ButtonSet.YES_NO);
  if (ok !== ui.Button.YES) {
    ui.alert('تجهيز النظام للتسليم', 'لم يُنفَّذ شيء. خذ نسخة احتياطية أولًا: ملف ← إنشاء نسخة، ثم أعد المحاولة.', ui.ButtonSet.OK);
    return;
  }
  var r = ui.prompt('تأكيد المسح', 'للتأكيد اكتب العبارة التالية كما هي:\n' + HANDOVER.PHRASE, ui.ButtonSet.OK_CANCEL);
  var typed = String(r.getResponseText() || '').replace(/\s+/g, ' ').trim();
  if (r.getSelectedButton() !== ui.Button.OK || typed !== HANDOVER.PHRASE) {
    ui.alert('تجهيز النظام للتسليم', 'لم يُنفَّذ شيء: العبارة غير مطابقة.', ui.ButtonSet.OK);
    return;
  }
  try {
    var rep = prepareForHandover_();
    var n = function (t) { return rep.cleared[t] || 0; };
    ui.alert('تم تجهيز النظام للتسليم',
      'مُسح: ' + n('Items') + ' صنفًا، و' + n('TxnHeaders') + ' عملية، و' + n('Users') + ' مستخدمًا، و' + n('AuditLog') + ' سطرًا من سجل التدقيق.\n' +
      'حُميت ' + rep.protectedSheets.length + ' ورقة، وأُخفيت الأوراق التقنية.\n\n' +
      'الخطوة التالية (لصاحب الحساب): «إدارة النظام» ← «إنشاء حساب مدير النظام». أعد تحميل الصفحة ليختفي هذا الأمر.',
      ui.ButtonSet.OK);
  } catch (e) {
    ui.alert('تعذّر التنفيذ', Errors.toClient(e).message, ui.ButtonSet.OK);
  }
}
