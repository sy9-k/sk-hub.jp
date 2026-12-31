# Phase 5-D 設計メモ：Toolbox・その他アプリ・管理画面フロントの D1／新 Auth 切替

- 日付: 2026-12-31
- 状態: **OPEN の PR まで（5-D-1）。5-D-2 は未着手（この文書に残件を明記）。本番デプロイ・Cloudflare 設定変更・本番 D1/KV/Firestore への書き込みは一切していない**
- 前提（完了済み）: Phase 2（`auth.sk-hub.jp`）／Phase 3（D1 `sk-hub-data`）／Phase 4-D（`hub-data` の残り API 60 パス・内部 API）／Phase 5-A（既存 Worker の内部 API 切替）／Phase 5-B（公開系＋アカウント基盤フロント、PR #271）／Phase 5-C（SK Study フロント、PR #272 マージ済み・コミット `19e5d4b`）
- 入力: `work/sk-hub-phase5b/DESIGN.md` §6／`work/sk-hub-phase5c/DESIGN.md` §6／`work/sk-hub-phase4d/DESIGN.md` §4〜§7／`assets/hub/data-api.js`・`data-api-core.js`
- 関連: 本ブランチは `19e5d4b`（PR #272 マージ後）から切っている

## 0. この PR でやること・やらないこと

Phase 5-D は対象が広い（アプリ 9 ファイル＋管理画面 20 ファイル超）ため、**5-D-1（アプリ系）をこの PR で完結**させ、**5-D-2（管理画面 `admin/*` と `y-filter/console.js`）は次の PR** に回す（§6 に全件の残リスト）。5-D-1 は Toolbox・MALU・Nagi・LINE・時間割・アカウント画面の残りを、PR #271／#272 と同じ流儀（既定 OFF の切替フラグ＋`dataRequest` 再利用）で切替える。

**やること**

- 新規 `assets/hub/apps-api.js`: アプリ系の API を呼ぶ薄い層（Firebase を読み込まない。`dataRequest(path, { auth: true })` のみ）
- 新規 `toolbox/shared/sync-core-api.js`: Toolbox の暗号文同期（`/me/toolbox/*`）の新 API 版。Firebase・DOM を読み込まない形にしてテスト可能にした（同期のまとめ方・暗号は従来の `sync-merge.js`・`sync-crypto.js` をそのまま使う）
- 新規フラグ `APPS_DATA_API_ENABLED = false`（`assets/hub/data-api-core.js`。`data-api.js` から再輸出）
- 各ファイルに関数の先頭でフラグ分岐を追加（OFF のときは既存の Firestore のコードパスをそのまま通る）
  - `toolbox/shared/sync-core.js`（`accountState`・`createKey`・`unlock`・`wipe`・`syncApps`・`notices`）
  - `toolbox/shared/line-account.js`（アカウント読み取りを `assets/hub/account.js` の `readMyAccount` に統一。Firestore の直接 import を削除）
  - `assets/hub/sk-memo-sync.js`（`dataApiBackend()` を追加。`skMemoSync()` がフラグで振り分け）
  - `dictionary/account.js`（アカウント・単語帳・検索履歴・historySync の切りかえ）
  - `nagi/account.js`（アカウント・`/me/nagi`）
  - `line/center.js`（アカウント・お知らせ）
  - `toolbox/timetable/share.js`（受け取り・招待コード・配信・参加者）
  - `account/account-page.js` の残り（Toolbox／Nagi／MALU／コンソールの件数、エクスポート、削除のサブ）
  - `toolbox/naming/index.html`（お問い合わせ送信を `POST /contacts` へ。インラインの `var DATA_API = false;`）
- `assets/hub/account.js`: `readMyAccount(uid)` を輸出し、`DATA_API_ENABLED || APPS_DATA_API_ENABLED` で `GET /me/account` を使う（アプリ側の書き込み先と読み先をそろえるため）
- Toolbox の Service Worker 8 本（`toolbox/sw.js` と各アプリ）: 事前キャッシュに `/toolbox/shared/sync-core-api.js` を追加し、キャッシュ名を 1 つ上げた（`study/sw.js` の 5-C と同じ）
- **Worker の最小変更（`_workers/hub-data` のみ・2 経路）**（§4）。4-D の API に足りなかった次の 2 つだけ
  1. `PATCH /me/account` に `services` の部分更新を追加（接続済み MALU の `historySync`（真偽）だけ）
  2. `GET /timetable-invites/:code`（ログイン済みなら誰でも。`code`・`tid`・`title`・`expiresAt` だけ）＝招待コードの見本
- テスト: 新規 `assets/hub/apps-api.test.mjs`（**204 checks**）＋ Worker テスト 2 本に 5-D-1 のケースを追加（phase4d 582→591、worker 581→593）
- この設計メモ（`work/sk-hub-phase5d/DESIGN.md`）

**やらないこと（この PR の範囲外）**

- **5-D-2**: `admin/*` の 20 ファイル超（§6.1）と `y-filter/console.js`・`y-filter/link/link.js`（§6.2）
- **フラグ ON・本番切替・CSP（`connect-src`）・Service Worker の `data.sk-hub.jp`／`auth.sk-hub.jp` 除外・`www.sk-hub.jp` の auth CORS・auth のレート制限見直し**（5-E）
- `pc/pc.js`（`windowsLogons`＝匿名 Auth 依存）・`assets/hub/plan-core.js` の `fetchEntitlement()`（未使用）・`y-filter/firebase-config.js`・`support/articles.js`・`assets/hub/sk-store.js`（Phase 6）
- `sk-hub-data` 以外の Worker の変更、`schema.sql`・`wrangler.jsonc` の変更

## 1. 切替フラグ（既定は安全側＝OFF）

| 場所 | 定数 | 値 | 意味 |
|---|---|---|---|
| `assets/hub/data-api-core.js` | `APPS_DATA_API_ENABLED` | `false` | 5-D-1（Toolbox 同期・MALU・Nagi・LINE のアカウントセンター・時間割の配信・アカウント画面の残り・sk-memo-sync）の切替。`data-api.js` から再輸出 |
| 同上 | `DATA_API_ENABLED`（5-B）・`STUDY_DATA_API_ENABLED`（5-C） | `false` | 5-E で 3 つを同時に ON にする |

- **ロールバックは `APPS_DATA_API_ENABLED` を `false` に戻して配信するだけ**（1 ファイル 1 行。ビルド不要）。
- **5-E で ON にするときは `DATA_API_ENABLED`・`STUDY_DATA_API_ENABLED`・`APPS_DATA_API_ENABLED` を同時に true にする**。`APPS_DATA_API_ENABLED` だけ ON にした場合の挙動（正直に）:
  - アカウントの読み取り（`readMyAccount`）・通知の未読（`account.js` の `countUnread` 等）は 5-B のフラグに従うため、`DATA_API_ENABLED` が OFF なら Firestore から読む。`APPS_DATA_API_ENABLED` は読み先をそろえるため `readMyAccount` だけは新 API へ寄せてあるが、`PATCH /me/account` の `services`（historySync）は新 API へ書くので、**`DATA_API_ENABLED` も ON にするのが前提**（5-E の手順に明記）。
- OFF のとき: 新しい import（`apps-api.js`・`sync-core-api.js`・`data-api.js`）は構文チェックとモジュール読み込みだけで、ネットワークは呼ばない（既存の Firestore のコードパスがそのまま通る）。
- 例外: `toolbox/shared/line-account.js` は Firestore の直接 import をやめ、`account.js` の `readMyAccount`（OFF は Firestore の `getDoc`）を経由する。挙動は同じ・ネットワークも同じ。

## 2. 5-D 全体の棚卸し（対象ファイルと 5-D-1／5-D-2 の割り振り）

### 2.1 5-D-1（この PR で切替済み）

| ファイル | これまで（OFF） | 切替後（ON） |
|---|---|---|
| `toolbox/shared/sync-core.js` ＋ 新規 `sync-core-api.js` | `runTransaction` で `accounts/{uid}/toolbox/*`、`accounts/{uid}`、`notices` | `GET/PUT /me/toolbox[/:docId]`・`DELETE /me/toolbox`・`GET /me/account`・`GET /me/notices` |
| `toolbox/shared/line-account.js` | `getDoc(accounts/{uid})` | `readMyAccount`（`GET /me/account`） |
| `assets/hub/sk-memo-sync.js` | `firestoreBackend`（`runTransaction`） | `dataApiBackend`（`/me/toolbox/*`） |
| `dictionary/account.js` | `accounts/{uid}`・`maluWords`（`onSnapshot`）・`malu/history`・`updateDoc(services.malu.historySync)` | `GET /me/account`・`GET/PUT/DELETE /me/malu/words[/:id]`・`GET/PUT/DELETE /me/malu/history`・`PATCH /me/account { services }` |
| `nagi/account.js` | `accounts/{uid}`・`accounts/{uid}/nagi/data` | `GET /me/account`・`GET/PUT/DELETE /me/nagi` |
| `line/center.js` | `getDoc(accounts/{uid})`・`getDocs(accounts/{uid}/notices)` | `GET /me/account`・`GET /me/notices?limit=30` |
| `toolbox/timetable/share.js` | `timetables`・`timetableInbox`・`timetableUserInbox`・`timetableInvites`・`joins`・`config/developers` | `/me/timetables`・`/me/timetable-inbox`・`/me/timetable-inbox/join`・`/me/timetable-joins`・`/timetables/:tid/join`・`/timetable-invites/:code`・`/admin/timetables…`・`/admin/timetable-invites…`・`/authz/developer` |
| `toolbox/naming/index.html` | Firestore REST `contacts` POST | `POST /contacts`（`DATA_API` フラグ。既定 false） |
| `account/account-page.js`（残り） | `toolbox/key`・`nagi/data`・`maluWords` の件数、`devices`/`teams` の件数、エクスポート一式、削除のサブ（MALU・Nagi・Toolbox・時間割・コンソール） | `GET /me/toolbox/key`・`GET /me/nagi`・`GET /me/malu/words`・`GET /devices`・`GET /teams`・`GET /teams/:uid/backups`・エクスポート（§2.3）・削除（§2.3） |

### 2.2 5-D-1 のうち「触らなかった」もの（Phase 6 送り・理由つき）

| 対象 | 理由 |
|---|---|
| `pc/pc.js`（`windowsLogons`） | 匿名 Auth の PC 側と対。4-D で Phase 6 送り（dual verify は匿名トークンを拒否する） |
| `assets/hub/plan-core.js` の `fetchEntitlement()`（L171） | **どこからも呼ばれていない**（grep で呼び出し 0 件）。使うなら `/me/entitlements` か `/internal/entitlements/:uid` へ。この PR では触らず Phase 6 の掃除対象に残す |
| `y-filter/firebase-config.js`・`y-filter/link/link.js` | 拡張の端末側（`isDevice`・匿名 Auth）。4-D で Phase 6 送り。`y-filter/firebase-config.js` は Phase 6 で削除予定なので壊さない |
| `assets/hub/sk-login.js`・`sk-store.js`（Search3958） | Phase 6（`search3958/*/items`） |

### 2.3 旧 Firestore → 新 API の対応表（5-D-1）

**アカウント・お知らせ・開発者（4-B/4-A の既存 API）**

| 旧 | 新 | 使う側 |
|---|---|---|
| `getDoc(accounts/{uid})` | `GET /me/account`（`{ account }`。無ければ null） | Toolbox・MALU・Nagi・LINE・時間割・`readMyAccount` |
| `getDocs(accounts/{uid}/notices)`（新しい順 5 / 30 件） | `GET /me/notices?limit=5｜30`（`{ notices, unread, noticesSeenAt }`） | Toolbox の新着通知・LINE のアカウントセンター |
| `getDoc(config/developers)` | `GET /authz/developer`（`{ isDeveloper }`） | 時間割の管理者判定 |

**Toolbox（4-D の暗号文同期。クライアントは復号したまま、サーバは BLOB を base64 で往復）**

| 旧 | 新 | 備考 |
|---|---|---|
| `getDoc(accounts/{uid}/toolbox/key)` | `GET /me/toolbox/key`（`{ key }`／null） | `{ v, id, salt, iter, iv, check, createdAt }`（salt/iv/check は base64） |
| `setDoc(toolbox/key)`（作るだけ） | `PUT /me/toolbox/key` `{ v:1, id, salt, iter, iv, check }` | 既にあれば 409 `already-exists` → 従来の `exists` に写す |
| `runTransaction` で `toolbox/{app}` 読み→まとめ→書き | `GET /me/toolbox/:app` → まとめ → `PUT /me/toolbox/:app` `{ v:1, k, z, iv, data }` | 書いたあとに再読して k/z/iv/data を照合。別端末の書き込みで変わっていたら読み直してまとめ直す（最大 3 回） |
| `deleteDoc` ×8（wipe） | `DELETE /me/toolbox`（7 doc＋key を 1 batch） | 戻り値 `{ ok, docs, key }` |

**MALU（4-D の単語帳・検索履歴）**

| 旧 | 新 | 備考 |
|---|---|---|
| `onSnapshot(accounts/{uid}/maluWords)` | `GET /me/malu/words`（`{ words }`） | リアルタイム購読は無い（開いたとき・操作したときに読み直す＝§5-2） |
| `setDoc(maluWords/{id}, { word, dictionary, addedAt: serverTimestamp() })` | `PUT /me/malu/words/:id` `{ word, dictionary }` | `addedAt` はサーバ時刻。201/200 |
| `deleteDoc(maluWords/{id})` | `DELETE /me/malu/words/:id` | 冪等 |
| `getDoc(malu/history)` | `GET /me/malu/history`（`{ history }`／null） | `{ items, clearedAt, updatedAt }` |
| `setDoc(malu/history, { items, clearedAt, updatedAt: serverTimestamp() })` | `PUT /me/malu/history` `{ items, clearedAt }` | `services.malu.historySync === true` のときだけ（違えば 403 `history-sync-off`＝Firestore ルールと同じ） |
| `deleteDoc(malu/history)` | `DELETE /me/malu/history` | |
| `updateDoc(accounts/{uid}, { "services.malu.historySync": on })` | `PATCH /me/account` `{ services: { malu: { historySync: on } } }` | **4-D に無かった → Worker に最小追加（§4-1）**。`connectedAt` は保つ |

**Nagi（4-D）**

| 旧 | 新 | 備考 |
|---|---|---|
| `getDoc(accounts/{uid}/nagi/data)` | `GET /me/nagi`（`{ nagi }`／null） | `{ sessions, goal, goalUpdatedAt, updatedAt }` |
| `setDoc(nagi/data, { sessions, goal, goalUpdatedAt, updatedAt: serverTimestamp() })` | `PUT /me/nagi` `{ sessions, goal, goalUpdatedAt }` | `goal` は 10〜1440 の整数（Firestore ルールと同じ）。`updatedAt` はサーバ |
| （削除は無し） | `DELETE /me/nagi`（アカウント削除・接続解除の wipe で使用） | |

**時間割の配信（4-D）**

| 旧 | 新 | 備考 |
|---|---|---|
| `getDoc(accounts/{uid})` ＋ `getDoc(timetableInbox/{email})` ＋ `getDoc(timetableUserInbox/{uid})` ＋ 各 `getDoc(timetables/{tid})` | `GET /me/account` ＋ `GET /me/timetables`（メール宛 ∪ joins をまとめて返す） | `timetableUserInbox` は D1 に無いため `timetable_inbox.tids`＋`timetable_joins` に寄せてある（4-D §5） |
| `getDoc(timetables/{tid}/private/members)` | `GET /admin/timetables/:tid` の `members` | 開発者のみ |
| `writeBatch(timetables + members)` ＋ 各メールの `timetableInbox` の tids を `arrayUnion/arrayRemove` | `PUT /admin/timetables/:tid` `{ title, json, emails }` | 配信先と各受け取り箱の tids をサーバが 1 batch で合わせる。20 件超で 409 `too-many`（何も書かない） |
| `deleteDoc(members)` ＋ `deleteDoc(timetables/{tid})` ＋ 受け取り箱・joins の掃除 | `DELETE /admin/timetables/:tid` | 受け取り箱・配信先・joins・招待コード・本体を 1 batch（4-D §7-6） |
| `getDoc(timetableInvites/{code})`（参加前の見本） | `GET /timetable-invites/:code`（`{ invite: { code, tid, title, expiresAt } }`／null） | **4-D に無かった → Worker に最小追加（§4-2）** |
| `setDoc(timetableInvites/{code})` | `POST /admin/timetable-invites` `{ tid, title, days }` → `{ invite }` | コードはサーバが生成（8 文字） |
| `getDocs(timetableInvites where tid ==)` | `GET /admin/timetable-invites?tid=` | `createdAt DESC`・最大 200 |
| `deleteDoc(timetableInvites/{code})` | `DELETE /admin/timetable-invites/:code` | 404 は従来の「消せなかった」 |
| `getDocs(timetables/{tid}/joins)` | `GET /admin/timetables/:tid/joins` | `joinedAt DESC` |
| `deleteDoc(joins/{uid})` ＋ 受け取り箱の tids から削除 | `DELETE /admin/timetables/:tid/joins/:uid` | 受け取り箱からもサーバが除く。メールの配信先の人は `PUT /admin/timetables/:tid { emails }` が受け取り箱を除く（`removeJoin` は uid のある人だけ呼ぶ） |
| `setDoc/updateDoc(joins/{uid})`（自分。メールの配信先） | `POST /timetables/:tid/join` `{ name, photo, color }` | Google ログイン＋メール確認済みで、`timetable_private.emails` に居るときだけ（4-D） |
| `writeBatch(joins/{uid} ＋ timetableUserInbox/{uid})`（招待コード） | `POST /me/timetable-inbox/join` `{ code, name, photo, color }` | 409 `invite-expired`／`too-many`、404 `not-found` を従来の code に写す。Google ログイン＋メール確認済みの人に限る（4-D §5＝§5-3） |

**アカウント画面の残り（エクスポート・削除・件数）**

| 画面・処理 | 旧 | 新 |
|---|---|---|
| Toolbox の件数（`renderToolbox`） | `getDoc(accounts/{uid}/toolbox/key)` | `GET /me/toolbox/key` |
| Nagi の件数（`renderNagi`） | `getDoc(nagi/data)` | `GET /me/nagi` |
| MALU の件数（`renderMalu`） | `getCountFromServer(maluWords)` | `GET /me/malu/words` の件数 |
| コンソールの件数（`renderConsole`） | `getCountFromServer(devices where ownerUid)` ＋ `getDocs(teams where members contains)` | `GET /devices`（既定 teamId=uid）＋ `GET /teams` から `id !== uid` を数える |
| エクスポート | `teams`・`devices`・`notices`・`maluWords`・`malu/history`・`teams/{uid}/backups`・`nagi/data`・`timetableInbox/{email}`・`timetableUserInbox/{uid}`・`studyClasses`・`toolbox` 8 件 | `GET /teams`・`GET /devices`・`GET /me/notices?limit=100`・`GET /me/malu/words`・`GET /me/malu/history`・`GET /teams/:uid/backups`（403 は空）・`GET /me/nagi`・`GET /me/timetable-inbox`・`GET /me/study/classes`（`STUDY_DATA_API_ENABLED` のとき）・`GET /me/toolbox/:docId` ×8。JSON の形は従来と同じ（`timetableUserInbox` は新 API では `null`＝招待コード参加も `timetableInbox.tids` に入るため） |
| 削除 `deleteMaluData` | `getDocs(maluWords)` を batch 削除＋`deleteDoc(malu/history)` | `GET /me/malu/words` → 各 `DELETE /me/malu/words/:id` ＋ `DELETE /me/malu/history` |
| 削除 `deleteNagiData` | `deleteDoc(nagi/data)` | `DELETE /me/nagi` |
| 削除 `deleteToolboxData` | `deleteDoc` ×8 | `DELETE /me/toolbox`（wipe） |
| 削除 `deleteTimetableInbox` | `timetableUserInbox/{uid}`・`timetableInbox/{email}` を削除 | `DELETE /me/timetable-inbox`（Google でない人は 403 を押し黙る） |
| 削除 `deleteConsoleData` | `devices`・`requests`・`pairingCodes`・`teamInvites`・`backups` を削除、`teams` の `members` から抜け、自分の `teams/{uid}` を削除 | `GET /teams` → 自分のグループは `DELETE /teams/:uid`（配下も 1 batch）、ほかは `POST /teams/:id/leave` |
| お知らせの削除（`deleteServiceData` の先頭） | `getDocs(accounts/uid/notices)` を削除 | `DATA_API_ENABLED` のときは `DELETE /me/account` が D1 の notices を一緒に消すのでスキップ（OFF は従来どおり Firestore を消す） |

**`assets/hub/sk-memo-sync.js`（Search3958 の記録メモ）**

| backend の関数 | 新 API |
|---|---|
| `account()` | `GET /me/account` |
| `keyDoc()` / `createKeyDoc()` | `GET /me/toolbox/key` ／ `PUT /me/toolbox/key`（409 → `exists`） |
| `memoTx(uid, fn)` | `GET /me/toolbox/memo` → `fn(remote)` → `PUT /me/toolbox/memo` → 再読で照合（食い違えば最大 3 回） |

## 3. 認証・トークン

- `apps-api.js` は `dataRequest(path, { auth: true, ... })` だけを使う（5-B と同じトークンの決め方: 新 Auth のアクセストークン → refresh（HttpOnly Cookie）→ Firebase ID トークンの exchange → Firebase ID トークンのまま dual verify）。
- **ログイン UI は Firebase のまま**（5-B と同じ）。`currentUser()` で uid を取り、アカウントは `GET /me/account` で読む。
- ルートはすべて Bearer 必須（dual verify。匿名は 401）。

## 4. Worker の変更（`_workers/hub-data` のみ・最小限）

4-D の 60 パスでは 5-D-1 の 2 機能が足りなかったので、次の 2 つだけ足した。**5-E でフロントのフラグを ON にする前に `sk-hub-data` を deploy すること**（deploy しなくても OFF のあいだは従来どおり動く）。

### 4-1. `PATCH /me/account` に `services` の部分更新（`src/accounts.js`）

- `allowed` に `services` を追加。`validateServicesPatch()` を新設（export してテストから呼べる）
  - 形: `{ services: { malu: { historySync: true｜false } } }` だけを受け付ける。それ以外のサービス名・キー・真偽以外の値・空オブジェクトは 400 `invalid-services`
  - 接続していないサービスのときは 400 `not-connected`（`connect` で接続済みの、いまの `services_json[k]` に重ねる＝`connectedAt` は保つ）
  - 他の項目（`region` など）と同時でもよい（`termsVersion` と同じ扱いの排他は無し）
- 既存の CAS（`services_json` を含む楽観ロック・最大 3 回）にそのまま乗る。レート制限も既存の `account-write:<uid>`
- なぜ必要か: 辞書アプリの「検索履歴の同期」の切りかえは `accounts.services.malu.historySync` を書き、4-D の `PUT /me/malu/history` は `historySync === true` のときだけ書ける。4-B の PATCH は `connect`/`disconnect` で `services[k]` をまるごと作り直すため、`historySync` だけを変える手が無かった

### 4-2. `GET /timetable-invites/:code`（`src/timetable.js`・`src/routes4d.js`）

- 認証は dual verify 済みのログイン済みなら誰でも（開発者でなくてよい＝Firestore の「コードを知っている人だけが読める」と同じ）。
- 応答 `{ invite: { code, tid, title, expiresAt } | null }`。**`ownerUid`・受け取り箱・参加者などは返さない**。期限切れのコードも見本は返す（画面が「期限が切れています」を出せるように）。形が違えば 400 `invalid-code`
- なぜ必要か: 時間割の参加画面（`share.js` の `checkInvite`）は、コードを確かめて「「{title}」に参加しますか？」を出す。4-D の経路は開発者の一覧（`/admin/timetable-invites`）と参加（`POST /me/timetable-inbox/join`＝参加してしまう）しかなく、参加前の見本が取れなかった
- `routes4d.js` のルート表に 1 行追加し、`matchPhase4dRoute()` の入口の前方一致に `"/timetable-invites"` を追加

**Worker の変更はこの 2 つだけ**（`schema.sql`・`wrangler.jsonc`・他の Worker は未変更）。`wrangler deploy --dry-run`（`env -u CLOUDFLARE_API_TOKEN`）は成功（§8）。

## 5. 差分・注意点（正直に）

1. **Toolbox の同期はトランザクションではなく「読む→まとめる→書く→確かめる」**（§2.3）。書いたあとに再読し、自分の送った k/z/iv/data と違えば読み直してまとめ直す（最大 3 回）。2 台がほぼ同時に書いた極端な競合で最後の 1 回も食い違ったときは、その書き込みを受け入れて次の同期でまとめる（従来は Firestore のトランザクションで直列化された）。
2. **MALU の単語帳はリアルタイム購読（`onSnapshot`）が無くなる**。開いたとき・保存/削除したときに読み直す。別タブ・別端末での追加は、次に開いたとき・操作したときに反映される。
3. **招待コードでの時間割の参加は Google ログイン＋メール確認済みの人に限られる**（4-D §5 の仕様。Firestore 版は UID 宛の `timetableUserInbox` で LINE なども参加できた）。また、`timetableUserInbox` は D1 に無いため、エクスポートの `timetableUserInbox` は `null` になる（招待コード参加分も `timetableInbox.tids` に含まれる）。
4. **配信先メールアドレスの人を外したあとも、その人が `joins` に残っていれば配信は届く**（`GET /me/timetables` は tids ∪ joins）。画面（`removePerson`）はメールの配信先は `publish`（emails 更新）で外すだけだったが、API 版の `removeJoin` は uid のある人だけ `DELETE .../joins/:uid` する。メール配信だけの人は `joins/{uid}` が `registerSelf` で作られるため、外したあとも届き続けるという差分が起きうる → **5-D の追加確認点（§10-3）**。
5. **`line-account.js` は `account.js` の `readMyAccount` を使う**（OFF は従来どおり Firestore の `getDoc`、ON は `GET /me/account`）。Firestore の直接 import は無くなった。
6. **`account/account-page.js` のアカウント削除**: `DATA_API_ENABLED` のとき、お知らせの Firestore 削除は行わない（`DELETE /me/account` が D1 の notices を消す）。Firestore 側の notices は Phase 6 まで残る（並行稼働中は害なし）。
7. **LINE のアカウントセンター（`line/center.js`）は Firestore のモジュールを静的に import したまま**（ON でも gstatic から Firebase SDK のスクリプトは読み込む＝ネットワークは呼ばない）。`dictionary/account.js`・`nagi/account.js` は ON のとき Firestore を動的 import しない。Firebase の撤収は Phase 6。
8. **`sk-memo-sync.js` は search3958.github.io から読み込まれる**。ON のとき `data.sk-hub.jp` を **`https://search3958.github.io` の Origin から**呼ぶので、`sk-hub-data` の CORS 許可 Origin に `https://search3958.github.io` を足す必要がある（5-E の CORS 作業に含める。Search3958 自体を Phase 6 で retire するなら不要）。
9. **`toolbox/naming/index.html` はインラインスクリプトの `var DATA_API = false;`**（5-B の `assets/maintenance.js` 等と同じ「定数を 1 つ書き換える」方式）。ON で送る本文は `{ kind: "request", product: "other", message, email: "", userAgent: "", language: "" }`（従来の Firestore REST のフィールドと同じ内容）。
10. **Service Worker**: Toolbox の SW 8 本に `/toolbox/shared/sync-core-api.js` の事前キャッシュを追加し、キャッシュ名を 1 つ上げた（`sk-toolbox-v31→v32`・`sk-calc-v31→v32`・`sk-clock-v32→v33`・`sk-countdown-v24→v25`・`sk-memo-v31→v32`・`sk-roulette-v18→v19`・`sk-timetable-v19→v20`・`sk-todo-v29→v30`）。`data.sk-hub.jp`／`auth.sk-hub.jp` の SW 除外・CSP は 5-E。
11. **`sync-core.js` の `LIMITS` は `sync-core-api.js` に移して再輸出**（値は従来と同じ）。`sync-core.js` は引き続き `LIMITS` を export する。
12. **時間割の `createInvite` の `days`**: 画面は日数を渡す。API は 1〜365 日（既定 7 日）。従来どおり。
13. **エラー文言**: 新 API の `DataApiError` は `e.code = sk/data-…`・`e.dataError = "<code>"`。画面の `catch` は従来のコード（`too-many`・`not-found`・`expired`）に写している。`cloud.explain()` 相当の `apps-api.js` 側の日本語化はしていない（個別の画面が既存の文言に写す）。

## 6. 5-D-2 に残したもの（次の PR）

### 6.1 管理画面 `admin/*`（Firestore を参照している 21 ファイル）

- `admin/shared/admin.js`（**共通部**: `startAdmin` の開発者判定 `getDoc(config/developers)` → `GET /authz/developer`、`countWhere`（お問い合わせの未対応件数）→ `GET /admin/contacts?status=new&limit=1` 等、`purgeWhere`、`logAction`（`addDoc(adminLogs)` → `POST /admin/logs`）、`explain`）
- `admin/dashboard.js`・`admin/access/access.js`・`admin/accounts/accounts.js`・`admin/editors/editors.js`・`admin/inbox/inbox.js`（＋`chat-inbox.js` の共通部利用）・`admin/invites/invites.js`・`admin/logs/logs.js`・`admin/maintenance/maintenance.js`・`admin/migration/migration.js`・`admin/notices/notices.js`・`admin/plans/plans.js`・`admin/settings/settings.js`・`admin/share/share.js`・`admin/teachers/teachers.js`
- `admin/shared/blocklist.js`・`admin/shared/housekeeping.js`・`admin/cleanup/cleanup.js`
- `admin/articles/articles.js`・`admin/ops/app.js`（Firestore の直接呼び出しは無いが `admin/shared/admin.js` を使う。ops は既に `admin.sk-hub.jp` の API 経由）
- 対応する 4-D の API: `/admin/logs`・`/admin/contacts`（一覧・取得・PATCH・削除）・`/admin/waitlist`・`/admin/access-logs`・`/admin/blocklist`・`/admin/invites`・`/admin/entitlements`・`/admin/subscriptions`・`/admin/category-history`・`/admin/view-pages…`（SK Share）・`PUT /admin/config/billing｜maintenance｜categories`（KV 更新）・`/study/teachers`・`/study/content-editors`・`/study/teacher-apps`・`/study/sk-content`・`/study/sk-drafts`（SK Study の管理）・`/accounts`（一覧）・`/admin/notices`（お知らせ送信＝`POST /accounts/:uid/notices`）
- **`admin/invites/invites.js` の `"data"` エラー文言 1 行（5-D-2 では入れる）**: `_workers/admin/src/invite-mail.js` が Firestore の障害で `{ error: "data" }`（502）を返すとき、`MAIL_ERRORS`（L17-23）に項目が無く `うまくいきませんでした（data）` と出る。`"data": "招待メールのしくみでデータの読み書きに失敗しました。時間をおいてもう一度お試しください。"` を 1 行足す（この PR は管理画面を触らないので入れていない）
- フラグは 5-D-2 で `ADMIN_DATA_API_ENABLED = false`（仮）を新設し、5-E で `DATA_API_ENABLED` と同時に ON にする想定。**スタッフ権限（`staff`／`can('share.*')`）は D1 に表が無い**ので、管理画面 API はすべて開発者（`isDeveloper`）だけになる差分がある（4-D §6・§7-1）

### 6.2 `y-filter/*`

- `y-filter/console.js`（53 か所。コンソールの管理画面。`/teams`・`/devices`・`/requests`・`/pairing-codes`・`/team-invites`・`/teams/:id/backups` が 4-D の API に対応済み。端末の `reported` 更新・`requests` の作成・`team_backups` の保存は Phase 6 送り）
- `y-filter/link/link.js`（拡張の端末側）・`y-filter/firebase-config.js` は **Phase 6**（拡張 `sy9-k/y-filter` 側と併せて）

## 7. 5-E／Phase 6 に残るもの

- **5-E（最終スイッチ）**
  1. `APPS_DATA_API_ENABLED`・`DATA_API_ENABLED`・`STUDY_DATA_API_ENABLED` を ON（5-D-2 のフラグも）。**ON の前に `sk-hub-data` を deploy**（§4 の 2 経路）
  2. CSP `connect-src` に `data.sk-hub.jp`・`auth.sk-hub.jp`（`/toolbox/*`・`/dictionary/`・`/nagi/`・`/line/`・`/account/`・`/login/`・`admin.sk-hub.jp` 等の HTML）
  3. Service Worker の `data.sk-hub.jp`・`auth.sk-hub.jp` 素通しの明示（R-11）
  4. `sk-hub-data` の CORS 許可 Origin に `https://search3958.github.io`（`sk-memo-sync.js` 用。§5-8）と `https://www.sk-hub.jp` の auth CORS
  5. `sk-hub-auth` の `/session/refresh` のレート制限見直し（5-B §5）
  6. i18n 辞書の再生成（新 API の文言）
- **Phase 6（Firebase 撤収）**: 匿名 Auth（`_windows-logon`・`lyrics`・`pc/pc.js`）、`assets/hub/sk-store.js`（`search3958`）、`support/articles.js` の Firestore 予備、status Worker の監視 URL、`login` の Firebase ログイン UI、`y-filter/firebase-config.js` 削除、`plan-core.js` の `fetchEntitlement()` 削除、`study/cloud.js` 等の Firestore 経路の削除

## 8. テスト・検証の結果（2026-12-31、Node 22.24.0）

| 実行 | 結果 |
|---|---|
| `node --experimental-sqlite assets/hub/apps-api.test.mjs`（新規） | **ALL PASSED (204 checks)** |
| `node --experimental-sqlite _workers/hub-data/phase4d.test.mjs`（5-D-1 の追加分を含む） | **ALL PASSED (591 checks)** |
| `node --experimental-sqlite _workers/hub-data/worker.test.mjs`（5-D-1 の追加分を含む） | **ALL PASSED (593 checks)** |
| `node --experimental-sqlite _workers/hub-data/study.test.mjs` | ALL PASSED (578 checks) |
| `node --experimental-sqlite _workers/hub-data/test.mjs` | ALL PASSED (172 checks) |
| `node --experimental-sqlite _workers/hub-data/scripts/etl.test.mjs` | ALL PASSED (225 checks) |
| `node --experimental-sqlite study/api.test.mjs` | ALL PASSED (298 checks) |
| 既存フロントのテスト（`assets/hub/*.test.mjs` 8 本・`assets/regions.test.mjs`・`view/view-core.test.mjs`・`toolbox/shared/sync-crypto.test.mjs`） | すべて通過（`data-api.test.mjs` 113 checks を含む） |
| `_workers/security-headers.test.mjs`・`_workers/kr/region-routing.test.mjs`・`_workers/admin/invite-mail.test.mjs` | all tests passed |
| 構文チェック（変更・新規の JS・SW 8 本・`toolbox/naming/index.html` のインラインスクリプト） | すべて OK |
| `wrangler deploy --dry-run`（`_workers/hub-data`・`env -u CLOUDFLARE_API_TOKEN`） | 成功（Total Upload 415.86 KiB / gzip 58.87 KiB。4-D 時点は gzip 57.90 KiB。bindings は 4-A から変更なし） |

`assets/hub/apps-api.test.mjs` が確かめること:

1. フラグ既定 OFF（`data-api-core.js`・`data-api.js`）・各ファイルの切替の入り口（`APPS_DATA_API_ENABLED`＋`appsApi`）・Firestore の経路が残っていること（ロールバック可）・`line-account.js` が Firestore を直接 import しないこと・`naming/index.html` の `DATA_API`・Toolbox SW 8 本の事前キャッシュ
2. 契約: `apps-api.js` から抽出した全経路と、メソッド付き 41 組が Worker（`routes4d.js` または `worker.js`）に実在する。Worker 側の追加（`handleGetTimetableInvite`・`validateServicesPatch`）の存在
3. 小物: base64 全 256 バイトの往復・`isDataError`・`dataReason`
4. 実 Worker 結合（`:memory:` D1・使い捨て ES256 鍵・dual verify）:
   - アカウント（`services` の読み）・お知らせ（新しい順・未読・既読）・開発者判定
   - MALU 単語帳（作成・一覧・削除）・検索履歴（`historySync` OFF で 403 → `setMaluHistorySync(true)` → PUT/GET/DELETE）・`services` の検証（不正 3 種 → 400・未接続 → 400 `not-connected`）
   - Nagi（null → PUT → GET → goal 範囲外 400 → DELETE）
   - **暗号のまま同期**（`createSyncCoreApi` × 実 Worker）: 鍵の作成（二重作成 `exists`・間違ったパスフレーズ `wrong`）→ 端末 A で `pushed`（リモートは base64 の iv/data で平文なし）→ `same` → 端末 B で `unlock` して `pulled` → B で追記して `pushed` → A で `pulled` → 鍵違いで `key-changed` → 送信後の再読で食い違いを起こすと読み直して `pushed`（読み直した回数も確認）→ `notices`（開いた印より新しい 1 件だけ・未読数が `setUnreadHint` に渡る）→ 別アカウントからは見えない → `wipe` で暗号文と鍵が消える
   - 時間割: 開発者の配信（PUT）→ 受け取り（メール宛）→ 招待コードの発行・見本（`GET /timetable-invites/:code`・期限切れ・不明・形違い）→ コードで参加（`POST /me/timetable-inbox/join`・期限切れ 409）→ 参加者一覧・削除 → メール配信先の `join` → 配信先から外す・参加者から外す → 配信やめ（招待コードも消える）→ 非開発者 403
   - 管理グループ・端末・バックアップ: `GET /teams`・`GET /devices`・`GET /teams/:id/backups`・`leaveTeam`・`deleteTeam`（端末も消える）・グループ無しの 403
5. テストデータはすべて架空（`u-uid-1`・`u1@example.com`・「生徒一」など）。実在の個人情報・秘密値は使っていない。

## 9. ファイル一覧（この PR）

| パス | 中身 |
|---|---|
| `assets/hub/apps-api.js`（新規） | アプリ系 API の薄い層（Toolbox・MALU・Nagi・お知らせ・時間割・チーム/端末/バックアップ・base64・エラー判定） |
| `assets/hub/apps-api.test.mjs`（新規） | テスト 204 チェック |
| `toolbox/shared/sync-core-api.js`（新規） | Toolbox 暗号文同期の新 API 版（`createSyncCoreApi`。Firebase・DOM なし） |
| `assets/hub/data-api-core.js` | `APPS_DATA_API_ENABLED = false` を追加 |
| `assets/hub/data-api.js` | `APPS_DATA_API_ENABLED` を再輸出 |
| `assets/hub/account.js` | `readMyAccount` を輸出・`APPS_DATA_API_ENABLED` でも新 API を読む |
| `assets/hub/sk-memo-sync.js` | `dataApiBackend()`・フラグ分岐 |
| `toolbox/shared/sync-core.js` | 6 関数のフラグ分岐・`LIMITS` を `sync-core-api.js` から再輸出 |
| `toolbox/shared/line-account.js` | `readMyAccount` 経由に統一（Firestore import 削除） |
| `toolbox/timetable/share.js` | 13 関数のフラグ分岐 |
| `toolbox/naming/index.html` | `DATA_API` フラグと `POST /contacts` |
| `dictionary/account.js`・`nagi/account.js`・`line/center.js` | フラグ分岐（アカウント・単語帳・履歴・Nagi・お知らせ） |
| `account/account-page.js` | 件数 4 つ・エクスポート・削除のサブ 6 つのフラグ分岐 |
| `toolbox/sw.js`・`toolbox/{calc,clock,countdown,memo,roulette,timetable,todo}/sw.js` | `/toolbox/shared/sync-core-api.js` の事前キャッシュ・キャッシュ名 +1 |
| `_workers/hub-data/src/accounts.js` | `PATCH /me/account` の `services`（`validateServicesPatch`） |
| `_workers/hub-data/src/timetable.js` | `handleGetTimetableInvite`（`GET /timetable-invites/:code`） |
| `_workers/hub-data/src/routes4d.js` | 上記のルート 1 行と入口の前方一致 `"/timetable-invites"` |
| `_workers/hub-data/src/worker.js` | ヘッダーコメントの PATCH の説明に `services` を追記 |
| `_workers/hub-data/worker.test.mjs` | `services` の PATCH のテスト（+12 checks） |
| `_workers/hub-data/phase4d.test.mjs` | 招待コードの見本のテスト（+9 checks） |
| `work/sk-hub-phase5d/DESIGN.md`（新規） | この設計メモ |

**変更していないもの**: `schema.sql`・`housekeeping.sql`・`wrangler.jsonc`・他の Worker・`admin/*`・`y-filter/*`・`pc/pc.js`・`assets/hub/plan-core.js`・`study/*`・本番環境。

## 10. 確認してほしい判断点（推奨付き）

| # | 論点 | この PR の実装（案） | 推奨・確認したいこと |
|---:|---|---|---|
| 1 | 5-D を 5-D-1（アプリ系）と 5-D-2（管理画面＋y-filter コンソール）に分けた | 5-D-1 をこの PR で完結（フラグ既定 OFF）。5-D-2 は §6 の残リストのまま次の PR | **推奨: この分割のまま**。管理画面は 21 ファイル・約 130 か所で、共通部（`admin/shared/admin.js`）を先に切替える形になる。まとめて 1 PR にするとレビュー・切り戻しの単位が大きすぎる |
| 2 | Worker を 2 経路だけ変更した（`PATCH /me/account { services }`・`GET /timetable-invites/:code`） | `_workers/hub-data` のみ。dry-run 済み。**5-E のフラグ ON の前に deploy が必要** | **推奨: この 2 経路は入れてよい**（Firestore ルールの「historySync の書き換え」「コードを知っている人が見本を読む」の 1 対 1 の写しで、どちらも無いと 5-D-1 の機能が 2 つ落ちる）。deploy は 5-E の手順の最初に入れる |
| 3 | 時間割の「配信先メールアドレスを外した人」の扱い | `removePerson` はメール配信先なら `emails` を更新して配信を止めるが、その人が `joins` に居ると `GET /me/timetables` は joins を根拠に届け続ける（§5-4） | **推奨: 5-D-2 または 5-E の直前に、`removePerson` でメールの配信先も `adminRemoveTimetableJoin` で joins から外す**（画面の文言「この人の画面から配信した時間割と連絡が消えます」と一致させる）。この PR では timetable.js（画面側）を触らない範囲にしたので未修正 |
| 4 | `sk-memo-sync.js`（Search3958 から読み込む）の ON 時の CORS | ON で `https://search3958.github.io` から `data.sk-hub.jp` を呼ぶ。いまは許可 Origin に無い | **推奨: Search3958 を Phase 6 まで使うなら 5-E で許可 Origin に `https://search3958.github.io` を足す**（使わないなら足さない・Phase 6 で削除） |
| 5 | `account-page.js` のアカウント削除で、お知らせの Firestore 削除を `DATA_API_ENABLED` ON のとき止めた | `DELETE /me/account` が D1 の notices を消す。OFF は従来どおり Firestore も消す | **推奨: このままでよい**（5-B の設計では Firestore の notices も消していたが、並行稼働中は Firestore 側に残っても害なく、5-E 以降は新 API のデータが正） |
