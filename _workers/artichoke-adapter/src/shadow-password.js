// 裏アカウント（shadow_accounts）の資格情報 — 千太郎さんの設計ドキュメント「SK系列」（2026-12-20）準拠。
//
// - 表の認証は引き続き Firebase（SK Hub Account / SK Hub ID）。ログイン（verify）は Firebase 照合のまま。
// - 裏では Cloudflare（この D1）に Firebase UUID 由来の shadow_id（sk_ + lowercase(sk_uid)）の裏アカウントを持ち、
//   そのパスワードはアカウント作成時に完全ランダム生成してハッシュだけを shadow_credentials に保存する。
// - 平文パスワードは保存しない・レスポンスに返さない・ログに出さない（作成後は誰も知らない）。
// - ハッシュは Workers 互換の Web Crypto のみ:
//     crypto.getRandomValues（32 バイト = 256 bit の乱数パスワード・16 バイト salt）
//     → PBKDF2-HMAC-SHA-256 / 100,000 回 / 32 バイト導出鍵（Cloudflare Workers の PBKDF2 反復上限は 100,000）
import { b64url, fromB64url, randomBytes, timingSafeEqual } from "./hmac.js";

export const SHADOW_PASSWORD_SCHEME = "pbkdf2-sha256";
export const SHADOW_PASSWORD_ITERATIONS = 100000;
export const SHADOW_PASSWORD_SALT_BYTES = 16;
export const SHADOW_PASSWORD_KEY_BYTES = 32;
export const SHADOW_PASSWORD_RANDOM_BYTES = 32;

const enc = new TextEncoder();

// 完全ランダムなパスワード（32 バイト = 256 bit）を base64url（43 文字）で返す。
// 返り値は ensureShadowCredential の中で使い捨てにする（保存も出力もしない）。
export function generateShadowPassword() {
  return b64url(randomBytes(SHADOW_PASSWORD_RANDOM_BYTES));
}

async function pbkdf2(password, salt, iterations, bytes = SHADOW_PASSWORD_KEY_BYTES) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    bytes * 8
  );
  return new Uint8Array(bits);
}

// パスワードを PBKDF2 でハッシュ化する。salt は呼び出しごとに新しい乱数（16 バイト）。
// 返り値に平文は含まれない（scheme / iterations / salt / passwordHash）。
export async function hashShadowPassword(
  password,
  { iterations = SHADOW_PASSWORD_ITERATIONS, salt = randomBytes(SHADOW_PASSWORD_SALT_BYTES) } = {}
) {
  const derived = await pbkdf2(password, salt, iterations);
  return {
    scheme: SHADOW_PASSWORD_SCHEME,
    iterations,
    salt: b64url(salt),
    passwordHash: b64url(derived),
  };
}

// 保存済みハッシュとの照合（定数時間比較）。
// アダプタの API からは使わない（verify の password mode は従来どおり Firebase 照合）。
// ハッシュ保存の正しさの確認・将来の管理用途のために置いてある。
export async function verifyShadowPassword(password, record) {
  if (typeof password !== "string" || !record || record.scheme !== SHADOW_PASSWORD_SCHEME) return false;
  const iterations = Number(record.iterations);
  if (!Number.isInteger(iterations) || iterations < 1) return false;
  let salt;
  let expected;
  try {
    salt = fromB64url(record.salt);
    expected = fromB64url(record.passwordHash);
  } catch {
    return false;
  }
  if (!salt.length || !expected.length) return false;
  // 保存形式（この方式の固定長）以外は照合しない。PBKDF2 は導出長を短くすると先頭部分が一致するため、
  // 切り詰められたハッシュをそのまま比べると通ってしまうのを防ぐ。
  if (salt.length !== SHADOW_PASSWORD_SALT_BYTES || expected.length !== SHADOW_PASSWORD_KEY_BYTES) return false;
  const derived = await pbkdf2(password, salt, iterations, SHADOW_PASSWORD_KEY_BYTES);
  return timingSafeEqual(derived, expected);
}

// shadow_credentials にランダムパスワードのハッシュを 1 行作る（既にあれば何もしない・上書きしない）。
// 平文パスワードはこの関数のローカル変数から外へ出さない（戻り値も created の有無だけ）。
export async function ensureShadowCredential(env, shadowId, now = Date.now()) {
  const existing = await env.DB.prepare("SELECT shadow_id FROM shadow_credentials WHERE shadow_id = ? LIMIT 1").bind(shadowId).first();
  if (existing) return { created: false };
  const password = generateShadowPassword();
  const record = await hashShadowPassword(password);
  try {
    await env.DB.prepare(
      "INSERT INTO shadow_credentials (shadow_id, scheme, iterations, salt, password_hash, created_at) VALUES (?,?,?,?,?,?)"
    ).bind(shadowId, record.scheme, record.iterations, record.salt, record.passwordHash, now).run();
    return { created: true };
  } catch (error) {
    // 同時実行で先に入った行: 上書きせずそのまま使う
    const again = await env.DB.prepare("SELECT shadow_id FROM shadow_credentials WHERE shadow_id = ? LIMIT 1").bind(shadowId).first();
    if (again) return { created: false };
    throw error;
  }
}
