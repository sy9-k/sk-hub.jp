# Phase 5-A 設計メモ：既存 Worker 6 本の Firestore 参照を data.sk-hub.jp の内部 API へ切替

## 1. 目的と範囲

既存 Worker（sk-billing / sk-hub-id / sk-sso / sk-artichoke / sk-support / sk-admin）の Firestore 参照を、data.sk-hub.jp（sk-hub-data）の `/internal/*` API へ切り替える。Auth 側（Identity Toolkit の accounts:lookup・signInWithPassword・プロジェクト管理 lookup/update、カスタムトークン署名）は当面残置する（データ側だけを切り替える）。

この PR は OPEN のまま止める。本番デプロイ・マージ・本番データ書き込み・secret 投入は行わない（デプロイ前提は §6）。

レビュー（PR #260〜#268）で見つかった High 指摘 6 件（auth refresh ローテーション競合、Firebase disabled 無効化が新 Auth 経路で効かない、DELETE /me/account の削除範囲不足、Study クラス閲覧の許可分岐バイパス、スタッフコード消費競合、一括作成の非原子性）は既存コード側の指摘であり、本 Phase 5-A の切替はこれらを悪化させない。修正は別 PR とする（§7）。

## 2. 棚卸しと置換マッピング

| Worker | Firestore アクセス点（現行） | 置換先（内部 API） |
|---|---|---|
| sk-billing | config/developers 読み（isDeveloper） | GET /internal/authz/developer?uid=&login_provider= |
| sk-billing | config/billing 読み（readBilling） | GET /internal/config/billing（新規） |
| sk-billing | accounts/{uid}.region（regionOf） | GET /internal/accounts/:uid → account.region |
| sk-billing | hub_subscriptions runQuery（findSubscriptions） | GET /internal/subscriptions?ownerId=&limit=（新規） |
| sk-billing | hub_subscriptions/{id} 読み（subscriptionMeta 保存済み参照） | GET /internal/subscriptions/:id（新規） |
| sk-billing | hub_subscriptions/{id} 全体書換（subscriptionFields） | PUT /internal/subscriptions/:id（既存） |
| sk-billing | 決済失敗時の status パッチ（patchDoc） | PATCH /internal/subscriptions/:id（新規） |
| sk-billing | hub_entitlements 読んで重ねて書く（writeEntitlement） | GET /internal/entitlements/:uid → マージ → PUT /internal/entitlements/:uid（既存） |
| sk-billing | hub_billing_events 冪等チェック・記録 | GET /internal/billing-events/:eventId → PUT /internal/billing-events/:eventId（既存） |
| sk-billing | Identity Toolkit accounts:lookup（lookup / verifyUser） | 残置（Auth 側）。ただし verifyUser に login_provider を返すよう拡張する |
| sk-hub-id | accounts/{uid} 存在確認（docExists） | GET /internal/accounts/:uid → account != null |
| sk-hub-id | hub_identities 読み（readIdentity） | GET /internal/identities/:id（既存。ISO↔ms 変換はアダプタ境界） |
| sk-hub-id | hub_identities 書込（writeIdentity） | PUT /internal/identities/:id（既存。ISO↔ms 変換） |
| sk-hub-id | hub_identities 削除（deleteIdentity） | DELETE /internal/identities/:id（既存） |
| sk-hub-id | hub_identities email 一覧（runQuery） | GET /internal/identities?email=&limit=50（既存） |
| sk-hub-id | Identity Toolkit 管理 lookup・カスタムトークン署名 | 残置（Auth 側。SA スコープから datastore を外せる） |
| sk-sso | accounts/{uid} 読み（readAccount.services） | GET /internal/accounts/:uid → Object.keys(account.services \|\| {}) |
| sk-sso | datastore 用 accessToken | 削除可（カスタムトークン署名は残置） |
| sk-artichoke | accounts/{uid} 存在確認（firestoreDocExists、呼出しは accounts のみ） | GET /internal/accounts/:uid → account != null（accountExists を新設し shadow.js の呼出しを更新） |
| sk-artichoke | hub_identities/{uid}.accountUid（readHubIdentityAccountUid） | GET /internal/identities/:id → identity.accountUid |
| sk-artichoke | adminLookup / adminUpdatePassword / adminRevoke / signInWithPassword / customToken | 残置（Auth 側） |
| sk-support | checkDeveloper（本人のトークンで config/developers を読む） | 検証済み principal ベースで GET /internal/authz/developer。失敗時は閉じる（403 not-developer） |
| sk-support | api.js の「source==="auth" は 403」ガード | 撤去（新 Auth トークンの開発者も通る） |
| sk-admin | ES256 時の早期 403（invite-mail.js） | 撤去し verifyAnyToken で両系を検証 → 内部 authz/developer → 新規 invites API |
| sk-admin | hub_invites/{email} 読み（本人のトークン） | GET /internal/invites/:email（新規）→ { invite, products } |

## 3. hub-data へ新規追加する内部 API（5 本）

いずれも既存様式（checkInternal → dbMissing → 検証 → `{error:code}`）に従う。キー未設定は 503、誤りは 403。

1. `GET /internal/config/billing` → `{ publicOpen, updatedAt(ms|null), updatedBy }`。KV `config/billing` を読む。欠落時は既定値 `{publicOpen:false, updatedAt:null, updatedBy:""}` を 200 で返す（旧 readBilling と同じ意味）。KV バインディングが無ければ 503。
2. `GET /internal/subscriptions?ownerId=&limit=` → `{ subscriptions: [subscriptionView] }`（updated_at DESC）。ownerId 必須、limit 既定 5・最大 500。
3. `GET /internal/subscriptions/:id` → `{ subscriptionId, subscription|null }`（現状 PUT/DELETE のみで単体 GET が無いため追加）。
4. `PATCH /internal/subscriptions/:id` → `{status?, updatedBy?}` を部分更新し、updated_at はサーバで入れる。無ければ 404。決済失敗時のパッチ（status=past_due）をそのまま移すため。
5. `GET /internal/invites/:email` → `{ email, invite:{email,products,createdAt,createdBy,mailedAt}|null, products }`。admin 招待メールがプロダクト一覧を必要とするため（既存 /internal/authz/invite は真偽のみで不足）。

## 4. 共有 data-client 方針

- `_workers/hub-data/src/data-client.js` を新設し、各 Worker から相対 import する（`_workers/auth/src/verify.js` の相対 import 前例に従う）。
- `env.DATA`（サービスバインディング）があれば `env.DATA.fetch` を使い、無ければ `fetch("https://data.sk-hub.jp")` に `X-Internal-Key` ヘッダーを付ける。両経路とも同じパス・メソッド・本文で呼ぶ。
- 失敗時は例外を投げる（呼び出し側の既存の try/catch が 500 に倒す形を保つ）。秘密値はログに出さない。
- テストは `env.DATA` スタブ（X-Internal-Key ヘッダーを検証するもの）に寄せる。既存テストの global fetch 差し替え方式は、Firestore 分岐を DATA スタブに置き換えて維持する。

## 5. 挙動変更点（意図したもの）

- billing の開発者判定：旧実装は uid リストのみで provider 無関係だったが、hub-data の isDeveloper は admin 系 provider（google/github/microsoft/line/kakao/passkey/sso）必須のため、hub_id ログインの開発者は false になる。Firestore ルールの isDeveloper() とは一致する。verifyUser が login_provider を返すよう拡張し、Firebase 側は google.com→google 等の写像を行う（normalizeFirebasePrincipal と同じ写像）。
- support / admin：新 Auth（ES256）トークンの開発者も通るようになる（従来は Step 5 待ちで 403）。Firebase provider 表記の写像（google.com→google、password→hub_id）が必要。
- hub-id：identity-core.js の形は ISO 文字列時刻のまま無変更。ISO↔ms 変換は hub-id Worker のアダプタ境界（readIdentity/writeIdentity の内部）で行う。identities 一覧の上限は 50（内部 API の LIST_LIMIT_MAX）。
- billing の webhook 冪等：GET で存在確認してから処理し、最後に PUT する形は現行と同等（内部 billing-events は INSERT OR IGNORE で冪等）。

## 6. デプロイ前提（PR には含めない運用作業）

1. sk-hub-data と対象 6 Worker へ同一値の INTERNAL_KEY を `wrangler secret put` で投入する（値はリポジトリに置かない）。
2. 対象 6 Worker の wrangler.jsonc へ `services: [{ binding: "DATA", service: "sk-hub-data" }]` を追加する（本 PR では設定を追加するが、secret 投入と deploy は運用側）。
3. ロールバックは Worker 単位で可能（dual verify と同様、旧版へ戻すだけ）。

## 7. レビュー High 指摘（別 PR 送り）

- Auth refresh ローテーションの非原子性（`_workers/auth/src/sessions.js` の UPDATE に旧 hash の CAS が無く、影響行数も未確認。同時リクエストで両方成功しうる）。
- Firebase の無効化（disabled）が新 Auth 経路で効かない（exchange が accounts:lookup をせず JWT 検証のみ、各 Worker が disabled:false 固定、refresh も無効化チェックなし）。
- `DELETE /me/account` が accounts と notices しか消さず study/toolbox/malu/nagi 等が残る。
- Study `GET /study/classes/:cid` の許可条件に余分な分岐があり isClassLegacyOwner（学校スタッフ必須）を回避できる。
- スタッフコード利用でコードだけ消費され必須行が作られない競合。
- 名簿・プロファイル一括作成が 25 件ずつ別 batch で非原子的。

## 8. テスト方針

- hub-data：新規内部 API 5 本のテスト（キー無し 403・未設定 503・正常系・検証エラー）を worker.test.mjs / phase4d.test.mjs の様式で追加。
- 各 Worker：Firestore モックを DATA スタブに置き換え、X-Internal-Key ヘッダー検証と「firestore.googleapis.com を呼ばないこと」を含める。既存テストは全通過を維持する。
- `env -u CLOUDFLARE_API_TOKEN wrangler deploy --dry-run` で対象 Worker を確認する（読み取りのみの dry-run）。
