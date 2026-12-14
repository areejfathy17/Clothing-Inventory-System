/**
 * Static configuration: database schema, defaults, seeds.
 * Pure data, no Apps Script calls, so it can be unit-tested in Node.
 *
 * Column types:
 *   text  – stored as plain text (sheet format "@"), never auto-converted
 *   num   – number
 *   bool  – TRUE/FALSE
 *   ts    – timestamp (Date object)
 *   json  – JSON string in a plain-text cell
 * Business dates (e.g. TxnDate) are stored as text "YYYY-MM-DD" to avoid
 * any timezone shifting.
 */
var Config = (function () {
  'use strict';

  var TZ = 'Asia/Riyadh';
  var SCHEMA_VERSION = 1;

  // Audit columns reused by several tables.
  var AUDIT_COLS = [
    ['Version', 'num'], ['CreatedBy', 'text'], ['CreatedAt', 'ts'], ['UpdatedBy', 'text'], ['UpdatedAt', 'ts']
  ];

  function cols(list, withAudit) {
    var all = withAudit ? list.concat(AUDIT_COLS) : list;
    return all.map(function (c) { return { name: c[0], type: c[1], max: c[2] || null }; });
  }

  /** Table definitions. `key` = primary key column. Order = creation order. */
  var SCHEMA = {
    Settings: { key: 'Key', columns: cols([
      ['Key', 'text', 60], ['Value', 'text', 500], ['Description', 'text', 300],
      ['UpdatedBy', 'text'], ['UpdatedAt', 'ts']
    ]) },
    Units: { key: 'UnitID', columns: cols([
      ['UnitID', 'text'], ['Name', 'text', 50], ['SortOrder', 'num'], ['Status', 'text']
    ], true) },
    Seasons: { key: 'SeasonID', columns: cols([
      ['SeasonID', 'text'], ['Name', 'text', 50], ['SortOrder', 'num'], ['Status', 'text']
    ], true) },
    SizeGroups: { key: 'GroupID', columns: cols([
      ['GroupID', 'text'], ['Name', 'text', 100], ['Aliases', 'text', 300], ['SortOrder', 'num'],
      ['Status', 'text'], ['IsSystem', 'bool']
    ], true) },
    Sizes: { key: 'SizeID', columns: cols([
      ['SizeID', 'text'], ['GroupID', 'text'], ['Label', 'text', 30], ['Aliases', 'text', 200],
      ['SortOrder', 'num'], ['Status', 'text']
    ], true) },
    Items: { key: 'ItemID', columns: cols([
      ['ItemID', 'text'], ['Name', 'text', 100], ['Category', 'text'], ['UnitID', 'text'],
      ['SizeGroupID', 'text'], ['SeasonID', 'text'], ['MinStock', 'num'], ['Aliases', 'text', 300],
      ['Notes', 'text', 500], ['Status', 'text']
    ], true) },
    ItemSizes: { key: 'SkuID', columns: cols([
      ['SkuID', 'text'], ['ItemID', 'text'], ['SizeID', 'text'], ['MinStockOverride', 'num'], ['Status', 'text']
    ], true) },
    Balances: { key: 'SkuID', columns: cols([
      ['SkuID', 'text'], ['Qty', 'num'], ['LastTxnDate', 'text'], ['UpdatedAt', 'ts']
    ]) },
    TxnHeaders: { key: 'TxnNo', columns: cols([
      ['TxnNo', 'text'], ['Type', 'text'], ['TxnDate', 'text'], ['Notes', 'text', 500], ['Status', 'text'],
      ['LineCount', 'num'], ['IdempotencyKey', 'text'], ['Version', 'num'],
      ['CreatedBy', 'text'], ['CreatedAt', 'ts'], ['UpdatedBy', 'text'], ['UpdatedAt', 'ts'],
      ['CancelledBy', 'text'], ['CancelledAt', 'ts'], ['CancelReason', 'text', 500]
    ]) },
    // TxnDate/Direction/Status are repeated on lines on purpose (Stage 0 finding):
    // the chronological stock check must read ONLY this sheet, column-limited.
    TxnLines: { key: null, columns: cols([
      ['TxnNo', 'text'], ['LineNo', 'num'], ['SkuID', 'text'], ['Qty', 'num'], ['Direction', 'num'],
      ['TxnDate', 'text'], ['Status', 'text'], ['UnitID', 'text'], ['Category', 'text']
    ]) },
    Counters: { key: 'Key', columns: cols([
      ['Key', 'text'], ['LastNo', 'num'], ['UpdatedAt', 'ts']
    ]) },
    Users: { key: 'UserID', columns: cols([
      ['UserID', 'text'], ['Username', 'text', 30], ['FullName', 'text', 100], ['JobTitle', 'text', 100],
      ['Role', 'text'], ['Status', 'text'], ['PasswordHash', 'text'], ['Salt', 'text'], ['HashVersion', 'num'],
      ['MustChangePassword', 'bool'], ['TempExpiresAt', 'ts'], ['FailedCount', 'num'], ['LockedUntil', 'ts'],
      ['LastLoginAt', 'ts']
    ], true) },
    Permissions: { key: null, columns: cols([
      ['UserID', 'text'], ['PermissionKey', 'text'], ['Level', 'text'], ['UpdatedBy', 'text'], ['UpdatedAt', 'ts']
    ]) },
    Sessions: { key: 'TokenHash', columns: cols([
      ['TokenHash', 'text'], ['UserID', 'text'], ['CreatedAt', 'ts'], ['LastActivityAt', 'ts'],
      ['ExpiresAt', 'ts'], ['Status', 'text']
    ]) },
    AuditLog: { key: null, columns: cols([
      ['Timestamp', 'ts'], ['UserID', 'text'], ['UserName', 'text'], ['EventType', 'text'], ['Entity', 'text'],
      ['EntityID', 'text'], ['Before', 'json'], ['After', 'json'], ['Reason', 'text', 500], ['Details', 'text']
    ]) },
    OpJournal: { key: 'OpID', columns: cols([
      ['OpID', 'text'], ['IdempotencyKey', 'text'], ['OpType', 'text'], ['Payload', 'json'], ['Status', 'text'],
      ['StartedAt', 'ts'], ['CompletedAt', 'ts'], ['Result', 'json']
    ]) }
  };

  var TABLE_ORDER = Object.keys(SCHEMA);

  /** Arabic meaning of each table (data dictionary for the admin guide). */
  var TABLE_AR = {
    Settings: 'إعدادات النظام', Units: 'وحدات القياس', Seasons: 'المواسم', SizeGroups: 'مجموعات المقاسات',
    Sizes: 'المقاسات', Items: 'الأصناف', ItemSizes: 'مقاسات كل صنف (وحدة المخزون SKU)', Balances: 'الأرصدة الحالية',
    TxnHeaders: 'رؤوس الحركات', TxnLines: 'سطور الحركات', Counters: 'العدادات والترقيم', Users: 'المستخدمون', Permissions: 'الصلاحيات',
    Sessions: 'الجلسات', AuditLog: 'سجل التدقيق', OpJournal: 'سجل العمليات التقني (للاسترداد)'
  };

  /** Arabic label of each column, shown as a note on the header cell. */
  var COLUMN_AR = {
    Key: 'المفتاح', Value: 'القيمة', Description: 'الوصف', Version: 'رقم الإصدار (للحماية من التعديل المتزامن)',
    CreatedBy: 'أنشأه', CreatedAt: 'تاريخ الإنشاء', UpdatedBy: 'آخر تعديل بواسطة', UpdatedAt: 'تاريخ آخر تعديل',
    UnitID: 'رمز الوحدة', Name: 'الاسم', SortOrder: 'ترتيب العرض', Status: 'الحالة', SeasonID: 'رمز الموسم',
    GroupID: 'رمز مجموعة المقاسات', Aliases: 'الأسماء البديلة', IsSystem: 'من النظام (لا يُحذف)', SizeID: 'رمز المقاس',
    Label: 'المقاس', ItemID: 'رمز الصنف', Category: 'الفئة (M ذكور / F إناث)', SizeGroupID: 'رمز مجموعة المقاسات',
    MinStock: 'الحد الأدنى', Notes: 'ملاحظات', SkuID: 'رمز وحدة المخزون (صنف × مقاس)',
    MinStockOverride: 'حد أدنى خاص بالمقاس', Qty: 'الكمية', LastTxnDate: 'تاريخ آخر حركة', TxnNo: 'رقم الحركة',
    Type: 'النوع (IN توريد / OUT صرف)', TxnDate: 'تاريخ الحركة', LineCount: 'عدد السطور',
    IdempotencyKey: 'مفتاح منع التكرار', CancelledBy: 'ألغاها', CancelledAt: 'تاريخ الإلغاء',
    CancelReason: 'سبب الإلغاء', LineNo: 'رقم السطر', Direction: 'الاتجاه (1 توريد / -1 صرف)',
    LastNo: 'آخر رقم مستخدم',
    UserID: 'رمز المستخدم', Username: 'اسم الدخول', FullName: 'الاسم الكامل', JobTitle: 'المسمى الوظيفي',
    Role: 'الدور', PasswordHash: 'بصمة كلمة المرور (مشفرة)', Salt: 'الملح العشوائي', HashVersion: 'إصدار التشفير',
    MustChangePassword: 'يجب تغيير كلمة المرور', TempExpiresAt: 'انتهاء كلمة المرور المؤقتة',
    FailedCount: 'المحاولات الفاشلة', LockedUntil: 'مقفل حتى', LastLoginAt: 'آخر تسجيل دخول',
    PermissionKey: 'الصلاحية', Level: 'المستوى', TokenHash: 'بصمة رمز الجلسة', LastActivityAt: 'آخر نشاط',
    ExpiresAt: 'تنتهي في', Timestamp: 'الوقت', UserName: 'اسم المستخدم وقت العملية', EventType: 'نوع الحدث',
    Entity: 'الكيان', EntityID: 'رمز الكيان', Before: 'القيم قبل', After: 'القيم بعد', Reason: 'السبب',
    Details: 'تفاصيل', OpID: 'رمز العملية', OpType: 'نوع العملية', Payload: 'بيانات العملية',
    StartedAt: 'بدأت في', CompletedAt: 'اكتملت في', Result: 'النتيجة'
  };

  var STATUS = { ACTIVE: 'ACTIVE', ARCHIVED: 'ARCHIVED', DISABLED: 'DISABLED', CANCELLED: 'CANCELLED' };
  var CATEGORY = { MALE: 'M', FEMALE: 'F' };

  /** Default settings (seeded once; the Admin may change some later). */
  var SETTINGS_DEFAULTS = [
    ['LARGE_QTY_WARN', '500', 'الكمية التي يُطلب عندها تأكيد إضافي في السطر الواحد'],
    ['MAX_TXN_LINES', '200', 'الحد الأقصى لعدد السطور في الحركة الواحدة'],
    ['SESSION_IDLE_MINUTES', '30', 'انتهاء الجلسة بعد عدم النشاط (دقائق)'],
    ['SESSION_MAX_HOURS', '8', 'الحد الأقصى لمدة الجلسة (ساعات)'],
    ['LOCKOUT_ATTEMPTS', '5', 'عدد المحاولات الفاشلة قبل قفل الحساب'],
    ['LOCKOUT_MINUTES', '15', 'مدة قفل الحساب (دقائق)'],
    ['PASSWORD_MIN_LENGTH', '10', 'الحد الأدنى لطول كلمة المرور'],
    ['TEMP_PASSWORD_HOURS', '72', 'صلاحية كلمة المرور المؤقتة (ساعات)'],
    ['MAX_ACTIVE_USERS', '20', 'الحد الأقصى للمستخدمين النشطين']
  ];

  /**
   * Allowed range [min, max] of each setting (Stage 7). The owner edits the
   * «إعدادات النظام» sheet by hand, so a typo must never stop the system (an empty
   * session time would read as 0 and log everybody out at once): a value that is
   * empty, not a whole number, or outside its range is ignored and the default used.
   */
  var SETTING_LIMITS = {
    LARGE_QTY_WARN: [1, 100000], MAX_TXN_LINES: [1, 500],
    SESSION_IDLE_MINUTES: [5, 240], SESSION_MAX_HOURS: [1, 24],
    LOCKOUT_ATTEMPTS: [3, 20], LOCKOUT_MINUTES: [1, 1440],
    PASSWORD_MIN_LENGTH: [8, 32], TEMP_PASSWORD_HOURS: [1, 720],
    MAX_ACTIVE_USERS: [1, 100]
  };

  /** Default text of a setting, or undefined. */
  function settingDefault(key) {
    for (var i = 0; i < SETTINGS_DEFAULTS.length; i++) if (SETTINGS_DEFAULTS[i][0] === key) return SETTINGS_DEFAULTS[i][1];
    return undefined;
  }

  /**
   * A setting's number from what is written in the sheet (Arabic digits accepted).
   * -> { value, valid } — when not valid, value is the default.
   */
  function settingNumber(key, raw) {
    var s = String(raw === undefined || raw === null ? '' : raw).trim()
      .replace(/[\u0660-\u0669]/g, function (c) { return String(c.charCodeAt(0) - 0x660); })
      .replace(/[\u06F0-\u06F9]/g, function (c) { return String(c.charCodeAt(0) - 0x6F0); });
    var n = /^\d{1,9}$/.test(s) ? Number(s) : NaN;
    var lim = SETTING_LIMITS[key];
    if (isFinite(n) && (!lim || (n >= lim[0] && n <= lim[1]))) return { value: n, valid: true };
    var def = settingDefault(key);
    return { value: def === undefined ? NaN : Number(def), valid: false };
  }

  /** Initial reference data (real operating data, editable by the Admin later). */
  var SEEDS = {
    Units: ['قطعة', 'درزن'],
    Seasons: ['صيفي', 'شتوي', 'جميع المواسم', 'غير محدد'],
    SizeGroups: [
      { name: 'بدون مقاس', system: true, sizes: [] },
      { name: 'مقاسات حرفية', system: false, sizes: [
        ['XS'], ['S'], ['M'], ['L'], ['XL'], ['2XL', 'XXL'], ['3XL', 'XXXL'], ['4XL', 'XXXXL'],
        ['5XL', 'XXXXXL'], ['6XL', 'XXXXXXL']
      ] },
      { name: 'مقاسات أحذية', system: false, sizes: (function () {
        var s = []; for (var n = 33; n <= 47; n++) s.push([String(n)]); return s;
      })() },
      { name: 'مقاسات أعمار', system: false, sizes: [['11-12'], ['13-14'], ['15-16']] }
    ]
  };

  /** ID prefixes and widths for codes generated via Counters. */
  var ID_FORMATS = {
    UNT: 2, SSN: 2, SG: 4, SZ: 4, ITM: 4, SKU: 5, USR: 4
  };

  // ------------------------------------------------------------ permissions

  /**
   * Grantable permissions. `levels`: ['YES'] for on/off, ['OWN','ALL'] for
   * cancel scope. No edit permission: a saved transaction is never edited; it is
   * cancelled (with a reason) and re-entered ("cancel & correct", scope review item 5). `requires`: the view permission it depends on.
   * Users, permissions, settings and the audit log are ADMIN-only (never grantable).
   */
  var PERMISSIONS = [
    { key: 'stock.view', section: 'المخزون والأرصدة', label: 'عرض', levels: ['YES'] },
    { key: 'stock.print', section: 'المخزون والأرصدة', label: 'طباعة', levels: ['YES'], requires: 'stock.view' },
    { key: 'items.view', section: 'الأصناف والمقاسات', label: 'عرض', levels: ['YES'] },
    { key: 'items.manage', section: 'الأصناف والمقاسات', label: 'إدارة', levels: ['YES'], requires: 'items.view' },
    { key: 'in.view', section: 'التوريد', label: 'عرض', levels: ['YES'] },
    { key: 'in.add', section: 'التوريد', label: 'إضافة', levels: ['YES'], requires: 'in.view' },
    { key: 'in.cancel', section: 'التوريد', label: 'إلغاء', levels: ['OWN', 'ALL'], requires: 'in.view' },
    { key: 'in.print', section: 'التوريد', label: 'طباعة', levels: ['YES'], requires: 'in.view' },
    { key: 'out.view', section: 'الصرف', label: 'عرض', levels: ['YES'] },
    { key: 'out.add', section: 'الصرف', label: 'إضافة', levels: ['YES'], requires: 'out.view' },
    { key: 'out.cancel', section: 'الصرف', label: 'إلغاء', levels: ['OWN', 'ALL'], requires: 'out.view' },
    { key: 'out.print', section: 'الصرف', label: 'طباعة', levels: ['YES'], requires: 'out.view' },
    { key: 'txn.backdate', section: 'صلاحيات خاصة', label: 'تسجيل حركة بتاريخ سابق', levels: ['YES'] }
  ];

  /** Starting-point presets (permissions are still stored per user). */
  var PRESETS = {
    VIEWER: { label: 'مشاهد', perms: {
      'stock.view': 'YES', 'items.view': 'YES', 'in.view': 'YES', 'out.view': 'YES' } },
    DATA_ENTRY: { label: 'مدخل بيانات', perms: {
      'stock.view': 'YES', 'items.view': 'YES', 'in.view': 'YES', 'out.view': 'YES',
      'in.add': 'YES', 'out.add': 'YES', 'in.cancel': 'OWN', 'out.cancel': 'OWN' } },
    STOREKEEPER: { label: 'أمين مخزن', perms: (function () {
      var p = {};
      PERMISSIONS.forEach(function (d) { p[d.key] = d.levels[d.levels.length - 1]; });
      return p;
    })() }
  };

  var ROLES = { ADMIN: 'ADMIN', USER: 'USER' };
  var ADMIN_USERNAME = 'admin';

  /** Password hash formats. Version 1 = HMAC(pepper, password) -> PBKDF2-HMAC-SHA256. */
  var HASH_VERSIONS = { 1: { iterations: 600000, dkLen: 32 } };
  var CURRENT_HASH_VERSION = 1;

  var AUTH = {
    USERNAME_PATTERN: /^[a-z0-9._]{3,30}$/,
    PASSWORD_MAX_LENGTH: 64,
    GLOBAL_FAIL_LIMIT: 100,          // failed logins system-wide per window before throttling
    GLOBAL_WINDOW_MINUTES: 10,
    SESSION_TOUCH_SECONDS: 120,      // how often LastActivityAt is persisted to the sheet
    SESSION_PURGE_THRESHOLD: 300     // purge expired session rows above this count
  };

  /**
   * Performance switches (all ON; they were measured on/off in Stage 2).
   * runScreenBench measures the screens on the real data.
   *  schemaCache – verify each table's header once and remember it (CacheService, 6 h)
   *  idemCache   – idempotency lookups hit the cache first, then a short tail read
   *  singleRead  – read a whole table with one getDataRange() call
   *  lightUserOps – user/admin writes skip the Operation Journal (they are safe
   *                 to stop half-way); idempotency is kept via the cache
   */
  var PERF = { schemaCache: true, idemCache: true, singleRead: true, lightUserOps: true };

  var LOCK_TIMEOUT_MS = 30000;
  var AUDIT_JSON_MAX = 45000; // a sheet cell holds at most 50,000 characters

  return {
    TZ: TZ,
    SCHEMA_VERSION: SCHEMA_VERSION,
    SCHEMA: SCHEMA,
    TABLE_ORDER: TABLE_ORDER,
    TABLE_AR: TABLE_AR,
    COLUMN_AR: COLUMN_AR,
    STATUS: STATUS,
    CATEGORY: CATEGORY,
    SETTINGS_DEFAULTS: SETTINGS_DEFAULTS,
    SETTING_LIMITS: SETTING_LIMITS,
    settingDefault: settingDefault,
    settingNumber: settingNumber,
    SEEDS: SEEDS,
    ID_FORMATS: ID_FORMATS,
    PERMISSIONS: PERMISSIONS,
    PRESETS: PRESETS,
    ROLES: ROLES,
    ADMIN_USERNAME: ADMIN_USERNAME,
    HASH_VERSIONS: HASH_VERSIONS,
    CURRENT_HASH_VERSION: CURRENT_HASH_VERSION,
    AUTH: AUTH,
    PERF: PERF,
    LOCK_TIMEOUT_MS: LOCK_TIMEOUT_MS,
    AUDIT_JSON_MAX: AUDIT_JSON_MAX
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Config;
}
