# Phase 4-C：`hub-data` Worker に SK Study 一式の API を追加（設計メモ）

- 日付: 2026-12-30
- 実装: [`_workers/hub-data/`](../../_workers/hub-data/)（`src/study-core.js`・`src/study-self.js`・`src/study-org.js`・`src/study-class.js`・`src/study-routes.js`・`src/worker.js`・`study.test.mjs`）
- 状態: **OPEN の PR まで。本番 deploy・`main` マージ・本番 D1/KV/Firestore への書き込み・既存 Worker・フロントの変更は一切していない**（テストは `:memory:` の D1 シムだけ）
- 前提（完了済み）: Phase 2（`auth.sk-hub.jp`・dual verify）／Phase 3（D1 `sk-hub-data` 61 表・`schema.sql`）／Phase 4-A（Worker 本体・公開系・認可の土台・掃除 Cron）／Phase 4-B（accounts 本体・notices・hub_identities）
- 入力: [`06-migration-order.md`](../sk-hub-integration-audit/06-migration-order.md) Step 7／[`01-firestore-usage.md`](../sk-hub-integration-audit/01-firestore-usage.md) §4／[`02-collections.md`](../sk-hub-integration-audit/02-collections.md)／[`SCHEMA_DESIGN.md`](../sk-hub-phase3/SCHEMA_DESIGN.md)／[`PHASE4A_DESIGN.md`](../sk-hub-phase4/PHASE4A_DESIGN.md)／[`work/sk-hub-phase4b/DESIGN.md`](../sk-hub-phase4b/DESIGN.md)／Firestore ルール原本 `/workspace/downloads/firestore-rules-prod-2026-12-26.txt` の SK Study 節（L262–1013）／`study/cloud.js`・`study/org.js`・`study/org-migrate.js`

## 0. この PR でやること・やらないこと

**やること**

- `_workers/hub-data/src/` に、**SK Study の 26 表すべて**を読み書きする API を追加（dual verify Bearer）
  - 本人のデータ: `/me/study/classes`・`/me/study/staff`・`/me/study/orgs`・`/me/study/records/:ctx`
  - 参加とコード: `POST /study/join`・`POST /study/staff-codes/:code/redeem`・`GET/DELETE /study/staff-codes/:code`・`GET/DELETE /study/join-codes/:code`
  - 指導者・編集者・総合管理者: `/study/teacher-apps`・`/study/teachers`・`/study/content-editors`・`/study/admins`・`/study/staff-codes`
  - SK認定コンテンツ: `/study/sk-content`・`/study/sk-drafts`
  - 学校（組織モデル）: `/study/schools`・`/study/schools/:sid/people`・`.../people/:pid`・`.../people/:pid/code`・`.../people/:pid/classes`・`/study/schools/:sid/staff`
  - クラス一式: `/study/classes`・`.../:cid`・`.../:cid/join-code`・`.../members`・`.../profiles`・`.../profiles/:pid/reset`・`.../teachers`・`.../enrollments`・`.../announcements`・`.../assignments`・`.../submissions`・`.../grades`
- **権限・認可モデルを Firestore ルールから移植**（`src/study-core.js` の `createStudyCtx`）。従来のルール関数 `isStudyAdmin`・`isSchoolOwner`・`isSchoolStaff`・`isOrgMember`・`isClassTeacher`・`isClassEnrolled`・`isClassLegacyOwner`・`isClassOwner`・`isClassManager`・`canSeeClass`・`isClassMember`・`ownsSlot` を 1 対 1 で写した
- Firestore の `writeBatch` ＋ `getAfter` 同梱検証でやっていた複合操作（**クラス参加・名簿参加・スタッフコード利用・プロファイル作成/リセット・参加コード再発行・人名簿の作成/削除**）を **D1 の `batch` ＋ 条件つき INSERT / CAS** にまとめた
- 設計メモ（このファイル）・README §13・単体テスト `study.test.mjs`（新規 568 checks）の追加
- `worker.js` の `matchAuthRoute()` の末尾で `matchStudyRoute(path)` を呼ぶだけの配線（4-A/4-B の既存経路・ハンドラは変更なし）

**やらないこと（この PR の範囲外）**

- **本番 deploy・`main` マージ・本番 D1/KV/Firestore への書き込み**
- **フロントの差し替え**（`study/cloud.js`・`study/org.js`・`study/org-migrate.js`・`study/teach*.js`・`admin/teachers`・`admin/editors` はまだ Firestore のまま）
- **既存 Worker（`auth`・`sso`・`billing`・`support`・`admin`・`artichoke-adapter`・`pickle-bridge`・`hub-id`）の変更**
- **スキーマ変更**（`schema.sql` は変えていない。§2.2 の `study_org_links.school_name` の扱いだけ注意）
- **`study/*` 以外**（`toolbox_*`・`malu*`・`nagi`・`dictionary`・`line`・`view`・`pc`・`y-filter`・決済・`search3958` 系は含めない）
- **`wrangler.jsonc` の変更**（バインディング・vars・Cron・レート制限の設定は 4-A から変更なし）

### 0.1 スコープ境界（`schema.sql` の `study_*` 26 表と照合）

| 区分 | 表（Firestore） | このフェーズ | 備考 |
|---|---|---|---|
| **4-C（この PR）: 本人データ（accounts 配下）** | `study_records`（`accounts/*/studyRecords`）・`study_class_links`（`studyClasses`）・`study_staff_links`（`studyStaff`）・`study_org_links`（`studyOrgs`） | **含む** | 本人だけ（`/me/study/*`） |
| **4-C: 指導者・編集者・総合管理者** | `study_teacher_apps`・`study_teachers`・`study_content_editors`・`study_admins`・`study_staff_codes`・`study_join_codes` | **含む** | |
| **4-C: SK認定コンテンツ** | `study_sk_content`・`study_sk_drafts` | **含む** | |
| **4-C: 学校（組織モデル）** | `study_schools`・`study_people`・`study_people_codes`・`study_people_classes`・`study_school_staff` | **含む** | |
| **4-C: クラスと配信** | `study_classes`・`study_class_teachers`・`study_class_enrollments`・`study_class_members`・`study_class_profiles`・`study_announcements`・`study_assignments`・`study_submissions`・`study_grades` | **含む** | 26 表で**全数** |
| **4-D（Toolbox）** | `toolbox_docs`・`toolbox_keys` | 含めない | 暗号文の同期。Toolbox のフェーズ |
| **他アプリ** | `malu_words`・`malu_history`・`nagi_data` | 含めない | 4-E 以降 |
| **Y-FILTER / 端末 / 時間割 / 決済** | `teams`・`devices`・`requests`・`timetable*`・`hub_*` | 含めない | Step 8〜11 |
| **管理系の書き込み** | `viewPages` の保存・`hub_invites` の追加削除 等 | 含めない | 後続（4-B と同じ） |

- `study_*` で 4-D へ送る表はない（26 表すべてを 4-C で API 化）。`accounts` 本体・`notices` は 4-B 済み（`/me/account`・`/me/notices`）。
- アカウントの**エクスポート**・**アカウント削除時のサブ削除**（`DELETE /me/account` は 4-B で accounts＋notices だけ）は、4-C の経路が揃ってもすぐにはつながらない。§8 の後続で、フロント差し替え時にクライアントが各 API を集める・消す形にする（4-B §7.2 の方針のまま）。

## 1. Worker の構成（4-B からの追加）

| ファイル | 中身 |
|---|---|
| `src/study-core.js`（新規） | 定数・上限（`STUDY_MAX`）／コードと ID の生成・検証／行 → camelCase の view 関数／**認可の判定 `createStudyCtx`**（Firestore ルールの関数の移植。リクエスト内でメモ化） |
| `src/study-self.js`（新規） | `/me/study/*`（classes・staff・orgs・records）＋ `POST /study/join`・`POST /study/staff-codes/:code/redeem` |
| `src/study-org.js`（新規） | teacher-apps・teachers・content-editors・admins・staff-codes・join-codes・sk-content・sk-drafts・schools・people（code・classes 含む）・school staff |
| `src/study-class.js`（新規） | classes・join-code・members・profiles・teachers・enrollments・announcements・assignments・submissions・grades |
| `src/study-routes.js`（新規） | 52 本のパスの一覧（正規表現 → パラメータ名 → メソッドごとのハンドラ）。`matchStudyRoute(path)` が `{ methods, handle }` を返す |
| `src/worker.js`（更新） | ヘッダーコメントに 4-C の経路を追記。`matchAuthRoute()` の最後に `matchStudyRoute(path)` を足す（既存の経路・ハンドラは変更なし） |
| `study.test.mjs`（新規） | 4-C の単体テスト（568 checks）。`worker.test.mjs`（4-A＋4-B の 576）は変更なし |
| `README.md`（更新） | §13 に Phase 4-C の要点を追記 |

- **`wrangler.jsonc`・`schema.sql`・`housekeeping.sql` は変更なし**。バインディング（`DB`・`CONFIG`・`RATE_LIMIT`）・vars・Cron は 4-A のまま。
- レート制限は既存の `RATE_LIMIT`（namespace 2009・30 回/60 秒）を流用し、**キーだけ分ける**:
  - 書き込み（POST/PUT/PATCH/DELETE）: `study-write:<uid>`
  - 参加（`POST /study/join`）: `study-join:<uid>`
  - スタッフコードの利用（`POST /study/staff-codes/:code/redeem`）: `study-redeem:<uid>`
  - コードの照会（`GET /study/join-codes/:code`・`GET /study/staff-codes/:code`）: `study-code:<uid>`（6 けたの当てずっぽう対策）
  - 超えたら `429 { "error": "rate-limited" }`（何も書かない）。バインディングが無い・例外のときは止めない（4-A と同じ）。
- 認証は worker.js の dual verify（`authenticate`）を経由してから Study のハンドラへ入る。ですべての Study 経路が `Authorization: Bearer` 必須（トークンなし `401 no-token`・不正 `401 invalid-token`）。Study に公開経路（ログイン不要）は無い。

## 2. データモデルとスキーマ

### 2.1 26 表と Firestore の対応（ETL 済みの形をそのまま使う）

| 表 | 元 | 主キー | レスポンスの形（view） |
|---|---|---|---|
| `study_records` | `accounts/{uid}/studyRecords/{ctx}` | `(uid, ctx)` | `{ ctx, progress, days, tests, updatedAt }`（progress 等は**文字列のまま**返す） |
| `study_class_links` | `accounts/{uid}/studyClasses/{cid}` | `(uid, class_id)` | `{ id, name, teacherName, profileId, profileName, joinedAt }` |
| `study_staff_links` | `accounts/{uid}/studyStaff/{sid}` | `(uid, school_id)` | `{ id, schoolName, joinedAt }` |
| `study_org_links` | `accounts/{uid}/studyOrgs/{sid}` | `(uid, school_id)` | `{ id, schoolName, personId, role, teacherPid, studentPid, code, joinedAt }` |
| `study_teacher_apps` | `studyTeacherApps/{uid}` | `uid` | `{ uid, name, org, purpose, status, createdAt, decidedAt, note }` |
| `study_teachers` | `studyTeachers/{uid}` | `uid` | `{ uid, name, org, approvedAt, approvedBy, code }` |
| `study_content_editors` | `studyContentEditors/{uid}` | `uid` | `{ uid, name, grantedAt, grantedBy }` |
| `study_admins` | `studyAdmins/{uid}` | `uid` | `{ uid, name, org, code, createdAt }` |
| `study_staff_codes` | `studyStaffCodes/{code}` | `code` | `{ code, role, schoolId, schoolName, name, ownerUid, claimedBy, claimedAt, createdAt }` |
| `study_join_codes` | `studyJoinCodes/{code}` | `code` | `{ code, ownerUid, classId, className, teacherName, profileId, profileName, schoolId, personId, personName, role, schoolName, createdAt }` |
| `study_sk_content` | `studySkContent/{docId}` | `doc_id` | `{ id, kind, ref, deleted(bool), json, title, updatedAt, updatedBy }` |
| `study_sk_drafts` | `studySkDrafts/{docId}` | `doc_id` | `{ id, kind, ref, deleted(bool), json, title, author, authorName, status, updatedAt }` |
| `study_schools` | `studySchools/{sid}` | `school_id` | `{ id, ownerUid, name, createdAt, updatedAt }` |
| `study_people` | `studySchools/{sid}/people/{pid}` | `(school_id, person_id)` | `{ id, schoolId, name, role, status, note, claimedBy, claimedAt, legacyClassId, legacyStaff(bool\|null), createdAt, updatedAt }` |
| `study_people_codes` | `.../people/{pid}/secret/code` | `(school_id, person_id)` | `{ schoolId, personId, code, updatedAt }` |
| `study_people_classes` | `.../people/{pid}/classes/{cid}` | `(school_id, person_id, class_id)` | `{ id, className, role, addedAt }` |
| `study_school_staff` | `studySchools/{sid}/staff/{uid}` | `(school_id, uid)` | `{ id, schoolId, uid, name, code, joinedAt }` |
| `study_classes` | `studyClasses/{cid}` | `class_id` | `{ id, ownerUid, name, teacherName, schoolId, schoolName, orgModel(bool\|null), joinCode, open(bool\|null), createdAt, updatedAt }` |
| `study_class_teachers` | `studyClasses/{cid}/teachers/{pid}` | `(class_id, pid)` | `{ id, classId, personId, name, addedBy, addedAt }` |
| `study_class_enrollments` | `studyClasses/{cid}/enrollments/{pid}` | `(class_id, pid)` | `{ id, classId, personId, name, slotId, addedBy, addedAt }` |
| `study_class_members` | `studyClasses/{cid}/members/{uid}` | `(class_id, uid)` | `{ id, classId, uid, name, code, profileId, joinedAt }` |
| `study_class_profiles` | `studyClasses/{cid}/profiles/{pid}` | `(class_id, profile_id)` | `{ id, classId, name, code, claimedBy, claimedAt, createdAt, updatedAt }` |
| `study_announcements` | `studyClasses/{cid}/announcements/{nid}` | `(class_id, nid)` | `{ id, classId, title, body, pinned(bool), createdAt, updatedAt }` |
| `study_assignments` | `studyClasses/{cid}/assignments/{aid}` | `(class_id, aid)` | `{ id, classId, kind, title, due, published(bool), resultsOpen(bool), noCopy(bool\|null), answerKey, set, test, print, createdAt, updatedAt }` |
| `study_submissions` | `.../assignments/{aid}/submissions/{sid}` | `(class_id, aid, sid)` | `{ id, classId, aid, name, score: { ok, total, pct }, data, submittedAt, updatedAt }` |
| `study_grades` | `.../assignments/{aid}/grades/{sid}` | `(class_id, aid, sid)` | `{ id, classId, aid, ok, total, pct, marks, note, gradedAt }` |

- 時刻はすべて **整数ミリ秒**（4-A と同じ）。真偽は bool で返し（0/1 → true/false）、null 許容の列（`org_model`・`open`・`no_copy`・`legacy_staff`）は null のまま返す。
- `study_assignments` の `set` / `test` / `print` は Firestore の map と同じ形に組み立てて返す: `set = JSON.parse(set_json)`、`test = JSON.parse(test_json)`、`print = print_html == null ? null : { html, exam(bool), minutes, blanks }`。
- `pct`（正答率）は `total ? Math.round(ok / total * 100) : 0`（`study/cloud.js` の `submit`・`saveGrade` と同じ式）。

### 2.2 スキーマ変更: **なし**（と、`study_org_links.school_name` の扱い）

- 26 表の列・索引は Phase 3-B の `schema.sql` のままで足りている（不足列なし・索引追加なし）。`test.mjs` の「表 61・索引 39 ちょうど」もそのまま。
- ただし **`study_org_links` には `school_name` 列が無い**（Firestore の doc には `schoolName` がある。Phase 3-B の ETL で取りこぼし）。この PR では**列を足さず**、`/me/study/orgs` の応答では `study_schools.name` を LEFT JOIN して `schoolName` を返す（学校が消えていれば `""`）。
  - Firestore の `schoolName` は作ったときのスナップショットだったが、正は `study_schools.name` なので差分として許容する（4-B の `noticesSeenAt` 分離と同じ「正を 1 つに」の方針）。
  - `PUT /me/study/orgs/:sid` は `schoolName` を受け取れる（Firestore と同じキー）が、保存はしない（応答は上の JOIN の値）。
  - あとで ETL を取り直すとき・スナップショットが必要になったときは、`ALTER TABLE study_org_links ADD COLUMN school_name TEXT NOT NULL DEFAULT ''` の migration を別に用意する（この PR では流さない）。
- `study_people_codes` は 1 人 1 行（`(school_id, person_id)` が主キー）。

### 2.3 件数・サイズの上限（Firestore ルールの `size()`＝UTF-8 バイト数で検証）

| 対象 | 上限（バイト） | 備考 |
|---|---|---|
| `study_records.progress / days / tests` | 600,000 / 50,000 / 200,000 | 文字列のまま。JSON として正しいかは見ない（アプリが try/catch で読む） |
| `study_records.ctx` | 60（＋ドキュメント ID の形） | |
| 名前・タイトル類（`name`・`title`・`className`・`schoolName`・`teacherName`・`profileName`） | 40 / 80 / 60 / 60 / 40 / 40 | 対象ごとに §4 の表に記載 |
| `purpose`・`note`（teacher_apps） | 500 | |
| `note`（people） | 200 | |
| `note`（grades） | 1,000 | |
| お知らせ `title` / `body` | 80 / 2,000 | |
| 配信 `title` / `answerKey` | 80 / 64 | |
| 配信 `set.words` | 1,000 件 | 配列の長さ |
| 配信 `test.count` / `format` | 1〜100 / `auto`\|`choice`\|`write` | |
| 配信 `print.html` / `minutes` / `blanks` | 1,000,000 / 0〜600 / 0 以上 | `print` があるとき html・exam(bool)・minutes・blanks が必須（スキーマの CHECK と同じ） |
| 提出 `data` / `name` | 200,000 / 40 | `score.ok`・`score.total` は有限の数値 |
| 採点 `marks` | 20,000 | 文字列（JSON）。`note` は 1,000 |
| SK認定コンテンツ `json` / `title` / `ref` | 900,000 / 80 / 40（`^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$`） | `deleted` でないとき `json` は空でない |
| 名簿の一括作成 `names` | 1〜100 名（1 名 1〜40 バイト） | 重複は除く |
| プロファイルの一括作成 `names` | 1〜150 名 | 重複は除く |

- 本文の読み取り上限（`readJson`）: 学習記録 900KB・SK認定コンテンツ／下書き 1,000KB・配信 1,300KB・提出 240KB・その他 2〜64KB。超えたら `413 too-large`、JSON が壊れていたら `400 bad-request`。
- `createdAt`・`updatedAt`・`joinedAt`・`claimedAt`・`addedAt`・`decidedAt`・`submittedAt`・`gradedAt`・`approvedAt`・`grantedAt` など**時刻はすべてサーバ時刻**。クライアントから時刻のキーを送ると `400 invalid-field`（ルールの `request.time` と同じ役割）。
- `updatedBy`（SK認定コンテンツ）・`addedBy`・`grantedBy`・`approvedBy`・`author`（下書き）・`ownerUid` はすべてサーバでトークンの uid を入れる（クライアントからは受け取らない）。

## 3. 認可モデル（最重要）

### 3.1 principal とロールの前提

- 認証は 4-A/4-B と同じ dual verify（新 Auth の ES256 アクセストークンと Firebase の RS256 ID トークン）。**匿名・旧 0F8・unknown・リフレッシュ用・期限切れ・偽造は 401**。
- Firestore ルールの `isAdmin()`（google / github / microsoft / LINE / Kakao / パスキー / SSO）は、`auth.js` の `isAdminProvider(principal.loginProvider)` と同じ。`hub_id`（SK Hub ID のメール＋パスワード）は `isAdmin()` に**含めない**（4-A/4-B と同じ）。
- **`invitedTo('study')`** は「Google ログイン（`login_provider === "google"`）かつメール確認済み」かつ `hub_invites`（メールは小文字）の `products_json` に `"study"` か `"*"` があること（4-A の `inviteOf` と同じ。2026-12-30 Q6: 招待制は当面 Google 限定）。ルール原本の SSO トークンの `google` クレーム経由は、新 Auth の `login_provider: "sso"` では **Google とみなさない**（4-A の `inviteOf` と同じ差分。§7）。
- 判定は `createStudyCtx(env, principal)` にまとめ、リクエストの中でメモ化する（同じ問い合わせを繰り返さない）。

| 判定（Firestore ルールの関数） | 新 API での定義 |
|---|---|
| `isDeveloper()` | `config_developers.uids` に uid があり、ログイン手段が admin 系（`hub_id` は false）＝ 4-A/4-B の `isDeveloper` |
| `hasAccount()` | `isAdmin()` かつ `accounts/{uid}` がある |
| `studyUser()` | `hasAccount()` かつ `invitedTo('study')` |
| `studyConnected()` | `studyUser()` かつ `accounts.services_json.study != null` |
| `isTeacher()` | `isAdmin()` かつ `study_teachers/{uid}` かつ `invitedTo('study')` |
| `isContentEditor()` | `isAdmin()` かつ `study_content_editors/{uid}` かつ `invitedTo('study')` |
| `isStudyAdmin()` | `isAdmin()` かつ `study_admins/{uid}` かつ `invitedTo('study')` |
| `isSchoolOwner(sid)` | `isStudyAdmin()` かつ `study_schools.owner_uid == uid` |
| `isSchoolStaff(sid)` | `isAdmin()` かつ `study_school_staff(sid, uid)` かつ `invitedTo('study')` |
| `myPid(sid, role)` | `study_org_links(uid, sid)` の `teacher_pid` / `student_pid`（無ければ `role` が一致するときだけ `person_id`）。`study/org.js` の `linkPid` と同じ |
| `isOrgMemberAs(sid, pid, role)` | `pid != ''` かつ `study_people(sid, pid)` の `claimed_by == uid`・`role == role`・`status == 'active'` かつ `isAdmin()` かつ `invitedTo('study')` |
| `isOrgMember(sid, role)` | `isOrgMemberAs(sid, myPid(sid, role), role)` |
| `isClassTeacher(cid)` | `class.school_id != ''` かつ `pid = myPid(sid,'teacher') != ''` かつ `study_class_teachers(cid, pid)` がある かつ `isOrgMemberAs(sid, pid, 'teacher')` |
| `isClassEnrolled(cid)` | 同上（`enrollments`・`student`） |
| `isClassLegacyOwner(cid)` | `isTeacher()` かつ `class.owner_uid == uid` かつ（`class.school_id == ''` または `isSchoolStaff(school_id)`） |
| `isClassOwner(cid)` | `isClassTeacher(cid)` または `isClassLegacyOwner(cid)` |
| `isClassSchoolOwner(cid)` | `class.school_id != ''` かつ `isSchoolOwner(class.school_id)` |
| `isClassManager(cid)` | `isClassOwner(cid)` または（`org_model == 1` かつ `isClassSchoolOwner(cid)`） |
| `canSeeClass(cid)` | `isClassOwner(cid)` または `isClassSchoolOwner(cid)` |
| `isClassMember(cid)` | `isClassEnrolled(cid)` または（`isAdmin()` かつ `study_class_members(cid, uid)` かつ `invitedTo('study')`） |
| `ownsSlot(cid, sid)` | ①`isClassEnrolled(cid)` で `pid = myPid(school_id,'student')`、`enrollments(cid,pid).slot_id`（無ければ pid）== `sid`、または ②`isAdmin()` かつ `invitedTo('study')` かつ `members(cid, uid)` があり `(members.profile_id || uid) == sid` |

- `/me/study/*` は Firestore の `isOwner()`（`request.auth.uid == uid && (isAdmin() || isOf8())`）の移植。dual verify が匿名・旧 0F8・unknown を既に拒否するので、**認証済みの本人のトークンなら誰でも自分の行だけ**（4-B の `/me/account` と同じ扱い。`hub_id` の本人も使える）。`/me/study/*` は招待（`invitedTo`）を要求しない（ルールも `isOwner()` だけ）。
- **書き込みでの「まだ誰にも使われていない」条件**（`claimed_by IS NULL` など）は、事前チェックではなく **1 本の SQL の `WHERE ... IS NULL` ＋ 影響行数 0 → 409** で守る（同時に 2 人が同じコードを使っても 1 人しか結びつかない）。

### 3.2 誰が何をできるか（要点）

| データ | 読む | 書く（作る・変える・消す） |
|---|---|---|
| `accounts/{uid}` 配下の Study データ（records・class link・staff link・org link） | 本人だけ（`/me/study/*`） | 本人だけ |
| 指導者の申し込み `study_teacher_apps` | 本人か開発者。一覧は開発者 | 申し込みは本人（`studyUser`。approved のあとは出し直せない）。承認・却下（status・noted・decidedAt）は開発者。消すのは本人か開発者 |
| 承認された指導者 `study_teachers` | 本人か開発者。一覧は開発者 | 開発者の `PUT/DELETE`、または本人が先生のスタッフコードを使う（`redeem`。`studyConnected`・コードが teacher・未使用・`name` がコードと同じ） |
| SK認定コンテンツの編集者 `study_content_editors` | 本人か開発者 | 開発者だけ |
| 総合管理者 `study_admins` | 本人か開発者 | 開発者の `PUT/DELETE`、または本人が総合管理者のスタッフコードを使う（`redeem`） |
| スタッフコード `study_staff_codes` | 照会は `studyUser`（コードを知っている人）。一覧は開発者（全部）か総合管理者（自分が作ったもの） | 作る: `admin` は開発者・`teacher` はその学校の総合管理者（学校付き）。使う: `studyConnected`（未使用のときだけ・1 回だけ）。消す: 開発者か、持ち主の総合管理者 |
| 参加コード `study_join_codes` | 照会は `studyUser` | 作るのは複合操作の中（クラス作成・プロファイル作成/リセット・名簿作成/コード再発行）。消すのは開発者か、作った先生・総合管理者 |
| SK認定コンテンツ `study_sk_content` | `studyUser`（一覧・1 件） | 開発者だけ |
| SK認定コンテンツの申請 `study_sk_drafts` | 開発者（全部）か、本人の申請だけ（`isContentEditor` の自分の分）。他人の申請は 403 | 作成・更新は編集者（自分の申請だけ。1 内容 1 件・status は pending）。消すのは開発者か本人 |
| 学校 `study_schools` | 開発者・その学校の総合管理者・その学校の先生名簿（`isSchoolStaff`）。一覧は開発者（全部）か総合管理者（自分の学校） | 作る: 総合管理者（`ownerUid` は自分）。変える・消す: その学校の総合管理者。消せるのはクラスが残っていないとき（`409 classes-exist`）。名簿・コード・先生名簿も一緒に消す |
| 学校の名簿 `study_people` | 開発者・学校の総合管理者・その学校の org の先生（`isOrgMember(sid,'teacher')`）・本人（`claimed_by == uid`。一覧は `?mine=1`） | 作る・変える・消す: 学校の総合管理者（変えられるのは名前・メモ・停止・結びつけ解除）。結びつけ（`claimed_by`）は本人が専用コードで `POST /study/join`（未使用・停止されていないときだけ）か、総合管理者の `release` で外す。従来の方式からの移行（`legacyClassId`・`legacyStaff` の証拠があるとき）だけ結びつけ済みで作れる |
| 専用コード `study_people_codes` | 学校の総合管理者か開発者 | 総合管理者（作成は名簿の作成・再発行。再発行は未結びつけの人だけ） |
| 名簿のクラス目印 `study_people_classes` | 学校の総合管理者・org の先生・本人 | 在籍・担任の追加/削除と同じ操作の中でだけ（直接の作成・変更の経路は作らない） |
| 学校の先生名簿 `study_school_staff` | 本人・学校の総合管理者・開発者。一覧は総合管理者か開発者 | 作るのは先生のスタッフコードの `redeem`（本人）。名前の変更は総合管理者。消すのは本人か総合管理者 |
| クラス `study_classes` | クラスのメンバー（生徒）・クラスの持ち主（担任・従来の持ち主の先生）・学校の総合管理者・開発者。一覧は先生（自分のクラス）か総合管理者（`?schoolId=` の学校のクラス） | 作る: ①従来 = `isTeacher()` かつ `isSchoolStaff(schoolId)`。②組織モデル = 学校の総合管理者、またはその学校の org の先生（自分の `teachers` と名簿の `classes` も同じ batch で作る）。変える: 従来は持ち主の先生、組織モデルは `isClassManager`。`orgModel` の切り替えは学校の総合管理者だけ。消す: 従来は持ち主の先生、組織モデルは `isClassManager`（配下も一緒に消す） |
| 担任 `study_class_teachers`・在籍 `study_class_enrollments` | クラスを見られる人（`canSeeClass`）＋メンバー（担任の get/list は `canSeeClass \|\| isClassMember`） | 追加・削除は `isClassManager`。名簿（`people`）の生徒・先生で、停止していない人だけ。在籍の `slotId` はクラスのプロファイルの中で同じ `claimed_by` のものに限る |
| 生徒（従来）`study_class_members` | 本人（`uid == 自分`）かクラスを見られる人 | 作るのは `POST /study/join`（専用コード・クラスが `open`・プロファイルが未使用のときだけ）。消すのは本人かクラスの持ち主（クラスから抜ける一連の操作は `DELETE /me/study/classes/:cid`） |
| 生徒プロファイル `study_class_profiles` | クラスを見られる人・本人（`claimed_by == uid`） | 作る・名前を変える・リセット・消すのはクラスの持ち主（＋作成は先生）。本人はコードで結びつく（`/study/join`）・抜ける（`DELETE /me/study/classes/:cid`） |
| お知らせ `study_announcements` | メンバー・クラスを見られる人 | 作る・変えるのはクラスの持ち主、消すのは `isClassManager` |
| 配信 `study_assignments` | クラスを見られる人は全部、生徒（メンバー）は `published` のものだけ | 作る・変えるはクラスの持ち主（`kind` は変えられない）。消すのは `isClassManager`（提出・採点も一緒に） |
| 提出 `study_submissions` | 自分のスロット（`ownsSlot`）かクラスを見られる人。一覧はクラスを見られる人 | 作るのは `ownsSlot` かつ配信が published。送り直し（PATCH）は `words` のときだけ・`submittedAt` は変えない。消すのは `isClassManager` |
| 採点 `study_grades` | 自分のスロット かつ `resultsOpen` のとき、またはクラスを見られる人。一覧はクラスを見られる人 | 書く（PUT）のはクラスの持ち主。消すのは `isClassManager` |

## 4. エンドポイント一覧（52 本のパス・重複を許さない）

すべて `Authorization: Bearer`（dual verify）。エラー本文は `{ "error": "<code>" }`、`Content-Type: application/json; charset=utf-8`、`Cache-Control: no-store`。DB バインディングなしは `503 not-configured`。許可外メソッドは `405 { error: "method" }`（`Allow` ヘッダー付き）。パラメータは URL デコードし、形が違えば各ハンドラで `400 invalid-*`。
「招待 403」は `403 not-invited`（Google 招待でない）／`403 no-account`（招待はあるがアカウント未作成）／`403 not-connected`（Study 未接続）／`403 forbidden`（その他）。

### 4.1 本人のデータ（トークンの uid の行だけ。招待不要）

| メソッド・パス | する こと・本文 | 成功 | 主なエラー |
|---|---|---|---|
| `GET /me/study/classes` | 参加しているクラスの目印（`joined_at DESC`） | `200 { classes }` | 401・503 |
| `GET /me/study/classes/:cid` | 1 件 | `200 { class \| null }` | 400 invalid-class-id |
| `PUT /me/study/classes/:cid` | `{ name, teacherName?, profileId?, profileName? }`（他のキーは 400）。`joined_at` は作成時サーバ時刻（更新で保持） | `201`/`200 { class }` | 400 invalid-field / invalid-name / invalid-teacher-name / invalid-profile-id / invalid-profile-name・413・429 |
| `DELETE /me/study/classes/:cid` | クラスから抜ける（**3 つを 1 batch**: 自分のプロファイルがあれば `claimed_by=NULL`・`members/{uid}` 削除・目印削除） | `200 { ok: true }` | 404 not-found・429 |
| `GET /me/study/staff` | 先生として入っている学校の目印（`joined_at DESC`） | `200 { staff }` | |
| `GET /me/study/staff/:sid` | 1 件 | `200 { staff \| null }` | |
| `PUT /me/study/staff/:sid` | `{ schoolName }`（0〜60 バイト） | `201`/`200 { staff }` | 400 invalid-field / invalid-school-name・429 |
| `DELETE /me/study/staff/:sid` | 目印を消す | `200 { ok: true }` | 404・429 |
| `GET /me/study/orgs` | 入っている学校（`study_schools.name` を JOIN して `schoolName`。`joined_at DESC`） | `200 { orgs }` | |
| `GET /me/study/orgs/:sid` | 1 件 | `200 { org \| null }` | |
| `PUT /me/study/orgs/:sid` | `{ personId, role, schoolName?, teacherPid?, studentPid?, code? }`（`role` は student/teacher、`code` は `^[A-Z0-9]{6}$`） | `201`/`200 { org }` | 400 invalid-*・429 |
| `DELETE /me/study/orgs/:sid` | 学校から抜ける（名簿の本人の `claimed_by` を外す＋目印削除を 1 batch） | `200 { ok: true }` | 404・429 |
| `GET /me/study/records/:ctx` | 学習記録（`progress`・`days`・`tests` は文字列のまま） | `200 { record \| null }` | 400 invalid-ctx |
| `PUT /me/study/records/:ctx` | `{ progress, days, tests }`（600,000 / 50,000 / 200,000 バイト） | `201`/`200 { record }` | 400 invalid-field / invalid-progress / invalid-days / invalid-tests・413・429 |
| `DELETE /me/study/records/:ctx` | 消す | `200 { ok: true }` | 404・429 |

### 4.2 参加・コード

| メソッド・パス | 誰が | する こと | 成功 | 主なエラー |
|---|---|---|---|---|
| `POST /study/join` | `studyConnected` | `{ code }`（NFKC・大文字化して正規化）。**クラスの専用コード**なら プロファイルの結びつけ＋`members/{uid}`＋`accounts.studyClasses` の目印を 1 batch。**学校の名簿のコード**なら 名簿の `claimed_by`＋`studyOrgs` の目印（同じ学校の別役割の `teacher_pid`/`student_pid` は残す）を 1 batch | `200 { ok: true, kind: "class", classId, profileId, profileName }` / `200 { ok: true, kind: "org", schoolId, personId, role }` | 400 invalid-code / bad-code・403 not-invited / no-account / not-connected / closed / suspended・404 not-found・409 claimed / already-member・429 |
| `POST /study/staff-codes/:code/redeem` | `studyConnected` | 先生・総合管理者のコードを使う。claim（`WHERE claimed_by IS NULL`）＋作る（admin: `study_admins` ／ teacher: `study_teachers` が無ければ＋`study_school_staff`＋`accounts.studyStaff` の目印）を 1 batch。条件つき INSERT で「claim できたときだけ作る」 | `200 { ok: true, role: "admin", admin }` / `200 { ok: true, role: "teacher", schoolId, schoolName }` | 400 invalid-code・403 not-invited / no-account / not-connected・404・409 claimed / already-exists・429 |
| `GET /study/staff-codes/:code` | `studyUser` | スタッフコードの照会（`{ staffCode \| null }`） | `200` | 400 invalid-code・403・429（`study-code:<uid>`） |
| `GET /study/join-codes/:code` | `studyUser` | 参加コードの照会（`{ joinCode \| null }`） | `200` | 400・403・429（`study-code:<uid>`） |
| `DELETE /study/join-codes/:code` | 開発者・作った先生・作った総合管理者 | 参加コードを消す | `200 { ok: true }` | 403・404 |

### 4.3 指導者・編集者・総合管理者

| メソッド・パス | 誰が | 本文 | 成功 | 主なエラー |
|---|---|---|---|---|
| `GET /study/teacher-apps` | 開発者 | 一覧（`created_at DESC`） | `200 { apps }` | 403 not-developer |
| `GET /study/teacher-apps/:uid` | 本人か開発者 | | `200 { app \| null }` | 400 invalid-uid・403 |
| `PUT /study/teacher-apps/:uid` | 本人（`studyUser`） | `{ name, org?, purpose? }`（1〜40 / 0〜80 / 0〜500 バイト）。status=pending・createdAt=今（既存の approved は 409） | `201`/`200 { app }` | 403 not-invited/no-account・409 already-approved・400 invalid-* |
| `PATCH /study/teacher-apps/:uid` | 開発者 | `{ status: pending\|approved\|rejected, note? }`。decidedAt=今 | `200 { app }` | 400 invalid-status / invalid-note・404 |
| `DELETE /study/teacher-apps/:uid` | 本人か開発者 | | `200 { ok: true }` | 404 |
| `GET /study/teachers`・`GET /study/teachers/:uid` | 一覧は開発者／1 件は本人か開発者 | | `200 { teachers }` / `{ teacher \| null }` | 403 |
| `PUT /study/teachers/:uid` | 開発者 | `{ name, org? }`。approvedAt=今・approvedBy=uid・code=NULL | `201`/`200 { teacher }` | 400 invalid-name / invalid-org |
| `DELETE /study/teachers/:uid` | 開発者 | | `200` | 404 |
| `GET /study/content-editors`・`/:uid` | 一覧は開発者／1 件は本人か開発者 | | `200 { editors }` / `{ editor \| null }` | 403 |
| `PUT /study/content-editors/:uid` | 開発者 | `{ name }`（1〜40）。grantedAt=今・grantedBy=uid | `201`/`200 { editor }` | 400 invalid-name |
| `DELETE /study/content-editors/:uid` | 開発者 | | `200` | 404 |
| `GET /study/admins`・`/:uid` | 一覧は開発者／1 件は本人か開発者 | | `200 { admins }` / `{ admin \| null }` | 403 |
| `PUT /study/admins/:uid` | 開発者 | `{ name, org? }`。createdAt=今・code=NULL | `201`/`200 { admin }` | 400 |
| `DELETE /study/admins/:uid` | 開発者 | | `200` | 404 |
| `GET /study/staff-codes?schoolId=` | 開発者（全部）か総合管理者（自分が作ったもの） | 一覧（`created_at ASC`） | `200 { staffCodes }` | 403・400 invalid-school-id |
| `POST /study/staff-codes` | `admin` は開発者／`teacher` はその学校の総合管理者 | `{ role: "admin"\|"teacher", name, schoolId?, schoolName? }`。6 けたコードはサーバで一意に生成 | `201 { staffCode }` | 400 invalid-role / invalid-name / invalid-school-id / invalid-school-name・403 not-developer / forbidden |
| `DELETE /study/staff-codes/:code` | 開発者か、持ち主の総合管理者 | | `200 { ok: true }` | 403・404 |

### 4.4 SK認定コンテンツ

| メソッド・パス | 誰が | 本文 | 成功 | 主なエラー |
|---|---|---|---|---|
| `GET /study/sk-content`・`/:docId` | `studyUser`（`docId = (set\|course)__ref`） | | `200 { contents }` / `{ content \| null }` | 400 invalid-doc-id・403 not-invited/no-account |
| `PUT /study/sk-content/:docId` | 開発者 | `{ kind, ref, deleted, json, title }`（docId と一致・json ≤900,000 バイト・deleted でないとき json は空でない） | `201`/`200 { content }` | 400 invalid-*・403 not-developer |
| `DELETE /study/sk-content/:docId` | 開発者 | | `200` | 404 |
| `GET /study/sk-drafts` | 開発者（全部）か編集者（自分の分） | | `200 { drafts }` | 403 |
| `GET /study/sk-drafts/:docId` | 開発者か、自分の申請の編集者 | | `200 { draft \| null }` | 403 |
| `PUT /study/sk-drafts/:docId` | 編集者（`isContentEditor`。自分の申請だけ） | `{ kind, ref, deleted, json, title, authorName? }`。author=uid・status=pending・updatedAt=今 | `201`/`200 { draft }` | 403（他人の申請）・400 invalid-* |
| `DELETE /study/sk-drafts/:docId` | 開発者か、自分の申請の編集者 | | `200` | 403・404 |

### 4.5 学校（組織モデル）・名簿

| メソッド・パス | 誰が | 本文 | 成功 | 主なエラー |
|---|---|---|---|---|
| `GET /study/schools` | 開発者（全部）か総合管理者（自分の学校） | 一覧（`created_at ASC`） | `200 { schools }` | 403 |
| `POST /study/schools` | 総合管理者 | `{ name }`（1〜60）。id は 20 桁 hex | `201 { school }` | 403・400 invalid-name |
| `GET /study/schools/:sid` | 開発者・学校の総合管理者・学校の先生名簿 | | `200 { school }` | 403・404 |
| `PATCH /study/schools/:sid` | 学校の総合管理者 | `{ name }` | `200 { school }` | 403・404・400 |
| `DELETE /study/schools/:sid` | 学校の総合管理者 | クラスが残っていれば `409 classes-exist`。名簿・専用コード・参加コード（自分の作った分）・先生名簿・スタッフコード（自分の作った分）も一緒に消す | `200 { ok: true }` | 403・404・409 |
| `GET /study/schools/:sid/people?role=&mine=1` | 開発者・学校の総合管理者・org の先生（`mine=1` は `isAdmin` なら誰でも自分の分） | 名簿（`name ASC`） | `200 { people }` | 403・400 invalid-role |
| `POST /study/schools/:sid/people` | 学校の総合管理者 | 一括 `{ role, names: [1〜100] }`（人ごとに名簿＋専用コード＋参加コード）/ 1 人 `{ name, role, personId?, claimedBy?, legacyClassId?, legacyStaff? }`（`claimedBy` は移行の証拠があるときだけ） | `201 { people: [{ id, name, code, role }] }` ／ `201 { person, code }` | 403・400 invalid-*・403 legacy-proof・409 conflict |
| `GET /study/schools/:sid/people/:pid` | 開発者・学校の総合管理者・org の先生・本人 | | `200 { person }` | 403・404 |
| `PATCH /study/schools/:sid/people/:pid` | 学校の総合管理者 | `{ name?, note?, status?, release? }`。`release: true` は結びつけ解除＋コード再発行。未結びつけの人の名前変更もコード再発行 | `200 { person, code? }` | 403・404・400 |
| `DELETE /study/schools/:sid/people/:pid` | 学校の総合管理者 | 名簿・専用コード・参加コード・org クラスの在籍/担任も外す（担当だったクラスの `teacherName` を合わせる） | `200 { ok: true }` | 403・404 |
| `GET /study/schools/:sid/people/:pid/code` | 学校の総合管理者・開発者 | 専用コード | `200 { code \| null }` | 403 |
| `POST /study/schools/:sid/people/:pid/code` | 学校の総合管理者 | `{ name? }`。未結びつけの人だけ再発行（古い参加コードは消す） | `200 { code, person }` | 403・404・409 claimed |
| `GET /study/schools/:sid/people/:pid/classes` | 学校の総合管理者・org の先生・本人 | 入っているクラス | `200 { classes }` | 403・404 |
| `GET /study/schools/:sid/staff` | 学校の総合管理者・開発者 | 先生名簿（`name ASC`） | `200 { staff }` | 403 |
| `GET /study/schools/:sid/staff/:uid` | 本人・学校の総合管理者・開発者 | | `200 { staff }` | 403・404 |
| `PATCH /study/schools/:sid/staff/:uid` | 学校の総合管理者 | `{ name }`（名前だけ） | `200 { staff }` | 403・404・400 |
| `DELETE /study/schools/:sid/staff/:uid` | 本人か学校の総合管理者 | | `200 { ok: true }` | 403・404 |

### 4.6 クラスと配信

| メソッド・パス | 誰が | 本文 | 成功 | 主なエラー |
|---|---|---|---|---|
| `GET /study/classes` | 先生（自分のクラス）／`?schoolId=` で総合管理者（自分の学校のクラス） | `created_at DESC` | `200 { classes }` | 403・400 invalid-school-id |
| `POST /study/classes` | 従来: `isTeacher` かつ `isSchoolStaff(schoolId)`／組織モデル: 学校の総合管理者か org の先生 | `{ name, teacherName?, schoolId, orgModel? }`。従来は 6 けた参加コードを生成（`open=1`）。組織モデルは `orgModel=1`・担任（org の先生のとき自分）と名簿の classes を同じ batch | `201 { class }` | 403・404（学校なし）・400 invalid-* |
| `GET /study/classes/:cid` | メンバー・持ち主・学校の総合管理者・開発者 | | `200 { class }` | 403・404 |
| `PATCH /study/classes/:cid` | 従来: 持ち主の先生／組織モデル: `isClassManager`／`orgModel` を含む本文は学校の総合管理者 | 従来 `{ name?, teacherName?, open? }`／組織 `{ name?, teacherName?, open?, schoolName? }`／切り替え `{ orgModel, open?, schoolName? }`（このキーだけ） | `200 { class }` | 403・404・400 |
| `DELETE /study/classes/:cid` | 従来: 持ち主の先生／組織モデル: `isClassManager` | 配信（提出・採点）・お知らせ・メンバー・プロファイル・参加コード・担任・在籍・名簿の classes も一緒に消す | `200 { ok: true }` | 403・404 |
| `POST /study/classes/:cid/join-code` | 従来クラスの持ち主 | 参加コードを再発行（古いコードは消す） | `200 { joinCode }` | 400 org-class・403・404 |
| `GET /study/classes/:cid/members` | `canSeeClass` | | `200 { members }` | 403・404 |
| `GET /study/classes/:cid/members/:uid` | 本人か `canSeeClass` | | `200 { member \| null }` | 403・404 |
| `DELETE /study/classes/:cid/members/:uid` | 本人かクラスの持ち主 | メンバーだけ外す（抜ける一連の操作は `DELETE /me/study/classes/:cid`） | `200` | 403・404 |
| `GET /study/classes/:cid/profiles` | `canSeeClass` | `created_at ASC, name ASC` | `200 { profiles }` | 403・404 |
| `GET /study/classes/:cid/profiles/:pid` | `canSeeClass` か本人（`claimed_by == uid`） | | `200 { profile }` | 403・404 |
| `POST /study/classes/:cid/profiles` | クラスの持ち主（かつ `isTeacher`） | `{ names: [1〜150] }` か `{ name }`。プロファイル＋参加コードを作る | `201 { profiles: [{ id, name, code }] }` | 403・404・400 conflict |
| `PATCH /study/classes/:cid/profiles/:pid` | クラスの持ち主 | `{ name }`。未結びつけならコードも作り直す（結びつけ済みは名前だけ） | `200 { profile, code? }` | 403・404・400 |
| `POST /study/classes/:cid/profiles/:pid/reset` | クラスの持ち主 | `{ release?, name? }`。コード再発行。`release` なら結びつけ解除＋メンバー削除 | `200 { profile, code }` | 403・404・400 |
| `DELETE /study/classes/:cid/profiles/:pid` | クラスの持ち主 | メンバー（結びつけ済み）・参加コード・プロファイルを消す | `200` | 403・404 |
| `GET /study/classes/:cid/teachers` | `canSeeClass` かメンバー | | `200 { teachers }` | 403・404 |
| `POST /study/classes/:cid/teachers` | `isClassManager` | `{ personId }` か `{ personIds: [1〜100] }`。名簿の先生（停止していない）だけ。名簿の classes も同じ batch。`teacherName` を担任名の「・」つなぎに合わせる | `201 { teachers }` | 403・404・400 invalid-person*・409 already-exists |
| `DELETE /study/classes/:cid/teachers/:pid` | `isClassManager` | 担任と名簿の classes を消す。`teacherName` を合わせる | `200` | 403・404 |
| `GET /study/classes/:cid/enrollments` | `canSeeClass` | | `200 { enrollments }` | 403・404 |
| `POST /study/classes/:cid/enrollments` | `isClassManager` | `{ personId }` か `{ personIds: [1〜100] }` ＋ `slots?: { pid: slotId }`。名簿の生徒（停止していない）だけ。`slotId` は同じ `claimed_by` のプロファイルのものだけ | `201 { enrollments }` | 403・404・400 invalid-person / invalid-slot・409 |
| `DELETE /study/classes/:cid/enrollments/:pid` | `isClassManager` | 在籍と名簿の classes を消す | `200` | 403・404 |
| `GET /study/classes/:cid/announcements` | メンバーか `canSeeClass` | `pinned DESC, created_at DESC` | `200 { announcements }` | 403・404 |
| `GET /study/classes/:cid/announcements/:nid` | 同上 | | `200 { announcement }` | 403・404 |
| `POST /study/classes/:cid/announcements` | クラスの持ち主 | `{ title, body?, pinned? }`（1〜80 / 0〜2000 / bool） | `201` | 403・404・400 |
| `PATCH /study/classes/:cid/announcements/:nid` | クラスの持ち主 | `{ title?, body?, pinned? }`（省略は既存のまま） | `200` | 403・404・400 |
| `DELETE /study/classes/:cid/announcements/:nid` | `isClassManager` | | `200` | 403・404 |
| `GET /study/classes/:cid/assignments` | メンバーは `published` だけ／`canSeeClass` は全部 | `created_at DESC` | `200 { assignments }` | 403・404 |
| `GET /study/classes/:cid/assignments/:aid` | 同上（メンバーは `published` のみ） | | `200 { assignment }` | 403・404 |
| `POST /study/classes/:cid/assignments` | クラスの持ち主 | §2.3 の上限のとおり（`kind` words/wordtest/print・`set`/`test`/`print` の形） | `201` | 403・404・400 invalid-* |
| `PATCH /study/classes/:cid/assignments/:aid` | クラスの持ち主 | 同上（`kind` の変更は `400 kind-immutable`。`createdAt` は保持） | `200` | 403・404・400 |
| `DELETE /study/classes/:cid/assignments/:aid` | `isClassManager` | 提出・採点も消す | `200` | 403・404 |
| `GET /study/classes/:cid/assignments/:aid/submissions` | `canSeeClass` | | `200 { submissions }` | 403・404 |
| `GET /study/classes/:cid/assignments/:aid/submissions/:sid` | `ownsSlot` か `canSeeClass` | 無ければ `{ submission: null }` | `200 { submission \| null }` | 403・404 |
| `POST /study/classes/:cid/assignments/:aid/submissions/:sid` | `ownsSlot` かつ配信が published | `{ name, score: { ok, total, pct? }, data }`。`pct` はサーバで計算（`score` の `pct` を送っても上書き） | `201` | 403 not-published / forbidden・409 already-exists・400 |
| `PATCH /study/classes/:cid/assignments/:aid/submissions/:sid` | `ownsSlot` かつ配信が `words` | 同上。`submittedAt` は変えない | `200` | 403 not-words・404・400 |
| `DELETE /study/classes/:cid/assignments/:aid/submissions/:sid` | `isClassManager` | | `200` | 403・404 |
| `GET /study/classes/:cid/assignments/:aid/grades` | `canSeeClass` | | `200 { grades }` | 403・404 |
| `GET /study/classes/:cid/assignments/:aid/grades/:sid` | `canSeeClass`、または `ownsSlot` かつ `resultsOpen` | 無ければ `{ grade: null }` | `200 { grade \| null }` | 403・404 |
| `PUT /study/classes/:cid/assignments/:aid/grades/:sid` | クラスの持ち主 | `{ ok, total, marks, note? }`（marks は文字列・20,000 バイト） | `201`/`200 { grade }` | 403・404・400 |
| `DELETE /study/classes/:cid/assignments/:aid/grades/:sid` | `isClassManager` | | `200` | 403・404 |

## 5. トランザクション・CAS・同時更新

- **複数行が変わる操作は D1 の `batch`（1 トランザクション）**:
  - クラス参加（プロファイルの claim・`members`・`study_class_links`）
  - 学校の名簿参加（`study_people.claimed_by`・`study_org_links`）
  - スタッフコード利用（claim・`study_admins` または `study_teachers`＋`study_school_staff`＋`study_staff_links`）
  - クラス作成（クラス＋参加コード／クラス＋担任＋名簿 classes）、参加コード再発行（クラス＋参加コード＋古いコード削除）
  - プロファイル作成（プロファイル＋参加コード）、リセット（プロファイル＋参加コード＋古いコード削除＋メンバー削除）、削除
  - 名簿の一括作成（名簿＋専用コード＋参加コード）、名前変更/コード再発行、削除（クラスの在籍/担任＋名簿 classes＋専用コード＋参加コード＋名簿）
  - 在籍・担任の追加/削除（クラス＋名簿 classes）、クラス削除（配下すべて）、学校の削除（名簿・コード・先生名簿）
  - 自分の退会（`DELETE /me/study/classes/:cid`・`DELETE /me/study/orgs/:sid`）
- **CAS（`WHERE ... IS NULL`）**: 同じ専用コード・スタッフコードを 2 人が同時に使っても、`UPDATE ... WHERE claimed_by IS NULL` の影響行数が 1 の人だけ 1。2 人目は 0 行 → `409 claimed`。続く INSERT は `WHERE EXISTS (SELECT 1 ... WHERE claimed_by = ?)` の**条件つき INSERT**にしてあるので、CAS に負けたリクエストは他の行も一切作らない（Firestore の `getAfter(...)` 同梱検証の代わり）。
- クラス参加の `members` は `NOT EXISTS (SELECT 1 FROM study_class_members ...)` を条件に入れ、すでにメンバーのときは 409。
- **JSON 列や複数項目の読み書きは無い**（4-B の `accounts.profile_json` のような read-modify-write は Study には無い）。更新は 1 文の `UPDATE ... SET`（対象の行だけ）。`updated_at` などはサーバ時刻。
- 一意性: 6 けたコード（`study_join_codes`・`study_staff_codes`）と 20 桁 hex の ID（class・person・assignment・announcement など）は、生成時に表を引いて重複しないものを選び、INSERT 時の UNIQUE 制約違反（同時生成のレース）は 409 `conflict` に倒す（コードの作成は最大 5 回まで作り直す）。

## 6. エラーコード一覧（主なもの）

| コード | 意味・出るところ |
|---|---|
| `401 no-token` / `401 invalid-token` | Bearer なし／トークン不正（匿名・refresh・期限切れ・偽造を含む） |
| `403 not-developer` | 開発者でない（`/study/teacher-apps` 一覧・`teachers`・`content-editors`・`admins`・`sk-content` の書き込み など） |
| `403 not-invited` / `no-account` / `not-connected` | `studyUser()`・`studyConnected()` が満たされない（参加・コード利用・名簿照会など） |
| `403 forbidden` | 上記以外の認可不足（他人の行・クラス外・持ち主でない など） |
| `403 closed` / `suspended` / `legacy-proof` | 教室が参加を閉じている／名簿の人が停止中／移行の証拠が無い結びつけ済み作成 |
| `403 not-published` / `not-words` | 下書き配信への提出／`words` 以外の提出の送り直し |
| `404 not-found` | 対象が無い（学校・人・クラス・コード・お知らせ・配信 など） |
| `409 already-exists` / `claimed` / `already-member` / `already-approved` / `classes-exist` / `conflict` | 重複・使用済みコード・参加済み・承認済みの申し込み・クラスが残る学校の削除・同時生成の衝突 |
| `400 invalid-<項目名>` | `invalid-field`・`invalid-uid`・`invalid-code`・`invalid-name`・`invalid-title`・`invalid-body`・`invalid-set`・`invalid-test`・`invalid-print`・`invalid-score`・`invalid-data`・`invalid-marks`・`invalid-json`・`invalid-doc-id`・`invalid-ctx`・`invalid-role`・`invalid-person`・`invalid-slot` など（§2.3・§4 の表） |
| `400 bad-request` | JSON が壊れている |
| `405 method` | メソッド違い（`Allow` ヘッダー付き） |
| `413 too-large` | 本文が上限超え |
| `429 rate-limited` | `RATE_LIMIT` 超過（何も書かない） |
| `503 not-configured` | `env.DB` なし |

## 7. Firestore ルールとの差分・注意点（正直に）

1. **招待の判定は Google ログインに限る**（4-A の `inviteOf` と同じ。2026-12-30 Q6）。ルール原本は SSO の写しのトークンで `google`・`email_verified` クレームが載っていれば `invitedTo` を通していたが、新 API の `invited()` は `login_provider === "google"` だけを見る。SSO 経由の Study 利用は 403 `not-invited` になる（フロント差し替え時は「Google でログインし直す」案内が要る。`study/cloud.js` の `reloginUrl` と同じ考え）。
2. **`study_org_links.school_name` は保存しない**（§2.2）。応答は `study_schools.name` から。学校が消えていると `""`。Firestore のスナップショット値とは、学校名を変えた後に古い表示が残るか新しい名前になるかだけが違う。
3. **`/me/study/*` と `/study/join` などの `isOwner` 相当は、認証済みなら `hub_id` も使える**（4-B の `/me/account` と同じ）。ルール原本の `isOwner()` は `isAdmin() || isOf8()` なので、`hub_id` の本人が自分の `studyRecords` 等を書けるのは新 API の差分（厳しくなる方向ではない）。Study の機能（参加・コード・クラス）は `studyUser()` に `isAdmin()` が入るので `hub_id` では使えない（原本どおり）。
4. **コードの削除は「同じ学校・同じ人のコードなら総合管理者は消せる」**に広げた。ルール原本の `studyJoinCodes` の delete は `ownerUid == 自分` だけだったが、別の総合管理者が作った古いコードを残すと、専用コードを作り直したあとも古いコードが使えてしまう。学校の総合管理者として「その学校のその人のコード」に限って消す。
5. **クラス・学校の削除のカスケード**は、ルール原本ではクライアントが何回も分けて消していたものを 1 回の API にまとめた。消す対象は原本のフロント（`cloud.deleteClass`・`org.deleteOrgClass`・`cloud.deleteSchool`・`org.deletePerson`）と同じ範囲＋α（学校の削除では名簿 `people` と専用コード・参加コードも残さない。原本の `deleteSchool` は `people` を残していた）。クラス削除では `study_join_codes` を `class_id` で消す。
6. **クラス作成（組織モデル）の先生**は、`isClassManager` 等の判定を原本の `getAfter` の代わりに、作成のあとの行を同じ batch で入れている（`teachers` と名簿の `classes`）。原本の `isNewClassFirstTeacher` の分岐は「クラスがまだ無いとき」の話なので、API では `POST /study/classes` の中で同じ条件（org の先生が `myPid(sid,'teacher')` の person で active なこと）を確かめている。
7. **学校の先生（`study_school_staff`）の一覧**は総合管理者と開発者だけ（原本どおり）。**org の先生（`isOrgMember(sid,'teacher')`）**は名簿 `people` を読める（原本どおり）が、先生名簿 `staff` は読めない。
8. **時刻**はクライアントから受け取らない（原本の `request.time`）。たとえば `study_teacher_apps` の出し直しは `createdAt` もサーバ時刻に更新（原本の `setDoc` ＋ `serverTimestamp()` と同じ）。
9. **`study_submissions` の `score.pct`** はサーバで計算する（クライアントの `pct` は使わない）。原本のルールは `pct` が数値であることだけを見ていた。同じ式なので結果は同じ。
10. **`study_records` の `ctx` の上限は 60 バイト**（ルール `ctx.size() <= 60`）。スキーマの CHECK は 80 文字なので、API のほうが厳しい（ルールに合わせた）。
11. **`study_assignments` の `print.blanks`** は原本 `blanks is int` だけだったが、スキーマの CHECK が `>= 0` なので 0 以上にした。
12. **`study_people.claimed_by` の本人解除**（`DELETE /me/study/orgs/:sid`）は `study/org.js` の `leaveOrg` と同じく `personId` の人の `claimed_by` だけを外す（同じ学校で先生と生徒の両方の目印がある場合、もう一方の `person_id` は触らない）。
13. **`study_class_profiles` の名前変更（未結びつけ）はコードも作り直す**（`study/cloud.js` の `renameProfile` → `resetProfile` と同じ挙動。コードに名前が入る仕様のため）。
14. **提出の `POST` は `sid`（スロット = プロファイル ID か UID）をパスに含める**（`/submissions/:sid`）。原本は `setDoc(doc(..., sid))` でクライアントが doc ID を決めていたので、同じ位置に sid を置いた。`POST .../submissions/:sid` は初回、`PATCH` は `words` の送り直し。
15. **レート制限**は原本のルールには無い追加。6 けたコードの総当たり対策で、照会・参加・利用・書き込みを uid ごとに分けた。

## 8. 後続の段取り（この PR では変更しない）

- **フロントの差し替え（Step 12 の最終スイッチ）**: `study/cloud.js`（120 箇所）・`study/org.js`（55）・`study/org-migrate.js`（21）・`study/teach*.js`・`admin/teachers/teachers.js`・`admin/editors/editors.js` を、この API を呼ぶ薄いクライアントに置き換える。Firestore の Timestamp ↔ ms、`withId` 相当（view の `id`）、エラーコード → 画面の文言（`study/cloud.js` の `explain`）の対応表を作る。
- **CSP / Service Worker**: `connect-src` に `https://data.sk-hub.jp` を足すのは Step 12 の R-10・R-11 と同時（4-B と同じ）。
- **アカウントのエクスポート・`DELETE /me/account` のサブ削除**: フロント差し替え時に、クライアントが `/me/study/*` の各 API を集める／順に消す（4-B §7.2 のまま）。
- **内部 API（Worker 間）**: Study の内部経路は今回作っていない（必要になる Worker は無い）。
- **ETL の再取り込み**: `study_org_links.school_name` を保存したくなったら migration を別 PR で（§2.2）。

## 9. テスト・検証の結果（2026-12-30、Node 22.12.0 `--experimental-sqlite`）

| 実行 | 結果 |
|---|---|
| `node --experimental-sqlite _workers/hub-data/study.test.mjs`（新規） | **ALL PASSED (568 checks)** |
| `node --experimental-sqlite _workers/hub-data/worker.test.mjs`（4-A＋4-B、変更なし） | ALL PASSED (576 checks) |
| `node --experimental-sqlite _workers/hub-data/test.mjs`（スキーマ、変更なし） | ALL PASSED (172 checks) |
| `node --experimental-sqlite _workers/hub-data/scripts/etl.test.mjs`（ETL、変更なし） | ALL PASSED (225 checks) |
| `node _workers/security-headers.test.mjs`（変更なし） | all tests passed |
| `env -u CLOUDFLARE_API_TOKEN wrangler deploy --dry-run`（`_workers/hub-data`、wrangler 4.172.1） | 成功（Total Upload 256.83 KiB / gzip 36.87 KiB。bindings: `CONFIG` KV・`DB` D1・`RATE_LIMIT`・vars 3。4-B は 71.03 KiB / gzip 14.17 KiB） |

- `worker.test.mjs` の 4-B 節にある「owner sees new notices unread」は、**2 件のお知らせを同じミリ秒に作ると並び順が `notice_id` の順になる**ため、実行タイミングによってまれに落ちることがあった（この PR とは無関係な既存の不安定さ）。回帰確認を安定させるため、テストの n1 と n2 の間に 3ms の待ちを入れた（**テストだけの変更。4-B のコード・アサーションは同じ**）。
- `study.test.mjs` が見ているもの: 認証（全経路のトークンなし 401・リフレッシュ 401・期限切れ・匿名 Firebase・偽造 Firebase）／`/me/study/*` の正常系と 400・413・404・429／開発者管理（admins・teachers・content-editors・teacher-apps の 403・404・409・400）／SK認定コンテンツと申請／スタッフコードの発行・照会・利用（admin・teacher・claim・already-exists）／学校・名簿・専用コード再発行・release・停止・削除／クラス（組織モデル・従来）の作成・一覧・更新・参加コード再発行・プロファイル・参加・退会・クローズ／担任・在籍（slot 検証）／お知らせ／配信（words・wordtest・print の形と 18 種の 400）・提出・送り直し・採点・結果公開・削除のカスケード／orgModel 切り替え／学校削除／CORS・セキュリティヘッダー／レート制限（4 種のキー）／Firebase トークンでの dual verify。
- テストデータはすべて架空（`t-uid-1`・`s1@example.com`・「担任A」など）。実在の個人情報・秘密値は使っていない。

## 10. SK に確認してほしい判断点

| # | 論点 | いまの実装（案） | 確認したいこと |
|---:|---|---|---|
| 1 | `study_org_links.school_name` | **スキーマは変えず**、`/me/study/orgs` の応答は `study_schools.name` を JOIN。`PUT` で `schoolName` を受け取るが保存しない | これでよいか（学校名のスナップショットを残したければ `ALTER TABLE` の migration を別 PR で）。推奨: スキーマ変更なし。 |
| 2 | 招待の判定（SSO の写し） | `invitedTo('study')` は **Google ログイン（`login_provider === "google"`）＋メール確認済み** のみ（4-A と同じ） | SSO 経由（`account.sk-hub.jp` の写し）で Study を使う人をどう扱うか。推奨: フロントで Google にログインし直す案内（既存の `reloginUrl`）を出す。 |
| 3 | 参加 `POST /study/join` の形 | `{ code }` 1 本でクラス・学校名簿の両方を判定（コードの形で分岐）。クラス参加はプロファイルの専用コード（`profileId` あり）だけ | 参加コード（クラスの `joinCode`、プロファイルなし）で入る経路は原本でも不可（`profileId` が必須）だったので作っていない。この線でよいか。 |
| 4 | レート制限のキー | 書き込み `study-write:<uid>`・参加 `study-join:<uid>`・利用 `study-redeem:<uid>`・照会 `study-code:<uid>`（すべて 30 回/60 秒） | 先生が名簿を何人も個別に作る/コード再発行する操作は、まとめ作成 API を使わずループすると 30 回/分に当たる。UI がまとめて呼ぶ前提（作成は一括 API）でよいか。 |
| 5 | 削除のカスケード範囲 | 学校削除: 名簿・専用コード・参加コード・先生名簿・スタッフコード（自分の作った分）＋学校。クラス削除: 配信（提出・採点）・お知らせ・メンバー・プロファイル・参加コード・担任・在籍・名簿の classes | 原本の `deleteSchool`（名簿 people は残す）より広く消す。これでよいか（推奨: 残さない）。 |

## 11. 変更ファイル

- `_workers/hub-data/src/study-core.js`（新規）
- `_workers/hub-data/src/study-self.js`（新規）
- `_workers/hub-data/src/study-org.js`（新規）
- `_workers/hub-data/src/study-class.js`（新規）
- `_workers/hub-data/src/study-routes.js`（新規）
- `_workers/hub-data/src/worker.js`（ヘッダーコメントと `matchAuthRoute()` の末尾の 2 行だけ）
- `_workers/hub-data/study.test.mjs`（新規）
- `_workers/hub-data/README.md`（§13 追記）
- `work/sk-hub-phase4c/DESIGN.md`（このファイル）
- `_workers/hub-data/worker.test.mjs`（4-B の「owner sees new notices unread」の 2 通の間に 3ms の待ちを 1 行。テストの不安定さだけを直した。アサーションは同じ）
- `schema.sql`・`wrangler.jsonc`・`housekeeping.sql`・`test.mjs`・`scripts/*` は**未変更**
