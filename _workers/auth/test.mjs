// node _workers/auth/test.mjs
// SK Hub Auth（Phase 2 の土台）のテスト。外部通信なし（Firebase の JWKS・自前の JWKS は fetch を差し替える）。
import assert from "node:assert/strict";
import crypto from "node:crypto";
import authWorker from "./src/worker.js";
import { signJwt, localPublicJwks, publicJwksList, hasSigningKey, jwkThumbprint, b64url, b64urlJson, b64urlDecode } from "./src/jwt.js";
import {
  LOGIN_PROVIDERS, classifyFirebaseClaims, buildAccessClaims, normalizeFirebasePrincipal,
  normalizeAuthPrincipal, isGoogleLogin,
  publicPrincipal, isValidUid, isValidEmail, normalizeEmail, audMatches,
  authIssuer, authAudience, accessTtl, refreshTtl, DEFAULT_ACCESS_TTL, DEFAULT_REFRESH_TTL
} from "./src/claims.js";
import { verifyAuthToken, verifyFirebaseToken, verifyAnyToken, peekHeader, bearer } from "./src/verify.js";
import { isRefreshTokenFormat, sha256Hex } from "./src/sessions.js";
import {
  hashPassword, verifyPassword, timingSafeEqual,
  PASSWORD_SCHEME, PASSWORD_ITERATIONS, PASSWORD_SALT_BYTES, PASSWORD_KEY_BYTES, PASSWORD_MAX_LENGTH
} from "./src/password.js";
import { resolveSkUid } from "./src/identity.js";
import { hasFirestoreAccess } from "./src/firestore.js";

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

// Firestore 読み取りの設定チェック
assert.equal(hasFirestoreAccess({}), false);
assert.equal(hasFirestoreAccess({ SA_EMAIL: "a@b", SA_PRIVATE_KEY: "k" }), false); // FIREBASE_PROJECT が無い
assert.equal(hasFirestoreAccess({ SA_EMAIL: "a@b", SA_PRIVATE_KEY: "k", FIREBASE_PROJECT: "proj" }), true);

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

  // D1（auth_sessions・auth_credentials）の代わりのメモリ
  function makeFakeD1() {
    const rows = new Map();
    const creds = new Map();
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
            return { success: true };
          }
          if (q.startsWith("INSERT INTO auth_credentials (uid, email, scheme, iterations, salt, password_hash, source, created_at, updated_at) VALUES")) {
            const [uid, email, scheme, iterations, salt, passwordHash, source, createdAt, updatedAt] = args;
            const prev = creds.get(uid);
            creds.set(uid, {
              uid, email, scheme, iterations, salt, password_hash: passwordHash, source,
              created_at: prev ? prev.created_at : createdAt, updated_at: updatedAt
            });
            return { success: true };
          }
          if (q.startsWith("UPDATE auth_sessions SET refresh_hash = ?, last_refreshed_at = ?, expires_at = ? WHERE sid = ? AND revoked_at IS NULL")) {
            const [refreshHash, lastRefreshedAt, expiresAt, sid] = args;
            const r = rows.get(sid);
            if (r && r.revoked_at == null) { r.refresh_hash = refreshHash; r.last_refreshed_at = lastRefreshedAt; r.expires_at = expiresAt; }
            return { success: true };
          }
          if (q.startsWith("UPDATE auth_sessions SET revoked_at = ? WHERE sid = ? AND revoked_at IS NULL")) {
            const [now, sid] = args;
            const r = rows.get(sid);
            if (r && r.revoked_at == null) r.revoked_at = now;
            return { success: true };
          }
          if (q.startsWith("UPDATE auth_sessions SET revoked_at = ? WHERE refresh_hash = ? AND revoked_at IS NULL")) {
            const [now, hash] = args;
            for (const r of rows.values()) if (r.refresh_hash === hash && r.revoked_at == null) r.revoked_at = now;
            return { success: true };
          }
          throw new Error("fake-d1: unsupported run: " + q.slice(0, 60));
        },
        async first() {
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
          if (q.includes("FROM auth_credentials WHERE uid = ?")) {
            const r = creds.get(args[0]);
            return r ? { ...r } : null;
          }
          throw new Error("fake-d1: unsupported first: " + q.slice(0, 60));
        }
      };
      return stmt;
    }
    return { prepare, rows, creds };
  }

  const db = makeFakeD1();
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
    DB: db
  };

  // ---------- パスワードログイン用の外部通信の状態（Firebase signInWithPassword・OAuth・Firestore） ----------
  const FS_BASE = "https://firestore.googleapis.com/v1/projects/proj/databases/(default)/documents";
  let fbSignInMode = "invalid"; // "ok" | "invalid" | "http-500" | "disabled"
  let fbSignInUser = null; // { uid, email, emailVerified }
  let fbSignInCalls = 0;
  let oauthCalls = 0;
  let fsDocs = new Map(); // パス -> Firestore の fields（無ければ 404）
  const fsFields = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [
    k,
    typeof v === "string" ? { stringValue: v }
      : typeof v === "boolean" ? { booleanValue: v }
        : typeof v === "number" ? { integerValue: String(v) }
          : { nullValue: null }
  ]));

  // 外部通信の差し替え（Firebase の公開鍵・自前の公開鍵・Firebase 照合・OAuth・Firestore のみ）
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    if (url === wEnv.FIREBASE_JWKS_URL) return new Response(JSON.stringify({ keys: [fbJwk] }), { headers: { "Cache-Control": "public, max-age=3600" } });
    if (url === wEnv.AUTH_JWKS_URL) return new Response(JSON.stringify({ keys: await publicJwksList(wEnv) }), { headers: { "Cache-Control": "public, max-age=300" } });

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

    // サービスアカウントのアクセストークン（OAuth 2.0 の JWT ベアラ）
    if (url === "https://oauth2.googleapis.com/token") {
      oauthCalls++;
      const params = new URLSearchParams(String(init.body || ""));
      const assertion = params.get("assertion") || "";
      let payload = null;
      try { payload = b64urlJson(assertion.split(".")[1] || ""); } catch (e) { payload = null; }
      if (!payload || payload.iss !== wEnv.SA_EMAIL || !String(payload.scope || "").includes("datastore")) {
        return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      }
      return new Response(JSON.stringify({ access_token: "sa-access-token-for-test", expires_in: 3600 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    // Firestore REST（読み取りだけ）
    if (url.startsWith(FS_BASE + "/")) {
      if ((init.headers && init.headers.Authorization) !== "Bearer sa-access-token-for-test") return new Response("{}", { status: 401 });
      const path = url.slice(FS_BASE.length + 1);
      if (!fsDocs.has(path)) return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 });
      return new Response(JSON.stringify({ name: `projects/proj/databases/(default)/documents/${path}`, fields: fsDocs.get(path) }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    throw new Error("unexpected fetch " + url);
  };

  const b64u = (buf) => Buffer.from(buf).toString("base64url");
  function signFirebase(payload, { kid = "fb-kid", key = fbPair.privateKey } = {}) {
    const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
    const body = b64u(JSON.stringify(payload));
    const sig = crypto.sign("sha256", Buffer.from(`${head}.${body}`), key);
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
    auth_time: nowSec, expires_at: decoded1.exp, source: "auth"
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
  // 前のリフレッシュトークンは使えなくなる（付け替え）
  r = await call("/session/refresh", { origin: O1, body: { refresh_token: refresh1 } });
  assert.equal(r.status, 401);
  // body.refresh_token でも更新できる
  r = await call("/session/refresh", { body: { refresh_token: refresh2 } });
  assert.equal(r.status, 200);
  const refresh3 = cookieValueOf(r);
  assert.equal(isRefreshTokenFormat(refresh3), true);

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

    setFbOk({ uid: "uid-hub5", email: "hub5@example.com", emailVerified: true });
    setFs({ "hub_identities/uid-hub5": { accountUid: "uid-hub5", status: "active" } });
    r2 = await loginCall({ email: "hub5@example.com", password: PW });
    assert.equal(r2.status, 403);
    lb = await r2.json();
    assert.equal(lb.error, "not-linked");
    assert.equal(lb.reason, "create-account");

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

    // 11) D1 に保存済みの人は FIREBASE_API_KEY が無くても D1 だけでログインできる／D1 に無い人は 503 not-configured
    setFs({ "accounts/uid-hub1": {} });
    const noFbKeyEnv = { ...wEnv, FIREBASE_API_KEY: "" };
    r2 = await loginCall({ email: "hub1@example.com", password: PW, env: noFbKeyEnv });
    assert.equal(r2.status, 200);
    assert.equal((await r2.json()).migrated, false);
    r2 = await loginCall({ email: "hub10@example.com", password: PW, env: noFbKeyEnv });
    assert.equal(r2.status, 503);
    assert.equal((await r2.json()).error, "not-configured");

    // 12) 設定不足（DB・署名鍵・SA の秘密鍵・SA_EMAIL・FIREBASE_PROJECT）は外部へ問い合わせず 503 not-configured
    for (const patch of [{ DB: null }, { AUTH_SIGNING_JWK: "" }, { SA_PRIVATE_KEY: "" }, { SA_EMAIL: "" }, { FIREBASE_PROJECT: "" }]) {
      fbSignInCalls = 0;
      r2 = await loginCall({ email: "hub1@example.com", password: PW, env: { ...wEnv, ...patch } });
      assert.equal(r2.status, 503, JSON.stringify(Object.keys(patch)));
      assert.equal((await r2.json()).error, "not-configured");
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
  }

  console.log("auth worker: all tests passed");
}
