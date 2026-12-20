// /v1/artichoke/verify の mode ごとの資格情報検証（プラガブルな差し替え口）。
//
// verifier の契約:
//   async ({ env, body, id, account, mode }) => ({ verified: boolean, name?: string })
//     verified === true のときだけ pending トークンを active に昇格させる。
//     資格情報が合わない・方式が未対応のときは { verified: false } を返す（401 invalid_credentials）。
//     設定不備・通信異常などで検証自体ができないときは HttpError(5xx) を投げてよい。
import { signInWithPassword } from "./firebase.js";

// 参照実装どおり: 中央で WebAuthn 検証済みの印（passkey.verified === true）を HMAC チャネル上で信用する。
export async function verifyPasskey({ body }) {
  return body.passkey && body.passkey.verified === true ? { verified: true } : { verified: false };
}

// SK Hub ID のメール＋パスワード: Firebase Identity Toolkit の accounts:signInWithPassword に照合し、
// 返った localId（identity_uid）が shadow_firebase_links 経由でこの shadow_id（id）に属することを確かめる。
// メールは shadow_accounts.email（小文字）を使う。パスワード・ID トークンは読まない・保存しない・ログに出さない。
export async function verifyPassword({ env, body, id, account }) {
  const password = typeof body.password === "string" ? body.password : "";
  const email = account && typeof account.email === "string" ? account.email : "";
  if (!password || !email) return { verified: false };
  const result = await signInWithPassword(env, email, password);
  if (!result.ok || !result.localId) return { verified: false };
  const link = await env.DB.prepare(
    "SELECT shadow_id FROM shadow_firebase_links WHERE firebase_uid = ? LIMIT 1"
  ).bind(result.localId).first();
  if (!link || link.shadow_id !== id) return { verified: false };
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
