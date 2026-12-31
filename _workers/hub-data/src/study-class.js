// SK Hub Data（data.sk-hub.jp）— Phase 4-C: SK Study のクラス（studyClasses とその配下）の API
//
// ・studyClasses・studyClassTeachers・studyClassEnrollments・studyClassMembers・studyClassProfiles・
//   studyAnnouncements・studyAssignments・studySubmissions・studyGrades
// ・認可は Firestore ルールの関数（isClassTeacher / isClassLegacyOwner / isClassOwner / isClassManager /
//   canSeeClass / isClassMember / ownsSlot）を study-core.js の ctx で判定する。
// ・クラス・配信の作成や削除、コード再発行など複数の行が変わる操作は D1 の batch でまとめる。
// ・配信の set / test / print の形と上限（words 1,000・test.count 1〜100・format 3 種・print.html 1,000,000 バイト・
//   minutes 0〜600・submissions.data 200,000 バイト・grades.marks 20,000 バイト）は Firestore ルールと同じ。
// ・pct（正答率）は total が 0 なら 0、それ以外は Math.round(ok / total * 100)（study/cloud.js の submit・saveGrade と同じ）。
// ・時刻（createdAt・updatedAt・addedAt・submittedAt・gradedAt）はすべてサーバ時刻。クライアントからは受け取らない。

import { json, readJson, rateLimitKey, isBoundedString } from "./http.js";
import {
  createStudyCtx, dbMissing, isDocId, newId, newCode, onlyKeys, changesOf, isUniqueError, isFiniteNumber, multiRowInsertStatements,
  classView, classTeacherView, enrollmentView, memberView, profileView, announcementView,
  assignmentView, submissionView, gradeView,
  STUDY_MAX, ASSIGNMENT_KINDS, TEST_FORMATS, ROLE_TEACHER, ROLE_STUDENT
} from "./study-core.js";

const WRITE_PREFIX = "study-write";

function limited(ctx, origin) {
  return rateLimitKey(ctx.env, `${WRITE_PREFIX}:${ctx.uid}`, origin);
}
function invalid(origin, code) {
  return json(400, { error: code }, { origin });
}
function forbidden(origin) {
  return json(403, { error: "forbidden" }, { origin });
}

const CLASS_COLS = "class_id, owner_uid, name, teacher_name, school_id, school_name, org_model, join_code, open, created_at, updated_at";

function freshClass(db, cid) {
  return db.prepare(`SELECT ${CLASS_COLS} FROM study_classes WHERE class_id = ?`).bind(cid).first();
}

async function pickClassId(db) {
  for (let i = 0; i < 5; i++) {
    const id = newId();
    const hit = await db.prepare("SELECT 1 AS x FROM study_classes WHERE class_id = ?").bind(id).first();
    if (!hit) return id;
  }
  return newId();
}
async function pickCode(db, table, column, localUsed = null) {
  for (let i = 0; i < 12; i++) {
    const code = newCode();
    if (localUsed && localUsed.has(code)) continue;
    const hit = await db.prepare(`SELECT 1 AS x FROM ${table} WHERE ${column} = ?`).bind(code).first();
    if (!hit) return code;
  }
  return newCode();
}

// ---------- studyClasses ----------

// クラスの一覧: ?schoolId= なら総合管理者が自分の学校のクラス／そうでなければ先生が自分のクラス
export async function handleListClasses({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  const schoolId = url.searchParams.get("schoolId");
  let rows;
  if (schoolId) {
    if (!isDocId(schoolId, 40)) return invalid(origin, "invalid-school-id");
    if (!(await ctx.isStudyAdmin()) || !(await ctx.isSchoolOwner(schoolId))) return forbidden(origin);
    rows = (await env.DB.prepare(`SELECT ${CLASS_COLS} FROM study_classes WHERE school_id = ? ORDER BY created_at DESC, class_id ASC`).bind(schoolId).all()).results || [];
  } else {
    if (!(await ctx.isTeacher())) return forbidden(origin);
    rows = (await env.DB.prepare(`SELECT ${CLASS_COLS} FROM study_classes WHERE owner_uid = ? ORDER BY created_at DESC, class_id ASC`).bind(ctx.uid).all()).results || [];
  }
  return json(200, { classes: rows.map(classView) }, { origin });
}

// クラスを作る。
//   ・従来のクラス: { name, teacherName?, schoolId } … isTeacher() && isSchoolStaff(schoolId)。参加コードを作る
//   ・組織モデルのクラス: { name, schoolId, orgModel: true, teacherName? } … isSchoolOwner(schoolId) か、学校の先生（org の先生）
//      学校の先生が作るときは、自分を担任（teachers/{pid}）と名簿の classes/{cid} に同じ batch で入れる
export async function handleCreateClass({ request, env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ctx = createStudyCtx(env, principal);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["name", "teacherName", "schoolId", "orgModel"])) return invalid(origin, "invalid-field");
  if (!isBoundedString(body.name, 1, STUDY_MAX.className60)) return invalid(origin, "invalid-name");
  const name = body.name.trim();
  if (!isBoundedString(name, 1, STUDY_MAX.className60)) return invalid(origin, "invalid-name");
  let teacherName = "teacherName" in body ? body.teacherName : "";
  if (!isBoundedString(teacherName, 0, STUDY_MAX.teacherName40)) return invalid(origin, "invalid-teacher-name");
  if (!isDocId(body.schoolId, 40)) return invalid(origin, "invalid-school-id");
  const sid = body.schoolId;
  if ("orgModel" in body && typeof body.orgModel !== "boolean") return invalid(origin, "invalid-org-model");
  const orgModel = body.orgModel === true;

  const school = await ctx.school(sid);
  const now = Date.now();
  const cid = await pickClassId(env.DB);

  if (orgModel) {
    // 組織モデル: 学校の総合管理者、またはその学校の先生（名簿の teacher で結びついている人）
    const owner = await ctx.isSchoolOwner(sid);
    let myTeacherPid = "";
    if (!owner) {
      myTeacherPid = await ctx.myPid(sid, ROLE_TEACHER);
      if (!myTeacherPid || !(await ctx.isOrgMemberAs(sid, myTeacherPid, ROLE_TEACHER))) return forbidden(origin);
      if (!school) return json(404, { error: "not-found" }, { origin });
      const p = await ctx.person(sid, myTeacherPid);
      if (!teacherName && p) teacherName = String(p.name).slice(0, 40);
    }
    const schoolName = school ? String(school.name).slice(0, 60) : "";
    const stmts = [
      env.DB.prepare(
        "INSERT INTO study_classes (class_id, owner_uid, name, teacher_name, school_id, school_name, org_model, join_code, open, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, NULL, NULL, ?, ?)"
      ).bind(cid, ctx.uid, name, teacherName, sid, schoolName, now, now)
    ];
    if (myTeacherPid) {
      const p = await ctx.person(sid, myTeacherPid);
      stmts.push(env.DB.prepare(
        "INSERT INTO study_class_teachers (class_id, pid, person_id, name, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(cid, myTeacherPid, myTeacherPid, String((p && p.name) || teacherName).slice(0, 40), ctx.uid, now));
      stmts.push(env.DB.prepare(
        "INSERT INTO study_people_classes (school_id, person_id, class_id, class_name, role, added_at) VALUES (?, ?, ?, ?, 'teacher', ?)"
      ).bind(sid, myTeacherPid, cid, name, now));
    }
    await env.DB.batch(stmts);
    const row = await env.DB.prepare(`SELECT ${CLASS_COLS} FROM study_classes WHERE class_id = ?`).bind(cid).first();
    return json(201, { class: classView(row) }, { origin });
  }

  // 従来のクラス: 承認された先生で、その学校の先生名簿に入っていること
  if (!(await ctx.isTeacher())) return forbidden(origin);
  if (!(await ctx.isSchoolStaff(sid))) return forbidden(origin);

  const code = await pickCode(env.DB, "study_join_codes", "code");
  try {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO study_classes (class_id, owner_uid, name, teacher_name, school_id, school_name, org_model, join_code, open, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, 1, ?, ?)"
      ).bind(cid, ctx.uid, name, teacherName, sid, code, now, now),
      env.DB.prepare(
        "INSERT INTO study_join_codes (code, owner_uid, class_id, class_name, teacher_name, profile_id, profile_name, school_id, person_id, person_name, role, school_name, created_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?)"
      ).bind(code, ctx.uid, cid, name, teacherName, now)
    ]);
  } catch (e) {
    if (isUniqueError(e)) return json(409, { error: "conflict" }, { origin });
    throw e;
  }
  const row = await env.DB.prepare(`SELECT ${CLASS_COLS} FROM study_classes WHERE class_id = ?`).bind(cid).first();
  return json(201, { class: classView(row) }, { origin });
}

export async function handleGetClass({ env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const row = await ctx.classRow(cid);
  if (!row) return json(404, { error: "not-found" }, { origin });
  // 読める人: 開発者・クラスを見られる人（canSeeClass = isClassOwner || isClassSchoolOwner。
  // 従来クラスの持ち主は isClassLegacyOwner なので、学校スタッフでなくなれば外れる）・メンバーだけ。
  // 「isTeacher() かつ ownerUid が自分」だけで読める余分な分岐は置かない（学校スタッフ必須の isClassLegacyOwner を迂回できてしまう）。
  const allowed = (await ctx.isDeveloper()) || (await ctx.canSeeClass(cid)) || (await ctx.isClassMember(cid));
  if (!allowed) return forbidden(origin);
  return json(200, { class: classView(row) }, { origin });
}

// クラスの更新。
//   ・orgModel の切り替え（総合管理者）: { orgModel, open?, schoolName? }（affectedKeys はこれだけ）
//   ・組織モデルのクラス（総合管理者・担任）: { name?, teacherName?, open?, schoolName? }
//   ・従来のクラス（持ち主の先生）: { name?, teacherName?, open? }（参加コードは POST .../join-code）
export async function handlePatchClass({ request, env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const row = await ctx.classRow(cid);
  if (!row) return json(404, { error: "not-found" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  const keys = Object.keys(body);
  if (!keys.length) return invalid(origin, "no-fields");
  const now = Date.now();

  if ("orgModel" in body) {
    // 従来のクラス → 組織モデルの切り替え（または戻す）。総合管理者（その学校の持ち主）だけ
    if (!(await ctx.isClassSchoolOwner(cid))) return forbidden(origin);
    if (!onlyKeys(body, ["orgModel", "open", "schoolName"])) return invalid(origin, "invalid-field");
    if (typeof body.orgModel !== "boolean") return invalid(origin, "invalid-org-model");
    if ("open" in body && typeof body.open !== "boolean") return invalid(origin, "invalid-open");
    if ("schoolName" in body && !isBoundedString(body.schoolName, 0, STUDY_MAX.schoolName60)) return invalid(origin, "invalid-school-name");
    const open = "open" in body ? (body.open ? 1 : 0) : row.open;
    const schoolName = "schoolName" in body ? body.schoolName : row.school_name;
    await env.DB.prepare("UPDATE study_classes SET org_model = ?, open = ?, school_name = ?, updated_at = ? WHERE class_id = ?")
      .bind(body.orgModel ? 1 : 0, open, schoolName, now, cid).run();
    const after = await freshClass(env.DB, cid);
    return json(200, { class: classView(after) }, { origin });
  }

  if (Number(row.org_model) === 1) {
    if (!(await ctx.isClassManager(cid))) return forbidden(origin);
    if (!onlyKeys(body, ["name", "teacherName", "open", "schoolName"])) return invalid(origin, "invalid-field");
    if ("name" in body && !isBoundedString(body.name, 1, STUDY_MAX.className60)) return invalid(origin, "invalid-name");
    if ("teacherName" in body && !isBoundedString(body.teacherName, 0, STUDY_MAX.teacherName40)) return invalid(origin, "invalid-teacher-name");
    if ("open" in body && typeof body.open !== "boolean") return invalid(origin, "invalid-open");
    if ("schoolName" in body && !isBoundedString(body.schoolName, 0, STUDY_MAX.schoolName60)) return invalid(origin, "invalid-school-name");
    const name = "name" in body ? body.name.trim() : row.name;
    if (!isBoundedString(name, 1, STUDY_MAX.className60)) return invalid(origin, "invalid-name");
    await env.DB.prepare("UPDATE study_classes SET name = ?, teacher_name = ?, open = ?, school_name = ?, updated_at = ? WHERE class_id = ?")
      .bind(name, "teacherName" in body ? body.teacherName : row.teacher_name,
        "open" in body ? (body.open ? 1 : 0) : row.open,
        "schoolName" in body ? body.schoolName : row.school_name, now, cid).run();
    const after = await freshClass(env.DB, cid);
    return json(200, { class: classView(after) }, { origin });
  }

  // 従来のクラス
  if (!(await ctx.isClassLegacyOwner(cid))) return forbidden(origin);
  if (!onlyKeys(body, ["name", "teacherName", "open"])) return invalid(origin, "invalid-field");
  if ("name" in body && !isBoundedString(body.name, 1, STUDY_MAX.className60)) return invalid(origin, "invalid-name");
  if ("teacherName" in body && !isBoundedString(body.teacherName, 0, STUDY_MAX.teacherName40)) return invalid(origin, "invalid-teacher-name");
  if ("open" in body && typeof body.open !== "boolean") return invalid(origin, "invalid-open");
  const name = "name" in body ? body.name.trim() : row.name;
  if (!isBoundedString(name, 1, STUDY_MAX.className60)) return invalid(origin, "invalid-name");
  await env.DB.prepare("UPDATE study_classes SET name = ?, teacher_name = ?, open = ?, updated_at = ? WHERE class_id = ?")
    .bind(name, "teacherName" in body ? body.teacherName : row.teacher_name,
      "open" in body ? (body.open ? 1 : 0) : row.open, now, cid).run();
  const after = await freshClass(env.DB, cid);
  return json(200, { class: classView(after) }, { origin });
}

// クラスを消す（配下の配信・提出・採点・お知らせ・在籍・担任・プロファイル・参加コードも一緒に消す）
export async function handleDeleteClass({ env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const row = await ctx.classRow(cid);
  if (!row) return json(404, { error: "not-found" }, { origin });
  const org = Number(row.org_model) === 1;
  if (org) {
    if (!(await ctx.isClassManager(cid))) return forbidden(origin);
  } else {
    if (!(await ctx.isClassLegacyOwner(cid))) return forbidden(origin);
  }
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const stmts = [
    env.DB.prepare("DELETE FROM study_submissions WHERE class_id = ?").bind(cid),
    env.DB.prepare("DELETE FROM study_grades WHERE class_id = ?").bind(cid),
    env.DB.prepare("DELETE FROM study_assignments WHERE class_id = ?").bind(cid),
    env.DB.prepare("DELETE FROM study_announcements WHERE class_id = ?").bind(cid)
  ];
  if (org) {
    stmts.push(env.DB.prepare("DELETE FROM study_people_classes WHERE class_id = ? AND school_id = ?").bind(cid, row.school_id || ""));
    stmts.push(env.DB.prepare("DELETE FROM study_class_teachers WHERE class_id = ?").bind(cid));
    stmts.push(env.DB.prepare("DELETE FROM study_class_enrollments WHERE class_id = ?").bind(cid));
  } else {
    stmts.push(env.DB.prepare("DELETE FROM study_class_members WHERE class_id = ?").bind(cid));
    stmts.push(env.DB.prepare("DELETE FROM study_class_profiles WHERE class_id = ?").bind(cid));
    stmts.push(env.DB.prepare("DELETE FROM study_join_codes WHERE class_id = ?").bind(cid));
  }
  stmts.push(env.DB.prepare("DELETE FROM study_classes WHERE class_id = ?").bind(cid));
  await env.DB.batch(stmts);
  return json(200, { ok: true }, { origin });
}

// 従来のクラスの参加コードを作り直す（前のコードは消す）
export async function handleRenewClassCode({ env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const row = await ctx.classRow(cid);
  if (!row) return json(404, { error: "not-found" }, { origin });
  if (Number(row.org_model) === 1) return invalid(origin, "org-class");
  if (!(await ctx.isClassLegacyOwner(cid))) return forbidden(origin);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const code = await pickCode(env.DB, "study_join_codes", "code");
  const now = Date.now();
  const stmts = [
    env.DB.prepare("UPDATE study_classes SET join_code = ?, updated_at = ? WHERE class_id = ?").bind(code, now, cid),
    env.DB.prepare(
      "INSERT INTO study_join_codes (code, owner_uid, class_id, class_name, teacher_name, profile_id, profile_name, school_id, person_id, person_name, role, school_name, created_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?)"
    ).bind(code, ctx.uid, cid, row.name, row.teacher_name || "", now)
  ];
  if (row.join_code && row.join_code !== code) {
    stmts.push(env.DB.prepare("DELETE FROM study_join_codes WHERE code = ? AND class_id = ?").bind(row.join_code, cid));
  }
  await env.DB.batch(stmts);
  return json(200, { joinCode: code }, { origin });
}

// ---------- studyClasses/{cid}/members（従来の参加の仕方の生徒） ----------

export async function handleListClassMembers({ env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.canSeeClass(cid))) return forbidden(origin);
  const rows = (await env.DB.prepare(
    "SELECT class_id, uid, name, code, profile_id, joined_at FROM study_class_members WHERE class_id = ? ORDER BY name ASC, uid ASC"
  ).bind(cid).all()).results || [];
  return json(200, { members: rows.map(memberView) }, { origin });
}

export async function handleGetClassMember({ env, origin, principal, cid, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (typeof uid !== "string" || !uid || uid.length > 128) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  const allowed = (ctx.adminLogin && uid === ctx.uid) || (await ctx.canSeeClass(cid));
  if (!allowed) return forbidden(origin);
  const row = await env.DB.prepare(
    "SELECT class_id, uid, name, code, profile_id, joined_at FROM study_class_members WHERE class_id = ? AND uid = ?"
  ).bind(cid, uid).first();
  return json(200, { member: row ? memberView(row) : null }, { origin });
}

// 生徒を外す（本人か、クラスの持ち主）。クラスから抜ける一連の操作は DELETE /me/study/classes/:cid
export async function handleDeleteClassMember({ env, origin, principal, cid, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (typeof uid !== "string" || !uid || uid.length > 128) return invalid(origin, "invalid-uid");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  const allowed = (ctx.adminLogin && uid === ctx.uid) || (await ctx.isClassOwner(cid));
  if (!allowed) return forbidden(origin);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const res = await env.DB.prepare("DELETE FROM study_class_members WHERE class_id = ? AND uid = ?").bind(cid, uid).run();
  if (changesOf(res) === 0) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}

// ---------- studyClasses/{cid}/profiles（生徒プロファイルと専用コード） ----------

export async function handleListClassProfiles({ env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.canSeeClass(cid))) return forbidden(origin);
  const rows = (await env.DB.prepare(
    "SELECT class_id, profile_id, name, code, claimed_by, claimed_at, created_at, updated_at FROM study_class_profiles WHERE class_id = ? ORDER BY created_at ASC, name ASC, profile_id ASC"
  ).bind(cid).all()).results || [];
  return json(200, { profiles: rows.map(profileView) }, { origin });
}

export async function handleGetClassProfile({ env, origin, principal, cid, pid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(pid, 40)) return invalid(origin, "invalid-profile-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  const row = await env.DB.prepare(
    "SELECT class_id, profile_id, name, code, claimed_by, claimed_at, created_at, updated_at FROM study_class_profiles WHERE class_id = ? AND profile_id = ?"
  ).bind(cid, pid).first();
  const allowed = (await ctx.canSeeClass(cid)) || (ctx.adminLogin && row && row.claimed_by === ctx.uid);
  if (!allowed) return forbidden(origin);
  return json(200, { profile: profileView(row) }, { origin });
}

// 名簿から生徒プロファイルをまとめて作る（{ names: [...] }）。プロファイルと参加コードを 1 つずつ作る
export async function handleCreateClassProfiles({ request, env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassOwner(cid)) || !(await ctx.isTeacher())) return forbidden(origin);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 32 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  let names;
  if (Array.isArray(body.names)) {
    if (!onlyKeys(body, ["names"])) return invalid(origin, "invalid-field");
    if (body.names.length < 1 || body.names.length > 150) return invalid(origin, "invalid-names");
    names = body.names;
  } else if ("name" in body) {
    if (!onlyKeys(body, ["name"])) return invalid(origin, "invalid-field");
    names = [body.name];
  } else {
    return invalid(origin, "invalid-names");
  }
  const list = [];
  const seen = new Set();
  for (const raw of names) {
    if (typeof raw !== "string") return invalid(origin, "invalid-names");
    const n = raw.trim();
    if (!isBoundedString(n, 1, STUDY_MAX.profileName40)) return invalid(origin, "invalid-names");
    if (seen.has(n)) continue;
    seen.add(n);
    list.push(n);
  }
  const now = Date.now();
  // レビュー High #6: 以前は 25 人ごとに別々の env.DB.batch に分けていたため、途中のグループで失敗すると
  //   先のグループのプロファイルだけが残った（部分作成）。全員分の INSERT を多行 INSERT（1 文 100 パラメータ以内）に
  //   まとめ、1 つの env.DB.batch で渡す。D1 の batch は 1 トランザクションなので、失敗すれば 1 人も残らない。
  //   コードは先に全部決めて（DB と今回の分の重複を除く）、それから 1 回だけ書き込む。
  const items = [];
  const used = new Set();
  for (const name of list) {
    const pid = newId();
    const code = await pickCode(env.DB, "study_join_codes", "code", used);
    used.add(code);
    items.push({ id: pid, name, code });
  }
  const stmts = [
    ...multiRowInsertStatements(env.DB, "study_class_profiles",
      ["class_id", "profile_id", "name", "code", "claimed_by", "claimed_at", "created_at", "updated_at"],
      items.map((it) => [cid, it.id, it.name, it.code, null, null, now, now])),
    ...multiRowInsertStatements(env.DB, "study_join_codes",
      ["code", "owner_uid", "class_id", "class_name", "teacher_name", "profile_id", "profile_name", "school_id", "person_id", "person_name", "role", "school_name", "created_at"],
      items.map((it) => [it.code, ctx.uid, cid, cls.name, cls.teacher_name || "", it.id, it.name, null, null, null, null, null, now]))
  ];
  try {
    await env.DB.batch(stmts);
  } catch (e) {
    if (isUniqueError(e)) return json(409, { error: "conflict" }, { origin });
    throw e;
  }
  const made = items;
  return json(201, { profiles: made.map((x) => ({ id: x.id, name: x.name, code: x.code })) }, { origin });
}

// 名前を変える（未結びつけの人は専用コードも作り直す。結びつけている人は名前だけ）
export async function handlePatchClassProfile({ request, env, origin, principal, cid, pid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(pid, 40)) return invalid(origin, "invalid-profile-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  const prof = await env.DB.prepare(
    "SELECT class_id, profile_id, name, code, claimed_by, claimed_at, created_at, updated_at FROM study_class_profiles WHERE class_id = ? AND profile_id = ?"
  ).bind(cid, pid).first();
  if (!prof) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassOwner(cid))) return forbidden(origin);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["name"])) return invalid(origin, "invalid-field");
  if (!isBoundedString(body.name, 1, STUDY_MAX.profileName40)) return invalid(origin, "invalid-name");
  const name = body.name.trim();
  if (!isBoundedString(name, 1, STUDY_MAX.profileName40)) return invalid(origin, "invalid-name");
  const now = Date.now();

  if (prof.claimed_by == null) {
    // 未結びつけ: 名前と一緒に専用コードも新しくする（前のコードは消す）
    const code = await pickCode(env.DB, "study_join_codes", "code");
    const stmts = [
      env.DB.prepare("UPDATE study_class_profiles SET name = ?, code = ?, updated_at = ? WHERE class_id = ? AND profile_id = ?").bind(name, code, now, cid, pid),
      env.DB.prepare(
        "INSERT INTO study_join_codes (code, owner_uid, class_id, class_name, teacher_name, profile_id, profile_name, school_id, person_id, person_name, role, school_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?)"
      ).bind(code, ctx.uid, cid, cls.name, cls.teacher_name || "", pid, name, now)
    ];
    if (prof.code && prof.code !== code) {
      stmts.push(env.DB.prepare("DELETE FROM study_join_codes WHERE code = ? AND class_id = ? AND profile_id = ?").bind(prof.code, cid, pid));
    }
    await env.DB.batch(stmts);
    const after = await env.DB.prepare(
      "SELECT class_id, profile_id, name, code, claimed_by, claimed_at, created_at, updated_at FROM study_class_profiles WHERE class_id = ? AND profile_id = ?"
    ).bind(cid, pid).first();
    return json(200, { profile: profileView(after), code }, { origin });
  }
  await env.DB.prepare("UPDATE study_class_profiles SET name = ?, updated_at = ? WHERE class_id = ? AND profile_id = ?").bind(name, now, cid, pid).run();
  const after = await env.DB.prepare(
    "SELECT class_id, profile_id, name, code, claimed_by, claimed_at, created_at, updated_at FROM study_class_profiles WHERE class_id = ? AND profile_id = ?"
  ).bind(cid, pid).first();
  return json(200, { profile: profileView(after) }, { origin });
}

// 専用コードを作り直す（{ release?, name? }）。release なら結びつけも外し、members からも外す
export async function handleResetClassProfile({ request, env, origin, principal, cid, pid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(pid, 40)) return invalid(origin, "invalid-profile-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  const prof = await env.DB.prepare(
    "SELECT class_id, profile_id, name, code, claimed_by, claimed_at, created_at, updated_at FROM study_class_profiles WHERE class_id = ? AND profile_id = ?"
  ).bind(cid, pid).first();
  if (!prof) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassOwner(cid))) return forbidden(origin);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  let body = {};
  const len = Number(request.headers.get("Content-Length") || 0);
  const text = await request.text().catch(() => "");
  if (text.trim()) {
    try {
      const v = JSON.parse(text);
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("shape");
      body = v;
    } catch {
      return json(400, { error: "bad-request" }, { origin });
    }
  }
  if (len > 8192) return json(413, { error: "too-large" }, { origin });
  if (!onlyKeys(body, ["release", "name"])) return invalid(origin, "invalid-field");
  if ("release" in body && typeof body.release !== "boolean") return invalid(origin, "invalid-release");
  if ("name" in body && !isBoundedString(body.name, 1, STUDY_MAX.profileName40)) return invalid(origin, "invalid-name");
  const release = body.release === true;
  const name = "name" in body ? body.name.trim() : prof.name;
  if (!isBoundedString(name, 1, STUDY_MAX.profileName40)) return invalid(origin, "invalid-name");

  const now = Date.now();
  const code = await pickCode(env.DB, "study_join_codes", "code");
  const stmts = [
    env.DB.prepare(
      "UPDATE study_class_profiles SET name = ?, code = ?, claimed_by = ?, claimed_at = ?, updated_at = ? WHERE class_id = ? AND profile_id = ?"
    ).bind(name, code, release ? null : prof.claimed_by, release ? null : prof.claimed_at, now, cid, pid),
    env.DB.prepare(
      "INSERT INTO study_join_codes (code, owner_uid, class_id, class_name, teacher_name, profile_id, profile_name, school_id, person_id, person_name, role, school_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?)"
    ).bind(code, ctx.uid, cid, cls.name, cls.teacher_name || "", pid, name, now)
  ];
  if (prof.code && prof.code !== code) {
    stmts.push(env.DB.prepare("DELETE FROM study_join_codes WHERE code = ? AND class_id = ? AND profile_id = ?").bind(prof.code, cid, pid));
  }
  if (release && prof.claimed_by) {
    stmts.push(env.DB.prepare("DELETE FROM study_class_members WHERE class_id = ? AND uid = ?").bind(cid, prof.claimed_by));
  }
  await env.DB.batch(stmts);
  const after = await env.DB.prepare(
    "SELECT class_id, profile_id, name, code, claimed_by, claimed_at, created_at, updated_at FROM study_class_profiles WHERE class_id = ? AND profile_id = ?"
  ).bind(cid, pid).first();
  return json(200, { profile: profileView(after), code }, { origin });
}

export async function handleDeleteClassProfile({ env, origin, principal, cid, pid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(pid, 40)) return invalid(origin, "invalid-profile-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  const prof = await env.DB.prepare(
    "SELECT class_id, profile_id, code, claimed_by FROM study_class_profiles WHERE class_id = ? AND profile_id = ?"
  ).bind(cid, pid).first();
  if (!prof) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassOwner(cid))) return forbidden(origin);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const stmts = [];
  if (prof.claimed_by) stmts.push(env.DB.prepare("DELETE FROM study_class_members WHERE class_id = ? AND uid = ?").bind(cid, prof.claimed_by));
  stmts.push(env.DB.prepare("DELETE FROM study_join_codes WHERE code = ? AND class_id = ? AND profile_id = ?").bind(prof.code, cid, pid));
  stmts.push(env.DB.prepare("DELETE FROM study_class_profiles WHERE class_id = ? AND profile_id = ?").bind(cid, pid));
  await env.DB.batch(stmts);
  return json(200, { ok: true }, { origin });
}

// ---------- studyClasses/{cid}/teachers（組織モデルの担任） ----------

async function syncTeacherName(db, cid, now) {
  const rows = (await db.prepare("SELECT name FROM study_class_teachers WHERE class_id = ? ORDER BY added_at ASC, pid ASC").bind(cid).all()).results || [];
  const cls = await db.prepare("SELECT teacher_name FROM study_classes WHERE class_id = ?").bind(cid).first();
  const name = rows.map((r) => r.name).join("・").slice(0, 40);
  if (cls && cls.teacher_name !== name) {
    await db.prepare("UPDATE study_classes SET teacher_name = ?, updated_at = ? WHERE class_id = ?").bind(name, now, cid).run();
  }
  return name;
}

export async function handleListClassTeachers({ env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!((await ctx.canSeeClass(cid)) || (await ctx.isClassMember(cid)))) return forbidden(origin);
  const rows = (await env.DB.prepare("SELECT class_id, pid, person_id, name, added_by, added_at FROM study_class_teachers WHERE class_id = ? ORDER BY name ASC, pid ASC").bind(cid).all()).results || [];
  return json(200, { teachers: rows.map(classTeacherView) }, { origin });
}

export async function handleAddClassTeachers({ request, env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassManager(cid))) return forbidden(origin);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 8 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  let ids;
  if (Array.isArray(body.personIds)) {
    if (!onlyKeys(body, ["personIds"])) return invalid(origin, "invalid-field");
    if (body.personIds.length < 1 || body.personIds.length > 100) return invalid(origin, "invalid-person-ids");
    ids = body.personIds;
  } else if ("personId" in body) {
    if (!onlyKeys(body, ["personId"])) return invalid(origin, "invalid-field");
    ids = [body.personId];
  } else {
    return invalid(origin, "invalid-person-ids");
  }
  const sid = cls.school_id || "";
  if (!sid) return invalid(origin, "org-class");
  const now = Date.now();
  const made = [];
  for (const pid of ids) {
    if (!isDocId(pid, 40)) return invalid(origin, "invalid-person-id");
    const person = await ctx.person(sid, pid);
    if (!person || person.role !== ROLE_TEACHER || (person.status || "active") !== "active") return invalid(origin, "invalid-person");
    const have = await env.DB.prepare("SELECT 1 AS x FROM study_class_teachers WHERE class_id = ? AND pid = ?").bind(cid, pid).first();
    if (have) continue;
    try {
      await env.DB.batch([
        env.DB.prepare("INSERT INTO study_class_teachers (class_id, pid, person_id, name, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)")
          .bind(cid, pid, pid, String(person.name).slice(0, 40), ctx.uid, now),
        env.DB.prepare(
          "INSERT INTO study_people_classes (school_id, person_id, class_id, class_name, role, added_at) VALUES (?, ?, ?, ?, 'teacher', ?)"
        ).bind(sid, pid, cid, cls.name, now)
      ]);
    } catch (e) {
      if (isUniqueError(e)) continue;
      throw e;
    }
    made.push(pid);
  }
  if (!made.length && ids.length === 1) return json(409, { error: "already-exists" }, { origin });
  if (made.length) await syncTeacherName(env.DB, cid, now);
  const rows = (await env.DB.prepare("SELECT class_id, pid, person_id, name, added_by, added_at FROM study_class_teachers WHERE class_id = ? AND pid IN (" + made.map(() => "?").join(",") + ") ORDER BY name ASC").bind(cid, ...made).all()).results || [];
  return json(201, { teachers: rows.map(classTeacherView) }, { origin });
}

export async function handleDeleteClassTeacher({ env, origin, principal, cid, pid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(pid, 40)) return invalid(origin, "invalid-person-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassManager(cid))) return forbidden(origin);
  const row = await env.DB.prepare("SELECT class_id, pid FROM study_class_teachers WHERE class_id = ? AND pid = ?").bind(cid, pid).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM study_class_teachers WHERE class_id = ? AND pid = ?").bind(cid, pid),
    env.DB.prepare("DELETE FROM study_people_classes WHERE school_id = ? AND person_id = ? AND class_id = ?").bind(cls.school_id || "", pid, cid)
  ]);
  await syncTeacherName(env.DB, cid, now);
  return json(200, { ok: true }, { origin });
}

// ---------- studyClasses/{cid}/enrollments（組織モデルの在籍） ----------

export async function handleListClassEnrollments({ env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.canSeeClass(cid))) return forbidden(origin);
  const rows = (await env.DB.prepare("SELECT class_id, pid, person_id, name, slot_id, added_by, added_at FROM study_class_enrollments WHERE class_id = ? ORDER BY name ASC, pid ASC").bind(cid).all()).results || [];
  return json(200, { enrollments: rows.map(enrollmentView) }, { origin });
}

export async function handleAddClassEnrollments({ request, env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassManager(cid))) return forbidden(origin);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 8 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["personId", "personIds", "slots"])) return invalid(origin, "invalid-field");
  let ids;
  if (Array.isArray(body.personIds)) {
    if (body.personIds.length < 1 || body.personIds.length > 100) return invalid(origin, "invalid-person-ids");
    ids = body.personIds;
  } else if ("personId" in body) {
    ids = [body.personId];
  } else {
    return invalid(origin, "invalid-person-ids");
  }
  let slots = {};
  if ("slots" in body) {
    if (!body.slots || typeof body.slots !== "object" || Array.isArray(body.slots)) return invalid(origin, "invalid-slots");
    slots = body.slots;
    for (const [k, v] of Object.entries(slots)) {
      if (!isDocId(k, 40) || !isDocId(v, 40)) return invalid(origin, "invalid-slots");
    }
  }
  const sid = cls.school_id || "";
  if (!sid) return invalid(origin, "org-class");
  const now = Date.now();
  const made = [];
  for (const pid of ids) {
    if (!isDocId(pid, 40)) return invalid(origin, "invalid-person-id");
    const person = await ctx.person(sid, pid);
    if (!person || person.role !== ROLE_STUDENT || (person.status || "active") !== "active") return invalid(origin, "invalid-person");
    const have = await env.DB.prepare("SELECT 1 AS x FROM study_class_enrollments WHERE class_id = ? AND pid = ?").bind(cid, pid).first();
    if (have) continue;
    let slotId = null;
    if (Object.prototype.hasOwnProperty.call(slots, pid)) {
      slotId = slots[pid];
      // slotId のプロファイルは同じ本人（同じ claimedBy）のものだけ（Firestore ルールの条件）
      const prof = await env.DB.prepare("SELECT claimed_by FROM study_class_profiles WHERE class_id = ? AND profile_id = ?").bind(cid, slotId).first();
      if (!prof || prof.claimed_by !== person.claimed_by) return invalid(origin, "invalid-slot");
    }
    try {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO study_class_enrollments (class_id, pid, person_id, name, slot_id, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
        ).bind(cid, pid, pid, String(person.name).slice(0, 40), slotId, ctx.uid, now),
        env.DB.prepare(
          "INSERT INTO study_people_classes (school_id, person_id, class_id, class_name, role, added_at) VALUES (?, ?, ?, ?, 'student', ?)"
        ).bind(sid, pid, cid, cls.name, now)
      ]);
    } catch (e) {
      if (isUniqueError(e)) continue;
      throw e;
    }
    made.push(pid);
  }
  if (!made.length && ids.length === 1) return json(409, { error: "already-exists" }, { origin });
  const rows = made.length
    ? ((await env.DB.prepare("SELECT class_id, pid, person_id, name, slot_id, added_by, added_at FROM study_class_enrollments WHERE class_id = ? AND pid IN (" + made.map(() => "?").join(",") + ") ORDER BY name ASC").bind(cid, ...made).all()).results || [])
    : [];
  return json(201, { enrollments: rows.map(enrollmentView) }, { origin });
}

export async function handleDeleteClassEnrollment({ env, origin, principal, cid, pid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(pid, 40)) return invalid(origin, "invalid-person-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassManager(cid))) return forbidden(origin);
  const row = await env.DB.prepare("SELECT class_id, pid FROM study_class_enrollments WHERE class_id = ? AND pid = ?").bind(cid, pid).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM study_class_enrollments WHERE class_id = ? AND pid = ?").bind(cid, pid),
    env.DB.prepare("DELETE FROM study_people_classes WHERE school_id = ? AND person_id = ? AND class_id = ?").bind(cls.school_id || "", pid, cid)
  ]);
  return json(200, { ok: true }, { origin });
}

// ---------- studyClasses/{cid}/announcements ----------

export async function handleListAnnouncements({ env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!((await ctx.isClassMember(cid)) || (await ctx.canSeeClass(cid)))) return forbidden(origin);
  const rows = (await env.DB.prepare(
    "SELECT class_id, nid, title, body, pinned, created_at, updated_at FROM study_announcements WHERE class_id = ? ORDER BY pinned DESC, created_at DESC, nid ASC"
  ).bind(cid).all()).results || [];
  return json(200, { announcements: rows.map(announcementView) }, { origin });
}

export async function handleGetAnnouncement({ env, origin, principal, cid, nid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(nid, 64)) return invalid(origin, "invalid-announcement-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!((await ctx.isClassMember(cid)) || (await ctx.canSeeClass(cid)))) return forbidden(origin);
  const row = await env.DB.prepare(
    "SELECT class_id, nid, title, body, pinned, created_at, updated_at FROM study_announcements WHERE class_id = ? AND nid = ?"
  ).bind(cid, nid).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  return json(200, { announcement: announcementView(row) }, { origin });
}

export async function handleCreateAnnouncement({ request, env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassOwner(cid))) return forbidden(origin);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 8 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["title", "body", "pinned"])) return invalid(origin, "invalid-field");
  if (!isBoundedString(body.title, 1, STUDY_MAX.title80)) return invalid(origin, "invalid-title");
  const text = "body" in body ? body.body : "";
  if (!isBoundedString(text, 0, STUDY_MAX.body2000)) return invalid(origin, "invalid-body");
  const pinned = "pinned" in body ? body.pinned : false;
  if (typeof pinned !== "boolean") return invalid(origin, "invalid-pinned");

  const now = Date.now();
  let nid = newId();
  for (let i = 0; i < 5; i++) {
    const hit = await env.DB.prepare("SELECT 1 AS x FROM study_announcements WHERE class_id = ? AND nid = ?").bind(cid, nid).first();
    if (!hit) break;
    nid = newId();
  }
  await env.DB.prepare(
    "INSERT INTO study_announcements (class_id, nid, title, body, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(cid, nid, body.title, text, pinned ? 1 : 0, now, now).run();
  const row = await env.DB.prepare("SELECT class_id, nid, title, body, pinned, created_at, updated_at FROM study_announcements WHERE class_id = ? AND nid = ?").bind(cid, nid).first();
  return json(201, { announcement: announcementView(row) }, { origin });
}

export async function handlePatchAnnouncement({ request, env, origin, principal, cid, nid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(nid, 64)) return invalid(origin, "invalid-announcement-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  const row = await env.DB.prepare("SELECT class_id, nid, title, body, pinned, created_at, updated_at FROM study_announcements WHERE class_id = ? AND nid = ?").bind(cid, nid).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassOwner(cid))) return forbidden(origin);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 8 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["title", "body", "pinned"])) return invalid(origin, "invalid-field");
  const title = "title" in body ? body.title : row.title;
  if (!isBoundedString(title, 1, STUDY_MAX.title80)) return invalid(origin, "invalid-title");
  const text = "body" in body ? body.body : row.body;
  if (!isBoundedString(text, 0, STUDY_MAX.body2000)) return invalid(origin, "invalid-body");
  const pinned = "pinned" in body ? body.pinned : Number(row.pinned) === 1;
  if (typeof pinned !== "boolean") return invalid(origin, "invalid-pinned");
  await env.DB.prepare("UPDATE study_announcements SET title = ?, body = ?, pinned = ?, updated_at = ? WHERE class_id = ? AND nid = ?")
    .bind(title, text, pinned ? 1 : 0, Date.now(), cid, nid).run();
  const after = await env.DB.prepare("SELECT class_id, nid, title, body, pinned, created_at, updated_at FROM study_announcements WHERE class_id = ? AND nid = ?").bind(cid, nid).first();
  return json(200, { announcement: announcementView(after) }, { origin });
}

export async function handleDeleteAnnouncement({ env, origin, principal, cid, nid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(nid, 64)) return invalid(origin, "invalid-announcement-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassManager(cid))) return forbidden(origin);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const res = await env.DB.prepare("DELETE FROM study_announcements WHERE class_id = ? AND nid = ?").bind(cid, nid).run();
  if (changesOf(res) === 0) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}

// ---------- studyClasses/{cid}/assignments ----------

const ASSIGN_KEYS = ["kind", "title", "due", "published", "resultsOpen", "noCopy", "answerKey", "set", "test", "print"];

// 配信の本文を検証して、保存する形にする（問題なければ { value }、駄目なら { error }）
function validateAssignment(body) {
  if (!onlyKeys(body, ASSIGN_KEYS)) return { error: "invalid-field" };
  if (!ASSIGNMENT_KINDS.includes(body.kind)) return { error: "invalid-kind" };
  if (!isBoundedString(body.title, 1, STUDY_MAX.title80)) return { error: "invalid-title" };
  let due = null;
  if (body.due !== undefined && body.due !== null) {
    if (!isFiniteNumber(body.due) || body.due < 0 || body.due > Number.MAX_SAFE_INTEGER) return { error: "invalid-due" };
    due = Math.floor(body.due);
  }
  if (typeof body.published !== "boolean") return { error: "invalid-published" };
  if (typeof body.resultsOpen !== "boolean") return { error: "invalid-results-open" };
  let noCopy = null;
  if ("noCopy" in body && body.noCopy !== null) {
    if (typeof body.noCopy !== "boolean") return { error: "invalid-no-copy" };
    noCopy = body.noCopy ? 1 : 0;
  }
  let answerKey = null;
  if ("answerKey" in body && body.answerKey !== null) {
    if (!isBoundedString(body.answerKey, 0, STUDY_MAX.answerKey64)) return { error: "invalid-answer-key" };
    answerKey = body.answerKey;
  }
  let setJson = null;
  if ("set" in body && body.set !== null) {
    const s = body.set;
    if (!s || typeof s !== "object" || Array.isArray(s)) return { error: "invalid-set" };
    if (!onlyKeys(s, ["title", "lang", "langName", "speech", "description", "words"])) return { error: "invalid-set" };
    if (!Array.isArray(s.words) || s.words.length > STUDY_MAX.setWords) return { error: "invalid-set" };
    try { setJson = JSON.stringify(s); } catch { return { error: "invalid-set" }; }
  }
  let testJson = null;
  if ("test" in body && body.test !== null) {
    const t = body.test;
    if (!t || typeof t !== "object" || Array.isArray(t)) return { error: "invalid-test" };
    if (!onlyKeys(t, ["count", "format"])) return { error: "invalid-test" };
    if (!Number.isInteger(t.count) || t.count < STUDY_MAX.testCountMin || t.count > STUDY_MAX.testCountMax) return { error: "invalid-test" };
    if (!TEST_FORMATS.includes(t.format)) return { error: "invalid-test" };
    testJson = JSON.stringify(t);
  }
  let printHtml = null, printExam = null, printMinutes = null, printBlanks = null;
  if ("print" in body && body.print !== null) {
    const p = body.print;
    if (!p || typeof p !== "object" || Array.isArray(p)) return { error: "invalid-print" };
    if (!onlyKeys(p, ["html", "exam", "minutes", "blanks"])) return { error: "invalid-print" };
    if (!isBoundedString(p.html, 0, STUDY_MAX.printHtml)) return { error: "invalid-print" };
    if (typeof p.exam !== "boolean") return { error: "invalid-print" };
    if (!Number.isInteger(p.minutes) || p.minutes < 0 || p.minutes > STUDY_MAX.printMinutesMax) return { error: "invalid-print" };
    if (!Number.isInteger(p.blanks) || p.blanks < 0) return { error: "invalid-print" };
    printHtml = p.html;
    printExam = p.exam ? 1 : 0;
    printMinutes = p.minutes;
    printBlanks = p.blanks;
  }
  return {
    value: {
      kind: body.kind, title: body.title, due, published: body.published ? 1 : 0, resultsOpen: body.resultsOpen ? 1 : 0,
      noCopy, answerKey, setJson, testJson, printHtml, printExam, printMinutes, printBlanks
    }
  };
}

export async function handleListAssignments({ env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  const canSee = await ctx.canSeeClass(cid);
  const member = canSee ? false : await ctx.isClassMember(cid);
  if (!canSee && !member) return forbidden(origin);
  const cols = "class_id, aid, kind, title, due, published, results_open, no_copy, answer_key, set_json, test_json, print_html, print_exam, print_minutes, print_blanks, created_at, updated_at";
  const rows = canSee
    ? (await env.DB.prepare(`SELECT ${cols} FROM study_assignments WHERE class_id = ? ORDER BY created_at DESC, aid ASC`).bind(cid).all()).results || []
    : (await env.DB.prepare(`SELECT ${cols} FROM study_assignments WHERE class_id = ? AND published = 1 ORDER BY created_at DESC, aid ASC`).bind(cid).all()).results || [];
  return json(200, { assignments: rows.map(assignmentView) }, { origin });
}

async function getAssignmentRow(db, cid, aid) {
  return db.prepare(
    "SELECT class_id, aid, kind, title, due, published, results_open, no_copy, answer_key, set_json, test_json, print_html, print_exam, print_minutes, print_blanks, created_at, updated_at FROM study_assignments WHERE class_id = ? AND aid = ?"
  ).bind(cid, aid).first();
}

export async function handleGetAssignment({ env, origin, principal, cid, aid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(aid, 64)) return invalid(origin, "invalid-assignment-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  const row = await getAssignmentRow(env.DB, cid, aid);
  if (!row) return json(404, { error: "not-found" }, { origin });
  const canSee = await ctx.canSeeClass(cid);
  const allowed = canSee || ((await ctx.isClassMember(cid)) && Number(row.published) === 1);
  if (!allowed) return forbidden(origin);
  return json(200, { assignment: assignmentView(row) }, { origin });
}

export async function handleCreateAssignment({ request, env, origin, principal, cid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassOwner(cid))) return forbidden(origin);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 1300 * 1024);
  if (parsed.response) return parsed.response;
  const checked = validateAssignment(parsed.value);
  if (checked.error) return invalid(origin, checked.error);
  const v = checked.value;

  const now = Date.now();
  let aid = newId();
  for (let i = 0; i < 5; i++) {
    const hit = await env.DB.prepare("SELECT 1 AS x FROM study_assignments WHERE class_id = ? AND aid = ?").bind(cid, aid).first();
    if (!hit) break;
    aid = newId();
  }
  await env.DB.prepare(
    "INSERT INTO study_assignments (class_id, aid, kind, title, due, published, results_open, no_copy, answer_key, set_json, test_json, print_html, print_exam, print_minutes, print_blanks, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(cid, aid, v.kind, v.title, v.due, v.published, v.resultsOpen, v.noCopy, v.answerKey, v.setJson, v.testJson, v.printHtml, v.printExam, v.printMinutes, v.printBlanks, now, now).run();
  const row = await getAssignmentRow(env.DB, cid, aid);
  return json(201, { assignment: assignmentView(row) }, { origin });
}

// 配信の更新（kind は変えられない。createdAt は残す）
export async function handlePatchAssignment({ request, env, origin, principal, cid, aid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(aid, 64)) return invalid(origin, "invalid-assignment-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  const row = await getAssignmentRow(env.DB, cid, aid);
  if (!row) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassOwner(cid))) return forbidden(origin);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 1300 * 1024);
  if (parsed.response) return parsed.response;
  const checked = validateAssignment(parsed.value);
  if (checked.error) return invalid(origin, checked.error);
  const v = checked.value;
  if (v.kind !== row.kind) return invalid(origin, "kind-immutable");

  await env.DB.prepare(
    "UPDATE study_assignments SET title = ?, due = ?, published = ?, results_open = ?, no_copy = ?, answer_key = ?, set_json = ?, test_json = ?, print_html = ?, print_exam = ?, print_minutes = ?, print_blanks = ?, updated_at = ? WHERE class_id = ? AND aid = ?"
  ).bind(v.title, v.due, v.published, v.resultsOpen, v.noCopy, v.answerKey, v.setJson, v.testJson, v.printHtml, v.printExam, v.printMinutes, v.printBlanks, Date.now(), cid, aid).run();
  const after = await getAssignmentRow(env.DB, cid, aid);
  return json(200, { assignment: assignmentView(after) }, { origin });
}

export async function handleDeleteAssignment({ env, origin, principal, cid, aid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(aid, 64)) return invalid(origin, "invalid-assignment-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassManager(cid))) return forbidden(origin);
  const row = await getAssignmentRow(env.DB, cid, aid);
  if (!row) return json(404, { error: "not-found" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM study_submissions WHERE class_id = ? AND aid = ?").bind(cid, aid),
    env.DB.prepare("DELETE FROM study_grades WHERE class_id = ? AND aid = ?").bind(cid, aid),
    env.DB.prepare("DELETE FROM study_assignments WHERE class_id = ? AND aid = ?").bind(cid, aid)
  ]);
  return json(200, { ok: true }, { origin });
}

// ---------- submissions ----------

function validateSubmission(body) {
  if (!onlyKeys(body, ["name", "score", "data"])) return { error: "invalid-field" };
  if (!isBoundedString(body.name, 1, STUDY_MAX.submissionName40)) return { error: "invalid-name" };
  const s = body.score;
  if (!s || typeof s !== "object" || Array.isArray(s)) return { error: "invalid-score" };
  if (!onlyKeys(s, ["ok", "total", "pct"])) return { error: "invalid-score" };
  if (!isFiniteNumber(s.ok) || !isFiniteNumber(s.total)) return { error: "invalid-score" };
  if ("pct" in s && !isFiniteNumber(s.pct)) return { error: "invalid-score" };
  if (!isBoundedString(body.data, 0, STUDY_MAX.submissionData)) return { error: "invalid-data" };
  const pct = s.total ? Math.round((s.ok / s.total) * 100) : 0;
  return { value: { name: body.name, ok: s.ok, total: s.total, pct, data: body.data } };
}

const SUB_COLS = "class_id, aid, sid, name, score_ok, score_total, score_pct, data, submitted_at, updated_at";

export async function handleListSubmissions({ env, origin, principal, cid, aid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(aid, 64)) return invalid(origin, "invalid-assignment-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.canSeeClass(cid))) return forbidden(origin);
  const rows = (await env.DB.prepare(`SELECT ${SUB_COLS} FROM study_submissions WHERE class_id = ? AND aid = ? ORDER BY sid ASC`).bind(cid, aid).all()).results || [];
  return json(200, { submissions: rows.map(submissionView) }, { origin });
}

export async function handleGetSubmission({ env, origin, principal, cid, aid, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(aid, 64)) return invalid(origin, "invalid-assignment-id");
  if (!isDocId(sid, 64)) return invalid(origin, "invalid-slot-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  const allowed = (await ctx.ownsSlot(cid, sid)) || (await ctx.canSeeClass(cid));
  if (!allowed) return forbidden(origin);
  const row = await env.DB.prepare(`SELECT ${SUB_COLS} FROM study_submissions WHERE class_id = ? AND aid = ? AND sid = ?`).bind(cid, aid, sid).first();
  return json(200, { submission: submissionView(row) }, { origin });
}

// 提出（初回）。assignment が published のときだけ・自分のスロット（sid）だけ
export async function handleCreateSubmission({ request, env, origin, principal, cid, aid, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(aid, 64)) return invalid(origin, "invalid-assignment-id");
  if (!isDocId(sid, 64)) return invalid(origin, "invalid-slot-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  const asg = await getAssignmentRow(env.DB, cid, aid);
  if (!asg) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.ownsSlot(cid, sid))) return forbidden(origin);
  if (Number(asg.published) !== 1) return json(403, { error: "not-published" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 240 * 1024);
  if (parsed.response) return parsed.response;
  const checked = validateSubmission(parsed.value);
  if (checked.error) return invalid(origin, checked.error);
  const v = checked.value;

  const have = await env.DB.prepare("SELECT 1 AS x FROM study_submissions WHERE class_id = ? AND aid = ? AND sid = ?").bind(cid, aid, sid).first();
  if (have) return json(409, { error: "already-exists" }, { origin });
  const now = Date.now();
  try {
    await env.DB.prepare(
      `INSERT INTO study_submissions (${SUB_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(cid, aid, sid, v.name, v.ok, v.total, v.pct, v.data, now, now).run();
  } catch (e) {
    if (isUniqueError(e)) return json(409, { error: "already-exists" }, { origin });
    throw e;
  }
  const row = await env.DB.prepare(`SELECT ${SUB_COLS} FROM study_submissions WHERE class_id = ? AND aid = ? AND sid = ?`).bind(cid, aid, sid).first();
  return json(201, { submission: submissionView(row) }, { origin });
}

// 提出の送り直し（単語帳の kind=words だけ）。submittedAt は変えない
export async function handlePatchSubmission({ request, env, origin, principal, cid, aid, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(aid, 64)) return invalid(origin, "invalid-assignment-id");
  if (!isDocId(sid, 64)) return invalid(origin, "invalid-slot-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  const asg = await getAssignmentRow(env.DB, cid, aid);
  if (!asg) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.ownsSlot(cid, sid))) return forbidden(origin);
  if (asg.kind !== "words") return json(403, { error: "not-words" }, { origin });
  const have = await env.DB.prepare("SELECT submitted_at FROM study_submissions WHERE class_id = ? AND aid = ? AND sid = ?").bind(cid, aid, sid).first();
  if (!have) return json(404, { error: "not-found" }, { origin });
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 240 * 1024);
  if (parsed.response) return parsed.response;
  const checked = validateSubmission(parsed.value);
  if (checked.error) return invalid(origin, checked.error);
  const v = checked.value;

  await env.DB.prepare(
    "UPDATE study_submissions SET name = ?, score_ok = ?, score_total = ?, score_pct = ?, data = ?, updated_at = ? WHERE class_id = ? AND aid = ? AND sid = ?"
  ).bind(v.name, v.ok, v.total, v.pct, v.data, Date.now(), cid, aid, sid).run();
  const row = await env.DB.prepare(`SELECT ${SUB_COLS} FROM study_submissions WHERE class_id = ? AND aid = ? AND sid = ?`).bind(cid, aid, sid).first();
  return json(200, { submission: submissionView(row) }, { origin });
}

export async function handleDeleteSubmission({ env, origin, principal, cid, aid, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(aid, 64)) return invalid(origin, "invalid-assignment-id");
  if (!isDocId(sid, 64)) return invalid(origin, "invalid-slot-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassManager(cid))) return forbidden(origin);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const res = await env.DB.prepare("DELETE FROM study_submissions WHERE class_id = ? AND aid = ? AND sid = ?").bind(cid, aid, sid).run();
  if (changesOf(res) === 0) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}

// ---------- grades ----------

const GRADE_COLS = "class_id, aid, sid, ok, total, pct, marks, note, graded_at";

export async function handleListGrades({ env, origin, principal, cid, aid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(aid, 64)) return invalid(origin, "invalid-assignment-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.canSeeClass(cid))) return forbidden(origin);
  const rows = (await env.DB.prepare(`SELECT ${GRADE_COLS} FROM study_grades WHERE class_id = ? AND aid = ? ORDER BY sid ASC`).bind(cid, aid).all()).results || [];
  return json(200, { grades: rows.map(gradeView) }, { origin });
}

export async function handleGetGrade({ env, origin, principal, cid, aid, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(aid, 64)) return invalid(origin, "invalid-assignment-id");
  if (!isDocId(sid, 64)) return invalid(origin, "invalid-slot-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  const canSee = await ctx.canSeeClass(cid);
  let allowed = canSee;
  if (!allowed) {
    const asg = await getAssignmentRow(env.DB, cid, aid);
    allowed = (await ctx.ownsSlot(cid, sid)) && !!asg && Number(asg.results_open) === 1;
  }
  if (!allowed) return forbidden(origin);
  const row = await env.DB.prepare(`SELECT ${GRADE_COLS} FROM study_grades WHERE class_id = ? AND aid = ? AND sid = ?`).bind(cid, aid, sid).first();
  return json(200, { grade: gradeView(row) }, { origin });
}

// 採点を書く（{ ok, total, marks, note? }。marks は JSON の文字列・20,000 バイトまで）
export async function handlePutGrade({ request, env, origin, principal, cid, aid, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(aid, 64)) return invalid(origin, "invalid-assignment-id");
  if (!isDocId(sid, 64)) return invalid(origin, "invalid-slot-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassOwner(cid))) return forbidden(origin);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;

  const parsed = await readJson(request, 32 * 1024);
  if (parsed.response) return parsed.response;
  const body = parsed.value;
  if (!onlyKeys(body, ["ok", "total", "marks", "note"])) return invalid(origin, "invalid-field");
  if (!isFiniteNumber(body.ok) || !isFiniteNumber(body.total)) return invalid(origin, "invalid-score");
  if (!isBoundedString(body.marks, 0, STUDY_MAX.gradeMarks)) return invalid(origin, "invalid-marks");
  const note = "note" in body ? body.note : "";
  if (!isBoundedString(note, 0, STUDY_MAX.note1000)) return invalid(origin, "invalid-note");
  const pct = body.total ? Math.round((body.ok / body.total) * 100) : 0;
  const have = await env.DB.prepare("SELECT 1 AS x FROM study_grades WHERE class_id = ? AND aid = ? AND sid = ?").bind(cid, aid, sid).first();
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO study_grades (${GRADE_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ` +
    "ON CONFLICT(class_id, aid, sid) DO UPDATE SET ok = excluded.ok, total = excluded.total, pct = excluded.pct, marks = excluded.marks, note = excluded.note, graded_at = excluded.graded_at"
  ).bind(cid, aid, sid, body.ok, body.total, pct, body.marks, note, now).run();
  const row = await env.DB.prepare(`SELECT ${GRADE_COLS} FROM study_grades WHERE class_id = ? AND aid = ? AND sid = ?`).bind(cid, aid, sid).first();
  return json(have ? 200 : 201, { grade: gradeView(row) }, { origin });
}

export async function handleDeleteGrade({ env, origin, principal, cid, aid, sid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(cid, 64)) return invalid(origin, "invalid-class-id");
  if (!isDocId(aid, 64)) return invalid(origin, "invalid-assignment-id");
  if (!isDocId(sid, 64)) return invalid(origin, "invalid-slot-id");
  const ctx = createStudyCtx(env, principal);
  const cls = await ctx.classRow(cid);
  if (!cls) return json(404, { error: "not-found" }, { origin });
  if (!(await ctx.isClassManager(cid))) return forbidden(origin);
  const blocked = await limited(ctx, origin);
  if (blocked) return blocked;
  const res = await env.DB.prepare("DELETE FROM study_grades WHERE class_id = ? AND aid = ? AND sid = ?").bind(cid, aid, sid).run();
  if (changesOf(res) === 0) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}
