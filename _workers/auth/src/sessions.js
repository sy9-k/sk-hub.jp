// SK Hub Auth（auth.sk-hub.jp）— セッションの保管（Cloudflare D1: sk-hub-auth の auth_sessions テーブル）
//
// ・リフレッシュトークンは生の値を保存しない。SHA-256（16 進 64 桁）だけを refresh_hash に持つ
// ・更新（refresh）のたびにリフレッシュトークンを新しくし、同じ行の refresh_hash を上書きする（前のトークンは使えなくなる）
// ・付け替えは 1 本の UPDATE で原子的に行う（WHERE sid = ? AND refresh_hash = ? AND revoked_at IS NULL AND expires_at > ?）。
//   変わった行数が 1 でなければ、負けた（同じ旧トークンを別のリクエストが先に使った）か失効・期限切れ。
//   呼び出し側は変わった行数を見て、別の人が旧トークンを使った可能性（再利用）としてセッションを失効させる
// ・付け替え済みの旧ハッシュは auth_refresh_history に残し、あとから旧トークンが持ち込まれたら再利用として同じく失効させる
//   （テーブルがまだ無い環境でも refresh 自体は動くよう、履歴の読み書きは呼び出し側で失敗を握りつぶす）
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

// 付け替え済みの旧ハッシュ（再利用の検知用）の保存期間。旧トークンの期限（refresh の TTL）より長く残す
export const REFRESH_HISTORY_TTL = 40 * 24 * 3600;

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

// リフレッシュトークンの付け替え（CAS）。変わった行数（1 なら成功、0 なら負けか失効・期限切れ）を返す
export async function rotateSession(env, sid, oldRefreshHash, newRefreshHash, now, expiresAt) {
  const at = Math.floor(now);
  const res = await env.DB.prepare(
    "UPDATE auth_sessions SET refresh_hash = ?, last_refreshed_at = ?, expires_at = ? WHERE sid = ? AND refresh_hash = ? AND revoked_at IS NULL AND expires_at > ?"
  ).bind(newRefreshHash, at, Math.floor(expiresAt), sid, oldRefreshHash, at).run();
  return Number((res && res.meta && res.meta.changes) || 0);
}

// 付け替えで使った旧ハッシュを残す（再利用の検知用）。古い行はこのついでに消す
export async function recordRotatedRefreshHash(env, oldRefreshHash, sid, now) {
  const at = Math.floor(now);
  await env.DB.prepare(
    "INSERT OR IGNORE INTO auth_refresh_history (refresh_hash, sid, rotated_at) VALUES (?, ?, ?)"
  ).bind(oldRefreshHash, sid, at).run();
  await env.DB.prepare("DELETE FROM auth_refresh_history WHERE rotated_at < ?").bind(at - REFRESH_HISTORY_TTL).run();
}

// 付け替え済みの旧ハッシュなら、そのセッションの sid を返す（無ければ ""）
export async function findRotatedSessionByRefreshHash(env, refreshHash) {
  const row = await env.DB.prepare("SELECT sid FROM auth_refresh_history WHERE refresh_hash = ?").bind(refreshHash).first();
  return row && typeof row.sid === "string" ? row.sid : "";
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

// ---------- Phase 6 PR 6-11（セッション一覧・個別失効・再認証・ログイン手段の解除） ----------

// その人の有効なセッションの一覧（失効済み・期限切れは除く。新しい順）。refresh_hash は返さない
//   → [{ sid, uid, provider, email, email_verified, auth_time, created_at, last_refreshed_at, expires_at }]
export async function listSessionsByUid(env, uid, now) {
  const res = await env.DB.prepare(
    "SELECT sid, uid, provider, email, email_verified, auth_time, created_at, last_refreshed_at, expires_at FROM auth_sessions WHERE uid = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_refreshed_at DESC"
  ).bind(uid, Math.floor(now)).all();
  return (res && Array.isArray(res.results)) ? res.results : [];
}

// 再認証（POST /auth/reauth/password）で、セッションの auth_time を今の時刻に更新する
export async function touchSessionAuthTime(env, sid, now) {
  await env.DB.prepare(
    "UPDATE auth_sessions SET auth_time = ? WHERE sid = ? AND revoked_at IS NULL"
  ).bind(Math.floor(now), sid).run();
}

// 今のセッションだけ残して、ほかのセッションを全部失効させる（パスワード変更の「ほかの端末からログアウト」）
export async function revokeOtherSessions(env, uid, keepSid, now) {
  const res = await env.DB.prepare(
    "UPDATE auth_sessions SET revoked_at = ? WHERE uid = ? AND sid <> ? AND revoked_at IS NULL"
  ).bind(Math.floor(now), uid, keepSid).run();
  return Number((res && res.meta && res.meta.changes) || 0);
}

// ログイン手段を解除したとき、その手段（provider）でログインしたセッションを失効させる
export async function revokeSessionsByUidAndProvider(env, uid, provider, now) {
  const res = await env.DB.prepare(
    "UPDATE auth_sessions SET revoked_at = ? WHERE uid = ? AND provider = ? AND revoked_at IS NULL"
  ).bind(Math.floor(now), uid, provider).run();
  return Number((res && res.meta && res.meta.changes) || 0);
}

// メールアドレスの変更で、その手段（provider）の有効なセッションが持つメールを新しいものにそろえる
export async function updateSessionEmailForProvider(env, uid, provider, email) {
  await env.DB.prepare(
    "UPDATE auth_sessions SET email = ? WHERE uid = ? AND provider = ? AND revoked_at IS NULL"
  ).bind(String(email || ""), uid, provider).run();
}
