// ステータスページの HTML・CSS・JS・アイコン。
// Sky Gureum（白面＋1px の線・角丸 24〜28px・影なし・ライト専用・ピルボタン・
// Google Sans Flex + Noto Sans JP 300）に合わせた、単体で完結するページ。

const MARK_DEFS = `<svg class="mark-defs" width="0" height="0" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="sk-g-top" gradientUnits="userSpaceOnUse" x1="22.34" y1="67" x2="233.66" y2="67"><stop offset="0" stop-color="#0037b8"/><stop offset=".5" stop-color="#3e82ff"/><stop offset="1" stop-color="#8ccfff"/></linearGradient>
    <linearGradient id="sk-g-right" gradientUnits="userSpaceOnUse" x1="233.66" y1="67" x2="128" y2="250"><stop offset="0" stop-color="#0037b8"/><stop offset=".5" stop-color="#3e82ff"/><stop offset="1" stop-color="#8ccfff"/></linearGradient>
    <linearGradient id="sk-g-left" gradientUnits="userSpaceOnUse" x1="128" y1="250" x2="22.34" y2="67"><stop offset="0" stop-color="#0037b8"/><stop offset=".5" stop-color="#3e82ff"/><stop offset="1" stop-color="#8ccfff"/></linearGradient>
    <clipPath id="sk-ring"><path clip-rule="evenodd" d="M 114.14 14 Q 128 6 141.86 14 L 219.8 59 Q 233.66 67 233.66 83 L 233.66 173 Q 233.66 189 219.8 197 L 141.86 242 Q 128 250 114.14 242 L 36.2 197 Q 22.34 189 22.34 173 L 22.34 83 Q 22.34 67 36.2 59 Z M 120.21 85.5 Q 128 81 135.79 85.5 L 160.91 100 Q 168.7 104.5 168.7 113.5 L 168.7 142.5 Q 168.7 151.5 160.91 156 L 135.79 170.5 Q 128 175 120.21 170.5 L 95.09 156 Q 87.3 151.5 87.3 142.5 L 87.3 113.5 Q 87.3 104.5 95.09 100 Z"/></clipPath>
  </defs>
</svg>`;

const MARK = (size, cls) => `<svg class="${cls || "mark"}" viewBox="0 0 256 256" width="${size}" height="${size}" aria-hidden="true" focusable="false"><g clip-path="url(#sk-ring)"><polygon fill="url(#sk-g-top)" points="22.34 67 128 6 233.66 67 168.7 104.5 128 81 87.3 104.5"/><polygon fill="url(#sk-g-right)" points="233.66 67 233.66 189 128 250 128 175 168.7 151.5 168.7 104.5"/><polygon fill="url(#sk-g-left)" points="128 250 22.34 189 22.34 67 87.3 104.5 87.3 151.5 128 175"/></g></svg>`;

export function renderHtml() {
  return `<!doctype html>
<html lang="ja" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>システム稼働状況 | SK</title>
  <meta name="description" content="SK のサイトとアプリ、SK Hub Systems がいま動いているかを確認できる稼働状況ページです。">
  <meta name="theme-color" content="#ffffff">
  <link rel="canonical" href="https://status.sk-hub.jp/">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="SK">
  <meta property="og:locale" content="ja_JP">
  <meta property="og:title" content="システム稼働状況 | SK">
  <meta property="og:description" content="SK のサイトとアプリ、SK Hub Systems がいま動いているかを確認できる稼働状況ページです。">
  <meta property="og:url" content="https://status.sk-hub.jp/">
  <meta property="og:image" content="https://sk-hub.jp/assets/og.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Google+Sans+Flex:wght@300;400;500&amp;family=Noto+Sans+JP:wght@300;400;500&amp;display=swap">
  <link rel="stylesheet" href="/style.css">
  <script src="/app.js" defer></script>
</head>
<body>
  ${MARK_DEFS}
  <a class="skip" href="#main">本文へ移動</a>
  <header class="site-header">
    <div class="wrap">
      <a class="logo" href="https://sk-hub.jp/" aria-label="SK Hub ホーム">
        ${MARK(26)}
        <span class="logo-name">SK Hub</span><span class="logo-sub">Status</span>
      </a>
      <nav class="nav" aria-label="サイトのリンク">
        <a href="https://sk-hub.jp/">SK Hub</a>
        <a href="https://support.sk-hub.jp/">サポート</a>
      </nav>
    </div>
  </header>

  <main id="main">
    <section class="hero">
      <div class="wrap">
        <p class="eyebrow">Status</p>
        <h1>システム稼働状況</h1>
        <p class="lead">SK のサイトとアプリ、SK Hub Systems がいま動いているかを、ここで確かめられます。ページは 1 分ごとに自動で更新します。</p>
      </div>
    </section>

    <div class="wrap content">
      <section class="summary" data-summary data-state="checking" aria-live="polite">
        <span class="dot-wrap" aria-hidden="true"><span class="dot"></span></span>
        <div class="summary-text">
          <strong data-summary-text>確認しています…</strong>
          <small>最終確認: <span data-checked>—</span></small>
        </div>
        <button type="button" class="pill fill" data-refresh>更新</button>
      </section>

      <div class="error-card" data-error hidden role="alert">
        <div class="error-body">
          <strong data-error-title>状況を読み込めませんでした</strong>
          <p data-error-text>通信の状態を確かめて、少し待ってから「更新」を押してください。</p>
        </div>
        <button type="button" class="pill" data-retry>もう一度試す</button>
      </div>

      <div class="groups" data-groups aria-busy="true" aria-live="polite"></div>

      <noscript>
        <p class="noscript">このページを表示するには JavaScript を有効にしてください。いまの状況は <a href="/api/status">/api/status</a> でも確認できます。</p>
      </noscript>

      <section class="about" aria-labelledby="about-title">
        <h2 id="about-title">このページについて</h2>
        <ul>
          <li>このページは、sk-hub.jp（GitHub Pages）とは別の場所（Cloudflare）で動いています。sk-hub.jp が開けないときも、ここで様子を確認できます。</li>
          <li>確認は、このページのサーバーから各システムに接続して行っています。お使いのネットワークや地域によっては、表示と実際の使い心地が違うことがあります。</li>
          <li>応答に 2.5 秒以上かかったときは「遅延」、つながらないときは「停止」になります。ページは 1 分ごとに自動で更新します。</li>
          <li>メンテナンスや障害のお知らせは、<a href="https://support.sk-hub.jp/?type=news">サポートのお知らせ</a>をご覧ください。</li>
        </ul>
      </section>
    </div>
  </main>

  <footer class="site-footer">
    <div class="wrap">
      <div class="foot-top">
        <a class="foot-brand" href="https://sk-hub.jp/">${MARK(22)}<span>SK Hub</span><span class="logo-sub">Status</span></a>
        <nav class="foot-nav" aria-label="フッターのリンク">
          <a href="https://sk-hub.jp/">ホーム</a>
          <a href="https://support.sk-hub.jp/">サポート</a>
          <a href="https://support.sk-hub.jp/contact/">お問い合わせ</a>
          <a href="https://support.sk-hub.jp/?type=news">お知らせ</a>
          <a href="https://sk-hub.jp/policies/">利用規約・プライバシー</a>
        </nav>
      </div>
      <p class="copyright"><span>© 2026 SK</span><span>サーバー基盤: SK Hub Systems</span></p>
    </div>
  </footer>
</body>
</html>
`;
}

export const STYLE_CSS = `:root{
  --ink:#051766;--wash:#e1eff9;--sky:#c3e1f5;--signal:#3a9fe0;--link:#1d6fb8;--mute:#52618f;--line:#d5deee;
  --err:#ba1a1a;--err-bg:#fdecec;--err-line:#f0c7c7;--err-ink:#7a1212;
}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{
  margin:0;background:#fff;color:var(--ink);font-size:16px;line-height:1.85;font-weight:300;
  font-family:"Google Sans Flex","Noto Sans JP",system-ui,-apple-system,"Hiragino Kaku Gothic ProN","Yu Gothic",sans-serif;
  -webkit-font-smoothing:antialiased;overflow-wrap:anywhere;color-scheme:light;
}
a{color:inherit;text-decoration:none}
button{font:inherit}
h1,h2,p,ul{margin-top:0}
.mark-defs{position:absolute;width:0;height:0;overflow:hidden}
.mark{display:block;flex:none}
.skip{position:absolute;left:-9999px;top:0;background:var(--ink);color:#fff;padding:10px 18px;border-radius:0 0 16px 0;z-index:10;font-size:14px}
.skip:focus{left:0}
.wrap{max-width:960px;margin:0 auto;padding:0 24px}

/* ヘッダー */
.site-header{border-bottom:1px solid var(--line);background:#fff}
.site-header .wrap{display:flex;align-items:center;justify-content:space-between;gap:8px 14px;min-height:64px;flex-wrap:wrap;padding-top:8px;padding-bottom:8px}
.logo,.foot-brand{display:inline-flex;align-items:center;gap:9px;font-size:16px;font-weight:500;line-height:1.3}
.logo-sub{font-weight:300;color:var(--mute);font-size:13px;letter-spacing:.01em}
.nav{display:flex;align-items:center;gap:18px;font-size:14px}
.nav a,.foot-nav a{padding:4px 0;border-bottom:1px solid transparent;transition:opacity .2s}
.nav a:hover,.foot-nav a:hover{opacity:.65}
.nav a:focus-visible,.foot-nav a:focus-visible{outline:2px solid var(--ink);outline-offset:3px;border-radius:6px}

/* 見出しの帯 */
.hero{background:var(--wash);padding:52px 0 46px}
.eyebrow{margin:0 0 12px;font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:var(--mute);line-height:1.4}
.hero h1{margin:0;font-weight:300;font-size:clamp(32px,6vw,54px);line-height:1.2;letter-spacing:-.005em}
.lead{margin:16px 0 0;max-width:640px;font-size:15px;line-height:1.95;color:var(--mute)}

.content{padding:28px 24px 0}

/* 全体のサマリー */
.summary{
  display:flex;align-items:center;gap:16px;flex-wrap:wrap;
  background:#fff;border:1px solid var(--line);border-radius:28px;padding:20px 26px;
}
.dot-wrap{flex:none;width:44px;height:44px;border-radius:50%;background:var(--wash);display:grid;place-items:center}
.dot{width:12px;height:12px;border-radius:50%;background:var(--ink);display:block}
.summary[data-state="slow"] .dot-wrap{background:#fff;box-shadow:inset 0 0 0 1px var(--line)}
.summary[data-state="slow"] .dot{background:var(--signal)}
.summary[data-state="down"] .dot-wrap{background:var(--err-bg)}
.summary[data-state="down"] .dot{background:var(--err)}
.summary[data-state="checking"] .dot-wrap{background:#fff;box-shadow:inset 0 0 0 1px var(--line)}
.summary[data-state="checking"] .dot{background:var(--signal);animation:sk-pulse 1.4s ease-in-out infinite}
@keyframes sk-pulse{0%,100%{opacity:1}50%{opacity:.28}}
.summary-text{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 200px}
.summary-text strong{font-weight:500;font-size:17px;line-height:1.5}
.summary-text small{font-size:13px;color:var(--mute);line-height:1.7}

.pill{
  display:inline-flex;align-items:center;justify-content:center;gap:8px;
  border-radius:999px;border:1px solid var(--ink);padding:11px 24px;min-height:44px;
  font-size:14px;font-weight:400;line-height:1.2;background:#fff;color:var(--ink);
  cursor:pointer;white-space:nowrap;transition:opacity .2s,background .2s;
}
.pill:hover{opacity:.82}
.pill.fill{background:var(--ink);color:#fff}
.pill[disabled]{opacity:.5;cursor:default}
.pill:focus-visible,.row-link:focus-visible,.about a:focus-visible,.noscript a:focus-visible{outline:2px solid var(--ink);outline-offset:2px;border-radius:999px}

/* 読み込みエラー */
.error-card{
  margin-top:14px;display:flex;gap:12px 18px;align-items:flex-start;flex-wrap:wrap;
  border:1px solid var(--err-line);background:var(--err-bg);color:var(--err-ink);
  border-radius:24px;padding:18px 22px;
}
.error-card[hidden]{display:none}
.error-body{flex:1 1 240px;min-width:0}
.error-card strong{display:block;font-weight:500;font-size:15px;line-height:1.6}
.error-card p{margin:4px 0 0;font-size:14px;line-height:1.85}
.error-card .pill{flex:none;border-color:var(--err-ink);color:var(--err-ink);background:#fff}

/* サービスごと */
.groups{margin-top:30px}
.group+.group{margin-top:38px}
.group h2{margin:0;font-weight:500;font-size:20px;line-height:1.4;display:flex;align-items:baseline;gap:10px}
.group h2 small{font-size:13px;color:var(--mute);font-weight:300}
.rows{list-style:none;margin:12px 0 0;padding:0;display:grid;gap:10px}
.row{border:1px solid var(--line);background:#fff;border-radius:24px;padding:18px 22px}
.row-top{display:flex;justify-content:space-between;align-items:flex-start;gap:8px 20px;flex-wrap:wrap}
.row-name{min-width:0;flex:1 1 220px}
.row-name strong{font-weight:500;font-size:16px;line-height:1.5}
.row-desc{margin:2px 0 0;font-size:13px;color:var(--mute);line-height:1.7}
.row-side{display:flex;align-items:center;gap:10px;flex-wrap:wrap;flex:none}
.ms{font-size:13px;color:var(--mute);font-variant-numeric:tabular-nums;line-height:1.5}
.badge{
  display:inline-flex;align-items:center;gap:6px;border-radius:999px;padding:5px 12px;
  font-size:13px;line-height:1.4;white-space:nowrap;border:1px solid var(--line);background:#fff;color:var(--ink);
}
.bdot{width:7px;height:7px;border-radius:50%;background:var(--ink);flex:none;display:block}
.row[data-state="ok"] .badge{background:var(--wash);border-color:var(--wash)}
.row[data-state="slow"] .badge .bdot{background:var(--signal)}
.row[data-state="down"] .badge{background:var(--err-bg);border-color:var(--err-line);color:var(--err-ink)}
.row[data-state="down"] .badge .bdot{background:var(--err)}
.row[data-state="checking"] .badge .bdot{background:var(--signal)}
.row-meta{margin-top:9px;display:flex;flex-wrap:wrap;gap:3px 16px;align-items:center;font-size:13px;color:var(--mute);line-height:1.75}
.row-link{color:var(--link);border-bottom:1px solid currentColor;line-height:1.4;transition:opacity .2s}
.row-link:hover{opacity:.7}

/* 履歴のバー（D1 を結び付けたときだけ出る） */
.bars{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:2px;height:26px;margin-top:12px}
.bar{border-radius:2px;background:var(--sky);min-width:0}
.bar.lv-none{background:var(--wash)}
.bar.lv-slow{background:var(--signal)}
.bar.lv-partial{background:var(--signal);opacity:.55}
.bar.lv-down{background:var(--err)}
.bars-foot{display:flex;justify-content:space-between;gap:8px;margin-top:6px;font-size:12px;color:var(--mute);line-height:1.5}
.bars-foot b{font-weight:500;color:var(--ink)}

.noscript{margin:20px 0 0;padding:16px 20px;border:1px solid var(--line);border-radius:24px;font-size:14px;color:var(--mute)}
.noscript a{color:var(--link);border-bottom:1px solid currentColor}

/* このページについて */
.about{margin-top:42px;border:1px solid var(--line);border-radius:28px;padding:22px 28px}
.about h2{margin:0 0 4px;font-weight:500;font-size:18px;line-height:1.5}
.about ul{list-style:none;margin:0;padding:0}
.about li{padding:12px 0;border-top:1px solid var(--line);font-size:14px;line-height:1.9;color:var(--mute)}
.about li:first-child{border-top:0}
.about a{color:var(--link);border-bottom:1px solid currentColor}

/* フッター */
.site-footer{margin-top:52px;border-top:1px solid var(--line);padding:26px 0 44px}
.foot-top{display:flex;justify-content:space-between;align-items:flex-start;gap:12px 24px;flex-wrap:wrap}
.foot-brand{font-size:15px;flex-wrap:wrap}
.foot-nav{display:flex;flex-wrap:wrap;gap:4px 18px;font-size:13px}
.copyright{margin:18px 0 0;font-size:12px;color:var(--mute);display:flex;flex-wrap:wrap;gap:2px 16px;line-height:1.7}

@media (max-width:560px){
  .wrap{padding-left:16px;padding-right:16px}
  .content{padding-left:16px;padding-right:16px}
  .hero{padding:38px 0 34px}
  .lead{font-size:14px}
  .summary{padding:18px 18px;border-radius:24px;gap:12px 14px}
  .summary .pill{width:100%}
  .dot-wrap{width:40px;height:40px}
  .row{padding:16px 16px}
  .row-side{width:100%;justify-content:flex-start}
  .about{padding:20px 18px}
  .group h2{font-size:18px}
  .bars{gap:1px}
  .site-footer{padding-bottom:36px}
}
@media (max-width:360px){
  .logo,.foot-brand{font-size:15px;gap:7px}
  .nav{gap:12px;font-size:13px}
  .logo-sub{font-size:12px}
}
@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{animation:none!important;transition:none!important}
}
`;

export const APP_JS = `(function () {
  "use strict";

  var REFRESH_MS = 60 * 1000;
  var COOLDOWN_MS = 30 * 1000;
  var LABELS = { ok: "正常", slow: "遅延", down: "停止", checking: "確認中" };
  var STATE_TEXT = {
    ok: "すべてのシステムは正常に動いています",
    slow: "一部のシステムの応答が遅くなっています",
    down: "一部のシステムで問題が起きています",
    checking: "確認しています…"
  };

  var $ = function (s) { return document.querySelector(s); };
  var summary = $("[data-summary]");
  var summaryText = $("[data-summary-text]");
  var checkedEl = $("[data-checked]");
  var refreshBtn = $("[data-refresh]");
  var groupsEl = $("[data-groups]");
  var errorBox = $("[data-error]");
  var errorTitle = $("[data-error-title]");
  var errorText = $("[data-error-text]");
  var retryBtn = $("[data-retry]");

  var data = null;
  var loading = false;
  var cooldownUntil = 0;
  var cooldownTimer = null;
  var lastLoadedAt = 0;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function fmtDateTime(ms) {
    try {
      return new Date(ms).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    } catch (e) { return "-"; }
  }
  function fmtTime(ms) {
    try {
      return new Date(ms).toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    } catch (e) { return "-"; }
  }
  function summaryState(d) {
    if (!d) return "checking";
    var hasSlow = false;
    for (var i = 0; i < d.groups.length; i++) {
      var items = d.groups[i].items || [];
      for (var j = 0; j < items.length; j++) {
        if (items[j].state === "down") return "down";
        if (items[j].state === "slow") hasSlow = true;
      }
    }
    return hasSlow ? "slow" : "ok";
  }
  function setSummary(state, text) {
    summary.setAttribute("data-state", state);
    if (summaryText.textContent !== text) summaryText.textContent = text;
  }
  function uptimeStr(days) {
    var up = 0, total = 0;
    for (var i = 0; i < days.length; i++) {
      var d = days[i];
      up += d.ok + d.slow; total += d.ok + d.slow + d.down;
    }
    if (!total) return null;
    var p = up / total * 100;
    if (p >= 100) return "100%";
    return (Math.floor(p * 100) / 100).toFixed(2) + "%";
  }
  function levelOf(d) {
    if (!d) return "lv-none";
    var total = d.ok + d.slow + d.down;
    if (!total) return "lv-none";
    if (d.down && d.down / total >= 0.05) return "lv-down";
    if (d.down) return "lv-partial";
    if (d.slow / total >= 0.25) return "lv-slow";
    return "lv-ok";
  }
  function addBars(li, item) {
    if (!item.days || !item.days.length) return;
    var bars = el("div", "bars");
    var up = uptimeStr(item.days);
    for (var i = 0; i < item.days.length; i++) {
      var d = item.days[i];
      var b = el("span", "bar " + levelOf(d));
      b.title = d.day;
      bars.appendChild(b);
    }
    bars.setAttribute("role", "img");
    bars.setAttribute("aria-label", item.name + " の過去 " + item.days.length + " 日: 稼働率 " + (up || "記録なし"));
    li.appendChild(bars);
    var foot = el("div", "bars-foot");
    foot.appendChild(el("span", null, item.days[0].day));
    var mid = el("span");
    if (up) { mid.appendChild(el("b", null, up)); mid.appendChild(document.createTextNode(" 稼働")); }
    else mid.textContent = "記録なし";
    foot.appendChild(mid);
    foot.appendChild(el("span", null, item.days[item.days.length - 1].day));
    li.appendChild(foot);
  }
  function renderGroups(d) {
    var frag = document.createDocumentFragment();
    for (var gi = 0; gi < d.groups.length; gi++) {
      var g = d.groups[gi];
      var sec = el("section", "group");
      var h2 = el("h2");
      h2.appendChild(document.createTextNode(g.name));
      h2.appendChild(el("small", null, g.items.length + " 件"));
      sec.appendChild(h2);
      var ul = el("ul", "rows");
      for (var ii = 0; ii < g.items.length; ii++) {
        var item = g.items[ii];
        var li = el("li", "row");
        li.setAttribute("data-state", item.state);
        li.setAttribute("data-id", item.id);
        var top = el("div", "row-top");
        var nm = el("div", "row-name");
        nm.appendChild(el("strong", null, item.name));
        if (item.desc) nm.appendChild(el("p", "row-desc", item.desc));
        top.appendChild(nm);
        var side = el("div", "row-side");
        side.appendChild(el("span", "ms", item.state === "down" ? "応答 —" : "応答 " + item.ms + " ms"));
        var badge = el("span", "badge");
        badge.appendChild(el("i", "bdot"));
        badge.appendChild(document.createTextNode(LABELS[item.state] || item.state));
        side.appendChild(badge);
        top.appendChild(side);
        li.appendChild(top);

        var meta = el("div", "row-meta");
        meta.appendChild(el("span", null, "最終確認 " + fmtTime(item.checkedAt)));
        if (item.note) meta.appendChild(el("span", "row-note", item.note));
        if (item.link) {
          var a = el("a", "row-link", item.linkLabel || "開く");
          a.href = item.link;
          a.target = "_blank";
          a.rel = "noopener";
          meta.appendChild(a);
        }
        li.appendChild(meta);
        addBars(li, item);
        ul.appendChild(li);
      }
      sec.appendChild(ul);
      frag.appendChild(sec);
    }
    groupsEl.replaceChildren(frag);
    groupsEl.removeAttribute("aria-busy");
  }
  function render() {
    if (!data) return;
    var st = summaryState(data);
    setSummary(st, STATE_TEXT[st]);
    checkedEl.textContent = data.checkedAt ? fmtDateTime(data.checkedAt) + " に確認" : "—";
    renderGroups(data);
  }
  function showError() {
    errorBox.hidden = false;
    retryBtn.hidden = false;
    if (data) {
      errorBox.setAttribute("data-kind", "stale");
      errorTitle.textContent = "最新の状況を読み込めませんでした";
      errorText.textContent = "表示しているのは " + fmtDateTime(data.checkedAt) + " 時点の情報です。少し待ってから「更新」を押してください。";
    } else {
      errorBox.setAttribute("data-kind", "empty");
      setSummary("down", "状況を読み込めませんでした");
      checkedEl.textContent = "—";
      errorTitle.textContent = "状況を読み込めませんでした";
      errorText.textContent = "通信の状態を確かめて、少し待ってから「更新」を押してください。読み込めないままのときは、SK Hub のサポートもご覧ください。";
      groupsEl.replaceChildren();
      groupsEl.removeAttribute("aria-busy");
    }
  }
  function updateRefreshButton() {
    var now = Date.now();
    if (loading) {
      refreshBtn.disabled = true;
      refreshBtn.textContent = "更新中…";
      return;
    }
    if (cooldownUntil > now) {
      var left = Math.ceil((cooldownUntil - now) / 1000);
      refreshBtn.disabled = true;
      refreshBtn.textContent = "更新（あと " + left + " 秒）";
      return;
    }
    refreshBtn.disabled = false;
    refreshBtn.textContent = "更新";
    if (cooldownTimer) { clearInterval(cooldownTimer); cooldownTimer = null; }
  }
  function startCooldown() {
    cooldownUntil = Date.now() + COOLDOWN_MS;
    if (cooldownTimer) clearInterval(cooldownTimer);
    cooldownTimer = setInterval(updateRefreshButton, 1000);
    updateRefreshButton();
  }
  function load(manual) {
    if (loading) return Promise.resolve();
    loading = true;
    updateRefreshButton();
    if (!data) {
      setSummary("checking", STATE_TEXT.checking);
      groupsEl.setAttribute("aria-busy", "true");
    }
    return fetch(manual ? "/api/status?refresh=1" : "/api/status", {
      cache: "no-store",
      headers: { "Accept": "application/json" }
    }).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    }).then(function (json) {
      if (!json || !Array.isArray(json.groups)) throw new Error("bad response");
      data = json;
      lastLoadedAt = Date.now();
      errorBox.hidden = true;
      render();
      if (manual) startCooldown();
    }).catch(function () {
      showError();
    }).then(function () {
      loading = false;
      updateRefreshButton();
    });
  }

  refreshBtn.addEventListener("click", function () { if (!refreshBtn.disabled) load(true); });
  retryBtn.addEventListener("click", function () { if (!loading) load(true); });
  setInterval(function () {
    if (!document.hidden && !loading) load(false);
  }, REFRESH_MS);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && !loading && Date.now() - lastLoadedAt >= REFRESH_MS) load(false);
  });
  load(false);
})();
`;

export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="fr-g-top" gradientUnits="userSpaceOnUse" x1="22.34" y1="67" x2="233.66" y2="67"><stop offset="0" stop-color="#0037b8"/><stop offset=".5" stop-color="#3e82ff"/><stop offset="1" stop-color="#8ccfff"/></linearGradient>
    <linearGradient id="fr-g-right" gradientUnits="userSpaceOnUse" x1="233.66" y1="67" x2="128" y2="250"><stop offset="0" stop-color="#0037b8"/><stop offset=".5" stop-color="#3e82ff"/><stop offset="1" stop-color="#8ccfff"/></linearGradient>
    <linearGradient id="fr-g-left" gradientUnits="userSpaceOnUse" x1="128" y1="250" x2="22.34" y2="67"><stop offset="0" stop-color="#0037b8"/><stop offset=".5" stop-color="#3e82ff"/><stop offset="1" stop-color="#8ccfff"/></linearGradient>
    <clipPath id="fr-ring"><path clip-rule="evenodd" d="M 114.14 14 Q 128 6 141.86 14 L 219.8 59 Q 233.66 67 233.66 83 L 233.66 173 Q 233.66 189 219.8 197 L 141.86 242 Q 128 250 114.14 242 L 36.2 197 Q 22.34 189 22.34 173 L 22.34 83 Q 22.34 67 36.2 59 Z M 120.21 85.5 Q 128 81 135.79 85.5 L 160.91 100 Q 168.7 104.5 168.7 113.5 L 168.7 142.5 Q 168.7 151.5 160.91 156 L 135.79 170.5 Q 128 175 120.21 170.5 L 95.09 156 Q 87.3 151.5 87.3 142.5 L 87.3 113.5 Q 87.3 104.5 95.09 100 Z"/></clipPath>
  </defs>
  <g clip-path="url(#fr-ring)">
    <polygon fill="url(#fr-g-top)" points="22.34 67 128 6 233.66 67 168.7 104.5 128 81 87.3 104.5"/>
    <polygon fill="url(#fr-g-right)" points="233.66 67 233.66 189 128 250 128 175 168.7 151.5 168.7 104.5"/>
    <polygon fill="url(#fr-g-left)" points="128 250 22.34 189 22.34 67 87.3 104.5 87.3 151.5 128 175"/>
  </g>
</svg>
`;

export const ROBOTS_TXT = "User-agent: *\nAllow: /\n";

export const NOT_FOUND_HTML = `<!doctype html>
<html lang="ja" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ページが見つかりません | SK</title>
<meta name="robots" content="noindex">
<meta name="theme-color" content="#ffffff">
<link rel="stylesheet" href="/style.css">
</head>
<body>
<main id="main">
  <section class="hero"><div class="wrap"><p class="eyebrow">404</p><h1>ページが見つかりません</h1>
  <p class="lead">お探しのページはありません。<a class="row-link" href="/">システム稼働状況へ戻る</a></p></div></section>
</main>
</body>
</html>
`;
