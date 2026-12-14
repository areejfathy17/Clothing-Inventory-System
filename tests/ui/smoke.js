'use strict';
/* UI smoke test: renders the real UI files in jsdom with a fake server. */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const ROOT = path.resolve(process.argv[2] || '.');
const Config = require(path.join(ROOT, 'src/server/core/Config.js'));
const Perms = require(path.join(ROOT, 'src/server/auth/Perms.js'));

let html = fs.readFileSync(path.join(ROOT, 'src/ui/Index.html'), 'utf8');
html = html.replace(/<\?!= include_\('([^']+)'\); \?>/g, (_, n) => fs.readFileSync(path.join(ROOT, 'src', n + '.html'), 'utf8'));
html = html.replace(/<link[^>]+fonts[^>]+>/g, ''); // no network in tests

const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (e) => {
  // jsdom's CSS parser does not support @page margin boxes ("صفحة X من Y"); real browsers do (Stage 0, S0-10).
  if (/Could not parse CSS stylesheet/.test(e.message)) return;
  errors.push('jsdomError: ' + (e.stack || e.message));
});
vc.on('error', (e) => errors.push('console.error: ' + e));

// ---------------- fake server
const CAT = (function () {
  const ref = {
    units: [{ unitId: 'UNT-01', name: 'قطعة', status: 'ACTIVE', version: 1 }, { unitId: 'UNT-03', name: 'درزن', status: 'ACTIVE', version: 1 }],
    seasons: [{ seasonId: 'SSN-01', name: 'صيفي', status: 'ACTIVE', version: 1 }, { seasonId: 'SSN-04', name: 'غير محدد', status: 'ACTIVE', version: 1 }],
    groups: [{ groupId: 'SG-0001', name: 'بدون مقاس', isSystem: true, status: 'ACTIVE', version: 1, sizes: [] },
             { groupId: 'SG-0002', name: 'مقاسات حرفية', isSystem: false, status: 'ACTIVE', version: 1,
               sizes: ['S', 'M', 'L', 'XL'].map((l, i) => ({ sizeId: 'SZ-000' + (i + 1), label: l, aliases: '', sortOrder: i + 1, status: 'ACTIVE', version: 1 })) }]
  };
  const sz = (id, label, qty, st) => ({ skuId: 'SKU-' + id, sizeId: 'SZ-' + id, label, sortOrder: 1, qty, min: 10, override: null, status: st, skuStatus: 'ACTIVE' });
  const items = [
    { itemId: 'ITM-0001', name: 'تيشيرت', category: 'F', unitId: 'UNT-01', unit: 'قطعة', seasonId: 'SSN-01', season: 'صيفي', groupId: 'SG-0002', group: 'مقاسات حرفية',
      noSize: false, minStock: 10, aliases: '', notes: '', status: 'ACTIVE', version: 2, hasHistory: true, totalQty: 25, lowCount: 1, outCount: 1,
      sizes: [sz('0001', 'S', 0, 'OUT'), sz('0002', 'M', 5, 'LOW'), sz('0003', 'L', 20, 'OK')] },
    { itemId: 'ITM-0002', name: 'حجاب', category: 'F', unitId: 'UNT-03', unit: 'درزن', seasonId: 'SSN-04', season: 'غير محدد', groupId: 'SG-0001', group: 'بدون مقاس',
      noSize: true, minStock: 0, aliases: 'طرحة', notes: '', status: 'ACTIVE', version: 1, hasHistory: false, totalQty: 30, lowCount: 0, outCount: 0,
      sizes: [{ skuId: 'SKU-0009', sizeId: '', label: '—', sortOrder: 0, qty: 30, min: 0, override: null, status: 'OK', skuStatus: 'ACTIVE' }] }
  ];
  const stock = [];
  items.forEach((it) => it.sizes.forEach((z) => stock.push({ skuId: z.skuId, itemId: it.itemId, item: it.name, category: it.category, season: it.season,
    seasonId: it.seasonId, size: z.label, sizeOrder: z.sortOrder, unit: it.unit, qty: z.qty, received: z.qty + 7, issued: 7, min: z.min, status: z.status })));
  for (let i = 0; i < 60; i++) stock.push({ skuId: 'SKU-X' + i, itemId: 'ITM-X' + i, item: 'صنف ' + i, category: 'M', season: 'صيفي', seasonId: 'SSN-01',
    size: 'M', sizeOrder: 1, unit: 'قطعة', qty: 50, min: 0, status: 'OK' });
  return { ref, items, stock };
})();
const state = { mustChange: true, users: [
  { userId: 'USR-0001', username: 'admin', fullName: 'مدير النظام', jobTitle: '', role: 'ADMIN', status: 'ACTIVE', state: 'ACTIVE', locked: false, lastLoginAt: null, version: 1 },
  { userId: 'USR-0002', username: 'noura.otaibi', fullName: 'نورة العتيبي', jobTitle: 'أمينة مخزن', role: 'USER', status: 'ACTIVE', state: 'PENDING_FIRST_LOGIN', locked: true, lastLoginAt: '2026-11-28T09:14:00.000Z', version: 3 }
], calls: [] };
function adminUser() { return { userId: 'USR-0001', username: 'admin', fullName: 'مدير النظام', role: 'ADMIN', status: 'ACTIVE', mustChangePassword: state.mustChange }; }
const handlers = {
  'auth.login': (p) => p.password === 'right' ? { token: 'a'.repeat(64), user: adminUser(), lastLoginAt: null, permissions: { admin: 'YES' }, session: { idleMinutes: 30, maxHours: 8 } }
                                               : { __error: { code: 'ERR-AUTH-INVALID', message: 'اسم المستخدم أو كلمة المرور غير صحيحة.' } },
  'auth.me': () => ({ user: adminUser(), permissions: { admin: 'YES' }, session: { idleMinutes: 30, maxHours: 8 } }),
  'auth.changePassword': (p) => { if (p.next.length < 10) return { __error: { code: 'ERR-PWD-SHORT', message: 'كلمة المرور قصيرة.' } }; state.mustChange = false; return { changed: true }; },
  'auth.logout': () => ({ loggedOut: true }),
  'auth.ping': () => ({ alive: true }),
  'users.list': () => state.users,
  'users.page': () => ({ users: state.users, meta: handlers['users.meta']() }),
  'users.meta': () => ({ permissions: Config.PERMISSIONS, presets: Object.keys(Config.PRESETS).map((k) => ({ key: k, label: Config.PRESETS[k].label, perms: Perms.preset(k) })), maxActiveUsers: 20 }),
  'users.getPermissions': () => ({ userId: 'USR-0002', role: 'USER', version: 3, permissions: { 'in.view': 'YES' } }),
  'users.setPermissions': (p) => ({ userId: p.userId, permissions: Perms.normalize(p.permissions), user: Object.assign({}, state.users[1], { version: 4 }) }),
  'users.create': (p) => ({ userId: 'USR-0003', username: p.username, tempPassword: 'Kp7m-Rx4w-Tz9q', user: { userId: 'USR-0003', username: p.username, fullName: p.fullName, jobTitle: '', role: 'USER', status: 'ACTIVE', state: 'PENDING_FIRST_LOGIN', locked: false, lastLoginAt: null, version: 1 } }),
  'users.resetPassword': () => ({ userId: 'USR-0002', tempPassword: 'Ab3d-Ef5g-Hj7k' }),
  'items.page': () => ({ items: CAT.items, ref: CAT.ref }),
  'system.integrity': () => state.integrity,
  'stock.page': (p) => { state.stockFrom = p.from; return { rows: CAT.stock, ref: CAT.ref, from: p.from || '' }; },
  'items.create': (p) => (/تشيرت/.test(p.name) && !p.confirmSimilar)
    ? { __error: { code: 'ERR-ITM-SIMILAR', message: 'توجد أصناف بأسماء مشابهة: «تيشيرت». هل أنت متأكد من أن هذا صنف مختلف؟' } }
    : (state.createdItem = p, { itemId: 'ITM-0099' }),
  'items.setSizes': (p) => { state.setSizes = p; return { itemId: 'ITM-0001' }; },
  'items.addSizes': (p) => { state.addSizes = p; return { itemId: p.itemId, added: p.sizeIds }; },
  'items.archive': () => ({ itemId: 'ITM-0001' }),
  'items.delete': (p) => (state.deletedItem = p.itemId, { itemId: p.itemId, mode: p.itemId === 'ITM-0002' ? 'DELETED' : 'ARCHIVED' }),
  'users.delete': (p) => (state.deletedUser = p.userId, { userId: p.userId, mode: 'DELETED' }),
  'sizes.delete': (p) => (state.deletedSize = p.sizeId, { sizeId: p.sizeId, mode: 'DELETED', removedFrom: 2 }),
  'sizes.deleteGroup': (p) => (state.deletedGroup = p.groupId, { groupId: p.groupId, mode: 'ARCHIVED' }),
  'lists.delete': (p) => (state.deletedList = p.id, { id: p.id, mode: 'DELETED' }),
  'in.form': () => ({ today: '2026-12-02', canBackdate: true, largeQty: 500, maxLines: 200, items: [
    { itemId: 'ITM-0001', name: 'تيشيرت', aliases: '', category: 'F', unit: 'قطعة', noSize: false,
      sizes: [{ sizeId: 'SZ-0001', label: 'S' }, { sizeId: 'SZ-0002', label: 'M' }].concat(state.setSizes || state.addSizes ? [{ sizeId: 'SZ-0003', label: 'L' }] : []),
      more: state.setSizes || state.addSizes ? [{ sizeId: 'SZ-0004', label: 'XL' }] : [{ sizeId: 'SZ-0003', label: 'L' }, { sizeId: 'SZ-0004', label: 'XL' }] },
    { itemId: 'ITM-0002', name: 'حجاب', aliases: 'طرحة', category: 'F', unit: 'درزن', noSize: true, sizes: [{ sizeId: '', label: '' }] }] }),
  'in.page': (p) => { (state.inPageCalls = state.inPageCalls || []).push(p);
    const rows = (state.inRows || []).map((r) => p.all ? Object.assign({}, r, { items: ['حجاب', 'تيشيرت', 'شراب', 'بنطلون', 'سروال'] }) : r);
    return { rows, total: rows.length, page: 0, pageSize: 50, users: [{ userId: 'USR-0001', name: 'مدير النظام' }] }; },
  'items.history': (p) => ({ partial: false,
    item: { itemId: p.itemId, name: 'تيشيرت', category: 'F', unit: 'قطعة', noSize: false, sizes: [{ sizeId: 'SZ-0001', label: 'S' }, { sizeId: 'SZ-0002', label: 'M' }] },
    lines: [{ date: '2026-12-01', txnNo: 'IN-2026-000001', type: 'IN', sizeId: 'SZ-0001', size: 'S', qty: 10, by: 'مدير النظام', notes: '' },
            { date: '2026-12-01', txnNo: 'IN-2026-000001', type: 'IN', sizeId: 'SZ-0002', size: 'M', qty: 5, by: 'مدير النظام', notes: '' },
            { date: '2026-12-03', txnNo: 'OUT-2026-000001', type: 'OUT', sizeId: 'SZ-0001', size: 'S', qty: 4, by: 'مدير النظام', notes: '' }] }),
  'in.get': (p) => ({ txnNo: p.txnNo, type: 'IN', date: '2026-12-02', notes: '', status: 'ACTIVE', by: 'مدير النظام', createdAt: '2026-12-02T08:00:00Z',
    version: 1, createdBy: 'USR-0001', cancelledBy: '', cancelledAt: null, cancelReason: '',
    items: [{ itemId: 'ITM-0002', name: 'حجاب', category: 'F', unit: 'درزن', sizes: [], lines: [{ sizeId: '', qty: 12 }], total: 12 },
            { itemId: 'ITM-0001', name: 'تيشيرت', category: 'F', unit: 'قطعة', sizes: [{ size: 'S', qty: 600 }, { size: 'M', qty: 4 }],
              lines: [{ sizeId: 'SZ-0001', qty: 600 }, { sizeId: 'SZ-0002', qty: 4 }], total: 604 }],
    totals: [{ unit: 'درزن', qty: 12 }, { unit: 'قطعة', qty: 604 }] }),
  'out.form': () => ({ today: '2026-12-03', canBackdate: false, largeQty: 500, maxLines: 200, items: [
    { itemId: 'ITM-0001', name: 'تيشيرت', aliases: '', category: 'F', unit: 'قطعة', noSize: false,
      sizes: [{ sizeId: 'SZ-0001', label: 'S', qty: 12 }, { sizeId: 'SZ-0002', label: 'M', qty: 4 }], zero: ['L'] }] }),
  'out.page': () => ({ rows: state.outRows || [] }),
  'out.create': (p) => {
    state.outCalls = (state.outCalls || 0) + 1;
    if (state.outCalls === 1) return { __error: { code: 'ERR-TXN-STOCK', message: 'الرصيد غير كافٍ في 1 من السطور. صحّح الكميات ثم أعد المحاولة.',
      details: { lines: [{ itemId: 'ITM-0001', sizeId: 'SZ-0002', available: 2, message: '«تيشيرت» مقاس M: المطلوب 3 والمتاح 2 فقط.' }] } } };
    state.outCreated = p;
    state.outRows = [{ txnNo: 'OUT-2026-000001', date: '2026-12-03', notes: '', status: 'ACTIVE', itemCount: 1, items: ['تيشيرت'],
      totals: [{ unit: 'قطعة', qty: 7 }], by: 'مدير النظام', createdBy: 'USR-0001', version: 1, createdAt: '2026-12-03T08:00:00Z' }];
    return { txnNo: 'OUT-2026-000001', date: '2026-12-03', lineCount: 2, totals: {},
      lines: [{ itemId: 'ITM-0001', sizeId: 'SZ-0001', qty: 5, remaining: 7 }, { itemId: 'ITM-0001', sizeId: 'SZ-0002', qty: 2, remaining: 0 }] };
  },
  'in.cancel': (p) => { state.inCancelled = p; state.inRows = (state.inRows || []).map((r) => Object.assign({}, r, { status: 'CANCELLED' }));
    return { txnNo: p.txnNo, status: 'CANCELLED' }; },
  'in.create': (p) => {
    if (!p.confirmLarge && p.lines.some((l) => l.qty > 500)) return { __error: { code: 'ERR-TXN-LARGE', message: 'كميات أكبر من المعتاد (أكثر من 500): «تيشيرت» مقاس S (600). هل أنت متأكد من صحتها؟' } };
    state.inCreated = p;
    state.inRows = [{ txnNo: 'IN-2026-000001', date: '2026-12-02', notes: p.notes, status: 'ACTIVE', itemCount: 5,
      items: ['حجاب', 'تيشيرت', 'شراب'],
      totals: [{ unit: 'قطعة', qty: 600 }, { unit: 'درزن', qty: 12 }], by: 'مدير النظام', createdAt: '2026-12-02T08:00:00Z' }];
    return { txnNo: 'IN-2026-000001', date: p.date, lineCount: p.lines.length, totals: {} };
  }
};
function makeRun(win) {
  function runner(ok, fail) {
    return {
      withSuccessHandler: (f) => runner(f, fail),
      withFailureHandler: (f) => runner(ok, f),
      api: (req) => setTimeout(() => {
        state.calls.push(req);
        const fn = handlers[req.action];
        if (!fn) return ok({ ok: false, error: { code: 'ERR-API-BAD', message: 'bad' } });
        const r = fn(req.payload || {});
        if (r && r.__error) return ok({ ok: false, error: r.__error });
        ok(JSON.parse(JSON.stringify({ ok: true, data: r })));
      }, 5)
    };
  }
  return { script: { run: runner(() => {}, () => {}) } };
}

const dom = new JSDOM(html, {
  runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc, url: 'https://example.test/',
  beforeParse(win) {
    win.google = makeRun(win);
    if (!win.crypto || !win.crypto.randomUUID) win.crypto = require('crypto').webcrypto;
    win.scrollTo = () => {};
  }
});
const w = dom.window, d = w.document;
const wait = (ms) => new Promise((r) => setTimeout(r, ms || 60));
const $ = (s) => d.querySelector(s);
const results = [];
function check(name, cond) { results.push([name, !!cond]); }
function type(el, v) { el.value = v; el.dispatchEvent(new w.Event('input', { bubbles: true })); }
function submit(form) { form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); }

(async () => {
  await wait(100);
  check('login renders', $('.auth-box h2') && $('.auth-box h2').textContent === 'مرحبًا بعودتك');
  check('brand panel', $('.auth-brand h1') && $('.feature-list li'));
  check('no demo credentials', !$('#app').textContent.includes('123456'));
  const eye = $('.eye-btn'), pass = $('#lg-pass');
  eye.click(); check('eye shows password', pass.type === 'text' && eye.getAttribute('aria-label') === 'إخفاء كلمة المرور');
  eye.click(); check('eye hides password', pass.type === 'password');
  submit($('form.auth-box')); await wait();
  check('empty login error', $('.alert.error') && /يرجى إدخال/.test($('.alert.error').textContent));
  type($('#lg-user'), 'admin'); type(pass, 'wrong'); submit($('form.auth-box')); await wait(120);
  check('invalid login message', /غير صحيحة/.test($('.alert.error').textContent) && $('.alert.error .code').textContent === 'ERR-AUTH-INVALID');
  type($('#lg-pass'), 'right'); submit($('form.auth-box')); await wait(150);
  check('force password view', $('.auth-box h2').textContent === 'تعيين كلمة مرور جديدة');
  type($('#pf-current'), 'temp'); type($('#pf-new'), 'blue-tea-window-7'); type($('#pf-confirm'), 'different');
  check('strength meter', $('.strength').getAttribute('data-score') !== '0');
  submit(d.querySelector('.auth-box form')); await wait();
  check('mismatch error', /غير متطابقتين/.test($('.alert.error').textContent));
  type($('#pf-confirm'), 'blue-tea-window-7'); submit(d.querySelector('.auth-box form')); await wait(150);
  check('home after change', $('.hero h2') && $('.hero h2').textContent.includes('مدير النظام'));
  check('sidebar admin group', [...d.querySelectorAll('.sb-group')].some((g) => g.textContent === 'الإدارة'));
  check('header title', $('.header h1').textContent === 'الرئيسية');
  check('tiles rendered', d.querySelectorAll('.tile').length >= 5);
  check('no empty home tile (hidden «حسابي» is reached from the user menu only)', [...d.querySelectorAll('.tile b')].every((x) => x.textContent.trim()) &&
        ![...d.querySelectorAll('.tile b')].some((x) => x.textContent.includes('حسابي')));
  check('session persisted', JSON.parse(w.sessionStorage.getItem('auth')).token.length === 64);

  [...d.querySelectorAll('.sb-link')].find((a) => a.textContent.includes('المستخدمون')).click(); await wait(150);
  check('users table', d.querySelectorAll('.tbl tbody tr').length === 2);
  check('locked badge', [...d.querySelectorAll('.badge.bad')].some((b) => b.textContent === 'مقفل مؤقتًا'));
  check('admin row has only edit', d.querySelectorAll('.tbl tbody tr')[0].querySelectorAll('.icon-btn').length === 1);
  check('counter', /2 من 20/.test($('.toolbar .count').textContent));
  type($('#us-search'), 'نورة'); await wait();
  check('search filters', d.querySelectorAll('.tbl tbody tr').length === 1);
  type($('#us-search'), ''); await wait();

  d.querySelector('[data-tip="الصلاحيات"]').click(); await wait(150);
  check('permissions modal', $('.modal.wide') && d.querySelectorAll('.perm-grid tbody tr').length === 4); // dashboard + reports sections removed (scope items 3-4)
  check('permissions: no «تعديل» column; note without the dropped screens',
        [...d.querySelectorAll('.perm-grid thead th')].map((x) => x.textContent).join('|') === 'القسم|عرض|إضافة / إدارة|إلغاء|طباعة' &&
        $('.modal.wide').textContent.includes('مقاس وصل لأول مرة') && !$('.modal.wide').textContent.includes('سجل التدقيق'));
  const presetBtn = [...d.querySelectorAll('.pill-btn')].find((b) => b.textContent === 'أمين مخزن'); presetBtn.click(); await wait();
  check('preset applied (switches on)', [...d.querySelectorAll('.perm-grid input[type=checkbox]')].every((c) => c.checked));
  const inView = d.querySelector('[aria-label="التوريد — عرض"]'); inView.checked = false; inView.dispatchEvent(new w.Event('change')); await wait();
  check('unchecking view clears dependants', d.querySelector('[aria-label="التوريد — إضافة"]').checked === false &&
        d.querySelector('[aria-label="التوريد — إلغاء"]').value === '');
  [...d.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent.includes('حفظ الصلاحيات')).click(); await wait(150);
  const setCall = state.calls.filter((c) => c.action === 'users.setPermissions').pop();
  check('setPermissions sent with idem + version', setCall && setCall.idem && setCall.payload.version === 3 && !setCall.payload.permissions['in.add']);
  check('modal closed after save', !$('.modal.wide'));

  [...d.querySelectorAll('.card-head .btn')].find((b) => b.textContent.includes('إضافة مستخدم')).click(); await wait(100);
  type($('#uf-username'), 'test.store'); type($('#uf-fullname'), 'موظف تجريبي');
  [...d.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent.includes('إنشاء المستخدم')).click(); await wait(250);
  check('temp password modal', $('.temp-pass') && $('.temp-pass').textContent.includes('Kp7m-Rx4w-Tz9q'));
  check('temp modal not dismissible by X', !d.querySelector('.modal .x'));
  check('new user appears without reload', d.querySelectorAll('.tbl tbody tr').length === 3);
  check('single request for users page', state.calls.filter((c) => c.action === 'users.page').length === 1 && state.calls.filter((c) => c.action === 'users.meta').length === 0);
  check('perf log recorded', w.App.perf.length > 0 && w.App.perf.every((x) => typeof x.totalMs === 'number'));
  [...d.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent.includes('تم')).click(); await wait(80);

  // user menu -> account
  $('.user-chip').click(); await wait();
  check('dropdown opens', $('.dropdown-menu'));
  [...d.querySelectorAll('.dropdown-menu button')][0].click(); await wait(80);
  check('account page', $('.header h1').textContent === 'حسابي' && $('#pf-current'));

  // XSS: a malicious name must render as text
  state.users[1].fullName = '<img src=x onerror="window.__pwned=1">';
  [...d.querySelectorAll('.sb-link')].find((a) => a.textContent.includes('المستخدمون')).click(); await wait(150);
  check('XSS-safe rendering', !w.__pwned && !d.querySelector('.tbl img'));

  // session lost
  handlers['users.list'] = () => ({ __error: { code: 'ERR-AUTH-REPLACED', message: 'تم تسجيل الدخول بحسابك من جهاز آخر.' } });
  [...d.querySelectorAll('.sb-link')].find((a) => a.textContent.includes('المستخدمون')).click(); await wait(150);
  check('session lost -> login with notice', $('.auth-box h2').textContent === 'مرحبًا بعودتك' && /جهاز آخر/.test($('.alert.info').textContent));
  check('session cleared', w.sessionStorage.getItem('auth') === null);

  // ---------------- Stage 3: catalog screens (log back in after the session-lost scenario)
  handlers['users.list'] = () => state.users;
  type(d.querySelector('#lg-user'), 'admin'); type(d.querySelector('#lg-pass'), 'right');
  submit(d.querySelector('form.auth-box')); await wait(200);
  const nav = (txt) => [...d.querySelectorAll('.sb-link')].find((a) => a.textContent.includes(txt));
  check('nav has items/stock/sizes without soon', nav('الأصناف') && nav('المخزون') && nav('المقاسات') && !nav('الأصناف').querySelector('.soon'));
  nav('الأصناف').click(); await wait(150);
  check('items table', d.querySelectorAll('.tbl tbody tr').length === 2);
  check('category/season pills', d.querySelector('.pill.cat-f') && d.querySelector('.pill.sea-summer'));
  check('size chips colored by status', d.querySelector('.chip-size.out') && d.querySelector('.chip-size.low'));
  type(d.querySelector('#it-search'), 'طرحه'); await wait();
  check('search matches alias (normalized)', d.querySelectorAll('.tbl tbody tr').length === 1);
  type(d.querySelector('#it-search'), ''); await wait();
  d.querySelector('.tbl tbody tr').click(); await wait(80);
  check('drawer opens with per-size table', d.querySelector('.drawer') && d.querySelectorAll('.drawer tbody tr').length >= 1);
  d.querySelector('.drawer-backdrop').click(); await wait(50);
  [...d.querySelectorAll('.card-head .btn')].find((b) => b.textContent.includes('إضافة صنف')).click(); await wait(100);
  type(d.querySelector('#if-name'), 'تشيرت'); await wait();
  check('live similar suggestions', d.querySelector('.suggest') && d.querySelector('.suggest').textContent.includes('تيشيرت'));
  const grp = d.querySelector('#if-group'); grp.value = 'SG-0002'; grp.dispatchEvent(new w.Event('change'));
  check('size picker pre-checked', d.querySelectorAll('.size-pick input:checked').length === 4);
  d.querySelector('#if-unit').value = 'UNT-01';
  [...d.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent.includes('إضافة الصنف')).click(); await wait(150);
  check('similar -> confirm dialog', [...d.querySelectorAll('.modal h3')].some((x) => x.textContent === 'أسماء مشابهة'));
  [...d.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent.includes('نعم، صنف مختلف')).click(); await wait(250);
  check('resubmitted with confirmSimilar and sizes', state.createdItem && state.createdItem.confirmSimilar === true &&
        state.createdItem.sizeIds.length === 4 && state.createdItem.category === 'F');
  nav('المخزون').click(); await wait(150);
  check('stock KPIs', d.querySelectorAll('.kpi').length === 4);
  const kp = [...d.querySelectorAll('.kpi')].map((k) => k.textContent);
  check('KPI items: words on separate lines', kp[0].includes('62 صنفًا') && kp[0].includes('64 مقاسًا') && d.querySelectorAll('.kpi')[0].querySelectorAll('.val').length === 1);
  check('KPI available: one line per unit + issued', d.querySelectorAll('.kpi')[1].querySelectorAll('.val').length === 2 &&
        kp[1].includes('3,025 قطعة') && kp[1].includes('30 درزن') && kp[1].includes('المصروف منذ بداية التشغيل') && kp[1].includes('21 قطعة · 7 درزن'));
  check('KPI low/out explain and name sizes', kp[2].includes('مقاس واحد') && kp[2].includes('وصلت إلى الحد الأدنى أو أقل') && kp[2].includes('تيشيرت: M') &&
        kp[3].includes('رصيدها صفر بعد أن كانت متوفرة') && kp[3].includes('تيشيرت: S') && kp[3].includes('اضغط لعرضها'));
  check('stock paginated', d.querySelectorAll('.tbl tbody tr').length === 50 && !d.querySelector('.pager').classList.contains('hidden'));
  [...d.querySelectorAll('.kpi')][2].click(); await wait(80);
  check('KPI filter LOW', d.querySelectorAll('.tbl tbody tr').length === 1);
  w.print = () => { state.printed = d.querySelectorAll('#print-root .print-tbl tbody tr').length; };
  [...d.querySelectorAll('.card-head .btn')].find((b) => b.textContent.includes('طباعة')).click(); await wait(50);
  check('print uses in-page method with filtered rows', state.printed === 1);
  nav('المقاسات').click(); await wait(150);
  nav('الأصناف').click(); await wait(150);
  check('items table shows creation date column', [...d.querySelectorAll('.tbl th')].some((t) => t.textContent === 'تاريخ الإضافة'));
  const tsRow = [...d.querySelectorAll('.tbl tbody tr')].find((tr) => tr.textContent.includes('تيشيرت'));
  const sum = tsRow && tsRow.querySelector('.stock-sum');
  check('stock status in plain words', [...d.querySelectorAll('.tbl th')].some((t) => t.textContent === 'حالة المخزون') && sum &&
        sum.textContent.includes('نفد في مقاس واحد من 3') && sum.textContent.includes('منخفض في مقاس واحد') &&
        sum.title === 'نفد: S — منخفض: M');
  const hijabRow = [...d.querySelectorAll('.tbl tbody tr')].find((tr) => tr.textContent.includes('حجاب'));
  hijabRow.querySelector('[data-tip="حذف"]').click(); await wait(60);
  [...d.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent === 'حذف').click(); await wait(150);
  check('item smart delete sent', state.deletedItem === 'ITM-0002');
  check('delete toast explains result', [...d.querySelectorAll('.toast')].some((t) => t.textContent.includes('حذف الصنف نهائيًا')));
  nav('المستخدمون').click(); await wait(150);
  const nouraRow = [...d.querySelectorAll('.tbl tbody tr')].find((tr) => tr.textContent.includes('noura.otaibi'));
  check('users have delete action', nouraRow && nouraRow.querySelector('[data-tip="حذف المستخدم"]'));
  nouraRow.querySelector('[data-tip="حذف المستخدم"]').click(); await wait(60);
  [...d.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent === 'حذف').click(); await wait(150);
  check('deleted user removed from list', state.deletedUser === 'USR-0002' &&
    ![...d.querySelectorAll('.tbl tbody tr')].some((tr) => tr.textContent.includes('noura.otaibi')));
  nav('المقاسات').click(); await wait(150);
  check('sizes page groups + admin lists', d.querySelectorAll('.group-card').length === 3 && d.body.textContent.includes('الوحدات والمواسم'));
  check('sizes use delete, not archive', d.querySelectorAll('.size-row [data-tip="حذف"]').length === 4 &&
        d.querySelectorAll('[data-tip="حذف المجموعة"]').length === 1 && !d.querySelector('[data-tip="أرشفة"]'));
  d.querySelectorAll('.size-row [data-tip="حذف"]')[1].click(); await wait(60);
  check('size delete confirm counts items', $('.modal') && $('.modal').textContent.includes('يُزال من صنف واحد'));
  [...d.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent === 'حذف').click(); await wait(150);
  check('size smart delete sent + toast', state.deletedSize === 'SZ-0002' &&
        [...d.querySelectorAll('.toast')].some((t) => t.textContent.includes('تم حذف المقاس نهائيًا وإزالته من صنفين')));
  d.querySelector('[data-tip="حذف المجموعة"]').click(); await wait(60);
  [...d.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent === 'حذف').click(); await wait(150);
  check('group delete archived toast', state.deletedGroup === 'SG-0002' &&
        [...d.querySelectorAll('.toast')].some((t) => t.textContent.includes('تمت أرشفتها بدلًا من حذفها')));
  [...d.querySelectorAll('.chip-size')].find((c) => c.textContent === 'درزن').click(); await wait(60);
  [...d.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent === 'حذف').click(); await wait(150);
  check('unit delete sent', state.deletedList === 'UNT-03');

  // ---------- Stage 4: IN
  const lastModal = () => [...d.querySelectorAll('.modal')].pop();
  const footBtn = (txt) => [...lastModal().querySelectorAll('.modal-foot .btn')].find((x) => x.textContent.includes(txt));
  const blocks = () => [...d.querySelectorAll('.txn-block')];
  check('nav IN without soon', nav('التوريد') && !nav('التوريد').querySelector('.soon'));
  nav('التوريد').click(); await wait(150);
  check('IN empty list', d.body.textContent.includes('لا توجد عمليات توريد بعد'));
  [...d.querySelectorAll('.card-head .btn')].find((x) => x.textContent.includes('توريد جديد')).click(); await wait(150);
  check('IN form opens with today', $('#in-date') && $('#in-date').value === '2026-12-02' && !$('#in-date').disabled);
  type($('#in-search'), 'طرحه'); await wait(30);
  const pick1 = [...d.querySelectorAll('.picker-list button')];
  check('picker finds by normalized alias', pick1.length === 1 && pick1[0].textContent.includes('حجاب'));
  pick1[0].click(); await wait(60);
  check('block for no-size item', blocks().length === 1 && blocks()[0].querySelectorAll('input').length === 1);
  type(blocks()[0].querySelector('input'), '١٢'); await wait(20);
  check('live total (Arabic digits ok)', $('.txn-total').textContent.includes('12 درزن'));
  type($('#in-search'), 'تيش'); await wait(30);
  d.querySelector('.picker-list button').click(); await wait(60);
  check('sized item shows a box per size', blocks().length === 2 && blocks()[1].querySelectorAll('input').length === 2);
  type($('#in-search'), 'تيش'); await wait(30);
  d.querySelector('.picker-list button').click(); await wait(60);
  check('same item not added twice', blocks().length === 2 && [...d.querySelectorAll('.toast')].some((t) => t.textContent.includes('مضاف مسبقًا')));
  const sIn = blocks()[1].querySelectorAll('input')[0];
  type(sIn, 'abc');
  footBtn('حفظ التوريد').click(); await wait(80);
  check('invalid qty blocked client-side', sIn.classList.contains('invalid') && !state.inCreated);
  type(sIn, '600');
  footBtn('حفظ التوريد').click(); await wait(80);
  check('summary confirm per unit', lastModal().textContent.includes('صنفين') && lastModal().textContent.includes('600 قطعة') && lastModal().textContent.includes('12 درزن'));
  footBtn('تأكيد الحفظ').click(); await wait(120);
  check('large qty asks to confirm', lastModal().textContent.includes('أكبر من المعتاد'));
  footBtn('نعم، الكميات صحيحة').click(); await wait(150);
  check('IN sent with lines + confirmLarge', state.inCreated && state.inCreated.confirmLarge === true && state.inCreated.lines.length === 2 &&
        state.inCreated.lines.some((l) => l.itemId === 'ITM-0002' && l.sizeId === '' && l.qty === 12) &&
        state.inCreated.lines.some((l) => l.itemId === 'ITM-0001' && l.sizeId === 'SZ-0001' && l.qty === 600));
  const inIdems = state.calls.filter((c) => c.action === 'in.create').map((c) => c.idem);
  check('IN retry keeps the same idempotency key', inIdems.length === 2 && inIdems[0] === inIdems[1]);
  check('IN saved toast + list refreshed', [...d.querySelectorAll('.toast')].some((t) => t.textContent.includes('IN-2026-000001')) &&
        !d.querySelector('#in-date') && d.querySelector('.tbl tbody tr') && d.querySelector('.tbl tbody tr').textContent.includes('IN-2026-000001'));
  const inRow = d.querySelector('.tbl tbody tr');
  check('IN row shows visible actions', inRow.querySelector('[data-tip="عرض التفاصيل"]') && inRow.querySelector('[data-tip="تصحيح"]') && inRow.querySelector('[data-tip="إلغاء"]'));
  check('IN list speaks in items', [...d.querySelectorAll('.tbl th')].map((x) => x.textContent).join('|') === 'رقم العملية|التاريخ|الأصناف|الكمية|سجّلها|ملاحظات|الإجراءات' &&
        d.querySelector('.tbl tbody tr').textContent.includes('حجاب، تيشيرت، و3 أصناف أخرى'));
  d.querySelector('.tbl tbody tr').click(); await wait(120);
  const boxes = [...d.querySelectorAll('.drawer .size-box')].map((x) => x.querySelector('small').textContent + '=' + x.querySelector('b').textContent);
  const cards = [...d.querySelectorAll('.drawer .txd-item')];
  check('IN details: a card per item, a box per size (size above, quantity below)', cards.length === 2 &&
        boxes.join('|') === 'S=600|M=4' && cards[1].querySelector('.txd-total').textContent === 'الإجمالي: 604 قطعة' &&
        cards[0].textContent.includes('بدون مقاس') && !cards[0].querySelector('.size-boxes') &&
        $('.drawer').textContent.includes('عدد الأصناف') && !$('.drawer').textContent.includes('السطور'));
  const drawerBtn = (txt) => [...d.querySelectorAll('.drawer .modal-foot .btn')].find((x) => x.textContent.includes(txt));
  check('details offer cancel + correct', drawerBtn('تصحيح') && drawerBtn('إلغاء العملية'));
  drawerBtn('تصحيح').click(); await wait(60);
  check('cancel asks for a reason', lastModal().textContent.includes('سبب الإلغاء') && lastModal().textContent.includes('لا يمكن التراجع'));
  footBtn('إلغاء ثم تصحيح').click(); await wait(60);
  check('empty reason refused', lastModal().querySelector('.alert.error') && !state.inCancelled);
  type($('#cx-reason'), 'الوحدة مسجلة خطأ');
  footBtn('إلغاء ثم تصحيح').click(); await wait(250);
  check('cancel sent with reason + version', state.inCancelled && state.inCancelled.txnNo === 'IN-2026-000001' &&
        state.inCancelled.reason === 'الوحدة مسجلة خطأ' && state.inCancelled.version === 1);
  check('correct form prefilled', lastModal().textContent.includes('تصحيح التوريد IN-2026-000001') && blocks().length === 2 &&
        blocks()[0].querySelector('input').value === '12' && blocks()[1].querySelectorAll('input')[0].value === '600' &&
        $('#in-notes').value.includes('تصحيح للعملية IN-2026-000001'));
  footBtn('إلغاء').click(); await wait(150);
  const cxRow = [...d.querySelectorAll('.tbl tbody tr')].find((tr) => tr.classList.contains('archived') && tr.textContent.includes('ملغاة'));
  check('cancelled row marked in the list', !!cxRow);
  check('cancelled row offers view only', cxRow && cxRow.querySelector('[data-tip="عرض التفاصيل"]') && !cxRow.querySelector('[data-tip="تصحيح"]') && !cxRow.querySelector('[data-tip="إلغاء"]'));
  nav('الأصناف').click(); await wait(150);
  check('items have «إضافة كمية»', d.querySelectorAll('.tbl tbody [data-tip="إضافة كمية"]').length >= 1);
  [...d.querySelectorAll('.card-head .btn')].find((x) => x.textContent.includes('إضافة صنف')).click(); await wait(60);
  const grp2 = $('#if-group'); grp2.value = 'SG-0002'; grp2.dispatchEvent(new w.Event('change')); await wait(30);
  check('new item form offers quantity now', lastModal().textContent.includes('الكمية الواردة الآن') && lastModal().querySelectorAll('.qty-grid input').length === 4);
  footBtn('إلغاء').click(); await wait(30);
  nav('المخزون').click(); await wait(150);
  check('stock rows have «إضافة كمية»', d.querySelectorAll('.tbl tbody [data-tip="إضافة كمية"]').length > 0);
  d.querySelector('.tbl tbody [data-tip="إضافة كمية"]').click(); await wait(150);
  check('«إضافة كمية» opens IN with the item', blocks().length === 1);
  footBtn('إلغاء').click(); await wait(30);

  // ---------- Stage 5: OUT
  check('nav OUT without soon', nav('الصرف') && !nav('الصرف').querySelector('.soon'));
  nav('الصرف').click(); await wait(150);
  check('OUT empty list', d.body.textContent.includes('لا توجد عمليات صرف بعد'));
  [...d.querySelectorAll('.card-head .btn')].find((x) => x.textContent.includes('صرف جديد')).click(); await wait(150);
  check('OUT form: date locked without backdate permission', $('#out-date') && $('#out-date').disabled && $('#out-date').value === '2026-12-03');
  type($('#out-search'), 'تيش'); await wait(30);
  check('OUT picker shows what is available', d.querySelector('.picker-list button').textContent.includes('المتاح: 16'));
  d.querySelector('.picker-list button').click(); await wait(60);
  const ob = blocks()[0];
  const [oS, oM] = ob.querySelectorAll('input');
  check('OUT cells show available + empty sizes', ob.textContent.includes('المتاح: 12') && ob.textContent.includes('المتاح: 4') && ob.textContent.includes('نفد: L'));
  type(oS, '5'); await wait(20);
  check('live remaining under the box', ob.querySelectorAll('.rest')[0].textContent === 'المتبقي: 7');
  type(oM, '6'); await wait(20);
  check('over available shown in red', ob.querySelectorAll('.rest')[1].textContent.includes('أكبر من المتاح (4)') && ob.querySelectorAll('.rest')[1].classList.contains('over'));
  footBtn('حفظ الصرف').click(); await wait(80);
  check('over available blocked before sending', oM.classList.contains('invalid') && !state.outCalls && lastModal().textContent.includes('أكبر من الرصيد المتاح'));
  type(oM, '3');
  footBtn('حفظ الصرف').click(); await wait(80);
  check('OUT summary confirm', lastModal().textContent.includes('سيتم تسجيل صرف') && lastModal().textContent.includes('8 قطعة'));
  footBtn('تأكيد الحفظ').click(); await wait(150);
  check('server refusal keeps the form and refreshes availability', $('#out-search') && oM.classList.contains('invalid') &&
        ob.textContent.includes('المتاح: 2') && lastModal().textContent.includes('المطلوب 3 والمتاح 2 فقط'));
  type(oM, '2');
  footBtn('حفظ الصرف').click(); await wait(80);
  footBtn('تأكيد الحفظ').click(); await wait(200);
  check('OUT sent', state.outCreated && state.outCreated.lines.length === 2 && state.outCreated.lines[1].qty === 2);
  const res = lastModal();
  check('«تم الصرف» shows issued and remaining', res.textContent.includes('تم الصرف — OUT-2026-000001') &&
        [...res.querySelectorAll('tbody tr')].map((tr) => tr.textContent).join('|').includes('S5 قطعة7 قطعة') &&
        [...res.querySelectorAll('tbody tr')].map((tr) => tr.textContent).join('|').includes('M2 قطعة0 قطعة'));
  footBtn('إغلاق').click(); await wait(150);
  check('OUT list refreshed', d.querySelector('.tbl tbody tr') && d.querySelector('.tbl tbody tr').textContent.includes('OUT-2026-000001'));
  // ---------- the client's «المصروف والمتبقي» report
  nav('المخزون').click(); await wait(150);
  check('stock = issued/remaining report', [...d.querySelectorAll('.tbl th')].map((x) => x.textContent).join('|').includes('الوارد|المصروف|المتبقي') &&
        d.body.textContent.includes('المصروف والمتبقي'));
  // client request (UAT): each card split by section, computed here from the same rows
  const splits = () => [...d.querySelectorAll('.kpi .ksplit')].map((x) => x.textContent);
  const nItems = (c) => new Set(CAT.stock.filter((r) => r.category === c).map((r) => r.itemId)).size;
  const qtyOf = (c, unit) => CAT.stock.filter((r) => r.category === c && r.unit === unit).reduce((a, r) => a + r.qty, 0);
  const lowOf = (c) => CAT.stock.filter((r) => r.category === c && r.status === 'LOW').length;
  const sp = splits();
  check('cards: ذكور / إناث shown together, as the same section badges', sp.length >= 3 && sp[0].includes('ذكور') && sp[0].includes('إناث') &&
        d.querySelectorAll('.kpi .ksplit .pill.cat-m').length >= 3 && d.querySelectorAll('.kpi .ksplit .pill.cat-f').length >= 3 &&
        sp[0].includes(nItems('M') + ' صنفًا') && sp[1].includes(w.Fmt.num(qtyOf('M', 'قطعة')) + ' قطعة') &&
        sp.some((t) => t.includes('ذكورلا يوجد')) && lowOf('F') === 1 && sp.some((t) => t.includes('إناثمقاس واحد')) &&
        sp.some((t) => t.includes('ذكورلا شيء')) && !sp.some((t) => t.includes('—')));
  $('#st-cat').value = 'F'; $('#st-cat').dispatchEvent(new w.Event('change')); await wait(30);
  check('cards: no split once a section is chosen', splits().length === 0);
  $('#st-cat').value = ''; $('#st-cat').dispatchEvent(new w.Event('change')); await wait(30);
  const stockHeads = () => [...d.querySelectorAll('.tbl th')].map((x) => x.textContent);
  check('no «رصيد أول المدة» without «من تاريخ»', !stockHeads().includes('رصيد أول المدة'));
  const from = $('#st-from'); from.value = '2026-11-01'; from.dispatchEvent(new w.Event('change')); await wait(150);
  check('«من تاريخ» reloads the report', state.stockFrom === '2026-11-01');
  check('«رصيد أول المدة» appears before الوارد', stockHeads().join('|').includes('المقاس|رصيد أول المدة|الوارد|المصروف|المتبقي'));
  w.print = () => { state.printedCols = d.querySelectorAll('#print-root .print-tbl thead th').length; state.printedHead = $('#print-root .print-head').textContent;
                    state.printedRows = [...d.querySelectorAll('#print-root .print-tbl tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent)); };
  [...d.querySelectorAll('.card-head .btn')].find((x) => x.textContent.includes('طباعة')).click(); await wait(50);
  check('print = items, opening, received, issued, remaining', state.printedCols === 8 && state.printedHead.includes('تقرير المصروف والمتبقي') &&
        state.printedHead.includes('من 01/11/2026 حتى اليوم') && state.printedHead.includes('رصيد أول المدة في 01/11/2026'));
  // opening = remaining − received + issued, so every printed row adds up
  check('every row adds up: opening + received − issued = remaining', state.printedRows.length > 0 &&
        state.printedRows.every((c) => { const n = (x) => Number(String(x).replace(/[^0-9-]/g, '')) || 0; return n(c[3]) + n(c[4]) - n(c[5]) === n(c[6]); }) &&
        state.printedRows.some((c) => c[1] === 'صنف 0' && c[3] === '50'));

  // ---------- Stage 6: search, filters, print, item history
  nav('التوريد').click(); await wait(150);
  check('IN filter bar', $('#in-q') && $('#in-from') && $('#in-to') && $('#in-by') && $('#in-cx') && !$('#in-cx').checked &&
        [...$('#in-by').options].some((o) => o.textContent === 'مدير النظام'));
  type($('#in-q'), 'حجاب'); await wait(450);
  const lastIn = () => state.inPageCalls[state.inPageCalls.length - 1];
  check('search sent to the server (debounced)', lastIn().q === 'حجاب' && lastIn().showCancelled === false && lastIn().page === 0);
  $('#in-cx').checked = true; $('#in-cx').dispatchEvent(new w.Event('change')); await wait(120);
  $('#in-from').value = '2026-11-01'; $('#in-from').dispatchEvent(new w.Event('change')); await wait(120);
  check('«إظهار الملغاة» and dates sent', lastIn().showCancelled === true && lastIn().from === '2026-11-01' && lastIn().q === 'حجاب');
  check('count shows matches', $('.toolbar .count').textContent.includes('عملية'));
  w.print = () => { state.inPrint = { rows: d.querySelectorAll('#print-root .print-tbl tbody tr').length, head: $('#print-root .print-head').textContent,
                                      firstRow: $('#print-root .print-tbl tbody tr').textContent }; };
  [...d.querySelectorAll('.card-head .btn')].find((x) => x.textContent.includes('طباعة')).click(); await wait(150);
  check('IN list print = every match with full item list + filters', lastIn().all === true && state.inPrint && state.inPrint.rows === 1 &&
        state.inPrint.head.includes('تقرير عمليات التوريد') && state.inPrint.head.includes('من 01/11/2026') && state.inPrint.head.includes('بحث: حجاب') &&
        state.inPrint.firstRow.includes('سروال'));
  nav('المخزون').click(); await wait(150);
  check('no «حركات الصنف» icon in the stock rows', !d.querySelector('.tbl tbody [data-tip="حركات الصنف"]'));
  nav('الأصناف').click(); await wait(150);
  check('no «حركات الصنف» icon in the items rows', !d.querySelector('.tbl tbody [data-tip="حركات الصنف"]'));
  d.querySelector('.tbl tbody tr').click(); await wait(80);
  drawerBtn('حركات الصنف').click(); await wait(150);
  const hm = lastModal();
  check('item history opens from the item details', hm.textContent.includes('حركات الصنف: تيشيرت') && hm.querySelectorAll('tbody tr').length === 3);
  check('period line: all time, all sizes', hm.querySelector('.alert.info').textContent === 'خلال الفترة منذ البداية: وارد 15 — منصرف 4 قطعة (كل المقاسات)');
  check('no running-balance column or hint', ![...hm.querySelectorAll('th')].some((x) => x.textContent === 'الرصيد بعدها') &&
        !hm.textContent.includes('اختر مقاسًا') && [...hm.querySelectorAll('th')].map((x) => x.textContent).join('|') === 'التاريخ|رقم العملية|النوع|المقاس|وارد|منصرف|سجّلها');
  const hs = $('#ih-size'); hs.value = 'SZ-0001'; hs.dispatchEvent(new w.Event('change')); await wait(30);
  check('size list filters the rows', hm.querySelectorAll('tbody tr').length === 2 &&
        [...hm.querySelectorAll('tbody tr')].every((tr) => tr.textContent.includes('S')));
  $('#ih-from').value = '2026-12-02'; $('#ih-from').dispatchEvent(new w.Event('change')); await wait(30);
  check('period filters the rows and the totals', hm.querySelectorAll('tbody tr').length === 1 &&
        hm.querySelector('.alert.info').textContent === 'خلال الفترة من 02/12/2026 حتى اليوم: وارد 0 — منصرف 4 قطعة (المقاس: S)' &&
        hm.querySelector('.count').textContent === '1 حركة');
  $('#ih-to').value = '2026-12-02'; $('#ih-to').dispatchEvent(new w.Event('change')); await wait(30);
  check('empty period says so', hm.querySelectorAll('tbody tr').length === 0 && hm.textContent.includes('في هذه الفترة'));
  $('#ih-to').value = ''; $('#ih-to').dispatchEvent(new w.Event('change')); await wait(30);
  w.print = () => { state.histPrint = $('#print-root') && $('#print-root').textContent; };
  footBtn('طباعة').click(); await wait(60);
  check('item history prints and stays open', state.histPrint && state.histPrint.includes('حركات الصنف: تيشيرت') && state.histPrint.includes('المقاس: S') &&
        state.histPrint.includes('الفترة: من 02/12/2026 حتى اليوم') && state.histPrint.includes('منصرف 4') && d.body.contains(hm));
  footBtn('إغلاق').click(); await wait(30);

  // ---------- Stage 7: «فحص سلامة الأرصدة» + settings
  check('no «قريبًا» screens left in the menu', !nav('سجل التدقيق') && !nav('الإعدادات') && !d.querySelector('.nav .soon'));
  nav('المخزون').click(); await wait(150);
  const chk = () => [...d.querySelectorAll('.card-head .btn')].find((x) => x.textContent.includes('فحص سلامة الأرصدة'));
  check('integrity button for the admin', !!chk());
  state.integrity = { ok: true, checked: 120, balances: [], txns: [], settings: [], checkedAt: '2026-12-03T10:00:00.000Z' };
  chk().click(); await wait(120);
  let im = lastModal();
  check('integrity: all good', im.textContent.includes('كل الأرصدة سليمة') && im.textContent.includes('120') && !im.querySelector('table'));
  footBtn('إغلاق').click(); await wait(30);
  state.integrity = { ok: false, checked: 120, checkedAt: '2026-12-03T10:00:00.000Z',
    balances: [{ skuId: 'SKU-1', item: 'تيشيرت', size: 'M', unit: 'قطعة', recorded: 13, expected: 10 },
               { skuId: 'SKU-2', item: 'حجاب', size: '', unit: 'درزن', recorded: null, expected: 5 }],
    txns: [{ txnNo: 'OUT-2026-000009', reason: 'NO_HEADER' }],
    settings: [{ key: 'SESSION_IDLE_MINUTES', label: 'انتهاء الجلسة بعد عدم النشاط (دقائق)', written: '', used: 30 }] };
  chk().click(); await wait(120);
  im = lastModal();
  const itx = im.textContent;
  check('integrity: issues listed, nothing repaired', im.querySelectorAll('table').length === 3 && itx.includes('لم يُصلَح شيء تلقائيًا') &&
        itx.includes('13 قطعة') && itx.includes('10 قطعة') && itx.includes('غير موجود') &&
        itx.includes('OUT-2026-000009') && itx.includes('سطور حركة بلا عملية') &&
        itx.includes('انتهاء الجلسة') && itx.includes('(فارغ)') && itx.includes('إعدادات النظام'));
  footBtn('إغلاق').click(); await wait(30);
  w.App.state.user.role = 'USER';
  nav('الأصناف').click(); await wait(100); nav('المخزون').click(); await wait(150);
  check('integrity button hidden from non-admins', !chk());
  w.App.state.user.role = 'ADMIN';

  // ---------- IN form: «+ تفعيل مقاس آخر» (quantities typed are kept)
  nav('التوريد').click(); await wait(150);
  [...d.querySelectorAll('.card-head .btn')].find((x) => x.textContent.includes('توريد جديد')).click(); await wait(150);
  const inForm = lastModal();
  check('admin: no «تواصل مع المسؤول» hint', !inForm.textContent.includes('تواصل مع المسؤول'));
  type($('#in-search'), 'حجاب'); await wait(30); d.querySelector('.picker-list button').click(); await wait(60);
  type($('#in-search'), 'تيش'); await wait(30); d.querySelector('.picker-list button').click(); await wait(60);
  const actLink = (b) => [...b.querySelectorAll('button.link')].find((x) => x.textContent.includes('تفعيل مقاس آخر'));
  check('link on sized items only', !actLink(blocks()[0]) && !!actLink(blocks()[1]));
  type(blocks()[1].querySelectorAll('input')[0], '3'); await wait(20);
  type(blocks()[0].querySelector('input'), '2'); await wait(20);
  actLink(blocks()[1]).click(); await wait(150);
  check('opens the usual sizes window for that item', lastModal() !== inForm && lastModal().textContent.includes('مقاسات «تيشيرت»'));
  footBtn('حفظ').click(); await wait(200);
  check('sizes saved for the right item', state.setSizes && state.setSizes.itemId === 'ITM-0001');
  const tb = blocks()[1];
  check('block rebuilt in place with the new size, typed quantities kept', lastModal() === inForm && tb.querySelectorAll('input').length === 3 &&
        tb.querySelectorAll('input')[0].value === '3' && tb.textContent.includes('L') && blocks()[0].querySelector('input').value === '2' &&
        $('.txn-total').textContent.includes('3 قطعة'));
  footBtn('إلغاء').click(); await wait(150);
  if (lastModal() && lastModal().textContent.includes('تجاهل')) { footBtn('تجاهل').click(); await wait(60); }
  state.setSizes = null;

  // ---------- «+ مقاس وصل لأول مرة»: in.add without items.manage (add only, from the item's group)
  w.App.state.user.role = 'USER';
  w.App.state.perms = { 'in.view': 'YES', 'in.add': 'YES' };
  nav('التوريد').click(); await wait(150);
  [...d.querySelectorAll('.card-head .btn')].find((x) => x.textContent.includes('توريد جديد')).click(); await wait(150);
  const inForm2 = lastModal();
  type($('#in-search'), 'تيش'); await wait(30); d.querySelector('.picker-list button').click(); await wait(60);
  const arrived = () => [...blocks()[0].querySelectorAll('button.link')].find((x) => x.textContent.includes('مقاس وصل لأول مرة'));
  check('in.add user: «+ مقاس وصل لأول مرة» (not the full sizes window)', !!arrived() && !arrived().classList.contains('hidden') &&
        ![...blocks()[0].querySelectorAll('button.link')].some((x) => x.textContent.includes('تفعيل مقاس آخر')));
  type(blocks()[0].querySelectorAll('input')[1], '7'); await wait(20);
  arrived().click(); await wait(60);
  const am = lastModal();
  check('lists only the group sizes not on yet, no switching off, no minimums', am !== inForm2 &&
        [...am.querySelectorAll('.size-pick')].map((x) => x.textContent).join('|') === 'L|XL' && !am.querySelector('input[type=number]'));
  footBtn('إضافة').click(); await wait(30);
  check('nothing ticked: asks for a size, sends nothing', am.textContent.includes('اختر مقاسًا واحدًا على الأقل') && !state.addSizes);
  am.querySelector('.size-pick input').checked = true; am.querySelector('.size-pick input').dispatchEvent(new w.Event('change'));
  footBtn('إضافة').click(); await wait(200);
  check('sends only the ticked size, as a write', state.addSizes && state.addSizes.itemId === 'ITM-0001' && state.addSizes.sizeIds.join() === 'SZ-0003');
  check('box added in place, typed quantity kept, link still there for XL', lastModal() === inForm2 && blocks()[0].querySelectorAll('input').length === 3 &&
        blocks()[0].querySelectorAll('input')[1].value === '7' && !arrived().classList.contains('hidden'));
  footBtn('إلغاء').click(); await wait(150);
  if (lastModal() && lastModal().textContent.includes('تجاهل')) { footBtn('تجاهل').click(); await wait(60); }
  state.addSizes = null;
  w.App.state.user.role = 'ADMIN';
  w.App.state.perms = { admin: 'YES' };

  // ---------- «مسح الفلاتر»
  const clearBtn = () => [...d.querySelectorAll('.toolbar .btn')].find((x) => x.textContent.includes('مسح الفلاتر'));
  const shown = (b) => b && !b.classList.contains('hidden');
  nav('الأصناف').click(); await wait(150);
  check('items: no clear button while no filter is on', clearBtn() && !shown(clearBtn()));
  $('#it-cat').value = 'M'; $('#it-cat').dispatchEvent(new w.Event('change')); await wait(30);
  $('#it-status').value = ''; $('#it-status').dispatchEvent(new w.Event('change')); await wait(30);
  check('items: button appears with the number of filters', shown(clearBtn()) && clearBtn().textContent.includes('(2)'));
  clearBtn().click(); await wait(30);
  check('items: everything back to default, button hidden', $('#it-cat').value === '' && $('#it-status').value === 'ACTIVE' && !shown(clearBtn()));
  type($('#it-search'), 'لا يوجد صنف بهذا الاسم'); await wait(30);
  const emptyClear = [...d.querySelectorAll('.empty .btn')].find((x) => x.textContent.includes('مسح الفلاتر'));
  check('items: «لا توجد أصناف مطابقة» offers the same button', !!emptyClear);
  emptyClear.click(); await wait(30);
  check('items: clearing from the empty state brings the rows back', $('#it-search').value === '' && d.querySelectorAll('.tbl tbody tr').length > 0);

  nav('المخزون').click(); await wait(150);
  $('#st-from').value = '2026-11-01'; $('#st-from').dispatchEvent(new w.Event('change')); await wait(120);
  $('#st-cat').value = 'F'; $('#st-cat').dispatchEvent(new w.Event('change')); await wait(30);
  check('stock: date + category counted', shown(clearBtn()) && clearBtn().textContent.includes('(2)') && state.stockFrom === '2026-11-01');
  clearBtn().click(); await wait(120);
  check('stock: clearing «من تاريخ» reloads from the start', state.stockFrom === '' && $('#st-from').value === '' && $('#st-cat').value === '' && !shown(clearBtn()));

  nav('التوريد').click(); await wait(150);
  type($('#in-q'), 'حجاب'); await wait(450);
  $('#in-cx').checked = true; $('#in-cx').dispatchEvent(new w.Event('change')); await wait(120);
  check('IN list: search + «إظهار الملغاة» counted', shown(clearBtn()) && clearBtn().textContent.includes('(2)'));
  clearBtn().click(); await wait(150);
  const lastCall = state.inPageCalls[state.inPageCalls.length - 1];
  check('IN list: one reload with default filters', lastCall.q === '' && lastCall.showCancelled === false && !lastCall.from && !shown(clearBtn()));

  check('no runtime errors', errors.length === 0);
  const failed = results.filter((r) => !r[1]);
  results.forEach((r) => console.log((r[1] ? 'PASS ' : 'FAIL ') + r[0]));
  if (errors.length) console.log(errors.join('\n'));
  console.log(`==== UI SMOKE: ${results.length - failed.length}/${results.length} passed ====`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.log('CRASH', e.stack); console.log(errors.join('\n')); process.exit(1); });
