// /v1/artichoke/verify の mode ごとの資格情報検証（プラガブルな差し替え口）。
//
// ブートストラップ（最初の Artichoke ログイン手段。PLAN.md §6①）は先方と協議中。
// 方式が決まったら、このファイルに verifier を 1 つ足して VERIFY_MODES に登録するだけで
// verify ハンドラを変えずに差し替えられる（createWorker({ verifyModes }) で外からも注入できる）。
//
// verifier の契約:
//   async ({ env, body, id, account, mode }) => ({ verified: boolean, name?: string })
//     verified === true のときだけ pending トークンを active に昇格させる。
//     資格情報が合わない・方式が未対応のときは { verified: false } を返す（401 invalid_credentials）。
//     設定不備などで検証自体ができないときは HttpError を投げてよい。

// 参照実装どおり: 中央で WebAuthn 検証済みの印（passkey.verified === true）を HMAC チャネル上で信用する。
export async function verifyPasskey({ body }) {
  return body.passkey && body.passkey.verified === true ? { verified: true } : { verified: false };
}

// 仮実装: (a) 短命ログンチケット方式 または (b) Firebase パスワード照合（accounts:signInWithPassword →
// shadow_firebase_links で sk_uid に解決）が決まるまで、password は常に失敗させる。
// 秘密値もパスワードもここでは読まない・保存しない・ログに出さない。
export async function verifyPassword(_ctx) {
  return { verified: false };
}

// MFA: パスワード検証と passkey 検証の両方（どちらかが仮実装の間は常に失敗する）
export async function verifyBoth(ctx) {
  const [password, passkey] = await Promise.all([verifyPassword(ctx), verifyPasskey(ctx)]);
  return { verified: password.verified === true && passkey.verified === true };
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
