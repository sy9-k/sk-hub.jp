// SK Hub Auth（https://auth.sk-hub.jp/）— Phase 2 の新しい認証基盤の Worker（土台）
// 設計は work/sk-hub-auth-phase2/DESIGN.md（リポジトリ内）／README.md に使い方。
//
//   GET  /                        … 動いているかだけ（{ ok: true, service: "sk-hub-auth" }）
//   GET  /health                  … 同上（別名）
//   GET  /.well-known/jwks.json   … アクセストークンの署名を確かめる公開鍵（ES256。kid → 公開 JWK）。公開・5 分キャッシュ
//   POST /session/exchange        … 移行ブリッジ: Firebase の ID トークン（Bearer か body.idToken）を確かめて、新しいセッションを発行
//                                   Firebase Auth で disabled のアカウントは 403 disabled（accounts:lookup。FIREBASE_API_KEY 未設定は 503）
//                                   200 { token_type, access_token, expires_in, uid, login_provider } ＋ Set-Cookie: __Host-sk_auth_rt（リフレッシュトークン。HttpOnly）
//   POST /session/refresh         … リフレッシュトークン（Cookie か body.refresh_token）でアクセストークンを更新し、リフレッシュトークンを付け替える
//                                   付け替えは CAS（WHERE sid = ? AND refresh_hash = ? AND revoked_at IS NULL AND expires_at > ?）で 1 行だけ。
//                                   付け替え済みの旧トークンの再利用・CAS 負けは 401 refresh-token-reused でセッションを失効、
//                                   disabled のアカウントは 403 disabled でセッションも失効（Phase 6 PR 6-15: Firebase の accounts:lookup ではなく
//                                   hub-data の内部 API で hub_identities.status を見る。INTERNAL_KEY 未設定は 503 not-configured、障害は 502 upstream）。
//                                   新 Auth だけで作った SK Hub Account（hubid_ / sk_ の uid。Phase 6 PR 6-16 / 6-16-B）はこの確認を呼ばない
//   POST /session/logout          … セッションを失効させ、Cookie を消す
//   GET  /session/me              … アクセストークン（Bearer）で、ログインしている人（uid・email・email_verified・login_provider 等）を返す
//                                   display_name・photo_url は OAuth のログインで auth_identities に取り込んだ表示用の名前・アイコン（https:// の URL だけ。無ければ ""）
//   POST /auth/password/login     … SK Hub ID（メール＋パスワード。案A lazy migration）: D1 auth_credentials があればそこで照合、
//                                   無ければ（FIREBASE_API_KEY がある間だけ）Firebase accounts:signInWithPassword で照合 → PBKDF2-SHA-256 で D1 に保存 →
//                                   hub_identities / accounts/{uid} の規則で sk_uid を引き継ぎ新しいセッションを発行
//                                   Phase 6 PR 6-15: sk_uid の解決は Firestore ではなく hub-data の内部 API（GET /internal/identities/:identityUid・
//                                   GET /internal/accounts/:uid）で行う。FIREBASE_API_KEY が未設定なら D1 に無いメールは 401 invalid-credentials
//                                   Phase 6 PR 6-16: 新 Auth の新規サインアップ（source=signup・メール確認済み）は
//                                   Firebase を引かずに identity_uid を sk_uid にしてセッションを出す（初回アカウント作成の受け皿。
//                                   規約同意はクライアントが POST /me/account で行う）。同じメールが OAuth の対応表にあれば 409 link-needed
//   GET  /auth/:provider/start    … Google / GitHub / Microsoft / LINE / Kakao の OAuth 2.0 開始（state・nonce・PKCE S256 を署名 Cookie に保存して 302）
//   GET  /auth/:provider/link     … ログイン中の SK Hub Account に、あとから別のプロバイダをつなぐ OAuth の開始
//                                   （__Host-sk_auth_rt のセッションで本人を確かめ、state Cookie に u = つなぐ先の uid を入れて 302）
//   GET  /auth/:provider/callback … state 検証（Cookie 即削除）→ code 交換 → プロフィール検証 → auth_identities(provider, subject) →
//                                   account_uid が無ければ not-linked（自動で作らない）→ セッション発行 → return_to へ 302
//                                   Phase 6 PR 6-16-B: Google / GitHub のメール確認済みの未登録プロフィールに限り、初回の SK Hub Account
//                                   （sk_… の sk_uid）を発行して auth_identities に 1 行足し、セッションを出す。同じメールが別アカウントに
//                                   既にあれば作らず return_to へ #sk-auth-error=link-needed を付けて 302（自動リンクしない）。
//                                   失敗は生 JSON ではなく return_to（許可オリジンだけ。無ければ account.sk-hub.jp）へ
//                                   #sk-auth-error=<理由>&sk-auth-provider=<provider> を付けて 302 で戻す（画面が日本語で知らせる）
//                                   state Cookie に u があれば後付けリンク: auth_identities に 1 行足して return_to へ
//                                   #sk-auth-linked=<provider> で戻す（セッションは新しく作らない。ほかのアカウントの行なら in-use）
//                                   （LINE / Kakao はメールを取らないので email は空・email_verified は false でセッションを作る）
//
// Phase 6 PR 6-12-D（パスキー / LIFF。中身は src/passkey.js・src/liff.js・src/webauthn.js）:
//   POST /passkey/register/options  … ログイン中の人のパスキー登録の準備（Bearer 必須）。{ ticket, options }
//   POST /passkey/register/verify   … 登録（attestation, fmt=none）を検証して auth_passkeys に 1 行足す
//   POST /passkey/login/options     … パスキーログインの準備（discoverable credential）。{ ticket, options }
//   POST /passkey/login/verify      … アサーションを検証し、そのパスキーの uid でセッションを発行（passkey）
//   POST /auth/liff（/auth/line/liff）… LINE ミニアプリのアクセストークンを LINE で確かめ、auth_identities(line, userId) の
//                                   アカウントでセッションを発行（旧 sk-api の POST /auth/liff の置き換え。自動でアカウントは作らない）
//
// Phase 6 PR 6-17-A（サービス間の内部 API。中身は src/internal-api.js。X-Internal-Key = INTERNAL_KEY 必須）:
//   POST /internal/password/verify     … Artichoke SK 系列アダプタ用のパスワード照合（PBKDF2。auth_credentials）
//   POST /internal/account/password    … 現在のパスワード照合 → 新パスワードへ更新 → その人のセッションを全失効
//   POST /internal/sessions/revoke-all … account_uid の auth_sessions を全失効
//   ※ 公開ルート（CORS・IP の回数制限あり）とは別に、handle() が /internal/… を直接 handleInternal へ回す
//
// Phase 6 PR 6-11（アカウント管理。中身は src/account-api.js。Firebase Auth との機能差を埋める）:
//   POST   /auth/password/signup / /auth/email/verify / /auth/email/resend
//   POST   /auth/password/reset/request / /auth/password/reset/confirm / /auth/password/change
//   POST   /auth/email/change/request / /auth/email/change/confirm / /auth/reauth/password
//   GET    /session/list・DELETE /session/:sid・POST /session/revoke-all
//   GET    /auth/methods・DELETE /auth/methods/:provider・DELETE /auth/account
//
// ・まだ本番デプロイ・本番切替はしない（SK の確認後）。既存の Firebase Auth・Firestore・既存 Worker はそのまま。
// ・秘密値（AUTH_SIGNING_JWK・SA_PRIVATE_KEY）は Cloudflare のシークレット。値はログ・レスポンスに出さない。
// ・リフレッシュトークンの生の値は D1 に保存しない（SHA-256 だけ）。refresh のたびに付け替える（前のは使えなくなる）。
// ・環境: DB（D1: sk-hub-auth）・RATE_LIMIT（namespace 2008）・AUTH_SIGNING_JWK（secret）・FIREBASE_PROJECT・
//         AUTH_ISSUER / AUTH_AUDIENCE / AUTH_ACCESS_TTL / AUTH_REFRESH_TTL・AUTH_JWKS_URL / FIREBASE_JWKS_URL（検証用・任意）・
//         INTERNAL_KEY（secret。hub-data の内部 API 用。Phase 6 PR 6-15。DATA サービスバインディングで sk-hub-data を呼ぶ。
//         未設定なら /auth/password/login の移行前 SK Hub ID・/session/refresh・OAuth callback などの disabled 確認は 503 not-configured）・
//         FIREBASE_API_KEY（移行ブリッジ /session/exchange の disabled 確認と、D1 に無いメールの Firebase 照合にだけ使う。
//         未設定なら D1 に無いメールは 401 invalid-credentials）・
//         SA_EMAIL / SA_PRIVATE_KEY（secret。Phase 6 PR 6-15 以降は使わない。旧 Firestore 読み取りの残り。vars は後始末で消す）・
//         GOOGLE_OAUTH_CLIENT_ID / GITHUB_OAUTH_CLIENT_ID / MICROSOFT_OAUTH_CLIENT_ID / MICROSOFT_OAUTH_TENANT（vars・公開）・
//         GOOGLE_OAUTH_CLIENT_SECRET / GITHUB_OAUTH_CLIENT_SECRET / MICROSOFT_OAUTH_CLIENT_SECRET（secret）・
//         LINE_LOGIN_CHANNEL_ID / KAKAO_REST_API_KEY（vars・公開。Kakao は旧名 KAKAO_CLIENT_ID でも可）・
//         LINE_LOGIN_CHANNEL_SECRET / KAKAO_CLIENT_SECRET（secret。未設定のあいだ /auth/line/*・/auth/kakao/* は 503 not-configured）

import { signJwt, localPublicJwks, publicJwksList, hasSigningKey, JWKS_MAX_AGE } from "./jwt.js";
import {
  authIssuer, authAudience, accessTtl, refreshTtl,
  buildAccessClaims, publicPrincipal, LOGIN_PROVIDERS,
  normalizeEmail, isValidEmail, isValidUid, isNewAuthAccountUid
} from "./claims.js";
import { verifyFirebaseToken, verifyAuthToken, bearer } from "./verify.js";
import {
  newSessionId, newRefreshToken, isRefreshTokenFormat, sha256Hex,
  createSession, findSessionByRefreshHash, rotateSession,
  recordRotatedRefreshHash, findRotatedSessionByRefreshHash,
  revokeSessionByRefreshHash, revokeSessionBySid
} from "./sessions.js";
import { lookupFirebaseAccountByIdToken, lookupAccountStatusByUid } from "./account-status.js";
import { hashPassword, verifyPassword, PASSWORD_MAX_LENGTH } from "./password.js";
import {
  findCredentialByEmail, saveCredential, CREDENTIAL_SOURCE_FIREBASE_LAZY, CREDENTIAL_SOURCE_SIGNUP_PENDING, CREDENTIAL_SOURCE_SIGNUP
} from "./credentials.js";
import { resolveSkUid } from "./identity.js";
import { hasDataAccess, readHubIdentity, hubAccountExists } from "./hub-data.js";
import { firebaseSignInWithPassword } from "./firebase-auth.js";
import {
  OAUTH_PROVIDERS, OAUTH_COOKIE, OAUTH_COOKIE_MAX_AGE, DEFAULT_OAUTH_RETURN_TO,
  isOAuthProviderConfigured, validateReturnTo, newOAuthRequest, signOAuthState, verifyOAuthState,
  buildAuthorizeUrl, completeOAuthProfile, constantTimeEqualString, canCreateFirstAccount
} from "./oauth.js";
import { findAuthIdentity, updateAuthIdentityEmail, findAuthIdentityByEmail, findAuthIdentityByAccountAndProvider, insertAuthIdentity, newOAuthAccountUid, updateAuthIdentityProfile, readAccountProfile } from "./identities.js";
import {
  REFRESH_COOKIE, corsHeaders, json, withSecurityHeaders, readCookie, refreshCookie, readJson
} from "./http.js";
import {
  handleSignup, handleEmailVerify, handleEmailResend,
  handlePasswordResetRequest, handlePasswordResetConfirm, handlePasswordChange,
  handleEmailChangeRequest, handleEmailChangeConfirm, handleReauthPassword,
  handleSessionList, handleSessionRevoke, handleRevokeAll,
  handleMethods, handleMethodUnlink, handleAccountDelete
} from "./account-api.js";
import {
  handlePasskeyRegisterOptions, handlePasskeyRegisterVerify, handlePasskeyLoginOptions, handlePasskeyLoginVerify, handlePasskeyDelete
} from "./passkey.js";
import { handleLiffSignIn } from "./liff.js";
import { handleInternal } from "./internal-api.js";

export { REFRESH_COOKIE };

// Origin は完全一致の許可リストだけ（sk-hub.jp と、そのブランドサイト・アカウント・管理・サポート・地域版・開発者向け）
// Phase 6 PR 6-14: 地域ホスト（kr/cn/tw/eu/global）・www・admin・develop を追加（wrangler.jsonc の ALLOWED_ORIGINS と同じ並び。片方だけ変えない）
const ALLOWED_ORIGINS = [
  "https://sk-hub.jp",
  "https://www.sk-hub.jp",
  "https://account.sk-hub.jp",
  "https://admin.sk-hub.jp",
  "https://support.sk-hub.jp",
  "https://yeorm.sk-hub.jp",
  "https://obang.sk-hub.jp",
  "https://kr.sk-hub.jp",
  "https://cn.sk-hub.jp",
  "https://tw.sk-hub.jp",
  "https://eu.sk-hub.jp",
  "https://global.sk-hub.jp",
  "https://develop.sk-hub.jp"
];

// リフレッシュトークンの Cookie 名・応答の小道具（json・corsHeaders など）は src/http.js（account-api.js と共有）

// OAuth のプロバイダ名 → セッション・アクセストークンに載せる login_provider（値は同じ名前）
const OAUTH_LOGIN_PROVIDERS = {
  google: LOGIN_PROVIDERS.GOOGLE,
  github: LOGIN_PROVIDERS.GITHUB,
  microsoft: LOGIN_PROVIDERS.MICROSOFT,
  line: LOGIN_PROVIDERS.LINE,
  kakao: LOGIN_PROVIDERS.KAKAO
};

function allowedOrigins(env) {
  const extra = env && typeof env.ALLOWED_ORIGINS === "string" && env.ALLOWED_ORIGINS.trim();
  return extra ? extra.split(",").map((s) => s.trim()).filter(Boolean) : ALLOWED_ORIGINS;
}

// OAuth の state / nonce / PKCE verifier / return_to を入れる短命 Cookie（10 分）。HMAC 署名付きで、callback で即削除する
function oauthCookie(value, maxAge) {
  return `${OAUTH_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAge))}`;
}

// リフレッシュトークンは Cookie を優先（ブラウザ）。非ブラウザのクライアント・curl は body.refresh_token でもよい
async function refreshTokenFrom(request, body) {
  const c = readCookie(request, REFRESH_COOKIE);
  if (c) return c;
  if (body && typeof body.refresh_token === "string") return body.refresh_token;
  return "";
}

// ---------- /.well-known/jwks.json ----------
async function handleJwks(request, env) {
  if (request.method !== "GET" && request.method !== "HEAD") return json(405, { error: "method" }, "");
  if (!hasSigningKey(env)) return json(503, { error: "not-configured" }, "");
  const keys = await publicJwksList(env);
  return new Response(request.method === "HEAD" ? null : JSON.stringify({ keys }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${JWKS_MAX_AGE}`,
      "Access-Control-Allow-Origin": "*"
    }
  });
}

// ---------- POST /session/exchange（移行ブリッジ: Firebase ID トークン → 新セッション） ----------
async function handleExchange(request, env, origin) {
  let token = bearer(request);
  if (!token) {
    const body = await readJson(request);
    token = body && typeof body.idToken === "string" ? body.idToken
      : (body && typeof body.firebaseToken === "string" ? body.firebaseToken : "");
  }
  if (!token) return json(401, { error: "no-token" }, origin);
  const principal = await verifyFirebaseToken(env, token);
  if (!principal) return json(401, { error: "invalid-token" }, origin);
  if (principal.loginProvider === LOGIN_PROVIDERS.ANONYMOUS) return json(403, { error: "anonymous-not-supported" }, origin);
  if (principal.loginProvider === LOGIN_PROVIDERS.OF8 || principal.loginProvider === LOGIN_PROVIDERS.UNKNOWN) {
    return json(403, { error: "provider-not-supported" }, origin);
  }
  if (!env.DB || !hasSigningKey(env)) return json(503, { error: "not-configured" }, origin);

  // Firebase Auth で無効化（disabled）されたアカウントにはセッションを出さない（Identity Toolkit の accounts:lookup）
  //  ・FIREBASE_API_KEY が無い → 503 not-configured（閉じる方向）／ 上流の障害 → 502 upstream
  const status = await lookupFirebaseAccountByIdToken(env, token);
  if (!status.ok) {
    if (status.error === "not-configured") return json(503, { error: "not-configured" }, origin);
    if (status.error === "invalid-token") return json(401, { error: "invalid-token" }, origin);
    return json(502, { error: "upstream" }, origin);
  }
  if (!status.found) return json(401, { error: "invalid-token" }, origin);
  if (status.disabled) return json(403, { error: "disabled" }, origin);

  const now = Math.floor(Date.now() / 1000);
  const sid = newSessionId();
  const refreshToken = newRefreshToken();
  const refreshHash = await sha256Hex(refreshToken);
  const aTtl = accessTtl(env);
  const rTtl = refreshTtl(env);
  const expiresAt = now + rTtl;
  const authTime = principal.authTime || now;

  await createSession(env, {
    sid, uid: principal.uid, refreshHash, provider: principal.loginProvider,
    email: principal.email, emailVerified: principal.emailVerified, authTime, createdAt: now, expiresAt
  });
  const access = await signJwt(env, buildAccessClaims({
    uid: principal.uid, email: principal.email, emailVerified: principal.emailVerified,
    loginProvider: principal.loginProvider, authTime, sid, now, ttl: aTtl,
    issuer: authIssuer(env), audience: authAudience(env)
  }));
  // リフレッシュトークンは本文には出さない（HttpOnly Cookie だけ）
  return json(200, {
    token_type: "Bearer", access_token: access, expires_in: aTtl,
    uid: principal.uid, login_provider: principal.loginProvider
  }, origin, { "Set-Cookie": refreshCookie(refreshToken, rTtl) });
}

// ---------- POST /session/refresh ----------
async function handleRefresh(request, env, origin) {
  if (!env.DB || !hasSigningKey(env)) return json(503, { error: "not-configured" }, origin);
  const body = await readJson(request);
  const token = await refreshTokenFrom(request, body);
  if (!token) return json(400, { error: "refresh-token-required" }, origin);
  if (!isRefreshTokenFormat(token)) return json(401, { error: "invalid-refresh-token" }, origin);

  const hash = await sha256Hex(token);
  const now = Math.floor(Date.now() / 1000);

  // すでに付け替え済みの旧トークンが持ち込まれたら再利用（盗まれたトークンの使い回しなど）とみなし、
  // そのセッションを失効させる（新しいトークンも一緒に使えなくなる）。履歴の表が無い環境では空で扱う
  let reusedSid = "";
  try {
    reusedSid = await findRotatedSessionByRefreshHash(env, hash);
  } catch (e) {
    reusedSid = "";
  }
  if (reusedSid) {
    await revokeSessionBySid(env, reusedSid, now);
    return json(401, { error: "refresh-token-reused" }, origin, { "Set-Cookie": refreshCookie("", 0) });
  }

  const row = await findSessionByRefreshHash(env, hash);
  if (!row) return json(401, { error: "invalid-refresh-token" }, origin);
  if (row.revoked_at) return json(401, { error: "session-revoked" }, origin);
  if (!(Number(row.expires_at) > now)) return json(401, { error: "session-expired" }, origin);

  // 無効化（disabled）されたアカウントは更新させない（セッションも失効させる）
  //   Phase 6 PR 6-15: Firebase の accounts:lookup は呼ばず、hub-data の内部 API で hub_identities.status を見る
  //   （SA_PRIVATE_KEY は要らない。INTERNAL_KEY 未設定は 503 not-configured、hub-data の障害は 502 upstream で閉じる）
  //   Phase 6 PR 6-16-B: 新 Auth だけで作った SK Hub Account（hubid_ / sk_ の uid）は Firebase に対応するアカウントが無く、
  //   hub_identities にも行が無いので、確認自体を飛ばす
  if (!isNewAuthAccountUid(row.uid)) {
    const status = await lookupAccountStatusByUid(env, row.uid);
    if (!status.ok) {
      if (status.error === "not-configured") return json(503, { error: "not-configured" }, origin);
      if (status.error === "invalid-token") return json(401, { error: "invalid-refresh-token" }, origin);
      return json(502, { error: "upstream" }, origin);
    }
    if (status.disabled) {
      await revokeSessionBySid(env, row.sid, now);
      return json(403, { error: "disabled" }, origin, { "Set-Cookie": refreshCookie("", 0) });
    }
  }

  const nextToken = newRefreshToken();
  const nextHash = await sha256Hex(nextToken);
  const rTtl = refreshTtl(env);
  const expiresAt = now + rTtl;
  // CAS: 旧ハッシュが今も同じ行にあり、失効しておらず期限内のときだけ 1 行だけ付け替える
  const changed = await rotateSession(env, row.sid, hash, nextHash, now, expiresAt);
  if (changed !== 1) {
    // 同時の更新に負けた（同じ旧トークンを別のリクエストが先に使った）→ 再利用としてセッションを失効
    await revokeSessionBySid(env, row.sid, now);
    return json(401, { error: "refresh-token-reused" }, origin, { "Set-Cookie": refreshCookie("", 0) });
  }
  try {
    await recordRotatedRefreshHash(env, hash, row.sid, now);
  } catch (e) {
    // 履歴を残せなくても refresh は成立させる（次の再利用検知だけが効かなくなる）
  }

  const aTtl = accessTtl(env);
  const access = await signJwt(env, buildAccessClaims({
    uid: row.uid, email: row.email, emailVerified: row.email_verified === 1 || row.email_verified === true,
    loginProvider: row.provider, authTime: Number(row.auth_time), sid: row.sid,
    now, ttl: aTtl, issuer: authIssuer(env), audience: authAudience(env)
  }));
  return json(200, {
    token_type: "Bearer", access_token: access, expires_in: aTtl, uid: row.uid
  }, origin, { "Set-Cookie": refreshCookie(nextToken, rTtl) });
}

// ---------- POST /session/logout ----------
async function handleLogout(request, env, origin) {
  if (!env.DB) return json(503, { error: "not-configured" }, origin);
  const body = await readJson(request);
  const now = Math.floor(Date.now() / 1000);
  const token = await refreshTokenFrom(request, body);
  let ok = false;

  if (token && isRefreshTokenFormat(token)) {
    const hash = await sha256Hex(token);
    await revokeSessionByRefreshHash(env, hash, now);
    // 付け替え済みの旧トークンでログアウトされたときも、そのセッションを失効させる
    try {
      const sid = await findRotatedSessionByRefreshHash(env, hash);
      if (sid) await revokeSessionBySid(env, sid, now);
    } catch (e) {
      // 履歴の表が無い環境では何もしない
    }
    ok = true;
  } else {
    const accessToken = bearer(request);
    if (accessToken && hasSigningKey(env)) {
      const principal = await verifyAuthToken(env, accessToken, { jwks: await localPublicJwks(env) });
      if (principal && principal.sid) {
        await revokeSessionBySid(env, principal.sid, now);
        ok = true;
      }
    }
  }
  if (!ok) return json(400, { error: "refresh-token-required" }, origin);
  return json(200, { ok: true }, origin, { "Set-Cookie": refreshCookie("", 0) });
}

// ---------- GET /session/me（/api/me 相当の最小） ----------
async function handleMe(request, env, origin) {
  const token = bearer(request);
  if (!token) return json(401, { error: "no-token" }, origin);
  if (!hasSigningKey(env)) return json(503, { error: "not-configured" }, origin);
  const principal = await verifyAuthToken(env, token, { jwks: await localPublicJwks(env) });
  if (!principal) return json(401, { error: "invalid-token" }, origin);
  // 表示用の名前・アイコン（auth_identities に保存した最新のもの。列がまだ無い D1 や未設定でも空で返し、200 のまま）
  const profile = await readAccountProfile(env, principal.uid);
  return json(200, { ...publicPrincipal(principal), display_name: profile.displayName, photo_url: profile.photoUrl }, origin);
}

// ---------- POST /auth/password/login（SK Hub ID: メール＋パスワード。案A lazy migration） ----------
//   ① D1 auth_credentials に同じメールの行があれば、そこで照合（PBKDF2-HMAC-SHA-256・定数時間比較）
//   ② 無ければ FIREBASE_API_KEY がある間だけ Firebase accounts:signInWithPassword に照合し、成功したら PBKDF2 で D1 に保存
//   ③ Phase 6 PR 6-16: 新 Auth の新規サインアップ（source=signup）は Firebase を引かずに identity_uid を sk_uid にして
//      初回アカウント作成の受け皿にする（同じメールが OAuth の対応表にあれば 409 link-needed）
//   ④ 移行前の SK Hub ID（firebase_lazy）は hub_identities / accounts の規則（_workers/hub-id の /exchange と同じ）で
//      sk_uid を引き継ぎ、新しいセッションを発行。Phase 6 PR 6-15: 対応表と accounts の実在確認は Firestore ではなく
//      hub-data の内部 API（GET /internal/identities/:identityUid・GET /internal/accounts/:uid）で行う
//   ④' Phase 6 PR 6-16-C: ④ で SK Hub Account がまだ無い「作成途中」の人（hub_identities.accountUid == identity_uid だが
//      accounts/{identity_uid} が無い）は、③ と同じく identity_uid を sk_uid にしてセッションを出し（new_account: true）、
//      クライアントが /account/ の規約同意から POST /me/account で accounts の行を作る（旧 hub-id broker の /create-account と同じ規則）。
//      同じメールがほかのログイン手段（auth_identities）に使われていたら 409 link-needed
//   200 { token_type, access_token, expires_in, uid, login_provider: "hub_id", migrated, new_account } ＋ Set-Cookie（refresh）
//   ② は FIREBASE_API_KEY がある間だけ。未設定（Firebase 切り離し後）は D1 に無いメールを 503 ではなく 401 invalid-credentials にする
//   400 invalid-request / 401 invalid-credentials / 403 disabled・email-not-verified・not-linked / 409 link-needed /
//   429 rate-limited / 502 upstream / 503 not-configured（DB・署名鍵・移行前の SK Hub ID は INTERNAL_KEY（hub-data）も未設定）
// パスワード・メール・鍵・トークンの値はログにもレスポンスにも出さない。
async function handlePasswordLogin(request, env, origin) {
  if (!env.DB || !hasSigningKey(env)) return json(503, { error: "not-configured" }, origin);
  const body = await readJson(request);
  const email = body && typeof body.email === "string" ? normalizeEmail(body.email) : "";
  const password = body && typeof body.password === "string" ? body.password : "";
  if (!isValidEmail(email) || !password || password.length > PASSWORD_MAX_LENGTH) {
    return json(400, { error: "invalid-request" }, origin);
  }

  // メール単位の回数制限（IP 単位の制限は routing の RATE_LIMIT で済み。キーにはメールの生の値を使わない）
  if (env.RATE_LIMIT) {
    const { success } = await env.RATE_LIMIT.limit({ key: "pw:" + (await sha256Hex(email)) });
    if (!success) return json(429, { error: "rate-limited" }, origin);
  }

  const now = Math.floor(Date.now() / 1000);
  let identityUid = "";
  let migrated = false;
  let newAccount = false;

  const credential = await findCredentialByEmail(env, email);
  if (credential) {
    // ① D1 に保存済み（lazy migration 後 / 新規サインアップ）: D1 だけで照合する。間違っていても Firebase には問い合わせない
    const source = credential.source;
    const newSignup = source === CREDENTIAL_SOURCE_SIGNUP || source === CREDENTIAL_SOURCE_SIGNUP_PENDING;
    // 移行前の SK Hub ID（firebase_lazy）は sk_uid の解決に hub-data の内部 API（INTERNAL_KEY）が要る。
    // Phase 6 PR 6-15: SA_PRIVATE_KEY（Firebase）はもう要らない。
    // Phase 6 PR 6-16: 新 Auth の新規サインアップ（signup / signup_pending）は hub-data も使わずにログインまで進める
    if (!newSignup && !hasDataAccess(env)) return json(503, { error: "not-configured" }, origin);
    if (!(await verifyPassword(password, credential))) return json(401, { error: "invalid-credentials" }, origin);
    // Phase 6 PR 6-11: 新規サインアップでメール確認がまだの人にはセッションを出さない（正しいパスワードのときだけこの 403）
    if (source === CREDENTIAL_SOURCE_SIGNUP_PENDING) return json(403, { error: "email-not-verified" }, origin);
    identityUid = typeof credential.uid === "string" ? credential.uid : "";
  } else {
    // ② まだ D1 に無い人: FIREBASE_API_KEY がある間だけ Firebase で照合し、成功したら PBKDF2 で D1 に保存（案A）
    //    Phase 6 PR 6-15: Firebase 未設定なら照合先が無いので、アカウントが無いのと同じ 401 invalid-credentials を返す
    //    （503 not-configured だとメールが登録済みかどうかを漏らすし、Firebase 切り離し後は常に 503 になってしまう）
    if (typeof env.FIREBASE_API_KEY !== "string" || !env.FIREBASE_API_KEY) {
      return json(401, { error: "invalid-credentials" }, origin);
    }
    const fb = await firebaseSignInWithPassword(env, email, password);
    if (!fb.ok) {
      if (fb.error === "not-configured") return json(503, { error: "not-configured" }, origin);
      if (fb.error === "disabled") return json(403, { error: "disabled" }, origin);
      if (fb.error === "unverified") return json(403, { error: "email-not-verified" }, origin);
      if (fb.error === "invalid") return json(401, { error: "invalid-credentials" }, origin);
      return json(502, { error: "upstream" }, origin);
    }
    identityUid = fb.localId;
    const record = await hashPassword(password);
    await saveCredential(env, {
      uid: identityUid, email, scheme: record.scheme, iterations: record.iterations,
      salt: record.salt, passwordHash: record.passwordHash,
      source: CREDENTIAL_SOURCE_FIREBASE_LAZY, now
    });
    migrated = true;
  }
  if (!isValidUid(identityUid)) return json(401, { error: "invalid-credentials" }, origin);

  let accountUid = "";
  if (credential && credential.source === CREDENTIAL_SOURCE_SIGNUP) {
    // ③ Phase 6 PR 6-16: 新 Auth で作った SK Hub ID（サインアップ → メール確認済み）の受け皿。
    //   Firebase の対応表（hub_identities）も accounts の読み取りも引かずに、この SK Hub ID 自身（identity_uid）を
    //   sk_uid にする（旧 hub-id broker の /create-account と同じ規則: identity_uid == sk_uid）。
    //   まだ SK Hub Account（accounts の行）が無くてもセッションを出し、クライアントは規約同意の画面から
    //   POST /me/account（data.sk-hub.jp）で accounts の行を作る（account.js は未登録 → 規約同意を出す）。
    //   ・同じメールがほかのログイン手段（auth_identities）に使われていたら、二重のアカウントを作らず 409 link-needed
    //     （自分のアカウントに繋がっている行（account_uid が identity_uid と同じ）は除く）
    if (await findAuthIdentityByEmail(env, email, { excludeAccountUid: identityUid })) return json(409, { error: "link-needed" }, origin);
    accountUid = identityUid;
    newAccount = true;
  } else {
    // ④ 移行前の SK Hub ID（firebase_lazy）: hub_identities / accounts の規則で sk_uid を解決（_workers/hub-id の /exchange と同じ）
    //   Phase 6 PR 6-15: Firestore ではなく hub-data の内部 API で読む（失敗は 502 upstream で閉じる）
    let identity = null;
    let accountExists = false;
    let ownAccountExists = false;
    try {
      identity = await readHubIdentity(env, identityUid);
      if (identity && identity.accountUid) {
        accountExists = await hubAccountExists(env, identity.accountUid);
      } else {
        ownAccountExists = await hubAccountExists(env, identityUid);
      }
    } catch (e) {
      return json(502, { error: "upstream" }, origin);
    }
    const resolved = resolveSkUid({ identityUid, identity, accountExists, ownAccountExists });
    if (resolved.action === "deny") {
      return json(403, { error: resolved.reason === "disabled" ? "disabled" : "not-linked" }, origin);
    }
    if (resolved.action === "not-linked" && resolved.reason === "create-account") {
      // ④' Phase 6 PR 6-16-C: 旧 hub-id 時代に SK Hub Account を作り終えていない人（hub_identities.accountUid == identity_uid だが
      //   accounts/{identity_uid} がまだ無い）。パスワードは正しいので、新規サインアップ（③）と同じく identity_uid を
      //   sk_uid にしてセッションを出し、クライアントが /account/ の規約同意から POST /me/account で accounts の行を作る
      //   （旧 hub-id broker の /create-account と同じ規則: identity_uid == sk_uid）。
      //   ・同じメールがほかのログイン手段（auth_identities）に使われていたら、二重のアカウントを作らず 409 link-needed
      //     （自分のアカウントに繋がっている行（account_uid が identity_uid と同じ）は除く）
      //   ・これが無いと、パスワード再設定で D1 に移した人（Firebase には新しいパスワードが無い）が 403 not-linked のあと
      //     従来の Firebase 経路にも戻れず、SK Hub Account を作れないまま締め出される
      if (await findAuthIdentityByEmail(env, email, { excludeAccountUid: identityUid })) return json(409, { error: "link-needed" }, origin);
      accountUid = identityUid;
      newAccount = true;
    } else if (resolved.action !== "sign-in" || !isValidUid(resolved.accountUid)) {
      return json(403, { error: "not-linked", reason: resolved.reason || "unlinked" }, origin);
    } else {
      accountUid = resolved.accountUid;
    }
  }

  const sid = newSessionId();
  const refreshToken = newRefreshToken();
  const refreshHash = await sha256Hex(refreshToken);
  const aTtl = accessTtl(env);
  const rTtl = refreshTtl(env);
  const expiresAt = now + rTtl;

  await createSession(env, {
    sid, uid: accountUid, refreshHash, provider: LOGIN_PROVIDERS.HUB_ID,
    email, emailVerified: true, authTime: now, createdAt: now, expiresAt
  });
  const access = await signJwt(env, buildAccessClaims({
    uid: accountUid, email, emailVerified: true,
    loginProvider: LOGIN_PROVIDERS.HUB_ID, authTime: now, sid, now, ttl: aTtl,
    issuer: authIssuer(env), audience: authAudience(env)
  }));
  // リフレッシュトークンは本文には出さない（HttpOnly Cookie だけ）
  return json(200, {
    token_type: "Bearer", access_token: access, expires_in: aTtl,
    uid: accountUid, login_provider: LOGIN_PROVIDERS.HUB_ID, migrated, new_account: newAccount
  }, origin, { "Set-Cookie": refreshCookie(refreshToken, rTtl) });
}

// ---------- GET /auth/:provider/start（OAuth 2.0 開始: state・nonce・PKCE S256 を署名 Cookie に入れて 302） ----------
//   任意の return_to は許可オリジン（CORS と同じ完全一致）の https URL だけ。無ければ https://account.sk-hub.jp/
//   client_id / client_secret が未設定（Microsoft は Azure のアプリ登録待ち）は 503 not-configured
async function handleOAuthStart(request, env, origin, provider) {
  if (!isOAuthProviderConfigured(env, provider)) return json(503, { error: "not-configured" }, origin);
  if (!env.DB || !hasSigningKey(env)) return json(503, { error: "not-configured" }, origin);
  const url = new URL(request.url);
  const rt = validateReturnTo(url.searchParams.get("return_to") || "", allowedOrigins(env));
  if (!rt.ok) return json(400, { error: "invalid-return-to" }, origin);

  const req = await newOAuthRequest();
  const now = Math.floor(Date.now() / 1000);
  const cookieValue = await signOAuthState(env, {
    p: provider, s: req.state, n: req.nonce, v: req.verifier, r: rt.value, e: now + OAUTH_COOKIE_MAX_AGE
  });
  if (!cookieValue) return json(503, { error: "not-configured" }, origin);
  const location = buildAuthorizeUrl(env, provider, req);
  if (!location) return json(503, { error: "not-configured" }, origin);

  return new Response(null, {
    status: 302,
    headers: {
      Location: location,
      "Cache-Control": "no-store",
      "Set-Cookie": oauthCookie(cookieValue, OAUTH_COOKIE_MAX_AGE),
      ...(origin ? corsHeaders(origin) : { Vary: "Origin" })
    }
  });
}

// ---------- GET /auth/:provider/callback（state 検証 → code 交換 → プロフィール検証 → セッション発行 → 302） ----------
//   ・state は署名 Cookie と定数時間比較し、成否にかかわらず Cookie を即削除する（Max-Age=0）
//   ・認証できた人でも auth_identities(provider, subject) に無ければ not-linked で戻す（新規アカウントを自動で作らない・自動リンクしない）
//     Phase 6 PR 6-16-B: Google / GitHub のメール確認済みの未登録プロフィールだけは、初回の SK Hub Account（sk_… の sk_uid）を
//     作って auth_identities に 1 行足し、セッションを出す。同じメールが別アカウントの行に既にあるときは作らず、
//     自動リンクもしない（return_to へ #sk-auth-error=link-needed を付けて 302。アカウントのページが既存の文言で知らせる）
//   ・失敗はすべて return_to（許可オリジンだけ。無ければ account.sk-hub.jp）へ #sk-auth-error=<理由>&sk-auth-provider=<provider> の 302 で戻す
//   ・state Cookie に u（GET /auth/:provider/link で入れたつなぐ先の uid）があるときは後付けリンク（セッションは作らない）
//   ・成功時はリフレッシュトークン（__Host-sk_auth_rt）を HttpOnly Cookie で付けて return_to へ 302（URL にトークンを載せない）
//     アクセストークンはクライアントが POST /session/refresh で受け取る
//   ・秘密値・認可コード・id_token・プロバイダのアクセストークンはログにもレスポンスにも出さない

// Phase 6 PR 6-16-B: 失敗の理由を return_to のハッシュで返す（LINE / Kakao の戻りと同じ #sk-auth-error=<理由>）。
//   理由の種類とプロバイダ名だけを載せ、メール・subject・トークンは URL に載せない
function authErrorReturnUrl(returnTo, error, provider = "") {
  try {
    const u = new URL(returnTo);
    const params = new URLSearchParams({ "sk-auth-error": String(error || "") });
    if (provider) params.set("sk-auth-provider", provider);
    u.hash = params.toString();
    return u.toString();
  } catch (e) {
    return returnTo;
  }
}

// 後付けリンクが成功したときの戻り先（#sk-auth-linked=<provider>）。アカウントのページが「つなぎました」と知らせる
function authLinkedReturnUrl(returnTo, provider) {
  try {
    const u = new URL(returnTo);
    const params = new URLSearchParams({ "sk-auth-linked": String(provider || "") });
    u.hash = params.toString();
    return u.toString();
  } catch (e) {
    return returnTo;
  }
}

async function handleOAuthCallback(request, env, origin, provider) {
  const url = new URL(request.url);
  const clearOAuth = oauthCookie("", 0);
  const now = Math.floor(Date.now() / 1000);
  const saved = await verifyOAuthState(env, readCookie(request, OAUTH_COOKIE));
  // 戻す先は署名付き Cookie の return_to（許可オリジンだけ）を再確認して使う。無ければ既定の account.sk-hub.jp
  const rt = saved && typeof saved.r === "string" ? validateReturnTo(saved.r, allowedOrigins(env)) : { ok: false, value: DEFAULT_OAUTH_RETURN_TO };
  const back = rt.ok ? rt.value : DEFAULT_OAUTH_RETURN_TO;

  // callback の失敗は生 JSON ではなく、画面（return_to）へ #sk-auth-error=<理由>&sk-auth-provider=<provider> を付けて 302 で戻す
  const redirectTo = (location) => {
    const headers = new Headers({ Location: location, "Cache-Control": "no-store", Vary: "Origin" });
    headers.append("Set-Cookie", clearOAuth);
    if (origin) for (const [k, v] of Object.entries(corsHeaders(origin))) headers.set(k, v);
    return new Response(null, { status: 302, headers });
  };
  const fail = (error) => redirectTo(authErrorReturnUrl(back, error, provider));

  if (!isOAuthProviderConfigured(env, provider)) return fail("not-configured");
  if (!env.DB || !hasSigningKey(env)) return fail("not-configured");

  if (!saved || saved.p !== provider
    || typeof saved.s !== "string" || !saved.s
    || typeof saved.n !== "string" || !saved.n
    || typeof saved.v !== "string" || !saved.v
    || typeof saved.e !== "number" || !(saved.e > now)) {
    return fail("invalid-state");
  }
  if (!constantTimeEqualString(url.searchParams.get("state") || "", saved.s)) {
    return fail("invalid-state");
  }
  if (!rt.ok) return fail("invalid-return-to");
  const returnTo = rt.value;
  if (url.searchParams.get("error")) return fail("oauth-denied");

  const code = url.searchParams.get("code") || "";
  if (!code || code.length > 4096) return fail("invalid-request");

  let result;
  try {
    result = await completeOAuthProfile(env, provider, { code, verifier: saved.v, nonce: saved.n });
  } catch (e) {
    console.error("auth-failed", String((e && e.message) || e).slice(0, 80));
    return fail("upstream");
  }
  if (!result.ok) return fail(result.error);
  const profile = result.profile;

  // 後付けリンク（GET /auth/:provider/link から始めたとき）: state Cookie の u = つなぐ先の account_uid。
  //   セッションは新しく作らず、auth_identities(provider, subject) に 1 行足して return_to へ #sk-auth-linked=<provider> で戻す
  //   ・同じ (provider, subject) がほかのアカウントにある → in-use ／ つなぐ先に別の同じプロバイダがある → already-linked
  if (typeof saved.u === "string" && saved.u) {
    const linkUid = saved.u;
    if (!isValidUid(linkUid)) return fail("invalid-state");
    const existing = await findAuthIdentity(env, provider, profile.subject);
    if (existing) {
      if (existing.account_uid !== linkUid) return fail("in-use");
      return redirectTo(authLinkedReturnUrl(returnTo, provider));
    }
    if (await findAuthIdentityByAccountAndProvider(env, provider, linkUid)) return fail("already-linked");
    const email = normalizeEmail(profile.email);
    try {
      await insertAuthIdentity(env, { provider, subject: profile.subject, accountUid: linkUid, email, now });
    } catch (e) {
      // 同じ (provider, subject) を同時に処理した callback が先に書いたとき → 読み直して同じ相手なら成功、別の相手なら in-use
      const again = await findAuthIdentity(env, provider, profile.subject);
      if (!again) return fail("server");
      if (again.account_uid !== linkUid) return fail("in-use");
    }
    return redirectTo(authLinkedReturnUrl(returnTo, provider));
  }

  // auth_identities(provider, subject) → account_uid（sk_uid）。既存の行はそのまま使う（メール一致で自動リンクしない）
  //   Phase 6 PR 6-16-B: 行が無い場合、Google / GitHub のメール確認済みプロフィールに限り、初回の SK Hub Account を作る
  //     ・同じメールが auth_identities の別アカウントに既にあるときは作らない（二重の SK Hub Account を作らない）
  //       → return_to へ #sk-auth-error=link-needed を付けて 302（セッションは出さない・自動リンクしない）
  //     ・LINE / Kakao / Microsoft と、メール未確認・有効なメールなしのプロフィールは not-linked で戻す
  const identity = await findAuthIdentity(env, provider, profile.subject);
  let uid = identity && typeof identity.account_uid === "string" ? identity.account_uid : "";
  if (!identity) {
    if (!canCreateFirstAccount(provider, profile)) return fail("not-linked");
    const email = normalizeEmail(profile.email);
    if (await findAuthIdentityByEmail(env, email)) return fail("link-needed");
    const candidate = newOAuthAccountUid();
    try {
      await insertAuthIdentity(env, { provider, subject: profile.subject, accountUid: candidate, email, now });
      uid = candidate;
    } catch (e) {
      // 同じ (provider, subject) を同時に処理した callback が先に勝ったときだけ、読み直した行の account_uid で続ける
      const again = await findAuthIdentity(env, provider, profile.subject);
      if (!again || !isValidUid(again.account_uid)) return fail("server");
      uid = again.account_uid;
    }
  }
  if (!isValidUid(uid)) return fail("not-linked");
  if (identity && profile.email && normalizeEmail(identity.email) !== profile.email) {
    try {
      await updateAuthIdentityEmail(env, provider, profile.subject, profile.email, now);
    } catch (e) {
      // メールの更新に失敗してもログインは続ける
    }
  }

  // 無効化（disabled）されたアカウントにはセッションを出さない
  //   Phase 6 PR 6-15: Firebase の accounts:lookup は呼ばず、hub-data の内部 API で hub_identities.status を見る
  //   Phase 6 PR 6-16-B: 新 Auth だけで作った SK Hub Account（hubid_ / sk_ の uid）は Firebase に対応するアカウントが無いので
  //   問い合わせない（初回アカウントのログインが通るようにする）
  if (!isNewAuthAccountUid(uid)) {
    const status = await lookupAccountStatusByUid(env, uid);
    if (!status.ok) {
      if (status.error === "not-configured") return fail("not-configured");
      if (status.error === "invalid-token") return fail("not-linked");
      return fail("upstream");
    }
    if (status.disabled) return fail("disabled");
  }

  const sid = newSessionId();
  const refreshToken = newRefreshToken();
  const refreshHash = await sha256Hex(refreshToken);
  const rTtl = refreshTtl(env);
  const expiresAt = now + rTtl;
  const loginProvider = OAUTH_LOGIN_PROVIDERS[provider] || "";
  if (!loginProvider) return fail("invalid-provider");

  // 表示用の名前・アイコンを取り込む（auth_identities の display_name / photo_url）。
  //   ・空の値では既存の保存値を消さない（COALESCE(NULLIF(?, ''), display_name)）。UPDATE の WHERE は provider と subject だけ
  //   ・別のログイン手段で入った名前・アイコンは /session/me が account_uid でまとめて読む
  //   ・列がまだ無い D1（ALTER TABLE 前）や保存の失敗でもログインは止めない（セッションはそのまま発行する）
  try {
    await updateAuthIdentityProfile(env, provider, profile.subject, { displayName: profile.displayName, photoUrl: profile.photoUrl, now });
  } catch (e) {
    // 表示用の保存に失敗してもログインは続ける
  }

  await createSession(env, {
    sid, uid, refreshHash, provider: loginProvider,
    email: profile.email, emailVerified: profile.emailVerified === true,
    authTime: now, createdAt: now, expiresAt
  });

  const headers = new Headers({ Location: returnTo, "Cache-Control": "no-store", Vary: "Origin" });
  headers.append("Set-Cookie", clearOAuth);
  headers.append("Set-Cookie", refreshCookie(refreshToken, rTtl));
  if (origin) for (const [k, v] of Object.entries(corsHeaders(origin))) headers.set(k, v);
  return new Response(null, { status: 302, headers });
}

// ---------- GET /auth/:provider/link（ログイン中の SK Hub Account に、あとから別のプロバイダをつなぐ OAuth 開始） ----------
//   ・最上位の画面遷移で呼ばれる（Authorization ヘッダは付かない）ので、auth.sk-hub.jp の HttpOnly Cookie
//     __Host-sk_auth_rt（リフレッシュトークン）のセッションで本人を確かめる
//   ・state Cookie に u = セッションの uid を入れておき、callback がその account_uid に auth_identities を 1 行足す
//   ・既存のアカウントをつなぐだけ（新しく作らない）。未ログインは 401 no-session
async function handleOAuthLinkStart(request, env, origin, provider) {
  if (!isOAuthProviderConfigured(env, provider)) return json(503, { error: "not-configured" }, origin);
  if (!env.DB || !hasSigningKey(env)) return json(503, { error: "not-configured" }, origin);
  const url = new URL(request.url);
  const rt = validateReturnTo(url.searchParams.get("return_to") || "", allowedOrigins(env));
  if (!rt.ok) return json(400, { error: "invalid-return-to" }, origin);

  const token = readCookie(request, REFRESH_COOKIE);
  if (!token || !isRefreshTokenFormat(token)) return json(401, { error: "no-session" }, origin);
  const now = Math.floor(Date.now() / 1000);
  const session = await findSessionByRefreshHash(env, await sha256Hex(token));
  if (!session || session.revoked_at != null || !(Number(session.expires_at) > now) || !isValidUid(session.uid)) {
    return json(401, { error: "no-session" }, origin);
  }

  const req = await newOAuthRequest();
  const cookieValue = await signOAuthState(env, {
    p: provider, s: req.state, n: req.nonce, v: req.verifier, r: rt.value, e: now + OAUTH_COOKIE_MAX_AGE, u: session.uid
  });
  if (!cookieValue) return json(503, { error: "not-configured" }, origin);
  const location = buildAuthorizeUrl(env, provider, req);
  if (!location) return json(503, { error: "not-configured" }, origin);

  return new Response(null, {
    status: 302,
    headers: {
      Location: location,
      "Cache-Control": "no-store",
      "Set-Cookie": oauthCookie(cookieValue, OAUTH_COOKIE_MAX_AGE),
      ...(origin ? corsHeaders(origin) : { Vary: "Origin" })
    }
  });
}

// ---------- routing ----------
async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const originHeader = request.headers.get("Origin") || "";

  // 公開の JWKS は Origin を問わず返す（公開の鍵だけ）
  if (path === "/.well-known/jwks.json") return handleJwks(request, env);

  // Phase 6 PR 6-17-A: サービス間の内部 API（X-Internal-Key 必須。artichoke-adapter が使う）。
  //   サーバー間専用なので、ブラウザ用の CORS（Origin）確認と IP ごとの回数制限は通さない（守りは INTERNAL_KEY）。
  if (path.startsWith("/internal/")) return handleInternal(request, env, path);

  const allowed = allowedOrigins(env);
  // Origin があるのに許可外なら断る（CORS ヘッダーも付けない）。Origin なし（curl・サーバー間）は CORS ヘッダーなしで通す
  if (originHeader && !allowed.includes(originHeader)) return json(403, { error: "origin" }, "");
  const origin = originHeader || "";

  if (path === "/" || path === "/health") {
    if (request.method !== "GET") return json(405, { error: "method" }, origin);
    return json(200, { ok: true, service: "sk-hub-auth" }, origin);
  }

  // OAuth（Google / GitHub / Microsoft / LINE / Kakao）の開始・後付けリンク・callback。GET だけ（トップレベル遷移なので CORS ヘッダーは付けない）
  const oauthRoute = /^\/auth\/([a-z]+)\/(start|callback|link)$/.exec(path);
  if (oauthRoute) {
    const provider = oauthRoute[1];
    if (!OAUTH_PROVIDERS.includes(provider)) return json(404, { error: "not-found" }, origin);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: origin ? corsHeaders(origin) : { Vary: "Origin" } });
    }
    if (request.method !== "GET") return json(405, { error: "method" }, origin);
    try {
      if (oauthRoute[2] === "start") return await handleOAuthStart(request, env, origin, provider);
      if (oauthRoute[2] === "link") return await handleOAuthLinkStart(request, env, origin, provider);
      return await handleOAuthCallback(request, env, origin, provider);
    } catch (e) {
      console.error("auth-failed", String((e && e.message) || e).slice(0, 80));
      return json(500, { error: "server" }, origin);
    }
  }

  const routes = {
    "/session/exchange": { POST: handleExchange },
    "/session/refresh": { POST: handleRefresh },
    "/session/logout": { POST: handleLogout },
    "/session/me": { GET: handleMe },
    "/session/list": { GET: handleSessionList },
    "/session/revoke-all": { POST: handleRevokeAll },
    "/auth/password/login": { POST: handlePasswordLogin },
    // Phase 6 PR 6-11（src/account-api.js）
    "/auth/password/signup": { POST: handleSignup },
    "/auth/password/reset/request": { POST: handlePasswordResetRequest },
    "/auth/password/reset/confirm": { POST: handlePasswordResetConfirm },
    "/auth/password/change": { POST: handlePasswordChange },
    "/auth/email/verify": { POST: handleEmailVerify },
    "/auth/email/resend": { POST: handleEmailResend },
    "/auth/email/change/request": { POST: handleEmailChangeRequest },
    "/auth/email/change/confirm": { POST: handleEmailChangeConfirm },
    "/auth/reauth/password": { POST: handleReauthPassword },
    "/auth/methods": { GET: handleMethods },
    "/auth/account": { DELETE: handleAccountDelete },
    // Phase 6 PR 6-12-D（src/passkey.js・src/liff.js）: パスキー（WebAuthn）と LIFF（LINE ミニアプリ）のログイン
    "/passkey/register/options": { POST: handlePasskeyRegisterOptions },
    "/passkey/register/verify": { POST: handlePasskeyRegisterVerify },
    "/passkey/login/options": { POST: handlePasskeyLoginOptions },
    "/passkey/login/verify": { POST: handlePasskeyLoginVerify },
    "/auth/liff": { POST: handleLiffSignIn },
    "/auth/line/liff": { POST: handleLiffSignIn }
  };
  const route = routes[path];
  // 動的ルート: DELETE /session/:sid と DELETE /auth/methods/:provider（sid・provider は base64url 風の短い文字列）と
  //   DELETE /passkey/:pid（pid は GET /auth/methods の passkeys[].id = 16 桁の 16 進数）
  const sidMatch = route ? null : /^\/session\/([A-Za-z0-9_-]{1,64})$/.exec(path);
  const methodMatch = route || sidMatch ? null : /^\/auth\/methods\/([a-z]+)$/.exec(path);
  const passkeyMatch = route || sidMatch || methodMatch ? null : /^\/passkey\/([0-9a-f]{16})$/.exec(path);
  if (!route && !sidMatch && !methodMatch && !passkeyMatch) return json(404, { error: "not-found" }, origin);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: origin ? corsHeaders(origin) : { Vary: "Origin" } });
  }

  let handler = null;
  if (route) {
    handler = route[request.method];
    if (!handler) return json(405, { error: "method" }, origin);
  } else if (sidMatch) {
    if (request.method !== "DELETE") return json(405, { error: "method" }, origin);
    const sid = sidMatch[1];
    handler = (req, e, o) => handleSessionRevoke(req, e, o, sid);
  } else if (methodMatch) {
    if (request.method !== "DELETE") return json(405, { error: "method" }, origin);
    const provider = methodMatch[1];
    handler = (req, e, o) => handleMethodUnlink(req, e, o, provider);
  } else {
    if (request.method !== "DELETE") return json(405, { error: "method" }, origin);
    const pid = passkeyMatch[1];
    handler = (req, e, o) => handlePasskeyDelete(req, e, o, pid);
  }

  if (request.method === "POST" && env.RATE_LIMIT) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const { success } = await env.RATE_LIMIT.limit({ key: ip });
    if (!success) return json(429, { error: "rate-limited" }, origin);
  }

  try {
    return await handler(request, env, origin);
  } catch (e) {
    // トークン・鍵・メールの値はログに出さない（エラーの種類だけ）
    console.error("auth-failed", String((e && e.message) || e).slice(0, 80));
    return json(500, { error: "server" }, origin);
  }
}

export default {
  async fetch(request, env) {
    return withSecurityHeaders(await handle(request, env));
  }
};
