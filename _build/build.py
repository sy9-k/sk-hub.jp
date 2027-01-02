# サイトのページを作るスクリプト（使い方は _build/README.md）
#   python _build/build.py
# _build/template.html（ヘッダー・フッターの型。もとはトップの index.html）を型にして、_build/pages/*.html の中身を差し込み、各ページの index.html を書き出す。
# 多言語: URL は変えず、ブラウザで選んだ言語に訳す（assets/i18n.js）。ここでは
#   ・ブラウザで使う辞書（assets/i18n/<言語>.js）を _build/i18n/<言語>.json から作る
#   ・ページとスクリプトの中の「辞書にない文」を探して _build/i18n/missing/<言語>.json に書き出す（訳を入れて辞書に足す）
# あわせて sitemap.xml も作り直す。
import datetime, json, pathlib, re, sys

BUILD = pathlib.Path(__file__).resolve().parent
REPO = BUILD.parent
PAGES = BUILD / "pages"
I18N = BUILD / "i18n"
ORIGIN = "https://sk-hub.jp"
sys.path.insert(0, str(BUILD))
from i18n import LANGS, Translator, key_of, load_table, translate  # noqa: E402

index = (BUILD / "template.html").read_text(encoding="utf-8")
head, rest = index.split('  <main id="main">\n', 1)
# トップだけにある hreflang（日本版と韓国版）は型に入れない。ほかのページには assemble で、そのページの分を足す
head = re.sub(r'  <link rel="alternate" hreflang="[^"]*" href="[^"]*">\n', "", head)
home_body, tail = rest.split("  </main>\n", 1)

# (元, 出力先, タイトル, 説明, リダイレクトしない, 検索に載せる)
pages = [
    ("home.html", "index.html", "SK", "高校生の SK が開発している Y-FILTER.・MALU・SK Hub Systems・SK's Lab の紹介とサポート情報。", False, True),
    ("sk-hub-systems.html", "sk-hub-systems/index.html", "SK Hub Systems | SK", "Y-FILTER. の遠隔管理・ブロックリストの配信・アクセスチェックを支える、SK が運営するサーバー基盤「SK Hub Systems」。", True, True),
    # Newsroom（プレスリリースの一覧）と、リリースの本文。公開するまでは検索に載せない（indexable=False）。訳さない（NOT_TRANSLATED）
    ("newsroom.html", "newsroom/index.html", "Newsroom | SK Hub", "SK Hub のプレスリリース。", False, False),
    ("press-new-year-2027.html", "press/new-year-2027/index.html", "新年のご挨拶と、2026年の歩み・2027年の方針について | お知らせ | SK Hub", "SK Hub は、新年のご挨拶とあわせて、2026年の歩みと2027年の方針をまとめました。ブランド刷新・SK Hub ID・Cloudflare 基盤への移行・SK's Support の刷新・Artichoke Development Group の設立を振り返ります。", False, False),
    ("press-sk-hub-id.html", "press/sk-hub-id/index.html", "SK Hub のログインを、ひとつに。新しい認証基盤「SK Hub ID」を提供開始 | お知らせ | SK Hub", "SK Hub は、SK Hub 自身の認証基盤「SK Hub ID」を提供開始しました。ログイン画面を1つに統合し、「SNS・パスキー」と「SK Hub ID」の2つのタブからログインできます。", False, False),
    ("press-0f8-sk-hub-id.html", "press/0f8-sk-hub-id/index.html", "0F8 アカウントを「SK Hub ID」として統合 | 共同リリース | SK Hub・Search3958", "Search3958 の 0F8 アカウントを SK Hub Systems アカウントに統合し、名称を「SK Hub ID」に変更しました。ID とパスワードは、これまでどおりご利用いただけます。", False, False),
    ("press-artichoke-development-group.html", "press/artichoke-development-group/index.html", "共同開発組織「Artichoke Development Group」を設立 | 共同リリース | SK Hub・Sentaro", "SK Hub と Sentaro は、2026年12月14日付で業務提携契約を締結し、共同開発組織「Artichoke Development Group」を設立しました。あわせて、0F8 アカウントと SK Hub Systems アカウントを共通基盤「Artichoke Account（Artichoke ID）」へ統合します。", False, False),
    ("press-group-labels.html", "press/group-labels/index.html", "yeorm と OBANG を、SK Hub Group の「傘下レーベル」に迎えます | お知らせ | SK Hub", "SK Hub は、yeorm と OBANG を、SK Hub Group の傘下レーベルとして迎えます。", False, True),
    ("press-brand-renewal.html", "press/brand-renewal/index.html", "SK Hub のデザインを、新しいブランドに刷新します | お知らせ | SK Hub", "SK Hub は、サイト・サポート・アカウントのデザインを新しいブランドにそろえて、2026年12月19日から段階的に切り替えます。あわせて、アカウントの名前を「SK Hub Account」に改めます。", False, False),
    ("updates.html", "updates/index.html", "アップデート | SK", "SK のサイトとプロダクト（Y-FILTER.・SK Hub Systems・SK's Lab）のアップデート情報。", True, True),
    ("toolbox.html", "toolbox/index.html", "SK's Toolbox", "毎日ちょっと使う、小さなアプリを集めた SK の道具箱。時計とアラームの「Clock」、関数電卓にもなる「Calc」、画像も入るメモ帳「Memo」、リマインダー「Todo」、あと何日を数える「Countdown」、時間割の「Timetable」、回して決める「Roulette」。", False, True),
    # SK Hub Develop（開くのは https://develop.sk-hub.jp/。_workers/develop/ の Worker が中継する）。訳さない（NOT_TRANSLATED）
    ("develop.html", "develop/index.html", "SK Hub Develop", "Conventions and notes for building and maintaining SK's services. A site for developers.", False, False),
    ("develop-docs.html", "develop/docs/index.html", "Document | SK Hub Develop", "SK Material, localization, building pages and subdomain Workers: how SK's sites are built (in Japanese).", False, False),
    ("lab.html", "lab/index.html", "yeorm のプロダクトへ | SK", "SK's Lab は yeorm のプロダクトになりました。", False, True),
    ("domain.html", "domain/index.html", "sk-hub.jp への引っ越しのお知らせ | SK", "SK のサイトとプロダクトのアドレスが、sy9-k.github.io から sk-hub.jp に変わります。変わること・新しくできるようになること・変わらないこと・切り替えのときにしてほしいこと。", True, True),
    ("credits.html", "credits/index.html", "Link & Credit | SK", "SK のサイトとプロダクトで使わせてもらっているもの（RedCheck など）と、つながりのあるサイト。", True, True),
    ("partner-sentaro.html", "partner/sentaro/index.html", "Sentaro（Search3958）との相互提携 | SK", "SK と Sentaro さん（Search3958）の相互提携の内容。お互いにしていること・共通の約束・同意内容の原本。", True, True),
    # 日本と韓国をつなぐ SK Hub の紹介ページ（/korea/）。kr.sk-hub.jp（_workers/kr/）のトップとは別
    ("korea.html", "korea/index.html", "SK Hub Korea | 日本と韓国をつなぐ", "日本語と韓国語を、もっと身近に。MALU（辞書）・SK Study（単語帳）・歌詞のふりがななど、日本と韓国のどちらの人にも使える SK のアプリ。", False, True),
    ("about.html", "about/index.html", "私について | SK", "Y-FILTER. と MALU を開発している SK の自己紹介と、これまでにつくったもの。", False, True),
    ("y-filter.html", "products/y-filter/index.html", "Y-FILTER. | SK", "有害なサイトのブロックや利用時間の管理ができるブラウザ拡張機能「Y-FILTER.」（開発中）。", False, True),
    ("product-toolbox.html", "products/toolbox/index.html", "SK's Toolbox | SK", "毎日ちょっと使う、小さなアプリを集めた SK の道具箱。時計・電卓・メモ・Todo・カウントダウン・時間割・ルーレット。データはこの端末の中だけに保存され、ホーム画面に追加すればオフラインでも使えます。", False, True),
    ("malu.html", "products/malu/index.html", "MALU | SK", "国語・英語・韓国語・中国語などの辞書をひとつの検索ボックスから引ける辞書検索アプリ「MALU」。", False, True),
    ("products.html", "products/index.html", "プロダクト | SK", "SK がつくっているアプリ・ブラウザ拡張機能・サーバー基盤・小さな道具・実験中のツール（MALU・Nagi・Y-FILTER.・SK Hub Systems・SK's Toolbox・SK's Lab）の一覧。", False, True),
    ("group.html", "group/index.html", "SK Hub Group | SK", "SK Hub と、yeorm・OBANG のレーベルの紹介。", False, True),
    ("brands.html", "brand/index.html", "ブランド | SK", "SK Hub のブランドの一覧。Sky Gureum（青）・yeorm（オレンジ）・OBANG（五つの色）。", False, True),
    ("brand.html", "brand/sky-gureum/index.html", "Sky Gureum | SK", "SK のプロダクトに共通するデザインとことばのきまり「Sky Gureum」。大切にしていること・ロゴ・色・文字・形と動き・使う人との約束。", False, True),
    ("material.html", "brand/material/index.html", "SK Material | SK", "MALU・Nagi・SK's Toolbox で使っている部品と配色のきまり「SK Material」。Google の Material Design 3 をもとに、SK の色と文字に合わせて調整したもの。M3 のままのところ・SK で決めたところ・プロダクトごとの配色・出どころとライセンス。", False, True),
    ("nagi.html", "products/nagi/index.html", "Nagi | SK", "集中と休憩をくり返して、勉強や作業の時間を記録する集中タイマー「Nagi」。1 日の目標と連続日数、端末のあいだの同期。", False, True),
    ("office.html", "products/office/index.html", "SK Hub Office | SK", "文書の「Doc」・表計算の「Sheet」・スライドの「Slide」を、ブラウザだけで使える「SK Hub Office」（開発中）。Office の形式での書き出し、端末のあいだの同期。", False, True),
    ("study.html", "products/study/index.html", "SK Study | SK", "単語カード・4 択・書き取りで、英語・韓国語・中国語や自分で作った単語帳を覚える学習アプリ「SK Study」（招待制）。プリントと小テスト・クラス・端末のあいだの同期。", False, True),
    ("plus.html", "plus/index.html", "SK+ | SK", "SK のプロダクトをもっと便利に使えるようにする有料のプラン「SK+」の予告ページ（準備中）。考えていること・無料のまま使えるもの・よくある質問。", False, True),
    ("plans-study.html", "plans/study/index.html", "SK Study のプラン | SK", "SK Study の有料プランの予告ページ（準備中）。Free・SK+・For Teachersで、使えるものの案。", False, True),
    ("plans-yfilter.html", "plans/y-filter/index.html", "Y-FILTER. のプラン | SK", "Y-FILTER. の有料プランの予告ページ（準備中）。Free・For Professional・For Max で、使えるものの案。", False, True),
    ("hub-account.html", "sk-hub-systems/account/index.html", "SK Hub Account | SK", "SK のサービスを、いつもの Google アカウントひとつで。使えるサービス、端末のあいだの同期、保存する情報、データのダウンロードと削除について。", False, True),
    ("account.html", "account/index.html", "SK Hub Account | SK", "SK のサービスを 1 つの Google アカウントで使える「SK Hub Account」。ログイン・アカウントの確認・削除。", True, True),
    # ホーム画面から開いたアプリ（PWA）用のアカウントのページ（/login/）。中身は account.html と同じ
    #   iPhone の PWA では account.sk-hub.jp に移ると Safari のシートが開き、ログインが PWA に戻らないので、同じ sk-hub.jp の中で完結させる
    #   検索には載せない（indexable=False。account/index.html と中身が同じなので、canonical も付けない）
    ("login.html", "login/index.html", "ログイン | SK", "SK のサービスを 1 つの Google アカウントで使える「SK Hub Account」。ログイン・アカウントの確認・削除。", True, False),
    # SK Hub ID（ログインの仕組み）の画面。SK Hub Account と同じ共通ヘッダー・フッター・雲バナー（BRAND_SHELL）に載せる。本番は account.sk-hub.jp/id/（中身は /account/id/）。検索には載せない
    ("id-index.html", "account/id/index.html", "SK Hub ID | SK Hub Account | SK", "SK Hub ID（メールアドレスとパスワードでログインするための仕組み）の画面。SK Hub Account との連携の案内。", True, False),
    ("id-settings.html", "account/id/settings/index.html", "SK Hub ID の設定 | SK Hub Account | SK", "SK Hub ID のメールアドレス・パスワード・パスキー・連携している SK Hub Account・セッション・削除の設定。", True, False),
    ("id-signup.html", "account/id/signup/index.html", "SK Hub ID を新規作成 | SK Hub Account | SK", "メールアドレスとパスワードで SK Hub ID を新規作成し、確認メールのあと SK Hub Account と連携します。", True, False),
    ("id-reset.html", "account/id/reset/index.html", "SK Hub ID のパスワードを再設定 | SK Hub Account | SK", "登録したメールアドレスに、SK Hub ID のパスワード再設定メールを送ります。", True, False),
    # Phase 6 PR 6-14: 確認メールのリンク（/account/id/verify/?token=…）の受け皿画面。新 Auth の POST /auth/email/verify を呼ぶ
    ("id-verify.html", "account/id/verify/index.html", "SK Hub ID のメールアドレスを確認 | SK Hub Account | SK", "SK Hub ID の確認メールのリンクを開いたときの画面。メールアドレスの確認が済むと、SK Hub ID でログインできるようになります。", True, False),
    # SK Hub ID の紹介・案内ページ（/account/id/about/）。「私について」（/about/）と同じ bp- の作り（BRAND_PAGES）。検索に載せる
    ("id-about.html", "account/id/about/index.html", "SK Hub ID とは | SK Hub Account | SK", "SK Hub ID は、メールアドレスとパスワードでログインするための、SK Hub の認証レイヤーです。SK Hub Account との2層の関係、作成・連携・パスワードの再設定・SK Hub ID だけでのアカウント作成の方法をご案内します。", True, True),
    ("privacy.html", "policies/privacy/index.html", "SK プライバシーポリシー | SK", "SK のサービス（サイト・MALU・Nagi・SK's Toolbox・Y-FILTER.・SK Hub Account）での情報の取り扱い。Google アカウントでログインしたときの情報（Google のユーザーデータ）の取り扱いを含みます。", True, True),
    ("policies.html", "policies/index.html", "利用規約・プライバシーポリシー | SK", "SK 利用規約・SK プライバシーポリシーと、SK Hub Account・Y-FILTER. の利用規約。", True, True),
    ("lang.html", "lang/index.html", "Language | SK", "Choose your language / 言語を選択", True, False),
    ("invites.html", "account/invites/index.html", "招待の状況 | SK", "SK Study・SK Office・Y-FILTER. は、いまは招待制です。ログインしているアカウントが招待されているかを確かめて、そのまま開けます。", True, False),
    # Artichoke 連携のテスト画面（/account/artichoke-check/）。SK Hub Account と Artichoke Account がつながっているかを目で見て確かめる。読み取りだけ。検索には載せない（indexable=False）
    ("artichoke-check.html", "account/artichoke-check/index.html", "Artichoke 連携チェック | SK Hub Account | SK", "SK Hub Account と Artichoke Account の連携状態を、この端末と本番の応答から確かめるテスト画面です。", True, False),
    ("waiting.html", "waiting/index.html", "早期アクセス | SK", "SK Study・SK Office・Y-FILTER. は、いまは招待制です。早期アクセスに登録すると、順番がきたときにお知らせします。", True, False),
    # 地域版で、その地域では出さないプロダクトのページに来たときの専用の案内（_workers/kr の Worker が /<地域>/unavailable/?product=<id> へ移す）。検索に載せない
    ("unavailable.html", "unavailable/index.html", "この地域では提供されていません | SK", "お住まいの地域では提供されていない SK のサービスについてのご案内。", True, False),
    ("404.html", "404.html", "ページが見つかりません | SK", "お探しのページは見つかりませんでした。", True, False),
]
# フッターを出さないページ（SK's Toolbox のホーム画面。下にドックがある）
NO_FOOTER = {"toolbox.html"}
# 訳さないページ（開発者だけが使う）
NOT_TRANSLATED = {"artichoke-check.html", "privacy.html", "develop.html", "develop-docs.html", "newsroom.html", "press-new-year-2027.html", "press-sk-hub-id.html", "press-0f8-sk-hub-id.html", "press-artichoke-development-group.html", "press-brand-renewal.html", "press-group-labels.html", "newsroom.html", "press-0f8-sk-hub-id.html", "press-artichoke-development-group.html", "press-brand-renewal.html"}  # お問い合わせの受信箱・記事エディターは、管理画面（admin.sk-hub.jp）に移った

# ---- SK's Brand（作り直し）----------------------------------------------------------------
# このページたちは、新しい見た目（assets/brand/）で出す。ヘッダーはそのまま、フッターは作り直したものに入れ替える。
#   ・ページの中身（_build/pages/*.html）は、新しい見た目の main の中身。main のクラスは BRAND_MAIN_CLASS
#   ・ライトだけ（ダーク・テーマカラーは使わない。assets/brand/lock.js）
#   ・元のページが読んでいた CSS・JS は読まない（BRAND_EXTRA に書いたものだけ読む）
BRAND_PAGES = {
    "home.html", "about.html", "credits.html", "domain.html", "korea.html", "lab.html", "partner-sentaro.html", "plans-study.html", "plans-yfilter.html",
    "plus.html", "products.html", "product-toolbox.html", "malu.html", "nagi.html", "office.html", "study.html", "y-filter.html", "sk-hub-systems.html",
    "hub-account.html", "updates.html", "waiting.html", "privacy.html", "policies.html", "develop.html", "develop-docs.html",
    "404.html", "invites.html", "brands.html", "group.html",
    "newsroom.html", "press-new-year-2027.html", "press-sk-hub-id.html", "press-0f8-sk-hub-id.html", "press-artichoke-development-group.html", "press-brand-renewal.html", "press-group-labels.html",
    "id-about.html", "unavailable.html",
}
# ページの中身は今のまま（動きがあるので）、見た目だけ新しくするページ。ヘッダー・フッター・CSS だけ入れ替える。元の CSS・JS はそのまま読む
BRAND_SHELL = {"account.html": "/account/account-brand.css", "login.html": "/account/account-brand.css", "lang.html": "/lang/lang-brand.css",
               "brand.html": "/brand/brand-shell.css", "material.html": "/brand/material/material-shell.css",
               "id-index.html": "/account/id/id.css", "id-settings.html": "/account/id/id.css", "id-signup.html": "/account/id/id.css", "id-reset.html": "/account/id/id.css", "id-verify.html": "/account/id/id.css",
               "artichoke-check.html": "/account/artichoke-check/artichoke-check.css"}
BRAND_MAIN_CLASS = {"home.html": "bx"}  # ほかは "bp"
# スマホのノッチ・ホームバー（セーフエリア）に合わせて画面いっぱいに描くページ（viewport-fit=cover）。
# トップ・主要ページの 4 枚だけ。共通の header.css・brand.css の env(safe-area-inset-*) は、この設定のページでだけ効く
VIEWPORT_COVER = {"home.html", "products.html", "about.html", "account.html"}
BRAND_TAIL_EXTRA = {"home.html": '  <script src="/assets/brand/home.js" defer></script>\n'}  # トップのお知らせ・アップデート
BRAND_EXTRA = {
    "brands.html": '  <script src="/assets/fonts.js" data-fonts="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600&family=Cormorant+Garamond:wght@500&family=Google+Sans+Flex:wght@500&display=swap"></script>\n  <link rel="stylesheet" href="/brand/brands.css">\n',  # ブランド一覧（ロゴの欄）
    "group.html": '  <script src="/assets/fonts.js" data-fonts="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600&family=Cormorant+Garamond:wght@500&family=Google+Sans+Flex:wght@500&display=swap"></script>\n  <link rel="stylesheet" href="/brand/brands.css">\n',  # ブランド一覧（ロゴの欄）
    "waiting.html": '  <script type="module" src="/waiting/waiting.js"></script>\n',  # 早期アクセスの登録フォーム
    "invites.html": '  <script type="module" src="/account/invites/invites.js"></script>\n',  # 招待の状況を調べる
    "404.html": '  <script src="/assets/nf-secret.js" defer></script>\n',  # 404 のひみつ（5 回タップ・キー・ターミナル）
    # 地域版で出さないプロダクトの案内（/unavailable/。文言は unavailable/unavailable.js が地域と言語に合わせて入れる）
    "unavailable.html": '  <link rel="stylesheet" href="/unavailable/unavailable.css">\n  <script src="/unavailable/unavailable.js" defer></script>\n',
}
BRAND_HEAD = (
    '  <script src="/assets/brand/lock.js"></script>\n'
    '  <script src="/assets/fonts.js" data-fonts="https://fonts.googleapis.com/css2?family=Google+Sans+Flex:wght@300;400;500&family=Noto+Sans+JP:wght@300;400;500&family=Noto+Sans+KR:wght@300;400;500&display=swap"></script>\n'
    '  <link rel="stylesheet" href="/assets/brand/brand.css">\n'
    '  <script src="/assets/brand/acct-menu.js" defer></script>\n'
    '  <script src="/assets/brand/lang-dialog.js" defer></script>\n'
)
BRAND_TAIL_SCRIPT = '  <script src="/assets/brand/pages.js" defer></script>\n'
BRAND_FOOTER = """  <div class="bx"><footer class="bx-foot">
    <div class="bx-wrap">
      <div class="top">
        <div>
          <a class="brand" href="/" aria-label="SK ホーム"><img src="/assets/logo.svg" alt="" width="36" height="36">SK</a>
          <p class="tag">毎日のネットを、<br>もう少し安心で便利に。</p>
        </div>
        <div class="cols">
          <div><h2>プロダクト</h2><ul><li><a href="/products/">すべてのプロダクト</a></li><li data-product="plus"><a href="/plus/">SK+（有料プラン）</a></li><li data-product="y-filter"><a href="/products/y-filter/">Y-FILTER.</a></li><li data-product="malu"><a href="/products/malu/">MALU</a></li><li data-product="nagi"><a href="/products/nagi/">Nagi</a></li><li data-product="toolbox"><a href="/toolbox/">SK's Toolbox</a></li><li data-product="systems"><a href="/sk-hub-systems/">SK Hub Systems</a></li><li data-product="yeorm"><a href="https://yeorm.sk-hub.jp/products/">yeorm</a></li></ul></div>
          <div><h2>困ったとき</h2><ul><li><a href="https://support.sk-hub.jp/">サポート記事</a></li><li><a href="https://support.sk-hub.jp/?type=news">お知らせ</a></li><li><a href="https://support.sk-hub.jp/contact/">お問い合わせ</a></li><li><a href="https://status.sk-hub.jp/">システム稼働状況</a></li></ul></div>
          <div><h2>情報</h2><ul><li><a href="/about/">私について</a></li><li><a href="/updates/">アップデート</a></li><li><a href="/policies/">利用規約とプライバシーポリシー</a></li><li data-analytics-settings hidden><a href="#analytics">アクセス解析の設定</a></li><li><a href="/newsroom/">Newsroom</a></li><li><a href="/brand/">Brands</a></li><li><a href="/credits/">Link &amp; Credit</a></li><li><a href="https://github.com/sy9-k" target="_blank" rel="noopener">私のGitHub</a></li></ul></div>
        </div>
      </div>
      <div class="legal"><span>© 2026 SK</span><span>サーバー基盤: SK Hub Systems</span></div>
    </div>
  </footer>
  <!-- 共同開発組織 Artichoke Development Group のメンバーであることを示す（リンク先は組織のサイト） -->
  <div class="bx-black"><div class="bx-wrap"><a href="https://artichoke-d-g.github.io/" target="_blank" rel="noopener"><img src="/assets/artichoke/member-of-artichoke-dark.svg" alt="A member of Artichoke Development Group" width="288" height="38"></a></div></div></div>
"""

# ログイン画面（account.html）の CSP。インラインのスクリプトを変えたら、sha256 も変える
ACCOUNT_CSP = r'''  <!-- このページで動いてよいスクリプト・通信先を決める（ログイン情報を扱うため）。インラインのスクリプトを変えたら、sha256 も変える（この meta を更新するとき、インラインのスクリプトを変えたら hash も計算し直す）。
       data.sk-hub.jp（sk-hub-data。Phase 5-E で本番切替済み）・auth.sk-hub.jp（sk-hub-auth。Phase 2 の新しい認証基盤）・api.sk-hub.jp（LINE・Kakao・パスキー）・sso.sk-hub.jp・Firebase・Google の通信先を含む。hub-id.sk-hub.jp は SK Hub ID の broker（仮・未デプロイ）。billing.sk-hub.jp は SK+ の申し込み（Stripe Checkout）と支払いの管理。mcp.sk-hub.jp は AI 連携（MCP）のトークン管理（2027-01-02。アカウント画面の「AI 連携（MCP）」）。
       artichoke.sk-hub.jp は Artichoke SK 系列アダプタ（POST /v1/shadow/from-firebase だけ。2026-12-20 の Phase 2 フロント統合）。
       artichoke-account.artichoke-dg.workers.dev は Artichoke 中央（Cookie SSO の /v1/sso/*・/v1/data・ログアウト同期。2026-12-21）。
       form-action に同じ中央 Worker と Artichoke のアカウント画面（https://artichoke-d-g.github.io）を足しているのは、Safari / iOS ITP で Cookie が保存されないときに、Artichoke の接続でトップレベルフォーム版 bootstrap（POST /v1/sso/bootstrap-form）へ移るため（grant は本文にだけ載せる。2026-12-21）。
       Worker は bootstrap 後にアカウント画面へ 302 で戻すので、リダイレクト先も form-action に含める（ブラウザはリダイレクト先も form-action で確かめる）。
       0F8（search3958.github.io・sentaro-0f8-accounts…）は 2026-12-20 に切り離した -->
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'sha256-XiQENkzISdPIsi3vIzMd2VxQfoiyw1NPG0eGLvih6bk=' 'sha256-1UE1g57CofSEd1k3LTcAKE/A34fPMr2WMaGuvPBoNj4=' https://www.gstatic.com https://apis.google.com https://www.googletagmanager.com; connect-src 'self' https://data.sk-hub.jp https://auth.sk-hub.jp https://api.sk-hub.jp https://artichoke.sk-hub.jp https://artichoke-account.artichoke-dg.workers.dev https://sso.sk-hub.jp https://billing.sk-hub.jp https://mcp.sk-hub.jp https://hub-id.sk-hub.jp https://status.sk-hub.jp https://support.sk-hub.jp https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://www.gstatic.com https://www.google-analytics.com https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; frame-src 'self' https://account.sk-hub.jp https://y-filter-systems.firebaseapp.com https://accounts.google.com https://apis.google.com; form-action 'self' https://artichoke-account.artichoke-dg.workers.dev https://artichoke-d-g.github.io; base-uri 'self'; object-src 'none'">
'''
# 中身を使い回すページ（/login/ は、アカウントのページ（account.html）と同じ中身を使う）
PAGE_BODY = {"login.html": "account.html"}
# ページごとに追加する <head> の中身と <body> のクラス
EXTRA = {
    # Newsroom とプレスリリース。リリースの文字（Sentaro のロゴは Google Sans）は fonts.js で読み込む（EU などでは読み込まない）
    "newsroom.html": ('  <link rel="stylesheet" href="/press/press.css">\n  <link rel="stylesheet" href="/newsroom/newsroom.css">\n', "newsroom-page"),
    "press-0f8-sk-hub-id.html": (
        '  <link rel="stylesheet" href="/press/press.css">\n'
        '  <script src="/assets/fonts.js" data-fonts="https://fonts.googleapis.com/css2?family=Google+Sans:wght@500&display=swap"></script>\n',
        "press-page",
    ),
    "press-artichoke-development-group.html": (
        '  <link rel="stylesheet" href="/press/press.css">\n'
        '  <script src="/assets/fonts.js" data-fonts="https://fonts.googleapis.com/css2?family=Google+Sans:wght@500&display=swap"></script>\n',
        "press-page",
    ),
    "press-sk-hub-id.html": (
        '  <link rel="stylesheet" href="/press/press.css">\n',
        "press-page",
    ),
    "press-group-labels.html": (
        '  <link rel="stylesheet" href="/press/press.css">\n',
        "press-page",
    ),
    "press-brand-renewal.html": (
        '  <link rel="stylesheet" href="/press/press.css">\n',
        "press-page",
    ),
    "press-new-year-2027.html": (
        '  <link rel="stylesheet" href="/press/press.css">\n',
        "press-page",
    ),
    "account.html": (ACCOUNT_CSP + '  <script type="module" src="/account/account-page.js"></script>\n', None),
    "login.html": (ACCOUNT_CSP + '  <script type="module" src="/account/account-page.js"></script>\n', None),
    # Artichoke 連携チェック（テスト画面）。CSP はアカウントのページと同じ（artichoke.sk-hub.jp・中央 Worker・Firebase への通信を含む）
    "artichoke-check.html": (ACCOUNT_CSP + '  <script type="module" src="/account/artichoke-check/artichoke-check.js"></script>\n', None),
    # SK Hub ID の 4 画面（index・settings・signup・reset・verify）。CSP はログイン画面と同じ（インラインのスクリプトは template.html のものなので同じ sha256）。動きは /account/id/id-page.js
    "id-index.html": (ACCOUNT_CSP + '  <script type="module" src="/account/id/id-page.js"></script>\n', None),
    "id-settings.html": (ACCOUNT_CSP + '  <script type="module" src="/account/id/id-page.js"></script>\n', None),
    "id-signup.html": (ACCOUNT_CSP + '  <script type="module" src="/account/id/id-page.js"></script>\n', None),
    "id-reset.html": (ACCOUNT_CSP + '  <script type="module" src="/account/id/id-page.js"></script>\n', None),
    "id-verify.html": (ACCOUNT_CSP + '  <script type="module" src="/account/id/id-page.js"></script>\n', None),
    # 言語の画面。どこから開いたか（戻り先の next・LINE の中・アプリとして開いているか）を、画面が出る前に <html> に付ける
    #   data-lang-from="toolbox|malu|nagi|lab" … 戻り先のアプリ（?from= で指定もできる）
    #     Toolbox のときは、Toolbox の言語の画面（/toolbox/lang/。マテリアルデザイン）に移る
    #   data-lang-app … アプリから開いたとき。サイトのヘッダー・フッター・お知らせを隠し、アプリ用の画面にする（/assets/site.css・/lang/lang.js）
    "lang.html": (
        '  <script>(function(){try{var d=document.documentElement,q=new URLSearchParams(location.search),n=q.get("next")||"/",f=q.get("from")||"",'
        'A={toolbox:/^\\/toolbox\\//,malu:/^\\/dictionary\\//,nagi:/^\\/nagi\\//,lab:/^\\/(qr-prj|smart-dash)\\//};'
        'if(!A[f]){f="";for(var k in A)if(A[k].test(n))f=k;}if(f==="toolbox"){location.replace("/toolbox/lang/"+location.search);return;}'
        'var line=!!sessionStorage.getItem("sk_line")||/[?&]line=/.test(n),'
        'pwa=window.matchMedia&&matchMedia("(display-mode: standalone), (display-mode: window-controls-overlay), (display-mode: fullscreen), (display-mode: minimal-ui)").matches||navigator.standalone===true;'
        'if(f)d.setAttribute("data-lang-from",f);if(f||line||pwa)d.setAttribute("data-lang-app","");if(line)d.setAttribute("data-lang-line","");'
        '}catch(e){}})();</script>\n'
        '  <script src="/lang/lang.js" defer></script>\n',
        "lang-page",
    ),
    # 招待の状況（ログイン中のアカウントが、どのプロダクトに招待されているか。/account/invites/invites.js）
    "invites.html": ('  <link rel="stylesheet" href="/waiting/waiting.css">\n  <link rel="stylesheet" href="/account/invites/invites.css">\n  <script type="module" src="/account/invites/invites.js"></script>\n', None),
    # 早期アクセス（招待制の SK Study・SK Office・Y-FILTER.。登録は assets/hub/invite.js）
    "develop.html": ('  <link rel="stylesheet" href="/develop/develop.css">\n', None),
    "develop-docs.html": ('  <link rel="stylesheet" href="/develop/develop.css">\n', None),
    "waiting.html": ('  <link rel="stylesheet" href="/waiting/waiting.css">\n  <script type="module" src="/waiting/waiting.js"></script>\n', None),
    # 隠しコマンド（assets/nf-secret.js）
    "404.html": ('  <script src="/assets/nf-secret.js" defer></script>\n', None),
    # SK Hub Systems の紹介ページ（スクロールで見せる。/sk-hub-systems/hub.js）
    "sk-hub-systems.html": (
        '  <script src="/assets/fonts.js" data-fonts="https://fonts.googleapis.com/css2?family=M+PLUS+1+Code:wght@700&display=swap"></script>\n'
        '  <script src="/sk-hub-systems/hub.js" defer></script>\n',
        "hx-page",
    ),
    "hub-account.html": ('  <script src="/sk-hub-systems/hub.js" defer></script>\n', "hx-page"),
    "brand.html": (
        '  <script src="/assets/fonts.js" data-fonts="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;700&family=M+PLUS+1:wght@400;700;800&family=M+PLUS+1+Code:wght@400;500;700&display=swap"></script>\n'
        '  <link rel="stylesheet" href="/brand/brand.css">\n'
        # 表紙の組み立てがちらつかないよう、先に印をつける（brand.js が読めなかったら 3 秒で外して、ふつうに見せる）
        '  <script>(function(){var d=document.documentElement;d.classList.add("bx-js");setTimeout(function(){if(!window.__bxReady)d.classList.remove("bx-js");},3000);})();</script>\n'
        '  <script src="/brand/brand.js" defer></script>\n',
        "brand-page",
    ),
    # SK Material（MALU・Nagi・SK's Toolbox の部品と配色。/brand/material/）
    "material.html": (
        '  <script src="/assets/fonts.js" data-fonts="https://fonts.googleapis.com/css2?family=M+PLUS+1:wght@400;500;700&family=Roboto:wght@400;500&family=Space+Grotesk:wght@700&display=swap" data-icons="https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:opsz,wght,FILL,GRAD@24,400,0..1,0&display=block"></script>\n'
        '  <link rel="stylesheet" href="/brand/material/material.css">\n'
        # 表紙の動きと、見た目（SK Style・SK Material）の切りかえがちらつかないよう、先に印をつける（material.js が読めなかったら 3 秒で mt-js を外して、ふつうに見せる）
        '  <script>(function(){var d=document.documentElement;d.classList.add("mt-js");try{if(localStorage.getItem("sk_material_style")==="sk")d.setAttribute("data-mt-style","sk");}catch(e){}setTimeout(function(){if(!window.__mtReady)d.classList.remove("mt-js");},3000);})();</script>\n'
        '  <script src="/brand/material/material.js" defer></script>\n',
        "mt-page",
    ),
    # SK's Toolbox のホーム画面（マテリアルデザイン。共通の設定・PWA。/toolbox/home.css・home.js）
    "toolbox.html": (
        '  <script src="/assets/fonts.js" data-fonts="https://fonts.googleapis.com/css2?family=M+PLUS+1:wght@300;400;500;700&display=swap" data-icons="https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:opsz,wght,FILL,GRAD@24,400,0..1,0&display=block"></script>\n'
        '  <link rel="stylesheet" href="/toolbox/shared/m3.css">\n'
        '  <link rel="stylesheet" href="/toolbox/home.css">\n'
        '  <script src="/toolbox/shared/settings.js" data-app="home" data-scope="site"></script>\n'
        '  <script src="/toolbox/shared/titlebar.js"></script>\n'
        '  <script src="/toolbox/shared/tbcenter.js"></script>\n'
        '  <link rel="manifest" href="/toolbox/manifest.json">\n'
        '  <meta name="apple-mobile-web-app-capable" content="yes">\n'
        '  <meta name="apple-mobile-web-app-title" content="SK\'s Toolbox">\n',
        "tb-home-page",
    ),
    # SK Hub Office の製品ページ（開発中。/products/office/office.css・office.js）
    # 出てくる動きがちらつかないよう、先に印をつける（office.js が読めなかったら 3 秒で外して、ふつうに見せる）
    "office.html": (
        '  <script src="/assets/fonts.js" data-fonts="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@700&display=swap"></script>\n'
        '  <link rel="stylesheet" href="/products/office/office.css">\n'
        '  <script>(function(){var d=document.documentElement;d.classList.add("of-js");setTimeout(function(){if(!window.__ofReady)d.classList.remove("of-js");},3000);})();</script>\n'
        '  <script src="/products/office/office.js" defer></script>\n',
        "of-page",
    ),
    # SK+ の予告ページ（黒と金。このページだけは暗い色で出す。/plus/plus.css・plus.js）
    # 出てくる動きがちらつかないよう、先に印をつける（plus.js が読めなかったら 3 秒で外して、ふつうに見せる）
    "plus.html": (
        '  <script src="/assets/fonts.js" data-fonts="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@700&display=swap"></script>\n'
        '  <link rel="stylesheet" href="/plus/plus.css">\n'
        '  <script>(function(){var d=document.documentElement;d.setAttribute("data-theme","dark");new MutationObserver(function(){if(d.getAttribute("data-theme")!=="dark")d.setAttribute("data-theme","dark");}).observe(d,{attributes:true,attributeFilter:["data-theme"]});d.classList.add("px-js");setTimeout(function(){if(!window.__pxReady)d.classList.remove("px-js");},3000);})();</script>\n'
        '  <script src="/plus/plus.js" defer></script>\n',
        "px-page",
    ),
    "study.html": ('  <link rel="stylesheet" href="/products/study/study.css">\n', None),
    "about.html": ('  <link rel="stylesheet" href="/about/about.css">\n  <script src="/about/about.js" defer></script>\n', None),
    "korea.html": ('  <link rel="stylesheet" href="/about/about.css">\n  <link rel="stylesheet" href="/korea/korea.css">\n  <script src="/about/about.js" defer></script>\n', None),
    "partner-sentaro.html": ('  <link rel="stylesheet" href="/assets/partner/partner.css">\n', "partner-page"),
    "credits.html": ('  <script src="/assets/fonts.js" data-fonts="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@700&display=swap"></script>\n', None),
    "plans-study.html": ('  <link rel="stylesheet" href="/products/study/study.css">\n  <link rel="stylesheet" href="/plans/plans.css">\n', None),
    "plans-yfilter.html": (
        '  <script src="/assets/fonts.js" data-fonts="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;700&family=Noto+Sans+JP:wght@900&display=swap"></script>\n'
        '  <link rel="stylesheet" href="/products/y-filter/yf.css">\n'
        '  <link rel="stylesheet" href="/plans/plans.css">\n',
        "yf-page",
    ),
    "y-filter.html": (
        '  <script src="/assets/fonts.js" data-fonts="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;700&family=Noto+Sans+JP:wght@900&display=swap"></script>\n'
        '  <link rel="stylesheet" href="/products/y-filter/yf.css">\n',
        "yf-page",
    ),
}

# t("…") などで訳す文を探すファイル（ページの外でスクリプトが作る文字）
RUNTIME_SOURCES = [
    "assets/site.js", "assets/maintenance.js", "support/help.js", "support/articles.js", "support/support.js", "account/account-page.js",
    "support/contact/contact.js", "frameworks/check.js",
    "dictionary/script.js", "dictionary/account.js", "assets/hub/sync-loader.js", "assets/analytics.js", "assets/nf-secret.js", "assets/terminal.js",
    "nagi/app.js", "nagi/account.js", "brand/brand.js", "brand/material/material.js", "assets/hub/account-button.js",
    "toolbox/clock/clock.js", "toolbox/calc/calc.js", "toolbox/memo/memo.js", "toolbox/todo/todo.js", "toolbox/countdown/countdown.js", "toolbox/clock/clock-tools.js", "toolbox/shared/settings.js", "toolbox/shared/m3.js", "toolbox/shared/remind.js", "toolbox/home.js",
    "toolbox/shared/sync.js", "toolbox/shared/titlebar.js", "toolbox/shared/tbcenter.js", "toolbox/shared/pwa.js", "toolbox/shared/search.js", "toolbox/shared/line.js", "toolbox/shared/kakao.js",
    "toolbox/timetable/timetable.js", "toolbox/roulette/roulette.js", "toolbox/lang/lang.js",
    "move/move.js", "moved/moved.js",
    "view/view.js",
    "office/shared/office.js", "office/shared/templates.js",
    "study/app.js", "study/classroom.js", "study/cloud.js", "study/gemini.js", "study/grade.js", "study/invite-pdf.js", "study/keyboard.js", "study/maker.js", "study/org-migrate.js", "study/org.js", "study/print.js", "study/printfmt.js", "study/speech.js", "study/store.js", "study/teach-dash.js", "study/teach-school.js", "study/teach.js", "study/i18n.js",
]
# build で作らないページ（ブラウザでページごと訳す）
STANDALONE_PAGES = [
    "usercheck/blocked.html", "usercheck/terms_not_accepted.html",
    "dictionary/index.html", "dictionary/offline.html", "dictionary/result/index.html",
    "nagi/index.html",
    "toolbox/clock/index.html", "toolbox/calc/index.html", "toolbox/memo/index.html", "toolbox/todo/index.html", "toolbox/countdown/index.html", "toolbox/settings/index.html",
    "toolbox/timetable/index.html", "toolbox/roulette/index.html", "toolbox/install/index.html", "toolbox/lang/index.html", "toolbox/naming/index.html",
    "move/index.html", "moved/index.html",
    "view/index.html",
    "office/index.html", "office/doc/index.html", "office/sheet/index.html", "office/slide/index.html",
    "support/index.html", "support/contact/index.html",
    "study/index.html",
]
# 英語だけに訳すページ（SK's Lab のツール。<html data-i18n-langs="ja en">）。ページの文とスクリプトの t("…") の両方を探す
EN_ONLY_PAGES = ["qr-prj/index.html", "smart-dash/index.html"]


# プライバシーポリシーのページ（/policies/privacy/）: policies/docs/sk-privacy.txt と sk-privacy.en.txt の本文を、
# そのまま HTML にして載せる（/policies/ はスクリプトで本文を読み込むので、スクリプトを動かさない審査（Google の OAuth の
# 確認など）では本文が見えない）。日本語と英語を 1 ページに並べ、訳は自動ではしない（NOT_TRANSLATED）。
# 文の区切り方は assets/site.js の規約の表示（render）と同じ。_build/pages/privacy.html は作らない
def policy_html(text, lang, anchor):
    import html as H
    def para(line, cls=None):
        parts = re.split(r"(https?://[^\s）)」]+)", line)
        inner = "".join(f'<a href="{H.escape(x)}">{H.escape(x)}</a>' if re.match(r"https?://", x) else H.escape(x) for x in parts)
        return f'          <p class="{cls}">{inner}</p>\n' if cls else f"          <p>{inner}</p>\n"
    out, titled = [], False
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        if not titled:
            out.append(f'          <h2 class="doc-title">{H.escape(line)}</h2>\n')
            titled = True
        elif re.match(r"^(制定日|Established)", line):
            out.append(para(line, "meta"))
        elif re.match(r"^(第[一二三四五六七八九十]+条|附則|Article \d+|Supplementary Provisions)", line):
            hid = f' id="{anchor}"' if re.match(r"^(第四条の三|Article 4-3)", line) else ""
            out.append(f"          <h3{hid}>{H.escape(line)}</h3>\n")
        elif re.match(r"^\([a-z]\)", line):
            out.append(para(line, "sub"))
        else:
            out.append(para(line))
    return "".join(out)


def privacy_body():
    docs = REPO / "policies" / "docs"
    ja = policy_html((docs / "sk-privacy.txt").read_text(encoding="utf-8"), "ja", "google-user-data")
    en = policy_html((docs / "sk-privacy.en.txt").read_text(encoding="utf-8"), "en", "google-user-data-en")
    return f"""    <!-- SK プライバシーポリシー（build で policies/docs/sk-privacy.txt・sk-privacy.en.txt から作る。直すのはテキストファイル） -->
    <section class="p-hero band band--plain">
      <div class="wrap">
        <span class="eyebrow">Privacy Policy</span>
        <h1>SK プライバシーポリシー</h1>
        <p class="lead">SK のサービス（サイト・MALU・Nagi・SK's Toolbox・Y-FILTER.・SK Hub Account）での情報の取り扱いです。Google アカウントでログインしたときの情報は、<a href="#google-user-data">第四条の三</a>にあります。</p>
        <p class="lead" lang="en">How SK handles information in its services. For data received when you sign in with a Google Account, see <a href="#google-user-data-en">Article 4-3</a>. <a href="#en">Read in English</a></p>
      </div>
    </section>

    <section class="section" style="padding-top:0">
      <div class="wrap">
        <article class="doc" id="ja" lang="ja">
{ja}        </article>
        <article class="doc" id="en" lang="en" style="margin-top:32px">
{en}        </article>
        <p style="margin-top:24px">ほかの言語（参考訳） / Other languages: <a href="/policies/docs/sk-privacy.zh-CN.txt">简体中文</a> · <a href="/policies/docs/sk-privacy.zh-TW.txt">繁體中文</a> · <a href="/policies/docs/sk-privacy.ko.txt">한국어</a> · <a href="/policies/">利用規約・プライバシーポリシーの一覧</a></p>
      </div>
    </section>
"""


def privacy_body_brand():
    """新しい見た目（モックと同じ作り）。本文は privacy_body と同じテキストから作る。"""
    docs = REPO / "policies" / "docs"
    def sec(text, lang, anchor, sid):
        h = policy_html(text, lang, anchor)
        h = re.sub(r'<h2 class="doc-title">', "<h2>", h)
        h = re.sub(r'<p class="(?:meta|sub)">', "<p>", h)
        return f'<section class="bp-sec" id="{sid}" lang="{lang}"><div class="bp-wrap"><div class="bp-prose">{h}</div></div></section>'
    ja = sec((docs / "sk-privacy.txt").read_text(encoding="utf-8"), "ja", "google-user-data", "ja")
    en = sec((docs / "sk-privacy.en.txt").read_text(encoding="utf-8"), "en", "google-user-data-en", "en")
    return (
        '<section class="bp-info-head"><div class="bp-wrap"><h1>SK プライバシーポリシー</h1><div class="bp-banner"><div class="pic sym"><img src="/assets/logo.svg" alt=""></div><div class="txt">'
        '<p>SK のサービス（サイト・MALU・Nagi・SK\'s Toolbox・Y-FILTER.・SK Hub Account）での情報の取り扱いです。Google アカウントでログインしたときの情報は、<a href="#google-user-data">第四条の三</a>にあります。</p>'
        '<p lang="en">How SK handles information in its services. For data received when you sign in with a Google Account, see <a href="#google-user-data-en">Article 4-3</a>. <a href="#en">Read in English</a></p>'
        '</div></div></div></section>'
        '<div class="bp-wrap bp-info" style="grid-template-columns:1fr;max-width:860px"><div class="bp-main">'
        + ja + en +
        '<section class="bp-sec"><div class="bp-wrap"><div class="bp-prose"><p>ほかの言語（参考訳） / Other languages: <a href="/policies/docs/sk-privacy.zh-CN.txt">简体中文</a> · <a href="/policies/docs/sk-privacy.zh-TW.txt">繁體中文</a> · <a href="/policies/docs/sk-privacy.ko.txt">한국어</a> · <a href="/policies/">利用規約・プライバシーポリシーの一覧</a></p></div></div></section>'
        '</div></div>\n'
    )


def write(path, text):
    # 改行は LF で書く（Path.write_text の newline= は Python 3.10 からなので、3.9 でも動くように open で）
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def page_url(dst):
    return ORIGIN + "/" + dst.removesuffix("index.html")


def set_meta(h, pattern, value):
    return re.sub(pattern, lambda m: m.group(1) + value.replace("\\", "\\\\") + m.group(2), h, count=1)


# SK Hub Develop は、ヘッダーの項目だけ SK・Document・Support & Info にする（形・動き・フッターはサイトと同じ）
DEVELOP_PAGES = {"develop.html", "develop-docs.html"}
DEV_NAV = (
    '    <a class="hd-item" href="https://sk-hub.jp/">SK</a>\n'
    '    <a class="hd-item" href="/develop/docs/">Document</a>\n'
    '    <a class="hd-item hd-plus" href="/plus/">SK+</a>\n'
    '    <a class="hd-item" href="https://support.sk-hub.jp/" data-menu="support" data-no-navigation="true">Support &amp; Info</a>\n'
    '    '
)


# 地域の専用サイト（kr / cn / tw .sk-hub.jp。_workers/kr/）でも出すページ。検索エンジンに日本版と韓国版を伝える（hreflang）
KR_ALT = {
    "index.html",
    "products/index.html", "products/nagi/index.html", "products/office/index.html", "products/study/index.html",
    "policies/index.html", "policies/privacy/index.html", "updates/index.html", "brand/index.html",
    "credits/index.html", "sk-hub-systems/index.html", "brand/material/index.html",
}


def kr_alt_links(dst):
    path = "/" + dst.removesuffix("index.html")
    return (
        f'  <link rel="alternate" hreflang="ja" href="{ORIGIN}{path}">\n'
        f'  <link rel="alternate" hreflang="ko" href="https://sk-hub.jp/kr{path}">\n'
        f'  <link rel="alternate" hreflang="zh-CN" href="https://sk-hub.jp/cn{path}">\n'
        f'  <link rel="alternate" hreflang="zh-TW" href="https://sk-hub.jp/tw{path}">\n'
        f'  <link rel="alternate" hreflang="x-default" href="{ORIGIN}{path}">\n'
    )


def assemble(body, dst, title, desc, no_redirect, indexable, src=None):
    h = re.sub(r"<title>.*?</title>", f"<title>{title}</title>", head)
    if src in VIEWPORT_COVER:
        h = h.replace('<meta name="viewport" content="width=device-width, initial-scale=1">',
                      '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">', 1)
    h = set_meta(h, r'(<meta name="description" content=")[^"]*(">)', desc)
    h = set_meta(h, r'(<meta property="og:title" content=")[^"]*(">)', title)
    h = set_meta(h, r'(<meta property="og:description" content=")[^"]*(">)', desc)
    if indexable:
        h = set_meta(h, r'(<meta property="og:url" content=")[^"]*(">)', page_url(dst))
        h = set_meta(h, r'(<link rel="canonical" href=")[^"]*(">)', page_url(dst))
        if dst in KR_ALT:
            h = h.replace("</head>\n", kr_alt_links(dst) + "</head>\n", 1)
    else:
        # 検索に載せないページ（受信箱・404 など）: URL の指定を外して noindex にする
        h = re.sub(r'  <link rel="canonical" href="[^"]*">\n', "", h)
        h = re.sub(r'  <meta property="og:url" content="[^"]*">\n', "", h)
        h = h.replace('  <meta name="theme-color"', '  <meta name="robots" content="noindex">\n  <meta name="theme-color"', 1)
    if dst.startswith("login/"):
        # このページ自身がアカウントのページ（assets/i18n.js の path が、/account/ をこのページに向ける）
        h = h.replace('<html lang="ja">', '<html lang="ja" data-account-home="/login/">', 1)
    brand = src in BRAND_PAGES
    if brand:
        # 元のページの CSS・JS・body のクラスは使わない。新しい見た目（assets/brand/）だけ
        h = h.replace("</head>\n", BRAND_HEAD + BRAND_EXTRA.get(src, "") + "</head>\n", 1)
        h = h.replace('<html lang="ja"', '<html lang="ja" data-theme="light"', 1)
    elif src in EXTRA:
        extra_head, body_class = EXTRA[src]
        h = h.replace("</head>\n", extra_head + "</head>\n", 1)
        if body_class:
            h = h.replace("<body>", f'<body class="{body_class}">', 1)
    shell = src in BRAND_SHELL
    if shell:
        h = h.replace("</head>\n", BRAND_HEAD + f'  <link rel="stylesheet" href="{BRAND_SHELL[src]}">\n' + ('  <script src="/account/account-brand.js" defer></script>\n' if src in ("account.html", "login.html") else "") + "</head>\n", 1)
        h = h.replace('<html lang="ja"', '<html lang="ja" data-theme="light"', 1)
        h = h.replace("<body", '<body class="brand-shell"' if "<body>" in h else "<body", 1) if "<body>" in h else h.replace("<body class=\"", '<body class="brand-shell ', 1)
    t = tail
    if shell:
        t = re.sub(r'  <footer class="site-footer">[\s\S]*?</footer>\n', lambda m_: BRAND_FOOTER, t, count=1)
    if brand:
        t = re.sub(r'  <footer class="site-footer">[\s\S]*?</footer>\n', lambda m_: BRAND_FOOTER, t, count=1)
        t = t.replace('  <script src="/assets/site.js" defer></script>\n', '  <script src="/assets/site.js" defer></script>\n' + BRAND_TAIL_SCRIPT + BRAND_TAIL_EXTRA.get(src, ""), 1)
    if no_redirect:
        # ブロック中・同意撤回中の人も読めるように、リダイレクトしないモードで読み込む
        t = t.replace('/frameworks/check.js"', '/frameworks/check.js?check=none"')
    if src in NO_FOOTER:
        # 下にアプリのドックがあるページ: フッターは出さない
        t = re.sub(r'  <footer class="site-footer">[\s\S]*?</footer>\n', "", t, count=1)
    if src in NOT_TRANSLATED and src not in DEVELOP_PAGES:
        # 開発者用のページは訳さない
        t = t.replace("<script>window.SKI18N && SKI18N.translatePage();</script>", "")
    if src in DEVELOP_PAGES:
        # ヘッダー・フッター・メニューは英語で出す（本文のドキュメントは日本語のまま。data-i18n-skip）
        h = h.replace('<html lang="ja">', '<html lang="ja" data-i18n-langs="en">', 1)
        h = re.sub(r'(<a class="hd-logo"[\s\S]*?</a>\n)[\s\S]*?(<button class="hd-menu-btn")', lambda m: m.group(1).replace('href="/"', 'href="/develop/"', 1).replace('aria-label="ホーム"', 'aria-label="SK Hub Develop ホーム"', 1) + DEV_NAV + m.group(2), h, count=1)
    main_open = f'  <main id="main" class="{BRAND_MAIN_CLASS.get(src, "bp")}">\n' if brand else '  <main id="main">\n'
    # 右下の統一ドック（↑ トップへ戻る＋SK 情報アイコン＋お問い合わせチャット）の見た目。公開ページ全部で読み込む。
    #   brand.css などのあと（</head> の直前）に入れて、情報アイコンの位置・大きさをドックに合わせる
    h = h.replace("</head>\n", '  <link rel="stylesheet" href="/support/chat-widget.css">\n</head>\n', 1)
    return h + main_open + body + "  </main>\n" + t


translators = {code: Translator(code, load_table(I18N / f"{code}.json")) for code, *_ in LANGS if code != "ja"}
sitemap = []
checked = []
search_index = []

for src, dst, title, desc, no_redirect, indexable in pages:
    body = (privacy_body_brand() if src in BRAND_PAGES else privacy_body()) if src == "privacy.html" else (PAGES / PAGE_BODY.get(src, src)).read_text(encoding="utf-8")
    text = assemble(body, dst, title, desc, no_redirect, indexable, src)
    out = REPO / dst
    out.parent.mkdir(parents=True, exist_ok=True)
    write(out, text)
    if indexable:
        sitemap.append(page_url(dst))
        if not dst.startswith(("login/", "account/", "lang/", "waiting/", "lab/", "404", "develop/", "support/")):
            search_index.append({"t": title.split(" | ")[0], "d": desc, "u": "/" + dst.replace("index.html", "")})
    if src not in NOT_TRANSLATED:
        checked.append(text)
print("wrote", len(pages), "pages")

# 辞書にない文を探す（ページ ＋ build で作らないページ ＋ スクリプトの t("…")）
for rel in STANDALONE_PAGES:
    if (REPO / rel).exists():  # office/ は office.sk-hub.jp に移ったので、転送ページしか残っていない
        checked.append((REPO / rel).read_text(encoding="utf-8"))
def runtime_keys_of(sources):
    keys = set()
    for source in sources:
        for q in ('"', "'"):
            for k in re.findall(r"\b(?:t|tx|tw)\(\s*" + q + r"((?:[^" + q + r"\\]|\\.)*)" + q, source):
                keys.add(json.loads('"' + k.replace("\\'", "'") + '"') if "\\" in k else k)
    return keys


def check_missing(tr, texts, keys):
    for text in texts:
        translate(text, tr)
    for k in keys:
        if re.search(r"[぀-ヿ㐀-鿿]", k) and not tr.table.get(key_of(k)):
            tr.missing.add(key_of(k))


runtime_keys = runtime_keys_of((REPO / rel).read_text(encoding="utf-8") for rel in RUNTIME_SOURCES if (REPO / rel).exists())
en_only = [(REPO / rel).read_text(encoding="utf-8") for rel in EN_ONLY_PAGES]
en_only_keys = runtime_keys_of(en_only)
for code, tr in translators.items():
    check_missing(tr, checked, runtime_keys)
    if code == "en":
        check_missing(tr, en_only, en_only_keys)

# ブラウザで使う辞書（キーは assets/i18n.js の keyOf と同じ形）
(REPO / "assets" / "i18n").mkdir(parents=True, exist_ok=True)
for code, tr in translators.items():
    js = ("// build が作るファイル（_build/i18n/%s.json から）。直接編集しない\nwindow.SK_I18N_DICT = %s;\n"
          % (code, json.dumps(dict(sorted(tr.table.items())), ensure_ascii=False, separators=(",", ":"))))
    write(REPO / "assets" / "i18n" / f"{code}.js", js)

# 訳がない文の一覧
missing_dir = I18N / "missing"
missing_dir.mkdir(parents=True, exist_ok=True)
for code, tr in translators.items():
    path = missing_dir / f"{code}.json"
    if tr.missing:
        write(path, json.dumps({k: "" for k in sorted(tr.missing)}, ensure_ascii=False, indent=2) + "\n")
        print(f"missing {code}: {len(tr.missing)}")
    elif path.exists():
        path.unlink()

# サイト内検索の索引（ヘッダーの検索が読む。SK Hub・yeorm・OBANG のページ。yeorm / OBANG は、ここに手で足す）
search_index += [
    {"t": "yeorm", "d": "気軽な実験のレーベル。試作や、遊べるもの、思いつきを、夏のように軽く出します。", "u": "https://yeorm.sk-hub.jp/"},
    {"t": "yeorm のプロダクト", "d": "QR Drop・スマートダッシュボード・Lyrics Flow。", "u": "https://yeorm.sk-hub.jp/products/"},
    {"t": "QR Drop", "d": "QR コードの連続表示で、オフラインでファイルを受け渡すツール。yeorm のプロダクト。", "u": "https://yeorm.sk-hub.jp/products/#qr-prj"},
    {"t": "スマートダッシュボード", "d": "時計・カレンダー・天気・ニュース・メモ・ToDo をひとつの画面に。yeorm のプロダクト。", "u": "https://yeorm.sk-hub.jp/products/#smart-dash"},
    {"t": "Lyrics Flow", "d": "Spotify で再生中の曲の歌詞を、再生に合わせて流し続けるツール。yeorm のプロダクト。", "u": "https://yeorm.sk-hub.jp/products/#lyrics"},
    {"t": "yeorm のブランドのきまり", "d": "yeorm の色・書体・ことばのきまり。", "u": "https://yeorm.sk-hub.jp/brand/"},
    {"t": "OBANG", "d": "静かな作品集のレーベル。韓紙と、五つの色。", "u": "https://obang.sk-hub.jp/"},
]
for e in search_index:
    e["u"] = e["u"].rstrip("/") + "/" if not e["u"].endswith("/") and "#" not in e["u"] else e["u"]
write(REPO / "assets" / "search-index.json", json.dumps(search_index, ensure_ascii=False, separators=(",", ":")) + "\n")
print("wrote search-index.json", len(search_index), "entries")

# サイトマップ（このスクリプトで作るページ ＋ 別に作っているアプリ）
sitemap += [ORIGIN + "/dictionary/", ORIGIN + "/nagi/", ORIGIN + "/y-filter/", ORIGIN + "/qr-prj/", ORIGIN + "/smart-dash/", ORIGIN + "/lyrics/", ORIGIN + "/toolbox/clock/", ORIGIN + "/toolbox/calc/", ORIGIN + "/toolbox/memo/", ORIGIN + "/toolbox/todo/", ORIGIN + "/toolbox/countdown/", ORIGIN + "/toolbox/timetable/", ORIGIN + "/toolbox/roulette/", ORIGIN + "/toolbox/install/", ORIGIN + "/toolbox/naming/"]
today = datetime.date.today().isoformat()
xml = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
xml += [f"  <url><loc>{u}</loc><lastmod>{today}</lastmod></url>" for u in sitemap]
xml.append("</urlset>")
write(REPO / "sitemap.xml", "\n".join(xml) + "\n")
print("wrote sitemap.xml", len(sitemap), "urls")
