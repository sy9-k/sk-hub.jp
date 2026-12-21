// ピクくん専用 Web チャットの Worker（https://pickle-bridge.sk-hub.jp/）
//
// フロント（https://admin.sk-hub.jp/ops/）は Firebase Auth（y-filter-systems）の Google ログインで得た ID トークンを
// Authorization: Bearer <ID トークン> で送る。Worker は Firebase の公開鍵（JWKS）で RS256 署名を確かめ、
// aud・iss・有効期限に加えて email_verified === true・firebase.sign_in_provider === "google.com"・
// email が ALLOWED_EMAILS にあることを要求する（未検証・別メール・トークン無しは 401 / 403）。
//
//   ユーザー向け（Firebase ID トークン必須）
//     GET  /api/messages      → 200 { messages: [{ id, role, text, status, replyTo, createdAt, repliedAt }] }（新しい 200 件まで・古い順）
//     POST /api/send          body: { text } → 201 { message }（status は "pending" = 確認待ち）
//   ピクくんの check.sh 向け（Authorization: Bearer <AGENT_API_TOKEN> 必須・定数時間比較）
//     GET  /api/agent/pending → 200 { messages: [{ id, text, email, createdAt, deliveredAt }] }（未返信の user メッセージ・古い順・最大 50 件）
//     POST /api/agent/reply   body: { messageId?: string, text } → 201 { ok, message, repliedIds }
//                               messageId があればその 1 件、無ければ未返信をすべて「返信済み」にして agent の返信を 1 件追加する
//     POST /api/agent/ack     body: { ids: string[] } → 200 { ok, acked }（確認済みの印 delivered_at を入れる。返信はまだ）
//     GET  /health            → 200 { ok: true, service: "pickle-bridge" }
//
// 運用ルール（2026-12-21 本人指示）: Web チャットでの会話・決定事項への返信は /api/agent/reply にだけ返す。
// Pickle アプリ側の通常チャットにはいちいち重複して送らない（アプリ側のターンを起こすときも [silent] にする）。
//
// 設定: wrangler.jsonc の vars（FIREBASE_PROJECT・ALLOWED_EMAILS・ALLOWED_ORIGINS）、D1 バインディング DB、
//       シークレット AGENT_API_TOKEN。トークン・本文・秘密値はログにもレスポンスにも出さない。

const GOOGLE_JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const DEFAULT_ALLOWED_EMAILS = ["sakueinakai2023@gmail.com", "b1230@js.kuas.ac.jp"];
const DEFAULT_ALLOWED_ORIGINS = ["https://admin.sk-hub.jp"];
const MAX_TEXT_LENGTH = 4000;
const MAX_BODY_CHARS = 20000;
const MAX_MESSAGES = 200;
const MAX_PENDING = 50;
const MAX_ACK_IDS = 100;

const enc = new TextEncoder();

function b64urlDecode(part) {
  const pad = part.length % 4 ? "=".repeat(4 - (part.length % 4)) : "";
  const b64 = part.split("-").join("+").split("_").join("/") + pad;
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function b64urlJson(part) {
  return JSON.parse(new TextDecoder().decode(b64urlDecode(part)));
}

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isValidSub(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 128
    && !value.includes("/") && value !== "." && value !== ".." && !/^__.*__$/.test(value);
}

function allowedOrigins(env) {
  if (typeof env.ALLOWED_ORIGINS !== "string") return DEFAULT_ALLOWED_ORIGINS;
  return env.ALLOWED_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean);
}

// ALLOWED_EMAILS が未設定のときだけ既定の 2 件。空文字を明示したときは「誰も許可しない」（fail closed）
function allowedEmails(env) {
  if (typeof env.ALLOWED_EMAILS !== "string") return new Set(DEFAULT_ALLOWED_EMAILS);
  return new Set(env.ALLOWED_EMAILS.split(",").map(normalizeEmail).filter(Boolean));
}

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin",
  };
}

function json(status, body, origin) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (origin) Object.assign(headers, corsHeaders(origin));
  else headers["Vary"] = "Origin";
  return new Response(JSON.stringify(body), { status, headers });
}

function bearer(request) {
  const header = request.headers.get("Authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : "";
}

// ---------- Firebase ID トークンの検証（JWKS。_workers/hub-id と同じ方式） ----------

let jwksCache = { url: "", keys: new Map(), exp: 0 };

async function googleJwks(env, { force = false } = {}) {
  const url = typeof env.JWKS_URL === "string" && env.JWKS_URL ? env.JWKS_URL : GOOGLE_JWKS_URL;
  const nowMs = Date.now();
  if (!force && jwksCache.url === url && jwksCache.exp > nowMs && jwksCache.keys.size) return jwksCache;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error("jwks-" + res.status);
  const data = await res.json();
  const m = /max-age=(\d+)/.exec(res.headers.get("cache-control") || "");
  const ttl = Math.min(Math.max(Number(m ? m[1] : 3600), 60), 24 * 3600);
  const keys = new Map();
  for (const jwk of data.keys || []) {
    if (jwk && typeof jwk.kid === "string" && jwk.kty === "RSA" && jwk.n && jwk.e
      && (!jwk.alg || jwk.alg === "RS256") && (!jwk.use || jwk.use === "sig")) keys.set(jwk.kid, jwk);
  }
  jwksCache = { url, keys, exp: nowMs + ttl * 1000 };
  return jwksCache;
}

// Firebase の ID トークンを確かめる。だめなら null。
//   alg RS256 / kid / 署名 / aud（プロジェクト ID）/ iss（securetoken.google.com/<project>）/ exp・iat / sub（UID）
//   返り値: { uid, email, emailVerified, provider }
async function verifyIdToken(env, token) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  let head, payload;
  try {
    head = b64urlJson(parts[0]);
    payload = b64urlJson(parts[1]);
  } catch {
    return null;
  }
  if (!head || head.alg !== "RS256" || typeof head.kid !== "string" || !head.kid) return null;
  if (head.typ && head.typ !== "JWT") return null;
  if (!payload || typeof payload !== "object") return null;

  let set = await googleJwks(env);
  let jwk = set.keys.get(head.kid);
  if (!jwk) {
    // 鍵が回った直後かもしれないので、1 回だけ取り直す
    set = await googleJwks(env, { force: true });
    jwk = set.keys.get(head.kid);
  }
  if (!jwk) return null;

  let ok = false;
  try {
    const key = await crypto.subtle.importKey(
      "jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]
    );
    ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5", key, b64urlDecode(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`)
    );
  } catch {
    ok = false;
  }
  if (!ok) return null;

  const now = Math.floor(Date.now() / 1000);
  const project = typeof env.FIREBASE_PROJECT === "string" ? env.FIREBASE_PROJECT : "";
  if (!project) return null;
  if (payload.aud !== project) return null;
  if (payload.iss !== `https://securetoken.google.com/${project}`) return null;
  if (typeof payload.exp !== "number" || payload.exp <= now) return null;
  if (typeof payload.iat !== "number" || payload.iat > now + 60) return null;
  const uid = typeof payload.sub === "string" ? payload.sub : "";
  if (!isValidSub(uid)) return null;
  if (payload.user_id && payload.user_id !== uid) return null;

  const fb = payload.firebase && typeof payload.firebase === "object" ? payload.firebase : {};
  return {
    uid,
    email: normalizeEmail(payload.email),
    emailVerified: payload.email_verified === true,
    provider: String(fb.sign_in_provider || ""),
  };
}

// ユーザー向け API の認可。トークン無し・不正署名・期限切れは 401、検証済みでも
// Google 以外のログイン・メール未確認・許可外メールは 403。
async function authorizeUser(request, env, origin) {
  const token = bearer(request);
  if (!token) return { ok: false, response: json(401, { error: "no-token" }, origin) };
  const verified = await verifyIdToken(env, token);
  if (!verified) return { ok: false, response: json(401, { error: "invalid-token" }, origin) };
  if (verified.provider !== "google.com") {
    return { ok: false, response: json(403, { error: "google-only" }, origin) };
  }
  if (!verified.emailVerified) {
    return { ok: false, response: json(403, { error: "email-not-verified" }, origin) };
  }
  if (!allowedEmails(env).has(verified.email)) {
    return { ok: false, response: json(403, { error: "not-allowed" }, origin) };
  }
  return { ok: true, user: { uid: verified.uid, email: verified.email } };
}

// ---------- エージェント向け API の認可（AGENT_API_TOKEN。定数時間比較） ----------

async function sha256Bytes(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

// 長さの違いも漏らさないよう、両方を SHA-256 にしてから全バイトを XOR で比べる
async function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const [ha, hb] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha[i] ^ hb[i];
  return diff === 0;
}

async function authorizeAgent(request, env) {
  const expected = typeof env.AGENT_API_TOKEN === "string" ? env.AGENT_API_TOKEN : "";
  if (!expected) return false; // 未設定は常に拒否
  const token = bearer(request);
  if (!token) return false;
  return constantTimeEqual(token, expected);
}

// ---------- 本文まわり ----------

async function readJson(request) {
  const raw = await request.text();
  if (raw.length > MAX_BODY_CHARS) return { tooLarge: true };
  if (!raw) return {};
  try {
    const data = JSON.parse(raw);
    return data && typeof data === "object" && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

function validateText(value) {
  if (typeof value !== "string") return { ok: false, error: "text-required" };
  const text = value.replace(/\r\n/g, "\n").trim();
  if (!text) return { ok: false, error: "text-required" };
  if (text.length > MAX_TEXT_LENGTH) return { ok: false, error: "text-too-long" };
  return { ok: true, text };
}

function toPublicMessage(row) {
  return {
    id: row.id,
    role: row.role,
    text: row.text,
    status: row.status,
    replyTo: row.reply_to ?? null,
    createdAt: row.created_at,
    repliedAt: row.replied_at ?? null,
  };
}

// ---------- ユーザー向けハンドラ ----------

async function handleMessages(request, env, origin) {
  const auth = await authorizeUser(request, env, origin);
  if (!auth.ok) return auth.response;
  const { results } = await env.DB.prepare(
    "SELECT id, role, text, status, reply_to, created_at, replied_at FROM messages ORDER BY created_at DESC, rowid DESC LIMIT ?"
  ).bind(MAX_MESSAGES).all();
  const messages = (results || []).reverse().map(toPublicMessage);
  return json(200, { messages }, origin);
}

async function handleSend(request, env, origin) {
  const auth = await authorizeUser(request, env, origin);
  if (!auth.ok) return auth.response;
  const body = await readJson(request);
  if (body === null) return json(400, { error: "invalid-json" }, origin);
  if (body.tooLarge) return json(413, { error: "too-large" }, origin);
  const check = validateText(body.text);
  if (!check.ok) return json(400, { error: check.error }, origin);

  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO messages (id, role, text, sender_email, status, created_at) VALUES (?, 'user', ?, ?, 'pending', ?)"
  ).bind(id, check.text, auth.user.email, now).run();
  return json(201, {
    message: { id, role: "user", text: check.text, status: "pending", replyTo: null, createdAt: now, repliedAt: null },
  }, origin);
}

// ---------- エージェント向けハンドラ（CORS ヘッダーは付けない） ----------

async function handleAgentPending(request, env) {
  if (!(await authorizeAgent(request, env))) return json(401, { error: "unauthorized" }, "");
  const { results } = await env.DB.prepare(
    "SELECT id, text, sender_email, created_at, delivered_at FROM messages WHERE role = 'user' AND status = 'pending' ORDER BY created_at ASC, rowid ASC LIMIT ?"
  ).bind(MAX_PENDING).all();
  const messages = (results || []).map((row) => ({
    id: row.id,
    text: row.text,
    email: row.sender_email || "",
    createdAt: row.created_at,
    deliveredAt: row.delivered_at ?? null,
  }));
  return json(200, { messages }, "");
}

async function handleAgentAck(request, env) {
  if (!(await authorizeAgent(request, env))) return json(401, { error: "unauthorized" }, "");
  const body = await readJson(request);
  if (body === null) return json(400, { error: "invalid-json" }, "");
  if (body.tooLarge) return json(413, { error: "too-large" }, "");
  const ids = Array.isArray(body.ids) ? body.ids.filter((v) => typeof v === "string" && v) : [];
  if (!ids.length || ids.length > MAX_ACK_IDS) return json(400, { error: "ids-required" }, "");

  const now = Date.now();
  let acked = 0;
  for (const id of ids) {
    const res = await env.DB.prepare(
      "UPDATE messages SET delivered_at = ? WHERE id = ? AND role = 'user' AND delivered_at IS NULL"
    ).bind(now, id).run();
    acked += Number(res && res.meta && res.meta.changes) || 0;
  }
  return json(200, { ok: true, acked }, "");
}

async function handleAgentReply(request, env) {
  if (!(await authorizeAgent(request, env))) return json(401, { error: "unauthorized" }, "");
  const body = await readJson(request);
  if (body === null) return json(400, { error: "invalid-json" }, "");
  if (body.tooLarge) return json(413, { error: "too-large" }, "");
  const check = validateText(body.text);
  if (!check.ok) return json(400, { error: check.error }, "");

  const now = Date.now();
  let repliedIds = [];
  let replyTo = null;

  if (typeof body.messageId === "string" && body.messageId) {
    const target = await env.DB.prepare("SELECT id, role, status FROM messages WHERE id = ?").bind(body.messageId).first();
    if (!target || target.role !== "user") return json(404, { error: "message-not-found" }, "");
    repliedIds = [body.messageId];
    replyTo = body.messageId;
  } else {
    // messageId が無いときは未返信の user メッセージすべてにまとめて返信したことにする
    const { results } = await env.DB.prepare(
      "SELECT id FROM messages WHERE role = 'user' AND status = 'pending' ORDER BY created_at ASC, rowid ASC"
    ).all();
    repliedIds = (results || []).map((r) => r.id);
    replyTo = repliedIds.length ? repliedIds[repliedIds.length - 1] : null;
  }

  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO messages (id, role, text, sender_email, status, reply_to, created_at) VALUES (?, 'agent', ?, '', 'sent', ?, ?)"
  ).bind(id, check.text, replyTo, now).run();
  for (const mid of repliedIds) {
    await env.DB.prepare(
      "UPDATE messages SET status = 'replied', replied_at = ? WHERE id = ? AND role = 'user' AND status = 'pending'"
    ).bind(now, mid).run();
  }
  return json(201, {
    ok: true,
    message: { id, role: "agent", text: check.text, status: "sent", replyTo, createdAt: now, repliedAt: null },
    repliedIds,
  }, "");
}

// ---------- ルーティング ----------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const origin = request.headers.get("Origin") || "";
    const userApi = path === "/api/messages" || path === "/api/send";

    // Origin があるのに許可外なら断る（CORS ヘッダーも付けない）。Origin なし（curl・サーバー間）はそのまま通す
    if (origin && !allowedOrigins(env).includes(origin)) {
      return json(403, { error: "origin" }, "");
    }
    const corsOrigin = userApi && origin ? origin : "";

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsOrigin ? corsHeaders(corsOrigin) : { Vary: "Origin" } });
    }

    if (path === "/" || path === "/health") {
      if (request.method !== "GET") return json(405, { error: "method" }, corsOrigin);
      return json(200, { ok: true, service: "pickle-bridge" }, corsOrigin);
    }

    const methods = {
      "/api/messages": "GET",
      "/api/send": "POST",
      "/api/agent/pending": "GET",
      "/api/agent/reply": "POST",
      "/api/agent/ack": "POST",
    };
    if (!Object.prototype.hasOwnProperty.call(methods, path)) {
      return json(404, { error: "not-found" }, corsOrigin);
    }
    if (request.method !== methods[path]) return json(405, { error: "method" }, corsOrigin);

    if (env.RATE_LIMIT) {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const { success } = await env.RATE_LIMIT.limit({ key: ip });
      if (!success) return json(429, { error: "rate-limited" }, corsOrigin);
    }

    try {
      if (path === "/api/messages") return await handleMessages(request, env, corsOrigin);
      if (path === "/api/send") return await handleSend(request, env, corsOrigin);
      if (path === "/api/agent/pending") return await handleAgentPending(request, env);
      if (path === "/api/agent/ack") return await handleAgentAck(request, env);
      return await handleAgentReply(request, env);
    } catch (e) {
      // トークン・鍵・本文はログに出さない（エラーの種類だけ）
      console.error("pickle-bridge-failed", String((e && e.message) || e).slice(0, 80));
      return json(500, { error: "server" }, corsOrigin);
    }
  },
};
