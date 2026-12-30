// SK Hub Auth（auth.sk-hub.jp）— トークン検証と、新旧両対応（dual verify）の共通ヘルパ
//
// これは Step 2 で 7 Worker（sso / hub-id / billing / support / admin invite-mail / artichoke-adapter / pickle-bridge）が
// 各自の verifyIdToken を置き換えるための雛形。いまは この Worker の /session/me だけが使っている。
//
//   import { verifyAnyToken, bearer } from "../../auth/src/verify.js";
//   const principal = await verifyAnyToken(env, bearer(request));
//   if (!principal) return json(401, { error: "invalid-token" });
//   principal.uid / principal.email / principal.emailVerified / principal.loginProvider / principal.source ("auth" | "firebase")
//
// ・新 Auth のトークン（ES256）… auth.sk-hub.jp/.well-known/jwks.json の公開鍵で署名を確かめる（秘密鍵は要らない）
// ・Firebase の ID トークン（RS256）… Google の公開鍵（JWKS）で署名を確かめる（移行中の並行稼働用。Firebase を閉じたら消す）
// ・どちらも、だめなら null。トークンの値はログに出さない。

import { b64urlDecode, b64urlJson } from "./jwt.js";
import {
  authIssuer, authAudience, audMatches, isValidUid, normalizeEmail,
  normalizeAuthPrincipal, normalizeFirebasePrincipal, LOGIN_PROVIDERS
} from "./claims.js";

const GOOGLE_JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const DEFAULT_AUTH_JWKS_URL = "https://auth.sk-hub.jp/.well-known/jwks.json";
const DEFAULT_FIREBASE_PROJECT = "y-filter-systems";

export function bearer(request) {
  const header = request.headers.get("Authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : "";
}

// トークンのヘッダーだけを読む（署名の確認はしない。alg で新旧どちらの検証に進むか決めるためだけ）
export function peekHeader(token) {
  if (typeof token !== "string" || !token || token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  try {
    const head = b64urlJson(parts[0]);
    return head && typeof head === "object" ? head : null;
  } catch (e) {
    return null;
  }
}

// ---------- 新 Auth の公開鍵（JWKS） ----------
let authJwksCache = { url: "", keys: new Map(), exp: 0 };

export async function authJwks(env, { force = false } = {}) {
  const url = env && typeof env.AUTH_JWKS_URL === "string" && env.AUTH_JWKS_URL ? env.AUTH_JWKS_URL : DEFAULT_AUTH_JWKS_URL;
  const nowMs = Date.now();
  if (!force && authJwksCache.url === url && authJwksCache.exp > nowMs && authJwksCache.keys.size) return authJwksCache;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error("jwks-" + res.status);
  const data = await res.json();
  const m = /max-age=(\d+)/.exec(res.headers.get("cache-control") || "");
  const ttl = Math.min(Math.max(Number(m ? m[1] : 300), 60), 3600);
  const keys = new Map();
  for (const jwk of data.keys || []) {
    if (jwk && typeof jwk.kid === "string" && jwk.kty === "EC" && jwk.crv === "P-256" && jwk.x && jwk.y
      && (!jwk.alg || jwk.alg === "ES256") && (!jwk.use || jwk.use === "sig")) keys.set(jwk.kid, jwk);
  }
  authJwksCache = { url, keys, exp: nowMs + ttl * 1000 };
  return authJwksCache;
}

async function verifyWithJwk(jwk, signingInput, sigBytes) {
  try {
    const key = await crypto.subtle.importKey(
      "jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, ext: true },
      { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]
    );
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, sigBytes, new TextEncoder().encode(signingInput));
  } catch (e) {
    return false;
  }
}

// 新 Auth のアクセストークン（ES256）を確かめる。だめなら null
//   jwks … 検証に使う公開鍵の Map（kid → 公開 JWK）。この Worker 自身は localPublicJwks(env) を渡す。
//          渡さないときは AUTH_JWKS_URL（既定 auth.sk-hub.jp/.well-known/jwks.json）から取る（他の Worker 用）
export async function verifyAuthToken(env, token, { jwks = null, now = null } = {}) {
  if (typeof token !== "string" || !token || token.length > 4096) return null;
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

  let keys = jwks;
  let fetched = false;
  if (!keys) {
    try {
      keys = (await authJwks(env)).keys;
      fetched = true;
    } catch (e) {
      return null;
    }
  }
  let jwk = keys.get(head.kid);
  if (!jwk && fetched) {
    // 鍵が回った直後かもしれないので、1 回だけ取り直す
    try {
      keys = (await authJwks(env, { force: true })).keys;
      jwk = keys.get(head.kid);
    } catch (e) {
      return null;
    }
  }
  if (!jwk) return null;

  const ok = await verifyWithJwk(jwk, `${parts[0]}.${parts[1]}`, b64urlDecode(parts[2]));
  if (!ok) return null;

  const nowSec = Number.isFinite(now) ? now : Math.floor(Date.now() / 1000);
  if (payload.iss !== authIssuer(env)) return null;
  if (!audMatches(payload.aud, authAudience(env))) return null;
  if (payload.token_use !== "access") return null; // リフレッシュ用のトークンはアクセストークンとして受け付けない
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) return null;
  if (typeof payload.iat !== "number" || payload.iat > nowSec + 60) return null;
  const uid = typeof payload.sub === "string" ? payload.sub : "";
  if (!isValidUid(uid)) return null;
  return normalizeAuthPrincipal(payload);
}

// ---------- Firebase の ID トークン（RS256。移行中の並行稼働用） ----------
let fbJwksCache = { url: "", keys: new Map(), exp: 0 };

async function firebaseJwks(env, { force = false } = {}) {
  const url = env && typeof env.FIREBASE_JWKS_URL === "string" && env.FIREBASE_JWKS_URL ? env.FIREBASE_JWKS_URL : GOOGLE_JWKS_URL;
  const nowMs = Date.now();
  if (!force && fbJwksCache.url === url && fbJwksCache.exp > nowMs && fbJwksCache.keys.size) return fbJwksCache;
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
  fbJwksCache = { url, keys, exp: nowMs + ttl * 1000 };
  return fbJwksCache;
}

export async function verifyFirebaseToken(env, token) {
  if (typeof token !== "string" || !token || token.length > 4096) return null;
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

  let set, jwk;
  try {
    set = await firebaseJwks(env);
    jwk = set.keys.get(head.kid);
    if (!jwk) {
      set = await firebaseJwks(env, { force: true });
      jwk = set.keys.get(head.kid);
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
    ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5", key, b64urlDecode(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
    );
  } catch (e) {
    ok = false;
  }
  if (!ok) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  const project = env && typeof env.FIREBASE_PROJECT === "string" && env.FIREBASE_PROJECT ? env.FIREBASE_PROJECT : DEFAULT_FIREBASE_PROJECT;
  if (payload.aud !== project) return null;
  if (payload.iss !== `https://securetoken.google.com/${project}`) return null;
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) return null;
  if (typeof payload.iat !== "number" || payload.iat > nowSec + 60) return null;
  const uid = typeof payload.sub === "string" ? payload.sub : "";
  if (!isValidUid(uid)) return null;
  if (payload.user_id && payload.user_id !== uid) return null;

  return normalizeFirebasePrincipal(payload);
}

// ---------- 新旧両対応（dual verify） ----------
// トークンのヘッダーを見て、新 Auth（ES256）か Firebase（RS256）かを振り分け、同じ形（principal）で返す。
//   ・匿名（Windows の端末トークン・lyrics など）と unknown・旧 0F8 は、allowAnonymous: true のとき以外は受け付けない
//   ・オプション allowAnonymous: true … 匿名トークンもそのまま principal で返す（既存の匿名の API 用）
export async function verifyAnyToken(env, token, { allowAnonymous = false, jwks = null } = {}) {
  const head = peekHeader(token);
  if (!head) return null;
  let principal = null;
  if (head.alg === "ES256") principal = await verifyAuthToken(env, token, { jwks });
  else if (head.alg === "RS256") principal = await verifyFirebaseToken(env, token);
  if (!principal) return null;
  const p = principal.loginProvider;
  if (p === LOGIN_PROVIDERS.ANONYMOUS || p === LOGIN_PROVIDERS.UNKNOWN || p === LOGIN_PROVIDERS.OF8) {
    return allowAnonymous ? principal : null;
  }
  return principal;
}
