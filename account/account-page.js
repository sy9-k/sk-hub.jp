// SK Hub Systems アカウントのページ（/account/）
// ログイン → アカウントの作成（規約への同意）→ アカウントの確認・プロフィール・お知らせ・設定の同期・データのダウンロード・削除
// サービスのページから ?next=/y-filter/ のように来たときは、使えるようになったら戻す。
import {
  LOGIN_PROVIDERS, PROFILE_COLORS, PROFILE_NAME_MAX, SERVICES, SYNC_AT_KEY, agreeLatestTerms, artichokeConnection, availableLogins, confirmIdentity,
  connectService, disconnectService, externalLoginsOf, externalResult, isConnected, db, deleteLogin, linkLogin, loadExternalLogins, loginsOf, markNoticesSeen,
  REGIONAL_HOST, REGIONS, guessRegion, localRegion, profileOf, regionOf, register, rememberAccount, saveRegion,
  redirectResult, safeNext, saveLanguage, saveProfile, signIn, signInAndLinkPending, signOutAccount, syncSettings, unlinkLogin, watchAccount,
  signInWithHubId, currentUser, signInWithSkCustomToken, newAuthPasskeys, removePasskey, newAuthMethods
} from "/assets/hub/account.js";
import { usesNewAuthLogin } from "/assets/hub/account-session.js";
// 2027-01-02 表示バグ修正: 概要の「ログイン方法」の数（新 Auth の /auth/methods ＋パスキー）と、ログアウトの寄り道の判定
import { isSignOutRelayArrival, loginKeysForOverview } from "/assets/hub/account-session.js";
// Artichoke Account の Cookie SSO（サイレント SSO → UID 一致ガードつきブリッジ / SK ログイン済みなら sso-grant → bootstrap）
import { ARTICHOKE_ACCOUNT_URL, bootArtichokeSso, startArtichokeConnect, syncArtichokeGrant } from "/assets/hub/artichoke-sso.js";
// Phase 5-B: DATA_API_ENABLED が true のときは、accounts・notices の読み書きを data.sk-hub.jp の API へ替える
// Phase 5-C: STUDY_DATA_API_ENABLED が true のときは、SK Study の件数・削除も data.sk-hub.jp の /me/study/* へ替える
// Phase 5-D-1: APPS_DATA_API_ENABLED が true のときは、Toolbox・MALU・Nagi・時間割・管理グループの件数・エクスポート・削除も /me/* へ替える
import { DATA_API_ENABLED, STUDY_DATA_API_ENABLED, APPS_DATA_API_ENABLED, dataRequest, getAccessToken } from "/assets/hub/data-api.js";
import * as appsApi from "/assets/hub/apps-api.js";
import {
  arrayRemove, collection, deleteDoc, deleteField, doc, getCountFromServer, getDoc, getDocs, limit, orderBy, query, updateDoc, where,
  writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// account.sk-hub.jp は、SK のサイトの一部ではなく、アカウントだけのページ。
//   上のメニュー（私について・プロダクト・SK+・サポート・アカウント）と、フッターのプロダクトの列・SK の紹介文は出さない。
if (location.hostname === "account.sk-hub.jp") {
  document.documentElement.classList.add("acct-host");
  // 上のヘッダーは、どこから来ても SK のもの。リンクは、このホストにはないページなので、sk-hub.jp の絶対 URL にする
  document.querySelectorAll(".site-header a[href^='/']").forEach((el) => {
    if (!el.hasAttribute("data-account-link")) el.setAttribute("href", "https://sk-hub.jp" + el.getAttribute("href"));
  });
  const columns = document.querySelectorAll(".site-footer .cols > div");
  if (columns[1]) columns[1].remove(); // プロダクト
  document.querySelectorAll(".site-footer .about, .site-footer .wordmark").forEach((el) => el.remove());
  // SK の紹介・ブランド・アップデートなど、SK のサイトの項目は外す（規約・プライバシー・アクセス解析の設定・サポートは残す）
  document.querySelectorAll(".site-footer li a").forEach((a) => {
    const href = a.getAttribute("href") || "";
    if (["/updates/", "/brand/", "/credits/", "/about/"].includes(href) || href.startsWith("https://github.com/")) (a.closest("li") || a).remove();
  });
}

const root = document.querySelector("[data-acct]");
const $ = (sel) => root.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
// /login/（PWA のアカウントのページ。<html data-account-home="/login/">）では、ページの中の /account/?… のリンクも、このページに向ける
//   （/account/ は Cloudflare が account.sk-hub.jp に移す。iPhone の PWA では、そこは Safari のシートで開き、ログインが PWA に戻らない）
(function retargetAccountLinks() {
  const home = document.documentElement.getAttribute("data-account-home");
  if (!home) return;
  document.querySelectorAll('a[href^="/account/"]').forEach((a) => {
    const href = a.getAttribute("href") || "";
    if (href.indexOf("/account/invites") === 0) return; // 招待の状況のページは /login/ にない（account.sk-hub.jp のまま）
    if (href.indexOf("/account/id") === 0) return; // SK Hub ID のページも /login/ にない（sk-hub.jp の /account/id/ にそのまま行く）
    a.setAttribute("href", home + href.slice("/account/".length));
  });
})();
let next = safeNext(new URLSearchParams(location.search).get("next"));
// サービスを最初に使うとき（?connect=yfilter）: アカウントが使えるようになったら、接続するか確かめる
// SK Hub Office のデスクトップ版から外部ブラウザで来たとき（?desktop=ポート&state=確認用の文字列）:
//   ログインできたら、そのパソコンの 127.0.0.1:ポート（デスクトップ版が待っている）に、ログイン中かのヒント（skhub_account）だけを渡す
//   ポートは 1024〜65535、state は 16 文字以上の英数字だけ許可する（ほかの場所へは渡さない）
const desktopQuery = new URLSearchParams(location.search);
const desktopPort = /^\d{4,5}$/.test(desktopQuery.get("desktop") || "") && +desktopQuery.get("desktop") >= 1024 && +desktopQuery.get("desktop") <= 65535 ? desktopQuery.get("desktop") : "";
const desktopState = /^[A-Za-z0-9_-]{16,128}$/.test(desktopQuery.get("state") || "") ? desktopQuery.get("state") : "";
// アプリの中の小さなログイン用のウィンドウ（&inapp=1）では、ポップアップでログインする方法（Google・GitHub・Microsoft）は使えない
//   （Google は組み込みの画面でのログインを断る）ので、そのボタンを押したら、アプリが待っている 127.0.0.1 の /switch に移って、いつものブラウザに切りかえてもらう
const desktopInApp = !!desktopPort && !!desktopState && desktopQuery.get("inapp") === "1";
const POPUP_LOGINS = ["google", "github", "microsoft"];
//   SK Hub Office は招待制なので、招待されているか（assets/hub/invite.js）も渡す: invited=office / invite=not-invited・not-google
//   （確かめられなかったときは何も付けない。デスクトップ版は、招待されていないものとして扱う）
async function handoffToDesktop(user, account) {
  rememberAccount(user, account);
  let hint = "";
  try { hint = localStorage.getItem("skhub_account") || ""; } catch (e) { /* 渡せない */ }
  const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(hint))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  $("[data-acct-next]").textContent = t("ログインしました。SK Hub Office に戻ります…");
  $("[data-acct-next]").hidden = false;
  let invite = "";
  try {
    const { inviteStatus } = await import("/assets/hub/invite.js");
    const r = await inviteStatus(user, "office");
    invite = r.ok ? "&invited=office" : `&invite=${encodeURIComponent(r.reason)}`;
  } catch (e) { /* 確かめられなかった */ }
  location.replace(`http://127.0.0.1:${desktopPort}/callback?state=${encodeURIComponent(desktopState)}&hint=${b64}${invite}`);
}
let connectKey = SERVICES[new URLSearchParams(location.search).get("connect")] ? new URLSearchParams(location.search).get("connect") : "";
// 多言語（assets/i18n.js）
const I18N = window.SKI18N;
const t = I18N.t;

let current = { status: "loading", user: null, account: null };
let busy = false;
// V2（新 Auth のセッション）のときの、登録しているパスキーの一覧（GET /auth/methods の passkeys）。読めていなければ null
let newAuthPasskeyList = null;
// V2（新 Auth のセッション）のときの、つないでいるログイン手段（GET /auth/methods の methods）。読めていなければ null
let newAuthMethodsList = null;

const errText = (err) => {
  const code = err?.code || "";
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return t("ログインの画面が閉じられました。");
  if (code === "auth/popup-blocked") return t("ポップアップがブロックされました。ブラウザの設定でこのサイトのポップアップを許可してください。");
  // ホーム画面から開いたアプリ（PWA）では、ポップアップが開けないので、ページを移るやり方にしている（それもできなかったとき）
  if (code === "auth/operation-not-supported-in-this-environment") return t("このブラウザでは、このログインの方法が使えません。Safari など、ほかのブラウザで開いてお試しください。");
  if (code === "auth/redirect-cancelled-by-user") return t("ログインの画面が閉じられました。");
  if (code === "auth/web-storage-unsupported") return t("このブラウザでは、ログインの状態を保存できません。プライベートブラウズをやめて、もう一度お試しください。");
  if (code === "auth/network-request-failed" || code === "unavailable") return t("通信できませんでした。インターネットの接続を確認してください。");
  if (code === "permission-denied") return t("SK Hub Systems がこの操作を受け付けませんでした。時間をおいて再度お試しください。");
  if (code === "auth/operation-not-allowed") return t("このログインの方法は、まだ使えません。");
  if (code === "auth/credential-already-in-use" || code === "auth/email-already-in-use") return t("そのアカウントは、ほかの SK Hub Account につながっています。");
  if (code === "auth/provider-already-linked") return t("その方法は、もうつながっています。");
  if (code === "auth/requires-recent-login") return t("安全のため、もう一度ログインしてからお試しください。");
  if (code === "sk/last-login") return t("ログインの方法は、少なくとも 1 つ残す必要があります。");
  if (code === "sk/api-unreachable") return t("SK Hub のログインのサーバー（api.sk-hub.jp）に接続できませんでした。フィルタリングや広告ブロックのアプリ・設定が止めていないか確かめてください。");
  if (code === "sk/signed-out") return t("ログインが切れました。ページを開き直してから、もう一度お試しください。");
  if (code === "sk/unknown-provider") return t("このログインの方法は、まだ使えません。");
  if (code === "sk/cancelled") return t("ログインをやめました。");
  if (code === "sk/passkey-exists") return t("この端末のパスキーは、もう登録されています。");
  if (code === "sk/unknown-passkey") return t("このパスキーは、SK Hub Account に登録されていません。ほかの方法でログインしてから、パスキーを登録してください。");
  if (code === "sk/too-many") return t("パスキーは 10 個まで登録できます。使っていないものを外してください。");
  if (code === "sk/mismatch") return t("このアカウントに登録されているパスキーで確認してください。");
  if (code === "sk/passkey-failed" || code === "sk/failed") return t("パスキーを確かめられませんでした。もう一度お試しください。");
  if (code === "sk/passkey-not-found") return t("このパスキーは、もう登録されていません。画面を開き直して確認してください。");
  if (code === "sk/hub-id-invalid") return t("メールアドレスかパスワードが違います。");
  if (code === "sk/hub-id-email-invalid") return t("メールアドレスの形が正しくありません。");
  if (code === "sk/hub-id-email-required") return t("メールアドレスを入力してから、もう一度お試しください。");
  if (code === "sk/hub-id-password-required") return t("パスワードを入力してください。");
  if (code === "sk/hub-id-unverified") return t("メールアドレスの確認がまだです。確認メールのリンクを開いてから、もう一度ログインしてください。");
  if (code === "sk/hub-id-not-enabled") return t("SK Hub ID のログイン（メール＋パスワード）は、まだ使える状態になっていません。時間をおいてお試しください。");
  if (code === "sk/hub-id-disabled") return t("この SK Hub ID は、いま使えない状態になっています。");
  if (code === "sk/hub-id-too-many") return t("試す回数が多すぎます。少し時間をおいてから、もう一度お試しください。");
  if (code === "sk/hub-id-unavailable") return t("SK Hub ID でのログインは、いま準備中です。時間をおいて、もう一度お試しください。");
  if (code === "sk/hub-id-failed") return t("SK Hub ID でログインできませんでした。もう一度お試しください。");
  if (code === "sk/hub-id-email-in-use") return t("このメールアドレスは、すでに SK Hub Account で使われています。Google など、いまお使いの方法でログインしてから、SK Hub ID の設定でパスワードを追加してください。");
  if (code === "sk/hub-id-link-email-in-use") return t("このメールアドレスは、すでにほかのアカウントで使われています。別のメールアドレスを入力してください。");
  if (code === "sk/hub-id-link-already") return t("このアカウントには、すでにパスワードが設定されています。「変更する」からパスワードを変えられます。");
  if (code === "sk/hub-id-weak-password") return t("パスワードは 8 文字以上にしてください。");
  if (code === "sk/hub-id-password-too-long") return t("パスワードは 128 文字以下にしてください。");
  if (code === "sk/hub-id-password-same-as-email") return t("パスワードはメールアドレスと同じにしないでください。");
  // Phase 6 PR 6-14: 新 Auth（auth.sk-hub.jp）のエラーを SK Hub ID のコードに直したもの
  if (code === "sk/hub-id-mail-not-configured") return t("メールの送信が準備中のため、いまは使えません。時間をおいて、もう一度お試しください。");
  if (code === "sk/hub-id-no-password") return t("このアカウントには、まだ SK Hub ID のパスワードが設定されていません。");
  if (code === "sk/hub-id-last-method") return t("ログインの方法は、少なくとも 1 つ残す必要があります。");
  if (code === "sk/hub-id-link-unavailable") return t("ログインの方法を追加するのは、いま準備中です。");
  if (code === "sk/hub-id-not-linked") return t("SK Hub Account と連携していません。");
  // Phase 6 PR 6-16: SK Hub ID の新規サインアップの受け皿で、同じメールが別のログイン方法（Google など）に使われていたとき
  if (code === "sk/hub-id-link-needed") return t("このメールアドレスの SK Hub Account がすでにあります。前に使った方法（Google など）でログインしてから、この SK Hub ID と連携してください。");
  if (code === "sk/timeout") return t("ログインのウィンドウがタイムアウトしました。もう一度お試しください。");
  // Artichoke Account への接続（SK 系列アダプタ artichoke.sk-hub.jp の /v1/shadow/from-firebase）
  if (code === "sk/artichoke-token") return t("ログインの確認ができませんでした。ページを開き直してから、もう一度お試しください。");
  if (code === "sk/artichoke-disabled") return t("この SK Hub Account は、いま使えない状態になっています。");
  if (code === "sk/artichoke-not-ready") return t("この SK Hub Account は、まだ Artichoke Account と接続できる状態になっていません。アカウントの作成を終えてから、もう一度お試しください。");
  if (code === "sk/artichoke-conflict") return t("この SK Hub Account は、別の Artichoke Account につながっています。お問い合わせからお知らせください。");
  if (code === "sk/artichoke-busy") return t("試す回数が多すぎます。少し時間をおいてから、もう一度お試しください。");
  if (code === "sk/artichoke-unavailable") return t("Artichoke のサーバーに接続できませんでした。時間をおいて、もう一度お試しください。");
  if (code === "sk/artichoke-failed") return t("Artichoke Account と接続できませんでした。もう一度お試しください。");
  if (code === "TypeError" || err instanceof TypeError) return t("通信できませんでした。インターネットの接続を確認してください。");
  return t("うまくいきませんでした（{code}）", { code: code || err?.message || err });
};
const toDate = (v) => (v && typeof v.toDate === "function" ? v.toDate() : v ? new Date(v) : null);
const formatDate = (d) => (d ? I18N.date(d) : "-");

// 保護者の同意なしでアカウントを作れる年齢（SK Hub Systems アカウント規約 第六条4）。
// サーバーでは国が分からない（GitHub Pages）ので、ブラウザのタイムゾーンで地域を判断する。載っていない地域（日本を含む）は 18 歳
const CONSENT_AGES = [
  // EU の国ごとの年齢（GDPR 第8条）・英国・スイス
  [13, ["Europe/Brussels", "Europe/Copenhagen", "Europe/Tallinn", "Europe/Helsinki", "Europe/Mariehamn", "Europe/Riga", "Europe/Malta",
    "Europe/Lisbon", "Atlantic/Madeira", "Atlantic/Azores", "Europe/Stockholm", "Europe/Oslo", "Arctic/Longyearbyen", "Atlantic/Reykjavik",
    "Europe/London", "Europe/Belfast"]],
  [14, ["Europe/Vienna", "Europe/Sofia", "Asia/Nicosia", "Asia/Famagusta", "Europe/Nicosia", "Europe/Rome", "Europe/Vilnius",
    "Europe/Madrid", "Atlantic/Canary", "Africa/Ceuta"]],
  [15, ["Europe/Prague", "Europe/Paris", "Europe/Athens", "Europe/Ljubljana"]],
  [16, ["Europe/Berlin", "Europe/Busingen", "Europe/Zagreb", "Europe/Budapest", "Europe/Dublin", "Europe/Luxembourg", "Europe/Amsterdam",
    "Europe/Warsaw", "Europe/Bucharest", "Europe/Bratislava", "Europe/Vaduz", "Europe/Zurich"]],
  // 韓国（個人情報保護法）・中国（個人情報保護法）
  [14, ["Asia/Seoul", "ROK", "Asia/Shanghai", "Asia/Urumqi", "Asia/Chongqing", "Asia/Harbin", "PRC"]]
];
// 米国（COPPA）
const US_ZONE = /^(America\/(New_York|Chicago|Denver|Los_Angeles|Phoenix|Anchorage|Juneau|Sitka|Metlakatla|Yakutat|Nome|Adak|Boise|Detroit|Menominee|Puerto_Rico|Indiana\/.+|Kentucky\/.+|North_Dakota\/.+)|Pacific\/(Honolulu|Guam|Saipan|Pago_Pago)|US\/.+)$/;
function consentAge() {
  let zone = "";
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { /* 分からなければ 18 歳 */ }
  if (US_ZONE.test(zone)) return 13;
  const hit = CONSENT_AGES.find(([, zones]) => zones.includes(zone));
  return hit ? hit[0] : 18;
}

function showView(name) {
  root.querySelectorAll("[data-acct-view]").forEach((el) => { el.hidden = el.dataset.acctView !== name; });
  // ログイン後だけ、ページの見出しの帯（ログアウトつき）を出す
  $("[data-acct-localnav]").hidden = name !== "ready";
  message("");
}

// ---------- 項目の切り替え（左の一覧 → 右の中身。URL の # で開く項目を決める） ----------
// ヘッダーのメニューの「お知らせ」「データのダウンロード・削除」は /account/#notices・#privacy に来る
const SECTIONS = ["overview", "profile", "security", "notices", "services", "plan", "mcp", "settings", "privacy", "developer"];
let section = "";

function sectionFromHash() {
  const name = location.hash.replace(/^#/, "");
  if (!SECTIONS.includes(name)) return "overview";
  // 開発者の項目は、開発者のときだけ
  if (name === "developer" && $('[data-acct-nav="developer"]').hidden) return "overview";
  // AI 連携（MCP）は SK+ のアカウントだけ（ゲートの確認が済むまでは hidden）
  if (name === "mcp" && $('[data-acct-nav="mcp"]').hidden) return "overview";
  return name;
}

function showSection(name) {
  section = name;
  root.querySelectorAll("[data-acct-section]").forEach((el) => { el.hidden = el.dataset.acctSection !== name; });
  root.querySelectorAll("[data-acct-nav]").forEach((a) => {
    if (a.dataset.acctNav === name) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  message("");
  if (name === "notices") noticesOpened();
}

window.addEventListener("hashchange", () => {
  if (current.status !== "ready") return;
  showSection(sectionFromHash());
  // スマートフォンでは、項目の一覧が上にあるので中身の先頭へ
  if (window.matchMedia("(max-width: 860px)").matches) $(".acct-main").scrollIntoView({ block: "start" });
});

// ---------- 項目の検索（上の帯の検索欄。入力に合う項目を出して、選ぶとその項目へ） ----------
const SEARCH_INDEX = [
  ["overview", "概要", "ホーム 安全度 おすすめ"],
  ["profile", "個人情報", "名前 アイコン プロフィール メールアドレス アカウント ID 作成日"],
  ["security", "サインインとセキュリティ", "ログイン パスキー Google GitHub LINE Kakao SK Hub ID パスワード ログアウト 安全"],
  ["notices", "お知らせ", "通知 返事 お問い合わせ 未読"],
  ["services", "サービス", "接続 解除 Y-FILTER MALU Nagi Toolbox Study"],
  ["plan", "プラン", "SK+ For Teachers 無料 会員"],
  ["mcp", "AI 連携（MCP）", "MCP トークン AI Claude 連携 発行 失効"],
  ["settings", "設定", "言語 表示言語 地域 同期 テーマ"],
  ["privacy", "プライバシー", "データ ダウンロード 削除 アカウントの削除 アクセス解析 規約 サポートID ポリシー"],
  ["developer", "開発者", "管理画面 管理者"]
];
(() => {
  const input = $("[data-acct-search]");
  const box = $("[data-acct-search-results]");
  if (!input || !box) return;
  const close = () => { box.hidden = true; box.replaceChildren(); };
  const go = (name) => { close(); input.value = ""; location.hash = "#" + name; };
  input.addEventListener("input", () => {
    const q = input.value.trim().toLowerCase();
    if (!q) { close(); return; }
    const hits = SEARCH_INDEX.filter(([name, label, words]) => {
      if (name === "developer" && $('[data-acct-nav="developer"]').hidden) return false;
      if (name === "mcp" && $('[data-acct-nav="mcp"]').hidden) return false;
      return (t(label) + " " + label + " " + words).toLowerCase().includes(q);
    });
    box.replaceChildren(...(hits.length ? hits.map(([name, label]) => {
      const li = document.createElement("li");
      li.setAttribute("role", "option");
      li.tabIndex = 0;
      li.textContent = t(label);
      li.addEventListener("click", () => go(name));
      li.addEventListener("keydown", (e) => { if (e.key === "Enter") go(name); });
      return li;
    }) : (() => { const li = document.createElement("li"); li.className = "is-empty"; li.textContent = t("見つかりませんでした"); return [li]; })()));
    box.hidden = false;
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { input.value = ""; close(); }
    if (e.key === "Enter") box.querySelector("li:not(.is-empty)")?.click();
  });
  document.addEventListener("click", (e) => { if (!e.target.closest("[data-acct-search-box]")) close(); });
})();

// 表示中の画面のメッセージ欄に出す
function message(text) {
  root.querySelectorAll("[data-acct-msg]").forEach((el) => {
    el.textContent = el.closest("[data-acct-view]")?.hidden ? "" : text;
  });
}

const busyButtons = new Set(); // いま「処理中」にしたボタン（LINE・Kakao の画面から戻ってきたときに、元に戻す）
function setBusy(on, button) {
  busy = on;
  if (button) {
    button.disabled = on;
    if (on) busyButtons.add(button);
    else busyButtons.delete(button);
  }
  root.classList.toggle("is-busy", on);
}

// 処理中の表示を、その場で解除する（もう一度押せるようにする）
function resetBusy() {
  busy = false;
  busyButtons.forEach((b) => { b.disabled = false; });
  busyButtons.clear();
  root.classList.remove("is-busy");
}

// LINE・Kakao の画面に移ってから、ブラウザの「戻る」でこのページに戻ったとき（ページがそのまま復元されたとき）は、
//   押したログインのボタンが「処理中」のまま（busy・disabled）で残り、どれを押しても何も起きなくなる。戻ってきたら解除する。
//   タブを切り替えただけのときに、本当に処理中のものを解除しないよう、しばらく隠れていたとき（１秒以上）だけにする
let hiddenAt = 0;
window.addEventListener("pageshow", (event) => { if (event.persisted) resetBusy(); });
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  const away = hiddenAt ? Date.now() - hiddenAt : 0;
  hiddenAt = 0;
  if (busy && away > 1000) resetBusy();
});

function userChip(user) {
  const wrap = document.createElement("div");
  wrap.className = "acct-user-chip";
  if (user.photoURL) {
    const img = document.createElement("img");
    img.src = user.photoURL;
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    wrap.appendChild(img);
  }
  const text = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = user.displayName || t("（名前なし）");
  const mail = document.createElement("small");
  mail.textContent = user.email || "";
  text.append(name, mail);
  wrap.appendChild(text);
  return wrap;
}

// ---------- 画面 ----------

// LINE・Kakao の画面から戻ってきたとき（/assets/hub/account.js の externalResult）の知らせ。画面を出したあとに 1 回だけ出す
let returned = null;
const RETURN_ERRORS = {
  cancelled: "ログインをやめました。",
  expired: "時間がたちすぎました。もう一度お試しください。",
  failed: "{name} で本人を確かめられませんでした。時間をおいて、もう一度お試しください。",
  "in-use": "その {name} アカウントは、ほかの SK Hub Account につながっています。",
  "already-linked": "このアカウントには、すでに別の {name} アカウントがつながっています。外してから、もう一度つないでください。",
  mismatch: "このアカウントにつながっている {name} アカウントで確認してください。",
  // Phase 6 PR 6-16-B: Google / GitHub の初回ログインで、同じメールの SK Hub Account がほかのログイン方法ですでにあったとき
  "link-needed": "このメールアドレスの SK Hub Account がすでにあります。新しく作らず、前に使った方法（Google や GitHub など）でログインしてください。",
  // Phase 6 V2 前の残件: 新 Auth の OAuth callback が return_to へ #sk-auth-error=<理由>&sk-auth-provider=<provider> で戻す失敗
  "not-linked": "この {name} アカウントは、まだ SK Hub Account とつながっていません。先に SK Hub Account を作ってから、もう一度お試しください。",
  "disabled": "このアカウントは、いま使えない状態になっています。",
  "email-not-verified": "{name} のメールアドレスが確認できませんでした。確認してから、もう一度お試しください。",
  "oauth-denied": "ログインをやめました。",
  "invalid-state": "時間がたちすぎました。もう一度お試しください。",
  "invalid-request": "ログインの手順に問題がありました。もう一度お試しください。",
  "invalid-return-to": "ログインの手順に問題がありました。もう一度お試しください。",
  "not-configured": "このログインの方法は、まだ使えません。",
  "upstream": "時間をおいて、もう一度お試しください。",
  "server": "うまくいきませんでした。時間をおいて、もう一度お試しください。"
};
externalResult.then((res) => {
  if (!res) return;
  returned = res;
  // つなぐ・本人の確認から戻ったときは、その項目を開く（render より先に # を決める）
  if (res.mode === "link" || res.error === "in-use" || res.error === "already-linked") history.replaceState(null, "", "#security");
  if (res.mode === "reauth" || res.error === "mismatch") history.replaceState(null, "", "#privacy");
});

// 新 Auth の後付けリンク（GET /auth/:provider/link）から戻ってきたとき（#sk-auth-linked=<provider>）。画面を出したあとに 1 回だけ知らせる
let linkedNow = "";
{
  const hash = new URLSearchParams(location.hash.slice(1));
  const provider = hash.get("sk-auth-linked");
  if (provider) {
    linkedNow = provider;
    history.replaceState(history.state, "", location.pathname + location.search + "#security");
  }
}
function showLinked(status) {
  if (!linkedNow || status !== "ready") return;
  const name = LOGIN_PROVIDERS[linkedNow]?.name || "";
  linkedNow = "";
  if (name) message(t("{name} をつなぎました。次から {name} でもログインできます。", { name }));
}
function showReturned(status) {
  const res = returned;
  if (!res) return;
  returned = null;
  const name = LOGIN_PROVIDERS[res.provider]?.name || "LINE・Kakao";
  if (res.error) { message(t(RETURN_ERRORS[res.error] || RETURN_ERRORS.failed, { name })); return; }
  if (res.mode === "link") message(t("{name} をつなぎました。次から {name} でもログインできます。", { name }));
  // 本人の確認ができたら、削除の確認をもう一度出す（このあと 4 分のあいだに「削除する」を押せば、もう確認しない）
  if (res.mode === "reauth" && status === "ready") {
    document.querySelector("[data-acct-delete-reauthed]").hidden = false;
    $("[data-acct-delete]").click();
  }
}

// 公式 LINE のトークの「持っているアカウントにつなぐ」から来たとき（?link=line）: ログインできたら、そのまま LINE をつなぐ
const linkParam = new URLSearchParams(location.search).get("link");
let linkTried = false;
if (linkParam || new URLSearchParams(location.search).has("openExternalBrowser")) {
  // LINE から戻ってくる先（returnTo）にも残らないように、URL からは先に消す
  const url = new URL(location.href);
  url.searchParams.delete("link");
  url.searchParams.delete("openExternalBrowser");
  history.replaceState(history.state, "", url.pathname + url.search + url.hash);
}
function linkFromLine(user) {
  if (linkParam !== "line" || linkTried || current.user !== user) return;
  linkTried = true;
  history.replaceState(null, "", location.pathname + location.search + "#security");
  showSection("security");
  if (loginsOf(user).includes("line")) { message(t("LINE はもうつながっています。LINE のトークに戻ってください。")); return; }
  if (!availableLogins().includes("line")) return;
  message(t("LINE をつなぎます…"));
  linkLogin(user, "line").catch((err) => message(errText(err)));
}

function render(state) {
  // SK ログイン済み（アカウントあり）のとき、裏で Artichoke の Cookie SSO セッションを作る（失敗は握りつぶす）
  if (state.user && (state.status === "ready" || state.status === "outdated")) {
    syncArtichokeGrant(state.user).catch(() => {});
  }
  renderView(state);
  showReturned(state.status);
  showLinked(state.status);
}

function renderView(state) {
  current = state;
  const { status, user, account } = state;
  if (status === "signed-out") { showView("signed-out"); return; }
  if (status === "error") {
    showView("error");
    $("[data-acct-error]").textContent = errText(state.error);
    return;
  }
  if (status === "unavailable") {
    // 提供していない地域のアカウント: 使えないことを知らせる（ログアウトか、お問い合わせだけ）
    showView("unavailable");
    $("[data-acct-user-unavailable]").replaceChildren(userChip(user));
    const r = regionOf(account);
    $("[data-acct-unavailable-lead]").textContent = t("「{region}」では、いまは SK Hub Account を使えません。提供する地域は、これから広げていく予定です。", { region: t(REGIONS[r].name) });
    return;
  }
  if (status === "unregistered" || status === "outdated") {
    showView("register");
    $("[data-acct-user]").replaceChildren(userChip(user));
    const outdated = status === "outdated";
    $("[data-acct-register-title]").textContent = outdated ? t("規約が新しくなりました") : t("アカウントを作成");
    $("[data-acct-register-lead]").textContent = outdated
      ? t("SK Hub Account 規約が新しくなりました。引き続き使うには、内容を確認して同意してください。")
      : signinMode === "login"
        // 「ログイン」から入ったが、まだアカウントがない人
        ? t("このアカウントでは、まだ SK Hub Account が作られていません。作成するには、内容を確認して同意してください。")
        : t("このアカウントで SK Hub Account を作成します。内容を確認して、同意してください。");
    $("[data-acct-register]").textContent = outdated ? t("同意して続ける") : t("アカウントを作成");
    $("[data-acct-agree]").checked = false;
    // 地域の選択は、アカウントを作るときだけ（はじめは、タイムゾーンから推し量った地域）
    $("[data-acct-region-row]").hidden = outdated;
    if (!outdated) fillRegionSelect($("[data-acct-region]"), true, guessRegion());
    updateRegionNote();
    // 年齢の確認は、アカウントを作るときだけ
    $("[data-acct-age-row]").hidden = outdated;
    $("[data-acct-age]").checked = false;
    $("[data-acct-age-text]").textContent = t("{age}歳以上です。または、保護者の同意を得ています。", { age: consentAge() });
    // Artichoke Account に接続できるのは、新しくアカウントを作るときだけ（選択だけで用意できる）。規約の同意し直し（outdated）では出さない
    $("[data-acct-artichoke-row]").hidden = outdated;
    $("[data-acct-artichoke-connect]").checked = false;
    $("[data-acct-register]").disabled = true;
    return;
  }

  // ready
  if (connectKey && !isConnected(account, connectKey, user?.uid)) {
    showView("connect");
    fillConnect(connectKey);
    $("[data-acct-connect-user]").replaceChildren(userChip(user));
    return;
  }
  if (desktopPort && desktopState) handoffToDesktop(user, account);
  else if (next) {
    $("[data-acct-next]").hidden = false;
    location.replace(next);
  }
  showView("ready");
  renderProfile(user, account);
  // LINE・Kakao だけの人はメールアドレスがない
  $("[data-acct-email]").textContent = user.email || "";
  { const c = $("[data-acct-card-email]"); if (c) c.textContent = user.email || "-"; }
  $("[data-acct-email-tile]").textContent = user.email || t("なし（{name} でログイン）", { name: loginsOf(user).map((k) => LOGIN_PROVIDERS[k].name).join("・") || "-" });
  $("[data-acct-uid]").textContent = user.uid;
  $("[data-acct-created]").textContent = formatDate(toDate(account.createdAt) || toDate(user.metadata?.creationTime));
  { const c = $("[data-acct-card-created]"); if (c) c.textContent = formatDate(toDate(account.createdAt) || toDate(user.metadata?.creationTime)); }
  $("[data-acct-terms]").textContent = t("{version} 版に {date} に同意", { version: account.termsVersion, date: formatDate(toDate(account.termsAgreedAt)) });
  showSection(sectionFromHash());
  renderServices(user, account);
  renderNotices(user, account);
  renderPlan(user);
  renderMcp(user);
  renderSettings();
  renderOverview(user, account);
  renderPrivacyTiles();
  renderLogins(user);
  renderHubIdSecurity(user);
  // V2（新 Auth のセッション）では、登録しているパスキーの一覧とログイン手段を新 Auth（GET /auth/methods）から取って並べる
  if (user && user.isNewAuthSession) {
    newAuthPasskeyList = null;
    newAuthMethodsList = null;
    loadNewAuthPasskeys(user);
    loadNewAuthMethods(user);
  } else {
    newAuthPasskeyList = null;
    renderPasskeyManager(user);
  }
  // LINE・Kakao は api.sk-hub.jp に問い合わせてから、もう一度並べる
  loadExternalLogins(user).then(() => {
    if (current.user !== user) return;
    renderLogins(user);
    linkFromLine(user);
    $("[data-acct-email-tile]").textContent = user.email || t("なし（{name} でログイン）", { name: loginsOf(user).map((k) => LOGIN_PROVIDERS[k].name).join("・") || "-" });
    // 2027-01-02 表示バグ修正: 概要の「ログイン方法」の数とチップも、LINE・Kakao・パスキーを読み込んでから描き直す
    if (current.account) renderOverview(user, current.account);
  });
  // 開発者なら受信箱・記事エディターの項目を出す（config/developers は登録された本人だけが読める）
  (DATA_API_ENABLED
    ? dataRequest("/authz/developer", { auth: true }).then((r) => { if (!r || r.isDeveloper !== true) throw new Error("not-developer"); })
    : getDoc(doc(db, "config", "developers")))
    .then(() => {
      root.querySelectorAll("[data-acct-dev]").forEach((el) => { el.hidden = false; });
      if (location.hash === "#developer") showSection("developer");
    })
    .catch(() => { root.querySelectorAll("[data-acct-dev]").forEach((el) => { el.hidden = true; }); });
}

// ---------- ログインの方法（サインインとセキュリティ） ----------
// つないでいる方法を並べ、つなぐ・外す。最後の 1 つは外せない
// 0F8 の連携確認（checkOf8Link・「連携が切れました」の警告）は 2026-12-20 に削除した（0F8 とのログイン連携を切り離したため）
// SK Hub ID のセキュリティ（設計 3.3）: SK Hub ID の設定画面（/account/id/settings/）への導線
//   SK Hub ID でログインした人のセッションは hub_id: true のクレームを持つので、そのメールアドレスを出す。
//   それ以外のログイン（Google など）では、連携の有無はサーバー（broker）でしか分からないので、SK Hub ID の画面を案内するだけにする
async function renderHubIdSecurity(user) {
  const desc = $("[data-acct-hubid-desc]");
  const note = $("[data-acct-hubid-note]");
  if (!desc) return;
  let claims = {};
  try { claims = (await user.getIdTokenResult()).claims || {}; } catch (e) { claims = {}; }
  if (current.user !== user) return;
  if (claims && claims.hub_id === true) {
    const mail = String(claims.email || user.email || "");
    desc.textContent = mail
      ? t("{email} · 連携中（SK Hub Account にログインできます）", { email: mail })
      : t("連携中（SK Hub Account にログインできます）");
    if (note) note.hidden = true;
  } else {
    desc.textContent = t("SK Hub ID の連携の状態は、SK Hub ID の画面で確認できます。連携済みのときに SK Hub ID でログインすると、ここにメールアドレスが表示されます。");
    if (note) note.hidden = false;
  }
}

function renderLogins(user) {
  const box = $("[data-acct-logins]");
  if (!box) return;
  // V2（新 Auth のセッション）では、つないでいる手段を GET /auth/methods の methods（password を含む）から取る
  const newAuthSession = !!(user && user.isNewAuthSession);
  const methodProviders = newAuthSession && Array.isArray(newAuthMethodsList) ? newAuthMethodsList.map((m) => m.provider) : null;
  const linked = methodProviders ? methodProviders.filter((p) => LOGIN_PROVIDERS[p] && p !== "passkey") : loginsOf(user);
  // 最後の 1 手段かどうか（サーバーの数え方と同じく password も 1 つと数える）
  const linkedTotal = methodProviders ? methodProviders.length : linked.length;
  const keys = availableLogins().concat(linked.filter((k) => !availableLogins().includes(k)));
  box.replaceChildren(...keys.map((key) => {
    const info = LOGIN_PROVIDERS[key];
    const linkedOn = linked.includes(key);
    // パスキーは、いくつ登録しているか（V2 では新 Auth の GET /auth/methods の passkeys から数える）
    const passkeys = key === "passkey"
      ? (newAuthSession ? (newAuthPasskeyList || []).length : (externalLoginsOf(user).find((l) => l.provider === "passkey")?.count || 0))
      : 0;
    const on = linkedOn || (key === "passkey" && newAuthSession && passkeys > 0);
    const row = document.createElement("div");
    row.className = "pv" + (on ? " on" : "");
    const logo = document.createElement("i");
    logo.className = "pv-i acct-login-logo--" + key;
    logo.setAttribute("aria-hidden", "true");
    const name = document.createElement("b");
    name.textContent = info.name;
    const state = document.createElement("em");
    state.className = on ? "on" : "";
    state.textContent = key === "passkey" && on ? t("{n} 個登録しています", { n: passkeys }) : on ? t("ログインに使っています") : t("未追加");
    row.append(logo, name, state);
    const acts = document.createElement("div");
    acts.className = "pv-acts";
    if (on && info.security) {
      const sec = document.createElement("a");
      sec.className = "lnk";
      sec.href = info.security;
      sec.target = "_blank";
      sec.rel = "noopener";
      // SK Hub ID のページは、送り元（リファラ）が *.sk-hub.jp のときだけ中身を出す。
      // ブラウザ任せにせず、origin を送ると明示しておく（地域のサブドメインから開いても案内ページにならないように）
      sec.referrerPolicy = "origin";
      sec.textContent = t("セキュリティ");
      row.appendChild(sec);
    }
    // V2（新 Auth のセッション）のパスキーは、下の一覧（data-acct-pk-mgr）で追加・解除するので、ここにはボタンを出さない
    if (key === "passkey" && newAuthSession) {
      row.appendChild(acts);
      return row;
    }
    // パスキーは、登録したあとも別の端末の分を足せる（新 Auth のセッションでは追加の口が無いので出さない）
    if (key === "passkey" && on && !newAuthSession) acts.appendChild(loginButton(t("追加"), "", async () => {
      await linkLogin(current.user, key);
      renderLogins(current.user);
      message(t("この端末のパスキーを登録しました。次からパスキーでもログインできます。"));
    }));
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pill sm" + (on ? "" : " solid");
    btn.textContent = on ? t("解除") : t("追加");
    // V2 では Google / GitHub（と Microsoft）の後付けリンクに対応（GET /auth/:provider/link）。LINE / Kakao は従来のまま準備中
    const linkReady = !newAuthSession || usesNewAuthLogin(key);
    btn.disabled = (on && linkedTotal <= 1) || (!on && !linkReady);
    if (btn.disabled) btn.title = (!on && !linkReady) ? t("ログインの方法を追加するのは、いま準備中です。") : t("ログインの方法は、少なくとも 1 つ残す必要があります。");
    btn.addEventListener("click", async () => {
      if (busy) return;
      if (on && !confirm(key === "passkey"
        ? t("登録しているパスキーを全部外しますか？ 外したあとは、パスキーではログインできなくなります。")
        : t("{name} でのログインを外しますか？ 外したあとは、{name} ではログインできなくなります。", { name: info.name }))) return;
      setBusy(true, btn);
      try {
        if (on) await unlinkLogin(current.user, key);
        else await linkLogin(current.user, key);
        await current.user.reload();
        if (newAuthSession) await loadNewAuthMethods(current.user);
        else renderLogins(current.user);
        message(on ? t("{name} を外しました", { name: info.name })
          : key === "passkey" ? t("この端末のパスキーを登録しました。次からパスキーでもログインできます。")
          : t("{name} をつなぎました。次から {name} でもログインできます。", { name: info.name }));
      } catch (err) {
        message(errText(err));
      } finally {
        setBusy(false, btn);
      }
    });
    acts.appendChild(btn);
    row.appendChild(acts);
    return row;
  }));
}

// V2（新 Auth のセッション）: 登録しているパスキーの一覧を新 Auth（GET /auth/methods の passkeys）から読み直す
async function loadNewAuthPasskeys(user) {
  const list = await newAuthPasskeys();
  if (current.user !== user) return;
  newAuthPasskeyList = Array.isArray(list) ? list : [];
  renderLogins(user);
  renderPasskeyManager(user);
  // 2027-01-02 表示バグ修正: 概要の「ログイン方法」の数とチップ・安全度も、登録しているパスキーを読み込んでから描き直す
  if (current.account) renderOverview(user, current.account);
}

// V2（新 Auth のセッション）: つないでいるログイン手段（GET /auth/methods の methods）を読み直す
async function loadNewAuthMethods(user) {
  const list = await newAuthMethods();
  if (current.user !== user) return;
  newAuthMethodsList = Array.isArray(list) ? list : null;
  renderLogins(user);
  // 2027-01-02 表示バグ修正: 概要の「ログイン方法」の数とチップも、つないでいる手段を読み込んでから描き直す
  if (current.account) renderOverview(user, current.account);
}

// 登録しているパスキーの一覧・追加・解除（V2: 新 Auth のセッションのときだけ出す）
//   passkeys の id は削除用の短いハッシュ（credential ID ではない）。追加は linkLogin(user, "passkey")
//   （新 Auth の POST /passkey/register/options・verify）、解除は removePasskey(user, id)（DELETE /passkey/:id・最近の再認証が要る）
function renderPasskeyManager(user) {
  const box = $("[data-acct-pk-mgr]");
  if (!box) return;
  if (!(user && user.isNewAuthSession) || !availableLogins().includes("passkey")) { box.hidden = true; box.replaceChildren(); return; }
  box.hidden = false;
  const list = newAuthPasskeyList || [];
  const head = el("div", "acct-pk-mgr-head");
  const title = document.createElement("div");
  title.append(el("b", "", t("登録しているパスキー")), el("small", "", t("{n} 個登録しています", { n: list.length })));
  head.append(title);
  // パスキーは 1 アカウント 10 個まで（_workers/auth の PASSKEY_MAX と同じ）
  if (list.length < 10) {
    const add = el("button", "pill sm solid", t("パスキーを追加"));
    add.type = "button";
    add.addEventListener("click", async () => {
      if (busy) return;
      setBusy(true, add);
      try {
        await linkLogin(current.user, "passkey");
        await loadNewAuthPasskeys(current.user);
        message(t("この端末のパスキーを登録しました。次からパスキーでもログインできます。"));
      } catch (err) {
        message(errText(err));
      } finally {
        setBusy(false, add);
      }
    });
    head.append(add);
  }
  box.replaceChildren(head);
  if (!list.length) {
    box.append(el("p", "acct-pk-empty", t("パスキーは、まだ登録されていません。「パスキーを追加」から、この端末の Face ID や指紋でログインできるようにできます。")));
  } else {
    const ul = el("ul", "acct-pk-items");
    list.forEach((pk) => {
      const li = document.createElement("li");
      const icon = el("span", "ai");
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = '<span class="msr">passkey</span>';
      const label = pk.name || t("パスキー");
      const info = el("div", "acct-pk-info");
      const meta = [t("{date} に登録", { date: formatDate(new Date((Number(pk.created_at) || 0) * 1000)) })];
      if (pk.last_used_at) meta.push(t("最後に使った日 {date}", { date: formatDate(new Date(Number(pk.last_used_at) * 1000)) }));
      info.append(el("b", "", label), el("small", "", meta.join(" · ")));
      const del = el("button", "lnk lnk-btn", t("解除"));
      del.type = "button";
      del.addEventListener("click", async () => {
        if (busy) return;
        if (!confirm(t("このパスキー「{name}」を外しますか？ 外したあとは、このパスキーではログインできなくなります。", { name: label }))) return;
        setBusy(true, del);
        try {
          await removePasskey(current.user, pk.id);
          await loadNewAuthPasskeys(current.user);
          message(t("パスキー「{name}」を外しました。", { name: label }));
        } catch (err) {
          message(errText(err));
          if (err?.code === "sk/passkey-not-found") await loadNewAuthPasskeys(current.user);
        } finally {
          setBusy(false, del);
        }
      });
      li.append(icon, info, del);
      ul.append(li);
    });
    box.append(ul);
  }
  box.append(el("p", "acct-pk-note", t("パスキーは、この端末の Face ID・指紋・画面ロックの解除で使えます。指紋や顔の情報は端末の外に出ません。")));
}

// 「サインインとセキュリティ」の小さなボタン（パスキーの「追加」）
function loginButton(label, extraClass, action) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "pill sm" + (extraClass ? " " + extraClass : "");
  b.textContent = label;
  b.addEventListener("click", async () => {
    if (busy) return;
    setBusy(true, b);
    try {
      await action();
    } catch (err) {
      message(errText(err));
    } finally {
      setBusy(false, b);
    }
  });
  return b;
}

// ---------- プロフィール ----------

function paintAvatar(photoEl, letterEl, p) {
  photoEl.hidden = !p.photo;
  letterEl.hidden = !!p.photo;
  if (p.photo) photoEl.src = p.photo;
  letterEl.textContent = p.letter;
  letterEl.style.background = p.colorValue;
}

function renderProfile(user, account) {
  const p = profileOf(user, account);
  paintAvatar($("[data-acct-photo]"), $("[data-acct-letter]"), p);
  $("[data-acct-name]").textContent = p.name || t("（名前なし）");
  { const c = $("[data-acct-card-name]"); if (c) c.textContent = p.name || "-"; }
  paintAvatar($("[data-acct-pf-photo]"), $("[data-acct-pf-letter]"), p);
  $("[data-acct-pf-name]").textContent = p.name || t("（名前なし）");
  $("[data-acct-pf-name2]").textContent = p.name || t("（名前なし）");
  { const r = regionOf(account); const label = r && REGIONS[r] ? t(REGIONS[r].name) : "-"; $("[data-acct-region-view]").textContent = label; const c = $("[data-acct-card-region]"); if (c) c.textContent = label; }
  $("[data-acct-profile-summary]").textContent = (p.photo ? t("ログインに使っているアカウントの写真") : t("名前の頭文字"));
}

const profileDialog = document.querySelector("[data-acct-profile-dialog]");
const profileForm = profileDialog.querySelector("[data-acct-profile-form]");
const colorsEl = profileDialog.querySelector("[data-acct-colors]");
const COLOR_NAMES = { blue: t("青"), green: t("緑"), amber: t("オレンジ"), violet: t("紫"), pink: t("ピンク"), teal: t("青緑") };
let profileColor = "blue";

Object.entries(PROFILE_COLORS).forEach(([key, value]) => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "acct-color";
  b.dataset.color = key;
  b.style.background = value;
  b.setAttribute("role", "radio");
  b.setAttribute("aria-label", COLOR_NAMES[key]);
  b.title = COLOR_NAMES[key];
  b.addEventListener("click", () => {
    profileColor = key;
    profileForm.elements.avatar.value = "letter";
    previewProfile();
  });
  colorsEl.appendChild(b);
});

// 編集中の内容を上のプレビューに出す
function draftProfile() {
  return { name: profileForm.elements.name.value, avatar: profileForm.elements.avatar.value, color: profileColor };
}
function previewProfile() {
  const { user } = current;
  const p = profileOf(user, { profile: draftProfile() });
  paintAvatar(profileDialog.querySelector("[data-acct-preview-photo]"), profileDialog.querySelector("[data-acct-preview-letter]"), p);
  profileDialog.querySelector("[data-acct-preview-name]").textContent = p.name || t("（名前なし）");
  colorsEl.querySelectorAll(".acct-color").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.color === profileColor)));
  colorsEl.classList.toggle("is-off", profileForm.elements.avatar.value !== "letter");
}

const openProfileEditor = () => {
  const { user, account } = current;
  if (busy || !user) return;
  const saved = (account && account.profile) || {};
  profileForm.elements.name.value = saved.name || "";
  profileForm.elements.name.placeholder = user.displayName || "";
  profileForm.elements.name.maxLength = PROFILE_NAME_MAX;
  // Google の写真がないアカウントは、頭文字だけ
  profileDialog.querySelector("[data-acct-avatar-google]").hidden = !user.photoURL;
  profileForm.elements.avatar.value = saved.avatar === "letter" || !user.photoURL ? "letter" : "google";
  profileColor = PROFILE_COLORS[saved.color] ? saved.color : "blue";
  previewProfile();
  profileDialog.returnValue = "";
  profileDialog.showModal();
};
root.querySelectorAll("[data-acct-edit-profile]").forEach((b) => b.addEventListener("click", openProfileEditor));
profileForm.addEventListener("input", previewProfile);

profileDialog.addEventListener("close", async () => {
  if (profileDialog.returnValue !== "save" || !current.user) return;
  const { user, account } = current;
  const profile = draftProfile();
  const btn = $("[data-acct-edit-profile]");
  setBusy(true, btn);
  try {
    await saveProfile(user, profile);
    const next = { ...account, profile: { name: profile.name.trim(), avatar: profile.avatar, color: profile.color } };
    current = { ...current, account: next };
    renderProfile(user, next);
    renderOverview(user, next);
    rememberAccount(user, next);
    message(t("プロフィールを保存しました。"));
  } catch (err) {
    message(errText(err));
  } finally {
    setBusy(false, btn);
  }
});

// ---------- お知らせ ----------
// SK からの個別のお知らせ（accounts/{UID}/notices）と、サポートのお知らせ（記事の news）を新しい順に並べる。
// 前に開いたとき（noticesSeenAt）より新しいものに印を付け、開いたら既読にする
const NOTICE_MAX = 8;

async function renderNotices(user, account) {
  const list = $("[data-acct-notices]");
  const seen = toDate(account.noticesSeenAt);
  // サポートのお知らせ（日付だけ）は、前に開いた日（まだなら、アカウントを作った日）より後の日付のものを未読にする
  const since = seen || toDate(account.createdAt) || new Date();
  const newsSince = new Date(since.getFullYear(), since.getMonth(), since.getDate() + 1);

  const [personal, news] = await Promise.all([
    (DATA_API_ENABLED
      ? dataRequest("/me/notices?limit=30", { auth: true }).then((r) => (r.notices || []).map((n) => {
          const at = toDate(n.createdAt) || new Date();
          return { source: "sk", id: n.id, at, unread: !seen || at > seen, ...n };
        }))
      : getDocs(query(collection(db, "accounts", user.uid, "notices"), orderBy("createdAt", "desc"), limit(30)))
          .then((snap) => snap.docs.map((d) => {
            const n = d.data();
            const at = toDate(n.createdAt) || new Date();
            return { source: "sk", id: d.id, at, unread: !seen || at > seen, ...n };
          })))
      .catch(() => []),
    (window.SKArticles ? window.SKArticles.load() : Promise.resolve({ articles: [] }))
      .then(({ articles }) => articles.filter((a) => a.type === "news" && a.date).map((a) => {
        const at = new Date(`${a.date}T00:00:00`);
        return { source: "news", id: a.id, at, unread: at >= newsSince, ...a };
      }))
      .catch(() => [])
  ]);

  const items = [...personal, ...news].sort((a, b) => b.at - a.at).slice(0, NOTICE_MAX);
  noticeItems = items.map((n) => ({ source: n.source, node: noticeItem(user, n) }));
  paintNotices();
  const unread = items.filter((n) => n.unread).length;
  const badge = $("[data-acct-unread]");
  badge.hidden = !unread;
  badge.textContent = t("未読 {n} 件", { n: unread });
  const navCount = $("[data-acct-nav-unread]");
  navCount.hidden = !unread;
  navCount.textContent = String(unread);
  $("[data-acct-ov-notices]").textContent = unread ? t("未読 {n} 件", { n: unread }) : t("新しいお知らせはありません");
  // お知らせの項目を開いたら既読にする（印は、このページを開いているあいだは残す）
  noticesToMark = unread || !seen ? user : null;
  if (section === "notices") noticesOpened();
}

// お知らせの一覧: 「すべて・お問い合わせ・サポート」の絞り込みと、空のときの表示
let noticeItems = null;
let noticeFilter = "all";
function paintNotices() {
  const list = $("[data-acct-notices]");
  if (!noticeItems) return;
  const shown = noticeItems.filter((n) => noticeFilter === "all" || n.source === noticeFilter);
  if (!shown.length) {
    const li = el("li", "acct-notice-empty");
    const icon = el("span", "ai big");
    icon.innerHTML = '<span class="msr msr--fill" aria-hidden="true">notifications</span>';
    const link = el("a", "pill sm", t("お問い合わせ"));
    link.href = "https://support.sk-hub.jp/contact/";
    li.append(icon, el("b", null, t("新しいお知らせはありません")), el("small", null, t("お問い合わせへの返事などが届くと、ここに表示されます。")), link);
    list.replaceChildren(li);
  } else {
    list.replaceChildren(...shown.map((n) => n.node));
  }
  root.querySelectorAll("[data-acct-notice-filter]").forEach((b) => b.classList.toggle("on", b.dataset.acctNoticeFilter === noticeFilter));
}
root.querySelectorAll("[data-acct-notice-filter]").forEach((b) => b.addEventListener("click", () => {
  noticeFilter = b.dataset.acctNoticeFilter;
  paintNotices();
}));

let noticesToMark = null;
function noticesOpened() {
  if (!noticesToMark) return;
  const user = noticesToMark;
  noticesToMark = null;
  markNoticesSeen(user).catch(() => {});
  $("[data-acct-nav-unread]").hidden = true;
}

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

function noticeItem(user, n) {
  const li = el("li", `acct-notice${n.unread ? " is-unread" : ""}`);
  const head = el("div", "acct-notice-head");
  head.append(
    el("span", `acct-notice-kind${n.source === "sk" ? " is-sk" : ""}`, n.source === "sk" ? t("SK から") : t("お知らせ")),
    el("time", null, formatDate(n.at))
  );
  if (n.unread) head.appendChild(el("span", "acct-notice-new", t("新着")));
  li.appendChild(head);

  if (n.source === "news") {
    const a = el("a", "acct-notice-title", n.title);
    a.href = `https://support.sk-hub.jp/?a=${encodeURIComponent(n.id)}`;
    li.appendChild(a);
    if (n.summary) li.appendChild(el("p", "acct-notice-body", n.summary));
    return li;
  }

  // お問い合わせへの返事は、見出しをいまの言語で作る（受付番号 = お問い合わせの ID の先頭 8 文字）
  const title = n.kind === "reply" && n.contactId
    ? t("お問い合わせ（受付番号 {id}）への返事", { id: n.contactId.slice(0, 8).toUpperCase() })
    : n.title;
  li.appendChild(el("strong", "acct-notice-title", title));
  li.appendChild(el("p", "acct-notice-body is-full", n.body || ""));
  const del = el("button", "acct-notice-delete", t("削除"));
  del.type = "button";
  del.addEventListener("click", async () => {
    if (!confirm(t("このお知らせを削除しますか？"))) return;
    del.disabled = true;
    try {
      if (DATA_API_ENABLED) await dataRequest(`/me/notices/${encodeURIComponent(n.id)}`, { method: "DELETE", auth: true });
      else await deleteDoc(doc(db, "accounts", user.uid, "notices", n.id));
      noticeItems = noticeItems.filter((x) => x.node !== li);
      paintNotices();
    } catch (err) {
      del.disabled = false;
      message(errText(err));
    }
  });
  li.appendChild(del);
  return li;
}

// ---------- 設定の同期 ----------

// ---------- 概要 ----------

// プラン（SK+・For Teachers）。hub_entitlements を assets/hub/plan.js で読む。読めなかったときは Free として出さず、確認できなかったと出す
// 申し込み・支払いの管理は billing.sk-hub.jp の Worker（_workers/billing/）。公開スイッチ（config/billing.publicOpen）が false のあいだは、
// 開発者（Worker が config/developers で見分ける）だけに、テストモードとして購入ボタンを出す
const BILLING_API = "https://billing.sk-hub.jp";
const PLAN_STATE = {
  none: "ご利用中ではありません", active: "ご利用中です", ending: "ご利用中です（解約の予約済み）", grace: "ご利用中です（お支払いの確認待ち）", expired: "期限が切れました"
};

// billing.sk-hub.jp を呼ぶ。返事の JSON と、HTTP の状態（エラーのときは中身の error を code に入れる）
async function billingCall(path, { method = "GET", body, user } = {}) {
  const headers = {};
  if (body) headers["Content-Type"] = "application/json";
  if (user) headers.Authorization = `Bearer ${await user.getIdToken()}`;
  const res = await fetch(BILLING_API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error || `billing-${res.status}`);
    e.code = data.error || `billing-${res.status}`;
    throw e;
  }
  return data;
}

// 期間の選択肢と金額は、Worker が返す価格の一覧（Stripe の Price と合わせてある）から作る
function planOffers(catalog) {
  const out = {};
  PLAN_KEYS.forEach((plan) => {
    const prices = (catalog || []).filter((p) => p.plan === plan && p.available);
    if (prices.length) out[plan] = { plan, prices };
  });
  return out;
}
const yen = (n) => `¥${Number(n).toLocaleString("ja-JP")}`;
// 地域で通貨が変わる（kr の人はウォン。_workers/billing/ の /billing/status が決める）
const money = (amount, currency) => (currency === "krw" ? `₩${Number(amount).toLocaleString("ko-KR")}` : yen(amount));

// 操作列: 1 つのプランのカードに、そのプランの操作だけを出す（SK+ と For Teachers を 1 か所に詰めない）
//   申し込める（公開中・開発者のテスト）… 期間の切り替え（月額・年額）と「申し込む」
//   いま契約中（購読）…　「お支払いの管理・解約」だけ（公開前でも、解約できないと困る）
//   それ以外（公開前の一般の人）… 「まもなく公開予定です。」の 1 行だけ
// 状態（/billing/status）を取れないときは、押せないボタンを出さず、契約がある人にだけ管理のボタンを出す
async function renderPlanActions(user, plan) {
  const boxes = {};
  PLAN_KEYS.forEach((key) => { boxes[key] = $(`[data-acct-plan-${key}-actions]`); });
  const devTag = $("[data-acct-plan-test]");
  if (!boxes.plus || !boxes.teacher) return;
  const subscribed = (key) => plan.plans[key] && plan.plans[key].source === "subscription";
  let st = null;
  try {
    st = await billingCall("/billing/status", { user });
  } catch (err) {
    // 取れなかった（通信できない・公開スイッチを読めない）。押せないボタンを出さず、下でカードごとに案内する
    st = null;
  }
  if (current.user?.uid !== user.uid) return;
  const offers = st ? planOffers(st.catalog) : {};
  const buyDone = new URLSearchParams(location.search).get("billing") === "done";
  PLAN_KEYS.forEach((key) => {
    const offer = st && st.canPurchase ? offers[key] : null;
    boxes[key].replaceChildren(...planActionRow({ user, key, offer, subscribed: subscribed(key), status: st, buyDone }));
  });
  // テストモードの札は、見出しの横に 1 つだけ（長い説明文はカードに出さない）
  devTag.hidden = !(st && st.testMode);
}

// お試しと、申し込みのあとの案内
function buysLine(trialDays, buyDone) {
  if (buyDone) return t("お申し込みありがとうございます。反映まで少し時間がかかることがあります。表示が変わらないときは、少し待ってから開き直してください。");
  if (trialDays > 0) return t("はじめてのお申し込みは {days} 日間無料です（カードを先に登録します）。いつでも解約でき、期間の終わりまでは使えます。", { days: trialDays });
  return t("いつでも解約でき、期間の終わりまでは使えます。");
}

// 1 つのプランの操作列の中身（要素の配列）
function planActionRow({ user, key, offer, subscribed, status: st, buyDone }) {
  const rows = [];
  if (subscribed) {
    const btn = el("button", "acct-plan-btn acct-plan-btn--portal", t("お支払いの管理・解約"));
    btn.type = "button";
    btn.dataset.acctPlanPortal = "";
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        const r = await billingCall("/billing/portal", { method: "POST", user });
        if (r.url) location.href = r.url;
        else btn.disabled = false;
      } catch (err) {
        btn.disabled = false;
        message(err.code === "no-customer"
          ? t("お支払いの管理を開けませんでした。お申し込みの記録が見つかりません。")
          : t("お支払いの管理を開けませんでした（{code}）", { code: err.code || "-" }));
      }
    });
    rows.push(btn);
    if (!st) rows.push(el("p", "acct-plan-hint", t("お申し込みの状態を確認できませんでした。時間をおいて開き直してください。")));
    return rows;
  }
  if (!offer) {
    // 公開前・一般の人（と、状態を取れなかった人）。大きな枠は作らず、1 行だけ
    const line = el("p", "acct-plan-closed", t("まもなく公開予定です。"));
    line.dataset.acctPlanClosed = "";
    rows.push(line);
    return rows;
  }
  const row = el("div", "acct-plan-offer");
  const seg = el("div", "acct-plan-seg");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", t("{name} の支払いの期間", { name: PLAN_NAMES[key] }));
  const label = (p) => `${t(p.label)} ${money(p.amount, p.currency)}`;
  offer.prices.forEach((p, i) => {
    const b = el("button", "acct-plan-seg-btn", label(p));
    b.type = "button";
    b.dataset.interval = p.interval;
    b.setAttribute("aria-pressed", i === 0 ? "true" : "false");
    b.addEventListener("click", () => {
      seg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    });
    seg.append(b);
  });
  row.append(seg);
  const go = el("button", "acct-plan-btn", t("申し込む"));
  go.type = "button";
  go.addEventListener("click", async () => {
    go.disabled = true;
    const picked = seg.querySelector('button[aria-pressed="true"]');
    try {
      const r = await billingCall("/billing/checkout", { method: "POST", user, body: { plan: offer.plan, interval: picked ? picked.dataset.interval : offer.prices[0].interval } });
      if (r.url) location.href = r.url;
      else go.disabled = false;
    } catch (err) {
      go.disabled = false;
      const map = { "not-open": t("お申し込みはまだ始まっていません。"), disabled: t("このアカウントでは、お申し込みを続けられません。") };
      message(map[err.code] || t("お申し込みの画面を開けませんでした（{code}）", { code: err.code || "-" }));
    }
  });
  row.append(go);
  rows.push(row);
  // お試しの案内は、メインの SK+ のカードにだけ 1 回出す（テストモードでは出さない）
  if (key === "plus" && st && !st.testMode && st.canPurchase) rows.push(el("p", "acct-plan-hint", buysLine(st.trialDays, buyDone)));
  return rows;
}

const PLAN_KEYS = ["plus", "teacher"];
const PLAN_NAMES = { plus: "SK+", teacher: "For Teachers" };

async function renderPlan(user) {
  const set = (key, text, note) => {
    $(`[data-acct-plan-${key}]`).textContent = text;
    $(`[data-acct-plan-${key}-note]`).textContent = note || "";
  };
  try {
    const { myPlan } = await import("/assets/hub/plan.js");
    const plan = await myPlan(user);
    if (current.user?.uid !== user.uid) return;
    $("[data-acct-plan-card]").dataset.state = plan.plans.plus.status;
    $("[data-acct-plan-teacher-card]").dataset.state = plan.plans.teacher.status;
    PLAN_KEYS.forEach((key) => {
      const p = plan.plans[key];
      const until = p.until ? t("{date} まで", { date: formatDate(new Date(p.until)) }) : p.status === "none" ? "" : t("期限なし");
      set(key, t(PLAN_STATE[p.status]), until);
    });
    $("[data-acct-ov-plan]").textContent = plan.plus ? t("SK+ をご利用中です") : plan.teacher ? t("For Teachersをご利用中です") : t("無料プラン（Free）");
    await renderPlanActions(user, plan);
  } catch (err) {
    ["plus", "teacher"].forEach((key) => set(key, t("確認できませんでした")));
    $("[data-acct-ov-plan]").textContent = t("確認できませんでした");
  }
}

// ---------- AI 連携（MCP）: パーソナルトークンの発行・一覧・即失効 ----------
//   SK+ のアカウントだけに表示する（GET https://mcp.sk-hub.jp/api/me/tokens の gate.ok で判定。サーバーも毎リクエスト判定する）
//   トークンの平文は発行の応答に 1 回だけ出る（サーバーには SHA-256 だけ保存）
const MCP_API = "https://mcp.sk-hub.jp";
let mcpTokens = [];
let mcpIssued = "";

async function mcpCall(path, { method = "GET", body } = {}) {
  const { token } = await getAccessToken();
  const headers = {};
  if (token) headers.Authorization = "Bearer " + token;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(MCP_API + path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const e = new Error((data && data.error) || "mcp-" + res.status);
    e.status = res.status;
    e.reason = data && data.reason;
    throw e;
  }
  return data;
}
const mcpWhen = (ms) => (ms == null ? "-" : formatDate(new Date(ms)));
const mcpScopeText = (scopes) => (scopes === "read" ? t("読み取りのみ") : t("読み書き"));

function mcpStatusText(tk) {
  const expired = tk.expiresAt != null && tk.expiresAt <= Date.now();
  if (tk.revokedAt != null) return t("失効済み");
  if (expired) return t("期限切れ");
  if (tk.expiresAt == null) return t("無期限");
  return t("{date} まで", { date: mcpWhen(tk.expiresAt) });
}

function renderMcpTokens() {
  const box = $("[data-acct-mcp-tokens]");
  if (!box) return;
  if (!mcpTokens.length) {
    const p = document.createElement("p");
    p.className = "small";
    p.textContent = t("まだトークンはありません。");
    box.replaceChildren(p);
    return;
  }
  box.replaceChildren(...mcpTokens.map((tk) => {
    const row = document.createElement("div");
    row.className = "dr";
    const k = document.createElement("span");
    k.className = "k";
    k.textContent = tk.name;
    const v = document.createElement("span");
    v.className = "v";
    v.textContent = tk.prefix + "… ・ " + mcpScopeText(tk.scopes) + " ・ " + mcpStatusText(tk) + " ・ " + t("最後に使った日時: {date}", { date: mcpWhen(tk.lastUsedAt) });
    row.append(k, v);
    if (tk.revokedAt == null) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "lnk lnk-btn";
      btn.dataset.acctMcpRevoke = tk.id;
      btn.textContent = t("失効");
      row.append(btn);
    } else {
      const s = document.createElement("span");
      s.className = "lnk";
      s.textContent = t("失効済み");
      row.append(s);
    }
    return row;
  }));
}

async function refreshMcpTokens() {
  const data = await mcpCall("/api/me/tokens");
  mcpTokens = Array.isArray(data && data.tokens) ? data.tokens : [];
  renderMcpTokens();
  return data;
}

async function renderMcp(user) {
  const nav = root.querySelector('[data-acct-nav="mcp"]');
  const sec = $('[data-acct-section="mcp"]');
  if (!nav || !sec) return;
  const hide = () => {
    nav.hidden = true;
    if (section === "mcp") showSection("overview");
  };
  try {
    const data = await refreshMcpTokens();
    if (current.user?.uid !== user.uid) return;
    if (!data || !data.gate || data.gate.ok !== true) { hide(); return; }
    nav.hidden = false;
    const issue = $("[data-acct-mcp-issue]");
    if (issue) issue.hidden = false;
    const gt = $("[data-acct-mcp-gate-text]");
    if (gt) gt.textContent = t("SK+ の特典で使えます。発行したトークンを、AI クライアント（Claude Code など）の Authorization: Bearer に付けて使います。");
    if (location.hash === "#mcp") showSection("mcp");
  } catch (e) {
    hide();
  }
}

// 発行・コピー・失効（画面のボタンは 1 か所で受ける）
(() => {
  const sec = $('[data-acct-section="mcp"]');
  if (!sec) return;
  const createBtn = $("[data-acct-mcp-create]");
  const issuedBox = $("[data-acct-mcp-issued]");
  const issuedValue = $("[data-acct-mcp-token-value]");
  createBtn?.addEventListener("click", async () => {
    if (busy) return;
    const nameInput = $("[data-acct-mcp-name]");
    const name = (nameInput.value || "").trim();
    if (!name) { message(t("トークンの名前を入れてください")); nameInput.focus(); return; }
    const body = { name, scopes: $("[data-acct-mcp-scopes]").value === "read" ? "read" : "read,write" };
    const exp = $("[data-acct-mcp-expires]").value;
    if (exp) body.expiresInDays = Number(exp);
    setBusy(true, createBtn);
    try {
      const made = await mcpCall("/api/me/tokens", { method: "POST", body });
      mcpIssued = made.token;
      issuedValue.textContent = made.token;
      issuedBox.hidden = false;
      nameInput.value = "";
      message(t("トークンを発行しました。この画面を閉じると、トークンは二度と表示できません。"));
      await refreshMcpTokens();
    } catch (err) {
      if (err.reason === "plan") message(t("SK+ のアカウントで使える機能です。"));
      else if (err.reason === "region") message(t("この機能は日本と韓国でのみ使えます。"));
      else if (err.status === 409) message(t("使えるトークンは 10 本までです。使わないものを失効してください。"));
      else if (err.status === 429) message(t("少し時間をおいてから、もう一度お試しください。"));
      else message(t("トークンを発行できませんでした。"));
    } finally {
      setBusy(false, createBtn);
    }
  });
  $("[data-acct-mcp-copy]")?.addEventListener("click", async () => {
    if (!mcpIssued) return;
    try {
      await navigator.clipboard.writeText(mcpIssued);
      message(t("トークンをコピーしました"));
    } catch (e) {
      message(t("コピーできませんでした。表示されたトークンを選んでコピーしてください。"));
    }
  });
  $("[data-acct-mcp-issued-close]")?.addEventListener("click", () => {
    mcpIssued = "";
    issuedValue.textContent = "";
    issuedBox.hidden = true;
  });
  sec.addEventListener("click", async (e) => {
    const btn = e.target.closest && e.target.closest("[data-acct-mcp-revoke]");
    if (!btn || busy) return;
    setBusy(true, btn);
    try {
      await mcpCall("/api/me/tokens/" + encodeURIComponent(btn.dataset.acctMcpRevoke), { method: "DELETE" });
      message(t("トークンを失効しました"));
      await refreshMcpTokens();
    } catch (err) {
      message(t("失効できませんでした。"));
    } finally {
      setBusy(false, btn);
      busyButtons.forEach((b) => { b.disabled = false; });
      busyButtons.clear();
      root.classList.remove("is-busy");
    }
  });
})();

function renderOverview(user, account) {
  const p = profileOf(user, account);
  $("[data-acct-greeting]").textContent = p.name ? t("こんにちは、{name} さん", { name: p.name }) : t("概要");
  const connected = Object.keys(SERVICES).filter((key) => isConnected(account, key, user?.uid)).map((key) => SERVICE_NAMES[key]);
  $("[data-acct-ov-services]").textContent = connected.length
    ? t("{names} に接続しています", { names: connected.join("・") })
    : t("接続しているサービスはありません");
  renderOverviewSettings();
  renderSafety(user, account);
  // 接続中のサービスのアイコンと数、ログイン方法のアイコンと数
  const keys = Object.keys(SERVICES).filter((key) => isConnected(account, key, user?.uid));
  const stack = $("[data-acct-ov-stack]");
  stack.replaceChildren(...keys.slice(0, 5).map((key) => {
    const src = root.querySelector(`[data-acct-service="${key}"] img`);
    const img = document.createElement("img");
    img.alt = "";
    if (src) { img.src = src.getAttribute("src"); if (src.classList.contains("yf")) img.className = "yf"; }
    return img;
  }));
  stack.hidden = !keys.length;
  $("[data-acct-ov-services-n]").textContent = String(keys.length);
  const logins = overviewLoginKeys(user);
  $("[data-acct-ov-chips]").replaceChildren(...logins.map((key) => {
    const chip = document.createElement("i");
    if (key === "password") {
      // SK Hub ID（メール＋パスワード）。ロゴの画像が無いので、鍵のアイコン（ほかのチップと同じ丸）で表す
      chip.className = "acct-login-logo--password";
      chip.title = "SK Hub ID";
      chip.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><path d="M12.65 10A5.99 5.99 0 0 0 7 6c-3.31 0-6 2.69-6 6s2.69 6 6 6a5.99 5.99 0 0 0 5.65-4H17v4h4v-4h2v-4H12.65zM7 14c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2z"/></svg>';
    } else {
      chip.className = "acct-login-logo--" + key;
      chip.title = LOGIN_PROVIDERS[key]?.name || key;
    }
    return chip;
  }));
  $("[data-acct-ov-logins-n]").textContent = String(logins.length);
}

// 概要の「ログイン方法」に並べるキー（チップとその数）。1 つの方法は 1 つと数える（パスキーは何個登録していても 1 つ）
//  ・V2（新 Auth のセッション）: GET /auth/methods の methods（password を含む）＋登録しているパスキーが正（読み込み前は providerData のまま）
//  ・旧 Firebase のセッション: これまでどおり loginsOf(user)（LINE・Kakao・パスキーは loadExternalLogins のあとに足される）
const overviewLoginKeys = (user) => loginKeysForOverview({
  isNewAuthSession: !!(user && user.isNewAuthSession),
  methods: newAuthMethodsList,
  passkeys: newAuthPasskeyList,
  providerData: user && user.providerData,
  legacyKeys: loginsOf(user)
});

// アカウントの安全度: やることの一覧（済んでいるものは ✓、まだのものは「#security」などへのリンク）
function renderSafety(user, account) {
  const items = [
    { done: overviewLoginKeys(user).length > 0, label: t("ログイン方法を設定済み"), href: "#security" },
    { done: !!account.termsAgreedAt, label: t("規約に同意済み"), href: "#privacy" },
    { done: !!regionOf(account), label: t("地域を設定済み"), href: "#settings" }
  ];
  if (availableLogins().includes("passkey")) {
    const count = user && user.isNewAuthSession
      ? (newAuthPasskeyList || []).length
      : (externalLoginsOf(user).find((l) => l.provider === "passkey")?.count || 0);
    const has = count > 0;
    items.push({ done: has, label: has ? t("パスキーを登録済み") : t("パスキーを登録する"), href: "#security", tag: t("おすすめ") });
  }
  const done = items.filter((i) => i.done).length;
  const left = items.length - done;
  const box = $("[data-acct-safety]");
  box.dataset.state = left ? "todo" : "done";
  $("[data-acct-safety-ring]").style.setProperty("--p", String(Math.round((done / items.length) * 100)));
  $("[data-acct-safety-arc]").setAttribute("stroke-dasharray", `${Math.round((done / items.length) * 327)} 327`);
  $("[data-acct-safety-count]").textContent = left ? `${done}/${items.length}` : t("良好");
  $("[data-acct-safety-bar]").style.width = `${Math.round((done / items.length) * 100)}%`;
  $("[data-acct-safety-sub]").textContent = left ? t("あと {n} つで完了です", { n: left }) : t("すべて設定済みです");
  const list = $("[data-acct-safety-list]");
  list.replaceChildren(...items.map((i) => {
    const li = document.createElement("li");
    li.className = i.done ? "ok" : "";
    const mark = document.createElement("i");
    mark.setAttribute("aria-hidden", "true");
    mark.innerHTML = '<span class="msr" aria-hidden="true">check</span>';
    const text = document.createElement("span");
    text.textContent = i.label;
    li.append(mark, text);
    if (!i.done) {
      if (i.tag) {
        const tag = document.createElement("em");
        tag.className = "tl-tag";
        tag.textContent = i.tag;
        text.append(" ", tag);
      }
      const go = document.createElement("a");
      go.className = "lnk";
      go.href = i.href;
      go.textContent = t("設定する");
      li.appendChild(go);
    }
    return li;
  }));
}

function renderOverviewSettings() {
  const code = I18N.stored() || "ja";
  const lang = (I18N.LANGS.find((l) => l.code === code) || I18N.LANGS[0]).name;
  let at = 0;
  try { at = Number(localStorage.getItem(SYNC_AT_KEY) || 0); } catch (e) { at = 0; }
  $("[data-acct-ov-settings]").textContent = at
    ? t("表示言語: {lang} · 最後の同期: {time}", { lang, time: new Date(at).toLocaleString(I18N.locale) })
    : t("表示言語: {lang}", { lang });
}

// ---------- プライバシー（このブラウザのアクセス解析・サポートID） ----------

function renderPrivacyTiles() {
  const a = window.SKAnalytics;
  const tile = $("[data-acct-analytics]");
  tile.hidden = !(a && a.enabled());
  if (a && a.enabled()) {
    const c = a.choice();
    $("[data-acct-analytics-state]").textContent = c === "granted" ? t("許可しています")
      : c === "denied" ? t("許可していません") : t("まだ選んでいません");
  }
  let id = "";
  try { id = localStorage.getItem("skhub_uuid") || ""; } catch (e) { id = ""; }
  $("[data-acct-support-id-value]").textContent = id || t("（まだありません）");
  $("[data-acct-support-id]").disabled = !id;
}

$("[data-acct-analytics]").addEventListener("click", () => { if (window.SKAnalytics) window.SKAnalytics.open(); });
document.addEventListener("sk:analytics", renderPrivacyTiles);

$("[data-acct-support-id]").addEventListener("click", async () => {
  const id = $("[data-acct-support-id-value]").textContent;
  const note = $("[data-acct-support-id-note]");
  try {
    await navigator.clipboard.writeText(id);
    note.textContent = t("コピーしました。");
  } catch (e) {
    note.textContent = t("コピーできませんでした。ID を長押しか選択してコピーしてください。");
  }
});

// ---------- 地域 ----------
// 地域の選択肢を並べる。提供していない地域は「まだ提供していません」と添える（設定では選べない）
function fillRegionSelect(select, withPlaceholder, guess) {
  select.replaceChildren();
  if (withPlaceholder) {
    const ph = new Option(t("地域を選んでください"), "");
    ph.disabled = true;
    select.appendChild(ph);
  }
  Object.keys(REGIONS).forEach((code) => {
    const r = REGIONS[code];
    const label = r.provided ? t(r.name) : `${t(r.name)}（${t("まだ提供していません")}）`;
    const opt = new Option(label, code);
    if (!r.provided && !withPlaceholder) opt.disabled = true;
    select.appendChild(opt);
  });
  select.value = withPlaceholder ? (REGIONS[guess] ? guess : "") : select.value;
}
function regionChoiceOk() {
  const code = $("[data-acct-region]").value;
  return !!REGIONS[code] && REGIONS[code].provided;
}
function updateRegionNote() {
  const code = $("[data-acct-region]").value;
  const note = $("[data-acct-region-note]");
  if (code && REGIONS[code] && !REGIONS[code].provided) {
    note.textContent = t("この地域では、いまは SK Hub Account を作れません。提供する地域は、これから広げていく予定です。");
    note.classList.add("is-error");
  } else {
    note.textContent = t("地域によって、使えるサービスがちがいます。");
    note.classList.remove("is-error");
  }
}
$("[data-acct-region]").addEventListener("change", () => {
  updateRegionNote();
  $("[data-acct-register]").disabled = !canRegister() || busy;
});
$("[data-acct-region-set]").addEventListener("change", async (e) => {
  const select = e.currentTarget;
  const code = select.value;
  if (busy || !current.user || !REGIONS[code]) return;
  setBusy(true, select);
  try {
    await saveRegion(current.user, code);
    current.account = { ...current.account, region: code };
    message(t("地域を変えました。"));
  } catch (err) {
    message(errText(err));
    select.value = regionOf(current.account) || "";
  } finally {
    setBusy(false, select);
  }
});

function renderSettings() {
  const select = $("[data-acct-lang]");
  if (!select.options.length) {
    I18N.LANGS.forEach((l) => select.appendChild(new Option(l.name, l.code)));
  }
  select.value = I18N.stored() || "ja";
  const seg = $("[data-acct-lang-seg]");
  seg.replaceChildren(...I18N.LANGS.map((l) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = l.name;
    b.className = l.code === select.value ? "on" : "";
    b.addEventListener("click", () => {
      if (b.classList.contains("on")) return;
      select.value = l.code;
      select.dispatchEvent(new Event("change"));
    });
    return b;
  }));
  const regionSelect = $("[data-acct-region-set]");
  fillRegionSelect(regionSelect, false, "");
  regionSelect.value = regionOf(current.account) || localRegion() || "";
  let at = 0;
  try { at = Number(localStorage.getItem(SYNC_AT_KEY) || 0); } catch (e) { at = 0; }
  $("[data-acct-sync-at]").textContent = at ? new Date(at).toLocaleString(I18N.locale) : "-";
  renderOverviewSettings();
}

$("[data-acct-lang]").addEventListener("change", async (e) => {
  const select = e.currentTarget;
  const code = select.value;
  if (busy || !current.user) return;
  setBusy(true, select);
  try {
    await saveLanguage(current.user, code);
    I18N.setLang(code);
  } catch (err) {
    message(errText(err));
    select.value = I18N.stored() || "ja";
    setBusy(false, select);
  }
});

$("[data-acct-sync]").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  if (busy || !current.user) return;
  setBusy(true, btn);
  try {
    const account = DATA_API_ENABLED
      ? (await dataRequest("/me/account", { auth: true })).account
      : (await getDoc(doc(db, "accounts", current.user.uid))).data();
    const result = await syncSettings(current.user, account);
    if (result.pulled.includes("lang") && (I18N.stored() || "ja") !== I18N.lang) { location.reload(); return; }
    renderSettings();
    message(result.pulled.length ? t("アカウントに保存された設定を、この端末に読み込みました。")
      : result.pushed.length ? t("この端末の設定をアカウントに保存しました。")
        : t("設定はそろっています。"));
  } catch (err) {
    message(errText(err));
  } finally {
    setBusy(false, btn);
  }
});

// 管理コンソールを使っているか（自分の管理グループの端末の数・参加しているグループ）
// ---------- サービス（接続しているものだけ出す） ----------

// サービスごとの文言（接続の確認・接続の解除）
const SERVICE_NAMES = { yfilter: t("Y-FILTER. 管理コンソール"), malu: "MALU", nagi: "Nagi", toolbox: "SK's Toolbox", study: "SK Study", artichoke: "Artichoke Account" };
const SERVICE_TEXT = {
  yfilter: {
    lead: t("このアカウントを管理コンソールに接続すると、端末の設定をまとめて管理できるようになります。"),
    usesTitle: t("管理コンソールが使う情報"),
    uses: [t("表示名とメールアドレス（共同管理者どうしで表示されます）"), t("管理グループ・接続した端末・リクエスト（このアカウントに結び付けて保存します）")],
    note: t("閲覧履歴や検索語は使いません。接続は、アカウントのページの「サービス」からいつでも解除できます。"),
    termsName: t("SK Hub Systems 利用規約"),
    disconnect: t("解除すると、次に管理コンソールを開いたときに、もう一度接続するか確認します。管理グループと接続している端末は、そのまま残ります。"),
    wipe: t("管理コンソールのデータ（管理グループ・接続している端末・リクエスト）も削除する"),
    wipeNote: t("元に戻せません。接続していた端末の Y-FILTER. は、最後に配信された設定のままフィルタリングを続けます")
  },
  malu: {
    lead: t("このアカウントを MALU に接続すると、単語帳が使えるようになり、検索履歴をほかの端末と同期できるようになります。"),
    usesTitle: t("MALU が使う情報"),
    uses: [t("単語帳に保存した言葉"), t("検索履歴（MALU の設定で同期を有効にしたときだけ）")],
    note: t("保存した言葉と検索履歴は、あなただけが見られます。接続は、アカウントのページの「サービス」からいつでも解除できます。"),
    termsName: t("SK 利用規約"),
    disconnect: t("解除すると、単語帳と検索履歴の同期が使えなくなります。保存した言葉と同期した検索履歴は、そのまま残ります。"),
    wipe: t("単語帳と、同期した検索履歴も削除する"),
    wipeNote: t("元に戻せません。端末に保存されている検索履歴は消えません")
  },
  nagi: {
    lead: t("このアカウントを Nagi に接続すると、集中の記録と 1 日の目標を、スマホやパソコンなどのあいだで同期できるようになります。"),
    usesTitle: t("Nagi が使う情報"),
    uses: [t("集中の記録（始めた時刻と、集中した時間）"), t("1 日の目標")],
    note: t("記録は、あなただけが見られます。何の勉強をしたかなどは記録しません。接続は、アカウントのページの「サービス」からいつでも解除できます。"),
    termsName: t("SK 利用規約"),
    disconnect: t("解除すると、記録の同期が止まります。アカウントに保存した記録は、そのまま残ります。"),
    wipe: t("アカウントに保存した集中の記録も削除する"),
    wipeNote: t("元に戻せません。端末に保存されている記録は消えません")
  },
  toolbox: {
    lead: t("このアカウントを SK's Toolbox に接続すると、Todo・Memo・Countdown・Calc の履歴・Toolbox の設定を、スマホやパソコンなどのあいだで同期できるようになります。同期は任意で、Toolbox の設定で始めるまでは何も保存しません。"),
    usesTitle: t("SK's Toolbox が使う情報"),
    uses: [t("同期を始めたアプリのデータ（端末で暗号化したもの）"), t("同期用のパスフレーズが合っているかを確かめるための値（パスフレーズそのものは送りません）")],
    note: t("データは同期用のパスフレーズで暗号化してから保存するので、あなた以外（SK を含みます）は中身を読めません。Memo の画像と Clock は同期しません。接続は、アカウントのページの「サービス」からいつでも解除できます。"),
    termsName: t("SK 利用規約"),
    disconnect: t("解除すると、Toolbox の同期が止まります。アカウントに保存した暗号化されたデータは、そのまま残ります。"),
    wipe: t("アカウントに保存した Toolbox の同期のデータも削除する"),
    wipeNote: t("元に戻せません。端末に保存されている Toolbox のデータは消えません")
  },
  study: {
    lead: t("このアカウントを SK Study に接続すると、先生（指導者）のクラスに参加して、配られた単語帳・小テスト・プリントに取り組み、提出できるようになります。"),
    usesTitle: t("SK Study が使う情報"),
    uses: [t("表示名（参加したクラスの先生に表示されます）"), t("参加しているクラスと、提出した答え・点数・試験中の記録（そのクラスの先生が見られます）")],
    note: t("ひとりで使う単語学習やプリントの記録は、この端末の中だけに保存します。接続は、アカウントのページの「サービス」からいつでも解除できます。"),
    termsName: t("SK 利用規約"),
    disconnect: t("解除すると、新しくクラスに参加したり、提出したりできなくなります。参加しているクラスと提出した答えは、そのまま残ります。"),
    wipe: t("参加しているクラスから抜けて、クラスの一覧も削除する"),
    wipeNote: t("元に戻せません。提出した答えは、先生のクラスに残ります")
  },
  // Artichoke Account（Artichoke Development Group の共通アカウント）。表のログインは Firebase（SK Hub Account）のまま
  artichoke: {
    lead: t("この SK Hub Account を Artichoke Account に接続すると、Artichoke Development Group（SK と Sentaro の共同開発組織）のサービスで使うアカウントを用意できます。"),
    usesTitle: t("Artichoke Account が使う情報"),
    uses: [t("SK Hub Account の ID から作った Artichoke 用の ID"), t("表示名とメールアドレス")],
    note: t("パスワードを新しく決める必要はありません。ログインは、これまでどおり SK Hub Account の方法（Google・GitHub・SK Hub ID・LINE・Kakao・パスキー）のままです。"),
    termsName: t("SK 利用規約"),
    disconnect: t("Artichoke Account との接続を解除します。"),
    wipe: "",
    wipeNote: ""
  }
};
function fillConnect(key) {
  const s = SERVICES[key];
  const text = SERVICE_TEXT[key];
  const icon = $("[data-acct-connect-icon]");
  icon.src = s.icon;
  icon.classList.toggle("yf-tile", key === "yfilter");
  $("[data-acct-connect-title]").textContent = t("{name} で SK Hub Account を使いますか？", { name: SERVICE_NAMES[key] });
  $("[data-acct-connect-lead]").textContent = text.lead;
  $("[data-acct-connect-uses-title]").textContent = text.usesTitle;
  $("[data-acct-connect-uses]").replaceChildren(...text.uses.map((u) => el("li", null, u)));
  $("[data-acct-connect-note]").textContent = text.note;
  const link = `<a href="${s.terms}" target="_blank" rel="noopener">${text.termsName}</a>`;
  $("[data-acct-connect-terms]").innerHTML = t("「許可する」を選ぶと、{terms}に同意したことになります。", { terms: link });
}

function renderServices(user, account) {
  let count = 0;
  Object.keys(SERVICES).forEach((key) => {
    const on = isConnected(account, key, user?.uid);
    if (on) count += 1;
    root.querySelectorAll(`[data-acct-service="${key}"]`).forEach((e) => { e.hidden = !on; });
    root.querySelectorAll(`[data-acct-available="${key}"]`).forEach((e) => { e.hidden = on; });
    // Artichoke Account は Firestore ではなく、この端末に保存した接続の印（時刻はミリ秒）を使う
    const since = SERVICES[key].local
      ? (artichokeConnection(user?.uid)?.connectedAt ? new Date(artichokeConnection(user?.uid).connectedAt) : null)
      : toDate(account.services?.[key]?.connectedAt);
    const at = $(`[data-acct-connected-at="${key}"]`);
    if (at) at.textContent = since ? t("{date} に接続", { date: formatDate(since) }) : "";
  });
  $("[data-acct-no-services]").hidden = count > 0;
  $("[data-acct-connected-title]").hidden = count === 0;
  if (isConnected(account, "yfilter", user?.uid)) renderConsole(user);
  if (isConnected(account, "malu", user?.uid)) renderMalu(user, account);
  if (isConnected(account, "nagi", user?.uid)) renderNagi(user);
  if (isConnected(account, "toolbox", user?.uid)) renderToolbox(user);
  if (isConnected(account, "study", user?.uid)) renderStudy(user);
}

// SK Study: 参加しているクラスの数
async function renderStudy(user) {
  const elStudy = $("[data-acct-study]");
  try {
    const n = STUDY_DATA_API_ENABLED
      ? ((await dataRequest("/me/study/classes", { auth: true })).classes || []).length
      : (await getCountFromServer(collection(db, "accounts", user.uid, "studyClasses"))).data().count;
    elStudy.textContent = n ? t("{n} クラスに参加", { n }) : t("まだクラスに参加していません");
  } catch (e) {
    elStudy.textContent = t("クラスを確認できませんでした");
  }
}

// SK's Toolbox: 同期を始めているか（中身は暗号化されているので、ここでは読めない）
async function renderToolbox(user) {
  const elToolbox = $("[data-acct-toolbox]");
  try {
    if (APPS_DATA_API_ENABLED) {
      elToolbox.textContent = (await appsApi.getToolboxDoc("key"))
        ? t("同期を使っています（暗号化）")
        : t("まだ同期を始めていません");
      return;
    }
    const snap = await getDoc(doc(db, "accounts", user.uid, "toolbox", "key"));
    elToolbox.textContent = snap.exists()
      ? t("同期を使っています（暗号化）")
      : t("まだ同期を始めていません");
  } catch (e) {
    elToolbox.textContent = t("同期の状態を確認できませんでした");
  }
}

// Nagi: 同期している集中の記録の合計と、1 日の目標
async function renderNagi(user) {
  const elNagi = $("[data-acct-nagi]");
  try {
    let data;
    if (APPS_DATA_API_ENABLED) {
      data = await appsApi.getNagi();
      if (!data) { elNagi.textContent = t("まだ同期した記録はありません"); return; }
    } else {
      const snap = await getDoc(doc(db, "accounts", user.uid, "nagi", "data"));
      if (!snap.exists()) { elNagi.textContent = t("まだ同期した記録はありません"); return; }
      data = snap.data();
    }
    const minutes = Math.floor((data.sessions || []).reduce((a, x) => a + (Number(x.m) || 0), 0));
    const h = Math.floor(minutes / 60);
    const total = h ? t("{h}時間{m}分", { h, m: minutes % 60 }) : t("{m}分", { m: minutes });
    elNagi.textContent = `${t("集中した時間 {time}", { time: total })} · ${t("目標 1 日 {m} 分", { m: data.goal })}`;
  } catch (e) {
    elNagi.textContent = t("記録を確認できませんでした");
  }
}

// MALU: 単語帳の言葉の数と、検索履歴の同期
async function renderMalu(user, account) {
  const sync = account.services?.malu?.historySync ? t("検索履歴の同期: オン") : t("検索履歴の同期: オフ");
  const elMalu = $("[data-acct-malu]");
  try {
    const n = APPS_DATA_API_ENABLED
      ? (await appsApi.listMaluWords()).length
      : (await getCountFromServer(collection(db, "accounts", user.uid, "maluWords"))).data().count;
    elMalu.textContent = `${t("単語帳 {n} 語", { n })} · ${sync}`;
  } catch (e) {
    elMalu.textContent = sync;
  }
}

// Artichoke 中央のフォーム版 bootstrap（Safari / iOS ITP 向け）へ、隠しフォームでトップレベル遷移する。
// grant は POST の本文にだけ載せ、URL には出さない（CSP の form-action で中央 Worker を許可している）。
function submitConnectForm(action, fields) {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = action;
  form.style.display = "none";
  for (const [name, value] of Object.entries(fields || {})) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = String(value ?? "");
    form.appendChild(input);
  }
  document.body.appendChild(form);
  form.submit();
}

// 接続の確認: 続ける → 接続してサービスに戻る / キャンセル → アカウントのページ（サービス）
$("[data-acct-connect]").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const { user } = current;
  if (busy || !user || !connectKey) return;
  setBusy(true, btn);
  try {
    const key = connectKey;
    await connectService(user, key);
    // Artichoke Account（local）は、接続できたら Artichoke のアカウント画面へ移り、
    // そのままログイン済み（接続中）で着地させる（next があるときは、これまでどおりそこへ移る）。
    if (SERVICES[key].local) {
      if (next) { location.replace(next); return; }
      const opened = await startArtichokeConnect(user);
      if (!opened.ok) {
        connectKey = "";
        history.replaceState(null, "", `${I18N.path("/account/")}#services`);
        render(current);
        message(t("Artichoke Account と接続しました。Artichoke の画面を開けませんでした。時間をおいて、もう一度お試しください。"));
        setBusy(false, btn);
        return;
      }
      // Cookie が保存されないブラウザ（Safari / iOS ITP）は、中央のフォーム版 bootstrap へ
      if (opened.mode === "form") { submitConnectForm(opened.action, opened.fields); return; }
      location.assign(ARTICHOKE_ACCOUNT_URL);
      return;
    }
    location.replace(next || SERVICES[key].url);
  } catch (err) {
    message(errText(err));
    setBusy(false, btn);
  }
});

$("[data-acct-connect-cancel]").addEventListener("click", () => {
  connectKey = "";
  next = "";
  history.replaceState(null, "", `${I18N.path("/account/")}#services`);
  render(current);
});

// 接続の解除（管理コンソールのデータも消すかを選べる）
const disconnectDialog = document.querySelector("[data-acct-disconnect-dialog]");
const disconnectWipe = disconnectDialog.querySelector("[data-acct-disconnect-wipe]");
let disconnectKey = "";
root.querySelectorAll("[data-acct-disconnect]").forEach((btn) => btn.addEventListener("click", () => {
  if (busy || !current.user) return;
  disconnectKey = btn.dataset.acctDisconnect;
  const text = SERVICE_TEXT[disconnectKey];
  disconnectDialog.querySelector("[data-acct-disconnect-title]").textContent = t("{name} との接続を解除しますか？", { name: SERVICE_NAMES[disconnectKey] });
  disconnectDialog.querySelector("[data-acct-disconnect-text]").textContent = text.disconnect;
  disconnectDialog.querySelector("[data-acct-disconnect-wipe-label]").textContent = text.wipe;
  disconnectDialog.querySelector("[data-acct-disconnect-wipe-note]").textContent = text.wipeNote;
  disconnectDialog.querySelector("[data-acct-disconnect-wipe]").closest("label").hidden = !text.wipe;
  disconnectWipe.checked = false;
  disconnectDialog.returnValue = "";
  disconnectDialog.showModal();
}));

disconnectDialog.addEventListener("close", async () => {
  if (disconnectDialog.returnValue !== "disconnect" || !current.user || !disconnectKey) return;
  const { user, account } = current;
  const btn = root.querySelector(`[data-acct-disconnect="${disconnectKey}"]`);
  setBusy(true, btn);
  try {
    const wipe = disconnectWipe.checked;
    if (wipe && disconnectKey === "yfilter") await deleteConsoleData(user.uid);
    // MALU は、接続を外すと単語帳に書けなくなるので、先に消す（消すのは接続していなくてもできる）
    if (wipe && disconnectKey === "malu") await deleteMaluData(user.uid);
    if (wipe && disconnectKey === "nagi") await deleteNagiData(user.uid);
    if (wipe && disconnectKey === "toolbox") await deleteToolboxData(user.uid);
    if (wipe && disconnectKey === "study") await deleteStudyData(user.uid);
    await disconnectService(user, disconnectKey);
    const services = { ...(account.services || {}) };
    delete services[disconnectKey];
    const updated = { ...account, services };
    current = { ...current, account: updated };
    rememberAccount(user, updated);
    renderServices(user, updated);
    renderOverview(user, updated);
    message(!wipe ? t("接続を解除しました。")
      : disconnectKey === "malu" ? t("接続を解除し、単語帳と同期した検索履歴を削除しました。")
        : disconnectKey === "nagi" ? t("接続を解除し、アカウントに保存した集中の記録を削除しました。")
          : disconnectKey === "toolbox" ? t("接続を解除し、アカウントに保存した Toolbox の同期のデータを削除しました。")
          : t("接続を解除し、管理コンソールのデータを削除しました。"));
  } catch (err) {
    message(errText(err));
  } finally {
    setBusy(false, btn);
  }
});

async function renderConsole(user) {
  const el = $("[data-acct-console]");
  try {
    let devices, teams;
    if (APPS_DATA_API_ENABLED) {
      const [dev, tm] = await Promise.all([appsApi.listMyDevices(), appsApi.listMyTeams()]);
      devices = dev.length;
      teams = tm.filter((x) => x.id !== user.uid).length;
    } else {
      const [own, joined] = await Promise.all([
        getCountFromServer(query(collection(db, "devices"), where("ownerUid", "==", user.uid))),
        getDocs(query(collection(db, "teams"), where("members", "array-contains", user.uid)))
      ]);
      devices = own.data().count;
      teams = joined.docs.filter((d) => d.id !== user.uid).length;
    }
    const others = teams;
    const parts = [];
    if (devices) parts.push(t("端末 {n} 台を管理中", { n: devices }));
    if (others) parts.push(t("ほかの {n} グループの共同管理者", { n: others }));
    el.textContent = parts.length ? parts.join(" · ") : t("端末の設定をまとめて管理できます");
  } catch (e) {
    el.textContent = t("端末の設定をまとめて管理できます");
  }
}

// ---------- 操作 ----------

// ログインのボタン（data-acct-signin="google" | "github" | "microsoft"）。使える方法（/assets/hub/account.js の availableLogins）だけ出す
// 地域のサイトでは、LINE などでのログインは sk-hub.jp で行う、と案内する
if (REGIONAL_HOST) $("[data-acct-regional-note]").hidden = false;
const logins = availableLogins();
root.querySelectorAll("[data-acct-signin]").forEach((btn) => { btn.hidden = !logins.includes(btn.dataset.acctSignin || "google"); });
// SK Hub ID（メール＋パスワード。Firebase Authentication）でログインする。0F8 の SDK の先読みは 2026-12-20 に削除した
const hubIdForm = $("[data-acct-hubid-form]");
if (hubIdForm) {
  const emailInput = hubIdForm.querySelector("[data-acct-hubid-email]");
  const passInput = hubIdForm.querySelector("[data-acct-hubid-password]");
  hubIdForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    const email = emailInput.value.trim();
    const password = passInput.value;
    const btn = hubIdForm.querySelector("[data-acct-hubid-submit]");
    if (!email) { message(t("メールアドレスを入力してください。")); emailInput.focus(); return; }
    if (!password) { message(t("パスワードを入力してください。")); passInput.focus(); return; }
    setBusy(true, btn);
    $("[data-acct-link]").hidden = true;
    try {
      const res = await signInWithHubId(email, password);
      // Phase 6 PR 6-14: 新 Auth でログインしたときは onAuthStateChanged が来ないので、セッションを確かめ直して画面を出す
      if (res && res.viaNewAuth) { watchAccount(render); return; }
      if (res && res.destination === "hub-id") {
        // 未連携: SK Hub ID の画面（連携の案内）へ。理由（同じメールの SK Hub Account がある・新しく作る・連携が外れている）は、
        //   URL に出さず、この 1 回だけ SK Hub ID の画面に渡す
        try { sessionStorage.setItem("skHubIdReason", String(res.reason || "")); } catch (_) { /* 保存できない */ }
        location.assign("/account/id/");
        return;
      }
      // 連携済み: SK Hub Account のセッションに切り替わった（watchAccount が SK Hub Account の画面を出す）
    } catch (err) {
      message(errText(err));
    } finally {
      setBusy(false, btn);
    }
  });
  // 「お忘れですか？」は、専用のパスワード再設定画面（/account/id/reset/）へ移る。入力済みのメールアドレスがあれば ?email=... で渡す
  const forgot = hubIdForm.querySelector("[data-acct-hubid-forgot]");
  if (forgot) forgot.addEventListener("click", (e) => {
    e.preventDefault();
    if (busy) return;
    const email = emailInput.value.trim();
    const url = email ? "/account/id/reset/?email=" + encodeURIComponent(email) : "/account/id/reset/";
    forgot.setAttribute("href", url);
    location.assign(url);
  });
}
// ---------- ログインと新規登録 ----------
// 画面は分けるが、どちらから入っても同じ流れ（はじめての人は「アカウントを作成」、前からある人はそのまま使える）。
// 新規登録ではパスキー（アカウントを作ったあとに登録するもの）と準備中のボタンを出さない。?signup で新規登録から開く
const signedOutView = $('[data-acct-view="signed-out"]');
let signinMode = new URLSearchParams(location.search).has("signup") ? "signup" : "login";
// 説明の文は、使える方法に合わせる（例:「Google か GitHub」）。パスキーは「〜のアカウント」ではないので入れない
const accountNames = logins.filter((k) => k !== "passkey").map((k) => LOGIN_PROVIDERS[k].name);
const accountList = accountNames.length <= 1 ? (accountNames[0] || "Google")
  : t("{a} か {b}", { a: accountNames.slice(0, -1).join(", "), b: accountNames[accountNames.length - 1] });

function setSigninMode(mode, updateUrl) {
  signinMode = mode === "signup" ? "signup" : "login";
  signedOutView.dataset.acctMode = signinMode;
  signedOutView.querySelectorAll(".acct-mode-tab").forEach((tab) => tab.setAttribute("aria-selected", String(tab.dataset.acctModeTab === signinMode)));
  const signup = signinMode === "signup";
  $("[data-acct-signin-lead]").textContent = signup
    ? t("いつもの {names} のアカウントで、SK Hub Account を作れます。パスワードを新しく作る必要はありません。", { names: accountList })
    : t("SK のサービスを、ひとつのアカウントで。前に使った方法でログインしてください。");
  // 地域のサイトでは、パスキーは使えないので、説明にも入れない
  $("[data-acct-signin-note]").textContent = signup
    ? (REGIONAL_HOST
      ? t("選んだアカウントでログインしたあと、規約を確認して同意すると、アカウントができます。")
      : t("選んだアカウントでログインしたあと、規約を確認して同意すると、アカウントができます。パスキーは、アカウントを作ったあとに登録できます。"))
    : (REGIONAL_HOST
      ? t("{names} のアカウントでログインします。", { names: accountList })
      : t("Google・GitHub のアカウント、LINE・Kakao、登録したパスキーでログインします。はじめての方も、この画面からアカウントを作成できます。"));
  $("[data-acct-link]").hidden = true;
  message("");
  if (updateUrl) {
    const url = new URL(location.href);
    if (signup) url.searchParams.set("signup", "1");
    else url.searchParams.delete("signup");
    history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  }
}
signedOutView.querySelectorAll("[data-acct-mode-tab]").forEach((btn) => btn.addEventListener("click", () => {
  if (busy) return;
  setSigninMode(btn.dataset.acctModeTab, true);
  signedOutView.querySelector(`.acct-mode-tab[data-acct-mode-tab="${signinMode}"]`)?.focus();
}));
setSigninMode(signinMode, false);
$("[data-acct-security-lead]").textContent = accountNames.length <= 1 && (accountNames[0] || "Google") === "Google"
  ? t("このアカウントには Google アカウントでログインします。SK がパスワードを発行・保存することはありません。")
  : t("このアカウントには、{names} のアカウントでログインします。SK Hub ID（メール＋パスワード）でもログインでき、そのパスワードは Firebase Authentication が管理します。SK がパスワードを保存することはありません。", { names: accountList });
// ---------- パスキーでログイン（A案: ミニマル・ワンカード） ----------
//   ログイン前の「パスキー」を押すと、中央のモーダル（dialog.acct-pk）を開く。主ボタンで signIn("passkey") を呼ぶ。
//   signIn("passkey") は account.js が分岐する（AUTH_CLIENT_V2 が true なら新 Auth の POST /passkey/login/options・verify、
//   false のあいだは従来の api.sk-hub.jp のパスキー）。X や「別の方法でログイン」で閉じると、元のログイン画面に戻る。
//   エラー・キャンセルはモーダルの中で知らせて、もう一度試せるようにする
const pkDialog = document.querySelector("[data-acct-passkey-dialog]");
const pkContinue = pkDialog.querySelector("[data-acct-pk-continue]");
const pkMsg = pkDialog.querySelector("[data-acct-pk-msg]");
let pkTrigger = null;
let pkRunning = false;
// つぎに開く OS の確認画面の呼び名（端末に合わせる。分からなければ汎用）
function passkeyNextText() {
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod/.test(ua)) return { title: t("つぎに Face ID の確認画面が開きます"), sub: t("「sk-hub.jp」でパスキーを使います") };
  if (/Macintosh/.test(ua)) return { title: t("つぎに Touch ID の確認画面が開きます"), sub: t("「sk-hub.jp」でパスキーを使います") };
  if (/Android/.test(ua)) return { title: t("つぎに指紋・顔認証の確認画面が開きます"), sub: t("「sk-hub.jp」でパスキーを使います") };
  if (/Windows/.test(ua)) return { title: t("つぎに Windows Hello の確認画面が開きます"), sub: t("「sk-hub.jp」でパスキーを使います") };
  return { title: t("つぎに端末の確認画面が開きます"), sub: t("「sk-hub.jp」でパスキーを使います") };
}
function openPasskeyDialog(trigger) {
  pkTrigger = trigger || null;
  pkRunning = false;
  pkContinue.disabled = false;
  pkMsg.hidden = true;
  pkMsg.textContent = "";
  const nx = passkeyNextText();
  pkDialog.querySelector("[data-acct-pk-next-title]").textContent = nx.title;
  pkDialog.querySelector("[data-acct-pk-next-sub]").textContent = nx.sub;
  if (typeof pkDialog.showModal === "function") pkDialog.showModal();
  else pkDialog.setAttribute("open", "");
  // まずモーダル自体にフォーカス（枠は出さない）。Tab で × →「パスキーで続ける」→「別の方法でログイン」へ進める
  try { pkDialog.focus(); } catch (e) { /* そのまま */ }
}
function closePasskeyDialog() {
  if (typeof pkDialog.close === "function" && pkDialog.open) pkDialog.close();
  else pkDialog.removeAttribute("open");
}
pkDialog.addEventListener("close", () => {
  // 閉じたら、元のログイン画面のパスキーに戻す
  try { if (pkTrigger && typeof pkTrigger.focus === "function") pkTrigger.focus(); } catch (e) { /* そのまま */ }
  pkTrigger = null;
  pkRunning = false;
  pkContinue.disabled = false;
});
pkDialog.querySelector("[data-acct-pk-close]").addEventListener("click", closePasskeyDialog);
pkDialog.querySelector("[data-acct-pk-other]").addEventListener("click", closePasskeyDialog);
pkContinue.addEventListener("click", async () => {
  if (busy || pkRunning) return;
  pkMsg.hidden = true;
  pkMsg.textContent = "";
  pkRunning = true;
  setBusy(true, pkContinue);
  $("[data-acct-link]").hidden = true;
  try {
    await signIn("passkey");
    // 成功すると、ログインの状態の見守り（watchAccount）がログイン後の画面に切りかえる
    closePasskeyDialog();
  } catch (err) {
    // キャンセル・失敗はモーダルの中で知らせて、もう一度試せるようにする
    pkMsg.textContent = err?.code === "sk/cancelled"
      ? t("ログインをやめました。もう一度試すか、「別の方法でログイン」から選んでください。")
      : errText(err);
    pkMsg.hidden = false;
  } finally {
    setBusy(false, pkContinue);
    pkRunning = false;
  }
});

root.querySelectorAll("[data-acct-signin]").forEach((btn) => btn.addEventListener("click", async () => {
  if (busy) return;
  const key = btn.dataset.acctSignin || "google";
  // パスキーは、いきなり OS の確認画面を出さず、A案の中央のモーダル（「パスキーで続ける」）を開く
  if (key === "passkey") { openPasskeyDialog(btn); return; }
  // アプリの中の小さなウィンドウでは、ポップアップのログインを使わず、いつものブラウザに切りかえてもらう
  if (desktopInApp && POPUP_LOGINS.includes(key)) {
    location.assign(`http://127.0.0.1:${desktopPort}/switch`);
    return;
  }
  setBusy(true, btn);
  $("[data-acct-link]").hidden = true;
  try {
    await signIn(key);
  } catch (err) {
    if (err?.code === "sk/link-needed") showLinkNeeded(key, err.others || []);
    else message(errText(err));
  } finally {
    setBusy(false, btn);
  }
}));
// 同じメールアドレスで、別の方法の SK Hub Systems アカウントがあるとき: 前に使った方法でログインしてもらい、今回の方法をつなぐ
function showLinkNeeded(key, others) {
  const box = $("[data-acct-link]");
  $("[data-acct-link-text]").textContent = t("このメールアドレスの SK Hub Account は、前に別の方法で作られています。前に使った方法でログインすると、{name} もつないで、次からどちらでもログインできるようにします。", { name: LOGIN_PROVIDERS[key].name });
  const wrap = $("[data-acct-link-buttons]");
  wrap.replaceChildren(...others.map((k) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "acct-google";
    b.textContent = t("{name} でログインしてつなぐ", { name: LOGIN_PROVIDERS[k].name });
    b.addEventListener("click", async () => {
      if (busy) return;
      setBusy(true, b);
      try {
        await signInAndLinkPending(k);
        box.hidden = true;
      } catch (err) {
        message(errText(err));
      } finally {
        setBusy(false, b);
      }
    });
    return b;
  }));
  box.hidden = false;
}

$$("[data-acct-signout], [data-acct-cancel]").forEach((btn) => btn.addEventListener("click", () => signOutAccount()));
$("[data-acct-retry]").addEventListener("click", () => location.reload());

// 規約への同意と（アカウントを作るときは）年齢の確認の両方がそろったら押せる
const canRegister = () => $("[data-acct-agree]").checked && ($("[data-acct-age-row]").hidden || $("[data-acct-age]").checked)
  && ($("[data-acct-region-row]").hidden || regionChoiceOk());
$$("[data-acct-agree], [data-acct-age]").forEach((box) => box.addEventListener("change", () => {
  $("[data-acct-register]").disabled = !canRegister() || busy;
}));

$("[data-acct-register]").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  if (busy || !canRegister() || !current.user) return;
  setBusy(true, btn);
  try {
    // Artichoke Account は、新しく作るときに「Artichoke Account も用意する」を選んでいれば、選択だけで用意する
    let artichoke = ""; // "" = 接続しない / "done" / "error"
    if (current.status === "outdated") await agreeLatestTerms(current.user);
    else {
      await register(current.user, $("[data-acct-region]").value);
      if ($("[data-acct-artichoke-connect]").checked) {
        try { await connectService(current.user, "artichoke"); artichoke = "done"; }
        catch (err) { artichoke = "error"; }
      }
    }
    const account = DATA_API_ENABLED
      ? (await dataRequest("/me/account", { auth: true })).account
      : (await getDoc(doc(db, "accounts", current.user.uid))).data();
    render({ status: "ready", user: current.user, account });
    if (artichoke === "done") message(t("SK Hub Account を作成し、Artichoke Account も用意しました。"));
    if (artichoke === "error") message(t("SK Hub Account は作成しましたが、Artichoke Account と接続できませんでした。あとから「サービス」から接続できます。"));
  } catch (err) {
    message(errText(err));
  } finally {
    setBusy(false, btn);
  }
});

// データのダウンロード
$("[data-acct-export]").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const { user, account } = current;
  if (busy || !user) return;
  setBusy(true, btn);
  try {
    // 日時は ISO 8601、バイト列（Toolbox の暗号文）は Base64 にする（Firestore の Timestamp・Bytes を plain でそろえる）
    const plain = (v) => JSON.parse(JSON.stringify(v, function (k, x) {
      const raw = this[k];
      if (raw && typeof raw.toBase64 === "function") return raw.toBase64();
      if (raw && typeof raw.toDate === "function") return raw.toDate().toISOString();
      return x;
    }));
    let noticesList, maluWordsList, maluHistoryVal, nagiVal, studyList, toolboxMap, inboxVal, userInboxVal, teamsList, devicesList, backupsList;
    if (APPS_DATA_API_ENABLED) {
      // Phase 5-D-1: 新 API（data.sk-hub.jp）から集める。値はもう JSON（日時はミリ秒、暗号文は base64）
      const [noticesRes, words, history, nagi, inbox, tboxes, teams, devices, backups] = await Promise.all([
        appsApi.listNotices(100),
        appsApi.listMaluWords(),
        appsApi.getMaluHistory(),
        appsApi.getNagi(),
        appsApi.getMyTimetableInbox().catch(() => null),
        Promise.all(TOOLBOX_DOCS.map((id) => appsApi.getToolboxDoc(id).catch(() => null))),
        appsApi.listMyTeams().catch(() => []),
        appsApi.listMyDevices().catch(() => []),
        appsApi.listTeamBackups(user.uid).catch(() => [])
      ]);
      noticesList = ((noticesRes && noticesRes.notices) || []).map((n) => ({ ...n }));
      maluWordsList = words.map((w) => ({ word: w.word, dictionary: w.dictionary, addedAt: w.addedAt, ...(w.note != null ? { note: w.note } : {}) }));
      maluHistoryVal = history ? { items: history.items || [], clearedAt: history.clearedAt, updatedAt: history.updatedAt } : null;
      nagiVal = nagi ? { sessions: nagi.sessions || [], goal: nagi.goal, goalUpdatedAt: nagi.goalUpdatedAt, updatedAt: nagi.updatedAt } : null;
      studyList = STUDY_DATA_API_ENABLED
        ? (((await dataRequest("/me/study/classes", { auth: true })).classes || []))
        : (await getDocs(collection(db, "accounts", user.uid, "studyClasses"))).docs.map((d) => ({ id: d.id, ...plain(d.data()) }));
      toolboxMap = {};
      TOOLBOX_DOCS.forEach((id, i) => { if (tboxes[i]) toolboxMap[id] = tboxes[i]; });
      inboxVal = inbox ? { email: inbox.email, tids: inbox.tids || [], joinCode: inbox.joinCode || null, updatedAt: inbox.updatedAt } : null;
      // 招待コードで参加したぶんも、新 API ではメールあての受け取り箱（timetableInbox）の tids に入っている
      userInboxVal = null;
      teamsList = teams.map((tm) => ({ ...tm, role: tm.id === user.uid ? "owner" : "co-admin" }));
      devicesList = devices.map((d) => ({ ...d }));
      backupsList = backups.map((b) => ({ id: b.deviceId, ...b }));
    } else {
      const [teams, devices, notices, maluWords, maluHistory, backups, nagiData, timetableInbox, timetableUserInbox, studyClasses, ...toolboxDocs] = await Promise.all([
        getDocs(query(collection(db, "teams"), where("members", "array-contains", user.uid))),
        getDocs(query(collection(db, "devices"), where("ownerUid", "==", user.uid))),
        getDocs(collection(db, "accounts", user.uid, "notices")),
        getDocs(collection(db, "accounts", user.uid, "maluWords")),
        getDoc(doc(db, "accounts", user.uid, "malu", "history")),
        getDocs(collection(db, "teams", user.uid, "backups")),
        getDoc(doc(db, "accounts", user.uid, "nagi", "data")),
        getDoc(inboxRef()).catch(() => null),
        getDoc(doc(db, "timetableUserInbox", user.uid)).catch(() => null),
        getDocs(collection(db, "accounts", user.uid, "studyClasses")),
        ...TOOLBOX_DOCS.map((id) => getDoc(doc(db, "accounts", user.uid, "toolbox", id)))
      ]);
      noticesList = notices.docs.map((d) => ({ id: d.id, ...plain(d.data()) }));
      maluWordsList = maluWords.docs.map((d) => plain(d.data()));
      maluHistoryVal = maluHistory.exists() ? plain(maluHistory.data()) : null;
      nagiVal = nagiData.exists() ? plain(nagiData.data()) : null;
      studyList = studyClasses.docs.map((d) => ({ id: d.id, ...plain(d.data()) }));
      toolboxMap = Object.fromEntries(toolboxDocs.filter((d) => d.exists()).map((d) => [d.id, plain(d.data())]));
      inboxVal = timetableInbox && timetableInbox.exists() ? plain(timetableInbox.data()) : null;
      userInboxVal = timetableUserInbox && timetableUserInbox.exists() ? plain(timetableUserInbox.data()) : null;
      teamsList = teams.docs.map((d) => ({ id: d.id, role: d.id === user.uid ? "owner" : "co-admin", ...plain(d.data()) }));
      devicesList = devices.docs.map((d) => ({ id: d.id, ...plain(d.data()) }));
      backupsList = backups.docs.map((d) => ({ id: d.id, ...plain(d.data()) }));
    }
    const data = {
      exportedAt: new Date().toISOString(),
      service: "SK Hub Account",
      login: {
        uid: user.uid,
        name: user.displayName,
        email: user.email,
        photoURL: user.photoURL,
        provider: "google.com",
        createdAt: user.metadata?.creationTime,
        lastSignInAt: user.metadata?.lastSignInTime
      },
      // profile（表示名・アイコン）・settings（同期している設定）・noticesSeenAt・seen（利用の記録: タイムゾーンとサポートID）を含む
      account: plain(account),
      notices: noticesList,
      malu: {
        words: maluWordsList,
        syncedHistory: maluHistoryVal
      },
      // Nagi の集中の記録（s = 始めた時刻（ミリ秒）、m = 集中した分）と 1 日の目標
      nagi: nagiVal,
      // SK's Toolbox の同期のデータ（端末で暗号化したもの。同期用のパスフレーズがないと読めません）
      // SK Study で参加しているクラス（提出した答えは、それぞれのクラスの先生のところにあります）
      studyClasses: studyList,
      toolbox: toolboxMap,
      // SK's Toolbox の時間割の配信で、このアカウントのメールアドレスあてに配信された時間割の ID
      timetableInbox: inboxVal,
      // 招待コードで参加して、このアカウントで受け取っている時間割の ID
      timetableUserInbox: userInboxVal,
      yFilterConsole: {
        teams: teamsList,
        devices: devicesList,
        // 自分の端末の設定のバックアップ（ID = 端末の ID）
        backups: backupsList
      }
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `sk-hub-account-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch (err) {
    message(errText(err));
  } finally {
    setBusy(false, btn);
  }
});

// ---------- 削除 ----------
const dialog = document.querySelector("[data-acct-delete-dialog]");
// 「本人の確認ができました」は、LINE・Kakao の画面から戻ってきて出したときだけ
dialog.addEventListener("close", () => { dialog.querySelector("[data-acct-delete-reauthed]").hidden = true; });
const deleteAgree = dialog.querySelector("[data-acct-delete-agree]");
const deleteConfirm = dialog.querySelector("[data-acct-delete-confirm]");
deleteAgree.addEventListener("change", () => { deleteConfirm.disabled = !deleteAgree.checked; });

$("[data-acct-delete]").addEventListener("click", () => {
  if (busy || !current.user) return;
  deleteAgree.checked = false;
  deleteConfirm.disabled = true;
  dialog.returnValue = "";
  dialog.showModal();
});

dialog.addEventListener("close", async () => {
  if (dialog.returnValue !== "delete" || !deleteAgree.checked || !current.user) return;
  const btn = $("[data-acct-delete]");
  const user = current.user;
  setBusy(true, btn);
  const label = btn.querySelector("[data-acct-delete-label]");
  label.textContent = t("削除しています…");
  try {
    // 途中で止まらないように、データを消す前に本人を確認する（つないでいるログインの方法で）
    // LINE・Kakao だけの人は、LINE・Kakao の画面に移動して、このページに戻ってくる（showReturned がもう一度この確認を出す）
    const confirmed = (await confirmIdentity(user, location.origin + location.pathname))?.user || user;
    await deleteServiceData(confirmed.uid);
    // accounts の行（新 API では notices も一緒に）を消す
    if (DATA_API_ENABLED) await dataRequest("/me/account", { method: "DELETE", auth: true });
    else await deleteDoc(doc(db, "accounts", confirmed.uid));
    await deleteLogin(confirmed);
    showView("signed-out");
    message(t("アカウントを削除しました。ご利用ありがとうございました。"));
  } catch (err) {
    message(t("削除できませんでした。{reason}", { reason: errText(err) }));
  } finally {
    label.textContent = t("アカウントを削除");
    setBusy(false, btn);
  }
});

// アカウントのお知らせと、管理コンソールのデータを消す（アカウントの削除）
//   DATA_API_ENABLED（5-B）のときは、お知らせは DELETE /me/account が一緒に消すので、ここでは消さない
async function deleteServiceData(uid) {
  if (!DATA_API_ENABLED) {
    const notices = await getDocs(collection(db, "accounts", uid, "notices"));
    await deleteRefs(notices.docs.map((d) => d.ref));
  }
  await deleteMaluData(uid);
  await deleteNagiData(uid);
  await deleteToolboxData(uid);
  await deleteStudyData(uid);
  await deleteTimetableInbox();
  await deleteConsoleData(uid);
}

// SK's Toolbox の時間割の配信: 自分のメールアドレスあての受け取り箱（配信された時間割の ID の一覧）
const inboxRef = () => doc(db, "timetableInbox", String(current.user?.email || "").toLowerCase() || "-");
//   招待コードで参加した時間割は、アカウント（UID）あての受け取り箱（timetableUserInbox）
async function deleteTimetableInbox() {
  if (APPS_DATA_API_ENABLED) {
    // 新 API: DELETE /me/timetable-inbox（メールあての受け取り箱。Google ログインでない人は 403 なので押し黙る）
    await appsApi.deleteMyTimetableInbox().catch(() => { /* ない・確認していないメールアドレス */ });
    return;
  }
  if (current.user) await deleteRefs([doc(db, "timetableUserInbox", current.user.uid)]).catch(() => { /* ない */ });
  if (!current.user?.email) return;
  await deleteRefs([inboxRef()]).catch(() => { /* ない・確認していないメールアドレス */ });
}

// SK's Toolbox のデータ: 同期した暗号化されたデータと、パスフレーズを確かめるための値
const TOOLBOX_DOCS = ["key", "settings", "todo", "memo", "countdown", "calc", "timetable", "roulette"];
async function deleteToolboxData(uid) {
  if (APPS_DATA_API_ENABLED) {
    // 新 API: DELETE /me/toolbox（7 doc + key を 1 batch で消す wipe）
    await appsApi.wipeToolbox();
    return;
  }
  await deleteRefs(TOOLBOX_DOCS.map((id) => doc(db, "accounts", uid, "toolbox", id)));
}

// SK Study のデータ: 参加しているクラスから抜けて（クラスの名簿から自分を消す）、クラスの一覧を消す
//   クラスが消されている・外されているときは、名簿はもうないので気にしない。提出した答えは先生のクラスに残る
async function deleteStudyData(uid) {
  if (STUDY_DATA_API_ENABLED) {
    // Phase 5-C: /me/study/classes/:cid の DELETE が、プロファイルの結びつけ解除・名簿から外れる・目印の削除を 1 回で行う
    const classes = ((await dataRequest("/me/study/classes", { auth: true })).classes || []);
    for (const c of classes) await dataRequest(`/me/study/classes/${encodeURIComponent(c.id)}`, { method: "DELETE", auth: true }).catch(() => {});
    return;
  }
  const classes = await getDocs(collection(db, "accounts", uid, "studyClasses"));
  for (const c of classes.docs) await deleteRefs([doc(db, "studyClasses", c.id, "members", uid)]).catch(() => {});
  await deleteRefs(classes.docs.map((d) => d.ref));
}

// Nagi のデータ: 同期した集中の記録と目標
async function deleteNagiData(uid) {
  if (APPS_DATA_API_ENABLED) { await appsApi.deleteNagi().catch(() => {}); return; }
  await deleteRefs([doc(db, "accounts", uid, "nagi", "data")]);
}

// MALU のデータ: 単語帳と、同期した検索履歴
async function deleteMaluData(uid) {
  if (APPS_DATA_API_ENABLED) {
    const words = await appsApi.listMaluWords().catch(() => []);
    for (const w of words) await appsApi.deleteMaluWord(w.id).catch(() => {});
    await appsApi.deleteMaluHistory().catch(() => {});
    return;
  }
  const words = await getDocs(collection(db, "accounts", uid, "maluWords"));
  await deleteRefs([...words.docs.map((d) => d.ref), doc(db, "accounts", uid, "malu", "history")]);
}

async function deleteRefs(refs) {
  for (let i = 0; i < refs.length; i += 400) {
    const batch = writeBatch(db);
    refs.slice(i, i + 400).forEach((ref) => batch.delete(ref));
    await batch.commit();
  }
}

// 管理コンソールのデータ: 自分の管理グループ（端末・リクエスト・コード・自分の端末のバックアップ）を消し、ほかのグループからは抜ける
async function deleteConsoleData(uid) {
  if (APPS_DATA_API_ENABLED) {
    // 新 API: 自分のグループは DELETE /teams/:uid（端末・リクエスト・コード・招待・バックアップも一緒に消える）、
    //   ほかのグループからは POST /teams/:id/leave で抜ける
    const teams = await appsApi.listMyTeams().catch(() => []);
    for (const tm of teams) {
      if (tm.id === uid) await appsApi.deleteTeam(uid).catch(() => {});
      else await appsApi.leaveTeam(tm.id).catch(() => {});
    }
    return;
  }
  const owned = await Promise.all([
    getDocs(query(collection(db, "devices"), where("ownerUid", "==", uid))),
    getDocs(query(collection(db, "requests"), where("ownerUid", "==", uid))),
    getDocs(query(collection(db, "pairingCodes"), where("ownerUid", "==", uid))),
    getDocs(query(collection(db, "teamInvites"), where("teamId", "==", uid))),
    getDocs(collection(db, "teams", uid, "backups"))
  ]);
  await deleteRefs(owned.flatMap((snap) => snap.docs.map((d) => d.ref)));

  const teams = await getDocs(query(collection(db, "teams"), where("members", "array-contains", uid)));
  for (const team of teams.docs) {
    if (team.id === uid) continue;
    await updateDoc(team.ref, { members: arrayRemove(uid), [`memberInfo.${uid}`]: deleteField() });
  }
  const own = await getDoc(doc(db, "teams", uid));
  if (own.exists()) await deleteDoc(own.ref);
}

// ヘッダーのメニューの「ログアウト」（/account/?signout=1）
if (new URLSearchParams(location.search).has("signout")) {
  // 2027-01-02 表示バグ修正: account.sk-hub.jp からログアウトしたときは、sk-hub.jp に残った旧 Firebase セッションも消すため、
  //   https://sk-hub.jp/login/?signout=1&from=account に 1 回だけ寄り道する（signOutAccount の中）。
  //   寄り道して届いたページ（from=account）では寄り道しない（ループしない）
  const fromPeer = isSignOutRelayArrival(location.search);
  history.replaceState(null, "", location.hostname === "account.sk-hub.jp" ? "/" : I18N.path("/account/")); // account.sk-hub.jp では / がアカウントのページ（/account/ だと二重になる）
  // sk-hub.jp から ?signout=1&next=… で来たとき（ログイン引き継ぎ）は、ログアウトしたあと next に戻す（next は safeNext が許可したものだけ）
  const back = next;
  signOutAccount({ relay: !fromPeer, next: back }).finally(() => { if (back && /^https:/.test(back)) { location.replace(back); return; } watchAccount(render); });
} else {
  // Artichoke Account の Cookie SSO: 起動時にリダイレクトの結果を処理 → サイレント SSO → SK セッションへのブリッジ（UID 一致ガード）
  bootArtichokeSso({ getSkUser: currentUser, signInWithCustomToken: signInWithSkCustomToken }).catch(() => {});
  watchAccount(render);
}

// ページを移ってログインした（iPhone の PWA など）ときの結果。失敗していれば、その理由を出す
redirectResult.then((r) => { if (r && r.error) message(errText(r.error)); }).catch(() => {});
// ログインの画面に移ったのに、戻ってきたときログインしていない（iPhone の PWA では、ログインの画面が別に開いて、ログインがこのアプリに戻らないことがある）
try {
  if (sessionStorage.getItem("sk_redirect_login") === "1") {
    sessionStorage.removeItem("sk_redirect_login");
    setTimeout(() => { if (current.status === "signed-out") message(t("ログインが、このアプリに戻りませんでした。Safari で sk-hub.jp を開いてログインするか、もう一度お試しください。")); }, 2500);
  }
} catch (e) { /* 読めなくてもよい */ }
