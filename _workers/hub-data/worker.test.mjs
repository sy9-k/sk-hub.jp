// node _workers/hub-data/worker.test.mjs
// hub-data Worker 本体の単体テスト（Phase 4-A: 公開系・認可の土台・掃除 Cron ／ Phase 4-B: accounts・notices・hub_identities）。
// ・Node 22（node:sqlite）の :memory: D1 シム・メモリの KV シム・テスト用の使い捨て鍵だけで動く（外部通信なし・実在の秘密値なし）
// ・dual verify の JWKS は globalThis.fetch を差し替えて返す（新しい Auth の ES256 と Firebase の RS256 の両方）
// ・Cron（scheduled）は housekeeping の 9 本・400 行上限・エラーでも他を止めないこと・housekeeping.sql との一致を確かめる
// ・Phase 4-B（14〜18）: /me/account・/me/notices・/accounts・/internal/identities・/internal/accounts・CORS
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

  // レビュー High #2 の一部: hub_identities が disabled のアカウントは、ES256 のアクセストークンでも 403 disabled
  //   （identity_uid・account_uid のどちらが uid でも）
  {
    const run = (sql, ...p) => db.raw.prepare(sql).run(...p);
    run("INSERT INTO hub_identities (identity_uid, account_uid, kind, email, email_verified, status, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 'disabled', ?, ?)",
      "hid-disabled-1", "user-uid-2", "hub_id", "user2@example.com", now, now);
    const dd = await call("GET", "/authz/developer", { token: ES_USER2 });
    statusIs("disabled hub_identities (account_uid) 403", dd, 403);
    ok("disabled hub_identities error", dd.data.error === "disabled", dd.data);
    run("DELETE FROM hub_identities WHERE identity_uid = ?", "hid-disabled-1");
    statusIs("after deleting disabled identity 200", await call("GET", "/authz/developer", { token: ES_USER2 }), 200);
    run("INSERT INTO hub_identities (identity_uid, account_uid, kind, email, email_verified, status, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 'disabled', ?, ?)",
      "user-uid-2", "someone-else", "hub_id", "user2@example.com", now, now);
    statusIs("disabled hub_identities (identity_uid) 403", await call("GET", "/authz/developer", { token: ES_USER2 }), 403);
    run("DELETE FROM hub_identities WHERE identity_uid = ?", "user-uid-2");
    statusIs("after deleting disabled identity 2 200", await call("GET", "/authz/developer", { token: ES_USER2 }), 200);
  }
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

// ---------- 14. Phase 4-B: accounts 本体（GET/POST/PATCH/DELETE /me/account） ----------
const adb = new SqliteD1();
{
  const run = (sql, ...p) => adb.raw.prepare(sql).run(...p.map(norm));
  run("INSERT INTO config_developers (id, uids_json) VALUES (1, ?)", JSON.stringify(["dev-uid-1", "dev-es-uid"]));
  // acct-uid-1: 規約最新・プロフィール・設定・malu 接続済み・seen あり・お知らせ 2 件（未読）
  run("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at, region, profile_json, settings_json, services_json, notices_seen_at, seen_json) VALUES (?,?,?,?,?,?,?,?,?,?)",
    "acct-uid-1", "2026-10-14", now - 100000, now - 200000, "jp",
    JSON.stringify({ name: "テスト", avatar: "letter", color: "teal" }),
    JSON.stringify({ lang: "ja", malu: JSON.stringify({ a: 1 }) }),
    JSON.stringify({ malu: { connectedAt: now - 50000 } }),
    null,
    JSON.stringify({ tz: "Asia/Tokyo", ids: ["11111111-1111-4111-8111-111111111111"], at: now - 1000 }));
  // acct-uid-2: 規約が古い・項目が少ないアカウント（PATCH の検証用）
  run("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at, region) VALUES (?,?,?,?,?)",
    "acct-uid-2", "2025-01-01", now - 90000, now - 150000, null);
  // acct-del-uid: 削除テスト用（お知らせ付き）
  run("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at) VALUES (?,?,?,?)", "acct-del-uid", "2026-10-14", now - 50000, now - 100000);
  run("INSERT INTO notices (uid, notice_id, kind, title, body, contact_id, created_at) VALUES (?,?,?,?,?,?,?)",
    "acct-del-uid", "del-notice-1", "info", "削除されるお知らせ", "本文です", null, now - 40000);
  // dev-es-uid もアカウントを持つ（開発者一覧・GET /accounts/:uid）
  run("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at) VALUES (?,?,?,?)", "dev-es-uid", "2026-10-14", now - 30000, now - 80000);
  // acct-uid-1 のお知らせ 2 件（n-newer のほうが新しい）
  run("INSERT INTO notices (uid, notice_id, kind, title, body, contact_id, created_at) VALUES (?,?,?,?,?,?,?)",
    "acct-uid-1", "n-older", "info", "古いお知らせ", "古い本文", null, now - 30000);
  run("INSERT INTO notices (uid, notice_id, kind, title, body, contact_id, created_at) VALUES (?,?,?,?,?,?,?)",
    "acct-uid-1", "n-newer", "reply", "新しいお知らせ", "新しい本文", "contact-1", now - 10000);
}
const AENV = makeEnv({ DB: adb });
const ES_ACCT1 = await esTok("acct-uid-1", { email: "acct1@example.com" });
const ES_ACCT1_HUBID = await esTok("acct-uid-1", { email: "acct1@example.com", login_provider: "hub_id" });
const ES_ACCT2 = await esTok("acct-uid-2", { email: "acct2@example.com" });
const ES_ACCT_NEW = await esTok("acct-new-uid", { email: "acctnew@example.com" });
const ES_ACCT_NEW2 = await esTok("acct-new2-uid", { email: "acctnew2@example.com" });
const ES_ACCT_NONE = await esTok("acct-none-uid", { email: "acctnone@example.com" });
const ES_ACCT_DEL = await esTok("acct-del-uid", { email: "acctdel@example.com" });
const FB_ACCT1 = signFirebase(fbPayload("acct-uid-1", { email: "acct1@example.com" }, "google.com"));
const ANON_ACCT = signFirebase(fbPayload("acct-uid-1", { firebase: { sign_in_provider: "anonymous", identities: {} } }, "anonymous"));

{
  // 認証なし・匿名は 401
  for (const [method, path, body] of [["GET", "/me/account"], ["POST", "/me/account", { termsVersion: "2026-10-14" }], ["PATCH", "/me/account", { region: "jp" }], ["DELETE", "/me/account"],
    ["GET", "/me/notices"], ["POST", "/me/notices/seen"], ["DELETE", "/me/notices/x"], ["GET", "/accounts"], ["GET", "/accounts/acct-uid-1"], ["POST", "/accounts/acct-uid-1/notices", {}]]) {
    const r = await call(method, path, { body, e: AENV });
    statusIs(`${method} ${path} no token 401`, r, 401);
    ok(`${method} ${path} no token error`, r.data.error === "no-token", r.data);
  }
  statusIs("GET /me/account anonymous 401", await call("GET", "/me/account", { token: ANON_ACCT, e: AENV }), 401);
  statusIs("GET /me/account again ordinary 401 (refresh)", await call("GET", "/me/account", { token: ES_REFRESH, e: AENV }), 401);

  // GET /me/account（ES256・Firebase RS256・hub_id の本人）
  const g1 = await call("GET", "/me/account", { token: ES_ACCT1, e: AENV });
  statusIs("GET /me/account 200", g1, 200);
  const a1 = g1.data.account;
  ok("account uid/terms/region", a1 && a1.uid === "acct-uid-1" && a1.termsVersion === "2026-10-14" && a1.termsAgreedAt === now - 100000 && a1.createdAt === now - 200000 && a1.region === "jp", a1);
  ok("account profile parsed", a1.profile && a1.profile.name === "テスト" && a1.profile.color === "teal", a1.profile);
  ok("account settings parsed", a1.settings && a1.settings.lang === "ja" && typeof a1.settings.malu === "string", a1.settings);
  ok("account services parsed", a1.services && a1.services.malu.connectedAt === now - 50000, a1.services);
  ok("account noticesSeenAt null", a1.noticesSeenAt === null, a1);
  ok("account seen parsed", a1.seen && a1.seen.tz === "Asia/Tokyo" && a1.seen.at === now - 1000, a1.seen);
  ok("account no raw *_json columns", !("profile_json" in a1) && !("seen_json" in a1), Object.keys(a1));
  const gFb = await call("GET", "/me/account", { token: FB_ACCT1, e: AENV });
  ok("GET /me/account Firebase RS256 same uid", gFb.status === 200 && gFb.data.account.uid === "acct-uid-1", gFb.data);
  const gHub = await call("GET", "/me/account", { token: ES_ACCT1_HUBID, e: AENV });
  ok("GET /me/account hub_id owner 200", gHub.status === 200 && gHub.data.account.uid === "acct-uid-1", gHub.data);
  const gNone = await call("GET", "/me/account", { token: ES_ACCT_NONE, e: AENV });
  ok("GET /me/account missing → account null", gNone.status === 200 && gNone.data.account === null, gNone.data);
  statusIs("GET /me/account no DB 503", await call("GET", "/me/account", { token: ES_ACCT1, e: makeEnv({ DB: null }) }), 503);
  securityHeaders("GET /me/account", g1);
}

// 作成（POST /me/account）
{
  const before = Date.now();
  const c1 = await call("POST", "/me/account", { token: ES_ACCT_NEW, body: { termsVersion: "2026-10-14", region: "kr" }, e: AENV, origin: "https://account.sk-hub.jp" });
  statusIs("POST /me/account 201", c1, 201);
  const a = c1.data.account;
  ok("create account fields", a && a.uid === "acct-new-uid" && a.termsVersion === "2026-10-14" && a.region === "kr" && a.profile === null && a.settings === null && a.services === null && a.seen === null && a.noticesSeenAt === null, a);
  ok("create account server timestamps", a.createdAt >= before && a.createdAt <= Date.now() && a.termsAgreedAt === a.createdAt, a);
  ok("create account ACAO", c1.headers.get("access-control-allow-origin") === "https://account.sk-hub.jp", c1.headers.get("access-control-allow-origin"));
  const row = adb.raw.prepare("SELECT * FROM accounts WHERE uid = 'acct-new-uid'").get();
  ok("create account row", row && row.region === "kr" && row.created_at === a.createdAt, row);
  statusIs("POST /me/account repeat 409", await call("POST", "/me/account", { token: ES_ACCT_NEW, body: { termsVersion: "2026-10-14" }, e: AENV }), 409);
  ok("POST /me/account repeat code", (await call("POST", "/me/account", { token: ES_ACCT_NEW, body: { termsVersion: "2026-10-14" }, e: AENV })).data.error === "already-exists");

  // region なし・termsVersion は 20 バイトまで
  const c2 = await call("POST", "/me/account", { token: ES_ACCT_NEW2, body: { termsVersion: "a".repeat(20) }, e: AENV });
  statusIs("POST /me/account without region 201", c2, 201);
  ok("POST /me/account without region → null", c2.data.account.region === null && c2.data.account.termsVersion === "a".repeat(20), c2.data.account);

  for (const [label, body, code] of [
    ["missing termsVersion", {}, "invalid-terms-version"],
    ["termsVersion 21 bytes", { termsVersion: "あ".repeat(7) }, "invalid-terms-version"],
    ["termsVersion not string", { termsVersion: 1 }, "invalid-terms-version"],
    ["invalid region", { termsVersion: "2026-10-14", region: "xx" }, "invalid-region"],
    ["region null", { termsVersion: "2026-10-14", region: null }, "invalid-region"],
    ["client createdAt", { termsVersion: "2026-10-14", createdAt: 123 }, "invalid-field"],
    ["client termsAgreedAt", { termsVersion: "2026-10-14", termsAgreedAt: 123 }, "invalid-field"]
  ]) {
    const r = await call("POST", "/me/account", { token: ES_ACCT_NONE, body, e: AENV });
    statusIs(`POST /me/account ${label} 400`, r, 400);
    ok(`POST /me/account ${label} code`, r.data.error === code, r.data);
  }
  ok("POST /me/account invalid does not create", adb.raw.prepare("SELECT COUNT(*) AS n FROM accounts WHERE uid = 'acct-none-uid'").get().n === 0);
  statusIs("POST /me/account bad JSON 400", await call("POST", "/me/account", { token: ES_ACCT_NONE, body: "{oops", e: AENV }), 400);
  statusIs("POST /me/account rate limited 429", await call("POST", "/me/account", { token: ES_ACCT_NONE, body: { termsVersion: "2026-10-14" }, e: makeEnv({ DB: adb, RATE_LIMIT: makeLimiter(false) }) }), 429);
  statusIs("POST /me/account no DB 503", await call("POST", "/me/account", { token: ES_ACCT_NONE, body: { termsVersion: "2026-10-14" }, e: makeEnv({ DB: null }) }), 503);
  // 書き込みのレート制限キーは uid ごと
  const lim = makeLimiter(true);
  await call("POST", "/me/account", { token: ES_ACCT_NEW, body: { termsVersion: "2026-10-14" }, e: makeEnv({ DB: adb, RATE_LIMIT: lim }) });
  ok("account write rate key by uid", lim.calls.includes("account-write:acct-new-uid"), lim.calls);
}

// 更新（PATCH /me/account）
{
  const p1 = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { profile: { name: "さく", avatar: "letter", color: "pink" } }, e: AENV });
  statusIs("PATCH profile 200", p1, 200);
  ok("PATCH profile applied", p1.data.account.profile.name === "さく" && p1.data.account.profile.avatar === "letter" && p1.data.account.profile.color === "pink", p1.data.account.profile);
  ok("PATCH profile keeps terms", p1.data.account.termsVersion === "2025-01-01" && p1.data.account.region === null, p1.data.account);

  const p2 = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { settings: { lang: "ko" } }, e: AENV });
  ok("PATCH settings lang", p2.status === 200 && p2.data.account.settings.lang === "ko", p2.data);
  const p3 = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { settings: { malu: "{\"x\":1}" } }, e: AENV });
  ok("PATCH settings merge keeps lang", p3.status === 200 && p3.data.account.settings.lang === "ko" && p3.data.account.settings.malu === "{\"x\":1}", p3.data.account.settings);

  const p4 = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { region: "kr" }, e: AENV });
  ok("PATCH region", p4.status === 200 && p4.data.account.region === "kr", p4.data);

  const before = Date.now();
  const p5 = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { connect: ["nagi", "toolbox"] }, e: AENV });
  statusIs("PATCH connect 200", p5, 200);
  const sv = p5.data.account.services;
  ok("PATCH connect sets connectedAt server time", sv && sv.nagi && sv.toolbox && sv.nagi.connectedAt >= before && sv.nagi.connectedAt <= Date.now() && Object.keys(sv.nagi).length === 1, sv);
  const p6 = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { disconnect: ["nagi"] }, e: AENV });
  ok("PATCH disconnect removes key keeps others", p6.status === 200 && p6.data.account.services.nagi === undefined && !!p6.data.account.services.toolbox, p6.data.account.services);
  const p7 = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { disconnect: ["study"] }, e: AENV });
  ok("PATCH disconnect absent key ok", p7.status === 200 && !!p7.data.account.services.toolbox, p7.data);

  // Phase 5-D-1: services の部分更新（接続済みのサービスに設定を重ねる。いまは MALU の historySync だけ）
  const p7b = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { services: { toolbox: { historySync: true } } }, e: AENV });
  statusIs("PATCH services unknown service 400", p7b, 400);
  ok("PATCH services unknown service code", p7b.data.error === "invalid-services", p7b.data);
  const p7b2 = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { services: { malu: { historySync: "yes" } } }, e: AENV });
  statusIs("PATCH services non-boolean 400", p7b2, 400);
  ok("PATCH services non-boolean code", p7b2.data.error === "invalid-services", p7b2.data);
  const p7b3 = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { services: { malu: {} } }, e: AENV });
  statusIs("PATCH services empty patch 400", p7b3, 400);
  const p7b4 = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { services: [] }, e: AENV });
  statusIs("PATCH services not object 400", p7b4, 400);
  const p7c = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { services: { malu: { historySync: true } } }, e: AENV });
  statusIs("PATCH services not-connected 400", p7c, 400);
  ok("PATCH services not-connected code", p7c.data.error === "not-connected", p7c.data);
  statusIs("PATCH connect malu 200 (for services)", await call("PATCH", "/me/account", { token: ES_ACCT2, body: { connect: ["malu"] }, e: AENV }), 200);
  const p7e = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { services: { malu: { historySync: true } } }, e: AENV });
  ok("PATCH services malu historySync true", p7e.status === 200 && p7e.data.account.services.malu.historySync === true && typeof p7e.data.account.services.malu.connectedAt === "number" && !!p7e.data.account.services.toolbox, p7e.data);
  const p7f = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { services: { malu: { historySync: false } } }, e: AENV });
  ok("PATCH services malu historySync false keeps connectedAt", p7f.status === 200 && p7f.data.account.services.malu.historySync === false && p7f.data.account.services.malu.connectedAt === p7e.data.account.services.malu.connectedAt, p7f.data);
  const p7g = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { services: { malu: { historySync: true } }, region: "jp" }, e: AENV });
  ok("PATCH services with other fields", p7g.status === 200 && p7g.data.account.services.malu.historySync === true && p7g.data.account.region === "jp", p7g.data);

  const beforeSeen = Date.now();
  const p8 = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { seen: { tz: "Asia/Seoul", ids: ["uuid-a", "uuid-b"] } }, e: AENV });
  statusIs("PATCH seen 200", p8, 200);
  const seen = p8.data.account.seen;
  ok("PATCH seen server at", seen && seen.tz === "Asia/Seoul" && seen.ids.length === 2 && seen.ids[0] === "uuid-a" && seen.at >= beforeSeen && seen.at <= Date.now(), seen);

  const beforeTerms = Date.now();
  const p9 = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { termsVersion: "2026-10-14" }, e: AENV });
  statusIs("PATCH termsVersion 200", p9, 200);
  ok("PATCH termsVersion updates agreedAt", p9.data.account.termsVersion === "2026-10-14" && p9.data.account.termsAgreedAt >= beforeTerms && p9.data.account.termsAgreedAt <= Date.now(), p9.data.account);

  // 複数項目を 1 回で
  const p10 = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { profile: { name: "まとめ", avatar: "google", color: "blue" }, settings: { lang: "en" }, region: "jp" }, e: AENV });
  ok("PATCH combined fields", p10.status === 200 && p10.data.account.profile.name === "まとめ" && p10.data.account.settings.lang === "en" && p10.data.account.settings.malu === "{\"x\":1}" && p10.data.account.region === "jp", p10.data);

  for (const [label, body, code] of [
    ["empty", {}, "no-fields"],
    ["unknown field", { foo: 1 }, "invalid-field"],
    ["noticesSeenAt via PATCH", { noticesSeenAt: 1 }, "invalid-field"],
    ["terms with profile", { termsVersion: "2026-10-14", profile: { name: "x" } }, "terms-exclusive"],
    ["terms too long", { termsVersion: "a".repeat(21) }, "invalid-terms-version"],
    ["terms number", { termsVersion: 3 }, "invalid-terms-version"],
    ["profile not object", { profile: "x" }, "invalid-profile"],
    ["profile name 42 bytes", { profile: { name: "あ".repeat(14) } }, "invalid-profile"],
    ["profile avatar invalid", { profile: { avatar: "photo" } }, "invalid-profile"],
    ["profile extra key", { profile: { name: "ok", extra: 1 } }, "invalid-profile"],
    ["profile name not string", { profile: { name: 5 } }, "invalid-profile"],
    ["settings not object", { settings: [] }, "invalid-settings"],
    ["settings empty", { settings: {} }, "invalid-settings"],
    ["settings lang invalid", { settings: { lang: "fr" } }, "invalid-settings"],
    ["settings malu too long", { settings: { malu: "a".repeat(4001) } }, "invalid-settings"],
    ["settings qrdrop not string", { settings: { qrdrop: 1 } }, "invalid-settings"],
    ["settings unknown key", { settings: { theme: "dark" } }, "invalid-settings"],
    ["region invalid", { region: "xx" }, "invalid-region"],
    ["region null", { region: null }, "invalid-region"],
    ["connect not array", { connect: "malu" }, "invalid-service-list"],
    ["connect invalid key", { connect: ["artichoke"] }, "invalid-service"],
    ["connect duplicate", { connect: ["malu", "malu"] }, "invalid-service-list"],
    ["connect and disconnect same", { connect: ["malu"], disconnect: ["malu"] }, "conflict-service"],
    ["seen tz too long", { seen: { tz: "x".repeat(65), ids: [] } }, "invalid-seen"],
    ["seen tz missing", { seen: { ids: [] } }, "invalid-seen"],
    ["seen ids too many", { seen: { tz: "Asia/Tokyo", ids: ["1", "2", "3", "4", "5", "6"] } }, "invalid-seen"],
    ["seen ids not array", { seen: { tz: "Asia/Tokyo", ids: "x" } }, "invalid-seen"],
    ["seen ids empty string item", { seen: { tz: "Asia/Tokyo", ids: [""] } }, "invalid-seen"],
    ["seen with client at", { seen: { tz: "Asia/Tokyo", ids: [], at: 1 } }, "invalid-seen"]
  ]) {
    const r = await call("PATCH", "/me/account", { token: ES_ACCT2, body, e: AENV });
    statusIs(`PATCH /me/account ${label} 400`, r, 400);
    if (code) ok(`PATCH /me/account ${label} code`, r.data.error === code, r.data);
  }
  statusIs("PATCH /me/account no account 404", await call("PATCH", "/me/account", { token: ES_ACCT_NONE, body: { region: "jp" }, e: AENV }), 404);
  ok("PATCH /me/account no-account code", (await call("PATCH", "/me/account", { token: ES_ACCT_NONE, body: { region: "jp" }, e: AENV })).data.error === "no-account");
  statusIs("PATCH /me/account bad JSON 400", await call("PATCH", "/me/account", { token: ES_ACCT2, body: "{oops", e: AENV }), 400);
  statusIs("PATCH /me/account rate limited 429", await call("PATCH", "/me/account", { token: ES_ACCT2, body: { region: "jp" }, e: makeEnv({ DB: adb, RATE_LIMIT: makeLimiter(false) }) }), 429);
  statusIs("PATCH /me/account no DB 503", await call("PATCH", "/me/account", { token: ES_ACCT2, body: { region: "jp" }, e: makeEnv({ DB: null }) }), 503);
  // 同時更新に負けて 3 回とも書き込めなかったら 409 conflict
  class NoChangeD1 extends SqliteD1 {
    prepare(sql) {
      const st = super.prepare(sql);
      if (/^\s*UPDATE accounts SET/.test(sql)) {
        const origBind = st.bind.bind(st);
        st.bind = (...params) => {
          origBind(...params);
          st.run = async () => ({ success: true, meta: { changes: 0 }, results: [] });
          return st;
        };
      }
      return st;
    }
  }
  const ndb = new NoChangeD1();
  ndb.raw.prepare("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at) VALUES ('acct-uid-1','2026-10-14',?,?)").run(now, now);
  const conflict = await call("PATCH", "/me/account", { token: ES_ACCT1, body: { profile: { name: "x" } }, e: makeEnv({ DB: ndb }) });
  statusIs("PATCH /me/account CAS conflict 409", conflict, 409);
  ok("PATCH /me/account conflict code", conflict.data.error === "conflict", conflict.data);
}

// 削除（DELETE /me/account）
{
  statusIs("DELETE /me/account rate limited 429", await call("DELETE", "/me/account", { token: ES_ACCT_DEL, e: makeEnv({ DB: adb, RATE_LIMIT: makeLimiter(false) }) }), 429);
  ok("DELETE /me/account rate limited keeps row", adb.raw.prepare("SELECT COUNT(*) AS n FROM accounts WHERE uid = 'acct-del-uid'").get().n === 1);
  const d1 = await call("DELETE", "/me/account", { token: ES_ACCT_DEL, e: AENV });
  statusIs("DELETE /me/account 200", d1, 200);
  ok("DELETE /me/account ok body", d1.data.ok === true, d1.data);
  ok("DELETE /me/account row gone", adb.raw.prepare("SELECT COUNT(*) AS n FROM accounts WHERE uid = 'acct-del-uid'").get().n === 0);
  ok("DELETE /me/account notices gone", adb.raw.prepare("SELECT COUNT(*) AS n FROM notices WHERE uid = 'acct-del-uid'").get().n === 0);
  const d2 = await call("DELETE", "/me/account", { token: ES_ACCT_DEL, e: AENV });
  statusIs("DELETE /me/account repeat 404", d2, 404);
  ok("DELETE /me/account repeat code", d2.data.error === "no-account", d2.data);
  statusIs("DELETE /me/account no DB 503", await call("DELETE", "/me/account", { token: ES_ACCT1, e: makeEnv({ DB: null }) }), 503);
}

// ---------- 15. Phase 4-B: notices（/me/notices・開発者のお知らせ作成） ----------
{
  const l1 = await call("GET", "/me/notices", { token: ES_ACCT1, e: AENV });
  statusIs("GET /me/notices 200", l1, 200);
  ok("notices ordered desc", l1.data.notices.length === 2 && l1.data.notices[0].id === "n-newer" && l1.data.notices[1].id === "n-older", l1.data.notices.map((n) => n.id));
  ok("notice view fields", l1.data.notices[0].kind === "reply" && l1.data.notices[0].title === "新しいお知らせ" && l1.data.notices[0].body === "新しい本文" && l1.data.notices[0].contactId === "contact-1" && l1.data.notices[0].createdAt === now - 10000 && l1.data.notices[1].contactId === null, l1.data.notices[0]);
  ok("notices unread all when not seen", l1.data.unread === 2 && l1.data.noticesSeenAt === null, l1.data);
  const l2 = await call("GET", "/me/notices?limit=1", { token: ES_ACCT1, e: AENV });
  ok("notices limit 1", l2.status === 200 && l2.data.notices.length === 1 && l2.data.notices[0].id === "n-newer" && l2.data.unread === 2, l2.data);
  const l3 = await call("GET", "/me/notices", { token: ES_ACCT_NONE, e: AENV });
  ok("notices for account without row → empty", l3.status === 200 && l3.data.notices.length === 0 && l3.data.unread === 0 && l3.data.noticesSeenAt === null, l3.data);
  for (const q of ["?limit=0", "?limit=101", "?limit=abc", "?limit=-1"]) {
    statusIs(`GET /me/notices${q} 400`, await call("GET", `/me/notices${q}`, { token: ES_ACCT1, e: AENV }), 400);
  }
  statusIs("GET /me/notices no DB 503", await call("GET", "/me/notices", { token: ES_ACCT1, e: makeEnv({ DB: null }) }), 503);
  // 他の人のお知らせは見えない
  const lOther = await call("GET", "/me/notices", { token: ES_ACCT2, e: AENV });
  ok("notices isolated per uid", lOther.status === 200 && lOther.data.notices.length === 0 && lOther.data.unread === 0, lOther.data);

  // 既読（POST /me/notices/seen）
  statusIs("POST /me/notices/seen no account 404", await call("POST", "/me/notices/seen", { token: ES_ACCT_NONE, e: AENV }), 404);
  statusIs("POST /me/notices/seen rate limited 429", await call("POST", "/me/notices/seen", { token: ES_ACCT1, e: makeEnv({ DB: adb, RATE_LIMIT: makeLimiter(false) }) }), 429);
  const before = Date.now();
  const s1 = await call("POST", "/me/notices/seen", { token: ES_ACCT1, e: AENV });
  statusIs("POST /me/notices/seen 200", s1, 200);
  ok("seen sets noticesSeenAt server time", s1.data.ok === true && s1.data.noticesSeenAt >= before && s1.data.noticesSeenAt <= Date.now(), s1.data);
  const l4 = await call("GET", "/me/notices", { token: ES_ACCT1, e: AENV });
  ok("notices unread 0 after seen", l4.data.unread === 0 && l4.data.noticesSeenAt === s1.data.noticesSeenAt, l4.data);
  // 既読より新しいお知らせが来たら未読 1
  adb.raw.prepare("INSERT INTO notices (uid, notice_id, kind, title, body, contact_id, created_at) VALUES (?,?,?,?,?,?,?)").run("acct-uid-1", "n-after-seen", "info", "あとから届いた", "本文", null, s1.data.noticesSeenAt + 1000);
  const l5 = await call("GET", "/me/notices", { token: ES_ACCT1, e: AENV });
  ok("notices unread 1 after newer notice", l5.data.unread === 1 && l5.data.notices[0].id === "n-after-seen", l5.data);
  adb.raw.prepare("DELETE FROM notices WHERE uid = 'acct-uid-1' AND notice_id = 'n-after-seen'").run();

  // 削除（DELETE /me/notices/:noticeId）
  statusIs("DELETE /me/notices other user 404", await call("DELETE", "/me/notices/n-older", { token: ES_ACCT2, e: AENV }), 404);
  ok("DELETE /me/notices other user keeps row", adb.raw.prepare("SELECT COUNT(*) AS n FROM notices WHERE uid = 'acct-uid-1' AND notice_id = 'n-older'").get().n === 1);
  statusIs("DELETE /me/notices missing 404", await call("DELETE", "/me/notices/no-such-notice", { token: ES_ACCT1, e: AENV }), 404);
  statusIs("DELETE /me/notices too long id 400", await call("DELETE", "/me/notices/" + "x".repeat(129), { token: ES_ACCT1, e: AENV }), 400);
  statusIs("DELETE /me/notices empty id path 404", await call("DELETE", "/me/notices/", { token: ES_ACCT1, e: AENV }), 404);
  const del = await call("DELETE", "/me/notices/n-older", { token: ES_ACCT1, e: AENV });
  statusIs("DELETE /me/notices own 200", del, 200);
  ok("DELETE /me/notices own gone", adb.raw.prepare("SELECT COUNT(*) AS n FROM notices WHERE uid = 'acct-uid-1' AND notice_id = 'n-older'").get().n === 0);
  statusIs("DELETE /me/notices seen reserved 405", await call("DELETE", "/me/notices/seen", { token: ES_ACCT1, e: AENV }), 405);
  statusIs("GET /me/notices/:id 405", await call("GET", "/me/notices/n-newer", { token: ES_ACCT1, e: AENV }), 405);
  statusIs("POST /me/notices 405", await call("POST", "/me/notices", { token: ES_ACCT1, body: {}, e: AENV }), 405);

  // 開発者がお知らせを送る（POST /accounts/:uid/notices）
  statusIs("create notice non-dev 403", await call("POST", "/accounts/acct-uid-1/notices", { token: ES_ACCT1, body: { kind: "info", title: "t", body: "b" }, e: AENV }), 403);
  ok("create notice non-dev code", (await call("POST", "/accounts/acct-uid-1/notices", { token: ES_ACCT1, body: { kind: "info", title: "t", body: "b" }, e: AENV })).data.error === "not-developer");
  const nb = Date.now();
  const n1 = await call("POST", "/accounts/acct-uid-1/notices", { token: ES_DEV, body: { kind: "info", title: "テストお知らせ", body: "本文テスト", contactId: "c-123" }, e: AENV });
  statusIs("create notice 201", n1, 201);
  ok("create notice fields", n1.data.notice && n1.data.notice.kind === "info" && n1.data.notice.title === "テストお知らせ" && n1.data.notice.body === "本文テスト" && n1.data.notice.contactId === "c-123" && n1.data.notice.createdAt >= nb && n1.data.notice.createdAt <= Date.now() && typeof n1.data.notice.id === "string", n1.data);
  const nrow = adb.raw.prepare("SELECT * FROM notices WHERE uid = 'acct-uid-1' AND notice_id = ?").get(n1.data.notice.id);
  ok("create notice row", nrow && nrow.kind === "info" && nrow.contact_id === "c-123" && nrow.created_at === n1.data.notice.createdAt, nrow);
  // 2 通が同じミリ秒に作られると、並び順（created_at DESC, notice_id ASC）が UUID の順になってこの下の new が先頭に来ないことがある（3ms 待って時刻をずらす）
  await new Promise((r) => setTimeout(r, 3));
  const n2 = await call("POST", "/accounts/acct-uid-1/notices", { token: ES_DEV, body: { kind: "reply", title: "返信", body: "お問い合わせへの返信です" }, e: AENV });
  ok("create notice without contactId 201", n2.status === 201 && n2.data.notice.contactId === null, n2.data);
  const ownerSees = await call("GET", "/me/notices", { token: ES_ACCT1, e: AENV });
  ok("owner sees new notices unread", ownerSees.data.notices[0].id === n2.data.notice.id && ownerSees.data.unread === 2, ownerSees.data.notices.map((n) => n.id));

  statusIs("create notice missing account 404", await call("POST", "/accounts/no-such-uid/notices", { token: ES_DEV, body: { kind: "info", title: "t", body: "b" }, e: AENV }), 404);
  ok("create notice missing account code", (await call("POST", "/accounts/no-such-uid/notices", { token: ES_DEV, body: { kind: "info", title: "t", body: "b" }, e: AENV })).data.error === "no-account");
  statusIs("create notice invalid uid 400", await call("POST", "/accounts/" + "a".repeat(129) + "/notices", { token: ES_DEV, body: { kind: "info", title: "t", body: "b" }, e: AENV }), 400);
  for (const [label, body, code] of [
    ["bad kind", { kind: "spam", title: "t", body: "b" }, "invalid-kind"],
    ["missing kind", { title: "t", body: "b" }, "invalid-kind"],
    ["empty title", { kind: "info", title: "", body: "b" }, "invalid-title"],
    ["title 121 bytes", { kind: "info", title: "a".repeat(121), body: "b" }, "invalid-title"],
    ["title multibyte 123 bytes", { kind: "info", title: "あ".repeat(41), body: "b" }, "invalid-title"],
    ["title not string", { kind: "info", title: 5, body: "b" }, "invalid-title"],
    ["empty body", { kind: "info", title: "t", body: "" }, "invalid-body"],
    ["body 5001 bytes", { kind: "info", title: "t", body: "a".repeat(5001) }, "invalid-body"],
    ["body multibyte 5100 bytes", { kind: "info", title: "t", body: "あ".repeat(1700) }, "invalid-body"],
    ["contactId too long", { kind: "info", title: "t", body: "b", contactId: "c".repeat(65) }, "invalid-contact-id"],
    ["contactId not string", { kind: "info", title: "t", body: "b", contactId: 5 }, "invalid-contact-id"],
    ["unknown field", { kind: "info", title: "t", body: "b", createdAt: 1 }, "invalid-field"]
  ]) {
    const r = await call("POST", "/accounts/acct-uid-1/notices", { token: ES_DEV, body, e: AENV });
    statusIs(`create notice ${label} 400`, r, 400);
    ok(`create notice ${label} code`, r.data.error === code, r.data);
  }
  statusIs("create notice bad JSON 400", await call("POST", "/accounts/acct-uid-1/notices", { token: ES_DEV, body: "{oops", e: AENV }), 400);
  statusIs("create notice no DB 503", await call("POST", "/accounts/acct-uid-1/notices", { token: ES_DEV, body: { kind: "info", title: "t", body: "b" }, e: makeEnv({ DB: null }) }), 503);
  statusIs("GET /accounts/:uid/notices 405", await call("GET", "/accounts/acct-uid-1/notices", { token: ES_DEV, e: AENV }), 405);
}

// ---------- 16. Phase 4-B: /accounts（本人か開発者・開発者一覧） ----------
{
  const g1 = await call("GET", "/accounts/acct-uid-1", { token: ES_ACCT1, e: AENV });
  statusIs("GET /accounts/:uid self 200", g1, 200);
  ok("GET /accounts/:uid self body", g1.data.account.uid === "acct-uid-1" && g1.data.account.region === "jp" && g1.data.account.profile.name === "テスト", g1.data.account);
  const g2 = await call("GET", "/accounts/acct-uid-1", { token: ES_DEV, e: AENV });
  statusIs("GET /accounts/:uid developer 200", g2, 200);
  const g3 = await call("GET", "/accounts/acct-uid-1", { token: ES_ACCT2, e: AENV });
  statusIs("GET /accounts/:uid other user 403", g3, 403);
  ok("GET /accounts/:uid other code", g3.data.error === "forbidden", g3.data);
  statusIs("GET /accounts/:uid missing 404", await call("GET", "/accounts/no-such-uid", { token: ES_DEV, e: AENV }), 404);
  statusIs("GET /accounts/:uid missing self 404", await call("GET", "/accounts/acct-none-uid", { token: ES_ACCT_NONE, e: AENV }), 404);
  statusIs("GET /accounts/:uid invalid uid 400", await call("GET", "/accounts/" + "a".repeat(129), { token: ES_DEV, e: AENV }), 400);
  statusIs("GET /accounts/:uid reserved uid 400", await call("GET", "/accounts/__bad__", { token: ES_DEV, e: AENV }), 400);
  statusIs("POST /accounts/:uid 405", await call("POST", "/accounts/acct-uid-1", { token: ES_DEV, body: {}, e: AENV }), 405);
  statusIs("GET /accounts/:uid no DB 503", await call("GET", "/accounts/acct-uid-1", { token: ES_ACCT1, e: makeEnv({ DB: null }) }), 503);

  // 一覧（開発者だけ）
  statusIs("GET /accounts non-dev 403", await call("GET", "/accounts", { token: ES_ACCT1, e: AENV }), 403);
  ok("GET /accounts non-dev code", (await call("GET", "/accounts", { token: ES_ACCT1, e: AENV })).data.error === "not-developer");
  const all = await call("GET", "/accounts?limit=200", { token: ES_DEV, e: AENV });
  statusIs("GET /accounts developer 200", all, 200);
  const allUids = all.data.accounts.map((a) => a.uid);
  ok("GET /accounts includes seeded accounts", allUids.includes("acct-uid-1") && allUids.includes("acct-uid-2") && allUids.includes("acct-new-uid") && allUids.includes("dev-es-uid") && allUids.includes("acct-new2-uid"), allUids);
  ok("GET /accounts excludes deleted", !allUids.includes("acct-del-uid"), allUids);
  ok("GET /accounts ordered created_at desc", all.data.accounts.every((a, i, arr) => i === 0 || arr[i - 1].createdAt > a.createdAt || (arr[i - 1].createdAt === a.createdAt && arr[i - 1].uid < a.uid)), all.data.accounts.map((a) => [a.uid, a.createdAt]));
  ok("GET /accounts full page has no cursor", all.data.nextBefore === null && all.data.nextBeforeUid === null, all.data);

  const page1 = await call("GET", "/accounts?limit=2", { token: ES_DEV, e: AENV });
  ok("GET /accounts limit 2", page1.status === 200 && page1.data.accounts.length === 2 && typeof page1.data.nextBefore === "number" && typeof page1.data.nextBeforeUid === "string", page1.data);
  ok("GET /accounts page1 matches head", page1.data.accounts[0].uid === allUids[0] && page1.data.accounts[1].uid === allUids[1], page1.data.accounts.map((a) => a.uid));
  const page2 = await call("GET", `/accounts?limit=2&before=${page1.data.nextBefore}&beforeUid=${encodeURIComponent(page1.data.nextBeforeUid)}`, { token: ES_DEV, e: AENV });
  ok("GET /accounts page2 continues", page2.status === 200 && page2.data.accounts.length === 2 && page2.data.accounts[0].uid === allUids[2] && page2.data.accounts[1].uid === allUids[3], page2.data.accounts.map((a) => a.uid));
  const page3 = await call("GET", `/accounts?limit=2&before=${page2.data.nextBefore}&beforeUid=${encodeURIComponent(page2.data.nextBeforeUid)}`, { token: ES_DEV, e: AENV });
  ok("GET /accounts page3 ends", page3.status === 200 && page3.data.accounts.length === allUids.length - 4 && page3.data.nextBefore === null, page3.data);
  const pageBeforeOnly = await call("GET", `/accounts?before=${page1.data.nextBefore}`, { token: ES_DEV, e: AENV });
  ok("GET /accounts before only", pageBeforeOnly.status === 200 && pageBeforeOnly.data.accounts.every((a) => a.createdAt < page1.data.nextBefore) && !pageBeforeOnly.data.accounts.some((a) => a.uid === allUids[0]), pageBeforeOnly.data.accounts.map((a) => a.uid));
  for (const q of ["?limit=0", "?limit=201", "?limit=abc", "?before=abc", "?beforeUid=acct-uid-1", "?before=123&beforeUid=bad%2Fuid"]) {
    statusIs(`GET /accounts${q} 400`, await call("GET", `/accounts${q}`, { token: ES_DEV, e: AENV }), 400);
  }
  statusIs("GET /accounts no DB 503", await call("GET", "/accounts", { token: ES_DEV, e: makeEnv({ DB: null }) }), 503);
  statusIs("PUT /accounts 405", await call("PUT", "/accounts", { token: ES_DEV, body: {}, e: AENV }), 405);
}

// ---------- 17. Phase 4-B: hub_identities（internal のみ） ----------
{
  const KEY = "test-internal-key";
  const H = { "X-Internal-Key": KEY };
  const IENV = AENV;
  // キーなし・違い・未設定・DB なし
  statusIs("internal identity no key 403", await call("GET", "/internal/identities/id-uid-1", { e: IENV }), 403);
  statusIs("internal identity wrong key 403", await call("GET", "/internal/identities/id-uid-1", { headers: { "X-Internal-Key": "wrong" }, e: IENV }), 403);
  statusIs("internal identity key unset 503", await call("GET", "/internal/identities/id-uid-1", { headers: H, e: makeEnv({ DB: adb, INTERNAL_KEY: "" }) }), 503);
  statusIs("internal identity list no key 403", await call("GET", "/internal/identities?email=a%40example.com", { e: IENV }), 403);
  statusIs("internal identity put no key 403", await call("PUT", "/internal/identities/id-uid-1", { body: { email: "a@example.com" }, e: IENV }), 403);
  statusIs("internal identity delete no key 403", await call("DELETE", "/internal/identities/id-uid-1", { e: IENV }), 403);
  statusIs("internal account no key 403", await call("GET", "/internal/accounts/acct-uid-1", { e: IENV }), 403);
  statusIs("internal identity no DB 503", await call("GET", "/internal/identities/id-uid-1", { headers: H, e: makeEnv({ DB: null }) }), 503);
  statusIs("internal account no DB 503", await call("GET", "/internal/accounts/acct-uid-1", { headers: H, e: makeEnv({ DB: null }) }), 503);

  // 作成（PUT）
  const pb = Date.now();
  const put1 = await call("PUT", "/internal/identities/id-uid-1", { headers: H, body: { kind: "hub_id", email: "HubID@Example.com", emailVerified: true, accountUid: "acct-uid-1", status: "active", createdAt: now - 5000, lastSignInAt: now - 4000 }, e: IENV });
  statusIs("PUT identity create 201", put1, 201);
  ok("PUT identity created flag", put1.data.created === true, put1.data);
  const id1 = put1.data.identity;
  ok("PUT identity fields", id1.identityUid === "id-uid-1" && id1.accountUid === "acct-uid-1" && id1.kind === "hub_id" && id1.email === "hubid@example.com" && id1.emailVerified === true && id1.status === "active" && id1.createdAt === now - 5000 && id1.lastSignInAt === now - 4000, id1);
  ok("PUT identity updatedAt server time", id1.updatedAt >= pb && id1.updatedAt <= Date.now(), id1.updatedAt);
  const irow = adb.raw.prepare("SELECT * FROM hub_identities WHERE identity_uid = 'id-uid-1'").get();
  ok("PUT identity row stored", irow && irow.email === "hubid@example.com" && irow.email_verified === 1 && irow.account_uid === "acct-uid-1", irow);

  const get1 = await call("GET", "/internal/identities/id-uid-1", { headers: H, e: IENV });
  statusIs("GET identity 200", get1, 200);
  ok("GET identity body", get1.data.identityUid === "id-uid-1" && get1.data.identity.accountUid === "acct-uid-1" && get1.data.identity.emailVerified === true, get1.data);
  const getMissing = await call("GET", "/internal/identities/id-missing", { headers: H, e: IENV });
  ok("GET identity missing → null", getMissing.status === 200 && getMissing.data.identity === null && getMissing.data.identityUid === "id-missing", getMissing.data);
  statusIs("GET identity invalid uid 400", await call("GET", "/internal/identities/" + "a".repeat(129), { headers: H, e: IENV }), 400);
  statusIs("GET identity reserved uid 400", await call("GET", "/internal/identities/__bad__", { headers: H, e: IENV }), 400);

  // 更新（PUT 既存）: createdAt 省略なら今の値を残す・updatedAt はサーバ時刻・lastSignInAt 省略なら null
  await new Promise((r) => setTimeout(r, 5));
  const put2 = await call("PUT", "/internal/identities/id-uid-1", { headers: H, body: { kind: "hub_id", email: "hubid@example.com", emailVerified: true, accountUid: "acct-uid-2", lastSignInAt: now - 100 }, e: IENV });
  statusIs("PUT identity update 200", put2, 200);
  ok("PUT identity update created false", put2.data.created === false, put2.data);
  const id2 = put2.data.identity;
  ok("PUT identity update fields", id2.accountUid === "acct-uid-2" && id2.createdAt === now - 5000 && id2.lastSignInAt === now - 100 && id2.updatedAt >= id1.updatedAt, id2);

  // 既定値（kind=hub_id・emailVerified=false・status=active・createdAt=now・lastSignInAt=null）
  const cb = Date.now();
  const put3 = await call("PUT", "/internal/identities/id-uid-2", { headers: H, body: { email: "hubid@example.com", accountUid: null }, e: IENV });
  statusIs("PUT identity defaults 201", put3, 201);
  const id3 = put3.data.identity;
  ok("PUT identity defaults applied", id3.kind === "hub_id" && id3.emailVerified === false && id3.status === "active" && id3.accountUid === null && id3.lastSignInAt === null && id3.createdAt >= cb && id3.createdAt <= Date.now(), id3);
  const put4 = await call("PUT", "/internal/identities/id-uid-3", { headers: H, body: { email: "other@example.com" }, e: IENV });
  statusIs("PUT identity email only 201", put4, 201);

  // email で引く（hub-id の findMatchingAccountUid 用）
  const list1 = await call("GET", "/internal/identities?email=HUBID%40Example.com", { headers: H, e: IENV });
  statusIs("GET identities by email 200", list1, 200);
  ok("GET identities by email results", list1.data.identities.length === 2 && list1.data.identities.map((x) => x.identityUid).join(",") === "id-uid-1,id-uid-2", list1.data.identities.map((x) => x.identityUid));
  ok("GET identities by email has accountUid", list1.data.identities[0].accountUid === "acct-uid-2" && list1.data.identities[1].accountUid === null, list1.data.identities);
  const list2 = await call("GET", "/internal/identities?email=other%40example.com", { headers: H, e: IENV });
  ok("GET identities by email one", list2.status === 200 && list2.data.identities.length === 1 && list2.data.identities[0].identityUid === "id-uid-3", list2.data);
  const list3 = await call("GET", "/internal/identities?email=hubid%40example.com&limit=1", { headers: H, e: IENV });
  ok("GET identities limit 1", list3.status === 200 && list3.data.identities.length === 1, list3.data);
  for (const q of ["", "?email=", "?email=a%40b", "?email=hubid%40example.com&limit=0", "?email=hubid%40example.com&limit=51", "?email=hubid%40example.com&limit=abc"]) {
    statusIs(`GET /internal/identities${q} 400`, await call("GET", `/internal/identities${q}`, { headers: H, e: IENV }), 400);
  }

  // PUT の検証
  const base = { email: "valid@example.com" };
  for (const [label, over, code] of [
    ["bad email", { email: "a@b" }, "invalid-email"],
    ["missing email", { email: undefined }, "invalid-email"],
    ["email too long", { email: "a".repeat(250) + "@example.com" }, "invalid-email"],
    ["bad kind", { ...base, kind: "of8" }, "invalid-kind"],
    ["kind not string", { ...base, kind: 1 }, "invalid-kind"],
    ["emailVerified not bool", { ...base, emailVerified: "yes" }, "invalid-email-verified"],
    ["accountUid with slash", { ...base, accountUid: "a/b" }, "invalid-account-uid"],
    ["accountUid dotdot", { ...base, accountUid: ".." }, "invalid-account-uid"],
    ["accountUid not string", { ...base, accountUid: 5 }, "invalid-account-uid"],
    ["bad status", { ...base, status: "banned" }, "invalid-status"],
    ["createdAt negative", { ...base, createdAt: -1 }, "invalid-created-at"],
    ["createdAt float", { ...base, createdAt: 1.5 }, "invalid-created-at"],
    ["createdAt string", { ...base, createdAt: "2026-01-01" }, "invalid-created-at"],
    ["lastSignInAt string", { ...base, lastSignInAt: "x" }, "invalid-last-sign-in-at"],
    ["updatedAt from client", { ...base, updatedAt: 123 }, "invalid-field"],
    ["identityUid from client", { ...base, identityUid: "x" }, "invalid-field"]
  ]) {
    const r = await call("PUT", "/internal/identities/id-bad", { headers: H, body: over, e: IENV });
    statusIs(`PUT identity ${label} 400`, r, 400);
    ok(`PUT identity ${label} code`, r.data.error === code, r.data);
  }
  ok("PUT identity invalid does not create", adb.raw.prepare("SELECT COUNT(*) AS n FROM hub_identities WHERE identity_uid = 'id-bad'").get().n === 0);
  statusIs("PUT identity invalid uid 400", await call("PUT", "/internal/identities/" + "a".repeat(129), { headers: H, body: { email: "ok@example.com" }, e: IENV }), 400);
  statusIs("PUT identity bad JSON 400", await call("PUT", "/internal/identities/id-uid-3", { headers: H, body: "{oops", e: IENV }), 400);

  // 削除
  statusIs("DELETE identity invalid uid 400", await call("DELETE", "/internal/identities/" + "a".repeat(129), { headers: H, e: IENV }), 400);
  const del1 = await call("DELETE", "/internal/identities/id-uid-3", { headers: H, e: IENV });
  statusIs("DELETE identity 200", del1, 200);
  ok("DELETE identity ok body", del1.data.ok === true, del1.data);
  ok("DELETE identity row gone", adb.raw.prepare("SELECT COUNT(*) AS n FROM hub_identities WHERE identity_uid = 'id-uid-3'").get().n === 0);
  statusIs("DELETE identity missing 404", await call("DELETE", "/internal/identities/id-uid-3", { headers: H, e: IENV }), 404);
  statusIs("PATCH identity 405", await call("PATCH", "/internal/identities/id-uid-1", { headers: H, body: {}, e: IENV }), 405);
  statusIs("POST /internal/identities 405", await call("POST", "/internal/identities", { headers: H, body: {}, e: IENV }), 405);

  // accounts 本体を内部から読む（hub-id の docExists・sso の services の置き換え用）
  const ia = await call("GET", "/internal/accounts/acct-uid-1", { headers: H, e: IENV });
  statusIs("GET /internal/accounts/:uid 200", ia, 200);
  ok("internal account body", ia.data.uid === "acct-uid-1" && ia.data.account.uid === "acct-uid-1" && ia.data.account.services && ia.data.account.services.malu && ia.data.account.services.malu.connectedAt === now - 50000, ia.data);
  const iaNone = await call("GET", "/internal/accounts/no-such-uid", { headers: H, e: IENV });
  ok("internal account missing → null", iaNone.status === 200 && iaNone.data.account === null && iaNone.data.uid === "no-such-uid", iaNone.data);
  statusIs("internal account invalid uid 400", await call("GET", "/internal/accounts/" + "a".repeat(129), { headers: H, e: IENV }), 400);
  statusIs("POST /internal/accounts/:uid 405", await call("POST", "/internal/accounts/acct-uid-1", { headers: H, body: {}, e: IENV }), 405);
}

// ---------- 18. Phase 4-B: CORS・セキュリティヘッダー・メソッド ----------
{
  const pre = await call("OPTIONS", "/me/account", { origin: "https://account.sk-hub.jp", headers: { "Access-Control-Request-Method": "PATCH" }, e: AENV });
  statusIs("preflight /me/account 204", pre, 204);
  const methods = pre.headers.get("access-control-allow-methods") || "";
  ok("preflight allows PATCH/PUT/DELETE", /PATCH/.test(methods) && /PUT/.test(methods) && /DELETE/.test(methods) && /GET/.test(methods) && /POST/.test(methods), methods);
  ok("preflight /me/account ACAO", pre.headers.get("access-control-allow-origin") === "https://account.sk-hub.jp");
  securityHeaders("preflight /me/account", pre);
  const r401 = await call("GET", "/me/account", { e: AENV });
  securityHeaders("GET /me/account 401", r401);
  const r403 = await call("GET", "/internal/identities/id-uid-1", { e: AENV });
  statusIs("internal identity no key 403 (again)", r403, 403);
  securityHeaders("internal identity 403", r403);
  // 許可された Origin のブラウザからの書き込みには ACAO が付く
  const wr = await call("PATCH", "/me/account", { token: ES_ACCT2, body: { region: "jp" }, e: AENV, origin: "https://sk-hub.jp" });
  ok("PATCH ACAO sk-hub.jp", wr.status === 200 && wr.headers.get("access-control-allow-origin") === "https://sk-hub.jp", wr.status);
  // 許可外 Origin は 403（新経路でも同じ）
  statusIs("PATCH /me/account disallowed origin 403", await call("PATCH", "/me/account", { token: ES_ACCT2, body: { region: "jp" }, e: AENV, origin: "https://evil.example" }), 403);
}

// ---------- 19. レビュー High #3: DELETE /me/account の一括削除（本人のデータ・共有の切り離し・残すもの） ----------
{
  const run = (sql, ...p) => adb.raw.prepare(sql).run(...p.map(norm));
  const n = (table, where, ...p) => adb.raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...p.map(norm)).n;
  const D = "acct-cascade-uid";
  const OTHER = "keep-uid-1";
  const t = now;

  // 本人（D）と、残ることを確かめる別の人（OTHER）のアカウント
  run("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at, services_json) VALUES (?,?,?,?,?)",
    D, "2026-10-14", t - 5000, t - 9000, JSON.stringify({ malu: { connectedAt: t }, nagi: { connectedAt: t }, toolbox: { connectedAt: t }, study: { connectedAt: t } }));
  run("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at) VALUES (?,?,?,?)", OTHER, "2026-10-14", t - 4000, t - 8000);

  // 本人だけのデータ（削除されるはず）＋ 別の人・共有の対照（残るはず）
  run("INSERT INTO notices (uid, notice_id, kind, title, body, contact_id, created_at) VALUES (?,?,?,?,?,?,?)", D, "casc-n1", "info", "削除されるお知らせ", "本文", null, t - 1000);
  run("INSERT INTO malu_words (uid, word_id, word, dictionary, note, added_at) VALUES (?,?,?,?,?,?)", D, "w1", "単語1", "d", null, t);
  run("INSERT INTO malu_words (uid, word_id, word, dictionary, note, added_at) VALUES (?,?,?,?,?,?)", D, "w2", "単語2", "d", "メモ", t);
  run("INSERT INTO malu_words (uid, word_id, word, dictionary, note, added_at) VALUES (?,?,?,?,?,?)", OTHER, "w1", "残す単語", "d", null, t);
  run("INSERT INTO malu_history (uid, items_json, cleared_at, updated_at) VALUES (?,?,?,?)", D, "[]", t, t);
  run("INSERT INTO nagi_data (uid, sessions_json, goal, goal_updated_at, updated_at) VALUES (?,?,?,?,?)", D, "[]", 0, 0, t);
  run("INSERT INTO study_records (uid, ctx, progress, days, tests, updated_at) VALUES (?,?,?,?,?,?)", D, "admin", "{}", "{}", "[]", t);
  run("INSERT INTO study_records (uid, ctx, progress, days, tests, updated_at) VALUES (?,?,?,?,?,?)", D, "casc-cls", "{}", "{}", "[]", t);
  run("INSERT INTO study_records (uid, ctx, progress, days, tests, updated_at) VALUES (?,?,?,?,?,?)", OTHER, "admin", "{}", "{}", "[]", t);
  run("INSERT INTO study_class_links (uid, class_id, name, teacher_name, profile_id, profile_name, joined_at) VALUES (?,?,?,?,?,?,?)", D, "casc-cls", "C", "T", "casc-prof-1", "P", t);
  run("INSERT INTO study_class_links (uid, class_id, name, teacher_name, joined_at) VALUES (?,?,?,?,?)", OTHER, "casc-cls", "C", "T", t);
  run("INSERT INTO study_staff_links (uid, school_id, school_name, joined_at) VALUES (?,?,?,?)", D, "casc-school", "消す人の学校", t);
  run("INSERT INTO study_staff_links (uid, school_id, school_name, joined_at) VALUES (?,?,?,?)", OTHER, "casc-school", "消す人の学校", t);
  run("INSERT INTO study_org_links (uid, school_id, person_id, role, teacher_pid, student_pid, code, joined_at) VALUES (?,?,?,?,?,?,?,?)", D, "casc-school", "casc-person-1", "student", null, "casc-person-1", "ABC123", t);
  run("INSERT INTO study_org_links (uid, school_id, person_id, role, teacher_pid, student_pid, code, joined_at) VALUES (?,?,?,?,?,?,?,?)", OTHER, "casc-school", "casc-person-2", "student", null, "casc-person-2", "ABC124", t);
  run("INSERT INTO toolbox_docs (uid, doc_id, v, k, z, iv, data, updated_at) VALUES (?,?,?,?,?,?,?,?)", D, "memo", 1, "0123456789abcdef", 0, new Uint8Array([1, 2]), new Uint8Array([3, 4]), t);
  run("INSERT INTO toolbox_docs (uid, doc_id, v, k, z, iv, data, updated_at) VALUES (?,?,?,?,?,?,?,?)", OTHER, "memo", 1, "0123456789abcdef", 0, new Uint8Array([1]), new Uint8Array([2]), t);
  run("INSERT INTO toolbox_keys (uid, v, id, salt, iter, iv, check_hash, created_at) VALUES (?,?,?,?,?,?,?,?)", D, 1, "0123456789abcdef", new Uint8Array([1]), 1000, new Uint8Array([2]), new Uint8Array([3]), t);
  run("INSERT INTO study_teacher_apps (uid, name, org, purpose, status, created_at) VALUES (?,?,?,?,?,?)", D, "消す先生", "", "", "pending", t);
  run("INSERT INTO study_teachers (uid, name, org, approved_at, approved_by) VALUES (?,?,?,?,?)", D, "消す先生", "", t, "dev-uid-1");
  run("INSERT INTO study_content_editors (uid, name, granted_at, granted_by) VALUES (?,?,?,?)", D, "消す編集者", t, "dev-uid-1");
  run("INSERT INTO study_admins (uid, name, org, code, created_at) VALUES (?,?,?,?,?)", D, "消す管理者", "", null, t);
  run("INSERT INTO study_sk_drafts (doc_id, kind, ref, deleted, json, title, author, author_name, status, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)", "set__casc", "set", "casc", 0, "{}", "下書き", D, "消す編集者", "pending", t);
  run("INSERT INTO study_staff_codes (code, role, school_id, school_name, name, owner_uid, claimed_by, claimed_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)", "SC0001", "admin", null, null, "使ったコード", OTHER, D, t, t);
  run("INSERT INTO study_staff_codes (code, role, school_id, school_name, name, owner_uid, claimed_by, claimed_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)", "SC0002", "admin", null, null, "未使用のコード", D, null, null, t);
  run("INSERT INTO study_staff_codes (code, role, school_id, school_name, name, owner_uid, claimed_by, claimed_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)", "SC0003", "admin", null, null, "他人が使ったコード", D, OTHER, t, t);
  run("INSERT INTO study_staff_codes (code, role, school_id, school_name, name, owner_uid, claimed_by, claimed_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)", "SC0004", "admin", null, null, "他人のコード", OTHER, OTHER, t, t);
  run("INSERT INTO windows_logons (code, pc_uid, pc_name, purpose, status, uid, created_at) VALUES (?,?,?,?,?,?,?)", "WXYZ2345", "pc-1", "PC1", "signin", "approved", D, t);
  run("INSERT INTO windows_logons (code, pc_uid, pc_name, purpose, status, uid, created_at) VALUES (?,?,?,?,?,?,?)", "WXYZ2346", "pc-2", "PC2", "signin", "approved", OTHER, t);
  run("INSERT INTO hub_entitlements (uid, plans_json, flags_json, updated_at) VALUES (?,?,?,?)", D, JSON.stringify({ plus: true }), null, t);
  run("INSERT INTO hub_entitlements (uid, plans_json, flags_json, updated_at) VALUES (?,?,?,?)", OTHER, "{}", null, t);
  run("INSERT INTO contacts (contact_id, kind, product, message, email, support_id, user_agent, language, status, uid, via, created_at, expire_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", "casc-contact", "bug", "hub", "消してほしいお問い合わせ", "cascade@example.com", "", "", "", "new", D, null, t, t + 86400000);
  run("INSERT INTO contacts (contact_id, kind, product, message, email, support_id, user_agent, language, status, uid, via, created_at, expire_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", "keep-contact", "bug", "hub", "残すお問い合わせ", "other@example.com", "", "", "", "new", OTHER, null, t, t + 86400000);

  // 共有データ（学校・クラス・参加コード・名簿・提出物）: 行は残し、名簿とプロファイルの結びつけだけ外す
  run("INSERT INTO study_schools (school_id, owner_uid, name, created_at, updated_at) VALUES (?,?,?,?,?)", "casc-school", D, "消す人の学校", t, t);
  run("INSERT INTO study_classes (class_id, owner_uid, name, teacher_name, school_id, school_name, org_model, join_code, open, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)", "casc-cls", D, "消す人のクラス", "T", "casc-school", "消す人の学校", 0, null, 1, t, t);
  run("INSERT INTO study_join_codes (code, owner_uid, class_id, class_name, teacher_name, profile_id, profile_name, school_id, person_id, person_name, role, school_name, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", "CJ1234", D, "casc-cls", "消す人のクラス", "T", null, null, null, null, null, null, null, t);
  run("INSERT INTO study_people (school_id, person_id, name, role, status, note, claimed_by, claimed_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)", "casc-school", "casc-person-1", "消す生徒", "student", "active", "", D, t, t, t);
  run("INSERT INTO study_people (school_id, person_id, name, role, status, note, claimed_by, claimed_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)", "casc-school", "casc-person-2", "残す生徒", "student", "active", "", OTHER, t, t, t);
  run("INSERT INTO study_people_codes (school_id, person_id, code, updated_at) VALUES (?,?,?,?)", "casc-school", "casc-person-1", "PC1234", t);
  run("INSERT INTO study_school_staff (school_id, uid, name, code, joined_at) VALUES (?,?,?,?,?)", "casc-school", D, "消す先生", "", t);
  run("INSERT INTO study_school_staff (school_id, uid, name, code, joined_at) VALUES (?,?,?,?,?)", "casc-school", OTHER, "残す先生", "", t);
  run("INSERT INTO study_class_profiles (class_id, profile_id, name, code, claimed_by, claimed_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)", "casc-cls", "casc-prof-1", "消すプロファイル", "PF1234", D, t, t, t);
  run("INSERT INTO study_class_profiles (class_id, profile_id, name, code, claimed_by, claimed_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)", "casc-cls", "casc-prof-2", "残すプロファイル", "PF5678", OTHER, t, t, t);
  run("INSERT INTO study_class_members (class_id, uid, name, code, profile_id, joined_at) VALUES (?,?,?,?,?,?)", "casc-cls", D, "消すプロファイル", "PF1234", "casc-prof-1", t);
  run("INSERT INTO study_class_members (class_id, uid, name, code, profile_id, joined_at) VALUES (?,?,?,?,?,?)", "casc-cls", OTHER, "残すプロファイル", "PF5678", "casc-prof-2", t);
  run("INSERT INTO study_submissions (class_id, aid, sid, name, data, submitted_at, updated_at) VALUES (?,?,?,?,?,?,?)", "casc-cls", "aid-1", "casc-person-1", "消す生徒", "", t, t);

  // 時間割・管理グループ（自分の管理グループだけ消し、ほかの人のグループは抜けるだけ）
  run("INSERT INTO timetables (tid, title, json, owner_uid, updated_at) VALUES (?,?,?,?,?)", "tt-casc", "時間割", "{}", OTHER, t);
  run("INSERT INTO timetable_joins (tid, uid, email, name, photo, color, code, joined_at) VALUES (?,?,?,?,?,?,?,?)", "tt-casc", D, "cascade@example.com", "消す人", "", "", "", t);
  run("INSERT INTO timetable_joins (tid, uid, email, name, photo, color, code, joined_at) VALUES (?,?,?,?,?,?,?,?)", "tt-casc", OTHER, "other@example.com", "残す人", "", "", "", t);
  run("INSERT INTO timetable_invites (code, tid, title, owner_uid, expires_at, created_at) VALUES (?,?,?,?,?,?)", "CASCINV1", "tt-casc", "時間割", D, t + 86400000, t);
  run("INSERT INTO timetable_invites (code, tid, title, owner_uid, expires_at, created_at) VALUES (?,?,?,?,?,?)", "KEEPINV1", "tt-casc", "時間割", OTHER, t + 86400000, t);
  run("INSERT INTO timetable_inbox (email, tids_json, join_code, updated_at) VALUES (?,?,?,?)", "cascade@example.com", JSON.stringify(["tt-casc"]), null, t);
  run("INSERT INTO timetable_inbox (email, tids_json, join_code, updated_at) VALUES (?,?,?,?)", "other@example.com", "[]", null, t);
  run("INSERT INTO teams (team_id, owner_uid, created_at) VALUES (?,?,?)", D, D, t);
  run("INSERT INTO teams (team_id, owner_uid, created_at) VALUES (?,?,?)", "team-keep", OTHER, t);
  run("INSERT INTO team_members (team_id, uid, email, name, joined_at) VALUES (?,?,?,?,?)", D, D, "cascade@example.com", "消す人", t);
  run("INSERT INTO team_members (team_id, uid, email, name, joined_at) VALUES (?,?,?,?,?)", "team-keep", OTHER, "other@example.com", "残す人", t);
  run("INSERT INTO team_members (team_id, uid, email, name, joined_at) VALUES (?,?,?,?,?)", "team-keep", D, "cascade@example.com", "消す人", t);
  run("INSERT INTO team_backups (team_id, device_id, device_name, settings_json, saved_at) VALUES (?,?,?,?,?)", D, "dev-d", "端末D", "{}", t);
  run("INSERT INTO team_backups (team_id, device_id, device_name, settings_json, saved_at) VALUES (?,?,?,?,?)", "team-keep", "dev-k", "端末K", "{}", t);
  run("INSERT INTO team_invites (code, team_id, created_at, expires_at) VALUES (?,?,?,?)", "ABCDEFGH", D, t, t + 3600000);
  run("INSERT INTO pairing_codes (code, owner_uid, created_by, mode, created_at, expires_at) VALUES (?,?,?,?,?,?)", "ABCDEFGJ", D, D, "managed", t, t + 3600000);
  run("INSERT INTO devices (device_id, owner_uid, pairing_code, name, paired_at, mode, settings_json, settings_rev) VALUES (?,?,?,?,?,?,?,?)", "device-d", D, "ABCDEFGJ", "端末", t, "managed", "{}", 0);
  run("INSERT INTO requests (request_id, owner_uid, device_id, device_name, url, domain, category, message, status, kind, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)", "req-d-1", D, "device-d", "端末", "", "", "", "リクエスト", "pending", null, t);

  // 監査・請求・SK Hub ID の対応表・順番待ちは残す
  run("INSERT INTO admin_logs (log_id, action, target, detail, uid, created_at, expire_at) VALUES (?,?,?,?,?,?,?)", "casc-log", "delete.test", "", "", D, t, t + 86400000);
  run("INSERT INTO hub_subscriptions (subscription_id, owner_id, plan, status, updated_at) VALUES (?,?,?,?,?)", "casc-sub", D, "plus", "active", t);
  run("INSERT INTO hub_billing_events (event_id, type, livemode, received_at, uid, subscription_id) VALUES (?,?,?,?,?,?)", "casc-evt", "invoice.paid", 1, t, D, "casc-sub");
  run("INSERT INTO hub_identities (identity_uid, account_uid, kind, email, email_verified, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)", "id-casc", D, "hub_id", "cascade@example.com", 1, "active", t, t);
  run("INSERT INTO hub_waitlist (entry_id, product, email, created_at) VALUES (?,?,?,?)", "study__cascade@example.com", "study", "cascade@example.com", t);

  // 1 回の batch で全部消す（D1 の batch は 1 トランザクション。文数・1 文のバインド数を記録）
  const stat = { batches: 0, batchSizes: [], maxBind: 0 };
  const wdb = {
    raw: adb.raw,
    prepare(sql) {
      const st = adb.prepare(sql);
      const origBind = st.bind.bind(st);
      st.bind = (...params) => { stat.maxBind = Math.max(stat.maxBind, params.length); return origBind(...params); };
      return st;
    },
    async batch(stmts) { stat.batches++; stat.batchSizes.push(stmts.length); return adb.batch(stmts); }
  };
  const ES_CASCADE = await esTok(D, { email: "cascade@example.com" });
  const del = await call("DELETE", "/me/account", { token: ES_CASCADE, e: makeEnv({ DB: wdb }) });
  statusIs("DELETE /me/account cascade 200", del, 200);
  ok("cascade ok body", del.data.ok === true, del.data);
  ok("cascade is one batch", stat.batches === 1 && stat.batchSizes[0] >= 30, stat);
  ok("cascade max bind <= 100", stat.maxBind <= 100, stat.maxBind);

  // 消えるもの（本人だけのデータ）
  ok("cascade accounts gone", n("accounts", "uid = ?", D) === 0);
  ok("cascade notices gone", n("notices", "uid = ?", D) === 0);
  ok("cascade malu_words gone", n("malu_words", "uid = ?", D) === 0);
  ok("cascade malu_history gone", n("malu_history", "uid = ?", D) === 0);
  ok("cascade nagi_data gone", n("nagi_data", "uid = ?", D) === 0);
  ok("cascade study_records gone", n("study_records", "uid = ?", D) === 0);
  ok("cascade study_class_links gone", n("study_class_links", "uid = ?", D) === 0);
  ok("cascade study_staff_links gone", n("study_staff_links", "uid = ?", D) === 0);
  ok("cascade study_org_links gone", n("study_org_links", "uid = ?", D) === 0);
  ok("cascade toolbox_docs gone", n("toolbox_docs", "uid = ?", D) === 0);
  ok("cascade toolbox_keys gone", n("toolbox_keys", "uid = ?", D) === 0);
  ok("cascade study_teacher_apps gone", n("study_teacher_apps", "uid = ?", D) === 0);
  ok("cascade study_teachers gone", n("study_teachers", "uid = ?", D) === 0);
  ok("cascade study_content_editors gone", n("study_content_editors", "uid = ?", D) === 0);
  ok("cascade study_admins gone", n("study_admins", "uid = ?", D) === 0);
  ok("cascade study_sk_drafts gone", n("study_sk_drafts", "author = ?", D) === 0);
  ok("cascade study_class_members gone", n("study_class_members", "uid = ?", D) === 0);
  ok("cascade study_school_staff gone", n("study_school_staff", "uid = ?", D) === 0);
  ok("cascade staff codes: mine claimed + my unused gone, other-claimed kept", n("study_staff_codes", "code IN ('SC0001','SC0002')") === 0 && n("study_staff_codes", "code IN ('SC0003','SC0004')") === 2);
  ok("cascade timetable_joins gone", n("timetable_joins", "uid = ?", D) === 0);
  ok("cascade timetable_invites gone", n("timetable_invites", "owner_uid = ?", D) === 0);
  ok("cascade timetable_inbox gone (verified email)", n("timetable_inbox", "email = ?", "cascade@example.com") === 0);
  ok("cascade own team gone", n("teams", "team_id = ?", D) === 0 && n("team_members", "team_id = ?", D) === 0 && n("team_backups", "team_id = ?", D) === 0 && n("team_invites", "team_id = ?", D) === 0);
  ok("cascade owned devices/requests/pairing gone", n("devices", "owner_uid = ?", D) === 0 && n("requests", "owner_uid = ?", D) === 0 && n("pairing_codes", "owner_uid = ?", D) === 0);
  ok("cascade left other team", n("team_members", "uid = ?", D) === 0 && n("team_members", "team_id = 'team-keep' AND uid = ?", OTHER) === 1);
  ok("cascade windows_logons gone", n("windows_logons", "uid = ?", D) === 0);
  ok("cascade hub_entitlements gone", n("hub_entitlements", "uid = ?", D) === 0);
  ok("cascade contacts gone", n("contacts", "uid = ?", D) === 0);

  // 共有の行は残し、本人への結びつけだけ外す
  const p1 = adb.raw.prepare("SELECT name, claimed_by, claimed_at FROM study_people WHERE school_id = 'casc-school' AND person_id = 'casc-person-1'").get();
  ok("roster person kept and unlinked", p1 && p1.name === "消す生徒" && p1.claimed_by === null && p1.claimed_at === null, p1);
  const pr1 = adb.raw.prepare("SELECT name, claimed_by, claimed_at FROM study_class_profiles WHERE class_id = 'casc-cls' AND profile_id = 'casc-prof-1'").get();
  ok("class profile kept and unlinked", pr1 && pr1.name === "消すプロファイル" && pr1.claimed_by === null && pr1.claimed_at === null, pr1);
  ok("shared school/class/join code/roster code/submission kept", n("study_schools", "school_id = 'casc-school'") === 1 && n("study_classes", "class_id = 'casc-cls'") === 1 && n("study_join_codes", "code = 'CJ1234'") === 1 && n("study_people_codes", "person_id = 'casc-person-1'") === 1 && n("study_submissions", "class_id = 'casc-cls'") === 1);

  // 別の人・ほかの人だけのグループ・監査・請求・ID は残る
  ok("other roster person still claimed", adb.raw.prepare("SELECT claimed_by FROM study_people WHERE school_id = 'casc-school' AND person_id = 'casc-person-2'").get().claimed_by === OTHER);
  ok("other class profile still claimed", adb.raw.prepare("SELECT claimed_by FROM study_class_profiles WHERE class_id = 'casc-cls' AND profile_id = 'casc-prof-2'").get().claimed_by === OTHER);
  ok("other class member kept", n("study_class_members", "class_id = 'casc-cls' AND uid = ?", OTHER) === 1);
  ok("other school staff kept", n("study_school_staff", "uid = ?", OTHER) === 1);
  ok("other team and its data kept", n("teams", "team_id = 'team-keep'") === 1 && n("team_members", "team_id = 'team-keep' AND uid = ?", OTHER) === 1 && n("team_backups", "team_id = 'team-keep'") === 1);
  ok("timetable and other joins/invite/inbox kept", n("timetables", "tid = 'tt-casc'") === 1 && n("timetable_joins", "tid = 'tt-casc' AND uid = ?", OTHER) === 1 && n("timetable_invites", "code = 'KEEPINV1'") === 1 && n("timetable_inbox", "email = 'other@example.com'") === 1);
  ok("other user's personal rows kept", n("accounts", "uid = ?", OTHER) === 1 && n("malu_words", "uid = ?", OTHER) === 1 && n("study_records", "uid = ?", OTHER) === 1 && n("study_org_links", "uid = ?", OTHER) === 1 && n("study_class_links", "uid = ?", OTHER) === 1 && n("study_staff_links", "uid = ?", OTHER) === 1 && n("toolbox_docs", "uid = ?", OTHER) === 1 && n("hub_entitlements", "uid = ?", OTHER) === 1 && n("contacts", "uid = ?", OTHER) === 1 && n("windows_logons", "uid = ?", OTHER) === 1);
  ok("audit/billing/identity/waitlist rows kept", n("admin_logs", "log_id = 'casc-log'") === 1 && n("hub_subscriptions", "subscription_id = 'casc-sub'") === 1 && n("hub_billing_events", "event_id = 'casc-evt'") === 1 && n("hub_identities", "identity_uid = 'id-casc'") === 1 && n("hub_waitlist", "entry_id = 'study__cascade@example.com'") === 1);
  statusIs("DELETE /me/account repeat 404", await call("DELETE", "/me/account", { token: ES_CASCADE, e: AENV }), 404);

  // 途中で失敗したら 1 つも消えない（1 batch のロールバック。500 は既存のエラー処理と同じく server）
  const F = "acct-cascade-fail-uid";
  run("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at) VALUES (?,?,?,?)", F, "2026-10-14", t, t);
  run("INSERT INTO notices (uid, notice_id, kind, title, body, contact_id, created_at) VALUES (?,?,?,?,?,?,?)", F, "f-n1", "info", "残るお知らせ", "本文", null, t);
  run("INSERT INTO study_records (uid, ctx, progress, days, tests, updated_at) VALUES (?,?,?,?,?,?)", F, "admin", "{}", "{}", "[]", t);
  run("INSERT INTO malu_words (uid, word_id, word, dictionary, note, added_at) VALUES (?,?,?,?,?,?)", F, "w1", "残る単語", "d", null, t);
  const fdb = {
    raw: adb.raw,
    prepare: (sql) => adb.prepare(sql),
    batch(stmts) {
      const boom = { run: async () => { throw new Error("database is locked (test)"); } };
      return adb.batch([...stmts.slice(0, stmts.length - 1), boom]);
    }
  };
  const ES_CASCADE_FAIL = await esTok(F, { email: "cascadefail@example.com" });
  const origError = console.error;
  console.error = () => {};
  let failRes;
  try {
    failRes = await call("DELETE", "/me/account", { token: ES_CASCADE_FAIL, e: makeEnv({ DB: fdb }) });
  } finally {
    console.error = origError;
  }
  statusIs("DELETE /me/account mid-failure 500", failRes, 500);
  ok("mid-failure keeps account and personal rows", n("accounts", "uid = ?", F) === 1 && n("notices", "uid = ?", F) === 1 && n("study_records", "uid = ?", F) === 1 && n("malu_words", "uid = ?", F) === 1);
}

globalThis.fetch = originalFetch;
console.log(`\nALL PASSED (${passed} checks)`);
