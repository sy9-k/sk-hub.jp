# Phase 5-D-2 設計メモ：管理画面 `admin/*` と Y-FILTER. 管理コンソール `y-filter/console.js` の D1／新 Auth 切替

- 日付: 2026-12-31
- 状態: **OPEN の PR まで。本番デプロイ・Cloudflare 設定変更・本番 D1/KV/Firestore への書き込みは一切していない**
- 前提（完了済み）: Phase 2（`auth.sk-hub.jp`）／Phase 3（D1 `sk-hub-data`）／Phase 4-D（`hub-data` の残り API 60 パス・内部 API）／Phase 5-A／5-B（PR #271）／5-C（PR #272）／5-D-1（PR #273・マージコミット `cba052aea451ceb6315daabb62232b82d31958f4`）
- 入力: `work/sk-hub-phase5d/DESIGN.md` §6（5-D-2 の残リスト）・§10（確認点）／`work/sk-hub-phase4d/DESIGN.md` §4・§7／`assets/hub/data-api.js`・`assets/hub/apps-api.js`
- 関連: このブランチは `cba052a`（PR #273 マージ後の `main`）から切っている

## 0. この PR でやること・やらないこと

**やること**

- 新規 `assets/hub/admin-api.js`: 管理画面の API を呼ぶ薄い層（`dataRequest(path, { auth: true })` のみ。Firebase を読み込まない）
- `assets/hub/apps-api.js` に Y-FILTER. 管理コンソール用の関数を追加（`/teams`・`/team-invites`・`/pairing-codes`・`/devices`・`/requests`・`/teams/:id/backups` の削除・公開の `/config/categories`）
- 新規フラグ 2 つ（既定 OFF、`assets/hub/data-api-core.js`、`data-api.js` から再輸出）
  - `ADMIN_DATA_API_ENABLED = false` … 管理画面 `admin/*`
  - `YFILTER_DATA_API_ENABLED = false` … Y-FILTER. 管理コンソール `y-filter/console.js`
- 管理画面 **17 ファイル**の先頭でフラグ分岐（OFF は既存の Firestore のコードパスがそのまま通る）＋ `admin/cleanup/cleanup.js` は `housekeeping.js` の `countTask`/`runTask` 経由で切替（計 18 ファイル）
  - `admin/shared/admin.js`（`startAdmin` の開発者判定・未対応お問い合わせのバッジ・`logAction`・`explain` の DataApiError 対応）
  - `admin/shared/blocklist.js`・`admin/shared/housekeeping.js`（期限切れの掃除）
  - `admin/dashboard.js`・`admin/access/access.js`・`admin/accounts/accounts.js`・`admin/editors/editors.js`・`admin/inbox/inbox.js`・`admin/invites/invites.js`・`admin/logs/logs.js`・`admin/maintenance/maintenance.js`・`admin/migration/migration.js`・`admin/notices/notices.js`・`admin/plans/plans.js`・`admin/settings/settings.js`・`admin/share/share.js`・`admin/teachers/teachers.js`
- `admin/invites/invites.js` の `MAIL_ERRORS` に `"data"` の文言 1 行（5-A からの引き継ぎ。文言は指示どおり `データのしくみに届きませんでした。少し待ってからもう一度お試しください。`）
- `y-filter/console.js`（Firestore の呼び出し約 53 か所）の切替。`onSnapshot` の代わりに「開いたとき・操作のたび・30 秒ごと」の読み直し（ポーリング）
- **時間割 `removePerson` の小修正**（PR #273 確認点 #3）: 「参加している人」からメールの配信先を外すとき、同じメールの `joins` も一緒に外す（新規 `toolbox/timetable/join-targets.js` の純粋関数 `joinTargetsForRemoval`、`share.js` の `removeJoin` は API の 404 を成功として扱う、`timetable/sw.js` v20→v21・`toolbox/sw.js` v32→v33）
- テスト: 新規 `assets/hub/admin-api.test.mjs`（**336 checks**）
- この設計メモ（`work/sk-hub-phase5d2/DESIGN.md`）

**やらないこと（この PR の範囲外）**

- **Worker の変更は無し**（`_workers/hub-data` も他の Worker も未変更。`schema.sql`・`wrangler.jsonc` も未変更）
- **フラグ ON・本番切替・CSP・Service Worker の `data.sk-hub.jp` 除外・CORS・auth のレート制限見直し**（5-E）
- **Firestore のリアルタイム購読が前提のもの**の置き換え以上の作り込み（`admin/inbox` と `console.js` は 60 秒／30 秒のポーリングで代替）
- `admin/articles/articles.js`・`admin/inbox/chat-inbox.js`（support の D1 API のまま）・`admin/files/files.js`・`admin/ops/app.js`（Firestore を読まない。ops は pickle-bridge の API のまま）
- 端末側（Y-FILTER. 拡張の `devices` の登録・`reported` 更新、`requests` の作成、`team_backups` の保存）・`windows_logons`・`y-filter/link/link.js`・`y-filter/firebase-config.js` は Phase 6 のまま
- `sk-admin` Worker の命名シークレット（範囲外。触っていない）

## 1. 切替フラグ（既定は安全側＝OFF）

| 場所 | 定数 | 値 | 意味 |
|---|---|---|---|
| `assets/hub/data-api-core.js` | `ADMIN_DATA_API_ENABLED` | `false` | 管理画面 `admin/*` の切替。`data-api.js` から再輸出 |
| 同上 | `YFILTER_DATA_API_ENABLED` | `false` | Y-FILTER. 管理コンソール `y-filter/console.js` の切替。`data-api.js` から再輸出 |
| 同上 | `DATA_API_ENABLED`（5-B）・`STUDY_DATA_API_ENABLED`（5-C）・`APPS_DATA_API_ENABLED`（5-D-1） | `false` | 5-E で 5 つとも同時に ON にする |

- **ロールバックは該当のフラグを `false` に戻して配信するだけ**（1 ファイル 1 行。ビルド不要）。OFF のあいだは新しい import（`admin-api.js`・`apps-api.js` の追加分）はモジュール読み込みだけで、ネットワークは呼ばない。
- **5-E で ON にするときは 5 つとも同時に true にする**。理由: `admin/shared/admin.js` の `startAdmin` は開発者判定を `GET /authz/developer` に切り替えるが、画面が読むデータ（Firestore のままの画面は無い）はすべて `ADMIN_DATA_API_ENABLED` 側で振り分ける。`console.js` の `disconnectService` と `inviteStatus` は 5-B の `DATA_API_ENABLED` に従うので、`YFILTER_DATA_API_ENABLED` だけ ON にすると接続解除の書き先と読み先が食い違う。
- 管理画面の HTML（`admin/*/index.html`）は未変更（imports は `admin/*.js` の中だけ）。

## 2. 管理画面 `admin/*` の切り替え（旧 Firestore → 新 API）

すべて `adminApi.*`（`assets/hub/admin-api.js`）は `dataRequest(path, { auth: true })` を使う。認証は 5-B と同じ（新 Auth のアクセストークン → refresh → Firebase ID トークンの exchange → Firebase ID トークンのまま dual verify）。

### 2.1 共通部（`admin/shared/`）

| ファイル・関数 | OFF（Firestore） | ON（新 API） |
|---|---|---|
| `admin/shared/admin.js` `startAdmin` の開発者判定 | `getDoc(config/developers)` が読めること | `GET /authz/developer` の `isDeveloper`（読めない→「管理者専用です」の画面は同じ） |
| 同上 未対応お問い合わせのバッジ | `countWhere(contacts where status == new)` | `GET /admin/contacts?status=new&limit=500` の件数（500 件で頭打ち。設計上その規模は無い） |
| 同上 `logAction` | `addDoc(adminLogs)` | `POST /admin/logs`（`uid` はサーバがトークンから入れる） |
| 同上 `explain(err)` | Firestore のコード別の文言 | `DataApiError`（`err.dataError`）を日本語に（`not-developer`/`forbidden`・`rate-limited`・`not-found`・`already-exists`・`conflict`・`not-configured`・`network`・401） |
| `admin/shared/blocklist.js` `isBlocked` | `getDoc(hub_blocklist/{id})` が在ること | `GET /hub/blocklist/:id`（公開）の `blocked` |
| 同上 `block` / `unblock` | `setDoc` / `deleteDoc` | `PUT /admin/blocklist/:id { reason }`（新規のみ。既存は 409 already-exists）/ `DELETE /admin/blocklist/:id` |
| `admin/shared/housekeeping.js` `countTask` / `runTask` | Firestore のクエリで数えて `purgeWhere` | 下表の一覧 API を読んで同じ条件に絞り、1 件ずつ API で消す（1 回 400 件まで） |

**掃除（housekeeping）の API 版の対応**

| id | 一覧 API（読む） | 条件 | 消す |
|---|---|---|---|
| `contacts` | `GET /admin/contacts?limit=500` | `expireAt < now` | `DELETE /admin/contacts/:id` |
| `accessLogs` | `GET /admin/access-logs?limit=500` | `createdAt < now - 1 年` | `DELETE /admin/access-logs/:id` |
| `adminLogs` | `GET /admin/logs?limit=500` | `expireAt < now` | `DELETE /admin/logs/:id`（API は期限切れだけ消せる） |
| `pairingCodes` | `GET /pairing-codes?teamId=`（自分の管理グループぶん） | `expiresAt < now - 1 時間` | `DELETE /pairing-codes/:code` |
| `teamInvites` | `GET /team-invites?teamId=`（同上） | `expiresAt < now - 1 時間` | `DELETE /team-invites/:code` |
| `requestsDecided` | `GET /requests?teamId=&limit=500`（同上） | `decidedAt < now - 7 日` | `DELETE /requests/:id` |
| `requestsOld` | 同上 | `createdAt < now - 30 日` | `DELETE /requests/:id` |
| `devicesIdle` | `GET /devices?teamId=`（同上） | `reportedLastSeenAt ?? pairedAt < now - 1 年` | `DELETE /devices/:id` |
| `timetableInvites` | `GET /admin/timetable-invites`（全件・最新 200） | `expiresAt < now` | `DELETE /admin/timetable-invites/:code` |

### 2.2 画面ごと

| ファイル | OFF（Firestore） | ON（新 API） |
|---|---|---|
| `admin/dashboard.js` 数 | `countWhere`（contacts, requests, accounts, devices, viewPages, hub_blocklist） | `GET /admin/contacts?status=new`・`GET /requests?status=pending`（自分の管理グループぶん）・`GET /accounts`（`limit=200` をたどる `listAllAccounts`）・`GET /devices?teamId=`（同上）・`GET /admin/view-pages`・`GET /admin/blocklist` の件数 |
| 同上 稼働状況 | `getDocFromServer(config/categories)` | `GET /config/categories`（公開。ラベルは「データベース（D1）」） |
| 同上 メンテナンス | `getDocFromServer(config/maintenance)` | `GET /config/maintenance`（404 は null） |
| 同上 移行（24 時間） | `hub_access_logs`（createdAt >= 24h, limit 2000） | `GET /admin/access-logs?limit=500` → `createdAt >= 24h` で絞る |
| 同上 最近のお問い合わせ・最近の操作 | `contacts`/`adminLogs` を 5・6 件 | `GET /admin/contacts?limit=5`・`GET /admin/logs?limit=6` |
| `admin/access/access.js` 一覧 | `getDocs(hub_blocklist)` | `GET /admin/blocklist?limit=500` |
| 同上 記録の絞り込み | `hub_access_logs` の where/orderBy | `GET /admin/access-logs?uuid=|status=blocked|site=old|site=new&limit=500`（絞り込みはサーバ）／既定は `limit=100` |
| `admin/accounts/accounts.js` | `getDoc(accounts/:uid)`・`contacts where uid`・`hub_access_logs where uuid`・`contacts where supportId`・`accounts orderBy createdAt limit 20` | `GET /accounts/:uid`（404 は null）・`GET /admin/contacts?uid=|supportId=&limit=20`・`GET /admin/access-logs?uuid=&limit=300`・`GET /accounts?limit=20` |
| `admin/editors/editors.js` | `accounts/:uid`・`studyContentEditors`・`studySkDrafts`・`studySkContent`・`accounts/:uid/notices`（writeBatch） | `GET /accounts/:uid`・`GET /study/content-editors`・`PUT|DELETE /study/content-editors/:uid`・`GET /study/sk-drafts`・`PUT /study/sk-content/:id`・`DELETE /study/sk-drafts/:id`・`POST /accounts/:uid/notices`（writeBatch は 2〜3 回の呼び出しに分かれる） |
| `admin/inbox/inbox.js` | `onSnapshot(contacts orderBy createdAt limit 300)`・`updateDoc`（status/handledAt/repliedAt/expireAt）・`deleteDoc`・`addDoc(accounts/:uid/notices)` | `GET /admin/contacts?limit=300`（開いたとき・操作のたび・60 秒ごと）・`PATCH /admin/contacts/:id`（時刻はミリ秒の数値、`null` で消す）・`DELETE /admin/contacts/:id`・`POST /accounts/:uid/notices { kind:"reply", contactId }` |
| `admin/invites/invites.js` | `hub_invites`（`limit(500)`）・`hub_waitlist`（`limit(500)`）・`setDoc`・`updateDoc(mailedAt)`・`deleteDoc` | `GET /admin/invites?limit=500`・`GET /admin/waitlist?limit=500`・`PUT /admin/invites/:email { products }`・`POST /admin/invites/:email/mailed`・`DELETE /admin/invites/:email`・`DELETE /admin/waitlist/:entryId`。**メール送信は従来どおり `POST /api/invite-mail`（admin Worker）で、そのあと `mailedAt` を API で付ける** |
| `admin/logs/logs.js` | `adminLogs orderBy createdAt limit 300` | `GET /admin/logs?limit=300` |
| `admin/maintenance/maintenance.js` | `getDoc`/`setDoc(config/maintenance)`（Timestamp） | `GET /config/maintenance`・`PUT /admin/config/maintenance`（日時はミリ秒の数値。`updatedAt`・`updatedBy` はサーバ） |
| `admin/migration/migration.js` | `hub_access_logs`（30 日・createdAt desc・limit 5000） | `GET /admin/access-logs?limit=500` → 直近 30 日で絞る（**500 件を超えると古い日は少なく出る**） |
| `admin/notices/notices.js` | `getDocs(accounts)`・`writeBatch`（400 件ずつ `accounts/:uid/notices`）・`adminLogs limit 200` | `GET /accounts?limit=200` をたどる・`POST /accounts/:uid/notices` を 1 人ずつ（5 人ずつ並列。アカウントが無い UID は 404 no-account → 失敗に数える）・`GET /admin/logs?limit=200` |
| `admin/plans/plans.js` | `config/billing` 読み書き・`accounts/:uid`・`hub_entitlements/:uid`（setDoc merge / deleteField / arrayUnion・arrayRemove）・`hub_entitlements limit 500` | `GET /config/billing`（404 は null）・`PUT /admin/config/billing { publicOpen }`・`GET /accounts/:uid`・`GET /entitlements/:uid`・`PATCH /admin/entitlements/:uid { plans: { [plan]: grant | null }, flags: [...] }`・`GET /admin/entitlements?limit=500` |
| `admin/settings/settings.js` | `config/categories`・`categoryHistory limit 10`・`config/developers` | `GET /config/categories`・`GET /admin/category-history?limit=10`・`GET /config/developers` |
| `admin/share/share.js` | `onSnapshot(viewPages)`・`getDoc(private/admin)`・`getDoc(docs/:id)`・`writeBatch`（保存・パスワード変更・削除） | `GET /admin/view-pages?limit=500`・`GET /admin/view-pages/:id`（page・docs・private）・`PUT /admin/view-pages/:id`・`PUT /admin/view-pages/:id/docs/:docId`・`PUT /admin/view-pages/:id/private`・`DELETE /admin/view-pages/:id/docs/:docId`・`DELETE /admin/view-pages/:id`（ページ・docs・private を 1 batch） |
| `admin/teachers/teachers.js` | `studyTeacherApps`/`studyTeachers`/`studyAdmins`/`studyStaffCodes`・`writeBatch` | `GET /study/teacher-apps|teachers|admins|staff-codes`・`PUT /study/teachers/:uid`・`PATCH /study/teacher-apps/:uid { status, note }`・`DELETE /study/teachers/:uid`・`DELETE /study/admins/:uid`・`POST /study/staff-codes { role:"admin", name }`・`DELETE /study/staff-codes/:code`・`POST /accounts/:uid/notices` |
| `admin/cleanup/cleanup.js` | （未変更）`housekeeping.js` の `countTask`/`runTask` を呼ぶ | 同じ呼び出しがフラグで API 版になる |

### 2.3 画面の値の形の合わせ方

- API の応答は既存の `contactView`・`accessLogView`・`adminLogView`・`inviteView`・`entitlementView` など（`work/sk-hub-phase4d/DESIGN.md` §4）で、Firestore のフィールド名と同じ camelCase。時刻は**ミリ秒の数値**で、画面の `fmtDate`・`fmtDateTime`・`fmtAgo`・`toMillis` は数値も受ける。
- `admin/share/share.js` の一覧・詳細だけは Timestamp のメソッド（`toMillis()`・`toDate()`）を使っているので、API の数値を `asTs()` で同じ形に包んでから既存の描画コードに渡す。
- 数値と Timestamp の混在がある比較は `toMillis(...)`（`admin.js` の輸出）に寄せた（`editors.js`・`teachers.js`・`migration.js`）。

## 3. Y-FILTER. 管理コンソール `y-filter/console.js` の切り替え

`YFILTER_DATA_API_ENABLED` が true のとき、`onSnapshot` の代わりに**読み直し（ポーリング）**で動かす。新しく足した関数は `appsApi`（`assets/hub/apps-api.js`）側。

| これまで（Firestore） | 切替後（新 API） |
|---|---|
| `getDoc(accounts/{uid})`（`hasAccount`） | `GET /me/account` |
| `getDoc/setDoc/updateDoc(teams/{uid})`（`ensureOwnTeam`） | `GET /teams/:uid`（404 なら `PUT /teams/:uid { name, email }`）・名前/メールが違えば `PATCH /teams/:uid/members/:uid` |
| `onSnapshot(teams where members array-contains uid)`（`subscribeTeams`） | `GET /teams` を 30 秒ごと・操作のたび（`apiReloadTeams`） |
| `onSnapshot(devices where ownerUid)`（`subscribeTeam`） | `GET /devices?teamId=`（`apiReloadTeam`） |
| `onSnapshot(teams/{id}/backups)`（持ち主だけ） | `GET /teams/:id/backups`（持ち主のときだけ。`{ deviceId, ... }` を `id = deviceId` に写す） |
| `onSnapshot(pairingCodes where ownerUid)` | `GET /pairing-codes?teamId=` |
| `onSnapshot(requests where ownerUid)` | `GET /requests?teamId=&limit=500`（未処理だけに絞って表示） |
| `onSnapshot(teamInvites where teamId)`（持ち主だけ） | `GET /team-invites?teamId=` |
| `getDoc(config/categories)`（`loadCategories`） | `GET /config/categories`（公開） |
| `backfillDeviceModes`（旧端末に `mode: managed`） | **何もしない**（D1 の `devices.mode` は `NOT NULL DEFAULT 'managed'` で、旧分岐が起きない＝4-D §7-4） |
| 書き込み: `updateDoc(devices)`（`addDeliveries`・`deliver`） | `PATCH /devices/:id { settings, settingsRev: 現在+1, settingsUpdatedBy }` を 1 台ずつ |
| `decideRequest`: `writeBatch`（request 更新＋端末の設定配信） | **先に端末へ `PATCH /devices/:id` → あとで `PATCH /requests/:id { status, decidedBy }`**（4-D §7-8 の順） |
| `bulk-remove`: `writeBatch(delete devices)` | `DELETE /devices/:id` を 1 台ずつ |
| `detail-rename`: `updateDoc(devices,{name})` | `PATCH /devices/:id { name }` |
| `issueCode`: `setDoc(pairingCodes/{code})`（クライアントでコード生成） | `POST /pairing-codes { teamId, ttlMinutes: 30 }`（コードはサーバが作る） |
| `renderPairingList` の削除: `deleteDoc(pairingCodes)` | `DELETE /pairing-codes/:code` |
| 招待コードの発行: `setDoc(teamInvites)`（コード生成） | `POST /team-invites { hours: 24 }` |
| 招待コードの削除: `deleteDoc(teamInvites)` | `DELETE /team-invites/:code` |
| メンバーを外す: `updateDoc(teams, { members: arrayRemove })` | `DELETE /teams/:teamId/members/:uid` |
| グループを抜ける: `updateDoc(teams, ...)` | `POST /teams/:teamId/leave` |
| 招待コードで参加: `getDoc(teamInvites)` → `writeBatch(update teams + delete invite)` | `GET /team-invites/:code`（見本は使わず、そのまま `POST /team-invites/:code/join { name, email }`）。409 の理由（`invite-expired`・`own-team`・`already-member`・`invite-used`）を従来の文言に写す |
| `cleanupStaleData`: `writeBatch` でまとめて削除 | `apiCleanupStale`: 一覧から条件に合うものを選び、1 件ずつ `DELETE`（バックアップ・ペアリングコード・招待コード・リクエスト） |
| `disconnectService`・`inviteStatus` | 未変更（5-B の `DATA_API_ENABLED` 側で API に切り替わる） |

- ポーリングは `API_POLL_MS = 30 秒`。ログアウト・アカウント切替のときにタイマーを止める（`state.userUnsubs`）。
- 画面の描画コード（`renderDevices`・`renderRequests` など）は変更していない（`state` の形を Firestore のときと同じにそろえてある）。

## 4. 時間割 `removePerson` の小修正（PR #273 確認点 #3）

- 問題: 「参加している人」からメールの配信先を外しても、その人が `joins`（時間割を開いて名前・アイコンを書いた記録）に残っていると、`GET /me/timetables` は「メール宛 ∪ joins」なので**届け続ける**。画面の文言「この人の画面から配信した時間割と連絡が消えます」と食い違う。
- 修正:
  - 新規 `toolbox/timetable/join-targets.js`: `joinTargetsForRemoval(person, joins)`（純粋な関数。Firebase・DOM なし）
    - `person.uid` があれば本人を対象に、**メールが一致する joins も対象に**加える（大文字小文字を問わない。uid が違ってもメールが同じなら対象）
    - 一致する joins が無いメールだけの行は、従来どおり本人を 1 回 `removeJoin` に渡す
  - `toolbox/timetable/share.js`: `joinTargetsForRemoval` を再輸出。`removeJoin` の API 版は `DELETE /admin/timetables/:tid/joins/:uid` の **404（もう居ない）を成功として扱う**
  - `toolbox/timetable/timetable.js` の `removePerson`: 配信先の更新（`publish`）のあと、`joinTargetsForRemoval(p, adminCache.joins)` の全員について `removeJoin` を順に呼ぶ
  - Service Worker: `toolbox/timetable/sw.js`（v20→**v21**）と `toolbox/sw.js`（v32→**v33**）の事前キャッシュに `/toolbox/timetable/join-targets.js` を追加
- Firestore の経路（OFF）でも同じようにメール一致の joins を外すので、どちらでも「外す」の結果が画面の文言と一致する。

## 5. 差分・注意点（正直に）

1. **リアルタイム購読（`onSnapshot`）が無くなる**: `admin/inbox` は 60 秒ごと＋操作のたび、`admin/share` は開いたとき＋保存/削除のあと、`console.js` は 30 秒ごと＋操作のたび、に読み直す。別の管理者・別の端末での変更は、その間は画面に出ない。
2. **Firestore の `count`・クエリの絞り込みが無くなる**: 数のカードや掃除は一覧 API の**先頭の最大 500 件（端末は 1000 件）**から数える。それを超えるデータがあると、古いものは数に入らない・掃除されない。いまの実データ規模（ログ・お問い合わせは数百件）では収まる想定。`admin/migration` の 30 日集計と `admin/dashboard` の 24 時間集計は「新しい 500 件から」になる。
3. **掃除の対象範囲**: `pairingCodes`・`teamInvites`・`requests*`・`devicesIdle` は「自分（開発者）が入っている管理グループ」（`GET /teams`）ぶんだけ。開発者が入っていないグループの端末・コードは、Firestore 版では消せていたが API 版では対象外になる。
4. **端末の総数・未処理リクエストの数（ダッシュボード）**: 同じく開発者の管理グループぶんの集計になる（Firestore 版は全体を count していた）。
5. **複数回の呼び出しに分かれる書き込み（原子的ではない）**: 4-D §7 の 8・9 のとおり。
   - `admin/share` の保存（ページ → docs → private → 古い ID の削除）。**新しい ID を先に保存してから古い ID を消す**順にした。
   - `admin/editors`・`admin/teachers` の承認・公開・却下（テーブル更新 → お知らせ → 申請の削除）。お知らせが失敗しても権限そのものは付いた状態になる（Firestore は 1 batch）。
   - `admin/inbox` の返事（お知らせ → contacts の PATCH）。
   - `console.js` の設定配信（端末ごとに `PATCH /devices/:id`）。途中で失敗するとその台から先は配信されない。
6. **`block` は新規のみ**: Firestore の `setDoc` は上書きだったが、`PUT /admin/blocklist/:id` は既にあると 409 `already-exists`（画面は「アクセスを制限」を制限していないときだけ出すので通常は起きない。`explain` で「すでにあります」と出る）。
7. **`hub_entitlements` の `flags` は置き換え**: `arrayUnion`/`arrayRemove` の代わりに、いまの `flags` を読んで足す・外した配列を `PATCH` で送る。ほかの管理者と同時に変えると片方が消えうる（API 側も `flags` は置き換え）。
8. **`admin/plans` の付与は `until` をミリ秒の数値で送る**（Firestore は Timestamp）。`grantedAt` はクライアントの時刻（Firestore は `serverTimestamp()`）。`plan-core.js` の `toMillis` は数値を受けるので判定は同じ。
9. **`admin/teachers` の却下メモはバイト数で切る**（API の上限は UTF-8 の 500 バイト。`clipBytes`）。先生の指導者取り消しで申請の行が無い（指導者コードで承認された等）ときは 404 を無視して指導者の削除だけにする。
10. **`admin/invites` のメール送信は admin Worker のまま**: `POST /api/invite-mail`（Firebase ID トークンを付ける）→ 成功したら `POST /admin/invites/:email/mailed`。`MAIL_ERRORS` に `"data"`（admin Worker が 502 `{ error:"data" }` を返したとき）の文言を追加した。
11. **`console.js` の設定配信は `settingsRev` を「いまの値 + 1」で送る**（Firestore の `increment(1)` の代わり）。API は現在値より小さいと 400 `invalid-settings-rev`。2 人の管理者がほぼ同時に配信すると、後負けの人は 400 になる（画面はトーストで知らせ、読み直しで最新の番号になる）。
12. **`console.js` の `reported.lastSeenAt`**: D1 では `reported_json` の中と `reported_last_seen_at` 列の両方に持つ（ETL で写す）。念のため、`reported.lastSeenAt` が無い端末は `reportedLastSeenAt` で補ってから画面に渡す。
13. **`console.js` の招待コード参加は 1 回の `POST /team-invites/:code/join`**（Firestore は見本を読んでから batch で参加）。409 の理由を従来の文言に写す。
14. **`admin/share` の旧形式 `password`**: D1 の `view_page_private` に `password` 列は無い（4-D で破棄）。ON では `legacyPassword` が常に空になり「旧形式のパスワード」の注意は出ない（保存時に消す処理も不要）。
15. **`admin/inbox` の LINE 返事の PATCH**: `via === "line-chat"` は `repliedAt` だけ、それ以外は `status: done`・`handledAt`・`expireAt` も付ける（Firestore と同じ）。`expireAt` は `now + 1 年`（ms）。
16. **`admin/notices` の一斉送信**: 人数ぶんの `POST /accounts/:uid/notices`（5 並列）。API にまとめて作る経路は無い。アカウントが無い UID は 404 `no-account` で `failed` に数える（Firestore のルールで断られるのと同じ結果）。
17. **`explain()` の文言**: `DataApiError` は `err.dataError` で日本語化する。未知のコードは `うまくいきませんでした（<dataError>）`。
18. **`admin/dashboard` の稼働状況**: 「データベース（Firestore）」の項目は ON のとき「データベース（D1）」に変わり、`GET /config/categories`（公開）を叩く。Firebase Authentication の確認は従来どおり。

## 6. Worker の変更

**Worker 変更なし**（`_workers/hub-data` も他の Worker も触っていない。`schema.sql`・`wrangler.jsonc`・`housekeeping.sql` も未変更）。5-D-2 で必要な API は 4-D の 60 パス＋4-A〜4-C の既存 API で足りた（不足・契約ズレは見つからなかった）。
- 5-E でフラグを ON にする前に、5-D-1 の Worker 変更（`PATCH /me/account { services }`・`GET /timetable-invites/:code`）を含む `sk-hub-data` の deploy が要る（5-D-1 の手順のまま）。

## 7. 5-E までの確認点（推奨付き）

| # | 論点 | この PR の実装 | 推奨・確認したいこと |
|---:|---|---|---|
| 1 | フラグの数（`ADMIN_DATA_API_ENABLED` と `YFILTER_DATA_API_ENABLED` の 2 つ） | 画面の系統ごとに分けた（どちらも既定 false） | **推奨: このまま**。5-E では 5 つ（DATA・STUDY・APPS・ADMIN・YFILTER）を同時に true にする |
| 2 | `console.js` のポーリング間隔・`admin/inbox` の 60 秒 | コンソール 30 秒・お問い合わせ 60 秒 | **推奨: このまま**。リアルタイム性が要るなら 5-E 後に間隔だけ短くする |
| 3 | 掃除・集計が「先頭 500 件」と「開発者の管理グループぶん」に限られる（§5-2・§5-3） | 一覧 API の上限に合わせた | **推奨: このまま 5-E へ**。実データは 500 件未満。超えたら 4-D の一覧に `before`/件数や絞り込みの追加を検討（5-E では不要） |
| 4 | `admin/notices` の一斉送信が 1 人ずつ（5 並列） | まとめて作る API は無い | **推奨: このまま**。人数が数百人規模になったらバッチ API を 4-D に足す |
| 5 | `console.js` の `settingsRev` を「現在 + 1」で送る（同時配信で 400 になりうる） | 画面はトーストで知らせ、読み直しで最新の番号を取る | **推奨: このまま**。必要なら API に `settingsRevDelta` を足す |
| 6 | `admin/share` の保存が複数呼び出し（原子性が弱い） | 新しい ID を先に保存→古い ID を消す | **推奨: このまま**（4-D §7-9 の想定どおり） |
| 7 | 5-E の CSP `connect-src`: admin.sk-hub.jp のページは CSP 未設定（`admin/ops` だけ CSP あり）、sk-hub.jp は既存の CSP に `data.sk-hub.jp`・`auth.sk-hub.jp` を足す | 5-E | **推奨: 5-E で `admin/*` の全ページ（ops を除く）の CSP を入れるなら `connect-src` に `https://data.sk-hub.jp https://auth.sk-hub.jp` を追加**。入れる前に ON にすると `admin.sk-hub.jp` から `data.sk-hub.jp` への fetch は CSP で止まらない（CSP が無いため）ので、5-E で CSP を足すときに同時に許可する |
| 8 | `admin/invites` のメール送信（`/api/invite-mail`）は admin Worker のまま。Firebase ID トークンを付けて送る | 未変更 | **推奨: このまま**（admin Worker は `/internal/authz/developer` で判定しているので D1 側に依存済み） |

## 8. テスト・検証の結果（2026-12-31、Node 22.24.0）

| 実行 | 結果 |
|---|---|
| `node --experimental-sqlite assets/hub/admin-api.test.mjs`（新規） | **ALL PASSED (336 checks)** |
| `node --experimental-sqlite assets/hub/apps-api.test.mjs` | ALL PASSED (209 checks)（契約の抽出で +5） |
| `node --experimental-sqlite assets/hub/data-api.test.mjs` | ALL PASSED (113 checks) |
| `assets/hub/artichoke-connect.test.mjs`・`artichoke-sso.test.mjs`・`sk-memo-map.test.mjs`・`sk-memo-sync.test.mjs`・`sk-migrate-0f8.test.mjs`・`sk-store.test.mjs`・`assets/regions.test.mjs`・`view/view-core.test.mjs`・`toolbox/shared/sync-crypto.test.mjs` | すべて通過 |
| `node --experimental-sqlite study/api.test.mjs` | ALL PASSED (298 checks) |
| `node --experimental-sqlite _workers/hub-data/worker.test.mjs` | ALL PASSED (593 checks) |
| `node --experimental-sqlite _workers/hub-data/phase4d.test.mjs` | ALL PASSED (591 checks) |
| `node --experimental-sqlite _workers/hub-data/study.test.mjs` | ALL PASSED (578 checks) |
| `node --experimental-sqlite _workers/hub-data/test.mjs` | ALL PASSED (172 checks) |
| `node --experimental-sqlite _workers/hub-data/scripts/etl.test.mjs` | ALL PASSED (225 checks) |
| `_workers/security-headers.test.mjs`・`_workers/kr/region-routing.test.mjs`・`_workers/admin/invite-mail.test.mjs` | all tests passed |
| 構文チェック（`node --check`。変更・新規の JS すべて） | すべて OK |
| `wrangler deploy --dry-run` | **Worker を変更していないので実施不要** |

`assets/hub/admin-api.test.mjs` が確かめること:

1. **フラグ既定 OFF**（`data-api-core.js`・`data-api.js`）・管理画面 17 ファイル＋ `cleanup.js`（housekeeping 経由）の切替の入り口・Firestore の経路が残っていること（ロールバック可）・`invites.js` の `MAIL_ERRORS` の `"data"` 文言・`admin-api.js` が Firebase を読み込まないこと・時間割の `joinTargetsForRemoval` と SW の事前キャッシュ
2. **契約**: `admin-api.js` から抽出した全経路と、管理画面・コンソールが使うメソッド付き 80 組が Worker（`routes4d.js`・`study-routes.js`・`worker.js` の直書き）に実在する
3. **小物**: `dataReason`・`isDataError`・`joinTargetsForRemoval`（本人だけ・メールのみの行から同じメールの joins・uid 違いでもメール一致・一致なし・joins 無し）
4. **実 Worker 結合（`:memory:` D1・使い捨て ES256 鍵・dual verify・メモリの KV）**:
   - 開発者判定（非開発者は 403）・`PUT/GET` の KV（billing・maintenance・categories）
   - 操作の記録（作成・一覧・期限内は消せない 403 `not-expired`・期限切れは消せる）
   - お問い合わせ（`status`・`uid`・`supportId` の絞り込み・PATCH の値と `null` 消去・削除）
   - 早期アクセス（一覧・削除）・アクセス記録（`uuid`・`status`・`site=old|new`・削除・`createdAt` は ms）
   - ブロックリスト（公開 `isBlocked`・追加・二重 409・一覧・削除）
   - 招待（作成・一覧・`mailed`・再招待で `mailedAt` が消える・削除）
   - プラン（`plans` の付与・`flags` の置き換え・`plans.plus = null` で外す・一覧・`getEntitlement`）
   - 変更履歴（一覧・`savedBy` はサーバ）
   - SK Share（作成・docs・private・取得・削除・無いページは `page: null`）
   - アカウント（`listAccounts` のページ・`listAllAccounts` で全件・404 を null・お知らせ作成で D1 の `notices` に入る・アカウント無しは 404 `no-account`）
   - SK Study の管理（指導者申請・指導者・編集者・総合管理者のコード・認定コンテンツの申請と公開）
   - 時間割の招待コード（一覧・削除）
   - 管理コンソール（チームの作成・取得・表示名の更新・招待の発行〜参加（1 回きり）・メンバーを外す・自分で抜ける・招待コードの削除・グループ削除（他人のは 403）・端末の一覧/設定配信（`settingsRev` は戻せない）/削除・リクエストの一覧/返事/削除・ペアリングコードの発行/一覧/削除・バックアップの削除）
   - 時間割の「外す」: メール配信を外しても joins が残れば届く → `joinTargetsForRemoval` で同じメールの joins を選び、`adminRemoveTimetableJoin` で外すと届かなくなる／2 回目は 404（`removeJoin` で吸収）

## 9. ファイル一覧（この PR）

| パス | 中身 |
|---|---|
| `assets/hub/admin-api.js`（新規） | 管理画面の API 層（開発者・設定・ログ・お問い合わせ・アカウント・ブロックリスト・早期アクセス・アクセス記録・招待・プラン・変更履歴・SK Share・SK Study 管理・時間割の招待コード） |
| `assets/hub/admin-api.test.mjs`（新規） | テスト 336 チェック |
| `toolbox/timetable/join-targets.js`（新規） | `joinTargetsForRemoval`（時間割の「外す」で joins から外す対象。純粋な関数） |
| `assets/hub/apps-api.js` | 管理コンソール用の関数を追加（チーム・招待・ペアリングコード・端末・リクエスト・バックアップ・公開の categories） |
| `assets/hub/data-api-core.js`・`assets/hub/data-api.js` | `ADMIN_DATA_API_ENABLED = false`・`YFILTER_DATA_API_ENABLED = false` の追加と再輸出 |
| `admin/shared/admin.js`・`blocklist.js`・`housekeeping.js` | 共通部の切替（開発者判定・バッジ・記録・エラー文言・ブロックリスト・掃除） |
| `admin/dashboard.js`・`access/access.js`・`accounts/accounts.js`・`editors/editors.js`・`inbox/inbox.js`・`invites/invites.js`・`logs/logs.js`・`maintenance/maintenance.js`・`migration/migration.js`・`notices/notices.js`・`plans/plans.js`・`settings/settings.js`・`share/share.js`・`teachers/teachers.js` | 画面ごとの切替（＋`invites.js` の `MAIL_ERRORS` の `"data"` 1 行） |
| `y-filter/console.js` | 管理コンソールの切替（API モード: `apiStart`・`apiReloadTeams`・`apiReloadTeam`・`apiCleanupStale` と各書き込み） |
| `toolbox/timetable/share.js`・`timetable.js`・`toolbox/timetable/sw.js`・`toolbox/sw.js` | `removePerson` の小修正と `join-targets.js` の事前キャッシュ（キャッシュ名 v21・v33） |
| `work/sk-hub-phase5d2/DESIGN.md`（新規） | この設計メモ |

**変更していないもの**: `_workers/*`（全 Worker）・`schema.sql`・`wrangler.jsonc`・`housekeeping.sql`・`admin/*/index.html`・`admin/articles`・`admin/files`・`admin/ops`・`admin/inbox/chat-inbox.js`・`y-filter/link/*`・`y-filter/firebase-config.js`・本番環境（D1 / KV / Firestore / Worker）・Cloudflare の設定。
