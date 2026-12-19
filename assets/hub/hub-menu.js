// ヘッダーの「アカウント」にポインタを置いたときに出す、全幅の白いアカウントのメニュー（SK のサイトのメニューと同じ見た目・中身）。
//   SK のサイトでは assets/brand/acct-menu.js が出している。これは、同じものを別のサイト（Search3958 のヘッダーなど）で使えるようにした部品
//   使い方: import { hubMenu } from "https://sk-hub.jp/assets/hub/hub-menu.js";
//     const m = hubMenu({ anchor, getHint, login, logout });   // anchor: ヘッダーの「アカウント」の要素。getHint(): { name, email, photo, letter, color, unread, services } か null
//     opts.extra = { title, sub, href, logo }  // 任意: Artichoke Account の下に出す枠（Search3958 の「0F8 Account」など）
//     m.refresh()  // 状態が変わったとき
//   リンクは sk-hub.jp の絶対 URL。ログイン・ログアウトは、呼び出し側が渡す関数（ボタンの押下の中で呼ぶ）
const BASE = "https://sk-hub.jp";
const CSS = ".am-root{position:fixed;inset:0;z-index:999;pointer-events:none;visibility:hidden;transition:visibility 0s linear .38s}\n.am-root.on{pointer-events:auto;visibility:visible;transition:none}\n.am-back{position:absolute;inset:51px 0 0;background:rgba(232,232,232,.28);backdrop-filter:blur(14px) saturate(.9);opacity:0;transition:opacity .32s}\n.am-root.on .am-back{opacity:1}\n.am-panel{position:absolute;top:0;left:0;right:0;height:0;padding-top:52px;box-sizing:content-box;background:#fff;overflow:hidden;color:#051766;font-size:14px;opacity:0;transition:height .38s cubic-bezier(.22,1,.36,1),opacity .22s}\n.am-root.on .am-panel{opacity:1;height:var(--am-h,440px);transition:height .3s cubic-bezier(.5,.22,0,1),opacity .22s}\n.am-inner{width:min(1180px,calc(100% - 48px));margin:0 auto;padding:30px 0 34px}\n.am-head{display:flex;align-items:center;gap:16px;margin:0 0 22px;padding-bottom:20px;border-bottom:1px solid #e1e4e9}\n.am-av{width:48px;height:48px;border-radius:22.4%;box-shadow:inset 0 0 0 1px #d9e2ea;display:grid;place-items:center;font-size:20px;font-weight:300}\n.am-name{display:flex;align-items:center;gap:6px;font-size:22px;font-weight:400;color:#051766;text-decoration:none}.am-name .am-ch{width:20px;height:20px}\n.am-sub{display:block;font-size:12.5px;color:#5b6896}\n.am-body{display:grid;grid-template-columns:1fr 1fr 1fr;gap:24px;align-items:start}\n.am-col{display:grid;gap:14px;align-content:start}\n.am-box{border:1px solid #d9e2ea;border-radius:14px;padding:4px 22px;background:#fff;color:#051766;text-decoration:none;display:block}\n.am-box.grey{background:#f5f6f7;border-color:#f5f6f7;padding-top:12px;padding-bottom:12px}\n.am-art{display:flex;align-items:center;gap:14px;background:#eef6fb;border-color:#eef6fb;padding:16px 22px;cursor:default}\n.am-art img{width:34px;height:34px;flex:none}.am-art b{display:block;font-weight:500;font-size:15px}.am-art small{font-size:12px;color:#5b6896}\n.am-art em{margin-left:auto;font-style:normal;font-size:11.5px;border:1px solid #051766;border-radius:999px;padding:2px 10px;white-space:nowrap}\n.am-row{display:flex;align-items:center;gap:10px;padding:15px 0;color:#051766;text-decoration:none}.am-row span{flex:1}.am-row b{font-weight:500}.am-row:hover span{text-decoration:underline;text-underline-offset:4px}\n.am-box.grey .am-row{padding:6px 0 12px}.am-line{border-top:1px solid #e3e9ee}\n.am-kv{display:flex;justify-content:space-between;padding-top:12px}.am-kv span{color:#5b6896}\n.am-ch{width:16px;height:16px;flex:none}\n.am-foot{display:flex;justify-content:flex-end;gap:24px;padding-top:22px}.am-foot a{color:#051766;text-underline-offset:4px;font-size:14px}\n.am-who{flex:1}.am-av{width:52px;height:52px;font-size:22px;background:#fff}\n.am-on{display:inline-flex;align-items:center;gap:8px;font-size:12.5px;border:1px solid #d9e2ea;border-radius:999px;padding:6px 14px}.am-on i{width:8px;height:8px;border-radius:50%;background:#3a9fe0}\n.am-ic{width:32px;height:32px;border-radius:10px;background:#e1eff9;display:grid;place-items:center;flex:none;font-style:normal}.am-ic svg{width:18px;height:18px}\n.am-box.grey .am-ic{background:#fff}.am-row{gap:14px}\n.am-cap{font-size:12px;color:#5b6896;padding:16px 0 0}\n.am-art b,.am-art small{white-space:nowrap}.am-art em{margin-left:auto}\n.am-art{padding:18px 22px;gap:14px}\n.am-out{display:inline-flex;align-items:center;gap:8px;text-decoration:none!important}.am-out .am-ic{width:28px;height:28px;background:#eef6fb}\n.am-foot a:first-child{text-decoration:underline}\n.am-art{background:rgba(0,187,187,.1)!important;border-color:rgba(0,187,187,.35)!important;color:#141C24;cursor:default}\n.am-art img{width:30px;height:30px}.am-art small{color:#0A7776!important}\n.am-zero{background:#e1eff9!important;border-color:#d5deee!important;color:#051766;text-decoration:none;cursor:pointer}.am-zero small{color:#52618f!important}.am-zero:hover b{text-decoration:underline;text-underline-offset:4px}.am-art em{background:#00BBBB;color:#141C24;border:0!important;font-weight:500;padding:5px 14px;font-size:12px}\n\n.am-pills{display:flex;flex-wrap:wrap;gap:10px;margin:4px 0 8px}.am-pill{display:inline-flex;align-items:center;justify-content:center;padding:12px 30px;border-radius:999px;border:1px solid #051766;color:#051766;text-decoration:none;font-size:14px;background:#fff}.am-pill.solid{background:#051766;color:#fff}\n.am-lead{margin:0 0 6px;font-size:14px;line-height:1.9;color:#5b6896;max-width:420px}\n.am-av img{width:100%;height:100%;border-radius:inherit;object-fit:cover}\n.am-cnt{display:inline-grid;place-items:center;min-width:20px;height:20px;padding:0 6px;border-radius:999px;background:#e11d48;color:#fff;font-size:11.5px;font-weight:500}\n@media(prefers-reduced-motion:reduce){.am-panel,.am-back{transition:none}}\n.am-card{display:flex;flex-direction:column;justify-content:space-between;flex:0 0 268px;width:268px;aspect-ratio:1.586;padding:16px 18px;border-radius:20px;border:1px solid #d5deee;background:#c3e1f5 url(https://sk-hub.jp/assets/brand/img/bg-sky.webp) 60% 40%/cover;color:#051766;text-decoration:none;box-sizing:border-box}\n.am-card-head{display:flex;align-items:center;gap:8px;font-family:\"Google Sans\",\"Google Sans Flex\",Inter,\"Noto Sans JP\",sans-serif;font-weight:500;font-size:15px}\n.am-card-head img{width:22px;height:22px;flex:none}\n.am-card .am-card-av{width:28px;height:28px;margin-left:auto;font-size:13px;border-radius:50%;box-shadow:none;flex:none}\n.am-card-label{margin-top:auto;font-size:12px;font-weight:300}\n.am-card-name{margin-top:2px;font-size:19px;line-height:1.3}\n.am-head{align-items:center;min-height:150px;margin:0 0 24px;padding:0 0 0 28px;border:0;border-radius:28px;background:#f3f7fb;overflow:hidden}\n.am-head .am-av{background:#fff}\n.am-head .am-card{align-self:flex-start;justify-content:flex-start;gap:12px;margin:24px 40px -90px 20px}\n.am-head .am-card-label{margin-top:8px;font-size:20px;font-weight:300}\n.am-head .am-card-name{display:none}\n.am-name{font-size:26px;font-weight:300}";
const t = (s, p) => (p ? s.replace(/\{(\w+)\}/g, (m, k) => (p[k] != null ? p[k] : m)) : s);
const lp = (u) => (/^\//.test(u) ? BASE + u : u);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function hubMenu(opts) {
  const A = opts.anchor;
  const hint = () => (opts.getHint ? opts.getHint() : null);
  if (!document.getElementById("hub-menu-style")) {
    const st = document.createElement("style");
    st.id = "hub-menu-style";
    st.textContent = CSS;
    document.head.appendChild(st);
  }
  const P = { person: "M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z", shield: "M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm-2 16l-4-4 1.41-1.41L10 14.17l6.59-6.59L18 9l-8 8z", bell: "M12 22c1.1 0 2-.9 2-2h-4c0 1.1.89 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z", tune: "M3 17v2h6v-2H3zM3 5v2h10V5H3zm10 16v-2h8v-2h-8v-2h-2v6h2zM7 9v2H3v2h4v2h2V9H7zm14 4v-2H11v2h10zm-6-4h2V7h4V5h-4V3h-2v6z", lock: "M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z", apps: "M4 8h4V4H4v4zm6 12h4v-4h-4v4zm-6 0h4v-4H4v4zm0-6h4v-4H4v4zm6 0h4v-4h-4v4zm6-10v4h4V4h-4zm-6 4h4V4h-4v4zm6 6h4v-4h-4v4zm0 6h4v-4h-4v4z", star: "M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z", help: "M11 18h2v-2h-2v2zm1-16C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8zm0-14c-2.21 0-4 1.79-4 4h2c0-1.1.9-2 2-2s2 .9 2 2c0 2-3 1.75-3 5h2c0-2.25 3-2.5 3-5 0-2.21-1.79-4-4-4z", out: "M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z" };
  const ic = function (k) { return '<i class="am-ic"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="' + P[k] + '"/></svg></i>'; };
  const ch = '<svg class="am-ch" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>';
  const row = function (i, label, href, v) { return '<a class="am-row" href="' + esc(lp(href)) + '">' + ic(i) + "<span>" + esc(label) + "</span>" + (v != null ? "<b>" + v + "</b>" : "") + ch + "</a>"; };
  const line = '<div class="am-line"></div>';


  function avatar(h) {
    const photo = /^https:\/\//.test(h.photo || "") ? h.photo : "";
    if (photo) return '<span class="am-av"><img src="' + esc(photo) + '" alt="" referrerpolicy="no-referrer"></span>';
    const c = /^#[0-9a-f]{6}$/i.test(h.color || "") ? ' style="background:' + h.color + ';color:#fff"' : "";
    return '<span class="am-av"' + c + ">" + esc(h.letter || "?") + "</span>";
  }
  // Artichoke Account は、ログイン中のメニューにだけ出す（ログインしていないときは出さない）
  const extra = () => !opts.extra ? "" : '<a class="am-box am-art am-zero" href="' + esc(opts.extra.href) + '"><img src="' + esc(opts.extra.logo || "") + '" alt=""><div><b>' + esc(opts.extra.title) + "</b><small>" + esc(opts.extra.sub || "") + "</small></div></a>";
  const artichoke = '<div class="am-box am-art"><img src="' + BASE + '/assets/artichoke/artichoke-logo.svg" alt=""><div><b>Artichoke Account</b><small>' + esc(t("共通のアカウント")) + "</small></div><em>Coming Soon</em></div>";

  // アカウントのカード（名前の帯の右に、上だけ顔を出す）
  function card(h, name) {
    return '<a class="am-card" href="' + esc(lp("/account/")) + '" aria-label="' + esc(t("SK Hub アカウント")) + '"><span class="am-card-head"><img src="' + BASE + '/assets/logo.svg" alt=""><span>SK Hub</span>' +
      avatar(h).replace("am-av", "am-av am-card-av") + '</span><span class="am-card-label">' + esc(t("SK Hub アカウント")) + '</span><span class="am-card-name">' + esc(name) + "</span></a>";
  }

  function html() {
    const h = hint();
    if (!h) {
      return '<div class="am-inner"><div class="am-head"><span class="am-av">' + '<svg viewBox="0 0 24 24" fill="currentColor" width="26" height="26" aria-hidden="true"><path d="' + P.person + '"/></svg></span><div class="am-who"><span class="am-name">' + esc(t("SK Hub アカウント")) + '</span><span class="am-sub">' + esc(t("ログインしていません")) + "</span></div></div>" +
        '<div class="am-body"><div class="am-col"><p class="am-lead">' + esc(t("ログインすると、SK のアプリの記録や設定を、ほかの端末とまとめられます。")) + '</p><div class="am-pills"><a class="am-pill solid" data-am-in href="' + esc(lp("/account/")) + '">' + esc(t("ログイン・アカウントを作成")) + '</a><a class="am-pill" href="' + esc(lp("/sk-hub-systems/account/")) + '">' + esc(t("詳しく")) + "</a></div></div>" +
        '<div class="am-col"><div class="am-box">' + row("star", t("SK+ について"), "/plus/") + line + row("lock", t("早期アクセス（招待制）"), "/waiting/") + "</div></div>" +
        '<div class="am-col"><div class="am-box">' + row("help", t("SK Hub アカウントとは"), "https://support.sk-hub.jp/?a=account-about") + line + row("apps", "Y-FILTER. 管理コンソール", "/y-filter/") + "</div></div></div></div>";
    }
    const unread = Math.max(0, Number(h.unread) || 0), n = (h.services || []).length;
    const name = h.name || h.email || t("SK Hub アカウント");
    return '<div class="am-inner"><div class="am-head">' + avatar(h) + '<div class="am-who"><a class="am-name" href="' + esc(lp("/account/")) + '">' + esc(name) + ch + '</a><span class="am-sub">' + esc(h.email || t("SK Hub アカウント")) + '</span></div><span class="am-on"><i></i>' + esc(t("ログイン中")) + "</span>" + card(h, name) + "</div>" +
      '<div class="am-body"><div class="am-col">' +
      '<div class="am-box grey">' + row("star", t("プラン"), "/account/#plan") + "</div>" + artichoke + extra() +
      '<div class="am-box">' + row("apps", t("サービス"), "/account/#services", n) + "</div></div>" +
      '<div class="am-col"><div class="am-box"><div class="am-cap">' + esc(t("アカウント")) + "</div>" + row("person", t("個人情報"), "/account/#profile") + line + row("shield", t("サインインとセキュリティ"), "/account/#security") + "</div>" +
      '<div class="am-box"><div class="am-cap">' + esc(t("そのほか")) + "</div>" + row("bell", t("お知らせ"), "/account/#notices", unread ? '<span class="am-cnt">' + unread + "</span>" : null) + line + row("tune", t("設定"), "/account/#settings") + "</div></div>" +
      '<div class="am-col"><div class="am-box"><div class="am-cap">' + esc(t("プライバシーとサポート")) + "</div>" + row("lock", t("プライバシー"), "/account/#privacy") + line + row("help", t("サポート記事"), "https://support.sk-hub.jp/") + "</div></div></div>" +
      '<div class="am-foot"><a href="' + esc(lp("/account/")) + '">' + esc(t("アカウントの管理")) + '</a><a class="am-out" data-am-out href="' + esc(lp("/account/?signout=1")) + '">' + ic("out") + esc(t("ログアウト")) + "</a></div></div>";
  }


  const el = document.createElement("div");
  el.className = "am-root";
  el.innerHTML = '<div class="am-back"></div><div class="am-panel" role="menu" aria-label="' + esc(t("アカウント")) + '"></div>';
  const panel = el.querySelector(".am-panel"); let timer;
  const headerBottom = () => { const h = A.closest("header") || A; return Math.round(h.getBoundingClientRect().bottom); };
  function open() {
    clearTimeout(timer);
    if (!el.isConnected) document.body.appendChild(el);
    panel.innerHTML = html();
    const top = headerBottom();
    panel.style.paddingTop = top + "px";
    el.querySelector(".am-back").style.top = top + "px";
    const out = panel.querySelector("[data-am-out]");
    if (out) out.addEventListener("click", (e) => { e.preventDefault(); close(); if (opts.logout) opts.logout(); });
    const inn = panel.querySelector("[data-am-in]");
    if (inn) inn.addEventListener("click", (e) => { e.preventDefault(); close(); if (opts.login) opts.login(); });
    el.classList.add("on");
    panel.style.setProperty("--am-h", panel.querySelector(".am-inner").scrollHeight + "px");
    A.setAttribute("aria-expanded", "true");
  }
  function close() { el.classList.remove("on"); A.setAttribute("aria-expanded", "false"); }
  function later() { clearTimeout(timer); timer = setTimeout(() => { if (!A.matches(":hover") && !panel.matches(":hover") && !el.contains(document.activeElement)) close(); }, 90); }
  A.setAttribute("aria-haspopup", "true");
  A.addEventListener("pointerenter", open); A.addEventListener("focus", open); A.addEventListener("pointerleave", later);
  const hd = A.closest("header");
  if (hd) Array.prototype.forEach.call(hd.children, (c) => { if (c !== A) c.addEventListener("pointerenter", close); });
  panel.addEventListener("pointerenter", () => clearTimeout(timer)); panel.addEventListener("pointerleave", later);
  el.querySelector(".am-back").addEventListener("pointerenter", later); el.querySelector(".am-back").addEventListener("click", close);
  el.addEventListener("focusout", (e) => { if (!el.contains(e.relatedTarget) && e.relatedTarget !== A) later(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && el.classList.contains("on")) { close(); A.focus({ preventScroll: true }); } });
  return { open, close, refresh() { if (el.classList.contains("on")) open(); }, el };
}
