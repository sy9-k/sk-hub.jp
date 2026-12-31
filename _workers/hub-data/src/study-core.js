// SK Hub Data（data.sk-hub.jp）— Firestore → Cloudflare 移行 Phase 4-C: SK Study API の共通部分
//
// 設計: work/sk-hub-phase4c/DESIGN.md。スキーマは schema.sql の study_* 26 表（変更なし）。
// ・元の Firestore ルール（firestore-rules-prod-2026-12-26.txt の SK Study 節）の認可関数を
//   そのまま Worker の判定へ写したもの（isStudyAdmin / isSchoolOwner / isSchoolStaff / isOrgMember /
//   isClassOwner / isClassManager / canSeeClass / isClassMember / ownsSlot など）。
// ・判定はリクエストごとに 1 つの ctx（createStudyCtx）にメモ化して、同じ問い合わせを繰り返さない。
// ・文字列の上限は Firestore ルールの size() と同じ UTF-8 バイト数で見る（isBoundedString）。
// ・時刻（createdAt・updatedAt・joinedAt・claimedAt・submittedAt・gradedAt など）はすべてサーバ時刻。
//   クライアントから時刻の列は受け取らない。
// ・レスポンスは列名を camelCase にし、真偽は bool（0/1 → true/false）、JSON 列はパースして返す。
//   row → view の関数はこのファイルにまとめる。

import { byteLength, isValidUid } from "./http.js";
import { isAdminProvider, isDeveloper, isGoogleLogin } from "./auth.js";

// ---------- 定数（Firestore ルールの size() と同じバイト数） ----------

export const STUDY_MAX = {
  name40: 40,
  org80: 80,
  purpose500: 500,
  note500: 500,
  note200: 200,
  note1000: 1000,
  className60: 60,
  schoolName60: 60,
  teacherName40: 40,
  profileName40: 40,
  title80: 80,
  body2000: 2000,
  body5000: 5000,
  answerKey64: 64,
  printHtml: 1000000,
  setWords: 1000,
  testCountMin: 1,
  testCountMax: 100,
  printMinutesMax: 600,
  recordProgress: 600000,
  recordDays: 50000,
  recordTests: 200000,
  ctx60: 60,
  submissionData: 200000,
  submissionName40: 40,
  gradeMarks: 20000,
  skContentJson: 900000,
  skTitle80: 80,
  ref40: 40,
  docId80: 80
};

export const ASSIGNMENT_KINDS = ["words", "wordtest", "print"];
export const TEST_FORMATS = ["auto", "choice", "write"];
export const PEOPLE_ROLES = ["student", "teacher"];
export const PERSON_STATUSES = ["active", "suspended"];
export const TEACHER_APP_STATUSES = ["pending", "approved", "rejected"];
export const SK_CONTENT_KINDS = ["set", "course"];
export const ROLE_STUDENT = "student";
export const ROLE_TEACHER = "teacher";

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 見まちがえやすい I・O・0・1 は使わない（study/cloud.js と同じ）
const CODE_RE = /^[A-Z0-9]{6}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const DOC_ID_RE = /^(set|course)__[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

export function isValidCode(code) {
  return typeof code === "string" && CODE_RE.test(code);
}

// クライアントの入力をそろえる（全角・小文字・記号まじり → 英大文字と数字 6 けた。study/cloud.js の normCode と同じ）
export function normalizeCode(value) {
  return String(value == null ? "" : value).normalize("NFKC").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
}

export function newId() {
  return [...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ドキュメント ID の形（パスに使えて長すぎない）。uid は別に isValidUid を使う
export function isDocId(value, max = 64) {
  if (typeof value !== "string") return false;
  if (value.length < 1 || value.length > max || byteLength(value) > max) return false;
  if (value.includes("/") || value === "." || value === "..") return false;
  // 制御文字は受け付けない
  if (/[\u0000-\u001F\u007F]/.test(value)) return false;
  return true;
}

export function isValidSkDocId(docId) {
  return typeof docId === "string" && docId.length <= STUDY_MAX.docId80 && DOC_ID_RE.test(docId);
}

export function isSkRef(ref) {
  return typeof ref === "string" && ref.length <= STUDY_MAX.ref40 && REF_RE.test(ref);
}

export function skDocId(kind, ref) {
  return `${kind}__${ref}`;
}

// 本文のキーが allowed だけか
export function onlyKeys(obj, allowed) {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) return false;
  return true;
}

export function parseObject(raw) {
  if (raw == null) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

export function parseArray(raw) {
  if (raw == null) return null;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

// 真偽（0/1 → bool。null は null のまま）
export function nb(v) {
  return v == null ? null : Number(v) === 1;
}
export function b(v) {
  return Number(v) === 1;
}

// 数値（有限の number だけ）
export function isFiniteNumber(v) {
  return typeof v === "number" && Number.isFinite(v);
}

// D1 の run 結果から、変わった行数
export function changesOf(res) {
  return Number((res && res.meta && res.meta.changes) || 0);
}

// UNIQUE 制約（主キー重複）か
export function isUniqueError(e) {
  const msg = String((e && e.message) || e || "");
  return /UNIQUE constraint failed|PRIMARY KEY/i.test(msg);
}

// 条件つきで使う JSON 列の値
export function toJson(value) {
  return JSON.stringify(value);
}

// ---------- 一括 INSERT（原子性・D1 の上限に合わせる） ----------
// D1 の上限（Cloudflare D1 limits）: 1 文（1 クエリ）のバインドパラメータは 100 まで。
//   db.batch() は「1 呼び出しの中で順に実行し、1 つの SQLite トランザクションでコミットする。
//   途中の文が失敗するかコミットできなければ、バッチの変更は 1 つも反映されない」（D1 Database docs の batch()）。
//   つまり、名簿などの一括作成を「1 つの batch」にまとめれば、途中で失敗しても部分作成は残らない。
// そこで、多行 INSERT を 1 文あたり maxBindParams（100）個以内のパラメータに分けて 1 つの配列にし、
//   呼び出し側が env.DB.batch(...) に 1 回で渡す（文数も 25 人ごとの 3 文 ×4 より少なくなる）。
export const D1_MAX_BIND_PARAMS = 100;

// columns と同じ長さの値の配列を rows に並べて、多行 INSERT の文（bind 済み）の配列を返す
export function multiRowInsertStatements(db, table, columns, rows, maxBindParams = D1_MAX_BIND_PARAMS) {
  const perRow = columns.length;
  const rowsPerStmt = Math.max(1, Math.floor(maxBindParams / perRow));
  const colList = columns.join(", ");
  const tuple = `(${columns.map(() => "?").join(", ")})`;
  const stmts = [];
  for (let i = 0; i < rows.length; i += rowsPerStmt) {
    const chunk = rows.slice(i, i + rowsPerStmt);
    const sql = `INSERT INTO ${table} (${colList}) VALUES ${chunk.map(() => tuple).join(", ")}`;
    stmts.push(db.prepare(sql).bind(...chunk.flat()));
  }
  return stmts;
}

// ---------- 行 → レスポンス（camelCase） ----------

export function classLinkView(r) {
  return {
    id: r.class_id, name: r.name, teacherName: r.teacher_name,
    profileId: r.profile_id ?? null, profileName: r.profile_name ?? null, joinedAt: r.joined_at
  };
}
export function staffLinkView(r) {
  return { id: r.school_id, schoolName: r.school_name, joinedAt: r.joined_at };
}
export function orgLinkView(r, schoolName) {
  return {
    id: r.school_id, schoolName: schoolName == null ? "" : schoolName,
    personId: r.person_id, role: r.role,
    teacherPid: r.teacher_pid ?? null, studentPid: r.student_pid ?? null,
    code: r.code ?? null, joinedAt: r.joined_at
  };
}
export function recordView(r) {
  if (!r) return null;
  return { ctx: r.ctx, progress: r.progress, days: r.days, tests: r.tests, updatedAt: r.updated_at };
}
export function teacherAppView(r) {
  if (!r) return null;
  return {
    uid: r.uid, name: r.name, org: r.org, purpose: r.purpose, status: r.status,
    createdAt: r.created_at, decidedAt: r.decided_at ?? null, note: r.note ?? null
  };
}
export function teacherView(r) {
  if (!r) return null;
  return { uid: r.uid, name: r.name, org: r.org, approvedAt: r.approved_at, approvedBy: r.approved_by, code: r.code ?? null };
}
export function contentEditorView(r) {
  if (!r) return null;
  return { uid: r.uid, name: r.name, grantedAt: r.granted_at, grantedBy: r.granted_by };
}
export function adminView(r) {
  if (!r) return null;
  return { uid: r.uid, name: r.name, org: r.org, code: r.code ?? null, createdAt: r.created_at };
}
export function staffCodeView(r) {
  if (!r) return null;
  return {
    code: r.code, role: r.role, schoolId: r.school_id ?? null, schoolName: r.school_name ?? null,
    name: r.name, ownerUid: r.owner_uid, claimedBy: r.claimed_by ?? null, claimedAt: r.claimed_at ?? null,
    createdAt: r.created_at
  };
}
export function joinCodeView(r) {
  if (!r) return null;
  return {
    code: r.code, ownerUid: r.owner_uid,
    classId: r.class_id ?? null, className: r.class_name ?? null, teacherName: r.teacher_name ?? null,
    profileId: r.profile_id ?? null, profileName: r.profile_name ?? null,
    schoolId: r.school_id ?? null, personId: r.person_id ?? null, personName: r.person_name ?? null,
    role: r.role ?? null, schoolName: r.school_name ?? null, createdAt: r.created_at
  };
}
export function skContentView(r) {
  if (!r) return null;
  return {
    id: r.doc_id, kind: r.kind, ref: r.ref, deleted: b(r.deleted), json: r.json, title: r.title,
    updatedAt: r.updated_at, updatedBy: r.updated_by
  };
}
export function skDraftView(r) {
  if (!r) return null;
  return {
    id: r.doc_id, kind: r.kind, ref: r.ref, deleted: b(r.deleted), json: r.json, title: r.title,
    author: r.author, authorName: r.author_name, status: r.status, updatedAt: r.updated_at
  };
}
export function schoolView(r) {
  if (!r) return null;
  return { id: r.school_id, ownerUid: r.owner_uid, name: r.name, createdAt: r.created_at, updatedAt: r.updated_at };
}
export function personView(r) {
  if (!r) return null;
  return {
    id: r.person_id, schoolId: r.school_id, name: r.name, role: r.role, status: r.status, note: r.note,
    claimedBy: r.claimed_by ?? null, claimedAt: r.claimed_at ?? null,
    legacyClassId: r.legacy_class_id ?? null, legacyStaff: nb(r.legacy_staff),
    createdAt: r.created_at, updatedAt: r.updated_at
  };
}
export function personCodeView(r) {
  if (!r) return null;
  return { schoolId: r.school_id, personId: r.person_id, code: r.code, updatedAt: r.updated_at };
}
export function personClassView(r) {
  return { id: r.class_id, className: r.class_name, role: r.role, addedAt: r.added_at };
}
export function schoolStaffView(r) {
  if (!r) return null;
  return { id: r.uid, schoolId: r.school_id, uid: r.uid, name: r.name, code: r.code, joinedAt: r.joined_at };
}
export function classView(r) {
  if (!r) return null;
  return {
    id: r.class_id, ownerUid: r.owner_uid, name: r.name, teacherName: r.teacher_name,
    schoolId: r.school_id ?? null, schoolName: r.school_name ?? null,
    orgModel: nb(r.org_model), joinCode: r.join_code ?? null, open: nb(r.open),
    createdAt: r.created_at, updatedAt: r.updated_at
  };
}
export function classTeacherView(r) {
  return { id: r.pid, classId: r.class_id, personId: r.person_id, name: r.name, addedBy: r.added_by, addedAt: r.added_at };
}
export function enrollmentView(r) {
  return {
    id: r.pid, classId: r.class_id, personId: r.person_id, name: r.name,
    slotId: r.slot_id ?? null, addedBy: r.added_by, addedAt: r.added_at
  };
}
export function memberView(r) {
  return {
    id: r.uid, classId: r.class_id, uid: r.uid, name: r.name, code: r.code,
    profileId: r.profile_id ?? null, joinedAt: r.joined_at
  };
}
export function profileView(r) {
  return {
    id: r.profile_id, classId: r.class_id, name: r.name, code: r.code,
    claimedBy: r.claimed_by ?? null, claimedAt: r.claimed_at ?? null,
    createdAt: r.created_at, updatedAt: r.updated_at
  };
}
export function announcementView(r) {
  return { id: r.nid, classId: r.class_id, title: r.title, body: r.body, pinned: b(r.pinned), createdAt: r.created_at, updatedAt: r.updated_at };
}
export function assignmentView(r) {
  if (!r) return null;
  return {
    id: r.aid, classId: r.class_id, kind: r.kind, title: r.title, due: r.due ?? null,
    published: b(r.published), resultsOpen: b(r.results_open), noCopy: nb(r.no_copy),
    answerKey: r.answer_key ?? null,
    set: parseObject(r.set_json),
    test: parseObject(r.test_json),
    print: r.print_html == null ? null : {
      html: r.print_html, exam: b(r.print_exam), minutes: r.print_minutes ?? null, blanks: r.print_blanks ?? null
    },
    createdAt: r.created_at, updatedAt: r.updated_at
  };
}
export function submissionView(r) {
  if (!r) return null;
  return {
    id: r.sid, classId: r.class_id, aid: r.aid, name: r.name,
    score: { ok: r.score_ok, total: r.score_total, pct: r.score_pct },
    data: r.data, submittedAt: r.submitted_at, updatedAt: r.updated_at
  };
}
export function gradeView(r) {
  if (!r) return null;
  return {
    id: r.sid, classId: r.class_id, aid: r.aid, ok: r.ok, total: r.total, pct: r.pct,
    marks: r.marks, note: r.note, gradedAt: r.graded_at
  };
}

// ---------- 認可の判定（Firestore ルールの関数の移植） ----------

// linkPid（study/org.js の linkPid と同じ）: study_org_links の行から role の personId
export function linkPid(link, role) {
  if (!link) return "";
  const col = role === "teacher" ? link.teacher_pid : role === "student" ? link.student_pid : null;
  if (col) return col;
  return link.role === role ? (link.person_id || "") : "";
}

// リクエストごとの判定コンテキスト（結果をメモ化）
export function createStudyCtx(env, principal) {
  const db = env.DB;
  const uid = typeof principal.uid === "string" ? principal.uid : "";
  const adminLogin = isValidUid(uid) && isAdminProvider(principal.loginProvider);
  const memo = new Map();
  const hit = (key, fn) => {
    if (!memo.has(key)) memo.set(key, Promise.resolve().then(fn));
    return memo.get(key);
  };

  const ctx = {
    env, db, principal, uid, adminLogin,

    // Firestore の isAdmin()
    isAdminLogin: () => adminLogin,

    // invitedTo('study'): 招待された Google アカウント（メール確認済み）かつ hub_invites の products に study か *
    invited: () => hit("invited", async () => {
      if (!isGoogleLogin(principal)) return false;
      const email = typeof principal.email === "string" ? principal.email.trim().toLowerCase() : "";
      if (!email || byteLength(email) > 254) return false;
      const row = await db.prepare("SELECT products_json FROM hub_invites WHERE email = ?").bind(email).first();
      if (!row) return false;
      let products = [];
      try {
        const v = JSON.parse(row.products_json);
        if (Array.isArray(v)) products = v;
      } catch { products = []; }
      return products.includes("study") || products.includes("*");
    }),

    // accounts/{uid}
    account: () => hit("account", () => db.prepare("SELECT uid, services_json FROM accounts WHERE uid = ?").bind(uid).first()),

    // isDeveloper()
    isDeveloper: () => hit("developer", () => isDeveloper(db, principal)),

    // studyUser(): hasAccount() && invitedTo('study')（hasAccount は isAdmin() && accounts/{uid} がある）
    studyUser: () => hit("studyUser", async () => {
      if (!adminLogin) return false;
      if (!(await ctx.invited())) return false;
      return !!(await ctx.account());
    }),

    // studyConnected(): studyUser() && accounts.services.study != null
    studyConnected: () => hit("studyConnected", async () => {
      if (!(await ctx.studyUser())) return false;
      const a = await ctx.account();
      const services = parseObject(a && a.services_json) || {};
      return services.study != null;
    }),

    // isTeacher(): isAdmin() && studyTeachers/{uid} && invitedTo('study')
    isTeacher: () => hit("isTeacher", async () => {
      if (!adminLogin || !(await ctx.invited())) return false;
      const row = await db.prepare("SELECT 1 AS x FROM study_teachers WHERE uid = ?").bind(uid).first();
      return !!row;
    }),

    // isContentEditor()
    isContentEditor: () => hit("isContentEditor", async () => {
      if (!adminLogin || !(await ctx.invited())) return false;
      const row = await db.prepare("SELECT 1 AS x FROM study_content_editors WHERE uid = ?").bind(uid).first();
      return !!row;
    }),

    // isStudyAdmin()
    isStudyAdmin: () => hit("isStudyAdmin", async () => {
      if (!adminLogin || !(await ctx.invited())) return false;
      const row = await db.prepare("SELECT 1 AS x FROM study_admins WHERE uid = ?").bind(uid).first();
      return !!row;
    }),

    school: (sid) => hit("school:" + sid, () => db.prepare(
      "SELECT school_id, owner_uid, name, created_at, updated_at FROM study_schools WHERE school_id = ?"
    ).bind(sid).first()),

    // isSchoolOwner(sid): isStudyAdmin() && studySchools/{sid}.ownerUid == uid
    isSchoolOwner: (sid) => hit("schoolOwner:" + sid, async () => {
      if (!(await ctx.isStudyAdmin())) return false;
      const s = await ctx.school(sid);
      return !!s && s.owner_uid === uid;
    }),

    // isSchoolStaff(sid): isAdmin() && studySchools/{sid}/staff/{uid} && invitedTo('study')
    isSchoolStaff: (sid) => hit("schoolStaff:" + sid, async () => {
      if (!adminLogin || !(await ctx.invited())) return false;
      const row = await db.prepare("SELECT 1 AS x FROM study_school_staff WHERE school_id = ? AND uid = ?").bind(sid, uid).first();
      return !!row;
    }),

    orgLink: (sid) => hit("orgLink:" + sid, () => db.prepare(
      "SELECT uid, school_id, person_id, role, teacher_pid, student_pid, code, joined_at FROM study_org_links WHERE uid = ? AND school_id = ?"
    ).bind(uid, sid).first()),

    // myPid(sid, role)
    myPid: async (sid, role) => linkPid(await ctx.orgLink(sid), role),

    person: (sid, pid) => hit("person:" + sid + ":" + pid, () => db.prepare(
      "SELECT school_id, person_id, name, role, status, note, claimed_by, claimed_at, legacy_class_id, legacy_staff, created_at, updated_at FROM study_people WHERE school_id = ? AND person_id = ?"
    ).bind(sid, pid).first()),

    // isOrgMemberAs(sid, pid, role)
    isOrgMemberAs: async (sid, pid, role) => {
      if (!pid) return false;
      const p = await ctx.person(sid, pid);
      if (!p) return false;
      if (p.claimed_by !== uid || p.role !== role || (p.status || "active") !== "active") return false;
      if (!adminLogin || !(await ctx.invited())) return false;
      return true;
    },

    // isOrgMember(sid, role)
    isOrgMember: async (sid, role) => {
      const pid = await ctx.myPid(sid, role);
      return ctx.isOrgMemberAs(sid, pid, role);
    },

    classRow: (cid) => hit("class:" + cid, () => db.prepare(
      "SELECT class_id, owner_uid, name, teacher_name, school_id, school_name, org_model, join_code, open, created_at, updated_at FROM study_classes WHERE class_id = ?"
    ).bind(cid).first()),

    // isClassTeacher(cid)
    isClassTeacher: (cid) => hit("classTeacher:" + cid, async () => {
      const row = await ctx.classRow(cid);
      if (!row) return false;
      const sid = row.school_id || "";
      if (!sid) return false;
      const pid = await ctx.myPid(sid, "teacher");
      if (!pid) return false;
      const t = await db.prepare("SELECT 1 AS x FROM study_class_teachers WHERE class_id = ? AND pid = ?").bind(cid, pid).first();
      if (!t) return false;
      return ctx.isOrgMemberAs(sid, pid, "teacher");
    }),

    // isClassEnrolled(cid)
    isClassEnrolled: (cid) => hit("classEnrolled:" + cid, async () => {
      const row = await ctx.classRow(cid);
      if (!row) return false;
      const sid = row.school_id || "";
      if (!sid) return false;
      const pid = await ctx.myPid(sid, "student");
      if (!pid) return false;
      const e = await db.prepare("SELECT 1 AS x FROM study_class_enrollments WHERE class_id = ? AND pid = ?").bind(cid, pid).first();
      if (!e) return false;
      return ctx.isOrgMemberAs(sid, pid, "student");
    }),

    // isClassLegacyOwner(cid): isTeacher() && class.ownerUid == uid && (schoolId == '' || isSchoolStaff(schoolId))
    isClassLegacyOwner: (cid) => hit("classLegacyOwner:" + cid, async () => {
      if (!(await ctx.isTeacher())) return false;
      const row = await ctx.classRow(cid);
      if (!row || row.owner_uid !== uid) return false;
      const sid = row.school_id || "";
      if (!sid) return true;
      return ctx.isSchoolStaff(sid);
    }),

    // isClassOwner(cid) = isClassTeacher || isClassLegacyOwner
    isClassOwner: async (cid) => (await ctx.isClassTeacher(cid)) || ctx.isClassLegacyOwner(cid),

    // isClassSchoolOwner(cid)
    isClassSchoolOwner: (cid) => hit("classSchoolOwner:" + cid, async () => {
      const row = await ctx.classRow(cid);
      if (!row) return false;
      const sid = row.school_id || "";
      if (!sid) return false;
      return ctx.isSchoolOwner(sid);
    }),

    // isClassManager(cid) = isClassOwner || (orgModel == true && isClassSchoolOwner)
    isClassManager: async (cid) => {
      if (await ctx.isClassOwner(cid)) return true;
      const row = await ctx.classRow(cid);
      return !!row && Number(row.org_model) === 1 && ctx.isClassSchoolOwner(cid);
    },

    // canSeeClass(cid) = isClassOwner || isClassSchoolOwner
    canSeeClass: async (cid) => (await ctx.isClassOwner(cid)) || ctx.isClassSchoolOwner(cid),

    // isClassMember(cid) = isClassEnrolled || (isAdmin() && members/{uid} && invitedTo('study'))
    isClassMember: (cid) => hit("classMember:" + cid, async () => {
      if (await ctx.isClassEnrolled(cid)) return true;
      if (!adminLogin || !(await ctx.invited())) return false;
      const m = await db.prepare("SELECT 1 AS x FROM study_class_members WHERE class_id = ? AND uid = ?").bind(cid, uid).first();
      return !!m;
    }),

    // ownsSlot(cid, sid): 提出・採点の ID（sid）が自分のものか
    ownsSlot: async (cid, sid) => {
      const row = await ctx.classRow(cid);
      if (!row) return false;
      const ssid = row.school_id || "";
      if (await ctx.isClassEnrolled(cid)) {
        const pid = await ctx.myPid(ssid, "student");
        if (pid) {
          const e = await db.prepare("SELECT slot_id FROM study_class_enrollments WHERE class_id = ? AND pid = ?").bind(cid, pid).first();
          const slot = e && e.slot_id ? e.slot_id : pid;
          if (slot === sid) return true;
        }
      }
      if (adminLogin && (await ctx.invited())) {
        const m = await db.prepare("SELECT profile_id FROM study_class_members WHERE class_id = ? AND uid = ?").bind(cid, uid).first();
        if (m) {
          const slot = m.profile_id || uid; // Firestore の data.get('profileId', auth.uid)
          if (slot === sid) return true;
        }
      }
      return false;
    }
  };
  return ctx;
}

// よく使う「DB が無ければ 503」の確認
export function dbMissing(env) {
  return !env || !env.DB;
}
