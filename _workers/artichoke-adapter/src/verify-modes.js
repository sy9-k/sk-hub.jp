// /v1/artichoke/verify の mode ごとの資格情報検証（プラガブルな差し替え口）。
//
// verifier の契約:
//   async ({ env, body, id, account, mode }) => ({ verified: boolean, name?: string })
//     verified === true のときだけ pending トークンを active に昇格させる。
//     資格情報が合わない・方式が未対応のときは { verified: false } を返す（401 invalid_credentials）。
//     設定不備・通信異常などで検証自体ができないときは HttpError(5xx) を投げてよい。
import { verifyAccountPassword, credentialBelongsToShadow } from "./firebase.js";

// 参照実装どおり: 中央で WebAuthn 検証済みの印（passkey.verified === true）を HMAC チャネル上で信用する。
export async function verifyPasskey({ body }) {
  return body.passkey && body.passkey.verified === true ? { verified: true } : { verified: false };
}

// SK Hub ID のメール＋パスワード: 新 Auth（sk-hub-auth）の内部 API（POST /internal/password/verify）で
// auth_credentials（PBKDF2-HMAC-SHA-256）に照合し、その資格情報がこの shadow_id（id）のものかを確かめる
// （新 Auth が解決した sk_uid＝account_uid の一致／shadow_firebase_links のリンク）。
// メールは shadow_accounts.email（小文字）を使う。パスワードは読んだその場で照合に使い、保存しない・ログに出さない。
//   ・照合できる（matched）かつ この shadow のもの → { verified: true }
//   ・パスワード違い・別 shadow の資格情報・パスワード未設定（password_not_set）→ { verified: false }（401）
//   ・INTERNAL_KEY 未設定は 503、新 Auth との通信異常は 502（HttpError を投げて verify 側で閉じる）
export async function verifyPassword({ env, body, id, account }) {
  const password = typeof body.password === "string" ? body.password : "";
  const email = account && typeof account.email === "string" ? account.email : "";
  const accountUid = account && typeof account.account_uid === "string" ? account.account_uid : "";
  if (!password || (!email && !accountUid)) return { verified: false };
  const result = await verifyAccountPassword(env, { email, accountUid, password });
  if (result.result !== "matched") return { verified: false };
  if (!(await credentialBelongsToShadow(env, id, accountUid, result))) return { verified: false };
  return { verified: true };
}

// MFA: パスワード検証とパスキー検証の両方
export async function verifyBoth(ctx) {
  const passkey = await verifyPasskey(ctx);
  if (passkey.verified !== true) return { verified: false };
  const password = await verifyPassword(ctx);
  return { verified: password.verified === true };
}

export const VERIFY_MODES = Object.freeze({
  passkey: verifyPasskey,
  password: verifyPassword,
  both: verifyBoth,
});

export function resolveVerifyMode(mode, extraModes = null) {
  if (extraModes && typeof extraModes[mode] === "function") return extraModes[mode];
  return VERIFY_MODES[mode] || null;
}
