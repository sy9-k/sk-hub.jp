# Phase 4-B：`hub-data` Worker に `accounts` 本体・`notices`・`hub_identities` API を追加（設計メモ）

- 日付: 2026-12-30
- 実装: [`_workers/hub-data/`](../../_workers/hub-data/)（`src/accounts.js`・`src/identities.js`・`src/worker.js`・`src/http.js`・`worker.test.mjs`）
- 状態: **OPEN の PR まで。本番 deploy・`main` マージ・本番 D1/KV/Firestore への書き込み・既存 Worker・フロントの変更は一切していない**（テストは `:memory:` の D1 シムとメモリの KV だけ）
- 前提（完了済み）: Phase 2（`auth.sk-hub.jp`・dual verify ヘルパ）／Phase 3（D1 `sk-hub-data` 61 表・`schema.sql`・7,431 行）／Phase 4-A（`hub-data` Worker 本体: 公開系・認可の土台・掃除 Cron、PR #265）
- 入力: [`06-migration-order.md`](../sk-hub-integration-audit/06-migration-order.md) Step 6・6b／[`02-collections.md`](../sk-hub-integration-audit/02-collections.md)／[`SCHEMA_DESIGN.md`](../sk-hub-phase3/SCHEMA_DESIGN.md)／[`PHASE4A_DESIGN.md`](../sk-hub-phase4/PHASE4A_DESIGN.md)／Firestore ルール原本 `/workspace/downloads/firestore-rules-prod-2026-12-26.txt` の `match /accounts/{uid}`（L104–356）／`assets/hub/account.js`・`account/account-page.js`・`_workers/hub-id/`・`_workers/artichoke-adapter/`・`_workers/sso/`

## 0. この PR でやること・やらないこと

**やること**

- `_workers/hub-data/src/` に **accounts 本体（`accounts` 表）と notices（`notices` 表）**の API を追加
  - 本人（dual verify Bearer）: `GET/POST/PATCH/DELETE /me/account`・`GET /me/notices`・`POST /me/notices/seen`・`DELETE /me/notices/:noticeId`
  - 開発者（dual verify Bearer + `isDeveloper`）: `GET /accounts`・`POST /accounts/:uid/notices`、本人か開発者: `GET /accounts/:uid`
- **`hub_identities` 表**の API を `/internal/…`（`X-Internal-Key`）に追加（Worker 間のみ。クライアント向け・開発者向けの経路は作らない）
- `accounts` を内部から読む `/internal/accounts/:uid`（hub-id の `docExists`、sso の `services`、artichoke-adapter の存在確認の置き換え用）
- CORS の許可メソッドを `GET, POST, PATCH, PUT, DELETE, OPTIONS` に拡張（`src/http.js`）。`http.js` に `isValidUid`・`isBoundedString`・`rateLimitKey`・`rateLimitByIp` を追加（既存の IP レート制限は `rateLimitByIp` に移しただけで挙動は同じ）
- 設計メモ（このファイル）・README の追記・単体テストの追加（`worker.test.mjs` 14〜18 節）

**やらないこと（この PR の範囲外）**

- **本番 deploy・`main` マージ・本番 D1/KV/Firestore への書き込み**
- **フロントの差し替え**（`assets/hub/account.js`・`account/account-page.js`・管理画面・各アプリはまだ Firestore のまま。§7 の表は後続の段取り）
- **既存 Worker の変更**（`hub-id`・`artichoke-adapter`・`sso` はまだ Firestore を読む。§7.1）
- **スキーマ変更**（`schema.sql` は変えていない。§2.3）
- **アプリ固有のサブコレクション**（下表）と **決済**（`hub_subscriptions`・`hub_entitlements` 等）・**管理画面用の書き込み API**（`viewPages` の保存等）

### 0.1 スコープ境界（`schema.sql`・`02-collections.md` と照合）

| 区分 | コレクション（表） | このフェーズ | 理由・行き先 |
|---|---|---|---|
| **4-B（この PR）** | `accounts/{uid}`（`accounts`） | **含む** | 本体。作成・読み・部分更新・削除 |
| | `accounts/{uid}/notices/{noticeId}`（`notices`） | **含む**（brief の `account_notifications` に相当する実表はこれ） | アカウントのお知らせ。本人の一覧・未読・既読・削除、開発者の作成 |
| | `hub_identities/{identityUid}`（`hub_identities`） | **含む**（internal のみ） | SK Hub ID ↔ SK Hub Account の対応表。Worker 間だけで読む（§6） |
| **4-C（SK Study）** | `accounts/*/studyRecords`・`studyClasses`・`studyStaff`・`studyOrgs`（`study_records`・`study_class_links`・`study_staff_links`・`study_org_links`） | 含めない | ルール上は本人だけだが、Study の本体（`studyClasses` 等）の認可と同時に移す。Study のフェーズ |
| **4-D（Toolbox）** | `accounts/*/toolbox/*`（`toolbox_docs`・`toolbox_keys`） | 含めない | 暗号文の同期（`sync-core.js` の runTransaction 相当）。Toolbox のフェーズ |
| **他アプリ** | `accounts/*/maluWords`・`malu/history`（`malu_words`・`malu_history`）／`accounts/*/nagi/data`（`nagi_data`） | 含めない | MALU・Nagi 各アプリのデータ。アプリ側の API 切替と同じ段階（4-E 以降） |
| **Phase 6 で削除** | `accounts/*/search3958/*/items`（`search3958_items`） | 含めない | 移行しない（スキーマにも作らない）。Phase 6 で削除予定 |
| **Y-FILTER / 端末 / 時間割** | `teams`・`devices`・`requests`・`pairingCodes`・`teamInvites`・`timetable*` | 含めない | Step 8・9・10（アプリ・管理画面） |
| **決済** | `hub_entitlements`（4-A で読取のみ済み）・`hub_subscriptions`・`hub_billing_events` 等 | 含めない | Step 11（billing Worker の D1 化） |
| **管理系の書き込み** | `viewPages` の保存・`hub_invites` の追加削除・`hub_blocklist` の追加削除・`config/*` の更新・`contacts` の管理読み | 含めない | Phase 4-B の「accounts 本体・hub_identities」に絞る（4-A の判断点 8）。後続の管理画面フェーズ |

- brief に例示のあった `account_consents`・`account_links`・`service_consents` は `schema.sql` に存在しない（規約の同意は `accounts.terms_version`／`terms_agreed_at`、サービスの接続は `accounts.services_json`）。新設しない。
- アカウントの**エクスポート**（`account/account-page.js` L1755–1830）は、本体＋notices 以外に malu・nagi・study・toolbox・teams/devices を含む 1 ファイルなので、4-B では専用 API を作らない。§7.2 のとおり、全サブが API 化された後（Step 12 のフロント切替時）にクライアントが各 API を集める形にする（または集約 API を別途追加する）。

## 1. Worker の構成（4-A からの追加）

| ファイル | 中身 |
|---|---|
| `src/accounts.js`（新規） | accounts 本体・notices のハンドラと検証（`/me/account`・`/me/notices`・`/accounts`・`/internal/accounts/:uid`） |
| `src/identities.js`（新規） | `hub_identities` の internal ハンドラ（GET 1 件・GET email 検索・PUT upsert・DELETE） |
| `src/worker.js`（更新） | ヘッダーコメント更新、内部経路と認証経路の追加。認証経路は `matchAuthRoute()` の対応表（パス → 許可メソッド・ハンドラ）に整理。4-A の既存ハンドラはそのまま |
| `src/http.js`（更新） | `corsHeaders` の許可メソッド拡張、`isValidUid`・`isBoundedString`・`byteLength`・`rateLimitKey`・`rateLimitByIp` を追加 |
| `worker.test.mjs`（更新） | 14〜18 節を追加（§9） |
| `README.md`（更新） | §12 に Phase 4-B の要点を追記 |

- バインディング・vars・Cron・セキュリティヘッダー・`wrangler.jsonc` は 4-A から**変更なし**。
- レート制限: 既存の `RATE_LIMIT`（namespace 2009・30 回/分）を、**`/me/*` の書き込み系**（POST/PATCH/DELETE）で uid ごとに 1 回呼ぶ（キー `account-write:<uid>`）。読み取りと `/accounts/:uid/notices`（開発者の一斉送信で uid ごとに呼ぶ）には付けない（§3.4）。

## 2. データモデルとスキーマ

### 2.1 表と Firestore の対応（ETL 済みの形をそのまま使う）

| 表 | 元 | 主キー | 形 |
|---|---|---|---|
| `accounts` | `accounts/{uid}` | `uid` | `terms_version`・`terms_agreed_at`(ms)・`created_at`(ms)・`region`・`profile_json`・`settings_json`・`services_json`・`notices_seen_at`(ms|null)・`seen_json` |
| `notices` | `accounts/{uid}/notices/{noticeId}` | `(uid, notice_id)` | `kind`(reply/info)・`title`・`body`・`contact_id`(null可)・`created_at`(ms)。索引 `idx_notices_uid_created(uid, created_at DESC)` |
| `hub_identities` | `hub_identities/{identityUid}` | `identity_uid` | `account_uid`(null可)・`kind`・`email`(小文字)・`email_verified`(0/1)・`status`(active/disabled)・`created_at`・`updated_at`・`last_sign_in_at`(null可)。索引 `idx_hub_identities_account_uid`・`idx_hub_identities_email` |

- JSON 列の中身は ETL と同じ形（Firestore の map をそのまま JSON にし、**中の Timestamp も ms の数値**）: `profile = { name?, avatar?, color? }`・`settings = { lang?, malu?, qrdrop? }`・`services = { <key>: { connectedAt, historySync? } }`・`seen = { tz, ids, at }`。
- レスポンスは列名を camelCase にし、JSON 列は**パースして**返す（`accountView`）。無い列は `null`。
- 時刻はすべて **整数ミリ秒**（hub-data の他の表と同じ）。Firestore の `Timestamp` はフロント差し替え時に ms として扱う。

### 2.2 `accountView`・`noticeView`・`identityView`

```jsonc
// accountView（GET /me/account → { account }、GET /accounts/:uid → { account }、GET /internal/accounts/:uid → { uid, account }）
{
  "uid": "…", "termsVersion": "2026-10-14", "termsAgreedAt": 1798000000000, "createdAt": 1797900000000,
  "region": "jp" | null,
  "profile": { "name": "…", "avatar": "letter", "color": "teal" } | null,
  "settings": { "lang": "ja", "malu": "…", "qrdrop": "…" } | null,
  "services": { "malu": { "connectedAt": 1797950000000 } } | null,
  "noticesSeenAt": 1798000000000 | null,
  "seen": { "tz": "Asia/Tokyo", "ids": ["…"], "at": 1798000000000 } | null
}
// noticeView（id = notice_id）
{ "id": "…", "kind": "reply" | "info", "title": "…", "body": "…", "contactId": "…" | null, "createdAt": 1798000000000 }
// identityView（internal のみ）
{ "identityUid": "…", "accountUid": "…" | null, "kind": "hub_id", "email": "…", "emailVerified": true,
  "status": "active", "createdAt": 1797900000000, "updatedAt": 1798000000000, "lastSignInAt": 1798000000000 | null }
```

### 2.3 スキーマ変更: **なし**（理由）

- 必要な列はすべて Phase 3-B の `schema.sql` に揃っている（`accounts` 10 列・`notices` 7 列・`hub_identities` 9 列）。不足列なし。
- 索引も追加しない: 一覧の並び（`notices` の `uid, created_at DESC`）は既存の `idx_notices_uid_created` が使える。`hub_identities` の `email`・`account_uid` 検索も既存索引がある。開発者用の `GET /accounts`（`created_at DESC`）は実測 25 行のフルスキャンで足りる（索引を足すと `test.mjs` の「索引 39 個ちょうど」の更新も要るため、必要になるまで足さない）。
- `hub_identities.kind` にはスキーマの CHECK が無いので、**Worker 側で列挙を検証**する（`hub_id`・`google`・`github`・`line`・`kakao`・`passkey`。`_workers/hub-id/src/identity-core.js` の `IDENTITY_KINDS` と同じ）。
- 文字数の CHECK（SQLite の `length()` は**文字数**）は Firestore ルールの `size()`（**UTF-8 バイト数**）より緩い。Worker がルールと同じ**バイト数**で検証するので、DB の CHECK に当たることはない。

## 3. エンドポイント一覧

エラー本文は `{ "error": "<code>" }`。JSON は `Content-Type: application/json; charset=utf-8`、`Cache-Control: no-store`。特に書かない限り認証は `Authorization: Bearer`（dual verify: 新 Auth の ES256 と Firebase の RS256。匿名・旧 0F8・unknown・期限切れ・偽造・リフレッシュ用は 401）で、トークンなし `401 no-token`・不正 `401 invalid-token`。DB バインディングなしは `503 not-configured`。

### 3.1 本人（`principal.uid` のアカウントだけ）

| メソッド・パス | 何をする | リクエスト | 成功 | 主なエラー |
|---|---|---|---|---|
| `GET /me/account` | 自分のアカウントを 1 件 | — | `200 { account: AccountView \| null }`（未作成は null） | `401`・`503` |
| `POST /me/account` | アカウントを作る（規約への同意の記録）。`createdAt`・`termsAgreedAt` は**サーバ時刻** | `{ termsVersion, region? }`（他のキーは拒否） | `201 { account }` | `400 invalid-field / invalid-terms-version / invalid-region`・`409 already-exists`・`413 too-large`（4KB 超）・`429`・`503` |
| `PATCH /me/account` | 部分更新（下の 2 形のどちらか） | `{ termsVersion }` 単独 ／ `{ profile?, settings?, region?, connect?, disconnect?, seen? }` | `200 { account }` | `400 no-fields / invalid-field / terms-exclusive / invalid-terms-version / invalid-profile / invalid-settings / invalid-region / invalid-service / invalid-service-list / conflict-service / invalid-seen`・`401`・`404 no-account`・`409 conflict`・`413`（32KB 超）・`429`・`503` |
| `DELETE /me/account` | アカウントを削除。**accounts の行と notices を 1 つの batch で消す** | — | `200 { ok: true }` | `401`・`404 no-account`・`429`・`503` |
| `GET /me/notices?limit=30` | 自分のお知らせ（新しい順、`created_at DESC, notice_id ASC`）と未読数 | `limit` 1〜100（既定 30） | `200 { notices: NoticeView[], unread, noticesSeenAt }`（アカウント未作成でも `[]`・0） | `400 invalid-limit`・`401`・`503` |
| `POST /me/notices/seen` | お知らせを開いた印（`notices_seen_at` = サーバ時刻） | 本文なし | `200 { ok: true, noticesSeenAt }` | `401`・`404 no-account`・`429`・`503` |
| `DELETE /me/notices/:noticeId` | 自分のお知らせを 1 件消す（`noticeId` 1〜128 文字） | — | `200 { ok: true }` | `400 invalid-notice-id`・`401`・`404 not-found`・`429`・`503` |

`PATCH /me/account` の各項目（Firestore ルールの検証を写したもの。上限はすべて **UTF-8 バイト数**）:

| 項目 | 形・検証 | 保存先 |
|---|---|---|
| `termsVersion` | 文字列・20 バイト以内。**ほかの項目と同時に送れない**（`terms-exclusive`）。`terms_agreed_at` = サーバ時刻 | `terms_version`・`terms_agreed_at` |
| `profile` | オブジェクト。キーは `name`（文字列・40 バイト以内）・`avatar`（`google`/`letter`）・`color`（`blue`/`green`/`amber`/`violet`/`pink`/`teal`）だけ。全体を置き換え | `profile_json` |
| `settings` | オブジェクト（空は不可）。キーは `lang`（`ja`/`en`/`zh-CN`/`zh-TW`/`ko`）・`malu`（文字列・4000 バイト以内）・`qrdrop`（同）。送ったキーだけ既存に重ねる | `settings_json` |
| `region` | `jp`/`kr`/`cn`/`tw`/`eu`/`global` | `region` |
| `connect` / `disconnect` | サービスのキーの配列（重複不可・同じキーを両方に入れると `conflict-service`）。キーは `yfilter`・`malu`・`nagi`・`toolbox`・`study`・`saetab`・`zhisight`・`zhiboxsummary`。connect は `{ connectedAt: サーバ時刻 }` を入れる（既存の `historySync` は置き換わる＝Firestore の `services.<key>` への更新と同じ）。disconnect はキーを消す | `services_json` |
| `seen` | `{ tz, ids }`（`tz` 文字列・64 バイト以内、`ids` 5 件以下・各 1〜64 バイトの文字列）。`at` はサーバ時刻。**クライアントの `at` は拒否**（`invalid-seen`） | `seen_json` |

### 3.2 開発者（dual verify + `isDeveloper`。開発者でなければ `403 not-developer`）

| メソッド・パス | 誰が | 何をする | 成功 | 主なエラー |
|---|---|---|---|---|
| `GET /accounts/:uid` | **本人か開発者** | アカウントを 1 件 | `200 { account }` | `400 invalid-uid`・`401`・`403 forbidden`（他人・非開発者）・`404 not-found`・`503` |
| `GET /accounts?limit=50&before=&beforeUid=` | 開発者だけ | 一覧（`created_at DESC, uid ASC`）。続きは末尾の `nextBefore`・`nextBeforeUid` を付けて呼ぶ | `200 { accounts: AccountView[], nextBefore, nextBeforeUid }`（続きが無ければ null） | `400 invalid-limit / invalid-before`・`401`・`403 not-developer`・`503` |
| `POST /accounts/:uid/notices` | 開発者だけ | お知らせを作る（宛先の `accounts` が実在すること）。`created_at` はサーバ時刻、`id` は UUID | `201 { notice: NoticeView }` | `400 invalid-uid / invalid-field / invalid-kind / invalid-title / invalid-body / invalid-contact-id`・`401`・`403 not-developer`・`404 no-account`・`413`（16KB 超）・`503` |

- `POST /accounts/:uid/notices` の本文は `{ kind: "reply"|"info", title, body, contactId? }`。`title` 1〜120 バイト・`body` 1〜5000 バイト・`contactId` 64 バイト以内（すべて UTF-8 バイト数）。
- 開発者は**他人のお知らせを読めない**（Firestore ルールも `isAdmin() && request.auth.uid == uid`＝本人だけ）。一覧・削除の開発者向け経路は作らない。
- `GET /accounts` の `limit` は 1〜200（既定 50）。`before`（ms）だけでもよいが、`before` と `beforeUid` の両方を付けると `created_at` が同じ行でも取りこぼさない。

### 3.3 ほかの Worker から（`X-Internal-Key` = `env.INTERNAL_KEY`。Origin は問わない）

キーなし・違いは `403 forbidden`、`INTERNAL_KEY` 未設定は `503 not-configured`（4-A と同じ `checkInternal`。定数時間比較）。値はログ・レスポンスに出さない。

| メソッド・パス | クエリ・本文 | 返す | 主なエラー |
|---|---|---|---|
| `GET /internal/accounts/:uid` | — | `200 { uid, account: AccountView \| null }`（存在確認にも使う） | `400 invalid-uid`・`403`・`503` |
| `GET /internal/identities/:identityUid` | — | `200 { identityUid, identity: IdentityView \| null }` | `400 invalid-uid`・`403`・`503` |
| `GET /internal/identities?email=&limit=` | `email` 必須（小文字化して照合）・`limit` 1〜50（既定 20） | `200 { identities: IdentityView[] }`（`created_at ASC, identity_uid ASC`） | `400 invalid-email / invalid-limit`・`403`・`503` |
| `PUT /internal/identities/:identityUid` | `{ kind?, email, emailVerified?, accountUid?, status?, createdAt?, lastSignInAt? }`（他のキーは拒否。**`updatedAt` はサーバ時刻**） | 新規 `201` ／ 置き換え `200`、`{ identity, created }` | `400 invalid-uid / invalid-field / invalid-kind / invalid-email / invalid-email-verified / invalid-account-uid / invalid-status / invalid-created-at / invalid-last-sign-in-at`・`403`・`413`（4KB 超）・`503` |
| `DELETE /internal/identities/:identityUid` | — | `200 { ok: true }` | `400 invalid-uid`・`403`・`404 not-found`・`503` |

- `PUT` は hub-id の `writeIdentity`（updateMask で全項目を書く）と同じ**作成または置き換え**。既定値: `kind = "hub_id"`・`emailVerified = false`・`status = "active"`・`accountUid = null`・`lastSignInAt = null`。`createdAt` を省略したときは新規なら今・既存なら今の `created_at` を残す。`updatedAt` は常にサーバ時刻。
- `email` は小文字化して保存（表の CHECK `email = lower(email)`）し、形は `^[^\s@/]{1,64}@[^\s@/]{1,190}\.[^\s@/]{2,}$`・254 バイト以内（`http.js` の `isValidEmail`。hub-id の `isValidEmail` と同じ形）。
- UID の検証（`isValidUid`）: 1〜128 文字・`/` を含まない・`.` / `..` でない・`__…__` でない（`_workers/auth/src/claims.js` と同じ）。

### 3.4 レート制限

- 既存の `RATE_LIMIT` バインディング（namespace 2009・30 回/分）を、`/me/account`（POST・PATCH・DELETE）・`/me/notices/seen`（POST）・`/me/notices/:id`（DELETE）で **uid ごとに 1 回**呼ぶ。キーは `account-write:<uid>`（IP ではなく uid）。
- 超えたら `429 { error: "rate-limited" }`（書き込みは行われない）。バインディングが無い・例外のときは止めない（4-A と同じ）。
- `/accounts/:uid/notices`（開発者）には付けない: 一覧（`GET /accounts`）を回して uid ごとに送る一斉送信があり、30 回/分/uid の上限だと止まってしまうため。認可（`isDeveloper`）で守る。

## 4. 認可マトリクス（Firestore ルールとの比較）

| データ・操作 | 元の Firestore ルール（L104–219） | 新 API の判定 | 同等性・差分 |
|---|---|---|---|
| `accounts/{uid}` の get | `isOwner()`（`request.auth.uid == uid && (isAdmin() \|\| isOf8())`） | `GET /me/account` はトークンの `uid` の行だけ。`GET /accounts/:uid` は `uid == principal.uid` か `isDeveloper` | 同等。旧 0F8 は 2026-12-20 の方針で dual verify（`verifyAnyToken`）が匿名・unknown と一緒に拒否する（切替はしない）。SK Hub ID（`hub_id`）は旧ルールでも `sso` クレームで `isAdmin()` 相当だったので従来どおり本人 |
| `accounts` の list | `isDeveloper()` | `GET /accounts` は `isDeveloper` だけ | 同等（`isDeveloper` は 4-A の移植: 管理者ログイン手段＋`config_developers.uids`。`hub_id` は false） |
| `accounts` の create | `isOwner()` ＋ キーは `createdAt,termsVersion,termsAgreedAt,region` だけ＋`createdAt == request.time`＋`validTerms`＋`validRegion` | `POST /me/account`。`createdAt`・`termsAgreedAt` はサーバ時刻、本文は `termsVersion`・`region` だけ受け付ける（`createdAt` 等を送ると `invalid-field`） | 同等（クライアント時刻を受け取らない） |
| `accounts` の update（規約の同意し直し） | `affectedKeys` が `termsVersion,termsAgreedAt` だけ＋`termsAgreedAt == request.time` | `PATCH { termsVersion }`（単独のみ。他と混ぜると `terms-exclusive`）。`terms_agreed_at` はサーバ時刻 | 同等（2 本の `allow update` の分岐を `terms-exclusive` で再現） |
| `accounts` の update（その他） | `affectedKeys` ⊆ `profile,settings,noticesSeenAt,services,seen,region`＋各 valid 関数。`noticesSeenAt == request.time` または不変、`seen.at == request.time` | `PATCH { profile?, settings?, region?, connect?, disconnect?, seen? }`。時刻はすべてサーバ時刻。`noticesSeenAt` は `POST /me/notices/seen` に分けた | 同等。`noticesSeenAt` を PATCH に入れると「時刻を変えない更新」との区別が面倒なので専用の経路にした（`noticesSeenAt` を PATCH に送ると `invalid-field`） |
| `accounts` の delete | `isOwner()` | `DELETE /me/account`。accounts と notices を batch で削除 | 同等＋α（notices の一括削除は旧コードではクライアントが別途やっていた）。サブ（malu・nagi・study・toolbox・teams 等）は各フェーズで |
| `notices` の get/list/delete | `isAdmin() && request.auth.uid == uid` | `GET /me/notices`・`DELETE /me/notices/:id` は自分の行だけ（`WHERE uid = principal.uid`） | 同等（他人の noticeId を指定しても 404 で何も起きない） |
| `notices` の create | `isDeveloper()` ＋ `exists(accounts/uid)` ＋ キーは `kind,title,body,contactId,createdAt` ＋ kind ∈ reply/info ＋ title 1〜120 バイト・body 1〜5000 バイト・contactId ≤64 バイト ＋ `createdAt == request.time` | `POST /accounts/:uid/notices`（開発者のみ）。宛先の accounts が無ければ `404 no-account`。`created_at` はサーバ時刻 | 同等 |
| `notices` の update | `allow update: if false` | 経路なし（405/404） | 同等 |
| `hub_identities` | ルールに `match` なし（全拒否。Worker が SA で読み書き） | `/internal/identities…`（`X-Internal-Key`）のみ。クライアント・開発者向け経路は作らない | 同等（クライアントからは読めない） |

- **文字列の長さ**: ルールの `size()` は UTF-8 バイト数。Worker も同じくバイト数で見る（`isBoundedString`）。`profile.name` の 40 バイト上限（brief の `displayName` 等の制約）もここで担保。
- **時刻**: `request.time` に相当するものはすべて `Date.now()`（サーバ時刻）。クライアントから `termsAgreedAt`・`createdAt`・`seen.at`・`updatedAt` などを受け取らない。
- **更新の原子性**: Firestore の `updateDoc` はフィールドパス単位のマージ。D1 は JSON 列の部分更新がないので、**行を読んで計算し、読んだ値と同じときだけ書く CAS**（`WHERE uid = ? AND terms_version IS ? AND …`）で最大 3 回やり直す。全部負けたら `409 conflict`（同時更新で片方の変更を消さない）。
- **`DELETE /me/account` と `hub_identities`**: 現行の Firestore でも accounts を消しても `hub_identities` は残り、hub-id の `/exchange` が `relink`（または `identity_uid == accountUid` なら `create-account`）として扱う。同じ挙動にする（触らない）。§8 の判断点 4。

## 5. 実装の要点

- **ルーティング**: `worker.js` の `matchAuthRoute(path)` がパス → `{ methods, handle }` を返す。該当経路で許可外のメソッドは `405 { error: "method" }`（`Allow` ヘッダー付き）、経路自体が無ければ `404 not-found`。認証（dual verify）は経路が当たってから 1 回だけ行う。
- **パスの順序**: `/me/notices/seen` を `/me/notices/:noticeId` より先に判定（`DELETE /me/notices/seen` は `405 Allow: POST`）。`/accounts/:uid` は `[^/]+` なので `/accounts/:uid/notices` とはぶつからない。
- **URL のデコード**: パラメータは `decodeURIComponent` し、失敗したら `invalid-uid`／`""` 扱い（`invalid-notice-id`）。
- **入力の大きさ**: `POST /me/account` 4KB・`PATCH /me/account` 32KB・`POST /accounts/:uid/notices` 16KB・`PUT /internal/identities/:uid` 4KB。超えたら `413 too-large`、JSON が壊れていたら `400 bad-request`（`readJson`）。
- **`accountView` の JSON 列**: 壊れていても `null` に倒して 500 にしない（`parseObject`）。
- **ログ**: 追加のログ出力はしない（4-A の `hub-data-failed` と `housekeeping` の 2 本だけ）。メール・UID の値・本文は出さない。
- **CORS**: 許可メソッドに `PATCH, PUT, DELETE` を追加（`Access-Control-Allow-Headers` は `Authorization, Content-Type` のまま）。許可外 Origin は従来どおり 403（新経路も `handle()` 冒頭の Origin 検査を通る）。

## 6. `hub_identities` と `sk-hub-auth` の `auth_identities` の関係・整合性方針

| 表 | 置き場所 | 何の対応か | キー |
|---|---|---|---|
| `hub_identities` | D1 `sk-hub-data`（`data.sk-hub.jp`） | **SK Hub ID（Firebase Auth のメール＋パスワードのユーザー `identity_uid`）→ SK Hub Account の UID**（＋Google/GitHub/LINE/Kakao/パスキーを将来載せる想定の `kind`）。今は 2 行（どちらも `hub_id`） | `identity_uid` |
| `auth_identities` | D1 `sk-hub-auth`（`auth.sk-hub.jp`） | **新 Auth の OAuth ログイン（provider = google / github / microsoft）＋ subject → `account_uid`** | `(provider, subject)` |

- **別物として持つ（統合しない）**。役割が違う: `hub_identities` は「SK Hub ID の Firebase ユーザーがどの SK Hub Account に結びつくか」（hub-id ブローカーが使う）、`auth_identities` は「外部プロバイダのアカウントがどの SK Hub Account か」（新 Auth のログインが使う）。
- **正は今のところ `hub_identities`**（SK Hub ID ↔ Account の結びつき）。新 Auth の ES256 トークンは `login_provider: "hub_id"` を載せられるが、`auth_identities` に `provider = "hub_id"` を入れる移植はまだしていない（`_workers/auth/src/identities.js` の provider は google / github / microsoft のみ）。
- **UID の関係**: SK Hub ID 単体で作り始めたアカウントは `identity_uid == account_uid`（hub-id の `/create-account`）。既存 SK Hub Account にパスワードを足した人は `identity_uid`（Firebase の別ユーザー）≠ `account_uid`。両方ある。
- **整合性の約束（このフェーズで守るもの）**:
  1. `hub_identities.account_uid` は `accounts.uid` への参照（外部キーは無い）。存在しない account を指す行は「未連携と同等」として hub-id が `relink` に倒す（現行と同じ）。
  2. `account_uid` の変更・`status = disabled` は Worker（`/internal/identities/:uid`）経由でのみ行い、クライアントからは触れない。
  3. `identity_uid`・`account_uid` は UID の形（`isValidUid`）を検証してから書く。
  4. `email` は小文字・254 バイト以内（表の CHECK と同じ）。
- **将来の切替・同期の案（この PR ではやらない）**: 新 Auth が SK Hub ID のログインを担うようになったら、`auth_identities` に `provider = "hub_id"`（subject = `identity_uid`）を足し、`hub_identities` から一方向に写す（冪等な ETL）。その間は `hub_identities` を正とし、`auth_identities` 側は読み取り専用の鏡にする。Firebase Auth の SK Hub ID ユーザー自体をやめる時点で、`hub_identities` は `auth_identities` に吸収して退役させる。それまでは hub-id Worker の Firestore 読みを `/internal/identities…` に置き換えるだけに留める（§7.1）。

## 7. 後続の段取り（この PR では変更しない）

### 7.1 既存 Worker の差し替え（Phase 4-B の後続。1 Worker ずつ）

| Worker | 今（Firestore） | 置き換え後（`services: [{ binding: "DATA", service: "sk-hub-data" }]` ＋ secret `INTERNAL_KEY`） |
|---|---|---|
| `_workers/hub-id` | `readIdentity`（GET）・`writeIdentity`（PATCH）・`deleteIdentity`（DELETE）・`findMatchingAccountUid` の `runQuery`（email）・`docExists(accounts/uid)` | `GET /internal/identities/:uid`・`PUT /internal/identities/:uid`・`DELETE /internal/identities/:uid`・`GET /internal/identities?email=`・`GET /internal/accounts/:uid`（`account !== null`）。時刻は ISO 文字列 ↔ ms の変換をする（Firestore のコードは今 ISO 文字列で扱っている） |
| `_workers/artichoke-adapter` | `firebase.js` L258 の `hub_identities/{identity_uid}` GET | `GET /internal/identities/:identity_uid` |
| `_workers/sso` | `readAccount`（accounts/{uid} の services のキー） | `GET /internal/accounts/:uid` の `account.services` のキー（`account === null` なら 404 no-account） |
| `_workers/billing` | accounts.region 等（Step 11 でまとめて） | `GET /internal/accounts/:uid` |

- 呼ぶ側は失敗（403・503・5xx・タイムアウト）を「見つからない」に倒す（4-A §4.1 と同じ）。差し替え後も Firebase のコードは残さず、1 Worker ずつテストを足して切り替える。
- どの Worker の `wrangler.jsonc` にも、この PR では `DATA` バインディングを足さない。

### 7.2 フロントの差し替え表（Step 12 の最終スイッチ。この PR ではまだ Firestore のまま）

| フロント | いまの Firestore | 差し替え先 |
|---|---|---|
| `assets/hub/account.js` `watchAuth` L1080・`backgroundSync` L1116 | `getDoc(accounts/{uid})` | `GET /me/account` |
| `assets/hub/account.js` `register` L1136/L1144 | `setDoc(accounts/{uid})` | `POST /me/account`（`{ termsVersion, region? }`） |
| `assets/hub/account.js` `agreeLatestTerms` L1150 | `updateDoc({ termsVersion, termsAgreedAt })` | `PATCH /me/account`（`{ termsVersion }`） |
| `assets/hub/account.js` `saveProfile` L69 | `updateDoc({ profile })` | `PATCH /me/account`（`{ profile }`） |
| `assets/hub/account.js` `saveRegion` L117 | `updateDoc({ region })` | `PATCH /me/account`（`{ region }`） |
| `assets/hub/account.js` `connectService` L194 / `disconnectService` L201 | `updateDoc({ "services.<key>": … / deleteField() })` | `PATCH /me/account`（`{ connect: [key] }` / `{ disconnect: [key] }`） |
| `assets/hub/account.js` `syncSettings` L902・`saveLanguage` L914 | `updateDoc({ "settings.<key>": … })` | `PATCH /me/account`（`{ settings: { … } }`） |
| `assets/hub/account.js` `countUnread` L937–943・`markNoticesSeen` L945 | `getCountFromServer(notices)`・`updateDoc({ noticesSeenAt })` | `GET /me/notices`（の `unread`）・`POST /me/notices/seen` |
| `assets/hub/account.js` `recordSeen` L965 | `updateDoc({ seen: { tz, ids, at } })` | `PATCH /me/account`（`{ seen: { tz, ids } }`） |
| `account/account-page.js` 一覧 L754・削除 L856・再読込 L1261/L1743 | `getDocs(notices)`・`deleteDoc(notices/{id})`・`getDoc(accounts/{uid})` | `GET /me/notices`・`DELETE /me/notices/:id`・`GET /me/account` |
| `account/account-page.js` 削除 L1858・L1872 | `deleteDoc(accounts/{uid})`・`deleteDocs(notices)` | `DELETE /me/account`（accounts＋notices を 1 回で） |
| `account/account-page.js` エクスポート L1755–1830 | accounts・notices・malu・nagi・studyClasses・toolbox・teams・devices | 本体＋notices は上の API。残りは各サブの API が揃った後にクライアントで集める（専用の集約 API は 4-B では作らない。§8 の判断点 3） |
| `admin/accounts/accounts.js` L88・L230 | `getDoc(accounts/{uid})`・`getDocs(query(accounts, orderBy createdAt desc, limit 20))` | `GET /accounts/:uid`・`GET /accounts?limit=20`（`nextBefore` で続き） |
| `admin/notices/notices.js` L80・L117・`admin/editors/editors.js` L46/56/102/116・`admin/inbox/inbox.js` L205・`admin/teachers/teachers.js` L18 | `getDocs(accounts)`・`setDoc(notices)` | `GET /accounts`（全件を回す）・`POST /accounts/:uid/notices` |
| `admin/dashboard.js` L67–68 の件数 | `getCountFromServer(accounts)` | 件数の API は 4-B に含めない（管理画面フェーズで `COUNT(*)` 経路を別に用意） |
| `dictionary/account.js`・`nagi/account.js`・`toolbox/*`・`study/*` | maluWords・malu/history・nagi/data・toolbox・study* | 4-C（Study）・4-D（Toolbox）・他アプリの各フェーズ |

- CSP（`connect-src` に `https://data.sk-hub.jp`）と Service Worker のキャッシュ除外は Step 12 の R-10・R-11 と同時。

## 8. デプロイ前に SK の確認が要る判断点

| # | 論点 | いまの実装（案） | 確認したいこと |
|---:|---|---|---|
| 1 | スコープ境界（サブコレクション） | 4-B は **accounts 本体＋notices＋hub_identities** だけ。`study_*` は 4-C、`toolbox_*` は 4-D、`maluWords`・`malu/history`・`nagi/data` は他アプリ側（4-E 以降）、`search3958` は移行しない | この境界でよいか（MALU・Nagi のデータを今の 4-B に前倒しで入れることもできるが、アプリ側の切替と一緒のほうが安全） |
| 2 | `PATCH /me/account` の形 | **1 本の PATCH に集約**（`profile`・`settings` 部分マージ・`region`・`connect`/`disconnect`・`seen`、`termsVersion` だけは単独）。既読は `POST /me/notices/seen` に分離 | この形でよいか（`connect`/`disconnect` の配列という形が分かりにくければ、`services.<key>` の JSON パッチに変えられる） |
| 3 | アカウント削除・エクスポート | `DELETE /me/account` は accounts＋notices を 1 batch で消す。サブ（malu・nagi・study・toolbox・teams 等）は各フェーズの API が消す。エクスポートは専用 API を作らず、全サブが API 化された後にクライアントが集める（本体＋notices は 4-B の API で取れる） | これでよいか（全サブを 1 回で消す/返す集約 API を 4-B に足すべきなら、スコープを広げて実装する） |
| 4 | アカウント削除時の `hub_identities` | **触らない**（現行の Firestore と同じ。hub-id が `relink` として扱う） | 削除のついでに `account_uid` を NULL にする（結びつきだけ外す）か、行ごと消すか。推奨: 当面は現行同等のまま。SK Hub ID の完全統合時に `auth_identities` へ寄せるタイミングで整理する |
| 5 | レート制限のキーと範囲 | `/me/*` の書き込みは `account-write:<uid>` で 30 回/分。`POST /accounts/:uid/notices`（開発者）は一斉送信があるので付けない | このままでよいか（一斉送信は最大 25 アカウント・直近は数十件なので、開発者側も回数制限を入れるなら `account-write-dev:<uid>` を別に用意する） |

## 9. テスト・検証の結果（2026-12-30、Node 22.12.0 `--experimental-sqlite`）

| 実行 | 結果 |
|---|---|
| `node --experimental-sqlite _workers/hub-data/worker.test.mjs` | **ALL PASSED (576 checks)**（4-A の 228 ＋ 4-B の 348） |
| `node --experimental-sqlite _workers/hub-data/test.mjs`（スキーマ） | ALL PASSED (172 checks)（変更なし） |
| `node --experimental-sqlite _workers/hub-data/scripts/etl.test.mjs`（ETL） | ALL PASSED (225 checks)（変更なし） |
| `node _workers/security-headers.test.mjs` | all tests passed |
| `wrangler deploy --dry-run`（`_workers/hub-data`、`env -u CLOUDFLARE_API_TOKEN`、wrangler 4.172.1） | 成功（Total Upload 71.03 KiB / gzip 14.17 KiB。bindings: `CONFIG` KV・`DB` D1・`RATE_LIMIT`・vars 3。4-A は 41.60 KiB / gzip 9.39 KiB） |

`worker.test.mjs` の 4-B 節（14〜18）が確かめること:

1. **認証**（14）: `/me/account`（GET/POST/PATCH/DELETE）・`/me/notices`・`/me/notices/seen`・`/me/notices/:id`・`/accounts`・`/accounts/:uid`・`/accounts/:uid/notices` のトークンなし 401 `no-token`・匿名 401・リフレッシュ用 401。ES256・Firebase RS256・`hub_id` の本人で `GET /me/account` が同じ行。
2. **GET /me/account**: 全項目（JSON 列のパース・`noticesSeenAt` null・`seen` の `at`）・未作成は `account: null`・DB なし 503・セキュリティヘッダー。
3. **POST /me/account**: 201（`region` あり／なし）・サーバ時刻・行の保存・重複 409 `already-exists`・`termsVersion` 20 バイト境界・各種 400（`invalid-field`・`invalid-terms-version`・`invalid-region`）・不正では作らない・壊れた JSON 400・429 で作らない・503・レート制限キー `account-write:<uid>`。
4. **PATCH /me/account**: profile 置換・settings の部分マージ（既存キー維持）・region・connect/disconnect（`connectedAt` がサーバ時刻・他のキーを消さない・無いキーの disconnect は無害）・seen（`at` サーバ時刻）・termsVersion（`termsAgreedAt` 更新）・複数項目の同時更新・30 種の 400（`no-fields`・`invalid-field`・`terms-exclusive`・`invalid-profile`・`invalid-settings`・`invalid-region`・`invalid-service`・`invalid-service-list`・`conflict-service`・`invalid-seen`）・404 `no-account`・429・503・**CAS が 3 回とも負けたら 409 `conflict`**。
5. **DELETE /me/account**: accounts と notices の両方が消える・2 回目は 404 `no-account`・429 では消さない・503。
6. **notices**（15）: 新しい順・`noticeView` の形・未読数（未読は全件、既読後 0、既読より新しいものだけ 1）・`limit` 1〜100・未作成アカウントは空・他人のお知らせは見えない・既読 `POST /me/notices/seen`（サーバ時刻・404・429）・削除（本人 200・他人 404 で消えない・無い 404・129 文字 400・`/me/notices/seen` の DELETE は 405・`GET /me/notices/:id` 405・`POST /me/notices` 405）。
7. **お知らせ作成**（開発者）: 201・行の保存・contactId なし・本人の `GET /me/notices` に未読で出る・非開発者 403 `not-developer`・宛先なし 404 `no-account`・不正 UID 400・12 種の 400（kind/title/body/contactId/未知キー・バイト境界含む）・壊れた JSON 400・503・GET 405。
8. **/accounts**（16）: `GET /accounts/:uid`（本人 200・開発者 200・他人 403 `forbidden`・無い 404・不正 UID 400・POST 405・503）・`GET /accounts`（非開発者 403 `not-developer`・降順・消えたアカウントを含まない・`limit` 2 でページを 3 回つないで全件と一致・`before` だけでも動く・不正な `limit`/`before`/`beforeUid` は 400・503・PUT 405）。
9. **hub_identities**（17）: キーなし/違い 403・未設定 503・DB なし 503・PUT 新規 201（email 小文字化・`updatedAt` サーバ時刻・`created` true）・GET 1 件・無い ID は `identity: null`・PUT 既存 200（`createdAt` を残す・`updatedAt` が進む・`lastSignInAt` 省略で null）・既定値（kind/emailVerified/status/createdAt/lastSignInAt）・email 検索（大文字小文字の正規化・複数件・limit・不正 email/limit 400）・PUT の 16 種の 400 で作られない・DELETE 200/404/400・PATCH 405・POST 405。`GET /internal/accounts/:uid`（200・無い人 null・不正 UID 400・POST 405）。
10. **CORS・ヘッダー**（18）: プリフライトが `PATCH`/`PUT`/`DELETE` を含む・ACAO・セキュリティヘッダー（401/403 にも）・許可外 Origin 403・`PATCH` に ACAO。
