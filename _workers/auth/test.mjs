// node _workers/auth/test.mjs
// SK Hub Auth（Phase 2 の土台）のテスト。外部通信なし（Firebase の JWKS・自前の JWKS は fetch を差し替える）。
import assert from "node:assert/strict";
import crypto from "node:crypto";
import authWorker from "./src/worker.js";
import { signJwt, localPublicJwks, publicJwksList, hasSigningKey, jwkThumbprint, b64url, b64urlJson } from "./src/jwt.js";
import {
  LOGIN_PROVIDERS, classifyFirebaseClaims, buildAccessClaims, normalizeFirebasePrincipal,
  publicPrincipal, isValidUid, isValidEmail, normalizeEmail, audMatches,
  authIssuer, authAudience, accessTtl, refreshTtl, DEFAULT_ACCESS_TTL, DEFAULT_REFRESH_TTL
} from "./src/claims.js";
import { verifyAuthToken, verifyFirebaseToken, verifyAnyToken, peekHeader, bearer } from "./src/verify.js";
import { isRefreshTokenFormat, sha256Hex } from "./src/sessions.js";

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

  // D1（auth_sessions）の代わりのメモリ
  function makeFakeD1() {
    const rows = new Map();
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
          throw new Error("fake-d1: unsupported first: " + q.slice(0, 60));
        }
      };
      return stmt;
    }
    return { prepare, rows };
  }

  const db = makeFakeD1();
  const wEnv = {
    AUTH_SIGNING_JWK: JSON.stringify(signingJwk),
    AUTH_ISSUER: "https://auth.sk-hub.jp",
    AUTH_AUDIENCE: "sk-hub",
    AUTH_JWKS_URL: "https://jwks.test/auth",
    FIREBASE_PROJECT: "proj",
    FIREBASE_JWKS_URL: "https://jwks.test/firebase",
    DB: db
  };

  // 外部通信の差し替え（Firebase の公開鍵・自前の公開鍵のみ）
  globalThis.fetch = async (url) => {
    url = String(url);
    if (url === wEnv.FIREBASE_JWKS_URL) return new Response(JSON.stringify({ keys: [fbJwk] }), { headers: { "Cache-Control": "public, max-age=3600" } });
    if (url === wEnv.AUTH_JWKS_URL) return new Response(JSON.stringify({ keys: await publicJwksList(wEnv) }), { headers: { "Cache-Control": "public, max-age=300" } });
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

  console.log("auth worker: all tests passed");
}
