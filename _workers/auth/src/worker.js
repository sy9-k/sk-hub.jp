// SK Hub Auth（https://auth.sk-hub.jp/）— Phase 2 の新しい認証基盤の Worker（土台）
// 設計は work/sk-hub-auth-phase2/DESIGN.md（リポジトリ内）／README.md に使い方。
//
//   GET  /                        … 動いているかだけ（{ ok: true, service: "sk-hub-auth" }）
//   GET  /health                  … 同上（別名）
//   GET  /.well-known/jwks.json   … アクセストークンの署名を確かめる公開鍵（ES256。kid → 公開 JWK）。公開・5 分キャッシュ
//   POST /session/exchange        … 移行ブリッジ: Firebase の ID トークン（Bearer か body.idToken）を確かめて、新しいセッションを発行
//                                   200 { token_type, access_token, expires_in, uid, login_provider } ＋ Set-Cookie: __Host-sk_auth_rt（リフレッシュトークン。HttpOnly）
//   POST /session/refresh         … リフレッシュトークン（Cookie か body.refresh_token）でアクセストークンを更新し、リフレッシュトークンを付け替える
//   POST /session/logout          … セッションを失効させ、Cookie を消す
//   GET  /session/me              … アクセストークン（Bearer）で、ログインしている人（uid・email・email_verified・login_provider 等）を返す
//   POST /auth/password/login     … SK Hub ID（メール＋パスワード。案A lazy migration）: D1 auth_credentials があればそこで照合、
//                                   無ければ Firebase accounts:signInWithPassword で照合 → PBKDF2-SHA-256 で D1 に保存 →
//                                   hub_identities / accounts/{uid} の規則で sk_uid を引き継ぎ新しいセッションを発行
//
// ・まだ本番デプロイ・本番切替はしない（SK の確認後）。既存の Firebase Auth・Firestore・既存 Worker はそのまま。
// ・秘密値（AUTH_SIGNING_JWK・SA_PRIVATE_KEY）は Cloudflare のシークレット。値はログ・レスポンスに出さない。
// ・リフレッシュトークンの生の値は D1 に保存しない（SHA-256 だけ）。refresh のたびに付け替える（前のは使えなくなる）。
// ・環境: DB（D1: sk-hub-auth）・RATE_LIMIT（namespace 2008）・AUTH_SIGNING_JWK（secret）・FIREBASE_PROJECT・
//         AUTH_ISSUER / AUTH_AUDIENCE / AUTH_ACCESS_TTL / AUTH_REFRESH_TTL・AUTH_JWKS_URL / FIREBASE_JWKS_URL（検証用・任意）・
//         FIREBASE_API_KEY（SK Hub ID の照合。未設定なら D1 に無い人は 503 not-configured）・
//         SA_EMAIL / SA_PRIVATE_KEY（secret。hub_identities・accounts の読み取り。未設定なら /auth/password/login は 503 not-configured）

import { signJwt, localPublicJwks, publicJwksList, hasSigningKey, JWKS_MAX_AGE } from "./jwt.js";
import {
  authIssuer, authAudience, accessTtl, refreshTtl,
  buildAccessClaims, publicPrincipal, LOGIN_PROVIDERS,
  normalizeEmail, isValidEmail, isValidUid
} from "./claims.js";
import { verifyFirebaseToken, verifyAuthToken, bearer } from "./verify.js";
import {
  newSessionId, newRefreshToken, isRefreshTokenFormat, sha256Hex,
  createSession, findSessionByRefreshHash, rotateSession,
  revokeSessionByRefreshHash, revokeSessionBySid
} from "./sessions.js";
import { hashPassword, verifyPassword, PASSWORD_MAX_LENGTH } from "./password.js";
import {
  findCredentialByEmail, saveCredential, CREDENTIAL_SOURCE_FIREBASE_LAZY
} from "./credentials.js";
import { resolveSkUid } from "./identity.js";
import { readHubIdentity, firestoreAccountExists, hasFirestoreAccess } from "./firestore.js";
import { firebaseSignInWithPassword } from "./firebase-auth.js";

// Origin は完全一致の許可リストだけ（sk-hub.jp と、そのブランドサイト・アカウント・サポート）
const ALLOWED_ORIGINS = [
  "https://sk-hub.jp",
  "https://account.sk-hub.jp",
  "https://yeorm.sk-hub.jp",
  "https://obang.sk-hub.jp",
  "https://support.sk-hub.jp"
];

// リフレッシュトークンを入れる Cookie。__Host- は Secure・Path=/・Domain なしが必須（auth.sk-hub.jp の中だけに送られる）
export const REFRESH_COOKIE = "__Host-sk_auth_rt";

const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin"
};

function allowedOrigins(env) {
  const extra = env && typeof env.ALLOWED_ORIGINS === "string" && env.ALLOWED_ORIGINS.trim();
  return extra ? extra.split(",").map((s) => s.trim()).filter(Boolean) : ALLOWED_ORIGINS;
}

function cors(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin"
  };
}

function json(status, body, origin, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...(origin ? cors(origin) : { Vary: "Origin" }),
      ...extraHeaders
    }
  });
}

function withSecurityHeaders(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
  return out;
}

function readCookie(request, name) {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { return part.slice(i + 1).trim(); }
    }
  }
  return "";
}

function refreshCookie(token, maxAge) {
  return `${REFRESH_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAge))}`;
}

async function readJson(request) {
  try { const body = await request.json(); return body && typeof body === "object" ? body : null; } catch (e) { return null; }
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
  const row = await findSessionByRefreshHash(env, hash);
  if (!row) return json(401, { error: "invalid-refresh-token" }, origin);
  const now = Math.floor(Date.now() / 1000);
  if (row.revoked_at) return json(401, { error: "session-revoked" }, origin);
  if (!(Number(row.expires_at) > now)) return json(401, { error: "session-expired" }, origin);

  const nextToken = newRefreshToken();
  const nextHash = await sha256Hex(nextToken);
  const rTtl = refreshTtl(env);
  const expiresAt = now + rTtl;
  await rotateSession(env, row.sid, nextHash, now, expiresAt);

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
    await revokeSessionByRefreshHash(env, await sha256Hex(token), now);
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
  return json(200, publicPrincipal(principal), origin);
}

// ---------- POST /auth/password/login（SK Hub ID: メール＋パスワード。案A lazy migration） ----------
//   ① D1 auth_credentials に同じメールの行があれば、そこで照合（PBKDF2-HMAC-SHA-256・定数時間比較）
//   ② 無ければ FIREBASE_API_KEY で Firebase accounts:signInWithPassword に照合し、成功したら PBKDF2 で D1 に保存
//   ③ hub_identities / accounts/{uid} の規則（_workers/hub-id の /exchange と同じ）で sk_uid を引き継ぎ、新しいセッションを発行
//   200 { token_type, access_token, expires_in, uid, login_provider: "hub_id", migrated } ＋ Set-Cookie（refresh）
//   400 invalid-request / 401 invalid-credentials / 403 disabled・email-not-verified・not-linked / 429 rate-limited /
//   502 upstream / 503 not-configured（DB・署名鍵・SA_PRIVATE_KEY・FIREBASE_API_KEY が未設定）
// パスワード・メール・鍵・トークンの値はログにもレスポンスにも出さない。
async function handlePasswordLogin(request, env, origin) {
  if (!env.DB || !hasSigningKey(env) || !hasFirestoreAccess(env)) return json(503, { error: "not-configured" }, origin);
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

  const credential = await findCredentialByEmail(env, email);
  if (credential) {
    // ① D1 に保存済み（lazy migration 後）: D1 だけで照合する。間違っていても Firebase には問い合わせない
    if (!(await verifyPassword(password, credential))) return json(401, { error: "invalid-credentials" }, origin);
    identityUid = typeof credential.uid === "string" ? credential.uid : "";
  } else {
    // ② まだ D1 に無い人: Firebase で照合し、成功したら PBKDF2 で D1 に保存（案A）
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

  // ③ hub_identities / accounts の規則で sk_uid を解決（_workers/hub-id の /exchange と同じ）
  const identity = await readHubIdentity(env, identityUid);
  let accountExists = false;
  let ownAccountExists = false;
  if (identity && identity.accountUid) {
    accountExists = await firestoreAccountExists(env, identity.accountUid);
  } else {
    ownAccountExists = await firestoreAccountExists(env, identityUid);
  }
  const resolved = resolveSkUid({ identityUid, identity, accountExists, ownAccountExists });
  if (resolved.action === "deny") {
    return json(403, { error: resolved.reason === "disabled" ? "disabled" : "not-linked" }, origin);
  }
  if (resolved.action !== "sign-in" || !isValidUid(resolved.accountUid)) {
    return json(403, { error: "not-linked", reason: resolved.reason || "unlinked" }, origin);
  }

  const sid = newSessionId();
  const refreshToken = newRefreshToken();
  const refreshHash = await sha256Hex(refreshToken);
  const aTtl = accessTtl(env);
  const rTtl = refreshTtl(env);
  const expiresAt = now + rTtl;

  await createSession(env, {
    sid, uid: resolved.accountUid, refreshHash, provider: LOGIN_PROVIDERS.HUB_ID,
    email, emailVerified: true, authTime: now, createdAt: now, expiresAt
  });
  const access = await signJwt(env, buildAccessClaims({
    uid: resolved.accountUid, email, emailVerified: true,
    loginProvider: LOGIN_PROVIDERS.HUB_ID, authTime: now, sid, now, ttl: aTtl,
    issuer: authIssuer(env), audience: authAudience(env)
  }));
  // リフレッシュトークンは本文には出さない（HttpOnly Cookie だけ）
  return json(200, {
    token_type: "Bearer", access_token: access, expires_in: aTtl,
    uid: resolved.accountUid, login_provider: LOGIN_PROVIDERS.HUB_ID, migrated
  }, origin, { "Set-Cookie": refreshCookie(refreshToken, rTtl) });
}

// ---------- routing ----------
async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const originHeader = request.headers.get("Origin") || "";

  // 公開の JWKS は Origin を問わず返す（公開の鍵だけ）
  if (path === "/.well-known/jwks.json") return handleJwks(request, env);

  const allowed = allowedOrigins(env);
  // Origin があるのに許可外なら断る（CORS ヘッダーも付けない）。Origin なし（curl・サーバー間）は CORS ヘッダーなしで通す
  if (originHeader && !allowed.includes(originHeader)) return json(403, { error: "origin" }, "");
  const origin = originHeader || "";

  if (path === "/" || path === "/health") {
    if (request.method !== "GET") return json(405, { error: "method" }, origin);
    return json(200, { ok: true, service: "sk-hub-auth" }, origin);
  }

  const routes = {
    "/session/exchange": { POST: handleExchange },
    "/session/refresh": { POST: handleRefresh },
    "/session/logout": { POST: handleLogout },
    "/session/me": { GET: handleMe },
    "/auth/password/login": { POST: handlePasswordLogin }
  };
  const route = routes[path];
  if (!route) return json(404, { error: "not-found" }, origin);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: origin ? cors(origin) : { Vary: "Origin" } });
  }
  const handler = route[request.method];
  if (!handler) return json(405, { error: "method" }, origin);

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
