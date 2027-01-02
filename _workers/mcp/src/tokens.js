// sk-hub-mcp — Phase 1 のパーソナルトークン（mcp_tokens）
//   * 形式: skm_ + base64url(32 バイト乱数) = 47 文字。エントロピー 256 bit
//   * 保存: SHA-256 の 16 進 64 文字だけ（平文は発行の応答に 1 回だけ。ログ・D1・監査には残さない）
//   * 一覧に出すのは先頭 8 文字（prefix）と名前だけ。スコープは read / read,write の 2 値
//   * 有効トークンは 1 アカウント 10 本まで。発行は 1 時間に 10 本まで

import { bytesToHex, randomBytes, b64url } from "./ids.js";

export const TOKEN_PREFIX = "skm_";
export const TOKEN_RE = /^skm_[A-Za-z0-9_-]{43}$/;
export const TOKEN_ID_RE = /^[0-9a-f]{32}$/;
export const MAX_ACTIVE_TOKENS = 10;
export const MAX_TOKENS_PER_HOUR = 10;
export const SCOPES = ["read", "read,write"];

export function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

// Authorization: Bearer のトークン（クエリ文字列・Cookie は見ない）
export function bearerTokenOf(request) {
  const header = request.headers.get("Authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : "";
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return bytesToHex(new Uint8Array(digest));
}

export function tokenView(row) {
  return {
    id: row.token_id,
    name: row.name,
    prefix: row.prefix,
    scopes: row.scopes,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at == null ? null : row.last_used_at,
    expiresAt: row.expires_at == null ? null : row.expires_at,
    revokedAt: row.revoked_at == null ? null : row.revoked_at
  };
}

// トークンを 1 本作る。{ token } か { error }
//   name … 1〜40 バイト・スコープ … "read" | "read,write"・expiresInDays … null | 30 | 90
export async function createToken(db, uid, { name, scopes = "read,write", expiresInDays = null, email = "" }, now = Date.now()) {
  const active = await db.prepare(
    "SELECT COUNT(*) AS n FROM mcp_tokens WHERE uid = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)"
  ).bind(uid, now).first();
  if (Number(active && active.n) >= MAX_ACTIVE_TOKENS) return { error: "too-many-tokens" };

  const recent = await db.prepare("SELECT COUNT(*) AS n FROM mcp_tokens WHERE uid = ? AND created_at > ?")
    .bind(uid, now - 3600000).first();
  if (Number(recent && recent.n) >= MAX_TOKENS_PER_HOUR) return { error: "rate-limited" };

  const token = TOKEN_PREFIX + b64url(randomBytes(32));
  const tokenId = bytesToHex(randomBytes(16));
  const prefix = token.slice(TOKEN_PREFIX.length, TOKEN_PREFIX.length + 8);
  const hash = await sha256Hex(token);
  const expiresAt = expiresInDays ? now + expiresInDays * 86400000 : null;
  await db.prepare(
    "INSERT INTO mcp_tokens (token_id, uid, name, prefix, token_hash, scopes, email, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(tokenId, uid, name, prefix, hash, scopes, email, now, expiresAt).run();
  return {
    token: { id: tokenId, name, prefix, scopes, createdAt: now, expiresAt },
    plain: token
  };
}

export async function listTokens(db, uid) {
  const rows = (await db.prepare(
    "SELECT token_id, name, prefix, scopes, created_at, last_used_at, expires_at, revoked_at FROM mcp_tokens WHERE uid = ? ORDER BY created_at DESC, token_id ASC LIMIT 100"
  ).bind(uid).all()).results || [];
  return rows.map(tokenView);
}

// 即失効（revoked_at を立てるだけ。行は残す）。他人の id は not-found。冪等
export async function revokeToken(db, uid, tokenId, now = Date.now()) {
  const row = await db.prepare("SELECT token_id, revoked_at FROM mcp_tokens WHERE token_id = ? AND uid = ?").bind(tokenId, uid).first();
  if (!row) return { error: "not-found" };
  if (row.revoked_at != null) return { ok: true, revoked: false };
  await db.prepare("UPDATE mcp_tokens SET revoked_at = ? WHERE token_id = ? AND uid = ? AND revoked_at IS NULL").bind(now, tokenId, uid).run();
  return { ok: true, revoked: true };
}

// Bearer のトークン（skm_…）を照合する。失効・期限切れ・不明はすべて null（応答で区別しない）
export async function findActiveToken(db, token, now = Date.now()) {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return null;
  const hash = await sha256Hex(token);
  const row = await db.prepare(
    "SELECT token_id, uid, name, prefix, scopes, email, created_at, last_used_at, expires_at, revoked_at FROM mcp_tokens WHERE token_hash = ?"
  ).bind(hash).first();
  if (!row) return null;
  if (row.revoked_at != null) return null;
  if (row.expires_at != null && Number(row.expires_at) <= now) return null;
  return row;
}

// 最後に使った日時は、前回から 5 分以上経っていたら書く（毎回は書かない）
export async function touchLastUsed(db, row, now = Date.now()) {
  if (row.last_used_at != null && now - Number(row.last_used_at) < 5 * 60 * 1000) return;
  try {
    await db.prepare("UPDATE mcp_tokens SET last_used_at = ? WHERE token_id = ?").bind(now, row.token_id).run();
  } catch { /* 書けなくても止めない */ }
}
