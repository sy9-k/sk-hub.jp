# Phase 4-D：`hub-data` Worker に残りの API を追加（設計メモ）

- 日付: 2026-12-30
- 実装: [`_workers/hub-data/`](../../_workers/hub-data/)（`src/phase4d-core.js`・`src/toolbox.js`・`src/apps.js`・`src/timetable.js`・`src/teams.js`・`src/admin.js`・`src/config-kv.js`・`src/routes4d.js`・`src/worker.js`・`phase4d.test.mjs`）
- 状態: **OPEN の PR まで。本番 deploy・`main` マージ・本番 D1/KV/Firestore への書き込み・既存 Worker・フロントの変更は一切していない**（テストは `:memory:` の D1 シムだけ）
- 前提（完了済み）: Phase 2（`auth.sk-hub.jp`・dual verify）／Phase 3（D1 `sk-hub-data` 61 表）／Phase 4-A（公開系・認可の土台・掃除 Cron）／Phase 4-B（accounts・notices・hub_identities）／Phase 4-C（`study_*` 26 表）
- 入力: [`01-firestore-usage.md`](../sk-hub-integration-audit/01-firestore-usage.md)・[`02-collections.md`](../sk-hub-integration-audit/02-collections.md)・[`06-migration-order.md`](../sk-hub-integration-audit/06-migration-order.md) Step 8〜11／[`SCHEMA_DESIGN.md`](../sk-hub-phase3/SCHEMA_DESIGN.md)・[`INVENTORY.md`](../sk-hub-phase3/INVENTORY.md)／4-B・4-C の DESIGN.md／Firestore ルール原本 `/workspace/downloads/firestore-rules-prod-2026-12-26.txt`（§A accounts 配下・§C 時間割/端末・§D 管理/設定/決済）／`_workers/hub-data/schema.sql`・`src/` 一式／フロント実コード（`toolbox/shared/sync-core.js`・`toolbox/timetable/share.js`・`dictionary/account.js`・`nagi/account.js`・`y-filter/console.js`・`y-filter/link/link.js`・`admin/*`・`account/account-page.js`）

## 0. この PR でやること・やらないこと

**やること**

- `schema.sql` の **61 表のうち、4-A〜4-C でまだ API が無かった表**（4-D 新規 22 表）と、**4-A で読み取りだけだった表の管理側の書き込み**（8 表）を API 化する（下表）。
  - **Toolbox の暗号化同期**: `toolbox_docs`・`toolbox_keys`（暗号文は BLOB のまま。サーバは復号しない）
  - **その他のアプリ**: `malu_words`・`malu_history`（MALU）・`nagi_data`（Nagi）
  - **時間割の配信・招待コード**: `timetables`・`timetable_private`・`timetable_inbox`・`timetable_invites`・`timetable_joins`
  - **管理グループ・端末・リクエスト・ペアリングコード**: `teams`・`team_members`・`team_invites`・`team_backups`・`pairing_codes`・`devices`・`requests`（管理コンソール側）
  - **管理画面**: `admin_logs`・`contacts`（閲覧・対応）・`hub_waitlist`（閲覧・削除）・`hub_access_logs`（閲覧・削除）・`hub_blocklist`（一覧・追加・解除）・`hub_invites`（一覧・作成・再招待・メール送信済み・削除）・`hub_entitlements`（一覧・付与・取消）・`category_history`・`view_pages`・`view_docs`・`view_page_private`（SK Share の管理。`password` は列も応答も無い）
  - **決済の受け皿**: `hub_subscriptions`（本人・開発者の読み取り＋ billing Worker 用の `/internal/…` 書き込み）・`hub_billing_events`（billing Worker 用の `/internal/…` 冪等記録）・`hub_entitlements` の内部書き込み
  - **公開設定（KV 3 本）の更新**: `PUT /admin/config/billing`・`PUT /admin/config/maintenance`・`PUT /admin/config/categories`（表ではないが、管理画面の「`config/*` 更新」を API 化。読みは 4-A のまま）
- Firestore ルールの認可を 1 対 1 で写す（`verifiedGoogle`・`isTeamAdmin`・`canManage`（端末）・`isDeveloper`・`isOwner`・`X-Internal-Key`）
- 単体テスト `phase4d.test.mjs`（**522 checks**）を追加。既存 5 スイートの回帰なしを確認
- 設計メモ（このファイル）・README §14・PR 本文

**やらないこと（この PR の範囲外）**

- **本番 deploy・`main` マージ・本番 D1/KV/Firestore への書き込み**
- **フロントの差し替え**（`toolbox/shared/sync-core.js`・`toolbox/timetable/share.js`・`dictionary/account.js`・`nagi/account.js`・`y-filter/console.js`・`admin/*` はまだ Firestore のまま）
- **既存 Worker（`auth`・`sso`・`billing`・`support`・`admin`・`artichoke-adapter`・`pickle-bridge`・`hub-id` 等）の変更**
- **スキーマ / `wrangler.jsonc` の変更**（`schema.sql`・`wrangler.jsonc` は触っていない。`test.mjs` の「表 61・索引 39」もそのまま）
- **匿名 Auth・デバイストークンに依存するもの**（`windows_logons`、Y-FILTER 拡張の端末側の登録・報告・リクエスト作成、`lyrics`、`search3958`）→ **Phase 6**（§6）
- **`staff` / `staffInvites`**（`schema.sql` に表が無い。`sk-api` 側の実装も未確認）→ Phase 6（§6）

### 0.1 61 表カバレッジ（`schema.sql` と突合・全数）

**フェーズ別の件数**: 4-A 9 表 ／ 4-B 3 表 ／ 4-C 26 表 ／ **4-D 新規 22 表** ／ **除外 1 表** ＝ 61 表。  
うち 4-A の 8 表は 4-D で**管理側（書き込み・一覧）を追加**した（表の右に「4-A→4-D」と記載）。

| # | D1 表 | Firestore | 担当 | 中身・備考 |
|---:|---|---|---|---|
| 1 | `accounts` | `accounts/{uid}` | 4-B | |
| 2 | `notices` | `accounts/{uid}/notices/{id}` | 4-B | |
| 3 | `malu_words` | `accounts/{uid}/maluWords/{id}` | **4-D** | `/me/malu/words` |
| 4 | `malu_history` | `accounts/{uid}/malu/history` | **4-D** | `/me/malu/history`（`services.malu.historySync === true` のときだけ書ける） |
| 5 | `nagi_data` | `accounts/{uid}/nagi/data` | **4-D** | `/me/nagi` |
| 6 | `study_records` | `accounts/{uid}/studyRecords/{ctx}` | 4-C | |
| 7 | `study_class_links` | `accounts/{uid}/studyClasses/{cid}` | 4-C | |
| 8 | `study_staff_links` | `accounts/{uid}/studyStaff/{sid}` | 4-C | |
| 9 | `study_org_links` | `accounts/{uid}/studyOrgs/{sid}` | 4-C | |
| 10 | `toolbox_docs` | `accounts/{uid}/toolbox/{docId}` | **4-D** | `/me/toolbox/:docId`。暗号文 BLOB（復号しない・base64 往復） |
| 11 | `toolbox_keys` | `accounts/{uid}/toolbox/key` | **4-D** | `/me/toolbox/key`。作るだけ（更新は 409） |
| 12–33 | `study_teacher_apps`〜`study_grades`（22 表） | `studyTeacherApps/*` ほか | 4-C | `study_*` 26 表は 4-C で全数（§4-C DESIGN §0.1） |
| 34 | `timetable_inbox` | `timetableInbox/{email}` | **4-D** | `/me/timetable-inbox`・`/me/timetable-inbox/join`（メール宛。tids ≤20） |
| 35 | `timetable_invites` | `timetableInvites/{code}` | **4-D** | `/admin/timetable-invites`・`/me/timetable-inbox/join` |
| 36 | `timetables` | `timetables/{tid}` | **4-D** | `/me/timetables`・`/admin/timetables[/:tid]` |
| 37 | `timetable_joins` | `timetables/{tid}/joins/{uid}` | **4-D** | `/timetables/:tid/join`・`/me/timetable-joins` |
| 38 | `timetable_private` | `timetables/{tid}/private/members` | **4-D** | 配信先メール（開発者のみ）。`PUT /admin/timetables/:tid` の `emails` で更新 |
| 39 | `teams` | `teams/{teamId}` | **4-D** | `/teams`・`/teams/:teamId` |
| 40 | `team_members` | `teams/{teamId}.members`＋`memberInfo`（正規化） | **4-D** | 認可（`isTeamAdmin`）もこの表で引く |
| 41 | `team_backups` | `teams/{teamId}/backups/{deviceId}` | **4-D（一部）** | 持ち主の一覧・取得・削除。**端末（personal）側の保存は Phase 6** |
| 42 | `team_invites` | `teamInvites/{code}` | **4-D** | `/team-invites`・`/team-invites/:code/join` |
| 43 | `pairing_codes` | `pairingCodes/{code}` | **4-D** | `/pairing-codes`（発行・一覧・取得・削除） |
| 44 | `windows_logons` | `windowsLogons/{code}` | **除外（Phase 6）** | 匿名 Auth（PC 側 `_windows-logon`）＋ `pc/pc.js` の承認に依存。`schema.sql` の表はそのまま残る（§6） |
| 45 | `devices` | `devices/{deviceId}` | **4-D（一部）** | 管理コンソール側の一覧・取得・更新（名前・設定配信・配信番号）・削除。**端末側の登録（ペアリングコード）・報告（reported）は Phase 6** |
| 46 | `requests` | `requests/{requestId}` | **4-D（一部）** | 管理コンソール側の一覧・取得・返事（許可/却下）・削除。**端末側の作成・再送・取り下げは Phase 6** |
| 47 | `config_developers` | `config/developers` | 4-A | 読み取りのみ（ルールも書き込みは許さない。Firebase コンソールでの直接編集のみ） |
| 48 | `category_history` | `categoryHistory/{id}` | **4-D** | 開発者の一覧・取得・作成（追記だけ） |
| 49 | `hub_access_logs` | `hub_access_logs/{logId}` | 4-A→4-D | 公開 POST（4-A）＋ 管理者の閲覧・削除（4-D） |
| 50 | `hub_blocklist` | `hub_blocklist/{supportId}` | 4-A→4-D | 公開 GET（4-A）＋ 管理者の一覧・追加・解除（4-D） |
| 51 | `hub_entitlements` | `hub_entitlements/{uid}` | 4-A→4-D | 本人・開発者の読み（4-A）＋ 管理者の一覧・付与・取消（4-D）＋ billing Worker 用 `PUT /internal/entitlements/:uid` |
| 52 | `hub_subscriptions` | `hub_subscriptions/{subscriptionId}` | **4-D** | 本人 `/me/subscriptions`・開発者 `/admin/subscriptions`（読み）＋ `PUT/DELETE /internal/subscriptions/:id`（billing Worker 用） |
| 53 | `hub_billing_events` | `hub_billing_events/{eventId}` | **4-D** | `GET/PUT /internal/billing-events/:id`（billing Worker の冪等判定。ブラウザからは触れない） |
| 54 | `hub_invites` | `hub_invites/{email}` | 4-A→4-D | `invitedTo` 判定（4-A）＋ 管理者の一覧・作成・再招待・`mailed`・削除と本人の 1 件読み（4-D） |
| 55 | `hub_waitlist` | `hub_waitlist/{product}__{email}` | 4-A→4-D | 公開 POST（4-A）＋ 管理者の一覧・削除（4-D） |
| 56 | `admin_logs` | `adminLogs/{logId}` | **4-D** | 開発者の一覧・作成・期限切れ削除 |
| 57 | `view_pages` | `viewPages/{pageId}` | 4-A→4-D | 公開 GET（4-A）＋ 管理者の一覧・取得・作成/置換・削除（4-D） |
| 58 | `view_docs` | `viewPages/{pageId}/docs/{docId}` | 4-A→4-D | 公開 GET（4-A）＋ 管理者の一覧・取得・作成/置換・削除（4-D） |
| 59 | `view_page_private` | `viewPages/{pageId}/private/admin` | **4-D** | 管理者のみ。**`password` 列は無い（読まない・返さない・書かない）** |
| 60 | `contacts` | `contacts/{contactId}` | 4-A→4-D | 公開 POST（4-A）＋ 管理者の一覧・取得・更新（status/handledAt/repliedAt/expireAt）・削除（4-D） |
| 61 | `hub_identities` | `hub_identities/{identityUid}` | 4-B | `/internal/identities…` のみ |

- **61 表中 60 表に API がある**（残る 1 表は `windows_logons`＝Phase 6 送り）。このうち 4-D は新規 22 表と管理側 8 表を担当。
- 表ではないが、**KV の公開設定 3 本（`config/billing`・`config/maintenance`・`config/categories`）の更新 API** も 4-D で追加した（§4.5）。
- 4-B・4-C の既存 API は変更していない（`worker.js` の `matchAuthRoute()` 末尾に `matchPhase4dRoute(path)` を 1 行足しただけ）。

## 1. Worker の構成（4-C からの追加）

| ファイル | 中身 |
|---|---|
| `src/phase4d-core.js`（新規） | 上限（`P4D_MAX`・`TOOLBOX_LIMITS`）／標準 base64 ⇄ BLOB（`b64ToBytes`・`bytesToB64`・`toU8`）／8 文字コードの生成・検証／`onlyKeys`・`parseLimit`・`isMs`／ルール関数の移植（`verifiedGoogle`・`myEmail`・`inviteSelfEmail`・`isTeamAdmin`・`readService`） |
| `src/toolbox.js`（新規） | `/me/toolbox/*`（`toolbox_docs`・`toolbox_keys`）。暗号文は復号しない |
| `src/apps.js`（新規） | `/me/malu/*`（`malu_words`・`malu_history`）・`/me/nagi`（`nagi_data`） |
| `src/timetable.js`（新規） | 時間割の配信・受け取り・招待コード・参加者（`timetables`・`timetable_private`・`timetable_inbox`・`timetable_invites`・`timetable_joins`） |
| `src/teams.js`（新規） | 管理グループ・招待・バックアップ・ペアリングコード・端末・リクエスト（`teams`・`team_members`・`team_invites`・`team_backups`・`pairing_codes`・`devices`・`requests`） |
| `src/admin.js`（新規） | 管理画面（`admin_logs`・`contacts`・`hub_waitlist`・`hub_access_logs`・`hub_blocklist`・`hub_invites`・`hub_entitlements`・`hub_subscriptions`・`hub_billing_events`・`category_history`・`view_pages`・`view_docs`・`view_page_private`）と billing Worker 用の内部ハンドラ |
| `src/config-kv.js`（新規） | 公開設定（KV）の更新: `PUT /admin/config/billing`・`PUT /admin/config/maintenance`・`PUT /admin/config/categories`（開発者。時刻はサーバ・`updatedBy` はトークンの uid） |
| `src/routes4d.js`（新規） | 認証が要る **60 パス（100 メソッド）** のルート表。`matchPhase4dRoute(path)` が `{ methods, handle }` を返す（該当なしは `null`） |
| `src/worker.js`（更新） | ヘッダーコメントに 4-D を追記。`matchAuthRoute()` 末尾で `matchPhase4dRoute(path)` を呼ぶ。`/internal/…` に `PUT /internal/entitlements/:uid`・`PUT/DELETE /internal/subscriptions/:id`・`GET/PUT /internal/billing-events/:id` を追加（既存の `GET /internal/entitlements/:uid` と同じ経路に PUT を足した） |
| `phase4d.test.mjs`（新規） | 4-D の単体テスト（**539 checks**）。既存のテストファイルは変更なし |
| `README.md`（更新） | §14 に Phase 4-D の要点を追記 |

- **`wrangler.jsonc`・`schema.sql`・`housekeeping.sql` は変更なし**。バインディング（`DB`・`CONFIG`・`RATE_LIMIT`）・vars・Cron は 4-A のまま。
- レート制限は既存の `RATE_LIMIT`（namespace 2009・30 回/60 秒）を流用し、**キーを分ける**:
  - Toolbox の書き込み: `toolbox-write:<uid>`
  - MALU・Nagi の書き込み: `app-write:<uid>`
  - 時間割: 受け取り・参加（`POST /me/timetable-inbox/join`）は `timetable-join:<uid>`、本人の join・開発者の配信/招待は `timetable-write:<uid>`
  - 管理グループ・端末・リクエスト・ペアリング: 書き込みは `team-write:<uid>`、招待コードでの参加は `team-join:<uid>`
  - 管理画面（`/admin/*`）: `admin-write:<uid>`
  - 超えたら `429 { "error": "rate-limited" }`（何も書かない）。バインディングが無い・例外のときは止めない（4-A と同じ）。
- 認証は worker.js の dual verify（`Authorization: Bearer`）を通過した `principal` を使う。4-D の経路はすべてログイン必須（**匿名トークンは 401**。`windows_logons` 等の匿名利用は Phase 6）。開発者判定は 4-A の `isDeveloper`（`config_developers.uids` ＋ admin 系ログイン。`hub_id` は false）。

## 2. データモデル・スキーマ変更: なし

- 追加した API は 4-D の 30 表の既存の列・索引だけで動く。列の追加・索引の追加は無い（`test.mjs` の表 61・索引 39 は不変）。
- 値の型は 4-A〜4-C と同じ: 時刻は整数ミリ秒、真偽は JSON では bool、JSON 列は parse して返す。
- **暗号文（`toolbox_docs.iv/data`・`toolbox_keys.salt/iv/check_hash`）は BLOB のまま**。JSON では標準 base64 の文字列でやり取りし、`b64ToBytes` でバイト列に戻して D1 に保存、`bytesToB64` で返す。サーバは中身を復号・解釈しない（テストでバイト列の完全一致＝無劣化ラウンドトリップを確認）。
- `view_page_private` は `memo` と `updated_at` だけ（`password` 列は無い）。応答にも `password` キーは一切出ない。
- `devices.mode` は D1 では `NOT NULL DEFAULT 'managed'`（ETL も `mode` が無い doc を `managed` にする）。そのため Firestore ルールの「種類（mode）の無い以前の端末に `mode: managed` を付ける」分岐は D1 では起きない（§7）。

## 3. 権限・認可モデル（Firestore ルールとの 1 対 1 照合）

判定の土台（4-A から不変）: `isAdmin` = admin 系ログイン（google / github / microsoft / line / kakao / passkey / sso）。`hub_id` は admin に含めない。dual verify が匿名・旧 0F8・unknown を拒否する。  
4-D で追加した判定:

| 判定（ルールの関数） | 新 API での定義（`src/phase4d-core.js` / 各モジュール） |
|---|---|
| `verifiedGoogle()` | `isAdminProvider(loginProvider)` かつ `emailVerified === true` かつ `email` が空でない文字列（ルールの `isAdmin() && email_verified == true && email is string`） |
| `myEmail()` | `principal.email`（小文字化済み） |
| `inviteGoogle()`（hub_invites の本人読み） | `isGoogleLogin(principal)`（`login_provider === "google"` かつ `emailVerified`）かつ `email === :email`。**SSO トークンの `google` クレーム経由は Google とみなさない**（4-A の `inviteOf` と同じ差分） |
| `isTeamAdmin(teamId)` | `isAdminProvider` かつ（`uid == teamId` または `team_members(teamId, uid)` がある）。持ち主はグループの行が無くても管理者（ルールのコメントと同じ） |
| `canManage(device)` | `isTeamAdmin(device.owner_uid)` かつ（`mode != 'personal'` または `uid == owner_uid`） |
| `can('share.view' / 'share.edit')`・`isStaff()` | **移植せず**。`staff`・`staffInvites` は `schema.sql` に表が無く（作らない判断・README §3）、D1 に権限の出どころが無いため、管理画面の経路は **開発者（isDeveloper）だけ**にしている（§7 の差分） |
| `isOwner()`（accounts 配下） | 4-B/4-C と同じ。dual verify 済みの本人の `uid` の行だけ（`/me/*`） |
| `X-Internal-Key`（`/internal/…`） | 4-A の `checkInternal`（`constantTimeEqual`。未設定なら 503） |

### 3.1 誰が何をできるか（4-D の表）

| データ | 読む | 書く（作る・変える・消す） |
|---|---|---|
| `toolbox_docs`・`toolbox_keys` | 本人（`/me/toolbox/*`） | 本人。ただし作成・更新は `accounts.services.toolbox != null` のときだけ。`key` は作成のみ（既存は 409）。削除は接続に関係なく可能 |
| `malu_words`・`malu_history`・`nagi_data` | 本人 | 本人。`malu_words`・`nagi_data`・`malu_history` の作成/更新は `services.malu` / `services.nagi` 接続済みのとき。`malu_history` はさらに `services.malu.historySync === true`（ルールどおり） |
| `timetables`・`timetable_private` | 一覧・取得は開発者。受け取る人は `GET /me/timetables`（後述）で `json` を受け取る | 開発者（`PUT/DELETE /admin/timetables…`）。`PUT` の `emails` で `timetable_private` と各 `timetable_inbox` の `tids` を同時に合わせる |
| `timetable_inbox` | 本人のメール（`verifiedGoogle` かつメール一致）。開発者（`?email=` の削除） | 開発者の配信（`PUT /admin/timetables/:tid`）と、本人の招待コード参加（`POST /me/timetable-inbox/join`。1 件だけ足す） |
| `timetable_invites` | 開発者（一覧）。参加者は `POST /me/timetable-inbox/join` でコードを使う | 開発者の作成・削除。参加でコード自体は消えない（複数人が使える期限付きコード） |
| `timetable_joins` | 本人（`/me/timetable-joins`）・開発者 | 本人（`POST /timetables/:tid/join`＝メール配信先、`POST /me/timetable-inbox/join`＝招待コード、`DELETE /timetables/:tid/join`＝自分）、開発者（外す） |
| `teams`・`team_members`・`team_invites` | 入っているグループ（`isTeamAdmin`）・開発者（グループ） | グループ作成は `uid == teamId` の管理者ログイン。メンバー情報は本人か持ち主。外す・消すは持ち主。招待は持ち主が発行、管理者ログインなら誰でもコードで参加（1 回きり）、メンバーは抜けられる |
| `team_backups` | **持ち主だけ**（開発者・共同管理者は読めない。ルールどおり）。端末（personal）自身の読み書きは Phase 6 | 持ち主の削除のみ（4-D では新規保存の経路なし＝Phase 6） |
| `pairing_codes` | 一覧は `isTeamAdmin` か開発者。1 件取得は**ログイン済みなら誰でも**（コードを知っていることが鍵。ルールの `signedIn()`） | 作成は `isTeamAdmin`（`mode: personal` は持ち主だけ）。削除は `isTeamAdmin`、または期限切れなら開発者 |
| `devices` | 開発者は全部。持ち主は全部（personal 含む）。共同管理者は `managed` だけ（console 側の読み）+ `isDevice` は Phase 6 | 管理コンソールの `PATCH`（`name`・`settings`・`settingsRev`（増える方向だけ）・`settingsUpdatedBy`）。`DELETE` は `canManage`、または 1 年以上見えていない端末を開発者。登録・`reported` 更新は Phase 6 |
| `requests` | 開発者・`isTeamAdmin(ownerUid)` | 返事（`status: approved/rejected`・`decidedBy`）は `isTeamAdmin`。削除は `isTeamAdmin`、または返事から 7 日／作成から 30 日経ったものを開発者。端末の作成・更新は Phase 6 |
| `admin_logs` | 開発者 | 作成は開発者（ルールは `isStaff()` も可だが staff 未移行のため）。削除は期限切れ（`expireAt < now`）だけ開発者 |
| `contacts` | 開発者（一覧・取得。`status`・`uid`・`supportId` で絞れる） | 開発者の `PATCH`（`status`・`handledAt`・`repliedAt`・`expireAt` だけ。`null` で消す）・削除 |
| `hub_waitlist` | 開発者 | 削除は開発者（作成は 4-A の公開 POST のみ） |
| `hub_access_logs` | 開発者（`uuid`・`status`・`site=old|new` で絞れる） | 削除は開発者（作成は 4-A の公開 POST のみ） |
| `hub_blocklist` | 開発者（一覧）。公開 GET は 4-A のまま | 追加は開発者（新規のみ。既存は 409）。解除は開発者 |
| `hub_invites` | 開発者。本人は Google ログイン＋メール確認済みで自分のメールの分だけ | 開発者の作成・再招待（`products` 1〜5 件・`study|office|yfilter|*`）、`mailed`、削除 |
| `hub_entitlements` | 開発者（一覧）。本人・開発者の 1 件読みは 4-A のまま | 開発者の `PATCH`（`plans` のプランごとの追加/削除と `flags`）。`DELETE`。内部 `PUT`（billing Worker） |
| `hub_subscriptions` | 本人（`/me/subscriptions`）・開発者（`/admin/subscriptions`） | **書き込みの経路は内部（`X-Internal-Key`）だけ**（ルールは create/update/delete false。billing Worker 用） |
| `hub_billing_events` | **内部だけ**（`X-Internal-Key`） | 内部の `PUT`（`INSERT OR IGNORE` で冪等。新規 201 `created:true` / 既存 200 `created:false`） |
| `category_history` | 開発者 | 追記（作成）だけ開発者。更新・削除の経路は無い（ルール same） |
| `view_pages`・`view_docs`・`view_page_private` | 管理者は開発者（公開 GET は 4-A のまま） | 開発者の作成・置換・削除。`private` は `memo` だけ（`password` は受け付けない＝送ると 400 invalid-field） |

## 4. エンドポイント一覧

すべて `Authorization: Bearer`（dual verify、匿名は 401）。エラー本文は `{ "error": "<code>" }`、`Content-Type: application/json; charset=utf-8`、`Cache-Control: no-store`、セキュリティヘッダーは 4-A と共通。DB バインディングなしは `503 not-configured`、許可外メソッドは `405 { error: "method" }`（`Allow` 付き）。パラメータは URL デコードし、形が違えば 400 `invalid-*`。  
「本人」はトークンの `uid` の行だけ。「開発者」は `isDeveloper`（違えば `403 not-developer`）。

### 4.1 Toolbox（2 表）

| メソッド・パス | 中身 | 応答・主なエラー |
|---|---|---|
| `GET /me/toolbox` | `{ hasKey, docs: [{ id, v, k, z, bytes, updatedAt }] }`（中身なしのメタ） | 200 |
| `GET /me/toolbox/:docId` | `key` なら `{ key: { v, id, salt, iter, iv, check, createdAt } }`、それ以外は `{ doc: { id, v, k, z, iv, data, updatedAt } }`（無ければ null） | 200 / 400 `invalid-doc-id` |
| `PUT /me/toolbox/:docId` | `key`: `{ v:1, id, salt, iter, iv, check }`（作るだけ）／データ: `{ v:1, k, z, iv, data }`（作成・更新）。base64 | 201/200 / 403 `no-account`・`not-connected` / 409 `already-exists`（key）/ 400 `invalid-iter|salt|iv|check|version|field|data`・`too-large` |
| `DELETE /me/toolbox/:docId` | 1 件削除（冪等） | 200 `{ ok, deleted }` |
| `DELETE /me/toolbox` | 全部消す（wipe: 7 doc＋key） | 200 `{ ok, docs, key }` |

- 上限（バイト）: `settings` 20000・`todo` 400000・`memo` 1000000・`countdown` 100000・`calc` 50000・`timetable` 100000・`roulette` 50000（ルールの `toolboxLimit()` と同じ）。`iv` は 12 バイト、`salt` は 16 バイト、`iter` は 100000〜2000000、`check` は 64 バイトまで、`k`/`id` は 32 バイトまで。
- `createdAt`・`updatedAt` はサーバ時刻（クライアントからは受け取らない＝送ると `400 invalid-field`）。

### 4.2 その他のアプリ（3 表）

| メソッド・パス | 中身 | 応答・主なエラー |
|---|---|---|
| `GET /me/malu/words` | `{ words: [{ id, word, dictionary, note, addedAt }] }`（`addedAt DESC`） | 200 |
| `GET /me/malu/words/:wordId` | `{ word: {...} \| null }` | 200 / 400 `invalid-word-id` |
| `PUT /me/malu/words/:wordId` | `{ word, dictionary, note? }`。作成 201 / 更新 200（`addedAt` は変えない） | 403 `not-connected`・`no-account` / 400 `invalid-word|dictionary|note|field` |
| `DELETE /me/malu/words/:wordId` | 削除（冪等） | 200 `{ ok, deleted }` |
| `GET /me/malu/history` | `{ history: { items, clearedAt, updatedAt } \| null }` | 200 |
| `PUT /me/malu/history` | `{ items (≤100), clearedAt }`。`services.malu` 接続＋`historySync === true` のときだけ | 201/200 / 403 `history-sync-off` / 400 `invalid-items|cleared-at` |
| `DELETE /me/malu/history` | 削除（冪等） | 200 `{ ok, deleted }` |
| `GET /me/nagi` | `{ nagi: { sessions, goal, goalUpdatedAt, updatedAt } \| null }` | 200 |
| `PUT /me/nagi` | `{ sessions (≤3000), goal (10〜1440 の整数), goalUpdatedAt }`。`services.nagi` 接続のときだけ | 201/200 / 403 `not-connected` / 400 `invalid-sessions|goal|goal-updated-at` |
| `DELETE /me/nagi` | 削除（冪等） | 200 `{ ok, deleted }` |

### 4.3 時間割の配信（5 表）

| メソッド・パス | 中身 | 応答・主なエラー |
|---|---|---|
| `GET /me/timetables` | 自分に届いた時間割 `{ timetables: [{ tid, title, json, ownerUid, updatedAt }] }`（メール宛 `timetable_inbox.tids` ∪ 参加 `timetable_joins`） | 200 |
| `GET /me/timetable-inbox` | `{ inbox: { email, tids, joinCode, updatedAt } \| null }`。`verifiedGoogle` だけ（それ以外 403） | 200 / 403 `forbidden` |
| `DELETE /me/timetable-inbox` | 自分のメールの受け取り箱を削除（開発者は `?email=` で指定可） | 200 `{ ok, deleted }` |
| `POST /me/timetable-inbox/join` | `{ code, name?, photo?, color? }`。招待コードで参加: `timetable_joins` を作り（既存は名前・アイコンだけ更新）、`timetable_inbox.tids` に tid を 1 つ足す（`joinCode` も記録）。`verifiedGoogle`＋アカウント必須 | 201/200 / 404 `not-found` / 409 `invite-expired`・`too-many`（tids 20 件）/ 403 `forbidden`・`no-account` / 400 `invalid-code|name|photo|color` |
| `GET /me/timetable-joins` | 自分の参加（`timetable_joins`） | 200 |
| `POST /timetables/:tid/join` | `{ name?, photo?, color? }`。メールで配信された人が参加者一覧に名前とアイコンを出す（`code` は ""）。`verifiedGoogle`・アカウント・`timetable_private.emails` に含まれるときだけ | 201/200 / 404 `not-found` / 403 `forbidden`・`no-account` / 400 `invalid-tid|name|photo|color` |
| `DELETE /timetables/:tid/join` | 自分の参加を消す（冪等） | 200 `{ ok, deleted }` |
| `GET /admin/timetables` | 開発者。一覧（`tid, title, ownerUid, updatedAt, jsonLength`） | 200 / 403 `not-developer` |
| `GET /admin/timetables/:tid` | `{ timetable, members, joins }` | 200 / 404 |
| `PUT /admin/timetables/:tid` | `{ title, json, emails? }`（作る 201 / 更新 200）。`emails` を付けると配信先と各メールの受け取り箱 `tids` を合わせる（外れた人は `tids` から tid を除く）。受け取り箱が 20 件で一杯なら何も書かず 409 | 201/200 / 409 `too-many` / 400 `invalid-title|json|emails|email|field|tid` |
| `DELETE /admin/timetables/:tid` | 配信やめ。受け取り箱の `tids` から tid を除き、`timetable_private`・`timetable_joins`・`timetable_invites`・`timetables` を消す | 200 / 404 |
| `GET /admin/timetable-invites?tid=` | 招待コード一覧（`createdAt DESC`、最大 200） | 200 |
| `POST /admin/timetable-invites` | `{ tid, title?, days? }`（既定 7 日・1〜365）。コードはサーバで 8 文字生成 | 201 / 404（時間割なし）/ 400 `invalid-days|title|tid|field` |
| `DELETE /admin/timetable-invites/:code` | 削除 | 200 / 404 / 400 `invalid-code` |
| `GET /admin/timetables/:tid/joins` | 参加者一覧 | 200 |
| `DELETE /admin/timetables/:tid/joins/:uid` | 参加者を外す（その人のメールの受け取り箱からも tid を除く） | 200 / 404 |

### 4.4 管理グループ・端末・リクエスト・ペアリングコード（7 表）

| メソッド・パス | 中身 | 応答・主なエラー |
|---|---|---|
| `GET /teams` | 自分が入っているグループ（`team_id == uid` または `team_members` にあるもの）`{ teams: [{ id, ownerUid, createdAt, lastInvite, members, memberInfo }] }` | 200 / 403 `forbidden`（管理者ログイン以外） |
| `GET /teams/:teamId` | `{ team }`（`isTeamAdmin` か開発者） | 200 / 403 / 404 |
| `PUT /teams/:teamId` | 自分のグループを作る（`teamId == uid` だけ）。`{ name?, email? }` | 201 / 409 `already-exists` / 403 |
| `PATCH /teams/:teamId/members/:uid` | `{ name?, email? }`。本人か、そのグループの持ち主（`joinedAt` は更新時刻に） | 200 / 403 / 404 / 400 |
| `DELETE /teams/:teamId/members/:uid` | 持ち主がメンバーを外す（持ち主自身は消せない） | 200 / 403 / 404 / 400 `cannot-remove-owner` |
| `POST /teams/:teamId/leave` | 共同管理者が自分で抜ける | 200 / 403 / 404 / 400 `owner-cannot-leave` |
| `DELETE /teams/:teamId` | 持ち主がグループを消す（配下の `devices`・`requests`・`pairing_codes`・`team_invites`・`team_backups`・`team_members` も 1 batch で消す） | 200 / 403 / 404 |
| `POST /team-invites` | `{ hours? }`（1〜25・既定 24）。8 文字コードを生成 | 201 / 409 `no-team` / 400 |
| `GET /team-invites?teamId=` | 自分のグループの招待一覧（開発者は `teamId` 指定可） | 200 / 403 |
| `GET /team-invites/:code` | `{ invite \| null }`（管理者ログインなら誰でも） | 200 / 400 `invalid-code` |
| `POST /team-invites/:code/join` | `{ name?, email? }`。コードを条件つき DELETE（`expires_at > now`）で取り合いに勝った人だけ `team_members` に入る（1 回きり）。`teams.last_invite` も記録 | 201 / 404 / 409 `invite-expired`・`own-team`・`already-member`・`invite-used` / 403 |
| `DELETE /team-invites/:code` | 持ち主・メンバー・（期限切れなら）開発者 | 200 / 404 / 403 |
| `GET /teams/:teamId/backups` | **持ち主だけ**。`team_backups` 一覧（`savedAt DESC`） | 200 / 403 |
| `GET /teams/:teamId/backups/:deviceId` | `{ backup \| null }`（持ち主だけ） | 200 / 403 |
| `DELETE /teams/:teamId/backups/:deviceId` | 持ち主の削除（冪等） | 200 `{ ok, deleted }` |
| `GET /pairing-codes?teamId=` | 一覧（`isTeamAdmin` か開発者） | 200 / 403 |
| `POST /pairing-codes` | `{ teamId?, mode?, ttlMinutes? }`（mode 既定 managed、personal は持ち主だけ。ttl 1〜60 分・既定 60）。8 文字コードを生成 | 201 / 403 / 400 `invalid-mode|ttl|field` |
| `GET /pairing-codes/:code` | `{ pairingCode \| null }`（ログイン済みなら誰でも・コードを知っていることが鍵） | 200 / 400 |
| `DELETE /pairing-codes/:code` | `isTeamAdmin(ownerUid)`、または期限切れなら開発者 | 200 / 404 / 403 |
| `GET /devices?teamId=&mode=` | 一覧。持ち主は全 mode、共同管理者は `managed` だけ、開発者は全部 | 200 / 403 / 400 |
| `GET /devices/:deviceId` | `{ device }`（開発者か `canManage`） | 200 / 403 / 404 |
| `PATCH /devices/:deviceId` | `{ name?, settings?, settingsRev?（増加のみ）, settingsUpdatedBy? }`。設定を触ったら `settingsUpdatedAt` をサーバ時刻に。`mode` は既に値があるため 409 `mode-locked`（§7） | 200 / 403 / 404 / 409 / 400 `invalid-settings-rev|settings|name|mode` |
| `DELETE /devices/:deviceId` | `canManage`、または 1 年以上見えていない端末を開発者 | 200 / 403 / 404 |
| `GET /requests?teamId=&status=&limit=` | 一覧（`isTeamAdmin` か開発者。`created_at DESC`、既定 200・最大 500） | 200 / 403 / 400 |
| `GET /requests/:requestId` | `{ request }`（`isTeamAdmin(ownerUid)` か開発者） | 200 / 403 / 404 |
| `PATCH /requests/:requestId` | `{ status: approved\|rejected, decidedBy? }`（`isTeamAdmin`）。`decidedAt` サーバ時刻 | 200 / 403 / 404 / 400 |
| `DELETE /requests/:requestId` | `isTeamAdmin`、または返事から 7 日・作成から 30 日経ったものを開発者 | 200 / 403 / 404 |

### 4.5 管理画面（13 表）＋内部 API

| メソッド・パス | 中身 | 応答・主なエラー |
|---|---|---|
| `GET /admin/logs?limit=` | 開発者。`admin_logs`（`created_at DESC`、既定 300・最大 500） | 200 |
| `POST /admin/logs` | 開発者。`{ action, target?, detail?, expireAt? }`（`expireAt` 既定 365 日後・最大 366 日後）。`uid` はトークンの uid | 201 / 400 `invalid-action|target|detail|expire-at` |
| `DELETE /admin/logs/:logId` | 開発者。期限切れだけ（`expire_at < now`。それ以外 403 `not-expired`） | 200 / 403 / 404 |
| `GET /admin/contacts?status=&uid=&supportId=&limit=` | 開発者。一覧（`created_at DESC`、既定 100・最大 500） | 200 / 400 |
| `GET /admin/contacts/:contactId` | `{ contact \| null }` | 200 |
| `PATCH /admin/contacts/:contactId` | `{ status?, handledAt?, repliedAt?, expireAt? }`（数値は ms、`null` で消す） | 200 / 404 / 400 `no-fields|invalid-status|invalid-*` |
| `DELETE /admin/contacts/:contactId` | 開発者の削除（冪等） | 200 `{ ok, deleted }` |
| `GET /admin/waitlist?limit=` | 開発者。`hub_waitlist`（`created_at ASC`、既定 500） | 200 |
| `DELETE /admin/waitlist/:entryId` | 開発者（冪等） | 200 `{ ok, deleted }` |
| `GET /admin/access-logs?uuid=&status=&site=old\|new&limit=` | 開発者。`hub_access_logs`（`created_at DESC`、既定 100・最大 500。`site` は `page` の前方一致旧/新） | 200 / 400 |
| `DELETE /admin/access-logs/:logId` | 開発者（冪等） | 200 |
| `GET /admin/blocklist?limit=` | 開発者。`hub_blocklist` 一覧 | 200 |
| `PUT /admin/blocklist/:supportId` | 開発者。`{ reason? }`。新規だけ（小文字 UUID のみ） | 201 / 409 `already-exists` / 400 `invalid-support-id|reason` |
| `DELETE /admin/blocklist/:supportId` | 開発者（冪等） | 200 |
| `GET /admin/invites?limit=` | 開発者。`hub_invites` 一覧（`created_at DESC`） | 200 |
| `GET /admin/invites/:email` | 開発者、または本人（Google ログイン＋メール確認済みでメール一致） | 200 `{ invite \| null }` / 403 / 400 |
| `PUT /admin/invites/:email` | 開発者。`{ products }`（1〜5 件、`study\|office\|yfilter\|*`）。作る 201 / 再招待 200（`mailed_at` は NULL に戻る。`created_at`・`created_by` は更新） | 201/200 / 400 `invalid-email|products` |
| `POST /admin/invites/:email/mailed` | 開発者。`mailed_at` = サーバ時刻 | 200 / 404 |
| `DELETE /admin/invites/:email` | 開発者（冪等） | 200 |
| `GET /admin/entitlements?limit=` | 開発者。`hub_entitlements` 一覧（`updated_at DESC`） | 200 |
| `PATCH /admin/entitlements/:uid` | 開発者。`{ plans?: { plus?: {...}|null, ... }, flags?: [...] }`。`plans` はプランごとに追加/`null` で削除（ほかは残す）。`flags` は置き換え（`"mcp"` のみ）。CAS 最大 3 回 | 200/201 / 400 `invalid-plans|flags|field` / 409 `conflict` |
| `DELETE /admin/entitlements/:uid` | 開発者（冪等） | 200 |
| `GET /me/subscriptions` | 本人の `hub_subscriptions`（`owner_id == uid`） | 200 |
| `GET /admin/subscriptions?ownerId=&limit=` | 開発者。一覧（`updated_at DESC`、既定 100・最大 500） | 200 |
| `GET /admin/subscriptions/:subscriptionId` | 開発者。`{ subscription \| null }` | 200 |
| `GET /admin/category-history?limit=` | 開発者。`category_history`（`saved_at DESC`、既定 10・最大 100） | 200 |
| `GET /admin/category-history/:historyId` | 開発者。`{ history \| null }` | 200 |
| `POST /admin/category-history` | 開発者。`{ json (<900000 バイト), version }`。`saved_at`・`saved_by` はサーバ | 201 / 400 `invalid-json|version` |
| `GET /admin/view-pages?limit=` | 開発者。`view_pages` 一覧（`updated_at DESC`） | 200 |
| `GET /admin/view-pages/:pageId` | 開発者。`{ page, docs: [{ docId, html, updatedAt }], private: { memo, updatedAt } \| null }`（`password` なし） | 200 / 400 `invalid-page-id` |
| `PUT /admin/view-pages/:pageId` | 開発者。`{ title, note?, items? (≤30), enabled?, expiresAt? }`。作る 201 / 置き換え 200（`createdAt` は保持。`updatedAt` サーバ） | 201/200 / 400 `invalid-title|note|items|enabled|expires-at|field` |
| `DELETE /admin/view-pages/:pageId` | 開発者。ページ・HTML 文書・管理メモを 1 batch で消す | 200 / 404 |
| `GET /admin/view-pages/:pageId/docs` | 開発者。HTML 文書のメタ一覧（`docId, htmlLength, updatedAt`） | 200 |
| `GET /admin/view-pages/:pageId/docs/:docId` | 開発者。`{ doc \| null }` | 200 / 400 |
| `PUT /admin/view-pages/:pageId/docs/:docId` | 開発者。`{ html }`（≤900,000 バイト） | 201/200 / 400 `invalid-html|id|field` |
| `DELETE /admin/view-pages/:pageId/docs/:docId` | 開発者（冪等） | 200 |
| `GET /admin/view-pages/:pageId/private` | 開発者。`{ private \| null }`（`memo` だけ） | 200 |
| `PUT /admin/view-pages/:pageId/private` | 開発者。`{ memo }`（≤500 バイト）。`password` は受け付けない（400 `invalid-field`） | 201/200 / 400 |
| `DELETE /admin/view-pages/:pageId/private` | 開発者（冪等） | 200 |
| `PUT /admin/config/billing` | 開発者。`{ publicOpen }`。KV `config/billing` に `{ publicOpen, updatedAt, updatedBy }` を書く | 200 / 400 `invalid-public-open|field` / 503（KV なし） |
| `PUT /admin/config/maintenance` | 開発者。`{ active, close?, level, message, services, startsAt?, endsAt?, items? }`（`items` ≤20・`services` ≤10・`message` ≤500 バイト）。KV `config/maintenance` に `updatedAt`／`updatedBy` 付きで書く | 200 / 400 `invalid-level|message|services|items|active|starts-at|ends-at|field` / 503 |
| `PUT /admin/config/categories` | 開発者。`{ json (<900000 バイト), version }`。KV `config/categories` に書く | 200 / 400 `invalid-json|version` / 503 |
| **内部** `PUT /internal/entitlements/:uid` | billing Worker 用。`{ plans?, flags? }` を丸ごと置く（201/200） | 403（キー無し）/ 400 |
| **内部** `PUT /internal/subscriptions/:subscriptionId` | billing Worker 用。作成 201 / 置き換え 200。`{ ownerType, ownerId, plan, interval, currency, status, currentPeriodEnd, cancelAtPeriodEnd, stripeCustomerId, stripeSubscriptionId, updatedBy }` | 201/200 / 400 |
| **内部** `DELETE /internal/subscriptions/:subscriptionId` | billing Worker 用（冪等） | 200 `{ ok, deleted }` |
| **内部** `GET /internal/billing-events/:eventId` | `{ eventId, event \| null }` | 200 |
| **内部** `PUT /internal/billing-events/:eventId` | 冪等: 新規 201 `created:true` / 既存 200 `created:false` | 201/200 / 400 |

- **60 パス（100 メソッド）＋内部 5 エンドポイント**。
- 開発者の一覧系は `limit` で絞れる（範囲外・数値でないものは `400 invalid-limit`）。一覧は上限（500 件など）で切る（Firestore の `limit(500)` と同じ考え方）。

## 5. 時間割の `timetableUserInbox/{uid}` の扱い（正直な差分）

- クライアント（`toolbox/timetable/share.js`）には、メールアドレス宛の `timetableInbox/{email}` とは別に、**UID 宛の `timetableUserInbox/{uid}`** を読み書きするコードがある。しかし:
  - 本番 Firestore ルールに `timetableUserInbox` の `match` が**無い**（全拒否なので実機では動いていないはず）、
  - `schema.sql`（Phase 3-B）にも `timetableUserInbox` の表が**無い**（ETL も移していない）。
- そこで 4-D では、スキーマを増やさずに次の形で招待コード参加を成立させた:
  1. `POST /me/timetable-inbox/join` は `timetable_joins` を作り、**本人のメールの `timetable_inbox.tids` に tid を 1 つ足す**（`joinCode` も記録）。上限は 20 件（スキーマの CHECK と同じ）。
  2. `GET /me/timetables` は「メール宛 `timetable_inbox.tids` ∪ 自分が参加している `timetable_joins`」を返す（ルールの `timetables` get はメール宛だけだったが、join で参加した人も読めるようにした）。
- 結果として、**招待コードでの参加は Google ログイン＋メール確認済みの人に限られる**（ルールの `joins` create が `verifiedGoogle()` を要求しているのと同じ）。メールアドレスの無いアカウント（LINE 等）が招待コードで参加する道は、`timetable_inbox` がメールキーの表である限り無い。**必要になったら、UID 宛の受け取り箱の表を schema に足すかどうかを Phase 6 で決める**（この PR では schema を変えない）。
- クライアントの `timetableUserInbox` を API に差し替えるときは、`/me/timetable-inbox` と `/me/timetable-inbox/join` に読み替える。

## 6. 内部専用・Phase 6 送り（この PR では実装しない表・経路）

| 対象 | 状態 | 理由・次の段取り |
|---|---|---|
| `windows_logons`（Firestore `windowsLogons/*`）＋ `pc/pc.js` の承認 | **未実装（Phase 6）** | PC 側（`_windows-logon` の配布バイナリ）が **Firebase 匿名 Auth** で依頼を作り、`pc/pc.js` が承認する。dual verify は匿名トークンを拒否するので、デバイス用の匿名トークン（または代替の認証）が決まるまで API を作れない。D1 の表はそのまま残る。ルールの認可（`isPc`＝匿名で `uid == pc_uid`、`isAccountHolder`、10 分の有効期限、`keyId == pcKeyId`）は設計済みなので、認証の差し替え後に同じ形で足せる |
| Y-FILTER. 拡張の**端末側**（`devices` の登録・`reported` 更新、`requests` の作成/再送/取り下げ、`team_backups` の保存） | **未実装（Phase 6）** | 端末は `signedIn() && uid == deviceId`（`isDevice()`）。拡張は別リポジトリで、認証（匿名か独自のデバイストークンか）を確認してから API を作る。**管理コンソール側**（読み取り・設定配信・削除・リクエストの返事・バックアップの削除）は 4-D で実装済み |
| `search3958/*/items`（SaeTab 等の保存） | **Phase 6** | `schema.sql` に表が無い（6 件は移行しない判断・README §3）。アプリ側の去就と合わせて決める |
| `karaokeRooms/*`・`karaokeRooms/*/requests`（`lyrics`） | **Phase 6** | ルール外・匿名 Auth 前提（`lyrics/room-firebase.js`）。schema にも無い（4 件は期限切れで移行しない判断） |
| `staff`・`staffInvites`（管理画面スタッフの権限） | **Phase 6** | `schema.sql` に表が無い（`sk-api` が書く想定だが実装・データとも無い）。そのため 4-D の管理画面 API は**開発者だけ**（`can('share.view')` などのスタッフ権限は移植していない）。スタッフを使う画面（SK Share・お知らせ・メンテナンス）を差し替える前に、staff を D1 に持つか決める必要がある |
| `hub_billing`・`hub_stripe_customers`・`hub_stripe_events` | 対象外 | ルールは `allow read, write: if false` の残骸で、コードも未使用（README §3 のとおり作らない） |

## 7. Firestore ルールとの差分・注意点（正直に）

1. **スタッフ権限（`can('share.*')`・`can('maintenance.edit')`・`isStaff()`）は移植していない**（§6）。管理画面の API はすべて `isDeveloper` だけ。`admin_logs` の作成もルールは `isDeveloper() || isStaff()` だが、4-D は開発者だけ。
2. **`inviteGoogle()` の SSO 経由**: ルールは SSO トークンに `google` クレームが付いていれば Google 扱いにするが、新 Auth の `login_provider: "sso"` では Google とみなさない（4-A の `inviteOf`・`isGoogleLogin` と同じ方針）。`GET /admin/invites/:email` の本人読みも同じ。
3. **`timetableUserInbox` が無い**（§5）。招待コード参加はメール宛の受け取り箱に寄せ、`GET /me/timetables` は join も含める。Google 以外のログイン手段では招待コード参加できない（ルールも `verifiedGoogle()` を要求）。
4. **`devices.mode` の旧分岐は無い**: D1 の `devices.mode` は `NOT NULL DEFAULT 'managed'`（ETL が `mode` の無い doc を `managed` にする）。ルールの「`mode` が無い端末に `managed` を付ける update」は起き得ないので、`PATCH /devices/:id` に `mode` を送ると既に値があるものとして `409 mode-locked` を返す。
5. **`DELETE /teams/:teamId` は配下も消す**: ルールは持ち主が `teams/{teamId}` を消すだけ（クライアントが先に端末・リクエスト等を消していた）。4-D はグループ削除で `devices`・`requests`・`pairing_codes`・`team_invites`・`team_backups`・`team_members` も 1 batch で消す（アカウント削除の流れに合わせる）。
6. **`DELETE /admin/timetables/:tid` は招待コードも消す**: ルールの `unpublish`（クライアント）は時間割と配信先だけ消して `timetableInvites` を残していた。4-D は配信やめに合わせて招待コードも消す。
7. **`timetables.owner_uid` は更新のたびに今の開発者になる**（ルールの `ownerUid == request.auth.uid` と同じ）。別の開発者が前に作った配信を更新しても owner_uid は書き換わる。
8. **`requests` の返事と端末の設定配信は別リクエスト**: Firestore クライアントは 1 つの `writeBatch` で「リクエストを approved に」＋「端末の settings を更新（allowList 追加・延長分の加算）」をしていた。API は `PATCH /requests/:id` と `PATCH /devices/:id` の 2 回に分かれる（原子的ではない）。フロント差し替え時は「先に端末の設定を配信 → そのあとリクエストを決める」の順にする（途中で失敗しても未決のリクエストが残るだけで、もう一度押せる）。
9. **`view_pages` のパスワード変更（ID の移動）は 2 回の呼び出し**: Firestore クライアントは新しい ID への保存と古い ID の削除を 1 batch でやっていた。API は `PUT /admin/view-pages/:newId` → `DELETE /admin/view-pages/:oldId`（＋ docs の移動）で、原子的ではない。差し替え時は新しいほうを先に保存してから古いほうを消す。パスワードそのものはサーバに送らない（ID はクライアントで PBKDF2 してから）。
10. **`hub_entitlements` の PATCH は「プランごとの追加/削除」**: Firestore は `setDoc({ plans: { plus: {...} } }, { merge: true })` と `deleteField()` だった。API は `plans: { plus: {...} }` で追加・`plans: { plus: null }` で削除、`flags` は配列の置き換え。**ほかのプランは残す**（クライアントの merge と同じ）。
11. **`hub_entitlements` の内部 PUT は全体置き換え**: billing Worker が `plans.<plan>` を足すだけのときは、既存の `plans` を読んで（`GET /internal/entitlements/:uid` は 4-A からある）マージした結果を `PUT` する想定。billing Worker の書き換えは Phase 6（この PR では既存 Worker は Firestore のまま）。
12. **`hub_subscriptions`・`hub_billing_events` の内部 API は Firestore の REST と形が違う**: camelCase の JSON（`ownerId`・`currentPeriodEnd` など）。billing Worker を D1 に切り替えるときに合わせる。
13. **`pairing_codes` の GET はログイン済みなら誰でも**: ルールの `signedIn()` と同じだが、dual verify は匿名を拒否するので、端末（匿名）の GET は Phase 6。4-D では管理者ログインのユーザーがコードを知っていれば取得できる。
14. **`contacts` の `handledAt`・`repliedAt`・`expireAt` はクライアントの ms を受け取る**: ルールも `request.time` との一致を要求していないため。`null` で消す（Firestore の `deleteField()` と同じ）。`status` は `new|done` だけ。
15. **`admin_logs.expireAt` は既定 365 日後**（クライアントは `now + 1 年`）。指定するときは `now + 366 日` 以下（ルールの `<= request.time + 366d` と同じ）。
16. **`category_history` の `saved_by` はサーバでトークンの uid**（ルールはフィールドの存在だけ）。
17. **`hub_waitlist`・`hub_access_logs`・`hub_blocklist`・`view_pages` 等の公開 GET/POST は 4-A のまま**（変更なし）。4-D は管理側の経路だけを足した。
18. **`config_developers` の書き込み経路は無い**（ルールも読み取りだけ）。開発者の追加・削除は引き続き Firebase コンソール（または将来の専用 API）。
19. **ツールボックスの `key` の更新不可**: ルールの update は `validToolboxData` だけなので `key` の更新は常に拒否＝4-D は `409 already-exists`（既にある場合）。パスフレーズの決め直しは wipe（全削除）→ 新規作成（クライアントの仕様どおり）。
20. **`toolbox` の `updatedAt`・`createdAt` はサーバ時刻**: クライアントは `serverTimestamp()` を送っていた。API では送らない（送ると 400 invalid-field）。
21. **`malu_history` の `clearedAt`・`nagi_data` の `goalUpdatedAt` は数値のまま受け取る**（ルールも `is number`。端末の時刻）。`updatedAt` だけサーバ時刻。
22. **一覧の並び・件数**: Firestore の `orderBy` と `limit` に相当する形にした（並びは §4 の表に記載）。`hub_access_logs` の `site=old|new` はルールの `page >= 'https://…' && page < '…\uffff'` と同等の前方一致。

## 8. 競合・トランザクション・サイズ

- **条件つき更新 / CAS**:
  - `toolbox_keys` の作成: 主キー（`uid`）の UNIQUE に任せ、重複は `409 already-exists`（同時に 2 台で作っても 1 つだけ）。
  - `hub_blocklist` の追加: 主キーの UNIQUE → `409 already-exists`。
  - `team_invites` の参加: 先に `DELETE FROM team_invites WHERE code = ? AND team_id = ? AND expires_at > ?` を実行し、**消せた 1 人だけ**が `team_members` に INSERT する（取り合いに負けたら `409 invite-used`）。その後 INSERT ＋ `teams.last_invite` を 1 batch。
  - `hub_entitlements` の PATCH: 読んだ `plans_json`・`flags_json` が変わっていないときだけ UPDATE する CAS（最大 3 回。負けたら `409 conflict`）。
  - `teams` の作成: 主キーの UNIQUE → `409 already-exists`。
- **D1 `batch`（原子的）**: `DELETE /me/toolbox`（2 文）・`DELETE /me/account`（4-B）・時間割の参加（受け取り箱＋join）・配信の更新（時間割＋配信先＋各受け取り箱）・配信やめ（受け取り箱＋配信先＋joins＋招待＋本体）・チーム削除（7 文）・チーム参加（メンバー＋lastInvite）・ビューア削除（ページ＋docs＋private）・ツールボックス wipe。
- **大量の受け取り箱更新**: `PUT /admin/timetables/:tid` は `emails` を 20 件ずつ `IN (...)` で読む。D1 の 1 リクエストのクエリ数上限を考え、実測（13 件・tids ≤20）の規模では問題ない。
- **サイズ上限（Firestore ルールの `size()`＝UTF-8 バイト数）**:
  - 本文の読み取り上限（`readJson`）: toolbox は doc ごとの上限から算出（memo は約 1.34MB）、SK Share の HTML 1.2MB、時間割 120KB、端末の設定 128KB、プラン 16KB、MALU 履歴 64KB、Nagi 256KB、その他 1〜4KB。超えたら `413 too-large`、壊れた JSON は `400 bad-request`。
  - 1 フィールドの上限は §4 のエラーコード表のとおり（title 80・json 100000・html 900000・memo 500・reason 200・action 40・target 200・detail 500 など）。
- **時刻**: すべてサーバ時刻（`Date.now()`）。クライアントから時刻の列は受け取らない（例外は §7 の 8・14・21 に列挙したものだけ）。

## 9. テスト・検証の結果（2026-12-30、Node 22.12.0 `--experimental-sqlite`）

| スイート | 結果 |
|---|---|
| `_workers/hub-data/phase4d.test.mjs`（新規） | **ALL PASSED (539 checks)** |
| `_workers/hub-data/worker.test.mjs`（4-A・4-B 回帰） | ALL PASSED (576 checks) |
| `_workers/hub-data/study.test.mjs`（4-C 回帰） | ALL PASSED (568 checks) |
| `_workers/hub-data/test.mjs`（スキーマ・掃除） | ALL PASSED (172 checks) |
| `_workers/hub-data/scripts/etl.test.mjs`（ETL） | ALL PASSED (225 checks) |
| `_workers/security-headers.test.mjs`（全 Worker のヘッダー） | all tests passed |
| `wrangler deploy --dry-run`（`env -u CLOUDFLARE_API_TOKEN`） | 成功（Total Upload 407.24 KiB / gzip 57.90 KiB。bindings は 4-A から変更なし） |

`phase4d.test.mjs` が確かめること:

- **認証 401**: トークンなし（`no-token`）・リフレッシュ用・期限切れ・偽造・Firebase の期限切れ・**匿名トークン**（`invalid-token`）
- **メソッド・CORS・セキュリティヘッダー・DB なし（503）**
- **Toolbox**: 接続なし（403 `not-connected`）・アカウントなし（403 `no-account`）・key の作成と round-trip（salt/iv/check が完全一致）・key の二重作成 409・iter/salt/iv/check/バージョン/余分なキーの 400・暗号文 300 バイトの**無劣化ラウンドトリップ（base64 一致・D1 上は `blob` 型・長さ一致）**・更新・上限超過（20001 バイト→`too-large`）・壊れた base64・他のユーザーには見えない・削除・wipe・429（キー `toolbox-write:<uid>`）
- **MALU・Nagi**: 語の作成/更新（`addedAt` を保つ）/削除・バイト上限（word 201・dictionary 41・note 501）・`services.malu` なし 403・`historySync` なしの履歴 PUT 403 `history-sync-off`・履歴 101 件 400・Nagi の goal 9/1441/小数・sessions 3001・型違い、429（`app-write:<uid>`）
- **時間割**: 受け取り一覧（メール宛＋join）・inbox の `verifiedGoogle` 403・招待コード参加（作成/更新/期限切れ 409/不明 404/形式 400/非 Google 403/アカウントなし 403/写真が http 400）・メール配信先の join（201/200・配信先でない人は 403）・開発者の一覧/取得/作成/更新（emails の追加と削除で受け取り箱が変わる）/削除・`too-many`（tids 20 件で 409・何も書かない）・招待コードの発行/一覧/削除/期限/404・joins の一覧と削除、429（`timetable-join`・`timetable-write`）
- **チーム・端末・リクエスト**: 一覧・取得（本人/開発者/非メンバー）・作成/二重作成 409/他 ID 403・メンバー情報の更新（本人/持ち主/他人 403）・メンバー外す/抜ける/持ち主の制約・招待の発行/一覧/取得/参加（1 回きり・期限切れ 409・自分のチーム 409）/削除（持ち主・開発者の期限切れのみ）・バックアップ（持ち主だけ・開発者 403）・ペアリングコード（発行/管理/個人は持ち主だけ/1 件取得は誰でも/削除は管理者か開発者の期限切れ）・端末（持ち主は personal も、共同管理者は managed だけ、開発者は全部／PATCH の settingsRev 増加のみ・`mode-locked` 409／削除は管理者か 1 年以上の端末を開発者）・リクエスト（一覧・取得・返事・削除の条件）・チーム削除の連鎖、429（`team-write`・`team-join`）
- **管理画面**: 非開発者 403（10 経路）・`admin_logs`（一覧・作成・期限切れのみ削除）・`contacts`（絞り込み・取得・PATCH と null 消去・削除）・`hub_waitlist`（一覧・削除）・`hub_access_logs`（uuid/status/site の絞り込み・削除）・`hub_blocklist`（一覧・新規追加・二重 409・大文字 400・削除。公開 GET の回帰）・`hub_invites`（一覧・本人読み/他人 403・作成/再招待/検証/`mailed`/削除）・`hub_entitlements`（一覧・プラン追加と null 削除・flags・検証・削除）・内部 entitlement PUT ・`hub_subscriptions`（内部 PUT/削除・本人の一覧・開発者の一覧・検証）・`hub_billing_events`（内部 GET/PUT の冪等・キー無し 403）・`category_history`・SK Share（一覧・詳細に `password` が無い・作成/置換/検証・docs の CRUD・`html` 900,001 バイト 400・private の `memo` と `password` 拒否・削除）、429（`admin-write:<uid>`）
- **既存の公開系の回帰**（`/health`・`/view-pages/:id`・`/hub/blocklist/:id`・未知のパス 404）
- **公開設定（KV）の更新**: 非開発者 403・billing/maintenance/categories の PUT と KV の値・型/上限の 400・KV バインディングなし 503

## 10. SK に確認してほしい判断点（推奨付き）

1. **Y-FILTER 端末側（`devices` の登録・報告、`requests` の作成、`team_backups` の保存）と `windows_logons` をこのまま Phase 6 送りでよいか** → **推奨: そのまま Phase 6**。どちらもデバイス側の認証（匿名 Auth の代替）が決まってからでないと作れない。4-D は管理コンソール側だけを提供する。
2. **`timetableUserInbox`（UID 宛の受け取り箱）を schema に足すか** → **推奨: 足さない**（ルールにも D1 にも無いルール外の経路）。招待コード参加はメール宛の `timetable_inbox.tids` に寄せ、`GET /me/timetables` で join も含める。メールアドレスの無いアカウント（LINE 等）に時間割を配る必要が出たら、そのときに `timetable_inbox_uid` のような表を migration で足す。
3. **管理画面のスタッフ権限（`staff` / `share.view` 等）を D1 に持つか** → **推奨: Phase 6 で `staff` 表を足すか決めるまで、管理画面の差し替えは開発者だけで進める**（現状 `staff` は `schema.sql` に無く、ルール上のスタッフは当分使わない前提）。SK Share をスタッフに使わせる予定があるなら、その前に staff の移行が必要。
4. **`billing` Worker を D1 に切り替えるタイミング** → **推奨: 4-D の OPEN PR をマージしたあと、別 PR で `_workers/billing` を `/internal/entitlements`・`/internal/subscriptions`・`/internal/billing-events` に差し替える**（4-D は受け皿の API だけを用意。本番の Stripe webhook 宛先・既存 Worker は触っていない）。

## 11. 変更ファイル

- `_workers/hub-data/src/phase4d-core.js`（新規）
- `_workers/hub-data/src/toolbox.js`（新規）
- `_workers/hub-data/src/apps.js`（新規）
- `_workers/hub-data/src/timetable.js`（新規）
- `_workers/hub-data/src/teams.js`（新規）
- `_workers/hub-data/src/admin.js`（新規）
- `_workers/hub-data/src/config-kv.js`（新規）
- `_workers/hub-data/src/routes4d.js`（新規）
- `_workers/hub-data/src/worker.js`（4-D の配線と `/internal/…` 5 経路の追加）
- `_workers/hub-data/phase4d.test.mjs`（新規・539 checks）
- `_workers/hub-data/README.md`（§14 追記）
- `work/sk-hub-phase4d/DESIGN.md`（このファイル）

**変更していないもの**: `schema.sql`・`housekeeping.sql`・`wrangler.jsonc`・`test.mjs`・`worker.test.mjs`・`study.test.mjs`・`scripts/etl.test.mjs`・既存の `src/*`（`worker.js` 以外）・既存の Worker・フロント・本番環境（D1 / KV / Firestore / Worker）。
