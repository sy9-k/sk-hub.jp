# Phase 5-C 設計メモ：SK Study フロントの D1／新 Auth 切替（切替フラグ付き）

- 日付: 2026-12-31
- 状態: **OPEN の PR まで。マージ・本番デプロイ・Cloudflare 設定変更・本番 D1/KV/Firestore への書き込みは一切していない**
- 前提（完了済み）: Phase 2（`auth.sk-hub.jp`）／Phase 3（D1 `sk-hub-data`）／Phase 4-C（`hub-data` の SK Study API 52 パス・26 表）／Phase 5-A（既存 Worker の内部 API 切替）／Phase 5-B（公開系＋アカウント基盤フロント、PR #271 マージ済み）
- 入力: `work/sk-hub-phase5b/DESIGN.md` §6（5-C に残した項目）／`work/sk-hub-phase4c/DESIGN.md` §4・§6・§7／`assets/hub/data-api.js`／`study/cloud.js`・`study/org.js`・`study/org-migrate.js`／`account/account-page.js`
- 関連: PR #271（5-B）のマージコミット `5425b07`。本ブランチはその上に切る

## 0. この PR でやること・やらないこと

**やること**

- **SK Study フロントの切替フラグを付けた実装**（既定 **OFF** ＝ これまでどおり Cloud Firestore / Firebase のまま。マージしても挙動は変わらない）
  - 新規 `study/api.js`: `study/cloud.js`・`study/org.js`・`study/org-migrate.js` の関数を、`data.sk-hub.jp` の `/me/study/*`・`/study/*` の上に 1 対 1 で写した実装（関数名・引数・戻り値は同じ。Firebase を読み込まない）
  - 新規フラグ `STUDY_DATA_API_ENABLED = false`（`assets/hub/data-api-core.js`。`data-api.js` から再輸出）
  - `study/cloud.js`・`study/org.js`・`study/org-migrate.js`: 各関数の先頭でフラグを見て `study/api.js` へ振り分け（OFF のときは既存の Firestore のコードパスをそのまま通る）
  - `account/account-page.js`: SK Study の「参加クラス数」（`renderStudy`）と「SK Study のデータ削除」（`deleteStudyData`）を `/me/study/classes`・`DELETE /me/study/classes/:cid` へ切替
  - セッション: `cloud.session()` の `accounts/{uid}` 読み取りを、ON のとき `GET /me/account` に切替。ON のときは Firebase Firestore モジュール（`firebase-firestore.js`）を読み込まない
  - `study/sw.js`: 新規 `/study/api.js` をキャッシュ一覧に追加し、キャッシュ名を `study-v65` に上げる
- 新規テスト `study/api.test.mjs`（298 checks。実 `hub-data` Worker ＋ `:memory:` D1 でクライアントの写しを一通り動かす結合テスト＋経路の契約テスト＋フラグ既定 OFF の確認）
- この設計メモ（`work/sk-hub-phase5c/DESIGN.md`）

**やらないこと（この PR の範囲外）**

- **Worker の変更は無し（フロントのみ）**。`sk-hub-data` の既存 52 パス・`sk-hub-auth` の既存 API・CORS で足りている（§5）。deploy・dry-run の対象は無い
- **フラグ ON・本番切替・CSP（`connect-src`）・Service Worker の `data.sk-hub.jp` / `auth.sk-hub.jp` キャッシュ除外・`www.sk-hub.jp` の auth CORS・auth のレート制限見直し**（5-E）
- Toolbox・辞書・Nagi・LINE・管理画面（`admin/*` 18 ファイル）・`admin/invites/invites.js` の 1 行修正（5-D）
- `account/account-page.js` のエクスポート（L1755-1830）・削除のサブ（`deleteServiceData` L1871-1941）・管理コンソールの件数（L1413/L1426/L1443/L1566-1567）（5-D。`studyClasses` のエクスポート 1 件（L1785/L1818）も 5-D のエクスポート一式の一部として残す）
- Firebase 撤収（Phase 6）・ログイン UI の新 Auth 移行

## 1. 切替フラグ（既定は安全側＝OFF）

| 場所 | 定数 | 値 | 意味 |
|---|---|---|---|
| `assets/hub/data-api-core.js` | `STUDY_DATA_API_ENABLED` | `false` | SK Study フロント（`study/cloud.js`・`study/org.js`・`study/org-migrate.js`・`account/account-page.js` の Study 部分）の切替。`data-api.js` から再輸出 |
| 同上 | `DATA_API_ENABLED`（5-B のまま） | `false` | アカウント基盤・`assets/hub/invite.js`（招待判定）・`assets/hub/plan.js` 等の 5-B の切替 |

- **ロールバックは `STUDY_DATA_API_ENABLED` を `false` に戻して配信するだけ**（1 ファイル 1 行。ビルド不要）。Worker は変更していないので切り戻し不要。Firestore のデータ・セッションは並行稼働中ずっと生きている。
- OFF のときは既存の Firestore のコードパスをそのまま通る（`study/api.js` の import は構文チェックのみで、ネットワークは呼ばない）。
- **5-E で ON にするときは `STUDY_DATA_API_ENABLED` と `DATA_API_ENABLED`（5-B）を両方 true にする**。`cloud.session()` の招待判定は 5-B の `assets/hub/invite.js`（`DATA_API_ENABLED` で切替）をそのまま使っているため、Study だけ ON にすると招待判定だけ Firestore のままになる（動きはする。差分として明記）。
- 5-E で必要なもの（5-B §5 と同じ）: CSP `connect-src` に `data.sk-hub.jp`・`auth.sk-hub.jp`、`study/sw.js` の `fetch` で `data.sk-hub.jp`・`auth.sk-hub.jp` を素通し（現状は `url.origin !== self.location.origin` でキャッシュ対象外なので素通り。明示は不要）、`www.sk-hub.jp` の auth CORS、auth のレート制限。

## 2. 対象ファイル一覧と切替

### 2.1 Firestore / Firebase を直接参照していた SK Study のファイル（棚卸し）

| ファイル | Firestore を使っていた箇所 | この PR |
|---|---|---|
| `study/cloud.js` | 59 関数（クラス・配信・提出・採点・お知らせ・プロファイル・名簿・学校・コード・学習記録・SK認定コンテンツ）。`session()` の `accounts/{uid}` 読み取り | **切替済み**（関数の先頭で `STUDY_DATA_API_ENABLED` → `study/api.js`。OFF は従来どおり） |
| `study/org.js` | 26 関数（`myOrgs`〜`orgRoster`） | **切替済み**（同上） |
| `study/org-migrate.js` | 4 関数（`planMigration`・`runMigration`・`rollbackClass`・`adoptOrgLinks`） | **切替済み**（同上） |
| `study/teach.js`・`teach-school.js`・`teach-dash.js`・`classroom.js`・`app.js`・`print.js`・`records.js` | Firestore を直接は使わず、`cloud.*` 経由だけ | 変更なし（返り値の形を従来に合わせてある） |
| `account/account-page.js` `renderStudy`（L1411-1421 付近） | `getCountFromServer(accounts/{uid}/studyClasses)` | **切替済み**: `GET /me/study/classes` の件数 |
| `account/account-page.js` `deleteStudyData`（L1914-1920 付近） | `accounts/{uid}/studyClasses` を消し、`studyClasses/{cid}/members/{uid}` を消す | **切替済み**: `GET /me/study/classes` → 各 `DELETE /me/study/classes/:cid`（プロファイルの結びつけ解除・members 削除・目印削除を API が 1 batch で行う） |
| `account/account-page.js` エクスポートの `studyClasses`（L1785/L1818） | `getDocs(accounts/{uid}/studyClasses)` | 変更なし（5-D のエクスポート一式と一緒） |
| `study/sw.js` | — | `/study/api.js` をキャッシュ一覧に追加・`study-v65` |

### 2.2 旧 Firestore 呼び出し → 新 API の対応表（`study/api.js`）

**本人のデータ（`/me/study/*`）**

| cloud.js の関数 | 旧 Firestore | 新 API |
|---|---|---|
| `session()`（accounts 読み） | `getDoc(accounts/{uid})` | `GET /me/account`（account が無ければ `null`） |
| `myClasses()` | `accounts/{uid}/studyClasses` | `GET /me/study/classes`（`joined_at DESC` はサーバ） |
| `leaveClass(cid)` | プロファイル解除＋members 削除＋目印削除 | `DELETE /me/study/classes/:cid`（同じ 3 つを 1 batch） |
| `loadRecords(ctx)` / `saveRecords(ctx, rec)` | `accounts/{uid}/studyRecords/{ctx}` | `GET` / `PUT /me/study/records/:ctx`（progress・days・tests は文字列のまま） |
| `myOrgs()` | `accounts/{uid}/studyOrgs` | `GET /me/study/orgs`（`schoolName` は `study_schools.name` の JOIN） |
| `leaveOrg(sid)` | 名簿の claimedBy 解除＋目印削除 | `DELETE /me/study/orgs/:sid` |
| `staffProfiles()` の学校の目印 | `accounts/{uid}/studyStaff` | `GET /me/study/staff` |

**参加・コード**

| cloud.js / org.js | 旧 Firestore | 新 API |
|---|---|---|
| `lookupCode(code)` | `getDoc(studyJoinCodes/{code})` | `GET /study/join-codes/:code`（`joinCode: null` → `bad-code`） |
| `joinClass(info)` | プロファイル claim＋members＋studyClasses の目印を batch | `POST /study/join { code }`（kind: class。403/404/409 は従来どおり `closed` に写す） |
| `lookupOrgCode(code)` | `getDoc(studyJoinCodes/{code})` | `GET /study/join-codes/:code`（`schoolId`・`personId` が無ければ `not-org-code`） |
| `joinOrg(info)` | people の claim＋studyOrgs の目印 | `POST /study/join { code }`（kind: org。403/404/409 は `closed` に写す） |
| `lookupStaffCode(code)` | `getDoc(studyStaffCodes/{code})` | `GET /study/staff-codes/:code`（null → `bad-code`） |
| `redeemStaffCode(info)` | claim＋admins / teachers＋staff＋studyStaff | `POST /study/staff-codes/:code/redeem`（403/404/409 → `bad-code`） |

**指導者・学校・クラス（`/study/*`）**

| 関数 | 旧 Firestore | 新 API |
|---|---|---|
| `teacherState()` | `studyTeachers`・`studyTeacherApps`・`studyAdmins`・`accounts/{uid}/studyStaff`・`studySchools/{sid}.name` | `GET /study/teachers/:uid`・`/study/teacher-apps/:uid`・`/study/admins/:uid`・`/me/study/staff`・`/study/schools/:sid`（読めない学校は一覧に出さない、同じ） |
| `applyTeacher` / `cancelTeacherApp` | `setDoc` / `deleteDoc(studyTeacherApps/{uid})` | `PUT` / `DELETE /study/teacher-apps/:uid` |
| `teacherClasses()` | `studyClasses where ownerUid == uid` | `GET /study/classes`（先生の自分のクラス） |
| `createClass(name, teacherName, schoolId)` | `studyClasses`＋`studyJoinCodes` を batch | `POST /study/classes { name, teacherName, schoolId }`（id を返す） |
| `updateClass(cls, patch)` | `setDoc(studyClasses/{cid})` | `PATCH /study/classes/:cid`（`name`・`teacherName`・`open` を送る） |
| `renewCode(cls)` | 参加コードの再発行 | `POST /study/classes/:cid/join-code`（`joinCode`） |
| `deleteClass(cls)` | 配下（配信・提出・採点・お知らせ・members・profiles・コード）を順に削除 | `DELETE /study/classes/:cid`（サーバが同じ範囲を 1 batch で削除） |
| `members` / `removeMember` | `studyClasses/{cid}/members` | `GET /study/classes/:cid/members`・`DELETE .../members/:uid` |
| `profiles` / `createProfiles` / `renameProfile` / `resetProfile` / `deleteProfile` | `studyClasses/{cid}/profiles`＋`studyJoinCodes` を batch | `GET/POST .../profiles`・`PATCH/DELETE .../profiles/:pid`・`POST .../profiles/:pid/reset`（未結びつけの改名は API がコードも再発行。`renameProfile` は `PATCH { name }` を呼ぶだけ） |
| `roster(cid)` | `profiles`＋`members`（組織モデルは `org.orgRoster`） | 同じ（API 上の `profiles`・`members`・`classPeople`・`schoolPeople` から組む） |
| `allAssignments` / `publishedAssignments` / `getAssignment` | `studyClasses/{cid}/assignments` | `GET /study/classes/:cid/assignments[/:aid]`（`published` の絞り込みは先生向け API が全件を返すのでクライアントで行う） |
| `saveAssignment(cid, aid, data)` | `setDoc(assignments/{aid})`（`due` は Timestamp） | 新規 `POST .../assignments`／更新 `PATCH .../assignments/:aid`（`due` はミリ秒の数値。本文は `kind/title/due/published/resultsOpen/noCopy/answerKey/set/test/print` だけを送る） |
| `deleteAssignment` | 提出・採点・配信を削除 | `DELETE .../assignments/:aid`（カスケード） |
| `announcements` / `saveAnnouncement` / `deleteAnnouncement` | `studyClasses/{cid}/announcements` | `GET/POST .../announcements`・`PATCH/DELETE .../announcements/:nid` |
| `mySubmission(cid, aid)` | `assignments/{aid}/submissions/{slot}`（slot = プロファイル ID か uid、組織モデルは名簿の personId） | `GET .../submissions/:slot`（slot の求め方は同じ。`/me/study/classes/:cid` → 組織モデルなら `/study/classes/:cid` と `/me/study/orgs/:sid`） |
| `submit(cid, aid, score, data, {update})` | `setDoc`／`updateDoc(submissions/{slot})`（`data` は JSON 文字列、`pct` は計算） | 初回 `POST .../submissions/:slot`／words の送り直し `PATCH .../submissions/:slot`（`pct` はサーバ計算・`data` は文字列のまま） |
| `resetSubmission(cid, aid, uid)` | 提出と採点を削除 | `DELETE .../submissions/:uid`＋`DELETE .../grades/:uid`（404 は無視） |
| `myGrade(cid, aid)` | `grades/{slot}`（permission-denied は null） | `GET .../grades/:slot`（403 は null） |
| `submissions(cid, aid)` | 提出一覧＋採点一覧を id で結合 | `GET .../submissions`＋`GET .../grades` をクライアントで結合（`grade`） |
| `saveGrade(cid, aid, uid, ...)` | `setDoc(grades/{uid})` | `PUT .../grades/:uid { ok, total, marks(文字列), note }` |
| `myStaffCodes()` | `studyStaffCodes where ownerUid == uid` | `GET /study/staff-codes`（開発者には全件返るので `ownerUid === uid` で絞る。`id` にコードを入れる＝画面が `c.id` を使う） |
| `issueStaffCodes(role, names, school)` | `setDoc(studyStaffCodes/{newCode})` を人数分 | `POST /study/staff-codes` を人数分（個別作成。§6 の判断点 2） |
| `deleteStaffCode` | `deleteDoc` | `DELETE /study/staff-codes/:code` |
| `mySchools()` | `studySchools where ownerUid == uid` | `GET /study/schools`（開発者には全件返るので `ownerUid === uid` で絞る） |
| `getSchool` / `createSchool` / `renameSchool` / `deleteSchool` | `studySchools/{sid}`（削除は staff・codes・学校。クラスが残ると断る） | `GET/POST /study/schools`・`PATCH/DELETE /study/schools/:sid`（409 `classes-exist` は従来の文言に写す。削除は名簿・コード・先生名簿も一緒） |
| `schoolStaff` / `renameStaff` / `removeStaff` | `studySchools/{sid}/staff/{uid}` | `GET/PATCH/DELETE /study/schools/:sid/staff[/:uid]` |
| `schoolClasses(sid)` | `studyClasses where schoolId == sid` | `GET /study/classes?schoolId=:sid` |
| `isContentEditor()` | `getDoc(studyContentEditors/{uid})` | `GET /study/content-editors/:uid`（`editor` が null でなければ true） |
| `loadSkContent()` | `getDocs(studySkContent)` | `GET /study/sk-content`（`json` を JSON.parse） |
| `submitSkContent(kind, id, data, {deleted})` | `setDoc(studySkDrafts/{kind}__{id})` | `PUT /study/sk-drafts/:docId`（`authorName` に名前を入れる） |
| `myDrafts()` | `studySkDrafts where author == uid` | `GET /study/sk-drafts`（開発者は全員分が返るので `author === uid` で絞る） |
| `withdrawDraft` | `deleteDoc` | `DELETE /study/sk-drafts/:docId`（404 は無視） |

**組織モデル（`org.js`）**

| 関数 | 旧 Firestore | 新 API |
|---|---|---|
| `myOrgs` | `accounts/{uid}/studyOrgs` | `GET /me/study/orgs` |
| `myPerson` / `personClasses` | `studySchools/{sid}/people/{pid}`・`/classes` | `GET /study/schools/:sid/people/:pid`・`.../classes` |
| `schoolPeople(sid, role)` | `studySchools/{sid}/people` | `GET /study/schools/:sid/people[?role=]` |
| `peopleCodes(sid, people)` | `.../people/{pid}/secret/code` を人数分 | `GET .../people/:pid/code` を人数分（Map(pid → code)） |
| `createPeople(school, role, names)` | `people`＋専用コード＋参加コードを batch（6 人ずつ） | `POST /study/schools/:sid/people { role, names }`（100 人ずつ。`{ id, name, code }` の配列） |
| `renamePerson` / `reissueCode` | `updateDoc`／`writeBatch` | `PATCH .../people/:pid { name }`（未結びつけは API がコード再発行）／`POST .../people/:pid/code { name }`（409 claimed → `claimed`） |
| `setPersonStatus` / `releasePerson` / `deletePerson` | `updateDoc`／`writeBatch`／batch | `PATCH { status }`／`PATCH { release: true }`／`DELETE .../people/:pid` |
| `deleteSchoolPeople` | 名簿を順に削除 | `schoolPeople` → 各 `DELETE`（学校削除 API が名簿も消すので、通常は呼ばれない） |
| `orgClasses(sid)` | `studyClasses where schoolId == sid` を `orgModel === true` で絞る | `GET /study/classes?schoolId=:sid` を絞る |
| `createOrgClass(school, name, {me})` | `studyClasses`＋（me がいれば）teachers＋people/classes を batch | `POST /study/classes { name, schoolId, orgModel: true, teacherName? }`（担任の自動追加は API が学校の先生のとき行う） |
| `renameOrgClass` | `updateDoc(studyClasses/{cid})` | `PATCH /study/classes/:cid { name }` |
| `classPeople` | `teachers`・`enrollments` | `GET .../teachers`・`.../enrollments` |
| `syncTeacherName` | `teachers` から `teacherName` を計算して更新 | `GET .../teachers` → 違えば `PATCH /study/classes/:cid { teacherName }`（失敗は無視。API の担任追加/削除でも自動更新） |
| `enrollPeople(cls, persons, role, {slots})` | `teachers`/`enrollments`＋people/classes を 6 人ずつ | `POST .../teachers`・`.../enrollments`（100 人ずつ。`slots` は `{ pid: slotId }`。すでに入っている人は API が飛ばす） |
| `unenroll` | batch 削除 | `DELETE .../teachers/:pid`・`.../enrollments/:pid`（404 無視） |
| `teacherClassesOf` | `personClasses`→各クラスを `getDoc` | `.../classes` → 各 `GET /study/classes/:cid` |
| `deleteOrgClass` | 配信・お知らせ・担任・在籍・クラスを順に削除 | `DELETE /study/classes/:cid`（カスケード） |
| `isTeacherOf` | `studyOrgs`→`classTeachers/{pid}` | `GET /me/study/orgs/:sid`→`GET .../teachers` |
| `orgRoster` | `classPeople`＋`schoolPeople` | 同じ |

**移行（`org-migrate.js`）**

| 関数 | 旧 Firestore | 新 API |
|---|---|---|
| `planMigration(c, school)` | 従来クラス・名簿・先生名簿・コード・プロファイル・在籍を読んで計画 | 同じ読み取りを API で（`GET /study/classes?schoolId=`・`schoolPeople`・`schoolStaff`・`staff-codes?schoolId=`・`profiles`・`classPeople`）。書き込みなし・返す形（totals など）は同じ |
| `runMigration(c, school, plan, {onProgress})` | batch で people／コード／先生名簿から移行／orgModel 切替／担任・在籍 | 1 人ずつ `POST /study/schools/:sid/people`（`personId`・`claimedBy`・`legacyClassId`／`legacyStaff` の移行の証拠つき。API が legacyProof を確認）・`DELETE /study/staff-codes/:code`・`PATCH /study/classes/:cid { orgModel: true, open: false, schoolName }`・`enrollPeople`（担任・在籍・slots）。進み具合の通知は同じ |
| `rollbackClass(c, cls, {open})` | `updateDoc` | `PATCH /study/classes/:cid { orgModel: false, open }` |
| `adoptOrgLinks(c)` | `studyOrgs`・`studyClasses`・`studyStaff`・`studyClasses/{cid}`・`studySchools/{sid}/people where claimedBy==uid` → `setDoc(studyOrgs/{sid})` | `GET /me/study/orgs`・`/me/study/classes`・`/me/study/staff`・各 `GET /study/classes/:cid`・`GET /study/schools/:sid/people?mine=1` → `PUT /me/study/orgs/:sid`（先生と生徒の両方の目印 teacherPid/studentPid を残す。同じなら書かない） |

## 3. 認証・トークン

- `study/api.js` は `assets/hub/data-api.js` の `dataRequest(path, { ..., auth: true })` をそのまま使う（5-B と同じ: 新 Auth のアクセストークン（メモリ）→ `auth.sk-hub.jp/session/refresh`（HttpOnly Cookie）→ Firebase ID トークンで `/session/exchange` → Firebase ID トークンをそのまま dual verify）。
- ルートはすべて Bearer 必須（Study に公開経路は無い。4-C §1 のとおり）。401 のときは data-api.js が 1 回だけ更新してやり直す。
- **ログイン UI は Firebase のまま**（5-B §4 と同じ）。SK Study の `cloud.session()` も `hub.currentUser()`（Firebase）で uid を取り、ON のときは `GET /me/account` でアカウントを読む。
- 招待判定（`invite.inviteStatus(user, "study")`）は 5-B の `assets/hub/invite.js` のまま（`DATA_API_ENABLED` で切替）。`STUDY_DATA_API_ENABLED` だけ ON にすると招待判定は Firestore のまま。**5-E で両方 ON にする**。
- SSO の写しのセッション（`ssoWithoutGoogle`）は今までどおり `relogin` を返す。新 API の招待判定は Google ログイン限定（4-C §7-1）なので、Google でログインし直す案内と整合する。

## 4. 差分・注意点（正直に）

1. **招待判定は `DATA_API_ENABLED`（5-B）に従う**（§1）。5-E で 2 つのフラグを同時に ON にする。
2. **一覧の絞り込みはクライアントで合わせている**: `GET /study/schools`・`GET /study/staff-codes` は開発者には全件返る（4-C の仕様）。従来の「自分の学校だけ」「自分が作ったコードだけ」に合わせて、`mySchools()` は `ownerUid === s.user.uid`、`myStaffCodes()` は `ownerUid === s.user.uid`、`myDrafts()` は `author === s.user.uid` で絞る。`students` 側の画面で開発者が「全学校を管理する」UI は今のところ無いので従来どおりの範囲。
3. **`myStaffCodes()` の要素に `id: code` を入れている**（Firestore の `withId` と同じく画面が `c.id` をコードとして使うため）。
4. **`deleteSchool` は名簿（`people`）・専用コード・参加コード・先生名簿・スタッフコードも一緒に消す**（4-C §7-5 のカスケード）。従来の Firestore 版は名簿を残していた。学校を消してよいかの確認ダイアログは「元に戻せない」旨のままなので、確認画面の文言で「名簿も消える」と明記するのは 5-E の見直し候補（§6 判断点 4）。
5. **`study_org_links.school_name` は保存されない**（4-C §2.2）。`myOrgs` の `schoolName` は `study_schools.name` の JOIN（学校名を変えると目印の表示も新しい名前。学校が消えていれば `""`）。旧 Firestore は作ったときのスナップショット。
6. **`saveAssignment` は PATCH でも本文を全部送る**（`kind/title/due/published/resultsOpen/noCopy/answerKey/set/test/print`）。4-C の `PATCH` は `validateAssignment` が `kind`・`title`・`published`・`resultsOpen` を必須にしているため。`teach.js` の `setFlags`（`{...a, ...patch}`）の余分なキー（`id`・`classId`・`createdAt`・`updatedAt`）はクライアントで捨てる。
7. **`updateClass` が送るのは `name`・`teacherName`・`open` だけ**（従来クラス）。`orgModel` の切替は `rollbackClass`／移行の `PATCH { orgModel, open, schoolName }` だけ（API の制約どおり）。
8. **`createClass`・`updateClass`・`renewCode`・`deleteClass`・`createProfiles`・`saveAssignment` などの 400/409 は日本語メッセージに写している**（従来は `permission-denied` を拾って日本語にしていた箇所）。それ以外の `DataApiError` は `cloud.explain()` が `sk/data-…` を日本語にする（`sk/data-forbidden` →「この操作をする権限がありません。」、`sk/data-not-found` →「見つかりませんでした。」、`sk/data-rate-limited`、`sk/data-too-large`、`sk/data-network` など）。
9. **レート制限（30 回/60 秒・uid ごと）**: `issueStaffCodes` は名前 1 人ごとに `POST /study/staff-codes`（`study-write:<uid>`）を送る。学校の先生のコードを 30 人以上まとめて作ると 429 になりうる（従来の Firestore は上限なし）。`createPeople` は 100 人ずつ、`createProfiles` は 150 人ずつ 1 回で送る。`peopleCodes` は人数分の `GET .../code`（照会はレート制限なし）。`adoptOrgLinks` はログインのたびに数回の GET（読み取りは制限なし）。**判断点 2**。
10. **`admin/*`（`admin/teachers`・`admin/editors`）は Firestore のまま**（5-D）。
11. **`account-page.js` のエクスポートと `deleteServiceData` の Study 分（`studyClasses`）は 5-D のまま**（§0）。
12. **`study/api.js` の新しい UI 文言**（`explain` の `sk/data-…` 用の数文）は i18n 辞書に未登録（日本語のフォールバック。5-E の i18n ビルドで拾われる）。
13. **`study/sw.js` のキャッシュ名を `study-v65` に上げ、`/study/api.js` を追加**した（Study の SW だけ。CSP・他 SW の `data.sk-hub.jp` 除外は 5-E）。
14. **`teacherState` の `teacher`／`app`／`admin` は API の view**（フィールドは従来の doc と同じ。`app` には `decidedAt`・`note` が増えるが画面は使っていない）。**`classPeople` の担任は `{ id: pid, personId, name, ... }`**（従来の doc の `id` と同じ）。

## 5. Worker 変更の有無・CORS

- **Worker の変更は無し（フロントのみ・再デプロイ不要）**。`sk-hub-data` の既存 52 パス（4-C）で不足する機能・契約ズレは見つからなかった（`study/api.js` が呼ぶ経路はすべて `study-routes.js` に実在することをテストで確認: §7）。
- `sk-hub-data` の CORS 許可 Origin は `https://sk-hub.jp` ほか（4-B）。Study は `sk-hub.jp/study/` から呼ぶ。`account/account-page.js` の `/me/study/classes` は `account.sk-hub.jp`（同一 CORS リスト）から呼ぶ。
- CSP・SW の `data.sk-hub.jp`／`auth.sk-hub.jp` 対応・`www.sk-hub.jp` の auth CORS・auth のレート制限は 5-E（5-B §5 のまま）。
- `wrangler deploy --dry-run` は **実施不要（Worker 無変更）**。

## 6. 5-D／5-E に残るもの

- **5-D（Toolbox・その他アプリ・管理画面）**: 5-B §6 のまま。加えて `account/account-page.js` のエクスポート（`studyClasses` の `getDocs(accounts/{uid}/studyClasses)` → `GET /me/study/classes`）と `deleteServiceData` の Study 分、`admin/teachers`・`admin/editors` の管理画面（`/study/teachers`・`/study/content-editors`・`/study/teacher-apps`・`/study/sk-content`・`/study/sk-drafts` を使う）。
- **5-E（最終スイッチ）**: `STUDY_DATA_API_ENABLED` と `DATA_API_ENABLED` を ON・CSP・`sy9-k/sy9-k.github.io` の `maintenance.js`・`www.sk-hub.jp` の auth CORS・auth のレート制限見直し・i18n 辞書の再生成。学校削除の確認文言の見直し（§4-4）。
- **Phase 6（Firebase 撤収）**: 5-B §6 のまま（`study/cloud.js` の Firestore コードパスは ON 後しばらく残してロールバックに使う）。

## 7. テスト・検証の結果（2026-12-31、Node 22.24.0）

| 実行 | 結果 |
|---|---|
| `node --experimental-sqlite study/api.test.mjs`（新規） | **ALL PASSED (298 checks)** |
| 既存フロントのテスト（`assets/hub/*.test.mjs` 7 本・`assets/regions.test.mjs`・`view/view-core.test.mjs`・`toolbox/shared/sync-crypto.test.mjs`） | すべて通過（`data-api.test.mjs` 113 checks を含む） |
| 既存 Worker のテスト（`security-headers`・`hub-data` の `test.mjs` 172／`worker.test.mjs` 581／`study.test.mjs` 578／`phase4d.test.mjs` 582／`scripts/etl.test.mjs` 225・`kr/region-routing`・`admin/invite-mail`） | すべて通過（Worker は無変更） |
| 構文チェック（変更・新規の JS 8 ファイルを `node --experimental-default-type=module --check`） | すべて OK |
| `wrangler deploy --dry-run` | **実施不要（Worker の変更なし＝フロントのみ）** |

`study/api.test.mjs` が見ているもの:

1. フラグ既定 OFF（`data-api-core.js`・`data-api.js` の再輸出）と、切替の入り口・Firestore 経路の残存・`study/sw.js` のキャッシュ追加
2. `cloud.explain` の `sk/data-…` 日本語化・`toMillis` の数値対応
3. 契約: `study/api.js` から抽出した全経路（30 以上）と、メソッド付きの 80 組が `study-routes.js` に実在する
4. 実 Worker との結合（`:memory:` D1・使い捨て ES256 鍵・dual verify）:
   - スタッフコードの発行・照会・利用（admin・teacher・使い済み・無いコード）
   - 学校の作成・改名・取得、名簿の一括作成・`peopleCodes`・改名・コード再発行・停止・結びつけ解除・削除
   - 学校の名簿のコードで入る（先生・生徒）、使用済みは `closed`、`myOrgs` の schoolName JOIN
   - 組織モデルのクラス作成（担任の自動追加）・在籍（重複は飛ばす・名簿に無い人は失敗）・`roster`・`isTeacherOf`
   - 配信の作成/更新（trim・due のミリ秒・resultsOpen の PATCH・kind 保持）・`publishedAssignments`・提出（組織モデルのスロット）・words の送り直し（submittedAt 不変）・採点・結果公開前後の `myGrade`・提出のやり直し・配信削除
   - お知らせの作成・更新・削除、学習記録の読み書き
   - 従来のクラス: 先生のスタッフコード（`study_teachers`・`school_staff`・`studyStaff`）→ `teacherState`・`staffProfiles` → クラス作成・open・改名・参加コード再発行 → プロファイル作成・改名（コード更新）・リセット・release・削除 → `lookupCode`・`joinClass`（閉じている間は `closed`）・`myClasses`・`myProfileName`・`members`・小テスト提出（プロファイル ID のスロット）・`leaveClass`・`removeMember`
   - 組織モデルへの移行 `planMigration`→`runMigration`（claimed の生徒は `legacyClassId` の証拠つき・担任・在籍・orgModel 切替）→ `done`、`rollbackClass`→再移行
   - `schoolStaff`・`renameStaff`・`removeStaff`
   - SK認定コンテンツ: `isContentEditor`・`submitSkContent`・`myDrafts`・`withdrawDraft`・`loadSkContent`
   - `adoptOrgLinks`（そろっている目印は作らない）、学校削除（クラスが残ると断る→クラス削除→学校と名簿が消える→目印の schoolName が空）
   - `DataApiError` の `status`・`code` と `getClass` の `not-found` 写し
5. テストデータはすべて架空（`dev-uid-1`・`s1@example.com`・「生徒一」など）。実在の個人情報・秘密値は使っていない。

## 8. ファイル一覧（この PR）

| パス | 中身 |
|---|---|
| `study/api.js`（新規） | SK Study API を呼ぶ実装（`apiStudy` 58＋`slotOf`・`apiOrg` 26・`apiMigrate` 4 の関数。Firebase を読み込まない） |
| `study/api.test.mjs`（新規） | テスト 298 チェック |
| `assets/hub/data-api-core.js` | `STUDY_DATA_API_ENABLED = false` を追加 |
| `assets/hub/data-api.js` | `STUDY_DATA_API_ENABLED` を再輸出 |
| `study/cloud.js` | 各関数の先頭でフラグ分岐（59 関数）・`session()` の accounts 読み（ON は `/me/account`・Firestore モジュールを読み込まない）・`explain` の `sk/data-…` 対応 |
| `study/org.js` | 各関数の先頭でフラグ分岐（26 関数） |
| `study/org-migrate.js` | 4 関数のフラグ分岐 |
| `account/account-page.js` | `renderStudy`（クラス数）・`deleteStudyData` の切替 |
| `study/sw.js` | `/study/api.js` のキャッシュ追加・`study-v65` |
| `work/sk-hub-phase5c/DESIGN.md`（新規） | この設計メモ |

- `_workers/*`・`schema.sql`・`wrangler.jsonc` は**未変更**。

## 9. 確認してほしい判断点（推奨付き）

| # | 論点 | この PR の実装（案） | 推奨・確認したいこと |
|---:|---|---|---|
| 1 | フラグの持ち方 | `STUDY_DATA_API_ENABLED = false` を新設（5-B の `DATA_API_ENABLED` とは別。招待判定は 5-B の `invite.js` に従う）。5-E で 2 つを同時に ON | このままでよいか。1 つのフラグにまとめたい場合は 5-E で統合できる（推奨: 分けたまま、5-E の手順に「両方 ON」を明記） |
| 2 | `issueStaffCodes` のレート制限 | 先生のコードを 1 人ずつ `POST /study/staff-codes`（`study-write:<uid>` 30 回/60 秒）で作る。30 人以上まとめて作ると 429 になりうる | そのままでよいか（学校の先生は数〜十数人なので現実には足りる）。心配なら 5-E 後に `POST /study/staff-codes/bulk` を足すか、Worker の上限を上げる（別 PR） |
| 3 | 学校削除のカスケード | API（4-C の判断どおり）が名簿 `people`・専用コード・参加コードも消す。Firestore 版は名簿を残していた | このままでよいか（推奨: API のカスケードのまま。5-E で削除確認の文言に「名簿も消えます」を足す） |
| 4 | `myStaffCodes`・`mySchools`・`myDrafts` の絞り込み | API が開発者に全件を返すので、クライアントで `ownerUid === uid`・`author === uid` に絞る（従来の Firestore の where と同じ） | このままでよいか（開発者向けの「全学校・全コード・全申請」の画面は 5-D の管理画面で API を直接使う） |
| 5 | `adoptOrgLinks` の回数 | ログインのたびに `/me/study/orgs`・`/me/study/classes`・`/me/study/staff`・クラス数ぶんの `GET /study/classes/:cid`・学校数ぶんの `GET .../people?mine=1` を送る（読み取りはレート制限なし。従来の Firestore も同じ回数読んでいた） | このままでよいか（推奨: そのまま。気になるなら 5-E 後に `GET /me/study/orgs?adopt=1` のような 1 本化を別 PR で） |
