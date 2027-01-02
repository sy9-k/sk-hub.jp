// node _workers/artichoke-adapter/test.mjs
//   ローカルの D1 シム（node:sqlite のインメモリ）とダミー秘密値だけで、アダプタの振る舞いを確かめる。
//   外への通信・本番環境・実在の秘密値は一切使わない。Node 22（node:sqlite）で動かす。
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { createHmac, createPublicKey, createVerify } from "node:crypto";
import worker, { createWorker } from "./src/index.js";
import { signRequest, sha256Hex } from "./src/hmac.js";
import { generateKeyPairSync } from "node:crypto";
import { signJwt as signAuthJwt, publicJwksList as authPublicJwksList } from "../auth/src/jwt.js";
import {
  generateShadowPassword,
  hashShadowPassword,
  verifyShadowPassword,
  SHADOW_PASSWORD_SCHEME,
  SHADOW_PASSWORD_ITERATIONS,
} from "./src/shadow-password.js";

// ---------- ローカル定数のダミー秘密値（テストのためだけ。実在の値ではない） ----------
const TEST_SECRET_SK = "test-only-dummy-series-secret-sk-0123456789abcdef";
const TEST_SECRET_SHARED = "test-only-dummy-shared-secret-0123456789abcdef";
const TEST_STORAGE_KEY = "test-only-dummy-storage-master-key-0123456789abcdef";
const TEST_SA_EMAIL = "test-sa@y-filter-systems.iam.gserviceaccount.com";
const TEST_INTERNAL_KEY = "test-internal-key";
const ALLOWED_ORIGIN_LIST = "https://sk-hub.jp,https://account.sk-hub.jp,https://yeorm.sk-hub.jp,https://obang.sk-hub.jp";
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

// テスト用の使い捨て RSA 鍵（SA_PRIVATE_KEY。PR-A2 まで残る /v1/sk/firebase-token のカスタムトークン署名の形を試すためだけ。実在の鍵ではない・外にも出さない）
async function makeDummySaKeyPem() {
  const { privateKey } = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", privateKey));
  let bin = "";
  for (const b of der) bin += String.fromCharCode(b);
  const b64 = btoa(bin).replace(/(.{64})/g, "$1\n");
  return `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----\n`;
}
const TEST_SA_PRIVATE_KEY = await makeDummySaKeyPem();

// ---------- 新 Auth（auth.sk-hub.jp）の ES256 アクセストークン（テスト用の使い捨て鍵） ----------
const AUTH_JWKS_URL = "https://jwks.test/auth";
const authEcJwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
const authSigningJwk = { ...authEcJwk, kid: "auth-kid-1", alg: "ES256", use: "sig" };
const authJwkEnv = { AUTH_SIGNING_JWK: JSON.stringify(authSigningJwk) };
const authNowSec = () => Math.floor(Date.now() / 1000);
const authAccessPayload = (over = {}) => {
  const now = authNowSec();
  return {
    iss: "https://auth.sk-hub.jp", aud: "sk-hub", sub: "es256-sk-uid-1", iat: now, exp: now + 900, auth_time: now,
    token_use: "access", sid: "sid-1", email: "es256@example.com", email_verified: true, login_provider: "google",
    sso: true, google: true, ...over
  };
};
const authTokenFor = (over = {}) => signAuthJwt(authJwkEnv, authAccessPayload(over));

// 新 Auth（sk-hub-auth）＋ hub-data のモック（Phase 6 PR 6-17-A）。
//   ・AUTH_JWKS_URL … ES256 アクセストークンの公開鍵
//   ・data.sk-hub.jp/internal/… … accounts/{uid} の実在と hub_identities/{uid}.accountUid
//   ・auth.sk-hub.jp/internal/… … 新 Auth の内部 API（X-Internal-Key を確かめる）
//       credentials: [{ uid, email, password, accountUid }]（uid は identity_uid、accountUid は sk_uid。auth_credentials の控え）
//       sessions: [{ sid, uid }]（auth_sessions の控え。revoke で revoked_at が入る）
//   呼び出しは記録だけ（パスワードは長さだけ残す。値は残さない）
function newAuthBackend({ accounts = [], identities = {}, credentials = [], sessions = [], failStatus = null } = {}) {
  const calls = { jwks: 0, data: 0, verify: [], password: [], revokeAll: [] };
  const handler = async (url, init = {}) => {
    const header = (name) => {
      if (init.headers instanceof Headers) return init.headers.get(name) || "";
      const h = init.headers || {};
      return h[name] || h[name.toLowerCase()] || "";
    };
    if (url === AUTH_JWKS_URL) {
      calls.jwks += 1;
      return { status: 200, body: { keys: await authPublicJwksList(authJwkEnv) }, headers: { "Cache-Control": "public, max-age=300" } };
    }
    if (url.startsWith("https://data.sk-hub.jp/internal/")) {
      calls.data += 1;
      if (header("X-Internal-Key") !== TEST_INTERNAL_KEY) return { status: 403, body: { error: "forbidden" } };
      const pathname = new URL(url).pathname;
      let m;
      if ((m = /^\/internal\/accounts\/([^/]+)$/.exec(pathname))) {
        const uid = decodeURIComponent(m[1]);
        return { status: 200, body: { uid, account: accounts.includes(uid) ? { uid } : null } };
      }
      if ((m = /^\/internal\/identities\/([^/]+)$/.exec(pathname))) {
        const uid = decodeURIComponent(m[1]);
        const accountUid = identities[uid];
        const identity = accountUid ? { identityUid: uid, kind: "hub_id", email: "", emailVerified: true, accountUid, status: "active", createdAt: null, updatedAt: null, lastSignInAt: null } : null;
        return { status: 200, body: { identityUid: uid, identity } };
      }
      return { status: 404, body: { error: "not-found" } };
    }
    if (url.startsWith("https://auth.sk-hub.jp/internal/")) {
      if (header("X-Internal-Key") !== TEST_INTERNAL_KEY) return { status: 403, body: { error: "forbidden" } };
      const pathname = new URL(url).pathname;
      const body = JSON.parse(init.body || "{}");
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const accountUid = typeof body.account_uid === "string" ? body.account_uid : "";
      const findCred = () => (email && credentials.find((c) => c.email === email))
        || (accountUid && credentials.find((c) => c.uid === accountUid)) || null;
      const revokeSessions = (uid) => {
        let n = 0;
        for (const s of sessions) if (s.uid === uid && !s.revoked_at) { s.revoked_at = Date.now(); n += 1; }
        return n;
      };
      if (pathname === "/internal/password/verify") {
        calls.verify.push({ email, account_uid: accountUid, passwordLength: typeof body.password === "string" ? body.password.length : 0 });
        if (failStatus) return { status: failStatus, body: { error: "upstream" } };
        const cred = findCred();
        if (!cred) return { status: 200, body: { ok: true, result: "password_not_set", identity_uid: "", account_uid: "" } };
        if (cred.password !== body.password) return { status: 200, body: { ok: true, result: "invalid", identity_uid: cred.uid, account_uid: "" } };
        // 照合できたら、その資格情報の人の sk_uid（accountUid）を返す（本物の /internal/password/verify と同じ形）
        return { status: 200, body: { ok: true, result: "matched", identity_uid: cred.uid, account_uid: cred.accountUid || "" } };
      }
      if (pathname === "/internal/account/password") {
        calls.password.push({ email, account_uid: accountUid, currentPasswordLength: typeof body.current_password === "string" ? body.current_password.length : 0 });
        if (failStatus) return { status: failStatus, body: { error: "upstream" } };
        const cred = findCred();
        if (!cred) return { status: 409, body: { error: "password-not-set" } };
        if (accountUid && cred.accountUid !== accountUid) return { status: 401, body: { error: "invalid-credentials" } };
        if (cred.password !== body.current_password) return { status: 401, body: { error: "invalid-credentials" } };
        cred.password = body.new_password;
        const revoked = revokeSessions(cred.accountUid);
        return { status: 200, body: { ok: true, changed: true, revoked_sessions: revoked } };
      }
      if (pathname === "/internal/sessions/revoke-all") {
        calls.revokeAll.push({ account_uid: accountUid });
        if (failStatus) return { status: failStatus, body: { error: "upstream" } };
        return { status: 200, body: { ok: true, revoked_sessions: revokeSessions(accountUid) } };
      }
      return { status: 404, body: { error: "not-found" } };
    }
    throw new Error("unexpected fetch in test: " + url);
  };
  return { handler, calls, credentials, sessions };
}

// globalThis.fetch を差し替えて、外部通信なしで新 Auth / hub-data の応答を再現する
async function withFetch(mock, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    const res = await mock(url, init);
    if (res instanceof Response) return res;
    return new Response(JSON.stringify(res.body === undefined ? {} : res.body), {
      status: res.status || 200,
      headers: { "Content-Type": "application/json", ...(res.headers || {}) },
    });
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

// ---------- 最小の D1 シム（参照実装の tests/helpers/d1.mjs と同じ方式） ----------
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
  exec(sql) {
    this.raw.exec(sql);
  }
  prepare(sql) {
    const raw = this.raw;
    const api = {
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
    return api;
  }
  dumpAll() {
    const tables = this.raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    const out = {};
    for (const t of tables) out[t] = this.raw.prepare(`SELECT * FROM "${t}"`).all().map((r) => ({ ...r }));
    return out;
  }
}

const schema = await readFile(new URL("./schema.sql", import.meta.url), "utf8");

function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    SERIES_SECRET_SK: TEST_SECRET_SK,
    SERIES_AUTH_SECRET: TEST_SECRET_SHARED,
    STORAGE_MASTER_KEY: TEST_STORAGE_KEY,
    SERIES_TIMESTAMP_TOLERANCE_MS: "300000",
    ALLOWED_ORIGINS: ALLOWED_ORIGIN_LIST,
    INTERNAL_KEY: TEST_INTERNAL_KEY,
    // 新 Auth（auth.sk-hub.jp）の ES256 公開鍵（サービスバインディング AUTH の代わりに globalThis.fetch を差し替える）
    AUTH_SIGNING_JWK: JSON.stringify(authSigningJwk),
    AUTH_JWKS_URL,
    // PR-A2 まで残る /v1/sk/firebase-token のカスタムトークン署名用
    SA_EMAIL: TEST_SA_EMAIL,
    SA_PRIVATE_KEY: TEST_SA_PRIVATE_KEY,
    ...overrides,
  };
}

// 新しい DB と env の組を作る（テストごとに独立）
function setup(overrides = {}) {
  const db = new SqliteD1();
  db.exec(schema);
  return { db, env: makeEnv(db, overrides) };
}

// ---------- リクエストの補助 ----------
async function signed(path, payload, { env, ts = Date.now(), secret, signature, rawBody, method = "POST", workerImpl = worker, origin } = {}) {
  const body = rawBody !== undefined ? rawBody : JSON.stringify(payload ?? {});
  const timestamp = String(ts);
  const usedSecret = secret ?? env.SERIES_SECRET_SK ?? env.SERIES_AUTH_SECRET;
  const sig = signature !== undefined ? signature : await signRequest(usedSecret, timestamp, method, path, body);
  const headers = { "Content-Type": "application/json", "X-Artichoke-Series": "artichoke-account" };
  if (timestamp !== "none") headers["X-Artichoke-Timestamp"] = timestamp;
  if (sig !== "none") headers["X-Artichoke-Signature"] = sig;
  if (origin) headers.Origin = origin;
  const request = new Request("https://artichoke.sk-hub.jp" + path, { method, headers, body: method === "GET" ? undefined : body });
  return workerImpl.fetch(request, env);
}

function plainRequest(path, { method = "GET", origin, headers } = {}) {
  const h = { ...(origin ? { Origin: origin } : {}), ...(headers || {}) };
  return new Request("https://artichoke.sk-hub.jp" + path, { method, headers: h });
}

const callGet = (path, env) =>
  worker.fetch(new Request("https://artichoke.sk-hub.jp" + path, { method: "GET" }), env);

const jsonOf = async (res) => ({ status: res.status, body: await res.json() });

// ---------- DB の下ごしらえ ----------
async function seedAccount(db, { id = "sk_uid1", accountUid = "UID1", email = "sk1@example.com", name = "SK Tester" } = {}) {
  await db.prepare("INSERT INTO shadow_accounts (id, account_uid, email, name, created_at) VALUES (?,?,?,?,?)")
    .bind(id, accountUid, email, name, Date.now()).run();
}

const rawTokenOf = (tokenId) => `dummy-raw-token-for-${tokenId}`;

async function storeToken(env, { id = "sk_uid1", tokenId = "tok_0001", rawToken = rawTokenOf(tokenId), issuedAt = Date.now(), expiresAt = Date.now() + HOUR } = {}) {
  const tokenHash = await sha256Hex(rawToken);
  const res = await signed("/v1/artichoke/store-token-hash", { id, token_id: tokenId, token_hash: tokenHash, issued_at: issuedAt, expires_at: expiresAt }, { env });
  const parsed = await jsonOf(res);
  assert.equal(parsed.status, 200, `store-token-hash failed: ${JSON.stringify(parsed.body)}`);
  assert.equal(parsed.body.stored, true);
  return { tokenId, rawToken, tokenHash };
}

async function dataCall(env, { id = "sk_uid1", tokenId, rawToken, requestId, request, workerImpl } = {}) {
  const res = await signed("/v1/artichoke/data", {
    id, token_id: tokenId, token: rawToken, request_id: requestId, request,
  }, { env, workerImpl });
  return jsonOf(res);
}

let pass = 0;
let fail = 0;
const t = async (name, fn) => {
  try {
    await fn();
    pass += 1;
    console.log("ok   " + name);
  } catch (error) {
    fail += 1;
    console.log("FAIL " + name + " … " + (error && error.message ? error.message : error));
  }
};

// ===========================================================================
// 1. 署名検証（HMAC-SHA256・±5 分・定数時間比較）
// ===========================================================================

await t("署名: 正しい署名は通る（SERIES_SECRET_SK 優先）", async () => {
  const { env } = setup();
  const tokenHash = await sha256Hex("tok");
  const res = await signed("/v1/artichoke/store-token-hash", { id: "sk_uid1", token_id: "tok_sig_1", token_hash: tokenHash, issued_at: Date.now(), expires_at: Date.now() + HOUR }, { env });
  const { status, body } = await jsonOf(res);
  assert.equal(status, 200);
  assert.deepEqual(body, { ok: true, stored: true, token_id: "tok_sig_1", status: "active" });
});

await t("署名: SERIES_SECRET_SK が無ければ共有 SERIES_AUTH_SECRET で通る", async () => {
  const { env } = setup({ SERIES_SECRET_SK: undefined });
  const tokenHash = await sha256Hex("tok");
  const res = await signed("/v1/artichoke/store-token-hash", { id: "sk_uid1", token_id: "tok_sig_2", token_hash: tokenHash }, { env, secret: TEST_SECRET_SHARED });
  assert.equal(res.status, 200);
});

await t("署名: SERIES_SECRET_SK がある環境では共有シークレットの署名は通らない", async () => {
  const { env } = setup();
  const tokenHash = await sha256Hex("tok");
  const res = await signed("/v1/artichoke/store-token-hash", { id: "sk_uid1", token_id: "tok_sig_3", token_hash: tokenHash }, { env, secret: TEST_SECRET_SHARED });
  const { status, body } = await jsonOf(res);
  assert.equal(status, 401);
  assert.equal(body.error.code, "series_auth_invalid");
});

await t("署名: ヘッダー欠落・形式不正は 401 series_auth_required", async () => {
  const { env } = setup();
  const payload = { id: "sk_uid1" };
  // タイムスタンプなし
  let r = await signed("/v1/artichoke/revoke", payload, { env, ts: "none" });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error.code, "series_auth_required");
  // 署名なし
  r = await signed("/v1/artichoke/revoke", payload, { env, signature: "none" });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error.code, "series_auth_required");
  // 形式不正（大文字 hex・桁不足）
  r = await signed("/v1/artichoke/revoke", payload, { env, signature: "A".repeat(64) });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error.code, "series_auth_required");
  r = await signed("/v1/artichoke/revoke", payload, { env, signature: "abc" });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error.code, "series_auth_required");
});

await t("署名: 時刻が ±5 分を超えてずれていたら 401 series_auth_expired（過去・未来とも）", async () => {
  const { env } = setup();
  const payload = { id: "sk_uid1", token_id: "tok_sig_4", token_hash: "a".repeat(64) };
  const old = await signed("/v1/artichoke/revoke", payload, { env, ts: Date.now() - 6 * MINUTE });
  assert.equal(old.status, 401);
  assert.equal((await old.json()).error.code, "series_auth_expired");
  const future = await signed("/v1/artichoke/revoke", payload, { env, ts: Date.now() + 6 * MINUTE });
  assert.equal(future.status, 401);
  assert.equal((await future.json()).error.code, "series_auth_expired");
  // 4 分のずれは通る
  const ok = await signed("/v1/artichoke/revoke", payload, { env, ts: Date.now() - 4 * MINUTE });
  assert.equal(ok.status, 200);
});

await t("署名: 本文の 1 バイト改ざん・別ボディへの流用は 401 series_auth_invalid", async () => {
  const { env } = setup();
  const original = JSON.stringify({ id: "sk_uid1", token_id: "tok_sig_5", token_hash: "b".repeat(64) });
  const tampered = original.replace("sk_uid1", "sk_uid2");
  const ts = String(Date.now());
  const sig = await signRequest(TEST_SECRET_SK, ts, "POST", "/v1/artichoke/revoke", original);
  const res = await signed("/v1/artichoke/revoke", null, { env, ts: Number(ts), signature: sig, rawBody: tampered });
  const { status, body } = await jsonOf(res);
  assert.equal(status, 401);
  assert.equal(body.error.code, "series_auth_invalid");
});

await t("署名: 署名対象に pathname と search が含まれる", async () => {
  const { env } = setup();
  const body = JSON.stringify({ id: "sk_uid1" });
  const ts = String(Date.now());
  // search 付きで署名 → 認証は通り、ハンドラに届く（token が無いので 400 invalid_token_payload）
  const withSearch = await signRequest(TEST_SECRET_SK, ts, "POST", "/v1/artichoke/verify?x=1", body);
  let res = await signed("/v1/artichoke/verify?x=1", null, { env, ts: Number(ts), signature: withSearch, rawBody: body });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, "invalid_token_payload");
  // search を除いて署名 → 401 series_auth_invalid
  const withoutSearch = await signRequest(TEST_SECRET_SK, ts, "POST", "/v1/artichoke/verify", body);
  res = await signed("/v1/artichoke/verify?x=1", null, { env, ts: Number(ts), signature: withoutSearch, rawBody: body });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, "series_auth_invalid");
});

await t("署名: シークレット未設定は 503 series_auth_unavailable", async () => {
  const { env } = setup({ SERIES_SECRET_SK: undefined, SERIES_AUTH_SECRET: undefined });
  const res = await signed("/v1/artichoke/revoke", { id: "sk_uid1", token_hash: "c".repeat(64) }, { env, secret: "irrelevant-secret-for-the-test-0123456789" });
  const { status, body } = await jsonOf(res);
  assert.equal(status, 503);
  assert.equal(body.error.code, "series_auth_unavailable");
});

await t("共通: 本文が 400,000 文字を超えると 413、GET は 405、未知のパスは 404", async () => {
  const { env } = setup();
  const big = "x".repeat(400001);
  const res = await signed("/v1/artichoke/verify", null, { env, rawBody: big });
  assert.equal(res.status, 413);
  assert.equal((await res.json()).error.code, "request_too_large");

  const getRes = await callGet("/v1/artichoke/verify", env);
  assert.equal(getRes.status, 405);

  const missing = await signed("/v1/artichoke/unknown", {}, { env });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, "not_found");
});

await t("register: 署名なしは 401 series_auth_required、期限切れは expired、本文改ざんは invalid、秘密未設定は 503（404 にならない）", async () => {
  const { env } = setup();
  const payload = { id: "sk_abc123", password: "password-12345" };
  let r = await signed("/v1/artichoke/register", payload, { env, signature: "none" });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error.code, "series_auth_required");
  r = await signed("/v1/artichoke/register", payload, { env, ts: Date.now() - 6 * MINUTE });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error.code, "series_auth_expired");
  // 1 バイト改ざん
  const original = JSON.stringify(payload);
  const ts = String(Date.now());
  const sig = await signRequest(TEST_SECRET_SK, ts, "POST", "/v1/artichoke/register", original);
  r = await signed("/v1/artichoke/register", null, { env, ts: Number(ts), signature: sig, rawBody: original.replace("abc123", "abc124") });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error.code, "series_auth_invalid");
  // 秘密未設定
  const { env: bare } = setup({ SERIES_SECRET_SK: undefined, SERIES_AUTH_SECRET: undefined });
  r = await signed("/v1/artichoke/register", payload, { env: bare, secret: "irrelevant-secret-for-the-test-0123456789" });
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error.code, "series_auth_unavailable");
});

await t("register: GET は 405、JSON 不正は 400 invalid_json、不許可 Origin は 403（許可 Origin は反射して通る）", async () => {
  const { env } = setup();
  const getRes = await callGet("/v1/artichoke/register", env);
  assert.equal(getRes.status, 405);
  assert.equal((await getRes.json()).error.code, "method_not_allowed");
  let res = await signed("/v1/artichoke/register", null, { env, rawBody: "{not-json" });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, "invalid_json");
  res = await signed("/v1/artichoke/register", { id: "sk_abc123", password: "password-12345" }, { env, origin: "https://evil.example" });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error.code, "origin_not_allowed");
  res = await signed("/v1/artichoke/register", { id: "sk_origin_ok", password: "password-12345" }, { env, origin: "https://sk-hub.jp" });
  assert.equal(res.status, 201);
  assert.equal(res.headers.get("access-control-allow-origin"), "https://sk-hub.jp");
});

const REGISTER_PASSWORD = "Central-User-Password-1234";
const LONG_SHADOW_UID = "abcdefghijklmnopqrstuvwxy"; // 25 文字 → shadow_id は 28 文字（中央 /v1/auth/register の 20 文字上限超え）

await t("register: 正常登録は 201 registered:true・28 文字の shadow_id を受付・shadow_credentials に PBKDF2 ハッシュを保存し平文・salt・ハッシュを返さない", async () => {
  const { db, env } = setup();
  const id = `sk_${LONG_SHADOW_UID}`;
  assert.equal(id.length, 28);
  const res = await signed("/v1/artichoke/register", { id, password: REGISTER_PASSWORD, name: "  咲榮  " }, { env });
  const rawText = await res.clone().text();
  const { status, body } = await jsonOf(res);
  assert.equal(status, 201);
  assert.deepEqual(body, { ok: true, registered: true, user: { id, name: "咲榮" } });

  const account = await db.prepare("SELECT * FROM shadow_accounts WHERE id = ?").bind(id).first();
  assert.equal(account.account_uid, LONG_SHADOW_UID); // 小文字 uid の仮置き
  assert.equal(account.email, null);
  assert.equal(account.name, "咲榮");
  assert.ok(account.created_at > 0);
  assert.equal(account.last_login_at, null);

  const cred = await db.prepare("SELECT * FROM shadow_credentials WHERE shadow_id = ?").bind(id).first();
  assert.equal(cred.scheme, "pbkdf2-sha256");
  assert.equal(cred.iterations, 100000);
  assert.match(cred.salt, /^[A-Za-z0-9_-]{22}$/);        // base64url(16 バイト)
  assert.match(cred.password_hash, /^[A-Za-z0-9_-]{43}$/); // base64url(32 バイト)
  assert.notEqual(cred.password_hash, REGISTER_PASSWORD);
  assert.ok(cred.created_at > 0);

  // 応答・DB のどこにもリクエストの平文パスワード・salt・ハッシュを出さない（リクエストの password は保存しない）
  const dump = JSON.stringify(db.dumpAll());
  assert.equal(rawText.includes(REGISTER_PASSWORD), false);
  assert.equal(dump.includes(REGISTER_PASSWORD), false);
  assert.equal(rawText.includes(cred.salt), false);
  assert.equal(rawText.includes(cred.password_hash), false);
  assert.equal(rawText.includes("password"), false);
  assert.equal(dump.includes("pw_hash"), false);
});

await t("register: 重複登録は 409 id_exists で既存の行・資格情報（salt/hash）を書き換えない", async () => {
  const { db, env } = setup();
  const id = "sk_duplicate_1";
  const first = await signed("/v1/artichoke/register", { id, password: "first-password-1", name: "最初" }, { env });
  assert.equal(first.status, 201);
  const credBefore = await db.prepare("SELECT * FROM shadow_credentials WHERE shadow_id = ?").bind(id).first();

  const again = await signed("/v1/artichoke/register", { id, password: "second-password-2", name: "上書き" }, { env });
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error.code, "id_exists");
  const credAfter = await db.prepare("SELECT * FROM shadow_credentials WHERE shadow_id = ?").bind(id).first();
  assert.deepEqual(credAfter, credBefore);
  assert.equal((await db.prepare("SELECT name FROM shadow_accounts WHERE id = ?").bind(id).first()).name, "最初");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_accounts").first()).n, 1);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_credentials").first()).n, 1);

  // /v1/shadow/from-firebase で先に作られた shadow への register も 409 id_exists
  await seedAccount(db, { id: "sk_firebaselinked", accountUid: "FirebaseLinked", email: "f@example.com", name: "F" });
  const res = await signed("/v1/artichoke/register", { id: "sk_firebaselinked", password: "password-12345" }, { env });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "id_exists");
});

await t("register: 不正入力は 400 invalid_id / invalid_password（欠落・非文字列・sk_ なし・不正文字・65 文字・password 7/129 文字・配列/null 本文）", async () => {
  const { db, env } = setup();
  const bad = async (payload, code, rawBody) => {
    const res = await signed("/v1/artichoke/register", payload, { env, ...(rawBody !== undefined ? { rawBody } : {}) });
    const body = await res.json();
    assert.equal(res.status, 400, `${JSON.stringify(payload ?? rawBody)} → ${res.status} ${JSON.stringify(body)}`);
    assert.equal(body.error.code, code);
  };
  await bad({}, "invalid_id");
  await bad({ id: 123, password: "password-12345" }, "invalid_id");
  await bad({ id: "sk_", password: "password-12345" }, "invalid_id");           // 接頭辞の後ろが空
  await bad({ id: "no_prefix", password: "password-12345" }, "invalid_id");     // sk_ で始まらない
  await bad({ id: "sk_bad id", password: "password-12345" }, "invalid_id");     // 許可外文字
  await bad({ id: "sk_" + "a".repeat(62), password: "password-12345" }, "invalid_id"); // 65 文字
  await bad({ id: "sk_ok1", password: "short7!" }, "invalid_password");         // 7 文字
  await bad({ id: "sk_ok1", password: "p".repeat(129) }, "invalid_password");  // 129 文字
  await bad({ id: "sk_ok1", password: 12345678 }, "invalid_password");         // 非文字列
  await bad({ id: "sk_ok1", password: "" }, "invalid_password");
  await bad(null, "invalid_id", "[]");   // JSON 配列
  await bad(null, "invalid_id", "null"); // JSON null
  // 400 になった入力では 1 行も作られない
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_accounts").first()).n, 0);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_credentials").first()).n, 0);
});

await t("register: 64 文字ちょうどの id・8 文字ちょうどの password・password 省略は受け付ける（name は trim し 80 文字で切り詰め・空白のみは null）", async () => {
  const { db, env } = setup();
  const id64 = "sk_" + "a".repeat(61);
  assert.equal(id64.length, 64);
  let res = await signed("/v1/artichoke/register", { id: id64, password: "12345678" }, { env });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).user.name, null);

  // password 省略でも登録できる（SK は Firebase 認証なのでリクエストの password は資格情報にしない）
  res = await signed("/v1/artichoke/register", { id: "sk_no_password" }, { env });
  assert.equal(res.status, 201);
  const cred = await db.prepare("SELECT scheme FROM shadow_credentials WHERE shadow_id = ?").bind("sk_no_password").first();
  assert.equal(cred.scheme, "pbkdf2-sha256");

  // name: 前後空白を trim し 80 文字で切り詰め
  res = await signed("/v1/artichoke/register", { id: "sk_long_name", password: "password-12345", name: "  " + "あ".repeat(100) + "  " }, { env });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).user.name, "あ".repeat(80));
  assert.equal((await db.prepare("SELECT name FROM shadow_accounts WHERE id = ?").bind("sk_long_name").first()).name, "あ".repeat(80));

  // 空白だけの name は null
  res = await signed("/v1/artichoke/register", { id: "sk_blank_name", password: "password-12345", name: "   " }, { env });
  assert.equal((await res.json()).user.name, null);
});

await t("shadow-password: 乱数パスワードは毎回異なる 256 bit・PBKDF2 は salt 付きで照合でき、salt が違えば同じパスワードでも別ハッシュ", async () => {
  const p1 = generateShadowPassword();
  const p2 = generateShadowPassword();
  assert.match(p1, /^[A-Za-z0-9_-]{43}$/);
  assert.match(p2, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(p1, p2);

  const rec1 = await hashShadowPassword("dummy-pass-123");
  const rec2 = await hashShadowPassword("dummy-pass-123");
  assert.equal(rec1.scheme, SHADOW_PASSWORD_SCHEME);
  assert.equal(rec1.iterations, SHADOW_PASSWORD_ITERATIONS);
  assert.equal(rec1.iterations, 100000);
  assert.notEqual(rec1.salt, rec2.salt);
  assert.notEqual(rec1.passwordHash, rec2.passwordHash);
  assert.equal(await verifyShadowPassword("dummy-pass-123", rec1), true);
  assert.equal(await verifyShadowPassword("dummy-pass-123", rec2), true);
  assert.equal(await verifyShadowPassword("dummy-pass-124", rec1), false);
  assert.equal(await verifyShadowPassword("dummy-pass-123", { ...rec1, scheme: "plain" }), false);
  assert.equal(await verifyShadowPassword("dummy-pass-123", { ...rec1, salt: "!!!" }), false);
  assert.equal(await verifyShadowPassword("dummy-pass-123", { ...rec1, passwordHash: rec1.passwordHash.slice(0, 10) }), false);
  assert.equal(JSON.stringify(rec1).includes("dummy-pass-123"), false);
});

// ===========================================================================
// 2. verify
// ===========================================================================

await t("verify: 存在する shadow + passkey.verified → active になり user を返す", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1", name: "咲榮" });
  const tokenHash = await sha256Hex("raw-token-verify-1");
  const res = await signed("/v1/artichoke/verify", {
    id: "sk_uid1", mode: "passkey", passkey: { credential_id: "cred-1", verified: true },
    token_id: "tok_verify_1", token_hash: tokenHash, issued_at: Date.now(), expires_at: Date.now() + HOUR,
  }, { env });
  const { status, body } = await jsonOf(res);
  assert.equal(status, 200);
  assert.deepEqual(body, { ok: true, verified: true, user: { id: "sk_uid1", name: "咲榮" }, token_id: "tok_verify_1" });
  const row = await db.prepare("SELECT status FROM artichoke_tokens WHERE token_id = ?").bind("tok_verify_1").first();
  assert.equal(row.status, "active");
});

await t("verify: パスキー未検証・未登録 ID は 401 invalid_credentials で pending 行を残さない", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1" });
  const countPending = async () => (await db.prepare("SELECT COUNT(*) AS n FROM artichoke_tokens").first()).n;

  // passkey.verified === false
  let res = await signed("/v1/artichoke/verify", {
    id: "sk_uid1", mode: "passkey", passkey: { credential_id: "cred-1", verified: false },
    token_id: "tok_v_fail_1", token_hash: "1".repeat(64),
  }, { env });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, "invalid_credentials");
  assert.equal(await countPending(), 0);

  // shadow_accounts に無い ID
  res = await signed("/v1/artichoke/verify", {
    id: "sk_unknown", mode: "passkey", passkey: { verified: true },
    token_id: "tok_v_fail_2", token_hash: "2".repeat(64),
  }, { env });
  assert.equal(res.status, 401);
  assert.equal(await countPending(), 0);

});

await t("verify: password は新 Auth の内部 API（/internal/password/verify）で照合し、この shadow のものなら active（パスワードは保存しない）", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1", accountUid: "UID1", email: "sk1@example.com" });
  const backend = newAuthBackend({
    credentials: [{ uid: "identity_uid_1", email: "sk1@example.com", password: "correct-horse-battery", accountUid: "UID1" }],
  });
  const { status, body } = await withFetch(backend.handler, async () => jsonOf(await signed("/v1/artichoke/verify", {
    id: "sk_uid1", mode: "password", password: "correct-horse-battery",
    token_id: "tok_pw_1", token_hash: "a".repeat(64), issued_at: Date.now(), expires_at: Date.now() + HOUR,
  }, { env })));
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.verified, true);
  assert.equal(body.user.id, "sk_uid1");
  assert.equal(body.token_id, "tok_pw_1");
  assert.equal(backend.calls.verify.length, 1);
  assert.equal(backend.calls.verify[0].email, "sk1@example.com");
  assert.equal(backend.calls.verify[0].account_uid, "UID1");
  assert.equal(backend.calls.verify[0].passwordLength, "correct-horse-battery".length);
  const row = await db.prepare("SELECT status FROM artichoke_tokens WHERE token_id = ?").bind("tok_pw_1").first();
  assert.equal(row.status, "active");
  // パスワードはどこにも残さない
  const dump = JSON.stringify(db.dumpAll());
  assert.equal(dump.includes("correct-horse-battery"), false);
});

await t("verify: password は shadow_firebase_links のリンク（identity_uid）でも一致を認める", async () => {
  const { db, env } = setup();
  // shadow_accounts.account_uid は大文字小文字の分からない仮置き（register 直後など）でも、リンクがこの shadow にあれば通る
  await seedAccount(db, { id: "sk_uid1", accountUid: "uid1", email: "sk1@example.com" });
  await db.prepare("INSERT INTO shadow_firebase_links (firebase_uid, shadow_id, created_at) VALUES (?,?,?)").bind("identity_uid_1", "sk_uid1", Date.now()).run();
  const backend = newAuthBackend({
    credentials: [{ uid: "identity_uid_1", email: "sk1@example.com", password: "correct-horse-battery", accountUid: "UID1" }],
  });
  const { status, body } = await withFetch(backend.handler, async () => jsonOf(await signed("/v1/artichoke/verify", {
    id: "sk_uid1", mode: "password", password: "correct-horse-battery",
    token_id: "tok_pw_link_1", token_hash: "a".repeat(64),
  }, { env })));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.verified, true);
});

await t("verify: password が誤り・リンクが別 shadow・パスワード未設定・INTERNAL_KEY 未設定は昇格しない（pending を残さない）", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1", accountUid: "UID1", email: "sk1@example.com" });
  await seedAccount(db, { id: "sk_other", accountUid: "OTHERUID", email: "other@example.com" });
  await db.prepare("INSERT INTO shadow_firebase_links (firebase_uid, shadow_id, created_at) VALUES (?,?,?)").bind("identity_uid_1", "sk_other", Date.now()).run();
  const countAll = async () => (await db.prepare("SELECT COUNT(*) AS n FROM artichoke_tokens").first()).n;

  // 誤ったパスワード（新 Auth は result: invalid）
  const wrong = newAuthBackend({
    credentials: [{ uid: "identity_uid_1", email: "sk1@example.com", password: "right-password", accountUid: "OTHERUID" }],
  });
  let res = await withFetch(wrong.handler, () => signed("/v1/artichoke/verify", {
    id: "sk_uid1", mode: "password", password: "wrong-password",
    token_id: "tok_pw_2", token_hash: "b".repeat(64),
  }, { env }));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, "invalid_credentials");
  assert.equal(await countAll(), 0);

  // パスワードは合うが、その資格情報は別の shadow（hub_identities の accountUid が OTHERUID・リンクも sk_other）
  const other = newAuthBackend({
    credentials: [{ uid: "identity_uid_1", email: "sk1@example.com", password: "right-password", accountUid: "OTHERUID" }],
  });
  res = await withFetch(other.handler, () => signed("/v1/artichoke/verify", {
    id: "sk_uid1", mode: "password", password: "right-password",
    token_id: "tok_pw_3", token_hash: "c".repeat(64),
  }, { env }));
  assert.equal(res.status, 401);
  assert.equal(await countAll(), 0);

  // 資格情報が無い（Google などの OAuth だけ）→ password_not_set として 401（pending を残さない）
  const noPassword = newAuthBackend({});
  res = await withFetch(noPassword.handler, () => signed("/v1/artichoke/verify", {
    id: "sk_uid1", mode: "password", password: "right-password",
    token_id: "tok_pw_5", token_hash: "e".repeat(64),
  }, { env }));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, "invalid_credentials");
  assert.equal(await countAll(), 0);

  // INTERNAL_KEY 未設定 → 503 auth_not_configured（設定不備。資格情報の誤りとして扱わない）
  const bare = { ...env, INTERNAL_KEY: undefined };
  res = await signed("/v1/artichoke/verify", {
    id: "sk_uid1", mode: "password", password: "right-password",
    token_id: "tok_pw_4", token_hash: "d".repeat(64),
  }, { env: bare });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error.code, "auth_not_configured");
  assert.equal(await countAll(), 0);

  // 新 Auth が落ちている（502）→ 503 ではなく 502 auth_unavailable（資格情報の誤りにしない）
  const failing = newAuthBackend({ failStatus: 500 });
  res = await withFetch(failing.handler, () => signed("/v1/artichoke/verify", {
    id: "sk_uid1", mode: "password", password: "right-password",
    token_id: "tok_pw_6", token_hash: "f".repeat(64),
  }, { env }));
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error.code, "auth_unavailable");
  assert.equal(await countAll(), 0);
});

await t("verify: both は password と passkey.verified の両方が揃ったときだけ成功する", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1", accountUid: "UID1", email: "sk1@example.com" });
  const backend = newAuthBackend({
    credentials: [{ uid: "identity_uid_1", email: "sk1@example.com", password: "both-password", accountUid: "UID1" }],
  });
  const both = (tokenId, passkeyVerified) => withFetch(backend.handler, () => signed("/v1/artichoke/verify", {
    id: "sk_uid1", mode: "both", password: "both-password", passkey: { credential_id: "cred-1", verified: passkeyVerified },
    token_id: tokenId, token_hash: "e".repeat(64),
  }, { env }));
  assert.equal((await both("tok_both_1", false)).status, 401);
  const ok = await both("tok_both_2", true);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).verified, true);
});

await t("verify: revoked の token_id は 409 token_revoked、token_hash 不一致は 409 token_conflict", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1" });
  const { tokenHash } = await storeToken(env, { tokenId: "tok_v_conflict" });
  // token_hash 不一致
  let res = await signed("/v1/artichoke/verify", {
    id: "sk_uid1", mode: "passkey", passkey: { verified: true },
    token_id: "tok_v_conflict", token_hash: "f".repeat(64),
  }, { env });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "token_conflict");
  // 別ユーザーの token_id
  res = await signed("/v1/artichoke/verify", {
    id: "sk_uid2", mode: "passkey", passkey: { verified: true },
    token_id: "tok_v_conflict", token_hash: tokenHash,
  }, { env });
  assert.equal(res.status, 409);
  // revoke してから
  await signed("/v1/artichoke/revoke", { id: "sk_uid1", token_id: "tok_v_conflict" }, { env });
  res = await signed("/v1/artichoke/verify", {
    id: "sk_uid1", mode: "passkey", passkey: { verified: true },
    token_id: "tok_v_conflict", token_hash: tokenHash,
  }, { env });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "token_revoked");
  const row = await db.prepare("SELECT status FROM artichoke_tokens WHERE token_id = ?").bind("tok_v_conflict").first();
  assert.equal(row.status, "revoked");
});

await t("verify: mode 分岐はプラガブル（createWorker({ verifyModes }) でブートストラップ方式を差し替えられる）", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_boot" });
  const custom = createWorker({
    verifyModes: {
      ticket: async ({ id, body }) => ({ verified: id === "sk_boot" && typeof body.ticket === "string" && body.ticket.startsWith("dummy-ticket-") }),
    },
  });
  // 既存の passkey は既定のまま動く
  const passkeyOk = await signed("/v1/artichoke/verify", {
    id: "sk_boot", mode: "passkey", passkey: { verified: true }, token_id: "tok_pl_1", token_hash: "a".repeat(64),
  }, { env, workerImpl: custom });
  assert.equal(passkeyOk.status, 200);
  // 追加した独自 mode が動く（(a) の方式が決まったらこんな形で足せる）
  const ticketOk = await signed("/v1/artichoke/verify", {
    id: "sk_boot", mode: "ticket", ticket: "dummy-ticket-abc", token_id: "tok_pl_2", token_hash: "b".repeat(64),
  }, { env, workerImpl: custom });
  assert.equal(ticketOk.status, 200);
  assert.equal((await ticketOk.json()).verified, true);
  const ticketNg = await signed("/v1/artichoke/verify", {
    id: "sk_boot", mode: "ticket", ticket: "wrong", token_id: "tok_pl_3", token_hash: "c".repeat(64),
  }, { env, workerImpl: custom });
  assert.equal(ticketNg.status, 401);
  // 既定の worker には 'ticket' は無いので 401
  const defaultNg = await signed("/v1/artichoke/verify", {
    id: "sk_boot", mode: "ticket", ticket: "dummy-ticket-abc", token_id: "tok_pl_4", token_hash: "d".repeat(64),
  }, { env });
  assert.equal(defaultNg.status, 401);
  const pending = await db.prepare("SELECT COUNT(*) AS n FROM artichoke_tokens WHERE status = 'pending'").first();
  assert.equal(pending.n, 0);
});

// ===========================================================================
// 3. store-token-hash
// ===========================================================================

await t("store-token-hash: 同じリクエストを 3 回（リトライ相当）送っても 1 行のまま・毎回 ok", async () => {
  const { db, env } = setup();
  const tokenHash = await sha256Hex("raw-token-retry");
  const payload = { id: "sk_uid1", token_id: "tok_retry_1", token_hash: tokenHash, issued_at: Date.now(), expires_at: Date.now() + HOUR };
  for (let i = 0; i < 3; i++) {
    const { status, body } = await jsonOf(await signed("/v1/artichoke/store-token-hash", payload, { env }));
    assert.equal(status, 200);
    assert.deepEqual(body, { ok: true, stored: true, token_id: "tok_retry_1", status: "active" });
  }
  const rows = (await db.prepare("SELECT * FROM artichoke_tokens WHERE token_id = ?").bind("tok_retry_1").all()).results;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "active");
  assert.equal(rows[0].token_hash, tokenHash);
});

await t("store-token-hash: revoked の token_id は 409 token_revoked で復活させない", async () => {
  const { db, env } = setup();
  const { tokenHash } = await storeToken(env, { tokenId: "tok_revive" });
  const r1 = await signed("/v1/artichoke/revoke", { id: "sk_uid1", token_id: "tok_revive" }, { env });
  assert.equal(r1.status, 200);
  const res = await signed("/v1/artichoke/store-token-hash", {
    id: "sk_uid1", token_id: "tok_revive", token_hash: tokenHash, issued_at: Date.now(), expires_at: Date.now() + HOUR,
  }, { env });
  const { status, body } = await jsonOf(res);
  assert.equal(status, 409);
  assert.equal(body.error.code, "token_revoked");
  const row = await db.prepare("SELECT status FROM artichoke_tokens WHERE token_id = ?").bind("tok_revive").first();
  assert.equal(row.status, "revoked");
});

await t("store-token-hash: 同じ token_id に違う payload は 409 token_conflict", async () => {
  const { env } = setup();
  const { tokenHash } = await storeToken(env, { id: "sk_uid1", tokenId: "tok_conflict_2" });
  // 違う user
  let res = await signed("/v1/artichoke/store-token-hash", {
    id: "sk_uid2", token_id: "tok_conflict_2", token_hash: tokenHash, issued_at: Date.now(), expires_at: Date.now() + HOUR,
  }, { env });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "token_conflict");
  // 違う hash
  res = await signed("/v1/artichoke/store-token-hash", {
    id: "sk_uid1", token_id: "tok_conflict_2", token_hash: "a".repeat(64), issued_at: Date.now(), expires_at: Date.now() + HOUR,
  }, { env });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "token_conflict");
});

await t("store-token-hash: 他系列ユーザーの id もそのまま入る（shadow_accounts には作らない）", async () => {
  const { db, env } = setup();
  await storeToken(env, { id: "sentaro_user", tokenId: "tok_other_series" });
  const row = await db.prepare("SELECT user_id, status FROM artichoke_tokens WHERE token_id = ?").bind("tok_other_series").first();
  assert.equal(row.user_id, "sentaro_user");
  assert.equal(row.status, "active");
  const shadow = await db.prepare("SELECT COUNT(*) AS n FROM shadow_accounts").first();
  assert.equal(shadow.n, 0);
});

// ===========================================================================
// 4. data（トークン検証・重複排除・ストレージ・ガード・migrate）
// ===========================================================================

await t("data: 未知の token_id・pending のトークンは 401 token_invalid", async () => {
  const { db, env } = setup();
  let { body } = await dataCall(env, { tokenId: "tok_absent", rawToken: "raw", requestId: "req_unknown_01", request: { path: "/v1/storage/list" } });
  assert.equal(body.error.code, "token_invalid");
  await db.prepare("INSERT INTO artichoke_tokens (token_id, user_id, series_id, token_hash, issued_at, expires_at, status, created_at) VALUES (?,?,?,?,?,?,'pending',?)")
    .bind("tok_pending_1", "sk_uid1", "sk", await sha256Hex("raw"), Date.now(), Date.now() + HOUR, Date.now()).run();
  ({ body } = await dataCall(env, { tokenId: "tok_pending_1", rawToken: "raw", requestId: "req_unknown_02", request: { path: "/v1/storage/list" } }));
  assert.equal(body.error.code, "token_invalid");
});

await t("data: revoked は 401 token_revoked、期限切れは expired に更新して 401 token_expired、ハッシュ不一致は 401 token_invalid", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1" });
  const revoked = await storeToken(env, { tokenId: "tok_d_revoked" });
  await signed("/v1/artichoke/revoke", { id: "sk_uid1", token_id: "tok_d_revoked" }, { env });
  let r = await dataCall(env, { tokenId: revoked.tokenId, rawToken: revoked.rawToken, requestId: "req_revoked_01", request: { path: "/v1/storage/list" } });
  assert.equal(r.status, 401);
  assert.equal(r.body.error.code, "token_revoked");

  const expired = await storeToken(env, { tokenId: "tok_d_expired", expiresAt: Date.now() - 1000 });
  r = await dataCall(env, { tokenId: expired.tokenId, rawToken: expired.rawToken, requestId: "req_expired_01", request: { path: "/v1/storage/list" } });
  assert.equal(r.status, 401);
  assert.equal(r.body.error.code, "token_expired");
  const row = await db.prepare("SELECT status FROM artichoke_tokens WHERE token_id = ?").bind("tok_d_expired").first();
  assert.equal(row.status, "expired");
  // 2 回目は active ではないので token_invalid
  r = await dataCall(env, { tokenId: expired.tokenId, rawToken: expired.rawToken, requestId: "req_expired_02", request: { path: "/v1/storage/list" } });
  assert.equal(r.body.error.code, "token_invalid");

  const good = await storeToken(env, { tokenId: "tok_d_good" });
  r = await dataCall(env, { tokenId: good.tokenId, rawToken: "wrong-raw-token", requestId: "req_badhash_01", request: { path: "/v1/storage/list" } });
  assert.equal(r.status, 401);
  assert.equal(r.body.error.code, "token_invalid");
});

await t("data: 同一 request_id の 3 回リトライで処理は 1 回だけ（2 回目以降は最小メタの replay）", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1" });
  const tok = await storeToken(env, { tokenId: "tok_dedup_1" });
  const req = { method: "PUT", path: "/v1/storage/put", body: { path: "notes/hello.txt", value: "hello-dedup" } };

  // 1 回目: 処理される
  const first = await dataCall(env, { tokenId: tok.tokenId, rawToken: tok.rawToken, requestId: "req_retry_0001", request: req });
  assert.equal(first.status, 200);
  assert.equal(first.body.ok, true);
  assert.equal(first.body.request_id, "req_retry_0001");
  assert.equal(first.body.status, 200);
  assert.equal(first.body.data.ok, true);
  assert.equal(first.body.data.stored, true);
  assert.equal("dedup" in first.body, false);
  assert.equal("replayed" in first.body, false);

  // 処理は 1 回だけだったことを確かめるため、保存行の updated_at を固定してから再送する
  await db.prepare("UPDATE artichoke_storage SET updated_at = 111 WHERE user_id = ? AND path = ?").bind("sk_uid1", "notes/hello.txt").run();
  const cipherBefore = (await db.prepare("SELECT value_ciphertext FROM artichoke_storage WHERE user_id = ? AND path = ?").bind("sk_uid1", "notes/hello.txt").first()).value_ciphertext;

  for (let i = 0; i < 2; i++) {
    const replay = await dataCall(env, { tokenId: tok.tokenId, rawToken: tok.rawToken, requestId: "req_retry_0001", request: req });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.ok, true);
    assert.equal(replay.body.dedup, true);
    assert.equal(replay.body.replayed, true);
    assert.equal(replay.body.status, 200);
    assert.equal(replay.body.request_id, "req_retry_0001");
    assert.equal("data" in replay.body, false, "replay は本文を返さない");
  }
  const after = await db.prepare("SELECT updated_at, value_ciphertext FROM artichoke_storage WHERE user_id = ? AND path = ?").bind("sk_uid1", "notes/hello.txt").first();
  assert.equal(after.updated_at, 111, "再実行されていない（updated_at が変わらない）");
  assert.equal(after.value_ciphertext, cipherBefore);

  // artichoke_request_dedup に残るのは最小メタだけ（本文・値・生トークンを含まない）
  const dedupRow = await db.prepare("SELECT status, response_json, response_status FROM artichoke_request_dedup WHERE request_id = ?").bind("req_retry_0001").first();
  assert.equal(dedupRow.status, "done");
  assert.equal(dedupRow.response_status, 200);
  const meta = JSON.parse(dedupRow.response_json);
  assert.deepEqual(Object.keys(meta).sort(), ["dedup", "ok", "status"]);
  assert.equal(meta.ok, true);
  assert.equal(meta.status, 200);
  assert.equal(dedupRow.response_json.includes("hello-dedup"), false);
  assert.equal(dedupRow.response_json.includes(tok.rawToken), false);
});

await t("data: 他ユーザーの request_id は 409 request_id_conflict、処理中は 409 request_in_progress", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1" });
  await seedAccount(db, { id: "sk_uid2", accountUid: "UID2", email: "sk2@example.com" });
  const tok1 = await storeToken(env, { id: "sk_uid1", tokenId: "tok_conf_1" });
  const tok2 = await storeToken(env, { id: "sk_uid2", tokenId: "tok_conf_2" });

  await dataCall(env, { id: "sk_uid1", tokenId: tok1.tokenId, rawToken: tok1.rawToken, requestId: "req_shared_01", request: { method: "PUT", path: "/v1/storage/put", body: { path: "a.txt", value: "1" } } });
  const conflict = await dataCall(env, { id: "sk_uid2", tokenId: tok2.tokenId, rawToken: tok2.rawToken, requestId: "req_shared_01", request: { method: "PUT", path: "/v1/storage/put", body: { path: "a.txt", value: "2" } } });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, "request_id_conflict");

  await db.prepare("INSERT INTO artichoke_request_dedup (request_id, user_id, token_id, status, created_at) VALUES (?,?,?,'processing',?)")
    .bind("req_processing_01", "sk_uid1", tok1.tokenId, Date.now()).run();
  const inProgress = await dataCall(env, { id: "sk_uid1", tokenId: tok1.tokenId, rawToken: tok1.rawToken, requestId: "req_processing_01", request: { path: "/v1/storage/list" } });
  assert.equal(inProgress.status, 409);
  assert.equal(inProgress.body.error.code, "request_in_progress");
});

await t("data: 24 時間を超えた dedup 行は次の要求時に掃除され、同じ request_id でも処理し直す", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1" });
  const tok = await storeToken(env, { tokenId: "tok_ttl_1" });
  const put = (value) => ({ method: "PUT", path: "/v1/storage/put", body: { path: "ttl.txt", value } });
  const first = await dataCall(env, { tokenId: tok.tokenId, rawToken: tok.rawToken, requestId: "req_old_00001", request: put("old-value") });
  assert.equal(first.body.data.stored, true);

  // 25 時間前の done 行に付け替える（本来は窓を待つところを直接いじる）
  const oldCreated = Date.now() - 25 * HOUR;
  await db.prepare("UPDATE artichoke_request_dedup SET created_at = ? WHERE request_id = ?").bind(oldCreated, "req_old_00001").run();
  await db.prepare("INSERT INTO artichoke_request_dedup (request_id, user_id, token_id, status, response_json, response_status, created_at) VALUES (?,?,?,'done',?,?,?)")
    .bind("req_stale_0001", "sk_uid1", tok.tokenId, JSON.stringify({ dedup: true, status: 200, ok: true }), 200, oldCreated).run();
  // 23 時間前の done 行は残る（再送なので replay）
  const recentCreated = Date.now() - 23 * HOUR;
  await db.prepare("INSERT INTO artichoke_request_dedup (request_id, user_id, token_id, status, response_json, response_status, created_at) VALUES (?,?,?,'done',?,?,?)")
    .bind("req_recent_0001", "sk_uid1", tok.tokenId, JSON.stringify({ dedup: true, status: 200, ok: true }), 200, recentCreated).run();

  // 同じ request_id で再送 → 古い行は掃除され、処理し直される（replay ではない）
  const again = await dataCall(env, { tokenId: tok.tokenId, rawToken: tok.rawToken, requestId: "req_old_00001", request: put("new-value") });
  assert.equal(again.status, 200);
  assert.equal(again.body.ok, true);
  assert.equal("replayed" in again.body, false);
  assert.equal(again.body.data && again.body.data.stored, true);
  const rowAfter = await db.prepare("SELECT created_at FROM artichoke_request_dedup WHERE request_id = ?").bind("req_old_00001").first();
  assert.ok(rowAfter.created_at > oldCreated, "新しい行に置き換わっている");

  // 古い行は掃除されている / 23 時間前の行は残っている
  const stale = await db.prepare("SELECT COUNT(*) AS n FROM artichoke_request_dedup WHERE request_id = ?").bind("req_stale_0001").first();
  assert.equal(stale.n, 0);
  const recent = await db.prepare("SELECT COUNT(*) AS n FROM artichoke_request_dedup WHERE request_id = ?").bind("req_recent_0001").first();
  assert.equal(recent.n, 1);

  // 23 時間前の done 行は replay になる
  const replay = await dataCall(env, { tokenId: tok.tokenId, rawToken: tok.rawToken, requestId: "req_recent_0001", request: put("x") });
  assert.equal(replay.body.dedup, true);
  assert.equal(replay.body.replayed, true);
});

await t("data: 値が 100,000 文字を超えると data.status 413（HTTP は 200 のエンベロープ）", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1" });
  const tok = await storeToken(env, { tokenId: "tok_large_1" });
  const tooBig = await dataCall(env, { tokenId: tok.tokenId, rawToken: tok.rawToken, requestId: "req_large_0001", request: { method: "PUT", path: "/v1/storage/put", body: { path: "big.txt", value: "x".repeat(100001) } } });
  assert.equal(tooBig.status, 200);
  assert.equal(tooBig.body.ok, true);
  assert.equal(tooBig.body.status, 413);
  assert.equal(tooBig.body.data.ok, false);
  assert.equal(tooBig.body.data.error.code, "value_too_large");
  const rows = await db.prepare("SELECT COUNT(*) AS n FROM artichoke_storage").first();
  assert.equal(rows.n, 0);

  // ちょうど 100,000 文字は受け付ける
  const exact = await dataCall(env, { tokenId: tok.tokenId, rawToken: tok.rawToken, requestId: "req_large_0002", request: { method: "PUT", path: "/v1/storage/put", body: { path: "exact.txt", value: "y".repeat(100000) } } });
  assert.equal(exact.body.status, 200);
  assert.equal(exact.body.data.stored, true);
});

await t("storage ガード: shadow_accounts に無い user_id（他系列）の /v1/storage/* は 403 series_account_mismatch", async () => {
  const { db, env } = setup();
  await storeToken(env, { id: "other_series_user", tokenId: "tok_guard_1" });

  const put = await dataCall(env, {
    id: "other_series_user", tokenId: "tok_guard_1", rawToken: rawTokenOf("tok_guard_1"), requestId: "req_guard_0001",
    request: { method: "PUT", path: "/v1/storage/put", body: { path: "steal.txt", value: "nope" } },
  });
  assert.equal(put.status, 403);
  assert.equal(put.body.error.code, "series_account_mismatch");
  const list = await dataCall(env, {
    id: "other_series_user", tokenId: "tok_guard_1", rawToken: rawTokenOf("tok_guard_1"), requestId: "req_guard_0002",
    request: { path: "/v1/storage/list" },
  });
  assert.equal(list.status, 403);
  assert.equal(list.body.error.code, "series_account_mismatch");
  const rows = await db.prepare("SELECT COUNT(*) AS n FROM artichoke_storage").first();
  assert.equal(rows.n, 0);
  // 非 storage パス（/v1/migrate）はガードの対象外で no-op を返す
  const migrate = await dataCall(env, {
    id: "other_series_user", tokenId: "tok_guard_1", rawToken: rawTokenOf("tok_guard_1"), requestId: "req_guard_0003",
    request: { method: "POST", path: "/v1/migrate", body: {} },
  });
  assert.equal(migrate.status, 200);
  assert.equal(migrate.body.data.ok, true);
});

await t("storage: SK 所有 ID は put/get/list/delete が動き、値は暗号化されて保存される", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1" });
  const tok = await storeToken(env, { tokenId: "tok_store_1" });
  const base = { tokenId: tok.tokenId, rawToken: tok.rawToken };

  const put = await dataCall(env, { ...base, requestId: "req_store_0001", request: { method: "PUT", path: "/v1/storage/put", body: { path: "docs/hello.txt", value: "こんにちは" } } });
  assert.equal(put.status, 200);
  assert.equal(put.body.status, 200);
  assert.equal(put.body.data.stored, true);

  const row = await db.prepare("SELECT value_ciphertext, value_chars FROM artichoke_storage WHERE user_id = ? AND path = ?").bind("sk_uid1", "docs/hello.txt").first();
  assert.ok(row.value_ciphertext.startsWith("v1."));
  assert.equal(row.value_ciphertext.includes("こんにちは"), false, "平文が保存されていない");
  assert.equal(row.value_chars, "こんにちは".length);

  const get = await dataCall(env, { ...base, requestId: "req_store_0002", request: { path: "/v1/storage/get", body: { path: "docs/hello.txt" } } });
  assert.equal(get.body.status, 200);
  assert.equal(get.body.data.value, "こんにちは");

  const list = await dataCall(env, { ...base, requestId: "req_store_0003", request: { path: "/v1/storage/list", query: { prefix: "docs/" } } });
  assert.equal(list.body.status, 200);
  assert.equal(list.body.data.items.length, 1);
  assert.equal(list.body.data.items[0].path, "docs/hello.txt");

  const del = await dataCall(env, { ...base, requestId: "req_store_0004", request: { method: "DELETE", path: "/v1/storage/delete", body: { path: "docs/hello.txt" } } });
  assert.equal(del.body.data.deleted, true);
  const miss = await dataCall(env, { ...base, requestId: "req_store_0005", request: { path: "/v1/storage/get", body: { path: "docs/hello.txt" } } });
  assert.equal(miss.body.status, 404);
  assert.equal(miss.body.data.error.code, "not_found");
});

await t("migrate: data の /v1/migrate も /v1/artichoke/migrate も no-op（何も消さない・何も変えない）", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1" });
  await db.prepare("INSERT INTO shadow_firebase_links (firebase_uid, shadow_id, created_at) VALUES (?,?,?)").bind("UID1", "sk_uid1", Date.now()).run();
  const tok = await storeToken(env, { tokenId: "tok_migrate_1" });
  // 既存データ（ストレージの値）を置いておく
  await dataCall(env, { tokenId: tok.tokenId, rawToken: tok.rawToken, requestId: "req_mig_seed_1", request: { method: "PUT", path: "/v1/storage/put", body: { path: "keep.txt", value: "do-not-delete" } } });

  const snapshot = () => {
    const d = db.dumpAll();
    return JSON.stringify({ shadow_accounts: d.shadow_accounts, shadow_firebase_links: d.shadow_firebase_links, artichoke_tokens: d.artichoke_tokens, artichoke_storage: d.artichoke_storage });
  };
  const before = snapshot();

  // data 内の論理パス
  const viaData = await dataCall(env, {
    tokenId: tok.tokenId, rawToken: tok.rawToken, requestId: "req_migrate_001",
    request: { method: "POST", path: "/v1/migrate", body: { password: "dummy", data_access_key: "dummy" } },
  });
  assert.equal(viaData.status, 200);
  assert.equal(viaData.body.status, 200);
  assert.equal(viaData.body.data.ok, true);
  assert.equal(viaData.body.data.migrated, false);
  assert.equal(viaData.body.data.empty, true);
  assert.equal(viaData.body.data.domains_count, 0);

  // 中央が自動移行で呼ぶトップレベルの /v1/artichoke/migrate
  const top = await signed("/v1/artichoke/migrate", { id: "sk_uid1", password: "dummy" }, { env });
  const topJson = await jsonOf(top);
  assert.equal(topJson.status, 200);
  assert.equal(topJson.body.ok, true);
  assert.equal(topJson.body.migrated, false);
  assert.equal(topJson.body.empty, true);
  assert.equal(topJson.body.noop, true);
  assert.equal(topJson.body.domains_count, 0);

  assert.equal(snapshot(), before, "migrate の前後でアカウント・リンク・トークン・ストレージが一切変わっていない");
  const keep = await db.prepare("SELECT COUNT(*) AS n FROM artichoke_storage WHERE user_id = ? AND path = ?").bind("sk_uid1", "keep.txt").first();
  assert.equal(keep.n, 1);
});

// ===========================================================================
// 5. revoke
// ===========================================================================

await t("revoke: 2 回目は revoked 0（冪等）・token_hash 指定・他ユーザーからは消せない", async () => {
  const { db, env } = setup();
  const tok = await storeToken(env, { id: "sk_uid1", tokenId: "tok_rev_1" });
  // 他ユーザーの id では何も消えない
  let r = await jsonOf(await signed("/v1/artichoke/revoke", { id: "sk_uid2", token_id: "tok_rev_1" }, { env }));
  assert.equal(r.body.revoked, 0);
  // token_hash 指定で失効
  r = await jsonOf(await signed("/v1/artichoke/revoke", { id: "sk_uid1", token_hash: tok.tokenHash }, { env }));
  assert.equal(r.status, 200);
  assert.equal(r.body.revoked, 1);
  assert.equal(r.body.id, "sk_uid1");
  // 2 回目は 0
  r = await jsonOf(await signed("/v1/artichoke/revoke", { id: "sk_uid1", token_id: "tok_rev_1", token_hash: tok.tokenHash }, { env }));
  assert.equal(r.body.revoked, 0);
  const row = await db.prepare("SELECT status, revoked_at FROM artichoke_tokens WHERE token_id = ?").bind("tok_rev_1").first();
  assert.equal(row.status, "revoked");
  assert.ok(row.revoked_at > 0);
  // 失効後は data が 401 token_revoked
  const d = await dataCall(env, { tokenId: tok.tokenId, rawToken: tok.rawToken, requestId: "req_revoked_02", request: { path: "/v1/storage/list" } });
  assert.equal(d.status, 401);
  assert.equal(d.body.error.code, "token_revoked");
  // token_id も token_hash も無いと 400
  const bad = await signed("/v1/artichoke/revoke", { id: "sk_uid1" }, { env });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, "invalid_token_payload");
});

// ===========================================================================
// 6. health
// ===========================================================================

await t("health: /health と /v1/artichoke/health は設定の有無だけを返し、秘密値の値を含まない", async () => {
  const { env } = setup();
  const res1 = await callGet("/health", env);
  const text1 = await res1.text();
  assert.equal(res1.status, 200);
  const h1 = JSON.parse(text1);
  assert.equal(h1.ok, true);
  assert.equal(h1.service, "sk-artichoke");
  assert.equal(h1.series_id, "sk");
  assert.deepEqual(h1.bindings, { db: true, auth: false });
  assert.deepEqual(h1.secretsConfigured, { seriesAuthSecret: true, storageMasterKey: true, internalKey: true, saPrivateKey: true });
  assert.deepEqual(h1.authConfigured, { serviceBinding: false, internalKey: true });
  assert.equal("firebaseConfigured" in h1, false, "Firebase の設定表示は無くなった");

  // AUTH サービスバインディング（sk-hub-auth）があれば authConfigured.serviceBinding が true
  const { env: withBinding } = setup({ AUTH: { fetch: async () => new Response("{}") } });
  const hb = await (await callGet("/v1/artichoke/health", withBinding)).json();
  assert.deepEqual(hb.bindings, { db: true, auth: true });
  assert.deepEqual(hb.authConfigured, { serviceBinding: true, internalKey: true });
  assert.equal(hb.ok, true);

  const res2 = await callGet("/v1/artichoke/health", env);
  const text2 = await res2.text();
  assert.equal(res2.status, 200);
  const h2 = JSON.parse(text2);
  assert.equal(h2.ok, true);
  assert.equal(h2.service, "sk-artichoke");
  for (const secret of [TEST_SECRET_SK, TEST_SECRET_SHARED, TEST_STORAGE_KEY, TEST_INTERNAL_KEY]) {
    assert.equal(text1.includes(secret), false);
    assert.equal(text2.includes(secret), false);
  }
  assert.equal(text1.includes("PRIVATE KEY"), false);
  assert.equal(text2.includes("PRIVATE KEY"), false);

  // シークレット未設定なら /v1/artichoke/health は ok:false（値は返さない）
  const { env: bare } = setup({
    SERIES_SECRET_SK: undefined, SERIES_AUTH_SECRET: undefined, STORAGE_MASTER_KEY: undefined,
    SA_PRIVATE_KEY: undefined, INTERNAL_KEY: undefined,
  });
  const h3 = await (await callGet("/v1/artichoke/health", bare)).json();
  assert.equal(h3.ok, false);
  assert.deepEqual(h3.secretsConfigured, { seriesAuthSecret: false, storageMasterKey: false, internalKey: false, saPrivateKey: false });
  assert.deepEqual(h3.authConfigured, { serviceBinding: false, internalKey: false });
});

// ===========================================================================
// 7. CORS・レート制限・/shadow/from-firebase
// ===========================================================================

await t("CORS: 許可 Origin（4つ）は完全一致で反射＋credentials、それ以外の Origin は 403", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1" });
  // 許可 Origin の GET /health は反射（credentials 付き）
  for (const origin of ["https://sk-hub.jp", "https://account.sk-hub.jp", "https://yeorm.sk-hub.jp", "https://obang.sk-hub.jp"]) {
    const res = await worker.fetch(plainRequest("/health", { origin }), env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), origin);
    assert.equal(res.headers.get("access-control-allow-credentials"), "true");
  }
  // 許可外・部分一致・http・別ホストは 403 origin_not_allowed（CORS ヘッダーなし）
  for (const origin of ["https://evil.example", "https://sk-hub.jp.evil.com", "http://sk-hub.jp", "https://sub.account.sk-hub.jp"]) {
    const res = await worker.fetch(plainRequest("/health", { origin }), env);
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error.code, "origin_not_allowed");
    assert.equal(res.headers.get("access-control-allow-origin"), null);
  }
  // プリフライト（許可 Origin）は 204 でヘッダーを返す
  const pre = await worker.fetch(plainRequest("/v1/shadow/from-firebase", { method: "OPTIONS", origin: "https://account.sk-hub.jp" }), env);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "https://account.sk-hub.jp");
  assert.equal(pre.headers.get("access-control-allow-credentials"), "true");
  assert.match(pre.headers.get("access-control-allow-headers") || "", /X-Artichoke-Signature/);
  // プリフライト（不許可 Origin）は 403
  const badPre = await worker.fetch(plainRequest("/v1/shadow/from-firebase", { method: "OPTIONS", origin: "https://evil.example" }), env);
  assert.equal(badPre.status, 403);
  // Origin なしのプリフライトは 204
  const noOriginPre = await worker.fetch(plainRequest("/v1/shadow/from-firebase", { method: "OPTIONS" }), env);
  assert.equal(noOriginPre.status, 204);
  // HMAC エンドポイントにも許可 Origin なら CORS ヘッダーが付き、不許可 Origin は 403
  const tokenHash = await sha256Hex("raw-token-cors");
  const ok = await signed("/v1/artichoke/store-token-hash", { id: "sk_uid1", token_id: "tok_cors_1", token_hash: tokenHash }, { env, origin: "https://sk-hub.jp" });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("access-control-allow-origin"), "https://sk-hub.jp");
  assert.equal(ok.headers.get("access-control-allow-credentials"), "true");
  const blocked = await signed("/v1/artichoke/store-token-hash", { id: "sk_uid1", token_id: "tok_cors_2", token_hash: tokenHash }, { env, origin: "https://evil.example" });
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).error.code, "origin_not_allowed");
});

await t("レート制限: RATE_LIMIT バインディングが false を返したら 429 rate_limited", async () => {
  const { env } = setup();
  const seen = [];
  const limited = { ...env, RATE_LIMIT: { limit: async ({ key }) => { seen.push(key); return { success: false }; } } };
  const res = await worker.fetch(plainRequest("/v1/shadow/from-firebase", {
    method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
  }), limited);
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error.code, "rate_limited");
  assert.deepEqual(seen, ["203.0.113.9"]);
});

// セクション 7 の from-firebase テストは、新 Auth（auth.sk-hub.jp）の ES256 アクセストークンを使う（Phase 6 PR 6-17-A）。
// 旧 Firebase の RS256 ID トークン（accounts:lookup で検証していたもの）は受け付けない。
const shadowPost = (env, { idToken, origin, ip } = {}) =>
  worker.fetch(new Request("https://artichoke.sk-hub.jp/v1/shadow/from-firebase", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}), ...(ip ? { "CF-Connecting-IP": ip } : {}) },
    body: JSON.stringify({ idToken }),
  }), env);

await t("shadow/from-firebase: Origin 不許可は 403、不正なアクセストークンは 401 invalid_token", async () => {
  const { db, env } = setup();
  const bad = await shadowPost(env, { idToken: "whatever", origin: "https://evil.example" });
  assert.equal(bad.status, 403);
  assert.equal((await bad.json()).error.code, "origin_not_allowed");

  const backend = newAuthBackend({});
  const res = await withFetch(backend.handler, () => shadowPost(env, { idToken: "not-a-valid-token", origin: "https://account.sk-hub.jp" }));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, "invalid_token");
  assert.equal(res.headers.get("access-control-allow-origin"), "https://account.sk-hub.jp");
  assert.equal(res.headers.get("access-control-allow-credentials"), "true");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_accounts").first()).n, 0);
});

await t("shadow/from-firebase: 旧 Firebase の RS256 ID トークン・alg none は受け付けない（401 invalid_token・JWKS も引きにいかない）", async () => {
  const { db, env } = setup();
  const part = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const rs256 = `${part({ alg: "RS256", kid: "dummy" })}.${part({ sub: "uid-rs256", email: "r@example.com", firebase: { sign_in_provider: "google.com" } })}.sig`;
  const none = `${part({ alg: "none", typ: "JWT", kid: "auth-kid-1" })}.${part(authAccessPayload())}.`;
  const backend = newAuthBackend({ accounts: ["uid-rs256"] });
  for (const token of [rs256, none]) {
    const res = await withFetch(backend.handler, () => shadowPost(env, { idToken: token }));
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error.code, "invalid_token");
  }
  assert.equal(backend.calls.jwks, 0, "ES256 以外は JWKS を引きにいかない");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_accounts").first()).n, 0);
});

await t("shadow/from-firebase: 未連携の uid は 409 account_not_linked", async () => {
  const { db, env } = setup();
  const token = await authTokenFor({ sub: "uid-not-linked-9", email: "id9@example.com" });
  const backend = newAuthBackend({});
  const res = await withFetch(backend.handler, () => shadowPost(env, { idToken: token }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "account_not_linked");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_accounts").first()).n, 0);
});

await t("shadow/from-firebase: accounts/{uid} 実在 → shadow_id = sk_ + lowercase(uid)、2回目は created:false", async () => {
  const { db, env } = setup();
  const token = await authTokenFor({ sub: "AbC123", email: "Sakuei@Example.com" });
  const backend = newAuthBackend({ accounts: ["AbC123"] });
  const first = await withFetch(backend.handler, () => shadowPost(env, { idToken: token, origin: "https://sk-hub.jp" }));
  const firstBody = await first.json();
  assert.equal(first.status, 201);
  assert.deepEqual(firstBody, {
    ok: true, shadow_id: "sk_abc123", created: true, login_option: "firebase", next: "sign_out_firebase_and_use_shadow_id",
  });
  const row = await db.prepare("SELECT * FROM shadow_accounts WHERE id = ?").bind("sk_abc123").first();
  assert.equal(row.account_uid, "AbC123");
  assert.equal(row.email, "sakuei@example.com");
  assert.equal(row.name, null, "新 Auth のアクセストークンは表示名を持たない（空）");
  assert.ok(row.last_login_at > 0);
  const link = await db.prepare("SELECT * FROM shadow_firebase_links WHERE firebase_uid = ?").bind("AbC123").first();
  assert.equal(link.shadow_id, "sk_abc123");
  // パスワード列は shadow_accounts には持たない（別テーブル shadow_credentials に PBKDF2 ハッシュだけを保存する）
  const cols = (await db.prepare("PRAGMA table_info(shadow_accounts)").all()).results.map((c) => c.name);
  assert.equal(cols.includes("pw_hash"), false);

  // 2 回目は既存を返す（created:false, 200）。行は増えない
  const second = await withFetch(backend.handler, () => shadowPost(env, { idToken: token }));
  const secondBody = await second.json();
  assert.equal(second.status, 200);
  assert.equal(secondBody.created, false);
  assert.equal(secondBody.shadow_id, "sk_abc123");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_accounts").first()).n, 1);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_firebase_links").first()).n, 1);
});

await t("shadow/from-firebase: login_provider=hub_id は hub_identities の accountUid に解決して link を張る", async () => {
  const { db, env } = setup();
  const token = await authTokenFor({ sub: "identity_uid_7", email: "id7@example.com", login_provider: "hub_id", google: false });
  const backend = newAuthBackend({ accounts: ["SkUid_7"], identities: { identity_uid_7: "SkUid_7" } });
  const res = await withFetch(backend.handler, () => shadowPost(env, { idToken: token }));
  const body = await res.json();
  assert.equal(res.status, 201);
  assert.equal(body.shadow_id, "sk_skuid_7");
  assert.equal(body.created, true);
  const row = await db.prepare("SELECT account_uid FROM shadow_accounts WHERE id = ?").bind("sk_skuid_7").first();
  assert.equal(row.account_uid, "SkUid_7");
  const link = await db.prepare("SELECT shadow_id FROM shadow_firebase_links WHERE firebase_uid = ?").bind("identity_uid_7").first();
  assert.equal(link.shadow_id, "sk_skuid_7");
  // 同じ identity で再実行しても created:false
  const again = await withFetch(backend.handler, () => shadowPost(env, { idToken: token }));
  assert.equal(again.status, 200);
  assert.equal((await again.json()).created, false);
});

await t("shadow/from-firebase: lowercase 衝突は 409 shadow_id_conflict、同じメールの別 shadow は 409 shadow_email_conflict", async () => {
  // lowercase 衝突: 既存 sk_abc123（account_uid AbC123）に、別の uid aBc123 が同じ shadow_id へ来る
  {
    const { db, env } = setup();
    await seedAccount(db, { id: "sk_abc123", accountUid: "AbC123", email: "first@example.com" });
    const token = await authTokenFor({ sub: "aBc123", email: "second@example.com" });
    const backend = newAuthBackend({ accounts: ["aBc123"] });
    const res = await withFetch(backend.handler, () => shadowPost(env, { idToken: token }));
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error.code, "shadow_id_conflict");
    const row = await db.prepare("SELECT account_uid FROM shadow_accounts WHERE id = ?").bind("sk_abc123").first();
    assert.equal(row.account_uid, "AbC123", "既存アカウントが乗っ取られていない");
  }
  // email 衝突: 同じメールが別の shadow_id に既にある
  {
    const { db, env } = setup();
    await seedAccount(db, { id: "sk_other", accountUid: "OtherUid", email: "same@example.com" });
    const token = await authTokenFor({ sub: "NewUid", email: "Same@Example.com" });
    const backend = newAuthBackend({ accounts: ["NewUid"] });
    const res = await withFetch(backend.handler, () => shadowPost(env, { idToken: token }));
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error.code, "shadow_email_conflict");
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_accounts").first()).n, 1);
  }
});

await t("shadow/from-firebase: hub_identities の accountUid 先が存在しない場合も 409、GET は 405", async () => {
  const { env } = setup();
  const token = await authTokenFor({ sub: "identity_uid_8", email: "id8@example.com", login_provider: "hub_id", google: false });
  const backend = newAuthBackend({ accounts: [], identities: { identity_uid_8: "MissingUid" } });
  const res = await withFetch(backend.handler, () => shadowPost(env, { idToken: token }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "account_not_linked");

  const wrongMethod = await worker.fetch(plainRequest("/v1/shadow/from-firebase", { method: "GET" }), env);
  assert.equal(wrongMethod.status, 405);
});

await t("shadow/from-firebase: 新規作成時も裏アカウントのランダムパスワードを PBKDF2 でハッシュ保存し、2 回目は作り直さない", async () => {
  const { db, env } = setup();
  const token = await authTokenFor({ sub: "NewUid9", email: "new9@example.com" });
  const backend = newAuthBackend({ accounts: ["NewUid9"] });
  const first = await withFetch(backend.handler, () => shadowPost(env, { idToken: token }));
  assert.equal(first.status, 201);
  const cred = await db.prepare("SELECT * FROM shadow_credentials WHERE shadow_id = ?").bind("sk_newuid9").first();
  assert.equal(cred.scheme, "pbkdf2-sha256");
  assert.equal(cred.iterations, 100000);
  assert.match(cred.salt, /^[A-Za-z0-9_-]{22}$/);
  assert.match(cred.password_hash, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(cred.created_at > 0);
  // 2 回目は資格情報を作り直さない（1 行のまま・salt/hash 不変）
  const second = await withFetch(backend.handler, () => shadowPost(env, { idToken: token }));
  assert.equal(second.status, 200);
  assert.equal((await second.json()).created, false);
  assert.deepEqual(await db.prepare("SELECT * FROM shadow_credentials WHERE shadow_id = ?").bind("sk_newuid9").first(), cred);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_credentials").first()).n, 1);
});

await t("register: 登録した shadow は verify（passkey）・storage ガード・/shadow/from-firebase（本来の UID 表記に解決）と整合する", async () => {
  const { db, env } = setup();
  const id = "sk_abc123";
  const created = await signed("/v1/artichoke/register", { id, password: "password-12345", name: "咲榮" }, { env });
  assert.equal(created.status, 201);
  const credBefore = await db.prepare("SELECT * FROM shadow_credentials WHERE shadow_id = ?").bind(id).first();

  // verify mode:"passkey"（中央で WebAuthn 検証済みの印）が通る
  const verifyRes = await signed("/v1/artichoke/verify", {
    id, mode: "passkey", passkey: { verified: true },
    token_id: "tok_reg_verify_1", token_hash: "a".repeat(64),
  }, { env });
  assert.equal(verifyRes.status, 200);
  assert.equal((await verifyRes.json()).verified, true);

  // /v1/shadow/from-firebase が本物の UID（元の大文字小文字 AbC123）で来たら同じ shadow に解決し、
  // account_uid を本来の表記へ直して link を張る（資格情報は作り直さない）
  const token = await authTokenFor({ sub: "AbC123", email: "Sakuei@Example.com" });
  const backend = newAuthBackend({ accounts: ["AbC123"] });
  const res = await withFetch(backend.handler, () => shadowPost(env, { idToken: token }));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.shadow_id, id);
  assert.equal(body.created, false);
  const row = await db.prepare("SELECT account_uid, email, name FROM shadow_accounts WHERE id = ?").bind(id).first();
  assert.equal(row.account_uid, "AbC123");
  assert.equal(row.email, "sakuei@example.com");
  assert.equal(row.name, "咲榮", "既存の名前は上書きしない（新 Auth のトークンは表示名を持たない）");
  const link = await db.prepare("SELECT shadow_id FROM shadow_firebase_links WHERE firebase_uid = ?").bind("AbC123").first();
  assert.equal(link.shadow_id, id);
  assert.deepEqual(await db.prepare("SELECT * FROM shadow_credentials WHERE shadow_id = ?").bind(id).first(), credBefore);
  const again = await withFetch(backend.handler, () => shadowPost(env, { idToken: token }));
  assert.equal(again.status, 200);
  assert.equal((await again.json()).created, false);

  // storage ガード（shadow_accounts に居る SK 所有 ID）を通る
  const tok = await storeToken(env, { id, tokenId: "tok_reg_store_1" });
  const put = await dataCall(env, { id, tokenId: tok.tokenId, rawToken: tok.rawToken, requestId: "req_reg_store_01", request: { method: "PUT", path: "/v1/storage/put", body: { path: "reg.txt", value: "ok" } } });
  assert.equal(put.status, 200);
  assert.equal(put.body.data.stored, true);
});

// ===========================================================================
// 8. account 5 エンドポイント（profile / usage / password / logout-all / delete）
// ===========================================================================

const b64urlJson = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

await t("account: 5 エンドポイントすべて署名なしは 401 series_auth_required（404 にならない）", async () => {
  const { env } = setup();
  for (const path of ["/v1/artichoke/account/profile", "/v1/artichoke/account/usage", "/v1/artichoke/account/password", "/v1/artichoke/account/logout-all", "/v1/artichoke/account/delete"]) {
    const res = await signed(path, { id: "sk_uid1" }, { env, signature: "none" });
    assert.equal(res.status, 401, path);
    assert.equal((await res.json()).error.code, "series_auth_required", path);
  }
});

await t("account/profile: 取得・更新（shadow_accounts.name だけ。前後空白 trim・80 文字上限・新 Auth は触らない）", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1", accountUid: "UID1", email: "sk1@example.com", name: "咲榮" });
  let res = await signed("/v1/artichoke/account/profile", { id: "SK_UID1", action: "get" }, { env });
  let { status, body } = await jsonOf(res);
  assert.equal(status, 200);
  assert.deepEqual(body, { ok: true, account: { id: "sk_uid1", name: "咲榮", iconMimeType: null } });

  res = await signed("/v1/artichoke/account/profile", { id: "sk_uid1", action: "update", name: "  新しい名前  " }, { env });
  ({ status, body } = await jsonOf(res));
  assert.equal(status, 200);
  assert.equal(body.account.name, "新しい名前");
  assert.equal((await db.prepare("SELECT name FROM shadow_accounts WHERE id = ?").bind("sk_uid1").first()).name, "新しい名前");

  res = await signed("/v1/artichoke/account/profile", { id: "sk_uid1", action: "update", name: "   " }, { env });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, "invalid_name");
  res = await signed("/v1/artichoke/account/profile", { id: "sk_uid1", action: "update", name: "あ".repeat(81) }, { env });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, "invalid_name");
  res = await signed("/v1/artichoke/account/profile", { id: "sk_uid1", action: "update", name: "あ".repeat(80) }, { env });
  assert.equal(res.status, 200);
  res = await signed("/v1/artichoke/account/profile", { id: "sk_uid1", action: "bogus" }, { env });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, "invalid_action");
  res = await signed("/v1/artichoke/account/profile", { id: "sk_missing", action: "get" }, { env });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "account_not_found");
});

await t("account/usage: artichoke_storage の合計文字数・件数だけを数え、limitChars は null・limits を返す", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1" });
  await seedAccount(db, { id: "sk_uid2", accountUid: "UID2", email: "sk2@example.com" });
  const insert = (userId, path, chars) => db.prepare(
    "INSERT INTO artichoke_storage (user_id, path, value_ciphertext, value_chars, created_at, updated_at) VALUES (?,?,?,?,?,?)"
  ).bind(userId, path, "v1.dummy", chars, 1, 1).run();
  await insert("sk_uid1", "notes/a.txt", 1200);
  await insert("sk_uid1", "notes/b.txt", 300);
  await insert("sk_uid2", "other.txt", 9999);

  let res = await signed("/v1/artichoke/account/usage", { id: "sk_uid1" }, { env });
  const { status, body } = await jsonOf(res);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.usage.usedChars, 1500);
  assert.equal(body.usage.items, 2);
  assert.equal(body.usage.limitChars, null);
  assert.equal(body.usage.limitBytes, null);
  assert.equal(body.usage.domains, 0);
  assert.ok(body.usage.limits, "limits がある");
  assert.equal(body.usage.limits.maxStorageValueChars, 100000);
  assert.equal(body.usage.limits.maxStoragePaths, 1000);
  assert.equal(body.usage.limits.maxBodyChars, 400000);

  res = await signed("/v1/artichoke/account/usage", { id: "sk_missing" }, { env });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "account_not_found");
});

await t("account/password: 新 Auth の内部 API（/internal/account/password）で照合・変更し、shadow_credentials は不変・パスワードを残さない", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1", accountUid: "UID1", email: "sk1@example.com" });
  await db.prepare("INSERT INTO shadow_credentials (shadow_id, scheme, iterations, salt, password_hash, created_at) VALUES (?,?,?,?,?,?)")
    .bind("sk_uid1", "pbkdf2-sha256", 100000, "c2FsdA", "aGFzaA", 1).run();
  const credBefore = await db.prepare("SELECT * FROM shadow_credentials WHERE shadow_id = ?").bind("sk_uid1").first();
  const backend = newAuthBackend({
    credentials: [{ uid: "identity_uid_1", email: "sk1@example.com", password: "old-password-123", accountUid: "UID1" }],
    sessions: [{ sid: "sid_uid1_a", uid: "UID1" }, { sid: "sid_uid1_b", uid: "UID1" }, { sid: "sid_other", uid: "UID_OTHER" }],
  });
  const res = await withFetch(backend.handler, () => signed("/v1/artichoke/account/password", {
    id: "sk_uid1", current_password: "old-password-123", new_password: "new-password-4567",
  }, { env }));
  const rawText = await res.clone().text();
  const { status, body } = await jsonOf(res);
  assert.equal(status, 200);
  assert.deepEqual(body, { ok: true, password_changed: true });
  assert.equal(backend.calls.password.length, 1);
  assert.equal(backend.calls.password[0].email, "sk1@example.com");
  assert.equal(backend.calls.password[0].account_uid, "UID1");
  assert.equal(backend.calls.password[0].currentPasswordLength, "old-password-123".length);
  // 新 Auth 側でパスワードが差し替わり、その人のセッションが全失効（別の人のセッションは残る）
  assert.equal(backend.credentials[0].password, "new-password-4567");
  assert.ok(backend.sessions[0].revoked_at > 0);
  assert.ok(backend.sessions[1].revoked_at > 0);
  assert.equal(backend.sessions[2].revoked_at, undefined);
  // 応答・D1 にパスワードを残さない。shadow_credentials は変更しない
  assert.equal(rawText.includes("old-password-123"), false);
  assert.equal(rawText.includes("new-password-4567"), false);
  const dump = JSON.stringify(db.dumpAll());
  assert.equal(dump.includes("new-password-4567"), false);
  assert.deepEqual(await db.prepare("SELECT * FROM shadow_credentials WHERE shadow_id = ?").bind("sk_uid1").first(), credBefore);
  // 新しいパスワードで verify（password mode）も通る
  const verifyRes = await withFetch(backend.handler, () => signed("/v1/artichoke/verify", {
    id: "sk_uid1", mode: "password", password: "new-password-4567", token_id: "tok_pw_changed_1", token_hash: "a".repeat(64),
  }, { env }));
  assert.equal(verifyRes.status, 200);
  assert.equal((await verifyRes.json()).verified, true);
});

await t("account/password: 誤りは 401 invalid_current_password、パスワード未設定は 409 password_not_set、メールなしも 409、未登録は 404、短すぎ・同じパスワードは 400", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_pw", accountUid: "UIDP", email: "pw@example.com" });
  await seedAccount(db, { id: "sk_google", accountUid: "UIDG", email: "g@example.com" });
  await seedAccount(db, { id: "sk_nomail", accountUid: "UIDN", email: null });

  // 現在のパスワードが誤り → 401 invalid_current_password（新 Auth は 401 invalid-credentials）
  const wrongBackend = newAuthBackend({
    credentials: [{ uid: "identity_uid_p", email: "pw@example.com", password: "right-password", accountUid: "UIDP" }],
  });
  let res = await withFetch(wrongBackend.handler, () => signed("/v1/artichoke/account/password", {
    id: "sk_pw", current_password: "wrong-password", new_password: "new-password-4567",
  }, { env }));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, "invalid_current_password");
  assert.equal(wrongBackend.credentials[0].password, "right-password", "パスワードは変わらない");

  // Google のみ（auth_credentials に資格情報が無い）→ 409 password_not_set
  const googleBackend = newAuthBackend({});
  res = await withFetch(googleBackend.handler, () => signed("/v1/artichoke/account/password", {
    id: "sk_google", current_password: "anything-12345", new_password: "new-password-4567",
  }, { env }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "password_not_set");

  // メールが無い shadow → email は空のまま account_uid で新 Auth に照会し、資格情報が無ければ 409 password_not_set
  const nomailBackend = newAuthBackend({});
  res = await withFetch(nomailBackend.handler, () => signed("/v1/artichoke/account/password", { id: "sk_nomail", current_password: "anything-12345", new_password: "new-password-4567" }, { env }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "password_not_set");
  assert.equal(nomailBackend.calls.password.length, 1);
  assert.equal(nomailBackend.calls.password[0].email, "");
  assert.equal(nomailBackend.calls.password[0].account_uid, "UIDN");

  // 未登録 → 404。短すぎ・同じパスワード → 400
  res = await signed("/v1/artichoke/account/password", { id: "sk_missing", current_password: "anything-12345", new_password: "new-password-4567" }, { env });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "account_not_found");
  const backend = newAuthBackend({
    credentials: [{ uid: "identity_uid_p", email: "pw@example.com", password: "right-password", accountUid: "UIDP" }],
  });
  res = await withFetch(backend.handler, () => signed("/v1/artichoke/account/password", { id: "sk_pw", current_password: "right-password", new_password: "short" }, { env }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, "invalid_password");
  res = await withFetch(backend.handler, () => signed("/v1/artichoke/account/password", { id: "sk_pw", current_password: "same-password-1", new_password: "same-password-1" }, { env }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, "same_password");

  // 現在のパスワードが空 → 401（新 Auth を呼ばない）
  const beforeCalls = backend.calls.password.length;
  res = await withFetch(backend.handler, () => signed("/v1/artichoke/account/password", { id: "sk_pw", current_password: "", new_password: "new-password-4567" }, { env }));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, "invalid_current_password");
  assert.equal(backend.calls.password.length, beforeCalls);

  // INTERNAL_KEY 未設定 → 503 auth_not_configured
  res = await signed("/v1/artichoke/account/password", { id: "sk_pw", current_password: "right-password", new_password: "new-password-4567" }, { env: { ...env, INTERNAL_KEY: undefined } });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error.code, "auth_not_configured");
});

await t("account/password: 別アカウントの資格情報（account_uid が一致しない）は 401（アカウントを跨がない）", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1", accountUid: "UID1", email: "sk1@example.com" });
  await seedAccount(db, { id: "sk_other", accountUid: "OTHER", email: "other@example.com" });
  // 同じメールの資格情報だが、その人の sk_uid は OTHER（別アカウント）
  const backend = newAuthBackend({
    credentials: [{ uid: "identity_uid_1", email: "sk1@example.com", password: "right-password", accountUid: "OTHER" }],
  });
  const res = await withFetch(backend.handler, () => signed("/v1/artichoke/account/password", {
    id: "sk_uid1", current_password: "right-password", new_password: "new-password-4567",
  }, { env }));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, "invalid_current_password");
  assert.equal(backend.credentials[0].password, "right-password");
});

await t("account/logout-all: 新 Auth のセッション（account_uid）を全失効し、SK D1 の artichoke_tokens を revoked にする", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1", accountUid: "UID1" });
  await seedAccount(db, { id: "sk_uid2", accountUid: "UID2", email: "sk2@example.com" });
  for (const uid of ["UID1", "identity_uid_1"]) {
    await db.prepare("INSERT INTO shadow_firebase_links (firebase_uid, shadow_id, created_at) VALUES (?,?,?)").bind(uid, "sk_uid1", Date.now()).run();
  }
  const tok1 = await storeToken(env, { id: "sk_uid1", tokenId: "tok_la_1" });
  const tok2 = await storeToken(env, { id: "sk_uid1", tokenId: "tok_la_2" });
  const other = await storeToken(env, { id: "sk_uid2", tokenId: "tok_la_other" });
  const backend = newAuthBackend({
    sessions: [{ sid: "sid_auth_a", uid: "UID1" }, { sid: "sid_auth_b", uid: "UID1" }, { sid: "sid_auth_other", uid: "UID2" }],
  });
  const res = await withFetch(backend.handler, () => signed("/v1/artichoke/account/logout-all", { id: "sk_uid1" }, { env }));
  const { status, body } = await jsonOf(res);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.revoked_tokens, 2);
  assert.equal(body.auth_sessions_revoked, 2);
  assert.equal("firebase_uids_revoked" in body, false, "Firebase の UID 失効は無くなった");
  assert.equal(backend.calls.revokeAll.length, 1);
  assert.equal(backend.calls.revokeAll[0].account_uid, "UID1");
  assert.ok(backend.sessions[0].revoked_at > 0);
  assert.ok(backend.sessions[1].revoked_at > 0);
  assert.equal(backend.sessions[2].revoked_at, undefined, "別ユーザーの新 Auth セッションは残る");
  for (const [id, tokenId] of [["sk_uid1", tok1.tokenId], ["sk_uid1", tok2.tokenId]]) {
    const row = await db.prepare("SELECT status, revoked_at FROM artichoke_tokens WHERE token_id = ?").bind(tokenId).first();
    assert.equal(row.status, "revoked");
    assert.ok(row.revoked_at > 0);
  }
  const otherRow = await db.prepare("SELECT status FROM artichoke_tokens WHERE token_id = ?").bind(other.tokenId).first();
  assert.equal(otherRow.status, "active", "別ユーザーのトークンは残る");
  // 失効後は data が 401 token_revoked
  const d = await dataCall(env, { id: "sk_uid1", tokenId: tok1.tokenId, rawToken: tok1.rawToken, requestId: "req_la_after_1", request: { path: "/v1/storage/list" } });
  assert.equal(d.status, 401);
  assert.equal(d.body.error.code, "token_revoked");
});

await t("account/delete: パスワード照合 → SK D1 の shadow 関連行・storage・credentials だけを削除（新 Auth の資格情報は変更しない）", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1", accountUid: "UID1", email: "sk1@example.com" });
  await seedAccount(db, { id: "sk_uid2", accountUid: "UID2", email: "sk2@example.com" });
  await db.prepare("INSERT INTO shadow_firebase_links (firebase_uid, shadow_id, created_at) VALUES (?,?,?)").bind("identity_uid_1", "sk_uid1", 1).run();
  await db.prepare("INSERT INTO shadow_firebase_links (firebase_uid, shadow_id, created_at) VALUES (?,?,?)").bind("UID2", "sk_uid2", 1).run();
  await db.prepare("INSERT INTO shadow_credentials (shadow_id, scheme, iterations, salt, password_hash, created_at) VALUES (?,?,?,?,?,?)")
    .bind("sk_uid1", "pbkdf2-sha256", 100000, "c2FsdA", "aGFzaA", 1).run();
  await db.prepare("INSERT INTO shadow_credentials (shadow_id, scheme, iterations, salt, password_hash, created_at) VALUES (?,?,?,?,?,?)")
    .bind("sk_uid2", "pbkdf2-sha256", 100000, "c2FsdDI", "aGFzaDI", 1).run();
  await storeToken(env, { id: "sk_uid1", tokenId: "tok_del_1" });
  await storeToken(env, { id: "sk_uid2", tokenId: "tok_del_keep" });
  await db.prepare("INSERT INTO artichoke_storage (user_id, path, value_ciphertext, value_chars, created_at, updated_at) VALUES (?,?,?,?,?,?)")
    .bind("sk_uid1", "a.txt", "v1.dummy", 3, 1, 1).run();
  await db.prepare("INSERT INTO artichoke_storage (user_id, path, value_ciphertext, value_chars, created_at, updated_at) VALUES (?,?,?,?,?,?)")
    .bind("sk_uid2", "keep.txt", "v1.dummy", 3, 1, 1).run();

  // パスワード誤りでは何も消さない（新 Auth の照合に失敗 → 401）
  const wrong = newAuthBackend({
    credentials: [{ uid: "identity_uid_1", email: "sk1@example.com", password: "right-password", accountUid: "UID1" }],
  });
  let res = await withFetch(wrong.handler, () => signed("/v1/artichoke/account/delete", { id: "sk_uid1", password: "wrong" }, { env }));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, "invalid_current_password");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_accounts").first()).n, 2);

  const backend = newAuthBackend({
    credentials: [{ uid: "identity_uid_1", email: "sk1@example.com", password: "right-password", accountUid: "UID1" }],
  });
  res = await withFetch(backend.handler, () => signed("/v1/artichoke/account/delete", { id: "sk_uid1", password: "right-password" }, { env }));
  const { status, body } = await jsonOf(res);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.deleted, true);
  assert.equal(body.deleted_counts.shadow, 1);
  assert.equal(body.deleted_counts.credentials, 1);
  assert.equal(body.deleted_counts.links, 1);
  assert.equal(body.deleted_counts.storage, 1);
  assert.equal(body.deleted_counts.tokens, 1);
  assert.equal(backend.calls.password.length, 0, "パスワード変更の口（/internal/account/password）は呼ばない");
  assert.equal(backend.credentials[0].password, "right-password", "新 Auth の資格情報には触らない");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_accounts WHERE id = ?").bind("sk_uid1").first()).n, 0);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_credentials WHERE shadow_id = ?").bind("sk_uid1").first()).n, 0);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_firebase_links WHERE shadow_id = ?").bind("sk_uid1").first()).n, 0);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM artichoke_storage WHERE user_id = ?").bind("sk_uid1").first()).n, 0);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM artichoke_tokens WHERE user_id = ?").bind("sk_uid1").first()).n, 0);
  // 別ユーザーは残る
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_accounts WHERE id = ?").bind("sk_uid2").first()).n, 1);
  assert.equal((await db.prepare("SELECT status FROM artichoke_tokens WHERE token_id = ?").bind("tok_del_keep").first()).status, "active");
});

await t("account: AUTH サービスバインディング（env.AUTH）があるときは env.AUTH.fetch で新 Auth の内部 API を呼ぶ（globalThis.fetch は使わない）", async () => {
  const { db, env: baseEnv } = setup();
  await seedAccount(db, { id: "sk_uid1", accountUid: "UID1", email: "sk1@example.com" });
  const backend = newAuthBackend({
    credentials: [{ uid: "identity_uid_1", email: "sk1@example.com", password: "right-password", accountUid: "UID1" }],
    sessions: [{ sid: "sid_bind_1", uid: "UID1" }],
  });
  const seen = [];
  const env = {
    ...baseEnv,
    AUTH: {
      fetch: async (url, init) => {
        seen.push({ url: String(url), key: init.headers["X-Internal-Key"] });
        const out = await backend.handler(String(url), init);
        return new Response(JSON.stringify(out.body), { status: out.status, headers: { "Content-Type": "application/json" } });
      },
    },
  };
  const res = await signed("/v1/artichoke/account/logout-all", { id: "sk_uid1" }, { env });
  assert.equal(res.status, 200);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "https://auth.sk-hub.jp/internal/sessions/revoke-all");
  assert.equal(seen[0].key, TEST_INTERNAL_KEY);
  assert.equal((await res.json()).auth_sessions_revoked, 1);
});

// ===========================================================================
// 9. shadow/from-firebase のメール更新
// ===========================================================================

await t("shadow/from-firebase: 非空の新しいメールに更新する（名前は未設定のときだけ）・別 shadow のメールなら 409 shadow_email_conflict", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_abc123", accountUid: "AbC123", email: "old@example.com", name: "元の名前" });
  await seedAccount(db, { id: "sk_other", accountUid: "OtherUid", email: "taken@example.com", name: "別" });

  // 新しいメールに更新（大文字は小文字化）。名前は既存を保つ
  const token = await authTokenFor({ sub: "AbC123", email: "NewMail@Example.com" });
  let backend = newAuthBackend({ accounts: ["AbC123"] });
  let res = await withFetch(backend.handler, () => shadowPost(env, { idToken: token }));
  assert.equal(res.status, 200);
  let row = await db.prepare("SELECT email, name FROM shadow_accounts WHERE id = ?").bind("sk_abc123").first();
  assert.equal(row.email, "newmail@example.com");
  assert.equal(row.name, "元の名前");

  // 別 shadow が使っているメールには変えられない（409・既存のまま）
  const conflictToken = await authTokenFor({ sub: "AbC123", email: "taken@example.com" });
  backend = newAuthBackend({ accounts: ["AbC123"] });
  res = await withFetch(backend.handler, () => shadowPost(env, { idToken: conflictToken }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "shadow_email_conflict");
  row = await db.prepare("SELECT email FROM shadow_accounts WHERE id = ?").bind("sk_abc123").first();
  assert.equal(row.email, "newmail@example.com");

  // メールが空のトークンでは既存のメールを消さない
  const noEmailToken = await authTokenFor({ sub: "AbC123", email: "" });
  backend = newAuthBackend({ accounts: ["AbC123"] });
  res = await withFetch(backend.handler, () => shadowPost(env, { idToken: noEmailToken }));
  assert.equal(res.status, 200);
  row = await db.prepare("SELECT email, name FROM shadow_accounts WHERE id = ?").bind("sk_abc123").first();
  assert.equal(row.email, "newmail@example.com");
  assert.equal(row.name, "元の名前");
});

// ===========================================================================
// 10. Cookie SSO: POST /v1/shadow/sso-grant と data の /v1/sk/firebase-token
// ===========================================================================

const ssoGrantPost = (env, { idToken, origin, authorization, method = "POST" } = {}) =>
  worker.fetch(new Request("https://artichoke.sk-hub.jp/v1/shadow/sso-grant", {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(origin ? { Origin: origin } : {}),
      ...(authorization !== undefined ? { Authorization: authorization } : (idToken ? { Authorization: `Bearer ${idToken}` } : {})),
    },
    body: method === "GET" ? undefined : "{}",
  }), env);

await t("sso-grant: 認証なしは 401、不許可 Origin は 403、GET は 405、不正トークンは 401 invalid_token", async () => {
  const { db, env } = setup();
  let res = await ssoGrantPost(env, { origin: "https://account.sk-hub.jp" });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, "invalid_token");
  assert.equal(res.headers.get("access-control-allow-origin"), "https://account.sk-hub.jp");

  res = await ssoGrantPost(env, { authorization: "Bearer not-a-real-token" });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, "invalid_token");

  res = await ssoGrantPost(env, { idToken: "whatever", origin: "https://evil.example" });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error.code, "origin_not_allowed");

  res = await ssoGrantPost(env, { method: "GET" });
  assert.equal(res.status, 405);

  // 別の鍵で署名した ES256 トークン（同じ kid）→ JWKS の鍵で検証できず 401 invalid_token
  const otherEnv = { AUTH_SIGNING_JWK: JSON.stringify({ ...generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" }), kid: "auth-kid-1", alg: "ES256", use: "sig" }) };
  const token = await signAuthJwt(otherEnv, authAccessPayload({ sub: "BadToken" }));
  const backend = newAuthBackend({ accounts: ["BadToken"] });
  res = await withFetch(backend.handler, () => ssoGrantPost(env, { idToken: token }));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, "invalid_token");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_accounts").first()).n, 0);
});

await t("sso-grant: 有効なアクセストークンで shadow を upsert し、検証できる短寿命 grant（SERIES_SECRET_SK の HMAC）を返す", async () => {
  const { db, env } = setup();
  const token = await authTokenFor({ sub: "AbC123", email: "Sakuei@Example.com" });
  const backend = newAuthBackend({ accounts: ["AbC123"] });
  const before = Math.floor(Date.now() / 1000);
  let res = await withFetch(backend.handler, () => ssoGrantPost(env, { idToken: token, origin: "https://sk-hub.jp" }));
  const { status, body } = await jsonOf(res);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.id, "sk_abc123");
  assert.equal(typeof body.grant, "string");
  assert.equal(res.headers.get("access-control-allow-origin"), "https://sk-hub.jp");
  assert.equal(res.headers.get("access-control-allow-credentials"), "true");

  // shadow が作られ、リンクも張られる
  const row = await db.prepare("SELECT * FROM shadow_accounts WHERE id = ?").bind("sk_abc123").first();
  assert.equal(row.account_uid, "AbC123");
  assert.equal(row.email, "sakuei@example.com");
  const link = await db.prepare("SELECT shadow_id FROM shadow_firebase_links WHERE firebase_uid = ?").bind("AbC123").first();
  assert.equal(link.shadow_id, "sk_abc123");

  // grant の形式: base64url(JSON) + "." + base64url(HMAC-SHA256(SERIES_SECRET_SK, payloadB64))
  const parts = body.grant.split(".");
  assert.equal(parts.length, 2);
  assert.match(parts[0], /^[A-Za-z0-9_-]+$/);
  assert.match(parts[1], /^[A-Za-z0-9_-]{43}$/);
  const payload = b64urlJson(parts[0]);
  assert.equal(payload.series_id, "sk");
  assert.equal(payload.id, "sk_abc123");
  assert.equal(payload.sub, "AbC123");
  assert.equal(Number.isInteger(payload.iat), true);
  assert.equal(payload.exp, payload.iat + 60);
  assert.ok(payload.iat >= before && payload.iat <= before + 5);
  assert.match(payload.nonce, /^[A-Za-z0-9_-]{24}$/); // 18 バイト base64url
  const expectedSig = createHmac("sha256", TEST_SECRET_SK).update(parts[0]).digest("base64url");
  assert.equal(parts[1], expectedSig);
  // 1 バイト改ざんで署名が合わなくなる
  const tampered = Buffer.from(JSON.stringify({ ...payload, id: "sk_other" })).toString("base64url");
  assert.notEqual(createHmac("sha256", TEST_SECRET_SK).update(tampered).digest("base64url"), parts[1]);
  // grant は応答の外（DB・リンク）に残らない
  assert.equal(JSON.stringify(db.dumpAll()).includes(body.grant), false);

  // 2 回目は同じ shadow（created なし）で nonce が新しくなる
  res = await withFetch(backend.handler, () => ssoGrantPost(env, { idToken: token }));
  const again = await jsonOf(res);
  assert.equal(again.status, 200);
  assert.equal(again.body.id, "sk_abc123");
  assert.notEqual(b64urlJson(again.body.grant.split(".")[0]).nonce, payload.nonce);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_accounts").first()).n, 1);
});

await t("sso-grant: SK Hub ID（login_provider=hub_id）は hub_identities で解決、未連携は 409 account_not_linked", async () => {
  const { db, env } = setup();
  const token = await authTokenFor({ sub: "identity_uid_7", email: "id7@example.com", login_provider: "hub_id", google: false });
  const backend = newAuthBackend({ accounts: ["SkUid_7"], identities: { identity_uid_7: "SkUid_7" } });
  let res = await withFetch(backend.handler, () => ssoGrantPost(env, { idToken: token }));
  const { status, body } = await jsonOf(res);
  assert.equal(status, 200);
  assert.equal(body.id, "sk_skuid_7");
  assert.equal(b64urlJson(body.grant.split(".")[0]).id, "sk_skuid_7");

  const unlinkedToken = await authTokenFor({ sub: "identity_uid_9", email: "id9@example.com", login_provider: "hub_id", google: false });
  const backend2 = newAuthBackend({});
  res = await withFetch(backend2.handler, () => ssoGrantPost(env, { idToken: unlinkedToken }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "account_not_linked");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_accounts").first()).n, 1);
});

await t("data /v1/sk/firebase-token: SK 所有 shadow に account_uid のカスタムトークン（sso・artichoke・email・email_verified、google なし、3600 秒）を返し、保存しない（PR-A2 までの残置）", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1", accountUid: "UID_Case1", email: "sk1@example.com" });
  const tok = await storeToken(env, { id: "sk_uid1", tokenId: "tok_fb_1" });
  const res = await dataCall(env, {
    id: "sk_uid1", tokenId: tok.tokenId, rawToken: tok.rawToken, requestId: "req_fbtoken_001",
    request: { method: "POST", path: "/v1/sk/firebase-token", body: {} },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.status, 200);
  const token = res.body.data.firebase_token;
  assert.equal(typeof token, "string");

  // 3 分割の JWT（RS256）。署名は SA_PRIVATE_KEY の公開鍵で検証できる
  const parts = token.split(".");
  assert.equal(parts.length, 3);
  const header = b64urlJson(parts[0]);
  assert.equal(header.alg, "RS256");
  assert.equal(header.typ, "JWT");
  const payload = b64urlJson(parts[1]);
  assert.equal(payload.iss, TEST_SA_EMAIL);
  assert.equal(payload.sub, TEST_SA_EMAIL);
  assert.equal(payload.aud, "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit");
  assert.equal(payload.uid, "UID_Case1");
  assert.equal(payload.exp - payload.iat, 3600);
  assert.deepEqual(payload.claims, { sso: true, artichoke: true, email: "sk1@example.com", email_verified: true });
  assert.equal("google" in payload.claims, false, "google クレームは載せない");
  assert.equal("google" in payload, false);
  const publicKey = createPublicKey(TEST_SA_PRIVATE_KEY);
  const verified = createVerify("RSA-SHA256").update(`${parts[0]}.${parts[1]}`).verify(publicKey, Buffer.from(parts[2], "base64url"));
  assert.equal(verified, true);

  // トークンは D1 のどこにも残らない（dedup は最小メタだけ）
  const dump = JSON.stringify(db.dumpAll());
  assert.equal(dump.includes(token), false);
  assert.equal(dump.includes(parts[1]), false);
  const dedupRow = await db.prepare("SELECT response_json FROM artichoke_request_dedup WHERE request_id = ?").bind("req_fbtoken_001").first();
  assert.equal(dedupRow.response_json.includes("firebase_token"), false);
  assert.deepEqual(Object.keys(JSON.parse(dedupRow.response_json)).sort(), ["dedup", "ok", "status"]);

  // 同じ request_id の再送は本文（トークン）を返さない
  const replay = await dataCall(env, {
    id: "sk_uid1", tokenId: tok.tokenId, rawToken: tok.rawToken, requestId: "req_fbtoken_001",
    request: { method: "POST", path: "/v1/sk/firebase-token", body: {} },
  });
  assert.equal(replay.body.dedup, true);
  assert.equal("data" in replay.body, false);
});

await t("data /v1/sk/firebase-token: 他系列ユーザーは 403 series_account_mismatch、メールなしは email クレームを省く、GET は 405", async () => {
  const { db, env } = setup();
  await storeToken(env, { id: "other_series_user", tokenId: "tok_fb_other" });
  let r = await dataCall(env, {
    id: "other_series_user", tokenId: "tok_fb_other", rawToken: rawTokenOf("tok_fb_other"), requestId: "req_fb_other_01",
    request: { method: "POST", path: "/v1/sk/firebase-token", body: {} },
  });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, "series_account_mismatch");

  await seedAccount(db, { id: "sk_nomail", accountUid: "UIDNomail", email: null });
  const tok = await storeToken(env, { id: "sk_nomail", tokenId: "tok_fb_nomail" });
  r = await dataCall(env, {
    id: "sk_nomail", tokenId: tok.tokenId, rawToken: tok.rawToken, requestId: "req_fb_nomail_01",
    request: { method: "POST", path: "/v1/sk/firebase-token", body: {} },
  });
  assert.equal(r.body.status, 200);
  const payload = b64urlJson(r.body.data.firebase_token.split(".")[1]);
  assert.equal(payload.uid, "UIDNomail");
  assert.deepEqual(payload.claims, { sso: true, artichoke: true });
  assert.equal("google" in payload.claims, false);

  r = await dataCall(env, {
    id: "sk_nomail", tokenId: tok.tokenId, rawToken: tok.rawToken, requestId: "req_fb_nomail_02",
    request: { method: "GET", path: "/v1/sk/firebase-token" },
  });
  assert.equal(r.body.status, 405);
  assert.equal(r.body.data.error.code, "method_not_allowed");
});

// ===========================================================================
// 11. 新 Auth（auth.sk-hub.jp）の ES256 アクセストークン（Phase 6 PR 6-17-A で Firebase トークンの枝は撤去）
// ===========================================================================

await t("ES256: shadow/from-firebase は新 Auth の ES256 トークンで shadow を作れる（Firebase の accounts:lookup は呼ばない）", async () => {
  const { db, env } = setup();
  const backend = newAuthBackend({ accounts: ["es256-sk-uid-1"] });
  const token = await authTokenFor();
  const res = await withFetch(backend.handler, () => shadowPost(env, { idToken: token, origin: "https://account.sk-hub.jp" }));
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.equal(body.shadow_id, "sk_es256-sk-uid-1");
  assert.equal(body.created, true);
  assert.equal(backend.calls.data >= 1, true, "hub-data の内部 API で accounts/{uid} の実在を確かめた");
  const row = await db.prepare("SELECT account_uid, email FROM shadow_accounts WHERE id = ?").bind("sk_es256-sk-uid-1").first();
  assert.equal(row.account_uid, "es256-sk-uid-1");
  assert.equal(row.email, "es256@example.com");
});

await t("ES256: sso-grant は新 Auth の ES256 トークン（google / hub_id）でも grant を返す", async () => {
  const { env } = setup();
  const backend = newAuthBackend({ accounts: ["es256-sk-uid-1", "es256-hub-uid"] });
  const googleTok = await authTokenFor();
  let res = await withFetch(backend.handler, () => ssoGrantPost(env, { idToken: googleTok, origin: "https://account.sk-hub.jp" }));
  let body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.id, "sk_es256-sk-uid-1");
  let payload = JSON.parse(Buffer.from(body.grant.split(".")[0], "base64url").toString());
  assert.equal(payload.sub, "es256-sk-uid-1");
  assert.equal(payload.series_id, "sk");
  // SK Hub ID（hub_id）の新 Auth トークン: sub は既存の sk_uid。accounts/{sub} が実在すれば通る
  const hubTok = await authTokenFor({ sub: "es256-hub-uid", email: "es256-hub@example.com", login_provider: "hub_id", google: false });
  res = await withFetch(backend.handler, () => ssoGrantPost(env, { idToken: hubTok, origin: "https://account.sk-hub.jp" }));
  body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.id, "sk_es256-hub-uid");
});

await t("ES256: 未連携は 409 account_not_linked", async () => {
  const { env } = setup();
  const backend = newAuthBackend({ accounts: [] });
  const unlinkedTok = await authTokenFor({ sub: "not-linked-uid" });
  const res = await withFetch(backend.handler, () => shadowPost(env, { idToken: unlinkedTok, origin: "https://account.sk-hub.jp" }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "account_not_linked");
});

await t("ES256: 不正なトークン（改ざん・期限切れ・別鍵・aud 違い・refresh 用・alg none・匿名・of8）は 401 invalid_token", async () => {
  const { db, env } = setup();
  const backend = newAuthBackend({ accounts: ["es256-sk-uid-1"] });
  const good = await authTokenFor();
  const [h, p, sat] = good.split(".");
  const nowSec = authNowSec();
  const tampered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, "base64url").toString()), sub: "someone-else" })).toString("base64url");
  const otherKey = { AUTH_SIGNING_JWK: JSON.stringify({ ...generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" }), kid: "auth-kid-1", alg: "ES256", use: "sig" }) };
  const bads = [
    `${h}.${tampered}.${sat}`,
    await authTokenFor({ iat: nowSec - 3600, exp: nowSec - 1 }),
    await signAuthJwt(otherKey, authAccessPayload()),
    await authTokenFor({ aud: "other" }),
    await authTokenFor({ token_use: "refresh" }),
    `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT", kid: "auth-kid-1" })).toString("base64url")}.${p}.`,
    await authTokenFor({ login_provider: "anonymous", google: false }),
    await authTokenFor({ login_provider: "of8", google: false })
  ];
  for (const bad of bads) {
    let res = await withFetch(backend.handler, () => shadowPost(env, { idToken: bad, origin: "https://account.sk-hub.jp" }));
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error.code, "invalid_token");
    res = await withFetch(backend.handler, () => ssoGrantPost(env, { idToken: bad, origin: "https://account.sk-hub.jp" }));
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error.code, "invalid_token");
  }
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM shadow_accounts").first()).n, 0);
});

// ===========================================================================

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
