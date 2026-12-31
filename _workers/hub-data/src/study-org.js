// SK Hub Data（data.sk-hub.jp）— Phase 4-C: SK Study の指導者・総合管理者・認定コンテンツ・学校（組織モデル）の API
//
// ・studyTeacherApps / studyTeachers / studyContentEditors / studyAdmins / studyStaffCodes / studyJoinCodes /
//   studySkContent / studySkDrafts / studySchools / studyPeople / studyPeopleCodes / studyPeopleClasses / studySchoolStaff
// ・Firestore ルールの認可（isDeveloper / studyUser / isTeacher / isContentEditor / isStudyAdmin / isSchoolOwner /
//   isSchoolStaff / isOrgMember）を study-core.js の ctx で判定する。
// ・作成・更新のたびに Firestore の getAfter 同梱検証に当たる部分（クラス・名簿のコード発行）は、
//   このモジュールの複合操作（クラスの作成・名簿の作成・コード再発行）の中で 1 つの batch にまとめている。
// ・時刻はすべてサーバ時刻。文字列の上限は UTF-8 バイト数（Firestore の size() と同じ）。

import { json, readJson, rateLimitKey, isBoundedString, isValidUid, byteLength } from "./http.js";
import {
  createStudyCtx, dbMissing, isDocId, isValidCode, normalizeCode, newCode, newId, isSkRef, isValidSkDocId, skDocId,
  onlyKeys, changesOf, isUniqueError, multiRowInsertStatements,
  teacherAppView, teacherView, contentEditorView, adminView, staffCodeView, joinCodeView,
  skContentView, skDraftView, schoolView, personView, personCodeView, personClassView, schoolStaffView,
  STUDY_MAX, PEOPLE_ROLES, PERSON_STATUSES, TEACHER_APP_STATUSES, SK_CONTENT_KINDS, ROLE_STUDENT, ROLE_TEACHER
} from "./study-core.js";

const WRITE_PREFIX = "study-write";

function limited(ctx, origin) {
  return rateLimitKey(ctx.env, `${WRITE_PREFIX}:${ctx.uid}`, origin);
}

function invalid(origin, code) {
  return json(400, { error: code }, { origin });
}

// 更新のあとに読み直す用（ctx.person はリクエスト内でメモ化しているので、書き込みのあとは直接読む）
function personRow(db, sid, pid) {
  return db.prepare(
    "SELECT school_id, person_id, name, role, status, note, claimed_by, claimed_at, legacy_class_id, legacy_staff, created_at, updated_at FROM study_people WHERE school_id = ? AND person_id = ?"
  ).bind(sid, pid).first();
}

// 本文が空でもよい JSON（空なら {}）
async function readOptionalJson(request, maxChars) {
  const len = Number(request.headers.get("Content-Length") || 0);
  if (len > maxChars * 4) return { response: json(413, { error: "too-large" }) };
  let text;
  try { text = await request.text(); } catch { return { response: json(400, { error: "bad-request" }) }; }
  if (!text.trim()) return { value: {} };
  if (text.length > maxChars) return { response: json(413, { error: "too-large" }) };
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("shape");
    return { value };
  } catch {
    return { response: json(400, { error: "bad-request" }) };
  }
}

// 6 けたのコードを、表に重ならないように決める（DB に無いことを確認。挿入時の重複は呼び出し側で 409 に倒す）
async function pickUniqueCode(db, table, column, localUsed = null) {
  for (let i = 0; i < 12; i++) {
    const code = newCode();
    if (localUsed && localUsed.has(code)) continue;
    const row = await db.prepare(`SELECT 1 AS x FROM ${table} WHERE ${column} = ?`).bind(code).first();
    if (!row) return code;
  }
  return newCode();
}

// ---------- studyTeacherApps ----------

export async function handleListTeacherApps({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.isDeveloper())) return json(403, { error: "not-developer" }, { origin });
  const rows = (await env.DB.prepare(
    "SELECT uid, name, org, purpose, status, created_at, decided_at, note FROM study_teacher_apps ORDER BY created_at DESC, uid ASC"
  ).all()).results || [];
  return json(200, { apps: rows.map(teacherAppView) }, { origin });
}

export async function handleGetTeacherApp({ env, origin, principal, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  const allowed = (await ctx.isDeveloper()) || (ctx.adminLogin && uid === ctx.uid);
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  const row = await env.DB.prepare(
    "SELECT uid, name, org, purpose, status, created_at, decided_at, note FROM study_teacher_apps WHERE uid = ?"
  ).bind(uid).first();
  return json(200, { app: teacherAppView(row) }, { origin });
}

// 本人の指導者の申し込み（studyUser のみ・-approved のあとは出し直せない）
export async function handlePutTeacherApp({ request, env, origin, principal, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  if (uid !== ctx.uid) return json(403, { error: "forbidden" }, { origin });
  if (!(await ctx.studyUser())) return json(403, { error: (await ctx.invited()) ? "no-account" : "not-invited" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["name", "org", "purpose"])) return invalid(origin, "invalid-field");
  if (!isBoundedString(body.name, 1, STUDY_MAX.name40)) return invalid(origin, "invalid-name");
  const org = "org" in body ? body.org : "";
  if (!isBoundedString(org, 0, STUDY_MAX.org80)) return invalid(origin, "invalid-org");
  const purpose = "purpose" in body ? body.purpose : "";
  if (!isBoundedString(purpose, 0, STUDY_MAX.purpose500)) return invalid(origin, "invalid-purpose");

  const existing = await env.DB.prepare("SELECT uid, status FROM study_teacher_apps WHERE uid = ?").bind(uid).first();
  if (existing && existing.status === "approved") return json(409, { error: "already-approved" }, { origin });

  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO study_teacher_apps (uid, name, org, purpose, status, created_at, decided_at, note) VALUES (?, ?, ?, ?, 'pending', ?, NULL, NULL) " +
    "ON CONFLICT(uid) DO UPDATE SET name = excluded.name, org = excluded.org, purpose = excluded.purpose, status = 'pending', " +
    "created_at = excluded.created_at, decided_at = NULL, note = NULL"
  ).bind(uid, body.name, org, purpose, now).run();
  const row = await env.DB.prepare(
    "SELECT uid, name, org, purpose, status, created_at, decided_at, note FROM study_teacher_apps WHERE uid = ?"
  ).bind(uid).first();
  return json(existing ? 200 : 201, { app: teacherAppView(row) }, { origin });
}

// 開発者: 承認・却下（status・note。decidedAt はサーバ時刻）
export async function handlePatchTeacherApp({ request, env, origin, principal, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.isDeveloper())) return json(403, { error: "not-developer" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["status", "note"])) return invalid(origin, "invalid-field");
  if (!TEACHER_APP_STATUSES.includes(body.status)) return invalid(origin, "invalid-status");
  if ("note" in body && !isBoundedString(body.note, 0, STUDY_MAX.note500)) return invalid(origin, "invalid-note");

  const row = await env.DB.prepare("SELECT uid, note FROM study_teacher_apps WHERE uid = ?").bind(uid).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  const note = "note" in body ? body.note : row.note;
  const now = Date.now();
  await env.DB.prepare("UPDATE study_teacher_apps SET status = ?, decided_at = ?, note = ? WHERE uid = ?")
    .bind(body.status, now, note, uid).run();
  const after = await env.DB.prepare(
    "SELECT uid, name, org, purpose, status, created_at, decided_at, note FROM study_teacher_apps WHERE uid = ?"
  ).bind(uid).first();
  return json(200, { app: teacherAppView(after) }, { origin });
}

export async function handleDeleteTeacherApp({ env, origin, principal, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  const allowed = (await ctx.isDeveloper()) || (ctx.adminLogin && uid === ctx.uid);
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const res = await env.DB.prepare("DELETE FROM study_teacher_apps WHERE uid = ?").bind(uid).run();
  if (changesOf(res) === 0) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}

// ---------- studyTeachers ----------

export async function handleListTeachers({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.isDeveloper())) return json(403, { error: "not-developer" }, { origin });
  const rows = (await env.DB.prepare(
    "SELECT uid, name, org, approved_at, approved_by, code FROM study_teachers ORDER BY approved_at ASC, uid ASC"
  ).all()).results || [];
  return json(200, { teachers: rows.map(teacherView) }, { origin });
}

export async function handleGetTeacher({ env, origin, principal, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  const allowed = (await ctx.isDeveloper()) || (ctx.adminLogin && uid === ctx.uid);
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  const row = await env.DB.prepare("SELECT uid, name, org, approved_at, approved_by, code FROM study_teachers WHERE uid = ?").bind(uid).first();
  return json(200, { teacher: teacherView(row) }, { origin });
}

// 開発者: 承認された指導者を作る・置き換える（本人がスタッフコードでなる経路は POST /study/staff-codes/:code/redeem）
export async function handlePutTeacher({ request, env, origin, principal, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.isDeveloper())) return json(403, { error: "not-developer" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["name", "org"])) return invalid(origin, "invalid-field");
  if (!isBoundedString(body.name, 1, STUDY_MAX.name40)) return invalid(origin, "invalid-name");
  const org = "org" in body ? body.org : "";
  if (!isBoundedString(org, 0, STUDY_MAX.org80)) return invalid(origin, "invalid-org");

  const existing = await env.DB.prepare("SELECT 1 AS x FROM study_teachers WHERE uid = ?").bind(uid).first();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO study_teachers (uid, name, org, approved_at, approved_by, code) VALUES (?, ?, ?, ?, ?, NULL) " +
    "ON CONFLICT(uid) DO UPDATE SET name = excluded.name, org = excluded.org, approved_at = excluded.approved_at, approved_by = excluded.approved_by, code = NULL"
  ).bind(uid, body.name, org, now, ctx.uid).run();
  const row = await env.DB.prepare("SELECT uid, name, org, approved_at, approved_by, code FROM study_teachers WHERE uid = ?").bind(uid).first();
  return json(existing ? 200 : 201, { teacher: teacherView(row) }, { origin });
}

export async function handleDeleteTeacher({ env, origin, principal, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.isDeveloper())) return json(403, { error: "not-developer" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const res = await env.DB.prepare("DELETE FROM study_teachers WHERE uid = ?").bind(uid).run();
  if (changesOf(res) === 0) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}

// ---------- studyContentEditors ----------

export async function handleListContentEditors({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.isDeveloper())) return json(403, { error: "not-developer" }, { origin });
  const rows = (await env.DB.prepare("SELECT uid, name, granted_at, granted_by FROM study_content_editors ORDER BY granted_at ASC, uid ASC").all()).results || [];
  return json(200, { editors: rows.map(contentEditorView) }, { origin });
}

export async function handleGetContentEditor({ env, origin, principal, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  const allowed = (await ctx.isDeveloper()) || (ctx.adminLogin && uid === ctx.uid);
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  const row = await env.DB.prepare("SELECT uid, name, granted_at, granted_by FROM study_content_editors WHERE uid = ?").bind(uid).first();
  return json(200, { editor: contentEditorView(row) }, { origin });
}

export async function handlePutContentEditor({ request, env, origin, principal, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.isDeveloper())) return json(403, { error: "not-developer" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["name"])) return invalid(origin, "invalid-field");
  if (!isBoundedString(body.name, 1, STUDY_MAX.name40)) return invalid(origin, "invalid-name");
  const existing = await env.DB.prepare("SELECT 1 AS x FROM study_content_editors WHERE uid = ?").bind(uid).first();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO study_content_editors (uid, name, granted_at, granted_by) VALUES (?, ?, ?, ?) " +
    "ON CONFLICT(uid) DO UPDATE SET name = excluded.name, granted_at = excluded.granted_at, granted_by = excluded.granted_by"
  ).bind(uid, body.name, now, ctx.uid).run();
  const row = await env.DB.prepare("SELECT uid, name, granted_at, granted_by FROM study_content_editors WHERE uid = ?").bind(uid).first();
  return json(existing ? 200 : 201, { editor: contentEditorView(row) }, { origin });
}

export async function handleDeleteContentEditor({ env, origin, principal, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.isDeveloper())) return json(403, { error: "not-developer" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const res = await env.DB.prepare("DELETE FROM study_content_editors WHERE uid = ?").bind(uid).run();
  if (changesOf(res) === 0) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}

// ---------- studyAdmins ----------

export async function handleListAdmins({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.isDeveloper())) return json(403, { error: "not-developer" }, { origin });
  const rows = (await env.DB.prepare("SELECT uid, name, org, code, created_at FROM study_admins ORDER BY created_at ASC, uid ASC").all()).results || [];
  return json(200, { admins: rows.map(adminView) }, { origin });
}

export async function handleGetAdmin({ env, origin, principal, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  const allowed = (await ctx.isDeveloper()) || (ctx.adminLogin && uid === ctx.uid);
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  const row = await env.DB.prepare("SELECT uid, name, org, code, created_at FROM study_admins WHERE uid = ?").bind(uid).first();
  return json(200, { admin: adminView(row) }, { origin });
}

export async function handlePutAdmin({ request, env, origin, principal, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.isDeveloper())) return json(403, { error: "not-developer" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["name", "org"])) return invalid(origin, "invalid-field");
  if (!isBoundedString(body.name, 1, STUDY_MAX.name40)) return invalid(origin, "invalid-name");
  const org = "org" in body ? body.org : "";
  if (!isBoundedString(org, 0, STUDY_MAX.org80)) return invalid(origin, "invalid-org");
  const existing = await env.DB.prepare("SELECT 1 AS x FROM study_admins WHERE uid = ?").bind(uid).first();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO study_admins (uid, name, org, code, created_at) VALUES (?, ?, ?, NULL, ?) " +
    "ON CONFLICT(uid) DO UPDATE SET name = excluded.name, org = excluded.org, code = NULL, created_at = excluded.created_at"
  ).bind(uid, body.name, org, now).run();
  const row = await env.DB.prepare("SELECT uid, name, org, code, created_at FROM study_admins WHERE uid = ?").bind(uid).first();
  return json(existing ? 200 : 201, { admin: adminView(row) }, { origin });
}

export async function handleDeleteAdmin({ env, origin, principal, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.isDeveloper())) return json(403, { error: "not-developer" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const res = await env.DB.prepare("DELETE FROM study_admins WHERE uid = ?").bind(uid).run();
  if (changesOf(res) === 0) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}

// ---------- studyStaffCodes ----------

export async function handleListStaffCodes({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  const dev = await ctx.isDeveloper();
  const admin = !dev && (await ctx.isStudyAdmin());
  if (!dev && !admin) return json(403, { error: "forbidden" }, { origin });
  const schoolId = url.searchParams.get("schoolId");
  if (schoolId !== null && schoolId !== "" && !isDocId(schoolId, 40)) return invalid(origin, "invalid-school-id");
  const cols = "code, role, school_id, school_name, name, owner_uid, claimed_by, claimed_at, created_at";
  let rows;
  if (dev) {
    rows = schoolId
      ? (await env.DB.prepare(`SELECT ${cols} FROM study_staff_codes WHERE school_id = ? ORDER BY created_at ASC, code ASC`).bind(schoolId).all()).results
      : (await env.DB.prepare(`SELECT ${cols} FROM study_staff_codes ORDER BY created_at ASC, code ASC`).all()).results;
  } else {
    rows = (await env.DB.prepare(`SELECT ${cols} FROM study_staff_codes WHERE owner_uid = ? ORDER BY created_at ASC, code ASC`).bind(ctx.uid).all()).results;
  }
  return json(200, { staffCodes: (rows || []).map(staffCodeView) }, { origin });
}

// コードの照会（studyUser だけ・当てずっぽう対策で study-code:<uid> の制限）
export async function handleGetStaffCode({ env, origin, principal, code: rawCode }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.studyUser())) return json(403, { error: (await ctx.invited()) ? "no-account" : "not-invited" }, { origin });
  const blocked = await rateLimitKey(env, `study-code:${ctx.uid}`, origin);
  if (blocked) return blocked;
  const code = normalizeCode(rawCode);
  if (!isValidCode(code)) return invalid(origin, "invalid-code");
  const row = await env.DB.prepare(
    "SELECT code, role, school_id, school_name, name, owner_uid, claimed_by, claimed_at, created_at FROM study_staff_codes WHERE code = ?"
  ).bind(code).first();
  return json(200, { staffCode: staffCodeView(row) }, { origin });
}

export async function handleCreateStaffCode({ request, env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  if (!ctx.adminLogin) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["role", "name", "schoolId", "schoolName"])) return invalid(origin, "invalid-field");
  if (body.role !== "admin" && body.role !== "teacher") return invalid(origin, "invalid-role");
  if (!isBoundedString(body.name, 1, STUDY_MAX.name40)) return invalid(origin, "invalid-name");

  let schoolId = null, schoolName = null;
  if (body.role === "admin") {
    if (!(await ctx.isDeveloper())) return json(403, { error: "not-developer" }, { origin });
  } else {
    if (!isDocId(body.schoolId, 40)) return invalid(origin, "invalid-school-id");
    if (!isBoundedString(body.schoolName, 1, STUDY_MAX.schoolName60)) return invalid(origin, "invalid-school-name");
    if (!(await ctx.isSchoolOwner(body.schoolId))) return json(403, { error: "forbidden" }, { origin });
    schoolId = body.schoolId;
    schoolName = body.schoolName;
  }

  const now = Date.now();
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = await pickUniqueCode(env.DB, "study_staff_codes", "code");
    try {
      await env.DB.prepare(
        "INSERT INTO study_staff_codes (code, role, school_id, school_name, name, owner_uid, claimed_by, claimed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)"
      ).bind(code, body.role, schoolId, schoolName, body.name, ctx.uid, now).run();
      const row = await env.DB.prepare(
        "SELECT code, role, school_id, school_name, name, owner_uid, claimed_by, claimed_at, created_at FROM study_staff_codes WHERE code = ?"
      ).bind(code).first();
      return json(201, { staffCode: staffCodeView(row) }, { origin });
    } catch (e) {
      if (!isUniqueError(e)) throw e;
    }
  }
  return json(503, { error: "code-unavailable" }, { origin });
}

export async function handleDeleteStaffCode({ env, origin, principal, code: rawCode }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  const code = normalizeCode(rawCode);
  if (!isValidCode(code)) return invalid(origin, "invalid-code");
  const row = await env.DB.prepare("SELECT code, owner_uid FROM study_staff_codes WHERE code = ?").bind(code).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  const allowed = (await ctx.isDeveloper()) || ((await ctx.isStudyAdmin()) && row.owner_uid === ctx.uid);
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  await env.DB.prepare("DELETE FROM study_staff_codes WHERE code = ?").bind(code).run();
  return json(200, { ok: true }, { origin });
}

// ---------- studyJoinCodes ----------

export async function handleGetJoinCode({ env, origin, principal, code: rawCode }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.studyUser())) return json(403, { error: (await ctx.invited()) ? "no-account" : "not-invited" }, { origin });
  const blocked = await rateLimitKey(env, `study-code:${ctx.uid}`, origin);
  if (blocked) return blocked;
  const code = normalizeCode(rawCode);
  if (!isValidCode(code)) return invalid(origin, "invalid-code");
  const row = await env.DB.prepare(
    "SELECT code, owner_uid, class_id, class_name, teacher_name, profile_id, profile_name, school_id, person_id, person_name, role, school_name, created_at FROM study_join_codes WHERE code = ?"
  ).bind(code).first();
  return json(200, { joinCode: joinCodeView(row) }, { origin });
}

export async function handleDeleteJoinCode({ env, origin, principal, code: rawCode }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  const code = normalizeCode(rawCode);
  if (!isValidCode(code)) return invalid(origin, "invalid-code");
  const row = await env.DB.prepare("SELECT code, owner_uid FROM study_join_codes WHERE code = ?").bind(code).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  const allowed = (await ctx.isDeveloper())
    || ((await ctx.isTeacher()) && row.owner_uid === ctx.uid)
    || ((await ctx.isStudyAdmin()) && row.owner_uid === ctx.uid);
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  await env.DB.prepare("DELETE FROM study_join_codes WHERE code = ?").bind(code).run();
  return json(200, { ok: true }, { origin });
}

// ---------- studySkContent（SK認定コンテンツ） ----------

export async function handleListSkContent({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.studyUser())) return json(403, { error: (await ctx.invited()) ? "no-account" : "not-invited" }, { origin });
  const rows = (await env.DB.prepare(
    "SELECT doc_id, kind, ref, deleted, json, title, updated_at, updated_by FROM study_sk_content ORDER BY doc_id ASC"
  ).all()).results || [];
  return json(200, { contents: rows.map(skContentView) }, { origin });
}

export async function handleGetSkContent({ env, origin, principal, docId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidSkDocId(docId)) return invalid(origin, "invalid-doc-id");
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.studyUser())) return json(403, { error: (await ctx.invited()) ? "no-account" : "not-invited" }, { origin });
  const row = await env.DB.prepare(
    "SELECT doc_id, kind, ref, deleted, json, title, updated_at, updated_by FROM study_sk_content WHERE doc_id = ?"
  ).bind(docId).first();
  return json(200, { content: skContentView(row) }, { origin });
}

// 開発者だけが書く（編集者の申請は studySkDrafts）
export async function handlePutSkContent({ request, env, origin, principal, docId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidSkDocId(docId)) return invalid(origin, "invalid-doc-id");
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.isDeveloper())) return json(403, { error: "not-developer" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 1000 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["kind", "ref", "deleted", "json", "title"])) return invalid(origin, "invalid-field");
  if (!SK_CONTENT_KINDS.includes(body.kind)) return invalid(origin, "invalid-kind");
  if (!isSkRef(body.ref)) return invalid(origin, "invalid-ref");
  if (skDocId(body.kind, body.ref) !== docId) return invalid(origin, "invalid-doc-id");
  if (typeof body.deleted !== "boolean") return invalid(origin, "invalid-deleted");
  if (!isBoundedString(body.json, 0, STUDY_MAX.skContentJson)) return invalid(origin, "invalid-json");
  if (!body.deleted && byteLength(body.json) === 0) return invalid(origin, "invalid-json");
  if (!isBoundedString(body.title, 0, STUDY_MAX.skTitle80)) return invalid(origin, "invalid-title");

  const existing = await env.DB.prepare("SELECT 1 AS x FROM study_sk_content WHERE doc_id = ?").bind(docId).first();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO study_sk_content (doc_id, kind, ref, deleted, json, title, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
    "ON CONFLICT(doc_id) DO UPDATE SET kind = excluded.kind, ref = excluded.ref, deleted = excluded.deleted, json = excluded.json, " +
    "title = excluded.title, updated_at = excluded.updated_at, updated_by = excluded.updated_by"
  ).bind(docId, body.kind, body.ref, body.deleted ? 1 : 0, body.json, body.title, now, ctx.uid).run();
  const row = await env.DB.prepare(
    "SELECT doc_id, kind, ref, deleted, json, title, updated_at, updated_by FROM study_sk_content WHERE doc_id = ?"
  ).bind(docId).first();
  return json(existing ? 200 : 201, { content: skContentView(row) }, { origin });
}

export async function handleDeleteSkContent({ env, origin, principal, docId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidSkDocId(docId)) return invalid(origin, "invalid-doc-id");
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.isDeveloper())) return json(403, { error: "not-developer" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const res = await env.DB.prepare("DELETE FROM study_sk_content WHERE doc_id = ?").bind(docId).run();
  if (changesOf(res) === 0) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}

// ---------- studySkDrafts（編集者の申請） ----------

export async function handleListSkDrafts({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  const dev = await ctx.isDeveloper();
  const editor = !dev && (await ctx.isContentEditor());
  if (!dev && !editor) return json(403, { error: "forbidden" }, { origin });
  const cols = "doc_id, kind, ref, deleted, json, title, author, author_name, status, updated_at";
  const rows = dev
    ? (await env.DB.prepare(`SELECT ${cols} FROM study_sk_drafts ORDER BY updated_at DESC, doc_id ASC`).all()).results
    : (await env.DB.prepare(`SELECT ${cols} FROM study_sk_drafts WHERE author = ? ORDER BY updated_at DESC, doc_id ASC`).bind(ctx.uid).all()).results;
  return json(200, { drafts: (rows || []).map(skDraftView) }, { origin });
}

export async function handleGetSkDraft({ env, origin, principal, docId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidSkDocId(docId)) return invalid(origin, "invalid-doc-id");
  const ctx = createStudyCtx(env, principal);
  const dev = await ctx.isDeveloper();
  const editor = !dev && (await ctx.isContentEditor());
  if (!dev && !editor) return json(403, { error: "forbidden" }, { origin });
  const row = await env.DB.prepare(
    "SELECT doc_id, kind, ref, deleted, json, title, author, author_name, status, updated_at FROM study_sk_drafts WHERE doc_id = ?"
  ).bind(docId).first();
  if (row && !dev && row.author !== ctx.uid) return json(403, { error: "forbidden" }, { origin });
  return json(200, { draft: skDraftView(row) }, { origin });
}

export async function handlePutSkDraft({ request, env, origin, principal, docId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidSkDocId(docId)) return invalid(origin, "invalid-doc-id");
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.isContentEditor())) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 1000 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["kind", "ref", "deleted", "json", "title", "authorName"])) return invalid(origin, "invalid-field");
  if (!SK_CONTENT_KINDS.includes(body.kind)) return invalid(origin, "invalid-kind");
  if (!isSkRef(body.ref)) return invalid(origin, "invalid-ref");
  if (skDocId(body.kind, body.ref) !== docId) return invalid(origin, "invalid-doc-id");
  if (typeof body.deleted !== "boolean") return invalid(origin, "invalid-deleted");
  if (!isBoundedString(body.json, 0, STUDY_MAX.skContentJson)) return invalid(origin, "invalid-json");
  if (!body.deleted && byteLength(body.json) === 0) return invalid(origin, "invalid-json");
  if (!isBoundedString(body.title, 0, STUDY_MAX.skTitle80)) return invalid(origin, "invalid-title");
  const authorName = "authorName" in body ? body.authorName : "";
  if (!isBoundedString(authorName, 0, 40)) return invalid(origin, "invalid-author-name");

  const existing = await env.DB.prepare("SELECT doc_id, author FROM study_sk_drafts WHERE doc_id = ?").bind(docId).first();
  if (existing && existing.author !== ctx.uid) return json(403, { error: "forbidden" }, { origin });
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO study_sk_drafts (doc_id, kind, ref, deleted, json, title, author, author_name, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?) " +
    "ON CONFLICT(doc_id) DO UPDATE SET kind = excluded.kind, ref = excluded.ref, deleted = excluded.deleted, json = excluded.json, " +
    "title = excluded.title, author = excluded.author, author_name = excluded.author_name, status = 'pending', updated_at = excluded.updated_at"
  ).bind(docId, body.kind, body.ref, body.deleted ? 1 : 0, body.json, body.title, ctx.uid, authorName, now).run();
  const row = await env.DB.prepare(
    "SELECT doc_id, kind, ref, deleted, json, title, author, author_name, status, updated_at FROM study_sk_drafts WHERE doc_id = ?"
  ).bind(docId).first();
  return json(existing ? 200 : 201, { draft: skDraftView(row) }, { origin });
}

export async function handleDeleteSkDraft({ env, origin, principal, docId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidSkDocId(docId)) return invalid(origin, "invalid-doc-id");
  const ctx = createStudyCtx(env, principal);
  const dev = await ctx.isDeveloper();
  const row = await env.DB.prepare("SELECT doc_id, author FROM study_sk_drafts WHERE doc_id = ?").bind(docId).first();
  if (!dev) {
    if (!(await ctx.isContentEditor()) || !row || row.author !== ctx.uid) return json(403, { error: "forbidden" }, { origin });
  }
  if (!row) return json(404, { error: "not-found" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  await env.DB.prepare("DELETE FROM study_sk_drafts WHERE doc_id = ?").bind(docId).run();
  return json(200, { ok: true }, { origin });
}

// ---------- studySchools ----------

export async function handleListSchools({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  const dev = await ctx.isDeveloper();
  const admin = !dev && (await ctx.isStudyAdmin());
  if (!dev && !admin) return json(403, { error: "forbidden" }, { origin });
  const cols = "school_id, owner_uid, name, created_at, updated_at";
  const rows = dev
    ? (await env.DB.prepare(`SELECT ${cols} FROM study_schools ORDER BY created_at ASC, school_id ASC`).all()).results
    : (await env.DB.prepare(`SELECT ${cols} FROM study_schools WHERE owner_uid = ? ORDER BY created_at ASC, school_id ASC`).bind(ctx.uid).all()).results;
  return json(200, { schools: (rows || []).map(schoolView) }, { origin });
}

export async function handleCreateSchool({ request, env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.isStudyAdmin())) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["name"])) return invalid(origin, "invalid-field");
  if (!isBoundedString(body.name, 1, STUDY_MAX.schoolName60)) return invalid(origin, "invalid-name");
  let sid = newId();
  for (let i = 0; i < 5; i++) {
    const hit = await env.DB.prepare("SELECT 1 AS x FROM study_schools WHERE school_id = ?").bind(sid).first();
    if (!hit) break;
    sid = newId();
  }
  const now = Date.now();
  await env.DB.prepare("INSERT INTO study_schools (school_id, owner_uid, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
    .bind(sid, ctx.uid, body.name, now, now).run();
  const row = await env.DB.prepare("SELECT school_id, owner_uid, name, created_at, updated_at FROM study_schools WHERE school_id = ?").bind(sid).first();
  return json(201, { school: schoolView(row) }, { origin });
}

export async function handleGetSchool({ env, origin, principal, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  const ctx = createStudyCtx(env, principal);
  const row = await ctx.school(sid);
  if (!row) return json(404, { error: "not-found" }, { origin });
  const allowed = (await ctx.isDeveloper()) || (await ctx.isSchoolOwner(sid)) || (await ctx.isSchoolStaff(sid));
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  return json(200, { school: schoolView(row) }, { origin });
}

export async function handlePatchSchool({ request, env, origin, principal, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  const ctx = createStudyCtx(env, principal);
  const row = await ctx.school(sid);
  if (!row) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isSchoolOwner(sid))) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["name"])) return invalid(origin, "invalid-field");
  if (!isBoundedString(body.name, 1, STUDY_MAX.schoolName60)) return invalid(origin, "invalid-name");
  await env.DB.prepare("UPDATE study_schools SET name = ?, updated_at = ? WHERE school_id = ?").bind(body.name, Date.now(), sid).run();
  const after = await env.DB.prepare("SELECT school_id, owner_uid, name, created_at, updated_at FROM study_schools WHERE school_id = ?").bind(sid).first();
  return json(200, { school: schoolView(after) }, { origin });
}

// 学校を消す: クラスが残っていれば 409。名簿（people）・コード・先生の名簿も一緒に消す（Firestore の deleteSchool のカスケード）
export async function handleDeleteSchool({ env, origin, principal, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  const ctx = createStudyCtx(env, principal);
  const row = await ctx.school(sid);
  if (!row) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isSchoolOwner(sid))) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const cls = await env.DB.prepare("SELECT 1 AS x FROM study_classes WHERE school_id = ? LIMIT 1").bind(sid).first();
  if (cls) return json(409, { error: "classes-exist" }, { origin });

  await env.DB.batch([
    env.DB.prepare("DELETE FROM study_join_codes WHERE school_id = ? AND owner_uid = ?").bind(sid, ctx.uid),
    env.DB.prepare("DELETE FROM study_people_classes WHERE school_id = ?").bind(sid),
    env.DB.prepare("DELETE FROM study_people_codes WHERE school_id = ?").bind(sid),
    env.DB.prepare("DELETE FROM study_people WHERE school_id = ?").bind(sid),
    env.DB.prepare("DELETE FROM study_school_staff WHERE school_id = ?").bind(sid),
    env.DB.prepare("DELETE FROM study_staff_codes WHERE school_id = ? AND owner_uid = ?").bind(sid, ctx.uid),
    env.DB.prepare("DELETE FROM study_schools WHERE school_id = ?").bind(sid)
  ]);
  return json(200, { ok: true }, { origin });
}

// ---------- studySchools/{sid}/people ----------

export async function handleListPeople({ env, origin, principal, sid, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  const ctx = createStudyCtx(env, principal);
  const cols = "school_id, person_id, name, role, status, note, claimed_by, claimed_at, legacy_class_id, legacy_staff, created_at, updated_at";

  // 本人が結びついている名簿を探す（Firestore の where('claimedBy','==',uid)）
  if (url.searchParams.get("mine") === "1") {
    if (!ctx.adminLogin) return json(403, { error: "forbidden" }, { origin });
    const rows = (await env.DB.prepare(`SELECT ${cols} FROM study_people WHERE school_id = ? AND claimed_by = ? ORDER BY name ASC`).bind(sid, ctx.uid).all()).results || [];
    return json(200, { people: rows.map(personView) }, { origin });
  }

  const allowed = (await ctx.isDeveloper()) || (await ctx.isSchoolOwner(sid)) || (await ctx.isOrgMember(sid, ROLE_TEACHER));
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  const role = url.searchParams.get("role");
  if (role !== null && role !== "" && !PEOPLE_ROLES.includes(role)) return invalid(origin, "invalid-role");
  const rows = role
    ? (await env.DB.prepare(`SELECT ${cols} FROM study_people WHERE school_id = ? AND role = ? ORDER BY name ASC`).bind(sid, role).all()).results
    : (await env.DB.prepare(`SELECT ${cols} FROM study_people WHERE school_id = ? ORDER BY name ASC`).bind(sid).all()).results;
  return json(200, { people: (rows || []).map(personView) }, { origin });
}

export async function handleGetPerson({ env, origin, principal, sid, pid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  if (!isDocId(pid, 40)) return invalid(origin, "invalid-person-id");
  const ctx = createStudyCtx(env, principal);
  const row = await ctx.person(sid, pid);
  if (!row) return json(404, { error: "not-found" }, { origin });
  const allowed = (await ctx.isDeveloper()) || (await ctx.isSchoolOwner(sid)) || (await ctx.isOrgMember(sid, ROLE_TEACHER))
    || (ctx.adminLogin && row.claimed_by === ctx.uid);
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  return json(200, { person: personView(row) }, { origin });
}

// 名簿のユーザーを作る（総合管理者）。
//   ・一括: { role, names: ["...", ...] }（1〜100 人。人ごとに専用コードと参加コードを作る）
//   ・1 人: { name, role, personId?, claimedBy?, legacyClassId?, legacyStaff? }
//        claimedBy を付けるのは従来の方式からの移行（legacyProof）のときだけ
export async function handleCreatePeople({ request, env, origin, principal, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  const ctx = createStudyCtx(env, principal);
  if (!(await ctx.isSchoolOwner(sid))) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const school = await ctx.school(sid);

  const parsed = await readJson(request, 64 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  const now = Date.now();

  if (Array.isArray(body.names)) {
    if (!onlyKeys(body, ["role", "names"])) return invalid(origin, "invalid-field");
    if (!PEOPLE_ROLES.includes(body.role)) return invalid(origin, "invalid-role");
    if (body.names.length < 1 || body.names.length > 100) return invalid(origin, "invalid-names");
    const names = [];
    const seen = new Set();
    for (const raw of body.names) {
      if (typeof raw !== "string") return invalid(origin, "invalid-names");
      const name = raw.trim();
      if (!isBoundedString(name, 1, STUDY_MAX.name40)) return invalid(origin, "invalid-names");
      if (seen.has(name)) continue;
      seen.add(name);
      names.push(name);
    }
    // レビュー High #6: 以前は 25 人ごとに別々の env.DB.batch に分けていたため、途中のグループで失敗すると
    //   先のグループだけが残った（部分作成）。全員分の INSERT を多行 INSERT（1 文 100 パラメータ以内）にまとめ、
    //   1 つの env.DB.batch で渡す。D1 の batch は 1 トランザクションなので、失敗すれば 1 人も残らない。
    //   コードは先に全部決めて（DB と今回の分の重複を除く）、それから 1 回だけ書き込む。
    const items = [];
    const used = new Set();
    for (const name of names) {
      const pid = newId();
      const code = await pickUniqueCode(env.DB, "study_join_codes", "code", used);
      used.add(code);
      items.push({ id: pid, name, code });
    }
    const stmts = [
      ...multiRowInsertStatements(env.DB, "study_people",
        ["school_id", "person_id", "name", "role", "status", "note", "claimed_by", "claimed_at", "legacy_class_id", "legacy_staff", "created_at", "updated_at"],
        items.map((it) => [sid, it.id, it.name, body.role, "active", "", null, null, null, null, now, now])),
      ...multiRowInsertStatements(env.DB, "study_people_codes", ["school_id", "person_id", "code", "updated_at"],
        items.map((it) => [sid, it.id, it.code, now])),
      ...multiRowInsertStatements(env.DB, "study_join_codes",
        ["code", "owner_uid", "class_id", "class_name", "teacher_name", "profile_id", "profile_name", "school_id", "person_id", "person_name", "role", "school_name", "created_at"],
        items.map((it) => [it.code, ctx.uid, null, null, null, null, null, sid, it.id, it.name, body.role, school.name, now]))
    ];
    try {
      await env.DB.batch(stmts);
    } catch (e) {
      if (isUniqueError(e)) return json(409, { error: "conflict" }, { origin });
      throw e;
    }
    const made = items;
    return json(201, { people: made.map((x) => ({ id: x.id, name: x.name, code: x.code, role: body.role })) }, { origin });
  }

  // 1 人（従来の方式からの移行で claimedBy 付きも作れる）
  if (!onlyKeys(body, ["name", "role", "personId", "claimedBy", "legacyClassId", "legacyStaff"])) return invalid(origin, "invalid-field");
  if (!isBoundedString(body.name, 1, STUDY_MAX.name40)) return invalid(origin, "invalid-name");
  if (!PEOPLE_ROLES.includes(body.role)) return invalid(origin, "invalid-role");
  const name = body.name.trim();
  if (!isBoundedString(name, 1, STUDY_MAX.name40)) return invalid(origin, "invalid-name");
  let pid = body.personId;
  if (pid !== undefined && pid !== null) {
    if (!isDocId(pid, 40)) return invalid(origin, "invalid-person-id");
  } else {
    pid = newId();
  }
  const existing = await ctx.person(sid, pid);
  if (existing) return json(409, { error: "already-exists" }, { origin });

  const claimedBy = body.claimedBy === undefined || body.claimedBy === null ? null : body.claimedBy;
  let legacyClassId = null, legacyStaff = null;
  if (claimedBy !== null) {
    if (!isValidUid(claimedBy)) return invalid(origin, "invalid-claimed-by");
    if (body.legacyClassId != null) {
      if (!isDocId(body.legacyClassId, 40)) return invalid(origin, "invalid-legacy-class-id");
      legacyClassId = body.legacyClassId;
    }
    if (body.legacyStaff != null) {
      if (typeof body.legacyStaff !== "boolean") return invalid(origin, "invalid-legacy-staff");
      legacyStaff = body.legacyStaff ? 1 : 0;
    }
    // legacyProof（Firestore ルールの条件）
    let proof = false;
    if (legacyClassId && body.role === ROLE_STUDENT) {
      const cls = await ctx.classRow(legacyClassId);
      if (cls && (cls.school_id || "") === sid) {
        const prof = await env.DB.prepare("SELECT claimed_by FROM study_class_profiles WHERE class_id = ? AND profile_id = ?").bind(legacyClassId, pid).first();
        if (prof && prof.claimed_by === claimedBy) proof = true;
      }
    }
    if (!proof && legacyStaff === 1 && body.role === ROLE_TEACHER) {
      const st = await env.DB.prepare("SELECT name FROM study_school_staff WHERE school_id = ? AND uid = ?").bind(sid, claimedBy).first();
      if (st && st.name === body.name) proof = true;
    }
    if (!proof) return json(403, { error: "legacy-proof" }, { origin });

    await env.DB.prepare(
      "INSERT INTO study_people (school_id, person_id, name, role, status, note, claimed_by, claimed_at, legacy_class_id, legacy_staff, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', '', ?, ?, ?, ?, ?, ?)"
    ).bind(sid, pid, body.name, body.role, claimedBy, now, legacyClassId, legacyStaff, now, now).run();
    const row = await personRow(env.DB, sid, pid);
    return json(201, { person: personView(row) }, { origin });
  }

  const code = await pickUniqueCode(env.DB, "study_join_codes", "code");
  try {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO study_people (school_id, person_id, name, role, status, note, claimed_by, claimed_at, legacy_class_id, legacy_staff, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', '', NULL, NULL, NULL, NULL, ?, ?)"
      ).bind(sid, pid, body.name, body.role, now, now),
      env.DB.prepare("INSERT INTO study_people_codes (school_id, person_id, code, updated_at) VALUES (?, ?, ?, ?)").bind(sid, pid, code, now),
      env.DB.prepare(
        "INSERT INTO study_join_codes (code, owner_uid, class_id, class_name, teacher_name, profile_id, profile_name, school_id, person_id, person_name, role, school_name, created_at) VALUES (?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?)"
      ).bind(code, ctx.uid, sid, pid, body.name, body.role, school.name, now)
    ]);
  } catch (e) {
    if (isUniqueError(e)) return json(409, { error: "conflict" }, { origin });
    throw e;
  }
  const row = await personRow(env.DB, sid, pid);
  return json(201, { person: personView(row), code }, { origin });
}

// 総合管理者: 名前・メモ・停止・結びつけの解除（release）。名前を変えた未結びつけの人・release の人は専用コードを作り直す
export async function handlePatchPerson({ request, env, origin, principal, sid, pid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  if (!isDocId(pid, 40)) return invalid(origin, "invalid-person-id");
  const ctx = createStudyCtx(env, principal);
  const row = await ctx.person(sid, pid);
  if (!row) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isSchoolOwner(sid))) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["name", "note", "status", "release"])) return invalid(origin, "invalid-field");
  let name = row.name;
  if ("name" in body) {
    if (!isBoundedString(body.name, 1, STUDY_MAX.name40)) return invalid(origin, "invalid-name");
    name = body.name.trim();
    if (!isBoundedString(name, 1, STUDY_MAX.name40)) return invalid(origin, "invalid-name");
  }
  let note = row.note;
  if ("note" in body) {
    if (!isBoundedString(body.note, 0, STUDY_MAX.note200)) return invalid(origin, "invalid-note");
    note = body.note;
  }
  let status = row.status;
  if ("status" in body) {
    if (!PERSON_STATUSES.includes(body.status)) return invalid(origin, "invalid-status");
    status = body.status;
  }
  let release = false;
  if ("release" in body) {
    if (typeof body.release !== "boolean") return invalid(origin, "invalid-release");
    release = body.release;
  }

  const school = await ctx.school(sid);
  const now = Date.now();
  const claimedBy = release ? null : row.claimed_by;
  const claimedAt = release ? null : row.claimed_at;
  const needsNewCode = release || (name !== row.name && row.claimed_by == null);

  const stmts = [
    env.DB.prepare("UPDATE study_people SET name = ?, note = ?, status = ?, claimed_by = ?, claimed_at = ?, updated_at = ? WHERE school_id = ? AND person_id = ?")
      .bind(name, note, status, claimedBy, claimedAt, now, sid, pid)
  ];
  let newCode = null;
  if (needsNewCode) {
    const old = await env.DB.prepare("SELECT code FROM study_people_codes WHERE school_id = ? AND person_id = ?").bind(sid, pid).first();
    newCode = await pickUniqueCode(env.DB, "study_join_codes", "code");
    stmts.push(env.DB.prepare(
      "INSERT INTO study_people_codes (school_id, person_id, code, updated_at) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(school_id, person_id) DO UPDATE SET code = excluded.code, updated_at = excluded.updated_at"
    ).bind(sid, pid, newCode, now));
    stmts.push(env.DB.prepare(
      "INSERT INTO study_join_codes (code, owner_uid, class_id, class_name, teacher_name, profile_id, profile_name, school_id, person_id, person_name, role, school_name, created_at) VALUES (?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?)"
    ).bind(newCode, ctx.uid, sid, pid, name, row.role, school ? school.name : "", now));
    if (old && old.code && old.code !== newCode) {
      stmts.push(env.DB.prepare("DELETE FROM study_join_codes WHERE code = ? AND school_id = ? AND person_id = ?").bind(old.code, sid, pid));
    }
  }
  await env.DB.batch(stmts);
  const after = await personRow(env.DB, sid, pid);
  return json(200, { person: personView(after), ...(newCode ? { code: newCode } : {}) }, { origin });
}

// 名簿から消す（入っているクラスの在籍・担任も外す。提出は残る）
export async function handleDeletePerson({ env, origin, principal, sid, pid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  if (!isDocId(pid, 40)) return invalid(origin, "invalid-person-id");
  const ctx = createStudyCtx(env, principal);
  const row = await ctx.person(sid, pid);
  if (!row) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isSchoolOwner(sid))) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const classes = (await env.DB.prepare("SELECT class_id, role FROM study_people_classes WHERE school_id = ? AND person_id = ?").bind(sid, pid).all()).results || [];
  const stmts = [];
  const touchedTeacherClasses = [];
  for (const k of classes) {
    const cls = await ctx.classRow(k.class_id);
    if (cls && (cls.school_id || "") === sid && Number(cls.org_model) === 1) {
      if (k.role === ROLE_TEACHER) {
        stmts.push(env.DB.prepare("DELETE FROM study_class_teachers WHERE class_id = ? AND pid = ?").bind(k.class_id, pid));
        touchedTeacherClasses.push(k.class_id);
      } else {
        stmts.push(env.DB.prepare("DELETE FROM study_class_enrollments WHERE class_id = ? AND pid = ?").bind(k.class_id, pid));
      }
    }
    stmts.push(env.DB.prepare("DELETE FROM study_people_classes WHERE school_id = ? AND person_id = ? AND class_id = ?").bind(sid, pid, k.class_id));
  }
  const codeRow = await env.DB.prepare("SELECT code FROM study_people_codes WHERE school_id = ? AND person_id = ?").bind(sid, pid).first();
  if (codeRow && codeRow.code) {
    stmts.push(env.DB.prepare("DELETE FROM study_join_codes WHERE code = ? AND school_id = ? AND person_id = ?").bind(codeRow.code, sid, pid));
  }
  stmts.push(env.DB.prepare("DELETE FROM study_people_codes WHERE school_id = ? AND person_id = ?").bind(sid, pid));
  stmts.push(env.DB.prepare("DELETE FROM study_people WHERE school_id = ? AND person_id = ?").bind(sid, pid));
  await env.DB.batch(stmts);
  // 担任を外したクラスの teacherName（担任の名前を「・」でつないだもの）を合わせる
  const now = Date.now();
  for (const cid of touchedTeacherClasses) {
    const names = (await env.DB.prepare("SELECT name FROM study_class_teachers WHERE class_id = ? ORDER BY added_at ASC, pid ASC").bind(cid).all()).results || [];
    const tn = names.map((r) => r.name).join("・").slice(0, 40);
    await env.DB.prepare("UPDATE study_classes SET teacher_name = ?, updated_at = ? WHERE class_id = ?").bind(tn, now, cid).run();
  }
  return json(200, { ok: true }, { origin });
}

// 専用コード（総合管理者と開発者だけが読める）
export async function handleGetPersonCode({ env, origin, principal, sid, pid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  if (!isDocId(pid, 40)) return invalid(origin, "invalid-person-id");
  const ctx = createStudyCtx(env, principal);
  const allowed = (await ctx.isSchoolOwner(sid)) || (await ctx.isDeveloper());
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  const row = await env.DB.prepare("SELECT school_id, person_id, code, updated_at FROM study_people_codes WHERE school_id = ? AND person_id = ?").bind(sid, pid).first();
  return json(200, { code: personCodeView(row) }, { origin });
}

// 専用コードを作り直す（まだ使われていない人だけ。名前も一緒に変えられる）
export async function handleReissuePersonCode({ request, env, origin, principal, sid, pid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  if (!isDocId(pid, 40)) return invalid(origin, "invalid-person-id");
  const ctx = createStudyCtx(env, principal);
  const row = await ctx.person(sid, pid);
  if (!row) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isSchoolOwner(sid))) return json(403, { error: "forbidden" }, { origin });
  if (row.claimed_by) return json(409, { error: "claimed" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readOptionalJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["name"])) return invalid(origin, "invalid-field");
  let name = row.name;
  if ("name" in body) {
    if (!isBoundedString(body.name, 1, STUDY_MAX.name40)) return invalid(origin, "invalid-name");
    name = body.name.trim();
    if (!isBoundedString(name, 1, STUDY_MAX.name40)) return invalid(origin, "invalid-name");
  }
  const school = await ctx.school(sid);
  const old = await env.DB.prepare("SELECT code FROM study_people_codes WHERE school_id = ? AND person_id = ?").bind(sid, pid).first();
  const now = Date.now();
  const code = await pickUniqueCode(env.DB, "study_join_codes", "code");
  const stmts = [
    env.DB.prepare("UPDATE study_people SET name = ?, updated_at = ? WHERE school_id = ? AND person_id = ?").bind(name, now, sid, pid),
    env.DB.prepare(
      "INSERT INTO study_people_codes (school_id, person_id, code, updated_at) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(school_id, person_id) DO UPDATE SET code = excluded.code, updated_at = excluded.updated_at"
    ).bind(sid, pid, code, now),
    env.DB.prepare(
      "INSERT INTO study_join_codes (code, owner_uid, class_id, class_name, teacher_name, profile_id, profile_name, school_id, person_id, person_name, role, school_name, created_at) VALUES (?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?)"
    ).bind(code, ctx.uid, sid, pid, name, row.role, school ? school.name : "", now)
  ];
  if (old && old.code && old.code !== code) {
    stmts.push(env.DB.prepare("DELETE FROM study_join_codes WHERE code = ? AND school_id = ? AND person_id = ?").bind(old.code, sid, pid));
  }
  await env.DB.batch(stmts);
  const after = await personRow(env.DB, sid, pid);
  return json(200, { code, person: personView(after) }, { origin });
}

// この人が入っているクラス（people/classes）
export async function handleListPersonClasses({ env, origin, principal, sid, pid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  if (!isDocId(pid, 40)) return invalid(origin, "invalid-person-id");
  const ctx = createStudyCtx(env, principal);
  const person = await ctx.person(sid, pid);
  if (!person) return json(404, { error: "not-found" }, { origin });
  const allowed = (await ctx.isSchoolOwner(sid)) || (await ctx.isOrgMember(sid, ROLE_TEACHER))
    || (ctx.adminLogin && person.claimed_by === ctx.uid);
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  const rows = (await env.DB.prepare(
    "SELECT school_id, person_id, class_id, class_name, role, added_at FROM study_people_classes WHERE school_id = ? AND person_id = ? ORDER BY class_name ASC, class_id ASC"
  ).bind(sid, pid).all()).results || [];
  return json(200, { classes: rows.map(personClassView) }, { origin });
}

// ---------- studySchools/{sid}/staff（学校の先生） ----------

export async function handleListSchoolStaff({ env, origin, principal, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  const ctx = createStudyCtx(env, principal);
  const allowed = (await ctx.isSchoolOwner(sid)) || (await ctx.isDeveloper());
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  const rows = (await env.DB.prepare("SELECT school_id, uid, name, code, joined_at FROM study_school_staff WHERE school_id = ? ORDER BY name ASC, uid ASC").bind(sid).all()).results || [];
  return json(200, { staff: rows.map(schoolStaffView) }, { origin });
}

export async function handleGetSchoolStaff({ env, origin, principal, sid, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  if (!isValidUid(uid)) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  const allowed = (await ctx.isDeveloper()) || (await ctx.isSchoolOwner(sid)) || (ctx.adminLogin && uid === ctx.uid);
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  const row = await env.DB.prepare("SELECT school_id, uid, name, code, joined_at FROM study_school_staff WHERE school_id = ? AND uid = ?").bind(sid, uid).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  return json(200, { staff: schoolStaffView(row) }, { origin });
}

export async function handlePatchSchoolStaff({ request, env, origin, principal, sid, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  if (!isValidUid(uid)) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  const row = await env.DB.prepare("SELECT school_id, uid, name, code, joined_at FROM study_school_staff WHERE school_id = ? AND uid = ?").bind(sid, uid).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isSchoolOwner(sid))) return json(403, { error: "forbidden" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["name"])) return invalid(origin, "invalid-field");
  if (!isBoundedString(body.name, 1, STUDY_MAX.name40)) return invalid(origin, "invalid-name");
  await env.DB.prepare("UPDATE study_school_staff SET name = ? WHERE school_id = ? AND uid = ?").bind(body.name.trim(), sid, uid).run();
  const after = await env.DB.prepare("SELECT school_id, uid, name, code, joined_at FROM study_school_staff WHERE school_id = ? AND uid = ?").bind(sid, uid).first();
  return json(200, { staff: schoolStaffView(after) }, { origin });
}

export async function handleDeleteSchoolStaff({ env, origin, principal, sid, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  if (!isValidUid(uid)) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  const allowed = (ctx.adminLogin && uid === ctx.uid) || (await ctx.isSchoolOwner(sid));
  if (!allowed) return json(403, { error: "forbidden" }, { origin });
  const row = await env.DB.prepare("SELECT 1 AS x FROM study_school_staff WHERE school_id = ? AND uid = ?").bind(sid, uid).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  await env.DB.prepare("DELETE FROM study_school_staff WHERE school_id = ? AND uid = ?").bind(sid, uid).run();
  return json(200, { ok: true }, { origin });
}
