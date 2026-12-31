// SK Hub Auth（auth.sk-hub.jp）— 応答と Cookie の共通の小道具（worker.js と account-api.js で共有する）
//
// ・JSON 応答は Cache-Control: no-store。Origin が許可リストに載っているときだけ CORS ヘッダーを付ける
// ・リフレッシュトークンの Cookie は __Host- 接頭辞（Secure・Path=/・Domain なし）。auth.sk-hub.jp の中だけに送られる

// リフレッシュトークンを入れる Cookie。__Host- は Secure・Path=/・Domain なしが必須（auth.sk-hub.jp の中だけに送られる）
export const REFRESH_COOKIE = "__Host-sk_auth_rt";

export const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin"
};

// DELETE（セッション・ログイン手段の解除）を Phase 6 PR 6-11 で足した
export function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin"
  };
}

export function json(status, body, origin, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...(origin ? corsHeaders(origin) : { Vary: "Origin" }),
      ...extraHeaders
    }
  });
}

export function withSecurityHeaders(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
  return out;
}

export function readCookie(request, name) {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { return part.slice(i + 1).trim(); }
    }
  }
  return "";
}

export function refreshCookie(token, maxAge) {
  return `${REFRESH_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAge))}`;
}

export async function readJson(request) {
  try { const body = await request.json(); return body && typeof body === "object" ? body : null; } catch (e) { return null; }
}
