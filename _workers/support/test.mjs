// node _workers/support/test.mjs
//   ローカルの D1 シム（node:sqlite のインメモリ）とテスト用の使い捨て RSA 鍵だけで、サポートチャット API の振る舞いを確かめる。
//   外部通信・本番環境・実在の秘密値は一切使わない。Node 22（node:sqlite）で動かす。
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import crypto from "node:crypto";
import worker from "./src/worker.js";
import { signJwt as signAuthJwt, publicJwksList as authPublicJwksList } from "../auth/src/jwt.js";

// ---------- テスト用の使い捨て RSA 鍵（このプロセスのなかだけ。実在の鍵ではない） ----------
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const { privateKey: otherPrivateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
Object.assign(jwk, { kid: "test-kid-1", alg: "RS256", use: "sig" });
const JWKS_URL = "https://jwks.test/securetoken/keys";

// dual verify（Step 2）: 新 Auth（auth.sk-hub.jp）の ES256 トークンを模す署名鍵
const authEcJwk = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
const authSigningJwk = { ...authEcJwk, kid: "auth-kid-1", alg: "ES256", use: "sig" };
const AUTH_JWKS_URL = "https://jwks.test/auth";
const authJwkEnv = { AUTH_SIGNING_JWK: JSON.stringify(authSigningJwk) };
const nowAuthSec = Math.floor(Date.now() / 1000);
const authPayload = (over = {}) => ({
  iss: "https://auth.sk-hub.jp", aud: "sk-hub", sub: "es256-uid-1", iat: nowAuthSec, exp: nowAuthSec + 900, auth_time: nowAuthSec,
  token_use: "access", sid: "sid-1", email: "es256@example.com", email_verified: true, login_provider: "google",
  sso: true, google: true, ...over
});
const authTok = (over = {}) => signAuthJwt(authJwkEnv, authPayload(over));

const PROJECT = "y-filter-systems";
const EXPECTED_ISS = `https://securetoken.google.com/${PROJECT}`;
const ADMIN_EMAIL = "sakueinakai2023@gmail.com";
const USER_EMAIL = "someone@example.com";
const OTHER_EMAIL = "other@example.com";
const ADMIN_ORIGIN = "https://admin.sk-hub.jp";
const BASE = "https://support.sk-hub.jp";

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

function signToken(payload, { key = privateKey, kid = "test-kid-1", alg = "RS256", typ = "JWT" } = {}) {
  const h = b64url({ alg, kid, typ });
  const p = b64url(payload);
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${h}.${p}`), key).toString("base64url");
  return `${h}.${p}.${sig}`;
}

function payloadFor(email, over = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: EXPECTED_ISS,
    aud: PROJECT,
    sub: "uid-" + email.replace(/[^a-z0-9]/gi, "-"),
    user_id: "uid-" + email.replace(/[^a-z0-9]/gi, "-"),
    email,
    email_verified: true,
    iat: now - 10,
    exp: now + 3600,
    auth_time: now - 10,
    firebase: { sign_in_provider: "google.com", identities: { email: [String(email).toLowerCase()] } },
    ...over,
  };
}

const ADMIN_TOKEN = signToken(payloadFor(ADMIN_EMAIL));
const USER_TOKEN = signToken(payloadFor(USER_EMAIL));
const OTHER_TOKEN = signToken(payloadFor(OTHER_EMAIL));

// JWKS と data.sk-hub.jp 内部 API（開発者判定）のモックだけを差し替える（外部通信なし）
const DEV_UIDS = new Set([payloadFor(ADMIN_EMAIL).sub, "es256-admin"]);
let firestoreCalls = 0;
let internalKeyOk = true;
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  if (url === AUTH_JWKS_URL) {
    return new Response(JSON.stringify({ keys: await authPublicJwksList(authJwkEnv) }), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" },
    });
  }
  if (url === JWKS_URL) {
    return new Response(JSON.stringify({ keys: [jwk] }), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" },
    });
  }
  if (String(url).startsWith("https://firestore.googleapis.com/")) { firestoreCalls++; throw new Error("firestore should not be called"); }
  if (String(url).startsWith("https://data.sk-hub.jp/internal/authz/developer")) {
    const key = init.headers && typeof init.headers.get === "function" ? init.headers.get("X-Internal-Key") : (init.headers && init.headers["X-Internal-Key"]);
    if (key !== "test-internal-key") { internalKeyOk = false; return new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }); }
    const u = new URL(url);
    const uid = u.searchParams.get("uid") || "";
    const lp = u.searchParams.get("login_provider") || "";
    const adminProviders = ["google","github","microsoft","line","kakao","passkey","sso"];
    return new Response(JSON.stringify({ uid, isDeveloper: adminProviders.includes(lp) && DEV_UIDS.has(uid) }), { status: 200 });
  }
  throw new Error("unexpected fetch: " + url);
};

// ---------- 最小の D1 シム（_workers/pickle-bridge/test.mjs と同じ方式 + batch） ----------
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
  }
  exec(sql) { this.raw.exec(sql); }
  prepare(sql) {
    const raw = this.raw;
    return {
      _params: [],
      bind(...params) {
        this._params = params.map(norm);
        return this;
      },
      async first() {
        const row = raw.prepare(sql).get(...this._params);
        return row ? { ...row } : null;
      },
      async all() {
        const rows = raw.prepare(sql).all(...this._params);
        return { success: true, results: rows.map((r) => ({ ...r })) };
      },
      async run() {
        const info = raw.prepare(sql).run(...this._params);
        return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) }, results: [] };
      },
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

const schema = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
const db = new SqliteD1();
db.exec(schema);

function makeEnv(overrides = {}) {
  return {
    DB: db,
    FIREBASE_PROJECT: PROJECT,
    JWKS_URL,
    ADMIN_ORIGINS: ADMIN_ORIGIN,
    INTERNAL_KEY: "test-internal-key",
    ...overrides,
  };
}
let env = makeEnv();

async function call(method, path, { token, origin, body, headers } = {}) {
  const h = { ...(headers || {}) };
  if (token) h.Authorization = `Bearer ${token}`;
  if (origin) h.Origin = origin;
  if (body !== undefined) h["Content-Type"] = "application/json";
  const req = new Request(BASE + path, {
    method,
    headers: h,
    body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body)),
  });
  const res = await worker.fetch(req, env);
  let data = null;
  try { data = await res.json(); } catch { /* 204 など */ }
  return { status: res.status, headers: res.headers, data };
}

let passed = 0;
function ok(name, cond, extra) {
  if (!cond) {
    console.error("FAIL:", name, extra === undefined ? "" : JSON.stringify(extra));
    process.exit(1);
  }
  passed++;
}
function statusIs(name, res, status) {
  ok(name, res.status === status, { got: res.status, body: res.data });
}

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

// ---------- ヘルス・ルーティング ----------
{
  const res = await call("GET", "/api/health");
  statusIs("GET /api/health 200", res, 200);
  ok("health body", res.data.ok === true && res.data.service === "sk-support-chat" && res.data.d1 === true, res.data);
  statusIs("POST /api/health 405", await call("POST", "/api/health"), 405);
  statusIs("unknown /api path 404", await call("GET", "/api/nope"), 404);
  statusIs("GET /api/chat/threads 405", await call("GET", "/api/chat/threads"), 405);
  statusIs("bad thread id 404", await call("GET", "/api/chat/threads/not-a-uuid/messages"), 404);
  // DB が無いときは 503（not-configured）
  const old = env; env = makeEnv({ DB: null });
  const res503 = await call("POST", "/api/chat/threads", { body: { message: "hi" } });
  statusIs("no DB → 503", res503, 503);
  ok("no DB error", res503.data.error === "not-configured", res503.data);
  env = old;
}

// ---------- 公開 API の CORS（sk-hub.jp のページのウィジェットから呼ぶ） ----------
{
  const pre = await call("OPTIONS", "/api/chat/threads", { origin: "https://sk-hub.jp", headers: { "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type,x-thread-token" } });
  statusIs("public preflight from sk-hub.jp → 204", pre, 204);
  ok("public preflight ACAO sk-hub.jp", pre.headers.get("Access-Control-Allow-Origin") === "https://sk-hub.jp", pre.headers.get("Access-Control-Allow-Origin"));
  ok("public preflight allows headers", /X-Thread-Token/i.test(pre.headers.get("Access-Control-Allow-Headers") || "") && /Authorization/i.test(pre.headers.get("Access-Control-Allow-Headers") || "") && /Content-Type/i.test(pre.headers.get("Access-Control-Allow-Headers") || ""), pre.headers.get("Access-Control-Allow-Headers"));
  ok("public preflight allows GET, POST", /POST/.test(pre.headers.get("Access-Control-Allow-Methods") || "") && /GET/.test(pre.headers.get("Access-Control-Allow-Methods") || ""), pre.headers.get("Access-Control-Allow-Methods"));
  ok("public preflight Vary Origin", pre.headers.get("Vary") === "Origin", pre.headers.get("Vary"));

  const preSupport = await call("OPTIONS", "/api/chat/threads/00000000-0000-4000-8000-000000000000/messages", { origin: "https://support.sk-hub.jp" });
  statusIs("public preflight from support.sk-hub.jp → 204", preSupport, 204);
  ok("support origin ACAO", preSupport.headers.get("Access-Control-Allow-Origin") === "https://support.sk-hub.jp", preSupport.headers.get("Access-Control-Allow-Origin"));

  const preBad = await call("OPTIONS", "/api/chat/threads", { origin: "https://evil.example" });
  statusIs("public preflight wrong origin → 403", preBad, 403);
  ok("wrong origin has no public ACAO", !preBad.headers.get("Access-Control-Allow-Origin"), preBad.headers.get("Access-Control-Allow-Origin"));

  // 実際の POST / GET にも ACAO が付く
  const created = await call("POST", "/api/chat/threads", { origin: "https://sk-hub.jp", body: { message: "sk-hub.jp のページからの相談です" } });
  statusIs("create thread from sk-hub.jp → 201", created, 201);
  ok("POST response has ACAO sk-hub.jp", created.headers.get("Access-Control-Allow-Origin") === "https://sk-hub.jp", created.headers.get("Access-Control-Allow-Origin"));
  if (created.data && created.data.thread) {
    const got = await call("GET", `/api/chat/threads/${created.data.thread.id}/messages`, { origin: "https://sk-hub.jp", headers: { "X-Thread-Token": created.data.threadToken } });
    statusIs("GET messages from sk-hub.jp → 200", got, 200);
    ok("GET response has ACAO sk-hub.jp", got.headers.get("Access-Control-Allow-Origin") === "https://sk-hub.jp", got.headers.get("Access-Control-Allow-Origin"));
    // あとの管理者 API の件数（3 件）に影響しないよう消す
    statusIs("cleanup created thread → 200", await call("DELETE", `/api/admin/chats/${created.data.thread.id}`, { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN }), 200);
  }
  // 許可しない Origin には CORS ヘッダーを付けない（リクエスト自体は受け付ける）
  const otherOrigin = await call("POST", "/api/chat/threads", { origin: "https://evil.example", body: { message: "evil" } });
  ok("disallowed origin response has no ACAO", !otherOrigin.headers.get("Access-Control-Allow-Origin"), otherOrigin.headers.get("Access-Control-Allow-Origin"));
  if (otherOrigin.data && otherOrigin.data.thread) await call("DELETE", `/api/admin/chats/${otherOrigin.data.thread.id}`, { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN });
  // env.PUBLIC_ORIGINS で差しかえられる
  const old = env; env = makeEnv({ PUBLIC_ORIGINS: "https://example.test" });
  statusIs("PUBLIC_ORIGINS override → 204", await call("OPTIONS", "/api/chat/threads", { origin: "https://example.test" }), 204);
  statusIs("PUBLIC_ORIGINS override blocks sk-hub.jp → 403", await call("OPTIONS", "/api/chat/threads", { origin: "https://sk-hub.jp" }), 403);
  env = old;
}

// ---------- 入力の検証 ----------
{
  statusIs("empty message → 400", await call("POST", "/api/chat/threads", { body: { message: "   " } }), 400);
  statusIs("missing message → 400", await call("POST", "/api/chat/threads", { body: {} }), 400);
  statusIs("message > 2000 → 400", await call("POST", "/api/chat/threads", { body: { message: "a".repeat(2001) } }), 400);
  statusIs("message not string → 400", await call("POST", "/api/chat/threads", { body: { message: 12 } }), 400);
  statusIs("route not array → 400", await call("POST", "/api/chat/threads", { body: { message: "hi", route_path: "x" } }), 400);
  statusIs("route too long → 400", await call("POST", "/api/chat/threads", { body: { message: "hi", route_path: Array(13).fill("x") } }), 400);
  statusIs("route step too long → 400", await call("POST", "/api/chat/threads", { body: { message: "hi", route_path: ["x".repeat(81)] } }), 400);
  statusIs("route with non-string → 400", await call("POST", "/api/chat/threads", { body: { message: "hi", route_path: [1] } }), 400);
  statusIs("bad product → 400", await call("POST", "/api/chat/threads", { body: { message: "hi", product: "Bad Product!" } }), 400);
  statusIs("bad support_id → 400", await call("POST", "/api/chat/threads", { body: { message: "hi", support_id: "not-uuid" } }), 400);
  statusIs("bad json → 400", await call("POST", "/api/chat/threads", { body: "{not json" }), 400);
  statusIs("huge body → 413", await call("POST", "/api/chat/threads", { body: { message: "x".repeat(20000) } }), 413);
  statusIs("invalid bearer on create → 401", await call("POST", "/api/chat/threads", { token: "not-a-jwt", body: { message: "hi" } }), 401);
}

// ---------- 公開 API: 未ログインの相談（threadToken） ----------
let anon = null;
{
  const res = await call("POST", "/api/chat/threads", {
    body: {
      message: "  アプリが動きません\n\n再現する手順も書きます  ",
      route_path: ["アプリ（Toolbox・MALU・Nagi・Office）", "SK's Toolbox", "通知が届かない"],
      product: "toolbox",
      support_id: "12345678-1234-4123-8123-1234567890ab",
    },
  });
  statusIs("create anonymous thread → 201", res, 201);
  ok("returns threadToken (43 chars base64url)", typeof res.data.threadToken === "string" && /^[A-Za-z0-9_-]{43}$/.test(res.data.threadToken), res.data.threadToken);
  ok("thread fields", res.data.thread.status === "open" && res.data.thread.product === "toolbox"
    && res.data.thread.route_path.length === 3 && res.data.thread.expire_at === null, res.data.thread);
  ok("message trimmed and stored", res.data.message.role === "user" && res.data.message.body === "アプリが動きません\n\n再現する手順も書きます", res.data.message);
  statusIs("XSS-ish message accepted as text", await call("POST", "/api/chat/threads", { body: { message: "<script>alert(1)</script>" } }), 201);

  const id = res.data.thread.id;
  const token = res.data.threadToken;
  anon = { id, token };
  ok("thread id is UUID", /^[0-9a-f-]{36}$/i.test(id), id);

  // DB には平文トークンがなく、SHA-256 のハッシュだけ
  const row = await db.prepare("SELECT * FROM chat_threads WHERE id = ?").bind(id).first();
  ok("token hash stored (sha-256)", row.thread_token_hash === sha256(token) && /^[0-9a-f]{64}$/.test(row.thread_token_hash), row.thread_token_hash);
  ok("plaintext token not in DB row", !JSON.stringify(row).includes(token), "token leaked into row");
  ok("uid is NULL for anonymous", row.uid === null, row.uid);
  ok("support_id stored", row.support_id === "12345678-1234-4123-8123-1234567890ab", row.support_id);

  // 認可: トークン無し・ちがうトークン → 403
  statusIs("GET without token → 403", await call("GET", `/api/chat/threads/${id}/messages`), 403);
  statusIs("GET wrong token → 403", await call("GET", `/api/chat/threads/${id}/messages`, { headers: { "X-Thread-Token": "x".repeat(43) } }), 403);
  statusIs("GET with user token (not owner) → 403", await call("GET", `/api/chat/threads/${id}/messages`, { token: USER_TOKEN }), 403);

  // 正しいトークンで取得
  const got = await call("GET", `/api/chat/threads/${id}/messages`, { headers: { "X-Thread-Token": token } });
  statusIs("GET with thread token → 200", got, 200);
  ok("GET returns message list", got.data.messages.length === 1 && got.data.messages[0].body === "アプリが動きません\n\n再現する手順も書きます", got.data);
  ok("GET does not leak token hash or uid", !JSON.stringify(got.data).includes(row.thread_token_hash) && !("uid" in got.data.thread), got.data.thread);

  // 返信
  const post = await call("POST", `/api/chat/threads/${id}/messages`, { headers: { "X-Thread-Token": token }, body: { message: "追加で知りたいです" } });
  statusIs("POST reply → 201", post, 201);
  ok("reply role user", post.data.message.role === "user" && post.data.thread.updated_at >= post.data.message.created_at, post.data);
  statusIs("POST reply empty → 400", await call("POST", `/api/chat/threads/${id}/messages`, { headers: { "X-Thread-Token": token }, body: { message: "" } }), 400);
  const got2 = await call("GET", `/api/chat/threads/${id}/messages`, { headers: { "X-Thread-Token": token } });
  ok("two messages in order", got2.data.messages.length === 2 && got2.data.messages[0].body.includes("アプリ") && got2.data.messages[1].body === "追加で知りたいです", got2.data.messages);
  statusIs("unknown thread GET → 404", await call("GET", `/api/chat/threads/${crypto.randomUUID()}/messages`, { headers: { "X-Thread-Token": token } }), 404);
}

// ---------- 公開 API: ログイン中の相談（uid 一致） ----------
let userThread = null;
{
  const res = await call("POST", "/api/chat/threads", { token: USER_TOKEN, body: { message: "ログインできない", route_path: ["アカウント・ログイン"], product: "systems" } });
  statusIs("create logged-in thread → 201", res, 201);
  const id = res.data.thread.id;
  userThread = { id, token: res.data.threadToken };
  const row = await db.prepare("SELECT uid FROM chat_threads WHERE id = ?").bind(id).first();
  ok("uid stored from verified token", row.uid === payloadFor(USER_EMAIL).sub, row.uid);
  statusIs("GET by owner Bearer → 200", await call("GET", `/api/chat/threads/${id}/messages`, { token: USER_TOKEN }), 200);
  statusIs("GET by other Bearer → 403", await call("GET", `/api/chat/threads/${id}/messages`, { token: OTHER_TOKEN }), 403);
  statusIs("POST by owner Bearer → 201", await call("POST", `/api/chat/threads/${id}/messages`, { token: USER_TOKEN, body: { message: "再現手順です" } }), 201);
  statusIs("GET by thread token also works → 200", await call("GET", `/api/chat/threads/${id}/messages`, { headers: { "X-Thread-Token": res.data.threadToken } }), 200);
}

// ---------- 管理者 API: CORS と認証 ----------
{
  // 許可された Origin 以外は 403（CORS ヘッダーも付けない）
  const bad = await call("GET", "/api/admin/chats", { origin: "https://evil.example", token: ADMIN_TOKEN });
  statusIs("admin wrong origin → 403", bad, 403);
  ok("wrong origin has no ACAO", !bad.headers.get("Access-Control-Allow-Origin"), bad.headers.get("Access-Control-Allow-Origin"));
  statusIs("admin no origin → 403", await call("GET", "/api/admin/chats", { token: ADMIN_TOKEN }), 403);

  // preflight
  const pre = await call("OPTIONS", "/api/admin/chats", { origin: ADMIN_ORIGIN });
  statusIs("preflight → 204", pre, 204);
  ok("preflight ACAO", pre.headers.get("Access-Control-Allow-Origin") === ADMIN_ORIGIN, pre.headers.get("Access-Control-Allow-Origin"));
  ok("preflight allows PATCH/DELETE", /PATCH/.test(pre.headers.get("Access-Control-Allow-Methods") || "") && /DELETE/.test(pre.headers.get("Access-Control-Allow-Methods") || ""), pre.headers.get("Access-Control-Allow-Methods"));
  statusIs("preflight other origin → 403", await call("OPTIONS", "/api/admin/chats", { origin: "https://evil.example" }), 403);

  // 認証
  statusIs("admin no token → 401", await call("GET", "/api/admin/chats", { origin: ADMIN_ORIGIN }), 401);
  statusIs("admin garbage token → 401", await call("GET", "/api/admin/chats", { origin: ADMIN_ORIGIN, token: "garbage" }), 401);
  statusIs("admin expired token → 401", await call("GET", "/api/admin/chats", { origin: ADMIN_ORIGIN, token: signToken(payloadFor(ADMIN_EMAIL, { iat: Math.floor(Date.now() / 1000) - 7200, exp: Math.floor(Date.now() / 1000) - 60 })) }), 401);
  statusIs("admin wrong aud → 401", await call("GET", "/api/admin/chats", { origin: ADMIN_ORIGIN, token: signToken(payloadFor(ADMIN_EMAIL, { aud: "other-project" })) }), 401);
  statusIs("admin wrong key → 401", await call("GET", "/api/admin/chats", { origin: ADMIN_ORIGIN, token: signToken(payloadFor(ADMIN_EMAIL), { key: otherPrivateKey }) }), 401);
  const notDev = await call("GET", "/api/admin/chats", { origin: ADMIN_ORIGIN, token: USER_TOKEN });
  statusIs("admin non-developer → 403", notDev, 403);
  ok("non-developer error", notDev.data.error === "not-developer", notDev.data);
}

// ---------- 管理者 API: 一覧・詳細・返信・状態・削除 ----------
{
  const list = await call("GET", "/api/admin/chats?status=all", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN });
  statusIs("admin list → 200", list, 200);
  ok("list CORS ACAO", list.headers.get("Access-Control-Allow-Origin") === ADMIN_ORIGIN, list.headers.get("Access-Control-Allow-Origin"));
  ok("list has threads (3)", list.data.threads.length === 3, list.data.threads.length);
  ok("counts open=3 done=0", list.data.counts.open === 3 && list.data.counts.done === 0, list.data.counts);
  const t = list.data.threads.find((x) => x.id === anon.id);
  ok("list thread has last message preview + unread", t && t.last_message && t.last_message.role === "user" && t.last_message.body === "追加で知りたいです" && t.unread === true, t);
  ok("list thread has route_path array + support_id", t.route_path.length === 3 && t.support_id === "12345678-1234-4123-8123-1234567890ab" && t.uid === null, t);

  const listOpen = await call("GET", "/api/admin/chats?status=open", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN });
  ok("filter open → 3", listOpen.data.threads.length === 3, listOpen.data.threads.length);
  const listDone = await call("GET", "/api/admin/chats?status=done", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN });
  ok("filter done → 0", listDone.data.threads.length === 0, listDone.data.threads.length);

  // 詳細を開くと既読になる
  const detail = await call("GET", `/api/admin/chats/${anon.id}/messages`, { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN });
  statusIs("admin detail → 200", detail, 200);
  ok("detail has 2 messages", detail.data.messages.length === 2, detail.data.messages.length);
  ok("detail marks read", typeof detail.data.thread.admin_read_at === "number", detail.data.thread.admin_read_at);
  const listAfterRead = await call("GET", "/api/admin/chats", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN });
  ok("unread cleared after opening", listAfterRead.data.threads.find((x) => x.id === anon.id).unread === false, listAfterRead.data.threads.find((x) => x.id === anon.id));

  // 管理者の返信 → 利用者の GET で見える
  const reply = await call("POST", `/api/admin/chats/${anon.id}/reply`, { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { message: "設定画面の『通知』から確認してください。" } });
  statusIs("admin reply → 201", reply, 201);
  ok("reply role admin", reply.data.message.role === "admin", reply.data.message);
  const got = await call("GET", `/api/chat/threads/${anon.id}/messages`, { headers: { "X-Thread-Token": anon.token } });
  ok("user sees admin reply", got.data.messages.length === 3 && got.data.messages[2].role === "admin" && got.data.messages[2].body === "設定画面の『通知』から確認してください。", got.data.messages);
  statusIs("admin reply empty → 400", await call("POST", `/api/admin/chats/${anon.id}/reply`, { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { message: "" } }), 400);
  statusIs("admin reply unknown thread → 404", await call("POST", `/api/admin/chats/${crypto.randomUUID()}/reply`, { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { message: "x" } }), 404);

  // 状態: done（expire_at = 1 年後）→ 利用者の返信は 409
  const before = Date.now();
  const done = await call("PATCH", `/api/admin/chats/${anon.id}`, { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { status: "done" } });
  statusIs("PATCH done → 200", done, 200);
  ok("done status + expire_at ≈ +365d", done.data.thread.status === "done" && done.data.thread.expire_at >= before + 365 * 864e5 && done.data.thread.expire_at <= Date.now() + 365 * 864e5, done.data.thread);
  const closed = await call("POST", `/api/chat/threads/${anon.id}/messages`, { headers: { "X-Thread-Token": anon.token }, body: { message: "まだ困っています" } });
  statusIs("user post on done thread → 409", closed, 409);
  ok("closed error", closed.data.error === "closed", closed.data);
  const listDone2 = await call("GET", "/api/admin/chats?status=done", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN });
  ok("filter done → 1", listDone2.data.threads.length === 1 && listDone2.data.threads[0].id === anon.id, listDone2.data.threads.length);
  statusIs("PATCH bad status → 400", await call("PATCH", `/api/admin/chats/${anon.id}`, { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { status: "closed" } }), 400);

  // done のスレッドに管理者が返信したら open に戻る（利用者の画面が受け取れるように）
  const reReply = await call("POST", `/api/admin/chats/${anon.id}/reply`, { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { message: "ほかに気になる点はありますか？" } });
  statusIs("admin reply on done thread → 201", reReply, 201);
  ok("admin reply reopens done thread", reReply.data.thread.status === "open" && reReply.data.thread.expire_at === null, reReply.data.thread);
  statusIs("user post after admin reply → 201", await call("POST", `/api/chat/threads/${anon.id}/messages`, { headers: { "X-Thread-Token": anon.token }, body: { message: "解決しました！" } }), 201);

  // もう一度 done → open に戻すと expire_at が消えて返信できる
  await call("PATCH", `/api/admin/chats/${anon.id}`, { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { status: "done" } });
  const reopened = await call("PATCH", `/api/admin/chats/${anon.id}`, { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { status: "open" } });
  ok("reopen clears expire_at", reopened.data.thread.status === "open" && reopened.data.thread.expire_at === null, reopened.data.thread);
  statusIs("user post after reopen → 201", await call("POST", `/api/chat/threads/${anon.id}/messages`, { headers: { "X-Thread-Token": anon.token }, body: { message: "ありがとうございました" } }), 201);

  // 期限切れの掃除（done + expire_at を過去にして一覧を開く）
  const expiredId = crypto.randomUUID();
  const now = Date.now();
  await db.batch([
    db.prepare("INSERT INTO chat_threads (id, status, uid, support_id, product, route_path, thread_token_hash, created_at, updated_at, expire_at) VALUES (?, 'done', NULL, NULL, '', '[]', ?, ?, ?, ?)").bind(expiredId, sha256("expired-token-0123456789"), now - 400 * 864e5, now - 400 * 864e5, now - 1000),
    db.prepare("INSERT INTO chat_messages (id, thread_id, role, body, created_at) VALUES (?, ?, 'user', '古い相談', ?)").bind(crypto.randomUUID(), expiredId, now - 400 * 864e5),
  ]);
  const purged = await call("GET", "/api/admin/chats", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN });
  ok("expired thread purged from list", !purged.data.threads.some((x) => x.id === expiredId), "expired still listed");
  const remainMsgs = await db.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE thread_id = ?").bind(expiredId).first();
  ok("expired thread messages purged", Number(remainMsgs.n) === 0, remainMsgs);
  statusIs("expired thread GET → 404", await call("GET", `/api/chat/threads/${expiredId}/messages`, { headers: { "X-Thread-Token": "expired-token-0123456789" } }), 404);

  // 削除
  const del = await call("DELETE", `/api/admin/chats/${userThread.id}`, { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN });
  statusIs("DELETE → 200", del, 200);
  ok("DELETE ok", del.data.ok === true, del.data);
  statusIs("deleted thread → 404", await call("GET", `/api/chat/threads/${userThread.id}/messages`, { token: USER_TOKEN }), 404);
  statusIs("DELETE again → 404", await call("DELETE", `/api/admin/chats/${userThread.id}`, { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN }), 404);
  const left = await db.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE thread_id = ?").bind(userThread.id).first();
  ok("deleted thread messages gone", Number(left.n) === 0, left);
  statusIs("admin detail of deleted → 404", await call("GET", `/api/admin/chats/${userThread.id}/messages`, { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN }), 404);
  statusIs("admin POST /api/admin/chats → 405", await call("POST", "/api/admin/chats", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN }), 405);
  statusIs("admin GET reply path → 405", await call("GET", `/api/admin/chats/${anon.id}/reply`, { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN }), 405);
}

// ---------- レート制限 ----------
{
  const old = env;
  env = makeEnv({ RATE_LIMIT: { limit: async () => ({ success: false }) } });
  const limited = await call("POST", "/api/chat/threads", { body: { message: "rate limit test" } });
  statusIs("rate limited create → 429", limited, 429);
  ok("rate limited error", limited.data.error === "rate-limited", limited.data);
  // 管理 API はレート制限の対象外（認証が通れば 200）
  const adminRes = await call("GET", "/api/admin/chats", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN });
  statusIs("admin list unaffected by public rate limit", adminRes, 200);
  env = old;
}

// ---------- サポート記事（Cloudflare D1 の articles）: 公開 API ----------
{
  const empty = await call("GET", "/api/articles");
  statusIs("GET /api/articles (empty) → 200", empty, 200);
  ok("empty articles + count 0 + ETag + source cloudflare", Array.isArray(empty.data.articles) && empty.data.articles.length === 0 && empty.data.count === 0 && empty.data.source === "cloudflare" && !!empty.headers.get("ETag"), empty.data);
  statusIs("POST /api/articles → 405", await call("POST", "/api/articles"), 405);
  const pre = await call("OPTIONS", "/api/articles", { origin: "https://sk-hub.jp" });
  statusIs("OPTIONS /api/articles (sk-hub.jp) → 204", pre, 204);
  ok("articles preflight ACAO", pre.headers.get("Access-Control-Allow-Origin") === "https://sk-hub.jp", pre.headers.get("Access-Control-Allow-Origin"));
  statusIs("OPTIONS /api/articles (evil.example) → 403", await call("OPTIONS", "/api/articles", { origin: "https://evil.example" }), 403);
  const old = env; env = makeEnv({ DB: null });
  statusIs("GET /api/articles no DB → 503", await call("GET", "/api/articles"), 503);
  statusIs("GET /api/admin/articles no DB → 503", await call("GET", "/api/admin/articles", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN }), 503);
  env = old;
}

// ---------- サポート記事: 管理 API の認証・CORS ----------
{
  statusIs("admin articles no origin → 403", await call("GET", "/api/admin/articles", { token: ADMIN_TOKEN }), 403);
  statusIs("admin articles no token → 401", await call("GET", "/api/admin/articles", { origin: ADMIN_ORIGIN }), 401);
  statusIs("admin articles non-developer → 403", await call("GET", "/api/admin/articles", { origin: ADMIN_ORIGIN, token: USER_TOKEN }), 403);
  const pre = await call("OPTIONS", "/api/admin/articles", { origin: ADMIN_ORIGIN });
  statusIs("admin articles preflight → 204", pre, 204);
  ok("admin articles preflight allows PUT + DELETE", /PUT/.test(pre.headers.get("Access-Control-Allow-Methods") || "") && /DELETE/.test(pre.headers.get("Access-Control-Allow-Methods") || ""), pre.headers.get("Access-Control-Allow-Methods"));
  statusIs("admin articles evil origin → 403", await call("PUT", "/api/admin/articles/x", { origin: "https://evil.example", token: ADMIN_TOKEN, body: {} }), 403);
  statusIs("admin articles POST collection → 405", await call("POST", "/api/admin/articles", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN }), 405);
}

// ---------- サポート記事: 保存（新規・更新・下書き）と公開一覧 ----------
let articleFirst = null;
{
  const ART = {
    type: "guide", date: "2026-12-29", category: "アカウント", title: "移行テストの記事", summary: "要約です",
    body: "## 見出し\n本文の段落です。\n> 補足\n1. 手順一\n2. 手順二\n- 箇条書き", published: true, order: 3,
    regions: ["jp", "kr"],
    translations: {
      en: { title: "Migration test article", summary: "Summary", body: "## Heading\nParagraph.\n- Bullet" },
      "zh-CN": { title: "迁移测试文章", summary: "摘要", body: "正文" },
      "zh-TW": { title: "遷移測試文章", summary: "摘要", body: "正文" },
      ko: { title: "이전 테스트 기사", summary: "요약", body: "본문" },
    },
  };
  const created = await call("PUT", "/api/admin/articles/test-article-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: ART });
  statusIs("PUT new article → 201", created, 201);
  ok("PUT response ACAO", created.headers.get("Access-Control-Allow-Origin") === ADMIN_ORIGIN, created.headers.get("Access-Control-Allow-Origin"));
  const a = created.data.article;
  ok("created article keeps text body + fields", a.id === "test-article-1" && a.title === "移行テストの記事" && a.body.includes("## 見出し") && a.order === 3 && a.published === true && a.important === false && a.regions.length === 2 && a.translations.en.title === "Migration test article", a);
  ok("created_at == updated_at on create", a.created_at === a.updated_at, { c: a.created_at, u: a.updated_at });
  articleFirst = a;

  // 公開一覧（日本語の本文は段落のリスト、訳は i18n。4 言語とも欠けずに返る）
  const pub = await call("GET", "/api/articles", { origin: "https://sk-hub.jp" });
  statusIs("GET /api/articles → 200", pub, 200);
  ok("public response ACAO sk-hub.jp", pub.headers.get("Access-Control-Allow-Origin") === "https://sk-hub.jp", pub.headers.get("Access-Control-Allow-Origin"));
  ok("public count 1 + version", pub.data.count === 1 && pub.data.articles.length === 1 && /^a1-/.test(pub.data.version), pub.data.version);
  const p = pub.data.articles[0];
  ok("public article shape matches articles.json", p.id === "test-article-1" && p.type === "guide" && !("important" in p) && p.order === 3 && Array.isArray(p.body) && p.body.length === 5, p);
  ok("body blocks parsed like the client", JSON.stringify(p.body) === JSON.stringify([{ h: "見出し" }, { p: "本文の段落です。" }, { note: "補足" }, { steps: ["手順一", "手順二"] }, { list: ["箇条書き"] }]), p.body);
  ok("all 4 translations returned with blocks", ["en", "zh-CN", "zh-TW", "ko"].every((c) => p.i18n && p.i18n[c] && p.i18n[c].title && Array.isArray(p.i18n[c].body)), Object.keys(p.i18n || {}));
  ok("en translation blocks parsed", JSON.stringify(p.i18n.en.body) === JSON.stringify([{ h: "Heading" }, { p: "Paragraph." }, { list: ["Bullet"] }]), p.i18n.en.body);
  ok("regions returned", JSON.stringify(p.regions) === JSON.stringify(["jp", "kr"]), p.regions);

  // ETag → 304、変わったら 200
  const etag = pub.headers.get("ETag");
  const notMod = await call("GET", "/api/articles", { headers: { "If-None-Match": etag } });
  statusIs("If-None-Match → 304", notMod, 304);
  const head = await call("HEAD", "/api/articles");
  statusIs("HEAD /api/articles → 200", head, 200);

  // 更新（created_at は保たれ、updated_at が進む。下書きにすると公開一覧から消える）
  await new Promise((r) => setTimeout(r, 3));
  const upd = await call("PUT", "/api/admin/articles/test-article-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { ...ART, title: "移行テストの記事（改）", published: false, important: true } });
  statusIs("PUT existing → 200", upd, 200);
  ok("update keeps created_at and bumps updated_at", upd.data.article.created_at === articleFirst.created_at && upd.data.article.updated_at > articleFirst.updated_at, { before: articleFirst, after: upd.data.article });
  ok("guide cannot be important", upd.data.article.important === false, upd.data.article.important);
  ok("draft is hidden in admin list as published:false", upd.data.article.published === false, upd.data.article);
  const pubDraft = await call("GET", "/api/articles");
  ok("draft not in public list", pubDraft.data.count === 0 && pubDraft.data.articles.length === 0, pubDraft.data);
  const adminList = await call("GET", "/api/admin/articles", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN });
  statusIs("admin list → 200", adminList, 200);
  ok("admin list includes drafts + text body", adminList.data.articles.length === 1 && adminList.data.articles[0].published === false && adminList.data.articles[0].body.includes("## 見出し"), adminList.data.articles[0]);

  // 公開に戻す → ETag が変わる
  const rep = await call("PUT", "/api/admin/articles/test-article-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { ...ART, title: "移行テストの記事（改）" } });
  statusIs("PUT republish → 200", rep, 200);
  const pub2 = await call("GET", "/api/articles", { headers: { "If-None-Match": etag } });
  statusIs("changed article → 200 (ETag changed)", pub2, 200);
  ok("new title visible", pub2.data.articles[0].title === "移行テストの記事（改）" && pub2.headers.get("ETag") !== etag, pub2.headers.get("ETag"));

  // 重要なお知らせ（news）は important: true が返る。訳のタイトルが空の言語は保存しない
  const news = await call("PUT", "/api/admin/articles/test-news-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: {
    type: "news", important: true, date: "2026-12-30", category: "このサイト", title: "お知らせテスト", summary: "", body: "本文", published: true, order: 1,
    translations: { en: { title: "News test", summary: "", body: "Body" }, ko: { title: "", summary: "", body: "무시" } }
  } });
  statusIs("PUT news → 201", news, 201);
  ok("news important true + empty-title translation skipped", news.data.article.important === true && Object.keys(news.data.article.translations).join() === "en", news.data.article);
  const pub3 = await call("GET", "/api/articles");
  ok("news sorted before older date and important returned", pub3.data.articles.length === 2 && pub3.data.articles[0].id === "test-news-1" && pub3.data.articles[0].important === true && pub3.data.articles[1].id === "test-article-1", pub3.data.articles.map((x) => x.id));

  // 同じ日付は order（sort_order）の小さい順
  await call("PUT", "/api/admin/articles/test-same-date-b", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { type: "guide", date: "2026-12-29", category: "アカウント", title: "同日B", body: "b", order: 9 } });
  await call("PUT", "/api/admin/articles/test-same-date-a", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { type: "guide", date: "2026-12-29", category: "アカウント", title: "同日A", body: "a", order: 2 } });
  const pub4 = await call("GET", "/api/articles");
  const same = pub4.data.articles.filter((x) => x.date === "2026-12-29").map((x) => x.id);
  ok("same date ordered by sort_order", same.indexOf("test-same-date-a") < same.indexOf("test-article-1") && same.indexOf("test-article-1") < same.indexOf("test-same-date-b"), same);

  // 入力の検証
  const base = { type: "guide", date: "2026-12-29", category: "アカウント", title: "検証", body: "x", published: true, order: 0 };
  statusIs("bad id in path → 400", await call("PUT", "/api/admin/articles/Bad_ID", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: base }), 400);
  statusIs("missing title → 400", await call("PUT", "/api/admin/articles/val-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { ...base, title: "  " } }), 400);
  statusIs("bad date → 400", await call("PUT", "/api/admin/articles/val-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { ...base, date: "2026/12/29" } }), 400);
  statusIs("bad type → 400", await call("PUT", "/api/admin/articles/val-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { ...base, type: "blog" } }), 400);
  statusIs("empty category → 400", await call("PUT", "/api/admin/articles/val-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { ...base, category: "" } }), 400);
  statusIs("bad region → 400", await call("PUT", "/api/admin/articles/val-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { ...base, regions: ["mars"] } }), 400);
  statusIs("bad language code → 400", await call("PUT", "/api/admin/articles/val-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { ...base, translations: { fr: { title: "x", body: "y" } } } }), 400);
  statusIs("title too long → 400", await call("PUT", "/api/admin/articles/val-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { ...base, title: "a".repeat(201) } }), 400);
  statusIs("body too long → 400", await call("PUT", "/api/admin/articles/val-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { ...base, body: "a".repeat(30001) } }), 400);
  statusIs("huge request → 413", await call("PUT", "/api/admin/articles/val-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: { ...base, body: "x".repeat(600000) } }), 413);
  statusIs("bad json → 400", await call("PUT", "/api/admin/articles/val-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: "{nope" }), 400);
  const listAfterBad = await call("GET", "/api/admin/articles", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN });
  ok("no invalid article saved", !listAfterBad.data.articles.some((x) => x.id === "val-1"), listAfterBad.data.articles.map((x) => x.id));

  // 削除
  statusIs("DELETE article → 200", await call("DELETE", "/api/admin/articles/test-news-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN }), 200);
  statusIs("DELETE again → 404", await call("DELETE", "/api/admin/articles/test-news-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN }), 404);
  ok("deleted article not in public list", !(await call("GET", "/api/articles")).data.articles.some((x) => x.id === "test-news-1"), "still listed");
  statusIs("GET admin article item → 405", await call("GET", "/api/admin/articles/test-article-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN }), 405);
  statusIs("POST admin article item → 405", await call("POST", "/api/admin/articles/test-article-1", { origin: ADMIN_ORIGIN, token: ADMIN_TOKEN, body: {} }), 405);
  statusIs("DELETE article no token → 401", await call("DELETE", "/api/admin/articles/test-article-1", { origin: ADMIN_ORIGIN }), 401);
}

// ---------- dual verify（Step 2）: 新 Auth の ES256 トークン ----------
{
  const old = env;
  env = makeEnv({ AUTH_SIGNING_JWK: JSON.stringify(authSigningJwk), AUTH_JWKS_URL });
  // 公開 API: 新 Auth の ES256 トークンでログイン中の相談を作れる（uid は sub）
  const esTok = await authTok();
  const res = await call("POST", "/api/chat/threads", { token: esTok, body: { message: "新 Auth でログイン", route_path: ["アカウント・ログイン"], product: "systems" } });
  statusIs("dual verify: create thread with ES256 token → 201", res, 201);
  const esId = res.data.thread.id;
  const row = await db.prepare("SELECT uid FROM chat_threads WHERE id = ?").bind(esId).first();
  ok("dual verify: uid stored from ES256 token sub", row.uid === "es256-uid-1", row.uid);
  statusIs("dual verify: GET by owner ES256 Bearer → 200", await call("GET", `/api/chat/threads/${esId}/messages`, { token: esTok }), 200);
  statusIs("dual verify: GET by other ES256 Bearer → 403", await call("GET", `/api/chat/threads/${esId}/messages`, { token: await authTok({ sub: "es256-uid-2" }) }), 403);
  statusIs("dual verify: POST by owner ES256 Bearer → 201", await call("POST", `/api/chat/threads/${esId}/messages`, { token: esTok, body: { message: "ES256 で追記" } }), 201);
  // 管理者 API: 新 Auth のトークンでも、開発者リストにある uid は内部 API 判定で通る（Phase 5-A）
  const esAdmin = await call("GET", "/api/admin/chats", { origin: ADMIN_ORIGIN, token: await authTok({ sub: "es256-admin", email: ADMIN_EMAIL }) });
  statusIs("dual verify: admin API with ES256 developer token → 200", esAdmin, 200);
  // 開発者でない ES256 ユーザーは 403 not-developer
  const esNonDev = await call("GET", "/api/admin/chats", { origin: ADMIN_ORIGIN, token: await authTok({ sub: "es256-uid-1" }) });
  statusIs("dual verify: admin API with ES256 non-developer → 403", esNonDev, 403);
  ok("dual verify: ES256 non-developer → not-developer", esNonDev.data.error === "not-developer", esNonDev.data);
  // 不正な ES256 トークン（改ざん・期限切れ・別鍵・aud 違い・refresh 用・alg none）は 401 invalid-token
  const good = esTok;
  const [h, b, sat] = good.split(".");
  const tampered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(b, "base64url").toString()), sub: "es256-uid-9" })).toString("base64url");
  const otherKey = { AUTH_SIGNING_JWK: JSON.stringify({ ...crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" }), kid: "auth-kid-1", alg: "ES256", use: "sig" }) };
  const bads = [
    `${h}.${tampered}.${sat}`,
    await authTok({ iat: nowAuthSec - 3600, exp: nowAuthSec - 1 }),
    await signAuthJwt(otherKey, authPayload()),
    await authTok({ aud: "other" }),
    await authTok({ token_use: "refresh" }),
    `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT", kid: "auth-kid-1" })).toString("base64url")}.${b}.`
  ];
  for (const bad of bads) {
    const pub = await call("POST", "/api/chat/threads", { token: bad, body: { message: "x", route_path: ["アカウント・ログイン"], product: "systems" } });
    statusIs("dual verify: bad ES256 public → 401", pub, 401);
    ok("dual verify: bad ES256 public error", pub.data.error === "invalid-token", pub.data);
    const adm = await call("GET", "/api/admin/chats", { origin: ADMIN_ORIGIN, token: bad });
    statusIs("dual verify: bad ES256 admin → 401", adm, 401);
    ok("dual verify: bad ES256 admin error", adm.data.error === "invalid-token", adm.data);
  }
  env = old;
}

ok("Phase 5-A: Firestore を呼ばない", firestoreCalls === 0, firestoreCalls);
ok("Phase 5-A: X-Internal-Key が正しい", internalKeyOk === true, internalKeyOk);
console.log(`OK: ${passed} checks passed`);
