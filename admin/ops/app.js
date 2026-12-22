// SK Hub 管理コンソール（https://admin.sk-hub.jp/ops/）— 非公開・noindex
//
// ログインは Firebase Auth（y-filter-systems）の Google プロバイダだけ。取得した ID トークンを
// Authorization: Bearer <token> で Worker（https://pickle-bridge.sk-hub.jp）へ送る。
// 許可されたメールかどうかの判定は Worker 側（/api/messages が 403 を返す）。403 なら履歴は出さずログアウトする。
//
// ・未ログイン時は Google ログインボタンだけ（履歴・API レスポンスは一切見せない）
// ・30 秒ごとに自動更新（タブが非表示のあいだは止める）。手動の「更新」ボタンもある
// ・ユーザー送信メッセージの状態は 3 段階: 送信済み（delivered_at なし）→ 既読（delivered_at あり・未返信）→ 返信済み（replied_at あり）
// ・リアクション（👍 ✅ 👀 🙏・双方向・トグル）、リプライ引用、画像添付（Bearer 認証つき fetch → blob: URL）、
//   日付区切り、検索（クライアント側で絞り込み）、カウンター、working のときだけ出す「今やっていること」表示
// ・メッセージは textContent で描画する（HTML として解釈しない）。画像は MIME 検証済みのものだけを blob: URL で描画し、ログアウト時に revokeObjectURL する
// ・レイアウト: ヘッダーは白地・控えめ。エージェント（main=ピクル・cue=Cue）の返信は吹き出しなしの白地テキスト、
//   ユーザー送信は淡い青灰の角丸ボックス、下に丸い送信ボタン（↑）のある白カードの入力欄
// ・会話チャンネル: main（表示名「ピクル (SK Hub)」・既定）/ cue（表示名「Awe (SK Hub)」・API の channels で返る設定値）を完全に分離。
//   送信者ラベルは部屋ごとのエージェント名（「bot 名 (アプリ名)」）。名称を変えるときは Worker の BOT_NAMES / APP_LABEL だけ
//   切替はヘッダー直下のタブ。履歴・未返信数・入力中表示（agentStatus）はチャンネルごとに独立し、
//   検索・引用・添付は切替時にクリア、下書きテキストはチャンネル別に保持。URL ハッシュ（#main / #cue）で開く部屋を保つ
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
const CHANNELS = ["main", "cue"];
// 表示名は「bot 名 (アプリ名)」。正は Worker の BOT_NAMES / APP_LABEL（API の channels で届く）。ここは初期値・フォールバック
const BOT_NAMES = { main: "ピクル", cue: "Awe" };
const APP_LABEL = "SK Hub";
function labelFor(id) {
  return `${BOT_NAMES[id] || id} (${APP_LABEL})`;
}
const CHANNEL_LABELS = { main: labelFor("main"), cue: labelFor("cue") };
const REACTION_EMOJIS = ["👍", "✅", "👀", "🙏"];
const MAX_IMAGES = 2;
const IMAGE_MAX_SIDE = 1280;          // 長辺の上限
const IMAGE_TARGET_BYTES = 400 * 1024; // まずここまで圧縮する
const IMAGE_SOFT_BYTES = 600 * 1024;   // ここまでに収まれば送る（サーバー上限は 800KB）
const DEFAULT_WORKING_TEXT = "入力中…";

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
const searchBtn = $("search-btn");
const searchBar = $("search-bar");
const searchInput = $("search-input");
const searchCount = $("search-count");
const searchClose = $("search-close");
const chatCounter = $("chat-counter");
const channelTabsEl = $("channel-tabs");
const channelTabEls = { main: $("tab-main"), cue: $("tab-cue") };
const agentStatusEl = $("agent-status");
const agentStatusText = $("agent-status-text");
const statusText = $("status-text");
const form = $("send-form");
const input = $("send-input");
const sendBtn = $("send-btn");
const quotePreview = $("quote-preview");
const quotePreviewText = $("quote-preview-text");
const quoteCancel = $("quote-cancel");
const attachPreview = $("attach-preview");
const attachBtn = $("attach-btn");
const fileInput = $("file-input");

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
let allMessages = [];
let agentStatusData = { state: "idle", text: "", updatedAt: null };
let searchOpen = false;
let searchQuery = "";
let openPickerId = null;
let quoteTarget = null; // { id, role, text }
let pendingAttachments = []; // { key, blob, mime, url }
let attachSeq = 0;
const attachmentUrlCache = new Map(); // attachmentId -> Promise<string(blob: URL)>

// 会話チャンネル（main / cue）。初期値は URL ハッシュ（#main / #cue、無効値は main）
function channelFromHash() {
  const raw = (location.hash || "").replace(/^#/, "").toLowerCase();
  return CHANNELS.includes(raw) ? raw : "main";
}
let currentChannel = channelFromHash();
let channelMeta = CHANNELS.map((id) => ({ id, label: CHANNEL_LABELS[id], pendingCount: 0 }));
const drafts = { main: "", cue: "" };

// チャンネルタブ（切り替えボタン）の描画
function renderChannelTabs() {
  for (const id of CHANNELS) {
    const btn = channelTabEls[id];
    if (!btn) continue;
    const meta = channelMeta.find((c) => c.id === id);
    const selected = id === currentChannel;
    btn.setAttribute("aria-selected", selected ? "true" : "false");
    btn.tabIndex = selected ? 0 : -1;
    const label = btn.querySelector(".channel-tab-label");
    const wantLabel = (meta && meta.label) || CHANNEL_LABELS[id];
    if (label && label.textContent !== wantLabel) label.textContent = wantLabel;
    const pending = btn.querySelector(".channel-tab-pending");
    const count = meta && Number.isFinite(meta.pendingCount) ? meta.pendingCount : 0;
    if (pending) {
      pending.hidden = count <= 0;
      const countEl = pending.querySelector(".channel-tab-count");
      if (countEl) countEl.textContent = count > 0 ? String(Math.min(count, 99)) : "";
      pending.title = count > 0 ? `未返信 ${count}件` : "";
    }
  }
}

// タブ切り替え: 検索・引用・添付はクリア、下書きはチャンネル別に退避/復元
function switchChannel(next, { fromHash = false } = {}) {
  if (!CHANNELS.includes(next) || next === currentChannel) return;
  drafts[currentChannel] = input.value;
  currentChannel = next;
  input.value = drafts[next] || "";
  autoGrow();
  updateComposerState();
  clearMessages();
  renderChannelTabs();
  if (!fromHash && location.hash !== `#${next}`) {
    history.replaceState(null, "", `#${next}`);
  }
  if (currentUser) refreshMessages();
}

for (const id of CHANNELS) {
  const btn = channelTabEls[id];
  if (!btn) continue;
  btn.addEventListener("click", () => switchChannel(id));
  btn.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = id === "main" ? "cue" : "main";
    switchChannel(next);
    if (channelTabEls[next]) channelTabEls[next].focus();
  });
}
window.addEventListener("hashchange", () => {
  const ch = channelFromHash();
  if (ch !== currentChannel) switchChannel(ch, { fromHash: true });
});

function currentChannelLabel() {
  const meta = channelMeta.find((c) => c.id === currentChannel);
  return (meta && meta.label) || CHANNEL_LABELS[currentChannel] || CHANNEL_LABELS.main;
}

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
  searchBtn.hidden = true;
  renderLoginError();
}

function showChat() {
  checkingView.hidden = true;
  loginView.hidden = true;
  chatView.hidden = false;
  logoutBtn.hidden = false;
  refreshBtn.hidden = false;
  searchBtn.hidden = false;
  renderLoginError();
  renderChannelTabs();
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

function resetSearchState() {
  searchOpen = false;
  searchQuery = "";
  searchInput.value = "";
  searchBar.hidden = true;
  searchBtn.setAttribute("aria-expanded", "false");
  searchCount.textContent = "";
}

function clearMessages() {
  requestSeq++;
  renderedMessages = [];
  allMessages = [];
  agentStatusData = { state: "idle", text: "", updatedAt: null };
  hasRendered = false;
  lastLoadedAt = 0;
  openPickerId = null;
  quoteTarget = null;
  renderQuotePreview();
  clearPendingAttachments();
  revokeAttachmentUrls();
  resetSearchState();
  messagesEl.replaceChildren();
  renderAgentStatus();
  renderCounter();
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

function oneLine(value, max) {
  const s = String(value ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function dayLabel(ms) {
  const d = new Date(ms);
  const now = new Date();
  if (dayKey(ms) === dayKey(now.getTime())) return "今日";
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dayKey(ms) === dayKey(yesterday.getTime())) return "昨日";
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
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

// ---------- アイコン ----------

const SVG_NS = "http://www.w3.org/2000/svg";

function msrIcon(name, className) {
  const span = document.createElement("span");
  span.className = className ? `msr ${className}` : "msr";
  span.setAttribute("aria-hidden", "true");
  span.textContent = name;
  return span;
}

function strokeSvg(paths) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.7");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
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

function replySvg() {
  return strokeSvg(["M9 14L4 9l5-5", "M4 9h10a6 6 0 0 1 6 6v4"]);
}

function reactSvg() {
  return strokeSvg([
    "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z",
    "M8.5 14.5s1.3 2 3.5 2 3.5-2 3.5-2",
    "M9 9.6h.01",
    "M15 9.6h.01",
  ]);
}

// ---------- 添付画像（Bearer 認証つき fetch → blob: URL） ----------

function loadAttachmentUrl(id) {
  if (attachmentUrlCache.has(id)) return attachmentUrlCache.get(id);
  const p = (async () => {
    if (!currentUser) throw Object.assign(new Error("not-signed-in"), { code: "not-signed-in" });
    const token = await currentUser.getIdToken();
    const res = await fetch(`${API_BASE}/api/attachments/${encodeURIComponent(id)}?channel=${encodeURIComponent(currentChannel)}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    if (res.status === 401) throw Object.assign(new Error("unauthorized"), { code: "unauthorized" });
    if (res.status === 403) throw Object.assign(new Error("forbidden"), { code: "forbidden" });
    if (!res.ok) throw new Error("attachment-failed");
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  })();
  attachmentUrlCache.set(id, p);
  p.catch(() => attachmentUrlCache.delete(id));
  return p;
}

function revokeAttachmentUrls() {
  for (const p of attachmentUrlCache.values()) {
    p.then((url) => URL.revokeObjectURL(url)).catch(() => {});
  }
  attachmentUrlCache.clear();
}

// ---------- メッセージの部品 ----------

function badgeFor(m) {
  // 3 段階: 返信済み（replied_at あり）→ 既読（delivered_at あり・未返信）→ 送信済み
  if (m.repliedAt || m.status === "replied") return { cls: "replied", label: "返信済み" };
  if (m.deliveredAt) return { cls: "read", label: "既読" };
  return { cls: "sent", label: "送信済み" };
}

function makeTime(ms, className) {
  const time = document.createElement("time");
  if (className) time.className = className;
  time.dateTime = new Date(ms).toISOString();
  time.textContent = formatMessageTime(ms);
  return time;
}

function findMessageEl(id) {
  for (const node of messagesEl.querySelectorAll(".msg")) {
    if (node.dataset.mid === id) return node;
  }
  return null;
}

function jumpToMessage(id) {
  let target = findMessageEl(id);
  if (!target && searchQuery) {
    // 検索で隠れているときは絞り込みを解除してから探す
    searchInput.value = "";
    searchQuery = "";
    renderMessages();
    target = findMessageEl(id);
  }
  if (!target) return;
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  target.classList.remove("flash");
  void target.offsetWidth; // アニメーションをやり直す
  target.classList.add("flash");
  clearTimeout(target._flashTimer);
  target._flashTimer = setTimeout(() => target.classList.remove("flash"), 1600);
}

function buildQuoteBlock(quote) {
  const btn = el("button", "quote");
  btn.type = "button";
  btn.dataset.quoteTarget = quote.id;
  btn.setAttribute("aria-label", "引用元へ移動");
  btn.title = "引用元へ移動";
  const bar = el("span", "quote-bar");
  bar.setAttribute("aria-hidden", "true");
  btn.append(bar, el("span", "quote-text", quote.text));
  btn.addEventListener("click", () => jumpToMessage(quote.id));
  return btn;
}

function buildAttachments(attachments) {
  const grid = el("div", "attachments");
  for (const a of attachments) {
    const btn = el("button", "attachment");
    btn.type = "button";
    btn.setAttribute("aria-label", "添付画像を拡大");
    btn.title = "拡大";
    const img = document.createElement("img");
    img.className = "attachment-img";
    img.alt = "添付画像";
    img.decoding = "async";
    btn.append(img);
    btn.addEventListener("click", () => btn.classList.toggle("expanded"));
    loadAttachmentUrl(a.id).then((url) => {
      img.src = url;
    }).catch((err) => {
      if (err && (err.code === "forbidden" || err.code === "unauthorized")) {
        handleAuthFailure(err.code);
        return;
      }
      btn.classList.add("failed");
    });
    grid.append(btn);
  }
  return grid;
}

function buildReactions(m) {
  const list = Array.isArray(m.reactions) ? m.reactions : [];
  if (!list.length) return null;
  const byEmoji = new Map();
  for (const r of list) {
    if (!REACTION_EMOJIS.includes(r.emoji)) continue;
    if (!byEmoji.has(r.emoji)) byEmoji.set(r.emoji, { user: false, agent: false });
    if (r.actor === "user") byEmoji.get(r.emoji).user = true;
    if (r.actor === "agent") byEmoji.get(r.emoji).agent = true;
  }
  const wrap = el("div", "reactions");
  for (const emoji of REACTION_EMOJIS) {
    const st = byEmoji.get(emoji);
    if (!st) continue;
    const count = (st.user ? 1 : 0) + (st.agent ? 1 : 0);
    const chip = el("button", `reaction-chip${st.user ? " active" : ""}${st.agent && !st.user ? " agent-only" : ""}`);
    chip.type = "button";
    chip.dataset.emoji = emoji;
    chip.setAttribute("aria-label", `${emoji} のリアクション ${count}件`);
    chip.setAttribute("aria-pressed", st.user ? "true" : "false");
    chip.append(el("span", "reaction-emoji", emoji), el("span", "reaction-count", String(count)));
    chip.addEventListener("click", () => toggleReaction(m.id, emoji));
    wrap.append(chip);
  }
  return wrap.children.length ? wrap : null;
}

function buildReactionPicker(m) {
  const picker = el("div", "reaction-picker");
  picker.setAttribute("role", "group");
  picker.setAttribute("aria-label", "リアクションを選ぶ");
  const mine = new Set((m.reactions || []).filter((r) => r.actor === "user").map((r) => r.emoji));
  for (const emoji of REACTION_EMOJIS) {
    const pressed = mine.has(emoji);
    const btn = el("button", `reaction-option${pressed ? " pressed" : ""}`, emoji);
    btn.type = "button";
    btn.setAttribute("aria-label", `${emoji} のリアクション`);
    btn.setAttribute("aria-pressed", pressed ? "true" : "false");
    btn.addEventListener("click", () => toggleReaction(m.id, emoji));
    picker.append(btn);
  }
  return picker;
}

function buildReactButton(m) {
  const btn = el("button", "msg-action react-btn");
  btn.type = "button";
  btn.setAttribute("aria-label", "リアクションを付ける");
  btn.title = "リアクション";
  btn.setAttribute("aria-expanded", openPickerId === m.id ? "true" : "false");
  btn.append(reactSvg());
  btn.addEventListener("click", () => {
    openPickerId = openPickerId === m.id ? null : m.id;
    renderMessages();
  });
  return btn;
}

function buildReplyButton(m) {
  const btn = el("button", "msg-action reply-btn");
  btn.type = "button";
  btn.setAttribute("aria-label", "このメッセージに返信");
  btn.title = "返信";
  btn.append(replySvg());
  btn.addEventListener("click", () => startQuote(m));
  return btn;
}

function buildCopyButton(text) {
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
  return copyBtn;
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

function buildAgentMessage(m) {
  const text = typeof m.text === "string" ? m.text : "";
  const row = el("div", "msg agent");
  row.dataset.mid = m.id;

  const head = el("div", "agent-head");
  const mark = el("span", "agent-mark");
  mark.append(msrIcon("auto_awesome"));
  const actions = el("div", "msg-actions");
  actions.append(buildReactButton(m), buildReplyButton(m));
  head.append(mark, el("span", "agent-name", currentChannelLabel()));
  if (text) head.append(buildCopyButton(text));
  head.append(actions, makeTime(m.createdAt, "msg-time"));
  row.append(head);

  if (m.quote) row.append(buildQuoteBlock(m.quote));

  // 返信本文は吹き出しを持たず、白地にそのまま置く（クラス名は既存のまま .bubble）
  const bubble = el("div", "bubble");
  if (text) bubble.append(el("div", "msg-text", text));
  if (Array.isArray(m.attachments) && m.attachments.length) bubble.append(buildAttachments(m.attachments));
  row.append(bubble);

  const reactions = buildReactions(m);
  if (reactions) row.append(reactions);
  if (openPickerId === m.id) row.append(buildReactionPicker(m));
  return row;
}

function buildUserMessage(m) {
  const text = typeof m.text === "string" ? m.text : "";
  const row = el("div", "msg user");
  row.dataset.mid = m.id;

  const bubble = el("div", "bubble");
  if (m.quote) bubble.append(buildQuoteBlock(m.quote));
  if (text) bubble.append(el("div", "msg-text", text));
  if (Array.isArray(m.attachments) && m.attachments.length) bubble.append(buildAttachments(m.attachments));
  row.append(bubble);

  const reactions = buildReactions(m);
  if (reactions) row.append(reactions);
  if (openPickerId === m.id) row.append(buildReactionPicker(m));

  const meta = el("div", "msg-meta");
  const badge = badgeFor(m);
  meta.append(el("span", `badge ${badge.cls}`, badge.label));
  meta.append(makeTime(m.createdAt));
  const actions = el("div", "msg-actions");
  actions.append(buildReactButton(m), buildReplyButton(m));
  meta.append(actions);
  row.append(meta);
  return row;
}

// ---------- カウンター・「今やっていること」 ----------

function renderCounter() {
  const todayKey = dayKey(Date.now());
  let today = 0;
  let unanswered = 0;
  for (const m of allMessages) {
    if (!m || m.role !== "user") continue;
    if (dayKey(m.createdAt) === todayKey) today++;
    if (!m.repliedAt && m.status !== "replied") unanswered++;
  }
  chatCounter.textContent = `今日 ${today}件 · 未返信 ${unanswered}件`;
}

function renderAgentStatus() {
  const working = !!(agentStatusData && agentStatusData.state === "working");
  agentStatusEl.hidden = !working;
  if (working) {
    const raw = typeof agentStatusData.text === "string" ? agentStatusData.text.trim() : "";
    agentStatusText.textContent = (raw || DEFAULT_WORKING_TEXT).slice(0, 80);
  } else {
    agentStatusText.textContent = "";
  }
}

// ---------- 描画 ----------

function visibleMessages() {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return allMessages;
  return allMessages.filter((m) => {
    const hay = `${typeof m.text === "string" ? m.text : ""}\n${m.quote && typeof m.quote.text === "string" ? m.quote.text : ""}`.toLowerCase();
    return hay.includes(q);
  });
}

function renderMessages() {
  const stick = !hasRendered || isNearBottom();
  const list = visibleMessages();
  renderedMessages = list;
  hasRendered = true;
  messagesEl.replaceChildren();

  const searching = !!searchQuery.trim();
  searchCount.textContent = searching ? `${list.length}件` : "";

  if (!list.length) {
    if (searching) {
      const empty = el("div", "empty search-empty");
      empty.append(el("p", "empty-lead", "一致するメッセージはありません"));
      messagesEl.append(empty);
    } else {
      messagesEl.append(buildEmpty());
    }
    if (stick) scrollToBottom();
    return;
  }

  let lastDay = "";
  for (const m of list) {
    const key = dayKey(m.createdAt);
    if (key !== lastDay) {
      const sep = el("div", "day-sep");
      sep.setAttribute("role", "separator");
      sep.append(el("span", "", dayLabel(m.createdAt)));
      messagesEl.append(sep);
      lastDay = key;
    }
    messagesEl.append(m.role === "agent" ? buildAgentMessage(m) : buildUserMessage(m));
  }

  if (searching) messagesEl.scrollTop = 0;
  else if (stick) scrollToBottom();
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
  const channelAtStart = currentChannel;
  if (manual) setStatus("更新中…");
  try {
    const data = await apiFetch(`/api/messages?channel=${encodeURIComponent(channelAtStart)}`);
    if (seq !== requestSeq || currentUser !== userAtStart || channelAtStart !== currentChannel) return; // 古い応答は捨てる
    allMessages = Array.isArray(data && data.messages) ? data.messages : [];
    if (data && Array.isArray(data.channels)) {
      // タブの表示名・未返信件数（チャンネルごと）を更新
      channelMeta = CHANNELS.map((id) => {
        const found = data.channels.find((c) => c && c.id === id);
        const pendingCount = found && Number.isFinite(found.pendingCount) ? found.pendingCount : 0;
        return { id, label: (found && typeof found.label === "string" && found.label) || CHANNEL_LABELS[id], pendingCount };
      });
      renderChannelTabs();
    }
    agentStatusData = (data && data.agentStatus && typeof data.agentStatus === "object")
      ? data.agentStatus
      : { state: "idle", text: "", updatedAt: null };
    // 開いていたピッカーが消えたメッセージのものなら閉じる
    if (openPickerId && !allMessages.some((m) => m.id === openPickerId)) openPickerId = null;
    renderCounter();
    renderAgentStatus();
    renderMessages();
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

// ---------- リアクション ----------

async function toggleReaction(messageId, emoji) {
  if (!currentUser) return;
  try {
    const data = await apiFetch("/api/react", { method: "POST", body: { messageId, emoji, channel: currentChannel } });
    const msg = allMessages.find((m) => m.id === messageId);
    if (msg && Array.isArray(data && data.reactions)) msg.reactions = data.reactions;
    renderMessages();
  } catch (err) {
    if (err.code === "forbidden" || err.code === "unauthorized") {
      await handleAuthFailure(err.code);
      return;
    }
    setStatus("リアクションを送れませんでした。もう一度お試しください。", true);
  }
}

// ---------- リプライ引用 ----------

function renderQuotePreview() {
  if (!quoteTarget) {
    quotePreview.hidden = true;
    quotePreviewText.textContent = "";
    return;
  }
  quotePreviewText.textContent = `引用: ${quoteTarget.text}`;
  quotePreview.hidden = false;
}

function startQuote(m) {
  const text = typeof m.text === "string" && m.text.trim()
    ? m.text
    : (Array.isArray(m.attachments) && m.attachments.length ? "画像" : "");
  quoteTarget = { id: m.id, role: m.role, text: oneLine(text, 60) };
  openPickerId = null;
  renderQuotePreview();
  renderMessages();
  input.focus();
}

quoteCancel.addEventListener("click", () => {
  quoteTarget = null;
  renderQuotePreview();
  input.focus();
});

// ---------- 画像の添付（ブラウザ側で 1280px・WebP/JPEG に圧縮） ----------

function loadImageSource(file) {
  if (typeof createImageBitmap === "function") {
    return createImageBitmap(file).catch(() => loadViaImg(file));
  }
  return loadViaImg(file);
}

function loadViaImg(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("bad-image")); };
    img.src = url;
  });
}

let webpSupport = null;
function canEncodeWebp() {
  if (webpSupport !== null) return webpSupport;
  try {
    const c = document.createElement("canvas");
    c.width = 1;
    c.height = 1;
    webpSupport = c.toDataURL("image/webp").startsWith("data:image/webp");
  } catch {
    webpSupport = false;
  }
  return webpSupport;
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality));
}

async function encodeImage(source, width, height, quality) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("bad-image");
  ctx.fillStyle = "#ffffff"; // 透過は白で塗る（JPEG フォールバックでも背景が黒くならない）
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, width, height);
  if (canEncodeWebp()) {
    const webp = await canvasToBlob(canvas, "image/webp", quality);
    if (webp && webp.type === "image/webp") return { blob: webp, mime: "image/webp" };
  }
  const jpeg = await canvasToBlob(canvas, "image/jpeg", quality);
  if (jpeg && jpeg.type === "image/jpeg") return { blob: jpeg, mime: "image/jpeg" };
  throw new Error("encode-failed");
}

async function compressImage(file) {
  const source = await loadImageSource(file);
  const sw = source.width || source.naturalWidth || 0;
  const sh = source.height || source.naturalHeight || 0;
  if (!sw || !sh) throw new Error("bad-image");
  const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(sw, sh));
  let width = Math.max(1, Math.round(sw * scale));
  let height = Math.max(1, Math.round(sh * scale));
  let quality = 0.82;
  let out = null;
  for (let step = 0; step < 12; step++) {
    out = await encodeImage(source, width, height, quality);
    if (out.blob.size <= IMAGE_TARGET_BYTES) break;
    if (quality > 0.5) {
      quality = Math.max(0.45, quality - 0.12);
      continue;
    }
    // 画質を下げても 400KB を切らないときは縮小して続ける
    const nw = Math.round(width * 0.8);
    const nh = Math.round(height * 0.8);
    if (Math.max(nw, nh) < 240) break;
    width = nw;
    height = nh;
    quality = 0.7;
  }
  if (typeof source.close === "function") source.close();
  if (!out || out.blob.size > IMAGE_SOFT_BYTES) throw new Error("too-large");
  return out;
}

async function blobToBase64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) {
    bin += String.fromCharCode.apply(null, buf.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function renderAttachPreview() {
  attachPreview.replaceChildren();
  if (!pendingAttachments.length) {
    attachPreview.hidden = true;
    return;
  }
  attachPreview.hidden = false;
  for (const a of pendingAttachments) {
    const wrap = el("div", "attach-thumb");
    const img = document.createElement("img");
    img.src = a.url;
    img.alt = "添付予定の画像";
    const rm = el("button", "attach-remove");
    rm.type = "button";
    rm.setAttribute("aria-label", "添付をやめる");
    rm.title = "添付をやめる";
    rm.append(msrIcon("close"));
    rm.addEventListener("click", () => removePendingAttachment(a.key));
    wrap.append(img, rm);
    attachPreview.append(wrap);
  }
}

function removePendingAttachment(key) {
  const i = pendingAttachments.findIndex((a) => a.key === key);
  if (i < 0) return;
  URL.revokeObjectURL(pendingAttachments[i].url);
  pendingAttachments.splice(i, 1);
  renderAttachPreview();
  updateComposerState();
}

function clearPendingAttachments() {
  for (const a of pendingAttachments) URL.revokeObjectURL(a.url);
  pendingAttachments = [];
  renderAttachPreview();
  updateComposerState();
}

attachBtn.addEventListener("click", () => {
  if (!currentUser) return;
  if (pendingAttachments.length >= MAX_IMAGES) {
    setStatus(`画像は ${MAX_IMAGES} 枚まで添付できます。`, true);
    return;
  }
  fileInput.click();
});

fileInput.addEventListener("change", async () => {
  const files = Array.from(fileInput.files || []);
  fileInput.value = "";
  if (!files.length) return;
  for (const file of files) {
    if (pendingAttachments.length >= MAX_IMAGES) {
      setStatus(`画像は ${MAX_IMAGES} 枚まで添付できます。`, true);
      break;
    }
    if (!file.type || !file.type.startsWith("image/")) {
      setStatus("画像ファイルだけ添付できます。", true);
      continue;
    }
    try {
      const img = await compressImage(file);
      const key = `att-${++attachSeq}`;
      const url = URL.createObjectURL(img.blob);
      pendingAttachments.push({ key, blob: img.blob, mime: img.mime, url });
      renderAttachPreview();
      updateComposerState();
    } catch (err) {
      setStatus(err && err.message === "too-large"
        ? "画像が大きすぎます。別の画像を選んでください。"
        : "この画像は添付できませんでした。JPEG・PNG・WebP の画像を選んでください。", true);
    }
  }
});

// ---------- 検索（クライアント側で絞り込み・API 呼び出しなし） ----------

function openSearch() {
  searchOpen = true;
  searchBar.hidden = false;
  searchBtn.setAttribute("aria-expanded", "true");
  searchInput.focus();
}

function closeSearch({ silent = false } = {}) {
  searchOpen = false;
  searchQuery = "";
  searchInput.value = "";
  searchBar.hidden = true;
  searchBtn.setAttribute("aria-expanded", "false");
  searchCount.textContent = "";
  if (!silent) {
    renderMessages();
    scrollToBottom();
    searchBtn.focus();
  }
}

searchBtn.addEventListener("click", () => {
  if (searchOpen) closeSearch();
  else openSearch();
});

searchInput.addEventListener("input", () => {
  searchQuery = searchInput.value;
  openPickerId = null;
  renderMessages();
});

searchInput.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    closeSearch();
  }
});

searchClose.addEventListener("click", () => closeSearch());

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

// 入力がある（または画像が付いている）ときだけ送信ボタンを SK Navy で塗る
function updateComposerState() {
  form.classList.toggle("has-text", input.value.trim().length > 0 || pendingAttachments.length > 0);
}

function isCoarsePointer() {
  return typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
}

input.addEventListener("input", () => { autoGrow(); updateComposerState(); drafts[currentChannel] = input.value; });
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
  if (!text && !pendingAttachments.length) {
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
    const body = { text, channel: currentChannel };
    if (quoteTarget) body.replyTo = quoteTarget.id;
    if (pendingAttachments.length) {
      const images = [];
      for (const a of pendingAttachments) {
        images.push({ mime: a.mime, data: await blobToBase64(a.blob) });
      }
      body.images = images;
    }
    await apiFetch("/api/send", { method: "POST", body });
    input.value = "";
    drafts[currentChannel] = "";
    autoGrow();
    quoteTarget = null;
    renderQuotePreview();
    clearPendingAttachments();
    updateComposerState();
    await refreshMessages();
    scrollToBottom();
  } catch (err) {
    if (err.code === "forbidden" || err.code === "unauthorized") {
      await handleAuthFailure(err.code);
      return;
    }
    const reason = err && err.data && typeof err.data.error === "string" ? err.data.error : "";
    if (reason === "image-too-large") setStatus("画像が大きすぎます。別の画像を選んでください。", true);
    else setStatus("送信できませんでした。もう一度お試しください。", true);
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
