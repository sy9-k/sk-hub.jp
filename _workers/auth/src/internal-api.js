// SK Hub Auth（auth.sk-hub.jp）— サービス間の内部 API（Phase 6 PR 6-17-A）
//
// Artichoke SK 系列アダプタ（sk-artichoke）が、これまで Firebase Auth（Identity Toolkit の accounts:signInWithPassword・
// Firebase Admin REST の projects/accounts:update）に聞いていた「パスワード照合」「パスワード変更」「全端末ログアウト」を、
// 新 Auth の D1（sk-hub-auth の auth_credentials / auth_sessions）で行うための口。
//
//   POST /internal/password/verify     … { account_uid?, email?, password }
//        → 200 { ok:true, result: "matched" | "invalid" | "password_not_set", identity_uid, account_uid }
//          ・auth_credentials をメール（小文字）で引き、無ければ account_uid と同じ uid の行を引く（account_uid or email）。
//          ・result は PBKDF2-HMAC-SHA-256 の照合結果。資格情報が無い人は password_not_set（Google などの OAuth だけの人）
//          ・matched のときだけ、その資格情報の人の SK Hub Account の uid（sk_uid）を hub-data の内部 API で解決して account_uid に返す
//   POST /internal/account/password   … { account_uid?, email?, current_password, new_password }
//        → 200 { ok:true, changed:true, revoked_sessions }
//          ・現在のパスワードを照合 → 新しいパスワードの PBKDF2 ハッシュに差し替え → その人のセッション（auth_sessions）を全部失効
//          ・account_uid が渡されたときは、資格情報の人の sk_uid と一致するときだけ変更する（他のアカウントのパスワードを変えない）
//          ・409 { error: "password-not-set" } / 401 { error: "invalid-credentials" } / 400 { error: "invalid-request" | "invalid-password" }
//   POST /internal/sessions/revoke-all … { account_uid }
//        → 200 { ok:true, revoked_sessions }（その uid の有効なセッションを全部失効）
//
// ・守りは共有シークレット INTERNAL_KEY（X-Internal-Key ヘッダー。hub-data の /internal/… と同じ方式・同じ値）
//     - INTERNAL_KEY が未設定 → 503 not-configured（閉じる）／ ヘッダーが無い・一致しない → 403 forbidden（定数時間比較）
// ・サーバー間専用（worker.js が /internal/… をここへ回す。CORS の Origin 確認・IP ごとの回数制限は通さない）
// ・新しい D1 テーブルは要らない（既存の auth_credentials / auth_sessions だけを使う）
// ・パスワード・メール・uid・INTERNAL_KEY の値はログにもレスポンスにも出さない（パスワードは PBKDF2 のハッシュだけを保存）
// ・純粋な関数だけ（外部通信は hub-data の共通クライアント経由のみ）

import { json } from "./http.js";
import { constantTimeEqualString } from "./oauth.js";
import { findCredentialByEmail, findCredentialByUid, saveCredential } from "./credentials.js";
import {
  hashPassword, verifyPassword, passwordPolicyProblem, PASSWORD_MAX_LENGTH
} from "./password.js";
import { hasDataAccess, readHubIdentity, hubAccountExists } from "./hub-data.js";
import { resolveSkUid } from "./identity.js";
import { normalizeEmail, isValidUid } from "./claims.js";

// 内部 API の本文の上限（パスワード・uid・メールだけなので小さくてよい）
export const INTERNAL_MAX_BODY_CHARS = 16 * 1024;

// /internal/… の確認。問題なければ null、駄目なら { status, error }（hub-data の checkInternal と同じ扱い）
export function checkInternalKey(request, env) {
  const expected = env && typeof env.INTERNAL_KEY === "string" ? env.INTERNAL_KEY : "";
  if (!expected) return { status: 503, error: "not-configured" };
  const given = request.headers.get("X-Internal-Key") || "";
  if (!given || !constantTimeEqualString(given, expected)) return { status: 403, error: "forbidden" };
  return null;
}

async function readInternalBody(request) {
  let text = "";
  try {
    text = await request.text();
  } catch (e) {
    return { error: "invalid-request" };
  }
  if (text.length > INTERNAL_MAX_BODY_CHARS) return { tooLarge: true };
  if (!text) return { body: {} };
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "invalid-request" };
    return { body };
  } catch (e) {
    return { error: "invalid-request" };
  }
}

const cleanUid = (value) => (typeof value === "string" ? value.trim() : "");

// 資格情報（auth_credentials の行）を引く。email（小文字）を優先し、無ければ account_uid と同じ uid の行。
//   見つからなければ null（＝パスワード未設定として扱う）
async function lookupCredential(env, { email, accountUid }) {
  if (email) {
    const row = await findCredentialByEmail(env, email);
    if (row) return row;
  }
  if (accountUid && isValidUid(accountUid)) {
    const row = await findCredentialByUid(env, accountUid);
    if (row) return row;
  }
  return null;
}

// 資格情報の人（identity_uid）が持つ SK Hub Account の uid（sk_uid）を hub-data の内部 API で解決する。
//   規則は /auth/password/login の SK Hub ID（_workers/auth/src/identity.js の resolveSkUid）と同じ。
//   戻り値: { ok: true, accountUid }（解決できなければ ""）/ { ok: false, error: "upstream" }
async function resolveCredentialAccountUid(env, credentialUid) {
  if (!isValidUid(credentialUid)) return { ok: true, accountUid: "" };
  if (!hasDataAccess(env)) return { ok: true, accountUid: "" };
  try {
    const identity = await readHubIdentity(env, credentialUid);
    let accountExists = false;
    let ownAccountExists = false;
    if (identity && identity.accountUid) accountExists = await hubAccountExists(env, identity.accountUid);
    else ownAccountExists = await hubAccountExists(env, credentialUid);
    const resolved = resolveSkUid({ identityUid: credentialUid, identity, accountExists, ownAccountExists });
    if (resolved.action === "sign-in" && resolved.accountUid) return { ok: true, accountUid: resolved.accountUid };
    return { ok: true, accountUid: "" };
  } catch (e) {
    return { ok: false, error: "upstream" };
  }
}

// ---------- POST /internal/password/verify ----------
export async function handleInternalPasswordVerify(request, env) {
  const parsed = await readInternalBody(request);
  if (parsed.tooLarge) return json(413, { error: "payload-too-large" }, "");
  if (parsed.error) return json(400, { error: parsed.error }, "");
  const body = parsed.body;
  const email = normalizeEmail(body.email);
  const accountUid = cleanUid(body.account_uid);
  const password = typeof body.password === "string" ? body.password : "";
  if ((!email && !accountUid) || !password || password.length > PASSWORD_MAX_LENGTH) {
    return json(400, { error: "invalid-request" }, "");
  }

  const credential = await lookupCredential(env, { email, accountUid });
  if (!credential) {
    // 資格情報が無い（Google などの OAuth だけの人・未登録）→ パスワード未設定
    return json(200, { ok: true, result: "password_not_set", identity_uid: "", account_uid: "" }, "");
  }
  if (!(await verifyPassword(password, credential))) {
    // パスワードが違う。identity_uid は返すが account_uid は解決しない（照合できたときだけ引く）
    return json(200, { ok: true, result: "invalid", identity_uid: credential.uid, account_uid: "" }, "");
  }
  // 照合できた: その資格情報の人の sk_uid を返す（account_uid と直接一致するならそれを使う）
  let resolvedUid = "";
  if (accountUid && credential.uid === accountUid) {
    resolvedUid = accountUid;
  } else {
    const resolved = await resolveCredentialAccountUid(env, credential.uid);
    if (!resolved.ok) return json(502, { error: "upstream" }, "");
    resolvedUid = resolved.accountUid;
  }
  return json(200, {
    ok: true, result: "matched",
    identity_uid: typeof credential.uid === "string" ? credential.uid : "",
    account_uid: resolvedUid
  }, "");
}

// ---------- POST /internal/account/password ----------
export async function handleInternalAccountPassword(request, env) {
  const parsed = await readInternalBody(request);
  if (parsed.tooLarge) return json(413, { error: "payload-too-large" }, "");
  if (parsed.error) return json(400, { error: parsed.error }, "");
  const body = parsed.body;
  const email = normalizeEmail(body.email);
  const accountUid = cleanUid(body.account_uid);
  const currentPassword = typeof body.current_password === "string" ? body.current_password : "";
  const newPassword = typeof body.new_password === "string" ? body.new_password : "";
  if ((!email && !accountUid) || !currentPassword || currentPassword.length > PASSWORD_MAX_LENGTH) {
    return json(400, { error: "invalid-request" }, "");
  }
  // 新しいパスワードの条件は SK Hub ID と同じ（8〜128 文字・メールアドレスと同じにしない）
  if (passwordPolicyProblem(newPassword, email)) return json(400, { error: "invalid-password" }, "");

  const credential = await lookupCredential(env, { email, accountUid });
  if (!credential) return json(409, { error: "password-not-set" }, "");

  // 所有の確認: account_uid が渡されたときは、資格情報の人の sk_uid と一致するときだけ変更する
  let resolvedUid = "";
  if (accountUid && credential.uid === accountUid) {
    resolvedUid = accountUid;
  } else {
    const resolved = await resolveCredentialAccountUid(env, credential.uid);
    if (!resolved.ok) return json(502, { error: "upstream" }, "");
    resolvedUid = resolved.accountUid;
    if (accountUid && resolvedUid !== accountUid) return json(401, { error: "invalid-credentials" }, "");
  }
  if (!(await verifyPassword(currentPassword, credential))) {
    return json(401, { error: "invalid-credentials" }, "");
  }

  const now = Math.floor(Date.now() / 1000);
  const record = await hashPassword(newPassword);
  await saveCredential(env, {
    uid: credential.uid,
    email: normalizeEmail(credential.email),
    scheme: record.scheme,
    iterations: record.iterations,
    salt: record.salt,
    passwordHash: record.passwordHash,
    source: credential.source,
    now
  });

  // パスワードを変えたら、その人の既存セッション（全端末）を失効させる（これまでの Firebase の validSince と同じ扱い）
  const revokeUids = Array.from(new Set([resolvedUid, credential.uid, accountUid].filter((u) => typeof u === "string" && u)));
  let revoked = 0;
  for (const uid of revokeUids) {
    const res = await env.DB.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE uid = ? AND revoked_at IS NULL")
      .bind(now, uid).run();
    revoked += Number((res && res.meta && res.meta.changes) || 0);
  }
  return json(200, { ok: true, changed: true, revoked_sessions: revoked }, "");
}

// ---------- POST /internal/sessions/revoke-all ----------
export async function handleInternalSessionsRevokeAll(request, env) {
  const parsed = await readInternalBody(request);
  if (parsed.tooLarge) return json(413, { error: "payload-too-large" }, "");
  if (parsed.error) return json(400, { error: parsed.error }, "");
  const accountUid = cleanUid(parsed.body.account_uid);
  if (!accountUid || !isValidUid(accountUid)) return json(400, { error: "invalid-request" }, "");
  const now = Math.floor(Date.now() / 1000);
  const res = await env.DB.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE uid = ? AND revoked_at IS NULL")
    .bind(now, accountUid).run();
  const revoked = Number((res && res.meta && res.meta.changes) || 0);
  return json(200, { ok: true, revoked_sessions: revoked }, "");
}

// ---------- /internal/… の入口（worker.js から呼ぶ） ----------
//   ・POST だけ（それ以外は 405）
//   ・X-Internal-Key の確認（503 not-configured / 403 forbidden）
//   ・DB 未設定は 503 not-configured
export async function handleInternal(request, env, path) {
  if (request.method !== "POST") return json(405, { error: "method" }, "");
  const denied = checkInternalKey(request, env);
  if (denied) return json(denied.status, { error: denied.error }, "");
  if (!env.DB) return json(503, { error: "not-configured" }, "");
  if (path === "/internal/password/verify") return handleInternalPasswordVerify(request, env);
  if (path === "/internal/account/password") return handleInternalAccountPassword(request, env);
  if (path === "/internal/sessions/revoke-all") return handleInternalSessionsRevokeAll(request, env);
  return json(404, { error: "not-found" }, "");
}
