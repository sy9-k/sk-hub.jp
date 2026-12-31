// SK Study の Phase 5-C: data.sk-hub.jp（sk-hub-data）の SK Study API（/me/study/*・/study/*）を呼ぶ実装
//   ・study/cloud.js・study/org.js・study/org-migrate.js の関数を、新しい API の上に写したもの（関数名・引数・戻り値は同じ）
//   ・呼ぶ側（cloud.js など）は、切替フラグ STUDY_DATA_API_ENABLED が true のときだけ、ここを通す（false はこれまでどおり Firestore）
//   ・トークンは assets/hub/data-api.js の dataRequest（auth: true。新 Auth → Firebase の順で自動）に任せる
//   ・API の契約: work/sk-hub-phase4c/DESIGN.md。差分・注意は work/sk-hub-phase5c/DESIGN.md
//   ・Firebase は読み込まない（data-api.js も Firebase を持たない）。c / s は cloud.js の session()・ready() の結果
import { tx } from "./i18n.js";
import { dataRequest } from "../assets/hub/data-api.js";

const enc = (v) => encodeURIComponent(String(v == null ? "" : v));
// 認証つきで data.sk-hub.jp を呼ぶ（Authorization は data-api.js が付ける）
const req = (path, opts = {}) => dataRequest(path, { ...opts, auth: true });
const trim = (s, n) => String(s == null ? "" : s).trim().slice(0, n);
const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
const ms = (v) => (typeof v === "number" ? v : v && typeof v.toMillis === "function" ? v.toMillis() : null);
const byName = (a, b) => String(a.name).localeCompare(String(b.name), "ja");
const normCode = (s) => String(s || "").normalize("NFKC").toUpperCase().replace(/[^A-Z0-9]/g, "");
function fail(code, message) { const e = new Error(message); e.code = code; return e; }
function linkPid(link, role) {
  if (!link) return "";
  return link[`${role}Pid`] || (link.role === role ? link.personId || "" : "");
}

const SK_CONTENT_MAX_BYTES = 900000;

// =====================================================================
// cloud.js の関数（第 1 引数 s = cloud.js の ready() / session() の結果）
// =====================================================================

// ---------- SK認定コンテンツ ----------

export async function isContentEditor(s) {
  try {
    const r = await req(`/study/content-editors/${enc(s.user.uid)}`);
    return !!r.editor;
  } catch (e) {
    return false;
  }
}

export async function loadSkContent(s) {
  try {
    const r = await req("/study/sk-content");
    return (r.contents || []).map((x) => {
      let data = null;
      try { data = x.json ? JSON.parse(x.json) : null; } catch (e) { data = null; }
      return { kind: x.kind, ref: x.ref, deleted: !!x.deleted, data };
    }).filter((x) => (x.kind === "set" || x.kind === "course") && x.ref);
  } catch (e) {
    console.error(e);
    return [];
  }
}

export async function submitSkContent(s, kind, id, data, { deleted = false } = {}) {
  if (kind !== "set" && kind !== "course") throw new Error("kind");
  const json = deleted ? "" : JSON.stringify(data);
  if (new TextEncoder().encode(json).length > SK_CONTENT_MAX_BYTES) throw new Error(tx("内容が大きすぎて申請できません（約 900KB まで）。講座を分けてください。"));
  await req(`/study/sk-drafts/${enc(`${kind}__${id}`)}`, {
    method: "PUT",
    body: { kind, ref: String(id), deleted, json, title: String((data && data.title) || "").slice(0, 80), authorName: String(s.name || "").slice(0, 40) }
  });
}

export async function myDrafts(s) {
  try {
    const r = await req("/study/sk-drafts");
    // 開発者には全員の申請が返るので、自分の分だけにする（Firestore の where("author","==",uid) と同じ）
    return (r.drafts || []).filter((x) => x.author === s.user.uid).map((x) => {
      let data = null;
      try { data = x.json ? JSON.parse(x.json) : null; } catch (e) { data = null; }
      return { kind: x.kind, ref: x.ref, deleted: !!x.deleted, data, title: x.title || "" };
    });
  } catch (e) {
    console.error(e);
    return [];
  }
}

export async function withdrawDraft(s, kind, id) {
  try {
    await req(`/study/sk-drafts/${enc(`${kind}__${id}`)}`, { method: "DELETE" });
  } catch (e) {
    if (!e || e.status !== 404) throw e;
  }
}

// ---------- 生徒 ----------

export async function myClasses(s) {
  const r = await req("/me/study/classes");
  return r.classes || [];
}

export async function lookupCode(s, code) {
  const r = await req(`/study/join-codes/${enc(normCode(code))}`);
  if (!r.joinCode) throw fail("bad-code", tx("参加コードが見つかりません。"));
  return r.joinCode;
}

const slots = new Map();

export async function joinClass(s, info) {
  if (!info.profileId) throw fail("bad-code", tx("このコードは使えません。先生に新しいコードを聞いてください。"));
  try {
    await req("/study/join", { method: "POST", body: { code: normCode(info.code) } });
  } catch (e) {
    if (e && (e.status === 403 || e.status === 404 || e.status === 409)) {
      throw fail("closed", tx("参加できませんでした（このコードはもう使われているか、参加の受け付けが終わっているかもしれません）。"));
    }
    throw e;
  }
  slots.delete(info.classId);
}

export async function leaveClass(s, cid) {
  await req(`/me/study/classes/${enc(cid)}`, { method: "DELETE" }).catch(() => {});
  slots.delete(cid);
}

// 提出・採点の ID（クラスの生徒プロファイルの ID。なければ学校の名簿の生徒の ID、それもなければ UID）
export async function slotOf(s, cid) {
  if (slots.has(cid)) return slots.get(cid);
  const uid = s.user.uid;
  let id = uid;
  try {
    const r = await req(`/me/study/classes/${enc(cid)}`);
    if (r.class && r.class.profileId) id = r.class.profileId;
  } catch (e) { /* UID のまま */ }
  if (id === uid) {
    try {
      const c = (await req(`/study/classes/${enc(cid)}`)).class;
      if (c && c.orgModel === true && c.schoolId) {
        const o = (await req(`/me/study/orgs/${enc(c.schoolId)}`)).org;
        const sp = linkPid(o, "student");
        if (sp) id = sp;
      }
    } catch (e) { /* UID のまま */ }
  }
  slots.set(cid, id);
  return id;
}

export async function myProfileName(s, cid) {
  const uid = s.user.uid;
  try {
    const r = await req(`/me/study/classes/${enc(cid)}`);
    if (r.class && (r.class.profileName || r.class.name)) return r.class.profileName || r.class.name || s.name;
  } catch (e) { /* 下へ */ }
  if (uid) {
    try {
      const c = (await req(`/study/classes/${enc(cid)}`)).class;
      if (c && c.orgModel === true && c.schoolId) {
        const o = (await req(`/me/study/orgs/${enc(c.schoolId)}`)).org;
        const sp = linkPid(o, "student");
        if (sp) {
          const p = (await req(`/study/schools/${enc(c.schoolId)}/people/${enc(sp)}`)).person;
          if (p) return p.name;
        }
      }
    } catch (e) { /* 下へ */ }
  }
  return s.name;
}

export async function getClass(s, cid) {
  try {
    const r = await req(`/study/classes/${enc(cid)}`);
    if (!r.class) throw fail("not-found", "not-found");
    return r.class;
  } catch (e) {
    if (e && e.status === 404) throw fail("not-found", "not-found");
    throw e;
  }
}

export async function publishedAssignments(s, cid) {
  const r = await req(`/study/classes/${enc(cid)}/assignments`);
  return (r.assignments || []).filter((a) => a.published === true).sort((a, b) => (ms(b.createdAt) || 0) - (ms(a.createdAt) || 0));
}

export async function getAssignment(s, cid, aid) {
  try {
    const r = await req(`/study/classes/${enc(cid)}/assignments/${enc(aid)}`);
    if (!r.assignment) throw fail("not-found", "not-found");
    return r.assignment;
  } catch (e) {
    if (e && e.status === 404) throw fail("not-found", "not-found");
    throw e;
  }
}

export async function mySubmission(s, cid, aid) {
  const sid = await slotOf(s, cid);
  const r = await req(`/study/classes/${enc(cid)}/assignments/${enc(aid)}/submissions/${enc(sid)}`);
  return r.submission || null;
}

export async function myGrade(s, cid, aid) {
  const sid = await slotOf(s, cid);
  try {
    const r = await req(`/study/classes/${enc(cid)}/assignments/${enc(aid)}/grades/${enc(sid)}`);
    return r.grade || null;
  } catch (e) {
    if (e && (e.status === 403 || e.status === 404)) return null;
    throw e;
  }
}

export async function submit(s, cid, aid, score, data, { update = false } = {}) {
  const name = await myProfileName(s, cid);
  const json = JSON.stringify(data || {});
  if (json.length > 200000) throw new Error(tx("提出する内容が大きすぎます。"));
  const ok = Number(score.ok) || 0, total = Number(score.total) || 0;
  const body = { name: String(name).slice(0, 40), score: { ok, total }, data: json };
  const sid = await slotOf(s, cid);
  const path = `/study/classes/${enc(cid)}/assignments/${enc(aid)}/submissions/${enc(sid)}`;
  await req(path, { method: update ? "PATCH" : "POST", body });
}

// ---------- 指導者 ----------

export async function teacherState(s) {
  const uid = s.user.uid;
  const [t, a, ad, st] = await Promise.all([
    req(`/study/teachers/${enc(uid)}`).catch(() => null),
    req(`/study/teacher-apps/${enc(uid)}`).catch(() => null),
    req(`/study/admins/${enc(uid)}`).catch(() => null),
    req("/me/study/staff").catch(() => null)
  ]);
  // 学校から外されていたら、学校の読み取りが断られる。その学校は一覧に出さない
  const schools = (await Promise.all(((st && st.staff) || []).map(async (d) => {
    try { const r = await req(`/study/schools/${enc(d.id)}`); return r.school ? { id: r.school.id, name: r.school.name } : null; } catch (e) { return null; }
  }))).filter(Boolean);
  return { teacher: (t && t.teacher) || null, app: (a && a.app) || null, admin: (ad && ad.admin) || null, schools };
}

export async function applyTeacher(s, { name, org, purpose }) {
  await req(`/study/teacher-apps/${enc(s.user.uid)}`, {
    method: "PUT",
    body: { name: String(name).trim().slice(0, 40), org: String(org || "").trim().slice(0, 80), purpose: String(purpose || "").trim().slice(0, 500) }
  });
}

export async function cancelTeacherApp(s) {
  try {
    await req(`/study/teacher-apps/${enc(s.user.uid)}`, { method: "DELETE" });
  } catch (e) {
    if (!e || e.status !== 404) throw e;
  }
}

export async function teacherClasses(s) {
  const r = await req("/study/classes");
  return r.classes || [];
}

export async function createClass(s, name, teacherName, schoolId) {
  const r = await req("/study/classes", {
    method: "POST",
    body: { name: String(name).trim().slice(0, 60), teacherName: String(teacherName || "").slice(0, 40), schoolId: String(schoolId) }
  });
  return r.class.id;
}

export async function updateClass(s, cls, patch) {
  // patch は { open } か { name }（従来のクラス）。orgModel の切り替えは org-migrate の API を使う
  const body = {};
  for (const k of ["name", "teacherName", "open"]) if (k in patch) body[k] = patch[k];
  await req(`/study/classes/${enc(cls.id)}`, { method: "PATCH", body });
}

export async function renewCode(s, cls) {
  const r = await req(`/study/classes/${enc(cls.id)}/join-code`, { method: "POST" });
  return r.joinCode;
}

export async function deleteClass(s, cls) {
  await req(`/study/classes/${enc(cls.id)}`, { method: "DELETE" });
}

export async function members(s, cid) {
  const r = await req(`/study/classes/${enc(cid)}/members`);
  return r.members || [];
}

export async function removeMember(s, cid, uid) {
  try {
    await req(`/study/classes/${enc(cid)}/members/${enc(uid)}`, { method: "DELETE" });
  } catch (e) {
    if (!e || e.status !== 404) throw e;
  }
}

// ---------- 総合管理者 → 学校 → 先生 ----------

export async function lookupStaffCode(s, code) {
  const r = await req(`/study/staff-codes/${enc(normCode(code))}`);
  if (!r.staffCode) throw fail("bad-code", tx("コードが見つかりません。"));
  return r.staffCode;
}

export async function redeemStaffCode(s, info) {
  if (info.claimedBy) throw fail("bad-code", tx("このコードはもう使われています。"));
  try {
    await req(`/study/staff-codes/${enc(normCode(info.code))}/redeem`, { method: "POST" });
  } catch (e) {
    if (e && (e.status === 403 || e.status === 404 || e.status === 409)) {
      throw fail("bad-code", tx("使えませんでした（このコードはもう使われているか、取り消されたかもしれません）。"));
    }
    throw e;
  }
}

export async function myStaffCodes(s) {
  const r = await req("/study/staff-codes");
  // 開発者には全員のコードが返るので、自分が作ったものだけにする（Firestore の where("ownerUid","==",uid) と同じ）
  return (r.staffCodes || []).filter((c) => c.ownerUid === s.user.uid).map((c) => ({ ...c, id: c.code }));
}

export async function issueStaffCodes(s, role, names, school = null) {
  const list = [...new Set(names.map((n) => String(n).trim().slice(0, 40)).filter(Boolean))];
  for (const name of list) {
    const body = { role, name, ...(role === "teacher" ? { schoolId: school.id, schoolName: school.name } : {}) };
    await req("/study/staff-codes", { method: "POST", body });
  }
  return list.length;
}

export async function deleteStaffCode(s, code) {
  try {
    await req(`/study/staff-codes/${enc(code)}`, { method: "DELETE" });
  } catch (e) {
    if (!e || e.status !== 404) throw e;
  }
}

export async function mySchools(s) {
  const r = await req("/study/schools");
  // 開発者には全部返るので、自分の学校だけにする（Firestore の where("ownerUid","==",uid) と同じ）
  return (r.schools || []).filter((x) => x.ownerUid === s.user.uid);
}

export async function getSchool(s, sid) {
  try {
    const r = await req(`/study/schools/${enc(sid)}`);
    if (!r.school) throw fail("not-found", "not-found");
    return r.school;
  } catch (e) {
    if (e && e.status === 404) throw fail("not-found", "not-found");
    throw e;
  }
}

export async function createSchool(s, name) {
  const r = await req("/study/schools", { method: "POST", body: { name: String(name).trim().slice(0, 60) } });
  return r.school.id;
}

export async function renameSchool(s, school, name) {
  await req(`/study/schools/${enc(school.id)}`, { method: "PATCH", body: { name: String(name).trim().slice(0, 60) } });
}

export async function deleteSchool(s, school) {
  try {
    await req(`/study/schools/${enc(school.id)}`, { method: "DELETE" });
  } catch (e) {
    if (e && e.status === 409) throw new Error(tx("クラスが残っている学校は削除できません。先にクラスを削除してください。"));
    throw e;
  }
}

export async function schoolStaff(s, sid) {
  const r = await req(`/study/schools/${enc(sid)}/staff`);
  return r.staff || [];
}

export async function renameStaff(s, sid, uid, name) {
  const n = trim(name, 40);
  if (!n) throw new Error(tx("名前を入れてください。"));
  await req(`/study/schools/${enc(sid)}/staff/${enc(uid)}`, { method: "PATCH", body: { name: n } });
}

export async function removeStaff(s, sid, uid) {
  try {
    await req(`/study/schools/${enc(sid)}/staff/${enc(uid)}`, { method: "DELETE" });
  } catch (e) {
    if (!e || e.status !== 404) throw e;
  }
}

export async function schoolClasses(s, sid) {
  const r = await req(`/study/classes?schoolId=${enc(sid)}`);
  return r.classes || [];
}

// ---------- プロファイルと学習の記録 ----------

export async function staffProfiles(s) {
  const ts = await teacherState(s);
  const out = [];
  if (ts.admin) out.push({ id: "admin", name: ts.admin.name, orgName: tx("総合管理者") });
  for (const sc of ts.schools) {
    const mine = await req(`/study/schools/${enc(sc.id)}/staff/${enc(s.user.uid)}`).catch(() => null);
    const name = mine && mine.staff && mine.staff.name ? mine.staff.name : ts.teacher ? ts.teacher.name : ts.admin ? ts.admin.name : tx("先生");
    out.push({ id: `staff-${sc.id}`, name, orgName: tx("{name} の先生", { name: sc.name }) });
  }
  return out;
}

export async function loadRecords(s, ctx) {
  const r = await req(`/me/study/records/${enc(ctx)}`);
  if (!r.record) return null;
  const d = r.record;
  const parse = (v, fb) => { try { return JSON.parse(v || "null") || fb; } catch (e) { return fb; } };
  return { progress: parse(d.progress, {}), days: parse(d.days, {}), tests: parse(d.tests, []) };
}

export async function saveRecords(s, ctx, rec) {
  const body = { progress: JSON.stringify(rec.progress || {}), days: JSON.stringify(rec.days || {}), tests: JSON.stringify(rec.tests || []) };
  if (body.progress.length > 600000 || body.days.length > 50000 || body.tests.length > 200000) throw new Error(tx("記録が大きすぎて保存できません。"));
  try {
    await req(`/me/study/records/${enc(ctx)}`, { method: "PUT", body });
  } catch (e) {
    if (e && e.status === 413) throw new Error(tx("記録が大きすぎて保存できません。"));
    throw e;
  }
}

// ---------- 生徒プロファイル（名簿） ----------

export async function profiles(s, cid) {
  const r = await req(`/study/classes/${enc(cid)}/profiles`);
  return r.profiles || [];
}

export async function roster(s, cid) {
  const cls = await getClass(s, cid).catch(() => null);
  if (cls && cls.orgModel === true) return orgRoster(s, cls);
  const [ps, ms_] = await Promise.all([profiles(s, cid), members(s, cid)]);
  const linked = new Set(ps.map((p) => p.claimedBy).filter(Boolean));
  return [
    ...ps.map((p) => ({ id: p.id, name: p.name, claimed: !!p.claimedBy, profile: p })),
    ...ms_.filter((m) => !m.profileId && !linked.has(m.id)).map((m) => ({ id: m.id, name: m.name, claimed: true, legacy: true }))
  ];
}

export async function createProfiles(s, cls, names) {
  const list = [...new Set(names.map((n) => String(n).trim().slice(0, 40)).filter(Boolean))];
  for (const group of chunks(list, 150)) {
    try {
      await req(`/study/classes/${enc(cls.id)}/profiles`, { method: "POST", body: { names: group } });
    } catch (e) {
      if (e && (e.status === 400 || e.status === 409)) throw new Error(tx("プロファイルを作れませんでした。もう一度ためしてください（コードが重なったときも、やり直すと直ります）。"));
      throw e;
    }
  }
  return list.length;
}

export async function renameProfile(s, cls, p, name) {
  const nm = trim(name, 40);
  if (!nm) return;
  // 未結びつけのプロファイルは、API が名前と一緒に専用コードも作り直す（Firestore の resetProfile と同じ）
  await req(`/study/classes/${enc(cls.id)}/profiles/${enc(p.id)}`, { method: "PATCH", body: { name: nm } });
}

export async function resetProfile(s, cls, p, { release = false, name = p.name } = {}) {
  const r = await req(`/study/classes/${enc(cls.id)}/profiles/${enc(p.id)}/reset`, {
    method: "POST",
    body: { release: !!release, name: trim(name == null ? p.name : name, 40) }
  });
  return r.code;
}

export async function deleteProfile(s, cls, p) {
  await req(`/study/classes/${enc(cls.id)}/profiles/${enc(p.id)}`, { method: "DELETE" });
}

export async function allAssignments(s, cid) {
  const r = await req(`/study/classes/${enc(cid)}/assignments`);
  return r.assignments || [];
}

export async function saveAssignment(s, cid, aid, data, existing = null) {
  const body = {
    kind: data.kind, title: String(data.title).trim().slice(0, 80),
    due: data.due ? Math.floor(Number(data.due)) : null,
    published: !!data.published, resultsOpen: !!data.resultsOpen, noCopy: !!data.noCopy
  };
  if (data.answerKey) body.answerKey = String(data.answerKey).slice(0, 64);
  if (data.set) body.set = data.set;
  if (data.test) body.test = data.test;
  if (data.print) body.print = data.print;
  if (aid) {
    const r = await req(`/study/classes/${enc(cid)}/assignments/${enc(aid)}`, { method: "PATCH", body });
    return r.assignment.id;
  }
  const r = await req(`/study/classes/${enc(cid)}/assignments`, { method: "POST", body });
  return r.assignment.id;
}

export async function deleteAssignment(s, cid, aid) {
  try {
    await req(`/study/classes/${enc(cid)}/assignments/${enc(aid)}`, { method: "DELETE" });
  } catch (e) {
    if (!e || e.status !== 404) throw e;
  }
}

// ---------- お知らせ ----------

export async function announcements(s, cid) {
  const r = await req(`/study/classes/${enc(cid)}/announcements`);
  return r.announcements || [];
}

export async function saveAnnouncement(s, cid, nid, data, existing = null) {
  const body = { title: String(data.title).trim().slice(0, 80), body: String(data.body || "").trim().slice(0, 2000), pinned: !!data.pinned };
  if (nid) {
    const r = await req(`/study/classes/${enc(cid)}/announcements/${enc(nid)}`, { method: "PATCH", body });
    return r.announcement.id;
  }
  const r = await req(`/study/classes/${enc(cid)}/announcements`, { method: "POST", body });
  return r.announcement.id;
}

export async function deleteAnnouncement(s, cid, nid) {
  try {
    await req(`/study/classes/${enc(cid)}/announcements/${enc(nid)}`, { method: "DELETE" });
  } catch (e) {
    if (!e || e.status !== 404) throw e;
  }
}

export async function submissions(s, cid, aid) {
  const [subs, gs] = await Promise.all([
    req(`/study/classes/${enc(cid)}/assignments/${enc(aid)}/submissions`),
    req(`/study/classes/${enc(cid)}/assignments/${enc(aid)}/grades`)
  ]);
  const g = new Map((gs.grades || []).map((x) => [x.id, x]));
  return (subs.submissions || []).map((x) => ({ ...x, grade: g.get(x.id) || null }));
}

export async function resetSubmission(s, cid, aid, uid) {
  await req(`/study/classes/${enc(cid)}/assignments/${enc(aid)}/submissions/${enc(uid)}`, { method: "DELETE" }).catch((e) => { if (!e || e.status !== 404) throw e; });
  await req(`/study/classes/${enc(cid)}/assignments/${enc(aid)}/grades/${enc(uid)}`, { method: "DELETE" }).catch((e) => { if (!e || e.status !== 404) throw e; });
}

export async function saveGrade(s, cid, aid, uid, { ok, total, marks, note = "" }) {
  await req(`/study/classes/${enc(cid)}/assignments/${enc(aid)}/grades/${enc(uid)}`, {
    method: "PUT",
    body: { ok: Number(ok), total: Number(total), marks: JSON.stringify(marks || {}).slice(0, 20000), note: String(note || "").slice(0, 1000) }
  });
}

// =====================================================================
// org.js の関数（第 1 引数 c = cloud.js の ready() の結果）
// =====================================================================

export async function myOrgs(c) {
  const r = await req("/me/study/orgs");
  return r.orgs || [];
}

export async function lookupOrgCode(c, code) {
  const r = await req(`/study/join-codes/${enc(normCode(code))}`);
  const d = r.joinCode;
  if (!d) throw fail("bad-code", tx("コードが見つかりません。"));
  if (!d.schoolId || !d.personId) throw fail("not-org-code", tx("このコードは、クラスの参加コードです。"));
  return d;
}

export async function joinOrg(c, info) {
  try {
    await req("/study/join", { method: "POST", body: { code: normCode(info.code) } });
  } catch (e) {
    if (e && (e.status === 403 || e.status === 404 || e.status === 409)) {
      throw fail("closed", tx("入れませんでした（このコードはもう使われているか、停止されているかもしれません）。"));
    }
    throw e;
  }
}

export async function leaveOrg(c, sid) {
  await req(`/me/study/orgs/${enc(sid)}`, { method: "DELETE" }).catch((e) => { if (!e || (e.status !== 404 && e.status !== 403)) throw e; });
}

export async function myPerson(c, sid, pid) {
  try {
    const r = await req(`/study/schools/${enc(sid)}/people/${enc(pid)}`);
    return r.person || null;
  } catch (e) {
    return null;
  }
}

export async function personClasses(c, sid, pid) {
  const r = await req(`/study/schools/${enc(sid)}/people/${enc(pid)}/classes`);
  return r.classes || [];
}

export async function schoolPeople(c, sid, role = "") {
  const r = await req(`/study/schools/${enc(sid)}/people${role ? `?role=${enc(role)}` : ""}`);
  return r.people || [];
}

export async function peopleCodes(c, sid, people) {
  const out = new Map();
  await Promise.all(people.filter((p) => !p.claimedBy).map(async (p) => {
    try {
      const r = await req(`/study/schools/${enc(sid)}/people/${enc(p.id)}/code`);
      if (r.code && r.code.code) out.set(p.id, r.code.code);
    } catch (e) { /* 無ければ入れない */ }
  }));
  return out;
}

export async function createPeople(c, school, role, names) {
  if (!["student", "teacher"].includes(role)) throw fail("bad-role", tx("役割がまちがっています。"));
  const list = [...new Set(names.map((n) => trim(n, 40)).filter(Boolean))];
  const made = [];
  for (const group of chunks(list, 100)) {
    try {
      const r = await req(`/study/schools/${enc(school.id)}/people`, { method: "POST", body: { role, names: group } });
      made.push(...(r.people || []));
    } catch (e) {
      if (e && (e.status === 400 || e.status === 409)) throw new Error(tx("名簿を作れませんでした。もう一度ためしてください。"));
      throw e;
    }
  }
  return made;
}

export async function renamePerson(c, school, person, name) {
  const n = trim(name, 40);
  if (!n) throw fail("empty", tx("名前を入れてください。"));
  const r = await req(`/study/schools/${enc(school.id)}/people/${enc(person.id)}`, { method: "PATCH", body: { name: n } });
  return r.code || null;
}

export async function reissueCode(c, school, person, name = person.name) {
  if (person.claimedBy) throw fail("claimed", tx("もう使われているユーザーのコードは作り直せません。先に結びつけを外してください。"));
  try {
    const r = await req(`/study/schools/${enc(school.id)}/people/${enc(person.id)}/code`, { method: "POST", body: { name: trim(name == null ? person.name : name, 40) } });
    return r.code;
  } catch (e) {
    if (e && e.status === 409) throw fail("claimed", tx("もう使われているユーザーのコードは作り直せません。先に結びつけを外してください。"));
    throw e;
  }
}

export async function setPersonStatus(c, sid, person, status) {
  if (!["active", "suspended"].includes(status)) throw fail("bad-status", tx("状態がまちがっています。"));
  await req(`/study/schools/${enc(sid)}/people/${enc(person.id)}`, { method: "PATCH", body: { status } });
}

export async function releasePerson(c, school, person) {
  const r = await req(`/study/schools/${enc(school.id)}/people/${enc(person.id)}`, { method: "PATCH", body: { release: true } });
  return r.code;
}

export async function deletePerson(c, school, person) {
  try {
    await req(`/study/schools/${enc(school.id)}/people/${enc(person.id)}`, { method: "DELETE" });
  } catch (e) {
    if (!e || e.status !== 404) throw e;
  }
}

export async function deleteSchoolPeople(c, school) {
  const people = await schoolPeople(c, school.id);
  for (const p of people) await deletePerson(c, school, p);
}

export async function orgClasses(c, sid) {
  const r = await req(`/study/classes?schoolId=${enc(sid)}`);
  return (r.classes || []).filter((k) => k.orgModel === true).sort((a, b) => (ms(b.createdAt) || 0) - (ms(a.createdAt) || 0));
}

export async function createOrgClass(c, school, name, { me = null } = {}) {
  const n = trim(name, 60);
  if (!n) throw fail("empty", tx("クラスの名前を入れてください。"));
  const body = { name: n, schoolId: school.id, orgModel: true, ...(me ? { teacherName: trim(me.name, 40) } : {}) };
  const r = await req("/study/classes", { method: "POST", body });
  return r.class.id;
}

export async function renameOrgClass(c, cls, name) {
  const n = trim(name, 60);
  if (!n) throw fail("empty", tx("クラスの名前を入れてください。"));
  await req(`/study/classes/${enc(cls.id)}`, { method: "PATCH", body: { name: n } });
}

export async function classPeople(c, cid) {
  const [t, s] = await Promise.all([
    req(`/study/classes/${enc(cid)}/teachers`),
    req(`/study/classes/${enc(cid)}/enrollments`).catch(() => ({ enrollments: [] }))
  ]);
  return { teachers: (t.teachers || []).slice().sort(byName), students: (s.enrollments || []).slice().sort(byName) };
}

export async function syncTeacherName(c, cid, teachers = null) {
  const list = teachers || (await classPeople(c, cid)).teachers;
  const name = trim(list.map((t) => t.name).join("・"), 40);
  const cur = await req(`/study/classes/${enc(cid)}`).catch(() => null);
  if (!cur || !cur.class || cur.class.teacherName === name) return name;
  await req(`/study/classes/${enc(cid)}`, { method: "PATCH", body: { teacherName: name } }).catch(() => {});
  return name;
}

export async function enrollPeople(c, cls, persons, role = "student", { slots: slotMap = null } = {}) {
  const todo = persons.filter((p) => p.role === role && (p.status || "active") === "active");
  if (!todo.length) return 0;
  let made = 0;
  for (const group of chunks(todo, 100)) {
    const ids = group.map((p) => p.id);
    const slotsBody = {};
    if (role !== "teacher" && slotMap) {
      for (const id of ids) {
        const slot = slotMap.get ? slotMap.get(id) : slotMap[id];
        if (slot && slot !== id) slotsBody[id] = slot;
      }
    }
    const path = `/study/classes/${enc(cls.id)}/${role === "teacher" ? "teachers" : "enrollments"}`;
    const body = { personIds: ids, ...(Object.keys(slotsBody).length ? { slots: slotsBody } : {}) };
    try {
      const r = await req(path, { method: "POST", body });
      made += ((role === "teacher" ? r.teachers : r.enrollments) || []).length;
    } catch (e) {
      if (e && e.status === 409) continue; // すでに入っている人は飛ばす（Firestore 版と同じ）
      throw e;
    }
  }
  if (role === "teacher" && made) await syncTeacherName(c, cls.id);
  return made;
}

export async function unenroll(c, cid, sid, pid, role = "student") {
  const path = `/study/classes/${enc(cid)}/${role === "teacher" ? "teachers" : "enrollments"}/${enc(pid)}`;
  try {
    await req(path, { method: "DELETE" });
  } catch (e) {
    if (!e || e.status !== 404) throw e;
  }
}

export async function teacherClassesOf(c, sid, pid) {
  const mine = (await personClasses(c, sid, pid)).filter((k) => k.role === "teacher");
  const rows = await Promise.all(mine.map((k) => req(`/study/classes/${enc(k.id)}`).then((r) => r.class).catch(() => null)));
  return rows.filter(Boolean);
}

export async function deleteOrgClass(c, cls) {
  await req(`/study/classes/${enc(cls.id)}`, { method: "DELETE" });
}

export async function isTeacherOf(c, cls) {
  if (!cls || !cls.schoolId) return false;
  try {
    const o = (await req(`/me/study/orgs/${enc(cls.schoolId)}`)).org;
    const pid = linkPid(o, "teacher");
    if (!pid) return false;
    const r = await req(`/study/classes/${enc(cls.id)}/teachers`);
    return (r.teachers || []).some((t) => t.id === pid);
  } catch (e) {
    return false;
  }
}

export async function orgRoster(c, cls) {
  const [cp, people] = await Promise.all([classPeople(c, cls.id), schoolPeople(c, cls.schoolId)]);
  const claimed = new Map(people.map((p) => [p.id, !!p.claimedBy]));
  return cp.students.map((e) => ({ id: e.slotId || e.id, personId: e.id, name: e.name, claimed: !!claimed.get(e.id), org: true }));
}

// =====================================================================
// org-migrate.js の関数
// =====================================================================

async function legacyClasses(c, sid) {
  const r = await req(`/study/classes?schoolId=${enc(sid)}`);
  return (r.classes || []).filter((k) => !!k.joinCode).sort((a, b) => (ms(a.createdAt) || 0) - (ms(b.createdAt) || 0));
}

export async function planMigration(c, school) {
  const [classes, people, staffRes, codesRes] = await Promise.all([
    legacyClasses(c, school.id),
    schoolPeople(c, school.id),
    req(`/study/schools/${enc(school.id)}/staff`),
    req(`/study/staff-codes?schoolId=${enc(school.id)}`)
  ]);
  const staff = staffRes.staff || [];
  const pendingCodes = (codesRes.staffCodes || []).filter((x) => x.schoolId === school.id && !x.claimedBy && x.role === "teacher");
  const profiles = await Promise.all(classes.map((k) => req(`/study/classes/${enc(k.id)}/profiles`).then((r) => r.profiles || [])));
  const enrolled = await Promise.all(classes.map((k) => classPeople(c, k.id)));

  const byId = new Map(people.map((p) => [p.id, p]));
  const studentByUid = new Map(people.filter((p) => p.role === "student" && p.claimedBy).map((p) => [p.claimedBy, p]));
  const teacherByUid = new Map(people.filter((p) => p.role === "teacher" && p.claimedBy).map((p) => [p.claimedBy, p]));
  const newStudents = [];
  const conflicts = [];
  const warnings = [];

  const planned = classes.map((k, i) => {
    const haveStudents = new Set(enrolled[i].students.map((e) => e.id));
    const haveTeachers = new Set(enrolled[i].teachers.map((e) => e.id));
    const rows = [];
    for (const pr of profiles[i]) {
      let person = null;
      if (pr.claimedBy) {
        person = studentByUid.get(pr.claimedBy) || null;
        if (!person) {
          const there = byId.get(pr.id);
          if (there) { conflicts.push({ cls: k, profile: pr, reason: tx("移行のあとに、従来のコードで結びついたプロファイルです。結びつけを外して、新しいコードで入り直してください。") }); continue; }
          person = { id: pr.id, name: pr.name, role: "student", claimedBy: pr.claimedBy, status: "active", legacyClassId: k.id, isNew: true };
          studentByUid.set(pr.claimedBy, person);
          newStudents.push(person);
        } else if (person.name !== pr.name) {
          warnings.push(tx("{name}: 「{name2}」は、同じアカウントの名簿の名前「{name3}」と書き方がちがいます（名簿の名前を使います）", { name: k.name, name2: pr.name, name3: person.name }));
        }
      } else {
        person = byId.get(pr.id) || null;
        if (!person) {
          person = { id: pr.id, name: pr.name, role: "student", claimedBy: null, status: "active", isNew: true };
          byId.set(pr.id, person);
          newStudents.push(person);
        }
      }
      rows.push({ profile: pr, person, slotId: person.id !== pr.id ? pr.id : null, enrolled: haveStudents.has(person.id) });
    }
    return { cls: k, rows, haveTeachers };
  });

  const newTeachers = [];
  for (const s of staff) {
    if (teacherByUid.has(s.id) || byId.has(s.id)) continue;
    const t = { id: s.id, name: s.name, role: "teacher", claimedBy: s.id, status: "active", legacyStaff: true, isNew: true };
    teacherByUid.set(s.id, t);
    newTeachers.push(t);
  }
  const pendingTeachers = pendingCodes.map((x) => ({ staffCode: x.code, name: x.name }));

  const classRows = planned.map(({ cls, rows, haveTeachers }) => {
    const teacher = teacherByUid.get(cls.ownerUid) || null;
    if (!teacher) warnings.push(tx("{name}: 担任（クラスを作った先生）が、学校の先生名簿にいません。担任なしで移します", { name: cls.name }));
    return {
      cls, teacher, rows,
      convert: cls.orgModel !== true,
      addTeacher: !!teacher && !haveTeachers.has(teacher.id),
      addStudents: rows.filter((r) => !r.enrolled).length
    };
  });
  const totals = {
    classes: classRows.length,
    classesToConvert: classRows.filter((x) => x.convert).length,
    newStudents: newStudents.length,
    newStudentsClaimed: newStudents.filter((p) => p.claimedBy).length,
    newStudentsPending: newStudents.filter((p) => !p.claimedBy).length,
    newTeachers: newTeachers.length,
    pendingTeachers: pendingTeachers.length,
    enrollments: classRows.reduce((n, x) => n + x.addStudents, 0),
    teacherLinks: classRows.filter((x) => x.addTeacher).length,
    merged: classRows.reduce((n, x) => n + x.rows.filter((r) => r.slotId).length, 0)
  };
  totals.writes = totals.newStudentsClaimed + totals.newStudentsPending * 3 + totals.newTeachers + totals.pendingTeachers * 4 + totals.enrollments * 2 + totals.teacherLinks * 2 + totals.classesToConvert;
  totals.done = !totals.newStudents && !totals.newTeachers && !totals.pendingTeachers && !totals.enrollments && !totals.teacherLinks && !totals.classesToConvert && !conflicts.length;
  return { school, classes: classRows, newStudents, newTeachers, pendingTeachers, conflicts, warnings, totals };
}

export async function runMigration(c, school, plan, { onProgress = () => {} } = {}) {
  let step = 0;
  const total = plan.newStudents.length + plan.newTeachers.length + plan.pendingTeachers.length + plan.classes.length;
  const tick = (what, n = 1) => { step += n; onProgress({ step, total, what }); };
  const peoplePath = `/study/schools/${enc(school.id)}/people`;

  // 1. 生徒のユーザー（ID はプロファイルと同じ。結びつきずみは移行の証拠 legacyClassId を付ける）
  for (const p of plan.newStudents) {
    const body = { name: p.name, role: "student", personId: p.id, ...(p.claimedBy ? { claimedBy: p.claimedBy, legacyClassId: p.legacyClassId } : {}) };
    await req(peoplePath, { method: "POST", body });
  }
  if (plan.newStudents.length) tick(tx("生徒のユーザー"), plan.newStudents.length);

  // 2. 先生のユーザー（学校の先生名簿から。ID は UID。legacyStaff が移行の証拠）
  for (const t of plan.newTeachers) {
    await req(peoplePath, { method: "POST", body: { name: t.name, role: "teacher", personId: t.id, claimedBy: t.claimedBy, legacyStaff: true } });
  }
  if (plan.newTeachers.length) tick(tx("先生のユーザー"), plan.newTeachers.length);

  // 3. コード待ちの先生: 名簿に入れて新しいコードを付け、従来の（先生の）コードを消す
  for (const t of plan.pendingTeachers) {
    await req(peoplePath, { method: "POST", body: { name: t.name, role: "teacher" } });
    await req(`/study/staff-codes/${enc(t.staffCode)}`, { method: "DELETE" }).catch((e) => { if (!e || e.status !== 404) throw e; });
    tick(tx("コード待ちの先生"));
  }

  // 4. クラス: 組織モデルに切りかえ → 担任 → 在籍
  for (const row of plan.classes) {
    const k = { id: row.cls.id, name: row.cls.name, schoolId: school.id };
    if (row.convert) await req(`/study/classes/${enc(k.id)}`, { method: "PATCH", body: { orgModel: true, open: false, schoolName: String(school.name).slice(0, 60) } });
    if (row.addTeacher) await enrollPeople(c, k, [row.teacher], "teacher");
    const todo = row.rows.filter((r) => !r.enrolled);
    if (todo.length) {
      const slots = new Map(todo.filter((r) => r.slotId).map((r) => [r.person.id, r.slotId]));
      await enrollPeople(c, k, todo.map((r) => r.person), "student", { slots });
    }
    tick(tx("クラス「{name}」", { name: k.name }));
  }
  return { ok: true, uid: c.user.uid };
}

export async function rollbackClass(c, cls, { open = false } = {}) {
  await req(`/study/classes/${enc(cls.id)}`, { method: "PATCH", body: { orgModel: false, open: !!open } });
}

// 本人のログイン時: 「入っている学校」の目印を作る（従来のクラスに入っていた生徒・学校の先生）
export async function adoptOrgLinks(c) {
  const uid = c.user.uid;
  const [mine, classLinks, staffLinks] = await Promise.all([
    req("/me/study/orgs"),
    req("/me/study/classes"),
    req("/me/study/staff")
  ]);
  const schools = new Map();
  for (const d of staffLinks.staff || []) schools.set(d.id, { name: d.schoolName || "", from: "teacher" });
  await Promise.all((classLinks.classes || []).map(async (d) => {
    const cls = await req(`/study/classes/${enc(d.id)}`).then((r) => r.class).catch(() => null);
    if (!cls || cls.orgModel !== true || !cls.schoolId) return;
    const sid = cls.schoolId;
    if (!schools.has(sid)) schools.set(sid, { name: cls.schoolName || "", from: "student" });
    else if (!schools.get(sid).name) schools.get(sid).name = cls.schoolName || "";
  }));
  const made = [];
  const linkOf = new Map((mine.orgs || []).map((o) => [o.id, o]));
  for (const [sid, info] of schools) {
    const r = await req(`/study/schools/${enc(sid)}/people?mine=1`).catch(() => null);
    const list = (r && r.people) || [];
    if (!list.length) continue;
    const t = list.find((p) => p.role === "teacher");
    const st = list.find((p) => p.role === "student");
    const old = linkOf.get(sid) || null;
    const oldT = linkPid(old, "teacher"), oldS = linkPid(old, "student");
    if (old && (!t || oldT === t.id) && (!st || oldS === st.id)) continue;
    const primary = old && old.personId ? { personId: old.personId, role: old.role } : (list.find((p) => p.role === info.from) || list[0]);
    const body = {
      personId: primary.personId || primary.id, role: primary.role,
      ...(t ? { teacherPid: t.id } : {}), ...(st ? { studentPid: st.id } : {})
    };
    await req(`/me/study/orgs/${enc(sid)}`, { method: "PUT", body });
    made.push(sid);
  }
  return made;
}

// まとめて呼べるようにしておく（cloud.js・org.js・org-migrate.js の import を 1 つにする）
export const apiStudy = {
  isContentEditor, loadSkContent, submitSkContent, myDrafts, withdrawDraft,
  myClasses, lookupCode, joinClass, leaveClass, myProfileName, getClass, publishedAssignments, getAssignment, mySubmission, myGrade, submit,
  teacherState, applyTeacher, cancelTeacherApp, teacherClasses, createClass, updateClass, renewCode, deleteClass, members, removeMember,
  lookupStaffCode, redeemStaffCode, myStaffCodes, issueStaffCodes, deleteStaffCode, mySchools, getSchool, createSchool, renameSchool, deleteSchool,
  schoolStaff, renameStaff, removeStaff, schoolClasses, staffProfiles, loadRecords, saveRecords,
  profiles, roster, createProfiles, renameProfile, resetProfile, deleteProfile, allAssignments, saveAssignment, deleteAssignment,
  announcements, saveAnnouncement, deleteAnnouncement, submissions, resetSubmission, saveGrade
};

export const apiOrg = {
  myOrgs, lookupOrgCode, joinOrg, leaveOrg, myPerson, personClasses, schoolPeople, peopleCodes, createPeople, renamePerson, reissueCode,
  setPersonStatus, releasePerson, deletePerson, deleteSchoolPeople, orgClasses, createOrgClass, renameOrgClass, classPeople, enrollPeople,
  unenroll, teacherClassesOf, deleteOrgClass, isTeacherOf, orgRoster, syncTeacherName
};

export const apiMigrate = { planMigration, runMigration, rollbackClass, adoptOrgLinks };
