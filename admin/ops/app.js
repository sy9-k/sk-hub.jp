// SK Hub 管理コンソール（https://admin.sk-hub.jp/ops/）— 非公開・noindex
//
// ログインは Firebase Auth（y-filter-systems）の Google プロバイダだけ。取得した ID トークンを
// Authorization: Bearer <token> で Worker（https://pickle-bridge.sk-hub.jp）へ送る。
// 許可されたメールかどうかの判定は Worker 側（/api/messages が 403 を返す）。403 なら履歴は出さずログアウトする。
//
// ・未ログイン時は Google ログインボタンだけ（履歴・API レスポンスは一切見せない）
// ・30 秒ごとに自動更新（タブが非表示のあいだは止める）。手動の「更新」ボタンもある
// ・各ユーザーメッセージに状態を出す: status === "replied" →「返信済み」、それ以外 →「確認待ち」
// ・メッセージは textContent で描画する（HTML として解釈しない）
// ・レイアウト: ヘッダーは白地・控えめ。管理システムの返信は吹き出しなしの白地テキスト、
//   ユーザー送信は淡い青灰の角丸ボックス、下に丸い送信ボタン（↑）のある白カードの入力欄
import { getApps, initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { firebaseConfig } from "/y-filter/firebase-config.js";

// 本番の Worker は pickle-bridge.sk-hub.jp。ローカル（localhost / 127.0.0.1）では
// 同じオリジンの /api/* を使う（テスト用の静的サーバーが Worker へ中継する）
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const API_BASE = LOCAL_HOSTS.includes(location.hostname) ? "" : "https://pickle-bridge.sk-hub.jp";
const POLL_MS = 30000;
const MAX_TEXT = 4000;
const APP_NAME = "pickle-bridge";
const AGENT_NAME = "管理システム";

const $ = (id) => document.getElementById(id);
const checkingView = $("checking-view");
const loginView = $("login-view");
const chatView = $("chat-view");
const loginBtn = $("google-login");
const loginError = $("login-error");
const logoutBtn = $("logout-btn");
const messagesEl = $("messages");
const refreshBtn = $("refresh-btn");
const refreshFootBtn = $("refresh-foot-btn");
const statusText = $("status-text");
const form = $("send-form");
const input = $("send-input");
const sendBtn = $("send-btn");

const app = getApps().find((a) => a.name === APP_NAME) || initializeApp(firebaseConfig, APP_NAME);
const auth = getAuth(app);

let currentUser = null;
let pollTimer = null;
let requestSeq = 0;
let hasRendered = false;
let lastLoadedAt = 0;
let sending = false;
let loginBusy = false;
let renderedMessages = [];
let loginErrorMessage = "";

// ---------- 画面の切り替え ----------

function renderLoginError() {
  loginError.textContent = loginErrorMessage;
  loginError.hidden = !loginErrorMessage;
}

function showLogin() {
  checkingView.hidden = true;
  chatView.hidden = true;
  loginView.hidden = false;
  logoutBtn.hidden = true;
  refreshBtn.hidden = true;
  renderLoginError();
}

function showChat() {
  checkingView.hidden = true;
  loginView.hidden = true;
  chatView.hidden = false;
  logoutBtn.hidden = false;
  refreshBtn.hidden = false;
  renderLoginError();
}

function setLoginError(message) {
  loginErrorMessage = message || "";
  renderLoginError();
}
function hideLoginError() {
  setLoginError("");
}

function setStatus(text, isError = false) {
  statusText.textContent = text;
  statusText.classList.toggle("error", !!isError);
}

function clearMessages() {
  requestSeq++;
  renderedMessages = [];
  hasRendered = false;
  lastLoadedAt = 0;
  messagesEl.replaceChildren();
  setStatus("");
}

// ---------- 表示の小道具 ----------

function pad2(n) { return String(n).padStart(2, "0"); }

function formatClock(ms, withSeconds = false) {
  const d = new Date(ms);
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return withSeconds ? `${hm}:${pad2(d.getSeconds())}` : hm;
}

function formatMessageTime(ms) {
  const d = new Date(ms);
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return sameDay ? formatClock(ms) : `${d.getMonth() + 1}/${d.getDate()} ${formatClock(ms)}`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function isNearBottom() {
  return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 90;
}

function scrollToBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

// ---------- 描画 ----------

const SVG_NS = "http://www.w3.org/2000/svg";

function msrIcon(name, className) {
  const span = document.createElement("span");
  span.className = className ? `msr ${className}` : "msr";
  span.setAttribute("aria-hidden", "true");
  span.textContent = name;
  return span;
}

// コピーアイコン（インラインの SVG。アイコンフォントのサブセットには入っていないので自前で描く）
function copySvg() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "copy-svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.7");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const back = document.createElementNS(SVG_NS, "path");
  back.setAttribute("d", "M8.5 15H5a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 5 3.5h8.5A1.5 1.5 0 0 1 15 5v.5");
  const front = document.createElementNS(SVG_NS, "rect");
  front.setAttribute("x", "9");
  front.setAttribute("y", "9");
  front.setAttribute("width", "11.5");
  front.setAttribute("height", "11.5");
  front.setAttribute("rx", "2.5");
  svg.append(back, front);
  return svg;
}

function buildEmpty() {
  const wrap = el("div", "empty");
  const mark = el("span", "empty-mark");
  mark.append(msrIcon("auto_awesome"));
  wrap.append(
    mark,
    el("h2", "empty-title", "管理者向け連絡コンソール"),
    el("p", "empty-lead", "下の入力欄から連絡内容を送信できます。返信が届くと、ここに表示されます。")
  );
  return wrap;
}

function makeTime(ms, className) {
  const time = document.createElement("time");
  if (className) time.className = className;
  time.dateTime = new Date(ms).toISOString();
  time.textContent = formatMessageTime(ms);
  return time;
}

function buildAgentMessage(m, text) {
  const row = el("div", "msg agent");

  const head = el("div", "agent-head");
  const mark = el("span", "agent-mark");
  mark.append(msrIcon("auto_awesome"));

  const copyBtn = el("button", "copy-btn");
  copyBtn.type = "button";
  copyBtn.setAttribute("aria-label", "返信をコピー");
  copyBtn.title = "コピー";
  copyBtn.append(copySvg(), msrIcon("check", "copy-check"));
  let copyTimer = null;
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(text);
      copyBtn.classList.add("copied");
      copyBtn.setAttribute("aria-label", "コピーしました");
      copyBtn.title = "コピーしました";
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copyBtn.classList.remove("copied");
        copyBtn.setAttribute("aria-label", "返信をコピー");
        copyBtn.title = "コピー";
      }, 1800);
    } catch {
      /* クリップボードが使えない環境では何もしない */
    }
  });

  head.append(mark, el("span", "agent-name", AGENT_NAME), copyBtn, makeTime(m.createdAt, "msg-time"));

  // 返信本文は吹き出しを持たず、白地にそのまま置く（クラス名は既存のまま .bubble）
  row.append(head, el("div", "bubble", text));
  return row;
}

function buildUserMessage(m, text) {
  const row = el("div", "msg user");
  row.append(el("div", "bubble", text));

  const meta = el("div", "msg-meta");
  const replied = m.status === "replied";
  meta.append(el("span", `badge ${replied ? "replied" : "pending"}`, replied ? "返信済み" : "確認待ち"));
  meta.append(makeTime(m.createdAt));
  row.append(meta);
  return row;
}

function renderMessages(messages) {
  const stick = !hasRendered || isNearBottom();
  renderedMessages = messages;
  hasRendered = true;
  messagesEl.replaceChildren();

  if (!messages.length) {
    messagesEl.append(buildEmpty());
    if (stick) scrollToBottom();
    return;
  }

  for (const m of messages) {
    const text = typeof m.text === "string" ? m.text : "";
    messagesEl.append(m.role === "agent" ? buildAgentMessage(m, text) : buildUserMessage(m, text));
  }

  if (stick) scrollToBottom();
}

// ---------- API（Firebase ID トークンを Bearer で送る） ----------

async function apiFetch(path, { method = "GET", body } = {}) {
  if (!currentUser) throw Object.assign(new Error("not-signed-in"), { code: "not-signed-in" });
  const token = await currentUser.getIdToken();
  const headers = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res;
  try {
    res = await fetch(API_BASE + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw Object.assign(new Error("network"), { code: "network" });
  }
  let data = null;
  try { data = await res.json(); } catch { /* 本文なし */ }
  if (res.status === 401) throw Object.assign(new Error("unauthorized"), { code: "unauthorized", status: 401 });
  if (res.status === 403) throw Object.assign(new Error("forbidden"), { code: "forbidden", status: 403 });
  if (!res.ok) throw Object.assign(new Error("request-failed"), { code: "request-failed", status: res.status, data });
  return data;
}

async function handleAuthFailure(code) {
  // ログイン画面に戻ったあともエラーを出し続ける（コールバックの順番に左右されないよう状態で持つ）
  setLoginError(code === "forbidden"
    ? "このアカウントにはアクセス権限がありません。"
    : "ログインの確認ができませんでした。もう一度ログインしてください。");
  stopPolling();
  clearMessages();
  try {
    await signOut(auth);
  } catch {
    /* 画面だけログインに戻す */
  }
  if (currentUser) {
    // signOut の通知（onAuthStateChanged）が来なかったときの保険
    currentUser = null;
    showLogin();
  }
}

async function refreshMessages({ manual = false } = {}) {
  if (!currentUser) return;
  const seq = ++requestSeq;
  const userAtStart = currentUser;
  if (manual) setStatus("更新中…");
  try {
    const data = await apiFetch("/api/messages");
    if (seq !== requestSeq || currentUser !== userAtStart) return; // 古い応答は捨てる
    const messages = Array.isArray(data && data.messages) ? data.messages : [];
    renderMessages(messages);
    lastLoadedAt = Date.now();
    setStatus(`最終更新 ${formatClock(lastLoadedAt, true)}`);
  } catch (err) {
    if (seq !== requestSeq || currentUser !== userAtStart) return;
    if (err.code === "forbidden" || err.code === "unauthorized") {
      await handleAuthFailure(err.code);
      return;
    }
    setStatus("更新できませんでした。通信環境を確認してください。", true);
  }
}

// ---------- 自動ポーリング（30 秒。タブが非表示のあいだは止める） ----------

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPolling() {
  stopPolling();
  if (document.visibilityState !== "visible") return;
  pollTimer = setInterval(() => {
    if (document.visibilityState === "visible" && currentUser) refreshMessages();
  }, POLL_MS);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    if (currentUser) {
      refreshMessages();
      startPolling();
    }
  } else {
    stopPolling();
  }
});

// ---------- ログイン・ログアウト ----------

loginBtn.addEventListener("click", async () => {
  if (loginBusy) return;
  loginBusy = true;
  loginBtn.disabled = true;
  hideLoginError();
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    await signInWithPopup(auth, provider);
    // 成功したら onAuthStateChanged が画面を切り替える
  } catch (err) {
    const code = err && err.code ? String(err.code) : "";
    if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
      // 自分で閉じただけ。何も出さない
    } else if (code === "auth/popup-blocked") {
      setLoginError("ログインのポップアップを開けませんでした。ポップアップを許可して、もう一度お試しください。");
    } else {
      setLoginError("ログインできませんでした。もう一度お試しください。");
    }
  } finally {
    loginBusy = false;
    loginBtn.disabled = false;
  }
});

logoutBtn.addEventListener("click", async () => {
  hideLoginError();
  stopPolling();
  try { await signOut(auth); } catch { showLogin(); }
});

onAuthStateChanged(auth, (user) => {
  if (user) {
    hideLoginError();
    currentUser = user;
    clearMessages();
    showChat();
    refreshMessages();
    startPolling();
  } else {
    currentUser = null;
    stopPolling();
    clearMessages();
    showLogin();
  }
});

// ---------- 送信 ----------

function autoGrow() {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
}

// 入力があるときだけ送信ボタンを SK Navy で塗る
function updateComposerState() {
  form.classList.toggle("has-text", input.value.trim().length > 0);
}

function isCoarsePointer() {
  return typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
}

input.addEventListener("input", () => { autoGrow(); updateComposerState(); });
updateComposerState();
input.addEventListener("keydown", (event) => {
  // PC では Enter で送信（Shift+Enter は改行）。スマホでは Enter は改行のまま送信ボタンで送る。IME の変換確定では送らない
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !isCoarsePointer()) {
    event.preventDefault();
    form.requestSubmit();
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (sending || !currentUser) return;
  const text = input.value.trim();
  if (!text) {
    input.focus();
    return;
  }
  if (text.length > MAX_TEXT) {
    setStatus(`${MAX_TEXT} 文字以内で入力してください。`, true);
    return;
  }
  sending = true;
  sendBtn.disabled = true;
  sendBtn.setAttribute("aria-busy", "true");
  try {
    await apiFetch("/api/send", { method: "POST", body: { text } });
    input.value = "";
    autoGrow();
    updateComposerState();
    await refreshMessages();
    scrollToBottom();
  } catch (err) {
    if (err.code === "forbidden" || err.code === "unauthorized") {
      await handleAuthFailure(err.code);
      return;
    }
    setStatus("送信できませんでした。もう一度お試しください。", true);
  } finally {
    sending = false;
    sendBtn.disabled = false;
    sendBtn.removeAttribute("aria-busy");
    updateComposerState();
    input.focus();
  }
});

for (const btn of [refreshBtn, refreshFootBtn]) {
  if (btn) btn.addEventListener("click", () => {
    refreshMessages({ manual: true });
  });
}
