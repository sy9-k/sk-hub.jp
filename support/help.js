// SK Hub Support（https://support.sk-hub.jp/）のお知らせ・サポート記事
// 記事の読み込みと本文の表示は support/articles.js（window.SKArticles）。一覧は ?type=news|guide ・ #カテゴリ で絞り込み、記事は ?a=記事ID で開く。
// 左メニュー・カテゴリのアイコンは support/side.js（window.SPSide）。support/articles.js のあとに動かすため、読み込みが終わってから始める
document.addEventListener("DOMContentLoaded", function () {
  "use strict";

  const root = document.querySelector("[data-help]");
  if (!root || !window.SKArticles || !window.SPSide) return;
  const { inline, renderBody } = window.SKArticles;
  const { icon, HASH, hashOf, S: SUPPORT } = window.SPSide;
  const I18N = window.SKI18N;
  const t = I18N.t;

  const listView = root.querySelector("[data-help-list-view]");
  const listEl = root.querySelector("[data-help-list]");
  const countEl = root.querySelector("[data-help-count]");
  const titleEl = root.querySelector("[data-help-title]");
  const articleEl = root.querySelector("[data-help-article]");
  const searchEl = document.querySelector("[data-help-search]");
  const typeBtns = [...root.querySelectorAll("[data-help-type]")];
  const topicsEl = document.querySelector("[data-help-topics]");
  const baseTitle = document.title;

  const TYPE_LABEL = { news: t("お知らせ"), guide: t("サポート記事") };
  const categoryName = (c) => t(c);
  const CHEV = '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="m9 5 7 7-7 7"/></svg>';

  let articles = [];
  let categories = [];
  const state = { type: "", category: "", query: "" };

  const el = (tag, className, text) => {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text != null) e.textContent = text;
    return e;
  };
  const articleUrl = (id) => `${SUPPORT}?a=${encodeURIComponent(id)}`;
  const plainText = (a) => [a.title, a.summary, ...(a.body || []).map((b) => [b.p, b.h, b.note, ...(b.steps || []), ...(b.list || [])].filter(Boolean).join(" "))].join(" ").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").toLowerCase();

  function tag(a) {
    const frag = document.createDocumentFragment();
    frag.append(el("span", "tg", TYPE_LABEL[a.type] || a.type));
    if (a.important) frag.append(el("span", "tg dark", t("重要")));
    return frag;
  }

  // ---------- トピック（カテゴリごとのカード。記事の数つき） ----------
  function renderTopics() {
    if (!topicsEl) return;
    topicsEl.replaceChildren(...categories.map((c) => {
      const b = el("a", "ca sm");
      b.href = `${SUPPORT}?type=guide#${hashOf(c)}`;
      const tx = el("span", "tx");
      tx.append(el("b", null, categoryName(c)), el("small", null, t("{n} 件", { n: articles.filter((a) => a.category === c).length })));
      b.append(icon(c), tx);
      b.insertAdjacentHTML("beforeend", CHEV);
      b.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        state.type = "guide"; state.category = c; state.query = "";
        if (searchEl) searchEl.value = "";
        syncUrl(true);
        renderList();
        document.getElementById("articles").scrollIntoView({ behavior: "smooth", block: "start" });
      });
      return b;
    }));
  }

  // ---------- 一覧 ----------
  function renderList() {
    typeBtns.forEach((b) => b.setAttribute("aria-selected", String(b.dataset.helpType === state.type)));
    if (titleEl) titleEl.textContent = state.type === "news" ? t("お知らせ") : state.category ? categoryName(state.category) : t("サポート記事");
    renderTopics();
    const q = state.query.trim().toLowerCase();
    let shown = articles.filter((a) =>
      (!state.type || a.type === state.type) &&
      (!state.category || a.category === state.category) &&
      (!q || plainText(a).includes(q)));
    // 重要なお知らせ → お知らせ → サポート記事の順に、それぞれ新しい順（同じ日はデータの順）
    const rank = (a) => (a.type === "news" ? (a.important ? 0 : 1) : 2);
    shown = shown.slice().sort((x, y) => (rank(x) - rank(y)) || y.date.localeCompare(x.date) || (x._i - y._i));

    countEl.textContent = t("{n} 件の記事", { n: shown.length });
    if (!shown.length) {
      const li = el("li", "empty");
      inline(li, t("見つかりませんでした。ほかの言葉で探すか、[お問い合わせ](/contact/) ください。"));
      listEl.replaceChildren(li);
      return;
    }
    listEl.replaceChildren(...shown.map((a) => {
      const li = el("li");
      const link = el("a");
      link.href = articleUrl(a.id);
      link.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        openArticle(a.id, true);
      });
      const tt = el("span", "t");
      tt.append(el("b", null, a.title), el("small", null, a.summary || ""));
      const m = el("span", "m");
      const time = el("time", null, I18N.date(a.date));
      time.dateTime = a.date;
      const tags = el("span", "tgs");
      tags.append(tag(a));
      m.append(tags, el("span", "cc", categoryName(a.category)), time);
      link.append(tt, m);
      li.append(link);
      return li;
    }));
  }

  // ---------- 記事 ----------
  function openArticle(id, push) {
    const a = articles.find((x) => x.id === id);
    if (!a) { showList(push); return; }
    if (push) history.pushState({ a: id }, "", articleUrl(id));

    const crumb = el("p", "crumb");
    const back = el("a", null, categoryName(a.category));
    back.href = `${SUPPORT}?type=${a.type}#${hashOf(a.category)}`;
    crumb.append(back);

    const meta = el("p", "meta");
    const time = el("time", null, I18N.date(a.date));
    time.dateTime = a.date;
    meta.append(tag(a), time);

    const nodes = [crumb, el("h1", null, a.title), meta];
    if (a.summary) nodes.push(el("p", "lead", a.summary));
    // 訳がまだない記事は日本語で出す
    if (a.untranslated) nodes.push(el("p", "doc-lang-note", t("この記事は、まだ日本語でのみ提供しています。")));
    nodes.push(renderBody(a.body));

    // 同じカテゴリの記事
    const related = articles.filter((x) => x.id !== a.id && x.category === a.category && x.type === a.type).slice(0, 4);
    if (related.length) {
      nodes.push(el("h3", "sec", t("{category} の記事", { category: categoryName(a.category) })));
      const grid = el("div", "ca-grid");
      related.forEach((r) => {
        const c = el("a", "ca");
        c.href = articleUrl(r.id);
        const tx = el("span", "tx");
        tx.append(el("b", null, r.title), el("small", null, r.summary || ""));
        c.append(icon(r.category), tx);
        c.insertAdjacentHTML("beforeend", CHEV);
        c.addEventListener("click", (e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); openArticle(r.id, true); });
        grid.append(c);
      });
      nodes.push(grid);
    }
    articleEl.replaceChildren(...nodes);
    articleEl.hidden = false;
    listView.hidden = true;
    document.title = `${a.title} | SK Hub Support`;
    document.dispatchEvent(new Event("sp:route"));
    window.scrollTo({ top: 0 });
  }

  function showList(push) {
    articleEl.hidden = true;
    listView.hidden = false;
    document.title = baseTitle;
    if (push) syncUrl(true);
    renderList();
    document.dispatchEvent(new Event("sp:route"));
  }

  // 一覧の絞り込みを URL に反映する（?type=news など）
  function syncUrl(push) {
    const params = new URLSearchParams();
    if (state.type) params.set("type", state.type);
    const url = `${SUPPORT}${params.toString() ? `?${params}` : ""}${state.category ? `#${hashOf(state.category)}` : ""}`;
    if (push) history.pushState({}, "", url); else history.replaceState({}, "", url);
    document.dispatchEvent(new Event("sp:route"));
  }

  function route() {
    const params = new URLSearchParams(location.search);
    const id = params.get("a");
    state.type = ["news", "guide"].includes(params.get("type")) ? params.get("type") : "";
    // 検索（ヘッダーの検索の画面から ?q=言葉 で来る）
    const q = params.get("q");
    if (q !== null) { state.query = q.slice(0, 100); if (searchEl) searchEl.value = state.query; }
    state.category = HASH[location.hash.slice(1)] || "";
    if (id) openArticle(id, false); else showList(false);
  }

  typeBtns.forEach((b) => b.addEventListener("click", () => { state.type = b.dataset.helpType; syncUrl(); renderList(); }));
  if (searchEl) {
    const form = searchEl.closest("form");
    if (form) form.addEventListener("submit", (e) => e.preventDefault());
    searchEl.addEventListener("input", () => {
      state.query = searchEl.value;
      if (!listView.hidden) renderList(); else { showList(true); }
    });
  }
  window.addEventListener("popstate", route);
  window.addEventListener("hashchange", route);

  window.SKArticles.load()
    .then((data) => {
      // 同じ日付の記事の並び（記事エディターの「並び順」。なければ読み込んだ順）
      articles = data.articles.map((a, i) => ({ ...a, _i: typeof a.order === "number" ? a.order : i }));
      categories = data.categories;
      route();
    })
    .catch(() => {
      listEl.replaceChildren(el("li", "empty", t("記事を読み込めませんでした。時間をおいて再度お試しください。")));
    });
});
