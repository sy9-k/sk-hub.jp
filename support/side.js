// SK Hub Support の左メニュー（サポート記事のカテゴリ・お知らせ・お問い合わせ・システム稼働状況）と、カテゴリのアイコン
// 一覧・記事・お問い合わせの 3 つのページで共通。help.js が画面を切り替えたら "sp:route" を投げるので、そのたびに作り直す。
(function () {
  "use strict";
  const I18N = window.SKI18N;
  const t = I18N ? I18N.t : (s) => s;
  const S = location.hostname === "support.sk-hub.jp" ? "/" : "/support/";
  // 以前のページ内リンク（#malu など）とカテゴリの対応
  const HASH = { malu: "MALU", nagi: "Nagi", "y-filter": "Y-FILTER.", hub: "SK Hub Systems", toolbox: "SK's Toolbox", office: "SK Hub Office", study: "SK Study", account: "アカウント", lab: "SK's Lab", site: "このサイト", privacy: "情報と規約" };
  const hashOf = (c) => Object.keys(HASH).find((k) => HASH[k] === c) || "";
  const IMG = { "MALU": "/dictionary/ico/icon-192.png", "Nagi": "/nagi/ico/icon-192.png", "Y-FILTER.": "/y-filter/shared/icon.svg", "SK Hub Systems": "/assets/apple-touch-icon.png", "SK's Toolbox": "/toolbox/icon-192.png", "SK Hub Office": "/products/office/icon.png", "SK Study": "/study/ico/icon-192.png", "このサイト": "/assets/logo.svg" };
  // Material Symbols の名前（Google のアイコン）
  const MI = { "アカウント": "account_circle", "SK's Lab": "science", "情報と規約": "description" };
  // カテゴリのアイコン（要素を返す）
  function icon(c) {
    const s = document.createElement("span");
    if (MI[c]) {
      s.className = "ic mi";
      s.innerHTML = '<span class="msr msr--fill" aria-hidden="true">' + MI[c] + '</span>';
    } else if (IMG[c]) {
      s.className = "ic";
      const i = document.createElement("img");
      i.src = IMG[c]; i.alt = ""; if (/y-filter/.test(IMG[c])) i.className = "yf";
      s.appendChild(i);
    } else s.className = "ic ph";
    return s;
  }
  window.SPSide = { icon, HASH, hashOf, S };

  // 記事のデータ（articles.js）は、このファイルのあとに読み込まれるので、読み込みが終わってから始める
  document.addEventListener("DOMContentLoaded", function () {
  const box = document.querySelector("[data-sp-side]");
  if (!box || !window.SKArticles) return;
  let data = null;

  function link(cls, href, kids) {
    const a = document.createElement("a");
    a.className = cls; a.href = href;
    kids.forEach((k) => a.append(k));
    return a;
  }
  const span = (text, tag) => { const e = document.createElement(tag || "span"); e.textContent = text; return e; };
  const rule = () => { const d = document.createElement("div"); d.className = "rule"; return d; };

  function render() {
    if (!data) return;
    const q = new URLSearchParams(location.search);
    const id = q.get("a");
    const type = q.get("type") || "";
    const onContact = /\/contact\/?$/.test(location.pathname);
    const cur = id && data.articles.find((a) => a.id === id);
    const cat = cur ? cur.category : (HASH[location.hash.slice(1)] || "");
    const here = onContact ? "contact" : cur ? "article" : type === "news" ? "news" : "list";
    const base = onContact ? S : S;

    const nodes = [];
    nodes.push(link("ttl", S, [t("サポート")]), rule());
    const grp = document.createElement("div"); grp.className = "grp";
    const gh = document.createElement("div"); gh.className = "gh"; gh.textContent = t("サポート記事"); grp.append(gh);
    data.categories.forEach((c) => {
      const list = data.articles.filter((a) => a.category === c && a.type === "guide");
      if (!list.length) return;
      const open = cat === c;
      const a = link("it" + (open && here !== "article" ? " on" : ""), `${S}?type=guide#${hashOf(c)}`, [icon(c), span(t(c)), span(String(list.length), "em")]);
      grp.append(a);
      if (open && here === "article") {
        const sub = document.createElement("div"); sub.className = "sub";
        list.forEach((x) => { const s = document.createElement("a"); s.href = `${S}?a=${encodeURIComponent(x.id)}`; s.textContent = x.title; if (x.id === id) s.className = "on"; sub.append(s); });
        grp.append(sub);
      }
    });
    nodes.push(grp, rule());
    nodes.push(link("it big" + (here === "news" ? " on" : ""), `${S}?type=news`, [span(t("お知らせ"))]), rule());
    nodes.push(link("it big" + (here === "contact" ? " on" : ""), `${S}contact/`, [span(t("お問い合わせ"))]), rule());
    nodes.push(link("it big", "https://status.sk-hub.jp/", [span(t("システム稼働状況"))]));
    box.replaceChildren(...nodes);
  }
  window.SKArticles.load().then((d) => { data = d; render(); }).catch(() => {});
  document.addEventListener("sp:route", render);
  window.addEventListener("hashchange", render);
  });
})();
