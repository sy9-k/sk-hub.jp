// SK Hub Systems のログイン引き継ぎ（https://sso.sk-hub.jp/）
// account.sk-hub.jp でログインしている人の Firebase の ID トークンを受け取り、同じ UID のカスタムトークンを返す。
// sk-hub.jp のページはそれで signInWithCustomToken して、「最初からログイン済み」になる（設計は /_account-sso-design.md）。
// api.sk-hub.jp（sk-api）とは別の Worker（sk-api のソースが手元にないため）。sk-api には触らない。
//
//   POST /exchange   Authorization: Bearer <ID トークン>   →   { token }（カスタムトークン）
//     ・Origin が ALLOWED_ORIGINS のときだけ（ブラウザの CORS）
//     ・ID トークンは Firebase（Identity Toolkit の accounts:lookup）に確かめてもらう（期限・失効・無効化も見てくれる）
//     ・accounts/{UID}（アカウントの登録）がなければ 404 no-account
//   GET  /health     動いているかだけ
//
// 設定（wrangler.jsonc の vars とシークレット。README.md）
//   FIREBASE_API_KEY   … ウェブ用の API キー（y-filter/firebase-config.js の apiKey と同じ。公開してよい値）
//   FIREBASE_PROJECT   … y-filter-systems
//   SA_EMAIL           … サービスアカウントのメールアドレス（firebase-adminsdk-…@y-filter-systems.iam.gserviceaccount.com）
//   SA_PRIVATE_KEY     … シークレット。サービスアカウントの鍵 JSON の private_key
//   RATE_LIMIT（任意） … Workers の rate limiting のバインド。あれば IP ごとに制限する

const ALLOWED_ORIGINS = ["https://sk-hub.jp"]; // account.js の SSO_RP_ORIGINS と同じにする
const TOKEN_AUDIENCE = "https://identitytoolkit.googleapis.com/google.identity.toolkit.v1.IdentityToolkit";
const TOKEN_LIFETIME = 3600; // カスタムトークンの寿命（秒。Firebase の上限）

const enc = new TextEncoder();

function b64url(input) {
  const bytes = typeof input === "string" ? enc.encode(input) : new Uint8Array(input);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).split("+").join("-").split("/").join("_").split("=").join("");
}

// PEM（-----BEGIN PRIVATE KEY----- …）→ ArrayBuffer。シークレットに \n の文字のまま入っていても読めるようにする
function pemToDer(pem) {
  const body = pem
    .split("\\n").join("\n")
    .replace("-----BEGIN PRIVATE KEY-----", "")
    .replace("-----END PRIVATE KEY-----", "")
    .split(/[ \n\r\t]+/).join("");
  const raw = atob(body);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out.buffer;
}

let keyCache = null;
async function signingKey(env) {
  if (!keyCache) {
    keyCache = crypto.subtle.importKey("pkcs8", pemToDer(env.SA_PRIVATE_KEY), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  }
  return keyCache;
}

async function signJwt(env, claims) {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(claims));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await signingKey(env), enc.encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(sig)}`;
}

// Firestore を読むための、サービスアカウントのアクセストークン（寿命の半分くらいまで使い回す）
let accessCache = { token: "", exp: 0 };
async function accessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (accessCache.token && accessCache.exp - 300 > now) return accessCache.token;
  const assertion = await signJwt(env, {
    iss: env.SA_EMAIL, sub: env.SA_EMAIL, aud: "https://oauth2.googleapis.com/token",
    scope: "https://www.googleapis.com/auth/datastore", iat: now, exp: now + 3600
  });
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion })
  });
  if (!res.ok) throw new Error("oauth-" + res.status);
  const data = await res.json();
  accessCache = { token: data.access_token, exp: now + (data.expires_in || 3600) };
  return accessCache.token;
}

// ID トークンを Firebase に確かめてもらう。ユーザー（localId・disabled）か、null（使えないトークン）
async function lookup(env, idToken) {
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idToken })
  });
  if (res.status === 400 || res.status === 401 || res.status === 403) return null; // 期限切れ・失効・不正
  if (!res.ok) throw new Error("lookup-" + res.status);
  const data = await res.json();
  const user = data.users && data.users[0];
  return user && user.localId ? { uid: user.localId, disabled: !!user.disabled } : null;
}

// accounts/{UID}（アカウントの登録）があるか
async function accountExists(env, uid) {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT)}/databases/(default)/documents/accounts/${encodeURIComponent(uid)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${await accessToken(env)}` } });
  if (res.status === 404) return false;
  if (!res.ok) throw new Error("firestore-" + res.status);
  return true;
}

async function customToken(env, uid) {
  const now = Math.floor(Date.now() / 1000);
  return signJwt(env, {
    iss: env.SA_EMAIL, sub: env.SA_EMAIL, aud: TOKEN_AUDIENCE, iat: now, exp: now + TOKEN_LIFETIME,
    uid, claims: { sso: true }
  });
}

function cors(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin"
  };
}
function json(status, body, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...(origin ? cors(origin) : { "Vary": "Origin" }) }
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : "";

    if (url.pathname === "/health") return json(200, { ok: true }, "");

    if (url.pathname !== "/exchange") return json(404, { error: "not-found" }, allowed);
    if (request.method === "OPTIONS") {
      return allowed ? new Response(null, { status: 204, headers: cors(allowed) }) : json(403, { error: "origin" }, "");
    }
    if (request.method !== "POST") return json(405, { error: "method" }, allowed);
    if (!allowed) return json(403, { error: "origin" }, "");

    if (env.RATE_LIMIT) {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const { success } = await env.RATE_LIMIT.limit({ key: ip });
      if (!success) return json(429, { error: "rate-limited" }, allowed);
    }

    const m = /^Bearer (.+)$/.exec(request.headers.get("Authorization") || "");
    if (!m) return json(401, { error: "no-token" }, allowed);

    try {
      const user = await lookup(env, m[1]);
      if (!user) return json(401, { error: "invalid-token" }, allowed);
      if (user.disabled) return json(403, { error: "disabled" }, allowed);
      if (!(await accountExists(env, user.uid))) return json(404, { error: "no-account" }, allowed);
      return json(200, { token: await customToken(env, user.uid) }, allowed);
    } catch (e) {
      // トークン・鍵はログに出さない（エラーの種類だけ）
      console.error("sso-exchange-failed", String((e && e.message) || e).slice(0, 80));
      return json(500, { error: "server" }, allowed);
    }
  }
};
