// SK Hub Support のサポートチャットウィジェット（support/chat-widget.js）
//   support/index.html と support/contact/index.html が読み込む（support.js のあと）。
//   ・右下のフローティングボタン → 開くとボタン分岐（chat-flows.json。通信ゼロで即時に答える）
//   ・記事カードは window.SKArticles.load()（Firestore の公開記事 + support/articles.json の合算）から取る。
//     無い・読めないときは articles.json にフォールバックし、それもだめならカテゴリ一覧・お問い合わせ・チャットへ案内する
//   ・「まだ困ってる」→「このままチャットで相談」で D1 のスレッドを作る（support.sk-hub.jp の /api/chat/…）。
//     ランダムな threadToken は localStorage に持ち、DB にはハッシュだけ。チャットを開いている間だけ 7 秒ごとにポーリングし、
//     閉じているあいだ・タブが裏にあるあいだは通信しない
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
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 保存できなくても動く */ } },
    remove(k) { try { localStorage.removeItem(k); } catch (e) { /* 同上 */ } },
  };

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

  function fmtTime(ms) {
    try {
      return new Date(ms).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    } catch (e) { return ""; }
  }

  // ---------- 状態 ----------
  const state = {
    open: false,
    flows: null,
    flowsError: false,
    articles: null,       // Map<id, article>
    articlesFailed: false,
    region: "",
    screen: "home",
    category: null,
    group: null,
    item: null,
    route: [],
    product: "",
    nav: [],
    thread: null,
    threadStatus: "open",
    messages: [],
    messagesLoaded: false,
    chatLoading: false,
    chatError: "",
    chatNotice: "",
    draft: "",
    busy: false,
    pollTimer: null,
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
      if (!productAllowed(c.product, state.region)) return false;
      if (c.direct) return true;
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
            if (state.open) render();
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

  async function fetchMessages() {
    const th = state.thread;
    if (!th) return false;
    try {
      const res = await apiFetch("/api/chat/threads/" + encodeURIComponent(th.id) + "/messages", { threadToken: th.token });
      if (res.status === 404) {
        clearThread();
        state.thread = null;
        state.messages = [];
        state.messagesLoaded = false;
        state.chatNotice = "前回の相談は見つかりませんでした。新しくご相談ください。";
        return false;
      }
      if (res.status === 403) {
        clearThread();
        state.thread = null;
        state.messages = [];
        state.messagesLoaded = false;
        state.chatNotice = "前回の相談を開けませんでした。新しくご相談ください。";
        return false;
      }
      if (!res.ok) { state.chatError = "メッセージを読み込めませんでした。通信を確かめてください。"; return false; }
      state.chatError = "";
      state.messages = Array.isArray(res.data.messages) ? res.data.messages : [];
      state.messagesLoaded = true;
      state.threadStatus = res.data.thread.status === "done" ? "done" : "open";
      th.status = state.threadStatus;
      if (state.threadStatus === "done") clearThread();
      else saveThread(th);
      return true;
    } catch (e) {
      state.chatError = "通信できませんでした。インターネットの接続を確かめてください。";
      return false;
    }
  }

  async function startThread(text) {
    if (state.busy || !text) return;
    state.busy = true;
    state.chatError = "";
    redrawChatForm();
    try {
      let token = "";
      try {
        if (window.SKBridge && typeof window.SKBridge.token === "function") {
          const v = await window.SKBridge.token();
          if (v && typeof v.token === "string") token = v.token;
        }
      } catch (e) { /* 未ログインでも相談できる */ }
      const supportId = store.get("skhub_uuid") || "";
      const body = { message: text, route_path: state.route.slice(0, 12), product: state.product || "" };
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(supportId)) body.support_id = supportId;
      const res = await apiFetch("/api/chat/threads", { method: "POST", token: token || undefined, body });
      if (!res.ok || !res.data || !res.data.thread) {
        state.chatError = res.status === 400 ? "内容を確認してください（2000 文字まで）。"
          : res.status === 429 ? "少し時間をおいてから送ってください。"
          : res.status === 503 ? "チャットはまだ準備中です。お問い合わせフォームをご利用ください。"
          : "チャットを開始できませんでした。お問い合わせフォームもご利用ください。";
        return;
      }
      state.thread = {
        id: res.data.thread.id,
        token: res.data.threadToken,
        status: res.data.thread.status || "open",
        route: state.route.slice(),
        product: state.product || "",
      };
      state.threadStatus = state.thread.status;
      state.messages = res.data.message ? [res.data.message] : [];
      state.messagesLoaded = true;
      state.draft = "";
      state.chatNotice = "";
      saveThread({ ...state.thread });
    } catch (e) {
      state.chatError = "通信できませんでした。インターネットの接続を確かめてください。";
    } finally {
      state.busy = false;
      if (state.open && state.screen === "chat") renderChat();
      updatePolling();
    }
  }

  async function sendMessage(text) {
    if (state.busy || !state.thread || !text) return;
    state.busy = true;
    state.chatError = "";
    try {
      const res = await apiFetch("/api/chat/threads/" + encodeURIComponent(state.thread.id) + "/messages", {
        method: "POST",
        threadToken: state.thread.token,
        body: { message: text },
      });
      if (res.status === 409) {
        state.threadStatus = "done";
        state.thread.status = "done";
        clearThread();
        state.chatError = "この相談は解決済みになりました。新しいご相談は、最初に戻って始められます。";
      } else if (res.status === 403 || res.status === 404) {
        clearThread();
        state.threadStatus = "done";
        state.chatError = "この相談は見つかりませんでした。最初に戻って新しくご相談ください。";
      } else if (!res.ok) {
        state.chatError = res.status === 429 ? "少し時間をおいてから送ってください。" : "送信できませんでした。時間をおいてもう一度お試しください。";
      } else {
        state.draft = "";
        if (res.data && res.data.message) state.messages.push(res.data.message);
      }
    } catch (e) {
      state.chatError = "通信できませんでした。インターネットの接続を確かめてください。";
    } finally {
      state.busy = false;
      if (state.open && state.screen === "chat") renderChat();
      updatePolling();
    }
  }

  async function pollOnce() {
    if (!state.open || state.screen !== "chat" || !state.thread || state.threadStatus !== "open" || state.busy) return;
    if (document.visibilityState && document.visibilityState !== "visible") return;
    const before = state.messages.length ? state.messages[state.messages.length - 1].id : "";
    const ok = await fetchMessages();
    if (!state.open || state.screen !== "chat") return;
    if (!state.thread) { renderChat(); updatePolling(); return; }
    const after = state.messages.length ? state.messages[state.messages.length - 1].id : "";
    if (ok && state.threadStatus !== "open") { renderChat(); updatePolling(); return; }
    if (ok && after !== before) refreshChatMessages(true);
    else if (!ok && state.chatError) refreshChatMessages(false);
  }

  function stopPolling() {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  }
  function updatePolling() {
    const should = state.open && state.screen === "chat" && state.thread && state.threadStatus === "open"
      && (!document.visibilityState || document.visibilityState === "visible");
    if (should) {
      if (!state.pollTimer) state.pollTimer = setInterval(pollOnce, POLL_MS);
    } else {
      stopPolling();
    }
  }

  // ---------- 画面の部品 ----------
  function setBody(...nodes) {
    els.body.replaceChildren(...nodes);
    els.body.scrollTop = 0;
  }
  function scrollChatBottom() {
    requestAnimationFrame(() => { try { els.body.scrollTop = els.body.scrollHeight; } catch (e) { /* 何もしない */ } });
  }
  function backButton() {
    const b = h("button", "skcw-back");
    b.type = "button";
    b.append(msr("arrow_back"), document.createTextNode("戻る"));
    b.addEventListener("click", goBack);
    return b;
  }
  function choiceButton(iconName, label, onClick) {
    const b = h("button", "skcw-choice");
    b.type = "button";
    b.append(msr(iconName || "chevron_right"), h("span", "skcw-choice-label", label), msr("chevron_right"));
    b.lastChild.classList.add("skcw-chev");
    b.addEventListener("click", onClick);
    return b;
  }
  function noteEl(text, kind) {
    return h("p", "skcw-note" + (kind ? " skcw-note--" + kind : ""), text);
  }
  function linkTo(rel) { return new URL(rel, BASE).toString(); }

  // ---------- 遷移 ----------
  function snapshot() {
    return {
      screen: state.screen,
      category: state.category,
      group: state.group,
      item: state.item,
      route: state.route.slice(),
      product: state.product,
    };
  }
  function pushNav() { state.nav.push(snapshot()); }
  function restore(s) {
    state.screen = s.screen;
    state.category = s.category;
    state.group = s.group;
    state.item = s.item;
    state.route = s.route.slice();
    state.product = s.product;
  }
  function goBack() {
    const prev = state.nav.pop();
    if (!prev) { goHome(); return; }
    restore(prev);
    if (state.screen === "chat") enterChat();
    else { render(); updatePolling(); }
  }
  function goHome() {
    state.screen = "home";
    state.category = null; state.group = null; state.item = null;
    state.route = []; state.product = "";
    state.nav = [];
    render();
  }
  function openCategory(cat) {
    pushNav();
    state.category = cat; state.group = null; state.item = null;
    state.route = [cat.label];
    state.product = cat.product || "";
    state.screen = cat.direct ? "unresolved" : (Array.isArray(cat.groups) && cat.groups.length ? "groups" : "items");
    render();
  }
  function openGroup(group) {
    pushNav();
    state.group = group; state.item = null;
    state.route = [state.category.label, group.label];
    state.product = group.product || state.category.product || "";
    state.screen = "items";
    render();
  }
  function openItem(item) {
    pushNav();
    state.item = item;
    state.route = [...state.route, item.label].slice(0, 12);
    state.product = itemProduct(item, state.group, state.category);
    state.screen = "articles";
    render();
  }
  function openUnresolved() { pushNav(); state.screen = "unresolved"; render(); }
  function openResolved() { pushNav(); state.screen = "resolved"; render(); }
  function enterChatFromUnresolved() {
    pushNav();
    state.screen = "chat";
    // 前の相談が解決済みなら、新しい相談として始める（履歴は管理画面に 1 年残る）
    if (state.thread && state.threadStatus === "done") {
      clearThread();
      state.thread = null;
      state.messages = [];
      state.messagesLoaded = false;
      state.threadStatus = "open";
      state.chatError = "";
      state.chatNotice = "";
      state.draft = "";
    }
    if (!state.draft) {
      const last = state.route.length ? state.route[state.route.length - 1] : "";
      state.draft = last ? "「" + last + "」のことで困っています。\n" : "";
    }
    enterChat();
  }

  function enterChat() {
    state.chatError = "";
    if (!state.thread) {
      const stored = loadThread();
      if (stored) {
        state.thread = stored;
        state.threadStatus = "open";
        state.messages = [];
        state.messagesLoaded = false;
        if (Array.isArray(stored.route) && stored.route.length) state.route = stored.route.slice();
        if (stored.product) state.product = stored.product;
      }
    }
    if (state.thread) {
      if (state.messagesLoaded && state.threadStatus === "open") {
        renderChat();
        updatePolling();
      } else {
        state.chatLoading = true;
        renderChat();
        fetchMessages().then(() => {
          state.chatLoading = false;
          if (state.open && state.screen === "chat") renderChat();
          updatePolling();
        });
      }
    } else {
      state.chatLoading = false;
      renderChat();
    }
  }

  // ---------- 画面: 分岐 ----------
  function render() {
    if (!els.body || !state.open) return;
    if (state.screen === "chat") { renderChat(); return; }
    if (!state.flows) {
      if (state.flowsError) renderFlowsError();
      else setBody(h("p", "skcw-loading", "読み込み中…"));
      return;
    }
    switch (state.screen) {
      case "groups": return renderGroups();
      case "items": return renderItems();
      case "articles": return renderArticles();
      case "resolved": return renderResolved();
      case "unresolved": return renderUnresolved();
      default: return renderHome();
    }
  }

  function renderFlowsError() {
    const frag = document.createDocumentFragment();
    frag.append(noteEl("サポートチャットの案内を読み込めませんでした。"));
    const col = h("div", "skcw-col");
    const retry = h("button", "skcw-btn skcw-btn--tonal", "もう一度読み込む");
    retry.type = "button";
    retry.addEventListener("click", () => {
      state.flowsError = false; flowsPromise = null;
      render();
      ensureFlows().then(() => { if (state.open) render(); });
    });
    const contact = h("a", "skcw-btn skcw-btn--primary", "お問い合わせフォームへ");
    contact.href = linkTo("contact/");
    col.append(retry, contact);
    frag.append(col);
    setBody(frag);
  }

  function renderHome() {
    const frag = document.createDocumentFragment();
    frag.append(
      h("p", "skcw-hello", "こんにちは。何にお困りですか？"),
      h("p", "skcw-sub", "ボタンを選ぶと、答えになりそうな記事を探します。")
    );
    const list = h("div", "skcw-list");
    visibleCategories().forEach((cat) => list.append(choiceButton(cat.icon, cat.label, () => openCategory(cat))));
    frag.append(list);
    const foot = h("div", "skcw-foot");
    const a = h("a", "skcw-link", "お問い合わせフォームへ");
    a.href = linkTo("contact/");
    foot.append(a);
    frag.append(foot);
    setBody(frag);
  }

  function renderGroups() {
    const cat = state.category;
    const frag = document.createDocumentFragment();
    frag.append(backButton(), h("h3", "skcw-h", cat.label), h("p", "skcw-sub", "どのアプリについてですか？"));
    const list = h("div", "skcw-list");
    visibleGroups(cat).forEach((g) => list.append(choiceButton("apps", g.label, () => openGroup(g))));
    frag.append(list);
    setBody(frag);
  }

  function renderItems() {
    const cat = state.category;
    const grp = state.group;
    const items = visibleItems(grp ? grp.items : cat.items, grp, cat);
    const frag = document.createDocumentFragment();
    frag.append(backButton(), h("h3", "skcw-h", grp ? grp.label : cat.label), h("p", "skcw-sub", "いちばん近いものを選んでください。"));
    const list = h("div", "skcw-list");
    items.forEach((it) => list.append(choiceButton("help", it.label, () => openItem(it))));
    frag.append(list);
    setBody(frag);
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

  function feedbackBlock() {
    const wrap = h("div", "skcw-feedback");
    wrap.append(h("p", "skcw-feedback-q", "これで解決しましたか？"));
    const row = h("div", "skcw-row");
    const ok = h("button", "skcw-btn skcw-btn--tonal", "✅ 解決した");
    ok.type = "button";
    ok.addEventListener("click", openResolved);
    const ng = h("button", "skcw-btn skcw-btn--primary", "💬 まだ困ってる");
    ng.type = "button";
    ng.addEventListener("click", openUnresolved);
    row.append(ok, ng);
    wrap.append(row);
    return wrap;
  }

  function renderArticles() {
    const it = state.item;
    if (!it) { goHome(); return; }
    if (!state.articles) {
      if (state.articlesFailed) { renderArticleFallback(); return; }
      setBody(h("p", "skcw-loading", "記事を読み込み中…"));
      ensureArticles().then(() => { if (state.open && state.screen === "articles") render(); });
      return;
    }
    const found = [];
    let missing = 0;
    (it.articles || []).forEach((id) => {
      const a = state.articles.get(id);
      if (a) found.push(a); else missing += 1;
    });
    if (!found.length) { renderArticleFallback(); return; }
    const frag = document.createDocumentFragment();
    frag.append(backButton(), h("h3", "skcw-h", it.label));
    frag.append(h("p", "skcw-sub", "こちらの記事が近いかもしれません。"));
    const cards = h("div", "skcw-cards");
    found.forEach((a) => cards.append(articleCard(a)));
    frag.append(cards);
    if (missing) frag.append(h("p", "skcw-small", "ほかの記事は、いまは見つかりませんでした。"));
    frag.append(feedbackBlock());
    setBody(frag);
  }

  // 記事が読めない・該当する記事が無いときの安全な行き先（カテゴリ一覧・お問い合わせ・チャット）
  function renderArticleFallback() {
    const it = state.item || {};
    const cat = state.category;
    const frag = document.createDocumentFragment();
    frag.append(backButton(), h("h3", "skcw-h", it.label || "記事を探す"));
    frag.append(noteEl("いま記事を読み込めませんでした。下のボタンから、ほかの方法でも探せます。"));
    const col = h("div", "skcw-col");
    const hash = (state.group && state.group.hash) || (cat && cat.hash) || "";
    const all = h("a", "skcw-btn skcw-btn--tonal", "カテゴリの記事一覧を見る");
    all.href = linkTo("?type=guide" + (hash ? "#" + hash : ""));
    const contact = h("a", "skcw-btn skcw-btn--tonal", "お問い合わせフォームへ");
    contact.href = linkTo("contact/");
    const chat = h("button", "skcw-btn skcw-btn--primary", "このままチャットで相談");
    chat.type = "button";
    chat.addEventListener("click", enterChatFromUnresolved);
    const home = h("button", "skcw-btn skcw-btn--text", "最初に戻る");
    home.type = "button";
    home.addEventListener("click", goHome);
    col.append(all, contact, chat, home);
    frag.append(col);
    setBody(frag);
  }

  function renderResolved() {
    const frag = document.createDocumentFragment();
    frag.append(backButton());
    const box = h("div", "skcw-done");
    const ico = h("span", "skcw-done-ico");
    ico.append(msr("check_circle"));
    box.append(ico, h("h3", "skcw-h", "解決してよかったです！"), h("p", "skcw-sub", "ほかに困ったことがあれば、いつでもこのボタンから開いてください。"));
    const row = h("div", "skcw-row");
    const home = h("button", "skcw-btn skcw-btn--primary", "最初に戻る");
    home.type = "button";
    home.addEventListener("click", goHome);
    const close = h("button", "skcw-btn skcw-btn--tonal", "閉じる");
    close.type = "button";
    close.addEventListener("click", () => setOpen(false));
    row.append(home, close);
    box.append(row);
    frag.append(box);
    setBody(frag);
  }

  function renderUnresolved() {
    const frag = document.createDocumentFragment();
    frag.append(backButton(), h("h3", "skcw-h", "直接相談しますか？"));
    if (state.route.length) {
      const picked = h("p", "skcw-picked", "選んだ内容: " + state.route.join(" › "));
      frag.append(picked);
    }
    frag.append(h("p", "skcw-sub", "チャットなら、ここで選んだ内容を担当者にそのまま伝えられます。返事はこの画面に届きます（7 秒ごとに確認します）。"));
    const col = h("div", "skcw-col");
    const chat = h("button", "skcw-btn skcw-btn--primary", "このままチャットで相談");
    chat.type = "button";
    chat.addEventListener("click", enterChatFromUnresolved);
    const contact = h("a", "skcw-btn skcw-btn--tonal", "お問い合わせフォームへ");
    contact.href = linkTo("contact/");
    col.append(chat, contact);
    frag.append(col);
    frag.append(h("p", "skcw-small", "チャットは SK が返事をします。急ぎのときや、画像を送りたいときはお問い合わせフォームが便利です。"));
    setBody(frag);
  }

  // ---------- 画面: チャット ----------
  function redrawChatForm() {
    // 送信中だけ、入力欄とボタンの状態を変える（画面全体は作り直さない）
    if (els.chatForm) {
      const ta = els.chatForm.querySelector("textarea");
      const btn = els.chatForm.querySelector("button[type=submit]");
      if (ta) ta.disabled = state.busy;
      if (btn) { btn.disabled = state.busy || !ta || !ta.value.trim(); }
    }
  }

  function buildMessages(list) {
    list.replaceChildren();
    if (!state.messages.length) {
      list.append(h("p", "skcw-loading", "まだメッセージがありません。"));
      return;
    }
    state.messages.forEach((m) => {
      const admin = m.role === "admin";
      const item = h("div", "skcw-msg " + (admin ? "skcw-msg--admin" : "skcw-msg--user"));
      const meta = h("div", "skcw-msg-meta");
      meta.append(h("span", "skcw-msg-who", admin ? "サポート" : "あなた"), h("span", "skcw-msg-time", fmtTime(m.created_at)));
      item.append(meta, h("p", "skcw-msg-body", m.body));
      list.append(item);
    });
  }

  function refreshChatMessages(scroll) {
    const list = els.body.querySelector("[data-skcw-msgs]");
    if (!list) { renderChat(); return; }
    // 入力中の文字が消えないよう、メッセージ一覧だけ描き直す
    buildMessages(list);
    const notice = els.body.querySelector("[data-skcw-chat-notice]");
    if (notice) {
      notice.textContent = state.chatError || "";
      notice.hidden = !state.chatError;
    }
    if (scroll) scrollChatBottom();
  }

  function messageComposer(isNew) {
    const form = h("form", "skcw-compose");
    form.setAttribute("data-skcw-chat-form", "");
    els.chatForm = form;
    const field = h("div", "skcw-field");
    const ta = h("textarea", "skcw-input");
    ta.rows = isNew ? 4 : 2;
    ta.maxLength = MAX_MESSAGE;
    ta.value = state.draft;
    ta.placeholder = isNew ? "困っていることを書いてください（起きたこと・使っている端末やブラウザなど）" : "メッセージを書く";
    ta.setAttribute("aria-label", "メッセージ");
    ta.disabled = state.busy;
    const count = h("span", "skcw-count", state.draft.length + " / " + MAX_MESSAGE);
    field.append(ta, count);
    const send = h("button", "skcw-send");
    send.type = "submit";
    send.disabled = state.busy || !state.draft.trim();
    send.append(msr("arrow_forward"), document.createTextNode(isNew ? "送信して相談を始める" : "送信"));
    const sync = () => { count.textContent = ta.value.length + " / " + MAX_MESSAGE; send.disabled = state.busy || !ta.value.trim(); };
    ta.addEventListener("input", () => { state.draft = ta.value; sync(); });
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (!send.disabled) form.requestSubmit(); }
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = ta.value.trim();
      if (!text || state.busy) return;
      if (isNew) startThread(text); else sendMessage(text);
    });
    form.append(field, send);
    return form;
  }

  function renderChat() {
    const frag = document.createDocumentFragment();
    const head = h("div", "skcw-chat-head");
    const back = h("button", "skcw-back");
    back.type = "button";
    back.append(msr("arrow_back"), document.createTextNode("戻る"));
    back.addEventListener("click", goBack);
    head.append(back, h("span", "skcw-chat-title", "チャットで相談"));
    frag.append(head);

    els.chatForm = null;

    if (!state.thread) {
      if (state.chatNotice) frag.append(noteEl(state.chatNotice));
      frag.append(h("p", "skcw-sub", isNewIntro()));
      if (state.route.length) frag.append(h("p", "skcw-picked", "選んだ内容: " + state.route.join(" › ")));
      frag.append(messageComposer(true));
      const err = h("p", "skcw-error", state.chatError || "");
      err.hidden = !state.chatError;
      err.setAttribute("role", "alert");
      frag.append(err);
      frag.append(h("p", "skcw-small", "選んだ項目とサポートID（設定されているとき）も一緒に送ります。内容は SK Hub Systems に保存し、対応のためだけに使います（解決済みにしてから 1 年で自動で消えます）。"));
      setBody(frag);
      return;
    }

    if (state.chatLoading) {
      frag.append(h("p", "skcw-loading", "読み込み中…"));
      setBody(frag);
      return;
    }

    if (state.threadStatus === "done") {
      frag.append(noteEl("この相談は解決済みになりました。ありがとうございました。", "done"));
    } else {
      frag.append(h("p", "skcw-chat-lead", "SK が返事をします。返事はこの画面に届きます。"));
    }
    if (state.route.length) frag.append(h("p", "skcw-picked", "選んだ内容: " + state.route.join(" › ")));

    const notice = h("p", "skcw-error", state.chatError || "");
    notice.hidden = !state.chatError;
    notice.setAttribute("role", "alert");
    notice.setAttribute("data-skcw-chat-notice", "");
    frag.append(notice);

    const list = h("div", "skcw-msgs");
    list.setAttribute("data-skcw-msgs", "");
    buildMessages(list);
    frag.append(list);

    if (state.threadStatus === "done") {
      const row = h("div", "skcw-row");
      const again = h("button", "skcw-btn skcw-btn--primary", "新しい相談を始める");
      again.type = "button";
      again.addEventListener("click", () => {
        clearThread();
        state.thread = null; state.messages = []; state.messagesLoaded = false;
        state.threadStatus = "open"; state.draft = ""; state.chatError = ""; state.chatNotice = "";
        renderChat();
      });
      const home = h("button", "skcw-btn skcw-btn--tonal", "最初に戻る");
      home.type = "button";
      home.addEventListener("click", goHome);
      row.append(again, home);
      frag.append(row);
    } else {
      frag.append(messageComposer(false));
    }
    setBody(frag);
    scrollChatBottom();
  }

  function isNewIntro() {
    return state.route.length
      ? "選んだ内容について、困っていることを書いて送ってください。"
      : "困っていることを書いて送ってください。";
  }

  // ---------- 開く・閉じる ----------
  function setOpen(open) {
    state.open = open;
    els.root.classList.toggle("is-open", open);
    els.panel.hidden = !open;
    els.launcher.setAttribute("aria-expanded", String(open));
    if (open) {
      if (state.screen === "chat" && state.thread && !state.messagesLoaded) { enterChat(); return; }
      render();
      if (!state.flows && !state.flowsError) ensureFlows().then(() => { if (state.open) render(); });
      requestAnimationFrame(() => { try { els.panel.querySelector("[data-skcw-close]").focus({ preventScroll: true }); } catch (e) { /* 何もしない */ } });
      updatePolling();
      if (state.screen === "chat" && state.thread) { pollOnce(); updatePolling(); }
    } else {
      stopPolling();
    }
  }

  function build() {
    const root = h("div", "skcw");
    root.setAttribute("data-skcw", "");
    const launcher = h("button", "skcw-launcher");
    launcher.type = "button";
    launcher.setAttribute("aria-label", "サポートチャットを開く");
    launcher.setAttribute("aria-expanded", "false");
    launcher.setAttribute("aria-controls", "skcw-panel");
    launcher.append(msr("chat_bubble"), h("span", "skcw-launcher-label", "サポートに聞く"));
    launcher.addEventListener("click", () => setOpen(!state.open));

    const panel = h("section", "skcw-panel");
    panel.id = "skcw-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "SK Hub Support サポートチャット");
    panel.hidden = true;

    const head = h("header", "skcw-head");
    const title = h("div", "skcw-head-title");
    const logo = h("img");
    logo.src = "/assets/logo.svg";
    logo.alt = "";
    logo.width = 24;
    logo.height = 24;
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
    panel.append(head, body);
    root.append(launcher, panel);
    document.body.appendChild(root);

    els.root = root;
    els.launcher = launcher;
    els.panel = panel;
    els.body = body;
  }

  function init() {
    if (!document.body) return;
    build();
    initRegion();
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && state.open) setOpen(false); });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        if (state.open && state.screen === "chat" && state.thread) { pollOnce(); updatePolling(); }
      } else {
        stopPolling();
      }
    });
    // 地域があとから変わったら、ホームなどの一覧をそろえ直す
    document.addEventListener("skhub:ready", () => { if (state.open && state.screen !== "chat") render(); });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
