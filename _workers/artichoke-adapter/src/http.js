// 共通の HTTP ヘルパー（エラー型・JSON 応答・ID の正規化・CORS）

export class HttpError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

const BASE_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  ...SECURITY_HEADERS,
};

export function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, ...extra } });
}

export function errorResponse(error) {
  return json(
    { ok: false, error: { code: error.code, message: error.message, ...(error.details || {}) } },
    error.status
  );
}

// Artichoke 中央の normalizeUserId と同じ規則（小文字 1–64 文字）
export function normalizeId(value) {
  if (typeof value !== "string") throw new HttpError(400, "invalid_id", "ID is required.");
  const id = value.trim().toLowerCase();
  if (id.length < 1 || id.length > 64 || !/^[a-z0-9._~!$&'()*+,;=:@%-]+$/.test(id)) {
    throw new HttpError(400, "invalid_id", "ID is invalid.");
  }
  return id;
}

// issued_at / expires_at の数値化（未指定・不正は既定値へ）
export function timestampOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
}

// ---------------------------------------------------------------------------
// CORS: 許可 Origin（完全一致）だけ反射。credentials 付き。
// 既定は SK のブランドサイト4つ。wrangler.jsonc の vars.ALLOWED_ORIGINS（カンマ区切り）で上書きできる。
// ---------------------------------------------------------------------------
export const DEFAULT_ALLOWED_ORIGINS = [
  "https://sk-hub.jp",
  "https://account.sk-hub.jp",
  "https://yeorm.sk-hub.jp",
  "https://obang.sk-hub.jp",
];

export function allowedOrigins(env) {
  const raw = typeof env?.ALLOWED_ORIGINS === "string" ? env.ALLOWED_ORIGINS : "";
  const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
  return list.length ? list : DEFAULT_ALLOWED_ORIGINS;
}

export function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Artichoke-Timestamp, X-Artichoke-Signature, X-Artichoke-Series",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin",
  };
}

export function withHeaders(response, headers) {
  const merged = new Headers(response.headers);
  for (const [key, value] of Object.entries(headers)) merged.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: merged });
}
