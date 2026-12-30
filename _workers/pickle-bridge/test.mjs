// node _workers/pickle-bridge/test.mjs
//   ローカルの D1 シム（node:sqlite のインメモリ）とテスト用の使い捨て RSA 鍵だけで、Worker の振る舞いを確かめる。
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
  iss: "https://auth.sk-hub.jp", aud: "sk-hub", sub: "uid-sk-es256", iat: nowAuthSec, exp: nowAuthSec + 900, auth_time: nowAuthSec,
  token_use: "access", sid: "sid-1", email: "sakueinakai2023@gmail.com", email_verified: true, login_provider: "google",
  sso: true, google: true, ...over
});
const authTok = (over = {}) => signAuthJwt(authJwkEnv, authPayload(over));

const ALLOWED_A = "sakueinakai2023@gmail.com";
const ALLOWED_B = "b1230@js.kuas.ac.jp";
const AGENT_TOKEN = "test-only-agent-token-0123456789abcdef0123456789abcdef"; // ダミー（32 文字超）
const CUE_TOKEN = "test-only-cue-token-fedcba9876543210fedcba9876543210"; // ダミー（cue 専用）
const EXPECTED_AUD = "y-filter-systems";
const EXPECTED_ISS = "https://securetoken.google.com/y-filter-systems";
const ORIGIN_OK = "https://admin.sk-hub.jp";
const ORIGIN_OLD = "https://sk-hub.jp"; // 移動前のフロントの Origin（今は許可しない）
// cue Webhook のテスト用ダミー URL（実在の URL ではない。本物は Worker Secret で、このファイルには絶対に書かない）
const TEST_CUE_WEBHOOK_URL = "https://cue-webhook.test/api/webhook/test-trigger";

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
    aud: EXPECTED_AUD,
    sub: "uid-sk-1",
    user_id: "uid-sk-1",
    email,
    email_verified: true,
    iat: now - 10,
    exp: now + 3600,
    auth_time: now - 10,
    firebase: { sign_in_provider: "google.com", identities: { email: [String(email).toLowerCase()] } },
    ...over,
  };
}

// JWKS とテスト用の cue Webhook モックだけを差し替える（外部通信なし）
let webhookCalls = [];
let webhookHandler = async () => new Response("ok", { status: 200 });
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
  if (url === TEST_CUE_WEBHOOK_URL) {
    webhookCalls.push({ url, method: init.method || "GET", headers: { ...(init.headers || {}) }, body: init.body, signal: init.signal });
    return await webhookHandler(url, init);
  }
  throw new Error("unexpected fetch: " + url);
};

// ---------- 最小の D1 シム（_workers/artichoke-adapter/test.mjs と同じ方式） ----------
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
}

const schema = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
const db = new SqliteD1();
db.exec(schema);

function makeEnv(overrides = {}) {
  return {
    DB: db,
    FIREBASE_PROJECT: EXPECTED_AUD,
    ALLOWED_EMAILS: `${ALLOWED_A},${ALLOWED_B}`,
    ALLOWED_ORIGINS: ORIGIN_OK,
    AGENT_API_TOKEN: AGENT_TOKEN,
    CUE_API_TOKEN: CUE_TOKEN,
    JWKS_URL,
    ...overrides,
  };
}
const env = makeEnv();

async function call(method, path, { token, origin, body, extraHeaders } = {}) {
  const headers = { ...(extraHeaders || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (origin) headers.Origin = origin;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const req = new Request("https://pickle-bridge.sk-hub.jp" + path, {
    method,
    headers,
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

// ---------- ヘルス ----------
{
  const res = await call("GET", "/health");
  statusIs("GET /health 200", res, 200);
  ok("health body", res.data.ok === true && res.data.service === "pickle-bridge", res.data);
  statusIs("POST /health 405", await call("POST", "/health"), 405);
  statusIs("unknown path 404", await call("GET", "/api/nope"), 404);
  statusIs("GET /api/send 405", await call("GET", "/api/send"), 405);
  statusIs("POST /api/messages 405", await call("POST", "/api/messages"), 405);
}

// ---------- ユーザー向け API: 認証拒否 ----------
const goodA = signToken(payloadFor(ALLOWED_A));
{
  let res = await call("GET", "/api/messages");
  statusIs("no token → 401", res, 401);
  ok("no token error", res.data.error === "no-token", res.data);

  res = await call("GET", "/api/messages", { token: "not-a-jwt" });
  statusIs("garbage token → 401", res, 401);
  ok("garbage token error", res.data.error === "invalid-token", res.data);

  // alg: none
  {
    const h = b64url({ alg: "none", kid: "test-kid-1", typ: "JWT" });
    const p = b64url(payloadFor(ALLOWED_A));
    res = await call("GET", "/api/messages", { token: `${h}.${p}.` });
    statusIs("alg none → 401", res, 401);
  }
  // 知らない kid
  res = await call("GET", "/api/messages", { token: signToken(payloadFor(ALLOWED_A), { kid: "unknown-kid" }) });
  statusIs("unknown kid → 401", res, 401);
  // 別の鍵で署名（kid は同じ）
  res = await call("GET", "/api/messages", { token: signToken(payloadFor(ALLOWED_A), { key: otherPrivateKey }) });
  statusIs("wrong signature key → 401", res, 401);
  // 署名の改ざん
  {
    const t = goodA.split(".");
    const bad = `${t[0]}.${t[1]}.${t[2].slice(0, -2)}${t[2].endsWith("AA") ? "BB" : "AA"}`;
    res = await call("GET", "/api/messages", { token: bad });
    statusIs("tampered signature → 401", res, 401);
  }
  // payload の改ざん（別メールに差し替え）
  {
    const t = goodA.split(".");
    const forged = `${t[0]}.${b64url(payloadFor("attacker@example.com"))}.${t[2]}`;
    res = await call("GET", "/api/messages", { token: forged });
    statusIs("tampered payload → 401", res, 401);
  }
  const now = Math.floor(Date.now() / 1000);
  // 期限切れ
  res = await call("GET", "/api/messages", { token: signToken(payloadFor(ALLOWED_A, { iat: now - 7200, exp: now - 60 })) });
  statusIs("expired → 401", res, 401);
  // iat が未来すぎる
  res = await call("GET", "/api/messages", { token: signToken(payloadFor(ALLOWED_A, { iat: now + 3600, exp: now + 7200 })) });
  statusIs("future iat → 401", res, 401);
  // aud 違い
  res = await call("GET", "/api/messages", { token: signToken(payloadFor(ALLOWED_A, { aud: "other-project" })) });
  statusIs("wrong aud → 401", res, 401);
  // iss 違い
  res = await call("GET", "/api/messages", { token: signToken(payloadFor(ALLOWED_A, { iss: "https://securetoken.google.com/other-project" })) });
  statusIs("wrong iss → 401", res, 401);
  // sub 無し
  res = await call("GET", "/api/messages", { token: signToken(payloadFor(ALLOWED_A, { sub: "", user_id: "" })) });
  statusIs("missing sub → 401", res, 401);

  // 別 Google メール（検証済みでも許可外）
  res = await call("GET", "/api/messages", { token: signToken(payloadFor("someone@gmail.com")) });
  statusIs("other email → 403", res, 403);
  ok("other email error", res.data.error === "not-allowed", res.data);
  // 許可メールでも email_verified: false
  res = await call("GET", "/api/messages", { token: signToken(payloadFor(ALLOWED_A, { email_verified: false })) });
  statusIs("email_verified false → 403", res, 403);
  ok("unverified error", res.data.error === "email-not-verified", res.data);
  // 許可メールでも Google 以外のログイン（password）
  res = await call("GET", "/api/messages", { token: signToken(payloadFor(ALLOWED_A, { firebase: { sign_in_provider: "password" } })) });
  statusIs("non-google provider → 403", res, 403);
  ok("provider error", res.data.error === "google-only", res.data);
  // POST /api/send も同じく拒否
  statusIs("send no token → 401", await call("POST", "/api/send", { body: { text: "hi" } }), 401);
  statusIs("send other email → 403", await call("POST", "/api/send", { token: signToken(payloadFor("someone@gmail.com")), body: { text: "hi" } }), 403);
  statusIs("send unverified → 403", await call("POST", "/api/send", { token: signToken(payloadFor(ALLOWED_A, { email_verified: false })), body: { text: "hi" } }), 403);
}

// ---------- 許可メール（大文字小文字は正規化・b1230 も許可） ----------
{
  // 既定の許可リスト（ALLOWED_EMAILS 未設定）でも A が通る
  const envDefault = makeEnv();
  delete envDefault.ALLOWED_EMAILS;
  let req = new Request("https://pickle-bridge.sk-hub.jp/api/messages", { headers: { Authorization: `Bearer ${goodA}` } });
  let res = await worker.fetch(req, envDefault);
  ok("default allowlist allows A", res.status === 200, res.status);

  // 空文字を明示したら誰も許可しない（fail closed）
  const envNone = makeEnv({ ALLOWED_EMAILS: "" });
  req = new Request("https://pickle-bridge.sk-hub.jp/api/messages", { headers: { Authorization: `Bearer ${goodA}` } });
  res = await worker.fetch(req, envNone);
  ok("empty allowlist denies", res.status === 403, res.status);

  // 大文字混じりでも小文字に正規化して照合
  const upper = signToken(payloadFor("SakueiNakai2023@Gmail.com"));
  statusIs("uppercase email allowed", await call("GET", "/api/messages", { token: upper }), 200);
  // b1230 も許可
  const goodB = signToken(payloadFor(ALLOWED_B, { sub: "uid-sk-2", user_id: "uid-sk-2" }));
  statusIs("b1230 allowed", await call("GET", "/api/messages", { token: goodB }), 200);
}

// ---------- CORS ----------
{
  let res = await call("GET", "/api/messages", { token: goodA, origin: "https://evil.example" });
  statusIs("evil origin → 403", res, 403);
  ok("evil origin error", res.data.error === "origin", res.data);
  ok("evil origin has no ACAO", res.headers.get("access-control-allow-origin") === null, res.headers.get("access-control-allow-origin"));

  // 移動前のフロントの Origin（https://sk-hub.jp）はもう許可しない（最小権限）
  res = await call("GET", "/api/messages", { token: goodA, origin: ORIGIN_OLD });
  statusIs("old sk-hub.jp origin → 403", res, 403);
  ok("old origin error", res.data.error === "origin", res.data);
  ok("old origin has no ACAO", res.headers.get("access-control-allow-origin") === null, res.headers.get("access-control-allow-origin"));

  res = await call("GET", "/api/messages", { token: goodA, origin: ORIGIN_OK });
  statusIs("allowed origin 200", res, 200);
  ok("ACAO reflects allowed origin", res.headers.get("access-control-allow-origin") === ORIGIN_OK, res.headers.get("access-control-allow-origin"));
  ok("Vary Origin", (res.headers.get("vary") || "").includes("Origin"), res.headers.get("vary"));

  // 401 でも許可 Origin には CORS ヘッダーを付ける（ブラウザが状態コードを読めるように）
  res = await call("GET", "/api/messages", { origin: ORIGIN_OK });
  statusIs("allowed origin 401", res, 401);
  ok("401 has ACAO", res.headers.get("access-control-allow-origin") === ORIGIN_OK, res.headers.get("access-control-allow-origin"));

  // ALLOWED_ORIGINS 未設定の既定も https://admin.sk-hub.jp だけ（https://sk-hub.jp は拒否）
  {
    const envDefaultOrigin = makeEnv();
    delete envDefaultOrigin.ALLOWED_ORIGINS;
    const reqOk = new Request("https://pickle-bridge.sk-hub.jp/api/messages", { headers: { Authorization: `Bearer ${goodA}`, Origin: ORIGIN_OK } });
    const resOk = await worker.fetch(reqOk, envDefaultOrigin);
    ok("default origin allows admin.sk-hub.jp", resOk.status === 200 && resOk.headers.get("access-control-allow-origin") === ORIGIN_OK, resOk.status);
    const reqOld = new Request("https://pickle-bridge.sk-hub.jp/api/messages", { headers: { Authorization: `Bearer ${goodA}`, Origin: ORIGIN_OLD } });
    const resOld = await worker.fetch(reqOld, envDefaultOrigin);
    ok("default origin rejects sk-hub.jp", resOld.status === 403, resOld.status);
  }

  // プリフライト
  res = await call("OPTIONS", "/api/send", { origin: ORIGIN_OK, extraHeaders: { "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type" } });
  statusIs("OPTIONS 204", res, 204);
  ok("OPTIONS ACAO", res.headers.get("access-control-allow-origin") === ORIGIN_OK, res.headers.get("access-control-allow-origin"));
  ok("OPTIONS methods", (res.headers.get("access-control-allow-methods") || "").includes("POST"), res.headers.get("access-control-allow-methods"));
  ok("OPTIONS headers", (res.headers.get("access-control-allow-headers") || "").toLowerCase().includes("authorization"), res.headers.get("access-control-allow-headers"));

  // エージェント API には CORS ヘッダーを付けない（ブラウザからは使わせない）
  res = await call("GET", "/api/agent/pending", { token: AGENT_TOKEN, origin: ORIGIN_OK });
  statusIs("agent pending 200 with Origin", res, 200);
  ok("agent API has no ACAO", res.headers.get("access-control-allow-origin") === null, res.headers.get("access-control-allow-origin"));
}

// ---------- 送信 → 一覧 ----------
let firstId = "";
let secondId = "";
let agentReplyId = "";
{
  let res = await call("POST", "/api/send", { token: goodA, body: {} });
  statusIs("send empty body → 400", res, 400);
  ok("text-required", res.data.error === "text-required", res.data);
  statusIs("send whitespace → 400", await call("POST", "/api/send", { token: goodA, body: { text: "   \n\t " } }), 400);
  statusIs("send non-string → 400", await call("POST", "/api/send", { token: goodA, body: { text: 123 } }), 400);
  statusIs("send 4001 chars → 400", await call("POST", "/api/send", { token: goodA, body: { text: "あ".repeat(4001) } }), 400);
  statusIs("send invalid json → 400", await call("POST", "/api/send", { token: goodA, body: "{" }), 400);
  // 画像添付で /api/send の本文上限を 2.8M 文字に上げたので、21,000 文字は text-too-long（400）、2.8M 超が 413
  statusIs("send 21000 chars → 400 (text-too-long)", await call("POST", "/api/send", { token: goodA, body: { text: "x".repeat(21000) } }), 400);
  statusIs("send oversized body → 413", await call("POST", "/api/send", { token: goodA, body: { text: "x".repeat(2800001) } }), 413);

  res = await call("POST", "/api/send", { token: goodA, origin: ORIGIN_OK, body: { text: "  こんにちは、Web チャットのテストです。  " } });
  statusIs("send valid → 201", res, 201);
  ok("sent message trim + pending", res.data.message.text === "こんにちは、Web チャットのテストです。" && res.data.message.status === "pending" && res.data.message.role === "user", res.data);
  ok("createdAt is number", typeof res.data.message.createdAt === "number" && res.data.message.createdAt > 0);
  firstId = res.data.message.id;
  ok("first id is uuid-ish", typeof firstId === "string" && firstId.length >= 16, firstId);

  await new Promise((r) => setTimeout(r, 3));
  res = await call("POST", "/api/send", { token: goodA, body: { text: "2 通目のメッセージ" } });
  statusIs("send 2nd → 201", res, 201);
  secondId = res.data.message.id;

  res = await call("GET", "/api/messages", { token: goodA });
  statusIs("GET messages 200", res, 200);
  ok("2 messages oldest first", res.data.messages.length === 2 && res.data.messages[0].id === firstId && res.data.messages[1].id === secondId, res.data);
  ok("messages pending", res.data.messages.every((m) => m.status === "pending" && m.role === "user" && m.repliedAt === null), res.data.messages);
  ok("messages hide email", !("email" in res.data.messages[0]) && !("sender_email" in res.data.messages[0]), Object.keys(res.data.messages[0]));
}

// ---------- エージェント API ----------
{
  let res = await call("GET", "/api/agent/pending");
  statusIs("pending no token → 401", res, 401);
  res = await call("GET", "/api/agent/pending", { token: "wrong-token" });
  statusIs("pending wrong token → 401", res, 401);
  ok("pending wrong token error", res.data.error === "unauthorized", res.data);
  // 少しでも違うトークン（接頭辞）
  res = await call("GET", "/api/agent/pending", { token: AGENT_TOKEN.slice(0, -1) });
  statusIs("pending prefix token → 401", res, 401);
  res = await call("GET", "/api/agent/pending", { token: AGENT_TOKEN + "x" });
  statusIs("pending extended token → 401", res, 401);

  // AGENT_API_TOKEN 未設定なら、何を送っても 401
  {
    const envNoAgent = makeEnv();
    delete envNoAgent.AGENT_API_TOKEN;
    const req = new Request("https://pickle-bridge.sk-hub.jp/api/agent/pending", { headers: { Authorization: `Bearer ${AGENT_TOKEN}` } });
    const r = await worker.fetch(req, envNoAgent);
    ok("unset AGENT_API_TOKEN → 401", r.status === 401, r.status);
    const envEmpty = makeEnv({ AGENT_API_TOKEN: "" });
    const req2 = new Request("https://pickle-bridge.sk-hub.jp/api/agent/pending", { headers: { Authorization: "Bearer " } });
    const r2 = await worker.fetch(req2, envEmpty);
    ok("empty AGENT_API_TOKEN → 401", r2.status === 401, r2.status);
  }

  res = await call("GET", "/api/agent/pending", { token: AGENT_TOKEN });
  statusIs("pending valid → 200", res, 200);
  ok("pending returns 2", res.data.messages.length === 2, res.data);
  ok("pending shape", res.data.messages[0].id === firstId && res.data.messages[0].text === "こんにちは、Web チャットのテストです。"
    && res.data.messages[0].email === ALLOWED_A && typeof res.data.messages[0].createdAt === "number" && res.data.messages[0].deliveredAt === null, res.data.messages[0]);
  ok("pending oldest first", res.data.messages[0].id === firstId && res.data.messages[1].id === secondId);

  // ack
  statusIs("ack wrong token → 401", await call("POST", "/api/agent/ack", { token: "nope", body: { ids: [firstId] } }), 401);
  statusIs("ack no ids → 400", await call("POST", "/api/agent/ack", { token: AGENT_TOKEN, body: {} }), 400);
  statusIs("ack too many ids → 400", await call("POST", "/api/agent/ack", { token: AGENT_TOKEN, body: { ids: Array.from({ length: 101 }, (_, i) => `id-${i}`) } }), 400);
  res = await call("POST", "/api/agent/ack", { token: AGENT_TOKEN, body: { ids: [firstId, secondId, "unknown-id"] } });
  statusIs("ack valid → 200", res, 200);
  ok("ack count 2", res.data.ok === true && res.data.acked === 2, res.data);
  res = await call("GET", "/api/agent/pending", { token: AGENT_TOKEN });
  ok("acked keeps pending + deliveredAt set", res.data.messages.length === 2 && typeof res.data.messages[0].deliveredAt === "number" && typeof res.data.messages[1].deliveredAt === "number", res.data.messages);
  res = await call("POST", "/api/agent/ack", { token: AGENT_TOKEN, body: { ids: [firstId] } });
  ok("ack is idempotent (0 new)", res.data.acked === 0, res.data);

  // reply（1 件指定）
  statusIs("reply wrong token → 401", await call("POST", "/api/agent/reply", { token: "nope", body: { messageId: firstId, text: "はい" } }), 401);
  statusIs("reply no text → 400", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { messageId: firstId } }), 400);
  statusIs("reply too long → 400", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { messageId: firstId, text: "あ".repeat(4001) } }), 400);
  statusIs("reply unknown messageId → 404", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { messageId: "nope", text: "はい" } }), 404);

  res = await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { messageId: firstId, text: "こんにちは！Web チャット、ちゃんと届いたよ。" } });
  statusIs("reply valid → 201", res, 201);
  ok("reply result", res.data.ok === true && Array.isArray(res.data.repliedIds) && res.data.repliedIds.length === 1 && res.data.repliedIds[0] === firstId, res.data);
  ok("reply message shape", res.data.message.role === "agent" && res.data.message.replyTo === firstId && res.data.message.status === "sent" && res.data.message.text === "こんにちは！Web チャット、ちゃんと届いたよ。", res.data.message);
  agentReplyId = res.data.message.id;

  // agent メッセージには返信できない
  statusIs("cannot reply to agent message → 404", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { messageId: agentReplyId, text: "x" } }), 404);

  res = await call("GET", "/api/messages", { token: goodA });
  statusIs("messages after 1 reply 200", res, 200);
  ok("3 messages: user, user, agent (oldest first)", res.data.messages.length === 3 && res.data.messages[0].id === firstId && res.data.messages[1].id === secondId && res.data.messages[2].id === agentReplyId && res.data.messages[2].role === "agent", res.data.messages);
  ok("first now replied", res.data.messages[0].status === "replied" && typeof res.data.messages[0].repliedAt === "number", res.data.messages[0]);
  ok("second still pending", res.data.messages[1].status === "pending", res.data.messages[1]);
  ok("agent message replyTo first", res.data.messages[2].replyTo === firstId, res.data.messages[2]);

  res = await call("GET", "/api/agent/pending", { token: AGENT_TOKEN });
  ok("pending now only second", res.data.messages.length === 1 && res.data.messages[0].id === secondId, res.data);

  // reply（messageId 無し = 未返信すべてにまとめて返信）
  res = await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { text: "まとめて返信するね。" } });
  statusIs("reply without messageId → 201", res, 201);
  ok("reply all repliedIds", Array.isArray(res.data.repliedIds) && res.data.repliedIds.length === 1 && res.data.repliedIds[0] === secondId, res.data);
  ok("reply all replyTo", res.data.message.replyTo === secondId, res.data.message);

  res = await call("GET", "/api/agent/pending", { token: AGENT_TOKEN });
  ok("pending now empty", res.data.messages.length === 0, res.data);

  res = await call("GET", "/api/messages", { token: goodA });
  ok("4 messages in order", res.data.messages.length === 4 && res.data.messages[0].status === "replied" && res.data.messages[1].status === "replied" && res.data.messages[2].role === "agent" && res.data.messages[2].replyTo === firstId && res.data.messages[3].role === "agent" && res.data.messages[3].replyTo === secondId, res.data.messages);

  // 返信する pending が 0 件でも、messageId 無しの reply は agent メッセージだけ追加する（replyTo null）
  res = await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { text: "追加の連絡だよ" } });
  statusIs("reply with no pending → 201", res, 201);
  ok("reply no pending has empty repliedIds", res.data.repliedIds.length === 0 && res.data.message.replyTo === null, res.data);
}

// ---------- レート制限（バインディングがあれば 429） ----------
{
  const envRate = makeEnv({ RATE_LIMIT: { limit: async () => ({ success: false }) } });
  const req = new Request("https://pickle-bridge.sk-hub.jp/api/messages", { headers: { Authorization: `Bearer ${goodA}` } });
  const res = await worker.fetch(req, envRate);
  ok("rate limited → 429", res.status === 429, res.status);
  const envRateOk = makeEnv({ RATE_LIMIT: { limit: async () => ({ success: true }) } });
  const res2 = await worker.fetch(new Request("https://pickle-bridge.sk-hub.jp/api/messages", { headers: { Authorization: `Bearer ${goodA}` } }), envRateOk);
  ok("rate limit ok → 200", res2.status === 200, res2.status);
}

// ---------- 既読（3 段階ステータス）: deliveredAt / repliedAt から 送信済み → 既読 → 返信済み ----------
let id3 = "";
{
  let res = await call("GET", "/api/messages", { token: goodA });
  const replied = res.data.messages.find((m) => m.id === firstId);
  ok("3-stage: replied message has deliveredAt and repliedAt numbers", typeof replied.deliveredAt === "number" && typeof replied.repliedAt === "number", replied);
  ok("3-stage: replied message status is replied", replied.status === "replied", replied.status);

  // 新規: 送信直後は deliveredAt null（送信済み）→ ack で deliveredAt（既読）→ reply で repliedAt（返信済み）
  res = await call("POST", "/api/send", { token: goodA, body: { text: "3段階ステータスの確認用メッセージ" } });
  statusIs("3-stage send → 201", res, 201);
  id3 = res.data.message.id;
  ok("3-stage: new message deliveredAt null / repliedAt null", res.data.message.deliveredAt === null && res.data.message.repliedAt === null && res.data.message.status === "pending", res.data.message);
  ok("3-stage: new message has quote null + empty attachments/reactions", res.data.message.quote === null && Array.isArray(res.data.message.attachments) && res.data.message.attachments.length === 0 && Array.isArray(res.data.message.reactions) && res.data.message.reactions.length === 0, res.data.message);

  res = await call("GET", "/api/messages", { token: goodA });
  let m = res.data.messages.find((x) => x.id === id3);
  ok("3-stage: after send deliveredAt null (送信済み)", m.status === "pending" && m.deliveredAt === null && m.repliedAt === null, m);

  res = await call("POST", "/api/agent/ack", { token: AGENT_TOKEN, body: { ids: [id3] } });
  ok("3-stage ack → 1", res.data.acked === 1, res.data);
  res = await call("GET", "/api/messages", { token: goodA });
  m = res.data.messages.find((x) => x.id === id3);
  ok("3-stage: after ack deliveredAt set, repliedAt null, still pending (既読)", typeof m.deliveredAt === "number" && m.repliedAt === null && m.status === "pending", m);

  res = await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { messageId: id3, text: "確認したよ。" } });
  statusIs("3-stage reply → 201", res, 201);
  res = await call("GET", "/api/messages", { token: goodA });
  m = res.data.messages.find((x) => x.id === id3);
  ok("3-stage: after reply repliedAt set + status replied (返信済み)", typeof m.repliedAt === "number" && m.status === "replied" && typeof m.deliveredAt === "number", m);

  // 3 段階が同じ一覧に共存する（既読のままの 1 件 + 送信済みの 1 件 + 返信済み）
  res = await call("POST", "/api/send", { token: goodA, body: { text: "既読のままのメッセージ" } });
  const id5 = res.data.message.id;
  await call("POST", "/api/agent/ack", { token: AGENT_TOKEN, body: { ids: [id5] } });
  res = await call("POST", "/api/send", { token: goodA, body: { text: "未読のままのメッセージ" } });
  const id4 = res.data.message.id;
  res = await call("GET", "/api/messages", { token: goodA });
  const states = res.data.messages.map((x) => (x.role === "user" ? (x.repliedAt ? "replied" : x.deliveredAt ? "read" : "sent") : "agent"));
  ok("3-stage: sent / read / replied all present in one list", states.includes("sent") && states.includes("read") && states.includes("replied"), states);
  const sentMsg = res.data.messages[res.data.messages.length - 1];
  ok("3-stage: newest message is sent (no deliveredAt)", sentMsg.id === id4 && sentMsg.deliveredAt === null && sentMsg.repliedAt === null, sentMsg);
  const readMsg = res.data.messages.find((x) => x.id === id5);
  ok("3-stage: acked-only message is read (deliveredAt set, repliedAt null)", readMsg.deliveredAt !== null && readMsg.repliedAt === null && readMsg.status === "pending", readMsg);
}

// ---------- リアクション（双方向・トグル） ----------
{
  let res = await call("GET", "/api/messages", { token: goodA });
  const targetUser = res.data.messages.find((x) => x.id === id3);
  ok("reactions: messages include reactions array", Array.isArray(targetUser.reactions) && targetUser.reactions.length === 0, targetUser.reactions);

  statusIs("react no token → 401", await call("POST", "/api/react", { body: { messageId: id3, emoji: "👍" } }), 401);
  statusIs("react other email → 403", await call("POST", "/api/react", { token: signToken(payloadFor("someone@gmail.com")), body: { messageId: id3, emoji: "👍" } }), 403);
  statusIs("react unverified → 403", await call("POST", "/api/react", { token: signToken(payloadFor(ALLOWED_A, { email_verified: false })), body: { messageId: id3, emoji: "👍" } }), 403);
  statusIs("react non-google provider → 403", await call("POST", "/api/react", { token: signToken(payloadFor(ALLOWED_A, { firebase: { sign_in_provider: "password" } })), body: { messageId: id3, emoji: "👍" } }), 403);
  statusIs("react evil origin → 403", await call("POST", "/api/react", { token: goodA, origin: "https://evil.example", body: { messageId: id3, emoji: "👍" } }), 403);
  statusIs("react invalid emoji → 400", await call("POST", "/api/react", { token: goodA, body: { messageId: id3, emoji: "😀" } }), 400);
  ok("react invalid emoji error", (await call("POST", "/api/react", { token: goodA, body: { messageId: id3, emoji: "😀" } })).data.error === "emoji-not-allowed");
  statusIs("react unknown message → 404", await call("POST", "/api/react", { token: goodA, body: { messageId: "nope", emoji: "👍" } }), 404);
  statusIs("react missing messageId → 400", await call("POST", "/api/react", { token: goodA, body: { emoji: "👍" } }), 400);
  statusIs("react invalid json → 400", await call("POST", "/api/react", { token: goodA, body: "{" }), 400);
  statusIs("GET /api/react → 405", await call("GET", "/api/react", { token: goodA }), 405);

  res = await call("POST", "/api/react", { token: goodA, origin: ORIGIN_OK, body: { messageId: agentReplyId, emoji: "👍" } });
  statusIs("react user add → 200", res, 200);
  ok("react user add: added true + ACAO reflects allowed origin", res.data.added === true && res.headers.get("access-control-allow-origin") === ORIGIN_OK, res.data);
  ok("react user add: actor user + reactions has user 👍", res.data.actor === "user" && res.data.reactions.some((r) => r.actor === "user" && r.emoji === "👍"), res.data);

  // 同じ actor が同じ絵文字を再度 → トグルオフ（重複は残らない）
  res = await call("POST", "/api/react", { token: goodA, body: { messageId: agentReplyId, emoji: "👍" } });
  ok("react user toggle off: added false, reactions empty", res.data.added === false && res.data.reactions.length === 0, res.data);
  res = await call("POST", "/api/react", { token: goodA, body: { messageId: agentReplyId, emoji: "👍" } });
  ok("react user add again: exactly 1 reaction (no duplicates)", res.data.added === true && res.data.reactions.length === 1, res.data);

  // 4 種すべて付けられる（複数同時）
  await call("POST", "/api/react", { token: goodA, body: { messageId: agentReplyId, emoji: "✅" } });
  await call("POST", "/api/react", { token: goodA, body: { messageId: agentReplyId, emoji: "👀" } });
  res = await call("POST", "/api/react", { token: goodA, body: { messageId: agentReplyId, emoji: "🙏" } });
  ok("react user: all 4 emojis allowed on one message", res.data.reactions.filter((r) => r.actor === "user").length === 4, res.data.reactions);

  // エージェント側のリアクション（AGENT_API_TOKEN 必須）
  statusIs("agent react no token → 401", await call("POST", "/api/agent/react", { body: { messageId: id3, emoji: "👀" } }), 401);
  statusIs("agent react wrong token → 401", await call("POST", "/api/agent/react", { token: "nope", body: { messageId: id3, emoji: "👀" } }), 401);
  statusIs("agent react invalid emoji → 400", await call("POST", "/api/agent/react", { token: AGENT_TOKEN, body: { messageId: id3, emoji: "🔥" } }), 400);
  statusIs("agent react unknown message → 404", await call("POST", "/api/agent/react", { token: AGENT_TOKEN, body: { messageId: "nope", emoji: "👍" } }), 404);
  res = await call("POST", "/api/agent/react", { token: AGENT_TOKEN, body: { messageId: id3, emoji: "👀" } });
  statusIs("agent react valid → 200", res, 200);
  ok("agent react: actor agent + added", res.data.actor === "agent" && res.data.added === true && res.data.reactions.some((r) => r.actor === "agent" && r.emoji === "👀"), res.data);
  ok("agent react: no ACAO header", res.headers.get("access-control-allow-origin") === null);

  // ユーザーとエージェントが同じメッセージ・同じ絵文字にも付けられる（双方向）
  res = await call("POST", "/api/agent/react", { token: AGENT_TOKEN, body: { messageId: agentReplyId, emoji: "👍" } });
  ok("agent react: can add same emoji as user", res.data.added === true && res.data.reactions.filter((r) => r.emoji === "👍").length === 2, res.data.reactions);

  res = await call("GET", "/api/messages", { token: goodA });
  let m = res.data.messages.find((x) => x.id === agentReplyId);
  ok("GET messages includes both actors' reactions", m.reactions.some((r) => r.actor === "user" && r.emoji === "👍") && m.reactions.some((r) => r.actor === "agent" && r.emoji === "👍"), m.reactions);
  m = res.data.messages.find((x) => x.id === id3);
  ok("GET messages includes agent reaction on user message", m.reactions.some((r) => r.actor === "agent" && r.emoji === "👀"), m.reactions);

  // トグルオフで消える
  res = await call("POST", "/api/agent/react", { token: AGENT_TOKEN, body: { messageId: id3, emoji: "👀" } });
  ok("agent react toggle off", res.data.added === false && res.data.reactions.length === 0, res.data);
  res = await call("POST", "/api/react", { token: goodA, body: { messageId: agentReplyId, emoji: "✅" } });
  ok("user react toggle off leaves the other emojis", res.data.added === false && res.data.reactions.filter((r) => r.actor === "user").length === 3, res.data.reactions);
}

// ---------- リプライ引用（reply_to / replyTo） ----------
{
  statusIs("send invalid reply_to → 400", await call("POST", "/api/send", { token: goodA, body: { text: "引用のテスト", reply_to: "no-such-id" } }), 400);
  ok("send invalid reply_to error", (await call("POST", "/api/send", { token: goodA, body: { text: "引用のテスト", reply_to: "no-such-id" } })).data.error === "reply-to-not-found");

  let res = await call("POST", "/api/send", { token: goodA, body: { text: "引用つきの返信です", reply_to: agentReplyId } });
  statusIs("send with reply_to → 201", res, 201);
  ok("send with reply_to: replyTo + quote returned", res.data.message.replyTo === agentReplyId && res.data.message.quote && res.data.message.quote.id === agentReplyId && res.data.message.quote.role === "agent" && typeof res.data.message.quote.text === "string" && res.data.message.quote.text.length > 0, res.data.message);
  const quotedId = res.data.message.id;

  // replyTo（camelCase）でも受け取る
  res = await call("POST", "/api/send", { token: goodA, body: { text: "camelCase の引用", replyTo: id3 } });
  ok("send with replyTo (camelCase) accepted", res.status === 201 && res.data.message.replyTo === id3 && res.data.message.quote && res.data.message.quote.id === id3, res.data.message);

  res = await call("GET", "/api/messages", { token: goodA });
  let qm = res.data.messages.find((x) => x.id === quotedId);
  ok("GET messages: user message carries quote preview", qm && qm.replyTo === agentReplyId && qm.quote && qm.quote.id === agentReplyId, qm);

  // 1 行トリミング（改行は空白に・長すぎる本文は … で切る）
  const longText = "一行目\n二行目 " + "あ".repeat(300);
  res = await call("POST", "/api/send", { token: goodA, body: { text: longText } });
  const longId = res.data.message.id;
  await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { messageId: longId, text: "長い本文への返信" } });
  res = await call("GET", "/api/messages", { token: goodA });
  let agentMsg = res.data.messages.find((x) => x.role === "agent" && x.replyTo === longId);
  ok("quote preview is one line and trimmed with …", agentMsg && agentMsg.quote && !agentMsg.quote.text.includes("\n") && agentMsg.quote.text.startsWith("一行目 二行目") && agentMsg.quote.text.endsWith("…") && agentMsg.quote.text.length <= 120, agentMsg && agentMsg.quote);

  // エージェントの返信でも reply_to を明示できる（返信先とは別のメッセージを引用）
  res = await call("POST", "/api/send", { token: goodA, body: { text: "agent の reply_to テスト" } });
  const pendingId = res.data.message.id;
  res = await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { messageId: pendingId, reply_to: agentReplyId, text: "前の返信を引用して返します" } });
  statusIs("agent reply with reply_to → 201", res, 201);
  ok("agent reply with reply_to: quote override + repliedIds", res.data.message.replyTo === agentReplyId && res.data.message.quote && res.data.message.quote.id === agentReplyId && res.data.repliedIds.length === 1 && res.data.repliedIds[0] === pendingId, res.data);
  statusIs("agent reply invalid reply_to → 400", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { messageId: pendingId, reply_to: "nope", text: "x" } }), 400);
  statusIs("agent reply reply_to unknown without messageId → 400", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { reply_to: "nope", text: "x" } }), 400);
  // reply_to（camelCase）も agent/reply で受け取る
  res = await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { replyTo: id3, text: "camelCase replyTo の引用" } });
  statusIs("agent reply with replyTo → 201", res, 201);
  ok("agent reply with replyTo: quoted", res.data.message.replyTo === id3 && res.data.message.quote && res.data.message.quote.id === id3, res.data.message);
}

// ---------- 画像添付（D1 attachments・MIME/マジックバイト検証・認証必須・SVG 拒否） ----------
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0DIAAAAASUVORK5CYII=";
const JPEG_B64 = "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";
const WEBP_B64 = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
const SVG_B64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>').toString("base64");
const HTML_B64 = Buffer.from("<html><script>alert(1)</script></html>").toString("base64");
let attachmentId = "";
let imageMsgId = "";
{
  let res = await call("POST", "/api/send", { token: goodA, body: { text: "svg 添付", images: [{ mime: "image/svg+xml", data: SVG_B64 }] } });
  statusIs("attachment: SVG mime → 400 (rejected)", res, 400);
  ok("attachment: SVG error is image-type-not-allowed", res.data.error === "image-type-not-allowed", res.data);
  statusIs("attachment: text/html mime → 400", await call("POST", "/api/send", { token: goodA, body: { text: "html", images: [{ mime: "text/html", data: HTML_B64 }] } }), 400);
  statusIs("attachment: application/octet-stream mime → 400", await call("POST", "/api/send", { token: goodA, body: { text: "bin", images: [{ mime: "application/octet-stream", data: PNG_B64 }] } }), 400);
  // MIME を image/png・image/jpeg に偽装した SVG / HTML もマジックバイトで拒否
  res = await call("POST", "/api/send", { token: goodA, body: { text: "偽装 svg", images: [{ mime: "image/png", data: SVG_B64 }] } });
  statusIs("attachment: SVG masquerading as image/png → 400", res, 400);
  ok("attachment: masquerade error is image-content-mismatch", res.data.error === "image-content-mismatch", res.data);
  statusIs("attachment: HTML masquerading as image/png → 400", await call("POST", "/api/send", { token: goodA, body: { text: "偽装 html", images: [{ mime: "image/png", data: HTML_B64 }] } }), 400);
  statusIs("attachment: HTML masquerading as image/jpeg → 400", await call("POST", "/api/send", { token: goodA, body: { text: "偽装 html", images: [{ mime: "image/jpeg", data: HTML_B64 }] } }), 400);
  statusIs("attachment: garbled webp → 400", await call("POST", "/api/send", { token: goodA, body: { text: "x", images: [{ mime: "image/webp", data: PNG_B64 }] } }), 400);
  // 壊れた base64・データなし・枚数超過・型違い
  statusIs("attachment: invalid base64 → 400", await call("POST", "/api/send", { token: goodA, body: { text: "x", images: [{ mime: "image/png", data: "!!!not-base64!!!" }] } }), 400);
  statusIs("attachment: no data → 400", await call("POST", "/api/send", { token: goodA, body: { text: "x", images: [{ mime: "image/png" }] } }), 400);
  statusIs("attachment: 3 images → 400", await call("POST", "/api/send", { token: goodA, body: { text: "x", images: [{ mime: "image/png", data: PNG_B64 }, { mime: "image/png", data: PNG_B64 }, { mime: "image/png", data: PNG_B64 }] } }), 400);
  statusIs("attachment: images not an array → 400", await call("POST", "/api/send", { token: goodA, body: { text: "x", images: "png" } }), 400);
  // 800KB 超（JPEG の先頭バイト + パディング）は拒否
  const bigBytes = Buffer.alloc(800 * 1024 + 1, 0x41);
  bigBytes[0] = 0xff; bigBytes[1] = 0xd8; bigBytes[2] = 0xff;
  res = await call("POST", "/api/send", { token: goodA, body: { text: "でかすぎ", images: [{ mime: "image/jpeg", data: bigBytes.toString("base64") }] } });
  statusIs("attachment: over 800KB → 400", res, 400);
  ok("attachment: oversize error is image-too-large", res.data.error === "image-too-large", res.data);
  // 添付でも認証は必須（未ログイン 401・別メール 403）
  statusIs("attachment: send no token → 401", await call("POST", "/api/send", { body: { text: "x", images: [{ mime: "image/png", data: PNG_B64 }] } }), 401);
  statusIs("attachment: send other email → 403", await call("POST", "/api/send", { token: signToken(payloadFor("someone@gmail.com")), body: { text: "x", images: [{ mime: "image/png", data: PNG_B64 }] } }), 403);

  // 正常系: PNG + WebP の 2 枚添付（本文なし＝画像だけでも送れる）
  res = await call("POST", "/api/send", { token: goodA, origin: ORIGIN_OK, body: { images: [{ mime: "image/png", data: PNG_B64 }, { mime: "image/webp", data: WEBP_B64 }] } });
  statusIs("attachment: image-only send → 201", res, 201);
  imageMsgId = res.data.message.id;
  ok("attachment: response has 2 attachments metadata", res.data.message.attachments.length === 2 && res.data.message.attachments[0].mime === "image/png" && res.data.message.attachments[1].mime === "image/webp" && res.data.message.attachments[0].size > 0, res.data.message.attachments);
  ok("attachment: image-only message text is empty", res.data.message.text === "", res.data.message.text);

  // JPEG も保存できる（本文 + 画像）
  res = await call("POST", "/api/send", { token: goodA, body: { text: "jpeg 添付", images: [{ mime: "image/jpeg", data: JPEG_B64 }] } });
  statusIs("attachment: jpeg send → 201", res, 201);
  ok("attachment: jpeg mime stored", res.data.message.attachments[0].mime === "image/jpeg", res.data.message.attachments[0]);

  res = await call("GET", "/api/messages", { token: goodA });
  const imgMsg = res.data.messages.find((x) => x.id === imageMsgId);
  ok("attachment: GET messages includes attachment metadata", imgMsg.attachments.length === 2 && imgMsg.attachments.every((a) => typeof a.id === "string" && typeof a.mime === "string" && typeof a.size === "number"), imgMsg.attachments);
  attachmentId = imgMsg.attachments[0].id;
  const secondAttachmentId = imgMsg.attachments[1].id;

  // ---- GET /api/attachments/:id（Bearer 認証＆許可メール必須・nosniff） ----
  res = await call("GET", `/api/attachments/${attachmentId}`);
  statusIs("attachment GET no token → 401", res, 401);
  res = await call("GET", `/api/attachments/${attachmentId}`, { token: "not-a-jwt" });
  statusIs("attachment GET invalid token → 401", res, 401);
  res = await call("GET", `/api/attachments/${attachmentId}`, { token: signToken(payloadFor("someone@gmail.com")) });
  statusIs("attachment GET other email → 403", res, 403);
  res = await call("GET", `/api/attachments/${attachmentId}`, { token: signToken(payloadFor(ALLOWED_A, { email_verified: false })) });
  statusIs("attachment GET unverified → 403", res, 403);
  res = await call("GET", `/api/attachments/${attachmentId}`, { token: signToken(payloadFor(ALLOWED_A, { firebase: { sign_in_provider: "password" } })) });
  statusIs("attachment GET non-google → 403", res, 403);
  res = await call("GET", `/api/attachments/${attachmentId}`, { token: goodA, origin: "https://evil.example" });
  statusIs("attachment GET evil origin → 403", res, 403);
  res = await call("GET", `/api/attachments/${attachmentId}`, { token: goodA, origin: ORIGIN_OLD });
  statusIs("attachment GET old sk-hub.jp origin → 403", res, 403);

  // 正しいトークンで取得（バイナリなので直接 fetch して確かめる）
  {
    const req = new Request(`https://pickle-bridge.sk-hub.jp/api/attachments/${attachmentId}`, { headers: { Authorization: `Bearer ${goodA}`, Origin: ORIGIN_OK } });
    const r = await worker.fetch(req, env);
    const buf = new Uint8Array(await r.arrayBuffer());
    const expected = Buffer.from(PNG_B64, "base64");
    ok("attachment GET valid → 200 + PNG bytes", r.status === 200 && Buffer.compare(Buffer.from(buf), expected) === 0, { status: r.status, len: buf.length });
    ok("attachment GET Content-Type is image/png", r.headers.get("content-type") === "image/png", r.headers.get("content-type"));
    ok("attachment GET X-Content-Type-Options: nosniff", r.headers.get("x-content-type-options") === "nosniff", r.headers.get("x-content-type-options"));
    ok("attachment GET has ACAO for allowed origin", r.headers.get("access-control-allow-origin") === ORIGIN_OK, r.headers.get("access-control-allow-origin"));
    ok("attachment GET Cache-Control no-store", (r.headers.get("cache-control") || "").includes("no-store"), r.headers.get("cache-control"));
  }
  {
    const req = new Request(`https://pickle-bridge.sk-hub.jp/api/attachments/${secondAttachmentId}`, { headers: { Authorization: `Bearer ${goodA}` } });
    const r = await worker.fetch(req, env);
    const buf = new Uint8Array(await r.arrayBuffer());
    ok("attachment GET 2nd (webp) → 200 + image/webp + bytes", r.status === 200 && r.headers.get("content-type") === "image/webp" && Buffer.compare(Buffer.from(buf), Buffer.from(WEBP_B64, "base64")) === 0, { status: r.status, len: buf.length });
  }
  res = await call("GET", "/api/attachments/no-such-attachment", { token: goodA });
  statusIs("attachment GET unknown id → 404", res, 404);
  statusIs("attachment POST → 405", await call("POST", `/api/attachments/${attachmentId}`, { token: goodA, body: {} }), 405);

  // ---- エージェント向け GET /api/agent/attachments/:id ----
  res = await call("GET", `/api/agent/attachments/${attachmentId}`);
  statusIs("agent attachment GET no token → 401", res, 401);
  res = await call("GET", `/api/agent/attachments/${attachmentId}`, { token: "wrong" });
  statusIs("agent attachment GET wrong token → 401", res, 401);
  res = await call("GET", `/api/agent/attachments/${attachmentId}`, { token: goodA });
  statusIs("agent attachment GET firebase user token → 401 (agent token only)", res, 401);
  {
    const req = new Request(`https://pickle-bridge.sk-hub.jp/api/agent/attachments/${attachmentId}`, { headers: { Authorization: `Bearer ${AGENT_TOKEN}` } });
    const r = await worker.fetch(req, env);
    const buf = new Uint8Array(await r.arrayBuffer());
    ok("agent attachment GET valid → 200 + PNG bytes + no ACAO", r.status === 200 && buf.length === Buffer.from(PNG_B64, "base64").length && r.headers.get("access-control-allow-origin") === null && r.headers.get("content-type") === "image/png", { status: r.status, len: buf.length });
    ok("agent attachment GET nosniff", r.headers.get("x-content-type-options") === "nosniff", r.headers.get("x-content-type-options"));
  }
  res = await call("GET", "/api/agent/attachments/no-such-attachment", { token: AGENT_TOKEN });
  statusIs("agent attachment GET unknown id → 404", res, 404);

  // pending 一覧にも添付メタデータが付く（agent が /api/agent/attachments/:id で取りにいける）
  res = await call("GET", "/api/agent/pending", { token: AGENT_TOKEN });
  const pendingImg = res.data.messages.find((x) => x.id === imageMsgId);
  ok("agent pending includes attachments metadata", pendingImg && pendingImg.attachments.length === 2 && pendingImg.attachments[0].id === attachmentId, pendingImg);
}

// ---------- エージェント返信の画像添付（POST /api/agent/reply の images） ----------
let agentImageMsgId = "";
let agentAttachmentId = "";
let agentImageOnlyMsgId = "";
{
  // 返信対象の user メッセージを用意
  let res = await call("POST", "/api/send", { token: goodA, body: { text: "エージェント画像添付のテスト" } });
  statusIs("agent image: setup send → 201", res, 201);
  const targetId = res.data.message.id;

  // 本文 + 画像
  res = await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { messageId: targetId, text: "画像つきの返信だよ", images: [{ mime: "image/png", data: PNG_B64 }] } });
  statusIs("agent image: text + image reply → 201", res, 201);
  ok("agent image: response has attachment metadata", res.data.message.role === "agent" && res.data.message.text === "画像つきの返信だよ" && Array.isArray(res.data.message.attachments) && res.data.message.attachments.length === 1 && res.data.message.attachments[0].mime === "image/png" && res.data.message.attachments[0].size === Buffer.from(PNG_B64, "base64").length && typeof res.data.message.attachments[0].id === "string", res.data.message);
  ok("agent image: repliedIds includes target", res.data.repliedIds.length === 1 && res.data.repliedIds[0] === targetId, res.data.repliedIds);
  ok("agent image: reply has no ACAO header", res.headers.get("access-control-allow-origin") === null);
  agentImageMsgId = res.data.message.id;
  agentAttachmentId = res.data.message.attachments[0].id;

  // GET /api/messages に agent の添付メタデータが載る
  res = await call("GET", "/api/messages", { token: goodA });
  const agentMsg = res.data.messages.find((x) => x.id === agentImageMsgId);
  ok("agent image: GET messages includes agent attachments metadata", agentMsg && agentMsg.role === "agent" && agentMsg.attachments.length === 1 && agentMsg.attachments[0].id === agentAttachmentId && agentMsg.attachments[0].mime === "image/png", agentMsg);

  // ユーザー側 GET /api/attachments/:id でバイト一致で取得できる
  {
    const req = new Request(`https://pickle-bridge.sk-hub.jp/api/attachments/${agentAttachmentId}`, { headers: { Authorization: `Bearer ${goodA}`, Origin: ORIGIN_OK } });
    const r = await worker.fetch(req, env);
    const buf = new Uint8Array(await r.arrayBuffer());
    ok("agent image: user GET attachment → 200 + bytes", r.status === 200 && r.headers.get("content-type") === "image/png" && Buffer.compare(Buffer.from(buf), Buffer.from(PNG_B64, "base64")) === 0, { status: r.status, len: buf.length });
  }
  // エージェント側 GET /api/agent/attachments/:id でも取得できる
  {
    const req = new Request(`https://pickle-bridge.sk-hub.jp/api/agent/attachments/${agentAttachmentId}`, { headers: { Authorization: `Bearer ${AGENT_TOKEN}` } });
    const r = await worker.fetch(req, env);
    const buf = new Uint8Array(await r.arrayBuffer());
    ok("agent image: agent GET attachment → 200 + bytes", r.status === 200 && Buffer.compare(Buffer.from(buf), Buffer.from(PNG_B64, "base64")) === 0, { status: r.status, len: buf.length });
  }

  // images のみ（本文なし）でも成功・text は空
  res = await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { images: [{ mime: "image/webp", data: WEBP_B64 }, { mime: "image/jpeg", data: JPEG_B64 }] } });
  statusIs("agent image: image-only reply → 201", res, 201);
  ok("agent image: image-only reply has empty text + 2 attachments", res.data.message.text === "" && res.data.message.attachments.length === 2 && res.data.message.attachments[0].mime === "image/webp" && res.data.message.attachments[1].mime === "image/jpeg", res.data.message);
  agentImageOnlyMsgId = res.data.message.id;
  res = await call("GET", "/api/messages", { token: goodA });
  const agentCountWithImages = res.data.messages.filter((x) => x.role === "agent").length;

  // 不正な画像は 400（/api/send と同じ検証・エラーコード）
  res = await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { text: "svg", images: [{ mime: "image/svg+xml", data: SVG_B64 }] } });
  statusIs("agent image: SVG mime → 400", res, 400);
  ok("agent image: SVG error is image-type-not-allowed", res.data.error === "image-type-not-allowed", res.data);
  statusIs("agent image: text/html → 400", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { text: "html", images: [{ mime: "text/html", data: HTML_B64 }] } }), 400);
  res = await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { text: "偽装 svg", images: [{ mime: "image/png", data: SVG_B64 }] } });
  statusIs("agent image: SVG masquerading as image/png → 400", res, 400);
  ok("agent image: mismatch error is image-content-mismatch", res.data.error === "image-content-mismatch", res.data);
  statusIs("agent image: HTML masquerading as image/png → 400", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { text: "偽装 html", images: [{ mime: "image/png", data: HTML_B64 }] } }), 400);
  statusIs("agent image: HTML masquerading as image/jpeg → 400", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { text: "偽装 html", images: [{ mime: "image/jpeg", data: HTML_B64 }] } }), 400);
  statusIs("agent image: garbled webp → 400", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { text: "x", images: [{ mime: "image/webp", data: PNG_B64 }] } }), 400);
  statusIs("agent image: invalid base64 → 400", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { text: "x", images: [{ mime: "image/png", data: "!!!not-base64!!!" }] } }), 400);
  statusIs("agent image: no data → 400", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { text: "x", images: [{ mime: "image/png" }] } }), 400);
  statusIs("agent image: 3 images → 400", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { text: "x", images: [{ mime: "image/png", data: PNG_B64 }, { mime: "image/png", data: PNG_B64 }, { mime: "image/png", data: PNG_B64 }] } }), 400);
  statusIs("agent image: images not an array → 400", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { text: "x", images: "png" } }), 400);
  {
    const bigBytes = Buffer.alloc(800 * 1024 + 1, 0x41);
    bigBytes[0] = 0xff; bigBytes[1] = 0xd8; bigBytes[2] = 0xff;
    res = await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { text: "でかすぎ", images: [{ mime: "image/jpeg", data: bigBytes.toString("base64") }] } });
    statusIs("agent image: over 800KB → 400", res, 400);
    ok("agent image: oversize error is image-too-large", res.data.error === "image-too-large", res.data);
  }
  // 不正な画像で失敗したときはメッセージも添付も増えない
  res = await call("GET", "/api/messages", { token: goodA });
  ok("agent image: rejected requests did not create agent messages", res.data.messages.filter((x) => x.role === "agent").length === agentCountWithImages, res.data.messages.filter((x) => x.role === "agent").length);

  // 従来どおりの挙動: 空本文＋画像なしは 400 text-required / 本文だけは 201・attachments 空
  res = await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { images: [] } });
  statusIs("agent image: empty text and no images → 400", res, 400);
  ok("agent image: empty error is text-required", res.data.error === "text-required", res.data);
  res = await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { text: "画像なし本文だけの返信" } });
  statusIs("agent image: text-only reply still 201", res, 201);
  ok("agent image: text-only reply has empty attachments", Array.isArray(res.data.message.attachments) && res.data.message.attachments.length === 0, res.data.message.attachments);
  statusIs("agent image: reply no token → 401", await call("POST", "/api/agent/reply", { body: { text: "x", images: [{ mime: "image/png", data: PNG_B64 }] } }), 401);
  statusIs("agent image: reply firebase token → 401", await call("POST", "/api/agent/reply", { token: goodA, body: { text: "x", images: [{ mime: "image/png", data: PNG_B64 }] } }), 401);
  statusIs("agent image: oversized body → 413", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { text: "x".repeat(2800001) } }), 413);
}

// ---------- agent_status（今やっていること） ----------
{
  let res = await call("GET", "/api/messages", { token: goodA });
  ok("agentStatus: default idle", res.data.agentStatus && res.data.agentStatus.state === "idle" && res.data.agentStatus.text === "" && res.data.agentStatus.updatedAt === null, res.data.agentStatus);

  statusIs("agent status no token → 401", await call("POST", "/api/agent/status", { body: { state: "working", text: "確認しています…" } }), 401);
  statusIs("agent status wrong token → 401", await call("POST", "/api/agent/status", { token: "nope", body: { state: "working" } }), 401);
  statusIs("agent status user token → 401", await call("POST", "/api/agent/status", { token: goodA, body: { state: "working" } }), 401);
  statusIs("agent status invalid state → 400", await call("POST", "/api/agent/status", { token: AGENT_TOKEN, body: { state: "busy" } }), 400);
  statusIs("agent status missing state → 400", await call("POST", "/api/agent/status", { token: AGENT_TOKEN, body: { text: "x" } }), 400);
  statusIs("agent status text 81 chars → 400", await call("POST", "/api/agent/status", { token: AGENT_TOKEN, body: { state: "working", text: "あ".repeat(81) } }), 400);
  statusIs("agent status non-string text → 400", await call("POST", "/api/agent/status", { token: AGENT_TOKEN, body: { state: "working", text: 123 } }), 400);
  statusIs("GET /api/agent/status → 405", await call("GET", "/api/agent/status", { token: AGENT_TOKEN }), 405);

  res = await call("POST", "/api/agent/status", { token: AGENT_TOKEN, body: { state: "working", text: "確認しています…" } });
  statusIs("agent status working → 200", res, 200);
  ok("agent status working: response", res.data.ok === true && res.data.agentStatus.state === "working" && res.data.agentStatus.text === "確認しています…" && typeof res.data.agentStatus.updatedAt === "number", res.data);
  ok("agent status: no ACAO header", res.headers.get("access-control-allow-origin") === null);

  res = await call("GET", "/api/messages", { token: goodA });
  ok("agentStatus in GET messages: working", res.data.agentStatus.state === "working" && res.data.agentStatus.text === "確認しています…", res.data.agentStatus);

  // 同じ行を更新（単一行 id = 1 のまま）・80 文字ちょうどは OK
  res = await call("POST", "/api/agent/status", { token: AGENT_TOKEN, body: { state: "working", text: "あ".repeat(80) } });
  statusIs("agent status 80 chars text → 200", res, 200);
  res = await call("GET", "/api/messages", { token: goodA });
  ok("agentStatus updated in place (still working, text 80 chars)", res.data.agentStatus.state === "working" && res.data.agentStatus.text.length === 80, res.data.agentStatus);

  res = await call("POST", "/api/agent/status", { token: AGENT_TOKEN, body: { state: "idle" } });
  statusIs("agent status idle → 200", res, 200);
  ok("agent status idle clears text", res.data.agentStatus.state === "idle" && res.data.agentStatus.text === "", res.data.agentStatus);
  res = await call("GET", "/api/messages", { token: goodA });
  ok("agentStatus in GET messages: idle again", res.data.agentStatus.state === "idle", res.data.agentStatus);
}

// ---------- チャンネル分離（main / cue・専用トークン） ----------
{
  const CUE_TEXT = "Cue 部屋だけのメッセージ";
  const MAIN_TEXT = "メイン部屋だけのメッセージ";
  let mainMsgId = "";
  let cueMsgId = "";
  let cueImageMsgId = "";
  let cueAttachmentId = "";

  // 不正な channel は 400（クエリ・ボディとも）
  statusIs("channel: GET /api/messages?channel=other → 400", await call("GET", "/api/messages?channel=other", { token: goodA }), 400);
  ok("channel: invalid channel error", (await call("GET", "/api/messages?channel=other", { token: goodA })).data.error === "channel-invalid");
  statusIs("channel: GET /api/messages?channel=MAIN (case) → 400", await call("GET", "/api/messages?channel=MAIN", { token: goodA }), 400);
  statusIs("channel: POST /api/send channel=other → 400", await call("POST", "/api/send", { token: goodA, body: { text: "x", channel: "other" } }), 400);
  statusIs("channel: POST /api/send channel=123 → 400", await call("POST", "/api/send", { token: goodA, body: { text: "x", channel: 123 } }), 400);

  // 既定は main。GET /api/messages に channel メタデータが付く
  let res = await call("GET", "/api/messages", { token: goodA });
  statusIs("channel: GET messages default 200", res, 200);
  ok("channel: default response channel is main", res.data.channel === "main", res.data.channel);
  ok("channel: channels metadata has main/Cue labels",
    Array.isArray(res.data.channels) && res.data.channels.length === 2
    && res.data.channels[0].id === "main" && res.data.channels[0].label === "ピクル (SK Hub)"
    && res.data.channels[1].id === "cue" && res.data.channels[1].label === "Awe (SK Hub)", res.data.channels);
  ok("channel: channels metadata has numeric pendingCount", res.data.channels.every((c) => typeof c.pendingCount === "number"), res.data.channels);
  ok("channel: all pre-existing messages are in main (no cue messages yet)", res.data.messages.every((m) => m.id !== cueMsgId), res.data.messages.length);

  // CUE_API_TOKEN 未設定・不正トークンは 401
  {
    const envNoCue = makeEnv();
    delete envNoCue.CUE_API_TOKEN;
    const req = new Request("https://pickle-bridge.sk-hub.jp/api/agent/pending", { headers: { Authorization: `Bearer ${CUE_TOKEN}` } });
    ok("channel: CUE_API_TOKEN unset → cue token 401", (await worker.fetch(req, envNoCue)).status === 401);
    const envEmptyCue = makeEnv({ CUE_API_TOKEN: "" });
    const req2 = new Request("https://pickle-bridge.sk-hub.jp/api/agent/pending", { headers: { Authorization: `Bearer ${CUE_TOKEN}` } });
    ok("channel: CUE_API_TOKEN empty → cue token 401", (await worker.fetch(req2, envEmptyCue)).status === 401);
  }
  statusIs("channel: cue token wrong → 401", await call("GET", "/api/agent/pending", { token: CUE_TOKEN + "x" }), 401);
  statusIs("channel: random token → 401", await call("GET", "/api/agent/pending", { token: "not-any-token" }), 401);
  statusIs("channel: no token → 401", await call("GET", "/api/agent/pending"), 401);
  // トークンが同じ設定ミスのときは両方拒否（チャンネルが一意に決まらないので許可しない）
  {
    const envSame = makeEnv({ CUE_API_TOKEN: AGENT_TOKEN });
    const req = new Request("https://pickle-bridge.sk-hub.jp/api/agent/pending", { headers: { Authorization: `Bearer ${AGENT_TOKEN}` } });
    ok("channel: identical main/cue tokens → 401 (ambiguous)", (await worker.fetch(req, envSame)).status === 401);
  }

  // main と cue にそれぞれメッセージを送る
  res = await call("POST", "/api/send", { token: goodA, body: { text: CUE_TEXT, channel: "cue" } });
  statusIs("channel: send to cue → 201", res, 201);
  cueMsgId = res.data.message.id;
  res = await call("POST", "/api/send", { token: goodA, body: { text: MAIN_TEXT, channel: "main" } });
  statusIs("channel: send to main → 201", res, 201);
  mainMsgId = res.data.message.id;
  res = await call("POST", "/api/send", { token: goodA, body: { text: "既定チャンネルへの送信" } });
  statusIs("channel: send without channel → 201", res, 201);
  const defaultMsgId = res.data.message.id;

  // 履歴の完全分離
  res = await call("GET", "/api/messages?channel=cue", { token: goodA });
  statusIs("channel: GET messages?channel=cue 200", res, 200);
  ok("channel: cue history contains only the cue message", res.data.messages.length === 1 && res.data.messages[0].id === cueMsgId && res.data.messages[0].text === CUE_TEXT, res.data.messages);
  ok("channel: cue response channel is cue", res.data.channel === "cue", res.data.channel);
  ok("channel: cue pendingCount=1, main pendingCount>=1 in metadata",
    res.data.channels.find((c) => c.id === "cue").pendingCount === 1 && res.data.channels.find((c) => c.id === "main").pendingCount >= 1, res.data.channels);
  res = await call("GET", "/api/messages?channel=main", { token: goodA });
  ok("channel: main history has main + default, never the cue message", res.data.messages.some((m) => m.id === mainMsgId) && res.data.messages.some((m) => m.id === defaultMsgId) && !res.data.messages.some((m) => m.id === cueMsgId), res.data.messages.map((m) => m.id));

  // pending の完全分離（クエリの channel は無視される）
  res = await call("GET", "/api/agent/pending", { token: AGENT_TOKEN });
  statusIs("channel: main pending 200", res, 200);
  ok("channel: main pending sees main/default only", res.data.messages.some((m) => m.id === mainMsgId) && res.data.messages.some((m) => m.id === defaultMsgId) && !res.data.messages.some((m) => m.id === cueMsgId), res.data.messages.map((m) => m.id));
  ok("channel: main pending response channel=main", res.data.channel === "main", res.data.channel);
  res = await call("GET", "/api/agent/pending?channel=cue", { token: AGENT_TOKEN });
  ok("channel: main token ignores ?channel=cue", res.data.messages.every((m) => m.id !== cueMsgId) && res.data.channel === "main", res.data.messages);
  res = await call("GET", "/api/agent/pending", { token: CUE_TOKEN });
  statusIs("channel: cue pending 200", res, 200);
  ok("channel: cue pending sees cue only", res.data.messages.length === 1 && res.data.messages[0].id === cueMsgId && res.data.messages[0].text === CUE_TEXT, res.data.messages);
  res = await call("GET", "/api/agent/pending?channel=main", { token: CUE_TOKEN });
  ok("channel: cue token ignores ?channel=main", res.data.messages.length === 1 && res.data.messages[0].id === cueMsgId, res.data.messages);

  // クロスチャンネル拒否: main トークンが cue の id を触る → 404、何も変わらない
  statusIs("cross: main token ack cue id → 404", await call("POST", "/api/agent/ack", { token: AGENT_TOKEN, body: { ids: [cueMsgId] } }), 404);
  res = await call("POST", "/api/agent/ack", { token: AGENT_TOKEN, body: { ids: [mainMsgId, cueMsgId] } });
  statusIs("cross: main token ack mixed ids → 404 (all-or-nothing)", res, 404);
  res = await call("GET", "/api/messages?channel=main", { token: goodA });
  ok("cross: main msg was NOT acked by the rejected mixed ack", res.data.messages.find((m) => m.id === mainMsgId).deliveredAt === null, res.data.messages.find((m) => m.id === mainMsgId));
  res = await call("GET", "/api/messages?channel=cue", { token: goodA });
  ok("cross: cue msg still undelivered after rejected ack", res.data.messages[0].deliveredAt === null && res.data.messages[0].status === "pending", res.data.messages[0]);

  statusIs("cross: main token reply to cue messageId → 404", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { messageId: cueMsgId, text: "main の返信" } }), 404);
  statusIs("cross: cue token reply to main messageId → 404", await call("POST", "/api/agent/reply", { token: CUE_TOKEN, body: { messageId: mainMsgId, text: "cue の返信" } }), 404);
  statusIs("cross: main token react to cue message → 404", await call("POST", "/api/agent/react", { token: AGENT_TOKEN, body: { messageId: cueMsgId, emoji: "👍" } }), 404);
  statusIs("cross: cue token react to main message → 404", await call("POST", "/api/agent/react", { token: CUE_TOKEN, body: { messageId: mainMsgId, emoji: "👍" } }), 404);
  res = await call("GET", "/api/messages?channel=cue", { token: goodA });
  ok("cross: cue message untouched (no agent reply, no reaction)", res.data.messages.length === 1 && res.data.messages[0].reactions.length === 0, res.data.messages);

  // チャンネルを跨ぐ引用（reply_to）は拒否
  statusIs("cross: user send main quoting cue msg → 400", await call("POST", "/api/send", { token: goodA, body: { text: "x", channel: "main", reply_to: cueMsgId } }), 400);
  ok("cross: user send main quoting cue msg error", (await call("POST", "/api/send", { token: goodA, body: { text: "x", channel: "main", reply_to: cueMsgId } })).data.error === "reply-to-not-found");
  statusIs("cross: user send cue quoting main msg → 400", await call("POST", "/api/send", { token: goodA, body: { text: "x", channel: "cue", reply_to: mainMsgId } }), 400);
  statusIs("cross: agent reply main quoting cue msg → 400", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { messageId: mainMsgId, reply_to: cueMsgId, text: "x" } }), 400);
  statusIs("cross: agent reply cue quoting main msg → 400", await call("POST", "/api/agent/reply", { token: CUE_TOKEN, body: { messageId: cueMsgId, reply_to: mainMsgId, text: "x" } }), 400);
  // 同じチャンネル内の引用は OK
  res = await call("POST", "/api/send", { token: goodA, body: { text: "cue 内の引用", channel: "cue", reply_to: cueMsgId } });
  statusIs("cross: user send cue quoting cue msg → 201", res, 201);
  const cueQuoteId = res.data.message.id;
  ok("cross: cue quote preview is the cue message", res.data.message.quote && res.data.message.quote.id === cueMsgId, res.data.message.quote);
  // 片付けておく（cue の pending を 1 件に戻す）
  res = await call("POST", "/api/agent/ack", { token: CUE_TOKEN, body: { ids: [cueQuoteId] } });
  ok("cross: cue token acks its own cue message", res.status === 200 && res.data.acked === 1, res.data);
  res = await call("POST", "/api/agent/reply", { token: CUE_TOKEN, body: { messageId: cueQuoteId, text: "Cue から同じ部屋に返信" } });
  statusIs("cross: cue token replies to cue messageId → 201", res, 201);
  ok("cross: cue reply recorded in cue", res.data.channel === "cue" && res.data.repliedIds[0] === cueQuoteId, res.data);
  const cueReplyId = res.data.message.id;

  // messageId 無しの reply は自分のチャンネルの pending だけに返信する
  res = await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { text: "main の未返信にまとめて返信" } });
  statusIs("channel: main reply-all → 201", res, 201);
  ok("channel: main reply-all only lists main pending ids", res.data.repliedIds.includes(mainMsgId) && res.data.repliedIds.includes(defaultMsgId) && !res.data.repliedIds.includes(cueMsgId), res.data.repliedIds);
  res = await call("GET", "/api/messages?channel=cue", { token: goodA });
  ok("channel: cue's original message is still pending after main reply-all", res.data.messages.find((m) => m.id === cueMsgId).status === "pending", res.data.messages.find((m) => m.id === cueMsgId));

  // ステータスはチャンネル別（ボディの channel は無視される）
  res = await call("POST", "/api/agent/status", { token: AGENT_TOKEN, body: { state: "working", text: "メイン確認中…", channel: "cue" } });
  statusIs("status: main working → 200", res, 200);
  ok("status: main status response channel=main", res.data.channel === "main" && res.data.agentStatus.state === "working", res.data);
  res = await call("GET", "/api/messages?channel=main", { token: goodA });
  ok("status: main shows working", res.data.agentStatus.state === "working" && res.data.agentStatus.text === "メイン確認中…", res.data.agentStatus);
  res = await call("GET", "/api/messages?channel=cue", { token: goodA });
  ok("status: cue stays idle while main is working", res.data.agentStatus.state === "idle" && res.data.agentStatus.text === "", res.data.agentStatus);

  res = await call("POST", "/api/agent/status", { token: CUE_TOKEN, body: { state: "working", text: "Cue 確認中…", channel: "main" } });
  statusIs("status: cue working → 200", res, 200);
  res = await call("GET", "/api/messages?channel=cue", { token: goodA });
  ok("status: cue shows its own working text", res.data.agentStatus.state === "working" && res.data.agentStatus.text === "Cue 確認中…", res.data.agentStatus);
  res = await call("GET", "/api/messages?channel=main", { token: goodA });
  ok("status: main keeps its own text (not overwritten by cue)", res.data.agentStatus.state === "working" && res.data.agentStatus.text === "メイン確認中…", res.data.agentStatus);
  await call("POST", "/api/agent/status", { token: CUE_TOKEN, body: { state: "idle" } });
  res = await call("GET", "/api/messages?channel=cue", { token: goodA });
  ok("status: cue idle again", res.data.agentStatus.state === "idle", res.data.agentStatus);
  res = await call("GET", "/api/messages?channel=main", { token: goodA });
  ok("status: main unaffected by cue idle", res.data.agentStatus.state === "working", res.data.agentStatus);
  await call("POST", "/api/agent/status", { token: AGENT_TOKEN, body: { state: "idle" } });

  // ユーザーのリアクションも指定チャンネルのメッセージだけ
  statusIs("react: user channel=main on cue msg → 404", await call("POST", "/api/react", { token: goodA, body: { messageId: cueMsgId, emoji: "👍", channel: "main" } }), 404);
  statusIs("react: user omitted channel (main) on cue msg → 404", await call("POST", "/api/react", { token: goodA, body: { messageId: cueMsgId, emoji: "👍" } }), 404);
  statusIs("react: user invalid channel → 400", await call("POST", "/api/react", { token: goodA, body: { messageId: cueMsgId, emoji: "👍", channel: "x" } }), 400);
  res = await call("POST", "/api/react", { token: goodA, body: { messageId: cueMsgId, emoji: "👍", channel: "cue" } });
  ok("react: user channel=cue on cue msg → 200", res.status === 200 && res.data.added === true && res.data.channel === "cue", res.data);
  res = await call("GET", "/api/messages?channel=cue", { token: goodA });
  ok("react: cue message shows the reaction", res.data.messages.find((m) => m.id === cueMsgId).reactions.some((r) => r.actor === "user" && r.emoji === "👍"), res.data.messages);
  res = await call("GET", "/api/messages?channel=main", { token: goodA });
  ok("react: main history carries no cue reactions", res.data.messages.every((m) => !m.reactions.some((r) => r.emoji === "👍" && r.actor === "user" && r.message_id === cueMsgId)), res.data.messages.map((m) => m.reactions));

  // 添付もチャンネルで分離（別チャンネルの添付は 404）
  res = await call("POST", "/api/send", { token: goodA, body: { text: "cue の画像", channel: "cue", images: [{ mime: "image/png", data: PNG_B64 }] } });
  statusIs("attachment: send image to cue → 201", res, 201);
  cueImageMsgId = res.data.message.id;
  cueAttachmentId = res.data.message.attachments[0].id;
  res = await call("GET", "/api/agent/pending", { token: CUE_TOKEN });
  const cuePendingImg = res.data.messages.find((m) => m.id === cueImageMsgId);
  ok("attachment: cue pending lists the cue image", !!cuePendingImg && cuePendingImg.attachments[0].id === cueAttachmentId, res.data.messages);
  res = await call("GET", "/api/agent/pending", { token: AGENT_TOKEN });
  ok("attachment: main pending does not list cue image or its attachment", !res.data.messages.some((m) => m.id === cueImageMsgId) && !res.data.messages.some((m) => m.attachments.some((a) => a.id === cueAttachmentId)), res.data.messages);

  statusIs("attachment cross: main token GET cue attachment → 404", await call("GET", `/api/agent/attachments/${cueAttachmentId}`, { token: AGENT_TOKEN }), 404);
  {
    const req = new Request(`https://pickle-bridge.sk-hub.jp/api/agent/attachments/${cueAttachmentId}`, { headers: { Authorization: `Bearer ${CUE_TOKEN}` } });
    const r = await worker.fetch(req, env);
    ok("attachment cross: cue token GET cue attachment → 200", r.status === 200, r.status);
  }
  statusIs("attachment cross: user GET cue attachment with channel=main → 404", await call("GET", `/api/attachments/${cueAttachmentId}?channel=main`, { token: goodA }), 404);
  statusIs("attachment cross: user GET cue attachment without channel (main) → 404", await call("GET", `/api/attachments/${cueAttachmentId}`, { token: goodA }), 404);
  {
    const req = new Request(`https://pickle-bridge.sk-hub.jp/api/attachments/${cueAttachmentId}?channel=cue`, { headers: { Authorization: `Bearer ${goodA}` } });
    const r = await worker.fetch(req, env);
    ok("attachment cross: user GET cue attachment?channel=cue → 200", r.status === 200, r.status);
  }
  // 片付け（cue の画像メッセージを返信済みに）
  await call("POST", "/api/agent/reply", { token: CUE_TOKEN, body: { messageId: cueImageMsgId, text: "cue の画像を確認" } });
  res = await call("GET", "/api/messages?channel=cue", { token: goodA });
  ok("channel: cue pendingCount drops to 1 after replies", res.data.channels.find((c) => c.id === "cue").pendingCount === 1, res.data.channels);
  ok("channel: every cue message is still absent from main", (await call("GET", "/api/messages?channel=main", { token: goodA })).data.messages.every((m) => ![cueMsgId, cueReplyId, cueImageMsgId].includes(m.id)));
}

// ---------- エージェント返信の画像添付: チャンネル隔離（main / cue） ----------
{
  // main の agent 添付は cue トークンから読めない・cue の user 取得も 404
  statusIs("agent image cross: main agent attachment with cue token → 404", await call("GET", `/api/agent/attachments/${agentAttachmentId}`, { token: CUE_TOKEN }), 404);
  statusIs("agent image cross: main agent attachment with user channel=cue → 404", await call("GET", `/api/attachments/${agentAttachmentId}?channel=cue`, { token: goodA }), 404);
  let res = await call("GET", "/api/messages?channel=cue", { token: goodA });
  ok("agent image cross: cue messages carry no main agent attachment", !res.data.messages.some((m) => m.attachments.some((a) => a.id === agentAttachmentId)), res.data.messages.length);

  // cue チャンネルでも cue トークンで agent の画像添付ができる
  res = await call("POST", "/api/send", { token: goodA, body: { text: "cue のエージェント画像テスト用", channel: "cue" } });
  statusIs("agent image cue: setup cue send → 201", res, 201);
  const cueTargetId = res.data.message.id;
  // main トークンが cue の messageId に画像つき返信しようとしても 404（何も増えない）
  statusIs("agent image cross: main token image reply to cue messageId → 404", await call("POST", "/api/agent/reply", { token: AGENT_TOKEN, body: { messageId: cueTargetId, text: "x", images: [{ mime: "image/png", data: PNG_B64 }] } }), 404);
  statusIs("agent image cross: cue token image reply to main messageId → 404", await call("POST", "/api/agent/reply", { token: CUE_TOKEN, body: { messageId: agentImageMsgId, text: "x", images: [{ mime: "image/png", data: PNG_B64 }] } }), 404);

  res = await call("POST", "/api/agent/reply", { token: CUE_TOKEN, body: { messageId: cueTargetId, text: "cue の画像つき返信", images: [{ mime: "image/png", data: PNG_B64 }] } });
  statusIs("agent image cue: cue token reply with image → 201", res, 201);
  ok("agent image cue: channel is cue + attachment returned", res.data.channel === "cue" && res.data.message.attachments.length === 1 && res.data.message.attachments[0].mime === "image/png", res.data.message);
  const cueAgentAttachmentId = res.data.message.attachments[0].id;
  statusIs("agent image cue cross: main token GET cue agent attachment → 404", await call("GET", `/api/agent/attachments/${cueAgentAttachmentId}`, { token: AGENT_TOKEN }), 404);
  {
    const req = new Request(`https://pickle-bridge.sk-hub.jp/api/agent/attachments/${cueAgentAttachmentId}`, { headers: { Authorization: `Bearer ${CUE_TOKEN}` } });
    const r = await worker.fetch(req, env);
    ok("agent image cue: cue token GET cue agent attachment → 200", r.status === 200, r.status);
  }
  res = await call("GET", "/api/messages?channel=cue", { token: goodA });
  ok("agent image cue: cue messages list includes cue agent attachment", res.data.messages.some((m) => m.role === "agent" && m.attachments.some((a) => a.id === cueAgentAttachmentId)), res.data.messages.filter((m) => m.role === "agent"));
  res = await call("GET", "/api/messages", { token: goodA });
  ok("agent image cue: main messages exclude cue agent attachment", !res.data.messages.some((m) => m.attachments.some((a) => a.id === cueAgentAttachmentId)), res.data.messages.length);
}

// ---------- cue Webhook 通知（CUE_WEBHOOK_URL は Secret。テストはダミー URL だけ） ----------
{
  const envHook = makeEnv({ CUE_WEBHOOK_URL: TEST_CUE_WEBHOOK_URL });
  const sendWithCtx = async (envObj, body, token = goodA) => {
    const waits = [];
    const ctx = { waitUntil(p) { waits.push(p); } };
    const req = new Request("https://pickle-bridge.sk-hub.jp/api/send", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const res = await worker.fetch(req, envObj, ctx);
    let data = null;
    try { data = await res.json(); } catch { /* 204 など */ }
    return { status: res.status, data, waits };
  };
  const drain = async (waits) => { await Promise.all(waits); };

  // 1) cue + CUE_WEBHOOK_URL 設定時 → POST 1 回・Content-Type・本文・Auth ヘッダーなし
  {
    webhookCalls = [];
    webhookHandler = async () => new Response("ok", { status: 200 });
    const r = await sendWithCtx(envHook, { channel: "cue", text: "cue webhook test" });
    ok("cue webhook: cue send → 201", r.status === 201, r.status);
    ok("cue webhook: waitUntil called once", r.waits.length === 1, r.waits.length);
    await drain(r.waits);
    ok("cue webhook: exactly one POST", webhookCalls.length === 1, webhookCalls.length);
    const c = webhookCalls[0];
    ok("cue webhook: method is POST", c.method === "POST", c.method);
    ok("cue webhook: posts to configured secret URL", c.url === TEST_CUE_WEBHOOK_URL, c.url);
    const headerNames = Object.keys(c.headers).map((k) => k.toLowerCase());
    ok("cue webhook: Content-Type application/json only (no Authorization)",
      c.headers["Content-Type"] === "application/json" && !headerNames.includes("authorization") && headerNames.length === 1, c.headers);
    ok("cue webhook: body is {channel:'cue', messageId}",
      c.body === JSON.stringify({ channel: "cue", messageId: r.data.message.id }), c.body);
    ok("cue webhook: request carries a timeout signal", !!c.signal, !!c.signal);
  }

  // 2) main + CUE_WEBHOOK_URL 設定時 → Webhook は呼ばれない（channel 省略の既定 main も）
  {
    webhookCalls = [];
    const r = await sendWithCtx(envHook, { channel: "main", text: "main never notifies" });
    ok("cue webhook: main send → 201", r.status === 201, r.status);
    await drain(r.waits);
    ok("cue webhook: main never calls webhook", webhookCalls.length === 0, webhookCalls.length);
    const r2 = await sendWithCtx(envHook, { text: "default channel is main" });
    await drain(r2.waits);
    ok("cue webhook: omitted channel (main) never calls webhook", webhookCalls.length === 0, webhookCalls.length);
  }

  // 3) CUE_WEBHOOK_URL 未設定 → 呼ばれない・送信 201
  {
    webhookCalls = [];
    const r = await sendWithCtx(makeEnv(), { channel: "cue", text: "no webhook url" });
    ok("cue webhook: unset url send → 201", r.status === 201, r.status);
    await drain(r.waits);
    ok("cue webhook: unset url never calls fetch", webhookCalls.length === 0, webhookCalls.length);
  }

  // 4) Webhook が 500 → /api/send は 201 で成功
  {
    webhookCalls = [];
    let seen = 0;
    const origWarn = console.warn;
    console.warn = () => { seen++; };
    let r;
    try {
      webhookHandler = async () => new Response("boom", { status: 500 });
      r = await sendWithCtx(envHook, { channel: "cue", text: "hook 500" });
      await drain(r.waits);
    } finally { console.warn = origWarn; }
    ok("cue webhook: 500 still returns 201", r.status === 201, r.status);
    ok("cue webhook: 500 attempted once", webhookCalls.length === 1, webhookCalls.length);
    ok("cue webhook: 500 logged a warning", seen >= 1, seen);
  }

  // 5) Webhook が例外（ネットワーク障害など）→ /api/send は 201 のまま
  {
    webhookCalls = [];
    const origWarn = console.warn;
    console.warn = () => {};
    let r;
    try {
      webhookHandler = async () => { throw new TypeError("fetch failed"); };
      r = await sendWithCtx(envHook, { channel: "cue", text: "hook throws" });
      await drain(r.waits);
    } finally { console.warn = origWarn; }
    ok("cue webhook: exception still returns 201", r.status === 201, r.status);
    ok("cue webhook: exception attempted once", webhookCalls.length === 1, webhookCalls.length);
  }

  // 6) http:// など非 https・不正 URL は拒否（送信しない）・送信は 201
  {
    webhookCalls = [];
    webhookHandler = async () => new Response("ok", { status: 200 });
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      for (const [label, badUrl] of [
        ["http", "http://cue-webhook.test/api/webhook/test-trigger"],
        ["ftp", "ftp://cue-webhook.test/x"],
        ["garbage", "not a url"],
      ]) {
        const r = await sendWithCtx(makeEnv({ CUE_WEBHOOK_URL: badUrl }), { channel: "cue", text: `bad url ${label}` });
        await drain(r.waits);
        ok(`cue webhook: ${label} url send → 201`, r.status === 201, r.status);
      }
    } finally { console.warn = origWarn; }
    ok("cue webhook: non-https/invalid urls never called fetch", webhookCalls.length === 0, webhookCalls.length);
  }

  // 7) 非同期（レスポンスは Webhook の完了を待たない）
  {
    webhookCalls = [];
    let release = () => {};
    webhookHandler = () => new Promise((resolve) => { release = () => resolve(new Response("ok", { status: 200 })); });
    const r = await sendWithCtx(envHook, { channel: "cue", text: "non blocking" });
    ok("cue webhook: response returns while webhook is still pending", r.status === 201 && webhookCalls.length === 1, { status: r.status, calls: webhookCalls.length });
    release();
    await drain(r.waits);
  }

  // 8) 失敗時のログに URL を出さない
  {
    const logs = [];
    webhookCalls = [];
    const origWarn = console.warn;
    console.warn = (...args) => { logs.push(args.map(String).join(" ")); };
    let r;
    try {
      webhookHandler = async () => { throw new TypeError("fetch failed: https://cue-webhook.test/secret-token"); };
      r = await sendWithCtx(envHook, { channel: "cue", text: "log check" });
      await drain(r.waits);
    } finally { console.warn = origWarn; }
    const logged = logs.join("\n");
    ok("cue webhook: failure logged a warning", r.status === 201 && logs.length >= 1, { status: r.status, logs });
    ok("cue webhook: warning log contains no URL", !logged.includes("cue-webhook.test") && !logged.includes("https://") && !logged.includes("http://"), logged);
  }

  webhookCalls = [];
  webhookHandler = async () => new Response("ok", { status: 200 });
}

// ---------- 移行 SQL（migrations/002_channels.sql）: 旧 DB に安全に channel を足せる ----------
{
  const migrationSql = await readFile(new URL("./migrations/002_channels.sql", import.meta.url), "utf8");
  const oldDb = new SqliteD1();
  // 旧スキーマ（channel 列・channel_status なし）
  oldDb.exec(`
    CREATE TABLE messages (
      id TEXT PRIMARY KEY NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'agent')),
      text TEXT NOT NULL,
      sender_email TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('pending', 'replied', 'sent')),
      reply_to TEXT,
      created_at INTEGER NOT NULL,
      delivered_at INTEGER,
      replied_at INTEGER
    );
    CREATE INDEX idx_messages_created_at ON messages(created_at);
    CREATE INDEX idx_messages_role_status ON messages(role, status);
    CREATE TABLE reactions (message_id TEXT NOT NULL, actor TEXT NOT NULL, emoji TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (message_id, actor, emoji));
    CREATE TABLE attachments (id TEXT PRIMARY KEY NOT NULL, message_id TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE agent_status (id INTEGER PRIMARY KEY CHECK (id = 1), state TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL);
    INSERT INTO messages (id, role, text, sender_email, status, created_at) VALUES ('old-1', 'user', '移行前のメッセージ', '${ALLOWED_A}', 'pending', 1700000000000);
    INSERT INTO messages (id, role, text, sender_email, status, created_at) VALUES ('old-2', 'agent', '移行前の返信', '', 'sent', 1700000000001);
    INSERT INTO agent_status (id, state, text, updated_at) VALUES (1, 'working', '移行前のステータス', 1700000000002);
  `);
  oldDb.exec(migrationSql);

  const oldRow = oldDb.raw.prepare("SELECT channel FROM messages WHERE id = 'old-1'").get();
  ok("migration: existing user message becomes channel=main", oldRow && oldRow.channel === "main", oldRow);
  const oldAgentRow = oldDb.raw.prepare("SELECT channel FROM messages WHERE id = 'old-2'").get();
  ok("migration: existing agent message becomes channel=main", oldAgentRow && oldAgentRow.channel === "main", oldAgentRow);
  oldDb.raw.prepare("INSERT INTO messages (id, role, text, sender_email, status, created_at) VALUES ('def-1', 'user', '既定値', '', 'pending', 1)").run();
  ok("migration: default channel stays main after migration", oldDb.raw.prepare("SELECT channel FROM messages WHERE id = 'def-1'").get().channel === "main");
  oldDb.raw.prepare("INSERT INTO messages (id, channel, role, text, sender_email, status, created_at) VALUES ('cue-1', 'cue', 'user', 'cue', '', 'pending', 2)").run();
  ok("migration: new cue rows can be inserted", oldDb.raw.prepare("SELECT channel FROM messages WHERE id = 'cue-1'").get().channel === "cue");
  const st = oldDb.raw.prepare("SELECT channel, state, text, updated_at FROM channel_status").all();
  ok("migration: agent_status row is carried over to channel_status main", st.length === 1 && st[0].channel === "main" && st[0].state === "working" && st[0].text === "移行前のステータス" && st[0].updated_at === 1700000000002, st);
  const idxs = oldDb.raw.prepare("PRAGMA index_list(messages)").all().map((r) => r.name);
  ok("migration: channel indexes exist", idxs.includes("idx_messages_channel_created") && idxs.includes("idx_messages_channel_status"), idxs);
  const stillAgentStatus = oldDb.raw.prepare("SELECT COUNT(*) AS n FROM agent_status").get();
  ok("migration: legacy agent_status table is preserved", Number(stillAgentStatus.n) === 1, stillAgentStatus);
  // 二重適用は duplicate column で止まる（誤って 2 回流しても壊れない）
  let reapplied = false;
  try { oldDb.exec(migrationSql); } catch { reapplied = true; }
  ok("migration: second run fails cleanly on duplicate column", reapplied);

  // 移行後の DB を Worker に渡すと、既存メッセージが main に見え、cue は空に見える
  const envMigrated = makeEnv({ DB: oldDb });
  const migratedRes = await worker.fetch(
    new Request("https://pickle-bridge.sk-hub.jp/api/agent/pending", { headers: { Authorization: `Bearer ${CUE_TOKEN}` } }), envMigrated
  );
  const migratedData = await migratedRes.json();
  ok("migration: worker with migrated DB — cue pending sees only cue row", migratedRes.status === 200 && migratedData.messages.length === 1 && migratedData.messages[0].id === "cue-1", migratedData.messages);
  const migratedMain = await worker.fetch(
    new Request("https://pickle-bridge.sk-hub.jp/api/agent/pending", { headers: { Authorization: `Bearer ${AGENT_TOKEN}` } }), envMigrated
  );
  const migratedMainData = await migratedMain.json();
  ok("migration: worker with migrated DB — main pending sees old + default rows", migratedMainData.messages.length === 2 && migratedMainData.messages[0].id === "def-1" && migratedMainData.messages[1].id === "old-1", migratedMainData.messages);
}

// ---------- dual verify（Step 2）: 新 Auth の ES256 トークン ----------
{
  const authEnv = makeEnv({ AUTH_SIGNING_JWK: JSON.stringify(authSigningJwk), AUTH_JWKS_URL });
  const callAuth = async (method, path, { token, origin = ORIGIN_OK, body } = {}) => {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (origin) headers.Origin = origin;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await worker.fetch(new Request("https://pickle-bridge.sk-hub.jp" + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body)
    }), authEnv);
    let data = null;
    try { data = await res.json(); } catch { /* 204 など */ }
    return { status: res.status, data };
  };
  const assertResult = (res, status, err, name) => ok(`ES256 ${name}: ${status} ${err}`, res.status === status && res.data && res.data.error === err, { got: res.status, body: res.data });
  // 新 Auth の Google ログイン（メール確認済み・許可メール）→ Firebase の Google ログインと同じように通る
  const esGood = await authTok();
  statusIs("ES256: GET /api/messages → 200", await callAuth("GET", "/api/messages", { token: esGood }), 200);
  {
    const sent = await callAuth("POST", "/api/send", { token: esGood, body: { channel: "main", text: "新 Auth の ES256 トークンから送信" } });
    statusIs("ES256: POST /api/send → 201", sent, 201);
    const row = await db.prepare("SELECT sender_email FROM messages WHERE id = ?").bind(sent.data.message.id).first();
    ok("ES256: sender_email is the token email", row && row.sender_email === ALLOWED_A, row && row.sender_email);
  }
  statusIs("ES256: 大文字混じりでも小文字に正規化して許可（b1230）", await callAuth("GET", "/api/messages", { token: await authTok({ email: "B1230@js.kuas.ac.jp" }) }), 200);
  // Google 以外のログインは 403 google-only（SK Hub ID・GitHub）・メール未確認は 403 email-not-verified・許可外メールは 403 not-allowed
  for (const [name, over, err] of [
    ["hub_id", { login_provider: "hub_id", google: false }, "google-only"],
    ["github", { login_provider: "github", google: false }, "google-only"],
    ["unverified", { email_verified: false, google: false }, "email-not-verified"],
    ["not-allowed", { email: "someone@gmail.com" }, "not-allowed"]
  ]) {
    const r = await callAuth("GET", "/api/messages", { token: await authTok(over) });
    assertResult(r, 403, err, name);
    const s = await callAuth("POST", "/api/send", { token: await authTok(over), body: { text: "x" } });
    assertResult(s, 403, err, name + " send");
  }
  // 匿名・0F8・unknown の login_provider は verifyAnyToken が受け付けない（401 invalid-token）
  for (const lp of ["anonymous", "of8", "unknown"]) {
    const r = await callAuth("GET", "/api/messages", { token: await authTok({ login_provider: lp, google: false }) });
    assertResult(r, 401, "invalid-token", lp);
  }
  // 不正な ES256 トークン（改ざん・期限切れ・別鍵・aud 違い・refresh 用・alg none）は 401 invalid-token
  const [h, b, sat] = esGood.split(".");
  const tampered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(b, "base64url").toString()), email: ALLOWED_B })).toString("base64url");
  const otherKey = { AUTH_SIGNING_JWK: JSON.stringify({ ...crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" }), kid: "auth-kid-1", alg: "ES256", use: "sig" }) };
  for (const [name, bad] of [
    ["tampered", `${h}.${tampered}.${sat}`],
    ["expired", await authTok({ iat: nowAuthSec - 3600, exp: nowAuthSec - 1 })],
    ["wrong key", await signAuthJwt(otherKey, authPayload())],
    ["wrong aud", await authTok({ aud: "other" })],
    ["refresh", await authTok({ token_use: "refresh" })],
    ["alg none", `${b64url({ alg: "none", typ: "JWT", kid: "auth-kid-1" })}.${b}.`]
  ]) {
    const r = await callAuth("GET", "/api/messages", { token: bad });
    assertResult(r, 401, "invalid-token", "bad ES256 " + name);
  }
}

console.log(`pickle-bridge worker tests: ${passed} checks passed`);