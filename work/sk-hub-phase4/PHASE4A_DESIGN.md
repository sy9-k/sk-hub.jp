# Phase 4-A：`hub-data` Worker 本体・公開系・認可の土台・掃除 Cron（設計メモ）

- 日付: 2026-12-30
- 実装: [`_workers/hub-data/`](../../_workers/hub-data/)（`src/worker.js`・`src/http.js`・`src/auth.js`・`src/housekeeping.js`・`wrangler.jsonc`・`worker.test.mjs`）
- 状態: **OPEN の PR まで。本番 deploy・`main` マージ・既存 D1/KV への書き込みは一切していない**（テストは `:memory:` の D1 シムとメモリの KV だけ）
- 前提（完了済み）: Phase 2（`auth.sk-hub.jp` 本番稼働・dual verify ヘルパ `_workers/auth/src/verify.js`）／Phase 3（D1 `sk-hub-data` 61 表・索引 39・7,431 行、KV `sk-hub-config` 3 キー `config/billing`・`config/maintenance`・`config/categories`、`schema.sql`・`housekeeping.sql`）
- 入力: [`06-migration-order.md`](../sk-hub-integration-audit/06-migration-order.md) Step 4・Step 5／[`SCHEMA_DESIGN.md`](../sk-hub-phase3/SCHEMA_DESIGN.md)／`_workers/hub-data/README.md`

## 0. この PR でやること・やらないこと

**やること**

- `_workers/hub-data/` に Worker 本体（`src/`・`wrangler.jsonc`）を実装
  - 公開系（未ログインで検証できるもの）: `config/maintenance`・`config/categories`・`viewPages`・`hub_blocklist`＋`hub_access_logs`・`contacts` POST・`hub_waitlist` POST
  - 認可の土台（ログイン必須・dual verify）: `config/developers`（`isDeveloper` 判定）・`hub_invites`（`invitedTo` 相当）・`hub_entitlements`・`config/billing`
  - ほかの Worker からサービスバインディングで聞くための `/internal/…`（`X-Internal-Key` = `INTERNAL_KEY`）
  - 掃除 Cron 9 本（`scheduled()` から `housekeeping.sql` と同文の SQL を実行、1 本 400 行まで）
  - `/health`、CORS（完全一致の許可 Origin）、セキュリティヘッダー（HSTS・nosniff・Referrer-Policy・`_workers/security-headers.test.mjs` 基準）
- 設計メモ（このファイル）と README・単体テスト（`worker.test.mjs`）の追加、`security-headers.test.mjs` への hub-data 追加

**やらないこと（この PR の範囲外）**

- **本番 deploy・`main` マージ・D1/KV への本番書き込み**
- **フロントの差し替え**（`assets/maintenance.js`・`frameworks/check-heavy.js`・`view/view.js` 等はまだ Firestore のまま。§7.2 の表は後続の段取り）
- **書き込み系 API**（`viewPages`・`hub_invites`・`hub_entitlements`・`config/*` の作成・更新・削除、管理画面用）→ Phase 4-B 以降
- `articles`（2026-12-29 に sk-support-chat D1 の `articles` へ一本化済み。ここには作らない・触らない）
- `accounts` 本体＋サブ（Step 6）・`hub_identities`・SK Study（Step 7）・Toolbox（Step 8）
- `support` / `admin` Worker の暫定 403 ガードの除去（§7.1 の手順は書いたが、コードはこの PR では変えない）

## 1. Worker の構成

| 項目 | 値 |
|---|---|
| Worker 名 | `sk-hub-data` |
| 公開アドレス（候補・**要 SK 確認**） | `data.sk-hub.jp`（`custom_domain: true`。ゾーン `sk-hub.jp` は同じ Cloudflare アカウント） |
| main | `src/worker.js`（`compatibility_date: 2025-09-01`） |
| D1 | binding `DB` → `sk-hub-data`（`b179836a-6720-45b9-95ee-970d7d6655dd`） |
| KV | binding `CONFIG` → `sk-hub-config`（`1c0fbdf1d69448cf98f0045b21bf93a0`） |
| vars | `AUTH_ISSUER=https://auth.sk-hub.jp`・`AUTH_AUDIENCE=sk-hub`・`FIREBASE_PROJECT=y-filter-systems`（`_workers/auth/src/verify.js` の既定値と同じ） |
| シークレット | `INTERNAL_KEY`（`/internal/…` 用の共有キー。未設定なら `/internal/…` は 503 not-configured。**未投入**・deploy 前に `wrangler secret put INTERNAL_KEY`） |
| レート制限 | `RATE_LIMIT`（namespace `2009`・30 回/分/IP）。公開 POST 3 経路（`contacts:`・`waitlist:`・`access-logs:` でキーを分ける） |
| Cron | `triggers.crons: ["0 * * * *"]`（1 時間ごと） |
| CORS | `ALLOWED_ORIGINS`（カンマ区切り・完全一致）で上書き可。未設定は `src/http.js` の `DEFAULT_ALLOWED_ORIGINS`（§6） |
| observability | `enabled: true`（ログはエラー種別・タスク名・行数だけ。値・メール・UA・トークンは出さない） |

| ファイル | 中身 |
|---|---|
| `src/worker.js` | ルーティング（公開・ログイン必須・internal）・各ハンドラ・`scheduled()` |
| `src/http.js` | JSON 応答・CORS・セキュリティヘッダー・入力の検証（メール・UUID・pageId・バイト数） |
| `src/auth.js` | `verifyAnyToken` による認証（dual verify）・`isDeveloper`（Firestore ルールの `isDeveloper()` 移植）・`/internal/…` のキー確認 |
| `src/housekeeping.js` | 掃除 9 本の SQL（`housekeeping.sql` と同文。`worker.test.mjs` が一致を確認）と `runHousekeeping()` |
| `wrangler.jsonc` | 上記のバインディング・Cron・レート制限 |
| `worker.test.mjs` | 単体テスト（Node 22 の `node:sqlite` `:memory:`・メモリ KV・使い捨て鍵・JWKS は fetch 差し替え・外部通信なし） |

## 2. エンドポイント一覧

エラー本文は `{ "error": "<code>" }`。JSON は `Content-Type: application/json; charset=utf-8`。特に書かない限り `Cache-Control: no-store`。

### 2.1 公開（ログイン不要）

| メソッド・パス | 何をする | 成功 | 主なエラー |
|---|---|---|---|
| `GET /`・`GET /health` | 稼働確認 | `200 { ok: true, service: "sk-hub-data" }` | `405 method` |
| `GET /config/maintenance` | KV `config/maintenance` の値をそのまま JSON で返す（camelCase・Timestamp は ms。ETL が入れた形） | `200` ＋ `Cache-Control: public, max-age=60` | `404 not-found`（キーなし）・`503 not-configured`（KV 未設定）・`500 server`（KV の JSON が壊れている） |
| `GET /config/categories` | KV `config/categories`（同上） | `200` ＋ `Cache-Control: public, max-age=60` | 同上 |
| `GET /view-pages/:pageId` | `view_pages` を 1 件。`pageId` は 16 進 64 文字。**`enabled = 1` かつ `expires_at` が NULL または未来のときだけ**返す（それ以外は 404。存在の有無を明かさない） | `200 { pageId, title, note, items, enabled: true, expiresAt, createdAt, updatedAt }`（`items` は配列に展開。**`password` 列は無い**）＋ `Cache-Control: private, max-age=60` | `404 not-found`（無い・無効・期限切れ・形式違い）・`503 not-configured` |
| `GET /view-pages/:pageId/docs/:docId` | `view_docs` の HTML を 1 件（`docId` は英小文字・数字 8〜24 文字）。ページが `viewable` のときだけ | `200 { pageId, docId, html, updatedAt }` ＋ `private, max-age=60` | `404 not-found`・`503 not-configured` |
| `GET /hub/blocklist/:supportId` | `hub_blocklist` に ID があればブロック。UUID（36 文字・大小どちらも可 → 小文字に正規化して照合） | `200 { blocked: true \| false }`（`reason` は返さない） | `400 invalid-support-id`・`503 not-configured` |
| `POST /hub/access-logs` | `hub_access_logs` に 1 件追加。本文 `{ uuid, page, referrer?, userAgent?, language?, status }`。`created_at` はサーバ時刻、`expire_at = created_at + 365 日`（クライアントの時刻は受け取らない）。`uuid` は小文字に正規化 | `201 { ok: true }` | `400 invalid-uuid / invalid-page / invalid-referrer / invalid-user-agent / invalid-language / invalid-status`・`413 too-large`（8KB 超）・`429 rate-limited`・`503 not-configured` |
| `POST /contacts` | `contacts` に 1 件追加。本文 `{ kind, product, message, email?, supportId?, userAgent?, language? }`。`Authorization: Bearer` があればトークンを確かめて `uid` をひもづける（不正トークンは 401 で追加しない） | `201 { ok: true, id, receipt }`（`receipt` = id の先頭 8 文字の大文字。`status = 'new'`・`expire_at` は NULL） | `400 invalid-kind / invalid-product / invalid-message / invalid-email / invalid-support-id / invalid-user-agent / invalid-language`・`401 no-token / invalid-token`・`413`・`429`・`503` |
| `POST /hub/waitlist` | `hub_waitlist` に 1 件追加。本文 `{ product, email }`（`product` = `study`・`office`・`yfilter`。`email` は小文字に正規化）。`entry_id = product + "__" + email`。登録済みなら追加せず `already: true` | `201 { ok: true, already: false }`／`200 { ok: true, already: true }` | `400 invalid-product / invalid-email`・`413`・`429`・`503` |

備考:

- `contacts` の `message` は 5〜2000 文字 かつ **UTF-8 で 2000 バイト以内**（旧 Firestore ルールの `size()` はバイト数。日本語だと約 660 字まで）。`email` は空でなければ `^[^@\s]+@[^@\s]+\.[^@\s]+$`・254 バイト以内。
- `hub_access_logs.page` は `^https?://` で始まる 512 バイト以内。
- `hub_waitlist.email` は `^[^\s@/]{1,64}@[^\s@/]{1,190}\.[^\s@/]{2,}$`・254 バイト以内（Firestore ルールと同じ）。
- 上記の 3 つの POST は `CF-Connecting-IP` をキーに `RATE_LIMIT` を 1 回ずつ呼ぶ（バインディングが無い・こけたときは止めない）。

### 2.2 ログイン必須（`Authorization: Bearer`・dual verify）

トークンは `_workers/auth/src/verify.js` の `verifyAnyToken` で確かめる。**新 Auth（auth.sk-hub.jp）の ES256 アクセストークン**と**Firebase の ID トークン（RS256）**の両方を受け付ける。匿名・旧 0F8・unknown・期限切れ・改ざん・リフレッシュ用（`token_use: "refresh"`）は 401。トークンなしは `401 no-token`、不正は `401 invalid-token`。

| メソッド・パス | 誰が | 何をする | 成功 | 主なエラー |
|---|---|---|---|---|
| `GET /config/billing` | ログイン中の人（どなたでも） | KV `config/billing` の値（`publicOpen` など） | `200` ＋ `Cache-Control: private, max-age=60` | `401`・`404 not-found`・`503 not-configured` |
| `GET /config/developers` | **開発者だけ** | `config_developers(id=1)` の `uids` | `200 { uids: [...] }` | `401`・`403 not-developer` |
| `GET /authz/developer` | ログイン中の人 | 自分のトークンから開発者か判定（`isDeveloper` API） | `200 { uid, isDeveloper: true \| false }` | `401` |
| `GET /authz/invite?product=study` | ログイン中の人 | `invitedTo(product)` 相当。`product` は `study`・`office`・`yfilter` | `200 { invited: true, product }`／`200 { invited: false, reason: "not-google" \| "not-invited", product }` | `401`・`400 invalid-product` |
| `GET /me/entitlements` | ログイン中の人 | `hub_entitlements/{自分の uid}` | `200 { entitlement: { uid, plans, flags, updatedAt } \| null }` | `401` |
| `GET /entitlements/:uid` | **本人か開発者だけ** | `hub_entitlements/{uid}` | `200 { uid, entitlement \| null }` | `401`・`403 forbidden`・`400 invalid-uid` |

### 2.3 ほかの Worker から（サービスバインディング・`X-Internal-Key`）

`Origin` ヘッダーは問わない（Worker 間の呼び出しには付かない）。`X-Internal-Key` が `env.INTERNAL_KEY` と一致しないとき 403、`INTERNAL_KEY` が未設定のとき 503 not-configured（閉じる方向）。値はログにもレスポンスにも出さない（定数時間比較）。

| メソッド・パス | クエリ | 返す |
|---|---|---|
| `GET /internal/authz/developer` | `uid`・`login_provider`（必須） | `200 { uid, isDeveloper }`（`login_provider` が管理者になれる手段でなければ false） |
| `GET /internal/authz/invite` | `email`・`product`・`login_provider`・`email_verified`（`true`/`1`） | `200 { invited, reason?, product }` |
| `GET /internal/entitlements/:uid` | — | `200 { uid, entitlement \| null }` |

## 3. 認証・認可マトリクス

| データ・判定 | 元の Firestore ルール | 新 API の判定 |
|---|---|---|
| `config/maintenance`・`config/categories` 読み | 誰でも `get`（ログイン不要） | 公開 `GET`（`public, max-age=60`） |
| `config/billing` 読み | 誰でも `get`（ルール L1406） | **ログイン必須** `GET /config/billing`（§8 の判断点 4） |
| `config/developers` 読み | `isAdmin() && uid in resource.data.uids` | `GET /config/developers` は開発者だけ。`GET /authz/developer` は自分のトークンで真偽だけ |
| `isDeveloper()` | `isAdmin() && uid in config/developers.uids` | `login_provider ∈ {google, github, microsoft, line, kakao, passkey, sso}`（＝`isAdmin()` 相当）かつ `uid ∈ config_developers.uids`。**`hub_id`（SK Hub ID のメール＋パスワード）・匿名・旧 0F8・unknown は false** |
| `viewPages/{pageId}`・`docs/{docId}` の `get` | `can('share.view') \|\| viewable(resource.data)`（`enabled == true && (expiresAt == null \|\| expiresAt > now)`） | 公開 `GET` は `viewable` のときだけ返し、それ以外は 404（一覧・`share.view` の管理読みは Phase 4-B）。**`password` はスキーマにもレスポンスにも無い** |
| `hub_blocklist/{supportId}` の `get` | `if true`（ID 直指定で誰でも） | 公開 `GET /hub/blocklist/:supportId` → `{ blocked }` だけ（`reason`・`created_by` は返さない）。一覧・追加・解除（開発者）は Phase 4-B |
| `hub_access_logs` の `create` | 誰でも 1 件（キーの限定・`createdAt` は ±10 分・`expireAt` ≤ 366 日） | 公開 `POST`。**`created_at` はサーバ時刻**、`expire_at = +365 日` をサーバで決める（クライアントの時刻・`expireAt` は受け取らない）。レート制限あり |
| `contacts` の `create` | 誰でも 1 件。`uid` は `isAdmin() && uid == auth.uid` のときだけ | 公開 `POST`。`Authorization` があれば `verifyAnyToken` で確かめた `uid` を入れる（**必須でない**）。`message` は文字数＋バイト数 |
| `hub_waitlist` の `create` | 誰でも 1 件（同じ人の 2 回目は不可＝更新できない） | 公開 `POST`。`INSERT OR IGNORE` で重複は `already: true`（200） |
| `invitedTo(product)` | Google ログイン＋メール確認済み＋`hub_invites/{email}` の products に `product` または `*` | `isGoogleLogin(principal)`（`login_provider === "google" && email_verified === true`。2026-12-30 Q6 の確定どおり）＋同じ照合。`GET /authz/invite` |
| `hub_entitlements/{uid}` の `get` | `isDeveloper() \|\| uid == auth.uid` | `GET /me/entitlements`（自分）・`GET /entitlements/:uid`（本人か開発者。それ以外 403） |

## 4. ほかの Worker から使う形（サービスバインディング）

### 4.1 しくみ

- 呼ぶ側の `wrangler.jsonc` に反映する（**この PR ではまだ足さない**）:

    ```jsonc
    "services": [{ "binding": "DATA", "service": "sk-hub-data" }]
    ```

- 呼ぶ側の secret に `INTERNAL_KEY`（data Worker と同じ値）を `wrangler secret put` で入れる（値は Vault の名前付きシークレットに保存し、リポジトリ・vars・ログには出さない）。
- 呼び方の例（呼ぶ側でユーザーのトークンを確かめたあと、`uid` と `login_provider` を渡す）:

    ```js
    const url = new URL("https://data.sk-hub.jp/internal/authz/developer");
    url.searchParams.set("uid", principal.uid);
    url.searchParams.set("login_provider", principal.loginProvider);
    const res = await env.DATA.fetch(new Request(url, { headers: { "X-Internal-Key": env.INTERNAL_KEY } }));
    const { isDeveloper } = await res.json(); // 200 のときだけ使う。それ以外（403/503/5xx）は false 扱い
    ```

- もう一つの形: 呼ぶ側がユーザーの `Authorization: Bearer` をそのまま付けて、公開の `/authz/developer`・`/authz/invite?product=`・`/me/entitlements` を `env.DATA.fetch` する（`INTERNAL_KEY` なしで済む。トークンの検証は data Worker が dual verify でやる。呼ぶ側で既に principal を持っているなら `/internal/…` のほうが 1 回の確認で済み、`login_provider` の判定も data Worker に一本化できる）。
- **判定の考え方**: `isDeveloper` の正（`config_developers.uids`）は D1 の 1 行。呼ぶ側でキャッシュしない（変わったら即時反映）。`/internal/…` の失敗（403・503・ネットワーク）はすべて「開発者ではない」に倒す。
- 呼ぶ側の都合で data Worker が止まっているときに管理者 API を開けたままにしたくないので、失敗は閉じる方向（deny）にする。

### 4.2 どの Worker が使うか（後続の段取りで置き換え）

| Worker | 今 | 置き換え後 |
|---|---|---|
| `_workers/support` | `src/api.js` の `handleAdmin` で、`verified.source === "auth"`（新 Auth の ES256）のとき 403 `not-developer` にしている（dual verify 設計 9.2 の暫定ガード）。Firebase の RS256 は本人のトークンで Firestore の `config/developers` を読んで確認 | `/internal/authz/developer`（または Bearer 転送で `/authz/developer`）で `isDeveloper` を判定し、RS256・ES256 とも同じ経路に。暫定ガードの 3 行を消す |
| `_workers/admin`（`invite-mail.js`） | ES256 のとき `verifyAnyToken` で本人確認のあと 403 `not-developer`（Step 5 待ち）。RS256 は Firestore の `config/developers` と `hub_invites/{email}` を本人のトークンで読む | 同じく `/internal/authz/developer` と `/internal/authz/invite?email=…&product=…`（招待メールは products を全部見るので、内部 API の応答の `products` を返す拡張が必要なら Phase 4-B で） |
| `_workers/billing` | サービスアカウントで Firestore の `config/developers` を読む（`isDeveloper(env, uid)`） | 任意。Step 11（billing の D1 化）で `/internal/authz/developer`・`/internal/entitlements/:uid` へ |
| `_workers/artichoke-adapter`・`sso`・`hub-id`・`pickle-bridge` | 各自の権限判定（変更なし） | 必要になったら同じ `/authz/developer` を使う |

## 5. 掃除 Cron（`scheduled()`）

- `wrangler.jsonc` の `triggers.crons: ["0 * * * *"]`（1 時間ごと）。Firestore 版（管理画面を開いたとき 12 時間に 1 回）より短い間隔で回し、残りを次の実行に持ち越す。
- `scheduled()` は `src/housekeeping.js` の `HOUSEKEEPING_TASKS` 9 本を順に `db.prepare(sql).run()` する。SQL は `housekeeping.sql` の DELETE 9 本と**同文**（`worker.test.mjs` がコメント・空白を除いて一致を確認。ずれたらテストが落ちる）。
- 1 本 400 行まで（`LIMIT 400`）。時刻は D1 の時計 `CAST(strftime('%s','now') AS INTEGER) * 1000`。
- 1 本こけても残り 8 本は流し、`errors` にタスク名だけを入れる。ログは `console.log("housekeeping", JSON.stringify(result))` の 1 行（`{ ok, tasks: { タスク名: 消えた行数 | null }, total, errors }`）。**値・メール・UA は出さない**。
- DB バインディングが無いときは `db-not-configured` を返して終わる（例外で落ちない）。

| # | タスク（`name`） | 表 | 条件 |
|---:|---|---|---|
| 1 | `contacts` | `contacts` | `expire_at < now` |
| 2 | `accessLogs` | `hub_access_logs` | `created_at < now − 365 日` |
| 3 | `adminLogs` | `admin_logs` | `expire_at < now` |
| 4 | `pairingCodes` | `pairing_codes` | `expires_at < now − 1 時間` |
| 5 | `teamInvites` | `team_invites` | `expires_at < now − 1 時間` |
| 6 | `requestsDecided` | `requests` | `decided_at < now − 7 日` |
| 7 | `requestsOld` | `requests` | `created_at < now − 30 日` |
| 8 | `devicesIdle` | `devices` | `reported_last_seen_at < now − 365 日` |
| 9 | `timetableInvites` | `timetable_invites` | `expires_at < now` |

9 本に入っていない期限付きデータ（`windows_logons` 10 分・`hub_access_logs.expire_at`・`teams/*/backups`）は `housekeeping.sql` のコメントどおり対象外（足すなら次の段階で）。

## 6. CORS・セキュリティヘッダー・レート制限

- **CORS**: `Origin` が `allowedOrigins(env)` に完全一致するときだけ `Access-Control-Allow-Origin` ほかを付ける（`Vary: Origin`）。許可外の `Origin` は 403 `origin`（CORS ヘッダーなし）。`Origin` なし（curl・Worker 間）は CORS ヘッダーなしで通す。プリフライト `OPTIONS` は 204。
  - 既定（`DEFAULT_ALLOWED_ORIGINS`）: `https://sk-hub.jp`・`https://www.sk-hub.jp`・`https://account.sk-hub.jp`・`https://admin.sk-hub.jp`・`https://support.sk-hub.jp`・`https://develop.sk-hub.jp`・`https://status.sk-hub.jp`・`https://yeorm.sk-hub.jp`・`https://obang.sk-hub.jp`
  - 上書き: vars `ALLOWED_ORIGINS`（カンマ区切り・完全一致）
  - 許可メソッド `GET, POST, OPTIONS`・許可ヘッダー `Authorization, Content-Type`・`Access-Control-Max-Age: 600`
- **セキュリティヘッダー**（すべての応答。エラー・プリフライトも）: `Strict-Transport-Security: max-age=31536000; includeSubDomains`・`X-Content-Type-Options: nosniff`・`Referrer-Policy: strict-origin-when-cross-origin`（`_workers/security-headers.test.mjs` の基準。hub-data の `/health` と `OPTIONS` も同テストに追加して確認）
- **レート制限**: `RATE_LIMIT`（namespace 2009・30 回/分/IP）を公開 POST の 3 経路でだけ使う（キー `contacts:<ip>`・`waitlist:<ip>`・`access-logs:<ip>`。IP は `CF-Connecting-IP`）。超えたら `429 { error: "rate-limited" }`。バインディングが無い・例外のときは止めない（auth/support と同じ）。
- **ログ**: 失敗は `console.error("hub-data-failed", <message 先頭 80 文字>)`、Cron は `console.log("housekeeping", <JSON>)` だけ。トークン・メール・本文・`INTERNAL_KEY` は出さない。

## 7. 後続の段取り（この PR では変更しない）

### 7.1 `support` / `admin` の暫定 403 ガードを外す手順

1. **この PR をマージ・deploy**（SK の確認後）: `sk-hub-data` の deploy、`INTERNAL_KEY` の投入、`data.sk-hub.jp` の疎通確認（`/health`・`/config/maintenance`・`/authz/developer`）。
2. **呼ぶ側の下ごしらえ**（1 Worker ずつ、影響の小さい順）:
   - `_workers/support` の `wrangler.jsonc` に `services: [{ binding: "DATA", service: "sk-hub-data" }]`、secret `INTERNAL_KEY` を `wrangler secret put`。
   - `src/api.js` の `handleAdmin` で `if (verified.source === "auth") return json(403, { error: "not-developer" }, cors);` を消し、`verified`（`{ uid, loginProvider }` を持つ）で `env.DATA` の `/internal/authz/developer?uid=…&login_provider=…` を呼ぶ `checkDeveloperNew()` に差し替える。Firebase（RS256）経路も同じ新しい確認に寄せると、Firestore の `config/developers` 読み（`checkDeveloper`）を消せる。
   - `_workers/admin` の `src/invite-mail.js` も同じ: ES256 のときの `return json({ error: "not-developer" }, 403); // Step 5 … 待ち` を消し、`/internal/authz/developer` と `/internal/authz/invite` で確認する。
   - どちらも、新 API が 403/503/タイムアウトのときは「開発者ではない」（403 `not-developer`）に倒す。
   - テスト（`_workers/support/test.mjs`・`_workers/admin/invite-mail.test.mjs`）に、ES256 の開発者トークンで管理 API が通る・非開発者は 403・data Worker が失敗したら 403 の 3 ケースを足す。
3. **フロントのトークン切替（Step 6 以降）**: 管理画面（`admin.sk-hub.jp`）やサポートチャットの管理 API が新 Auth の ES256 トークンを送るようになったあとで、暫定ガードを外した deploy を出す（順番は deploy → 新 Auth 切替。それまでは Firebase のままでも従来どおり動く）。
4. **ロールバック**: 呼ぶ側の Worker を 1 つ前に戻すだけ（data Worker は独立）。

### 7.2 フロントの差し替え表（Step 12 の最終スイッチで行う。この PR ではまだ Firestore のまま）

| フロント（リポジトリ内） | いまの Firestore | 差し替え先 |
|---|---|---|
| `assets/maintenance.js` L22 | `config/maintenance` | `GET https://data.sk-hub.jp/config/maintenance`（CSP `connect-src` に追加） |
| `status/src/targets.js` L85 | `config/categories`（サーバー側） | `GET /config/categories` |
| `admin/settings/settings.js` L20・`admin/dashboard.js` L120 | `config/categories` | `GET /config/categories` |
| `view/view.js` L72・`view/view-core.js` | `viewPages/{id}`・`docs/{docId}`・`private/admin` | `GET /view-pages/:id`・`GET /view-pages/:id/docs/:docId`（メモの読み書きは Phase 4-B） |
| `frameworks/check-heavy.js` L43・L96 | `hub_blocklist/{uuid}`・`hub_access_logs` POST | `GET /hub/blocklist/:uuid`・`POST /hub/access-logs` |
| `toolbox/naming/index.html` L228（`support/contact/contact.js` は停止済み） | `contacts` POST | `POST /contacts` |
| `assets/hub/invite.js` L70・L82 | `hub_invites/{email}`・`hub_waitlist` POST | `GET /authz/invite?product=`・`POST /hub/waitlist` |
| `assets/hub/plan-core.js` L174（`assets/hub/plan.js`） | `hub_entitlements/{uid}` | `GET /me/entitlements`（Worker からは `/internal/entitlements/:uid`） |
| `admin/shared/admin.js` L419・`admin/settings/settings.js` | `config/developers` | `GET /authz/developer`（自分）・`GET /config/developers`（一覧は開発者） |
| `admin/plans/plans.js` L61・L91 | `config/billing` | `GET /config/billing` |
| `_workers/billing` L293・L299 | `config/developers`・`config/billing`（SA） | `/internal/authz/developer`・`GET /config/billing`（Step 11 で） |

- CSP（`connect-src`）に `https://data.sk-hub.jp` を足すのと、Service Worker のキャッシュ除外は Step 12 の R-10・R-11 と同時。この PR では触らない。
- `articles` は対象外（sk-support-chat D1 に一本化済み）。`admin/shared/housekeeping.js` の手動掃除画面は Cron に置き換わる（画面の去就は管理画面の Step 10 で）。

## 8. デプロイ前に SK の確認が要る判断点

| # | 論点 | いまの実装（案） | 確認したいこと |
|---:|---|---|---|
| 1 | 公開ドメイン・Worker 名 | `data.sk-hub.jp`・`sk-hub-data` | この名前でよいか（DNS は deploy で自動作成。別名にしたいなら `wrangler.jsonc` の `routes` と docs の URL を差し替え） |
| 2 | CORS の許可 Origin | `DEFAULT_ALLOWED_ORIGINS` の 9 オリジン（§6）＋ `ALLOWED_ORIGINS` で上書き | この 9 つでよいか。外部（旧 `sy9-k.github.io`・Y-FILTER 拡張の `chrome-extension://`・`office.sk-hub.jp`）から呼ばせるなら追加が必要（拡張は Origin が `chrome-extension://<id>` になるので、対応するなら別扱い） |
| 3 | レート制限 | 30 回/分/IP を 3 経路で共有（namespace 2009） | この値でよいか（`contacts`・`hub_waitlist` は旧フォームも 1 分に 1 回の自前クールダウンあり。`access-logs` は `sessionStorage` で同じページ・判定は 1 回だけ送っていた） |
| 4 | `config/billing` の読み | **ログイン必須**（Phase 4-A の指示どおり） | 旧 Firestore ルールは `allow get: if docId == 'billing'`（公開 GET）。ログイン必須でよいか（公開に戻すなら `handleBillingConfig` を公開経路に移すだけ。billing Worker はサーバー側読みなので今は影響なし・フロント `admin/plans/plans.js` はログイン中のみ読む） |
| 5 | お問い合わせの文字数 | 文字数 5〜2000 **かつ UTF-8 2000 バイト以内**（旧 Firestore ルールの `size()` に合わせた） | 日本語で約 660 字までになる。画面の「2000 字」表示に合わせて文字数だけの上限（2000 字）にするか |
| 6 | `INTERNAL_KEY` | 未投入。deploy 前に Vault の名前付きシークレットから `wrangler secret put INTERNAL_KEY` | 名前付きシークレット名（例 `SK_HUB_DATA_INTERNAL_KEY`）と投入の段取り |
| 7 | Cron の間隔 | 1 時間ごと（`0 * * * *`） | この間隔でよいか（Firestore 版は管理画面を開いたとき 12 時間に 1 回） |
| 8 | 書き込み系 API（管理画面用） | この PR には含めない | Phase 4-B に分けることでよいか（`viewPages` の保存・`hub_invites` の追加削除・`hub_entitlements` の付与・`config/*` の更新・`hub_blocklist` の追加削除・`contacts`/`hub_access_logs` の管理読み） |

## 9. テスト・検証の結果（2026-12-30、Node 22.24.0）

| 実行 | 結果 |
|---|---|
| `node _workers/hub-data/worker.test.mjs`（新規） | **ALL PASSED (228 checks)** |
| `node _workers/hub-data/test.mjs`（既存・スキーマ） | ALL PASSED (172 checks) |
| `node _workers/hub-data/scripts/etl.test.mjs`（既存・ETL） | ALL PASSED (225 checks) |
| `node _workers/security-headers.test.mjs`（hub-data の `/health`・`OPTIONS` を追加） | all tests passed |
| 既存 Worker テスト（auth・support・billing・sso・hub-id・pickle-bridge・artichoke-adapter・status・admin invite-mail・plan） | すべて通過（変更なし） |
| `wrangler deploy --dry-run`（`_workers/hub-data`、`env -u CLOUDFLARE_API_TOKEN`、wrangler 4.172.1） | 成功（Total Upload 41.60 KiB / gzip 9.39 KiB。bindings: `CONFIG` KV・`DB` D1・`RATE_LIMIT`・vars 3） |

`worker.test.mjs` が確かめること:

1. `/health` の本文・セキュリティヘッダー・405・404（env なしでも 200）
2. CORS（許可 Origin のプリフライト 204・ACAO・Vary・メソッド・ヘッダー、許可外 403、`ALLOWED_ORIGINS` の上書き）
3. `config/maintenance`・`config/categories`（KV の値・キャッシュ・キーなし 404・壊れた JSON 500・KV なし 503）
4. 限定公開ページ（有効・無期限は 200、無効・期限切れ・無い・形式違いは 404、`password` が無い、doc の可視判定）
5. ブロックリスト（true/false・大文字 UUID・不正 400・reason を返さない）
6. アクセスログ POST（挿入・サーバ時刻・+365 日・小文字化・各種 400・413・429 で挿入なし・バインディングなしでも 201）
7. お問い合わせ POST（匿名・ES256・Firebase RS256 で uid が入る・不正/期限切れトークン 401 で挿入なし・各種 400・バイト上限・省略項目）
8. 順番待ち POST（新規 201・重複 200 already・小文字化・不正 400・429）
9. 認可の土台: トークンなし/不正/偽造/期限切れ/refresh 用/匿名 401、`isDeveloper`（ES256・Firebase、`hub_id` は false、空の `config_developers` で false）、`/config/developers`、`/config/billing`
10. 招待: `invitedTo`（Google＋確認済み・products・`*`・未確認・GitHub・未登録・不正 product、Firebase トークンも）
11. `hub_entitlements`: 自分の分・無い人 null・本人/開発者の読み・他人 403
12. `/internal/…`: キーなし/違い 403・未設定 503・developer/invite/entitlements の各判定・必須パラメータ 400
13. Cron: `housekeeping.sql` と 9 本の SQL の一致、期限切れだけ消えて有効・猶予内・NULL が残る、消えた行数 9 とログに値が出ない、400 行上限（450 → 50 → 0）、1 本こけても他が流れて `errors` に名前だけ、DB なしでも落ちない
