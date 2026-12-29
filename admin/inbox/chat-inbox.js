// お問い合わせ（/inbox/）の「チャット（D1）」タブ（admin/inbox/chat-inbox.js）
//   support.sk-hub.jp のサポートチャット（Cloudflare D1）を、管理画面（admin.sk-hub.jp）から読む。
//   ・既存の「フォーム（Firestore の contacts）」は admin/inbox/inbox.js のままで、ここからは一切触らない
//   ・API は https://support.sk-hub.jp/api/admin/chats…（CORS は admin.sk-hub.jp からだけ許可）
//   ・Authorization: Bearer <Firebase の ID トークン>。Worker が署名と管理者（config/developers）を確かめる
//   ・出てくる文字はすべて textContent で出す（HTML としては読まない）
import {
  $, $$, badge, button, confirmDialog, el, empty, fmtDateTime, icon, logAction, me, note, num, toast
} from "/shared/admin.js";

const API = typeof window.SK_SUPPORT_API === "string" ? window.SK_SUPPORT_API.replace(/\/$/, "") : "https://support.sk-hub.jp";
const PRODUCT = {
  "y-filter": "Y-FILTER.", systems: "SK Hub Systems", toolbox: "SK's Toolbox", malu: "MALU", nagi: "Nagi",
  office: "SK Hub Office", study: "SK Study", yeorm: "yeorm", plus: "SK+"
};
const FILTERS = [
  ["open", "未対応", "mark_chat_unread"],
  ["done", "解決済み", "done_all"],
  ["all", "すべて", "all_inbox"]
];

const chatPanel = $('[data-inbox-panel="chat"]');
if (chatPanel) init();

function init() {
  let tabRow = null;
  let hintEl = null;
  let listEl = null;
  let started = false;
  let loading = false;
  let filter = "open";
  let threads = [];
  let counts = { open: 0, done: 0 };
  let view = "list"; // "list" | "detail"
  let current = null;
  let currentData = null;
  let detailError = "";
  let listError = "";
  let chatTimer = null;
  const drafts = {};

  // ---------- 道具 ----------
  function errorText(err) {
    if (!err) return "";
    if (err.status === 401) return "ログインの有効期限が切れました。ログインし直してください。";
    if (err.status === 403) return "管理者（開発者）のアカウントでログインしてください。";
    if (err.status === 503) return "チャット（D1）はまだ設定されていません。D1 の作成と Worker の deploy（_workers/support/README.md）が必要です。";
    if (err instanceof TypeError) return "support.sk-hub.jp に届きませんでした。インターネットの接続を確認してください。";
    return "うまくいきませんでした（" + (err.message || err) + "）";
  }

  async function api(path, { method = "GET", body } = {}) {
    const user = me();
    if (!user) throw Object.assign(new Error("signed-out"), { status: 401, error: "signed-out" });
    const token = await user.getIdToken();
    const headers = { Authorization: "Bearer " + token };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(API + path, {
      method, headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* 空の応答 */ }
    if (!res.ok) throw Object.assign(new Error((data && data.error) || String(res.status)), { status: res.status, error: data && data.error });
    return data || {};
  }

  const shortId = (id) => String(id || "").slice(0, 8).toUpperCase();

  // ---------- 画面の組み立て（1 回だけ） ----------
  function buildUI() {
    chatPanel.replaceChildren();
    chatPanel.setAttribute("data-chat-root", "");

    tabRow = el("div", "ad-tabs");
    tabRow.setAttribute("role", "tablist");
    tabRow.setAttribute("aria-label", "チャットの状態");
    FILTERS.forEach(([id, label, ic]) => {
      const b = el("button", "tbs-chip m3-state");
      b.type = "button";
      b.dataset.chatFilter = id;
      b.setAttribute("aria-pressed", "false");
      b.append(icon(ic), el("span", null, label));
      if (id !== "all") {
        const c = el("span", "ad-hint");
        c.dataset.chatCount = id;
        b.append(c);
      }
      b.addEventListener("click", () => { filter = id; loadList(); });
      tabRow.append(b);
    });

    hintEl = el("p", "ad-note ad-note--error");
    hintEl.hidden = true;

    listEl = el("div", "ad-stack");
    listEl.dataset.chatList = "";
    listEl.setAttribute("aria-live", "polite");

    chatPanel.append(tabRow, hintEl, listEl);
    listEl.append(empty("チャットを読み込んでいます…", "chat"));
  }

  // ---------- タブ（フォーム / チャット） ----------
  function setMode(mode) {
    $$("[data-inbox-tab]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.inboxTab === mode)));
    $$("[data-inbox-panel]").forEach((p) => { p.hidden = p.dataset.inboxPanel !== mode; });
    if (mode === "chat" && started && view === "list") loadList(true);
    updateTimer();
  }
  $$("[data-inbox-tab]").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.inboxTab)));

  function updateTimer() {
    if (chatTimer) { clearInterval(chatTimer); chatTimer = null; }
    if (!started || chatPanel.hidden) return;
    chatTimer = setInterval(() => {
      if (document.visibilityState && document.visibilityState !== "visible") return;
      if (view !== "list") return;
      loadList(true);
    }, 20000);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !chatPanel.hidden && started && view === "list") loadList(true);
  });

  // ---------- 管理者になったら始める（inbox.js の startAdmin が me() を入れる） ----------
  function waitForAdmin() {
    if (me()) { start(); return; }
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      if (me()) { clearInterval(timer); start(); }
      else if (tries > 240) clearInterval(timer); // 約 1 分でやめる（ログイン待ち）
    }, 250);
  }

  async function start() {
    if (started) return;
    started = true;
    await loadList();
    updateTimer();
  }

  // ---------- 一覧 ----------
  async function loadList(quiet) {
    if (loading) return;
    loading = true;
    try {
      const data = await api("/api/admin/chats?status=" + encodeURIComponent(filter));
      threads = Array.isArray(data.threads) ? data.threads : [];
      if (data.counts) counts = { open: Number(data.counts.open || 0), done: Number(data.counts.done || 0) };
      listError = "";
    } catch (err) {
      listError = errorText(err);
    } finally {
      loading = false;
    }
    renderCounts();
    if (view === "list") renderList();
    else if (!quiet) renderList();
  }

  function renderCounts() {
    if (tabRow) {
      $$("[data-chat-count]", tabRow).forEach((c) => {
        const n = counts[c.dataset.chatCount] || 0;
        c.textContent = n ? num(n) : "";
      });
      $$("[data-chat-filter]", tabRow).forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.chatFilter === filter)));
    }
    const tabCount = $("[data-chat-tab-count]");
    if (tabCount) tabCount.textContent = counts.open ? "(" + num(counts.open) + ")" : "";
  }

  function threadCard(t) {
    const done = t.status === "done";
    const box = el("article", "ad-card" + (done ? " is-done" : ""));
    const meta = el("div", "ad-row");
    meta.append(done ? badge("解決済み", "ok") : badge("未対応", "error"));
    if (t.unread) meta.append(badge("新着", "info"));
    if (t.product) meta.append(badge(PRODUCT[t.product] || t.product, "info"));
    meta.append(el("span", "ad-hint", fmtDateTime(t.updated_at)));

    const msg = el("p", "ad-msg", t.last_message
      ? (t.last_message.role === "admin" ? "返信: " : "") + t.last_message.body
      : "（メッセージはありません）");

    const info = el("dl", "ad-dl");
    const add = (label, node) => { info.append(el("dt", null, label)); const dd = el("dd"); dd.append(node); info.append(dd); };
    add("受付ID", el("code", "ad-mono", shortId(t.id)));
    if (t.route_path && t.route_path.length) add("選んだ項目", el("span", "ad-muted", t.route_path.join(" › ")));
    if (t.support_id) {
      const a = el("a", "ad-mono", t.support_id);
      a.href = "/accounts/?sid=" + encodeURIComponent(t.support_id);
      a.title = "このサポート ID を調べる";
      add("サポートID", a);
    }
    add("メッセージ", el("span", "ad-muted", num(t.message_count || 0) + " 件"));

    const actions = el("div", "ad-row");
    actions.append(el("span", "ad-grow"), button("開く", { iconName: "chat", small: true, onClick: () => openThread(t.id) }));
    box.append(meta, msg, info, actions);
    return box;
  }

  function renderList() {
    if (!tabRow) return;
    tabRow.hidden = false;
    renderCounts();
    hintEl.hidden = !listError;
    hintEl.textContent = listError || "";
    if (listError) { listEl.replaceChildren(); return; }
    if (!threads.length) {
      listEl.replaceChildren(empty(filter === "open" ? "未対応のチャットはありません。" : "チャットはありません。", "chat"));
      return;
    }
    listEl.replaceChildren(...threads.map(threadCard));
  }

  // ---------- スレッドの詳細 ----------
  async function openThread(id) {
    view = "detail";
    current = id;
    currentData = null;
    detailError = "";
    tabRow.hidden = true;
    hintEl.hidden = true;
    listEl.replaceChildren(empty("チャットを読み込んでいます…", "chat"));
    try {
      const data = await api("/api/admin/chats/" + encodeURIComponent(id) + "/messages");
      currentData = data;
      renderDetail();
      loadList(true); // 既読（admin_read_at）を一覧に反映
    } catch (err) {
      detailError = errorText(err);
      const t = threads.find((x) => x.id === id) || { id, status: "open", route_path: [], created_at: null, updated_at: null };
      currentData = { thread: t, messages: [] };
      renderDetail();
    }
  }

  function renderDetail() {
    if (!currentData) return;
    hintEl.hidden = true;
    const t = currentData.thread;
    const msgs = currentData.messages || [];
    const frag = document.createDocumentFragment();

    const top = el("div", "ad-row");
    top.append(button("一覧へ戻る", {
      kind: "m3-btn m3-btn--tonal", iconName: "arrow_back", small: true,
      onClick: () => { view = "list"; current = null; currentData = null; detailError = ""; renderList(); loadList(true); }
    }));
    top.append(el("span", "ad-grow"));
    top.append(t.status === "done" ? badge("解決済み", "ok") : badge("未対応", "error"));
    frag.append(top);

    if (detailError) frag.append(note(detailError, "error", "error"));

    const meta = el("dl", "ad-dl");
    const add = (label, node) => { meta.append(el("dt", null, label)); const dd = el("dd"); dd.append(node); meta.append(dd); };
    add("受付ID", el("code", "ad-mono", shortId(t.id)));
    add("状態", document.createTextNode(t.status === "done" ? "解決済み" : "未対応"));
    if (t.product) add("プロダクト", document.createTextNode(PRODUCT[t.product] || t.product));
    if (t.route_path && t.route_path.length) add("選んだ項目", document.createTextNode(t.route_path.join(" › ")));
    if (t.support_id) {
      const a = el("a", "ad-mono", t.support_id);
      a.href = "/accounts/?sid=" + encodeURIComponent(t.support_id);
      a.title = "このサポート ID を調べる";
      add("サポートID", a);
    }
    if (t.uid) {
      const a = el("a", "ad-mono", t.uid);
      a.href = "/accounts/?uid=" + encodeURIComponent(t.uid);
      add("アカウント", a);
    }
    if (t.created_at) add("作成", document.createTextNode(fmtDateTime(t.created_at)));
    if (t.updated_at) add("更新", document.createTextNode(fmtDateTime(t.updated_at)));
    if (t.expire_at) add("自動削除", document.createTextNode(fmtDateTime(t.expire_at) + "（解決済みから 1 年）"));
    frag.append(meta);

    const msgWrap = el("div", "ad-stack");
    msgs.forEach((m) => {
      const c = el("article", "ad-card");
      const row = el("div", "ad-row");
      row.append(badge(m.role === "admin" ? "サポート" : "あなた", m.role === "admin" ? "info" : "warn"), el("span", "ad-hint", fmtDateTime(m.created_at)));
      c.append(row, el("p", "ad-msg", m.body));
      msgWrap.append(c);
    });
    if (!msgs.length) msgWrap.append(empty("メッセージはありません。", "chat"));
    frag.append(msgWrap);

    // 返信
    const form = el("form", "ad-form");
    const field = el("label", "m3-field");
    const ta = el("textarea");
    ta.rows = 5;
    ta.maxLength = 2000;
    ta.required = true;
    ta.value = drafts[t.id] || "";
    ta.addEventListener("input", () => { drafts[t.id] = ta.value; });
    field.append(el("span", "m3-field__label", "返信（利用者のチャット画面に届きます）"), ta);
    const send = button("返信を送る", { iconName: "send", type: "submit" });
    const row = el("div", "ad-row ad-row--end");
    row.append(send);
    form.append(field, row);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = ta.value.trim();
      if (!text || send.disabled) return;
      send.disabled = true;
      send.classList.add("is-busy");
      try {
        const res = await api("/api/admin/chats/" + encodeURIComponent(t.id) + "/reply", { method: "POST", body: { message: text } });
        delete drafts[t.id];
        detailError = "";
        currentData.messages = msgs.concat(res.message ? [res.message] : []);
        currentData.thread = res.thread || t;
        logAction("chat.reply", t.id, "受付ID " + shortId(t.id));
        toast("返信を送りました");
        renderDetail();
        loadList(true);
      } catch (err) {
        detailError = errorText(err);
        renderDetail();
      }
    });
    frag.append(form);

    // 状態の切替・削除
    const actions = el("div", "ad-row");
    const done = t.status === "done";
    const toggle = button(done ? "未対応に戻す" : "解決済みにする", { kind: "m3-btn m3-btn--tonal", iconName: done ? "undo" : "done", small: true });
    toggle.addEventListener("click", async () => {
      toggle.disabled = true;
      try {
        const res = await api("/api/admin/chats/" + encodeURIComponent(t.id), { method: "PATCH", body: { status: done ? "open" : "done" } });
        currentData.thread = res.thread || { ...t, status: done ? "open" : "done" };
        detailError = "";
        logAction(done ? "chat.reopen" : "chat.done", t.id, "受付ID " + shortId(t.id));
        toast(done ? "未対応に戻しました" : "解決済みにしました");
        renderDetail();
        loadList(true);
      } catch (err) {
        detailError = errorText(err);
        renderDetail();
      }
    });
    const del = button("削除", { kind: "text-btn", iconName: "delete" });
    del.classList.add("ad-danger");
    del.addEventListener("click", async () => {
      const ok = await confirmDialog({ title: "削除しますか？", text: `チャット（受付ID ${shortId(t.id)}）を削除します。元に戻せません。`, ok: "削除", danger: true, icon: "delete" });
      if (!ok) return;
      try {
        await api("/api/admin/chats/" + encodeURIComponent(t.id), { method: "DELETE" });
        logAction("chat.delete", t.id, "受付ID " + shortId(t.id));
        toast("削除しました");
        view = "list";
        current = null;
        currentData = null;
        detailError = "";
        await loadList(true);
        renderList();
      } catch (err) {
        detailError = errorText(err);
        renderDetail();
      }
    });
    actions.append(el("span", "ad-grow"), toggle, del);
    frag.append(actions);

    tabRow.hidden = true;
    listEl.replaceChildren(frag);
    requestAnimationFrame(() => { try { ta.focus(); } catch (e) { /* 何もしない */ } });
  }

  // ---------- 初期化 ----------
  buildUI();
  waitForAdmin();
  // ログアウトしたら一覧を消す（ログインし直したら start 済みのまま読み直す）
  setInterval(() => {
    if (!me() && started) {
      threads = []; counts = { open: 0, done: 0 }; view = "list"; current = null; currentData = null;
      renderCounts();
      if (!chatPanel.hidden) renderList();
    }
  }, 2000);
}
