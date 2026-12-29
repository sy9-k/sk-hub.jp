// SK Hub Support のサポートチャットウィジェット（support/chat-widget.js）
//   support/index.html・support/contact/index.html と、sk-hub.jp の公開ページ全部（_build/template.html の左下で読み込む）が読み込む。
//   外部のウィジェットは /support/chat-widget.js（support.sk-hub.jp では /chat-widget.js）。BASE・API_BASE は読み込んだスクリプトの場所から計算する。
//   ・右下の統一ドック: ↑ ページの先頭へ戻る（スクロール > 240px のときだけ）＋ SK 情報アイコン（frameworks/check.js）＋ チャットランチャー（未読ドット付き）
//     パネルを開いている間（スマホの全画面シートを含む）は ↑ を隠す。
//   ・ランチャー → 開くと 3 タブ（ホーム／チャット／設定）のパネル。
//   ・ホーム: 挨拶・「まずはガイドで解決する」・前回のチャットを続けるカード・5 カテゴリのトピック（「解決しない・直接相談したい」は出さない）
//   ・チャット: ボタン分岐を Bot との会話（吹き出し＋選択ボタン）として流す → 記事カード →「✅ 解決した／まだ解決しない」
//              「まだ解決しない」のあとも、まず同じカテゴリの別の項目・カテゴリの記事一覧で粘る導線を出す。
//              それでも解決しないときだけ「それでも解決しないので問い合わせる」で入力欄へ進み、送信で D1 のスレッドを作る。
//              進行中のスレッドがあれば会話画面（左右吹き出し＋入力欄）。左上の「一覧・新しく始める」でボタン分岐の一覧へ戻れる。
//   ・設定: ガイドで解決する（チャットタブへ）・サポートID（表示・コピー・確認/リセットの記事）・この端末のチャット履歴の削除・お問い合わせチャット（一番下に小さく）
//   ・詰み防止: 分岐・記事の読込失敗（エラー時フォールバック）と、/contact/ から開かれたときは、そのままチャット入力へ進める
//   ・お問い合わせはチャットに一本化（お問い合わせフォームへの誘導リンクは持たない）。/contact/ を開くとチャットを自動で開く（window.SK_CHAT_OPEN で指定も可）
//   ・ほかのページから開くため window.SKChatWidget.open()/close() と [data-skcw-open] のクリックを用意する
//   ・記事カードは window.SKArticles.load()（Firestore の公開記事 + support/articles.json の合算）から取る。
//     無い・読めないときは articles.json にフォールバックし、それもだめならカテゴリ一覧・お問い合わせ・チャットへ案内する
//   ・スレッドのランダムな threadToken は localStorage に持ち、DB にはハッシュだけ。
//     返事の確認（7 秒ごと）はパネルを開いている間だけで、閉じているあいだ・タブが裏にあるあいだは通信しない
//   ・外へ出す文字はすべて textContent（HTML としては読まない）
(function () {
  "use strict";
  if (window.__SKChatWidget) return;
  window.__SKChatWidget = true;

  const script = document.currentScript;
  const scriptUrl = (script && script.src) || location.href;
  const BASE = new URL(".", scriptUrl).toString(); // このページの基礎（support.sk-hub.jp では "/"、sk-hub.jp では "/support/"）
  const ON_SUPPORT = location.hostname === "support.sk-hub.jp";
  // チャットの API。同じサイト（support.sk-hub.jp）では同じオリジン。手元の確認用に window.SK_SUPPORT_API で差し替えられる
  const API_BASE = typeof window.SK_SUPPORT_API === "string"
    ? window.SK_SUPPORT_API.replace(/\/$/, "")
    : (ON_SUPPORT ? "" : "https://support.sk-hub.jp");
  const POLL_MS = 7000;
  const MAX_MESSAGE = 2000;
  const THREAD_KEY = "skhub_chat_thread";
  const LOGO_SRC = "/assets/logo.svg";
  // お問い合わせページ（/contact/）を開いたら、そのままチャットを開く（window.SK_CHAT_OPEN = "chat" | "home" でも指定できる）
  const AUTO_OPEN = (function () {
    try {
      const v = window.SK_CHAT_OPEN;
      if (v === "chat" || v === "home") return v;
      if (/\/contact\/?$/.test(location.pathname)) return "chat";
    } catch (e) { /* 何もしない */ }
    return "";
  })();
  // お問い合わせページ（/contact/・window.SK_CHAT_OPEN="chat"）から開かれたときだけの詰み防止（そのままチャットへ進める）
  const CONTACT_ENTRY = (function () {
    try {
      return AUTO_OPEN === "chat" || /\/contact\/?$/.test(location.pathname);
    } catch (e) { return false; }
  })();

  const t = (s) => (window.SKI18N && typeof window.SKI18N.t === "function") ? window.SKI18N.t(s) : s;

  // ---------- 小さな道具 ----------
  function h(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function msr(name) {
    const s = h("span", "msr");
    s.setAttribute("aria-hidden", "true");
    s.textContent = name;
    return s;
  }
  // SVG のアイコン（SK のアイコンサブセットに arrow_upward が入っていないので、軽量のインライン SVG を使う）
  function svgIcon(d) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "22"); svg.setAttribute("height", "22");
    svg.setAttribute("fill", "currentColor"); svg.setAttribute("aria-hidden", "true"); svg.setAttribute("focusable", "false");
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
    return svg;
  }
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 保存できなくても動く */ } },
    remove(k) { try { localStorage.removeItem(k); } catch (e) { /* 同上 */ } },
  };

  // 保存するスレッド: { id, token, status, route, product, updatedAt, lastBody, lastRole, lastAt, lastId, lastReadId, unread }
  function loadThread() {
    try {
      const v = JSON.parse(store.get(THREAD_KEY) || "null");
      if (!v || typeof v.id !== "string" || typeof v.token !== "string") return null;
      if (v.status === "done") { store.remove(THREAD_KEY); return null; }
      return v;
    } catch (e) { return null; }
  }
  function saveThread(th) { store.set(THREAD_KEY, JSON.stringify(th)); }
  function clearThread() { store.remove(THREAD_KEY); }

  function safeDate(ms) { const n = Number(ms); return isFinite(n) && n > 0 ? new Date(n) : null; }
  function fmtTime(ms) {
    const d = safeDate(ms); if (!d) return "";
    try { return d.toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }); } catch (e) { return ""; }
  }
  function fmtClock(ms) {
    const d = safeDate(ms); if (!d) return "";
    try { return d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }); } catch (e) { return ""; }
  }
  function fmtDay(ms) {
    const d = safeDate(ms); if (!d) return "";
    try { return d.toLocaleDateString("ja-JP", { year: "numeric", month: "long", day: "numeric", weekday: "short" }); } catch (e) { return ""; }
  }
  function dayKey(ms) {
    const d = safeDate(ms); if (!d) return "";
    return d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate();
  }
  function oneLine(s) { return String(s == null ? "" : s).replace(/\s+/g, " ").trim(); }
  function badgeText(n) { return n > 9 ? "9+" : String(n); }

  // ---------- 状態 ----------
  function freshFlow() {
    return {
      cat: null, grp: null, item: null,
      route: [], product: "",
      stage: "loading",   // loading | root | groups | items | articles | unresolved | resolved | composer | error
      log: [],            // [{ who: "bot" | "user", text }]
      pending: null,      // { kind: "categories" | "groups" | "items" | "articles" | "unresolved" | "resolved" | "composer" }
      history: [],        // 「ひとつ前の質問に戻る」用の控え
    };
  }
  const state = {
    open: false,
    tab: "home",          // home | chat | settings
    chatMode: "flow",     // flow（ボタン分岐）| thread（進行中のスレッド）
    flows: null,
    flowsError: false,
    articles: null,       // Map<id, article>
    articlesFailed: false,
    region: "",
    flow: freshFlow(),
    thread: null,
    threadStatus: "open",
    messages: [],
    messagesLoaded: false,
    unread: 0,
    chatLoading: false,
    chatError: "",
    chatNotice: "",
    draft: "",
    busy: false,
    pollTimer: null,
    settingsConfirm: false,
    historyNote: "",
  };
  const els = {};

  // ---------- 地域（SKRegion）とボタンの表示 ----------
  function productAllowed(product, region) {
    if (!product || !region) return true;
    if (window.SKRegion && typeof window.SKRegion.hasProduct === "function") return window.SKRegion.hasProduct(region, product);
    return true;
  }
  function itemProduct(item, group, category) {
    return (item && item.product) || (group && group.product) || (category && category.product) || "";
  }
  function visibleCategories() {
    const cats = (state.flows && state.flows.categories) || [];
    return cats.filter((c) => {
      // 「解決しない・直接相談したい」のような直接相談カテゴリは最初から出さない（記事確認のあとだけ問い合わせ導線を出す）
      if (c.direct) return false;
      if (!productAllowed(c.product, state.region)) return false;
      if (Array.isArray(c.groups) && c.groups.length) return visibleGroups(c).length > 0;
      return visibleItems(c.items, null, c).length > 0;
    });
  }
  function visibleGroups(cat) {
    return (cat.groups || []).filter((g) => productAllowed(g.product, state.region) && visibleItems(g.items, g, cat).length > 0);
  }
  function visibleItems(items, group, category) {
    return (items || []).filter((it) => productAllowed(itemProduct(it, group, category), state.region));
  }

  function initRegion() {
    try {
      if (window.SKRegion && typeof window.SKRegion.get === "function") state.region = window.SKRegion.get() || "";
      if (window.SKRegion && typeof window.SKRegion.resolve === "function") {
        window.SKRegion.resolve().then((r) => {
          r = r || "";
          if (r !== state.region) {
            state.region = r;
            if (state.open) {
              if (state.tab === "home") renderHome();
              else if (state.tab === "chat" && state.chatMode === "flow") renderChatTab();
            }
          }
        }).catch(() => {});
      }
    } catch (e) { /* SKRegion が無くても全部分岐を出す */ }
  }

  // ---------- データの読み込み（分岐・記事） ----------
  let flowsPromise = null;
  function ensureFlows() {
    if (state.flows) return Promise.resolve(state.flows);
    if (!flowsPromise) {
      flowsPromise = fetch(new URL("chat-flows.json", BASE).toString(), { cache: "no-cache" })
        .then((res) => { if (!res.ok) throw new Error(String(res.status)); return res.json(); })
        .then((data) => {
          if (!data || !Array.isArray(data.categories)) throw new Error("shape");
          state.flows = data;
          state.flowsError = false;
          return data;
        })
        .catch(() => { state.flowsError = true; flowsPromise = null; return null; });
    }
    return flowsPromise;
  }

  let articlesPromise = null;
  function ensureArticles() {
    if (state.articles) return Promise.resolve(state.articles);
    if (!articlesPromise) {
      articlesPromise = (async () => {
        let list = null;
        // 1) ページと同じ読み込み（Firestore の公開記事 + articles.json の合算。SKArticles.load）
        try {
          if (window.SKArticles && typeof window.SKArticles.load === "function") {
            const d = await window.SKArticles.load();
            if (d && Array.isArray(d.articles) && d.articles.length) list = d.articles;
          }
        } catch (e) { /* 次の手段へ */ }
        // 2) articles.json だけでも読む
        if (!list) {
          try {
            const res = await fetch(new URL("articles.json", BASE).toString(), { cache: "no-cache" });
            if (res.ok) {
              const d = await res.json();
              if (d && Array.isArray(d.articles)) list = d.articles;
            }
          } catch (e) { /* 読めなければあきらめる */ }
        }
        if (!list) { state.articlesFailed = true; articlesPromise = null; return null; }
        const map = new Map();
        list.forEach((a) => { if (a && typeof a.id === "string") map.set(a.id, a); });
        state.articles = map;
        state.articlesFailed = false;
        return map;
      })();
    }
    return articlesPromise;
  }

  // ---------- チャット API ----------
  async function apiFetch(path, { method = "GET", token, threadToken, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = "Bearer " + token;
    if (threadToken) headers["X-Thread-Token"] = threadToken;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(API_BASE + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* 空の応答 */ }
    return { ok: res.ok, status: res.status, data };
  }

  function isViewingThread() {
    return !!(state.open && state.tab === "chat" && state.chatMode === "thread" && state.thread
      && (!document.visibilityState || document.visibilityState === "visible"));
  }
  function lastMsgId() {
    const m = state.messages[state.messages.length - 1];
    return m && m.id ? m.id : "";
  }
  function computeUnread(viewing) {
    const th = state.thread;
    if (!th || viewing) { state.unread = 0; return; }
    const msgs = state.messages;
    let idx = -1;
    if (th.lastReadId) idx = msgs.findIndex((m) => m.id === th.lastReadId);
    let n = 0;
    for (let i = idx + 1; i < msgs.length; i++) if (msgs[i] && msgs[i].role === "admin") n += 1;
    state.unread = n;
  }
  function markThreadRead() {
    const th = state.thread;
    if (!th) return;
    const last = state.messages[state.messages.length - 1];
    let dirty = false;
    if (last && last.id && th.lastReadId !== last.id) { th.lastReadId = last.id; dirty = true; }
    if (th.unread) { th.unread = 0; dirty = true; }
    state.unread = 0;
    if (dirty && state.threadStatus !== "done") saveThread(th);
  }
  function rememberSummary(th, msgs) {
    const last = msgs && msgs.length ? msgs[msgs.length - 1] : null;
    if (last) {
      th.lastBody = typeof last.body === "string" ? last.body : "";
      th.lastRole = last.role === "admin" ? "admin" : "user";
      th.lastAt = last.created_at || Date.now();
      th.lastId = last.id || "";
    }
  }

  async function fetchMessages() {
    const th = state.thread;
    if (!th) return false;
    let res;
    try {
      res = await apiFetch("/api/chat/threads/" + encodeURIComponent(th.id) + "/messages", { threadToken: th.token });
    } catch (e) {
      state.chatError = "通信できませんでした。インターネットの接続を確かめてください。";
      return false;
    }
    if (res.status === 404 || res.status === 403) { handleThreadGone(res.status); return false; }
    if (!res.ok) { state.chatError = "メッセージを読み込めませんでした。通信を確かめてください。"; return false; }
    state.chatError = "";
    const data = res.data || {};
    state.messages = Array.isArray(data.messages) ? data.messages : [];
    state.messagesLoaded = true;
    state.threadStatus = data.thread && data.thread.status === "done" ? "done" : "open";
    th.status = state.threadStatus;
    if (data.thread) {
      if (typeof data.thread.updated_at === "number") th.updatedAt = data.thread.updated_at;
      if (Array.isArray(data.thread.route_path) && data.thread.route_path.length) th.route = data.thread.route_path.slice(0, 12);
      if (typeof data.thread.product === "string") th.product = data.thread.product;
    }
    rememberSummary(th, state.messages);
    const viewing = isViewingThread();
    if (state.threadStatus === "done") {
      clearThread();
      state.unread = 0;
      if (!viewing) {
        // 見ていないタブで解決済みになっていたら、ホームなどの「前回のチャット」を片付ける
        state.thread = null;
        state.messages = [];
        state.messagesLoaded = false;
        state.threadStatus = "open";
      }
    } else if (viewing) {
      markThreadRead();
    } else {
      computeUnread(false);
      th.unread = state.unread;
      saveThread(th);
    }
    updateBadges();
    return true;
  }

  function handleThreadGone(status) {
    clearThread();
    state.thread = null;
    state.messages = [];
    state.messagesLoaded = false;
    state.threadStatus = "open";
    state.unread = 0;
    state.chatNotice = status === 403
      ? "前回の相談を開けませんでした。新しくご相談ください。"
      : "前回の相談は見つかりませんでした。新しくご相談ください。";
    if (state.chatMode === "thread") { state.chatMode = "flow"; }
    if (!state.flow || state.flow.stage === "loading" || state.flow.stage === "composer") {
      flowStartRoot();
    } else if (state.chatNotice) {
      state.flow.log.push({ who: "bot", text: state.chatNotice });
      state.chatNotice = "";
    }
    updateBadges();
    if (state.open) {
      if (state.tab === "chat") renderChatTab();
      else if (state.tab === "home") renderHome();
      else if (state.tab === "settings") renderSettings();
    }
  }

  async function startThread(text) {
    if (state.busy || !text) return;
    state.busy = true;
    state.chatError = "";
    redrawComposer();
    try {
      let token = "";
      try {
        if (window.SKBridge && typeof window.SKBridge.token === "function") {
          const v = await window.SKBridge.token();
          if (v && typeof v.token === "string") token = v.token;
        }
      } catch (e) { /* 未ログインでも相談できる */ }
      const f = state.flow;
      const route = f && Array.isArray(f.route) ? f.route.slice(0, 12) : [];
      const product = (f && f.product) || "";
      const supportId = store.get("skhub_uuid") || "";
      const body = { message: text, route_path: route, product };
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(supportId)) body.support_id = supportId;
      const res = await apiFetch("/api/chat/threads", { method: "POST", token: token || undefined, body });
      if (!res.ok || !res.data || !res.data.thread) {
        state.chatError = res.status === 400 ? "内容を確認してください（2000 文字まで）。"
          : res.status === 429 ? "少し時間をおいてから送ってください。"
          : res.status === 503 ? "チャットはまだ準備中です。時間をおいてもう一度お試しください。"
          : "チャットを開始できませんでした。時間をおいてもう一度お試しください。";
        return;
      }
      const first = res.data.message ? [res.data.message] : [];
      const th = {
        id: res.data.thread.id,
        token: res.data.threadToken,
        status: res.data.thread.status || "open",
        route,
        product,
        updatedAt: res.data.thread.updated_at || Date.now(),
        lastBody: text,
        lastRole: "user",
        lastAt: (first[0] && first[0].created_at) || Date.now(),
        lastId: (first[0] && first[0].id) || "",
        lastReadId: (first[0] && first[0].id) || "",
        unread: 0,
      };
      state.thread = th;
      state.threadStatus = state.thread.status === "done" ? "done" : "open";
      state.messages = first;
      state.messagesLoaded = true;
      state.unread = 0;
      state.draft = "";
      state.chatNotice = "";
      saveThread(th);
      state.chatMode = "thread";
    } catch (e) {
      state.chatError = "通信できませんでした。インターネットの接続を確かめてください。";
    } finally {
      state.busy = false;
      if (state.open && state.tab === "chat") { render(); scrollThreadBottom(); }
      updateBadges();
      updatePolling();
    }
  }

  async function sendMessage(text) {
    if (state.busy || !state.thread || !text) return;
    state.busy = true;
    state.chatError = "";
    redrawComposer();
    const th = state.thread;
    try {
      const res = await apiFetch("/api/chat/threads/" + encodeURIComponent(th.id) + "/messages", {
        method: "POST",
        threadToken: th.token,
        body: { message: text },
      });
      if (res.status === 409) {
        state.threadStatus = "done";
        th.status = "done";
        clearThread();
        state.chatError = "この相談は解決済みになりました。新しいご相談は、最初に戻って始められます。";
      } else if (res.status === 403 || res.status === 404) {
        clearThread();
        state.thread = null;
        state.messages = [];
        state.messagesLoaded = false;
        state.threadStatus = "open";
        state.chatMode = "flow";
        state.chatNotice = "この相談は見つかりませんでした。最初に戻って新しくご相談ください。";
        flowStartRoot();
      } else if (!res.ok) {
        state.chatError = res.status === 429 ? "少し時間をおいてから送ってください。" : "送信できませんでした。時間をおいてもう一度お試しください。";
      } else {
        state.draft = "";
        if (res.data && res.data.message) state.messages.push(res.data.message);
        rememberSummary(th, state.messages);
        th.lastReadId = th.lastId;
        th.unread = 0;
        state.unread = 0;
        saveThread(th);
      }
    } catch (e) {
      state.chatError = "通信できませんでした。インターネットの接続を確かめてください。";
    } finally {
      state.busy = false;
      if (state.open && state.tab === "chat") { render(); scrollThreadBottom(); }
      updateBadges();
      updatePolling();
    }
  }

  async function pollOnce() {
    if (!state.open || !state.thread || state.threadStatus !== "open" || state.busy) return;
    if (document.visibilityState && document.visibilityState !== "visible") return;
    const th = state.thread;
    const before = lastMsgId();
    const beforeStatus = state.threadStatus;
    const beforeUnread = state.unread;
    await fetchMessages();
    if (!state.open) return;
    const after = lastMsgId();
    const changed = after !== before || state.threadStatus !== beforeStatus || state.thread !== th;
    if (state.tab === "chat" && state.chatMode === "thread") {
      if (state.thread) {
        if (changed) { render(); scrollThreadBottom(); }
        else if (state.chatError) refreshThreadMessages();
      }
    } else if (state.tab === "home") {
      if (changed || state.unread !== beforeUnread) renderHome();
    } else if (state.tab === "chat" && state.chatMode === "flow") {
      if (changed || state.unread !== beforeUnread) renderChatTab();
    } else if (state.tab === "settings") {
      if (changed) renderSettings();
    }
    updateBadges();
    updatePolling();
  }

  function stopPolling() {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  }
  function updatePolling() {
    const should = state.open && state.thread && state.threadStatus === "open"
      && (!document.visibilityState || document.visibilityState === "visible");
    if (should) {
      if (!state.pollTimer) state.pollTimer = setInterval(pollOnce, POLL_MS);
    } else {
      stopPolling();
    }
  }

  // 開いたとき・タブを移ったときに、見ていないあいだに届いた返事を 1 回だけ取りに行く（パネルが開いているときだけ）
  function refreshThreadInBackground() {
    if (!state.thread || state.busy || state.chatLoading) return;
    const th = state.thread;
    fetchMessages().then(() => {
      if (!state.open) return;
      if (state.tab === "home") renderHome();
      else if (state.tab === "chat" && state.chatMode === "flow") renderChatTab();
      else if (state.tab === "settings") renderSettings();
      updateBadges();
      updatePolling();
    });
  }

  // ---------- ボタン分岐（Bot との会話） ----------
  function flowStartRoot() {
    state.flow = freshFlow();
    state.flow.stage = "root";
    state.draft = "";
    state.chatError = "";
    if (state.chatNotice) {
      state.flow.log.push({ who: "bot", text: state.chatNotice });
      state.chatNotice = "";
    }
    state.flow.log.push({ who: "bot", text: "こんにちは！SK Hub Support です。どのようなことでお困りですか？" });
    state.flow.pending = { kind: "categories" };
    if (!state.flows && !state.flowsError) {
      ensureFlows().then((d) => {
        if (d && state.open && state.tab === "chat" && state.chatMode === "flow") renderChatTab();
      });
    }
  }

  function snapFlow() {
    const f = state.flow;
    return { cat: f.cat, grp: f.grp, item: f.item, route: f.route.slice(), product: f.product, stage: f.stage, log: f.log.slice(), pending: f.pending };
  }
  function restoreFlow(s) {
    const f = state.flow;
    f.cat = s.cat; f.grp = s.grp; f.item = s.item;
    f.route = s.route.slice(); f.product = s.product; f.stage = s.stage;
    f.log = s.log.slice(); f.pending = s.pending;
  }
  function flowBack() {
    const prev = state.flow.history.pop();
    if (!prev) return;
    restoreFlow(prev);
    state.chatError = "";
    renderChatTab();
  }
  function flowPush(b, text) { state.flow.log.push({ who: b, text }); }

  function flowPickCategory(cat) {
    const f = state.flow;
    f.history.push(snapFlow());
    flowPush("user", cat.label);
    f.cat = cat; f.grp = null; f.item = null;
    f.route = [cat.label];
    f.product = cat.product || "";
    if (Array.isArray(cat.groups) && cat.groups.length) {
      f.stage = "groups";
      flowPush("bot", "どのアプリについてですか？");
      f.pending = { kind: "groups" };
    } else {
      f.stage = "items";
      flowPush("bot", "いちばん近いものを選んでください。");
      f.pending = { kind: "items" };
    }
    renderChatTab();
  }
  function flowPickGroup(g) {
    const f = state.flow;
    f.history.push(snapFlow());
    flowPush("user", g.label);
    f.grp = g; f.item = null;
    f.route = [f.cat.label, g.label];
    f.product = g.product || f.cat.product || "";
    f.stage = "items";
    flowPush("bot", "いちばん近いものを選んでください。");
    f.pending = { kind: "items" };
    renderChatTab();
  }
  function flowPickItem(it) {
    const f = state.flow;
    f.history.push(snapFlow());
    flowPush("user", it.label);
    f.item = it;
    f.route = [...f.route, it.label].slice(0, 12);
    f.product = itemProduct(it, f.grp, f.cat);
    f.stage = "articles";
    flowPush("bot", "こちらの記事が近いかもしれません。");
    f.pending = { kind: "articles" };
    if (!state.articles && !state.articlesFailed) {
      ensureArticles().then(() => {
        if (state.open && state.tab === "chat" && state.chatMode === "flow") renderChatTab();
      });
    }
    renderChatTab();
  }
  function flowFeedback(kind) {
    const f = state.flow;
    f.history.push(snapFlow());
    if (kind === "resolved") {
      flowPush("user", "✅ 解決した");
      flowPush("bot", "解決してよかったです！ほかに困ったことがあれば、いつでもこのボタンから開いてください。");
      f.stage = "resolved";
      f.pending = { kind: "resolved" };
    } else {
      flowPush("user", "まだ解決しない");
      flowPush("bot", "ほかに近い記事がないか、もう一度探してみましょう。それでも解決しない場合は、ここから問い合わせできます。");
      f.stage = "unresolved";
      f.pending = { kind: "unresolved" };
    }
    renderChatTab();
  }
  // 「まだ解決しない」のあと、同じカテゴリの別の項目に戻ってもう一度探してもらう（問い合わせの前の粘り）
  function flowRetryCategory() {
    const f = state.flow;
    if (!f.cat) { flowStartRoot(); renderChatTab(); return; }
    f.history.push(snapFlow());
    flowPush("user", "同じカテゴリの別の項目を探す");
    f.grp = null; f.item = null;
    f.route = [f.cat.label];
    f.product = f.cat.product || "";
    if (Array.isArray(f.cat.groups) && f.cat.groups.length) {
      f.stage = "groups";
      flowPush("bot", "どのアプリについてですか？");
      f.pending = { kind: "groups" };
    } else {
      f.stage = "items";
      flowPush("bot", "いちばん近いものを選んでください。");
      f.pending = { kind: "items" };
    }
    renderChatTab();
  }
  function flowStartComposer() {
    const f = state.flow;
    f.history.push(snapFlow());
    f.stage = "composer";
    flowPush("bot", "メッセージを書いて送ってください。返事はこの画面に届きます。");
    f.pending = { kind: "composer" };
    if (!state.draft) {
      const last = f.route.length ? f.route[f.route.length - 1] : "";
      state.draft = last ? "「" + last + "」のことで困っています。\n" : "";
    }
    renderChatTab();
    focusThreadInput();
  }
  function flowUnresolvedAction() {
    if (state.thread && state.threadStatus === "open") {
      state.chatMode = "thread";
      enterThread();
    } else {
      if (state.thread && state.threadStatus === "done") {
        clearThread();
        state.thread = null; state.messages = []; state.messagesLoaded = false; state.threadStatus = "open"; state.unread = 0;
      }
      flowStartComposer();
    }
  }

  // ---------- 遷移（タブ・スレッド） ----------
  function enterThread() {
    state.chatError = "";
    if (!state.thread) {
      const stored = loadThread();
      if (stored) {
        state.thread = stored;
        state.threadStatus = "open";
        state.messages = [];
        state.messagesLoaded = false;
        state.unread = typeof stored.unread === "number" ? stored.unread : 0;
      }
    }
    if (!state.thread) {
      state.chatMode = "flow";
      if (!state.flow || state.flow.stage === "loading") flowStartRoot();
      render();
      updatePolling();
      return;
    }
    updatePolling();
    if (state.messagesLoaded) {
      if (state.threadStatus === "open") { state.unread = 0; markThreadRead(); }
      render();
      scrollThreadBottom();
      updateBadges();
      return;
    }
    state.chatLoading = true;
    render();
    fetchMessages().then(() => {
      state.chatLoading = false;
      if (!state.open) return;
      if (state.tab === "chat") { render(); scrollThreadBottom(); }
      updateBadges();
      updatePolling();
    });
  }

  function openFlowFromThread() {
    state.tab = "chat";
    state.chatMode = "flow";
    flowStartRoot();
    render();
    updatePolling();
  }

  function resetThreadForNew() {
    clearThread();
    state.thread = null; state.messages = []; state.messagesLoaded = false; state.threadStatus = "open";
    state.unread = 0; state.draft = ""; state.chatError = ""; state.chatNotice = "";
    state.chatMode = "flow";
    flowStartRoot();
    updateBadges(); updatePolling();
    render();
  }

  function setTab(tab) {
    if (tab !== "home" && tab !== "chat" && tab !== "settings") return;
    state.tab = tab;
    if (tab === "chat") {
      if (state.thread) {
        state.chatMode = "thread";
        enterThread();
      } else {
        state.chatMode = "flow";
        if (!state.flow || state.flow.stage === "loading") flowStartRoot();
        render();
        updatePolling();
      }
      updateBadges();
      return;
    }
    render();
    updatePolling();
    if (state.thread && tab === "home") refreshThreadInBackground();
  }

  function openNewConsult() {
    state.tab = "chat";
    state.chatMode = "flow";
    flowStartRoot();
    render();
    updatePolling();
  }

  // ---------- 画面の部品 ----------
  function setBody(...nodes) {
    els.body.classList.remove("skcw-body--thread");
    els.threadScroll = null;
    els.chatForm = null;
    els.body.replaceChildren(...nodes);
    els.body.scrollTop = 0;
  }
  function scrollThreadBottom() {
    requestAnimationFrame(() => {
      try { if (els.threadScroll) els.threadScroll.scrollTop = els.threadScroll.scrollHeight; } catch (e) { /* 何もしない */ }
    });
  }
  function linkTo(rel) { return new URL(rel, BASE).toString(); }
  function noteEl(text, kind) { return h("p", "skcw-note" + (kind ? " skcw-note--" + kind : ""), text); }
  function linkBtn(cls, rel, label, icon) {
    const a = h("a", cls);
    a.href = linkTo(rel);
    if (icon) a.append(msr(icon));
    a.append(document.createTextNode(label));
    return a;
  }
  function logoAvatar() {
    const av = h("span", "skcw-avatar");
    av.setAttribute("aria-hidden", "true");
    const img = h("img");
    img.src = LOGO_SRC; img.alt = ""; img.width = 20; img.height = 20;
    av.append(img);
    return av;
  }
  function backChip() {
    const b = h("button", "skcw-backchip");
    b.type = "button";
    b.append(msr("arrow_back"), document.createTextNode("ひとつ前の質問に戻る"));
    b.addEventListener("click", flowBack);
    return b;
  }
  function choiceButton(iconName, label, onClick) {
    const b = h("button", "skcw-choice");
    b.type = "button";
    b.append(msr(iconName || "chevron_right"), h("span", "skcw-choice-label", label));
    const chev = msr("chevron_right");
    chev.classList.add("skcw-chev");
    b.append(chev);
    b.addEventListener("click", onClick);
    return b;
  }
  function articleCard(a) {
    const card = h("a", "skcw-article");
    card.href = new URL("?a=" + encodeURIComponent(a.id), BASE).toString();
    card.target = "_blank";
    card.rel = "noopener";
    card.append(h("span", "skcw-article-title", a.title || a.id));
    if (a.summary) card.append(h("span", "skcw-article-summary", a.summary));
    const more = h("span", "skcw-article-more", "記事を読む");
    more.append(msr("arrow_forward"));
    card.append(more);
    return card;
  }
  // 問い合わせチャットのボタン（進行中のスレッドがあれば戻る、なければ入力欄へ）。
  // 使うのは「記事確認のあと、それでも解決しないとき」と「エラー時のフォールバック」「/contact/ から来たとき」だけ
  function chatActionBtn(label, primary) {
    const b = h("button", "skcw-btn " + (primary ? "skcw-btn--primary" : "skcw-btn--tonal"));
    b.type = "button";
    b.append(msr("chat_bubble"), document.createTextNode(label));
    b.addEventListener("click", flowUnresolvedAction);
    return b;
  }
  function feedbackBlock() {
    const wrap = h("div", "skcw-feedback");
    wrap.append(h("p", "skcw-feedback-q", "これで解決しましたか？"));
    const row = h("div", "skcw-row");
    const ok = h("button", "skcw-btn skcw-btn--tonal", "✅ 解決した");
    ok.type = "button";
    ok.addEventListener("click", () => flowFeedback("resolved"));
    const ng = h("button", "skcw-btn skcw-btn--primary", "まだ解決しない");
    ng.type = "button";
    ng.addEventListener("click", () => flowFeedback("unresolved"));
    row.append(ok, ng);
    wrap.append(row);
    return wrap;
  }

  function redrawComposer() {
    // 送信中だけ、入力欄とボタンの状態を変える（画面全体は作り直さない）
    if (els.chatForm) {
      const ta = els.chatForm.querySelector("textarea");
      const btn = els.chatForm.querySelector("button[type=submit]");
      if (ta) ta.disabled = state.busy;
      if (btn) btn.disabled = state.busy || !ta || !ta.value.trim();
    }
  }
  function focusThreadInput() {
    const ta = els.chatForm && els.chatForm.querySelector("textarea");
    if (!ta) return;
    requestAnimationFrame(() => { try { ta.focus({ preventScroll: true }); } catch (e) { /* 何もしない */ } });
  }

  function messageComposer(isNew) {
    const form = h("form", "skcw-compose");
    form.setAttribute("data-skcw-chat-form", "");
    els.chatForm = form;
    const row = h("div", "skcw-inputrow");
    const ta = h("textarea", "skcw-input");
    ta.rows = 1;
    ta.maxLength = MAX_MESSAGE;
    ta.value = state.draft;
    ta.placeholder = isNew ? "困っていることを書いてください（起きたこと・端末やブラウザなど）" : "メッセージを書く";
    ta.setAttribute("aria-label", "メッセージ");
    ta.disabled = state.busy;
    const send = h("button", "skcw-send");
    send.type = "submit";
    send.setAttribute("aria-label", isNew ? "送信して相談を始める" : "送信");
    send.disabled = state.busy || !state.draft.trim();
    send.append(msr("arrow_forward"));
    const meta = h("div", "skcw-compose-meta");
    const hint = h("span", "skcw-hint", "Enter で送信・Shift＋Enter で改行");
    const count = h("span", "skcw-count", state.draft.length + " / " + MAX_MESSAGE);
    meta.append(hint, count);
    const autosize = () => {
      ta.style.height = "auto";
      const hgt = Math.min(ta.scrollHeight || 0, 120);
      if (hgt) ta.style.height = Math.max(32, hgt) + "px";
    };
    const sync = () => { count.textContent = ta.value.length + " / " + MAX_MESSAGE; send.disabled = state.busy || !ta.value.trim(); autosize(); };
    ta.addEventListener("input", () => { state.draft = ta.value; sync(); });
    ta.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      if (e.isComposing || e.keyCode === 229) return; // 日本語変換の確定回は送らない
      const coarse = !!(window.matchMedia && window.matchMedia("(hover: none)").matches);
      if (e.metaKey || e.ctrlKey || (!e.shiftKey && !coarse)) {
        e.preventDefault();
        if (!send.disabled) form.requestSubmit();
      }
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = ta.value.trim();
      if (!text || state.busy) return;
      if (isNew) startThread(text); else sendMessage(text);
    });
    row.append(ta, send);
    form.append(row, meta);
    setTimeout(autosize, 0);
    return form;
  }

  // ---------- タブの見た目 ----------
  function updateTabs() {
    if (!els.tabBtns) return;
    Object.keys(els.tabBtns).forEach((id) => {
      const btn = els.tabBtns[id];
      btn.setAttribute("aria-selected", String(state.tab === id));
      if (id === "chat") {
        const badge = btn.querySelector(".skcw-tab-badge");
        if (badge) { badge.hidden = !(state.unread > 0); badge.textContent = badgeText(state.unread); }
      }
    });
  }
  function updateLauncher() {
    if (!els.launcher) return;
    const badge = els.launcher.querySelector(".skcw-launcher-badge");
    if (badge) { badge.hidden = !(state.unread > 0); badge.textContent = badgeText(state.unread); }
    const ic = els.launcher.querySelector(".msr");
    if (ic) ic.textContent = state.open ? "close" : "chat_bubble";
    els.launcher.setAttribute("aria-label", state.open ? "サポートチャットを閉じる" : "サポートチャットを開く");
    els.launcher.setAttribute("aria-expanded", String(state.open));
  }
  function updateBadges() { updateTabs(); updateLauncher(); }

  function render() {
    if (!els.body) return;
    if (state.tab === "home") renderHome();
    else if (state.tab === "settings") renderSettings();
    else renderChatTab();
    updateBadges();
  }

  // ---------- ホームタブ ----------
  function resumeCard() {
    const th = state.thread;
    const card = h("button", "skcw-resume");
    card.setAttribute("data-skcw-resume", "");
    card.type = "button";
    const top = h("div", "skcw-resume-top");
    const ic = h("span", "skcw-resume-ic");
    ic.append(msr("chat_bubble"));
    top.append(ic, h("span", "skcw-resume-title", "前回のチャットを続ける"));
    if (state.unread > 0) top.append(h("span", "skcw-unread", badgeText(state.unread)));
    card.append(top);
    const body = th.lastBody ? oneLine(th.lastBody) : "前回の相談の続きを開く";
    card.append(h("span", "skcw-resume-preview", (th.lastRole === "admin" ? "サポート: " : "あなた: ") + body));
    const meta = h("span", "skcw-resume-meta");
    const when = fmtTime(th.lastAt || th.updatedAt || 0);
    meta.append(h("span", "skcw-resume-time", when));
    const go = h("span", "skcw-resume-go");
    go.append(document.createTextNode("チャットを開く"), msr("chevron_right"));
    meta.append(go);
    card.append(meta);
    card.addEventListener("click", () => { state.tab = "chat"; state.chatMode = "thread"; updateTabs(); enterThread(); });
    return card;
  }

  function topicTile(cat) {
    const b = h("button", "skcw-topic");
    b.type = "button";
    const ic = h("span", "skcw-topic-ic");
    ic.append(msr(cat.icon || "help"));
    b.append(ic, h("span", "skcw-topic-label", cat.label));
    b.addEventListener("click", () => {
      state.tab = "chat";
      state.chatMode = "flow";
      flowStartRoot();
      flowPickCategory(cat);
      updateBadges();
      updatePolling();
    });
    return b;
  }

  function renderHome() {
    const wrap = h("div", "skcw-home");

    const greet = h("section", "skcw-greet");
    greet.append(h("p", "skcw-hello", "こんにちは！何かお困りですか？"));
    greet.append(h("p", "skcw-sub", "まずはボタン選択ですぐ解決できます。"));
    wrap.append(greet);

    // メインの CTA（まずはガイドで自己解決。押したら必ずボタン分岐の先頭から）
    const cta = h("button", "skcw-cta");
    cta.setAttribute("data-skcw-cta", "");
    cta.type = "button";
    const ctaIc = h("span", "skcw-cta-ic");
    ctaIc.append(msr("menu_book"));
    const ctaTx = h("span", "skcw-cta-tx");
    ctaTx.append(h("b", null, "まずはガイドで解決する"), h("small", null, "困っていることを選んで、近い記事を探します"));
    const ctaChev = msr("chevron_right");
    ctaChev.classList.add("skcw-chev");
    cta.append(ctaIc, ctaTx, ctaChev);
    cta.addEventListener("click", openNewConsult);
    wrap.append(cta);

    // 進行中のスレッドがあれば「前回のチャットを続ける」
    if (state.thread && state.threadStatus === "open") wrap.append(resumeCard());

    // トピック（5 カテゴリ。直接相談は出さない）
    const topics = h("section", "skcw-topics");
    topics.append(h("h3", "skcw-sec-title", "トピックから探す"));
    if (state.flows) {
      const grid = h("div", "skcw-topic-list");
      visibleCategories().forEach((cat) => grid.append(topicTile(cat)));
      topics.append(grid);
    } else if (state.flowsError) {
      const col = h("div", "skcw-col");
      col.append(noteEl("トピックを読み込めませんでした。"));
      const retry = h("button", "skcw-btn skcw-btn--tonal skcw-btn--sm", "もう一度読み込む");
      retry.type = "button";
      retry.addEventListener("click", () => {
        state.flowsError = false; flowsPromise = null; renderHome();
        ensureFlows().then((d) => { if (d && state.open && state.tab === "home") renderHome(); });
      });
      col.append(retry);
      topics.append(col);
    } else {
      topics.append(h("p", "skcw-loading", "読み込み中…"));
      ensureFlows().then((d) => { if (d && state.open && state.tab === "home") renderHome(); });
    }
    wrap.append(topics);

    const foot = h("div", "skcw-home-foot");
    foot.append(h("p", "skcw-small", "記事で解決しない場合は、ガイドの最後からそのまま相談できます。"));
    wrap.append(foot);

    setBody(wrap);
  }

  // ---------- チャットタブ ----------
  function renderChatTab() {
    if (!els.body) return;
    if (state.chatMode === "thread" && state.thread) { renderThreadView(); return; }
    if (state.chatMode === "thread" && !state.thread) state.chatMode = "flow";
    if (!state.flow || state.flow.stage === "loading") flowStartRoot();
    renderFlowView();
  }

  function flowBubbleRow(b, showAvatar) {
    const isUser = b.who === "user";
    const row = h("div", "skcw-msgrow skcw-msgrow--" + (isUser ? "user" : "bot") + (isUser ? "" : (showAvatar ? "" : " skcw-msgrow--cont")));
    if (!isUser && showAvatar) row.append(logoAvatar());
    row.append(h("div", "skcw-bubble skcw-bubble--" + (isUser ? "user" : "bot"), b.text));
    return row;
  }

  function miniResume() {
    const b = h("button", "skcw-mini-resume");
    b.type = "button";
    const ic = h("span", "skcw-mini-ic");
    ic.append(msr("chat_bubble"));
    b.append(ic, h("span", "skcw-mini-tx", "前回のチャットを続ける"));
    if (state.unread > 0) b.append(h("span", "skcw-unread", badgeText(state.unread)));
    const chev = msr("chevron_right");
    chev.classList.add("skcw-chev");
    b.append(chev);
    b.addEventListener("click", () => { state.chatMode = "thread"; enterThread(); });
    return b;
  }

  function buildPending(pend, f) {
    const kind = f.pending && f.pending.kind;

    if (kind === "categories") {
      if (state.thread && state.threadStatus === "open" && !isViewingThread()) pend.append(miniResume());
      // /contact/（廃止案内ページ）から開かれたときは、本人がわざわざ来たので詰まないよう、そのままチャットへ進める
      if (CONTACT_ENTRY) {
        const cc = h("div", "skcw-col");
        cc.append(noteEl("お問い合わせページから開きました。そのままチャットで相談できます。"));
        const direct = chatActionBtn("このままチャットで相談", true);
        direct.setAttribute("data-skcw-contact", "");
        cc.append(direct);
        pend.append(cc);
      }
      if (!state.flows) {
        if (state.flowsError) {
          pend.append(noteEl("サポートチャットの案内を読み込めませんでした。"));
          const col = h("div", "skcw-col");
          const retry = h("button", "skcw-btn skcw-btn--tonal", "もう一度読み込む");
          retry.type = "button";
          retry.addEventListener("click", () => {
            state.flowsError = false; flowsPromise = null; renderChatTab();
            ensureFlows().then((d) => { if (d && state.open && state.tab === "chat") renderChatTab(); });
          });
          col.append(retry, chatActionBtn("このままチャットで相談", true));
          pend.append(col);
        } else {
          pend.append(h("p", "skcw-loading", "読み込み中…"));
          ensureFlows().then((d) => { if (d && state.open && state.tab === "chat" && state.chatMode === "flow") renderChatTab(); });
        }
        return;
      }
      const list = h("div", "skcw-list");
      visibleCategories().forEach((cat) => list.append(choiceButton(cat.icon, cat.label, () => flowPickCategory(cat))));
      pend.append(list);
      return;
    }

    if (kind === "groups") {
      const list = h("div", "skcw-list");
      visibleGroups(f.cat).forEach((g) => list.append(choiceButton("apps", g.label, () => flowPickGroup(g))));
      pend.append(list);
      if (f.history.length) pend.append(backChip());
      return;
    }

    if (kind === "items") {
      const items = visibleItems(f.grp ? f.grp.items : f.cat.items, f.grp, f.cat);
      const list = h("div", "skcw-list");
      items.forEach((it) => list.append(choiceButton("help", it.label, () => flowPickItem(it))));
      pend.append(list);
      if (f.history.length) pend.append(backChip());
      return;
    }

    if (kind === "articles") {
      if (!state.articles) {
        if (state.articlesFailed) { buildFallback(pend, f); return; }
        pend.append(h("p", "skcw-loading", "記事を読み込み中…"));
        ensureArticles().then(() => { if (state.open && state.tab === "chat" && state.chatMode === "flow") renderChatTab(); });
        return;
      }
      const it = f.item || {};
      const found = [];
      let missing = 0;
      (it.articles || []).forEach((id) => {
        const a = state.articles.get(id);
        if (a) found.push(a); else missing += 1;
      });
      if (!found.length) { buildFallback(pend, f); return; }
      const cards = h("div", "skcw-cards");
      found.forEach((a) => cards.append(articleCard(a)));
      pend.append(cards);
      if (missing) pend.append(h("p", "skcw-small", "ほかの記事は、いまは見つかりませんでした。"));
      pend.append(feedbackBlock());
      if (f.history.length) pend.append(backChip());
      return;
    }

    if (kind === "unresolved") {
      if (f.route.length) pend.append(h("p", "skcw-picked", "選んだ内容: " + f.route.join(" › ")));
      // 粘り: まず同じカテゴリの別の項目に戻る・カテゴリの記事一覧を見る（記事確認ステップを通ったあとだけ出す）
      if (f.cat) {
        const col = h("div", "skcw-col");
        const retry = h("button", "skcw-btn skcw-btn--tonal");
        retry.type = "button";
        retry.setAttribute("data-skcw-retry", "");
        retry.append(msr("arrow_back"), document.createTextNode(f.cat.groups && f.cat.groups.length ? "同じカテゴリの別のアプリ・項目を見る" : "同じカテゴリの別の項目を見る"));
        retry.addEventListener("click", flowRetryCategory);
        col.append(retry);
        const hash = (f.grp && f.grp.hash) || f.cat.hash || "";
        const listLink = linkBtn("skcw-btn skcw-btn--tonal", "?type=guide" + (hash ? "#" + hash : ""), "カテゴリの記事一覧を見る", "menu_book");
        listLink.target = "_blank";
        listLink.rel = "noopener";
        col.append(listLink);
        pend.append(col);
      }
      pend.append(h("p", "skcw-small", "それでも解決しない場合は、ここから問い合わせできます。"));
      const col = h("div", "skcw-col");
      if (state.thread && state.threadStatus === "open") {
        const resume = h("button", "skcw-btn skcw-btn--primary");
        resume.type = "button";
        resume.append(msr("chat_bubble"), document.createTextNode("進行中のチャットに戻る"));
        resume.addEventListener("click", () => { state.chatMode = "thread"; enterThread(); });
        col.append(resume);
      } else {
        const chat = chatActionBtn("それでも解決しないので問い合わせる", true);
        chat.setAttribute("data-skcw-contact", "");
        col.append(chat);
      }
      pend.append(col);
      pend.append(h("p", "skcw-small", "チャットは SK が返事をします。返事はこの画面に届きます。"));
      if (f.history.length) pend.append(backChip());
      return;
    }

    if (kind === "composer") {
      if (f.route.length) pend.append(h("p", "skcw-picked", "選んだ内容: " + f.route.join(" › ")));
      pend.append(messageComposer(true));
      const err = h("p", "skcw-error", state.chatError || "");
      err.hidden = !state.chatError;
      err.setAttribute("role", "alert");
      err.setAttribute("data-skcw-chat-notice", "");
      pend.append(err);
      pend.append(h("p", "skcw-small", "選んだ項目とサポートID（設定されているとき）も一緒に送ります。内容は SK Hub Systems に保存し、対応のためだけに使います（解決済みにしてから 1 年で自動で消えます）。"));
      if (f.history.length) pend.append(backChip());
      return;
    }

    if (kind === "resolved") {
      const row = h("div", "skcw-row");
      const home = h("button", "skcw-btn skcw-btn--primary", "ホームに戻る");
      home.type = "button";
      home.addEventListener("click", () => setTab("home"));
      const close = h("button", "skcw-btn skcw-btn--tonal", "閉じる");
      close.type = "button";
      close.addEventListener("click", () => setOpen(false));
      row.append(home, close);
      pend.append(row);
      return;
    }
  }

  function buildFallback(pend, f) {
    pend.append(noteEl("いま記事を読み込めませんでした。下のボタンから、ほかの方法でも探せます。"));
    const col = h("div", "skcw-col");
    const hash = (f.grp && f.grp.hash) || (f.cat && f.cat.hash) || "";
    col.append(linkBtn("skcw-btn skcw-btn--tonal", "?type=guide" + (hash ? "#" + hash : ""), "カテゴリの記事一覧を見る"));
    if (state.thread && state.threadStatus === "open" && !isViewingThread()) {
      const resume = h("button", "skcw-btn skcw-btn--primary");
      resume.type = "button";
      resume.append(msr("chat_bubble"), document.createTextNode("進行中のチャットに戻る"));
      resume.addEventListener("click", () => { state.chatMode = "thread"; enterThread(); });
      col.append(resume);
    } else {
      const chat = h("button", "skcw-btn skcw-btn--primary", "このままチャットで相談");
      chat.type = "button";
      chat.addEventListener("click", flowUnresolvedAction);
      col.append(chat);
    }
    const home = h("button", "skcw-btn skcw-btn--text", "最初に戻る");
    home.type = "button";
    home.addEventListener("click", () => { flowStartRoot(); renderChatTab(); });
    col.append(home);
    pend.append(col);
    if (f.history.length) pend.append(backChip());
  }

  function renderFlowView() {
    const f = state.flow;
    const wrap = h("div", "skcw-flow");
    const log = h("div", "skcw-flow-log");
    let prevWho = "";
    let lastBotEl = null;
    f.log.forEach((b) => {
      const row = flowBubbleRow(b, b.who !== "bot" || prevWho !== "bot");
      if (b.who !== "user") lastBotEl = row;
      log.append(row);
      prevWho = b.who;
    });
    const pend = h("div", "skcw-pending");
    pend.setAttribute("data-skcw-pending", "");
    buildPending(pend, f);
    wrap.append(log, pend);
    setBody(wrap);
    // 直近の Bot の吹き出しを上にそろえる（質問と選択肢が見えるように。チャネルトーク風）
    if (lastBotEl) {
      requestAnimationFrame(() => {
        try {
          const br = els.body.getBoundingClientRect();
          const er = lastBotEl.getBoundingClientRect();
          const delta = er.top - br.top - 12;
          if (delta > 0) els.body.scrollTop += delta;
        } catch (e) { /* 何もしない */ }
      });
    }
  }

  // ---------- チャットタブ: 会話（スレッド） ----------
  function buildMessages(list) {
    list.replaceChildren();
    if (!state.messages.length) {
      list.append(h("p", "skcw-loading", "まだメッセージがありません。"));
      return;
    }
    let prevDay = null;
    state.messages.forEach((m) => {
      const admin = m.role === "admin";
      const dk = dayKey(m.created_at);
      if (dk && dk !== prevDay) {
        list.append(h("div", "skcw-day", fmtDay(m.created_at)));
        prevDay = dk;
      }
      const item = h("div", "skcw-msg " + (admin ? "skcw-msg--admin" : "skcw-msg--user"));
      if (admin) item.append(logoAvatar());
      const col = h("div", "skcw-msg-col");
      const meta = h("div", "skcw-msg-meta");
      meta.append(h("span", "skcw-msg-who", admin ? "サポート" : "あなた"), h("span", "skcw-msg-time", fmtClock(m.created_at)));
      col.append(meta, h("p", "skcw-msg-body", m.body));
      item.append(col);
      list.append(item);
    });
  }

  function refreshThreadMessages() {
    const list = els.body.querySelector("[data-skcw-msgs]");
    if (!list) { render(); return; }
    buildMessages(list);
    const notice = els.body.querySelector("[data-skcw-chat-notice]");
    if (notice) {
      notice.textContent = state.chatError || "";
      notice.hidden = !state.chatError;
    }
  }

  function renderThreadView() {
    const th = state.thread;
    const wrap = h("div", "skcw-thread");

    const bar = h("div", "skcw-thread-bar");
    const listBtn = h("button", "skcw-listbtn");
    listBtn.type = "button";
    listBtn.setAttribute("data-skcw-tolist", "");
    listBtn.append(msr("arrow_back"), document.createTextNode("一覧・新しく始める"));
    listBtn.addEventListener("click", openFlowFromThread);
    bar.append(listBtn, h("span", "skcw-thread-title", "チャットで相談"));

    const sc = h("div", "skcw-thread-scroll");
    if (state.chatLoading) {
      sc.append(h("p", "skcw-loading", "読み込み中…"));
    } else {
      if (Array.isArray(th.route) && th.route.length) {
        sc.append(h("div", "skcw-route", "選んだ内容: " + th.route.join(" › ")));
      }
      sc.append(h("p", "skcw-sys", state.threadStatus === "done"
        ? "この相談は解決済みになりました。ありがとうございました。"
        : "SK が返事をします。返事はこの画面に届きます。"));
      if (state.chatNotice) sc.append(noteEl(state.chatNotice));
      const list = h("div", "skcw-msgs");
      list.setAttribute("data-skcw-msgs", "");
      buildMessages(list);
      sc.append(list);
    }

    const foot = h("div", "skcw-thread-foot");
    if (!state.chatLoading) {
      if (state.threadStatus === "done") {
        if (state.chatError) {
          const note = h("p", "skcw-error", state.chatError);
          note.setAttribute("role", "alert");
          foot.append(note);
        }
        const row = h("div", "skcw-row");
        const again = h("button", "skcw-btn skcw-btn--primary", "まずはガイドで解決する");
        again.type = "button";
        again.addEventListener("click", resetThreadForNew);
        const home = h("button", "skcw-btn skcw-btn--tonal", "ホームに戻る");
        home.type = "button";
        home.addEventListener("click", () => setTab("home"));
        row.append(again, home);
        foot.append(row);
      } else {
        const notice = h("p", "skcw-error", state.chatError || "");
        notice.hidden = !state.chatError;
        notice.setAttribute("role", "alert");
        notice.setAttribute("data-skcw-chat-notice", "");
        foot.append(notice, messageComposer(false));
      }
    }

    wrap.append(bar, sc, foot);
    els.body.classList.add("skcw-body--thread");
    els.threadScroll = sc;
    els.body.replaceChildren(wrap);
    els.body.scrollTop = 0;
    scrollThreadBottom();
  }

  // ---------- 設定タブ ----------
  function renderSettings() {
    const wrap = h("div", "skcw-settings");
    wrap.append(h("h3", "skcw-settings-title", "設定"));

    // まずはガイド（記事）から。押すとチャットタブのボタン分岐へ（進行中のスレッドがあればそのスレッド）
    const guideLink = h("button", "skcw-linkrow");
    guideLink.type = "button";
    guideLink.setAttribute("data-skcw-goto-guide", "");
    const gIc = h("span", "skcw-linkrow-ic");
    gIc.append(msr("menu_book"));
    const gTx = h("span", "skcw-linkrow-tx");
    gTx.append(h("b", null, "ガイドで解決する"), h("small", null, "困っていることを選んで、近い記事を探します"));
    const gChev = msr("chevron_right");
    gChev.classList.add("skcw-chev");
    guideLink.append(gIc, gTx, gChev);
    guideLink.addEventListener("click", () => { setTab("chat"); });
    wrap.append(guideLink);

    // サポートID
    const idCard = h("section", "skcw-card");
    const idHead = h("h4", "skcw-card-title");
    idHead.append(msr("person"), document.createTextNode("あなたのサポートID"));
    const id = store.get("skhub_uuid") || "";
    const idVal = h("p", "skcw-id" + (id ? "" : " skcw-id--empty"), id || "まだ発行されていません（利用規約に同意すると発行されます）");
    const idBtns = h("div", "skcw-btnrow");
    const copyBtn = h("button", "skcw-btn skcw-btn--tonal skcw-btn--sm", "コピー");
    copyBtn.type = "button";
    copyBtn.setAttribute("data-skcw-copy-id", "");
    copyBtn.disabled = !id;
    copyBtn.addEventListener("click", async () => {
      if (!id) return;
      try { await navigator.clipboard.writeText(id); copyBtn.textContent = "コピーしました"; }
      catch (e) { copyBtn.textContent = "コピーできませんでした"; }
      setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = "コピー"; }, 1800);
    });
    idBtns.append(copyBtn);
    const resetLink = h("a", "skcw-btn skcw-btn--text skcw-btn--sm", "サポートIDの確認・リセット");
    resetLink.href = new URL("?a=site-support-id", BASE).toString();
    resetLink.target = "_blank";
    resetLink.rel = "noopener";
    const resetChev = msr("open_in_new");
    resetChev.style.fontSize = "15px";
    resetLink.append(resetChev);
    idBtns.append(resetLink);
    idCard.append(idHead, idVal, idBtns);
    idCard.append(h("p", "skcw-small", "お問い合わせや、解決しないときの相談に使います。"));
    wrap.append(idCard);

    // この端末のチャット履歴の削除
    const hist = h("section", "skcw-card");
    const hTitle = h("h4", "skcw-card-title");
    hTitle.append(msr("delete"), document.createTextNode("この端末のチャット履歴"));
    hist.append(hTitle);
    hist.append(h("p", "skcw-small", "この端末に保存しているチャットの鍵を削除します。サーバーに届いた相談内容は残ります。"));
    if (!state.thread && !store.get(THREAD_KEY)) {
      hist.append(h("p", "skcw-sub", "保存されているチャット履歴はありません。"));
      if (state.historyNote) hist.append(h("p", "skcw-small", state.historyNote));
    } else if (!state.settingsConfirm) {
      const del = h("button", "skcw-btn skcw-btn--danger skcw-btn--sm", "この端末のチャット履歴を削除");
      del.type = "button";
      del.setAttribute("data-skcw-clear-history", "");
      del.addEventListener("click", () => { state.settingsConfirm = true; renderSettings(); });
      hist.append(del);
      if (state.historyNote) hist.append(h("p", "skcw-small", state.historyNote));
    } else {
      hist.append(h("p", "skcw-confirm-q", "削除しますか？この端末から前回のチャットを開けなくなります。"));
      const row = h("div", "skcw-btnrow");
      const yes = h("button", "skcw-btn skcw-btn--danger skcw-btn--sm", "削除する");
      yes.type = "button";
      yes.setAttribute("data-skcw-clear-yes", "");
      yes.addEventListener("click", () => {
        clearThread();
        state.thread = null; state.messages = []; state.messagesLoaded = false; state.threadStatus = "open";
        state.unread = 0; state.chatNotice = ""; state.chatError = ""; state.draft = "";
        if (state.chatMode === "thread") { state.chatMode = "flow"; }
        state.settingsConfirm = false;
        state.historyNote = "この端末のチャット履歴を削除しました。";
        stopPolling();
        updateBadges();
        renderSettings();
      });
      const no = h("button", "skcw-btn skcw-btn--tonal skcw-btn--sm", "やめる");
      no.type = "button";
      no.setAttribute("data-skcw-clear-no", "");
      no.addEventListener("click", () => { state.settingsConfirm = false; renderSettings(); });
      row.append(yes, no);
      hist.append(row);
    }
    wrap.append(hist);

    const about = h("section", "skcw-card");
    const aTitle = h("h4", "skcw-card-title");
    aTitle.append(msr("lock"), document.createTextNode("このチャットについて"));
    about.append(aTitle);
    about.append(h("p", "skcw-small skcw-pre",
      "・選んだ項目とサポートID（設定されているとき）を一緒に送ります。\n" +
      "・内容は SK Hub Systems に保存し、対応のためだけに使います（解決済みにしてから 1 年で自動で消えます）。\n" +
      "・新しい返事の確認（7 秒ごと）は、パネルを開いている間だけ行います。"));
    wrap.append(about);

    // お問い合わせチャット（記事で解決しない場合のみ。目立たないよう一番下に小さく置く。押すとチャットタブへ＝ガイドの分岐から）
    const contactWrap = h("section", "skcw-settings-contact");
    contactWrap.append(h("p", "skcw-small", "記事で解決しない場合は、下のチャットから問い合わせできます。"));
    const contactLink = h("button", "skcw-btn skcw-btn--text skcw-btn--sm");
    contactLink.type = "button";
    contactLink.setAttribute("data-skcw-goto-chat", "");
    contactLink.append(msr("chat_bubble"), document.createTextNode("お問い合わせチャット"));
    contactLink.addEventListener("click", () => { setTab("chat"); });
    contactWrap.append(contactLink);
    wrap.append(contactWrap);

    setBody(wrap);
  }

  // ---------- ドック（↑ トップへ戻る＋情報アイコン＋チャット） ----------
  function scrollToTop() {
    try {
      const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.scrollTo({ top: 0, left: 0, behavior: reduce ? "auto" : "smooth" });
    } catch (e) { try { window.scrollTo(0, 0); } catch (e2) { /* 何もしない */ } }
  }
  // ↑ はスクロール > 240px のときだけ出す。パネルを開いている間は出さない（スマホの全画面でも送信ボタンを邪魔しない）
  function updateTopBtn() {
    if (!els.topBtn) return;
    const y = window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0;
    const show = y > 240 && !state.open;
    els.topBtn.classList.toggle("is-shown", show);
    els.topBtn.setAttribute("aria-hidden", show ? "false" : "true");
    els.topBtn.tabIndex = show ? 0 : -1;
  }
  function watchScroll() {
    let ticking = false;
    window.addEventListener("scroll", () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => { ticking = false; updateTopBtn(); });
    }, { passive: true });
    window.addEventListener("resize", updateTopBtn, { passive: true });
    updateTopBtn();
  }
  // 情報アイコン（frameworks/check.js が挿入する .RedCheckOSS-info-widget）が無いページでは、↑ をチャットの左どなりに寄せる
  function syncDock() {
    if (!els.root) return;
    els.root.classList.toggle("skcw--no-info", !document.querySelector(".RedCheckOSS-info-widget"));
  }
  function watchDock() {
    syncDock();
    [300, 900, 1800, 3200, 6000].forEach((ms) => setTimeout(syncDock, ms));
    window.addEventListener("load", syncDock);
    try {
      if (typeof MutationObserver === "function") {
        const mo = new MutationObserver(() => { syncDock(); if (document.querySelector(".RedCheckOSS-info-widget")) mo.disconnect(); });
        mo.observe(document.body, { childList: true, subtree: true });
        setTimeout(() => mo.disconnect(), 12000);
      }
    } catch (e) { /* 何もしない */ }
  }

  // ---------- 開く・閉じる ----------
  function setOpen(open) {
    state.open = open;
    els.root.classList.toggle("is-open", open);
    els.panel.hidden = !open;
    updateLauncher();
    updateTopBtn();
    if (open) {
      if (state.tab === "chat" && state.chatMode === "thread" && state.thread) {
        enterThread();
      } else {
        render();
        if (!(state.tab === "chat" && state.chatMode === "thread")) refreshThreadInBackground();
      }
      if (state.tab === "chat" && state.chatMode === "flow" && !state.flows && !state.flowsError) {
        ensureFlows().then((d) => { if (d && state.open && state.tab === "chat" && state.chatMode === "flow") renderChatTab(); });
      }
      requestAnimationFrame(() => { try { const c = els.panel.querySelector("[data-skcw-close]"); if (c) c.focus({ preventScroll: true }); } catch (e) { /* 何もしない */ } });
      updatePolling();
    } else {
      stopPolling();
    }
  }

  function buildTabs() {
    const nav = h("nav", "skcw-tabs");
    nav.setAttribute("role", "tablist");
    nav.setAttribute("aria-label", "サポートチャットのタブ");
    const defs = [
      { id: "home", icon: "home", label: "ホーム" },
      { id: "chat", icon: "chat_bubble", label: "チャット" },
      { id: "settings", icon: "tune", label: "設定" },
    ];
    els.tabBtns = {};
    defs.forEach((d) => {
      const b = h("button", "skcw-tab");
      b.type = "button";
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", "false");
      b.setAttribute("data-skcw-tab", d.id);
      const ic = h("span", "skcw-tab-ic");
      ic.append(msr(d.icon));
      if (d.id === "chat") {
        const badge = h("i", "skcw-tab-badge");
        badge.hidden = true;
        ic.append(badge);
      }
      b.append(ic, h("span", "skcw-tab-label", d.label));
      b.addEventListener("click", () => { if (state.tab !== d.id) setTab(d.id); });
      els.tabBtns[d.id] = b;
      nav.append(b);
    });
    return nav;
  }

  function build() {
    const root = h("div", "skcw");
    root.setAttribute("data-skcw", "");
    // ↑ ページの先頭へ戻る（3 ボタンの統一ドックの左端。スクロール > 240px でスッと出る）
    const topBtn = h("button", "skcw-top");
    topBtn.type = "button";
    topBtn.setAttribute("aria-label", "ページの先頭へ戻る");
    topBtn.setAttribute("aria-hidden", "true");
    topBtn.tabIndex = -1;
    topBtn.append(svgIcon("M4 12l1.41 1.41L11 7.83V20h2V7.83l5.58 5.59L20 12l-8-8-8 8z"));
    topBtn.addEventListener("click", scrollToTop);
    const launcher = h("button", "skcw-launcher");
    launcher.type = "button";
    launcher.setAttribute("aria-label", "サポートチャットを開く");
    launcher.setAttribute("aria-expanded", "false");
    launcher.setAttribute("aria-controls", "skcw-panel");
    launcher.append(msr("chat_bubble"));
    const badge = h("span", "skcw-launcher-badge");
    badge.hidden = true;
    launcher.append(badge);
    launcher.addEventListener("click", () => setOpen(!state.open));

    const panel = h("section", "skcw-panel");
    panel.id = "skcw-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "SK Hub Support サポートチャット");
    panel.hidden = true;

    const head = h("header", "skcw-head");
    const title = h("div", "skcw-head-title");
    const logo = h("img");
    logo.src = LOGO_SRC;
    logo.alt = "";
    logo.width = 26;
    logo.height = 26;
    const names = h("span");
    names.append(h("b", null, "SK Hub Support"), h("small", null, "記事案内・チャット相談"));
    title.append(logo, names);
    const closeBtn = h("button", "skcw-iconbtn");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "閉じる");
    closeBtn.setAttribute("data-skcw-close", "");
    closeBtn.append(msr("close"));
    closeBtn.addEventListener("click", () => setOpen(false));
    head.append(title, closeBtn);

    const body = h("div", "skcw-body");
    body.setAttribute("data-skcw-body", "");
    const tabs = buildTabs();
    panel.append(head, body, tabs);
    root.append(topBtn, launcher, panel);
    document.body.appendChild(root);

    els.root = root;
    els.topBtn = topBtn;
    els.launcher = launcher;
    els.panel = panel;
    els.body = body;
    els.tabs = tabs;
  }

  // ほかのページ・ボタンから開閉するための窓口（お問い合わせページのボタンなど）
  function openWidget(tab) {
    if (tab === "home" || tab === "chat" || tab === "settings") {
      state.tab = tab;
      if (tab === "chat") {
        if (state.thread) { state.chatMode = "thread"; }
        else { state.chatMode = "flow"; if (!state.flow || state.flow.stage === "loading") flowStartRoot(); }
      }
    }
    if (state.open) { render(); updateTopBtn(); } else { setOpen(true); }
  }
  window.SKChatWidget = {
    open: (tab) => openWidget(tab || "chat"),
    close: () => { if (state.open) setOpen(false); },
  };

  function init() {
    if (!document.body) return;
    const stored = loadThread();
    if (stored) {
      state.thread = stored;
      state.threadStatus = "open";
      state.unread = typeof stored.unread === "number" ? stored.unread : 0;
    }
    state.chatMode = state.thread ? "thread" : "flow";
    build();
    updateBadges();
    initRegion();
    watchScroll();
    watchDock();
    // [data-skcw-open] のボタン・リンク（お問い合わせページ・サポートトップのカード）からチャットを開く
    document.addEventListener("click", (e) => {
      const target = e.target && e.target.closest ? e.target.closest("[data-skcw-open]") : null;
      if (!target) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      const tab = target.getAttribute("data-skcw-open");
      openWidget(tab === "home" || tab === "settings" ? tab : "chat");
    });
    // お問い合わせページなど: 開いたらそのままチャットを開く
    if (AUTO_OPEN) {
      if (AUTO_OPEN === "home") state.tab = "home";
      else if (state.thread) { state.tab = "chat"; state.chatMode = "thread"; }
      else { state.tab = "chat"; state.chatMode = "flow"; flowStartRoot(); }
      setOpen(true);
    }
    // 分岐（chat-flows.json）は先に読み込んでおく（開いたときにすぐ出す）
    ensureFlows().then((d) => {
      if (!d || !state.open) return;
      if (state.tab === "home") renderHome();
      else if (state.tab === "chat" && state.chatMode === "flow") renderChatTab();
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && state.open) setOpen(false); });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        if (state.open && state.thread) { pollOnce(); updatePolling(); }
      } else {
        stopPolling();
      }
    });
    // 地域やサポートIDがあとから変わったら、開いているタブをそろえ直す
    document.addEventListener("skhub:ready", () => {
      if (!state.open) return;
      if (state.tab === "home") renderHome();
      else if (state.tab === "settings") renderSettings();
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
