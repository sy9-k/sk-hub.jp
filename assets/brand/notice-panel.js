// SK — サイト内のお知らせパネル（SK's Brand）
//   ヘッダー上段の「お知らせ」と、スマホのヘッダーのベルから開く。PC は右寄せのドロップダウン（幅 456・1px の線・角 24・影なし）、
//   スマホはヘッダーの下から画面の下まで（ほぼ全画面のシート）。
//   中身は、アカウントのページのお知らせ（/account/ の「お知らせ」）と同じもの:
//     ・SK から届いたお知らせ … accounts/{UID}/notices
//     ・サポートのお知らせ（記事の news）… /support/articles.js の SKArticles.load()
//     ・未読 … accounts/{UID} の noticesSeenAt より新しいもの（サポートの news は日付だけ）
//   開いたら既読にする（アカウントのページと同じく noticesSeenAt を更新する）。
//   Firebase は、このファイルを読み込んだだけでは読まない（アカウントでログインしているときだけ、アカウントの印 skhub_account があるときだけ呼ぶ）
(function () {
  "use strict";

  const NEWS_URL = "https://support.sk-hub.jp/?type=news";
  const LOGIN_URL = "/account/";
  const NOTICE_MAX = 8;   // 読み込む上限（アカウントのページと同じ）
  const SHOW_MAX = 4;     // パネルに並べる数
  const t = (s, v) => (window.SKI18N && window.SKI18N.t ? window.SKI18N.t(s, v) : (v ? s.replace(/\{(\w+)\}/g, (m, k) => (v[k] != null ? v[k] : m)) : s));
  const $ = (sel, root = document) => root.querySelector(sel);

  const desktopAnchor = $(".site-header .hd-util [data-notice-trigger]");
  const bell = $(".site-header [data-notice-bell]");
  if (!desktopAnchor && !bell) return;

  // ---------- ログインの印（assets/site.js と同じ localStorage の skhub_account） ----------
  function readHint() {
    try { return JSON.parse(localStorage.getItem("skhub_account") || "null"); } catch (e) { return null; }
  }
  function unreadCount() {
    const h = readHint();
    return h ? Math.max(0, Number(h.unread) || 0) : 0;
  }

  // ヘッダー上段の「お知らせ」をボタンにする（未ログインのときは、押すとサポートのお知らせの一覧へ）
  let trigger = null;
  if (desktopAnchor) {
    trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = `${desktopAnchor.className} hd-news`.trim();
    trigger.dataset.noticeTrigger = "";
    trigger.innerHTML = desktopAnchor.innerHTML;
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-controls", "sk-notice-panel");
    trigger.setAttribute("aria-expanded", "false");
    const dot = document.createElement("i");
    dot.className = "np-dot";
    dot.setAttribute("aria-hidden", "true");
    dot.hidden = true;
    trigger.append(dot);
    desktopAnchor.replaceWith(trigger);
  }

  // 未読があれば Signal の点を出す（ヘッダーの「お知らせ」と、スマホのベル）
  function syncDots() {
    const on = unreadCount() > 0;
    [trigger, bell].forEach((b) => {
      if (!b) return;
      const d = b.querySelector(".np-dot");
      if (d) d.hidden = !on;
    });
  }
  syncDots();
  document.addEventListener("skhub:account", syncDots);

  // ---------- パネル ----------
  let panel = null;
  let countEl = null;
  let listEl = null;
  let footEl = null;
  let busy = false;

  function bellIcon() {
    return '<span class="msr" aria-hidden="true">notifications</span>';
  }

  function buildPanel() {
    panel = document.createElement("aside");
    panel.className = "np";
    panel.id = "sk-notice-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", t("お知らせ"));
    panel.tabIndex = -1;
    panel.hidden = true;
    const head = document.createElement("div");
    head.className = "np-head";
    const hl = document.createElement("div");
    hl.className = "np-head-l";
    const h = document.createElement("h2");
    h.className = "np-h";
    h.textContent = t("お知らせ");
    countEl = document.createElement("span");
    countEl.className = "np-count";
    hl.append(h, countEl);
    const all = document.createElement("a");
    all.className = "np-all";
    all.href = NEWS_URL;
    all.textContent = t("すべて見る →");
    head.append(hl, all);
    listEl = document.createElement("div");
    listEl.className = "np-list";
    footEl = document.createElement("a");
    footEl.className = "np-foot";
    footEl.href = NEWS_URL;
    footEl.textContent = t("お知らせの一覧を見る →");
    panel.append(head, listEl, footEl);
    document.body.append(panel);
    return panel;
  }

  function isMobile() {
    return window.matchMedia("(max-width: 680px)").matches && !document.documentElement.classList.contains("hd-compact");
  }

  function place() {
    const mobile = isMobile();
    panel.classList.toggle("is-m", mobile);
    if (mobile) {
      const header = $(".site-header");
      const hr = header ? header.getBoundingClientRect() : { bottom: 52 };
      panel.style.top = `${Math.max(8, Math.round(hr.bottom + 8))}px`;
      panel.style.left = "";
      panel.style.right = "";
      // ホームバー（ノッチ端末の下の余白）ぶん、シートの下端を上げる（env() が使えない環境では 10px のまま）
      panel.style.bottom = (window.CSS && CSS.supports && CSS.supports("bottom", "calc(10px + env(safe-area-inset-bottom, 0px))")) ? "calc(10px + env(safe-area-inset-bottom, 0px))" : "10px";
    } else {
      const r = (trigger || bell).getBoundingClientRect();
      panel.style.top = `${Math.round(r.bottom + 10)}px`;
      panel.style.right = "32px";
      panel.style.left = "auto";
      panel.style.bottom = "auto";
    }
  }

  function setExpanded(v) {
    [trigger, bell].forEach((b) => { if (b) b.setAttribute("aria-expanded", String(v)); });
  }

  function onKey(e) { if (e.key === "Escape") close(true); }
  function onDocDown(e) {
    if (!panel || panel.hidden) return;
    if (panel.contains(e.target) || (trigger && trigger.contains(e.target)) || (bell && bell.contains(e.target))) return;
    close(false);
  }
  function onScroll() { if (panel && !panel.hidden) close(false); }

  function open() {
    if (!panel) buildPanel();
    place();
    panel.hidden = false;
    setExpanded(true);
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDocDown, true);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    refresh();
    try { panel.focus({ preventScroll: true }); } catch (e) { /* そのまま */ }
  }
  function onResize() { if (panel && !panel.hidden) place(); }

  function close(restoreFocus) {
    if (!panel || panel.hidden) return;
    panel.hidden = true;
    setExpanded(false);
    document.removeEventListener("keydown", onKey);
    document.removeEventListener("pointerdown", onDocDown, true);
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", onResize);
    if (restoreFocus && trigger) { try { trigger.focus({ preventScroll: true }); } catch (e) { /* そのまま */ } }
  }

  function toggle() { if (panel && !panel.hidden) close(true); else open(); }

  if (trigger) trigger.addEventListener("click", () => {
    if (!readHint()) { location.href = NEWS_URL; return; }
    toggle();
  });
  if (bell) bell.addEventListener("click", () => {
    if (!readHint()) { location.href = NEWS_URL; return; }
    toggle();
  });

  // ---------- 中身を描く ----------
  function stateBox({ loading, icon, title, text, linkLabel, linkHref }) {
    const box = document.createElement("div");
    box.className = `np-state${loading ? " np-state--loading" : ""}`;
    if (loading) {
      const sp = document.createElement("span");
      sp.className = "np-spin";
      sp.setAttribute("aria-hidden", "true");
      box.append(sp);
    } else if (icon === "bell") {
      const ic = document.createElement("span");
      ic.className = "np-state__icon";
      ic.innerHTML = bellIcon();
      box.append(ic);
    }
    if (title) { const h = document.createElement("p"); h.className = "np-state__title"; h.textContent = title; box.append(h); }
    if (text) { const p = document.createElement("p"); p.className = "np-state__text"; p.textContent = text; box.append(p); }
    if (linkLabel && linkHref) { const a = document.createElement("a"); a.className = "np-state__link"; a.href = linkHref; a.textContent = linkLabel; box.append(a); }
    return box;
  }

  function renderLoading() {
    countEl.textContent = "";
    listEl.replaceChildren(stateBox({ loading: true, title: t("読み込んでいます…") }));
  }

  function tagEl(label, kind) {
    const s = document.createElement("span");
    s.className = `np-tag ${kind}`;
    s.textContent = label;
    return s;
  }

  function toDate(v) {
    if (!v) return null;
    if (typeof v.toDate === "function") return v.toDate();
    if (v instanceof Date) return v;
    if (typeof v.toMillis === "function") return new Date(v.toMillis());
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }

  function pad2(n) { return String(n).padStart(2, "0"); }
  function fmtWhen(at, dateOnly) {
    const now = new Date();
    const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const days = Math.round((startOf(now) - startOf(at)) / 86400000);
    const hm = `${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
    if (days === 0) return dateOnly ? t("今日") : t("今日 {time}", { time: hm });
    if (days === 1) return dateOnly ? t("昨日") : t("昨日 {time}", { time: hm });
    if (at.getFullYear() === now.getFullYear()) return t("{month}月{day}日", { month: at.getMonth() + 1, day: at.getDate() });
    return t("{year}年{month}月{day}日", { year: at.getFullYear(), month: at.getMonth() + 1, day: at.getDate() });
  }

  function noticeTitle(n) {
    if (n.source === "sk" && n.kind === "reply" && n.contactId) {
      return t("お問い合わせ（受付番号 {id}）への返事", { id: String(n.contactId).slice(0, 8).toUpperCase() });
    }
    return n.title || "";
  }

  function itemEl(n) {
    const a = document.createElement("a");
    a.className = `np-it${n.unread ? " unread" : ""}`;
    a.href = n.source === "news" ? `https://support.sk-hub.jp/?a=${encodeURIComponent(n.id)}` : "/account/#notices";
    if (n.source === "news") a.setAttribute("target", "_self");
    const dot = document.createElement("i");
    dot.className = "np-bdot";
    dot.setAttribute("aria-hidden", "true");
    const body = document.createElement("div");
    body.className = "np-body";
    const meta = document.createElement("div");
    meta.className = "np-meta";
    meta.append(tagEl(n.source === "sk" ? t("SK から") : t("サポート"), n.source === "sk" ? "is-sk" : "is-sup"));
    if (n.important) meta.append(tagEl(t("重要"), "is-imp"));
    const time = document.createElement("time");
    time.dateTime = n.at.toISOString();
    time.textContent = fmtWhen(n.at, !!n.dateOnly);
    meta.append(time);
    const title = document.createElement("p");
    title.className = "np-title";
    title.textContent = noticeTitle(n);
    const text = document.createElement("p");
    text.className = "np-text";
    text.textContent = n.source === "news" ? (n.summary || "") : (n.body || "");
    body.append(meta, title, text);
    a.append(dot, body);
    return a;
  }

  function renderList(items) {
    const unread = items.filter((n) => n.unread).length;
    countEl.textContent = unread ? t("未読 {n} 件", { n: unread }) : "";
    if (!items.length) {
      listEl.replaceChildren(stateBox({
        icon: "bell",
        title: t("新しいお知らせはありません"),
        text: t("SK から届いたお知らせや、サポートの新着記事が、ここに並びます。")
      }));
      return;
    }
    listEl.replaceChildren(...items.slice(0, SHOW_MAX).map(itemEl));
  }

  // ---------- データ（アカウントのページのお知らせと同じ並べ方） ----------
  async function fetchNotices() {
    const { DATA_API_ENABLED } = await import("/assets/hub/data-api-core.js");
    const { currentUser, markNoticesSeen, db } = await import("/assets/hub/account.js");
    const user = await currentUser();
    if (!user) return { signedOut: true, items: [], user: null, markNoticesSeen };

    let account;
    let personal;
    if (DATA_API_ENABLED) {
      // Phase 5-B: data.sk-hub.jp（GET /me/account・GET /me/notices）から読む
      const { dataRequest } = await import("/assets/hub/data-api.js");
      const [a, n] = await Promise.all([
        dataRequest("/me/account", { auth: true }).catch(() => ({ account: null })),
        dataRequest("/me/notices?limit=30", { auth: true }).catch(() => ({ notices: [] }))
      ]);
      account = (a && a.account) || {};
      const seenAt = toDate(account.noticesSeenAt);
      personal = ((n && n.notices) || []).map((x) => {
        const at = toDate(x.createdAt) || new Date();
        return { source: "sk", id: x.id, at, unread: !seenAt || at > seenAt, ...x };
      });
    } else {
      const fs = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js");
      const [accountSnap, personalSnap] = await Promise.all([
        fs.getDoc(fs.doc(db, "accounts", user.uid)).catch(() => ({ exists: () => false, data: () => ({}) })),
        fs.getDocs(fs.query(fs.collection(db, "accounts", user.uid, "notices"), fs.orderBy("createdAt", "desc"), fs.limit(30))).catch(() => ({ docs: [] }))
      ]);
      account = accountSnap.exists() ? accountSnap.data() : {};
      const seenAt = toDate(account.noticesSeenAt);
      personal = (personalSnap.docs || []).map((d) => {
        const n = d.data();
        const at = toDate(n.createdAt) || new Date();
        return { source: "sk", id: d.id, at, unread: !seenAt || at > seenAt, ...n };
      });
    }
    const seen = toDate(account.noticesSeenAt);
    // サポートのお知らせ（日付だけ）は、前に開いた日（まだなら、アカウントを作った日）より後の日付のものを未読にする
    const since = seen || toDate(account.createdAt) || new Date();
    const newsSince = new Date(since.getFullYear(), since.getMonth(), since.getDate() + 1);

    let news = [];
    try {
      const data = window.SKArticles ? await window.SKArticles.load() : { articles: [] };
      news = (data.articles || []).filter((a) => a.type === "news" && a.date).map((a) => {
        const at = new Date(`${a.date}T00:00:00`);
        return { source: "news", id: a.id, at, dateOnly: true, unread: at >= newsSince, ...a };
      });
    } catch (e) { /* サポートのお知らせが読めなくても、SK からのお知らせは出す */ }

    const items = [...personal, ...news].sort((a, b) => b.at - a.at).slice(0, NOTICE_MAX);
    return { signedOut: false, items, user, markNoticesSeen };
  }

  async function refresh() {
    if (busy) return;
    busy = true;
    renderLoading();
    try {
      const res = await fetchNotices();
      if (!panel || panel.hidden) { busy = false; return; }
      if (res.signedOut) {
        countEl.textContent = "";
        listEl.replaceChildren(stateBox({
          icon: "bell",
          title: t("ログインすると、お知らせが届きます"),
          text: t("SK から届いたお知らせや、サポートの新着記事が、ここに並びます。"),
          linkLabel: t("ログイン・アカウントを作成"),
          linkHref: LOGIN_URL
        }));
        busy = false;
        return;
      }
      renderList(res.items);
      // 開いたら既読にする（アカウントのページの「お知らせ」を開いたときと同じく noticesSeenAt を更新する）
      const hasUnread = res.items.some((n) => n.unread);
      if (hasUnread && typeof res.markNoticesSeen === "function") {
        setTimeout(() => { try { res.markNoticesSeen(res.user).catch(() => {}); } catch (e) { /* 書けなくても表示はそのまま */ } }, 500);
      }
    } catch (err) {
      if (panel && !panel.hidden) {
        countEl.textContent = "";
        listEl.replaceChildren(stateBox({
          icon: "bell",
          title: t("お知らせを読み込めませんでした"),
          text: t("通信状況を確かめて、もう一度お試しください。"),
          linkLabel: t("サポートのお知らせを見る"),
          linkHref: NEWS_URL
        }));
      }
    } finally {
      busy = false;
    }
  }
})();
