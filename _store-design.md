# SK Hub Product Store 設計メモ

`_` で始まるので公開されない。2026-12-03 の構想メモ。**まだ何も作っていない。** 価格・名前は仮。
決済と権利の土台は `_subscription-design.md`（有料プラン）と `_sk-plus-foundation.md`（判定の仕組み）にすでにある。このメモは、それを「SK+ 以外も売れるストア」に広げる部分だけを書く。

## 1. 目的

- SK+、Y-FILTER. のプラン、SK Study の講座、SK 認定コンテンツを、**1 つの入口（ストア）で買えて、1 つの SK アカウントに権利が付く**ようにする。
- 各プロダクトは「このアカウントに権利があるか」だけを見る。決済の中身は見ない（今の `hub_entitlements` の考え方のまま）。

## 2. 売るもの

| 種類 | 例 | 課金 | 権利の持ち方 |
|---|---|---|---|
| サブスク（プラン） | SK+、For Teachers、Y-FILTER. の Professional / Max | Stripe の定期課金 | `plans.<id>`（今のまま） |
| 買い切り（講座・コンテンツ） | Study の講座、SK 認定コンテンツ | Stripe の 1 回払い | `items.<productId>`（新設） |
| 期間限定の買い切り | 受講期間つきの講座 | 1 回払い＋期限 | `items.<productId>.until` |
| 請求書払い | Workspace、Education、学校契約 | 手動 | `source: "manual"`（今のまま） |

- 最初のストアは「自社が売るもの」だけ。**先生や外部が売る側になる仕組み（出品・売上分配）は作らない**（3 章）。
- SK+ や Y-FILTER. の「プラン」は今までどおり。ストアは、それらの購入画面と、買い切りの商品を 1 か所に並べる役目。

## 3. 最初に決めておく線引き

- **自社販売のみ**で始める。出品者を入れると、売上の分配、源泉・税、認定の責任、返金の負担が一気に増える。需要が見えてから別の設計にする。
- **「認定」の意味を決める。** SK が内容を確かめたものか、SK が作ったものか、外部の制作者が作って SK が認定したものか。外部制作者を入れる場合は、認定の基準・取り消し・著作権の扱いを文書にする（出す前に必要）。
- 講座は、**Study のクラス（先生が作る授業）とは別物**として扱う。先生が自分のクラスで教えるのは今までどおり無料・For Teachers の範囲。ストアの講座は SK が提供するコンテンツ。
- 地域は日本と韓国から（招待制の方針と揃える）。通貨は JPY と KRW。他の地域は商品ごとに出さないを選べるようにする。

## 4. データ構造（今の構造への足し方）

### 商品カタログ

初期は **コードの中の定義**（`assets/hub/` 以下の JSON か JS）で持つ。商品が増えて、管理画面から変えたくなったら Firestore（`hub_products/{productId}`）に移す。

```
{
  id: "study-course-xxx",
  kind: "plan" | "item",           // plan = サブスク / item = 買い切り
  name: { ja, ko, en, zh },
  prices: { JPY: {...}, KRW: {...} },   // Stripe の price ID を持つ
  regions: ["jp", "kr"],
  grants: { plan: "plus" } | { item: "study-course-xxx", months: 12 | null },
  requires?: { plan: "plus" },     // SK+ 会員だけ買える、など
  status: "draft" | "live" | "retired"
}
```

- 価格そのものは Stripe を正とする。サイト側は Stripe の price ID と表示用の文言だけ持つ。
- `retired` は新規に売らないだけ。すでに買った人の権利は残る。

### 権利（`hub_entitlements/{uid}` に足す）

```
{
  plans: { ... },            // 今のまま
  flags: [ ... ],            // 今のまま
  items: {
    "study-course-xxx": { until: Timestamp|null, source: "purchase"|"manual"|"invite", orderId, grantedAt }
  }
}
```

- `plan-core.js` に `itemStatus(ent, itemId)` を足す。`planStatus` と同じ形（期限なし = ずっと使える）にし、`can()` の `FEATURES` から `items: ["study-course-xxx"]` で参照できるようにする。
- 買い切りは**期限なしが基本**。受講期間つきの商品だけ `until` を入れる。

### 注文（`hub_orders/{orderId}`）

買い切りの記録と、返金・問い合わせの追跡に使う。

| フィールド | 意味 |
|---|---|
| `uid` | 買った人 |
| `productId` / `priceId` | 商品・価格 |
| `amount` / `currency` | 支払った額（Stripe の値） |
| `status` | `paid` / `refunded` / `disputed` |
| `stripeSessionId` / `stripePaymentIntentId` | Stripe 側の ID |
| `createdAt` / `refundedAt` | 日時 |

- サブスクの支払いの単位は、今の設計どおり `hub_subscriptions`。買い切りは `hub_orders`。どちらも、本人は読めるが書けない（書けるのは Worker だけ）。

## 5. Worker

`_subscription-design.md` 5 章の billing Worker を、そのまま商品の種類に対応させる。

| エンドポイント | 役割 |
|---|---|
| `POST /billing/checkout` | 商品 ID を受ける（プランの種類ではなく）。カタログで地域・購入条件を確かめ、Stripe Checkout を作る。サブスクは `mode: subscription`、買い切りは `mode: payment` |
| `POST /billing/portal` | Customer Portal（今のまま） |
| `POST /billing/webhook` | 署名確認→ `grants` に従って `plans` か `items` を書く |

追加で受ける Webhook:

- `checkout.session.completed`（`mode: payment`）: `hub_orders` を作り、`items` を付ける。
- `charge.refunded`: 注文を `refunded` にし、**`items` を外す**（返金の方針は 7 章）。
- `charge.dispute.created`: 権利を止めるか手動で判断する（通知だけ出す）。

注意:

- **サーバー側で必ず購入条件を確かめる**（地域、`requires`）。画面の出し分けだけに頼らない。
- 冪等にする（イベント ID を記録）。1 回の購入で 2 回権利が付かないように。
- 価格はクライアントから受けない。商品 ID から Worker が決める。

## 6. 画面

- **`/store/`**（新設）: 商品の一覧（プラン、講座、認定コンテンツ）。地域に合う商品だけ出す。ヘッダーの SK+ の近くに入口を置く。
- **商品ページ**: 内容、価格、買える条件、返金の条件、「購入」ボタン（Stripe Checkout へ）。
- **`/account/` の「購入したもの」欄**（新設）: 持っている権利（プランと買い切り）、注文の履歴、領収書（Stripe のリンク）。
- 各プロダクトは、今までどおり `canUse(user, "…")` を呼ぶだけ。買い切りの権利も同じ関数で判定する。
- `/plus/` と `plans/*` は今のまま残し、購入ボタンを `/store/` の商品ページに向ける。
- 多言語（ja / ko / en / zh）は既存の仕組みに合わせる。

## 7. 法務・運用（出す前に必要）

`_subscription-design.md` 7 章に加えて、買い切りのデジタルコンテンツ特有のもの。

- **返金の方針を商品の種類ごとに決める。** デジタルコンテンツは、提供開始後の返金を断る形が多い。日本の特定商取引法では、クーリング・オフの対象外だが、条件の明示が必要。購入前に見える場所に書く。
- 特定商取引法に基づく表記に、買い切りの商品の販売価格・引き渡し時期・返金条件を足す。
- 韓国向けは、電子商取引の表示・撤回の扱いが日本と違うので `_kr-legal-review.md` に足して確認する。
- 認定コンテンツを外部の制作者から預ける場合は、制作者との契約（権利、収益、取り消し）が要る。
- 領収書・インボイス: 免税事業者かインボイス登録をするかで書き方が変わる（未決）。
- 未成年が買う場合の扱い（Study は学生が使う）。保護者の同意が必要になる商品は、最初は **保護者・先生のアカウントで買って配る形**にするのが安全。
- 返金の窓口は support.sk-hub.jp に載せる。

## 8. 実装の順番

1. **SK+ の決済を先に通す**（`_subscription-design.md` 8 章。Stripe の準備、billing Worker、`/account/` のプラン欄、法務ページ）。ストアはこれの上に載せる。
2. 商品カタログ（コード内の定義）と、`checkout` を商品 ID 受けにする。SK+ だけが商品のストアを `/store/` に作る。
3. Y-FILTER. のプランを商品に足す（拡張機能のログイン・解放と一緒に）。
4. **買い切り**を足す: `items`、`hub_orders`、`mode: payment`、`charge.refunded`。最初の商品は 1 つ（Study の講座か認定コンテンツのどちらか）で試す。
5. `/account/` の「購入したもの」欄、領収書へのリンク。
6. 講座・認定コンテンツを増やす。
7. 需要が見えたら、外部の制作者・出品の仕組みを別の設計として考える。

## 9. 決めること（未決）

- **最初の買い切り商品は何か。** Study の講座か、認定コンテンツか（これで `items` の最初の形が決まる）。
- 「SK 認定」の定義と、外部制作者を入れるかどうか。
- 講座の期限（ずっと見られるか、期間つきか）と、返金の条件。
- ストアの名前と置き場所（`sk-hub.jp/store/` か、`store.sk-hub.jp` か）。
- 商品カタログを、コードで持ち続けるか、早めに Firestore と管理画面に移すか。
- 事業者としての扱い、消費税・インボイス（`_subscription-design.md` と共通）。
- 未成年への販売の扱い。
- 韓国の価格・表記・税。
- Worker の置き場所（sk-api に足すか、新しい billing Worker か。`_subscription-design.md` の未決と同じ）。

## 10. 今はやらないこと

- 出品者向けの画面・売上分配・源泉処理。
- 海外（日本・韓国以外）への販売。
- ポイント・クーポン・ギフト（需要が出てから。招待による SK+ 無料枠は今の `invite` の仕組みで足りる）。
- 学校・企業の一括購入（請求書払い・手動のまま。`_subscription-design.md` 10 章）。
