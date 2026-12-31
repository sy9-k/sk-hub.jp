// SK Hub Auth（auth.sk-hub.jp）— SK Hub ID のパスワードハッシュ（PBKDF2-HMAC-SHA-256）
//
// 案A（lazy migration。2026-12-30 SK 確定）:
//   ・当面は Firebase の accounts:signInWithPassword で照合し、成功したらこの形式で D1 auth_credentials に保存する
//   ・次回からは D1 のハッシュで照合する（Firebase に問い合わせない）
//   ・PBKDF2-HMAC-SHA-256 / 100,000 回 / 16 バイト salt / 32 バイト導出（Cloudflare Workers の PBKDF2 反復上限は 100,000）
//   ・保存形式は _workers/artichoke-adapter の shadow_credentials と同じ（scheme "pbkdf2-sha256"、salt と hash は base64url）
//   ・比較は定数時間。平文パスワードは保存しない・返さない・ログに出さない
//
// 純粋な関数だけ（DOM・ネットワーク・D1 を持ち込まない）。

import { b64url, b64urlDecode } from "./jwt.js";

export const PASSWORD_SCHEME = "pbkdf2-sha256";
export const PASSWORD_ITERATIONS = 100000;
export const PASSWORD_SALT_BYTES = 16;
export const PASSWORD_KEY_BYTES = 32;
// 受け付ける反復回数の範囲（壊れた行・極端な値で CPU を溶かさないための上限）
export const PASSWORD_MIN_ITERATIONS = 10000;
export const PASSWORD_MAX_ITERATIONS = 600000;
// ログインで受け付けるパスワードの長さの上限（SK Hub ID の作成時の上限は 128 文字。ログインでは余裕を持たせる）
export const PASSWORD_MAX_LENGTH = 1024;

// SK Hub ID の新規設定（サインアップ・再設定・変更）で受け付けるパスワードの条件
//   _workers/hub-id/src/identity-core.js の passwordPolicyProblem・assets/hub/account.js の hubIdPasswordProblem と同じ
//   （8〜128 文字・メールアドレスと同じにしない）
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_POLICY_MAX_LENGTH = 128;

// 条件に合わないときの理由（"required" | "too-short" | "too-long" | "same-as-email"）。合っていれば ""
export function passwordPolicyProblem(password, email = "") {
  if (typeof password !== "string" || password.length === 0) return "required";
  if (password.length < PASSWORD_MIN_LENGTH) return "too-short";
  if (password.length > PASSWORD_POLICY_MAX_LENGTH) return "too-long";
  if (email && String(password).trim().toLowerCase() === String(email).trim().toLowerCase()) return "same-as-email";
  return "";
}

const enc = new TextEncoder();

export function randomSalt() {
  const salt = new Uint8Array(PASSWORD_SALT_BYTES);
  crypto.getRandomValues(salt);
  return salt;
}

async function pbkdf2(password, salt, iterations, bytes) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    bytes * 8
  );
  return new Uint8Array(bits);
}

// 定数時間の比較（同じ長さの Uint8Array どうし）。早期リターンしない
export function timingSafeEqual(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// パスワードを PBKDF2 でハッシュ化する。salt は呼び出しごとに新しい乱数（16 バイト）
// 返り値に平文は含まれない（scheme / iterations / salt / passwordHash）
export async function hashPassword(password, { iterations = PASSWORD_ITERATIONS, salt = randomSalt() } = {}) {
  if (typeof password !== "string" || password.length === 0) throw new TypeError("invalid password");
  if (!Number.isInteger(iterations) || iterations < 1) throw new TypeError("invalid iterations");
  const derived = await pbkdf2(password, salt, iterations, PASSWORD_KEY_BYTES);
  return {
    scheme: PASSWORD_SCHEME,
    iterations,
    salt: b64url(salt),
    passwordHash: b64url(derived)
  };
}

// 保存済みハッシュ（D1 auth_credentials の行）との照合。合わなければ false
//   record … { scheme, iterations, salt, password_hash }
export async function verifyPassword(password, record) {
  if (typeof password !== "string" || password.length === 0 || password.length > PASSWORD_MAX_LENGTH) return false;
  if (!record || typeof record !== "object") return false;
  if (record.scheme !== PASSWORD_SCHEME) return false;
  const iterations = Number(record.iterations);
  if (!Number.isInteger(iterations) || iterations < PASSWORD_MIN_ITERATIONS || iterations > PASSWORD_MAX_ITERATIONS) return false;
  let salt;
  let expected;
  try {
    salt = b64urlDecode(typeof record.salt === "string" ? record.salt : "");
    expected = b64urlDecode(typeof record.password_hash === "string" ? record.password_hash : "");
  } catch (e) {
    return false;
  }
  // 固定長（salt 16 バイト・導出 32 バイト）以外は照合しない。
  // PBKDF2 は導出長を短くすると先頭部分が一致するため、切り詰められたハッシュを許すと通ってしまう
  if (salt.length !== PASSWORD_SALT_BYTES || expected.length !== PASSWORD_KEY_BYTES) return false;
  const derived = await pbkdf2(password, salt, iterations, PASSWORD_KEY_BYTES);
  return timingSafeEqual(derived, expected);
}
