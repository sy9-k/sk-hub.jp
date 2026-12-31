# SK Hub Data（Cloudflare D1: `sk-hub-data`）— D1 スキーマ（Phase 3-B）＋ Worker 本体（Phase 4-A・4-B）

`_` で始まるフォルダなので、GitHub Pages では公開されません。
Firebase（Firestore `y-filter-systems`）→ Cloudflare 統合のデータ層です。
- Phase 3-B（§1〜§8）: スキーマ・掃除クエリ・テスト（D1 作成・本投入は 3-C で完了、§10）
- **Phase 4-A（§11・`src/`・`wrangler.jsonc`）: Worker 本体（公開系・認可の土台・掃除 Cron）。設計は [`work/sk-hub-phase4/PHASE4A_DESIGN.md`](../../work/sk-hub-phase4/PHASE4A_DESIGN.md)**
- **Phase 4-B（§12）: accounts 本体・notices・hub_identities の API。設計は [`work/sk-hub-phase4b/DESIGN.md`](../../work/sk-hub-phase4b/DESIGN.md)**
- **Phase 4-C（§13）: SK Study 一式（`study_*` 26 表）の API。設計は [`work/sk-hub-phase4c/DESIGN.md`](../../work/sk-hub-phase4c/DESIGN.md)**
- **Phase 4-D（§14）: 残りの API（Toolbox 暗号文同期・MALU・Nagi・時間割の配信・管理グループ/端末/リクエスト・管理画面・決済の受け皿）。設計は [`work/sk-hub-phase4d/DESIGN.md`](../../work/sk-hub-phase4d/DESIGN.md)**
  ※ この PR では deploy・`main` マージ・本番 D1/KV への書き込み・フロントの差し替えはしない（OPEN の PR まで）
入力は Phase 3-A の実測 [`work/sk-hub-phase3/INVENTORY.md`](../../work/sk-hub-phase3/INVENTORY.md) と `work/sk-hub-integration-audit/02-collections.md`（作業フォルダの監査メモ）、要点は [`work/sk-hub-phase3/SCHEMA_DESIGN.md`](../../work/sk-hub-phase3/SCHEMA_DESIGN.md)。

| ファイル | 中身 |
|---|---|
| `schema.sql` | 全 61 表（主キー・CHECK・索引）。`IF NOT EXISTS` なので何度流しても壊れない |
| `housekeeping.sql` | `admin/shared/housekeeping.js` の掃除 9 本相当の DELETE（1 本 400 行まで）。Cron Triggers から流す前提 |
| `test.mjs` | 単体テスト（Node 22 の `node:sqlite` で `:memory:` に適用。外部通信なし）。`node _workers/hub-data/test.mjs` |
| `scripts/etl.mjs` | Firestore → D1 / KV の ETL（Phase 3-C）。既定は `--dry-run`（:memory: で検証だけ）、`--apply` で実書き込み |
| `scripts/etl.test.mjs` | ETL の単体テスト（架空 doc・外部通信なし）。`node --no-warnings _workers/hub-data/scripts/etl.test.mjs` |
| `src/worker.js` | **Phase 4-A/4-B の Worker 本体**（`data.sk-hub.jp`）。公開系・認可の土台（dual verify）・`/internal/…`・`scheduled()`（§11・§12） |
| `src/http.js` | JSON 応答・CORS（Phase 4-B で PATCH/PUT/DELETE を追加）・セキュリティヘッダー・入力の検証・レート制限の小道具 |
| `src/auth.js` | トークンの確認（`_workers/auth/src/verify.js` の `verifyAnyToken`）・`isDeveloper`・`/internal/…` のキー確認 |
| `src/accounts.js` | **Phase 4-B**: accounts 本体と notices のハンドラ（`/me/account`・`/me/notices`・`/accounts`・`/internal/accounts/:uid`） |
| `src/identities.js` | **Phase 4-B**: `hub_identities` の internal ハンドラ（`/internal/identities…`） |
| `src/housekeeping.js` | 掃除 9 本の SQL（`housekeeping.sql` と同文）と `runHousekeeping()` |
| `wrangler.jsonc` | Worker の設定（`data.sk-hub.jp`・D1 `DB`・KV `CONFIG`・Cron 1 時間ごと・RATE_LIMIT 2009） |
| `worker.test.mjs` | Worker の単体テスト（Node 22 の `node:sqlite` `:memory:`・メモリ KV・使い捨て鍵・JWKS は fetch 差し替え・外部通信なし）。`node _workers/hub-data/worker.test.mjs` |
| `README.md` | このファイル |

## 1. 設計方針（確定・2026-12-30）

1. **D1 1 DB ＋ KV 最小構成**。実測の総量は 7,493 件・約 6.05MB（REST JSON）・最大 1 件 97.8KB で、**1 つの D1 に余裕で入る**。R2 は今は使わない（§5）。
2. **KV は公開設定だけ**（`config/billing`・`config/maintenance`・`config/categories`）。**`config/developers` は認可の判定（`isDeveloper`）に使うので D1**（`config_developers` 表 1 行）。KV の eventual consistency を権限判定に持ち込まない（§4）。
3. **実データのあるコレクション＋空でも今後の稼働に必要な表を作る**。作らないコレクションと理由は §3。
4. **`viewPages/*/private/*` の `password` は移行時に破棄**。スキーマに `password` 列は作らない（`memo`・`updated_at` だけ）。
5. **`hub_identities`** は Phase 2 の `auth_identities`（provider, subject → account_uid）とは別物。`identity_uid`（SK Hub ID の Firebase Auth UID）→ `account_uid`（SK Hub Account の UID）の対応表として D1 に持つ（`hub_identities` 表）。
6. **掃除（TTL 相当）は Cron Triggers** で `housekeeping.sql` の 9 本を回す（§6）。

### 値のきまり（`schema.sql` の冒頭にも記載）

| 項目 | きまり |
|---|---|
| 時刻 | `INTEGER` = Unix epoch の**ミリ秒**（UTC）。Firestore の Timestamp をそのまま ms に直す（`Timestamp(t).toMillis()`） |
| 真偽 | `INTEGER` の 0/1（`CHECK (col IN (0,1))`） |
| map / list | `TEXT` の JSON。ETL が構造から作るので `json_valid()` を CHECK |
| 文字列だけど中身が JSON | `study_records.progress`・`study_sk_content.json`・`timetables.json`・`study_grades.marks` など、アプリが `JSON.parse` を try/catch で読むものは **`json_valid` を CHECK しない**（途中で切れて壊れていてもアプリが許容しているため） |
| doc ID | そのまま主キー。複合キーは `(親 ID, doc ID)` の順 |
| CHECK の `length()` | 文字数（SQLite の仕様）。Firestore ルールの `size()` は UTF-8 バイト数なので、**バイト上限は Worker 側の検証で担保**する（CHECK は明らかな逸脱の防止） |
| 外部キー | **付けない**。Firestore は親 doc の無いサブコレクションを持てる（実例: `accounts/*/search3958/*/items` は中間 doc が無い）ので、ETL を止めない。整合性（親と子を同時に書く等）は Worker のトランザクション（D1 `batch`）で守る |
| 暗号文 | `accounts/*/toolbox/*` の `data`・`iv`・`salt`・`check` は **BLOB のまま**（復号しない） |

### スキーマの範囲（実測との突合）

| 区分 | 件数（ドキュメント） | 行き先 |
|---|---:|---|
| Firestore 全体 | 7,493 | — |
| D1 の 61 表へ | **7,431** | `schema.sql`（Firestore からの移行行数。`team_members` は `teams` から正規化する派生の 1 表なので、この数には入れた doc 数が無い） |
| KV へ | 3 | `config/billing`・`config/maintenance`・`config/categories`（§4） |
| 移行しない | 10 | `karaokeRooms` 4・`accounts/*/search3958/*/items` 6（§3） |
| 別の D1 へ移行済み | 49 | `articles`（sk-support-chat D1。§3） |

## 2. テーブル一覧（61 表・Firestore との対応）

「実測」は 2026-12-30 13:2x の件数（INVENTORY.md）。0 の表は空で開始する。

### A. アカウント・個人データ

| D1 テーブル | Firestore | 実測 | 主キー | メモ |
|---|---|---:|---|---|
| `accounts` | `accounts/{uid}` | 25 | `uid` | profile / settings / services / seen は JSON 列 |
| `notices` | `accounts/{uid}/notices/{id}` | 30 | `(uid, notice_id)` | `kind` = reply / info |
| `malu_words` | `accounts/{uid}/maluWords/{id}` | 0 | `(uid, word_id)` | 空で開始 |
| `malu_history` | `accounts/{uid}/malu/history` | 1 | `uid` | doc ID は `history` だけ |
| `nagi_data` | `accounts/{uid}/nagi/data` | 4 | `uid` | doc ID は `data` だけ。`goal_updated_at` は ms の数値 |
| `study_records` | `accounts/{uid}/studyRecords/{ctx}` | 16 | `(uid, ctx)` | progress / days / tests |
| `study_class_links` | `accounts/{uid}/studyClasses/{cid}` | 4 | `(uid, class_id)` | |
| `study_staff_links` | `accounts/{uid}/studyStaff/{sid}` | 2 | `(uid, school_id)` | |
| `study_org_links` | `accounts/{uid}/studyOrgs/{sid}` | 6 | `(uid, school_id)` | `role` = student / teacher |
| `toolbox_docs` | `accounts/{uid}/toolbox/{app}` | 39 | `(uid, doc_id)` | 暗号文（`v,k,z,iv,data`）。最大 97.8KB |
| `toolbox_keys` | `accounts/{uid}/toolbox/key` | 7 | `uid` | Firestore の `check` 列は予約語なので **`check_hash`** |

### B. SK Study

| D1 テーブル | Firestore | 実測 | 主キー | メモ |
|---|---|---:|---|---|
| `study_teacher_apps` | `studyTeacherApps/{uid}` | 1 | `uid` | `status` = pending / approved / rejected |
| `study_teachers` | `studyTeachers/{uid}` | 1 | `uid` | 先生のコードで承認されたときだけ `code` |
| `study_content_editors` | `studyContentEditors/{uid}` | 1 | `uid` | |
| `study_sk_content` | `studySkContent/{kind}__{ref}` | 0 | `doc_id` | `doc_id = kind '__' ref` を CHECK |
| `study_sk_drafts` | `studySkDrafts/{kind}__{ref}` | 0 | `doc_id` | `status` は `pending` だけ |
| `study_join_codes` | `studyJoinCodes/{code}` | 22 | `code` | クラス参加用と学校名簿用の 2 種を 1 表（CHECK でどちらか一方） |
| `study_admins` | `studyAdmins/{uid}` | 2 | `uid` | |
| `study_staff_codes` | `studyStaffCodes/{code}` | 3 | `code` | `role` = admin / teacher |
| `study_schools` | `studySchools/{sid}` | 1 | `school_id` | |
| `study_people` | `studySchools/{sid}/people/{pid}` | 15 | `(school_id, person_id)` | `role` = student / teacher、`status` = active / suspended |
| `study_people_codes` | `studySchools/{sid}/people/{pid}/secret/code` | 9 | `(school_id, person_id)` | doc ID は `code` だけ。値は `code` 列 |
| `study_people_classes` | `studySchools/{sid}/people/{pid}/classes/{cid}` | 14 | `(school_id, person_id, class_id)` | |
| `study_school_staff` | `studySchools/{sid}/staff/{uid}` | 1 | `(school_id, uid)` | `code` は未設定なら空文字（3-C のドライランで実測 → `code = ''` を許容） |
| `study_classes` | `studyClasses/{cid}` | 3 | `class_id` | `org_model`・`open` は 0/1 |
| `study_class_teachers` | `studyClasses/{cid}/teachers/{pid}` | 2 | `(class_id, pid)` | |
| `study_class_enrollments` | `studyClasses/{cid}/enrollments/{pid}` | 12 | `(class_id, pid)` | `slot_id` は任意 |
| `study_class_members` | `studyClasses/{cid}/members/{uid}` | 4 | `(class_id, uid)` | 従来の参加の仕方 |
| `study_class_profiles` | `studyClasses/{cid}/profiles/{pid}` | 9 | `(class_id, profile_id)` | 従来の生徒プロファイル |
| `study_announcements` | `studyClasses/{cid}/announcements/{nid}` | 0 | `(class_id, nid)` | 空で開始 |
| `study_assignments` | `studyClasses/{cid}/assignments/{aid}` | 13 | `(class_id, aid)` | `kind` = words / wordtest / print。`set_json`/`test_json`/`print_*` |
| `study_submissions` | `studyClasses/{cid}/assignments/{aid}/submissions/{sid}` | 10 | `(class_id, aid, sid)` | `score_ok/total/pct` を列に |
| `study_grades` | `studyClasses/{cid}/assignments/{aid}/grades/{sid}` | 0 | `(class_id, aid, sid)` | 空で開始 |

### C. 時間割・端末・Windows

| D1 テーブル | Firestore | 実測 | 主キー | メモ |
|---|---|---:|---|---|
| `timetable_inbox` | `timetableInbox/{email}` | 13 | `email` | 小文字を CHECK。`tids_json` ≤20 |
| `timetable_invites` | `timetableInvites/{code}` | 4 | `code` | code 8〜16 文字 |
| `timetables` | `timetables/{tid}` | 1 | `tid` | `json` ≤100,000 文字 |
| `timetable_joins` | `timetables/{tid}/joins/{uid}` | 10 | `(tid, uid)` | |
| `timetable_private` | `timetables/{tid}/private/members` | 1 | `(tid, doc_id)` | `doc_id = 'members'` を CHECK |
| `teams` | `teams/{teamId}` | 4 | `team_id` | `last_invite` |
| `team_members` | `teams/{teamId}.members` ＋ `memberInfo` | （派生） | `(team_id, uid)` | **ETL で 1 人 1 行に正規化**（認可の判定を索引で引くため） |
| `team_backups` | `teams/{teamId}/backups/{deviceId}` | 1 | `(team_id, device_id)` | |
| `team_invites` | `teamInvites/{code}` | 0 | `code` | 空で開始 |
| `pairing_codes` | `pairingCodes/{code}` | 1 | `code` | `mode` = managed / personal |
| `windows_logons` | `windowsLogons/{code}` | 3 | `code` | `purpose` = signin / register、`status` = pending / approved / denied |
| `devices` | `devices/{deviceId}` | 2 | `device_id` | `reported_last_seen_at` を掃除用に抽出（§6） |
| `requests` | `requests/{requestId}` | 0 | `request_id` | 空で開始。`kind` = site / extend |

### D. 設定・ログ・コンテンツ・決済・その他

| D1 テーブル | Firestore | 実測 | 主キー | メモ |
|---|---|---:|---|---|
| `config_developers` | `config/developers` | 1 | `id`（= 1 だけ） | `uids_json`。認可に使うので D1 |
| `category_history` | `categoryHistory/{id}` | 1 | `history_id` | |
| `hub_access_logs` | `hub_access_logs/{logId}` | 6,953 | `log_id` | 全体の 93%。`created_at`・`expire_at` に索引 |
| `hub_blocklist` | `hub_blocklist/{supportId}` | 0 | `support_id` | 空で開始。中身のない文書もあるので `reason` 等は NULL 可 |
| `hub_entitlements` | `hub_entitlements/{uid}` | 2 | `uid` | `plans_json`・`flags_json` |
| `hub_subscriptions` | `hub_subscriptions/{subscriptionId}` | 0 | `subscription_id` | 空で開始（billing Worker 用） |
| `hub_billing_events` | `hub_billing_events/{eventId}` | 0 | `event_id` | 空で開始（billing Worker の冪等判定） |
| `hub_invites` | `hub_invites/{email}` | 10 | `email` | 小文字を CHECK。`products_json` 1〜5 件 |
| `hub_waitlist` | `hub_waitlist/{product}__{email}` | 7 | `entry_id` | `entry_id = product '__' email` を CHECK |
| `admin_logs` | `adminLogs/{logId}` | 139 | `log_id` | |
| `view_pages` | `viewPages/{pageId}` | 4 | `page_id` | 16 進 64 文字。`items_json` ≤30 |
| `view_docs` | `viewPages/{pageId}/docs/{docId}` | 4 | `(page_id, doc_id)` | `html` ≤900,000 文字 |
| `view_page_private` | `viewPages/{pageId}/private/admin` | 4 | `(page_id, doc_id)` | `doc_id = 'admin'`。**password 列なし** |
| `contacts` | `contacts/{contactId}` | 7 | `contact_id` | `kind`/`product`/`status` を CHECK |
| `hub_identities` | `hub_identities/{identityUid}` | 2 | `identity_uid` | `account_uid` は結び付く前は NULL |

## 3. 作らないコレクションと理由（と、空でも作る表）

| コレクション・文書 | 実測 | 扱い | 理由 |
|---|---:|---|---|
| `articles/*` | 49 | **作らない（別の D1）** | 2026-12-29 にサポート記事を Cloudflare 一本化し、**sk-support-chat D1 の `articles`** へ移した（`_workers/support/schema.sql`・`scripts/migrate-articles.mjs`）。ここに二つ目の `articles` を作って二重に持たない |
| `config/billing`・`config/maintenance`・`config/categories` | 3 | **KV**（表を作らない） | 公開設定で小さい（154B・1.3KB・20.7KB）。§4 |
| `karaokeRooms/*`・`karaokeRooms/*/requests` | 4・0 | 移行しない | 4 件すべて `expiresAt` が過去（最終更新 2026-10-19）。期限切れの放置。lyrics の移行時に復活させない |
| `accounts/*/search3958/*/items/*` | 6 | 移行しない | Phase 6 で削除予定の古い連携データ（中間 doc `search3958/{app}` も存在しない） |
| `timetableUserInbox/*` | 0 | 作らない | Firestore に存在しない（ルール外・クライアント参照だけ）。機能の生死は別途実機確認 |
| `hub_billing`・`hub_stripe_customers`・`hub_stripe_events` | 0 | 作らない | コード未参照・ルールは `allow read, write: if false` の残骸（billing Worker は `hub_billing_events` を使う） |
| `staff`・`staffInvites` | 0 | 作らない | 別リポジトリ `sk-api` が書く想定だが実装・データとも無い。必要になったら新設 |

**空でも作る表（10）**: `hub_blocklist`・`requests`・`team_invites`・`hub_subscriptions`・`hub_billing_events`・`study_sk_content`・`study_sk_drafts`・`malu_words`・`study_announcements`・`study_grades`（今後の稼働で書き込みがあるため）。

## 4. KV キー設計（公開設定 3 本だけ）

KV namespace の提案: `sk-hub-config`（Worker の binding 名は `CONFIG`。3-C/3-D で作成）。キーは Firestore のパスと同じ名前にして、ETL と Worker の書き込みが対応づけやすいようにする。

| KV キー | 元 | 値（JSON・エポック ms） | 実測サイズ |
|---|---|---|---:|
| `config/billing` | `config/billing` | `{ "publicOpen": bool, "updatedAt": ms, "updatedBy": uid }` | 154 B |
| `config/maintenance` | `config/maintenance` | `{ "active": bool, "close": bool, "level": "info"｜"warning"｜"maintenance", "message": string, "services": string[], "startsAt": ms｜null, "endsAt": ms｜null, "updatedAt": ms, "updatedBy": uid, "items": [ { "id", "active", "close", "level", "message", "services", "startsAt", "endsAt" } ] }`（最大 20 件） | 1,344 B |
| `config/categories` | `config/categories` | `{ "json": string（Y-FILTER ブロックリストの JSON 文字列）, "version": int, "updatedAt": ms, "updatedBy": uid }` | 20,754 B |

- 値は Firestore の**フィールド名（camelCase）のまま**、Timestamp だけ ms の数値に直した JSON（封筒は付けない）。既存クライアント（`assets/maintenance.js` 等）の読み替えを最小にするため。
- KV の値上限は 25MB なので、`config/categories`（20.7KB）は 1 値で余裕。
- **KV の eventual consistency（同じ地域は即時、他地域・別 colo は最大 60 秒）**を考えて、**権限判定に使う `config/developers` は KV に置かず D1**（`config_developers`）。読みも書きも data Worker 経由。
- 読み出し API の案（3-D）: `GET /config/maintenance`・`GET /config/billing`・`GET /config/categories`（`Cache-Control: public, max-age=60`）。書き込みは管理者 API（`config/billing` は `billing` Worker も読む）。
- `config/developers` は実測 83B で `uids` 配列だけ（`updatedAt` 等は無い）。D1 では `config_developers(id = 1, uids_json)` の 1 行。

## 5. R2 拡張の目安（いまは使わない）

- 実測では **100KB 超のドキュメントは 0 件**、最大は `accounts/*/toolbox/*` の暗号文 1 件で 97.8KB、全体 6.05MB。D1 の行サイズ上限（約 2MB）にも容量にも余裕があるので、**R2 を挟むと ETL と API が二重になるだけ**。3-C では全件 D1 にそのまま入れる。
- 将来 R2 に逃がすなら、次の 4 種（キー案は [INVENTORY.md](../../work/sk-hub-phase3/INVENTORY.md) §7）。列は `TEXT` のままなので、移行するときも **列の意味の追加**（R2 のキーを持たせて列を NULL）だけで済む。

| 候補 | 今の上限 | R2 キー案 |
|---|---|---|
| `view_docs.html` | 900,000 文字（実測 最大 29.6KB） | `viewPages/{page_id}/{doc_id}.html` |
| `study_assignments.print_html` | 1,000,000 文字（実測 1 件のみ） | `study/{class_id}/{aid}/print.html` |
| `toolbox_docs.data`（暗号文） | 約 1MB 想定（実測 最大 97.8KB） | `accounts/{uid}/toolbox/{doc_id}`（復号せずバイトのまま） |
| `config/categories`（今は KV） | 900KB 未満（実測 20.7KB） | `config/categories.json` |

## 6. 掃除（`housekeeping.sql`・Cron Triggers）

`admin/shared/housekeeping.js` の `TASKS` 9 本をそのまま SQL にした（時刻は D1 の時計 `strftime('%s','now') * 1000`、**1 回 400 行まで**、残りは次の実行で）。

| # | タスク | 表 | 条件 | 索引 |
|---:|---|---|---|---|
| 1 | contacts | `contacts` | `expire_at < now` | `idx_contacts_expire` |
| 2 | accessLogs | `hub_access_logs` | `created_at < now - 365 日` | `idx_hub_access_logs_created` |
| 3 | adminLogs | `admin_logs` | `expire_at < now` | `idx_admin_logs_expire` |
| 4 | pairingCodes | `pairing_codes` | `expires_at < now - 1 時間` | `idx_pairing_codes_expires` |
| 5 | teamInvites | `team_invites` | `expires_at < now - 1 時間` | `idx_team_invites_expires` |
| 6 | requestsDecided | `requests` | `decided_at < now - 7 日` | `idx_requests_decided` |
| 7 | requestsOld | `requests` | `created_at < now - 30 日` | `idx_requests_created` |
| 8 | devicesIdle | `devices` | `reported_last_seen_at < now - 365 日` | `idx_devices_reported_last_seen` |
| 9 | timetableInvites | `timetable_invites` | `expires_at < now` | `idx_timetable_invites_expires` |

- 3-C/3-D で Worker の `scheduled()` から 9 本を順に流し、消えた行数をログに残す（値・メール・UA はログに出さない）。Cron は 1 時間ごとなど短い間隔で十分（Firestore 版は管理画面を開いたとき 12 時間に 1 回だった）。
- 9 本に入っていない期限付きデータ（参考）: `windows_logons`（作成から 10 分、`idx_windows_logons_created` あり）、`hub_access_logs.expire_at`（約 1 年後、`idx_hub_access_logs_expire` あり。2 番の `created_at` 基準とほぼ同じ）、`teams/*/backups`（接続解除した端末の 1 年より前。Firestore では管理コンソールが消していた）。
- 掃除の条件が索引を使うことは `test.mjs` の 5 で `EXPLAIN QUERY PLAN` で確かめている。

## 7. 3-C（ETL）への申し送り

- **件数の照合**: §2 の「実測」列が期待行数（合計 7,431 行＋派生の `team_members`）。`hub_access_logs` だけで 6,953 行（93%）。
- **D1 のバインド上限**: 1 文あたりのバインドパラメータは 100 まで（Cloudflare D1 の limits）。`hub_access_logs` は 9 列なので**多行 INSERT は 1 文 11 行まで**（99 パラメータ）。バッチ・文数も上限があるので小分けにする。
- **派生列・分割表**:
  - `teams.members[]` と `teams.memberInfo[uid]` → `team_members(team_id, uid, email, name, joined_at)` に正規化（`teams` 自体には members を持たせない）。
  - `devices.reported.lastSeenAt` → `devices.reported_last_seen_at`。
  - `accounts/*/toolbox/*`: `salt`/`iter`/`check`（＋`id`）がある doc（`key`）→ `toolbox_keys`（Firestore の `check` は `check_hash` 列へ）、それ以外 → `toolbox_docs`。
  - `viewPages/*/private/*`: **`password` は書き込まない**（列が無い）。`doc_id = 'admin'`。
  - `timetables/*/private/*`: `doc_id = 'members'`。`malu_history` は doc ID `history` → `uid` 主キー。`nagi_data` は doc ID `data` → `uid` 主キー。`study_people_codes` は doc ID `code` → 値の `code` 列。
- **型の変換**: Timestamp → ms の整数／`true,false` → 1,0／Firestore の `bytesValue`（REST では base64）→ **デコードして BLOB**（テキストのまま入れない）／map・list → JSON 文字列。値は一切ログ・検証ファイルに出さない（person の値を含む列は `email`・`uid`・`uuid`・`message` など）。
- **文字列サイズ**: `study_submissions.data` ≤200,000、`study_assignments.print_html` ≤1,000,000、`view_docs.html` ≤900,000、`study_sk_content.json` ≤900,000 は文字数 CHECK（Firestore はバイト数の上限）。日本語はバイト数が増えるので、ETL は Firestore 側の厳しい上限のまま入る（違反しない）。
- **CHECK 違反が出たら**、黙って切らずに止めて調べる（値は見ず、フィールド名・型だけ）。ルールで保証されていた形と実測のフィールド一覧（INVENTORY §9）から作ってあるので、想定外の古い形があれば列の許容を広げるか、その行を隔離するかを 3-C で判断する。
- **articles はここで移さない**（sk-support-chat D1 側で移行済みの別トラック）。`accounts/*/search3958/*/items`・`karaokeRooms` も移さない。
- **config の 3 文書は KV へ**（§4 の形に変換）。`config/developers` は `config_developers(id = 1)` へ。
- **投入の順番**（外部キーは無いので必須ではないが）: `accounts` と `accounts/*` → `study_*` → `teams` → `team_members` → 残り → `hub_access_logs` を最後（または最初）に大きなバッチで。

## 8. テスト

```sh
node _workers/hub-data/test.mjs          # Node 22 以上（node:sqlite）。--no-warnings で ExperimentalWarning を消せる
```

`test.mjs` が確かめること（いつでも何度でも、外部通信なし・:memory: のみ）:

1. `schema.sql` を 2 回流しても壊れない・表ちょうど 61・索引ちょうど 39・全表に主キー・除外した表が無い・`view_page_private` に `password` 列が無い
2. 実測（INVENTORY §9）のフィールドの形をした行が全 61 表に入る・主キー重複を弾く
3. Firestore ルールの条件に対応する CHECK 73 本が悪い値を弾く（`study_school_staff.code = ''` は 3-C の実測に合わせて許容）
4. `housekeeping.sql` の 9 本が期限切れだけを消す（有効・猶予内・NULL は残す）／1 回 400 行まで（450 → 50 → 0）
5. 掃除 9 本の条件がすべて索引を使う（`EXPLAIN QUERY PLAN`）

## 9. やっていないこと（3-B の範囲外）

- `wrangler.jsonc`、Worker の実装・デプロイ、Cron Trigger の登録（D1・KV の作成と schema 適用は 3-C で実施、§10）
- 本番 D1 / KV への実データ投入（`--apply`）。3-C では ETL の作成とドライランまで（§10）
- 各フロント・既存 Worker の API 差し替え、Firestore ルール変更、Firebase の停止 → 3-C 以降

## 10. Phase 3-C の結果（2026-12-30）

- **D1 `sk-hub-data`**: `b179836a-6720-45b9-95ee-970d7d6655dd`（region WNAM・アカウント `5bb201dc8251c0c7d7c7d8bd2a159664`）。`schema.sql` 適用済み・表 61（＋D1 内部の `_cf_KV`）・索引 39・行は空。
- **KV `sk-hub-config`**: `1c0fbdf1d69448cf98f0045b21bf93a0`（キー 0 本で開始）。
- **ETL `scripts/etl.mjs` のドライラン**（実 Firestore を読み取り専用で読み、`:memory:` の SQLite に全件投入。生データはディスクに保存しない）:
  - 取得 7,434 doc＝D1 へ **7,431 行**（61 表すべて INVENTORY 実測と一致）＋ KV へ 3 文書（`config/billing`・`config/maintenance`・`config/categories`）。`team_members` は `teams` から派生して **4 行**。
  - 移行しないもの（集計のみ）: `articles` 49・`karaokeRooms` 4（`accounts/*/search3958/*/items` は collection group から除外）。
  - 検証: PK 重複 0・CHECK 違反 0・NOT NULL 違反 0・型変換エラー 0・未対応パターン 0。
  - KV 3 本の JSON サイズ: `config/billing` 89 B・`config/maintenance` 956 B・`config/categories` 20,671 B（camelCase・Timestamp は ms）。
  - `housekeeping.sql` は投入後のデータでエラーなく動作。削除は 5 行（`timetable_invites` 4・`pairing_codes` 1＝移行時点で既に期限切れの行。その他の表は 0）。
  - ドライランで見つかった CHECK 違反 1 件: `study_school_staff.code` が空文字（先生 1 件）→ `code = ''` を許容するよう `schema.sql` の CHECK を緩め（空のリモート表を作り直して再適用）、再ドライランで違反 0 件を確認。
- **本投入（まだ実行していない）**: `FIREBASE_SERVICE_ACCOUNT_JSON=... CLOUDFLARE_API_TOKEN=... node _workers/hub-data/scripts/etl.mjs --apply`。
  - `--apply` は先にドライランと同じ検証をし、エラーがあれば書かずに中止する。書き込み前にトークンがメインアカウント（`5bb201dc8251c0c7d7c7d8bd2a159664`）を見えること・D1 名・KV 名を照合する。
  - 対象 D1 の表が空でなければ中止（消して入れ直すときだけ `--truncate` を付ける）。

## 11. Phase 4-A：Worker 本体（`src/`・`wrangler.jsonc`・2026-12-30）

設計の詳細・認証/認可マトリクス・後続の段取りは [`work/sk-hub-phase4/PHASE4A_DESIGN.md`](../../work/sk-hub-phase4/PHASE4A_DESIGN.md)。
**この PR では deploy・`main` マージ・D1/KV への本番書き込み・フロントの差し替えはしない**（OPEN の PR まで）。

- Worker 名 `sk-hub-data`、公開アドレスの候補 `data.sk-hub.jp`（**deploy 前に SK の確認**）。
- バインディング: D1 `DB` = `sk-hub-data`・KV `CONFIG` = `sk-hub-config`・`RATE_LIMIT`（namespace 2009・30 回/分/IP）。vars: `AUTH_ISSUER`・`AUTH_AUDIENCE`・`FIREBASE_PROJECT`（dual verify の既定値）。secret: `INTERNAL_KEY`（`/internal/…` 用。未設定なら 503。**未投入**）。
- Cron `0 * * * *`（1 時間ごと）。`scheduled()` が `housekeeping.sql` と同文の 9 本を順に流す（1 本 400 行まで。1 本こけても残りは流す。ログは `housekeeping { ok, tasks, total, errors }` の行数・タスク名だけ）。

### API（要点）

| 区分 | メソッド・パス | 中身 |
|---|---|---|
| 公開 | `GET /health` | `{ ok: true, service: "sk-hub-data" }` |
| 公開 | `GET /config/maintenance`・`GET /config/categories` | KV の値をそのまま（`public, max-age=60`） |
| 公開 | `GET /view-pages/:pageId`・`GET /view-pages/:pageId/docs/:docId` | `view_pages`・`view_docs`（`enabled` かつ期限内のときだけ。`password` は列もレスポンスも無い） |
| 公開 | `GET /hub/blocklist/:supportId` | `{ blocked: true \| false }` |
| 公開 | `POST /hub/access-logs` | `hub_access_logs` に 1 件追加（サーバ時刻・+365 日・レート制限） |
| 公開 | `POST /contacts` | `contacts` に 1 件追加（任意の Bearer で `uid` をひもづけ。レート制限） |
| 公開 | `POST /hub/waitlist` | `hub_waitlist` に 1 件追加（登録済みは 200 `already: true`。レート制限） |
| ログイン必須（dual verify） | `GET /config/billing` | KV `config/billing`（`private, max-age=60`） |
| ログイン必須 | `GET /config/developers`・`GET /authz/developer` | `config_developers.uids`（開発者だけ）・自分の `isDeveloper` |
| ログイン必須 | `GET /authz/invite?product=study` | `invitedTo` 相当（Google ログイン＋メール確認済みだけ。`{ invited, reason? }`） |
| ログイン必須 | `GET /me/entitlements`・`GET /entitlements/:uid` | `hub_entitlements`（自分・本人か開発者） |
| 内部（`X-Internal-Key`） | `GET /internal/authz/developer`・`GET /internal/authz/invite`・`GET /internal/entitlements/:uid` | ほかの Worker からサービスバインディングで聞く用（`INTERNAL_KEY` 未設定なら 503） |

- `isDeveloper` は Firestore ルールの `isDeveloper()`（`isAdmin() && uid ∈ config_developers.uids`）の移植。`hub_id`（SK Hub ID のメール＋パスワード）・匿名・旧 0F8 は、uid が載っていても false。
- CORS は完全一致の許可 Origin（`ALLOWED_ORIGINS` で上書き可・既定は `src/http.js`）。セキュリティヘッダーは `_workers/security-headers.test.mjs` の基準（hub-data も追加済み）。
- 書き込み系 API（`viewPages`・`hub_invites`・`hub_entitlements`・`config/*` の更新、管理画面用）とフロントの差し替えは Phase 4-B 以降。

### テスト

```sh
node _workers/hub-data/worker.test.mjs   # Node 22.13 以上（node:sqlite）。--no-warnings で ExperimentalWarning を消せる
```

`node --no-warnings _workers/hub-data/worker.test.mjs` → ALL PASSED (228 checks。Phase 4-A 時点の数。Phase 4-B を加えた後は §12 の 576)。既存の `test.mjs`（172）・`scripts/etl.test.mjs`（225）・`security-headers.test.mjs` も通過。`wrangler deploy --dry-run` 成功（41.60 KiB / gzip 9.39 KiB）。

## 12. Phase 4-B：accounts 本体・notices・hub_identities API（2026-12-30）

設計・認可マトリクス・スコープ境界・判断点は [`work/sk-hub-phase4b/DESIGN.md`](../../work/sk-hub-phase4b/DESIGN.md)。
**この PR では deploy・`main` マージ・本番 D1/KV への書き込み・既存 Worker・フロントの差し替えはしない**（OPEN の PR まで）。**スキーマ変更なし**（`schema.sql` はそのまま。列・索引とも足りている）。

- 追加ファイル: `src/accounts.js`（accounts 本体・notices）・`src/identities.js`（hub_identities）。`src/worker.js` は認証経路を `matchAuthRoute()` の対応表に整理して新経路を追加。`src/http.js` は CORS の許可メソッドに `PATCH, PUT, DELETE` を追加し、`isValidUid`・`isBoundedString`・`rateLimitKey`・`rateLimitByIp` を足した（既存の公開 POST の IP レート制限は同じ挙動）。
- バインディング・vars・Cron・`wrangler.jsonc` は 4-A から変更なし。

### API（追加分）

| 区分 | メソッド・パス | 中身 |
|---|---|---|
| 本人（dual verify） | `GET /me/account` | `{ account }`（未作成は `account: null`） |
| 本人 | `POST /me/account` | アカウント作成（規約同意の記録）。`{ termsVersion, region? }` → 201。既存は 409 `already-exists` |
| 本人 | `PATCH /me/account` | `{ termsVersion }` 単独（同意し直し）｜`{ profile?, settings?, region?, connect?, disconnect?, seen? }`。時刻はサーバ時刻。JSON 列は CAS（最大 3 回）で更新 |
| 本人 | `DELETE /me/account` | 本人に紐付く D1 の行を 1 batch で一括で消す・切り離す（§15「アカウント削除の範囲」） |
| 本人 | `GET /me/notices?limit=30` | `{ notices, unread, noticesSeenAt }`（`created_at DESC`） |
| 本人 | `POST /me/notices/seen` | `notices_seen_at` = サーバ時刻 → `{ ok: true, noticesSeenAt }` |
| 本人 | `DELETE /me/notices/:noticeId` | 自分のお知らせを 1 件削除 |
| 本人か開発者 | `GET /accounts/:uid` | `{ account }`（他人・非開発者は 403、無ければ 404） |
| 開発者 | `GET /accounts?limit=50&before=&beforeUid=` | `{ accounts, nextBefore, nextBeforeUid }`（`created_at DESC, uid ASC`） |
| 開発者 | `POST /accounts/:uid/notices` | お知らせ作成（`{ kind, title, body, contactId? }`）→ 201。宛先の accounts が無ければ 404 `no-account` |
| 内部（`X-Internal-Key`） | `GET /internal/accounts/:uid` | `{ uid, account \| null }`（hub-id の存在確認・sso の services 用） |
| 内部 | `GET /internal/identities/:identityUid` | `{ identityUid, identity \| null }` |
| 内部 | `GET /internal/identities?email=&limit=` | `{ identities }`（email は小文字化して照合） |
| 内部 | `PUT /internal/identities/:identityUid` | 作成 201 ／ 置き換え 200 `{ identity, created }`（`updatedAt` はサーバ時刻） |
| 内部 | `DELETE /internal/identities/:identityUid` | 200 `{ ok: true }`（無ければ 404） |

- レート制限: `/me/*` の書き込み（POST/PATCH/DELETE）で `RATE_LIMIT` を uid ごとに 1 回（キー `account-write:<uid>`）。`POST /accounts/:uid/notices` は一斉送信があるため付けない（認可で守る）。
- 検証は Firestore ルールと同じ **UTF-8 バイト数**（`title` 120・`body` 5000・`profile.name` 40・`settings.malu/qrdrop` 4000・`termsVersion` 20 など）。`termsAgreedAt`・`createdAt`・`seen.at`・`updatedAt` などはクライアントから受け取らない。
- `hub_identities` はクライアント・開発者向けの経路を作らない（元のルールもクライアントは全拒否。Worker 間の `/internal/…` だけ）。

### テスト

```sh
node --experimental-sqlite --no-warnings _workers/hub-data/worker.test.mjs   # Node 22.12 では --experimental-sqlite を付ける（22.13 以上は不要）
```

→ ALL PASSED (576 checks)（4-A の 228 ＋ 4-B の 348）。既存の `test.mjs`（172）・`scripts/etl.test.mjs`（225）・`security-headers.test.mjs` も通過。`wrangler deploy --dry-run` 成功（71.03 KiB / gzip 14.17 KiB）。

## 13. Phase 4-C：SK Study 一式 API（2026-12-30）

設計・認可マトリクス・Firestore ルールとの差分・判断点は [`work/sk-hub-phase4c/DESIGN.md`](../../work/sk-hub-phase4c/DESIGN.md)。
**この PR では deploy・`main` マージ・本番 D1/KV への書き込み・既存 Worker・フロントの差し替えはしない**（OPEN の PR まで）。**スキーマ / `wrangler.jsonc` 変更なし**（`study_*` 26 表の列・索引はそのまま。`study_org_links.school_name` は保存せず、`/me/study/orgs` の応答で `study_schools.name` を JOIN して返す）。

- 追加ファイル: `src/study-core.js`（定数・上限・view・認可の判定 `createStudyCtx`）・`src/study-self.js`（`/me/study/*`・`/study/join`・スタッフコードの利用）・`src/study-org.js`（指導者・編集者・総合管理者・SK認定コンテンツ・学校（組織モデル）・名簿）・`src/study-class.js`（クラス・担任・在籍・プロファイル・お知らせ・配信・提出・採点）・`src/study-routes.js`（52 本のパスのルート表）。`src/worker.js` は `matchAuthRoute()` の末尾で `matchStudyRoute(path)` を呼ぶだけ（既存経路は変更なし）。
- 認証は 4-A/4-B と同じ dual verify（`Authorization: Bearer`）。Study に公開経路は無い。認可は Firestore ルールの `isStudyAdmin`・`isSchoolOwner`・`isSchoolStaff`・`isOrgMember`・`isClassTeacher`・`isClassEnrolled`・`isClassLegacyOwner`・`isClassOwner`・`isClassManager`・`canSeeClass`・`isClassMember`・`ownsSlot` を移植（`isAdmin` は admin 系ログイン、`invitedTo('study')` は Google ログイン＋メール確認済み＋`hub_invites`）。
- 複数行の操作（クラス参加・名簿参加・スタッフコード利用・クラス作成・参加コード/プロファイル/名簿の作成・削除 など）は D1 の `batch`。未使用の条件は `WHERE claimed_by IS NULL` ＋ 影響行数 0 → `409 claimed`、続く INSERT は `WHERE EXISTS (... claimed_by = ?)` の条件つき INSERT（Firestore の `getAfter` 同梱検証の代わり）。
- レート制限は既存の `RATE_LIMIT` を流用し、キーだけ分ける: 書き込み `study-write:<uid>`・参加 `study-join:<uid>`・スタッフコード利用 `study-redeem:<uid>`・コード照会 `study-code:<uid>`（すべて 30 回/60 秒）。
- 検証は Firestore ルールと同じ **UTF-8 バイト数**（`study_records` 600,000 / 50,000 / 200,000・SK認定コンテンツ json 900,000・配信 print.html 1,000,000・set.words ≤1,000・test.count 1〜100・submissions.data 200,000・grades.marks 20,000 など）。時刻（createdAt・updatedAt・joinedAt・claimedAt・submittedAt・gradedAt など）はすべてサーバ時刻で、クライアントからは受け取らない。

### API（追加分の要点。全 52 パスは DESIGN.md §4）

| 区分 | メソッド・パス | 中身 |
|---|---|---|
| 本人（dual verify） | `GET/PUT/DELETE /me/study/records/:ctx` | 学習記録（`progress`・`days`・`tests` は文字列のまま） |
| 本人 | `GET/PUT/DELETE /me/study/classes[/:cid]` | 参加クラスの目印。`DELETE` はクラスから抜ける一連の操作（プロファイル解除・members 削除・目印削除）を 1 batch |
| 本人 | `GET/PUT/DELETE /me/study/staff[/:sid]`・`/me/study/orgs[/:sid]` | 先生の目印・入っている学校の目印（`DELETE` は名簿の結びつけを外す） |
| 参加 | `POST /study/join` | `{ code }` でクラス（専用コード）または学校の名簿に入る |
| コード | `GET/DELETE /study/join-codes/:code`・`GET/DELETE /study/staff-codes/:code`・`POST /study/staff-codes/:code/redeem`・`GET/POST /study/staff-codes` | 照会・発行・利用（claim＋作成を 1 batch）・削除 |
| 指導者など | `/study/teacher-apps[/:uid]`・`/study/teachers[/:uid]`・`/study/content-editors[/:uid]`・`/study/admins[/:uid]` | 申し込み・承認・一覧（開発者）・本人の照会 |
| 認定コンテンツ | `GET /study/sk-content[/:docId]`（PUT/DELETE は開発者）・`/study/sk-drafts[/:docId]` | 読むのは `studyUser`。申請は編集者（自分の分だけ） |
| 学校 | `/study/schools[/:sid]`・`/study/schools/:sid/people[/:pid]`・`.../people/:pid/code`・`.../people/:pid/classes`・`/study/schools/:sid/staff[/:uid]` | 組織モデル（名簿・専用コード・先生名簿） |
| クラス | `/study/classes[/:cid]`・`.../:cid/join-code`・`.../members[/:uid]`・`.../profiles[/:pid]`・`.../profiles/:pid/reset`・`.../teachers[/:pid]`・`.../enrollments[/:pid]` | クラス・参加コード再発行・生徒・名簿プロファイル・担任・在籍 |
| 配信 | `.../announcements[/:nid]`・`.../assignments[/:aid]`・`.../assignments/:aid/submissions[/:sid]`・`.../assignments/:aid/grades[/:sid]` | お知らせ・配信（words/wordtest/print）・提出・採点 |

### テスト

```sh
node --experimental-sqlite --no-warnings _workers/hub-data/study.test.mjs    # Phase 4-C（新規）
node --experimental-sqlite --no-warnings _workers/hub-data/worker.test.mjs   # Phase 4-A + 4-B（4-B の通知テストの 3ms 待ち 1 行だけ）
```

→ `study.test.mjs` **ALL PASSED (568 checks)**、`worker.test.mjs` ALL PASSED (576 checks)。既存の `test.mjs`（172）・`scripts/etl.test.mjs`（225）・`security-headers.test.mjs` も通過。`worker.test.mjs` の 4-B 「owner sees new notices unread」は、2 通が同じミリ秒に作られると並び順が `notice_id` 順になって落ちることがあったため、テストの 2 通の間に 3ms の待ちを 1 行入れた（テストだけの変更）。`wrangler deploy --dry-run` 成功（256.83 KiB / gzip 36.87 KiB、bindings は 4-A から変更なし）。

## 14. Phase 4-D：残りの API（Toolbox・MALU・Nagi・時間割配信・管理グループ/端末・管理画面・決済の受け皿）（2026-12-30）

設計・61 表カバレッジ・認可マトリクス・Firestore ルールとの差分・判断点は [`work/sk-hub-phase4d/DESIGN.md`](../../work/sk-hub-phase4d/DESIGN.md)。
**この PR では deploy・`main` マージ・本番 D1/KV への書き込み・既存 Worker・フロントの差し替えはしない**（OPEN の PR まで）。**スキーマ / `wrangler.jsonc` 変更なし**。

- 追加ファイル: `src/phase4d-core.js`（base64⇄BLOB・上限・ルール関数の移植）・`src/toolbox.js`（`toolbox_docs`・`toolbox_keys`。暗号文は復号しない）・`src/apps.js`（`malu_words`・`malu_history`・`nagi_data`）・`src/timetable.js`（`timetables`・`timetable_private`・`timetable_inbox`・`timetable_invites`・`timetable_joins`）・`src/teams.js`（`teams`・`team_members`・`team_invites`・`team_backups`・`pairing_codes`・`devices`・`requests`）・`src/admin.js`（`admin_logs`・`contacts`・`hub_waitlist`・`hub_access_logs`・`hub_blocklist`・`hub_invites`・`hub_entitlements`・`hub_subscriptions`・`hub_billing_events`・`category_history`・`view_pages`・`view_docs`・`view_page_private`）・`src/config-kv.js`（KV の公開設定 3 本の更新）・`src/routes4d.js`（認証が要る 60 パス・100 メソッドのルート表）。`src/worker.js` は `matchAuthRoute()` の末尾で `matchPhase4dRoute(path)` を呼び、`/internal/…` に 5 経路（entitlement PUT・subscription PUT/DELETE・billing-events GET/PUT）を足した。
- **61 表のカバレッジ**: 4-A 9 表・4-B 3 表・4-C 26 表・**4-D 新規 22 表**（うち `team_backups`・`devices`・`requests` は端末側を Phase 6 送りのため管理側のみ）・4-D で管理側を追加した 4-A の 8 表・**除外 1 表**（`windows_logons`＝匿名 Auth 依存で Phase 6）。60 表に API がある。
- レート制限のキー: `toolbox-write:<uid>`・`app-write:<uid>`・`timetable-write:<uid>`・`timetable-join:<uid>`・`team-write:<uid>`・`team-join:<uid>`・`admin-write:<uid>`（既存の `RATE_LIMIT` を流用）。
- `view_page_private` は `memo` だけ（`password` 列は無い。応答にも出ず、`password` を送ると 400）。Toolbox の暗号文は BLOB のまま base64 で往復（テストで無劣化を確認）。
- テスト: `node --experimental-sqlite --no-warnings _workers/hub-data/phase4d.test.mjs` → **ALL PASSED (539 checks)**。既存の `worker.test.mjs`（576）・`study.test.mjs`（568）・`test.mjs`（172）・`scripts/etl.test.mjs`（225）・`security-headers.test.mjs` も通過。`wrangler deploy --dry-run` 成功（407.24 KiB / gzip 57.90 KiB、bindings は 4-A から変更なし）。

## 15. レビュー High 残り 2 件（#6・#3）の修正（2026-12-31）

スキーマ・ルート・bindings・フロントは変更なし（`src/study-core.js`・`src/study-org.js`・`src/study-class.js`・`src/accounts.js` とテスト・本文書だけ）。

### High #6: 名簿（people）・クラスプロファイル（profiles）の一括作成を 1 トランザクションに

- 以前: `handleCreatePeople`（`study-org.js`）と `handleCreateClassProfiles`（`study-class.js`）は **25 人ごとに別々の `env.DB.batch`**。途中のグループで失敗すると先のグループだけ残った（部分作成）。
- いま: 全員分の INSERT を **1 回の `env.DB.batch`** で渡す。D1 の `batch()` は「順に実行して 1 つの SQLite トランザクションでコミット。途中の文が失敗するかコミットできなければ、変更は 1 つも反映されない」（Cloudflare D1 docs）。
- D1 の上限に合わせ、1 文（1 クエリ）のバインドパラメータは **100 まで**（D1 limits）。`study-core.js` の `multiRowInsertStatements(db, table, columns, rows)`（`D1_MAX_BIND_PARAMS = 100`）が多行 INSERT を `floor(100 / 列数)` 行ずつに分ける（people 12 列→8 行/文、people_codes 4 列→25 行/文、join_codes 13 列→7 行/文、class_profiles 8 列→12 行/文）。100 人で 32 文、150 プロファイルで 35 文（以前は 300 文・4〜6 回の batch）。1 文の SQL 長も 100 KB に遠く届かない。
- コード（6 けた）は先に全部決めてから書き込む。名簿は DB＋今回分の重複を除き、プロファイルも今回分の重複を除く（`pickCode` に `localUsed` を追加）。
- UNIQUE 違反などの失敗は従来どおり `409 conflict`。1 トランザクションなので **1 行も残らない**（テストで、最後の文が失敗する D1 を渡して 0 件になることと、同じ内容で作り直せることを確認）。
- テスト: `study.test.mjs` の 13（36 checks）。100 人・150 人を 1 batch で作成、記録した「1 文の最大バインド数 ≤ 100」、途中失敗で 0 件、`multiRowInsertStatements` の分割（70 行×3 列→99/99/12 パラメータ）。

### High #3: `DELETE /me/account` の削除範囲（schema.sql 全表の精査）

`handleDeleteMyAccount`（`accounts.js`）は、本人に紐付く行を **1 回の `env.DB.batch`（1 トランザクション）** で処理する。1 文が失敗すれば何も変わらない（500 `server`・アカウントも残る）。クライアントの `deleteServiceData`（各 API で順に消す）は従来どおり呼ばれるが、サーバ側だけで完結するようになった。

**消す（本人だけのデータ）**:

| 表 | 条件 |
|---|---|
| `accounts`・`notices` | `uid` |
| `malu_words`・`malu_history`・`nagi_data` | `uid` |
| `study_records`・`study_class_links`・`study_staff_links`・`study_org_links` | `uid` |
| `toolbox_docs`・`toolbox_keys` | `uid` |
| `study_teacher_apps`・`study_teachers`・`study_content_editors`・`study_admins` | `uid`（本人の申し込み・承認・役割の記録） |
| `study_sk_drafts` | `author = uid`（本人の下書き申請） |
| `study_class_members` | `uid`（従来クラスから抜ける。`leaveClass` と同じ） |
| `study_school_staff` | `uid`（学校の先生名簿から外れる） |
| `study_staff_codes` | `claimed_by = uid` と、`owner_uid = uid` かつ未使用（`claimed_by IS NULL`）のもの。ほかの人が使ったコード（`claimed_by` が他人）は残す |
| `timetable_joins` | `uid`（参加している時間割から抜ける）・`timetable_invites` は `owner_uid` |
| `timetable_inbox` | メールの受け取り箱。**`verifiedGoogle(principal)` の確認済みメールがあるときだけ**消す（`DELETE /me/timetable-inbox` と同じ条件） |
| `teams`（`team_id = uid` の自分の管理グループ）と配下の `devices`・`requests`・`pairing_codes`・`team_invites`・`team_backups`・`team_members` | `DELETE /teams/:id` と同じ。`team_members` は `uid` の行も消す（ほかの人のグループから抜ける。グループ自体は残る） |
| `windows_logons`（`uid`）・`hub_entitlements`（`uid`）・`contacts`（`uid`） | 10 分で消える使い捨ての承認記録・プランの権利の控え（請求記録は `hub_subscriptions` に残る）・本人が送ったお問い合わせ |

**切り離す（共有の行は残し、本人への結びつきだけ外す。`leaveOrg` / `leaveClass` と同じ `claimed_by = NULL, claimed_at = NULL`）**:

- `study_people.claimed_by`（学校の名簿の本人）
- `study_class_profiles.claimed_by`（クラスの生徒プロファイル）

**残す（共有データ・監査/請求の記録。誤って消さない）**:

- 共有の Study: `study_schools`・`study_classes`・`study_join_codes`（クラス・学校の参加コード。ほかの人が使う）・`study_people`（行）・`study_people_codes`・`study_people_classes`・`study_class_teachers`・`study_class_enrollments`・`study_assignments`・`study_announcements`・`study_submissions`・`study_grades`（提出物は先生のクラスに残る＝クライアントの従来の説明どおり）・`study_sk_content`（共有コンテンツ。`updated_by` は最後の編集者）
- ほかの人の `teams`・`team_members`・`team_backups`、`timetables`・`timetable_private`
- 監査・請求・認証: `admin_logs`（監査ログ。`uid` は識別子だけなので改ざんせず残す）・`hub_access_logs`（`uid` に紐付かない端末 ID）・`hub_subscriptions` / `hub_billing_events`（Stripe の請求記録。書くのは billing Worker だけ）・`hub_identities`（SK Hub ID の対応表。hub-id 側の relink が扱う）・`hub_invites`（管理者の発行した招待）・`hub_waitlist`（メールの順番待ち）
- 設定: `config_developers`・`category_history`（`saved_by`）・`hub_blocklist`・`view_pages` / `view_docs` / `view_page_private`

注: 学校・クラスの持ち主がアカウントを消した場合、学校・クラス自体は共有データとして残るため `owner_uid` が削除済みの uid のまま残る（持ち主の移譲はこの修正の範囲外。別途の機能）。

テスト: `worker.test.mjs` の 19（46 checks）。本人の行が消えること、名簿・プロファイルが切り離されて残ること、共有・別の人・監査・請求・ID が残ること、1 batch であること、途中失敗で 500 になり 1 つも消えないこと。

