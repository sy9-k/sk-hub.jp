// node --experimental-sqlite _workers/hub-data/study.test.mjs
// hub-data Worker の Phase 4-C（SK Study API）の単体テスト。
// ・Node 22（node:sqlite）の :memory: D1 シム・メモリの KV シム・テスト用の使い捨て鍵だけで動く（外部通信なし・実在の秘密値なし）
// ・dual verify の JWKS は globalThis.fetch を差し替えて返す（新しい Auth の ES256 と Firebase の RS256 の両方）
// ・正常系／異常系、認証なし 401・匿名/リフレッシュ 401、権限不足 403、存在しない 404、検証 400、競合 409、レート制限 429 を見る
// ・テストデータはすべて架空（uid・メール・名前はこのファイルの中だけ）
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import worker from "./src/worker.js";
import { signJwt, publicJwksList } from "../auth/src/jwt.js";

const here = new URL("./", import.meta.url);
const schemaSql = readFileSync(new URL("./schema.sql", here), "utf8");

// ---------- テスト用の使い捨て鍵 ----------
const { privateKey: fbPrivateKey, publicKey: fbPublicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const { privateKey: otherFbPrivateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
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
  if (url === AUTH_JWKS_URL) {
    return new Response(JSON.stringify({ keys: await publicJwksList(authJwkEnv) }), {
      status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" }
    });
  }
  if (url === FIREBASE_JWKS_URL) {
    return new Response(JSON.stringify({ keys: [fbJwk] }), {
      status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" }
    });
  }
  throw new Error("unexpected fetch: " + url);
};

// ---------- トークン ----------
function b64url(obj) { return Buffer.from(JSON.stringify(obj)).toString("base64url"); }
function signFirebase(payload, { key = fbPrivateKey, kid = "test-kid-1" } = {}) {
  const h = b64url({ alg: "RS256", kid, typ: "JWT" });
  const p = b64url(payload);
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${h}.${p}`), key).toString("base64url");
  return `${h}.${p}.${sig}`;
}
function fbPayload(sub, over = {}) {
  const n = Math.floor(Date.now() / 1000);
  return {
    iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub, user_id: sub,
    email: `${sub}@example.com`, email_verified: true,
    iat: n - 10, exp: n + 3600, auth_time: n - 10,
    firebase: { sign_in_provider: "google.com", identities: {} },
    ...over
  };
}
const esPayload = (sub, over = {}) => {
  const n = Math.floor(Date.now() / 1000);
  return {
    iss: "https://auth.sk-hub.jp", aud: "sk-hub", sub, iat: n, exp: n + 900, auth_time: n,
    token_use: "access", sid: "sid-1", email: `${sub}@example.com`, email_verified: true,
    login_provider: "google", ...over
  };
};
const esTok = (sub, over = {}) => signJwt(authJwkEnv, esPayload(sub, over));
const google = (uid, email) => esTok(uid, { email, login_provider: "google", email_verified: true });

// ---------- テスト用のユーザー（すべて架空） ----------
const U = {
  dev: "dev-uid-1",
  teacher1: "t-uid-1", teacher2: "t-uid-2",
  student1: "s-uid-1", student2: "s-uid-2",
  admin1: "a-uid-1", admin2: "a-uid-2",
  editor1: "e-uid-1", editor2: "e-uid-2",
  outsider: "o-uid-1", noconn: "nc-uid-1", notinv: "ni-uid-1", hubid: "h-uid-1", star: "x-uid-1"
};
const E = {
  teacher1: "t1@example.com", teacher2: "t2@example.com",
  student1: "s1@example.com", student2: "s2@example.com",
  admin1: "a1@example.com", admin2: "a2@example.com",
  editor1: "e1@example.com", editor2: "e2@example.com",
  outsider: "o1@example.com", noconn: "nc1@example.com", notinv: "ni1@example.com", hubid: "h1@example.com", star: "star@example.com"
};
const TOK = {
  dev: await google(U.dev, "dev@example.com"),
  teacher1: await google(U.teacher1, E.teacher1),
  teacher2: await google(U.teacher2, E.teacher2),
  student1: await google(U.student1, E.student1),
  student2: await google(U.student2, E.student2),
  admin1: await google(U.admin1, E.admin1),
  admin2: await google(U.admin2, E.admin2),
  editor1: await google(U.editor1, E.editor1),
  editor2: await google(U.editor2, E.editor2),
  outsider: await google(U.outsider, E.outsider),
  noconn: await google(U.noconn, E.noconn),
  notinv: await google(U.notinv, E.notinv),
  hubid: await esTok(U.hubid, { email: E.hubid, login_provider: "hub_id", email_verified: true }),
  star: await google(U.star, E.star),
  refresh: await signJwt(authJwkEnv, esPayload(U.student1, { token_use: "refresh" })),
  expired: await signJwt(authJwkEnv, esPayload(U.student1, { iat: Math.floor(Date.now() / 1000) - 100, exp: Math.floor(Date.now() / 1000) - 10 }))
};
const FB_TEACHER1 = signFirebase(fbPayload(U.teacher1, { email: E.teacher1 }));
const FB_ANON = signFirebase(fbPayload("anon-uid", { email: undefined, email_verified: false, firebase: { sign_in_provider: "anonymous", identities: {} } }));
const FB_FORGED = signFirebase(fbPayload(U.teacher1, { email: E.teacher1 }), { key: otherFbPrivateKey });

// ---------- 最小の D1 シム（worker.test.mjs と同じ方式） ----------
function norm(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" || typeof v === "bigint" || typeof v === "string") return v;
  if (v instanceof Uint8Array) return v;
  return JSON.stringify(v);
}
class SqliteD1 {
  constructor() {
    this.raw = new DatabaseSync(":memory:");
    this.raw.exec(schemaSql);
  }
  prepare(sql) {
    const raw = this.raw;
    return {
      _params: [],
      bind(...params) { this._params = params.map(norm); return this; },
      async first() {
        const r = raw.prepare(sql).get(...this._params);
        return r ? { ...r } : null;
      },
      async all() {
        const rs = raw.prepare(sql).all(...this._params);
        return { success: true, results: rs.map((r) => ({ ...r })) };
      },
      async run() {
        const info = raw.prepare(sql).run(...this._params);
        return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) }, results: [] };
      }
    };
  }
  async batch(statements) {
    const results = [];
    this.raw.exec("BEGIN");
    try {
      for (const st of statements) results.push(await st.run());
      this.raw.exec("COMMIT");
    } catch (e) {
      this.raw.exec("ROLLBACK");
      throw e;
    }
    return results;
  }
}
function makeLimiter(success = true) {
  const calls = [];
  return { calls, async limit({ key }) { calls.push(key); return { success }; } };
}
const db = new SqliteD1();
const limiter = makeLimiter(true);
const now = Date.now();

// シード: 開発者・招待・アカウント
{
  const run = (sql, ...p) => db.raw.prepare(sql).run(...p.map(norm));
  run("INSERT INTO config_developers (id, uids_json) VALUES (1, ?)", JSON.stringify([U.dev, "dev-es-uid"]));
  const invited = [U.teacher1, U.teacher2, U.student1, U.student2, U.admin1, U.admin2, U.editor1, U.editor2, U.outsider, U.noconn];
  const emailOf = {
    [U.teacher1]: E.teacher1, [U.teacher2]: E.teacher2, [U.student1]: E.student1, [U.student2]: E.student2,
    [U.admin1]: E.admin1, [U.admin2]: E.admin2, [U.editor1]: E.editor1, [U.editor2]: E.editor2,
    [U.outsider]: E.outsider, [U.noconn]: E.noconn
  };
  for (const uid of invited) run("INSERT INTO hub_invites (email, products_json, created_at, created_by) VALUES (?, ?, ?, ?)", emailOf[uid], JSON.stringify(["study"]), now, U.dev);
  run("INSERT INTO hub_invites (email, products_json, created_at, created_by) VALUES (?, ?, ?, ?)", E.star, JSON.stringify(["*"]), now, U.dev);
  // アカウント（outsider は未作成。noconn は study 未接続。notinv は招待なしでアカウントだけある）
  const connected = [U.teacher1, U.teacher2, U.student1, U.student2, U.admin1, U.admin2, U.editor1, U.editor2, U.star, U.notinv];
  for (const uid of connected) run("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at, services_json) VALUES (?, '2026-10-14', ?, ?, ?)", uid, now, now, JSON.stringify({ study: { connectedAt: now - 1000 } }));
  run("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at, services_json) VALUES (?, '2026-10-14', ?, ?, ?)", U.noconn, now, now, JSON.stringify({}));
}

function makeEnv(overrides = {}) {
  return { DB: db, RATE_LIMIT: limiter, AUTH_JWKS_URL, FIREBASE_JWKS_URL, FIREBASE_PROJECT: PROJECT, INTERNAL_KEY: "test-internal-key", ...overrides };
}
const env = makeEnv();
const BASE = "https://data.sk-hub.jp";

async function call(method, path, { token, origin, body, headers, e } = {}) {
  const h = { ...(headers || {}) };
  if (token) h.Authorization = `Bearer ${token}`;
  if (origin) h.Origin = origin;
  if (body !== undefined) h["Content-Type"] = "application/json";
  const req = new Request(BASE + path, {
    method, headers: h,
    body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body))
  });
  const res = await worker.fetch(req, e || env);
  let data = null;
  try { data = await res.json(); } catch { /* 204 など */ }
  return { status: res.status, headers: res.headers, data };
}

let passed = 0;
function ok(name, cond, extra) {
  if (!cond) {
    console.error("FAIL:", name, extra === undefined ? "" : JSON.stringify(extra).slice(0, 700));
    process.exit(1);
  }
  passed++;
}
function st(name, res, status) {
  ok(name, res.status === status, { got: res.status, body: res.data });
}
function code(res, err) {
  ok(`error code ${err}`, res.data && res.data.error === err, res.data);
}
const row = (sql, ...p) => db.raw.prepare(sql).get(...p.map(norm));
const rws = (sql, ...p) => db.raw.prepare(sql).all(...p.map(norm));
const cnt = (sql, ...p) => row(sql, ...p).n;

// ---------- 1. 認証（401）・メソッド ----------
{
  const paths = [
    ["GET", "/me/study/classes"], ["PUT", "/me/study/classes/c1"], ["DELETE", "/me/study/records/admin"],
    ["GET", "/study/classes"], ["POST", "/study/classes"], ["POST", "/study/join"],
    ["GET", "/study/teacher-apps"], ["PUT", "/study/teacher-apps/x"], ["GET", "/study/schools"],
    ["GET", "/study/sk-content"], ["POST", "/study/staff-codes/ABC123/redeem"]
  ];
  for (const [m, p] of paths) {
    const needsBody = m !== "GET" && m !== "DELETE";
    const no = await call(m, p, { body: needsBody ? {} : undefined });
    st(`no token ${m} ${p} 401`, no, 401);
    code(no, "no-token");
    const ref = await call(m, p, { token: TOK.refresh, body: needsBody ? {} : undefined });
    st(`refresh token ${m} ${p} 401`, ref, 401);
    code(ref, "invalid-token");
  }
  st("expired token 401", await call("GET", "/study/classes", { token: TOK.expired }), 401);
  st("anonymous firebase 401", await call("GET", "/study/classes", { token: FB_ANON }), 401);
  st("forged firebase 401", await call("GET", "/study/classes", { token: FB_FORGED }), 401);
  const r = await call("GET", "/me/study/classes");
  ok("401 security headers", r.headers.get("strict-transport-security") === "max-age=31536000; includeSubDomains"
    && r.headers.get("x-content-type-options") === "nosniff" && r.headers.get("referrer-policy") === "strict-origin-when-cross-origin");
  st("DELETE /study/classes 405", await call("DELETE", "/study/classes", { token: TOK.dev }), 405);
  st("POST /me/study/classes 405", await call("POST", "/me/study/classes", { token: TOK.student1, body: {} }), 405);
  st("PUT /study/join 405", await call("PUT", "/study/join", { token: TOK.student1, body: {} }), 405);
  st("unknown study path 404", await call("GET", "/study/nope", { token: TOK.dev }), 404);
}

// ---------- 2. /me/study/*（本人のデータ。招待がなくても本人のトークンで使える） ----------
{
  const g0 = await call("GET", "/me/study/records/admin", { token: TOK.student1 });
  st("GET my record empty 200", g0, 200);
  ok("record null", g0.data.record === null, g0.data);

  const put = await call("PUT", "/me/study/records/admin", { token: TOK.student1, body: { progress: '{"a":1}', days: '{"2026-12-30":5}', tests: "[]" } });
  st("PUT my record 201", put, 201);
  ok("record saved fields", put.data.record.ctx === "admin" && put.data.record.progress === '{"a":1}' && put.data.record.tests === "[]" && put.data.record.updatedAt >= now, put.data);
  const put2 = await call("PUT", "/me/study/records/admin", { token: TOK.student1, body: { progress: '{"a":2}', days: "{}", tests: "[1]" } });
  st("PUT my record again 200", put2, 200);
  ok("record updated", put2.data.record.progress === '{"a":2}', put2.data);
  const g1 = await call("GET", "/me/study/records/admin", { token: TOK.student1 });
  ok("record read back", g1.data.record && g1.data.record.progress === '{"a":2}', g1.data);
  const gOther = await call("GET", "/me/study/records/admin", { token: TOK.student2 });
  ok("other user record is null", gOther.data.record === null, gOther.data);

  for (const [label, body, err] of [
    ["unknown field", { progress: "", days: "", tests: "", x: 1 }, "invalid-field"],
    ["progress too big", { progress: "a".repeat(600001), days: "", tests: "" }, "invalid-progress"],
    ["days not string", { progress: "", days: 5, tests: "" }, "invalid-days"],
    ["tests too big", { progress: "", days: "", tests: "a".repeat(200001) }, "invalid-tests"]
  ]) {
    const r = await call("PUT", "/me/study/records/admin", { token: TOK.student1, body });
    st(`PUT record ${label} 400`, r, 400);
    code(r, err);
  }
  st("PUT record bad JSON 400", await call("PUT", "/me/study/records/admin", { token: TOK.student1, body: "{oops" }), 400);
  st("PUT record ctx too long 400", await call("PUT", "/me/study/records/" + "x".repeat(61), { token: TOK.student1, body: { progress: "", days: "", tests: "" } }), 400);
  st("PUT record too large 413", await call("PUT", "/me/study/records/admin", { token: TOK.student1, body: { progress: "a".repeat(930000), days: "", tests: "" } }), 413);
  // UTF-8 バイト数で見る（日本語 3 バイト × 200,001 文字 = 600,003 バイト > 600,000）
  st("PUT record multibyte over byte limit 400", await call("PUT", "/me/study/records/admin", { token: TOK.student1, body: { progress: "あ".repeat(200001), days: "", tests: "" } }), 400);

  st("DELETE my record 200", await call("DELETE", "/me/study/records/admin", { token: TOK.student1 }), 200);
  st("DELETE my record again 404", await call("DELETE", "/me/study/records/admin", { token: TOK.student1 }), 404);

  // hub_id のログインでも本人のデータ（/me/study）は使える
  st("hub_id PUT my record 201", await call("PUT", "/me/study/records/admin", { token: TOK.hubid, body: { progress: "{}", days: "{}", tests: "[]" } }), 201);

  // staff の目印
  const sp = await call("PUT", "/me/study/staff/sch-x", { token: TOK.student1, body: { schoolName: "学校X" } });
  st("PUT my staff 201", sp, 201);
  ok("staff link view", sp.data.staff.id === "sch-x" && sp.data.staff.schoolName === "学校X" && sp.data.staff.joinedAt >= now, sp.data);
  st("PUT my staff update 200", await call("PUT", "/me/study/staff/sch-x", { token: TOK.student1, body: { schoolName: "学校Y" } }), 200);
  ok("staff link updated", row("SELECT school_name FROM study_staff_links WHERE uid = ? AND school_id = 'sch-x'", U.student1).school_name === "学校Y");
  const sl = await call("GET", "/me/study/staff", { token: TOK.student1 });
  ok("staff list", sl.status === 200 && sl.data.staff.length === 1, sl.data);
  st("GET my staff one 200", await call("GET", "/me/study/staff/sch-x", { token: TOK.student1 }), 200);
  st("PUT my staff bad name 400", await call("PUT", "/me/study/staff/sch-x", { token: TOK.student1, body: { schoolName: "a".repeat(61) } }), 400);
  st("PUT my staff unknown field 400", await call("PUT", "/me/study/staff/sch-x", { token: TOK.student1, body: { schoolName: "x", extra: 1 } }), 400);
  st("DELETE my staff 200", await call("DELETE", "/me/study/staff/sch-x", { token: TOK.student1 }), 200);
  st("DELETE my staff again 404", await call("DELETE", "/me/study/staff/sch-x", { token: TOK.student1 }), 404);

  // classes の目印（直接 PUT・GET・削除）
  const cp = await call("PUT", "/me/study/classes/link-c1", { token: TOK.student1, body: { name: "クラスL", teacherName: "先生L", profileId: "p-l", profileName: "ぷろふ" } });
  st("PUT my class link 201", cp, 201);
  ok("class link view", cp.data.class.id === "link-c1" && cp.data.class.name === "クラスL" && cp.data.class.profileId === "p-l" && cp.data.class.profileName === "ぷろふ", cp.data);
  st("PUT my class link update 200", await call("PUT", "/me/study/classes/link-c1", { token: TOK.student1, body: { name: "クラスL2", teacherName: "先生L" } }), 200);
  const cl = await call("GET", "/me/study/classes", { token: TOK.student1 });
  ok("my classes list", cl.status === 200 && cl.data.classes.length === 1 && cl.data.classes[0].name === "クラスL2" && cl.data.classes[0].profileId === null, cl.data);
  st("GET my class one 200", await call("GET", "/me/study/classes/link-c1", { token: TOK.student1 }), 200);
  st("GET my class missing 200 null", await call("GET", "/me/study/classes/no-such", { token: TOK.student1 }), 200);
  st("PUT my class bad name 400", await call("PUT", "/me/study/classes/link-c1", { token: TOK.student1, body: { name: "a".repeat(61), teacherName: "" } }), 400);
  st("PUT my class client joinedAt rejected 400", await call("PUT", "/me/study/classes/link-c1", { token: TOK.student1, body: { name: "x", teacherName: "", joinedAt: 1 } }), 400);
  st("DELETE my class 200", await call("DELETE", "/me/study/classes/link-c1", { token: TOK.student1 }), 200);
  st("DELETE my class again 404", await call("DELETE", "/me/study/classes/link-c1", { token: TOK.student1 }), 404);

  // orgs の目印（直接 PUT・GET・削除）
  const op = await call("PUT", "/me/study/orgs/sch-z", { token: TOK.student1, body: { personId: "p1", role: "student", studentPid: "p1", code: "ABC123" } });
  st("PUT my org 201", op, 201);
  ok("org link view", op.data.org.id === "sch-z" && op.data.org.personId === "p1" && op.data.org.role === "student" && op.data.org.code === "ABC123", op.data);
  st("PUT my org bad role 400", await call("PUT", "/me/study/orgs/sch-z", { token: TOK.student1, body: { personId: "p1", role: "admin" } }), 400);
  st("PUT my org bad code 400", await call("PUT", "/me/study/orgs/sch-z", { token: TOK.student1, body: { personId: "p1", role: "student", code: "abc" } }), 400);
  const ol = await call("GET", "/me/study/orgs", { token: TOK.student1 });
  ok("my orgs list", ol.status === 200 && ol.data.orgs.some((o) => o.id === "sch-z"), ol.data);
  st("DELETE my org 200", await call("DELETE", "/me/study/orgs/sch-z", { token: TOK.student1 }), 200);
  st("DELETE my org again 404", await call("DELETE", "/me/study/orgs/sch-z", { token: TOK.student1 }), 404);
}

// ---------- 3. 開発者・ロール（admins / teachers / content-editors / teacher-apps） ----------
{
  st("PUT admin non-dev 403", await call("PUT", "/study/admins/" + U.admin1, { token: TOK.student1, body: { name: "x" } }), 403);
  st("PUT admin bad uid 400", await call("PUT", "/study/admins/a%2Fb", { token: TOK.dev, body: { name: "x" } }), 400);
  const a1 = await call("PUT", "/study/admins/" + U.admin1, { token: TOK.dev, body: { name: "管理者1", org: "本部" } });
  st("PUT admin dev 201", a1, 201);
  ok("admin view", a1.data.admin.uid === U.admin1 && a1.data.admin.name === "管理者1" && a1.data.admin.createdAt >= now, a1.data);
  st("PUT admin update 200", await call("PUT", "/study/admins/" + U.admin1, { token: TOK.dev, body: { name: "管理者1改" } }), 200);
  st("GET admin self 200", await call("GET", "/study/admins/" + U.admin1, { token: TOK.admin1 }), 200);
  st("GET admin other 403", await call("GET", "/study/admins/" + U.admin1, { token: TOK.student1 }), 403);
  st("GET admins list dev 200", await call("GET", "/study/admins", { token: TOK.dev }), 200);
  st("GET admins list non-dev 403", await call("GET", "/study/admins", { token: TOK.admin1 }), 403);
  st("PUT admin bad field 400", await call("PUT", "/study/admins/" + U.admin1, { token: TOK.dev, body: { name: "x", createdAt: 1 } }), 400);
  st("DELETE admin missing 404", await call("DELETE", "/study/admins/no-such-uid", { token: TOK.dev }), 404);
  st("PUT temp admin 201", await call("PUT", "/study/admins/a-uid-tmp", { token: TOK.dev, body: { name: "tmp" } }), 201);
  st("DELETE temp admin 200", await call("DELETE", "/study/admins/a-uid-tmp", { token: TOK.dev }), 200);

  st("PUT teacher non-dev 403", await call("PUT", "/study/teachers/" + U.teacher1, { token: TOK.teacher1, body: { name: "x" } }), 403);
  const t1 = await call("PUT", "/study/teachers/" + U.teacher1, { token: TOK.dev, body: { name: "先生A", org: "テスト校" } });
  st("PUT teacher dev 201", t1, 201);
  ok("teacher view", t1.data.teacher.uid === U.teacher1 && t1.data.teacher.name === "先生A" && t1.data.teacher.approvedBy === U.dev && t1.data.teacher.code === null, t1.data);
  st("GET teacher self 200", await call("GET", "/study/teachers/" + U.teacher1, { token: TOK.teacher1 }), 200);
  st("GET teacher other 403", await call("GET", "/study/teachers/" + U.teacher1, { token: TOK.student1 }), 403);
  const tlist = await call("GET", "/study/teachers", { token: TOK.dev });
  ok("teachers list", tlist.status === 200 && tlist.data.teachers.some((t) => t.uid === U.teacher1), tlist.data);
  st("GET teachers non-dev 403", await call("GET", "/study/teachers", { token: TOK.teacher1 }), 403);
  st("PUT teacher missing name 400", await call("PUT", "/study/teachers/" + U.teacher2, { token: TOK.dev, body: {} }), 400);

  st("PUT editor non-dev 403", await call("PUT", "/study/content-editors/" + U.editor1, { token: TOK.student1, body: { name: "x" } }), 403);
  const e1 = await call("PUT", "/study/content-editors/" + U.editor1, { token: TOK.dev, body: { name: "編集者1" } });
  st("PUT editor dev 201", e1, 201);
  ok("editor view", e1.data.editor.uid === U.editor1 && e1.data.editor.grantedBy === U.dev, e1.data);
  st("PUT editor2 dev 201", await call("PUT", "/study/content-editors/" + U.editor2, { token: TOK.dev, body: { name: "編集者2" } }), 201);
  st("GET editor self 200", await call("GET", "/study/content-editors/" + U.editor1, { token: TOK.editor1 }), 200);
  st("GET editor other 403", await call("GET", "/study/content-editors/" + U.editor1, { token: TOK.student1 }), 403);
  st("GET editors list dev 200", await call("GET", "/study/content-editors", { token: TOK.dev }), 200);
  st("DELETE editor missing 404", await call("DELETE", "/study/content-editors/no-such-uid", { token: TOK.dev }), 404);

  st("PUT teacher-app other uid 403", await call("PUT", "/study/teacher-apps/" + U.student1, { token: TOK.student2, body: { name: "x" } }), 403);
  st("PUT teacher-app not invited 403", await call("PUT", "/study/teacher-apps/" + U.notinv, { token: TOK.notinv, body: { name: "x" } }), 403);
  const noacc = await call("PUT", "/study/teacher-apps/" + U.outsider, { token: TOK.outsider, body: { name: "x" } });
  st("PUT teacher-app no account 403", noacc, 403);
  code(noacc, "no-account");
  const ta = await call("PUT", "/study/teacher-apps/" + U.student2, { token: TOK.student2, body: { name: "生徒2", org: "", purpose: "授業で使いたい" } });
  st("PUT teacher-app 201", ta, 201);
  ok("teacher app pending", ta.data.app.status === "pending" && ta.data.app.uid === U.student2 && ta.data.app.createdAt >= now, ta.data);
  st("PUT teacher-app update 200", await call("PUT", "/study/teacher-apps/" + U.student2, { token: TOK.student2, body: { name: "生徒2", org: "学校", purpose: "更新" } }), 200);
  st("GET teacher-app self 200", await call("GET", "/study/teacher-apps/" + U.student2, { token: TOK.student2 }), 200);
  st("GET teacher-app other 403", await call("GET", "/study/teacher-apps/" + U.student2, { token: TOK.student1 }), 403);
  st("GET teacher-app dev 200", await call("GET", "/study/teacher-apps/" + U.student2, { token: TOK.dev }), 200);
  const appList = await call("GET", "/study/teacher-apps", { token: TOK.dev });
  ok("teacher apps list", appList.status === 200 && appList.data.apps.some((a) => a.uid === U.student2), appList.data);
  st("GET teacher-apps list non-dev 403", await call("GET", "/study/teacher-apps", { token: TOK.student2 }), 403);
  const appr = await call("PATCH", "/study/teacher-apps/" + U.student2, { token: TOK.dev, body: { status: "approved", note: "よろしく" } });
  st("PATCH teacher-app dev 200", appr, 200);
  ok("teacher app approved", appr.data.app.status === "approved" && appr.data.app.note === "よろしく" && appr.data.app.decidedAt >= now, appr.data);
  st("PATCH teacher-app non-dev 403", await call("PATCH", "/study/teacher-apps/" + U.student2, { token: TOK.student2, body: { status: "pending" } }), 403);
  st("PATCH teacher-app bad status 400", await call("PATCH", "/study/teacher-apps/" + U.student2, { token: TOK.dev, body: { status: "done" } }), 400);
  st("PATCH teacher-app missing 404", await call("PATCH", "/study/teacher-apps/no-such-uid", { token: TOK.dev, body: { status: "pending" } }), 404);
  const again = await call("PUT", "/study/teacher-apps/" + U.student2, { token: TOK.student2, body: { name: "x" } });
  st("PUT teacher-app after approved 409", again, 409);
  code(again, "already-approved");
  st("DELETE teacher-app self 200", await call("DELETE", "/study/teacher-apps/" + U.student2, { token: TOK.student2 }), 200);
  st("DELETE teacher-app missing 404", await call("DELETE", "/study/teacher-apps/" + U.student2, { token: TOK.student2 }), 404);
}

// ---------- 4. SK認定コンテンツ（studySkContent・studySkDrafts） ----------
{
  st("GET sk-content not invited 403", await call("GET", "/study/sk-content", { token: TOK.notinv }), 403);
  st("GET sk-content no account 403", await call("GET", "/study/sk-content", { token: TOK.outsider }), 403);
  const c0 = await call("PUT", "/study/sk-content/set__abc", { token: TOK.dev, body: { kind: "set", ref: "abc", deleted: false, json: '{"title":"T"}', title: "T" } });
  st("PUT sk-content dev 201", c0, 201);
  ok("sk content view", c0.data.content.id === "set__abc" && c0.data.content.deleted === false && c0.data.content.updatedBy === U.dev, c0.data);
  st("PUT sk-content update 200", await call("PUT", "/study/sk-content/set__abc", { token: TOK.dev, body: { kind: "set", ref: "abc", deleted: false, json: '{"title":"T2"}', title: "T2" } }), 200);
  const sl = await call("GET", "/study/sk-content", { token: TOK.student1 });
  ok("sk content list by studyUser", sl.status === 200 && sl.data.contents.length === 1 && sl.data.contents[0].json === '{"title":"T2"}', sl.data);
  st("GET sk-content one 200", await call("GET", "/study/sk-content/set__abc", { token: TOK.student1 }), 200);
  st("GET sk-content invalid id 400", await call("GET", "/study/sk-content/bad", { token: TOK.student1 }), 400);
  st("PUT sk-content non-dev 403", await call("PUT", "/study/sk-content/set__abc", { token: TOK.student1, body: { kind: "set", ref: "abc", deleted: false, json: "{}", title: "T" } }), 403);
  for (const [label, path, body, err] of [
    ["docId mismatch", "/study/sk-content/set__abc", { kind: "set", ref: "other", deleted: false, json: "{}", title: "T" }, "invalid-doc-id"],
    ["bad kind", "/study/sk-content/quiz__abc", { kind: "quiz", ref: "abc", deleted: false, json: "{}", title: "T" }, "invalid-doc-id"],
    ["bad ref", "/study/sk-content/set__a%20b", { kind: "set", ref: "a b", deleted: false, json: "{}", title: "T" }, "invalid-doc-id"],
    ["empty json not deleted", "/study/sk-content/set__abc", { kind: "set", ref: "abc", deleted: false, json: "", title: "T" }, "invalid-json"],
    ["deleted missing", "/study/sk-content/set__abc", { kind: "set", ref: "abc", json: "{}", title: "T" }, "invalid-deleted"],
    ["title too long", "/study/sk-content/set__abc", { kind: "set", ref: "abc", deleted: false, json: "{}", title: "x".repeat(81) }, "invalid-title"],
    ["updatedAt from client", "/study/sk-content/set__abc", { kind: "set", ref: "abc", deleted: false, json: "{}", title: "T", updatedAt: 1 }, "invalid-field"]
  ]) {
    const r = await call("PUT", path, { token: TOK.dev, body });
    st(`PUT sk-content ${label} 400`, r, 400);
    code(r, err);
  }
  st("PUT sk-content json too big 400", await call("PUT", "/study/sk-content/set__big", { token: TOK.dev, body: { kind: "set", ref: "big", deleted: false, json: "a".repeat(900001), title: "T" } }), 400);
  st("PUT sk-content deleted with empty json 201", await call("PUT", "/study/sk-content/set__gone", { token: TOK.dev, body: { kind: "set", ref: "gone", deleted: true, json: "", title: "" } }), 201);
  st("DELETE sk-content missing 404", await call("DELETE", "/study/sk-content/set__nope", { token: TOK.dev }), 404);
  st("DELETE sk-content dev 200", await call("DELETE", "/study/sk-content/set__gone", { token: TOK.dev }), 200);

  st("PUT draft non-editor 403", await call("PUT", "/study/sk-drafts/set__abc", { token: TOK.student1, body: { kind: "set", ref: "abc", deleted: false, json: "{}", title: "T" } }), 403);
  const d1 = await call("PUT", "/study/sk-drafts/set__abc", { token: TOK.editor1, body: { kind: "set", ref: "abc", deleted: false, json: '{"title":"D"}', title: "D", authorName: "編集者1" } });
  st("PUT draft editor 201", d1, 201);
  ok("draft view", d1.data.draft.author === U.editor1 && d1.data.draft.status === "pending" && d1.data.draft.authorName === "編集者1" && d1.data.draft.deleted === false, d1.data);
  st("PUT draft editor update 200", await call("PUT", "/study/sk-drafts/set__abc", { token: TOK.editor1, body: { kind: "set", ref: "abc", deleted: false, json: '{"title":"D2"}', title: "D2" } }), 200);
  const dl1 = await call("GET", "/study/sk-drafts", { token: TOK.editor1 });
  ok("drafts own list", dl1.status === 200 && dl1.data.drafts.length === 1, dl1.data);
  st("GET drafts non-editor 403", await call("GET", "/study/sk-drafts", { token: TOK.student1 }), 403);
  const dl3 = await call("GET", "/study/sk-drafts", { token: TOK.dev });
  ok("drafts dev list", dl3.status === 200 && dl3.data.drafts.length === 1, dl3.data);
  st("GET draft other editor 403", await call("GET", "/study/sk-drafts/set__abc", { token: TOK.editor2 }), 403);
  st("GET draft dev 200", await call("GET", "/study/sk-drafts/set__abc", { token: TOK.dev }), 200);
  st("PUT draft other editor 403", await call("PUT", "/study/sk-drafts/set__abc", { token: TOK.editor2, body: { kind: "set", ref: "abc", deleted: false, json: "{}", title: "T" } }), 403);
  st("PUT draft client author rejected 400", await call("PUT", "/study/sk-drafts/set__abc", { token: TOK.editor1, body: { kind: "set", ref: "abc", deleted: false, json: "{}", title: "T", author: "someone" } }), 400);
  st("DELETE draft other editor 403", await call("DELETE", "/study/sk-drafts/set__abc", { token: TOK.editor2 }), 403);
  st("DELETE draft dev 200", await call("DELETE", "/study/sk-drafts/set__abc", { token: TOK.dev }), 200);
  st("DELETE draft missing 404", await call("DELETE", "/study/sk-drafts/set__abc", { token: TOK.dev }), 404);
}

// ---------- 5. 学校・名簿（組織モデル）・スタッフコード ----------
let SID = null;
let teacherPersonId = null;
let studentPersonId = null;
let student2PersonId = null;
let teacher2PersonId = null;
const V = {}; // あとで使う ID・コード
{
  st("POST school non-admin 403", await call("POST", "/study/schools", { token: TOK.teacher1, body: { name: "x" } }), 403);
  st("POST school non-(studyAdmin) 403", await call("POST", "/study/schools", { token: TOK.star, body: { name: "x" } }), 403);
  const sc = await call("POST", "/study/schools", { token: TOK.admin1, body: { name: "テスト校" } });
  st("POST school admin 201", sc, 201);
  SID = sc.data.school.id;
  ok("school view", sc.data.school.ownerUid === U.admin1 && sc.data.school.name === "テスト校" && sc.data.school.createdAt >= now, sc.data);
  st("POST school bad name 400", await call("POST", "/study/schools", { token: TOK.admin1, body: { name: "" } }), 400);
  const sl = await call("GET", "/study/schools", { token: TOK.admin1 });
  ok("schools own list", sl.status === 200 && sl.data.schools.some((s) => s.id === SID), sl.data);
  st("GET schools non-admin 403", await call("GET", "/study/schools", { token: TOK.student1 }), 403);
  st("GET schools dev all 200", await call("GET", "/study/schools", { token: TOK.dev }), 200);
  st("GET school owner 200", await call("GET", "/study/schools/" + SID, { token: TOK.admin1 }), 200);
  st("GET school dev 200", await call("GET", "/study/schools/" + SID, { token: TOK.dev }), 200);
  st("GET school other 403", await call("GET", "/study/schools/" + SID, { token: TOK.student1 }), 403);
  st("GET school missing 404", await call("GET", "/study/schools/no-such-school", { token: TOK.dev }), 404);
  st("PATCH school owner 200", await call("PATCH", "/study/schools/" + SID, { token: TOK.admin1, body: { name: "テスト校2" } }), 200);
  st("PATCH school other 403", await call("PATCH", "/study/schools/" + SID, { token: TOK.star, body: { name: "x" } }), 403);
  st("PATCH school bad field 400", await call("PATCH", "/study/schools/" + SID, { token: TOK.admin1, body: { name: "x", ownerUid: "y" } }), 400);
  await call("PATCH", "/study/schools/" + SID, { token: TOK.admin1, body: { name: "テスト校" } });

  // スタッフコード
  st("POST staff-code admin non-dev 403", await call("POST", "/study/staff-codes", { token: TOK.admin1, body: { role: "admin", name: "x" } }), 403);
  const acode = await call("POST", "/study/staff-codes", { token: TOK.dev, body: { role: "admin", name: "管理者2" } });
  st("POST staff-code admin dev 201", acode, 201);
  ok("staff code shape", /^[A-Z0-9]{6}$/.test(acode.data.staffCode.code) && acode.data.staffCode.role === "admin" && acode.data.staffCode.claimedBy === null, acode.data);
  st("POST staff-code teacher non-owner 403", await call("POST", "/study/staff-codes", { token: TOK.admin1, body: { role: "teacher", name: "x", schoolId: "no-such", schoolName: "y" } }), 403);
  st("POST staff-code teacher missing schoolName 400", await call("POST", "/study/staff-codes", { token: TOK.admin1, body: { role: "teacher", name: "x", schoolId: SID } }), 400);
  st("POST staff-code bad role 400", await call("POST", "/study/staff-codes", { token: TOK.dev, body: { role: "owner", name: "x" } }), 400);

  const tc = await call("POST", "/study/staff-codes", { token: TOK.admin1, body: { role: "teacher", name: "先生A", schoolId: SID, schoolName: "テスト校" } });
  st("POST staff-code teacher owner 201", tc, 201);
  const teacherCode = tc.data.staffCode.code;
  st("GET staff-code student 200", await call("GET", "/study/staff-codes/" + teacherCode, { token: TOK.student1 }), 200);
  st("GET staff-code not invited 403", await call("GET", "/study/staff-codes/" + teacherCode, { token: TOK.notinv }), 403);
  st("GET staff-code invalid format 400", await call("GET", "/study/staff-codes/abc", { token: TOK.student1 }), 400);
  st("GET staff-code missing 200 null", await call("GET", "/study/staff-codes/ZZZ999", { token: TOK.student1 }), 200);

  const nc = await call("POST", "/study/staff-codes/" + teacherCode + "/redeem", { token: TOK.noconn });
  st("redeem not-connected 403", nc, 403);
  code(nc, "not-connected");
  st("redeem not-invited 403", await call("POST", "/study/staff-codes/" + teacherCode + "/redeem", { token: TOK.notinv }), 403);
  st("redeem invalid code 400", await call("POST", "/study/staff-codes/xx/redeem", { token: TOK.teacher1 }), 400);
  st("redeem missing code 404", await call("POST", "/study/staff-codes/ZZZ999/redeem", { token: TOK.teacher1 }), 404);

  const rd = await call("POST", "/study/staff-codes/" + teacherCode + "/redeem", { token: TOK.teacher1 });
  st("redeem teacher code 200", rd, 200);
  ok("redeem teacher body", rd.data.ok === true && rd.data.role === "teacher" && rd.data.schoolId === SID, rd.data);
  ok("staff code claimed", row("SELECT claimed_by FROM study_staff_codes WHERE code = ?", teacherCode).claimed_by === U.teacher1);
  ok("school staff row", !!row("SELECT 1 AS x FROM study_school_staff WHERE school_id = ? AND uid = ?", SID, U.teacher1));
  ok("staff link row", row("SELECT school_name FROM study_staff_links WHERE uid = ? AND school_id = ?", U.teacher1, SID).school_name === "テスト校");
  st("redeem same code again 409", await call("POST", "/study/staff-codes/" + teacherCode + "/redeem", { token: TOK.teacher2 }), 409);

  const tc2 = await call("POST", "/study/staff-codes", { token: TOK.admin1, body: { role: "teacher", name: "先生B", schoolId: SID, schoolName: "テスト校" } });
  const rd2 = await call("POST", "/study/staff-codes/" + tc2.data.staffCode.code + "/redeem", { token: TOK.teacher2 });
  st("redeem teacher code (no teachers row) 200", rd2, 200);
  ok("teacher2 teachers row created via code", row("SELECT name, code FROM study_teachers WHERE uid = ?", U.teacher2).name === "先生B");
  const tc3 = await call("POST", "/study/staff-codes", { token: TOK.admin1, body: { role: "teacher", name: "先生B2", schoolId: SID, schoolName: "テスト校" } });
  const dup = await call("POST", "/study/staff-codes/" + tc3.data.staffCode.code + "/redeem", { token: TOK.teacher2 });
  st("redeem second teacher code for same school 409", dup, 409);
  code(dup, "already-exists");

  const rdA = await call("POST", "/study/staff-codes/" + acode.data.staffCode.code + "/redeem", { token: TOK.admin2 });
  st("redeem admin code 200", rdA, 200);
  ok("admin2 row created", row("SELECT name FROM study_admins WHERE uid = ?", U.admin2).name === "管理者2");
  const acode2 = await call("POST", "/study/staff-codes", { token: TOK.dev, body: { role: "admin", name: "もう一つ" } });
  const rdA2 = await call("POST", "/study/staff-codes/" + acode2.data.staffCode.code + "/redeem", { token: TOK.admin2 });
  st("redeem admin code when already admin 409", rdA2, 409);

  const scl = await call("GET", "/study/staff-codes", { token: TOK.admin1 });
  ok("staff codes own list", scl.status === 200 && scl.data.staffCodes.length >= 2 && scl.data.staffCodes.every((c) => c.ownerUid === U.admin1), scl.data);
  st("GET staff codes non-admin 403", await call("GET", "/study/staff-codes", { token: TOK.teacher1 }), 403);
  const sclDev = await call("GET", "/study/staff-codes", { token: TOK.dev });
  ok("staff codes dev list", sclDev.status === 200 && sclDev.data.staffCodes.some((c) => c.role === "admin"), sclDev.data);
  st("DELETE staff code other admin 403", await call("DELETE", "/study/staff-codes/" + teacherCode, { token: TOK.admin2 }), 403);
  const temp = await call("POST", "/study/staff-codes", { token: TOK.admin1, body: { role: "teacher", name: "消す先生", schoolId: SID, schoolName: "テスト校" } });
  st("DELETE staff code owner 200", await call("DELETE", "/study/staff-codes/" + temp.data.staffCode.code, { token: TOK.admin1 }), 200);
  st("DELETE staff code missing 404", await call("DELETE", "/study/staff-codes/" + temp.data.staffCode.code, { token: TOK.admin1 }), 404);

  // 学校の先生名簿（staff）
  st("GET school staff owner 200", await call("GET", "/study/schools/" + SID + "/staff", { token: TOK.admin1 }), 200);
  st("GET school staff non-owner 403", await call("GET", "/study/schools/" + SID + "/staff", { token: TOK.teacher1 }), 403);
  st("GET school staff self 200", await call("GET", "/study/schools/" + SID + "/staff/" + U.teacher1, { token: TOK.teacher1 }), 200);
  st("GET school staff other 403", await call("GET", "/study/schools/" + SID + "/staff/" + U.teacher1, { token: TOK.student1 }), 403);
  const rn = await call("PATCH", "/study/schools/" + SID + "/staff/" + U.teacher1, { token: TOK.admin1, body: { name: "先生A改" } });
  st("PATCH school staff owner 200", rn, 200);
  ok("staff renamed", rn.data.staff.name === "先生A改", rn.data);
  st("PATCH school staff bad 400", await call("PATCH", "/study/schools/" + SID + "/staff/" + U.teacher1, { token: TOK.admin1, body: { name: "" } }), 400);
  st("PATCH school staff non-owner 403", await call("PATCH", "/study/schools/" + SID + "/staff/" + U.teacher1, { token: TOK.teacher1, body: { name: "x" } }), 403);

  // 名簿（people）: 一括作成
  st("POST people non-owner 403", await call("POST", "/study/schools/" + SID + "/people", { token: TOK.teacher1, body: { role: "student", names: ["x"] } }), 403);
  st("POST people bad role 400", await call("POST", "/study/schools/" + SID + "/people", { token: TOK.admin1, body: { role: "admin", names: ["x"] } }), 400);
  st("POST people empty names 400", await call("POST", "/study/schools/" + SID + "/people", { token: TOK.admin1, body: { role: "student", names: [] } }), 400);
  st("POST people name too long 400", await call("POST", "/study/schools/" + SID + "/people", { token: TOK.admin1, body: { role: "student", names: ["a".repeat(41)] } }), 400);
  const ppl = await call("POST", "/study/schools/" + SID + "/people", { token: TOK.admin1, body: { role: "student", names: ["生徒A", "生徒B", "生徒A"] } });
  st("POST people bulk 201", ppl, 201);
  ok("people bulk created 2 (deduped)", ppl.data.people.length === 2 && ppl.data.people.every((p) => /^[A-Z0-9]{6}$/.test(p.code)), ppl.data);
  studentPersonId = ppl.data.people[0].id;
  student2PersonId = ppl.data.people[1].id;
  ok("people rows", cnt("SELECT COUNT(*) AS n FROM study_people WHERE school_id = ?", SID) === 2);
  ok("person codes rows", cnt("SELECT COUNT(*) AS n FROM study_people_codes WHERE school_id = ?", SID) === 2);
  ok("person join codes rows", cnt("SELECT COUNT(*) AS n FROM study_join_codes WHERE school_id = ?", SID) === 2);

  const tp = await call("POST", "/study/schools/" + SID + "/people", { token: TOK.admin1, body: { role: "teacher", names: ["担任A"] } });
  st("POST people teacher 201", tp, 201);
  teacherPersonId = tp.data.people[0].id;
  const tp2 = await call("POST", "/study/schools/" + SID + "/people", { token: TOK.admin1, body: { role: "teacher", names: ["担任B"] } });
  teacher2PersonId = tp2.data.people[0].id;

  const pl = await call("GET", "/study/schools/" + SID + "/people?role=student", { token: TOK.admin1 });
  ok("people list owner role filter", pl.status === 200 && pl.data.people.length === 2 && pl.data.people.every((p) => p.role === "student"), pl.data);
  st("GET people bad role 400", await call("GET", "/study/schools/" + SID + "/people?role=admin", { token: TOK.admin1 }), 400);
  st("GET people non-owner 403", await call("GET", "/study/schools/" + SID + "/people", { token: TOK.teacher1 }), 403);
  st("GET people mine=1 non-admin-login 403", await call("GET", "/study/schools/" + SID + "/people?mine=1", { token: TOK.hubid }), 403);
  const mine0 = await call("GET", "/study/schools/" + SID + "/people?mine=1", { token: TOK.student1 });
  ok("people mine=1 empty before claim", mine0.status === 200 && mine0.data.people.length === 0, mine0.data);

  st("GET person owner 200", await call("GET", "/study/schools/" + SID + "/people/" + studentPersonId, { token: TOK.admin1 }), 200);
  st("GET person other 403", await call("GET", "/study/schools/" + SID + "/people/" + studentPersonId, { token: TOK.student1 }), 403);
  st("GET person missing 404", await call("GET", "/study/schools/" + SID + "/people/no-such", { token: TOK.admin1 }), 404);
  st("GET person classes owner 200", await call("GET", "/study/schools/" + SID + "/people/" + studentPersonId + "/classes", { token: TOK.admin1 }), 200);

  const pc = await call("GET", "/study/schools/" + SID + "/people/" + studentPersonId + "/code", { token: TOK.admin1 });
  ok("person code owner", pc.status === 200 && pc.data.code && /^[A-Z0-9]{6}$/.test(pc.data.code.code), pc.data);
  st("GET person code student 403", await call("GET", "/study/schools/" + SID + "/people/" + studentPersonId + "/code", { token: TOK.student1 }), 403);
  const codeA = pc.data.code.code;

  // 参加（学校の名簿に結びつく）
  st("POST join bad code 400", await call("POST", "/study/join", { token: TOK.student1, body: { code: "??" } }), 400);
  st("POST join unknown code 404", await call("POST", "/study/join", { token: TOK.student1, body: { code: "ZZZ999" } }), 404);
  st("POST join not-connected 403", await call("POST", "/study/join", { token: TOK.noconn, body: { code: codeA } }), 403);
  st("POST join not-invited 403", await call("POST", "/study/join", { token: TOK.notinv, body: { code: codeA } }), 403);
  const jn = await call("POST", "/study/join", { token: TOK.student1, body: { code: codeA.toLowerCase() } });
  st("POST join org 200", jn, 200);
  ok("join org body", jn.data.ok === true && jn.data.kind === "org" && jn.data.schoolId === SID && jn.data.personId === studentPersonId && jn.data.role === "student", jn.data);
  ok("person claimed", row("SELECT claimed_by FROM study_people WHERE school_id = ? AND person_id = ?", SID, studentPersonId).claimed_by === U.student1);
  const orgLink = row("SELECT * FROM study_org_links WHERE uid = ? AND school_id = ?", U.student1, SID);
  ok("org link created", orgLink && orgLink.person_id === studentPersonId && orgLink.student_pid === studentPersonId && orgLink.code === codeA, orgLink);
  const myo = await call("GET", "/me/study/orgs", { token: TOK.student1 });
  ok("my orgs has schoolName from study_schools", myo.status === 200 && myo.data.orgs[0].schoolName === "テスト校" && myo.data.orgs[0].role === "student", myo.data);
  const mine1 = await call("GET", "/study/schools/" + SID + "/people?mine=1", { token: TOK.student1 });
  ok("people mine=1 returns claimed", mine1.status === 200 && mine1.data.people.length === 1 && mine1.data.people[0].id === studentPersonId, mine1.data);
  st("POST join same code again 409", await call("POST", "/study/join", { token: TOK.student2, body: { code: codeA } }), 409);
  st("GET person self 200", await call("GET", "/study/schools/" + SID + "/people/" + studentPersonId, { token: TOK.student1 }), 200);
  st("GET person classes self 200", await call("GET", "/study/schools/" + SID + "/people/" + studentPersonId + "/classes", { token: TOK.student1 }), 200);

  // 学校から抜ける
  st("DELETE my org 200", await call("DELETE", "/me/study/orgs/" + SID, { token: TOK.student1 }), 200);
  ok("person unclaimed on leave", row("SELECT claimed_by FROM study_people WHERE school_id = ? AND person_id = ?", SID, studentPersonId).claimed_by === null);
  ok("org link gone on leave", !row("SELECT 1 AS x FROM study_org_links WHERE uid = ? AND school_id = ?", U.student1, SID));
  st("DELETE my org again 404", await call("DELETE", "/me/study/orgs/" + SID, { token: TOK.student1 }), 404);

  // 専用コード作り直し（未結びつけだけ）
  const rc = await call("POST", "/study/schools/" + SID + "/people/" + studentPersonId + "/code", { token: TOK.admin1, body: {} });
  st("POST reissue person code 200", rc, 200);
  ok("reissue changed code & old join code gone", rc.data.code !== codeA && row("SELECT code FROM study_people_codes WHERE school_id = ? AND person_id = ?", SID, studentPersonId).code === rc.data.code
    && !row("SELECT 1 AS x FROM study_join_codes WHERE code = ?", codeA), rc.data);
  const codeA2 = rc.data.code;
  st("POST reissue non-owner 403", await call("POST", "/study/schools/" + SID + "/people/" + studentPersonId + "/code", { token: TOK.teacher1, body: {} }), 403);

  // 名前変更（未結びつけ）→ コードも作り直し
  const rn1 = await call("PATCH", "/study/schools/" + SID + "/people/" + studentPersonId, { token: TOK.admin1, body: { name: "生徒A改" } });
  st("PATCH person rename (unclaimed) 200", rn1, 200);
  ok("rename reissues code", rn1.data.code && rn1.data.code !== codeA2 && rn1.data.person.name === "生徒A改", rn1.data);
  const codeA3 = rn1.data.code;
  st("PATCH person note 200", await call("PATCH", "/study/schools/" + SID + "/people/" + studentPersonId, { token: TOK.admin1, body: { note: "メモ" } }), 200);
  st("PATCH person bad status 400", await call("PATCH", "/study/schools/" + SID + "/people/" + studentPersonId, { token: TOK.admin1, body: { status: "paused" } }), 400);
  st("PATCH person unknown field 400", await call("PATCH", "/study/schools/" + SID + "/people/" + studentPersonId, { token: TOK.admin1, body: { role: "teacher" } }), 400);
  st("PATCH person non-owner 403", await call("PATCH", "/study/schools/" + SID + "/people/" + studentPersonId, { token: TOK.student1, body: { note: "x" } }), 403);

  // 停止中は参加できない
  st("PATCH person suspend 200", await call("PATCH", "/study/schools/" + SID + "/people/" + studentPersonId, { token: TOK.admin1, body: { status: "suspended" } }), 200);
  const sus = await call("POST", "/study/join", { token: TOK.student1, body: { code: codeA3 } });
  st("join suspended person 403", sus, 403);
  code(sus, "suspended");
  st("PATCH person active 200", await call("PATCH", "/study/schools/" + SID + "/people/" + studentPersonId, { token: TOK.admin1, body: { status: "active" } }), 200);

  // 結びつけを外す（release）→ 新しいコード
  st("POST join org again 200", await call("POST", "/study/join", { token: TOK.student1, body: { code: codeA3 } }), 200);
  const rel = await call("PATCH", "/study/schools/" + SID + "/people/" + studentPersonId, { token: TOK.admin1, body: { release: true } });
  st("PATCH person release 200", rel, 200);
  ok("release unclaims & new code", rel.data.person.claimedBy === null && rel.data.code && rel.data.code !== codeA3, rel.data);
  st("join after release 200", await call("POST", "/study/join", { token: TOK.student1, body: { code: rel.data.code } }), 200);
  const r409 = await call("POST", "/study/schools/" + SID + "/people/" + studentPersonId + "/code", { token: TOK.admin1, body: {} });
  st("reissue code for claimed person 409", r409, 409);
  code(r409, "claimed");
  st("student1 leaves org 200", await call("DELETE", "/me/study/orgs/" + SID, { token: TOK.student1 }), 200);
  const rc2 = await call("POST", "/study/schools/" + SID + "/people/" + studentPersonId + "/code", { token: TOK.admin1, body: {} });
  st("reissue after leave 200", rc2, 200);
  const codeA4 = rc2.data.code;
  st("student1 rejoins org 200", await call("POST", "/study/join", { token: TOK.student1, body: { code: codeA4 } }), 200);
  V.codeA4 = codeA4;

  // 先生（teacher1）を学校の名簿（org の先生）に結びつける
  const tpc = await call("GET", "/study/schools/" + SID + "/people/" + teacherPersonId + "/code", { token: TOK.admin1 });
  const tj = await call("POST", "/study/join", { token: TOK.teacher1, body: { code: tpc.data.code.code } });
  st("POST join org (teacher) 200", tj, 200);
  ok("teacher org link", row("SELECT teacher_pid, role FROM study_org_links WHERE uid = ? AND school_id = ?", U.teacher1, SID).teacher_pid === teacherPersonId);
  st("GET people as org teacher 200", await call("GET", "/study/schools/" + SID + "/people", { token: TOK.teacher1 }), 200);
  st("GET people as staff-not-org 403", await call("GET", "/study/schools/" + SID + "/people", { token: TOK.teacher2 }), 403);

  // 名簿から消す（まだ使われていない人）
  const delP = await call("POST", "/study/schools/" + SID + "/people", { token: TOK.admin1, body: { role: "student", names: ["消す人"] } });
  const delPid = delP.data.people[0].id;
  const delCode = delP.data.people[0].code;
  st("DELETE person owner 200", await call("DELETE", "/study/schools/" + SID + "/people/" + delPid, { token: TOK.admin1 }), 200);
  ok("deleted person rows gone", !row("SELECT 1 AS x FROM study_people WHERE school_id = ? AND person_id = ?", SID, delPid)
    && !row("SELECT 1 AS x FROM study_people_codes WHERE school_id = ? AND person_id = ?", SID, delPid)
    && !row("SELECT 1 AS x FROM study_join_codes WHERE code = ?", delCode));
  st("DELETE person missing 404", await call("DELETE", "/study/schools/" + SID + "/people/" + delPid, { token: TOK.admin1 }), 404);
}

// ---------- 6. クラス（組織モデル・従来）・参加コード・プロファイル・参加 ----------
let orgClassId = null;   // teacher1 が作る org クラス
let orgClass2Id = null;  // admin1 が作る org クラス
let legacyClassId = null;
let legacyJoinCode = null;
let legacyProfileId = null;
let legacyProfileCode = null;
let legacyProfileId2 = null;
let legacyProfileCode2 = null;
{
  st("POST class student 403", await call("POST", "/study/classes", { token: TOK.student1, body: { name: "x", schoolId: SID, orgModel: true } }), 403);
  st("POST class teacher2 (not org member) org 403", await call("POST", "/study/classes", { token: TOK.teacher2, body: { name: "x", schoolId: SID, orgModel: true } }), 403);
  st("POST class validation name 400", await call("POST", "/study/classes", { token: TOK.admin1, body: { name: "", schoolId: SID, orgModel: true } }), 400);
  st("POST class validation schoolId 400", await call("POST", "/study/classes", { token: TOK.admin1, body: { name: "x", orgModel: true } }), 400);
  st("POST class orgModel not bool 400", await call("POST", "/study/classes", { token: TOK.admin1, body: { name: "x", schoolId: SID, orgModel: "yes" } }), 400);

  const oc = await call("POST", "/study/classes", { token: TOK.teacher1, body: { name: "クラス1", schoolId: SID, orgModel: true } });
  st("POST org class by org teacher 201", oc, 201);
  orgClassId = oc.data.class.id;
  ok("org class view", oc.data.class.orgModel === true && oc.data.class.ownerUid === U.teacher1 && oc.data.class.schoolId === SID && oc.data.class.schoolName === "テスト校" && oc.data.class.joinCode === null, oc.data);
  ok("org class first teacher row", row("SELECT name FROM study_class_teachers WHERE class_id = ? AND pid = ?", orgClassId, teacherPersonId).name === "担任A");
  ok("org class people_classes row", row("SELECT role FROM study_people_classes WHERE school_id = ? AND person_id = ? AND class_id = ?", SID, teacherPersonId, orgClassId).role === "teacher");

  const oc2 = await call("POST", "/study/classes", { token: TOK.admin1, body: { name: "クラス2", schoolId: SID, orgModel: true } });
  st("POST org class by school owner 201", oc2, 201);
  orgClass2Id = oc2.data.class.id;
  ok("org class2 no teachers", cnt("SELECT COUNT(*) AS n FROM study_class_teachers WHERE class_id = ?", orgClass2Id) === 0);

  st("POST legacy class student 403", await call("POST", "/study/classes", { token: TOK.student1, body: { name: "x", schoolId: SID } }), 403);
  const lc = await call("POST", "/study/classes", { token: TOK.teacher1, body: { name: "旧クラス", teacherName: "先生A", schoolId: SID } });
  st("POST legacy class 201", lc, 201);
  legacyClassId = lc.data.class.id;
  legacyJoinCode = lc.data.class.joinCode;
  ok("legacy class view", lc.data.class.orgModel === null && lc.data.class.open === true && /^[A-Z0-9]{6}$/.test(legacyJoinCode) && lc.data.class.joinCode === legacyJoinCode, lc.data);
  ok("legacy join code row", row("SELECT class_id, owner_uid, class_name FROM study_join_codes WHERE code = ?", legacyJoinCode).class_id === legacyClassId);

  const tl = await call("GET", "/study/classes", { token: TOK.teacher1 });
  ok("teacher classes list", tl.status === 200 && tl.data.classes.length === 2 && tl.data.classes.every((c) => c.ownerUid === U.teacher1), tl.data);
  st("GET classes student 403", await call("GET", "/study/classes", { token: TOK.student1 }), 403);
  const al = await call("GET", "/study/classes?schoolId=" + SID, { token: TOK.admin1 });
  ok("school owner classes list", al.status === 200 && al.data.classes.length === 3, al.data);
  st("GET classes?schoolId= non-owner 403", await call("GET", "/study/classes?schoolId=" + SID, { token: TOK.teacher1 }), 403);

  st("GET class teacher 200", await call("GET", "/study/classes/" + legacyClassId, { token: TOK.teacher1 }), 200);
  st("GET class school owner 200", await call("GET", "/study/classes/" + orgClassId, { token: TOK.admin1 }), 200);
  st("GET class dev 200", await call("GET", "/study/classes/" + legacyClassId, { token: TOK.dev }), 200);
  st("GET class other 403", await call("GET", "/study/classes/" + legacyClassId, { token: TOK.student1 }), 403);
  st("GET class missing 404", await call("GET", "/study/classes/no-such-class", { token: TOK.dev }), 404);

  // レビュー High #4: 従来クラスの持ち主でも、学校スタッフ（study_school_staff）を外されたら読めない
  //   （isClassLegacyOwner は isTeacher() && ownerUid == uid && isSchoolStaff(schoolId)。以前は余分な分岐
  //    (isTeacher() && ownerUid == uid) で学校スタッフでなくても読めていた。その迂回が閉じていることを見る）
  {
    const t2c = await call("POST", "/study/classes", { token: TOK.teacher2, body: { name: "先生Bの旧クラス", teacherName: "先生B", schoolId: SID } });
    st("POST legacy class by teacher2 201", t2c, 201);
    const t2ClassId = t2c.data.class.id;
    st("GET class owner teacher while staff 200", await call("GET", "/study/classes/" + t2ClassId, { token: TOK.teacher2 }), 200);
    st("DELETE teacher2 from school staff 200", await call("DELETE", "/study/schools/" + SID + "/staff/" + U.teacher2, { token: TOK.admin1 }), 200);
    ok("teacher2 still study teacher, not school staff", !!row("SELECT 1 AS x FROM study_teachers WHERE uid = ?", U.teacher2)
      && !row("SELECT 1 AS x FROM study_school_staff WHERE school_id = ? AND uid = ?", SID, U.teacher2));
    const noStaff = await call("GET", "/study/classes/" + t2ClassId, { token: TOK.teacher2 });
    st("GET class owner teacher no longer staff 403 (bypass closed)", noStaff, 403);
    code(noStaff, "forbidden");
    st("GET class as school owner still 200", await call("GET", "/study/classes/" + t2ClassId, { token: TOK.admin1 }), 200);
    st("GET class as dev still 200", await call("GET", "/study/classes/" + t2ClassId, { token: TOK.dev }), 200);
    // 元に戻す（以降のテストで teacher2 は学校スタッフのまま）
    db.raw.prepare("INSERT INTO study_school_staff (school_id, uid, name, code, joined_at) VALUES (?, ?, ?, ?, ?)")
      .run(SID, U.teacher2, "先生B", "", now);
    st("GET class owner teacher after staff restored 200", await call("GET", "/study/classes/" + t2ClassId, { token: TOK.teacher2 }), 200);
    st("DELETE teacher2 legacy class 200", await call("DELETE", "/study/classes/" + t2ClassId, { token: TOK.teacher2 }), 200);
  }

  st("PATCH legacy class owner 200", await call("PATCH", "/study/classes/" + legacyClassId, { token: TOK.teacher1, body: { name: "旧クラス改", teacherName: "先生A", open: true } }), 200);
  st("PATCH legacy class non-owner 403", await call("PATCH", "/study/classes/" + legacyClassId, { token: TOK.admin1, body: { name: "x" } }), 403);
  st("PATCH org class manager (teacher) 200", await call("PATCH", "/study/classes/" + orgClassId, { token: TOK.teacher1, body: { name: "クラス1改" } }), 200);
  st("PATCH org class school owner 200", await call("PATCH", "/study/classes/" + orgClass2Id, { token: TOK.admin1, body: { name: "クラス2改" } }), 200);
  st("PATCH org class non-manager 403", await call("PATCH", "/study/classes/" + orgClassId, { token: TOK.teacher2, body: { name: "x" } }), 403);
  st("PATCH class bad field 400", await call("PATCH", "/study/classes/" + legacyClassId, { token: TOK.teacher1, body: { ownerUid: "x" } }), 400);

  const renewed = await call("POST", "/study/classes/" + legacyClassId + "/join-code", { token: TOK.teacher1 });
  st("renew legacy join code 200", renewed, 200);
  ok("renewed code changed & old deleted & class updated", renewed.data.joinCode !== legacyJoinCode
    && !row("SELECT 1 AS x FROM study_join_codes WHERE code = ?", legacyJoinCode)
    && row("SELECT join_code FROM study_classes WHERE class_id = ?", legacyClassId).join_code === renewed.data.joinCode, renewed.data);
  legacyJoinCode = renewed.data.joinCode;
  st("renew org class join code 400", await call("POST", "/study/classes/" + orgClassId + "/join-code", { token: TOK.teacher1 }), 400);
  st("renew join code non-owner 403", await call("POST", "/study/classes/" + legacyClassId + "/join-code", { token: TOK.teacher2 }), 403);

  st("POST profiles non-owner 403", await call("POST", "/study/classes/" + legacyClassId + "/profiles", { token: TOK.student1, body: { names: ["x"] } }), 403);
  st("POST profiles bad names 400", await call("POST", "/study/classes/" + legacyClassId + "/profiles", { token: TOK.teacher1, body: { names: [] } }), 400);
  const pf = await call("POST", "/study/classes/" + legacyClassId + "/profiles", { token: TOK.teacher1, body: { names: ["太郎", "花子", "太郎"] } });
  st("POST profiles 201", pf, 201);
  ok("profiles created 2 (deduped)", pf.data.profiles.length === 2 && pf.data.profiles.every((p) => /^[A-Z0-9]{6}$/.test(p.code)), pf.data);
  legacyProfileId = pf.data.profiles[0].id;
  legacyProfileCode = pf.data.profiles[0].code;
  legacyProfileId2 = pf.data.profiles[1].id;
  legacyProfileCode2 = pf.data.profiles[1].code;
  ok("profile rows + join codes", cnt("SELECT COUNT(*) AS n FROM study_class_profiles WHERE class_id = ?", legacyClassId) === 2
    && cnt("SELECT COUNT(*) AS n FROM study_join_codes WHERE class_id = ? AND profile_id IS NOT NULL", legacyClassId) === 2);

  const pfl = await call("GET", "/study/classes/" + legacyClassId + "/profiles", { token: TOK.teacher1 });
  ok("profiles list", pfl.status === 200 && pfl.data.profiles.length === 2, pfl.data);
  st("GET profiles student 403", await call("GET", "/study/classes/" + legacyClassId + "/profiles", { token: TOK.student1 }), 403);
  st("GET profile student not claimed 403", await call("GET", "/study/classes/" + legacyClassId + "/profiles/" + legacyProfileId, { token: TOK.student1 }), 403);

  // 生徒が専用コードで参加
  st("POST join class code 200", await call("POST", "/study/join", { token: TOK.student1, body: { code: legacyProfileCode } }), 200);
  ok("class member created", row("SELECT name, profile_id FROM study_class_members WHERE class_id = ? AND uid = ?", legacyClassId, U.student1).profile_id === legacyProfileId);
  ok("profile claimed", row("SELECT claimed_by FROM study_class_profiles WHERE class_id = ? AND profile_id = ?", legacyClassId, legacyProfileId).claimed_by === U.student1);
  const mcl = await call("GET", "/me/study/classes", { token: TOK.student1 });
  ok("my classes link after join", mcl.status === 200 && mcl.data.classes.length === 1 && mcl.data.classes[0].id === legacyClassId && mcl.data.classes[0].profileId === legacyProfileId && mcl.data.classes[0].profileName === "太郎", mcl.data);
  st("join class code again (claimed) 409", await call("POST", "/study/join", { token: TOK.student2, body: { code: legacyProfileCode } }), 409);
  st("GET profile claimed self 200", await call("GET", "/study/classes/" + legacyClassId + "/profiles/" + legacyProfileId, { token: TOK.student1 }), 200);
  st("GET class as member 200", await call("GET", "/study/classes/" + legacyClassId, { token: TOK.student1 }), 200);

  const ml = await call("GET", "/study/classes/" + legacyClassId + "/members", { token: TOK.teacher1 });
  ok("members list owner", ml.status === 200 && ml.data.members.length === 1, ml.data);
  st("GET members student 403", await call("GET", "/study/classes/" + legacyClassId + "/members", { token: TOK.student1 }), 403);
  st("GET member self 200", await call("GET", "/study/classes/" + legacyClassId + "/members/" + U.student1, { token: TOK.student1 }), 200);
  st("GET member other 403", await call("GET", "/study/classes/" + legacyClassId + "/members/" + U.student1, { token: TOK.student2 }), 403);

  const rp = await call("PATCH", "/study/classes/" + legacyClassId + "/profiles/" + legacyProfileId, { token: TOK.teacher1, body: { name: "太郎改" } });
  st("PATCH profile (claimed) 200", rp, 200);
  ok("claimed rename keeps code", rp.data.profile.name === "太郎改" && rp.data.profile.code === legacyProfileCode && !rp.data.code, rp.data);

  const oldProfileCode = legacyProfileCode;
  const rs = await call("POST", "/study/classes/" + legacyClassId + "/profiles/" + legacyProfileId + "/reset", { token: TOK.teacher1, body: { release: true } });
  st("POST reset profile release 200", rs, 200);
  ok("reset releases & new code", rs.data.profile.claimedBy === null && rs.data.code !== oldProfileCode
    && !row("SELECT 1 AS x FROM study_class_members WHERE class_id = ? AND uid = ?", legacyClassId, U.student1)
    && !row("SELECT 1 AS x FROM study_join_codes WHERE code = ?", oldProfileCode), rs.data);
  legacyProfileCode = rs.data.code;

  st("join with old code 404", await call("POST", "/study/join", { token: TOK.student1, body: { code: oldProfileCode } }), 404);
  st("join again with new code 200", await call("POST", "/study/join", { token: TOK.student1, body: { code: legacyProfileCode } }), 200);

  await call("PATCH", "/study/classes/" + legacyClassId, { token: TOK.teacher1, body: { open: false } });
  const closed = await call("POST", "/study/join", { token: TOK.student2, body: { code: legacyProfileCode2 } });
  st("join closed class 403", closed, 403);
  code(closed, "closed");
  await call("PATCH", "/study/classes/" + legacyClassId, { token: TOK.teacher1, body: { open: true } });

  // student2 も花子で参加
  st("student2 joins class 200", await call("POST", "/study/join", { token: TOK.student2, body: { code: legacyProfileCode2 } }), 200);
}

// ---------- 7. 在籍・担任（組織モデル） ----------
{
  st("POST enrollments non-manager 403", await call("POST", "/study/classes/" + orgClassId + "/enrollments", { token: TOK.student1, body: { personId: studentPersonId } }), 403);
  const en = await call("POST", "/study/classes/" + orgClassId + "/enrollments", { token: TOK.teacher1, body: { personId: studentPersonId } });
  st("POST enrollment 201", en, 201);
  ok("enrollment view", en.data.enrollments.length === 1 && en.data.enrollments[0].id === studentPersonId && en.data.enrollments[0].personId === studentPersonId && en.data.enrollments[0].addedBy === U.teacher1, en.data);
  ok("enrollment + people_classes rows", !!row("SELECT 1 AS x FROM study_class_enrollments WHERE class_id = ? AND pid = ?", orgClassId, studentPersonId)
    && row("SELECT role FROM study_people_classes WHERE school_id = ? AND person_id = ? AND class_id = ?", SID, studentPersonId, orgClassId).role === "student");
  st("POST enrollment duplicate single 409", await call("POST", "/study/classes/" + orgClassId + "/enrollments", { token: TOK.teacher1, body: { personId: studentPersonId } }), 409);
  st("POST enrollment invalid person (teacher as student) 400", await call("POST", "/study/classes/" + orgClassId + "/enrollments", { token: TOK.teacher1, body: { personId: teacherPersonId } }), 400);
  st("POST enrollments bulk 201", await call("POST", "/study/classes/" + orgClass2Id + "/enrollments", { token: TOK.admin1, body: { personIds: [studentPersonId, student2PersonId] } }), 201);
  ok("bulk enrollments rows", cnt("SELECT COUNT(*) AS n FROM study_class_enrollments WHERE class_id = ?", orgClass2Id) === 2);
  st("POST enrollments bad slot 400", await call("POST", "/study/classes/" + orgClassId + "/enrollments", { token: TOK.teacher1, body: { personId: student2PersonId, slots: { [student2PersonId]: "no-such-profile" } } }), 400);

  const el = await call("GET", "/study/classes/" + orgClassId + "/enrollments", { token: TOK.teacher1 });
  ok("enrollments list", el.status === 200 && el.data.enrollments.length === 1, el.data);
  st("GET enrollments student 403", await call("GET", "/study/classes/" + orgClassId + "/enrollments", { token: TOK.student1 }), 403);

  // teacher2 を org の先生として名簿に結びつける
  const t2pc = await call("GET", "/study/schools/" + SID + "/people/" + teacher2PersonId + "/code", { token: TOK.admin1 });
  st("teacher2 joins org 200", await call("POST", "/study/join", { token: TOK.teacher2, body: { code: t2pc.data.code.code } }), 200);
  st("POST class teacher non-manager 403", await call("POST", "/study/classes/" + orgClassId + "/teachers", { token: TOK.student1, body: { personId: teacher2PersonId } }), 403);
  st("POST class teacher invalid person 400", await call("POST", "/study/classes/" + orgClassId + "/teachers", { token: TOK.teacher1, body: { personId: studentPersonId } }), 400);
  const at = await call("POST", "/study/classes/" + orgClass2Id + "/teachers", { token: TOK.admin1, body: { personId: teacherPersonId } });
  st("POST class teacher 201", at, 201);
  ok("class teacher added & teacherName synced", at.data.teachers.length === 1 && at.data.teachers[0].id === teacherPersonId
    && row("SELECT teacher_name FROM study_classes WHERE class_id = ?", orgClass2Id).teacher_name === "担任A", at.data);
  st("POST class teacher duplicate single 409", await call("POST", "/study/classes/" + orgClass2Id + "/teachers", { token: TOK.admin1, body: { personId: teacherPersonId } }), 409);
  const clt = await call("GET", "/study/classes/" + orgClassId + "/teachers", { token: TOK.teacher1 });
  ok("class teachers list", clt.status === 200 && clt.data.teachers.length === 1, clt.data);
  st("DELETE class teacher 200", await call("DELETE", "/study/classes/" + orgClass2Id + "/teachers/" + teacherPersonId, { token: TOK.admin1 }), 200);
  ok("teacherName cleared after delete", row("SELECT teacher_name FROM study_classes WHERE class_id = ?", orgClass2Id).teacher_name === "");
  ok("people_classes row removed with teacher", !row("SELECT 1 AS x FROM study_people_classes WHERE school_id = ? AND person_id = ? AND class_id = ?", SID, teacherPersonId, orgClass2Id));

  st("DELETE enrollment 200", await call("DELETE", "/study/classes/" + orgClassId + "/enrollments/" + studentPersonId, { token: TOK.teacher1 }), 200);
  ok("enrollment + people_classes gone", !row("SELECT 1 AS x FROM study_class_enrollments WHERE class_id = ? AND pid = ?", orgClassId, studentPersonId)
    && !row("SELECT 1 AS x FROM study_people_classes WHERE school_id = ? AND person_id = ? AND class_id = ?", SID, studentPersonId, orgClassId));
  st("DELETE enrollment missing 404", await call("DELETE", "/study/classes/" + orgClassId + "/enrollments/" + studentPersonId, { token: TOK.teacher1 }), 404);

  // もう一度在籍させておく（あとのクラス削除テスト用に people_classes を残す）
  st("re-enroll student1 201", await call("POST", "/study/classes/" + orgClassId + "/enrollments", { token: TOK.teacher1, body: { personId: studentPersonId } }), 201);
}

// ---------- 8. お知らせ（announcements） ----------
let annNid = null;
{
  st("POST announcement student 403", await call("POST", "/study/classes/" + legacyClassId + "/announcements", { token: TOK.student1, body: { title: "x" } }), 403);
  st("POST announcement bad title 400", await call("POST", "/study/classes/" + legacyClassId + "/announcements", { token: TOK.teacher1, body: { title: "" } }), 400);
  st("POST announcement bad body 400", await call("POST", "/study/classes/" + legacyClassId + "/announcements", { token: TOK.teacher1, body: { title: "t", body: "x".repeat(2001) } }), 400);
  st("POST announcement bad pinned 400", await call("POST", "/study/classes/" + legacyClassId + "/announcements", { token: TOK.teacher1, body: { title: "t", pinned: "yes" } }), 400);
  st("POST announcement unknown field 400", await call("POST", "/study/classes/" + legacyClassId + "/announcements", { token: TOK.teacher1, body: { title: "t", extra: 1 } }), 400);

  const n1 = await call("POST", "/study/classes/" + legacyClassId + "/announcements", { token: TOK.teacher1, body: { title: "お知らせ1", body: "本文1", pinned: true } });
  st("POST announcement 201", n1, 201);
  annNid = n1.data.announcement.id;
  ok("announcement view", n1.data.announcement.title === "お知らせ1" && n1.data.announcement.body === "本文1" && n1.data.announcement.pinned === true && n1.data.announcement.createdAt >= now, n1.data);
  const n2 = await call("POST", "/study/classes/" + legacyClassId + "/announcements", { token: TOK.teacher1, body: { title: "お知らせ2" } });
  st("POST announcement default body/pinned 201", n2, 201);
  ok("announcement defaults", n2.data.announcement.body === "" && n2.data.announcement.pinned === false, n2.data);

  const al = await call("GET", "/study/classes/" + legacyClassId + "/announcements", { token: TOK.student1 });
  ok("announcement list student member", al.status === 200 && al.data.announcements.length === 2 && al.data.announcements[0].title === "お知らせ1", al.data);
  st("GET announcements non-member 403", await call("GET", "/study/classes/" + legacyClassId + "/announcements", { token: TOK.star }), 403);
  st("GET announcement one 200", await call("GET", "/study/classes/" + legacyClassId + "/announcements/" + annNid, { token: TOK.student1 }), 200);
  st("GET announcement missing 404", await call("GET", "/study/classes/" + legacyClassId + "/announcements/no-such", { token: TOK.teacher1 }), 404);

  const p1 = await call("PATCH", "/study/classes/" + legacyClassId + "/announcements/" + annNid, { token: TOK.teacher1, body: { title: "お知らせ1改" } });
  st("PATCH announcement 200", p1, 200);
  ok("announcement patched (body/pinned kept)", p1.data.announcement.title === "お知らせ1改" && p1.data.announcement.body === "本文1" && p1.data.announcement.pinned === true, p1.data);
  st("PATCH announcement student 403", await call("PATCH", "/study/classes/" + legacyClassId + "/announcements/" + annNid, { token: TOK.student1, body: { title: "x" } }), 403);
  st("PATCH announcement missing 404", await call("PATCH", "/study/classes/" + legacyClassId + "/announcements/no-such", { token: TOK.teacher1, body: { title: "x" } }), 404);

  st("DELETE announcement school owner of legacy class 403", await call("DELETE", "/study/classes/" + legacyClassId + "/announcements/" + annNid, { token: TOK.admin1 }), 403);
  st("DELETE announcement owner 200", await call("DELETE", "/study/classes/" + legacyClassId + "/announcements/" + annNid, { token: TOK.teacher1 }), 200);
  st("DELETE announcement missing 404", await call("DELETE", "/study/classes/" + legacyClassId + "/announcements/" + annNid, { token: TOK.teacher1 }), 404);
}

// ---------- 9. 配信・提出・採点 ----------
let wordsAid = null, printAid = null, testAid = null, hiddenAid = null;
{
  const wordsBody = {
    kind: "words", title: "単語1", due: now + 86400000, published: true, resultsOpen: false, noCopy: true, answerKey: "KEY1",
    set: { title: "セット1", lang: "ko", langName: "韓国語", speech: "ko-KR", description: "説明", words: [{ w: "사과", m: "りんご" }] }
  };
  st("POST assignment student 403", await call("POST", "/study/classes/" + legacyClassId + "/assignments", { token: TOK.student1, body: wordsBody }), 403);
  for (const [label, patch, err] of [
    ["unknown field", { extra: 1 }, "invalid-field"],
    ["bad kind", { kind: "quiz" }, "invalid-kind"],
    ["empty title", { title: "" }, "invalid-title"],
    ["published not bool", { published: "yes" }, "invalid-published"],
    ["resultsOpen missing", { resultsOpen: undefined }, "invalid-results-open"],
    ["bad due", { due: "tomorrow" }, "invalid-due"],
    ["noCopy not bool", { noCopy: "x" }, "invalid-no-copy"],
    ["answerKey too long", { answerKey: "a".repeat(65) }, "invalid-answer-key"],
    ["set too many words", { set: { title: "s", lang: "ko", langName: "k", speech: "k", description: "", words: new Array(1001).fill({ w: "a" }) } }, "invalid-set"],
    ["set bad key", { set: { words: [], extra: 1 } }, "invalid-set"],
    ["test count 0", { test: { count: 0, format: "auto" } }, "invalid-test"],
    ["test count 101", { test: { count: 101, format: "auto" } }, "invalid-test"],
    ["test bad format", { test: { count: 5, format: "x" } }, "invalid-test"],
    ["print html not string", { print: { html: 5, exam: true, minutes: 10, blanks: 1 } }, "invalid-print"],
    ["print minutes 601", { print: { html: "<p></p>", exam: false, minutes: 601, blanks: 1 } }, "invalid-print"],
    ["print blanks -1", { print: { html: "<p></p>", exam: false, minutes: 10, blanks: -1 } }, "invalid-print"],
    ["print exam missing", { print: { html: "<p></p>", minutes: 10, blanks: 1 } }, "invalid-print"],
    ["print bad key", { print: { html: "<p></p>", exam: false, minutes: 10, blanks: 1, x: 1 } }, "invalid-print"]
  ]) {
    const body = { ...wordsBody, ...patch };
    for (const k of Object.keys(patch)) if (patch[k] === undefined) delete body[k];
    const r = await call("POST", "/study/classes/" + legacyClassId + "/assignments", { token: TOK.teacher1, body });
    st(`POST assignment ${label} 400`, r, 400);
    code(r, err);
  }
  st("POST assignment bad JSON 400", await call("POST", "/study/classes/" + legacyClassId + "/assignments", { token: TOK.teacher1, body: "{bad" }), 400);

  const wa = await call("POST", "/study/classes/" + legacyClassId + "/assignments", { token: TOK.teacher1, body: wordsBody });
  st("POST words assignment 201", wa, 201);
  wordsAid = wa.data.assignment.id;
  const av = wa.data.assignment;
  ok("assignment view", av.kind === "words" && av.title === "単語1" && av.due === now + 86400000 && av.published === true && av.resultsOpen === false
    && av.noCopy === true && av.answerKey === "KEY1" && av.set && av.set.title === "セット1" && av.set.words.length === 1 && av.print === null && av.test === null && av.createdAt >= now, av);

  const pa = await call("POST", "/study/classes/" + legacyClassId + "/assignments", { token: TOK.teacher1, body: { kind: "print", title: "プリント1", published: true, resultsOpen: true, print: { html: "<h1>P</h1>", exam: true, minutes: 30, blanks: 10 } } });
  st("POST print assignment 201", pa, 201);
  printAid = pa.data.assignment.id;
  ok("print assignment view", pa.data.assignment.print && pa.data.assignment.print.html === "<h1>P</h1>" && pa.data.assignment.print.exam === true && pa.data.assignment.print.minutes === 30 && pa.data.assignment.print.blanks === 10 && pa.data.assignment.due === null && pa.data.assignment.noCopy === null, pa.data);

  const ta = await call("POST", "/study/classes/" + legacyClassId + "/assignments", { token: TOK.teacher1, body: { kind: "wordtest", title: "テスト1", published: true, resultsOpen: false, test: { count: 10, format: "choice" } } });
  st("POST wordtest assignment 201", ta, 201);
  testAid = ta.data.assignment.id;
  ok("wordtest assignment view", ta.data.assignment.test && ta.data.assignment.test.count === 10 && ta.data.assignment.test.format === "choice", ta.data);

  const ha = await call("POST", "/study/classes/" + legacyClassId + "/assignments", { token: TOK.teacher1, body: { kind: "words", title: "隠し", published: false, resultsOpen: false, set: { title: "S", lang: "ko", langName: "k", speech: "k", description: "", words: [] } } });
  st("POST hidden assignment 201", ha, 201);
  hiddenAid = ha.data.assignment.id;

  // 一覧: 生徒は published だけ / 先生は全部
  const sl = await call("GET", "/study/classes/" + legacyClassId + "/assignments", { token: TOK.student1 });
  ok("student assignment list only published", sl.status === 200 && sl.data.assignments.length === 3 && sl.data.assignments.every((a) => a.published === true), sl.data);
  const tl = await call("GET", "/study/classes/" + legacyClassId + "/assignments", { token: TOK.teacher1 });
  ok("teacher assignment list all", tl.status === 200 && tl.data.assignments.length === 4, tl.data);
  st("GET assignments non-member 403", await call("GET", "/study/classes/" + legacyClassId + "/assignments", { token: TOK.star }), 403);
  st("GET assignment hidden as student 403", await call("GET", "/study/classes/" + legacyClassId + "/assignments/" + hiddenAid, { token: TOK.student1 }), 403);
  st("GET assignment published as student 200", await call("GET", "/study/classes/" + legacyClassId + "/assignments/" + wordsAid, { token: TOK.student1 }), 200);
  st("GET assignment missing 404", await call("GET", "/study/classes/" + legacyClassId + "/assignments/no-such", { token: TOK.teacher1 }), 404);

  // 更新（kind は変えられない）
  const pUp = await call("PATCH", "/study/classes/" + legacyClassId + "/assignments/" + wordsAid, { token: TOK.teacher1, body: { ...wordsBody, title: "単語1改" } });
  st("PATCH assignment 200", pUp, 200);
  ok("assignment patched", pUp.data.assignment.title === "単語1改" && pUp.data.assignment.createdAt === av.createdAt, pUp.data);
  const kImm = await call("PATCH", "/study/classes/" + legacyClassId + "/assignments/" + wordsAid, { token: TOK.teacher1, body: { ...wordsBody, kind: "print" } });
  st("PATCH assignment kind change 400", kImm, 400);
  code(kImm, "kind-immutable");
  st("PATCH assignment student 403", await call("PATCH", "/study/classes/" + legacyClassId + "/assignments/" + wordsAid, { token: TOK.student1, body: wordsBody }), 403);
  st("PATCH assignment missing 404", await call("PATCH", "/study/classes/" + legacyClassId + "/assignments/no-such", { token: TOK.teacher1, body: wordsBody }), 404);

  // 提出（student1 のスロット = legacyProfileId）
  const sid = legacyProfileId;
  const sBody = { name: "太郎改", score: { ok: 3, total: 4 }, data: '{"a":1}' };
  st("POST submission other slot 403", await call("POST", "/study/classes/" + legacyClassId + "/assignments/" + wordsAid + "/submissions/" + legacyProfileId2, { token: TOK.student1, body: sBody }), 403);
  st("POST submission unpublished 403", await call("POST", "/study/classes/" + legacyClassId + "/assignments/" + hiddenAid + "/submissions/" + sid, { token: TOK.student1, body: sBody }), 403);
  for (const [label, body, err] of [
    ["name too long", { ...sBody, name: "a".repeat(41) }, "invalid-name"],
    ["data too big", { ...sBody, data: "a".repeat(200001) }, "invalid-data"],
    ["score missing total", { ...sBody, score: { ok: 1 } }, "invalid-score"],
    ["score extra key", { ...sBody, score: { ok: 1, total: 2, x: 1 } }, "invalid-score"],
    ["unknown field", { ...sBody, x: 1 }, "invalid-field"]
  ]) {
    const r = await call("POST", "/study/classes/" + legacyClassId + "/assignments/" + wordsAid + "/submissions/" + sid, { token: TOK.student1, body });
    st(`POST submission ${label} 400`, r, 400);
    code(r, err);
  }
  const sub = await call("POST", "/study/classes/" + legacyClassId + "/assignments/" + wordsAid + "/submissions/" + sid, { token: TOK.student1, body: sBody });
  st("POST submission 201", sub, 201);
  ok("submission view", sub.data.submission.score.ok === 3 && sub.data.submission.score.total === 4 && sub.data.submission.score.pct === 75 && sub.data.submission.data === '{"a":1}' && sub.data.submission.submittedAt >= now, sub.data);
  st("POST submission duplicate 409", await call("POST", "/study/classes/" + legacyClassId + "/assignments/" + wordsAid + "/submissions/" + sid, { token: TOK.student1, body: sBody }), 409);

  const up = await call("PATCH", "/study/classes/" + legacyClassId + "/assignments/" + wordsAid + "/submissions/" + sid, { token: TOK.student1, body: { name: "太郎改", score: { ok: 2, total: 4 }, data: '{"a":2}' } });
  st("PATCH submission (words) 200", up, 200);
  ok("submission updated & pct 50 & submittedAt kept", up.data.submission.score.pct === 50 && up.data.submission.data === '{"a":2}' && up.data.submission.submittedAt === sub.data.submission.submittedAt && up.data.submission.updatedAt >= sub.data.submission.updatedAt, up.data);

  // 小テストは 1 回だけ（更新不可）
  st("POST wordtest submission 201", await call("POST", "/study/classes/" + legacyClassId + "/assignments/" + testAid + "/submissions/" + sid, { token: TOK.student1, body: { name: "太郎改", score: { ok: 8, total: 10 }, data: "{}" } }), 201);
  const np = await call("PATCH", "/study/classes/" + legacyClassId + "/assignments/" + testAid + "/submissions/" + sid, { token: TOK.student1, body: { name: "太郎改", score: { ok: 1, total: 10 }, data: "{}" } });
  st("PATCH wordtest submission 403", np, 403);
  code(np, "not-words");

  st("GET own submission 200", await call("GET", "/study/classes/" + legacyClassId + "/assignments/" + wordsAid + "/submissions/" + sid, { token: TOK.student1 }), 200);
  st("GET other student submission 403", await call("GET", "/study/classes/" + legacyClassId + "/assignments/" + wordsAid + "/submissions/" + legacyProfileId2, { token: TOK.student1 }), 403);
  st("GET submission missing (own) 200 null", await call("GET", "/study/classes/" + legacyClassId + "/assignments/" + printAid + "/submissions/" + sid, { token: TOK.student1 }), 200);
  st("GET submissions list student 403", await call("GET", "/study/classes/" + legacyClassId + "/assignments/" + wordsAid + "/submissions", { token: TOK.student1 }), 403);
  const sl2 = await call("GET", "/study/classes/" + legacyClassId + "/assignments/" + wordsAid + "/submissions", { token: TOK.teacher1 });
  ok("submissions list teacher", sl2.status === 200 && sl2.data.submissions.length === 1, sl2.data);

  // 採点
  st("PUT grade student 403", await call("PUT", "/study/classes/" + legacyClassId + "/assignments/" + testAid + "/grades/" + sid, { token: TOK.student1, body: { ok: 8, total: 10, marks: "{}" } }), 403);
  st("PUT grade bad marks 400", await call("PUT", "/study/classes/" + legacyClassId + "/assignments/" + testAid + "/grades/" + sid, { token: TOK.teacher1, body: { ok: 8, total: 10, marks: "x".repeat(20001) } }), 400);
  const g1 = await call("PUT", "/study/classes/" + legacyClassId + "/assignments/" + testAid + "/grades/" + sid, { token: TOK.teacher1, body: { ok: 8, total: 10, marks: '{"1":"o"}', note: "good" } });
  st("PUT grade 201", g1, 201);
  ok("grade view", g1.data.grade.ok === 8 && g1.data.grade.total === 10 && g1.data.grade.pct === 80 && g1.data.grade.marks === '{"1":"o"}' && g1.data.grade.note === "good" && g1.data.grade.gradedAt >= now, g1.data);
  st("PUT grade again 200", await call("PUT", "/study/classes/" + legacyClassId + "/assignments/" + testAid + "/grades/" + sid, { token: TOK.teacher1, body: { ok: 9, total: 10, marks: '{"1":"o"}', note: "" } }), 200);
  st("GET grade student before resultsOpen 403", await call("GET", "/study/classes/" + legacyClassId + "/assignments/" + testAid + "/grades/" + sid, { token: TOK.student1 }), 403);
  const openRes = await call("PATCH", "/study/classes/" + legacyClassId + "/assignments/" + testAid, { token: TOK.teacher1, body: { kind: "wordtest", title: "テスト1", published: true, resultsOpen: true, test: { count: 10, format: "choice" } } });
  st("PATCH assignment resultsOpen 200", openRes, 200);
  const gs = await call("GET", "/study/classes/" + legacyClassId + "/assignments/" + testAid + "/grades/" + sid, { token: TOK.student1 });
  ok("GET grade student after resultsOpen 200", gs.status === 200 && gs.data.grade && gs.data.grade.pct === 90, gs.data);
  st("GET grade other student 403", await call("GET", "/study/classes/" + legacyClassId + "/assignments/" + testAid + "/grades/" + legacyProfileId2, { token: TOK.student1 }), 403);
  const gl = await call("GET", "/study/classes/" + legacyClassId + "/assignments/" + testAid + "/grades", { token: TOK.teacher1 });
  ok("grades list teacher", gl.status === 200 && gl.data.grades.length === 1, gl.data);
  st("GET grades list student 403", await call("GET", "/study/classes/" + legacyClassId + "/assignments/" + testAid + "/grades", { token: TOK.student1 }), 403);

  st("DELETE submission manager 200", await call("DELETE", "/study/classes/" + legacyClassId + "/assignments/" + wordsAid + "/submissions/" + sid, { token: TOK.teacher1 }), 200);
  st("DELETE submission again 404", await call("DELETE", "/study/classes/" + legacyClassId + "/assignments/" + wordsAid + "/submissions/" + sid, { token: TOK.teacher1 }), 404);
  st("DELETE grade manager 200", await call("DELETE", "/study/classes/" + legacyClassId + "/assignments/" + testAid + "/grades/" + sid, { token: TOK.teacher1 }), 200);
  st("DELETE grade again 404", await call("DELETE", "/study/classes/" + legacyClassId + "/assignments/" + testAid + "/grades/" + sid, { token: TOK.teacher1 }), 404);

  // 配信の削除（提出・採点も一緒に消える）
  st("DELETE assignment student 403", await call("DELETE", "/study/classes/" + legacyClassId + "/assignments/" + testAid, { token: TOK.student1 }), 403);
  st("DELETE assignment 200", await call("DELETE", "/study/classes/" + legacyClassId + "/assignments/" + testAid, { token: TOK.teacher1 }), 200);
  ok("assignment & submission cascade", !row("SELECT 1 AS x FROM study_assignments WHERE class_id = ? AND aid = ?", legacyClassId, testAid)
    && !row("SELECT 1 AS x FROM study_submissions WHERE class_id = ? AND aid = ?", legacyClassId, testAid));
  st("DELETE assignment missing 404", await call("DELETE", "/study/classes/" + legacyClassId + "/assignments/" + testAid, { token: TOK.teacher1 }), 404);
}

// ---------- 10. orgModel の切り替え・クラス削除・学校の削除 ----------
{
  const cv = await call("POST", "/study/classes", { token: TOK.teacher1, body: { name: "変換用", teacherName: "先生A", schoolId: SID } });
  st("POST conversion source legacy class 201", cv, 201);
  const convertId = cv.data.class.id;
  st("PATCH orgModel by teacher (not school owner) 403", await call("PATCH", "/study/classes/" + convertId, { token: TOK.teacher1, body: { orgModel: true, open: false } }), 403);
  const conv = await call("PATCH", "/study/classes/" + convertId, { token: TOK.admin1, body: { orgModel: true, open: false, schoolName: "テスト校" } });
  st("PATCH orgModel by school owner 200", conv, 200);
  ok("converted to orgModel", conv.data.class.orgModel === true && conv.data.class.open === false && conv.data.class.schoolName === "テスト校", conv.data);
  st("PATCH orgModel mixed keys 400", await call("PATCH", "/study/classes/" + convertId, { token: TOK.admin1, body: { orgModel: false, name: "x" } }), 400);
  st("PATCH orgModel bad value 400", await call("PATCH", "/study/classes/" + convertId, { token: TOK.admin1, body: { orgModel: "yes" } }), 400);
  // 戻してから（従来クラスに戻す）、持ち主が削除
  st("PATCH orgModel back to legacy 200", await call("PATCH", "/study/classes/" + convertId, { token: TOK.admin1, body: { orgModel: false, open: true } }), 200);
  const delCv = await call("DELETE", "/study/classes/" + convertId, { token: TOK.teacher1 });
  st("DELETE legacy class owner 200", delCv, 200);
  ok("class row gone", !row("SELECT 1 AS x FROM study_classes WHERE class_id = ?", convertId));

  // クラスが残っている学校は消せない
  const ds1 = await call("DELETE", "/study/schools/" + SID, { token: TOK.admin1 });
  st("DELETE school with classes 409", ds1, 409);
  code(ds1, "classes-exist");

  // クラスを消す（従来は持ち主の先生、org は classManager）
  st("DELETE org class by teacher2 (not manager) 403", await call("DELETE", "/study/classes/" + orgClass2Id, { token: TOK.teacher2 }), 403);
  const dl = await call("DELETE", "/study/classes/" + legacyClassId, { token: TOK.teacher1 });
  st("DELETE legacy class 200", dl, 200);
  ok("legacy class cascade", !row("SELECT 1 AS x FROM study_classes WHERE class_id = ?", legacyClassId)
    && cnt("SELECT COUNT(*) AS n FROM study_class_members WHERE class_id = ?", legacyClassId) === 0
    && cnt("SELECT COUNT(*) AS n FROM study_class_profiles WHERE class_id = ?", legacyClassId) === 0
    && cnt("SELECT COUNT(*) AS n FROM study_join_codes WHERE class_id = ?", legacyClassId) === 0
    && cnt("SELECT COUNT(*) AS n FROM study_assignments WHERE class_id = ?", legacyClassId) === 0
    && cnt("SELECT COUNT(*) AS n FROM study_submissions WHERE class_id = ?", legacyClassId) === 0
    && cnt("SELECT COUNT(*) AS n FROM study_announcements WHERE class_id = ?", legacyClassId) === 0);
  st("DELETE org class by manager teacher 200", await call("DELETE", "/study/classes/" + orgClassId, { token: TOK.teacher1 }), 200);
  ok("org class cascade", !row("SELECT 1 AS x FROM study_classes WHERE class_id = ?", orgClassId)
    && cnt("SELECT COUNT(*) AS n FROM study_class_teachers WHERE class_id = ?", orgClassId) === 0
    && cnt("SELECT COUNT(*) AS n FROM study_class_enrollments WHERE class_id = ?", orgClassId) === 0
    && cnt("SELECT COUNT(*) AS n FROM study_people_classes WHERE class_id = ?", orgClassId) === 0);
  st("DELETE org class by school owner 200", await call("DELETE", "/study/classes/" + orgClass2Id, { token: TOK.admin1 }), 200);

  // 学校の削除（名簿・コード・先生名簿も一緒に消える）
  st("DELETE school non-owner 403", await call("DELETE", "/study/schools/" + SID, { token: TOK.admin2 }), 403);
  const ds = await call("DELETE", "/study/schools/" + SID, { token: TOK.admin1 });
  st("DELETE school owner 200", ds, 200);
  ok("school cascade", !row("SELECT 1 AS x FROM study_schools WHERE school_id = ?", SID)
    && cnt("SELECT COUNT(*) AS n FROM study_people WHERE school_id = ?", SID) === 0
    && cnt("SELECT COUNT(*) AS n FROM study_people_codes WHERE school_id = ?", SID) === 0
    && cnt("SELECT COUNT(*) AS n FROM study_school_staff WHERE school_id = ?", SID) === 0
    && cnt("SELECT COUNT(*) AS n FROM study_staff_codes WHERE school_id = ?", SID) === 0
    && cnt("SELECT COUNT(*) AS n FROM study_join_codes WHERE school_id = ?", SID) === 0);
  st("DELETE school missing 404", await call("DELETE", "/study/schools/" + SID, { token: TOK.admin1 }), 404);
}

// ---------- 11. CORS・セキュリティヘッダー・レート制限 ----------
{
  const pre = await call("OPTIONS", "/study/classes", { origin: "https://sk-hub.jp", headers: { "Access-Control-Request-Method": "PATCH" } });
  st("preflight /study/classes 204", pre, 204);
  ok("preflight ACAO", pre.headers.get("access-control-allow-origin") === "https://sk-hub.jp");
  const methods = pre.headers.get("access-control-allow-methods") || "";
  ok("preflight allows PATCH/POST/DELETE", /PATCH/.test(methods) && /POST/.test(methods) && /DELETE/.test(methods), methods);
  const withOrigin = await call("GET", "/study/classes", { token: TOK.teacher1, origin: "https://sk-hub.jp" });
  ok("GET study classes ACAO", withOrigin.headers.get("access-control-allow-origin") === "https://sk-hub.jp", withOrigin.status);
  st("disallowed origin 403", await call("GET", "/study/classes", { token: TOK.teacher1, origin: "https://evil.example" }), 403);
  const wr = await call("PUT", "/me/study/records/admin", { token: TOK.student2, origin: "https://sk-hub.jp", body: { progress: "{}", days: "{}", tests: "[]" } });
  ok("PUT record ACAO", wr.status === 201 && wr.headers.get("access-control-allow-origin") === "https://sk-hub.jp", wr.status);
  const r401 = await call("GET", "/study/join-codes/ABC123");
  st("GET join-code no token 401", r401, 401);
  ok("401 study security headers", r401.headers.get("x-content-type-options") === "nosniff");

  // レート制限（RATE_LIMIT が失敗を返す環境）
  const failLim = makeLimiter(false);
  const failEnv = makeEnv({ RATE_LIMIT: failLim });
  const rl1 = await call("PUT", "/me/study/records/rl-ctx", { token: TOK.student2, body: { progress: "{}", days: "{}", tests: "[]" }, e: failEnv });
  st("write rate-limited 429", rl1, 429);
  code(rl1, "rate-limited");
  ok("write rate-limit key is study-write:<uid>", failLim.calls[0] === `study-write:${U.student2}`, failLim.calls);
  ok("rate-limited write did not create row", !row("SELECT 1 AS x FROM study_records WHERE uid = ? AND ctx = 'rl-ctx'", U.student2));

  const failJoin = makeLimiter(false);
  const rl2 = await call("POST", "/study/join", { token: TOK.student2, body: { code: "ABC123" }, e: makeEnv({ RATE_LIMIT: failJoin }) });
  st("join rate-limited 429", rl2, 429);
  ok("join rate-limit key is study-join:<uid>", failJoin.calls[0] === `study-join:${U.student2}`, failJoin.calls);

  const failRedeem = makeLimiter(false);
  const rl3 = await call("POST", "/study/staff-codes/ABC123/redeem", { token: TOK.teacher1, e: makeEnv({ RATE_LIMIT: failRedeem }) });
  st("redeem rate-limited 429", rl3, 429);
  ok("redeem rate-limit key is study-redeem:<uid>", failRedeem.calls[0] === `study-redeem:${U.teacher1}`, failRedeem.calls);

  const failCode = makeLimiter(false);
  const rl4 = await call("GET", "/study/join-codes/ABC123", { token: TOK.student1, e: makeEnv({ RATE_LIMIT: failCode }) });
  st("join-code lookup rate-limited 429", rl4, 429);
  ok("code lookup rate-limit key is study-code:<uid>", failCode.calls[0] === `study-code:${U.student1}`, failCode.calls);

  ok("successful writes recorded study-write keys", limiter.calls.some((k) => k === `study-write:${U.student1}`), limiter.calls.slice(0, 5));
}

// ---------- 12. dual verify（Firebase の ID トークンでも Study API を使える） ----------
{
  const fb = await call("GET", "/me/study/classes", { token: FB_TEACHER1 });
  st("firebase token GET my classes 200", fb, 200);
  const fb2 = await call("GET", "/study/teachers/" + U.teacher1, { token: FB_TEACHER1 });
  ok("firebase token GET teacher self 200", fb2.status === 200 && fb2.data.teacher && fb2.data.teacher.uid === U.teacher1, fb2.data);
}

// ---------- 13. レビュー High #6: 名簿・プロファイルの一括作成は 1 batch（原子性・D1 の 100 パラメータ上限） ----------
{
  // D1 の 1 文（1 クエリ）あたりのバインドパラメータは 100 まで（Cloudflare D1 limits）。
  //   テストの SQLite シムはそれより多くても通してしまうので、env.DB を包んで
  //   「1 文の最大バインド数」「batch の回数・文数」を記録し、上限に収まっていることと 1 回の batch で書いていることを見る。
  function instrumentDb(inner) {
    const stats = { batches: 0, batchSizes: [], maxBind: 0 };
    const wrapped = {
      raw: inner.raw,
      prepare(sql) {
        const st = inner.prepare(sql);
        const origBind = st.bind.bind(st);
        st.bind = (...params) => { stats.maxBind = Math.max(stats.maxBind, params.length); return origBind(...params); };
        return st;
      },
      async batch(stmts) { stats.batches++; stats.batchSizes.push(stmts.length); return inner.batch(stmts); }
    };
    return { wrapped, stats };
  }
  // 最後の文が UNIQUE 制約で失敗する D1（batch の 1 トランザクションがロールバックされることの確認用）
  function failOnLastStatement(inner) {
    return {
      raw: inner.raw,
      prepare: (sql) => inner.prepare(sql),
      batch(stmts) {
        const boom = { run: async () => { throw new Error("UNIQUE constraint failed: study_join_codes.code"); } };
        return inner.batch([...stmts.slice(0, stmts.length - 1), boom]);
      }
    };
  }

  // (1) 名簿 people: 上限の 100 人を一括作成 → 1 batch・全員分・1 文 100 パラメータ以内
  const scBig = await call("POST", "/study/schools", { token: TOK.admin1, body: { name: "一括テスト校" } });
  st("bulk people school 201", scBig, 201);
  const bigSid = scBig.data.school.id;
  const names100 = Array.from({ length: 100 }, (_, i) => `名簿${String(i + 1).padStart(3, "0")}`);
  const { wrapped: wdb1, stats: s1 } = instrumentDb(db);
  const bulk1 = await call("POST", "/study/schools/" + bigSid + "/people", { token: TOK.admin1, body: { role: "student", names: names100 }, e: makeEnv({ DB: wdb1 }) });
  st("POST people 100 names 201", bulk1, 201);
  ok("people 100 created with unique codes", bulk1.data.people.length === 100 && new Set(bulk1.data.people.map((p) => p.code)).size === 100, bulk1.data.people.length);
  ok("people bulk is one batch", s1.batches === 1, s1);
  ok("people bulk max bind <= 100", s1.maxBind > 0 && s1.maxBind <= 100, s1.maxBind);
  ok("people bulk statements are fewer than per-person inserts", s1.batchSizes[0] < 40, s1.batchSizes);
  ok("people rows 100", cnt("SELECT COUNT(*) AS n FROM study_people WHERE school_id = ?", bigSid) === 100);
  ok("people codes rows 100", cnt("SELECT COUNT(*) AS n FROM study_people_codes WHERE school_id = ?", bigSid) === 100);
  ok("people join codes 100", cnt("SELECT COUNT(*) AS n FROM study_join_codes WHERE school_id = ?", bigSid) === 100);
  const pr0 = row("SELECT name, role, status, note, claimed_by, claimed_at FROM study_people WHERE school_id = ? AND person_id = ?", bigSid, bulk1.data.people[99].id);
  ok("bulk person row fields", pr0.name === "名簿100" && pr0.role === "student" && pr0.status === "active" && pr0.note === "" && pr0.claimed_by === null && pr0.claimed_at === null, pr0);
  const jc0 = row("SELECT owner_uid, class_id, class_name, school_id, person_id, person_name, role, school_name FROM study_join_codes WHERE code = ?", bulk1.data.people[0].code);
  ok("bulk person join code fields", jc0.owner_uid === U.admin1 && jc0.class_id === null && jc0.school_id === bigSid && jc0.person_id === bulk1.data.people[0].id && jc0.person_name === "名簿001" && jc0.role === "student" && jc0.school_name === "一括テスト校", jc0);
  const pc0 = row("SELECT code FROM study_people_codes WHERE school_id = ? AND person_id = ?", bigSid, bulk1.data.people[0].id);
  ok("bulk person code row matches response", pc0.code === bulk1.data.people[0].code, pc0);

  // (2) 途中で失敗（最後の文が UNIQUE 違反）したら 1 人も残らない
  const scFail = await call("POST", "/study/schools", { token: TOK.admin1, body: { name: "失敗テスト校" } });
  const failSid = scFail.data.school.id;
  const namesFail = Array.from({ length: 40 }, (_, i) => `失敗${i + 1}`);
  const bulkFail = await call("POST", "/study/schools/" + failSid + "/people", { token: TOK.admin1, body: { role: "student", names: namesFail }, e: makeEnv({ DB: failOnLastStatement(db) }) });
  st("POST people mid-failure 409", bulkFail, 409);
  code(bulkFail, "conflict");
  ok("people mid-failure leaves 0 people", cnt("SELECT COUNT(*) AS n FROM study_people WHERE school_id = ?", failSid) === 0);
  ok("people mid-failure leaves 0 person codes", cnt("SELECT COUNT(*) AS n FROM study_people_codes WHERE school_id = ?", failSid) === 0);
  ok("people mid-failure leaves 0 join codes", cnt("SELECT COUNT(*) AS n FROM study_join_codes WHERE school_id = ?", failSid) === 0);
  // 残骸がないので、同じ内容でもう一度作れる
  const retry = await call("POST", "/study/schools/" + failSid + "/people", { token: TOK.admin1, body: { role: "student", names: namesFail } });
  st("POST people retry 201", retry, 201);
  ok("people retry created all 40", retry.data.people.length === 40 && cnt("SELECT COUNT(*) AS n FROM study_people WHERE school_id = ?", failSid) === 40);

  // (3) クラスの生徒プロファイル profiles: 上限の 150 人を一括作成 → 1 batch・全員分・1 文 100 パラメータ以内
  const scProf = await call("POST", "/study/schools", { token: TOK.admin1, body: { name: "一括プロファイル校" } });
  const profSid = scProf.data.school.id;
  db.raw.prepare("INSERT INTO study_school_staff (school_id, uid, name, code, joined_at) VALUES (?, ?, ?, ?, ?)").run(profSid, U.teacher1, "先生A", "", now);
  const lcBulk = await call("POST", "/study/classes", { token: TOK.teacher1, body: { name: "一括プロファイル組", teacherName: "先生A", schoolId: profSid } });
  st("bulk profiles class 201", lcBulk, 201);
  const cidBulk = lcBulk.data.class.id;
  const pnames150 = Array.from({ length: 150 }, (_, i) => `生徒${String(i + 1).padStart(3, "0")}`);
  const { wrapped: wdb2, stats: s2 } = instrumentDb(db);
  const bulk2 = await call("POST", "/study/classes/" + cidBulk + "/profiles", { token: TOK.teacher1, body: { names: pnames150 }, e: makeEnv({ DB: wdb2 }) });
  st("POST profiles 150 names 201", bulk2, 201);
  ok("profiles 150 created with unique codes", bulk2.data.profiles.length === 150 && new Set(bulk2.data.profiles.map((p) => p.code)).size === 150, bulk2.data.profiles.length);
  ok("profiles bulk is one batch", s2.batches === 1, s2);
  ok("profiles bulk max bind <= 100", s2.maxBind > 0 && s2.maxBind <= 100, s2.maxBind);
  ok("profiles bulk statements are fewer than per-person inserts", s2.batchSizes[0] < 40, s2.batchSizes);
  ok("profiles rows 150", cnt("SELECT COUNT(*) AS n FROM study_class_profiles WHERE class_id = ?", cidBulk) === 150);
  ok("profiles join codes 150 (+1 class join code)", cnt("SELECT COUNT(*) AS n FROM study_join_codes WHERE class_id = ? AND profile_id IS NOT NULL", cidBulk) === 150 && cnt("SELECT COUNT(*) AS n FROM study_join_codes WHERE class_id = ?", cidBulk) === 151);
  const pf0 = row("SELECT name, code, claimed_by FROM study_class_profiles WHERE class_id = ? AND profile_id = ?", cidBulk, bulk2.data.profiles[0].id);
  ok("bulk profile row fields", pf0.name === "生徒001" && pf0.code === bulk2.data.profiles[0].code && pf0.claimed_by === null, pf0);
  const pjc0 = row("SELECT owner_uid, class_name, teacher_name, profile_id, profile_name, school_id FROM study_join_codes WHERE code = ?", bulk2.data.profiles[0].code);
  ok("bulk profile join code fields", pjc0.owner_uid === U.teacher1 && pjc0.class_name === "一括プロファイル組" && pjc0.teacher_name === "先生A" && pjc0.profile_id === bulk2.data.profiles[0].id && pjc0.profile_name === "生徒001" && pjc0.school_id === null, pjc0);

  // (4) プロファイルでも途中失敗なら 0 件（ロールバック）
  const lcFail = await call("POST", "/study/classes", { token: TOK.teacher1, body: { name: "失敗プロファイル組", teacherName: "先生A", schoolId: profSid } });
  const cidFail = lcFail.data.class.id;
  const pnamesFail = Array.from({ length: 30 }, (_, i) => `失敗生${i + 1}`);
  const pfFail = await call("POST", "/study/classes/" + cidFail + "/profiles", { token: TOK.teacher1, body: { names: pnamesFail }, e: makeEnv({ DB: failOnLastStatement(db) }) });
  st("POST profiles mid-failure 409", pfFail, 409);
  code(pfFail, "conflict");
  ok("profiles mid-failure leaves 0 profiles", cnt("SELECT COUNT(*) AS n FROM study_class_profiles WHERE class_id = ?", cidFail) === 0);
  ok("profiles mid-failure leaves 0 join codes", cnt("SELECT COUNT(*) AS n FROM study_join_codes WHERE class_id = ? AND profile_id IS NOT NULL", cidFail) === 0);

  // (5) 共通ヘルパー multiRowInsertStatements: 1 文 100 パラメータ以内に分ける（3 列なら 33 行ずつ）
  const { multiRowInsertStatements, D1_MAX_BIND_PARAMS } = await import("./src/study-core.js");
  const seenSql = [];
  const seenParams = [];
  const fakeDb = { prepare(sql) { return { bind: (...p) => { seenSql.push(sql); seenParams.push(p.length); return { sql, p }; } }; } };
  const stmts70 = multiRowInsertStatements(fakeDb, "t", ["a", "b", "c"], Array.from({ length: 70 }, (_, i) => [i, i, i]));
  ok("multiRow splits into floor(100/cols) rows per statement", D1_MAX_BIND_PARAMS === 100 && stmts70.length === 3 && seenParams.join(",") === "99,99,12", seenParams);
  ok("multiRow sql shape", /^INSERT INTO t \(a, b, c\) VALUES \(\?, \?, \?\),/.test(seenSql[0]) && (seenSql[0].match(/\(\?, \?, \?\)/g) || []).length === 33, seenSql[0].slice(0, 120));
  ok("multiRow no rows → no statements", multiRowInsertStatements(fakeDb, "t", ["a"], []).length === 0);
}

globalThis.fetch = originalFetch;
console.log(`\nALL PASSED (${passed} checks)`);
