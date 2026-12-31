// SK — サイト共通スクリプト（ヘッダーメニュー・サポートID・規約・アップデート・お知らせ・トップのアニメーション）
// お問い合わせフォームは contact/contact.js
(function () {
  "use strict";

  const UUID_KEY = "skhub_uuid"; // frameworks/check.js の CONFIG.UUID_KEY と同じ

  // 多言語（assets/i18n.js）。t("日本語") で訳、lp("/about/") で同じ言語のページの URL
  const I18N = window.SKI18N || { lang: "ja", LANGS: [], t: (s, v) => (v ? s.replace(/\{(\w+)\}/g, (m, k) => (v[k] != null ? v[k] : m)) : s), path: (u) => u, date: (s) => s };
  const t = I18N.t;
  const lp = I18N.path;

  // ---------- ヘッダーのアカウント ----------
  // SK Hub Systems アカウントでログイン中なら、アイコンを出す（名前とアイコンは assets/hub/account.js がこのブラウザに保存する。
  // ここでは Firebase を読み込まない）
  //   hint = { name, photo（Google の写真。頭文字にしている人は空）, letter, color, unread（お知らせの未読の数） }
  let accountHint = null;
  let accountPhoto = "";
  let accountUnread = 0;
  function readAccountHint() {
    try { accountHint = JSON.parse(localStorage.getItem("skhub_account") || "null"); } catch (e) { accountHint = null; }
    accountPhoto = accountHint && /^https:\/\//.test(accountHint.photo || "") ? accountHint.photo : "";
    accountUnread = accountHint ? Math.max(0, Number(accountHint.unread) || 0) : 0;
  }
  readAccountHint();

  // 写真がなければ頭文字（プロフィールで選んだ色）
  function accountAvatar(className) {
    const letter = () => {
      const span = document.createElement("span");
      span.className = `${className} hd-avatar-letter`;
      span.textContent = accountHint.letter || "?";
      if (/^#[0-9a-f]{6}$/i.test(accountHint.color || "")) span.style.background = accountHint.color;
      span.setAttribute("aria-hidden", "true");
      return span;
    };
    if (!accountPhoto) return accountHint && accountHint.letter ? letter() : null;
    const img = document.createElement("img");
    img.className = className;
    img.src = accountPhoto;
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => img.replaceWith(letter()));
    return img;
  }

  const accountLink = document.querySelector("[data-account-link]");
  // PWA（ホーム画面のアプリ）のときは、ヘッダーのアカウントを /login/ へ
  //   （/account/ は Cloudflare が account.sk-hub.jp に移す。iPhone の PWA では、そこは Safari のシートで開き、ログインしても PWA に戻らない。assets/hub/sso-client.js の isStandalonePwa）
  // iPhone・iPad の Safari のタブも同じ（別ホストの引き継ぎができない。assets/hub/sso-client.js の isIos）
  const isPwa = (function () {
    try {
      const ua = navigator.userAgent || "";
      if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (navigator.maxTouchPoints || 0) > 1)) return true;
      if (navigator.standalone === true) return true;
      return !!(window.matchMedia && matchMedia("(display-mode: standalone), (display-mode: window-controls-overlay), (display-mode: fullscreen), (display-mode: minimal-ui)").matches);
    } catch (e) { return false; }
  })();
  // サポートのサブドメイン（support.sk-hub.jp）は、ログインは sk-hub.jp にある。ログインのあと、いま見ているページに戻れるように next を付ける
  //   （next は account.js の safeNext が許可したサイトだけ。サポートのサブドメインも許可リストにある）
  // 戻り先は account.sk-hub.jp（PC）か sk-hub.jp の /login/（iPhone・PWA。上の isPwa）
  const ON_SUPPORT = location.hostname === "support.sk-hub.jp";
  function loginUrlWithReturn() {
    return "https://sk-hub.jp" + (isPwa ? "/login/" : "/account/") + "?next=" + encodeURIComponent(location.href);
  }
  if (accountLink) {
    if (ON_SUPPORT) accountLink.setAttribute("href", loginUrlWithReturn());
    else if (isPwa) accountLink.setAttribute("href", "/login/");
  }
  let accountLabel = null;
  function renderAccountLink() {
    if (!accountLink) return;
    accountLink.querySelectorAll(".hd-account-photo, .hd-account-badge").forEach((el) => el.remove());
    // ヘッダーの文字。PC は「アカウント」、スマホは（大韓航空のモバイルの「ログイン」と同じく）未ログインなら「ログイン」、ログイン中は名前
    if (!accountLabel) {
      accountLabel = document.createElement("span");
      accountLabel.className = "hd-account-text";
      accountLink.replaceChildren(accountLabel);
    }
    const narrow = window.matchMedia("(max-width: 680px)").matches || document.documentElement.classList.contains("hd-compact");
    accountLabel.textContent = narrow ? (accountHint ? (accountHint.name || t("アカウント")) : t("ログイン")) : t("アカウント");
    const avatar = accountHint && accountAvatar("hd-account-photo");
    if (avatar) accountLink.prepend(avatar);
    if (accountUnread) {
      const badge = document.createElement("span");
      badge.className = "hd-account-badge";
      badge.setAttribute("aria-hidden", "true");
      accountLink.appendChild(badge);
    }
    if (accountHint) {
      const label = t("アカウント（{name}）", { name: accountHint.name || t("ログイン中") });
      accountLink.setAttribute("aria-label", accountUnread ? `${label} ${t("未読のお知らせ {n} 件", { n: accountUnread })}` : label);
    } else {
      accountLink.removeAttribute("aria-label");
    }
  }
  renderAccountLink();
  window.matchMedia("(max-width: 680px)").addEventListener("change", renderAccountLink);

  // ヘッダーのアカウントのメニュー。ログイン中かどうかで中身を変える（profile があると、名前とアイコンを一覧の上に出す）
  function accountMenu() {
    return accountHint ? {
      title: t("SK Hub Account"),
      profile: accountHint,
      appearance: true,
      items: [
        [t("アカウント"), lp("/account/")],
        [t("SK Hub ID"), lp("/account/id/settings/")],
        [accountUnread ? t("お知らせ（{n}）", { n: accountUnread }) : t("お知らせ"), lp("/account/#notices")],
        [t("プラン（SK+）"), lp("/account/#plan")],
        [t("招待の状況"), lp("/account/invites/")],
        // 接続しているサービスだけ（接続は、サービスを最初に使うときに確かめる）
        ...((accountHint.services || []).includes("yfilter") ? [[t("Y-FILTER. 管理コンソール"), "/y-filter/"]] : []),
        [t("データのダウンロード・削除"), lp("/account/#privacy")],
        [t("ログアウト"), lp("/account/?signout=1")]
      ]
    } : {
      title: t("SK Hub Account"),
      appearance: true,
      items: [
        [t("ログイン・アカウントを作成"), ON_SUPPORT ? loginUrlWithReturn() : lp("/account/")],
        [t("SK Hub ID"), lp("/account/id/settings/")],
        [t("SK Hub Account とは"), lp("https://support.sk-hub.jp/?a=account-about")],
        [t("SK+ について"), lp("/plus/")],
        [t("早期アクセス（招待制）"), lp("/waiting/")],
        [t("Y-FILTER. 管理コンソール"), "/y-filter/"]
      ]
    };
  }

  // ---------- ヘッダーメニュー（search3958 の headerv2 と同じ動き） ----------
  // PC: 項目にマウスを乗せると白いパネルが下に開く。スマホ: 2 本線ボタン → 一覧 → 項目を選ぶとロゴが「戻る」になる。
  // 大きなメニュー（PC）: 見出し（押すと、その一覧へ）と、その下の項目が、4 列で並ぶ。右には、小さなカード（cards）。スマホでは、縦に並べる
  //   groups: [{ title, href（あると、見出しが「見出し >」のリンクになる）, items: [[名前, 行き先], …] }]
  //   cards: [{ label, href, icon（pulse・book・bell・mail・spark・shield・download・user） }]
  const MENUS = {
    products: {
      title: t("プロダクト"),
      groups: [
        {
          title: t("プロダクト"), href: lp("/products/"),
          items: [
            [t("すべてのプロダクト"), lp("/products/")],
            [t("SK+（有料プラン）"), lp("/plus/")],
            ["SK Hub Systems", lp("/sk-hub-systems/")],
            [t("早期アクセス（招待制）"), lp("/waiting/")],
            ["Group", lp("/group/")]
          ]
        },
        {
          title: "SK's Products", href: lp("/products/"),
          items: [
            ["Y-FILTER.", lp("/products/y-filter/")],
            ["MALU", lp("/products/malu/")],
            ["Nagi", lp("/products/nagi/")],
            ["SK Study", lp("/products/study/")],
            ["SK Hub Office", lp("/products/office/")],
            ["SK's Toolbox", lp("/toolbox/")]
          ]
        },
        {
          title: "yeorm's Products", href: lp("https://yeorm.sk-hub.jp/products/"),
          items: [
            ["QR Drop", lp("https://yeorm.sk-hub.jp/products/#qr-prj")],
            [t("スマートダッシュボード"), lp("https://yeorm.sk-hub.jp/products/#smart-dash")],
            ["Lyrics Flow", lp("https://yeorm.sk-hub.jp/products/#lyrics")]
          ]
        },
        {
          title: t("つかい方"), href: "https://support.sk-hub.jp/",
          items: [
            [t("サポート記事"), lp("https://support.sk-hub.jp/")],
            [t("システム稼働状況"), "https://status.sk-hub.jp/"]
          ]
        }
      ],
      cards: [
        { label: t("Y-FILTER. 早期アクセス"), href: lp("/waiting/?product=yfilter"), icon: "shield" },
        { label: t("SK+ のご案内"), href: lp("/plus/"), icon: "spark" }
      ]
    },
    support: {
      title: t("サポートと情報"),
      groups: [
        {
          title: t("サポート記事"), href: lp("https://support.sk-hub.jp/"),
          items: [
            [t("すべての記事"), lp("https://support.sk-hub.jp/")],
            [t("アカウント"), lp("https://support.sk-hub.jp/#account")],
            [t("このサイト"), lp("https://support.sk-hub.jp/#site")],
            [t("情報と規約"), lp("https://support.sk-hub.jp/#privacy")]
          ]
        },
        {
          title: t("プロダクトごと"), href: lp("https://support.sk-hub.jp/"),
          items: [
            ["Y-FILTER.", lp("https://support.sk-hub.jp/#y-filter")],
            ["MALU", lp("https://support.sk-hub.jp/#malu")],
            ["Nagi", lp("https://support.sk-hub.jp/#nagi")],
            ["SK Hub Systems", lp("https://support.sk-hub.jp/#hub")],
            ["SK's Toolbox", lp("https://support.sk-hub.jp/#toolbox")],
            ["SK Hub Office", lp("https://support.sk-hub.jp/#office")],
            ["SK's Lab", lp("https://support.sk-hub.jp/#lab")]
          ]
        },
        {
          title: t("お知らせ"), href: lp("https://support.sk-hub.jp/?type=news"),
          items: [
            [t("すべてのお知らせ"), lp("https://support.sk-hub.jp/?type=news")],
            [t("アップデート"), lp("/updates/")],
            ["Newsroom", lp("/newsroom/")]
          ]
        },
        {
          title: t("お問い合わせ"), href: lp("https://support.sk-hub.jp/contact/"),
          items: [
            [t("お問い合わせフォーム"), lp("https://support.sk-hub.jp/contact/")],
            [t("データの削除（アカウント）"), lp("/account/#privacy")]
          ]
        },
        {
          title: t("規約と方針"), href: lp("/policies/"),
          items: [
            [t("利用規約とプライバシーポリシー"), lp("/policies/")]
          ]
        }
      ],
      cards: [
        { label: t("システム稼働状況"), href: "https://status.sk-hub.jp/", icon: "pulse" },
        { label: t("お知らせを見る"), href: lp("https://support.sk-hub.jp/?type=news"), icon: "bell" }
      ]
    },
    // SK と SK+ をひとつの項目にまとめる（SK+ は、ヘッダーの独立した項目をやめた）
    sk: {
      title: "SK",
      groups: [
        {
          title: "SK", href: lp("/about/"),
          items: [
            [t("私について"), lp("/about/")],
            ["Newsroom", lp("/newsroom/")],
            ["Group", lp("/group/")],
            ["Brands", lp("/brand/")],
            ["Link & Credit", lp("/credits/")],
            [t("私のGitHub"), "https://github.com/sy9-k"]
          ]
        },
        {
          title: "SK+", href: lp("/plus/"),
          items: [
            [t("SK+（有料プラン）"), lp("/plus/")],
            [t("プラン（SK+）"), lp("/account/#plan")]
          ]
        }
      ],
      cards: [
        { label: t("SK+ のご案内"), href: lp("/plus/"), icon: "spark" }
      ]
    },
    account: accountMenu()
  };

  // ---------- スマホのメニュー（#hd-menu がモバイル表示のとき）だけの中身 ----------
  // 大韓航空のモバイルメニュー（2026-12-19 の実機スクショ）に合わせた形。
  //   左の紺の列に大項目を 8 こ（アカウントは置かない。ヘッダー右上のアカウントのアイコンから開く）。
  //   右の面は「丸いアイコン＋太字の見出し＋紺の細い下線」の下に、紺の太字のグループ見出しと、
  //   少しインデントした濃いグレーの文字リンクをゆったり並べる（カード・状態のタグ・長い説明は使わない）。
  //   リンクはすべて、このリポジトリに実在するページ・アンカー・外部の公式サイトだけ。
  //   cat = { id, label（左の列）, title（右の見出し。省略すると label）, icon（M_ICON のキー）,
  //           groups: [{ title, href（見出しをリンクにできる）, items: [{ label, href }] }],
  //           footer: { links: [[文字, URL, "lang"]] }（省略時は SK のサイト共通） }
  //   サポートのサイト（support/support.js）は、同じ形の一覧を window.SK_HEADER.mobile で渡す。
  // スマホの左の列の大項目のアイコン（Material Symbols の名前）
  const M_ICON = {
    apps: "apps",
    ext: "extension",
    plans: "workspace_premium",
    news: "notifications",
    about: "person",
    guides: "menu_book",
    contact: "mail",
    policies: "description"
  };
  const MOBILE_NAV = [
    {
      id: "apps", label: t("アプリ"), icon: "apps",
      groups: [
        {
          title: t("公開中のアプリ"),
          items: [
            { label: "MALU", href: "/products/malu/" },
            { label: "Nagi", href: "/products/nagi/" },
            { label: "SK's Toolbox", href: "/toolbox/" }
          ]
        },
        {
          title: t("招待制・開発中"),
          items: [
            { label: "SK Study", href: "/products/study/" },
            { label: "SK Hub Office", href: "/products/office/" }
          ]
        },
        {
          title: t("プロダクト一覧"),
          items: [
            { label: t("すべてのプロダクト"), href: "/products/" },
            { label: t("サポート記事"), href: "https://support.sk-hub.jp/" }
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
            { label: "Y-FILTER.", href: "/products/y-filter/" }
          ]
        },
        {
          title: t("サーバー基盤"),
          items: [
            { label: "SK Hub Systems", href: "/sk-hub-systems/" }
          ]
        },
        {
          title: "yeorm's Products",
          items: [
            { label: "QR Drop", href: "https://yeorm.sk-hub.jp/products/#qr-prj" },
            { label: t("スマートダッシュボード"), href: "https://yeorm.sk-hub.jp/products/#smart-dash" },
            { label: "Lyrics Flow", href: "https://yeorm.sk-hub.jp/products/#lyrics" },
            { label: "Group", href: "/group/" }
          ]
        },
        {
          title: t("使い方と状況"),
          items: [
            { label: t("サポート記事（Y-FILTER.）"), href: "https://support.sk-hub.jp/#y-filter" },
            { label: t("サポート記事（SK Hub Systems）"), href: "https://support.sk-hub.jp/#hub" },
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
            { label: t("SK+（有料プラン）"), href: "/plus/" },
            { label: t("SK Study のプラン"), href: "/plans/study/" },
            { label: t("Y-FILTER. のプラン"), href: "/plans/y-filter/" }
          ]
        },
        {
          title: t("早期アクセス"),
          items: [
            { label: t("早期アクセス（招待制）"), href: "/waiting/" },
            { label: t("Y-FILTER. 早期アクセス"), href: "/waiting/?product=yfilter" }
          ]
        },
        {
          title: t("SK+ の確認"),
          items: [
            { label: t("プラン（SK+）"), href: "/account/#plan" }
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
            { label: t("すべてのお知らせ"), href: "https://support.sk-hub.jp/?type=news" },
            { label: t("アップデート"), href: "/updates/" }
          ]
        },
        {
          title: t("プレスリリース"),
          items: [
            { label: "Newsroom", href: "/newsroom/" },
            { label: t("共同開発組織「Artichoke Development Group」を設立"), href: "/press/artichoke-development-group/" },
            { label: t("yeorm と OBANG を、SK Hub Group の「傘下レーベル」に迎えます"), href: "/press/group-labels/" },
            { label: t("SK Hub のデザインを、新しいブランドに刷新します"), href: "/press/brand-renewal/" },
            { label: t("0F8 アカウントを「SK Hub ID」として統合"), href: "/press/0f8-sk-hub-id/" }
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
      id: "about", label: t("SK について"), icon: "about",
      groups: [
        {
          title: "SK",
          href: "/about/",
          items: [
            { label: t("私について"), href: "/about/" },
            { label: t("私のGitHub"), href: "https://github.com/sy9-k" },
            { label: "Link & Credit", href: "/credits/" },
            { label: "Group", href: "/group/" },
            { label: "Brands", href: "/brand/" }
          ]
        },
        {
          title: t("提携・共同開発"),
          items: [
            { label: t("Sentaro（Search3958）との相互提携"), href: "/partner/sentaro/" },
            { label: "Artichoke Development Group", href: "https://artichoke-d-g.github.io/" },
            { label: "Search3958", href: "https://search3958.github.io/" }
          ]
        },
        {
          title: "SK+",
          items: [
            { label: t("SK+（有料プラン）"), href: "/plus/" },
            { label: t("早期アクセス（招待制）"), href: "/waiting/" }
          ]
        }
      ]
    },
    {
      id: "guides", label: t("サポート記事"), icon: "guides",
      groups: [
        {
          title: t("記事を探す"),
          href: "https://support.sk-hub.jp/",
          items: [
            { label: t("すべての記事"), href: "https://support.sk-hub.jp/" },
            { label: t("アカウント"), href: "https://support.sk-hub.jp/#account" },
            { label: t("このサイト"), href: "https://support.sk-hub.jp/#site" },
            { label: t("情報と規約"), href: "https://support.sk-hub.jp/#privacy" }
          ]
        },
        {
          title: t("プロダクトごとの記事"),
          items: [
            { label: "Y-FILTER.", href: "https://support.sk-hub.jp/#y-filter" },
            { label: "MALU", href: "https://support.sk-hub.jp/#malu" },
            { label: "Nagi", href: "https://support.sk-hub.jp/#nagi" },
            { label: "SK Hub Systems", href: "https://support.sk-hub.jp/#hub" },
            { label: "SK's Toolbox", href: "https://support.sk-hub.jp/#toolbox" },
            { label: "SK Hub Office", href: "https://support.sk-hub.jp/#office" },
            { label: "SK's Lab", href: "https://support.sk-hub.jp/#lab" }
          ]
        },
        {
          title: t("困ったとき"),
          items: [
            { label: t("システム稼働状況"), href: "https://status.sk-hub.jp/" },
            { label: t("お知らせ"), href: "https://support.sk-hub.jp/?type=news" }
          ]
        }
      ]
    },
    {
      id: "contact", label: t("お問い合わせ"), icon: "contact",
      groups: [
        {
          title: t("お問い合わせ"),
          href: "https://support.sk-hub.jp/contact/",
          items: [
            { label: t("お問い合わせフォーム"), href: "https://support.sk-hub.jp/contact/" },
            { label: t("データの削除（アカウント）"), href: "/account/#privacy" }
          ]
        },
        {
          title: t("先に確かめると早いこと"),
          items: [
            { label: t("サポート記事"), href: "https://support.sk-hub.jp/" },
            { label: t("お知らせ"), href: "https://support.sk-hub.jp/?type=news" },
            { label: t("システム稼働状況"), href: "https://status.sk-hub.jp/" }
          ]
        }
      ]
    },
    {
      id: "policies", label: t("規約と方針"), icon: "policies",
      groups: [
        {
          title: t("共通の規約"),
          href: "/policies/",
          items: [
            { label: t("利用規約とプライバシーポリシー"), href: "/policies/" },
            { label: t("SK 利用規約"), href: "/policies/docs/sk-terms.txt" },
            { label: t("SK プライバシーポリシー"), href: "/policies/privacy/" }
          ]
        },
        {
          title: t("個別の規約"),
          items: [
            { label: t("SK Hub Account 規約"), href: "/policies/docs/sk-hub-account.txt" },
            { label: t("SK Hub Systems 利用規約"), href: "/policies/docs/sk-hub-systems.txt" },
            { label: t("Y-FILTER. 利用規約およびプライバシーポリシー"), href: "/policies/docs/y-filter.txt" },
            { label: t("Newtab in Y-FILTER. 利用規約"), href: "/policies/docs/newtab.txt" }
          ]
        },
        {
          title: t("同意の撤回"),
          items: [
            { label: t("同意の撤回について"), href: "/policies/#withdraw" }
          ]
        }
      ]
    }
  ];
  // ページごとのメニュー（管理コンソールなど）。site.js より先に window.SK_HEADER = { menus: { 名前: メニュー } } を置くと差し替わる
  //   メニューはオブジェクトか、ログイン情報（名前・アイコン。未ログインなら null）を受け取って返す関数
  //   項目は [文字, URL] か { label, href, action }（action があるとメニューを閉じてから実行する）
  const customMenus = (window.SK_HEADER && window.SK_HEADER.menus) || {};
  function applyCustomMenus() {
    Object.entries(customMenus).forEach(([key, menu]) => {
      MENUS[key] = typeof menu === "function" ? menu(accountHint) : menu;
    });
  }
  applyCustomMenus();
  // ログイン・ログアウトしたら（assets/hub/account.js が知らせる）ヘッダーを更新する
  document.addEventListener("skhub:account", () => {
    readAccountHint();
    renderAccountLink();
    MENUS.account = accountMenu();
    applyCustomMenus();
  });
  // ---------- 検索（全画面のパネル）: 「検索」を押すと開く。最近の検索（この端末だけ）と、トップキーワード ----------
  //   行き先は SK Hub Support の検索（?q=）
  (function searchPanel() {
    // 別ブランドのサイト（yeorm など）は window.SK_HEADER.search で、行き先・ロゴ・案内・キーワードを差し替える（なければ SK Hub のもの）
    const SC = (window.SK_HEADER && window.SK_HEADER.search) || {};
    const SUPPORT_URL = SC.url || "https://support.sk-hub.jp/";
    const RECENT_KEY = SC.recentKey || "sk_recent_search";
    const KEYWORDS = Array.isArray(SC.keywords) ? SC.keywords : ["ログイン", "パスワード", "招待", "SK+", "データの削除", "Y-FILTER."];
    const triggers = Array.from(document.querySelectorAll(".site-header .hd-util a:first-child, .site-header .hd-msearch"));
    if (!triggers.length) return;
    const readRecent = () => { try { const v = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); return Array.isArray(v) ? v.filter(x => typeof x === "string").slice(0, 5) : []; } catch (e) { return []; } };
    const writeRecent = list => { try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 5))); } catch (e) { /* 保存できないときは、残さない */ } };
    const go = q => { const url = new URL(SUPPORT_URL); url.searchParams.set("q", q); location.href = url.href; };
    let panel = null, lastFocus = null;
    // サイト内の検索（SK Hub・yeorm・OBANG のページ）。索引は /assets/search-index.json。なければ、サポートの検索へ
    const MAIN_ORIGIN = location.hostname.endsWith("sk-hub.jp") && location.hostname !== "sk-hub.jp" ? "https://sk-hub.jp" : "";
    let indexP = null;
    const loadIndex = () => indexP || (indexP = fetch("/assets/search-index.json").then(r => r.ok ? r.json() : []).catch(() => []));
    const norm = x => String(x || "").toLowerCase().replace(/[\s　]+/g, "");
    const find = (list, q) => {
      const words = q.toLowerCase().split(/[\s　]+/).filter(Boolean);
      return list.map(e => {
        const title = norm(e.t), all = norm(e.t + e.d);
        let sc = 0;
        for (const w of words) { const n = norm(w); if (!all.includes(n)) return null; sc += title.includes(n) ? 3 : 1; }
        return { e, sc };
      }).filter(Boolean).sort((a, b) => b.sc - a.sc).slice(0, 8).map(x => x.e);
    };
    const showResults = async q => {
      const box = panel.querySelector(".hd-search-results");
      const list = find(await loadIndex(), q);
      box.replaceChildren();
      const h = document.createElement("h3"); h.textContent = t("検索結果"); box.appendChild(h);
      if (!list.length) { const p = document.createElement("p"); p.className = "hd-search-none"; p.textContent = t("このサイトには、見つかりませんでした。"); box.appendChild(p); }
      list.forEach(e => {
        const a = document.createElement("a");
        a.className = "hd-search-hit";
        a.href = /^https?:/.test(e.u) ? e.u : MAIN_ORIGIN + e.u;
        const b = document.createElement("b"); b.textContent = e.t;
        const s = document.createElement("span"); s.textContent = e.d;
        a.append(b, s);
        box.appendChild(a);
      });
      const sup = document.createElement("a");
      sup.className = "hd-search-rec";
      const u = new URL(SUPPORT_URL); u.searchParams.set("q", q);
      sup.href = u.href;
      sup.textContent = t("サポート記事で「") + q + t("」を探す");
      box.appendChild(sup);
      box.hidden = false;
      panel.querySelector(".hd-search-cols").hidden = true;
    };

    function build() {
      panel = document.createElement("div");
      panel.className = "hd-search";
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-modal", "true");
      panel.setAttribute("aria-label", t("検索"));
      panel.hidden = true;
      panel.innerHTML =
        '<div class="hd-search-bar"><a class="hd-search-logo" href="' + (SC.logoHref || "/") + '" aria-label="' + t("ホーム") + '">' + (SC.logoText ? "" : '<img src="/assets/logo.svg" alt="" width="36" height="36">') + "<span>" + (SC.logoText || "SK Hub") + "</span></a>" +
        '<button class="hd-search-close sk-close" type="button" aria-label="' + t("閉じる") + '"><span class="msr" aria-hidden="true">close</span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>' +
        '<div class="hd-search-body"><h2>' + t("検索") + '</h2>' +
        '<form class="hd-search-form" role="search"><input type="search" name="q" autocomplete="off" maxlength="100" aria-label="' + t("検索") + '" placeholder="' + t(SC.placeholder || "記事を検索（例: ログイン、招待）") + '"><button type="submit" aria-label="' + t("検索") + '"><span class="msr" aria-hidden="true">search</span></button></form>' +
        '<div class="hd-search-results" hidden></div><div class="hd-search-cols"><section><h3>' + t("最近の検索") + '</h3><div class="hd-search-recent"></div></section>' +
        '<section><h3>' + t("トップキーワード") + '</h3><div class="hd-search-chips"></div></section></div></div>';
      document.body.appendChild(panel);
      const input = panel.querySelector("input");
      panel.querySelector(".hd-search-close").addEventListener("click", close);
      panel.querySelector("form").addEventListener("submit", e => {
        e.preventDefault();
        const q = input.value.trim();
        if (!q) { input.focus(); return; }
        writeRecent([q, ...readRecent().filter(x => x !== q)]);
        showResults(q);
      });
      const chips = panel.querySelector(".hd-search-chips");
      KEYWORDS.forEach(k => {
        const a = document.createElement("a");
        a.className = "hd-search-chip";
        a.textContent = k;
        a.href = SUPPORT_URL + "?q=" + encodeURIComponent(k);
        a.addEventListener("click", e => { e.preventDefault(); input.value = k; writeRecent([k, ...readRecent().filter(x => x !== k)]); showResults(k); });
        chips.appendChild(a);
      });
      panel.addEventListener("keydown", e => {
        if (e.key === "Escape") { e.preventDefault(); close(); }
        if (e.key === "Tab") { // パネルの中で、フォーカスを回す
          const f = Array.from(panel.querySelectorAll("a[href], button, input")).filter(x => !x.hidden && x.offsetParent !== null);
          if (!f.length) return;
          const first = f[0], last = f[f.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
      });
    }
    function renderRecent() {
      const box = panel.querySelector(".hd-search-recent");
      const list = readRecent();
      box.replaceChildren();
      if (!list.length) { const p = document.createElement("p"); p.className = "hd-search-none"; p.textContent = t("最近の検索はありません。"); box.appendChild(p); return; }
      list.forEach(q => {
        const a = document.createElement("a");
        a.className = "hd-search-rec";
        a.href = SUPPORT_URL + "?q=" + encodeURIComponent(q);
        a.textContent = q;
        a.addEventListener("click", e => { e.preventDefault(); panel.querySelector("input").value = q; showResults(q); });
        box.appendChild(a);
      });
      const clear = document.createElement("button");
      clear.type = "button";
      clear.className = "hd-search-clear";
      clear.textContent = t("履歴を消す");
      clear.addEventListener("click", () => { writeRecent([]); renderRecent(); });
      box.appendChild(clear);
    }
    function open(e) {
      if (e) e.preventDefault();
      if (!panel) build();
      lastFocus = document.activeElement;
      renderRecent();
      panel.querySelector(".hd-search-results").hidden = true;
      panel.querySelector(".hd-search-cols").hidden = false;
      panel.hidden = false;
      document.documentElement.classList.add("hd-search-open");
      requestAnimationFrame(() => { panel.classList.add("is-open"); panel.querySelector("input").focus(); });
    }
    function close() {
      if (!panel || panel.hidden) return;
      panel.classList.remove("is-open");
      document.documentElement.classList.remove("hd-search-open");
      setTimeout(() => { panel.hidden = true; }, 200);
      if (lastFocus && lastFocus.focus) lastFocus.focus();
    }
    triggers.forEach(a => a.addEventListener("click", open));
  })();

  const MOBILE_BREAKPOINT = 680;

  const header = document.querySelector(".site-header");
  const menu = document.getElementById("hd-menu");
  const backdrop = document.getElementById("hd-backdrop");

  if (header && menu && backdrop) {
    const inner = menu.querySelector(".hd-menu-inner");
    const content = menu.querySelector(".hd-menu-content");
    const menuBtn = header.querySelector(".hd-menu-btn");
    const logo = header.querySelector(".hd-logo");
    const headerItems = Array.from(header.children);
    const navItems = headerItems.filter(el => el.matches("a.hd-item"));
    const triggers = navItems.filter(el => el.dataset.menu);

    let activeType = null;
    let mobileLevel = "root";
    let closeTimer = null;
    let switchTimer = null;

    // 細いヘッダー（<html class="hd-compact">。SK's Toolbox をアプリとして開いたとき）は、幅によらずスマホと同じ
    const isMobile = () => window.innerWidth <= MOBILE_BREAKPOINT || document.documentElement.classList.contains("hd-compact");
    // スマホのメニューは、大韓航空のモバイルと同じ作り（全画面。assets/header.css の .hd-mobile-mode）
    const syncMobileMode = () => menu.classList.toggle("hd-mobile-mode", isMobile());
    syncMobileMode();
    const fitHeight = () => {
      if (menu.classList.contains("hd-mobile-mode")) { menu.style.height = ""; return; }
      menu.style.height = `${inner.scrollHeight + (header.offsetHeight || 52)}px`;
    };
    const setExpanded = active => triggers.forEach(t => t.setAttribute("aria-expanded", String(t === active)));

    // ---- スマホのメニューの上の帯（ホーム・お知らせ・言語・閉じる）と、左の列（大項目） ----
    //   大韓航空のモバイルのドロワー（ホームのアイコン・地域と言語・閉じる／左の大項目の列と右の面）を元にしている
    const utilLinks = Array.from(header.querySelectorAll(".hd-util a"));
    const langSrc = header.querySelector("a[data-lang-link]");
    const mhead = document.createElement("div");
    mhead.className = "hd-menu-mhead";
    const mhome = document.createElement("a");
    mhome.className = "hd-mhome sk-home";
    mhome.href = (logo && logo.getAttribute("href")) || "/";
    mhome.setAttribute("aria-label", t("ホーム"));
    mhome.innerHTML = '<span class="msr" aria-hidden="true">home</span>';
    const mtools = document.createElement("div");
    mtools.className = "hd-mtools";
    const newsSrc = utilLinks.find(a => a !== langSrc && a !== utilLinks[0]) || null;
    if (newsSrc) {
      const a = document.createElement("a");
      a.className = "hd-mnews";
      a.href = newsSrc.getAttribute("href");
      if (newsSrc.target) { a.target = newsSrc.target; a.rel = newsSrc.rel || "noopener"; }
      a.innerHTML = '<span class="msr" aria-hidden="true">notifications</span><span></span>';
      a.querySelector("span:not(.msr)").textContent = t("お知らせ");
      mtools.appendChild(a);
    }
    const mlang = document.createElement("a");
    mlang.className = "hd-mlang";
    mlang.setAttribute("data-lang-link", "");
    mlang.href = (langSrc && langSrc.getAttribute("href")) || "/lang/";
    mlang.innerHTML = '<span class="msr" aria-hidden="true">language</span><span></span>';
    const LANG_NAMES = { ja: "日本語", en: "English", ko: "한국어", "zh-CN": "简体中文", "zh-TW": "繁體中文" };
    mlang.querySelector("span:not(.msr)").textContent = LANG_NAMES[I18N.lang] || "日本語";
    mtools.appendChild(mlang);
    const mclose = document.createElement("button");
    mclose.type = "button";
    mclose.className = "hd-mclose sk-close";
    mclose.setAttribute("aria-label", t("閉じる"));
    mclose.innerHTML = '<span class="msr" aria-hidden="true">close</span>';
    mclose.addEventListener("click", () => closeMenu());
    mtools.appendChild(mclose);
    mhead.append(mhome, mtools);
    const mnav = document.createElement("nav");
    mnav.className = "hd-menu-mnav";
    mnav.setAttribute("aria-label", t("メニュー"));
    inner.insertBefore(mhead, content);
    inner.insertBefore(mnav, content);

    // start … 順番に出てくる動きの何番目から始めるか（列に分けたとき、前の列の続きから）
    function makeList(entries, start = 0) {
      const list = document.createElement("ul");
      list.className = "hd-menu-list";
      entries.forEach(([label, href, onClick], i) => {
        const li = document.createElement("li");
        li.style.setProperty("--i", String(start + i));
        const a = document.createElement("a");
        a.className = "hd-menu-link";
        a.href = href;
        a.textContent = label;
        // ログアウト（account.sk-hub.jp の ?signout=1）は、新しいタブではなく、このタブで移動する
        //   （新しいタブで開くと、開いたままのこのページのログインが外れず、ログアウトしたように見えない）
        const sameTab = /(?:^|[?&])signout=1(?:&|$)/.test(href);
        if (/^https?:/.test(href) && !sameTab) { a.target = "_blank"; a.rel = "noopener"; }
        if (onClick) a.addEventListener("click", onClick);
        li.appendChild(a);
        list.appendChild(li);
      });
      return list;
    }

    const menuTitle = (text, href) => {
      const title = document.createElement(href ? "a" : "div");
      title.className = "hd-menu-title";
      title.textContent = text;
      if (href) {
        title.href = link(href);
        title.classList.add("is-link");
        if (/^https?:/.test(title.href) && new URL(title.href).origin !== location.origin) { title.target = "_blank"; title.rel = "noopener"; }
        title.insertAdjacentHTML("beforeend", '<span class="msr" aria-hidden="true">chevron_right</span>');
      }
      return title;
    };
    // 右側のカードの絵（Material Symbols の名前）
    const CARD_ICONS = {
      pulse: "monitoring",
      book: "menu_book",
      bell: "notifications",
      mail: "mail",
      spark: "auto_awesome",
      shield: "shield",
      download: "download",
      user: "person"
    };
    // 地域版（kr.sk-hub.jp など）で出さないもの。Worker が window.SK_BLOCKED（出さないページの正規表現の文字列）を入れる（_workers/kr/）
    const REGION_BLOCKED = (window.SK_BLOCKED || []).map(src => new RegExp(src));
    const inRegion = item => !REGION_BLOCKED.length || !REGION_BLOCKED.some(re => re.test(String(Array.isArray(item) ? item[1] : item.href || "")));
    // アカウントのページの行き先は、assets/i18n.js の path を通す（PWA のときは /login/。管理コンソールのメニューなど、ページが持っているメニューも）
    const link = href => (typeof href === "string" ? lp(href) : href);
    const toEntries = items => items.filter(inRegion).map(item => {
      if (Array.isArray(item)) return [item[0], link(item[1]), item[2]];
      if (!item.action) return [item.label, link(item.href)];
      return [item.label, link(item.href) || "#", e => { e.preventDefault(); closeMenu(); item.action(); }];
    });

    function renderMenu(type) {
      const data = MENUS[type];
      if (!data) return;
      if (data.groups) {
        const groups = document.createElement("div");
        groups.className = "hd-menu-groups hd-menu-mega" + (data.cards ? " has-cards" : "");
        let count = 0;
        data.groups.forEach(group => {
          const col = document.createElement("div");
          col.className = "hd-menu-group";
          col.append(menuTitle(group.title, group.href), makeList(toEntries(group.items), count));
          count += group.items.length;
          groups.appendChild(col);
        });
        // 右側の小さなカード（PC のみ。スマホでは、一覧のあとに並ぶ）
        const cards = (data.cards || []).filter(inRegion);
        if (cards.length) {
          const box = document.createElement("div");
          box.className = "hd-menu-cards";
          cards.forEach(c => {
            const a = document.createElement("a");
            a.className = "hd-menu-card";
            a.href = link(c.href);
            if (/^https?:/.test(a.href) && new URL(a.href).origin !== location.origin) { a.target = "_blank"; a.rel = "noopener"; }
            a.innerHTML = '<span class="msr hd-menu-card-ico" aria-hidden="true">' + (CARD_ICONS[c.icon] || CARD_ICONS.book) + '</span><span></span><span class="msr hd-menu-card-go" aria-hidden="true">chevron_right</span>';
            a.querySelector("span:not(.msr)").textContent = c.label;
            box.appendChild(a);
          });
          groups.appendChild(box);
        }
        content.replaceChildren(groups);
        return;
      }
      const nodes = [menuTitle(data.title)];
      if (data.profile) {
        const profile = document.createElement("div");
        profile.className = "hd-menu-profile";
        const avatar = accountAvatar("hd-menu-profile-photo");
        if (avatar) profile.appendChild(avatar);
        const text = document.createElement("div");
        const name = document.createElement("strong");
        name.textContent = data.profile.name || t("ログイン中");
        const sub = document.createElement("small");
        sub.textContent = t("ログイン中");
        text.append(name, sub);
        profile.appendChild(text);
        nodes.push(profile);
      }
      nodes.push(makeList(toEntries(data.items)));
      // アカウントのメニューのいちばん下に「表示」（ライト・ダーク・テーマカラー）
      if (data.appearance) nodes.push(themeMenuBlock());
      content.replaceChildren(...nodes);
    }

    // ---------- スマホのメニューの右の面（モバイル表示のときだけ） ----------
    // MOBILE_NAV（またはサポートのサイトの window.SK_HEADER.mobile）の 1 項目を、右の面に描く。
    //   見た目は assets/header.css の .hd-menu.hd-mobile-mode の .hd-mhero / .hd-mgroup〜。PC のメニューには使わない
    function mIcon(name, cls) {
      const span = document.createElement("span");
      span.className = "msr" + (cls ? " " + cls : "");
      span.setAttribute("aria-hidden", "true");
      span.textContent = name;
      return span;
    }
    function mOpenTab(a, href) {
      const sameTab = /(?:^|[?&])signout=1(?:&|$)/.test(href);
      try {
        if (/^https?:/.test(a.href) && new URL(a.href).origin !== location.origin && !sameTab) { a.target = "_blank"; a.rel = "noopener"; }
      } catch (e) { /* URL にできないときは、そのまま */ }
      return a;
    }
    const mobileLinkAllowed = href => !REGION_BLOCKED.length || !REGION_BLOCKED.some(re => re.test(String(href)));
    // スマホの左の列に出す大項目の一覧。
    //   サポートのサイトは window.SK_HEADER.mobile、ふつうのページは MOBILE_NAV（8 項目）。
    //   管理コンソールなど、ページ独自の大項目（data-menu が products・guides 以外）のページは null（これまでどおり data-menu を並べる）
    function mobileCatList() {
      if (window.SK_HEADER && Array.isArray(window.SK_HEADER.mobile)) return window.SK_HEADER.mobile;
      return navItems.some(it => it.dataset.menu === "products" || it.dataset.menu === "guides") ? MOBILE_NAV : null;
    }
    function mobileFoot(cat) {
      const foot = document.createElement("div");
      foot.className = "hd-mfoot";
      // footer は、ページ（サポートのサイトは window.SK_HEADER.mobileFooter）があればそれを、なければ SK のサイト共通のもの
      const customFooter = cat.footer && typeof cat.footer === "object" ? cat.footer : (window.SK_HEADER && window.SK_HEADER.mobileFooter);
      const links = (customFooter && Array.isArray(customFooter.links)) ? customFooter.links : [
        [t("利用規約とプライバシーポリシー"), "/policies/"],
        [t("お問い合わせ"), "https://support.sk-hub.jp/contact/"],
        [t("言語"), "/lang/", "lang"]
      ];
      const nav = document.createElement("nav");
      nav.className = "hd-mfoot-links";
      nav.setAttribute("aria-label", t("補助リンク"));
      links.forEach(([label, href, opt]) => {
        const a = document.createElement("a");
        a.href = /^https?:/.test(href) ? href : link(href);
        a.textContent = label;
        if (opt === "lang") a.setAttribute("data-lang-link", "");
        mOpenTab(a, href);
        nav.appendChild(a);
      });
      const copy = document.createElement("p");
      copy.className = "hd-mfoot-copy";
      copy.textContent = (customFooter && customFooter.copy) || "© 2026 SK";
      foot.append(nav, copy);
      if (customFooter && customFooter.note) {
        const note = document.createElement("p");
        note.className = "hd-mfoot-note";
        note.textContent = customFooter.note;
        foot.appendChild(note);
      }
      return foot;
    }
    function renderMobileCategory(cat) {
      const frag = document.createDocumentFragment();
      const hero = document.createElement("div");
      hero.className = "hd-mhero";
      const ico = document.createElement("span");
      ico.className = "hd-mhero-ico";
      ico.appendChild(mIcon(M_ICON[cat.icon] || M_ICON.apps));
      const title = document.createElement("h2");
      title.className = "hd-mhero-title";
      title.textContent = cat.title || cat.label || "";
      hero.append(ico, title);
      frag.appendChild(hero);
      (cat.groups || []).forEach(group => {
        const items = (group.items || []).filter(it => it && it.href && mobileLinkAllowed(it.href));
        if (!items.length) return;
        const sec = document.createElement("section");
        sec.className = "hd-mgroup";
        let h;
        if (group.href && mobileLinkAllowed(group.href)) {
          h = document.createElement("a");
          h.href = link(group.href);
          mOpenTab(h, group.href);
        } else {
          h = document.createElement("h3");
        }
        h.className = "hd-mgroup-title";
        h.textContent = group.title || "";
        const ul = document.createElement("ul");
        ul.className = "hd-mgroup-list";
        items.forEach(it => {
          const li = document.createElement("li");
          const a = document.createElement("a");
          a.className = "hd-mgroup-link";
          a.href = link(it.href);
          mOpenTab(a, it.href);
          a.textContent = it.label;
          li.appendChild(a);
          ul.appendChild(li);
        });
        sec.append(h, ul);
        frag.appendChild(sec);
      });
      if (cat.footer !== false) frag.appendChild(mobileFoot(cat));
      content.replaceChildren(frag);
    }

    // スマホの左の列（大項目）。言語は上の帯にあるので、ここには出さない（大韓航空のモバイルと同じ）
    // アカウントもここには出さない（ヘッダーの右上のアカウントのアイコンから、アカウントのメニュー・ログインへ）
    let mobileCats = null;
    function renderMobileNav() {
      mnav.replaceChildren();
      mobileCats = mobileCatList();
      if (mobileCats) {
        mobileCats.forEach((cat, i) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "hd-mnav-item";
          b.dataset.mcat = cat.id || String(i);
          b.textContent = cat.label;
          b.addEventListener("click", () => selectMobileCategory(i, b));
          mnav.appendChild(b);
        });
        return;
      }
      // 管理コンソールなど、ページ独自の左の列（これまでどおり data-menu の大項目を並べる）
      navItems.filter(item => !item.hidden && !item.classList.contains("hd-lang") && item.dataset.menu !== "account" && !item.classList.contains("hd-account")).forEach(item => {
        const type = item.dataset.menu;
        const label = item.textContent.trim();
        if (type && MENUS[type]) {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "hd-mnav-item";
          b.dataset.menu = type;
          b.textContent = label;
          b.addEventListener("click", () => selectMobileLegacy(type, b));
          mnav.appendChild(b);
        } else {
          const a = document.createElement("a");
          a.className = "hd-mnav-item";
          a.href = item.getAttribute("href") || "#";
          a.textContent = label;
          if (item.target) { a.target = item.target; a.rel = item.rel || "noopener"; }
          mnav.appendChild(a);
        }
      });
    }

    function markActiveMobileNav(btn) {
      mnav.querySelectorAll(".hd-mnav-item").forEach(el => {
        const on = el === btn;
        el.classList.toggle("is-active", on);
        if (on) el.setAttribute("aria-current", "true"); else el.removeAttribute("aria-current");
      });
    }

    // 左の列で選んだ大項目を、右の面に出す（サイト共通の一覧）
    function selectMobileCategory(index, btn, immediate) {
      const cat = mobileCats && mobileCats[index];
      if (!cat) return;
      activeType = "mobile:" + (cat.id || index);
      markActiveMobileNav(btn);
      const run = () => { renderMobileCategory(cat); content.scrollTop = 0; };
      if (immediate) { clearTimeout(switchTimer); content.classList.remove("is-fading"); run(); fitHeight(); }
      else swapContent(run);
    }

    // 管理コンソールなど、ページ独自のメニュー（MENUS の data-menu）を出す
    function selectMobileLegacy(type, btn, immediate) {
      if (!MENUS[type]) return;
      activeType = type;
      markActiveMobileNav(btn);
      const run = () => { renderMenu(type); content.scrollTop = 0; };
      if (immediate) { clearTimeout(switchTimer); content.classList.remove("is-fading"); run(); fitHeight(); }
      else swapContent(run);
    }

    // 中身を入れ替えるときは一度フェードしてから高さを合わせ直す
    function swapContent(render) {
      clearTimeout(switchTimer);
      content.classList.add("is-fading");
      switchTimer = setTimeout(() => {
        render();
        fitHeight();
        requestAnimationFrame(() => content.classList.remove("is-fading"));
      }, 180);
    }

    function showPanel() {
      menu.classList.add("is-open");
      backdrop.classList.add("is-open");
      fitHeight();
    }

    function setMobileState(open, submenu) {
      if (menuBtn) {
        menuBtn.classList.toggle("is-open", open);
        menuBtn.setAttribute("aria-expanded", String(open));
        menuBtn.setAttribute("aria-label", open ? t("閉じる") : t("メニュー"));
      }
      logo.classList.toggle("is-back", submenu);
      logo.setAttribute("aria-label", submenu ? t("戻る") : t("ホーム"));
    }

    function openMenu(type, trigger) {
      if (isMobile() || !MENUS[type]) return;
      clearTimeout(closeTimer);
      setExpanded(trigger);
      if (activeType === type) return;
      if (activeType === null) {
        renderMenu(type);
        activeType = type;
        showPanel();
      } else {
        activeType = type;
        swapContent(() => renderMenu(type));
      }
    }

    function closeMenu() {
      clearTimeout(closeTimer);
      clearTimeout(switchTimer);
      activeType = null;
      mobileLevel = "root";
      setExpanded(null);
      menu.classList.remove("is-open");
      backdrop.classList.remove("is-open");
      if (menu.classList.contains("hd-mobile-mode")) menu.style.height = "";
      else menu.style.height = "0px";
      content.classList.remove("is-fading");
      document.documentElement.classList.remove("hd-menu-open");
      setMobileState(false, false);
    }

    function scheduleClose() {
      if (isMobile()) return;
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        const hovering = headerItems.some(el => el.matches(":hover")) || menu.matches(":hover");
        if (!hovering) closeMenu();
      }, 80);
    }

    // スマホのメニューを開く（大韓航空のモバイルと同じく、左の列のいちばん上の大項目を選んだ状態で開く）
    function openMobileDrawer() {
      renderMobileNav();
      activeType = null;
      mobileLevel = "root";
      showPanel();
      setMobileState(true, false);
      document.documentElement.classList.add("hd-menu-open");
      const first = mnav.querySelector("button.hd-mnav-item");
      if (first) {
        if (mobileCats) selectMobileCategory(0, first, true);
        else selectMobileLegacy(first.dataset.menu, first, true);
      }
    }

    headerItems.forEach(item => {
      item.addEventListener("pointerenter", () => {
        if (isMobile()) return;
        clearTimeout(closeTimer);
        if (item.dataset.menu) openMenu(item.dataset.menu, item);
        else closeMenu();
      });
      item.addEventListener("pointerleave", scheduleClose);
    });

    triggers.forEach(trigger => {
      trigger.setAttribute("aria-haspopup", "true");
      trigger.setAttribute("aria-controls", "hd-menu");
      // キーボード操作でも開けるように
      trigger.addEventListener("focus", () => openMenu(trigger.dataset.menu, trigger));
      if (trigger.dataset.noNavigation === "true") {
        trigger.addEventListener("click", e => {
          e.preventDefault();
          openMenu(trigger.dataset.menu, trigger);
        });
      }
    });

    // 何もないところにマウスが来たら閉じる
    header.addEventListener("pointermove", e => {
      if (!isMobile() && e.target === header) closeMenu();
    });
    menu.addEventListener("pointerenter", () => { if (!isMobile()) clearTimeout(closeTimer); });
    menu.addEventListener("pointerleave", scheduleClose);
    menu.addEventListener("focusout", e => {
      if (!isMobile() && !menu.contains(e.relatedTarget) && !header.contains(e.relatedTarget)) closeMenu();
    });
    backdrop.addEventListener("pointerenter", scheduleClose);
    backdrop.addEventListener("click", closeMenu);

    if (menuBtn) {
      menuBtn.addEventListener("click", e => {
        if (!isMobile()) return;
        e.preventDefault();
        syncMobileMode();
        if (menu.classList.contains("is-open")) closeMenu();
        else openMobileDrawer();
      });
    }

    // 捕まえて先に見る（言語のダイアログが Esc で閉じるとき、メニューまで続けて閉じないように）
    document.addEventListener("keydown", e => {
      if (e.key !== "Escape" || !menu.classList.contains("is-open")) return;
      if (document.querySelector(".lg-back.on")) return;
      const focusBack = triggers.find(t => t.getAttribute("aria-expanded") === "true") || menuBtn;
      closeMenu();
      if (focusBack && !isMobile()) focusBack.focus({ preventScroll: true });
    }, true);

    let lastMobile = isMobile();
    window.addEventListener("resize", () => {
      if (isMobile() !== lastMobile) {
        lastMobile = isMobile();
        syncMobileMode();
        closeMenu();
      } else if (menu.classList.contains("is-open")) {
        fitHeight();
      }
    }, { passive: true });

    // 同じページの中の移動（サポートの #malu など）でも、メニューを閉じる
    window.addEventListener("hashchange", () => { if (menu.classList.contains("is-open")) closeMenu(); });

    window.addEventListener("scroll", () => {
      if (!isMobile() && menu.classList.contains("is-open") && !menu.contains(document.activeElement)) closeMenu();
    }, { passive: true });

    setMobileState(false, false);
  }

  // ---------- 二段のヘッダー：スクロールすると上の段（検索・お知らせ・言語）をしまう（assets/header.css の .hd-v2） ----------
  (function () {
    const root = document.documentElement;
    const on = () => root.classList.toggle("hd-scrolled", window.scrollY > 8);
    window.addEventListener("scroll", on, { passive: true });
    on();
  })();

  // ---------- 言語の切り替え ----------
  // ヘッダーの地球のアイコン（スマホはメニューの「言語」）→ /lang/（戻り先つき）
  const here = location.pathname + location.search + location.hash;
  document.querySelectorAll("[data-lang-link]").forEach((a) => { a.href = `/lang/?next=${encodeURIComponent(here)}`; });

  // ---------- アクセス解析の設定（フッター。assets/analytics.js） ----------
  // 測定 ID が入っているときだけ出す。押すと、許可するかをもう一度たずねる
  function setupAnalyticsLink() {
    const a = window.SKAnalytics;
    document.querySelectorAll("[data-analytics-settings]").forEach((li) => {
      li.hidden = !(a && a.enabled());
      const link = li.querySelector("a");
      if (link && !link.dataset.bound) {
        link.dataset.bound = "1";
        link.addEventListener("click", (e) => { e.preventDefault(); if (window.SKAnalytics) window.SKAnalytics.open(); });
      }
    });
  }
  // analytics.js は site.js より後に読み込まれるので、読み込み終わってから
  if (document.readyState === "complete") setupAnalyticsLink();
  else window.addEventListener("load", setupAnalyticsLink);

  // ---------- このブラウザの Y-FILTER.（製品ページ・トップ） ----------
  // 拡張機能（y-filter リポジトリの site-bridge.js）が <html data-yfilter-version="7.0.2"> を付ける。
  //   data-yf-when="installed" / "missing" … 入っている・いないで出し分け（site.css。JS なしで効く）
  //   data-yf-version … 入っている版 / data-yf-latest … 最新の版（/y-filter/shared/version.json）
  //   data-yf-update  … 入っている版が古いときだけ出す / data-yf-uptodate … 最新のときだけ出す
  const olderThan = (a, b) => {
    const pa = String(a).split(".").map(Number);
    const pb = String(b).split(".").map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0);
    }
    return false;
  };
  let yfChecked = false;
  function applyYFilter() {
    const installed = document.documentElement.dataset.yfilterVersion || "";
    if (!installed || yfChecked || !document.querySelector("[data-yf-version], [data-yf-update], [data-yf-uptodate]")) return;
    yfChecked = true;
    document.querySelectorAll("[data-yf-version]").forEach((el) => { el.textContent = installed; });
    fetch("/y-filter/shared/version.json", { cache: "no-cache" })
      .then((res) => res.json())
      .then(({ version: latest }) => {
        if (!latest) return;
        const old = olderThan(installed, latest);
        document.querySelectorAll("[data-yf-latest]").forEach((el) => { el.textContent = latest; });
        document.querySelectorAll("[data-yf-update]").forEach((el) => { el.hidden = !old; });
        document.querySelectorAll("[data-yf-uptodate]").forEach((el) => { el.hidden = old; });
      })
      .catch(() => { /* 最新の版がわからなければ、入っている版だけ出す */ });
  }
  applyYFilter();
  document.addEventListener("yfilter:present", applyYFilter);

  // ---------- 表示（ライト・ダーク・テーマカラー。ヘッダーのアカウントのメニューの「表示」） ----------
  // 選んだものは、このブラウザの localStorage（sk_theme = { mode: auto|light|dark, accent }）に保存する。
  // <html data-theme / data-accent> は、ちらつかないよう <head> の小さなスクリプト（index.html）が最初に付ける。色は site.css のトークン
  const THEME_KEY = "sk_theme";
  // site.css の :root[data-accent="…"] と同じ名前。color はボタンの色（ライトのときのテーマカラー）
  const ACCENTS = [
    { key: "blue", name: "SK's Blue", color: "#2563eb" },
    { key: "sakura", name: "SK's Sakura", color: "#db2777" },
    { key: "matcha", name: "SK's Matcha", color: "#16a34a" },
    { key: "mikan", name: "SK's Mikan", color: "#ea580c" },
    { key: "fuji", name: "SK's Fuji", color: "#7c3aed" },
    { key: "sora", name: "SK's Sora", color: "#0891b2" },
    { key: "sumi", name: "SK's Sumi", color: "#334155" }
  ];
  const ACCENT_NOTES = {
    blue: t("いつもの青"), sakura: t("さくら"), matcha: t("抹茶"), mikan: t("みかん"), fuji: t("藤"), sora: t("空"), sumi: t("墨")
  };

  function readTheme() {
    try {
      const v = JSON.parse(localStorage.getItem(THEME_KEY) || "{}");
      return {
        mode: v.mode === "light" || v.mode === "dark" ? v.mode : "auto",
        accent: ACCENTS.some((a) => a.key === v.accent) ? v.accent : "blue"
      };
    } catch (e) {
      return { mode: "auto", accent: "blue" };
    }
  }

  function applyTheme(theme) {
    const root = document.documentElement;
    if (theme.mode === "auto") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme.mode);
    if (theme.accent === "blue") root.removeAttribute("data-accent");
    else root.setAttribute("data-accent", theme.accent);
    // スマホのブラウザの上の帯の色（ページの背景に合わせる）
    const meta = document.querySelector("meta[data-theme-color]");
    if (meta) meta.setAttribute("content", getComputedStyle(root).getPropertyValue("--bg").trim() || "#ffffff");
    renderThemePicker(theme);
    // ほかのスクリプト（SK's Brand のページなど）に知らせる
    document.dispatchEvent(new CustomEvent("sk:theme", { detail: theme }));
  }

  function saveTheme(theme) {
    try { localStorage.setItem(THEME_KEY, JSON.stringify(theme)); } catch (e) { /* 保存できなくても、このページでは変わる */ }
    applyTheme(theme);
  }

  // 押したボタンのところから、新しい色が円く広がって切り替わる（View Transitions）。
  // ページを移動するときの動き（header.css）は、切り替えのあいだだけ止める（html.sk-theme-switching。site.css）
  function switchTheme(next, button, event) {
    const current = readTheme();
    if (current.mode === next.mode && current.accent === next.accent) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!document.startViewTransition || reduced) { saveTheme(next); return; }
    // キーボードで押したときは、ボタンの真ん中から
    let x = event && event.clientX, y = event && event.clientY;
    if (!x && !y && button) {
      const r = button.getBoundingClientRect();
      x = r.left + r.width / 2;
      y = r.top + r.height / 2;
    }
    const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    const root = document.documentElement;
    root.classList.add("sk-theme-switching");
    const transition = document.startViewTransition(() => saveTheme(next));
    transition.ready.then(() => {
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 560, easing: "cubic-bezier(.22, 1, .36, 1)", pseudoElement: "::view-transition-new(root)" }
      );
    }).catch(() => {});
    transition.finished.finally(() => root.classList.remove("sk-theme-switching"));
  }

  // root … まだページに入れていないメニューの中身のときは、その要素
  function renderThemePicker(theme, root = document) {
    root.querySelectorAll("[data-theme-mode]").forEach((btn) => {
      btn.setAttribute("aria-checked", String(btn.dataset.themeMode === theme.mode));
    });
    root.querySelectorAll("[data-theme-colors] button").forEach((btn) => {
      btn.setAttribute("aria-checked", String(btn.dataset.accent === theme.accent));
    });
    const accent = ACCENTS.find((a) => a.key === theme.accent) || ACCENTS[0];
    root.querySelectorAll("[data-theme-name]").forEach((el) => {
      const text = `${accent.name}（${ACCENT_NOTES[accent.key]}）`;
      if (el.textContent === text) return;
      // 名前が変わったときは、ふわっと入れ替える（最初に出すときは動かさない）
      const changed = !!el.textContent;
      el.textContent = text;
      if (changed) {
        el.classList.remove("is-changed");
        void el.offsetWidth;
        el.classList.add("is-changed");
      }
    });
  }

  // 「表示」のボタン（ヘッダーのアカウントのメニュー）に、色のボタンを入れて押せるようにする
  function bindThemeControls(root) {
    root.querySelectorAll("[data-theme-colors]:not([data-bound])").forEach((box) => {
      box.dataset.bound = "1";
      box.replaceChildren(...ACCENTS.map((a) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.setAttribute("role", "radio");
        btn.dataset.accent = a.key;
        btn.style.setProperty("--swatch", a.color);
        btn.setAttribute("aria-label", `${a.name}（${ACCENT_NOTES[a.key]}）`);
        btn.title = `${a.name}（${ACCENT_NOTES[a.key]}）`;
        btn.addEventListener("click", (e) => switchTheme({ ...readTheme(), accent: a.key }, btn, e));
        return btn;
      }));
    });
    root.querySelectorAll("[data-theme-mode]:not([data-bound])").forEach((btn) => {
      btn.dataset.bound = "1";
      btn.addEventListener("click", (e) => switchTheme({ ...readTheme(), mode: btn.dataset.themeMode }, btn, e));
    });
    renderThemePicker(readTheme(), root);
  }

  // ヘッダーのアカウントのメニューのいちばん下に出す「表示」
  function themeMenuBlock() {
    const block = document.createElement("div");
    block.className = "hd-menu-theme";
    block.innerHTML =
      '<div class="hd-menu-title"></div>' +
      '<div class="hd-theme-row"><div class="hd-theme-modes" role="radiogroup">' +
      '<button type="button" role="radio" data-theme-mode="auto"></button>' +
      '<button type="button" role="radio" data-theme-mode="light"></button>' +
      '<button type="button" role="radio" data-theme-mode="dark"></button></div>' +
      '<div class="hd-theme-colors" role="radiogroup" data-theme-colors></div>' +
      '<span class="hd-theme-name" data-theme-name></span></div>';
    block.querySelector(".hd-menu-title").textContent = t("表示");
    block.querySelector(".hd-theme-modes").setAttribute("aria-label", t("表示"));
    block.querySelector(".hd-theme-colors").setAttribute("aria-label", t("テーマカラー"));
    block.querySelector('[data-theme-mode="auto"]').textContent = t("自動");
    block.querySelector('[data-theme-mode="light"]').textContent = t("ライト");
    block.querySelector('[data-theme-mode="dark"]').textContent = t("ダーク");
    bindThemeControls(block);
    return block;
  }

  function setupThemePicker() {
    bindThemeControls(document);
    applyTheme(readTheme());
    // 読み込んだときは色の丸を弾ませない（選び直したときだけ。site.css の html.sk-theme-ready）
    requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.add("sk-theme-ready")));
    // ほかのタブで変えたときも合わせる
    window.addEventListener("storage", (e) => { if (e.key === THEME_KEY) applyTheme(readTheme()); });
    // 「自動」のときは、端末のライト・ダークが変わったらスマホの帯の色も合わせる
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme(readTheme()));
  }
  setupThemePicker();
  // ほかのページのスクリプトから「表示」を変えるときの入口（/brand/brand.js）。set は切り替えのアニメーションつき
  window.SKTheme = {
    get: readTheme,
    set: (patch, button, event) => switchTheme({ ...readTheme(), ...patch }, button, event)
  };

  // ---------- サポートID ----------
  const idEls = document.querySelectorAll("[data-support-id]");
  const copyBtns = document.querySelectorAll("[data-copy-id]");

  function readId() {
    try { return localStorage.getItem(UUID_KEY) || ""; } catch (e) { return ""; }
  }

  function renderId() {
    const id = readId();
    idEls.forEach(el => { el.textContent = id || t("まだ発行されていません（利用規約に同意すると発行されます）"); });
    copyBtns.forEach(btn => { btn.hidden = !id; });
  }

  copyBtns.forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = readId();
      if (!id) return;
      try {
        await navigator.clipboard.writeText(id);
        btn.textContent = t("コピーしました");
      } catch (e) {
        btn.textContent = t("コピーできませんでした");
      }
      setTimeout(() => { btn.textContent = t("コピー"); }, 1800);
    });
  });

  if (idEls.length) {
    renderId();
    document.addEventListener("skhub:ready", renderId);
  }

  // ---------- 利用規約ページ ----------
  // 本文は /policies/docs/*.txt（Y-FILTER. の個別規約は拡張機能のリポジトリから systems/sync-console.mjs でコピーされる）
  // 訳文は /policies/docs/<名前>.<言語>.txt（参考訳。正文は日本語）。Y-FILTER. の規約はまだ訳していないので日本語で出す
  const viewer = document.querySelector("[data-policy-viewer]");
  if (viewer) {
    const DOCS = {
      "sk-terms": "sk-terms",
      "sk-privacy": "sk-privacy",
      "sk-hub-account": "sk-hub-account",
      "y-filter": "y-filter",
      "sk-hub-systems": "sk-hub-systems",
      "newtab": "newtab"
    };
    // 訳文がある規約（policies/docs/<名前>.<言語>.txt）。Y-FILTER. と Newtab の規約は日本語だけ
    const TRANSLATED = ["sk-terms", "sk-privacy", "sk-hub-account", "sk-hub-systems"];
    const fileOf = (id) => (I18N.lang !== "ja" && TRANSLATED.includes(id) ? `${DOCS[id]}.${I18N.lang}.txt` : `${DOCS[id]}.txt`);
    // 以前のページ内リンク
    const ALIASES = { terms: "sk-terms", privacy: "sk-privacy", products: "y-filter" };
    const links = document.querySelectorAll("[data-policy-link]");
    const layout = document.getElementById("policy-docs");
    let current = null;

    // URL をリンクにした段落を作る（本文は textContent で入れる）
    function paragraph(text, className) {
      const p = document.createElement("p");
      if (className) p.className = className;
      text.split(/(https?:\/\/[^\s）)」、。]+)/).forEach((part, i) => {
        if (i % 2 === 1) {
          const a = document.createElement("a");
          a.href = part;
          a.textContent = part;
          if (!part.startsWith(location.origin)) { a.target = "_blank"; a.rel = "noopener"; }
          p.appendChild(a);
        } else if (part) {
          p.appendChild(document.createTextNode(part));
        }
      });
      return p;
    }

    function render(text, file, id) {
      const nodes = [];
      let titled = false;
      if (I18N.lang !== "ja") {
        // 訳文は参考。まだ訳していない規約は日本語のまま出す
        const note = document.createElement("p");
        note.className = "doc-lang-note";
        note.textContent = TRANSLATED.includes(id)
          ? t("この訳文は参考です。内容に違いがある場合は、日本語版が正式なものになります。")
          : t("この規約は、まだ日本語でのみ提供しています。");
        nodes.push(note);
      }
      text.split(/\r?\n/).forEach(raw => {
        const line = raw.trim();
        if (!line) return;
        if (!titled) {
          const h = document.createElement("h2");
          h.className = "doc-title";
          h.textContent = line;
          nodes.push(h);
          titled = true;
        } else if (/^(制定日|Established|制定日期|제정일)/.test(line)) {
          nodes.push(paragraph(line, "meta"));
        } else if (/^(第[一二三四五六七八九十]+[条條]|附則|附则|Article \d+|Supplementary Provisions|제\d+조|부칙)/.test(line)) {
          const h = document.createElement("h3");
          h.textContent = line;
          nodes.push(h);
        } else if (/^\([a-z]\)/.test(line)) {
          nodes.push(paragraph(line, "sub"));
        } else {
          nodes.push(paragraph(line));
        }
      });
      const raw = document.createElement("p");
      raw.className = "raw-link";
      const a = document.createElement("a");
      a.href = `/policies/docs/${file}`;
      a.textContent = t("テキストファイルで見る");
      raw.appendChild(a);
      nodes.push(raw);
      viewer.replaceChildren(...nodes);
    }

    async function show(id, scroll) {
      if (current === id) return;
      current = id;
      links.forEach(l => l.classList.toggle("active", l.dataset.policyLink === id));
      viewer.setAttribute("aria-busy", "true");
      try {
        const res = await fetch(`/policies/docs/${fileOf(id)}`, { cache: "no-cache" });
        if (!res.ok) throw new Error(String(res.status));
        render(await res.text(), fileOf(id), id);
      } catch (e) {
        viewer.replaceChildren(paragraph(t("規約を読み込めませんでした。時間をおいて再度お試しください。")));
        current = null;
      } finally {
        viewer.removeAttribute("aria-busy");
      }
      if (scroll && layout) layout.scrollIntoView({ block: "start" });
    }

    function route(scroll) {
      const hash = decodeURIComponent(location.hash.slice(1));
      const id = ALIASES[hash] || hash;
      if (DOCS[id]) show(id, scroll);
      else if (!current) show("sk-terms", false);
    }

    window.addEventListener("hashchange", () => route(true));
    route(!!location.hash);
  }

  // ---------- アップデート情報（/updates/updates.json） ----------
  // <ol data-updates data-limit="3"> … 新しい順に表示する（data-limit がなければすべて）
  const updateLists = document.querySelectorAll("[data-updates]");
  if (updateLists.length) {
    const CATEGORY_CLASS = { "SK": "cat-sk", "Y-FILTER.": "cat-yf", "SK Hub Systems": "cat-hub", "MALU": "cat-malu", "Nagi": "cat-nagi", "Lab": "cat-lab" };
    const formatDate = (s) => I18N.date(s);
    // 訳は各項目の i18n: { "en": { title, body, label } }（なければ日本語）
    const localize = (it) => {
      const tr = (it.i18n && it.i18n[I18N.lang]) || {};
      return {
        ...it,
        title: tr.title || it.title,
        body: tr.body || it.body,
        link: it.link ? { href: lp(it.link.href), label: tr.label || it.link.label } : null
      };
    };
    const renderUpdates = (list, items) => {
      const limit = Number(list.dataset.limit || 0);
      const filter = list.dataset.category || "";
      const shown = items.filter((it) => !filter || it.category === filter).slice(0, limit || undefined);
      list.replaceChildren(...shown.map((it) => {
        const li = document.createElement("li");
        const time = document.createElement("time");
        time.dateTime = it.date;
        time.textContent = formatDate(it.date);
        const body = document.createElement("div");
        const cat = document.createElement("span");
        cat.className = `update-cat ${CATEGORY_CLASS[it.category] || ""}`;
        cat.textContent = it.category;
        const title = document.createElement("strong");
        title.textContent = it.title;
        const text = document.createElement("p");
        text.textContent = it.body;
        body.append(cat, title, text);
        if (it.link) {
          const a = document.createElement("a");
          a.className = "update-link";
          a.href = it.link.href;
          a.textContent = it.link.label;
          body.appendChild(a);
        }
        li.append(time, body);
        return li;
      }));
      if (!shown.length) {
        const li = document.createElement("li");
        li.className = "update-empty";
        li.textContent = t("このカテゴリのアップデートはまだありません。");
        list.replaceChildren(li);
      }
    };
    fetch("/updates/updates.json", { cache: "no-cache" })
      .then((res) => res.json())
      .then((data) => {
        const hiddenCategories = window.SK_HIDDEN_CATEGORIES || [];
        const items = (data.items || []).filter((it) => !hiddenCategories.includes(it.category)).map(localize).sort((a, b) => b.date.localeCompare(a.date));
        updateLists.forEach((list) => renderUpdates(list, items));
        // カテゴリで絞り込むボタン（アップデートのページ）
        document.querySelectorAll("[data-updates-filter]").forEach((btn) => {
          btn.addEventListener("click", () => {
            document.querySelectorAll("[data-updates-filter]").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
            updateLists.forEach((list) => { list.dataset.category = btn.dataset.updatesFilter; renderUpdates(list, items); });
          });
        });
      })
      .catch(() => {
        updateLists.forEach((list) => {
          const li = document.createElement("li");
          li.className = "update-empty";
          li.textContent = t("アップデート情報を読み込めませんでした。");
          list.replaceChildren(li);
        });
      });
  }

  // ---------- 最新のお知らせ（トップの帯） ----------
  // お知らせはサポートの記事（type: "news"。読み込みは support/articles.js）。いちばん新しいものを <a data-news-latest> に入れる
  const newsLatest = document.querySelector("[data-news-latest]");
  if (newsLatest && window.SKArticles) {
    window.SKArticles.load()
      .then((data) => {
        const latest = (data.articles || []).filter((a) => a.type === "news").sort((a, b) => b.date.localeCompare(a.date))[0];
        if (!latest) return;
        const text = newsLatest.querySelector("[data-news-latest-text]");
        if (text) text.textContent = latest.title;
        newsLatest.href = lp(`https://support.sk-hub.jp/?a=${encodeURIComponent(latest.id)}`);
        newsLatest.classList.toggle("is-important", !!latest.important);
        newsLatest.hidden = false;
      })
      .catch(() => { /* 帯は出さない */ });
  }

  // ---------- トップのアニメーション ----------
  // 最初の出てくる動きは CSS だけ。ここではスクロールで出てくる動きと、マウスに合わせて少し動くのをつける
  const hero = document.querySelector(".hero");
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (hero && !reduceMotion) {
    const targets = [...document.querySelectorAll(
      "main > .section .section-head, #products .product-card, #products .lab-card, .home-updates-list, .home-updates-side .link-tile, .about-teaser, main > .section .grid-4 .link-tile"
    )];
    if ("IntersectionObserver" in window) {
      // 同じ親の中で並んでいるものは、少しずつずらして出す
      const order = new Map();
      targets.forEach((el) => {
        const i = order.get(el.parentElement) || 0;
        order.set(el.parentElement, i + 1);
        el.style.setProperty("--d", `${Math.min(i, 4) * 90}ms`);
        el.classList.add("reveal");
      });
      const io = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const el = entry.target;
          io.unobserve(el);
          el.classList.add("is-in");
          // 出終わったら外して、ホバーなどの動きを元に戻す
          setTimeout(() => { el.classList.remove("reveal", "is-in"); el.style.removeProperty("--d"); }, 1800);
        });
      }, { rootMargin: "0px 0px -8% 0px", threshold: 0.12 });
      targets.forEach((el) => io.observe(el));
    }

    const visual = hero.querySelector(".hero-visual");
    if (visual && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
      let frame = 0;
      hero.addEventListener("pointermove", (e) => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          const r = hero.getBoundingClientRect();
          visual.classList.add("is-tracking");
          visual.style.setProperty("--px", (((e.clientX - r.left) / r.width) * 2 - 1).toFixed(3));
          visual.style.setProperty("--py", (((e.clientY - r.top) / r.height) * 2 - 1).toFixed(3));
        });
      });
      hero.addEventListener("pointerleave", () => {
        visual.style.setProperty("--px", "0");
        visual.style.setProperty("--py", "0");
      });
    }
  }

  // お正月（2027-01-01 00:00 〜 2027-01-03 23:59 JST）のあいさつの帯と、トップの新年のあいさつ（assets/newyear.js・newyear.css）
  //   期間の外・?newyear=0 のときは、何も読み込まず、何も出さない（assets/newyear.js が時刻で決める）
  import("/assets/newyear.js").catch(function () { /* 読めなければ出さない */ });

  // ログイン引き継ぎ（account.sk-hub.jp）: Firebase を読み込まないページでも、ヘッダーのログイン表示を account のログイン・ログアウトにそろえる
  //   （assets/hub/sso-client.js。SSO_ENABLED が false、または SSO_RP_ORIGINS にないサイト（sk-hub.jp・yeorm・obang 以外）では何もしない）
  import("/assets/hub/sso-client.js").then(function (m) { m.ssoHeaderWatch(); }).catch(function () { /* 読めなければ今までどおり */ });
})();
