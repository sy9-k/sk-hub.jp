// SK Hub Support（support.sk-hub.jp）の共通部分: ヘッダーのメニュー・sk-hub.jp からの引き継ぎ・RedFlag Checker
// ページの元は sk-hub.jp の /support/（Cloudflare Worker が support.sk-hub.jp で返す。_workers/support/）。
// ヘッダー・言語の切り替え（/lang/）・表示・サポートID は sk-hub.jp と同じ /assets/site.js が動かす。
// ヘッダーのアカウントのメニュー（SK's Brand の全幅の面）も、sk-hub.jp と同じ /assets/brand/acct-menu.js（各 HTML の <head> で読み込む）。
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
  // スマホのメニューの右の面のいちばん下の小さな補助（site.js の mobileFoot）。サポートのサイトから見た行き先
  const S_MOBILE_FOOT = {
    copy: "© 2026 SK",
    links: [
      [t("利用規約とプライバシーポリシー"), `${MAIN}/policies/`],
      [t("お問い合わせ"), `${SUPPORT}contact/`],
      [t("言語"), `${MAIN}/lang/`, "lang"]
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
              [t("お問い合わせチャット"), `${SUPPORT}contact/`],
              [t("データの削除（アカウント）"), `${MAIN}/account/#privacy`]
            ]
          }
        ],
        cards: [
          { label: t("システム稼働状況"), href: "https://status.sk-hub.jp/", icon: "pulse" },
          { label: t("お知らせを見る"), href: `${SUPPORT}?type=news`, icon: "bell" }
        ]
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
        ]
      },
      contact: {
        title: t("お問い合わせ"),
        groups: [
          {
            title: t("お問い合わせ"), href: `${SUPPORT}contact/`,
            items: [
              [t("お問い合わせチャット"), `${SUPPORT}contact/`],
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
        ]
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
              ["Brands", `${MAIN}/brand/`],
              ["SK's Toolbox", `${MAIN}/toolbox/`]
            ]
          },
          {
            title: "SK's Products", href: `${MAIN}/products/`,
            items: [
              ["Y-FILTER.", `${MAIN}/products/y-filter/`],
              ["MALU", `${MAIN}/products/malu/`],
              ["Nagi", `${MAIN}/products/nagi/`]
            ]
          },
          {
            title: "yeorm's Products", href: `https://yeorm.sk-hub.jp/products/`,
            items: [
              ["QR Drop", `https://yeorm.sk-hub.jp/products/#qr-prj`],
              [t("スマートダッシュボード"), `https://yeorm.sk-hub.jp/products/#smart-dash`],
              ["Lyrics Flow", `https://yeorm.sk-hub.jp/products/#lyrics`]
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
        ]
      }
    },
    // スマホのメニュー（#hd-menu がモバイル表示のとき）の左の列と右の面。大韓航空のモバイルと同じ、左に大項目 8 こ（アカウントは置かない）、
    //   右は「丸いアイコン＋太字の見出し＋下線」と「グループ見出し＋文字リンク」だけ。形は assets/site.js の renderMobileCategory と同じ
    //   （リンクはすべて、sk-hub.jp に実在するページ・アンカー）
    mobile: [
      {
        id: "guides", label: t("サポート記事"), icon: "guides",
        groups: [
          {
            title: t("記事を探す"),
            href: SUPPORT,
            items: [
              { label: t("すべての記事"), href: SUPPORT },
              { label: t("アカウント"), href: `${SUPPORT}#account` },
              { label: t("このサイト"), href: `${SUPPORT}#site` },
              { label: t("情報と規約"), href: `${SUPPORT}#privacy` }
            ]
          },
          {
            title: t("プロダクトごとの記事"),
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
            title: t("困ったとき"),
            items: [
              { label: t("システム稼働状況"), href: "https://status.sk-hub.jp/" },
              { label: t("お知らせ"), href: `${SUPPORT}?type=news` }
            ]
          }
        ]
      },
      {
        id: "news", label: t("お知らせ"), icon: "news",
        groups: [
          {
            title: t("お知らせ"),
            items: [
              { label: t("すべてのお知らせ"), href: `${SUPPORT}?type=news` },
              { label: t("アップデート"), href: `${MAIN}/updates/` }
            ]
          },
          {
            title: t("プレスリリース"),
            items: [
              { label: "Newsroom", href: `${MAIN}/newsroom/` },
              { label: t("共同開発組織「Artichoke Development Group」を設立"), href: `${MAIN}/press/artichoke-development-group/` },
              { label: t("yeorm と OBANG を、SK Hub Group の「傘下レーベル」に迎えます"), href: `${MAIN}/press/group-labels/` },
              { label: t("SK Hub のデザインを、新しいブランドに刷新します"), href: `${MAIN}/press/brand-renewal/` },
              { label: t("0F8 アカウントを「SK Hub ID」として統合"), href: `${MAIN}/press/0f8-sk-hub-id/` }
            ]
          },
          {
            title: t("サイトの状況"),
            items: [
              { label: t("システム稼働状況"), href: "https://status.sk-hub.jp/" }
            ]
          }
        ]
      },
      {
        id: "contact", label: t("お問い合わせ"), icon: "contact",
        groups: [
          {
            title: t("お問い合わせ"),
            href: `${SUPPORT}contact/`,
            items: [
              { label: t("お問い合わせチャット"), href: `${SUPPORT}contact/` },
              { label: t("データの削除（アカウント）"), href: `${MAIN}/account/#privacy` }
            ]
          },
          {
            title: t("先に確かめると早いこと"),
            items: [
              { label: t("サポート記事"), href: SUPPORT },
              { label: t("お知らせ"), href: `${SUPPORT}?type=news` },
              { label: t("システム稼働状況"), href: "https://status.sk-hub.jp/" }
            ]
          }
        ]
      },
      {
        id: "apps", label: t("アプリ"), icon: "apps",
        groups: [
          {
            title: t("公開中のアプリ"),
            items: [
              { label: "MALU", href: `${MAIN}/products/malu/` },
              { label: "Nagi", href: `${MAIN}/products/nagi/` },
              { label: "SK's Toolbox", href: `${MAIN}/toolbox/` }
            ]
          },
          {
            title: t("招待制・開発中"),
            items: [
              { label: "SK Study", href: `${MAIN}/products/study/` },
              { label: "SK Hub Office", href: `${MAIN}/products/office/` }
            ]
          },
          {
            title: t("プロダクト一覧"),
            items: [
              { label: t("すべてのプロダクト"), href: `${MAIN}/products/` },
              { label: t("SK のホーム"), href: `${MAIN}/` }
            ]
          }
        ]
      },
      {
        id: "ext", label: t("拡張機能と基盤"), icon: "ext",
        groups: [
          {
            title: t("ブラウザ拡張機能"),
            items: [
              { label: "Y-FILTER.", href: `${MAIN}/products/y-filter/` }
            ]
          },
          {
            title: t("サーバー基盤"),
            items: [
              { label: "SK Hub Systems", href: `${MAIN}/sk-hub-systems/` }
            ]
          },
          {
            title: t("実験中のツール"),
            items: [
              { label: "yeorm", href: `https://yeorm.sk-hub.jp/products/` }
            ]
          },
          {
            title: t("使い方と状況"),
            items: [
              { label: t("サポート記事（Y-FILTER.）"), href: `${SUPPORT}#y-filter` },
              { label: t("サポート記事（SK Hub Systems）"), href: `${SUPPORT}#hub` },
              { label: t("システム稼働状況"), href: "https://status.sk-hub.jp/" }
            ]
          }
        ]
      },
      {
        id: "plans", label: t("プラン・特典"), icon: "plans",
        groups: [
          {
            title: t("プラン"),
            items: [
              { label: t("SK+（有料プラン）"), href: `${MAIN}/plus/` },
              { label: t("SK Study のプラン"), href: `${MAIN}/plans/study/` },
              { label: t("Y-FILTER. のプラン"), href: `${MAIN}/plans/y-filter/` }
            ]
          },
          {
            title: t("早期アクセス"),
            items: [
              { label: t("早期アクセス（招待制）"), href: `${MAIN}/waiting/` },
              { label: t("Y-FILTER. 早期アクセス"), href: `${MAIN}/waiting/?product=yfilter` }
            ]
          },
          {
            title: t("SK+ の確認"),
            items: [
              { label: t("プラン（SK+）"), href: `${MAIN}/account/#plan` }
            ]
          }
        ]
      },
      {
        id: "about", label: t("SK について"), icon: "about",
        groups: [
          {
            title: "SK",
            href: `${MAIN}/about/`,
            items: [
              { label: t("私について"), href: `${MAIN}/about/` },
              { label: t("私のGitHub"), href: "https://github.com/sy9-k" },
              { label: "Link & Credit", href: `${MAIN}/credits/` },
              { label: "Brands", href: `${MAIN}/brand/` }
            ]
          },
          {
            title: t("提携・共同開発"),
            items: [
              { label: t("Sentaro（Search3958）との相互提携"), href: `${MAIN}/partner/sentaro/` },
              { label: "Artichoke Development Group", href: "https://artichoke-d-g.github.io/" },
              { label: "Search3958", href: "https://search3958.github.io/" }
            ]
          }
        ]
      },
      {
        id: "policies", label: t("規約と方針"), icon: "policies",
        groups: [
          {
            title: t("共通の規約"),
            href: `${MAIN}/policies/`,
            items: [
              { label: t("利用規約とプライバシーポリシー"), href: `${MAIN}/policies/` },
              { label: t("SK 利用規約"), href: `${MAIN}/policies/docs/sk-terms.txt` },
              { label: t("SK プライバシーポリシー"), href: `${MAIN}/policies/privacy/` }
            ]
          },
          {
            title: t("個別の規約"),
            items: [
              { label: t("SK Hub Account 規約"), href: `${MAIN}/policies/docs/sk-hub-account.txt` },
              { label: t("SK Hub Systems 利用規約"), href: `${MAIN}/policies/docs/sk-hub-systems.txt` },
              { label: t("Y-FILTER. 利用規約およびプライバシーポリシー"), href: `${MAIN}/policies/docs/y-filter.txt` },
              { label: t("Newtab in Y-FILTER. 利用規約"), href: `${MAIN}/policies/docs/newtab.txt` }
            ]
          },
          {
            title: t("同意の撤回"),
            items: [
              { label: t("同意の撤回について"), href: `${MAIN}/policies/#withdraw` }
            ]
          }
        ]
      }
    ],
    mobileFooter: S_MOBILE_FOOT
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
  // SKBridge.refresh() … sk-hub.jp の設定をもう一度受け取る（ほかのタブでログイン・言語・地域を変えたあと、このタブに戻ったとき）
  // SKBridge.token() … ログイン中なら { uid, token }（お問い合わせ）
  // SKBridge.set(key, value) … このページで変えたものを sk-hub.jp にも保存する（保存できたかを返す Promise）
  const SYNCED = ["sk_lang", "sk_theme", "sk_analytics", "skhub_terms_accepted", "skhub_terms_notice_shown", "skhub_region", "sk_region"];
  const bridge = (function () {
    if (!ON_SUBDOMAIN) {
      // sk-hub.jp の /support/ をそのまま開いているとき（手元での確認など）は、同じ保存場所なので何もしない
      return { ready: Promise.resolve(false), refresh: () => Promise.resolve(false), token: () => Promise.resolve(null), set: () => Promise.resolve(null) };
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
        new Promise((resolve) => setTimeout(() => resolve(undefined), timeout)) // 届かなかったときは undefined（答えが null のときと区別する）
      ]);
    }

    // sk-hub.jp の設定（prefs）をこのページに写す。言語が変わって開き直すときは true
    function applyPrefs(prefs) {
      if (!prefs) return false;
      const lang = read("sk_lang");
      const theme = read("sk_theme");
      // 言語・表示・地域などは、sk-hub.jp に何もなければこのページの値を残す
      SYNCED.forEach((key) => { if (prefs[key] != null) write(key, prefs[key]); });
      // 言語: sk-hub.jp に言語の記録がなければ日本語。このページにだけ言語があれば（?setlang= で先に選んだとき）、sk-hub.jp にも渡す
      if (prefs.sk_lang == null && lang) ask("set", { key: "sk_lang", value: lang }, 4000);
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
      // ヘッダーのログイン表示とサポートID の表示を、受け取った値で出し直す（site.js が聞く）
      document.dispatchEvent(new Event("skhub:account"));
      document.dispatchEvent(new Event("skhub:ready"));
      return false;
    }

    // ログイン中かのヒントを、account のログイン・ログアウトにもそろえる（sk-hub.jp のページと同じ。見えない iframe で account に聞く）。
    //   account.sk-hub.jp でログインして戻ってきたとき・ログアウトしたあとに、ヘッダーの表示を合わせる（変わったときだけ知らせる）
    function syncAccount() {
      return ask("account", {}, 8000).then((account) => {
        if (account === undefined || account === read("skhub_account")) return;
        write("skhub_account", account);
        document.dispatchEvent(new Event("skhub:account"));
        document.dispatchEvent(new Event("skhub:ready"));
      });
    }

    let lastLoad = 0;
    let inflight = null;
    // sk-hub.jp の設定を受け取る（ログインのヒントはこのあと裏で確かめる）
    function load() {
      lastLoad = Date.now();
      inflight = ask("prefs", {}, 4000).then((prefs) => {
        if (!prefs) return false;
        if (applyPrefs(prefs)) return true;
        syncAccount();
        return true;
      }).catch(() => false).finally(() => { inflight = null; });
      return inflight;
    }
    const ready = load();

    // ほかのタブで sk-hub.jp のログイン・言語・地域を変えたあと、このタブに戻ってきたとき
    function refresh() { return load(); }
    function refreshIfStale() {
      if (document.hidden || inflight || Date.now() - lastLoad < 1500) return;
      refresh();
    }
    document.addEventListener("visibilitychange", refreshIfStale);
    window.addEventListener("pageshow", (event) => { if (event.persisted) refresh(); });

    return {
      ready,
      refresh,
      token: () => ask("token", {}, 15000).then((v) => (v === undefined ? null : v)),
      set: (key, value) => ask("set", { key, value }, 4000)
    };
  })();
  window.SKBridge = bridge;

  // ---------- 地域（window.SKRegion） ----------
  // いまの地域: ①?region=（地域のサイトからのリンクが付ける。覚えておく）②sk-hub.jp と共通の地域（sk_region。地域のサイト・/lang/・言語のダイアログが保存し、橋渡しで受け取る）
  //   ③アカウントの地域（skhub_region）④覚えておいた地域 ⑤どれもなければ "" （絞り込まない。日本のサイトから来た人もここ）。
  // 地域ごとに出すプロダクトは、共通設定（assets/regions.js の window.SK_REGION_CONFIG。_workers/kr/src/worker.js の REGIONS と同じ内容）から読む。
  //   読み込まれていないとき（お問い合わせのページなど）のために、下の REGION_PRODUCTS も同じ内容にそろえておく（変えるときは 3 か所そろえる。ズレは assets/regions.test.mjs が見つける）
  const REGION_CODES = ["jp", "kr", "cn", "tw", "eu", "global"];
  const REGION_PRODUCTS = {
    jp: null, // null = すべて
    kr: ["nagi", "toolbox", "systems", "invites", "study", "office", "plus", "malu", "y-filter", "yeorm"], // 日本と同じく全プロダクト
    cn: ["nagi", "toolbox", "yeorm"],
    tw: ["nagi", "toolbox", "systems", "yeorm"],
    eu: ["nagi", "toolbox", "systems", "yeorm"],
    global: ["nagi", "toolbox", "systems", "yeorm"]
  };
  // 記事のカテゴリ → プロダクト（ここにないカテゴリ = このサイト・情報と規約は、どの地域でも出す）
  const CATEGORY_PRODUCT = {
    "MALU": "malu", "Nagi": "nagi", "Y-FILTER.": "y-filter", "SK Hub Systems": "systems", "SK's Toolbox": "toolbox",
    "SK Hub Office": "office", "SK Study": "study", "アカウント": "systems", "SK's Lab": "yeorm"
  };
  // カテゴリではなく記事ごとに決まるプロダクト（SK+ は日本と韓国だけ）
  const ARTICLE_PRODUCT = { "plan-sk-plus": "plus" };
  // その地域で出すプロダクトの一覧（null = すべて）。共通設定があればそちらを使う
  function regionProducts(region) {
    const cfg = window.SK_REGION_CONFIG;
    const r = cfg && cfg.regions && cfg.regions[region];
    if (r && Array.isArray(r.products)) return r.products;
    return REGION_PRODUCTS[region] || null;
  }
  const SKRegion = {
    codes: REGION_CODES,
    get() {
      const fromUrl = new URLSearchParams(location.search).get("region");
      if (REGION_CODES.includes(fromUrl)) {
        // 地域のサイトからのリンクで来た: このページの地域として覚え、sk-hub.jp と共通の地域にも合わせる
        write("sk_support_region", fromUrl);
        if (read("sk_region") !== fromUrl) { write("sk_region", fromUrl); bridge.set("sk_region", fromUrl); }
        return fromUrl;
      }
      const shared = read("sk_region");
      if (REGION_CODES.includes(shared)) return shared;
      const account = read("skhub_region");
      if (REGION_CODES.includes(account)) return account;
      const saved = read("sk_support_region");
      return REGION_CODES.includes(saved) ? saved : "";
    },
    // プロダクト（nagi・study など）をこの地域で出すか
    hasProduct(region, product) {
      const list = regionProducts(region);
      return !list || list.includes(product);
    },
    // 記事をこの地域で出すか。記事に regions（["jp","kr"]）があればそれに従い、なければカテゴリのプロダクトで決める
    showsArticle(region, article) {
      if (!region) return true;
      if (Array.isArray(article.regions) && article.regions.length) return article.regions.includes(region);
      const product = (article.id && ARTICLE_PRODUCT[article.id]) || CATEGORY_PRODUCT[article.category];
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
