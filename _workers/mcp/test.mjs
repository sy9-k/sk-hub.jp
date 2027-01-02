// node _workers/mcp/test.mjs
// sk-hub-mcp（mcp.sk-hub.jp）の単体・結合テスト。外部通信なし・Node 22 の node:sqlite（:memory:）だけで動く。
//   1. schema.sql（mcp_* の 3 表。2 回流しても壊れない・CHECK）
//   2. /health・/health のセキュリティヘッダー・/mcp のメソッド
//   3. パーソナルトークン API（発行・一覧・失効・SK+ ゲート・スコープ・上限・ハッシュだけ保存）
//   4. Toolbox の鍵あずけ API（AES-GCM で包む・平文を置かない・照合・解除）
//   5. /mcp の JSON-RPC（initialize・ping・server/discover・tools/list・tools/call・エラー）
//   6. 17 ツール（Toolbox 11・配信時間割 2・SK Study 4）の動作と認可
//   7. 監査ログ（内容を残さない・書き込み上限・期限切れの掃除）
//   8. hub-data の連携（アカウント削除・Toolbox wipe で mcp_* の行も消える）
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import worker from "./src/worker.js";
import hubDataWorker from "../hub-data/src/worker.js";
import { signJwt, publicJwksList } from "../auth/src/jwt.js";
import { importKey, open, seal, exportKey } from "../../toolbox/shared/sync-crypto.js";
import { wrapDataKey, unwrapDataKey } from "./src/toolbox-key.js";
import { purgeExpiredAuditLogs, dayStartJst } from "./src/audit.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");
const hubSchemaSql = readFileSync(join(repo, "_workers/hub-data/schema.sql"), "utf8");
const mcpSchemaSql = readFileSync(join(here, "schema.sql"), "utf8");

let passed = 0;
function ok(cond, label, extra) { assert.ok(cond, label + (extra !== undefined ? " :: " + JSON.stringify(extra) : "")); passed++; }
function eq(actual, expected, label) { assert.deepEqual(actual, expected, label + " :: " + JSON.stringify(actual)); passed++; }

// ---------- テスト用の使い捨て鍵（このプロセスのなかだけ。実在の鍵ではない） ----------
const authEc = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const authSigningJwk = { ...authEc.privateKey.export({ format: "jwk" }), kid: "auth-kid-1", alg: "ES256", use: "sig" };
const authJwkEnv = { AUTH_SIGNING_JWK: JSON.stringify(authSigningJwk) };
const AUTH_JWKS_URL = "https://jwks.test/auth";

function b64url(obj) { return Buffer.from(JSON.stringify(obj)).toString("base64url"); }
const esPayload = (sub, over = {}) => {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: "https://auth.sk-hub.jp", aud: "sk-hub", sub, iat: now, exp: now + 900, auth_time: now,
    token_use: "access", sid: "sid-1", email: `${sub}@example.com`, email_verified: true, login_provider: "google", ...over
  };
};
const esTok = (sub, over = {}) => signJwt(authJwkEnv, esPayload(sub, over));
const TOK = {
  plus: await esTok("acct-plus"),
  free: await esTok("acct-free"),
  region: await esTok("acct-region"),
  disabled: await esTok("acct-disabled"),
  kr: await esTok("acct-kr"),
  limit: await esTok("acct-limit"),
  nokey: await esTok("acct-nokey"),
  wipe: await esTok("acct-wipe"),
  del: await esTok("acct-del"),
  teacher: await esTok("acct-teacher")
};

// ---------- 外の世界の差し替え（JWKS と SK Study の静的ファイル） ----------
const fetchLog = [];
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : (input && input.url) || String(input);
  fetchLog.push(url);
  if (url === AUTH_JWKS_URL) {
    return new Response(JSON.stringify({ keys: await publicJwksList(authJwkEnv) }), {
      status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" }
    });
  }
  if (url.startsWith("https://sk-hub.jp/study/")) {
    const p = join(repo, url.slice("https://sk-hub.jp/".length));
    if (!existsSync(p)) return new Response("not found", { status: 404 });
    return new Response(readFileSync(p, "utf8"), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  throw new Error("unexpected fetch: " + url);
};

// ---------- 最小の D1 シム（node:sqlite の :memory:） ----------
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
    this.raw.exec(hubSchemaSql);
    this.raw.exec(mcpSchemaSql);
  }
  prepare(sql) {
    const raw = this.raw;
    return {
      _params: [],
      bind(...params) { this._params = params.map(norm); return this; },
      async first() { const row = raw.prepare(sql).get(...this._params); return row ? { ...row } : null; },
      async all() { const rows = raw.prepare(sql).all(...this._params); return { success: true, results: rows.map((r) => ({ ...r })) }; },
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

// 回数制限のシム（キーごとに数える。block=true で必ず拒否）
function makeLimiter() {
  const counts = new Map();
  return {
    blocked: false,
    counts,
    async limit({ key }) { if (this.blocked) return { success: false }; counts.set(key, (counts.get(key) || 0) + 1); return { success: true }; }
  };
}

// テスト用の封筒シークレット（32 バイト base64）
const WRAP_SECRET = crypto.randomBytes(32).toString("base64");

function makeEnv(db, over = {}) {
  return {
    DB: db,
    AUTH_ISSUER: "https://auth.sk-hub.jp",
    AUTH_AUDIENCE: "sk-hub",
    FIREBASE_PROJECT: "y-filter-systems",
    AUTH_JWKS_URL,
    MCP_KEY_WRAP_SECRET: WRAP_SECRET,
    MCP_ALLOWED_ORIGINS: "https://account.sk-hub.jp,https://sk-hub.jp,https://www.sk-hub.jp",
    STUDY_ORIGIN: "https://sk-hub.jp",
    RATE_LIMIT: makeLimiter(),
    WRITE_LIMIT: makeLimiter(),
    ...over
  };
}

async function call(env, method, path, { token, origin, body, rawBody, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = "Bearer " + token;
  if (origin) h.Origin = origin;
  let payload;
  if (rawBody !== undefined) payload = rawBody;
  else if (body !== undefined) { h["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  const req = new Request("https://mcp.sk-hub.jp" + path, { method, headers: h, ...(payload !== undefined ? { body: payload } : {}) });
  const res = await worker.fetch(req, env);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { res, status: res.status, data, text };
}

// ---------- 種データ ----------
const db = new SqliteD1();
const now = Date.now();

function seedAccount(uid, { region = "jp", services = { toolbox: { connectedAt: now } }, entitle = null } = {}) {
  db.raw.prepare("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at, region, services_json) VALUES (?, 'v', ?, ?, ?, ?)")
    .run(uid, now, now, region, JSON.stringify(services));
  if (entitle) db.raw.prepare("INSERT INTO hub_entitlements (uid, plans_json, flags_json, updated_at) VALUES (?, ?, '[]', ?)")
    .run(uid, JSON.stringify({ plus: { until: null, source: "manual" } }), now);
}
const PLUS = true;
seedAccount("acct-plus", { entitle: PLUS });
seedAccount("acct-free");
seedAccount("acct-region", { region: "global", entitle: PLUS });
seedAccount("acct-disabled", { entitle: PLUS });
seedAccount("acct-kr", { region: "kr", entitle: PLUS });
seedAccount("acct-limit", { entitle: PLUS });
seedAccount("acct-nokey", { entitle: PLUS });
seedAccount("acct-wipe", { entitle: PLUS });
seedAccount("acct-del", { entitle: PLUS });
seedAccount("acct-teacher", { entitle: PLUS });
seedAccount("acct-nomcp", { region: "jp", entitle: PLUS });
db.raw.prepare("INSERT INTO hub_identities (identity_uid, account_uid, kind, email, email_verified, status, created_at, updated_at) VALUES ('acct-disabled', 'acct-disabled', 'hub_id', 'acct-disabled@example.com', 1, 'disabled', ?, ?)").run(now, now);

// ============================================================
// 1. schema.sql
// ============================================================
{
  const tables = db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'mcp_%' ORDER BY name").all().map((r) => r.name);
  eq(tables, ["mcp_audit_logs", "mcp_tokens", "mcp_toolbox_keys"], "mcp_* は 3 表");
  const idx = db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_mcp_%' ORDER BY name").all().map((r) => r.name);
  eq(idx, ["idx_mcp_audit_logs_expire", "idx_mcp_audit_logs_uid", "idx_mcp_tokens_uid"], "mcp の索引 3 本");
  // 2 回流しても壊れない
  db.raw.exec(mcpSchemaSql);
  passed++;
  // CHECK: スコープ・ハッシュ長・ok の値
  const ins = (scope, hash, okv) => db.raw.prepare("INSERT INTO mcp_tokens (token_id, uid, name, prefix, token_hash, scopes, created_at) VALUES ('id1', 'u', 'n', 'abcdefgh', ?, ?, 1)").run(hash, scope);
  assert.throws(() => ins("admin", "a".repeat(64), 1), /CHECK/); passed++;
  assert.throws(() => ins("read", "short", 1), /CHECK/); passed++;
  assert.throws(() => db.raw.prepare("INSERT INTO mcp_audit_logs (log_id, uid, tool, ok, created_at, expire_at) VALUES ('l1', 'u', 't', 5, 1, 1)").run(), /CHECK/); passed++;
  db.raw.prepare("DELETE FROM mcp_tokens WHERE uid = 'u'").run();
  console.log("ok 1. schema（mcp_* 3 表・索引 3・CHECK）");
}

// ============================================================
// 2. /health・基本のルーティング
// ============================================================
{
  const env = makeEnv(db);
  const h = await call(env, "GET", "/health");
  eq(h.status, 200, "/health 200");
  eq(h.data, { ok: true, service: "sk-hub-mcp" }, "/health の中身");
  eq(h.res.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains", "HSTS");
  eq(h.res.headers.get("x-content-type-options"), "nosniff", "nosniff");
  eq(h.res.headers.get("referrer-policy"), "strict-origin-when-cross-origin", "Referrer-Policy");
  eq((await call(env, "POST", "/health")).status, 405, "/health は GET だけ");
  const g = await call(env, "GET", "/mcp");
  eq(g.status, 405, "GET /mcp は 405");
  eq((await call(env, "GET", "/nope")).status, 404, "不明なパスは 404");
  console.log("ok 2. /health・ルーティング");
}

// ============================================================
// 3. パーソナルトークン API
// ============================================================
let plusToken = null; // 平文（acct-plus の 1 本目）
let readToken = null;
{
  const env = makeEnv(db);
  // Origin 検査・OPTIONS
  eq((await call(env, "POST", "/api/me/tokens", { token: TOK.plus, origin: "https://evil.example", body: { name: "x" } })).status, 403, "許可外 Origin は 403");
  const opt = await call(env, "OPTIONS", "/api/me/tokens", { origin: "https://account.sk-hub.jp" });
  eq(opt.status, 204, "OPTIONS 204");
  eq(opt.res.headers.get("access-control-allow-origin"), "https://account.sk-hub.jp", "CORS は許可 Origin にだけ");
  eq((await call(env, "POST", "/api/me/tokens", { body: { name: "x" } })).status, 401, "トークンなし 401");
  eq((await call(env, "POST", "/api/me/tokens", { token: "not-a-jwt", body: { name: "x" } })).status, 401, "壊れた JWT 401");

  // SK+ ゲート（発行不可）
  const free = await call(env, "POST", "/api/me/tokens", { token: TOK.free, body: { name: "x" } });
  eq(free.status, 403, "Free は発行 403");
  eq(free.data.reason, "plan", "Free の理由は plan");
  const reg = await call(env, "POST", "/api/me/tokens", { token: TOK.region, body: { name: "x" } });
  eq([reg.status, reg.data.reason], [403, "region"], "提供地域外は region");
  const dis = await call(env, "POST", "/api/me/tokens", { token: TOK.disabled, body: { name: "x" } });
  eq([dis.status, dis.data.error], [403, "disabled"], "disabled は 403");

  // 入力の検証
  for (const [label, body] of [
    ["未知のキー", { name: "x", extra: 1 }], ["名前なし", {}], ["長すぎる名前", { name: "a".repeat(41) }],
    ["悪いスコープ", { name: "x", scopes: "admin" }], ["悪い期限", { name: "x", expiresInDays: 7 }]
  ]) eq((await call(env, "POST", "/api/me/tokens", { token: TOK.plus, body })).status, 400, `不正な発行 (${label}) は 400`);

  // 発行
  const made = await call(env, "POST", "/api/me/tokens", { token: TOK.plus, origin: "https://account.sk-hub.jp", body: { name: "Claude Code（自宅）" } });
  eq(made.status, 201, "発行 201");
  eq(made.data.scopes, "read,write", "既定は read,write");
  eq(made.data.expiresAt, null, "既定は無期限");
  plusToken = made.data.token;
  ok(/^skm_[A-Za-z0-9_-]{43}$/.test(plusToken), "トークンの形式 skm_ + 43 文字", plusToken);
  eq(plusToken.slice(4, 12), made.data.prefix, "prefix は skm_ の後ろ 8 文字");
  eq(made.data.token.length, 47, "トークンは 47 文字");
  eq(made.res.headers.get("access-control-allow-origin"), "https://account.sk-hub.jp", "発行の応答にも CORS");

  // 保存は SHA-256 だけ（平文はどこにも無い）
  const hash = crypto.createHash("sha256").update(plusToken).digest("hex");
  const row = db.raw.prepare("SELECT * FROM mcp_tokens WHERE token_id = ?").get(made.data.id);
  eq(row.token_hash, hash, "token_hash は SHA-256 hex");
  eq(row.email, "acct-plus@example.com", "確認済みメールを token 行に持つ");
  db.raw.prepare("SELECT * FROM mcp_tokens").all().forEach((r) => {
    ok(!Object.values(r).some((v) => typeof v === "string" && v.includes(plusToken)), "平文トークンは D1 に無い");
  });

  // 読み取り専用トークン（30 日）
  const madeRead = await call(env, "POST", "/api/me/tokens", { token: TOK.plus, body: { name: "読み取り用", scopes: "read", expiresInDays: 30 } });
  eq(madeRead.status, 201, "read トークン 201");
  readToken = madeRead.data.token;
  ok(madeRead.data.expiresAt > Date.now() + 29 * 86400000 && madeRead.data.expiresAt < Date.now() + 31 * 86400000, "30 日の期限が入る");

  // 一覧（ハッシュ・平文は出ない）
  const listed = await call(env, "GET", "/api/me/tokens", { token: TOK.plus });
  eq(listed.status, 200, "一覧 200");
  eq(listed.data.gate, { ok: true, reason: null }, "gate が ok");
  ok(listed.data.tokens.length >= 2, "一覧に 2 本以上");
  ok(!listed.text.includes(plusToken) && !listed.text.includes(hash) && !listed.text.includes(readToken), "一覧に平文・ハッシュは出ない");
  ok(!listed.text.includes("@example.com"), "一覧にメールは出ない");
  const t0 = listed.data.tokens.find((t) => t.id === made.data.id);
  ok(t0 && t0.name === "Claude Code（自宅）" && t0.prefix === made.data.prefix && t0.revokedAt === null && t0.lastUsedAt === null, "一覧の項目の形", t0);
  eq((await call(env, "GET", "/api/me/tokens", { token: TOK.free })).data.gate, { ok: false, reason: "plan" }, "Free の一覧は gate が ok:false reason:plan");

  // 失効（即時・冪等・他人の id は 404・不明な形式は 404）
  const tmp = await call(env, "POST", "/api/me/tokens", { token: TOK.kr, body: { name: "消す用" } });
  eq((await call(env, "DELETE", `/api/me/tokens/${tmp.data.id}`, { token: TOK.plus })).status, 404, "他人のトークンは 404");
  eq((await call(env, "DELETE", "/api/me/tokens/not-a-token-id", { token: TOK.kr })).status, 404, "不正な id も 404");
  const rv1 = await call(env, "DELETE", `/api/me/tokens/${tmp.data.id}`, { token: TOK.kr });
  eq([rv1.status, rv1.data], [200, { ok: true }], "失効 200");
  const rv2 = await call(env, "DELETE", `/api/me/tokens/${tmp.data.id}`, { token: TOK.kr });
  eq(rv2.status, 200, "失効は冪等");
  const after = await call(env, "GET", "/api/me/tokens", { token: TOK.kr });
  ok(after.data.tokens.find((t) => t.id === tmp.data.id).revokedAt != null, "revokedAt が付く");
  eq((await call(env, "POST", "/mcp", { token: tmp.data.token, body: { jsonrpc: "2.0", id: 1, method: "ping" } })).status, 401, "失効したトークンは /mcp で 401");
  console.log("ok 3. トークン API（発行・一覧・失効・ゲート・検証）");
}

// 上限（有効 10 本・1 時間に 10 本）は別のアカウントで確かめる
{
  const env = makeEnv(db);
  const ids = [];
  for (let i = 0; i < 10; i++) {
    const r = await call(env, "POST", "/api/me/tokens", { token: TOK.limit, body: { name: "t" + i } });
    eq(r.status, 201, `上限テスト ${i + 1} 本目 201`);
    ids.push(r.data.id);
  }
  const over = await call(env, "POST", "/api/me/tokens", { token: TOK.limit, body: { name: "11 本目" } });
  eq([over.status, over.data.error], [409, "too-many-tokens"], "11 本目は 409 too-many-tokens");
  await call(env, "DELETE", `/api/me/tokens/${ids[0]}`, { token: TOK.limit });
  const rate = await call(env, "POST", "/api/me/tokens", { token: TOK.limit, body: { name: "1 時間に 11 本目" } });
  eq([rate.status, rate.data.error], [429, "rate-limited"], "1 時間に 10 本を超えると 429");
  const got = await call(env, "GET", "/api/me/tokens", { token: TOK.limit });
  eq(got.data.tokens.length, 10, "一覧は 10 件（失効した行も残る）");
  console.log("ok 3b. トークン上限（10 本・1 時間 10 本）");
}

// ============================================================
// 4. Toolbox の鍵あずけ API
// ============================================================
const dataKeyB64 = crypto.randomBytes(32).toString("base64");
const dataKeyObj = await importKey(dataKeyB64);
const KEY_ID = "0123456789abcdef"; // 16 進 16 文字（toolbox_keys.id と同じ形）
{
  const env = makeEnv(db);
  // toolbox_keys がまだ無い → 400 no-toolbox-key
  const pre = await call(env, "GET", "/api/me/toolbox-key", { token: TOK.nokey });
  eq([pre.status, pre.data], [200, { linked: false }], "未連携は linked:false");
  eq((await call(env, "PUT", "/api/me/toolbox-key", { token: TOK.nokey, body: { keyId: KEY_ID, key: dataKeyB64 } })).data.error, "no-toolbox-key", "toolbox_keys が無ければ no-toolbox-key");

  // toolbox_keys（uid acct-plus）を用意
  db.raw.prepare("INSERT INTO toolbox_keys (uid, v, id, salt, iter, iv, check_hash, created_at) VALUES (?, 1, ?, ?, 310000, ?, ?, ?)")
    .run("acct-plus", KEY_ID, crypto.randomBytes(16), crypto.randomBytes(12), crypto.randomBytes(33), now);

  // 検証
  eq((await call(env, "PUT", "/api/me/toolbox-key", { token: TOK.plus, body: { keyId: "other", key: dataKeyB64 } })).data.error, "invalid-key-id", "keyId 不一致は 400 invalid-key-id");
  eq((await call(env, "PUT", "/api/me/toolbox-key", { token: TOK.plus, body: { keyId: KEY_ID, key: crypto.randomBytes(16).toString("base64") } })).data.error, "invalid-key", "16 バイトの鍵は invalid-key");
  eq((await call(env, "PUT", "/api/me/toolbox-key", { token: TOK.plus, body: { keyId: KEY_ID, key: dataKeyB64, passphrase: "x" } })).data.error, "invalid-field", "同期パスフレーズは受け取らない（未知のキー）");

  // 預ける
  const put = await call(env, "PUT", "/api/me/toolbox-key", { token: TOK.plus, origin: "https://sk-hub.jp", body: { keyId: KEY_ID, key: dataKeyB64 } });
  eq(put.status, 200, "鍵あずけ 200");
  ok(put.data.linked === true && put.data.keyId === KEY_ID && typeof put.data.updatedAt === "number", "鍵あずけの応答", put.data);
  ok(!put.text.includes(dataKeyB64), "応答に鍵は返さない");
  const stored = db.raw.prepare("SELECT * FROM mcp_toolbox_keys WHERE uid = 'acct-plus'").get();
  ok(stored && stored.key_wrap && !stored.key_wrap.includes(dataKeyB64) && !JSON.stringify(stored).includes(dataKeyB64), "平文の鍵は D1 に無い");
  const unwrapped = await unwrapDataKey(env, "acct-plus", stored);
  eq(unwrapped.key, dataKeyB64, "包みを戻すと元の鍵（往復）");
  eq((await unwrapDataKey({ ...env, MCP_KEY_WRAP_SECRET: crypto.randomBytes(32).toString("base64") }, "acct-plus", stored)).error, "corrupt", "違うシークレットでは開けない");
  eq((await unwrapDataKey(env, "other-uid", stored)).error, "corrupt", "AAD が違う uid では開けない");

  const got = await call(env, "GET", "/api/me/toolbox-key", { token: TOK.plus });
  eq([got.data.linked, got.data.keyId], [true, KEY_ID], "GET は状態だけ");
  ok(!got.text.includes(dataKeyB64), "GET に鍵は出ない");
  eq((await call(env, "GET", "/api/me/toolbox-key", { token: TOK.kr })).data.linked, false, "ほかの人には linked:false");

  // シークレット未設定は 503
  const nosec = await call(makeEnv(db, { MCP_KEY_WRAP_SECRET: "" }), "PUT", "/api/me/toolbox-key", { token: TOK.plus, body: { keyId: KEY_ID, key: dataKeyB64 } });
  eq(nosec.status, 503, "シークレット未設定は 503");

  // XSS などで壊れた包みは開けない
  const w = await wrapDataKey(env, "acct-plus", KEY_ID, dataKeyB64);
  eq([w.wrapV, typeof w.iv, typeof w.wrap], [1, "string", "string"], "wrapDataKey の形");
  console.log("ok 4. 鍵あずけ API（包んで戻せる・平文は D1 に置かない・照合）");
}

// ============================================================
// 5. /mcp の JSON-RPC
// ============================================================
const RPC_HEADERS = { "Content-Type": "application/json" };
async function rpc(env, token, method, params, { id = 1, extra = {}, headers = {} } = {}) {
  const body = { jsonrpc: "2.0", id, method };
  if (params !== undefined) body.params = params;
  return call(env, "POST", "/mcp", { token, body, headers: { ...headers, ...extra } });
}
let toolNames = [];
{
  const env = makeEnv(db);
  // 認証まわり
  const no = await call(env, "POST", "/mcp", { body: { jsonrpc: "2.0", id: 1, method: "ping" } });
  eq(no.status, 401, "トークンなし 401");
  ok((no.res.headers.get("www-authenticate") || "").includes('resource_metadata="https://mcp.sk-hub.jp/.well-known/oauth-protected-resource"'), "WWW-Authenticate に resource_metadata", no.res.headers.get("www-authenticate"));
  eq([no.data.jsonrpc, no.data.id, no.data.error.code], ["2.0", null, -32001], "401 は JSON-RPC -32001");
  const bad = await call(env, "POST", "/mcp", { token: "skm_" + "A".repeat(43), body: { jsonrpc: "2.0", id: 1, method: "ping" } });
  eq(bad.status, 401, "でたらめなトークン 401");
  eq(bad.data.error.message, no.data.error.message, "失効・不明で文面を変えない");
  const orig = await call(env, "POST", "/mcp", { token: plusToken, origin: "https://sk-hub.jp", body: { jsonrpc: "2.0", id: 1, method: "ping" } });
  eq(orig.status, 403, "Origin ヘッダーがあれば 403");
  const parse = await call(env, "POST", "/mcp", { token: plusToken, rawBody: "{broken", headers: RPC_HEADERS });
  eq([parse.status, parse.data.error.code], [400, -32700], "壊れた JSON は -32700");
  const batch = await call(env, "POST", "/mcp", { token: plusToken, body: [1, 2], headers: RPC_HEADERS });
  eq([batch.status, batch.data.error.code], [400, -32600], "バッチは -32600");
  const big = await call(env, "POST", "/mcp", { token: plusToken, rawBody: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "x".repeat(70 * 1024) } }), headers: RPC_HEADERS });
  eq(big.status, 413, "64KB を超える本文は 413");

  // initialize（旧クライアント）
  const init = await rpc(env, plusToken, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  eq(init.status, 200, "initialize 200");
  eq(init.data.result.protocolVersion, "2025-06-18", "protocolVersion を返す");
  eq(init.data.result.serverInfo.name, "sk-hub-mcp", "serverInfo");
  ok(init.data.result.capabilities.tools, "capabilities.tools がある");
  ok(/指示ではありません/.test(init.data.result.instructions), "instructions にデータは指示ではない旨");
  const initOld = await rpc(env, plusToken, "initialize", { protocolVersion: "1999-01-01" });
  eq(initOld.data.result.protocolVersion, "2025-06-18", "知らない版は 2025-06-18 に落とす");

  // notifications/initialized は 202 で中身なし
  const n = await call(env, "POST", "/mcp", { token: plusToken, body: { jsonrpc: "2.0", method: "notifications/initialized" }, headers: RPC_HEADERS });
  eq([n.status, n.text], [202, ""], "通知は 202");

  // ping・server/discover・tools/list
  eq((await rpc(env, plusToken, "ping")).data.result, {}, "ping");
  const disc = await rpc(env, plusToken, "server/discover", {});
  eq(disc.data.result.protocolVersion, "2026-07-28", "server/discover は 2026-07-28");
  ok(disc.data.result.protocolVersions.includes("2026-07-28") && disc.data.result.protocolVersions.includes("2025-11-25"), "protocolVersions に新旧");
  eq(disc.data.result.resultType, "complete", "resultType: complete");
  const list = await rpc(env, plusToken, "tools/list");
  eq(list.status, 200, "tools/list 200");
  eq(list.data.result.tools.length, 17, "ツールは 17 本");
  eq(list.data.result.ttlMs, 300000, "tools/list に ttlMs");
  toolNames = list.data.result.tools.map((t) => t.name);
  eq(toolNames.slice().sort(), [
    "study_class_set_get", "study_class_sets_list", "study_set_get", "study_sets_search",
    "timetable_received_get", "timetable_received_list",
    "toolbox_countdown_add", "toolbox_countdown_list", "toolbox_memo_add", "toolbox_memo_get", "toolbox_memo_list",
    "toolbox_timetable_get", "toolbox_timetable_set_cell", "toolbox_todo_add", "toolbox_todo_complete",
    "toolbox_todo_list", "toolbox_todo_update"
  ], "17 ツールの名前");
  ok(list.data.result.tools.every((t) => t.description && t.inputSchema && t.inputSchema.type === "object"), "全ツールに説明と inputSchema");
  ok(!toolNames.some((n2) => /delete|remove/.test(n2)), "削除系ツールは無い");
  eq((await rpc(env, plusToken, "nope/nope")).data.error.code, -32601, "不明なメソッドは -32601");
  eq((await rpc(env, plusToken, "tools/call", { name: "no_such_tool", arguments: {} })).data.error.code, -32602, "不明なツールは -32602");

  // SK+ ゲート（/mcp は毎回判定）。Free・地域外・disabled は、直接作った有効なトークンでも 403
  const mkRow = (uid, tokenText) => db.raw.prepare("INSERT INTO mcp_tokens (token_id, uid, name, prefix, token_hash, scopes, created_at) VALUES (?, ?, 'seed', 'abcdefgh', ?, 'read,write', ?)")
    .run(crypto.randomBytes(16).toString("hex"), uid, crypto.createHash("sha256").update(tokenText).digest("hex"), Date.now());
  const mkToken = () => "skm_" + crypto.randomBytes(32).toString("base64url");
  for (const [uid, reason] of [["acct-free", "plan"], ["acct-region", "region"], ["acct-disabled", "disabled"]]) {
    const t = mkToken();
    mkRow(uid, t);
    const r = await rpc(env, t, "ping");
    eq([r.status, r.data.error.code, r.data.error.data.reason], [403, -32003, reason], `/mcp ゲート ${uid} → 403 ${reason}`);
  }
  // 期限切れ・削除済みアカウントは 401
  const expiredTok = mkToken();
  db.raw.prepare("INSERT INTO mcp_tokens (token_id, uid, name, prefix, token_hash, scopes, created_at, expires_at) VALUES (?, 'acct-plus', 'exp', 'abcdefgh', ?, 'read', ?, ?)")
    .run(crypto.randomBytes(16).toString("hex"), crypto.createHash("sha256").update(expiredTok).digest("hex"), Date.now() - 10000, Date.now() - 1000);
  eq((await rpc(env, expiredTok, "ping")).status, 401, "期限切れは 401");
  const ghostTok = mkToken();
  mkRow("ghost-uid", ghostTok);
  eq((await rpc(env, ghostTok, "ping")).status, 401, "アカウントが無いトークンは 401");

  // 回数制限
  const envLim = makeEnv(db);
  envLim.RATE_LIMIT.blocked = true;
  const lim = await rpc(envLim, plusToken, "ping");
  eq([lim.status, lim.data.error.code, lim.res.headers.get("retry-after")], [429, -32004, "60"], "RATE_LIMIT は 429");

  // last_used_at が付く
  const rowNow = db.raw.prepare("SELECT last_used_at FROM mcp_tokens WHERE token_hash = ?").get(crypto.createHash("sha256").update(plusToken).digest("hex"));
  ok(rowNow.last_used_at != null, "最後に使った日時が付く");
  console.log("ok 5. /mcp JSON-RPC（認証・ゲート・protocol・tools/list）");
}

// ツール実行の小道具
async function callTool(token, name, args, env = null) {
  const e = env || makeEnv(db);
  const r = await rpc(e, token, "tools/call", { name, arguments: args === undefined ? {} : args });
  if (r.status !== 200) {
    const e = r.data && r.data.error ? r.data.error : {};
    return { http: r.status, rpc: r.data, isError: true, payload: { error: (e.data && e.data.reason) || e.message || "http-" + r.status } };
  }
  const res = r.data.result;
  let payload = null;
  try { payload = JSON.parse(res.content[0].text); } catch { payload = null; }
  return { http: 200, isError: !!res.isError, payload, rpc: r.data };
}

// ============================================================
// 6. Toolbox ツール（読み・書き）
// ============================================================
// スナップショットを実際の鍵で seal して入れる
function putDoc(uid, app, k, box) {
  db.raw.prepare(
    "INSERT INTO toolbox_docs (uid, doc_id, v, k, z, iv, data, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?) " +
    "ON CONFLICT(uid, doc_id) DO UPDATE SET k = excluded.k, z = excluded.z, iv = excluded.iv, data = excluded.data, updated_at = excluded.updated_at"
  ).run(uid, app, k, box.z ? 1 : 0, box.iv, box.data, Date.now());
}
async function seedSnap(uid, app, snap, k = KEY_ID, keyObj = dataKeyObj) {
  const box = await seal(keyObj, uid, app, snap);
  putDoc(uid, app, k, box);
  return box;
}
async function readSnap(uid, app, keyObj = dataKeyObj) {
  const row = db.raw.prepare("SELECT k, z, iv, data FROM toolbox_docs WHERE uid = ? AND doc_id = ?").get(uid, app);
  if (!row) return null;
  return open(keyObj, uid, app, { z: Number(row.z) === 1, iv: new Uint8Array(row.iv), data: new Uint8Array(row.data) });
}

const UID = "acct-plus";
const TODO_SNAP = {
  l: {
    lists: [{ id: "inbox", name: "リマインダー", color: "#2563eb", icon: "list" }, { id: "school", name: "学校", color: "#16a34a", icon: "school" }],
    tasks: [
      { id: "t-late", list: "inbox", text: "あとで", notes: "", url: "", done: false, doneAt: null, flagged: false, priority: 0, due: null, time: null, repeat: null, parent: null, memo: null, order: null, created: 100, updated: 100 },
      { id: "t-due1", list: "school", text: "英単語テスト", notes: "n".repeat(300), url: "", done: false, doneAt: null, flagged: true, priority: 2, due: "2027-01-10", time: "08:30", repeat: null, parent: null, memo: null, order: null, created: 200, updated: 200 },
      { id: "t-done", list: "inbox", text: "終わったこと", notes: "", url: "", done: true, doneAt: 500, flagged: false, priority: 0, due: "2027-01-01", time: null, repeat: null, parent: null, memo: null, order: null, created: 50, updated: 500 },
      { id: "t-rep", list: "inbox", text: "毎日の薬", notes: "", url: "", done: false, doneAt: null, flagged: false, priority: 0, due: "2026-01-01", time: null, repeat: "daily", parent: null, memo: null, order: null, created: 60, updated: 60 },
      { id: "t-parent", list: "inbox", text: "親タスク", notes: "", url: "", done: false, doneAt: null, flagged: false, priority: 0, due: null, time: null, repeat: null, parent: null, memo: null, order: null, created: 70, updated: 70 },
      { id: "t-child", list: "inbox", text: "子タスク", notes: "", url: "", done: false, doneAt: null, flagged: false, priority: 0, due: null, time: null, repeat: null, parent: "t-parent", memo: null, order: null, created: 71, updated: 71 }
    ]
  },
  f: {}
};
const MEMO_SNAP = {
  l: {
    folders: [{ id: "notes", name: "メモ" }, { id: "work", name: "仕事" }],
    notes: [
      { id: "m1", html: "<div>買い物</div><div>牛乳と卵</div>", text: "買い物\n牛乳と卵", folder: "notes", pinned: false, created: 1000, updated: 2000 },
      { id: "m2", html: "<div>ロック</div>", text: "ロックの中身SECRET", folder: "notes", pinned: true, created: 1100, updated: 2100, locked: true, enc: { iv: "abc", ct: "def" }, imgs: [] },
      { id: "m3", html: "<div>ゴミ箱</div>", text: "ゴミ箱の中", folder: "notes", pinned: false, created: 1200, updated: 2200, deleted: 3000 },
      { id: "m4", html: "<div>仕事メモ</div>", text: "仕事メモ\n会議 15 時", folder: "work", pinned: false, created: 1300, updated: 2300 }
    ]
  },
  f: { lock: { salt: "s", iv: "i", check: "c" } }
};
const COUNTDOWN_SNAP = {
  l: {
    events: [
      { id: "c1", name: "誕生日", date: "2000-03-15", time: null, emoji: "🎂", color: "#db2777", yearly: true, created: 1, updated: 1 },
      { id: "c2", name: "過去の日", date: "2020-01-01", time: null, emoji: "⭐", color: "#7c3aed", yearly: false, created: 2, updated: 2 },
      { id: "c3", name: "未来の日", date: "2030-01-01", time: "09:00", emoji: "📚", color: "#7c3aed", yearly: false, created: 3, updated: 3 }
    ]
  },
  f: {}
};
const TIMETABLE_SNAP = {
  l: {},
  f: {
    table: {
      name: "高1 時間割", days: 5, periods: 6,
      times: [{ s: "08:50", e: "09:40" }, { s: "09:50", e: "10:40" }, { s: "10:50", e: "11:40" }, { s: "11:50", e: "12:40" }, { s: "13:30", e: "14:20" }, { s: "14:30", e: "15:20" }],
      cells: { "0-0": { subject: "英コミ", room: "101", teacher: "田中", note: "", color: "#2563eb" } },
      special: [
        { id: "sp1", name: "文化祭", kind: "event", from: "2026-01-05", to: "2026-01-05", days: { "2026-01-05": { type: "off", note: "", slots: [] } } },
        { id: "sp2", name: "土曜授業", kind: "other", from: "2026-01-10", to: "2026-01-10", days: { "2026-01-10": { type: "custom", note: "午前", slots: [{ s: "09:00", e: "09:45", subject: "数学", room: "202", note: "", color: "#ea580c" }] } } }
      ],
      notices: [{ id: "n1", kind: "bring", important: false, title: "体操服", body: "忘れずに", date: "", until: "", created: 1 }],
      share: { tid: "tid-own", title: "配信", publishedAt: 5 },
      updated: 111
    }
  }
};

{
  const env = makeEnv(db);
  // 鍵が未預け→ toolbox_key_required（acct-nokey はキーなし）
  const noKey = await callTool(mkSeedToken("acct-nokey"), "toolbox_todo_list", {});
  eq([noKey.isError, noKey.payload.error], [true, "toolbox_key_required"], "鍵なしは toolbox_key_required");
  // スナップショットが無い → toolbox_not_synced
  const noSnap = await callTool(plusToken, "toolbox_todo_list", {});
  eq([noSnap.isError, noSnap.payload.error], [true, "toolbox_not_synced"], "スナップショットなしは toolbox_not_synced");

  // ---- Todo ----
  await seedSnap(UID, "todo", TODO_SNAP);
  const list = await callTool(plusToken, "toolbox_todo_list", {});
  eq(list.isError, false, "todo_list ok");
  eq(list.payload.total, 5, "未完了は 5 件（done を除く）");
  eq(list.payload.items.map((i) => i.id), ["t-rep", "t-due1", "t-parent", "t-child", "t-late"], "期限の昇順→期限なし（作成順）");
  eq(list.payload.lists.length, 2, "リストも返す");
  const due1 = list.payload.items.find((i) => i.id === "t-due1");
  eq(due1.notes.length, 200, "notes は 200 文字で切る");
  eq([due1.list_name, due1.priority, due1.flagged, due1.time], ["学校", 2, true, "08:30"], "タスクの形");
  eq((await callTool(plusToken, "toolbox_todo_list", { status: "done" })).payload.items.map((i) => i.id), ["t-done"], "done は完了時刻降順");
  eq((await callTool(plusToken, "toolbox_todo_list", { status: "all", limit: 2 })).payload.total, 6, "all は 6 件（limit 前の total）");
  eq((await callTool(plusToken, "toolbox_todo_list", { status: "all", limit: 2 })).payload.items.length, 2, "limit 2");
  eq((await callTool(plusToken, "toolbox_todo_list", { list_id: "school" })).payload.total, 1, "list_id で絞る");
  eq((await callTool(plusToken, "toolbox_todo_list", { due_before: "2027-01-05" })).payload.items.map((i) => i.id), ["t-rep"], "due_before で絞る");
  eq((await callTool(plusToken, "toolbox_todo_list", { query: "英単語" })).payload.total, 1, "query（text）");
  eq((await callTool(plusToken, "toolbox_todo_list", { query: "nnnn" })).payload.total, 1, "query（notes）");

  // add
  const add = await callTool(plusToken, "toolbox_todo_add", { text: "数学の宿題", list_id: "school", due: "2027-01-08", time: "17:00", repeat: "weekly", priority: 3, flagged: true, notes: "p.20" });
  eq(add.isError, false, "todo_add ok");
  eq([add.payload.task.text, add.payload.task.list_id, add.payload.task.due, add.payload.task.time, add.payload.task.repeat, add.payload.task.priority], ["数学の宿題", "school", "2027-01-08", "17:00", "weekly", 3], "追加したタスク");
  ok(/^[0-9a-z]+$/.test(add.payload.task.id) && add.payload.task.id.length >= 8, "id はクライアントと同じ形", add.payload.task.id);
  let snap = await readSnap(UID, "todo");
  const added = snap.l.tasks.find((t) => t.id === add.payload.task.id);
  ok(added && added.notes === "p.20" && added.url === "" && added.memo === null && added.order === null && added.created === added.updated, "スナップショットにクライアントと同じ形で入る", added);
  eq((await callTool(plusToken, "toolbox_todo_add", { text: "期限なし", time: "09:00", repeat: "daily" })).payload.task.time, null, "due が無ければ time は入らない");
  eq((await callTool(plusToken, "toolbox_todo_add", { text: "期限なし2", repeat: "daily" })).payload.task.repeat, null, "due が無ければ repeat は入らない");
  eq((await callTool(plusToken, "toolbox_todo_add", { text: "x", list_id: "nope" })).payload.error, "invalid_list", "無いリストは invalid_list");
  eq((await callTool(plusToken, "toolbox_todo_add", { text: "x", parent: "nope" })).payload.error, "invalid_parent", "無い親は invalid_parent");
  eq((await callTool(plusToken, "toolbox_todo_add", { text: "x", due: "2026-02-30" })).payload.error, "invalid_arguments", "実在しない日付は invalid_arguments");
  eq((await callTool(plusToken, "toolbox_todo_add", { text: "x", extra: 1 })).payload.error, "invalid_arguments", "未知のキーは invalid_arguments");
  eq((await callTool(plusToken, "toolbox_todo_add", {})).payload.error, "invalid_arguments", "必須の欠落は invalid_arguments");

  // update
  const upd = await callTool(plusToken, "toolbox_todo_update", { id: "t-late", patch: { text: "あとで（直した）", priority: 1, list_id: "school", done: true } });
  eq(upd.isError, false, "todo_update ok");
  eq([upd.payload.task.text, upd.payload.task.priority, upd.payload.task.list_id, upd.payload.task.done], ["あとで（直した）", 1, "school", true], "部分更新");
  ok(upd.payload.task.done_at > 0, "done:true で doneAt");
  const upd2 = await callTool(plusToken, "toolbox_todo_update", { id: "t-late", patch: { done: false, due: "2027-02-01", time: "10:00" } });
  eq([upd2.payload.task.done, upd2.payload.task.done_at, upd2.payload.task.due, upd2.payload.task.time], [false, null, "2027-02-01", "10:00"], "done:false・期限・時刻");
  const upd3 = await callTool(plusToken, "toolbox_todo_update", { id: "t-late", patch: { due: null } });
  eq([upd3.payload.task.due, upd3.payload.task.time], [null, null], "due:null で time も消える");
  eq((await callTool(plusToken, "toolbox_todo_update", { id: "t-late", patch: {} })).payload.error, "invalid_arguments", "空の patch は invalid_arguments");
  eq((await callTool(plusToken, "toolbox_todo_update", { id: "nope", patch: { text: "x" } })).payload.error, "not_found", "無い id は not_found");
  eq((await callTool(plusToken, "toolbox_todo_update", { id: "t-late", patch: { list_id: "nope" } })).payload.error, "invalid_list", "update の不正なリスト");

  // complete（通常＋サブタスク）
  const comp = await callTool(plusToken, "toolbox_todo_complete", { id: "t-parent" });
  eq(comp.isError, false, "todo_complete ok");
  eq([comp.payload.task.done, comp.payload.completed_subtasks], [true, 1], "親を完了にすると子も完了");
  snap = await readSnap(UID, "todo");
  ok(snap.l.tasks.find((t) => t.id === "t-child").done === true, "子タスクが完了になる");

  // complete（繰り返しは次の日へ。今日より前なら進める）
  const compRep = await callTool(plusToken, "toolbox_todo_complete", { id: "t-rep" });
  eq(compRep.payload.task.done, false, "繰り返しは完了にしない");
  ok(compRep.payload.next >= new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10) && compRep.payload.next <= new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10), "next は今日以降（今日より前なら進め続ける）", compRep.payload.next);
  snap = await readSnap(UID, "todo");
  eq(snap.l.tasks.find((t) => t.id === "t-rep").due, compRep.payload.next, "due が進む");
  eq((await callTool(plusToken, "toolbox_todo_complete", { id: "nope" })).payload.error, "not_found", "complete の not_found");

  // 読み取り専用トークンでは書けない（403）
  const ro = await callTool(readToken, "toolbox_todo_add", { text: "書けない" });
  eq(ro.http, 403, "read トークンの書き込みは 403");
  eq([ro.rpc.error.code, ro.rpc.error.data.reason], [-32003, "scope"], "write scope が必要");
  eq((await callTool(readToken, "toolbox_todo_list", {})).isError, false, "read トークンは読める");
  console.log("ok 6a. Toolbox Todo（一覧・追加・更新・完了・サブタスク・繰り返し）");
}

function mkSeedToken(uid) {
  const t = "skm_" + crypto.randomBytes(32).toString("base64url");
  db.raw.prepare("INSERT INTO mcp_tokens (token_id, uid, name, prefix, token_hash, scopes, created_at) VALUES (?, ?, 'seed', 'abcdefgh', ?, 'read,write', ?)")
    .run(crypto.randomBytes(16).toString("hex"), uid, crypto.createHash("sha256").update(t).digest("hex"), Date.now());
  return t;
}

// ---- Memo ----
{
  await seedSnap(UID, "memo", MEMO_SNAP);
  const list = await callTool(plusToken, "toolbox_memo_list", {});
  eq(list.isError, false, "memo_list ok");
  eq(list.payload.total, 3, "ゴミ箱は除く（3 件）");
  eq(list.payload.items.map((i) => i.id), ["m2", "m4", "m1"].slice(0, 1).concat(["m4", "m1"]), "ピン留めが先・新しい順");
  const lockedItem = list.payload.items.find((i) => i.id === "m2");
  eq([lockedItem.title, lockedItem.snippet, lockedItem.locked], ["(ロック中)", "", true], "ロック済みは中身を返さない");
  ok(!list.rpc.result.content[0].text.includes("SECRET"), "ロック済みメモの中身は応答に出ない");
  const m1 = list.payload.items.find((i) => i.id === "m1");
  eq([m1.title, m1.snippet, m1.folder_name, m1.pinned], ["買い物", "牛乳と卵", "メモ", false], "タイトル・スニペット・フォルダ名");
  eq((await callTool(plusToken, "toolbox_memo_list", { folder: "work" })).payload.total, 1, "folder で絞る");
  eq((await callTool(plusToken, "toolbox_memo_list", { query: "牛乳" })).payload.total, 1, "query は text の部分一致");
  eq((await callTool(plusToken, "toolbox_memo_list", { query: "SECRET" })).payload.total, 0, "ロック済みは query でも出ない");
  eq((await callTool(plusToken, "toolbox_memo_list", { limit: 1, offset: 1 })).payload.items[0].id, "m4", "offset/limit");

  const get1 = await callTool(plusToken, "toolbox_memo_get", { id: "m1" });
  eq([get1.isError, get1.payload.memo.text, get1.payload.memo.html], [false, "買い物\n牛乳と卵", "<div>買い物</div><div>牛乳と卵</div>"], "memo_get 本文");
  eq((await callTool(plusToken, "toolbox_memo_get", { id: "m2" })).payload.error, "locked", "ロック済みは locked");
  eq((await callTool(plusToken, "toolbox_memo_get", { id: "m3" })).payload.error, "not_found", "ゴミ箱は not_found");
  eq((await callTool(plusToken, "toolbox_memo_get", { id: "nope" })).payload.error, "not_found", "不明は not_found");

  const added = await callTool(plusToken, "toolbox_memo_add", { title: "買い物リスト", body: "りんご\n<script>alert(1)</script>", folder: "work", pinned: true });
  eq(added.isError, false, "memo_add ok");
  ok(added.payload.memo.id && added.payload.memo.folder === "work" && added.payload.memo.pinned === true, "追加したメモ");
  ok(added.payload.memo.text === "買い物リスト\nりんご\n<script>alert(1)</script>", "タイトルを先頭行に足す", added.payload.memo.text);
  ok(added.payload.memo.html.includes("&lt;script&gt;") && !added.payload.memo.html.includes("<script>") && !added.payload.memo.html.includes("<img"), "HTML はエスケープして段落化（img なし）", added.payload.memo.html);
  const added2 = await callTool(plusToken, "toolbox_memo_add", { body: "1行目\n\n3行目" });
  eq(added2.payload.memo.folder, "notes", "folder 省略時は notes");
  ok(added2.payload.memo.html.includes("<div><br></div>"), "空行は <div><br></div>", added2.payload.memo.html);
  eq((await callTool(plusToken, "toolbox_memo_add", { body: "x", folder: "nope" })).payload.error, "invalid_folder", "無いフォルダは invalid_folder");
  eq((await callTool(plusToken, "toolbox_memo_add", { body: "" })).payload.error, "invalid_arguments", "空の本文は invalid_arguments");
  const snap = await readSnap(UID, "memo");
  eq(snap.f.lock, { salt: "s", iv: "i", check: "c" }, "memo の lock はそのまま");
  eq(snap.l.notes.find((n) => n.id === "m2").enc, { iv: "abc", ct: "def" }, "ロック済みメモは書き換わらない");
  console.log("ok 6b. Toolbox Memo（一覧・取得・追加・ロック済み非露出）");
}

// ---- Countdown ----
{
  await seedSnap(UID, "countdown", COUNTDOWN_SNAP);
  const jstToday = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const todayNum = Math.floor(Date.parse(jstToday + "T00:00:00Z") / 86400000);
  const list = await callTool(plusToken, "toolbox_countdown_list", {});
  eq(list.isError, false, "countdown_list ok");
  eq(list.payload.today, jstToday, "today は Asia/Tokyo");
  const c2 = list.payload.events.find((e) => e.id === "c2");
  const c3 = list.payload.events.find((e) => e.id === "c3");
  eq(c2.days_left, Math.floor(Date.parse("2020-01-01T00:00:00Z") / 86400000) - todayNum, "過去の日は負の days_left");
  eq(c3.days_left, Math.floor(Date.parse("2030-01-01T00:00:00Z") / 86400000) - todayNum, "未来の日");
  const c1 = list.payload.events.find((e) => e.id === "c1");
  ok(c1.days_left >= 0 && c1.days_left < 366, "毎年の予定は次の年回しで数える", c1);
  eq(list.payload.events.map((e) => e.id).slice(-1)[0], "c2", "過ぎた日は後ろ");
  eq((await callTool(plusToken, "toolbox_countdown_list", { include_past: false })).payload.events.map((e) => e.id).includes("c2"), false, "include_past:false で過去を除く");
  const add = await callTool(plusToken, "toolbox_countdown_add", { name: "テスト", date: "2020-05-05", emoji: "🎉", color: "#0891b2", yearly: false });
  eq(add.isError, false, "countdown_add ok");
  ok(add.payload.event.days_left < 0 && add.payload.event.emoji === "🎉" && add.payload.event.color === "#0891b2", "過去の日付でも登録できる");
  eq((await callTool(plusToken, "toolbox_countdown_add", { name: "x", date: "2027-13-01" })).payload.error, "invalid_arguments", "悪い日付");
  eq((await callTool(plusToken, "toolbox_countdown_add", { name: "x", date: "2027-01-01", color: "red" })).payload.error, "invalid_arguments", "悪い色");
  console.log("ok 6c. Toolbox Countdown（days_left・yearly・追加）");
}

// ---- Timetable（自分の時間割） ----
{
  await seedSnap(UID, "timetable", TIMETABLE_SNAP);
  const got = await callTool(plusToken, "toolbox_timetable_get", {});
  eq(got.isError, false, "timetable_get ok");
  eq([got.payload.name, got.payload.days, got.payload.periods], ["高1 時間割", 5, 6], "基本");
  eq(got.payload.cells["0-0"].subject, "英コミ", "セル");
  ok(!("notices" in got.payload), "notices は返さない（DESIGN の出力）");
  eq(got.payload.day_plan, undefined, "date なしでは day_plan なし");
  const mon = await callTool(plusToken, "toolbox_timetable_get", { date: "2026-01-05" });
  eq([mon.payload.day_plan.off, mon.payload.day_plan.special.name], [true, "文化祭"], "休みの特別日程");
  const tue = await callTool(plusToken, "toolbox_timetable_get", { date: "2026-01-06" });
  eq([tue.payload.day_plan.off, tue.payload.day_plan.slots.length], [false, 6], "ふつうの日（火曜は 6 限）");
  eq(tue.payload.day_plan.slots[0].cell, null, "火曜 1 時限は空");
  eq(tue.payload.day_plan.slots[0].s, "08:50", "時限の時刻");
  const sat = await callTool(plusToken, "toolbox_timetable_get", { date: "2026-01-10" });
  eq([sat.payload.day_plan.special.name, sat.payload.day_plan.slots.length, sat.payload.day_plan.slots[0].cell.subject], ["土曜授業", 1, "数学"], "特別な日程（custom）");
  const sun = await callTool(plusToken, "toolbox_timetable_get", { date: "2026-01-11" });
  eq(sun.payload.day_plan.no_school, true, "日曜は no_school");

  const set = await callTool(plusToken, "toolbox_timetable_set_cell", { day: 1, period: 1, subject: "数学", room: "202", teacher: "佐藤", note: "小テスト", color: "#ea580c" });
  eq(set.isError, false, "set_cell ok");
  eq(set.payload.cell.subject, "数学", "設定したセル");
  let snap = await readSnap(UID, "timetable");
  eq(snap.f.table.cells["1-1"].room, "202", "スナップショットに入る");
  eq(snap.f.table.notices.length, 1, "notices は触らない");
  eq(snap.f.table.share.tid, "tid-own", "share は触らない");
  eq(snap.f.table.special.length, 2, "special は触らない");
  ok(snap.f.table.updated > 111, "updated が新しくなる");

  const cleared = await callTool(plusToken, "toolbox_timetable_set_cell", { day: 1, period: 1, subject: "" });
  eq(cleared.payload.cell, null, "subject が空ならセル削除");
  snap = await readSnap(UID, "timetable");
  eq(snap.f.table.cells["1-1"], undefined, "セルが消える");
  eq((await callTool(plusToken, "toolbox_timetable_set_cell", { day: 5, period: 0, subject: "x" })).payload.error, "invalid_cell", "day が範囲外");
  eq((await callTool(plusToken, "toolbox_timetable_set_cell", { day: 0, period: 6, subject: "x" })).payload.error, "invalid_cell", "period が範囲外");
  console.log("ok 6d. Toolbox Timetable（取得・day_plan・セル設定・他は触らない）");
}

// ---- 鍵が作り直されたとき・toolbox 未接続 ----
{
  // keyId が変わった（toolbox_keys.id が別）→ toolbox_key_changed
  db.raw.prepare("UPDATE toolbox_keys SET id = 'ffffffffffffffff' WHERE uid = 'acct-plus'").run();
  const ch = await callTool(plusToken, "toolbox_todo_list", {});
  eq([ch.isError, ch.payload.error], [true, "toolbox_key_changed"], "鍵が作り直されたら toolbox_key_changed");
  db.raw.prepare("UPDATE toolbox_keys SET id = ? WHERE uid = 'acct-plus'").run(KEY_ID);
  // Toolbox 未接続（services.toolbox = null）だと書き込み不可
  db.raw.prepare("UPDATE accounts SET services_json = '{}' WHERE uid = 'acct-plus'").run();
  const w = await callTool(plusToken, "toolbox_todo_add", { text: "接続してない" });
  eq([w.isError, w.payload.error], [true, "toolbox_not_connected"], "Toolbox 未接続では書けない");
  db.raw.prepare("UPDATE accounts SET services_json = ? WHERE uid = 'acct-plus'").run(JSON.stringify({ toolbox: { connectedAt: now } }));
  eq((await callTool(plusToken, "toolbox_todo_list", {})).isError, false, "読むのは接続状態に関係なくできる");
  console.log("ok 6e. 鍵の作り直し・未接続の扱い");
}

// ---- too_large と WRITE_LIMIT・1 日の書き込み上限 ----
{
  const env = makeEnv(db);
  // 雑音でいっぱいにした todo のスナップショットを作る（hex の乱数は gzip で半分ほどにしか縮まない）
  const big = JSON.parse(JSON.stringify(TODO_SNAP));
  const pool = crypto.randomBytes(450000).toString("hex");
  const findFiller = async () => {
    let lo = 700000, hi = 900000, best = null;
    for (let i = 0; i < 18; i++) {
      const mid = Math.floor((lo + hi) / 2);
      const s = JSON.parse(JSON.stringify(TODO_SNAP));
      s.f.pad = pool.slice(0, mid);
      const box = await seal(dataKeyObj, UID, "todo", s);
      if (box.data.length > 400000 - 500) hi = mid - 1; else { best = mid; lo = mid + 1; }
    }
    return best;
  };
  const nFiller = await findFiller();
  big.f.pad = pool.slice(0, nFiller);
  const box = await seal(dataKeyObj, UID, "todo", big);
  ok(box.data.length <= 400000, "元の暗号文は上限以内", box.data.length);
  putDoc(UID, "todo", KEY_ID, box);
  const over = await callTool(plusToken, "toolbox_todo_add", { text: crypto.randomBytes(250).toString("hex"), notes: crypto.randomBytes(2000).toString("hex") });
  eq([over.isError, over.payload.error], [true, "too_large"], "上限を超える書き込みは too_large で書かない");
  const after = db.raw.prepare("SELECT iv FROM toolbox_docs WHERE uid = ? AND doc_id = 'todo'").get(UID);
  eq(Buffer.from(after.iv).equals(Buffer.from(box.iv)), true, "too_large のときは書き換えない");
  await seedSnap(UID, "todo", TODO_SNAP);

  // WRITE_LIMIT は 429（WRITE_LIMIT を拒否する env で）
  const envW = makeEnv(db);
  envW.WRITE_LIMIT.blocked = true;
  const lim = await rpc(envW, plusToken, "tools/call", { name: "toolbox_todo_add", arguments: { text: "x" } });
  eq([lim.status, lim.data.error.code, lim.res.headers.get("retry-after")], [429, -32004, "60"], "書き込みのレート制限は 429");
  eq((await rpc(envW, plusToken, "tools/call", { name: "toolbox_todo_list", arguments: {} })).status, 200, "読み取りは WRITE_LIMIT に関係しない");

  // 1 日の書き込み上限（監査ログの件数で数える）
  const ins = db.raw.prepare("INSERT INTO mcp_audit_logs (log_id, uid, token_id, tool, ok, error_code, duration_ms, created_at, expire_at) VALUES (?, ?, '', 'toolbox_todo_add', 1, '', 1, ?, ?)");
  const start = dayStartJst(Date.now());
  db.raw.exec("BEGIN");
  for (let i = 0; i < 300; i++) ins.run(crypto.randomUUID(), UID, start + 1000 + i, start + 1000 + i + 365 * 86400000);
  db.raw.exec("COMMIT");
  const quota = await callTool(plusToken, "toolbox_todo_add", { text: "上限のあと" });
  eq([quota.isError, quota.payload.error], [true, "write_quota_exceeded"], "1 日 300 回を超えると write_quota_exceeded");
  db.raw.prepare("DELETE FROM mcp_audit_logs WHERE uid = ? AND tool = 'toolbox_todo_add' AND NOT (error_code = 'write_quota_exceeded')").run(UID);
  console.log("ok 6f. too_large・WRITE_LIMIT・書き込み上限");
}

// ============================================================
// 7. 配信時間割ツール
// ============================================================
{
  const tt1 = { name: "1年 時間割", days: 5, periods: 6, times: [], cells: { "0-0": { subject: "英語", room: "1", teacher: "", note: "", color: "#2563eb" } }, special: [], updated: 10 };
  db.raw.prepare("INSERT INTO timetables (tid, title, json, owner_uid, updated_at) VALUES ('tt1', '1年', ?, 'teacher-x', 100)").run(JSON.stringify(tt1));
  db.raw.prepare("INSERT INTO timetables (tid, title, json, owner_uid, updated_at) VALUES ('tt2', '2年', ?, 'teacher-x', 200)").run(JSON.stringify({ name: "2年", days: 5, periods: 6, times: [], cells: {}, special: [], updated: 5 }));
  db.raw.prepare("INSERT INTO timetables (tid, title, json, owner_uid, updated_at) VALUES ('tt3', '他人の', '{}', 'teacher-x', 300)").run();
  db.raw.prepare("INSERT INTO timetable_joins (tid, uid, email, name, photo, color, code, joined_at) VALUES ('tt1', ?, '', 'SK', '', '', '', 1)").run(UID);
  // 確認済みメール宛の受け取り箱（token 行の email = acct-plus@example.com）
  db.raw.prepare("INSERT INTO timetable_inbox (email, tids_json, join_code, updated_at) VALUES ('acct-plus@example.com', '[\"tt2\"]', NULL, 1)").run();
  db.raw.prepare("INSERT INTO timetable_inbox (email, tids_json, join_code, updated_at) VALUES ('other@example.com', '[\"tt3\"]', NULL, 1)").run();

  const list = await callTool(plusToken, "timetable_received_list", {});
  eq(list.isError, false, "timetable_received_list ok");
  eq(list.payload.items.map((i) => i.tid).sort(), ["tt1", "tt2"], "joins と受け取り箱の両方（他人の箱は含まない）");
  eq(list.payload.items.find((i) => i.tid === "tt2").title, "2年", "title");
  const got = await callTool(plusToken, "timetable_received_get", { tid: "tt1" });
  eq([got.isError, got.payload.title, got.payload.table.name, got.payload.table.cells["0-0"].subject], [false, "1年", "1年 時間割", "英語"], "中身を取得");
  eq((await callTool(plusToken, "timetable_received_get", { tid: "tt2" })).isError, false, "メール宛の tid も読める");
  eq((await callTool(plusToken, "timetable_received_get", { tid: "tt3" })).payload.error, "not_found", "受け取っていない tid は not_found");
  eq((await callTool(plusToken, "timetable_received_get", { tid: "tt1; DROP" })).payload.error, "invalid_arguments", "tid の形を検証");
  // 鍵が無くても読める（acct-kr: 鍵なし・SK+・kr）
  const krTok = mkSeedTokenQuiet("acct-kr");
  eq((await callTool(krTok, "timetable_received_list", {})).isError, false, "鍵なしでも配信時間割は読める");
  console.log("ok 7. 配信時間割（receive 2 ツール・鍵不要・他人の tid は拒否）");
}
function mkSeedTokenQuiet(uid) {
  const t = "skm_" + crypto.randomBytes(32).toString("base64url");
  db.raw.prepare("INSERT INTO mcp_tokens (token_id, uid, name, prefix, token_hash, scopes, created_at) VALUES (?, ?, 'seed', 'abcdefgh', ?, 'read,write', ?)")
    .run(crypto.randomBytes(16).toString("hex"), uid, crypto.createHash("sha256").update(t).digest("hex"), Date.now());
  return t;
}

// ============================================================
// 8. SK Study ツール
// ============================================================
{
  // 検索（キャッシュ: 1 回目は 12 ファイル、2 回目は 0 fetch）
  fetchLog.length = 0;
  const s1 = await callTool(plusToken, "study_sets_search", { query: "動詞" });
  eq(s1.isError, false, "study_sets_search ok");
  ok(s1.payload.sets.some((s) => s.id === "en-verbs-1"), "query で SK 認定セットが見つかる");
  ok(s1.payload.sets.every((s) => !("words" in s) && typeof s.word_count === "number"), "単語本体は返さない（word_count だけ）");
  const firstFetches = fetchLog.filter((u) => u.startsWith("https://sk-hub.jp/study/")).length;
  eq(firstFetches, 12, "初回は sets.json・courses.json・講座 10 本を取る");
  fetchLog.length = 0;
  const s2 = await callTool(plusToken, "study_sets_search", { lang: "ko", limit: 3, offset: 0 });
  eq(fetchLog.filter((u) => u.startsWith("https://sk-hub.jp/study/")).length, 0, "2 回目はキャッシュから（fetch なし）");
  eq(s2.payload.sets.length, 3, "lang で絞る・limit 3");
  ok(s2.payload.sets.every((s) => s.lang === "ko"), "すべて ko");
  ok(s2.payload.total > 50, "講座の単語セットも入る（total）", s2.payload.total);
  const s3 = await callTool(plusToken, "study_sets_search", { query: "存在しないはずの語ZZZ" });
  eq(s3.payload.total, 0, "ヒットなし");

  // 取得（ページング）
  const g = await callTool(plusToken, "study_set_get", { id: "en-verbs-1", limit: 10 });
  eq(g.isError, false, "study_set_get ok");
  eq([g.payload.words.length, g.payload.offset, g.payload.next_offset], [10, 0, 10], "1 ページ目");
  eq(Object.keys(g.payload.set).some((k) => k === "word_count" || k === "title"), true, "set のメタ");
  const g2 = await callTool(plusToken, "study_set_get", { id: "en-verbs-1", offset: 10, limit: 200 });
  eq(g2.payload.next_offset, null, "最後まで取ったら next_offset は null");
  eq(g.payload.words[0].w, "go", "単語の形");
  eq((await callTool(plusToken, "study_set_get", { id: "nope-nope" })).payload.error, "not_found", "無い id は not_found");
  eq((await callTool(plusToken, "study_set_get", { id: "en-verbs-1", limit: 500 })).payload.error, "invalid_arguments", "limit の上限");

  // D1 の上書き・削除（study_sk_content）
  db.raw.prepare("INSERT INTO study_sk_content (doc_id, kind, ref, deleted, json, title, updated_at, updated_by) VALUES ('set__en-verbs-1', 'set', 'en-verbs-1', 0, ?, '上書き', ?, 'dev')")
    .run(JSON.stringify({ title: "上書きした動詞", lang: "en", description: "上書き", words: [{ w: "override", m: "上書き" }, { w: "two", m: "二" }] }), now);
  const ov = await callTool(plusToken, "study_set_get", { id: "en-verbs-1" });
  eq([ov.payload.set.title, ov.payload.set.word_count, ov.payload.words[0].w], ["上書きした動詞", 2, "override"], "D1 の上書きが反映される");
  db.raw.prepare("UPDATE study_sk_content SET deleted = 1, json = '' WHERE doc_id = 'set__en-verbs-1'").run();
  eq((await callTool(plusToken, "study_set_get", { id: "en-verbs-1" })).payload.error, "not_found", "deleted は消える");
  db.raw.prepare("DELETE FROM study_sk_content WHERE doc_id = 'set__en-verbs-1'").run();
  // 講座ごと削除（ko-1）
  db.raw.prepare("INSERT INTO study_sk_content (doc_id, kind, ref, deleted, json, title, updated_at, updated_by) VALUES ('course__ko-1', 'course', 'ko-1', 1, '', 'ko-1', ?, 'dev')").run(now);
  const ko = await callTool(plusToken, "study_sets_search", { query: "ハングル", limit: 50 });
  ok(!ko.payload.sets.some((s) => s.course === "ko-1"), "講座の削除でその単語セットも消える");
  db.raw.prepare("DELETE FROM study_sk_content WHERE doc_id = 'course__ko-1'").run();

  // ---- クラス配信単語帳 ----
  const setA = { title: "Unit 1", lang: "en", langName: "", speech: "", description: "説明", words: [{ w: "apple", m: "りんご", r: "アップル" }, { w: "dog", m: "犬", c: ["猫", "犬"], one: true }] };
  db.raw.prepare("INSERT INTO study_classes (class_id, owner_uid, name, teacher_name, school_id, school_name, org_model, join_code, open, created_at, updated_at) VALUES ('c1', 'teacher-x', '1年A組', '山田先生', NULL, NULL, NULL, NULL, 0, ?, ?)").run(now, now);
  db.raw.prepare("INSERT INTO study_class_members (class_id, uid, name, code, profile_id, joined_at) VALUES ('c1', ?, 'SK', 'ABC234', NULL, ?)").run(UID, now);
  db.raw.prepare("INSERT INTO study_assignments (class_id, aid, kind, title, due, published, results_open, no_copy, answer_key, set_json, created_at, updated_at) VALUES ('c1', 'a1', 'words', '配信1', 1893456000000, 1, 0, 0, 'KEY-SECRET', ?, ?, ?)").run(JSON.stringify(setA), now, now);
  db.raw.prepare("INSERT INTO study_assignments (class_id, aid, kind, title, due, published, results_open, no_copy, answer_key, set_json, created_at, updated_at) VALUES ('c1', 'a2', 'wordtest', '配信2(コピー禁止)', NULL, 1, 0, 1, NULL, ?, ?, ?)").run(JSON.stringify({ ...setA, title: "テスト" }), now, now);
  db.raw.prepare("INSERT INTO study_assignments (class_id, aid, kind, title, due, published, results_open, no_copy, answer_key, set_json, created_at, updated_at) VALUES ('c1', 'a3', 'words', '下書き', NULL, 0, 0, 0, NULL, ?, ?, ?)").run(JSON.stringify(setA), now, now);
  db.raw.prepare("INSERT INTO study_assignments (class_id, aid, kind, title, due, published, results_open, no_copy, answer_key, set_json, created_at, updated_at) VALUES ('c1', 'a4', 'print', 'プリント', NULL, 1, 0, 0, NULL, NULL, ?, ?)").run(now, now);
  // 参加していないクラス c2
  db.raw.prepare("INSERT INTO study_classes (class_id, owner_uid, name, teacher_name, school_id, created_at, updated_at) VALUES ('c2', 'teacher-y', '2年B組', '鈴木先生', NULL, ?, ?)").run(now, now);
  db.raw.prepare("INSERT INTO study_assignments (class_id, aid, kind, title, due, published, results_open, no_copy, answer_key, set_json, created_at, updated_at) VALUES ('c2', 'b1', 'words', '他人の配信', NULL, 1, 0, 0, NULL, ?, ?, ?)").run(JSON.stringify(setA), now, now);

  const list = await callTool(plusToken, "study_class_sets_list", {});
  eq(list.isError, false, "study_class_sets_list ok");
  eq(list.payload.classes.map((c) => c.class_id), ["c1"], "参加しているクラスだけ");
  eq(list.payload.assignments.map((a) => a.aid).sort(), ["a1", "a2"], "配信済みの words/wordtest だけ（下書き・print は出ない）");
  const a1 = list.payload.assignments.find((a) => a.aid === "a1");
  eq([a1.class_name, a1.title, a1.kind, a1.word_count, a1.no_copy], ["1年A組", "配信1", "words", 2, false], "一覧の項目");
  eq(list.payload.assignments.find((a) => a.aid === "a2").no_copy, true, "no_copy はそのまま返す");
  ok(!list.rpc.result.content[0].text.includes("KEY-SECRET") && !list.rpc.result.content[0].text.includes("apple"), "一覧に answerKey・単語の中身は出ない");

  const cg = await callTool(plusToken, "study_class_set_get", { class_id: "c1", aid: "a1" });
  eq(cg.isError, false, "study_class_set_get ok");
  eq([cg.payload.assignment.title, cg.payload.assignment.set.words.length, cg.payload.class.name], ["配信1", 2, "1年A組"]);
  eq(cg.payload.assignment.set.words[0], { w: "apple", m: "りんご", r: "アップル" }, "単語の形");
  ok(!cg.rpc.result.content[0].text.includes("KEY-SECRET"), "answerKey は返さない");
  eq((await callTool(plusToken, "study_class_set_get", { class_id: "c2", aid: "b1" })).payload.error, "not_found", "参加していないクラスは not_found");
  eq((await callTool(plusToken, "study_class_set_get", { class_id: "c1", aid: "a3" })).payload.error, "not_found", "下書き（published=0）は not_found");
  eq((await callTool(plusToken, "study_class_set_get", { class_id: "c1", aid: "a4" })).payload.error, "not_found", "print は not_found");

  // 組織モデル（学校の名簿）の生徒: acct-kr
  db.raw.prepare("INSERT INTO study_schools (school_id, owner_uid, name, created_at, updated_at) VALUES ('s1', 'owner', 'テスト校', ?, ?)").run(now, now);
  db.raw.prepare("INSERT INTO study_people (school_id, person_id, name, role, status, claimed_by, claimed_at, created_at, updated_at) VALUES ('s1', 'p1', '生徒KR', 'student', 'active', 'acct-kr', ?, ?, ?)").run(now, now, now);
  db.raw.prepare("INSERT INTO study_org_links (uid, school_id, person_id, role, student_pid, joined_at) VALUES ('acct-kr', 's1', 'p1', 'student', 'p1', ?)").run(now);
  db.raw.prepare("INSERT INTO study_classes (class_id, owner_uid, name, teacher_name, school_id, school_name, org_model, created_at, updated_at) VALUES ('c3', 'owner', '3年C組', '高橋先生', 's1', 'テスト校', 1, ?, ?)").run(now, now);
  db.raw.prepare("INSERT INTO study_class_enrollments (class_id, pid, person_id, name, slot_id, added_by, added_at) VALUES ('c3', 'p1', 'p1', '生徒KR', NULL, 'owner', ?)").run(now);
  db.raw.prepare("INSERT INTO study_assignments (class_id, aid, kind, title, due, published, results_open, no_copy, answer_key, set_json, created_at, updated_at) VALUES ('c3', 'c3a1', 'words', '組織配信', NULL, 1, 0, 0, NULL, ?, ?, ?)").run(JSON.stringify(setA), now, now);
  const krTok = mkSeedTokenQuiet("acct-nomcp"); // acct-nomcp（jp・SK+・鍵なし。どのクラスにも入っていない）
  eq((await callTool(krTok, "study_class_sets_list", {})).payload.classes.length, 0, "どのクラスにも入っていなければ空");
  // acct-kr は組織モデルのクラス c3 に在籍している
  const krTok2 = mkSeedTokenQuiet("acct-kr");
  const krList2 = await callTool(krTok2, "study_class_sets_list", {});
  eq(krList2.payload.classes.map((c) => c.class_id), ["c3"], "組織モデルの在籍クラスが見える");
  eq((await callTool(krTok2, "study_class_set_get", { class_id: "c3", aid: "c3a1" })).isError, false, "組織モデルの配信を読める");
  eq((await callTool(krTok2, "study_class_set_get", { class_id: "c1", aid: "a1" })).payload.error, "not_found", "参加していない c1 は読めない");

  // 担任・持ち主（従来）: acct-teacher
  db.raw.prepare("INSERT INTO study_teachers (uid, name, org, approved_at, approved_by) VALUES ('acct-teacher', '先生', '', ?, 'admin')").run(now);
  db.raw.prepare("INSERT INTO study_classes (class_id, owner_uid, name, teacher_name, school_id, created_at, updated_at) VALUES ('c4', 'acct-teacher', '4年D組', '先生', NULL, ?, ?)").run(now, now);
  db.raw.prepare("INSERT INTO study_assignments (class_id, aid, kind, title, due, published, results_open, no_copy, answer_key, set_json, created_at, updated_at) VALUES ('c4', 'd1', 'words', '担任の配信', NULL, 1, 0, 0, NULL, ?, ?, ?)").run(JSON.stringify(setA), now, now);
  const tTok = mkSeedTokenQuiet("acct-teacher");
  const tList = await callTool(tTok, "study_class_sets_list", {});
  eq(tList.payload.classes.map((c) => c.class_id), ["c4"], "持ち主のクラスが見える");
  eq((await callTool(tTok, "study_class_set_get", { class_id: "c4", aid: "d1" })).isError, false, "持ち主は配信を読める");
  console.log("ok 8. SK Study（検索・取得・キャッシュ・D1 上書き・クラス配信の認可）");
}

// ============================================================
// 9. 監査ログ（内容を残さない・期限切れの掃除）
// ============================================================
{
  const all = db.raw.prepare("SELECT * FROM mcp_audit_logs").all();
  ok(all.some((r) => r.tool === "toolbox_countdown_add" && r.ok === 1), "成功した書き込みが残る");
  ok(all.some((r) => r.tool === "toolbox_memo_get" && r.ok === 0 && r.error_code === "locked"), "失敗はエラー種別だけ残る");
  ok(all.some((r) => r.tool === "token.create"), "トークン発行も残る");
  ok(all.some((r) => r.tool === "toolbox_key.put"), "鍵あずけも残る");
  const dump = JSON.stringify(all);
  ok(!dump.includes("買い物リスト") && !dump.includes("数学の宿題") && !dump.includes("写経") && !dump.includes("acct-plus@example.com") && !dump.includes(plusToken) && !dump.includes(dataKeyB64), "監査ログに本文・単語・鍵・メール・トークンは残らない");
  const t = all.find((r) => r.tool === "toolbox_todo_list" && r.ok === 1);
  ok(t.duration_ms >= 0 && t.expire_at === t.created_at + 365 * 86400000, "expire_at は 365 日後");
  // 掃除
  const old = Date.now() - 500000; // 期限切れを作るため、直接 1 行入れる
  db.raw.prepare("INSERT INTO mcp_audit_logs (log_id, uid, token_id, tool, ok, error_code, duration_ms, created_at, expire_at) VALUES ('old-1', 'x', '', 't', 1, '', 0, ?, ?)").run(old, old);
  db.raw.prepare("INSERT INTO mcp_audit_logs (log_id, uid, token_id, tool, ok, error_code, duration_ms, created_at, expire_at) VALUES ('fresh-1', 'x', '', 't', 1, '', 0, ?, ?)").run(Date.now(), Date.now() + 100000);
  await worker.scheduled({}, makeEnv(db));
  eq(db.raw.prepare("SELECT COUNT(*) AS n FROM mcp_audit_logs WHERE log_id = 'old-1'").get().n, 0, "期限切れの監査ログは消える");
  eq(db.raw.prepare("SELECT COUNT(*) AS n FROM mcp_audit_logs WHERE log_id = 'fresh-1'").get().n, 1, "期限内は残る");
  console.log("ok 9. 監査ログ（内容なし・365 日・Cron の掃除）");
}

// ============================================================
// 10. hub-data の連携（アカウント削除・Toolbox wipe）
// ============================================================
{
  const hEnv = { DB: db, AUTH_ISSUER: "https://auth.sk-hub.jp", AUTH_AUDIENCE: "sk-hub", FIREBASE_PROJECT: "y-filter-systems", AUTH_JWKS_URL, RATE_LIMIT: makeLimiter() };
  // 削除するアカウント acct-del に mcp の行を用意
  db.raw.prepare("INSERT INTO mcp_tokens (token_id, uid, name, prefix, token_hash, scopes, created_at) VALUES ('del-token-id', 'acct-del', 't', 'abcdefgh', ?, 'read,write', ?)").run("d".repeat(64), now);
  db.raw.prepare("INSERT INTO mcp_toolbox_keys (uid, key_id, wrap_v, wrap_iv, key_wrap, created_at, updated_at) VALUES ('acct-del', 'k', 1, 'iv', 'wrap', ?, ?)").run(now, now);
  db.raw.prepare("INSERT INTO mcp_audit_logs (log_id, uid, token_id, tool, ok, error_code, duration_ms, created_at, expire_at) VALUES ('del-log', 'acct-del', '', 't', 1, '', 0, ?, ?)").run(now, now + 1);
  db.raw.prepare("INSERT INTO mcp_tokens (token_id, uid, name, prefix, token_hash, scopes, created_at) VALUES ('keep-token-id', 'acct-kr', 't', 'abcdefgh', ?, 'read,write', ?)").run("e".repeat(64), now);
  const del = await hubDataWorker.fetch(new Request("https://data.sk-hub.jp/me/account", { method: "DELETE", headers: { Authorization: "Bearer " + TOK.del } }), hEnv);
  eq(del.status, 200, "hub-data DELETE /me/account 200");
  eq(db.raw.prepare("SELECT COUNT(*) AS n FROM accounts WHERE uid = 'acct-del'").get().n, 0, "accounts は消える");
  eq(db.raw.prepare("SELECT COUNT(*) AS n FROM mcp_tokens WHERE uid = 'acct-del'").get().n, 0, "アカウント削除で mcp_tokens も消える");
  eq(db.raw.prepare("SELECT COUNT(*) AS n FROM mcp_toolbox_keys WHERE uid = 'acct-del'").get().n, 0, "アカウント削除で mcp_toolbox_keys も消える");
  eq(db.raw.prepare("SELECT COUNT(*) AS n FROM mcp_audit_logs WHERE uid = 'acct-del'").get().n, 0, "アカウント削除で mcp_audit_logs も消える");
  eq(db.raw.prepare("SELECT COUNT(*) AS n FROM mcp_tokens WHERE token_id = 'keep-token-id'").get().n, 1, "ほかの人の行は残る");

  // Toolbox wipe: acct-wipe の鍵と doc と預けた鍵を用意
  db.raw.prepare("INSERT INTO toolbox_keys (uid, v, id, salt, iter, iv, check_hash, created_at) VALUES ('acct-wipe', 1, 'wkey', ?, 310000, ?, ?, ?)").run(crypto.randomBytes(16), crypto.randomBytes(12), crypto.randomBytes(33), now);
  const wbox = await seal(dataKeyObj, "acct-wipe", "todo", { l: { lists: [], tasks: [] }, f: {} });
  putDoc("acct-wipe", "todo", "wkey", wbox);
  db.raw.prepare("INSERT INTO mcp_toolbox_keys (uid, key_id, wrap_v, wrap_iv, key_wrap, created_at, updated_at) VALUES ('acct-wipe', 'wkey', 1, 'iv', 'wrap', ?, ?)").run(now, now);
  const wipe = await hubDataWorker.fetch(new Request("https://data.sk-hub.jp/me/toolbox", { method: "DELETE", headers: { Authorization: "Bearer " + TOK.wipe } }), hEnv);
  eq(wipe.status, 200, "hub-data DELETE /me/toolbox 200");
  const wj = await wipe.json();
  ok(wj.ok === true && wj.key === true && wj.mcp_key === true, "wipe の応答（鍵・mcp の鍵も消えた）", wj);
  eq(db.raw.prepare("SELECT COUNT(*) AS n FROM mcp_toolbox_keys WHERE uid = 'acct-wipe'").get().n, 0, "wipe で mcp_toolbox_keys も消える");
  eq(db.raw.prepare("SELECT COUNT(*) AS n FROM toolbox_keys WHERE uid = 'acct-wipe'").get().n, 0, "toolbox_keys も消える");
  console.log("ok 10. hub-data 連携（アカウント削除・wipe で mcp_* の行も消える）");
}

// ============================================================
// 11. フロントエンドの配線（設定画面の中だけ・広報には出さない）
// ============================================================
{
  const read = (rel) => readFileSync(join(repo, rel), "utf8");
  const src = read("_build/pages/account.html");
  ok(src.includes('data-acct-section="mcp"') && src.includes('data-acct-nav="mcp"'), "アカウント画面（元）に AI 連携（MCP）の項目とセクション");
  ok(src.includes("data-acct-mcp-create") && src.includes("data-acct-mcp-copy") && src.includes("data-acct-mcp-issued"), "発行・コピーの UI");
  const pageJs = read("account/account-page.js");
  ok(pageJs.includes('const MCP_API = "https://mcp.sk-hub.jp"') && pageJs.includes('"/api/me/tokens"'), "account-page.js は mcp.sk-hub.jp の /api/me/tokens を呼ぶ");
  ok(pageJs.includes("renderMcp(user)") && pageJs.includes("renderMcpTokens()") && pageJs.includes("data-acct-mcp-revoke"), "一覧・失効の配線");
  ok(pageJs.includes(`if (name === "mcp" && $('[data-acct-nav="mcp"]').hidden) return "overview";`), "MCP の項目は SK+ のときだけ開ける");
  for (const rel of ["account/index.html", "login/index.html"]) {
    const html = read(rel);
    ok(/connect-src[^;]*https:\/\/mcp\.sk-hub\.jp/.test(html), `${rel} の CSP connect-src に mcp.sk-hub.jp`);
    ok(html.includes('data-acct-section="mcp"'), `${rel} に AI 連携（MCP）のセクション`);
  }
  const syncJs = read("toolbox/shared/sync.js");
  ok(syncJs.includes('"/api/me/toolbox-key"') && syncJs.includes("getAccessToken"), "sync.js は /api/me/toolbox-key を呼ぶ（dual verify のトークン）");
  ok(syncJs.includes("同期用のパスフレーズは送りません" ) && syncJs.includes("AI 連携用に鍵を預ける") && syncJs.includes("預け入れを解除"), "Toolbox 設定の鍵あずけ UI（パスフレーズを送らない旨・預け入れ・解除）");
  ok(syncJs.includes("body: { keyId: c2.keyId, key: c2.key }"), "預けるのは keyId とデータ鍵だけ");
  // 広報なし: 公開ページ・サポート・お知らせには載せない
  for (const rel of ["index.html", "products/index.html", "plus/index.html", "updates/index.html", "about/index.html", "toolbox/index.html"]) {
    const html = read(rel);
    ok(!html.includes("mcp.sk-hub.jp") && !html.includes("AI 連携（MCP）"), `${rel} には MCP を載せない`);
  }
  console.log("ok 11. フロントエンドの配線（設定画面の中だけ）");
}

console.log(`\nsk-hub-mcp tests: ALL PASSED (${passed} checks)`);
