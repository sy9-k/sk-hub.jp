// サポートの記事（お知らせ・サポート記事）の読み込みと、本文の変換（window.SKArticles）
// 2026-12-29: 記事の正（唯一の置き場所）を Cloudflare に一本化した。ふだんは support.sk-hub.jp の Worker＋D1 の
//   GET /api/articles（Cloudflare D1 の articles。公開中のものだけ）から読む。
//   ここが空・届かないときだけ、これまでどおりの予備から読む：SK Hub Systems（Cloud Firestore の articles。読み取り専用で残している）と
//   /support/articles.json（記事エディターの「バックアップ」で書き出したもの。同じ ID は Firestore のほうを使う）。
// 記事を書くのは admin.sk-hub.jp/articles/（記事エディター。開発者だけ）。保存先は Cloudflare D1 の articles。
// 本文の parseBody の規則は _workers/support/src/articles.js（Worker 側）と同じ。変えるときは両方そろえる。
(function () {
  "use strict";

  const HUB = { projectId: "y-filter-systems", apiKey: "AIzaSyB4gqzPEPyP0NrEJw33-OTAxUrF48MmiuI" }; // frameworks/check.js と同じ
  const QUERY_URL = `https://firestore.googleapis.com/v1/projects/${HUB.projectId}/databases/(default)/documents:runQuery?key=${HUB.apiKey}`;
  const CACHE_KEY = "skhub_articles";
  const CACHE_MS = 5 * 60 * 1000; // 同じタブでは 5 分間は読み直さない（読み取りの回数を減らす）
  // Cloudflare（Worker＋D1）の公開の記事 API。support.sk-hub.jp では同じ場所（相対パス）、ほかのページからは support.sk-hub.jp へ
  const API_ORIGIN = location.hostname === "support.sk-hub.jp" ? "" : "https://support.sk-hub.jp";
  const ARTICLES_API = `${API_ORIGIN}/api/articles`;

  // カテゴリの並び順（記事にこれ以外のカテゴリがあれば後ろに足す）
  const CATEGORIES = ["MALU", "Nagi", "Y-FILTER.", "SK Hub Systems", "SK's Toolbox", "SK Hub Office", "SK Study", "アカウント", "SK's Lab", "このサイト", "情報と規約"];

  // ---------- 本文の書き方 ----------
  // 1 行 = 1 段落。行の頭で種類が決まる（空の行は無視）
  //   ## 見出し   > 補足   1. 手順（続けて書くと 1 つの手順にまとまる）   - 箇条書き
  //   文中の [文字](URL) はリンクになる
  function parseBody(text) {
    const blocks = [];
    String(text || "").split(/\r?\n/).forEach((raw) => {
      const line = raw.trim();
      if (!line) return;
      let m;
      const last = blocks[blocks.length - 1];
      if ((m = line.match(/^##\s+(.*)$/))) blocks.push({ h: m[1] });
      else if ((m = line.match(/^>\s?(.*)$/))) blocks.push({ note: m[1] });
      else if ((m = line.match(/^\d+[.．)]\s*(.*)$/))) {
        if (last && last.steps) last.steps.push(m[1]); else blocks.push({ steps: [m[1]] });
      } else if ((m = line.match(/^[-・*]\s+(.*)$/))) {
        if (last && last.list) last.list.push(m[1]); else blocks.push({ list: [m[1]] });
      } else blocks.push({ p: line });
    });
    return blocks;
  }

  function bodyToText(blocks) {
    const lines = [];
    (blocks || []).forEach((b) => {
      if (b.h) lines.push(`## ${b.h}`);
      if (b.p) lines.push(b.p);
      if (b.note) lines.push(`> ${b.note}`);
      if (b.steps) b.steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
      if (b.list) b.list.forEach((s) => lines.push(`- ${s}`));
    });
    return lines.join("\n");
  }

  // 文中の [文字](URL) をリンクに、`文字` をコード（ID・アドレスなど）にして、それ以外は文字として入れる
  function inline(parent, text) {
    const re = /\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      if (m[3] != null) {
        const code = document.createElement("code");
        code.textContent = m[3];
        parent.appendChild(code);
        last = re.lastIndex;
        continue;
      }
      const a = document.createElement("a");
      const href = /^(https?:|\/|#|mailto:)/.test(m[2]) ? m[2] : "#";
      // サイト内のページは、いまの言語のページへ
      a.href = href.startsWith("/") && window.SKI18N ? window.SKI18N.path(href) : href;
      a.textContent = m[1];
      if (/^https?:/.test(m[2])) { a.target = "_blank"; a.rel = "noopener"; }
      parent.appendChild(a);
      last = re.lastIndex;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
    return parent;
  }

  // 本文（段落のリスト）を要素にする。サポートページと記事エディターのプレビューで使う
  function renderBody(blocks) {
    const body = document.createElement("div");
    body.className = "help-body";
    const add = (tag, className, text) => {
      const e = document.createElement(tag);
      if (className) e.className = className;
      body.appendChild(text == null ? e : inline(e, text));
      return e;
    };
    (blocks || []).forEach((b) => {
      if (b.h) { const h = document.createElement("h3"); h.textContent = b.h; body.appendChild(h); }
      if (b.p) add("p", null, b.p);
      if (b.note) add("p", "help-note", b.note);
      if (b.steps) { const ol = add("ol", "help-steps"); b.steps.forEach((s) => ol.appendChild(inline(document.createElement("li"), s))); }
      if (b.list) { const ul = add("ul", "help-bullets"); b.list.forEach((s) => ul.appendChild(inline(document.createElement("li"), s))); }
    });
    return body;
  }

  // ---------- 読み込み ----------
  // 訳は tr: { en: { title, summary, body（段落のリスト） } } にそろえる
  //   SK Hub Systems … translations: { en: { title, summary, body（書き方の文字列） } }
  //   articles.json   … i18n: { en: { title, summary, body（段落のリスト） } }
  function fromFirestore(fields) {
    const v = (f) => (f ? (f.stringValue ?? f.booleanValue ?? f.integerValue ?? f.doubleValue ?? f.timestampValue ?? null) : null);
    const tr = {};
    const map = fields.translations && fields.translations.mapValue && fields.translations.mapValue.fields;
    Object.entries(map || {}).forEach(([code, value]) => {
      const f = (value.mapValue && value.mapValue.fields) || {};
      if (v(f.title)) tr[code] = { title: v(f.title), summary: v(f.summary) || "", body: parseBody(v(f.body) || "") };
    });
    return {
      order: Number(v(fields.order) || 0),
      type: v(fields.type) || "guide",
      important: v(fields.important) === true,
      date: v(fields.date) || "",
      category: v(fields.category) || "",
      // 出す地域（["jp","kr"]）。なければカテゴリのプロダクトで決まる（support.js の SKRegion.showsArticle）
      regions: (((fields.regions || {}).arrayValue || {}).values || []).map((x) => x.stringValue).filter(Boolean),
      title: v(fields.title) || "",
      summary: v(fields.summary) || "",
      body: parseBody(v(fields.body) || ""),
      tr
    };
  }

  // いまの言語の記事にする（訳がなければ日本語のまま untranslated: true）
  function localize(a) {
    const lang = window.SKI18N ? window.SKI18N.lang : "ja";
    if (lang === "ja") return a;
    const tr = (a.tr || a.i18n || {})[lang];
    if (!tr || !tr.title) return { ...a, untranslated: true };
    return { ...a, title: tr.title, summary: tr.summary || "", body: tr.body || a.body };
  }

  async function fromHub() {
    const res = await fetch(QUERY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "articles" }],
          where: { fieldFilter: { field: { fieldPath: "published" }, op: "EQUAL", value: { booleanValue: true } } }
        }
      })
    });
    if (!res.ok) throw new Error(String(res.status));
    const rows = await res.json();
    return rows.filter((r) => r.document).map((r) => ({ id: r.document.name.split("/").pop(), ...fromFirestore(r.document.fields || {}) }));
  }

  async function fromJson() {
    const res = await fetch("/support/articles.json", { cache: "no-cache" });
    const data = await res.json();
    return data.articles || [];
  }

  // Cloudflare D1 の記事（正）。articles.json と同じ形（本文は段落のリスト、訳は i18n）で返ってくる
  async function fromCloudflare() {
    const res = await fetch(ARTICLES_API, { cache: "no-cache" });
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.json();
    if (!data || !Array.isArray(data.articles)) throw new Error("shape");
    return data.articles;
  }

  // その地域で出さないプロダクトの記事（と、regions に入っていない記事）は外し、カテゴリも空になったものは出さない
  function withCategories(articles, region) {
    const R = window.SKRegion;
    const shown = R ? articles.filter((a) => R.showsArticle(region, a)) : articles;
    const extra = [...new Set(shown.map((a) => a.category))].filter((c) => c && !CATEGORIES.includes(c));
    const categories = [...CATEGORIES, ...extra].filter((c) => shown.some((a) => a.category === c));
    return { articles: shown.map(localize), categories, region };
  }

  let pending = null;
  function load() {
    if (pending) return pending;
    pending = (async () => {
      const region = window.SKRegion ? await window.SKRegion.resolve() : "";
      try {
        const cached = JSON.parse(sessionStorage.getItem(CACHE_KEY) || "null");
        if (cached && Date.now() - cached.t < CACHE_MS) return withCategories(cached.articles, region);
      } catch (e) { /* 読めなければ読み直す */ }
      // ① Cloudflare（正）。1 本でも返ってきたらそれを使う（Firestore は読まない）
      const cloudflare = await fromCloudflare().catch(() => null);
      let articles;
      if (cloudflare && cloudflare.length) {
        articles = cloudflare;
      } else {
        // ② 予備: Cloudflare が空・届かないときだけ、これまでどおり Firestore（優先）＋ articles.json の合算
        const [hub, json] = await Promise.all([fromHub().catch(() => []), fromJson().catch(() => [])]);
        const ids = new Set(hub.map((a) => a.id));
        articles = hub.concat(json.filter((a) => !ids.has(a.id)));
      }
      try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), articles })); } catch (e) { /* 保存できなくても動く */ }
      return withCategories(articles, region);
    })();
    return pending;
  }

  // 記事エディターで保存したあと、このタブの古い記事を使わないように
  function clearCache() {
    try { sessionStorage.removeItem(CACHE_KEY); } catch (e) { /* 同上 */ }
    pending = null;
  }

  window.SKArticles = { CATEGORIES, load, clearCache, parseBody, bodyToText, renderBody, inline, fromJson, fromCloudflare, ARTICLES_API };
})();
