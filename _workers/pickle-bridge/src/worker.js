// ピクくん専用 Web チャットの Worker（https://pickle-bridge.sk-hub.jp/）
//
// フロント（https://admin.sk-hub.jp/ops/）は Firebase Auth（y-filter-systems）の Google ログインで得た ID トークンを
// Authorization: Bearer <ID トークン> で送る。Worker は Firebase の公開鍵（JWKS）で RS256 署名を確かめ、
// aud・iss・有効期限に加えて email_verified === true・firebase.sign_in_provider === "google.com"・
// email が ALLOWED_EMAILS にあることを要求する（未検証・別メール・トークン無しは 401 / 403）。
//
//   ユーザー向け（Firebase ID トークン必須・CORS は ALLOWED_ORIGINS の完全一致のみ）
//     GET  /api/messages             → 200 { messages: [...], agentStatus }（新しい 200 件まで・古い順）
//     POST /api/send                 body: { text?, replyTo?|reply_to?, images?: [{ mime, data(base64) }] } → 201 { message }
//     POST /api/react                body: { messageId, emoji } → 200 { ok, added, reactions }（トグル）
//     GET  /api/attachments/:id      → 200 画像バイト（Content-Type は保存時の MIME のみ・nosniff）
//   ピクくんの check.sh 向け（Authorization: Bearer <AGENT_API_TOKEN> 必須・定数時間比較・CORS ヘッダーなし）
//     GET  /api/agent/pending        → 200 { messages: [{ id, text, email, createdAt, deliveredAt, attachments }] }
//     POST /api/agent/reply          body: { messageId?: string, reply_to?: string, text } → 201 { ok, message, repliedIds }
//     POST /api/agent/ack            body: { ids: string[] } → 200 { ok, acked }（確認済み＝既読の印 delivered_at）
//     POST /api/agent/react          body: { messageId, emoji } → 200 { ok, added, reactions }（トグル）
//     POST /api/agent/status         body: { state: "idle" | "working", text? } → 200 { ok, agentStatus }
//     GET  /api/agent/attachments/:id → 200 画像バイト
//     GET  /health                   → 200 { ok: true, service: "pickle-bridge" }
//
// 画面の 3 段階ステータス（user メッセージ）: delivered_at NULL → 送信済み / delivered_at あり・未返信 → 既読 / replied_at あり → 返信済み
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
const MAX_SEND_BODY_CHARS = 2800000; // 画像 2 枚（base64）込みの /api/send の上限
const MAX_MESSAGES = 200;
const MAX_PENDING = 50;
const MAX_ACK_IDS = 100;
const MAX_QUOTE_PREVIEW = 120;
const MAX_STATUS_TEXT = 80;

// リアクション（4 種のみ）・画像（3 種のみ。SVG / HTML 等は一切受け付けない）
const REACTION_EMOJIS = ["👍", "✅", "👀", "🙏"];
const ALLOWED_IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"];
const MAX_ATTACHMENTS = 2;
const MAX_ATTACHMENT_BYTES = 800 * 1024; // 1 枚 800KB まで
const MAX_ATTACHMENT_B64_CHARS = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 4;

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
    "Access-Control-Expose-Headers": "Content-Type, Content-Length",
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

async function readJson(request, maxChars = MAX_BODY_CHARS) {
  const raw = await request.text();
  if (raw.length > maxChars) return { tooLarge: true };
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

// 引用元の 1 行プレビュー（改行・連続空白は 1 つに、長すぎれば末尾を … に）
function oneLine(value, max) {
  const s = String(value ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

// base64（標準・パディングあり）→ バイト列。壊れていれば null
function decodeBase64(data) {
  if (typeof data !== "string" || !data) return null;
  if (data.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
  let raw;
  try {
    raw = atob(data);
  } catch {
    return null;
  }
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

// 先頭バイトが MIME と一致するか（SVG / HTML を image/png 等に偽装して送られたものを弾く）
function matchesImageMagic(bytes, mime) {
  const at = (sig, offset = 0) => sig.every((b, i) => bytes[offset + i] === b);
  if (mime === "image/jpeg") return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === "image/png") return bytes.length >= 8 && at([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (mime === "image/webp") return bytes.length >= 12 && at([0x52, 0x49, 0x46, 0x46]) && at([0x57, 0x45, 0x42, 0x50], 8);
  return false;
}

function validateImages(value) {
  if (value === undefined || value === null) return { ok: true, images: [] };
  if (!Array.isArray(value)) return { ok: false, error: "invalid-images" };
  if (value.length > MAX_ATTACHMENTS) return { ok: false, error: "too-many-images" };
  const out = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false, error: "invalid-images" };
    const mime = typeof item.mime === "string" ? item.mime.trim().toLowerCase() : "";
    // image/jpeg・image/png・image/webp 以外（image/svg+xml・text/html など）はすべて拒否
    if (!ALLOWED_IMAGE_MIMES.includes(mime)) return { ok: false, error: "image-type-not-allowed" };
    if (typeof item.data !== "string" || !item.data) return { ok: false, error: "image-data-required" };
    if (item.data.length > MAX_ATTACHMENT_B64_CHARS) return { ok: false, error: "image-too-large" };
    const bytes = decodeBase64(item.data);
    if (!bytes || !bytes.length) return { ok: false, error: "invalid-image-data" };
    if (bytes.length > MAX_ATTACHMENT_BYTES) return { ok: false, error: "image-too-large" };
    if (!matchesImageMagic(bytes, mime)) return { ok: false, error: "image-content-mismatch" };
    out.push({ mime, bytes, size: bytes.length });
  }
  return { ok: true, images: out };
}

function rowBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (Array.isArray(value)) return Uint8Array.from(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return new Uint8Array(0);
}

function toPublicMessage(row, reactions = [], attachments = []) {
  const quote = row.q_id
    ? { id: row.q_id, role: row.q_role, text: oneLine(row.q_text, MAX_QUOTE_PREVIEW) }
    : null;
  return {
    id: row.id,
    role: row.role,
    text: row.text,
    status: row.status,
    deliveredAt: row.delivered_at ?? null,
    repliedAt: row.replied_at ?? null,
    replyTo: row.reply_to ?? null,
    quote,
    attachments,
    reactions,
    createdAt: row.created_at,
  };
}

async function quoteFor(env, id) {
  if (!id) return null;
  const q = await env.DB.prepare("SELECT id, role, text FROM messages WHERE id = ?").bind(id).first();
  if (!q) return null;
  return { id: q.id, role: q.role, text: oneLine(q.text, MAX_QUOTE_PREVIEW) };
}

// ---------- ユーザー向けハンドラ ----------

async function handleMessages(request, env, origin) {
  const auth = await authorizeUser(request, env, origin);
  if (!auth.ok) return auth.response;
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.role, m.text, m.status, m.reply_to, m.created_at, m.delivered_at, m.replied_at,
            q.id AS q_id, q.role AS q_role, q.text AS q_text
     FROM messages m LEFT JOIN messages q ON q.id = m.reply_to
     ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`
  ).bind(MAX_MESSAGES).all();
  const rows = (results || []).reverse();

  // リアクションと添付（メタデータのみ。画像バイトは /api/attachments/:id で取る）
  const { results: reactionRows } = await env.DB.prepare(
    "SELECT message_id, actor, emoji FROM reactions ORDER BY message_id ASC, actor ASC, emoji ASC"
  ).all();
  const reactionMap = new Map();
  for (const r of reactionRows || []) {
    if (!reactionMap.has(r.message_id)) reactionMap.set(r.message_id, []);
    reactionMap.get(r.message_id).push({ actor: r.actor, emoji: r.emoji });
  }

  const { results: attachmentRows } = await env.DB.prepare(
    "SELECT id, message_id, mime, size FROM attachments ORDER BY created_at ASC, rowid ASC"
  ).all();
  const attachmentMap = new Map();
  for (const a of attachmentRows || []) {
    if (!attachmentMap.has(a.message_id)) attachmentMap.set(a.message_id, []);
    attachmentMap.get(a.message_id).push({ id: a.id, mime: a.mime, size: a.size });
  }

  const statusRow = await env.DB.prepare("SELECT state, text, updated_at FROM agent_status WHERE id = 1").first();
  const agentStatus = statusRow
    ? { state: statusRow.state, text: statusRow.text || "", updatedAt: statusRow.updated_at ?? null }
    : { state: "idle", text: "", updatedAt: null };

  const messages = rows.map((r) => toPublicMessage(r, reactionMap.get(r.id) || [], attachmentMap.get(r.id) || []));
  return json(200, { messages, agentStatus }, origin);
}

async function handleSend(request, env, origin) {
  const auth = await authorizeUser(request, env, origin);
  if (!auth.ok) return auth.response;
  const body = await readJson(request, MAX_SEND_BODY_CHARS);
  if (body === null) return json(400, { error: "invalid-json" }, origin);
  if (body.tooLarge) return json(413, { error: "too-large" }, origin);

  const imageCheck = validateImages(body.images);
  if (!imageCheck.ok) return json(400, { error: imageCheck.error }, origin);
  const images = imageCheck.images;

  // 本文は必須。ただし画像だけのメッセージは本文なし（空）でもよい
  let text = "";
  if (body.text !== undefined && body.text !== null) {
    if (typeof body.text !== "string") return json(400, { error: "text-required" }, origin);
    text = body.text.replace(/\r\n/g, "\n").trim();
  }
  if (!text && !images.length) return json(400, { error: "text-required" }, origin);
  if (text.length > MAX_TEXT_LENGTH) return json(400, { error: "text-too-long" }, origin);

  // 引用（reply_to / replyTo）。存在するメッセージだけを指せる
  const rawReplyTo = typeof body.reply_to === "string" && body.reply_to
    ? body.reply_to
    : (typeof body.replyTo === "string" && body.replyTo ? body.replyTo : "");
  let replyTo = null;
  if (rawReplyTo) {
    const target = await env.DB.prepare("SELECT id FROM messages WHERE id = ?").bind(rawReplyTo).first();
    if (!target) return json(400, { error: "reply-to-not-found" }, origin);
    replyTo = target.id;
  }

  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO messages (id, role, text, sender_email, status, reply_to, created_at) VALUES (?, 'user', ?, ?, 'pending', ?, ?)"
  ).bind(id, text, auth.user.email, replyTo, now).run();

  const attachments = [];
  for (const img of images) {
    const aid = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO attachments (id, message_id, mime, size, data, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).bind(aid, id, img.mime, img.size, img.bytes, now).run();
    attachments.push({ id: aid, mime: img.mime, size: img.size });
  }

  const quote = await quoteFor(env, replyTo);
  return json(201, {
    message: {
      id, role: "user", text, status: "pending",
      deliveredAt: null, repliedAt: null, replyTo, quote, attachments, reactions: [],
      createdAt: now,
    },
  }, origin);
}

// リアクションのトグル（同じ actor が同じ絵文字をもう一度で削除）。そのメッセージのリアクション一覧を返す
async function toggleReaction(env, messageId, actor, emoji) {
  const existing = await env.DB.prepare(
    "SELECT 1 AS x FROM reactions WHERE message_id = ? AND actor = ? AND emoji = ?"
  ).bind(messageId, actor, emoji).first();
  let added;
  if (existing) {
    await env.DB.prepare(
      "DELETE FROM reactions WHERE message_id = ? AND actor = ? AND emoji = ?"
    ).bind(messageId, actor, emoji).run();
    added = false;
  } else {
    await env.DB.prepare(
      "INSERT INTO reactions (message_id, actor, emoji, created_at) VALUES (?, ?, ?, ?)"
    ).bind(messageId, actor, emoji, Date.now()).run();
    added = true;
  }
  const { results } = await env.DB.prepare(
    "SELECT actor, emoji FROM reactions WHERE message_id = ? ORDER BY actor ASC, emoji ASC"
  ).bind(messageId).all();
  return { added, reactions: (results || []).map((r) => ({ actor: r.actor, emoji: r.emoji })) };
}

async function reactCore(request, env, corsOrigin, actor) {
  const body = await readJson(request);
  if (body === null) return json(400, { error: "invalid-json" }, corsOrigin);
  if (body.tooLarge) return json(413, { error: "too-large" }, corsOrigin);
  const messageId = typeof body.messageId === "string" ? body.messageId : "";
  const emoji = typeof body.emoji === "string" ? body.emoji : "";
  if (!messageId) return json(400, { error: "message-id-required" }, corsOrigin);
  if (!REACTION_EMOJIS.includes(emoji)) return json(400, { error: "emoji-not-allowed" }, corsOrigin);
  const target = await env.DB.prepare("SELECT id FROM messages WHERE id = ?").bind(messageId).first();
  if (!target) return json(404, { error: "message-not-found" }, corsOrigin);
  const { added, reactions } = await toggleReaction(env, messageId, actor, emoji);
  return json(200, { ok: true, messageId, actor, emoji, added, reactions }, corsOrigin);
}

async function handleReact(request, env, origin) {
  const auth = await authorizeUser(request, env, origin);
  if (!auth.ok) return auth.response;
  return reactCore(request, env, origin, "user");
}

async function handleAttachment(request, env, origin, id, { agent = false } = {}) {
  if (agent) {
    if (!(await authorizeAgent(request, env))) return json(401, { error: "unauthorized" }, "");
  } else {
    const auth = await authorizeUser(request, env, origin);
    if (!auth.ok) return auth.response;
  }
  if (!id || id.length > 64) return json(404, { error: "not-found" }, origin);
  const row = await env.DB.prepare("SELECT mime, size, data FROM attachments WHERE id = ?").bind(id).first();
  if (!row) return json(404, { error: "not-found" }, origin);
  // 保存時に検証済みだが、念のため許可 MIME 以外は返さない
  const mime = ALLOWED_IMAGE_MIMES.includes(row.mime) ? row.mime : "";
  if (!mime) return json(404, { error: "not-found" }, origin);
  const bytes = rowBytes(row.data);
  const headers = {
    "Content-Type": mime,
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": "inline",
    "Vary": "Origin",
  };
  if (origin) Object.assign(headers, corsHeaders(origin));
  return new Response(bytes, { status: 200, headers });
}

// ---------- エージェント向けハンドラ（CORS ヘッダーは付けない） ----------

async function handleAgentPending(request, env) {
  if (!(await authorizeAgent(request, env))) return json(401, { error: "unauthorized" }, "");
  const { results } = await env.DB.prepare(
    "SELECT id, text, sender_email, created_at, delivered_at FROM messages WHERE role = 'user' AND status = 'pending' ORDER BY created_at ASC, rowid ASC LIMIT ?"
  ).bind(MAX_PENDING).all();
  const rows = results || [];
  const { results: attachmentRows } = await env.DB.prepare(
    "SELECT id, message_id, mime, size FROM attachments ORDER BY created_at ASC, rowid ASC"
  ).all();
  const attachmentMap = new Map();
  for (const a of attachmentRows || []) {
    if (!attachmentMap.has(a.message_id)) attachmentMap.set(a.message_id, []);
    attachmentMap.get(a.message_id).push({ id: a.id, mime: a.mime, size: a.size });
  }
  const messages = rows.map((row) => ({
    id: row.id,
    text: row.text,
    email: row.sender_email || "",
    createdAt: row.created_at,
    deliveredAt: row.delivered_at ?? null,
    attachments: attachmentMap.get(row.id) || [],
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

  // 引用先を明示されたとき（reply_to / replyTo）は、そのメッセージを引用元にする
  const explicitReplyTo = typeof body.reply_to === "string" && body.reply_to
    ? body.reply_to
    : (typeof body.replyTo === "string" && body.replyTo ? body.replyTo : "");
  if (explicitReplyTo) {
    const qt = await env.DB.prepare("SELECT id FROM messages WHERE id = ?").bind(explicitReplyTo).first();
    if (!qt) return json(400, { error: "reply-to-not-found" }, "");
    replyTo = qt.id;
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

  const quote = await quoteFor(env, replyTo);
  return json(201, {
    ok: true,
    message: {
      id, role: "agent", text: check.text, status: "sent",
      deliveredAt: null, repliedAt: null, replyTo, quote, attachments: [], reactions: [],
      createdAt: now,
    },
    repliedIds,
  }, "");
}

async function handleAgentReact(request, env) {
  if (!(await authorizeAgent(request, env))) return json(401, { error: "unauthorized" }, "");
  return reactCore(request, env, "", "agent");
}

async function handleAgentStatus(request, env) {
  if (!(await authorizeAgent(request, env))) return json(401, { error: "unauthorized" }, "");
  const body = await readJson(request);
  if (body === null) return json(400, { error: "invalid-json" }, "");
  if (body.tooLarge) return json(413, { error: "too-large" }, "");
  const state = body.state;
  if (state !== "idle" && state !== "working") return json(400, { error: "state-invalid" }, "");
  let text = "";
  if (body.text !== undefined && body.text !== null) {
    if (typeof body.text !== "string") return json(400, { error: "text-invalid" }, "");
    text = body.text.replace(/\r\n/g, "\n").trim();
    if (text.length > MAX_STATUS_TEXT) return json(400, { error: "text-too-long" }, "");
  }
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO agent_status (id, state, text, updated_at) VALUES (1, ?, ?, ?) " +
    "ON CONFLICT(id) DO UPDATE SET state = excluded.state, text = excluded.text, updated_at = excluded.updated_at"
  ).bind(state, text, now).run();
  return json(200, { ok: true, agentStatus: { state, text, updatedAt: now } }, "");
}

// ---------- ルーティング ----------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const origin = request.headers.get("Origin") || "";
    const attachmentMatch = /^\/api\/attachments\/([^/]+)$/.exec(path);
    const agentAttachmentMatch = /^\/api\/agent\/attachments\/([^/]+)$/.exec(path);
    const userApi = path === "/api/messages" || path === "/api/send" || path === "/api/react" || !!attachmentMatch;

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
      "/api/react": "POST",
      "/api/agent/pending": "GET",
      "/api/agent/reply": "POST",
      "/api/agent/ack": "POST",
      "/api/agent/react": "POST",
      "/api/agent/status": "POST",
    };

    let route = "";
    if (attachmentMatch) {
      if (request.method !== "GET") return json(405, { error: "method" }, corsOrigin);
      route = "attachment";
    } else if (agentAttachmentMatch) {
      if (request.method !== "GET") return json(405, { error: "method" }, corsOrigin);
      route = "agent-attachment";
    } else if (Object.prototype.hasOwnProperty.call(methods, path)) {
      if (request.method !== methods[path]) return json(405, { error: "method" }, corsOrigin);
      route = path;
    } else {
      return json(404, { error: "not-found" }, corsOrigin);
    }

    if (env.RATE_LIMIT) {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const { success } = await env.RATE_LIMIT.limit({ key: ip });
      if (!success) return json(429, { error: "rate-limited" }, corsOrigin);
    }

    const decodeId = (m) => {
      try {
        return decodeURIComponent(m[1]);
      } catch {
        return "";
      }
    };

    try {
      if (route === "attachment") {
        return await handleAttachment(request, env, corsOrigin, decodeId(attachmentMatch), { agent: false });
      }
      if (route === "agent-attachment") {
        return await handleAttachment(request, env, "", decodeId(agentAttachmentMatch), { agent: true });
      }
      if (route === "/api/messages") return await handleMessages(request, env, corsOrigin);
      if (route === "/api/send") return await handleSend(request, env, corsOrigin);
      if (route === "/api/react") return await handleReact(request, env, corsOrigin);
      if (route === "/api/agent/pending") return await handleAgentPending(request, env);
      if (route === "/api/agent/ack") return await handleAgentAck(request, env);
      if (route === "/api/agent/react") return await handleAgentReact(request, env);
      if (route === "/api/agent/status") return await handleAgentStatus(request, env);
      return await handleAgentReply(request, env);
    } catch (e) {
      // トークン・鍵・本文はログに出さない（エラーの種類だけ）
      console.error("pickle-bridge-failed", String((e && e.message) || e).slice(0, 80));
      return json(500, { error: "server" }, corsOrigin);
    }
  },
};
