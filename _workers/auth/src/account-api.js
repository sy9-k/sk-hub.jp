// SK Hub Auth（auth.sk-hub.jp）— アカウント管理 API（Phase 6 PR 6-11）
//
// Firebase Authentication が持っていた「アカウントの管理」を新しい Auth（D1）に足したもの。
// 既存のログイン（/session/exchange・/session/refresh・/auth/:provider/*・/auth/password/login）は変えていない。
//
//   POST   /auth/password/signup          … SK Hub ID の新規サインアップ（auth_credentials に signup_pending で保存・確認メール送信）
//   POST   /auth/email/verify             … メール確認（verify_email トークンを単回消費 → source を signup に）
//   POST   /auth/email/resend             … 確認メールの再送（未確認のサインアップにだけ送る・応答は常に 200）
//   POST   /auth/password/reset/request   … パスワード再設定のメールを送る（存在しないメールでも 200・列挙防止）
//   POST   /auth/password/reset/confirm   … 再設定トークンを消費して新しいパスワードに。その人のセッションを全失効
//   POST   /auth/password/change          … パスワード変更（現在のパスワード or 最近の再認証。revoke_others で他端末を失効）
//   POST   /auth/email/change/request     … 新しいメールに確認リンクを送る
//   POST   /auth/email/change/confirm     … 確認リンクのトークンでメールアドレスを変更
//   POST   /auth/reauth/password          … 現在のパスワードで再認証（セッションの auth_time を更新し、新しいアクセストークンを返す）
//   GET    /session/list                  … 自分の有効なセッション一覧
//   DELETE /session/:sid                  … 自分の 1 セッションを失効
//   POST   /session/revoke-all            … 自分の全セッションを失効（keep_current: true で今の 1 本だけ残す）
//   GET    /auth/methods                  … ログイン手段の一覧（password / google / github / microsoft）
//   DELETE /auth/methods/:provider        … ログイン手段の解除（最後の 1 手段は 409 last-method）
//   DELETE /auth/account                  … Auth D1 のアカウント削除（最近の再認証が必要。5 表を 1 回の batch で削除）
//
// ・ログイン中の API は Authorization: Bearer <新しい Auth のアクセストークン>。セッション（auth_sessions）が D1 で
//   有効（失効しておらず期限内）であることも確かめる（失効したセッションのアクセストークンは残り時間があっても使えない）
// ・「最近の再認証」は D1 の auth_sessions.auth_time が今から 4 分（240 秒）以内か（既存の confirmIdentity と同じ 4 分）。
//   POST /auth/reauth/password が auth_time を更新する
// ・トークン・パスワード・メールアドレスの値は応答にもログにも出さない（エラーの種類だけ）
// ・秘密値（RESEND_API_KEY・AUTH_SIGNING_JWK 等）は使うだけで、値は返さない・ログに出さない

import { signJwt, localPublicJwks, hasSigningKey } from "./jwt.js";
import {
  authIssuer, authAudience, accessTtl, buildAccessClaims, normalizeEmail, isValidEmail, LOGIN_PROVIDERS
} from "./claims.js";
import { verifyAuthToken, bearer } from "./verify.js";
import {
  sha256Hex, randomToken, findSessionBySid, revokeSessionBySid, revokeSessionsByUid, revokeOtherSessions,
  revokeSessionsByUidAndProvider, listSessionsByUid, touchSessionAuthTime
} from "./sessions.js";
import { hashPassword, verifyPassword, passwordPolicyProblem, PASSWORD_MAX_LENGTH } from "./password.js";
import {
  findCredentialByEmail, findCredentialByUid, saveCredential, credentialUpsertStatement,
  CREDENTIAL_SOURCE_SIGNUP_PENDING, CREDENTIAL_SOURCE_SIGNUP
} from "./credentials.js";
import { resolveSkUid } from "./identity.js";
import { readHubIdentity, firestoreAccountExists, hasFirestoreAccess } from "./firestore.js";
import { listAuthIdentitiesByAccountUid, findAuthIdentityByAccountAndProvider, findAuthIdentityByEmail } from "./identities.js";
import { lookupFirebaseAccountByEmail } from "./account-status.js";
import {
  issueEmailToken, findEmailTokenByHash, consumeEmailToken, invalidateEmailToken,
  isEmailTokenFormat, EMAIL_TOKEN_PURPOSES
} from "./email-tokens.js";
import {
  mailConfigured, sendAuthMail, linkBase,
  buildVerifyEmailMail, buildPasswordResetMail, buildChangeEmailMail, buildAccountExistsMail
} from "./mail.js";
import { json, readJson, refreshCookie } from "./http.js";

// 再認証（最近のログイン）として扱う猶予。既存の assets/hub/account.js の RECENT_LOGIN_MS（4 分）と同じ
export const REAUTH_WINDOW_SECONDS = 240;

// 解除できるログイン手段（/auth/methods/:provider）。OAuth は auth_identities にある provider（Phase 6 PR 6-12-B で line / kakao を追加）
export const METHOD_PROVIDERS = ["password", "google", "github", "microsoft", "line", "kakao"];

// 新しい SK Hub ID の identity_uid。128 ビットの乱数（Firebase Auth の UID と混ざらないよう接頭辞を付ける）
export function newIdentityUid() {
  return "hubid_" + randomToken(16);
}

// メールのリンク（AUTH_LINK_BASE。既定は https://account.sk-hub.jp）。
// 画面は PR 6-13/6-14 で用意する（reset は既存の /account/id/reset/ が token を受け取る）
export function verifyLink(env, token) {
  return `${linkBase(env)}/account/id/verify/?token=${encodeURIComponent(token)}`;
}
export function resetLink(env, token) {
  return `${linkBase(env)}/account/id/reset/?token=${encodeURIComponent(token)}`;
}
export function changeEmailLink(env, token) {
  return `${linkBase(env)}/account/id/settings/?change_email_token=${encodeURIComponent(token)}`;
}

// メール単位などの回数制限（RATE_LIMIT が無い環境では素通し。キーにメールの生の値は使わない）
async function allowRate(env, key) {
  if (!env.RATE_LIMIT) return true;
  const { success } = await env.RATE_LIMIT.limit({ key });
  return success !== false;
}

const passwordRateKey = async (email) => "pw:" + (await sha256Hex(normalizeEmail(email)));

function isRecentAuth(session, now) {
  const authTime = Number(session && session.auth_time);
  return Number.isFinite(authTime) && now - authTime <= REAUTH_WINDOW_SECONDS;
}

// アクセストークン（Bearer）を確かめ、そのセッションが D1 で有効なことも確かめる
//   戻り値: { response } または { principal, session, now }
export async function authenticate(request, env, origin) {
  if (!env.DB || !hasSigningKey(env)) return { response: json(503, { error: "not-configured" }, origin) };
  const token = bearer(request);
  if (!token) return { response: json(401, { error: "no-token" }, origin) };
  const principal = await verifyAuthToken(env, token, { jwks: await localPublicJwks(env) });
  if (!principal || !principal.sid) return { response: json(401, { error: "invalid-token" }, origin) };
  const now = Math.floor(Date.now() / 1000);
  const session = await findSessionBySid(env, principal.sid);
  if (!session || session.uid !== principal.uid) return { response: json(401, { error: "invalid-token" }, origin) };
  if (session.revoked_at != null) return { response: json(401, { error: "session-revoked" }, origin) };
  if (!(Number(session.expires_at) > now)) return { response: json(401, { error: "session-expired" }, origin) };
  return { principal, session, now };
}

// SK Hub ID の identity_uid → sk_uid（_workers/hub-id の /exchange と同じ規則）。Firestore の読み取りが要る
//   戻り値: { ok: true, accountUid: "" | uid } | { ok: false, error: "upstream" }
//   SA が無い環境では解決できないので空（allow fallback）を返す
async function resolveAccountUidForIdentity(env, identityUid) {
  if (!hasFirestoreAccess(env)) return { ok: true, accountUid: "" };
  try {
    const identity = await readHubIdentity(env, identityUid);
    let accountExists = false;
    let ownAccountExists = false;
    if (identity && identity.accountUid) accountExists = await firestoreAccountExists(env, identity.accountUid);
    else ownAccountExists = await firestoreAccountExists(env, identityUid);
    const resolved = resolveSkUid({ identityUid, identity, accountExists, ownAccountExists });
    if (resolved.action === "sign-in" && resolved.accountUid) return { ok: true, accountUid: resolved.accountUid };
    return { ok: true, accountUid: "" };
  } catch (e) {
    return { ok: false, error: "upstream" };
  }
}

// そのセッションの人が持っている SK Hub ID の資格情報（auth_credentials の行）。無ければ null
//   ・uid（sk_uid）が一致する行 … その人のもの
//   ・hub_id でログインしたセッション … ログイン時に同じ規則で引いた資格情報なので、メール一致でその人のもの
//   ・それ以外（Google など）のセッション … hub_identities / accounts の規則で解決して sk_uid が一致するときだけ
//   戻り値: { credential } | { credential: null } | { credential: null, error: "upstream" }
async function credentialForSession(env, session) {
  const email = normalizeEmail(session.email);
  if (!email) return { credential: null };
  const credential = await findCredentialByEmail(env, email);
  if (!credential) return { credential: null };
  if (credential.uid === session.uid) return { credential };
  if (session.provider === LOGIN_PROVIDERS.HUB_ID) return { credential };
  if (!hasFirestoreAccess(env)) return { credential: null };
  try {
    const identity = await readHubIdentity(env, credential.uid);
    let accountExists = false;
    let ownAccountExists = false;
    if (identity && identity.accountUid) accountExists = await firestoreAccountExists(env, identity.accountUid);
    else ownAccountExists = await firestoreAccountExists(env, credential.uid);
    const resolved = resolveSkUid({ identityUid: credential.uid, identity, accountExists, ownAccountExists });
    if (resolved.action === "sign-in" && resolved.accountUid === session.uid) return { credential };
  } catch (e) {
    return { credential: null, error: "upstream" };
  }
  return { credential: null };
}

// そのメールがすでに使われているか（D1 の資格情報＋OAuth の対応表＋移行期間中は Firebase Auth も見る。Firebase の失敗は無視）
async function emailInUse(env, email) {
  if (await findCredentialByEmail(env, email)) return true;
  // Phase 6 PR 6-16: Google など OAuth の対応表に同じメールがあれば使用中（SK Hub ID の新規サインアップ・メール変更で重複させない）
  if (await findAuthIdentityByEmail(env, email)) return true;
  if (hasFirestoreAccess(env)) {
    const fb = await lookupFirebaseAccountByEmail(env, email);
    if (fb.ok && fb.found) return true;
  }
  return false;
}

// ---------- POST /auth/password/signup ----------
//   新規サインアップ。認証情報は source = "signup_pending" で保存し、メール確認が済むまでログインさせない
//   ・メールが既にある（D1 の資格情報 or Firebase Auth）ときも、新規と同じ 200 { ok: true } を返す（列挙防止）。
//     既存（確認済み）のメールには「登録済み」の知らせをメールで送る。未確認のサインアップが残っていれば確認メールを再送
//   ・メールが送れなかったときは作った資格情報とトークンを取り消して 502 mail-failed
export async function handleSignup(request, env, origin) {
  if (!env.DB) return json(503, { error: "not-configured" }, origin);
  if (!mailConfigured(env)) return json(503, { error: "mail-not-configured" }, origin);
  const body = await readJson(request);
  const email = normalizeEmail(body && body.email);
  const password = body && typeof body.password === "string" ? body.password : "";
  if (!isValidEmail(email)) return json(400, { error: "invalid-request" }, origin);
  const problem = passwordPolicyProblem(password, email);
  if (problem) return json(400, { error: "invalid-password", reason: problem }, origin);
  if (!(await allowRate(env, "su:" + (await sha256Hex(email))))) return json(429, { error: "rate-limited" }, origin);
  const now = Math.floor(Date.now() / 1000);

  const existing = await findCredentialByEmail(env, email);
  if (existing && existing.source === CREDENTIAL_SOURCE_SIGNUP_PENDING) {
    // 未確認のサインアップが残っている → 確認メールを送り直す（応答は新規と同じ 200）
    const issued = await issueEmailToken(env, { uid: existing.uid, accountUid: "", purpose: EMAIL_TOKEN_PURPOSES.VERIFY_EMAIL, email, now });
    const sent = await sendAuthMail(env, { to: email, ...buildVerifyEmailMail({ link: verifyLink(env, issued.token) }) });
    if (!sent.ok) {
      await invalidateEmailToken(env, issued.tokenHash, now);
      return json(502, { error: "mail-failed" }, origin);
    }
    return json(200, { ok: true }, origin);
  }

  // 移行期間中は Firebase Auth 側にも同じメールが無いか確かめる（あれば作らない）
  let firebaseExists = false;
  if (hasFirestoreAccess(env)) {
    const fb = await lookupFirebaseAccountByEmail(env, email);
    if (!fb.ok) return fb.error === "not-configured" ? json(503, { error: "not-configured" }, origin) : json(502, { error: "upstream" }, origin);
    firebaseExists = fb.found === true;
  }
  // Phase 6 PR 6-16: Google など OAuth の対応表に同じメールがあれば作らない（同じ人の SK Hub Account が 2 つできないように）
  const identityExists = !!(await findAuthIdentityByEmail(env, email));
  if (existing || identityExists || firebaseExists) {
    // すでにあるメールでも 200 を返す（列挙防止）。本人には「登録済み」の知らせを送る（送れなくても応答は同じ 200）
    await sendAuthMail(env, { to: email, ...buildAccountExistsMail({ link: `${linkBase(env)}/account/id/reset/` }) });
    return json(200, { ok: true }, origin);
  }

  let uid = "";
  for (let i = 0; i < 3 && !uid; i++) {
    const candidate = newIdentityUid();
    if (!(await findCredentialByUid(env, candidate))) uid = candidate;
  }
  if (!uid) return json(500, { error: "server" }, origin);

  const record = await hashPassword(password);
  await saveCredential(env, {
    uid, email, scheme: record.scheme, iterations: record.iterations,
    salt: record.salt, passwordHash: record.passwordHash,
    source: CREDENTIAL_SOURCE_SIGNUP_PENDING, now
  });
  const issued = await issueEmailToken(env, { uid, accountUid: "", purpose: EMAIL_TOKEN_PURPOSES.VERIFY_EMAIL, email, now });
  const sent = await sendAuthMail(env, { to: email, ...buildVerifyEmailMail({ link: verifyLink(env, issued.token) }) });
  if (!sent.ok) {
    // メールが送れなかったら、作った資格情報とトークンを取り消す（登録できたことにしない）
    try {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM auth_credentials WHERE uid = ?").bind(uid),
        env.DB.prepare("DELETE FROM auth_email_tokens WHERE token_hash = ?").bind(issued.tokenHash)
      ]);
    } catch (e) { /* 巻き戻しに失敗しても 502 を返す */ }
    return json(502, { error: sent.error === "mail-not-configured" ? "mail-not-configured" : "mail-failed" }, origin);
  }
  return json(200, { ok: true }, origin);
}

// ---------- POST /auth/email/verify ----------
//   本文 { token }。verify_email トークンを CAS で単回消費し、資格情報の source を signup にする
//   セッションは発行しない（確認後にクライアントが POST /auth/password/login を呼ぶ）
export async function handleEmailVerify(request, env, origin) {
  if (!env.DB) return json(503, { error: "not-configured" }, origin);
  const body = await readJson(request);
  const token = body && typeof body.token === "string" ? body.token : "";
  if (!isEmailTokenFormat(token)) return json(400, { error: "invalid-token" }, origin);
  const now = Math.floor(Date.now() / 1000);
  const tokenHash = await sha256Hex(token);
  const row = await findEmailTokenByHash(env, tokenHash);
  if (!row || row.purpose !== EMAIL_TOKEN_PURPOSES.VERIFY_EMAIL) return json(400, { error: "invalid-token" }, origin);
  if (row.used_at != null) return json(400, { error: "token-used" }, origin);
  if (!(Number(row.expires_at) > now)) return json(400, { error: "token-expired" }, origin);
  const credential = await findCredentialByUid(env, row.uid);
  if (!credential) return json(400, { error: "invalid-token" }, origin);

  const consumed = await consumeEmailToken(env, tokenHash, EMAIL_TOKEN_PURPOSES.VERIFY_EMAIL, now);
  if (consumed !== 1) return json(400, { error: "token-used" }, origin);

  if (credential.source === CREDENTIAL_SOURCE_SIGNUP_PENDING) {
    await saveCredential(env, {
      uid: credential.uid, email: normalizeEmail(row.email || credential.email),
      scheme: credential.scheme, iterations: Number(credential.iterations),
      salt: credential.salt, passwordHash: credential.password_hash,
      source: CREDENTIAL_SOURCE_SIGNUP, now
    });
  }
  return json(200, { ok: true, verified: true }, origin);
}

// ---------- POST /auth/email/resend ----------
//   本文 { email }。未確認（signup_pending）の資格情報があるときだけ確認メールを送り直す（応答は常に 200）
export async function handleEmailResend(request, env, origin) {
  if (!env.DB) return json(503, { error: "not-configured" }, origin);
  if (!mailConfigured(env)) return json(503, { error: "mail-not-configured" }, origin);
  const body = await readJson(request);
  const email = normalizeEmail(body && body.email);
  if (!isValidEmail(email)) return json(400, { error: "invalid-request" }, origin);
  if (!(await allowRate(env, "ev:" + (await sha256Hex(email))))) return json(429, { error: "rate-limited" }, origin);
  const now = Math.floor(Date.now() / 1000);

  const credential = await findCredentialByEmail(env, email);
  if (credential && credential.source === CREDENTIAL_SOURCE_SIGNUP_PENDING) {
    const issued = await issueEmailToken(env, { uid: credential.uid, accountUid: "", purpose: EMAIL_TOKEN_PURPOSES.VERIFY_EMAIL, email, now });
    const sent = await sendAuthMail(env, { to: email, ...buildVerifyEmailMail({ link: verifyLink(env, issued.token) }) });
    if (!sent.ok) {
      // 送れなかったトークンは使えないように戻すが、応答は 200 のまま（登録の有無を漏らさない）
      await invalidateEmailToken(env, issued.tokenHash, now);
    }
  }
  return json(200, { ok: true }, origin);
}

// ---------- POST /auth/password/reset/request ----------
//   本文 { email }。登録があるメールにだけ再設定メールを送るが、応答はいつも 200 { ok: true }（列挙防止）
//   ・RESEND_API_KEY 未設定は、登録の有無を漏らさないよう照合の前に 503 mail-not-configured
export async function handlePasswordResetRequest(request, env, origin) {
  if (!env.DB) return json(503, { error: "not-configured" }, origin);
  if (!mailConfigured(env)) return json(503, { error: "mail-not-configured" }, origin);
  const body = await readJson(request);
  const email = normalizeEmail(body && body.email);
  if (!isValidEmail(email)) return json(400, { error: "invalid-request" }, origin);
  if (!(await allowRate(env, "rp:" + (await sha256Hex(email))))) return json(429, { error: "rate-limited" }, origin);
  const now = Math.floor(Date.now() / 1000);

  const credential = await findCredentialByEmail(env, email);
  if (credential && credential.source !== CREDENTIAL_SOURCE_SIGNUP_PENDING) {
    const resolved = await resolveAccountUidForIdentity(env, credential.uid);
    if (!resolved.ok) return json(502, { error: "upstream" }, origin);
    const issued = await issueEmailToken(env, {
      uid: credential.uid, accountUid: resolved.accountUid, purpose: EMAIL_TOKEN_PURPOSES.RESET_PASSWORD, email, now
    });
    const sent = await sendAuthMail(env, { to: email, ...buildPasswordResetMail({ link: resetLink(env, issued.token) }) });
    if (!sent.ok) {
      // 送れなかったトークンは使えないように戻すが、応答は 200 のまま（登録の有無を漏らさない）
      await invalidateEmailToken(env, issued.tokenHash, now);
    }
  }
  return json(200, { ok: true }, origin);
}

// ---------- POST /auth/password/reset/confirm ----------
//   本文 { token, new_password }。reset_password トークンを CAS で単回消費 → パスワードを差し替え → その人のセッションを全失効
export async function handlePasswordResetConfirm(request, env, origin) {
  if (!env.DB) return json(503, { error: "not-configured" }, origin);
  const body = await readJson(request);
  const token = body && typeof body.token === "string" ? body.token : "";
  const newPassword = body && typeof body.new_password === "string" ? body.new_password : "";
  if (!isEmailTokenFormat(token)) return json(400, { error: "invalid-token" }, origin);
  const now = Math.floor(Date.now() / 1000);
  const tokenHash = await sha256Hex(token);
  const row = await findEmailTokenByHash(env, tokenHash);
  if (!row || row.purpose !== EMAIL_TOKEN_PURPOSES.RESET_PASSWORD) return json(400, { error: "invalid-token" }, origin);
  if (row.used_at != null) return json(400, { error: "token-used" }, origin);
  if (!(Number(row.expires_at) > now)) return json(400, { error: "token-expired" }, origin);
  const problem = passwordPolicyProblem(newPassword, normalizeEmail(row.email));
  if (problem) return json(400, { error: "invalid-password", reason: problem }, origin);
  const credential = await findCredentialByUid(env, row.uid);
  if (!credential) return json(400, { error: "invalid-token" }, origin);

  const consumed = await consumeEmailToken(env, tokenHash, EMAIL_TOKEN_PURPOSES.RESET_PASSWORD, now);
  if (consumed !== 1) return json(400, { error: "token-used" }, origin);

  const record = await hashPassword(newPassword);
  // 失効させるセッションの uid（sk_uid = セッションの sub）。トークンに無ければ資格情報から引き直す
  let accountUid = typeof row.account_uid === "string" ? row.account_uid : "";
  if (!accountUid) {
    const resolved = await resolveAccountUidForIdentity(env, credential.uid);
    if (resolved.ok && resolved.accountUid) accountUid = resolved.accountUid;
  }
  const uids = Array.from(new Set([accountUid, credential.uid].filter((u) => typeof u === "string" && u)));
  const stmts = [
    credentialUpsertStatement(env, {
      uid: credential.uid, email: normalizeEmail(credential.email), scheme: record.scheme, iterations: record.iterations,
      salt: record.salt, passwordHash: record.passwordHash, source: credential.source, now
    }),
    ...uids.map((u) => env.DB.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE uid = ? AND revoked_at IS NULL").bind(now, u))
  ];
  await env.DB.batch(stmts);
  return json(200, { ok: true }, origin);
}

// ---------- POST /auth/password/change ----------
//   本文 { current_password?, new_password, revoke_others? }
//   ・現在のパスワードが正しいか、または最近の再認証（auth_time から 240 秒以内）が必要
//   ・revoke_others: true で、今のセッション以外を全部失効させる
export async function handlePasswordChange(request, env, origin) {
  const auth = await authenticate(request, env, origin);
  if (auth.response) return auth.response;
  const { principal, session, now } = auth;
  const body = await readJson(request);
  const currentPassword = body && typeof body.current_password === "string" ? body.current_password : "";
  const newPassword = body && typeof body.new_password === "string" ? body.new_password : "";
  const revokeOthers = body && body.revoke_others === true;

  const found = await credentialForSession(env, session);
  if (found.error) return json(502, { error: "upstream" }, origin);
  const credential = found.credential;
  if (!credential) return json(409, { error: "no-password" }, origin);
  const problem = passwordPolicyProblem(newPassword, normalizeEmail(credential.email));
  if (problem) return json(400, { error: "invalid-password", reason: problem }, origin);

  if (currentPassword) {
    if (currentPassword.length > PASSWORD_MAX_LENGTH) return json(400, { error: "invalid-request" }, origin);
    if (!(await allowRate(env, await passwordRateKey(credential.email)))) return json(429, { error: "rate-limited" }, origin);
    if (!(await verifyPassword(currentPassword, credential))) return json(401, { error: "invalid-credentials" }, origin);
  } else if (!isRecentAuth(session, now)) {
    return json(403, { error: "reauth-required" }, origin);
  }

  const record = await hashPassword(newPassword);
  const stmts = [
    credentialUpsertStatement(env, {
      uid: credential.uid, email: normalizeEmail(credential.email), scheme: record.scheme, iterations: record.iterations,
      salt: record.salt, passwordHash: record.passwordHash, source: credential.source, now
    })
  ];
  if (revokeOthers) {
    stmts.push(env.DB.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE uid = ? AND sid <> ? AND revoked_at IS NULL").bind(now, principal.uid, session.sid));
  }
  await env.DB.batch(stmts);
  return json(200, { ok: true, revoked_others: revokeOthers }, origin);
}

// ---------- POST /auth/email/change/request ----------
//   本文 { new_email, current_password? }。新しいメールに確認リンクを送る（メールアドレスは confirm まで変わらない）
//   ・すでに使われているメールには送らない。応答はどちらも 200 { ok: true }（列挙防止）
export async function handleEmailChangeRequest(request, env, origin) {
  const auth = await authenticate(request, env, origin);
  if (auth.response) return auth.response;
  const { principal, session, now } = auth;
  if (!mailConfigured(env)) return json(503, { error: "mail-not-configured" }, origin);
  const body = await readJson(request);
  const newEmail = normalizeEmail(body && body.new_email);
  const currentPassword = body && typeof body.current_password === "string" ? body.current_password : "";
  if (!isValidEmail(newEmail)) return json(400, { error: "invalid-request" }, origin);
  if (newEmail === normalizeEmail(session.email)) return json(400, { error: "same-email" }, origin);

  const found = await credentialForSession(env, session);
  if (found.error) return json(502, { error: "upstream" }, origin);
  const credential = found.credential;
  if (!credential) return json(409, { error: "no-password" }, origin);

  if (currentPassword) {
    if (currentPassword.length > PASSWORD_MAX_LENGTH) return json(400, { error: "invalid-request" }, origin);
    if (!(await allowRate(env, await passwordRateKey(credential.email)))) return json(429, { error: "rate-limited" }, origin);
    if (!(await verifyPassword(currentPassword, credential))) return json(401, { error: "invalid-credentials" }, origin);
  } else if (!isRecentAuth(session, now)) {
    return json(403, { error: "reauth-required" }, origin);
  }

  if (await emailInUse(env, newEmail)) return json(200, { ok: true }, origin);

  const issued = await issueEmailToken(env, {
    uid: credential.uid, accountUid: principal.uid, purpose: EMAIL_TOKEN_PURPOSES.CHANGE_EMAIL, email: newEmail, now
  });
  const sent = await sendAuthMail(env, { to: newEmail, ...buildChangeEmailMail({ link: changeEmailLink(env, issued.token) }) });
  if (!sent.ok) {
    await invalidateEmailToken(env, issued.tokenHash, now);
    return json(502, { error: "mail-failed" }, origin);
  }
  return json(200, { ok: true }, origin);
}

// ---------- POST /auth/email/change/confirm ----------
//   本文 { token }。change_email トークンを CAS で単回消費 → 資格情報のメールを新しいものにし、hub_id の有効なセッションのメールもそろえる
export async function handleEmailChangeConfirm(request, env, origin) {
  if (!env.DB) return json(503, { error: "not-configured" }, origin);
  const body = await readJson(request);
  const token = body && typeof body.token === "string" ? body.token : "";
  if (!isEmailTokenFormat(token)) return json(400, { error: "invalid-token" }, origin);
  const now = Math.floor(Date.now() / 1000);
  const tokenHash = await sha256Hex(token);
  const row = await findEmailTokenByHash(env, tokenHash);
  if (!row || row.purpose !== EMAIL_TOKEN_PURPOSES.CHANGE_EMAIL) return json(400, { error: "invalid-token" }, origin);
  if (row.used_at != null) return json(400, { error: "token-used" }, origin);
  if (!(Number(row.expires_at) > now)) return json(400, { error: "token-expired" }, origin);
  const credential = await findCredentialByUid(env, row.uid);
  if (!credential) return json(400, { error: "invalid-token" }, origin);
  const newEmail = normalizeEmail(row.email);
  if (!isValidEmail(newEmail)) return json(400, { error: "invalid-token" }, origin);
  const accountUid = typeof row.account_uid === "string" && row.account_uid ? row.account_uid : credential.uid;
  const taken = await findCredentialByEmail(env, newEmail);
  if (taken && taken.uid !== credential.uid) return json(409, { error: "email-in-use" }, origin);
  // Phase 6 PR 6-16: Google など OAuth の対応表で同じメールが別のアカウントに使われていたら変えない（request 側の emailInUse と同じ条件。
  //   本人のアカウントに繋がっている行（accountUid が同じ）は除く）
  if (await findAuthIdentityByEmail(env, newEmail, { excludeAccountUid: accountUid })) return json(409, { error: "email-in-use" }, origin);

  const consumed = await consumeEmailToken(env, tokenHash, EMAIL_TOKEN_PURPOSES.CHANGE_EMAIL, now);
  if (consumed !== 1) return json(400, { error: "token-used" }, origin);

  await env.DB.batch([
    credentialUpsertStatement(env, {
      uid: credential.uid, email: newEmail, scheme: credential.scheme, iterations: Number(credential.iterations),
      salt: credential.salt, passwordHash: credential.password_hash, source: credential.source, now
    }),
    env.DB.prepare("UPDATE auth_sessions SET email = ? WHERE uid = ? AND provider = ? AND revoked_at IS NULL")
      .bind(newEmail, accountUid, LOGIN_PROVIDERS.HUB_ID)
  ]);
  return json(200, { ok: true, changed: true }, origin);
}

// ---------- POST /auth/reauth/password ----------
//   本文 { password }。現在のパスワードを確かめ、セッションの auth_time を今に更新して新しいアクセストークンを返す
//   （アカウント削除・メール変更・ログイン手段の解除などの「最近の再認証」に使う）
export async function handleReauthPassword(request, env, origin) {
  const auth = await authenticate(request, env, origin);
  if (auth.response) return auth.response;
  const { session, now } = auth;
  const body = await readJson(request);
  const password = body && typeof body.password === "string" ? body.password : "";
  if (!password || password.length > PASSWORD_MAX_LENGTH) return json(400, { error: "invalid-request" }, origin);

  const found = await credentialForSession(env, session);
  if (found.error) return json(502, { error: "upstream" }, origin);
  const credential = found.credential;
  if (!credential) return json(409, { error: "no-password" }, origin);
  if (!(await allowRate(env, await passwordRateKey(credential.email)))) return json(429, { error: "rate-limited" }, origin);
  if (!(await verifyPassword(password, credential))) return json(401, { error: "invalid-credentials" }, origin);

  await touchSessionAuthTime(env, session.sid, now);
  const aTtl = accessTtl(env);
  const access = await signJwt(env, buildAccessClaims({
    uid: session.uid, email: session.email,
    emailVerified: session.email_verified === 1 || session.email_verified === true,
    loginProvider: session.provider, authTime: now, sid: session.sid, now, ttl: aTtl,
    issuer: authIssuer(env), audience: authAudience(env)
  }));
  return json(200, {
    ok: true, token_type: "Bearer", access_token: access, expires_in: aTtl, auth_time: now
  }, origin);
}

// ---------- GET /session/list ----------
//   自分の有効なセッション（失効済み・期限切れは含まない）。refresh_hash は返さない。current は今のアクセストークンのセッション
export async function handleSessionList(request, env, origin) {
  const auth = await authenticate(request, env, origin);
  if (auth.response) return auth.response;
  const { principal, session, now } = auth;
  const rows = await listSessionsByUid(env, principal.uid, now);
  return json(200, {
    sessions: rows.map((r) => ({
      sid: r.sid,
      provider: r.provider,
      email: r.email,
      email_verified: r.email_verified === 1 || r.email_verified === true,
      auth_time: Number(r.auth_time),
      created_at: Number(r.created_at),
      last_refreshed_at: Number(r.last_refreshed_at),
      expires_at: Number(r.expires_at),
      current: r.sid === session.sid
    }))
  }, origin);
}

// ---------- DELETE /session/:sid ----------
//   自分の 1 セッションを失効させる。他人のセッションは 404 not-found（あること自体を漏らさない）
export async function handleSessionRevoke(request, env, origin, sid) {
  const auth = await authenticate(request, env, origin);
  if (auth.response) return auth.response;
  const { principal, session, now } = auth;
  const row = await findSessionBySid(env, sid);
  if (!row || row.uid !== principal.uid) return json(404, { error: "not-found" }, origin);
  if (row.revoked_at == null) await revokeSessionBySid(env, sid, now);
  const current = sid === session.sid;
  return json(200, { ok: true, sid, current }, origin, current ? { "Set-Cookie": refreshCookie("", 0) } : {});
}

// ---------- POST /session/revoke-all ----------
//   本文 { keep_current?: true }。既定は全セッション失効（今のセッションも含む。Cookie も消す）。
//   keep_current: true のときは今のセッションだけ残す
export async function handleRevokeAll(request, env, origin) {
  const auth = await authenticate(request, env, origin);
  if (auth.response) return auth.response;
  const { principal, session, now } = auth;
  const body = await readJson(request);
  if (body && body.keep_current === true) {
    const n = await revokeOtherSessions(env, principal.uid, session.sid, now);
    return json(200, { ok: true, kept_current: true, revoked_sessions: n }, origin);
  }
  await revokeSessionsByUid(env, principal.uid, now);
  return json(200, { ok: true }, origin, { "Set-Cookie": refreshCookie("", 0) });
}

// ---------- パスキーの管理用の id ----------
// auth_passkeys.id（credential ID）は外に出さず、削除のときだけ使う短い id（SHA-256 の先頭 16 桁の 16 進数）を返す。
//   同じ credential ID からは常に同じ id になるので、一覧で見せた id をそのまま DELETE /passkey/:id に使える
export async function passkeyPidOf(credentialId) {
  return (await sha256Hex(String(credentialId || ""))).slice(0, 16);
}

// 管理画面（GET /auth/methods）で返す、その人のパスキーの一覧（credential ID・公開鍵は含めない）
export async function listPasskeysForMethods(env, uid) {
  const res = await env.DB.prepare(
    "SELECT id, name, transports, created_at, used_at FROM auth_passkeys WHERE uid = ? ORDER BY created_at ASC"
  ).bind(uid).all();
  const rows = (res && Array.isArray(res.results)) ? res.results : [];
  const list = [];
  for (const r of rows) {
    list.push({
      id: await passkeyPidOf(r.id),
      name: String(r.name || ""),
      transports: String(r.transports || "").split(",").filter(Boolean),
      created_at: Number(r.created_at) || null,
      last_used_at: Number(r.used_at) || null
    });
  }
  return list;
}

// ---------- GET /auth/methods ----------
//   ログイン手段の一覧（SK Hub ID のパスワード＋OAuth の連携）と、登録しているパスキーの一覧（passkeys・passkey_count）。最後の 1 手段の判定にも使う
//   パスキーの一覧は、credential ID・公開鍵を含めない（id は削除用の短いハッシュ）
export async function handleMethods(request, env, origin) {
  const auth = await authenticate(request, env, origin);
  if (auth.response) return auth.response;
  const { principal, session } = auth;
  const identities = await listAuthIdentitiesByAccountUid(env, principal.uid);
  const found = await credentialForSession(env, session);
  if (found.error) return json(502, { error: "upstream" }, origin);
  const methods = [];
  if (found.credential) {
    methods.push({
      provider: "password",
      email: normalizeEmail(found.credential.email),
      linked_at: Number(found.credential.created_at) || null
    });
  }
  for (const it of identities) {
    methods.push({ provider: it.provider, email: normalizeEmail(it.email), linked_at: Number(it.created_at) || null });
  }
  let passkeys = [];
  try {
    passkeys = await listPasskeysForMethods(env, principal.uid);
  } catch (e) {
    passkeys = []; // パスキーの表が無い環境でも、ほかの手段の一覧は返す
  }
  return json(200, { methods, count: methods.length, passkeys, passkey_count: passkeys.length }, origin);
}

// ---------- DELETE /auth/methods/:provider ----------
//   provider は password / google / github / microsoft / line / kakao。最後の 1 手段は解除できない（409 last-method）
//   ・最近の再認証（auth_time から 240 秒以内）が必要
//   ・その手段でログインしたセッションは失効させる（今のセッションがそれなら Cookie も消す）
//   ・最後の 1 手段の判定は 1 本の条件付き DELETE で原子的に行う（同時に 2 つ外しても 0 にならない）
export async function handleMethodUnlink(request, env, origin, provider) {
  const auth = await authenticate(request, env, origin);
  if (auth.response) return auth.response;
  const { principal, session, now } = auth;
  if (!METHOD_PROVIDERS.includes(provider)) return json(400, { error: "invalid-provider" }, origin);
  if (!isRecentAuth(session, now)) return json(403, { error: "reauth-required" }, origin);

  const found = await credentialForSession(env, session);
  if (found.error) return json(502, { error: "upstream" }, origin);
  const credential = found.credential;

  if (provider === "password") {
    if (!credential) return json(404, { error: "not-linked" }, origin);
    const res = await env.DB.prepare(
      "DELETE FROM auth_credentials WHERE uid = ? AND (SELECT COUNT(*) FROM auth_identities WHERE account_uid = ?) > 0"
    ).bind(credential.uid, principal.uid).run();
    const changed = Number((res && res.meta && res.meta.changes) || 0);
    if (changed !== 1) return json(409, { error: "last-method" }, origin);
    await revokeSessionsByUidAndProvider(env, principal.uid, LOGIN_PROVIDERS.HUB_ID, now);
    const currentGone = session.provider === LOGIN_PROVIDERS.HUB_ID;
    return json(200, { ok: true, provider, current_session_ended: currentGone }, origin,
      currentGone ? { "Set-Cookie": refreshCookie("", 0) } : {});
  }

  const hasPassword = credential ? 1 : 0;
  const res = await env.DB.prepare(
    "DELETE FROM auth_identities WHERE provider = ? AND account_uid = ? AND ((SELECT COUNT(*) FROM auth_identities WHERE account_uid = ?) + ?) > 1"
  ).bind(provider, principal.uid, principal.uid, hasPassword).run();
  const changed = Number((res && res.meta && res.meta.changes) || 0);
  if (changed !== 1) {
    const existing = await findAuthIdentityByAccountAndProvider(env, provider, principal.uid);
    if (existing) return json(409, { error: "last-method" }, origin);
    return json(404, { error: "not-linked" }, origin);
  }
  await revokeSessionsByUidAndProvider(env, principal.uid, provider, now);
  const currentGone = session.provider === provider;
  return json(200, { ok: true, provider, current_session_ended: currentGone }, origin,
    currentGone ? { "Set-Cookie": refreshCookie("", 0) } : {});
}

// ---------- DELETE /auth/account ----------
//   Auth D1 のアカウント削除。最近の再認証（auth_time から 240 秒以内）が必要
//   auth_refresh_history / auth_sessions / auth_email_tokens / auth_identities / auth_credentials を
//   1 回の env.DB.batch（1 つのトランザクション）で消す
//   ・hub-data の SK Hub Account の本体（accounts 等）はここでは消さない（呼び出し側で hub-data の削除 API を呼ぶ）
export async function handleAccountDelete(request, env, origin) {
  const auth = await authenticate(request, env, origin);
  if (auth.response) return auth.response;
  const { principal, session, now } = auth;
  if (!isRecentAuth(session, now)) return json(403, { error: "reauth-required" }, origin);

  const found = await credentialForSession(env, session);
  if (found.error) return json(502, { error: "upstream" }, origin);
  const credUid = found.credential && typeof found.credential.uid === "string" ? found.credential.uid : "";
  const uid = principal.uid;
  const otherUid = credUid || uid;
  const db = env.DB;
  await db.batch([
    // refresh_history は sessions より先に（sessions を消すと sid が引けなくなる）
    db.prepare("DELETE FROM auth_refresh_history WHERE sid IN (SELECT sid FROM auth_sessions WHERE uid = ?)").bind(uid),
    db.prepare("DELETE FROM auth_sessions WHERE uid = ?").bind(uid),
    db.prepare("DELETE FROM auth_email_tokens WHERE account_uid = ? OR uid IN (?, ?)").bind(uid, uid, otherUid),
    db.prepare("DELETE FROM auth_identities WHERE account_uid = ?").bind(uid),
    db.prepare("DELETE FROM auth_credentials WHERE uid IN (?, ?)").bind(uid, otherUid)
  ]);
  return json(200, { ok: true }, origin, { "Set-Cookie": refreshCookie("", 0) });
}
