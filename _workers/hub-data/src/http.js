// SK Hub Data（data.sk-hub.jp）— 応答・CORS・入力検証の小道具
// ・どの応答にも共通のセキュリティヘッダー（HSTS・nosniff・Referrer-Policy）を付ける（_workers/security-headers.test.mjs の基準）
// ・CORS は完全一致の許可 Origin にだけヘッダーを付ける（env.ALLOWED_ORIGINS で上書き可。ワイルドカードなし）
// ・値は JSON だけ返す。入力は文字数・形式・enum をすべて確かめる（Firestore ルールの条件と同じ水準）

export const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin"
};

// CORS を許すページの Origin（完全一致）。sk-hub.jp の各サイト・アカウント・管理画面・サポート
// ※ デプロイ前に SK の確認（ALLOWED_ORIGINS の vars で差し替えられる）
export const DEFAULT_ALLOWED_ORIGINS = [
  "https://sk-hub.jp",
  "https://www.sk-hub.jp",
  "https://account.sk-hub.jp",
  "https://admin.sk-hub.jp",
  "https://support.sk-hub.jp",
  "https://develop.sk-hub.jp",
  "https://status.sk-hub.jp",
  "https://yeorm.sk-hub.jp",
  "https://obang.sk-hub.jp"
];

export function allowedOrigins(env) {
  const raw = env && typeof env.ALLOWED_ORIGINS === "string" ? env.ALLOWED_ORIGINS.trim() : "";
  return raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : DEFAULT_ALLOWED_ORIGINS;
}

// 許可メソッド: Phase 4-B で accounts の更新（PATCH）・お知らせの既読（POST）・アカウント削除（DELETE）を使う。
// internal は Worker 間（CORS なし）なので PUT はプリフライトに関係しないが、一覧に載せておく
export function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin"
  };
}

export function json(status, body, { origin = "", headers = {} } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...(origin ? corsHeaders(origin) : { Vary: "Origin" }),
      ...headers
    }
  });
}

export function withSecurityHeaders(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
  return out;
}

// リクエストの JSON 本文を読む（上限を超えたら 413、壊れていたら 400）。{ value } か { response }
export async function readJson(request, maxChars) {
  const len = Number(request.headers.get("Content-Length") || 0);
  if (len > maxChars * 4) return { response: json(413, { error: "too-large" }) };
  let text;
  try {
    text = await request.text();
  } catch {
    return { response: json(400, { error: "bad-request" }) };
  }
  if (text.length > maxChars) return { response: json(413, { error: "too-large" }) };
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("shape");
    return { value };
  } catch {
    return { response: json(400, { error: "bad-request" }) };
  }
}

// 文字列の掃除（改行を \n にそろえ、制御文字を除き、前後の空白を落とす）。文字列でなければ null
export function cleanText(value) {
  if (typeof value !== "string") return null;
  return value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
}

export function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

// hub_waitlist・hub_invites のメールアドレスの形（Firestore ルールと同じ）
const EMAIL_RE = /^[^\s@/]{1,64}@[^\s@/]{1,190}\.[^\s@/]{2,}$/;
export function isValidEmail(email) {
  return typeof email === "string" && email.length <= 254 && EMAIL_RE.test(email);
}

// contacts のメールアドレスの形（空でなければ。Firestore ルールは ^[^@ ]+@[^@ ]+[.][^@ ]+$）
const CONTACT_EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export function isValidContactEmail(email) {
  return typeof email === "string" && email.length <= 254 && CONTACT_EMAIL_RE.test(email);
}

// サポート ID・端末の UUID（36 文字。小文字・大文字どちらも）
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value) {
  return typeof value === "string" && UUID_RE.test(value);
}

// accounts/{uid}・hub_identities/{identity_uid} の UID（_workers/auth/src/claims.js の isValidUid と同じ）
export function isValidUid(uid) {
  return typeof uid === "string" && uid.length > 0 && uid.length <= 128
    && !uid.includes("/") && uid !== "." && uid !== ".." && !/^__.*__$/.test(uid);
}

// 文字列の UTF-8 バイト数が minBytes〜maxBytes か（Firestore ルールの size() はバイト数）
export function isBoundedString(value, minBytes, maxBytes) {
  if (typeof value !== "string") return false;
  const n = byteLength(value);
  return n >= minBytes && n <= maxBytes;
}

export function byteLength(value) {
  return new TextEncoder().encode(String(value)).length;
}

// レート制限（RATE_LIMIT バインディング）。キーの回数制限を超えたら 429 の応答を返す。バインディングが無い・こけたら null（止めない）
export async function rateLimitKey(env, key, origin) {
  if (!env || !env.RATE_LIMIT) return null;
  try {
    const { success } = await env.RATE_LIMIT.limit({ key });
    if (!success) return json(429, { error: "rate-limited" }, { origin });
  } catch {
    // 制限の仕組みがこけただけで送信を止めない
  }
  return null;
}

// IP ごとのレート制限（公開 POST 用）。prefix:ip がキー
export function rateLimitByIp(request, env, prefix, origin) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  return rateLimitKey(env, `${prefix}:${ip}`, origin);
}

// view_pages.page_id（パスワードから PBKDF2 で作った 16 進 64 文字）
export const PAGE_ID_RE = /^[0-9a-f]{64}$/;
// view_docs.doc_id（英小文字・数字 8〜24 文字）
export const DOC_ID_RE = /^[a-z0-9]{8,24}$/;

// 同じ長さの文字列を、全文字比べる（途中で抜けない）
export function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
