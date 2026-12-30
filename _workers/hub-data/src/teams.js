// SK Hub Data（data.sk-hub.jp）— Phase 4-D: 管理グループ（teams・team_members・team_invites・team_backups）、
// 端末（devices）、利用リクエスト（requests）、ペアリングコード（pairing_codes）の API
//
// 元の Firestore ルール: 「管理グループ（共同管理者）」「共同管理者の招待コード」「ペアリングコード」「端末」「リクエスト」
// （firestore-rules-prod-2026-12-26.txt §C）。
// ・ここで実装するのは、管理コンソール（Google などの管理者ログイン）からの操作。
//   端末側（Y-FILTER. の拡張機能）の匿名/デバイストークンでの「登録・報告・リクエスト作成」は Phase 6（DESIGN §6）。
// ・isTeamAdmin(teamId): isAdmin() && (uid == teamId || uid ∈ team_members)。持ち主はグループの行が無くても管理者。
// ・teams.members / memberInfo は team_members に正規化されている（1 人 1 行）。応答では members 配列と memberInfo に組み立てる。
// ・書き込みは RATE_LIMIT を uid ごとに 1 回（team-write:<uid>、招待コードでの参加は team-join:<uid>）。

import { json, readJson, rateLimitKey, isBoundedString, byteLength, isValidEmail } from "./http.js";
import { isDeveloper, isAdminProvider } from "./auth.js";
import {
  dbMissing, onlyKeys, changesOf, parseJsonObject, isDocId, isMs, isUuid,
  isTeamAdmin, isCode8, newCode8, normEmail, isValidEmailString, P4D_MAX
} from "./phase4d-core.js";

const WRITE_PREFIX = "team-write";
const JOIN_PREFIX = "team-join";

function limited(env, origin, prefix, principal) {
  return rateLimitKey(env, `${prefix}:${principal.uid}`, origin);
}

function adminLogin(principal) {
  return isAdminProvider(principal && principal.loginProvider);
}

// ---------- view ----------

export function deviceView(r) {
  return {
    id: r.device_id, ownerUid: r.owner_uid, pairingCode: r.pairing_code, name: r.name,
    pairedAt: r.paired_at, mode: r.mode,
    settings: parseJsonObject(r.settings_json) || {}, settingsRev: r.settings_rev,
    settingsUpdatedAt: r.settings_updated_at == null ? null : r.settings_updated_at,
    settingsUpdatedBy: r.settings_updated_by == null ? null : r.settings_updated_by,
    reported: parseJsonObject(r.reported_json) || {},
    reportedLastSeenAt: r.reported_last_seen_at == null ? null : r.reported_last_seen_at
  };
}
export function requestView(r) {
  return {
    id: r.request_id, ownerUid: r.owner_uid, deviceId: r.device_id, deviceName: r.device_name,
    url: r.url, domain: r.domain, category: r.category, message: r.message, status: r.status,
    kind: r.kind == null ? null : r.kind, minutes: r.minutes == null ? null : r.minutes,
    date: r.date == null ? null : r.date, createdAt: r.created_at,
    decidedAt: r.decided_at == null ? null : r.decided_at, decidedBy: r.decided_by == null ? null : r.decided_by
  };
}
export function pairingCodeView(r) {
  return { code: r.code, ownerUid: r.owner_uid, createdBy: r.created_by == null ? null : r.created_by, mode: r.mode, createdAt: r.created_at, expiresAt: r.expires_at };
}
export function teamInviteView(r) {
  return { code: r.code, teamId: r.team_id, createdAt: r.created_at, expiresAt: r.expires_at };
}
export function teamBackupView(r) {
  return {
    deviceId: r.device_id, deviceName: r.device_name, settings: parseJsonObject(r.settings_json) || {},
    extensionVersion: r.extension_version == null ? null : r.extension_version, savedAt: r.saved_at
  };
}

const TEAM_COLS = "team_id, owner_uid, created_at, last_invite";
const MEMBER_COLS = "team_id, uid, email, name, joined_at";
const DEVICE_COLS = "device_id, owner_uid, pairing_code, name, paired_at, mode, settings_json, settings_rev, settings_updated_at, settings_updated_by, reported_json, reported_last_seen_at";
const REQUEST_COLS = "request_id, owner_uid, device_id, device_name, url, domain, category, message, status, kind, minutes, date, created_at, decided_at, decided_by";
const PAIR_COLS = "code, owner_uid, created_by, mode, created_at, expires_at";
const TINVITE_COLS = "code, team_id, created_at, expires_at";
const BACKUP_COLS = "team_id, device_id, device_name, settings_json, extension_version, saved_at";

async function memberRow(db, teamId, uid) {
  return db.prepare(`SELECT ${MEMBER_COLS} FROM team_members WHERE team_id = ? AND uid = ?`).bind(teamId, uid).first();
}

async function teamView(db, teamId) {
  const t = await db.prepare(`SELECT ${TEAM_COLS} FROM teams WHERE team_id = ?`).bind(teamId).first();
  if (!t) return null;
  const rows = (await db.prepare(`SELECT ${MEMBER_COLS} FROM team_members WHERE team_id = ? ORDER BY joined_at ASC, uid ASC`).bind(teamId).all()).results || [];
  const members = rows.map((r) => r.uid);
  const memberInfo = {};
  for (const r of rows) memberInfo[r.uid] = { email: r.email || "", name: r.name || "", joinedAt: r.joined_at == null ? null : r.joined_at };
  return { id: t.team_id, ownerUid: t.owner_uid, createdAt: t.created_at, lastInvite: t.last_invite == null ? null : t.last_invite, members, memberInfo };
}

// ---------- チーム ----------

// GET /teams → 自分が入っている管理グループ（uid == team_id または team_members にあるもの）
export async function handleListTeams({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!adminLogin(principal)) return json(403, { error: "forbidden" }, { origin });
  const ids = (await env.DB.prepare(
    "SELECT team_id FROM teams WHERE team_id = ? OR team_id IN (SELECT team_id FROM team_members WHERE uid = ?) ORDER BY created_at ASC"
  ).bind(principal.uid, principal.uid).all()).results || [];
  const teams = [];
  for (const r of ids) {
    const v = await teamView(env.DB, r.team_id);
    if (v) teams.push(v);
  }
  return json(200, { teams }, { origin });
}

// GET /teams/:teamId → { team }
export async function handleGetTeam({ env, origin, principal, teamId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(teamId, 128)) return json(400, { error: "invalid-team-id" }, { origin });
  const dev = await isDeveloper(env.DB, principal);
  if (!dev) {
    if (!adminLogin(principal)) return json(403, { error: "forbidden" }, { origin });
    if (!(await isTeamAdmin(env.DB, principal, teamId))) return json(403, { error: "forbidden" }, { origin });
  }
  const team = await teamView(env.DB, teamId);
  if (!team) return json(404, { error: "not-found" }, { origin });
  return json(200, { team }, { origin });
}

// PUT /teams/:teamId → 自分のグループを作る（teamId == 自分の uid だけ）。{ name?, email? }
export async function handleCreateMyTeam({ request, env, origin, principal, teamId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(teamId, 128)) return json(400, { error: "invalid-team-id" }, { origin });
  if (!adminLogin(principal)) return json(403, { error: "forbidden" }, { origin });
  if (teamId !== principal.uid) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(env, origin, WRITE_PREFIX, principal);
  if (blocked) return blocked;

  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["name", "email"])) return json(400, { error: "invalid-field" }, { origin });
  const name = b.name === undefined ? "" : b.name;
  if (!isBoundedString(name, 0, P4D_MAX.name40)) return json(400, { error: "invalid-name" }, { origin });
  let email = principal.email ? normEmail(principal.email) : "";
  if ("email" in b) {
    email = normEmail(b.email);
    if (email.length > P4D_MAX.email254) return json(400, { error: "invalid-email" }, { origin });
  }

  const existing = await env.DB.prepare("SELECT team_id FROM teams WHERE team_id = ?").bind(teamId).first();
  if (existing) return json(409, { error: "already-exists" }, { origin });
  const now = Date.now();
  const stmts = [
    env.DB.prepare("INSERT INTO teams (team_id, owner_uid, created_at, last_invite) VALUES (?, ?, ?, NULL)").bind(teamId, teamId, now),
    env.DB.prepare("INSERT INTO team_members (team_id, uid, email, name, joined_at) VALUES (?, ?, ?, ?, ?)").bind(teamId, teamId, email, name, now)
  ];
  try {
    await env.DB.batch(stmts);
  } catch (e) {
    if (/UNIQUE|PRIMARY KEY/i.test(String((e && e.message) || e))) return json(409, { error: "already-exists" }, { origin });
    throw e;
  }
  const team = await teamView(env.DB, teamId);
  return json(201, { team }, { origin });
}

// PATCH /teams/:teamId/members/:uid → 表示名・メールを直す（本人か、そのグループの持ち主だけ）。{ name?, email? }
export async function handlePatchTeamMember({ request, env, origin, principal, teamId, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(teamId, 128) || !isDocId(uid, 128)) return json(400, { error: "invalid-id" }, { origin });
  if (!adminLogin(principal)) return json(403, { error: "forbidden" }, { origin });
  if (principal.uid !== uid && principal.uid !== teamId) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(env, origin, WRITE_PREFIX, principal);
  if (blocked) return blocked;

  const row = await memberRow(env.DB, teamId, uid);
  if (!row) return json(404, { error: "not-found" }, { origin });

  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["name", "email"])) return json(400, { error: "invalid-field" }, { origin });
  if (!Object.keys(b).length) return json(400, { error: "no-fields" }, { origin });
  const name = b.name === undefined ? row.name : b.name;
  if (!isBoundedString(name, 0, P4D_MAX.name40)) return json(400, { error: "invalid-name" }, { origin });
  const email = b.email === undefined ? row.email : normEmail(b.email);
  if (!(typeof email === "string" && email.length <= P4D_MAX.email254)) return json(400, { error: "invalid-email" }, { origin });

  const now = Date.now();
  await env.DB.prepare("UPDATE team_members SET name = ?, email = ?, joined_at = ? WHERE team_id = ? AND uid = ?")
    .bind(name, email, now, teamId, uid).run();
  const updated = await memberRow(env.DB, teamId, uid);
  return json(200, { member: { uid: updated.uid, email: updated.email, name: updated.name, joinedAt: updated.joined_at } }, { origin });
}

// DELETE /teams/:teamId/members/:uid → 持ち主がメンバーを外す
export async function handleDeleteTeamMember({ env, origin, principal, teamId, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(teamId, 128) || !isDocId(uid, 128)) return json(400, { error: "invalid-id" }, { origin });
  if (!adminLogin(principal) || principal.uid !== teamId) return json(403, { error: "forbidden" }, { origin });
  if (uid === teamId) return json(400, { error: "cannot-remove-owner" }, { origin });
  const blocked = await limited(env, origin, WRITE_PREFIX, principal);
  if (blocked) return blocked;
  const res = await env.DB.prepare("DELETE FROM team_members WHERE team_id = ? AND uid = ?").bind(teamId, uid).run();
  if (changesOf(res) === 0) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}

// POST /teams/:teamId/leave → 共同管理者が自分で抜ける
export async function handleLeaveTeam({ env, origin, principal, teamId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(teamId, 128)) return json(400, { error: "invalid-team-id" }, { origin });
  if (!adminLogin(principal)) return json(403, { error: "forbidden" }, { origin });
  if (principal.uid === teamId) return json(400, { error: "owner-cannot-leave" }, { origin });
  const blocked = await limited(env, origin, WRITE_PREFIX, principal);
  if (blocked) return blocked;
  const res = await env.DB.prepare("DELETE FROM team_members WHERE team_id = ? AND uid = ?").bind(teamId, principal.uid).run();
  if (changesOf(res) === 0) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}

// DELETE /teams/:teamId → 持ち主がグループを消す（配下の端末・リクエスト・コード・招待・バックアップも 1 batch で消す）
export async function handleDeleteTeam({ env, origin, principal, teamId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(teamId, 128)) return json(400, { error: "invalid-team-id" }, { origin });
  if (!adminLogin(principal) || principal.uid !== teamId) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(env, origin, WRITE_PREFIX, principal);
  if (blocked) return blocked;
  const t = await env.DB.prepare("SELECT team_id FROM teams WHERE team_id = ?").bind(teamId).first();
  if (!t) return json(404, { error: "not-found" }, { origin });
  await env.DB.batch([
    env.DB.prepare("DELETE FROM devices WHERE owner_uid = ?").bind(teamId),
    env.DB.prepare("DELETE FROM requests WHERE owner_uid = ?").bind(teamId),
    env.DB.prepare("DELETE FROM pairing_codes WHERE owner_uid = ?").bind(teamId),
    env.DB.prepare("DELETE FROM team_invites WHERE team_id = ?").bind(teamId),
    env.DB.prepare("DELETE FROM team_backups WHERE team_id = ?").bind(teamId),
    env.DB.prepare("DELETE FROM team_members WHERE team_id = ?").bind(teamId),
    env.DB.prepare("DELETE FROM teams WHERE team_id = ?").bind(teamId)
  ]);
  return json(200, { ok: true }, { origin });
}

// ---------- 共同管理者の招待コード（team_invites） ----------

// POST /team-invites → { hours? }（1〜25、既定 24）→ 201 { invite }（持ち主だけ。code はサーバで作る）
export async function handleCreateTeamInvite({ request, env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!adminLogin(principal)) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(env, origin, WRITE_PREFIX, principal);
  if (blocked) return blocked;

  const parsed = await readJson(request, 1 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["hours"])) return json(400, { error: "invalid-field" }, { origin });
  let hours = 24;
  if ("hours" in b) {
    if (!(Number.isInteger(b.hours) && b.hours >= 1 && b.hours <= 25)) return json(400, { error: "invalid-hours" }, { origin });
    hours = b.hours;
  }
  const team = await env.DB.prepare("SELECT team_id FROM teams WHERE team_id = ?").bind(principal.uid).first();
  if (!team) return json(409, { error: "no-team" }, { origin });

  const now = Date.now();
  const expiresAt = now + hours * 3600000;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode8();
    try {
      await env.DB.prepare("INSERT INTO team_invites (code, team_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
        .bind(code, principal.uid, now, expiresAt).run();
      return json(201, { invite: teamInviteView({ code, team_id: principal.uid, created_at: now, expires_at: expiresAt }) }, { origin });
    } catch (e) {
      if (!/UNIQUE|PRIMARY KEY/i.test(String((e && e.message) || e))) throw e;
    }
  }
  return json(409, { error: "conflict" }, { origin });
}

// GET /team-invites?teamId= → { invites }（自分の分。開発者は teamId を指定できる）
export async function handleListTeamInvites({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!adminLogin(principal)) return json(403, { error: "forbidden" }, { origin });
  const dev = await isDeveloper(env.DB, principal);
  let teamId = principal.uid;
  const q = url.searchParams.get("teamId");
  if (q) {
    if (!dev && q !== principal.uid) return json(403, { error: "forbidden" }, { origin });
    if (!isDocId(q, 128)) return json(400, { error: "invalid-team-id" }, { origin });
    teamId = q;
  } else if (dev && !q) {
    // 開発者が teamId なしなら、自分が入っているグループだけ
    teamId = principal.uid;
  }
  const rows = (await env.DB.prepare(
    `SELECT ${TINVITE_COLS} FROM team_invites WHERE team_id = ? ORDER BY created_at DESC LIMIT 200`
  ).bind(teamId).all()).results || [];
  return json(200, { invites: rows.map(teamInviteView) }, { origin });
}

// GET /team-invites/:code → { invite | null }（管理者ログインなら誰でも。コードを知っていることが鍵）
export async function handleGetTeamInvite({ env, origin, principal, code }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!adminLogin(principal)) return json(403, { error: "forbidden" }, { origin });
  if (!isCode8(code)) return json(400, { error: "invalid-code" }, { origin });
  const row = await env.DB.prepare(`SELECT ${TINVITE_COLS} FROM team_invites WHERE code = ?`).bind(code).first();
  return json(200, { invite: row ? teamInviteView(row) : null }, { origin });
}

// POST /team-invites/:code/join → { name?, email? }。招待コードで管理グループに参加し、コードを使い終わったら消す
export async function handleJoinTeam({ request, env, origin, principal, code }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!adminLogin(principal)) return json(403, { error: "forbidden" }, { origin });
  if (!isCode8(code)) return json(400, { error: "invalid-code" }, { origin });
  const blocked = await limited(env, origin, JOIN_PREFIX, principal);
  if (blocked) return blocked;

  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["name", "email"])) return json(400, { error: "invalid-field" }, { origin });
  const name = b.name === undefined ? "" : b.name;
  if (!isBoundedString(name, 0, P4D_MAX.name40)) return json(400, { error: "invalid-name" }, { origin });
  let email = principal.email ? normEmail(principal.email) : "";
  if ("email" in b) {
    email = normEmail(b.email);
    if (email.length > P4D_MAX.email254) return json(400, { error: "invalid-email" }, { origin });
  }

  const inv = await env.DB.prepare(`SELECT ${TINVITE_COLS} FROM team_invites WHERE code = ?`).bind(code).first();
  if (!inv) return json(404, { error: "not-found" }, { origin });
  const now = Date.now();
  if (Number(inv.expires_at) <= now) return json(409, { error: "invite-expired" }, { origin });
  if (inv.team_id === principal.uid) return json(409, { error: "own-team" }, { origin });
  const team = await env.DB.prepare("SELECT team_id FROM teams WHERE team_id = ?").bind(inv.team_id).first();
  if (!team) return json(404, { error: "not-found" }, { origin });
  const already = await memberRow(env.DB, inv.team_id, principal.uid);
  if (already) return json(409, { error: "already-member" }, { origin });

  // 招待コードは 1 回だけ使える。先に「まだ期限内のこのコード」を条件つきで消して取り合いに勝った人だけが参加する（CAS）
  const claimed = await env.DB.prepare("DELETE FROM team_invites WHERE code = ? AND team_id = ? AND expires_at > ?")
    .bind(code, inv.team_id, now).run();
  if (changesOf(claimed) === 0) return json(409, { error: "invite-used" }, { origin });
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO team_members (team_id, uid, email, name, joined_at) VALUES (?, ?, ?, ?, ?)")
        .bind(inv.team_id, principal.uid, email, name, now),
      env.DB.prepare("UPDATE teams SET last_invite = ? WHERE team_id = ?").bind(code, inv.team_id)
    ]);
  } catch (e) {
    if (/UNIQUE|PRIMARY KEY/i.test(String((e && e.message) || e))) return json(409, { error: "already-member" }, { origin });
    throw e;
  }
  return json(201, { ok: true, teamId: inv.team_id }, { origin });
}

// DELETE /team-invites/:code → 持ち主・メンバー・（期限切れなら）開発者
export async function handleDeleteTeamInvite({ env, origin, principal, code }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isCode8(code)) return json(400, { error: "invalid-code" }, { origin });
  const inv = await env.DB.prepare(`SELECT ${TINVITE_COLS} FROM team_invites WHERE code = ?`).bind(code).first();
  if (!inv) return json(404, { error: "not-found" }, { origin });
  const now = Date.now();
  const dev = await isDeveloper(env.DB, principal);
  const allowed = (dev && Number(inv.expires_at) < now)
    || (adminLogin(principal) && (principal.uid === inv.team_id || !!(await memberRow(env.DB, inv.team_id, principal.uid))));
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  await env.DB.prepare("DELETE FROM team_invites WHERE code = ?").bind(code).run();
  return json(200, { ok: true }, { origin });
}

// ---------- 端末の設定バックアップ（team_backups。持ち主だけ読み・消し） ----------

export async function handleListTeamBackups({ env, origin, principal, teamId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(teamId, 128)) return json(400, { error: "invalid-team-id" }, { origin });
  if (!adminLogin(principal) || principal.uid !== teamId) return json(403, { error: "forbidden" }, { origin });
  const rows = (await env.DB.prepare(
    `SELECT ${BACKUP_COLS} FROM team_backups WHERE team_id = ? ORDER BY saved_at DESC`
  ).bind(teamId).all()).results || [];
  return json(200, { backups: rows.map(teamBackupView) }, { origin });
}

export async function handleGetTeamBackup({ env, origin, principal, teamId, deviceId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(teamId, 128) || !isDocId(deviceId, 128)) return json(400, { error: "invalid-id" }, { origin });
  if (!adminLogin(principal) || principal.uid !== teamId) return json(403, { error: "forbidden" }, { origin });
  const row = await env.DB.prepare(
    `SELECT ${BACKUP_COLS} FROM team_backups WHERE team_id = ? AND device_id = ?`
  ).bind(teamId, deviceId).first();
  return json(200, { backup: row ? teamBackupView(row) : null }, { origin });
}

export async function handleDeleteTeamBackup({ env, origin, principal, teamId, deviceId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(teamId, 128) || !isDocId(deviceId, 128)) return json(400, { error: "invalid-id" }, { origin });
  if (!adminLogin(principal) || principal.uid !== teamId) return json(403, { error: "forbidden" }, { origin });
  const res = await env.DB.prepare("DELETE FROM team_backups WHERE team_id = ? AND device_id = ?").bind(teamId, deviceId).run();
  return json(200, { ok: true, deleted: changesOf(res) > 0 }, { origin });
}

// ---------- ペアリングコード（pairing_codes） ----------

// GET /pairing-codes?teamId= → { pairingCodes }
export async function handleListPairingCodes({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!adminLogin(principal)) return json(403, { error: "forbidden" }, { origin });
  const q = url.searchParams.get("teamId");
  const teamId = q || principal.uid;
  if (!isDocId(teamId, 128)) return json(400, { error: "invalid-team-id" }, { origin });
  const dev = await isDeveloper(env.DB, principal);
  if (!dev && !(await isTeamAdmin(env.DB, principal, teamId))) return json(403, { error: "forbidden" }, { origin });
  const rows = (await env.DB.prepare(
    `SELECT ${PAIR_COLS} FROM pairing_codes WHERE owner_uid = ? ORDER BY created_at DESC LIMIT 200`
  ).bind(teamId).all()).results || [];
  return json(200, { pairingCodes: rows.map(pairingCodeView) }, { origin });
}

// POST /pairing-codes → { teamId?, mode?, ttlMinutes? } → 201 { pairingCode }（mode=personal は持ち主だけ）
export async function handleCreatePairingCode({ request, env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!adminLogin(principal)) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(env, origin, WRITE_PREFIX, principal);
  if (blocked) return blocked;

  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["teamId", "mode", "ttlMinutes"])) return json(400, { error: "invalid-field" }, { origin });
  const teamId = b.teamId === undefined ? principal.uid : b.teamId;
  if (!isDocId(teamId, 128)) return json(400, { error: "invalid-team-id" }, { origin });
  if (!(await isTeamAdmin(env.DB, principal, teamId))) return json(403, { error: "forbidden" }, { origin });
  const mode = b.mode === undefined ? "managed" : b.mode;
  if (mode !== "managed" && mode !== "personal") return json(400, { error: "invalid-mode" }, { origin });
  if (mode === "personal" && principal.uid !== teamId) return json(403, { error: "forbidden" }, { origin });
  let ttl = 60;
  if ("ttlMinutes" in b) {
    if (!(Number.isInteger(b.ttlMinutes) && b.ttlMinutes >= 1 && b.ttlMinutes <= 60)) return json(400, { error: "invalid-ttl" }, { origin });
    ttl = b.ttlMinutes;
  }
  const now = Date.now();
  const expiresAt = now + ttl * 60000;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode8();
    try {
      await env.DB.prepare(
        "INSERT INTO pairing_codes (code, owner_uid, created_by, mode, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(code, teamId, principal.uid, mode, now, expiresAt).run();
      return json(201, {
        pairingCode: pairingCodeView({ code, owner_uid: teamId, created_by: principal.uid, mode, created_at: now, expires_at: expiresAt })
      }, { origin });
    } catch (e) {
      if (!/UNIQUE|PRIMARY KEY/i.test(String((e && e.message) || e))) throw e;
    }
  }
  return json(409, { error: "conflict" }, { origin });
}

// GET /pairing-codes/:code → { pairingCode | null }（コードを知っているログイン済みの人は誰でも 1 件だけ読める）
export async function handleGetPairingCode({ env, origin, code }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isCode8(code)) return json(400, { error: "invalid-code" }, { origin });
  const row = await env.DB.prepare(`SELECT ${PAIR_COLS} FROM pairing_codes WHERE code = ?`).bind(code).first();
  return json(200, { pairingCode: row ? pairingCodeView(row) : null }, { origin });
}

// DELETE /pairing-codes/:code → チームの管理者（isTeamAdmin）または（期限切れなら）開発者
export async function handleDeletePairingCode({ env, origin, principal, code }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isCode8(code)) return json(400, { error: "invalid-code" }, { origin });
  const row = await env.DB.prepare(`SELECT ${PAIR_COLS} FROM pairing_codes WHERE code = ?`).bind(code).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  const now = Date.now();
  const dev = await isDeveloper(env.DB, principal);
  const allowed = (dev && Number(row.expires_at) < now)
    || (adminLogin(principal) && (await isTeamAdmin(env.DB, principal, row.owner_uid)));
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  await env.DB.prepare("DELETE FROM pairing_codes WHERE code = ?").bind(code).run();
  return json(200, { ok: true }, { origin });
}

// ---------- 端末（devices） ----------

// canManage(d): isTeamAdmin(d.ownerUid) && (mode != 'personal' || uid == ownerUid)
async function canManageDevice(db, principal, row) {
  if (!adminLogin(principal)) return false;
  if (!(await isTeamAdmin(db, principal, row.owner_uid))) return false;
  if (row.mode === "personal" && principal.uid !== row.owner_uid) return false;
  return true;
}

// GET /devices?teamId=&mode= → { devices }
export async function handleListDevices({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!adminLogin(principal)) return json(403, { error: "forbidden" }, { origin });
  const teamId = url.searchParams.get("teamId") || principal.uid;
  if (!isDocId(teamId, 128)) return json(400, { error: "invalid-team-id" }, { origin });
  const dev = await isDeveloper(env.DB, principal);
  const admin = await isTeamAdmin(env.DB, principal, teamId);
  if (!dev && !admin) return json(403, { error: "forbidden" }, { origin });
  const mode = url.searchParams.get("mode") || "";
  if (mode && mode !== "managed" && mode !== "personal") return json(400, { error: "invalid-mode" }, { origin });
  if (mode === "personal" && principal.uid !== teamId && !dev) return json(403, { error: "forbidden" }, { origin });

  const conds = ["owner_uid = ?"];
  const args = [teamId];
  // 共同管理者（uid != teamId）は mode == managed の端末だけ。開発者は全部
  if (!dev && principal.uid !== teamId) conds.push("mode != 'personal'");
  if (mode) { conds.push("mode = ?"); args.push(mode); }
  const rows = (await env.DB.prepare(
    `SELECT ${DEVICE_COLS} FROM devices WHERE ${conds.join(" AND ")} ORDER BY paired_at ASC, device_id ASC LIMIT 1000`
  ).bind(...args).all()).results || [];
  return json(200, { devices: rows.map(deviceView) }, { origin });
}

// GET /devices/:deviceId → { device }
export async function handleGetDevice({ env, origin, principal, deviceId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(deviceId, 128)) return json(400, { error: "invalid-device-id" }, { origin });
  const row = await env.DB.prepare(`SELECT ${DEVICE_COLS} FROM devices WHERE device_id = ?`).bind(deviceId).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  const dev = await isDeveloper(env.DB, principal);
  if (!dev && !(await canManageDevice(env.DB, principal, row))) return json(403, { error: "forbidden" }, { origin });
  return json(200, { device: deviceView(row) }, { origin });
}

// PATCH /devices/:deviceId → { name?, settings?, settingsRev?, settingsUpdatedBy?, mode? }
//   管理コンソールの操作（名前・設定の配信・配信番号を進める・以前の端末に mode: managed を付ける）
export async function handlePatchDevice({ request, env, origin, principal, deviceId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(deviceId, 128)) return json(400, { error: "invalid-device-id" }, { origin });
  if (!adminLogin(principal)) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(env, origin, WRITE_PREFIX, principal);
  if (blocked) return blocked;

  const row = await env.DB.prepare(`SELECT ${DEVICE_COLS} FROM devices WHERE device_id = ?`).bind(deviceId).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  if (!(await canManageDevice(env.DB, principal, row))) return json(403, { error: "forbidden" }, { origin });

  const parsed = await readJson(request, 128 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["name", "settings", "settingsRev", "settingsUpdatedBy", "mode"])) return json(400, { error: "invalid-field" }, { origin });
  if (!Object.keys(b).length) return json(400, { error: "no-fields" }, { origin });

  let name = row.name;
  if ("name" in b) {
    if (!isBoundedString(b.name, 0, P4D_MAX.name60)) return json(400, { error: "invalid-name" }, { origin });
    name = b.name;
  }
  let settingsJson = row.settings_json;
  let settingsRev = Number(row.settings_rev);
  let touchSettings = false;
  if ("settings" in b) {
    if (!b.settings || typeof b.settings !== "object" || Array.isArray(b.settings)) return json(400, { error: "invalid-settings" }, { origin });
    settingsJson = JSON.stringify(b.settings);
    if (byteLength(settingsJson) > 100 * 1024) return json(400, { error: "invalid-settings" }, { origin });
    touchSettings = true;
  }
  if ("settingsRev" in b) {
    if (!(Number.isInteger(b.settingsRev) && b.settingsRev >= settingsRev)) return json(400, { error: "invalid-settings-rev" }, { origin });
    settingsRev = b.settingsRev;
    touchSettings = true;
  }
  let mode = row.mode;
  if ("mode" in b) {
    if (row.mode != null) return json(409, { error: "mode-locked" }, { origin });
    if (b.mode !== "managed") return json(400, { error: "invalid-mode" }, { origin });
    mode = "managed";
  }
  if ("settingsUpdatedBy" in b && b.settingsUpdatedBy !== null) {
    if (!(typeof b.settingsUpdatedBy === "string" && byteLength(b.settingsUpdatedBy) <= P4D_MAX.email254)) {
      return json(400, { error: "invalid-settings-updated-by" }, { origin });
    }
  }

  const now = Date.now();
  const updatedAt = touchSettings ? now : row.settings_updated_at;
  let updatedBy = row.settings_updated_by;
  if (touchSettings) {
    updatedBy = ("settingsUpdatedBy" in b && typeof b.settingsUpdatedBy === "string")
      ? b.settingsUpdatedBy : (principal.email || principal.uid);
  }

  await env.DB.prepare(
    "UPDATE devices SET name = ?, settings_json = ?, settings_rev = ?, settings_updated_at = ?, settings_updated_by = ?, mode = ? WHERE device_id = ?"
  ).bind(name, settingsJson, settingsRev, updatedAt, updatedBy, mode, deviceId).run();
  const updated = await env.DB.prepare(`SELECT ${DEVICE_COLS} FROM devices WHERE device_id = ?`).bind(deviceId).first();
  return json(200, { device: deviceView(updated) }, { origin });
}

// DELETE /devices/:deviceId → 接続解除（管理者か、取り込みから 1 年以上たった端末なら開発者）
export async function handleDeleteDevice({ env, origin, principal, deviceId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(deviceId, 128)) return json(400, { error: "invalid-device-id" }, { origin });
  const row = await env.DB.prepare(`SELECT ${DEVICE_COLS} FROM devices WHERE device_id = ?`).bind(deviceId).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  const now = Date.now();
  const dev = await isDeveloper(env.DB, principal);
  const lastSeen = row.reported_last_seen_at != null ? Number(row.reported_last_seen_at) : Number(row.paired_at);
  const allowed = (await canManageDevice(env.DB, principal, row))
    || (dev && lastSeen < now - 365 * 86400000);
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  await env.DB.prepare("DELETE FROM devices WHERE device_id = ?").bind(deviceId).run();
  return json(200, { ok: true }, { origin });
}

// ---------- リクエスト（requests） ----------

// GET /requests?teamId=&status=&limit= → { requests }
export async function handleListRequests({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!adminLogin(principal)) return json(403, { error: "forbidden" }, { origin });
  const teamId = url.searchParams.get("teamId") || principal.uid;
  if (!isDocId(teamId, 128)) return json(400, { error: "invalid-team-id" }, { origin });
  const dev = await isDeveloper(env.DB, principal);
  if (!dev && !(await isTeamAdmin(env.DB, principal, teamId))) return json(403, { error: "forbidden" }, { origin });
  const status = url.searchParams.get("status") || "";
  if (status && !["pending", "approved", "rejected"].includes(status)) return json(400, { error: "invalid-status" }, { origin });
  let limit = 200;
  const lr = url.searchParams.get("limit");
  if (lr !== null && lr !== "") {
    if (!/^\d{1,4}$/.test(lr)) return json(400, { error: "invalid-limit" }, { origin });
    limit = Number(lr);
    if (limit < 1 || limit > 500) return json(400, { error: "invalid-limit" }, { origin });
  }
  const conds = ["owner_uid = ?"];
  const args = [teamId];
  if (status) { conds.push("status = ?"); args.push(status); }
  const rows = (await env.DB.prepare(
    `SELECT ${REQUEST_COLS} FROM requests WHERE ${conds.join(" AND ")} ORDER BY created_at DESC LIMIT ?`
  ).bind(...args, limit).all()).results || [];
  return json(200, { requests: rows.map(requestView) }, { origin });
}

// GET /requests/:requestId → { request }
export async function handleGetRequest({ env, origin, principal, requestId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(requestId, 200)) return json(400, { error: "invalid-request-id" }, { origin });
  const row = await env.DB.prepare(`SELECT ${REQUEST_COLS} FROM requests WHERE request_id = ?`).bind(requestId).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  const dev = await isDeveloper(env.DB, principal);
  const tm = adminLogin(principal) && (await isTeamAdmin(env.DB, principal, row.owner_uid));
  if (!dev && !tm) return json(403, { error: "forbidden" }, { origin });
  return json(200, { request: requestView(row) }, { origin });
}

// PATCH /requests/:requestId → { status: "approved"|"rejected", decidedBy? }（グループの管理者だけ）
export async function handlePatchRequest({ request, env, origin, principal, requestId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(requestId, 200)) return json(400, { error: "invalid-request-id" }, { origin });
  if (!adminLogin(principal)) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(env, origin, WRITE_PREFIX, principal);
  if (blocked) return blocked;

  const row = await env.DB.prepare(`SELECT ${REQUEST_COLS} FROM requests WHERE request_id = ?`).bind(requestId).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  if (!(await isTeamAdmin(env.DB, principal, row.owner_uid))) return json(403, { error: "forbidden" }, { origin });

  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["status", "decidedBy"])) return json(400, { error: "invalid-field" }, { origin });
  if (b.status !== "approved" && b.status !== "rejected") return json(400, { error: "invalid-status" }, { origin });
  let decidedBy = principal.email || principal.uid;
  if ("decidedBy" in b) {
    if (!(typeof b.decidedBy === "string" && byteLength(b.decidedBy) <= P4D_MAX.email254)) return json(400, { error: "invalid-decided-by" }, { origin });
    decidedBy = b.decidedBy;
  }
  const now = Date.now();
  await env.DB.prepare("UPDATE requests SET status = ?, decided_at = ?, decided_by = ? WHERE request_id = ?")
    .bind(b.status, now, decidedBy, requestId).run();
  const updated = await env.DB.prepare(`SELECT ${REQUEST_COLS} FROM requests WHERE request_id = ?`).bind(requestId).first();
  return json(200, { request: requestView(updated) }, { origin });
}

// DELETE /requests/:requestId → グループの管理者、または（返事から 7 日・送信から 30 日過ぎたら）開発者
export async function handleDeleteRequest({ env, origin, principal, requestId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(requestId, 200)) return json(400, { error: "invalid-request-id" }, { origin });
  const row = await env.DB.prepare(`SELECT ${REQUEST_COLS} FROM requests WHERE request_id = ?`).bind(requestId).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  const now = Date.now();
  const dev = await isDeveloper(env.DB, principal);
  const tm = adminLogin(principal) && (await isTeamAdmin(env.DB, principal, row.owner_uid));
  const stale = (row.decided_at != null && Number(row.decided_at) < now - 7 * 86400000)
    || Number(row.created_at) < now - 30 * 86400000;
  if (!(tm || (dev && stale))) return json(403, { error: "forbidden" }, { origin });
  await env.DB.prepare("DELETE FROM requests WHERE request_id = ?").bind(requestId).run();
  return json(200, { ok: true }, { origin });
}

export { isUuid, isValidEmail };
