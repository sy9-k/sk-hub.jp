// メンテナンス・障害のお知らせ（帯と、ページを閉じる画面）
//   中身は SK Hub Systems の config/maintenance（管理画面 /admin/maintenance/ で変える。だれでも読める）
//     { items: [ { id, active, close, level: info|warning|maintenance, message, services: [], startsAt, endsAt } ], updatedAt, updatedBy,
//       ＋ 古い読み手のために、先頭の 1 件と同じ active・close・level・message・services・startsAt・endsAt }
//     items が複数あるときは、いま出せるものを全部出す（帯は何本でも重ねる。ページを閉じるのは、そのページに当てはまる最初の 1 件）
//     items がない（古い形）ときは、ドキュメント全体を 1 件として扱う
//     close: false … ページのいちばん上に帯を出す（閉じるボタンで消せる。同じお知らせはこのタブでは出さない）
//     close: true  … ページ全体を「ただいまメンテナンス中です」の画面でおおって、使えなくする（閉じられない）
//                    1 分ごとに確かめ直し、終わったらページを開き直す。稼働状況・規約・同意と制限の画面（NEVER_CLOSE）は閉じない
//                    閉じているあいだに自分で確かめるときは、URL の最後に ?maintenance=skip（そのタブだけ帯に戻る）
//     services が空ならすべてのページ。指定があれば、そのサービスのページと、ホーム・稼働状況・サポートにだけ出す（閉じるのはそのサービスのページだけ）
//   読み込みはログインなしの REST（support/articles.js と同じ）。結果は 5 分だけ sessionStorage に取っておく
//   読めない・ない・期間の外のときは、何もしない
//   文字は Google Sans Flex・Noto Sans JP（/assets/fonts.js と同じく、EU・英国・スイスなどのタイムゾーンでは Google Fonts を読み込まず端末の文字で出す）
//   sy9-k/sy9-k.github.io と sy9-k/sk-hub.jp の 2 つのリポジトリに、同じファイルを置く（直すときは両方を同じに）
//   管理画面のプレビュー: <script src="/assets/maintenance.js" data-manual> で読み込むと自分では出さず、
//     window.SKMaintenance.render(data, closable)（帯）・renderClosed(data)（閉じた画面）を使える
(function () {
  "use strict";
  var ORIGIN = (function () { try { return new URL(document.currentScript.src).origin; } catch (e) { return ""; } })();
  var HUB = { projectId: "y-filter-systems", apiKey: "AIzaSyB4gqzPEPyP0NrEJw33-OTAxUrF48MmiuI" }; // frameworks/check.js と同じ
  var URL_ = "https://firestore.googleapis.com/v1/projects/" + HUB.projectId + "/databases/(default)/documents/config/maintenance?key=" + HUB.apiKey;
  // Phase 5-B: true にすると data.sk-hub.jp（sk-hub-data）の公開 API から読む（OFF のあいだは、これまでどおり Firestore の REST）。
  //   data.sk-hub.jp は KV の値をそのまま JSON で返す（updatedAt・startsAt などはミリ秒の数値。fromRest は要らない）。
  //   切り替えるときは、各ページの CSP connect-src に https://data.sk-hub.jp を足す（Phase 5-E）。
  var DATA_API = false;
  var DATA_URL = "https://data.sk-hub.jp/config/maintenance";
  var parseResponse = DATA_API ? function (d) { return d; } : fromRest;
  var CACHE_KEY = "sk_maintenance";
  var CLOSED_KEY = "sk_maintenance_closed";
  var SKIP_KEY = "sk_maintenance_skip";
  var CACHE_MS = 5 * 60 * 1000;
  var RECHECK_MS = 60 * 1000;
  var FONT_URL = "https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@300;400;500&family=Noto+Sans+KR:wght@300;400;500&display=swap";
  var FONT = "\"Google Sans Flex\",\"Noto Sans JP\",\"Noto Sans KR\",\"Hiragino Sans\",\"Yu Gothic UI\",Meiryo,system-ui,sans-serif";
  var SERVICE_PATHS = {
    "y-filter": ["/y-filter/", "/products/y-filter/"],
    malu: ["/dictionary/", "/products/malu/"],
    nagi: ["/nagi/", "/products/nagi/"],
    toolbox: ["/toolbox/"],
    account: ["/account/", "/sk-hub-systems/"],
    lab: ["/lab/", "/qr-prj/", "/smart-dash/"],
    view: ["/view/"]
  };
  var ALWAYS = /^\/(status\/|support\/)?$/;                    // 帯は、ホーム・稼働状況・サポートにはいつも出す
  var NEVER_CLOSE = /^\/(status|policies|usercheck|admin)\//;  // 閉じない（いまの状況・規約・同意と制限の画面・管理画面）
  // アイコンの名前（Material Symbols Rounded。assets/icons.css の .msr）
  var LEVEL = {
    info: { label: "お知らせ", title: "ただいま使えません", icon: "info" },
    warning: { label: "障害", title: "ただいま障害のため使えません", icon: "warning" },
    maintenance: { label: "メンテナンス", title: "ただいまメンテナンス中です", icon: "build" }
  };
  var t = function (s) { return window.SKI18N ? window.SKI18N.t(s) : s; };

  // REST の値（{ stringValue } など）をふつうの値に
  function plain(v) {
    if (!v) return null;
    if ("stringValue" in v) return v.stringValue;
    if ("booleanValue" in v) return v.booleanValue;
    if ("integerValue" in v) return Number(v.integerValue);
    if ("timestampValue" in v) return Date.parse(v.timestampValue);
    if ("nullValue" in v) return null;
    if ("arrayValue" in v) return (v.arrayValue.values || []).map(plain);
    if ("mapValue" in v) return fromRest(v.mapValue);
    return null;
  }
  function fromRest(doc) {
    var f = (doc && doc.fields) || {};
    var out = {};
    Object.keys(f).forEach(function (k) { out[k] = plain(f[k]); });
    return out;
  }
  // ドキュメントを、お知らせ 1 件ずつの並びにする（古い形は全体で 1 件）
  function list(data) {
    if (!data) return [];
    if (Array.isArray(data.items)) {
      return data.items.filter(function (x) { return x && typeof x === "object"; }).map(function (x, i) {
        var o = {};
        Object.keys(x).forEach(function (k) { o[k] = x[k]; });
        o.id = o.id || String(i);
        o.updatedAt = data.updatedAt;
        return o;
      });
    }
    var one = {};
    Object.keys(data).forEach(function (k) { one[k] = data[k]; });
    one.id = one.id || "0";
    return [one];
  }
  function ms(v) { return v == null ? null : typeof v === "number" ? v : v.toMillis ? v.toMillis() : Date.parse(v); }

  function live(m, now) {
    if (!m || !m.active || !(m.message || m.close)) return false;
    var start = ms(m.startsAt), end = ms(m.endsAt);
    return (!start || start <= now) && (!end || end > now);
  }
  function inService(m, path) {
    var services = m.services || [];
    if (!services.length) return true;
    return services.some(function (s) { return (SERVICE_PATHS[s] || []).some(function (p) { return path.indexOf(p) === 0; }); });
  }
  // SK Hub Support（support.sk-hub.jp）は、困った人が来るところなので、帯はいつも出し、閉じない
  var SUPPORT_SITE = location.hostname === "support.sk-hub.jp";
  function forThisPage(m, path) { return SUPPORT_SITE || ALWAYS.test(path) || inService(m, path); }
  function closesThisPage(m, path) { return !!m.close && !SUPPORT_SITE && !NEVER_CLOSE.test(path) && inService(m, path); }
  function key(m) { return m.id + ":" + (ms(m.updatedAt) || m.message); }
  function dismissed() { try { var v = JSON.parse(sessionStorage.getItem(CLOSED_KEY) || "[]"); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
  function skipping() { try { return sessionStorage.getItem(SKIP_KEY) === "1"; } catch (e) { return false; } }

  // 文字（Noto Sans JP・KR。Google Fonts。EU などでは読み込まない）
  function loadFont() {
    if (document.getElementById("skm-font")) return;
    var zone = "";
    try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) { /* 判定できなければ読み込む */ }
    if (/^(Europe\/|Atlantic\/(Canary|Madeira|Azores|Reykjavik|Faroe)|Africa\/Ceuta|Asia\/(Nicosia|Famagusta)|Arctic\/)/.test(zone)) return;
    var link = document.createElement("link");
    link.id = "skm-font";
    link.rel = "stylesheet";
    link.href = FONT_URL;
    document.head.appendChild(link);
  }

  // 見た目は SK's Brand（白・SK Navy・Sky・細い線・丸いボタン。影・グラデーションなし。ライトだけ）
  var STYLE = ".skm{position:relative;z-index:60;display:flex;align-items:flex-start;gap:12px;margin:0;padding:12px max(16px,env(safe-area-inset-right)) 12px max(16px,env(safe-area-inset-left));border-bottom:1px solid #d5deee;font:300 14px/1.7 " + FONT + ";color:#051766;background:#e1eff9;color-scheme:light}" +
    ".skm--warning,.skm--maintenance{background:#f3f7fb}" +
    ".skm .msr{flex:none;font-size:20px;margin-top:2px;color:#051766}" +
    ".skm p{flex:1;min-width:0;margin:0;white-space:pre-wrap;overflow-wrap:anywhere}" +
    ".skm strong{display:inline-block;margin-right:10px;padding:0 10px;border-radius:999px;background:#c3e1f5;font-size:12px;font-weight:500;line-height:22px;vertical-align:1px}" +
    ".skm--warning strong{background:#051766;color:#fff}.skm--maintenance strong{background:#fff;border:1px solid #051766;line-height:20px}" +
    ".skm small{display:block;font-size:12.5px;color:#52618f}" +
    ".skm button{flex:none;display:grid;place-items:center;width:32px;height:32px;padding:0;margin:-4px -6px -4px 0;border:0;border-radius:50%;background:none;color:#051766;font:300 20px/1 " + FONT + ";cursor:pointer}" +
    ".skm button .msr{font-size:20px;margin:0}" +
    ".skm button:hover{background:rgba(5,23,102,.08)}.skm button:focus-visible,.skm-closed a:focus-visible,.skm-closed button:focus-visible{outline:2px solid #3a9fe0;outline-offset:2px}" +
    // 共通ヘッダーのページでは、閉じるを他のパネルと同じ統一仕様に（モバイルだけ。44×44・円・Navy・hover で Wash・Material Symbols の close）
    ".skm button .msr{display:none}" +
    "@media (max-width:680px){.skm button.sk-close{display:grid;place-items:center;flex:none;width:44px;height:44px;margin:-6px -4px -6px 0;padding:0;border:0;border-radius:50%;background:transparent;color:#051766;cursor:pointer;-webkit-appearance:none;appearance:none;transition:background-color .15s ease}.skm button.sk-close .skm-x-mark{display:none}.skm button.sk-close .msr{display:inline-block}.skm button.sk-close:hover,.skm button.sk-close:active{background:#e1eff9}}" +
    // 閉じた画面（空の背景に、白いカード）
    ".skm-closed{position:fixed;z-index:2147483000;inset:0;display:flex;align-items:center;justify-content:center;overflow-y:auto;padding:max(24px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left));background:#e1eff9 url(\"" + ORIGIN + "/assets/brand/img/bg-sky.webp\") center / cover no-repeat;color:#051766;color-scheme:light;font:300 15px/1.8 " + FONT + ";text-align:center;-webkit-font-smoothing:antialiased}" +
    ".skm-closed__card{width:100%;max-width:480px;padding:40px 32px 32px;border:1px solid #d5deee;border-radius:28px;background:#fff;animation:skm-rise .5s cubic-bezier(.2,0,0,1) both}" +
    ".skm-closed__logo{display:block;width:32px;height:32px;margin:0 auto 24px;border-radius:22.4%}" +
    ".skm-closed__icon{display:inline-grid;place-items:center;width:72px;height:72px;border-radius:22.4%;background:#e1eff9;color:#051766}" +
    ".skm-closed__icon .msr{font-size:36px}" +
    ".skm-closed h1{margin:24px 0 0;font-size:clamp(21px,5.6vw,26px);font-weight:400;line-height:1.5;text-wrap:balance;word-break:auto-phrase}" +
    ".skm-closed__msg{margin:12px 0 0;white-space:pre-wrap;overflow-wrap:anywhere;word-break:auto-phrase;color:#52618f}" +
    ".skm-closed__when{display:inline-block;margin:20px 0 0;padding:4px 16px;border-radius:999px;background:#c3e1f5;color:#051766;font-size:13px;font-weight:400}" +
    ".skm-closed__actions{display:flex;flex-direction:column;gap:8px;margin-top:28px}" +
    ".skm-closed__actions a,.skm-closed__actions button{display:inline-flex;align-items:center;justify-content:center;height:48px;padding:0 28px;border:0;border-radius:999px;font:400 15px/1 " + FONT + ";text-decoration:none;cursor:pointer}" +
    ".skm-closed__reload{background:#051766;color:#fff}.skm-closed__reload:hover{background:#0a2288}.skm-closed__status{background:none;color:#1d6fb8}.skm-closed__status:hover{text-decoration:underline}" +
    ".skm-closed__foot{margin:20px 0 0;font-size:12.5px;color:#52618f}" +
    "html.skm-locked,html.skm-locked body{overflow:hidden!important}" +
    // 閉じているあいだは、同意のカードと右下のマーク（frameworks/check.js）も出さない（閉じた画面の上に重なるため）
    "html.skm-locked .RedCheckOSS-consent-card,html.skm-locked .RedCheckOSS-info-widget{display:none!important}" +
    "@keyframes skm-rise{from{opacity:0;transform:translateY(16px)}}" +
    "@media (prefers-reduced-motion:reduce){.skm-closed__card{animation:none}}";

  function addStyle() {
    loadFont();
    if (document.getElementById("skm-style")) return;
    var st = document.createElement("style");
    st.id = "skm-style";
    st.textContent = STYLE;
    document.head.appendChild(st);
  }
  function fmt(v) {
    var d = new Date(ms(v));
    return (d.getMonth() + 1) + "/" + d.getDate() + " " + d.getHours() + ":" + String(d.getMinutes()).padStart(2, "0");
  }
  function levelIcon(level) {
    var span = document.createElement("span");
    span.className = "msr msr--fill";
    span.setAttribute("aria-hidden", "true");
    span.textContent = LEVEL[level].icon;
    return span;
  }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  // 帯（closable: 閉じるボタンを出すか）
  function render(m, closable) {
    addStyle();
    var level = LEVEL[m.level] ? m.level : "info";
    var box = el("div", "skm skm--" + level);
    box.setAttribute("role", level === "info" ? "status" : "alert");
    var p = el("p");
    p.appendChild(el("strong", null, t(LEVEL[level].label)));
    p.appendChild(document.createTextNode(m.message || ""));
    if (m.startsAt || m.endsAt) p.appendChild(el("small", null, (m.startsAt ? fmt(m.startsAt) : "") + " 〜 " + (m.endsAt ? fmt(m.endsAt) : "")));
    box.appendChild(levelIcon(level));
    box.appendChild(p);
    if (closable) {
      // 共通ヘッダー（#hd-menu）があるページだけ、閉じるボタンを統一仕様（Material Symbols の close）にする。
      // ヘッダーを持たないアプリのページ（header.css を読まない）は、これまでどおり「×」の文字
      var siteChrome = !!document.getElementById("hd-menu");
      var close = el("button", siteChrome ? "sk-close" : null);
      if (siteChrome) close.innerHTML = '<span class="skm-x-mark" aria-hidden="true">×</span><span class="msr" aria-hidden="true">close</span>';
      else close.textContent = "×";
      close.type = "button";
      close.setAttribute("aria-label", t("閉じる"));
      close.addEventListener("click", function () {
        box.remove();
        try { sessionStorage.setItem(CLOSED_KEY, JSON.stringify(dismissed().concat(key(m)))); } catch (e) { /* 何もしない */ }
      });
      box.appendChild(close);
    }
    return box;
  }

  // 閉じた画面（ページ全体をおおう）
  function renderClosed(m) {
    addStyle();
    var level = LEVEL[m.level] ? m.level : "maintenance";
    var wrap = el("div", "skm-closed skm-closed--" + level);
    wrap.setAttribute("role", "alertdialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-labelledby", "skm-closed-title");
    var card = el("div", "skm-closed__card");
    var logo = el("img", "skm-closed__logo");
    logo.src = ORIGIN + "/assets/logo.svg";
    logo.alt = "SK";
    var icon = el("span", "skm-closed__icon");
    icon.appendChild(levelIcon(level));
    var h1 = el("h1", null, t(LEVEL[level].title));
    h1.id = "skm-closed-title";
    card.appendChild(logo);
    card.appendChild(icon);
    card.appendChild(h1);
    card.appendChild(el("p", "skm-closed__msg", m.message || t("ご不便をおかけしてすみません。終わるまで、しばらくお待ちください。")));
    if (m.endsAt) card.appendChild(el("p", "skm-closed__when", t("再開の予定") + " " + fmt(m.endsAt)));
    var actions = el("div", "skm-closed__actions");
    var reload = el("button", "skm-closed__reload", t("もう一度読み込む"));
    reload.type = "button";
    reload.addEventListener("click", function () {
      try { sessionStorage.removeItem(CACHE_KEY); } catch (e) { /* 何もしない */ }
      location.reload();
    });
    var status = el("a", "skm-closed__status", t("稼働状況を見る"));
    status.href = "https://status.sk-hub.jp/"; // sk-hub.jp とは別の場所で動くステータスページ
    actions.appendChild(reload);
    actions.appendChild(status);
    card.appendChild(actions);
    card.appendChild(el("p", "skm-closed__foot", t("終わると、このページは自動で開き直します。")));
    wrap.appendChild(card);
    return wrap;
  }

  function load(fresh) {
    if (!fresh) {
      try {
        var cached = JSON.parse(sessionStorage.getItem(CACHE_KEY) || "null");
        if (cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached.data);
      } catch (e) { /* 読み直す */ }
    }
    return fetch(DATA_API ? DATA_URL : URL_, { cache: "no-store", credentials: "omit" })
      .then(function (res) { return res.ok ? res.json().then(parseResponse) : null; })
      .catch(function () { return undefined; }) // つながらないときは undefined（覚えている結果は書きかえない）
      .then(function (data) {
        if (data === undefined) return undefined;
        try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), data: data })); } catch (e) { /* 何もしない */ }
        return data;
      });
  }

  // 閉じる。終わったか 1 分ごとに確かめて、終わったら開き直す
  function close(m) {
    if (document.querySelector(".skm-closed")) return;
    document.documentElement.classList.add("skm-locked");
    var screen = renderClosed(m);
    document.body.appendChild(screen);
    // うしろのページを、読み上げやキーボードでもさわれないようにする
    Array.prototype.forEach.call(document.body.children, function (c) { if (c !== screen) c.setAttribute("inert", ""); });
    var timer = setInterval(function () {
      load(true).then(function (next) {
        if (next === undefined) return; // つながらないときは、閉じたまま次を待つ
        var still = list(next).some(function (x) { return live(x, Date.now()) && closesThisPage(x, location.pathname); });
        if (!still) { clearInterval(timer); location.reload(); }
      });
    }, RECHECK_MS);
  }

  function show(data) {
    var path = location.pathname, now = Date.now();
    var items = list(data).filter(function (m) { return live(m, now); });
    var closing = skipping() ? null : items.filter(function (m) { return closesThisPage(m, path); })[0];
    if (closing) { close(closing); return; }
    var gone = dismissed();
    var banners = items.filter(function (m) { return m.message && forThisPage(m, path) && gone.indexOf(key(m)) < 0; });
    if (!banners.length || document.querySelector(".skm")) return;
    var frag = document.createDocumentFragment();
    banners.forEach(function (m) { frag.appendChild(render(m, true)); });
    document.body.insertBefore(frag, document.body.firstChild);
  }

  window.SKMaintenance = { render: render, renderClosed: renderClosed, live: live, list: list, SERVICE_PATHS: SERVICE_PATHS };
  var me = document.currentScript;
  if (me && me.hasAttribute("data-manual")) return;
  // LINE のミニアプリ・埋め込みでは出さない
  if (/[?&](embed|line)\b/.test(location.search)) return;
  // ?maintenance=skip … 閉じているあいだに自分で確かめる（このタブだけ）
  if (/[?&]maintenance=skip\b/.test(location.search)) { try { sessionStorage.setItem(SKIP_KEY, "1"); } catch (e) { /* 何もしない */ } }
  var start = function () { load(false).then(show); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
