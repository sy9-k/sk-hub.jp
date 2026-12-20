// SK Hub Systems アカウント（ログインは Google・GitHub・Microsoft・LINE・Kakao・パスキー・0F8。GitHub は GITHUB_LOGIN、Microsoft は MICROSOFT_LOGIN、
// LINE は LINE_LOGIN、Kakao は KAKAO_LOGIN、パスキーは PASSKEY_LOGIN、0F8 は OF8_LOGIN が true のときだけ出す）
// sk-hub.jp のページ（管理コンソール・これからのサービス）で共通に使うモジュール。
//   ・ログイン状態は同じサイトの中で共有される（Firebase Authentication がブラウザに保存する）
//   ・アカウントの登録 = accounts/{UID} に規約への同意を記録すること。Google の名前・メールアドレスは Firebase Authentication にだけある
//   ・accounts/{UID} には、本人が決めたプロフィール（profile）・同期する設定（settings）・お知らせを読んだ日時（noticesSeenAt）も入る
//   ・SK からのお知らせ（お問い合わせへの返信など）は accounts/{UID}/notices
//   ・データ構造と権限は y-filter リポジトリの systems/firestore.rules を参照
// 使い方（サービスのページ）:
//   import { watchAccount, accountPageUrl } from "/assets/hub/account.js";
//   watchAccount(({ status, user }) => { if (status !== "ready") location.href = accountPageUrl(); ... });
import { getApp, getApps, initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  GithubAuthProvider, GoogleAuthProvider, OAuthProvider, deleteUser, getAuth, getRedirectResult, linkWithCredential, linkWithPopup, onAuthStateChanged, reauthenticateWithPopup,
  signInWithCustomToken, signInWithPopup, signInWithRedirect, signOut, unlink, updateProfile
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection, deleteField, doc, getCountFromServer, getDoc, getFirestore, query, serverTimestamp, setDoc, updateDoc, where
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
// 管理コンソールと同じ設定を使う（同じ設定なら initializeApp は同じアプリを返す）
import { firebaseConfig } from "/y-filter/firebase-config.js";

export const ACCOUNT_NAME = "SK Hub Account";
// アカウント規約（/policies/docs/sk-hub-account.txt）の版。変えると、次に使うときに同意し直してもらう
export const ACCOUNT_TERMS_VERSION = "2026-10-14";

export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

const accountRef = (uid) => doc(db, "accounts", uid);
const noticesOf = (uid) => collection(db, "accounts", uid, "notices");

// ---------- プロフィール（表示名・アイコン） ----------
// 本人が決めていなければ Google の名前と写真を使う。avatar: "google"（Google の写真）/ "letter"（頭文字と色）
export const PROFILE_COLORS = {
  blue: "#2563eb", green: "#16a34a", amber: "#d97706", violet: "#7c3aed", pink: "#db2777", teal: "#0d9488"
};
export const PROFILE_NAME_MAX = 40;

export function profileOf(user, account) {
  const p = (account && account.profile) || {};
  const name = (p.name || user.displayName || "").trim();
  const photo = p.avatar !== "letter" && user.photoURL ? user.photoURL : "";
  const color = PROFILE_COLORS[p.color] ? p.color : "blue";
  return {
    name,
    photo,
    letter: (name || user.email || "?").trim().charAt(0).toUpperCase(),
    color,
    colorValue: PROFILE_COLORS[color]
  };
}

export async function saveProfile(user, profile) {
  await updateDoc(accountRef(user.uid), {
    profile: {
      name: String(profile.name || "").trim().slice(0, PROFILE_NAME_MAX),
      avatar: profile.avatar === "letter" ? "letter" : "google",
      color: PROFILE_COLORS[profile.color] ? profile.color : "blue"
    }
  });
}

// ---------- 地域 ----------
// アカウントの地域は、アカウントを作るとき（と、アカウントのページの「設定」）に本人が選ぶ（accounts/{UID}.region）。
//   提供していない地域（provided: false）のアカウントでは、ログインしても使えない（「この地域ではまだ使えません」と出す）。
//   提供する地域を広げるときは、ここの provided を true にするだけでよい（サイトの地域版は _workers/kr/src/worker.js の REGIONS）。
//   地域を決めていない（前からある）アカウントは、止めない
export const REGIONS = {
  jp: { name: "日本", provided: true },
  kr: { name: "大韓民国", provided: true },
  cn: { name: "中国大陆", provided: false },
  tw: { name: "台灣・香港", provided: true },
  eu: { name: "ヨーロッパ（EEA・英国・スイス）", provided: true },
  global: { name: "その他の地域", provided: true }
};
export const regionOf = (account) => (account && REGIONS[account.region] ? account.region : "");
export const regionProvided = (account) => { const r = regionOf(account); return !r || REGIONS[r].provided; };
// アカウントが使える（規約に同意済みで、提供している地域）
export const accountUsable = (account) => !!account && account.termsVersion === ACCOUNT_TERMS_VERSION && regionProvided(account);

// 端末のタイムゾーンから、いまいる地域を推し量る（アカウントを作るときの、はじめの選択）
export function guessRegion() {
  let tz = "";
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) { return ""; }
  if (tz === "Asia/Tokyo") return "jp";
  if (tz === "Asia/Seoul") return "kr";
  if (/^Asia\/(Shanghai|Chongqing|Harbin|Urumqi|Kashgar)$/.test(tz)) return "cn";
  if (/^Asia\/(Taipei|Hong_Kong|Macau|Macao)$/.test(tz)) return "tw";
  if (/^(Europe|Atlantic)\//.test(tz) && !/\/(Moscow|Minsk|Kaliningrad|Samara|Volgograd|Kirov|Astrakhan|Saratov|Ulyanovsk|Simferopol|Kyiv|Kiev|Chisinau|Istanbul|Belgrade|Tirane|Sarajevo|Skopje|Podgorica|Andorra|Monaco|San_Marino|Vatican)$/.test(tz)) return "eu";
  return tz ? "global" : "";
}

// 地域を保存する。Firestore のルールが地域の項目に対応していないとき（permission-denied）でも、止めずに続ける（この端末だけに覚える）
const REGION_LOCAL_KEY = "skhub_region";
export function localRegion() { try { return localStorage.getItem(REGION_LOCAL_KEY) || ""; } catch (e) { return ""; } }
function rememberRegion(region) { try { localStorage.setItem(REGION_LOCAL_KEY, region); } catch (e) { /* なくてもよい */ } }
export async function saveRegion(user, region) {
  if (!REGIONS[region]) return false;
  rememberRegion(region);
  try {
    await updateDoc(accountRef(user.uid), { region });
    return true;
  } catch (e) {
    if (e && e.code === "permission-denied") return false;
    throw e;
  }
}

// ---------- サービスの接続 ----------
// サービス（管理コンソールなど）は、最初に使うときに「このアカウントで使いますか？」と確かめてから接続する
// （/account/?connect=<key>&next=<サービスの URL>）。接続した記録は accounts/{UID}.services.<key> = { connectedAt }
// 接続していないサービスは、アカウントのページやヘッダーのメニューに出さない
// MALU のデータ: 単語帳 accounts/{UID}/maluWords/{ID}・同期した検索履歴 accounts/{UID}/malu/history
//   検索履歴の同期は、MALU で本人が有効にしたときだけ（services.malu.historySync）
export const SERVICES = {
  yfilter: { name: "Y-FILTER. 管理コンソール", url: "/y-filter/", icon: "/y-filter/shared/icon.svg", terms: "/policies/#sk-hub-systems" },
  malu: { name: "MALU", url: "/dictionary/", icon: "/dictionary/ico/icon-192.png", terms: "/policies/#sk-terms" },
  // Nagi のデータ: 集中の記録と 1 日の目標 accounts/{UID}/nagi/data（nagi/account.js）
  nagi: { name: "Nagi", url: "/nagi/", icon: "/nagi/ico/icon-192.png", terms: "/policies/#sk-terms" },
  // SK's Toolbox のオンライン同期（任意）: accounts/{UID}/toolbox/{key|settings|todo|memo|countdown|calc}（toolbox/shared/sync-core.js）
  //   中身は端末で暗号化したものだけ（同期用のパスフレーズは本人だけが知っている）。接続しても、Toolbox の設定で同期を始めるまでは何も保存しない
  //   rp: true … Search3958 の記録メモ（search3958.github.io/tools/girog/）も、Toolbox と連携してログインし、Toolbox の Memo と同期する（assets/hub/sk-memo-sync.js）
  toolbox: { name: "SK's Toolbox", url: "/toolbox/", icon: "/toolbox/icon-192.png", terms: "/policies/#sk-terms", rp: true },
  // SK Study のデータ: 参加しているクラスの一覧 accounts/{UID}/studyClasses/{cid}。クラス・課題・提出は studyClasses/{cid}/…（study/cloud.js）
  study: { name: "SK Study", url: "/study/", icon: "/study/icon.svg", terms: "/policies/#sk-terms" },
  // Search3958 のアプリ。別のサイト（search3958.github.io）のアプリが、この SK Hub Systems アカウントでログインする（assets/hub/sk-login.js）。アプリごとに接続する（rp: true）
  saetab: { name: "SaeTab 7", url: "https://search3958.github.io/newtab/", icon: "/assets/search3958/saetab.svg", terms: "https://search3958.github.io/policies/", rp: true },
  zhisight: { name: "ZhiSight 統計", url: "https://search3958.github.io/namu/zhibox/sight/", icon: "https://search3958.github.io/namu/zhibox/sight/favicon.svg", terms: "https://search3958.github.io/policies/", rp: true },
  zhiboxsummary: { name: "Zhibox 要約", url: "https://search3958.github.io/namu/zhibox/summary/", icon: "https://search3958.github.io/namu/zhibox/summary/favicon.svg", terms: "https://search3958.github.io/policies/", rp: true }
};

// アカウントのページ（ポップアップ）経由で、SK Hub Systems アカウントでログインしてよい外部のサイト（_workers/sso の RP_ORIGINS と同じ。完全一致）
export const RP_GRANT_ORIGINS = ["https://search3958.github.io"];
// 上のうち、外部のサイトが使うもの（?rp=…&connect=<key> のポップアップで接続を確かめる。_workers/sso の RP_SERVICES と同じ）
export const RP_SERVICE_KEYS = Object.keys(SERVICES).filter((key) => SERVICES[key].rp);

export function isConnected(account, key) {
  return !!(account && account.services && account.services[key]);
}

export async function connectService(user, key) {
  if (!SERVICES[key]) return;
  await updateDoc(accountRef(user.uid), { [`services.${key}`]: { connectedAt: serverTimestamp() } });
}

export async function disconnectService(user, key) {
  await updateDoc(accountRef(user.uid), { [`services.${key}`]: deleteField() });
}

// ---------- ヘッダーの表示 ----------
// ヘッダーに出す名前とアイコン（このブラウザの中だけに保存。site.js が読む）
const HINT_KEY = "skhub_account";

function readHint() {
  try { return JSON.parse(localStorage.getItem(HINT_KEY) || "null"); } catch (e) { return null; }
}
// 変えたら、同じページのヘッダー（site.js）に知らせて表示を更新してもらう
function saveHint(user, account, extra) {
  const p = profileOf(user, account);
  const prev = readHint() || {};
  // services … 接続しているサービス（ヘッダーのメニューに出す）。アカウントを読み込む前（null）は前の値のまま
  const services = account ? Object.keys(account.services || {}).filter((k) => SERVICES[k]) : (prev.services || []);
  // email … アプリ共通のアカウントの画面（assets/hub/account-button.js）に出す
  const hint = { name: p.name, email: user.email || "", photo: p.photo, letter: p.letter, color: p.colorValue, unread: prev.unread || 0, services, ...extra };
  try { localStorage.setItem(HINT_KEY, JSON.stringify(hint)); } catch (e) { /* 保存できなくても動く */ }
  document.dispatchEvent(new CustomEvent("skhub:account"));
}
function clearHint() {
  try { localStorage.removeItem(HINT_KEY); } catch (e) { /* 同上 */ }
  document.dispatchEvent(new CustomEvent("skhub:account"));
}

// サービスのページで、アカウントが使える（ready）と確かめたときに呼ぶ（ヘッダーにログイン中と出す）
export function rememberAccount(user, account) {
  saveHint(user, account);
}

// お知らせの未読の数をヘッダーに出す（0 で消える）
export function setUnreadHint(count) {
  const hint = readHint();
  if (!hint || hint.unread === count) return;
  hint.unread = count;
  try { localStorage.setItem(HINT_KEY, JSON.stringify(hint)); } catch (e) { /* 同上 */ }
  document.dispatchEvent(new CustomEvent("skhub:account"));
}

// ---------- ログイン ----------
// ---------- ログインの方法 ----------
// GitHub は、GitHub に OAuth アプリを登録し、Firebase の「ログイン方法」で GitHub を有効にしてから true にする
export const GITHUB_LOGIN = true;
// Microsoft は、Azure にアプリを登録し（ディレクトリが必要）、Firebase で有効にしてから true にする（2026-10 時点では見送り）
export const MICROSOFT_LOGIN = false;
// LINE・Kakao は Firebase が対応していないので、api.sk-hub.jp（sk-api リポジトリの Cloudflare Workers）で本人を確かめ、
// カスタムトークンでログインする（external: true）。チャネル・アプリを登録して Worker を公開してから true にする
export const LINE_LOGIN = true;
export const KAKAO_LOGIN = true;
// パスキーも api.sk-hub.jp で確かめる（公開鍵だけを保存）。ほかの方法でログインしたあと「つなぐ」で登録し、次からパスキーだけで入れる
export const PASSKEY_LOGIN = true;
// 0F8（Search3958 の 0F8 アカウント）でもログインできる。0F8 の画面はポップアップで開き（SDK は /frameworks/client-service.js）、
// 0F8 のアクセストークンは api.sk-hub.jp が 0F8 に問い合わせて確かめ、暗号化して保存する（sk-api の src/of8.js）
export const OF8_LOGIN = true;
// 手元（http://localhost）で開いたページも本番の Worker を使う（api.sk-hub.jp は localhost から戻ることを許している）。
// 手元の Worker（sk-api で npm run dev）を試すときだけ、localStorage の skhub_api に "http://localhost:8788" を入れる
export const API_ORIGIN = (() => {
  try {
    const dev = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && localStorage.getItem("skhub_api");
    if (dev && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(dev)) return dev;
  } catch (e) { /* 読めなければ本番 */ }
  return "https://api.sk-hub.jp";
})();
export const LOGIN_PROVIDERS = {
  google: { id: "google.com", name: "Google", security: "https://myaccount.google.com/security" },
  github: { id: "github.com", name: "GitHub", security: "https://github.com/settings/security" },
  microsoft: { id: "microsoft.com", name: "Microsoft", security: "https://account.microsoft.com/security" },
  line: { id: "line", name: "LINE", security: "https://account.line.me/", external: true },
  kakao: { id: "kakao", name: "Kakao", security: "https://accounts.kakao.com/weblogin/account/info", external: true },
  passkey: { id: "passkey", name: "パスキー", security: "", external: true, passkey: true },
  of8: { id: "of8", name: "SK Hub ID", security: "https://search3958.github.io/accounts/index.html", external: true, of8: true } // 中身は Search3958 の 0F8 アカウント。表では「SK Hub ID」と呼ぶ
};
const LOGIN_FLAGS = { github: GITHUB_LOGIN, microsoft: MICROSOFT_LOGIN, line: LINE_LOGIN, kakao: KAKAO_LOGIN, passkey: PASSKEY_LOGIN, of8: OF8_LOGIN };
// パスキーは、ブラウザが対応しているときだけ
const passkeySupported = () => typeof window !== "undefined" && !!window.PublicKeyCredential && !!navigator.credentials;
// LINE の中のブラウザ（ミニアプリ・トークで開いたリンク）では、LINE だけ（Google などのログインの画面は LINE の中では開けない）
export const inLineApp = () => typeof navigator !== "undefined" && /\bLine\/\d/.test(navigator.userAgent);
// 地域のサイト（kr.sk-hub.jp など）では、api.sk-hub.jp（sk-api）を呼べる場所に入っていないので、Firebase だけで済むログイン（Google・GitHub）に絞る。
//   LINE・Kakao・パスキー・0F8 は、sk-api が地域のサイトを許したら、ここの REGIONAL_LOGINS に足す
export const REGIONAL_HOST = /^(kr|cn|tw|eu|global)\.sk-hub\.jp$/.test(typeof location !== "undefined" ? location.hostname : "");
const REGIONAL_LOGINS = ["google", "github", "microsoft"];
export const availableLogins = () => Object.keys(LOGIN_PROVIDERS).filter((k) => LOGIN_FLAGS[k] !== false && (!REGIONAL_HOST || REGIONAL_LOGINS.includes(k)) && (k !== "passkey" || passkeySupported()) && (!inLineApp() || k === "line") && (!inKakaoApp() || k === "kakao"));
// KakaoTalk の中のブラウザ（トークで開いたリンク・KakaoTalk in SK's Toolbox）では、Kakao だけ（Google のログインの画面は開けず、パスキーも使えないことが多い）
export const inKakaoApp = () => typeof navigator !== "undefined" && /KAKAOTALK/i.test(navigator.userAgent);
const isExternal = (key) => !!LOGIN_PROVIDERS[key]?.external;
function provider(key = "google") {
  if (key === "github") {
    // 名前・アイコンと、メールアドレス（非公開にしている人のも）を読む
    const p = new GithubAuthProvider();
    p.addScope("read:user");
    p.addScope("user:email");
    p.setCustomParameters({ allow_signup: "true" });
    return p;
  }
  if (key === "microsoft") {
    // 個人の Microsoft アカウントと、職場・学校のアカウントの両方（Azure の登録で「すべてのアカウント」）
    const p = new OAuthProvider("microsoft.com");
    p.setCustomParameters({ prompt: "select_account" });
    return p;
  }
  const p = new GoogleAuthProvider();
  p.setCustomParameters({ prompt: "select_account" });
  return p;
}
// そのユーザーがつないでいるログインの方法（"google" | "github" | "line" など）
//   LINE・Kakao は api.sk-hub.jp に問い合わせた結果（loadExternalLogins）。読み込む前は Firebase の分だけ
export function loginsOf(user) {
  const ids = (user?.providerData || []).map((p) => p.providerId);
  if (user && externalLogins.uid === user.uid) ids.push(...externalLogins.list.map((l) => l.provider));
  return Object.keys(LOGIN_PROVIDERS).filter((k) => ids.includes(LOGIN_PROVIDERS[k].id));
}

// ---------- LINE・Kakao（api.sk-hub.jp） ----------
// ログイン・つなぐ・本人の確認は、LINE・Kakao の画面に移動して、終わったら元のページに戻ってくる（#sk-auth=<1 回だけのコード>）
//   戻ってきたら、このモジュールを読み込んだときに externalResult でコードを引き換えて、ログインする
let externalLogins = { uid: null, list: [] };

async function api(path, { method = "GET", body, user, token } = {}) {
  const headers = {};
  if (body) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  else if (user) headers.Authorization = `Bearer ${await user.getIdToken()}`;
  let res;
  try {
    res = await fetch(API_ORIGIN + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch (err) {
    // ネットにはつながっているのに api.sk-hub.jp だけに届かない（フィルタリング・広告ブロックなど）こともあるので、分けて知らせる
    const e = new Error(navigator.onLine === false ? "offline" : "api-unreachable");
    e.code = navigator.onLine === false ? "auth/network-request-failed" : "sk/api-unreachable";
    throw e;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error || `api-${res.status}`);
    e.code = `sk/${data.error || "api-error"}`;
    throw e;
  }
  return data;
}

// つないでいる LINE・Kakao を読み込む（アカウントのページの「サインインとセキュリティ」を出す前に）。読めなくても Firebase の分は出す
export async function loadExternalLogins(user) {
  if (!availableLogins().some(isExternal)) return [];
  try {
    const { logins } = await api("/logins", { user });
    externalLogins = { uid: user.uid, list: logins || [] };
  } catch (e) {
    externalLogins = { uid: user.uid, list: [] };
  }
  return externalLogins.list;
}

// 読み込んだ LINE・Kakao・パスキーの一覧（パスキーは { provider: "passkey", count }）
export function externalLoginsOf(user) {
  return user && externalLogins.uid === user.uid ? externalLogins.list : [];
}

// LINE・Kakao の画面に移動する（戻ってくるまで終わらない）
//   mode: "signin" | "link"（いまのアカウントにつなぐ）| "reauth"（本人の確認）
async function goExternal(key, mode, returnTo = location.href, user = null) {
  const { url } = await api("/auth/start", { method: "POST", body: { provider: key, mode, returnTo }, user });
  location.assign(url);
  return new Promise(() => {});
}

// ---------- LINE ミニアプリ（SK's Toolbox）の中 ----------
// LINE の中では LINE ログインの画面に移動しない。LIFF のアクセストークンを api.sk-hub.jp に送って、LINE ログインと同じアカウントに入る
//   create … つながったアカウントがないとき、新しく作るか（false なら code sk/not-linked で断られる）
export async function signInWithLiff(accessToken, create = false) {
  const res = await api("/auth/liff", { method: "POST", body: { accessToken, create } });
  const { user } = await signInWithCustomToken(auth, res.token);
  if (!user.displayName && (res.name || res.picture)) {
    await updateProfile(user, { displayName: res.name || null, photoURL: res.picture || null }).catch(() => {});
  }
  return { user, isNew: !!res.isNew };
}

// 公式 LINE（SK Hub）: 友だちか・お知らせを LINE で受け取るか（{ linked, friend, notify, bot: { id, url } }）
export const lineStatus = (user) => api("/line/status", { user });
export const setLineNotify = (user, on) => api("/line/notify", { method: "POST", user, body: { on: !!on } });

// ---------- 0F8（Search3958 の 0F8 アカウント） ----------
// ログイン・連携の画面は 0F8 のポップアップ（SDK: /frameworks/client-service.js。アカウントのページだけで読み込む）。
// SDK がくれたアクセストークンと signature を api.sk-hub.jp に送り、api.sk-hub.jp が 0F8 に問い合わせて本人を確かめる。
// データ鍵（dataAccessKey）は api.sk-hub.jp に送らない（SDK が、この端末の localStorage に保存する）。
const OF8_SDK_URL = "https://search3958.github.io/frameworks/client-service.js";
let of8Loading = null;
// SDK を読み込む。ポップアップはボタンを押した瞬間に開く必要があるので、アカウントのページを開いたときに先に読んでおく
export function loadOf8() {
  if (!OF8_LOGIN) return Promise.reject(new Error("0f8-off"));
  if (window.OF8Account) return Promise.resolve(window.OF8Account);
  if (!of8Loading) {
    of8Loading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = OF8_SDK_URL;
      s.onload = () => (window.OF8Account ? resolve(window.OF8Account) : reject(new Error("0f8-sdk")));
      s.onerror = () => { of8Loading = null; s.remove(); reject(new Error("0f8-sdk")); };
      document.head.append(s);
    });
  }
  return of8Loading;
}
// 0F8 の画面をポップアップで開き、アクセストークンと signature をもらう。ボタンのクリックの中で、すぐ呼ぶこと（ポップアップが止められないように）
function of8Popup() {
  const sdk = window.OF8Account;
  if (!sdk) { const e = new Error("0f8-not-ready"); e.code = "sk/of8-not-ready"; return Promise.reject(e); }
  // SK Hub のログインのページでは、iframe（埋め込み）の中でログインする（SDK が loginEmbedded を持っているとき）
  const frame = document.querySelector("[data-acct-of8-frame]");
  const run = frame && frame.isConnected && !frame.hidden && typeof sdk.loginEmbedded === "function" ? sdk.loginEmbedded(frame) : sdk.login();
  return run.then(
    (res) => ({ token: res.accessToken, signature: res.signature }),
    (err) => {
      const msg = String(err?.message || "");
      const e = new Error(msg || "0f8");
      e.code = /blocked/i.test(msg) ? "auth/popup-blocked" : /閉じられました/.test(msg) ? "auth/popup-closed-by-user" : /タイムアウト/.test(msg) ? "sk/timeout" : "sk/of8-failed";
      throw e;
    }
  );
}
// 0F8 でログインする（はじめての人は、api.sk-hub.jp が新しく作る。アカウントを作るのは、規約に同意したあと）
export async function signInWithOf8() {
  const creds = await of8Popup();
  const res = await api("/auth/0f8/signin", { method: "POST", body: creds });
  const { user } = await signInWithCustomToken(auth, res.token);
  if (!user.displayName && res.name) await updateProfile(user, { displayName: res.name }).catch(() => {});
  return { user, isNew: !!res.isNew };
}
// いまのアカウントに 0F8 をつなぐ（つなぎ直しも同じ。ほかの 0F8 のアカウントがつながっていれば、先に外してもらう）
export async function linkOf8(user) {
  const creds = await of8Popup();
  await api("/auth/0f8/link", { method: "POST", user, body: creds });
  await loadExternalLogins(user);
}
// 本人の確認（アカウントの削除の前）: 0F8 でもう一度ログインして、同じアカウントか確かめる（ログインし直したユーザーを返す）
async function reauthOf8(user) {
  const creds = await of8Popup();
  const res = await api("/auth/0f8/signin", { method: "POST", body: { ...creds, expectUid: user.uid } });
  return signInWithCustomToken(auth, res.token);
}
// 保存している 0F8 のトークンが、まだ有効か確かめる（ページを開いたとき・定期的に、ブラウザから呼ぶ）
//   戻り値: { valid: true } か { valid: false, reason: "not-linked" | "expired" | "revoked" }（false なら、つなぎ直してもらう）
export async function checkOf8(user) {
  const r = await api("/auth/0f8/check", { method: "POST", user });
  if (r.valid && r.rotated) setOf8Cookies(r.rotated);
  return r;
}
// ローテーションされた値で、SDK の Cookie を書き直す（SDK と同じ属性）
function setOf8Cookies({ token, signature }) {
  const c = window.OF8Account?.constants;
  if (!c) return;
  const attrs = "Max-Age=259200; Path=/; Secure; SameSite=Strict";
  document.cookie = `${encodeURIComponent(c.cookieToken)}=${encodeURIComponent(token)}; ${attrs}`;
  document.cookie = `${encodeURIComponent(c.cookieSignature)}=${encodeURIComponent(signature)}; ${attrs}`;
}
// この端末の 0F8 の情報（Cookie・データ鍵）を消す。0F8 側の失効は、api.sk-hub.jp（/logins/of8）が済ませている
export async function of8LocalLogout() {
  const sdk = window.OF8Account;
  if (sdk) await sdk.logout().catch(() => {});
}

// ---------- パスキー（WebAuthn） ----------
// api.sk-hub.jp がくれたオプション（JSON。バイト列は base64url）を、ブラウザの形にする／ブラウザの結果を JSON にする
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0)).buffer;
const toB64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const credList = (list) => (list || []).map((c) => ({ ...c, id: fromB64url(c.id) }));

function credentialJSON(cred) {
  if (typeof cred.toJSON === "function") return cred.toJSON();
  const r = cred.response, out = { id: cred.id, rawId: toB64url(cred.rawId), type: cred.type, clientExtensionResults: cred.getClientExtensionResults?.() || {}, authenticatorAttachment: cred.authenticatorAttachment || undefined, response: { clientDataJSON: toB64url(r.clientDataJSON) } };
  if (r.attestationObject) {
    out.response.attestationObject = toB64url(r.attestationObject);
    out.response.transports = r.getTransports?.() || [];
  } else {
    out.response.authenticatorData = toB64url(r.authenticatorData);
    out.response.signature = toB64url(r.signature);
    if (r.userHandle) out.response.userHandle = toB64url(r.userHandle);
  }
  return out;
}

// やめた・この端末にもうある、などを、分かる理由にする
function passkeyError(err) {
  if (err?.code) return err;
  const e = new Error(err?.message || "passkey");
  e.code = err?.name === "NotAllowedError" || err?.name === "AbortError" ? "sk/cancelled"
    : err?.name === "InvalidStateError" ? "sk/passkey-exists"
    : "sk/passkey-failed";
  return e;
}

// この端末の呼び名（パスキーを見分けるため。例: Mac・Chrome）
function deviceLabel() {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "";
  const br = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  return [os, br].filter(Boolean).join("・");
}

// パスキーで署名して、カスタムトークンをもらう（expectUid … 本人の確認のとき。ほかの人のパスキーなら断られる）
async function passkeyToken(expectUid) {
  const { ticket, options } = await api("/passkey/login/options", { method: "POST" });
  let cred;
  try {
    cred = await navigator.credentials.get({ publicKey: { ...options, challenge: fromB64url(options.challenge), allowCredentials: credList(options.allowCredentials) } });
  } catch (err) {
    throw passkeyError(err);
  }
  const { token } = await api("/passkey/login/verify", { method: "POST", body: { ticket, response: credentialJSON(cred), expectUid } });
  return token;
}

// いまのアカウントに、この端末のパスキーを足す
async function registerPasskey(user) {
  const { ticket, options } = await api("/passkey/register/options", { method: "POST", user, body: { userName: user.email || user.displayName || "", displayName: user.displayName || "" } });
  let cred;
  try {
    cred = await navigator.credentials.create({
      publicKey: { ...options, challenge: fromB64url(options.challenge), user: { ...options.user, id: fromB64url(options.user.id) }, excludeCredentials: credList(options.excludeCredentials) }
    });
  } catch (err) {
    throw passkeyError(err);
  }
  await api("/passkey/register/verify", { method: "POST", user, body: { ticket, response: credentialJSON(cred), name: deviceLabel() } });
  await loadExternalLogins(user);
}

// 戻ってきたとき（#sk-auth=… / #sk-auth-error=…）。結果は { mode, provider, isNew } か { error }、戻ってきたのでなければ null
export const externalResult = (async () => {
  const hash = new URLSearchParams(location.hash.slice(1));
  const code = hash.get("sk-auth"), error = hash.get("sk-auth-error");
  if (!code && !error) return null;
  history.replaceState(history.state, "", location.pathname + location.search);
  if (error) return { error };
  let provider;
  try {
    const res = await api("/auth/exchange", { method: "POST", body: { code } });
    provider = res.provider;
    if (res.token) {
      const { user } = await signInWithCustomToken(auth, res.token);
      // はじめての人は、LINE・Kakao の名前とアイコンを使う（あとでプロフィールから変えられる）
      if (!user.displayName && (res.name || res.picture)) {
        await updateProfile(user, { displayName: res.name || null, photoURL: res.picture || null }).catch(() => {});
      }
    }
    return { mode: res.mode, provider: res.provider, isNew: !!res.isNew };
  } catch (e) {
    return { provider, error: e.message === "expired" ? "expired" : "failed" };
  }
})();
// 同じメールアドレスで、別の方法のアカウントがすでにあるとき（例: Google で作った人が Microsoft で入ろうとした）
//   いったんその方法でログインしてもらい、あとから linkPending() で今回の方法をつなぐ
let pending = null;

// いまログインしているユーザー（ログイン状態が読み込まれるのを待つ。ログインしていなければ null）
//   ログイン引き継ぎ（account.sk-hub.jp）が有効なサイトでは、account のログインに先にそろえてから答える（Firebase のセッションを、ここで入れ直すことがある）
export function currentUser() {
  const synced = ssoActive() ? ssoSyncRecent() : Promise.resolve();
  return synced.then(() => new Promise((resolve) => {
    const stop = onAuthStateChanged(auth, (user) => { stop(); resolve(user); });
  }));
}

export async function signIn(key = "google") {
  if (key === "of8") return signInWithOf8();
  if (key === "passkey") return signInWithCustomToken(auth, await passkeyToken());
  if (isExternal(key)) return goExternal(key, "signin");
  // iPhone・iPad の PWA（ホーム画面のアプリ）では、window.open が開かないので、ポップアップでのログインができない
  //   ページごとログインの画面に移る（リダイレクト）やり方にする。戻ってきたら redirectResult（下）が結果を受け取る
  if (isIosStandalone()) return redirectSignIn(key);
  try {
    return await signInWithPopup(auth, provider(key));
  } catch (err) {
    if (err?.code === "auth/account-exists-with-different-credential") {
      const cred = key === "github" ? GithubAuthProvider.credentialFromError(err) : key === "google" ? GoogleAuthProvider.credentialFromError(err) : OAuthProvider.credentialFromError(err);
      pending = { key, credential: cred };
      const e = new Error("link-needed");
      e.code = "sk/link-needed";
      // どの方法で作ったかは（なりすまし対策で）教えてもらえないので、ほかの方法を全部出す
      e.others = availableLogins().filter((k) => k !== key && !isExternal(k));
      e.email = err.customData?.email || "";
      throw e;
    }
    // ポップアップが開けないところ（アプリの中のブラウザなど）では、ページを移るやり方に切り替える
    if (POPUP_UNAVAILABLE.includes(err?.code)) return redirectSignIn(key);
    throw err;
  }
}
// ポップアップが開けないときのコード（このどれかなら、リダイレクトに切り替える）
const POPUP_UNAVAILABLE = ["auth/popup-blocked", "auth/operation-not-supported-in-this-environment", "auth/web-storage-unsupported"];
// ページごとログインの画面に移る（戻ってきたら、下の redirectResult が受け取る）
//   移った印を残しておき、戻ってきたのにログインしていないときは、ログインのページが案内を出す（iPhone の PWA では、ログインの画面が別に開いて戻らないことがある）
function redirectSignIn(key) {
  try { sessionStorage.setItem("sk_redirect_login", "1"); } catch (e) { /* 残せなくても進む */ }
  return signInWithRedirect(auth, provider(key)).then(() => new Promise(() => {}), (err) => { throw err; });
}
// リダイレクトでログインしたときの結果（ページを開いたときに 1 回だけ読む）。{"user":…} か、失敗したときは {"error":…}、リダイレクトでなければ null
export const redirectResult = getRedirectResult(auth).then((res) => res || null, (error) => ({ error }));
// 上の続き: 前からある方法でログインしたあと、今回の方法をつなぐ（ボタンを押してから呼ぶ。ポップアップが止められないように）
export async function signInAndLinkPending(existingKey) {
  const res = await signInWithPopup(auth, provider(existingKey));
  if (pending?.credential) {
    try { await linkWithCredential(res.user, pending.credential); } finally { pending = null; }
  }
  return res;
}
// ログインの方法を足す・外す（アカウントのページの「サインインとセキュリティ」）。最後の 1 つは外せない
//   LINE・Kakao をつなぐときは、LINE・Kakao の画面に移動する（戻ってきたら externalResult が { mode: "link" }）
//   パスキーは、この端末で作って登録する（ページは移動しない）
export function linkLogin(user, key) {
  if (key === "of8") return linkOf8(user);
  if (key === "passkey") return registerPasskey(user);
  if (isExternal(key)) return goExternal(key, "link", location.href, user);
  return linkWithPopup(user, provider(key));
}
export async function unlinkLogin(user, key) {
  if (loginsOf(user).length <= 1) { const e = new Error("last-login"); e.code = "sk/last-login"; throw e; }
  if (isExternal(key)) {
    await api(`/logins/${key}`, { method: "DELETE", user });
    externalLogins.list = externalLogins.list.filter((l) => l.provider !== key);
    // 0F8 は、この端末の Cookie とデータ鍵も消す
    if (key === "of8") await of8LocalLogout();
    return;
  }
  return unlink(user, LOGIN_PROVIDERS[key].id);
}

// SK's Toolbox のオンライン同期の、この端末の設定（暗号化の鍵を含む）。ログアウトしたら消す
const TOOLBOX_SYNC_KEY = "sk_toolbox_sync";

export async function signOutAccount() {
  // 引き継ぎが有効なサイトか（止める前に確かめる）。ログアウトを始めたら、account のログアウトが終わるまで、引き継ぎの同期は止める
  //   （止めないと、手元のセッションを消した直後に currentUser() などが呼ばれて、まだログイン中の account から入り直してしまう）
  const viaAccount = ssoActive();
  if (viaAccount) ssoPause();
  clearHint();
  try { localStorage.removeItem(SYNC_BASE_KEY); localStorage.removeItem(TOOLBOX_SYNC_KEY); localStorage.removeItem(SSO_FLAG); } catch (e) { /* 同上 */ }
  await signOut(auth);
  // ログイン引き継ぎが有効なサイトでは、account.sk-hub.jp のログインも消してから戻ってくる（そうしないと、次に開いたときに引き継ぎで戻ってしまう）
  if (viaAccount) {
    location.assign(`${SSO_ORIGIN}/?signout=1&next=${encodeURIComponent(location.href)}`);
    return new Promise(() => {});
  }
}

// 大事な操作（アカウントの削除）の前に、もう一度確認する（つないでいる方法で。Google があれば Google）
//   LINE・Kakao・パスキーだけの人は、パスキー（その場で）か LINE・Kakao の画面に移動して確認する（returnTo に戻ってくる。戻ったあとの 4 分間は確認済みとして扱う）
const RECENT_LOGIN_MS = 4 * 60 * 1000;
export async function confirmIdentity(user, returnTo = location.href) {
  if (externalLogins.uid !== user.uid) await loadExternalLogins(user);
  const logins = loginsOf(user);
  const popup = logins.filter((k) => !isExternal(k));
  if (popup.length) return reauthenticateWithPopup(user, provider(popup.includes("google") ? "google" : popup[0]));
  const { authTime } = await user.getIdTokenResult();
  if (Date.now() - new Date(authTime).getTime() < RECENT_LOGIN_MS) return;
  if (!logins.length) { const e = new Error("signed-out"); e.code = "sk/signed-out"; throw e; }
  // パスキーがあれば、ページを移動せずにその場で確かめる（同じアカウントでログインし直す）
  if (logins.includes("passkey")) return signInWithCustomToken(auth, await passkeyToken(user.uid));
  // 0F8 だけ（LINE・Kakao はない）: 0F8 でもう一度ログインして確かめる（ページは移動しない）
  if (logins.includes("of8") && !logins.some((k) => k === "line" || k === "kakao")) return reauthOf8(user);
  return goExternal(logins[0], "reauth", returnTo, user);
}
export const confirmWithGoogle = confirmIdentity; // 前の名前（互換）

export async function deleteLogin(user) {
  // LINE・Kakao とのつながりを先に消す（Firebase のユーザーを消すと、api.sk-hub.jp で本人を確かめられなくなる）
  //   LINE・Kakao をつないでいなければ、api.sk-hub.jp が止まっていても削除できるようにする
  //   Firebase はログインから 5 分を過ぎると削除を断るので、つながりを外す前に確かめる（外したあとで断られると、LINE・Kakao だけの人が入れなくなる）
  const { authTime } = await user.getIdTokenResult();
  if (Date.now() - new Date(authTime).getTime() > RECENT_LOGIN_MS) {
    const e = new Error("requires-recent-login");
    e.code = "auth/requires-recent-login";
    throw e;
  }
  if (availableLogins().some(isExternal)) {
    if (externalLogins.uid !== user.uid) await loadExternalLogins(user);
    const unlinkAll = api("/logins", { method: "DELETE", user });
    if (loginsOf(user).some(isExternal)) await unlinkAll;
    else await unlinkAll.catch(() => {});
  }
  // 0F8 のつながりとトークンは、api.sk-hub.jp が消して 0F8 側でも失効させた。この端末の Cookie とデータ鍵も消す
  await of8LocalLogout();
  await deleteUser(user);
  clearHint();
  try { localStorage.removeItem(SYNC_BASE_KEY); localStorage.removeItem(TOOLBOX_SYNC_KEY); } catch (e) { /* 同上 */ }
}

// ---------- 設定の同期 ----------
// このブラウザの設定（localStorage）とアカウントの settings をそろえる。
//   前回そろえたときの値（SYNC_BASE_KEY）と比べて、変わったほうを正とする（両方変わっていたら、この端末を正とする）。
//   この端末ではじめて同期するときは、アカウントに保存された設定を使う。
export const SYNC_ITEMS = [
  { key: "lang", storage: "sk_lang", label: "表示言語" },
  { key: "malu", storage: "dictionarySettings", label: "MALU の設定" },
  { key: "qrdrop", storage: "qr-drop-settings", label: "QR Drop の設定" }
];
const LANG_CODES = ["ja", "en", "zh-CN", "zh-TW", "ko"];
const SYNC_MAX = 4000;
const SYNC_BASE_KEY = "skhub_sync_base";
export const SYNC_AT_KEY = "skhub_sync_at"; // 最後に同期した時刻（assets/hub/sync-loader.js が間隔をあけるのに使う）

function readLocal(item) {
  let v = null;
  try { v = localStorage.getItem(item.storage); } catch (e) { return null; }
  if (v == null || v === "") return null;
  if (item.key === "lang" && !LANG_CODES.includes(v)) return null;
  if (item.key !== "lang") {
    try { JSON.parse(v); } catch (e) { return null; }
    if (v.length > SYNC_MAX) return null;
  }
  return v;
}

// 戻り値: { pulled: [アカウントから読み込んだ key], pushed: [アカウントに保存した key] }
export async function syncSettings(user, account) {
  let base = {};
  try { base = JSON.parse(localStorage.getItem(SYNC_BASE_KEY) || "{}"); } catch (e) { base = {}; }
  const known = base.uid === user.uid ? (base.values || {}) : {};
  const remote = (account && account.settings) || {};
  const values = {};
  const pulled = [];
  const push = {};

  SYNC_ITEMS.forEach((item) => {
    const local = readLocal(item);
    const r = typeof remote[item.key] === "string" ? remote[item.key] : null;
    const firstTime = !(item.key in known);
    let result = local;
    if (local === r) {
      result = local;
    } else if (r != null && (firstTime || local === known[item.key])) {
      // この端末ではまだ変えていない（または、はじめて同期する）: アカウントの設定を使う
      try { localStorage.setItem(item.storage, r); } catch (e) { /* 保存できなければそのまま */ }
      pulled.push(item.key);
      result = r;
    } else if (local != null) {
      push[item.key] = local;
    }
    values[item.key] = result;
  });

  const pushed = Object.keys(push);
  if (pushed.length) {
    const update = {};
    pushed.forEach((k) => { update[`settings.${k}`] = push[k]; });
    await updateDoc(accountRef(user.uid), update);
  }
  try {
    localStorage.setItem(SYNC_BASE_KEY, JSON.stringify({ uid: user.uid, values }));
    localStorage.setItem(SYNC_AT_KEY, String(Date.now()));
  } catch (e) { /* 同上 */ }
  return { pulled, pushed };
}

// アカウントのページで表示言語を選んだとき: この端末とアカウントの両方に保存する
export async function saveLanguage(user, code) {
  if (!LANG_CODES.includes(code)) return;
  await updateDoc(accountRef(user.uid), { "settings.lang": code });
  try {
    localStorage.setItem("sk_lang", code);
    const base = JSON.parse(localStorage.getItem(SYNC_BASE_KEY) || "{}");
    if (base.uid === user.uid) {
      base.values = { ...(base.values || {}), lang: code };
      localStorage.setItem(SYNC_BASE_KEY, JSON.stringify(base));
    }
  } catch (e) { /* 同上 */ }
}

// 同期で表示言語が変わり、いまのページの言語と違うとき
function languageChanged(result) {
  if (!result.pulled.includes("lang") || !window.SKI18N) return false;
  let lang = "ja";
  try { lang = localStorage.getItem("sk_lang") || "ja"; } catch (e) { /* 日本語のまま */ }
  const allowed = (document.documentElement.getAttribute("data-i18n-langs") || "").split(/\s+/).filter(Boolean);
  if (allowed.length && !allowed.includes(lang)) lang = allowed.includes("en") ? "en" : allowed[0];
  return lang !== window.SKI18N.lang;
}

// ---------- お知らせ ----------
// 未読 = noticesSeenAt より新しい個別のお知らせ（accounts/{UID}/notices）
export async function countUnread(user, account) {
  const seen = account && account.noticesSeenAt;
  const q = seen ? query(noticesOf(user.uid), where("createdAt", ">", seen)) : noticesOf(user.uid);
  const snap = await getCountFromServer(q);
  return snap.data().count;
}

export async function markNoticesSeen(user) {
  await updateDoc(accountRef(user.uid), { noticesSeenAt: serverTimestamp() });
  setUnreadHint(0);
}

// ---------- 利用の記録（アカウント規約 第三条1項(j)） ----------
// このブラウザのタイムゾーン（おおまかな地域）とサポートID（frameworks/check.js の skhub_uuid。新しいものから 5 つまで）と、最後に使った日時。
// 規約の最新の版に同意した人だけ（watchAccount の ready のとき）。変わらなければ 1 日 1 回まで書く。
// 開発者が管理画面（admin.sk-hub.jp/accounts/）で、お問い合わせ・不正利用への対応のために確認する（同 第四条4）
const SEEN_IDS_MAX = 5;
const SUPPORT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
async function recordSeen(user, account) {
  let tz = "";
  try { tz = (Intl.DateTimeFormat().resolvedOptions().timeZone || "").slice(0, 64); } catch (e) { /* 分からなければ空 */ }
  let id = "";
  try { id = localStorage.getItem("skhub_uuid") || ""; } catch (e) { /* 読めなければ入れない */ }
  const prev = account.seen || {};
  const ids = [SUPPORT_ID.test(id) ? id : "", ...(Array.isArray(prev.ids) ? prev.ids : []).filter((x) => x !== id)].filter(Boolean).slice(0, SEEN_IDS_MAX);
  const at = prev.at && typeof prev.at.toMillis === "function" ? prev.at.toMillis() : 0;
  const same = prev.tz === tz && JSON.stringify(prev.ids || []) === JSON.stringify(ids);
  if (same && Date.now() - at < 24 * 60 * 60 * 1000) return;
  await updateDoc(accountRef(user.uid), { seen: { tz, ids, at: serverTimestamp() } });
}

// ---------- アカウントの状態 ----------
// ログイン状態とアカウントの状態を知らせる
//   status: "signed-out"   … ログインしていない
//           "unregistered" … Google でログインしたが、まだアカウントを作っていない（規約に未同意）
//           "outdated"     … アカウント規約が変わり、同意し直す必要がある
//           "ready"        … 使える（このとき設定の同期もする。同期で表示言語が変わったら、ページを開き直す）
//           "error"        … 読み込めなかった（error に理由）
export function watchAccount(callback) {
  let stopped = false, stop = () => { stopped = true; };
  // LINE・Kakao から戻ってきたときは、ログインし終わってから知らせる（一瞬「ログインしていない」と出ないように）
  // ログイン引き継ぎ（account.sk-hub.jp）がある場合は、それも確かめてから。いまログイン中らしい（ヒントがある）ときは待たずに始める
  const sso = ssoActive() ? ssoSync().catch(() => {}) : Promise.resolve();
  const wait = readHint() ? Promise.resolve() : sso;
  // ポップアップが開けないところ（iPhone の PWA）では、ページを移ってログインする。その結果（redirectResult）も、確かめてから知らせる
  //   （結果を受け取る前に「ログインしていない」と出すと、ログインしたのに未ログインの画面が一瞬見えてしまう）
  Promise.all([externalResult.catch(() => {}), wait, redirectResult.catch(() => {})]).then(() => { if (!stopped) stop = watchAuth(callback); });
  if (ssoActive()) {
    // 別のタブでログイン・ログアウトしたあと、このタブに戻ってきたときにそろえる
    document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - ssoLastCheck > 5000) ssoSync().catch(() => {}); });
    // 戻る・進む（ページがそのまま復元される）で戻ってきたとき
    window.addEventListener("pageshow", (event) => { if (event.persisted) ssoSync().catch(() => {}); });
  }
  return () => stop();
}

// ---------- ログイン引き継ぎ（account.sk-hub.jp） ----------
// 設計は /_account-sso-design.md。account.sk-hub.jp が本物のログインを持ち、sk-hub.jp は同じ UID の写し（カスタムトークン）で動く。
//   SSO_ENABLED が true のときだけ動く。sso.sk-hub.jp の POST /exchange（_workers/sso。sk-api とは別の Worker）と、account.sk-hub.jp の /assets/hub/sso.html が要る。
//   確かめられなかったとき（iframe が開けない・api がまだない）は、手元のセッションをそのまま使う（止めない）
import { SSO_ENABLED, SSO_ORIGIN, SSO_RP_ORIGINS, isIosStandalone, isStandalonePwa, ssoActive, ssoAsk, ssoPause } from "/assets/hub/sso-client.js";
// 切り替え（SSO_ENABLED）・許可するサイトの一覧・account.sk-hub.jp への問い合わせ・PWA かの判定は、Firebase を読み込まない assets/hub/sso-client.js にある
export { SSO_ENABLED, SSO_ORIGIN, SSO_RP_ORIGINS, isIosStandalone, isStandalonePwa, ssoActive };
const SSO_API = "https://sso.sk-hub.jp";
const SSO_SIGNOUT = "skhub_signout"; // "1" … 「ログアウト」を押して account に移った（戻ってきたら、手元のセッションも外す）
const SSO_FLAG = "skhub_sso"; // "1" … このブラウザのセッションは、引き継ぎで入ったもの
let ssoLastCheck = 0;

// account.sk-hub.jp に、ログイン中か聞く。{ uid, token }（ログイン中）| null（ログインしていない）| undefined（確かめられなかった）
async function ssoSession() {
  const value = await ssoAsk("session");
  return value && value.uid && value.token ? value : value === null ? null : undefined;
}

// account.sk-hub.jp のログインに、このブラウザのセッションをそろえる
//   ログイン中 → 同じ UID でなければ、api.sk-hub.jp からカスタムトークンをもらって入る（別の UID なら入れ替える）
//   ログインしていない → 引き継ぎで入ったセッションなら、ログアウトする（最初から sk-hub.jp にだけあったセッションは、そのまま）
// 同時に何度も呼ばれても、確認は 1 回（currentUser・watchAccount・別のタブから戻ったとき）。直前（5 秒以内）に済んでいれば、もう一度は聞かない
let ssoInflight = null;
function ssoSync() {
  if (!ssoInflight) ssoInflight = ssoSyncRun().finally(() => { ssoInflight = null; });
  return ssoInflight;
}
function ssoSyncRecent() {
  if (ssoInflight) return ssoInflight.catch(() => {});
  if (Date.now() - ssoLastCheck < 5000) return Promise.resolve();
  return ssoSync().catch(() => {});
}
async function ssoSyncRun() {
  ssoLastCheck = Date.now();
  const session = await ssoSession();
  if (session === undefined) return;
  const current = auth.currentUser;
  // 「ログアウト」を押して account に行った印（assets/i18n.js）。印が付く前から sk-hub.jp にあったセッション（SSO_FLAG なし）も、account のログアウトに従って外す
  let signedOutHere = false;
  try { signedOutHere = localStorage.getItem(SSO_SIGNOUT) === "1"; localStorage.removeItem(SSO_SIGNOUT); } catch (e) { /* 読めなければ今までどおり */ }
  if (session === null) {
    if (current && (signedOutHere || localStorage.getItem(SSO_FLAG) === "1")) {
      clearHint();
      try { localStorage.removeItem(SYNC_BASE_KEY); localStorage.removeItem(TOOLBOX_SYNC_KEY); localStorage.removeItem(SSO_FLAG); } catch (e) { /* 同上 */ }
      await signOut(auth);
    }
    return;
  }
  if (current && current.uid === session.uid) {
    // 前から sk-hub.jp にあった同じ UID のセッションも、これからは account.sk-hub.jp に従う（印を付ける。付けないと、account でログアウトしても外れない）
    try { localStorage.setItem(SSO_FLAG, "1"); } catch (e) { /* 立てられなくても動く */ }
    return;
  }
  // ID トークンを渡して、同じ UID のカスタムトークンをもらう（断られたとき・届かないときは、手元のセッションのまま）
  const reply = await fetch(SSO_API + "/exchange", { method: "POST", headers: { Authorization: `Bearer ${session.token}` } });
  if (!reply.ok) return;
  const res = await reply.json().catch(() => ({}));
  if (!res.token) return;
  if (current) await signOut(auth);
  await signInWithCustomToken(auth, res.token);
  try { localStorage.setItem(SSO_FLAG, "1"); } catch (e) { /* 立てられなくても動く */ }
}
function coded(code, message) { const e = new Error(message); e.code = code; return e; }
// 外部のサイト用: ログイン中のアカウントのカスタムトークンを、sso Worker からもらう（rp は RP_GRANT_ORIGINS のどれか）
export async function requestRpGrant(user, rp, service = "") {
  if (!RP_GRANT_ORIGINS.includes(rp)) throw coded("sk/rp-invalid", "rp");
  const token = await user.getIdToken();
  let reply;
  try { reply = await fetch(SSO_API + "/grant", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(service ? { rp, service } : { rp }) }); }
  catch (e) { throw coded("sk/rp-failed", "network"); }
  const res = await reply.json().catch(() => ({}));
  if (!reply.ok || !res.token) throw coded("sk/rp-failed", res.error || String(reply.status));
  return res.token;
}
// 外部のサイト側（search3958.github.io）で、もらったトークンでログインする
export async function signInWithGrant(token) {
  return signInWithCustomToken(auth, token);
}

function watchAuth(callback) {
  return onAuthStateChanged(auth, async (user) => {
    if (!user) {
      clearHint();
      callback({ status: "signed-out", user: null, account: null });
      return;
    }
    try {
      const snap = await getDoc(accountRef(user.uid));
      if (!snap.exists()) {
        callback({ status: "unregistered", user, account: null });
        return;
      }
      const account = snap.data();
      // 提供していない地域のアカウントは、使えない（ログインしても「この地域ではまだ使えません」と出す）
      if (!regionProvided(account)) {
        clearHint();
        callback({ status: "unavailable", user, account });
        return;
      }
      saveHint(user, account);
      const ready = account.termsVersion === ACCOUNT_TERMS_VERSION;
      if (ready) {
        recordSeen(user, account).catch(() => { /* 書けなくても使える */ });
        const result = await syncSettings(user, account).catch(() => ({ pulled: [], pushed: [] }));
        if (languageChanged(result)) { location.reload(); return; }
        countUnread(user, account).then(setUnreadHint, () => {});
      }
      callback({ status: ready ? "ready" : "outdated", user, account });
    } catch (error) {
      callback({ status: "error", user, account: null, error });
    }
  });
}

// アカウントを使わないページ（トップ・MALU など）で、ときどき裏で行う確認（assets/hub/sync-loader.js から呼ぶ）
//   ログインが切れていたらヘッダーの表示を消す・設定を同期する・未読の数を更新する
//   戻り値: { pulled: [...], languageChanged: true/false } か null（ログインしていない・アカウントが使えない）
export function backgroundSync() {
  return new Promise((resolve) => {
    const stop = onAuthStateChanged(auth, async (user) => {
      stop();
      if (!user) { clearHint(); resolve(null); return; }
      try {
        const snap = await getDoc(accountRef(user.uid));
        if (!snap.exists() || !accountUsable(snap.data())) { clearHint(); resolve(null); return; }
        const account = snap.data();
        saveHint(user, account);
        const result = await syncSettings(user, account);
        countUnread(user, account).then(setUnreadHint, () => {});
        resolve({ pulled: result.pulled, languageChanged: languageChanged(result) });
      } catch (e) {
        resolve(null);
      }
    });
  });
}

// アカウントを作る（規約に同意する）
export async function register(user, region = "") {
  const base = { createdAt: serverTimestamp(), termsVersion: ACCOUNT_TERMS_VERSION, termsAgreedAt: serverTimestamp() };
  if (REGIONS[region]) {
    rememberRegion(region);
    try {
      await setDoc(accountRef(user.uid), { ...base, region });
      saveHint(user, null);
      return;
    } catch (e) {
      // ルールが地域の項目に対応する前でも、アカウントは作れるようにする
      if (!(e && e.code === "permission-denied")) throw e;
    }
  }
  await setDoc(accountRef(user.uid), base);
  saveHint(user, null);
}

// 新しいアカウント規約に同意し直す
export async function agreeLatestTerms(user) {
  await updateDoc(accountRef(user.uid), { termsVersion: ACCOUNT_TERMS_VERSION, termsAgreedAt: serverTimestamp() });
}

// サービスのページから、ログイン・アカウントの作成・サービスの接続を頼むときの URL（終わったら戻ってくる）
//   connect … サービスの key（SERVICES）。アカウントが使えるようになったあと、そのサービスに接続するか確かめる
export function accountPageUrl(next = location.pathname + location.search + location.hash, connect = "") {
  // PWA（ホーム画面のアプリ）のときは、別のホストの account.sk-hub.jp ではなく、同じ sk-hub.jp の /login/ を使う
  //   （iPhone の PWA では、別のホストに移ると Safari のシートが開き、ログインしても PWA に戻らない。assets/hub/sso-client.js の isStandalonePwa）
  const pwa = !ssoActive() && isStandalonePwa();
  // いまの言語のアカウントのページ（assets/i18n.js があれば）
  const base = ssoActive() ? `${SSO_ORIGIN}/` : pwa ? "/login/" : window.SKI18N ? window.SKI18N.path("/account/") : "/account/";
  // account.sk-hub.jp から戻ってくるので、戻り先は絶対 URL にする
  const back = ssoActive() && next.startsWith("/") ? location.origin + next : next;
  return `${base}?${connect ? `connect=${encodeURIComponent(connect)}&` : ""}next=${encodeURIComponent(back)}`;
}

// ?next= で受け取った戻り先。このサイトの中のページだけ許可する
//   ログイン引き継ぎ（SSO_RP_ORIGINS）の、許可したサイトの絶対 URL（https://sk-hub.jp/…）も通す。許可リストとの完全一致だけ（部分一致・ワイルドカードは使わない）
export function safeNext(raw) {
  if (!raw) return "";
  if (raw.startsWith("/")) return raw.startsWith("//") || raw.startsWith("/\\") ? "" : raw;
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" && SSO_RP_ORIGINS.includes(u.origin) && u.username === "" && u.password === "") return u.href;
  } catch (e) { /* 絶対 URL ではない */ }
  return "";
}
