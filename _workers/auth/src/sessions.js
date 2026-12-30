// SK Hub Auth（auth.sk-hub.jp）— セッションの保管（Cloudflare D1: sk-hub-auth の auth_sessions テーブル）
//
// ・リフレッシュトークンは生の値を保存しない。SHA-256（16 進 64 桁）だけを refresh_hash に持つ
// ・更新（refresh）のたびにリフレッシュトークンを新しくし、同じ行の refresh_hash を上書きする（前のトークンは使えなくなる）
// ・ログアウトは revoked_at を入れる（行は消さない。あとで「失効済み」として 401 を返すため）
// ・値はすべて引数（bind）で渡し、SQL に埋め込まない

const enc = new TextEncoder();

function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).split("+").join("-").split("/").join("_").split("=").join("");
}

export function randomToken(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return b64url(bytes);
}

export function newSessionId() {
  return randomToken(16);
}

export function newRefreshToken() {
  return "rt_" + randomToken(32);
}

export function isRefreshTokenFormat(token) {
  return typeof token === "string" && /^rt_[A-Za-z0-9_-]{43}$/.test(token);
}

// SHA-256 の 16 進 64 桁（refresh token の保存用）
export async function sha256Hex(value) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(String(value))));
  let hex = "";
  for (const b of digest) hex += b.toString(16).padStart(2, "0");
  return hex;
}

export async function createSession(env, {
  sid, uid, refreshHash, provider, email = "", emailVerified = false, authTime, createdAt, expiresAt
}) {
  await env.DB.prepare(
    "INSERT INTO auth_sessions (sid, uid, refresh_hash, provider, email, email_verified, auth_time, created_at, last_refreshed_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    sid, uid, refreshHash, provider, String(email || ""), emailVerified ? 1 : 0,
    Math.floor(authTime), Math.floor(createdAt), Math.floor(createdAt), Math.floor(expiresAt)
  ).run();
}

export async function findSessionByRefreshHash(env, refreshHash) {
  const row = await env.DB.prepare(
    "SELECT sid, uid, refresh_hash, provider, email, email_verified, auth_time, created_at, last_refreshed_at, expires_at, revoked_at FROM auth_sessions WHERE refresh_hash = ?"
  ).bind(refreshHash).first();
  return row || null;
}

export async function findSessionBySid(env, sid) {
  const row = await env.DB.prepare(
    "SELECT sid, uid, refresh_hash, provider, email, email_verified, auth_time, created_at, last_refreshed_at, expires_at, revoked_at FROM auth_sessions WHERE sid = ?"
  ).bind(sid).first();
  return row || null;
}

export async function rotateSession(env, sid, newRefreshHash, now, expiresAt) {
  await env.DB.prepare(
    "UPDATE auth_sessions SET refresh_hash = ?, last_refreshed_at = ?, expires_at = ? WHERE sid = ? AND revoked_at IS NULL"
  ).bind(newRefreshHash, Math.floor(now), Math.floor(expiresAt), sid).run();
}

export async function revokeSessionBySid(env, sid, now) {
  await env.DB.prepare(
    "UPDATE auth_sessions SET revoked_at = ? WHERE sid = ? AND revoked_at IS NULL"
  ).bind(Math.floor(now), sid).run();
}

export async function revokeSessionByRefreshHash(env, refreshHash, now) {
  await env.DB.prepare(
    "UPDATE auth_sessions SET revoked_at = ? WHERE refresh_hash = ? AND revoked_at IS NULL"
  ).bind(Math.floor(now), refreshHash).run();
}

// パスワード変更・アカウント削除などの「全端末からログアウト」（Phase 2 の後半で使う）
export async function revokeSessionsByUid(env, uid, now) {
  await env.DB.prepare(
    "UPDATE auth_sessions SET revoked_at = ? WHERE uid = ? AND revoked_at IS NULL"
  ).bind(Math.floor(now), uid).run();
}
