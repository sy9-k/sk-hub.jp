# 有料プラン（SK+ / For Teachers）設計メモ

`_` で始まるので公開されない。2026-11-28 時点の案。価格は目安で、競合は未調査。

## 1. 目的

- 当面の目標は、**ドメイン代（月約 330円）＋ Claude Pro（月約 3,000円）＝月 3,300円** を稼ぐこと。
- For Teachers 4 人、または SK+ 8 人で届く（手取り: SK+ 約 420円、先生 約 860円。決済手数料 3.6% と消費税を引いた目安）。
- 費用が増えたら（Max など）、目標を引き上げる。

## 2. プラン

### 個人: SK+（Hub メンバーシップ）

| | Free | SK+ |
|---|---|---|
| 価格 | 0円 | 月 480円 / 年 4,800円（2か月分お得） |
| Study | 基本の学習、端末の読み上げ | 「SK の声」の読み上げ、学習履歴の長期保存、多言語の全機能 |
| Office | 個人利用、共同編集は少人数まで | 共同編集の人数・ファイル数の上限なし、共有リンクの管理 |
| MALU | 辞書検索 | 検索履歴の同期、単語帳の保存、Study への単語の送り込み |
| Nagi | 基本のタイマー | 長期の統計、端末間同期の範囲を広げる |
| Hub | SK アカウント | 新機能の先行利用、サポートの優先対応 |

### 先生: For Teachers（Study のクラス機能）

- 月 980円 / 年 9,800円。
- クラス数・生徒数の上限を広げ、お知らせ配信など先生向けの機能を解放する。
- **生徒は無料のまま。**（広まる入口を残す）

### 共通のルール

- 初回 14 日間の無料お試し（カードは先に取る）。
- いつでも解約でき、期間末まで使える。
- 韓国は韓国ウォンの価格を別に作る（目安: 月 4,900ウォン / 年 49,000ウォン）。
- 招待された人は、しばらく SK+ 相当を無料にする（招待が「無料の特別枠」になる）。
- Free に残す範囲は、使われ方を見て調整する。

### 今は作らないもの

- Y-FILTER. の有料プランは SK+ とは別（11 章）。拡張機能の完成後に出す。
- 学校契約（導入費＋ライセンス）。問い合わせが来てから手動で対応する。
- Toolbox・Lab は無料のまま。

## 3. 決済

- **Stripe**（Checkout＋Customer Portal）。カード情報はサイトに残らない。
- 商品は 2 つ、価格は 4 つ（SK+ 月・年、先生 月・年）。韓国ウォンの価格は後で足す。
  - 2026-12 に `_workers/billing/` を作った。価格は env（`STRIPE_PRICE_*`）。地域（`accounts/{uid}.region === "kr"`）で KRW の Price に切り替え、未設定なら JPY に戻す（`STRIPE_PRICE_PLUS_MONTH_KRW` など）。
- **公開スイッチ**: `config/billing = { publicOpen, updatedAt, updatedBy }`（なければ false）。管理画面 `admin.sk-hub.jp/plans/` のワンボタンで切り替える。false のあいだは、`POST /billing/checkout` は開発者（`config/developers`）だけ通す。
- 解約・支払い方法の変更は Customer Portal に任せる（自前の画面は作らない）。

## 4. データ構造（Firestore）

「誰が払っているか」と「誰が使えるか」を分けて持つ。学校契約を後から足せる形にしておく。

### `hub_subscriptions/{subscriptionId}`（支払いの単位）

| フィールド | 意味 |
|---|---|
| `ownerType` | `user`（今はこれだけ）/ `org`（学校契約用。今は使わない） |
| `ownerId` | uid（将来は組織 ID） |
| `plan` | `plus` / `teacher` |
| `interval` | `month` / `year` |
| `currency` | `jpy` / `krw`（地域で決まる。決めた通貨を残す） |
| `status` | `trialing` / `active` / `past_due` / `canceled` |
| `currentPeriodEnd` | 期間の終わり（Timestamp） |
| `cancelAtPeriodEnd` | 期間末で解約するか |
| `stripeCustomerId` / `stripeSubscriptionId` | Stripe 側の ID |
| `updatedAt` | Webhook で最後に更新した日時 |

### `hub_entitlements/{uid}`（使える権利。アプリはここだけ読む）

| フィールド | 意味 |
|---|---|
| `plus` | SK+ の権利があるか（true / false） |
| `teacher` | For Teachersの権利があるか |
| `yfilter` | Y-FILTER. のプラン（`free` / `professional` / `max`）。SK+ とは独立 |
| `until` | 権利の期限 |
| `sources` | 権利の出どころ（`subscription` / `invite` / `manual`） |

- アプリは `hub_entitlements/{uid}` だけを見て機能を出し分ける。決済の中身は見ない。
- 招待（`hub_invites`）や手動の付与も、同じ `hub_entitlements` に反映する。これで「招待されている、または有料」の判定が 1 か所になる。
- `hub_entitlements` は、本人は読めるが書けない。書けるのは Worker（Admin SDK）だけ。

### セキュリティルール（方針）

- `hub_subscriptions`: 本人は読むだけ。書き込みは Worker のみ。
- `hub_entitlements`: 本人は読むだけ。書き込みは Worker のみ。
- クライアントから権利を直接書けないようにする（改ざん防止）。

## 5. Worker のエンドポイント

置き場所は、既存の api.sk-hub.jp（sk-api）に足すか、新しい Worker（例: `_workers/billing/`）にするか。**要確認**（sk-api のコードはこのリポジトリにない）。

| エンドポイント | 役割 |
|---|---|
| `POST /billing/checkout` | ID トークンを確かめ、プラン（`plus` / `teacher`、月 / 年）を受けて Stripe Checkout のセッションを作り、URL を返す。`client_reference_id` に uid を入れる |
| `POST /billing/portal` | Customer Portal のセッションを作り、URL を返す |
| `POST /billing/webhook` | Stripe の Webhook。署名を確かめて、`hub_subscriptions` と `hub_entitlements` を更新する |

### 受ける Webhook のイベント

- `checkout.session.completed`: 契約の開始。`hub_subscriptions` を作る。
- `customer.subscription.updated`: 更新、プラン変更、解約の予約。
- `customer.subscription.deleted`: 契約の終了。権利を外す。
- `invoice.payment_failed`: 支払いの失敗。`past_due` にして、猶予の間は使えるようにする。

### 実装の注意

- **署名の確認を必ず行う**（`Stripe-Signature`）。確認できないリクエストは捨てる。
- **冪等にする。** 同じイベントが複数回届いても、結果が変わらないようにする（イベント ID を記録する）。
- 権利の期限は `currentPeriodEnd` に、少し猶予を足す。
- Firestore の書き込みは Admin SDK 相当（サービスアカウント）で行う。キーは Worker のシークレットに置く。
- シークレット: `STRIPE_SECRET_KEY`、`STRIPE_WEBHOOK_SECRET`。リポジトリには入れない。
- 呼び出せるオリジンは sk-hub.jp 系だけにする。

## 6. 画面

- `/account/` に「プラン」の欄を足す。
  - Free: 「SK+ にアップグレード」ボタン（月 / 年の切り替え）。
  - 有料: 現在のプラン、次の更新日、「支払いの管理」（Customer Portal へ）。
- 各アプリで、有料の機能に触れたときに「SK+ の機能です」と案内を出す。
- 料金ページ（`/plans/` など）を作る。Free と有料の違いを表で見せる。
- 既存の多言語（ja / ko / en / zh）に合わせて文言を用意する。

## 7. 法務・運用（出す前に必要）

- 特定商取引法に基づく表記のページ（事業者名、連絡先、価格、支払い時期、解約・返金の条件）。
- 利用規約と返金ポリシーに、サブスクの条件を足す。
- プライバシーポリシーに、決済は Stripe に委託することを足す。
- 事業者としての扱い（個人事業主か）、消費税（免税事業者か）、インボイス登録の有無を確認する。
- 韓国向けに売る場合の表記と税務（`_kr-legal-review.md` と合わせて確認）。
- 問い合わせ・返金の窓口は、既存のサポート（support.sk-hub.jp）に載せる。

## 8. 実装の順番

1. **Stripe の準備**（人の作業）: アカウント作成、商品と価格の登録、Webhook の登録、テストモードで確認。
2. Firestore に `hub_subscriptions` と `hub_entitlements` のルールを足す。
3. Worker: `checkout`・`portal`・`webhook` を作り、テストモードで通す。
4. `/account/` に「プラン」の欄を足す。
5. `hub_entitlements` を読んで、Study の先生機能と SK の声を出し分ける。
6. 招待（`hub_invites`）から `hub_entitlements` への反映を足す。
7. 料金ページ、法務ページを足す。
8. テストモードで一通り通す（購入、更新、解約、支払い失敗、返金）。
9. 本番に切り替える。
10. Office、MALU、Nagi の有料機能を、順に `hub_entitlements` につなぐ。

## 9. 決めること（未決）

- 価格の最終値と、Free に残す範囲。
- For Teachersを最初から出すか。出すなら Study の組織モデル（`_study-org-model-design.md`）と合わせる。
- Worker の置き場所（sk-api に足すか、新しい Worker か）。
- 事業者としての扱いと、消費税・インボイス。
- 韓国向けの価格と表記。
- MALU・Nagi の有料機能の具体的な中身。

## 10. 将来

- 学校契約: 導入費 5 万円前後＋ライセンス（生徒 年 300〜500円、先生 年 3,000円程度）。請求書払い、最低人数、年間契約。`hub_subscriptions` の `ownerType: org` と組織モデルで対応する。
- 組織単位の請求と、ライセンス数の管理画面。

## 11. Y-FILTER. のプラン（SK+ とは別）

### 売り方

- Chrome Web Store は有料販売ができない。**拡張機能は無料で配り、SK アカウントにログインして有料機能を解放する。**
- 課金は sk-hub.jp 側の Stripe で行う。拡張機能の中では決済しない（ストアには課金先を明示する）。
- OS 全体で効く別ソフトは、署名と Windows / Mac 対応が重いので、需要が見えてから。
- 保護者アカウントと子どもの端末のひも付けは、`y-filter/link/` を土台にする。
- 拡張機能の本体はこのリポジトリにない（コンソールだけがある）。実装の場所は要確認。

### 相場（2026-11 に調べた目安。為替 1 ドル 150円）

| 製品 | 価格 | 備考 |
|---|---|---|
| Qustodio | 年 $55〜110（約 8,000〜16,500円） | Basic は 5 台、Complete は台数無制限 |
| Bark | 年 $49〜99（約 7,400〜14,900円） | 台数無制限 |
| Norton Family | 年 $40〜50（約 6,000〜7,500円） | 初年度の価格 |
| Net Nanny | 年 $80（約 12,000円） | 5 台まで |
| i-フィルター（通信会社経由の家庭向け） | 月 220円（Windows 1 台）、359円（1 台）、796円（3 台） | 公式の現行価格は未確認 |
| Securly Classroom（学校） | 生徒 1 人 年 $1.75（約 260円） | 1 件の事例のみ。公式の価格は非公開 |

- 海外の競合は年 6,000〜16,000円で、日本の i-フィルターは 1 台で月 360円前後。
- Y-FILTER. はブラウザ拡張機能で、OS 全体では効かないので、相場より低めに置く。

### プランと価格の案

| プラン | 対象 | 価格 | 契約 |
|---|---|---|---|
| Free | 試したい人 | 0円 | - |
| For Professional | 個人・家庭 | 月 480円 / 年 4,800円 | Stripe（月・年） |
| For Max | 子どもや端末が多い家庭 | 月 980円 / 年 9,800円 | Stripe（月・年） |
| For Workspace | 会社・塾・学童 | 1 席 月 150円（年 1,800円）、最小 10 席 | 請求書払い（手動） |
| For Education | 学校・教育委員会 | 生徒 1 人 年 250〜400円、導入費は別 | 請求書払い（手動） |

- 最初に出すのは Free / Professional / Max だけ。Workspace と Education は「お問い合わせ」にする。
- Professional は i-フィルターの 1 台版（月 359円）より少し上で、複数端末を含めて割安に見せる。
- Max（年 9,800円）は Bark・Qustodio の下限と同じ水準に置く。拡張機能のみなので、上限の高い価格にはしない。
- 値上げは既存会員を据え置けるが、値下げは難しいので、低めで始める。

### 機能の案

| | Free | Professional | Max |
|---|---|---|---|
| 有害サイトのブロック | 基本のリスト | 追加のリスト、自分でのカテゴリ設定 | 同左 |
| 利用時間の管理 | 1 台で時間制限 | 曜日・時間帯のルール、端末ごとの設定 | 同左 |
| 設定の変更 | 端末のパスコード | 離れた場所からの変更、変更の通知 | 同左 |
| 利用レポート | なし | 週ごとの概要 | 詳細（サイト別、時間帯別） |
| 子ども・端末 | 1 台 | 子ども 3 人、端末 5 台 | 子ども 10 人、端末 20 台 |
| サポート | 通常 | 通常 | 優先、新機能の先行利用 |

- 安全に関わる基本のブロックは Free に残す。
- Max は人数の上限だけにならないよう、詳細なレポートと優先サポートで差を付ける。
- 「Professional」は仕事用に見えるので、料金ページに「家庭でも使えます」と書く（または名前を「Family」にする）。

| | Workspace | Education |
|---|---|---|
| 設定の単位 | グループ・席 | クラス・学年・学校 |
| 管理 | 管理コンソール、一括設定、強制インストール（Chrome の管理ポリシー）、監査ログ | 同左＋SK Study のクラスとの連携 |
| 契約 | 席数ごとの年間契約 | 生徒・先生ごとの年間ライセンス、導入費 |

### 子どもの情報の扱い（出す前に必要）

- 利用レポートを持つなら、何を保存するか、誰が見られるか、いつ消えるかを決め、プライバシーポリシーに書く。
- 子どもへの説明（監視されていること）を、拡張機能の画面で見えるようにする。
- 特定商取引法の表記、返金ポリシーは Y-FILTER. にも適用する。

### 未決

- 価格の最終値（相場は目安なので、出す前に各社の公式ページで確認する）。
- Professional の名前（Family にするか）。
- 拡張機能の本体の場所と、ログイン・解放の実装。
- Workspace の対象（会社、塾、学童のどこまでか）。
