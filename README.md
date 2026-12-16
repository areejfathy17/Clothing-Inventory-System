# Clothing Inventory Management System · نظام إدارة مخزون الكسوة

A secure, multi-user Arabic web app for managing a clothing warehouse. It is built on **Google Apps Script**, and its database is the client's own **Google Sheets** file.

The system was delivered to a care facility in Saudi Arabia (client name withheld). All data shown here is demo data.

![Stock and balances](docs/screenshots/14-stock.png)

**[العربية ↓](#بالعربية)**

---

## The problem

The facility buys summer and winter clothing for male and female residents twice a year, then hands items out daily. The team tracked this by hand. The client asked for five things:

- Know the current stock of every item and size.
- See what is left after each issue.
- Print items and remaining quantities.
- Give each team member their own password login.
- Have one admin who controls users and permissions.

A shared Excel file could not give several staff members a secure password login. So the solution became a web app that runs from a link, with the data kept in a spreadsheet the client owns and can export.

## What the system does

| Area | Features |
|---|---|
| **Login & security** | Username/password login (no Google account needed), with PBKDF2-SHA256 password hashing, a pepper, and per-user salt. Accounts lock after repeated failed attempts. Temporary passwords must be changed at first login. Sessions expire when idle and after a maximum duration. |
| **Users & permissions** | One main admin. Users can be created, edited, disabled and deleted. A permission matrix (view / add-edit / cancel / print per section) comes with ready-made role templates such as data entry and storekeeper. |
| **Items catalog** | Items have a category (male/female), season, unit, size group and aliases. Duplicates are blocked by Arabic text normalization, similar-name warnings and a server-side check. Key fields lock after the first movement. Delete is "smart": an item with history is archived instead. |
| **Sizes** | Dynamic size groups (letter sizes, shoe sizes, age ranges, no-size). Stock is tracked per item × size (SKU). Each size can have its own minimum level. |
| **Receiving (IN)** | Multi-line receipts with dates. A size can arrive for the first time during a receipt. Large quantities trigger a warning. |
| **Issuing (OUT)** | Before saving, the available balance is checked for every line. The form shows "available" and "remaining" live, and issuing more than the stock is blocked. |
| **Stock & reports** | Live balances with status (available / low / out of stock). The "issued & remaining" report runs for any start date, with opening balance + received − issued = remaining. Each item has its own movement history. Reports can be searched and printed. |
| **Data integrity** | A one-click integrity check compares every stored balance with the sum of its movements. All writes use a lock and an operation journal with recovery and idempotency keys. Every change is recorded in an append-only audit log with before/after values. |
| **Handover** | An admin menu inside the spreadsheet handles setup, the admin account and password reset. A one-time "prepare for handover" step clears test data, protects the sheets and switches to production mode. |

## Architecture

```
Browser (Arabic RTL single-page UI, HtmlService)
   │  google.script.run.api({ action, token, payload, idem })
   ▼
Api.js ── session check ── permission check ── idempotency ── handler
   │
   ├─ auth/      login, sessions, PBKDF2 passwords, permissions
   ├─ users/     user admin
   ├─ catalog/   items, sizes, units, seasons (+ pure logic module)
   ├─ txn/       receiving, issuing, balances, reports, integrity (+ pure logic)
   └─ core/      Db (sheet access), Lock + Journal, Cache, Config, Messages
   ▼
Google Sheets (16 tables: reference, catalog, balances, transactions, users, audit, journal)
```

- **Business logic is kept separate** in pure modules (`CatalogLogic`, `TxnLogic`), so it can be unit-tested in Node outside Google's servers.
- **Speed:** every Sheets call costs 150–450 ms, so reads are cached (catalog, users, sessions, settings) and every write invalidates only the cache entries it affects.

## Testing

| Suite | Count | Where it runs |
|---|---|---|
| Node unit tests (`npm test`) | 90 | Local: auth, PBKDF2 vectors, catalog rules, transactions, DB retry |
| UI smoke tests (`npm run test:ui`) | 154 | Local, jsdom: screens, forms, validation, filters |
| In-platform self-tests | 93 transactions · 71 catalog · 8 handover | Inside Apps Script, on a test sheet |

## Screenshots

| | |
|---|---|
| ![Login](docs/screenshots/01-login.png) Login | ![Home](docs/screenshots/03-home.png) Home |
| ![Items](docs/screenshots/04-items.png) Items with stock status | ![Item sizes](docs/screenshots/07-item-sizes.png) Sizes & minimum levels |
| ![Receiving](docs/screenshots/10-in-form.png) New receipt | ![Issuing](docs/screenshots/12-out-form.png) Issue with live balance check |
| ![Period report](docs/screenshots/15-stock-period.png) Issued & remaining for a period | ![Integrity](docs/screenshots/16-integrity.png) Balance integrity check |
| ![Item history](docs/screenshots/17-item-history.png) Item movement history | ![Permissions](docs/screenshots/20-permissions.png) Permission templates |

More screens are in [`docs/screenshots`](docs/screenshots). The staff user guide (Arabic) is in [`docs/user-guide.md`](docs/user-guide.md).

## Tech stack

Google Apps Script (V8), HtmlService, Google Sheets, CacheService / LockService / PropertiesService, vanilla JavaScript and CSS (RTL), Node.js test runner, jsdom, clasp.

## My role

Areej Fathy: I gathered the requirements with the client, scoped the work, and made the system design and business-rule decisions. I tested and accepted every stage, then deployed the system, wrote the handover and user guides, and delivered it.

## Client review

Rated **5/5** by the client on Khamsat ([view the review](https://khamsat.com/user/areej_fathy/reviews/1156991)):

> عمل رائع جدا في وقت وجيز وتفاصيل رائعة
> *(Great work in a short time, with great attention to detail.)*

<img src="docs/client-review-khamsat.png" alt="Client review on Khamsat, 5 stars" width="520">

## Run it yourself

1. Create a Google Sheet, then open **Extensions → Apps Script**.
2. `npm i -g @google/clasp`, then copy `.clasp.json.example` to `.clasp.json` and put your script ID in it.
3. `clasp push`, then run `setupDatabase` from the editor or the spreadsheet menu, and create the admin account.
4. Deploy as a **Web app**.

Local tests: `npm ci && npm test && npm run test:ui`.

---

## بالعربية

**نظام ويب عربي** لإدارة مخزون الكسوة، يعمل من رابط على المتصفح، وقاعدة بياناته ملف **Google Sheets** يملكه العميل. سُلِّم لمنشأة رعاية في المملكة العربية السعودية، والبيانات الظاهرة في الصور تجريبية.

**المشكلة:** تؤمّن المنشأة كسوة صيفية وشتوية للذكور والإناث مرتين في السنة، وتصرف منها يوميًا. وكانت تحتاج إلى معرفة المخزون والمتبقي بعد كل صرف، وطباعة التقارير، ودخول بكلمة مرور لأكثر من موظف، ومدير يتحكم في المستخدمين والصلاحيات.

**أهم المميزات:**
- دخول آمن بكلمات مرور مشفّرة (PBKDF2)، وقفل الحساب بعد المحاولات الخاطئة، وانتهاء الجلسات تلقائيًا.
- مستخدمون بصلاحيات تفصيلية، مع قوالب جاهزة (مدخل بيانات، أمين مخزن، مشاهد).
- أصناف بمقاسات ديناميكية، ورصيد لكل صنف × مقاس، ومنع التكرار مع توحيد الكتابة العربية.
- توريد وصرف، مع التحقق من الرصيد المتاح قبل اعتماد الصرف.
- تقرير «المصروف والمتبقي» لأي فترة، وسجل حركات لكل صنف، وطباعة.
- فحص سلامة الأرصدة، وسجل تدقيق لكل عملية، وحماية العمليات من التكرار والانقطاع.
- أكثر من 240 اختبارًا آليًا، إضافة إلى اختبارات تعمل داخل Apps Script.

**دوري:** جمع المتطلبات مع العميل وتحديد نطاق العمل، واتخاذ قرارات التصميم وقواعد العمل، واختبار كل مرحلة واعتمادها، ثم النشر وكتابة دليلَي التسليم والمستخدم والتسليم النهائي.

**تقييم العميل على خمسات (5 من 5):** «عمل رائع جدا في وقت وجيز وتفاصيل رائعة». [عرض التقييم](https://khamsat.com/user/areej_fathy/reviews/1156991)
