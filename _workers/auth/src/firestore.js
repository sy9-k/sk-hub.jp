// SK Hub Auth（auth.sk-hub.jp）— Firestore の読み取り（移行中だけ: hub_identities と accounts/{uid} の実在確認）
//
// ・SK Hub ID のログインで既存の sk_uid を引き継ぐため、_workers/hub-id と同じサービスアカウント
//   （SA_EMAIL・シークレット SA_PRIVATE_KEY）で Firestore REST（datastore スコープ）を読む。**読み取りだけ**（書き込まない）
// ・hub_identities・accounts が D1 に移ったら（Step 6b）、このファイルは不要になる
// ・SA_PRIVATE_KEY の値・アクセストークンはログ・レスポンス・エラーに載せない

import { b64url } from "./jwt.js";

const enc = new TextEncoder();
const SA_SCOPES = "https://www.googleapis.com/auth/datastore";
export const SA_SCOPE_DATASTORE = SA_SCOPES;
export const SA_SCOPE_IDENTITY_TOOLKIT = "https://www.googleapis.com/auth/identitytoolkit";

function fsBase(env) {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT)}/databases/(default)/documents`;
}

export function hasFirestoreAccess(env) {
  return !!(env
    && typeof env.SA_EMAIL === "string" && env.SA_EMAIL
    && typeof env.SA_PRIVATE_KEY === "string" && env.SA_PRIVATE_KEY
    && typeof env.FIREBASE_PROJECT === "string" && env.FIREBASE_PROJECT);
}

// PEM（-----BEGIN PRIVATE KEY----- …）→ ArrayBuffer。シークレットに \n の文字のまま入っていても読めるようにする
function pemToDer(pem) {
  const body = String(pem)
    .split("\\n").join("\n")
    .replace("-----BEGIN PRIVATE KEY-----", "")
    .replace("-----END PRIVATE KEY-----", "")
    .split(/[ \n\r\t]+/).join("");
  const raw = atob(body);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out.buffer;
}

let saKeyCache = null;
async function signingKey(env) {
  if (!saKeyCache || saKeyCache.pem !== env.SA_PRIVATE_KEY) {
    const key = await crypto.subtle.importKey(
      "pkcs8", pemToDer(env.SA_PRIVATE_KEY),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]
    );
    saKeyCache = { pem: env.SA_PRIVATE_KEY, key };
  }
  return saKeyCache.key;
}

async function signAssertion(env, now, scope) {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({
    iss: env.SA_EMAIL, sub: env.SA_EMAIL, aud: "https://oauth2.googleapis.com/token",
    scope, iat: now, exp: now + 3600
  }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await signingKey(env), enc.encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(sig)}`;
}

// scope ごとにアクセストークンをキャッシュする（datastore = Firestore 読み取り／identitytoolkit = 無効化の確認）
const tokenCache = new Map(); // scope -> { key, token, exp }
export async function saAccessToken(env, scope = SA_SCOPES) {
  const now = Math.floor(Date.now() / 1000);
  // キャッシュのキーは秘密鍵の SHA-256（鍵を入れ替えたら別のキーになる。秘密鍵そのものは持たない）
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(env.SA_PRIVATE_KEY)));
  let hex = "";
  for (const b of digest) hex += b.toString(16).padStart(2, "0");
  const key = `${env.SA_EMAIL}|${scope}|${hex}`;
  const cached = tokenCache.get(scope);
  if (cached && cached.key === key && cached.token && cached.exp - 300 > now) return cached.token;
  const assertion = await signAssertion(env, now, scope);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion })
  });
  if (!res.ok) throw new Error("oauth-" + res.status);
  const data = await res.json().catch(() => ({}));
  if (typeof data.access_token !== "string" || !data.access_token) throw new Error("oauth-no-token");
  tokenCache.set(scope, { key, token: data.access_token, exp: now + (Number(data.expires_in) || 3600) });
  return data.access_token;
}

async function accessToken(env) {
  return saAccessToken(env, SA_SCOPES);
}

function fromFsValue(v) {
  if (!v || typeof v !== "object") return null;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return v.booleanValue === true;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("timestampValue" in v) return v.timestampValue;
  if ("nullValue" in v) return null;
  return null;
}

function fromFsFields(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = fromFsValue(v);
  return out;
}

// ドキュメントを 1 件読む（無ければ null）
async function getDoc(env, path) {
  const res = await fetch(`${fsBase(env)}/${path}`, {
    headers: { Authorization: `Bearer ${await accessToken(env)}`, Accept: "application/json" }
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("firestore-" + res.status);
  const doc = await res.json().catch(() => ({}));
  return fromFsFields(doc && doc.fields);
}

// hub_identities/{identity_uid}（無ければ null）
export async function readHubIdentity(env, identityUid) {
  const f = await getDoc(env, `hub_identities/${encodeURIComponent(identityUid)}`);
  if (!f) return null;
  return {
    status: typeof f.status === "string" && f.status ? f.status : "active",
    accountUid: typeof f.accountUid === "string" && f.accountUid ? f.accountUid : null
  };
}

// accounts/{uid} が実在するか
export async function firestoreAccountExists(env, uid) {
  return (await getDoc(env, `accounts/${encodeURIComponent(uid)}`)) !== null;
}
