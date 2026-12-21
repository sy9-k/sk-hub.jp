// ピクくん専用 Web チャット（https://sk-hub.jp/pickle-bridge/）— 非公開・noindex
//
// ログインは Firebase Auth（y-filter-systems）の Google プロバイダだけ。取得した ID トークンを
// Authorization: Bearer <token> で Worker（https://pickle-bridge.sk-hub.jp）へ送る。
// 許可されたメールかどうかの判定は Worker 側（/api/messages が 403 を返す）。403 なら履歴は出さずログアウトする。
//
// ・未ログイン時は Google ログインボタンだけ（履歴・API レスポンスは一切見せない）
// ・30 秒ごとに自動更新（タブが非表示のあいだは止める）。手動の「更新」ボタンもある
// ・各ユーザーメッセージに状態を出す: status === "replied" →「返信済み」、それ以外 →「確認待ち」
// ・メッセージは textContent で描画する（HTML として解釈しない）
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
const AGENT_NAME = "ピクくん";

const $ = (id) => document.getElementById(id);
const checkingView = $("checking-view");
const loginView = $("login-view");
const chatView = $("chat-view");
const loginBtn = $("google-login");
const loginError = $("login-error");
const logoutBtn = $("logout-btn");
const messagesEl = $("messages");
const refreshBtn = $("refresh-btn");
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
  renderLoginError();
}

function showChat() {
  checkingView.hidden = true;
  loginView.hidden = true;
  chatView.hidden = false;
  logoutBtn.hidden = false;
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

function renderMessages(messages) {
  const stick = !hasRendered || isNearBottom();
  renderedMessages = messages;
  hasRendered = true;
  messagesEl.replaceChildren();

  if (!messages.length) {
    messagesEl.append(el("p", "empty", "まだメッセージはありません。気軽に話しかけてください。"));
    return;
  }

  for (const m of messages) {
    const isAgent = m.role === "agent";
    const row = el("div", `msg ${isAgent ? "agent" : "user"}`);
    if (isAgent) row.append(el("div", "agent-name", AGENT_NAME));
    row.append(el("div", "bubble", typeof m.text === "string" ? m.text : ""));

    const meta = el("div", "msg-meta");
    if (!isAgent) {
      const replied = m.status === "replied";
      meta.append(el("span", `badge ${replied ? "replied" : "pending"}`, replied ? "返信済み" : "確認待ち"));
    }
    const time = document.createElement("time");
    time.dateTime = new Date(m.createdAt).toISOString();
    time.textContent = formatMessageTime(m.createdAt);
    meta.append(time);
    row.append(meta);
    messagesEl.append(row);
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
    ? "この Google アカウントでは使えません。許可されたアカウントでログインしてください。"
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

function isCoarsePointer() {
  return typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
}

input.addEventListener("input", autoGrow);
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
  sendBtn.textContent = "送信中";
  try {
    await apiFetch("/api/send", { method: "POST", body: { text } });
    input.value = "";
    autoGrow();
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
    sendBtn.textContent = "送信";
    input.focus();
  }
});

refreshBtn.addEventListener("click", () => {
  refreshMessages({ manual: true });
});
