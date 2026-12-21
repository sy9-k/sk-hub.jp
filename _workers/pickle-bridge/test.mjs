// node _workers/pickle-bridge/test.mjs
//   ローカルの D1 シム（node:sqlite のインメモリ）とテスト用の使い捨て RSA 鍵だけで、Worker の振る舞いを確かめる。
//   外部通信・本番環境・実在の秘密値は一切使わない。Node 22（node:sqlite）で動かす。
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import crypto from "node:crypto";
import worker from "./src/worker.js";

// ---------- テスト用の使い捨て RSA 鍵（このプロセスのなかだけ。実在の鍵ではない） ----------
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const { privateKey: otherPrivateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
Object.assign(jwk, { kid: "test-kid-1", alg: "RS256", use: "sig" });
const JWKS_URL = "https://jwks.test/securetoken/keys";

const ALLOWED_A = "sakueinakai2023@gmail.com";
const ALLOWED_B = "b1230@js.kuas.ac.jp";
const AGENT_TOKEN = "test-only-agent-token-0123456789abcdef0123456789abcdef"; // ダミー（32 文字超）
const EXPECTED_AUD = "y-filter-systems";
const EXPECTED_ISS = "https://securetoken.google.com/y-filter-systems";
const ORIGIN_OK = "https://admin.sk-hub.jp";
const ORIGIN_OLD = "https://sk-hub.jp"; // 移動前のフロントの Origin（今は許可しない）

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

// JWKS の取得だけを差し替える（外部通信なし）
globalThis.fetch = async (input) => {
  const url = typeof input === "string" ? input : input.url;
  if (url === JWKS_URL) {
    return new Response(JSON.stringify({ keys: [jwk] }), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" },
    });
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
  statusIs("send oversized body → 413", await call("POST", "/api/send", { token: goodA, body: { text: "x".repeat(21000) } }), 413);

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

console.log(`pickle-bridge worker tests: ${passed} checks passed`);
