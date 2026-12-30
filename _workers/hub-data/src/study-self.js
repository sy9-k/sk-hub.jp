// SK Hub Data（data.sk-hub.jp）— Phase 4-C: SK Study のうち「本人のデータ」（/me/study/*）と参加・コード利用の操作
//
// ・/me/study/* は Firestore ルールの match /accounts/{uid}/studyClasses・studyStaff・studyOrgs・studyRecords（isOwner()）の移植。
//   トークンの uid の行だけを読み書きする（他人の行には経路がない）。
//   ※ 旧ルールの isOwner() は isAdmin() || isOf8() だったが、dual verify が匿名・旧 0F8・unknown を既に拒否するので、
//     認証済みの本人のトークンなら誰でも自分のデータだけを扱える（4-B の /me/account と同じ）。
// ・参加（POST /study/join）は、参加コード → クラス（profiles の結びつけ＋members＋studyClasses の目印）または
//   学校の名簿（people の結びつけ＋studyOrgs の目印）を 1 つの batch で書く（Firestore の writeBatch と同じ）。
//   「まだ誰にも使われていない」は CAS（WHERE claimed_by IS NULL）で守り、負けたら 409。
// ・スタッフコード（総合管理者・先生）の利用（POST /study/staff-codes/:code/redeem）も 1 つの batch（claim + 作成）。
//   Firestore の getAfter(...).data.code == code の同梱検証は「コードを自分が claim できたときだけ作る」条件つき INSERT で表す。
// ・書き込みは RATE_LIMIT を uid ごとに 1 回（study-write:<uid>）。コードの利用・照会は当てずっぽう対策で別のキー
//   （study-join:<uid>・study-redeem:<uid>・study-code:<uid>）。

import { json, readJson, rateLimitKey, isBoundedString } from "./http.js";
import {
  createStudyCtx, dbMissing, isDocId, isValidCode, normalizeCode, linkPid, changesOf, onlyKeys,
  classLinkView, staffLinkView, orgLinkView, recordView, adminView,
  STUDY_MAX, ROLE_TEACHER, ROLE_STUDENT
} from "./study-core.js";

const WRITE_PREFIX = "study-write";

function limited(ctx, origin) {
  return rateLimitKey(ctx.env, `${WRITE_PREFIX}:${ctx.uid}`, origin);
}

function invalid(origin, code) {
  return json(400, { error: code }, { origin });
}

// ---------- /me/study/classes（accounts/{uid}/studyClasses/{cid}） ----------

export async function handleListMyClasses({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  const rows = (await env.DB.prepare(
    "SELECT uid, class_id, name, teacher_name, profile_id, profile_name, joined_at FROM study_class_links WHERE uid = ? ORDER BY joined_at DESC"
  ).bind(ctx.uid).all()).results || [];
  return json(200, { classes: rows.map(classLinkView) }, { origin });
}

export async function handleGetMyClass({ env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const row = await env.DB.prepare(
    "SELECT uid, class_id, name, teacher_name, profile_id, profile_name, joined_at FROM study_class_links WHERE uid = ? AND class_id = ?"
  ).bind(ctx.uid, cid).first();
  return json(200, { class: row ? classLinkView(row) : null }, { origin });
}

// 参加しているクラスの目印を作る・直す（Firestore の create/update。allowed キー: name, teacherName, profileId, profileName）
export async function handlePutMyClass({ request, env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  for (const k of Object.keys(body)) if (!["name", "teacherName", "profileId", "profileName"].includes(k)) return invalid(origin, "invalid-field");
  if (!isBoundedString(body.name, 0, STUDY_MAX.className60)) return invalid(origin, "invalid-name");
  if ("teacherName" in body && !isBoundedString(body.teacherName, 0, STUDY_MAX.teacherName40)) return invalid(origin, "invalid-teacher-name");
  let profileId = null, profileName = null;
  if ("profileId" in body && body.profileId !== null) {
    if (!isBoundedString(body.profileId, 0, 40)) return invalid(origin, "invalid-profile-id");
    profileId = body.profileId;
  }
  if ("profileName" in body && body.profileName !== null) {
    if (!isBoundedString(body.profileName, 0, STUDY_MAX.profileName40)) return invalid(origin, "invalid-profile-name");
    profileName = body.profileName;
  }
  const teacherName = "teacherName" in body ? body.teacherName : "";

  const existing = await env.DB.prepare("SELECT joined_at FROM study_class_links WHERE uid = ? AND class_id = ?").bind(ctx.uid, cid).first();
  if (existing) {
    await env.DB.prepare(
      "UPDATE study_class_links SET name = ?, teacher_name = ?, profile_id = ?, profile_name = ? WHERE uid = ? AND class_id = ?"
    ).bind(body.name, teacherName, profileId, profileName, ctx.uid, cid).run();
    const row = await env.DB.prepare(
      "SELECT uid, class_id, name, teacher_name, profile_id, profile_name, joined_at FROM study_class_links WHERE uid = ? AND class_id = ?"
    ).bind(ctx.uid, cid).first();
    return json(200, { class: classLinkView(row) }, { origin });
  }
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO study_class_links (uid, class_id, name, teacher_name, profile_id, profile_name, joined_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(ctx.uid, cid, body.name, teacherName, profileId, profileName, now).run();
  const row = await env.DB.prepare(
    "SELECT uid, class_id, name, teacher_name, profile_id, profile_name, joined_at FROM study_class_links WHERE uid = ? AND class_id = ?"
  ).bind(ctx.uid, cid).first();
  return json(201, { class: classLinkView(row) }, { origin });
}

// クラスから抜ける（Firestore の leaveClass と同じ 3 つを 1 batch で）:
//   自分の生徒プロファイルがあれば結びつけを外す（claimedBy = null）・members/{uid} を消す・studyClasses/{cid} を消す
export async function handleDeleteMyClass({ env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const link = await env.DB.prepare(
    "SELECT uid, class_id, profile_id FROM study_class_links WHERE uid = ? AND class_id = ?"
  ).bind(ctx.uid, cid).first();
  if (!link) return json(404, { error: "not-found" }, { origin });
  const now = Date.now();
  const stmts = [];
  if (link.profile_id) {
    stmts.push(env.DB.prepare(
      "UPDATE study_class_profiles SET claimed_by = NULL, claimed_at = NULL, updated_at = ? WHERE class_id = ? AND profile_id = ? AND claimed_by = ?"
    ).bind(now, cid, link.profile_id, ctx.uid));
  }
  stmts.push(env.DB.prepare("DELETE FROM study_class_members WHERE class_id = ? AND uid = ?").bind(cid, ctx.uid));
  stmts.push(env.DB.prepare("DELETE FROM study_class_links WHERE uid = ? AND class_id = ?").bind(ctx.uid, cid));
  await env.DB.batch(stmts);
  return json(200, { ok: true }, { origin });
}

// ---------- /me/study/staff（accounts/{uid}/studyStaff/{sid}） ----------

export async function handleListMyStaff({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  const rows = (await env.DB.prepare(
    "SELECT uid, school_id, school_name, joined_at FROM study_staff_links WHERE uid = ? ORDER BY joined_at DESC"
  ).bind(ctx.uid).all()).results || [];
  return json(200, { staff: rows.map(staffLinkView) }, { origin });
}

export async function handleGetMyStaff({ env, origin, principal, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  const ctx = createStudyCtx(env, principal);
  const row = await env.DB.prepare(
    "SELECT uid, school_id, school_name, joined_at FROM study_staff_links WHERE uid = ? AND school_id = ?"
  ).bind(ctx.uid, sid).first();
  return json(200, { staff: row ? staffLinkView(row) : null }, { origin });
}

export async function handlePutMyStaff({ request, env, origin, principal, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  const ctx = createStudyCtx(env, principal);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlySchoolNameKeys(body)) return invalid(origin, "invalid-field");
  if (!isBoundedString(body.schoolName, 0, STUDY_MAX.schoolName60)) return invalid(origin, "invalid-school-name");

  const existing = await env.DB.prepare("SELECT joined_at FROM study_staff_links WHERE uid = ? AND school_id = ?").bind(ctx.uid, sid).first();
  if (existing) {
    await env.DB.prepare("UPDATE study_staff_links SET school_name = ? WHERE uid = ? AND school_id = ?").bind(body.schoolName, ctx.uid, sid).run();
  } else {
    await env.DB.prepare("INSERT INTO study_staff_links (uid, school_id, school_name, joined_at) VALUES (?, ?, ?, ?)")
      .bind(ctx.uid, sid, body.schoolName, Date.now()).run();
  }
  const row = await env.DB.prepare(
    "SELECT uid, school_id, school_name, joined_at FROM study_staff_links WHERE uid = ? AND school_id = ?"
  ).bind(ctx.uid, sid).first();
  return json(existing ? 200 : 201, { staff: staffLinkView(row) }, { origin });
}

function onlySchoolNameKeys(body) {
  for (const k of Object.keys(body)) if (k !== "schoolName") return false;
  return true;
}

export async function handleDeleteMyStaff({ env, origin, principal, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  const ctx = createStudyCtx(env, principal);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const res = await env.DB.prepare("DELETE FROM study_staff_links WHERE uid = ? AND school_id = ?").bind(ctx.uid, sid).run();
  if (changesOf(res) === 0) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}

// ---------- /me/study/orgs（accounts/{uid}/studyOrgs/{sid}） ----------
// 注意: study_org_links に school_name 列は無い（Phase 3-B のスキーマ）。schoolName は応答時に study_schools.name から引く
//   （Firestore は作成時のスナップショットを持っていたが、学校名の正は study_schools。学校が消えていれば ''）。

const ORG_SELECT = "SELECT o.uid, o.school_id, o.person_id, o.role, o.teacher_pid, o.student_pid, o.code, o.joined_at, s.name AS school_name " +
  "FROM study_org_links o LEFT JOIN study_schools s ON s.school_id = o.school_id ";

export async function handleListMyOrgs({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  const rows = (await env.DB.prepare(ORG_SELECT + "WHERE o.uid = ? ORDER BY o.joined_at DESC").bind(ctx.uid).all()).results || [];
  return json(200, { orgs: rows.map((r) => orgLinkView(r, r.school_name)) }, { origin });
}

export async function handleGetMyOrg({ env, origin, principal, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  const ctx = createStudyCtx(env, principal);
  const row = await env.DB.prepare(ORG_SELECT + "WHERE o.uid = ? AND o.school_id = ?").bind(ctx.uid, sid).first();
  return json(200, { org: row ? orgLinkView(row, row.school_name) : null }, { origin });
}

export async function handlePutMyOrg({ request, env, origin, principal, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  const ctx = createStudyCtx(env, principal);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  for (const k of Object.keys(body)) {
    if (!["schoolName", "personId", "role", "teacherPid", "studentPid", "code"].includes(k)) return invalid(origin, "invalid-field");
  }
  if ("schoolName" in body && !isBoundedString(body.schoolName, 0, STUDY_MAX.schoolName60)) return invalid(origin, "invalid-school-name");
  if (!isBoundedString(body.personId, 1, 40)) return invalid(origin, "invalid-person-id");
  if (body.role !== ROLE_STUDENT && body.role !== ROLE_TEACHER) return invalid(origin, "invalid-role");
  let teacherPid = null, studentPid = null, code = null;
  if ("teacherPid" in body && body.teacherPid !== null) {
    if (!isBoundedString(body.teacherPid, 0, 40)) return invalid(origin, "invalid-teacher-pid");
    teacherPid = body.teacherPid;
  }
  if ("studentPid" in body && body.studentPid !== null) {
    if (!isBoundedString(body.studentPid, 0, 40)) return invalid(origin, "invalid-student-pid");
    studentPid = body.studentPid;
  }
  if ("code" in body && body.code !== null) {
    if (!isBoundedString(body.code, 6, 6) || !isValidCode(body.code)) return invalid(origin, "invalid-code");
    code = body.code;
  }

  const existing = await env.DB.prepare("SELECT joined_at FROM study_org_links WHERE uid = ? AND school_id = ?").bind(ctx.uid, sid).first();
  if (existing) {
    await env.DB.prepare(
      "UPDATE study_org_links SET person_id = ?, role = ?, teacher_pid = ?, student_pid = ?, code = ? WHERE uid = ? AND school_id = ?"
    ).bind(body.personId, body.role, teacherPid, studentPid, code, ctx.uid, sid).run();
  } else {
    await env.DB.prepare(
      "INSERT INTO study_org_links (uid, school_id, person_id, role, teacher_pid, student_pid, code, joined_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(ctx.uid, sid, body.personId, body.role, teacherPid, studentPid, code, Date.now()).run();
  }
  const row = await env.DB.prepare(ORG_SELECT + "WHERE o.uid = ? AND o.school_id = ?").bind(ctx.uid, sid).first();
  return json(existing ? 200 : 201, { org: orgLinkView(row, row.school_name) }, { origin });
}

// 学校から抜ける（Firestore の leaveOrg と同じ）: 名簿の本人の結びつけを外し、目印を消す
export async function handleDeleteMyOrg({ env, origin, principal, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(sid, 40)) return invalid(origin, "invalid-school-id");
  const ctx = createStudyCtx(env, principal);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const link = await env.DB.prepare("SELECT uid, school_id, person_id FROM study_org_links WHERE uid = ? AND school_id = ?").bind(ctx.uid, sid).first();
  if (!link) return json(404, { error: "not-found" }, { origin });
  const now = Date.now();
  const stmts = [];
  if (link.person_id) {
    stmts.push(env.DB.prepare(
      "UPDATE study_people SET claimed_by = NULL, claimed_at = NULL, updated_at = ? WHERE school_id = ? AND person_id = ? AND claimed_by = ?"
    ).bind(now, sid, link.person_id, ctx.uid));
  }
  stmts.push(env.DB.prepare("DELETE FROM study_org_links WHERE uid = ? AND school_id = ?").bind(ctx.uid, sid));
  await env.DB.batch(stmts);
  return json(200, { ok: true }, { origin });
}

// ---------- /me/study/records/:ctx（accounts/{uid}/studyRecords/{ctx}） ----------
// progress・days・tests はアプリが JSON.parse する「文字列」。API は文字列のまま保存・返す（上限は UTF-8 バイト数）

export async function handleGetMyRecord({ env, origin, principal, ctxName }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(ctxName, STUDY_MAX.ctx60)) return invalid(origin, "invalid-ctx");
  const ctx = createStudyCtx(env, principal);
  const row = await env.DB.prepare(
    "SELECT uid, ctx, progress, days, tests, updated_at FROM study_records WHERE uid = ? AND ctx = ?"
  ).bind(ctx.uid, ctxName).first();
  return json(200, { record: recordView(row) }, { origin });
}

export async function handlePutMyRecord({ request, env, origin, principal, ctxName }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(ctxName, STUDY_MAX.ctx60)) return invalid(origin, "invalid-ctx");
  const ctx = createStudyCtx(env, principal);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 900 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  for (const k of Object.keys(body)) if (!["progress", "days", "tests"].includes(k)) return invalid(origin, "invalid-field");
  if (!isBoundedString(body.progress, 0, STUDY_MAX.recordProgress)) return invalid(origin, "invalid-progress");
  if (!isBoundedString(body.days, 0, STUDY_MAX.recordDays)) return invalid(origin, "invalid-days");
  if (!isBoundedString(body.tests, 0, STUDY_MAX.recordTests)) return invalid(origin, "invalid-tests");

  const existing = await env.DB.prepare("SELECT 1 AS x FROM study_records WHERE uid = ? AND ctx = ?").bind(ctx.uid, ctxName).first();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO study_records (uid, ctx, progress, days, tests, updated_at) VALUES (?, ?, ?, ?, ?, ?) " +
    "ON CONFLICT(uid, ctx) DO UPDATE SET progress = excluded.progress, days = excluded.days, tests = excluded.tests, updated_at = excluded.updated_at"
  ).bind(ctx.uid, ctxName, body.progress, body.days, body.tests, now).run();
  const row = await env.DB.prepare(
    "SELECT uid, ctx, progress, days, tests, updated_at FROM study_records WHERE uid = ? AND ctx = ?"
  ).bind(ctx.uid, ctxName).first();
  return json(existing ? 200 : 201, { record: recordView(row) }, { origin });
}

export async function handleDeleteMyRecord({ env, origin, principal, ctxName }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(ctxName, STUDY_MAX.ctx60)) return invalid(origin, "invalid-ctx");
  const ctx = createStudyCtx(env, principal);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const res = await env.DB.prepare("DELETE FROM study_records WHERE uid = ? AND ctx = ?").bind(ctx.uid, ctxName).run();
  if (changesOf(res) === 0) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}

// ---------- POST /study/join（参加コードでクラス・学校の名簿に入る） ----------

export async function handleJoinStudy({ request, env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  // 当てずっぽう対策: uid ごとに制限（study-join:<uid>）
  const blocked = await rateLimitKey(env, `study-join:${ctx.uid}`, origin);
  if (blocked) return blocked;

  if (!(await ctx.studyUser())) return json(403, { error: (await ctx.invited()) ? "no-account" : "not-invited" }, { origin });
  if (!(await ctx.studyConnected())) return json(403, { error: "not-connected" }, { origin });

  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["code"])) return invalid(origin, "invalid-field");
  const code = normalizeCode(body.code);
  if (!isValidCode(code)) return invalid(origin, "invalid-code");

  const jc = await env.DB.prepare(
    "SELECT code, owner_uid, class_id, class_name, teacher_name, profile_id, profile_name, school_id, person_id, person_name, role, school_name, created_at FROM study_join_codes WHERE code = ?"
  ).bind(code).first();
  if (!jc) return json(404, { error: "not-found" }, { origin });

  const now = Date.now();

  if (jc.class_id) {
    // クラス参加: 専用コード（profileId 必须有）→ プロファイルの結びつけ・members/{uid}・studyClasses/{cid}
    if (!jc.profile_id) return invalid(origin, "bad-code");
    const cls = await ctx.classRow(jc.class_id);
    if (!cls) return json(404, { error: "not-found" }, { origin });
    if (Number(cls.open) !== 1) return json(403, { error: "closed" }, { origin });
    const prof = await env.DB.prepare(
      "SELECT class_id, profile_id, name, claimed_by FROM study_class_profiles WHERE class_id = ? AND profile_id = ?"
    ).bind(jc.class_id, jc.profile_id).first();
    if (!prof) return json(404, { error: "not-found" }, { origin });
    if (prof.claimed_by) return json(409, { error: "claimed" }, { origin });
    const member = await env.DB.prepare("SELECT 1 AS x FROM study_class_members WHERE class_id = ? AND uid = ?").bind(jc.class_id, ctx.uid).first();
    if (member) return json(409, { error: "already-member" }, { origin });

    const stmts = [
      // 1. プロファイルを自分に結びつける（まだ誰にも使われていなくて、自分がまだ member でないときだけ）
      env.DB.prepare(
        "UPDATE study_class_profiles SET claimed_by = ?, claimed_at = ?, updated_at = ? " +
        "WHERE class_id = ? AND profile_id = ? AND claimed_by IS NULL " +
        "AND NOT EXISTS (SELECT 1 FROM study_class_members WHERE class_id = ? AND uid = ?)"
      ).bind(ctx.uid, now, now, jc.class_id, jc.profile_id, jc.class_id, ctx.uid),
      // 2. members/{uid}（結びつけに成功したときだけ）
      env.DB.prepare(
        "INSERT INTO study_class_members (class_id, uid, name, code, profile_id, joined_at) " +
        "SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM study_class_profiles WHERE class_id = ? AND profile_id = ? AND claimed_by = ?)"
      ).bind(jc.class_id, ctx.uid, prof.name, code, jc.profile_id, now, jc.class_id, jc.profile_id, ctx.uid),
      // 3. accounts/{uid}/studyClasses/{cid} の目印
      env.DB.prepare(
        "INSERT INTO study_class_links (uid, class_id, name, teacher_name, profile_id, profile_name, joined_at) " +
        "SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM study_class_profiles WHERE class_id = ? AND profile_id = ? AND claimed_by = ?) " +
        "ON CONFLICT(uid, class_id) DO UPDATE SET name = excluded.name, teacher_name = excluded.teacher_name, " +
        "profile_id = excluded.profile_id, profile_name = excluded.profile_name, joined_at = excluded.joined_at"
      ).bind(ctx.uid, jc.class_id, cls.name, cls.teacher_name || "", jc.profile_id, prof.name, now, jc.class_id, jc.profile_id, ctx.uid)
    ];
    const results = await env.DB.batch(stmts);
    if (changesOf(results[0]) === 0) return json(409, { error: "claimed" }, { origin });
    return json(200, { ok: true, kind: "class", classId: jc.class_id, profileId: jc.profile_id, profileName: prof.name }, { origin });
  }

  if (jc.school_id && jc.person_id) {
    // 学校の名簿に入る: people の結びつけ（claimedBy）と studyOrgs の目印（同じ学校の別の役割は残す）
    const person = await ctx.person(jc.school_id, jc.person_id);
    if (!person) return json(404, { error: "not-found" }, { origin });
    if (person.claimed_by) return json(409, { error: "claimed" }, { origin });
    if ((person.status || "active") !== "active") return json(403, { error: "suspended" }, { origin });
    const role = jc.role === ROLE_TEACHER ? ROLE_TEACHER : ROLE_STUDENT;
    const prev = await ctx.orgLink(jc.school_id);
    const other = role === ROLE_TEACHER ? ROLE_STUDENT : ROLE_TEACHER;
    const prevOther = prev ? linkPid(prev, other) : "";
    const teacherPid = role === ROLE_TEACHER ? jc.person_id : (prevOther || null);
    const studentPid = role === ROLE_STUDENT ? jc.person_id : (prevOther || null);

    const stmts = [
      env.DB.prepare(
        "UPDATE study_people SET claimed_by = ?, claimed_at = ?, updated_at = ? " +
        "WHERE school_id = ? AND person_id = ? AND claimed_by IS NULL AND status = 'active'"
      ).bind(ctx.uid, now, now, jc.school_id, jc.person_id),
      env.DB.prepare(
        "INSERT INTO study_org_links (uid, school_id, person_id, role, teacher_pid, student_pid, code, joined_at) " +
        "SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM study_people WHERE school_id = ? AND person_id = ? AND claimed_by = ?) " +
        "ON CONFLICT(uid, school_id) DO UPDATE SET person_id = excluded.person_id, role = excluded.role, " +
        "teacher_pid = excluded.teacher_pid, student_pid = excluded.student_pid, code = excluded.code, joined_at = excluded.joined_at"
      ).bind(ctx.uid, jc.school_id, jc.person_id, role, teacherPid, studentPid, code, now, jc.school_id, jc.person_id, ctx.uid)
    ];
    const results = await env.DB.batch(stmts);
    if (changesOf(results[0]) === 0) return json(409, { error: "claimed" }, { origin });
    return json(200, { ok: true, kind: "org", schoolId: jc.school_id, personId: jc.person_id, role }, { origin });
  }

  return json(404, { error: "not-found" }, { origin });
}

// ---------- POST /study/staff-codes/:code/redeem（先生・総合管理者のコードを使う） ----------

export async function handleRedeemStaffCode({ request, env, origin, principal, code: rawCode }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  const blocked = await rateLimitKey(env, `study-redeem:${ctx.uid}`, origin);
  if (blocked) return blocked;

  if (!(await ctx.studyUser())) return json(403, { error: (await ctx.invited()) ? "no-account" : "not-invited" }, { origin });
  if (!(await ctx.studyConnected())) return json(403, { error: "not-connected" }, { origin });

  const code = normalizeCode(rawCode);
  if (!isValidCode(code)) return invalid(origin, "invalid-code");

  const sc = await env.DB.prepare(
    "SELECT code, role, school_id, school_name, name, owner_uid, claimed_by, claimed_at, created_at FROM study_staff_codes WHERE code = ?"
  ).bind(code).first();
  if (!sc) return json(404, { error: "not-found" }, { origin });
  if (sc.claimed_by) return json(409, { error: "claimed" }, { origin });

  const now = Date.now();

  if (sc.role === "admin") {
    const have = await env.DB.prepare("SELECT 1 AS x FROM study_admins WHERE uid = ?").bind(ctx.uid).first();
    if (have) return json(409, { error: "already-exists" }, { origin });
    const stmts = [
      env.DB.prepare("UPDATE study_staff_codes SET claimed_by = ?, claimed_at = ? WHERE code = ? AND claimed_by IS NULL").bind(ctx.uid, now, code),
      env.DB.prepare(
        "INSERT INTO study_admins (uid, name, org, code, created_at) " +
        "SELECT ?, ?, '', ?, ? WHERE EXISTS (SELECT 1 FROM study_staff_codes WHERE code = ? AND claimed_by = ?) " +
        "AND NOT EXISTS (SELECT 1 FROM study_admins WHERE uid = ?)"
      ).bind(ctx.uid, sc.name, code, now, code, ctx.uid, ctx.uid)
    ];
    const results = await env.DB.batch(stmts);
    if (changesOf(results[0]) === 0) return json(409, { error: "claimed" }, { origin });
    if (changesOf(results[1]) === 0) return json(409, { error: "already-exists" }, { origin });
    const row = await env.DB.prepare("SELECT uid, name, org, code, created_at FROM study_admins WHERE uid = ?").bind(ctx.uid).first();
    return json(200, { ok: true, role: "admin", admin: adminView(row) }, { origin });
  }

  // teacher: 学校に先生として入る（studyTeachers がなければ作り、staff 名簿と accounts の studyStaff の目印を作る）
  if (!sc.school_id) return json(500, { error: "server" }, { origin });
  const school = await ctx.school(sc.school_id);
  if (!school) return json(404, { error: "not-found" }, { origin });
  const alreadyStaff = await env.DB.prepare("SELECT 1 AS x FROM study_school_staff WHERE school_id = ? AND uid = ?").bind(sc.school_id, ctx.uid).first();
  if (alreadyStaff) return json(409, { error: "already-exists" }, { origin });

  const stmts = [
    env.DB.prepare("UPDATE study_staff_codes SET claimed_by = ?, claimed_at = ? WHERE code = ? AND claimed_by IS NULL").bind(ctx.uid, now, code),
    env.DB.prepare(
      "INSERT INTO study_teachers (uid, name, org, approved_at, approved_by, code) " +
      "SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM study_staff_codes WHERE code = ? AND claimed_by = ?) " +
      "AND NOT EXISTS (SELECT 1 FROM study_teachers WHERE uid = ?)"
    ).bind(ctx.uid, sc.name, sc.school_name || "", now, ctx.uid, code, code, ctx.uid, ctx.uid),
    env.DB.prepare(
      "INSERT INTO study_school_staff (school_id, uid, name, code, joined_at) " +
      "SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM study_staff_codes WHERE code = ? AND claimed_by = ?)"
    ).bind(sc.school_id, ctx.uid, sc.name, code, now, code, ctx.uid),
    env.DB.prepare(
      "INSERT INTO study_staff_links (uid, school_id, school_name, joined_at) " +
      "SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM study_staff_codes WHERE code = ? AND claimed_by = ?) " +
      "ON CONFLICT(uid, school_id) DO UPDATE SET school_name = excluded.school_name, joined_at = excluded.joined_at"
    ).bind(ctx.uid, sc.school_id, sc.school_name || "", now, code, ctx.uid)
  ];
  const results = await env.DB.batch(stmts);
  if (changesOf(results[0]) === 0) return json(409, { error: "claimed" }, { origin });
  if (changesOf(results[2]) === 0) return json(409, { error: "already-exists" }, { origin });
  return json(200, { ok: true, role: "teacher", schoolId: sc.school_id, schoolName: sc.school_name || "" }, { origin });
}

