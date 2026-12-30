// SK Hub Data — 掃除クエリ（TTL 相当）の 9 本。中身は housekeeping.sql と同じ（worker.test.mjs が一致を確かめる）。
// ・admin/shared/housekeeping.js の TASKS 9 本に対応（名前も同じ id にしている）
// ・1 本あたり最大 400 行（Firestore 版の limit(400) と同じ）。残りは次の Cron 実行で消える
// ・時刻は D1 の時計（strftime('%s','now') × 1000。ミリ秒 epoch）
// ・消えた行の数だけをログに残す（値・メール・UA は出さない）

export const HOUSEKEEPING_TASKS = [
  {
    name: "contacts",
    sql: "DELETE FROM contacts WHERE rowid IN (SELECT rowid FROM contacts WHERE expire_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 LIMIT 400)"
  },
  {
    name: "accessLogs",
    sql: "DELETE FROM hub_access_logs WHERE rowid IN (SELECT rowid FROM hub_access_logs WHERE created_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 31536000000 LIMIT 400)"
  },
  {
    name: "adminLogs",
    sql: "DELETE FROM admin_logs WHERE rowid IN (SELECT rowid FROM admin_logs WHERE expire_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 LIMIT 400)"
  },
  {
    name: "pairingCodes",
    sql: "DELETE FROM pairing_codes WHERE rowid IN (SELECT rowid FROM pairing_codes WHERE expires_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 3600000 LIMIT 400)"
  },
  {
    name: "teamInvites",
    sql: "DELETE FROM team_invites WHERE rowid IN (SELECT rowid FROM team_invites WHERE expires_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 3600000 LIMIT 400)"
  },
  {
    name: "requestsDecided",
    sql: "DELETE FROM requests WHERE rowid IN (SELECT rowid FROM requests WHERE decided_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 604800000 LIMIT 400)"
  },
  {
    name: "requestsOld",
    sql: "DELETE FROM requests WHERE rowid IN (SELECT rowid FROM requests WHERE created_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 2592000000 LIMIT 400)"
  },
  {
    name: "devicesIdle",
    sql: "DELETE FROM devices WHERE rowid IN (SELECT rowid FROM devices WHERE reported_last_seen_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 31536000000 LIMIT 400)"
  },
  {
    name: "timetableInvites",
    sql: "DELETE FROM timetable_invites WHERE rowid IN (SELECT rowid FROM timetable_invites WHERE expires_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 LIMIT 400)"
  }
];

// 9 本を順に流す。1 本こけても残りは流し、どのタスクがこけたか（名前だけ）を errors に入れて返す
//   戻り値: { ok, tasks: { <name>: 消えた行数 | null }, total, errors: [<name>] }
export async function runHousekeeping(db) {
  const out = { ok: true, tasks: {}, total: 0, errors: [] };
  if (!db || typeof db.prepare !== "function") {
    out.ok = false;
    out.errors.push("db-not-configured");
    return out;
  }
  for (const task of HOUSEKEEPING_TASKS) {
    try {
      const res = await db.prepare(task.sql).run();
      const changes = Number(res && res.meta && res.meta.changes) || 0;
      out.tasks[task.name] = changes;
      out.total += changes;
    } catch {
      out.ok = false;
      out.tasks[task.name] = null;
      out.errors.push(task.name);
    }
  }
  return out;
}
