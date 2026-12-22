// 監視する対象の一覧。
// 現行 https://status.sk-hub.jp/ の /api/status と同じ 4 グループ・16 項目を引き継ぐ。
// url は Worker が確認するアドレス、link はページに出す「開く」の行き先。
// okStatus は「応答があれば正常」とみなす HTTP ステータス（省略時は 200〜399）。
// nameEn / descEn / linkLabelEn は英語表示（?setlang=en）のときの文言。

export const SLOW_MS = 2500;
export const TIMEOUT_MS = 8000;

export const GROUPS = [
  {
    name: "サイト", nameEn: "Site",
    items: [
      {
        id: "site", name: "ウェブサイト", nameEn: "Website",
        desc: "sk-hub.jp（GitHub Pages）", descEn: "sk-hub.jp (GitHub Pages)",
        url: "https://sk-hub.jp/", link: "https://sk-hub.jp/",
        linkLabel: "sk-hub.jp を開く", linkLabelEn: "Open sk-hub.jp"
      },
      {
        id: "old", name: "古いアドレス", nameEn: "Old address",
        desc: "sy9-k.github.io（データの引っ越し専用）", descEn: "sy9-k.github.io (data migration only)",
        url: "https://sy9-k.github.io/", link: "https://sy9-k.github.io/",
        linkLabel: "sy9-k.github.io を開く", linkLabelEn: "Open sy9-k.github.io"
      }
    ]
  },
  {
    name: "アプリ", nameEn: "Apps",
    items: [
      {
        id: "malu", name: "MALU", nameEn: "MALU",
        desc: "辞書検索アプリ", descEn: "Dictionary search app",
        url: "https://sk-hub.jp/dictionary/", link: "https://sk-hub.jp/dictionary/",
        linkLabel: "MALU を開く", linkLabelEn: "Open MALU"
      },
      {
        id: "nagi", name: "Nagi", nameEn: "Nagi",
        desc: "集中タイマー", descEn: "Focus timer",
        url: "https://sk-hub.jp/nagi/", link: "https://sk-hub.jp/nagi/",
        linkLabel: "Nagi を開く", linkLabelEn: "Open Nagi"
      },
      {
        id: "toolbox", name: "SK's Toolbox", nameEn: "SK's Toolbox",
        desc: "Clock・Calc・Memo・Todo・時間割など", descEn: "Clock, Calc, Memo, Todo, Timetable and more",
        url: "https://sk-hub.jp/toolbox/", link: "https://sk-hub.jp/toolbox/",
        linkLabel: "SK's Toolbox を開く", linkLabelEn: "Open SK's Toolbox"
      },
      {
        id: "lab", name: "SK's Lab", nameEn: "SK's Lab",
        desc: "QR Drop・スマートダッシュボード", descEn: "QR Drop, Smart Dashboard",
        url: "https://sk-hub.jp/lab/", link: "https://sk-hub.jp/lab/",
        linkLabel: "SK's Lab を開く", linkLabelEn: "Open SK's Lab"
      },
      {
        id: "view", name: "SK Share", nameEn: "SK Share",
        desc: "パスワードで見る動画・文書", descEn: "Videos and documents protected by password",
        url: "https://sk-hub.jp/view/", link: "https://sk-hub.jp/view/",
        linkLabel: "SK Share を開く", linkLabelEn: "Open SK Share"
      },
      {
        id: "console", name: "管理コンソール", nameEn: "Admin console",
        desc: "Y-FILTER. の遠隔管理（Web）", descEn: "Remote management for Y-FILTER. (web)",
        url: "https://sk-hub.jp/y-filter/", link: "https://sk-hub.jp/y-filter/",
        linkLabel: "管理コンソールを開く", linkLabelEn: "Open Admin console"
      }
    ]
  },
  {
    name: "SK Hub Systems", nameEn: "SK Hub Systems",
    items: [
      {
        id: "database", name: "データベース", nameEn: "Database",
        desc: "Google Firebase（Cloud Firestore・東京リージョン）", descEn: "Google Firebase (Cloud Firestore, Tokyo region)",
        // 認証なしでは 401 が返る（API が応答していれば正常）
        url: "https://firestore.googleapis.com/v1/projects/y-filter-systems/databases/(default)",
        okStatus: [200, 401, 403],
        link: "https://sk-hub.jp/sk-hub-systems/",
        linkLabel: "SK Hub Systems を見る", linkLabelEn: "See SK Hub Systems"
      },
      {
        id: "blocklist", name: "ブロックリストの配信", nameEn: "Blocklist delivery",
        desc: "Y-FILTER. が約 30 分ごとに取得", descEn: "Fetched by Y-FILTER. about every 30 minutes",
        // 誰でも読める公開ドキュメント（config/categories）。版番号を note に出す
        url: "https://firestore.googleapis.com/v1/projects/y-filter-systems/databases/(default)/documents/config/categories?key=AIzaSyB4gqzPEPyP0NrEJw33-OTAxUrF48MmiuI",
        link: "https://sk-hub.jp/sk-hub-systems/",
        linkLabel: "SK Hub Systems を見る", linkLabelEn: "See SK Hub Systems"
      },
      {
        id: "accesscheck", name: "アクセスチェック", nameEn: "Access check",
        desc: "サイトと各アプリの利用規約の同意とアクセス制限", descEn: "Terms consent and access control for the site and apps",
        url: "https://sk-hub.jp/frameworks/check.js",
        link: "https://sk-hub.jp/sk-hub-systems/",
        linkLabel: "SK Hub Systems を見る", linkLabelEn: "See SK Hub Systems"
      },
      {
        id: "login", name: "アカウントのログイン", nameEn: "Account sign-in",
        desc: "SK Hub Systems アカウント（Firebase Authentication）", descEn: "SK Hub Systems account (Firebase Authentication)",
        url: "https://account.sk-hub.jp/", link: "https://account.sk-hub.jp/",
        linkLabel: "SK Hub Account を開く", linkLabelEn: "Open SK Hub Account"
      },
      {
        id: "articles", name: "お知らせ・サポート記事の配信", nameEn: "News and support articles",
        desc: "サポートページのお知らせと記事", descEn: "News and articles on the support site",
        url: "https://support.sk-hub.jp/articles.json",
        link: "https://support.sk-hub.jp/",
        linkLabel: "サポートを開く", linkLabelEn: "Open Support"
      },
      {
        id: "contact", name: "お問い合わせ", nameEn: "Contact",
        desc: "お問い合わせフォームの受け付け", descEn: "Contact form intake",
        url: "https://support.sk-hub.jp/contact/", link: "https://support.sk-hub.jp/contact/",
        linkLabel: "お問い合わせを開く", linkLabelEn: "Open Contact"
      }
    ]
  },
  {
    name: "外部サービス", nameEn: "External services",
    items: [
      {
        id: "line", name: "LINE ミニアプリ", nameEn: "LINE mini app",
        desc: "LINE の中で使う SK's Toolbox（LIFF）", descEn: "SK's Toolbox inside LINE (LIFF)",
        url: "https://liff.line.me/2012009401-6XZgXLIL", link: "https://sk-hub.jp/line/",
        linkLabel: "LINE ミニアプリを見る", linkLabelEn: "See the LINE mini app"
      },
      {
        id: "newtab", name: "Newtab（Search3958）", nameEn: "Newtab (Search3958)",
        desc: "Newtab in Y-FILTER. で表示する新しいタブページ", descEn: "The new tab page shown in Newtab in Y-FILTER.",
        url: "https://search3958.github.io/newtab/", link: "https://search3958.github.io/newtab/",
        linkLabel: "Newtab を開く", linkLabelEn: "Open Newtab"
      }
    ]
  }
];

export const TARGETS = GROUPS.flatMap((g) => g.items);
