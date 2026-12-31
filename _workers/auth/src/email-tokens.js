// SK Hub Auth（auth.sk-hub.jp）— メールで送る 1 回限りのトークン（Cloudflare D1: sk-hub-auth の auth_email_tokens テーブル）
//
// ・メール確認（verify_email）・パスワード再設定（reset_password）・メール変更（change_email）の 3 つの purpose
// ・トークンの平文は保存しない。D1 には SHA-256（16 進 64 桁）だけを置き、生の値（"et_" + 32 バイト乱数）はメールのリンクにだけ載せる
// ・有効期限つき（verify_email 24 時間・reset_password 1 時間・change_email 24 時間）
// ・消費は CAS の 1 本の UPDATE（WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?）。
//   変わった行数が 1 のときだけ成功。0 なら使用済み・期限切れ・purpose 違い・同時消費に負けた
// ・同じ uid + purpose で新しく発行すると、前の未使用トークンは used_at を入れて無効にする（新しいものだけ有効）
// ・期限切れの掃除: purgeExpiredEmailTokens(env, now, keepSeconds)。発行のついでの掃除は issueEmailToken の中で呼ぶ
// ・値はすべて引数（bind）で渡し、SQL に埋め込まない

import { randomToken, sha256Hex } from "./sessions.js";

export const EMAIL_TOKEN_PURPOSES = {
  VERIFY_EMAIL: "verify_email",
  RESET_PASSWORD: "reset_password",
  CHANGE_EMAIL: "change_email"
};

// 有効期限（秒）
export const EMAIL_TOKEN_TTL = {
  verify_email: 24 * 3600,
  reset_password: 3600,
  change_email: 24 * 3600
};

// 期限切れの行を消すときに残しておく余裕（秒）。切れた直後は「期限切れ」の応答を返せるように 7 日残す
export const EMAIL_TOKEN_PURGE_GRACE = 7 * 24 * 3600;

const EMAIL_TOKEN_RE = /^et_[A-Za-z0-9_-]{43}$/;

export function newEmailToken() {
  return "et_" + randomToken(32);
}

export function isEmailTokenFormat(token) {
  return typeof token === "string" && EMAIL_TOKEN_RE.test(token);
}

const TOKEN_COLUMNS = "token_hash, uid, account_uid, purpose, email, created_at, expires_at, used_at";

// 発行する。戻り値の token（生の値）はここでしか手に入らない（D1 にはハッシュだけ）
export async function issueEmailToken(env, { uid, accountUid = "", purpose, email = "", now, ttlSeconds }) {
  const at = Math.floor(now);
  const ttl = Number.isFinite(ttlSeconds) ? ttlSeconds : (EMAIL_TOKEN_TTL[purpose] || 3600);
  // 同じ uid + purpose の未使用トークンは無効にする（新しいリンクだけが使える）
  await env.DB.prepare(
    "UPDATE auth_email_tokens SET used_at = ? WHERE uid = ? AND purpose = ? AND used_at IS NULL"
  ).bind(at, uid, purpose).run();
  const token = newEmailToken();
  const tokenHash = await sha256Hex(token);
  const expiresAt = at + Math.floor(ttl);
  await env.DB.prepare(
    "INSERT INTO auth_email_tokens (token_hash, uid, account_uid, purpose, email, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(tokenHash, uid, String(accountUid || ""), purpose, String(email || ""), at, expiresAt).run();
  // 期限切れの掃除（余裕を過ぎたものだけ）。失敗しても発行は成立させる
  try { await purgeExpiredEmailTokens(env, at, EMAIL_TOKEN_PURGE_GRACE); } catch (e) { /* 掃除は次の発行で */ }
  return { token, tokenHash, expiresAt };
}

// ハッシュで 1 行（無ければ null）
export async function findEmailTokenByHash(env, tokenHash) {
  const row = await env.DB.prepare(
    `SELECT ${TOKEN_COLUMNS} FROM auth_email_tokens WHERE token_hash = ? LIMIT 1`
  ).bind(tokenHash).first();
  return row || null;
}

// 単回消費の CAS。1 なら成功（このリクエストが唯一の消費者）、0 なら失敗（使用済み・期限切れ・purpose 違い・競合）
export async function consumeEmailToken(env, tokenHash, purpose, now) {
  const at = Math.floor(now);
  const res = await env.DB.prepare(
    "UPDATE auth_email_tokens SET used_at = ? WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?"
  ).bind(at, tokenHash, purpose, at).run();
  return Number((res && res.meta && res.meta.changes) || 0);
}

// 1 本だけ無効にする（メールが送れなかったときの取り消しなど）
export async function invalidateEmailToken(env, tokenHash, now) {
  await env.DB.prepare(
    "UPDATE auth_email_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL"
  ).bind(Math.floor(now), tokenHash).run();
}

// 期限切れの行を消す（keepSeconds より前に切れたもの）。消した行数を返す
export async function purgeExpiredEmailTokens(env, now, keepSeconds = EMAIL_TOKEN_PURGE_GRACE) {
  const at = Math.floor(now);
  const res = await env.DB.prepare(
    "DELETE FROM auth_email_tokens WHERE expires_at < ?"
  ).bind(at - Math.floor(keepSeconds)).run();
  return Number((res && res.meta && res.meta.changes) || 0);
}
