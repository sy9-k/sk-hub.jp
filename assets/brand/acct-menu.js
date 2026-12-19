// ヘッダーの「アカウント」にポインタ／フォーカスが来たら、全幅の白い面でアカウントのメニューを出す（SK's Brand のページ）。
//   ・ログイン中かどうかと、名前・アイコン・お知らせの数・つないだサービスは、assets/hub/account.js がこのブラウザに保存したもの（skhub_account）を読む。Firebase は読み込まない
//   ・site.js（defer・あとで動く）が読む前に data-menu を外して、ヘッダーの標準のメニューをアカウントだけ使わない。スマホ（680px 以下）は、これまでのメニューのまま
(function () {
  "use strict";
  var A = document.querySelector(".site-header .hd-account");
  if (!A) return;
  // スマホ（680px 以下）: ログイン中にアカウントを押すと、同じ中身を全画面で出す（大韓航空のモバイルと同じ）。ログインしていないときは、そのままログインへ
  var narrow = function () { return innerWidth <= 680; };
  if (!narrow()) A.removeAttribute("data-menu"); // PC だけ、標準のメニューをアカウントでは使わない（スマホは、左の列の「アカウント」のため、残す）

  var t = function (s, p) { return window.SKI18N ? window.SKI18N.t(s, p) : (p ? s.replace(/\{(\w+)\}/g, function (m, k) { return p[k] != null ? p[k] : m; }) : s); };
  var lp = function (u) { return window.SKI18N && /^\//.test(u) ? window.SKI18N.path(u) : u; };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var hint = function () { try { return JSON.parse(localStorage.getItem("skhub_account") || "null"); } catch (e) { return null; } };

  var P = { person: "M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z", shield: "M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm-2 16l-4-4 1.41-1.41L10 14.17l6.59-6.59L18 9l-8 8z", bell: "M12 22c1.1 0 2-.9 2-2h-4c0 1.1.89 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z", tune: "M3 17v2h6v-2H3zM3 5v2h10V5H3zm10 16v-2h8v-2h-8v-2h-2v6h2zM7 9v2H3v2h4v2h2V9H7zm14 4v-2H11v2h10zm-6-4h2V7h4V5h-4V3h-2v6z", lock: "M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z", apps: "M4 8h4V4H4v4zm6 12h4v-4h-4v4zm-6 0h4v-4H4v4zm0-6h4v-4H4v4zm6 0h4v-4h-4v4zm6-10v4h4V4h-4zm-6 4h4V4h-4v4zm6 6h4v-4h-4v4zm0 6h4v-4h-4v4z", star: "M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z", help: "M11 18h2v-2h-2v2zm1-16C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8zm0-14c-2.21 0-4 1.79-4 4h2c0-1.1.9-2 2-2s2 .9 2 2c0 2-3 1.75-3 5h2c0-2.25 3-2.5 3-5 0-2.21-1.79-4-4-4z", out: "M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z" };
  var ic = function (k) { return '<i class="am-ic"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="' + P[k] + '"/></svg></i>'; };
  var ch = '<svg class="am-ch" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>';
  var row = function (i, label, href, v) { return '<a class="am-row" href="' + esc(lp(href)) + '">' + ic(i) + "<span>" + esc(label) + "</span>" + (v != null ? "<b>" + v + "</b>" : "") + ch + "</a>"; };
  var line = '<div class="am-line"></div>';
  var X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  var HOME = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/></svg>';
  // スマホの上の帯（ホーム・閉じる）
  var mbar = '<div class="am-mbar"><a class="am-home" href="' + esc(lp("/")) + '" aria-label="' + esc(t("ホーム")) + '">' + HOME + '</a><button type="button" class="am-x" data-am-x aria-label="' + esc(t("閉じる")) + '">' + X + "</button></div>";
  // アカウントのカード（名前・アイコン。空の画像の背景）
  function card(h, name) {
    var logo = (document.querySelector(".hd-logo-image img") || {}).src || "";
    return '<a class="am-card" href="' + esc(lp("/account/")) + '" aria-label="' + esc(t("SK Hub Account")) + '"><span class="am-card-head">' +
      (logo ? '<img src="' + esc(logo) + '" alt="">' : "") + "<span>SK Hub</span>" + avatar(h).replace("am-av", "am-av am-card-av") + "</span>" +
      '<span class="am-card-label">' + esc(t("SK Hub Account")) + '</span><span class="am-card-name">' + esc(name) + "</span></a>";
  }

  function avatar(h) {
    var photo = /^https:\/\//.test(h.photo || "") ? h.photo : "";
    if (photo) return '<span class="am-av"><img src="' + esc(photo) + '" alt="" referrerpolicy="no-referrer"></span>';
    var c = /^#[0-9a-f]{6}$/i.test(h.color || "") ? ' style="background:' + h.color + ';color:#fff"' : "";
    return '<span class="am-av"' + c + ">" + esc(h.letter || "?") + "</span>";
  }
  // Artichoke Account は、ログイン中のメニューにだけ出す（ログインしていないときは出さない）
  var artichoke = '<div class="am-box am-art"><img src="/assets/artichoke/artichoke-logo.svg" alt=""><div><b>Artichoke Account</b><small>' + esc(t("共通のアカウント")) + "</small></div><em>Coming Soon</em></div>";

  function html() {
    var h = hint();
    if (!h) {
      return '<div class="am-inner"><div class="am-head"><span class="am-av">' + '<svg viewBox="0 0 24 24" fill="currentColor" width="26" height="26" aria-hidden="true"><path d="' + P.person + '"/></svg></span><div class="am-who"><span class="am-name">' + esc(t("SK Hub Account")) + '</span><span class="am-sub">' + esc(t("ログインしていません")) + "</span></div></div>" +
        '<div class="am-body"><div class="am-col"><p class="am-lead">' + esc(t("ログインすると、SK のアプリの記録や設定を、ほかの端末とまとめられます。")) + '</p><div class="am-pills"><a class="am-pill solid" href="' + esc(lp("/account/")) + '">' + esc(t("ログイン・アカウントを作成")) + '</a><a class="am-pill" href="' + esc(lp("/sk-hub-systems/account/")) + '">' + esc(t("詳しく")) + "</a></div></div>" +
        '<div class="am-col"><div class="am-box">' + row("star", t("SK+ について"), "/plus/") + line + row("lock", t("早期アクセス（招待制）"), "/waiting/") + "</div></div>" +
        '<div class="am-col"><div class="am-box">' + row("help", t("SK Hub Account とは"), "https://support.sk-hub.jp/?a=account-about") + line + row("apps", "Y-FILTER. 管理コンソール", "/y-filter/") + "</div></div></div></div>";
    }
    var unread = Math.max(0, Number(h.unread) || 0), n = (h.services || []).length;
    var name = h.name || h.email || t("SK Hub Account");
    return '<div class="am-inner">' + mbar + '<div class="am-head">' + avatar(h) + '<div class="am-who"><a class="am-name" href="' + esc(lp("/account/")) + '">' + esc(name) + ch + '</a><span class="am-sub">' + esc(h.email || t("SK Hub Account")) + '</span></div><span class="am-on"><i></i>' + esc(t("ログイン中")) + "</span>" + card(h, name) + "</div>" +
      '<div class="am-body"><div class="am-col">' +
      '<div class="am-box grey">' + row("star", t("プラン"), "/account/#plan") + "</div>" + artichoke +
      '<div class="am-box">' + row("apps", t("サービス"), "/account/#services", n) + "</div></div>" +
      '<div class="am-col"><div class="am-box"><div class="am-cap">' + esc(t("アカウント")) + "</div>" + row("person", t("個人情報"), "/account/#profile") + line + row("shield", t("サインインとセキュリティ"), "/account/#security") + "</div>" +
      '<div class="am-box"><div class="am-cap">' + esc(t("そのほか")) + "</div>" + row("bell", t("お知らせ"), "/account/#notices", unread ? '<span class="am-cnt">' + unread + "</span>" : null) + line + row("tune", t("設定"), "/account/#settings") + "</div></div>" +
      '<div class="am-col"><div class="am-box"><div class="am-cap">' + esc(t("プライバシーとサポート")) + "</div>" + row("lock", t("プライバシー"), "/account/#privacy") + line + row("help", t("サポート記事"), "https://support.sk-hub.jp/") + "</div></div></div>" +
      '<div class="am-foot"><a href="' + esc(lp("/account/")) + '">' + esc(t("アカウントの管理")) + '</a><a class="am-out" data-am-out href="' + esc(lp("/account/?signout=1")) + '">' + ic("out") + esc(t("ログアウト")) + "</a></div></div>";
  }

  var el = document.createElement("div");
  el.className = "am-root";
  el.innerHTML = '<div class="am-back"></div><div class="am-panel" role="menu" aria-label="' + esc(t("アカウント")) + '"></div>';
  var panel = el.querySelector(".am-panel"), timer;
  var attached = false;
  function attach() { if (!attached) { document.body.appendChild(el); attached = true; } }
  function open() {
    clearTimeout(timer); attach();
    panel.innerHTML = html();
    var out = panel.querySelector("[data-am-out]");
    if (out) out.addEventListener("click", function () {
      if (out.href.indexOf("&next=") < 0) out.href += "&next=" + encodeURIComponent(location.href);
      try { localStorage.removeItem("skhub_account"); localStorage.setItem("skhub_signout", "1"); } catch (e) { /* 消せなくても進む */ }
    });
    var x = panel.querySelector("[data-am-x]");
    if (x) x.addEventListener("click", close);
    el.classList.toggle("am-narrow", narrow());
    el.classList.add("on");
    if (narrow()) document.documentElement.classList.add("am-sheet-open", "hd-menu-open");
    panel.style.setProperty("--am-h", panel.querySelector(".am-inner").scrollHeight + "px");
    A.setAttribute("aria-expanded", "true");
  }
  function close() { el.classList.remove("on"); A.setAttribute("aria-expanded", "false"); document.documentElement.classList.remove("am-sheet-open", "hd-menu-open"); }
  function later() { if (narrow()) return; clearTimeout(timer); timer = setTimeout(function () { if (!A.matches(":hover") && !panel.matches(":hover") && !el.contains(document.activeElement)) close(); }, 90); }
  A.setAttribute("aria-haspopup", "true");
  A.addEventListener("pointerenter", function () { if (!narrow()) open(); });
  A.addEventListener("focus", function () { if (!narrow()) open(); });
  A.addEventListener("pointerleave", later);
  A.addEventListener("click", function (e) {
    if (!narrow() || !hint()) return;
    e.preventDefault();
    if (el.classList.contains("on")) close(); else open();
  });
  window.addEventListener("resize", function () { if (el.classList.contains("on") && narrow() !== el.classList.contains("am-narrow")) close(); });
  document.addEventListener("DOMContentLoaded", function () {
    attach();
    var hd = document.querySelector(".site-header");
    if (hd) Array.prototype.forEach.call(hd.children, function (c) { if (c !== A) c.addEventListener("pointerenter", close); });
  });
  panel.addEventListener("pointerenter", function () { clearTimeout(timer); }); panel.addEventListener("pointerleave", later);
  el.querySelector(".am-back").addEventListener("pointerenter", later); el.querySelector(".am-back").addEventListener("click", close);
  el.addEventListener("focusout", function (e) { if (!el.contains(e.relatedTarget) && e.relatedTarget !== A) later(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && el.classList.contains("on")) { close(); A.focus({ preventScroll: true }); } });
})();
