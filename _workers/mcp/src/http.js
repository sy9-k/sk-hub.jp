// sk-hub-mcp — 応答・CORS・入力の小道具（hub-data/src/http.js と同じ流儀）
//   * どの応答にも共通のセキュリティヘッダー（HSTS・nosniff・Referrer-Policy）を付ける（_workers/security-headers.test.mjs の基準）
//   * CORS は完全一致の許可 Origin（MCP_ALLOWED_ORIGINS）にだけヘッダーを付ける（ワイルドカードなし）
//   * /mcp はブラウザ用ではないので Origin ヘッダーがあったら呼び出し側で 403 にする（ここでは CORS を付けない）

export const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin"
};

// /api/me/* を呼んでよいページの Origin（完全一致）。vars の MCP_ALLOWED_ORIGINS（カンマ区切り）で差し替えられる
export const DEFAULT_ALLOWED_ORIGINS = [
  "https://account.sk-hub.jp",
  "https://sk-hub.jp",
  "https://www.sk-hub.jp"
];

export function allowedOrigins(env) {
  const raw = env && typeof env.MCP_ALLOWED_ORIGINS === "string" ? env.MCP_ALLOWED_ORIGINS.trim() : "";
  return raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : DEFAULT_ALLOWED_ORIGINS;
}

export function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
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

export function byteLength(value) {
  return new TextEncoder().encode(String(value)).length;
}

// 同じ長さの文字列を、全文字比べる（途中で抜けない）
export function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
