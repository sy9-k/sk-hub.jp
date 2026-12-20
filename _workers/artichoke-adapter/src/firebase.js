// Firebase（Identity Toolkit）と Firestore REST の小道具。
// - ID トークン検証は _workers/sso と同じ accounts:lookup 方式（期限・失効・無効化も見てくれる）
// - Firestore 読み取りは _workers/sso / _workers/hub-id と同じサービスアカウント JWT（SA_PRIVATE_KEY）
// - パスワード検証は Identity Toolkit の accounts:signInWithPassword（SK Hub ID のメール＋パスワード）
// - 生の ID トークン・パスワード・秘密値はログにもレスポンスにも D1 にも残さない
import { HttpError } from "./http.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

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

async function signingKey(env) {
  if (typeof env.SA_PRIVATE_KEY !== "string" || !env.SA_PRIVATE_KEY) {
    throw new HttpError(503, "firebase_not_configured", "SA_PRIVATE_KEY is not configured.");
  }
  try {
    return await crypto.subtle.importKey("pkcs8", pemToDer(env.SA_PRIVATE_KEY), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  } catch {
    throw new HttpError(503, "firebase_not_configured", "SA_PRIVATE_KEY could not be read.");
  }
}

async function signJwt(env, claims) {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(claims));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await signingKey(env), enc.encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(sig)}`;
}

// Firestore を読むための、サービスアカウントのアクセストークン（寿命の半分くらいまで使い回す）
let accessCache = { token: "", exp: 0, cacheKey: "" };
async function accessToken(env) {
  if (typeof env.SA_EMAIL !== "string" || !env.SA_EMAIL) throw new HttpError(503, "firebase_not_configured", "SA_EMAIL is not configured.");
  if (typeof env.FIREBASE_PROJECT !== "string" || !env.FIREBASE_PROJECT) throw new HttpError(503, "firebase_not_configured", "FIREBASE_PROJECT is not configured.");
  const cacheKey = `${env.SA_EMAIL}|${env.FIREBASE_PROJECT}`;
  const now = Math.floor(Date.now() / 1000);
  if (accessCache.token && accessCache.cacheKey === cacheKey && accessCache.exp - 300 > now) return accessCache.token;
  const assertion = await signJwt(env, {
    iss: env.SA_EMAIL, sub: env.SA_EMAIL, aud: "https://oauth2.googleapis.com/token",
    scope: "https://www.googleapis.com/auth/datastore", iat: now, exp: now + 3600,
  });
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  if (!res.ok) throw new HttpError(502, "firebase_unavailable", "Could not obtain Firestore access token.");
  const data = await res.json().catch(() => ({}));
  if (!data.access_token) throw new HttpError(502, "firebase_unavailable", "Firestore access token was missing.");
  accessCache = { token: data.access_token, exp: now + (Number(data.expires_in) || 3600), cacheKey };
  return accessCache.token;
}

// ID トークンを Firebase に確かめてもらう（accounts:lookup）。使えないトークンは null。
// 返り値: { uid, disabled, email, emailVerified, displayName, providers }
export async function lookupIdToken(env, idToken) {
  if (typeof env.FIREBASE_API_KEY !== "string" || !env.FIREBASE_API_KEY) {
    throw new HttpError(503, "firebase_not_configured", "FIREBASE_API_KEY is not configured.");
  }
  const url = `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idToken }),
  });
  if (res.status === 400 || res.status === 401 || res.status === 403) return null; // 期限切れ・失効・不正
  if (!res.ok) throw new HttpError(502, "firebase_unavailable", "Could not verify Firebase ID token.");
  const data = await res.json().catch(() => ({}));
  const user = data.users && data.users[0];
  if (!user || typeof user.localId !== "string" || !user.localId) return null;
  const providers = (user.providerUserInfo || []).map((p) => p && p.providerId).filter(Boolean);
  return {
    uid: user.localId,
    disabled: !!user.disabled,
    email: typeof user.email === "string" ? user.email : "",
    emailVerified: !!user.emailVerified,
    displayName: typeof user.displayName === "string" ? user.displayName : "",
    providers,
  };
}

// 署名検証は accounts:lookup に任せ、ここでは sign_in_provider を読むためだけに payload をデコードする
export function jwtPayload(idToken) {
  try {
    const part = String(idToken).split(".")[1];
    if (!part) return null;
    const padded = part.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (part.length % 4)) % 4);
    const raw = atob(padded);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return JSON.parse(dec.decode(bytes));
  } catch {
    return null;
  }
}

// SK Hub ID（メール＋パスワード）の検証。Identity Toolkit の accounts:signInWithPassword に照合する。
// 成功: { ok:true, localId } / 資格情報の誤り: { ok:false } / 通信・設定異常: HttpError(5xx)
// パスワード・ID トークンは返さない・保存しない・ログに出さない。
export async function signInWithPassword(env, email, password) {
  if (typeof env.FIREBASE_API_KEY !== "string" || !env.FIREBASE_API_KEY) {
    throw new HttpError(503, "firebase_not_configured", "FIREBASE_API_KEY is not configured.");
  }
  if (typeof email !== "string" || !email || typeof password !== "string" || !password) return { ok: false };
  const url = `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  if (res.status === 400 || res.status === 401 || res.status === 403) return { ok: false };
  if (!res.ok) throw new HttpError(502, "firebase_unavailable", "Could not verify credentials.");
  const data = await res.json().catch(() => ({}));
  const localId = typeof data.localId === "string" ? data.localId : "";
  return localId ? { ok: true, localId } : { ok: false };
}

// ---------- Firestore（REST・サービスアカウント） ----------

function fsBase(env) {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT)}/databases/(default)/documents`;
}

export async function firestoreDocExists(env, docPath) {
  const res = await fetch(`${fsBase(env)}/${docPath}`, {
    headers: { Authorization: `Bearer ${await accessToken(env)}` },
  });
  if (res.status === 404) return false;
  if (!res.ok) throw new HttpError(502, "firestore_unavailable", "Could not read Firestore.");
  return true;
}

// hub_identities/{identity_uid}.accountUid（未連携・未作成なら null）
export async function readHubIdentityAccountUid(env, identityUid) {
  const res = await fetch(`${fsBase(env)}/hub_identities/${encodeURIComponent(identityUid)}`, {
    headers: { Authorization: `Bearer ${await accessToken(env)}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new HttpError(502, "firestore_unavailable", "Could not read Firestore.");
  const doc = await res.json().catch(() => ({}));
  const value = doc && doc.fields && doc.fields.accountUid && doc.fields.accountUid.stringValue;
  return typeof value === "string" && value ? value : null;
}
