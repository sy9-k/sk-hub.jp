// node --experimental-sqlite study/api.test.mjs
// Phase 5-C: SK Study フロントの新 API 切替（study/api.js）のテスト。
// ・node:sqlite の :memory: D1 シム＋メモリのレート制限で、実際の _workers/hub-data の SK Study API を呼ぶ（外部通信なし）
// ・dual verify の JWKS は globalThis.fetch を差し替えて返す（study.test.mjs と同じ方式。使い捨て鍵だけ）
// ・テストデータはすべて架空（uid・メール・名前はこのファイルの中だけ）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../_workers/hub-data/src/worker.js";
import { matchStudyRoute } from "../_workers/hub-data/src/study-routes.js";
import { signJwt, publicJwksList } from "../_workers/auth/src/jwt.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");

// i18n.js は window.SKI18N を読む（node では空の window を置く）
globalThis.window = globalThis.window || {};

let passed = 0;
function ok(name, cond, extra) {
  if (!cond) {
    console.error("FAIL:", name, extra === undefined ? "" : JSON.stringify(extra).slice(0, 700));
    process.exit(1);
  }
  passed++;
}
function eq(a, b, name) {
  assert.deepEqual(a, b, name);
  passed++;
}

// ---------- 1. 切替フラグ・入り口（既定は OFF・Firestore と新 API の両方を持つ） ----------
{
  const core = readFileSync(join(repo, "assets/hub/data-api-core.js"), "utf8");
  ok("STUDY_DATA_API_ENABLED は 5-E で ON（true）", /export const STUDY_DATA_API_ENABLED = true;/.test(core));
  const dapi = readFileSync(join(repo, "assets/hub/data-api.js"), "utf8");
  ok("data-api.js は STUDY_DATA_API_ENABLED を再輸出する", dapi.includes("STUDY_DATA_API_ENABLED"));
  ok("data-api.js は auth:true の共通クライアントを持つ", dapi.includes("export async function dataRequest"));
  for (const rel of ["study/cloud.js", "study/org.js", "study/org-migrate.js", "account/account-page.js"]) {
    const src = readFileSync(join(repo, rel), "utf8");
    ok(rel + " に STUDY_DATA_API_ENABLED の切替がある", src.includes("STUDY_DATA_API_ENABLED"));
    ok(rel + " は新 API の実装（./api.js）を使う", rel.startsWith("study/") ? src.includes("./api.js") : src.includes("/me/study/classes"));
  }
  const cloud = readFileSync(join(repo, "study/cloud.js"), "utf8");
  ok("cloud.js は Firestore の経路を残している（ロールバックできる）", cloud.includes("getDoc(fs.doc(db, \"studyClasses\"") || cloud.includes("fs.getDoc(fs.doc(db, \"studyClasses\""));
  ok("cloud.js は新 API にも切替える", cloud.includes("api.myClasses(s)") && cloud.includes("api.saveGrade("));
  const org = readFileSync(join(repo, "study/org.js"), "utf8");
  ok("org.js は Firestore の経路を残している", org.includes("fs.getDocs(fs.collection(db, \"accounts\", user.uid, \"studyOrgs\"))"));
  ok("org.js は新 API にも切替える", org.includes("apiOrg.createOrgClass(") && org.includes("apiOrg.orgClasses("));
  const mig = readFileSync(join(repo, "study/org-migrate.js"), "utf8");
  ok("org-migrate.js は Firestore の経路を残している", mig.includes("fs.writeBatch(db)"));
  ok("org-migrate.js は新 API にも切替える", mig.includes("apiMigrate.runMigration(") && mig.includes("apiMigrate.adoptOrgLinks("));
  const sw = readFileSync(join(repo, "study/sw.js"), "utf8");
  ok("study/sw.js は /study/api.js をキャッシュ対象に入れている", sw.includes("'/study/api.js'"));
}

// 動的 import（window を置いてから）
const coreFlags = await import("../assets/hub/data-api-core.js");
const dapi = await import("../assets/hub/data-api.js");
const api = await import("./api.js");
const { apiMigrate } = api;
const cloud = await import("./cloud.js");
eq(coreFlags.STUDY_DATA_API_ENABLED, true, "STUDY_DATA_API_ENABLED（読んだ値）は true");
eq(dapi.STUDY_DATA_API_ENABLED, true, "data-api.js から見た値も true");
ok("cloud.explain はデータ API のエラーを日本語にする", cloud.explain(Object.assign(new Error("x"), { code: "sk/data-rate-limited" })).includes("操作が続いた"));
ok("cloud.explain は権限エラーを日本語にする", cloud.explain(Object.assign(new Error("x"), { code: "sk/data-forbidden" })) === "この操作をする権限がありません。");
eq(cloud.toMillis(12345), 12345, "toMillis は数値（新 API のミリ秒）をそのまま返す");

// ---------- 2. 契約: study/api.js が呼ぶ経路が hub-data Worker の Study ルートに実在する ----------
{
  const src = readFileSync(join(here, "api.js"), "utf8");
  const found = new Set();
  for (const m of src.matchAll(/["`](\/(?:me\/)?study\/[^"`]*)["`]/g)) {
    let t = m[1];
    for (let i = 0; i < 4; i++) t = t.replace(/\$\{[^{}]*\}/g, "x1");
    if (t.includes("${")) continue; // 入れ子のテンプレートで残った部分（下の pairs で見る）
    t = t.split("?")[0];
    found.add(t);
  }
  ok("api.js から経路を抽出できた", found.size >= 30, found.size);
  for (const p of found) {
    if (p === "/study/" || p === "/study") continue;
    const r = matchStudyRoute(p);
    ok("Worker に経路がある: " + p, !!r && r.methods.length > 0, p);
  }
  const pairs = [
    ["GET", "/me/study/classes"], ["PUT", "/me/study/classes/x1"], ["DELETE", "/me/study/classes/x1"],
    ["GET", "/me/study/staff"], ["GET", "/me/study/orgs"], ["PUT", "/me/study/orgs/x1"], ["DELETE", "/me/study/orgs/x1"],
    ["GET", "/me/study/records/x1"], ["PUT", "/me/study/records/x1"], ["DELETE", "/me/study/records/x1"],
    ["POST", "/study/join"], ["POST", "/study/staff-codes/x1/redeem"], ["GET", "/study/staff-codes/x1"], ["DELETE", "/study/staff-codes/x1"],
    ["GET", "/study/staff-codes"], ["POST", "/study/staff-codes"], ["GET", "/study/join-codes/x1"], ["DELETE", "/study/join-codes/x1"],
    ["GET", "/study/teacher-apps/x1"], ["PUT", "/study/teacher-apps/x1"], ["DELETE", "/study/teacher-apps/x1"],
    ["GET", "/study/teachers/x1"], ["GET", "/study/content-editors/x1"], ["GET", "/study/admins/x1"],
    ["GET", "/study/sk-content"], ["GET", "/study/sk-drafts"], ["PUT", "/study/sk-drafts/x1"], ["DELETE", "/study/sk-drafts/x1"],
    ["GET", "/study/schools"], ["POST", "/study/schools"], ["GET", "/study/schools/x1"], ["PATCH", "/study/schools/x1"], ["DELETE", "/study/schools/x1"],
    ["GET", "/study/schools/x1/people"], ["POST", "/study/schools/x1/people"], ["PATCH", "/study/schools/x1/people/x1"], ["DELETE", "/study/schools/x1/people/x1"],
    ["GET", "/study/schools/x1/people/x1/code"], ["POST", "/study/schools/x1/people/x1/code"], ["GET", "/study/schools/x1/people/x1/classes"],
    ["GET", "/study/schools/x1/staff"], ["GET", "/study/schools/x1/staff/x1"], ["PATCH", "/study/schools/x1/staff/x1"], ["DELETE", "/study/schools/x1/staff/x1"],
    ["GET", "/study/classes"], ["POST", "/study/classes"], ["GET", "/study/classes/x1"], ["PATCH", "/study/classes/x1"], ["DELETE", "/study/classes/x1"],
    ["POST", "/study/classes/x1/join-code"], ["GET", "/study/classes/x1/members"], ["DELETE", "/study/classes/x1/members/x1"],
    ["GET", "/study/classes/x1/profiles"], ["POST", "/study/classes/x1/profiles"], ["PATCH", "/study/classes/x1/profiles/x1"],
    ["POST", "/study/classes/x1/profiles/x1/reset"], ["DELETE", "/study/classes/x1/profiles/x1"],
    ["GET", "/study/classes/x1/teachers"], ["POST", "/study/classes/x1/teachers"], ["DELETE", "/study/classes/x1/teachers/x1"],
    ["GET", "/study/classes/x1/enrollments"], ["POST", "/study/classes/x1/enrollments"], ["DELETE", "/study/classes/x1/enrollments/x1"],
    ["GET", "/study/classes/x1/announcements"], ["POST", "/study/classes/x1/announcements"], ["PATCH", "/study/classes/x1/announcements/x1"], ["DELETE", "/study/classes/x1/announcements/x1"],
    ["GET", "/study/classes/x1/assignments"], ["POST", "/study/classes/x1/assignments"], ["GET", "/study/classes/x1/assignments/x1"], ["PATCH", "/study/classes/x1/assignments/x1"], ["DELETE", "/study/classes/x1/assignments/x1"],
    ["GET", "/study/classes/x1/assignments/x1/submissions"], ["GET", "/study/classes/x1/assignments/x1/submissions/x1"], ["POST", "/study/classes/x1/assignments/x1/submissions/x1"], ["PATCH", "/study/classes/x1/assignments/x1/submissions/x1"], ["DELETE", "/study/classes/x1/assignments/x1/submissions/x1"],
    ["GET", "/study/classes/x1/assignments/x1/grades"], ["GET", "/study/classes/x1/assignments/x1/grades/x1"], ["PUT", "/study/classes/x1/assignments/x1/grades/x1"], ["DELETE", "/study/classes/x1/assignments/x1/grades/x1"]
  ];
  for (const [m, p] of pairs) {
    const r = matchStudyRoute(p);
    ok(`${m} ${p} が Worker にある`, !!r && r.methods.includes(m), r && r.methods);
  }
}

// ---------- 3. 実 Worker との結合テスト（:memory: D1） ----------
const schemaSql = readFileSync(join(repo, "_workers/hub-data/schema.sql"), "utf8");
const { privateKey: fbPrivateKey, publicKey: fbPublicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const fbJwk = fbPublicKey.export({ format: "jwk" });
Object.assign(fbJwk, { kid: "test-kid-1", alg: "RS256", use: "sig" });
const authEc = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const authSigningJwk = { ...authEc.privateKey.export({ format: "jwk" }), kid: "auth-kid-1", alg: "ES256", use: "sig" };
const authJwkEnv = { AUTH_SIGNING_JWK: JSON.stringify(authSigningJwk) };
const AUTH_JWKS_URL = "https://jwks.test/auth";
const FIREBASE_JWKS_URL = "https://jwks.test/firebase";
const PROJECT = "y-filter-systems";
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input) => {
  const url = typeof input === "string" ? input : input.url;
  if (url === AUTH_JWKS_URL) return new Response(JSON.stringify({ keys: await publicJwksList(authJwkEnv) }), { status: 200, headers: { "Content-Type": "application/json" } });
  if (url === FIREBASE_JWKS_URL) return new Response(JSON.stringify({ keys: [fbJwk] }), { status: 200, headers: { "Content-Type": "application/json" } });
  throw new Error("unexpected fetch: " + url);
};

function norm(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" || typeof v === "bigint" || typeof v === "string") return v;
  if (v instanceof Uint8Array) return v;
  return JSON.stringify(v);
}
class SqliteD1 {
  constructor() { this.raw = new DatabaseSync(":memory:"); this.raw.exec(schemaSql); }
  prepare(sql) {
    const raw = this.raw;
    return {
      _params: [],
      bind(...params) { this._params = params.map(norm); return this; },
      async first() { const r = raw.prepare(sql).get(...this._params); return r ? { ...r } : null; },
      async all() { return { success: true, results: raw.prepare(sql).all(...this._params).map((r) => ({ ...r })) }; },
      async run() {
        const info = raw.prepare(sql).run(...this._params);
        return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) }, results: [] };
      }
    };
  }
  async batch(statements) {
    const results = [];
    this.raw.exec("BEGIN");
    try { for (const st of statements) results.push(await st.run()); this.raw.exec("COMMIT"); }
    catch (e) { this.raw.exec("ROLLBACK"); throw e; }
    return results;
  }
}
const db = new SqliteD1();
const limiterCalls = [];
const limiter = { async limit({ key }) { limiterCalls.push(key); return { success: true }; } };
const NOW = Date.now();
const run = (sql, ...p) => db.raw.prepare(sql).run(...p.map(norm));
const row = (sql, ...p) => db.raw.prepare(sql).get(...p.map(norm));

const U = { dev: "dev-uid-1", admin: "a-uid-1", teacher: "t-uid-1", s1: "s-uid-1", s2: "s-uid-2", editor: "e-uid-1" };
const E = { dev: "dev@example.com", admin: "a1@example.com", teacher: "t1@example.com", s1: "s1@example.com", s2: "s2@example.com", editor: "e1@example.com" };
function esPayload(sub, email, over = {}) {
  const n = Math.floor(Date.now() / 1000);
  return { iss: "https://auth.sk-hub.jp", aud: "sk-hub", sub, iat: n, exp: n + 900, auth_time: n, token_use: "access", sid: "sid-1", email, email_verified: true, login_provider: "google", ...over };
}
const TOK = {};
for (const k of Object.keys(U)) TOK[k] = await signJwt(authJwkEnv, esPayload(U[k], E[k]));

{
  run("INSERT INTO config_developers (id, uids_json) VALUES (1, ?)", JSON.stringify([U.dev]));
  for (const k of Object.keys(U)) run("INSERT INTO hub_invites (email, products_json, created_at, created_by) VALUES (?, ?, ?, ?)", E[k], JSON.stringify(["study"]), NOW, U.dev);
  for (const k of Object.keys(U)) run("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at, services_json) VALUES (?, '2026-10-14', ?, ?, ?)", U[k], NOW, NOW, JSON.stringify({ study: { connectedAt: NOW - 1000 } }));
}

const env = { DB: db, RATE_LIMIT: limiter, AUTH_JWKS_URL, FIREBASE_JWKS_URL, FIREBASE_PROJECT: PROJECT, INTERNAL_KEY: "test-internal-key" };

// ユーザーを切り替える（data-api.js の状態をリセットし、その人のトークンで data.sk-hub.jp を呼ぶ）
function as(who) {
  dapi.resetDataApiState();
  dapi.configureDataApi({
    fetch: (url, init) => String(url).startsWith(dapi.AUTH_ORIGIN)
      ? Promise.resolve(new Response(JSON.stringify({ error: "not-found" }), { status: 404, headers: { "Content-Type": "application/json" } }))
      : worker.fetch(new Request(url, init), env),
    now: () => Date.now()
  });
  dapi.setFirebaseTokenProvider(async () => ({ token: TOK[who], uid: U[who] }));
  return { user: { uid: U[who] }, name: who };
}
async function rejects(promise, check, name) {
  let err = null;
  try { await promise; } catch (e) { err = e; }
  ok(name, !!err && check(err), err && { code: err.code, msg: err.message });
}

// ---- 3-1. 総合管理者のスタッフコード（開発者が作り、本人が使う） ----
let admin = as("admin");
const madeAdminCodes = await api.issueStaffCodes(as("dev"), "admin", ["総合管理者A", "総合管理者A", " "]);
eq(madeAdminCodes, 1, "issueStaffCodes は重複・空を除いて 1 人分");
const devCodes = await api.myStaffCodes(as("dev"));
eq(devCodes.length, 1, "myStaffCodes（開発者→自分の作った分）");
eq(devCodes[0].id, devCodes[0].code, "myStaffCodes は id にコードを入れる（画面が c.id を使う）");
admin = as("admin");
const lookedAdmin = await api.lookupStaffCode(admin, devCodes[0].code.toLowerCase());
eq(lookedAdmin.role, "admin", "lookupStaffCode（小文字でも正規化）");
await api.redeemStaffCode(admin, lookedAdmin);
admin = as("admin");
let ts = await api.teacherState(admin);
ok(ts.admin && ts.admin.name === "総合管理者A" && !ts.teacher && ts.app === null, "teacherState に総合管理者");
let sp = await api.staffProfiles(admin);
eq(sp, [{ id: "admin", name: "総合管理者A", orgName: "総合管理者" }], "staffProfiles に総合管理者");
const adminAgain = await api.lookupStaffCode(as("admin"), devCodes[0].code);
ok(!!adminAgain.claimedBy, "使ったコードは claimedBy が付く");
await rejects(api.redeemStaffCode(as("admin"), adminAgain), (e) => e.code === "bad-code" && e.message.includes("もう使われています"), "使い済みのコードは bad-code");
await rejects(api.lookupStaffCode(as("admin"), "ZZZZZZ"), (e) => e.code === "bad-code", "無いコードは bad-code");

// ---- 3-2. 学校・名簿 ----
admin = as("admin");
const sid = await api.createSchool(admin, "テスト高校");
let mySchools = await api.mySchools(admin);
eq(mySchools.length, 1, "mySchools に自分の学校");
eq(mySchools[0].id, sid, "学校の id");
// 開発者には全部返る API でも、mySchools は自分の学校だけにする
eq((await api.mySchools(as("dev"))).length, 0, "mySchools（開発者・自分の学校は無い）");
admin = as("admin");
await api.renameSchool(admin, mySchools[0], "テスト高校2");
let sch = await api.getSchool(admin, sid);
eq(sch.name, "テスト高校2", "renameSchool");
await rejects(api.getSchool(as("admin"), "no-such-school"), (e) => e.code === "not-found", "無い学校は not-found");

admin = as("admin");
const madeS = await api.createPeople(admin, sch, "student", ["生徒一", "生徒二"]);
eq(madeS.length, 2, "createPeople（生徒 2 人）");
const madeT = await api.createPeople(admin, sch, "teacher", ["先生A"]);
eq(madeT.length, 1, "createPeople（先生 1 人）");
let people = await api.schoolPeople(admin, sid);
eq(people.length, 3, "schoolPeople");
eq((await api.schoolPeople(admin, sid, "teacher")).length, 1, "schoolPeople（role で絞る）");
const codeMap = await api.peopleCodes(admin, sid, people);
eq(codeMap.size, 3, "peopleCodes（未結びつけの 3 人）");
const pHit = (name) => people.find((p) => p.name === name);

// 名簿の操作（改名・コード再発行・停止・結びつけ解除・削除）を仮の人で一通り
const madeTmp = await api.createPeople(admin, sch, "student", ["仮名"]);
let ptmp = (await api.schoolPeople(admin, sid)).find((p) => p.id === madeTmp[0].id);
const newCodeByRename = await api.renamePerson(admin, sch, ptmp, "仮名2");
ok(typeof newCodeByRename === "string" && newCodeByRename !== madeTmp[0].code, "未結びつけの人の改名は新しいコードになる");
ptmp = (await api.schoolPeople(admin, sid)).find((p) => p.id === ptmp.id);
eq(ptmp.name, "仮名2", "renamePerson で名前が変わる");
const reissued = await api.reissueCode(admin, sch, ptmp);
ok(typeof reissued === "string" && reissued !== newCodeByRename, "reissueCode で新しいコード");
await api.setPersonStatus(admin, sid, ptmp, "suspended");
ptmp = (await api.schoolPeople(admin, sid)).find((p) => p.id === ptmp.id);
eq(ptmp.status, "suspended", "setPersonStatus（停止）");
const released = await api.releasePerson(admin, sch, ptmp);
ok(typeof released === "string", "releasePerson は新しいコードを返す");
await api.deletePerson(admin, sch, ptmp);
eq((await api.schoolPeople(admin, sid)).length, 3, "deletePerson で名簿から消える");
await rejects(api.reissueCode(admin, sch, { ...pHit("生徒一"), id: pHit("生徒一").id, claimedBy: "x" }), (e) => e.code === "claimed", "結びつけ済みの人のコードは再発行できない");

// ---- 3-3. 学校の名簿のコードで入る（先生・生徒） ----
const teacherPid = madeT[0].id;
let teacher = as("teacher");
const ocT = await api.lookupOrgCode(teacher, codeMap.get(teacherPid));
eq([ocT.schoolId, ocT.personId, ocT.role], [sid, teacherPid, "teacher"], "lookupOrgCode（先生）");
await rejects(api.lookupOrgCode(as("teacher"), "ZZZZZZ"), (e) => e.code === "bad-code", "無いコードは bad-code");
teacher = as("teacher");
await api.joinOrg(teacher, ocT);
let orgsT = await api.myOrgs(as("teacher"));
eq(orgsT.length, 1, "myOrgs（先生）");
eq([orgsT[0].personId, orgsT[0].role, orgsT[0].schoolName], [teacherPid, "teacher", "テスト高校2"], "myOrgs の schoolName は学校の名前（JOIN）");
let myPersonT = await api.myPerson(as("teacher"), sid, teacherPid);
eq(myPersonT.id, teacherPid, "myPerson");
eq((await api.personClasses(as("teacher"), sid, teacherPid)).length, 0, "personClasses（まだクラスなし）");

let s1 = as("s1");
const ocS1 = await api.lookupOrgCode(s1, codeMap.get(pHit("生徒一").id));
s1 = as("s1");
await api.joinOrg(s1, ocS1);
let orgsS1 = await api.myOrgs(as("s1"));
eq([orgsS1[0].personId, orgsS1[0].role, orgsS1[0].studentPid], [pHit("生徒一").id, "student", pHit("生徒一").id], "myOrgs（生徒）");
// 同じコードを別の人が使う → closed
await rejects(api.joinOrg(as("s2"), ocS1), (e) => e.code === "closed", "使われたコードは入れない（closed）");

// ---- 3-4. 組織モデルのクラス（先生が担任として作る） ----
teacher = as("teacher");
const cidOrg = await api.createOrgClass(teacher, sch, "組織クラス", { me: { id: teacherPid, name: "先生A" } });
let cp = await api.classPeople(as("teacher"), cidOrg);
eq(cp.teachers.length, 1, "createOrgClass で担任が入る");
eq(cp.teachers[0].id, teacherPid, "担任の personId");
ok((await api.orgClasses(as("admin"), sid)).some((k) => k.id === cidOrg && k.orgModel === true), "orgClasses");
ok((await api.schoolClasses(as("admin"), sid)).some((k) => k.id === cidOrg), "schoolClasses");
let clsOrg = await api.getClass(as("teacher"), cidOrg);
eq(clsOrg.teacherName, "先生A", "クラスの teacherName");
eq(clsOrg.schoolId, sid, "クラスの schoolId");

// 総合管理者が在籍させる
admin = as("admin");
let people2 = await api.schoolPeople(admin, sid);
const stu1 = people2.find((p) => p.id === pHit("生徒一").id);
const stu2 = people2.find((p) => p.id === pHit("生徒二").id);
const orgClsRef = { id: cidOrg, name: "組織クラス", schoolId: sid };
let enrolled = await api.enrollPeople(admin, orgClsRef, [stu1], "student");
eq(enrolled, 1, "enrollPeople（生徒 1 人）");
enrolled = await api.enrollPeople(admin, orgClsRef, [stu1], "student");
eq(enrolled, 0, "すでに在籍の人は飛ばす");
await rejects(api.enrollPeople(admin, orgClsRef, [{ ...stu2, id: "no-such-person" }, stu2], "student"), () => true, "名簿に無い人は失敗");
cp = await api.classPeople(as("teacher"), cidOrg);
eq(cp.students.length, 1, "classPeople の在籍");
eq(cp.students[0].id, stu1.id, "在籍の personId");
let roster = await api.roster(as("teacher"), cidOrg);
eq(roster.length, 1, "roster（組織モデル）");
ok(roster[0].org === true && roster[0].claimed === true && roster[0].id === stu1.id && roster[0].personId === stu1.id, "roster の中身");
ok(await api.isTeacherOf(as("teacher"), clsOrg), "isTeacherOf（担任）");
ok(!(await api.isTeacherOf(as("admin"), clsOrg)), "isTeacherOf（担任でない総合管理者は false）");

// ---- 3-5. 配信・提出・採点・お知らせ（組織モデル） ----
teacher = as("teacher");
const aid = await api.saveAssignment(teacher, cidOrg, null, {
  kind: "words", title: " 単語1 ", due: Date.now() + 86400000, published: true, resultsOpen: false, noCopy: true,
  set: { title: "セット", lang: "ko", words: [{ w: "가", m: "家" }] }
});
ok(typeof aid === "string" && aid.length === 20, "saveAssignment（作成）は id を返す");
let allAsg = await api.allAssignments(as("teacher"), cidOrg);
eq(allAsg.length, 1, "allAssignments");
let asg = await api.getAssignment(as("s1"), cidOrg, aid);
eq(asg.title, "単語1", "タイトルは trim される");
eq([asg.published, asg.resultsOpen, asg.noCopy], [true, false, true], "配信のフラグ");
ok(Math.abs(asg.due - (Date.now() + 86400000)) < 5000, "due はミリ秒の数値");
eq(asg.set.words[0].w, "가", "set の中身");
eq((await api.publishedAssignments(as("s1"), cidOrg)).length, 1, "publishedAssignments");
await rejects(api.getAssignment(as("s1"), cidOrg, "no-such-aid"), (e) => e.code === "not-found", "無い配信は not-found");

s1 = as("s1");
await api.submit(s1, cidOrg, aid, { ok: 3, total: 5 }, { answers: [1, 2] });
let sub = await api.mySubmission(as("s1"), cidOrg, aid);
ok(sub && sub.id === stu1.id, "提出の id は在籍の personId（organizations のスロット）");
eq([sub.score.ok, sub.score.total, sub.score.pct], [3, 5, 60], "submit の点数（pct はサーバ計算）");
eq(JSON.parse(sub.data).answers, [1, 2], "提出の data は JSON 文字列のまま");
eq(await api.myGrade(as("s1"), cidOrg, aid), null, "結果が非公開なら myGrade は null");
const before = (await api.mySubmission(as("s1"), cidOrg, aid)).submittedAt;
s1 = as("s1");
await api.submit(s1, cidOrg, aid, { ok: 4, total: 5 }, { answers: [1, 2, 3] }, { update: true });
sub = await api.mySubmission(as("s1"), cidOrg, aid);
eq(sub.score.pct, 80, "words の送り直し（PATCH）");
eq(sub.submittedAt, before, "送り直しで submittedAt は変わらない");

let subs = await api.submissions(as("teacher"), cidOrg, aid);
eq(subs.length, 1, "submissions（先生）");
eq(subs[0].grade, null, "まだ採点なし");
await api.saveGrade(as("teacher"), cidOrg, aid, stu1.id, { ok: 4, total: 5, marks: { q1: "o" }, note: "いいね" });
subs = await api.submissions(as("teacher"), cidOrg, aid);
ok(subs[0].grade && subs[0].grade.pct === 80 && subs[0].grade.note === "いいね", "saveGrade が submissions に混ざる");
eq(JSON.parse(subs[0].grade.marks).q1, "o", "marks は JSON 文字列");
eq(await api.myGrade(as("s1"), cidOrg, aid), null, "非公開のあいだは生徒は myGrade を見られない");
teacher = as("teacher");
asg = await api.getAssignment(teacher, cidOrg, aid);
await api.saveAssignment(teacher, cidOrg, aid, { ...asg, due: asg.due, resultsOpen: true }, asg);
let myG = await api.myGrade(as("s1"), cidOrg, aid);
ok(myG && myG.pct === 80 && myG.ok === 4 && myG.total === 5, "公開後は生徒も myGrade を見られる");
eq((await api.getAssignment(as("s1"), cidOrg, aid)).resultsOpen, true, "resultsOpen が更新される（PATCH で全体を送る）");
eq((await api.allAssignments(as("teacher"), cidOrg))[0].kind, "words", "kind は保持");

teacher = as("teacher");
const nid = await api.saveAnnouncement(teacher, cidOrg, null, { title: "お知らせ", body: "本文", pinned: true });
let anns = await api.announcements(as("s1"), cidOrg);
eq(anns.length, 1, "announcements（生徒）");
eq([anns[0].id, anns[0].title, anns[0].pinned], [nid, "お知らせ", true], "お知らせの中身");
teacher = as("teacher");
await api.saveAnnouncement(teacher, cidOrg, nid, { title: "お知らせ2", body: "本文2", pinned: false });
anns = await api.announcements(as("teacher"), cidOrg);
eq([anns[0].title, anns[0].pinned], ["お知らせ2", false], "saveAnnouncement（更新）");
await api.deleteAnnouncement(as("teacher"), cidOrg, nid);
eq((await api.announcements(as("teacher"), cidOrg)).length, 0, "deleteAnnouncement");

// 提出のやり直し（提出と採点を消す）→ 配信を消す
await api.resetSubmission(as("teacher"), cidOrg, aid, stu1.id);
eq(await api.mySubmission(as("s1"), cidOrg, aid), null, "resetSubmission で提出が消える");
eq((await api.submissions(as("teacher"), cidOrg, aid)).length, 0, "resetSubmission で採点も消える");
await api.deleteAssignment(as("teacher"), cidOrg, aid);
eq((await api.publishedAssignments(as("s1"), cidOrg)).length, 0, "deleteAssignment");

// 学習の記録
const recCtx = `org-${sid}`;
eq(await api.loadRecords(as("s1"), recCtx), null, "記録なしは null");
s1 = as("s1");
await api.saveRecords(s1, recCtx, { progress: { a: 1 }, days: { "2026-12-31": 3 }, tests: [{ t: 1 }] });
const rec = await api.loadRecords(as("s1"), recCtx);
eq(rec.progress, { a: 1 }, "loadRecords.progress");
eq(rec.days["2026-12-31"], 3, "loadRecords.days");
eq(rec.tests.length, 1, "loadRecords.tests");
s1 = as("s1");
await api.saveRecords(s1, recCtx, { progress: { a: 2 }, days: {}, tests: [] });
eq((await api.loadRecords(as("s1"), recCtx)).progress.a, 2, "saveRecords は上書き");

// ---- 3-6. 従来のクラス（指導者・参加コード・プロファイル・小テスト） ----
admin = as("admin");
const tCodes = await api.issueStaffCodes(admin, "teacher", ["先生A"], { id: sid, name: "テスト高校2" });
eq(tCodes, 1, "issueStaffCodes（学校の先生のコード）");
const codeList = await api.myStaffCodes(as("admin"));
const pendingTc = codeList.find((c) => c.role === "teacher" && !c.claimedBy);
ok(!!pendingTc && pendingTc.schoolId === sid && pendingTc.schoolName === "テスト高校2", "作った先生のコード");
teacher = as("teacher");
const lookedTc = await api.lookupStaffCode(teacher, pendingTc.code);
await api.redeemStaffCode(teacher, lookedTc);
teacher = as("teacher");
ts = await api.teacherState(teacher);
ok(ts.teacher && ts.teacher.name === "先生A", "先生のスタッフコードで isTeacher になる");
ok(ts.schools.some((x) => x.id === sid && x.name === "テスト高校2"), "teacherState の schools");
sp = await api.staffProfiles(teacher);
ok(sp.some((p) => p.id === `staff-${sid}` && p.name === "先生A"), "staffProfiles に staff-<学校>");

const cidLeg = await api.createClass(as("teacher"), "旧クラス", "先生A", sid);
ok(typeof cidLeg === "string" && cidLeg.length === 20, "createClass（従来）は id を返す");
let tcList = await api.teacherClasses(as("teacher"));
ok(tcList.some((c) => c.id === cidLeg && !!c.joinCode && c.open === true), "teacherClasses に作ったクラス（参加コード・open）");
let clsLeg = await api.getClass(as("teacher"), cidLeg);
await api.updateClass(as("teacher"), clsLeg, { open: false });
clsLeg = await api.getClass(as("teacher"), cidLeg);
eq(clsLeg.open, false, "updateClass（open を false）");
const newJoin = await api.renewCode(as("teacher"), clsLeg);
clsLeg = await api.getClass(as("teacher"), cidLeg);
eq(clsLeg.joinCode, newJoin, "renewCode で joinCode が変わる");
await api.updateClass(as("teacher"), clsLeg, { name: "旧クラス2" });
clsLeg = await api.getClass(as("teacher"), cidLeg);
eq(clsLeg.name, "旧クラス2", "updateClass（名前）");

const madeProfiles = await api.createProfiles(as("teacher"), clsLeg, ["花子", "太郎", "花子", ""]);
eq(madeProfiles, 2, "createProfiles は重複・空を除いて作る");
let profs = await api.profiles(as("teacher"), cidLeg);
eq(profs.length, 2, "profiles");
ok(profs.every((p) => p.code && !p.claimedBy), "プロファイルには専用コードが付く");
const hanako = profs.find((p) => p.name === "花子");
const taro = profs.find((p) => p.name === "太郎");

// 参加コードを調べて入る（閉じている間は closed）
let s2 = as("s2");
let jc = await api.lookupCode(s2, hanako.code);
eq([jc.classId, jc.profileId, jc.profileName, jc.className], [cidLeg, hanako.id, "花子", "旧クラス2"], "lookupCode");
await rejects(api.joinClass(as("s2"), jc), (e) => e.code === "closed", "閉じたクラスには入れない（closed）");
await api.updateClass(as("teacher"), clsLeg, { open: true });
s2 = as("s2");
await api.joinClass(s2, jc);
let myCls = await api.myClasses(as("s2"));
eq(myCls.length, 1, "myClasses（生徒）");
eq([myCls[0].id, myCls[0].profileId, myCls[0].profileName, myCls[0].name], [cidLeg, hanako.id, "花子", "旧クラス2"], "myClasses の目印");
eq(await api.myProfileName(as("s2"), cidLeg), "花子", "myProfileName");
let mem = await api.members(as("teacher"), cidLeg);
eq(mem.length, 1, "members（先生）");
eq(mem[0].id, U.s2, "members の uid");
await rejects(api.joinClass(as("s1"), jc), (e) => e.code === "closed", "使われた専用コードはもう入れない");

// プロファイルの改名・リセット
await api.renameProfile(as("teacher"), clsLeg, taro, "太郎2");
profs = await api.profiles(as("teacher"), cidLeg);
const t2 = profs.find((p) => p.id === taro.id);
eq(t2.name, "太郎2", "renameProfile（未結びつけ）で名前が変わる");
ok(t2.code !== taro.code, "renameProfile（未結びつけ）でコードも新しくなる");
const rc = await api.resetProfile(as("teacher"), clsLeg, t2, { release: false });
profs = await api.profiles(as("teacher"), cidLeg);
eq(profs.find((p) => p.id === taro.id).code, rc, "resetProfile の新しいコード");
await api.resetProfile(as("teacher"), clsLeg, hanako, { release: true });
profs = await api.profiles(as("teacher"), cidLeg);
const h2 = profs.find((p) => p.id === hanako.id);
eq(h2.claimedBy, null, "release:true で結びつけが外れる");
eq((await api.members(as("teacher"), cidLeg)).length, 0, "release:true で members からも外れる");
// もう一度入り直す（新しいコード）
s2 = as("s2");
jc = await api.lookupCode(s2, h2.code);
s2 = as("s2");
await api.joinClass(s2, jc);
eq((await api.myClasses(as("s2")))[0].profileId, hanako.id, "release 後の新しいコードで入り直せる");

// 小テストの配信と提出（スロットはプロファイルの ID）
const aid2 = await api.saveAssignment(as("teacher"), cidLeg, null, {
  kind: "wordtest", title: "小テスト", published: true, resultsOpen: true, noCopy: false,
  set: { title: "s", lang: "ko", words: [{ w: "a", m: "b" }] }, test: { count: 1, format: "auto" }
});
s2 = as("s2");
await api.submit(s2, cidLeg, aid2, { ok: 1, total: 1 }, { answers: ["b"] });
const sub2 = await api.mySubmission(as("s2"), cidLeg, aid2);
ok(sub2 && sub2.id === hanako.id && sub2.score.pct === 100, "従来クラスの提出はプロファイル ID のスロット");
const sub2g = await api.myGrade(as("s2"), cidLeg, aid2);
eq(sub2g, null, "採点前は myGrade なし");

// 抜ける・メンバー削除・プロファイル削除
s2 = as("s2");
await api.leaveClass(s2, cidLeg);
eq((await api.myClasses(as("s2"))).length, 0, "leaveClass で myClasses から消える");
eq((await api.members(as("teacher"), cidLeg)).length, 0, "leaveClass で members から消える");
profs = await api.profiles(as("teacher"), cidLeg);
eq(profs.find((p) => p.id === hanako.id).claimedBy, null, "leaveClass でプロファイルの結びつけが外れる");
await api.joinClass(as("s2"), await api.lookupCode(as("s2"), profs.find((p) => p.id === hanako.id).code));
await api.removeMember(as("teacher"), cidLeg, U.s2);
eq((await api.members(as("teacher"), cidLeg)).length, 0, "removeMember");
await api.deleteProfile(as("teacher"), clsLeg, profs.find((p) => p.id === taro.id));
eq((await api.profiles(as("teacher"), cidLeg)).length, 1, "deleteProfile");

// ---- 3-7. 組織モデルへの移行（plan → run） ----
admin = as("admin");
let plan = await apiMigrate.planMigration(admin, sch);
eq(plan.totals.classes, 1, "planMigration のクラス数（従来のクラス 1 件）");
eq(plan.totals.classesToConvert, 1, "orgModel に切りかえるクラス");
eq(plan.totals.newStudentsClaimed, 1, "結びつきずみの生徒（花子）");
eq(plan.totals.newStudentsPending, 0, "コード待ちの生徒（太郎2 は deleteProfile 済み）");
ok(plan.totals.addTeacher === undefined && plan.totals.teacherLinks === 1, "担任を足す");
const progress = [];
await apiMigrate.runMigration(admin, sch, plan, { onProgress: (p) => progress.push(p) });
ok(progress.length > 0 && progress[progress.length - 1].step === progress[progress.length - 1].total, "runMigration の進み具合");
admin = as("admin");
const plan2 = await apiMigrate.planMigration(admin, sch);
ok(plan2.totals.done === true, "移行後は足すものが無い（done）", plan2.totals);
clsLeg = await api.getClass(as("admin"), cidLeg);
eq(clsLeg.orgModel, true, "移行したクラスは orgModel になる");
eq(clsLeg.open, false, "移行したクラスは参加を閉じる");
ok((await api.classPeople(as("admin"), cidLeg)).teachers.some((t) => t.personId === teacherPid), "移行で担任が入る");
ok((await api.classPeople(as("admin"), cidLeg)).students.length === 1, "移行で在籍が入る");

// 組織モデルに切りかえたクラスを、総合管理者が戻す（rollbackClass）→ また移行で戻す
await apiMigrate.rollbackClass(admin, clsLeg, { open: true });
clsLeg = await api.getClass(as("admin"), cidLeg);
eq([clsLeg.orgModel, clsLeg.open], [false, true], "rollbackClass");
admin = as("admin");
plan = await apiMigrate.planMigration(admin, sch);
await apiMigrate.runMigration(admin, sch, plan);
ok((await apiMigrate.planMigration(as("admin"), sch)).totals.done === true, "戻してもう一度移行できる");

// ---- 3-8. 総合管理者のダッシュボード側の読み取り（schoolStaff / schoolClasses / myStaffCodes） ----
admin = as("admin");
const staffList = await api.schoolStaff(admin, sid);
eq(staffList.length, 1, "schoolStaff");
eq(staffList[0].id, U.teacher, "schoolStaff の id は uid");
await api.renameStaff(admin, sid, U.teacher, "先生B");
eq((await api.schoolStaff(as("admin"), sid))[0].name, "先生B", "renameStaff");
await api.removeStaff(as("admin"), sid, U.teacher);
eq((await api.schoolStaff(as("admin"), sid)).length, 0, "removeStaff");

// ---- 3-9. SK認定コンテンツと申請（編集者・開発者） ----
let editor = as("editor");
ok(!(await api.isContentEditor(editor)), "編集者でないと isContentEditor は false");
run("INSERT INTO study_content_editors (uid, name, granted_at, granted_by) VALUES (?, ?, ?, ?)", U.editor, "編集者", NOW, U.dev);
ok(await api.isContentEditor(as("editor")), "編集者なら isContentEditor は true");
editor = as("editor");
await api.submitSkContent(editor, "set", "my-set-1", { title: "セット1", words: [] });
let drafts = await api.myDrafts(as("editor"));
eq(drafts.length, 1, "myDrafts（編集者）");
eq([drafts[0].kind, drafts[0].ref, drafts[0].title, drafts[0].data.title], ["set", "my-set-1", "セット1", "セット1"], "申請の中身");
eq((await api.myDrafts(as("dev"))).length, 0, "myDrafts は開発者でも自分の分だけ");
editor = as("editor");
await api.withdrawDraft(editor, "set", "my-set-1");
eq((await api.myDrafts(as("editor"))).length, 0, "withdrawDraft");
run("INSERT INTO study_sk_content (doc_id, kind, ref, deleted, json, title, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  "set__pub-1", "set", "pub-1", 0, JSON.stringify({ title: "公開セット" }), "公開セット", NOW, U.dev);
const contents = await api.loadSkContent(as("s2"));
ok(contents.some((x) => x.kind === "set" && x.ref === "pub-1" && x.data.title === "公開セット"), "loadSkContent（生徒）");

// ---- 3-10. adoptOrgLinks（本人のログイン時。すでに目印がある人は作らない） ----
s1 = as("s1");
const beforeLinks = (await api.myOrgs(s1)).length;
eq(beforeLinks, 1, "目印はすでにある（joinOrg で作られた）");
const madeLinks = await apiMigrate.adoptOrgLinks(s1);
ok(Array.isArray(madeLinks) && madeLinks.length === 0, "そろっている目印は作り直さない");

// ---- 3-11. 学校の削除（クラスが残っていると断る。クラスを消すと消せる） ----
admin = as("admin");
await rejects(api.deleteSchool(admin, sch), (e) => e.message.includes("クラスが残っている"), "クラスが残る学校は消せない");
await api.deleteOrgClass(admin, { id: cidOrg });
await api.deleteClass(as("teacher"), clsLeg);
eq((await api.schoolClasses(as("admin"), sid)).length, 0, "クラスを消した");
admin = as("admin");
await api.deleteSchool(admin, sch);
eq((await api.mySchools(as("admin"))).length, 0, "deleteSchool で学校が消える");
eq((await api.schoolPeople(as("dev"), sid).catch(() => [])).length, 0, "学校の名簿も一緒に消える");
const s1After = await api.myOrgs(as("s1")).catch(() => []);
ok(s1After.length === 0 || s1After[0].schoolName === "", "名簿が消えた学校の目印は学校名が空（JOIN）");

// 失敗した呼び出しのエラーは DataApiError（status・code つき）。getClass は従来の not-found に写す
await rejects(api.getClass(as("s1"), "no-such-class"), (e) => e.code === "not-found", "getClass の無いクラスは not-found");
await rejects(api.saveAssignment(as("teacher"), "no-such-class", null, { kind: "words", title: "x", due: null, published: false, resultsOpen: false, noCopy: false }), (e) => e.status === 404 && e.code === "sk/data-not-found", "エラーは code・status つき");

globalThis.fetch = originalFetch;
dapi.resetDataApiState();
console.log(`study api tests: ALL PASSED (${passed} checks)`);
