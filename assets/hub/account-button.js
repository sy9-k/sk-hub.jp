// SK Hub アカウント（旧名 SK Hub Systems アカウント）のボタンと、アプリ共通のアカウントの画面
//   MALU・Nagi など、SK Hub Systems アカウントを使うアプリの上の帯に置く。
//     <script src="/assets/hub/account-button.js" defer></script>
//     <sk-account-button app="nagi"></sk-account-button>   … app は assets/hub/account.js の SERVICES の key（いま開いているアプリ）
//   ・Firebase は読み込まない。名前とアイコンは assets/hub/account.js がこのブラウザに保存したもの（skhub_account）を使う
//     （サイトのヘッダーと同じ。ログインや設定の変更は /account/ で行う）
//   ・見た目はアプリの CSS に左右されないように、Shadow DOM の中に閉じこめる。文字の書体はアプリのものを引きつぐ
//   ・明るさはアプリに合わせる（<html data-theme="dark|light">。なければ端末の設定）
//   ・ボタンの大きさは CSS の --ska-size（既定 36px）で変えられる
//   ・migrate 属性（base のときだけ）: 「0F8 のデータを移行」の項目を出す（移したあとは出ない）。押すと、イベント "sk-account-migrate"。移行は sk-migrate-0f8.js
//   ・別のサイト（search3958.github.io など）に置くとき: <sk-account-button app="girog" base="https://sk-hub.jp"></sk-account-button>
//     base があると、リンクとアイコンを base つきにし、アカウントの情報は el.account = { name, email, photo, letter, color, services } で渡す（なければ未ログイン）。
//     「ログイン」「ログアウト」は、リンクではなく、イベント "sk-account-login" "sk-account-logout" で知らせる（そのサイトの sk-login.js で処理する）
(function () {
  "use strict";
  if (window.customElements && customElements.get("sk-account-button")) return;

  var HINT_KEY = "skhub_account";
  var t = function (s, p) {
    if (window.SKI18N) return window.SKI18N.t(s, p);
    return p ? s.replace(/\{(\w+)\}/g, function (m, k) { return p[k] != null ? p[k] : m; }) : s;
  };
  var lp = function (u) { return window.SKI18N ? window.SKI18N.path(u) : u; };

  // SK Hub Systems アカウントで使えるアプリ（assets/hub/account.js の SERVICES と同じ）
  var APPS = [
    { key: "malu", name: "MALU", url: "/dictionary/", icon: "/dictionary/ico/icon-192.png" },
    { key: "nagi", name: "Nagi", url: "/nagi/", icon: "/nagi/ico/icon-192.png" },
    { key: "study", name: "SK Study", url: "/study/", icon: "/study/icon.svg" },
    { key: "yfilter", name: "Y-FILTER. 管理コンソール", short: "管理コンソール", url: "/y-filter/", icon: "/y-filter/shared/icon.svg", dark: true }
  ];

  // Search3958 のアプリ（assets/hub/account.js の SERVICES のうち rp: true のもの）。アプリごとに連携する。via … 別のサービスと連携してログインするもの（記録メモは Toolbox と連携して、Toolbox の Memo と同期する）
  var S3958 = "https://search3958.github.io";
  var APPS3958 = [
    { key: "saetab", name: "SaeTab 7", url: S3958 + "/newtab/", icon: "/assets/search3958/saetab.svg" },
    { key: "girog", via: "toolbox", name: "記録メモ", url: S3958 + "/tools/girog/", icon: S3958 + "/project/logos/girog_main.svg" },
    { key: "zhisight", name: "ZhiSight 統計", url: S3958 + "/namu/zhibox/sight/", icon: S3958 + "/namu/zhibox/sight/favicon.svg" },
    { key: "zhiboxsummary", name: "Zhibox 要約", url: S3958 + "/namu/zhibox/summary/", icon: S3958 + "/namu/zhibox/summary/favicon.svg" }
  ];

  function readHint() {
    try { return JSON.parse(localStorage.getItem(HINT_KEY) || "null"); } catch (e) { return null; }
  }

  // 文字のかたち（モックの account-panel.html と同じ。塗りのアイコン）
  var PATH = {
    user: "M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z",
    bell: "M12 22c1.1 0 2-.9 2-2h-4c0 1.1.89 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z",
    shield: "M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm-2 16l-4-4 1.41-1.41L10 14.17l6.59-6.59L18 9l-8 8z",
    out: "M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z",
    dl: "M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"
  };
  var fill = function (k) { return '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="' + PATH[k] + '"/></svg>'; };
  var ICON = {
    person: fill("user"), bell: fill("bell"), shield: fill("shield"), out: fill("out"), move: fill("dl"),
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>'
  };

  var CSS = [
    ":host([hidden]) { display: none; }",
    ":host { --ska-size: 36px; --ska-accent: #051766; position: relative; display: inline-flex; flex: none; font: inherit; }",
    "*, *::before, *::after { box-sizing: border-box; }",
    // ボタン
    ".btn { position: relative; display: grid; place-items: center; width: calc(var(--ska-size) + 8px); height: calc(var(--ska-size) + 8px); padding: 0; border: 0; border-radius: 50%; background: transparent; color: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; transition: background .2s ease; }",
    ".btn:hover { background: color-mix(in srgb, currentColor 8%, transparent); }",
    ".btn:focus-visible { outline: 2px solid #3a9fe0; outline-offset: 2px; }",
    ".btn .av { width: var(--ska-size); height: var(--ska-size); font-size: calc(var(--ska-size) * .44); border-radius: 50%; }",
    ".btn .av.is-empty { background: transparent; color: inherit; box-shadow: inset 0 0 0 1.8px currentColor; opacity: .8; }",
    ".btn .av.is-empty svg { width: 58%; height: 58%; }",
    ".dot { position: absolute; top: 3px; right: 3px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 999px; background: #1d6fb8; color: #fff; font: 500 10px/16px system-ui, sans-serif; text-align: center; box-shadow: 0 0 0 2px var(--ska-ring, #fff); }",
    // アイコン（写真か、頭文字）。ボタンの上は丸、パネルの中は角の丸い四角（アプリのアイコンと同じ 22.4%）
    ".av { display: grid; place-items: center; overflow: hidden; background: var(--c, #051766); color: #fff; font-weight: 500; line-height: 1; flex: none; }",
    ".av img { width: 100%; height: 100%; object-fit: cover; }",
    ".av svg { width: 55%; height: 55%; }",
    // 画面
    ".scrim { position: fixed; inset: 0; z-index: 2147482000; background: transparent; }",
    ".panel { position: fixed; z-index: 2147482001; width: min(392px, calc(100vw - 16px)); max-height: calc(100dvh - 16px); overflow: auto; overscroll-behavior: contain; padding-bottom: 4px; border-radius: 30px; background: var(--g); -webkit-backdrop-filter: blur(26px) saturate(1.5); backdrop-filter: blur(26px) saturate(1.5); color: var(--ink); font-size: 14px; font-weight: 400; line-height: 1.6; box-shadow: 0 0 0 1px rgba(255, 255, 255, .6) inset, 0 40px 90px -30px rgba(5, 23, 102, .5); transform-origin: top right; animation: in .5s cubic-bezier(.22, 1, .36, 1); scrollbar-width: none; }",
    ".panel.out { animation: out .16s ease forwards; }",
    // popover（最前面の層）に出す。変形（transform）やはみ出しの隠し（overflow）のある入れ物の中に置かれても、切れない
    ".scrim[popover], .panel[popover] { margin: 0; border: 0; }",
    ".scrim[popover] { inset: 0; width: auto; height: auto; padding: 0; }",
    ".panel[popover] { inset: auto; overflow: auto; }",
    "@keyframes in { from { opacity: 0; transform: translateY(10px) scale(.98); } }",
    "@keyframes out { to { opacity: 0; transform: translateY(-4px) scale(.97); } }",
    "@media (max-width: 480px) {",
    "  .panel { left: 8px !important; right: 8px !important; top: auto !important; bottom: 8px; width: auto; transform-origin: bottom center; animation-name: up; }",
    "  .panel.out { animation-name: down; }",
    "  .scrim { background: rgba(5, 23, 102, .28); animation: fade .2s ease; }",
    "}",
    "@keyframes up { from { transform: translateY(40px); opacity: 0; } }",
    "@keyframes down { to { transform: translateY(40px); opacity: 0; } }",
    "@keyframes fade { from { opacity: 0; } }",
    "@media (prefers-reduced-motion: reduce) { .panel, .panel.out, .scrim, .app, .sync i { animation: none !important; } }",
    // 明るさ（アプリに合わせる）
    ".panel { --g: rgba(255, 255, 255, .72); --card: rgba(255, 255, 255, .7); --ink: #051766; --mute: #5b6896; --line: rgba(5, 23, 102, .1); --tile: #fff; --btn: #051766; --btnt: #fff; --hl: rgba(195, 225, 245, .7); --tag: #3a9fe0; --chip: rgba(255, 255, 255, .8); }",
    ".panel.dark { --g: rgba(18, 22, 34, .72); --card: rgba(255, 255, 255, .07); --ink: #eef3fb; --mute: #a3afcc; --line: rgba(255, 255, 255, .1); --tile: rgba(255, 255, 255, .1); --btn: #c3e1f5; --btnt: #051766; --hl: rgba(58, 159, 224, .22); --chip: rgba(255, 255, 255, .1); box-shadow: 0 0 0 1px rgba(255, 255, 255, .12) inset, 0 40px 90px -30px #000; }",
    // 上の段
    ".hd { display: flex; align-items: center; gap: 10px; padding: 16px 18px 6px; }",
    ".hd img { width: 20px; height: 20px; }",
    ".hd b { flex: 1; font-weight: 400; font-size: 13px; }",
    ".x { display: grid; place-items: center; width: 30px; height: 30px; border: 0; border-radius: 50%; background: var(--chip); color: inherit; cursor: pointer; }",
    ".x svg { width: 15px; height: 15px; }",
    // プロフィール
    ".me { display: flex; align-items: center; gap: 14px; padding: 12px 20px 4px; }",
    ".me .av { width: 60px; height: 60px; border-radius: 22.4%; background: var(--tile); color: var(--ink); box-shadow: inset 0 0 0 1px var(--line); font-size: 26px; font-weight: 400; }",
    ".me .av.is-empty { opacity: 1; }",
    ".me b { display: block; font-weight: 500; font-size: 18px; line-height: 1.3; overflow-wrap: anywhere; }",
    ".me small { display: block; color: var(--mute); font-size: 12.5px; overflow-wrap: anywhere; }",
    ".me.out { display: block; padding: 8px 20px 4px; }",
    ".me.out .av { margin-bottom: 12px; }",
    ".me.out p { margin: 6px 0 14px; font-size: 13.5px; line-height: 1.8; color: var(--mute); }",
    ".sync { margin: 12px 20px 0; display: inline-flex; align-items: center; gap: 8px; background: var(--chip); border-radius: 999px; padding: 6px 14px 6px 10px; font-size: 12px; }",
    ".sync i { width: 8px; height: 8px; border-radius: 50%; background: var(--tag); box-shadow: 0 0 0 4px rgba(58, 159, 224, .25); animation: pulse 2s infinite; }",
    "@keyframes pulse { 50% { box-shadow: 0 0 0 7px rgba(58, 159, 224, 0); } }",
    // 3 つのボタン
    ".qa { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; padding: 16px 16px 4px; }",
    ".q { position: relative; display: grid; justify-items: center; gap: 8px; background: var(--card); border: 0; border-radius: 20px; padding: 14px 4px 12px; font: inherit; font-size: 12px; color: inherit; text-decoration: none; cursor: pointer; transition: transform .2s; }",
    ".q:hover { transform: translateY(-2px); } .q:active { transform: scale(.97); }",
    ".q .c { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; background: var(--btn); color: var(--btnt); }",
    ".q .c svg { width: 19px; height: 19px; }",
    ".q:nth-child(n+2) .c { background: var(--hl); color: var(--ink); }",
    ".q em { position: absolute; top: 8px; right: 22px; min-width: 16px; padding: 0 6px; border-radius: 999px; background: var(--tag); color: #fff; font-style: normal; font-size: 10px; text-align: center; }",
    // ログインしていないとき
    ".pills { display: flex; flex-wrap: wrap; gap: 8px; }",
    ".pill { display: inline-flex; align-items: center; justify-content: center; min-height: 40px; padding: 0 22px; border-radius: 999px; background: var(--btn); color: var(--btnt); font-size: 14px; font-weight: 500; text-decoration: none; transition: transform .2s ease; }",
    ".pill:hover { transform: scale(1.02); }",
    ".pill.ghost { background: transparent; color: var(--ink); box-shadow: inset 0 0 0 1px var(--ink); }",
    // アプリの切り替え
    ".tabs { display: grid; grid-template-columns: 1fr 1fr; margin: 18px 20px 12px; padding: 3px; border-radius: 999px; background: var(--card); }",
    ".tabs button { border: 0; background: none; font: inherit; font-size: 13px; color: var(--mute); padding: 8px; border-radius: 999px; cursor: pointer; }",
    ".tabs button.on { background: var(--tile); color: var(--ink); box-shadow: 0 1px 3px rgba(5, 23, 102, .12); }",
    ".apps { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin: 0 16px; }",
    ".apps[hidden] { display: none; }",
    ".app { position: relative; display: grid; justify-items: center; align-content: start; gap: 7px; padding: 10px 2px 8px; border-radius: 18px; color: var(--ink); text-decoration: none; font-size: 11.5px; text-align: center; line-height: 1.35; transition: background .2s, transform .2s; animation: rise .4s both; }",
    ".app:hover { background: var(--card); transform: translateY(-2px); }",
    ".app:nth-child(2) { animation-delay: .04s; } .app:nth-child(3) { animation-delay: .08s; } .app:nth-child(4) { animation-delay: .12s; }",
    "@keyframes rise { from { opacity: 0; transform: translateY(6px); } }",
    ".app .t { display: block; width: 54px; height: 54px; border-radius: 22.4%; background: var(--tile); box-shadow: inset 0 0 0 1px var(--line); overflow: hidden; }",
    ".app .t img { width: 100%; height: 100%; object-fit: cover; }",
    ".app .t img.c { object-fit: contain; padding: 12%; }",
    ".app.now { background: var(--hl); }",
    ".app.now .t { box-shadow: 0 0 0 2px var(--tag); }",
    ".app small { display: flex; align-items: center; gap: 4px; font-size: 10.5px; color: var(--mute); }",
    ".app small i { width: 6px; height: 6px; border-radius: 50%; background: var(--tag); }",
    // 移行の帯
    ".mig { position: relative; display: flex; align-items: center; gap: 14px; margin: 16px 16px 0; padding: 16px 18px; border-radius: 22px; overflow: hidden; background: #051766 var(--navy) center/cover; color: #fff; text-decoration: none; cursor: pointer; }",
    ".panel.dark .mig { background: #c3e1f5; color: #051766; }",
    ".mig .c { position: relative; display: grid; place-items: center; flex: none; width: 38px; height: 38px; border-radius: 12px; background: rgba(255, 255, 255, .16); }",
    ".panel.dark .mig .c { background: rgba(5, 23, 102, .12); }",
    ".mig .c svg { width: 20px; height: 20px; }",
    ".mig div { position: relative; flex: 1; min-width: 0; }",
    ".mig b { display: block; font-weight: 500; font-size: 14px; line-height: 1.35; }",
    ".mig small { font-size: 12px; opacity: .8; }",
    ".mig .go { position: relative; border-radius: 999px; padding: 6px 14px; background: #fff; color: #051766; font-size: 12px; }",
    ".panel.dark .mig .go { background: #051766; color: #fff; }",
    // 項目
    ".list { margin: 12px 16px 0; padding: 2px 16px; border-radius: 22px; background: var(--card); }",
    ".li { display: flex; align-items: center; gap: 14px; padding: 14px 0; color: var(--ink); text-decoration: none; }",
    ".li .ic { display: grid; place-items: center; flex: none; width: 30px; height: 30px; border-radius: 10px; background: var(--hl); }",
    ".li .ic svg { width: 17px; height: 17px; }",
    ".li > span:nth-child(2) { flex: 1; min-width: 0; }",
    ".li .ch { width: 16px; height: 16px; color: var(--mute); flex: none; }",
    ".q:focus-visible, .app:focus-visible, .pill:focus-visible, .x:focus-visible, .li:focus-visible, .mig:focus-visible, .tabs button:focus-visible, .ft a:focus-visible { outline: 2px solid var(--tag); outline-offset: 2px; }",
    // 下の段
    ".ft { display: flex; justify-content: center; flex-wrap: wrap; gap: 4px 18px; padding: 16px; font-size: 12px; }",
    ".ft a { color: var(--mute); text-decoration: none; }",
    ".ft a:hover { color: var(--ink); text-decoration: underline; }"
  ].join("\n");

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }

  // アイコン（写真・頭文字・ログインしていないとき）
  function avatar(hint, extra) {
    if (!hint) return '<span class="av is-empty ' + (extra || "") + '">' + ICON.person + "</span>";
    if (hint.photo) return '<span class="av ' + (extra || "") + '"><img src="' + esc(hint.photo) + '" alt="" referrerpolicy="no-referrer"></span>';
    return '<span class="av ' + (extra || "") + '" style="--c:' + esc(hint.color || "#051766") + '">' + esc(hint.letter || "?") + "</span>";
  }

  function isDark() {
    var theme = document.documentElement.getAttribute("data-theme");
    if (theme === "dark") return true;
    if (theme === "light") return false;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  function here() {
    return location.pathname + location.search + location.hash;
  }

  class SKAccountButton extends HTMLElement {
    constructor() {
      super();
      this.root = this.attachShadow({ mode: "open" });
      this.open = false;
      this.onKey = this.onKey.bind(this);
      this.refresh = this.refresh.bind(this);
      this.place = this.place.bind(this);
      // ボタンや画面の中で押したキーを、アプリのショートカット（Nagi の Space など）に渡さない
      this.root.addEventListener("keydown", function (e) { if (e.key !== "Escape") e.stopPropagation(); });
    }

    connectedCallback() {
      this.render();
      document.addEventListener("skhub:account", this.refresh);
      window.addEventListener("storage", this.onStorage = (e) => { if (e.key === HINT_KEY) this.refresh(); });
    }

    disconnectedCallback() {
      document.removeEventListener("skhub:account", this.refresh);
      window.removeEventListener("storage", this.onStorage);
      this.close(true);
    }

    // 別のサイトに置いたとき、アカウントの情報はここで渡す
    get account() { return this._account || null; }
    set account(v) { this._account = v || null; if (this.isConnected) this.refresh(); }
    get base() { return (this.getAttribute("base") || "").replace(/\/+$/, ""); }
    hint() { return this.base ? this.account : readHint(); }
    url(path) { return this.base ? this.base + path : lp(path); }
    abs(u) { return this.base && u.charAt(0) === "/" ? this.base + u : u; }

    refresh() {
      var wasOpen = this.open;
      this.render();
      if (wasOpen) this.show(false);
    }

    render() {
      var hint = this.hint();
      var unread = hint && hint.unread ? Number(hint.unread) : 0;
      var label = hint ? t("SK Hub Account: {name}", { name: hint.name || "" }) : t("SK Hub Account（ログインしていません）");
      this.root.innerHTML =
        "<style>" + CSS + "</style>" +
        '<button class="btn" type="button" aria-haspopup="dialog" aria-expanded="false" aria-label="' + esc(label) + '" title="' + esc(label) + '">' +
        avatar(hint) + (unread ? '<span class="dot">' + (unread > 9 ? "9+" : unread) + "</span>" : "") +
        "</button>";
      this.button = this.root.querySelector(".btn");
      // キーボードで開いたときだけ、画面の中にフォーカスを移す（e.detail はマウスで押すと 1 以上）
      this.button.addEventListener("click", (e) => (this.open ? this.close() : this.show(e.detail === 0)));
    }

    panelHTML() {
      var self = this;
      var hint = this.hint();
      var current = this.getAttribute("app") || "";
      var unread = hint && hint.unread ? Number(hint.unread) : 0;
      var connected = (hint && hint.services) || [];
      var tile = function (h) {
        if (!h) return '<span class="av is-empty">' + ICON.person + "</span>";
        if (h.photo) return '<span class="av"><img src="' + esc(h.photo) + '" alt="" referrerpolicy="no-referrer"></span>';
        return '<span class="av">' + esc(h.letter || "?") + "</span>";
      };
      var me, qa = "";
      if (hint) {
        var devices = Number(hint.devices) || 0;
        me = '<div class="me">' + tile(hint) + "<div><b>" + esc(hint.name || hint.email || t("SK Hub Account")) + "</b>" +
          (hint.email ? "<small>" + esc(hint.email) + "</small>" : "") + "</div></div>" +
          (devices > 0 ? '<div class="sync"><i></i>' + esc(t("{n}台で同期中", { n: devices })) + "</div>" : "");
        qa = '<div class="qa">' +
          '<a class="q" href="' + this.url("/account/") + '"><span class="c">' + ICON.person + "</span>" + esc(t("管理")) + "</a>" +
          '<a class="q" href="' + this.url("/account/#notices") + '"><span class="c">' + ICON.bell + "</span>" + esc(t("お知らせ")) + (unread ? "<em>" + unread + "</em>" : "") + "</a>" +
          '<a class="q" ' + (this.base ? 'href="#" data-act="logout"' : 'href="' + this.url("/account/?signout=1") + "&next=" + encodeURIComponent(location.href) + '"') + '><span class="c">' + ICON.out + "</span>" + esc(t("ログアウト")) + "</a></div>";
      } else {
        me = '<div class="me out">' + tile(null) + "<b>" + esc(t("SK Hub Account")) + "</b>" +
          "<p>" + esc(t("ログインすると、SK のアプリの記録や設定を、ほかの端末とまとめられます。")) + "</p>" +
          '<div class="pills"><a class="pill" ' + (this.base ? 'href="#" data-act="login"' : 'href="' + this.url("/account/") + "?next=" + encodeURIComponent(here()) + '"') + ">" + esc(t("ログイン")) + "</a>" +
          '<a class="pill ghost" href="' + this.url("/sk-hub-systems/account/") + '">' + esc(t("詳しく")) + "</a></div></div>";
      }

      var appTile = function (a) {
        var isHere = a.key === current;
        var note = hint && connected.indexOf(a.via || a.key) >= 0 ? "<small><i></i>" + esc(t("接続中")) + "</small>" : "";
        return '<a class="app' + (isHere ? " now" : "") + '" href="' + a.url + '"' + (isHere ? ' aria-current="page"' : "") + ">" +
          '<span class="t"><img src="' + esc(self.abs(a.icon)) + '" alt=""' + (a.dark ? ' class="c"' : "") + "></span>" +
          "<span>" + esc(t(a.short || a.name)) + "</span>" + note + "</a>";
      };
      var inS = APPS3958.some(function (a) { return a.key === current; });
      var tabs = '<div class="tabs" role="tablist"><button type="button" role="tab" data-t="a" class="' + (inS ? "" : "on") + '" aria-selected="' + !inS + '">' + esc(t("SK のアプリ")) + "</button>" +
        '<button type="button" role="tab" data-t="b" class="' + (inS ? "on" : "") + '" aria-selected="' + inS + '">Search3958</button></div>' +
        '<div class="apps" data-p="a"' + (inS ? " hidden" : "") + ">" + APPS.map(appTile).join("") + "</div>" +
        '<div class="apps" data-p="b"' + (inS ? "" : " hidden") + ">" + APPS3958.map(appTile).join("") + "</div>";

      var migrated = false;
      try { migrated = localStorage.getItem("sk_migrated_0f8_" + current) === "1"; } catch (e) { /* 保存できなければ、出す */ }
      var mig = hint && this.base && this.hasAttribute("migrate") && !migrated ?
        '<a class="mig" href="#" data-act="migrate"><span class="c">' + ICON.move + "</span><div><b>" + esc(t("0F8 のデータを移行")) + "</b><small>" + esc(t("いまのデータを、SK Hub Account へ")) + '</small></div><span class="go">' + esc(t("移行する")) + "</span></a>" : "";
      var list = hint ?
        '<div class="list"><a class="li" href="' + this.url("/account/#privacy") + '"><span class="ic">' + ICON.shield + "</span><span>" + esc(t("データのダウンロード・削除")) + "</span>" + ICON.chev.replace("<svg ", '<svg class="ch" ') + "</a></div>" : "";

      return '<div class="panel' + (isDark() ? " dark" : "") + '" role="dialog" aria-modal="false" aria-label="' + esc(t("SK Hub Account")) + '" tabindex="-1" style="--navy:url(' + esc(this.abs("/assets/brand/img/bg-navy.webp")) + ')">' +
        '<div class="hd"><img src="' + esc(this.abs("/assets/logo.svg")) + '" alt=""><b>' + esc(t("SK Hub Account")) + "</b>" +
        '<button class="x" type="button" aria-label="' + esc(t("閉じる")) + '">' + ICON.close + "</button></div>" +
        me + qa + tabs + mig + list +
        '<div class="ft"><a href="' + this.url("/policies/privacy/") + '">' + esc(t("プライバシーポリシー")) + "</a>" +
        '<a href="' + this.url("/policies/#sk-hub-account") + '">' + esc(t("アカウント規約")) + "</a></div>" +
        "</div>";
    }

    show(focus) {
      this.close(true);
      this.open = true;
      var wrap = document.createElement("div");
      wrap.innerHTML = '<div class="scrim"></div>' + this.panelHTML();
      this.scrim = wrap.firstChild;
      this.panel = wrap.lastChild;
      this.root.append(this.scrim, this.panel);
      [this.scrim, this.panel].forEach(function (el) {
        try { el.setAttribute("popover", "manual"); el.showPopover(); } catch (e) { el.removeAttribute("popover"); }
      });
      this.scrim.addEventListener("click", () => this.close());
      this.panel.querySelector(".x").addEventListener("click", () => this.close());
      var panel = this.panel;
      panel.querySelectorAll(".tabs button").forEach(function (b) {
        b.addEventListener("click", function () {
          panel.querySelectorAll(".tabs button").forEach(function (x) { x.classList.toggle("on", x === b); x.setAttribute("aria-selected", String(x === b)); });
          panel.querySelectorAll(".apps").forEach(function (a) { a.hidden = a.dataset.p !== b.dataset.t; });
        });
      });
      // ログアウト（/account/?signout=1）: このページの「ログイン中らしい」表示（ヒント）を先に消し、「ログアウトした」印を付ける。
      //   ログアウトしたあと、このページに戻ってこられるように next も付ける（戻ったページが、account のログアウトに合わせて手元のセッションを外す。assets/hub/account.js の ssoSync）
      //   Shadow DOM の中なので、assets/i18n.js のクリックの処理は当てにしない
      this.panel.querySelectorAll('a[href*="signout=1"]').forEach(function (el) {
        el.addEventListener("click", function () {
          if (el.href.indexOf("&next=") < 0) el.href += "&next=" + encodeURIComponent(location.href);
          try { localStorage.removeItem(HINT_KEY); localStorage.setItem("skhub_signout", "1"); } catch (e) { /* 消せなくても進む */ }
        });
      });
      this.panel.querySelectorAll("[data-act]").forEach((el) => el.addEventListener("click", (e) => {
        e.preventDefault();
        var act = el.getAttribute("data-act");
        this.close(true);
        this.dispatchEvent(new CustomEvent("sk-account-" + act, { bubbles: true, composed: true }));
      }));
      // 別のサイトのリンクは新しいタブで開く（アプリを開いたまま、アカウントの画面を見られるように）
      if (this.base) this.panel.querySelectorAll("a[href^='http']").forEach((el) => { el.target = "_blank"; el.rel = "noopener"; });
      this.button.setAttribute("aria-expanded", "true");
      this.place();
      window.addEventListener("resize", this.place);
      document.addEventListener("keydown", this.onKey, true);
      if (focus) (this.panel.querySelector(".pill, .q") || this.panel).focus({ preventScroll: true });
    }

    // ボタンの右下にそろえて開く（スマホでは下から出る。CSS）
    place() {
      if (!this.panel) return;
      if (window.matchMedia && window.matchMedia("(max-width: 480px)").matches) return; // スマホでは下から出る（CSS）
      var r = this.button.getBoundingClientRect();
      var w = this.panel.offsetWidth;
      // 右にそろえる。ボタンが左にあって、はみ出すときは、画面の左にそろえる
      var left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
      // 下に収まらず、上のほうが広いときは、上に開く（画面の下にあるボタン用）
      var h = this.panel.offsetHeight;
      var below = window.innerHeight - r.bottom - 8, above = r.top - 8;
      var up = h > below && above > below;
      var top = up ? Math.max(8, r.top - 8 - h) : Math.max(8, Math.min(r.bottom + 8, window.innerHeight - h - 8));
      this.panel.style.transformOrigin = (up ? "bottom" : "top") + " right";
      this.panel.style.right = "auto";
      this.panel.style.left = left + "px";
      this.panel.style.top = top + "px";
      // 変形（transform）のある入れ物の中に置かれたとき、fixed の基準がずれるので、見えている位置に合わせて直す
      this.panel.style.animation = "none"; // 開くときの拡大の途中で測らない
      var at = this.panel.getBoundingClientRect();
      this.panel.style.animation = "";
      if (Math.abs(at.left - left) > 1 || Math.abs(at.top - top) > 1) {
        this.panel.style.left = left + (left - at.left) + "px";
        this.panel.style.top = top + (top - at.top) + "px";
      }
    }

    close(instant) {
      if (!this.panel) { this.open = false; return; }
      var panel = this.panel, scrim = this.scrim;
      this.panel = this.scrim = null;
      this.open = false;
      this.button.setAttribute("aria-expanded", "false");
      window.removeEventListener("resize", this.place);
      document.removeEventListener("keydown", this.onKey, true);
      var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (instant || reduced) { panel.remove(); scrim.remove(); return; }
      panel.classList.add("out");
      scrim.remove();
      setTimeout(function () { panel.remove(); }, 170);
      if (!instant) this.button.focus({ preventScroll: true });
    }

    onKey(e) {
      if (e.key === "Escape") { e.stopPropagation(); this.close(); }
    }
  }

  customElements.define("sk-account-button", SKAccountButton);
})();
