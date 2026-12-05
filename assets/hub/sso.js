// ログイン引き継ぎの相手（/assets/hub/sso.html の中身。account.sk-hub.jp で開いたときだけ答える）
// account.sk-hub.jp が本物のログインを持つ。sk-hub.jp のページが見えない iframe でこのページを開き、postMessage で聞く。
//   { sk: "sso", id, op: "session" }  → ログイン中なら { uid, token（Firebase の ID トークン）}、ログインしていなければ null
// 答えるのは ALLOWED_ORIGINS（account.js の SSO_RP_ORIGINS）のページだけ。ほかのサイトに埋め込まれても何も渡さない。
// sk-hub.jp では、このページを開いても何も答えない（sk-hub.jp の Firebase のセッションは「写し」で、本物ではないため）。
// ID トークンは URL・保存場所・ログに出さない。受け取った側は、api.sk-hub.jp の POST /sso/exchange でカスタムトークンに替える。

const ACCOUNT_HOST = "account.sk-hub.jp";
const ALLOWED_ORIGINS = ["https://sk-hub.jp"]; // account.js の SSO_RP_ORIGINS と同じにする
const HINT_KEY = "skhub_account"; // ログイン中らしいか（assets/hub/account.js）。なければ Firebase を読み込まない

async function answer(msg) {
  if (msg.op !== "session") return null;
  let hint = null;
  try { hint = localStorage.getItem(HINT_KEY); } catch (e) { /* 読めなければ確かめる */ }
  if (!hint) return null; // ログインしていなければ Firebase を読み込まない（ログインしていない人のページを重くしない）
  const { currentUser } = await import("/assets/hub/account.js");
  const user = await currentUser();
  return user ? { uid: user.uid, token: await user.getIdToken() } : null;
}

if (location.hostname === ACCOUNT_HOST && window.parent !== window) {
  window.addEventListener("message", async (event) => {
    const msg = event.data;
    if (!ALLOWED_ORIGINS.includes(event.origin) || !msg || msg.sk !== "sso" || typeof msg.id !== "string") return;
    let value = null;
    try { value = await answer(msg); } catch (e) { value = null; }
    event.source.postMessage({ sk: "sso", id: msg.id, value }, event.origin);
  });
}
