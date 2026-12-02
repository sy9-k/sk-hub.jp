# SK+ の基盤（判定の仕組みと手動付与）

`_` で始まるので公開されない。2026-12-02。`_subscription-design.md` の 4 章（データ構造）の最小の実装。決済（Stripe）は未実装。

## 1. できたもの

| もの | 場所 |
|---|---|
| 判定のコード（純粋、import なし） | `assets/hub/plan-core.js` |
| ブラウザ用（読み込み＋キャッシュ 60 秒） | `assets/hub/plan.js` |
| 管理画面「プランの付与」 | `admin/plans/`（https://admin.sk-hub.jp/plans/、ナビ「ユーザー」の中） |
| アカウント画面の「プラン」欄 | `account/index.html`・`_build/pages/account.html`（項目・概要タイル）、`account/account-page.js`（`renderPlan`） |
| 各ページからのリンク | `assets/site.js`（プロダクトのメニュー・アカウントのメニューに SK+ / プランを追加） |
| Firestore ルール（`hub_entitlements`） | y-filter リポジトリ `systems/firestore.rules`（**deploy は未**） |
| 判定のテスト | `_workers/admin/plan-test.mjs`（`node _workers/admin/plan-test.mjs`） |

## 2. データ: `hub_entitlements/{uid}`

```
{
  plans: {
    plus:    { until: Timestamp|null, source: "manual"|"invite"|"subscription", canceled?: bool, note?, grantedAt, grantedBy },
    teacher: { ...同じ }
  },
  flags: ["mcp"],      // 招待の旗。今は mcp だけ
  updatedAt
}
```

- 入っていないプラン = Free。ドキュメントがなくても Free。
- 読めるのは本人と開発者。書けるのは開発者（管理画面）だけ。決済をつなぐときは Worker（サービスアカウント）が同じ形で書く。
- 設計メモの `plus: true` のような平らな形ではなく、プランごとに期限と出どころを持つ形にした（SK+ と先生で期限が別になるため）。

## 3. 期限と解約後

`planStatus(ent, plan)` の状態:

| 状態 | 意味 | 使える |
|---|---|---|
| none | Free | × |
| active | 期限内（期限なしを含む） | ○ |
| ending | 期限内で、解約の予約あり（`canceled: true`） | ○ |
| grace | 期限は過ぎたが猶予中 | ○ |
| expired | 切れた | × |

- 猶予（`GRACE_MS`）: 購読（`subscription`）は 3 日。手動・招待は 0（期限ぴったりで切れる）。
- 解約は「期限まで使える」。Webhook で `canceled: true` にするだけで、期限が来れば自動で切れる（切れたときの書き込みはいらない）。
- 解約後もデータは消さない。使えなくなるだけ（再開したら元通り）。

## 4. 機能ごとのゲート

`plan-core.js` の `FEATURES`（「サービス.機能」）。条件は足すだけで増やせる。

```js
"study.voice":      { plans: ["plus"] }
"study.history":    { plans: ["plus"] }
"study.class-plus": { plans: ["teacher"] }
"mcp":              { plans: ["plus"], regions: ["jp","kr"], flag: "mcp" }
```

- `plans`: どれかが使えればよい / `regions`: アカウントの地域（`accounts/{uid}.region`）がこの中 / `flag`: `flags` に入っている。
- `can(ent, feature, { region })` → `{ ok, reason }`。reason は `region` → `plan` → `invite` の順に最初の不足を返す（止めたときの案内用。MCP 設計メモ 3 章の順）。地域が空（未設定）で `regions` がある機能は止める。
- 招待フラグは `hub_entitlements.flags` に持つ（`hub_invites` の products は招待メール・早期アクセス用で、そのまま）。将来、招待メールの PRODUCTS に MCP を足すときは `hub_invites` から旗に反映する。
- 地域は日本・韓国のみの機能は `regions`、招待制は日本・韓国だけという決定はこの 2 つで表せる。

### プロダクトごとの構成（Free と SK+）

`plan-core.js` に 3 つ。`_subscription-design.md` 2 章の表がもと。

- `FEATURES`: 判定する機能（Study の声・履歴・多言語、Office の共有リンク管理、MALU の履歴同期・単語帳・Study への送り込み、Nagi の長期統計・同期、Hub の先行利用・優先サポート、MCP、先生のクラス拡大）。
- `LIMITS`: 数で決まる上限。`office.collab-people`（Free 3 人・SK+ 無制限）、`office.files`（Free 20 件・SK+ 無制限）。**数字は仮**。`limitOf(ent, key)` で読む。
- `CATALOG`: プロダクト別の比較表（Free の内容と SK+ の内容）。SK+ のページ（`/plus/`、`plus/plus.js`）の「プロダクトごとの違い」が、これをそのまま描く（アカウント画面には出さない）。
- 新しい特典を足すときは、`FEATURES`（か `LIMITS`）に足し、`CATALOG` に行を足す。テストが「表の行が判定にある」ことを確かめる。

## 5. 使い方

ブラウザ（各サービスのページ）:

```js
import { canUse, myPlan } from "/assets/hub/plan.js";
const r = await canUse(user, "study.voice");   // { ok, reason }
```

Worker（MCP など）: 同じ `plan-core.js` を import する（wrangler が束ねる）。本人の ID トークンで読む（`invite-mail.js` と同じ方式。ルールがトークンを確かめる）。

```js
import { fetchEntitlement, can } from "../../../assets/hub/plan-core.js";
const { ent, region } = await fetchEntitlement(uid, idToken);
const r = can(ent, "mcp", { region });          // ツール呼び出しのたびに判定する
```

- 出し分けはあくまで画面のため。守るデータは、ルール・Worker でも判定する。
- MCP のように ID トークンを持たない経路（OAuth のトークン）は、Worker にサービスアカウントを持たせて読む形になる（そのときは `fetchEntitlement` の読み方だけ差し替える）。

## 6. 手動付与（admin.sk-hub.jp/plans/）

- UID を入れる（アカウントを探す画面でコピー。`?uid=` でも開く）。いまの状態・付与・外す・MCP の旗が 1 画面。
- 付与: プラン（SK+ / 先生）、期間（30 日・90 日・1 年・期限なし・日付）、メモ。同じプランがあれば置きかえ。
- すべて操作の記録（`plan.grant` / `plan.revoke` / `plan.flag`）に残る。
- 下に、プランか旗が付いているアカウントの一覧（500 件まで）。

## 7. 決済のつなぎ口（中身は未作成）

- Worker が Webhook で `hub_entitlements.plans.plus` を `source: "subscription"`、`until: currentPeriodEnd`、`canceled: cancelAtPeriodEnd` で書く。**判定側は変更不要**。
- `hub_subscriptions`（支払いの単位）は、決済をつなぐときに足す。

## 8. 動作確認の手順

1. ルールの deploy（**2026-12-02 に済み**。y-filter リポジトリ `systems/` で `firebase deploy --only firestore:rules --project y-filter-systems`。テストは `npm run test:entitlements`・`npm test` がともに通った）。ルールを変えたら、同じ手順でやり直す。
2. 開発者アカウントで https://admin.sk-hub.jp/plans/ を開く（ナビの「プランの付与」。sk-hub.jp に push してから最大 1 分）。
3. 自分の UID を入れて「開く」→ いまのプランは Free。
4. 「SK+」「30 日」で付ける → 「使える」になる。
5. sk-hub.jp の任意のページのコンソールで:
   ```js
   const { canUse, myPlan } = await import("/assets/hub/plan.js");
   const { watchAccount } = await import("/assets/hub/account.js");
   // ログイン済みの user を取って
   await canUse(user, "study.voice");   // → { ok: true }
   await canUse(user, "mcp");           // → { ok: false, reason: "region" or "invite" }
   ```
   （60 秒のキャッシュがある。すぐ見るときは `clearPlanCache()`）
6. 「外す」→ `canUse(user, "study.voice")` が `{ ok:false, reason:"plan" }` に戻る。
7. 期限切れ: 日付で明日以前を選べないので、Firestore コンソールで `until` を過去にして確かめる。
8. 判定のロジックだけは `node _workers/admin/plan-test.mjs` で確かめられる（確認済み: 17 件すべて通る）。

## 9. まだ確かめていないこと

- アカウント画面の「プラン」欄（ログインが要るため未確認。構文チェックのみ。ko・zh・en の訳は未追加で、文言は日本語のまま出る）。
- 管理画面の画面そのもの（ログインが要るため、ブラウザでは未確認。構文のチェックのみ）。
- Firestore ルールは deploy 済み・エミュレータのテストも通った（`entitlements.test.mjs` 15 件）。ただし y-filter リポジトリ側の変更（ルール・テスト・package.json）は未コミット。
- Worker から `plan-core.js` を import した deploy。

## 10. 次にやること

- ルールのテストを追加して deploy。
- Study の「SK の声」（`tts` Worker）に、`study.voice` の判定を入れる。
- 決済（`_subscription-design.md` 8 章の 1・3）。
