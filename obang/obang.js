// OBANG（obang.sk-hub.jp）のヘッダーのメニュー。ヘッダー・言語・アカウントのメニューは sk-hub.jp と同じ /assets/site.js が動かす。
// このファイルは site.js より先に読み込む（window.SK_HEADER でメニューを OBANG 向けにするため。support/support.js と同じしくみ）。
(function () {
  "use strict";
  const MAIN = "https://sk-hub.jp";
  const Y = location.hostname === "obang.sk-hub.jp" ? "/" : "/obang/";

  window.SK_HEADER = {
    // 検索のパネル（site.js の searchPanel が読む）。OBANG にはまだ記事がないので、行き先は SK Hub のサポート検索。キーワードの粒は OBANG のページ
    search: {
      url: "https://support.sk-hub.jp/",
      recentKey: "obang_recent_search",
      logoText: "OBANG",
      logoHref: Y,
      placeholder: "探したいことば（例: ブランド、グループ）",
      keywords: ["ブランド", "グループ", "yeorm", "プロダクト", "アカウント"]
    },
    menus: {
      idea: {
        title: "考え方",
        groups: [
          { title: "考え方", href: Y + "#idea", items: [["色は、少しだけ", Y + "#idea"], ["長く使えるものを", Y + "#idea"], ["手ざわりを、大切に", Y + "#idea"]] },
          { title: "obang について", href: Y + "#about", items: [["obang とは", Y + "#about"], ["名前のこと（오방）", Y + "#about"], ["ブランドのきまり", Y + "brand/"]] }
        ],
        cards: [{ label: "知らせを受け取る", href: Y + "#join", icon: "bell" }]
      },
      news: {
        title: "お知らせ",
        groups: [
          { title: "お知らせ", href: Y + "#news", items: [["最近のこと", Y + "#news"]] },
          { title: "SK Hub", href: MAIN + "/newsroom/", items: [["Newsroom（SK Hub）", MAIN + "/newsroom/"], ["システム稼働状況", "https://status.sk-hub.jp/"]] }
        ]
      },
      support: {
        title: "サポートと情報",
        groups: [
          { title: "お問い合わせ", href: "https://support.sk-hub.jp/contact/", items: [["お問い合わせフォーム", "https://support.sk-hub.jp/contact/"], ["サポート記事（SK Hub）", "https://support.sk-hub.jp/"]] },
          { title: "規約と方針", href: MAIN + "/policies/", items: [["利用規約とプライバシーポリシー", MAIN + "/policies/"]] }
        ],
        cards: [{ label: "システム稼働状況", href: "https://status.sk-hub.jp/", icon: "pulse" }]
      }
    },
    // スマホのメニュー（左の列の大項目とその中身）。アイコンは site.js の M_ICON のキー
    mobile: [
      { id: "about", label: "考え方", icon: "about", groups: [{ title: "OBANG", items: [{ label: "考え方", href: Y + "#idea" }, { label: "obang とは", href: Y + "#about" }] }] },
      { id: "news", label: "お知らせ", icon: "news", groups: [{ title: "お知らせ", items: [{ label: "最近のこと", href: Y + "#news" }, { label: "知らせを受け取る", href: Y + "#join" }] }] },
      { id: "brand", label: "SK Hub", icon: "about", groups: [{ title: "obang のブランド", items: [{ label: "ブランドのきまり", href: Y + "brand/" }, { label: "An SK Hub brand（SK Hub のホーム）", href: MAIN + "/" }] }] },
      { id: "contact", label: "お問い合わせ", icon: "contact", groups: [{ title: "お問い合わせ", items: [{ label: "お問い合わせフォーム", href: "https://support.sk-hub.jp/contact/" }] }] },
      { id: "policies", label: "規約と方針", icon: "policies", groups: [{ title: "規約", items: [{ label: "利用規約とプライバシーポリシー", href: MAIN + "/policies/" }] }] }
    ],
    mobileFooter: {
      copy: "© 2026 SK",
      links: [["SK Hub", MAIN + "/"], ["利用規約とプライバシーポリシー", MAIN + "/policies/"], ["お問い合わせ", "https://support.sk-hub.jp/contact/"], ["言語", MAIN + "/lang/", "lang"]]
    }
  };
})();
