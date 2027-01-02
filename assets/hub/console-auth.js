// Phase 6 PR 6-14-B: 管理コンソール（admin/ops/app.js）と Y-FILTER. 管理コンソール（y-filter/console.js）の
//   ログインを新 Auth（auth.sk-hub.jp）へ切り替えるための小さな共通部品。
//   ・ログインは Google だけ。auth.sk-hub.jp の GET /auth/google/start へページごと移動し、戻ってきたら
//     HttpOnly Cookie（__Host-sk_auth_rt）のセッションを auth-client.js の me()（GET /session/me）で確かめる
//   ・コンソールは Firebase Authentication SDK のログイン（Google ポップアップ・onAuthStateChanged・getIdToken）を使わない
//   ・AUTH_CLIENT_V2（既定 false）はこのモジュールでは変えない（一般のログイン画面と data-api の既定は従来のまま）
//   ・セッションユーザーは Firebase の User と同じ形（account-session.js の sessionUserFromMe）で返す
//     → account.js の関数（profileOf・rememberAccount・isConnected など）や invite.js にそのまま渡せる
//   ・秘密値・トークンの値はログにもエラーにも出さない
import { me as authMe, accessToken as authAccessToken, logout as authLogout, redirectToOAuth } from "./auth-client.js";
import { sessionUserFromMe } from "./account-session.js";

// ログインに使うプロバイダ（管理コンソールは Google アカウントだけ）
export const CONSOLE_LOGIN_PROVIDER = "google";

// ログインの画面（auth.sk-hub.jp）へ移動する。returnTo はこのページの URL（許可オリジンの https URL だけが通る）
export function consoleSignIn(returnTo = typeof location !== "undefined" ? location.href : "") {
  return redirectToOAuth(CONSOLE_LOGIN_PROVIDER, returnTo);
}

// OAuth の callback が失敗したとき return_to に付けるハッシュ（#sk-auth-error=<理由>）から理由を読む。無ければ ""
export function authErrorFromHash(hash) {
  const m = /(?:^#|&)sk-auth-error=([^&]+)/.exec(String(hash || ""));
  if (!m) return "";
  try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
}

// 新 Auth のセッションを確かめ、Firebase の User と同じ形（uid・email・emailVerified・getIdToken() など）で返す。
//   ログインしていない（Cookie のセッションが無い・失効している）・確かめられないときは null
export async function consoleSessionUser() {
  try {
    const data = await authMe();
    return sessionUserFromMe(data, { getToken: () => authAccessToken(), refresh: () => authMe() });
  } catch (e) {
    return null;
  }
}

// いま使えるアクセストークン（文字列。取れなければ ""）。API の Authorization: Bearer に使う
export async function consoleAccessToken() {
  try { return (await authAccessToken()) || ""; } catch (e) { return ""; }
}

// ログアウト（POST /session/logout でセッションを失効させ、Cookie とメモリのセッションを消す）。失敗しても手元は消える
export async function consoleSignOut() {
  try { return await authLogout(); } catch (e) { return false; }
}
