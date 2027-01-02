// SK Hub Auth（auth.sk-hub.jp）— OAuth 2.0（Google / GitHub / Microsoft / LINE / Kakao）の Authorization Code フロー
//
// 共通の流れ（DESIGN.md §8.1・§8.2・§8.7）:
//   1. GET /auth/:provider/start … state（32B 乱数）・nonce（OIDC の id_token 用）・PKCE verifier（S256）を作り、
//      HMAC 署名した短命 Cookie __Host-sk_auth_oauth（10 分・HttpOnly・Secure・SameSite=Lax）に入れてプロバイダへ 302
//      （Cookie の署名鍵は AUTH_SIGNING_JWK の秘密値 d から HMAC-SHA-256 用の鍵を作る。新しいシークレットは要らない）
//   2. GET /auth/:provider/callback … Cookie を検証して即削除 → state を定数時間比較 → code をトークンに交換 →
//      id_token / プロフィールを検証（Google: email_verified / GitHub: primary & verified のメール / Microsoft: oid と xms_edov）→
//      { subject, email, emailVerified, displayName, photoUrl } を返す。auth_identities の参照とセッション発行は worker.js 側。
//      displayName / photoUrl は各プロバイダのプロフィール（Google: name/picture・GitHub: name|login/avatar_url・Microsoft: name・
//      LINE: name/picture・Kakao: nickname/picture）をサニタイズしたもの。表示用で、無ければ空文字。
//
// ・プロバイダごとの違い:
//     google    … OIDC。scope=openid email profile、nonce・PKCE(S256) あり。id_token を Google の JWKS で検証（iss・aud・exp・nonce・email_verified）
//     github    … OAuth App。scope=read:user user:email、state・PKCE(S256)（GitHub は 2025-07-14 から OAuth App も PKCE 対応。nonce は使わない）。
//                 /user の数値 id が subject、/user/emails の primary かつ verified のメールだけを使う。アクセストークンは保存しない
//     microsoft … OIDC（Entra ID v2.0・tenant は MICROSOFT_OAUTH_TENANT、既定 common）。nonce・PKCE(S256) あり。
//                 id_token をテナントの JWKS で検証。subject は oid（無ければ sub）。メールは email → preferred_username、
//                 確認は xms_edov（Azure のアプリ登録で任意クレーム email・xms_edov を ID トークンに追加する）
//     line      … OIDC（LINE Login v2.1）。scope=openid profile、nonce・PKCE(S256) あり。iss=https://access.line.me・aud=チャネル ID。
//                 Web ログイン（認可コードフロー）の id_token は HS256（チャネルシークレットで HMAC-SHA-256・kid なし）、
//                 LIFF / SDK の id_token は ES256（JWKS https://api.line.me/oauth2/v2.1/certs・kid あり）なので両方を確かめる。
//                 メールは取らない（email スコープなし）。subject は LINE のユーザー ID（U + 32 hex）
//     kakao     … OIDC（Kakao Login）。scope=openid profile_nickname profile_image、nonce・PKCE(S256) あり。
//                 id_token は RS256 を JWKS（https://kauth.kakao.com/.well-known/jwks.json）で検証。
//                 iss=https://kauth.kakao.com・aud=REST API キー。メールは取らない。subject は Kakao の会員番号（数字）
// ・LINE / Kakao も client_secret 未設定のあいだは 503 not-configured で閉じる（fail-closed）
// ・秘密値（client_secret）・認可コード・id_token・プロバイダのアクセストークンは、ログにもレスポンスにも出さない。
// ・外部通信は fetch だけ（テストでは globalThis.fetch を差し替える。URL は本物と同じ）。

import { b64url, b64urlDecode, b64urlJson, parseSigningJwk, verifyEs256 } from "./jwt.js";
import { authIssuer, normalizeEmail, isValidEmail, sanitizeDisplayName, sanitizePhotoUrl } from "./claims.js";
import { randomToken } from "./sessions.js";

const enc = new TextEncoder();

export const OAUTH_PROVIDERS = ["google", "github", "microsoft", "line", "kakao"];
// Phase 6 PR 6-16-B: 未登録ユーザーの初回アカウント作成の対象は Google / GitHub だけ
//   LINE / Kakao はメールを取らないので対象外、Microsoft も対象外（どちらも未登録なら従来どおり 403 not-linked）
export const OAUTH_FIRST_ACCOUNT_PROVIDERS = ["google", "github"];
// 初回アカウントを作ってよいプロフィールか（Google / GitHub の、メール確認済みで有効なメールがある人だけ）
//   completeOAuthProfile は未確認のメールをこの先で弾くが、callback 側でも確かめる（二重のガード）
export function canCreateFirstAccount(provider, profile) {
  if (!OAUTH_FIRST_ACCOUNT_PROVIDERS.includes(provider)) return false;
  if (!profile || typeof profile !== "object") return false;
  if (profile.emailVerified !== true) return false;
  if (typeof profile.subject !== "string" || !profile.subject || profile.subject.length > 255) return false;
  return isValidEmail(profile.email);
}
export const OAUTH_COOKIE = "__Host-sk_auth_oauth";
export const OAUTH_COOKIE_MAX_AGE = 600; // 10 分
export const DEFAULT_OAUTH_RETURN_TO = "https://account.sk-hub.jp/";
const MAX_RETURN_TO_LENGTH = 1024;
const MAX_CODE_LENGTH = 4096;
// Microsoft の個人アカウント（MSA）テナント ID
const MICROSOFT_CONSUMER_TID = "9188040d-6c67-4c5b-b112-36a304b66dad";

function str(v) {
  return typeof v === "string" ? v.trim() : "";
}

function microsoftTenant(env) {
  const t = str(env && env.MICROSOFT_OAUTH_TENANT);
  return /^[A-Za-z0-9._-]{1,64}$/.test(t) ? t : "common";
}

// プロバイダの設定（公開してよい値だけ。client_secret は env のシークレットから読む）
export function oauthProviderConfig(env, provider) {
  if (!env || typeof env !== "object") return null;
  if (provider === "google") {
    return {
      name: "google",
      clientId: str(env.GOOGLE_OAUTH_CLIENT_ID),
      clientSecret: str(env.GOOGLE_OAUTH_CLIENT_SECRET),
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      jwksUrl: "https://www.googleapis.com/oauth2/v3/certs",
      scope: "openid email profile",
      pkce: true,
      nonce: true
    };
  }
  if (provider === "github") {
    return {
      name: "github",
      clientId: str(env.GITHUB_OAUTH_CLIENT_ID),
      clientSecret: str(env.GITHUB_OAUTH_CLIENT_SECRET),
      authorizeUrl: "https://github.com/login/oauth/authorize",
      tokenUrl: "https://github.com/login/oauth/access_token",
      apiUrl: "https://api.github.com",
      scope: "read:user user:email",
      pkce: true, // GitHub も 2025-07-14 から OAuth App で PKCE(S256) に対応
      nonce: false // GitHub は OIDC ではない（id_token なし。nonce は使わない）
    };
  }
  if (provider === "microsoft") {
    const tenant = microsoftTenant(env);
    return {
      name: "microsoft",
      tenant,
      clientId: str(env.MICROSOFT_OAUTH_CLIENT_ID),
      clientSecret: str(env.MICROSOFT_OAUTH_CLIENT_SECRET),
      authorizeUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
      tokenUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
      jwksUrl: `https://login.microsoftonline.com/${tenant}/discovery/v2.0/keys`,
      scope: "openid email profile",
      pkce: true,
      nonce: true
    };
  }
  if (provider === "line") {
    return {
      name: "line",
      clientId: str(env.LINE_LOGIN_CHANNEL_ID),
      clientSecret: str(env.LINE_LOGIN_CHANNEL_SECRET),
      authorizeUrl: "https://access.line.me/oauth2/v2.1/authorize",
      tokenUrl: "https://api.line.me/oauth2/v2.1/token",
      jwksUrl: "https://api.line.me/oauth2/v2.1/certs",
      issuer: "https://access.line.me",
      scope: "openid profile",
      pkce: true,
      nonce: true
    };
  }
  if (provider === "kakao") {
    return {
      name: "kakao",
      // 公開の REST API キー（client_id）。移行メモの KAKAO_CLIENT_ID でも読める
      clientId: str(env.KAKAO_REST_API_KEY) || str(env.KAKAO_CLIENT_ID),
      clientSecret: str(env.KAKAO_CLIENT_SECRET),
      authorizeUrl: "https://kauth.kakao.com/oauth/authorize",
      tokenUrl: "https://kauth.kakao.com/oauth/token",
      jwksUrl: "https://kauth.kakao.com/.well-known/jwks.json",
      issuer: "https://kauth.kakao.com",
      scope: "openid profile_nickname profile_image",
      pkce: true,
      nonce: true
    };
  }
  return null;
}

// client_id と client_secret の両方がそろっているか（Microsoft は Azure のアプリ登録が済むまで 503 not-configured）
export function isOAuthProviderConfigured(env, provider) {
  const cfg = oauthProviderConfig(env, provider);
  return !!(cfg && cfg.clientId && cfg.clientSecret);
}

// 登録済みのリダイレクト URI（Google Cloud / GitHub OAuth App / Entra ID のアプリ登録と完全一致させる）
export function oauthRedirectUri(env, provider) {
  return `${authIssuer(env).replace(/\/+$/, "")}/auth/${provider}/callback`;
}

// return_to は許可オリジン（CORS と同じ完全一致のリスト）の https URL だけ。無ければ既定（account.sk-hub.jp）
export function validateReturnTo(value, allowedOrigins) {
  if (value === undefined || value === null || value === "") return { ok: true, value: DEFAULT_OAUTH_RETURN_TO };
  if (typeof value !== "string" || value.length > MAX_RETURN_TO_LENGTH) return { ok: false };
  let u;
  try { u = new URL(value); } catch (e) { return { ok: false }; }
  if (u.protocol !== "https:") return { ok: false };
  if (u.username || u.password) return { ok: false };
  if (!Array.isArray(allowedOrigins) || !allowedOrigins.includes(u.origin)) return { ok: false };
  return { ok: true, value: u.toString() };
}

// 定数時間の文字列比較（長さが違うときは false。同じ長さなら最後まで比べる）
export function constantTimeEqualString(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = enc.encode(a);
  const y = enc.encode(b);
  if (x.length === 0 || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

// ---------- state（HMAC 署名付き Cookie） ----------
// Cookie の署名鍵は AUTH_SIGNING_JWK の秘密値 d（32 バイト）から作る HMAC-SHA-256 の鍵。値はモジュールの外に出さない
let stateKeyCache = null;
async function stateHmacKey(env) {
  const jwk = parseSigningJwk(env);
  if (!jwk || typeof jwk.d !== "string" || !jwk.d) return null;
  if (stateKeyCache && stateKeyCache.d === jwk.d) return stateKeyCache.key;
  let key;
  try {
    key = await crypto.subtle.importKey("raw", b64urlDecode(jwk.d), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  } catch (e) {
    return null;
  }
  stateKeyCache = { d: jwk.d, key };
  return key;
}

// 短命の OAuth 要求（state・nonce・PKCE verifier・S256 の challenge）
export async function newOAuthRequest() {
  const state = randomToken(32);
  const nonce = randomToken(32);
  const verifier = randomToken(32); // 43 文字の base64url（RFC 7636 の 43〜128 文字）
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(verifier)));
  return { state, nonce, verifier, challenge: b64url(digest) };
}

// Cookie に入れる値: base64url(JSON) + "." + base64url(HMAC-SHA-256)
//   data = { p: provider, s: state, n: nonce, v: verifier, r: returnTo, e: exp(秒) }
export async function signOAuthState(env, data) {
  const key = await stateHmacKey(env);
  if (!key) return "";
  const payload = b64url(JSON.stringify(data));
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return `${payload}.${b64url(sig)}`;
}

// 署名を確かめて中身を返す。壊れている・署名違いは null（中身はここでは見ない）
export async function verifyOAuthState(env, cookieValue) {
  if (typeof cookieValue !== "string" || !cookieValue || cookieValue.length > 4096) return null;
  const i = cookieValue.indexOf(".");
  if (i <= 0 || i !== cookieValue.lastIndexOf(".")) return null;
  const payload = cookieValue.slice(0, i);
  const sigPart = cookieValue.slice(i + 1);
  if (!payload || !sigPart) return null;
  const key = await stateHmacKey(env);
  if (!key) return null;
  let ok = false;
  try {
    ok = await crypto.subtle.verify("HMAC", key, b64urlDecode(sigPart), enc.encode(payload));
  } catch (e) {
    ok = false;
  }
  if (!ok) return null;
  try {
    const data = b64urlJson(payload);
    return data && typeof data === "object" ? data : null;
  } catch (e) {
    return null;
  }
}

// ---------- 認可 URL ----------
export function buildAuthorizeUrl(env, provider, { state, nonce, challenge }) {
  const cfg = oauthProviderConfig(env, provider);
  if (!cfg || !cfg.clientId || !cfg.clientSecret) return "";
  const url = new URL(cfg.authorizeUrl);
  const p = url.searchParams;
  p.set("client_id", cfg.clientId);
  p.set("redirect_uri", oauthRedirectUri(env, provider));
  p.set("response_type", "code");
  p.set("scope", cfg.scope);
  p.set("state", state);
  if (cfg.nonce && nonce) p.set("nonce", nonce);
  if (cfg.pkce && challenge) {
    p.set("code_challenge", challenge);
    p.set("code_challenge_method", "S256");
  }
  if (provider === "google") {
    p.set("prompt", "select_account");
  } else if (provider === "microsoft") {
    p.set("response_mode", "query");
    p.set("prompt", "select_account");
  }
  return url.toString();
}

// ---------- トークン交換 ----------
async function tokenRequest(env, provider, params) {
  const cfg = oauthProviderConfig(env, provider);
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: oauthRedirectUri(env, provider),
    // Microsoft（Entra ID v2.0）のトークン端点は scope（認可要求と同じもの）が必要
    ...(provider === "microsoft" ? { scope: cfg.scope } : {}),
    ...params
  });
  let res;
  try {
    res = await fetch(cfg.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body
    });
  } catch (e) {
    return { ok: false };
  }
  if (!res.ok) return { ok: false };
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!data || typeof data !== "object") return { ok: false };
  if (data.error) return { ok: false };
  return { ok: true, data };
}

// ---------- id_token（RS256 / ES256 / HS256）の検証 ----------
const jwksCache = new Map(); // `${url}#${kty}` → { keys: Map(kid → JWK), exp: ms }

// kty = "RSA"（RS256: Google・Microsoft・Kakao）/ "EC"（ES256: LINE の LIFF / SDK）
async function fetchJwks(url, { force = false, kty = "RSA" } = {}) {
  const nowMs = Date.now();
  const cacheKey = `${url}#${kty}`;
  const hit = jwksCache.get(cacheKey);
  if (!force && hit && hit.exp > nowMs && hit.keys.size) return hit.keys;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error("jwks-" + res.status);
  const data = await res.json();
  const m = /max-age=(\d+)/.exec(res.headers.get("cache-control") || "");
  const ttl = Math.min(Math.max(Number(m ? m[1] : 3600), 60), 24 * 3600);
  const keys = new Map();
  for (const jwk of (data && data.keys) || []) {
    if (!jwk || typeof jwk.kid !== "string" || !jwk.kid) continue;
    if (jwk.use && jwk.use !== "sig") continue;
    if (kty === "RSA") {
      if (jwk.kty === "RSA" && jwk.n && jwk.e && (!jwk.alg || jwk.alg === "RS256")) keys.set(jwk.kid, jwk);
    } else if (kty === "EC") {
      if (jwk.kty === "EC" && jwk.crv === "P-256" && jwk.x && jwk.y && (!jwk.alg || jwk.alg === "ES256")) keys.set(jwk.kid, jwk);
    }
  }
  jwksCache.set(cacheKey, { keys, exp: nowMs + ttl * 1000 });
  return keys;
}

// 署名（RS256）だけを確かめて payload を返す。だめなら null
async function verifyRs256Token(jwksUrl, token) {
  if (typeof token !== "string" || !token || token.length > 8192) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  let head, payload;
  try {
    head = b64urlJson(parts[0]);
    payload = b64urlJson(parts[1]);
  } catch (e) {
    return null;
  }
  if (!head || head.alg !== "RS256" || typeof head.kid !== "string" || !head.kid) return null;
  if (head.typ && head.typ !== "JWT") return null;
  if (!payload || typeof payload !== "object") return null;
  let jwk = null;
  try {
    let keys = await fetchJwks(jwksUrl);
    jwk = keys.get(head.kid);
    if (!jwk) {
      keys = await fetchJwks(jwksUrl, { force: true });
      jwk = keys.get(head.kid);
    }
  } catch (e) {
    return null;
  }
  if (!jwk) return null;
  let ok = false;
  try {
    const key = await crypto.subtle.importKey(
      "jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]
    );
    ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlDecode(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
  } catch (e) {
    ok = false;
  }
  if (!ok) return null;
  return payload;
}

// ES256（ECDSA P-256）の id_token を JWKS で確かめて payload を返す（LINE の LIFF / SDK のログイン）。だめなら null
async function verifyEs256Token(jwksUrl, token) {
  if (typeof token !== "string" || !token || token.length > 8192) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  let head, payload;
  try {
    head = b64urlJson(parts[0]);
    payload = b64urlJson(parts[1]);
  } catch (e) {
    return null;
  }
  if (!head || head.alg !== "ES256" || typeof head.kid !== "string" || !head.kid) return null;
  if (head.typ && head.typ !== "JWT") return null;
  if (!payload || typeof payload !== "object") return null;
  let jwk = null;
  try {
    let keys = await fetchJwks(jwksUrl, { kty: "EC" });
    jwk = keys.get(head.kid);
    if (!jwk) {
      keys = await fetchJwks(jwksUrl, { force: true, kty: "EC" });
      jwk = keys.get(head.kid);
    }
  } catch (e) {
    return null;
  }
  if (!jwk) return null;
  const ok = await verifyEs256(jwk, `${parts[0]}.${parts[1]}`, b64urlDecode(parts[2]));
  return ok ? payload : null;
}

// HS256（HMAC-SHA-256）の id_token を共通鍵（LINE はチャネルシークレット）で確かめて payload を返す。だめなら null
//   LINE の Web ログイン（認可コードフロー）の id_token は HS256 で、ヘッダーに kid が無い
async function verifyHs256Token(secret, token) {
  if (typeof secret !== "string" || !secret) return null;
  if (typeof token !== "string" || !token || token.length > 8192) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  let head, payload;
  try {
    head = b64urlJson(parts[0]);
    payload = b64urlJson(parts[1]);
  } catch (e) {
    return null;
  }
  if (!head || head.alg !== "HS256") return null;
  if (head.typ && head.typ !== "JWT") return null;
  if (!payload || typeof payload !== "object") return null;
  let ok = false;
  try {
    const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    ok = await crypto.subtle.verify("HMAC", key, b64urlDecode(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
  } catch (e) {
    ok = false;
  }
  return ok ? payload : null;
}

// LINE の id_token: ヘッダーの alg で振り分ける（HS256 = Web ログイン / ES256 = LIFF・SDK）。それ以外の alg は受け付けない
async function verifyLineIdToken(cfg, token) {
  if (typeof token !== "string" || !token) return null;
  const i = token.indexOf(".");
  if (i <= 0) return null;
  let head = null;
  try { head = b64urlJson(token.slice(0, i)); } catch (e) { head = null; }
  if (!head || typeof head.alg !== "string") return null;
  if (head.alg === "HS256") return verifyHs256Token(cfg.clientSecret, token);
  if (head.alg === "ES256") return verifyEs256Token(cfg.jwksUrl, token);
  return null;
}

function tokenTimesOk(payload, now) {
  if (typeof payload.exp !== "number" || payload.exp <= now) return false;
  if (typeof payload.iat === "number" && payload.iat > now + 60) return false;
  if (typeof payload.nbf === "number" && payload.nbf > now + 60) return false;
  return true;
}

// ---------- プロフィール検証（プロバイダごと） ----------
// 返り値: { ok: true, profile: { subject, email, emailVerified, displayName, photoUrl } } | { ok: false, status, error }
//   displayName / photoUrl は表示用（worker.js が auth_identities の display_name / photo_url に保存し、GET /session/me で返す）。
//   プロバイダごとに項目名が違うので、ここでそろえてサニタイズしてから返す（名前は 100 文字・制御文字なし、URL は https:// だけ）。
function profileFields({ name, picture } = {}) {
  return { displayName: sanitizeDisplayName(name), photoUrl: sanitizePhotoUrl(picture) };
}

export async function completeOAuthProfile(env, provider, { code, verifier, nonce }) {
  const cfg = oauthProviderConfig(env, provider);
  if (!cfg || !cfg.clientId || !cfg.clientSecret) return { ok: false, status: 503, error: "not-configured" };
  const now = Math.floor(Date.now() / 1000);

  if (provider === "google") {
    const tok = await tokenRequest(env, "google", { code, code_verifier: verifier });
    if (!tok.ok) return { ok: false, status: 502, error: "upstream" };
    const idToken = typeof tok.data.id_token === "string" ? tok.data.id_token : "";
    if (!idToken) return { ok: false, status: 401, error: "invalid-id-token" };
    const payload = await verifyRs256Token(cfg.jwksUrl, idToken);
    if (!payload) return { ok: false, status: 401, error: "invalid-id-token" };
    if (payload.iss !== "https://accounts.google.com" && payload.iss !== "accounts.google.com") {
      return { ok: false, status: 401, error: "invalid-id-token" };
    }
    if (payload.aud !== cfg.clientId) return { ok: false, status: 401, error: "invalid-id-token" };
    if (!tokenTimesOk(payload, now)) return { ok: false, status: 401, error: "invalid-id-token" };
    if (!constantTimeEqualString(payload.nonce, nonce)) return { ok: false, status: 400, error: "invalid-nonce" };
    const subject = typeof payload.sub === "string" ? payload.sub : "";
    if (!subject || subject.length > 255) return { ok: false, status: 401, error: "invalid-id-token" };
    const email = normalizeEmail(payload.email);
    if (payload.email_verified !== true || !isValidEmail(email)) {
      return { ok: false, status: 403, error: "email-not-verified" };
    }
    // 表示用の名前とアイコン（Google は id_token の name / picture。profile スコープで入る）
    return { ok: true, profile: { subject, email, emailVerified: true, ...profileFields({ name: payload.name, picture: payload.picture }) } };
  }

  if (provider === "github") {
    const tok = await tokenRequest(env, "github", { code, code_verifier: verifier });
    if (!tok.ok) return { ok: false, status: 502, error: "upstream" };
    const accessToken = typeof tok.data.access_token === "string" ? tok.data.access_token : "";
    if (!accessToken) return { ok: false, status: 502, error: "upstream" };
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "sk-hub-auth",
      "X-GitHub-Api-Version": "2022-11-28"
    };
    let userRes;
    try { userRes = await fetch(`${cfg.apiUrl}/user`, { headers }); } catch (e) { return { ok: false, status: 502, error: "upstream" }; }
    if (!userRes.ok) return { ok: false, status: 502, error: "upstream" };
    const user = await userRes.json().catch(() => null);
    const id = user && (typeof user.id === "number" || typeof user.id === "string") ? String(user.id) : "";
    if (!/^\d{1,20}$/.test(id)) return { ok: false, status: 401, error: "invalid-profile" };
    let emailsRes;
    try { emailsRes = await fetch(`${cfg.apiUrl}/user/emails`, { headers }); } catch (e) { return { ok: false, status: 502, error: "upstream" }; }
    if (!emailsRes.ok) return { ok: false, status: 502, error: "upstream" };
    const list = await emailsRes.json().catch(() => null);
    const primary = Array.isArray(list)
      ? list.find((e) => e && e.primary === true && e.verified === true && typeof e.email === "string" && isValidEmail(e.email))
      : null;
    if (!primary) return { ok: false, status: 403, error: "email-not-verified" };
    // 表示用の名前とアイコン（GitHub は /user の name（無ければ login）/ avatar_url）
    return {
      ok: true,
      profile: {
        subject: id, email: normalizeEmail(primary.email), emailVerified: true,
        ...profileFields({ name: (user && (str(user.name) || str(user.login))), picture: user && user.avatar_url })
      }
    };
  }

  if (provider === "microsoft") {
    const tok = await tokenRequest(env, "microsoft", { code, code_verifier: verifier });
    if (!tok.ok) return { ok: false, status: 502, error: "upstream" };
    const idToken = typeof tok.data.id_token === "string" ? tok.data.id_token : "";
    if (!idToken) return { ok: false, status: 401, error: "invalid-id-token" };
    const payload = await verifyRs256Token(cfg.jwksUrl, idToken);
    if (!payload) return { ok: false, status: 401, error: "invalid-id-token" };
    if (payload.aud !== cfg.clientId) return { ok: false, status: 401, error: "invalid-id-token" };
    if (!tokenTimesOk(payload, now)) return { ok: false, status: 401, error: "invalid-id-token" };
    // v2.0 の iss はユーザーのテナント ID を含む: https://login.microsoftonline.com/{tid}/v2.0
    const tid = typeof payload.tid === "string" ? payload.tid : "";
    if (!/^[0-9a-fA-F-]{36}$/.test(tid)) return { ok: false, status: 401, error: "invalid-id-token" };
    if (payload.iss !== `https://login.microsoftonline.com/${tid}/v2.0`) return { ok: false, status: 401, error: "invalid-id-token" };
    if (cfg.tenant === "consumers" && tid.toLowerCase() !== MICROSOFT_CONSUMER_TID) {
      return { ok: false, status: 401, error: "invalid-id-token" };
    }
    if (cfg.tenant !== "common" && cfg.tenant !== "organizations" && cfg.tenant !== "consumers"
      && cfg.tenant.toLowerCase() !== tid.toLowerCase()) {
      return { ok: false, status: 401, error: "invalid-id-token" };
    }
    if (!constantTimeEqualString(payload.nonce, nonce)) return { ok: false, status: 400, error: "invalid-nonce" };
    const subject = (typeof payload.oid === "string" && payload.oid) ? payload.oid
      : (typeof payload.sub === "string" ? payload.sub : "");
    if (!subject || subject.length > 255) return { ok: false, status: 401, error: "invalid-id-token" };
    let email = normalizeEmail(payload.email);
    if (!isValidEmail(email)) email = normalizeEmail(payload.preferred_username);
    if (!isValidEmail(email)) return { ok: false, status: 403, error: "email-not-verified" };
    // Entra ID は email_verified を出さない。xms_edov（メールドメインの所有者確認済み）を確認の根拠にする
    const verified = payload.email_verified === true || payload.xms_edov === true;
    if (!verified) return { ok: false, status: 403, error: "email-not-verified" };
    // 表示用の名前（Entra ID の id_token は name を持つ。アイコンは id_token に無いので取れない範囲で空）
    return { ok: true, profile: { subject, email, emailVerified: true, ...profileFields({ name: payload.name }) } };
  }

  if (provider === "line" || provider === "kakao") {
    const tok = await tokenRequest(env, provider, { code, code_verifier: verifier });
    if (!tok.ok) return { ok: false, status: 502, error: "upstream" };
    const idToken = typeof tok.data.id_token === "string" ? tok.data.id_token : "";
    if (!idToken) return { ok: false, status: 401, error: "invalid-id-token" };
    // 署名の検証: LINE は HS256（Web ログイン・チャネルシークレット）か ES256（LIFF / SDK・JWKS）、Kakao は RS256（JWKS）
    const payload = provider === "line"
      ? await verifyLineIdToken(cfg, idToken)
      : await verifyRs256Token(cfg.jwksUrl, idToken);
    if (!payload) return { ok: false, status: 401, error: "invalid-id-token" };
    if (payload.iss !== cfg.issuer) return { ok: false, status: 401, error: "invalid-id-token" };
    if (payload.aud !== cfg.clientId) return { ok: false, status: 401, error: "invalid-id-token" };
    if (!tokenTimesOk(payload, now)) return { ok: false, status: 401, error: "invalid-id-token" };
    if (!constantTimeEqualString(payload.nonce, nonce)) return { ok: false, status: 400, error: "invalid-nonce" };
    const subject = typeof payload.sub === "string" ? payload.sub : "";
    if (!subject || subject.length > 255) return { ok: false, status: 401, error: "invalid-id-token" };
    // LINE / Kakao はメールを取らない（scope に email を含めない）。email は空・未確認で扱い、auth_identities のメールは更新しない
    // 表示用の名前とアイコン: LINE は name / picture（scope=profile）。Kakao は nickname / picture（無ければ properties の中を見る）
    const props = payload.properties && typeof payload.properties === "object" ? payload.properties : {};
    const name = provider === "kakao" ? (payload.nickname || props.nickname) : payload.name;
    const picture = provider === "kakao" ? (payload.picture || props.profile_image) : payload.picture;
    return {
      ok: true,
      profile: { subject, email: "", emailVerified: false, ...profileFields({ name, picture }) }
    };
  }

  return { ok: false, status: 404, error: "not-found" };
}
