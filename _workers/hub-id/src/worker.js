// SK Hub ID の broker（https://hub-id.sk-hub.jp/）
// SK Hub ID（Firebase Authentication のメール＋パスワード。identity_uid）でログインした人の ID トークンを確かめ、
// 連携している SK Hub Account（sk_uid）のカスタムトークンを発行する。設計は /_sk-hub-id-design.md（4・5・6章）。
//
//   POST /exchange   Authorization: Bearer <SK Hub ID の Firebase ID トークン>
//     → 連携済み: 200 { token, destination: "account" }（sk_uid のカスタムトークン。claims: sso, hub_id, email, email_verified）
//     → 未連携  : 200 { destination: "hub-id", reason: "unlinked" | "relink" | "create-account" }
//                （create-account … 同じ uid への連携はあるが accounts/{sk_uid} がまだ無い＝/create-account で作り始めて規約同意の前の状態）
//     ID トークンは Firebase の公開鍵（JWKS）で署名を確かめ、aud・iss・期限・sign_in_provider == "password"・email_verified == true を見る。
//     解決順: ① hub_identities/{identity_uid}.accountUid → ② accounts/{identity_uid} が実在（既存アカウントにパスワードを足した人）
//             → ③ どちらも無ければ未連携
//   POST /create-account  Authorization: Bearer <SK Hub ID の Firebase ID トークン>
//     → SK Hub ID 単体（メール＋パスワードのみ）で新しい SK Hub Account を作り始める。sk_uid は identity_uid と同じ（identity_uid == sk_uid）
//       連携済み・同じ uid の SK Hub Account が実在 → 重複作成せず、そのアカウントのカスタムトークンを返す（200 { token, destination: "account" }）
//       同じメールアドレスの別の SK Hub Account がある → 重複作成せず 409 link-needed（既存の方法でログインして連携してもらう）
//       それ以外（未連携・重複なし）→ 対応表 hub_identities/{identity_uid}.accountUid = identity_uid を保存し、同じ uid のカスタムトークンを返す。
//        クライアントはそのトークンで SK Hub Account のセッションに入り、既存の規約同意画面で accounts/{sk_uid} を作る
//   POST /link       Authorization: Bearer <SK Hub Account の ID トークン>   body: { "hubIdToken": "<SK Hub ID の ID トークン>" }
//     → 対応表 hub_identities/{identity_uid} に accountUid を保存。すでに別の accountUid に紐付いていれば 409 already-linked
//   POST /unlink     Authorization: Bearer <SK Hub Account の ID トークン>   body: { "identityUid": "<identity_uid>" }
//     → 対応表を削除（ほかのログイン方法が残っているときだけ。判定は identity-core.js の unlinkIdentityFromAccount）
//   POST /provision  Phase 1 では未実装（501 not-implemented）。新規作成は /create-account を使う
//   GET  /           動いているかだけ（{ ok: true, service: "sk-hub-id" }）
//
// 設定（wrangler.jsonc の vars とシークレット）は _workers/sso と同じ
//   FIREBASE_API_KEY / FIREBASE_PROJECT / SA_EMAIL、シークレット SA_PRIVATE_KEY（サービスアカウントの秘密鍵）
//   RATE_LIMIT（任意）… Workers の rate limiting のバインド。あれば IP ごとに制限する
//   AUTH_ISSUER / AUTH_AUDIENCE / AUTH_JWKS_URL（任意）… 新 Auth（auth.sk-hub.jp）の dual verify 用。既定値のままでよい
//
// dual verify（Step 2）: Authorization のトークンが新 Auth のアクセストークン（ES256）なら
//   _workers/auth/src/verify.js の verifyAnyToken で確かめる（SK Hub ID の判定は loginProvider === "hub_id" && emailVerified）。
//   Firebase の ID トークン（RS256）は今までどおり verifyIdToken（JWKS）で確かめる。

import {
  HUB_ID_KIND, IDENTITY_STATUS,
  normalizeEmail, isValidEmail, isValidUid,
  isHubIdCredential, newIdentityDoc, linkIdentityToAccount, unlinkIdentityFromAccount, hubIdGrantClaims
} from "./identity-core.js";
import { verifyAnyToken, peekHeader } from "../../auth/src/verify.js";

// account.js の HUB_ID_API を呼ぶサイト（完全一致だけ）。sk-hub.jp は /login/ の同一オリジン完結ログイン、
// account.sk-hub.jp は統合ログイン画面と SK Hub ID の画面。yeorm・obang は sso と同じブランドサイト
const ALLOWED_ORIGINS = ["https://sk-hub.jp", "https://account.sk-hub.jp", "https://yeorm.sk-hub.jp", "https://obang.sk-hub.jp"];
const TOKEN_AUDIENCE = "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit";
const TOKEN_LIFETIME = 3600; // カスタムトークンの寿命（秒。Firebase の上限）
// Firebase ID トークンの署名を確かめる公開鍵（JWKS。kid → RSA の n/e）
const GOOGLE_JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

const enc = new TextEncoder();

function b64url(input) {
  const bytes = typeof input === "string" ? enc.encode(input) : new Uint8Array(input);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).split("+").join("-").split("/").join("_").split("=").join("");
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

// Firestore を読み書きするための、サービスアカウントのアクセストークン（寿命の半分くらいまで使い回す）
//   スコープ: datastore（Firestore REST）と identitytoolkit（/create-account の重複チェックで projects/accounts:lookup を email 指定で呼ぶ）
const SA_SCOPES = "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit";
let accessCache = { token: "", exp: 0 };
async function accessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (accessCache.token && accessCache.exp - 300 > now) return accessCache.token;
  const assertion = await signJwt(env, {
    iss: env.SA_EMAIL, sub: env.SA_EMAIL, aud: "https://oauth2.googleapis.com/token",
    scope: SA_SCOPES, iat: now, exp: now + 3600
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

// ---------- Firebase ID トークンの検証（公開鍵） ----------
let jwksCache = { keys: new Map(), exp: 0 };
async function googleJwks(env, { force = false } = {}) {
  const nowMs = Date.now();
  if (!force && jwksCache.exp > nowMs && jwksCache.keys.size) return jwksCache;
  const res = await fetch(GOOGLE_JWKS_URL, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error("jwks-" + res.status);
  const data = await res.json();
  const m = /max-age=(\d+)/.exec(res.headers.get("cache-control") || "");
  const ttl = Math.min(Math.max(Number(m ? m[1] : 3600), 60), 24 * 3600);
  const keys = new Map();
  for (const jwk of (data.keys || [])) {
    if (jwk && typeof jwk.kid === "string" && jwk.kty === "RSA" && jwk.n && jwk.e
      && (!jwk.alg || jwk.alg === "RS256") && (!jwk.use || jwk.use === "sig")) keys.set(jwk.kid, jwk);
  }
  jwksCache = { keys, exp: nowMs + ttl * 1000 };
  return jwksCache;
}

// Firebase の ID トークンを確かめる。だめなら null。
//   requirePassword: SK Hub ID のトークン（sign_in_provider == "password"・email_verified == true）だけを受け付ける
//   aud … プロジェクト ID / iss … https://securetoken.google.com/<project> / exp・iat / sub（UID）
async function verifyIdToken(env, token, { requirePassword = false } = {}) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  let head, payload;
  try {
    head = b64urlJson(parts[0]);
    payload = b64urlJson(parts[1]);
  } catch (e) { return null; }
  if (!head || head.alg !== "RS256" || typeof head.kid !== "string" || !head.kid) return null;
  if (!payload || typeof payload !== "object") return null;
  if (head.typ && head.typ !== "JWT") return null;

  let set = await googleJwks(env);
  let jwk = set.keys.get(head.kid);
  if (!jwk) {
    // 鍵が回った直後かもしれないので、1 回だけ取り直す
    set = await googleJwks(env, { force: true });
    jwk = set.keys.get(head.kid);
  }
  if (!jwk) return null;

  let ok = false;
  try {
    const key = await crypto.subtle.importKey(
      "jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]
    );
    ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlDecode(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
  } catch (e) { ok = false; }
  if (!ok) return null;

  const now = Math.floor(Date.now() / 1000);
  const project = String(env.FIREBASE_PROJECT || "");
  if (!project) return null;
  if (payload.aud !== project) return null;
  if (payload.iss !== `https://securetoken.google.com/${project}`) return null;
  if (typeof payload.exp !== "number" || payload.exp <= now) return null;
  if (typeof payload.iat !== "number" || payload.iat > now + 60) return null;
  const uid = typeof payload.sub === "string" ? payload.sub : "";
  if (!isValidUid(uid)) return null;
  if (payload.user_id && payload.user_id !== uid) return null;

  const fb = payload.firebase && typeof payload.firebase === "object" ? payload.firebase : {};
  const provider = String(fb.sign_in_provider || "");
  const email = normalizeEmail(payload.email);
  const emailVerified = payload.email_verified === true;
  if (requirePassword) {
    if (!isHubIdCredential({ provider, emailVerified })) return null;
    if (!isValidEmail(email)) return null;
  }
  return { uid, email, emailVerified, provider };
}

// dual verify: 新 Auth のアクセストークン（ES256）は verifyAnyToken、Firebase の ID トークン（RS256）は今までどおり verifyIdToken。
//   返り値は同じ形（{ uid, email, emailVerified, provider }。だめなら null）
//   requirePassword（SK Hub ID のトークンだけ）: Firebase は sign_in_provider == "password" + email_verified、
//   新 Auth は login_provider == "hub_id" + email_verified + メールの形が正しいこと
async function verifyToken(env, token, { requirePassword = false } = {}) {
  const head = peekHeader(token);
  if (head && head.alg === "ES256") {
    const p = await verifyAnyToken(env, token);
    if (!p) return null;
    const email = normalizeEmail(p.email);
    if (requirePassword) {
      if (p.loginProvider !== "hub_id" || p.emailVerified !== true || !isValidEmail(email)) return null;
    }
    return { uid: p.uid, email, emailVerified: p.emailVerified === true, provider: p.loginProvider === "hub_id" ? "password" : p.loginProvider };
  }
  return verifyIdToken(env, token, { requirePassword });
}

// ---------- Firestore（REST・サービスアカウント） ----------
function fsBase(env) {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT)}/databases/(default)/documents`;
}

async function fsFetch(env, method, path, { body, query } = {}) {
  const url = `${fsBase(env)}/${path}${query ? `?${query}` : ""}`;
  const headers = { Authorization: `Bearer ${await accessToken(env)}` };
  if (body) headers["Content-Type"] = "application/json";
  return fetch(url, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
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

function parseIdentity(fields) {
  const f = fromFsFields(fields);
  return {
    kind: typeof f.kind === "string" ? f.kind : "",
    email: typeof f.email === "string" ? f.email : "",
    emailVerified: f.emailVerified === true,
    accountUid: typeof f.accountUid === "string" ? f.accountUid : null,
    status: typeof f.status === "string" ? f.status : IDENTITY_STATUS.ACTIVE,
    createdAt: f.createdAt || null,
    updatedAt: f.updatedAt || null,
    lastSignInAt: f.lastSignInAt || null
  };
}

async function docExists(env, path) {
  const res = await fsFetch(env, "GET", path);
  if (res.status === 404) return false;
  if (!res.ok) throw new Error("firestore-" + res.status);
  return true;
}

async function readIdentity(env, identityUid) {
  if (!isValidUid(identityUid)) return null;
  const res = await fsFetch(env, "GET", `hub_identities/${encodeURIComponent(identityUid)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("firestore-" + res.status);
  const doc = await res.json().catch(() => ({}));
  return parseIdentity(doc && doc.fields);
}

function identityFields(doc) {
  return {
    kind: { stringValue: String(doc.kind || HUB_ID_KIND) },
    email: { stringValue: String(doc.email || "") },
    emailVerified: { booleanValue: doc.emailVerified === true },
    accountUid: doc.accountUid ? { stringValue: String(doc.accountUid) } : { nullValue: null },
    status: { stringValue: String(doc.status || IDENTITY_STATUS.ACTIVE) },
    createdAt: doc.createdAt ? { timestampValue: String(doc.createdAt) } : { nullValue: null },
    updatedAt: doc.updatedAt ? { timestampValue: String(doc.updatedAt) } : { nullValue: null },
    lastSignInAt: doc.lastSignInAt ? { timestampValue: String(doc.lastSignInAt) } : { nullValue: null }
  };
}

const IDENTITY_MASK = ["kind", "email", "emailVerified", "accountUid", "status", "createdAt", "updatedAt", "lastSignInAt"];

async function writeIdentity(env, identityUid, doc) {
  const query = IDENTITY_MASK.map((name) => `updateMask.fieldPaths=${encodeURIComponent(name)}`).join("&");
  const res = await fsFetch(env, "PATCH", `hub_identities/${encodeURIComponent(identityUid)}`, {
    body: { fields: identityFields(doc) }, query
  });
  if (!res.ok) throw new Error("firestore-" + res.status);
}

async function deleteIdentity(env, identityUid) {
  const res = await fsFetch(env, "DELETE", `hub_identities/${encodeURIComponent(identityUid)}`);
  if (res.status === 404) return;
  if (!res.ok) throw new Error("firestore-" + res.status);
}

// Firebase（Identity Toolkit の accounts:lookup）で、アカウントのログイン方法（providerUserInfo）を数える（/unlink 用）
async function lookupUser(env, idToken) {
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idToken })
  });
  if (res.status === 400 || res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new Error("lookup-" + res.status);
  const data = await res.json();
  const user = data.users && data.users[0];
  if (!user || !user.localId) return null;
  return {
    uid: user.localId,
    disabled: !!user.disabled,
    providers: (user.providerUserInfo || []).map((p) => p && p.providerId).filter(Boolean)
  };
}

// ---------- カスタムトークン ----------
async function customToken(env, uid, claims) {
  const now = Math.floor(Date.now() / 1000);
  return signJwt(env, {
    iss: env.SA_EMAIL, sub: env.SA_EMAIL, aud: TOKEN_AUDIENCE, iat: now, exp: now + TOKEN_LIFETIME,
    uid, claims
  });
}

// ---------- CORS・応答 ----------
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
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...(origin ? cors(origin) : { Vary: "Origin" }) }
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

function bearer(request) {
  const m = /^Bearer (.+)$/.exec(request.headers.get("Authorization") || "");
  return m ? m[1].trim() : "";
}

async function readJson(request) {
  try { return await request.json(); } catch (e) { return null; }
}

async function handleExchange(request, env, origin) {
  const token = bearer(request);
  if (!token) return json(401, { error: "no-token" }, origin);
  const hub = await verifyToken(env, token, { requirePassword: true });
  if (!hub) return json(401, { error: "invalid-token" }, origin);

  const existing = await readIdentity(env, hub.uid);
  if (existing && existing.status === IDENTITY_STATUS.DISABLED) return json(403, { error: "disabled" }, origin);

  let accountUid = null;
  let reason = "";
  // ① hub_identities/{identity_uid}.accountUid（対応表）
  if (existing && existing.accountUid) {
    if (await docExists(env, `accounts/${encodeURIComponent(existing.accountUid)}`)) accountUid = existing.accountUid;
    // 同じ uid への連携（/create-account で作り始めた identity_uid == sk_uid）で本体がまだ無いときは、
    // 規約同意の前で作成が途中（または削除済み）なので、新規作成の案内（create-account）に戻す。別の uid への連携が切れているときは relink
    else reason = existing.accountUid === hub.uid ? "create-account" : "relink";
  }
  // ② accounts/{identity_uid} が実在（既存の SK Hub Account にパスワードを足した人。identity_uid == sk_uid）
  if (!accountUid && !reason && await docExists(env, `accounts/${encodeURIComponent(hub.uid)}`)) {
    accountUid = hub.uid;
    // 次回から対応表で解決できるよう、hub_identities にも記録する（書けなくてもログインは続ける）
    try {
      const now = new Date().toISOString();
      const base = existing || newIdentityDoc({ identityUid: hub.uid, email: hub.email, emailVerified: true, now });
      const doc = linkIdentityToAccount({
        ...base, kind: HUB_ID_KIND, email: hub.email, emailVerified: true,
        status: base.status === IDENTITY_STATUS.DISABLED ? IDENTITY_STATUS.ACTIVE : (base.status || IDENTITY_STATUS.ACTIVE)
      }, accountUid, now);
      await writeIdentity(env, hub.uid, doc);
    } catch (e) {
      console.error("hub-id-identity-write-failed", String((e && e.message) || e).slice(0, 80));
    }
  }

  if (accountUid) {
    const claims = hubIdGrantClaims({ email: hub.email, emailVerified: true });
    return json(200, { token: await customToken(env, accountUid, claims), destination: "account" }, origin);
  }
  // ③ 未連携
  return json(200, { destination: "hub-id", reason: reason || "unlinked" }, origin);
}

// 同じメールアドレスの別の SK Hub Account があるか（/create-account の重複作成防止。あれば sk_uid を返す）
//   ① Firebase Auth（Identity Toolkit の projects/accounts:lookup・email 指定）で同じメールの別ユーザーを探し、accounts/{uid} が実在すれば一致
//   ② 対応表 hub_identities を email で引き（runQuery）、別の identity_uid に紐付いた accountUid の accounts が実在すれば一致
//   excludeUid … 呼んでいる SK Hub ID 自身の identity_uid（自分は除く）
async function findMatchingAccountUid(env, email, excludeUid) {
  const project = String(env.FIREBASE_PROJECT || "");
  if (!project) throw new Error("project-required");
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(project)}/accounts:lookup`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await accessToken(env)}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email: [email] })
  });
  if (!res.ok) throw new Error("lookup-" + res.status);
  const data = await res.json().catch(() => ({}));
  for (const u of (data.users || [])) {
    const uid = u && typeof u.localId === "string" ? u.localId : "";
    if (!uid || uid === excludeUid) continue;
    if (await docExists(env, `accounts/${encodeURIComponent(uid)}`)) return uid;
  }
  // 対応表からも探す（SK Hub ID のメールアドレスを変えた・LINE など Firebase のメールとは別の uid の SK Hub Account に紐付いている場合）
  const qRes = await fetch(`${fsBase(env)}:runQuery`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await accessToken(env)}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: "hub_identities" }],
        where: { fieldFilter: { field: { fieldPath: "email" }, op: "EQUAL", value: { stringValue: email } } }
      }
    })
  });
  if (!qRes.ok) throw new Error("firestore-" + qRes.status);
  const rows = await qRes.json().catch(() => []);
  for (const row of Array.isArray(rows) ? rows : []) {
    const name = row && row.document && typeof row.document.name === "string" ? row.document.name : "";
    const docId = name.slice(name.lastIndexOf("/") + 1);
    if (!docId || docId === excludeUid) continue;
    const f = fromFsFields(row.document.fields);
    const linked = typeof f.accountUid === "string" ? f.accountUid : "";
    if (!linked || linked === excludeUid || !isValidUid(linked)) continue;
    if (await docExists(env, `accounts/${encodeURIComponent(linked)}`)) return linked;
  }
  return null;
}

// SK Hub ID 単体で新しい SK Hub Account を作り始める
//   ・sk_uid は identity_uid と同じ（identity_uid == sk_uid）。SK Hub ID の Firebase ユーザーがそのまま SK Hub Account の UID になる（既存の
//     「既存 SK Hub Account にパスワードを足した人」と同じ状態で、/exchange の ② と /unlink の扱いもそのまま合う。UID を変えないので完全統合時の移行も不要）
//   ・対応表 hub_identities/{identity_uid}.accountUid = identity_uid を先に書く。accounts/{sk_uid} はクライアントが規約同意の画面で作る
//     （まだ無いあいだ /exchange は reason: "create-account" を返し、/create-account を呼び直せば続きから進める）
async function handleCreateAccount(request, env, origin) {
  const token = bearer(request);
  if (!token) return json(401, { error: "no-token" }, origin);
  const hub = await verifyToken(env, token, { requirePassword: true });
  if (!hub) return json(401, { error: "invalid-token" }, origin);

  const existing = await readIdentity(env, hub.uid);
  if (existing && existing.status === IDENTITY_STATUS.DISABLED) return json(403, { error: "disabled" }, origin);

  const claims = hubIdGrantClaims({ email: hub.email, emailVerified: true });
  const grant = async (accountUid) => json(200, { token: await customToken(env, accountUid, claims), destination: "account" }, origin);

  // ① すでに連携済み（対応表 → 本体が実在）→ 重複作成せず、その SK Hub Account のカスタムトークンを返す（/exchange と同じ。何度呼んでも同じ）
  if (existing && existing.accountUid && await docExists(env, `accounts/${encodeURIComponent(existing.accountUid)}`)) {
    return grant(existing.accountUid);
  }
  // 対応表はあるが本体がない。別の uid への連携なら作り直さず relink（既存の方法で連携し直してもらう）。同じ uid なら作成の途中なので続ける
  if (existing && existing.accountUid && existing.accountUid !== hub.uid) return json(409, { error: "relink" }, origin);

  // ② accounts/{identity_uid} がすでに実在（同じ uid の SK Hub Account。既存 SK Hub Account にパスワードを足した人など）→ 重複作成しないで対応表をそろえる
  if (await docExists(env, `accounts/${encodeURIComponent(hub.uid)}`)) {
    const now = new Date().toISOString();
    const base = existing || newIdentityDoc({ identityUid: hub.uid, email: hub.email, emailVerified: true, now });
    const doc = linkIdentityToAccount({
      ...base, kind: HUB_ID_KIND, email: hub.email, emailVerified: true,
      status: base.status || IDENTITY_STATUS.ACTIVE
    }, hub.uid, now);
    await writeIdentity(env, hub.uid, doc);
    return grant(hub.uid);
  }

  // ③ 同じメールアドレスの別の SK Hub Account がある → 無断で重複作成しない（既存の方法でログインして連携してもらう）
  if (await findMatchingAccountUid(env, hub.email, hub.uid)) return json(409, { error: "link-needed" }, origin);

  // ④ 新規作成: identity_uid == sk_uid。対応表に accountUid = identity_uid を保存して、同じ uid のカスタムトークンを返す
  const now = new Date().toISOString();
  const base = existing || newIdentityDoc({ identityUid: hub.uid, email: hub.email, emailVerified: true, now });
  const doc = linkIdentityToAccount({
    ...base, kind: HUB_ID_KIND, email: hub.email, emailVerified: true,
    status: base.status || IDENTITY_STATUS.ACTIVE
  }, hub.uid, now);
  await writeIdentity(env, hub.uid, doc);
  return grant(hub.uid);
}

async function handleLink(request, env, origin) {
  const accountToken = bearer(request);
  if (!accountToken) return json(401, { error: "no-token" }, origin);
  const account = await verifyToken(env, accountToken);
  if (!account) return json(401, { error: "invalid-token" }, origin);

  const body = await readJson(request);
  const hubToken = body && typeof body === "object"
    ? (typeof body.hubIdToken === "string" ? body.hubIdToken : (typeof body.idToken === "string" ? body.idToken : ""))
    : "";
  if (!hubToken) return json(400, { error: "hub-token-required" }, origin);
  const hub = await verifyToken(env, hubToken, { requirePassword: true });
  if (!hub) return json(401, { error: "invalid-token" }, origin);

  if (!(await docExists(env, `accounts/${encodeURIComponent(account.uid)}`))) {
    return json(404, { error: "no-account" }, origin);
  }
  const existing = await readIdentity(env, hub.uid);
  if (existing && existing.status === IDENTITY_STATUS.DISABLED) return json(403, { error: "disabled" }, origin);
  if (existing && existing.accountUid && existing.accountUid !== account.uid) {
    return json(409, { error: "already-linked" }, origin);
  }

  const now = new Date().toISOString();
  const base = existing || newIdentityDoc({ identityUid: hub.uid, email: hub.email, emailVerified: true, now });
  const doc = linkIdentityToAccount({
    ...base, kind: HUB_ID_KIND, email: hub.email, emailVerified: true,
    status: base.status || IDENTITY_STATUS.ACTIVE
  }, account.uid, now);
  await writeIdentity(env, hub.uid, doc);
  return json(200, { ok: true, linked: true }, origin);
}

async function handleUnlink(request, env, origin) {
  const accountToken = bearer(request);
  if (!accountToken) return json(401, { error: "no-token" }, origin);
  const account = await verifyToken(env, accountToken);
  if (!account) return json(401, { error: "invalid-token" }, origin);

  const body = await readJson(request);
  const identityUid = body && typeof body === "object" && typeof body.identityUid === "string" ? body.identityUid : "";
  if (!isValidUid(identityUid)) return json(400, { error: "identity-required" }, origin);

  const identity = await readIdentity(env, identityUid);
  if (!identity || !identity.accountUid || identity.accountUid !== account.uid) {
    return json(404, { error: "not-linked" }, origin);
  }

  // ほかに残るログイン方法の数。identity_uid == sk_uid（同じ Firebase ユーザーにパスワードを足した人）のときは、
  // そのパスワード（providerId "password"）が SK Hub ID のログイン方法なので、数から除く
  // ※ lookupUser は Firebase の accounts:lookup（本人の Firebase ID トークン）に依存する（設計書 Step 2 のとおり当面残す）。
  //   新 Auth のトークンでは Firebase の lookup が通らないため null になり、401 invalid-token で止まる（解除はされない）
  const user = await lookupUser(env, accountToken);
  if (!user) return json(401, { error: "invalid-token" }, origin);
  if (user.disabled) return json(403, { error: "disabled" }, origin);
  const providers = user.providers.filter(Boolean);
  const others = identityUid === account.uid ? providers.filter((p) => p !== "password") : providers;
  const result = unlinkIdentityFromAccount(identity, { otherLoginCount: others.length, now: new Date().toISOString() });
  if (!result.ok) {
    if (result.reason === "not-linked") return json(404, { error: "not-linked" }, origin);
    return json(409, { error: result.reason }, origin); // last-login
  }
  await deleteIdentity(env, identityUid);
  return json(200, { ok: true, unlinked: true }, origin);
}

async function handle(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const originHeader = request.headers.get("Origin") || "";
    // Origin があるのに許可外なら断る（CORS ヘッダーも付けない）。Origin なし（curl・サーバー間）は CORS ヘッダーなしで通す
    if (originHeader && !ALLOWED_ORIGINS.includes(originHeader)) return json(403, { error: "origin" }, "");
    const allowedHeaderOrigin = originHeader || "";

    if (path === "/" || path === "/health") {
      if (request.method !== "GET") return json(405, { error: "method" }, allowedHeaderOrigin);
      return json(200, { ok: true, service: "sk-hub-id" }, allowedHeaderOrigin);
    }

    if (!["/exchange", "/create-account", "/link", "/unlink", "/provision"].includes(path)) return json(404, { error: "not-found" }, allowedHeaderOrigin);

    if (request.method === "OPTIONS") {
      return allowedHeaderOrigin
        ? new Response(null, { status: 204, headers: cors(allowedHeaderOrigin) })
        : new Response(null, { status: 204, headers: { Vary: "Origin" } });
    }
    if (request.method !== "POST") return json(405, { error: "method" }, allowedHeaderOrigin);

    if (env.RATE_LIMIT) {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const { success } = await env.RATE_LIMIT.limit({ key: ip });
      if (!success) return json(429, { error: "rate-limited" }, allowedHeaderOrigin);
    }

    try {
      if (path === "/exchange") return await handleExchange(request, env, allowedHeaderOrigin);
      if (path === "/create-account") return await handleCreateAccount(request, env, allowedHeaderOrigin);
      if (path === "/link") return await handleLink(request, env, allowedHeaderOrigin);
      if (path === "/unlink") return await handleUnlink(request, env, allowedHeaderOrigin);
      return json(501, { error: "not-implemented" }, allowedHeaderOrigin); // /provision（Phase 1 では未実装）
    } catch (e) {
      // トークン・鍵はログに出さない（エラーの種類だけ）
      console.error("hub-id-failed", String((e && e.message) || e).slice(0, 80));
      return json(500, { error: "server" }, allowedHeaderOrigin);
    }
}

export default {
  async fetch(request, env) {
    return withSecurityHeaders(await handle(request, env));
  }
};
