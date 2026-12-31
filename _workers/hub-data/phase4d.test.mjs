// node --experimental-sqlite _workers/hub-data/phase4d.test.mjs
// hub-data Worker の単体テスト（Phase 4-D: 残りの API — Toolbox 暗号文同期・MALU・Nagi・時間割の配信・
// 管理グループ/端末/リクエスト/ペアリングコード・管理画面（ログ・お問い合わせ・招待・プラン・SK Share 等）・
// 決済の受け皿（内部 API））。
// ・Node 22（node:sqlite）の :memory: D1 シム・メモリ KV・使い捨てのテスト鍵だけで動く（外部通信なし・実在の秘密値なし）
// ・dual verify の JWKS は globalThis.fetch を差し替える（worker.test.mjs と同じ方式）
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import worker from "./src/worker.js";
import { signJwt, publicJwksList } from "../auth/src/jwt.js";
import { P4D_ROUTE_COUNT } from "./src/routes4d.js";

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
const USER_FB = signFirebase(fbPayload("user-uid-1", { email: "user@example.com" }, "github.com"));
const FORGED_FB = signFirebase(fbPayload("dev-uid-1", { email: "dev@example.com" }), { key: otherFbPrivateKey });
const EXPIRED_FB = signFirebase(fbPayload("dev-uid-1", { exp: Math.floor(Date.now() / 1000) - 100 }));
const ANON_FB = signFirebase(fbPayload("anon-uid", { email: "" }, "anonymous"));
const ES_DEV = await esTok("dev-es-uid", { email: "dev-es@example.com" });
const ES_USER = await esTok("user-uid-1", { email: "user@example.com", login_provider: "github" });
const ES_USER2 = await esTok("user-uid-2", { email: "user2@example.com" });
const ES_INVITED = await esTok("invited-uid", { email: "invited@example.com" });
const ES_NOBODY = await esTok("nobody-uid", { email: "nobody@example.com" });
const ES_HUBID_DEV = await esTok("dev-es-uid", { email: "dev-es@example.com", login_provider: "hub_id" });
const ES_MEMBER = await esTok("member-uid", { email: "member@example.com" });
const ES_COADMIN = await esTok("coadmin-uid", { email: "coadmin@example.com" });
const ES_NOSVC = await esTok("nosvc-uid", { email: "nosvc@example.com" });
const ES_NOACCT = await esTok("noacct-uid", { email: "noacct@example.com" });
const ES_REFRESH = await signJwt(authJwkEnv, esPayload("user-uid-1", { token_use: "refresh" }));
const ES_UNVERIFIED = await esTok("user-uid-2", { email: "user2@example.com", email_verified: false });
const ES_EXPIRED = await signJwt(authJwkEnv, esPayload("user-uid-1", {
  iat: Math.floor(Date.now() / 1000) - 100, exp: Math.floor(Date.now() / 1000) - 10
}));

// ---------- D1 シム（node:sqlite の :memory:） ----------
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
const limiter = {
  success: true, calls: [],
  async limit({ key }) { this.calls.push(key); return { success: this.success }; }
};
class MemoryKV {
  constructor(initial = {}) { this.map = new Map(Object.entries(initial)); }
  async get(key) { return this.map.has(key) ? this.map.get(key) : null; }
  async put(key, value) { this.map.set(key, String(value)); }
}

const PAGE_A = "a".repeat(64);
const PAGE_B = "b".repeat(64);
const PAGE_NEW = "e".repeat(64);
const DOC_A = "doc12345";
const SID = "11111111-1111-4111-8111-111111111111";
const now = Date.now();
const DAY = 86400000;

function seed(db) {
  const run = (sql, ...p) => db.raw.prepare(sql).run(...p.map(norm));
  run("INSERT INTO config_developers (id, uids_json) VALUES (1, ?)", JSON.stringify(["dev-uid-1", "dev-es-uid"]));
  const acct = (uid, services) => run(
    "INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at, services_json) VALUES (?, '2026-12-01', ?, ?, ?)",
    uid, now, now, services == null ? null : JSON.stringify(services)
  );
  acct("dev-uid-1", { toolbox: { connectedAt: now }, malu: { connectedAt: now, historySync: true }, nagi: { connectedAt: now } });
  acct("dev-es-uid", { toolbox: { connectedAt: now } });
  acct("user-uid-1", { toolbox: { connectedAt: now }, malu: { connectedAt: now, historySync: true }, nagi: { connectedAt: now } });
  acct("user-uid-2", { malu: { connectedAt: now } });
  acct("invited-uid", { malu: { connectedAt: now } });
  acct("member-uid", {});
  acct("nosvc-uid", null);

  // MALU・Nagi
  run("INSERT INTO malu_words (uid, word_id, word, dictionary, note, added_at) VALUES (?, ?, ?, ?, ?, ?)", "user-uid-1", "w1", "apple", "en", null, now);
  run("INSERT INTO malu_words (uid, word_id, word, dictionary, note, added_at) VALUES (?, ?, ?, ?, ?, ?)", "user-uid-1", "w2", "banana", "en", "note", now - 1000);
  run("INSERT INTO malu_history (uid, items_json, cleared_at, updated_at) VALUES (?, ?, ?, ?)",
    "user-uid-1", JSON.stringify([{ term: "apple", dictionaryKey: "en", timestamp: now - 500 }]), 0, now);
  run("INSERT INTO nagi_data (uid, sessions_json, goal, goal_updated_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    "user-uid-1", JSON.stringify([{ i: 1, s: now - 60000, m: 30 }]), 60, now - 60000, now);

  // 時間割
  run("INSERT INTO timetables (tid, title, json, owner_uid, updated_at) VALUES (?, ?, ?, ?, ?)", "tt1", "TT1", "{\"t\":1}", "dev-uid-1", now);
  run("INSERT INTO timetable_private (tid, doc_id, emails_json, updated_at) VALUES (?, 'members', ?, ?)",
    "tt1", JSON.stringify(["user2@example.com", "user@example.com"]), now);
  run("INSERT INTO timetable_inbox (email, tids_json, join_code, updated_at) VALUES (?, ?, NULL, ?)",
    "user2@example.com", JSON.stringify(["tt1"]), now);
  run("INSERT INTO timetable_invites (code, tid, title, owner_uid, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    "INVITE01", "tt1", "Invite 1", "dev-uid-1", now + DAY, now);
  run("INSERT INTO timetable_invites (code, tid, title, owner_uid, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    "EXPIRED1", "tt1", "Expired", "dev-uid-1", now - 1000, now - 2000);
  run("INSERT INTO timetable_joins (tid, uid, email, name, photo, color, code, joined_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    "tt1", "user-uid-1", "user@example.com", "User", "", "#111", "INVITE01", now - 500);

  // 管理グループ
  run("INSERT INTO teams (team_id, owner_uid, created_at, last_invite) VALUES (?, ?, ?, NULL)", "dev-uid-1", "dev-uid-1", now);
  run("INSERT INTO teams (team_id, owner_uid, created_at, last_invite) VALUES (?, ?, ?, NULL)", "user-uid-1", "user-uid-1", now);
  run("INSERT INTO team_members (team_id, uid, email, name, joined_at) VALUES (?, ?, ?, ?, ?)", "dev-uid-1", "dev-uid-1", "dev@example.com", "Dev", now);
  run("INSERT INTO team_members (team_id, uid, email, name, joined_at) VALUES (?, ?, ?, ?, ?)", "dev-uid-1", "member-uid", "member@example.com", "Member", now);
  run("INSERT INTO team_members (team_id, uid, email, name, joined_at) VALUES (?, ?, ?, ?, ?)", "dev-uid-1", "coadmin-uid", "coadmin@example.com", "Coadmin", now);
  run("INSERT INTO team_members (team_id, uid, email, name, joined_at) VALUES (?, ?, ?, ?, ?)", "user-uid-1", "user-uid-1", "user@example.com", "User", now);
  run("INSERT INTO team_invites (code, team_id, created_at, expires_at) VALUES (?, ?, ?, ?)", "ABCDEFGH", "dev-uid-1", now, now + 3600000);
  run("INSERT INTO team_invites (code, team_id, created_at, expires_at) VALUES (?, ?, ?, ?)", "ZZZZZZZ2", "dev-uid-1", now - 7200000, now - 3600000);
  run("INSERT INTO pairing_codes (code, owner_uid, created_by, mode, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
    "PQRSTUVW", "dev-uid-1", "dev-uid-1", "managed", now, now + 3600000);
  run("INSERT INTO pairing_codes (code, owner_uid, created_by, mode, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
    "ZZZZZZZ3", "dev-uid-1", "dev-uid-1", "managed", now - 7200000, now - 3600000);
  run("INSERT INTO team_backups (team_id, device_id, device_name, settings_json, extension_version, saved_at) VALUES (?, ?, ?, ?, ?, ?)",
    "dev-uid-1", "bk-1", "Dev PC", "{\"a\":1}", "1.2.3", now - 1000);

  const dev = "INSERT INTO devices (device_id, owner_uid, pairing_code, name, paired_at, mode, settings_json, settings_rev, settings_updated_at, settings_updated_by, reported_json, reported_last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)";
  run(dev, "device-1", "dev-uid-1", "PQRSTUVW", "PC1", now - 1000, "managed", "{}", 1, "{\"lastSeenAt\":1}", now - 1000);
  run(dev, "device-personal", "dev-uid-1", "PQRSTUVW", "My Laptop", now - 1000, "personal", "{}", 0, "{}", now - 1000);
  run(dev, "device-old", "dev-uid-1", "PQRSTUVW", "Old PC", now - 400 * DAY, "managed", "{}", 0, "{}", now - 400 * DAY);
  run(dev, "device-fresh", "dev-uid-1", "PQRSTUVW", "Fresh PC", now - 1000, "managed", "{}", 0, "{}", now - 1000);

  const req = "INSERT INTO requests (request_id, owner_uid, device_id, device_name, url, domain, category, message, status, kind, minutes, date, created_at, decided_at, decided_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)";
  run(req, "req-1", "dev-uid-1", "device-1", "PC1", "https://example.com", "example.com", "cat", "please", "pending", "site", now - 1000, null, null);
  run(req, "req-old", "dev-uid-1", "device-1", "PC1", "https://example.org", "example.org", "cat", "", "approved", "site", now - 40 * DAY, now - 10 * DAY, "dev@example.com");

  // 管理画面
  run("INSERT INTO admin_logs (log_id, action, target, detail, uid, created_at, expire_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    "log-expired", "test.old", "t", "d", "dev-uid-1", now - 400 * DAY, now - DAY);
  run("INSERT INTO admin_logs (log_id, action, target, detail, uid, created_at, expire_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    "log-current", "test.cur", "t", "d", "dev-uid-1", now, now + DAY);
  run("INSERT INTO contacts (contact_id, kind, product, message, email, support_id, user_agent, language, status, uid, via, created_at, handled_at, replied_at, expire_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, NULL)",
    "contact-1", "question", "hub", "Hello there", "user@example.com", "", "", "", "new", "user-uid-1", now - 1000);
  run("INSERT INTO hub_waitlist (entry_id, product, email, created_at) VALUES (?, ?, ?, ?)",
    "study__wait@example.com", "study", "wait@example.com", now);
  run("INSERT INTO hub_access_logs (log_id, uuid, page, referrer, user_agent, language, status, created_at, expire_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    "alog-1", SID, "https://sk-hub.jp/x", "", "ua", "ja", "normal", now, now + 365 * DAY);
  run("INSERT INTO hub_access_logs (log_id, uuid, page, referrer, user_agent, language, status, created_at, expire_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    "alog-old", SID, "https://sy9-k.github.io/y", "", "ua", "ja", "blocked", now - 1000, now + 365 * DAY);
  run("INSERT INTO hub_blocklist (support_id, reason, created_at, created_by) VALUES (?, ?, ?, ?)",
    "22222222-2222-4222-8222-222222222222", "spam", now, "dev-uid-1");
  run("INSERT INTO hub_invites (email, products_json, created_at, created_by, mailed_at) VALUES (?, ?, ?, ?, NULL)",
    "invited@example.com", JSON.stringify(["study"]), now, "dev-uid-1");
  run("INSERT INTO hub_invites (email, products_json, created_at, created_by, mailed_at) VALUES (?, ?, ?, ?, NULL)",
    "mail@example.com", JSON.stringify(["*"]), now - 1000, "dev-uid-1");
  run("INSERT INTO hub_entitlements (uid, plans_json, flags_json, updated_at) VALUES (?, ?, ?, ?)",
    "user-uid-1", JSON.stringify({ plus: { until: null, source: "manual" } }), JSON.stringify(["mcp"]), now);
  run("INSERT INTO category_history (history_id, json, version, saved_at, saved_by) VALUES (?, ?, ?, ?, ?)",
    "ch-1", "{\"cats\":[]}", 1, now - 1000, "dev-uid-1");
  run("INSERT INTO view_pages (page_id, title, note, items_json, enabled, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, 1, NULL, ?, ?)",
    PAGE_A, "Share A", "note A", JSON.stringify([{ type: "html", title: "Doc", docId: DOC_A }]), now, now);
  run("INSERT INTO view_docs (page_id, doc_id, html, updated_at) VALUES (?, ?, ?, ?)", PAGE_A, DOC_A, "<h1>hello</h1>", now);
  run("INSERT INTO view_page_private (page_id, doc_id, memo, updated_at) VALUES (?, 'admin', ?, ?)", PAGE_A, "memo a", now);
  run("INSERT INTO view_pages (page_id, title, note, items_json, enabled, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, 0, NULL, ?, ?)",
    PAGE_B, "Share B", "", "[]", now, now);
}

const db = new SqliteD1();
seed(db);
const kv = new MemoryKV({
  "config/billing": JSON.stringify({ publicOpen: false, updatedAt: 1, updatedBy: "dev-uid-1" }),
  "config/maintenance": JSON.stringify({ active: false, close: false, level: "info", message: "", services: [], startsAt: null, endsAt: null, updatedAt: 1, updatedBy: "dev-uid-1", items: [] }),
  "config/categories": JSON.stringify({ json: "{\"cats\":[]}", version: 1, updatedAt: 1, updatedBy: "dev-uid-1" })
});
function makeEnv(overrides = {}) {
  return {
    DB: db, CONFIG: kv, RATE_LIMIT: limiter,
    AUTH_JWKS_URL, FIREBASE_JWKS_URL, FIREBASE_PROJECT: PROJECT,
    INTERNAL_KEY: "test-internal-key",
    ...overrides
  };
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
    console.error("FAIL:", name, extra === undefined ? "" : JSON.stringify(extra));
    process.exit(1);
  }
  passed++;
}
function statusIs(name, res, status) {
  ok(name, res.status === status, { got: res.status, body: res.data });
}
function b64(u8) { return Buffer.from(u8).toString("base64"); }
function bytes(n, fill) { return new Uint8Array(n).fill(fill); }
const INT = { "X-Internal-Key": "test-internal-key" };

// ---------- 1. 認証（401）・メソッド・CORS・セキュリティヘッダー・DB なし ----------
{
  ok("routes count", P4D_ROUTE_COUNT >= 55, P4D_ROUTE_COUNT);
  for (const [method, path] of [
    ["GET", "/me/toolbox"], ["GET", "/me/malu/words"], ["GET", "/me/nagi"], ["GET", "/me/timetables"],
    ["GET", "/me/subscriptions"], ["GET", "/teams"], ["GET", "/devices"], ["GET", "/requests"],
    ["GET", "/admin/logs"], ["GET", "/admin/view-pages"], ["GET", "/me/timetable-inbox"]
  ]) {
    const res = await call(method, path);
    statusIs(`${method} ${path} no token 401`, res, 401);
    ok(`${method} ${path} no-token code`, res.data && res.data.error === "no-token", res.data);
  }
  statusIs("refresh token rejected", await call("GET", "/me/toolbox", { token: ES_REFRESH }), 401);
  statusIs("expired token rejected", await call("GET", "/me/toolbox", { token: ES_EXPIRED }), 401);
  statusIs("forged token rejected", await call("GET", "/me/toolbox", { token: FORGED_FB }), 401);
  statusIs("expired firebase rejected", await call("GET", "/me/toolbox", { token: EXPIRED_FB }), 401);
  const anon = await call("GET", "/me/toolbox", { token: ANON_FB });
  statusIs("anonymous token rejected", anon, 401);
  ok("anonymous error invalid-token", anon.data.error === "invalid-token", anon.data);

  const m405 = await call("POST", "/me/toolbox", { token: ES_USER });
  statusIs("405 method", m405, 405);
  ok("405 Allow header", (m405.headers.get("allow") || "").includes("GET"), m405.headers.get("allow"));
  statusIs("405 admin logs PATCH", await call("PATCH", "/admin/logs", { token: ES_DEV }), 405);

  const good = await call("GET", "/me/toolbox", { token: ES_USER, origin: "https://sk-hub.jp" });
  statusIs("auth route 200 with origin", good, 200);
  ok("security HSTS", good.headers.get("strict-transport-security") === "max-age=31536000; includeSubDomains");
  ok("security nosniff", good.headers.get("x-content-type-options") === "nosniff");
  ok("CORS allow origin", good.headers.get("access-control-allow-origin") === "https://sk-hub.jp");
  statusIs("bad origin 403", await call("GET", "/me/toolbox", { token: ES_USER, origin: "https://evil.example" }), 403);
  statusIs("OPTIONS 204", await call("OPTIONS", "/me/toolbox", { origin: "https://sk-hub.jp" }), 204);

  statusIs("no DB 503", await call("GET", "/me/toolbox", { token: ES_USER, e: { ...env, DB: null } }), 503);
}

// ---------- 2. Toolbox（暗号文の同期） ----------
{
  const keyBody = { v: 1, id: "0123456789abcdef", salt: b64(bytes(16, 7)), iter: 310000, iv: b64(bytes(12, 9)), check: b64(bytes(32, 3)) };
  const list0 = await call("GET", "/me/toolbox", { token: ES_USER });
  statusIs("toolbox list 200", list0, 200);
  ok("toolbox starts empty", list0.data.hasKey === false && list0.data.docs.length === 0, list0.data);

  // 接続していない・アカウントなし
  const nc = await call("PUT", "/me/toolbox/settings", { token: ES_NOSVC, body: { v: 1, k: "0123456789abcdef", z: true, iv: b64(bytes(12, 1)), data: b64(bytes(10, 2)) } });
  statusIs("toolbox not connected 403", nc, 403);
  ok("not-connected code", nc.data.error === "not-connected", nc.data);
  const na = await call("PUT", "/me/toolbox/settings", { token: ES_NOACCT, body: { v: 1, k: "0123456789abcdef", z: true, iv: b64(bytes(12, 1)), data: b64(bytes(10, 2)) } });
  statusIs("toolbox no account 403", na, 403);
  ok("no-account code", na.data.error === "no-account", na.data);

  // key の作成・round-trip
  const k1 = await call("PUT", "/me/toolbox/key", { token: ES_USER, body: keyBody });
  statusIs("toolbox key create 201", k1, 201);
  ok("key roundtrip salt", k1.data.key.salt === keyBody.salt);
  ok("key roundtrip check", k1.data.key.check === keyBody.check);
  ok("key iter/id", k1.data.key.iter === 310000 && k1.data.key.id === keyBody.id, k1.data.key);
  const kget = await call("GET", "/me/toolbox/key", { token: ES_USER });
  statusIs("toolbox key get 200", kget, 200);
  ok("key get roundtrip iv", kget.data.key.iv === keyBody.iv);
  statusIs("toolbox key create again 409", await call("PUT", "/me/toolbox/key", { token: ES_USER, body: keyBody }), 409);

  for (const [label, body, code] of [
    ["iter too small", { ...keyBody, iter: 99999 }, "invalid-iter"],
    ["iter too big", { ...keyBody, iter: 2000001 }, "invalid-iter"],
    ["salt 15 bytes", { ...keyBody, salt: b64(bytes(15, 1)) }, "invalid-salt"],
    ["iv 13 bytes", { ...keyBody, iv: b64(bytes(13, 1)) }, "invalid-iv"],
    ["check 65 bytes", { ...keyBody, check: b64(bytes(65, 1)) }, "invalid-check"],
    ["bad base64", { ...keyBody, salt: "!!!!" }, "invalid-salt"],
    ["v not 1", { ...keyBody, v: 2 }, "invalid-version"],
    ["extra field", { ...keyBody, createdAt: 1 }, "invalid-field"]
  ]) {
    const t = await esTok("dev-es-uid", { email: "dev-es@example.com" });
    const r = await call("PUT", "/me/toolbox/key", { token: t, body });
    statusIs(`key ${label} 400`, r, 400);
    ok(`key ${label} code ${code}`, r.data.error === code, r.data);
  }

  // 暗号文 doc の作成・無劣化ラウンドトリップ
  const ivA = bytes(12, 5), dataA = new Uint8Array(300); for (let i = 0; i < 300; i++) dataA[i] = (i * 37 + 11) % 256;
  const docBody = { v: 1, k: "0123456789abcdef", z: true, iv: b64(ivA), data: b64(dataA) };
  const p1 = await call("PUT", "/me/toolbox/memo", { token: ES_USER, body: docBody });
  statusIs("toolbox memo create 201", p1, 201);
  ok("memo meta bytes", p1.data.doc.bytes === 300 && p1.data.doc.z === true, p1.data);
  const dget = await call("GET", "/me/toolbox/memo", { token: ES_USER });
  statusIs("toolbox memo get 200", dget, 200);
  ok("memo iv roundtrip", dget.data.doc.iv === docBody.iv);
  ok("memo data roundtrip (bytes equal)", dget.data.doc.data === docBody.data);
  ok("memo decodes to original bytes", Buffer.from(dget.data.doc.data, "base64").equals(Buffer.from(dataA)));
  const rawRow = db.raw.prepare("SELECT typeof(data) AS t, length(data) AS n, typeof(iv) AS ivt FROM toolbox_docs WHERE uid = ? AND doc_id = 'memo'").get("user-uid-1");
  ok("memo stored as BLOB", rawRow.t === "blob" && rawRow.n === 300 && rawRow.ivt === "blob", rawRow);

  // 更新（z=false, 別のバイト列）
  const dataB = bytes(50, 222);
  const p2 = await call("PUT", "/me/toolbox/memo", { token: ES_USER, body: { ...docBody, z: false, data: b64(dataB) } });
  statusIs("toolbox memo update 200", p2, 200);
  const dget2 = await call("GET", "/me/toolbox/memo", { token: ES_USER });
  ok("updated bytes equal", dget2.data.doc.data === b64(dataB) && dget2.data.doc.z === false);

  // サイズ・検証
  const tooBig = await call("PUT", "/me/toolbox/settings", { token: ES_USER, body: { ...docBody, data: b64(bytes(20001, 1)) } });
  statusIs("settings over limit 400", tooBig, 400);
  ok("settings over limit code", tooBig.data.error === "too-large", tooBig.data);
  const badData = await call("PUT", "/me/toolbox/settings", { token: ES_USER, body: { ...docBody, data: "***" } });
  statusIs("bad data 400", badData, 400);
  ok("bad data code", badData.data.error === "invalid-data", badData.data);
  const badZ = await call("PUT", "/me/toolbox/settings", { token: ES_USER, body: { ...docBody, z: "yes" } });
  statusIs("bad z 400", badZ, 400);
  const badV = await call("PUT", "/me/toolbox/settings", { token: ES_USER, body: { ...docBody, v: 2 } });
  statusIs("bad v 400", badV, 400);
  statusIs("invalid doc id 400", await call("GET", "/me/toolbox/evil", { token: ES_USER }), 400);
  statusIs("other user sees null", (await (async () => {
    const r = await call("GET", "/me/toolbox/memo", { token: ES_USER2 });
    ok("other user doc null", r.data.doc === null, r.data);
    return r;
  })()), 200);
  statusIs("other user cannot put (not-connected)", await call("PUT", "/me/toolbox/calc", { token: ES_USER2, body: docBody }), 403);

  // 一覧（メタ）
  const list1 = await call("GET", "/me/toolbox", { token: ES_USER });
  ok("toolbox list has key + memo", list1.data.hasKey === true && list1.data.docs.length === 1 && list1.data.docs[0].id === "memo" && list1.data.docs[0].bytes === 50, list1.data);

  // 削除・wipe
  const del1 = await call("DELETE", "/me/toolbox/memo", { token: ES_USER });
  statusIs("toolbox delete 200", del1, 200);
  ok("toolbox delete deleted true", del1.data.deleted === true, del1.data);
  const del2 = await call("DELETE", "/me/toolbox/memo", { token: ES_USER });
  ok("toolbox delete idempotent", del2.data.deleted === false, del2.data);
  const wipe = await call("DELETE", "/me/toolbox", { token: ES_USER });
  statusIs("toolbox wipe 200", wipe, 200);
  ok("toolbox wipe counts", wipe.data.docs === 0 && wipe.data.key === true, wipe.data);
  const list2 = await call("GET", "/me/toolbox", { token: ES_USER });
  ok("toolbox empty after wipe", list2.data.hasKey === false && list2.data.docs.length === 0, list2.data);

  // レート制限
  limiter.success = false; limiter.calls.length = 0;
  const rl = await call("PUT", "/me/toolbox/settings", { token: ES_USER, body: docBody });
  limiter.success = true;
  statusIs("toolbox rate limited 429", rl, 429);
  ok("toolbox rate limit key", limiter.calls.includes("toolbox-write:user-uid-1"), limiter.calls);
}

// ---------- 3. MALU・Nagi ----------
{
  const words = await call("GET", "/me/malu/words", { token: ES_USER });
  statusIs("malu words list 200", words, 200);
  ok("malu words seeded 2", words.data.words.length === 2 && words.data.words[0].id === "w1", words.data);
  ok("malu word view fields", words.data.words[0].word === "apple" && words.data.words[0].addedAt === now && words.data.words[1].note === "note", words.data.words);

  const put = await call("PUT", "/me/malu/words/w3", { token: ES_USER, body: { word: "cherry", dictionary: "en", note: "n" } });
  statusIs("malu word create 201", put, 201);
  ok("malu word created fields", put.data.word.word === "cherry" && put.data.word.note === "n", put.data);
  const upd = await call("PUT", "/me/malu/words/w3", { token: ES_USER, body: { word: "cherry2", dictionary: "en" } });
  statusIs("malu word update 200", upd, 200);
  ok("malu word addedAt kept", upd.data.word.addedAt === put.data.word.addedAt && upd.data.word.note === null, upd.data);

  for (const [label, body, code] of [
    ["word empty", { word: "", dictionary: "en" }, "invalid-word"],
    ["word 201", { word: "x".repeat(201), dictionary: "en" }, "invalid-word"],
    ["dictionary 41", { word: "ok", dictionary: "x".repeat(41) }, "invalid-dictionary"],
    ["note 501", { word: "ok", dictionary: "en", note: "x".repeat(501) }, "invalid-note"],
    ["extra addedAt", { word: "ok", dictionary: "en", addedAt: 1 }, "invalid-field"]
  ]) {
    const r = await call("PUT", "/me/malu/words/w9", { token: ES_USER, body });
    statusIs(`malu word ${label} 400`, r, 400);
    ok(`malu word ${label} code`, r.data.error === code, r.data);
  }
  statusIs("malu invalid word id 400", await call("PUT", "/me/malu/words/a%2Fb", { token: ES_USER, body: { word: "x", dictionary: "en" } }), 400);

  const nc = await call("PUT", "/me/malu/words/w9", { token: ES_NOSVC, body: { word: "x", dictionary: "en" } });
  statusIs("malu not connected 403", nc, 403);
  ok("malu nc code", nc.data.error === "not-connected", nc.data);
  // user-uid-2 は malu 接続済み（historySync なし）→ 単語帳は書ける
  statusIs("malu historySync なしでも語は書ける", await call("PUT", "/me/malu/words/u2w", { token: ES_USER2, body: { word: "x", dictionary: "en" } }), 201);

  const del = await call("DELETE", "/me/malu/words/w3", { token: ES_USER });
  statusIs("malu word delete 200", del, 200);
  ok("malu word deleted", del.data.deleted === true, del.data);
  ok("malu word delete idempotent", (await call("DELETE", "/me/malu/words/w3", { token: ES_USER })).data.deleted === false);

  // 履歴
  const hget = await call("GET", "/me/malu/history", { token: ES_USER });
  statusIs("malu history get 200", hget, 200);
  ok("malu history seeded", hget.data.history.items.length === 1 && hget.data.history.clearedAt === 0, hget.data);
  const hput = await call("PUT", "/me/malu/history", {
    token: ES_USER, body: { items: [{ term: "apple", dictionaryKey: "en", timestamp: 10 }], clearedAt: 5 }
  });
  statusIs("malu history put 200", hput, 200);
  ok("malu history updated", hput.data.history.clearedAt === 5 && hput.data.history.items.length === 1, hput.data);
  const hTooMany = await call("PUT", "/me/malu/history", { token: ES_USER, body: { items: Array.from({ length: 101 }, () => ({})), clearedAt: 0 } });
  statusIs("malu history 101 items 400", hTooMany, 400);
  ok("malu history items code", hTooMany.data.error === "invalid-items", hTooMany.data);
  statusIs("malu history bad clearedAt 400", await call("PUT", "/me/malu/history", { token: ES_USER, body: { items: [], clearedAt: "x" } }), 400);
  const hOff = await call("PUT", "/me/malu/history", { token: ES_USER2, body: { items: [], clearedAt: 0 } });
  statusIs("malu history sync off 403", hOff, 403);
  ok("malu history sync off code", hOff.data.error === "history-sync-off", hOff.data);
  const hdel = await call("DELETE", "/me/malu/history", { token: ES_USER });
  statusIs("malu history delete 200", hdel, 200);
  ok("malu history deleted", hdel.data.deleted === true && (await call("GET", "/me/malu/history", { token: ES_USER })).data.history === null);

  // Nagi
  const nget = await call("GET", "/me/nagi", { token: ES_USER });
  statusIs("nagi get 200", nget, 200);
  ok("nagi seeded", nget.data.nagi.goal === 60 && nget.data.nagi.sessions.length === 1, nget.data);
  const nput = await call("PUT", "/me/nagi", { token: ES_USER, body: { sessions: [{ i: 1, s: 1, m: 2 }], goal: 120, goalUpdatedAt: 50 } });
  statusIs("nagi put 200", nput, 200);
  ok("nagi updated", nput.data.nagi.goal === 120, nput.data);
  for (const [label, body, code] of [
    ["goal 9", { sessions: [], goal: 9, goalUpdatedAt: 0 }, "invalid-goal"],
    ["goal 1441", { sessions: [], goal: 1441, goalUpdatedAt: 0 }, "invalid-goal"],
    ["goal float", { sessions: [], goal: 60.5, goalUpdatedAt: 0 }, "invalid-goal"],
    ["sessions 3001", { sessions: Array.from({ length: 3001 }, () => ({})), goal: 60, goalUpdatedAt: 0 }, "invalid-sessions"],
    ["goalUpdatedAt string", { sessions: [], goal: 60, goalUpdatedAt: "x" }, "invalid-goal-updated-at"],
    ["extra field", { sessions: [], goal: 60, goalUpdatedAt: 0, updatedAt: 1 }, "invalid-field"]
  ]) {
    const r = await call("PUT", "/me/nagi", { token: ES_USER, body });
    statusIs(`nagi ${label} 400`, r, 400);
    ok(`nagi ${label} code`, r.data.error === code, r.data);
  }
  statusIs("nagi not connected 403", await call("PUT", "/me/nagi", { token: ES_USER2, body: { sessions: [], goal: 60, goalUpdatedAt: 0 } }), 403);
  const ndel = await call("DELETE", "/me/nagi", { token: ES_USER });
  ok("nagi delete", ndel.data.deleted === true && (await call("GET", "/me/nagi", { token: ES_USER })).data.nagi === null, ndel.data);

  // レート制限（アプリの書き込み）
  limiter.success = false; limiter.calls.length = 0;
  const arl = await call("PUT", "/me/malu/words/w9", { token: ES_USER, body: { word: "x", dictionary: "en" } });
  limiter.success = true;
  statusIs("app write rate limited 429", arl, 429);
  ok("app write limit key", limiter.calls.includes("app-write:user-uid-1"), limiter.calls);
}

// ---------- 4. 時間割の配信 ----------
{
  const tt = await call("GET", "/me/timetables", { token: ES_USER2 });
  statusIs("my timetables 200", tt, 200);
  ok("my timetables seeded tt1", tt.data.timetables.length === 1 && tt.data.timetables[0].tid === "tt1" && tt.data.timetables[0].json === "{\"t\":1}", tt.data);
  ok("my timetables includes joined (user-uid-1)", (await call("GET", "/me/timetables", { token: ES_USER })).data.timetables.some((t) => t.tid === "tt1"));
  ok("dev has no timetables", (await call("GET", "/me/timetables", { token: ES_DEV })).data.timetables.length === 0);

  const inbox = await call("GET", "/me/timetable-inbox", { token: ES_USER2 });
  statusIs("timetable inbox 200", inbox, 200);
  ok("timetable inbox tids", inbox.data.inbox.tids.length === 1 && inbox.data.inbox.tids[0] === "tt1", inbox.data);
  statusIs("timetable inbox non-google 403", await call("GET", "/me/timetable-inbox", { token: ES_HUBID_DEV }), 403);
  statusIs("timetable inbox google verified 200", await call("GET", "/me/timetable-inbox", { token: ES_NOSVC }), 200);
  statusIs("timetable inbox email_verified false 403", await call("GET", "/me/timetable-inbox", { token: ES_UNVERIFIED }), 403);
  statusIs("timetable join email_verified false 403", await call("POST", "/me/timetable-inbox/join", { token: ES_UNVERIFIED, body: { code: "INVITE01" } }), 403);

  // 招待コードで参加
  const j1 = await call("POST", "/me/timetable-inbox/join", { token: ES_USER2, body: { code: "invite-01", name: "User2", photo: "https://x/y.png", color: "#abc" } });
  statusIs("timetable join by invite 201", j1, 201);
  ok("timetable join created", j1.data.tid === "tt1" && j1.data.join.name === "User2" && j1.data.join.code === "INVITE01" && j1.data.join.photo === "https://x/y.png", j1.data);
  const j2 = await call("POST", "/me/timetable-inbox/join", { token: ES_USER2, body: { code: "INVITE01", name: "User2b", photo: "", color: "" } });
  statusIs("timetable join again 200", j2, 200);
  ok("timetable join updated", j2.data.join.name === "User2b" && j2.data.join.code === "INVITE01", j2.data);

  ok("timetable join unknown 404", (await call("POST", "/me/timetable-inbox/join", { token: ES_USER2, body: { code: "ZZZZZZZZ" } })).status === 404);
  const exp = await call("POST", "/me/timetable-inbox/join", { token: ES_USER2, body: { code: "EXPIRED1" } });
  statusIs("timetable join expired 409", exp, 409);
  ok("expired code", exp.data.error === "invite-expired", exp.data);
  statusIs("timetable join bad code 400", await call("POST", "/me/timetable-inbox/join", { token: ES_USER2, body: { code: "abc" } }), 400);
  statusIs("timetable join non-google 403", await call("POST", "/me/timetable-inbox/join", { token: ES_HUBID_DEV, body: { code: "INVITE01" } }), 403);
  const nja = await call("POST", "/me/timetable-inbox/join", { token: ES_NOACCT, body: { code: "INVITE01" } });
  statusIs("timetable join no account 403", nja, 403);
  ok("no-account", nja.data.error === "no-account", nja.data);
  statusIs("timetable join bad photo 400", await call("POST", "/me/timetable-inbox/join", { token: ES_USER2, body: { code: "INVITE01", photo: "http://x" } }), 400);
  statusIs("timetable join extra field 400", await call("POST", "/me/timetable-inbox/join", { token: ES_USER2, body: { code: "INVITE01", email: "x@y.z" } }), 400);

  // メール配信先の join（registerSelf）
  const ej = await call("POST", "/timetables/tt1/join", { token: ES_USER, body: { name: "User", photo: "", color: "#111" } });
  statusIs("timetable email join 200 (existing join)", ej, 200);
  ok("email join keeps code", ej.data.join.code === "INVITE01", ej.data);
  // 新規 join（user2 は招待コードで join 済みなので、新しい配信先を 1 人足して確かめる）
  db.raw.prepare("UPDATE timetable_private SET emails_json = ? WHERE tid = 'tt1'").run(JSON.stringify(["user2@example.com", "user@example.com", "member@example.com"]));
  const ej2 = await call("POST", "/timetables/tt1/join", { token: ES_MEMBER, body: { name: "Mem", photo: "https://p/q.jpg", color: "blue" } });
  statusIs("timetable email join new 201", ej2, 201);
  ok("email join code empty", ej2.data.join.code === "" && ej2.data.join.email === "member@example.com", ej2.data);
  statusIs("timetable email join again 200", await call("POST", "/timetables/tt1/join", { token: ES_MEMBER, body: { name: "Mem2" } }), 200);
  statusIs("timetable email join not recipient 403", await call("POST", "/timetables/tt1/join", { token: ES_DEV, body: { name: "X" } }), 403);
  statusIs("timetable email join missing tt 404", await call("POST", "/timetables/nope/join", { token: ES_MEMBER, body: { name: "X" } }), 404);
  statusIs("timetable email join bad tid 400", await call("POST", "/timetables/bad%2Ftid/join", { token: ES_MEMBER, body: {} }), 400);

  const myjoins = await call("GET", "/me/timetable-joins", { token: ES_USER2 });
  ok("my timetable joins", myjoins.data.joins.length === 1 && myjoins.data.joins[0].tid === "tt1", myjoins.data);
  const leave = await call("DELETE", "/timetables/tt1/join", { token: ES_MEMBER });
  ok("leave timetable", leave.data.deleted === true, leave.data);
  ok("leave timetable idempotent", (await call("DELETE", "/timetables/tt1/join", { token: ES_MEMBER })).data.deleted === false);

  // 開発者: 一覧・取得・配信・削除
  statusIs("admin timetables non-dev 403", await call("GET", "/admin/timetables", { token: ES_USER }), 403);
  const alist = await call("GET", "/admin/timetables", { token: ES_DEV });
  statusIs("admin timetables 200", alist, 200);
  ok("admin timetables lists tt1", alist.data.timetables.length >= 1 && alist.data.timetables[0].tid === "tt1" && alist.data.timetables[0].jsonLength === 7, alist.data);
  const aget = await call("GET", "/admin/timetables/tt1", { token: ES_DEV });
  statusIs("admin timetable get 200", aget, 200);
  ok("admin timetable detail", aget.data.timetable.json === "{\"t\":1}" && aget.data.members.length === 3 && aget.data.joins.length >= 2, aget.data);
  statusIs("admin timetable get missing 404", await call("GET", "/admin/timetables/nope", { token: ES_DEV }), 404);

  const pnew = await call("PUT", "/admin/timetables/tt2", { token: ES_DEV, body: { title: "TT2", json: "{\"b\":2}", emails: ["user2@example.com"] } });
  statusIs("admin timetable put create 201", pnew, 201);
  ok("new timetable members", pnew.data.members.length === 1 && pnew.data.members[0] === "user2@example.com", pnew.data);
  ok("inbox got tt2", JSON.parse(db.raw.prepare("SELECT tids_json FROM timetable_inbox WHERE email = 'user2@example.com'").get().tids_json).includes("tt2"));
  const both = await call("GET", "/me/timetables", { token: ES_USER2 });
  ok("user2 has tt1 and tt2", both.data.timetables.length === 2, both.data);

  const pup = await call("PUT", "/admin/timetables/tt2", { token: ES_DEV, body: { title: "TT2b", json: "{\"b\":3}", emails: ["user2@example.com", "INVITED@example.com"] } });
  statusIs("admin timetable put update 200", pup, 200);
  ok("inbox invited got tt2", JSON.parse(db.raw.prepare("SELECT tids_json FROM timetable_inbox WHERE email = 'invited@example.com'").get().tids_json).includes("tt2"));
  const pup2 = await call("PUT", "/admin/timetables/tt2", { token: ES_DEV, body: { title: "TT2c", json: "{}", emails: ["invited@example.com"] } });
  statusIs("admin timetable put remove email 200", pup2, 200);
  ok("inbox user2 lost tt2", !JSON.parse(db.raw.prepare("SELECT tids_json FROM timetable_inbox WHERE email = 'user2@example.com'").get().tids_json).includes("tt2"));
  const keep = await call("PUT", "/admin/timetables/tt2", { token: ES_DEV, body: { title: "TT2d", json: "{}" } });
  ok("put without emails keeps members", keep.status === 200 && keep.data.members.length === 1 && keep.data.members[0] === "invited@example.com", keep.data);

  for (const [label, body, code, st] of [
    ["title 81", { title: "x".repeat(81), json: "{}" }, "invalid-title", 400],
    ["json 100001", { title: "t", json: "x".repeat(100001) }, "invalid-json", 400],
    ["emails 201", { title: "t", json: "{}", emails: Array.from({ length: 201 }, (_, i) => `u${i}@example.com`) }, "invalid-emails", 400],
    ["bad email", { title: "t", json: "{}", emails: ["not-an-email"] }, "invalid-email", 400],
    ["extra field", { title: "t", json: "{}", ownerUid: "x" }, "invalid-field", 400]
  ]) {
    const r = await call("PUT", "/admin/timetables/tt3", { token: ES_DEV, body });
    statusIs(`admin timetable ${label} ${st}`, r, st);
    ok(`admin timetable ${label} code`, r.data.error === code, r.data);
  }
  db.raw.prepare("INSERT INTO timetable_inbox (email, tids_json, join_code, updated_at) VALUES (?, ?, NULL, ?)")
    .run("full@example.com", JSON.stringify(["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9", "a10", "a11", "a12", "a13", "a14", "a15", "a16", "a17", "a18", "a19", "a20"]), now);
  const full = await call("PUT", "/admin/timetables/tt3", { token: ES_DEV, body: { title: "t", json: "{}", emails: ["full@example.com"] } });
  statusIs("admin timetable inbox full 409", full, 409);
  ok("too-many code", full.data.error === "too-many", full.data);
  ok("no timetable tt3 created on failure", db.raw.prepare("SELECT 1 AS n FROM timetables WHERE tid = 'tt3'").get() === undefined);

  // 招待コード（開発者）
  const ic = await call("POST", "/admin/timetable-invites", { token: ES_DEV, body: { tid: "tt1", title: "TT", days: 3 } });
  statusIs("admin invite create 201", ic, 201);
  ok("invite fields", ic.data.invite.tid === "tt1" && ic.data.invite.title === "TT" && ic.data.invite.code.length === 8 && ic.data.invite.expiresAt > now, ic.data);
  const icode = ic.data.invite.code;
  const ilist = await call("GET", "/admin/timetable-invites?tid=tt1", { token: ES_DEV });
  ok("admin invite list", ilist.data.invites.some((i) => i.code === icode) && ilist.data.invites.some((i) => i.code === "INVITE01"), ilist.data);
  statusIs("admin invite create bad days 400", await call("POST", "/admin/timetable-invites", { token: ES_DEV, body: { tid: "tt1", days: 0 } }), 400);
  statusIs("admin invite create missing tt 404", await call("POST", "/admin/timetable-invites", { token: ES_DEV, body: { tid: "nope" } }), 404);
  statusIs("admin invite create non-dev 403", await call("POST", "/admin/timetable-invites", { token: ES_USER, body: { tid: "tt1" } }), 403);
  statusIs("admin invite delete 200", await call("DELETE", `/admin/timetable-invites/${icode}`, { token: ES_DEV }), 200);
  statusIs("admin invite delete again 404", await call("DELETE", `/admin/timetable-invites/${icode}`, { token: ES_DEV }), 404);

  // Phase 5-D-1: 招待コードの見本（GET /timetable-invites/:code。ログイン済みなら誰でも、tid・title・expiresAt だけ）
  const pv = await call("GET", "/timetable-invites/INVITE01", { token: ES_USER2 });
  statusIs("invite preview 200", pv, 200);
  ok("invite preview fields only (code,tid,title,expiresAt)", pv.data.invite && pv.data.invite.tid === "tt1" && typeof pv.data.invite.title === "string" && typeof pv.data.invite.expiresAt === "number" && Object.keys(pv.data.invite).sort().join(",") === "code,expiresAt,tid,title", pv.data);
  ok("invite preview no ownerUid", !("ownerUid" in pv.data.invite));
  const pvNorm = await call("GET", "/timetable-invites/invite-01", { token: ES_USER2 });
  ok("invite preview normalizes code", pvNorm.status === 200 && pvNorm.data.invite && pvNorm.data.invite.code === "INVITE01", pvNorm.data);
  const pvNone = await call("GET", "/timetable-invites/NOSUCH99", { token: ES_USER2 });
  ok("invite preview unknown → null", pvNone.status === 200 && pvNone.data.invite === null, pvNone.data);
  statusIs("invite preview invalid code 400", await call("GET", "/timetable-invites/ab", { token: ES_USER2 }), 400);
  statusIs("invite preview no token 401", await call("GET", "/timetable-invites/INVITE01"), 401);
  statusIs("invite preview post 405", await call("POST", "/timetable-invites/INVITE01", { token: ES_USER2, body: {} }), 405);
  const pvNoDb = await call("GET", "/timetable-invites/INVITE01", { token: ES_USER2, e: makeEnv({ DB: null }) });
  statusIs("invite preview no DB 503", pvNoDb, 503);

  // joins 一覧・削除
  const jl = await call("GET", "/admin/timetables/tt1/joins", { token: ES_DEV });
  ok("admin joins list", jl.data.joins.some((j) => j.uid === "user-uid-2") && jl.data.joins.some((j) => j.uid === "user-uid-1"), jl.data);
  const jd = await call("DELETE", "/admin/timetables/tt1/joins/member-uid", { token: ES_DEV });
  statusIs("admin join delete 404 (no join)", jd, 404);
  const jd2 = await call("DELETE", "/admin/timetables/tt1/joins/user-uid-1", { token: ES_DEV });
  statusIs("admin join delete 200", jd2, 200);
  ok("join row removed", db.raw.prepare("SELECT 1 AS n FROM timetable_joins WHERE tid='tt1' AND uid='user-uid-1'").get() === undefined);

  // 配信やめ（削除）
  const deltt = await call("DELETE", "/admin/timetables/tt2", { token: ES_DEV });
  statusIs("admin timetable delete 200", deltt, 200);
  ok("tt2 gone", db.raw.prepare("SELECT 1 AS n FROM timetables WHERE tid='tt2'").get() === undefined);
  ok("tt2 removed from invited inbox", !JSON.parse(db.raw.prepare("SELECT tids_json FROM timetable_inbox WHERE email = 'invited@example.com'").get().tids_json).includes("tt2"));
  statusIs("admin timetable delete 404 again", await call("DELETE", "/admin/timetables/tt2", { token: ES_DEV }), 404);
  statusIs("admin timetable delete non-dev 403", await call("DELETE", "/admin/timetables/tt1", { token: ES_USER }), 403);

  // inbox 削除（開発者が ?email= で）
  const dinb = await call("DELETE", "/me/timetable-inbox?email=full@example.com", { token: ES_DEV });
  ok("dev delete inbox by email", dinb.status === 200 && dinb.data.deleted === true, dinb.data);
  statusIs("timetable inbox delete non-google 403", await call("DELETE", "/me/timetable-inbox", { token: ES_HUBID_DEV }), 403);

  // レート制限（参加・開発者の配信）
  limiter.success = false; limiter.calls.length = 0;
  const rj = await call("POST", "/me/timetable-inbox/join", { token: ES_USER2, body: { code: "INVITE01" } });
  const rtd = await call("PUT", "/admin/timetables/tt1", { token: ES_DEV, body: { title: "x", json: "{}" } });
  limiter.success = true;
  statusIs("timetable join rate limited 429", rj, 429);
  ok("timetable join limit key", limiter.calls.includes("timetable-join:user-uid-2"), limiter.calls);
  statusIs("timetable admin rate limited 429", rtd, 429);
  ok("timetable admin limit key", limiter.calls.includes("timetable-write:dev-es-uid"), limiter.calls);
}

// ---------- 5. 管理グループ・端末・リクエスト・ペアリングコード ----------
{
  const teams = await call("GET", "/teams", { token: ES_MEMBER });
  statusIs("teams list 200", teams, 200);
  ok("member sees dev team", teams.data.teams.length === 1 && teams.data.teams[0].id === "dev-uid-1", teams.data);
  ok("team view members/memberInfo", teams.data.teams[0].members.includes("dev-uid-1") && teams.data.teams[0].memberInfo["member-uid"].name === "Member", teams.data.teams[0]);
  statusIs("teams list hub_id 403", await call("GET", "/teams", { token: ES_HUBID_DEV }), 403);

  const gt = await call("GET", "/teams/dev-uid-1", { token: ES_MEMBER });
  statusIs("team get member 200", gt, 200);
  statusIs("team get non-member 403", await call("GET", "/teams/dev-uid-1", { token: ES_USER2 }), 403);
  statusIs("team get developer 200", await call("GET", "/teams/dev-uid-1", { token: ES_DEV }), 200);
  statusIs("team get missing 404 (dev)", await call("GET", "/teams/nope-team", { token: ES_DEV }), 404);

  const ct = await call("PUT", "/teams/user-uid-2", { token: ES_USER2, body: { name: "U2", email: "user2@example.com" } });
  statusIs("team create 201", ct, 201);
  ok("team created view", ct.data.team.ownerUid === "user-uid-2" && ct.data.team.members.length === 1 && ct.data.team.memberInfo["user-uid-2"].name === "U2", ct.data);
  statusIs("team create again 409", await call("PUT", "/teams/user-uid-2", { token: ES_USER2, body: { name: "U2" } }), 409);
  statusIs("team create other id 403", await call("PUT", "/teams/dev-uid-1", { token: ES_DEV, body: { name: "X" } }), 403);
  statusIs("team create bad body 400", await call("PUT", "/teams/other-id", { token: ES_USER2, body: { name: "x".repeat(41) } }), 403);

  const pm = await call("PATCH", "/teams/user-uid-2/members/user-uid-2", { token: ES_USER2, body: { name: "U2b" } });
  statusIs("team member patch self 200", pm, 200);
  ok("member patched", pm.data.member.name === "U2b", pm.data);
  statusIs("team member patch by other 403", await call("PATCH", "/teams/user-uid-2/members/user-uid-2", { token: ES_USER, body: { name: "X" } }), 403);
  statusIs("team member patch by owner 200", await call("PATCH", "/teams/dev-uid-1/members/member-uid", { token: DEV_FB, body: { name: "Member2" } }), 200);
  statusIs("team member patch missing 404", await call("PATCH", "/teams/dev-uid-1/members/nobody-uid", { token: DEV_FB, body: { name: "X" } }), 404);
  statusIs("team member patch bad name 400", await call("PATCH", "/teams/dev-uid-1/members/member-uid", { token: DEV_FB, body: { name: "x".repeat(41) } }), 400);

  // メンバー削除・脱退
  statusIs("remove member by non-owner 403", await call("DELETE", "/teams/dev-uid-1/members/member-uid", { token: ES_MEMBER }), 403);
  statusIs("remove owner 400", await call("DELETE", "/teams/dev-uid-1/members/dev-uid-1", { token: DEV_FB }), 400);
  statusIs("remove member 200", await call("DELETE", "/teams/dev-uid-1/members/member-uid", { token: DEV_FB }), 200);
  statusIs("remove member again 404", await call("DELETE", "/teams/dev-uid-1/members/member-uid", { token: DEV_FB }), 404);
  statusIs("owner leave 400", await call("POST", "/teams/user-uid-2/leave", { token: ES_USER2 }), 400);
  statusIs("non-member leave 404", await call("POST", "/teams/dev-uid-1/leave", { token: ES_MEMBER }), 404);

  // 招待コードで参加
  const ti = await call("POST", "/team-invites", { token: ES_USER, body: { hours: 12 } });
  statusIs("team invite create 201", ti, 201);
  const tcode = ti.data.invite.code;
  ok("team invite fields", ti.data.invite.teamId === "user-uid-1" && tcode.length === 8 && ti.data.invite.expiresAt > now, ti.data);
  statusIs("team invite bad hours 400", await call("POST", "/team-invites", { token: ES_USER, body: { hours: 26 } }), 400);
  statusIs("team invite no team 409", await call("POST", "/team-invites", { token: ES_NOBODY, body: {} }), 409);
  const gl = await call("GET", "/team-invites", { token: ES_USER });
  ok("team invite list own", gl.data.invites.some((i) => i.code === tcode), gl.data);
  const gi = await call("GET", `/team-invites/${tcode}`, { token: ES_USER2 });
  ok("team invite get by admin", gi.data.invite && gi.data.invite.teamId === "user-uid-1", gi.data);
  statusIs("team invite get bad code 400", await call("GET", "/team-invites/BAD", { token: ES_USER2 }), 400);
  const tj = await call("POST", `/team-invites/${tcode}/join`, { token: ES_USER2, body: { name: "U2 co-admin" } });
  statusIs("team join 201", tj, 201);
  ok("team join teamId", tj.data.teamId === "user-uid-1", tj.data);
  ok("invite deleted after join", (await call("GET", `/team-invites/${tcode}`, { token: ES_USER2 })).data.invite === null);
  ok("teams list now has 2", (await call("GET", "/teams", { token: ES_USER2 })).data.teams.length === 2);
  statusIs("team join again 404", await call("POST", `/team-invites/${tcode}/join`, { token: ES_USER2, body: {} }), 404);
  statusIs("team join expired 409", await call("POST", "/team-invites/ZZZZZZZ2/join", { token: ES_USER2, body: {} }), 409);
  // 自分のグループの招待コード
  const ownInv = await call("POST", "/team-invites", { token: ES_USER2, body: {} });
  statusIs("own team invite 201", ownInv, 201);
  statusIs("team join own 409", await call("POST", `/team-invites/${ownInv.data.invite.code}/join`, { token: ES_USER2, body: {} }), 409);
  statusIs("team invite delete dev non-expired 403", await call("DELETE", `/team-invites/${ownInv.data.invite.code}`, { token: ES_DEV }), 403);
  statusIs("team invite delete dev expired 200", await call("DELETE", "/team-invites/ZZZZZZZ2", { token: ES_DEV }), 200);
  statusIs("team invite delete owner 200", await call("DELETE", `/team-invites/${ownInv.data.invite.code}`, { token: ES_USER2 }), 200);
  statusIs("team invite delete missing 404", await call("DELETE", `/team-invites/${ownInv.data.invite.code}`, { token: ES_USER2 }), 404);
  statusIs("team leave co-admin 200", await call("POST", "/teams/user-uid-1/leave", { token: ES_USER2 }), 200);
  ok("teams list back to 1", (await call("GET", "/teams", { token: ES_USER2 })).data.teams.length === 1);

  // レート制限（招待の発行・参加）
  limiter.success = false; limiter.calls.length = 0;
  const rt1 = await call("POST", "/team-invites", { token: ES_USER, body: {} });
  const rt2 = await call("POST", "/team-invites/ABCDEFGH/join", { token: ES_USER2, body: {} });
  const rt3 = await call("PATCH", "/devices/device-1", { token: DEV_FB, body: { name: "PC1-new" } });
  limiter.success = true;
  statusIs("team invite rate limited 429", rt1, 429);
  ok("team write limit key", limiter.calls.includes("team-write:user-uid-1"), limiter.calls);
  statusIs("team join rate limited 429", rt2, 429);
  ok("team join limit key", limiter.calls.includes("team-join:user-uid-2"), limiter.calls);
  statusIs("device patch rate limited 429", rt3, 429);
  ok("team device write limit key", limiter.calls.includes("team-write:dev-uid-1"), limiter.calls);

  // バックアップ（持ち主だけ）
  const bl = await call("GET", "/teams/dev-uid-1/backups", { token: DEV_FB });
  statusIs("backups list owner 200", bl, 200);
  ok("backup view", bl.data.backups.length === 1 && bl.data.backups[0].deviceId === "bk-1" && bl.data.backups[0].settings.a === 1, bl.data);
  statusIs("backups list developer 403", await call("GET", "/teams/dev-uid-1/backups", { token: ES_DEV }), 403);
  statusIs("backups list member 403", await call("GET", "/teams/dev-uid-1/backups", { token: ES_COADMIN }), 403);
  const bg = await call("GET", "/teams/dev-uid-1/backups/bk-1", { token: DEV_FB });
  ok("backup get", bg.data.backup && bg.data.backup.extensionVersion === "1.2.3", bg.data);
  const bd = await call("DELETE", "/teams/dev-uid-1/backups/bk-1", { token: DEV_FB });
  ok("backup delete", bd.data.deleted === true, bd.data);
  ok("backup delete idempotent", (await call("DELETE", "/teams/dev-uid-1/backups/bk-1", { token: DEV_FB })).data.deleted === false);

  // ペアリングコード
  const pl = await call("GET", "/pairing-codes", { token: DEV_FB });
  statusIs("pairing list 200", pl, 200);
  ok("pairing list seeded", pl.data.pairingCodes.some((p) => p.code === "PQRSTUVW"), pl.data);
  statusIs("pairing list member 200", await call("GET", "/pairing-codes?teamId=dev-uid-1", { token: ES_COADMIN }), 200);
  statusIs("pairing list other 403", await call("GET", "/pairing-codes?teamId=dev-uid-1", { token: ES_USER2 }), 403);
  const pc = await call("POST", "/pairing-codes", { token: DEV_FB, body: {} });
  statusIs("pairing create 201", pc, 201);
  ok("pairing create fields", pc.data.pairingCode.mode === "managed" && pc.data.pairingCode.ownerUid === "dev-uid-1" && pc.data.pairingCode.code.length === 8, pc.data);
  const pp = await call("POST", "/pairing-codes", { token: DEV_FB, body: { mode: "personal", ttlMinutes: 30 } });
  statusIs("pairing create personal 201", pp, 201);
  ok("pairing personal mode", pp.data.pairingCode.mode === "personal", pp.data);
  statusIs("pairing personal by non-owner 403", await call("POST", "/pairing-codes", { token: ES_COADMIN, body: { teamId: "dev-uid-1", mode: "personal" } }), 403);
  statusIs("pairing ttl 61 400", await call("POST", "/pairing-codes", { token: DEV_FB, body: { ttlMinutes: 61 } }), 400);
  statusIs("pairing invalid mode 400", await call("POST", "/pairing-codes", { token: DEV_FB, body: { mode: "x" } }), 400);
  const pg = await call("GET", `/pairing-codes/${pc.data.pairingCode.code}`, { token: ES_USER2 });
  ok("pairing get any signed-in", pg.data.pairingCode && pg.data.pairingCode.code === pc.data.pairingCode.code, pg.data);
  statusIs("pairing get bad code 400", await call("GET", "/pairing-codes/BAD", { token: ES_USER2 }), 400);
  statusIs("pairing delete other 403", await call("DELETE", `/pairing-codes/${pc.data.pairingCode.code}`, { token: ES_USER2 }), 403);
  statusIs("pairing delete owner 200", await call("DELETE", `/pairing-codes/${pc.data.pairingCode.code}`, { token: DEV_FB }), 200);
  statusIs("pairing delete dev non-expired 403", await call("DELETE", `/pairing-codes/${pp.data.pairingCode.code}`, { token: ES_DEV }), 403);
  statusIs("pairing delete dev expired 200", await call("DELETE", "/pairing-codes/ZZZZZZZ3", { token: ES_DEV }), 200);

  // 端末
  const dl = await call("GET", "/devices", { token: DEV_FB });
  statusIs("devices list owner 200", dl, 200);
  ok("owner sees personal+managed", dl.data.devices.some((d) => d.mode === "personal") && dl.data.devices.some((d) => d.id === "device-1"), dl.data);
  const dlm = await call("GET", "/devices?teamId=dev-uid-1", { token: ES_COADMIN });
  ok("co-admin sees managed only", dlm.data.devices.every((d) => d.mode !== "personal") && dlm.data.devices.length >= 3, dlm.data);
  statusIs("devices list other 403", await call("GET", "/devices?teamId=dev-uid-1", { token: ES_USER2 }), 403);
  ok("developer lists all", (await call("GET", "/devices?teamId=dev-uid-1", { token: ES_DEV })).data.devices.some((d) => d.mode === "personal"));
  statusIs("devices mode personal by co-admin 403", await call("GET", "/devices?teamId=dev-uid-1&mode=personal", { token: ES_COADMIN }), 403);
  statusIs("devices bad mode 400", await call("GET", "/devices?teamId=dev-uid-1&mode=x", { token: DEV_FB }), 400);

  const dg = await call("GET", "/devices/device-1", { token: ES_COADMIN });
  statusIs("device get managed by co-admin 200", dg, 200);
  statusIs("device get personal by co-admin 403", await call("GET", "/devices/device-personal", { token: ES_COADMIN }), 403);
  statusIs("device get personal by owner 200", await call("GET", "/devices/device-personal", { token: DEV_FB }), 200);
  statusIs("device get by developer 200", await call("GET", "/devices/device-personal", { token: ES_DEV }), 200);

  const dp = await call("PATCH", "/devices/device-1", { token: DEV_FB, body: { name: "PC1-new", settings: { allowList: ["a.com"] }, settingsRev: 2, settingsUpdatedBy: "dev@example.com" } });
  statusIs("device patch 200", dp, 200);
  ok("device patched", dp.data.device.name === "PC1-new" && dp.data.device.settingsRev === 2 && dp.data.device.settings.allowList[0] === "a.com" && dp.data.device.settingsUpdatedBy === "dev@example.com" && dp.data.device.reported.lastSeenAt === 1, dp.data.device);
  statusIs("device patch lower rev 400", await call("PATCH", "/devices/device-1", { token: DEV_FB, body: { settingsRev: 1 } }), 400);
  statusIs("device patch reported field 400", await call("PATCH", "/devices/device-1", { token: DEV_FB, body: { reported: {} } }), 400);
  const dlock = await call("PATCH", "/devices/device-1", { token: DEV_FB, body: { mode: "managed" } });
  statusIs("device patch mode locked 409", dlock, 409);
  ok("mode-locked code", dlock.data.error === "mode-locked", dlock.data);
  statusIs("device patch personal by co-admin 403", await call("PATCH", "/devices/device-personal", { token: ES_COADMIN, body: { name: "X" } }), 403);
  statusIs("device patch bad name 400", await call("PATCH", "/devices/device-1", { token: DEV_FB, body: { name: "x".repeat(61) } }), 400);

  statusIs("device delete personal by co-admin 403", await call("DELETE", "/devices/device-personal", { token: ES_COADMIN }), 403);
  statusIs("device delete fresh by developer 403", await call("DELETE", "/devices/device-fresh", { token: ES_DEV }), 403);
  statusIs("device delete old by developer 200", await call("DELETE", "/devices/device-old", { token: ES_DEV }), 200);
  statusIs("device delete by owner 200", await call("DELETE", "/devices/device-1", { token: DEV_FB }), 200);
  statusIs("device delete again 404", await call("DELETE", "/devices/device-1", { token: DEV_FB }), 404);

  // リクエスト
  const rl = await call("GET", "/requests", { token: DEV_FB });
  statusIs("requests list 200", rl, 200);
  ok("requests seeded", rl.data.requests.length === 2, rl.data);
  const rlPending = await call("GET", "/requests?status=pending", { token: DEV_FB });
  statusIs("requests status filter 200", rlPending, 200);
  ok("requests status pending count", rlPending.data.requests.length === 1 && rlPending.data.requests[0].id === "req-1", rlPending.data);
  statusIs("requests bad status 400", await call("GET", "/requests?status=x", { token: DEV_FB }), 400);
  statusIs("requests member 200", await call("GET", "/requests?teamId=dev-uid-1", { token: ES_COADMIN }), 200);
  statusIs("requests other 403", await call("GET", "/requests?teamId=dev-uid-1", { token: ES_USER2 }), 403);
  statusIs("requests developer 200", await call("GET", "/requests?teamId=dev-uid-1", { token: ES_DEV }), 200);

  statusIs("request get member 200", await call("GET", "/requests/req-1", { token: ES_COADMIN }), 200);
  statusIs("request get other 403", await call("GET", "/requests/req-1", { token: ES_USER2 }), 403);
  statusIs("request get missing 404", await call("GET", "/requests/nope", { token: ES_COADMIN }), 404);
  const rp = await call("PATCH", "/requests/req-1", { token: ES_COADMIN, body: { status: "approved" } });
  statusIs("request patch 200", rp, 200);
  ok("request decided", rp.data.request.status === "approved" && rp.data.request.decidedAt > 0 && rp.data.request.decidedBy === "coadmin@example.com", rp.data);
  statusIs("request patch bad status 400", await call("PATCH", "/requests/req-1", { token: ES_COADMIN, body: { status: "x" } }), 400);
  statusIs("request patch extra field 400", await call("PATCH", "/requests/req-1", { token: ES_COADMIN, body: { status: "rejected", minutes: 5 } }), 400);
  statusIs("request patch other 403", await call("PATCH", "/requests/req-1", { token: ES_USER2, body: { status: "rejected" } }), 403);
  statusIs("request delete other 403", await call("DELETE", "/requests/req-1", { token: ES_USER2 }), 403);
  statusIs("request delete dev non-stale 403", await call("DELETE", "/requests/req-1", { token: ES_DEV }), 403);
  statusIs("request delete dev stale 200", await call("DELETE", "/requests/req-old", { token: ES_DEV }), 200);
  statusIs("request delete owner 200", await call("DELETE", "/requests/req-1", { token: DEV_FB }), 200);
  statusIs("request delete again 404", await call("DELETE", "/requests/req-1", { token: DEV_FB }), 404);

  // チーム削除（配下も消す）
  db.raw.prepare("INSERT INTO devices (device_id, owner_uid, pairing_code, name, paired_at, mode, settings_json, settings_rev, reported_json) VALUES ('u2-device','user-uid-2','PQRSTUVW','Laptop',?, 'managed','{}',0,'{}')").run(now);
  const dt = await call("DELETE", "/teams/user-uid-2", { token: ES_USER2 });
  statusIs("team delete 200", dt, 200);
  ok("team cascade", db.raw.prepare("SELECT 1 AS n FROM devices WHERE owner_uid='user-uid-2'").get() === undefined && db.raw.prepare("SELECT 1 AS n FROM teams WHERE team_id='user-uid-2'").get() === undefined);
  statusIs("team delete again 404", await call("DELETE", "/teams/user-uid-2", { token: ES_USER2 }), 404);
}

// ---------- 6. 管理画面（ログ・お問い合わせ・招待・プラン・SK Share 等） ----------
{
  for (const path of ["/admin/logs", "/admin/contacts", "/admin/waitlist", "/admin/access-logs", "/admin/blocklist",
    "/admin/invites", "/admin/entitlements", "/admin/subscriptions", "/admin/category-history", "/admin/view-pages"]) {
    statusIs(`${path} non-dev 403`, await call("GET", path, { token: ES_USER }), 403);
  }

  // ログ
  const ll = await call("GET", "/admin/logs", { token: ES_DEV });
  statusIs("admin logs 200", ll, 200);
  ok("admin logs seeded", ll.data.logs.length >= 2, ll.data);
  statusIs("admin logs bad limit 400", await call("GET", "/admin/logs?limit=9999", { token: ES_DEV }), 400);
  const lc = await call("POST", "/admin/logs", { token: ES_DEV, body: { action: "test.action", target: "t", detail: "d" } });
  statusIs("admin log create 201", lc, 201);
  ok("admin log fields", lc.data.log.action === "test.action" && lc.data.log.uid === "dev-es-uid" && lc.data.log.expireAt > now, lc.data);
  statusIs("admin log action 41 400", await call("POST", "/admin/logs", { token: ES_DEV, body: { action: "x".repeat(41) } }), 400);
  statusIs("admin log expire too far 400", await call("POST", "/admin/logs", { token: ES_DEV, body: { action: "a", expireAt: now + 400 * DAY } }), 400);
  const ld0 = await call("DELETE", "/admin/logs/log-current", { token: ES_DEV });
  statusIs("admin log delete not expired 403", ld0, 403);
  ok("not-expired code", ld0.data.error === "not-expired", ld0.data);
  statusIs("admin log delete expired 200", await call("DELETE", "/admin/logs/log-expired", { token: ES_DEV }), 200);
  statusIs("admin log delete missing 404", await call("DELETE", "/admin/logs/log-expired", { token: ES_DEV }), 404);

  // お問い合わせ
  const cl = await call("GET", "/admin/contacts", { token: ES_DEV });
  statusIs("contacts list 200", cl, 200);
  ok("contacts seeded", cl.data.contacts.some((c) => c.id === "contact-1"), cl.data);
  ok("contacts filter status", (await call("GET", "/admin/contacts?status=new", { token: ES_DEV })).data.contacts.length === 1);
  ok("contacts filter uid", (await call("GET", "/admin/contacts?uid=user-uid-1", { token: ES_DEV })).data.contacts.length === 1);
  ok("contacts filter supportId", (await call("GET", `/admin/contacts?supportId=${SID}`, { token: ES_DEV })).data.contacts.length === 0);
  statusIs("contacts bad uid 400", await call("GET", "/admin/contacts?uid=bad%2Fuid", { token: ES_DEV }), 400);
  statusIs("contacts bad supportId 400", await call("GET", "/admin/contacts?supportId=xx", { token: ES_DEV }), 400);
  const cg = await call("GET", "/admin/contacts/contact-1", { token: ES_DEV });
  ok("contact get", cg.data.contact && cg.data.contact.status === "new" && cg.data.contact.message === "Hello there", cg.data);
  ok("contact get missing null", (await call("GET", "/admin/contacts/nope", { token: ES_DEV })).data.contact === null);
  const cp = await call("PATCH", "/admin/contacts/contact-1", { token: ES_DEV, body: { status: "done", handledAt: now, repliedAt: now, expireAt: now + 365 * DAY } });
  statusIs("contact patch 200", cp, 200);
  ok("contact patched", cp.data.contact.status === "done" && cp.data.contact.handledAt === now && cp.data.contact.repliedAt === now && cp.data.contact.expireAt === now + 365 * DAY, cp.data);
  const cp2 = await call("PATCH", "/admin/contacts/contact-1", { token: ES_DEV, body: { status: "new", handledAt: null, expireAt: null } });
  ok("contact patch clear", cp2.data.contact.status === "new" && cp2.data.contact.handledAt === null && cp2.data.contact.expireAt === null && cp2.data.contact.repliedAt === now, cp2.data);
  statusIs("contact patch empty 400", await call("PATCH", "/admin/contacts/contact-1", { token: ES_DEV, body: {} }), 400);
  statusIs("contact patch invalid field 400", await call("PATCH", "/admin/contacts/contact-1", { token: ES_DEV, body: { message: "x" } }), 400);
  statusIs("contact patch bad status 400", await call("PATCH", "/admin/contacts/contact-1", { token: ES_DEV, body: { status: "x" } }), 400);
  statusIs("contact patch missing 404", await call("PATCH", "/admin/contacts/nope", { token: ES_DEV, body: { status: "done" } }), 404);
  ok("contact delete", (await call("DELETE", "/admin/contacts/contact-1", { token: ES_DEV })).data.deleted === true);
  ok("contact delete idempotent", (await call("DELETE", "/admin/contacts/contact-1", { token: ES_DEV })).data.deleted === false);

  // 順番待ち
  const wl = await call("GET", "/admin/waitlist", { token: ES_DEV });
  ok("waitlist list", wl.data.waitlist.some((w) => w.id === "study__wait@example.com"), wl.data);
  statusIs("waitlist bad limit 400", await call("GET", "/admin/waitlist?limit=0", { token: ES_DEV }), 400);
  ok("waitlist delete", (await call("DELETE", "/admin/waitlist/study__wait%40example.com", { token: ES_DEV })).data.deleted === true);
  ok("waitlist delete idempotent", (await call("DELETE", "/admin/waitlist/study__wait%40example.com", { token: ES_DEV })).data.deleted === false);

  // アクセス記録
  const al = await call("GET", "/admin/access-logs", { token: ES_DEV });
  ok("access logs list", al.data.logs.length >= 2 && al.data.logs[0].id === "alog-1", al.data);
  ok("access logs uuid filter", (await call("GET", `/admin/access-logs?uuid=${SID}`, { token: ES_DEV })).data.logs.length === 2);
  ok("access logs status filter", (await call("GET", "/admin/access-logs?status=blocked", { token: ES_DEV })).data.logs.every((l) => l.status === "blocked"));
  ok("access logs site old", (await call("GET", "/admin/access-logs?site=old", { token: ES_DEV })).data.logs.every((l) => l.page.startsWith("https://sy9-k.github.io")));
  ok("access logs site new", (await call("GET", "/admin/access-logs?site=new", { token: ES_DEV })).data.logs.every((l) => l.page.startsWith("https://sk-hub.jp")));
  statusIs("access logs bad site 400", await call("GET", "/admin/access-logs?site=x", { token: ES_DEV }), 400);
  statusIs("access logs bad uuid 400", await call("GET", "/admin/access-logs?uuid=xx", { token: ES_DEV }), 400);
  ok("access log delete", (await call("DELETE", "/admin/access-logs/alog-old", { token: ES_DEV })).data.deleted === true);

  // ブロックリスト
  const bl = await call("GET", "/admin/blocklist", { token: ES_DEV });
  ok("blocklist list", bl.data.blocklist.length === 1 && bl.data.blocklist[0].supportId === "22222222-2222-4222-8222-222222222222", bl.data);
  const bnew = "aaaa3333-3333-4333-8333-333333333333";
  const bp = await call("PUT", `/admin/blocklist/${bnew}`, { token: ES_DEV, body: { reason: "bad" } });
  statusIs("blocklist put 201", bp, 201);
  ok("blocklist put fields", bp.data.blocklist.reason === "bad" && bp.data.blocklist.createdBy === "dev-es-uid", bp.data);
  statusIs("blocklist put again 409", await call("PUT", `/admin/blocklist/${bnew}`, { token: ES_DEV, body: { reason: "bad" } }), 409);
  statusIs("blocklist put uppercase 400", await call("PUT", `/admin/blocklist/${bnew.toUpperCase()}`, { token: ES_DEV, body: {} }), 400);
  statusIs("blocklist put reason 201 400", await call("PUT", "/admin/blocklist/44444444-4444-4444-8444-444444444444", { token: ES_DEV, body: { reason: "x".repeat(201) } }), 400);
  ok("blocklist delete", (await call("DELETE", `/admin/blocklist/${bnew}`, { token: ES_DEV })).data.deleted === true);
  statusIs("blocklist delete bad uuid 400", await call("DELETE", "/admin/blocklist/xx", { token: ES_DEV }), 400);
  // 公開 GET は 4-A のまま
  ok("public blocklist still works", (await call("GET", "/hub/blocklist/22222222-2222-4222-8222-222222222222")).data.blocked === true);

  // 招待
  const il = await call("GET", "/admin/invites", { token: ES_DEV });
  ok("invites list", il.data.invites.some((i) => i.email === "invited@example.com" && i.products[0] === "study"), il.data);
  const iself = await call("GET", "/admin/invites/invited@example.com", { token: ES_INVITED });
  statusIs("invite get self 200", iself, 200);
  ok("invite self view", iself.data.invite && iself.data.invite.email === "invited@example.com", iself.data);
  statusIs("invite get other 403", await call("GET", "/admin/invites/invited@example.com", { token: ES_NOBODY }), 403);
  statusIs("invite get other (user2) 403", await call("GET", "/admin/invites/invited@example.com", { token: ES_USER2 }), 403);
  statusIs("invite get dev 200", await call("GET", "/admin/invites/invited@example.com", { token: ES_DEV }), 200);
  const ip = await call("PUT", "/admin/invites/new%40example.com", { token: ES_DEV, body: { products: ["study", "office"] } });
  statusIs("invite put create 201", ip, 201);
  ok("invite created", ip.data.invite.email === "new@example.com" && ip.data.invite.products.length === 2 && ip.data.invite.mailedAt === null, ip.data);
  const ip2 = await call("PUT", "/admin/invites/new%40example.com", { token: ES_DEV, body: { products: ["*"] } });
  statusIs("invite put update 200", ip2, 200);
  ok("invite re-invited", ip2.data.invite.products[0] === "*" && ip2.data.invite.createdBy === "dev-es-uid", ip2.data);
  statusIs("invite put empty products 400", await call("PUT", "/admin/invites/x%40example.com", { token: ES_DEV, body: { products: [] } }), 400);
  statusIs("invite put 6 products 400", await call("PUT", "/admin/invites/x%40example.com", { token: ES_DEV, body: { products: ["study", "study", "study", "study", "study", "study"] } }), 400);
  statusIs("invite put bad product 400", await call("PUT", "/admin/invites/x%40example.com", { token: ES_DEV, body: { products: ["bad"] } }), 400);
  statusIs("invite put uppercase 400", await call("PUT", "/admin/invites/New%40Example.com", { token: ES_DEV, body: { products: ["*"] } }), 400);
  const im = await call("POST", "/admin/invites/new%40example.com/mailed", { token: ES_DEV });
  statusIs("invite mailed 200", im, 200);
  ok("invite mailedAt set", im.data.invite.mailedAt > 0, im.data);
  statusIs("invite mailed missing 404", await call("POST", "/admin/invites/nope%40example.com/mailed", { token: ES_DEV }), 404);
  ok("invite delete", (await call("DELETE", "/admin/invites/new%40example.com", { token: ES_DEV })).data.deleted === true);

  // プランの権利
  const el = await call("GET", "/admin/entitlements", { token: ES_DEV });
  ok("entitlements list", el.data.entitlements.some((e) => e.uid === "user-uid-1" && e.plans.plus && e.flags[0] === "mcp"), el.data);
  const ep = await call("PATCH", "/admin/entitlements/user-uid-1", { token: ES_DEV, body: { plans: { sponsor: { until: now + DAY, source: "manual" }, plus: null }, flags: [] } });
  statusIs("entitlement patch 200", ep, 200);
  ok("entitlement merged/removed", ep.data.entitlement.plans.sponsor && !("plus" in ep.data.entitlement.plans) && ep.data.entitlement.flags.length === 0, ep.data);
  statusIs("entitlement patch bad plan key 400", await call("PATCH", "/admin/entitlements/user-uid-1", { token: ES_DEV, body: { plans: { gold: {} } } }), 400);
  statusIs("entitlement patch bad plan value 400", await call("PATCH", "/admin/entitlements/user-uid-1", { token: ES_DEV, body: { plans: { plus: "x" } } }), 400);
  statusIs("entitlement patch bad flags 400", await call("PATCH", "/admin/entitlements/user-uid-1", { token: ES_DEV, body: { flags: ["other"] } }), 400);
  statusIs("entitlement patch bad uid 400", await call("PATCH", "/admin/entitlements/bad%2Fuid", { token: ES_DEV, body: { flags: [] } }), 400);
  const epNew = await call("PATCH", "/admin/entitlements/new-uid", { token: ES_DEV, body: { plans: { plus: { until: null } } } });
  statusIs("entitlement patch new 201", epNew, 201);
  ok("entitlement delete", (await call("DELETE", "/admin/entitlements/new-uid", { token: ES_DEV })).data.deleted === true);

  // 内部 API: entitlement put
  statusIs("internal entitlement put no key 403", await call("PUT", "/internal/entitlements/user-uid-1", { body: { plans: {} } }), 403);
  const ie = await call("PUT", "/internal/entitlements/user-uid-1", { headers: INT, body: { plans: { teacher: { until: null } }, flags: ["mcp"] } });
  statusIs("internal entitlement put 200", ie, 200);
  ok("internal entitlement replaced", ie.data.entitlement.plans.teacher && !ie.data.entitlement.plans.sponsor && ie.data.entitlement.flags[0] === "mcp", ie.data);
  statusIs("internal entitlement put new 201", await call("PUT", "/internal/entitlements/int-uid", { headers: INT, body: { plans: {} } }), 201);

  // 決済（hub_subscriptions・hub_billing_events）
  statusIs("internal subscription put no key 403", await call("PUT", "/internal/subscriptions/sub-1", { body: { ownerId: "user-uid-1" } }), 403);
  const subBody = { ownerId: "user-uid-1", plan: "plus", interval: "month", status: "active", currentPeriodEnd: now + 30 * DAY, cancelAtPeriodEnd: false, stripeCustomerId: "cus_x", stripeSubscriptionId: "sub_x", updatedBy: "billing" };
  const sp = await call("PUT", "/internal/subscriptions/sub-1", { headers: INT, body: subBody });
  statusIs("internal subscription put 201", sp, 201);
  ok("subscription view", sp.data.subscription.id === "sub-1" && sp.data.subscription.cancelAtPeriodEnd === false && sp.data.subscription.ownerId === "user-uid-1", sp.data);
  statusIs("internal subscription put update 200", await call("PUT", "/internal/subscriptions/sub-1", { headers: INT, body: { ...subBody, status: "canceled", cancelAtPeriodEnd: true } }), 200);
  statusIs("internal subscription bad owner 400", await call("PUT", "/internal/subscriptions/sub-2", { headers: INT, body: { ownerId: "bad/uid" } }), 400);
  statusIs("internal subscription bad cancel 400", await call("PUT", "/internal/subscriptions/sub-2", { headers: INT, body: { ...subBody, cancelAtPeriodEnd: "yes" } }), 400);
  const ms = await call("GET", "/me/subscriptions", { token: ES_USER });
  ok("my subscriptions", ms.data.subscriptions.length === 1 && ms.data.subscriptions[0].status === "canceled" && ms.data.subscriptions[0].cancelAtPeriodEnd === true, ms.data);
  ok("other user subscriptions empty", (await call("GET", "/me/subscriptions", { token: ES_USER2 })).data.subscriptions.length === 0);
  const as = await call("GET", "/admin/subscriptions?ownerId=user-uid-1", { token: ES_DEV });
  ok("admin subscriptions", as.data.subscriptions.length === 1, as.data);
  ok("admin subscriptions bad owner 400", (await call("GET", "/admin/subscriptions?ownerId=bad%2Fuid", { token: ES_DEV })).status === 400);
  ok("admin subscription get", (await call("GET", "/admin/subscriptions/sub-1", { token: ES_DEV })).data.subscription.id === "sub-1");
  ok("admin subscription get missing null", (await call("GET", "/admin/subscriptions/nope", { token: ES_DEV })).data.subscription === null);
  ok("internal subscription delete", (await call("DELETE", "/internal/subscriptions/sub-1", { headers: INT })).data.deleted === true);
  ok("internal subscription delete idempotent", (await call("DELETE", "/internal/subscriptions/sub-1", { headers: INT })).data.deleted === false);

  statusIs("internal billing event get no key 403", await call("GET", "/internal/billing-events/evt-1"), 403);
  const ev1 = await call("PUT", "/internal/billing-events/evt-1", { headers: INT, body: { type: "invoice.paid", livemode: false, uid: "user-uid-1", subscriptionId: "sub-1" } });
  statusIs("billing event put 201", ev1, 201);
  ok("billing event created true", ev1.data.created === true && ev1.data.event.type === "invoice.paid" && ev1.data.event.livemode === false, ev1.data);
  const ev2 = await call("PUT", "/internal/billing-events/evt-1", { headers: INT, body: { type: "invoice.paid" } });
  statusIs("billing event put idempotent 200", ev2, 200);
  ok("billing event created false", ev2.data.created === false, ev2.data);
  ok("billing event get", (await call("GET", "/internal/billing-events/evt-1", { headers: INT })).data.event.type === "invoice.paid");
  ok("billing event get missing null", (await call("GET", "/internal/billing-events/nope", { headers: INT })).data.event === null);
  statusIs("billing event put bad body 400", await call("PUT", "/internal/billing-events/evt-2", { headers: INT, body: { livemode: "x" } }), 400);

  // ブロックリストの変更履歴
  const chl = await call("GET", "/admin/category-history?limit=10", { token: ES_DEV });
  ok("category history list", chl.data.history.length === 1 && chl.data.history[0].id === "ch-1", chl.data);
  ok("category history get", (await call("GET", "/admin/category-history/ch-1", { token: ES_DEV })).data.history.version === 1);
  const chp = await call("POST", "/admin/category-history", { token: ES_DEV, body: { json: "{\"a\":1}", version: 2 } });
  statusIs("category history create 201", chp, 201);
  ok("category history fields", chp.data.history.version === 2 && chp.data.history.savedBy === "dev-es-uid", chp.data);
  statusIs("category history json not string 400", await call("POST", "/admin/category-history", { token: ES_DEV, body: { json: 1, version: 1 } }), 400);
  statusIs("category history version -1 400", await call("POST", "/admin/category-history", { token: ES_DEV, body: { json: "{}", version: -1 } }), 400);
  statusIs("category history non-dev 403", await call("POST", "/admin/category-history", { token: ES_USER, body: { json: "{}", version: 1 } }), 403);

  // SK Share（view_pages・view_docs・view_page_private）
  const vpl = await call("GET", "/admin/view-pages", { token: ES_DEV });
  ok("view pages list", vpl.data.pages.length === 2 && vpl.data.pages.some((p) => p.pageId === PAGE_A && p.enabled === true), vpl.data);
  const vpg = await call("GET", `/admin/view-pages/${PAGE_A}`, { token: ES_DEV });
  ok("view page detail", vpg.data.page.title === "Share A" && vpg.data.docs.length === 1 && vpg.data.docs[0].html === "<h1>hello</h1>" && vpg.data.private.memo === "memo a", vpg.data);
  ok("view page private has no password key", !("password" in vpg.data.private) && !JSON.stringify(vpg.data).includes("password"), vpg.data);
  statusIs("view page bad page id 400", await call("GET", "/admin/view-pages/abc", { token: ES_DEV }), 400);

  const np = await call("PUT", `/admin/view-pages/${PAGE_NEW}`, {
    token: ES_DEV, body: { title: "New page", note: "n", items: [{ type: "html", title: "Doc", docId: DOC_A }], enabled: true, expiresAt: null }
  });
  statusIs("view page put create 201", np, 201);
  ok("view page created", np.data.page.pageId === PAGE_NEW && np.data.page.title === "New page" && np.data.page.enabled === true, np.data);
  const np2 = await call("PUT", `/admin/view-pages/${PAGE_NEW}`, { token: ES_DEV, body: { title: "New page 2", note: "", items: [], enabled: false } });
  statusIs("view page put update 200", np2, 200);
  ok("view page replaced", np2.data.page.title === "New page 2" && np2.data.page.enabled === false && np2.data.page.items.length === 0 && np2.data.page.createdAt === np.data.page.createdAt, np2.data);
  for (const [label, body, code] of [
    ["title empty", { title: "" }, "invalid-title"],
    ["title 121", { title: "x".repeat(121) }, "invalid-title"],
    ["note 3001", { title: "t", note: "x".repeat(3001) }, "invalid-note"],
    ["items 31", { title: "t", items: Array.from({ length: 31 }, () => ({ type: "html" })) }, "invalid-items"],
    ["enabled string", { title: "t", enabled: "yes" }, "invalid-enabled"],
    ["extra createdAt", { title: "t", createdAt: 1 }, "invalid-field"]
  ]) {
    const r = await call("PUT", `/admin/view-pages/${PAGE_NEW}`, { token: ES_DEV, body });
    statusIs(`view page ${label} 400`, r, 400);
    ok(`view page ${label} code`, r.data.error === code, r.data);
  }
  statusIs("view doc put bad doc id 400", await call("PUT", `/admin/view-pages/${PAGE_NEW}/docs/AB`, { token: ES_DEV, body: { html: "x" } }), 400);
  const nd = await call("PUT", `/admin/view-pages/${PAGE_NEW}/docs/${DOC_A}`, { token: ES_DEV, body: { html: "<p>new</p>" } });
  statusIs("view doc put create 201", nd, 201);
  const nd2 = await call("PUT", `/admin/view-pages/${PAGE_NEW}/docs/${DOC_A}`, { token: ES_DEV, body: { html: "<p>new2</p>" } });
  statusIs("view doc put update 200", nd2, 200);
  const ndg = await call("GET", `/admin/view-pages/${PAGE_NEW}/docs/${DOC_A}`, { token: ES_DEV });
  ok("view doc get", ndg.data.doc.html === "<p>new2</p>", ndg.data);
  const vdl = await call("GET", `/admin/view-pages/${PAGE_NEW}/docs`, { token: ES_DEV });
  ok("view doc list", vdl.data.docs.length === 1 && vdl.data.docs[0].docId === DOC_A && vdl.data.docs[0].htmlLength === "<p>new2</p>".length, vdl.data);
  statusIs("view doc html too big 400", await call("PUT", `/admin/view-pages/${PAGE_NEW}/docs/${DOC_A}`, { token: ES_DEV, body: { html: "x".repeat(900001) } }), 400);
  ok("view private null before", (await call("GET", `/admin/view-pages/${PAGE_NEW}/private`, { token: ES_DEV })).data.private === null);
  const vpp = await call("PUT", `/admin/view-pages/${PAGE_NEW}/private`, { token: ES_DEV, body: { memo: "memo new" } });
  statusIs("view private put 201", vpp, 201);
  ok("view private memo", vpp.data.private.memo === "memo new", vpp.data);
  statusIs("view private password rejected 400", await call("PUT", `/admin/view-pages/${PAGE_NEW}/private`, { token: ES_DEV, body: { password: "secret" } }), 400);
  ok("view private delete", (await call("DELETE", `/admin/view-pages/${PAGE_NEW}/private`, { token: ES_DEV })).data.deleted === true);
  ok("view doc delete", (await call("DELETE", `/admin/view-pages/${PAGE_NEW}/docs/${DOC_A}`, { token: ES_DEV })).data.deleted === true);
  statusIs("view page delete 200", await call("DELETE", `/admin/view-pages/${PAGE_NEW}`, { token: ES_DEV }), 200);
  ok("view page deleted", db.raw.prepare("SELECT 1 AS n FROM view_pages WHERE page_id = ?").get(PAGE_NEW) === undefined);
  statusIs("view page delete again 404", await call("DELETE", `/admin/view-pages/${PAGE_NEW}`, { token: ES_DEV }), 404);
  // 公開 GET（4-A）はそのまま
  ok("public view page still works", (await call("GET", `/view-pages/${PAGE_A}`)).data.title === "Share A");
  statusIs("view pages admin non-dev 403", await call("PUT", `/admin/view-pages/${PAGE_A}`, { token: ES_USER, body: { title: "x" } }), 403);

  // レート制限（管理画面）
  limiter.success = false; limiter.calls.length = 0;
  const rl = await call("POST", "/admin/logs", { token: ES_DEV, body: { action: "x" } });
  limiter.success = true;
  statusIs("admin write rate limited 429", rl, 429);
  ok("admin rate limit key", limiter.calls.includes("admin-write:dev-es-uid"), limiter.calls);
}

// ---------- 6b. 公開設定（KV）の更新 ----------
{
  statusIs("config billing non-dev 403", await call("PUT", "/admin/config/billing", { token: ES_USER, body: { publicOpen: true } }), 403);
  const cb = await call("PUT", "/admin/config/billing", { token: ES_DEV, body: { publicOpen: true } });
  statusIs("config billing put 200", cb, 200);
  const kb = JSON.parse(kv.map.get("config/billing"));
  ok("config billing kv", kb.publicOpen === true && kb.updatedBy === "dev-es-uid" && kb.updatedAt > 0, kb);
  statusIs("config billing bad type 400", await call("PUT", "/admin/config/billing", { token: ES_DEV, body: { publicOpen: "yes" } }), 400);
  statusIs("config billing extra field 400", await call("PUT", "/admin/config/billing", { token: ES_DEV, body: { publicOpen: true, updatedBy: "x" } }), 400);

  const cm = await call("PUT", "/admin/config/maintenance", {
    token: ES_DEV,
    body: { active: true, close: false, level: "maintenance", message: "工事中", services: ["hub"], startsAt: now, endsAt: null, items: [{ id: "i1", active: true, close: false, level: "maintenance", message: "工事中", services: ["hub"], startsAt: now, endsAt: null }] }
  });
  statusIs("config maintenance put 200", cm, 200);
  const km = JSON.parse(kv.map.get("config/maintenance"));
  ok("config maintenance kv", km.active === true && km.level === "maintenance" && km.message === "工事中" && km.items.length === 1 && km.updatedBy === "dev-es-uid" && km.endsAt === null, km);
  statusIs("config maintenance bad level 400", await call("PUT", "/admin/config/maintenance", { token: ES_DEV, body: { active: true, level: "x", message: "" } }), 400);
  statusIs("config maintenance message 501 400", await call("PUT", "/admin/config/maintenance", { token: ES_DEV, body: { active: true, level: "info", message: "x".repeat(501) } }), 400);
  statusIs("config maintenance items 21 400", await call("PUT", "/admin/config/maintenance", { token: ES_DEV, body: { active: true, level: "info", message: "", items: Array.from({ length: 21 }, () => ({})) } }), 400);
  statusIs("config maintenance bad startsAt 400", await call("PUT", "/admin/config/maintenance", { token: ES_DEV, body: { active: true, level: "info", message: "", startsAt: "x" } }), 400);
  statusIs("config maintenance services 11 400", await call("PUT", "/admin/config/maintenance", { token: ES_DEV, body: { active: true, level: "info", message: "", services: Array.from({ length: 11 }, () => "s") } }), 400);

  const cc = await call("PUT", "/admin/config/categories", { token: ES_DEV, body: { json: "{\"cats\":[1]}", version: 2 } });
  statusIs("config categories put 200", cc, 200);
  const kc = JSON.parse(kv.map.get("config/categories"));
  ok("config categories kv", kc.version === 2 && kc.json === "{\"cats\":[1]}" && kc.updatedBy === "dev-es-uid", kc);
  statusIs("config categories json 900000 400", await call("PUT", "/admin/config/categories", { token: ES_DEV, body: { json: "x".repeat(900000), version: 1 } }), 400);
  statusIs("config categories version string 400", await call("PUT", "/admin/config/categories", { token: ES_DEV, body: { json: "{}", version: "1" } }), 400);
  statusIs("config no KV 503", await call("PUT", "/admin/config/billing", { token: ES_DEV, body: { publicOpen: true }, e: { ...env, CONFIG: null } }), 503);
}

// ---------- 7. 既存の公開系（回帰） ----------
{
  ok("health still ok", (await call("GET", "/health")).data.service === "sk-hub-data");
  statusIs("unknown path 404", await call("GET", "/nope"), 404);
  statusIs("unknown admin path 404", await call("GET", "/admin/nope", { token: ES_DEV }), 404);
}

// ---------- 8. Phase 5-A 新規内部 API ----------
{
  // GET /internal/subscriptions/:id（単体取得）
  const subBody5 = { ownerId: "user-uid-1", plan: "plus", interval: "month", status: "active", currentPeriodEnd: now + 30 * DAY, cancelAtPeriodEnd: false, stripeCustomerId: "cus_5", stripeSubscriptionId: "sub_5", updatedBy: "billing" };
  statusIs("internal subscription get no key 403", await call("GET", "/internal/subscriptions/sub-5a"), 403);
  statusIs("internal subscription get wrong key 403", await call("GET", "/internal/subscriptions/sub-5a", { headers: { "X-Internal-Key": "wrong" } }), 403);
  statusIs("internal subscription get key unset 503", await call("GET", "/internal/subscriptions/sub-5a", { headers: INT, e: { ...env, INTERNAL_KEY: "" } }), 503);
  statusIs("internal subscription put for get 201", await call("PUT", "/internal/subscriptions/sub-5a", { headers: INT, body: subBody5 }), 201);
  const sg = await call("GET", "/internal/subscriptions/sub-5a", { headers: INT });
  statusIs("internal subscription get 200", sg, 200);
  ok("internal subscription get view", sg.data.subscriptionId === "sub-5a" && sg.data.subscription.id === "sub-5a" && sg.data.subscription.ownerId === "user-uid-1" && sg.data.subscription.status === "active", sg.data);
  ok("internal subscription get missing null", (await call("GET", "/internal/subscriptions/nope-5a", { headers: INT })).data.subscription === null);
  statusIs("internal subscription get bad id 400", await call("GET", "/internal/subscriptions/" + "x".repeat(129), { headers: INT }), 400);
  statusIs("internal subscription get post 405", await call("POST", "/internal/subscriptions/sub-5a", { headers: INT, body: {} }), 405);

  // GET /internal/subscriptions?ownerId=&limit=
  statusIs("internal subscription list no key 403", await call("GET", "/internal/subscriptions?ownerId=user-uid-1"), 403);
  statusIs("internal subscription put sub-5b 201", await call("PUT", "/internal/subscriptions/sub-5b", { headers: INT, body: { ...subBody5, status: "past_due" } }), 201);
  const sl = await call("GET", "/internal/subscriptions?ownerId=user-uid-1&limit=10", { headers: INT });
  statusIs("internal subscription list 200", sl, 200);
  ok("internal subscription list includes", Array.isArray(sl.data.subscriptions) && sl.data.subscriptions.some((s) => s.id === "sub-5a") && sl.data.subscriptions.some((s) => s.id === "sub-5b"), sl.data);
  ok("internal subscription list other owner empty", (await call("GET", "/internal/subscriptions?ownerId=user-uid-2", { headers: INT })).data.subscriptions.length === 0);
  statusIs("internal subscription list no owner 400", await call("GET", "/internal/subscriptions", { headers: INT }), 400);
  statusIs("internal subscription list bad owner 400", await call("GET", "/internal/subscriptions?ownerId=bad%2Fuid", { headers: INT }), 400);
  statusIs("internal subscription list bad limit 400", await call("GET", "/internal/subscriptions?ownerId=user-uid-1&limit=abc", { headers: INT }), 400);
  statusIs("internal subscription list post 405", await call("POST", "/internal/subscriptions?ownerId=user-uid-1", { headers: INT, body: {} }), 405);

  // PATCH /internal/subscriptions/:id
  statusIs("internal subscription patch no key 403", await call("PATCH", "/internal/subscriptions/sub-5a", { body: { status: "past_due" } }), 403);
  const patch1 = await call("PATCH", "/internal/subscriptions/sub-5a", { headers: INT, body: { status: "past_due", updatedBy: "billing" } });
  statusIs("internal subscription patch 200", patch1, 200);
  ok("internal subscription patch fields", patch1.data.subscription.status === "past_due" && patch1.data.subscription.updatedBy === "billing" && patch1.data.subscription.ownerId === "user-uid-1" && patch1.data.subscription.plan === "plus", patch1.data);
  const patch2 = await call("PATCH", "/internal/subscriptions/sub-5a", { headers: INT, body: { updatedBy: "billing-2" } });
  ok("internal subscription patch keeps status", patch2.data.subscription.status === "past_due" && patch2.data.subscription.updatedBy === "billing-2", patch2.data);
  statusIs("internal subscription patch missing 404", await call("PATCH", "/internal/subscriptions/nope-5a", { headers: INT, body: { status: "past_due" } }), 404);
  statusIs("internal subscription patch empty 400", await call("PATCH", "/internal/subscriptions/sub-5a", { headers: INT, body: {} }), 400);
  statusIs("internal subscription patch extra field 400", await call("PATCH", "/internal/subscriptions/sub-5a", { headers: INT, body: { status: "active", ownerId: "x" } }), 400);
  statusIs("internal subscription patch bad status 400", await call("PATCH", "/internal/subscriptions/sub-5a", { headers: INT, body: { status: 123 } }), 400);
  statusIs("internal subscription patch empty status 400", await call("PATCH", "/internal/subscriptions/sub-5a", { headers: INT, body: { status: "" } }), 400);

  // GET /internal/config/billing
  statusIs("internal config billing no key 403", await call("GET", "/internal/config/billing"), 403);
  statusIs("internal config billing key unset 503", await call("GET", "/internal/config/billing", { headers: INT, e: { ...env, INTERNAL_KEY: "" } }), 503);
  const icb = await call("GET", "/internal/config/billing", { headers: INT });
  statusIs("internal config billing 200", icb, 200);
  ok("internal config billing value", icb.data.publicOpen === true && typeof icb.data.updatedAt === "number" && icb.data.updatedBy === "dev-es-uid", icb.data);
  const kvEmpty = new MemoryKV({});
  const icb2 = await call("GET", "/internal/config/billing", { headers: INT, e: { ...env, CONFIG: kvEmpty } });
  statusIs("internal config billing missing default 200", icb2, 200);
  ok("internal config billing default", icb2.data.publicOpen === false && icb2.data.updatedAt === null && icb2.data.updatedBy === "", icb2.data);
  statusIs("internal config billing no KV 503", await call("GET", "/internal/config/billing", { headers: INT, e: { ...env, CONFIG: null } }), 503);
  statusIs("internal config billing post 405", await call("POST", "/internal/config/billing", { headers: INT, body: {} }), 405);

  // GET /internal/invites/:email
  statusIs("internal invite get no key 403", await call("GET", "/internal/invites/invited@example.com"), 403);
  const ig = await call("GET", "/internal/invites/invited@example.com", { headers: INT });
  statusIs("internal invite get 200", ig, 200);
  ok("internal invite get fields", ig.data.email === "invited@example.com" && ig.data.invite && ig.data.invite.email === "invited@example.com" && ig.data.products.length === 1 && ig.data.products[0] === "study", ig.data);
  const igCase = await call("GET", "/internal/invites/Invited@Example.com", { headers: INT });
  ok("internal invite get case-insensitive", igCase.data.invite && igCase.data.products[0] === "study", igCase.data);
  const igNone = await call("GET", "/internal/invites/nobody@example.com", { headers: INT });
  statusIs("internal invite get missing 200", igNone, 200);
  ok("internal invite get missing null", igNone.data.invite === null && igNone.data.products.length === 0, igNone.data);
  statusIs("internal invite get bad email 400", await call("GET", "/internal/invites/not-an-email", { headers: INT }), 400);
  statusIs("internal invite get post 405", await call("POST", "/internal/invites/invited@example.com", { headers: INT, body: {} }), 405);
}

console.log(`\nALL PASSED (${passed} checks)`);
