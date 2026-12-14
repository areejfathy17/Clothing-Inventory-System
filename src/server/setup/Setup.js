/**
 * setupDatabase — run from the Apps Script editor ONLY.
 *
 * Safe to run more than once:
 *  - creates missing tables; existing tables are verified, never modified
 *  - seeds reference data only into EMPTY tables
 *  - never touches sheets that are not part of the schema
 */
function setupDatabase() {
  Guard.assertEditor();
  var actor = { userId: 'EDITOR', name: 'محرر السكربت' };
  var report = { created: [], verified: [], seeded: [], props: [] };

  Lock.run(function () {
    Config.TABLE_ORDER.forEach(function (t) {
      if (Db.exists(t)) {
        Db.verify(t);
        report.verified.push(t);
      } else {
        Db.createTable(t);
        report.created.push(t);
      }
    });

    var now = new Date();
    var base = { Status: Config.STATUS.ACTIVE, Version: 1, CreatedBy: actor.userId, CreatedAt: now };

    if (Db.count('Settings') === 0) {
      Db.append('Settings', Config.SETTINGS_DEFAULTS.map(function (d) {
        return { Key: d[0], Value: d[1], Description: d[2], UpdatedBy: actor.userId, UpdatedAt: now };
      }));
      Settings.invalidate();
      report.seeded.push('Settings');
    }

    if (Db.count('Units') === 0) {
      Db.append('Units', Config.SEEDS.Units.map(function (name, i) {
        return merge_(base, { UnitID: Counters.nextCode('UNT'), Name: name, SortOrder: i + 1 });
      }));
      report.seeded.push('Units');
    }

    if (Db.count('Seasons') === 0) {
      Db.append('Seasons', Config.SEEDS.Seasons.map(function (name, i) {
        return merge_(base, { SeasonID: Counters.nextCode('SSN'), Name: name, SortOrder: i + 1 });
      }));
      report.seeded.push('Seasons');
    }

    if (Db.count('SizeGroups') === 0 && Db.count('Sizes') === 0) {
      var groups = [], sizes = [];
      Config.SEEDS.SizeGroups.forEach(function (g, gi) {
        var gid = Counters.nextCode('SG');
        groups.push(merge_(base, { GroupID: gid, Name: g.name, Aliases: '', SortOrder: gi + 1, IsSystem: g.system }));
        g.sizes.forEach(function (s, si) {
          sizes.push(merge_(base, {
            SizeID: Counters.nextCode('SZ'), GroupID: gid, Label: s[0], Aliases: s.slice(1).join('، '), SortOrder: si + 1
          }));
        });
      });
      Db.append('SizeGroups', groups);
      Db.append('Sizes', sizes);
      report.seeded.push('SizeGroups', 'Sizes');
    }

    Props.set('SCHEMA_VERSION', Config.SCHEMA_VERSION);
    if (Props.ensurePepper()) report.props.push('PEPPER created');
    Props.keys().forEach(function (k) {
      if (k.indexOf('S0_') === 0) { Props.del(k); report.props.push(k + ' removed'); }
    });

    Audit.log({ event: 'SETUP_DATABASE', entity: 'System', entityId: 'schema-v' + Config.SCHEMA_VERSION,
                after: report, actor: actor });
  }, { recover: false });

  console.log(JSON.stringify(report, null, 2));
  return report;
}

function merge_(a, b) {
  var o = {}, k;
  for (k in a) o[k] = a[k];
  for (k in b) o[k] = b[k];
  return o;
}
