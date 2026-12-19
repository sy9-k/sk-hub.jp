// ログイン引き継ぎの、sk-hub.jp 側が使う部品（Firebase は読み込まない軽いモジュール。設計は /_account-sso-design.md）
//   ・account.sk-hub.jp の /assets/hub/sso.html（見えない iframe）に postMessage で聞く（ssoAsk）。iframe は 1 つだけ作って使い回す
//   ・ヘッダーだけのページ（Firebase を読み込まないページ）でも、account のログイン・ログアウトに表示をそろえる（ssoHeaderSync。assets/site.js が呼ぶ）
//   ・assets/hub/account.js（Firebase を使うページ）もここから聞く
// 切り替えは SSO_ENABLED（false にすると、sk-hub.jp は今までどおり自分のログインだけで動く）
export const SSO_ENABLED = true;
export const SSO_ORIGIN = "https://account.sk-hub.jp";
// 引き継ぎを受けてよいサイト（account.sk-hub.jp 側の sso.js の ALLOWED_ORIGINS、_workers/sso の ALLOWED_ORIGINS、_workers/account の FRAME_ALLOW と同じ一覧）
export const SSO_RP_ORIGINS = ["https://sk-hub.jp", "https://yeorm.sk-hub.jp", "https://obang.sk-hub.jp"];
const SSO_FRAME_URL = SSO_ORIGIN + "/assets/hub/sso.html";
const SSO_TIMEOUT = 2500;
const HINT_KEY = "skhub_account"; // 名前・アイコンなど、ログイン中らしいかの表示用（assets/hub/account.js が保存）
const SSO_FLAG = "skhub_sso"; // "1" … このブラウザのセッションは、account.sk-hub.jp に従う

let frame = null;

// ホーム画面から開いたアプリ（PWA）か。standalone・window-controls-overlay・fullscreen・minimal-ui のどれかで開いていれば PWA
//   iPhone・iPad の PWA では、別のホスト（account.sk-hub.jp）に移ると PWA の中ではなく Safari のシートが開き、
//   保存場所（localStorage・IndexedDB）も PWA と Safari で分かれる。そのため、Safari のシートでログインしても PWA には戻らず、
//   見えない iframe（ssoAsk）でも account のログインを読めない（引き継げない）
//   このときは引き継ぎを使わず、sk-hub.jp の中のログインのページ（/login/）で、このサイトのセッションとしてログインを完結させる
export function isStandalonePwa() {
  try {
    if (typeof window === "undefined" || typeof navigator === "undefined") return false;
    if (navigator.standalone === true) return true; // iPhone・iPad のホーム画面のアプリ（iOS の印）
    return typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone), (display-mode: window-controls-overlay), (display-mode: fullscreen), (display-mode: minimal-ui)").matches;
  } catch (e) {
    return false;
  }
}

// iPhone・iPad か（Safari のタブも、ホーム画面のアプリも）。iPadOS 13 以降は Macintosh と名乗るので、指で触れるかで見分ける
export function isIos() {
  try {
    if (typeof navigator === "undefined") return false;
    const ua = navigator.userAgent || "";
    if (/iPhone|iPad|iPod/.test(ua)) return true;
    return /Macintosh/.test(ua) && (navigator.maxTouchPoints || 0) > 1;
  } catch (e) {
    return false;
  }
}

// iPhone・iPad の PWA か。PWA の中では window.open が開かない（null が返る）ので、ポップアップでのログインができない。
//   ログインは、ページごと移る（リダイレクト）やり方にする（assets/hub/account.js の signIn）
export function isIosStandalone() {
  try {
    if (typeof navigator === "undefined") return false;
    if (navigator.standalone === true) return true;
    const ua = navigator.userAgent || "";
    const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (navigator.maxTouchPoints || 0) > 1);
    return ios && isStandalonePwa();
  } catch (e) {
    return false;
  }
}

// ログインのページ自身（/login/。<html data-account-home="/login/">）か。このページでは、同じ sk-hub.jp の中でログイン・ログアウトを完結させる
export function isLoginPage() {
  try {
    return typeof document !== "undefined" && !!document.documentElement && !!document.documentElement.getAttribute("data-account-home");
  } catch (e) {
    return false;
  }
}

// 引き継ぎを受ける側（sk-hub.jp）か。account.sk-hub.jp 自身と、手元（localhost）は受けない
// PWA（ホーム画面のアプリ）でも受けない（別ホストに移れず、ログインが PWA に戻らないため。上の isStandalonePwa）
// iPhone・iPad でも受けない（Safari のタブでも、別ホストの見えない iframe の中の保存場所＝account のログインを読めない。
//   iOS の第三者ストレージの制限。読めないと、account でログインしても sk-hub.jp は「ログインしていない」ままになり、
//   ログインの案内 → account のページ → 戻ってきても、の繰り返しになる。このときは PWA と同じく /login/ で完結させる。上の isIos）
// ログインのページ（/login/）でも受けない（そのページの中でログイン・ログアウトを完結させる）
// ログアウトを始めたあとは止める（account のログアウトが終わる前に、引き継ぎで入り直さないように）
let paused = false;
export function ssoPause() { paused = true; }
export function ssoActive() {
  return SSO_ENABLED && !paused && !isStandalonePwa() && !isIos() && !isLoginPage() && typeof location !== "undefined" && SSO_RP_ORIGINS.includes(location.origin);
}

// account.sk-hub.jp の sso.html に聞く。答え（null・オブジェクトなど）か、確かめられなかったとき（iframe が開けない・時間切れ）は undefined
//   op: "session" → { uid, token } | null、"hint" → ヘッダー用の表示（名前・アイコンなど）| null（トークンは渡さない）
export function ssoAsk(op) {
  return new Promise((resolve) => {
    let done = false;
    const id = Math.random().toString(36).slice(2);
    const finish = (value) => { if (done) return; done = true; window.removeEventListener("message", onMessage); clearTimeout(timer); resolve(value); };
    const onMessage = (event) => {
      const msg = event.data;
      if (event.origin !== SSO_ORIGIN || !msg || msg.sk !== "sso" || msg.id !== id) return;
      finish(msg.value);
    };
    const timer = setTimeout(() => finish(undefined), SSO_TIMEOUT);
    window.addEventListener("message", onMessage);
    const ask = () => { try { frame.contentWindow.postMessage({ sk: "sso", id, op }, SSO_ORIGIN); } catch (e) { finish(undefined); } };
    if (frame && frame.dataset.ready === "1") { ask(); return; }
    if (!frame) {
      frame = document.createElement("iframe");
      frame.src = SSO_FRAME_URL;
      frame.hidden = true;
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      frame.title = "";
      (document.body || document.documentElement).appendChild(frame);
    }
    frame.addEventListener("load", () => { frame.dataset.ready = "1"; ask(); }, { once: true });
  });
}

// ヘッダーだけのページ用。account のログイン・ログアウトに、このブラウザの「ログイン中らしい」表示（ヒント）をそろえる。
//   ・account でログイン中で、ここにヒントがない（または別のメールアドレス）→ account のヒントを写す
//   ・account でログアウトしていて、ここのセッションが引き継ぎ由来（SSO_FLAG）→ ヒントを消す
//   Firebase のセッションそのものは、Firebase を読み込むページ（assets/hub/account.js の ssoSync）が、次に開いたときにそろえる
let lastCheck = 0, headerInflight = null;
// ログインの判断をする前（ヒントがないとき）に、これを待つと、account でログインしたばかりの人も「ログイン中」と判断できる。同時に呼ばれても、確認は 1 回
export function ssoHeaderSync() {
  if (!ssoActive()) return Promise.resolve();
  if (!headerInflight) headerInflight = headerSyncRun().finally(() => { headerInflight = null; });
  return headerInflight;
}
async function headerSyncRun() {
  lastCheck = Date.now();
  const hint = await ssoAsk("hint");
  if (hint === undefined) return; // 確かめられなかったときは、そのまま
  let local = null;
  try { local = JSON.parse(localStorage.getItem(HINT_KEY) || "null"); } catch (e) { /* なければ null */ }
  try {
    if (hint && typeof hint === "object") {
      if (!local || local.email !== hint.email) {
        localStorage.setItem(HINT_KEY, JSON.stringify(hint));
        localStorage.setItem(SSO_FLAG, "1");
        document.dispatchEvent(new CustomEvent("skhub:account"));
      }
    } else if (hint === null && local && localStorage.getItem(SSO_FLAG) === "1") {
      localStorage.removeItem(HINT_KEY);
      document.dispatchEvent(new CustomEvent("skhub:account"));
    }
  } catch (e) { /* 保存できなくても動く */ }
}

// 別のタブでログイン・ログアウトしたあと、このタブに戻ってきたとき（戻る・進むでページが復元されたときも）にそろえる
export function ssoHeaderWatch() {
  if (!ssoActive()) return;
  ssoHeaderSync().catch(() => {});
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - lastCheck > 5000) ssoHeaderSync().catch(() => {}); });
  window.addEventListener("pageshow", (event) => { if (event.persisted) ssoHeaderSync().catch(() => {}); });
}
