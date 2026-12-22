// ステータスページの HTML・CSS・JS・アイコン。
// Sky Gureum（白面＋1px の線・角丸 24〜28px・影なし・ライト専用・ピルボタン・
// Google Sans Flex + Noto Sans JP 300）に合わせた、単体で完結するページ。
// ・ヒーローは SK Hub 共通の空の帯（bg-sky）＋重ねる白いシート（/bg-sky.webp は Worker 自身が配る）
// ・日本語 / English の切り替え（?setlang=ja|en・localStorage・navigator.language）
// ・現行ページにあった 90 日バー・凡例・最近の停止・お知らせ帯を引き継ぐ

const MARK_DEFS = `<svg class="mark-defs" width="0" height="0" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="sk-g-top" gradientUnits="userSpaceOnUse" x1="22.34" y1="67" x2="233.66" y2="67"><stop offset="0" stop-color="#0037b8"/><stop offset=".5" stop-color="#3e82ff"/><stop offset="1" stop-color="#8ccfff"/></linearGradient>
    <linearGradient id="sk-g-right" gradientUnits="userSpaceOnUse" x1="233.66" y1="67" x2="128" y2="250"><stop offset="0" stop-color="#0037b8"/><stop offset=".5" stop-color="#3e82ff"/><stop offset="1" stop-color="#8ccfff"/></linearGradient>
    <linearGradient id="sk-g-left" gradientUnits="userSpaceOnUse" x1="128" y1="250" x2="22.34" y2="67"><stop offset="0" stop-color="#0037b8"/><stop offset=".5" stop-color="#3e82ff"/><stop offset="1" stop-color="#8ccfff"/></linearGradient>
    <clipPath id="sk-ring"><path clip-rule="evenodd" d="M 114.14 14 Q 128 6 141.86 14 L 219.8 59 Q 233.66 67 233.66 83 L 233.66 173 Q 233.66 189 219.8 197 L 141.86 242 Q 128 250 114.14 242 L 36.2 197 Q 22.34 189 22.34 173 L 22.34 83 Q 22.34 67 36.2 59 Z M 120.21 85.5 Q 128 81 135.79 85.5 L 160.91 100 Q 168.7 104.5 168.7 113.5 L 168.7 142.5 Q 168.7 151.5 160.91 156 L 135.79 170.5 Q 128 175 120.21 170.5 L 95.09 156 Q 87.3 151.5 87.3 142.5 L 87.3 113.5 Q 87.3 104.5 95.09 100 Z"/></clipPath>
  </defs>
</svg>`;

const MARK = (size, cls) => `<svg class="${cls || "mark"}" viewBox="0 0 256 256" width="${size}" height="${size}" aria-hidden="true" focusable="false"><g clip-path="url(#sk-ring)"><polygon fill="url(#sk-g-top)" points="22.34 67 128 6 233.66 67 168.7 104.5 128 81 87.3 104.5"/><polygon fill="url(#sk-g-right)" points="233.66 67 233.66 189 128 250 128 175 168.7 151.5 168.7 104.5"/><polygon fill="url(#sk-g-left)" points="128 250 22.34 189 22.34 67 87.3 104.5 87.3 151.5 128 175"/></g></svg>`;

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// 画面の文字（日本語・英語）。renderHtml と APP_JS の両方が同じ表を使う。
export const STR = {
  ja: {
    docTitle: "システム稼働状況 | SK",
    docDesc: "SK のサイトとアプリ、SK Hub Systems がいま動いているかを確認できる稼働状況ページです。",
    ogLocale: "ja_JP",
    skip: "本文へ移動",
    homeAria: "SK Hub ホーム",
    navAria: "サイトのリンク",
    navHome: "SK Hub",
    navSupport: "サポート",
    langAria: "言語",
    langJa: "日本語",
    langEn: "English",
    eyebrow: "Status",
    h1: "システム稼働状況",
    lead: "SK のサイトとアプリ、SK Hub Systems がいま動いているかを、ここで確かめられます。ページは 1 分ごとに自動で更新します。",
    summaryChecking: "確認しています…",
    lastCheckedLabel: "最終確認:",
    refresh: "更新",
    refreshing: "更新中…",
    refreshCooldown: "更新（あと {n} 秒）",
    stateOk: "すべてのシステムは正常に動いています",
    stateSlow: "一部のシステムの応答が遅くなっています",
    stateDown: "一部のシステムで問題が起きています",
    stateChecking: "確認しています…",
    stateError: "状況を読み込めませんでした",
    lblOk: "正常",
    lblSlow: "遅延",
    lblDown: "停止",
    lblChecking: "確認中",
    msFmt: "応答 {n} ms",
    msNone: "応答 —",
    rowChecked: "最終確認 {t}",
    openDefault: "開く",
    countFmt: "{n} 件",
    errorTitle: "状況を読み込めませんでした",
    errorText: "通信の状態を確かめて、少し待ってから「更新」を押してください。読み込めないままのときは、SK Hub のサポートもご覧ください。",
    errorStaleTitle: "最新の状況を読み込めませんでした",
    errorStaleText: "表示しているのは {t} 時点の情報です。少し待ってから「更新」を押してください。",
    retry: "もう一度試す",
    legendAria: "バーの色の意味",
    lgOk: "正常",
    lgSlow: "遅延あり",
    lgPartial: "一時的な停止あり",
    lgDown: "停止あり",
    lgNone: "記録なし",
    histNote: "90 日間の稼働バーは、履歴データがたまり始めると表示されます。",
    barsAria: "{name} の過去 {n} 日: 稼働率 {u}",
    barsAriaNone: "{name} の過去 {n} 日: 記録なし",
    daysAgo: "{n}日前",
    today: "今日",
    uptimeWord: "稼働",
    noRecord: "記録なし",
    tipUptime: "稼働 {p}（{n} 回確認）",
    tipDown: "つながらなかった: {n} 回",
    tipSlow: "遅かった: {n} 回",
    tipAvg: "平均の応答: {n} ms",
    lvOk: "正常",
    lvSlow: "遅延あり",
    lvPartial: "一時的な停止あり",
    lvDown: "停止あり",
    lvNone: "記録なし",
    durMin: "{m} 分",
    durHours: "{h} 時間",
    durHoursMin: "{h} 時間 {m} 分",
    eventsTitle: "最近の停止",
    eventsSub: "過去 90 日で、つながらなかった回のあった日を表示しています。",
    eventsEmpty: "過去 90 日、停止はありませんでした。",
    eventsLoading: "読み込んでいます…",
    eventsPending: "履歴の記録はまだありません。データがたまると、ここに停止の記録を表示します。",
    evOngoing: "継続中",
    evDownTitle: "{name} が停止",
    evRange: "{start} 〜 {end}（{dur}）",
    evStartOnly: "{start} から",
    evDayMeta: "{date}・{n} 回",
    aboutTitle: "このページについて",
    about1: "このページは、sk-hub.jp（GitHub Pages）とは別の場所（Cloudflare）で動いています。sk-hub.jp が開けないときも、ここで様子を確認できます。",
    about2: "確認は、このページのサーバーから各システムに接続して行っています。お使いのネットワークや地域によっては、表示と実際の使い心地が違うことがあります。",
    about3: "応答に 2.5 秒以上かかったときは「遅延」、つながらないときは「停止」になります。バーは日本時間の 1 日ごとです。",
    about4pre: "メンテナンスや障害のお知らせは、",
    about4link: "サポートのお知らせ",
    about4post: "をご覧ください。",
    footNavAria: "フッターのリンク",
    footHome: "ホーム",
    footSupport: "サポート",
    footContact: "お問い合わせ",
    footNews: "お知らせ",
    footPolicies: "利用規約・プライバシー",
    copyright: "© 2026 SK",
    footInfra: "サーバー基盤: SK Hub Systems",
    noscriptPre: "このページを表示するには JavaScript を有効にしてください。いまの状況は ",
    noscriptPost: " でも確認できます。",
    noticeInfo: "お知らせ",
    noticeWarning: "障害が起きています",
    noticeMaintenance: "メンテナンス中です",
    noticeRangeFrom: "{t} から",
    noticeRangeUntil: "{t} まで（予定）"
  },
  en: {
    docTitle: "System Status | SK",
    docDesc: "Check whether SK's sites and apps, and SK Hub Systems, are running right now.",
    ogLocale: "en_US",
    skip: "Skip to content",
    homeAria: "SK Hub home",
    navAria: "Site links",
    navHome: "SK Hub",
    navSupport: "Support",
    langAria: "Language",
    langJa: "日本語",
    langEn: "English",
    eyebrow: "Status",
    h1: "System Status",
    lead: "See whether SK's sites and apps, and SK Hub Systems, are running right now. This page refreshes itself every minute.",
    summaryChecking: "Checking…",
    lastCheckedLabel: "Last checked:",
    refresh: "Refresh",
    refreshing: "Refreshing…",
    refreshCooldown: "Refresh ({n}s)",
    stateOk: "All systems are running normally",
    stateSlow: "Some systems are responding slowly",
    stateDown: "Some systems are having problems",
    stateChecking: "Checking…",
    stateError: "Couldn't load the status",
    lblOk: "Operational",
    lblSlow: "Slow",
    lblDown: "Down",
    lblChecking: "Checking",
    msFmt: "Response {n} ms",
    msNone: "Response —",
    rowChecked: "Checked {t}",
    openDefault: "Open",
    countFmt: "{n} items",
    errorTitle: "Couldn't load the status",
    errorText: "Check your connection, wait a moment, and press Refresh. If it still doesn't load, please visit SK Hub Support.",
    errorStaleTitle: "Couldn't load the latest status",
    errorStaleText: "Showing the status as of {t}. Please wait a moment and press Refresh.",
    retry: "Try again",
    legendAria: "What the bar colors mean",
    lgOk: "Operational",
    lgSlow: "Slow",
    lgPartial: "Brief outage",
    lgDown: "Outage",
    lgNone: "No record",
    histNote: "The 90-day uptime bars will appear once history starts to build up.",
    barsAria: "{name}, last {n} days: uptime {u}",
    barsAriaNone: "{name}, last {n} days: no record",
    daysAgo: "{n} days ago",
    today: "Today",
    uptimeWord: "uptime",
    noRecord: "No record",
    tipUptime: "Uptime {p} ({n} checks)",
    tipDown: "Unreachable: {n} times",
    tipSlow: "Slow: {n} times",
    tipAvg: "Average response: {n} ms",
    lvOk: "Operational",
    lvSlow: "Slow",
    lvPartial: "Brief outage",
    lvDown: "Outage",
    lvNone: "No record",
    durMin: "{m} min",
    durHours: "{h} hr",
    durHoursMin: "{h} hr {m} min",
    eventsTitle: "Recent outages",
    eventsSub: "Days in the last 90 days when a service couldn't be reached.",
    eventsEmpty: "No outages in the last 90 days.",
    eventsLoading: "Loading…",
    eventsPending: "No history has been recorded yet. Outages will appear here once data builds up.",
    evOngoing: "Ongoing",
    evDownTitle: "{name} was down",
    evRange: "{start} – {end} ({dur})",
    evStartOnly: "Since {start}",
    evDayMeta: "{date} · {n} checks",
    aboutTitle: "About this page",
    about1: "This page runs on Cloudflare, separate from sk-hub.jp (GitHub Pages). You can check here even when sk-hub.jp won't open.",
    about2: "Checks connect from this page's server to each system. Depending on your network or region, what you see here may differ from what you experience.",
    about3: "If a response takes 2.5 seconds or more, it shows as Slow; if it can't connect, it shows as Down. Each bar is one day in Japan time.",
    about4pre: "For maintenance and incident notices, see ",
    about4link: "Support news",
    about4post: ".",
    footNavAria: "Footer links",
    footHome: "Home",
    footSupport: "Support",
    footContact: "Contact",
    footNews: "News",
    footPolicies: "Terms & Privacy",
    copyright: "© 2026 SK",
    footInfra: "Infrastructure: SK Hub Systems",
    noscriptPre: "Please turn on JavaScript to view this page. You can also check the current status at ",
    noscriptPost: ".",
    noticeInfo: "Notice",
    noticeWarning: "Incident in progress",
    noticeMaintenance: "Under maintenance",
    noticeRangeFrom: "From {t}",
    noticeRangeUntil: "Until {t} (planned)"
  }
};

export function renderHtml(lang = "ja") {
  const code = lang === "en" ? "en" : "ja";
  const S = STR[code];
  return `<!doctype html>
<html lang="${code}" data-theme="light" data-lang="${code}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(S.docTitle)}</title>
  <meta name="description" content="${esc(S.docDesc)}">
  <meta name="theme-color" content="#c3e1f5">
  <link rel="canonical" href="https://status.sk-hub.jp/">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="SK">
  <meta property="og:locale" content="${S.ogLocale}">
  <meta property="og:title" content="${esc(S.docTitle)}">
  <meta property="og:description" content="${esc(S.docDesc)}">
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
  <a class="skip" href="#main" data-i18n="skip">${esc(S.skip)}</a>
  <header class="site-header">
    <div class="wrap">
      <a class="logo" href="https://sk-hub.jp/" data-i18n-aria="homeAria" aria-label="${esc(S.homeAria)}">
        ${MARK(26)}
        <span class="logo-name">SK Hub</span><span class="logo-sub">Status</span>
      </a>
      <div class="hd-right">
        <nav class="nav" data-i18n-aria="navAria" aria-label="${esc(S.navAria)}">
          <a href="https://sk-hub.jp/" data-i18n="navHome">${esc(S.navHome)}</a>
          <a href="https://support.sk-hub.jp/" data-i18n="navSupport">${esc(S.navSupport)}</a>
        </nav>
        <div class="lang" role="group" data-i18n-aria="langAria" aria-label="${esc(S.langAria)}">
          <button type="button" data-setlang="ja" aria-pressed="${code === "ja" ? "true" : "false"}" data-i18n="langJa">${esc(S.langJa)}</button>
          <button type="button" data-setlang="en" aria-pressed="${code === "en" ? "true" : "false"}" data-i18n="langEn">${esc(S.langEn)}</button>
        </div>
      </div>
    </div>
  </header>

  <main id="main">
    <section class="hero">
      <div class="wrap">
        <p class="eyebrow" data-i18n="eyebrow">${esc(S.eyebrow)}</p>
        <h1 data-i18n="h1">${esc(S.h1)}</h1>
        <p class="lead" data-i18n="lead">${esc(S.lead)}</p>
      </div>
    </section>

    <div class="sheet">
      <div class="wrap">
        <div class="notice" data-notice hidden role="status">
          <span class="notice-dot" aria-hidden="true"></span>
          <div><strong data-notice-title></strong><p data-notice-text></p><small data-notice-time></small></div>
        </div>

        <section class="summary" data-summary data-state="checking" aria-live="polite">
          <span class="dot-wrap" aria-hidden="true"><span class="dot"></span></span>
          <div class="summary-text">
            <strong data-summary-text>${esc(S.summaryChecking)}</strong>
            <small><span data-i18n="lastCheckedLabel">${esc(S.lastCheckedLabel)}</span> <span data-checked>—</span></small>
          </div>
          <button type="button" class="pill fill" data-refresh data-i18n="refresh">${esc(S.refresh)}</button>
        </section>

        <div class="error-card" data-error hidden role="alert">
          <div class="error-body">
            <strong data-error-title>${esc(S.errorTitle)}</strong>
            <p data-error-text>${esc(S.errorText)}</p>
          </div>
          <button type="button" class="pill" data-retry data-i18n="retry">${esc(S.retry)}</button>
        </div>

        <div class="groups" data-groups aria-busy="true" aria-live="polite"></div>

        <noscript>
          <p class="noscript">${esc(S.noscriptPre)}<a href="/api/status">/api/status</a>${esc(S.noscriptPost)}</p>
        </noscript>

        <section class="history" data-i18n-aria="legendAria" aria-label="${esc(S.legendAria)}">
          <div class="legend" data-legend>
            <span><i class="sw lv-ok"></i><span data-i18n="lgOk">${esc(S.lgOk)}</span></span>
            <span><i class="sw lv-slow"></i><span data-i18n="lgSlow">${esc(S.lgSlow)}</span></span>
            <span><i class="sw lv-partial"></i><span data-i18n="lgPartial">${esc(S.lgPartial)}</span></span>
            <span><i class="sw lv-down"></i><span data-i18n="lgDown">${esc(S.lgDown)}</span></span>
            <span><i class="sw lv-none"></i><span data-i18n="lgNone">${esc(S.lgNone)}</span></span>
          </div>
          <p class="hist-note" data-hist-note hidden data-i18n="histNote">${esc(S.histNote)}</p>
        </section>

        <section class="events-block" data-events-block aria-labelledby="events-title">
          <h2 id="events-title" data-i18n="eventsTitle">${esc(S.eventsTitle)}</h2>
          <p class="sub" data-i18n="eventsSub">${esc(S.eventsSub)}</p>
          <ol class="events" data-events><li class="empty" data-i18n="eventsLoading">${esc(S.eventsLoading)}</li></ol>
        </section>

        <section class="about" aria-labelledby="about-title">
          <h2 id="about-title" data-i18n="aboutTitle">${esc(S.aboutTitle)}</h2>
          <ul>
            <li data-i18n="about1">${esc(S.about1)}</li>
            <li data-i18n="about2">${esc(S.about2)}</li>
            <li data-i18n="about3">${esc(S.about3)}</li>
            <li><span data-i18n="about4pre">${esc(S.about4pre)}</span><a href="https://support.sk-hub.jp/?type=news" data-i18n="about4link">${esc(S.about4link)}</a><span data-i18n="about4post">${esc(S.about4post)}</span></li>
          </ul>
        </section>
      </div>
    </div>
  </main>

  <footer class="site-footer">
    <div class="wrap">
      <div class="foot-top">
        <a class="foot-brand" href="https://sk-hub.jp/">${MARK(22)}<span>SK Hub</span><span class="logo-sub">Status</span></a>
        <nav class="foot-nav" data-i18n-aria="footNavAria" aria-label="${esc(S.footNavAria)}">
          <a href="https://sk-hub.jp/" data-i18n="footHome">${esc(S.footHome)}</a>
          <a href="https://support.sk-hub.jp/" data-i18n="footSupport">${esc(S.footSupport)}</a>
          <a href="https://support.sk-hub.jp/contact/" data-i18n="footContact">${esc(S.footContact)}</a>
          <a href="https://support.sk-hub.jp/?type=news" data-i18n="footNews">${esc(S.footNews)}</a>
          <a href="https://sk-hub.jp/policies/" data-i18n="footPolicies">${esc(S.footPolicies)}</a>
        </nav>
      </div>
      <p class="copyright"><span data-i18n="copyright">${esc(S.copyright)}</span><span data-i18n="footInfra">${esc(S.footInfra)}</span></p>
    </div>
  </footer>

  <div class="tip" role="tooltip" data-tip hidden></div>
</body>
</html>
`;
}

export const STYLE_CSS = `:root{
  --ink:#051766;--wash:#e1eff9;--sky:#c3e1f5;--signal:#3a9fe0;--link:#1d6fb8;--mute:#52618f;--line:#d5deee;
  --err:#ba1a1a;--err-bg:#fdecec;--err-line:#f0c7c7;--err-ink:#7a1212;
}
*,*::before,*::after{box-sizing:border-box}
[hidden]{display:none!important}
html{-webkit-text-size-adjust:100%}
body{
  margin:0;background:#fff;color:var(--ink);font-size:16px;line-height:1.85;font-weight:300;
  font-family:"Google Sans Flex","Noto Sans JP",system-ui,-apple-system,"Hiragino Kaku Gothic ProN","Yu Gothic",sans-serif;
  -webkit-font-smoothing:antialiased;overflow-wrap:anywhere;color-scheme:light;
}
a{color:inherit;text-decoration:none}
button{font:inherit}
h1,h2,p,ul,ol{margin-top:0}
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
.hd-right{display:flex;align-items:center;justify-content:flex-end;gap:8px 16px;margin-left:auto;flex-wrap:wrap}
.nav{display:flex;align-items:center;gap:18px;font-size:14px}
.nav a,.foot-nav a{padding:4px 0;border-bottom:1px solid transparent;transition:opacity .2s}
.nav a:hover,.foot-nav a:hover{opacity:.65}
.nav a:focus-visible,.foot-nav a:focus-visible{outline:2px solid var(--ink);outline-offset:3px;border-radius:6px}

/* 言語の切り替え（セグメント） */
.lang{display:inline-flex;align-items:center;gap:2px;padding:2px;border:1px solid var(--line);border-radius:999px;background:#fff}
.lang button{appearance:none;-webkit-appearance:none;border:0;background:transparent;color:var(--mute);font-size:12.5px;font-weight:400;line-height:1;padding:0 12px;min-height:36px;border-radius:999px;cursor:pointer;white-space:nowrap;transition:background .2s,color .2s}
.lang button:hover{color:var(--ink)}
.lang button[aria-pressed="true"]{background:var(--ink);color:#fff}
.lang button:focus-visible{outline:2px solid var(--ink);outline-offset:2px}

/* 見出しの帯（SK Hub 共通の空の背景） */
.hero{background:#c3e1f5 url(/bg-sky.webp) center 32%/cover no-repeat;padding:46px 0 96px}
.eyebrow{margin:0 0 10px;font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:var(--ink);line-height:1.4}
.hero h1{margin:0;font-weight:300;font-size:clamp(32px,6vw,54px);line-height:1.2;letter-spacing:-.005em}
.lead{margin:14px 0 0;max-width:640px;font-size:15px;line-height:1.95;color:var(--ink)}

/* 空の帯に重ねる白いシート */
.sheet{position:relative;max-width:1008px;margin:-46px auto 0;background:#fff;border-radius:28px 28px 0 0;padding:26px 0 44px}
.sheet>.wrap{padding-left:24px;padding-right:24px}

/* お知らせ帯（データがあるときだけ出る） */
.notice{display:flex;gap:12px;align-items:flex-start;border:1px solid var(--line);background:var(--wash);border-radius:24px;padding:16px 20px;margin-bottom:14px}
.notice[data-level="warning"]{background:var(--err-bg);border-color:var(--err-line);color:var(--err-ink)}
.notice-dot{width:10px;height:10px;border-radius:50%;background:var(--signal);margin-top:7px;flex:none}
.notice[data-level="warning"] .notice-dot{background:var(--err)}
.notice[data-level="maintenance"] .notice-dot{background:var(--mute)}
.notice strong{display:block;font-size:15px;font-weight:500;line-height:1.6}
.notice p{margin:2px 0 0;font-size:14px;line-height:1.8;white-space:pre-wrap}
.notice small{display:block;font-size:12.5px;color:var(--mute);margin-top:4px;line-height:1.6}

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

/* 90 日間のバー（D1 を結び付けて履歴がたまったときだけ出る） */
.bars{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:2px;height:26px;margin-top:12px}
.bar{border-radius:3px;background:var(--sky);min-width:0;display:block;transition:opacity .12s}
.bar.lv-ok{background:var(--sky)}
.bar.lv-none{background:var(--wash)}
.bar.lv-slow{background:var(--signal)}
.bar.lv-partial{background:var(--err);opacity:.45}
.bar.lv-down{background:var(--err)}
.bar:hover{opacity:.72}
.bars-foot{display:flex;justify-content:space-between;align-items:baseline;gap:10px;margin-top:6px;font-size:12px;color:var(--mute);line-height:1.5}
.bars-foot b{font-weight:500;color:var(--ink)}

/* 凡例・履歴の準備中 */
.history{margin-top:22px}
.legend{display:flex;flex-wrap:wrap;align-items:center;gap:8px 18px;font-size:12.5px;color:var(--mute);line-height:1.6}
.legend span{display:inline-flex;align-items:center;gap:6px}
.legend i{display:inline-block;width:12px;height:12px;border-radius:3px;flex:none}
.sw.lv-ok{background:var(--sky)}
.sw.lv-slow{background:var(--signal)}
.sw.lv-partial{background:var(--err);opacity:.45}
.sw.lv-down{background:var(--err)}
.sw.lv-none{background:var(--wash);border:1px solid var(--line)}
.hist-note{margin:0;padding:14px 20px;border:1px solid var(--line);border-radius:20px;font-size:13px;line-height:1.8;color:var(--mute);background:#fff}

/* 最近の停止 */
.events-block{margin-top:38px}
.events-block h2{margin:0;font-weight:500;font-size:20px;line-height:1.4}
.events-block .sub{margin:4px 0 0;font-size:13px;color:var(--mute);line-height:1.8}
.events{list-style:none;margin:14px 0 0;padding:0;border:1px solid var(--line);border-radius:24px;background:#fff;overflow:hidden}
.events li{display:flex;gap:12px;align-items:baseline;padding:14px 22px;font-size:14px;line-height:1.7}
.events li+li{border-top:1px solid var(--line)}
.events .ev-dot{width:9px;height:9px;border-radius:50%;background:var(--err);flex:none;transform:translateY(-1px)}
.events .ev-dot.is-done{background:var(--line)}
.events .ev-main{flex:1;min-width:0}
.events .ev-main strong{font-weight:500}
.events .ev-main small{display:block;color:var(--mute);font-size:12.5px;line-height:1.7}
.events .ev-tag{font-size:12px;font-weight:500;color:var(--err-ink);background:var(--err-bg);padding:2px 10px;border-radius:999px;white-space:nowrap}
.events .empty{color:var(--mute)}

/* バーの説明（ツールチップ） */
.tip{position:fixed;z-index:30;max-width:260px;padding:10px 14px;border:1px solid var(--line);border-radius:16px;background:#fff;color:var(--ink);font-size:12.5px;line-height:1.6;display:flex;flex-direction:column;gap:2px;pointer-events:none}
.tip strong{display:block;font-weight:500;font-size:13px}
.tip span{display:block;color:var(--mute)}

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
.site-footer{margin-top:8px;border-top:1px solid var(--line);padding:26px 0 44px}
.foot-top{display:flex;justify-content:space-between;align-items:flex-start;gap:12px 24px;flex-wrap:wrap}
.foot-brand{font-size:15px;flex-wrap:wrap}
.foot-nav{display:flex;flex-wrap:wrap;gap:4px 18px;font-size:13px}
.copyright{margin:18px 0 0;font-size:12px;color:var(--mute);display:flex;flex-wrap:wrap;gap:2px 16px;line-height:1.7}

@media (max-width:640px){
  .nav{display:none}
  .sheet{border-radius:24px 24px 0 0;margin-top:-34px;padding-top:20px;padding-bottom:36px}
  .hero{padding:36px 0 82px}
}
@media (max-width:560px){
  .wrap{padding-left:16px;padding-right:16px}
  .sheet>.wrap{padding-left:16px;padding-right:16px}
  .lead{font-size:14px}
  .summary{padding:18px 18px;border-radius:24px;gap:12px 14px}
  .summary .pill{width:100%}
  .dot-wrap{width:40px;height:40px}
  .row{padding:16px 16px}
  .row-side{width:100%;justify-content:flex-start}
  .about{padding:20px 18px}
  .group h2,.events-block h2{font-size:18px}
  .bars{gap:1px;height:22px}
  .events li{padding:12px 16px}
  .site-footer{padding-bottom:36px}
}
@media (max-width:360px){
  .logo,.foot-brand{font-size:15px;gap:7px}
  .nav{gap:12px;font-size:13px}
  .logo-sub{font-size:12px}
  .lang button{padding:0 10px;font-size:12px}
}
@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{animation:none!important;transition:none!important}
}
`;

export const APP_JS = `(function () {
  "use strict";

  var STR = ${JSON.stringify(STR)};
  var LANGS = ["ja", "en"];
  var STORAGE_KEY = "sk_status_lang";
  var REFRESH_MS = 60 * 1000;
  var COOLDOWN_MS = 30 * 1000;

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  function normLang(v) {
    if (!v) return null;
    v = String(v).trim().toLowerCase();
    if (v.slice(0, 2) === "ja") return "ja";
    if (v.slice(0, 2) === "en") return "en";
    return null;
  }
  function queryLang() {
    try { return normLang(new URLSearchParams(location.search).get("setlang")); } catch (e) { return null; }
  }
  function storedLang() {
    try { return normLang(localStorage.getItem(STORAGE_KEY)); } catch (e) { return null; }
  }
  function browserLang() {
    try {
      var list = (navigator.languages && navigator.languages.length) ? navigator.languages : [navigator.language];
      for (var i = 0; i < list.length; i++) { var n = normLang(list[i]); if (n) return n; }
    } catch (e) {}
    return null;
  }

  var lang = queryLang() || storedLang() || browserLang() || "ja";
  if (queryLang()) { try { localStorage.setItem(STORAGE_KEY, queryLang()); } catch (e) {} }

  function t(key, vars) {
    var table = STR[lang] || STR.ja;
    var s = table[key] != null ? table[key] : (STR.ja[key] != null ? STR.ja[key] : key);
    if (vars) s = s.replace(/\\{(\\w+)\\}/g, function (m, k) { return vars[k] != null ? vars[k] : m; });
    return s;
  }
  function pick(obj, base) {
    if (!obj) return "";
    if (lang === "en" && obj[base + "En"] != null) return obj[base + "En"];
    return obj[base] != null ? obj[base] : "";
  }
  function localeTag() { return lang === "en" ? "en-US" : "ja-JP"; }

  var summary = $("[data-summary]");
  var summaryText = $("[data-summary-text]");
  var checkedEl = $("[data-checked]");
  var refreshBtn = $("[data-refresh]");
  var groupsEl = $("[data-groups]");
  var errorBox = $("[data-error]");
  var errorTitle = $("[data-error-title]");
  var errorText = $("[data-error-text]");
  var retryBtn = $("[data-retry]");
  var noticeBox = $("[data-notice]");
  var noticeTitle = $("[data-notice-title]");
  var noticeText = $("[data-notice-text]");
  var noticeTime = $("[data-notice-time]");
  var legendEl = $("[data-legend]");
  var histNote = $("[data-hist-note]");
  var eventsBlock = $("[data-events-block]");
  var eventsEl = $("[data-events]");
  var tip = $("[data-tip]");
  var langBtns = $$("[data-setlang]");

  var data = null;
  var loading = false;
  var cooldownUntil = 0;
  var cooldownTimer = null;
  var lastLoadedAt = 0;
  var summaryStateNow = "checking";
  var errorKind = null;
  var byId = {};

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function fmtDateTime(ms) {
    try {
      return new Date(ms).toLocaleString(localeTag(), { timeZone: "Asia/Tokyo", year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    } catch (e) { return "-"; }
  }
  function fmtTime(ms) {
    try {
      return new Date(ms).toLocaleTimeString(localeTag(), { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    } catch (e) { return "-"; }
  }
  function fmtDay(day) {
    var p = String(day).split("-").map(Number);
    try {
      return new Date(Date.UTC(p[0], p[1] - 1, p[2])).toLocaleDateString(localeTag(), { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" });
    } catch (e) { return day; }
  }
  function shiftDay(day, n) {
    var p = String(day).split("-").map(Number);
    return new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)).toISOString().slice(0, 10);
  }
  function duration(ms) {
    var min = Math.max(1, Math.round(ms / 60000));
    if (min < 60) return t("durMin", { m: min });
    var h = Math.floor(min / 60), m = min % 60;
    return m ? t("durHoursMin", { h: h, m: m }) : t("durHours", { h: h });
  }

  function applyStatic() {
    document.documentElement.lang = lang;
    document.documentElement.setAttribute("data-lang", lang);
    document.title = t("docTitle");
    var md = document.querySelector('meta[name="description"]');
    if (md) md.setAttribute("content", t("docDesc"));
    var ogt = document.querySelector('meta[property="og:title"]');
    if (ogt) ogt.setAttribute("content", t("docTitle"));
    var ogd = document.querySelector('meta[property="og:description"]');
    if (ogd) ogd.setAttribute("content", t("docDesc"));
    var ogl = document.querySelector('meta[property="og:locale"]');
    if (ogl) ogl.setAttribute("content", t("ogLocale"));
    $$("[data-i18n]").forEach(function (n) {
      var v = t(n.getAttribute("data-i18n"));
      if (n.textContent !== v) n.textContent = v;
    });
    $$("[data-i18n-aria]").forEach(function (n) {
      n.setAttribute("aria-label", t(n.getAttribute("data-i18n-aria")));
    });
    langBtns.forEach(function (b) {
      var on = b.getAttribute("data-setlang") === lang;
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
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
    summaryStateNow = state;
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
    if (!d) return "none";
    var total = d.ok + d.slow + d.down;
    if (!total) return "none";
    if (d.down && d.down / total >= 0.05) return "down";
    if (d.down) return "partial";
    if (d.slow / total >= 0.25) return "slow";
    return "ok";
  }
  function dayRows(item, totalDays, today) {
    var map = {};
    var list = item.days || [];
    for (var i = 0; i < list.length; i++) map[list[i].day] = list[i];
    var base = today || (list.length ? list[list.length - 1].day : null);
    if (!base) return null;
    var out = [];
    for (var k = totalDays - 1; k >= 0; k--) {
      var day = shiftDay(base, -k);
      out.push({ day: day, d: map[day] || null });
    }
    return out;
  }
  function addBars(li, item, meta) {
    if (!item.days || !item.days.length) return false;
    var total = meta.showDays || 90;
    var rows = dayRows(item, total, meta.today);
    if (!rows) return false;
    var up = uptimeStr(item.days);
    var bars = el("div", "bars");
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var lv = r.d ? levelOf(r.d) : "none";
      var b = el("span", "bar lv-" + lv);
      b.setAttribute("data-day", r.day);
      b.setAttribute("data-service", item.id);
      bars.appendChild(b);
    }
    bars.setAttribute("role", "img");
    bars.setAttribute("aria-label", up ? t("barsAria", { name: pick(item, "name"), n: rows.length, u: up }) : t("barsAriaNone", { name: pick(item, "name"), n: rows.length }));
    li.appendChild(bars);
    var foot = el("div", "bars-foot");
    foot.appendChild(el("span", null, t("daysAgo", { n: rows.length })));
    var mid = el("span");
    if (up) {
      mid.appendChild(el("b", null, up));
      mid.appendChild(document.createTextNode(" " + t("uptimeWord")));
    } else {
      mid.textContent = t("noRecord");
    }
    foot.appendChild(mid);
    foot.appendChild(el("span", null, t("today")));
    li.appendChild(foot);
    return true;
  }
  function renderGroups(d) {
    byId = {};
    var frag = document.createDocumentFragment();
    var anyHistory = false;
    for (var gi = 0; gi < d.groups.length; gi++) {
      var g = d.groups[gi];
      var sec = el("section", "group");
      var h2 = el("h2");
      h2.appendChild(document.createTextNode(pick(g, "name")));
      h2.appendChild(el("small", null, t("countFmt", { n: g.items.length })));
      sec.appendChild(h2);
      var ul = el("ul", "rows");
      for (var ii = 0; ii < g.items.length; ii++) {
        var item = g.items[ii];
        byId[item.id] = item;
        var li = el("li", "row");
        li.setAttribute("data-state", item.state);
        li.setAttribute("data-id", item.id);
        var top = el("div", "row-top");
        var nm = el("div", "row-name");
        nm.appendChild(el("strong", null, pick(item, "name")));
        var desc = pick(item, "desc");
        if (desc) nm.appendChild(el("p", "row-desc", desc));
        top.appendChild(nm);
        var side = el("div", "row-side");
        side.appendChild(el("span", "ms", item.state === "down" ? t("msNone") : t("msFmt", { n: item.ms })));
        var badge = el("span", "badge");
        badge.appendChild(el("i", "bdot"));
        badge.appendChild(document.createTextNode(t("lbl" + item.state.charAt(0).toUpperCase() + item.state.slice(1))));
        side.appendChild(badge);
        top.appendChild(side);
        li.appendChild(top);

        var meta = el("div", "row-meta");
        meta.appendChild(el("span", null, t("rowChecked", { t: fmtTime(item.checkedAt) })));
        var note = pick(item, "note");
        if (note) meta.appendChild(el("span", "row-note", note));
        if (item.link) {
          var a = el("a", "row-link", pick(item, "linkLabel") || t("openDefault"));
          a.href = item.link;
          a.target = "_blank";
          a.rel = "noopener";
          meta.appendChild(a);
        }
        li.appendChild(meta);
        if (addBars(li, item, d)) anyHistory = true;
        ul.appendChild(li);
      }
      sec.appendChild(ul);
      frag.appendChild(sec);
    }
    groupsEl.replaceChildren(frag);
    groupsEl.removeAttribute("aria-busy");
    return anyHistory;
  }
  function renderNotice(d) {
    var n = d && d.notice;
    if (!n || !n.message) { noticeBox.hidden = true; return; }
    var level = (n.level === "warning" || n.level === "maintenance") ? n.level : "info";
    noticeBox.hidden = false;
    noticeBox.setAttribute("data-level", level);
    noticeTitle.textContent = t(level === "warning" ? "noticeWarning" : (level === "maintenance" ? "noticeMaintenance" : "noticeInfo"));
    noticeText.textContent = n.message;
    var bits = [];
    if (n.startsAt) bits.push(t("noticeRangeFrom", { t: fmtDateTime(n.startsAt) }));
    if (n.endsAt) bits.push(t("noticeRangeUntil", { t: fmtDateTime(n.endsAt) }));
    noticeTime.textContent = bits.join(" / ");
  }
  function collectEvents(d) {
    var out = [];
    if (Array.isArray(d.events) && d.events.length) {
      for (var i = 0; i < d.events.length; i++) {
        var e = d.events[i];
        if (!e) continue;
        var nm = (e.id && byId[e.id]) ? pick(byId[e.id], "name") : (e.name || "");
        out.push({ kind: "live", name: nm, startedAt: e.startedAt, endedAt: e.endedAt });
      }
      return out;
    }
    for (var id in byId) {
      if (!Object.prototype.hasOwnProperty.call(byId, id)) continue;
      var item = byId[id];
      var days = item.days || [];
      for (var j = 0; j < days.length; j++) {
        if (days[j].down > 0) out.push({ kind: "day", name: pick(item, "name"), day: days[j].day, down: days[j].down });
      }
    }
    out.sort(function (a, b) { return a.day < b.day ? 1 : (a.day > b.day ? -1 : 0); });
    return out.slice(0, 12);
  }
  function renderEvents(d, anyHistory) {
    var list = collectEvents(d);
    if (!list.length) {
      eventsEl.replaceChildren(el("li", "empty", anyHistory ? t("eventsEmpty") : t("eventsPending")));
      return;
    }
    var frag = document.createDocumentFragment();
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      var li = el("li");
      var ongoing = e.kind === "live" && !e.endedAt;
      li.appendChild(el("span", "ev-dot" + (ongoing ? "" : " is-done")));
      var main = el("div", "ev-main");
      main.appendChild(el("strong", null, t("evDownTitle", { name: e.name })));
      if (e.kind === "live") {
        if (e.endedAt) main.appendChild(el("small", null, t("evRange", { start: fmtTime(e.startedAt), end: fmtTime(e.endedAt), dur: duration(e.endedAt - e.startedAt) })));
        else main.appendChild(el("small", null, t("evStartOnly", { start: fmtTime(e.startedAt) })));
      } else {
        main.appendChild(el("small", null, t("evDayMeta", { date: fmtDay(e.day), n: e.down })));
      }
      li.appendChild(main);
      if (ongoing) li.appendChild(el("span", "ev-tag", t("evOngoing")));
      frag.appendChild(li);
    }
    eventsEl.replaceChildren(frag);
  }
  function render() {
    if (!data) return;
    var st = summaryState(data);
    setSummary(st, t("state" + st.charAt(0).toUpperCase() + st.slice(1)));
    checkedEl.textContent = data.checkedAt ? fmtDateTime(data.checkedAt) : "—";
    var anyHistory = renderGroups(data);
    legendEl.hidden = !anyHistory;
    histNote.hidden = anyHistory;
    eventsBlock.hidden = false;
    renderNotice(data);
    renderEvents(data, anyHistory);
    if (errorKind) applyError();
    hideTip();
  }
  function applyError() {
    if (!errorKind) { errorBox.hidden = true; return; }
    errorBox.hidden = false;
    retryBtn.hidden = false;
    if (errorKind === "stale" && data) {
      errorBox.setAttribute("data-kind", "stale");
      errorTitle.textContent = t("errorStaleTitle");
      errorText.textContent = t("errorStaleText", { t: fmtDateTime(data.checkedAt) });
    } else {
      errorBox.setAttribute("data-kind", "empty");
      setSummary("down", t("stateError"));
      checkedEl.textContent = "—";
      errorTitle.textContent = t("errorTitle");
      errorText.textContent = t("errorText");
      groupsEl.replaceChildren();
      groupsEl.removeAttribute("aria-busy");
      legendEl.hidden = true;
      histNote.hidden = true;
      eventsBlock.hidden = true;
    }
  }
  function showError() {
    if (data) {
      errorKind = "stale";
      applyError();
    } else {
      errorKind = "empty";
      applyError();
    }
  }
  function updateRefreshButton() {
    var now = Date.now();
    if (loading) {
      refreshBtn.disabled = true;
      refreshBtn.textContent = t("refreshing");
      return;
    }
    if (cooldownUntil > now) {
      var left = Math.ceil((cooldownUntil - now) / 1000);
      refreshBtn.disabled = true;
      refreshBtn.textContent = t("refreshCooldown", { n: left });
      return;
    }
    refreshBtn.disabled = false;
    refreshBtn.textContent = t("refresh");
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
      setSummary("checking", t("stateChecking"));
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
      errorKind = null;
      errorBox.hidden = true;
      eventsBlock.hidden = false;
      render();
      if (manual) startCooldown();
    }).catch(function () {
      showError();
    }).then(function () {
      loading = false;
      updateRefreshButton();
    });
  }

  function hideTip() { if (tip) tip.hidden = true; }
  function showTip(bar) {
    var item = byId[bar.getAttribute("data-service")];
    if (!item) return;
    var day = bar.getAttribute("data-day");
    var d = null;
    var list = item.days || [];
    for (var i = 0; i < list.length; i++) if (list[i].day === day) { d = list[i]; break; }
    var lv = d ? levelOf(d) : "none";
    var key = lv === "ok" ? "lvOk" : (lv === "slow" ? "lvSlow" : (lv === "partial" ? "lvPartial" : (lv === "down" ? "lvDown" : "lvNone")));
    tip.replaceChildren(el("strong", null, fmtDay(day)), el("span", null, t(key)));
    if (d) {
      var up = uptimeStr([d]);
      if (up) tip.appendChild(el("span", null, t("tipUptime", { p: up, n: d.ok + d.slow + d.down })));
      if (d.down) tip.appendChild(el("span", null, t("tipDown", { n: d.down })));
      if (d.slow) tip.appendChild(el("span", null, t("tipSlow", { n: d.slow })));
      if (d.avgMs != null) tip.appendChild(el("span", null, t("tipAvg", { n: d.avgMs })));
    }
    tip.hidden = false;
    var r = bar.getBoundingClientRect();
    var w = tip.offsetWidth, h = tip.offsetHeight;
    var vw = document.documentElement.clientWidth;
    var left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), Math.max(8, vw - w - 8));
    var top = r.top - h - 8;
    if (top < 8) top = r.bottom + 8;
    tip.style.left = left + "px";
    tip.style.top = top + "px";
  }
  groupsEl.addEventListener("pointerover", function (e) {
    if (e.target && e.target.classList && e.target.classList.contains("bar")) showTip(e.target);
  });
  groupsEl.addEventListener("pointerleave", hideTip);
  groupsEl.addEventListener("click", function (e) {
    if (e.target && e.target.classList && e.target.classList.contains("bar")) showTip(e.target);
    else hideTip();
  });
  document.addEventListener("scroll", hideTip, { passive: true });

  function setLang(next) {
    if (LANGS.indexOf(next) < 0) next = "ja";
    if (next === lang) return;
    lang = next;
    try { localStorage.setItem(STORAGE_KEY, lang); } catch (e) {}
    try {
      var u = new URL(location.href);
      u.searchParams.set("setlang", lang);
      history.replaceState(null, "", u.pathname + "?" + u.searchParams.toString() + u.hash);
    } catch (e) {}
    applyStatic();
    if (data) {
      render();
    } else {
      if (summaryStateNow === "checking") setSummary("checking", t("stateChecking"));
      if (errorKind) applyError();
    }
    updateRefreshButton();
    hideTip();
  }
  langBtns.forEach(function (b) {
    b.addEventListener("click", function () { setLang(b.getAttribute("data-setlang")); });
  });

  applyStatic();
  if (summaryStateNow === "checking") setSummary("checking", t("stateChecking"));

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
