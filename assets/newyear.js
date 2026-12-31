// SK Hub お正月（2027-01-01 00:00:00 JST 〜 2027-01-03 23:59:59 JST の 3 日間）のあいさつ
//   assets/site.js の最後で import() され、期間の中だけ動く（見た目は assets/newyear.css。これも期間の中だけ読む）。
//   ・トップ以外のページは、ヘッダーのすぐ下にスリムな帯。右端の「閉じる」で、同じタブ（sessionStorage）のあいだだけ閉じる
//   ・トップ（/ ・/kr/ ・/cn/ ・/tw/ ・/eu/ ・/global/。どれも同じ index.html）では帯は出さず、ヒーロー（.bx-hero）の直前に
//     独立した「賀正カード」を 1 枚置く（普段のヒーローには触らない）。閉じるはこのカードの ×
//   ・ことばは 5 言語（ja / en / ko / zh-CN / zh-TW）。window.SKI18N.lang（assets/i18n.js）→ <html lang> の順に見る
//   ・手元で見るとき: URL に ?newyear=1 を付けると期間の外でも出す（閉じた印は無視する）。?newyear=0 で期間の中でも出さない
//   ・期間の外は <link> も要素も作らない（レイアウトに何も足さない）
//   assets/newyear.test.mjs が、時刻の境目・?newyear=・言語・トップの判定と、ことばの中身を確かめる
(function (g) {
  "use strict";

  // 2027-01-01 00:00:00 JST から 2027-01-03 23:59:59 JST まで（END はその次の時刻。END ちょうどは含まない）
  var START = Date.parse("2027-01-01T00:00:00+09:00");
  var END = Date.parse("2027-01-04T00:00:00+09:00");
  var CLOSE_KEY = "sk_newyear_2027_closed";
  var LANGS = ["ja", "en", "ko", "zh-CN", "zh-TW"];

  var TEXT = {
    ja: {
      label: "新年のごあいさつ",
      bar: "2027年　明けましておめでとうございます。本年も SK Hub をよろしくお願いいたします。",
      breakAfter: "明けましておめでとうございます。",
      date: "2027 · 元日",
      greet: "明けましておめでとうございます",
      msg: "本年も SK Hub をよろしくお願いいたします。",
      close: "閉じる"
    },
    en: {
      label: "New Year greeting",
      bar: "Happy New Year 2027. Thank you for using SK Hub — we look forward to your continued support this year.",
      date: "2027 · New Year's Day",
      greet: "Happy New Year",
      msg: "Thank you for using SK Hub — we look forward to your continued support this year.",
      close: "Close"
    },
    ko: {
      label: "새해 인사",
      bar: "2027년 새해 복 많이 받으세요. 올해도 SK Hub를 잘 부탁드립니다.",
      date: "2027 · 새해 첫날",
      greet: "새해 복 많이 받으세요",
      msg: "올해도 SK Hub를 잘 부탁드립니다.",
      close: "닫기"
    },
    "zh-CN": {
      label: "新年问候",
      bar: "2027年新年快乐。感谢您使用 SK Hub，新的一年也请多多关照。",
      breakAfter: "2027年新年快乐。",
      date: "2027 · 元旦",
      greet: "新年快乐",
      msg: "感谢您使用 SK Hub，新的一年也请多多关照。",
      close: "关闭"
    },
    "zh-TW": {
      label: "新年問候",
      bar: "2027年新年快樂。感謝您使用 SK Hub，新的一年也請多多指教。",
      breakAfter: "2027年新年快樂。",
      date: "2027 · 元旦",
      greet: "新年快樂",
      msg: "感謝您使用 SK Hub，新的一年也請多多指教。",
      close: "關閉"
    }
  };

  // ?newyear=1 … 期間の外でも出す / ?newyear=0 … 期間の中でも出さない。ほかの値は見ない
  function override(search) {
    try {
      var v = new URLSearchParams(search || "").get("newyear");
      if (v === "1") return true;
      if (v === "0") return false;
    } catch (e) { /* 読めなければ時刻だけで決める */ }
    return null;
  }

  // now（ミリ秒）と URL の ?newyear= から、出すかどうかを決める
  //   { show: true, forced: true } … ?newyear=1 で出している（閉じた印を無視してよい）
  function resolveMode(now, search) {
    var forced = override(search);
    if (forced === true) return { show: true, forced: true };
    if (forced === false) return { show: false, forced: false };
    return { show: now >= START && now < END, forced: false };
  }

  // 言語の名前を 5 つのうちのどれかに。わからなければ日本語
  function normalizeLang(tag) {
    var s = String(tag || "").trim().replace(/_/g, "-").toLowerCase();
    if (!s) return "ja";
    if (s === "ko" || s.indexOf("ko-") === 0) return "ko";
    if (s === "zh-tw" || s === "zh-hk" || s === "zh-mo" || s.indexOf("zh-hant") === 0 || s.indexOf("zh-tw-") === 0) return "zh-TW";
    if (s === "zh" || s === "zh-cn" || s === "zh-sg" || s.indexOf("zh-hans") === 0 || s.indexOf("zh-cn-") === 0) return "zh-CN";
    if (s === "en" || s.indexOf("en-") === 0) return "en";
    if (s === "ja" || s.indexOf("ja-") === 0) return "ja";
    return "ja";
  }

  // トップのページ（地域の /kr/ なども同じ index.html）
  function isTopPath(pathname) {
    return /^\/(?:(?:kr|cn|tw|eu|global)(?:\/|$))?(?:index\.html)?$/.test(String(pathname || "/"));
  }

  // ---------- ここから下はブラウザで動かす ----------
  function isClosed() {
    try { return sessionStorage.getItem(CLOSE_KEY) === "1"; } catch (e) { return false; }
  }
  function markClosed() {
    try { sessionStorage.setItem(CLOSE_KEY, "1"); } catch (e) { /* 保存できなくても、この画面では閉じる */ }
  }

  function currentLang() {
    var tag = (g.SKI18N && g.SKI18N.lang) || (typeof document !== "undefined" && document.documentElement.lang) || "ja";
    return normalizeLang(tag);
  }

  // 見た目（/assets/newyear.css）を読む。読めたら true、読めなければ false（形のない文字だけを出さない）
  function loadCss() {
    return new Promise(function (resolve) {
      if (typeof document === "undefined") { resolve(false); return; }
      if (document.querySelector("link[data-sk-newyear]")) { resolve(true); return; }
      var link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "/assets/newyear.css";
      link.setAttribute("data-sk-newyear", "");
      link.addEventListener("load", function () { resolve(true); });
      link.addEventListener("error", function () { resolve(false); });
      (document.head || document.documentElement).appendChild(link);
    });
  }

  function el(tag, className, text) {
    var n = document.createElement(tag);
    if (className) n.className = className;
    if (text != null) n.textContent = text;
    return n;
  }

  // 全ページ共通の帯。ヘッダーのすぐ後（ふつうの流れ）に置くので、ヘッダーの高さの計算（body の padding-top）はそのまま
  function renderBar(lang) {
    if (document.querySelector(".sk-ny-bar")) return;
    var tx = TEXT[lang];
    var bar = el("aside", "sk-ny-bar");
    bar.setAttribute("role", "note");
    bar.setAttribute("aria-label", tx.label);
    bar.setAttribute("lang", lang);
    var inner = el("div", "sk-ny-bar-in");
    var mark = el("span", "sk-ny-bar-mark");
    mark.setAttribute("aria-hidden", "true");
    inner.appendChild(mark);
    // 日本語・中国語は文の切れ目で折り返す（狭い画面では「。」のあとに <br>。広い画面では <br> を出さないので 1 行のまま）
    var msg = el("p", "sk-ny-bar-msg");
    var at = tx.breakAfter ? tx.bar.indexOf(tx.breakAfter) : -1;
    var cut = at >= 0 ? at + tx.breakAfter.length : 0;
    if (cut > 0 && cut < tx.bar.length) {
      msg.appendChild(document.createTextNode(tx.bar.slice(0, cut)));
      var br = document.createElement("br");
      br.className = "sk-ny-bar-br";
      msg.appendChild(br);
      msg.appendChild(document.createTextNode(tx.bar.slice(cut)));
    } else {
      msg.textContent = tx.bar;
    }
    inner.appendChild(msg);
    var btn = el("button", "sk-ny-bar-close");
    btn.type = "button";
    btn.setAttribute("aria-label", tx.close);
    btn.title = tx.close;
    btn.addEventListener("click", function () {
      markClosed();
      bar.remove();
    });
    inner.appendChild(btn);
    bar.appendChild(inner);

    var header = document.querySelector("body > header.site-header");
    if (header && header.parentNode) header.parentNode.insertBefore(bar, header.nextSibling);
    else document.body.insertBefore(bar, document.body.firstChild);
  }

  // トップの賀正カード: 普段のヒーロー（.bx-hero）には 1px も触らず、その直前に独立した 1 枚のカードを置く
  //   中身は 3 つ（日付・あいさつ・ひとこと）と、右端の「閉じる」。置けたら true
  function renderCard(lang) {
    var hero = document.querySelector(".bx-hero");
    if (!hero || !hero.parentNode) return false;
    if (document.querySelector(".sk-ny-card")) return true;
    var tx = TEXT[lang];
    var card = el("aside", "sk-ny-card");
    card.setAttribute("role", "note");
    card.setAttribute("aria-label", tx.label);
    card.setAttribute("lang", lang);
    var inner = el("div", "sk-ny-card-in");
    var rule = el("span", "sk-ny-card-rule");
    rule.setAttribute("aria-hidden", "true");
    inner.appendChild(rule);
    inner.appendChild(el("p", "sk-ny-card-date", tx.date));
    inner.appendChild(el("p", "sk-ny-card-greet", tx.greet));
    inner.appendChild(el("p", "sk-ny-card-msg", tx.msg));
    var btn = el("button", "sk-ny-card-close");
    btn.type = "button";
    btn.setAttribute("aria-label", tx.close);
    btn.title = tx.close;
    btn.addEventListener("click", function () {
      markClosed();
      card.remove();
    });
    inner.appendChild(btn);
    card.appendChild(inner);
    hero.parentNode.insertBefore(card, hero);
    return true;
  }

  function start() {
    if (typeof document === "undefined" || typeof location === "undefined") return;
    var mode = resolveMode(Date.now(), location.search);
    if (!mode.show) return;
    if (!mode.forced && isClosed()) return;
    var lang = currentLang();
    var top = isTopPath(location.pathname);
    loadCss().then(function (ok) {
      if (!ok) return;
      // トップは賀正カードに一本化（帯は出さない）。カードを置ける場所が無ければ、帯に落とす
      if (top && renderCard(lang)) return;
      renderBar(lang);
    });
  }

  var api = {
    START: START, END: END, CLOSE_KEY: CLOSE_KEY, LANGS: LANGS, TEXT: TEXT,
    resolveMode: resolveMode, normalizeLang: normalizeLang, isTopPath: isTopPath,
    renderBar: renderBar, renderCard: renderCard, start: start
  };
  g.SK_NEWYEAR = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
    else start();
  }
})(typeof window !== "undefined" ? window : globalThis);
