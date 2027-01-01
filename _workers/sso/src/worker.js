// SK Hub Systems のログイン引き継ぎ（https://sso.sk-hub.jp/）
// account.sk-hub.jp でログインしている人の Firebase の ID トークンを受け取り、同じ UID のカスタムトークンを返す。
// sk-hub.jp のページはそれで signInWithCustomToken して、「最初からログイン済み」になる（設計は /_account-sso-design.md）。
// api.sk-hub.jp（sk-api）とは別の Worker（sk-api のソースが手元にないため）。sk-api には触らない。
//
//   POST /exchange   Authorization: Bearer <ID トークン>   →   { token }（カスタムトークン）
//     ・Origin が ALLOWED_ORIGINS のときだけ（ブラウザの CORS）
//     ・ID トークンは Firebase（Identity Toolkit の accounts:lookup）に確かめてもらう（期限・失効・無効化も見てくれる）
//     ・accounts/{UID}（アカウントの登録）がなければ 404 no-account
//     ・2026-12-31: 外部のサイトへログインを渡す /grant（Search3958 専用）は、システム連携の退役で削除した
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
//
// Phase 6 6-13-B（互換ブリッジとしての位置づけ）:
//   ・account.sk-hub.jp が新 Auth（auth.sk-hub.jp）のセッションに切り替わったあとも、まだ Firebase Authentication で動いている
//     sk-hub.jp（assets/hub/auth-client.js の AUTH_CLIENT_V2 = false）へログインを渡せるように、/exchange は dual verify で
//     新 Auth のアクセストークン（ES256）もそのまま受け付け、同じ UID の Firebase カスタムトークンを返す（応答の形は変えない）
//   ・新 Auth に切り替わったページ（AUTH_CLIENT_V2 = true）は auth.sk-hub.jp の HttpOnly Cookie を共通で使えるので、
//     この Worker は呼ばない（新 Auth のセッション発行は auth.sk-hub.jp = _workers/auth が担う）
//   ・そのため 6-13-B では新しい D1 バインディング・署名鍵・エンドポイントをここに増やさない（分離判断は work/sk-hub-phase6-13/DESIGN-6-13B.md）

import { verifyAnyToken, peekHeader } from "../../auth/src/verify.js";
import { getAccount } from "../../hub-data/src/data-client.js";

const ALLOWED_ORIGINS = ["https://sk-hub.jp", "https://yeorm.sk-hub.jp", "https://obang.sk-hub.jp"]; // account.js の SSO_RP_ORIGINS と同じにする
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
// Phase 5-A: data.sk-hub.jp の内部 API 経由（Firestore 参照は廃止）
async function readAccount(env, uid) {
  const account = await getAccount(env, uid).catch(() => null);
  if (!account) return null;
  const services = account.services && typeof account.services === "object" ? Object.keys(account.services) : [];
  return { services };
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

    if (url.pathname !== "/exchange") return json(404, { error: "not-found" }, allowedExchange);
    const allowed = allowedExchange;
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
