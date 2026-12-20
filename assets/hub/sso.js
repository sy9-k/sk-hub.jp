// ログイン引き継ぎの相手（/assets/hub/sso.html の中身。account.sk-hub.jp で開いたときだけ答える）
// account.sk-hub.jp が本物のログインを持つ。sk-hub.jp のページが見えない iframe でこのページを開き、postMessage で聞く。
//   { sk: "sso", id, op: "session" }  → ログイン中なら { uid, token（Firebase の ID トークン）, email, emailVerified, providers（つないでいるログインの方法）}、ログインしていなければ null
//   { sk: "sso", id, op: "hint" }     → ヘッダー用の表示（名前・アイコン・メールアドレスなど。トークンは含まない）、ログインしていなければ null。Firebase は読み込まない
// 答えるのは ALLOWED_ORIGINS（account.js の SSO_RP_ORIGINS）のページだけ。ほかのサイトに埋め込まれても何も渡さない。
// sk-hub.jp では、このページを開いても何も答えない（sk-hub.jp の Firebase のセッションは「写し」で、本物ではないため）。
// ID トークンは URL・保存場所・ログに出さない。受け取った側は、api.sk-hub.jp の POST /sso/exchange でカスタムトークンに替える。

const ACCOUNT_HOST = "account.sk-hub.jp";
const ALLOWED_ORIGINS = ["https://sk-hub.jp", "https://yeorm.sk-hub.jp", "https://obang.sk-hub.jp"]; // account.js の SSO_RP_ORIGINS と同じにする
const HINT_KEY = "skhub_account"; // ログイン中らしいか（assets/hub/account.js）。なければ Firebase を読み込まない

async function answer(msg) {
  if (msg.op !== "session" && msg.op !== "hint") return null;
  let hint = null;
  try { hint = localStorage.getItem(HINT_KEY); } catch (e) { /* 読めなければ確かめる */ }
  if (msg.op === "hint") { try { return hint ? JSON.parse(hint) : null; } catch (e) { return null; } }
  if (!hint) return null; // ログインしていなければ Firebase を読み込まない（ログインしていない人のページを重くしない）
  const { currentUser } = await import("/assets/hub/account.js");
  const user = await currentUser();
  if (!user) return null;
  // 本物のログインの情報（メールアドレス・ログインの方法・メールアドレスを確かめたか）も返す。
  //   sk-hub.jp は signInWithCustomToken で入るため、メールアドレスもログインの方法も分からない（sign_in_provider は "custom"、providerData は空）。
  //   招待制のプロダクトを開けるかの判定（assets/hub/invite.js）が、ここで受け取った情報を使う
  return {
    uid: user.uid,
    token: await user.getIdToken(),
    email: user.email || "",
    emailVerified: !!user.emailVerified,
    providers: (user.providerData || []).map((p) => p.providerId)
  };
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
