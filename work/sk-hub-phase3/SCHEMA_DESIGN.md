# Phase 3-B：D1 1DB ＋ KV 最小構成のスキーマ設計（要点）

- 実装: [`_workers/hub-data/`](../../_workers/hub-data/)（`schema.sql`・`housekeeping.sql`・`test.mjs`・`README.md`）
- 入力: `work/sk-hub-phase3/INVENTORY.md`（Phase 3-A 実測 7,493 件・約 6.05MB・最大 97.8KB）／`work/sk-hub-integration-audit/02-collections.md`
- 検証: `node _workers/hub-data/test.mjs` → ALL PASSED（172 checks）。外部通信なし・Node 22 の `node:sqlite` `:memory:`
- 3-C のドライランで `study_school_staff.code` が空文字の実データが 1 件見つかったため、CHECK を `code = ''` 許容に緩めた（2026-12-30、`work/sk-hub-phase3` の README §10 参照）
- この PR では **D1/KV の作成・Worker 実装・デプロイ・main マージはしない**（OPEN の PR まで）

## 1. 結論

| 項目 | 数 |
|---|---|
| D1 表（`schema.sql`） | **61 表**・索引 **39**・すべて主キーあり・`IF NOT EXISTS` で再実行可 |
| 掃除クエリ（`housekeeping.sql`） | **9 本**（`admin/shared/housekeeping.js` の TASKS と 1 対 1。1 回 400 行まで） |
| Firestore の行き先 | D1 へ **7,431** 件（＋派生の `team_members`）／KV へ 3 文書／移行しない 10 件／別 D1 へ移行済み 49 件（`articles`） |

## 2. 確定方針の反映

1. **D1 1 DB**（提案名 `sk-hub-data`）。R2 は使わない（100KB 超 0 件）。R2 の拡張候補とキー案は README §5。
2. **KV は公開設定 3 本だけ**（`config/billing`・`config/maintenance`・`config/categories`、キーは Firestore のパスと同じ、値は camelCase の JSON ＋ Timestamp を ms に）。
   **`config/developers` は D1**（`config_developers(id=1, uids_json)`）— 認可の判定に KV の遅延を持ち込まない。
3. **`viewPages/*/private/*` の `password` は移行時に破棄**。`view_page_private` に `password` 列は無い（`page_id`・`doc_id='admin'`・`memo`・`updated_at`）。
4. **`hub_identities` は Phase 2 の `auth_identities` と別表**として D1 に作成（`identity_uid` → `account_uid`、kind / email / email_verified / status / last_sign_in_at）。
5. **掃除 9 本は Cron Triggers 用 SQL**。`expire_at`・`created_at`・`expires_at`・`decided_at`・`reported_last_seen_at` に索引を張り、`EXPLAIN QUERY PLAN` で索引使用をテスト。
6. **空でも作る表 10**: `hub_blocklist`・`requests`・`team_invites`・`hub_subscriptions`・`hub_billing_events`・`study_sk_content`・`study_sk_drafts`・`malu_words`・`study_announcements`・`study_grades`。

## 3. 作らないコレクション

| コレクション | 件数 | 理由 |
|---|---:|---|
| `articles/*` | 49 | 2026-12-29 に sk-support-chat D1 の `articles` へ一本化済み。二重に持たない |
| `config/billing`・`maintenance`・`categories` | 3 | KV（§2） |
| `karaokeRooms/*`（＋`requests`） | 4・0 | 全件 `expiresAt` が過去（最終更新 10-19）。移行しない |
| `accounts/*/search3958/*/items/*` | 6 | Phase 6 で削除予定の古い連携データ |
| `timetableUserInbox/*` | 0 | Firestore に存在しない（ルール外） |
| `hub_billing`・`hub_stripe_customers`・`hub_stripe_events` | 0 | コード未参照・ルール `if false` の残骸 |
| `staff`・`staffInvites` | 0 | sk-api 想定・実装なし・0 件 |

## 4. スキーマのきまり

- 時刻は **INTEGER ミリ秒 epoch**、真偽は **0/1**、map/list は **JSON TEXT**（構造から作るものは `json_valid` を CHECK）。
- アプリが `JSON.parse` を try/catch で読む文字列列（`study_records.progress/days/tests`・`study_sk_content.json`・`timetables.json`・`study_grades.marks` 等）は `json_valid` を CHECK しない。
- doc ID ＝ 主キー（複合は `(親, doc)`）。`study_join_codes` はクラス用・学校用の 2 種を 1 表にして CHECK でどちらか一方に限定。
- **外部キーは付けない**（親 doc の無いサブコレクションを持つ Firestore の実状に合わせ、ETL を止めない）。整合性は Worker の `batch` トランザクションで。
- CHECK は Firestore ルールの条件（enum・形式・文字数・`kind__ref`・`product__email`・64 hex の pageId・8 文字コードの英字種別 など）に対応。`length()` は文字数なのでバイト上限は Worker 側で担保。
- `toolbox_docs` / `toolbox_keys` は BLOB のまま（復号しない）。`toolbox_keys.check_hash` ← Firestore の `check`。
- `teams` は `team_members(team_id, uid, email, name, joined_at)` に正規化（`members[]` ＋ `memberInfo`）。`devices.reported_last_seen_at` は掃除用の派生列。

## 5. 3-C（ETL）の注意

- 期待行数は README §2 の「実測」列（合計 7,431）。`hub_access_logs` 6,953 行が 93%。
- D1 のバインドは 1 文 100 まで → 9 列の `hub_access_logs` は多行 INSERT で **1 文 11 行**まで。
- Timestamp → ms、bool → 0/1、`bytesValue`（base64）→ BLOB にデコード。
- 派生・分割: `team_members`、`devices.reported_last_seen_at`、`toolbox_keys` と `toolbox_docs` の分け方、`view_page_private`（password を書かない）、`timetable_private.doc_id='members'`、`malu_history`/`nagi_data` は uid 主キー、`study_people_codes` は doc ID `code` → `code` 列。
- CHECK 違反は黙って切らず止めてフィールド名・型だけ見て判断（値は出さない）。
- `articles`・`karaokeRooms`・`search3958 items` は移さない。config 3 文書は KV、`config/developers` は `config_developers(id=1)` へ。
- KV namespace 提案 `sk-hub-config`（binding `CONFIG`）、D1 名 `sk-hub-data`。`wrangler.jsonc`・Worker・Cron は 3-C/3-D。
