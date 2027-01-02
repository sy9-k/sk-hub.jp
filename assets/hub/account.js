// SK Hub Systems アカウント（ログインは Google・GitHub・Microsoft・LINE・Kakao・パスキー・SK Hub ID。GitHub は GITHUB_LOGIN、Microsoft は MICROSOFT_LOGIN、
// LINE は LINE_LOGIN、Kakao は KAKAO_LOGIN、パスキーは PASSKEY_LOGIN が true のときだけ出す）
// SK Hub ID（メール＋パスワード）は Firebase Authentication の別アプリ（"hub-id"）で扱う。設計は /_sk-hub-id-design.md
//   （0F8 アカウントでのログインは 2026-12-20 に切り離した。Search3958 とのシステム連携は 2026-12-31 に退役した）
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
  EmailAuthProvider, GithubAuthProvider, GoogleAuthProvider, OAuthProvider, createUserWithEmailAndPassword, deleteUser, getAuth, getRedirectResult, linkWithCredential, linkWithPopup,
  onAuthStateChanged, reauthenticateWithCredential, reauthenticateWithPopup, reload, sendEmailVerification, sendPasswordResetEmail, signInWithCustomToken, signInWithEmailAndPassword,
  signInWithPopup, signInWithRedirect, signOut, unlink, updatePassword, updateProfile, verifyBeforeUpdateEmail
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection, deleteField, doc, getCountFromServer, getDoc, getFirestore, query, serverTimestamp, setDoc, updateDoc, where
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
// 管理コンソールと同じ設定を使う（同じ設定なら initializeApp は同じアプリを返す）
import { firebaseConfig } from "/y-filter/firebase-config.js";
// Artichoke Account（Artichoke Development Group の共通アカウント）への接続。SK 系列アダプタ https://artichoke.sk-hub.jp を呼ぶ
import {
  artichokeRequest, clearArtichokeConnection, parseArtichokeResult, readArtichokeConnection, saveArtichokeConnection
} from "./artichoke-core.js";
// Artichoke Account の Cookie SSO のログアウト同期（端末の Artichoke 認証情報を消し、中央の SSO セッションも裏で失効させる）
import { artichokeSignOut } from "./artichoke-sso.js";
// Phase 5-B: data.sk-hub.jp の API と auth.sk-hub.jp のセッション（DATA_API_ENABLED が true のときだけ使う。OFF のあいだは Firebase のまま）
//   auth: true の呼び出しは、新 Auth のアクセストークン（あれば）→ Firebase の ID トークンの順で自動でトークンを付ける（data-api.js）
import { setFirebaseTokenProvider, authLogout, dataRequest, DATA_API_ENABLED, APPS_DATA_API_ENABLED } from "./data-api.js";
// Phase 6 PR 6-13-B: AUTH_CLIENT_V2（auth-client.js・既定 false）が true のときのセッションの源。
//   新しい認証基盤（auth.sk-hub.jp）の GET /session/me・メモリのアクセストークン（accessToken）・POST /session/logout を使う。
//   false のあいだは下の関数のどこも isAuthClientV2() の分岐に入らず、Firebase Authentication の経路をそのまま通る。
//   ログアウトは data-api.js の authLogout（V2 のときは auth-client.js の logout() に任せる）を通る
// Phase 6 PR 6-14（A案・併用移行）: V2 のときは Google / GitHub の OAuth と SK Hub ID（メール＋パスワード）を新 Auth へ。
//   LINE / Kakao / パスキーは Firebase（api.sk-hub.jp のカスタムトークン等）のまま残し、セッションは新 Auth → Firebase の順で見る
import {
  isAuthClientV2, me as authClientMe, accessToken as authClientToken,
  redirectToOAuth as authClientRedirectOAuth, redirectToOAuthLink as authClientRedirectOAuthLink, signInWithPassword as authClientSignInWithPassword,
  signUp as authClientSignUp, resendVerification as authClientResendVerification,
  requestPasswordReset as authClientRequestPasswordReset, confirmPasswordReset as authClientConfirmPasswordReset,
  changePassword as authClientChangePassword, requestEmailChange as authClientRequestEmailChange, confirmEmailChange as authClientConfirmEmailChange,
  listMethods as authClientListMethods, unlinkMethod as authClientUnlinkMethod, deleteAccount as authClientDeleteAccount,
  // Phase 6 PR 6-12-D: パスキー（WebAuthn）と LIFF を新 Auth へ（AUTH_CLIENT_V2 = true のときだけ使う）
  passkeyLoginOptions as authClientPasskeyLoginOptions, verifyPasskeyLogin as authClientVerifyPasskeyLogin,
  passkeyRegisterOptions as authClientPasskeyRegisterOptions, verifyPasskeyRegistration as authClientVerifyPasskeyRegistration,
  listPasskeys as authClientListPasskeys, deletePasskey as authClientDeletePasskey,
  signInWithLiff as authClientSignInWithLiff
} from "./auth-client.js";
import { sessionUserFromMe, usesNewAuthLogin, hubIdCodeFromAuthError, needsLegacyHubIdFallback, signOutRelayTarget, isSignOutRelayArrival } from "./account-session.js";

export const ACCOUNT_NAME = "SK Hub Account";
// アカウント規約（/policies/docs/sk-hub-account.txt）の版。変えると、次に使うときに同意し直してもらう
export const ACCOUNT_TERMS_VERSION = "2026-10-14";

export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
// Phase 5-B: data-api.js が「いまログインしている Firebase の ID トークン」を取り出せるようにする（新 Auth のセッションが無いときの交換・dual verify 用）
setFirebaseTokenProvider(async () => (auth.currentUser ? { token: await auth.currentUser.getIdToken(), uid: auth.currentUser.uid } : ""));

// Artichoke Account の Cookie SSO ブリッジ（assets/hub/artichoke-sso.js）が受け取ったカスタムトークンで SK にログインする
export function signInWithSkCustomToken(token) {
  return signInWithCustomToken(auth, token);
}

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
  const next = {
    name: String(profile.name || "").trim().slice(0, PROFILE_NAME_MAX),
    avatar: profile.avatar === "letter" ? "letter" : "google",
    color: PROFILE_COLORS[profile.color] ? profile.color : "blue"
  };
  if (DATA_API_ENABLED) {
    await dataRequest("/me/account", { method: "PATCH", auth: true, body: { profile: next } });
    return;
  }
  await updateDoc(accountRef(user.uid), { profile: next });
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
  if (DATA_API_ENABLED) {
    try {
      await dataRequest("/me/account", { method: "PATCH", auth: true, body: { region } });
      return true;
    } catch (e) {
      if (e && e.code === "sk/data-invalid-region") return false;
      throw e;
    }
  }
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
  toolbox: { name: "SK's Toolbox", url: "/toolbox/", icon: "/toolbox/icon-192.png", terms: "/policies/#sk-terms" },
  // SK Study のデータ: 参加しているクラスの一覧 accounts/{UID}/studyClasses/{cid}。クラス・課題・提出は studyClasses/{cid}/…（study/cloud.js）
  study: { name: "SK Study", url: "/study/", icon: "/study/icon.svg", terms: "/policies/#sk-terms" },
  // 2026-12-30: Search3958 の3アプリ（SaeTab 7・ZhiSight 統計・Zhibox 要約）は、向こうのログインが 0F8 に戻って SK Hub での接続が使われなくなったので、
  //   アカウント画面のカードと合わせて SERVICES から外した（Firestore の既存の接続の記録は残っている。画面と数に出ないだけ）。
  // 2026-12-31: Search3958 とのシステム連携は退役（外部サイトへログインを渡す仕組みと、Search3958 用のモジュールを削除）。
  // Artichoke Development Group（SK と Sentaro の共同開発組織）の共通アカウント。SK 系列アダプタ（artichoke.sk-hub.jp）の
  //   /v1/shadow/from-firebase に Firebase ID トークンを送り、SK Hub Account から作った Artichoke 用の ID の裏アカウントを用意する。
  //   local: true … Firestore の accounts/{UID}.services には書かない（ルールの services は決められたサービスだけ）。
  //   接続の印はこの端末の localStorage（skhub_artichoke）に保存し、ログアウトで消す。
  artichoke: { name: "Artichoke Account", url: "https://artichoke-d-g.github.io/", icon: "/assets/artichoke/artichoke-logo.svg", terms: "/policies/#sk-terms", local: true }
};

export function isConnected(account, key, uid = "") {
  // Artichoke Account はサーバー側（SK 系列アダプタの D1）に裏アカウントがあり、接続の印はこの端末に保存している
  if (SERVICES[key] && SERVICES[key].local) return !!artichokeConnection(uid);
  return !!(account && account.services && account.services[key]);
}

// Artichoke Account に接続したか（この端末の localStorage。uid を渡すと別のアカウントの印は null）
export function artichokeConnection(uid = "") {
  try { return readArtichokeConnection(localStorage, uid); } catch (e) { return null; }
}

// Artichoke Account に接続する: アダプタの /v1/shadow/from-firebase に Firebase ID トークンを送る。
//   成功すると { shadowId, created, connectedAt } を返し、この端末に印を保存する。
export async function connectArtichoke(user) {
  if (!user || typeof user.getIdToken !== "function") {
    const e = new Error("signed-out"); e.code = "sk/signed-out"; throw e;
  }
  const idToken = await user.getIdToken();
  const { url, init } = artichokeRequest(idToken);
  let res;
  try {
    res = await fetch(url, init);
  } catch (e) {
    const error = new Error("artichoke unreachable"); error.code = "sk/artichoke-unavailable"; throw error;
  }
  let body = null;
  try { body = await res.json(); } catch (e) { /* JSON でない応答 */ }
  const result = parseArtichokeResult(res.status, body, Date.now());
  const state = { ...result, uid: user.uid };
  try { saveArtichokeConnection(localStorage, state); } catch (e) { /* 保存できなくても動く */ }
  return state;
}

export async function connectService(user, key) {
  if (!SERVICES[key]) return null;
  if (SERVICES[key].local) return await connectArtichoke(user);
  if (DATA_API_ENABLED) {
    await dataRequest("/me/account", { method: "PATCH", auth: true, body: { connect: [key] } });
    return null;
  }
  await updateDoc(accountRef(user.uid), { [`services.${key}`]: { connectedAt: serverTimestamp() } });
  return null;
}

export async function disconnectService(user, key) {
  if (!SERVICES[key]) return;
  if (SERVICES[key].local) { clearArtichokeConnection(localStorage); return; }
  if (DATA_API_ENABLED) {
    await dataRequest("/me/account", { method: "PATCH", auth: true, body: { disconnect: [key] } });
    return;
  }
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
// 0F8 アカウント（Search3958）でのログインは 2026-12-20 に切り離した（OF8_LOGIN・LOGIN_PROVIDERS.of8・OF8 SDK の読み込みは削除）。
//   すでに 0F8 だけでログインしている人のセッション（カスタムトークン skLogin: of8）は、Firestore ルール側で止めるまでそのまま使える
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
  passkey: { id: "passkey", name: "パスキー", security: "", external: true, passkey: true }
};
const LOGIN_FLAGS = { github: GITHUB_LOGIN, microsoft: MICROSOFT_LOGIN, line: LINE_LOGIN, kakao: KAKAO_LOGIN, passkey: PASSKEY_LOGIN };
// パスキーは、ブラウザが対応しているときだけ
const passkeySupported = () => typeof window !== "undefined" && !!window.PublicKeyCredential && !!navigator.credentials;
// LINE の中のブラウザ（ミニアプリ・トークで開いたリンク）では、LINE だけ（Google などのログインの画面は LINE の中では開けない）
export const inLineApp = () => typeof navigator !== "undefined" && /\bLine\/\d/.test(navigator.userAgent);
// 地域のサイト（kr.sk-hub.jp など）では、api.sk-hub.jp（sk-api）を呼べる場所に入っていないので、Firebase だけで済むログイン（Google・GitHub）に絞る。
//   LINE・Kakao・パスキー・SK Hub ID は、sk-api が地域のサイトを許したら、ここの REGIONAL_LOGINS に足す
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
  // Phase 6 PR 6-12-D: 新 Auth（V2）では auth.sk-hub.jp の /auth/line/liff でセッションを張る（自動でアカウントは作らない）
  if (isAuthClientV2()) {
    try {
      await authClientSignInWithLiff(accessToken);
    } catch (err) {
      const e = new Error((err && err.message) || "liff");
      e.code = err && err.code === "sk/auth-not-linked" ? "sk/not-linked" : (err && err.code) || "sk/passkey-failed";
      throw e;
    }
    return { user: await newAuthCurrentUser(), isNew: false };
  }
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

// ---------- SK Hub ID（メール＋パスワード。Firebase Authentication） ----------
// 設計: /_sk-hub-id-design.md。SK Hub ID は SK Hub Account とは別の Firebase Authentication ユーザー（identity_uid）。
//   ・SK Hub ID の入力とセッションは、別の Firebase アプリ（名前 "hub-id"）で扱う。SK Hub Account のセッション（auth）と混ざらない
//   ・ログイン → Firebase が ID トークン（sign_in_provider: password）→ broker（POST /exchange）→ sk_uid のカスタムトークン → signInWithCustomToken(auth, token)
//   ・broker はまだデプロイしていない（仮の URL。決まったら HUB_ID_API の1か所を変える）。届かないときは sk/hub-id-unavailable を返す
//   ・Firestore のルールは sign_in_provider == "password" を直接は通さない（isAdmin() は google/github/microsoft・custom の line/kakao/passkey・sso だけ）。
//     そのため SK Hub ID のセッションのままでは accounts/{uid} を読めない。broker が sso: true, hub_id: true のカスタムトークンを出して通す
export const HUB_ID_API = "https://hub-id.sk-hub.jp";
export const HUB_ID_PASSWORD_MIN = 8;
export const HUB_ID_PASSWORD_MAX = 128;
let hubIdApp = null;
// SK Hub ID 用の Firebase アプリ（名前 "hub-id"）。ログインの状態は SK Hub Account（デフォルトのアプリ）とは別に保存される
export function hubIdAuth() {
  hubIdApp = hubIdApp || getApps().find((a) => a.name === "hub-id") || initializeApp(firebaseConfig, "hub-id");
  return getAuth(hubIdApp);
}
// SK Hub ID のログイン・作成の状態（id-page.js が使う）
export function watchHubId(callback) { return onAuthStateChanged(hubIdAuth(), callback); }
// メインのログイン（SK Hub Account）の状態を見る
//   AUTH_CLIENT_V2 が true（併用移行）のときは、まず新 Auth の GET /session/me を 1 回確かめ、
//   新 Auth のセッションが無ければ Firebase の onAuthStateChanged に任せる（LINE・Kakao・パスキー・切り替え前のセッション）
//   （新 Auth には状態変化の通知が無いので、新 Auth でログイン・ログアウトしたあとは呼ぶ側がもう一度呼ぶか、画面を開き直す）
export function watchMainAuth(callback) {
  if (isAuthClientV2()) {
    let stopped = false, unsub = null;
    newAuthCurrentUser().then((user) => {
      if (stopped) return;
      if (user) { callback(user); return; }
      if (stopped) return;
      unsub = onAuthStateChanged(auth, callback);
    });
    return () => { stopped = true; if (typeof unsub === "function") unsub(); };
  }
  return onAuthStateChanged(auth, callback);
}
// パスワードの条件（_workers/hub-id/src/identity-core.js の passwordPolicyProblem と同じ: 8〜128 文字・メールアドレスと同じにしない）
export function hubIdPasswordProblem(password, email = "") {
  if (typeof password !== "string" || password.length === 0) return "required";
  if (password.length < HUB_ID_PASSWORD_MIN) return "too-short";
  if (password.length > HUB_ID_PASSWORD_MAX) return "too-long";
  if (email && String(password).trim().toLowerCase() === String(email).trim().toLowerCase()) return "same-as-email";
  return "";
}
export function normalizeHubIdEmail(email) { return String(email || "").trim().toLowerCase(); }
// Firebase Authentication のエラーを、画面で分かるコード（sk/hub-id-…）にそろえる
function hubIdError(err, context = "signin") {
  const raw = err && err.code ? String(err.code) : "";
  const map = {
    "auth/invalid-credential": "sk/hub-id-invalid", "auth/wrong-password": "sk/hub-id-invalid", "auth/user-not-found": "sk/hub-id-invalid",
    "auth/invalid-login-credentials": "sk/hub-id-invalid", "auth/invalid-email": "sk/hub-id-email-invalid", "auth/missing-email": "sk/hub-id-email-required",
    "auth/user-disabled": "sk/hub-id-disabled", "auth/too-many-requests": "sk/hub-id-too-many", "auth/operation-not-allowed": "sk/hub-id-not-enabled",
    "auth/email-already-in-use": "sk/hub-id-email-in-use", "auth/weak-password": "sk/hub-id-weak-password", "auth/requires-recent-login": "auth/requires-recent-login",
    "auth/credential-already-in-use": "sk/hub-id-link-email-in-use", "auth/provider-already-linked": "sk/hub-id-link-already",
    "auth/network-request-failed": "auth/network-request-failed"
  };
  let code = raw ? map[raw] || (raw.startsWith("auth/") ? raw : "sk/hub-id-failed") : "sk/hub-id-failed";
  if (raw === "auth/operation-not-allowed" && context === "reset") code = "sk/hub-id-not-enabled";
  // パスワードの追加（linkWithCredential）でメールアドレスが使われていたときは、新規作成とは別の案内にする
  if (raw === "auth/email-already-in-use" && context === "link") code = "sk/hub-id-link-email-in-use";
  const e = new Error(err?.message || raw || "hub-id");
  e.code = code;
  e.originalCode = raw;
  return e;
}
function hubIdCoded(code, message) { const e = new Error(message || code); e.code = code; return e; }
// SK Hub ID（メール＋パスワード）でログインする
//   戻り値: { destination: "account" }（連携済み。SK Hub Account のセッションに切り替わった）
//           { destination: "hub-id", reason }（未連携。SK Hub ID のセッションのまま。SK Hub ID の画面へ）
export async function signInWithHubId(email, password) {
  const mail = normalizeHubIdEmail(email);
  if (!mail) throw hubIdCoded("sk/hub-id-email-required", "email-required");
  if (!password) throw hubIdCoded("sk/hub-id-password-required", "password-required");
  // Phase 6 PR 6-14: 併用移行（V2）では新 Auth の POST /auth/password/login で照合する（D1 に無ければ Firebase から lazy migration）
  //   未連携（403 not-linked）のときだけ、下の従来の hub-id（Firebase）の経路に戻して /account/id/ の案内へ進める
  if (isAuthClientV2()) {
    try {
      await authClientSignInWithPassword(mail, password);
      return { destination: "account", viaNewAuth: true };
    } catch (err) {
      if (!needsLegacyHubIdFallback(err)) throw hubIdCoded(hubIdCodeFromAuthError(err), "auth-password-login");
    }
  }
  const idAuth = hubIdAuth();
  let cred;
  try {
    cred = await signInWithEmailAndPassword(idAuth, mail, password);
  } catch (err) {
    throw hubIdError(err, "signin");
  }
  const user = cred.user;
  try { await user.reload(); } catch (e) { /* 確かめられなければ、いまの値のまま */ }
  if (!user.emailVerified) {
    // 確認メールのリンクをまだ開いていない。セッションは残さず、理由を返す（ログイン画面で確認メールの案内を出す）
    await signOut(idAuth).catch(() => {});
    throw hubIdCoded("sk/hub-id-unverified", "email-unverified");
  }
  let reply;
  try {
    reply = await fetch(HUB_ID_API + "/exchange", { method: "POST", headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
  } catch (err) {
    await signOut(idAuth).catch(() => {});
    throw hubIdCoded("sk/hub-id-unavailable", "broker-unreachable");
  }
  const data = await reply.json().catch(() => ({}));
  if (!reply.ok) {
    await signOut(idAuth).catch(() => {});
    if (reply.status === 404 || reply.status === 405 || reply.status === 503) throw hubIdCoded("sk/hub-id-unavailable", `broker-${reply.status}`);
    const code = data && data.error ? "sk/hub-id-" + String(data.error) : "sk/hub-id-failed";
    throw hubIdCoded(code, (data && data.error) || `exchange-${reply.status}`);
  }
  if (data.token) {
    // 連携済み: SK Hub ID のセッションは残さず、SK Hub Account（sk_uid）のセッションに切り替える
    await signOut(idAuth).catch(() => {});
    await signInWithCustomToken(auth, data.token);
    return { destination: "account" };
  }
  if (data.destination === "hub-id") {
    return { destination: "hub-id", reason: String(data.reason || "") };
  }
  await signOut(idAuth).catch(() => {});
  throw hubIdCoded("sk/hub-id-failed", "exchange");
}
// SK Hub ID 単体（メール＋パスワード）で新しい SK Hub Account を作り、そのまま SK Hub Account のセッションに切り替える（broker POST /create-account）
//   戻り値: { destination: "account" }（SK Hub Account のセッションに切り替わった。規約への同意と accounts/{sk_uid} の作成は /account/ で続ける）
//   同じメールアドレスの別の SK Hub Account があるときは作らずに sk/hub-id-link-needed（既存の方法でログインして連携してもらう）
export async function createAccountWithHubId() {
  const idAuth = hubIdAuth();
  const user = idAuth.currentUser;
  if (!user) throw hubIdCoded("sk/hub-id-no-session", "no-session");
  try { await reload(user); } catch (e) { /* 確かめられなければ、いまの値のまま */ }
  if (!user.emailVerified) throw hubIdCoded("sk/hub-id-unverified", "email-unverified");
  let reply;
  try {
    reply = await fetch(HUB_ID_API + "/create-account", { method: "POST", headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
  } catch (err) {
    throw hubIdCoded("sk/hub-id-unavailable", "broker-unreachable");
  }
  const data = await reply.json().catch(() => ({}));
  if (!reply.ok) {
    if (reply.status === 429) throw hubIdCoded("sk/hub-id-too-many", "rate-limited");
    if (reply.status === 404 || reply.status === 405 || reply.status === 503) throw hubIdCoded("sk/hub-id-unavailable", `broker-${reply.status}`);
    if (reply.status === 401) throw hubIdCoded("sk/hub-id-no-session", "invalid-token");
    const raw = data && data.error ? String(data.error) : "";
    if (raw === "link-needed") throw hubIdCoded("sk/hub-id-link-needed", "link-needed");
    if (raw === "disabled") throw hubIdCoded("sk/hub-id-disabled", "disabled");
    if (raw === "relink") throw hubIdCoded("sk/hub-id-relink", "relink");
    throw hubIdCoded(raw ? "sk/hub-id-" + raw : "sk/hub-id-failed", raw || `create-account-${reply.status}`);
  }
  if (!data.token) throw hubIdCoded("sk/hub-id-failed", "create-account");
  // /exchange で連携済みのときと同じく、SK Hub ID のセッションは残さず SK Hub Account（sk_uid）のセッションに切り替える
  await signOut(idAuth).catch(() => {});
  try {
    await signInWithCustomToken(auth, data.token);
  } catch (err) {
    throw hubIdError(err, "create-account");
  }
  return { destination: "account" };
}
// パスワード再設定のメールを送る（Firebase Authentication。ログインしていなくてもメールアドレスだけで送れる）
//   Phase 6 PR 6-14: 併用移行（V2）では新 Auth の POST /auth/password/reset/request へ
export async function sendHubIdPasswordReset(email, idAuth = null) {
  const mail = normalizeHubIdEmail(email);
  if (!mail) throw hubIdCoded("sk/hub-id-email-required", "email-required");
  if (isAuthClientV2()) {
    try {
      await authClientRequestPasswordReset(mail);
      return { ok: true, viaNewAuth: true };
    } catch (err) {
      throw hubIdCoded(hubIdCodeFromAuthError(err), "reset");
    }
  }
  try {
    await sendPasswordResetEmail(idAuth || hubIdAuth(), mail);
  } catch (err) {
    throw hubIdError(err, "reset");
  }
}
// Phase 6 PR 6-14: 再設定メールのリンク（/account/id/reset/?token=…）から、新しいパスワードを決める（新 Auth の POST /auth/password/reset/confirm）
export async function confirmHubIdPasswordReset(token, newPassword) {
  try {
    await authClientConfirmPasswordReset(token, newPassword);
    return { ok: true, viaNewAuth: true };
  } catch (err) {
    throw hubIdCoded(hubIdCodeFromAuthError(err), "reset-confirm");
  }
}
// SK Hub ID を新しく作る（メール＋パスワード）。確認メールを送るところまで
//   Phase 6 PR 6-14: 併用移行（V2）では新 Auth の POST /auth/password/signup へ（メールが既にあっても 200 を返すので、画面は同じ「確認メールを送りました」を出す）
export async function createHubId(email, password) {
  const mail = normalizeHubIdEmail(email);
  if (!mail) throw hubIdCoded("sk/hub-id-email-required", "email-required");
  const problem = hubIdPasswordProblem(password, mail);
  if (problem) throw hubIdCoded(problem === "same-as-email" ? "sk/hub-id-password-same-as-email" : problem === "too-long" ? "sk/hub-id-password-too-long" : "sk/hub-id-weak-password", problem);
  if (isAuthClientV2()) {
    try {
      await authClientSignUp(mail, password);
    } catch (err) {
      throw hubIdCoded(hubIdCodeFromAuthError(err), "signup");
    }
    return { email: mail, emailVerified: false, viaNewAuth: true };
  }
  const idAuth = hubIdAuth();
  let cred;
  try {
    cred = await createUserWithEmailAndPassword(idAuth, mail, password);
  } catch (err) {
    throw hubIdError(err, "signup");
  }
  try {
    await sendEmailVerification(cred.user);
  } catch (err) {
    throw hubIdError(err, "verify");
  }
  return cred.user;
}
// 確認メールをもう一度送る（1 分に 1 回ほど。Firebase 側の制限に従う）
//   Phase 6 PR 6-14: 併用移行（V2）ではメールアドレス（文字列か user.email）を new Auth の POST /auth/email/resend へ
export async function resendHubIdVerification(user) {
  //   Phase 6 PR 6-14: 新 Auth のサインアップ（メールアドレスの文字列で渡す）は新 Auth の POST /auth/email/resend へ。
  //   従来の hub-id（Firebase）の user オブジェクトのときは、そのまま Firebase の sendEmailVerification（移行前の未確認の人を締め出さない）
  if (isAuthClientV2() && typeof user === "string") {
    const mail = normalizeHubIdEmail(user);
    if (!mail) throw hubIdCoded("sk/hub-id-email-required", "email-required");
    try {
      await authClientResendVerification(mail);
      return { ok: true, viaNewAuth: true };
    } catch (err) {
      throw hubIdCoded(hubIdCodeFromAuthError(err), "verify");
    }
  }
  try {
    await sendEmailVerification(user);
  } catch (err) {
    throw hubIdError(err, "verify");
  }
}
// SK Hub ID のセッションからサインアウトする（SK Hub Account のセッションには触らない）
export async function signOutHubId() {
  await signOut(hubIdAuth()).catch(() => {});
}
// SK Hub ID のセッションだけを作る（broker は呼ばない。SK Hub ID の設定画面で、linked の人がメール・パスワードを変えるときにもう一度確認する用）
export async function signInHubIdSession(email, password) {
  try {
    const cred = await signInWithEmailAndPassword(hubIdAuth(), normalizeHubIdEmail(email), password);
    return cred.user;
  } catch (err) {
    throw hubIdError(err, "signin");
  }
}
// ログイン中の SK Hub ID（別アプリ）のユーザーを取り直す（メール確認の状態を見直す）
export async function refreshHubIdUser(user) {
  if (!user) return null;
  try { await reload(user); } catch (e) { /* 取り直せなければそのまま */ }
  return user;
}
// そのユーザーに、メール＋パスワード（password プロバイダ）が設定されているか
//   Google などで作った既存の SK Hub Account には無い（providerData に password が入らない）。SK Hub ID で作ったユーザーにはある
export function hasPasswordProvider(user) {
  return (user?.providerData || []).some((p) => p.providerId === "password");
}
// SK Hub Account に、あとから SK Hub ID のパスワード（メール＋パスワード）を追加する（同じ uid に password プロバイダをつなぐ）
//   Google などで作った既存の SK Hub Account にはパスワードが無いので、SK Hub ID でもログインできるように足せるようにする。
//   同じ Firebase プロジェクトなので、そのメールアドレスがすでにほかのアカウントで使われていると auth/email-already-in-use などで断られる
export async function setHubIdPassword(user, email, newPassword) {
  if (!user) throw hubIdCoded("sk/hub-id-no-session", "no-session");
  const mail = normalizeHubIdEmail(email || user.email || "");
  if (!mail) throw hubIdCoded("sk/hub-id-email-required", "email-required");
  const problem = hubIdPasswordProblem(newPassword, mail);
  if (problem) throw hubIdCoded(problem === "same-as-email" ? "sk/hub-id-password-same-as-email" : problem === "too-long" ? "sk/hub-id-password-too-long" : "sk/hub-id-weak-password", problem);
  try {
    await linkWithCredential(user, EmailAuthProvider.credential(mail, newPassword));
  } catch (err) {
    throw hubIdError(err, "link");
  }
  try { await reload(user); } catch (e) { /* 取り直せなければそのまま */ }
  return user;
}
// パスワードを変える（いまのパスワードで本人を確認してから）
//   Phase 6 PR 6-14: 併用移行（V2）の新しいセッションの人は、新 Auth の POST /auth/password/change へ
export async function changeHubIdPassword(user, currentPassword, newPassword) {
  const mail = normalizeHubIdEmail(user && user.email);
  const problem = hubIdPasswordProblem(newPassword, mail);
  if (problem) throw hubIdCoded(problem === "same-as-email" ? "sk/hub-id-password-same-as-email" : problem === "too-long" ? "sk/hub-id-password-too-long" : "sk/hub-id-weak-password", problem);
  if (isAuthClientV2() && user && user.isNewAuthSession) {
    try {
      await authClientChangePassword({ currentPassword, newPassword });
      return { ok: true, viaNewAuth: true };
    } catch (err) {
      throw hubIdCoded(hubIdCodeFromAuthError(err), "change");
    }
  }
  try {
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(mail, currentPassword));
    await updatePassword(user, newPassword);
  } catch (err) {
    throw hubIdError(err, "change");
  }
}
// メールアドレスを変える（新しいアドレスに確認メールを送り、確認できてから変わる: verifyBeforeUpdateEmail）
//   Phase 6 PR 6-14: 併用移行（V2）の新しいセッションの人は、新 Auth の POST /auth/email/change/request へ（いまのパスワードか最近の再認証が要る）
export async function changeHubIdEmail(user, newEmail, currentPassword = "") {
  const mail = normalizeHubIdEmail(newEmail);
  if (!mail) throw hubIdCoded("sk/hub-id-email-required", "email-required");
  if (isAuthClientV2() && user && user.isNewAuthSession) {
    try {
      await authClientRequestEmailChange({ newEmail: mail, currentPassword });
      return { ok: true, viaNewAuth: true };
    } catch (err) {
      throw hubIdCoded(hubIdCodeFromAuthError(err), "email");
    }
  }
  try {
    await verifyBeforeUpdateEmail(user, mail);
  } catch (err) {
    throw hubIdError(err, "email");
  }
}
// Phase 6 PR 6-14: メール変更の確認リンク（/account/id/settings/?change_email_token=…）を受けて、新 Auth の POST /auth/email/change/confirm を呼ぶ
export async function confirmHubIdEmailChange(token) {
  try {
    await authClientConfirmEmailChange(token);
    return { ok: true, viaNewAuth: true };
  } catch (err) {
    throw hubIdCoded(hubIdCodeFromAuthError(err), "email-confirm");
  }
}
// Phase 6 PR 6-14: 新 Auth のセッションで、つないでいるログイン手段を調べる（password / google / github）。失敗したら null
export async function newAuthMethods() {
  if (!isAuthClientV2()) return null;
  try { return await authClientListMethods(); } catch (err) { return null; }
}

// 新 Auth のセッションで、登録しているパスキーの一覧（V2 のときだけ）。読めなければ null
export async function newAuthPasskeys() {
  if (!isAuthClientV2()) return null;
  try { return await authClientListPasskeys(); } catch (err) { return null; }
}

// 新 Auth のセッションで、登録したパスキーを 1 つ外す（DELETE /passkey/:pid・最近の再認証が要る）
export async function removePasskey(user, pid) {
  if (!(isAuthClientV2() && user && user.isNewAuthSession)) {
    throw hubIdCoded("sk/hub-id-link-unavailable", "passkey-unavailable");
  }
  try {
    return await authClientDeletePasskey(pid);
  } catch (err) {
    // もう登録されていないパスキーは、専用の知らせにする
    if (err && err.code === "sk/auth-not-found") throw hubIdCoded("sk/passkey-not-found", "passkey-not-found");
    throw hubIdCoded(hubIdCodeFromAuthError(err), "unlink-passkey");
  }
}
// SK Hub ID を削除する（Firebase Authentication のユーザー。SK Hub Account のデータは消えない）
//   Phase 6 PR 6-14: 併用移行（V2）の新しいセッションの人は、新 Auth の DELETE /auth/account を呼ぶ（Auth D1 のデータだけ。SK Hub Account の本体は別）
export async function deleteHubId(user) {
  if (isAuthClientV2() && user && user.isNewAuthSession) {
    try {
      await authClientDeleteAccount();
      return { ok: true, viaNewAuth: true };
    } catch (err) {
      throw hubIdCoded(hubIdCodeFromAuthError(err), "delete");
    }
  }
  try {
    await deleteUser(user);
  } catch (err) {
    throw hubIdError(err, "delete");
  }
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

// Phase 6 PR 6-12-D: 新 Auth（V2）のパスキー。AuthApiError → 画面（account-page.js の errText）が知っているコードに直す
function passkeyAuthError(err) {
  const code = err && err.code;
  const e = new Error((err && err.message) || "passkey");
  e.status = err && err.status;
  if (code === "sk/auth-unknown-passkey") e.code = "sk/unknown-passkey";
  else if (code === "sk/auth-in-use") e.code = "sk/passkey-exists";
  else if (code === "sk/auth-disabled") e.code = "sk/hub-id-disabled";
  else if (code === "sk/auth-not-linked") e.code = "sk/hub-id-not-linked";
  else if (code === "sk/auth-mismatch") e.code = "sk/passkey-failed";
  else if (code === "sk/auth-invalid-signature" || code === "sk/auth-invalid-counter" || code === "sk/auth-invalid-challenge" || code === "sk/auth-invalid-origin" || code === "sk/auth-expired" || code === "sk/auth-network") e.code = "sk/passkey-failed";
  else e.code = code || "sk/passkey-failed";
  return e;
}

// 新 Auth のパスキーでログインする（V2）。成功すると auth-client のセッション（メモリ＋HttpOnly Cookie）が入る
async function passkeyLoginNewAuth(expectUid) {
  let cred;
  try {
    const { ticket, options } = await authClientPasskeyLoginOptions();
    try {
      cred = await navigator.credentials.get({ publicKey: { ...options, challenge: fromB64url(options.challenge), allowCredentials: credList(options.allowCredentials) } });
    } catch (err) {
      throw passkeyError(err);
    }
    await authClientVerifyPasskeyLogin({ ticket, response: credentialJSON(cred), expectUid });
  } catch (err) {
    if (err && (err.code === "sk/cancelled" || err.code === "sk/passkey-exists" || err.code === "sk/passkey-failed")) throw err;
    throw passkeyAuthError(err);
  }
  return { user: await newAuthCurrentUser() };
}

// いまのアカウントに、この端末のパスキーを足す
async function registerPasskey(user) {
  // Phase 6 PR 6-12-D: 新 Auth（V2）のセッションでは /passkey/register/*（Bearer）に登録する
  if (isAuthClientV2() && user && user.isNewAuthSession) {
    let cred;
    try {
      const { ticket, options } = await authClientPasskeyRegisterOptions({ userName: user.email || user.displayName || "", displayName: user.displayName || "" });
      try {
        cred = await navigator.credentials.create({
          publicKey: { ...options, challenge: fromB64url(options.challenge), user: { ...options.user, id: fromB64url(options.user.id) }, excludeCredentials: credList(options.excludeCredentials) }
        });
      } catch (err) {
        throw passkeyError(err);
      }
      await authClientVerifyPasskeyRegistration({ ticket, response: credentialJSON(cred), name: deviceLabel() });
    } catch (err) {
      if (err && (err.code === "sk/cancelled" || err.code === "sk/passkey-exists" || err.code === "sk/passkey-failed")) throw err;
      throw passkeyAuthError(err);
    }
    return;
  }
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
//   Phase 6 PR 6-14: LINE・Kakao は併用移行（V2）でも Firebase のカスタムトークンで戻ってくるので、フラグに関係なくこの交換を行う
export const externalResult = (async () => {
  const hash = new URLSearchParams(location.hash.slice(1));
  const code = hash.get("sk-auth"), error = hash.get("sk-auth-error");
  if (!code && !error) return null;
  const provider = hash.get("sk-auth-provider") || "";
  history.replaceState(history.state, "", location.pathname + location.search);
  if (error) return { error, provider };
  let providerName;
  try {
    const res = await api("/auth/exchange", { method: "POST", body: { code } });
    providerName = res.provider;
    if (res.token) {
      const { user } = await signInWithCustomToken(auth, res.token);
      // はじめての人は、LINE・Kakao の名前とアイコンを使う（あとでプロフィールから変えられる）
      if (!user.displayName && (res.name || res.picture)) {
        await updateProfile(user, { displayName: res.name || null, photoURL: res.picture || null }).catch(() => {});
      }
    }
    return { mode: res.mode, provider: res.provider, isNew: !!res.isNew };
  } catch (e) {
    return { provider: providerName, error: e.message === "expired" ? "expired" : "failed" };
  }
})();
// 同じメールアドレスで、別の方法のアカウントがすでにあるとき（例: Google で作った人が Microsoft で入ろうとした）
//   いったんその方法でログインしてもらい、あとから linkPending() で今回の方法をつなぐ
let pending = null;

// Phase 6 PR 6-13-B: AUTH_CLIENT_V2 が true のときの「いまのユーザー」。新 Auth の GET /session/me（auth-client.js）で確かめ、
//   Firebase の User と同じ形（uid・email・emailVerified・getIdToken()・getIdTokenResult() など）のセッションユーザーを返す。
//   ログインしていない（Cookie のセッションが無い・失効している）か、確かめられないときは null
async function newAuthCurrentUser() {
  try {
    const data = await authClientMe();
    return sessionUserFromMe(data, { getToken: () => authClientToken(), refresh: () => authClientMe() });
  } catch (e) {
    return null;
  }
}

// Phase 6 PR 6-14: V2（併用移行）の「いまのユーザー」。まず新 Auth のセッションを見て、無ければ Firebase の従来セッションに戻る
//   （LINE・Kakao・パスキーでログインした人、切り替え前に Firebase で Google/GitHub ログインしたままの人は Firebase のセッションのまま）
async function hybridCurrentUser() {
  const viaNew = await newAuthCurrentUser();
  if (viaNew) return viaNew;
  return new Promise((resolve) => {
    const stop = onAuthStateChanged(auth, (user) => { stop(); resolve(user); });
  });
}

// いまログインしているユーザー（ログイン状態が読み込まれるのを待つ。ログインしていなければ null）
//   ログイン引き継ぎ（account.sk-hub.jp）が有効なサイトでは、account のログインに先にそろえてから答える（Firebase のセッションを、ここで入れ直すことがある）
//   AUTH_CLIENT_V2 が true のときは、新 Auth のセッション（GET /session/me）→ 無ければ Firebase のセッション（併用）の順で見る
export function currentUser() {
  if (isAuthClientV2()) return hybridCurrentUser();
  const synced = ssoActive() ? ssoSyncRecent() : Promise.resolve();
  return synced.then(() => new Promise((resolve) => {
    const stop = onAuthStateChanged(auth, (user) => { stop(); resolve(user); });
  }));
}

export async function signIn(key = "google") {
  // Phase 6 PR 6-14: 併用移行（V2）では Google / GitHub（と Microsoft）の OAuth を新 Auth のリダイレクトに切り替える。
  //   戻ってきたページで、新 Auth の Cookie のセッションを currentUser / watchAccount が GET /session/me で見つける
  //   LINE・Kakao・パスキーは下の従来の経路のまま（Firebase のカスタムトークン / api.sk-hub.jp）
  if (isAuthClientV2() && usesNewAuthLogin(key)) {
    authClientRedirectOAuth(key, typeof location !== "undefined" ? location.href : undefined);
    return new Promise(() => {});
  }
  if (key === "passkey" && isAuthClientV2()) return passkeyLoginNewAuth();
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
//   AUTH_CLIENT_V2 が true のときは Firebase のリダイレクトログインを使わないので、常に null（Firebase の getRedirectResult は呼ばない）
export const redirectResult = isAuthClientV2() ? Promise.resolve(null) : getRedirectResult(auth).then((res) => res || null, (error) => ({ error }));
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
// Phase 6 残件: 新 Auth のセッションでも、Google / GitHub（と Microsoft）はあとからつなげる（GET /auth/:provider/link）
export function linkLogin(user, key) {
  if (isAuthClientV2() && user && user.isNewAuthSession) {
    if (key === "passkey") return registerPasskey(user);
    if (usesNewAuthLogin(key)) {
      authClientRedirectOAuthLink(key, typeof location !== "undefined" ? location.href : undefined);
      return new Promise(() => {});
    }
    // LINE / Kakao は V2 でも Firebase（api.sk-hub.jp）のログインのままなので、ここではつなげない
    const e = new Error("link-unavailable"); e.code = "sk/hub-id-link-unavailable";
    return Promise.reject(e);
  }
  if (key === "passkey") return registerPasskey(user);
  if (isExternal(key)) return goExternal(key, "link", location.href, user);
  return linkWithPopup(user, provider(key));
}
export async function unlinkLogin(user, key) {
  // Phase 6 PR 6-14: 新 Auth のセッションでは、新 Auth の DELETE /auth/methods/:provider で外す（最近の再認証が必要）
  //   最後の 1 手段かどうかはサーバーが数える（新しいセッションの loginsOf はログインに使った 1 つしか返さないため）
  if (isAuthClientV2() && user && user.isNewAuthSession && !isExternal(key)) {
    try {
      const res = await authClientUnlinkMethod(key);
      if (res && res.current_session_ended) clearHint();
      return res;
    } catch (err) {
      throw hubIdCoded(hubIdCodeFromAuthError(err), "unlink");
    }
  }
  if (loginsOf(user).length <= 1) { const e = new Error("last-login"); e.code = "sk/last-login"; throw e; }
  if (isExternal(key)) {
    await api(`/logins/${key}`, { method: "DELETE", user });
    externalLogins.list = externalLogins.list.filter((l) => l.provider !== key);
    return;
  }
  return unlink(user, LOGIN_PROVIDERS[key].id);
}

// SK's Toolbox のオンライン同期の、この端末の設定（暗号化の鍵を含む）。ログアウトしたら消す
const TOOLBOX_SYNC_KEY = "sk_toolbox_sync";

// options（省略可）
//   relay: false … 別オリジン（sk-hub.jp）への寄り道をしない（寄り道から届いたページ・呼び出し側が止めたいとき）
//   next … 寄り道先（sk-hub.jp/login/?signout=1&from=account）でのログアウトが終わったあとに戻る URL（account-page.js の ?signout=1 から渡す）
export async function signOutAccount(options = {}) {
  const relay = !(options && options.relay === false);
  const back = options && typeof options.next === "string" ? options.next : "";
  // Phase 6 PR 6-13-B: AUTH_CLIENT_V2 が true のときは、新 Auth のセッション（auth.sk-hub.jp の HttpOnly Cookie）を
  //   POST /session/logout で失効させ、手元（メモリ）のセッションも消す（authLogout は auth-client.js の logout に任せる）。
  //   Firebase の signOut・account.sk-hub.jp へのログアウトの移動はしない（新しいセッションは Cookie が共通なので、それだけで終わる）
  if (isAuthClientV2()) {
    clearHint();
    try { localStorage.removeItem(SYNC_BASE_KEY); localStorage.removeItem(TOOLBOX_SYNC_KEY); localStorage.removeItem(SSO_FLAG); clearArtichokeConnection(localStorage); } catch (e) { /* 同上 */ }
    artichokeSignOut().catch(() => {});
    // Phase 6 PR 6-14（併用移行）: 新 Auth のセッションと、Firebase の従来セッション（LINE・Kakao・パスキー等）の両方をログアウトする
    await authLogout().catch(() => {});
    await signOut(auth).catch(() => {});
    // 2027-01-02 表示バグ修正: Firebase の旧セッションはオリジンごと（IndexedDB）に保存されるので、いまのオリジンで signOut しても
    //   もう一方のオリジンに残った分は消えない。account.sk-hub.jp からログアウトしたときだけ、sk-hub.jp/login/?signout=1&from=account に
    //   1 回寄り道して、sk-hub.jp 側の signOut(auth) も行う（寄り道先は sk-hub.jp なので、そこからは寄り道しない ＝ ループしない）
    const target = relay ? signOutRelayTarget({
      hostname: typeof location !== "undefined" ? location.hostname : "",
      standalone: isStandalonePwa(),
      arrivedFromPeer: isSignOutRelayArrival(typeof location !== "undefined" ? location.search : ""),
      next: back
    }) : "";
    if (target) { location.assign(target); return new Promise(() => {}); }
    return;
  }
  // 引き継ぎが有効なサイトか（止める前に確かめる）。ログアウトを始めたら、account のログアウトが終わるまで、引き継ぎの同期は止める
  //   （止めないと、手元のセッションを消した直後に currentUser() などが呼ばれて、まだログイン中の account から入り直してしまう）
  const viaAccount = ssoActive();
  if (viaAccount) ssoPause();
  clearHint();
  try { localStorage.removeItem(SYNC_BASE_KEY); localStorage.removeItem(TOOLBOX_SYNC_KEY); localStorage.removeItem(SSO_FLAG); clearArtichokeConnection(localStorage); } catch (e) { /* 同上 */ }
  // Artichoke Account の Cookie SSO: この端末の Artichoke 認証情報を消し、中央の SSO セッション・Cookie も裏で失効させる
  //   （残すと、次にこのページを開いたときに自動ログインで戻ってしまう。失敗してもログアウトは止めない）
  artichokeSignOut().catch(() => {});
  // Phase 5-B: 新 Auth のセッション（auth.sk-hub.jp の HttpOnly Cookie）も失効させる。届かなくても Firebase のログアウトは続ける
  if (DATA_API_ENABLED) await authLogout().catch(() => {});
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
  // Phase 6 PR 6-14: 新 Auth のセッションの人はポップアップで本人確認できないので、最近のログイン（4 分以内）で確かめる
  if (isAuthClientV2() && user && user.isNewAuthSession) {
    const { authTime } = await user.getIdTokenResult();
    const at = new Date(authTime || 0).getTime();
    if (Number.isFinite(at) && Date.now() - at < RECENT_LOGIN_MS) return;
    const e = new Error("requires-recent-login"); e.code = "auth/requires-recent-login";
    throw e;
  }
  if (externalLogins.uid !== user.uid) await loadExternalLogins(user);
  const logins = loginsOf(user);
  const popup = logins.filter((k) => !isExternal(k));
  if (popup.length) return reauthenticateWithPopup(user, provider(popup.includes("google") ? "google" : popup[0]));
  const { authTime } = await user.getIdTokenResult();
  if (Date.now() - new Date(authTime).getTime() < RECENT_LOGIN_MS) return;
  if (!logins.length) { const e = new Error("signed-out"); e.code = "sk/signed-out"; throw e; }
  // パスキーがあれば、ページを移動せずにその場で確かめる（同じアカウントでログインし直す）
  if (logins.includes("passkey")) return signInWithCustomToken(auth, await passkeyToken(user.uid));
  return goExternal(logins[0], "reauth", returnTo, user);
}
export const confirmWithGoogle = confirmIdentity; // 前の名前（互換）

export async function deleteLogin(user) {
  // Phase 6 PR 6-14: 新 Auth のセッションの人は、新 Auth の DELETE /auth/account で Auth 側のデータを消す（SK Hub Account 本体は呼ぶ側で削除済み）
  if (isAuthClientV2() && user && user.isNewAuthSession) {
    const { authTime } = await user.getIdTokenResult();
    if (Date.now() - new Date(authTime || 0).getTime() > RECENT_LOGIN_MS) {
      const e = new Error("requires-recent-login"); e.code = "auth/requires-recent-login";
      throw e;
    }
    try { await authClientDeleteAccount(); } catch (err) { throw hubIdCoded(hubIdCodeFromAuthError(err), "delete"); }
    clearHint();
    try { localStorage.removeItem(SYNC_BASE_KEY); localStorage.removeItem(TOOLBOX_SYNC_KEY); } catch (e) { /* 同上 */ }
    return;
  }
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
    if (DATA_API_ENABLED) {
      await dataRequest("/me/account", { method: "PATCH", auth: true, body: { settings: push } });
    } else {
      const update = {};
      pushed.forEach((k) => { update[`settings.${k}`] = push[k]; });
      await updateDoc(accountRef(user.uid), update);
    }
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
  if (DATA_API_ENABLED) await dataRequest("/me/account", { method: "PATCH", auth: true, body: { settings: { lang: code } } });
  else await updateDoc(accountRef(user.uid), { "settings.lang": code });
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
  if (DATA_API_ENABLED) {
    const res = await dataRequest("/me/notices?limit=1", { auth: true });
    return Number(res && res.unread) || 0;
  }
  const seen = account && account.noticesSeenAt;
  const q = seen ? query(noticesOf(user.uid), where("createdAt", ">", seen)) : noticesOf(user.uid);
  const snap = await getCountFromServer(q);
  return snap.data().count;
}

export async function markNoticesSeen(user) {
  if (DATA_API_ENABLED) await dataRequest("/me/notices/seen", { method: "POST", auth: true });
  else await updateDoc(accountRef(user.uid), { noticesSeenAt: serverTimestamp() });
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
  const at = typeof prev.at === "number" ? prev.at : prev.at && typeof prev.at.toMillis === "function" ? prev.at.toMillis() : 0;
  const same = prev.tz === tz && JSON.stringify(prev.ids || []) === JSON.stringify(ids);
  if (same && Date.now() - at < 24 * 60 * 60 * 1000) return;
  if (DATA_API_ENABLED) {
    // 新 API はクライアントの at を受け付けない（サーバーが入れる）
    await dataRequest("/me/account", { method: "PATCH", auth: true, body: { seen: { tz, ids } } });
    return;
  }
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
  // Phase 6 PR 6-14（A案・併用移行）: AUTH_CLIENT_V2 が true のときは、LINE・Kakao の戻り（externalResult）を待ってから、
  //   新 Auth のセッション（GET /session/me）→ 無ければ Firebase の従来セッション（onAuthStateChanged）の順で確かめる。
  //   ログイン引き継ぎ（account.sk-hub.jp のトークン → sso.sk-hub.jp のカスタムトークン）は使わない
  //   （新しいセッションは auth.sk-hub.jp の HttpOnly Cookie で sk-hub.jp のページとそのまま共通になっている）
  if (isAuthClientV2()) return watchHybridAuth(callback);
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

// 自分の accounts の行を読む（DATA_API_ENABLED: GET /me/account。未作成は null）
//   Phase 5-D-1: Toolbox 同期（toolbox/shared/sync-core.js）・LINE のアカウントセンター・MALU・Nagi からも使う。
//   APPS_DATA_API_ENABLED（5-D-1）だけ ON のときも新 API から読む（アプリ側の書き込み先と読み先をそろえるため）
export async function readMyAccount(uid) {
  if (DATA_API_ENABLED || APPS_DATA_API_ENABLED) {
    const res = await dataRequest("/me/account", { auth: true });
    return (res && res.account) || null;
  }
  const snap = await getDoc(accountRef(uid));
  return snap.exists() ? snap.data() : null;
}

function watchAuth(callback) {
  return onAuthStateChanged(auth, (user) => { handleAuthUser(user, callback); });
}

// Phase 6 PR 6-14: AUTH_CLIENT_V2（併用移行）のときの watchAccount の中身。
//   1) LINE・Kakao の画面から戻ってきたときの交換（externalResult）を待つ（Firebase のカスタムトークンでログインする）
//   2) 新 Auth のセッション（GET /session/me）を 1 回確かめ、あればそれを Firebase の User と同じ形で handleAuthUser に渡す
//   3) 新 Auth のセッションが無ければ、Firebase の onAuthStateChanged に任せる（LINE・Kakao・パスキー・切り替え前のセッション）
function watchHybridAuth(callback) {
  let stopped = false, stopFirebase = null;
  (async () => {
    try { await externalResult; } catch (e) { /* 交換に失敗しても続ける */ }
    if (stopped) return;
    const user = await newAuthCurrentUser();
    if (stopped) return;
    if (user) { handleAuthUser(user, callback); return; }
    if (stopped) return;
    stopFirebase = watchAuth(callback);
  })();
  return () => { stopped = true; if (typeof stopFirebase === "function") stopFirebase(); };
}

// ログインしている人（Firebase の User か、AUTH_CLIENT_V2 のセッションユーザー）と accounts/{UID} から、状態を知らせる
async function handleAuthUser(user, callback) {
  if (!user) {
    clearHint();
    callback({ status: "signed-out", user: null, account: null });
    return;
  }
  try {
    const account = await readMyAccount(user.uid);
    if (!account) {
      callback({ status: "unregistered", user, account: null });
      return;
    }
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
}

// アカウントを使わないページ（トップ・MALU など）で、ときどき裏で行う確認（assets/hub/sync-loader.js から呼ぶ）
//   ログインが切れていたらヘッダーの表示を消す・設定を同期する・未読の数を更新する
//   戻り値: { pulled: [...], languageChanged: true/false } か null（ログインしていない・アカウントが使えない）
export function backgroundSync() {
  // Phase 6 PR 6-14（併用移行）: AUTH_CLIENT_V2 が true のときは、新 Auth のセッション（GET /session/me）→ 無ければ Firebase の従来セッション
  if (isAuthClientV2()) return backgroundSyncHybrid();
  return new Promise((resolve) => {
    const stop = onAuthStateChanged(auth, async (user) => {
      stop();
      if (!user) { clearHint(); resolve(null); return; }
      resolve(await backgroundSyncForUser(user));
    });
  });
}

// ログインしている人（新 Auth のセッションユーザーか Firebase の User）で、ヘッダーのヒントと設定をそろえる
async function backgroundSyncForUser(user) {
  try {
    const account = await readMyAccount(user.uid);
    if (!account || !accountUsable(account)) { clearHint(); return null; }
    saveHint(user, account);
    const result = await syncSettings(user, account);
    countUnread(user, account).then(setUnreadHint, () => {});
    return { pulled: result.pulled, languageChanged: languageChanged(result) };
  } catch (e) {
    return null;
  }
}

async function backgroundSyncHybrid() {
  const user = await newAuthCurrentUser();
  if (user) return backgroundSyncForUser(user);
  return new Promise((resolve) => {
    const stop = onAuthStateChanged(auth, async (fbUser) => {
      stop();
      if (!fbUser) { clearHint(); resolve(null); return; }
      resolve(await backgroundSyncForUser(fbUser));
    });
  });
}

// アカウントを作る（規約に同意する）
export async function register(user, region = "") {
  if (DATA_API_ENABLED) {
    // POST /me/account（createdAt・termsAgreedAt はサーバーが入れる）。region が拒否されたら region なしで作り直す
    const body = { termsVersion: ACCOUNT_TERMS_VERSION };
    if (REGIONS[region]) {
      rememberRegion(region);
      body.region = region;
    }
    try {
      await dataRequest("/me/account", { method: "POST", auth: true, body });
    } catch (e) {
      if (body.region && e && e.code === "sk/data-invalid-region") {
        delete body.region;
        await dataRequest("/me/account", { method: "POST", auth: true, body });
      } else {
        throw e;
      }
    }
    saveHint(user, null);
    return;
  }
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
  if (DATA_API_ENABLED) {
    await dataRequest("/me/account", { method: "PATCH", auth: true, body: { termsVersion: ACCOUNT_TERMS_VERSION } });
    return;
  }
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

// ログイン・ログアウトのあとに戻ってよいサイト: ログインを引き継ぐサイト（SSO_RP_ORIGINS）と、サポートのサブドメイン
//   （support.sk-hub.jp の「ログイン」から来て、ログインのあと元のページに戻るため。SSO の相手には加えない）
export const RETURN_ORIGINS = [...SSO_RP_ORIGINS, "https://support.sk-hub.jp"];
// ?next= で受け取った戻り先。このサイトの中のページだけ許可する
//   ログイン引き継ぎ（SSO_RP_ORIGINS）の、許可したサイトの絶対 URL（https://sk-hub.jp/…）も通す。許可リストとの完全一致だけ（部分一致・ワイルドカードは使わない）
export function safeNext(raw) {
  if (!raw) return "";
  if (raw.startsWith("/")) return raw.startsWith("//") || raw.startsWith("/\\") ? "" : raw;
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" && RETURN_ORIGINS.includes(u.origin) && u.username === "" && u.password === "") return u.href;
  } catch (e) { /* 絶対 URL ではない */ }
  return "";
}
