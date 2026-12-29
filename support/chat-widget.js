// SK Hub Support のサポートチャット（support/chat-widget.js）
//   ・専用ページ support/chat/index.html（https://support.sk-hub.jp/chat/）と、
//     support/index.html・support/contact/index.html・sk-hub.jp の公開ページ全部（_build/template.html の左下で読み込む）が読み込む。
//     専用ページは <html data-skcw-page>（window.SK_CHAT_PAGE = true）で、画面いっぱいの .skcw--page として同じ仕組みで動く。
//   外部のウィジェットは /support/chat-widget.js（support.sk-hub.jp では /chat-widget.js）。BASE・API_BASE は読み込んだスクリプトの場所から計算する。
//   デザイン: 案A v2（超ミニマル・大韓航空チャット寄せ × Sky Gureum）。
//   ・専用ページ: 上部は ☰ と × だけ（初期画面は中央空、会話・考え中は中央に SK Hub Support）。
//     初期画面は大きな紺見出し「SK Hub Support が／お困りのことを／お手伝いします。」＋白丸ピルのおすすめ質問3件＋「↻ 他の質問を表示」／「選択肢から探す ›」＋入力カード。
//     ☰ で左ドロワー（新しい相談／前回の相談／ガイドを一覧で探す／設定）。
//   ・ウィジェット（他ページ右下）: ランチャー → 400×630 のパネル（ヘッダーは ☰／open_in_new（専用ページへ）／×）。
//     右下の統一ドック: ↑ ページの先頭へ戻る（スクロール > 240px のときだけ）＋ SK 情報アイコン（frameworks/check.js）＋ チャットランチャー（未読ドット付き）。
//     パネルを開いている間（スマホの全画面シートを含む）は ↑ を隠す。
//   ・入力欄（コンポーザー）はどの画面でも下に常時表示（スレッド中はスレッドの下）。
//      キーワードを送ると、chat-flows.json の keywords と記事のタイトル・要約をクライアント側で照合し（外部 AI 不使用）、
//      最上位ガイドの即答ステップ（または最上位記事のタイトル・要約）を本文で返し、その下に「関連するガイド・記事」カード（最大5件）を出す。
//      複数トピックが拮抗するときは本文に「もしかしてこのあたりでしょうか？」を添える。この時点では D1 のスレッドは作らない。
//      考え中のあいだは「ガイドを確認しています...」＋送信ボタンが ■ ストップに変わる。
//      ヒットなしのときは「近いガイドが見つかりませんでした…」＋9カテゴリのボタン＋控えめな「サポートに問い合わせる ›」を出す。
//   ・会話: ユーザー発言は右上の淡い青灰ピル（#e1eff9）。応答は枠なし＋SK キューブ＋「ガイドの提案」＋本文＋候補カード＋
//      コピー／👍／👎／ブックマーク＋控えめな「サポートに問い合わせる ›」（👍＝解決した／👎＝まだ解決しない）。
//   ・bot 応答のストリーミング表示: 新しく届いた bot の本文は 1〜2 文字ずつ流して出す（タイプライター風・全体 0.4〜1.4 秒）。
//      流れ終わったら、下に続く即答ステップ・関連ガイド/記事カード・操作アイコン列をふわっと出す。流れているあいだは送信ボタンが ■ ストップになり、
//      押すと残りをすぐ全文表示して完了する。prefers-reduced-motion・再描画・会話履歴/前回の相談の戻りでは流さない（新規応答のときだけ）。
//   ・問い合わせ開始時の自動案内: スレッド作成直後に 1 回だけ（D1 未保存・画面だけ）、受付のあいさつ＋お問い合わせについてのご案内＋
//      対応可能時間について（chat-flows.json の inquiryNotice にまとめて 1 か所で編集できる。チャットが読めないときは受付文だけ）。
//   ・ガイドのボタン分岐: カテゴリ → アプリ → 項目 → 即答ステップ＋記事カード。分岐を進める前には「ガイドを確認しています…」などの考え中を短く挟む
//      （prefers-reduced-motion では省く）。「まだ解決しない」のあとも、まず同じカテゴリの別の項目・カテゴリの記事一覧で粘る導線を出す。
//      それでも解決しないときだけ「サポートに問い合わせる」で問い合わせモード（入力欄）へ進み、送信で D1 のスレッドを作る。
//      進行中のスレッドがあれば会話画面（左右の吹き出し＋入力欄）。「一覧・新しく始める」でボタン分岐の一覧へ戻れる。
//      入力がスレッド追記になるのは、進行中のスレッドを見ているとき（thread 表示）・/contact/ から自動オープン・
//      明示的に問い合わせを始めた（composer）ときだけ。進行中のスレッドがあっても、☰ の「新しい相談」から来た
//      bot モード（初期画面・自由入力キーワード提案・選択肢から探す）ではスレッドへ送らず、ガイド検索（D1 未送信）になる。
//      進行中のスレッドは消さず、☰ の「前回の相談」からいつでも再開・追記できる。
//      chat-flows.json 読込失敗のときも即送信はせず、問い合わせ内容の入力欄（composer）に一度止めて確認してから送信する。
//   ・設定（ドロワー／メニューから）: サポートID（表示・コピー・確認/リセットの記事）・この端末のチャット履歴の削除・このチャットについて
//   ・お問い合わせはチャットに一本化（お問い合わせフォームへの誘導リンクは持たない）。/contact/ を開くとチャットを自動で開く（window.SK_CHAT_OPEN で指定も可）
//   ・ほかのページから開くため window.SKChatWidget.open()/close() と [data-skcw-open] のクリックを用意する
//   ・記事カードは window.SKArticles.load()（Cloudflare D1 の公開記事。予備に Firestore と support/articles.json）から取る。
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
  // 専用ページ（support/chat/index.html）として開かれているか。画面いっぱいの .skcw--page で動く
  const PAGE_MODE = (function () {
    try {
      if (window.SK_CHAT_PAGE === true) return true;
      const d = document.documentElement;
      return !!(d && d.hasAttribute("data-skcw-page"));
    } catch (e) { return false; }
  })();
  // ウィジェットの「拡大」（open_in_new）の行き先＝専用ページ
  const CHAT_PAGE_URL = "https://support.sk-hub.jp/chat/";
  const TERMS_URL = "https://sk-hub.jp/policies/";
  const PRIVACY_URL = "https://sk-hub.jp/policies/privacy/";
  // ホームの白丸ピル（おすすめ質問）の表示文。押すとこの文をそのままキーワード検索する
  const PILL_TEXT = {
    "q-login": "SK Hub にログインできない",
    "q-notif": "Toolbox の通知が届かない",
    "q-blocking": "Y-FILTER. でサイトがブロックされる",
    "q-study": "SK Study の始め方を知りたい",
    "q-passkey": "パスキーでログインしたい",
    "q-delete": "アカウントを削除したい",
  };
  // ホームのピルの並び（最初の画面は大韓航空の初期画面風の 3 件）
  const HOME_PILL_ORDER = [
    "q-login", "q-notif", "q-blocking",
    "q-study", "q-passkey", "q-delete",
    "q-region", "q-plus", "q-study-words",
    "q-malu", "q-sync", "q-qr", "q-update", "q-lang",
  ];
  const PLACEHOLDER = "ご不明な点を入力してください。";
  const FB_KEY = "skhub_chat_feedback";
  const BM_KEY = "skhub_chat_bookmarks";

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
      stage: "loading",   // loading | root | groups | items | articles | search | unresolved | resolved | composer | error
      log: [],            // [{ who: "bot" | "user", text }]
      pending: null,      // { kind: "categories" | "groups" | "items" | "articles" | "search" | "unresolved" | "resolved" | "composer" }
      history: [],        // 「ひとつ前の質問に戻る」用の控え
      search: null,       // キーワード検索の結果 { query, hits: [articleId], items: [{ catId, grpId, itemId, label }], fallback }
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
    pendingMsg: null,     // スレッド送信中に画面へ出す控えのユーザー吹き出し { body, at }
    seenMsgIds: new Set(), // すでに表示したメッセージ（出現アニメーションを 1 回だけにする）
    newBelow: false,      // 下にスクロールしていないときに新着が届いた
    homeSet: 0,           // ホームの「他の質問を表示」で切り替えるセットの番号
  };
  const els = {};
  // タイピング（確認中）の待ちと、パネルを閉じるアニメーションのタイマー
  let flowTimer = null, flowSeq = 0, flowStep = null;
  let closeTimer = null;
  // bot 応答の本文を 1 文字ずつ流して見せる（ストリーミング風）タイマー。streamCur = { entry, timer, stepMs, cps }
  let streamCur = null;
  const STREAM_STEP_MS = 20;                        // 1 ステップの間隔（18〜24ms の目安）
  const STREAM_MIN_MS = 420, STREAM_MAX_MS = 1350;  // 全体の長さの目安（0.4〜1.4 秒）
  function prefersReduced() {
    try { return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches); } catch (e) { return false; }
  }
  function resetThreadView() {
    state.pendingMsg = null;
    state.seenMsgIds = new Set();
    state.newBelow = false;
  }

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
  // ホームの「よくある質問・すぐ解決」チップ（quick[]）。記事が 1 つも無いもの・直接相談のものは出さない
  function visibleQuick() {
    const q = (state.flows && state.flows.quick) || [];
    return q.filter((it) => !it.direct && Array.isArray(it.articles) && it.articles.length > 0 && productAllowed(it.product, state.region));
  }
  function findCategory(id) {
    const cats = (state.flows && state.flows.categories) || [];
    for (let i = 0; i < cats.length; i += 1) { if (cats[i].id === id) return cats[i]; }
    return null;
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
    resetThreadView();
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
    if (state.open && state.tab === "chat" && state.chatMode === "flow") renderChatTab(); // 「送信しています…」を出す
    else redrawComposer();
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
      const firstAt = (first[0] && first[0].created_at) || Date.now();
      const th = {
        id: res.data.thread.id,
        token: res.data.threadToken,
        status: res.data.thread.status || "open",
        route,
        product,
        updatedAt: res.data.thread.updated_at || Date.now(),
        lastBody: text,
        lastRole: "user",
        lastAt: firstAt,
        lastId: (first[0] && first[0].id) || "",
        lastReadId: (first[0] && first[0].id) || "",
        unread: 0,
        // 新規スレッドの初回受け付けメッセージ（画面に 1 回だけ出す確認応答。D1 には保存しない）
        ack: true,
        ackAt: firstAt,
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
    state.pendingMsg = { body: text, at: Date.now() };
    if (state.open && state.tab === "chat" && state.chatMode === "thread") { render(); scrollThreadBottom(); }
    else redrawComposer();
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
        resetThreadView();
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
      state.pendingMsg = null;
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
    const beforeCount = state.messages.length;
    await fetchMessages();
    if (!state.open) return;
    const after = lastMsgId();
    const changed = after !== before || state.threadStatus !== beforeStatus || state.thread !== th;
    const grew = state.messages.length > beforeCount;
    if (state.tab === "chat" && state.chatMode === "thread") {
      if (state.thread) {
        if (changed) {
          if (state.threadStatus !== "done" && els.threadScroll && els.body.querySelector("[data-skcw-msgs]")) {
            // 画面全体は作り直さずメッセージだけ差し替える（スクロール位置を保ち、「新着メッセージ」のピルを出せるようにする）
            const near = isThreadNearBottom();
            refreshThreadMessages();
            const last = state.messages[state.messages.length - 1];
            if (near) scrollThreadBottom();
            else if (grew && last && last.role === "admin") { state.newBelow = true; updateJumpBtn(); }
          } else {
            render(); scrollThreadBottom();
          }
        } else if (state.chatError) refreshThreadMessages();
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
    cancelFlowTimer(false);
    state.flow = freshFlow();
    state.flow.stage = "root";
    state.draft = "";
    state.chatError = "";
    if (state.chatNotice) {
      flowPush("bot", state.chatNotice);
      state.chatNotice = "";
    }
    flowPushBot("こんにちは！SK Hub Support です。どのようなことでお困りですか？");
    state.flow.pending = { kind: "categories" };
    if (!state.flows && !state.flowsError) {
      ensureFlows().then((d) => {
        if (d && state.open && state.tab === "chat" && state.chatMode === "flow") renderChatTab();
      });
    }
  }

  function snapFlow() {
    const f = state.flow;
    const sr = f.search ? { query: f.search.query, hits: f.search.hits.slice(), items: f.search.items.map((x) => ({ catId: x.catId, grpId: x.grpId, itemId: x.itemId, label: x.label, score: x.score || 0 })), tie: !!f.search.tie, fallback: !!f.search.fallback, message: f.search.message || "" } : null;
    return { cat: f.cat, grp: f.grp, item: f.item, route: f.route.slice(), product: f.product, stage: f.stage, log: f.log.slice(), pending: f.pending, search: sr };
  }
  function restoreFlow(s) {
    const f = state.flow;
    f.cat = s.cat; f.grp = s.grp; f.item = s.item;
    f.route = s.route.slice(); f.product = s.product; f.stage = s.stage;
    f.log = s.log.slice(); f.pending = s.pending;
    f.search = s.search || null;
  }
  function flowBack() {
    cancelFlowTimer(false);
    const prev = state.flow.history.pop();
    if (!prev) return;
    restoreFlow(prev);
    state.chatError = "";
    renderChatTab();
  }
  function flowPush(b, text, label) { state.flow.log.push({ who: b, text, at: Date.now(), label: label || "" }); }
  // 新しく届いた bot の本文は、表示するときに流して見せる（_stream）。過去のログ・履歴の戻りには付かないので再アニメーションしない
  function flowPushBot(text, label) {
    flowPush("bot", text, label);
    const log = state.flow.log;
    const e = log[log.length - 1];
    e._stream = true;
    e._shown = 0;
    return e;
  }

  // ---------- bot 応答のストリーミング表示（タイプライター風） ----------
  // 最後の bot 本文がまだ流れ終わっていないときだけ、その 1 件を返す
  function currentStreamEntry() {
    const f = state.flow;
    if (!f || !Array.isArray(f.log) || !f.log.length) return null;
    const last = f.log[f.log.length - 1];
    return (last && last.who === "bot" && last._stream && !last._streamDone) ? last : null;
  }
  function streamChars(b) {
    if (!b._cp) b._cp = Array.from(String(b.text == null ? "" : b.text));
    return b._cp;
  }
  // 全体を 0.4〜1.4 秒に収める: 短ければ 1 文字ずつ（約 20ms）、長ければ 1 ステップの文字数を増やす
  function streamPlan(len) {
    const target = Math.min(STREAM_MAX_MS, Math.max(STREAM_MIN_MS, len * 22));
    const steps = Math.max(1, Math.round(target / STREAM_STEP_MS));
    return { stepMs: STREAM_STEP_MS, cps: Math.max(1, Math.ceil(len / steps)) };
  }
  function paintStreamText(e) {
    const el = e && e._el;
    if (!el || !el.isConnected) return;
    const t = streamChars(e).slice(0, e._shown || 0).join("");
    if (el.textContent !== t) el.textContent = t;
  }
  // 下端にいるときだけ軽く追従する（上を見ているときは触らない）
  function followStreamScroll() {
    const sc = els.body;
    if (!sc) return;
    if (sc.scrollHeight - sc.scrollTop - sc.clientHeight < 48) sc.scrollTop = sc.scrollHeight;
  }
  // タイマーを止め、その本文を最終状態（全文）にする。再描画・差し替えは呼び出し側に任せる
  function settleStream() {
    if (!streamCur) return null;
    const s = streamCur;
    if (s.timer) clearTimeout(s.timer);
    streamCur = null;
    const e = s.entry;
    e._streamDone = true;
    e._shown = streamChars(e).length;
    const el = e._el;
    if (el && el.isConnected) {
      el.textContent = String(e.text == null ? "" : e.text);
      el.classList.remove("skcw-bubble--streaming");
      el.removeAttribute("data-skcw-streaming");
    }
    return e;
  }
  // 下に続く即答ステップ・関連ガイド/記事カード・操作アイコン列をふわっと出す
  function revealPending() {
    if (!els.body) return;
    const pend = els.body.querySelector("[data-skcw-pending]");
    if (pend && pend.classList.contains("skcw-pending--waiting")) {
      pend.classList.remove("skcw-pending--waiting");
      pend.classList.add("skcw-pending--reveal");
    }
  }
  function streamDoneAndReveal() {
    settleStream();
    revealPending();
    syncComposer();
    updateHeaderStatus();
  }
  function streamTick() {
    const s = streamCur;
    if (!s) return;
    const e = s.entry;
    if (e._streamDone) { streamCur = null; return; }
    const len = streamChars(e).length;
    e._shown = Math.min(len, (e._shown || 0) + s.cps);
    paintStreamText(e);
    if (e._shown >= len) { streamDoneAndReveal(); return; }
    followStreamScroll();
    s.timer = setTimeout(streamTick, s.stepMs);
  }
  // 流し始める（すでに同じ件を流しているなら何もしない）。prefers-reduced-motion なら流さずに全文を出す
  function ensureStream(e) {
    if (!e || e._streamDone) return;
    if (streamCur && streamCur.entry === e) return;
    if (streamCur) settleStream();
    const chars = streamChars(e);
    if (typeof e._shown !== "number") e._shown = 0;
    if (prefersReduced() || e._shown >= chars.length) {
      e._streamDone = true;
      e._shown = chars.length;
      if (e._el && e._el.isConnected) {
        e._el.textContent = String(e.text == null ? "" : e.text);
        e._el.classList.remove("skcw-bubble--streaming");
        e._el.removeAttribute("data-skcw-streaming");
      }
      streamDoneAndReveal(); // 下のカードを出し、■ ストップを送信ボタンに戻す
      return;
    }
    const plan = streamPlan(chars.length);
    streamCur = { entry: e, timer: null, stepMs: plan.stepMs, cps: plan.cps };
    streamCur.timer = setTimeout(streamTick, plan.stepMs);
  }
  // 別の操作・画面移動で打ち切るとき: タイマーを止め、文面は全文にして混ざらないようにする
  function abortStream() {
    if (!streamCur) return;
    settleStream();
  }

  // タイピング表示（「ガイドを確認しています…」）を短く挟んでから次を出す。
  // 連続操作・タブ切替・リセット・パネルを閉じたときは cancelFlowTimer で必ず止める（runPending=true なら待たずに確定）。
  function flowTyping(label, step) {
    cancelFlowTimer(false);
    const f = state.flow;
    if (!f || prefersReduced()) { if (f) f.pending = null; step(); return; }
    const seq = ++flowSeq;
    f.pending = { kind: "typing", label };
    flowStep = step;
    renderChatTab();
    flowTimer = setTimeout(() => {
      flowTimer = null;
      if (seq !== flowSeq) return;
      flowStep = null;
      step();
    }, 380 + Math.round(Math.random() * 260));
  }
  function cancelFlowTimer(runPending) {
    if (flowTimer) { clearTimeout(flowTimer); flowTimer = null; }
    flowSeq += 1;
    const step = flowStep;
    flowStep = null;
    abortStream();
    if (runPending && step) { try { step(); } catch (e) { /* 何もしない */ } }
  }

  function flowPickCategory(cat) {
    const f = state.flow;
    if (f.pending && f.pending.kind === "typing") return; // タイピング中の二重押しを無視
    cancelFlowTimer(false);
    f.history.push(snapFlow());
    flowPush("user", cat.label);
    flowTyping("ガイドを確認しています…", () => {
      const g = state.flow;
      g.cat = cat; g.grp = null; g.item = null;
      g.route = [cat.label];
      g.product = cat.product || "";
      if (Array.isArray(cat.groups) && cat.groups.length) {
        g.stage = "groups";
        flowPushBot("どのアプリについてですか？");
        g.pending = { kind: "groups" };
      } else {
        g.stage = "items";
        flowPushBot("いちばん近いものを選んでください。");
        g.pending = { kind: "items" };
      }
      renderChatTab();
    });
  }
  // ホームのクイックチップから、カテゴリをたどらずに記事＋即答ステップまで直接進む。
  //  cat は『同じカテゴリの別の項目を見る』（粘り）の戻り先。
  function flowPickQuick(q) {
    const f = state.flow;
    if (f.pending && f.pending.kind === "typing") return;
    cancelFlowTimer(false);
    f.history.push(snapFlow());
    flowPush("user", q.label);
    flowTyping("記事を探しています…", () => {
      const n = state.flow;
      const cat = q.cat ? findCategory(q.cat) : null;
      n.cat = cat; n.grp = null; n.item = q;
      n.route = [q.label];
      n.product = q.product || (cat && cat.product) || "";
      n.stage = "articles";
      flowPushBot("こちらの記事が近いかもしれません。", "ガイドの提案");
      n.pending = { kind: "articles" };
      if (!state.articles && !state.articlesFailed) {
        ensureArticles().then(() => {
          if (state.open && state.tab === "chat" && state.chatMode === "flow") renderChatTab();
        });
      }
      renderChatTab();
    });
  }
  function flowPickGroup(g) {
    const f = state.flow;
    if (f.pending && f.pending.kind === "typing") return;
    cancelFlowTimer(false);
    f.history.push(snapFlow());
    flowPush("user", g.label);
    flowTyping("項目を確認しています…", () => {
      const n = state.flow;
      n.grp = g; n.item = null;
      n.route = [n.cat.label, g.label];
      n.product = g.product || n.cat.product || "";
      n.stage = "items";
      flowPushBot("いちばん近いものを選んでください。");
      n.pending = { kind: "items" };
      renderChatTab();
    });
  }
  function flowPickItem(it) {
    const f = state.flow;
    if (f.pending && f.pending.kind === "typing") return;
    cancelFlowTimer(false);
    f.history.push(snapFlow());
    flowPush("user", it.label);
    flowTyping("記事を探しています…", () => {
      const n = state.flow;
      n.item = it;
      n.route = [...n.route, it.label].slice(0, 12);
      n.product = itemProduct(it, n.grp, n.cat);
      n.stage = "articles";
      flowPushBot("こちらの記事が近いかもしれません。", "ガイドの提案");
      n.pending = { kind: "articles" };
      if (!state.articles && !state.articlesFailed) {
        ensureArticles().then(() => {
          if (state.open && state.tab === "chat" && state.chatMode === "flow") renderChatTab();
        });
      }
      renderChatTab();
    });
  }
  function flowFeedback(kind, userLabel) {
    const f = state.flow;
    if (f.pending && f.pending.kind === "typing") return;
    cancelFlowTimer(false);
    f.history.push(snapFlow());
    if (kind === "resolved") {
      flowPush("user", userLabel || "解決した");
      flowTyping("回答をまとめています…", () => {
        flowPushBot("解決してよかったです！ほかに困ったことがあれば、いつでもこのボタンから開いてください。");
        state.flow.stage = "resolved";
        state.flow.pending = { kind: "resolved" };
        renderChatTab();
      });
    } else {
      flowPush("user", userLabel || "まだ解決しない");
      flowTyping("別の記事を探しています…", () => {
        const n = state.flow;
        flowPushBot(n.cat
          ? "ほかに近い記事がないか、もう一度探してみましょう。それでも解決しない場合は、サポートへ問い合わせることもできます。"
          : "それでも解決しない場合は、サポートへ問い合わせることもできます。");
        n.stage = "unresolved";
        n.pending = { kind: "unresolved" };
        renderChatTab();
      });
    }
  }
  // 「まだ解決しない」のあと、同じカテゴリの別の項目に戻ってもう一度探してもらう（問い合わせの前の粘り）
  function flowRetryCategory() {
    const f = state.flow;
    if (!f.cat) { flowStartRoot(); renderChatTab(); return; }
    if (f.pending && f.pending.kind === "typing") return;
    cancelFlowTimer(false);
    f.history.push(snapFlow());
    flowPush("user", "同じカテゴリの別の項目を探す");
    flowTyping("同じカテゴリの項目を確認しています…", () => {
      const n = state.flow;
      n.grp = null; n.item = null;
      n.route = [n.cat.label];
      n.product = n.cat.product || "";
      if (Array.isArray(n.cat.groups) && n.cat.groups.length) {
        n.stage = "groups";
        flowPushBot("どのアプリについてですか？");
        n.pending = { kind: "groups" };
      } else {
        n.stage = "items";
        flowPushBot("いちばん近いものを選んでください。");
        n.pending = { kind: "items" };
      }
      renderChatTab();
    });
  }
  function flowStartComposer() {
    const f = state.flow;
    cancelFlowTimer(false);
    f.history.push(snapFlow());
    flowTyping("お問い合わせを準備しています…", () => {
      const n = state.flow;
      n.stage = "composer";
      flowPushBot("お問い合わせ内容を書いて送ってください。サポート担当者が確認して、この画面に返信します。");
      n.pending = { kind: "composer" };
      if (!state.draft) {
        const last = n.route.length ? n.route[n.route.length - 1] : "";
        state.draft = last ? "「" + last + "」のことで困っています。\n" : "";
      }
      renderChatTab();
      focusThreadInput();
    });
  }
  function flowUnresolvedAction() {
    if (state.flow && state.flow.pending && state.flow.pending.kind === "typing") return;
    if (state.thread && state.threadStatus === "open") {
      state.chatMode = "thread";
      enterThread();
    } else {
      if (state.thread && state.threadStatus === "done") {
        clearThread();
        state.thread = null; state.messages = []; state.messagesLoaded = false; state.threadStatus = "open"; state.unread = 0;
        resetThreadView();
      }
      flowStartComposer();
    }
  }

  // ---------- キーワード検索（AI 不使用・クライアント側のルールベース） ----------
  // 全角/半角・大文字/小文字・ひらがな/カタカナの違いを吸収して、記号と空白を除いて比べる
  function searchNorm(s) {
    let x = String(s == null ? "" : s);
    try { x = x.normalize("NFKC"); } catch (e) { /* 何もしない */ }
    x = x.toLowerCase();
    x = x.replace(/[\u3041-\u3096]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60));
    try { x = x.replace(/[\s\p{P}\p{S}]+/gu, ""); }
    catch (e) { x = x.replace(/[\s\-_.,!?\/\\:;'"`~@#$%^&*+=<>|()[\]{}「」『』。、・（）【】]/g, ""); }
    return x;
  }
  function searchTokens(raw) {
    let x = String(raw == null ? "" : raw);
    try { x = x.normalize("NFKC"); } catch (e) { /* 何もしない */ }
    x = x.toLowerCase().replace(/[\u3041-\u3096]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60));
    let parts;
    try { parts = x.split(/[\s\p{P}\p{S}]+/u); }
    catch (e) { parts = x.split(/[\s\-_.,!?\/\\:;'"`~@#$%^&*+=<>|()[\]{}「」『』。、・（）【】]+/); }
    return parts.map(searchNorm).filter((t) => t.length >= 2);
  }
  function searchBigramOverlap(a, b) {
    if (!a || !b || a.length < 2 || b.length < 2) return 0;
    let n = 0;
    const seen = new Set();
    for (let i = 0; i < a.length - 1; i += 1) {
      const g = a.slice(i, i + 2);
      if (seen.has(g)) continue;
      seen.add(g);
      if (b.indexOf(g) >= 0) n += 1;
    }
    return n;
  }
  // 分岐の項目（カテゴリの items と groups[].items）を、地域で隠れないものだけ集める
  function collectFlowEntries() {
    const out = [];
    const cats = (state.flows && state.flows.categories) || [];
    cats.forEach((cat) => {
      if (cat.direct) return;
      (cat.items || []).forEach((it) => {
        if (productAllowed(itemProduct(it, null, cat), state.region)) out.push({ catId: cat.id, grpId: "", itemId: it.id, cat, grp: null, item: it });
      });
      (cat.groups || []).forEach((g) => {
        (g.items || []).forEach((it) => {
          if (productAllowed(itemProduct(it, g, cat), state.region)) out.push({ catId: cat.id, grpId: g.id, itemId: it.id, cat, grp: g, item: it });
        });
      });
    });
    return out;
  }
  function findFlowEntry(catId, grpId, itemId) {
    const cat = findCategory(catId);
    if (!cat) return null;
    let grp = null;
    let item = null;
    if (grpId) {
      grp = (cat.groups || []).find((g) => g.id === grpId) || null;
      item = grp ? ((grp.items || []).find((x) => x.id === itemId) || null) : null;
    } else {
      item = (cat.items || []).find((x) => x.id === itemId) || null;
    }
    return item ? { cat, grp, item } : null;
  }
  // 入力した言葉から、編集済みの分岐の keywords・ラベルと、読み込んだ記事のタイトル・要約を比べて、記事 ID を点数で並べる
  function searchGuide(raw) {
    const q = searchNorm(raw);
    const tokens = searchTokens(raw);
    const artScore = new Map();
    const addScore = (id, s) => { if (!id || !(s > 0)) return; artScore.set(id, (artScore.get(id) || 0) + s); };
    const entryArt = new Map();
    const entryHits = [];
    if (q.length >= 1) {
      collectFlowEntries().forEach((e) => {
        const it = e.item;
        const terms = (Array.isArray(it.keywords) ? it.keywords : []).slice();
        if (it.label) terms.push(it.label);
        let best = 0;
        let sum = 0;
        terms.forEach((termRaw) => {
          const t = searchNorm(termRaw);
          if (!t || t.length < 2) return;
          let sc = 0;
          if (q === t) sc = 70;
          else if (q.indexOf(t) >= 0) sc = 22 + Math.min(30, t.length * 3);
          else if (q.length >= 2 && t.indexOf(q) >= 0) sc = 8 + Math.min(10, q.length);
          if (sc > 0) { sum += sc; if (sc > best) best = sc; }
        });
        const s = best + Math.min(40, sum - best) * 0.25;
        if (s > 0) {
          entryHits.push({ catId: e.catId, grpId: e.grpId, itemId: e.itemId, label: it.label, score: s });
          (it.articles || []).forEach((id) => { if (!entryArt.has(id) || entryArt.get(id) < s) entryArt.set(id, s); });
        }
      });
    }
    entryArt.forEach((s, id) => addScore(id, s));
    if (state.articles && q.length >= 2) {
      state.articles.forEach((a, id) => {
        let s = 0;
        const title = searchNorm(a.title || "");
        const summary = searchNorm(a.summary || "");
        if (title === q) s += 85;
        else if (title.indexOf(q) >= 0) s += 42;
        else if (q.indexOf(title) >= 0 && title.length >= 3) s += 30;
        if (summary.indexOf(q) >= 0) s += 18;
        tokens.forEach((tok) => {
          if (title.indexOf(tok) >= 0) s += 14;
          if (summary.indexOf(tok) >= 0) s += 5;
        });
        const bgT = searchBigramOverlap(q, title);
        if (bgT >= 2) s += Math.min(24, bgT * 4);
        const bgS = searchBigramOverlap(q, summary);
        if (bgS >= 3) s += Math.min(12, bgS * 2);
        addScore(id, s);
      });
    }
    const sorted = [...artScore.entries()].sort((a, b) => b[1] - a[1]);
    const hits = sorted.filter((p) => p[1] >= 18).slice(0, 5).map((p) => p[0]);
    let items = [];
    if (entryHits.length) {
      entryHits.sort((a, b) => b.score - a.score);
      const top = entryHits[0].score;
      const seen = new Set();
      entryHits.forEach((h) => {
        const key = searchNorm(h.label || h.itemId);
        if (items.length >= 2 || h.score < 14 || h.score < top * 0.45 || seen.has(h.itemId) || seen.has("L:" + key)) return;
        seen.add(h.itemId);
        seen.add("L:" + key);
        items.push({ catId: h.catId, grpId: h.grpId, itemId: h.itemId, label: h.label, score: Math.round(h.score * 10) / 10 });
      });
    }
    // 複数トピックが拮抗しているか（ガイド項目は 1 位と 2 位、記事だけのときは上位 2 本の点数が近い）
    let tie = false;
    if (items.length >= 2) {
      tie = items[1].score >= items[0].score * 0.72;
    } else if (!items.length && hits.length >= 2) {
      const hs = hits.map((id) => artScore.get(id) || 0);
      tie = hs.length >= 2 && hs[1] >= hs[0] * 0.8;
    }
    return { hits, items, tie };
  }

  // 入力欄から送るときの入口。スレッドが進行中・/contact/・分岐の読込失敗・問い合わせモードだけはそのまま送信し、
  // ふだんはキーワード検索（候補の提示だけ。D1 のスレッドは作らない）。
  function flowSubmit(text) {
    const raw = String(text == null ? "" : text).trim();
    if (!raw || state.busy) return;
    // スレッドへ追記するのは「いまスレッドを見ているとき」だけ。
    // 進行中のスレッドがあっても、ホーム（新しい相談）やボタン分岐の bot モードからはガイド検索（D1 未送信）へ進む。
    if (state.tab === "chat" && state.chatMode === "thread" && state.thread && state.threadStatus === "open") {
      if (!state.messagesLoaded) { state.draft = raw; enterThread(); return; } // 読み込み中は入力欄に残す
      enterThread();
      sendMessage(raw);
      return;
    }
    const wasHome = state.tab === "home";
    if (state.tab !== "chat") { state.tab = "chat"; state.chatMode = "flow"; }
    if (state.chatMode !== "flow") { state.chatMode = "flow"; }
    // ここから先で D1 のスレッドを作る（startThread）のは、明示的に問い合わせを始めた composer のときだけ。
    // ふつうの自由入力は必ずキーワード検索（クライアント側のみ・D1 未保存）へ進む。
    if (!wasHome && state.flow && state.flow.stage === "composer") { startThread(raw); return; }
    // /contact/（廃止案内ページ）から開いたときだけは、本人が来たのでそのまま送信できる
    if (CONTACT_ENTRY) {
      if (wasHome || !state.flow || state.flow.stage === "loading") flowStartRoot();
      startThread(raw);
      return;
    }
    // 分岐の読込に失敗したときも、入力を即送信せず問い合わせ内容の入力欄（composer）に一度止める
    if (state.flowsError) {
      if (wasHome || !state.flow || state.flow.stage === "loading") flowStartRoot();
      if (state.flow && state.flow.stage === "composer") { startThread(raw); return; }
      state.draft = raw;
      flowStartComposer();
      return;
    }
    if (wasHome || !state.flow || state.flow.stage === "loading" || state.flow.stage === "root" || state.flow.stage === "resolved") {
      // 初期画面から始める新しい質問は、あいさつ（ボタン分岐の先頭）を挟まずにその言葉から検索する
      newFlowQuery(raw);
      return;
    }
    flowKeywordSearch(raw, false);
  }

  // 初期画面（や新しい相談）から、その言葉だけの新しい会話を始める
  function newFlowQuery(raw) {
    cancelFlowTimer(false);
    state.flow = freshFlow();
    state.flow.stage = "query";
    state.flow.freshFromHome = true;
    state.draft = "";
    state.chatError = "";
    flowKeywordSearch(raw, true);
  }

  // 考え中（タイピング表示）／本文のストリーミング中の ■ ストップ。
  // タイピング中は直前の状態に戻す（初期画面から始めたものならホームへ戻る）。ストリーミング中は残りをすぐ全文表示して完了する
  function stopFlowTyping() {
    const f = state.flow;
    if (streamCur && currentStreamEntry()) { streamDoneAndReveal(); return; }
    if (!f || !f.pending || f.pending.kind !== "typing") return;
    cancelFlowTimer(false);
    f.pending = null;
    if (f.freshFromHome) {
      state.flow = freshFlow();
      state.tab = "home";
      state.draft = "";
      render();
      updateBadges();
      updatePolling();
      return;
    }
    const prev = f.history.pop();
    if (prev) restoreFlow(prev);
    else f.stage = "root";
    if (state.open) renderChatTab();
  }

  function flowKeywordSearch(raw, fresh) {
    const text = oneLine(raw).slice(0, MAX_MESSAGE);
    if (!text) return;
    const f = state.flow;
    if (f.pending && f.pending.kind === "typing") return;
    cancelFlowTimer(false);
    if (!fresh) f.history.push(snapFlow());
    flowPush("user", text);
    state.draft = "";
    flowTyping("ガイドを確認しています…", () => {
      const ready = [];
      if (!state.flows && !state.flowsError) ready.push(ensureFlows());
      if (!state.articles && !state.articlesFailed) ready.push(ensureArticles());
      const run = () => {
        const n = state.flow;
        n.cat = null; n.grp = null; n.item = null;
        n.route = [text.length > 40 ? text.slice(0, 40) + "…" : text];
        n.product = "";
        const res = searchGuide(text);
        const articlesOk = !!state.articles;
        const hits = articlesOk ? res.hits.filter((id) => state.articles.has(id)) : [];
        const items = res.items || [];
        const anyHit = hits.length > 0 || items.length > 0;
        const tie = anyHit && !!res.tie;
        const leadEntry = items.length ? findFlowEntry(items[0].catId, items[0].grpId, items[0].itemId) : null;
        const leadArticle = (!leadEntry && hits.length && state.articles) ? (state.articles.get(hits[0]) || null) : null;
        let msg;
        if (!anyHit) {
          // ヒットなし: 即問い合わせにはせず、カテゴリのボタンと控えめな問い合わせ導線を出す
          msg = "近いガイドが見つかりませんでした。下のカテゴリから探すか、言い方を少し変えてみてください。";
        } else if (leadEntry) {
          // 最上位ガイドの即答ステップを本文として返す
          const it = leadEntry.item || {};
          const steps = itemSteps(it);
          const extra = (typeof it.answer === "string" && it.answer.trim()) ? it.answer.trim()
            : (typeof it.summary === "string" && it.summary.trim()) ? it.summary.trim() : "";
          msg = (tie ? "もしかしてこのあたりでしょうか？" : "")
            + "『" + (it.label || items[0].label || "") + "』についてですね。"
            + (steps.length || extra ? "まずは次の点を確認してみてください。" : "下のガイドから詳しい内容を確認できます。")
            + (extra ? (steps.length ? "\n" : "") + extra : "");
        } else {
          // 記事だけがヒットしたとき: 最上位記事のタイトルと要約で短く案内する
          const title = leadArticle ? (leadArticle.title || leadArticle.id) : "";
          const summary = leadArticle ? oneLine(leadArticle.summary || "") : "";
          msg = (tie ? "もしかしてこのあたりでしょうか？" : "")
            + "「" + text + "」に近い記事が見つかりました。"
            + (title ? "『" + title + "』の記事です。" : "") + summary;
        }
        n.search = { query: text, hits, items, tie, fallback: !anyHit, message: msg };
        n.stage = "search";
        flowPushBot(msg, anyHit ? "ガイドの提案" : "");
        n.pending = { kind: "search" };
        if (state.open && state.tab === "chat" && state.chatMode === "flow") renderChatTab();
        else render();
      };
      if (ready.length) Promise.all(ready).then(run); else run();
    });
  }

  // 検索結果の「このガイドを見る」から、その分岐の記事＋即答ステップへ移る
  function flowJumpToItem(entry) {
    const f = state.flow;
    if (f.pending && f.pending.kind === "typing") return;
    const found = entry ? findFlowEntry(entry.catId, entry.grpId, entry.itemId) : null;
    if (!found) return;
    cancelFlowTimer(false);
    f.history.push(snapFlow());
    flowPush("user", found.item.label);
    flowTyping("記事を探しています…", () => {
      const n = state.flow;
      n.cat = found.cat; n.grp = found.grp; n.item = found.item;
      n.route = [found.cat.label].concat(found.grp ? [found.grp.label] : [], [found.item.label]).slice(0, 12);
      n.product = itemProduct(found.item, found.grp, found.cat);
      n.search = null;
      n.stage = "articles";
      flowPushBot("こちらの記事が近いかもしれません。", "ガイドの提案");
      n.pending = { kind: "articles" };
      if (!state.articles && !state.articlesFailed) {
        ensureArticles().then(() => { if (state.open && state.tab === "chat" && state.chatMode === "flow") renderChatTab(); });
      }
      renderChatTab();
    });
  }

  // ---------- 応答の下の操作（コピー／👍／👎／ブックマーク＋サポートに問い合わせる） ----------
  function loadStoreJSON(key, fallback) {
    try { const v = JSON.parse(store.get(key) || "null"); return v == null ? fallback : v; } catch (e) { return fallback; }
  }
  function saveStoreJSON(key, v) { store.set(key, JSON.stringify(v)); }
  // 控えめな問い合わせ導線（文字リンク＋右シェブロン）。ここを押したときだけ問い合わせモード（composer）へ進む
  function askSupportLink(contact) {
    const ask = h("button", "skcw-ask-support");
    ask.type = "button";
    ask.setAttribute("data-skcw-ask", "");
    if (contact) ask.setAttribute("data-skcw-contact", "");
    ask.append(document.createTextNode("サポートに問い合わせる"), msr("chevron_right"));
    ask.addEventListener("click", flowUnresolvedAction);
    return ask;
  }
  // opts: { copy: コピーする文字, key: 保存のキー, title: ブックマークの名前 }
  function msgActionsRow(opts) {
    const row = h("div", "skcw-msg-actions-row");
    const acts = h("div", "skcw-msg-actions");
    const copy = h("button", "skcw-iconbtn");
    copy.type = "button";
    copy.setAttribute("aria-label", "コピー");
    copy.setAttribute("data-skcw-copy", "");
    copy.append(msr("content_copy"));
    copy.addEventListener("click", async () => {
      let ok = false;
      try { await navigator.clipboard.writeText(opts.copy || ""); ok = true; } catch (e) { ok = false; }
      const ic = copy.querySelector(".msr");
      if (ic) ic.textContent = ok ? "check" : "content_copy";
      copy.setAttribute("aria-label", ok ? "コピーしました" : "コピーできませんでした");
      setTimeout(() => {
        if (!copy.isConnected) return;
        const i2 = copy.querySelector(".msr");
        if (i2) i2.textContent = "content_copy";
        copy.setAttribute("aria-label", "コピー");
      }, 1600);
    });
    const fb = loadStoreJSON(FB_KEY, {});
    const up = h("button", "skcw-iconbtn");
    up.type = "button";
    up.setAttribute("aria-label", "役に立った（解決した）");
    up.setAttribute("data-skcw-resolved", "");
    up.append(msr("thumb_up"));
    const down = h("button", "skcw-iconbtn");
    down.type = "button";
    down.setAttribute("aria-label", "役に立たなかった（まだ解決しない）");
    down.setAttribute("data-skcw-unresolved", "");
    down.append(msr("thumb_down"));
    if (fb[opts.key] === "up") up.classList.add("is-on");
    if (fb[opts.key] === "down") down.classList.add("is-on");
    up.addEventListener("click", () => { fb[opts.key] = "up"; saveStoreJSON(FB_KEY, fb); flowFeedback("resolved"); });
    down.addEventListener("click", () => { fb[opts.key] = "down"; saveStoreJSON(FB_KEY, fb); flowFeedback("unresolved"); });
    const bm = h("button", "skcw-iconbtn");
    bm.type = "button";
    bm.setAttribute("aria-label", "ブックマーク");
    bm.setAttribute("aria-pressed", "false");
    bm.setAttribute("data-skcw-bookmark", "");
    bm.append(msr("bookmark"));
    let marks = loadStoreJSON(BM_KEY, []);
    if (!Array.isArray(marks)) marks = [];
    const hasMark = () => marks.some((m) => m && m.key === opts.key);
    const paint = () => {
      const on = hasMark();
      bm.classList.toggle("is-on", on);
      bm.setAttribute("aria-pressed", String(on));
      bm.setAttribute("aria-label", on ? "ブックマークを外す" : "ブックマーク");
      const ic = bm.querySelector(".msr");
      if (ic) ic.classList.toggle("msr--fill", on);
    };
    paint();
    bm.addEventListener("click", () => {
      if (hasMark()) marks = marks.filter((m) => !(m && m.key === opts.key));
      else marks.push({ key: opts.key, title: opts.title || "", at: Date.now() });
      saveStoreJSON(BM_KEY, marks.slice(-50));
      paint();
    });
    acts.append(copy, up, down, bm);
    row.append(acts);
    row.append(askSupportLink(false));
    return row;
  }

  // ---------- 遷移（タブ・スレッド） ----------
  function enterThread() {
    cancelFlowTimer(false);
    state.chatError = "";
    state.newBelow = false;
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
    flashTabEnter();
    updatePolling();
  }

  function resetThreadForNew() {
    cancelFlowTimer(false);
    clearThread();
    state.thread = null; state.messages = []; state.messagesLoaded = false; state.threadStatus = "open";
    state.unread = 0; state.draft = ""; state.chatError = ""; state.chatNotice = "";
    resetThreadView();
    state.chatMode = "flow";
    flowStartRoot();
    updateBadges(); updatePolling();
    render();
  }

  function setTab(tab) {
    if (tab !== "home" && tab !== "chat" && tab !== "settings") return;
    if (state.tab !== tab) cancelFlowTimer(true); // タイピング中に移る場合は待たずに確定してから移る
    state.tab = tab;
    if (tab === "chat") {
      if (state.thread) {
        state.chatMode = "thread";
        enterThread();
        flashTabEnter();
      } else {
        state.chatMode = "flow";
        if (!state.flow || state.flow.stage === "loading") flowStartRoot();
        render();
        flashTabEnter();
        updatePolling();
      }
      updateBadges();
      return;
    }
    render();
    flashTabEnter();
    updatePolling();
    if (state.thread && tab === "home") refreshThreadInBackground();
  }

  // 「新しい相談」: 初期画面（ホーム）に戻して、新しい質問を受け付ける（進行中のスレッドはドロワーの「前回の相談」に残る）
  function openNewConsult() {
    cancelFlowTimer(false);
    closeDrawer();
    closeWidgetMenu();
    // bot モードへ切り替える（進行中のスレッドは state.thread に残したまま。☰ の「前回の相談」で再開できる）
    state.tab = "home";
    state.chatMode = "flow";
    state.flow = freshFlow();
    state.draft = "";
    state.chatError = "";
    state.chatNotice = "";
    render();
    flashTabEnter();
    updatePolling();
  }

  // タブを切り替えたときだけ、新しい画面をそっと下から出す（分岐を進めたときの再描画では揺らさない）
  function flashTabEnter() {
    if (prefersReduced()) return;
    const first = els.body && els.body.firstElementChild;
    if (!first) return;
    first.classList.remove("skcw-tabenter");
    void first.offsetWidth;
    first.classList.add("skcw-tabenter");
    setTimeout(() => { try { first.classList.remove("skcw-tabenter"); } catch (e) { /* 何もしない */ } }, 340);
  }

  // ---------- 画面の部品 ----------
  function setBody(...nodes) {
    els.body.classList.remove("skcw-body--thread");
    els.threadScroll = null;
    els.threadJump = null;
    els.threadForm = null;
    els.body.replaceChildren(...nodes);
    els.body.scrollTop = 0;
    // 初期画面（ホーム）のときだけ、中央のタイトルを隠して淡いグラデーションを出す
    if (els.root) els.root.classList.toggle("is-home", state.tab === "home");
    updateHeaderStatus();
    syncComposer();
  }
  function scrollThreadBottom(smooth) {
    requestAnimationFrame(() => {
      try {
        if (!els.threadScroll) return;
        if (smooth && !prefersReduced()) els.threadScroll.scrollTo({ top: els.threadScroll.scrollHeight, behavior: "smooth" });
        else els.threadScroll.scrollTop = els.threadScroll.scrollHeight;
        state.newBelow = false;
        updateJumpBtn();
      } catch (e) { /* 何もしない */ }
    });
  }
  // 「新着メッセージへ」の小さなピル（スレッドの下にスクロールしていないときに新着が届いたときだけ出す）
  function isThreadNearBottom() {
    const sc = els.threadScroll;
    if (!sc) return true;
    return sc.scrollHeight - sc.scrollTop - sc.clientHeight < 56;
  }
  function updateJumpBtn() {
    if (!els.threadJump) return;
    els.threadJump.hidden = !(state.newBelow && !isThreadNearBottom());
  }
  function onThreadScroll() {
    if (isThreadNearBottom()) state.newBelow = false;
    updateJumpBtn();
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
    img.src = LOGO_SRC; img.alt = ""; img.width = 24; img.height = 24;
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
  // 即答ステップ（確認ポイント 2〜3 行）。絵文字は使わず、番号とアイコンだけで出す
  function itemSteps(it) {
    return (it && Array.isArray(it.steps) ? it.steps : []).filter((s) => typeof s === "string" && s.trim());
  }
  function stepsCard(steps) {
    const box = h("div", "skcw-steps");
    box.setAttribute("data-skcw-steps", "");
    const head = h("div", "skcw-steps-head");
    head.append(msr("check_circle"), h("span", "skcw-steps-title", "まずはここを確認"));
    box.append(head);
    const ol = h("ol", "skcw-steps-list");
    steps.forEach((s, i) => {
      const li = h("li", "skcw-steps-item");
      li.setAttribute("data-skcw-step", "");
      li.append(h("span", "skcw-steps-num", String(i + 1)), h("span", "skcw-steps-tx", s));
      ol.append(li);
    });
    box.append(ol);
    return box;
  }
  function articleCard(a, index) {
    const card = h("a", "skcw-article");
    card.href = new URL("?a=" + encodeURIComponent(a.id), BASE).toString();
    card.target = "_blank";
    card.rel = "noopener";
    if (index != null) card.style.setProperty("--i", String(index));
    card.append(h("span", "skcw-article-title", a.title || a.id));
    if (a.summary) card.append(h("span", "skcw-article-summary", a.summary));
    const more = h("span", "skcw-article-more", "記事を読む");
    more.append(msr("arrow_forward"));
    card.append(more);
    return card;
  }
  // 考え中（タイピング）表示: 枠なしの左 SK キューブ＋「ガイドを確認しています」＋点のアニメーション
  function typingRow(label) {
    const row = h("div", "skcw-msgrow skcw-msgrow--bot skcw-msgrow--typing");
    row.setAttribute("data-skcw-typing", "");
    row.append(logoAvatar());
    const box = h("div", "skcw-thinking");
    box.setAttribute("role", "status");
    box.setAttribute("aria-live", "polite");
    const txt = String(label == null ? "" : label).replace(/[…\.\s]+$/, "") || "ガイドを確認しています";
    box.append(h("span", "skcw-typing-label", txt));
    const dots = h("span", "skcw-thinking-dots");
    dots.setAttribute("aria-hidden", "true");
    dots.append(h("span", null, "."), h("span", null, "."), h("span", null, "."));
    box.append(dots);
    row.append(box);
    return row;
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
  // 常時表示の入力欄。ホーム・チャット（ボタン分岐）では下のフッターに、スレッドではスレッドのフッターに 1 つずつ置く
  function flowComposerMode() {
    if (CONTACT_ENTRY || state.flowsError) return "inquiry";
    if (state.tab === "chat" && state.chatMode === "thread" && state.thread && state.threadStatus === "open") return "thread";
    if (state.tab === "chat" && state.flow && state.flow.stage === "composer") return "inquiry";
    return "search";
  }
  // プレースホルダーは案A v2 のとおり常に同じ文。送信の意味は aria-label とガイドの文で伝える
  function composerPlaceholder() { return PLACEHOLDER; }
  function composerAria(kind) {
    if (kind === "thread") return "送信";
    const mode = flowComposerMode();
    if (mode === "inquiry") return "送信して相談を始める";
    if (mode === "thread") return "メッセージを送信";
    return "キーワードでガイドを検索";
  }
  function isTypingNow() {
    return !!(state.tab === "chat" && state.chatMode === "flow" && state.flow && state.flow.pending && state.flow.pending.kind === "typing");
  }
  // 本文を流しているあいだも ■ ストップ（押すと残りをすぐ全文表示して完了）
  function isStreamingNow() {
    return !!(state.tab === "chat" && state.chatMode === "flow" && currentStreamEntry());
  }
  function syncComposer() {
    const showFlow = state.tab === "home" || (state.tab === "chat" && state.chatMode === "flow");
    if (els.flowFoot) els.flowFoot.hidden = !showFlow;
    const typing = isTypingNow() || isStreamingNow();
    [els.flowComposer, els.threadForm].forEach((form) => {
      if (!form || !form._ta) return;
      const kind = form._kind === "thread" ? "thread" : "flow";
      const ta = form._ta;
      if (ta.value !== state.draft) { ta.value = state.draft; if (form._autosize) form._autosize(); }
      ta.disabled = state.busy;
      const ph = composerPlaceholder(kind);
      if (ta.placeholder !== ph) ta.placeholder = ph;
      const stop = typing && kind === "flow";
      const aria = stop ? "停止" : composerAria(kind);
      if (form._send.getAttribute("aria-label") !== aria) form._send.setAttribute("aria-label", aria);
      form._send.classList.toggle("is-stop", stop);
      const ic = form._send.querySelector(".msr");
      if (ic) {
        const want = stop ? "stop" : "arrow_upward";
        if (ic.textContent !== want) ic.textContent = want;
        ic.classList.toggle("msr--fill", stop);
      }
      form._send.disabled = stop ? false : (state.busy || !ta.value.trim());
      if (form._count) form._count.textContent = ta.value.length + "/" + MAX_MESSAGE;
    });
  }
  function redrawComposer() {
    // 送信中だけ、入力欄とボタンの状態を変える（画面全体は作り直さない）
    syncComposer();
  }
  function focusThreadInput() {
    const form = (state.tab === "chat" && state.chatMode === "thread") ? els.threadForm : els.flowComposer;
    const ta = form && form._ta;
    if (!ta) return;
    requestAnimationFrame(() => { try { ta.focus({ preventScroll: true }); } catch (e) { /* 何もしない */ } });
  }

  // 音声入力（ブラウザが SpeechRecognition に対応しているときだけマイクを出す。非対応ならボタンを置かない）
  let activeVoice = null;
  function buildMicButton(ta) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return null;
    const btn = h("button", "skcw-mic");
    btn.type = "button";
    btn.setAttribute("aria-label", "音声で入力");
    btn.append(msr("mic"));
    btn.addEventListener("click", () => {
      try {
        if (activeVoice && activeVoice.btn === btn) { activeVoice.rec.stop(); return; }
        if (activeVoice) { try { activeVoice.rec.stop(); } catch (e) { /* 何もしない */ } }
        const rec = new SR();
        const lang = document.documentElement.getAttribute("lang") || "ja";
        rec.lang = lang === "ja" ? "ja-JP" : (navigator.language || "ja-JP");
        rec.interimResults = true;
        rec.continuous = false;
        const base = ta.value;
        activeVoice = { rec, btn };
        btn.classList.add("is-listening");
        btn.setAttribute("aria-label", "音声入力を止める");
        let finalText = "";
        rec.onresult = (ev) => {
          let interim = "";
          for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
            const r = ev.results[i];
            if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript;
          }
          ta.value = (base + finalText + interim).slice(0, MAX_MESSAGE);
          state.draft = ta.value;
          ta.dispatchEvent(new Event("input", { bubbles: true }));
        };
        rec.onend = rec.onerror = () => {
          if (activeVoice && activeVoice.btn === btn) activeVoice = null;
          btn.classList.remove("is-listening");
          btn.setAttribute("aria-label", "音声で入力");
        };
        rec.start();
      } catch (e) {
        btn.classList.remove("is-listening");
        if (activeVoice && activeVoice.btn === btn) activeVoice = null;
      }
    });
    return btn;
  }

  function buildComposerForm(kind) {
    const form = h("form", "skcw-compose");
    form.setAttribute("data-skcw-chat-form", "");
    form.setAttribute("data-skcw-compose-kind", kind);
    form._kind = kind;
    const card = h("div", "skcw-composer-card");
    const ta = h("textarea", "skcw-input");
    ta.rows = 1;
    ta.maxLength = MAX_MESSAGE;
    ta.value = state.draft;
    ta.placeholder = composerPlaceholder(kind);
    ta.setAttribute("aria-label", kind === "thread" ? "メッセージ" : "メッセージまたはキーワード");
    ta.disabled = state.busy;
    const row = h("div", "skcw-composer-row");
    const count = h("span", "skcw-count", state.draft.length + "/" + MAX_MESSAGE);
    const tools = h("div", "skcw-composer-tools");
    const mic = buildMicButton(ta);
    if (mic) tools.append(mic);
    const send = h("button", "skcw-send");
    send.type = "submit";
    send.setAttribute("aria-label", composerAria(kind));
    send.disabled = state.busy || !state.draft.trim();
    send.append(msr("arrow_upward"));
    tools.append(send);
    row.append(count, tools);
    card.append(ta, row);
    form.append(card);
    const autosize = () => {
      ta.style.height = "auto";
      const hgt = Math.min(ta.scrollHeight || 0, 120);
      if (hgt) ta.style.height = Math.max(kind === "thread" ? 28 : 40, hgt) + "px";
    };
    const sync = () => { count.textContent = ta.value.length + "/" + MAX_MESSAGE; send.disabled = state.busy || !ta.value.trim(); autosize(); };
    ta.addEventListener("input", () => { state.draft = ta.value; sync(); syncComposer(); });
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
      // 考え中の ■ ストップ: 検索を止めて前の状態に戻す
      if (send.classList.contains("is-stop")) { stopFlowTyping(); return; }
      const text = ta.value.trim();
      if (!text || state.busy) return;
      if (kind === "thread") sendMessage(text); else flowSubmit(text);
    });
    form._ta = ta; form._send = send; form._count = count; form._autosize = autosize;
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
  // ヘッダーのさりげない状態表示（ガイド案内中 / 確認中… / 返信待ち / サポートから返信あり / 解決済み）
  function computeHeaderStatus() {
    if (state.tab === "chat" && state.chatMode === "thread" && state.thread) {
      if (state.threadStatus === "done") return { kind: "done", label: "解決済み" };
      if (state.busy) return { kind: "waiting", label: "送信中…" };
      const last = state.messages[state.messages.length - 1];
      if (last && last.role === "user") return { kind: "waiting", label: "返信待ち" };
      if (last && last.role === "admin") return { kind: "replied", label: "サポートから返信あり" };
      return { kind: "guide", label: "お問い合わせ窓口" };
    }
    if (state.tab === "chat" && state.flow && state.flow.pending && state.flow.pending.kind === "typing") {
      return { kind: "waiting", label: "確認中…" };
    }
    return { kind: "guide", label: "ガイド案内中" };
  }
  function updateHeaderStatus() {
    if (!els.status) return;
    const info = computeHeaderStatus();
    els.status.className = "skcw-head-status is-" + info.kind;
    const lab = els.status.querySelector(".skcw-status-label");
    if (lab) lab.textContent = info.label;
  }
  function updateBadges() { updateTabs(); updateLauncher(); updateHeaderStatus(); }

  function render() {
    if (!els.body) return;
    if (els.root) els.root.classList.toggle("is-home", state.tab === "home");
    if (state.tab === "home") renderHome();
    else if (state.tab === "settings") renderSettings();
    else renderChatTab();
    updateBadges();
  }

  // ---------- ホーム（初期画面）: 大きな紺見出し＋白丸ピル3件＋↻ 他の質問を表示 ----------
  function homeQuickList() {
    const qk = visibleQuick();
    const byId = {};
    qk.forEach((q) => { if (q && q.id) byId[q.id] = q; });
    const out = [];
    HOME_PILL_ORDER.forEach((id) => { if (byId[id]) { out.push(byId[id]); delete byId[id]; } });
    qk.forEach((q) => { if (q && q.id && byId[q.id]) { out.push(q); delete byId[q.id]; } });
    return out;
  }
  function pillText(q) { return (q && q.id && PILL_TEXT[q.id]) || (q && q.label) || ""; }

  function renderHome() {
    const wrap = h("div", "skcw-home");
    const inner = h("div", "skcw-home-inner");
    const hero = h("h1", "skcw-hero");
    hero.append(document.createTextNode("SK Hub Support が"), h("br"), document.createTextNode("お困りのことを"), h("br"), document.createTextNode("お手伝いします。"));
    inner.append(hero);

    const qwrap = h("div", "skcw-q-wrap");
    if (!state.flows && !state.flowsError) {
      qwrap.append(h("p", "skcw-loading", "読み込み中…"));
      ensureFlows().then((d) => { if (d && state.open && state.tab === "home") renderHome(); });
    } else if (state.flowsError) {
      // 分岐を読み込めなくても、下の入力欄からそのままサポートへ問い合わせられる（詰み防止）
      qwrap.append(h("p", "skcw-home-note", "ガイドの案内を読み込めませんでした。下の入力欄から、そのままサポートにお問い合わせいただけます。"));
    } else {
      const list = homeQuickList();
      const sets = [];
      for (let i = 0; i < list.length; i += 3) sets.push(list.slice(i, i + 3));
      if (sets.length) {
        const idx = ((state.homeSet % sets.length) + sets.length) % sets.length;
        const set = h("div", "skcw-q-set");
        sets[idx].forEach((q) => {
          const text = pillText(q);
          const b = h("button", "skcw-q-pill");
          b.type = "button";
          b.setAttribute("data-skcw-quick", q.id || "");
          b.append(msr(q.icon || "help"), h("span", null, text));
          b.addEventListener("click", () => { flowSubmit(text); });
          set.append(b);
        });
        qwrap.append(set);
      }
      // 「↻ 他の質問を表示」と同じ行（せまい幅では折り返し）に、控えめな文字リンク「選択肢から探す ›」を 1 つ置く。
      // 押すと ☰ ドロワーの「ガイドを一覧で探す」と同じボタン分岐（9 カテゴリ）へ進む。
      const links = h("div", "skcw-home-links");
      if (sets.length > 1) {
        const more = h("button", "skcw-more-q");
        more.type = "button";
        more.setAttribute("data-skcw-more", "");
        more.append(msr("refresh"), document.createTextNode("他の質問を表示"));
        more.addEventListener("click", () => {
          state.homeSet = (state.homeSet + 1) % sets.length;
          renderHome();
        });
        links.append(more);
      }
      const browse = h("button", "skcw-home-browse");
      browse.type = "button";
      browse.setAttribute("data-skcw-browse", "");
      browse.append(document.createTextNode("選択肢から探す"), msr("chevron_right"));
      browse.addEventListener("click", goGuideList);
      links.append(browse);
      qwrap.append(links);
    }
    inner.append(qwrap);
    wrap.append(inner);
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

  function flowBubbleRow(b, opts) {
    // opts: { cont（同じ人の連続吹き出しの 2 つ目以降）, sameNext（次も同じ人）, isNew, index, streaming }
    const isUser = b.who === "user";
    const cls = ["skcw-msgrow", "skcw-msgrow--" + (isUser ? "user" : "bot")];
    if (opts.cont) cls.push(isUser ? "skcw-msgrow--usercont" : "skcw-msgrow--cont");
    if (opts.isNew) cls.push("skcw-msgrow--new");
    const row = h("div", cls.join(" "));
    if (opts.isNew) row.style.setProperty("--d", Math.min(opts.index || 0, 6) * 40 + "ms");
    const col = h("div", "skcw-flow-col");
    if (!isUser && !opts.cont && b.label) {
      // 案A v2 の枠なし応答: 左に SK キューブ＋ラベル（ガイドの提案）、その下に本文
      const head = h("div", "skcw-bot-head");
      head.append(logoAvatar(), h("span", "skcw-bot-label", b.label));
      col.append(head);
    } else if (!isUser && !opts.cont) {
      row.append(logoAvatar());
    }
    const bubble = h("div", "skcw-bubble skcw-bubble--" + (isUser ? "user" : "bot"));
    if (opts.streaming) {
      // 本文を流している途中: そこまで流れた分だけを出す（再描画しても続きから）
      b._el = bubble;
      bubble.classList.add("skcw-bubble--streaming");
      bubble.setAttribute("data-skcw-streaming", "");
      bubble.textContent = streamChars(b).slice(0, b._shown || 0).join("");
    } else if (!isUser && b._stream && !b._streamDone) {
      // 流し終わっていない古い応答は（通常は起きない）全文で確定して出す
      b._streamDone = true;
      b._shown = streamChars(b).length;
      bubble.textContent = b.text;
    } else {
      bubble.textContent = b.text;
    }
    if (!isUser) b._el = bubble;
    col.append(bubble);
    if (!opts.sameNext && b.at) col.append(h("span", "skcw-flow-meta", fmtClock(b.at)));
    row.append(col);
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

    if (kind === "typing") {
      pend.append(typingRow(f.pending.label || "確認しています…"));
      return;
    }

    // 選択肢リスト。チップは上から順に少しずつ遅らせて出す（--i は CSS の animation-delay に使う）
    const addChoice = (list, icon, label, onClick) => {
      const b = choiceButton(icon, label, onClick);
      b.style.setProperty("--i", String(list.childElementCount));
      list.append(b);
    };

    if (kind === "categories") {
      if (state.thread && state.threadStatus === "open" && !isViewingThread()) pend.append(miniResume());
      // /contact/（廃止案内ページ）から開かれたときは、本人がわざわざ来たので詰まないよう、そのままサポートへ進める
      if (CONTACT_ENTRY) {
        const cc = h("div", "skcw-col");
        cc.append(noteEl("お問い合わせページから開きました。そのままサポートに問い合わせできます。"));
        const direct = chatActionBtn("このままサポートに問い合わせる", true);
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
          col.append(retry, chatActionBtn("このままサポートに問い合わせる", true));
          pend.append(col);
        } else {
          pend.append(typingRow("ガイドを準備しています…"));
          ensureFlows().then((d) => { if (d && state.open && state.tab === "chat" && state.chatMode === "flow") renderChatTab(); });
        }
        return;
      }
      const list = h("div", "skcw-list");
      visibleCategories().forEach((cat) => addChoice(list, cat.icon, cat.label, () => flowPickCategory(cat)));
      pend.append(list);
      return;
    }

    if (kind === "groups") {
      const list = h("div", "skcw-list");
      visibleGroups(f.cat).forEach((g) => addChoice(list, g.icon || "apps", g.label, () => flowPickGroup(g)));
      pend.append(list);
      if (f.history.length) pend.append(backChip());
      return;
    }

    if (kind === "items") {
      const items = visibleItems(f.grp ? f.grp.items : f.cat.items, f.grp, f.cat);
      const list = h("div", "skcw-list");
      items.forEach((it) => addChoice(list, "help", it.label, () => flowPickItem(it)));
      pend.append(list);
      if (f.history.length) pend.append(backChip());
      return;
    }

    if (kind === "articles") {
      if (!state.articles) {
        if (state.articlesFailed) { buildFallback(pend, f); return; }
        pend.append(typingRow("記事を探しています…"));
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
      const steps = itemSteps(it);
      if (steps.length) pend.append(stepsCard(steps));
      if (!found.length) { buildFallback(pend, f, true); return; }
      const cards = h("div", "skcw-cards");
      found.forEach((a, i) => cards.append(articleCard(a, i)));
      pend.append(cards);
      if (missing) pend.append(h("p", "skcw-small", "ほかの記事は、いまは見つかりませんでした。"));
      // 案A v2 の応答下の操作列: コピー／👍（解決した）／👎（まだ解決しない）／ブックマーク＋サポートに問い合わせる ›
      const aCopy = [it.label || (f.route.length ? f.route[f.route.length - 1] : "ガイド")];
      steps.forEach((s, i) => aCopy.push((i + 1) + ". " + s));
      found.forEach((a) => aCopy.push("・" + (a.title || a.id)));
      pend.append(msgActionsRow({ copy: aCopy.join("\n"), key: "it:" + ((it && it.id) || f.route.join("|")), title: it.label || "" }));
      if (f.history.length) pend.append(backChip());
      return;
    }

    if (kind === "search") {
      const sr = f.search || { query: "", hits: [], items: [], fallback: true };
      if (sr.fallback) {
        // ヒットなし: 即問い合わせにはせず、9カテゴリのボタンと控えめな問い合わせ導線を出す
        const list = h("div", "skcw-list");
        visibleCategories().forEach((cat) => addChoice(list, cat.icon, cat.label, () => flowPickCategory(cat)));
        pend.append(list);
        const askRow = h("div", "skcw-ask-row");
        askRow.append(askSupportLink(true));
        pend.append(askRow);
        if (f.history.length) pend.append(backChip());
        return;
      }
      // 最上位ガイドの即答ステップを、本文のすぐ下にカードとして出す
      const lead = Array.isArray(sr.items) && sr.items.length ? findFlowEntry(sr.items[0].catId, sr.items[0].grpId, sr.items[0].itemId) : null;
      const leadSteps = lead ? itemSteps(lead.item) : [];
      if (leadSteps.length) pend.append(stepsCard(leadSteps));
      // 関連するガイド・記事の候補カード（最大5件）: ガイド（押すと即答ステップ＋記事）→ 記事ページ
      const list = h("div", "skcw-suggest-list");
      list.setAttribute("data-skcw-suggest", "");
      let n = 0;
      const sCopy = [sr.message || ("「" + (sr.query || "") + "」に関連するガイド")];
      leadSteps.forEach((s, i) => sCopy.push((i + 1) + ". " + s));
      (Array.isArray(sr.items) ? sr.items : []).forEach((it) => {
        if (n >= 5) return;
        const cat = findCategory(it.catId);
        const b = h("button", "skcw-suggest-item");
        b.type = "button";
        b.setAttribute("data-skcw-jump", it.itemId || "");
        b.style.setProperty("--i", String(n));
        const tx = h("span", "skcw-suggest-tx");
        tx.append(h("span", "skcw-suggest-label", it.label));
        tx.append(h("small", null, cat ? cat.label : "ガイド"));
        const chev = msr("chevron_right");
        chev.classList.add("skcw-suggest-chev");
        b.append(msr(cat && cat.icon ? cat.icon : "menu_book"), tx, chev);
        b.addEventListener("click", () => flowJumpToItem(it));
        list.append(b);
        sCopy.push("・" + it.label + (cat ? "（" + cat.label + "）" : ""));
        n += 1;
      });
      (sr.hits || []).forEach((id) => {
        if (n >= 5) return;
        const a = state.articles && state.articles.get(id);
        if (!a) return;
        const link = h("a", "skcw-suggest-item");
        link.href = new URL("?a=" + encodeURIComponent(a.id), BASE).toString();
        link.target = "_blank";
        link.rel = "noopener";
        link.setAttribute("data-skcw-article", a.id);
        link.style.setProperty("--i", String(n));
        const tx = h("span", "skcw-suggest-tx");
        tx.append(h("span", "skcw-suggest-label", a.title || a.id));
        tx.append(h("small", null, a.category || "サポート記事"));
        const chev = msr("chevron_right");
        chev.classList.add("skcw-suggest-chev");
        link.append(msr("description"), tx, chev);
        list.append(link);
        sCopy.push("・" + (a.title || a.id) + (a.category ? "（" + a.category + "）" : ""));
        n += 1;
      });
      if (n) {
        pend.append(h("p", "skcw-small skcw-suggest-cap", "関連するガイド・記事"));
        pend.append(list);
      } else {
        pend.append(noteEl("いま記事を読み込めませんでした。下のボタンからサポートに問い合わせるか、戻って別の言葉で探してください。"));
      }
      pend.append(msgActionsRow({ copy: sCopy.join("\n"), key: "q:" + (sr.query || ""), title: sr.query || "" }));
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
      pend.append(h("p", "skcw-small", "それでも解決しない場合は、サポートに問い合わせできます。"));
      const col = h("div", "skcw-col");
      if (state.thread && state.threadStatus === "open") {
        const resume = h("button", "skcw-btn skcw-btn--primary");
        resume.type = "button";
        resume.append(msr("chat_bubble"), document.createTextNode("進行中のチャットに戻る"));
        resume.addEventListener("click", () => { state.chatMode = "thread"; enterThread(); });
        col.append(resume);
      } else {
        const chat = chatActionBtn("サポートに問い合わせる", true);
        chat.setAttribute("data-skcw-contact", "");
        col.append(chat);
      }
      pend.append(col);
      pend.append(h("p", "skcw-small", "サポート担当者が確認して返信します。返事はこの画面に届きます。"));
      if (f.history.length) pend.append(backChip());
      return;
    }

    if (kind === "composer") {
      if (f.route.length) pend.append(h("p", "skcw-picked", "選んだ内容: " + f.route.join(" › ")));
      if (state.busy) pend.append(typingRow("送信しています…"));
      pend.append(noteEl("下の入力欄にお問い合わせ内容を書いて、送信してください。"));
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
      close.addEventListener("click", closePanel);
      row.append(home, close);
      pend.append(row);
      return;
    }
  }

  function buildFallback(pend, f, stepsShown) {
    pend.append(noteEl("いま記事を読み込めませんでした。下のボタンから、ほかの方法でも探せます。"));
    const steps = stepsShown ? [] : itemSteps(f.item || {});
    if (steps.length) pend.append(stepsCard(steps));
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
      const chat = h("button", "skcw-btn skcw-btn--primary", "サポートに問い合わせる");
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
    const streamEntry = currentStreamEntry();
    let prevWho = "";
    let lastBotEl = null;
    let newIdx = 0;
    f.log.forEach((b, i) => {
      const cont = b.who !== "bot" && prevWho === b.who;
      const sameNext = i < f.log.length - 1 && f.log[i + 1].who === b.who;
      const isNew = !b._seen;
      const row = flowBubbleRow(b, { cont, sameNext, isNew, index: newIdx, streaming: b === streamEntry });
      if (isNew) { b._seen = true; newIdx += 1; }
      if (b.who !== "user") lastBotEl = row;
      log.append(row);
      prevWho = b.who;
    });
    const pend = h("div", "skcw-pending");
    pend.setAttribute("data-skcw-pending", "");
    buildPending(pend, f);
    if (f.pending && f.pending.kind === "typing" && pend.firstElementChild) lastBotEl = pend.firstElementChild;
    // 本文を流しているあいだは、下に続く即答ステップ・カード・操作アイコン列を隠しておく（流れ終わったらふわっと出す）
    if (streamEntry && !prefersReduced()) pend.classList.add("skcw-pending--waiting");
    wrap.append(log, pend);
    setBody(wrap);
    if (streamEntry) ensureStream(streamEntry);
    // 画面に収まらないときだけ、直近の Bot の吹き出し（考え中ならその行）を上にそろえる（質問と選択肢が見えるように）
    if (lastBotEl) {
      requestAnimationFrame(() => {
        try {
          if (els.body.scrollHeight <= els.body.clientHeight + 4) return; // 全部見えているときはスクロールしない
          const br = els.body.getBoundingClientRect();
          const er = lastBotEl.getBoundingClientRect();
          const delta = er.top - br.top - 12;
          if (delta > 0) els.body.scrollTop += delta;
        } catch (e) { /* 何もしない */ }
      });
    }
  }

  // ---------- チャットタブ: 会話（スレッド） ----------
  // 新規のお問い合わせ（スレッド作成）の直後に 1 回だけ出す受付メッセージ。D1 には保存しない画面だけの確認応答。
  // 文言・対応可能時間は chat-flows.json の inquiryNotice にまとめてあり、そこを 1 か所編集すれば変わる。
  const THREAD_ACK_TEXT = "お問い合わせありがとうございます。内容を確認のうえ、順次ご返信いたします。";
  function inquiryNotice() {
    const n = state.flows && state.flows.inquiryNotice;
    const out = { lead: THREAD_ACK_TEXT, guideTitle: "", guide: [], hoursTitle: "", hours: "" };
    if (!n || typeof n !== "object") return out;
    if (typeof n.lead === "string" && n.lead.trim()) out.lead = n.lead.trim();
    if (typeof n.guideTitle === "string") out.guideTitle = n.guideTitle.trim();
    if (Array.isArray(n.guide)) out.guide = n.guide.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim());
    if (typeof n.hoursTitle === "string") out.hoursTitle = n.hoursTitle.trim();
    if (typeof n.hours === "string") out.hours = n.hours.trim();
    return out;
  }

  function dayDivider(ms) {
    const d = h("div", "skcw-day");
    d.append(h("span", null, fmtDay(ms)));
    return d;
  }
  function awaitRow() {
    const row = h("div", "skcw-await");
    row.setAttribute("data-skcw-await", "");
    const dots = h("span", "skcw-dots skcw-dots--sm");
    dots.setAttribute("aria-hidden", "true");
    dots.append(h("i", "skcw-dot"), h("i", "skcw-dot"), h("i", "skcw-dot"));
    row.append(dots, h("span", null, "サポートからの返信を待っています"));
    return row;
  }
  function ackRow(at) {
    const n = inquiryNotice();
    const item = h("div", "skcw-msg skcw-msg--admin skcw-msg--ack skcw-msg--new");
    item.style.setProperty("--d", "60ms");
    item.setAttribute("data-skcw-ack", "");
    item.append(logoAvatar());
    const col = h("div", "skcw-msg-col");
    const body = h("div", "skcw-msg-body skcw-ack-body");
    body.append(h("p", "skcw-ack-lead", n.lead));
    // お問い合わせについてのご案内＋対応可能時間（inquiryNotice に記載があるときだけ）
    if (n.guide.length || n.hours) {
      if (n.guide.length) {
        body.append(h("p", "skcw-ack-title", n.guideTitle || "ご案内"));
        const ul = h("ul", "skcw-ack-list");
        n.guide.forEach((g) => ul.append(h("li", null, g)));
        body.append(ul);
      }
      if (n.hours) {
        body.append(h("p", "skcw-ack-title", n.hoursTitle || "対応可能時間"));
        body.append(h("p", "skcw-ack-hours", n.hours));
      }
    }
    col.append(body);
    const meta = h("div", "skcw-msg-meta");
    meta.append(h("span", "skcw-msg-who", "自動応答"), h("span", "skcw-msg-time", fmtClock(at)));
    col.append(meta);
    item.append(col);
    return item;
  }
  function msgRow(m, o) {
    // o: { admin, cont, sameNext, isNew, index, status }
    const cls = "skcw-msg " + (o.admin ? "skcw-msg--admin" : "skcw-msg--user")
      + (o.cont ? " skcw-msg--cont" : "") + (o.isNew ? " skcw-msg--new" : "");
    const item = h("div", cls);
    if (o.isNew) item.style.setProperty("--d", Math.min(o.index || 0, 6) * 45 + "ms");
    if (o.admin && !o.cont) item.append(logoAvatar());
    const col = h("div", "skcw-msg-col");
    col.append(h("p", "skcw-msg-body", m.body));
    if (!o.sameNext) {
      const meta = h("div", "skcw-msg-meta");
      if (o.admin) meta.append(h("span", "skcw-msg-who", "サポート"));
      const t = m.created_at != null ? m.created_at : m.createdAt;
      if (t) meta.append(h("span", "skcw-msg-time", fmtClock(t)));
      if (!o.admin && o.status) meta.append(h("span", "skcw-msg-status", o.status));
      col.append(meta);
    }
    item.append(col);
    return item;
  }

  function buildMessages(list) {
    list.replaceChildren();
    const msgs = state.messages;
    if (!msgs.length && !state.pendingMsg) {
      list.append(h("p", "skcw-loading", "まだメッセージがありません。"));
      return;
    }
    const ackOn = !!(state.thread && state.thread.ack);
    let ackPlaced = !ackOn;
    let prevDay = null;
    let newIdx = 0;
    msgs.forEach((m, i) => {
      const admin = m.role === "admin";
      const dk = dayKey(m.created_at);
      if (dk && dk !== prevDay) {
        list.append(dayDivider(m.created_at));
        prevDay = dk;
      }
      const prev = msgs[i - 1]; const next = msgs[i + 1];
      const samePrevDay = prev && dayKey(prev.created_at) === dk;
      const sameNextDay = next && dayKey(next.created_at) === dk;
      const cont = !!(prev && prev.role === m.role && samePrevDay);
      const sameNext = !!(next && next.role === m.role && sameNextDay);
      const key = m.id || (m.created_at + ":" + m.body);
      const isNew = !state.seenMsgIds.has(key);
      if (isNew) { state.seenMsgIds.add(key); newIdx += 1; }
      const isLast = i === msgs.length - 1 && !state.pendingMsg;
      list.append(msgRow(m, {
        admin, cont, sameNext, isNew, index: newIdx - 1,
        status: (!admin && isLast) ? "送信済み" : "",
      }));
      // 新規スレッドの受付メッセージ（初回のお問い合わせのすぐ後に 1 回だけ・通常表示）
      // 出現アニメーションは新規スレッド作成時の 1 回だけ。リロード・再開時はスレッドに残した ackSeen を見て動かさない
      if (!ackPlaced && !admin) {
        const th = state.thread;
        const ackKey = "__ack__:" + (th && th.id || "");
        const ackNew = !!(th && !th.ackSeen) && !state.seenMsgIds.has(ackKey);
        if (ackNew) {
          state.seenMsgIds.add(ackKey);
          try { th.ackSeen = true; if (state.threadStatus !== "done") saveThread(th); } catch (e) { /* 何もしない */ }
        }
        const ack = ackRow((th && th.ackAt) || m.created_at);
        if (!ackNew) ack.classList.remove("skcw-msg--new");
        list.append(ack);
        ackPlaced = true;
      }
    });
    if (state.pendingMsg) {
      const pm = state.pendingMsg;
      list.append(msgRow({ body: pm.body, created_at: pm.at }, { admin: false, cont: false, sameNext: false, isNew: true, index: newIdx, status: "送信中…" }));
    } else {
      const last = msgs[msgs.length - 1];
      if (state.threadStatus !== "done" && last && last.role === "user") list.append(awaitRow());
    }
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
    updateHeaderStatus();
  }

  function renderThreadView() {
    const th = state.thread;
    els.threadForm = null;
    const wrap = h("div", "skcw-thread");

    const bar = h("div", "skcw-thread-bar");
    const listBtn = h("button", "skcw-listbtn");
    listBtn.type = "button";
    listBtn.setAttribute("data-skcw-tolist", "");
    listBtn.append(msr("arrow_back"), document.createTextNode("一覧・新しく始める"));
    listBtn.addEventListener("click", openFlowFromThread);
    bar.append(listBtn);

    const mid = h("div", "skcw-thread-mid");
    const sc = h("div", "skcw-thread-scroll");
    if (state.chatLoading) {
      sc.append(typingRow("チャットを読み込んでいます…"));
    } else {
      if (Array.isArray(th.route) && th.route.length) {
        sc.append(h("div", "skcw-route", "選んだ内容: " + th.route.join(" › ")));
      }
      sc.append(h("p", "skcw-sys", state.threadStatus === "done"
        ? "この相談は解決済みになりました。ありがとうございました。"
        : "サポート担当者が確認して返信します。返事はこの画面に届きます。"));
      if (state.chatNotice) sc.append(noteEl(state.chatNotice));
      const list = h("div", "skcw-msgs");
      list.setAttribute("data-skcw-msgs", "");
      buildMessages(list);
      sc.append(list);
    }
    sc.addEventListener("scroll", onThreadScroll, { passive: true });
    const jump = h("button", "skcw-jump");
    jump.type = "button";
    jump.setAttribute("data-skcw-jump", "");
    jump.append(msr("arrow_downward"), document.createTextNode("新着メッセージ"));
    jump.addEventListener("click", () => { state.newBelow = false; jump.hidden = true; scrollThreadBottom(true); });
    jump.hidden = true;
    mid.append(sc, jump);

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
        els.threadForm = buildComposerForm("thread");
        foot.append(notice, els.threadForm);
      }
    }

    wrap.append(bar, mid, foot);
    els.body.classList.add("skcw-body--thread");
    els.threadScroll = sc;
    els.threadJump = jump;
    els.body.replaceChildren(wrap);
    els.body.scrollTop = 0;
    scrollThreadBottom();
    updateHeaderStatus();
    syncComposer();
  }

  // ---------- 設定（ドロワー・メニューの「設定」から） ----------
  function renderSettings() {
    const wrap = h("div", "skcw-settings");
    wrap.append(h("h3", "skcw-settings-title", "設定"));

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
        cancelFlowTimer(false);
        clearThread();
        state.thread = null; state.messages = []; state.messagesLoaded = false; state.threadStatus = "open";
        state.unread = 0; state.chatNotice = ""; state.chatError = ""; state.draft = "";
        resetThreadView();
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
      "・新しい返事の確認（7 秒ごと）は、この画面を開いている間だけ行います。\n" +
      "・キーワードから関連ガイドを提案します（AI による自動回答ではありません）。"));
    wrap.append(about);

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
  // 専用ページでは画面いっぱいのパネルが常に開いている（state.open = true）。
  function setOpen(open) {
    if (PAGE_MODE) {
      state.open = true;
      els.root.classList.add("is-open");
      els.panel.hidden = false;
      render();
      updatePolling();
      return;
    }
    state.open = open;
    els.root.classList.toggle("is-open", open);
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
    if (open) {
      els.panel.classList.remove("is-closing");
      els.panel.hidden = false;
      // 開くアニメーションを毎回やり直す
      if (!prefersReduced()) { els.panel.style.animation = "none"; void els.panel.offsetWidth; els.panel.style.animation = ""; }
      updateLauncher();
      updateTopBtn();
      if (state.tab === "chat" && state.chatMode === "thread" && state.thread) {
        enterThread();
        flashTabEnter();
      } else {
        render();
        flashTabEnter();
        if (!(state.tab === "chat" && state.chatMode === "thread")) refreshThreadInBackground();
      }
      if (state.tab === "chat" && state.chatMode === "flow" && !state.flows && !state.flowsError) {
        ensureFlows().then((d) => { if (d && state.open && state.tab === "chat" && state.chatMode === "flow") renderChatTab(); });
      }
      requestAnimationFrame(() => { try { const c = els.panel.querySelector("[data-skcw-close]"); if (c) c.focus({ preventScroll: true }); } catch (e) { /* 何もしない */ } });
      updatePolling();
    } else {
      cancelFlowTimer(true); // タイピング中なら待たずに確定（閉じたまま止まらないように）
      stopPolling();
      state.newBelow = false;
      closeWidgetMenu();
      updateLauncher();
      updateTopBtn();
      if (!els.panel.hidden) {
        if (prefersReduced()) {
          els.panel.hidden = true;
        } else {
          els.panel.classList.add("is-closing");
          closeTimer = setTimeout(() => {
            closeTimer = null;
            if (!state.open) { els.panel.hidden = true; els.panel.classList.remove("is-closing"); }
          }, 200);
        }
      }
    }
  }
  // パネルを閉じる（専用ページではホームに戻る）
  function closePanel() {
    if (PAGE_MODE) setTab("home");
    else setOpen(false);
  }
  // 専用ページの × は、会話中ならホームへ、ホームなら SK Hub Support のトップへ
  function goSupportTop() {
    try { window.location.href = new URL("./", BASE).toString(); } catch (e) { /* 何もしない */ }
  }
  function onHeaderClose() {
    if (els.root.classList.contains("drawer-open")) { closeDrawer(); return; }
    if (els.root.classList.contains("wmenu-open")) { closeWidgetMenu(); return; }
    if (PAGE_MODE) {
      if (state.tab !== "home") setTab("home");
      else goSupportTop();
      return;
    }
    setOpen(false);
  }

  // ---------- メニュー（専用ページの左ドロワー／ウィジェット内の白いシート） ----------
  function closeDrawer() {
    if (!els.root || !els.drawer) return;
    els.root.classList.remove("drawer-open");
    if (els.scrim) els.scrim.setAttribute("aria-hidden", "true");
  }
  function openDrawer() {
    if (!els.drawer) return;
    renderDrawer();
    els.root.classList.add("drawer-open");
    if (els.scrim) els.scrim.setAttribute("aria-hidden", "false");
  }
  function closeWidgetMenu() {
    if (!els.root) return;
    els.root.classList.remove("wmenu-open");
  }
  function openWidgetMenu() {
    if (!els.wmenu) return;
    renderWidgetMenu();
    els.root.classList.add("wmenu-open");
  }
  function closeMenus() { closeDrawer(); closeWidgetMenu(); }

  function goThreadFromMenu() {
    closeMenus();
    if (!state.thread) return;
    cancelFlowTimer(false);
    state.tab = "chat";
    state.chatMode = "thread";
    updateBadges();
    enterThread();
    flashTabEnter();
    updatePolling();
  }
  // ドロワー／メニューの「ガイドを一覧で探す」→ ボタン分岐の先頭（カテゴリの一覧）
  function goGuideList() {
    closeMenus();
    cancelFlowTimer(false);
    state.tab = "chat";
    state.chatMode = "flow";
    flowStartRoot();
    render();
    flashTabEnter();
    updatePolling();
  }
  function goSettingsFromMenu() {
    closeMenus();
    cancelFlowTimer(false);
    state.tab = "settings";
    render();
    flashTabEnter();
    updatePolling();
  }

  // メニューの中身（ドロワーとウィジェットのシートで共通）
  function menuNewButton(cls) {
    const b = h("button", cls);
    b.type = "button";
    b.setAttribute("data-skcw-new", "");
    b.append(msr("add_comment"), document.createTextNode("新しい相談"));
    b.addEventListener("click", openNewConsult);
    return b;
  }
  function menuResumeSection(labelCls, emptyCls) {
    const sec = h("div", "skcw-drawer-sec");
    sec.append(h("div", labelCls, "前回の相談"));
    const th = state.thread;
    if (th && state.threadStatus === "open") {
      const r = h("button", "skcw-drawer-resume");
      r.type = "button";
      r.setAttribute("data-skcw-resume", "");
      r.append(msr("chat_bubble"));
      const tx = h("span", "skcw-drawer-resume-tx");
      const preview = th.lastBody ? oneLine(th.lastBody) : "前回の相談の続きを開く";
      tx.append(h("b", null, preview.length > 42 ? preview.slice(0, 42) + "…" : preview));
      const when = fmtTime(th.lastAt || th.updatedAt || 0);
      tx.append(h("small", null, when + (th.lastRole === "admin" ? " ・ サポート返信あり" : "")));
      r.append(tx);
      if (state.unread > 0) r.append(h("span", "skcw-drawer-dot"));
      r.addEventListener("click", goThreadFromMenu);
      sec.append(r);
    } else {
      sec.append(h("p", emptyCls, "進行中の相談はありません。"));
    }
    return sec;
  }
  function menuGuideLink() {
    const b = h("button", "skcw-drawer-link");
    b.type = "button";
    b.setAttribute("data-skcw-guides", "");
    b.append(msr("menu_book"), document.createTextNode("ガイドを一覧で探す"));
    b.addEventListener("click", goGuideList);
    return b;
  }
  function menuSettingsLink() {
    const b = h("button", "skcw-drawer-link");
    b.type = "button";
    b.setAttribute("data-skcw-settings", "");
    b.append(msr("tune"), document.createTextNode("設定"));
    b.addEventListener("click", goSettingsFromMenu);
    return b;
  }

  function renderDrawer() {
    if (!els.drawer) return;
    const frag = document.createDocumentFragment();
    const head = h("div", "skcw-drawer-head");
    const logo = h("img");
    logo.src = LOGO_SRC; logo.alt = ""; logo.width = 28; logo.height = 28;
    const names = h("div");
    names.append(h("b", null, "SK Hub Support"), h("small", null, "メニュー"));
    const cls = h("button", "skcw-iconbtn skcw-drawer-close");
    cls.type = "button";
    cls.setAttribute("aria-label", "閉じる");
    cls.append(msr("close"));
    cls.addEventListener("click", closeDrawer);
    head.append(logo, names, cls);
    frag.append(head);
    frag.append(menuNewButton("skcw-drawer-new"));
    frag.append(menuResumeSection("skcw-drawer-label", "skcw-drawer-empty"));
    const foot = h("div", "skcw-drawer-foot");
    foot.append(menuGuideLink(), menuSettingsLink());
    frag.append(foot);
    els.drawer.replaceChildren(frag);
  }

  function renderWidgetMenu() {
    if (!els.wmenu) return;
    const frag = document.createDocumentFragment();
    const head = h("div", "skcw-wmenu-head");
    const logo = h("img");
    logo.src = LOGO_SRC; logo.alt = ""; logo.width = 24; logo.height = 24;
    head.append(logo, h("b", null, "メニュー"));
    const cls = h("button", "skcw-iconbtn");
    cls.type = "button";
    cls.setAttribute("aria-label", "閉じる");
    cls.append(msr("close"));
    cls.addEventListener("click", closeWidgetMenu);
    head.append(cls);
    frag.append(head);
    frag.append(menuNewButton("skcw-drawer-new"));
    frag.append(menuResumeSection("skcw-drawer-label", "skcw-drawer-empty"));
    const foot = h("div", "skcw-wmenu-foot");
    foot.append(menuGuideLink(), menuSettingsLink());
    frag.append(foot);
    els.wmenu.replaceChildren(frag);
  }

  function build() {
    const root = h("div", "skcw" + (PAGE_MODE ? " skcw--page" : ""));
    root.setAttribute("data-skcw", "");
    let topBtn = null, launcher = null, scrim = null, drawer = null, wmenu = null;

    if (!PAGE_MODE) {
      // ↑ ページの先頭へ戻る（3 ボタンの統一ドックの左端。スクロール > 240px でスッと出る）
      topBtn = h("button", "skcw-top");
      topBtn.type = "button";
      topBtn.setAttribute("aria-label", "ページの先頭へ戻る");
      topBtn.setAttribute("aria-hidden", "true");
      topBtn.tabIndex = -1;
      topBtn.append(svgIcon("M4 12l1.41 1.41L11 7.83V20h2V7.83l5.58 5.59L20 12l-8-8-8 8z"));
      topBtn.addEventListener("click", scrollToTop);
      launcher = h("button", "skcw-launcher");
      launcher.type = "button";
      launcher.setAttribute("aria-label", "サポートチャットを開く");
      launcher.setAttribute("aria-expanded", "false");
      launcher.setAttribute("aria-controls", "skcw-panel");
      launcher.append(msr("chat_bubble"));
      const badge = h("span", "skcw-launcher-badge");
      badge.hidden = true;
      launcher.append(badge);
      launcher.addEventListener("click", () => setOpen(!state.open));
    }

    const panel = h("section", "skcw-panel");
    panel.id = "skcw-panel";
    panel.setAttribute("role", PAGE_MODE ? "main" : "dialog");
    panel.setAttribute("aria-label", "SK Hub Support サポートチャット");
    panel.hidden = !PAGE_MODE;

    const head = h("header", "skcw-head");
    const menuBtn = h("button", "skcw-iconbtn skcw-menu-btn");
    menuBtn.type = "button";
    menuBtn.setAttribute("aria-label", "メニュー");
    menuBtn.append(msr("menu"));
    menuBtn.addEventListener("click", () => {
      if (PAGE_MODE) { if (els.root.classList.contains("drawer-open")) closeDrawer(); else openDrawer(); }
      else { if (els.root.classList.contains("wmenu-open")) closeWidgetMenu(); else openWidgetMenu(); }
    });
    const closeBtn = h("button", "skcw-iconbtn skcw-close-btn");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "閉じる");
    closeBtn.setAttribute("data-skcw-close", "");
    closeBtn.append(msr("close"));
    closeBtn.addEventListener("click", onHeaderClose);
    if (PAGE_MODE) {
      head.append(menuBtn, h("div", "skcw-page-title", "SK Hub Support"), closeBtn);
    } else {
      const tools = h("div", "skcw-head-tools");
      const expand = h("a", "skcw-iconbtn skcw-expand");
      expand.href = CHAT_PAGE_URL;
      expand.setAttribute("aria-label", "専用ページで開く");
      expand.append(msr("open_in_new"));
      tools.append(expand, closeBtn);
      head.append(menuBtn, tools);
    }

    const body = h("div", "skcw-body");
    body.setAttribute("data-skcw-body", "");
    // 常時表示の入力欄（ホーム・チャットのボタン分岐で表示。スレッド中はスレッド側の入力欄を出す）
    const flowFoot = h("div", "skcw-flow-foot");
    flowFoot.setAttribute("data-skcw-flow-foot", "");
    flowFoot.hidden = true;
    const flowComposer = buildComposerForm("flow");
    flowFoot.append(flowComposer);
    const termsLink = () => {
      const a = h("a", null, "利用規約");
      a.href = TERMS_URL; a.target = "_blank"; a.rel = "noopener";
      return a;
    };
    const privacyLink = () => {
      const a = h("a", null, "プライバシーポリシー");
      a.href = PRIVACY_URL; a.target = "_blank"; a.rel = "noopener";
      return a;
    };
    if (PAGE_MODE) {
      const note = h("p", "skcw-composer-note");
      note.append(document.createTextNode("キーワードから関連ガイドを提案します。"), h("br"), document.createTextNode("重要な情報は各ガイドでもご確認ください。"));
      const links = h("p", "skcw-composer-links");
      links.append(termsLink(), h("span", "sep", "｜"), privacyLink());
      flowFoot.append(note, links);
    } else {
      const note = h("p", "skcw-w-note");
      note.append(document.createTextNode("キーワードから関連ガイドを提案します。"), h("span", "sep", "｜"), termsLink(), h("span", "sep", "｜"), privacyLink());
      flowFoot.append(note);
    }
    panel.append(head, body, flowFoot);

    if (PAGE_MODE) {
      scrim = h("div", "skcw-scrim");
      scrim.setAttribute("aria-hidden", "true");
      scrim.addEventListener("click", closeDrawer);
      drawer = h("aside", "skcw-drawer");
      drawer.setAttribute("aria-label", "サポートメニュー");
      root.append(panel, scrim, drawer);
      els.scrim = scrim;
      els.drawer = drawer;
    } else {
      // ウィジェット内 ☰ メニュー（パネルいっぱいの白いシート）
      wmenu = h("div", "skcw-wmenu");
      wmenu.setAttribute("data-skcw-wmenu", "");
      panel.append(wmenu);
      root.append(topBtn, launcher, panel);
      els.wmenu = wmenu;
    }
    document.body.appendChild(root);

    els.root = root;
    els.topBtn = topBtn;
    els.launcher = launcher;
    els.panel = panel;
    els.body = body;
    els.flowFoot = flowFoot;
    els.flowComposer = flowComposer;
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

    if (PAGE_MODE) {
      // 専用ページ（support/chat/index.html）: 画面いっぱいの .skcw--page。初期画面はホーム
      state.tab = "home";
      state.open = true;
      build();
      els.root.classList.add("is-open");
      els.panel.hidden = false;
      render();
      updateBadges();
      updatePolling();
      initRegion();
      ensureFlows().then((d) => { if (d && state.tab === "home") renderHome(); });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && els.root.classList.contains("drawer-open")) closeDrawer();
      });
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
          if (state.open && state.thread) { pollOnce(); updatePolling(); }
        } else {
          stopPolling();
        }
      });
      document.addEventListener("skhub:ready", () => {
        if (state.tab === "home") renderHome();
        else if (state.tab === "settings") renderSettings();
      });
      return;
    }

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
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !state.open) return;
      if (els.root && els.root.classList.contains("wmenu-open")) { closeWidgetMenu(); return; }
      setOpen(false);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        if (state.open && state.thread) { pollOnce(); updatePolling(); }
      } else {
        stopPolling();
      }
    });
    // 地域やサポートIDがあとから変わったら、開いている画面をそろえ直す
    document.addEventListener("skhub:ready", () => {
      if (!state.open) return;
      if (state.tab === "home") renderHome();
      else if (state.tab === "settings") renderSettings();
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
