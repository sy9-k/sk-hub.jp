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
  if (accountLink && isPwa) accountLink.setAttribute("href", "/login/");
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
      title: t("SK Hub アカウント"),
      profile: accountHint,
      appearance: true,
      items: [
        [t("アカウント"), lp("/account/")],
        [accountUnread ? t("お知らせ（{n}）", { n: accountUnread }) : t("お知らせ"), lp("/account/#notices")],
        [t("プラン（SK+）"), lp("/account/#plan")],
        [t("招待の状況"), lp("/account/invites/")],
        // 接続しているサービスだけ（接続は、サービスを最初に使うときに確かめる）
        ...((accountHint.services || []).includes("yfilter") ? [[t("Y-FILTER. 管理コンソール"), "/y-filter/"]] : []),
        [t("データのダウンロード・削除"), lp("/account/#privacy")],
        [t("ログアウト"), lp("/account/?signout=1")]
      ]
    } : {
      title: t("SK Hub アカウント"),
      appearance: true,
      items: [
        [t("ログイン・アカウントを作成"), lp("/account/")],
        [t("SK Hub アカウントとは"), lp("https://support.sk-hub.jp/?a=account-about")],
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
            [t("早期アクセス（招待制）"), lp("/waiting/")]
          ]
        },
        {
          title: t("SK のプロダクト"), href: lp("/products/"),
          items: [
            ["Y-FILTER.", lp("/products/y-filter/")],
            ["MALU", lp("/products/malu/")],
            ["Nagi", lp("/products/nagi/")],
            ["SK Study", lp("/products/study/")],
            ["SK Hub Office", lp("/products/office/")],
            ["SK's Toolbox", lp("/toolbox/")],
            ["SK's Lab", lp("/lab/")]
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
            ["SK's Brand", lp("/brand/")],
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
  // PC のメニュー（MENUS）はそのまま。スマホでは右の面に、アイコン・ひとこと説明・状態（公開中など）を付けて、
  // 縦に読みやすく並べる（assets/header.css の .hd-mx〜）。URL はすべて、実際にあるページ・アンカーだけ。
  //   sections: [{ title, href（あると見出しがリンク）, plain（説明なしのリンクの列）, chips（小さなボタンを並べる）, items: [...] }]
  //   items: { label, href, desc, icon（画像のパス）, svg（線のアイコン。M_SVG のキー）, tag, tone（live・invite・dev・lab・date） }
  //   cards: [{ label, sub, href, icon（CARD_ICONS のキー） }] / footer: true（いちばん下の補助情報）
  const M_SVG = {
    book: "M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM19 19v2H6",
    user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1-4 4.5-6 8-6s7 2 8 6",
    link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5",
    spark: "M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z",
    lock: "M18 8h-1V6a5 5 0 0 0-10 0v2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2zM9 8V6a3 3 0 0 1 6 0v2",
    home: "M3 11.5 12 4l9 7.5M5.5 10v9.5h13V10",
    bell: "M6 17V11a6 6 0 0 1 12 0v6l1.5 2h-15zM10 21h4",
    pulse: "M3 12h4l3-8 4 16 3-8h4",
    mail: "M3 6h18v12H3zM3 7l9 7 9-7",
    download: "M12 4v11M7 11l5 5 5-5M5 20h14",
    help: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 4 2c-1 .7-1.5 1.2-1.5 2.5M12 17h.01",
    document: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
    lab: "M9 3h6M10 3v6L4.5 18.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3M7 15h10"
  };
  const MOBILE_MENUS = {
    products: {
      lead: t("毎日のネットを、もう少し安心で便利に。毎日使う道具をつくっています。"),
      sections: [
        {
          title: t("アプリ"),
          items: [
            { label: "MALU", href: "/products/malu/", icon: "/dictionary/ico/icon-192.png", tag: t("公開中"), tone: "live", desc: t("国語・英語・韓国語・中国語などの辞書を、ひとつの検索ボックスから。") },
            { label: "Nagi", href: "/products/nagi/", icon: "/nagi/ico/icon-192.png", tag: t("公開中"), tone: "live", desc: t("集中と休憩をくり返して、勉強や作業の時間を記録。") },
            { label: "SK Study", href: "/products/study/", icon: "/study/ico/icon-192.png", tag: t("招待制"), tone: "invite", desc: t("単語カード・4 択・書き取りで、単語を覚える学習アプリ。") },
            { label: "SK's Toolbox", href: "/toolbox/", icon: "/toolbox/icon-192.png", tag: t("公開中"), tone: "live", desc: t("時計・電卓・メモ・Todo・カウントダウンなど、7 つの小さなアプリ。") },
            { label: "SK Hub Office", href: "/products/office/", icon: "/products/office/icon.png", tag: t("開発中"), tone: "dev", desc: t("文書・表・スライドを、ブラウザだけで。Office の形式で書き出せます。") }
          ]
        },
        {
          title: t("拡張機能と基盤"),
          items: [
            { label: "Y-FILTER.", href: "/products/y-filter/", icon: "/y-filter/shared/icon.svg", tag: t("開発中・招待制"), tone: "dev", desc: t("有害なサイトのブロックや利用時間の管理ができるフィルタリング拡張機能。") },
            { label: "SK Hub Systems", href: "/sk-hub-systems/", icon: "/assets/logo.svg", tag: t("提供中"), tone: "live", desc: t("Y-FILTER. の遠隔管理やアクセスチェックを支える、SK が運営するサーバー基盤。") },
            { label: "SK's Lab", href: "/lab/", svg: "lab", tag: t("実験中"), tone: "lab", desc: t("思いついたアイデアを形にする場所。QR Drop やスマートダッシュボードなど。") }
          ]
        },
        {
          title: t("プランと早期アクセス"),
          plain: true,
          items: [
            { label: t("SK+（有料プラン）"), href: "/plus/", desc: t("もっと便利に使える有料のプラン（準備中）。") },
            { label: t("SK Study のプラン"), href: "/plans/study/", desc: t("Free・SK+・For Teachers のプランの案。") },
            { label: t("Y-FILTER. のプラン"), href: "/plans/y-filter/", desc: t("Free・For Professional・For Max のプランの案。") },
            { label: t("早期アクセス（招待制）"), href: "/waiting/", desc: t("SK Study・SK Hub Office は、いまは招待制です。") }
          ]
        },
        {
          title: t("プロダクト一覧・使い方"),
          plain: true,
          items: [
            { label: t("すべてのプロダクト"), href: "/products/", desc: t("アプリ・拡張機能・サーバー基盤・実験中のツール。") },
            { label: t("サポート記事"), href: "https://support.sk-hub.jp/", desc: t("使い方と困ったときの記事。") },
            { label: t("アップデート"), href: "/updates/", desc: t("新しい機能や変更のお知らせ。") },
            { label: t("システム稼働状況"), href: "https://status.sk-hub.jp/", desc: t("いまの稼働状況。") }
          ]
        }
      ],
      cards: [
        { label: t("Y-FILTER. 早期アクセス"), sub: t("開発中・招待制。登録はこちら。"), href: "/waiting/?product=yfilter", icon: "shield" },
        { label: t("SK+ のご案内"), sub: t("いつもの SK を、もう一段上へ。"), href: "/plus/", icon: "spark" }
      ],
      footer: true
    },
    sk: {
      lead: t("高校生の SK が、毎日のネットをもう少し安心で便利にするものをつくっています。"),
      sections: [
        {
          title: t("SK について"),
          items: [
            { label: t("私について"), href: "/about/", svg: "user", desc: t("SK の自己紹介と、これまでにつくったもの。") },
            { label: t("私のGitHub"), href: "https://github.com/sy9-k", svg: "link", desc: t("ソースコードと更新（github.com/sy9-k）。") },
            { label: "Link & Credit", href: "/credits/", svg: "book", desc: t("使わせてもらっているものと、つながりのあるサイト。") },
            { label: "SK's Brand", href: "/brand/", svg: "spark", desc: t("SK のプロダクトに共通するデザインとことばのきまり。") }
          ]
        },
        {
          title: "SK+",
          items: [
            { label: t("SK+（有料プラン）"), href: "/plus/", svg: "spark", tag: t("準備中"), tone: "dev", desc: t("SK のプロダクトをもっと便利に使える有料のプラン。") },
            { label: t("SK Study のプラン"), href: "/plans/study/", svg: "book", desc: t("Free・SK+・For Teachers のプランの案。") },
            { label: t("Y-FILTER. のプラン"), href: "/plans/y-filter/", svg: "book", desc: t("Free・For Professional・For Max のプランの案。") }
          ]
        },
        {
          title: t("お知らせ・プレスリリース"),
          items: [
            { label: "Newsroom", href: "/newsroom/", svg: "document", desc: t("SK Hub のプレスリリース。") },
            { label: t("共同開発組織「Artichoke Development Group」を設立"), href: "/press/artichoke-development-group/", svg: "document", tag: "2026.12.14", tone: "date" },
            { label: t("SK Hub のデザインを、新しいブランドに刷新します"), href: "/press/brand-renewal/", svg: "document", tag: "2026.12.18", tone: "date" },
            { label: t("0F8 アカウントを「SK Hub ID」として統合"), href: "/press/0f8-sk-hub-id/", svg: "document", tag: "2026.12.6", tone: "date" },
            { label: t("アップデート"), href: "/updates/", svg: "spark", desc: t("新しい機能や変更のお知らせ。") }
          ]
        },
        {
          title: t("つながり"),
          plain: true,
          items: [
            { label: t("Sentaro さん（Search3958）との相互提携"), href: "/partner/sentaro/", desc: t("お互いにしていること・共通の約束・同意内容。") },
            { label: "Artichoke Development Group", href: "https://artichoke-d-g.github.io/", desc: t("SK Hub と Sentaro の共同開発組織。") },
            { label: "Search3958", href: "https://search3958.github.io/", desc: t("Sentaro さんのサイト。NewTab や Baram Code など。") }
          ]
        }
      ],
      cards: [
        { label: t("SK+ のご案内"), sub: t("いつもの SK を、もう一段上へ。"), href: "/plus/", icon: "spark" }
      ],
      footer: true
    },
    support: {
      lead: t("困ったときや、ご意見があるときはこちらから。"),
      sections: [
        {
          title: t("サポート記事"),
          items: [
            { label: t("すべての記事"), href: "https://support.sk-hub.jp/", svg: "book", desc: t("SK Hub Support。使い方の記事とお知らせ。") },
            { label: t("アカウント"), href: "https://support.sk-hub.jp/#account", svg: "user", desc: t("ログイン・表示名とアイコン・データの削除。") },
            { label: t("このサイト"), href: "https://support.sk-hub.jp/#site", svg: "home", desc: t("SK のサイトとサポートについて。") },
            { label: t("情報と規約"), href: "https://support.sk-hub.jp/#privacy", svg: "lock", desc: t("プライバシー・規約・サポートID。") }
          ]
        },
        {
          title: t("プロダクトごとの記事"),
          chips: true,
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
          title: t("お知らせ"),
          items: [
            { label: t("すべてのお知らせ"), href: "https://support.sk-hub.jp/?type=news", svg: "bell", desc: t("サービスや規約のお知らせ。") },
            { label: t("アップデート"), href: "/updates/", svg: "spark", desc: t("新しい機能や変更のお知らせ。") },
            { label: "Newsroom", href: "/newsroom/", svg: "document", desc: t("SK Hub のプレスリリース。") }
          ]
        },
        {
          title: t("お問い合わせ"),
          items: [
            { label: t("お問い合わせフォーム"), href: "https://support.sk-hub.jp/contact/", svg: "mail", desc: t("不具合の報告・ご要望。") },
            { label: t("システム稼働状況"), href: "https://status.sk-hub.jp/", svg: "pulse", desc: t("障害やメンテナンスの情報。") },
            { label: t("データの削除（アカウント）"), href: "/account/#privacy", svg: "download", desc: t("アカウントのデータのダウンロードと削除。") }
          ]
        },
        {
          title: t("規約と方針"),
          plain: true,
          items: [
            { label: t("利用規約とプライバシーポリシー"), href: "/policies/", desc: t("SK 利用規約・SK プライバシーポリシーと、個別の規約。") },
            { label: t("SK プライバシーポリシー"), href: "/policies/privacy/", desc: t("SK のサービスでの情報の取り扱い。") },
            { label: t("SK 利用規約"), href: "/policies/docs/sk-terms.txt", desc: t("すべてのサービスに共通で適用される規約。") },
            { label: t("SK Hub Systems アカウント規約"), href: "/policies/docs/sk-hub-account.txt", desc: t("SK Hub アカウントの規約。") },
            { label: t("Y-FILTER. 利用規約およびプライバシーポリシー"), href: "/policies/docs/y-filter.txt", desc: t("ブラウザ拡張機能 Y-FILTER. の規約。") }
          ]
        }
      ],
      cards: [
        { label: t("システム稼働状況"), sub: t("いまの稼働状況を確認。"), href: "https://status.sk-hub.jp/", icon: "pulse" },
        { label: t("お知らせを見る"), sub: t("サービスや規約のお知らせ。"), href: "https://support.sk-hub.jp/?type=news", icon: "bell" }
      ],
      footer: true
    }
  };
  Object.keys(MOBILE_MENUS).forEach(k => { if (MENUS[k]) MENUS[k].mobile = MOBILE_MENUS[k]; });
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
    const SUPPORT_URL = "https://support.sk-hub.jp/";
    const RECENT_KEY = "sk_recent_search";
    const KEYWORDS = ["ログイン", "パスワード", "招待", "SK+", "データの削除", "Y-FILTER."];
    const triggers = Array.from(document.querySelectorAll(".site-header .hd-util a:first-child, .site-header .hd-msearch"));
    if (!triggers.length) return;
    const readRecent = () => { try { const v = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); return Array.isArray(v) ? v.filter(x => typeof x === "string").slice(0, 5) : []; } catch (e) { return []; } };
    const writeRecent = list => { try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 5))); } catch (e) { /* 保存できないときは、残さない */ } };
    const go = q => { const url = new URL(SUPPORT_URL); url.searchParams.set("q", q); location.href = url.href; };
    let panel = null, lastFocus = null;

    function build() {
      panel = document.createElement("div");
      panel.className = "hd-search";
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-modal", "true");
      panel.setAttribute("aria-label", t("検索"));
      panel.hidden = true;
      panel.innerHTML =
        '<div class="hd-search-bar"><a class="hd-search-logo" href="/" aria-label="' + t("ホーム") + '"><img src="/assets/logo.svg" alt="" width="36" height="36"><span>SK Hub</span></a>' +
        '<button class="hd-search-close" type="button" aria-label="' + t("閉じる") + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>' +
        '<div class="hd-search-body"><h2>' + t("検索") + '</h2>' +
        '<form class="hd-search-form" role="search"><input type="search" name="q" autocomplete="off" maxlength="100" aria-label="' + t("検索") + '" placeholder="' + t("記事を検索（例: ログイン、招待）") + '"><button type="submit" aria-label="' + t("検索") + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg></button></form>' +
        '<div class="hd-search-cols"><section><h3>' + t("最近の検索") + '</h3><div class="hd-search-recent"></div></section>' +
        '<section><h3>' + t("トップキーワード") + '</h3><div class="hd-search-chips"></div></section></div></div>';
      document.body.appendChild(panel);
      const input = panel.querySelector("input");
      panel.querySelector(".hd-search-close").addEventListener("click", close);
      panel.querySelector("form").addEventListener("submit", e => {
        e.preventDefault();
        const q = input.value.trim();
        if (!q) { input.focus(); return; }
        writeRecent([q, ...readRecent().filter(x => x !== q)]);
        go(q);
      });
      const chips = panel.querySelector(".hd-search-chips");
      KEYWORDS.forEach(k => {
        const a = document.createElement("a");
        a.className = "hd-search-chip";
        a.textContent = k;
        a.href = SUPPORT_URL + "?q=" + encodeURIComponent(k);
        a.addEventListener("click", () => writeRecent([k, ...readRecent().filter(x => x !== k)]));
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
    mhome.className = "hd-mhome";
    mhome.href = (logo && logo.getAttribute("href")) || "/";
    mhome.setAttribute("aria-label", t("ホーム"));
    mhome.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h13V10"/></svg>';
    const mtools = document.createElement("div");
    mtools.className = "hd-mtools";
    const newsSrc = utilLinks.find(a => a !== langSrc && a !== utilLinks[0]) || null;
    if (newsSrc) {
      const a = document.createElement("a");
      a.className = "hd-mnews";
      a.href = newsSrc.getAttribute("href");
      if (newsSrc.target) { a.target = newsSrc.target; a.rel = newsSrc.rel || "noopener"; }
      a.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 17V11a6 6 0 0 1 12 0v6l1.5 2h-15zM10 21h4"/></svg><span></span>';
      a.querySelector("span").textContent = t("お知らせ");
      mtools.appendChild(a);
    }
    const mlang = document.createElement("a");
    mlang.className = "hd-mlang";
    mlang.setAttribute("data-lang-link", "");
    mlang.href = (langSrc && langSrc.getAttribute("href")) || "/lang/";
    mlang.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z"/></svg><span></span>';
    const LANG_NAMES = { ja: "日本語", en: "English", ko: "한국어", "zh-CN": "简体中文", "zh-TW": "繁體中文" };
    mlang.querySelector("span").textContent = LANG_NAMES[I18N.lang] || "日本語";
    mtools.appendChild(mlang);
    const mclose = document.createElement("button");
    mclose.type = "button";
    mclose.className = "hd-mclose";
    mclose.setAttribute("aria-label", t("閉じる"));
    mclose.innerHTML = '<span></span><span></span>'; // 開くと、2 本線が × に変わる（assets/header.css）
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
        title.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>');
      }
      return title;
    };
    // 右側のカードの絵（線だけ）
    const CARD_ICONS = {
      pulse: "M3 12h4l3-8 4 16 3-8h4",
      book: "M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM19 19v2H6",
      bell: "M6 17V11a6 6 0 0 1 12 0v6l1.5 2h-15zM10 21h4",
      mail: "M3 6h18v12H3zM3 7l9 7 9-7",
      spark: "M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z",
      shield: "M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z",
      download: "M12 4v11M7 11l5 5 5-5M5 20h14",
      user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1-4 4.5-6 8-6s7 2 8 6"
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
      // スマホのメニュー（モバイル表示）は、PC とは別の、少し豊かな並べにする（下の renderMobileMenu）
      //   アカウントは左の列から外した（ヘッダーのアカウントのアイコンから開く）ので、ここには来ない
      if (menu.classList.contains("hd-mobile-mode") && type !== "account") {
        if (renderMobileMenu(data)) return;
      }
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
            a.innerHTML = '<svg class="hd-menu-card-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + (CARD_ICONS[c.icon] || CARD_ICONS.book) + '"/></svg><span></span><svg class="hd-menu-card-go" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
            a.querySelector("span").textContent = c.label;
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
    // data.mobile（MENUS の各項目に入れてある）があるとき、見出し・ひとこと説明・アイコン・状態つきの一覧を出す。
    //   見た目は assets/header.css の .hd-menu.hd-mobile-mode の .hd-mx〜。PC のメニューには使わない
    const SVG_NS = "http://www.w3.org/2000/svg";
    function mSvg(pathD, cls) {
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.7");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
      svg.setAttribute("aria-hidden", "true");
      if (cls) svg.setAttribute("class", cls);
      const p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", pathD);
      svg.appendChild(p);
      return svg;
    }
    function mOpenTab(a, href) {
      const sameTab = /(?:^|[?&])signout=1(?:&|$)/.test(href);
      try {
        if (/^https?:/.test(a.href) && new URL(a.href).origin !== location.origin && !sameTab) { a.target = "_blank"; a.rel = "noopener"; }
      } catch (e) { /* URL にできないときは、そのまま */ }
      return a;
    }
    function mobileRichRow(item) {
      const a = document.createElement("a");
      a.className = "hd-mrow";
      a.href = link(item.href);
      mOpenTab(a, item.href);
      const ico = document.createElement("span");
      ico.className = "hd-mico";
      if (item.icon) {
        const img = document.createElement("img");
        img.src = item.icon;
        img.alt = "";
        img.width = 26;
        img.height = 26;
        img.loading = "lazy";
        img.decoding = "async";
        ico.appendChild(img);
      } else {
        ico.appendChild(mSvg(M_SVG[item.svg] || M_SVG.book));
      }
      const main = document.createElement("span");
      main.className = "hd-mrow-main";
      const top = document.createElement("span");
      top.className = "hd-mrow-top";
      const name = document.createElement("span");
      name.className = "hd-mrow-name";
      name.textContent = item.label;
      top.appendChild(name);
      if (item.tag) {
        const tag = document.createElement("span");
        tag.className = "hd-mrow-tag" + (item.tone ? " is-" + item.tone : "");
        tag.textContent = item.tag;
        top.appendChild(tag);
      }
      main.appendChild(top);
      if (item.desc) {
        const desc = document.createElement("span");
        desc.className = "hd-mrow-desc";
        desc.textContent = item.desc;
        main.appendChild(desc);
      }
      a.append(ico, main);
      return a;
    }
    function mobileLinkRow(item) {
      const a = document.createElement("a");
      a.className = "hd-mlink";
      a.href = link(item.href);
      mOpenTab(a, item.href);
      const text = document.createElement("span");
      text.className = "hd-mlink-t";
      const name = document.createElement("span");
      name.className = "hd-mlink-name";
      name.textContent = item.label;
      text.appendChild(name);
      if (item.desc) {
        const desc = document.createElement("small");
        desc.textContent = item.desc;
        text.appendChild(desc);
      }
      a.append(text, mSvg("m9 6 6 6-6 6", "hd-mlink-go"));
      return a;
    }
    function mobileChip(item) {
      const a = document.createElement("a");
      a.className = "hd-mchip";
      a.href = link(item.href);
      mOpenTab(a, item.href);
      a.textContent = item.label;
      return a;
    }
    function mobileFeatCard(c) {
      const a = document.createElement("a");
      a.className = "hd-mfeat";
      a.href = link(c.href);
      mOpenTab(a, c.href);
      const ico = document.createElement("span");
      ico.className = "hd-mfeat-ico";
      ico.appendChild(mSvg(CARD_ICONS[c.icon] || CARD_ICONS.book));
      const txt = document.createElement("span");
      txt.className = "hd-mfeat-t";
      const b = document.createElement("b");
      b.textContent = c.label;
      txt.appendChild(b);
      if (c.sub) {
        const s = document.createElement("small");
        s.textContent = c.sub;
        txt.appendChild(s);
      }
      a.append(ico, txt, mSvg("m9 6 6 6-6 6", "hd-mfeat-go"));
      return a;
    }
    function mobileFoot(m) {
      const foot = document.createElement("div");
      foot.className = "hd-mfoot";
      // footer: true のときは、SK のサイト共通の補助リンク。サポートのサイトなどは footer: { links: [...] } で渡す
      const links = (m.footer && typeof m.footer === "object" && Array.isArray(m.footer.links)) ? m.footer.links : [
        [t("利用規約とプライバシーポリシー"), lp("/policies/")],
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
      copy.textContent = (m.footer && m.footer.copy) || "© 2026 SK";
      foot.append(nav, copy);
      if (m.footer && m.footer.note) {
        const note = document.createElement("p");
        note.className = "hd-mfoot-note";
        note.textContent = m.footer.note;
        foot.appendChild(note);
      }
      return foot;
    }
    function renderMobileMenu(data) {
      const m = data.mobile;
      if (!m) return false;
      const frag = document.createDocumentFragment();
      const hero = document.createElement("div");
      hero.className = "hd-mhero";
      const title = document.createElement("div");
      title.className = "hd-mhero-title";
      title.textContent = data.title || "";
      hero.appendChild(title);
      if (m.lead) {
        const p = document.createElement("p");
        p.className = "hd-mhero-lead";
        p.textContent = m.lead;
        hero.appendChild(p);
      }
      frag.appendChild(hero);
      (m.sections || []).forEach(sec => {
        const box = document.createElement("section");
        box.className = "hd-msec";
        if (sec.title) {
          let h;
          if (sec.href) {
            h = document.createElement("a");
            h.href = link(sec.href);
            mOpenTab(h, sec.href);
          } else {
            h = document.createElement("h3");
          }
          h.className = "hd-msec-title";
          h.textContent = sec.title;
          box.appendChild(h);
        }
        const items = (sec.items || []).filter(inRegion);
        if (sec.chips) {
          const wrap = document.createElement("div");
          wrap.className = "hd-mchips";
          items.forEach(it => wrap.appendChild(mobileChip(it)));
          box.appendChild(wrap);
        } else if (sec.plain) {
          const ul = document.createElement("ul");
          ul.className = "hd-mlinks";
          items.forEach(it => {
            const li = document.createElement("li");
            li.appendChild(mobileLinkRow(it));
            ul.appendChild(li);
          });
          box.appendChild(ul);
        } else {
          const ul = document.createElement("ul");
          ul.className = "hd-mrows";
          items.forEach(it => {
            const li = document.createElement("li");
            li.appendChild(mobileRichRow(it));
            ul.appendChild(li);
          });
          box.appendChild(ul);
        }
        frag.appendChild(box);
      });
      const cards = (m.cards || []).filter(inRegion);
      if (cards.length) {
        const wrap = document.createElement("div");
        wrap.className = "hd-mcards";
        cards.forEach(c => wrap.appendChild(mobileFeatCard(c)));
        frag.appendChild(wrap);
      }
      if (m.footer) frag.appendChild(mobileFoot(m));
      content.replaceChildren(frag);
      return true;
    }

    // スマホの左の列（大項目）。言語は上の帯にあるので、ここには出さない（大韓航空のモバイルと同じ）
    // アカウントもここには出さない（ヘッダーの右上のアカウントのアイコンから、アカウントのメニュー・ログインへ）
    function renderMobileNav() {
      mnav.replaceChildren();
      navItems.filter(item => !item.hidden && !item.classList.contains("hd-lang") && item.dataset.menu !== "account" && !item.classList.contains("hd-account")).forEach(item => {
        const type = item.dataset.menu;
        const label = item.textContent.trim();
        if (type && MENUS[type]) {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "hd-mnav-item";
          b.dataset.menu = type;
          b.textContent = label;
          b.addEventListener("click", () => selectMobileCategory(type, b));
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
      // 左の列の下の余白に、さりげなくブランド（飾り）
      const brand = document.createElement("div");
      brand.className = "hd-mnav-brand";
      brand.setAttribute("aria-hidden", "true");
      brand.innerHTML = '<img src="/assets/logo.svg" alt="" width="22" height="22"><span>SK Hub</span>';
      mnav.appendChild(brand);
    }

    // 左の列で選んだ大項目を、右の面に出す
    function selectMobileCategory(type, btn, immediate) {
      if (!MENUS[type]) return;
      activeType = type;
      mnav.querySelectorAll(".hd-mnav-item").forEach(el => {
        const on = el === btn;
        el.classList.toggle("is-active", on);
        if (on) el.setAttribute("aria-current", "true"); else el.removeAttribute("aria-current");
      });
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
      if (first) selectMobileCategory(first.dataset.menu, first, true);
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

  // ログイン引き継ぎ（account.sk-hub.jp）: Firebase を読み込まないページでも、ヘッダーのログイン表示を account のログイン・ログアウトにそろえる
  //   （assets/hub/sso-client.js。SSO_ENABLED が false なら何もしない）
  if (location.origin === "https://sk-hub.jp") {
    import("/assets/hub/sso-client.js").then(function (m) { m.ssoHeaderWatch(); }).catch(function () { /* 読めなければ今までどおり */ });
  }
})();
