// 監視する対象の一覧。
// 現行 https://status.sk-hub.jp/ の /api/status と同じ 4 グループ・16 項目を引き継ぐ。
// url は Worker が確認するアドレス、link はページに出す「開く」の行き先。
// okStatus は「応答があれば正常」とみなす HTTP ステータス（省略時は 200〜399）。

export const SLOW_MS = 2500;
export const TIMEOUT_MS = 8000;

export const GROUPS = [
  {
    name: "サイト",
    items: [
      {
        id: "site", name: "ウェブサイト", desc: "sk-hub.jp（GitHub Pages）",
        url: "https://sk-hub.jp/", link: "https://sk-hub.jp/", linkLabel: "sk-hub.jp を開く"
      },
      {
        id: "old", name: "古いアドレス", desc: "sy9-k.github.io（データの引っ越し専用）",
        url: "https://sy9-k.github.io/", link: "https://sy9-k.github.io/", linkLabel: "sy9-k.github.io を開く"
      }
    ]
  },
  {
    name: "アプリ",
    items: [
      {
        id: "malu", name: "MALU", desc: "辞書検索アプリ",
        url: "https://sk-hub.jp/dictionary/", link: "https://sk-hub.jp/dictionary/", linkLabel: "MALU を開く"
      },
      {
        id: "nagi", name: "Nagi", desc: "集中タイマー",
        url: "https://sk-hub.jp/nagi/", link: "https://sk-hub.jp/nagi/", linkLabel: "Nagi を開く"
      },
      {
        id: "toolbox", name: "SK's Toolbox", desc: "Clock・Calc・Memo・Todo・時間割など",
        url: "https://sk-hub.jp/toolbox/", link: "https://sk-hub.jp/toolbox/", linkLabel: "SK's Toolbox を開く"
      },
      {
        id: "lab", name: "SK's Lab", desc: "QR Drop・スマートダッシュボード",
        url: "https://sk-hub.jp/lab/", link: "https://sk-hub.jp/lab/", linkLabel: "SK's Lab を開く"
      },
      {
        id: "view", name: "SK Share", desc: "パスワードで見る動画・文書",
        url: "https://sk-hub.jp/view/", link: "https://sk-hub.jp/view/", linkLabel: "SK Share を開く"
      },
      {
        id: "console", name: "管理コンソール", desc: "Y-FILTER. の遠隔管理（Web）",
        url: "https://sk-hub.jp/y-filter/", link: "https://sk-hub.jp/y-filter/", linkLabel: "管理コンソールを開く"
      }
    ]
  },
  {
    name: "SK Hub Systems",
    items: [
      {
        id: "database", name: "データベース", desc: "Google Firebase（Cloud Firestore・東京リージョン）",
        // 認証なしでは 401 が返る（API が応答していれば正常）
        url: "https://firestore.googleapis.com/v1/projects/y-filter-systems/databases/(default)",
        okStatus: [200, 401, 403],
        link: "https://sk-hub.jp/sk-hub-systems/", linkLabel: "SK Hub Systems を見る"
      },
      {
        id: "blocklist", name: "ブロックリストの配信", desc: "Y-FILTER. が約 30 分ごとに取得",
        // 誰でも読める公開ドキュメント（config/categories）。版番号を note に出す
        url: "https://firestore.googleapis.com/v1/projects/y-filter-systems/databases/(default)/documents/config/categories?key=AIzaSyB4gqzPEPyP0NrEJw33-OTAxUrF48MmiuI",
        link: "https://sk-hub.jp/sk-hub-systems/", linkLabel: "SK Hub Systems を見る"
      },
      {
        id: "accesscheck", name: "アクセスチェック", desc: "サイトと各アプリの利用規約の同意とアクセス制限",
        url: "https://sk-hub.jp/frameworks/check.js",
        link: "https://sk-hub.jp/sk-hub-systems/", linkLabel: "SK Hub Systems を見る"
      },
      {
        id: "login", name: "アカウントのログイン", desc: "SK Hub Systems アカウント（Firebase Authentication）",
        url: "https://account.sk-hub.jp/", link: "https://account.sk-hub.jp/", linkLabel: "SK Hub Account を開く"
      },
      {
        id: "articles", name: "お知らせ・サポート記事の配信", desc: "サポートページのお知らせと記事",
        url: "https://support.sk-hub.jp/articles.json",
        link: "https://support.sk-hub.jp/", linkLabel: "サポートを開く"
      },
      {
        id: "contact", name: "お問い合わせ", desc: "お問い合わせフォームの受け付け",
        url: "https://support.sk-hub.jp/contact/", link: "https://support.sk-hub.jp/contact/", linkLabel: "お問い合わせを開く"
      }
    ]
  },
  {
    name: "外部サービス",
    items: [
      {
        id: "line", name: "LINE ミニアプリ", desc: "LINE の中で使う SK's Toolbox（LIFF）",
        url: "https://liff.line.me/2012009401-6XZgXLIL", link: "https://sk-hub.jp/line/", linkLabel: "LINE ミニアプリを見る"
      },
      {
        id: "newtab", name: "Newtab（Search3958）", desc: "Newtab in Y-FILTER. で表示する新しいタブページ",
        url: "https://search3958.github.io/newtab/", link: "https://search3958.github.io/newtab/", linkLabel: "Newtab を開く"
      }
    ]
  }
];

export const TARGETS = GROUPS.flatMap((g) => g.items);
