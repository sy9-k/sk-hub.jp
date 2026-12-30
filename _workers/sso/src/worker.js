// SK Hub Systems のログイン引き継ぎ（https://sso.sk-hub.jp/）
// account.sk-hub.jp でログインしている人の Firebase の ID トークンを受け取り、同じ UID のカスタムトークンを返す。
// sk-hub.jp のページはそれで signInWithCustomToken して、「最初からログイン済み」になる（設計は /_account-sso-design.md）。
// api.sk-hub.jp（sk-api）とは別の Worker（sk-api のソースが手元にないため）。sk-api には触らない。
//
//   POST /exchange   Authorization: Bearer <ID トークン>   →   { token }（カスタムトークン）
//     ・Origin が ALLOWED_ORIGINS のときだけ（ブラウザの CORS）
//     ・ID トークンは Firebase（Identity Toolkit の accounts:lookup）に確かめてもらう（期限・失効・無効化も見てくれる）
//     ・accounts/{UID}（アカウントの登録）がなければ 404 no-account
//   POST /grant      Authorization: Bearer <ID トークン>   body: { "rp": "https://search3958.github.io" }   →   { token }（カスタムトークン）
//     ・別のサイト（RP_ORIGINS。Search3958 など）に SK Hub ID のログインを渡す。ポップアップの account.sk-hub.jp から、本人が「連携する」を選んだあとに呼ぶ
//     ・Origin が account.sk-hub.jp のときだけ。rp が RP_ORIGINS にあるときだけ。トークンの確かめ方は /exchange と同じ
//     ・トークンには claims { sso: true, rp: "<rp のオリジン>" } を付ける（Firestore のルールで、どのサイトから入ったかを見分けられる）
//   GET  /health     動いているかだけ
//
// 設定（wrangler.jsonc の vars とシークレット。README.md）
//   FIREBASE_API_KEY   … ウェブ用の API キー（y-filter/firebase-config.js の apiKey と同じ。公開してよい値）
//   FIREBASE_PROJECT   … y-filter-systems
//   SA_EMAIL           … サービスアカウントのメールアドレス（firebase-adminsdk-…@y-filter-systems.iam.gserviceaccount.com）
//   SA_PRIVATE_KEY     … シークレット。サービスアカウントの鍵 JSON の private_key
//   RATE_LIMIT（任意） … Workers の rate limiting のバインド。あれば IP ごとに制限する
//   AUTH_ISSUER / AUTH_AUDIENCE / AUTH_JWKS_URL（任意） … 新 Auth（auth.sk-hub.jp）の dual verify 用。既定値のままでよい
//
// dual verify（Step 2）: Authorization のトークンが新 Auth のアクセストークン（ES256）なら
//   _workers/auth/src/verify.js の verifyAnyToken で確かめる。Firebase の ID トークン（RS256）は今までどおり
//   accounts:lookup で確かめる（応答は完全に同じ）。

import { verifyAnyToken, peekHeader } from "../../auth/src/verify.js";

const ALLOWED_ORIGINS = ["https://sk-hub.jp", "https://yeorm.sk-hub.jp", "https://obang.sk-hub.jp"]; // account.js の SSO_RP_ORIGINS と同じにする
const GRANT_ORIGIN = "https://account.sk-hub.jp"; // /grant を呼べるのは、ポップアップの account.sk-hub.jp だけ
const RP_SERVICES = ["saetab", "toolbox", "zhisight", "zhiboxsummary"]; // service を付けて /grant するときの、連携の確認ができるアプリ。account.js の RP_SERVICE_KEYS と同じにする
const RP_ORIGINS = ["https://search3958.github.io"]; // /grant で渡してよいサイト。account.js の RP_GRANT_ORIGINS と同じにする
const TOKEN_AUDIENCE = "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit";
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

// ID トークンを Firebase に確かめてもらう。ユーザー（localId・disabled・メールアドレス・Google かどうか）か、null（使えないトークン）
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
  if (!user || !user.localId) return null;
  const providers = (user.providerUserInfo || []).map((p) => p && p.providerId).filter(Boolean);
  return {
    uid: user.localId,
    disabled: !!user.disabled,
    email: String(user.email || ""),
    emailVerified: !!user.emailVerified,
    google: providers.includes("google.com")
  };
}

// dual verify: トークンを確かめてユーザーを返す（だめなら null）。
//   ・新 Auth のアクセストークン（ES256）… verifyAnyToken。{ uid, disabled:false, email, emailVerified, google }
//   ・Firebase の ID トークン（RS256）… 今までどおり lookup（accounts:lookup。期限・失効・無効化も見る）
async function verifyUser(env, token) {
  const head = peekHeader(token);
  if (head && head.alg === "ES256") {
    const p = await verifyAnyToken(env, token);
    if (!p) return null;
    return {
      uid: p.uid,
      disabled: false, // 新 Auth のトークンには disabled の印が無い（失効は最大 15 分で反映される）
      email: p.email,
      emailVerified: p.emailVerified === true,
      // 本物のログインが Google でメール確認済みのときだけ true（googleClaims の条件と同じ意味）
      google: p.loginProvider === "google" && p.emailVerified === true
    };
  }
  return lookup(env, token);
}

// accounts/{UID}（アカウントの登録）を読む。なければ null、あれば { services: 連携しているアプリのキーの一覧 }
async function readAccount(env, uid) {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT)}/databases/(default)/documents/accounts/${encodeURIComponent(uid)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${await accessToken(env)}` } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("firestore-" + res.status);
  const doc = await res.json().catch(() => ({}));
  const map = doc && doc.fields && doc.fields.services && doc.fields.services.mapValue && doc.fields.services.mapValue.fields;
  return { services: map ? Object.keys(map) : [] };
}

async function customToken(env, uid, extraClaims) {
  const now = Math.floor(Date.now() / 1000);
  return signJwt(env, {
    iss: env.SA_EMAIL, sub: env.SA_EMAIL, aud: TOKEN_AUDIENCE, iat: now, exp: now + TOKEN_LIFETIME,
    uid, claims: { sso: true, ...(extraClaims || {}) }
  });
}

// ログイン引き継ぎ（/exchange）のトークンに載せる、本物のログイン（account.sk-hub.jp）の情報
//   招待制のプロダクト（SK Study・Y-FILTER.・SK Office）の Firestore のルール（y-filter リポジトリの systems/firestore.rules の invitedTo）は、
//   Google でログインしたトークンだけを許す。引き継ぎのトークンは sign_in_provider が custom になるため、
//   本物のログインが Google でメールアドレスが確認済みのときだけ、そのことを claims に載せ、ルールが同じに扱えるようにする
//   （載せないときは、ルールは Google 以外と同じに扱う）
function googleClaims(user) {
  if (!user.google || !user.email || !user.emailVerified) return {};
  return { google: true, email: user.email.trim().toLowerCase(), email_verified: true };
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
const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin"
};
function withSecurityHeaders(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
  return out;
}

async function handle(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const allowedExchange = ALLOWED_ORIGINS.includes(origin) ? origin : "";

    if (url.pathname === "/health") return json(200, { ok: true }, "");

    if (url.pathname !== "/exchange" && url.pathname !== "/grant") return json(404, { error: "not-found" }, allowedExchange);
    const isGrant = url.pathname === "/grant";
    // /grant は account.sk-hub.jp だけ、/exchange は sk-hub.jp だけ
    const allowed = isGrant ? (origin === GRANT_ORIGIN ? origin : "") : allowedExchange;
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
      const user = await verifyUser(env, m[1]);
      if (!user) return json(401, { error: "invalid-token" }, allowed);
      if (user.disabled) return json(403, { error: "disabled" }, allowed);
      const account = await readAccount(env, user.uid);
      if (!account) return json(404, { error: "no-account" }, allowed);
      if (isGrant) {
        let body = null;
        try { body = await request.json(); } catch (e) { /* なければ null */ }
        const rp = body && typeof body.rp === "string" ? body.rp : "";
        if (!RP_ORIGINS.includes(rp)) return json(400, { error: "rp" }, allowed); // 完全一致だけ
        // service があるときは、そのアプリと連携しているときだけ渡す（連携の確認をしていないのに、アプリにログインさせない）
        const service = body && typeof body.service === "string" ? body.service : "";
        if (service) {
          if (!RP_SERVICES.includes(service)) return json(400, { error: "service" }, allowed);
          if (!account.services.includes(service)) return json(403, { error: "not-connected" }, allowed);
        }
        return json(200, { token: await customToken(env, user.uid, service ? { rp, service } : { rp }) }, allowed);
      }
      return json(200, { token: await customToken(env, user.uid, googleClaims(user)) }, allowed);
    } catch (e) {
      // トークン・鍵はログに出さない（エラーの種類だけ）
      console.error("sso-exchange-failed", String((e && e.message) || e).slice(0, 80));
      return json(500, { error: "server" }, allowed);
    }
}

export default {
  async fetch(request, env) {
    return withSecurityHeaders(await handle(request, env));
  }
};
