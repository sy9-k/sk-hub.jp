// SK Hub Systems アカウントでログインする（別のサイトに置く側のためのモジュール。いまは search3958.github.io だけ）
//
// 使い方（search3958.github.io のページ）:
//   import { skLogin, skLogout, skOnUser } from "https://sk-hub.jp/assets/hub/sk-login.js";
//   skOnUser((user) => { /* user: Firebase の User。ログインしていなければ null */ });
//   button.onclick = () => skLogin().catch((e) => { if (e.code !== "sk/rp-cancelled") alert(e.message); });
//
// 仕組み:
//   1. skLogin() が account.sk-hub.jp のポップアップを開く（?rp=<このサイトの origin>&state=<乱数>&connect=<アプリ>。skLogin({ service }) のときだけ）
//   2. ポップアップの中で、SK Hub Systems アカウントにログインして、「このアプリと連携しますか？」に同意する
//   3. ポップアップが、sso.sk-hub.jp の /grant で作ったカスタムトークンを、window.opener に postMessage で渡して閉じる
//   4. ここでは、account.sk-hub.jp から来た・state が合うメッセージだけを受け取り、signInWithCustomToken でログインする
// ログアウトは、このサイトだけ（account.sk-hub.jp でログアウトしても、ここでは外れない。別のサイトなので、引き継ぎができない）。
// Firebase の「承認済みドメイン」に、このモジュールを使うサイトを足しておく。
import { getApps, initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithCustomToken, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

// 管理コンソール（y-filter/firebase-config.js）と同じ公開の設定
const firebaseConfig = {
  apiKey: "AIzaSyB4gqzPEPyP0NrEJw33-OTAxUrF48MmiuI",
  authDomain: "y-filter-systems.firebaseapp.com",
  projectId: "y-filter-systems",
  appId: "1:70230546608:web:530ff4609b3fba94cbc375"
};
const ACCOUNT_ORIGIN = "https://account.sk-hub.jp";

// 呼び出し側のページが自分の Firebase アプリ（別プロジェクト）を持っていても混ざらないよう、名前つきのアプリを使う
const APP_NAME = "sk-hub";
export const app = getApps().find((a) => a.name === APP_NAME) || initializeApp(firebaseConfig, APP_NAME);
export const auth = getAuth(app);

function fail(code, message) { const e = new Error(message); e.code = code; return e; }

function randomState() {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

let pending = null;

// ポップアップで SK Hub Systems アカウントにログインする（ボタンのクリックの中で呼ぶ。そうしないと、ポップアップがブロックされる）
// service: 接続を確かめるアプリの名前（assets/hub/account.js の SERVICES のうち rp: true のもの。なければ、ログインだけ）
export function skLogin({ service = "" } = {}) {
  if (pending) return pending;
  const state = randomState();
  const url = `${ACCOUNT_ORIGIN}/?rp=${encodeURIComponent(location.origin)}&state=${state}${/^[a-z0-9_-]{1,30}$/.test(service) ? "&connect=" + service : ""}`;
  const popup = window.open(url, "sk-hub-id-login", "width=480,height=760");
  if (!popup) return Promise.reject(fail("sk/rp-blocked", "ログインのウィンドウを開けませんでした。ポップアップを許可してください。"));
  pending = new Promise((resolve, reject) => {
    let timer = 0;
    const done = () => { window.removeEventListener("message", onMessage); clearInterval(timer); pending = null; };
    const onMessage = async (event) => {
      if (event.origin !== ACCOUNT_ORIGIN || event.source !== popup) return;
      const data = event.data;
      if (!data || data.state !== state) return;
      if (data.sk === "rp-cancel") { done(); reject(fail("sk/rp-cancelled", "ログインをやめました。")); return; }
      if (data.sk !== "rp-grant" || typeof data.token !== "string") return;
      done();
      try { resolve((await signInWithCustomToken(auth, data.token)).user); }
      catch (e) { reject(fail("sk/rp-failed", "ログインを確かめられませんでした。もう一度お試しください。")); }
    };
    window.addEventListener("message", onMessage);
    // ポップアップが、何も返さずに閉じられたとき
    timer = setInterval(() => {
      if (popup.closed) { done(); reject(fail("sk/rp-cancelled", "ログインをやめました。")); }
    }, 500);
  });
  return pending;
}

export function skLogout() { return signOut(auth); }
export function skOnUser(callback) { return onAuthStateChanged(auth, callback); }
