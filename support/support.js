// SK Hub Support（support.sk-hub.jp）の共通部分: ヘッダーのメニュー・sk-hub.jp からの引き継ぎ・RedFlag Checker
// ページの元は sk-hub.jp の /support/（Cloudflare Worker が support.sk-hub.jp で返す。_workers/support/）。
// ヘッダー・言語の切り替え（/lang/）・表示・アカウントのメニュー・サポートID は sk-hub.jp と同じ /assets/site.js が動かす。
// このファイルは site.js より先に読み込む（window.SK_HEADER でヘッダーのメニューをサポート向けにするため）。
//
// support.sk-hub.jp は sk-hub.jp と別の場所なので、言語・表示・利用規約の同意・サポートID・ログインは
// sk-hub.jp の /assets/hub/bridge.html（見えない iframe）から受け取る（window.SKBridge）。
(function () {
  "use strict";

  const I18N = window.SKI18N;
  const t = I18N ? I18N.t : (s) => s;
  const ON_SUBDOMAIN = location.hostname === "support.sk-hub.jp";
  const BRIDGE_URL = "https://sk-hub.jp/assets/hub/bridge.html";
  const BRIDGE_ORIGIN = "https://sk-hub.jp";
  const MAIN = "https://sk-hub.jp";

  // ---------- ヘッダーのメニュー（site.js）。サポート記事・お知らせ・お問い合わせと、「SK のサイト」（sk-hub.jp へのリンク） ----------
  // 記事の分類は help.js の HASH_CATEGORY と同じ #malu など
  const SUPPORT = ON_SUBDOMAIN ? "/" : "/support/";
  // スマホのメニュー（site.js の renderMobileMenu）で使う、いちばん下のカードとフッター
  const S_STATUS_CARD = { label: t("システム稼働状況"), sub: t("いまの稼働状況を確認。"), href: "https://status.sk-hub.jp/", icon: "pulse" };
  const S_NEWS_CARD = { label: t("お知らせを見る"), sub: t("サービスや規約のお知らせ。"), href: `${SUPPORT}?type=news`, icon: "bell" };
  const S_FOOT = {
    copy: "© 2026 SK",
    note: t("サーバー基盤: SK Hub Systems"),
    links: [
      [t("利用規約とプライバシーポリシー"), `${MAIN}/policies/`],
      [t("お問い合わせ"), `${SUPPORT}contact/`],
      [t("言語"), `${MAIN}/lang/`]
    ]
  };
  window.SK_HEADER = {
    menus: {
      guides: {
        title: t("サポート記事"),
        groups: [
          {
            title: t("サポート記事"), href: SUPPORT,
            items: [
              [t("すべての記事"), SUPPORT],
              [t("アカウント"), `${SUPPORT}#account`],
              [t("このサイト"), `${SUPPORT}#site`],
              [t("情報と規約"), `${SUPPORT}#privacy`]
            ]
          },
          {
            title: t("プロダクトごと"), href: SUPPORT,
            items: [
              ["Y-FILTER.", `${SUPPORT}#y-filter`],
              ["MALU", `${SUPPORT}#malu`],
              ["Nagi", `${SUPPORT}#nagi`],
              ["SK Hub Systems", `${SUPPORT}#hub`],
              ["SK's Toolbox", `${SUPPORT}#toolbox`],
              ["SK Hub Office", `${SUPPORT}#office`],
              ["SK's Lab", `${SUPPORT}#lab`]
            ]
          },
          {
            title: t("お知らせ"), href: `${SUPPORT}?type=news`,
            items: [
              [t("すべてのお知らせ"), `${SUPPORT}?type=news`],
              [t("アップデート"), `${MAIN}/updates/`],
              ["Newsroom", `${MAIN}/newsroom/`]
            ]
          },
          {
            title: t("お問い合わせ"), href: `${SUPPORT}contact/`,
            items: [
              [t("お問い合わせフォーム"), `${SUPPORT}contact/`],
              [t("データの削除（アカウント）"), `${MAIN}/account/#privacy`]
            ]
          }
        ],
        cards: [
          { label: t("システム稼働状況"), href: "https://status.sk-hub.jp/", icon: "pulse" },
          { label: t("お知らせを見る"), href: `${SUPPORT}?type=news`, icon: "bell" }
        ],
        mobile: {
          lead: t("困ったときの使い方と、お知らせ。"),
          sections: [
            {
              title: t("記事を探す"),
              items: [
                { label: t("すべての記事"), href: SUPPORT, svg: "book", desc: t("SK Hub Support。使い方の記事とお知らせ。") },
                { label: t("アカウント"), href: `${SUPPORT}#account`, svg: "user", desc: t("ログイン・表示名とアイコン・データの削除。") },
                { label: t("このサイト"), href: `${SUPPORT}#site`, svg: "home", desc: t("SK のサイトとサポートについて。") },
                { label: t("情報と規約"), href: `${SUPPORT}#privacy`, svg: "lock", desc: t("プライバシー・規約・サポートID。") }
              ]
            },
            {
              title: t("プロダクトごとの記事"),
              chips: true,
              items: [
                { label: "Y-FILTER.", href: `${SUPPORT}#y-filter` },
                { label: "MALU", href: `${SUPPORT}#malu` },
                { label: "Nagi", href: `${SUPPORT}#nagi` },
                { label: "SK Hub Systems", href: `${SUPPORT}#hub` },
                { label: "SK's Toolbox", href: `${SUPPORT}#toolbox` },
                { label: "SK Hub Office", href: `${SUPPORT}#office` },
                { label: "SK's Lab", href: `${SUPPORT}#lab` }
              ]
            },
            {
              title: t("お知らせ"),
              items: [
                { label: t("すべてのお知らせ"), href: `${SUPPORT}?type=news`, svg: "bell", desc: t("サービスや規約のお知らせ。") },
                { label: t("アップデート"), href: `${MAIN}/updates/`, svg: "spark", desc: t("新しい機能や変更のお知らせ。") },
                { label: "Newsroom", href: `${MAIN}/newsroom/`, svg: "document", desc: t("SK Hub のプレスリリース。") }
              ]
            },
            {
              title: t("お問い合わせ"),
              items: [
                { label: t("お問い合わせフォーム"), href: `${SUPPORT}contact/`, svg: "mail", desc: t("不具合の報告・ご要望。") },
                { label: t("データの削除（アカウント）"), href: `${MAIN}/account/#privacy`, svg: "download", desc: t("アカウントのデータのダウンロードと削除。") }
              ]
            }
          ],
          cards: [S_STATUS_CARD, S_NEWS_CARD],
          footer: S_FOOT
        }
      },
      news: {
        title: t("お知らせ"),
        groups: [
          {
            title: t("お知らせ"), href: `${SUPPORT}?type=news`,
            items: [
              [t("すべてのお知らせ"), `${SUPPORT}?type=news`],
              [t("アップデート"), `${MAIN}/updates/`],
              ["Newsroom", `${MAIN}/newsroom/`]
            ]
          },
          {
            title: t("あわせて見る"), href: "https://status.sk-hub.jp/",
            items: [
              [t("システム稼働状況"), "https://status.sk-hub.jp/"],
              [t("サポート記事"), SUPPORT]
            ]
          }
        ],
        cards: [
          { label: t("システム稼働状況"), href: "https://status.sk-hub.jp/", icon: "pulse" }
        ],
        mobile: {
          title: t("お知らせ"),
          lead: t("サービスや規約のお知らせ。"),
          sections: [
            {
              title: t("お知らせ一覧"),
              items: [
                { label: t("すべてのお知らせ"), href: `${SUPPORT}?type=news`, svg: "bell", desc: t("サービスや規約のお知らせ。") },
                { label: t("アップデート"), href: `${MAIN}/updates/`, svg: "spark", desc: t("新しい機能や変更のお知らせ。") },
                { label: "Newsroom", href: `${MAIN}/newsroom/`, svg: "document", desc: t("SK Hub のプレスリリース。") }
              ]
            },
            {
              title: t("あわせて見る"),
              plain: true,
              items: [
                { label: t("システム稼働状況"), href: "https://status.sk-hub.jp/", desc: t("いまの稼働状況。") },
                { label: t("サポート記事"), href: SUPPORT, desc: t("使い方と困ったときの記事。") },
                { label: t("利用規約とプライバシーポリシー"), href: `${MAIN}/policies/`, desc: t("SK 利用規約・SK プライバシーポリシーと、個別の規約。") }
              ]
            }
          ],
          cards: [S_STATUS_CARD],
          footer: S_FOOT
        }
      },
      contact: {
        title: t("お問い合わせ"),
        groups: [
          {
            title: t("お問い合わせ"), href: `${SUPPORT}contact/`,
            items: [
              [t("お問い合わせフォーム"), `${SUPPORT}contact/`],
              [t("データの削除（アカウント）"), `${MAIN}/account/#privacy`]
            ]
          },
          {
            title: t("先に確かめると早いこと"), href: SUPPORT,
            items: [
              [t("システム稼働状況"), "https://status.sk-hub.jp/"],
              [t("お知らせ"), `${SUPPORT}?type=news`],
              [t("サポート記事"), SUPPORT]
            ]
          }
        ],
        cards: [
          { label: t("システム稼働状況"), href: "https://status.sk-hub.jp/", icon: "pulse" }
        ],
        mobile: {
          title: t("お問い合わせ"),
          lead: t("ご意見や不具合の報告は、お問い合わせフォームから。"),
          sections: [
            {
              title: t("お問い合わせ先"),
              items: [
                { label: t("お問い合わせフォーム"), href: `${SUPPORT}contact/`, svg: "mail", desc: t("不具合の報告・ご要望。") },
                { label: t("データの削除（アカウント）"), href: `${MAIN}/account/#privacy`, svg: "download", desc: t("アカウントのデータのダウンロードと削除。") }
              ]
            },
            {
              title: t("先に確かめると早いこと"),
              plain: true,
              items: [
                { label: t("システム稼働状況"), href: "https://status.sk-hub.jp/", desc: t("いまの稼働状況。") },
                { label: t("お知らせ"), href: `${SUPPORT}?type=news`, desc: t("サービスや規約のお知らせ。") },
                { label: t("サポート記事"), href: SUPPORT, desc: t("使い方と困ったときの記事。") }
              ]
            }
          ],
          cards: [S_STATUS_CARD],
          footer: S_FOOT
        }
      },
      sk: {
        title: t("SK のサイト"),
        groups: [
          {
            title: t("SK"), href: `${MAIN}/`,
            items: [
              [t("SK のホーム"), `${MAIN}/`],
              [t("すべてのプロダクト"), `${MAIN}/products/`],
              ["SK Hub Systems", `${MAIN}/sk-hub-systems/`],
              ["SK's Brand", `${MAIN}/brand/`],
              ["SK's Toolbox", `${MAIN}/toolbox/`]
            ]
          },
          {
            title: t("SK のプロダクト"), href: `${MAIN}/products/`,
            items: [
              ["Y-FILTER.", `${MAIN}/products/y-filter/`],
              ["MALU", `${MAIN}/products/malu/`],
              ["Nagi", `${MAIN}/products/nagi/`],
              ["SK's Lab", `${MAIN}/lab/`]
            ]
          },
          {
            title: t("情報"), href: `${MAIN}/updates/`,
            items: [
              [t("システム稼働状況"), "https://status.sk-hub.jp/"],
              [t("アップデート"), `${MAIN}/updates/`],
              [t("利用規約とプライバシーポリシー"), `${MAIN}/policies/`],
              [t("私について"), `${MAIN}/about/`]
            ]
          }
        ],
        cards: [
          { label: t("SK+ のご案内"), href: `${MAIN}/plus/`, icon: "spark" }
        ],
        mobile: {
          title: t("SK のサイト"),
          lead: t("SK のプロダクトと、サイトの情報。"),
          sections: [
            {
              title: "SK",
              items: [
                { label: t("SK のホーム"), href: `${MAIN}/`, svg: "home", desc: t("SK のサイトのトップ。") },
                { label: t("すべてのプロダクト"), href: `${MAIN}/products/`, svg: "book", desc: t("アプリ・拡張機能・サーバー基盤・実験中のツール。") },
                { label: "SK Hub Systems", href: `${MAIN}/sk-hub-systems/`, icon: `${MAIN}/assets/logo.svg`, tag: t("提供中"), tone: "live", desc: t("Y-FILTER. の遠隔管理やアクセスチェックを支えるサーバー基盤。") },
                { label: "SK's Brand", href: `${MAIN}/brand/`, svg: "spark", desc: t("SK のプロダクトに共通するデザインとことばのきまり。") },
                { label: "SK's Toolbox", href: `${MAIN}/toolbox/`, icon: `${MAIN}/toolbox/icon-192.png`, tag: t("公開中"), tone: "live", desc: t("時計・電卓・メモ・Todo・カウントダウンなど、7 つの小さなアプリ。") }
              ]
            },
            {
              title: t("SK のプロダクト"),
              items: [
                { label: "Y-FILTER.", href: `${MAIN}/products/y-filter/`, icon: `${MAIN}/y-filter/shared/icon.svg`, tag: t("開発中・招待制"), tone: "dev", desc: t("有害なサイトのブロックや利用時間の管理ができるフィルタリング拡張機能。") },
                { label: "MALU", href: `${MAIN}/products/malu/`, icon: `${MAIN}/dictionary/ico/icon-192.png`, tag: t("公開中"), tone: "live", desc: t("国語・英語・韓国語・中国語などの辞書を、ひとつの検索ボックスから。") },
                { label: "Nagi", href: `${MAIN}/products/nagi/`, icon: `${MAIN}/nagi/ico/icon-192.png`, tag: t("公開中"), tone: "live", desc: t("集中と休憩をくり返して、勉強や作業の時間を記録。") },
                { label: "SK's Lab", href: `${MAIN}/lab/`, svg: "lab", tag: t("実験中"), tone: "lab", desc: t("思いついたアイデアを形にする場所。QR Drop やスマートダッシュボードなど。") }
              ]
            },
            {
              title: t("情報"),
              plain: true,
              items: [
                { label: t("システム稼働状況"), href: "https://status.sk-hub.jp/", desc: t("いまの稼働状況。") },
                { label: t("アップデート"), href: `${MAIN}/updates/`, desc: t("新しい機能や変更のお知らせ。") },
                { label: t("利用規約とプライバシーポリシー"), href: `${MAIN}/policies/`, desc: t("SK 利用規約・SK プライバシーポリシーと、個別の規約。") },
                { label: t("私について"), href: `${MAIN}/about/`, desc: t("SK の自己紹介と、これまでにつくったもの。") }
              ]
            }
          ],
          cards: [{ label: t("SK+ のご案内"), sub: t("いつもの SK を、もう一段上へ。"), href: `${MAIN}/plus/`, icon: "spark" }],
          footer: S_FOOT
        }
      }
    }
  };

  // <html data-theme / data-accent> を保存した表示に合わせる（<head> の小さなスクリプトと同じ）
  function applyTheme() {
    const root = document.documentElement;
    let v = {};
    try { v = JSON.parse(read("sk_theme") || "{}"); } catch (e) { v = {}; }
    if (v.mode === "light" || v.mode === "dark") root.setAttribute("data-theme", v.mode); else root.removeAttribute("data-theme");
    if (/^[a-z]{2,12}$/.test(v.accent || "") && v.accent !== "blue") root.setAttribute("data-accent", v.accent); else root.removeAttribute("data-accent");
  }

  const read = (key) => { try { return localStorage.getItem(key); } catch (e) { return null; } };
  const write = (key, value) => {
    try { if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch (e) { /* 保存できなくても動く */ }
  };

  // ---------- sk-hub.jp との橋渡し ----------
  // SKBridge.ready … sk-hub.jp の設定をこのページに写し終わったら解決する（届かなければ 4 秒であきらめる）
  // SKBridge.token() … ログイン中なら { uid, token }（お問い合わせ）
  // SKBridge.set(key, value) … このページで変えたものを sk-hub.jp にも保存する
  const SYNCED = ["sk_lang", "sk_theme", "sk_analytics", "skhub_terms_accepted", "skhub_terms_notice_shown", "skhub_region"];
  const bridge = (function () {
    if (!ON_SUBDOMAIN) {
      // sk-hub.jp の /support/ をそのまま開いているとき（手元での確認など）は、同じ保存場所なので何もしない
      return { ready: Promise.resolve(false), token: () => Promise.resolve(null), set: () => {} };
    }
    const waiting = new Map();
    let seq = 0;
    let frameReady;
    const loaded = new Promise((resolve) => { frameReady = resolve; });
    const frame = document.createElement("iframe");
    frame.src = BRIDGE_URL;
    frame.title = "";
    frame.hidden = true;
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    window.addEventListener("message", (event) => {
      const msg = event.data;
      if (event.origin !== BRIDGE_ORIGIN || !msg || msg.sk !== "bridge") return;
      if (msg.ready) { frameReady(true); return; }
      const done = waiting.get(msg.id);
      if (done) { waiting.delete(msg.id); done(msg.value); }
    });
    (document.body || document.documentElement).appendChild(frame);

    function ask(op, extra, timeout) {
      return Promise.race([
        loaded.then(() => new Promise((resolve) => {
          const id = ++seq;
          waiting.set(id, resolve);
          frame.contentWindow.postMessage({ sk: "bridge", id, op, ...extra }, BRIDGE_ORIGIN);
        })),
        new Promise((resolve) => setTimeout(() => resolve(null), timeout))
      ]);
    }

    const ready = ask("prefs", {}, 4000).then((prefs) => {
      if (!prefs) return false;
      const lang = read("sk_lang");
      const theme = read("sk_theme");
      // 言語・表示などは、sk-hub.jp に何もなければこのページの値を残す
      SYNCED.forEach((key) => { if (prefs[key] != null) write(key, prefs[key]); });
      // サポートID とログイン中かのヒントは sk-hub.jp と同じにする（ログアウトしていれば消す）。
      // sk-hub.jp にサポートID がなく、このページにだけあるとき（ここで同意した）は、sk-hub.jp に渡す
      if (prefs.skhub_uuid) write("skhub_uuid", prefs.skhub_uuid);
      else if (read("skhub_uuid")) ask("set", { key: "skhub_uuid", value: read("skhub_uuid") }, 4000);
      write("skhub_account", prefs.skhub_account);
      if (read("sk_lang") !== lang && (read("sk_lang") || "ja") !== (I18N ? I18N.lang : "ja")) {
        location.reload(); // 言語が変わったら、その言語で開き直す
        return true;
      }
      if (read("sk_theme") !== theme) applyTheme(); // 表示が変わったら、そのまま切り替える
      // サポートID やログインのヒントが変わったことを site.js に知らせる（サポートID の表示を出し直す）
      document.dispatchEvent(new Event("skhub:ready"));
      return true;
    });

    return {
      ready,
      token: () => ask("token", {}, 15000),
      set: (key, value) => { ask("set", { key, value }, 4000); }
    };
  })();
  window.SKBridge = bridge;

  // ---------- 地域（window.SKRegion） ----------
  // いまの地域: ①?region=（地域のサイトからのリンクが付ける。覚えておく）②覚えておいた地域 ③アカウントの地域（sk-hub.jp の skhub_region を橋渡しで受け取る）
  // どれもなければ "" （絞り込まない。日本のサイトから来た人もここ）。
  // 地域ごとに出すプロダクトは _workers/kr/src/worker.js の REGIONS.products と同じ。変えるときは両方そろえる。
  const REGION_CODES = ["jp", "kr", "cn", "tw", "eu", "global"];
  const REGION_PRODUCTS = {
    jp: null, // null = すべて
    kr: ["nagi", "toolbox", "study", "office", "systems", "invites"],
    cn: ["nagi", "toolbox"],
    tw: ["nagi", "toolbox", "systems"],
    eu: ["nagi", "toolbox", "systems"],
    global: ["nagi", "toolbox", "systems"]
  };
  // 記事のカテゴリ → プロダクト（ここにないカテゴリ = このサイト・情報と規約は、どの地域でも出す）
  const CATEGORY_PRODUCT = {
    "MALU": "malu", "Nagi": "nagi", "Y-FILTER.": "y-filter", "SK Hub Systems": "systems", "SK's Toolbox": "toolbox",
    "SK Hub Office": "office", "アカウント": "systems", "SK's Lab": "lab"
  };
  const SKRegion = {
    codes: REGION_CODES,
    get() {
      const fromUrl = new URLSearchParams(location.search).get("region");
      if (REGION_CODES.includes(fromUrl)) { write("sk_support_region", fromUrl); return fromUrl; }
      const saved = read("sk_support_region");
      if (REGION_CODES.includes(saved)) return saved;
      const account = read("skhub_region");
      return REGION_CODES.includes(account) ? account : "";
    },
    // プロダクト（nagi・study など）をこの地域で出すか
    hasProduct(region, product) {
      const list = REGION_PRODUCTS[region];
      return !list || list.includes(product);
    },
    // 記事をこの地域で出すか。記事に regions（["jp","kr"]）があればそれに従い、なければカテゴリのプロダクトで決める
    showsArticle(region, article) {
      if (!region) return true;
      if (Array.isArray(article.regions) && article.regions.length) return article.regions.includes(region);
      const product = CATEGORY_PRODUCT[article.category];
      return !product || SKRegion.hasProduct(region, product);
    },
    // 橋渡しの答えを少しだけ待ってから地域を決める（アカウントの地域は橋渡しで届く）
    resolve() {
      return Promise.race([bridge.ready, new Promise((r) => setTimeout(r, 1500))]).then(() => SKRegion.get());
    }
  };
  window.SKRegion = SKRegion;

  // ---------- このページで変えたものを sk-hub.jp にも ----------
  bridge.ready.then((synced) => {
    if (!synced) return;
    // 表示（ヘッダーのアカウントのメニューの「表示」。site.js が sk:theme を出す）
    document.addEventListener("sk:theme", (e) => { if (e.detail) bridge.set("sk_theme", JSON.stringify(e.detail)); });
    // アクセス解析の設定
    document.addEventListener("sk:analytics", (e) => { if (typeof e.detail === "string") bridge.set("sk_analytics", e.detail); });
    // 利用規約の同意とサポートID（RedFlag Checker が保存する）。変わったら渡す
    const last = {};
    ["skhub_terms_accepted", "skhub_terms_notice_shown", "skhub_uuid"].forEach((k) => { last[k] = read(k); });
    const push = () => {
      Object.keys(last).forEach((k) => {
        const v = read(k);
        if (v !== last[k] && v != null) { last[k] = v; bridge.set(k, v); }
      });
    };
    setInterval(push, 2000);
    window.addEventListener("pagehide", push);
  });

  // ---------- 言語の切り替え: sk-hub.jp の言語の画面（/lang/）で選び、このページに戻ってくる ----------
  // 戻り先は sk-hub.jp の /support/…（そこから support.sk-hub.jp の同じページに移り、選んだ言語を受け取る）
  function langLinks() {
    if (!ON_SUBDOMAIN) return;
    const back = "/support" + location.pathname + location.search + location.hash;
    document.querySelectorAll("[data-lang-link]").forEach((a) => { a.href = `${MAIN}/lang/?next=${encodeURIComponent(back)}`; });
  }
  document.addEventListener("DOMContentLoaded", langLinks);
  window.addEventListener("popstate", langLinks);
  document.addEventListener("sp:route", langLinks);

  // ---------- RedFlag Checker（frameworks/check.js）とアクセス解析。sk-hub.jp の同意を受け取ってから読み込む ----------
  function loadScript(src, onload) {
    const s = document.createElement("script");
    s.src = src;
    if (onload) s.onload = onload;
    document.body.appendChild(s);
  }
  bridge.ready.then(() => {
    const start = () => {
      loadScript("/frameworks/check.js?check=none");
      loadScript("/assets/analytics.js", () => {
        document.querySelectorAll("[data-analytics-settings]").forEach((li) => {
          li.hidden = !(window.SKAnalytics && window.SKAnalytics.enabled());
          const link = li.querySelector("a");
          if (link && !link.dataset.bound) {
            link.dataset.bound = "1";
            link.addEventListener("click", (e) => { e.preventDefault(); window.SKAnalytics.open(); });
          }
        });
      });
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
  });
})();
