// SK Hub お正月（2027-01-01 00:00:00 JST 〜 2027-01-03 23:59:59 JST の 3 日間）のあいさつ
//   assets/site.js の最後で import() され、期間の中だけ動く（見た目は assets/newyear.css。これも期間の中だけ読む）。
//   ・トップ以外のページは、ヘッダーのすぐ下にスリムな帯。右端の「閉じる」で、同じタブ（sessionStorage）のあいだだけ閉じる
//   ・トップ（/ ・/kr/ ・/cn/ ・/tw/ ・/eu/ ・/global/。どれも同じ index.html）では帯は出さず、ヒーロー（.bx-hero）の直前に
//     画面幅いっぱいの「賀正ヒーロー」（.sk-ny-hero）を 1 枚置く（普段のヒーローには触らない）。
//     初日の出の円・金の光線・雲海の曲線は、この場で組む軽量なインライン SVG（外部画像なし）。閉じるは右上の丸い ×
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
  var YEAR = "2027";
  var PARTICLE_COUNT = 16;

  var TEXT = {
    ja: {
      label: "新年のごあいさつ",
      bar: "2027年　明けましておめでとうございます。本年も SK Hub をよろしくお願いいたします。",
      breakAfter: "明けましておめでとうございます。",
      badge: "元日 · 1月1日〜3日",
      greet: "明けましておめでとうございます",
      msg: "本年も SK Hub をよろしくお願いいたします。",
      seal: "賀正",
      close: "閉じる"
    },
    en: {
      label: "New Year greeting",
      bar: "Happy New Year 2027. Thank you for using SK Hub — we look forward to your continued support this year.",
      badge: "New Year's Day · Jan 1–3",
      greet: "Happy New Year",
      msg: "Thank you for using SK Hub — we look forward to your continued support this year.",
      close: "Close"
    },
    ko: {
      label: "새해 인사",
      bar: "2027년 새해 복 많이 받으세요. 올해도 SK Hub를 잘 부탁드립니다.",
      badge: "새해 첫날 · 1월 1일–3일",
      greet: "새해 복 많이 받으세요",
      msg: "올해도 SK Hub를 잘 부탁드립니다.",
      seal: "복",
      close: "닫기"
    },
    "zh-CN": {
      label: "新年问候",
      bar: "2027年新年快乐。感谢您使用 SK Hub，新的一年也请多多关照。",
      breakAfter: "2027年新年快乐。",
      badge: "元旦 · 1月1日–3日",
      greet: "新年快乐",
      msg: "感谢您使用 SK Hub，新的一年也请多多关照。",
      seal: "賀正",
      close: "关闭"
    },
    "zh-TW": {
      label: "新年問候",
      bar: "2027年新年快樂。感謝您使用 SK Hub，新的一年也請多多指教。",
      breakAfter: "2027年新年快樂。",
      badge: "元旦 · 1月1日–3日",
      greet: "新年快樂",
      msg: "感謝您使用 SK Hub，新的一年也請多多指教。",
      seal: "賀正",
      close: "關閉"
    }
  };

  // ゆっくり舞う金の光粒（12〜18 個）。x / y はヒーローの中の位置（%）、s は大きさ（px）、d は一周（秒）、delay は負の値（最初から途中の位置にいる）
  var PARTICLES = [
    { x: 5, y: 8, s: 3.0, d: 15, delay: -2, drift: 24, o: 0.55 },
    { x: 13, y: 38, s: 2.0, d: 18, delay: -11, drift: -18, o: 0.4 },
    { x: 22, y: 16, s: 2.6, d: 13, delay: -6, drift: 20, o: 0.5 },
    { x: 30, y: 62, s: 3.4, d: 19, delay: -15, drift: -26, o: 0.35 },
    { x: 38, y: 6, s: 2.2, d: 16, delay: -8, drift: 16, o: 0.5 },
    { x: 46, y: 30, s: 2.8, d: 14, delay: -4, drift: 22, o: 0.45 },
    { x: 53, y: 54, s: 2.0, d: 17, delay: -13, drift: -20, o: 0.4 },
    { x: 59, y: 10, s: 3.2, d: 12, delay: -1, drift: 18, o: 0.55 },
    { x: 64, y: 78, s: 2.4, d: 18, delay: -9, drift: 24, o: 0.3 },
    { x: 70, y: 24, s: 2.0, d: 15, delay: -6, drift: -16, o: 0.5 },
    { x: 76, y: 48, s: 3.0, d: 13, delay: -10, drift: 20, o: 0.45 },
    { x: 82, y: 12, s: 2.4, d: 17, delay: -3, drift: -22, o: 0.5 },
    { x: 87, y: 36, s: 2.0, d: 14, delay: -12, drift: 18, o: 0.4 },
    { x: 91, y: 66, s: 3.2, d: 16, delay: -7, drift: -24, o: 0.4 },
    { x: 95, y: 18, s: 2.6, d: 19, delay: -16, drift: 16, o: 0.45 },
    { x: 68, y: 66, s: 1.8, d: 20, delay: -5, drift: 14, o: 0.35 }
  ];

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

  var SVG_NS = "http://www.w3.org/2000/svg";
  function svgEl(tag, attrs) {
    var n = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (var k in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, k)) n.setAttribute(k, attrs[k]);
      }
    }
    return n;
  }

  function round2(n) { return Math.round(n * 100) / 100; }

  // 初日の出の円と金の光線（600 × 600 の正方形。置き場所と大きさは CSS の .sk-ny-sun）
  function buildSun() {
    var svg = svgEl("svg", {
      "class": "sk-ny-sun-svg", viewBox: "0 0 600 600",
      "aria-hidden": "true", focusable: "false"
    });
    var defs = svgEl("defs");

    var disc = svgEl("radialGradient", { id: "sk-ny-sun-disc", cx: "50%", cy: "40%", r: "66%" });
    [
      ["0%", "#fff8e2"], ["30%", "#ffe8b0"], ["58%", "#f4c172"],
      ["82%", "#e29a4f"], ["100%", "#cf7b39"]
    ].forEach(function (s) {
      disc.appendChild(svgEl("stop", { offset: s[0], "stop-color": s[1] }));
    });

    var halo = svgEl("radialGradient", { id: "sk-ny-sun-halo", cx: "50%", cy: "50%", r: "50%" });
    [
      ["0%", "#ffd892", "0.46"], ["40%", "#f2b062", "0.22"],
      ["72%", "#d97a45", "0.07"], ["100%", "#d97a45", "0"]
    ].forEach(function (s) {
      halo.appendChild(svgEl("stop", { offset: s[0], "stop-color": s[1], "stop-opacity": s[2] }));
    });

    defs.appendChild(disc);
    defs.appendChild(halo);
    svg.appendChild(defs);

    // 外側の光の暈
    svg.appendChild(svgEl("circle", { cx: "300", cy: "300", r: "296", fill: "url(#sk-ny-sun-halo)" }));

    // 幾重もの細い金の輪
    [
      ["286", ".26"], ["262", ".16"], ["236", ".22"]
    ].forEach(function (ring) {
      svg.appendChild(svgEl("circle", {
        cx: "300", cy: "300", r: ring[0], fill: "none",
        stroke: "#e8c98a", "stroke-width": "1", "stroke-opacity": ring[1]
      }));
    });

    // 放射する金の光線（36 本。3 本に 1 本を長く、濃く）
    var rays = svgEl("g", { stroke: "#e8c98a", "stroke-width": "1", "stroke-linecap": "round", fill: "none" });
    for (var i = 0; i < 36; i++) {
      var a = (i * 10) * Math.PI / 180;
      var long = i % 3 === 0;
      var r1 = long ? 204 : 212;
      var r2 = long ? 292 : 254;
      rays.appendChild(svgEl("line", {
        x1: round2(300 + Math.cos(a) * r1), y1: round2(300 + Math.sin(a) * r1),
        x2: round2(300 + Math.cos(a) * r2), y2: round2(300 + Math.sin(a) * r2),
        "stroke-opacity": long ? ".42" : ".2"
      }));
    }
    svg.appendChild(rays);

    // 朝日の円
    svg.appendChild(svgEl("circle", { cx: "300", cy: "300", r: "170", fill: "url(#sk-ny-sun-disc)" }));
    svg.appendChild(svgEl("circle", {
      cx: "300", cy: "300", r: "170", fill: "none",
      stroke: "#fff0cf", "stroke-width": "1", "stroke-opacity": ".55"
    }));
    svg.appendChild(svgEl("circle", {
      cx: "300", cy: "300", r: "152", fill: "none",
      stroke: "#fff3d9", "stroke-width": ".8", "stroke-opacity": ".32"
    }));
    return svg;
  }

  // 地平線・雲海の曲線・たなびく雲（横いっぱいの 1440 × 240。preserveAspectRatio="none" で幅に合わせ、線は non-scaling-stroke で 1px のまま）
  function buildHorizon() {
    var svg = svgEl("svg", {
      "class": "sk-ny-horizon", viewBox: "0 0 1440 240",
      preserveAspectRatio: "none", "aria-hidden": "true", focusable: "false"
    });
    var gold = "#e8c98a";
    var horizon = svgEl("line", {
      x1: "0", y1: "120", x2: "1440", y2: "120",
      stroke: gold, "stroke-width": "1", "stroke-opacity": ".42",
      "vector-effect": "non-scaling-stroke"
    });
    svg.appendChild(horizon);

    // 雲海を思わせる浅い幾何学カーブ
    [
      ["M0 132 C 160 116, 280 116, 420 132 S 680 150, 840 132 S 1100 116, 1240 132 S 1400 142, 1440 132", ".30"],
      ["M0 152 C 200 134, 360 170, 560 152 S 880 170, 1080 152 S 1340 168, 1440 150", ".22"],
      ["M0 176 C 240 152, 420 190, 660 176 S 980 196, 1200 176 S 1380 188, 1440 178", ".15"],
      ["M0 204 C 280 180, 520 220, 800 204 S 1160 224, 1440 200", ".10"]
    ].forEach(function (w) {
      svg.appendChild(svgEl("path", {
        d: w[0], fill: "none", stroke: gold, "stroke-width": "1",
        "stroke-opacity": w[1], "vector-effect": "non-scaling-stroke"
      }));
    });

    // たなびく金の雲（細い丸線）
    [
      ["M104 66 H236", "3", ".20"], ["M158 78 H262", "2", ".14"],
      ["M1150 50 H1312", "3", ".18"], ["M1216 62 H1330", "2", ".12"],
      ["M70 96 H170", "2", ".12"]
    ].forEach(function (c) {
      svg.appendChild(svgEl("path", {
        d: c[0], fill: "none", stroke: gold, "stroke-width": c[1],
        "stroke-linecap": "round", "stroke-opacity": c[2],
        "vector-effect": "non-scaling-stroke"
      }));
    });
    return svg;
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

  // トップの賀正ヒーロー: 普段のヒーロー（.bx-hero）には 1px も触らず、その直前に画面幅いっぱいの 1 枚を置く
  //   置けたら true。中身は 賀正のビジュアル（太陽・地平線・光の粒）と、ことば（バッジ・2027・あいさつ・ひとこと・印）と、右上の閉じる
  function renderHero(lang) {
    var hero = document.querySelector(".bx-hero");
    if (!hero || !hero.parentNode) return false;
    if (document.querySelector(".sk-ny-hero")) return true;
    var tx = TEXT[lang];

    var sec = el("section", "sk-ny-hero");
    sec.setAttribute("role", "note");
    sec.setAttribute("aria-label", tx.label);
    sec.setAttribute("lang", lang);

    // ビジュアル（読み上げない）
    var scene = el("div", "sk-ny-scene");
    scene.setAttribute("aria-hidden", "true");

    var sun = el("div", "sk-ny-sun");
    sun.appendChild(buildSun());
    scene.appendChild(sun);

    scene.appendChild(buildHorizon());

    var particles = el("div", "sk-ny-particles");
    for (var i = 0; i < PARTICLES.length; i++) {
      var p = PARTICLES[i];
      var dot = document.createElement("i");
      dot.className = "sk-ny-particle";
      dot.style.setProperty("--x", p.x + "%");
      dot.style.setProperty("--y", p.y + "%");
      dot.style.setProperty("--s", p.s + "px");
      dot.style.setProperty("--d", p.d + "s");
      dot.style.setProperty("--delay", p.delay + "s");
      dot.style.setProperty("--drift", p.drift + "px");
      dot.style.setProperty("--o", String(p.o));
      particles.appendChild(dot);
    }
    scene.appendChild(particles);
    sec.appendChild(scene);

    // ことば
    var inner = el("div", "sk-ny-hero-in");
    var copy = el("div", "sk-ny-hero-copy");

    var badge = el("p", "sk-ny-badge");
    var badgeDot = el("span", "sk-ny-badge-dot");
    badgeDot.setAttribute("aria-hidden", "true");
    badge.appendChild(badgeDot);
    badge.appendChild(document.createTextNode(tx.badge));
    copy.appendChild(badge);

    copy.appendChild(el("p", "sk-ny-year", YEAR));
    copy.appendChild(el("p", "sk-ny-greet", tx.greet));
    copy.appendChild(el("p", "sk-ny-msg", tx.msg));
    inner.appendChild(copy);

    if (tx.seal) {
      var seal = el("span", "sk-ny-seal");
      seal.setAttribute("aria-hidden", "true");
      seal.appendChild(el("span", "sk-ny-seal-text", tx.seal));
      inner.appendChild(seal);
    }

    var btn = el("button", "sk-ny-hero-close");
    btn.type = "button";
    btn.setAttribute("aria-label", tx.close);
    btn.title = tx.close;
    btn.addEventListener("click", function () {
      markClosed();
      sec.remove();
    });
    inner.appendChild(btn);
    sec.appendChild(inner);

    hero.parentNode.insertBefore(sec, hero);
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
      // トップは賀正ヒーローに一本化（帯は出さない）。置ける場所が無ければ、帯に落とす
      if (top && renderHero(lang)) return;
      renderBar(lang);
    });
  }

  var api = {
    START: START, END: END, CLOSE_KEY: CLOSE_KEY, LANGS: LANGS, TEXT: TEXT, YEAR: YEAR,
    PARTICLE_COUNT: PARTICLE_COUNT, PARTICLES: PARTICLES,
    resolveMode: resolveMode, normalizeLang: normalizeLang, isTopPath: isTopPath,
    renderBar: renderBar, renderHero: renderHero, start: start
  };
  g.SK_NEWYEAR = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
    else start();
  }
})(typeof window !== "undefined" ? window : globalThis);
