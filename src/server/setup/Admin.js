/**
 * Admin account bootstrap and recovery.
 *
 * Two ways to run them, both limited to people who can open the spreadsheet
 * with its Google account (never reachable from the web app):
 *  - the "إدارة النظام" menu inside the Google Sheet (Menu.js) — for the client
 *  - the editor functions setupAdmin / resetAdminPassword — fallback for support
 * The temporary password is shown only to that person; it is never stored
 * in plain text and a change is forced at first login.
 */

var ADMIN_ACTOR_ = { userId: 'EDITOR', name: 'صاحب حساب Google' };

/** Creates THE single admin account. Returns { username, temp }. */
function setupAdmin_() {
  var cred = Users.newTempCredentials();
  Lock.run(function () {
    var all = Db.readAll('Users');
    if (all.some(function (u) { return u.Role === Config.ROLES.ADMIN; })) throw new AppError('ERR-ADM-EXISTS');
    if (all.some(function (u) { return u.Username === Config.ADMIN_USERNAME; })) throw new AppError('ERR-USR-TAKEN');
    var userId = Counters.nextCode('USR');
    Db.append('Users', [{
      UserID: userId, Username: Config.ADMIN_USERNAME, FullName: 'مدير النظام', JobTitle: '',
      Role: Config.ROLES.ADMIN, Status: Config.STATUS.ACTIVE,
      PasswordHash: cred.hash, Salt: cred.salt, HashVersion: Config.CURRENT_HASH_VERSION,
      MustChangePassword: true, TempExpiresAt: Users.tempExpiry(), FailedCount: 0,
      Version: 1, CreatedBy: ADMIN_ACTOR_.userId, CreatedAt: new Date()
    }]);
    Audit.log({ event: 'ADMIN_CREATED', entity: 'User', entityId: userId, actor: ADMIN_ACTOR_ });
  });
  Cache.remove('users:list');
  return { username: Config.ADMIN_USERNAME, temp: cred.temp };
}

/** New temporary password for the admin; unlocks it and ends its sessions. Returns { username, temp }. */
function resetAdminPassword_() {
  var cred = Users.newTempCredentials();
  var adminId = Lock.run(function () {
    var admin = Db.readAll('Users').filter(function (u) { return u.Role === Config.ROLES.ADMIN; })[0];
    if (!admin) throw new AppError('ERR-ADM-NOTFOUND');
    Db.writeCells('Users', admin._row, {
      PasswordHash: cred.hash, Salt: cred.salt, HashVersion: Config.CURRENT_HASH_VERSION,
      MustChangePassword: true, TempExpiresAt: Users.tempExpiry(), FailedCount: 0, LockedUntil: '',
      Status: Config.STATUS.ACTIVE, Version: (admin.Version || 1) + 1, UpdatedBy: ADMIN_ACTOR_.userId, UpdatedAt: new Date()
    });
    Sessions.revokeUser(admin.UserID, 'REVOKED');
    Audit.log({ event: 'ADMIN_PASSWORD_RESET', entity: 'User', entityId: admin.UserID, actor: ADMIN_ACTOR_,
                details: 'تمت إعادة تعيين كلمة مرور مدير النظام من حساب Google المالك للملف' });
    return admin.UserID;
  });
  Users.invalidateCache(adminId);
  return { username: Config.ADMIN_USERNAME, temp: cred.temp };
}

// ------------------------------------------------------------ editor fallbacks (support only)

function setupAdmin() {
  Guard.assertEditor();
  logCredentials_('تم إنشاء حساب مدير النظام', setupAdmin_());
}

function resetAdminPassword() {
  Guard.assertEditor();
  logCredentials_('تمت إعادة تعيين كلمة مرور مدير النظام', resetAdminPassword_());
}

function logCredentials_(title, r) {
  console.log('==================================================');
  console.log(title);
  console.log('اسم المستخدم: ' + r.username);
  console.log('كلمة المرور المؤقتة: ' + r.temp);
  console.log('صالحة لمدة ' + Settings.getNumber('TEMP_PASSWORD_HOURS') + ' ساعة، ويجب تغييرها عند أول دخول.');
  console.log('==================================================');
}
