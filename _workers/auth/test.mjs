// node _workers/auth/test.mjs
// SK Hub Auth（Phase 2 の土台）のテスト。外部通信なし（Firebase の JWKS・自前の JWKS は fetch を差し替える）。
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import authWorker from "./src/worker.js";
import { signJwt, localPublicJwks, publicJwksList, hasSigningKey, jwkThumbprint, b64url, b64urlJson, b64urlDecode } from "./src/jwt.js";
import {
  LOGIN_PROVIDERS, classifyFirebaseClaims, buildAccessClaims, normalizeFirebasePrincipal,
  normalizeAuthPrincipal, isGoogleLogin,
  publicPrincipal, isValidUid, isValidEmail, normalizeEmail, audMatches,
  authIssuer, authAudience, accessTtl, refreshTtl, DEFAULT_ACCESS_TTL, DEFAULT_REFRESH_TTL,
  isNewAuthAccountUid, DISPLAY_NAME_MAX, PHOTO_URL_MAX, sanitizeDisplayName, sanitizePhotoUrl
} from "./src/claims.js";
import { verifyAuthToken, verifyFirebaseToken, verifyAnyToken, peekHeader, bearer } from "./src/verify.js";
import { isRefreshTokenFormat, sha256Hex } from "./src/sessions.js";
import {
  hashPassword, verifyPassword, timingSafeEqual,
  PASSWORD_SCHEME, PASSWORD_ITERATIONS, PASSWORD_SALT_BYTES, PASSWORD_KEY_BYTES, PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH, PASSWORD_POLICY_MAX_LENGTH, passwordPolicyProblem
} from "./src/password.js";
import {
  isEmailTokenFormat, newEmailToken, EMAIL_TOKEN_PURPOSES, EMAIL_TOKEN_TTL, EMAIL_TOKEN_PURGE_GRACE
} from "./src/email-tokens.js";
import {
  mailConfigured, mailFrom, linkBase, buildVerifyEmailMail, buildPasswordResetMail, buildChangeEmailMail, buildAccountExistsMail,
  DEFAULT_MAIL_FROM, DEFAULT_LINK_BASE
} from "./src/mail.js";
import { REAUTH_WINDOW_SECONDS, METHOD_PROVIDERS, newIdentityUid, verifyLink, resetLink, changeEmailLink } from "./src/account-api.js";
import { resolveSkUid } from "./src/identity.js";
import { hasDataAccess } from "./src/hub-data.js";
import {
  OAUTH_PROVIDERS, OAUTH_COOKIE, OAUTH_COOKIE_MAX_AGE, DEFAULT_OAUTH_RETURN_TO,
  oauthProviderConfig, isOAuthProviderConfigured, oauthRedirectUri, validateReturnTo,
  newOAuthRequest, signOAuthState, verifyOAuthState, buildAuthorizeUrl, constantTimeEqualString,
  OAUTH_FIRST_ACCOUNT_PROVIDERS, canCreateFirstAccount
} from "./src/oauth.js";
import { newOAuthAccountUid } from "./src/identities.js";
import { decodeCbor, derToRawEcdsa, coseToVerifyKey, verifyPasskeyRegistration, verifyPasskeyAssertion } from "./src/webauthn.js";
import { PASSKEY_MAX, passkeyRpId, passkeyOrigins, passkeyRelyingParty, countPasskeys, listPasskeys } from "./src/passkey.js";
import { liffChannelIds, verifyLiffAccessToken } from "./src/liff.js";
import { buildSeedStatements } from "./scripts/hub-id-reset-seed-sql.mjs";

// ---------- 純粋な関数（claims.js） ----------
assert.equal(normalizeEmail("  Sakuei@Example.COM "), "sakuei@example.com");
assert.equal(isValidEmail("sakuei@example.com"), true);
assert.equal(isValidEmail("bad"), false);
assert.equal(isValidUid("uid-1"), true);
assert.equal(isValidUid("a/b"), false);
assert.equal(isValidUid("__x__"), false);
assert.equal(audMatches("sk-hub", "sk-hub"), true);
assert.equal(audMatches(["sk-hub", "other"], "sk-hub"), true);
assert.equal(audMatches("other", "sk-hub"), false);
assert.equal(authIssuer({}), "https://auth.sk-hub.jp");
assert.equal(authAudience({}), "sk-hub");
assert.equal(accessTtl({}), DEFAULT_ACCESS_TTL);
assert.equal(refreshTtl({}), DEFAULT_REFRESH_TTL);
assert.equal(accessTtl({ AUTH_ACCESS_TTL: "600" }), 600);

// ログイン手段の判定（_workers/hub-id/src/identity-core.js の classifyFirebaseToken と同じ意味）
const cls = (claims) => classifyFirebaseClaims(claims).loginProvider;
assert.equal(cls({ firebase: { sign_in_provider: "password" }, email_verified: true }), LOGIN_PROVIDERS.HUB_ID);
assert.equal(cls({ firebase: { sign_in_provider: "google.com" } }), LOGIN_PROVIDERS.GOOGLE);
assert.equal(cls({ firebase: { sign_in_provider: "github.com" } }), LOGIN_PROVIDERS.GITHUB);
assert.equal(cls({ firebase: { sign_in_provider: "microsoft.com" } }), LOGIN_PROVIDERS.MICROSOFT);
assert.equal(cls({ firebase: { sign_in_provider: "anonymous" } }), LOGIN_PROVIDERS.ANONYMOUS);
assert.equal(cls({ firebase: { sign_in_provider: "custom" }, skLogin: "line" }), LOGIN_PROVIDERS.LINE);
assert.equal(cls({ firebase: { sign_in_provider: "custom" }, skLogin: "kakao" }), LOGIN_PROVIDERS.KAKAO);
assert.equal(cls({ firebase: { sign_in_provider: "custom" }, skLogin: "passkey" }), LOGIN_PROVIDERS.PASSKEY);
assert.equal(cls({ firebase: { sign_in_provider: "custom" }, skLogin: "of8" }), LOGIN_PROVIDERS.OF8);
assert.equal(cls({ firebase: { sign_in_provider: "custom" }, hub_id: true }), LOGIN_PROVIDERS.HUB_ID);
assert.equal(cls({ firebase: { sign_in_provider: "custom" }, sso: true }), LOGIN_PROVIDERS.SSO);
assert.equal(cls({ firebase: { sign_in_provider: "custom" }, sso: true, hub_id: true }), LOGIN_PROVIDERS.HUB_ID);
assert.equal(cls({}), LOGIN_PROVIDERS.UNKNOWN);
assert.equal(classifyFirebaseClaims({ firebase: { sign_in_provider: "google.com" }, email_verified: false }).google, false);

// アクセストークンのクレーム
const baseClaims = buildAccessClaims({
  uid: "uid-1", email: "Sakuei@Example.com", emailVerified: true, loginProvider: "google",
  authTime: 1000, sid: "sid-1", now: 2000, ttl: 900, issuer: "https://auth.sk-hub.jp", audience: "sk-hub"
});
assert.equal(baseClaims.sub, "uid-1");
assert.equal(baseClaims.iss, "https://auth.sk-hub.jp");
assert.equal(baseClaims.aud, "sk-hub");
assert.equal(baseClaims.iat, 2000);
assert.equal(baseClaims.exp, 2900);
assert.equal(baseClaims.auth_time, 1000);
assert.equal(baseClaims.token_use, "access");
assert.equal(baseClaims.sid, "sid-1");
assert.equal(baseClaims.email, "sakuei@example.com");
assert.equal(baseClaims.email_verified, true);
assert.equal(baseClaims.login_provider, "google");
assert.equal(baseClaims.google, true);   // Google でメール確認済み
assert.equal(baseClaims.sso, true);      // 互換クレーム
assert.equal(baseClaims.hub_id, undefined);

const hubClaims = buildAccessClaims({
  uid: "uid-1", email: "a@example.com", emailVerified: true, loginProvider: "hub_id",
  sid: "sid-2", now: 2000, ttl: 900, issuer: "https://auth.sk-hub.jp", audience: "sk-hub"
});
assert.equal(hubClaims.hub_id, true);
assert.equal(hubClaims.sso, true);
assert.equal(hubClaims.google, undefined); // 招待制（Google 限定）は通さない
assert.equal(hubClaims.skLogin, undefined);

const lineClaims = buildAccessClaims({
  uid: "uid-1", email: "", emailVerified: false, loginProvider: "line",
  sid: "sid-3", now: 2000, ttl: 900, issuer: "https://auth.sk-hub.jp", audience: "sk-hub"
});
assert.equal(lineClaims.skLogin, "line");
assert.equal(lineClaims.sso, true);
assert.equal(lineClaims.google, undefined);

const anonClaims = buildAccessClaims({
  uid: "uid-1", email: "", emailVerified: false, loginProvider: "anonymous",
  sid: "sid-4", now: 2000, ttl: 900, issuer: "https://auth.sk-hub.jp", audience: "sk-hub"
});
assert.equal(anonClaims.sso, undefined);
assert.equal(anonClaims.token_use, "access");

assert.throws(() => buildAccessClaims({ uid: "a/b", loginProvider: "google", sid: "s", now: 1, ttl: 1, issuer: "i", audience: "a" }), TypeError);
assert.throws(() => buildAccessClaims({ uid: "u", loginProvider: "", sid: "s", now: 1, ttl: 1, issuer: "i", audience: "a" }), TypeError);

// publicPrincipal（外に出してよい形だけ）
assert.deepEqual(publicPrincipal({
  source: "auth", uid: "u", email: "a@example.com", emailVerified: true, loginProvider: "google",
  authTime: 10, expiresAt: 20, sid: "secret-sid", claims: { sso: true }
}), { uid: "u", email: "a@example.com", email_verified: true, login_provider: "google", auth_time: 10, expires_at: 20, source: "auth" });

// 表示用の名前・アイコン（sanitizeDisplayName・sanitizePhotoUrl）: 名前は 100 文字・制御文字なし、アイコンは https:// の URL だけ
assert.equal(DISPLAY_NAME_MAX, 100);
assert.equal(PHOTO_URL_MAX, 512);
assert.equal(sanitizeDisplayName("  SK  "), "SK");
assert.equal(sanitizeDisplayName("咲榮\n\tSK"), "咲榮 SK", "制御文字は空白に、連続する空白は 1 つに");
assert.equal(sanitizeDisplayName("a".repeat(150)), "a".repeat(100), "100 文字までに切る");
assert.equal(sanitizeDisplayName("😀".repeat(120)), "😀".repeat(100), "サロゲートペアを分割しない");
assert.equal(sanitizeDisplayName("   \n\t "), "");
assert.equal(sanitizeDisplayName(null), "");
assert.equal(sanitizeDisplayName(123), "");
assert.equal(sanitizeDisplayName({ toString: () => "x" }), "");
assert.equal(sanitizePhotoUrl("https://example.com/p.png"), "https://example.com/p.png");
assert.equal(sanitizePhotoUrl("  https://example.com/p.png  "), "https://example.com/p.png");
assert.equal(sanitizePhotoUrl("https://example.com/" + "a".repeat(480)).length <= PHOTO_URL_MAX, true, "512 文字までは通す");
assert.equal(sanitizePhotoUrl("https://example.com/" + "a".repeat(500)), "", "512 文字を超える URL は空");
assert.equal(sanitizePhotoUrl("javascript:alert(1)"), "", "javascript: は弾く");
assert.equal(sanitizePhotoUrl("data:image/png;base64,AAAA"), "", "data: は弾く");
assert.equal(sanitizePhotoUrl("http://example.com/p.png"), "", "http: は弾く（https だけ）");
assert.equal(sanitizePhotoUrl("https://user:pass@example.com/p.png"), "", "資格情報付きの URL は弾く");
assert.equal(sanitizePhotoUrl("//example.com/p.png"), "");
assert.equal(sanitizePhotoUrl("not a url"), "");
assert.equal(sanitizePhotoUrl(null), "");
assert.equal(sanitizePhotoUrl(123), "");

// リフレッシュトークンの形
assert.equal(isRefreshTokenFormat("rt_" + "a".repeat(43)), true);
assert.equal(isRefreshTokenFormat("rt_short"), false);
assert.equal(isRefreshTokenFormat(""), false);

// ---------- 招待制プロダクト（当面 Google 限定）の判定 ----------
const authPrincipalOf = (loginProvider, emailVerified = true, uid = "uid-1") => normalizeAuthPrincipal(
  buildAccessClaims({
    uid, email: "a@example.com", emailVerified, loginProvider, sid: "sid-1",
    now: 2000, ttl: 900, issuer: "https://auth.sk-hub.jp", audience: "sk-hub"
  })
);
assert.equal(isGoogleLogin(authPrincipalOf("google", true)), true);
assert.equal(isGoogleLogin(authPrincipalOf("google", false)), false); // メール未確認の Google は弾く
for (const p of ["hub_id", "github", "microsoft", "line", "kakao", "passkey", "sso", "anonymous", "unknown"]) {
  assert.equal(isGoogleLogin(authPrincipalOf(p, true)), false, p); // SK Hub ID・他のプロバイダは弾く
}
// Firebase のトークンを principal にそろえたものも同じ判定
const fbPrincipalOf = (provider, emailVerified = true) => normalizeFirebasePrincipal({
  sub: "uid-1", email: "a@example.com", email_verified: emailVerified,
  firebase: { sign_in_provider: provider }
});
assert.equal(isGoogleLogin(fbPrincipalOf("google.com", true)), true);
assert.equal(isGoogleLogin(fbPrincipalOf("google.com", false)), false);
assert.equal(isGoogleLogin(fbPrincipalOf("password", true)), false); // SK Hub ID
assert.equal(isGoogleLogin(fbPrincipalOf("github.com", true)), false);
assert.equal(isGoogleLogin(fbPrincipalOf("custom", true)), false);
assert.equal(isGoogleLogin(null), false);
assert.equal(isGoogleLogin({}), false);
assert.equal(isGoogleLogin({ loginProvider: "google", emailVerified: true, uid: "" }), false);
assert.equal(isGoogleLogin({ loginProvider: "google", emailVerified: true, uid: "a/b" }), false);

// ---------- SK Hub ID（identity_uid）→ sk_uid の解決（_workers/hub-id の /exchange と同じ規則） ----------
assert.deepEqual(resolveSkUid({ identityUid: "id-1", identity: null, ownAccountExists: true }), { action: "sign-in", accountUid: "id-1" });
assert.deepEqual(resolveSkUid({ identityUid: "id-1", identity: null, ownAccountExists: false }), { action: "not-linked", reason: "unlinked" });
assert.deepEqual(resolveSkUid({ identityUid: "id-1", identity: { accountUid: "acc-1", status: "active" }, accountExists: true }), { action: "sign-in", accountUid: "acc-1" });
assert.deepEqual(resolveSkUid({ identityUid: "id-1", identity: { accountUid: "acc-1", status: "active" }, accountExists: false }), { action: "not-linked", reason: "relink" });
assert.deepEqual(resolveSkUid({ identityUid: "id-1", identity: { accountUid: "id-1", status: "active" }, accountExists: false }), { action: "not-linked", reason: "create-account" });
assert.deepEqual(resolveSkUid({ identityUid: "id-1", identity: { accountUid: "acc-1", status: "disabled" }, accountExists: true }), { action: "deny", reason: "disabled" });
assert.deepEqual(resolveSkUid({ identityUid: "id-1", identity: { accountUid: null, status: "active" }, ownAccountExists: true }), { action: "sign-in", accountUid: "id-1" });
// ①（対応表）が優先で、本体が無ければ ②（accounts/{identity_uid}）には落ちない
assert.deepEqual(resolveSkUid({ identityUid: "id-1", identity: { accountUid: "acc-1" }, accountExists: false, ownAccountExists: true }), { action: "not-linked", reason: "relink" });
assert.equal(resolveSkUid({ identityUid: "" }).action, "deny");

// ---------- Phase 6 PR 6-16-C: 移行前 SK Hub ID の仮 credential を置く SQL（scripts/hub-id-reset-seed-sql.mjs） ----------
{
  const fixedSalt = () => new Uint8Array(16).fill(7);
  const fixedHash = () => new Uint8Array(32).fill(9);
  const ids = [
    { identity_uid: "id-hub-a", account_uid: "id-hub-a", kind: "hub_id", email: "HubA@Example.com", email_verified: 1, status: "active" },
    { identity_uid: "id-hub-b", account_uid: "id-hub-b", kind: "hub_id", email: "hub-b@example.com", email_verified: 1, status: "disabled" },
    { identity_uid: "id-hub-c", account_uid: "id-hub-c", kind: "hub_id", email: "hub-c@example.com", email_verified: 1, status: "active" },
    { identity_uid: "id-goog-d", account_uid: "id-goog-d", kind: "google", email: "goog-d@example.com", email_verified: 1, status: "active" }
  ];
  const { statements, skipped } = buildSeedStatements({ identities: ids, credentials: [{ uid: "id-hub-c", email: "hub-c@example.com" }], now: 1700000000, salt: fixedSalt, hash: fixedHash });
  assert.equal(statements.length, 1);
  assert.equal(statements[0].uid, "id-hub-a");
  assert.equal(statements[0].email, "huba@example.com", "メールは小文字で入れる");
  assert.equal(statements[0].sql.startsWith("INSERT OR IGNORE INTO auth_credentials (uid, email, scheme, iterations, salt, password_hash, source, created_at, updated_at) VALUES"), true);
  assert.ok(statements[0].sql.includes("'id-hub-a', 'huba@example.com', 'pbkdf2-sha256', 100000, "));
  assert.ok(statements[0].sql.includes(", 'firebase_lazy', 1700000000, 1700000000);"));
  // salt 16 バイト・hash 32 バイトの base64url（22 文字・43 文字）で、どのパスワードとも一致しない
  const tuple = statements[0].sql.slice(statements[0].sql.indexOf("VALUES (") + 8);
  const vals = tuple.slice(0, -2).split(", ").map((v) => v.replace(/^'|'$/g, ""));
  assert.equal(vals.length, 9);
  assert.equal(b64urlDecode(vals[4]).length, 16, "salt は 16 バイト");
  assert.equal(b64urlDecode(vals[5]).length, 32, "password_hash は 32 バイト");
  assert.equal(skipped.map((s) => s.reason).sort().join(","), ["credential-exists", "disabled", "not-hub-id"].sort().join(","));
  // すでに同じメールの credential がある人（別 uid）には作らない
  const noDup = buildSeedStatements({ identities: [ids[0]], credentials: [{ uid: "other", email: "HUBA@example.com" }], now: 1700000000 });
  assert.equal(noDup.statements.length, 0);
  assert.equal(noDup.skipped[0].reason, "email-credential-exists");
}

// ---------- パスワードのハッシュ（PBKDF2-HMAC-SHA-256・100,000 回・16 バイト salt・32 バイト導出） ----------
{
  const password = "correct horse battery staple";
  const record = await hashPassword(password);
  assert.equal(record.scheme, "pbkdf2-sha256");
  assert.equal(record.scheme, PASSWORD_SCHEME);
  assert.equal(record.iterations, 100000);
  assert.equal(record.iterations, PASSWORD_ITERATIONS);
  assert.equal(b64urlDecode(record.salt).length, PASSWORD_SALT_BYTES);
  assert.equal(b64urlDecode(record.salt).length, 16);
  assert.equal(b64urlDecode(record.passwordHash).length, PASSWORD_KEY_BYTES);
  assert.equal(b64urlDecode(record.passwordHash).length, 32);
  assert.equal(JSON.stringify(record).includes(password), false, "平文は入らない");

  const row = { scheme: record.scheme, iterations: record.iterations, salt: record.salt, password_hash: record.passwordHash };
  assert.equal(await verifyPassword(password, row), true);
  assert.equal(await verifyPassword("wrong password", row), false);

  // salt は呼び出しごとに新しい乱数（同じパスワードでもハッシュが変わる）
  const record2 = await hashPassword(password);
  assert.notEqual(record2.salt, record.salt);
  assert.notEqual(record2.passwordHash, record.passwordHash);
  assert.equal(await verifyPassword(password, { ...row, salt: record2.salt, password_hash: record2.passwordHash }), true);

  // Node の pbkdf2Sync（PBKDF2-HMAC-SHA-256・100,000 回・32 バイト）と同じ値になる
  const fixedSalt = new Uint8Array(16).map((_, i) => i + 1);
  const fixed = await hashPassword("pw-for-vector", { salt: fixedSalt });
  assert.equal(fixed.salt, b64url(fixedSalt));
  assert.equal(fixed.passwordHash, crypto.pbkdf2Sync("pw-for-vector", Buffer.from(fixedSalt), 100000, 32, "sha256").toString("base64url"));

  // 壊れた行・形式違い・切り詰めは通さない
  assert.equal(await verifyPassword(password, { ...row, scheme: "scrypt" }), false);
  assert.equal(await verifyPassword(password, { ...row, iterations: 1 }), false);
  assert.equal(await verifyPassword(password, { ...row, iterations: 99999999 }), false);
  assert.equal(await verifyPassword(password, { ...row, iterations: "abc" }), false);
  assert.equal(await verifyPassword(password, { ...row, salt: b64url(new Uint8Array(8)) }), false);
  assert.equal(await verifyPassword(password, { ...row, password_hash: b64url(b64urlDecode(record.passwordHash).slice(0, 16)) }), false);
  assert.equal(await verifyPassword(password, { ...row, password_hash: "@@@not-base64@@@" }), false);
  const tampered = b64urlDecode(record.passwordHash);
  tampered[0] ^= 1;
  assert.equal(await verifyPassword(password, { ...row, password_hash: b64url(tampered) }), false);
  assert.equal(await verifyPassword("", row), false);
  assert.equal(await verifyPassword("x".repeat(PASSWORD_MAX_LENGTH + 1), row), false);
  assert.equal(await verifyPassword(password, null), false);
  assert.equal(await verifyPassword(password, {}), false);
  await assert.rejects(() => hashPassword(""), TypeError);

  // 定数時間比較
  assert.equal(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3])), true);
  assert.equal(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4])), false);
  assert.equal(timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3])), false);
  assert.equal(timingSafeEqual("abc", "abc"), false);
}

// hub-data の内部 API の設定チェック（Phase 6 PR 6-15。INTERNAL_KEY が要る）
assert.equal(hasDataAccess({}), false);
assert.equal(hasDataAccess({ INTERNAL_KEY: "" }), false);
assert.equal(hasDataAccess({ INTERNAL_KEY: "k" }), true);

// ---------- OAuth（Google / GitHub / Microsoft / LINE / Kakao）の純粋な部分 ----------
assert.deepEqual(OAUTH_PROVIDERS, ["google", "github", "microsoft", "line", "kakao"]);
// Phase 6 PR 6-16-B: 初回アカウント作成の対象は Google / GitHub だけ、メール確認済みの有効なメールがあるプロフィールに限る
assert.deepEqual(OAUTH_FIRST_ACCOUNT_PROVIDERS, ["google", "github"]);
assert.equal(canCreateFirstAccount("google", { subject: "g-1", email: "New@Example.com", emailVerified: true }), true);
assert.equal(canCreateFirstAccount("github", { subject: "12345", email: "gh@example.com", emailVerified: true }), true);
for (const p of ["microsoft", "line", "kakao", "twitter"]) {
  assert.equal(canCreateFirstAccount(p, { subject: "s", email: "a@example.com", emailVerified: true }), false, p);
}
assert.equal(canCreateFirstAccount("google", { subject: "g-1", email: "new@example.com", emailVerified: false }), false, "メール未確認は対象外");
assert.equal(canCreateFirstAccount("google", { subject: "g-1", email: "new@example.com" }), false, "emailVerified が無いのも対象外");
assert.equal(canCreateFirstAccount("google", { subject: "g-1", email: "", emailVerified: true }), false, "メールが無いと対象外（LINE / Kakao と同じく空メールでは作らない）");
assert.equal(canCreateFirstAccount("google", { subject: "", email: "new@example.com", emailVerified: true }), false, "subject が無いと対象外");
assert.equal(canCreateFirstAccount("github", null), false);
// 初回アカウント作成の sk_uid と、新 Auth だけで作ったアカウントの UID の判定
assert.match(newOAuthAccountUid(), /^sk_[A-Za-z0-9_-]{22}$/);
assert.notEqual(newOAuthAccountUid(), newOAuthAccountUid());
assert.equal(isValidUid(newOAuthAccountUid()), true);
assert.equal(isNewAuthAccountUid("sk_" + "a".repeat(22)), true);
assert.equal(isNewAuthAccountUid("hubid_" + "b".repeat(22)), true);
assert.equal(isNewAuthAccountUid("uid-google-acct-1"), false);
assert.equal(isNewAuthAccountUid("sk_short"), false);
assert.equal(isNewAuthAccountUid("fx_" + "a".repeat(22)), false);
assert.equal(isNewAuthAccountUid(""), false);
assert.equal(isNewAuthAccountUid(null), false);
assert.equal(OAUTH_COOKIE, "__Host-sk_auth_oauth");
assert.equal(OAUTH_COOKIE_MAX_AGE, 600);
assert.equal(DEFAULT_OAUTH_RETURN_TO, "https://account.sk-hub.jp/");
assert.equal(oauthRedirectUri({ AUTH_ISSUER: "https://auth.sk-hub.jp" }, "google"), "https://auth.sk-hub.jp/auth/google/callback");
assert.equal(oauthRedirectUri({}, "github"), "https://auth.sk-hub.jp/auth/github/callback");
assert.equal(oauthRedirectUri({}, "microsoft"), "https://auth.sk-hub.jp/auth/microsoft/callback");
assert.equal(oauthRedirectUri({}, "line"), "https://auth.sk-hub.jp/auth/line/callback");
assert.equal(oauthRedirectUri({}, "kakao"), "https://auth.sk-hub.jp/auth/kakao/callback");

// プロバイダの設定（client_secret は env のシークレットから。未設定は not configured）
const gCfg = oauthProviderConfig({ GOOGLE_OAUTH_CLIENT_ID: "gid", GOOGLE_OAUTH_CLIENT_SECRET: "gsec" }, "google");
assert.equal(gCfg.authorizeUrl, "https://accounts.google.com/o/oauth2/v2/auth");
assert.equal(gCfg.tokenUrl, "https://oauth2.googleapis.com/token");
assert.equal(gCfg.scope, "openid email profile");
assert.equal(gCfg.pkce, true);
assert.equal(gCfg.nonce, true);
assert.equal(isOAuthProviderConfigured({ GOOGLE_OAUTH_CLIENT_ID: "gid", GOOGLE_OAUTH_CLIENT_SECRET: "gsec" }, "google"), true);
assert.equal(isOAuthProviderConfigured({ GOOGLE_OAUTH_CLIENT_ID: "gid" }, "google"), false);
assert.equal(isOAuthProviderConfigured({ GOOGLE_OAUTH_CLIENT_ID: "gid", GOOGLE_OAUTH_CLIENT_SECRET: "" }, "google"), false);
const ghCfg = oauthProviderConfig({ GITHUB_OAUTH_CLIENT_ID: "ghid", GITHUB_OAUTH_CLIENT_SECRET: "ghsec" }, "github");
assert.equal(ghCfg.authorizeUrl, "https://github.com/login/oauth/authorize");
assert.equal(ghCfg.scope, "read:user user:email");
assert.equal(ghCfg.pkce, true); // GitHub も 2025-07 から OAuth App で PKCE 対応
assert.equal(ghCfg.nonce, false);
const msCfg = oauthProviderConfig({ MICROSOFT_OAUTH_CLIENT_ID: "msid", MICROSOFT_OAUTH_CLIENT_SECRET: "mssec" }, "microsoft");
assert.equal(msCfg.tenant, "common");
assert.equal(msCfg.authorizeUrl, "https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
assert.equal(msCfg.tokenUrl, "https://login.microsoftonline.com/common/oauth2/v2.0/token");
assert.equal(msCfg.jwksUrl, "https://login.microsoftonline.com/common/discovery/v2.0/keys");
assert.equal(oauthProviderConfig({ MICROSOFT_OAUTH_TENANT: "consumers" }, "microsoft").authorizeUrl, "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize");
assert.equal(oauthProviderConfig({ MICROSOFT_OAUTH_TENANT: "../evil" }, "microsoft").tenant, "common"); // 変な値は common に戻す
assert.equal(oauthProviderConfig({ MICROSOFT_OAUTH_CLIENT_ID: "msid", MICROSOFT_OAUTH_CLIENT_SECRET: "mssec" }, "microsoft").clientId, "msid");
assert.equal(isOAuthProviderConfigured({}, "microsoft"), false);
assert.equal(oauthProviderConfig({}, "twitter"), null);

// LINE / Kakao（Phase 6 PR 6-12-B）の設定。client_secret は env のシークレットから読み、未設定は not configured（fail-closed）
const lineCfg = oauthProviderConfig({ LINE_LOGIN_CHANNEL_ID: "line-cid", LINE_LOGIN_CHANNEL_SECRET: "line-csec" }, "line");
assert.equal(lineCfg.name, "line");
assert.equal(lineCfg.authorizeUrl, "https://access.line.me/oauth2/v2.1/authorize");
assert.equal(lineCfg.tokenUrl, "https://api.line.me/oauth2/v2.1/token");
assert.equal(lineCfg.jwksUrl, "https://api.line.me/oauth2/v2.1/certs");
assert.equal(lineCfg.issuer, "https://access.line.me");
assert.equal(lineCfg.scope, "openid profile");
assert.equal(lineCfg.scope.includes("email"), false); // メールは取らない
assert.equal(lineCfg.pkce, true);
assert.equal(lineCfg.nonce, true);
assert.equal(isOAuthProviderConfigured({ LINE_LOGIN_CHANNEL_ID: "line-cid", LINE_LOGIN_CHANNEL_SECRET: "line-csec" }, "line"), true);
assert.equal(isOAuthProviderConfigured({ LINE_LOGIN_CHANNEL_ID: "line-cid" }, "line"), false);
assert.equal(isOAuthProviderConfigured({ LINE_LOGIN_CHANNEL_ID: "line-cid", LINE_LOGIN_CHANNEL_SECRET: "" }, "line"), false);
assert.equal(isOAuthProviderConfigured({ LINE_LOGIN_CHANNEL_SECRET: "line-csec" }, "line"), false);
assert.equal(isOAuthProviderConfigured({}, "line"), false);
const kakaoCfg = oauthProviderConfig({ KAKAO_REST_API_KEY: "kakao-rid", KAKAO_CLIENT_SECRET: "kakao-csec" }, "kakao");
assert.equal(kakaoCfg.name, "kakao");
assert.equal(kakaoCfg.authorizeUrl, "https://kauth.kakao.com/oauth/authorize");
assert.equal(kakaoCfg.tokenUrl, "https://kauth.kakao.com/oauth/token");
assert.equal(kakaoCfg.jwksUrl, "https://kauth.kakao.com/.well-known/jwks.json");
assert.equal(kakaoCfg.issuer, "https://kauth.kakao.com");
assert.equal(kakaoCfg.scope, "openid profile_nickname profile_image");
assert.equal(kakaoCfg.scope.includes("email"), false); // メールは取らない
assert.equal(kakaoCfg.pkce, true);
assert.equal(kakaoCfg.nonce, true);
assert.equal(oauthProviderConfig({ KAKAO_CLIENT_ID: "kakao-rid-alt" }, "kakao").clientId, "kakao-rid-alt"); // 旧名でも読める
assert.equal(isOAuthProviderConfigured({ KAKAO_REST_API_KEY: "kakao-rid", KAKAO_CLIENT_SECRET: "kakao-csec" }, "kakao"), true);
assert.equal(isOAuthProviderConfigured({ KAKAO_REST_API_KEY: "kakao-rid" }, "kakao"), false);
assert.equal(isOAuthProviderConfigured({ KAKAO_REST_API_KEY: "kakao-rid", KAKAO_CLIENT_SECRET: "" }, "kakao"), false);
assert.equal(isOAuthProviderConfigured({ KAKAO_CLIENT_SECRET: "kakao-csec" }, "kakao"), false);
assert.equal(isOAuthProviderConfigured({}, "kakao"), false);

// return_to（許可オリジンの完全一致の https URL だけ。無ければ既定）
const ORIGINS_FOR_RT = ["https://sk-hub.jp", "https://account.sk-hub.jp"];
assert.deepEqual(validateReturnTo("", ORIGINS_FOR_RT), { ok: true, value: DEFAULT_OAUTH_RETURN_TO });
assert.deepEqual(validateReturnTo(undefined, ORIGINS_FOR_RT), { ok: true, value: DEFAULT_OAUTH_RETURN_TO });
assert.deepEqual(validateReturnTo("https://account.sk-hub.jp/login?tab=1", ORIGINS_FOR_RT), { ok: true, value: "https://account.sk-hub.jp/login?tab=1" });
for (const bad of [
  "https://evil.example/", "https://sk-hub.jp.evil.example/", "http://sk-hub.jp/", "https://sub.sk-hub.jp/",
  "javascript:alert(1)", "/relative/path", "https://user:pass@account.sk-hub.jp/", "https://account.sk-hub.jp/" + "a".repeat(1100)
]) {
  assert.deepEqual(validateReturnTo(bad, ORIGINS_FOR_RT), { ok: false }, bad);
}

// 定数時間比較
assert.equal(constantTimeEqualString("abc", "abc"), true);
assert.equal(constantTimeEqualString("abc", "abd"), false);
assert.equal(constantTimeEqualString("abc", "ab"), false);
assert.equal(constantTimeEqualString("", ""), false);
assert.equal(constantTimeEqualString(null, "abc"), false);

// state / nonce / PKCE
{
  const a = await newOAuthRequest();
  const b = await newOAuthRequest();
  assert.match(a.state, /^[A-Za-z0-9_-]{43}$/);
  assert.match(a.nonce, /^[A-Za-z0-9_-]{43}$/);
  assert.match(a.verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(a.challenge, b64url(crypto.createHash("sha256").update(a.verifier).digest()));
  assert.notEqual(a.state, b.state);
  assert.notEqual(a.verifier, b.verifier);
}

// 認可 URL（Google: PKCE + nonce + prompt / GitHub: PKCE + state（nonce なし） / Microsoft: PKCE + nonce + response_mode=query）
{
  const req = { state: "s-123", nonce: "n-456", challenge: "c-789" };
  const gu = new URL(buildAuthorizeUrl({ GOOGLE_OAUTH_CLIENT_ID: "gid", GOOGLE_OAUTH_CLIENT_SECRET: "gsec" }, "google", req));
  assert.equal(gu.origin + gu.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(gu.searchParams.get("client_id"), "gid");
  assert.equal(gu.searchParams.get("redirect_uri"), "https://auth.sk-hub.jp/auth/google/callback");
  assert.equal(gu.searchParams.get("response_type"), "code");
  assert.equal(gu.searchParams.get("scope"), "openid email profile");
  assert.equal(gu.searchParams.get("state"), "s-123");
  assert.equal(gu.searchParams.get("nonce"), "n-456");
  assert.equal(gu.searchParams.get("code_challenge"), "c-789");
  assert.equal(gu.searchParams.get("code_challenge_method"), "S256");
  assert.equal(gu.searchParams.get("prompt"), "select_account");
  assert.equal(gu.toString().includes("gsec"), false); // client_secret は入れない
  const ghu = new URL(buildAuthorizeUrl({ GITHUB_OAUTH_CLIENT_ID: "ghid", GITHUB_OAUTH_CLIENT_SECRET: "ghsec" }, "github", req));
  assert.equal(ghu.origin + ghu.pathname, "https://github.com/login/oauth/authorize");
  assert.equal(ghu.searchParams.get("scope"), "read:user user:email");
  assert.equal(ghu.searchParams.get("state"), "s-123");
  assert.equal(ghu.searchParams.get("code_challenge"), "c-789"); // GitHub も PKCE S256
  assert.equal(ghu.searchParams.get("code_challenge_method"), "S256");
  assert.equal(ghu.searchParams.get("nonce"), null); // GitHub は OIDC ではない
  const mu = new URL(buildAuthorizeUrl({ MICROSOFT_OAUTH_CLIENT_ID: "msid", MICROSOFT_OAUTH_CLIENT_SECRET: "mssec" }, "microsoft", req));
  assert.equal(mu.origin + mu.pathname, "https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
  assert.equal(mu.searchParams.get("code_challenge"), "c-789");
  assert.equal(mu.searchParams.get("code_challenge_method"), "S256");
  assert.equal(mu.searchParams.get("nonce"), "n-456");
  assert.equal(mu.searchParams.get("response_mode"), "query");
  // LINE: PKCE S256 + nonce + scope openid profile（prompt などは付けない）
  const lu = new URL(buildAuthorizeUrl({ LINE_LOGIN_CHANNEL_ID: "line-cid", LINE_LOGIN_CHANNEL_SECRET: "line-csec" }, "line", req));
  assert.equal(lu.origin + lu.pathname, "https://access.line.me/oauth2/v2.1/authorize");
  assert.equal(lu.searchParams.get("client_id"), "line-cid");
  assert.equal(lu.searchParams.get("redirect_uri"), "https://auth.sk-hub.jp/auth/line/callback");
  assert.equal(lu.searchParams.get("response_type"), "code");
  assert.equal(lu.searchParams.get("scope"), "openid profile");
  assert.equal(lu.searchParams.get("state"), "s-123");
  assert.equal(lu.searchParams.get("nonce"), "n-456");
  assert.equal(lu.searchParams.get("code_challenge"), "c-789");
  assert.equal(lu.searchParams.get("code_challenge_method"), "S256");
  assert.equal(lu.searchParams.get("prompt"), null);
  assert.equal(lu.toString().includes("line-csec"), false);
  // Kakao: PKCE S256 + nonce + scope openid profile_nickname profile_image
  const ku = new URL(buildAuthorizeUrl({ KAKAO_REST_API_KEY: "kakao-rid", KAKAO_CLIENT_SECRET: "kakao-csec" }, "kakao", req));
  assert.equal(ku.origin + ku.pathname, "https://kauth.kakao.com/oauth/authorize");
  assert.equal(ku.searchParams.get("client_id"), "kakao-rid");
  assert.equal(ku.searchParams.get("redirect_uri"), "https://auth.sk-hub.jp/auth/kakao/callback");
  assert.equal(ku.searchParams.get("response_type"), "code");
  assert.equal(ku.searchParams.get("scope"), "openid profile_nickname profile_image");
  assert.equal(ku.searchParams.get("state"), "s-123");
  assert.equal(ku.searchParams.get("nonce"), "n-456");
  assert.equal(ku.searchParams.get("code_challenge"), "c-789");
  assert.equal(ku.searchParams.get("code_challenge_method"), "S256");
  assert.equal(ku.searchParams.get("prompt"), null);
  assert.equal(ku.toString().includes("kakao-csec"), false);
  assert.equal(buildAuthorizeUrl({}, "google", req), ""); // 未設定は空
  assert.equal(buildAuthorizeUrl({ LINE_LOGIN_CHANNEL_ID: "line-cid" }, "line", req), ""); // secret が無ければ空
  assert.equal(buildAuthorizeUrl({ KAKAO_REST_API_KEY: "kakao-rid" }, "kakao", req), "");
}

console.log("auth claims: all tests passed");

// ---------- 鍵・JWT・dual verify・Worker ----------
{
  // 署名鍵（ES256・P-256）と、Firebase の ID トークンを模す鍵（RS256）
  const ecPair = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ecJwk = ecPair.privateKey.export({ format: "jwk" });
  const signingJwk = { ...ecJwk, kid: "auth-kid-1", alg: "ES256", use: "sig" };

  const otherEc = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
  const otherSigningJwk = { ...otherEc, kid: "auth-kid-1", alg: "ES256", use: "sig" }; // 同じ kid の別鍵

  const fbPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const fbJwk = { ...fbPair.publicKey.export({ format: "jwk" }), kid: "fb-kid", alg: "RS256", use: "sig" };
  const wrongFbPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });

  // サービスアカウント（Firestore REST の読み取り用。テストで作る使い捨ての鍵）
  const saPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const saPrivateKeyPem = saPair.privateKey.export({ type: "pkcs8", format: "pem" });

  // D1（auth_sessions・auth_refresh_history・auth_credentials・auth_identities）の代わりのメモリ
  function makeFakeD1() {
    const rows = new Map();
    const history = new Map(); // refresh_hash → { refresh_hash, sid, rotated_at }
    const creds = new Map();
    const identities = new Map(); // "provider:subject" → { provider, subject, account_uid, email, created_at, updated_at }
    const passkeys = new Map(); // id → { id, uid, rp_id, public_key, counter, transports, name, created_at, used_at }（Phase 6 PR 6-12-D）
    const passkeyChallenges = new Map(); // ticket → { ticket, kind, challenge, rp_id, origin, uid, created_at, expires_at }
    const emailTokens = new Map(); // token_hash → { token_hash, uid, account_uid, purpose, email, created_at, expires_at, used_at }
    const self = { rotateDelayMs: 0, forceRotateMiss: 0, batchCalls: 0, batchSizes: [] }; // テスト用のフック（同時更新・CAS 失敗の再現）
    // D1 の batch()（1 つのトランザクションで順に実行）。ここでは文を順に run するだけ
    async function batch(stmts) {
      self.batchCalls++;
      self.batchSizes.push(stmts.length);
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    }
    const norm = (s) => String(s).replace(/\s+/g, " ").trim();
    function prepare(sql) {
      const q = norm(sql);
      let args = [];
      const stmt = {
        bind(...a) { args = a; return stmt; },
        async run() {
          if (q.startsWith("INSERT INTO auth_sessions (sid, uid, refresh_hash, provider, email, email_verified, auth_time, created_at, last_refreshed_at, expires_at) VALUES")) {
            const [sid, uid, refreshHash, provider, email, emailVerified, authTime, createdAt, lastRefreshedAt, expiresAt] = args;
            rows.set(sid, {
              sid, uid, refresh_hash: refreshHash, provider, email, email_verified: emailVerified,
              auth_time: authTime, created_at: createdAt, last_refreshed_at: lastRefreshedAt, expires_at: expiresAt, revoked_at: null
            });
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith("INSERT OR IGNORE INTO auth_refresh_history (refresh_hash, sid, rotated_at) VALUES")) {
            const [refreshHash, sid, rotatedAt] = args;
            if (!history.has(refreshHash)) history.set(refreshHash, { refresh_hash: refreshHash, sid, rotated_at: rotatedAt });
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith("DELETE FROM auth_refresh_history WHERE rotated_at < ?")) {
            let n = 0;
            for (const [h, r] of history) if (Number(r.rotated_at) < Number(args[0])) { history.delete(h); n++; }
            return { success: true, meta: { changes: n } };
          }
          if (q.startsWith("INSERT INTO auth_credentials (uid, email, scheme, iterations, salt, password_hash, source, created_at, updated_at) VALUES")) {
            const [uid, email, scheme, iterations, salt, passwordHash, source, createdAt, updatedAt] = args;
            const prev = creds.get(uid);
            creds.set(uid, {
              uid, email, scheme, iterations, salt, password_hash: passwordHash, source,
              created_at: prev ? prev.created_at : createdAt, updated_at: updatedAt
            });
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith("UPDATE auth_sessions SET refresh_hash = ?, last_refreshed_at = ?, expires_at = ? WHERE sid = ? AND refresh_hash = ? AND revoked_at IS NULL AND expires_at > ?")) {
            const [refreshHash, lastRefreshedAt, expiresAt, sid, oldHash, nowSec] = args;
            // 同時更新の再現: 両方のリクエストが UPDATE に来るまで待たせる
            if (self.rotateDelayMs > 0) await new Promise((r) => setTimeout(r, self.rotateDelayMs));
            if (self.forceRotateMiss > 0) { self.forceRotateMiss--; return { success: true, meta: { changes: 0 } }; }
            const r = rows.get(sid);
            if (r && r.revoked_at == null && r.refresh_hash === oldHash && Number(r.expires_at) > Number(nowSec)) {
              r.refresh_hash = refreshHash; r.last_refreshed_at = lastRefreshedAt; r.expires_at = expiresAt;
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }
          if (q.startsWith("UPDATE auth_sessions SET revoked_at = ? WHERE sid = ? AND revoked_at IS NULL")) {
            const [now, sid] = args;
            const r = rows.get(sid);
            if (r && r.revoked_at == null) { r.revoked_at = now; return { success: true, meta: { changes: 1 } }; }
            return { success: true, meta: { changes: 0 } };
          }
          if (q.startsWith("UPDATE auth_sessions SET revoked_at = ? WHERE refresh_hash = ? AND revoked_at IS NULL")) {
            const [now, hash] = args;
            let n = 0;
            for (const r of rows.values()) if (r.refresh_hash === hash && r.revoked_at == null) { r.revoked_at = now; n++; }
            return { success: true, meta: { changes: n } };
          }
          if (q.startsWith("INSERT INTO auth_identities (provider, subject, account_uid, email, created_at, updated_at) VALUES")) {
            // Phase 6 PR 6-16-B: Google / GitHub の初回アカウント作成で 1 行足す（PRIMARY KEY (provider, subject) の重複は D1 と同じく失敗）
            //   self.beforeIdentityInsert … 同時に走った別の callback が先に書いた情况をテストで作るフック
            if (typeof self.beforeIdentityInsert === "function") { const hook = self.beforeIdentityInsert; self.beforeIdentityInsert = null; hook(args); }
            const [provider, subject, accountUid, email, createdAt, updatedAt] = args;
            const key = `${provider}:${subject}`;
            if (identities.has(key)) throw new Error("D1_ERROR: UNIQUE constraint failed: auth_identities.provider, auth_identities.subject");
            identities.set(key, { provider, subject, account_uid: accountUid, email, created_at: createdAt, updated_at: updatedAt });
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith("UPDATE auth_identities SET email = ?, updated_at = ? WHERE provider = ? AND subject = ?")) {
            const [email, updatedAt, provider, subject] = args;
            const r = identities.get(`${provider}:${subject}`);
            if (r) { r.email = email; r.updated_at = updatedAt; }
            return { success: true, meta: { changes: r ? 1 : 0 } };
          }
          if (q.startsWith("UPDATE auth_identities SET display_name = COALESCE(NULLIF(?, ''), display_name), photo_url = COALESCE(NULLIF(?, ''), photo_url), updated_at = ? WHERE provider = ? AND subject = ?")) {
            // OAuth のプロフィール（表示用の名前・アイコン）。空の値では既存の保存値を消さない（COALESCE(NULLIF(…, ''), …)）
            const [displayName, photoUrl, updatedAt, provider, subject] = args;
            const r = identities.get(`${provider}:${subject}`);
            if (!r) return { success: true, meta: { changes: 0 } };
            r.display_name = String(displayName || "") !== "" ? displayName : (r.display_name || "");
            r.photo_url = String(photoUrl || "") !== "" ? photoUrl : (r.photo_url || "");
            r.updated_at = updatedAt;
            return { success: true, meta: { changes: 1 } };
          }
          // ---------- Phase 6 PR 6-11（auth_email_tokens・セッション管理・アカウント削除） ----------
          if (q.startsWith("UPDATE auth_email_tokens SET used_at = ? WHERE uid = ? AND purpose = ? AND used_at IS NULL")) {
            const [at, uid, purpose] = args;
            let n = 0;
            for (const t of emailTokens.values()) if (t.uid === uid && t.purpose === purpose && t.used_at == null) { t.used_at = at; n++; }
            return { success: true, meta: { changes: n } };
          }
          if (q.startsWith("INSERT INTO auth_email_tokens (token_hash, uid, account_uid, purpose, email, created_at, expires_at) VALUES")) {
            const [tokenHash, uid, accountUid, purpose, email, createdAt, expiresAt] = args;
            emailTokens.set(tokenHash, { token_hash: tokenHash, uid, account_uid: accountUid, purpose, email, created_at: createdAt, expires_at: expiresAt, used_at: null });
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith("DELETE FROM auth_email_tokens WHERE expires_at < ?")) {
            let n = 0;
            for (const [h, t] of emailTokens) if (Number(t.expires_at) < Number(args[0])) { emailTokens.delete(h); n++; }
            return { success: true, meta: { changes: n } };
          }
          if (q.startsWith("UPDATE auth_email_tokens SET used_at = ? WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?")) {
            const [at, tokenHash, purpose, nowSec] = args;
            const t = emailTokens.get(tokenHash);
            if (t && t.purpose === purpose && t.used_at == null && Number(t.expires_at) > Number(nowSec)) { t.used_at = at; return { success: true, meta: { changes: 1 } }; }
            return { success: true, meta: { changes: 0 } };
          }
          if (q.startsWith("UPDATE auth_email_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL")) {
            const [at, tokenHash] = args;
            const t = emailTokens.get(tokenHash);
            if (t && t.used_at == null) { t.used_at = at; return { success: true, meta: { changes: 1 } }; }
            return { success: true, meta: { changes: 0 } };
          }
          if (q.startsWith("UPDATE auth_sessions SET auth_time = ? WHERE sid = ? AND revoked_at IS NULL")) {
            const [authTime, sid] = args;
            const r = rows.get(sid);
            if (r && r.revoked_at == null) { r.auth_time = authTime; return { success: true, meta: { changes: 1 } }; }
            return { success: true, meta: { changes: 0 } };
          }
          if (q.startsWith("UPDATE auth_sessions SET revoked_at = ? WHERE uid = ? AND sid <> ? AND revoked_at IS NULL")) {
            const [now, uid, keepSid] = args;
            let n = 0;
            for (const r of rows.values()) if (r.uid === uid && r.sid !== keepSid && r.revoked_at == null) { r.revoked_at = now; n++; }
            return { success: true, meta: { changes: n } };
          }
          if (q.startsWith("UPDATE auth_sessions SET revoked_at = ? WHERE uid = ? AND provider = ? AND revoked_at IS NULL")) {
            const [now, uid, provider] = args;
            let n = 0;
            for (const r of rows.values()) if (r.uid === uid && r.provider === provider && r.revoked_at == null) { r.revoked_at = now; n++; }
            return { success: true, meta: { changes: n } };
          }
          if (q.startsWith("UPDATE auth_sessions SET revoked_at = ? WHERE uid = ? AND revoked_at IS NULL")) {
            const [now, uid] = args;
            let n = 0;
            for (const r of rows.values()) if (r.uid === uid && r.revoked_at == null) { r.revoked_at = now; n++; }
            return { success: true, meta: { changes: n } };
          }
          if (q.startsWith("UPDATE auth_sessions SET email = ? WHERE uid = ? AND provider = ? AND revoked_at IS NULL")) {
            const [email, uid, provider] = args;
            let n = 0;
            for (const r of rows.values()) if (r.uid === uid && r.provider === provider && r.revoked_at == null) { r.email = email; n++; }
            return { success: true, meta: { changes: n } };
          }
          if (q.startsWith("DELETE FROM auth_refresh_history WHERE sid IN (SELECT sid FROM auth_sessions WHERE uid = ?)")) {
            const uid = args[0];
            const sids = new Set(Array.from(rows.values()).filter((r) => r.uid === uid).map((r) => r.sid));
            let n = 0;
            for (const [h, rec] of history) if (sids.has(rec.sid)) { history.delete(h); n++; }
            return { success: true, meta: { changes: n } };
          }
          if (q.startsWith("DELETE FROM auth_sessions WHERE uid = ?")) {
            const uid = args[0];
            let n = 0;
            for (const [sid, r] of rows) if (r.uid === uid) { rows.delete(sid); n++; }
            return { success: true, meta: { changes: n } };
          }
          if (q.startsWith("DELETE FROM auth_email_tokens WHERE account_uid = ? OR uid IN (?, ?)")) {
            const [accountUid, uidA, uidB] = args;
            let n = 0;
            for (const [h, t] of emailTokens) if (t.account_uid === accountUid || t.uid === uidA || t.uid === uidB) { emailTokens.delete(h); n++; }
            return { success: true, meta: { changes: n } };
          }
          if (q.startsWith("DELETE FROM auth_email_tokens WHERE token_hash = ?")) {
            const had = emailTokens.delete(args[0]);
            return { success: true, meta: { changes: had ? 1 : 0 } };
          }
          if (q.startsWith("DELETE FROM auth_identities WHERE account_uid = ?")) {
            const accountUid = args[0];
            let n = 0;
            for (const [k, r] of identities) if (r.account_uid === accountUid) { identities.delete(k); n++; }
            return { success: true, meta: { changes: n } };
          }
          if (q.startsWith("DELETE FROM auth_identities WHERE provider = ? AND account_uid = ? AND ((SELECT COUNT(*) FROM auth_identities WHERE account_uid = ?) + ?) > 1")) {
            const [provider, accountUid, accountUid2, hasPassword] = args;
            const count = Array.from(identities.values()).filter((r) => r.account_uid === accountUid2).length;
            if (!(count + Number(hasPassword) > 1)) return { success: true, meta: { changes: 0 } };
            let n = 0;
            for (const [k, r] of identities) if (r.provider === provider && r.account_uid === accountUid) { identities.delete(k); n++; }
            return { success: true, meta: { changes: n } };
          }
          if (q.startsWith("DELETE FROM auth_credentials WHERE uid = ? AND (SELECT COUNT(*) FROM auth_identities WHERE account_uid = ?) > 0")) {
            const [uid, accountUid] = args;
            const count = Array.from(identities.values()).filter((r) => r.account_uid === accountUid).length;
            if (!(count > 0)) return { success: true, meta: { changes: 0 } };
            const had = creds.delete(uid);
            return { success: true, meta: { changes: had ? 1 : 0 } };
          }
          if (q.startsWith("DELETE FROM auth_credentials WHERE uid IN (?, ?)")) {
            const [a, b] = args;
            let n = 0;
            if (creds.delete(a)) n++;
            if (b !== a && creds.delete(b)) n++;
            return { success: true, meta: { changes: n } };
          }
          if (q.startsWith("DELETE FROM auth_credentials WHERE uid = ?")) {
            const had = creds.delete(args[0]);
            return { success: true, meta: { changes: had ? 1 : 0 } };
          }
          // ---------- Phase 6 PR 6-12-D（auth_passkeys・auth_passkey_challenges） ----------
          if (q.startsWith("INSERT INTO auth_passkeys (id, uid, rp_id, public_key, counter, transports, name, created_at, used_at) VALUES")) {
            const [id, uid, rpId, publicKey, counter, transports, name, createdAt, usedAt] = args;
            if (passkeys.has(id)) throw new Error("D1_ERROR: UNIQUE constraint failed: auth_passkeys.id");
            passkeys.set(id, { id, uid, rp_id: rpId, public_key: publicKey, counter, transports, name, created_at: createdAt, used_at: usedAt });
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith("UPDATE auth_passkeys SET counter = ?, used_at = ? WHERE id = ?")) {
            const [counter, usedAt, id] = args;
            const r = passkeys.get(id);
            if (r) { r.counter = counter; r.used_at = usedAt; }
            return { success: true, meta: { changes: r ? 1 : 0 } };
          }
          // パスキーの管理（DELETE /passkey/:pid）: 自分の 1 行だけ消す
          if (q.startsWith("DELETE FROM auth_passkeys WHERE id = ? AND uid = ?")) {
            const [id, uid] = args;
            const r = passkeys.get(id);
            if (r && r.uid === uid) { passkeys.delete(id); return { success: true, meta: { changes: 1 } }; }
            return { success: true, meta: { changes: 0 } };
          }
          if (q.startsWith("INSERT INTO auth_passkey_challenges (ticket, kind, challenge, rp_id, origin, uid, created_at, expires_at) VALUES")) {
            const [ticket, kind, challenge, rpId, origin, uid, createdAt, expiresAt] = args;
            passkeyChallenges.set(ticket, { ticket, kind, challenge, rp_id: rpId, origin, uid, created_at: createdAt, expires_at: expiresAt });
            return { success: true, meta: { changes: 1 } };
          }
          if (q.startsWith("DELETE FROM auth_passkey_challenges WHERE expires_at < ?")) {
            let n = 0;
            for (const [t, c] of passkeyChallenges) if (Number(c.expires_at) < Number(args[0])) { passkeyChallenges.delete(t); n++; }
            return { success: true, meta: { changes: n } };
          }
          throw new Error("fake-d1: unsupported run: " + q.slice(0, 60));
        },
        async first() {
          if (q.includes("FROM auth_email_tokens WHERE token_hash = ?")) {
            const r = emailTokens.get(args[0]);
            return r ? { ...r } : null;
          }
          if (q.includes("SELECT COUNT(*) AS n FROM auth_identities WHERE account_uid = ?")) {
            const n = Array.from(identities.values()).filter((r) => r.account_uid === args[0]).length;
            return { n };
          }
          if (q.includes("FROM auth_identities WHERE provider = ? AND account_uid = ?")) {
            for (const r of identities.values()) if (r.provider === args[0] && r.account_uid === args[1]) return { ...r };
            return null;
          }
          if (q.includes("FROM auth_refresh_history WHERE refresh_hash = ?")) {
            const r = history.get(args[0]);
            return r ? { ...r } : null;
          }
          if (q.includes("FROM auth_sessions WHERE refresh_hash = ?")) {
            for (const r of rows.values()) if (r.refresh_hash === args[0]) return { ...r };
            return null;
          }
          if (q.includes("FROM auth_sessions WHERE sid = ?")) {
            const r = rows.get(args[0]);
            return r ? { ...r } : null;
          }
          if (q.includes("FROM auth_credentials WHERE email = ?")) {
            for (const r of creds.values()) if (r.email === args[0]) return { ...r };
            return null;
          }
          // パスキーの管理（DELETE /passkey/:pid）: パスワード資格情報の数（last-method の判定）。資格情報の行を返す上の検索より先に見る
          if (q.startsWith("SELECT COUNT(*) AS n FROM auth_credentials WHERE uid = ?")) {
            return { n: creds.has(args[0]) ? 1 : 0 };
          }
          if (q.includes("FROM auth_credentials WHERE uid = ?")) {
            const r = creds.get(args[0]);
            return r ? { ...r } : null;
          }
          if (q.includes("FROM auth_identities WHERE provider = ? AND subject = ?")) {
            const r = identities.get(`${args[0]}:${args[1]}`);
            return r ? { ...r } : null;
          }
          // 表示用の名前・アイコン（GET /session/me の readAccountProfile）: 名前を持つ行を優先し、その中で最後に更新された行
          if (q.startsWith("SELECT display_name, photo_url FROM auth_identities WHERE account_uid = ?")) {
            const list = Array.from(identities.values())
              .filter((r) => r.account_uid === args[0] && ((r.display_name || "") !== "" || (r.photo_url || "") !== ""));
            if (!list.length) return null;
            list.sort((a, b) => {
              const an = (a.display_name || "") !== "" ? 1 : 0;
              const bn = (b.display_name || "") !== "" ? 1 : 0;
              if (an !== bn) return bn - an;
              return Number(b.updated_at) - Number(a.updated_at);
            });
            const r = list[0];
            return { display_name: r.display_name || "", photo_url: r.photo_url || "" };
          }
          // ---------- Phase 6 PR 6-12-D（auth_passkeys・auth_passkey_challenges） ----------
          if (q.startsWith("DELETE FROM auth_passkey_challenges WHERE ticket = ? RETURNING *")) {
            const c = passkeyChallenges.get(args[0]);
            if (!c) return null;
            passkeyChallenges.delete(args[0]);
            return { ...c };
          }
          if (q.includes("FROM auth_passkeys WHERE id = ? AND rp_id = ?")) {
            for (const r of passkeys.values()) if (r.id === args[0] && r.rp_id === args[1]) return { ...r };
            return null;
          }
          if (q.startsWith("SELECT COUNT(*) AS n FROM auth_passkeys WHERE uid = ?")) {
            const n = Array.from(passkeys.values()).filter((r) => r.uid === args[0]).length;
            return { n };
          }
          throw new Error("fake-d1: unsupported first: " + q.slice(0, 60));
        },
        async all() {
          if (q.startsWith("SELECT sid, uid, provider, email, email_verified, auth_time, created_at, last_refreshed_at, expires_at FROM auth_sessions WHERE uid = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_refreshed_at DESC")) {
            const [uid, nowSec] = args;
            const out = Array.from(rows.values())
              .filter((r) => r.uid === uid && r.revoked_at == null && Number(r.expires_at) > Number(nowSec))
              .sort((a, b) => Number(b.last_refreshed_at) - Number(a.last_refreshed_at))
              .map((r) => ({ ...r }));
            return { success: true, results: out };
          }
          if (q.startsWith("SELECT provider, email, created_at, updated_at FROM auth_identities WHERE account_uid = ? ORDER BY created_at ASC")) {
            const out = Array.from(identities.values())
              .filter((r) => r.account_uid === args[0])
              .sort((a, b) => Number(a.created_at) - Number(b.created_at))
              .map((r) => ({ ...r }));
            return { success: true, results: out };
          }
          if (q.startsWith("SELECT provider, subject, account_uid, email, created_at, updated_at FROM auth_identities WHERE email = ? ORDER BY created_at ASC")) {
            // Phase 6 PR 6-16: メールで auth_identities を引く（findAuthIdentityByEmail）
            const out = Array.from(identities.values())
              .filter((r) => r.email === args[0])
              .sort((a, b) => Number(a.created_at) - Number(b.created_at))
              .map((r) => ({ ...r }));
            return { success: true, results: out };
          }
          // ---------- Phase 6 PR 6-12-D（auth_passkeys） ----------
          if (q.startsWith("SELECT id, transports FROM auth_passkeys WHERE uid = ? AND rp_id = ? ORDER BY created_at ASC")) {
            const out = Array.from(passkeys.values())
              .filter((r) => r.uid === args[0] && r.rp_id === args[1])
              .sort((a, b) => Number(a.created_at) - Number(b.created_at))
              .map((r) => ({ id: r.id, transports: r.transports }));
            return { success: true, results: out };
          }
          // パスキーの管理（GET /auth/methods の passkeys・DELETE /passkey/:pid）: その人のパスキーを全部
          if (q.startsWith("SELECT id, name, transports, created_at, used_at FROM auth_passkeys WHERE uid = ? ORDER BY created_at ASC")) {
            const out = Array.from(passkeys.values())
              .filter((r) => r.uid === args[0])
              .sort((a, b) => Number(a.created_at) - Number(b.created_at))
              .map((r) => ({ id: r.id, name: r.name, transports: r.transports, created_at: r.created_at, used_at: r.used_at }));
            return { success: true, results: out };
          }
          throw new Error("fake-d1: unsupported all: " + q.slice(0, 60));
        }
      };
      return stmt;
    }
    return Object.assign(self, { prepare, batch, rows, history, creds, identities, emailTokens, passkeys, passkeyChallenges });
  }

  const db = makeFakeD1();

  // ---------- hub-data の内部 API（data.sk-hub.jp）のモック（Phase 6 PR 6-15） ----------
  //   SK Hub ID の sk_uid 解決と既存 uid の disabled 確認（hub_identities.status）は、Firestore ではなく
  //   hub-data の内部 API（env.DATA サービスバインディング＋X-Internal-Key: env.INTERNAL_KEY）で読む。
  //   テストが setFs / setFsDocs で入れる fsDocs（"hub_identities/<uid>"・"accounts/<uid>" → fields）をそのまま中身にする。
  let fsDocs = new Map(); // パス -> fields（無ければ無し）
  const fsFields = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [
    k,
    typeof v === "string" ? { stringValue: v }
      : typeof v === "boolean" ? { booleanValue: v }
        : typeof v === "number" ? { integerValue: String(v) }
          : { nullValue: null }
  ]));
  const fsPlain = (fields) => Object.fromEntries(Object.entries(fields || {}).map(([k, v]) => [
    k,
    "stringValue" in v ? v.stringValue
      : "booleanValue" in v ? v.booleanValue === true
        : "integerValue" in v ? Number(v.integerValue)
          : null
  ]));
  const dataMock = { calls: [] };
  let dataMode = "ok"; // "ok" | "http-500"（hub-data の障害を再現）
  const fakeData = {
    async fetch(url, init = {}) {
      const u = new URL(String(url));
      const headers = new Headers((init && init.headers) || undefined);
      const method = (init && init.method) || "GET";
      dataMock.calls.push({ method, path: u.pathname + u.search, key: headers.get("X-Internal-Key") || "" });
      const out = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      if (headers.get("X-Internal-Key") !== wEnv.INTERNAL_KEY) return out({ error: "forbidden" }, 403);
      if (dataMode === "http-500") return out({ error: "upstream" }, 500);
      let m = /^\/internal\/accounts\/([^/]+)$/.exec(u.pathname);
      if (m && method === "GET") {
        const uid = decodeURIComponent(m[1]);
        const f = fsDocs.get("accounts/" + uid);
        const p = f ? fsPlain(f) : null;
        return out({ uid, account: p ? { uid, termsVersion: "", termsAgreedAt: 0, createdAt: 0, region: typeof p.region === "string" ? p.region : null, profile: null, settings: null, services: null, noticesSeenAt: null, seen: null } : null });
      }
      m = /^\/internal\/identities\/([^/]+)$/.exec(u.pathname);
      if (m && method === "GET") {
        const uid = decodeURIComponent(m[1]);
        const f = fsDocs.get("hub_identities/" + uid);
        let identity = null;
        if (f) {
          const p = fsPlain(f);
          identity = {
            identityUid: uid,
            accountUid: typeof p.accountUid === "string" && p.accountUid ? p.accountUid : null,
            kind: typeof p.kind === "string" && p.kind ? p.kind : "hub_id",
            email: typeof p.email === "string" ? p.email : "",
            emailVerified: p.emailVerified === true,
            status: typeof p.status === "string" && p.status ? p.status : "active",
            createdAt: 0, updatedAt: 0, lastSignInAt: null
          };
        }
        return out({ identityUid: uid, identity });
      }
      if (u.pathname === "/internal/identities" && method === "GET") {
        const email = String(u.searchParams.get("email") || "").toLowerCase();
        const identities = [];
        for (const [k, f] of fsDocs) {
          if (!k.startsWith("hub_identities/")) continue;
          const p = fsPlain(f);
          if (typeof p.email !== "string" || p.email.toLowerCase() !== email) continue;
          const uid = k.slice("hub_identities/".length);
          identities.push({
            identityUid: uid, accountUid: typeof p.accountUid === "string" && p.accountUid ? p.accountUid : null,
            kind: typeof p.kind === "string" && p.kind ? p.kind : "hub_id", email: p.email, emailVerified: p.emailVerified === true,
            status: typeof p.status === "string" && p.status ? p.status : "active", createdAt: 0, updatedAt: 0, lastSignInAt: null
          });
        }
        return out({ identities });
      }
      return out({ error: "not-found" }, 404);
    }
  };

  const wEnv = {
    AUTH_SIGNING_JWK: JSON.stringify(signingJwk),
    AUTH_ISSUER: "https://auth.sk-hub.jp",
    AUTH_AUDIENCE: "sk-hub",
    AUTH_JWKS_URL: "https://jwks.test/auth",
    FIREBASE_PROJECT: "proj",
    FIREBASE_JWKS_URL: "https://jwks.test/firebase",
    FIREBASE_API_KEY: "test-firebase-api-key",
    SA_EMAIL: "sa-test@proj.iam.gserviceaccount.com",
    SA_PRIVATE_KEY: saPrivateKeyPem,
    // OAuth（Google / GitHub は作成済みの公開 ID。Microsoft は Azure 登録待ちなので空）
    GOOGLE_OAUTH_CLIENT_ID: "google-client-id.apps.googleusercontent.com",
    GOOGLE_OAUTH_CLIENT_SECRET: "google-client-secret-FOR-TEST",
    GITHUB_OAUTH_CLIENT_ID: "github-client-id",
    GITHUB_OAUTH_CLIENT_SECRET: "github-client-secret-FOR-TEST",
    MICROSOFT_OAUTH_CLIENT_ID: "",
    MICROSOFT_OAUTH_TENANT: "common",
    // LINE / Kakao（Phase 6 PR 6-12-B。テスト用の値で、本物のシークレットではない）
    LINE_LOGIN_CHANNEL_ID: "line-channel-id-TEST",
    LINE_LOGIN_CHANNEL_SECRET: "line-channel-secret-FOR-TEST",
    KAKAO_REST_API_KEY: "kakao-rest-api-key-TEST",
    KAKAO_CLIENT_SECRET: "kakao-client-secret-FOR-TEST",
    // パスキー / LIFF（Phase 6 PR 6-12-D）
    PASSKEY_RP_ID: "sk-hub.jp",
    PASSKEY_ORIGINS: "https://sk-hub.jp,https://account.sk-hub.jp",
    LINE_LIFF_CHANNEL_IDS: "2011967990,2011967991,2011967992,line-channel-id-TEST",
    // 認証メール（Phase 6 PR 6-11）。送信は fetch を差し替えて確かめる
    RESEND_API_KEY: "re-test-secret-key-DO-NOT-LEAK",
    AUTH_MAIL_FROM: "SK Hub Systems <noreply@sk-hub.jp>",
    AUTH_LINK_BASE: "https://account.sk-hub.jp",
    // Phase 6 PR 6-15: hub-data の内部 API（data.sk-hub.jp）用のシークレットとサービスバインディング
    INTERNAL_KEY: "test-internal-key-DO-NOT-LEAK",
    DATA: fakeData,
    DB: db
  };

  // ---------- パスワードログイン用の外部通信の状態（Firebase signInWithPassword・OAuth） ----------
  let fbSignInMode = "invalid"; // "ok" | "invalid" | "http-500" | "disabled"
  let fbSignInUser = null; // { uid, email, emailVerified }
  let fbSignInCalls = 0;
  // Firebase アカウントの無効化（disabled）確認（Identity Toolkit の accounts:lookup）の状態
  const fbDisabledUids = new Set(); // 無効化されたアカウントの uid（/session/exchange の Firebase accounts:lookup 用）
  let fbLookupMode = "ok"; // "ok" | "http-500" | "empty" | "bad-key"
  // 認証メール（Resend。Phase 6 PR 6-11）の記録
  const mailMock = { calls: [], status: 200 };
  let fbLookupCalls = 0;
  let oauthCalls = 0;

  // ---------- OAuth（Google / GitHub / Microsoft）の外部通信の状態 ----------
  //   id_token の署名は Firebase のテスト鍵（fbPair）を使い、JWKS の kid だけプロバイダごとに変える
  const googleJwk = { ...fbPair.publicKey.export({ format: "jwk" }), kid: "google-kid-1", alg: "RS256", use: "sig" };
  const msJwk = { ...fbPair.publicKey.export({ format: "jwk" }), kid: "ms-kid-1", alg: "RS256", use: "sig" };
  const kakaoJwk = { ...fbPair.publicKey.export({ format: "jwk" }), kid: "kakao-kid-1", alg: "RS256", use: "sig" };
  // LINE の LIFF / SDK の id_token（ES256）用の公開鍵（JWKS の EC 鍵）
  const lineEcPair = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const lineEcJwk = { ...lineEcPair.publicKey.export({ format: "jwk" }), kid: "line-kid-1", alg: "ES256", use: "sig" };
  // LIFF（LINE ミニアプリ）のアクセストークン検証・プロフィールのモック（Phase 6 PR 6-12-D）
  const liffMock = {
    accessToken: "liff-access-token-for-test-0123456789",
    userId: "Ulineuser0000000000000000000000001",
    clientId: "line-channel-id-TEST",
    expiresIn: 3600, verifyStatus: 200, profileStatus: 200, verifyCalls: 0, profileCalls: 0
  };
  const oauthMock = {
    googleTokenCalls: 0, githubTokenCalls: 0, microsoftTokenCalls: 0, lineTokenCalls: 0, kakaoTokenCalls: 0,
    lastGoogleParams: null, lastGithubParams: null, lastMicrosoftParams: null, lastLineParams: null, lastKakaoParams: null,
    googleIdToken: "", microsoftIdToken: "", lineIdToken: "", kakaoIdToken: "",
    googleTokenStatus: 200, microsoftTokenStatus: 200, lineTokenStatus: 200, kakaoTokenStatus: 200,
    githubTokenStatus: 200, githubUserStatus: 200, githubEmailsStatus: 200,
    githubUser: { id: 1234567, login: "sk-test" },
    githubEmails: [
      { email: "other@example.com", primary: false, verified: true },
      { email: "GhUser@Example.com", primary: true, verified: true }
    ]
  };

  // 外部通信の差し替え（Firebase の公開鍵・自前の公開鍵・Firebase 照合・OAuth・Firestore のみ）
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    if (url === wEnv.FIREBASE_JWKS_URL) return new Response(JSON.stringify({ keys: [fbJwk] }), { headers: { "Cache-Control": "public, max-age=3600" } });
    if (url === wEnv.AUTH_JWKS_URL) return new Response(JSON.stringify({ keys: await publicJwksList(wEnv) }), { headers: { "Cache-Control": "public, max-age=300" } });
    if (url === "https://www.googleapis.com/oauth2/v3/certs") return new Response(JSON.stringify({ keys: [googleJwk] }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" } });
    if (/^https:\/\/login\.microsoftonline\.com\/[^/]+\/discovery\/v2\.0\/keys$/.test(url)) return new Response(JSON.stringify({ keys: [msJwk] }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" } });
    if (url === "https://api.line.me/oauth2/v2.1/certs") return new Response(JSON.stringify({ keys: [lineEcJwk] }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" } });
    if (url === "https://kauth.kakao.com/.well-known/jwks.json") return new Response(JSON.stringify({ keys: [kakaoJwk] }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" } });

    // LINE の LIFF アクセストークン検証・プロフィール（Phase 6 PR 6-12-D）
    if (url.startsWith("https://api.line.me/oauth2/v2.1/verify?access_token=")) {
      liffMock.verifyCalls++;
      if (liffMock.verifyStatus !== 200) return new Response("{}", { status: liffMock.verifyStatus });
      const token = decodeURIComponent(url.slice(url.indexOf("access_token=") + 13).split("&")[0]);
      if (token !== liffMock.accessToken) return new Response(JSON.stringify({ error: "invalid_request" }), { status: 400 });
      return new Response(JSON.stringify({ client_id: liffMock.clientId, expires_in: liffMock.expiresIn }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url === "https://api.line.me/v2/profile") {
      liffMock.profileCalls++;
      if (liffMock.profileStatus !== 200) return new Response("{}", { status: liffMock.profileStatus });
      const authHeader = (init.headers && init.headers.Authorization) || "";
      if (authHeader !== "Bearer " + liffMock.accessToken) return new Response("{}", { status: 401 });
      return new Response(JSON.stringify({ userId: liffMock.userId, displayName: "LIFFテスト", pictureUrl: "https://example.com/p.png" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    // LINE のトークン交換（https://api.line.me/oauth2/v2.1/token）
    if (url === "https://api.line.me/oauth2/v2.1/token") {
      oauthMock.lineTokenCalls++;
      const params = new URLSearchParams(String(init.body || ""));
      oauthMock.lastLineParams = params;
      if (oauthMock.lineTokenStatus !== 200) return new Response("{}", { status: oauthMock.lineTokenStatus });
      if (params.get("client_id") !== wEnv.LINE_LOGIN_CHANNEL_ID || params.get("client_secret") !== wEnv.LINE_LOGIN_CHANNEL_SECRET) {
        return new Response(JSON.stringify({ error: "invalid_client" }), { status: 400 });
      }
      if (params.get("code") !== "line-auth-code") return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      return new Response(JSON.stringify({ token_type: "Bearer", access_token: "line-provider-access-token-SECRET", expires_in: 3600, id_token: oauthMock.lineIdToken }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    // Kakao のトークン交換（https://kauth.kakao.com/oauth/token。client_secret_post）
    if (url === "https://kauth.kakao.com/oauth/token") {
      oauthMock.kakaoTokenCalls++;
      const params = new URLSearchParams(String(init.body || ""));
      oauthMock.lastKakaoParams = params;
      if (oauthMock.kakaoTokenStatus !== 200) return new Response("{}", { status: oauthMock.kakaoTokenStatus });
      if (params.get("client_id") !== wEnv.KAKAO_REST_API_KEY || params.get("client_secret") !== wEnv.KAKAO_CLIENT_SECRET) {
        return new Response(JSON.stringify({ error: "invalid_client" }), { status: 401 });
      }
      if (params.get("code") !== "kakao-auth-code") return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      return new Response(JSON.stringify({ token_type: "bearer", access_token: "kakao-provider-access-token-SECRET", expires_in: 3600, id_token: oauthMock.kakaoIdToken }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    // GitHub OAuth のトークン交換（https://github.com/login/oauth/access_token）
    if (url === "https://github.com/login/oauth/access_token") {
      oauthMock.githubTokenCalls++;
      const params = new URLSearchParams(String(init.body || ""));
      oauthMock.lastGithubParams = params;
      if (oauthMock.githubTokenStatus !== 200) return new Response("{}", { status: oauthMock.githubTokenStatus });
      if (params.get("client_id") !== wEnv.GITHUB_OAUTH_CLIENT_ID || params.get("client_secret") !== wEnv.GITHUB_OAUTH_CLIENT_SECRET) {
        return new Response(JSON.stringify({ error: "incorrect_client_credentials" }), { status: 200 });
      }
      if (params.get("code") !== "github-auth-code") return new Response(JSON.stringify({ error: "bad_verification_code" }), { status: 200 });
      return new Response(JSON.stringify({ access_token: "github-provider-access-token-SECRET", token_type: "bearer", scope: "read:user,user:email" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    // GitHub のプロフィール（/user）とメール（/user/emails）
    if (url === "https://api.github.com/user" || url === "https://api.github.com/user/emails") {
      const h = init.headers || {};
      if (h.Authorization !== "Bearer github-provider-access-token-SECRET") return new Response("{}", { status: 401 });
      if (!h["User-Agent"]) return new Response("{}", { status: 403 }); // GitHub は User-Agent 必須
      if (url.endsWith("/user/emails")) {
        if (oauthMock.githubEmailsStatus !== 200) return new Response("{}", { status: oauthMock.githubEmailsStatus });
        return new Response(JSON.stringify(oauthMock.githubEmails), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (oauthMock.githubUserStatus !== 200) return new Response("{}", { status: oauthMock.githubUserStatus });
      return new Response(JSON.stringify(oauthMock.githubUser), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    // Microsoft のトークン交換（https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token）
    if (/^https:\/\/login\.microsoftonline\.com\/[^/]+\/oauth2\/v2\.0\/token$/.test(url)) {
      oauthMock.microsoftTokenCalls++;
      const params = new URLSearchParams(String(init.body || ""));
      oauthMock.lastMicrosoftParams = params;
      if (oauthMock.microsoftTokenStatus !== 200) return new Response("{}", { status: oauthMock.microsoftTokenStatus });
      if (params.get("client_id") !== "ms-client-id" || params.get("client_secret") !== "ms-client-secret-FOR-TEST") {
        return new Response(JSON.stringify({ error: "invalid_client" }), { status: 401 });
      }
      if (params.get("code") !== "microsoft-auth-code") return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      return new Response(JSON.stringify({ token_type: "Bearer", scope: "openid email profile", expires_in: 3600, access_token: "microsoft-provider-access-token-SECRET", id_token: oauthMock.microsoftIdToken }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    // SK Hub ID の照合（Firebase Identity Toolkit の accounts:signInWithPassword）
    if (url.startsWith("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=")) {
      fbSignInCalls++;
      const key = new URL(url).searchParams.get("key");
      if (key !== wEnv.FIREBASE_API_KEY) {
        return new Response(JSON.stringify({ error: { message: "API key not valid. Please pass a valid API key." } }), { status: 400 });
      }
      if (fbSignInMode === "http-500") return new Response("{}", { status: 500 });
      if (fbSignInMode === "disabled") return new Response(JSON.stringify({ error: { message: "USER_DISABLED" } }), { status: 400 });
      if (fbSignInMode === "ok" && fbSignInUser) {
        const token = signFirebase(fbPayload({ uid: fbSignInUser.uid, email: fbSignInUser.email, emailVerified: fbSignInUser.emailVerified, provider: "password" }));
        return new Response(JSON.stringify({ localId: fbSignInUser.uid, email: fbSignInUser.email, idToken: token, refreshToken: "fb-refresh-not-used", expiresIn: "3600" }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: { message: "INVALID_LOGIN_CREDENTIALS" } }), { status: 400 });
    }

    // Firebase アカウントの無効化確認（ID トークンで引く: /session/exchange）
    if (url.startsWith("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=")) {
      fbLookupCalls++;
      const key = new URL(url).searchParams.get("key");
      if (fbLookupMode === "bad-key" || key !== wEnv.FIREBASE_API_KEY) {
        return new Response(JSON.stringify({ error: { message: "API key not valid. Please pass a valid API key." } }), { status: 400 });
      }
      if (fbLookupMode === "http-500") return new Response("{}", { status: 500 });
      if (fbLookupMode === "empty") return new Response(JSON.stringify({ users: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      let sub = "";
      try { sub = b64urlJson(String(JSON.parse(init.body).idToken).split(".")[1]).sub; } catch (e) { sub = ""; }
      if (!sub) return new Response(JSON.stringify({ error: { message: "INVALID_ID_TOKEN" } }), { status: 400 });
      return new Response(JSON.stringify({ users: [{ localId: sub, disabled: fbDisabledUids.has(sub) }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    // 旧: Firebase アカウントの無効化確認（localId・メールで引く SA の accounts:lookup）は Phase 6 PR 6-15 で撤去した（hub-data の内部 API へ）。
    //   呼ばれたら下の throw（unexpected fetch）で気づけるようにしてある。

    // Resend（認証メール。Phase 6 PR 6-11）
    if (url === "https://api.resend.com/emails") {
      let parsed = null;
      try { parsed = JSON.parse(String(init.body || "{}")); } catch (e) { parsed = null; }
      mailMock.calls.push({ auth: (init.headers && init.headers.Authorization) || "", body: parsed });
      if (mailMock.status !== 200) return new Response("{}", { status: mailMock.status });
      return new Response(JSON.stringify({ id: "re_mock_" + mailMock.calls.length }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    // サービスアカウントのアクセストークン（OAuth 2.0 の JWT ベアラ）／Google OAuth のトークン交換
    if (url === "https://oauth2.googleapis.com/token") {
      const params = new URLSearchParams(String(init.body || ""));
      if (params.get("grant_type") === "authorization_code") {
        oauthMock.googleTokenCalls++;
        oauthMock.lastGoogleParams = params;
        if (oauthMock.googleTokenStatus !== 200) return new Response("{}", { status: oauthMock.googleTokenStatus });
        if (params.get("client_id") !== wEnv.GOOGLE_OAUTH_CLIENT_ID || params.get("client_secret") !== wEnv.GOOGLE_OAUTH_CLIENT_SECRET) {
          return new Response(JSON.stringify({ error: "invalid_client" }), { status: 401 });
        }
        if (params.get("code") !== "google-auth-code") return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
        return new Response(JSON.stringify({ access_token: "google-provider-access-token-SECRET", token_type: "Bearer", expires_in: 3600, id_token: oauthMock.googleIdToken, scope: "openid email profile" }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      oauthCalls++;
      const assertion = params.get("assertion") || "";
      let payload = null;
      try { payload = b64urlJson(assertion.split(".")[1] || ""); } catch (e) { payload = null; }
      const scope = String(payload && payload.scope || "");
      if (!payload || payload.iss !== wEnv.SA_EMAIL || (!scope.includes("datastore") && !scope.includes("identitytoolkit"))) {
        return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      }
      return new Response(JSON.stringify({ access_token: "sa-access-token-for-test", expires_in: 3600 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    // Firestore REST のモックは Phase 6 PR 6-15 で撤去した（auth Worker は Firestore を読まなくなった。呼ばれたら下の throw で気づける）

    throw new Error("unexpected fetch " + url);
  };

  const b64u = (buf) => Buffer.from(buf).toString("base64url");
  function signFirebase(payload, { kid = "fb-kid", key = fbPair.privateKey } = {}) {
    const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
    const body = b64u(JSON.stringify(payload));
    const sig = crypto.sign("sha256", Buffer.from(`${head}.${body}`), key);
    return `${head}.${body}.${b64u(sig)}`;
  }
  // LINE の Web ログインの id_token（HS256。チャネルシークレットで HMAC-SHA-256、kid なし）
  function signHs256(payload, secret) {
    const head = b64u(JSON.stringify({ typ: "JWT", alg: "HS256" }));
    const body = b64u(JSON.stringify(payload));
    const sig = crypto.createHmac("sha256", secret).update(`${head}.${body}`).digest();
    return `${head}.${body}.${b64u(sig)}`;
  }
  // LINE の LIFF / SDK の id_token（ES256。kid あり）
  function signEs256(payload, { kid = "line-kid-1", key = lineEcPair.privateKey } = {}) {
    const head = b64u(JSON.stringify({ alg: "ES256", typ: "JWT", kid }));
    const body = b64u(JSON.stringify(payload));
    const sig = crypto.sign("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" });
    return `${head}.${body}.${b64u(sig)}`;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  function fbPayload({ uid, email = "sakuei@example.com", emailVerified = true, provider = "google.com", extra = {} } = {}) {
    return {
      iss: "https://securetoken.google.com/proj", aud: "proj", iat: nowSec, exp: nowSec + 3600, auth_time: nowSec,
      sub: uid, user_id: uid, email, email_verified: emailVerified,
      firebase: { sign_in_provider: provider, identities: {} }, ...extra
    };
  }
  const fbToken = (uid, opts = {}) => signFirebase(fbPayload({ uid, ...opts }));

  // ---------- JWT の発行・検証 ----------
  const goodClaims = buildAccessClaims({
    uid: "uid-1", email: "sakuei@example.com", emailVerified: true, loginProvider: "google",
    sid: "sid-1", now: nowSec, ttl: 900, issuer: wEnv.AUTH_ISSUER, audience: wEnv.AUTH_AUDIENCE
  });
  const goodToken = await signJwt(wEnv, goodClaims);
  const head = peekHeader(goodToken);
  assert.equal(head.alg, "ES256");
  assert.equal(head.kid, "auth-kid-1");
  assert.equal(head.typ, "JWT");

  const v1 = await verifyAuthToken(wEnv, goodToken); // JWKS_URL から取得
  assert.equal(v1.source, "auth");
  assert.equal(v1.uid, "uid-1");
  assert.equal(v1.loginProvider, "google");
  assert.equal(v1.emailVerified, true);
  assert.equal(v1.sid, "sid-1");
  assert.equal(v1.claims.google, true);

  const v2 = await verifyAuthToken(wEnv, goodToken, { jwks: await localPublicJwks(wEnv) }); // 手元の公開鍵
  assert.equal(v2.uid, "uid-1");

  // 改ざん・別鍵・期限切れ・iss/aud 違い・refresh 用・alg none は通さない
  const parts = goodToken.split(".");
  const tamperedPayload = b64url(JSON.stringify({ ...JSON.parse(Buffer.from(parts[1], "base64url").toString()), sub: "uid-2" }));
  assert.equal(await verifyAuthToken(wEnv, `${parts[0]}.${tamperedPayload}.${parts[2]}`), null);
  const otherEnv = { ...wEnv, AUTH_SIGNING_JWK: JSON.stringify(otherSigningJwk) };
  assert.equal(await verifyAuthToken(wEnv, await signJwt(otherEnv, goodClaims), { jwks: await localPublicJwks(wEnv) }), null);
  const expired = await signJwt(wEnv, { ...goodClaims, iat: nowSec - 3600, exp: nowSec - 1 });
  assert.equal(await verifyAuthToken(wEnv, expired, { jwks: await localPublicJwks(wEnv) }), null);
  const wrongIss = await signJwt(wEnv, { ...goodClaims, iss: "https://evil.example" });
  assert.equal(await verifyAuthToken(wEnv, wrongIss, { jwks: await localPublicJwks(wEnv) }), null);
  const wrongAud = await signJwt(wEnv, { ...goodClaims, aud: "other" });
  assert.equal(await verifyAuthToken(wEnv, wrongAud, { jwks: await localPublicJwks(wEnv) }), null);
  const refreshLike = await signJwt(wEnv, { ...goodClaims, token_use: "refresh" });
  assert.equal(await verifyAuthToken(wEnv, refreshLike, { jwks: await localPublicJwks(wEnv) }), null);
  const none = `${b64url(JSON.stringify({ alg: "none", typ: "JWT", kid: "auth-kid-1" }))}.${parts[1]}.`;
  assert.equal(await verifyAuthToken(wEnv, none, { jwks: await localPublicJwks(wEnv) }), null);
  assert.equal(await verifyAuthToken(wEnv, "not-a-jwt", { jwks: await localPublicJwks(wEnv) }), null);

  // kid が無い AUTH_SIGNING_JWK は thumbprint を kid にする
  const noKidJwk = { ...ecJwk };
  const thumb = await jwkThumbprint(noKidJwk);
  const noKidToken = await signJwt({ AUTH_SIGNING_JWK: JSON.stringify(noKidJwk) }, goodClaims);
  assert.equal(peekHeader(noKidToken).kid, thumb);
  const noKidJwks = await localPublicJwks({ AUTH_SIGNING_JWK: JSON.stringify(noKidJwk) });
  assert.equal((await verifyAuthToken(wEnv, noKidToken, { jwks: noKidJwks })).uid, "uid-1");

  // ---------- Firebase の ID トークンの検証 ----------
  const fbGood = fbToken("uid-1");
  const fp = await verifyFirebaseToken(wEnv, fbGood);
  assert.equal(fp.source, "firebase");
  assert.equal(fp.uid, "uid-1");
  assert.equal(fp.loginProvider, "google");
  assert.equal(fp.emailVerified, true);
  assert.equal(await verifyFirebaseToken(wEnv, fbToken("uid-1", { extra: { aud: "other" } })), null);
  assert.equal(await verifyFirebaseToken(wEnv, fbToken("uid-1", { extra: { exp: nowSec - 1 } })), null);
  assert.equal(await verifyFirebaseToken(wEnv, signFirebase(fbPayload({ uid: "uid-1" }), { key: wrongFbPair.privateKey })), null);

  // ---------- dual verify（verifyAnyToken） ----------
  const any1 = await verifyAnyToken(wEnv, goodToken);
  assert.equal(any1.source, "auth");
  const any2 = await verifyAnyToken(wEnv, fbGood);
  assert.equal(any2.source, "firebase");
  assert.equal(await verifyAnyToken(wEnv, "garbage"), null);
  assert.equal(await verifyAnyToken(wEnv, fbToken("uid-1", { provider: "anonymous", email: "", emailVerified: false })), null);
  assert.equal((await verifyAnyToken(wEnv, fbToken("uid-1", { provider: "anonymous", email: "", emailVerified: false }), { allowAnonymous: true })).loginProvider, "anonymous");
  assert.equal(await verifyAnyToken(wEnv, fbToken("uid-1", { provider: "custom", extra: { skLogin: "of8" } })), null); // of8 は切り離し済み
  assert.equal((await verifyAnyToken(wEnv, fbToken("uid-1", { provider: "password" }))).loginProvider, "hub_id");

  // bearer()
  assert.equal(bearer(new Request("https://auth.sk-hub.jp/", { headers: { Authorization: "Bearer abc" } })), "abc");
  assert.equal(bearer(new Request("https://auth.sk-hub.jp/")), "");

  // ---------- Worker のルーティング ----------
  const call = (path, { method = "POST", origin, token, cookie, body, env = wEnv, headers = {} } = {}) => authWorker.fetch(new Request("https://auth.sk-hub.jp" + path, {
    method,
    headers: {
      ...(origin ? { Origin: origin } : {}),
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers
    },
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {})
  }), env);

  const setCookieOf = (res) => res.headers.get("set-cookie") || "";
  const cookieValueOf = (res) => { const m = /__Host-sk_auth_rt=([^;]*)/.exec(setCookieOf(res)); return m ? m[1] : ""; };
  const HSTS = "max-age=31536000; includeSubDomains";
  const O1 = "https://sk-hub.jp";

  let r, body;

  // health・セキュリティヘッダー
  r = await call("/", { method: "GET" });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, service: "sk-hub-auth" });
  assert.equal(r.headers.get("strict-transport-security"), HSTS);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(r.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  r = await call("/health", { method: "GET" });
  assert.equal(r.status, 200);
  r = await call("/", { method: "POST" });
  assert.equal(r.status, 405);
  r = await call("/nope");
  assert.equal(r.status, 404);

  // JWKS（公開の鍵だけ。秘密鍵 d は出さない）
  r = await call("/.well-known/jwks.json", { method: "GET" });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("cache-control"), /public, max-age=300/);
  assert.equal(r.headers.get("access-control-allow-origin"), "*");
  body = await r.json();
  assert.equal(body.keys.length, 1);
  assert.equal(body.keys[0].kty, "EC");
  assert.equal(body.keys[0].crv, "P-256");
  assert.equal(body.keys[0].kid, "auth-kid-1");
  assert.equal(body.keys[0].alg, "ES256");
  assert.equal(body.keys[0].use, "sig");
  assert.equal(body.keys[0].d, undefined);
  assert.equal(JSON.stringify(body).includes(signingJwk.d), false);

  // Origin の許可リスト（完全一致）・CORS・プリフライト
  r = await call("/session/exchange", { method: "OPTIONS", origin: O1 });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get("access-control-allow-origin"), O1);
  assert.equal(r.headers.get("access-control-allow-credentials"), "true");
  assert.match(r.headers.get("access-control-allow-headers"), /Authorization/);
  for (const bad of ["https://evil.example", "https://sk-hub.jp.evil.example", "http://sk-hub.jp"]) {
    r = await call("/session/exchange", { method: "OPTIONS", origin: bad });
    assert.equal(r.status, 403, bad);
    assert.equal(r.headers.get("access-control-allow-origin"), null, bad);
    r = await call("/session/exchange", { origin: bad, token: "x" });
    assert.equal(r.status, 403, bad);
  }
  // Phase 6 PR 6-14: 地域ホスト（kr/cn/tw/eu/global）・www・admin・develop も許可する（地域版のログインを切り替えるため）
  for (const good of ["https://www.sk-hub.jp", "https://admin.sk-hub.jp", "https://kr.sk-hub.jp", "https://cn.sk-hub.jp", "https://tw.sk-hub.jp", "https://eu.sk-hub.jp", "https://global.sk-hub.jp", "https://develop.sk-hub.jp"]) {
    r = await call("/session/exchange", { method: "OPTIONS", origin: good });
    assert.equal(r.status, 204, good);
    assert.equal(r.headers.get("access-control-allow-origin"), good, good);
  }
  // 似ているだけの別ホスト・http は引き続き 403（完全一致のみ）
  for (const bad of ["https://kr.sk-hub.jp.evil.example", "http://kr.sk-hub.jp", "https://kr2.sk-hub.jp", "https://develop2.sk-hub.jp"]) {
    r = await call("/session/exchange", { method: "OPTIONS", origin: bad });
    assert.equal(r.status, 403, bad);
    assert.equal(r.headers.get("access-control-allow-origin"), null, bad);
  }
  // wrangler.jsonc の ALLOWED_ORIGINS がコードの既定リストと同じ 13 オリジン（片方だけ変えると本番の CORS がずれる）
  {
    const wr = readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8");
    const m = /"ALLOWED_ORIGINS":\s*"([^"]*)"/.exec(wr);
    assert.ok(m, "wrangler.jsonc に ALLOWED_ORIGINS がある");
    assert.deepEqual(m[1].split(","), [
      "https://sk-hub.jp", "https://www.sk-hub.jp", "https://account.sk-hub.jp", "https://admin.sk-hub.jp",
      "https://support.sk-hub.jp", "https://yeorm.sk-hub.jp", "https://obang.sk-hub.jp",
      "https://kr.sk-hub.jp", "https://cn.sk-hub.jp", "https://tw.sk-hub.jp", "https://eu.sk-hub.jp", "https://global.sk-hub.jp",
      "https://develop.sk-hub.jp"
    ], "wrangler.jsonc の ALLOWED_ORIGINS は 13 オリジンで順も固定");
    for (const origin of m[1].split(",")) {
      r = await call("/session/exchange", { method: "OPTIONS", origin });
      assert.equal(r.status, 204, origin);
    }
  }
  // Origin なし（curl）は CORS ヘッダーなしで通る
  r = await call("/session/exchange");
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, "no-token");
  assert.equal(r.headers.get("access-control-allow-origin"), null);

  // ---------- POST /session/exchange（Firebase ID トークン → 新セッション） ----------
  r = await call("/session/exchange", { origin: O1, token: "invalid" });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, "invalid-token");
  r = await call("/session/exchange", { origin: O1, body: { idToken: "invalid" } });
  assert.equal(r.status, 401);

  // 匿名・0F8 は受け付けない
  r = await call("/session/exchange", { origin: O1, token: fbToken("uid-anon", { provider: "anonymous", email: "", emailVerified: false }) });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, "anonymous-not-supported");
  r = await call("/session/exchange", { origin: O1, token: fbToken("uid-of8", { provider: "custom", extra: { skLogin: "of8" } }) });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, "provider-not-supported");

  // Google ログインの Firebase トークン → セッション発行
  r = await call("/session/exchange", { origin: O1, token: fbGood });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), O1);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const sc = setCookieOf(r);
  assert.match(sc, /^__Host-sk_auth_rt=rt_[A-Za-z0-9_-]{43};/);
  assert.match(sc, /Path=\//);
  assert.match(sc, /HttpOnly/);
  assert.match(sc, /Secure/);
  assert.match(sc, /SameSite=Lax/);
  const refresh1 = cookieValueOf(r);
  assert.equal(isRefreshTokenFormat(refresh1), true);
  body = await r.json();
  assert.equal(body.token_type, "Bearer");
  assert.equal(body.expires_in, 900);
  assert.equal(body.uid, "uid-1");
  assert.equal(body.login_provider, "google");
  assert.equal(JSON.stringify(body).includes(refresh1), false, "リフレッシュトークンは本文に出さない");
  const access1 = body.access_token;
  assert.equal((await verifyAuthToken(wEnv, access1, { jwks: await localPublicJwks(wEnv) })).uid, "uid-1");
  const decoded1 = b64urlJson(access1.split(".")[1]);
  assert.equal(decoded1.sub, "uid-1");
  assert.equal(decoded1.iss, "https://auth.sk-hub.jp");
  assert.equal(decoded1.aud, "sk-hub");
  assert.equal(decoded1.token_use, "access");
  assert.equal(decoded1.login_provider, "google");
  assert.equal(decoded1.email_verified, true);
  assert.equal(decoded1.google, true);
  assert.equal(decoded1.sso, true);
  assert.equal(decoded1.email, "sakuei@example.com");
  assert.equal(typeof decoded1.sid, "string");
  assert.equal(decoded1.exp - decoded1.iat, 900);
  // D1 には生のリフレッシュトークンではなく SHA-256 だけが入る
  const stored = Array.from(db.rows.values()).find((row) => row.sid === decoded1.sid);
  assert.equal(stored.refresh_hash, await sha256Hex(refresh1));
  assert.equal(stored.refresh_hash === refresh1, false);
  assert.equal(stored.provider, "google");

  // body.idToken でも同じ（Bearer なし）
  r = await call("/session/exchange", { body: { idToken: fbToken("uid-hub", { provider: "password", email: "hub@example.com" }) } });
  assert.equal(r.status, 200);
  body = await r.json();
  assert.equal(body.login_provider, "hub_id");
  const decodedHub = b64urlJson(body.access_token.split(".")[1]);
  assert.equal(decodedHub.hub_id, true);
  assert.equal(decodedHub.sso, true);
  assert.equal(decodedHub.google, undefined);

  // ---------- GET /session/me ----------
  r = await call("/session/me", { method: "GET", origin: O1, token: access1 });
  assert.equal(r.status, 200);
  body = await r.json();
  assert.deepEqual(body, {
    uid: "uid-1", email: "sakuei@example.com", email_verified: true, login_provider: "google",
    auth_time: nowSec, expires_at: decoded1.exp, source: "auth", display_name: "", photo_url: ""
  });
  assert.equal(JSON.stringify(body).includes("sid"), false);
  r = await call("/session/me", { method: "GET" });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, "no-token");
  r = await call("/session/me", { method: "GET", token: "invalid" });
  assert.equal(r.status, 401);
  // /session/me は新 Auth のアクセストークンだけ（Firebase の ID トークンは使わない）
  r = await call("/session/me", { method: "GET", token: fbGood });
  assert.equal(r.status, 401);
  r = await call("/session/me", { method: "POST", token: access1 });
  assert.equal(r.status, 405);

  // ---------- POST /session/refresh ----------
  r = await call("/session/refresh", { origin: O1 });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, "refresh-token-required");
  r = await call("/session/refresh", { origin: O1, body: { refresh_token: "rt_" + "a".repeat(43) } });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, "invalid-refresh-token");
  r = await call("/session/refresh", { origin: O1, body: { refresh_token: access1 } });
  assert.equal(r.status, 401);

  // Cookie で更新 → 新しいアクセストークンと付け替えたリフレッシュトークン
  r = await call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${refresh1}` });
  assert.equal(r.status, 200);
  const refresh2 = cookieValueOf(r);
  assert.equal(isRefreshTokenFormat(refresh2), true);
  assert.notEqual(refresh2, refresh1);
  assert.match(setCookieOf(r), /HttpOnly/);
  body = await r.json();
  assert.equal(body.token_type, "Bearer");
  assert.equal(body.uid, "uid-1");
  const access2 = body.access_token;
  const decoded2 = b64urlJson(access2.split(".")[1]);
  assert.equal(decoded2.sid, decoded1.sid);
  assert.equal(decoded2.login_provider, "google");
  assert.equal(decoded2.email_verified, true);
  assert.equal((await verifyAuthToken(wEnv, access2, { jwks: await localPublicJwks(wEnv) })).uid, "uid-1");
  // 前のリフレッシュトークンは使えなくなる（付け替え）。付け替え済みの旧トークンが持ち込まれたら
  // 再利用とみなして 401 refresh-token-reused を返し、そのセッションを失効させる
  assert.ok(db.history.has(await sha256Hex(refresh1)), "付け替え前の旧ハッシュが履歴に残る");
  r = await call("/session/refresh", { origin: O1, body: { refresh_token: refresh1 } });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, "refresh-token-reused");
  assert.match(setCookieOf(r), /Max-Age=0/);
  assert.ok(Array.from(db.rows.values()).find((row) => row.sid === decoded1.sid).revoked_at > 0, "再利用でセッションが失効する");
  // 失効後は、付け替え後の新しいトークンも使えない
  r = await call("/session/refresh", { origin: O1, body: { refresh_token: refresh2 } });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, "session-revoked");

  // 新しいセッションで body.refresh_token でも更新できる
  r = await call("/session/exchange", { origin: O1, token: fbGood });
  assert.equal(r.status, 200);
  const refresh2b = cookieValueOf(r);
  r = await call("/session/refresh", { body: { refresh_token: refresh2b } });
  assert.equal(r.status, 200);
  const refresh3 = cookieValueOf(r);
  assert.equal(isRefreshTokenFormat(refresh3), true);
  assert.notEqual(refresh3, refresh2b);

  // 同時更新（同じリフレッシュトークンで 2 本並行）: CAS で片方だけ成功し、負けた側は再利用として失効させる
  {
    r = await call("/session/exchange", { origin: O1, token: fbGood });
    assert.equal(r.status, 200);
    const raceRt = cookieValueOf(r);
    const raceSid = b64urlJson((await r.json()).access_token.split(".")[1]).sid;
    db.rotateDelayMs = 5; // 両方が SELECT を終えて UPDATE に来るまで待たせる
    const [ra, rb] = await Promise.all([
      call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${raceRt}` }),
      call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${raceRt}` })
    ]);
    db.rotateDelayMs = 0;
    assert.deepEqual([ra.status, rb.status].sort(), [200, 401], "同時更新は片方だけ成功する");
    const loser = ra.status === 401 ? ra : rb;
    assert.equal((await loser.json()).error, "refresh-token-reused");
    const winner = ra.status === 200 ? ra : rb;
    const raceNext = cookieValueOf(winner);
    assert.equal(isRefreshTokenFormat(raceNext), true);
    assert.ok(Array.from(db.rows.values()).find((row) => row.sid === raceSid).revoked_at > 0, "負けた側でセッションを失効");
    // 勝った側の新しいトークンも、セッション失効で使えなくなる
    r = await call("/session/refresh", { origin: O1, body: { refresh_token: raceNext } });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, "session-revoked");
  }

  // CAS が行を変えられなかった（changes 0）ときも 401 refresh-token-reused でセッションを失効させる
  {
    r = await call("/session/exchange", { origin: O1, token: fbGood });
    const missRt = cookieValueOf(r);
    const missSid = b64urlJson((await r.json()).access_token.split(".")[1]).sid;
    db.forceRotateMiss = 1;
    r = await call("/session/refresh", { origin: O1, body: { refresh_token: missRt } });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, "refresh-token-reused");
    assert.ok(Array.from(db.rows.values()).find((row) => row.sid === missSid).revoked_at > 0);
  }

  // 付け替え済みの旧トークンでログアウトされたときも、そのセッションを失効させる（履歴の sid を引く）
  {
    r = await call("/session/exchange", { origin: O1, token: fbGood });
    const oldRt = cookieValueOf(r);
    const oldSid = b64urlJson((await r.json()).access_token.split(".")[1]).sid;
    r = await call("/session/refresh", { origin: O1, body: { refresh_token: oldRt } });
    assert.equal(r.status, 200);
    const newRt = cookieValueOf(r);
    r = await call("/session/logout", { origin: O1, cookie: `__Host-sk_auth_rt=${oldRt}` });
    assert.equal(r.status, 200);
    assert.ok(Array.from(db.rows.values()).find((row) => row.sid === oldSid).revoked_at > 0);
    r = await call("/session/refresh", { origin: O1, body: { refresh_token: newRt } });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, "session-revoked");
  }

  // ---------- session の発行・更新で無効化（disabled）されたアカウントを拒否する（Phase 6 PR 6-15: D1 の hub_identities.status） ----------
  {
    fbDisabledUids.add("uid-disabled");
    fbLookupCalls = 0;
    // exchange: 無効化されたアカウントの Firebase ID トークン → 403 disabled（セッションは作らない）
    //   exchange（移行ブリッジ）だけは従来どおり Firebase の accounts:lookup で確かめる
    r = await call("/session/exchange", { origin: O1, token: fbToken("uid-disabled") });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, "disabled");
    assert.equal(fbLookupCalls, 1);
    assert.equal(Array.from(db.rows.values()).some((row) => row.uid === "uid-disabled"), false);
    // refresh: ログイン後に無効化されたアカウント（hub_identities.status = disabled）→ 403 disabled、セッションは失効
    //   Firebase の accounts:lookup は呼ばない（fbLookupCalls は増えない）
    r = await call("/session/exchange", { origin: O1, token: fbToken("uid-later-disabled") });
    assert.equal(r.status, 200);
    const lateRt = cookieValueOf(r);
    const lateSid = b64urlJson((await r.json()).access_token.split(".")[1]).sid;
    fsDocs.set("hub_identities/uid-later-disabled", fsFields({ accountUid: "uid-later-disabled", status: "disabled" }));
    const fbCallsBeforeRefresh = fbLookupCalls;
    r = await call("/session/refresh", { origin: O1, body: { refresh_token: lateRt } });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, "disabled");
    assert.equal(fbLookupCalls, fbCallsBeforeRefresh, "refresh は Firebase の accounts:lookup を呼ばない");
    assert.ok(dataMock.calls.some((c) => c.method === "GET" && c.path === "/internal/identities/uid-later-disabled" && c.key === wEnv.INTERNAL_KEY),
      "refresh は hub-data の内部 API（GET /internal/identities/:uid）で disabled を見る");
    assert.match(setCookieOf(r), /Max-Age=0/);
    assert.ok(Array.from(db.rows.values()).find((row) => row.sid === lateSid).revoked_at > 0);
    r = await call("/session/refresh", { origin: O1, body: { refresh_token: lateRt } });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, "session-revoked");
    fsDocs.delete("hub_identities/uid-later-disabled");
    // hub_identities に行が無い既存 uid はそのまま更新できる（Firebase には問い合わせない）
    r = await call("/session/exchange", { origin: O1, token: fbToken("uid-not-disabled") });
    assert.equal(r.status, 200);
    const okRt = cookieValueOf(r);
    const fbCallsBeforeOk = fbLookupCalls;
    r = await call("/session/refresh", { origin: O1, body: { refresh_token: okRt } });
    assert.equal(r.status, 200);
    assert.equal(fbLookupCalls, fbCallsBeforeOk);
    // hub-data の障害は閉じる方向（502 upstream）で、トークンは付け替えない
    r = await call("/session/exchange", { origin: O1, token: fbToken("uid-upstream") });
    assert.equal(r.status, 200);
    const upRt = cookieValueOf(r);
    dataMode = "http-500";
    r = await call("/session/refresh", { origin: O1, body: { refresh_token: upRt } });
    assert.equal(r.status, 502);
    assert.equal((await r.json()).error, "upstream");
    dataMode = "ok";
    r = await call("/session/refresh", { origin: O1, body: { refresh_token: upRt } });
    assert.equal(r.status, 200, "502 のあともトークンは生きている（付け替えていない）");
    const upRt2 = cookieValueOf(r);
    // exchange の上流障害（Firebase）も従来どおり 502 upstream
    fbLookupMode = "http-500";
    r = await call("/session/exchange", { origin: O1, token: fbToken("uid-upstream2") });
    assert.equal(r.status, 502);
    fbLookupMode = "ok";
    // 設定不足: exchange は FIREBASE_API_KEY が無いと 503 not-configured
    const noApiKeyEnv = { ...wEnv, FIREBASE_API_KEY: "" };
    r = await call("/session/exchange", { origin: O1, token: fbToken("uid-nokey"), env: noApiKeyEnv });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error, "not-configured");
    // refresh は SA_PRIVATE_KEY（Firebase）が無くても動く（hub-data の INTERNAL_KEY で disabled を見る）
    const noSaEnv = { ...wEnv, SA_PRIVATE_KEY: "", SA_EMAIL: "", FIREBASE_PROJECT: "" };
    r = await call("/session/refresh", { origin: O1, body: { refresh_token: upRt2 }, env: noSaEnv });
    assert.equal(r.status, 200);
    const noSaRt = cookieValueOf(r);
    // 逆に hub-data の INTERNAL_KEY が無いと 503 not-configured（disabled 確認を黙って落とさない）
    const noInternalEnv = { ...wEnv, INTERNAL_KEY: "" };
    r = await call("/session/refresh", { origin: O1, body: { refresh_token: noSaRt }, env: noInternalEnv });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error, "not-configured");
    fbDisabledUids.delete("uid-disabled");
  }

  // ---------- POST /session/logout ----------
  r = await call("/session/logout", { origin: O1 });
  assert.equal(r.status, 400);
  r = await call("/session/logout", { origin: O1, cookie: `__Host-sk_auth_rt=${refresh3}` });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).ok, true);
  assert.match(setCookieOf(r), /__Host-sk_auth_rt=; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=0/);
  // 失効したセッションのリフレッシュトークンは 401 session-revoked
  r = await call("/session/refresh", { origin: O1, body: { refresh_token: refresh3 } });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, "session-revoked");
  // アクセストークン（Bearer）でもログアウトできる
  r = await call("/session/exchange", { token: fbGood });
  const access3 = (await r.json()).access_token;
  r = await call("/session/logout", { origin: O1, token: access3 });
  assert.equal(r.status, 200);
  const sid3 = b64urlJson(access3.split(".")[1]).sid;
  assert.ok(Array.from(db.rows.values()).find((row) => row.sid === sid3).revoked_at > 0);

  // ---------- 回数制限・設定不足 ----------
  const limitedEnv = { ...wEnv, RATE_LIMIT: { limit: async () => ({ success: false }) } };
  r = await call("/session/exchange", { origin: O1, token: fbGood, env: limitedEnv });
  assert.equal(r.status, 429);
  assert.equal((await r.json()).error, "rate-limited");

  const noKeyEnv = { ...wEnv, AUTH_SIGNING_JWK: "" };
  assert.equal(hasSigningKey(noKeyEnv), false);
  r = await call("/.well-known/jwks.json", { method: "GET", env: noKeyEnv });
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error, "not-configured");
  r = await call("/", { method: "GET", env: noKeyEnv });
  assert.equal(r.status, 200);
  r = await call("/session/exchange", { origin: O1, token: fbGood, env: noKeyEnv });
  assert.equal(r.status, 503);
  r = await call("/session/refresh", { origin: O1, body: { refresh_token: "rt_" + "a".repeat(43) }, env: noKeyEnv });
  assert.equal(r.status, 503);

  const noDbEnv = { ...wEnv, DB: null };
  r = await call("/session/exchange", { origin: O1, token: fbGood, env: noDbEnv });
  assert.equal(r.status, 503);
  r = await call("/session/logout", { origin: O1, cookie: `__Host-sk_auth_rt=${refresh1}`, env: noDbEnv });
  assert.equal(r.status, 503);

  // ---------- POST /auth/password/login（SK Hub ID: メール＋パスワード。案A lazy migration） ----------
  {
    const PW = "S3cret-Passw0rd!";
    const loginCall = (opts = {}) => call("/auth/password/login", {
      origin: opts.origin !== undefined ? opts.origin : O1,
      env: opts.env || wEnv,
      body: opts.body !== undefined ? opts.body : { email: opts.email, password: opts.password }
    });
    const credOf = (email) => Array.from(db.creds.values()).find((c) => c.email === email);
    const setFbOk = (user) => { fbSignInMode = "ok"; fbSignInUser = user; };
    const setFs = (docs) => { fsDocs = new Map(Object.entries(docs).map(([p, fields]) => [p, fsFields(fields)])); };

    // 1) 初回は Firebase で照合（規則② accounts/{identity_uid} が実在）→ PBKDF2 で D1 に保存 → セッション発行
    setFbOk({ uid: "uid-hub1", email: "hub1@example.com", emailVerified: true });
    setFs({ "accounts/uid-hub1": { region: "jp" } });
    fbSignInCalls = 0;
    let r1 = await loginCall({ email: " Hub1@Example.COM ", password: PW });
    assert.equal(r1.status, 200);
    assert.equal(fbSignInCalls, 1);
    assert.equal(r1.headers.get("cache-control"), "no-store");
    assert.equal(r1.headers.get("access-control-allow-origin"), O1);
    assert.equal(r1.headers.get("strict-transport-security"), HSTS);
    let lb = await r1.json();
    assert.equal(lb.token_type, "Bearer");
    assert.equal(lb.expires_in, 900);
    assert.equal(lb.uid, "uid-hub1"); // identity_uid == sk_uid
    assert.equal(lb.login_provider, "hub_id");
    assert.equal(lb.migrated, true);
    assert.equal(JSON.stringify(lb).includes(PW), false, "パスワードはレスポンスに出さない");
    const rt1 = cookieValueOf(r1);
    assert.equal(isRefreshTokenFormat(rt1), true);
    assert.match(setCookieOf(r1), /^__Host-sk_auth_rt=rt_[A-Za-z0-9_-]{43};/);
    assert.match(setCookieOf(r1), /HttpOnly/);
    assert.equal(JSON.stringify(lb).includes(rt1), false, "リフレッシュトークンは本文に出さない");
    const acc1 = b64urlJson(lb.access_token.split(".")[1]);
    assert.equal(acc1.sub, "uid-hub1");
    assert.equal(acc1.iss, "https://auth.sk-hub.jp");
    assert.equal(acc1.aud, "sk-hub");
    assert.equal(acc1.login_provider, "hub_id");
    assert.equal(acc1.hub_id, true);
    assert.equal(acc1.sso, true);
    assert.equal(acc1.google, undefined);
    assert.equal(acc1.email, "hub1@example.com");
    assert.equal(acc1.email_verified, true);
    assert.equal(acc1.token_use, "access");
    assert.equal((await verifyAuthToken(wEnv, lb.access_token, { jwks: await localPublicJwks(wEnv) })).uid, "uid-hub1");
    const stored1 = Array.from(db.rows.values()).find((row) => row.sid === acc1.sid);
    assert.equal(stored1.provider, "hub_id");
    assert.equal(stored1.uid, "uid-hub1");
    assert.equal(stored1.email, "hub1@example.com");
    assert.equal(stored1.email_verified, 1);
    assert.equal(stored1.refresh_hash, await sha256Hex(rt1));
    assert.equal(stored1.refresh_hash === rt1, false);

    // D1 に保存された資格情報（PBKDF2-SHA-256・100,000 回・16B salt・32B 導出・source=firebase_lazy）
    const cred1 = credOf("hub1@example.com");
    assert.ok(cred1);
    assert.equal(cred1.uid, "uid-hub1");
    assert.equal(cred1.scheme, "pbkdf2-sha256");
    assert.equal(cred1.iterations, 100000);
    assert.equal(b64urlDecode(cred1.salt).length, 16);
    assert.equal(b64urlDecode(cred1.password_hash).length, 32);
    assert.equal(cred1.source, "firebase_lazy");
    assert.equal(JSON.stringify(cred1).includes(PW), false, "平文パスワードは保存しない");
    assert.equal(await verifyPassword(PW, cred1), true);
    assert.equal(await verifyPassword("other password", cred1), false);

    // ログインで発行した refresh トークンで更新できる
    let r2 = await call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${rt1}` });
    assert.equal(r2.status, 200);
    assert.equal(b64urlJson((await r2.json()).access_token.split(".")[1]).login_provider, "hub_id");

    // 2) 2 回目は D1 で照合（Firebase に問い合わせない）
    fbSignInCalls = 0;
    r2 = await loginCall({ email: "hub1@example.com", password: PW });
    assert.equal(r2.status, 200);
    assert.equal(fbSignInCalls, 0);
    lb = await r2.json();
    assert.equal(lb.uid, "uid-hub1");
    assert.equal(lb.migrated, false);

    // 3) D1 に保存済みのメールは、間違ったパスワードでも Firebase に問い合わせない（401 invalid-credentials）
    fbSignInCalls = 0;
    r2 = await loginCall({ email: "hub1@example.com", password: "wrong-password" });
    assert.equal(r2.status, 401);
    assert.equal((await r2.json()).error, "invalid-credentials");
    assert.equal(fbSignInCalls, 0);

    // 4) 規則①（hub_identities.accountUid → 別の sk_uid）を引き継ぐ
    setFbOk({ uid: "uid-hub2", email: "hub2@example.com", emailVerified: true });
    setFs({
      "hub_identities/uid-hub2": { accountUid: "uid-google2", status: "active", emailVerified: true },
      "accounts/uid-google2": { region: "jp" }
    });
    fbSignInCalls = 0;
    r2 = await loginCall({ email: "hub2@example.com", password: PW });
    assert.equal(r2.status, 200);
    lb = await r2.json();
    assert.equal(lb.uid, "uid-google2"); // 既存 SK Hub Account の UID を引き継ぐ
    assert.equal(lb.login_provider, "hub_id");
    assert.equal(lb.migrated, true);
    assert.equal(b64urlJson(lb.access_token.split(".")[1]).sub, "uid-google2");
    const cred2 = credOf("hub2@example.com");
    assert.equal(cred2.uid, "uid-hub2"); // 資格情報は identity_uid に紐付く
    // 2 回目（D1 経路）でも同じ sk_uid に解決される
    r2 = await loginCall({ email: "hub2@example.com", password: PW });
    assert.equal(r2.status, 200);
    lb = await r2.json();
    assert.equal(lb.uid, "uid-google2");
    assert.equal(lb.migrated, false);

    // 5) 未連携（hub_identities も accounts も無い）→ 403 not-linked/unlinked（資格情報は保存される）
    setFbOk({ uid: "uid-hub3", email: "hub3@example.com", emailVerified: true });
    setFs({});
    r2 = await loginCall({ email: "hub3@example.com", password: PW });
    assert.equal(r2.status, 403);
    lb = await r2.json();
    assert.equal(lb.error, "not-linked");
    assert.equal(lb.reason, "unlinked");
    assert.ok(credOf("hub3@example.com"));
    assert.equal(Array.from(db.rows.values()).some((row) => row.uid === "uid-hub3"), false);

    // 6) 対応表はあるが本体が無い（relink）／同じ uid で本体がまだ無い（create-account）
    setFbOk({ uid: "uid-hub4", email: "hub4@example.com", emailVerified: true });
    setFs({ "hub_identities/uid-hub4": { accountUid: "uid-gone4", status: "active" } });
    r2 = await loginCall({ email: "hub4@example.com", password: PW });
    assert.equal(r2.status, 403);
    lb = await r2.json();
    assert.equal(lb.error, "not-linked");
    assert.equal(lb.reason, "relink");

    // 6-b) Phase 6 PR 6-16-C: 作成途中（hub_identities.accountUid == identity_uid・accounts がまだ無い）は、
    //      パスワードが正しければ新規サインアップ（③）と同じく identity_uid を sk_uid にしたセッションを出し、
    //      /account/ の規約同意 → POST /me/account で accounts の行を作れるようにする
    setFbOk({ uid: "uid-hub5", email: "hub5@example.com", emailVerified: true });
    setFs({ "hub_identities/uid-hub5": { accountUid: "uid-hub5", status: "active" } });
    r2 = await loginCall({ email: "hub5@example.com", password: PW });
    assert.equal(r2.status, 200);
    lb = await r2.json();
    assert.equal(lb.uid, "uid-hub5");
    assert.equal(lb.login_provider, "hub_id");
    assert.equal(lb.migrated, true);
    assert.equal(lb.new_account, true);
    const h5Claims = b64urlJson(lb.access_token.split(".")[1]);
    assert.equal(h5Claims.sub, "uid-hub5");
    assert.equal(h5Claims.login_provider, "hub_id");
    assert.equal(h5Claims.hub_id, true);
    assert.equal(db.rows.get(h5Claims.sid).uid, "uid-hub5");
    const h5Rt = cookieValueOf(r2);
    // 2 回目（D1 経路）も同じ uid で 200、refresh も通る
    r2 = await loginCall({ email: "hub5@example.com", password: PW });
    assert.equal(r2.status, 200);
    lb = await r2.json();
    assert.equal(lb.uid, "uid-hub5");
    assert.equal(lb.migrated, false);
    assert.equal(lb.new_account, true);
    r2 = await call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${h5Rt}` });
    assert.equal(r2.status, 200);
    assert.equal(b64urlJson((await r2.json()).access_token.split(".")[1]).sub, "uid-hub5");
    // 同じメールが別アカウントのログイン手段（auth_identities）に使われていたら 409 link-needed（セッションは増やさない）
    const h5Sessions = Array.from(db.rows.values()).filter((row) => row.uid === "uid-hub5").length;
    db.identities.set("google:sub-hub5-other", { provider: "google", subject: "sub-hub5-other", account_uid: "uid-other-hub5", email: "hub5@example.com", created_at: Math.floor(Date.now() / 1000), updated_at: Math.floor(Date.now() / 1000) });
    r2 = await loginCall({ email: "hub5@example.com", password: PW });
    assert.equal(r2.status, 409);
    assert.equal((await r2.json()).error, "link-needed");
    assert.equal(Array.from(db.rows.values()).filter((row) => row.uid === "uid-hub5").length, h5Sessions);
    // 自分のアカウントに繋がっている行（account_uid が同じ）なら link-needed にしない
    db.identities.set("google:sub-hub5-other", { provider: "google", subject: "sub-hub5-other", account_uid: "uid-hub5", email: "hub5@example.com", created_at: Math.floor(Date.now() / 1000), updated_at: Math.floor(Date.now() / 1000) });
    r2 = await loginCall({ email: "hub5@example.com", password: PW });
    assert.equal(r2.status, 200);
    assert.equal((await r2.json()).uid, "uid-hub5");
    db.identities.delete("google:sub-hub5-other");

    // 7) disabled の hub_identities は 403 disabled
    setFbOk({ uid: "uid-hub6", email: "hub6@example.com", emailVerified: true });
    setFs({
      "hub_identities/uid-hub6": { accountUid: "uid-google6", status: "disabled" },
      "accounts/uid-google6": {}
    });
    r2 = await loginCall({ email: "hub6@example.com", password: PW });
    assert.equal(r2.status, 403);
    assert.equal((await r2.json()).error, "disabled");

    // 8) Firebase で資格情報の誤り → 401（保存しない）
    fbSignInMode = "invalid";
    r2 = await loginCall({ email: "hub7@example.com", password: "wrong" });
    assert.equal(r2.status, 401);
    assert.equal((await r2.json()).error, "invalid-credentials");
    assert.equal(credOf("hub7@example.com"), undefined);

    // 9) メール未確認の SK Hub ID は 403 email-not-verified（保存しない）
    setFbOk({ uid: "uid-hub8", email: "hub8@example.com", emailVerified: false });
    setFs({ "accounts/uid-hub8": {} });
    r2 = await loginCall({ email: "hub8@example.com", password: PW });
    assert.equal(r2.status, 403);
    assert.equal((await r2.json()).error, "email-not-verified");
    assert.equal(credOf("hub8@example.com"), undefined);

    // 10) Firebase 側の障害 → 502 upstream ／ USER_DISABLED → 403 disabled
    fbSignInMode = "http-500";
    r2 = await loginCall({ email: "hub9@example.com", password: PW });
    assert.equal(r2.status, 502);
    assert.equal((await r2.json()).error, "upstream");
    fbSignInMode = "disabled";
    r2 = await loginCall({ email: "hub9@example.com", password: PW });
    assert.equal(r2.status, 403);
    assert.equal((await r2.json()).error, "disabled");

    // 11) D1 に保存済みの人は FIREBASE_API_KEY が無くても D1 だけでログインできる／
    //     D1 に無い人は（Firebase 照合をスキップして）401 invalid-credentials（Phase 6 PR 6-15）
    setFs({ "accounts/uid-hub1": {} });
    const noFbKeyEnv = { ...wEnv, FIREBASE_API_KEY: "" };
    fbSignInCalls = 0;
    r2 = await loginCall({ email: "hub1@example.com", password: PW, env: noFbKeyEnv });
    assert.equal(r2.status, 200);
    assert.equal((await r2.json()).migrated, false);
    assert.equal(fbSignInCalls, 0);
    r2 = await loginCall({ email: "hub10@example.com", password: PW, env: noFbKeyEnv });
    assert.equal(r2.status, 401);
    assert.equal((await r2.json()).error, "invalid-credentials");
    assert.equal(fbSignInCalls, 0, "Firebase 未設定なら Firebase には問い合わせない");

    // 12) 設定不足は外部へ問い合わせず 503 not-configured。
    //     Phase 6 PR 6-15: SA_PRIVATE_KEY・SA_EMAIL・FIREBASE_PROJECT（Firebase）が無くても、hub-data（INTERNAL_KEY）があれば動く
    for (const patch of [{ DB: null }, { AUTH_SIGNING_JWK: "" }, { INTERNAL_KEY: "" }]) {
      fbSignInCalls = 0;
      const dataBefore12 = dataMock.calls.length;
      r2 = await loginCall({ email: "hub1@example.com", password: PW, env: { ...wEnv, ...patch } });
      assert.equal(r2.status, 503, JSON.stringify(Object.keys(patch)));
      assert.equal((await r2.json()).error, "not-configured");
      assert.equal(fbSignInCalls, 0, JSON.stringify(Object.keys(patch)));
      assert.equal(dataMock.calls.length, dataBefore12, JSON.stringify(Object.keys(patch)));
    }
    for (const patch of [{ SA_PRIVATE_KEY: "" }, { SA_EMAIL: "" }, { FIREBASE_PROJECT: "" }]) {
      fbSignInCalls = 0;
      r2 = await loginCall({ email: "hub1@example.com", password: PW, env: { ...wEnv, ...patch } });
      assert.equal(r2.status, 200, JSON.stringify(Object.keys(patch)));
      assert.equal(fbSignInCalls, 0, JSON.stringify(Object.keys(patch)));
    }

    // 13) 入力の不備 → 400 invalid-request
    r2 = await loginCall({ body: { email: "not-an-email", password: PW } });
    assert.equal(r2.status, 400);
    assert.equal((await r2.json()).error, "invalid-request");
    r2 = await loginCall({ body: { email: "hub1@example.com" } });
    assert.equal(r2.status, 400);
    r2 = await loginCall({ body: { email: "hub1@example.com", password: "" } });
    assert.equal(r2.status, 400);
    r2 = await call("/auth/password/login", { origin: O1, env: wEnv, body: "{not json" });
    assert.equal(r2.status, 400);
    r2 = await loginCall({ body: { email: "hub1@example.com", password: "x".repeat(1025) } });
    assert.equal(r2.status, 400);

    // 14) Origin・メソッド・メール単位の回数制限
    r2 = await loginCall({ email: "hub1@example.com", password: PW, origin: "https://evil.example" });
    assert.equal(r2.status, 403);
    assert.equal((await r2.json()).error, "origin");
    assert.equal(r2.headers.get("access-control-allow-origin"), null);
    r2 = await call("/auth/password/login", { method: "GET", origin: O1, env: wEnv });
    assert.equal(r2.status, 405);
    const emailLimitedEnv = {
      ...wEnv,
      RATE_LIMIT: { limit: async ({ key }) => ({ success: !String(key).startsWith("pw:") }) }
    };
    r2 = await loginCall({ email: "hub1@example.com", password: PW, env: emailLimitedEnv });
    assert.equal(r2.status, 429);
    assert.equal((await r2.json()).error, "rate-limited");
    // IP 単位の制限（routing）もこれまでどおり効く
    r2 = await loginCall({ email: "hub1@example.com", password: PW, env: limitedEnv });
    assert.equal(r2.status, 429);

    // 15) パスワード・メールの生の値がログ（console.error）に出ない
    const logged = [];
    const origError = console.error;
    console.error = (...args) => { logged.push(args.map(String).join(" ")); };
    try {
      fbSignInMode = "http-500";
      r2 = await loginCall({ email: "logcheck@example.com", password: "Zz-Log-Leak-Check-9911" });
      assert.equal(r2.status, 502);
    } finally {
      console.error = origError;
    }
    assert.equal(logged.some((line) => line.includes("Zz-Log-Leak-Check-9911") || line.includes("logcheck@example.com")), false);
    assert.equal((await r2.text()).includes("Zz-Log-Leak-Check-9911"), false);

    // 16) Phase 6 PR 6-16-C: 移行前 SK Hub ID の「再設定メール方式」（案A）の引き継ぎ
    //     仮 credential（source=firebase_lazy・どのパスワードとも一致しないランダムな salt / hash）を先に置いてから
    //     再設定メール → confirm → ログイン、まで通ることを確かめる（Firebase の照合は呼ばない）
    {
      const NOW = Math.floor(Date.now() / 1000);
      const seedPlaceholder = (uid, email) => {
        db.creds.set(uid, {
          uid, email, scheme: "pbkdf2-sha256", iterations: 100000,
          salt: b64url(crypto.randomBytes(16)), password_hash: b64url(crypto.randomBytes(32)), source: "firebase_lazy",
          created_at: NOW - 60, updated_at: NOW - 60
        });
      };
      const resetTokenFromLastMail = () => {
        const m = mailMock.calls[mailMock.calls.length - 1];
        const link = /token=([A-Za-z0-9_-]+)/.exec(m.body.text);
        assert.ok(link);
        assert.ok(m.body.text.includes("https://account.sk-hub.jp/account/id/reset/?token="));
        return link[1];
      };

      // #2 型: hub_identities（accountUid == identity_uid）と accounts が実在する人
      seedPlaceholder("uid-hubmig2", "hubmig2@example.com");
      setFs({
        "hub_identities/uid-hubmig2": { accountUid: "uid-hubmig2", status: "active" },
        "accounts/uid-hubmig2": { region: "jp" }
      });
      // 仮 credential のあいだは、どのパスワードでも D1 の照合で 401（Firebase には問い合わせない）
      fbSignInCalls = 0;
      r2 = await loginCall({ email: "hubmig2@example.com", password: "Old-Passw0rd-1!" });
      assert.equal(r2.status, 401);
      assert.equal((await r2.json()).error, "invalid-credentials");
      assert.equal(fbSignInCalls, 0, "D1 に仮 credential があるあいだは Firebase の照合を呼ばない");
      // 再設定メール（存在するメール → 200 で 1 通。トークンは reset_password・1 時間・account_uid は解決済みの sk_uid）
      mailMock.calls.length = 0;
      r2 = await call("/auth/password/reset/request", { origin: O1, body: { email: "hubmig2@example.com" } });
      assert.equal(r2.status, 200);
      assert.deepEqual(await r2.json(), { ok: true });
      assert.equal(mailMock.calls.length, 1);
      assert.deepEqual(mailMock.calls[0].body.to, ["hubmig2@example.com"]);
      assert.match(mailMock.calls[0].body.subject, /パスワードの再設定/);
      const mToken = resetTokenFromLastMail();
      assert.equal(isEmailTokenFormat(mToken), true);
      const mRow = db.emailTokens.get(await sha256Hex(mToken));
      assert.equal(mRow.purpose, "reset_password");
      assert.equal(mRow.uid, "uid-hubmig2");
      assert.equal(mRow.account_uid, "uid-hubmig2");
      assert.equal(mRow.expires_at - mRow.created_at, 3600);
      // confirm で新しいパスワードに差し替わる（source は firebase_lazy のまま・created_at は残る）
      r2 = await call("/auth/password/reset/confirm", { origin: O1, body: { token: mToken, new_password: "Migrated-Pass-1!" } });
      assert.equal(r2.status, 200);
      assert.deepEqual(await r2.json(), { ok: true });
      const mCred = db.creds.get("uid-hubmig2");
      assert.equal(mCred.source, "firebase_lazy");
      assert.equal(mCred.created_at, NOW - 60, "created_at は仮 credential のときの値を残す");
      assert.equal(await verifyPassword("Migrated-Pass-1!", mCred), true);
      assert.equal(await verifyPassword("Old-Passw0rd-1!", mCred), false);
      // 新しいパスワードでログインできる（D1 だけで照合。Firebase には問い合わせない）
      fbSignInCalls = 0;
      r2 = await loginCall({ email: "hubmig2@example.com", password: "Migrated-Pass-1!" });
      assert.equal(r2.status, 200);
      lb = await r2.json();
      assert.equal(lb.uid, "uid-hubmig2");
      assert.equal(lb.login_provider, "hub_id");
      assert.equal(lb.migrated, false);
      assert.equal(lb.new_account, false);
      assert.equal(fbSignInCalls, 0);

      // #1 型: accounts の行がまだ無い「作成途中」（hub_identities.accountUid == identity_uid）
      seedPlaceholder("uid-hubmig1", "hubmig1@example.com");
      setFs({ "hub_identities/uid-hubmig1": { accountUid: "uid-hubmig1", status: "active" } });
      mailMock.calls.length = 0;
      r2 = await call("/auth/password/reset/request", { origin: O1, body: { email: "hubmig1@example.com" } });
      assert.equal(r2.status, 200);
      assert.equal(mailMock.calls.length, 1);
      const mToken1 = resetTokenFromLastMail();
      r2 = await call("/auth/password/reset/confirm", { origin: O1, body: { token: mToken1, new_password: "Migrated-Pass-2!" } });
      assert.equal(r2.status, 200);
      r2 = await loginCall({ email: "hubmig1@example.com", password: "Migrated-Pass-2!" });
      assert.equal(r2.status, 200);
      lb = await r2.json();
      assert.equal(lb.uid, "uid-hubmig1");
      assert.equal(lb.login_provider, "hub_id");
      assert.equal(lb.new_account, true, "accounts の行が無くても本人の uid でセッションを出し、/account/ で規約同意→作成へ");
      assert.equal(db.rows.get(b64urlJson(lb.access_token.split(".")[1]).sid).uid, "uid-hubmig1");
      // このセッションで /auth/methods が使える（password 1 件）
      r2 = await call("/auth/methods", { method: "GET", origin: O1, token: lb.access_token });
      assert.equal(r2.status, 200);
      assert.deepEqual((await r2.json()).methods.map((m) => m.provider), ["password"]);
    }
  }

  // ---------- OAuth 2.0（Google / GitHub / Microsoft） ----------
  {
    const setCookies = (res) => (typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [res.headers.get("set-cookie") || ""]);
    const oauthCookieValueOf = (res) => {
      for (const c of setCookies(res)) {
        const m = /^__Host-sk_auth_oauth=([^;]*)/.exec(c);
        if (m) return m[1];
      }
      return "";
    };
    const hasClearedOAuthCookie = (res) => setCookies(res).some((c) => /^__Host-sk_auth_oauth=;/.test(c)
      && /Path=\//.test(c) && /HttpOnly/.test(c) && /Secure/.test(c) && /SameSite=Lax/.test(c) && /Max-Age=0/.test(c));
    const sessionRowsOf = (uid) => Array.from(db.rows.values()).filter((row) => row.uid === uid);
    const flipFirst = (s) => (s[0] === "A" ? "B" : "A") + s.slice(1);
    // 署名部分の先頭を変える（末尾 1 文字は base64url の余った 2 ビットだけのことがあるので使わない）
    const tamperCookie = (c) => {
      const i = c.indexOf(".");
      const sig = c.slice(i + 1);
      return c.slice(0, i + 1) + flipFirst(sig);
    };

    const startCall = (provider, { env = wEnv, returnTo } = {}) => {
      const qs = returnTo !== undefined ? `?return_to=${encodeURIComponent(returnTo)}` : "";
      return call(`/auth/${provider}/start${qs}`, { method: "GET", env });
    };
    const callbackCall = (provider, { state, code, cookie, env = wEnv }) => {
      const p = new URLSearchParams();
      if (code !== undefined) p.set("code", code);
      if (state !== undefined) p.set("state", state);
      const qs = p.toString();
      return call(`/auth/${provider}/callback${qs ? "?" + qs : ""}`, { method: "GET", env, cookie });
    };
    // Phase 6 残件: callback の失敗は return_to へ 302 で戻る（Location のハッシュ #sk-auth-error=<理由>&sk-auth-provider=<provider>）
    const cbHash = (res) => new URLSearchParams((res.headers.get("location") || "").split("#")[1] || "");
    const cbError = (res) => cbHash(res).get("sk-auth-error") || "";
    const cbProvider = (res) => cbHash(res).get("sk-auth-provider") || "";

    // ===== Google =====
    db.identities.set("google:google-sub-1", {
      provider: "google", subject: "google-sub-1", account_uid: "uid-google-acct-1", email: "old-google@example.com", created_at: 111, updated_at: 111
    });

    // start: state・nonce・PKCE(S256) を署名 Cookie に入れて Google の認可画面へ 302
    oauthMock.googleTokenCalls = 0;
    let gr = await startCall("google");
    assert.equal(gr.status, 302);
    assert.equal(gr.headers.get("cache-control"), "no-store");
    let glue = new URL(gr.headers.get("location"));
    assert.equal(glue.origin + glue.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.equal(glue.searchParams.get("client_id"), wEnv.GOOGLE_OAUTH_CLIENT_ID);
    assert.equal(glue.searchParams.get("redirect_uri"), "https://auth.sk-hub.jp/auth/google/callback");
    assert.equal(glue.searchParams.get("response_type"), "code");
    assert.equal(glue.searchParams.get("scope"), "openid email profile");
    assert.equal(glue.searchParams.get("prompt"), "select_account");
    assert.equal(glue.searchParams.get("code_challenge_method"), "S256");
    const gState = glue.searchParams.get("state");
    const gNonce = glue.searchParams.get("nonce");
    const gChallenge = glue.searchParams.get("code_challenge");
    assert.match(gState, /^[A-Za-z0-9_-]{43}$/);
    assert.match(gNonce, /^[A-Za-z0-9_-]{43}$/);
    assert.match(gChallenge, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(glue.toString().includes(wEnv.GOOGLE_OAUTH_CLIENT_SECRET), false, "client_secret は認可 URL に出さない");
    const gCookie = oauthCookieValueOf(gr);
    assert.ok(gCookie.length > 40);
    const gSetCookie = setCookies(gr).find((c) => c.startsWith("__Host-sk_auth_oauth="));
    assert.match(gSetCookie, /^__Host-sk_auth_oauth=[^;]+; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=600$/);

    // state Cookie は署名付きで中身が読める（改ざんは検出）
    const gPlain = await verifyOAuthState(wEnv, gCookie);
    assert.equal(gPlain.p, "google");
    assert.equal(gPlain.s, gState);
    assert.equal(gPlain.n, gNonce);
    assert.equal(gPlain.r, DEFAULT_OAUTH_RETURN_TO);
    assert.equal(await verifyOAuthState(wEnv, tamperCookie(gCookie)), null);
    assert.equal(await verifyOAuthState({ ...wEnv, AUTH_SIGNING_JWK: JSON.stringify(otherSigningJwk) }, gCookie), null);

    // callback（正常系）: code 交換 → id_token 検証 → auth_identities の account_uid でセッション → return_to へ 302
    oauthMock.googleIdToken = signFirebase({
      iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
      sub: "google-sub-1", email: "Sakuei@Example.com", email_verified: true, nonce: gNonce, name: "SK"
    }, { kid: "google-kid-1" });
    let res = await callbackCall("google", { state: gState, code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${gCookie}` });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "https://account.sk-hub.jp/");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(await res.text(), "", "callback の本文にトークンを出さない");
    assert.equal(hasClearedOAuthCookie(res), true, "state Cookie は即削除");
    const resCookies = setCookies(res);
    assert.match(resCookies.find((c) => c.startsWith("__Host-sk_auth_rt=")) || "", /^__Host-sk_auth_rt=rt_[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000$/);
    const gRt = cookieValueOf(res);
    assert.equal(isRefreshTokenFormat(gRt), true);

    // トークン交換のパラメータ（PKCE verifier は challenge と一致。code・secret は POST の本文だけ）
    assert.equal(oauthMock.googleTokenCalls, 1);
    const gp = oauthMock.lastGoogleParams;
    assert.equal(gp.get("grant_type"), "authorization_code");
    assert.equal(gp.get("code"), "google-auth-code");
    assert.equal(gp.get("redirect_uri"), "https://auth.sk-hub.jp/auth/google/callback");
    assert.equal(gp.get("client_id"), wEnv.GOOGLE_OAUTH_CLIENT_ID);
    assert.equal(gp.get("client_secret"), wEnv.GOOGLE_OAUTH_CLIENT_SECRET);
    assert.equal(b64url(crypto.createHash("sha256").update(gp.get("code_verifier")).digest()), gChallenge);

    // auth_identities の account_uid（sk_uid）を引き継いだセッション。メールは小文字、auth_identities は最新に更新
    const gSessions = sessionRowsOf("uid-google-acct-1");
    assert.equal(gSessions.length, 1);
    assert.equal(gSessions[0].provider, "google");
    assert.equal(gSessions[0].email, "sakuei@example.com");
    assert.equal(gSessions[0].email_verified, 1);
    assert.equal(gSessions[0].refresh_hash, await sha256Hex(gRt));
    assert.equal(gSessions[0].refresh_hash === gRt, false);
    assert.equal(db.identities.get("google:google-sub-1").email, "sakuei@example.com");
    assert.ok(db.identities.get("google:google-sub-1").updated_at > 111);
    // 表示用の名前（id_token の name）が display_name に入る。picture は無いので空。紐付けは変えない
    assert.equal(db.identities.get("google:google-sub-1").display_name, "SK");
    assert.equal(db.identities.get("google:google-sub-1").photo_url, "");
    assert.equal(db.identities.get("google:google-sub-1").account_uid, "uid-google-acct-1");

    // リフレッシュトークンでアクセストークンが取れる（Google ログイン・メール確認済み → google クレーム）
    let rr = await call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${gRt}` });
    assert.equal(rr.status, 200);
    const gAccess = (await rr.json()).access_token;
    const gAcc = b64urlJson(gAccess.split(".")[1]);
    assert.equal(gAcc.sub, "uid-google-acct-1");
    assert.equal(gAcc.login_provider, "google");
    assert.equal(gAcc.google, true);
    assert.equal(gAcc.sso, true);
    assert.equal(gAcc.email, "sakuei@example.com");
    assert.equal(gAcc.email_verified, true);

    // GET /session/me は display_name / photo_url も返す（取り込んだ名前。アイコンは未設定なので空）
    let gMe = await call("/session/me", { method: "GET", origin: O1, token: gAccess });
    assert.equal(gMe.status, 200);
    let gMeBody = await gMe.json();
    assert.equal(gMeBody.display_name, "SK");
    assert.equal(gMeBody.photo_url, "");

    // return_to が許可オリジンなら、そこへ戻す
    gr = await startCall("google", { returnTo: "https://sk-hub.jp/account/?tab=login" });
    assert.equal(gr.status, 302);
    glue = new URL(gr.headers.get("location"));
    oauthMock.googleIdToken = signFirebase({
      iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
      sub: "google-sub-1", email: "sakuei@example.com", email_verified: true, nonce: glue.searchParams.get("nonce")
    }, { kid: "google-kid-1" });
    res = await callbackCall("google", { state: glue.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "https://sk-hub.jp/account/?tab=login");
    // 名前を返さない id_token でログインし直しても、保存済みの display_name は消えない（COALESCE(NULLIF(?, ''), display_name)）
    assert.equal(db.identities.get("google:google-sub-1").display_name, "SK");

    // Phase 6 PR 6-14: 地域ホスト（例: kr.sk-hub.jp）は return_to としても通る（開始は 302・Cookie つき）
    for (const rt of ["https://kr.sk-hub.jp/account/", "https://global.sk-hub.jp/login/", "https://develop.sk-hub.jp/"]) {
      gr = await startCall("google", { returnTo: rt });
      assert.equal(gr.status, 302, rt);
      assert.equal(setCookies(gr).some((c) => c.startsWith("__Host-sk_auth_oauth=")), true, rt);
    }

    // 不正な return_to は 400 invalid-return-to（Cookie も出さない）
    for (const bad of ["https://evil.example/", "https://sk-hub.jp.evil.example/", "http://sk-hub.jp/", "https://sub.sk-hub.jp/", "javascript:alert(1)", "/relative", "https://user:pass@account.sk-hub.jp/"]) {
      gr = await startCall("google", { returnTo: bad });
      assert.equal(gr.status, 400, bad);
      assert.equal((await gr.json()).error, "invalid-return-to", bad);
      assert.equal(setCookies(gr).some((c) => c.startsWith("__Host-sk_auth_oauth=")), false, bad);
    }

    // state 不一致（同じ長さで違う値）→ 400 invalid-state。Cookie は削除、セッションは作らない、トークン交換もしない
    let rowsBefore = db.rows.size;
    let callsBefore = oauthMock.googleTokenCalls;
    res = await callbackCall("google", { state: flipFirst(gState), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${gCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-state");
    assert.equal(hasClearedOAuthCookie(res), true);
    assert.equal(db.rows.size, rowsBefore);
    assert.equal(oauthMock.googleTokenCalls, callsBefore);

    // Cookie なし・改ざん・期限切れ・別プロバイダの Cookie → 400 invalid-state
    res = await callbackCall("google", { state: gState, code: "google-auth-code", cookie: "" });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-state");
    res = await callbackCall("google", { state: gState, code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${tamperCookie(gCookie)}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-state");
    const expiredStateCookie = await signOAuthState(wEnv, { p: "google", s: gState, n: gNonce, v: "v".repeat(43), r: DEFAULT_OAUTH_RETURN_TO, e: nowSec - 1 });
    res = await callbackCall("google", { state: gState, code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${expiredStateCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-state");
    res = await callbackCall("github", { state: gState, code: "github-auth-code", cookie: `__Host-sk_auth_oauth=${gCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-state");

    // code なし → 400 invalid-request ／ プロバイダが error を返した → 400 oauth-denied
    res = await callbackCall("google", { state: gState, code: undefined, cookie: `__Host-sk_auth_oauth=${gCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-request");
    res = await call(`/auth/google/callback?error=access_denied&state=${encodeURIComponent(gState)}`, { method: "GET", cookie: `__Host-sk_auth_oauth=${gCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "oauth-denied");

    // id_token の検証: nonce 違い → 400 invalid-nonce ／ email_verified=false → 403 email-not-verified ／
    //   aud 違い・署名違い・期限切れ → 401 invalid-id-token。どの失敗でもセッションは作らず Cookie は削除
    const googleTokenWith = (over = {}) => signFirebase({
      iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
      sub: "google-sub-1", email: "sakuei@example.com", email_verified: true, nonce: gNonce, ...over
    }, { kid: "google-kid-1" });
    const googleBadCases = [
      [{ nonce: "another-nonce-" + "x".repeat(30) }, 400, "invalid-nonce"],
      [{ email_verified: false }, 403, "email-not-verified"],
      [{ email: "not-an-email", email_verified: true }, 403, "email-not-verified"],
      [{ aud: "other-client" }, 401, "invalid-id-token"],
      [{ iss: "https://evil.example" }, 401, "invalid-id-token"],
      [{ exp: nowSec - 10 }, 401, "invalid-id-token"]
    ];
    for (const [over, status, error] of googleBadCases) {
      rowsBefore = db.rows.size;
      oauthMock.googleIdToken = googleTokenWith(over);
      res = await callbackCall("google", { state: gState, code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${gCookie}` });
      assert.equal(res.status, 302, JSON.stringify(over));
      assert.equal(cbError(res), error, JSON.stringify(over));
      assert.equal(hasClearedOAuthCookie(res), true, JSON.stringify(over));
      assert.equal(db.rows.size, rowsBefore, JSON.stringify(over));
    }
    // 別の鍵で署名（JWKS に無い鍵と同名の kid）→ 401 invalid-id-token
    oauthMock.googleIdToken = signFirebase({
      iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
      sub: "google-sub-1", email: "sakuei@example.com", email_verified: true, nonce: gNonce
    }, { kid: "google-kid-1", key: wrongFbPair.privateKey });
    res = await callbackCall("google", { state: gState, code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${gCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-id-token");

    // Phase 6 PR 6-16-B: auth_identities に無い subject でも、Google のメール確認済みプロフィールは初回の SK Hub Account を作ってセッションを出す
    //   （以前は 403 not-linked。詳しい確認はこのあとの「Phase 6 PR 6-16-B」の節）
    gr = await startCall("google");
    glue = new URL(gr.headers.get("location"));
    oauthMock.googleIdToken = signFirebase({
      iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
      sub: "google-sub-unknown", email: "new@example.com", email_verified: true, nonce: glue.searchParams.get("nonce")
    }, { kid: "google-kid-1" });
    rowsBefore = db.rows.size;
    res = await callbackCall("google", { state: glue.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
    assert.equal(res.status, 302);
    assert.equal(hasClearedOAuthCookie(res), true);
    assert.equal(db.rows.size, rowsBefore + 1);
    const newGoogleRow = db.identities.get("google:google-sub-unknown");
    assert.ok(newGoogleRow);
    assert.match(newGoogleRow.account_uid, /^sk_[A-Za-z0-9_-]{22}$/);
    assert.equal(newGoogleRow.email, "new@example.com");
    assert.equal(sessionRowsOf(newGoogleRow.account_uid).length, 1);
    assert.equal(sessionRowsOf("google-sub-unknown").length, 0);

    // トークン交換の障害 → 502 upstream
    oauthMock.googleTokenStatus = 500;
    res = await callbackCall("google", { state: glue.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "upstream");
    oauthMock.googleTokenStatus = 200;

    // プロバイダの未設定（client_id / client_secret なし）・DB・署名鍵なしは 503 not-configured
    const noGoogleEnv = { ...wEnv, GOOGLE_OAUTH_CLIENT_ID: "" };
    gr = await startCall("google", { env: noGoogleEnv });
    assert.equal(gr.status, 503);
    assert.equal((await gr.json()).error, "not-configured");
    res = await callbackCall("google", { state: gState, code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${gCookie}`, env: noGoogleEnv });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "not-configured");
    assert.equal((await startCall("google", { env: { ...wEnv, GOOGLE_OAUTH_CLIENT_SECRET: "" } })).status, 503);
    assert.equal((await startCall("github", { env: { ...wEnv, GITHUB_OAUTH_CLIENT_SECRET: "" } })).status, 503);
    assert.equal((await startCall("google", { env: { ...wEnv, DB: null } })).status, 503);
    assert.equal((await startCall("google", { env: { ...wEnv, AUTH_SIGNING_JWK: "" } })).status, 503);
    assert.equal((await callbackCall("google", { state: gState, code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${gCookie}`, env: { ...wEnv, DB: null } })).status, 302);

    // 知らないプロバイダ・メソッド・プリフライト
    assert.equal((await call("/auth/twitter/start", { method: "GET" })).status, 404);
    assert.equal((await call("/auth/google/start", { method: "POST" })).status, 405);
    assert.equal((await call("/auth/google/callback", { method: "POST" })).status, 405);
    const pre = await call("/auth/google/start", { method: "OPTIONS", origin: O1 });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), O1);

    // ===== GitHub =====
    db.identities.set("github:1234567", {
      provider: "github", subject: "1234567", account_uid: "uid-github-acct-1", email: "old-gh@example.com", created_at: 222, updated_at: 222
    });
    oauthMock.githubTokenCalls = 0;
    oauthMock.githubEmails = [
      { email: "other@example.com", primary: false, verified: true },
      { email: "GhUser@Example.com", primary: true, verified: true }
    ];
    gr = await startCall("github");
    assert.equal(gr.status, 302);
    let ghUrl = new URL(gr.headers.get("location"));
    assert.equal(ghUrl.origin + ghUrl.pathname, "https://github.com/login/oauth/authorize");
    assert.equal(ghUrl.searchParams.get("client_id"), wEnv.GITHUB_OAUTH_CLIENT_ID);
    assert.equal(ghUrl.searchParams.get("redirect_uri"), "https://auth.sk-hub.jp/auth/github/callback");
    assert.equal(ghUrl.searchParams.get("response_type"), "code");
    assert.equal(ghUrl.searchParams.get("scope"), "read:user user:email");
    const ghState = ghUrl.searchParams.get("state");
    const ghChallenge = ghUrl.searchParams.get("code_challenge");
    assert.match(ghState, /^[A-Za-z0-9_-]{43}$/);
    assert.match(ghChallenge, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(ghUrl.searchParams.get("code_challenge_method"), "S256"); // GitHub も PKCE S256
    assert.equal(ghUrl.searchParams.get("nonce"), null);
    assert.equal(ghUrl.toString().includes(wEnv.GITHUB_OAUTH_CLIENT_SECRET), false);
    const ghCookie = oauthCookieValueOf(gr);
    assert.match(setCookies(gr).find((c) => c.startsWith("__Host-sk_auth_oauth=")), /Max-Age=600$/);

    // callback（正常系）: /user の数値 id と /user/emails の primary & verified のメール
    res = await callbackCall("github", { state: ghState, code: "github-auth-code", cookie: `__Host-sk_auth_oauth=${ghCookie}` });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "https://account.sk-hub.jp/");
    assert.equal(hasClearedOAuthCookie(res), true);
    assert.equal(await res.text(), "");
    assert.equal(oauthMock.githubTokenCalls, 1);
    const ghp = oauthMock.lastGithubParams;
    assert.equal(ghp.get("grant_type"), "authorization_code");
    assert.equal(ghp.get("client_id"), wEnv.GITHUB_OAUTH_CLIENT_ID);
    assert.equal(ghp.get("client_secret"), wEnv.GITHUB_OAUTH_CLIENT_SECRET);
    assert.equal(ghp.get("redirect_uri"), "https://auth.sk-hub.jp/auth/github/callback");
    assert.equal(b64url(crypto.createHash("sha256").update(ghp.get("code_verifier")).digest()), ghChallenge);
    const ghSessions = sessionRowsOf("uid-github-acct-1");
    assert.equal(ghSessions.length, 1);
    assert.equal(ghSessions[0].provider, "github");
    assert.equal(ghSessions[0].email, "ghuser@example.com");
    assert.equal(ghSessions[0].email_verified, 1);
    assert.equal(db.identities.get("github:1234567").email, "ghuser@example.com");
    // GitHub は name が無ければ login を display_name に使う（avatar_url も無いので photo_url は空）
    assert.equal(db.identities.get("github:1234567").display_name, "sk-test");
    assert.equal(db.identities.get("github:1234567").photo_url, "");
    const ghRt = cookieValueOf(res);
    rr = await call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${ghRt}` });
    assert.equal(rr.status, 200);
    const ghAcc = b64urlJson((await rr.json()).access_token.split(".")[1]);
    assert.equal(ghAcc.sub, "uid-github-acct-1");
    assert.equal(ghAcc.login_provider, "github");
    assert.equal(ghAcc.google, undefined); // 招待制（Google 限定）は通らない
    assert.equal(ghAcc.sso, true);
    assert.equal(ghAcc.email, "ghuser@example.com");

    // GitHub: state 不一致
    res = await callbackCall("github", { state: flipFirst(ghState), code: "github-auth-code", cookie: `__Host-sk_auth_oauth=${ghCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-state");

    // GitHub: primary かつ verified のメールが無い → 403 email-not-verified
    oauthMock.githubEmails = [{ email: "unverified@example.com", primary: true, verified: false }];
    rowsBefore = db.rows.size;
    res = await callbackCall("github", { state: ghState, code: "github-auth-code", cookie: `__Host-sk_auth_oauth=${ghCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "email-not-verified");
    assert.equal(db.rows.size, rowsBefore);
    oauthMock.githubEmails = [
      { email: "other@example.com", primary: false, verified: true },
      { email: "ghuser@example.com", primary: true, verified: true }
    ];

    // GitHub: /user/emails が失敗 → 502 upstream／/user が失敗 → 502 upstream
    oauthMock.githubEmailsStatus = 500;
    res = await callbackCall("github", { state: ghState, code: "github-auth-code", cookie: `__Host-sk_auth_oauth=${ghCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "upstream");
    oauthMock.githubEmailsStatus = 200;
    oauthMock.githubUserStatus = 500;
    res = await callbackCall("github", { state: ghState, code: "github-auth-code", cookie: `__Host-sk_auth_oauth=${ghCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "upstream");
    oauthMock.githubUserStatus = 200;

    // GitHub: 認可コードが違う（プロバイダがエラーを返す）→ 502 upstream
    res = await callbackCall("github", { state: ghState, code: "wrong-code", cookie: `__Host-sk_auth_oauth=${ghCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "upstream");

    // ===== Microsoft =====
    // 未設定（Azure アプリ登録待ち）は 503 not-configured
    gr = await startCall("microsoft");
    assert.equal(gr.status, 503);
    assert.equal((await gr.json()).error, "not-configured");
    res = await callbackCall("microsoft", { state: "x", code: "c", cookie: "__Host-sk_auth_oauth=x", env: wEnv });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "not-configured");
    assert.equal(oauthMock.microsoftTokenCalls, 0);

    // 設定済み（テスト用 env。実物の Azure 登録はまだ）
    const msEnv = { ...wEnv, MICROSOFT_OAUTH_CLIENT_ID: "ms-client-id", MICROSOFT_OAUTH_CLIENT_SECRET: "ms-client-secret-FOR-TEST" };
    const msTid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const msOid = "11111111-2222-3333-4444-555555555555";
    db.identities.set(`microsoft:${msOid}`, {
      provider: "microsoft", subject: msOid, account_uid: "uid-ms-acct-1", email: "", created_at: 333, updated_at: 333
    });
    oauthMock.microsoftTokenCalls = 0;
    gr = await startCall("microsoft", { env: msEnv });
    assert.equal(gr.status, 302);
    let msUrl = new URL(gr.headers.get("location"));
    assert.equal(msUrl.origin + msUrl.pathname, "https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
    assert.equal(msUrl.searchParams.get("client_id"), "ms-client-id");
    assert.equal(msUrl.searchParams.get("redirect_uri"), "https://auth.sk-hub.jp/auth/microsoft/callback");
    assert.equal(msUrl.searchParams.get("response_type"), "code");
    assert.equal(msUrl.searchParams.get("response_mode"), "query");
    assert.equal(msUrl.searchParams.get("scope"), "openid email profile");
    assert.equal(msUrl.searchParams.get("code_challenge_method"), "S256");
    assert.equal(msUrl.searchParams.get("prompt"), "select_account");
    const msState = msUrl.searchParams.get("state");
    const msNonce = msUrl.searchParams.get("nonce");
    const msChallenge = msUrl.searchParams.get("code_challenge");
    assert.match(msState, /^[A-Za-z0-9_-]{43}$/);
    assert.match(msNonce, /^[A-Za-z0-9_-]{43}$/);
    assert.match(msChallenge, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(msUrl.toString().includes("ms-client-secret-FOR-TEST"), false);
    const msCookie = oauthCookieValueOf(gr);
    assert.match(setCookies(gr).find((c) => c.startsWith("__Host-sk_auth_oauth=")), /Max-Age=600$/);

    const msTokenWith = (over = {}) => signFirebase({
      iss: `https://login.microsoftonline.com/${msTid}/v2.0`, aud: "ms-client-id", iat: nowSec, exp: nowSec + 3600,
      sub: "ms-sub-pairwise", oid: msOid, tid: msTid, nonce: msNonce,
      email: "MsUser@Example.com", preferred_username: "msuser@example.com", xms_edov: true, name: "MS User", ...over
    }, { kid: "ms-kid-1" });

    // callback（正常系）: oid で auth_identities を引き、account_uid でセッション
    oauthMock.microsoftIdToken = msTokenWith();
    res = await callbackCall("microsoft", { state: msState, code: "microsoft-auth-code", cookie: `__Host-sk_auth_oauth=${msCookie}`, env: msEnv });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "https://account.sk-hub.jp/");
    assert.equal(hasClearedOAuthCookie(res), true);
    assert.equal(await res.text(), "");
    assert.equal(oauthMock.microsoftTokenCalls, 1);
    // 表示用の名前は id_token の name。アイコンは id_token に無いので空
    assert.equal(db.identities.get(`microsoft:${msOid}`).display_name, "MS User");
    assert.equal(db.identities.get(`microsoft:${msOid}`).photo_url, "");
    const msp = oauthMock.lastMicrosoftParams;
    assert.equal(msp.get("grant_type"), "authorization_code");
    assert.equal(msp.get("client_id"), "ms-client-id");
    assert.equal(msp.get("client_secret"), "ms-client-secret-FOR-TEST");
    assert.equal(msp.get("redirect_uri"), "https://auth.sk-hub.jp/auth/microsoft/callback");
    assert.equal(msp.get("scope"), "openid email profile"); // Entra ID v2.0 のトークン端点は scope が必要
    assert.equal(b64url(crypto.createHash("sha256").update(msp.get("code_verifier")).digest()), msChallenge);
    const msSessions = sessionRowsOf("uid-ms-acct-1");
    assert.equal(msSessions.length, 1);
    assert.equal(msSessions[0].provider, "microsoft");
    assert.equal(msSessions[0].email, "msuser@example.com");
    assert.equal(msSessions[0].email_verified, 1);
    assert.equal(db.identities.get(`microsoft:${msOid}`).email, "msuser@example.com");
    const msRt = cookieValueOf(res);
    rr = await call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${msRt}` });
    assert.equal(rr.status, 200);
    const msAcc = b64urlJson((await rr.json()).access_token.split(".")[1]);
    assert.equal(msAcc.sub, "uid-ms-acct-1");
    assert.equal(msAcc.login_provider, "microsoft");
    assert.equal(msAcc.google, undefined);
    assert.equal(msAcc.sso, true);
    assert.equal(msAcc.email, "msuser@example.com");

    // Microsoft: メール確認なし（xms_edov なし）→ 403 email-not-verified／nonce 違い → 400 invalid-nonce／
    //   iss（tid）違い・aud 違い・期限切れ → 401 invalid-id-token
    const msBadCases = [
      [{ xms_edov: false }, 403, "email-not-verified"],
      [{ xms_edov: undefined }, 403, "email-not-verified"],
      [{ email: "", preferred_username: "not-an-email" }, 403, "email-not-verified"],
      [{ nonce: "another-nonce-" + "x".repeat(30) }, 400, "invalid-nonce"],
      [{ iss: "https://login.microsoftonline.com/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/v2.0" }, 401, "invalid-id-token"],
      [{ aud: "other-client" }, 401, "invalid-id-token"],
      [{ exp: nowSec - 10 }, 401, "invalid-id-token"]
    ];
    for (const [over, status, error] of msBadCases) {
      rowsBefore = db.rows.size;
      oauthMock.microsoftIdToken = msTokenWith(over);
      res = await callbackCall("microsoft", { state: msState, code: "microsoft-auth-code", cookie: `__Host-sk_auth_oauth=${msCookie}`, env: msEnv });
      assert.equal(res.status, 302, JSON.stringify(over));
      assert.equal(cbError(res), error, JSON.stringify(over));
      assert.equal(hasClearedOAuthCookie(res), true, JSON.stringify(over));
      assert.equal(db.rows.size, rowsBefore, JSON.stringify(over));
    }

    // Microsoft: preferred_username がメール形式なら email が無くても使える（xms_edov が true のとき）
    oauthMock.microsoftIdToken = msTokenWith({ email: undefined, preferred_username: "MsUser@Example.com" });
    res = await callbackCall("microsoft", { state: msState, code: "microsoft-auth-code", cookie: `__Host-sk_auth_oauth=${msCookie}`, env: msEnv });
    assert.equal(res.status, 302);

    // Microsoft: テナントを GUID に固定して、別テナントの tid の id_token は拒否
    const msFixedTenantEnv = { ...msEnv, MICROSOFT_OAUTH_TENANT: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" };
    gr = await startCall("microsoft", { env: msFixedTenantEnv });
    assert.equal(gr.status, 302);
    msUrl = new URL(gr.headers.get("location"));
    assert.equal(msUrl.origin + msUrl.pathname, "https://login.microsoftonline.com/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/oauth2/v2.0/authorize");
    oauthMock.microsoftIdToken = msTokenWith({ nonce: msUrl.searchParams.get("nonce") });
    rowsBefore = db.rows.size;
    res = await callbackCall("microsoft", { state: msUrl.searchParams.get("state"), code: "microsoft-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}`, env: msFixedTenantEnv });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-id-token");
    assert.equal(db.rows.size, rowsBefore);

    // ===== LINE（Phase 6 PR 6-12-B） =====
    // LINE のユーザー ID（sub）は U + 32 hex。Web ログインの id_token は HS256（チャネルシークレットで HMAC-SHA-256・kid なし）
    const lineSub = "U" + "0123456789abcdef0123456789abcdef";
    db.identities.set(`line:${lineSub}`, {
      provider: "line", subject: lineSub, account_uid: "uid-line-acct-1", email: "", created_at: 444, updated_at: 444
    });
    oauthMock.lineTokenCalls = 0;
    gr = await startCall("line");
    assert.equal(gr.status, 302);
    assert.equal(gr.headers.get("cache-control"), "no-store");
    const lineUrl = new URL(gr.headers.get("location"));
    assert.equal(lineUrl.origin + lineUrl.pathname, "https://access.line.me/oauth2/v2.1/authorize");
    assert.equal(lineUrl.searchParams.get("client_id"), wEnv.LINE_LOGIN_CHANNEL_ID);
    assert.equal(lineUrl.searchParams.get("redirect_uri"), "https://auth.sk-hub.jp/auth/line/callback");
    assert.equal(lineUrl.searchParams.get("response_type"), "code");
    assert.equal(lineUrl.searchParams.get("scope"), "openid profile");
    assert.equal(lineUrl.searchParams.get("code_challenge_method"), "S256");
    assert.equal(lineUrl.searchParams.get("prompt"), null);
    const lineState = lineUrl.searchParams.get("state");
    const lineNonce = lineUrl.searchParams.get("nonce");
    const lineChallenge = lineUrl.searchParams.get("code_challenge");
    assert.match(lineState, /^[A-Za-z0-9_-]{43}$/);
    assert.match(lineNonce, /^[A-Za-z0-9_-]{43}$/);
    assert.match(lineChallenge, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(lineUrl.toString().includes(wEnv.LINE_LOGIN_CHANNEL_SECRET), false, "client_secret は認可 URL に出さない");
    const lineCookie = oauthCookieValueOf(gr);
    assert.match(setCookies(gr).find((c) => c.startsWith("__Host-sk_auth_oauth=")), /^__Host-sk_auth_oauth=[^;]+; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=600$/);
    const linePlain = await verifyOAuthState(wEnv, lineCookie);
    assert.equal(linePlain.p, "line");
    assert.equal(linePlain.s, lineState);
    assert.equal(linePlain.n, lineNonce);
    assert.equal(linePlain.r, DEFAULT_OAUTH_RETURN_TO);

    // callback（正常系・HS256）: code 交換（PKCE verifier 付き）→ id_token 検証 → auth_identities の account_uid でセッション → 302
    const lineTokenWith = (over = {}, secret = wEnv.LINE_LOGIN_CHANNEL_SECRET) => signHs256({
      iss: "https://access.line.me", aud: wEnv.LINE_LOGIN_CHANNEL_ID, iat: nowSec, exp: nowSec + 3600,
      sub: lineSub, nonce: lineNonce, name: "LINE User", picture: "https://profile.line-scdn.net/test", ...over
    }, secret);
    oauthMock.lineIdToken = lineTokenWith();
    res = await callbackCall("line", { state: lineState, code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${lineCookie}` });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "https://account.sk-hub.jp/");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(await res.text(), "", "callback の本文にトークンを出さない");
    assert.equal(hasClearedOAuthCookie(res), true, "state Cookie は即削除");
    assert.equal(oauthMock.lineTokenCalls, 1);
    const lp = oauthMock.lastLineParams;
    assert.equal(lp.get("grant_type"), "authorization_code");
    assert.equal(lp.get("client_id"), wEnv.LINE_LOGIN_CHANNEL_ID);
    assert.equal(lp.get("client_secret"), wEnv.LINE_LOGIN_CHANNEL_SECRET);
    assert.equal(lp.get("redirect_uri"), "https://auth.sk-hub.jp/auth/line/callback");
    assert.equal(b64url(crypto.createHash("sha256").update(lp.get("code_verifier")).digest()), lineChallenge);
    const lineSessions = sessionRowsOf("uid-line-acct-1");
    assert.equal(lineSessions.length, 1);
    assert.equal(lineSessions[0].provider, "line");
    assert.equal(lineSessions[0].email, ""); // LINE はメールを取らない
    assert.equal(lineSessions[0].email_verified, 0);
    assert.equal(db.identities.get(`line:${lineSub}`).email, ""); // auth_identities のメールは空のまま
    // 表示用の名前・アイコンは id_token の name / picture（https なのでそのまま）
    assert.equal(db.identities.get(`line:${lineSub}`).display_name, "LINE User");
    assert.equal(db.identities.get(`line:${lineSub}`).photo_url, "https://profile.line-scdn.net/test");
    const lineRt = cookieValueOf(res);
    assert.equal(isRefreshTokenFormat(lineRt), true);
    rr = await call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${lineRt}` });
    assert.equal(rr.status, 200);
    const lineAcc = b64urlJson((await rr.json()).access_token.split(".")[1]);
    assert.equal(lineAcc.sub, "uid-line-acct-1");
    assert.equal(lineAcc.login_provider, "line");
    assert.equal(lineAcc.skLogin, "line");
    assert.equal(lineAcc.sso, true);
    assert.equal(lineAcc.google, undefined);
    assert.equal(lineAcc.email, "");
    assert.equal(lineAcc.email_verified, false);

    // LINE の LIFF / SDK の id_token は ES256（JWKS https://api.line.me/oauth2/v2.1/certs の EC 鍵で検証）
    gr = await startCall("line");
    const lineUrl2 = new URL(gr.headers.get("location"));
    oauthMock.lineIdToken = signEs256({
      iss: "https://access.line.me", aud: wEnv.LINE_LOGIN_CHANNEL_ID, iat: nowSec, exp: nowSec + 3600,
      sub: lineSub, nonce: lineUrl2.searchParams.get("nonce")
    });
    res = await callbackCall("line", { state: lineUrl2.searchParams.get("state"), code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "https://account.sk-hub.jp/");
    // 別の鍵（JWKS に無い鍵と同名の kid）の ES256 → 401 invalid-id-token
    const otherEcPair = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    gr = await startCall("line");
    const lineUrl3 = new URL(gr.headers.get("location"));
    oauthMock.lineIdToken = signEs256({
      iss: "https://access.line.me", aud: wEnv.LINE_LOGIN_CHANNEL_ID, iat: nowSec, exp: nowSec + 3600,
      sub: lineSub, nonce: lineUrl3.searchParams.get("nonce")
    }, { kid: "line-kid-1", key: otherEcPair.privateKey });
    rowsBefore = db.rows.size;
    res = await callbackCall("line", { state: lineUrl3.searchParams.get("state"), code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-id-token");
    assert.equal(db.rows.size, rowsBefore);

    // LINE: id_token の検証失敗（nonce 違い → 400 invalid-nonce、それ以外は 401 invalid-id-token）。セッションは作らず Cookie は削除
    const lineBadCases = [
      [{ nonce: "another-nonce-" + "x".repeat(30) }, 400, "invalid-nonce"],
      [{ aud: "other-channel" }, 401, "invalid-id-token"],
      [{ iss: "https://evil.example" }, 401, "invalid-id-token"],
      [{ exp: nowSec - 10 }, 401, "invalid-id-token"],
      [{ sub: "" }, 401, "invalid-id-token"],
      [{ sub: undefined }, 401, "invalid-id-token"]
    ];
    for (const [over, status, error] of lineBadCases) {
      rowsBefore = db.rows.size;
      oauthMock.lineIdToken = lineTokenWith(over);
      res = await callbackCall("line", { state: lineState, code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${lineCookie}` });
      assert.equal(res.status, 302, "line " + JSON.stringify(over));
      assert.equal(cbError(res), error, "line " + JSON.stringify(over));
      assert.equal(hasClearedOAuthCookie(res), true, "line " + JSON.stringify(over));
      assert.equal(db.rows.size, rowsBefore, "line " + JSON.stringify(over));
    }
    // 署名違い: 別の秘密での HS256／alg none／alg に RS256 を名乗る HS256 → 401 invalid-id-token
    oauthMock.lineIdToken = lineTokenWith({}, "another-secret-" + "x".repeat(20));
    res = await callbackCall("line", { state: lineState, code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${lineCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-id-token");
    const lineHead = b64u(JSON.stringify({ typ: "JWT", alg: "none" }));
    const lineBody = b64u(JSON.stringify({ iss: "https://access.line.me", aud: wEnv.LINE_LOGIN_CHANNEL_ID, exp: nowSec + 3600, sub: lineSub, nonce: lineNonce }));
    oauthMock.lineIdToken = `${lineHead}.${lineBody}.`;
    res = await callbackCall("line", { state: lineState, code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${lineCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-id-token");
    const fakeRsHead = b64u(JSON.stringify({ typ: "JWT", alg: "RS256", kid: "line-kid-1" }));
    const fakeRsSig = crypto.createHmac("sha256", wEnv.LINE_LOGIN_CHANNEL_SECRET).update(`${fakeRsHead}.${lineBody}`).digest();
    oauthMock.lineIdToken = `${fakeRsHead}.${lineBody}.${b64u(fakeRsSig)}`;
    res = await callbackCall("line", { state: lineState, code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${lineCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-id-token");

    // LINE: state 不一致・改ざん・別プロバイダの Cookie → 400 invalid-state（トークン交換もしない）
    rowsBefore = db.rows.size;
    let lineCallsBefore = oauthMock.lineTokenCalls;
    res = await callbackCall("line", { state: flipFirst(lineState), code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${lineCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-state");
    assert.equal(hasClearedOAuthCookie(res), true);
    assert.equal(oauthMock.lineTokenCalls, lineCallsBefore);
    assert.equal(db.rows.size, rowsBefore);
    res = await callbackCall("line", { state: lineState, code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${tamperCookie(lineCookie)}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-state");
    res = await callbackCall("line", { state: lineState, code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${ghCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-state");

    // LINE: auth_identities に無い subject → 403 not-linked（自動で作らない）
    const lineSubUnknown = "U" + "f".repeat(32);
    gr = await startCall("line");
    const lineUrl4 = new URL(gr.headers.get("location"));
    oauthMock.lineIdToken = signHs256({
      iss: "https://access.line.me", aud: wEnv.LINE_LOGIN_CHANNEL_ID, iat: nowSec, exp: nowSec + 3600,
      sub: lineSubUnknown, nonce: lineUrl4.searchParams.get("nonce")
    }, wEnv.LINE_LOGIN_CHANNEL_SECRET);
    rowsBefore = db.rows.size;
    res = await callbackCall("line", { state: lineUrl4.searchParams.get("state"), code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "not-linked");
    assert.equal(cbProvider(res), "line");
    assert.equal(hasClearedOAuthCookie(res), true);
    assert.equal(db.rows.size, rowsBefore);

    // LINE: 無効化（disabled）されたアカウント（Phase 6 PR 6-15: hub_identities.status = disabled）→ 403 disabled（セッションを作らない）
    fsDocs.set("hub_identities/uid-line-acct-1", fsFields({ accountUid: "uid-line-acct-1", status: "disabled" }));
    gr = await startCall("line");
    const lineUrl5 = new URL(gr.headers.get("location"));
    oauthMock.lineIdToken = signHs256({
      iss: "https://access.line.me", aud: wEnv.LINE_LOGIN_CHANNEL_ID, iat: nowSec, exp: nowSec + 3600,
      sub: lineSub, nonce: lineUrl5.searchParams.get("nonce")
    }, wEnv.LINE_LOGIN_CHANNEL_SECRET);
    rowsBefore = db.rows.size;
    res = await callbackCall("line", { state: lineUrl5.searchParams.get("state"), code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "disabled");
    assert.equal(db.rows.size, rowsBefore);
    fsDocs.delete("hub_identities/uid-line-acct-1");

    // LINE: トークン交換の障害 → 502 upstream／認可コードが違う → 502 upstream
    oauthMock.lineTokenStatus = 500;
    res = await callbackCall("line", { state: lineUrl5.searchParams.get("state"), code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "upstream");
    oauthMock.lineTokenStatus = 200;
    gr = await startCall("line");
    const lineUrl6 = new URL(gr.headers.get("location"));
    oauthMock.lineIdToken = signHs256({
      iss: "https://access.line.me", aud: wEnv.LINE_LOGIN_CHANNEL_ID, iat: nowSec, exp: nowSec + 3600,
      sub: lineSub, nonce: lineUrl6.searchParams.get("nonce")
    }, wEnv.LINE_LOGIN_CHANNEL_SECRET);
    res = await callbackCall("line", { state: lineUrl6.searchParams.get("state"), code: "wrong-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "upstream");

    // LINE: secret 未設定は fail-closed（start・callback とも 503 not-configured。認可 URL も Cookie も出さない）
    const noLineSecretEnv = { ...wEnv, LINE_LOGIN_CHANNEL_SECRET: "" };
    rowsBefore = db.rows.size;
    lineCallsBefore = oauthMock.lineTokenCalls;
    gr = await startCall("line", { env: noLineSecretEnv });
    assert.equal(gr.status, 503);
    assert.equal((await gr.json()).error, "not-configured");
    assert.equal(setCookies(gr).some((c) => c.startsWith("__Host-sk_auth_oauth=")), false);
    assert.equal(gr.headers.get("location"), null);
    res = await callbackCall("line", { state: lineState, code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${lineCookie}`, env: noLineSecretEnv });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "not-configured");
    assert.equal(oauthMock.lineTokenCalls, lineCallsBefore);
    assert.equal(db.rows.size, rowsBefore);
    assert.equal((await startCall("line", { env: { ...wEnv, LINE_LOGIN_CHANNEL_ID: "" } })).status, 503);
    assert.equal((await startCall("line", { env: { ...wEnv, DB: null } })).status, 503);
    assert.equal((await startCall("line", { env: { ...wEnv, AUTH_SIGNING_JWK: "" } })).status, 503);
    assert.equal((await callbackCall("line", { state: lineState, code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${lineCookie}`, env: { ...wEnv, DB: null } })).status, 302);

    // ===== Kakao（Phase 6 PR 6-12-B） =====
    // Kakao の sub は会員番号（数字）。id_token は RS256（JWKS https://kauth.kakao.com/.well-known/jwks.json）
    const kakaoSub = "1234567890";
    db.identities.set(`kakao:${kakaoSub}`, {
      provider: "kakao", subject: kakaoSub, account_uid: "uid-kakao-acct-1", email: "", created_at: 555, updated_at: 555
    });
    oauthMock.kakaoTokenCalls = 0;
    gr = await startCall("kakao");
    assert.equal(gr.status, 302);
    assert.equal(gr.headers.get("cache-control"), "no-store");
    const kakaoUrl = new URL(gr.headers.get("location"));
    assert.equal(kakaoUrl.origin + kakaoUrl.pathname, "https://kauth.kakao.com/oauth/authorize");
    assert.equal(kakaoUrl.searchParams.get("client_id"), wEnv.KAKAO_REST_API_KEY);
    assert.equal(kakaoUrl.searchParams.get("redirect_uri"), "https://auth.sk-hub.jp/auth/kakao/callback");
    assert.equal(kakaoUrl.searchParams.get("response_type"), "code");
    assert.equal(kakaoUrl.searchParams.get("scope"), "openid profile_nickname profile_image");
    assert.equal(kakaoUrl.searchParams.get("code_challenge_method"), "S256");
    assert.equal(kakaoUrl.searchParams.get("prompt"), null);
    const kakaoState = kakaoUrl.searchParams.get("state");
    const kakaoNonce = kakaoUrl.searchParams.get("nonce");
    const kakaoChallenge = kakaoUrl.searchParams.get("code_challenge");
    assert.match(kakaoState, /^[A-Za-z0-9_-]{43}$/);
    assert.match(kakaoNonce, /^[A-Za-z0-9_-]{43}$/);
    assert.match(kakaoChallenge, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(kakaoUrl.toString().includes(wEnv.KAKAO_CLIENT_SECRET), false, "client_secret は認可 URL に出さない");
    const kakaoCookie = oauthCookieValueOf(gr);
    assert.match(setCookies(gr).find((c) => c.startsWith("__Host-sk_auth_oauth=")), /^__Host-sk_auth_oauth=[^;]+; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=600$/);
    const kakaoPlain = await verifyOAuthState(wEnv, kakaoCookie);
    assert.equal(kakaoPlain.p, "kakao");
    assert.equal(kakaoPlain.s, kakaoState);
    assert.equal(kakaoPlain.n, kakaoNonce);

    // callback（正常系）: code 交換（client_secret_post・PKCE verifier 付き）→ RS256 の id_token 検証 → account_uid でセッション → 302
    const kakaoTokenWith = (over = {}, opts = { kid: "kakao-kid-1" }) => signFirebase({
      iss: "https://kauth.kakao.com", aud: wEnv.KAKAO_REST_API_KEY, iat: nowSec, exp: nowSec + 3600,
      sub: kakaoSub, nonce: kakaoNonce, nickname: "Kakao User", picture: "https://k.kakaocdn.net/test", ...over
    }, opts);
    oauthMock.kakaoIdToken = kakaoTokenWith();
    res = await callbackCall("kakao", { state: kakaoState, code: "kakao-auth-code", cookie: `__Host-sk_auth_oauth=${kakaoCookie}` });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "https://account.sk-hub.jp/");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(await res.text(), "", "callback の本文にトークンを出さない");
    assert.equal(hasClearedOAuthCookie(res), true, "state Cookie は即削除");
    assert.equal(oauthMock.kakaoTokenCalls, 1);
    const kp = oauthMock.lastKakaoParams;
    assert.equal(kp.get("grant_type"), "authorization_code");
    assert.equal(kp.get("client_id"), wEnv.KAKAO_REST_API_KEY);
    assert.equal(kp.get("client_secret"), wEnv.KAKAO_CLIENT_SECRET);
    assert.equal(kp.get("redirect_uri"), "https://auth.sk-hub.jp/auth/kakao/callback");
    assert.equal(b64url(crypto.createHash("sha256").update(kp.get("code_verifier")).digest()), kakaoChallenge);
    const kakaoSessions = sessionRowsOf("uid-kakao-acct-1");
    assert.equal(kakaoSessions.length, 1);
    assert.equal(kakaoSessions[0].provider, "kakao");
    assert.equal(kakaoSessions[0].email, ""); // Kakao もメールを取らない
    assert.equal(kakaoSessions[0].email_verified, 0);
    assert.equal(db.identities.get(`kakao:${kakaoSub}`).email, "");
    // 表示用の名前・アイコンは id_token の nickname / picture
    assert.equal(db.identities.get(`kakao:${kakaoSub}`).display_name, "Kakao User");
    assert.equal(db.identities.get(`kakao:${kakaoSub}`).photo_url, "https://k.kakaocdn.net/test");
    const kakaoRt = cookieValueOf(res);
    assert.equal(isRefreshTokenFormat(kakaoRt), true);
    rr = await call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${kakaoRt}` });
    assert.equal(rr.status, 200);
    const kakaoAcc = b64urlJson((await rr.json()).access_token.split(".")[1]);
    assert.equal(kakaoAcc.sub, "uid-kakao-acct-1");
    assert.equal(kakaoAcc.login_provider, "kakao");
    assert.equal(kakaoAcc.skLogin, "kakao");
    assert.equal(kakaoAcc.sso, true);
    assert.equal(kakaoAcc.google, undefined);
    assert.equal(kakaoAcc.email, "");
    assert.equal(kakaoAcc.email_verified, false);

    // Kakao: id_token の検証失敗（nonce 違い → 400 invalid-nonce、それ以外は 401 invalid-id-token）
    const kakaoBadCases = [
      [{ nonce: "another-nonce-" + "x".repeat(30) }, 400, "invalid-nonce"],
      [{ aud: "other-app-key" }, 401, "invalid-id-token"],
      [{ iss: "https://evil.example" }, 401, "invalid-id-token"],
      [{ exp: nowSec - 10 }, 401, "invalid-id-token"],
      [{ sub: "" }, 401, "invalid-id-token"],
      [{ sub: undefined }, 401, "invalid-id-token"]
    ];
    for (const [over, status, error] of kakaoBadCases) {
      rowsBefore = db.rows.size;
      oauthMock.kakaoIdToken = kakaoTokenWith(over);
      res = await callbackCall("kakao", { state: kakaoState, code: "kakao-auth-code", cookie: `__Host-sk_auth_oauth=${kakaoCookie}` });
      assert.equal(res.status, 302, "kakao " + JSON.stringify(over));
      assert.equal(cbError(res), error, "kakao " + JSON.stringify(over));
      assert.equal(hasClearedOAuthCookie(res), true, "kakao " + JSON.stringify(over));
      assert.equal(db.rows.size, rowsBefore, "kakao " + JSON.stringify(over));
    }
    // Kakao: 別の鍵で署名（JWKS に無い鍵と同名の kid）→ 401 invalid-id-token／alg none → 401
    oauthMock.kakaoIdToken = kakaoTokenWith({}, { kid: "kakao-kid-1", key: wrongFbPair.privateKey });
    res = await callbackCall("kakao", { state: kakaoState, code: "kakao-auth-code", cookie: `__Host-sk_auth_oauth=${kakaoCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-id-token");
    const kakaoHead = b64u(JSON.stringify({ typ: "JWT", alg: "none" }));
    const kakaoBody = b64u(JSON.stringify({ iss: "https://kauth.kakao.com", aud: wEnv.KAKAO_REST_API_KEY, exp: nowSec + 3600, sub: kakaoSub, nonce: kakaoNonce }));
    oauthMock.kakaoIdToken = `${kakaoHead}.${kakaoBody}.`;
    res = await callbackCall("kakao", { state: kakaoState, code: "kakao-auth-code", cookie: `__Host-sk_auth_oauth=${kakaoCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-id-token");

    // Kakao: state 不一致・改ざん・別プロバイダの Cookie → 400 invalid-state（トークン交換もしない）
    rowsBefore = db.rows.size;
    let kakaoCallsBefore = oauthMock.kakaoTokenCalls;
    res = await callbackCall("kakao", { state: flipFirst(kakaoState), code: "kakao-auth-code", cookie: `__Host-sk_auth_oauth=${kakaoCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-state");
    assert.equal(hasClearedOAuthCookie(res), true);
    assert.equal(oauthMock.kakaoTokenCalls, kakaoCallsBefore);
    assert.equal(db.rows.size, rowsBefore);
    res = await callbackCall("kakao", { state: kakaoState, code: "kakao-auth-code", cookie: `__Host-sk_auth_oauth=${tamperCookie(kakaoCookie)}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-state");
    res = await callbackCall("kakao", { state: kakaoState, code: "kakao-auth-code", cookie: `__Host-sk_auth_oauth=${lineCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "invalid-state");

    // Kakao: auth_identities に無い subject → 403 not-linked（自動で作らない）
    const kakaoSubUnknown = "9999999999";
    gr = await startCall("kakao");
    const kakaoUrl2 = new URL(gr.headers.get("location"));
    oauthMock.kakaoIdToken = kakaoTokenWith({ sub: kakaoSubUnknown, nonce: kakaoUrl2.searchParams.get("nonce") });
    rowsBefore = db.rows.size;
    res = await callbackCall("kakao", { state: kakaoUrl2.searchParams.get("state"), code: "kakao-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "not-linked");
    assert.equal(cbProvider(res), "kakao");
    assert.equal(hasClearedOAuthCookie(res), true);
    assert.equal(db.rows.size, rowsBefore);

    // Kakao: 無効化（disabled）されたアカウント（Phase 6 PR 6-15: hub_identities.status = disabled）→ 403 disabled（セッションを作らない）
    fsDocs.set("hub_identities/uid-kakao-acct-1", fsFields({ accountUid: "uid-kakao-acct-1", status: "disabled" }));
    gr = await startCall("kakao");
    const kakaoUrl3 = new URL(gr.headers.get("location"));
    oauthMock.kakaoIdToken = kakaoTokenWith({ nonce: kakaoUrl3.searchParams.get("nonce") });
    rowsBefore = db.rows.size;
    res = await callbackCall("kakao", { state: kakaoUrl3.searchParams.get("state"), code: "kakao-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "disabled");
    assert.equal(db.rows.size, rowsBefore);
    fsDocs.delete("hub_identities/uid-kakao-acct-1");

    // Kakao: トークン交換の障害 → 502 upstream
    oauthMock.kakaoTokenStatus = 500;
    res = await callbackCall("kakao", { state: kakaoState, code: "kakao-auth-code", cookie: `__Host-sk_auth_oauth=${kakaoCookie}` });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "upstream");
    oauthMock.kakaoTokenStatus = 200;

    // Kakao: secret 未設定は fail-closed（start・callback とも 503 not-configured。認可 URL も Cookie も出さない）
    const noKakaoSecretEnv = { ...wEnv, KAKAO_CLIENT_SECRET: "" };
    rowsBefore = db.rows.size;
    kakaoCallsBefore = oauthMock.kakaoTokenCalls;
    gr = await startCall("kakao", { env: noKakaoSecretEnv });
    assert.equal(gr.status, 503);
    assert.equal((await gr.json()).error, "not-configured");
    assert.equal(setCookies(gr).some((c) => c.startsWith("__Host-sk_auth_oauth=")), false);
    assert.equal(gr.headers.get("location"), null);
    res = await callbackCall("kakao", { state: kakaoState, code: "kakao-auth-code", cookie: `__Host-sk_auth_oauth=${kakaoCookie}`, env: noKakaoSecretEnv });
    assert.equal(res.status, 302);
    assert.equal(cbError(res), "not-configured");
    assert.equal(oauthMock.kakaoTokenCalls, kakaoCallsBefore);
    assert.equal(db.rows.size, rowsBefore);
    assert.equal((await startCall("kakao", { env: { ...wEnv, KAKAO_REST_API_KEY: "" } })).status, 503);
    assert.equal((await startCall("kakao", { env: { ...wEnv, DB: null } })).status, 503);
    assert.equal((await startCall("kakao", { env: { ...wEnv, AUTH_SIGNING_JWK: "" } })).status, 503);
    assert.equal((await callbackCall("kakao", { state: kakaoState, code: "kakao-auth-code", cookie: `__Host-sk_auth_oauth=${kakaoCookie}`, env: { ...wEnv, DB: null } })).status, 302);

    // LINE / Kakao: 秘密値・認可コード・id_token がログとレスポンスに出ない
    const loggedLineKakao = [];
    const origError3 = console.error;
    console.error = (...args) => { loggedLineKakao.push(args.map(String).join(" ")); };
    try {
      oauthMock.lineIdToken = "line-leaky-id-token-SHOULD-NOT-APPEAR";
      res = await callbackCall("line", { state: lineState, code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${lineCookie}` });
      assert.equal(res.status, 302);
      assert.equal(cbError(res), "invalid-id-token");
      let failText = await res.text();
      assert.equal(failText, "", "失敗の応答は本文なし（302 で戻す）");
      const lineFailLoc = res.headers.get("location") || "";
      assert.equal(lineFailLoc.includes("line-leaky-id-token"), false);
      assert.equal(lineFailLoc.includes("line-auth-code"), false);
      assert.equal(lineFailLoc.includes(wEnv.LINE_LOGIN_CHANNEL_SECRET), false);
      oauthMock.kakaoIdToken = "kakao-leaky-id-token-SHOULD-NOT-APPEAR";
      res = await callbackCall("kakao", { state: kakaoState, code: "kakao-auth-code", cookie: `__Host-sk_auth_oauth=${kakaoCookie}` });
      assert.equal(res.status, 302);
      assert.equal(cbError(res), "invalid-id-token");
      failText = await res.text();
      assert.equal(failText, "");
      const kakaoFailLoc = res.headers.get("location") || "";
      assert.equal(kakaoFailLoc.includes("kakao-leaky-id-token"), false);
      assert.equal(kakaoFailLoc.includes("kakao-auth-code"), false);
      assert.equal(kakaoFailLoc.includes(wEnv.KAKAO_CLIENT_SECRET), false);
      // 正常系の応答にもプロバイダのトークン・id_token を出さない
      gr = await startCall("line");
      const luOk = new URL(gr.headers.get("location"));
      oauthMock.lineIdToken = signHs256({
        iss: "https://access.line.me", aud: wEnv.LINE_LOGIN_CHANNEL_ID, iat: nowSec, exp: nowSec + 3600,
        sub: lineSub, nonce: luOk.searchParams.get("nonce")
      }, wEnv.LINE_LOGIN_CHANNEL_SECRET);
      const okLine = await callbackCall("line", { state: luOk.searchParams.get("state"), code: "line-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(okLine.status, 302);
      assert.equal(await okLine.text(), "");
      assert.equal(setCookies(okLine).join("\n").includes("provider-access-token"), false);
      gr = await startCall("kakao");
      const kuOk = new URL(gr.headers.get("location"));
      oauthMock.kakaoIdToken = kakaoTokenWith({ nonce: kuOk.searchParams.get("nonce") });
      const okKakao = await callbackCall("kakao", { state: kuOk.searchParams.get("state"), code: "kakao-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(okKakao.status, 302);
      assert.equal(await okKakao.text(), "");
      assert.equal(setCookies(okKakao).join("\n").includes("provider-access-token"), false);
    } finally {
      console.error = origError3;
    }
    const allLoggedLK = loggedLineKakao.join("\n");
    for (const secret of [
      wEnv.LINE_LOGIN_CHANNEL_SECRET, wEnv.KAKAO_CLIENT_SECRET,
      "line-auth-code", "kakao-auth-code",
      "line-provider-access-token-SECRET", "kakao-provider-access-token-SECRET",
      "line-leaky-id-token", "kakao-leaky-id-token"
    ]) {
      assert.equal(allLoggedLK.includes(secret), false, "log leak: " + secret);
    }
    assert.equal(JSON.stringify(Array.from(db.rows.values())).includes("provider-access-token"), false);

    // ===== Phase 6 PR 6-16-B: Google / GitHub の未登録ユーザーの初回アカウント作成 =====
    //   LINE / Kakao の未登録 → 403 not-linked はこの前の節で確認済み（Microsoft はこの節の最後で確認）
    {
      const googleToken616b = (sub, email, nonce, over = {}) => signFirebase({
        iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
        sub, email, email_verified: true, nonce, ...over
      }, { kid: "google-kid-1" });
      const G_SUB_616B = "google-sub-616b-new";
      const G_MAIL_616B = "First616B@Example.com";
      const G_MAIL_616B_NORM = "first616b@example.com";

      // 1) Google のメール確認済みの未登録プロフィール → 初回の SK Hub Account（sk_… の sk_uid）を作ってセッションを出す
      gr = await startCall("google");
      let u616b = new URL(gr.headers.get("location"));
      oauthMock.googleIdToken = googleToken616b(G_SUB_616B, G_MAIL_616B, u616b.searchParams.get("nonce"));
      let lookupCalls616b = fbLookupCalls;
      let sessions616b = db.rows.size;
      res = await callbackCall("google", { state: u616b.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("location"), "https://account.sk-hub.jp/");
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(hasClearedOAuthCookie(res), true, "state Cookie は即削除");
      assert.equal(await res.text(), "", "callback の本文にトークンを出さない");
      const gRow616b = db.identities.get(`google:${G_SUB_616B}`);
      assert.ok(gRow616b, "auth_identities に 1 行足す");
      assert.match(gRow616b.account_uid, /^sk_[A-Za-z0-9_-]{22}$/);
      assert.equal(gRow616b.email, G_MAIL_616B_NORM);
      assert.equal(gRow616b.created_at, gRow616b.updated_at);
      assert.ok(gRow616b.created_at >= nowSec);
      assert.equal(db.rows.size, sessions616b + 1);
      const gSess616b = sessionRowsOf(gRow616b.account_uid);
      assert.equal(gSess616b.length, 1);
      assert.equal(gSess616b[0].provider, "google");
      assert.equal(gSess616b[0].email, G_MAIL_616B_NORM);
      assert.equal(gSess616b[0].email_verified, 1);
      const gRt616b = cookieValueOf(res);
      assert.equal(isRefreshTokenFormat(gRt616b), true);
      assert.equal(fbLookupCalls, lookupCalls616b, "初回アカウント作成では Firebase の disabled 確認（accounts:lookup）を呼ばない");

      // リフレッシュでアクセストークンが取れる（Firebase にいない sk_… の uid でも disabled にしない・accounts:lookup を呼ばない）
      rr = await call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${gRt616b}` });
      assert.equal(rr.status, 200);
      assert.equal(fbLookupCalls, lookupCalls616b, "新 Auth だけで作った uid は Firebase の disabled 確認を呼ばない");
      const gJb616b = await rr.json();
      const gAcc616b = b64urlJson(gJb616b.access_token.split(".")[1]);
      assert.equal(gAcc616b.sub, gRow616b.account_uid);
      assert.equal(gAcc616b.login_provider, "google");
      assert.equal(gAcc616b.google, true);
      assert.equal(gAcc616b.sso, true);
      assert.equal(gAcc616b.email, G_MAIL_616B_NORM);
      assert.equal(gAcc616b.email_verified, true);
      // そのセッションで /session/me が通る
      let rMe616b = await call("/session/me", { method: "GET", origin: O1, token: gJb616b.access_token });
      assert.equal(rMe616b.status, 200);
      const me616b = await rMe616b.json();
      assert.equal(me616b.uid, gRow616b.account_uid);
      assert.equal(me616b.login_provider, "google");
      assert.equal(me616b.email_verified, true);

      // 2) 2 回目のログイン（同じ subject）は同じ account_uid のまま・行は増えない・新しいセッション。return_to があればそこへ戻す
      gr = await startCall("google", { returnTo: "https://sk-hub.jp/account/?tab=login" });
      u616b = new URL(gr.headers.get("location"));
      oauthMock.googleIdToken = googleToken616b(G_SUB_616B, G_MAIL_616B, u616b.searchParams.get("nonce"));
      lookupCalls616b = fbLookupCalls;
      res = await callbackCall("google", { state: u616b.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("location"), "https://sk-hub.jp/account/?tab=login");
      assert.equal(sessionRowsOf(gRow616b.account_uid).length, 2);
      assert.equal(Array.from(db.identities.values()).filter((row) => row.email === G_MAIL_616B_NORM).length, 1, "行は増やさない");
      assert.equal(db.identities.get(`google:${G_SUB_616B}`).account_uid, gRow616b.account_uid);
      assert.equal(fbLookupCalls, lookupCalls616b, "2 回目以降も sk_… の uid は disabled 確認を呼ばない");

      // 3) GitHub のメール確認済みの未登録プロフィール → 初回の SK Hub Account を作ってセッションを出す
      oauthMock.githubUser = { id: 6160002, login: "gh616b-new" };
      oauthMock.githubEmails = [
        { email: "other-616b@example.com", primary: false, verified: true },
        { email: "GH-616B-New@Example.com", primary: true, verified: true }
      ];
      gr = await startCall("github");
      u616b = new URL(gr.headers.get("location"));
      res = await callbackCall("github", { state: u616b.searchParams.get("state"), code: "github-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("location"), "https://account.sk-hub.jp/");
      assert.equal(hasClearedOAuthCookie(res), true);
      const ghRow616b = db.identities.get("github:6160002");
      assert.ok(ghRow616b);
      assert.match(ghRow616b.account_uid, /^sk_[A-Za-z0-9_-]{22}$/);
      assert.equal(ghRow616b.email, "gh-616b-new@example.com", "primary かつ verified のメールだけ（小文字）");
      const ghSess616b = sessionRowsOf(ghRow616b.account_uid);
      assert.equal(ghSess616b.length, 1);
      assert.equal(ghSess616b[0].provider, "github");
      assert.equal(ghSess616b[0].email_verified, 1);
      rr = await call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${cookieValueOf(res)}` });
      assert.equal(rr.status, 200);
      const ghAcc616b = b64urlJson((await rr.json()).access_token.split(".")[1]);
      assert.equal(ghAcc616b.sub, ghRow616b.account_uid);
      assert.equal(ghAcc616b.login_provider, "github");
      assert.equal(ghAcc616b.google, undefined, "招待制（Google 限定）は通らない");
      assert.equal(ghAcc616b.sso, true);

      // 4) 同じメールが auth_identities の別アカウントに既にある → 作らず・リンクもせず、return_to へ #sk-auth-error=link-needed で戻す
      db.identities.set("google:google-sub-616b-taken", {
        provider: "google", subject: "google-sub-616b-taken", account_uid: "uid-616b-taken", email: "taken-616b@example.com", created_at: nowSec - 100, updated_at: nowSec - 100
      });
      gr = await startCall("google");
      u616b = new URL(gr.headers.get("location"));
      oauthMock.googleIdToken = googleToken616b("google-sub-616b-dup", "Taken-616B@Example.com", u616b.searchParams.get("nonce"));
      sessions616b = db.rows.size;
      res = await callbackCall("google", { state: u616b.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("location"), "https://account.sk-hub.jp/#sk-auth-error=link-needed&sk-auth-provider=google");
      assert.equal(hasClearedOAuthCookie(res), true);
      assert.equal(cookieValueOf(res), "", "link-needed ではリフレッシュトークン（セッション）を出さない");
      assert.equal(await res.text(), "");
      assert.equal(db.identities.has("google:google-sub-616b-dup"), false, "新しい行を作らない");
      assert.equal(db.rows.size, sessions616b, "セッションを作らない");
      assert.equal(db.identities.get("google:google-sub-616b-taken").account_uid, "uid-616b-taken", "既存の行をリンクして書き換えない");
      // return_to があればその URL のハッシュに付ける（パス・クエリはそのまま。メールや subject は URL に載せない）
      gr = await startCall("google", { returnTo: "https://sk-hub.jp/account/?tab=login" });
      u616b = new URL(gr.headers.get("location"));
      oauthMock.googleIdToken = googleToken616b("google-sub-616b-dup2", "taken-616b@example.com", u616b.searchParams.get("nonce"));
      res = await callbackCall("google", { state: u616b.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("location"), "https://sk-hub.jp/account/?tab=login#sk-auth-error=link-needed&sk-auth-provider=google");
      assert.equal(res.headers.get("location").includes("taken-616b"), false);
      assert.equal(db.identities.has("google:google-sub-616b-dup2"), false);
      // GitHub でも同じ（同じメールの行が既にあれば link-needed）
      oauthMock.githubUser = { id: 6160003, login: "gh616b-dup" };
      oauthMock.githubEmails = [{ email: "taken-616b@example.com", primary: true, verified: true }];
      gr = await startCall("github");
      res = await callbackCall("github", { state: new URL(gr.headers.get("location")).searchParams.get("state"), code: "github-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("location"), "https://account.sk-hub.jp/#sk-auth-error=link-needed&sk-auth-provider=github");
      assert.equal(db.identities.has("github:6160003"), false);

      // 5) メール未確認のプロフィール → 作成しない（403 email-not-verified。行もセッションも作らない）
      gr = await startCall("google");
      u616b = new URL(gr.headers.get("location"));
      oauthMock.googleIdToken = googleToken616b("google-sub-616b-unverified", "unverified-616b@example.com", u616b.searchParams.get("nonce"), { email_verified: false });
      sessions616b = db.rows.size;
      res = await callbackCall("google", { state: u616b.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(res.status, 302);
      assert.equal(cbError(res), "email-not-verified");
      assert.equal(hasClearedOAuthCookie(res), true);
      assert.equal(db.identities.has("google:google-sub-616b-unverified"), false);
      assert.equal(db.rows.size, sessions616b);
      oauthMock.githubUser = { id: 6160004, login: "gh616b-unverified" };
      oauthMock.githubEmails = [{ email: "unverified-gh-616b@example.com", primary: true, verified: false }];
      gr = await startCall("github");
      res = await callbackCall("github", { state: new URL(gr.headers.get("location")).searchParams.get("state"), code: "github-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(res.status, 302);
      assert.equal(cbError(res), "email-not-verified");
      assert.equal(db.identities.has("github:6160004"), false);
      assert.equal(db.rows.size, sessions616b);

      // 6) Microsoft は対象外（未登録なら従来どおり 403 not-linked。メール確認済みでも自動で作らない）
      const msUnknownOid616b = "99999999-8888-7777-6666-555555555555";
      gr = await startCall("microsoft", { env: msEnv });
      u616b = new URL(gr.headers.get("location"));
      oauthMock.microsoftIdToken = msTokenWith({ oid: msUnknownOid616b, email: "ms-616b-new@example.com", nonce: u616b.searchParams.get("nonce") });
      sessions616b = db.rows.size;
      res = await callbackCall("microsoft", { state: u616b.searchParams.get("state"), code: "microsoft-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}`, env: msEnv });
      assert.equal(res.status, 302);
      assert.equal(cbError(res), "not-linked");
      assert.equal(cbProvider(res), "microsoft");
      assert.equal(db.identities.has(`microsoft:${msUnknownOid616b}`), false);
      assert.equal(db.rows.size, sessions616b);

      // 7) 同時に同じ (provider, subject) を処理した callback が先に書いたとき → 読み直した行の account_uid で続ける（二重に作らない）
      const raceUid616b = "sk_" + "R".repeat(22);
      db.beforeIdentityInsert = (args616b) => {
        const [provider616b, subject616b, , email616b, createdAt616b, updatedAt616b] = args616b;
        db.identities.set(`${provider616b}:${subject616b}`, { provider: provider616b, subject: subject616b, account_uid: raceUid616b, email: email616b, created_at: createdAt616b, updated_at: updatedAt616b });
      };
      gr = await startCall("google");
      u616b = new URL(gr.headers.get("location"));
      oauthMock.googleIdToken = googleToken616b("google-sub-616b-race", "race-616b@example.com", u616b.searchParams.get("nonce"));
      res = await callbackCall("google", { state: u616b.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(res.status, 302);
      assert.equal(db.identities.get("google:google-sub-616b-race").account_uid, raceUid616b);
      assert.equal(sessionRowsOf(raceUid616b).length, 1, "先に書いた行の account_uid でセッションを作る");
      assert.equal(Array.from(db.identities.values()).filter((row) => row.email === "race-616b@example.com").length, 1, "行は 1 つだけ");
      assert.equal(db.beforeIdentityInsert, null);

      // 8) 6-16 の受け皿（SK Hub ID の新規サインアップ）のセッション（hubid_… の uid）も、Firebase の disabled 確認を呼ばずに更新できる
      const hubRt616b = "rt_" + "H".repeat(43);
      const hubSid616b = "sid-616b-hubid";
      const hubUid616b = "hubid_" + "h".repeat(22);
      db.rows.set(hubSid616b, {
        sid: hubSid616b, uid: hubUid616b, refresh_hash: await sha256Hex(hubRt616b), provider: "hub_id",
        email: "hubid-616b@example.com", email_verified: 1, auth_time: nowSec, created_at: nowSec, last_refreshed_at: nowSec,
        expires_at: nowSec + 3600, revoked_at: null
      });
      lookupCalls616b = fbLookupCalls;
      rr = await call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${hubRt616b}` });
      assert.equal(rr.status, 200);
      assert.equal(fbLookupCalls, lookupCalls616b);
      const hubAcc616b = b64urlJson((await rr.json()).access_token.split(".")[1]);
      assert.equal(hubAcc616b.sub, hubUid616b);
      assert.equal(hubAcc616b.login_provider, "hub_id");
      assert.equal(hubAcc616b.hub_id, true);
      assert.equal(db.rows.get(hubSid616b).revoked_at, null);

      // 後ろのテストのために GitHub のモックを戻す
      oauthMock.githubUser = { id: 1234567, login: "sk-test" };
      oauthMock.githubEmails = [
        { email: "other@example.com", primary: false, verified: true },
        { email: "ghuser@example.com", primary: true, verified: true }
      ];
    }

    // ===== Phase 6 V2 前の残件: 後付けリンク（GET /auth/:provider/link）と callback のエラー戻し =====
    {
      const linkUid = "sk_" + "L".repeat(22);
      const linkRt = "rt_" + "K".repeat(43);
      db.rows.set("sid-link-1", {
        sid: "sid-link-1", uid: linkUid, refresh_hash: await sha256Hex(linkRt), provider: "hub_id",
        email: "link-user@example.com", email_verified: 1, auth_time: nowSec, created_at: nowSec, last_refreshed_at: nowSec,
        expires_at: nowSec + 3600, revoked_at: null
      });
      const linkCall = (provider, { returnTo, cookie = `__Host-sk_auth_rt=${linkRt}`, env = wEnv } = {}) => {
        const qs = returnTo !== undefined ? `?return_to=${encodeURIComponent(returnTo)}` : "";
        return call(`/auth/${provider}/link${qs}`, { method: "GET", cookie, env });
      };

      // 1) リンク開始: リフレッシュ Cookie のセッションを確かめ、state Cookie に u（つなぐ先の uid）を入れて Google の認可画面へ 302
      gr = await linkCall("google", { returnTo: "https://account.sk-hub.jp/" });
      assert.equal(gr.status, 302);
      const linkAuthUrl = new URL(gr.headers.get("location"));
      assert.equal(linkAuthUrl.origin + linkAuthUrl.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
      const linkCookie = oauthCookieValueOf(gr);
      assert.ok(linkCookie.length > 40);
      const linkPlain = await verifyOAuthState(wEnv, linkCookie);
      assert.equal(linkPlain.p, "google");
      assert.equal(linkPlain.u, linkUid, "state Cookie にリンク先の uid を入れる");
      assert.equal(linkPlain.r, "https://account.sk-hub.jp/");
      assert.equal(linkPlain.s, linkAuthUrl.searchParams.get("state"));
      assert.match(setCookies(gr).find((c) => c.startsWith("__Host-sk_auth_oauth=")), /Max-Age=600$/);

      // 2) リンク callback（成功）: auth_identities に 1 行足して #sk-auth-linked=google で戻す。セッションは作らない
      const linkSub = "google-sub-link-1";
      const linkNonce1 = linkPlain.n;
      oauthMock.googleIdToken = signFirebase({
        iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
        sub: linkSub, email: "Link-New@Example.com", email_verified: true, nonce: linkNonce1
      }, { kid: "google-kid-1" });
      const rowsBeforeLink = db.rows.size;
      const identitiesBeforeLink = db.identities.size;
      res = await callbackCall("google", { state: linkAuthUrl.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${linkCookie}` });
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("location"), "https://account.sk-hub.jp/#sk-auth-linked=google");
      assert.equal(cbError(res), "");
      assert.equal(hasClearedOAuthCookie(res), true);
      assert.equal(cookieValueOf(res), "", "リンクではリフレッシュトークンを出さない（もとのセッションのまま）");
      assert.equal(await res.text(), "", "callback の本文にトークンを出さない");
      assert.equal(db.rows.size, rowsBeforeLink, "セッションを作らない");
      assert.equal(db.identities.size, identitiesBeforeLink + 1);
      const linkRow = db.identities.get(`google:${linkSub}`);
      assert.ok(linkRow);
      assert.equal(linkRow.account_uid, linkUid, "ログイン中のアカウント（uid）に紐付ける");
      assert.equal(linkRow.email, "link-new@example.com");
      assert.equal(linkRow.created_at, linkRow.updated_at);

      // 3) 同じ (provider, subject) をもう一度リンクしても成功（行は増えない・既存の行はそのまま）
      gr = await linkCall("google");
      const linkUrl2 = new URL(gr.headers.get("location"));
      const linkCookie2 = oauthCookieValueOf(gr);
      oauthMock.googleIdToken = signFirebase({
        iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
        sub: linkSub, email: "link-new@example.com", email_verified: true, nonce: linkUrl2.searchParams.get("nonce")
      }, { kid: "google-kid-1" });
      res = await callbackCall("google", { state: linkUrl2.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${linkCookie2}` });
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("location"), "https://account.sk-hub.jp/#sk-auth-linked=google");
      assert.equal(db.identities.size, identitiesBeforeLink + 1, "行は増やさない");
      assert.equal(db.identities.get(`google:${linkSub}`).account_uid, linkUid);

      // 4) リンク先のアカウントに別の Google アカウントがすでにある → already-linked（行は増やさない）
      gr = await linkCall("google");
      const linkUrl3 = new URL(gr.headers.get("location"));
      const linkCookie3 = oauthCookieValueOf(gr);
      oauthMock.googleIdToken = signFirebase({
        iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
        sub: "google-sub-link-other", email: "other-link@example.com", email_verified: true, nonce: linkUrl3.searchParams.get("nonce")
      }, { kid: "google-kid-1" });
      res = await callbackCall("google", { state: linkUrl3.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${linkCookie3}` });
      assert.equal(res.status, 302);
      assert.equal(cbError(res), "already-linked");
      assert.equal(cbProvider(res), "google");
      assert.equal(hasClearedOAuthCookie(res), true);
      assert.equal(res.headers.get("location").startsWith("https://account.sk-hub.jp/#"), true);
      assert.equal(db.identities.has("google:google-sub-link-other"), false, "行を足さない");

      // 5) その Google アカウントがほかの SK Hub Account につながっている → in-use（自動で付け替えない）
      db.identities.set("google:google-sub-link-taken", {
        provider: "google", subject: "google-sub-link-taken", account_uid: "uid-other-link", email: "taken-link@example.com", created_at: nowSec - 50, updated_at: nowSec - 50
      });
      gr = await linkCall("google");
      const linkUrl4 = new URL(gr.headers.get("location"));
      const linkCookie4 = oauthCookieValueOf(gr);
      oauthMock.googleIdToken = signFirebase({
        iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
        sub: "google-sub-link-taken", email: "taken-link@example.com", email_verified: true, nonce: linkUrl4.searchParams.get("nonce")
      }, { kid: "google-kid-1" });
      res = await callbackCall("google", { state: linkUrl4.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${linkCookie4}` });
      assert.equal(res.status, 302);
      assert.equal(cbError(res), "in-use");
      assert.equal(cbProvider(res), "google");
      assert.equal(db.identities.get("google:google-sub-link-taken").account_uid, "uid-other-link", "ほかのアカウントの行を書き換えない");
      assert.equal(db.rows.size, rowsBeforeLink);

      // 6) GitHub でもリンクできる（return_to があればそこへ #sk-auth-linked=github）
      gr = await linkCall("github", { returnTo: "https://sk-hub.jp/account/?tab=login" });
      const linkGhUrl = new URL(gr.headers.get("location"));
      const linkGhCookie = oauthCookieValueOf(gr);
      oauthMock.githubUser = { id: 7770001, login: "gh-link" };
      oauthMock.githubEmails = [{ email: "Gh-Link@Example.com", primary: true, verified: true }];
      res = await callbackCall("github", { state: linkGhUrl.searchParams.get("state"), code: "github-auth-code", cookie: `__Host-sk_auth_oauth=${linkGhCookie}` });
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("location"), "https://sk-hub.jp/account/?tab=login#sk-auth-linked=github");
      assert.equal(db.identities.get("github:7770001").account_uid, linkUid);
      assert.equal(db.identities.get("github:7770001").email, "gh-link@example.com");
      oauthMock.githubUser = { id: 1234567, login: "sk-test" };
      oauthMock.githubEmails = [
        { email: "other@example.com", primary: false, verified: true },
        { email: "ghuser@example.com", primary: true, verified: true }
      ];

      // 7) リンク開始の失敗: 未ログイン（Cookie なし・失効・期限切れ）は 401 no-session／不正な return_to は 400
      assert.equal((await linkCall("google", { cookie: "" })).status, 401);
      assert.equal((await (await linkCall("google", { cookie: "" })).json()).error, "no-session");
      assert.equal((await linkCall("google", { cookie: `__Host-sk_auth_rt=${"rt_" + "Z".repeat(43)}` })).status, 401);
      assert.equal((await linkCall("google", { cookie: "not-a-token" })).status, 401);
      db.rows.get("sid-link-1").revoked_at = nowSec - 1;
      assert.equal((await linkCall("google")).status, 401);
      db.rows.get("sid-link-1").revoked_at = null;
      const badLink = await linkCall("google", { returnTo: "https://evil.example/" });
      assert.equal(badLink.status, 400);
      assert.equal((await badLink.json()).error, "invalid-return-to");
      assert.equal((await linkCall("microsoft")).status, 503);

      // 8) callback のエラー戻し: state がない・壊れているときは既定の account.sk-hub.jp へ（open redirect しない）
      res = await callbackCall("google", { state: "x", code: "c", cookie: "" });
      assert.equal(res.status, 302);
      assert.equal(cbError(res), "invalid-state");
      assert.equal(cbProvider(res), "google");
      assert.equal(res.headers.get("location"), "https://account.sk-hub.jp/#sk-auth-error=invalid-state&sk-auth-provider=google");
      assert.equal(hasClearedOAuthCookie(res), true);
      assert.equal(res.headers.get("cache-control"), "no-store");

      // 9) リンク用の state（u 付き）でも、期限切れなら invalid-state で戻して行を足さない
      const expiredLinkState = await signOAuthState(wEnv, {
        p: "google", s: "s".repeat(43), n: "n".repeat(43), v: "v".repeat(43), r: "https://account.sk-hub.jp/", e: nowSec - 1, u: linkUid
      });
      const beforeExpired = db.identities.size;
      res = await callbackCall("google", { state: "s".repeat(43), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${expiredLinkState}` });
      assert.equal(res.status, 302);
      assert.equal(cbError(res), "invalid-state");
      assert.equal(db.identities.size, beforeExpired);

      // 10) リンクの失敗も return_to があればそこへ戻す（例: in-use を account.sk-hub.jp 以外の許可オリジンへ）
      gr = await linkCall("google", { returnTo: "https://sk-hub.jp/account/?tab=login" });
      const linkUrl5 = new URL(gr.headers.get("location"));
      const linkCookie5 = oauthCookieValueOf(gr);
      oauthMock.googleIdToken = signFirebase({
        iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
        sub: "google-sub-link-taken", email: "taken-link@example.com", email_verified: true, nonce: linkUrl5.searchParams.get("nonce")
      }, { kid: "google-kid-1" });
      res = await callbackCall("google", { state: linkUrl5.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${linkCookie5}` });
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("location"), "https://sk-hub.jp/account/?tab=login#sk-auth-error=in-use&sk-auth-provider=google");
      // 次の節のために使用済みのテスト行を片付ける
      db.identities.delete("google:google-sub-link-taken");
      db.identities.delete("google:google-sub-link-1");
      db.identities.delete("github:7770001");
      db.rows.delete("sid-link-1");
    }

    // ===== 秘密値・認可コード・トークンがログとレスポンスに出ない =====
    const loggedOAuth = [];
    const origError2 = console.error;
    console.error = (...args) => { loggedOAuth.push(args.map(String).join(" ")); };
    try {
      gr = await startCall("google");
      const lu = new URL(gr.headers.get("location"));
      oauthMock.googleIdToken = signFirebase({
        iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
        sub: "google-sub-1", email: "sakuei@example.com", email_verified: true, nonce: lu.searchParams.get("nonce")
      }, { kid: "google-kid-1" });
      const okRes = await callbackCall("google", { state: lu.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(okRes.status, 302);
      assert.equal(await okRes.text(), "");
      assert.equal(setCookies(okRes).join("\n").includes("provider-access-token"), false);
      // 失敗時（id_token が変な値）も本文に中身を出さない
      gr = await startCall("google");
      const lu2 = new URL(gr.headers.get("location"));
      oauthMock.googleIdToken = "leaky-id-token-value-SHOULD-NOT-APPEAR";
      const failRes = await callbackCall("google", { state: lu2.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(failRes.status, 302);
      assert.equal(cbError(failRes), "invalid-id-token");
      const failText = await failRes.text();
      assert.equal(failText, "", "失敗の応答は本文なし（302 で戻す）");
      const failLoc = failRes.headers.get("location") || "";
      assert.equal(failLoc.includes("leaky-id-token-value"), false);
      assert.equal(failLoc.includes("google-auth-code"), false);
      assert.equal(failLoc.includes(wEnv.GOOGLE_OAUTH_CLIENT_SECRET), false);
    } finally {
      console.error = origError2;
    }
    const allLogged = loggedOAuth.join("\n");
    for (const secret of [
      wEnv.GOOGLE_OAUTH_CLIENT_SECRET, wEnv.GITHUB_OAUTH_CLIENT_SECRET, "ms-client-secret-FOR-TEST",
      "google-auth-code", "github-auth-code", "microsoft-auth-code",
      "google-provider-access-token-SECRET", "github-provider-access-token-SECRET", "microsoft-provider-access-token-SECRET",
      "leaky-id-token-value"
    ]) {
      assert.equal(allLogged.includes(secret), false, "log leak: " + secret);
    }
    assert.equal(JSON.stringify(Array.from(db.rows.values())).includes("provider-access-token"), false, "D1 のセッションにプロバイダのトークンを保存しない");

    // ===== 表示用の名前・アイコン（auth_identities の display_name / photo_url → GET /session/me） =====
    {
      // Google: picture 付き・制御文字入りの名前 → サニタイズして保存（名前は前後の空白と制御文字を落とす）
      const gpSub = "google-sub-profile-1";
      db.identities.set(`google:${gpSub}`, {
        provider: "google", subject: gpSub, account_uid: "uid-profile-1", email: "profile1@example.com", created_at: 10, updated_at: 10
      });
      gr = await startCall("google");
      glue = new URL(gr.headers.get("location"));
      oauthMock.googleIdToken = signFirebase({
        iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
        sub: gpSub, email: "profile1@example.com", email_verified: true, nonce: glue.searchParams.get("nonce"),
        name: "  亥榮\n  SK  ", picture: "https://lh3.googleusercontent.com/a/profile1"
      }, { kid: "google-kid-1" });
      res = await callbackCall("google", { state: glue.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(res.status, 302);
      let gpRow = db.identities.get(`google:${gpSub}`);
      assert.equal(gpRow.display_name, "亥榮 SK", "制御文字は空白に、前後と連続の空白は落とす");
      assert.equal(gpRow.photo_url, "https://lh3.googleusercontent.com/a/profile1");
      assert.equal(gpRow.account_uid, "uid-profile-1", "紐付け（account_uid）は変えない");
      assert.equal(gpRow.email, "profile1@example.com");

      // そのセッションのアクセストークンで GET /session/me → display_name / photo_url が返る
      const gpRt = cookieValueOf(res);
      rr = await call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${gpRt}` });
      assert.equal(rr.status, 200);
      const gpAccess = (await rr.json()).access_token;
      let meP = await call("/session/me", { method: "GET", origin: O1, token: gpAccess });
      assert.equal(meP.status, 200);
      let mePBody = await meP.json();
      assert.equal(mePBody.display_name, "亥榮 SK");
      assert.equal(mePBody.photo_url, "https://lh3.googleusercontent.com/a/profile1");

      // 名前・アイコンを返さない id_token でログインし直しても消えない（COALESCE(NULLIF(…, ''), …)）
      gr = await startCall("google");
      glue = new URL(gr.headers.get("location"));
      oauthMock.googleIdToken = signFirebase({
        iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
        sub: gpSub, email: "profile1@example.com", email_verified: true, nonce: glue.searchParams.get("nonce"),
        name: "", picture: ""
      }, { kid: "google-kid-1" });
      res = await callbackCall("google", { state: glue.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(res.status, 302);
      gpRow = db.identities.get(`google:${gpSub}`);
      assert.equal(gpRow.display_name, "亥榮 SK", "空の名前では保存値を消さない");
      assert.equal(gpRow.photo_url, "https://lh3.googleusercontent.com/a/profile1", "空のアイコンでは保存値を消さない");

      // 空でない危ない URL（javascript:）は保存しない → 既存の https のアイコンのまま
      gr = await startCall("google");
      glue = new URL(gr.headers.get("location"));
      oauthMock.googleIdToken = signFirebase({
        iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
        sub: gpSub, email: "profile1@example.com", email_verified: true, nonce: glue.searchParams.get("nonce"),
        name: "新しい名前", picture: "javascript:alert(1)"
      }, { kid: "google-kid-1" });
      res = await callbackCall("google", { state: glue.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(res.status, 302);
      gpRow = db.identities.get(`google:${gpSub}`);
      assert.equal(gpRow.display_name, "新しい名前", "名前はそのまま更新する");
      assert.equal(gpRow.photo_url, "https://lh3.googleusercontent.com/a/profile1", "javascript: の URL は保存しない（空として扱い、既存の https を保つ）");

      // アイコンがまだ無いアカウントに javascript: / data: / http: の URL が来ても空のまま
      const gpSub2 = "google-sub-profile-2";
      db.identities.set(`google:${gpSub2}`, {
        provider: "google", subject: gpSub2, account_uid: "uid-profile-2", email: "profile2@example.com", created_at: 10, updated_at: 10
      });
      for (const badPicture of ["javascript:alert(1)", "data:image/png;base64,AAAA", "http://example.com/p.png"]) {
        gr = await startCall("google");
        glue = new URL(gr.headers.get("location"));
        oauthMock.googleIdToken = signFirebase({
          iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
          sub: gpSub2, email: "profile2@example.com", email_verified: true, nonce: glue.searchParams.get("nonce"),
          name: "名前2", picture: badPicture
        }, { kid: "google-kid-1" });
        res = await callbackCall("google", { state: glue.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
        assert.equal(res.status, 302, badPicture);
        assert.equal(db.identities.get(`google:${gpSub2}`).photo_url, "", "https 以外は保存しない: " + badPicture);
      }
      assert.equal(db.identities.get(`google:${gpSub2}`).display_name, "名前2");

      // GitHub: name と avatar_url（https）を取り込む。name が無ければ login（既存のアサーション）
      oauthMock.githubUser = { id: 1234567, login: "sk-test", name: "GitHub 太郎", avatar_url: "https://avatars.githubusercontent.com/u/1234567?v=4" };
      gr = await startCall("github");
      glue = new URL(gr.headers.get("location"));
      res = await callbackCall("github", { state: glue.searchParams.get("state"), code: "github-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(res.status, 302);
      assert.equal(db.identities.get("github:1234567").display_name, "GitHub 太郎", "GitHub は name を優先（無ければ login）");
      assert.equal(db.identities.get("github:1234567").photo_url, "https://avatars.githubusercontent.com/u/1234567?v=4");
      // avatar_url が javascript: なら保存しない（前の https のまま）
      oauthMock.githubUser = { id: 1234567, login: "sk-test", name: "GitHub 太郎", avatar_url: "javascript:alert(1)" };
      gr = await startCall("github");
      glue = new URL(gr.headers.get("location"));
      res = await callbackCall("github", { state: glue.searchParams.get("state"), code: "github-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(res.status, 302);
      assert.equal(db.identities.get("github:1234567").photo_url, "https://avatars.githubusercontent.com/u/1234567?v=4", "javascript: の avatar_url は保存しない");
      oauthMock.githubUser = { id: 1234567, login: "sk-test" };

      // Kakao: nickname / picture が無ければ properties の中を見る
      gr = await startCall("kakao");
      glue = new URL(gr.headers.get("location"));
      oauthMock.kakaoIdToken = signFirebase({
        iss: "https://kauth.kakao.com", aud: wEnv.KAKAO_REST_API_KEY, iat: nowSec, exp: nowSec + 3600,
        sub: kakaoSub, nonce: glue.searchParams.get("nonce"), nickname: undefined, picture: undefined,
        properties: { nickname: "プロパティ名", profile_image: "https://k.kakaocdn.net/props.png" }
      }, { kid: "kakao-kid-1" });
      res = await callbackCall("kakao", { state: glue.searchParams.get("state"), code: "kakao-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}` });
      assert.equal(res.status, 302);
      assert.equal(db.identities.get(`kakao:${kakaoSub}`).display_name, "プロパティ名");
      assert.equal(db.identities.get(`kakao:${kakaoSub}`).photo_url, "https://k.kakaocdn.net/props.png");

      // 複数のログイン手段があるアカウント: 名前を持つ行のうち最後に更新されたものを使う（新しいアイコンだけの行には負けない）
      db.identities.set("google:multi-a", { provider: "google", subject: "multi-a", account_uid: "uid-profile-multi", email: "", display_name: "古い名前", photo_url: "https://example.com/a.png", created_at: 1, updated_at: 100 });
      db.identities.set("github:multi-b", { provider: "github", subject: "multi-b", account_uid: "uid-profile-multi", email: "", display_name: "新しい名前", photo_url: "https://example.com/b.png", created_at: 2, updated_at: 200 });
      db.identities.set("line:multi-c", { provider: "line", subject: "multi-c", account_uid: "uid-profile-multi", email: "", display_name: "", photo_url: "https://example.com/c.png", created_at: 3, updated_at: 300 });
      const nowP = Math.floor(Date.now() / 1000);
      const profileToken = (uid) => signJwt(wEnv, buildAccessClaims({
        uid, email: "p@example.com", emailVerified: true, loginProvider: "google",
        sid: "sid-" + uid, now: nowP, ttl: 900, issuer: wEnv.AUTH_ISSUER, audience: wEnv.AUTH_AUDIENCE
      }));
      const multiToken = await profileToken("uid-profile-multi");
      let meP2 = await call("/session/me", { method: "GET", origin: O1, token: multiToken });
      assert.equal(meP2.status, 200);
      let meP2Body = await meP2.json();
      assert.equal(meP2Body.display_name, "新しい名前");
      assert.equal(meP2Body.photo_url, "https://example.com/b.png", "名前を持つ行の組を返す（いちばん新しいアイコンだけの行ではない）");

      // 名前を持つ行が無ければ、いちばん新しいアイコンだけの行
      db.identities.set("line:multi-d", { provider: "line", subject: "multi-d", account_uid: "uid-profile-photo-only", email: "", display_name: "", photo_url: "https://example.com/d.png", created_at: 4, updated_at: 400 });
      db.identities.set("line:multi-e", { provider: "line", subject: "multi-e", account_uid: "uid-profile-photo-only", email: "", display_name: "", photo_url: "https://example.com/e.png", created_at: 5, updated_at: 500 });
      meP2 = await call("/session/me", { method: "GET", origin: O1, token: await profileToken("uid-profile-photo-only") });
      meP2Body = await meP2.json();
      assert.equal(meP2Body.display_name, "");
      assert.equal(meP2Body.photo_url, "https://example.com/e.png");

      // 保存値が https:// でない（壊れた値・古い値）なら空で返す
      db.identities.set("google:multi-f", { provider: "google", subject: "multi-f", account_uid: "uid-profile-bad", email: "", display_name: "壊れた名前", photo_url: "javascript:alert(1)", created_at: 6, updated_at: 600 });
      meP2 = await call("/session/me", { method: "GET", origin: O1, token: await profileToken("uid-profile-bad") });
      meP2Body = await meP2.json();
      assert.equal(meP2Body.display_name, "壊れた名前");
      assert.equal(meP2Body.photo_url, "", "保存値でも https 以外は返さない");

      // 列がまだ無い D1（ALTER TABLE 前）でも落ちない: /session/me は空で 200、OAuth callback もログインを成功させる
      const noColumnDb = {
        prepare(sql) {
          if (/display_name|photo_url/.test(String(sql))) throw new Error("D1_ERROR: no such column: display_name");
          return db.prepare(sql);
        }
      };
      const meNoCol = await call("/session/me", { method: "GET", origin: O1, token: multiToken, env: { ...wEnv, DB: noColumnDb } });
      assert.equal(meNoCol.status, 200);
      const meNoColBody = await meNoCol.json();
      assert.equal(meNoColBody.uid, "uid-profile-multi");
      assert.equal(meNoColBody.display_name, "", "列が無くても 200・display_name は空");
      assert.equal(meNoColBody.photo_url, "");

      gr = await startCall("google");
      glue = new URL(gr.headers.get("location"));
      oauthMock.googleIdToken = signFirebase({
        iss: "https://accounts.google.com", aud: wEnv.GOOGLE_OAUTH_CLIENT_ID, iat: nowSec, exp: nowSec + 3600,
        sub: "google-sub-1", email: "sakuei@example.com", email_verified: true, nonce: glue.searchParams.get("nonce"),
        name: "列が無いときの名前", picture: "https://example.com/no-col.png"
      }, { kid: "google-kid-1" });
      const noColRowBefore = db.identities.get("google:google-sub-1");
      const noColUpdatedAt = noColRowBefore.updated_at;
      const noColName = noColRowBefore.display_name;
      const rowsNoColBefore = db.rows.size;
      res = await callbackCall("google", { state: glue.searchParams.get("state"), code: "google-auth-code", cookie: `__Host-sk_auth_oauth=${oauthCookieValueOf(gr)}`, env: { ...wEnv, DB: noColumnDb } });
      assert.equal(res.status, 302);
      assert.equal(cbError(res), "", "列が無くてもログインは失敗にしない");
      assert.equal(res.headers.get("location"), DEFAULT_OAUTH_RETURN_TO);
      assert.equal(isRefreshTokenFormat(cookieValueOf(res)), true, "セッションはそのまま発行する");
      assert.equal(db.rows.size, rowsNoColBefore + 1);
      assert.equal(db.identities.get("google:google-sub-1").display_name, noColName, "列が無い環境では保存を見送る（行は変わらない）");
      assert.equal(db.identities.get("google:google-sub-1").updated_at, noColUpdatedAt);
    }
  }

  // ---------- Phase 6 PR 6-11: アカウント管理 API（サインアップ・メール確認・再設定・変更・再認証・セッション・手段・削除） ----------
  {
    const nowS = () => Math.floor(Date.now() / 1000);
    const setFsDocs = (docs) => { fsDocs = new Map(Object.entries(docs).map(([p, fields]) => [p, fsFields(fields)])); };
    const lastMail = () => mailMock.calls[mailMock.calls.length - 1];
    // メール本文のリンクから生のトークンを取り出す（?token=… か ?change_email_token=…）
    const tokenFromMail = (mail) => {
      const text = (mail && mail.body && mail.body.text) || "";
      const m = /[?&](?:token|change_email_token)=([A-Za-z0-9_%-]+)/.exec(text);
      return m ? decodeURIComponent(m[1]) : "";
    };
    const sha = (v) => sha256Hex(v);
    const mailOf = (to) => mailMock.calls.filter((c) => c.body && Array.isArray(c.body.to) && c.body.to[0] === to);
    const sidOf = (accessToken) => b64urlJson(accessToken.split(".")[1]).sid;
    let r, jb, mail;

    // ---- 新しい純粋関数の小道具（パスワード条件・トークン形式・メール設定と文面） ----
    assert.equal(PASSWORD_MIN_LENGTH, 8);
    assert.equal(PASSWORD_POLICY_MAX_LENGTH, 128);
    assert.equal(passwordPolicyProblem("", "a@example.com"), "required");
    assert.equal(passwordPolicyProblem("short", "a@example.com"), "too-short");
    assert.equal(passwordPolicyProblem("x".repeat(129), "a@example.com"), "too-long");
    assert.equal(passwordPolicyProblem(" A@Example.com ", "a@example.com"), "same-as-email");
    assert.equal(passwordPolicyProblem("Good-Passw0rd", "a@example.com"), "");
    assert.equal(isEmailTokenFormat(newEmailToken()), true);
    assert.match(newEmailToken(), /^et_[A-Za-z0-9_-]{43}$/);
    assert.equal(isEmailTokenFormat("et_short"), false);
    assert.equal(isEmailTokenFormat(""), false);
    assert.equal(newEmailToken() === newEmailToken(), false);
    assert.equal(EMAIL_TOKEN_TTL.verify_email, 24 * 3600);
    assert.equal(EMAIL_TOKEN_TTL.reset_password, 3600);
    assert.equal(EMAIL_TOKEN_TTL.change_email, 24 * 3600);
    assert.equal(EMAIL_TOKEN_PURGE_GRACE, 7 * 24 * 3600);
    assert.equal(mailConfigured({}), false);
    assert.equal(mailConfigured({ RESEND_API_KEY: "  " }), false);
    assert.equal(mailConfigured({ RESEND_API_KEY: "re_x" }), true);
    assert.equal(mailFrom({}), DEFAULT_MAIL_FROM);
    assert.equal(linkBase({}), DEFAULT_LINK_BASE);
    assert.equal(linkBase({ AUTH_LINK_BASE: "https://x.example/" }), "https://x.example");
    assert.equal(REAUTH_WINDOW_SECONDS, 240);
    assert.deepEqual(METHOD_PROVIDERS, ["password", "google", "github", "microsoft", "line", "kakao"]);
    assert.match(newIdentityUid(), /^hubid_[A-Za-z0-9_-]{22}$/);
    assert.notEqual(newIdentityUid(), newIdentityUid());
    assert.equal(verifyLink({ AUTH_LINK_BASE: "https://account.sk-hub.jp" }, "et_x"), "https://account.sk-hub.jp/account/id/verify/?token=et_x");
    assert.equal(resetLink({ AUTH_LINK_BASE: "https://account.sk-hub.jp" }, "et_x"), "https://account.sk-hub.jp/account/id/reset/?token=et_x");
    assert.equal(changeEmailLink({ AUTH_LINK_BASE: "https://account.sk-hub.jp" }, "et_x"), "https://account.sk-hub.jp/account/id/settings/?change_email_token=et_x");
    for (const m of [
      buildVerifyEmailMail({ link: "https://account.sk-hub.jp/v?token=et_abc" }),
      buildPasswordResetMail({ link: "https://account.sk-hub.jp/r?token=et_abc" }),
      buildChangeEmailMail({ link: "https://account.sk-hub.jp/c?token=et_abc" }),
      buildAccountExistsMail({ link: "https://account.sk-hub.jp/account/id/reset/" })
    ]) {
      assert.equal(typeof m.subject, "string");
      assert.ok(m.subject.length > 0 && m.subject.includes("SK Hub"));
      assert.ok(m.text.includes("SK Hub Systems"));
      assert.ok(m.html.includes("<!doctype html>"));
    }

    // ---- A 案（現行進化・クリーンカード）の HTML: 共通レイアウト・期限の有無・エスケープ ----
    {
      const reset = buildPasswordResetMail({ link: "https://account.sk-hub.jp/r?token=et_abc" }).html;
      assert.ok(reset.includes("https://sk-hub.jp/assets/apple-touch-icon.png"), "SK 公式アイコンのヘッダー");
      assert.ok(reset.includes(">SK HUB ID</td>"), "ヘッダー右の SK HUB ID");
      assert.ok(reset.includes("background:#e1eff9;border-radius:24px"), "Wash の角丸 24px カード");
      assert.ok(reset.includes("有効期限") && reset.includes("1 時間で期限切れになります。"), "有効期限ブロック");
      assert.ok(reset.includes("ボタンが開けないときは、下の URL をブラウザに貼り付けてください。"), "URL の案内");
      assert.ok(reset.includes("SK Hub Systems") && reset.includes("sk-hub.jp") && reset.includes("A password reset was requested"), "フッターと英語併記");
      assert.equal(reset.includes("linear-gradient") || reset.includes("box-shadow"), false, "グラデーション・影なし");
      const exists = buildAccountExistsMail({ link: "https://account.sk-hub.jp/account/id/reset/" }).html;
      assert.equal(exists.includes("有効期限"), false, "期限の無いメールは期限ブロックを省略");
      const evil = buildVerifyEmailMail({ link: 'https://account.sk-hub.jp/v?x="><script>alert(1)</script>' }).html;
      assert.equal(evil.includes("<script>"), false, "リンクの HTML はエスケープする");
      assert.ok(evil.includes("&quot;&gt;&lt;script&gt;"));
    }

    // ---- ルーティング・CORS（DELETE を含む）・トークンなし・設定不足 ----
    r = await call("/session/abc", { method: "OPTIONS", origin: O1 });
    assert.equal(r.status, 204);
    assert.equal(r.headers.get("access-control-allow-origin"), O1);
    assert.match(r.headers.get("access-control-allow-methods"), /DELETE/);
    r = await call("/auth/methods/google", { method: "OPTIONS", origin: O1 });
    assert.equal(r.status, 204);
    assert.equal(r.headers.get("access-control-allow-origin"), O1);
    r = await call("/auth/password/signup", { method: "GET", origin: O1 });
    assert.equal(r.status, 405);
    r = await call("/session/list", { origin: O1 });
    assert.equal(r.status, 405);
    r = await call("/session/list", { method: "GET", origin: O1 });
    assert.equal(r.status, 401); assert.equal((await r.json()).error, "no-token");
    r = await call("/session/list", { method: "GET", origin: O1, token: "garbage" });
    assert.equal(r.status, 401); assert.equal((await r.json()).error, "invalid-token");
    r = await call("/session/list", { method: "GET", origin: "https://evil.example", token: "garbage" });
    assert.equal(r.status, 403); assert.equal((await r.json()).error, "origin");
    assert.equal(r.headers.get("access-control-allow-origin"), null);
    r = await call("/auth/methods/google", { method: "DELETE", origin: O1, token: "garbage" });
    assert.equal(r.status, 401);
    r = await call("/auth/account", { method: "DELETE", origin: O1 });
    assert.equal(r.status, 401); assert.equal((await r.json()).error, "no-token");
    r = await call("/session/list", { method: "GET", origin: O1, token: "garbage", env: { ...wEnv, DB: null } });
    assert.equal(r.status, 503); assert.equal((await r.json()).error, "not-configured");
    r = await call("/session/list", { method: "GET", origin: O1, token: "garbage", env: { ...wEnv, AUTH_SIGNING_JWK: "" } });
    assert.equal(r.status, 503); assert.equal((await r.json()).error, "not-configured");
    r = await call("/auth/password/signup", { origin: O1, body: { email: "x@example.com", password: "Good-Passw0rd" }, env: { ...wEnv, DB: null } });
    assert.equal(r.status, 503); assert.equal((await r.json()).error, "not-configured");

    // ---- メール未設定（RESEND_API_KEY なし）は fail-closed: 503 mail-not-configured ----
    const noMailEnv = { ...wEnv, RESEND_API_KEY: "" };
    mailMock.calls.length = 0;
    for (const [p, body] of [
      ["/auth/password/signup", { email: "nomail@example.com", password: "Good-Passw0rd-1" }],
      ["/auth/email/resend", { email: "nomail@example.com" }],
      ["/auth/password/reset/request", { email: "nomail@example.com" }]
    ]) {
      r = await call(p, { origin: O1, body, env: noMailEnv });
      assert.equal(r.status, 503, p);
      const txt = await r.text();
      assert.ok(txt.includes("mail-not-configured"), p);
      assert.equal(txt.includes("RESEND"), false, p);
    }
    assert.equal(mailMock.calls.length, 0);
    assert.equal(Array.from(db.creds.values()).some((c) => c.email === "nomail@example.com"), false);

    // ===== サインアップ → メール確認 → ログイン =====
    const SU_EMAIL = "signup1@example.com";
    const SU_PASSWORD = "Signup-Passw0rd-1!";
    mailMock.calls.length = 0;
    // 入力の不備（メール形式・弱いパスワード）
    r = await call("/auth/password/signup", { origin: O1, body: { email: "not-an-email", password: SU_PASSWORD } });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "invalid-request");
    r = await call("/auth/password/signup", { origin: O1, body: { email: SU_EMAIL, password: "short" } });
    assert.equal(r.status, 400); jb = await r.json(); assert.equal(jb.error, "invalid-password"); assert.equal(jb.reason, "too-short");
    r = await call("/auth/password/signup", { origin: O1, body: { email: SU_EMAIL, password: SU_EMAIL } });
    assert.equal((await r.json()).reason, "same-as-email");
    r = await call("/auth/password/signup", { origin: O1, body: { email: SU_EMAIL, password: "x".repeat(129) } });
    assert.equal((await r.json()).reason, "too-long");
    r = await call("/auth/password/signup", { origin: O1, env: wEnv, body: "{not json" });
    assert.equal(r.status, 400);
    assert.equal(mailMock.calls.length, 0);

    // 正常: 200 { ok: true }・確認メール 1 通・資格情報は signup_pending・D1 にはハッシュだけ
    r = await call("/auth/password/signup", { origin: O1, body: { email: " Signup1@Example.COM ", password: SU_PASSWORD } });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(r.headers.get("access-control-allow-origin"), O1);
    assert.equal(r.headers.get("strict-transport-security"), HSTS);
    assert.equal(mailMock.calls.length, 1);
    mail = lastMail();
    assert.equal(mail.auth, "Bearer " + wEnv.RESEND_API_KEY);
    assert.equal(mail.body.from, wEnv.AUTH_MAIL_FROM);
    assert.deepEqual(mail.body.to, [SU_EMAIL]);
    assert.match(mail.body.subject, /メールアドレスの確認/);
    assert.ok(mail.body.text.includes("https://account.sk-hub.jp/account/id/verify/?token="));
    const verifyToken1 = tokenFromMail(mail);
    assert.equal(isEmailTokenFormat(verifyToken1), true);
    const suCred = Array.from(db.creds.values()).find((c) => c.email === SU_EMAIL);
    assert.ok(suCred);
    assert.match(suCred.uid, /^hubid_[A-Za-z0-9_-]{22}$/);
    assert.equal(suCred.source, "signup_pending");
    assert.equal(await verifyPassword(SU_PASSWORD, suCred), true);
    assert.equal(JSON.stringify(suCred).includes(SU_PASSWORD), false, "D1 に平文のパスワードを保存しない");
    const et1Hash = await sha(verifyToken1);
    assert.equal(db.emailTokens.has(verifyToken1), false, "D1 に生のトークンを保存しない");
    const et1 = db.emailTokens.get(et1Hash);
    assert.ok(et1);
    assert.equal(et1.purpose, "verify_email"); assert.equal(et1.uid, suCred.uid); assert.equal(et1.email, SU_EMAIL); assert.equal(et1.used_at, null);
    assert.equal(et1.expires_at - et1.created_at, 24 * 3600);
    assert.equal(JSON.stringify(Array.from(db.emailTokens.values())).includes(verifyToken1), false);
    assert.equal(JSON.stringify(mail.body).includes(wEnv.RESEND_API_KEY), false);

    // 未確認のあいだはログインできない（正しいパスワードなら 403 email-not-verified、誤りは 401 invalid-credentials）
    setFsDocs({ ["accounts/" + suCred.uid]: { region: "jp" } });
    r = await call("/auth/password/login", { origin: O1, body: { email: SU_EMAIL, password: SU_PASSWORD } });
    assert.equal(r.status, 403); assert.equal((await r.json()).error, "email-not-verified");
    r = await call("/auth/password/login", { origin: O1, body: { email: SU_EMAIL, password: "wrong-password-1" } });
    assert.equal(r.status, 401); assert.equal((await r.json()).error, "invalid-credentials");
    assert.equal(Array.from(db.rows.values()).some((row) => row.uid === suCred.uid), false, "未確認ではセッションを作らない");

    // メール確認: 形式違い・存在しないトークン・期限切れ → 400、正常 → 200、2 回目 → token-used
    r = await call("/auth/email/verify", { origin: O1, body: { token: "garbage" } });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "invalid-token");
    r = await call("/auth/email/verify", { origin: O1, body: { token: "et_" + "a".repeat(43) } });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "invalid-token");
    const savedEt1Exp = db.emailTokens.get(et1Hash).expires_at;
    db.emailTokens.get(et1Hash).expires_at = nowS() - 1;
    r = await call("/auth/email/verify", { origin: O1, body: { token: verifyToken1 } });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "token-expired");
    db.emailTokens.get(et1Hash).expires_at = savedEt1Exp;
    r = await call("/auth/email/verify", { origin: O1, body: { token: verifyToken1 } });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, verified: true });
    assert.equal(db.creds.get(suCred.uid).source, "signup");
    assert.ok(db.emailTokens.get(et1Hash).used_at != null);
    r = await call("/auth/email/verify", { origin: O1, body: { token: verifyToken1 } });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "token-used");
    // 確認後は既存の /auth/password/login でそのままログインできる
    r = await call("/auth/password/login", { origin: O1, body: { email: SU_EMAIL, password: SU_PASSWORD } });
    assert.equal(r.status, 200);
    jb = await r.json();
    assert.equal(jb.uid, suCred.uid); assert.equal(jb.login_provider, "hub_id"); assert.equal(jb.migrated, false);

    // ===== 確認メールの再送 =====
    mailMock.calls.length = 0;
    const SU2_EMAIL = "signup2@example.com";
    r = await call("/auth/password/signup", { origin: O1, body: { email: SU2_EMAIL, password: SU_PASSWORD } });
    assert.equal(r.status, 200);
    const verifyTokenA = tokenFromMail(lastMail());
    mailMock.calls.length = 0;
    r = await call("/auth/email/resend", { origin: O1, body: { email: SU2_EMAIL } });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
    assert.equal(mailMock.calls.length, 1);
    const verifyTokenB = tokenFromMail(lastMail());
    assert.notEqual(verifyTokenA, verifyTokenB);
    // 前のトークンは新しい発行で無効になった（単回消費の前でも使えない）
    r = await call("/auth/email/verify", { origin: O1, body: { token: verifyTokenA } });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "token-used");
    // 存在しないメール・確認済みのメールには送らないが、応答は同じ 200
    mailMock.calls.length = 0;
    r = await call("/auth/email/resend", { origin: O1, body: { email: "nobody@example.com" } });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
    r = await call("/auth/email/resend", { origin: O1, body: { email: SU_EMAIL } });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
    assert.equal(mailMock.calls.length, 0);
    r = await call("/auth/email/resend", { origin: O1, body: { email: "not-an-email" } });
    assert.equal(r.status, 400);
    // 新しいトークンで確認できる
    r = await call("/auth/email/verify", { origin: O1, body: { token: verifyTokenB } });
    assert.equal(r.status, 200);

    // ===== サインアップの列挙防止（既存メールでも同じ 200） =====
    mailMock.calls.length = 0;
    const credsBefore = db.creds.size;
    r = await call("/auth/password/signup", { origin: O1, body: { email: SU_EMAIL, password: "Another-Passw0rd-9!" } });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
    assert.equal(db.creds.size, credsBefore, "既存メールで資格情報を作り直さない");
    assert.equal(mailMock.calls.length, 1);
    assert.deepEqual(lastMail().body.to, [SU_EMAIL]);
    assert.match(lastMail().body.subject, /登録について/);
    assert.equal(await verifyPassword(SU_PASSWORD, db.creds.get(suCred.uid)), true, "既存のパスワードは変わらない");
    // 未確認のサインアップが残っているメール → 同じ 200 で確認メールを送り直す
    mailMock.calls.length = 0;
    const SU3_EMAIL = "signup3@example.com";
    r = await call("/auth/password/signup", { origin: O1, body: { email: SU3_EMAIL, password: SU_PASSWORD } });
    assert.equal(r.status, 200);
    const v3a = tokenFromMail(lastMail());
    mailMock.calls.length = 0;
    r = await call("/auth/password/signup", { origin: O1, body: { email: SU3_EMAIL, password: SU_PASSWORD } });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
    assert.equal(mailMock.calls.length, 1);
    assert.match(lastMail().body.subject, /メールアドレスの確認/);
    assert.notEqual(tokenFromMail(lastMail()), v3a);
    // Phase 6 PR 6-15: サインアップのメール重複は D1（auth_credentials・auth_identities）だけで見る。
    //   Firebase のメール照合（accounts:lookup）は呼ばない（Firebase の障害でも 502 にならない）
    {
      const fbLookupBeforeSignup = fbLookupCalls;
      mailMock.calls.length = 0;
      r = await call("/auth/password/signup", { origin: O1, body: { email: "fbonly@example.com", password: SU_PASSWORD } });
      assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
      assert.equal(fbLookupCalls, fbLookupBeforeSignup, "サインアップは Firebase のメール照合を呼ばない");
      assert.equal(mailMock.calls.length, 1);
      const fbOnlyCred = Array.from(db.creds.values()).find((c) => c.email === "fbonly@example.com");
      assert.ok(fbOnlyCred); assert.equal(fbOnlyCred.source, "signup_pending");
      // SA・FIREBASE・INTERNAL_KEY が未設定の環境でも、サインアップは D1 だけで 200
      const bareEnv = { ...wEnv, SA_PRIVATE_KEY: "", SA_EMAIL: "", FIREBASE_PROJECT: "", FIREBASE_API_KEY: "", INTERNAL_KEY: "" };
      mailMock.calls.length = 0;
      r = await call("/auth/password/signup", { origin: O1, body: { email: "bare-signup@example.com", password: SU_PASSWORD }, env: bareEnv });
      assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
      assert.equal(mailMock.calls.length, 1);
      db.creds.delete(fbOnlyCred.uid);
      for (const [uid, c] of Array.from(db.creds)) if (c.email === "bare-signup@example.com") db.creds.delete(uid);
    }
    // メールが送れなかったとき（Resend 500）→ 502 mail-failed で、作った資格情報とトークンは取り消す
    mailMock.status = 500;
    mailMock.calls.length = 0;
    const SU4_EMAIL = "signup4@example.com";
    const loggedSignupFail = [];
    const origErrorSignup = console.error;
    console.error = (...a) => { loggedSignupFail.push(a.map(String).join(" ")); };
    try {
      r = await call("/auth/password/signup", { origin: O1, body: { email: SU4_EMAIL, password: SU_PASSWORD } });
    } finally { console.error = origErrorSignup; }
    assert.equal(r.status, 502); assert.equal((await r.json()).error, "mail-failed");
    assert.equal(loggedSignupFail.join("\n").includes(wEnv.RESEND_API_KEY), false, "API キーをログに出さない");
    assert.equal(loggedSignupFail.join("\n").includes(SU_PASSWORD), false, "パスワードをログに出さない");
    assert.equal(Array.from(db.creds.values()).some((c) => c.email === SU4_EMAIL), false);
    assert.equal(Array.from(db.emailTokens.values()).some((t) => t.email === SU4_EMAIL), false);
    mailMock.status = 200;

    // ===== パスワード再設定 =====
    mailMock.calls.length = 0;
    r = await call("/auth/password/reset/request", { origin: O1, body: { email: "ghost@example.com" } });
    assert.equal(r.status, 200);
    const ghostBody = await r.json();
    assert.deepEqual(ghostBody, { ok: true });
    assert.equal(mailMock.calls.length, 0, "存在しないメールには送らない");
    // セッションを 1 本作っておく（confirm で失効することを確かめる）
    r = await call("/auth/password/login", { origin: O1, body: { email: SU_EMAIL, password: SU_PASSWORD } });
    assert.equal(r.status, 200);
    const suLogin1 = await r.json();
    const suSid1 = sidOf(suLogin1.access_token);
    const suRt1 = cookieValueOf(r);
    // 存在するメール → 同じ 200 の形で、メールが 1 通届く
    r = await call("/auth/password/reset/request", { origin: O1, body: { email: " Signup1@Example.com " } });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), ghostBody);
    assert.equal(mailMock.calls.length, 1);
    mail = lastMail();
    assert.deepEqual(mail.body.to, [SU_EMAIL]);
    assert.match(mail.body.subject, /パスワードの再設定/);
    assert.ok(mail.body.text.includes("https://account.sk-hub.jp/account/id/reset/?token="));
    const resetToken1 = tokenFromMail(mail);
    assert.equal(isEmailTokenFormat(resetToken1), true);
    assert.equal(db.emailTokens.has(resetToken1), false);
    const rth1 = await sha(resetToken1);
    let rtRow = db.emailTokens.get(rth1);
    assert.equal(rtRow.purpose, "reset_password");
    assert.equal(rtRow.uid, suCred.uid);
    assert.equal(rtRow.account_uid, suCred.uid);
    assert.equal(rtRow.expires_at - rtRow.created_at, 3600);

    // メール送信の障害（Resend 500）: 応答は 200 のまま（列挙防止）で、送れなかったトークンは無効にする
    mailMock.status = 500;
    mailMock.calls.length = 0;
    const loggedMailFail = [];
    const origError3 = console.error;
    console.error = (...a) => { loggedMailFail.push(a.map(String).join(" ")); };
    try {
      r = await call("/auth/password/reset/request", { origin: O1, body: { email: SU_EMAIL } });
    } finally { console.error = origError3; }
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
    assert.equal(mailMock.calls.length, 1);
    const failedResetToken = tokenFromMail(lastMail());
    assert.ok(db.emailTokens.get(await sha(failedResetToken)).used_at != null, "送れなかったトークンは無効にする");
    r = await call("/auth/password/reset/confirm", { origin: O1, body: { token: failedResetToken, new_password: "Nope-Nope-Nope-1!" } });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "token-used");
    assert.equal(loggedMailFail.join("\n").includes(wEnv.RESEND_API_KEY), false, "API キーをログに出さない");
    assert.equal(loggedMailFail.join("\n").includes(failedResetToken), false, "トークンをログに出さない");
    assert.equal(loggedMailFail.join("\n").includes(SU_EMAIL), false, "メールをログに出さない");
    mailMock.status = 200;

    // 新しい再設定トークンを取り直す（前のトークンは新しい発行で無効）
    mailMock.calls.length = 0;
    r = await call("/auth/password/reset/request", { origin: O1, body: { email: SU_EMAIL } });
    assert.equal(r.status, 200);
    const resetToken2 = tokenFromMail(lastMail());
    assert.notEqual(resetToken2, resetToken1);
    const rth2 = await sha(resetToken2);
    r = await call("/auth/password/reset/confirm", { origin: O1, body: { token: resetToken1, new_password: "Another-Passw0rd-2!" } });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "token-used", "前のトークンは使えない");

    // 期限切れ
    const savedRth2Exp = db.emailTokens.get(rth2).expires_at;
    db.emailTokens.get(rth2).expires_at = nowS() - 5;
    r = await call("/auth/password/reset/confirm", { origin: O1, body: { token: resetToken2, new_password: "Reset-Passw0rd-1!" } });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "token-expired");
    db.emailTokens.get(rth2).expires_at = savedRth2Exp;

    // 弱い新しいパスワード → 400（トークンは消費されない）
    r = await call("/auth/password/reset/confirm", { origin: O1, body: { token: resetToken2, new_password: "short" } });
    assert.equal(r.status, 400); jb = await r.json(); assert.equal(jb.error, "invalid-password"); assert.equal(jb.reason, "too-short");
    assert.equal(db.emailTokens.get(rth2).used_at, null);

    // 正常: パスワードが変わり、その人の既存セッションが全失効する
    r = await call("/auth/password/reset/confirm", { origin: O1, body: { token: resetToken2, new_password: "Reset-Passw0rd-1!" } });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
    assert.ok(db.emailTokens.get(rth2).used_at != null);
    assert.equal(await verifyPassword("Reset-Passw0rd-1!", db.creds.get(suCred.uid)), true);
    assert.equal(await verifyPassword(SU_PASSWORD, db.creds.get(suCred.uid)), false);
    assert.ok(db.rows.get(suSid1).revoked_at != null, "再設定で既存のセッションが失効する");
    r = await call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${suRt1}` });
    assert.equal(r.status, 401, "失効したセッションの refresh は通らない");
    // 単回消費: 同じトークンはもう使えない
    r = await call("/auth/password/reset/confirm", { origin: O1, body: { token: resetToken2, new_password: "Another-Passw0rd-3!" } });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "token-used");
    // 古いパスワードではログインできず、新しいパスワードではログインできる
    r = await call("/auth/password/login", { origin: O1, body: { email: SU_EMAIL, password: SU_PASSWORD } });
    assert.equal(r.status, 401);
    r = await call("/auth/password/login", { origin: O1, body: { email: SU_EMAIL, password: "Reset-Passw0rd-1!" } });
    assert.equal(r.status, 200);

    // 同時消費（CAS）: 同じトークンで 2 本同時に confirm → 片方だけ 200、もう片方は 400 token-used
    mailMock.calls.length = 0;
    r = await call("/auth/password/reset/request", { origin: O1, body: { email: SU_EMAIL } });
    assert.equal(r.status, 200);
    const resetToken3 = tokenFromMail(lastMail());
    const [cc1, cc2] = await Promise.all([
      call("/auth/password/reset/confirm", { origin: O1, body: { token: resetToken3, new_password: "Concurrent-Pass-1!" } }),
      call("/auth/password/reset/confirm", { origin: O1, body: { token: resetToken3, new_password: "Concurrent-Pass-2!" } })
    ]);
    assert.deepEqual([cc1.status, cc2.status].sort(), [200, 400]);
    const ccLoser = cc1.status === 400 ? cc1 : cc2;
    assert.equal((await ccLoser.json()).error, "token-used");
    const cc1Ok = await verifyPassword("Concurrent-Pass-1!", db.creds.get(suCred.uid));
    const cc2Ok = await verifyPassword("Concurrent-Pass-2!", db.creds.get(suCred.uid));
    assert.equal(cc1Ok !== cc2Ok, true, "勝ったほうのパスワードだけが有効");
    let suPassword = cc1Ok ? "Concurrent-Pass-1!" : "Concurrent-Pass-2!";

    // ===== 再認証・パスワード変更（ログイン中の API） =====
    r = await call("/auth/password/login", { origin: O1, body: { email: SU_EMAIL, password: suPassword } });
    assert.equal(r.status, 200);
    let l1 = await r.json();
    const token1 = l1.access_token;
    const sid1 = sidOf(token1);
    r = await call("/auth/password/login", { origin: O1, body: { email: SU_EMAIL, password: suPassword } });
    assert.equal(r.status, 200);
    let l2 = await r.json();
    const sid2 = sidOf(l2.access_token);

    // 再認証（パスワード）: 誤り 401・空 400・トークンなし 401・正常 200 で auth_time が更新され新しいアクセストークン
    r = await call("/auth/reauth/password", { origin: O1, token: token1, body: { password: "wrong-password-xx" } });
    assert.equal(r.status, 401); assert.equal((await r.json()).error, "invalid-credentials");
    r = await call("/auth/reauth/password", { origin: O1, token: token1, body: {} });
    assert.equal(r.status, 400);
    r = await call("/auth/reauth/password", { origin: O1, body: { password: suPassword } });
    assert.equal(r.status, 401); assert.equal((await r.json()).error, "no-token");
    r = await call("/auth/reauth/password", { origin: O1, token: token1, body: { password: suPassword } });
    assert.equal(r.status, 200);
    let rb = await r.json();
    assert.equal(rb.ok, true); assert.equal(rb.token_type, "Bearer");
    const reauthClaims = b64urlJson(rb.access_token.split(".")[1]);
    assert.equal(reauthClaims.sub, suCred.uid); assert.equal(reauthClaims.sid, sid1);
    assert.ok(reauthClaims.auth_time >= nowS() - 2);
    assert.equal(Number(db.rows.get(sid1).auth_time), reauthClaims.auth_time);
    assert.equal(JSON.stringify(rb).includes(suPassword), false);
    const token1b = rb.access_token;
    assert.equal((await verifyAuthToken(wEnv, token1b, { jwks: await localPublicJwks(wEnv) })).sid, sid1);

    // パスワード変更: auth_time が古い（再認証から 4 分超）＋現在のパスワードなし → 403 reauth-required
    db.rows.get(sid1).auth_time = nowS() - 600;
    r = await call("/auth/password/change", { origin: O1, token: token1b, body: { new_password: "Changed-Passw0rd-1!" } });
    assert.equal(r.status, 403); assert.equal((await r.json()).error, "reauth-required");
    // 現在のパスワードが誤り → 401
    r = await call("/auth/password/change", { origin: O1, token: token1b, body: { current_password: "wrong-pw-1234", new_password: "Changed-Passw0rd-1!" } });
    assert.equal(r.status, 401); assert.equal((await r.json()).error, "invalid-credentials");
    // 弱い新しいパスワード → 400
    r = await call("/auth/password/change", { origin: O1, token: token1b, body: { current_password: suPassword, new_password: "short" } });
    assert.equal(r.status, 400); assert.equal((await r.json()).reason, "too-short");
    // 正常（現在のパスワード＋revoke_others: true）→ 200・他のセッション（sid2）だけ失効
    r = await call("/auth/password/change", { origin: O1, token: token1b, body: { current_password: suPassword, new_password: "Changed-Passw0rd-1!", revoke_others: true } });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, revoked_others: true });
    assert.ok(db.rows.get(sid2).revoked_at != null, "revoke_others で他のセッションが失効");
    assert.equal(db.rows.get(sid1).revoked_at, null, "今のセッションは残る");
    assert.equal(await verifyPassword("Changed-Passw0rd-1!", db.creds.get(suCred.uid)), true);
    assert.equal(await verifyPassword(suPassword, db.creds.get(suCred.uid)), false);
    // 新しいパスワードでログインできる（セッションは新しい auth_time で作られる）
    r = await call("/auth/password/login", { origin: O1, body: { email: SU_EMAIL, password: "Changed-Passw0rd-1!" } });
    assert.equal(r.status, 200);
    const l3 = await r.json();
    const token3 = l3.access_token;
    const sid3 = sidOf(token3);
    // 最近の再認証（ログイン直後）なら、現在のパスワードなしで変えられる（revoke_others なし → 他セッションは残る）
    r = await call("/auth/password/change", { origin: O1, token: token3, body: { new_password: "Changed-Passw0rd-2!" } });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, revoked_others: false });
    assert.equal(db.rows.get(sid1).revoked_at, null);
    assert.equal(await verifyPassword("Changed-Passw0rd-2!", db.creds.get(suCred.uid)), true);
    suPassword = "Changed-Passw0rd-2!";
    // パスワード資格情報が無いアカウント（Google だけ）のセッション → 409 no-password（他人の資格情報には触れない）
    r = await call("/session/exchange", { origin: O1, token: fbToken("uid-google-only-1", { email: "gonly@example.com", provider: "google.com" }) });
    assert.equal(r.status, 200);

    // ===== メールアドレス変更 =====
    // 同じメール → 400 same-email ／ 不正 → 400
    r = await call("/auth/email/change/request", { origin: O1, token: token3, body: { new_email: SU_EMAIL, current_password: suPassword } });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "same-email");
    r = await call("/auth/email/change/request", { origin: O1, token: token3, body: { new_email: "bad", current_password: suPassword } });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "invalid-request");
    // 現在のパスワードが違う → 401
    r = await call("/auth/email/change/request", { origin: O1, token: token3, body: { new_email: "new-addr@example.com", current_password: "nope-nope" } });
    assert.equal(r.status, 401); assert.equal((await r.json()).error, "invalid-credentials");
    // 最近の再認証も現在のパスワードもない → 403 reauth-required
    db.rows.get(sid3).auth_time = nowS() - 600;
    r = await call("/auth/email/change/request", { origin: O1, token: token3, body: { new_email: "new-addr@example.com" } });
    assert.equal(r.status, 403); assert.equal((await r.json()).error, "reauth-required");
    r = await call("/auth/email/change/request", { origin: O1, token: token3, body: { new_email: "new-addr@example.com" }, env: { ...wEnv, RESEND_API_KEY: "" } });
    assert.equal(r.status, 503); assert.equal((await r.json()).error, "mail-not-configured");
    // すでに使われているメール（hub1@example.com は D1 に資格情報がある）→ 200 だが送らない
    mailMock.calls.length = 0;
    r = await call("/auth/email/change/request", { origin: O1, token: token3, body: { new_email: "hub1@example.com", current_password: suPassword } });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
    assert.equal(mailMock.calls.length, 0);
    // 正常: 新しいメールに確認メール
    const NEW_EMAIL = "su-new@example.com";
    r = await call("/auth/email/change/request", { origin: O1, token: token3, body: { new_email: " Su-New@Example.com ", current_password: suPassword } });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
    assert.equal(mailMock.calls.length, 1);
    mail = lastMail();
    assert.deepEqual(mail.body.to, [NEW_EMAIL]);
    assert.match(mail.body.subject, /メールアドレスの変更/);
    assert.ok(mail.body.text.includes("change_email_token="));
    const changeToken = tokenFromMail(mail);
    assert.equal(isEmailTokenFormat(changeToken), true);
    assert.equal(db.creds.get(suCred.uid).email, SU_EMAIL, "confirm までは変わらない");
    // 期限切れ
    const cth = await sha(changeToken);
    const savedCthExp = db.emailTokens.get(cth).expires_at;
    db.emailTokens.get(cth).expires_at = nowS() - 1;
    r = await call("/auth/email/change/confirm", { origin: O1, body: { token: changeToken } });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "token-expired");
    db.emailTokens.get(cth).expires_at = savedCthExp;
    // 正常: confirm → 資格情報のメールが新しいものに・有効な hub_id セッションのメールもそろう
    r = await call("/auth/email/change/confirm", { origin: O1, body: { token: changeToken } });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, changed: true });
    assert.equal(db.creds.get(suCred.uid).email, NEW_EMAIL);
    assert.equal(db.rows.get(sid3).email, NEW_EMAIL);
    assert.equal(db.rows.get(sid1).email, NEW_EMAIL);
    // 単回消費
    r = await call("/auth/email/change/confirm", { origin: O1, body: { token: changeToken } });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "token-used");
    // 新しいメールでログインできる（古いメールでは 401。D1 に居ないので Firebase 照合に落ち、そこでも不一致）
    fbSignInMode = "invalid";
    r = await call("/auth/password/login", { origin: O1, body: { email: SU_EMAIL, password: suPassword } });
    assert.equal(r.status, 401);
    r = await call("/auth/password/login", { origin: O1, body: { email: NEW_EMAIL, password: suPassword } });
    assert.equal(r.status, 200);
    const l4 = await r.json();
    const token4 = l4.access_token;
    const sid4 = sidOf(token4);

    // 別アカウントの Google セッションは、同じメールの資格情報を触れない（409 no-password）
    r = await call("/session/exchange", { origin: O1, token: fbToken("uid-google-only-1", { email: NEW_EMAIL, provider: "google.com" }) });
    assert.equal(r.status, 200);
    const otherToken1 = (await r.json()).access_token;
    r = await call("/auth/reauth/password", { origin: O1, token: otherToken1, body: { password: suPassword } });
    assert.equal(r.status, 409); assert.equal((await r.json()).error, "no-password");

    // ===== セッション一覧・個別失効・全失効 =====
    // Google の連携を 1 件足し、Google 扱いのセッションも 1 本作る（/session/exchange は互換のまま）
    db.identities.set("google:sub-su1", { provider: "google", subject: "sub-su1", account_uid: suCred.uid, email: NEW_EMAIL, created_at: nowS() - 100, updated_at: nowS() - 100 });
    r = await call("/session/exchange", { origin: O1, token: fbToken(suCred.uid, { email: NEW_EMAIL, provider: "google.com" }) });
    assert.equal(r.status, 200);
    const gl1 = await r.json();
    const tokenG1 = gl1.access_token;
    const sidG1 = sidOf(tokenG1);
    const rtG1 = cookieValueOf(r);
    assert.notEqual(sidG1, sid4);

    r = await call("/session/list", { method: "GET", origin: O1, token: token4 });
    assert.equal(r.status, 200);
    const listBody = await r.json();
    assert.equal(Array.isArray(listBody.sessions), true);
    const sidMap = new Map(listBody.sessions.map((s) => [s.sid, s]));
    assert.equal(sidMap.get(sid4).current, true);
    assert.equal(sidMap.get(sid4).provider, "hub_id");
    assert.equal(sidMap.get(sid4).email, NEW_EMAIL);
    assert.equal(sidMap.get(sidG1).current, false);
    assert.equal(sidMap.get(sidG1).provider, "google");
    assert.equal(sidMap.get(sidG1).email_verified, true);
    assert.equal(sidMap.has(sid3), true, "他の有効なセッションも一覧に出る");
    // refresh_hash は一覧に出さない
    assert.equal(JSON.stringify(listBody).includes("refresh_hash"), false);
    for (const s of listBody.sessions) assert.deepEqual(Object.keys(s).sort(), ["auth_time", "created_at", "current", "email", "email_verified", "expires_at", "last_refreshed_at", "provider", "sid"]);

    // 別アカウント（hub1）のセッションを作り、他人のセッションは失効できない（404）ことを確かめる
    setFsDocs({
      ["accounts/" + suCred.uid]: { region: "jp" },
      "accounts/uid-hub1": { region: "jp" }
    });
    r = await call("/auth/password/login", { origin: O1, body: { email: "hub1@example.com", password: "S3cret-Passw0rd!" } });
    assert.equal(r.status, 200);
    const h1 = await r.json();
    const sidOther = sidOf(h1.access_token);
    assert.notEqual(sidOther, sid4);
    r = await call("/session/" + sidOther, { method: "DELETE", origin: O1, token: token4 });
    assert.equal(r.status, 404); assert.equal((await r.json()).error, "not-found");
    assert.equal(db.rows.get(sidOther).revoked_at, null, "他人のセッションは失効しない");

    // 個別失効: 自分の Google セッションを失効 → その refresh とアクセストークンが使えなくなる
    r = await call("/session/" + sidG1, { method: "DELETE", origin: O1, token: token4 });
    assert.equal(r.status, 200);
    let rvBody = await r.json();
    assert.equal(rvBody.ok, true); assert.equal(rvBody.current, false);
    assert.equal(rvBody.sid, sidG1);
    assert.ok(db.rows.get(sidG1).revoked_at != null);
    r = await call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${rtG1}` });
    assert.equal(r.status, 401); assert.equal((await r.json()).error, "session-revoked");
    r = await call("/session/list", { method: "GET", origin: O1, token: tokenG1 });
    assert.equal(r.status, 401); assert.equal((await r.json()).error, "session-revoked");
    r = await call("/session/list", { method: "GET", origin: O1, token: token4 });
    assert.equal((await r.json()).sessions.some((s) => s.sid === sidG1), false, "失効したセッションは一覧から消える");
    // もう一度失効させても 200（冪等）
    r = await call("/session/" + sidG1, { method: "DELETE", origin: O1, token: token4 });
    assert.equal(r.status, 200);

    // 全失効（keep_current: true）: 今のセッションだけ残る
    r = await call("/auth/password/login", { origin: O1, body: { email: NEW_EMAIL, password: suPassword } });
    assert.equal(r.status, 200);
    const lB = await r.json();
    const sidB = sidOf(lB.access_token);
    r = await call("/session/revoke-all", { origin: O1, token: token4, body: { keep_current: true } });
    assert.equal(r.status, 200);
    let raBody = await r.json();
    assert.equal(raBody.ok, true); assert.equal(raBody.kept_current, true);
    assert.ok(raBody.revoked_sessions >= 1);
    assert.ok(db.rows.get(sidB).revoked_at != null);
    assert.equal(db.rows.get(sid4).revoked_at, null);
    // 全失効（既定）: 今のセッションも含めて失効し、Cookie を消す
    r = await call("/auth/password/login", { origin: O1, body: { email: NEW_EMAIL, password: suPassword } });
    assert.equal(r.status, 200);
    const lC = await r.json();
    const sidC = sidOf(lC.access_token);
    r = await call("/session/revoke-all", { origin: O1, token: token4 });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
    assert.match(setCookieOf(r), /^__Host-sk_auth_rt=;.*Max-Age=0/);
    assert.ok(db.rows.get(sidC).revoked_at != null);
    assert.ok(db.rows.get(sid4).revoked_at != null);
    assert.ok(db.rows.get(sid3).revoked_at != null);
    r = await call("/session/list", { method: "GET", origin: O1, token: token4 });
    assert.equal(r.status, 401); assert.equal((await r.json()).error, "session-revoked");

    // 期限切れのセッションのアクセストークンは使えない（401 session-expired）
    r = await call("/auth/password/login", { origin: O1, body: { email: NEW_EMAIL, password: suPassword } });
    assert.equal(r.status, 200);
    const lD = await r.json();
    const tokenD = lD.access_token;
    const sidD = sidOf(tokenD);
    const savedExpD = db.rows.get(sidD).expires_at;
    db.rows.get(sidD).expires_at = nowS() - 1;
    r = await call("/session/list", { method: "GET", origin: O1, token: tokenD });
    assert.equal(r.status, 401); assert.equal((await r.json()).error, "session-expired");
    db.rows.get(sidD).expires_at = savedExpD;
    // セッションはあるがアクセストークンの sub が違う（別の人の uid を名乗る）→ 401 invalid-token
    const forged = await signJwt(wEnv, buildAccessClaims({
      uid: "uid-someone-else", email: NEW_EMAIL, emailVerified: true, loginProvider: "hub_id",
      sid: sidD, now: nowS(), ttl: 900, issuer: wEnv.AUTH_ISSUER, audience: wEnv.AUTH_AUDIENCE
    }));
    r = await call("/session/list", { method: "GET", origin: O1, token: forged });
    assert.equal(r.status, 401); assert.equal((await r.json()).error, "invalid-token");

    // ===== ログイン手段の一覧・解除 =====
    r = await call("/auth/methods", { method: "GET", origin: O1, token: tokenD });
    assert.equal(r.status, 200);
    const m1 = await r.json();
    assert.equal(m1.count, 2);
    assert.deepEqual(m1.methods.map((x) => x.provider).sort(), ["google", "password"]);
    assert.equal(m1.methods.find((x) => x.provider === "password").email, NEW_EMAIL);
    assert.equal(m1.methods.find((x) => x.provider === "google").email, NEW_EMAIL);
    assert.equal(JSON.stringify(m1).includes("sub-su1"), false, "subject は外に出さない");
    // 最近の再認証なし（auth_time が古い）→ 403 reauth-required（解除しない）
    db.rows.get(sidD).auth_time = nowS() - 600;
    r = await call("/auth/methods/google", { method: "DELETE", origin: O1, token: tokenD });
    assert.equal(r.status, 403); assert.equal((await r.json()).error, "reauth-required");
    assert.ok(db.identities.has("google:sub-su1"));
    // 再認証してから解除
    r = await call("/auth/reauth/password", { origin: O1, token: tokenD, body: { password: suPassword } });
    assert.equal(r.status, 200);
    const tokenDb = (await r.json()).access_token;
    // Google 扱いのセッションも 1 本作っておく
    r = await call("/session/exchange", { origin: O1, token: fbToken(suCred.uid, { email: NEW_EMAIL, provider: "google.com" }) });
    assert.equal(r.status, 200);
    const gl2 = await r.json();
    const tokenG2 = gl2.access_token;
    const sidG2 = sidOf(tokenG2);
    r = await call("/auth/methods/google", { method: "DELETE", origin: O1, token: tokenDb });
    assert.equal(r.status, 200);
    let um = await r.json();
    assert.equal(um.ok, true); assert.equal(um.provider, "google"); assert.equal(um.current_session_ended, false);
    assert.equal(db.identities.has("google:sub-su1"), false);
    assert.ok(db.rows.get(sidG2).revoked_at != null, "解除した手段のセッションは失効");
    assert.equal(db.rows.get(sidD).revoked_at, null);
    r = await call("/session/list", { method: "GET", origin: O1, token: tokenG2 });
    assert.equal(r.status, 401); assert.equal((await r.json()).error, "session-revoked");
    // もう無い手段 → 404 not-linked ／ 知らない手段 → 400 invalid-provider
    r = await call("/auth/methods/google", { method: "DELETE", origin: O1, token: tokenDb });
    assert.equal(r.status, 404); assert.equal((await r.json()).error, "not-linked");
    r = await call("/auth/methods/twitter", { method: "DELETE", origin: O1, token: tokenDb });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "invalid-provider");
    // 最後の 1 手段（password だけ）は解除できない → 409 last-method（資格情報は残る）
    r = await call("/auth/methods/password", { method: "DELETE", origin: O1, token: tokenDb });
    assert.equal(r.status, 409); assert.equal((await r.json()).error, "last-method");
    assert.ok(db.creds.get(suCred.uid));
    r = await call("/auth/methods", { method: "GET", origin: O1, token: tokenDb });
    assert.equal((await r.json()).count, 1);
    // Google をもう一度つないで、password を解除 → 200（残るのは google）。今の hub_id セッションは終わる
    db.identities.set("google:sub-su1", { provider: "google", subject: "sub-su1", account_uid: suCred.uid, email: NEW_EMAIL, created_at: nowS() - 50, updated_at: nowS() - 50 });
    r = await call("/auth/methods/password", { method: "DELETE", origin: O1, token: tokenDb });
    assert.equal(r.status, 200);
    um = await r.json();
    assert.equal(um.provider, "password"); assert.equal(um.current_session_ended, true);
    assert.match(setCookieOf(r), /Max-Age=0/);
    assert.equal(db.creds.get(suCred.uid), undefined);
    assert.ok(db.rows.get(sidD).revoked_at != null, "password でログインしたセッションは失効");
    r = await call("/session/list", { method: "GET", origin: O1, token: tokenDb });
    assert.equal(r.status, 401); assert.equal((await r.json()).error, "session-revoked");
    // 最後の 1 手段（google だけ）は解除できない → 409 last-method
    r = await call("/session/exchange", { origin: O1, token: fbToken(suCred.uid, { email: NEW_EMAIL, provider: "google.com" }) });
    assert.equal(r.status, 200);
    const tokenG3 = (await r.json()).access_token;
    r = await call("/auth/methods/google", { method: "DELETE", origin: O1, token: tokenG3 });
    assert.equal(r.status, 409); assert.equal((await r.json()).error, "last-method");
    assert.ok(db.identities.has("google:sub-su1"));
    r = await call("/auth/methods", { method: "GET", origin: O1, token: tokenG3 });
    assert.equal(r.status, 200);
    const m2 = await r.json();
    assert.equal(m2.count, 1); assert.equal(m2.methods[0].provider, "google");

    // ===== アカウント削除（DELETE /auth/account） =====
    const D_EMAIL = "delete-me@example.com";
    const D_PW = "Delete-Me-Pass-1!";
    mailMock.calls.length = 0;
    r = await call("/auth/password/signup", { origin: O1, body: { email: D_EMAIL, password: D_PW } });
    assert.equal(r.status, 200);
    const dVerify = tokenFromMail(lastMail());
    r = await call("/auth/email/verify", { origin: O1, body: { token: dVerify } });
    assert.equal(r.status, 200);
    const dCred = Array.from(db.creds.values()).find((c) => c.email === D_EMAIL);
    assert.ok(dCred);
    setFsDocs({
      ["accounts/" + suCred.uid]: { region: "jp" },
      "accounts/uid-hub1": { region: "jp" },
      ["accounts/" + dCred.uid]: { region: "jp" }
    });
    r = await call("/auth/password/login", { origin: O1, body: { email: D_EMAIL, password: D_PW } });
    assert.equal(r.status, 200);
    const dl = await r.json();
    const dToken = dl.access_token;
    const dSid = sidOf(dToken);
    const dRt = cookieValueOf(r);
    // refresh を 1 回して auth_refresh_history に行を作る
    r = await call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${dRt}` });
    assert.equal(r.status, 200);
    const dRt2 = cookieValueOf(r);
    assert.ok(Array.from(db.history.values()).some((h) => h.sid === dSid));
    // OAuth の連携を 1 件・メールトークンを 1 件作る
    db.identities.set("google:sub-del1", { provider: "google", subject: "sub-del1", account_uid: dCred.uid, email: D_EMAIL, created_at: nowS(), updated_at: nowS() });
    mailMock.calls.length = 0;
    r = await call("/auth/password/reset/request", { origin: O1, body: { email: D_EMAIL } });
    assert.equal(r.status, 200);
    assert.ok(Array.from(db.emailTokens.values()).some((t) => t.uid === dCred.uid && t.used_at == null));
    // 最近の再認証でないと削除できない（auth_time を古くする）→ 403 reauth-required（何も消さない）
    db.rows.get(dSid).auth_time = nowS() - 600;
    r = await call("/auth/account", { method: "DELETE", origin: O1, token: dToken });
    assert.equal(r.status, 403); assert.equal((await r.json()).error, "reauth-required");
    assert.ok(db.creds.get(dCred.uid));
    assert.ok(db.rows.get(dSid));
    // 再認証（パスワード）→ 新しいトークンで削除
    r = await call("/auth/reauth/password", { origin: O1, token: dToken, body: { password: D_PW } });
    assert.equal(r.status, 200);
    const dToken2 = (await r.json()).access_token;
    assert.equal((await verifyAuthToken(wEnv, dToken2, { jwks: await localPublicJwks(wEnv) })).uid, dCred.uid);
    const batchesBefore = db.batchCalls;
    r = await call("/auth/account", { method: "DELETE", origin: O1, token: dToken2 });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
    assert.match(setCookieOf(r), /^__Host-sk_auth_rt=;.*Max-Age=0/);
    // 5 表のデータが 1 回の batch（5 文）で消えた
    assert.equal(db.batchCalls, batchesBefore + 1, "アカウント削除は 1 回の batch");
    assert.equal(db.batchSizes[db.batchSizes.length - 1], 5, "5 つの表の削除を 1 つの batch に");
    assert.equal(db.rows.has(dSid), false);
    assert.equal(Array.from(db.rows.values()).some((row) => row.uid === dCred.uid), false);
    assert.equal(Array.from(db.history.values()).some((h) => h.sid === dSid), false);
    assert.equal(Array.from(db.emailTokens.values()).some((t) => t.uid === dCred.uid), false);
    assert.equal(db.identities.has("google:sub-del1"), false);
    assert.equal(db.creds.get(dCred.uid), undefined);
    // ほかのアカウント（suCred の google 連携）は消えていない
    assert.ok(db.identities.has("google:sub-su1"));
    // 削除後は refresh もアクセストークンも使えない・ログインもできない
    r = await call("/session/refresh", { origin: O1, cookie: `__Host-sk_auth_rt=${dRt2}` });
    assert.equal(r.status, 401);
    r = await call("/session/list", { method: "GET", origin: O1, token: dToken2 });
    assert.equal(r.status, 401);
    fbSignInMode = "invalid";
    r = await call("/auth/password/login", { origin: O1, body: { email: D_EMAIL, password: D_PW } });
    assert.equal(r.status, 401);

    // ===== 回数制限（メール単位のキー） =====
    const blockPrefix = (prefix) => ({ ...wEnv, RATE_LIMIT: { limit: async ({ key }) => ({ success: !String(key).startsWith(prefix) }) } });
    r = await call("/auth/password/signup", { origin: O1, body: { email: "rl@example.com", password: "Good-Passw0rd-1" }, env: blockPrefix("su:") });
    assert.equal(r.status, 429); assert.equal((await r.json()).error, "rate-limited");
    r = await call("/auth/email/resend", { origin: O1, body: { email: "rl@example.com" }, env: blockPrefix("ev:") });
    assert.equal(r.status, 429); assert.equal((await r.json()).error, "rate-limited");
    r = await call("/auth/password/reset/request", { origin: O1, body: { email: "rl@example.com" }, env: blockPrefix("rp:") });
    assert.equal(r.status, 429); assert.equal((await r.json()).error, "rate-limited");
    // pw: キーはパスワード照合の口（ログイン・変更・再認証）で共通。新しいアカウントで確かめる
    const RL_EMAIL = "rl-pw@example.com";
    mailMock.calls.length = 0;
    r = await call("/auth/password/signup", { origin: O1, body: { email: RL_EMAIL, password: "Rl-Passw0rd-1!" } });
    assert.equal(r.status, 200);
    r = await call("/auth/email/verify", { origin: O1, body: { token: tokenFromMail(lastMail()) } });
    assert.equal(r.status, 200);
    const rlCred = Array.from(db.creds.values()).find((c) => c.email === RL_EMAIL);
    assert.ok(rlCred);
    fsDocs.set("accounts/" + rlCred.uid, fsFields({}));
    r = await call("/auth/password/login", { origin: O1, body: { email: RL_EMAIL, password: "Rl-Passw0rd-1!" } });
    assert.equal(r.status, 200);
    const rlToken = (await r.json()).access_token;
    r = await call("/auth/reauth/password", { origin: O1, token: rlToken, body: { password: "Rl-Passw0rd-1!" }, env: blockPrefix("pw:") });
    assert.equal(r.status, 429); assert.equal((await r.json()).error, "rate-limited");
    r = await call("/auth/password/change", { origin: O1, token: rlToken, body: { current_password: "Rl-Passw0rd-1!", new_password: "Rl-Passw0rd-2!" }, env: blockPrefix("pw:") });
    assert.equal(r.status, 429);
    // 全体の IP 制限（routing）も新しいエンドポイントに効く
    r = await call("/auth/email/resend", { origin: O1, body: { email: "rl@example.com" }, env: limitedEnv });
    assert.equal(r.status, 429);

    // ===== 秘密値・パスワード・トークンがログにもレスポンスにも出ない =====
    const loggedNew = [];
    const origError4 = console.error;
    console.error = (...a) => { loggedNew.push(a.map(String).join(" ")); };
    try {
      r = await call("/auth/email/verify", { origin: O1, body: { token: "et_" + "z".repeat(43) } });
      r = await call("/auth/password/reset/confirm", { origin: O1, body: { token: "et_" + "z".repeat(43), new_password: "Whatever-Passw0rd-1" } });
      r = await call("/auth/password/signup", { origin: O1, body: { email: "log@example.com", password: "Zz-Log-Leak-New-9911" }, env: { ...wEnv, RESEND_API_KEY: "" } });
      r = await call("/auth/session/unknown", { origin: O1 });
    } finally { console.error = origError4; }
    const allLoggedNew = loggedNew.join("\n");
    for (const secret of [wEnv.RESEND_API_KEY, wEnv.INTERNAL_KEY, suPassword, "Zz-Log-Leak-New-9911", NEW_EMAIL, "et_" + "z".repeat(43)]) {
      assert.equal(allLoggedNew.includes(secret), false, "log leak: " + secret);
    }

    // ===== Phase 6 PR 6-16: 新 Auth の新規サインアップの受け皿（SK Hub ID → 初回 SK Hub Account 作成） =====
    {
      // Firebase を閉じたあとの環境（SA・Firebase のプロジェクト・API キーなし）
      const noFirebaseEnv = { ...wEnv, SA_PRIVATE_KEY: "", SA_EMAIL: "", FIREBASE_PROJECT: "", FIREBASE_API_KEY: "" };
      const S16_EMAIL = "signup16@example.com";
      const S16_PW = "Signup16-Passw0rd-1!";

      // 1) Firebase なしで サインアップ → メール確認 → ログイン まで進める（Firestore の対応表は引かない）
      mailMock.calls.length = 0;
      r = await call("/auth/password/signup", { origin: O1, body: { email: S16_EMAIL, password: S16_PW }, env: noFirebaseEnv });
      assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
      assert.equal(mailMock.calls.length, 1);
      const v16 = tokenFromMail(lastMail());
      assert.equal(isEmailTokenFormat(v16), true);
      // メール未確認のあいだは SA が無くても 403 email-not-verified（セッションは作らない）
      r = await call("/auth/password/login", { origin: O1, body: { email: S16_EMAIL, password: S16_PW }, env: noFirebaseEnv });
      assert.equal(r.status, 403); assert.equal((await r.json()).error, "email-not-verified");
      r = await call("/auth/email/verify", { origin: O1, body: { token: v16 }, env: noFirebaseEnv });
      assert.equal(r.status, 200);
      const c16 = Array.from(db.creds.values()).find((c) => c.email === S16_EMAIL);
      assert.ok(c16); assert.match(c16.uid, /^hubid_[A-Za-z0-9_-]{22}$/); assert.equal(c16.source, "signup");
      setFsDocs({});
      const fbCalls16 = fbSignInCalls;
      r = await call("/auth/password/login", { origin: O1, body: { email: S16_EMAIL, password: S16_PW }, env: noFirebaseEnv });
      assert.equal(r.status, 200);
      jb = await r.json();
      assert.equal(jb.uid, c16.uid, "identity_uid == sk_uid（旧 hub-id broker の /create-account と同じ規則）");
      assert.equal(jb.login_provider, "hub_id");
      assert.equal(jb.migrated, false);
      assert.equal(jb.new_account, true);
      assert.equal(fbSignInCalls, fbCalls16, "Firebase のパスワード照合にも問い合わせない");
      assert.equal(JSON.stringify(jb).includes(S16_PW), false, "パスワードはレスポンスに出さない");
      const c16Claims = b64urlJson(jb.access_token.split(".")[1]);
      assert.equal(c16Claims.sub, c16.uid);
      assert.equal(c16Claims.login_provider, "hub_id");
      assert.equal(c16Claims.hub_id, true);
      assert.equal(c16Claims.email_verified, true);
      assert.equal(c16Claims.google, undefined);
      assert.equal((await verifyAuthToken(wEnv, jb.access_token, { jwks: await localPublicJwks(wEnv) })).uid, c16.uid);
      const sid16 = sidOf(jb.access_token);
      assert.equal(db.rows.get(sid16).uid, c16.uid);
      assert.equal(db.rows.get(sid16).provider, "hub_id");
      assert.equal(db.rows.get(sid16).email, S16_EMAIL);
      assert.equal(isRefreshTokenFormat(cookieValueOf(r)), true);
      const token16 = jb.access_token;
      // このセッションでログイン中の API（/session/me・/auth/methods）が動く
      r = await call("/session/me", { method: "GET", origin: O1, token: token16 });
      assert.equal(r.status, 200);
      jb = await r.json();
      assert.equal(jb.uid, c16.uid); assert.equal(jb.login_provider, "hub_id"); assert.equal(jb.email_verified, true);
      r = await call("/auth/methods", { method: "GET", origin: O1, token: token16 });
      assert.equal(r.status, 200);
      jb = await r.json();
      assert.deepEqual(jb.methods.map((m) => m.provider), ["password"]);

      // 2) 2 回目以降も同じ sk_uid で 200（セッションはログインのたびに別）
      r = await call("/auth/password/login", { origin: O1, body: { email: S16_EMAIL, password: S16_PW }, env: noFirebaseEnv });
      assert.equal(r.status, 200);
      jb = await r.json();
      assert.equal(jb.uid, c16.uid);
      assert.notEqual(sidOf(jb.access_token), sid16);
      assert.equal(db.rows.get(sidOf(jb.access_token)).revoked_at, null);

      // 3) 誤ったパスワードは 401（セッションを作らない）
      const sessions16 = db.rows.size;
      r = await call("/auth/password/login", { origin: O1, body: { email: S16_EMAIL, password: "wrong-password-16" }, env: noFirebaseEnv });
      assert.equal(r.status, 401); assert.equal((await r.json()).error, "invalid-credentials");
      assert.equal(db.rows.size, sessions16);

      // 4) サインアップの重複: Google など OAuth の対応表に同じメールがあれば作らない（登録済みの知らせだけ送る）
      db.identities.set("google:sub-16-g", { provider: "google", subject: "sub-16-g", account_uid: "uid-google-16", email: "taken16@example.com", created_at: nowS() - 10, updated_at: nowS() - 10 });
      mailMock.calls.length = 0;
      r = await call("/auth/password/signup", { origin: O1, body: { email: "taken16@example.com", password: S16_PW }, env: noFirebaseEnv });
      assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
      assert.equal(Array.from(db.creds.values()).some((c) => c.email === "taken16@example.com"), false, "対応表にあるメールで資格情報を作らない");
      assert.equal(mailMock.calls.length, 1);
      assert.match(lastMail().body.subject, /登録について/);
      db.identities.delete("google:sub-16-g");

      // 5) ログイン時: 同じメールが別の SK Hub Account のログイン手段（auth_identities）に使われていたら 409 link-needed
      //    （サインアップのあとに、同じメールの Google 連携先ができた場合。二重の SK Hub Account を作らない）
      const S16B_EMAIL = "signup16b@example.com";
      mailMock.calls.length = 0;
      r = await call("/auth/password/signup", { origin: O1, body: { email: S16B_EMAIL, password: S16_PW }, env: noFirebaseEnv });
      assert.equal(r.status, 200);
      r = await call("/auth/email/verify", { origin: O1, body: { token: tokenFromMail(lastMail()) }, env: noFirebaseEnv });
      assert.equal(r.status, 200);
      const c16b = Array.from(db.creds.values()).find((c) => c.email === S16B_EMAIL);
      assert.ok(c16b);
      db.identities.set("google:sub-16-b", { provider: "google", subject: "sub-16-b", account_uid: "uid-google-16b", email: S16B_EMAIL, created_at: nowS(), updated_at: nowS() });
      r = await call("/auth/password/login", { origin: O1, body: { email: S16B_EMAIL, password: S16_PW }, env: noFirebaseEnv });
      assert.equal(r.status, 409); assert.equal((await r.json()).error, "link-needed");
      assert.equal(Array.from(db.rows.values()).some((row) => row.uid === c16b.uid), false, "link-needed のときはセッションを作らない");
      assert.equal(Array.from(db.rows.values()).some((row) => row.uid === "uid-google-16b"), false);
      // 対応表の行が自分のアカウントに繋がっている（account_uid が同じ）なら、link-needed にせずログインできる
      db.identities.set("google:sub-16-b", { provider: "google", subject: "sub-16-b", account_uid: c16b.uid, email: S16B_EMAIL, created_at: nowS(), updated_at: nowS() });
      r = await call("/auth/password/login", { origin: O1, body: { email: S16B_EMAIL, password: S16_PW }, env: noFirebaseEnv });
      assert.equal(r.status, 200);
      assert.equal((await r.json()).uid, c16b.uid);
      db.identities.delete("google:sub-16-b");

      // 6) メール変更: 新しいメールが OAuth の対応表（別のアカウント）に使われていたら、確認メールを送らない（200 のまま）
      db.identities.set("github:16-gh", { provider: "github", subject: "16-gh", account_uid: "uid-github-16", email: "gh-taken16@example.com", created_at: nowS(), updated_at: nowS() });
      mailMock.calls.length = 0;
      r = await call("/auth/email/change/request", { origin: O1, token: token16, body: { new_email: "gh-taken16@example.com", current_password: S16_PW }, env: noFirebaseEnv });
      assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
      assert.equal(mailMock.calls.length, 0, "対応表にあるメールには変更の確認メールを送らない");
      db.identities.delete("github:16-gh");

      // 7) 移行前の SK Hub ID（firebase_lazy）は、Phase 6 PR 6-15 から Firebase（SA_PRIVATE_KEY 等）が無くても
      //    hub-data（INTERNAL_KEY）だけでログインできる。hub-data の INTERNAL_KEY が無いときは 503 not-configured
      setFsDocs({
        "hub_identities/uid-hub1": { accountUid: "uid-hub1", status: "active" },
        "accounts/uid-hub1": { region: "jp" }
      });
      r = await call("/auth/password/login", { origin: O1, body: { email: "hub1@example.com", password: "S3cret-Passw0rd!" }, env: noFirebaseEnv });
      assert.equal(r.status, 200);
      jb = await r.json();
      assert.equal(jb.uid, "uid-hub1");
      assert.equal(jb.login_provider, "hub_id");
      assert.equal(jb.migrated, false);
      const noInternalNoFbEnv = { ...noFirebaseEnv, INTERNAL_KEY: "" };
      r = await call("/auth/password/login", { origin: O1, body: { email: "hub1@example.com", password: "S3cret-Passw0rd!" }, env: noInternalNoFbEnv });
      assert.equal(r.status, 503); assert.equal((await r.json()).error, "not-configured");
      setFsDocs({});
    }
  }

  // ======================================================================
  // Phase 6 PR 6-12-D: パスキー（WebAuthn）と LIFF（LINE ミニアプリ）
  // ======================================================================
  {
    const te = new TextEncoder();
    const sha256 = (data) => new Uint8Array(crypto.createHash("sha256").update(Buffer.from(data)).digest());
    const concatU8 = (...parts) => {
      const total = parts.reduce((n, p) => n + p.length, 0);
      const out = new Uint8Array(total);
      let o = 0;
      for (const p of parts) { out.set(p, o); o += p.length; }
      return out;
    };
    // ---- テスト用の最小 CBOR エンコーダ（attestationObject と COSE 公開鍵を作る） ----
    const cborHead = (major, n) => {
      if (n < 24) return Uint8Array.of((major << 5) | n);
      if (n < 256) return Uint8Array.of((major << 5) | 24, n);
      if (n < 65536) return Uint8Array.of((major << 5) | 25, (n >> 8) & 255, n & 255);
      return Uint8Array.of((major << 5) | 26, (n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255);
    };
    const cborUint = (n) => cborHead(0, n);
    const cborNeg = (n) => cborHead(1, -1 - n);
    const cborBytes = (u8) => concatU8(cborHead(2, u8.length), u8);
    const cborText = (s) => { const b = te.encode(s); return concatU8(cborHead(3, b.length), b); };
    const cborMap = (pairs) => concatU8(cborHead(5, pairs.length), ...pairs.flatMap(([k, v]) => [k, v]));
    const intKey = (n) => (n >= 0 ? cborUint(n) : cborNeg(n));

    const RP_ID = "sk-hub.jp";
    const rpIdHash = sha256(te.encode(RP_ID));
    const u32be = (n) => Uint8Array.of((n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255);

    // テスト用の認証器（EC P-256。実際のパスキーと同じく署名は DER）
    const makeAuthenticator = () => {
      const kp = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
      const jwk = kp.publicKey.export({ format: "jwk" });
      const x = b64urlDecode(jwk.x);
      const y = b64urlDecode(jwk.y);
      const coseKey = cborMap([
        [intKey(1), cborUint(2)],                 // kty: EC2
        [intKey(3), cborNeg(-7)],                 // alg: ES256
        [intKey(-1), cborUint(1)],                // crv: P-256
        [intKey(-2), cborBytes(x)],
        [intKey(-3), cborBytes(y)]
      ]);
      const credId = crypto.randomBytes(16);
      return { kp, coseKey, credId, credIdB64: b64url(credId) };
    };
    const makeAuthData = (auth, { flags = 0x41, counter = 0, rpId = RP_ID, attested = true } = {}) => {
      const hash = rpId === RP_ID ? rpIdHash : sha256(te.encode(rpId));
      const head = concatU8(hash, Uint8Array.of(flags), u32be(counter));
      if (!attested) return head;
      const aaguid = new Uint8Array(16);
      const len = Uint8Array.of((auth.credId.length >> 8) & 255, auth.credId.length & 255);
      return concatU8(head, aaguid, len, auth.credId, auth.coseKey);
    };
    const registrationResponse = (auth, { challenge, origin = O1, counter = 0, fmt = "none", type = "webauthn.create", flags = 0x41, rpId = RP_ID, attestationObjectOverride = null } = {}) => {
      const clientDataJSON = b64url(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
      const authData = makeAuthData(auth, { flags, counter, rpId, attested: true });
      const att = attestationObjectOverride !== null ? attestationObjectOverride
        : cborMap([[cborText("fmt"), cborText(fmt)], [cborText("attStmt"), cborMap([])], [cborText("authData"), cborBytes(authData)]]);
      return { id: auth.credIdB64, rawId: auth.credIdB64, type: "public-key", response: { clientDataJSON, attestationObject: b64url(att), transports: ["internal"] } };
    };
    const assertionResponse = (auth, { challenge, origin = O1, counter = 0, type = "webauthn.get", flags = 0x05, rpId = RP_ID } = {}) => {
      const clientDataBytes = te.encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
      const clientDataJSON = b64url(clientDataBytes);
      const authData = makeAuthData(auth, { flags, counter, rpId, attested: false });
      const signed = concatU8(authData, sha256(clientDataBytes));
      const sig = new Uint8Array(crypto.sign("sha256", Buffer.from(signed), auth.kp.privateKey));
      return { id: auth.credIdB64, rawId: auth.credIdB64, type: "public-key", response: { clientDataJSON, authenticatorData: b64url(authData), signature: b64url(sig), userHandle: b64url(te.encode("uid-pk-1")) } };
    };

    // ---------- 純粋な関数（webauthn.js・passkey.js・liff.js） ----------
    assert.equal(passkeyRpId({}), "sk-hub.jp");
    assert.equal(passkeyRpId({ PASSKEY_RP_ID: "bad rp!" }), "sk-hub.jp");
    assert.deepEqual(passkeyOrigins({}), ["https://sk-hub.jp", "https://account.sk-hub.jp"]);
    assert.deepEqual(passkeyOrigins({ PASSKEY_ORIGINS: "https://a.example, https://b.example" }), ["https://a.example", "https://b.example"]);
    assert.equal(passkeyRelyingParty(new Request("https://auth.sk-hub.jp/x", { headers: { Origin: "https://sk-hub.jp" } }), {}).rpId, "sk-hub.jp");
    assert.equal(passkeyRelyingParty(new Request("https://auth.sk-hub.jp/x", { headers: { Origin: "https://evil.example" } }), {}), null);
    assert.equal(passkeyRelyingParty(new Request("https://auth.sk-hub.jp/x"), {}), null);
    assert.deepEqual(liffChannelIds({ LINE_LOGIN_CHANNEL_ID: "123" }), ["123"]);
    assert.deepEqual(liffChannelIds({ LINE_LIFF_CHANNEL_IDS: "1,2,3" }), ["1", "2", "3"]);

    const tAuth = makeAuthenticator();
    const coseParsed = await coseToVerifyKey(tAuth.coseKey);
    assert.equal(coseParsed.alg, "ES256");
    assert.equal(await coseToVerifyKey(Uint8Array.of(0xff)), null);
    assert.throws(() => decodeCbor(Uint8Array.of(0x1b)), /cbor-eof/);
    const derSample = new Uint8Array(crypto.sign("sha256", Buffer.from("hello"), tAuth.kp.privateKey));
    assert.equal(derToRawEcdsa(derSample).length, 64);
    assert.equal(derToRawEcdsa(Uint8Array.of(1, 2, 3)), null);
    const chal0 = b64url(crypto.randomBytes(32));
    const regV0 = await verifyPasskeyRegistration({ response: registrationResponse(tAuth, { challenge: chal0 }), expectedChallenge: chal0, expectedOrigin: O1, rpId: RP_ID });
    assert.equal(regV0.ok, true);
    assert.equal(regV0.publicKey, b64url(tAuth.coseKey));
    assert.equal(regV0.alg, "ES256");
    const regVbad = await verifyPasskeyRegistration({ response: registrationResponse(tAuth, { challenge: chal0 }), expectedChallenge: chal0, expectedOrigin: "https://account.sk-hub.jp", rpId: RP_ID });
    assert.equal(regVbad.ok, false);
    const asV0 = await verifyPasskeyAssertion({ response: assertionResponse(tAuth, { challenge: chal0, counter: 3 }), expectedChallenge: chal0, expectedOrigin: O1, rpId: RP_ID, publicKey: regV0.publicKey, storedCounter: 1 });
    assert.equal(asV0.ok, true);
    assert.equal(asV0.counter, 3);
    const asVbad = await verifyPasskeyAssertion({ response: assertionResponse(tAuth, { challenge: chal0, counter: 3 }), expectedChallenge: chal0, expectedOrigin: O1, rpId: RP_ID, publicKey: regV0.publicKey, storedCounter: 3 });
    assert.equal(asVbad.ok, false);
    assert.equal(asVbad.error, "invalid-counter");

    // ---------- Worker: パスキー登録 → パスキーログイン ----------
    const PK_UID = "uid-passkey-1";
    const PK_SID = "sid-passkey-1";
    const nowPk = () => Math.floor(Date.now() / 1000);
    const pkToken = await signJwt(wEnv, buildAccessClaims({
      uid: PK_UID, email: "pk@example.com", emailVerified: true, loginProvider: "google",
      authTime: nowPk(), sid: PK_SID, now: nowPk(), ttl: 900, issuer: authIssuer(wEnv), audience: authAudience(wEnv)
    }));
    db.rows.set(PK_SID, { sid: PK_SID, uid: PK_UID, refresh_hash: "pk-refresh", provider: "google", email: "pk@example.com", email_verified: 1, auth_time: nowPk(), created_at: nowPk(), last_refreshed_at: nowPk(), expires_at: nowPk() + 3600, revoked_at: null });

    // 登録 options: Bearer なし → 401 ／ パスキー許可外の Origin → 403 origin
    r = await call("/passkey/register/options", { origin: O1, body: {} });
    assert.equal(r.status, 401);
    r = await call("/passkey/register/options", { origin: "https://kr.sk-hub.jp", token: pkToken, body: {} });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, "origin");
    r = await call("/passkey/register/options", { origin: O1, token: pkToken, body: { userName: "pk@example.com", displayName: "PK" } });
    assert.equal(r.status, 200);
    let pkBody = await r.json();
    assert.equal(pkBody.options.rp.id, "sk-hub.jp");
    assert.equal(pkBody.options.rp.name, "SK Hub Systems");
    assert.equal(pkBody.options.challenge.length, 43);
    assert.equal(pkBody.options.attestation, "none");
    assert.deepEqual(pkBody.options.pubKeyCredParams.map((p) => p.alg), [-7, -257]);
    assert.equal(pkBody.options.excludeCredentials.length, 0);
    assert.equal(pkBody.options.authenticatorSelection.residentKey, "required");
    assert.ok(pkBody.ticket);
    const regTicket = pkBody.ticket;
    const regChallenge = pkBody.options.challenge;
    assert.equal(db.passkeyChallenges.size, 1);

    // 間違った challenge → 400 invalid-challenge。ticket は消費済みになる（1 回きり）ので、そのあと正しい値でも 400 expired
    r = await call("/passkey/register/verify", { origin: O1, token: pkToken, body: { ticket: regTicket, response: registrationResponse(tAuth, { challenge: "x".repeat(43), origin: O1 }), name: "iPhone・Safari" } });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, "invalid-challenge");
    r = await call("/passkey/register/verify", { origin: O1, token: pkToken, body: { ticket: regTicket, response: registrationResponse(tAuth, { challenge: regChallenge, origin: O1 }), name: "iPhone・Safari" } });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, "expired");
    assert.equal(db.passkeys.size, 0, "失敗した登録では passkeys に書かない");

    // 別の人のセッションで ticket を使う → uid 不一致で 400 expired
    db.rows.set("sid-other-reg", { sid: "sid-other-reg", uid: "uid-other-reg", refresh_hash: "r2", provider: "google", email: "", email_verified: 0, auth_time: nowPk(), created_at: nowPk(), last_refreshed_at: nowPk(), expires_at: nowPk() + 3600, revoked_at: null });
    const otherRegToken = await signJwt(wEnv, buildAccessClaims({ uid: "uid-other-reg", email: "", emailVerified: false, loginProvider: "google", authTime: nowPk(), sid: "sid-other-reg", now: nowPk(), ttl: 900, issuer: authIssuer(wEnv), audience: authAudience(wEnv) }));
    r = await call("/passkey/register/options", { origin: O1, token: pkToken, body: {} });
    const stolen = await r.json();
    r = await call("/passkey/register/verify", { origin: O1, token: otherRegToken, body: { ticket: stolen.ticket, response: registrationResponse(tAuth, { challenge: stolen.options.challenge }) } });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, "expired");
    assert.equal(db.passkeys.size, 0);

    // もう一度 options から。Origin 違い → 400 invalid-origin ／ fmt=packed → 400 unsupported-attestation
    r = await call("/passkey/register/options", { origin: O1, token: pkToken, body: { userName: "pk@example.com" } });
    pkBody = await r.json();
    r = await call("/passkey/register/verify", { origin: O1, token: pkToken, body: { ticket: pkBody.ticket, response: registrationResponse(tAuth, { challenge: pkBody.options.challenge, origin: "https://account.sk-hub.jp" }) } });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, "invalid-origin");
    r = await call("/passkey/register/options", { origin: O1, token: pkToken, body: { userName: "pk@example.com" } });
    pkBody = await r.json();
    r = await call("/passkey/register/verify", { origin: O1, token: pkToken, body: { ticket: pkBody.ticket, response: registrationResponse(tAuth, { challenge: pkBody.options.challenge, fmt: "packed" }) } });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, "unsupported-attestation");

    // 正しい登録 → 200 { ok:true }・auth_passkeys に 1 行（uid・rp_id=sk-hub.jp・COSE 公開鍵・transports・名前）
    r = await call("/passkey/register/options", { origin: O1, token: pkToken, body: { userName: "pk@example.com" } });
    pkBody = await r.json();
    r = await call("/passkey/register/verify", { origin: O1, token: pkToken, body: { ticket: pkBody.ticket, response: registrationResponse(tAuth, { challenge: pkBody.options.challenge, counter: 0 }), name: "iPhone・Safari" } });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true });
    assert.equal(db.passkeys.size, 1);
    const pkRow = db.passkeys.get(tAuth.credIdB64);
    assert.equal(pkRow.uid, PK_UID);
    assert.equal(pkRow.rp_id, RP_ID);
    assert.equal(pkRow.public_key, b64url(tAuth.coseKey));
    assert.equal(pkRow.counter, 0);
    assert.equal(pkRow.transports, "internal");
    assert.equal(pkRow.name, "iPhone・Safari");
    assert.equal((await countPasskeys(wEnv, PK_UID)), 1);
    assert.equal((await listPasskeys(wEnv, PK_UID, RP_ID)).length, 1);

    // 同じクレデンシャルをもう一度登録 → 409 in-use
    r = await call("/passkey/register/options", { origin: O1, token: pkToken, body: {} });
    pkBody = await r.json();
    assert.equal(pkBody.options.excludeCredentials.length, 1, "登録済みのクレデンシャルは excludeCredentials に入る");
    assert.equal(pkBody.options.excludeCredentials[0].id, tAuth.credIdB64);
    r = await call("/passkey/register/verify", { origin: O1, token: pkToken, body: { ticket: pkBody.ticket, response: registrationResponse(tAuth, { challenge: pkBody.options.challenge }) } });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).error, "in-use");
    assert.equal(db.passkeys.size, 1);

    // 上限（10 件）を超える登録 → 409 too-many
    db.rows.set("sid-other-pk", { sid: "sid-other-pk", uid: "uid-other-pk", refresh_hash: "r", provider: "google", email: "", email_verified: 0, auth_time: nowPk(), created_at: nowPk(), last_refreshed_at: nowPk(), expires_at: nowPk() + 3600, revoked_at: null });
    const otherToken = await signJwt(wEnv, buildAccessClaims({ uid: "uid-other-pk", email: "", emailVerified: false, loginProvider: "google", authTime: nowPk(), sid: "sid-other-pk", now: nowPk(), ttl: 900, issuer: authIssuer(wEnv), audience: authAudience(wEnv) }));
    for (let i = 0; i < PASSKEY_MAX; i++) {
      db.passkeys.set("dummy-full-" + i, { id: "dummy-full-" + i, uid: "uid-other-pk", rp_id: RP_ID, public_key: "x", counter: 0, transports: "", name: "", created_at: i + 1, used_at: 1 });
    }
    r = await call("/passkey/register/options", { origin: O1, token: otherToken, body: {} });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).error, "too-many");
    for (let i = 0; i < PASSKEY_MAX; i++) db.passkeys.delete("dummy-full-" + i);

    // ---------- パスキーログイン ----------
    // Origin なし → 403 origin
    r = await call("/passkey/login/options", { body: {} });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, "origin");
    // options → { ticket, options: { rpId, challenge, allowCredentials: [] } }
    r = await call("/passkey/login/options", { origin: O1, body: {} });
    assert.equal(r.status, 200);
    let lgn = await r.json();
    assert.equal(lgn.options.rpId, RP_ID);
    assert.equal(lgn.options.challenge.length, 43);
    assert.deepEqual(lgn.options.allowCredentials, []);
    // 間違った challenge → 401 invalid-challenge（セッション・カウンタは増えない）
    const sessionsBeforePk = db.rows.size;
    r = await call("/passkey/login/verify", { origin: O1, body: { ticket: lgn.ticket, response: assertionResponse(tAuth, { challenge: "y".repeat(43), counter: 1 }) } });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, "invalid-challenge");
    assert.equal(db.rows.size, sessionsBeforePk);
    assert.equal(db.passkeys.get(tAuth.credIdB64).counter, 0);

    // 未知のクレデンシャル → 404 unknown-passkey
    r = await call("/passkey/login/options", { origin: O1, body: {} });
    lgn = await r.json();
    const unknownAuth = makeAuthenticator();
    r = await call("/passkey/login/verify", { origin: O1, body: { ticket: lgn.ticket, response: assertionResponse(unknownAuth, { challenge: lgn.options.challenge, counter: 1 }) } });
    assert.equal(r.status, 404);
    assert.equal((await r.json()).error, "unknown-passkey");

    // 正しいアサーション → 200・passkey のセッション（Cookie は __Host-sk_auth_rt）・カウンタ更新
    r = await call("/passkey/login/options", { origin: O1, body: {} });
    lgn = await r.json();
    r = await call("/passkey/login/verify", { origin: O1, body: { ticket: lgn.ticket, response: assertionResponse(tAuth, { challenge: lgn.options.challenge, counter: 2 }) } });
    assert.equal(r.status, 200);
    const pkLogin = await r.json();
    assert.equal(pkLogin.token_type, "Bearer");
    assert.equal(pkLogin.uid, PK_UID);
    assert.equal(pkLogin.login_provider, "passkey");
    assert.ok(pkLogin.expires_in > 0);
    assert.match(cookieValueOf(r), /^rt_[A-Za-z0-9_-]{43}$/);
    const pkPrincipal = await verifyAuthToken(wEnv, pkLogin.access_token, { jwks: await localPublicJwks(wEnv) });
    assert.equal(pkPrincipal.uid, PK_UID);
    assert.equal(pkPrincipal.loginProvider, "passkey");
    const pkSession = Array.from(db.rows.values()).find((row) => row.uid === PK_UID && row.provider === "passkey");
    assert.ok(pkSession, "passkey のセッションが作られる");
    assert.equal(pkSession.email, "");
    assert.equal(pkSession.email_verified, 0);
    assert.equal(db.passkeys.get(tAuth.credIdB64).counter, 2);
    assert.ok(db.passkeys.get(tAuth.credIdB64).used_at > 0);
    // 同じ ticket の使い回し → 400 expired
    r = await call("/passkey/login/verify", { origin: O1, body: { ticket: lgn.ticket, response: assertionResponse(tAuth, { challenge: lgn.options.challenge, counter: 3 }) } });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, "expired");

    // カウンタの巻き戻り（prev=2 に counter=2）→ 401 invalid-counter
    r = await call("/passkey/login/options", { origin: O1, body: {} });
    lgn = await r.json();
    r = await call("/passkey/login/verify", { origin: O1, body: { ticket: lgn.ticket, response: assertionResponse(tAuth, { challenge: lgn.options.challenge, counter: 2 }) } });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, "invalid-counter");

    // expectUid が違う → 409 mismatch（本人確認でほかの人のパスキーを断る）
    r = await call("/passkey/login/options", { origin: O1, body: {} });
    lgn = await r.json();
    r = await call("/passkey/login/verify", { origin: O1, body: { ticket: lgn.ticket, response: assertionResponse(tAuth, { challenge: lgn.options.challenge, counter: 3 }), expectUid: "uid-someone-else" } });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).error, "mismatch");
    assert.ok(db.rows.size >= sessionsBeforePk);

    // 無効化（disabled）のアカウント（hub_identities.status = disabled）→ 403 disabled（セッションは作らない）
    fsDocs.set(`hub_identities/${PK_UID}`, fsFields({ accountUid: PK_UID, status: "disabled" }));
    const sessionsBeforeDisabled = db.rows.size;
    r = await call("/passkey/login/options", { origin: O1, body: {} });
    lgn = await r.json();
    r = await call("/passkey/login/verify", { origin: O1, body: { ticket: lgn.ticket, response: assertionResponse(tAuth, { challenge: lgn.options.challenge, counter: 4 }) } });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, "disabled");
    assert.equal(db.rows.size, sessionsBeforeDisabled);
    fsDocs.delete(`hub_identities/${PK_UID}`);

    // 期限切れのチャレンジ → 400 expired
    r = await call("/passkey/login/options", { origin: O1, body: {} });
    lgn = await r.json();
    db.passkeyChallenges.get(lgn.ticket).expires_at = nowPk() - 1;
    r = await call("/passkey/login/verify", { origin: O1, body: { ticket: lgn.ticket, response: assertionResponse(tAuth, { challenge: lgn.options.challenge, counter: 5 }) } });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, "expired");

    // ---------- パスキーの管理（GET /auth/methods の passkeys・DELETE /passkey/:pid） ----------
    // 一覧: credential ID・公開鍵は外に出さず、削除用の短い id と名前・登録日・最後に使った日だけ返す
    r = await call("/auth/methods", { method: "GET", origin: O1, token: pkToken });
    assert.equal(r.status, 200);
    const pkMethods = await r.json();
    assert.equal(pkMethods.passkey_count, 1);
    assert.equal(pkMethods.passkeys.length, 1);
    const pkPid = pkMethods.passkeys[0].id;
    assert.match(pkPid, /^[0-9a-f]{16}$/);
    assert.equal(pkPid, (await sha256Hex(tAuth.credIdB64)).slice(0, 16), "id は credential ID の SHA-256 の先頭 16 桁");
    assert.equal(pkMethods.passkeys[0].name, "iPhone・Safari");
    assert.equal(pkMethods.passkeys[0].last_used_at, db.passkeys.get(tAuth.credIdB64).used_at);
    assert.equal(JSON.stringify(pkMethods).includes(tAuth.credIdB64), false, "credential ID は外に出さない");
    assert.equal(JSON.stringify(pkMethods).includes(String(pkRow.public_key).slice(0, 16)), false, "公開鍵は外に出さない");
    // 最近の再認証なし（auth_time が古い）→ 403 reauth-required（外さない）
    const pkAuthTime = db.rows.get(PK_SID).auth_time;
    db.rows.get(PK_SID).auth_time = nowPk() - 600;
    r = await call(`/passkey/${pkPid}`, { method: "DELETE", origin: O1, token: pkToken });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, "reauth-required");
    assert.ok(db.passkeys.has(tAuth.credIdB64));
    db.rows.get(PK_SID).auth_time = pkAuthTime;
    // ほかの人のセッション → 404 not-found（あることを漏らさない）／ 知らない id → 404 not-found
    r = await call(`/passkey/${pkPid}`, { method: "DELETE", origin: O1, token: otherToken });
    assert.equal(r.status, 404);
    assert.equal((await r.json()).error, "not-found");
    r = await call("/passkey/0123456789abcdef", { method: "DELETE", origin: O1, token: pkToken });
    assert.equal(r.status, 404);
    assert.equal((await r.json()).error, "not-found");
    // id の形が違う → ルートに当たらず 404 not-found ／ GET → 405 method
    r = await call("/passkey/not-a-pid", { method: "DELETE", origin: O1, token: pkToken });
    assert.equal(r.status, 404);
    assert.equal((await r.json()).error, "not-found");
    r = await call(`/passkey/${pkPid}`, { method: "GET", origin: O1, token: pkToken });
    assert.equal(r.status, 405);
    assert.equal((await r.json()).error, "method");
    // 最後の 1 つのログイン方法（パスキーだけ）は外せない → 409 last-method（行は残る）
    r = await call(`/passkey/${pkPid}`, { method: "DELETE", origin: O1, token: pkToken });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).error, "last-method");
    assert.ok(db.passkeys.has(tAuth.credIdB64));
    // パスワード資格情報があれば外せる → 200 { ok: true, id }・auth_passkeys から 1 行消える
    db.creds.set(PK_UID, { uid: PK_UID, email: "pk@example.com", scheme: "pbkdf2", iterations: 1, salt: "s", password_hash: "h", source: "signup", created_at: nowPk(), updated_at: nowPk() });
    r = await call(`/passkey/${pkPid}`, { method: "DELETE", origin: O1, token: pkToken });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, id: pkPid });
    assert.equal(db.passkeys.size, 0);
    // もう一度同じ id → 404 not-found ／ 一覧も 0 件
    r = await call(`/passkey/${pkPid}`, { method: "DELETE", origin: O1, token: pkToken });
    assert.equal(r.status, 404);
    assert.equal((await r.json()).error, "not-found");
    r = await call("/auth/methods", { method: "GET", origin: O1, token: pkToken });
    const pkAfter = await r.json();
    assert.equal(pkAfter.passkey_count, 0);
    assert.deepEqual(pkAfter.passkeys, []);
    db.creds.delete(PK_UID);

    // ---------- LIFF（POST /auth/liff・/auth/line/liff） ----------
    const LIFF_UID = "uid-line-liff-1";
    db.identities.set(`line:${liffMock.userId}`, { provider: "line", subject: liffMock.userId, account_uid: LIFF_UID, email: "", created_at: nowPk(), updated_at: nowPk() });
    // Origin なし → 403 origin
    r = await call("/auth/liff", { body: { accessToken: liffMock.accessToken } });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, "origin");
    // 正しいトークン → 200・line のセッション（uid は auth_identities の account_uid）
    const liffBefore = db.rows.size;
    r = await call("/auth/liff", { origin: O1, body: { accessToken: liffMock.accessToken } });
    assert.equal(r.status, 200);
    const liffBody = await r.json();
    assert.equal(liffBody.token_type, "Bearer");
    assert.equal(liffBody.uid, LIFF_UID);
    assert.equal(liffBody.login_provider, "line");
    assert.equal(liffBody.name, undefined, "プロフィール（名前）は返さない");
    assert.match(cookieValueOf(r), /^rt_[A-Za-z0-9_-]{43}$/);
    const liffPrincipal = await verifyAuthToken(wEnv, liffBody.access_token, { jwks: await localPublicJwks(wEnv) });
    assert.equal(liffPrincipal.uid, LIFF_UID);
    assert.equal(liffPrincipal.loginProvider, "line");
    const liffSession = Array.from(db.rows.values()).find((row) => row.uid === LIFF_UID && row.provider === "line");
    assert.ok(liffSession);
    assert.equal(liffSession.email, "");
    assert.equal(db.rows.size, liffBefore + 1);
    // LIFF のプロフィール（/v2/profile の displayName / pictureUrl）も表示用として auth_identities に保存する（レスポンスには返さない）
    assert.equal(db.identities.get(`line:${liffMock.userId}`).display_name, "LIFFテスト");
    assert.equal(db.identities.get(`line:${liffMock.userId}`).photo_url, "https://example.com/p.png");
    // 別名 /auth/line/liff も同じ
    r = await call("/auth/line/liff", { origin: O1, body: { accessToken: liffMock.accessToken } });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).uid, LIFF_UID);

    // 知らない LINE ユーザー（auth_identities に無い）→ 403 not-linked（自動でアカウントを作らない）
    liffMock.userId = "Uline-unknown-0000000000000000000002";
    r = await call("/auth/liff", { origin: O1, body: { accessToken: liffMock.accessToken } });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, "not-linked");
    assert.equal(db.identities.size > 0, true);

    // 間違ったアクセストークン → 401 bad-token ／ 許可外のチャネル → 401 bad-token ／ 期限切れ → 401 bad-token
    liffMock.userId = "Uline-unknown-0000000000000000000002";
    r = await call("/auth/liff", { origin: O1, body: { accessToken: "wrong-token-0123456789-0123456789" } });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, "bad-token");
    liffMock.userId = liffMock.userId;
    liffMock.clientId = "some-other-channel";
    r = await call("/auth/liff", { origin: O1, body: { accessToken: liffMock.accessToken } });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, "bad-token");
    liffMock.clientId = "line-channel-id-TEST";
    liffMock.expiresIn = 0;
    r = await call("/auth/liff", { origin: O1, body: { accessToken: liffMock.accessToken } });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, "bad-token");
    liffMock.expiresIn = 3600;
    // トークンの形式が変 → LINE の verify を呼ばない
    liffMock.verifyCalls = 0;
    r = await call("/auth/liff", { origin: O1, body: { accessToken: "short" } });
    assert.equal(r.status, 401);
    assert.equal(liffMock.verifyCalls, 0);

    // disabled のアカウント（hub_identities.status = disabled）→ 403 disabled
    liffMock.userId = "Uline-user-00000000000000000000000003";
    db.identities.set(`line:${liffMock.userId}`, { provider: "line", subject: liffMock.userId, account_uid: LIFF_UID, email: "", created_at: nowPk(), updated_at: nowPk() });
    fsDocs.set(`hub_identities/${LIFF_UID}`, fsFields({ accountUid: LIFF_UID, status: "disabled" }));
    r = await call("/auth/liff", { origin: O1, body: { accessToken: liffMock.accessToken } });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, "disabled");
    fsDocs.delete(`hub_identities/${LIFF_UID}`);

    // 設定が無い環境（チャネル ID なし）→ 503 not-configured
    r = await call("/auth/liff", { origin: O1, body: { accessToken: liffMock.accessToken }, env: { ...wEnv, LINE_LOGIN_CHANNEL_ID: "", LINE_LIFF_CHANNEL_IDS: "" } });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error, "not-configured");
  }

  // ---------- Phase 6 PR 6-17-A: サービス間の内部 API（/internal/…。X-Internal-Key = INTERNAL_KEY 必須） ----------
  //   Artichoke SK 系列アダプタ（sk-artichoke）が、Firebase の signInWithPassword / Admin REST の代わりに使う 3 本。
  //   ・POST /internal/password/verify      … auth_credentials を PBKDF2 照合（matched / invalid / password_not_set）
  //   ・POST /internal/account/password     … 現在のパスワード照合 → 新パスワードへ更新 → その人のセッションを全失効
  //   ・POST /internal/sessions/revoke-all  … account_uid の auth_sessions を全失効
  {
    const IK = wEnv.INTERNAL_KEY;
    const nowSecInt = () => Math.floor(Date.now() / 1000);
    const P_ENDPOINT = "/internal/password/verify";
    const PASSWORD_ENDPOINT = "/internal/account/password";
    const REVOKE_ENDPOINT = "/internal/sessions/revoke-all";
    const internalPost = (path, payload, { key = IK, env = wEnv, method = "POST", rawBody, origin } = {}) =>
      authWorker.fetch(new Request("https://auth.sk-hub.jp" + path, {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(key !== null ? { "X-Internal-Key": key } : {}),
          ...(origin ? { Origin: origin } : {})
        },
        ...(method === "POST" ? { body: rawBody !== undefined ? rawBody : JSON.stringify(payload ?? {}) } : {})
      }), env);
    // 資格情報を 1 行入れる（auth_credentials と同じ形。uid は identity_uid）
    const seedInternalCredential = async (uid, email, password, { source = "signup" } = {}) => {
      const rec = await hashPassword(password);
      const at = nowSecInt() - 1000;
      db.creds.set(uid, { uid, email, scheme: rec.scheme, iterations: rec.iterations, salt: rec.salt, password_hash: rec.passwordHash, source, created_at: at, updated_at: at });
    };
    // セッションを 1 行入れる（auth_sessions と同じ形）
    const seedInternalSession = (sid, uid) => {
      const at = nowSecInt();
      db.rows.set(sid, { sid, uid, refresh_hash: "h_" + sid, provider: "hub_id", email: "", email_verified: 1, auth_time: at, created_at: at, last_refreshed_at: at, expires_at: at + 3600, revoked_at: null });
      return sid;
    };
    let rb;

    // ===== 守り: INTERNAL_KEY =====
    // ヘッダー無し・違うキー → 403 forbidden（3 本とも）
    for (const ep of [P_ENDPOINT, PASSWORD_ENDPOINT, REVOKE_ENDPOINT]) {
      r = await internalPost(ep, {}, { key: null });
      assert.equal(r.status, 403, ep);
      assert.equal((await r.json()).error, "forbidden", ep);
      r = await internalPost(ep, {}, { key: "not-the-internal-key" });
      assert.equal(r.status, 403, ep);
      assert.equal((await r.json()).error, "forbidden", ep);
    }
    // INTERNAL_KEY 未設定 → 503 not-configured（閉じる）
    r = await internalPost(P_ENDPOINT, { email: "x@example.com", password: "x" }, { env: { ...wEnv, INTERNAL_KEY: "" } });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error, "not-configured");
    r = await internalPost(REVOKE_ENDPOINT, { account_uid: "uid-any" }, { env: { ...wEnv, INTERNAL_KEY: undefined } });
    assert.equal(r.status, 503);
    // METHOD: GET は 405、未知のパスは 404（キーが正しいときだけ届く）
    r = await internalPost(P_ENDPOINT, {}, { method: "GET" });
    assert.equal(r.status, 405);
    r = await internalPost("/internal/not-a-real-api", {});
    assert.equal(r.status, 404);
    assert.equal((await r.json()).error, "not-found");
    // JSON 不正・大きすぎる本文 → 400 / 413
    r = await internalPost(P_ENDPOINT, {}, { rawBody: "{not json" });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, "invalid-request");
    r = await internalPost(P_ENDPOINT, {}, { rawBody: JSON.stringify({ email: "a@example.com", password: "x".repeat(20 * 1024) }) });
    assert.equal(r.status, 413);
    // IP ごとの回数制限（RATE_LIMIT）は内部 API には掛からない（サーバー間呼び出しが 429 にならない）
    const limitedEnv = { ...wEnv, RATE_LIMIT: { limit: async () => ({ success: false }) } };
    r = await internalPost(P_ENDPOINT, { email: "nobody@example.com", password: "whatever-1" }, { env: limitedEnv });
    assert.equal(r.status, 200);
    // 応答に INTERNAL_KEY を反射しない
    assert.equal((await r.text()).includes(IK), false);
    // Origin 付き（ブラウザから）でもキーが無ければ 403 forbidden（CORS ヘッダーは付かない）
    r = await internalPost(P_ENDPOINT, {}, { key: null, origin: "https://evil.example" });
    assert.equal(r.status, 403);
    assert.equal(r.headers.get("access-control-allow-origin"), null);

    // ===== POST /internal/password/verify =====
    // 新 Auth のサインアップ（identity_uid == account_uid = hubid_…）: 直接一致で sk_uid を引く（hub-data は呼ばない）
    const V_UID = "hubid_internalverify0000000001";
    await seedInternalCredential(V_UID, "verify-int@example.com", "Verify-Passw0rd-1!");
    const dataCallsBefore = dataMock.calls.length;
    r = await internalPost(P_ENDPOINT, { email: " Verify-Int@Example.com ", account_uid: V_UID, password: "Verify-Passw0rd-1!" });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, result: "matched", identity_uid: V_UID, account_uid: V_UID });
    assert.equal(dataMock.calls.length, dataCallsBefore, "account_uid と直接一致するときは hub-data を引かない");
    // パスワード違い → result: invalid（401 ではなく 200 の判定結果）
    r = await internalPost(P_ENDPOINT, { email: "verify-int@example.com", account_uid: V_UID, password: "wrong-password-xx" });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, result: "invalid", identity_uid: V_UID, account_uid: "" });
    // 資格情報が無い人（Google などの OAuth だけ）→ result: password_not_set
    r = await internalPost(P_ENDPOINT, { email: "google-only@example.com", account_uid: "uid-google-only", password: "whatever-1234" });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, result: "password_not_set", identity_uid: "", account_uid: "" });
    // account_uid だけでも引ける（uid が account_uid と同じ資格情報）
    r = await internalPost(P_ENDPOINT, { account_uid: V_UID, password: "Verify-Passw0rd-1!" });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).result, "matched");
    // リクエストの不備 → 400 invalid-request（パスワードなし・照合先なし）
    r = await internalPost(P_ENDPOINT, { email: "verify-int@example.com", password: "" });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "invalid-request");
    r = await internalPost(P_ENDPOINT, { password: "Verify-Passw0rd-1!" });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "invalid-request");
    // 移行前の SK Hub ID（identity_uid ≠ sk_uid）: email で照合 → hub-data の hub_identities で sk_uid を解決して account_uid に返す
    const LEGACY_IDENTITY = "identity-legacy-int-1";
    const LEGACY_ACCOUNT = "uid-legacy-account-1";
    await seedInternalCredential(LEGACY_IDENTITY, "legacy-int@example.com", "Legacy-Passw0rd-1!");
    fsDocs.set(`hub_identities/${LEGACY_IDENTITY}`, fsFields({ accountUid: LEGACY_ACCOUNT, status: "active" }));
    fsDocs.set(`accounts/${LEGACY_ACCOUNT}`, fsFields({ region: "jp" }));
    r = await internalPost(P_ENDPOINT, { email: "legacy-int@example.com", account_uid: LEGACY_ACCOUNT, password: "Legacy-Passw0rd-1!" });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, result: "matched", identity_uid: LEGACY_IDENTITY, account_uid: LEGACY_ACCOUNT });
    // hub-data の障害（500）→ 502 upstream（照合はできたのに sk_uid を引けないときは閉じる）
    dataMode = "http-500";
    try {
      r = await internalPost(P_ENDPOINT, { email: "legacy-int@example.com", account_uid: LEGACY_ACCOUNT, password: "Legacy-Passw0rd-1!" });
    } finally { dataMode = "ok"; }
    assert.equal(r.status, 502);
    assert.equal((await r.json()).error, "upstream");
    // 照合の応答に平文のパスワードを載せない
    r = await internalPost(P_ENDPOINT, { email: "verify-int@example.com", account_uid: V_UID, password: "Verify-Passw0rd-1!" });
    rb = await r.text();
    assert.equal(rb.includes("Verify-Passw0rd-1!"), false);
    assert.equal(rb.includes(IK), false);

    // ===== POST /internal/account/password =====
    const P_UID = "hubid_internalpassword00000001";
    const P_EMAIL = "pw-int@example.com";
    const OLD_PW = "Old-Passw0rd-1!";
    const NEW_PW = "New-Passw0rd-2!";
    await seedInternalCredential(P_UID, P_EMAIL, OLD_PW);
    seedInternalSession("sid-int-pw-1", P_UID);
    seedInternalSession("sid-int-pw-2", P_UID);
    seedInternalSession("sid-int-other", "uid-someone-else");

    // 現在のパスワードが違う → 401 invalid-credentials、ハッシュは変わらず、セッションも残る
    r = await internalPost(PASSWORD_ENDPOINT, { email: P_EMAIL, account_uid: P_UID, current_password: "wrong-password-xx", new_password: NEW_PW });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, "invalid-credentials");
    assert.equal(await verifyPassword(OLD_PW, db.creds.get(P_UID)), true, "ハッシュは変わらない");
    assert.equal(db.rows.get("sid-int-pw-1").revoked_at, null);
    // 不正な新パスワード（短い・メールと同じ）→ 400 invalid-password
    r = await internalPost(PASSWORD_ENDPOINT, { email: P_EMAIL, account_uid: P_UID, current_password: OLD_PW, new_password: "short" });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "invalid-password");
    r = await internalPost(PASSWORD_ENDPOINT, { email: P_EMAIL, account_uid: P_UID, current_password: OLD_PW, new_password: P_EMAIL });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "invalid-password");
    // 必須項目が欠けている → 400 invalid-request
    r = await internalPost(PASSWORD_ENDPOINT, { email: P_EMAIL, account_uid: P_UID, new_password: NEW_PW });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "invalid-request");

    // 正常: 200 { ok:true, changed:true, revoked_sessions: 2 }。ハッシュが新しいパスワードに差し替わり、その人のセッションだけ全失効
    r = await internalPost(PASSWORD_ENDPOINT, { email: P_EMAIL, account_uid: P_UID, current_password: OLD_PW, new_password: NEW_PW });
    assert.equal(r.status, 200);
    rb = await r.json();
    assert.equal(rb.ok, true);
    assert.equal(rb.changed, true);
    assert.equal(rb.revoked_sessions, 2);
    assert.equal(JSON.stringify(rb).includes(OLD_PW), false, "応答にパスワードを出さない");
    assert.equal(JSON.stringify(rb).includes(NEW_PW), false);
    assert.equal(await verifyPassword(NEW_PW, db.creds.get(P_UID)), true, "新しいパスワードで照合できる");
    assert.equal(await verifyPassword(OLD_PW, db.creds.get(P_UID)), false, "古いパスワードでは照合できない");
    assert.equal(JSON.stringify(db.creds.get(P_UID)).includes(NEW_PW), false, "D1 に平文を保存しない");
    assert.equal(db.creds.get(P_UID).source, "signup", "source は引き継ぐ");
    assert.ok(db.rows.get("sid-int-pw-1").revoked_at > 0);
    assert.ok(db.rows.get("sid-int-pw-2").revoked_at > 0);
    assert.equal(db.rows.get("sid-int-other").revoked_at, null, "別の人のセッションは残る");
    // 新しいパスワードで verify も matched になる
    r = await internalPost(P_ENDPOINT, { email: P_EMAIL, account_uid: P_UID, password: NEW_PW });
    assert.equal((await r.json()).result, "matched");

    // 資格情報が無い → 409 password-not-set
    r = await internalPost(PASSWORD_ENDPOINT, { email: "nopassword@example.com", account_uid: "uid-nopassword", current_password: "whatever-1234", new_password: NEW_PW });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).error, "password-not-set");

    // 別アカウントの資格情報（account_uid が一致しない）→ 401 invalid-credentials で変更しない
    const OTHER_UID = "hubid_internalpassword00000002";
    await seedInternalCredential(OTHER_UID, "other-pw-int@example.com", "Other-Old-Pass-1!");
    const beforeOtherCred = { ...db.creds.get(OTHER_UID) };
    r = await internalPost(PASSWORD_ENDPOINT, { email: "other-pw-int@example.com", account_uid: "uid-victim-account", current_password: "Other-Old-Pass-1!", new_password: "Hijack-Passw0rd-9!" });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, "invalid-credentials");
    assert.deepEqual(db.creds.get(OTHER_UID), beforeOtherCred, "別アカウントのハッシュは変わらない");
    // verify は所有の確認をしない（account_uid が一致しなくても照合できた事実と identity_uid を返す。所有の確認は adapter が行う）
    r = await internalPost(P_ENDPOINT, { email: "other-pw-int@example.com", account_uid: "uid-victim-account", password: "Other-Old-Pass-1!" });
    rb = await r.json();
    assert.equal(rb.result, "matched");
    assert.equal(rb.identity_uid, OTHER_UID);
    assert.equal(rb.account_uid, "", "account_uid と一致しない資格情報の sk_uid は解決しない");

    // ===== POST /internal/sessions/revoke-all =====
    const R_UID = "uid-revoke-all-int-1";
    seedInternalSession("sid-int-rev-1", R_UID);
    seedInternalSession("sid-int-rev-2", R_UID);
    seedInternalSession("sid-int-rev-3", R_UID);
    seedInternalSession("sid-int-rev-keep", "uid-someone-else-2");
    r = await internalPost(REVOKE_ENDPOINT, { account_uid: R_UID });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, revoked_sessions: 3 });
    for (const sid of ["sid-int-rev-1", "sid-int-rev-2", "sid-int-rev-3"]) assert.ok(db.rows.get(sid).revoked_at > 0);
    assert.equal(db.rows.get("sid-int-rev-keep").revoked_at, null);
    // 2 回目は 0 件（冪等）。別の人のセッションには触らない
    r = await internalPost(REVOKE_ENDPOINT, { account_uid: R_UID });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, revoked_sessions: 0 });
    // 知らない uid でも 200 で 0 件
    r = await internalPost(REVOKE_ENDPOINT, { account_uid: "uid-no-sessions-here" });
    assert.deepEqual(await r.json(), { ok: true, revoked_sessions: 0 });
    // account_uid が無い・不正 → 400 invalid-request
    r = await internalPost(REVOKE_ENDPOINT, {});
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "invalid-request");
    r = await internalPost(REVOKE_ENDPOINT, { account_uid: "a/b" });
    assert.equal(r.status, 400);
  }

  console.log("auth worker: all tests passed");
}
