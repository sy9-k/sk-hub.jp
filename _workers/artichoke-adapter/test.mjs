// node _workers/artichoke-adapter/test.mjs
//   ローカルの D1 シム（node:sqlite のインメモリ）とダミー秘密値だけで、アダプタの振る舞いを確かめる。
//   外への通信・本番環境・実在の秘密値は一切使わない。Node 22（node:sqlite）で動かす。
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import worker, { createWorker } from "./src/index.js";
import { signRequest, sha256Hex } from "./src/hmac.js";

// ---------- ローカル定数のダミー秘密値（テストのためだけ。実在の値ではない） ----------
const TEST_SECRET_SK = "test-only-dummy-series-secret-sk-0123456789abcdef";
const TEST_SECRET_SHARED = "test-only-dummy-shared-secret-0123456789abcdef";
const TEST_STORAGE_KEY = "test-only-dummy-storage-master-key-0123456789abcdef";
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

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
    ALLOWED_ORIGINS: "https://sk-hub.jp",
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
async function signed(path, payload, { env, ts = Date.now(), secret, signature, rawBody, method = "POST", workerImpl = worker } = {}) {
  const body = rawBody !== undefined ? rawBody : JSON.stringify(payload ?? {});
  const timestamp = String(ts);
  const usedSecret = secret ?? env.SERIES_SECRET_SK ?? env.SERIES_AUTH_SECRET;
  const sig = signature !== undefined ? signature : await signRequest(usedSecret, timestamp, method, path, body);
  const headers = { "Content-Type": "application/json", "X-Artichoke-Series": "artichoke-account" };
  if (timestamp !== "none") headers["X-Artichoke-Timestamp"] = timestamp;
  if (sig !== "none") headers["X-Artichoke-Signature"] = sig;
  const request = new Request("https://artichoke.sk-hub.jp" + path, { method, headers, body: method === "GET" ? undefined : body });
  return workerImpl.fetch(request, env);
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

await t("register: SK では実装しないので 404", async () => {
  const { env } = setup();
  const res = await signed("/v1/artichoke/register", { id: "sk_uid1", password: "x" }, { env });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "not_found");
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
  const row = await db.prepare("SELECT status FROM token_hashes WHERE token_id = ?").bind("tok_verify_1").first();
  assert.equal(row.status, "active");
});

await t("verify: パスキー未検証・未登録 ID・仮実装の password はいずれも 401 で pending 行を残さない", async () => {
  const { db, env } = setup();
  await seedAccount(db, { id: "sk_uid1" });
  const countPending = async () => (await db.prepare("SELECT COUNT(*) AS n FROM token_hashes").first()).n;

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

  // mode password（ブートストラップは協議中の仮実装なので失敗）
  res = await signed("/v1/artichoke/verify", {
    id: "sk_uid1", mode: "password", password: "whatever",
    token_id: "tok_v_fail_3", token_hash: "3".repeat(64),
  }, { env });
  assert.equal(res.status, 401);
  assert.equal(await countPending(), 0);

  // mode both も同じく失敗
  res = await signed("/v1/artichoke/verify", {
    id: "sk_uid1", mode: "both", password: "whatever", passkey: { verified: true },
    token_id: "tok_v_fail_4", token_hash: "4".repeat(64),
  }, { env });
  assert.equal(res.status, 401);
  assert.equal(await countPending(), 0);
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
  const row = await db.prepare("SELECT status FROM token_hashes WHERE token_id = ?").bind("tok_v_conflict").first();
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
  const pending = await db.prepare("SELECT COUNT(*) AS n FROM token_hashes WHERE status = 'pending'").first();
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
  const rows = (await db.prepare("SELECT * FROM token_hashes WHERE token_id = ?").bind("tok_retry_1").all()).results;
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
  const row = await db.prepare("SELECT status FROM token_hashes WHERE token_id = ?").bind("tok_revive").first();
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
  const row = await db.prepare("SELECT user_id, status FROM token_hashes WHERE token_id = ?").bind("tok_other_series").first();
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
  await db.prepare("INSERT INTO token_hashes (token_id, user_id, series_id, token_hash, issued_at, expires_at, status, created_at) VALUES (?,?,?,?,?,?,'pending',?)")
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
  const row = await db.prepare("SELECT status FROM token_hashes WHERE token_id = ?").bind("tok_d_expired").first();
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

  // request_dedup に残るのは最小メタだけ（本文・値・生トークンを含まない）
  const dedupRow = await db.prepare("SELECT status, response_json, response_status FROM request_dedup WHERE request_id = ?").bind("req_retry_0001").first();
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

  await db.prepare("INSERT INTO request_dedup (request_id, user_id, token_id, status, created_at) VALUES (?,?,?,'processing',?)")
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
  await db.prepare("UPDATE request_dedup SET created_at = ? WHERE request_id = ?").bind(oldCreated, "req_old_00001").run();
  await db.prepare("INSERT INTO request_dedup (request_id, user_id, token_id, status, response_json, response_status, created_at) VALUES (?,?,?,'done',?,?,?)")
    .bind("req_stale_0001", "sk_uid1", tok.tokenId, JSON.stringify({ dedup: true, status: 200, ok: true }), 200, oldCreated).run();
  // 23 時間前の done 行は残る（再送なので replay）
  const recentCreated = Date.now() - 23 * HOUR;
  await db.prepare("INSERT INTO request_dedup (request_id, user_id, token_id, status, response_json, response_status, created_at) VALUES (?,?,?,'done',?,?,?)")
    .bind("req_recent_0001", "sk_uid1", tok.tokenId, JSON.stringify({ dedup: true, status: 200, ok: true }), 200, recentCreated).run();

  // 同じ request_id で再送 → 古い行は掃除され、処理し直される（replay ではない）
  const again = await dataCall(env, { tokenId: tok.tokenId, rawToken: tok.rawToken, requestId: "req_old_00001", request: put("new-value") });
  assert.equal(again.status, 200);
  assert.equal(again.body.ok, true);
  assert.equal("replayed" in again.body, false);
  assert.equal(again.body.data && again.body.data.stored, true);
  const rowAfter = await db.prepare("SELECT created_at FROM request_dedup WHERE request_id = ?").bind("req_old_00001").first();
  assert.ok(rowAfter.created_at > oldCreated, "新しい行に置き換わっている");

  // 古い行は掃除されている / 23 時間前の行は残っている
  const stale = await db.prepare("SELECT COUNT(*) AS n FROM request_dedup WHERE request_id = ?").bind("req_stale_0001").first();
  assert.equal(stale.n, 0);
  const recent = await db.prepare("SELECT COUNT(*) AS n FROM request_dedup WHERE request_id = ?").bind("req_recent_0001").first();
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
    return JSON.stringify({ shadow_accounts: d.shadow_accounts, shadow_firebase_links: d.shadow_firebase_links, token_hashes: d.token_hashes, artichoke_storage: d.artichoke_storage });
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
  const row = await db.prepare("SELECT status, revoked_at FROM token_hashes WHERE token_id = ?").bind("tok_rev_1").first();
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
  assert.deepEqual(h1.bindings, { db: true });
  assert.deepEqual(h1.secretsConfigured, { seriesAuthSecret: true, storageMasterKey: true });

  const res2 = await callGet("/v1/artichoke/health", env);
  const text2 = await res2.text();
  assert.equal(res2.status, 200);
  const h2 = JSON.parse(text2);
  assert.equal(h2.ok, true);
  assert.equal(h2.service, "sk-artichoke");
  for (const secret of [TEST_SECRET_SK, TEST_SECRET_SHARED, TEST_STORAGE_KEY]) {
    assert.equal(text1.includes(secret), false);
    assert.equal(text2.includes(secret), false);
  }

  // シークレット未設定なら /v1/artichoke/health は ok:false（値は返さない）
  const { env: bare } = setup({ SERIES_SECRET_SK: undefined, SERIES_AUTH_SECRET: undefined, STORAGE_MASTER_KEY: undefined });
  const h3 = await (await callGet("/v1/artichoke/health", bare)).json();
  assert.equal(h3.ok, false);
  assert.deepEqual(h3.secretsConfigured, { seriesAuthSecret: false, storageMasterKey: false });
});

// ===========================================================================

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
