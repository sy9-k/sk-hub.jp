// SK Hub Support チャットの認証（_workers/support/src/auth.js）
//   ・Firebase Auth（y-filter-systems）の ID トークンを Firebase の公開鍵（JWKS）で確かめる（_workers/pickle-bridge と同じ方式）
//   ・管理者（開発者）かどうかは、そのトークンで Firestore の config/developers を読めるかで確かめる
//     （Firestore のルールで、登録された本人だけが読める。招待メールの _workers/admin/src/invite-mail.js と同じ確かめ方）
//   ・トークン・本文・秘密値はログにもレスポンスにも出さない
//   ・dual verify（Step 2）: 新 Auth（auth.sk-hub.jp）の ES256 アクセストークンは _workers/auth/src/verify.js の
//     verifyAnyToken で確かめる（verifyToken）。Firebase の ID トークンは今までどおり verifyIdToken

import { verifyAnyToken, peekHeader } from "../../auth/src/verify.js";
import { isDeveloper as dataIsDeveloper } from "../../hub-data/src/data-client.js";

const GOOGLE_JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const DEFAULT_PROJECT = "y-filter-systems";

const enc = new TextEncoder();

export function projectId(env) {
  return typeof env.FIREBASE_PROJECT === "string" && env.FIREBASE_PROJECT ? env.FIREBASE_PROJECT : DEFAULT_PROJECT;
}

export function bearer(request) {
  const header = request.headers.get("Authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : "";
}

function b64urlDecode(part) {
  const pad = part.length % 4 ? "=".repeat(4 - (part.length % 4)) : "";
  const b64 = part.split("-").join("+").split("_").join("/") + pad;
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function b64urlJson(part) {
  return JSON.parse(new TextDecoder().decode(b64urlDecode(part)));
}

function isValidSub(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 128
    && !value.includes("/") && value !== "." && value !== ".." && !/^__.*__$/.test(value);
}

// ---------- Firebase ID トークンの検証（JWKS。_workers/pickle-bridge と同じ方式） ----------

let jwksCache = { url: "", keys: new Map(), exp: 0 };

async function googleJwks(env, { force = false } = {}) {
  const url = typeof env.JWKS_URL === "string" && env.JWKS_URL ? env.JWKS_URL : GOOGLE_JWKS_URL;
  const nowMs = Date.now();
  if (!force && jwksCache.url === url && jwksCache.exp > nowMs && jwksCache.keys.size) return jwksCache;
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
  jwksCache = { url, keys, exp: nowMs + ttl * 1000 };
  return jwksCache;
}

// Firebase の ID トークンを確かめる。だめなら null。
//   alg RS256 / kid / 署名 / aud（プロジェクト ID）/ iss（securetoken.google.com/<project>）/ exp・iat / sub（UID）
//   返り値: { uid, email, emailVerified, provider }
export async function verifyIdToken(env, token) {
  if (typeof token !== "string" || !token || token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  let head, payload;
  try {
    head = b64urlJson(parts[0]);
    payload = b64urlJson(parts[1]);
  } catch {
    return null;
  }
  if (!head || head.alg !== "RS256" || typeof head.kid !== "string" || !head.kid) return null;
  if (head.typ && head.typ !== "JWT") return null;
  if (!payload || typeof payload !== "object") return null;

  let set;
  let jwk;
  try {
    set = await googleJwks(env);
    jwk = set.keys.get(head.kid);
    if (!jwk) {
      // 鍵が回った直後かもしれないので、1 回だけ取り直す
      set = await googleJwks(env, { force: true });
      jwk = set.keys.get(head.kid);
    }
  } catch {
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
      "RSASSA-PKCS1-v1_5", key, b64urlDecode(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`)
    );
  } catch {
    ok = false;
  }
  if (!ok) return null;

  const now = Math.floor(Date.now() / 1000);
  const project = projectId(env);
  if (payload.aud !== project) return null;
  if (payload.iss !== `https://securetoken.google.com/${project}`) return null;
  if (typeof payload.exp !== "number" || payload.exp <= now) return null;
  if (typeof payload.iat !== "number" || payload.iat > now + 60) return null;
  const uid = typeof payload.sub === "string" ? payload.sub : "";
  if (!isValidSub(uid)) return null;
  if (payload.user_id && payload.user_id !== uid) return null;

  const fb = payload.firebase && typeof payload.firebase === "object" ? payload.firebase : {};
  return {
    uid,
    email: typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "",
    emailVerified: payload.email_verified === true,
    provider: String(fb.sign_in_provider || ""),
  };
}

// dual verify（Step 2）: トークンを確かめて { uid, email, emailVerified, provider, source } を返す（だめなら null）。
//   ・新 Auth のアクセストークン（ES256）… verifyAnyToken。source: "auth"（provider は login_provider）
//   ・Firebase の ID トークン（RS256）… 今までどおり verifyIdToken。source: "firebase"
export async function verifyToken(env, token) {
  const head = peekHeader(token);
  if (head && head.alg === "ES256") {
    const p = await verifyAnyToken(env, token);
    if (!p) return null;
    return {
      uid: p.uid,
      email: p.email,
      emailVerified: p.emailVerified === true,
      provider: p.loginProvider,
      source: "auth"
    };
  }
  const v = await verifyIdToken(env, token);
  return v ? { ...v, source: "firebase" } : null;
}

// 管理者（開発者）チェック（Phase 5-A: data.sk-hub.jp の内部 API）。
//   verified は verifyToken の返り値 { uid, provider, source }。Firebase 表記（google.com 等）は login_provider へ写像する。
//   → { ok: true } | { ok: false, status: 403 | 502, error }
function toLoginProvider(verified) {
  const raw = String((verified && verified.provider) || "");
  if (verified && verified.source === "auth") return raw;
  if (raw === "google.com") return "google";
  if (raw === "github.com") return "github";
  if (raw === "microsoft.com") return "microsoft";
  if (raw === "password") return "hub_id";
  return raw.endsWith(".com") ? raw.slice(0, -4) : raw;
}
export async function checkDeveloper(env, verified) {
  const uid = verified && typeof verified.uid === "string" ? verified.uid : "";
  if (!uid) return { ok: false, status: 403, error: "not-developer" };
  let dev = false;
  try {
    dev = await dataIsDeveloper(env, uid, toLoginProvider(verified));
  } catch {
    return { ok: false, status: 502, error: "data" };
  }
  return dev ? { ok: true } : { ok: false, status: 403, error: "not-developer" };
}
