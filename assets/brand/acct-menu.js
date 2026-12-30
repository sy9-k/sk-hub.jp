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

  // アイコンの名前（Material Symbols Rounded。assets/icons.css の .msr）
  var P = { person: "person", id: "passkey", shield: "verified_user", bell: "notifications", tune: "tune", lock: "lock", apps: "apps", star: "star", help: "help", out: "logout" };
  var ic = function (k) { return '<i class="am-ic"><span class="msr msr--fill" aria-hidden="true">' + (P[k] || P.person) + '</span></i>'; };
  var ch = '<span class="msr am-ch" aria-hidden="true">chevron_right</span>';
  var row = function (i, label, href, v) { return '<a class="am-row" href="' + esc(lp(href)) + '">' + ic(i) + "<span>" + esc(label) + "</span>" + (v != null ? "<b>" + v + "</b>" : "") + ch + "</a>"; };
  var line = '<div class="am-line"></div>';
  var X = '<span class="msr" aria-hidden="true">close</span>';
  var HOME = '<span class="msr" aria-hidden="true">home</span>';
  // スマホの上の帯（ホーム・閉じる。見た目は他のパネルと同じ統一仕様。assets/header.css の .sk-close / .sk-home と assets/brand/brand.css）
  var mbar = '<div class="am-mbar"><a class="am-home sk-home" href="' + esc(lp("/")) + '" aria-label="' + esc(t("ホーム")) + '">' + HOME + '</a><button type="button" class="am-x sk-close" data-am-x aria-label="' + esc(t("閉じる")) + '">' + X + "</button></div>";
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
  // Artichoke Account は、ログイン中のメニューにだけ出す（ログインしていないときは出さない）。押すとアカウントのページの「サービス」（Artichoke の接続）へ
  var artichoke = '<a class="am-box am-art am-art-link" href="' + esc(lp("/account/#services")) + '"><img src="/assets/artichoke/artichoke-logo.svg" alt=""><div><b>Artichoke Account</b><small>' + esc(t("共通のアカウント")) + '</small></div><span class="am-art-go" aria-hidden="true"><span class="msr">chevron_right</span></span></a>';
  // SK Hub ID は、ログイン中のメニューにだけ Artichoke Account と同じ形のカードで、そのとなりに並べる（PC は左の列、スマホは上の段）。押すと SK Hub ID の設定へ
  var hubid = '<a class="am-box am-art am-id" href="' + esc(lp("/account/id/settings/")) + '"><img src="/assets/logo.svg" alt=""><div><b>SK Hub ID</b><small>' + esc(t("メールとパスワード")) + '</small></div><span class="am-id-go" aria-hidden="true"><span class="msr">chevron_right</span></span></a>';

  function html() {
    var h = hint();
    if (!h) {
      return '<div class="am-inner"><div class="am-head"><span class="am-av">' + '<span class="msr msr--fill" aria-hidden="true">person</span></span><div class="am-who"><span class="am-name">' + esc(t("SK Hub Account")) + '</span><span class="am-sub">' + esc(t("ログインしていません")) + "</span></div></div>" +
        '<div class="am-body"><div class="am-col"><p class="am-lead">' + esc(t("ログインすると、SK のアプリの記録や設定を、ほかの端末とまとめられます。")) + '</p><div class="am-pills"><a class="am-pill solid" href="' + esc(lp("/account/")) + '">' + esc(t("ログイン・アカウントを作成")) + '</a><a class="am-pill" href="' + esc(lp("/sk-hub-systems/account/")) + '">' + esc(t("詳しく")) + "</a></div></div>" +
        '<div class="am-col"><div class="am-box">' + row("star", t("SK+ について"), "/plus/") + line + row("lock", t("早期アクセス（招待制）"), "/waiting/") + "</div></div>" +
        '<div class="am-col"><div class="am-box">' + row("help", t("SK Hub Account とは"), "https://support.sk-hub.jp/?a=account-about") + line + row("apps", "Y-FILTER. 管理コンソール", "/y-filter/") + "</div></div></div></div>";
    }
    var unread = Math.max(0, Number(h.unread) || 0), n = (h.services || []).length;
    var name = h.name || h.email || t("SK Hub Account");
    return '<div class="am-inner">' + mbar + '<div class="am-head">' + avatar(h) + '<div class="am-who"><a class="am-name" href="' + esc(lp("/account/")) + '">' + esc(name) + ch + '</a><span class="am-sub">' + esc(h.email || t("SK Hub Account")) + '</span></div><span class="am-on"><i></i>' + esc(t("ログイン中")) + "</span>" + card(h, name) + "</div>" +
      '<div class="am-body"><div class="am-col">' +
      '<div class="am-box grey">' + row("star", t("プラン"), "/account/#plan") + "</div>" + artichoke + hubid +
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
