// ピクくん専用 Web チャットの Worker（https://pickle-bridge.sk-hub.jp/）
//
// フロント（https://admin.sk-hub.jp/ops/）は新 Auth（auth.sk-hub.jp）の Google ログインで得たアクセストークン
// （Phase 6 PR 6-14-B）を Authorization: Bearer <アクセストークン> で送る（移行中の Firebase ID トークンも下の dual verify で受ける）。
// Worker は Firebase の公開鍵（JWKS）で RS256 署名を確かめ、
// aud・iss・有効期限に加えて email_verified === true・firebase.sign_in_provider === "google.com"・
// email が ALLOWED_EMAILS にあることを要求する（未検証・別メール・トークン無しは 401 / 403）。
//
// 会話チャンネル（完全分離）:
//   main … 表示名「ピクル (SK Hub)」。既定（channel 省略時・既存メッセージ）。Bearer は AGENT_API_TOKEN 専用。
//   cue  … 表示名「Awe (SK Hub)」（bot 名 Awe＋アプリ名 SK Hub）。Bearer は CUE_API_TOKEN 専用（未設定なら cue のエージェント API はすべて 401）。
//   ※ 表示名は下の BOT_NAMES / APP_LABEL の 1 箇所で変えられる（チャンネル ID は main / cue のまま）。
//   ※ エージェント API のチャンネルは Bearer トークンだけで決まる。ボディやクエリの channel 指定は無視する。
//   ※ 別チャンネルのメッセージ id を指定した ack / reply / react / attachment GET は 404（何も起きない）。
//
//   ユーザー向け（新 Auth のアクセストークン／Firebase ID トークン必須・CORS は ALLOWED_ORIGINS の完全一致のみ）
//     GET  /api/messages?channel=main|cue → 200 { messages, agentStatus, channel, channels: [{ id, label, pendingCount }] }
//     POST /api/send                 body: { channel?, text?, replyTo?|reply_to?, images?: [{ mime, data(base64) }] } → 201 { message }
//     POST /api/react                body: { channel?, messageId, emoji } → 200 { ok, added, reactions }（トグル）
//     GET  /api/attachments/:id?channel= → 200 画像バイト（Content-Type は保存時の MIME のみ・nosniff）
//   エージェント向け（Authorization: Bearer <AGENT_API_TOKEN | CUE_API_TOKEN> 必須・定数時間比較・CORS ヘッダーなし）
//     GET  /api/agent/pending        → 200 { messages: [{ id, text, email, createdAt, deliveredAt, attachments }] }（トークンのチャンネルだけ）
//     POST /api/agent/reply          body: { messageId?: string, reply_to?: string, text?, images?: [{ mime, data(base64) }] } → 201 { ok, message, repliedIds }
//     POST /api/agent/ack            body: { ids: string[] } → 200 { ok, acked }（確認済み＝既読の印 delivered_at）
//     POST /api/agent/react          body: { messageId, emoji } → 200 { ok, added, reactions }（トグル）
//     POST /api/agent/status         body: { state: "idle" | "working", text? } → 200 { ok, agentStatus }（トークンのチャンネルだけ更新）
//     GET  /api/agent/attachments/:id → 200 画像バイト（トークンのチャンネルの添付だけ）
//     GET  /health                   → 200 { ok: true, service: "pickle-bridge" }
//
// 画面の 3 段階ステータス（user メッセージ）: delivered_at NULL → 送信済み / delivered_at あり・未返信 → 既読 / replied_at あり → 返信済み
//
// 運用ルール（2026-12-21 本人指示）: Web チャットでの会話・決定事項への返信は /api/agent/reply にだけ返す。
// Pickle アプリ側の通常チャットにはいちいち重複して送らない（アプリ側のターンを起こすときも [silent] にする）。
//
// 設定: wrangler.jsonc の vars（FIREBASE_PROJECT・ALLOWED_EMAILS・ALLOWED_ORIGINS）、D1 バインディング DB、
//       シークレット AGENT_API_TOKEN（main 専用）・CUE_API_TOKEN（cue 専用）・CUE_WEBHOOK_URL（cue 投稿の受信用 Webhook。
//       受け口に追加認証が無く URL 自体が秘密値なので、vars・コード・ログ・レスポンスには絶対に書かない）。
//       トークン・本文・秘密値はログにもレスポンスにも出さない。
//
// cue Webhook 通知: POST /api/send で保存できた user メッセージが channel === "cue" かつ CUE_WEBHOOK_URL があるときだけ、
//   ctx.waitUntil で非同期に POST（Content-Type: application/json のみ・Authorization なし・本文 { channel: "cue", messageId }）。
//   失敗・タイムアウトしても送信レスポンスは 201 のまま。https 以外の URL には送らない。main では絶対に呼ばない。
//
// dual verify（Step 2）: Authorization が新 Auth（auth.sk-hub.jp）の ES256 アクセストークンなら
//   _workers/auth/src/verify.js の verifyAnyToken で確かめる（Google 限定・メール確認済み・許可メールは
//   loginProvider === "google" && emailVerified && allowedEmails で同じ意味に判定する。claims.sso は見ない）。
//   Firebase の ID トークン（RS256）は今までどおり verifyIdToken で確かめる。

import { verifyAnyToken, peekHeader } from "../../auth/src/verify.js";

const GOOGLE_JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const CHANNELS = ["main", "cue"];
// 表示名は「bot 名 (アプリ名)」。名前を变えるときはここの BOT_NAMES / APP_LABEL だけを触る
const BOT_NAMES = { main: "ピクル", cue: "Awe" };
const APP_LABEL = "SK Hub";
const CHANNEL_LABELS = {
  main: `${BOT_NAMES.main} (${APP_LABEL})`,
  cue: `${BOT_NAMES.cue} (${APP_LABEL})`,
};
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
const CUE_WEBHOOK_TIMEOUT_MS = 5000;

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

const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};
function withSecurityHeaders(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
  return out;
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
//   dual verify: 新 Auth の ES256 トークンは verifyAnyToken（loginProvider === "google" か）、
//   Firebase の ID トークン（RS256）は今までどおり verifyIdToken（provider === "google.com" か）
async function authorizeUser(request, env, origin) {
  const token = bearer(request);
  if (!token) return { ok: false, response: json(401, { error: "no-token" }, origin) };
  const head = peekHeader(token);
  let verified;
  if (head && head.alg === "ES256") {
    const p = await verifyAnyToken(env, token);
    if (!p) return { ok: false, response: json(401, { error: "invalid-token" }, origin) };
    verified = {
      uid: p.uid,
      email: p.email,
      emailVerified: p.emailVerified === true,
      isGoogle: p.loginProvider === "google"
    };
  } else {
    const v = await verifyIdToken(env, token);
    if (!v) return { ok: false, response: json(401, { error: "invalid-token" }, origin) };
    verified = { uid: v.uid, email: v.email, emailVerified: v.emailVerified === true, isGoogle: v.provider === "google.com" };
  }
  if (!verified.isGoogle) {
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

// エージェント API の認可。トークンからチャンネルを一意に決める（合わなければ null）。
//   AGENT_API_TOKEN → main 専用 / CUE_API_TOKEN → cue 専用（未設定の側は常に不許可）
//   どちらにも一致しない・両方に一致（設定ミス）は null（拒否）。
async function authorizeAgent(request, env) {
  const token = bearer(request);
  if (!token) return null;
  const mainToken = typeof env.AGENT_API_TOKEN === "string" ? env.AGENT_API_TOKEN : "";
  const cueToken = typeof env.CUE_API_TOKEN === "string" ? env.CUE_API_TOKEN : "";
  const isMain = mainToken ? await constantTimeEqual(token, mainToken) : false;
  const isCue = cueToken ? await constantTimeEqual(token, cueToken) : false;
  if (isMain && !isCue) return "main";
  if (isCue && !isMain) return "cue";
  return null;
}

// クエリ・ボディの channel を読む（undefined / null / "" は既定の main）。不正値は null。
function parseChannel(value) {
  if (value === undefined || value === null || value === "") return "main";
  if (typeof value !== "string") return null;
  return CHANNELS.includes(value) ? value : null;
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

// 本文と画像の検証（/api/send と /api/agent/reply で共通）
//   本文は必須。ただし画像だけのメッセージは本文なし（空）でもよい
function validateMessageContent(body) {
  const imageCheck = validateImages(body.images);
  if (!imageCheck.ok) return imageCheck;
  const images = imageCheck.images;
  let text = "";
  if (body.text !== undefined && body.text !== null) {
    if (typeof body.text !== "string") return { ok: false, error: "text-required" };
    text = body.text.replace(/\r\n/g, "\n").trim();
  }
  if (!text && !images.length) return { ok: false, error: "text-required" };
  if (text.length > MAX_TEXT_LENGTH) return { ok: false, error: "text-too-long" };
  return { ok: true, text, images };
}

// 検証済みの画像を D1 attachments に保存し、公開用メタデータを返す
async function insertAttachments(env, messageId, images, now) {
  const attachments = [];
  for (const img of images) {
    const aid = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO attachments (id, message_id, mime, size, data, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).bind(aid, messageId, img.mime, img.size, img.bytes, now).run();
    attachments.push({ id: aid, mime: img.mime, size: img.size });
  }
  return attachments;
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

async function quoteFor(env, id, channel) {
  if (!id) return null;
  const q = await env.DB.prepare("SELECT id, role, text FROM messages WHERE id = ? AND channel = ?").bind(id, channel).first();
  if (!q) return null;
  return { id: q.id, role: q.role, text: oneLine(q.text, MAX_QUOTE_PREVIEW) };
}

// ---------- ユーザー向けハンドラ ----------

async function handleMessages(request, env, origin) {
  const auth = await authorizeUser(request, env, origin);
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const channel = parseChannel(url.searchParams.get("channel"));
  if (!channel) return json(400, { error: "channel-invalid" }, origin);

  const { results } = await env.DB.prepare(
    `SELECT m.id, m.role, m.text, m.status, m.reply_to, m.created_at, m.delivered_at, m.replied_at,
            q.id AS q_id, q.role AS q_role, q.text AS q_text
     FROM messages m LEFT JOIN messages q ON q.id = m.reply_to AND q.channel = m.channel
     WHERE m.channel = ?
     ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`
  ).bind(channel, MAX_MESSAGES).all();
  const rows = (results || []).reverse();

  // リアクションと添付（メタデータのみ。画像バイトは /api/attachments/:id で取る）
  const { results: reactionRows } = await env.DB.prepare(
    "SELECT r.message_id, r.actor, r.emoji FROM reactions r JOIN messages m ON m.id = r.message_id " +
    "WHERE m.channel = ? ORDER BY r.message_id ASC, r.actor ASC, r.emoji ASC"
  ).bind(channel).all();
  const reactionMap = new Map();
  for (const r of reactionRows || []) {
    if (!reactionMap.has(r.message_id)) reactionMap.set(r.message_id, []);
    reactionMap.get(r.message_id).push({ actor: r.actor, emoji: r.emoji });
  }

  const { results: attachmentRows } = await env.DB.prepare(
    "SELECT a.id, a.message_id, a.mime, a.size FROM attachments a JOIN messages m ON m.id = a.message_id " +
    "WHERE m.channel = ? ORDER BY a.created_at ASC, a.rowid ASC"
  ).bind(channel).all();
  const attachmentMap = new Map();
  for (const a of attachmentRows || []) {
    if (!attachmentMap.has(a.message_id)) attachmentMap.set(a.message_id, []);
    attachmentMap.get(a.message_id).push({ id: a.id, mime: a.mime, size: a.size });
  }

  const statusRow = await env.DB.prepare("SELECT state, text, updated_at FROM channel_status WHERE channel = ?").bind(channel).first();
  const agentStatus = statusRow
    ? { state: statusRow.state, text: statusRow.text || "", updatedAt: statusRow.updated_at ?? null }
    : { state: "idle", text: "", updatedAt: null };

  // タブに出す未返信件数（チャンネルごと）
  const { results: countRows } = await env.DB.prepare(
    "SELECT channel, COUNT(*) AS n FROM messages WHERE role = 'user' AND status = 'pending' GROUP BY channel"
  ).all();
  const counts = new Map((countRows || []).map((r) => [r.channel, Number(r.n) || 0]));
  const channels = CHANNELS.map((id) => ({ id, label: CHANNEL_LABELS[id], pendingCount: counts.get(id) || 0 }));

  const messages = rows.map((r) => toPublicMessage(r, reactionMap.get(r.id) || [], attachmentMap.get(r.id) || []));
  return json(200, { channel, channels, messages, agentStatus }, origin);
}

// cue（Awe (SK Hub)）の受信用 Webhook へ「新しいユーザーメッセージが保存された」ことだけを知らせる。
//   URL は Worker Secret CUE_WEBHOOK_URL（受け口は追加認証なしなので URL 自体が秘密値）。
//   URL・例外メッセージ・レスポンス本文はログにも投げ返しにも絶対に出さない。何があっても例外を投げない。
async function notifyCueWebhook(env, messageId) {
  const raw = typeof env.CUE_WEBHOOK_URL === "string" ? env.CUE_WEBHOOK_URL.trim() : "";
  if (!raw) return;
  let url;
  try {
    url = new URL(raw);
  } catch {
    console.warn("cue webhook skipped: invalid url");
    return;
  }
  if (url.protocol !== "https:") {
    console.warn("cue webhook skipped: non-https url");
    return;
  }
  try {
    const res = await fetch(url.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel: "cue", messageId }),
      signal: AbortSignal.timeout(CUE_WEBHOOK_TIMEOUT_MS),
    });
    if (!res || !res.ok) console.warn("cue webhook failed", res ? res.status : "no-response");
  } catch (e) {
    // 例外のメッセージには URL が混ざりうるので、種類（name）だけを出す
    console.warn("cue webhook failed", (e && e.name) || "error");
  }
}

async function handleSend(request, env, origin, ctx = null) {
  const auth = await authorizeUser(request, env, origin);
  if (!auth.ok) return auth.response;
  const body = await readJson(request, MAX_SEND_BODY_CHARS);
  if (body === null) return json(400, { error: "invalid-json" }, origin);
  if (body.tooLarge) return json(413, { error: "too-large" }, origin);
  const channel = parseChannel(body.channel);
  if (!channel) return json(400, { error: "channel-invalid" }, origin);

  const content = validateMessageContent(body);
  if (!content.ok) return json(400, { error: content.error }, origin);
  const { text, images } = content;

  // 引用（reply_to / replyTo）。同じチャンネルの存在するメッセージだけを指せる
  const rawReplyTo = typeof body.reply_to === "string" && body.reply_to
    ? body.reply_to
    : (typeof body.replyTo === "string" && body.replyTo ? body.replyTo : "");
  let replyTo = null;
  if (rawReplyTo) {
    const target = await env.DB.prepare("SELECT id FROM messages WHERE id = ? AND channel = ?").bind(rawReplyTo, channel).first();
    if (!target) return json(400, { error: "reply-to-not-found" }, origin);
    replyTo = target.id;
  }

  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO messages (id, channel, role, text, sender_email, status, reply_to, created_at) VALUES (?, ?, 'user', ?, ?, 'pending', ?, ?)"
  ).bind(id, channel, text, auth.user.email, replyTo, now).run();

  const attachments = await insertAttachments(env, id, images, now);

  const quote = await quoteFor(env, replyTo, channel);

  // cue への新着だけを非同期に通知（レスポンスは待たない・失敗しても 201 のまま）。main では絶対に呼ばない
  if (channel === "cue") {
    const task = notifyCueWebhook(env, id).catch(() => {});
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(task);
  }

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

// actor（user / agent）が actor のトークンで触れるチャンネルだけを許可する。
//   channelForActor … agent はトークンのチャンネル（固定）。user は null（ボディの channel を任意で照合）。
async function reactCore(request, env, corsOrigin, actor, channelForActor = null) {
  const body = await readJson(request);
  if (body === null) return json(400, { error: "invalid-json" }, corsOrigin);
  if (body.tooLarge) return json(413, { error: "too-large" }, corsOrigin);
  const messageId = typeof body.messageId === "string" ? body.messageId : "";
  const emoji = typeof body.emoji === "string" ? body.emoji : "";
  if (!messageId) return json(400, { error: "message-id-required" }, corsOrigin);
  if (!REACTION_EMOJIS.includes(emoji)) return json(400, { error: "emoji-not-allowed" }, corsOrigin);
  let channel = channelForActor;
  if (channel === null) {
    channel = parseChannel(body.channel);
    if (!channel) return json(400, { error: "channel-invalid" }, corsOrigin);
    // ボディの channel を省略した場合は既定の main に限る（別チャンネルを指すなら明示させる）
  }
  const target = await env.DB.prepare("SELECT id, channel FROM messages WHERE id = ? AND channel = ?").bind(messageId, channel).first();
  if (!target) return json(404, { error: "message-not-found" }, corsOrigin);
  const { added, reactions } = await toggleReaction(env, messageId, actor, emoji);
  return json(200, { ok: true, channel, messageId, actor, emoji, added, reactions }, corsOrigin);
}

async function handleReact(request, env, origin) {
  const auth = await authorizeUser(request, env, origin);
  if (!auth.ok) return auth.response;
  return reactCore(request, env, origin, "user", null);
}

async function handleAttachment(request, env, origin, id, { agent = false, channel = null } = {}) {
  let channelParam = null;
  if (agent) {
    if (!channel) return json(401, { error: "unauthorized" }, "");
  } else {
    const auth = await authorizeUser(request, env, origin);
    if (!auth.ok) return auth.response;
    channelParam = parseChannel(new URL(request.url).searchParams.get("channel"));
    if (!channelParam) return json(400, { error: "channel-invalid" }, origin);
  }
  if (!id || id.length > 64) return json(404, { error: "not-found" }, origin);
  const row = await env.DB.prepare(
    "SELECT a.mime, a.size, a.data, m.channel AS channel FROM attachments a JOIN messages m ON m.id = a.message_id WHERE a.id = ?"
  ).bind(id).first();
  if (!row) return json(404, { error: "not-found" }, origin);
  // エージェントは担当チャンネルの添付だけ、ユーザーは指定チャンネル（既定 main）の添付だけ
  if (agent ? row.channel !== channel : row.channel !== channelParam) return json(404, { error: "not-found" }, origin);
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
// どのハンドラも、Authorization の Bearer トークンから決まったチャンネル（main | cue）の行だけを読み書きする。
// リクエストのボディやクエリに channel があっても一切見ない。

async function handleAgentPending(request, env) {
  const channel = await authorizeAgent(request, env);
  if (!channel) return json(401, { error: "unauthorized" }, "");
  const { results } = await env.DB.prepare(
    "SELECT id, text, sender_email, created_at, delivered_at FROM messages WHERE channel = ? AND role = 'user' AND status = 'pending' ORDER BY created_at ASC, rowid ASC LIMIT ?"
  ).bind(channel, MAX_PENDING).all();
  const rows = results || [];
  const { results: attachmentRows } = await env.DB.prepare(
    "SELECT a.id, a.message_id, a.mime, a.size FROM attachments a JOIN messages m ON m.id = a.message_id " +
    "WHERE m.channel = ? ORDER BY a.created_at ASC, a.rowid ASC"
  ).bind(channel).all();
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
  return json(200, { channel, messages }, "");
}

async function handleAgentAck(request, env) {
  const channel = await authorizeAgent(request, env);
  if (!channel) return json(401, { error: "unauthorized" }, "");
  const body = await readJson(request);
  if (body === null) return json(400, { error: "invalid-json" }, "");
  if (body.tooLarge) return json(413, { error: "too-large" }, "");
  const ids = Array.from(new Set(Array.isArray(body.ids) ? body.ids.filter((v) => typeof v === "string" && v) : []));
  if (!ids.length || ids.length > MAX_ACK_IDS) return json(400, { error: "ids-required" }, "");

  // 自分のチャンネル以外の id が混ざっていたら 1 件も更新せずに 404（情報も漏らさない）
  for (const id of ids) {
    const row = await env.DB.prepare("SELECT channel FROM messages WHERE id = ?").bind(id).first();
    if (row && row.channel !== channel) return json(404, { error: "message-not-found" }, "");
  }

  const now = Date.now();
  let acked = 0;
  for (const id of ids) {
    const res = await env.DB.prepare(
      "UPDATE messages SET delivered_at = ? WHERE id = ? AND channel = ? AND role = 'user' AND delivered_at IS NULL"
    ).bind(now, id, channel).run();
    acked += Number(res && res.meta && res.meta.changes) || 0;
  }
  return json(200, { ok: true, channel, acked }, "");
}

async function handleAgentReply(request, env) {
  const channel = await authorizeAgent(request, env);
  if (!channel) return json(401, { error: "unauthorized" }, "");
  // 画像（base64・最大 2 枚）を含められるので本文上限は /api/send と同じ
  const body = await readJson(request, MAX_SEND_BODY_CHARS);
  if (body === null) return json(400, { error: "invalid-json" }, "");
  if (body.tooLarge) return json(413, { error: "too-large" }, "");
  const content = validateMessageContent(body);
  if (!content.ok) return json(400, { error: content.error }, "");
  const { text, images } = content;

  const now = Date.now();
  let repliedIds = [];
  let replyTo = null;

  if (typeof body.messageId === "string" && body.messageId) {
    // 別チャンネルの messageId は「無い」と同じ扱い（404）
    const target = await env.DB.prepare("SELECT id, role, status FROM messages WHERE id = ? AND channel = ?").bind(body.messageId, channel).first();
    if (!target || target.role !== "user") return json(404, { error: "message-not-found" }, "");
    repliedIds = [body.messageId];
    replyTo = body.messageId;
  } else {
    // messageId が無いときは「同じチャンネル」の未返信 user メッセージすべてにまとめて返信したことにする
    const { results } = await env.DB.prepare(
      "SELECT id FROM messages WHERE channel = ? AND role = 'user' AND status = 'pending' ORDER BY created_at ASC, rowid ASC"
    ).bind(channel).all();
    repliedIds = (results || []).map((r) => r.id);
    replyTo = repliedIds.length ? repliedIds[repliedIds.length - 1] : null;
  }

  // 引用先を明示されたとき（reply_to / replyTo）は、同じチャンネルのメッセージだけを引用元にできる
  const explicitReplyTo = typeof body.reply_to === "string" && body.reply_to
    ? body.reply_to
    : (typeof body.replyTo === "string" && body.replyTo ? body.replyTo : "");
  if (explicitReplyTo) {
    const qt = await env.DB.prepare("SELECT id FROM messages WHERE id = ? AND channel = ?").bind(explicitReplyTo, channel).first();
    if (!qt) return json(400, { error: "reply-to-not-found" }, "");
    replyTo = qt.id;
  }

  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO messages (id, channel, role, text, sender_email, status, reply_to, created_at) VALUES (?, ?, 'agent', ?, '', 'sent', ?, ?)"
  ).bind(id, channel, text, replyTo, now).run();
  const attachments = await insertAttachments(env, id, images, now);
  for (const mid of repliedIds) {
    await env.DB.prepare(
      "UPDATE messages SET status = 'replied', replied_at = ? WHERE id = ? AND channel = ? AND role = 'user' AND status = 'pending'"
    ).bind(now, mid, channel).run();
  }

  const quote = await quoteFor(env, replyTo, channel);
  return json(201, {
    ok: true,
    channel,
    message: {
      id, role: "agent", text, status: "sent",
      deliveredAt: null, repliedAt: null, replyTo, quote, attachments, reactions: [],
      createdAt: now,
    },
    repliedIds,
  }, "");
}

async function handleAgentReact(request, env) {
  const channel = await authorizeAgent(request, env);
  if (!channel) return json(401, { error: "unauthorized" }, "");
  return reactCore(request, env, "", "agent", channel);
}

async function handleAgentStatus(request, env) {
  const channel = await authorizeAgent(request, env);
  if (!channel) return json(401, { error: "unauthorized" }, "");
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
    "INSERT INTO channel_status (channel, state, text, updated_at) VALUES (?, ?, ?, ?) " +
    "ON CONFLICT(channel) DO UPDATE SET state = excluded.state, text = excluded.text, updated_at = excluded.updated_at"
  ).bind(channel, state, text, now).run();
  return json(200, { ok: true, channel, agentStatus: { state, text, updatedAt: now } }, "");
}

// ---------- ルーティング ----------

async function handle(request, env, ctx) {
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
        const channel = await authorizeAgent(request, env);
        if (!channel) return json(401, { error: "unauthorized" }, "");
        return await handleAttachment(request, env, "", decodeId(agentAttachmentMatch), { agent: true, channel });
      }
      if (route === "/api/messages") return await handleMessages(request, env, corsOrigin);
      if (route === "/api/send") return await handleSend(request, env, corsOrigin, ctx);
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
}

export default {
  async fetch(request, env, ctx) {
    return withSecurityHeaders(await handle(request, env, ctx));
  },
};
