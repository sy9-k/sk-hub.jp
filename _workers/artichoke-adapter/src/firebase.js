// 新 Auth（sk-hub-auth）の内部 API 呼び出しと、アクセストークン検証・アカウント実在確認の小道具。
//
// ・Bearer トークンの検証は新 Auth（auth.sk-hub.jp）の ES256 アクセストークンだけ
//   （_workers/auth/src/verify.js の verifyAnyToken）。旧 Firebase の ID トークン（RS256）は受け付けない。
// ・Phase 6 PR 6-17-A で撤去したもの: Firebase Identity Toolkit（accounts:lookup / accounts:signInWithPassword）・
//   Firebase Admin REST（projects/accounts:lookup / projects/accounts:update・SA のアクセストークン `accessToken`）・
//   旧 Firebase ID トークンの検証（lookupIdToken）。
// ・パスワード照合・変更・全端末ログアウトは、新 Auth の内部 API（POST /internal/…。X-Internal-Key = INTERNAL_KEY）に委ねる。
//   正本は新 Auth の D1（sk-hub-auth の auth_credentials / auth_sessions・PBKDF2-HMAC-SHA-256）。
//   呼び出しは env.AUTH（sk-hub-auth のサービスバインディング）があればそれ、無ければ https://auth.sk-hub.jp へ。
// ・PR-A2（Phase 6 PR 6-17-B）まで残すもの: /v1/sk/firebase-token の Firebase カスタムトークン署名（signCustomToken。SA_EMAIL / SA_PRIVATE_KEY）。
//   PR-A1 単独でマージしても Artichoke→SK 自動ログインを壊さないため、この 1 本だけは残置している（PR-A2 で置き換える）。
// ・データ参照（accountExists / readHubIdentityAccountUid）は Phase 5-A から data.sk-hub.jp（sk-hub-data）の内部 API。
// ・生のトークン・パスワード・秘密値（INTERNAL_KEY・SA_PRIVATE_KEY）はログにもレスポンスにも D1 にも残さない。
import { HttpError } from "./http.js";
import { verifyAnyToken, peekHeader } from "../../auth/src/verify.js";
import { getAccount, getIdentity } from "../../hub-data/src/data-client.js";

const enc = new TextEncoder();
const AUTH_INTERNAL_BASE_URL = "https://auth.sk-hub.jp";

function b64url(input) {
  const bytes = typeof input === "string" ? enc.encode(input) : new Uint8Array(input);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).split("+").join("-").split("/").join("_").split("=").join("");
}

// ---------- 新 Auth の内部 API（POST /internal/…） ----------

const hasInternalKey = (env) => !!(env && typeof env.INTERNAL_KEY === "string" && env.INTERNAL_KEY);

// 内部 API を呼ぶ。戻り値: { status, body }（非 2xx でも例外にせずそのまま返す。呼び出し側が対応を決める）
//   ・INTERNAL_KEY 未設定 → HttpError(503, "auth_not_configured")（閉じる方向）
//   ・通信できない・JSON でない → HttpError(502, "auth_unavailable")
async function callAuthInternal(env, path, payload) {
  if (!hasInternalKey(env)) {
    throw new HttpError(503, "auth_not_configured", "INTERNAL_KEY is not configured.");
  }
  const url = `${AUTH_INTERNAL_BASE_URL}${path}`;
  const init = {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Key": env.INTERNAL_KEY },
    body: JSON.stringify(payload || {}),
  };
  let res;
  try {
    res = env.AUTH && typeof env.AUTH.fetch === "function" ? await env.AUTH.fetch(url, init) : await fetch(url, init);
  } catch (e) {
    throw new HttpError(502, "auth_unavailable", "Could not reach the auth service.");
  }
  let body = null;
  try {
    body = await res.json();
  } catch (e) {
    body = null;
  }
  if (!body || typeof body !== "object") body = {};
  return { status: res.status, body };
}

// パスワード照合（POST /internal/password/verify）。
//   戻り値: { result: "matched" | "invalid" | "password_not_set", identity_uid, account_uid }
//   ・password_not_set … その人にパスワード資格情報が無い（Google などの OAuth だけの人・未登録）
//   ・invalid          … 資格情報はあるがパスワードが違う
//   ・matched          … 照合できた。identity_uid（auth_credentials.uid）と、解決できた sk_uid（account_uid）を返す
export async function verifyAccountPassword(env, { email = "", accountUid = "", password } = {}) {
  const { status, body } = await callAuthInternal(env, "/internal/password/verify", {
    email, account_uid: accountUid, password,
  });
  if (status !== 200 || body.ok !== true) {
    throw new HttpError(502, "auth_unavailable", "Could not verify the password.");
  }
  const result = body.result === "matched" || body.result === "invalid" ? body.result : "password_not_set";
  return {
    result,
    identity_uid: typeof body.identity_uid === "string" ? body.identity_uid : "",
    account_uid: typeof body.account_uid === "string" ? body.account_uid : "",
  };
}

// パスワード変更（POST /internal/account/password）: 現在のパスワードを照合 → 新パスワードへ更新＋その人のセッションを全失効。
//   戻り値: { ok: true, revoked_sessions } / { ok: false, reason: "invalid_current_password" | "password_not_set" }
//   ・設定不備・通信異常・想定外の応答は HttpError(5xx) を投げる（呼び出し側で閉じる方向に扱う）
export async function changeAccountPassword(env, { email = "", accountUid = "", currentPassword, newPassword } = {}) {
  const { status, body } = await callAuthInternal(env, "/internal/account/password", {
    email, account_uid: accountUid, current_password: currentPassword, new_password: newPassword,
  });
  if (status === 200 && body.ok === true && body.changed === true) {
    return { ok: true, revoked_sessions: Math.max(0, Number(body.revoked_sessions) || 0) };
  }
  if (status === 409 && body.error === "password-not-set") return { ok: false, reason: "password_not_set" };
  if (status === 401) return { ok: false, reason: "invalid_current_password" };
  if (status === 400 && body.error === "invalid-password") {
    throw new HttpError(400, "invalid_password", "The new password does not meet the policy.");
  }
  throw new HttpError(502, "auth_unavailable", "Could not change the password.");
}

// 全端末ログアウト（POST /internal/sessions/revoke-all）: account_uid の新 Auth セッションを全部失効させる。
//   戻り値: 失効させたセッション数（0 件でも成功として 0 を返す）
export async function revokeAuthSessions(env, { accountUid } = {}) {
  if (typeof accountUid !== "string" || !accountUid) return 0;
  const { status, body } = await callAuthInternal(env, "/internal/sessions/revoke-all", { account_uid: accountUid });
  if (status === 200 && body.ok === true) return Math.max(0, Number(body.revoked_sessions) || 0);
  throw new HttpError(502, "auth_unavailable", "Could not revoke the auth sessions.");
}

// 新 Auth の照合結果（verifyAccountPassword）が、この Artichoke shadow のものかを確かめる。
//   ① 新 Auth が解決した SK Hub Account の uid（account_uid）が shadow_accounts.account_uid と一致
//   ② または、資格情報の uid（identity_uid）／解決した account_uid が shadow_firebase_links でこの shadow にリンクされている
//      （既存のリンクの張り方をそのまま使う。別の shadow にリンクされていれば false）
export async function credentialBelongsToShadow(env, shadowId, accountUid, result) {
  if (!result || result.result !== "matched") return false;
  if (result.account_uid && accountUid && result.account_uid === accountUid) return true;
  for (const uid of [result.identity_uid, result.account_uid]) {
    if (typeof uid !== "string" || !uid) continue;
    const link = await env.DB.prepare(
      "SELECT shadow_id FROM shadow_firebase_links WHERE firebase_uid = ? LIMIT 1"
    ).bind(uid).first();
    if (link && link.shadow_id === shadowId) return true;
  }
  return false;
}

// ---------- 新 Auth のアクセストークン（ES256）の検証 ----------

// Bearer のトークンを確かめて、使う人の情報を返す（だめなら null）。
//   返り値: { uid, disabled, email, emailVerified, displayName, providers, signInProvider, source: "auth" }
//   ・新 Auth のアクセストークン（ES256）だけ。sub は既存の sk_uid。displayName は持たない（空）
//   ・ES256 以外のヘッダー（旧 Firebase の RS256・alg none など）は検証せずに null
export async function verifyBearerToken(env, idToken) {
  const head = peekHeader(idToken);
  if (!head || head.alg !== "ES256") return null;
  let p = null;
  try {
    p = await verifyAnyToken(env, idToken);
  } catch (e) {
    p = null;
  }
  if (!p) return null;
  return {
    uid: p.uid,
    disabled: false, // 新 Auth のトークンには disabled の印が無い（無効化は新 Auth の更新時に拒否される）
    email: p.email,
    emailVerified: p.emailVerified === true,
    displayName: "",
    providers: [],
    signInProvider: p.loginProvider === "hub_id" ? "password" : (p.loginProvider === "google" ? "google.com" : p.loginProvider),
    source: "auth"
  };
}

// ---------- Firebase カスタムトークン（RS256・SA_PRIVATE_KEY） ----------
// ※ 残置（PR-A2 / Phase 6 PR 6-17-B の対象）: /v1/sk/firebase-token（handlers/data.js）の Cookie SSO ブリッジだけが使う。
//   Artichoke→SK の自動ログインを新 Auth のセッションへ置き換える PR-A2 で、この節ごと撤去する。
//   _workers/hub-id と同じ形式。claims に google: true は載せない（招待制プロダクトは Google ログイン限定のまま）。
export const CUSTOM_TOKEN_AUDIENCE = "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit";
export const CUSTOM_TOKEN_LIFETIME_SECONDS = 3600;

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

export async function signCustomToken(env, uid, claims) {
  if (typeof env.SA_EMAIL !== "string" || !env.SA_EMAIL) throw new HttpError(503, "firebase_not_configured", "SA_EMAIL is not configured.");
  if (typeof uid !== "string" || !uid) throw new HttpError(400, "invalid_uid", "uid is required.");
  const now = Math.floor(Date.now() / 1000);
  return signJwt(env, {
    iss: env.SA_EMAIL, sub: env.SA_EMAIL, aud: CUSTOM_TOKEN_AUDIENCE,
    iat: now, exp: now + CUSTOM_TOKEN_LIFETIME_SECONDS, uid,
    claims: claims && typeof claims === "object" ? claims : {},
  });
}

// ---------- データ参照（Phase 5-A: data.sk-hub.jp の内部 API） ----------
// 失敗時は従来どおり HttpError(502, "firestore_unavailable", ...) で閉じる（呼び出し側の扱いを変えない）
export async function accountExists(env, uid) {
  try {
    return (await getAccount(env, uid)) != null;
  } catch {
    throw new HttpError(502, "firestore_unavailable", "Could not read Firestore.");
  }
}

// hub_identities/{identity_uid}.accountUid（未連携・未作成なら null）
export async function readHubIdentityAccountUid(env, identityUid) {
  let identity;
  try {
    identity = await getIdentity(env, identityUid);
  } catch {
    throw new HttpError(502, "firestore_unavailable", "Could not read Firestore.");
  }
  const value = identity && typeof identity.accountUid === "string" ? identity.accountUid : "";
  return value || null;
}
