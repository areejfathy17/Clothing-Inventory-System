/**
 * "إدارة النظام" menu inside the Google Sheet — for the client (no code editor).
 * Visible only to people who open the spreadsheet with edit access (the
 * client's Google account). Every action re-checks this with Guard and asks
 * for confirmation. Web-app visitors can never reach these functions.
 */

/** Simple trigger: runs when the spreadsheet is opened. */
function onOpen() {
  try {
    var menu = SpreadsheetApp.getUi()
      .createMenu('إدارة النظام')
      .addItem('إعادة تعيين كلمة مرور مدير النظام', 'menuResetAdminPassword')
      .addSeparator()
      .addItem('إنشاء حساب مدير النظام (عند التسليم فقط)', 'menuSetupSystem');
    // Only until the handover is done (then PRODUCTION_MODE hides it for good).
    var handoverDone = false;
    try { handoverDone = Props.isProductionMode(); } catch (e2) { /* no access in this context: show it, the command re-checks */ }
    if (!handoverDone) menu.addSeparator().addItem('تجهيز النظام للتسليم (للمطوّرة، مرة واحدة)', 'menuPrepareHandover');
    menu.addToUi();
  } catch (e) {
    // Not opened from the spreadsheet UI (e.g. called from the web app): nothing to do.
  }
}

function menuResetAdminPassword() {
  Guard.assertEditor();
  var ui = SpreadsheetApp.getUi();
  var ok = ui.alert('إعادة تعيين كلمة مرور مدير النظام',
    'سيتم إنشاء كلمة مرور مؤقتة جديدة لحساب مدير النظام، وتسجيل خروجه من جميع الأجهزة، وفك قفل الحساب إن كان مقفلًا.\n\nهل تريد المتابعة؟',
    ui.ButtonSet.YES_NO);
  if (ok !== ui.Button.YES) return;
  try {
    showCredentials_('تمت إعادة تعيين كلمة المرور', resetAdminPassword_());
  } catch (e) {
    ui.alert('تعذّر التنفيذ', Errors.toClient(e).message, ui.ButtonSet.OK);
  }
}

function menuSetupSystem() {
  Guard.assertEditor();
  var ui = SpreadsheetApp.getUi();
  var ok = ui.alert('إنشاء حساب مدير النظام',
    'يُستخدم هذا الخيار مرة واحدة فقط عند تسليم النظام، لإنشاء حساب مدير النظام.\n\n' +
    '• لا يحذف ولا يعدّل أي بيانات موجودة.\n' +
    '• إذا كان لدى النظام مدير بالفعل فلن يحدث أي تغيير.\n' +
    '• لاستعادة الدخول لحساب المدير الحالي استخدم «إعادة تعيين كلمة مرور مدير النظام».\n\nهل تريد المتابعة؟',
    ui.ButtonSet.YES_NO);
  if (ok !== ui.Button.YES) return;
  try {
    setupDatabase();
    showCredentials_('تمت تهيئة النظام بنجاح', setupAdmin_());
  } catch (e) {
    ui.alert('تعذّر التنفيذ', Errors.toClient(e).message, ui.ButtonSet.OK);
  }
}

/** Dialog with the temporary password (escaped by the template engine), shown once. */
function showCredentials_(title, r) {
  var t = HtmlService.createTemplate(
    '<div style="font-family:Segoe UI,Tahoma,sans-serif;direction:rtl;text-align:right;line-height:1.8;color:#15253b">' +
    '<p style="margin:0 0 8px">اسم المستخدم: <b dir="ltr"><?= username ?></b></p>' +
    '<p style="margin:0 0 6px">كلمة المرور المؤقتة:</p>' +
    '<div id="p" dir="ltr" style="font:700 22px Consolas,monospace;padding:12px;border:1.5px dashed #c7d0db;border-radius:10px;' +
    'text-align:center;user-select:all;background:#f8fafc"><?= temp ?></div>' +
    '<p style="margin:10px 0 0;color:#7a8799;font-size:13px">لن تظهر هذه الكلمة مرة أخرى. صالحة لمدة <?= hours ?> ساعة، ' +
    'ويجب تغييرها عند أول تسجيل دخول.</p>' +
    '<button onclick="navigator.clipboard.writeText(document.getElementById(\'p\').innerText).then(function(){this.innerText=\'تم النسخ\'}.bind(this))" ' +
    'style="margin-top:12px;padding:8px 18px;border:0;border-radius:8px;background:#2a7d74;color:#fff;font-weight:700;cursor:pointer">نسخ كلمة المرور</button>' +
    '</div>');
  t.username = r.username;
  t.temp = r.temp;
  t.hours = Settings.getNumber('TEMP_PASSWORD_HOURS');
  SpreadsheetApp.getUi().showModalDialog(t.evaluate().setWidth(420).setHeight(300), title);
}
