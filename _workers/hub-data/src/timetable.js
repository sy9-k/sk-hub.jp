// SK Hub Data（data.sk-hub.jp）— Phase 4-D: SK's Toolbox 時間割の配信（timetable_inbox・timetable_invites・
// timetables・timetable_joins・timetable_private）
//
// 元の Firestore ルール: 「SK's Toolbox の時間割の配信」（firestore-rules-prod-2026-12-26.txt §C）
// ・開発者（isDeveloper）が時間割を配信先メールアドレスに配る（timetables + private/members + timetableInbox の tids）。
// ・受け取る人（Google ログイン＋メール確認済みで、メールが一致する人）が読む・招待コードで参加する。
//   ※ クライアントの timetableUserInbox/{uid} は Firestore ルールにも D1 スキーマにも無い（ルール外）ため、
//     招待コードでの参加は「timetable_inbox の tids に 1 つ足す＋timetable_joins を作る」で表す（DESIGN §5）。
// ・上限・時刻はルールどおり: title 80 / json 100000 / emails 200 / tids 20 / join の name 60・photo 500（https のみ）・color 20。
// ・書き込みは RATE_LIMIT を uid ごとに 1 回（開発者の配信は timetable-write:<uid>、参加は timetable-join:<uid>）。

import { json, readJson, rateLimitKey, isBoundedString, byteLength } from "./http.js";
import { isDeveloper } from "./auth.js";
import {
  dbMissing, onlyKeys, changesOf, parseJsonArray, isDocId, isMs,
  verifiedGoogle, myEmail, isTimetableCode, normalizeTimetableCode, newCode8,
  isValidEmailString, P4D_MAX, normEmail
} from "./phase4d-core.js";

const DEV_WRITE = "timetable-write";
const JOIN_WRITE = "timetable-join";

function limited(env, origin, prefix, principal) {
  return rateLimitKey(env, `${prefix}:${principal.uid}`, origin);
}

// ---------- view ----------

export function timetableView(row, { withJson = true } = {}) {
  return {
    tid: row.tid, title: row.title, ...(withJson ? { json: row.json } : {}),
    ownerUid: row.owner_uid, updatedAt: row.updated_at
  };
}
export function timetableInviteView(row) {
  return { code: row.code, tid: row.tid, title: row.title, ownerUid: row.owner_uid, expiresAt: row.expires_at, createdAt: row.created_at };
}
export function timetableJoinView(row) {
  return {
    tid: row.tid, uid: row.uid, email: row.email, name: row.name, photo: row.photo,
    color: row.color, code: row.code, joinedAt: row.joined_at
  };
}
export function inboxView(row) {
  const tids = parseJsonArray(row.tids_json) || [];
  return { email: row.email, tids, joinCode: row.join_code == null ? null : row.join_code, updatedAt: row.updated_at };
}

function inboxRow(tids, joinCode) {
  const obj = { email: "", tids, updatedAt: Date.now() };
  if (joinCode != null) obj.joinCode = joinCode;
  return obj;
}

// ---------- 小道具 ----------

// join の fields（name・photo・color）。問題なければ { name, photo, color }、駄目なら { error }
export function readJoinFields(body) {
  if (!onlyKeys(body, ["name", "photo", "color"])) return { error: "invalid-field" };
  const name = body.name === undefined ? "" : body.name;
  const photo = body.photo === undefined ? "" : body.photo;
  const color = body.color === undefined ? "" : body.color;
  if (!(typeof name === "string" && byteLength(name) <= P4D_MAX.name60)) return { error: "invalid-name" };
  if (!(typeof photo === "string" && byteLength(photo) <= P4D_MAX.url500)) return { error: "invalid-photo" };
  if (photo !== "" && !/^https:\/\//.test(photo)) return { error: "invalid-photo" };
  if (!(typeof color === "string" && byteLength(color) <= P4D_MAX.color20)) return { error: "invalid-color" };
  return { name, photo, color };
}

async function getInbox(db, email) {
  const row = await db.prepare("SELECT email, tids_json, join_code, updated_at FROM timetable_inbox WHERE email = ?").bind(email).first();
  return row || null;
}

function tidsOfRow(row) {
  const v = row ? parseJsonArray(row.tids_json) : null;
  return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
}

// ---------- 本人（dual verify） ----------

// GET /me/timetables → 自分に配信された時間割（メール宛の tids ∪ 招待コードで参加した joins）
export async function handleListMyTimetables({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const tids = new Set();
  if (verifiedGoogle(principal)) {
    const box = await getInbox(env.DB, myEmail(principal));
    for (const t of tidsOfRow(box)) tids.add(t);
  }
  const joins = (await env.DB.prepare("SELECT tid FROM timetable_joins WHERE uid = ?").bind(principal.uid).all()).results || [];
  for (const j of joins) tids.add(j.tid);
  const list = [...tids].slice(0, 40);
  if (!list.length) return json(200, { timetables: [] }, { origin });
  const ph = list.map(() => "?").join(",");
  const rows = (await env.DB.prepare(
    `SELECT tid, title, json, owner_uid, updated_at FROM timetables WHERE tid IN (${ph})`
  ).bind(...list).all()).results || [];
  const byTid = new Map(rows.map((r) => [r.tid, r]));
  const out = list.map((t) => byTid.get(t)).filter(Boolean).map((r) => timetableView(r));
  return json(200, { timetables: out }, { origin });
}

// GET /timetable-invites/:code → { invite: { code, tid, title, expiresAt } | null }
//   Phase 5-D-1: 参加する前に、招待コードの見本（どの時間割か・期限）を確かめる（Firestore の「コードを知っている人だけが読める」と同じ）。
//   ログインしていれば誰でも（dual verify 済み）。中身は tid・title・expiresAt だけで、作った人の uid や受け取り箱は返さない
export async function handleGetTimetableInvite({ env, origin, code }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const c = normalizeTimetableCode(code);
  if (!isTimetableCode(c)) return json(400, { error: "invalid-code" }, { origin });
  const row = await env.DB.prepare(
    "SELECT code, tid, title, expires_at FROM timetable_invites WHERE code = ?"
  ).bind(c).first();
  if (!row) return json(200, { invite: null }, { origin });
  return json(200, { invite: { code: row.code, tid: row.tid, title: row.title, expiresAt: row.expires_at } }, { origin });
}

// GET /me/timetable-inbox → { inbox }（Google ログイン＋メール確認済みで、メールが一致する人だけ）
export async function handleGetMyTimetableInbox({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!verifiedGoogle(principal)) return json(403, { error: "forbidden" }, { origin });
  const row = await getInbox(env.DB, myEmail(principal));
  return json(200, { inbox: row ? inboxView(row) : null }, { origin });
}

// DELETE /me/timetable-inbox → 200 { ok, deleted }（自分。開発者は ?email= で指定できる）
export async function handleDeleteMyTimetableInbox({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const dev = await isDeveloper(env.DB, principal);
  let email = "";
  if (dev && url.searchParams.get("email")) {
    email = normEmail(url.searchParams.get("email") || "");
    if (!isValidEmailString(email)) return json(400, { error: "invalid-email" }, { origin });
  } else if (verifiedGoogle(principal)) {
    email = myEmail(principal);
  } else {
    return json(403, { error: "forbidden" }, { origin });
  }
  const res = await env.DB.prepare("DELETE FROM timetable_inbox WHERE email = ?").bind(email).run();
  return json(200, { ok: true, deleted: changesOf(res) > 0 }, { origin });
}

// POST /me/timetable-inbox/join → { code, name?, photo?, color? }
//   招待コードで参加する: joins を作り（既にあれば名前・アイコンだけ更新）、受け取り箱（メール宛）の tids に 1 つ足す
export async function handleJoinTimetableByInvite({ request, env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!verifiedGoogle(principal)) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(env, origin, JOIN_WRITE, principal);
  if (blocked) return blocked;

  const acct = await env.DB.prepare("SELECT 1 AS hit FROM accounts WHERE uid = ?").bind(principal.uid).first();
  if (!acct) return json(403, { error: "no-account" }, { origin });

  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["code", "name", "photo", "color"])) return json(400, { error: "invalid-field" }, { origin });
  const code = normalizeTimetableCode(b.code);
  if (!isTimetableCode(code)) return json(400, { error: "invalid-code" }, { origin });
  const fields = readJoinFields({ name: b.name, photo: b.photo, color: b.color });
  if (fields.error) return json(400, { error: fields.error }, { origin });

  const inv = await env.DB.prepare(
    "SELECT code, tid, title, owner_uid, expires_at, created_at FROM timetable_invites WHERE code = ?"
  ).bind(code).first();
  if (!inv) return json(404, { error: "not-found" }, { origin });
  const now = Date.now();
  if (Number(inv.expires_at) <= now) return json(409, { error: "invite-expired" }, { origin });
  const tt = await env.DB.prepare("SELECT tid, title FROM timetables WHERE tid = ?").bind(inv.tid).first();
  if (!tt) return json(404, { error: "not-found" }, { origin });

  const email = myEmail(principal);
  const box = await getInbox(env.DB, email);
  const tids = tidsOfRow(box);
  if (!tids.includes(inv.tid) && tids.length >= 20) return json(409, { error: "too-many" }, { origin });
  const nextTids = tids.includes(inv.tid) ? tids : [...tids, inv.tid];
  const nextTidsJson = JSON.stringify(nextTids);

  const existingJoin = await env.DB.prepare("SELECT tid, uid FROM timetable_joins WHERE tid = ? AND uid = ?")
    .bind(inv.tid, principal.uid).first();

  const stmts = [];
  if (box) {
    stmts.push(env.DB.prepare("UPDATE timetable_inbox SET tids_json = ?, join_code = ?, updated_at = ? WHERE email = ?")
      .bind(nextTidsJson, code, now, email));
  } else {
    stmts.push(env.DB.prepare("INSERT INTO timetable_inbox (email, tids_json, join_code, updated_at) VALUES (?, ?, ?, ?)")
      .bind(email, nextTidsJson, code, now));
  }
  if (existingJoin) {
    stmts.push(env.DB.prepare("UPDATE timetable_joins SET name = ?, photo = ?, color = ? WHERE tid = ? AND uid = ?")
      .bind(fields.name, fields.photo, fields.color, inv.tid, principal.uid));
  } else {
    stmts.push(env.DB.prepare(
      "INSERT INTO timetable_joins (tid, uid, email, name, photo, color, code, joined_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(inv.tid, principal.uid, email, fields.name, fields.photo, fields.color, code, now));
  }
  await env.DB.batch(stmts);
  const join = await env.DB.prepare("SELECT tid, uid, email, name, photo, color, code, joined_at FROM timetable_joins WHERE tid = ? AND uid = ?")
    .bind(inv.tid, principal.uid).first();
  return json(existingJoin ? 200 : 201, { ok: true, tid: inv.tid, title: tt.title, join: timetableJoinView(join), inbox: inboxView(inboxRow(nextTids, code)) }, { origin });
}

// POST /timetables/:tid/join → メールアドレスで配信された人が、名前とアイコンを参加者一覧に出す（code は ""）
export async function handleJoinTimetableByEmail({ request, env, origin, principal, tid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!verifiedGoogle(principal)) return json(403, { error: "forbidden" }, { origin });
  if (!isDocId(tid, 40)) return json(400, { error: "invalid-tid" }, { origin });
  const blocked = await limited(env, origin, DEV_WRITE, principal);
  if (blocked) return blocked;

  const acct = await env.DB.prepare("SELECT 1 AS hit FROM accounts WHERE uid = ?").bind(principal.uid).first();
  if (!acct) return json(403, { error: "no-account" }, { origin });

  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const fields = readJoinFields(parsed.value);
  if (fields.error) return json(400, { error: fields.error }, { origin });

  const tt = await env.DB.prepare("SELECT tid FROM timetables WHERE tid = ?").bind(tid).first();
  if (!tt) return json(404, { error: "not-found" }, { origin });
  const members = await env.DB.prepare("SELECT emails_json FROM timetable_private WHERE tid = ? AND doc_id = 'members'").bind(tid).first();
  const emails = members ? (parseJsonArray(members.emails_json) || []) : [];
  if (!emails.includes(myEmail(principal))) return json(403, { error: "forbidden" }, { origin });

  const email = myEmail(principal);
  const now = Date.now();
  const existing = await env.DB.prepare("SELECT tid, uid FROM timetable_joins WHERE tid = ? AND uid = ?").bind(tid, principal.uid).first();
  if (existing) {
    await env.DB.prepare("UPDATE timetable_joins SET name = ?, photo = ?, color = ? WHERE tid = ? AND uid = ?")
      .bind(fields.name, fields.photo, fields.color, tid, principal.uid).run();
  } else {
    await env.DB.prepare(
      "INSERT INTO timetable_joins (tid, uid, email, name, photo, color, code, joined_at) VALUES (?, ?, ?, ?, ?, ?, '', ?)"
    ).bind(tid, principal.uid, email, fields.name, fields.photo, fields.color, now).run();
  }
  const join = await env.DB.prepare("SELECT tid, uid, email, name, photo, color, code, joined_at FROM timetable_joins WHERE tid = ? AND uid = ?")
    .bind(tid, principal.uid).first();
  return json(existing ? 200 : 201, { join: timetableJoinView(join) }, { origin });
}

// GET /me/timetable-joins → 自分が参加している joins
export async function handleListMyTimetableJoins({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const rows = (await env.DB.prepare(
    "SELECT tid, uid, email, name, photo, color, code, joined_at FROM timetable_joins WHERE uid = ? ORDER BY joined_at DESC"
  ).bind(principal.uid).all()).results || [];
  return json(200, { joins: rows.map(timetableJoinView) }, { origin });
}

// DELETE /timetables/:tid/join → 自分の join を消す
export async function handleLeaveTimetable({ env, origin, principal, tid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(tid, 40)) return json(400, { error: "invalid-tid" }, { origin });
  const res = await env.DB.prepare("DELETE FROM timetable_joins WHERE tid = ? AND uid = ?").bind(tid, principal.uid).run();
  return json(200, { ok: true, deleted: changesOf(res) > 0 }, { origin });
}

// ---------- 開発者（isDeveloper） ----------

async function devOnly(env, principal, origin) {
  if (!(await isDeveloper(env.DB, principal))) return json(403, { error: "not-developer" }, { origin });
  return null;
}

// GET /admin/timetables → { timetables: [メタ] }
export async function handleAdminListTimetables({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin);
  if (denied) return denied;
  const rows = (await env.DB.prepare(
    "SELECT tid, title, owner_uid, updated_at, length(json) AS json_length FROM timetables ORDER BY updated_at DESC LIMIT 500"
  ).all()).results || [];
  return json(200, {
    timetables: rows.map((r) => ({ tid: r.tid, title: r.title, ownerUid: r.owner_uid, updatedAt: r.updated_at, jsonLength: r.json_length }))
  }, { origin });
}

// GET /admin/timetables/:tid → { timetable, members, joins }
export async function handleAdminGetTimetable({ env, origin, principal, tid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin);
  if (denied) return denied;
  if (!isDocId(tid, 40)) return json(400, { error: "invalid-tid" }, { origin });
  const row = await env.DB.prepare("SELECT tid, title, json, owner_uid, updated_at FROM timetables WHERE tid = ?").bind(tid).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  const mem = await env.DB.prepare("SELECT emails_json FROM timetable_private WHERE tid = ? AND doc_id = 'members'").bind(tid).first();
  const joins = (await env.DB.prepare(
    "SELECT tid, uid, email, name, photo, color, code, joined_at FROM timetable_joins WHERE tid = ? ORDER BY joined_at DESC"
  ).bind(tid).all()).results || [];
  return json(200, {
    timetable: timetableView(row),
    members: mem ? (parseJsonArray(mem.emails_json) || []) : [],
    joins: joins.map(timetableJoinView)
  }, { origin });
}

async function selectInboxes(db, emails) {
  const map = new Map();
  for (let i = 0; i < emails.length; i += 20) {
    const chunk = emails.slice(i, i + 20);
    const ph = chunk.map(() => "?").join(",");
    const rows = (await db.prepare(
      `SELECT email, tids_json, join_code, updated_at FROM timetable_inbox WHERE email IN (${ph})`
    ).bind(...chunk).all()).results || [];
    for (const r of rows) map.set(r.email, r);
  }
  return map;
}

// PUT /admin/timetables/:tid → { title, json, emails? }（作る 201 / 更新 200）
//   emails を付けたときは、配信先（private/members）と、各メールの受け取り箱（timetable_inbox）の tids も合わせる
export async function handleAdminPutTimetable({ request, env, origin, principal, tid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin);
  if (denied) return denied;
  if (!isDocId(tid, 40)) return json(400, { error: "invalid-tid" }, { origin });
  const blocked = await limited(env, origin, DEV_WRITE, principal);
  if (blocked) return blocked;

  const parsed = await readJson(request, 120 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["title", "json", "emails"])) return json(400, { error: "invalid-field" }, { origin });
  if (!isBoundedString(b.title, 0, P4D_MAX.title80)) return json(400, { error: "invalid-title" }, { origin });
  if (!isBoundedString(b.json, 0, P4D_MAX.json100000)) return json(400, { error: "invalid-json" }, { origin });

  let emails;
  if ("emails" in b) {
    if (!Array.isArray(b.emails) || b.emails.length > 200) return json(400, { error: "invalid-emails" }, { origin });
    const seen = new Set();
    for (const raw of b.emails) {
      const e = normEmail(raw);
      if (!isValidEmailString(e)) return json(400, { error: "invalid-email" }, { origin });
      seen.add(e);
    }
    emails = [...seen];
  }

  const existing = await env.DB.prepare("SELECT tid, owner_uid FROM timetables WHERE tid = ?").bind(tid).first();
  const now = Date.now();
  const stmts = [];
  if (existing) {
    stmts.push(env.DB.prepare("UPDATE timetables SET title = ?, json = ?, owner_uid = ?, updated_at = ? WHERE tid = ?")
      .bind(b.title, b.json, principal.uid, now, tid));
  } else {
    stmts.push(env.DB.prepare("INSERT INTO timetables (tid, title, json, owner_uid, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(tid, b.title, b.json, principal.uid, now));
  }

  let finalEmails = emails;
  if (emails) {
    // 受け取り箱の上限（20 件）を先に確かめてから書く
    const prevMem = await env.DB.prepare("SELECT emails_json FROM timetable_private WHERE tid = ? AND doc_id = 'members'").bind(tid).first();
    const prev = prevMem ? (parseJsonArray(prevMem.emails_json) || []) : [];
    const added = emails.filter((e) => !prev.includes(e));
    const removed = prev.filter((e) => !emails.includes(e));
    const boxes = await selectInboxes(env.DB, [...new Set([...added, ...removed])]);
    for (const e of added) {
      const tids = tidsOfRow(boxes.get(e));
      if (!tids.includes(tid) && tids.length >= 20) return json(409, { error: "too-many", email: e }, { origin });
    }
    stmts.push(env.DB.prepare(
      "INSERT INTO timetable_private (tid, doc_id, emails_json, updated_at) VALUES (?, 'members', ?, ?) " +
      "ON CONFLICT(tid, doc_id) DO UPDATE SET emails_json = excluded.emails_json, updated_at = excluded.updated_at"
    ).bind(tid, JSON.stringify(emails), now));
    for (const e of added) {
      const box = boxes.get(e);
      const tids = tidsOfRow(box);
      if (tids.includes(tid)) continue;
      const nextJson = JSON.stringify([...tids, tid]);
      if (box) {
        stmts.push(env.DB.prepare("UPDATE timetable_inbox SET tids_json = ?, updated_at = ? WHERE email = ?").bind(nextJson, now, e));
      } else {
        stmts.push(env.DB.prepare("INSERT INTO timetable_inbox (email, tids_json, join_code, updated_at) VALUES (?, ?, NULL, ?)").bind(e, nextJson, now));
      }
    }
    for (const e of removed) {
      const box = boxes.get(e);
      if (!box) continue;
      const tids = tidsOfRow(box).filter((t) => t !== tid);
      stmts.push(env.DB.prepare("UPDATE timetable_inbox SET tids_json = ?, updated_at = ? WHERE email = ?").bind(JSON.stringify(tids), now, e));
    }
    finalEmails = emails;
  } else {
    const prevMem = await env.DB.prepare("SELECT emails_json FROM timetable_private WHERE tid = ? AND doc_id = 'members'").bind(tid).first();
    finalEmails = prevMem ? (parseJsonArray(prevMem.emails_json) || []) : [];
  }
  await env.DB.batch(stmts);

  const row = await env.DB.prepare("SELECT tid, title, json, owner_uid, updated_at FROM timetables WHERE tid = ?").bind(tid).first();
  return json(existing ? 200 : 201, { timetable: timetableView(row), members: finalEmails }, { origin });
}

// DELETE /admin/timetables/:tid → 配信をやめる（受け取り箱・配信先・joins・招待コード・本体を消す）
export async function handleAdminDeleteTimetable({ env, origin, principal, tid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin);
  if (denied) return denied;
  if (!isDocId(tid, 40)) return json(400, { error: "invalid-tid" }, { origin });
  const row = await env.DB.prepare("SELECT tid FROM timetables WHERE tid = ?").bind(tid).first();
  if (!row) return json(404, { error: "not-found" }, { origin });

  const now = Date.now();
  const candidates = (await env.DB.prepare("SELECT email, tids_json FROM timetable_inbox WHERE tids_json LIKE ?")
    .bind(`%"${tid}"%`).all()).results || [];
  const stmts = [];
  for (const c of candidates) {
    const tids = tidsOfRow(c).filter((t) => t !== tid);
    if (tids.length !== tidsOfRow(c).length) {
      stmts.push(env.DB.prepare("UPDATE timetable_inbox SET tids_json = ?, updated_at = ? WHERE email = ?").bind(JSON.stringify(tids), now, c.email));
    }
  }
  stmts.push(env.DB.prepare("DELETE FROM timetable_private WHERE tid = ?").bind(tid));
  stmts.push(env.DB.prepare("DELETE FROM timetable_joins WHERE tid = ?").bind(tid));
  stmts.push(env.DB.prepare("DELETE FROM timetable_invites WHERE tid = ?").bind(tid));
  stmts.push(env.DB.prepare("DELETE FROM timetables WHERE tid = ?").bind(tid));
  await env.DB.batch(stmts);
  return json(200, { ok: true }, { origin });
}

// GET /admin/timetable-invites?tid= → { invites }
export async function handleAdminListTimetableInvites({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin);
  if (denied) return denied;
  const tid = url.searchParams.get("tid") || "";
  let rows;
  if (tid) {
    if (!isDocId(tid, 40)) return json(400, { error: "invalid-tid" }, { origin });
    rows = (await env.DB.prepare(
      "SELECT code, tid, title, owner_uid, expires_at, created_at FROM timetable_invites WHERE tid = ? ORDER BY created_at DESC LIMIT 200"
    ).bind(tid).all()).results || [];
  } else {
    rows = (await env.DB.prepare(
      "SELECT code, tid, title, owner_uid, expires_at, created_at FROM timetable_invites ORDER BY created_at DESC LIMIT 200"
    ).all()).results || [];
  }
  return json(200, { invites: rows.map(timetableInviteView) }, { origin });
}

// POST /admin/timetable-invites → { tid, title?, days? }（既定 7 日、1〜365 日）→ 201 { invite }
export async function handleAdminCreateTimetableInvite({ request, env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin);
  if (denied) return denied;
  const blocked = await limited(env, origin, DEV_WRITE, principal);
  if (blocked) return blocked;

  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["tid", "title", "days"])) return json(400, { error: "invalid-field" }, { origin });
  if (!isDocId(b.tid, 40)) return json(400, { error: "invalid-tid" }, { origin });
  const title = b.title === undefined ? "" : b.title;
  if (!isBoundedString(title, 0, P4D_MAX.title80)) return json(400, { error: "invalid-title" }, { origin });
  let days = 7;
  if ("days" in b) {
    if (!(Number.isInteger(b.days) && b.days >= 1 && b.days <= 365)) return json(400, { error: "invalid-days" }, { origin });
    days = b.days;
  }
  const tt = await env.DB.prepare("SELECT tid FROM timetables WHERE tid = ?").bind(b.tid).first();
  if (!tt) return json(404, { error: "not-found" }, { origin });

  const now = Date.now();
  const expiresAt = now + days * 86400000;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode8();
    try {
      await env.DB.prepare(
        "INSERT INTO timetable_invites (code, tid, title, owner_uid, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(code, b.tid, title, principal.uid, expiresAt, now).run();
      return json(201, {
        invite: timetableInviteView({ code, tid: b.tid, title, owner_uid: principal.uid, expires_at: expiresAt, created_at: now })
      }, { origin });
    } catch (e) {
      if (!/UNIQUE|PRIMARY KEY/i.test(String((e && e.message) || e))) throw e;
    }
  }
  return json(409, { error: "conflict" }, { origin });
}

// DELETE /admin/timetable-invites/:code
export async function handleAdminDeleteTimetableInvite({ env, origin, principal, code }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin);
  if (denied) return denied;
  if (!isTimetableCode(code)) return json(400, { error: "invalid-code" }, { origin });
  const res = await env.DB.prepare("DELETE FROM timetable_invites WHERE code = ?").bind(code).run();
  if (changesOf(res) === 0) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}

// GET /admin/timetables/:tid/joins → { joins }
export async function handleAdminListTimetableJoins({ env, origin, principal, tid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin);
  if (denied) return denied;
  if (!isDocId(tid, 40)) return json(400, { error: "invalid-tid" }, { origin });
  const rows = (await env.DB.prepare(
    "SELECT tid, uid, email, name, photo, color, code, joined_at FROM timetable_joins WHERE tid = ? ORDER BY joined_at DESC"
  ).bind(tid).all()).results || [];
  return json(200, { joins: rows.map(timetableJoinView) }, { origin });
}

// DELETE /admin/timetables/:tid/joins/:uid → 参加者を外す（受け取り箱からも tid を消す）
export async function handleAdminDeleteTimetableJoin({ env, origin, principal, tid, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin);
  if (denied) return denied;
  if (!isDocId(tid, 40) || !isDocId(uid, 128)) return json(400, { error: "invalid-id" }, { origin });
  const join = await env.DB.prepare("SELECT tid, uid, email FROM timetable_joins WHERE tid = ? AND uid = ?").bind(tid, uid).first();
  if (!join) return json(404, { error: "not-found" }, { origin });
  const now = Date.now();
  const stmts = [env.DB.prepare("DELETE FROM timetable_joins WHERE tid = ? AND uid = ?").bind(tid, uid)];
  if (join.email) {
    const box = await getInbox(env.DB, join.email);
    if (box) {
      const tids = tidsOfRow(box).filter((t) => t !== tid);
      stmts.push(env.DB.prepare("UPDATE timetable_inbox SET tids_json = ?, updated_at = ? WHERE email = ?").bind(JSON.stringify(tids), now, join.email));
    }
  }
  await env.DB.batch(stmts);
  return json(200, { ok: true }, { origin });
}

export { isMs };
