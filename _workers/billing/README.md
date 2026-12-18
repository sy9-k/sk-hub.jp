# 決済の Worker（billing.sk-hub.jp）

`_` で始まるフォルダなので、GitHub Pages では公開されません。設計は `/_subscription-design.md`、判定は `/_sk-plus-foundation.md` と `assets/hub/plan-core.js`。

SK+ / For Teachers の申し込み（Stripe Checkout）・支払いの管理（Customer Portal）・Stripe からの通知（Webhook）を受け持つ Worker です。カードの情報はサイトを通りません（Stripe の画面で入力します）。

## エンドポイント

| エンドポイント | する こと |
|---|---|
| `GET /billing/status` | `config/billing` の公開スイッチ、呼び出した人が開発者かどうか、価格の一覧を返す（アカウント画面が、購入ボタンを出すか決めるのに使う） |
| `POST /billing/checkout` | ID トークンを確かめ、**一般公開（`publicOpen === true`）か開発者だけ**に Stripe Checkout の URL を返す（それ以外は 403 `not-open`） |
| `POST /billing/portal` | 本人の `stripeCustomerId` で Customer Portal の URL を返す（解約・カードの変更は Stripe に任せる） |
| `POST /billing/webhook` | Stripe からの通知。`Stripe-Signature` を確かめて、`hub_subscriptions` と `hub_entitlements` を書く |
| `GET /health` | 動いているかだけ |

呼べるオリジンは `https://sk-hub.jp` と `https://account.sk-hub.jp`（アカウントのページは両方のアドレスで開くため）。Webhook はブラウザではないので Origin を見ません。

### 日本と韓国（円とウォン）

価格は、アカウントの地域（`accounts/{uid}.region`）で通貨を切り替えます。

- `region === "kr"` → 韓国ウォン（`STRIPE_PRICE_PLUS_MONTH_KRW` などの Price）。それ以外・地域が未設定 → 円。
- **ウォンの Price ID が未設定なら、自動で円の価格に戻ります**（設定していない国に、価格のない Checkout を出さないため）。
- `POST /billing/checkout` の本文に `currency`（`"jpy"` / `"krw"`）を入れることもできますが、選べるのは地域が未設定のときだけです（自分の地域と違う通貨は 400 `currency`）。安い通貨を選んで払うことはできません。
- 決めた通貨は、Checkout の metadata と `hub_subscriptions.currency` に入ります（あとから、どちらの通貨の契約かを追えるように）。
- For Teachers のウォン価格はまだ決めていないので、`PLANS`（`src/worker.js`）に `krw` を足し、Price ID を入れるまでは円で売ります。

### 公開スイッチ（`config/billing`）

```
config/billing = { publicOpen: false, updatedAt, updatedBy（開発者の UID） }
```

- ドキュメントがないときは `publicOpen: false`（＝公開していない）として扱います。
- 変えるのは管理画面 `https://admin.sk-hub.jp/plans/` の「一般公開（Stripe 決済の開通）」カード（ワンボタン・確認つき・操作の記録に残る）。
- `publicOpen === false` のときも、**開発者（`config/developers` の `uids` に入っている人）はテスト決済できます**（テストモードのカードで、本物のお金は動きません）。アカウント画面には、見出しの横に「開発者テスト（一般非公開）」と出ます。

### 応答（主なもの）

| 応答 | 意味 |
|---|---|
| 200 `{ url }` | Checkout・Portal の画面の URL |
| 401 `no-token` / `invalid-token` | ID トークンがない・使えない |
| 403 `origin` / `disabled` | 許可していない Origin・無効化されたユーザー |
| 403 `not-open` | 公開前で、開発者でもない（購入ボタンを押したときの入口） |
| 400 `plan` / `bad-request` | プラン・期間が違う |
| 404 `no-customer` | Customer Portal を開く契約（Stripe の顧客）がない |
| 503 `price-not-configured` / `stripe-not-configured` | Price ID・Stripe の秘密鍵がまだ入っていない |
| 502 `stripe` | Stripe がエラーを返した（ログには種類だけ） |
| 429 `rate-limited` | 1 分に 30 回（IP ごと）を超えた |

Webhook は、署名が合わないと 400 `signature`、処理に失敗すると 500（Stripe が再送します）。同じイベント ID は `hub_billing_events/{eventId}` で覚えていて、2 回目からは何もしません（200 `duplicate`）。

### Webhook で受けるイベント

| イベント | すること |
|---|---|
| `checkout.session.completed` | `hub_subscriptions/{subscriptionId}` を作り、`hub_entitlements/{uid}.plans.{plan}` を `source: "subscription"`・`until: currentPeriodEnd`・`canceled: cancelAtPeriodEnd` にする |
| `customer.subscription.updated` | 更新・プラン変更・解約の予約を反映（`until` と `canceled`） |
| `customer.subscription.deleted` | 契約の終了。`canceled: true`・`until: currentPeriodEnd`（期限が来れば権利は切れる。データは消さない） |
| `invoice.payment_failed` | `hub_subscriptions.status` を `past_due` に（権利は消さない。購読は 3 日の猶予のあいだ使える。`plan-core.js` の `GRACE_MS`） |

知らない種類のイベントも、処理済みとして `hub_billing_events` に残します。

## 最初にすること（1 回だけ・人の作業）

### 1. Stripe の商品と価格を作る（テストモードで）

Stripe のダッシュボードをテストモードにして、**商品 2 つ・価格 4 つ**を作ります（`_subscription-design.md` 2 章）。

| 商品 | 価格 | 日本（JPY） | 韓国（KRW） | 繰り返し |
|---|---|---|---|---|
| SK+ | 月額 | 480 円 | 4,900 ウォン | 毎月 |
| SK+ | 年額 | 4,800 円 | 49,000 ウォン | 毎年 |
| For Teachers | 月額 | 980 円 | （未定。決めるまでは円を使う） | 毎月 |
| For Teachers | 年額 | 9,800 円 | （未定。決めるまでは円を使う） | 毎年 |

作った価格の ID（`price_…`）を控えます。日本向けは `STRIPE_PRICE_PLUS_MONTH` など、韓国向けは `STRIPE_PRICE_PLUS_MONTH_KRW` などに入れます。

### 2. サービスアカウントの鍵を用意する（Firestore の読み書き）

Firebase コンソール → プロジェクト `y-filter-systems` → プロジェクトの設定 → サービスアカウント →「新しい秘密鍵を生成」。ダウンロードした JSON を、そのままシークレットに入れます（`_workers/sso` と同じアカウントで構いません）。**この JSON は、リポジトリに入れない・チャットに貼らない。**

### 3. シークレットを登録する

```
cd _workers/billing
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT_JSON   # 鍵 JSON をそのまま貼る
npx wrangler secret put STRIPE_SECRET_KEY               # テストモードなら sk_test_…
npx wrangler secret put STRIPE_WEBHOOK_SECRET           # 下の 4. で出る whsec_…
npx wrangler secret put STRIPE_PRICE_PLUS_MONTH         # price_…（円）
npx wrangler secret put STRIPE_PRICE_PLUS_YEAR
npx wrangler secret put STRIPE_PRICE_TEACHER_MONTH
npx wrangler secret put STRIPE_PRICE_TEACHER_YEAR
npx wrangler secret put STRIPE_PRICE_PLUS_MONTH_KRW     # price_…（ウォン。韓国の人に売るときだけ）
npx wrangler secret put STRIPE_PRICE_PLUS_YEAR_KRW
```

`FIREBASE_SERVICE_ACCOUNT_JSON` の代わりに、`SA_EMAIL`（`wrangler.jsonc` の vars）と `SA_PRIVATE_KEY`（シークレット）に分けても動きます（`_workers/sso` と同じ形）。

`TRIAL_DAYS` は `wrangler.jsonc` の vars（既定 14 日。0 にすると無料お試しなし）。2 回目からの契約には付けません。

### 4. Webhook を登録する

Stripe のダッシュボード → 開発者 → Webhook →「エンドポイントを追加」。

- URL: `https://billing.sk-hub.jp/billing/webhook`
- 受けるイベント: `checkout.session.completed`・`customer.subscription.updated`・`customer.subscription.deleted`・`invoice.payment_failed`
- 表示される署名の鍵（`whsec_…`）を、上の `STRIPE_WEBHOOK_SECRET` に入れる。

### 5. deploy

```
cd _workers/billing
npx wrangler deploy
```

初めての deploy で、`billing.sk-hub.jp` の DNS とカスタムドメインが自動で作られます。

### 6. Firestore のルール

`config/billing`・`hub_subscriptions`・`hub_billing_events` のルールは、y-filter リポジトリの `systems/firestore.rules` にあります（`npm test` などで確かめてから）:

```
cd systems
firebase deploy --only firestore:rules --project y-filter-systems
```

## テスト

```
node _workers/billing/test.mjs
```

鍵を作り、Firebase・Stripe・Firestore への問い合わせを差し替えて、署名の検証・公開ゲート（公開前は開発者だけ）・Checkout のパラメータ・Portal・Webhook の処理と冪等を確かめます（外には出ません）。

## 本番に切り替えるとき

1. Stripe を本番モードにして、同じ商品・価格を作り直す（テストと本番で Price ID は別）。
2. `STRIPE_SECRET_KEY`・`STRIPE_WEBHOOK_SECRET`・`STRIPE_PRICE_*` を本番のものに入れ替えて deploy。
3. Webhook も本番モードで登録し直す。
4. 管理画面 `https://admin.sk-hub.jp/plans/` の「一般公開」をオンにする（オンの瞬間から、だれでも申し込めます）。

## 確かめ方（本番）

- `https://billing.sk-hub.jp/health` → `{"ok":true}`。
- アカウント画面 `https://sk-hub.jp/account/#plan` を開発者で開く → 公開前なら「開発者テスト（一般非公開）」の札と購入ボタン。
- 開発者でテストカード（`4242 4242 4242 4242`・未来の日付・CVC は任意の 3 桁）で申し込む → `hub_subscriptions` と `hub_entitlements` ができ、アカウント画面が「ご利用中です」になる。
- 「支払いの管理・解約」 → Stripe の Customer Portal が開く。
- Stripe の Webhook の画面で、送信に失敗したイベントがないこと。
