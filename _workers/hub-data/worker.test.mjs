// node _workers/hub-data/worker.test.mjs
// Phase 4-A の hub-data Worker 本体の単体テスト。
// ・Node 22（node:sqlite）の :memory: D1 シム・メモリの KV シム・テスト用の使い捨て鍵だけで動く（外部通信なし・実在の秘密値なし）
// ・dual verify の JWKS は globalThis.fetch を差し替えて返す（新しい Auth の ES256 と Firebase の RS256 の両方）
// ・Cron（scheduled）は housekeeping の 9 本・400 行上限・エラーでも他を止めないこと・housekeeping.sql との一致を確かめる
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import worker from "./src/worker.js";
import { HOUSEKEEPING_TASKS } from "./src/housekeeping.js";
import { signJwt, publicJwksList } from "../auth/src/jwt.js";

const here = new URL("./", import.meta.url);
const schemaSql = readFileSync(new URL("./schema.sql", here), "utf8");
const housekeepingSql = readFileSync(new URL("./housekeeping.sql", here), "utf8");

// ---------- テスト用の使い捨て鍵（このプロセスのなかだけ。実在の鍵ではない） ----------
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
function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}
function signFirebase(payload, { key = fbPrivateKey, kid = "test-kid-1" } = {}) {
  const h = b64url({ alg: "RS256", kid, typ: "JWT" });
  const p = b64url(payload);
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${h}.${p}`), key).toString("base64url");
  return `${h}.${p}.${sig}`;
}
function fbPayload(sub, over = {}, provider = "google.com") {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub, user_id: sub,
    email: `${sub}@example.com`, email_verified: true,
    iat: now - 10, exp: now + 3600, auth_time: now - 10,
    firebase: { sign_in_provider: provider, identities: {} },
    ...over
  };
}
const esPayload = (sub, over = {}) => {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: "https://auth.sk-hub.jp", aud: "sk-hub", sub, iat: now, exp: now + 900, auth_time: now,
    token_use: "access", sid: "sid-1", email: `${sub}@example.com`, email_verified: true,
    login_provider: "google", ...over
  };
};
const esTok = (sub, over = {}) => signJwt(authJwkEnv, esPayload(sub, over));

const DEV_FB = signFirebase(fbPayload("dev-uid-1", { email: "dev@example.com" }));
const DEV_FB_HUBID = signFirebase(fbPayload("dev-uid-1", { email: "dev@example.com" }, "password"));
const USER_FB = signFirebase(fbPayload("user-uid-1", { email: "user@example.com" }, "github.com"));
const FORGED_FB = signFirebase(fbPayload("dev-uid-1", { email: "dev@example.com" }), { key: otherFbPrivateKey });
const EXPIRED_FB = signFirebase(fbPayload("dev-uid-1", { exp: Math.floor(Date.now() / 1000) - 100 }));
const ES_DEV = await esTok("dev-es-uid", { email: "dev-es@example.com" });
const ES_USER = await esTok("user-uid-1", { email: "user@example.com", login_provider: "github" });
const ES_USER2 = await esTok("user-uid-2", { email: "user2@example.com" });
const ES_HUBID_DEV = await esTok("dev-es-uid", { email: "dev-es@example.com", login_provider: "hub_id" });
const ES_UNVERIFIED = await esTok("invited-uid", { email: "invited@example.com", email_verified: false });
const ES_INVITED = await esTok("invited-uid", { email: "invited@example.com" });
const ES_STAR = await esTok("star-uid", { email: "star@example.com" });
const ES_OFFICE = await esTok("office-uid", { email: "office@example.com" });
const ES_NOBODY = await esTok("nobody-uid", { email: "nobody@example.com" });
const ES_REFRESH = await signJwt(authJwkEnv, esPayload("dev-es-uid", { token_use: "refresh" }));
const ES_EXPIRED = await signJwt(authJwkEnv, esPayload("dev-es-uid", { iat: Math.floor(Date.now() / 1000) - 100, exp: Math.floor(Date.now() / 1000) - 10 }));

// ---------- 最小の D1 シム（_workers/support/test.mjs と同じ方式。node:sqlite の :memory:） ----------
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
class MemoryKV {
  constructor(initial = {}) { this.map = new Map(Object.entries(initial)); }
  async get(key) { return this.map.has(key) ? this.map.get(key) : null; }
  async put(key, value) { this.map.set(key, String(value)); }
}
function makeLimiter(success = true) {
  const calls = [];
  return { calls, async limit({ key }) { calls.push(key); return { success }; } };
}

const PAGE_A = "a".repeat(64);
const PAGE_DISABLED = "b".repeat(64);
const PAGE_EXPIRED = "c".repeat(64);
const PAGE_NO_EXPIRE = "d".repeat(64);
const DOC_A = "doc12345";
const BLOCKED_ID = "11111111-1111-4111-8111-111111111111";
const now = Date.now();
const KV_SEED = {
  "config/maintenance": JSON.stringify({
    active: false, close: false, level: "info", message: "", services: [],
    startsAt: null, endsAt: null, updatedAt: 1700000000000, updatedBy: "dev-uid-1", items: []
  }),
  "config/categories": JSON.stringify({ json: "{\"cats\":[]}", version: 3, updatedAt: 1700000000000, updatedBy: "dev-uid-1" }),
  "config/billing": JSON.stringify({ publicOpen: true, updatedAt: 1700000000000, updatedBy: "dev-uid-1" })
};

function seed(db) {
  const run = (sql, ...p) => db.raw.prepare(sql).run(...p.map(norm));
  run("INSERT INTO config_developers (id, uids_json) VALUES (1, ?)", JSON.stringify(["dev-uid-1", "dev-es-uid"]));
  const items = JSON.stringify([{ type: "html", title: "Doc", docId: DOC_A }]);
  run("INSERT INTO view_pages (page_id, title, note, items_json, enabled, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, 1, NULL, ?, ?)",
    PAGE_A, "Share A", "note A", items, now, now);
  run("INSERT INTO view_docs (page_id, doc_id, html, updated_at) VALUES (?, ?, ?, ?)", PAGE_A, DOC_A, "<h1>hello</h1>", now);
  run("INSERT INTO view_pages (page_id, title, note, items_json, enabled, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, 0, NULL, ?, ?)",
    PAGE_DISABLED, "Share B", "", "[]", now, now);
  run("INSERT INTO view_docs (page_id, doc_id, html, updated_at) VALUES (?, ?, ?, ?)", PAGE_DISABLED, DOC_A, "<h1>secret</h1>", now);
  run("INSERT INTO view_pages (page_id, title, note, items_json, enabled, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)",
    PAGE_EXPIRED, "Share C", "", "[]", now - 1000, now, now);
  run("INSERT INTO view_pages (page_id, title, note, items_json, enabled, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, 1, NULL, ?, ?)",
    PAGE_NO_EXPIRE, "Share D", "", "[]", now, now);
  run("INSERT INTO hub_blocklist (support_id, reason, created_at, created_by) VALUES (?, ?, ?, ?)", BLOCKED_ID, "spam", now, "dev-uid-1");
  run("INSERT INTO hub_invites (email, products_json, created_at, created_by) VALUES (?, ?, ?, ?)", "invited@example.com", JSON.stringify(["study"]), now, "dev-uid-1");
  run("INSERT INTO hub_invites (email, products_json, created_at, created_by) VALUES (?, ?, ?, ?)", "star@example.com", JSON.stringify(["*"]), now, "dev-uid-1");
  run("INSERT INTO hub_invites (email, products_json, created_at, created_by) VALUES (?, ?, ?, ?)", "office@example.com", JSON.stringify(["office"]), now, "dev-uid-1");
  run("INSERT INTO hub_entitlements (uid, plans_json, flags_json, updated_at) VALUES (?, ?, ?, ?)",
    "user-uid-1", JSON.stringify({ plus: { until: null, source: "manual" } }), JSON.stringify(["mcp"]), now);
}

const db = new SqliteD1();
seed(db);
const kv = new MemoryKV(KV_SEED);
const limiter = makeLimiter(true);

function makeEnv(overrides = {}) {
  return {
    DB: db, CONFIG: kv, RATE_LIMIT: limiter,
    AUTH_JWKS_URL, FIREBASE_JWKS_URL, FIREBASE_PROJECT: PROJECT,
    INTERNAL_KEY: "test-internal-key",
    ...overrides
  };
}
let env = makeEnv();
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
    console.error("FAIL:", name, extra === undefined ? "" : JSON.stringify(extra));
    process.exit(1);
  }
  passed++;
}
function statusIs(name, res, status) {
  ok(name, res.status === status, { got: res.status, body: res.data });
}
function securityHeaders(name, res) {
  ok(`${name}: HSTS`, res.headers.get("strict-transport-security") === "max-age=31536000; includeSubDomains");
  ok(`${name}: nosniff`, res.headers.get("x-content-type-options") === "nosniff");
  ok(`${name}: Referrer-Policy`, res.headers.get("referrer-policy") === "strict-origin-when-cross-origin");
}

// ---------- 1. ヘルス・セキュリティヘッダー・メソッド ----------
{
  const res = await call("GET", "/health");
  statusIs("GET /health 200", res, 200);
  ok("health body exact", res.data.ok === true && res.data.service === "sk-hub-data" && Object.keys(res.data).length === 2, res.data);
  securityHeaders("health", res);
  const root = await call("GET", "/");
  statusIs("GET / 200", root, 200);
  statusIs("POST /health 405", await call("POST", "/health"), 405);
  const nf = await call("GET", "/nope");
  statusIs("unknown path 404", nf, 404);
  securityHeaders("404", nf);
  // env がなくても /health は答える（security-headers.test.mjs と同じ条件）
  const bare = await call("GET", "/health", { e: {} });
  statusIs("GET /health with empty env 200", bare, 200);
  securityHeaders("health bare", bare);
}

// ---------- 2. CORS ----------
{
  const pre = await call("OPTIONS", "/authz/developer", { origin: "https://sk-hub.jp", headers: { "Access-Control-Request-Method": "GET" } });
  statusIs("preflight sk-hub.jp 204", pre, 204);
  ok("preflight ACAO", pre.headers.get("access-control-allow-origin") === "https://sk-hub.jp", pre.headers.get("access-control-allow-origin"));
  ok("preflight Vary", pre.headers.get("vary") === "Origin");
  ok("preflight methods", /GET/.test(pre.headers.get("access-control-allow-methods") || "") && /POST/.test(pre.headers.get("access-control-allow-methods") || ""));
  ok("preflight headers", /Authorization/.test(pre.headers.get("access-control-allow-headers") || "") && /Content-Type/.test(pre.headers.get("access-control-allow-headers") || ""));
  securityHeaders("preflight", pre);

  for (const o of ["https://account.sk-hub.jp", "https://admin.sk-hub.jp", "https://support.sk-hub.jp"]) {
    const r = await call("GET", "/health", { origin: o });
    ok(`allowed origin ${o} ACAO`, r.headers.get("access-control-allow-origin") === o, r.headers.get("access-control-allow-origin"));
  }
  const bad = await call("GET", "/health", { origin: "https://evil.example" });
  statusIs("disallowed origin 403", bad, 403);
  ok("disallowed origin no ACAO", !bad.headers.get("access-control-allow-origin"));
  ok("disallowed origin error", bad.data.error === "origin", bad.data);
  const badPre = await call("OPTIONS", "/health", { origin: "https://evil.example" });
  statusIs("disallowed origin preflight 403", badPre, 403);
  const noOrigin = await call("GET", "/health");
  ok("no origin no ACAO", !noOrigin.headers.get("access-control-allow-origin"));
  ok("no origin Vary Origin", noOrigin.headers.get("vary") === "Origin");
  // ALLOWED_ORIGINS で差し替え
  const custom = await call("GET", "/health", { origin: "https://custom.example", e: makeEnv({ ALLOWED_ORIGINS: "https://custom.example" }) });
  ok("ALLOWED_ORIGINS override", custom.headers.get("access-control-allow-origin") === "https://custom.example");
  const customDenied = await call("GET", "/health", { origin: "https://sk-hub.jp", e: makeEnv({ ALLOWED_ORIGINS: "https://custom.example" }) });
  statusIs("ALLOWED_ORIGINS override rejects others", customDenied, 403);
}

// ---------- 3. 公開の設定（KV） ----------
{
  const m = await call("GET", "/config/maintenance", { origin: "https://sk-hub.jp" });
  statusIs("GET /config/maintenance 200", m, 200);
  ok("maintenance body", m.data.active === false && m.data.level === "info" && Array.isArray(m.data.items), m.data);
  ok("maintenance cache", m.headers.get("cache-control") === "public, max-age=60", m.headers.get("cache-control"));
  ok("maintenance ACAO", m.headers.get("access-control-allow-origin") === "https://sk-hub.jp");
  const c = await call("GET", "/config/categories");
  statusIs("GET /config/categories 200", c, 200);
  ok("categories body", c.data.version === 3 && typeof c.data.json === "string", c.data);
  ok("categories cache", c.headers.get("cache-control") === "public, max-age=60");
  statusIs("POST /config/maintenance 405", await call("POST", "/config/maintenance"), 405);

  const empty = await call("GET", "/config/maintenance", { e: makeEnv({ CONFIG: new MemoryKV() }) });
  statusIs("missing KV key 404", empty, 404);
  const broken = await call("GET", "/config/categories", { e: makeEnv({ CONFIG: new MemoryKV({ "config/categories": "{bad" }) }) });
  statusIs("broken KV JSON 500", broken, 500);
  const noKv = await call("GET", "/config/maintenance", { e: makeEnv({ CONFIG: null }) });
  statusIs("no CONFIG binding 503", noKv, 503);
  ok("no CONFIG error", noKv.data.error === "not-configured", noKv.data);
}

// ---------- 4. 限定公開ページ（view_pages / view_docs） ----------
{
  const p = await call("GET", `/view-pages/${PAGE_A}`);
  statusIs("GET view page 200", p, 200);
  ok("view page fields", p.data.pageId === PAGE_A && p.data.title === "Share A" && p.data.note === "note A" && p.data.enabled === true
    && p.data.expiresAt === null && p.data.createdAt === now && p.data.updatedAt === now, p.data);
  ok("view page items parsed", Array.isArray(p.data.items) && p.data.items.length === 1 && p.data.items[0].docId === DOC_A, p.data.items);
  ok("view page has no password", !("password" in p.data));
  ok("view page cache private", p.headers.get("cache-control") === "private, max-age=60", p.headers.get("cache-control"));

  const noExp = await call("GET", `/view-pages/${PAGE_NO_EXPIRE}`);
  statusIs("enabled no-expiry page 200", noExp, 200);
  for (const [label, id] of [["disabled", PAGE_DISABLED], ["expired", PAGE_EXPIRED], ["missing", "f".repeat(64)], ["bad format", "xyz"]]) {
    statusIs(`${label} page 404`, await call("GET", `/view-pages/${id}`), 404);
  }
  const doc = await call("GET", `/view-pages/${PAGE_A}/docs/${DOC_A}`);
  statusIs("GET view doc 200", doc, 200);
  ok("view doc fields", doc.data.pageId === PAGE_A && doc.data.docId === DOC_A && doc.data.html === "<h1>hello</h1>" && doc.data.updatedAt === now, doc.data);
  statusIs("disabled page doc 404", await call("GET", `/view-pages/${PAGE_DISABLED}/docs/${DOC_A}`), 404);
  statusIs("missing doc 404", await call("GET", `/view-pages/${PAGE_A}/docs/doc99999`), 404);
  statusIs("bad docId 404", await call("GET", `/view-pages/${PAGE_A}/docs/short`), 404);
  statusIs("POST view page 405", await call("POST", `/view-pages/${PAGE_A}`), 405);
  statusIs("view page no DB 503", await call("GET", `/view-pages/${PAGE_A}`, { e: makeEnv({ DB: null }) }), 503);
}

// ---------- 5. ブロックリスト（hub_blocklist） ----------
{
  const b = await call("GET", `/hub/blocklist/${BLOCKED_ID}`);
  statusIs("blocked 200", b, 200);
  ok("blocked true", b.data.blocked === true, b.data);
  ok("blocked no reason leak", !("reason" in b.data));
  const upper = await call("GET", `/hub/blocklist/${BLOCKED_ID.toUpperCase()}`);
  ok("blocked uppercase uuid true", upper.data.blocked === true, upper.data);
  const free = await call("GET", "/hub/blocklist/22222222-2222-4222-8222-222222222222");
  statusIs("unblocked 200", free, 200);
  ok("unblocked false", free.data.blocked === false, free.data);
  statusIs("invalid supportId 400", await call("GET", "/hub/blocklist/not-a-uuid"), 400);
  statusIs("POST blocklist 405", await call("POST", `/hub/blocklist/${BLOCKED_ID}`), 405);
}

// ---------- 6. アクセスログ（POST /hub/access-logs） ----------
{
  const body = {
    uuid: "33333333-3333-4333-8333-333333333333".toUpperCase(),
    page: "https://sk-hub.jp/dictionary/",
    referrer: "https://sk-hub.jp/",
    userAgent: "TestAgent/1.0",
    language: "ja-JP",
    status: "normal"
  };
  const before = Date.now();
  const res = await call("POST", "/hub/access-logs", { body, origin: "https://sk-hub.jp", headers: { "CF-Connecting-IP": "203.0.113.7" } });
  statusIs("access log 201", res, 201);
  ok("access log ok body", res.data.ok === true, res.data);
  const row = db.raw.prepare("SELECT * FROM hub_access_logs WHERE uuid = ?").get("33333333-3333-4333-8333-333333333333");
  ok("access log row inserted (uuid lowercase)", !!row && row.page === body.page && row.status === "normal", row);
  ok("access log created_at server time", row.created_at >= before && row.created_at <= Date.now(), { created_at: row.created_at, before });
  ok("access log expire_at = +365d", row.expire_at - row.created_at === 365 * 24 * 60 * 60 * 1000, row);
  ok("access log rate key", limiter.calls.includes("access-logs:203.0.113.7"), limiter.calls.slice(-3));

  const blockedLog = await call("POST", "/hub/access-logs", { body: { ...body, status: "blocked" } });
  statusIs("access log blocked 201", blockedLog, 201);

  for (const [label, over] of [
    ["bad uuid", { uuid: "nope" }],
    ["bad page", { page: "ftp://x" }],
    ["page too long", { page: "https://x/" + "a".repeat(600) }],
    ["bad status", { status: "other" }],
    ["language too long", { language: "x".repeat(40) }],
    ["ua too long", { userAgent: "u".repeat(600) }],
    ["referrer too long", { referrer: "r".repeat(600) }]
  ]) {
    statusIs(`access log ${label} 400`, await call("POST", "/hub/access-logs", { body: { ...body, ...over } }), 400);
  }
  statusIs("access log bad JSON 400", await call("POST", "/hub/access-logs", { body: "{oops" }), 400);
  statusIs("access log too large 413", await call("POST", "/hub/access-logs", { body: { ...body, page: "https://x/" + "a".repeat(9000) } }), 413);
  statusIs("access log GET 405", await call("GET", "/hub/access-logs"), 405);
  // 回数制限（断るときは 429。行は増えない）
  const deny = makeLimiter(false);
  const countBefore = db.raw.prepare("SELECT COUNT(*) AS n FROM hub_access_logs").get().n;
  const limited = await call("POST", "/hub/access-logs", { body, e: makeEnv({ RATE_LIMIT: deny }) });
  statusIs("access log rate limited 429", limited, 429);
  ok("access log rate limited no insert", db.raw.prepare("SELECT COUNT(*) AS n FROM hub_access_logs").get().n === countBefore);
  // RATE_LIMIT バインディングがなくても通す
  const noLim = await call("POST", "/hub/access-logs", { body, e: makeEnv({ RATE_LIMIT: null }) });
  statusIs("access log without binding 201", noLim, 201);
  statusIs("access log no DB 503", await call("POST", "/hub/access-logs", { body, e: makeEnv({ DB: null }) }), 503);
}

// ---------- 7. お問い合わせ（POST /contacts） ----------
{
  const base = {
    kind: "bug", product: "hub", message: "テスト送信です。", email: "from@example.com",
    supportId: "44444444-4444-4444-8444-444444444444", userAgent: "TestAgent/1.0", language: "ja"
  };
  const anon = await call("POST", "/contacts", { body: base, origin: "https://sk-hub.jp", headers: { "CF-Connecting-IP": "203.0.113.8" } });
  statusIs("contacts anon 201", anon, 201);
  ok("contacts body id + receipt", typeof anon.data.id === "string" && anon.data.receipt === anon.data.id.slice(0, 8).toUpperCase() && anon.data.ok === true, anon.data);
  const row = db.raw.prepare("SELECT * FROM contacts WHERE contact_id = ?").get(anon.data.id);
  ok("contacts row anon", row && row.kind === "bug" && row.product === "hub" && row.status === "new" && row.uid === null
    && row.expire_at === null && row.support_id === base.supportId && row.message === base.message, row);

  const withAuth = await call("POST", "/contacts", { body: { ...base, message: "ログインして送ります。" }, token: ES_USER });
  statusIs("contacts with ES256 201", withAuth, 201);
  const row2 = db.raw.prepare("SELECT * FROM contacts WHERE contact_id = ?").get(withAuth.data.id);
  ok("contacts uid from ES256 token", row2.uid === "user-uid-1", row2);

  const withFb = await call("POST", "/contacts", { body: { ...base, message: "Firebase トークンで送ります。" }, token: DEV_FB });
  statusIs("contacts with Firebase RS256 201", withFb, 201);
  ok("contacts uid from Firebase token", db.raw.prepare("SELECT uid FROM contacts WHERE contact_id = ?").get(withFb.data.id).uid === "dev-uid-1");

  const countBefore = db.raw.prepare("SELECT COUNT(*) AS n FROM contacts").get().n;
  statusIs("contacts bad token 401", await call("POST", "/contacts", { body: base, token: "not.a.token" }), 401);
  statusIs("contacts expired token 401", await call("POST", "/contacts", { body: base, token: ES_EXPIRED }), 401);
  ok("contacts bad token no insert", db.raw.prepare("SELECT COUNT(*) AS n FROM contacts").get().n === countBefore);

  for (const [label, over] of [
    ["bad kind", { kind: "spam" }],
    ["bad product", { product: "nope" }],
    ["short message", { message: "abcd" }],
    ["long message", { message: "a".repeat(2001) }],
    ["multibyte message >2000 bytes", { message: "あ".repeat(700) }],
    ["bad email", { email: "a@b" }],
    ["email too long", { email: "a".repeat(250) + "@example.com" }],
    ["bad supportId", { supportId: "xyz" }]
  ]) {
    statusIs(`contacts ${label} 400`, await call("POST", "/contacts", { body: { ...base, ...over } }), 400);
  }
  const minimal = await call("POST", "/contacts", { body: { kind: "other", product: "other", message: "min!!" } });
  statusIs("contacts optional fields default 201", minimal, 201);
  ok("contacts optional fields empty", (() => {
    const r = db.raw.prepare("SELECT email, support_id, user_agent, language FROM contacts WHERE contact_id = ?").get(minimal.data.id);
    return r.email === "" && r.support_id === "" && r.user_agent === "" && r.language === "";
  })());
  statusIs("contacts GET 405", await call("GET", "/contacts"), 405);
  statusIs("contacts rate limited 429", await call("POST", "/contacts", { body: base, e: makeEnv({ RATE_LIMIT: makeLimiter(false) }) }), 429);
  statusIs("contacts no DB 503", await call("POST", "/contacts", { body: base, e: makeEnv({ DB: null }) }), 503);
}

// ---------- 8. 順番待ち（POST /hub/waitlist） ----------
{
  const first = await call("POST", "/hub/waitlist", { body: { product: "study", email: "New@Example.com" } });
  statusIs("waitlist new 201", first, 201);
  ok("waitlist already false", first.data.already === false && first.data.ok === true, first.data);
  const row = db.raw.prepare("SELECT * FROM hub_waitlist WHERE entry_id = ?").get("study__new@example.com");
  ok("waitlist row normalized lower", row && row.product === "study" && row.email === "new@example.com", row);
  const second = await call("POST", "/hub/waitlist", { body: { product: "study", email: "new@example.com" } });
  statusIs("waitlist repeat 200", second, 200);
  ok("waitlist already true", second.data.already === true, second.data);
  ok("waitlist only 1 row", db.raw.prepare("SELECT COUNT(*) AS n FROM hub_waitlist WHERE email = ?").get("new@example.com").n === 1);
  statusIs("waitlist bad product 400", await call("POST", "/hub/waitlist", { body: { product: "office2", email: "a@example.com" } }), 400);
  statusIs("waitlist bad email 400", await call("POST", "/hub/waitlist", { body: { product: "office", email: "a@b" } }), 400);
  statusIs("waitlist GET 405", await call("GET", "/hub/waitlist"), 405);
  statusIs("waitlist rate limited 429", await call("POST", "/hub/waitlist", { body: { product: "office", email: "c@example.com" }, e: makeEnv({ RATE_LIMIT: makeLimiter(false) }) }), 429);
}

// ---------- 9. 認可の土台（ログイン必須・dual verify） ----------
{
  // トークンなし・不正・期限切れ・refresh 用・偽造
  for (const path of ["/authz/developer", "/authz/invite?product=study", "/me/entitlements", "/config/billing", "/config/developers", "/entitlements/user-uid-1"]) {
    const res = await call("GET", path);
    statusIs(`${path} no token 401`, res, 401);
    ok(`${path} no token error`, res.data.error === "no-token", res.data);
  }
  for (const [label, tok] of [
    ["garbage", "not.a.token"], ["forged RS256", FORGED_FB], ["expired RS256", EXPIRED_FB],
    ["refresh ES256", ES_REFRESH], ["expired ES256", ES_EXPIRED]
  ]) {
    statusIs(`authz developer ${label} 401`, await call("GET", "/authz/developer", { token: tok }), 401);
  }
  // 匿名（Firebase の anonymous）は拒否
  const ANON = signFirebase(fbPayload("anon-uid", { firebase: { sign_in_provider: "anonymous", identities: {} } }, "anonymous"));
  statusIs("anonymous token 401", await call("GET", "/authz/developer", { token: ANON }), 401);

  // isDeveloper: isAdmin 相当のログイン手段 ＋ uids に載っていること
  const d1 = await call("GET", "/authz/developer", { token: ES_DEV });
  statusIs("ES256 google developer 200", d1, 200);
  ok("ES256 google developer true", d1.data.isDeveloper === true && d1.data.uid === "dev-es-uid", d1.data);
  const d2 = await call("GET", "/authz/developer", { token: ES_HUBID_DEV });
  ok("ES256 hub_id developer false", d2.data.isDeveloper === false, d2.data);
  const d3 = await call("GET", "/authz/developer", { token: DEV_FB });
  ok("Firebase google developer true", d3.data.isDeveloper === true, d3.data);
  const d4 = await call("GET", "/authz/developer", { token: DEV_FB_HUBID });
  ok("Firebase password(hub_id) developer false", d4.data.isDeveloper === false, d4.data);
  const d5 = await call("GET", "/authz/developer", { token: ES_USER });
  ok("non-listed user developer false", d5.data.isDeveloper === false && d5.data.uid === "user-uid-1", d5.data);
  // config_developers が空・行なしでも落ちない
  const emptyDb = new SqliteD1();
  const d6 = await call("GET", "/authz/developer", { token: ES_DEV, e: makeEnv({ DB: emptyDb }) });
  ok("empty config_developers → false", d6.status === 200 && d6.data.isDeveloper === false, d6.data);

  // GET /config/developers（開発者だけ）
  const devs = await call("GET", "/config/developers", { token: ES_DEV });
  statusIs("config/developers developer 200", devs, 200);
  ok("config/developers uids", Array.isArray(devs.data.uids) && devs.data.uids.includes("dev-es-uid") && devs.data.uids.includes("dev-uid-1"), devs.data);
  statusIs("config/developers non-dev 403", await call("GET", "/config/developers", { token: ES_USER }), 403);

  // GET /config/billing（ログイン中の人。KV）
  const bill = await call("GET", "/config/billing", { token: ES_USER });
  statusIs("config/billing 200", bill, 200);
  ok("config/billing body", bill.data.publicOpen === true && typeof bill.data.updatedAt === "number", bill.data);
  ok("config/billing cache private", bill.headers.get("cache-control") === "private, max-age=60", bill.headers.get("cache-control"));
  statusIs("config/billing missing 404", await call("GET", "/config/billing", { token: ES_USER, e: makeEnv({ CONFIG: new MemoryKV() }) }), 404);
  statusIs("config/billing no KV 503", await call("GET", "/config/billing", { token: ES_USER, e: makeEnv({ CONFIG: null }) }), 503);
}

// ---------- 10. 招待（invitedTo 相当） ----------
{
  const a = await call("GET", "/authz/invite?product=study", { token: ES_INVITED });
  statusIs("invite study 200", a, 200);
  ok("invite study true", a.data.invited === true && a.data.product === "study", a.data);
  const b = await call("GET", "/authz/invite?product=study", { token: ES_OFFICE });
  ok("invite office user not study", b.data.invited === false && b.data.reason === "not-invited", b.data);
  const c = await call("GET", "/authz/invite?product=office", { token: ES_OFFICE });
  ok("invite office user office", c.data.invited === true, c.data);
  const d = await call("GET", "/authz/invite?product=yfilter", { token: ES_STAR });
  ok("invite wildcard", d.data.invited === true, d.data);
  const e1 = await call("GET", "/authz/invite?product=study", { token: ES_UNVERIFIED });
  ok("invite unverified email not-google", e1.data.invited === false && e1.data.reason === "not-google", e1.data);
  const e2 = await call("GET", "/authz/invite?product=study", { token: ES_USER });
  ok("invite github login not-google", e2.data.invited === false && e2.data.reason === "not-google", e2.data);
  const e3 = await call("GET", "/authz/invite?product=study", { token: ES_NOBODY });
  ok("invite not listed", e3.data.invited === false && e3.data.reason === "not-invited", e3.data);
  statusIs("invite bad product 400", await call("GET", "/authz/invite?product=nope", { token: ES_INVITED }), 400);
  statusIs("invite no token 401", await call("GET", "/authz/invite?product=study"), 401);
  // Firebase の Google トークン（dual verify）
  const fbInvite = signFirebase(fbPayload("invited-uid", { email: "invited@example.com" }));
  const f1 = await call("GET", "/authz/invite?product=study", { token: fbInvite });
  ok("invite Firebase google true", f1.data.invited === true, f1.data);
  const fbGithub = signFirebase(fbPayload("invited-uid", { email: "invited@example.com" }, "github.com"));
  const f2 = await call("GET", "/authz/invite?product=study", { token: fbGithub });
  ok("invite Firebase github not-google", f2.data.invited === false && f2.data.reason === "not-google", f2.data);
}

// ---------- 11. プランの権利（hub_entitlements） ----------
{
  const mine = await call("GET", "/me/entitlements", { token: ES_USER });
  statusIs("me/entitlements 200", mine, 200);
  ok("me/entitlements body", mine.data.entitlement && mine.data.entitlement.uid === "user-uid-1"
    && mine.data.entitlement.plans.plus.source === "manual"
    && Array.isArray(mine.data.entitlement.flags) && mine.data.entitlement.flags[0] === "mcp"
    && mine.data.entitlement.updatedAt === now, mine.data);
  const none = await call("GET", "/me/entitlements", { token: ES_USER2 });
  ok("me/entitlements none null", none.status === 200 && none.data.entitlement === null, none.data);

  statusIs("entitlements self 200", await call("GET", "/entitlements/user-uid-1", { token: ES_USER }), 200);
  const byDev = await call("GET", "/entitlements/user-uid-1", { token: ES_DEV });
  ok("entitlements developer reads other", byDev.status === 200 && byDev.data.entitlement.uid === "user-uid-1", byDev.data);
  statusIs("entitlements other user 403", await call("GET", "/entitlements/user-uid-1", { token: ES_USER2 }), 403);
  statusIs("entitlements unknown uid by dev 200 null", await call("GET", "/entitlements/no-such-uid", { token: ES_DEV }), 200);
  statusIs("entitlements no token 401", await call("GET", "/entitlements/user-uid-1"), 401);
}

// ---------- 12. ほかの Worker から（/internal/…・X-Internal-Key） ----------
{
  const KEY = "test-internal-key";
  // キーなし・違い・未設定
  statusIs("internal no key 403", await call("GET", "/internal/authz/developer?uid=dev-uid-1&login_provider=google"), 403);
  statusIs("internal wrong key 403", await call("GET", "/internal/authz/developer?uid=dev-uid-1&login_provider=google", { headers: { "X-Internal-Key": "wrong" } }), 403);
  const unset = await call("GET", "/internal/authz/developer?uid=dev-uid-1&login_provider=google", { headers: { "X-Internal-Key": KEY }, e: makeEnv({ INTERNAL_KEY: "" }) });
  statusIs("internal key unset 503", unset, 503);
  ok("internal key unset error", unset.data.error === "not-configured", unset.data);

  const h = { "X-Internal-Key": KEY };
  const d1 = await call("GET", "/internal/authz/developer?uid=dev-uid-1&login_provider=google", { headers: h });
  statusIs("internal developer 200", d1, 200);
  ok("internal developer true", d1.data.isDeveloper === true && d1.data.uid === "dev-uid-1", d1.data);
  const d2 = await call("GET", "/internal/authz/developer?uid=dev-uid-1&login_provider=hub_id", { headers: h });
  ok("internal developer hub_id false", d2.data.isDeveloper === false, d2.data);
  const d3 = await call("GET", "/internal/authz/developer?uid=dev-uid-1", { headers: h });
  statusIs("internal developer missing login_provider 400", d3, 400);

  const i1 = await call("GET", "/internal/authz/invite?email=invited@example.com&product=study&login_provider=google&email_verified=true", { headers: h });
  statusIs("internal invite 200", i1, 200);
  ok("internal invite true", i1.data.invited === true, i1.data);
  const i2 = await call("GET", "/internal/authz/invite?email=invited@example.com&product=study&login_provider=google&email_verified=false", { headers: h });
  ok("internal invite unverified not-google", i2.data.invited === false && i2.data.reason === "not-google", i2.data);
  const i3 = await call("GET", "/internal/authz/invite?email=star%40example.com&product=yfilter&login_provider=google&email_verified=1", { headers: h });
  ok("internal invite wildcard", i3.data.invited === true, i3.data);
  statusIs("internal invite bad product 400", await call("GET", "/internal/authz/invite?email=a%40example.com&product=x&login_provider=google&email_verified=1", { headers: h }), 400);

  const n1 = await call("GET", "/internal/entitlements/user-uid-1", { headers: h });
  statusIs("internal entitlements 200", n1, 200);
  ok("internal entitlements body", n1.data.uid === "user-uid-1" && n1.data.entitlement.plans.plus.source === "manual", n1.data);
  const n2 = await call("GET", "/internal/entitlements/no-such-uid", { headers: h });
  ok("internal entitlements none null", n2.status === 200 && n2.data.entitlement === null, n2.data);
  statusIs("internal entitlements no key 403", await call("GET", "/internal/entitlements/user-uid-1"), 403);
}

// ---------- 13. 掃除 Cron（scheduled） ----------
{
  // housekeeping.sql の DELETE 9 本と src/housekeeping.js が一致すること（ずれ防止）
  const normSql = (s) => s.replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").trim();
  const sqlNoComments = housekeepingSql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
  const sqlStatements = sqlNoComments.split(";").map(normSql).filter((s) => s.startsWith("DELETE"));
  ok("housekeeping.sql has 9 DELETEs", sqlStatements.length === 9, sqlStatements.length);
  ok("HOUSEKEEPING_TASKS has 9", HOUSEKEEPING_TASKS.length === 9, HOUSEKEEPING_TASKS.length);
  for (let i = 0; i < 9; i++) {
    ok(`housekeeping task ${i} matches housekeeping.sql (${HOUSEKEEPING_TASKS[i].name})`,
      normSql(HOUSEKEEPING_TASKS[i].sql) === sqlStatements[i],
      { js: HOUSEKEEPING_TASKS[i].sql, sql: sqlStatements[i] });
  }
  ok("housekeeping task names", HOUSEKEEPING_TASKS.map((t) => t.name).join(",") === "contacts,accessLogs,adminLogs,pairingCodes,teamInvites,requestsDecided,requestsOld,devicesIdle,timetableInvites");

  const hdb = new SqliteD1();
  const run = (sql, ...p) => hdb.raw.prepare(sql).run(...p.map(norm));
  const t = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  // contacts: 期限切れ・有効・NULL
  run("INSERT INTO contacts (contact_id, kind, product, message, status, created_at, expire_at) VALUES ('c-old','bug','hub','old!!','done',?,?)", t - 400 * DAY, t - 1000);
  run("INSERT INTO contacts (contact_id, kind, product, message, status, created_at, expire_at) VALUES ('c-valid','bug','hub','valid','done',?,?)", t, t + DAY);
  run("INSERT INTO contacts (contact_id, kind, product, message, status, created_at) VALUES ('c-null','bug','hub','null1','new',?)", t);
  // hub_access_logs: 1 年より前・最近
  run("INSERT INTO hub_access_logs (log_id, uuid, page, status, created_at) VALUES ('l-old',?,?,?,?)", BLOCKED_ID, "https://sk-hub.jp/", "normal", t - 366 * DAY);
  run("INSERT INTO hub_access_logs (log_id, uuid, page, status, created_at) VALUES ('l-new',?,?,?,?)", BLOCKED_ID, "https://sk-hub.jp/", "normal", t - 10 * DAY);
  // admin_logs
  run("INSERT INTO admin_logs (log_id, action, uid, created_at, expire_at) VALUES ('a-old','x','dev-uid-1',?,?)", t - 400 * DAY, t - 1000);
  run("INSERT INTO admin_logs (log_id, action, uid, created_at, expire_at) VALUES ('a-new','x','dev-uid-1',?,?)", t, t + DAY);
  // pairing_codes: 期限 -2h（消す）・-30 分（猶予内・残す）・未来（残す）
  run("INSERT INTO pairing_codes (code, owner_uid, mode, created_at, expires_at) VALUES ('ABCDEFGH','u','managed',?,?)", t - 5 * DAY, t - 2 * 3600000);
  run("INSERT INTO pairing_codes (code, owner_uid, mode, created_at, expires_at) VALUES ('ABCDEFGJ','u','managed',?,?)", t - 5 * DAY, t - 1800000);
  run("INSERT INTO pairing_codes (code, owner_uid, mode, created_at, expires_at) VALUES ('ABCDEFGK','u','managed',?,?)", t, t + 3600000);
  // team_invites: 期限 -2h（消す）・-30 分（残す）
  run("INSERT INTO team_invites (code, team_id, created_at, expires_at) VALUES ('BCDEFGHJ','team1',?,?)", t - 5 * DAY, t - 2 * 3600000);
  run("INSERT INTO team_invites (code, team_id, created_at, expires_at) VALUES ('BCDEFGHK','team1',?,?)", t - 5 * DAY, t - 1800000);
  // requests: 返事から 8 日（消す）・1 日（残す）・30 日より前で未返事（消す）・最近（残す）
  run("INSERT INTO requests (request_id, owner_uid, device_id, status, created_at, decided_at) VALUES ('r-dec-old','u','d','approved',?,?)", t - 9 * DAY, t - 8 * DAY);
  run("INSERT INTO requests (request_id, owner_uid, device_id, status, created_at, decided_at) VALUES ('r-dec-new','u','d','approved',?,?)", t - 2 * DAY, t - 1 * DAY);
  run("INSERT INTO requests (request_id, owner_uid, device_id, status, created_at) VALUES ('r-old','u','d','pending',?)", t - 31 * DAY);
  run("INSERT INTO requests (request_id, owner_uid, device_id, status, created_at) VALUES ('r-new','u','d','pending',?)", t - 1 * DAY);
  // devices: 366 日報告なし（消す）・最近（残す）・NULL（残す）
  run("INSERT INTO devices (device_id, owner_uid, pairing_code, paired_at, reported_last_seen_at) VALUES ('d-old','u','ABCDEFGH',?,?)", t - 500 * DAY, t - 366 * DAY);
  run("INSERT INTO devices (device_id, owner_uid, pairing_code, paired_at, reported_last_seen_at) VALUES ('d-new','u','ABCDEFGH',?,?)", t, t - 1 * DAY);
  run("INSERT INTO devices (device_id, owner_uid, pairing_code, paired_at) VALUES ('d-null','u','ABCDEFGH',?)", t);
  // timetable_invites: 期限切れ（消す）・有効（残す）
  run("INSERT INTO timetable_invites (code, tid, owner_uid, expires_at, created_at) VALUES ('TT123456','tid1','u',?,?)", t - 1000, t - 100000);
  run("INSERT INTO timetable_invites (code, tid, owner_uid, expires_at, created_at) VALUES ('TT123457','tid1','u',?,?)", t + 100000, t);

  const logs = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...a) => logs.push(a.join(" "));
  console.error = (...a) => logs.push("ERR " + a.join(" "));
  try {
    await worker.scheduled({ cron: "0 * * * *" }, makeEnv({ DB: hdb }));
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
  const line = logs.find((l) => l.startsWith("housekeeping "));
  ok("scheduled logs housekeeping line", !!line, logs);
  const parsed = JSON.parse(line.slice("housekeeping ".length));
  ok("housekeeping ok", parsed.ok === true && parsed.errors.length === 0, parsed);
  ok("housekeeping counts", parsed.tasks.contacts === 1 && parsed.tasks.accessLogs === 1 && parsed.tasks.adminLogs === 1
    && parsed.tasks.pairingCodes === 1 && parsed.tasks.teamInvites === 1 && parsed.tasks.requestsDecided === 1
    && parsed.tasks.requestsOld === 1 && parsed.tasks.devicesIdle === 1 && parsed.tasks.timetableInvites === 1, parsed.tasks);
  ok("housekeeping total 9", parsed.total === 9, parsed.total);
  // 期限切れだけが消え、有効・猶予内・NULL は残る
  const ids = (sql) => hdb.raw.prepare(sql).all().map((r) => Object.values(r)[0]).sort().join(",");
  ok("contacts remain", ids("SELECT contact_id FROM contacts ORDER BY contact_id") === "c-null,c-valid", ids("SELECT contact_id FROM contacts"));
  ok("access logs remain", ids("SELECT log_id FROM hub_access_logs") === "l-new");
  ok("admin logs remain", ids("SELECT log_id FROM admin_logs") === "a-new");
  ok("pairing codes remain", ids("SELECT code FROM pairing_codes ORDER BY code") === "ABCDEFGJ,ABCDEFGK");
  ok("team invites remain", ids("SELECT code FROM team_invites") === "BCDEFGHK");
  ok("requests remain", ids("SELECT request_id FROM requests ORDER BY request_id") === "r-dec-new,r-new");
  ok("devices remain", ids("SELECT device_id FROM devices ORDER BY device_id") === "d-new,d-null");
  ok("timetable invites remain", ids("SELECT code FROM timetable_invites") === "TT123457");
  ok("housekeeping log has no values/emails", !logs.join("\n").includes("c-old") && !logs.join("\n").includes("example.com"));
}

// 400 行上限（450 → 50 残り → 0）と、1 本こけても他は流れること
{
  const cdb = new SqliteD1();
  const t = Date.now();
  const ins = cdb.raw.prepare("INSERT INTO contacts (contact_id, kind, product, message, status, created_at, expire_at) VALUES (?, 'bug', 'hub', 'bulk!', 'done', ?, ?)");
  cdb.raw.exec("BEGIN");
  for (let i = 0; i < 450; i++) ins.run(`bulk-${String(i).padStart(3, "0")}`, t - 400 * 86400000, t - 1000);
  cdb.raw.exec("COMMIT");
  const logs = [];
  const origLog = console.log;
  console.log = (...a) => logs.push(a.join(" "));
  try {
    await worker.scheduled({}, makeEnv({ DB: cdb }));
    const first = JSON.parse(logs.pop().slice("housekeeping ".length));
    ok("cap first run deletes 400", first.tasks.contacts === 400, first.tasks);
    ok("cap first run leaves 50", cdb.raw.prepare("SELECT COUNT(*) AS n FROM contacts").get().n === 50);
    await worker.scheduled({}, makeEnv({ DB: cdb }));
    const second = JSON.parse(logs.pop().slice("housekeeping ".length));
    ok("cap second run deletes 50", second.tasks.contacts === 50 && second.total === 50, second.tasks);
    ok("cap third run 0", cdb.raw.prepare("SELECT COUNT(*) AS n FROM contacts").get().n === 0);
  } finally {
    console.log = origLog;
  }

  // 1 本こけても（表が無い）残りは流し、error は名前だけ
  const edb = new SqliteD1();
  edb.raw.prepare("INSERT INTO contacts (contact_id, kind, product, message, status, created_at, expire_at) VALUES ('e-old','bug','hub','expired','done',?,?)").run(t - 400 * 86400000, t - 1000);
  edb.raw.exec("DROP TABLE admin_logs");
  const elogs = [];
  const origLog2 = console.log;
  console.log = (...a) => elogs.push(a.join(" "));
  try {
    await worker.scheduled({}, makeEnv({ DB: edb }));
  } finally {
    console.log = origLog2;
  }
  const er = JSON.parse(elogs.find((l) => l.startsWith("housekeeping ")).slice("housekeeping ".length));
  ok("error task still runs others", er.ok === false && er.tasks.contacts === 1 && er.tasks.adminLogs === null, er);
  ok("error task recorded by name", er.errors.includes("adminLogs"), er.errors);
  ok("error task deleted contact", edb.raw.prepare("SELECT COUNT(*) AS n FROM contacts").get().n === 0);

  // DB なしでも落ちない
  const nlogs = [];
  const origLog3 = console.log;
  console.log = (...a) => nlogs.push(a.join(" "));
  try {
    await worker.scheduled({}, {});
  } finally {
    console.log = origLog3;
  }
  const nr = JSON.parse(nlogs[0].slice("housekeeping ".length));
  ok("scheduled without DB reports", nr.ok === false && nr.errors.includes("db-not-configured"), nr);
}

globalThis.fetch = originalFetch;
console.log(`\nALL PASSED (${passed} checks)`);
