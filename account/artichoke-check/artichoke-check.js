// Artichoke 連携チェック（テスト画面・/account/artichoke-check/）
//   SK Hub Account と Artichoke Account がつながっているかを、次の5つから確認する（読み取りだけ。接続・変更はしない）。
//     1. SK Hub のログイン（このブラウザの Firebase セッション）… assets/hub/account.js の watchAccount
//     2. この端末の接続印（localStorage の skhub_artichoke）… assets/hub/artichoke-core.js の readArtichokeConnection
//     3. SK 系列アダプタの health（GET https://artichoke.sk-hub.jp/v1/artichoke/health）
//     4. アダプタの接続口の生存確認（POST /v1/shadow/sso-grant を認証なしで。401 invalid_token が正常）
//     5. 中央 Artichoke の Cookie SSO セッション（GET https://artichoke-account.artichoke-dg.workers.dev/v1/sso/session・credentials 付き）
import { watchAccount } from "/assets/hub/account.js";
import { ARTICHOKE_ADAPTER, ARTICHOKE_STORE_KEY, readArtichokeConnection } from "/assets/hub/artichoke-core.js";

const CENTRAL = "https://artichoke-account.artichoke-dg.workers.dev";
const $ = (sel, root = document) => root.querySelector(sel);
const text = (sel, value) => { document.querySelectorAll(sel).forEach((e) => { e.textContent = value == null || value === "" ? "-" : String(value); }); };
const card = (key) => document.querySelector(`[data-ach-card="${key}"]`);

function setBadge(key, label, state) {
  const el = card(key) && $("[data-ach-badge]", card(key));
  if (!el) return;
  el.textContent = label;
  el.dataset.state = state;
  card(key).dataset.state = state;
}
function setDetail(key, msg) { const el = card(key) && $(".ach-detail", card(key)); if (el) el.textContent = msg; }

function fmtDate(ms) {
  if (!ms) return "-";
  try { return new Date(ms).toLocaleString("ja-JP", { year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" }); } catch (e) { return String(ms); }
}
function countFlags(obj) {
  if (!obj || typeof obj !== "object") return null;
  const keys = Object.keys(obj);
  const on = keys.filter((k) => obj[k] === true);
  const off = keys.filter((k) => obj[k] !== true);
  return { all: keys.length, on: on.length, off };
}

async function request(url, init = {}, ms = 9000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal, cache: "no-store" });
    let body = null;
    try { body = await res.json(); } catch (e) { /* JSON でない */ }
    return { ok: res.ok, status: res.status, body };
  } catch (e) {
    return { ok: false, status: 0, body: null, error: e && e.name === "AbortError" ? "timeout" : String((e && e.message) || e) };
  } finally { clearTimeout(timer); }
}

// ---------- 1. SK Hub のログイン ＋ 2. この端末の接続印 ----------
const state = { watch: "checking", user: null, account: null, conn: null };

function readConn() {
  try { return readArtichokeConnection(localStorage, ""); } catch (e) { return null; }
}

function renderLogin() {
  const { watch, user, account } = state;
  if (watch === "checking") {
    setBadge("login", "確認中", "checking"); text("[data-ach-login-status]", "確認中…"); return;
  }
  if (!user) {
    setBadge("login", "未ログイン", "warn");
    text("[data-ach-login-status]", "ログインしていません");
    text("[data-ach-uid]", "-"); text("[data-ach-email]", "-"); text("[data-ach-expected-id]", "-");
    setDetail("login", watch === "error" ? "ログインの状態を確認できませんでした。時間をおいて開き直してください。" : "このブラウザは SK Hub にログインしていません。ログインすると、Artichoke との連携を判定できます。");
    return;
  }
  const uid = user.uid || "";
  text("[data-ach-uid]", uid || "-");
  text("[data-ach-email]", user.email || "-");
  text("[data-ach-expected-id]", uid ? "sk_" + uid.toLowerCase() : "-");
  const statusLabel = { ready: "ログイン中", outdated: "ログイン中（規約の同意が必要）", unregistered: "ログイン中（SK Hub Account 未作成）", unavailable: "この地域では使えません", error: "状態を確認できませんでした" }[watch] || "ログイン中";
  setBadge("login", watch === "ready" ? "ログイン中" : "要確認", watch === "ready" ? "ok" : "warn");
  text("[data-ach-login-status]", statusLabel);
  setDetail("login", watch === "ready"
    ? "SK Hub Account にログインしています。Artichoke に接続すると、この uid から下の「予定している Artichoke ID」（sk_ + uid の小文字）の裏アカウントが用意されます。" + (account && account.services && Object.keys(account.services).length ? ` 接続中のサービス: ${Object.keys(account.services).join("・")}` : "")
    : "ログインしていますが、SK Hub Account をそのままは使えない状態です。アカウントのページで確かめてください。");
}

function renderConnection() {
  const conn = state.conn;
  if (conn) {
    setBadge("connection", "つながっています", "ok");
    text("[data-ach-conn-status]", "あり（この端末に保存されています）");
    text("[data-ach-shadow-id]", conn.shadowId || "-");
    text("[data-ach-connected-at]", fmtDate(conn.connectedAt));
    text("[data-ach-created]", conn.created ? "新しく作りました" : "もとからあったものを使っています");
    text("[data-ach-conn-uid]", conn.uid || "（なし）");
    setDetail("connection", "この端末（ブラウザ）の localStorage に、Artichoke との接続の印があります。印は端末ごとなので、別の端末やブラウザでは、また接続が必要です。");
  } else {
    setBadge("connection", "つながっていません", "ng");
    text("[data-ach-conn-status]", "なし");
    text("[data-ach-shadow-id]", "-"); text("[data-ach-connected-at]", "-"); text("[data-ach-created]", "-"); text("[data-ach-conn-uid]", "-");
    setDetail("connection", "この端末（ブラウザ）には、Artichoke との接続の印（localStorage の " + ARTICHOKE_STORE_KEY + "）がありません。接続するとここに Artichoke ID と日時が出ます。");
  }
}

function renderVerdict() {
  const box = $("[data-ach-verdict]");
  const set = (st, label, heading, sub) => {
    box.dataset.state = st;
    const b = $("[data-ach-verdict-badge]", box); b.dataset.state = st; b.textContent = label;
    $("[data-ach-verdict-text]", box).textContent = heading;
    $("[data-ach-verdict-sub]", box).textContent = sub;
  };
  if (state.watch === "checking") { set("checking", "確認中", "確認中…", "この端末のログインと、Artichoke の接続印を調べています。"); return; }
  const user = state.user, conn = state.conn;
  if (!user) {
    if (conn) set("warn", "未ログイン", "接続の印はありますが、未ログインです", "この端末には Artichoke の接続印（" + conn.shadowId + "）があります。SK Hub にログインすると、今のアカウントのものか確かめられます。");
    else set("warn", "未ログイン", "判定できません", "SK Hub にログインすると、Artichoke との連携を判定できます。");
    return;
  }
  if (conn && (!conn.uid || conn.uid === user.uid)) {
    set("ok", "接続中", "つながっています", `SK Hub Account（${user.uid}）と Artichoke Account（${conn.shadowId}）が、この端末でつながっています。`);
    return;
  }
  if (conn && conn.uid !== user.uid) {
    set("ng", "別アカウントの印", "つながっていません", `この端末の接続印は別の SK Hub Account（${conn.uid}）のものです。今のアカウント（${user.uid}）には接続の印がありません。`);
    return;
  }
  set("ng", "未接続", "つながっていません", "SK Hub Account にはログインしていますが、この端末には Artichoke の接続印がありません。アカウントの「サービス」の Artichoke Account から接続できます。");
}

// ---------- 3. SK 系列アダプタ ----------
async function checkAdapter() {
  const r = await request(ARTICHOKE_ADAPTER + "/v1/artichoke/health", { credentials: "omit" });
  const b = r.body;
  if (r.status >= 200 && r.status < 300 && b && b.ok === true) {
    setBadge("adapter", "つながっています", "ok");
    text("[data-ach-adapter-ok]", "ok: true");
    text("[data-ach-adapter-service]", `${b.service || "-"} ・ 系列 ${b.series_id || "-"}`);
    text("[data-ach-adapter-db]", b.bindings && b.bindings.db ? "あり" : "なし");
    const sec = countFlags(b.secretsConfigured);
    text("[data-ach-adapter-secrets]", sec ? (sec.off.length ? `未設定あり（${sec.on}/${sec.all}）: ${sec.off.join("・")}` : `すべて設定済み（${sec.on}/${sec.all}）`) : "-");
    const fb = countFlags(b.firebaseConfigured);
    text("[data-ach-adapter-firebase]", fb ? (fb.off.length ? `未設定あり（${fb.on}/${fb.all}）: ${fb.off.join("・")}` : `すべて設定済み（${fb.on}/${fb.all}）`) : "-");
    setDetail("adapter", "SK 系列アダプタは応答しています。SK Hub Account から Artichoke 用の裏アカウント（sk_<uid>）を用意する係で、DB・シークレット・Firebase の設定がそろっています。");
  } else {
    setBadge("adapter", "つながっていません", "ng");
    text("[data-ach-adapter-ok]", r.status ? `ok ではありません（HTTP ${r.status}）` : `取得できませんでした（${r.error || "network"}）`);
    text("[data-ach-adapter-service]", "-"); text("[data-ach-adapter-db]", "-"); text("[data-ach-adapter-secrets]", "-"); text("[data-ach-adapter-firebase]", "-");
    setDetail("adapter", "SK 系列アダプタの health を取得できませんでした。時間をおいて「もう一度確認」を押してください。");
  }
}

// ---------- 4. アダプタの接続口（認証なしの生存確認） ----------
async function checkGrant() {
  const r = await request(ARTICHOKE_ADAPTER + "/v1/shadow/sso-grant", { method: "POST", credentials: "omit" });
  const code = (r.body && r.body.error && r.body.error.code) || (r.body && r.body.code) || "";
  text("[data-ach-grant-status]", r.status ? `HTTP ${r.status}` : "応答なし");
  text("[data-ach-grant-code]", code || "-");
  if (r.status === 401 && code === "invalid_token") {
    setBadge("grant", "生きています", "ok");
    text("[data-ach-grant-verdict]", "正常（認証が必要という応答）");
    setDetail("grant", "ID トークンを付けずに呼ぶと 401 invalid_token が返りました。接続口は生きています。何も作成・変更していません。");
  } else if (r.status) {
    setBadge("grant", "要確認", "warn");
    text("[data-ach-grant-verdict]", `想定と違う応答（HTTP ${r.status}）`);
    setDetail("grant", "401 invalid_token ではなく、ほかの応答が返りました。");
  } else {
    setBadge("grant", "確認できません", "warn");
    text("[data-ach-grant-verdict]", `届きませんでした（${r.error || "network"}）`);
    setDetail("grant", "アダプタの接続口に届きませんでした。時間をおいて「もう一度確認」を押してください。");
  }
}

// ---------- 5. 中央 Artichoke（Cookie SSO セッション） ----------
async function checkCentral() {
  const r = await request(CENTRAL + "/v1/sso/session", { credentials: "include" });
  const b = r.body;
  if (r.status >= 200 && r.status < 300 && b && b.ok === true) {
    setBadge("central", "つながっています", "ok");
    text("[data-ach-central-ok]", "ok: true");
    text("[data-ach-central-session]", b.authenticated ? "あり（このブラウザは Artichoke にログイン中）" : "なし");
    const c = b.consent || {};
    text("[data-ach-central-consent]", c.agreed ? `同意済み（版 ${c.policy_version || "-"}）` : `未同意（いまの版 ${c.current_policy_version || "-"}）`);
    text("[data-ach-central-form]", b.form_bootstrap ? "対応（bootstrap-form）" : "-");
    setDetail("central", b.authenticated
      ? "中央 Artichoke の Cookie SSO セッションが、このブラウザにあります。"
      : "中央 Artichoke は応答しています。このブラウザには中央の Cookie SSO セッションはありません（Artichoke に接続すると作られます）。");
  } else {
    setBadge("central", r.status ? "つながっていません" : "確認できません", r.status ? "ng" : "warn");
    text("[data-ach-central-ok]", r.status ? `ok ではありません（HTTP ${r.status}）` : `取得できませんでした（${r.error || "network"}）`);
    text("[data-ach-central-session]", "-"); text("[data-ach-central-consent]", "-"); text("[data-ach-central-form]", "-");
    setDetail("central", "中央 Artichoke のセッションを取得できませんでした（この環境からは通信先を読めないことがあります）。");
  }
}

// ---------- まとめ ----------
let running = false;
async function runRemoteChecks() {
  if (running) return;
  running = true;
  const btn = $("[data-ach-refresh]");
  if (btn) btn.disabled = true;
  state.conn = readConn();
  renderConnection();
  renderVerdict();
  await Promise.all([checkAdapter(), checkGrant(), checkCentral()]);
  text("[data-ach-updated]", "最終確認: " + new Date().toLocaleTimeString("ja-JP"));
  running = false;
  if (btn) btn.disabled = false;
}

function init() {
  const btn = $("[data-ach-refresh]");
  if (btn) btn.addEventListener("click", runRemoteChecks);
  document.addEventListener("skhub:account", () => { state.conn = readConn(); renderConnection(); renderVerdict(); });
  watchAccount((res) => {
    state.watch = res.status;
    state.user = res.user || null;
    state.account = res.account || null;
    state.conn = readConn();
    renderLogin();
    renderConnection();
    renderVerdict();
  });
  runRemoteChecks();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
