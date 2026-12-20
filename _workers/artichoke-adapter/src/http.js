// 共通の HTTP ヘルパー（エラー型・JSON 応答・ID の正規化）

export class HttpError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const BASE_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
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
