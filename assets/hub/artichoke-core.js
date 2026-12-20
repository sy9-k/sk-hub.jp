// Artichoke Account（Artichoke Development Group の共通アカウント）への接続の小道具。
//   SK 系列アダプタ（https://artichoke.sk-hub.jp・_workers/artichoke-adapter）の POST /v1/shadow/from-firebase を呼ぶ。
//
//   - 表のログインは Firebase（SK Hub Account）のまま。ログイン中の Firebase ID トークンを送り、SK Hub Account（sk_uid）から
//     作った Artichoke 用の ID（shadow_id = sk_ + lowercase(sk_uid)）の裏アカウントを用意してもらう（既にあればそのまま）。
//   - /v1/artichoke/register は Artichoke 中央からの HMAC 署名つきサーバー間呼び出し専用（ブラウザからは呼ばない・呼べない）。
//     Artichoke 中央の /v1/auth/register（ID とパスワードを入力して新しく作る画面）向けの口で、
//     SK はログインもアカウント作成も Firebase（SK Hub Account）のままなので、こちらは使わない。
//   - ID トークンは保存しない・ログに出さない・URL に載せない。保存するのは接続の印（shadow_id・日時・uid）だけ。
//   - ブラウザ（assets/hub/account.js）と Node のテスト（artichoke-connect.test.mjs）の両方から使う。
export const ARTICHOKE_ADAPTER = "https://artichoke.sk-hub.jp";
export const ARTICHOKE_ENDPOINT = ARTICHOKE_ADAPTER + "/v1/shadow/from-firebase";
export const ARTICHOKE_STORE_KEY = "skhub_artichoke";

// 送るリクエスト（fetch の url と init）。ID トークンは本文にだけ入れる
export function artichokeRequest(idToken) {
  return {
    url: ARTICHOKE_ENDPOINT,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      body: JSON.stringify({ idToken })
    }
  };
}

// アダプタのエラーコード → 画面に出すメッセージのためのコード（account-page.js の errText）
export function artichokeErrorCode(status, code) {
  if (code === "invalid_token") return "sk/artichoke-token";
  if (code === "account_disabled") return "sk/artichoke-disabled";
  if (code === "account_not_linked" || code === "account_not_linkable") return "sk/artichoke-not-ready";
  if (code === "shadow_id_conflict" || code === "shadow_email_conflict" || code === "link_conflict") return "sk/artichoke-conflict";
  if (code === "rate_limited") return "sk/artichoke-busy";
  if (status >= 500 || status === 0) return "sk/artichoke-unavailable";
  return "sk/artichoke-failed";
}

// 応答を読む。成功なら { shadowId, created, connectedAt }、失敗なら code つきの Error を投げる
export function parseArtichokeResult(status, body, now = Date.now()) {
  const shadowId = body && typeof body.shadow_id === "string" ? body.shadow_id : "";
  if (status >= 200 && status < 300 && body && body.ok === true && /^sk_[a-z0-9._~!$&'()*+,;=:@%-]{1,63}$/.test(shadowId)) {
    return { shadowId, created: !!body.created, connectedAt: now };
  }
  const errCode = (body && body.error && body.error.code) || "";
  const error = new Error(errCode || "artichoke failed");
  error.code = artichokeErrorCode(status, errCode);
  throw error;
}

// この端末に保存した接続の印（localStorage）。uid を渡すと、別のアカウントの印なら null にする
export function readArtichokeConnection(storage, uid = "") {
  try {
    const raw = storage.getItem(ARTICHOKE_STORE_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (!s || typeof s !== "object" || typeof s.shadowId !== "string" || !s.shadowId.startsWith("sk_")) return null;
    if (uid && s.uid && s.uid !== uid) return null;
    return { shadowId: s.shadowId, created: !!s.created, connectedAt: Number(s.connectedAt) || 0, uid: s.uid || "" };
  } catch (e) {
    return null;
  }
}

export function saveArtichokeConnection(storage, state) {
  try {
    storage.setItem(ARTICHOKE_STORE_KEY, JSON.stringify({
      v: 1,
      uid: state.uid || "",
      shadowId: state.shadowId,
      created: !!state.created,
      connectedAt: state.connectedAt || Date.now()
    }));
  } catch (e) { /* 保存できなくても動く */ }
}

export function clearArtichokeConnection(storage) {
  try { storage.removeItem(ARTICHOKE_STORE_KEY); } catch (e) { /* 同上 */ }
}
