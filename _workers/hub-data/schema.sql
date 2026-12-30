-- SK Hub Data（Cloudflare D1: sk-hub-data）— Firestore 統合 Phase 3-B のスキーマ
--
-- 適用（3-C で D1 を作ってから）:
--   cd _workers/hub-data && npx wrangler d1 execute sk-hub-data --file=schema.sql --remote
-- すべて IF NOT EXISTS なので、何度実行しても壊れない（列を足すときは migrations を別に用意する）。
--
-- 設計の前提（Phase 3-A の実測 work/sk-hub-phase3/INVENTORY.md・02-collections.md より）:
--   ・Firestore の全コレクション（実データ 7,493 件・約 6.05MB・最大 97.8KB）を 1 つの D1 に収める。R2 は必須にしない（README §5）
--   ・公開設定の config/billing・config/maintenance・config/categories は KV（README §4）。config/developers だけは認可の判定に使うので D1
--   ・articles は 2026-12-29 に sk-support-chat D1 の articles へ一本化済みのため、ここには作らない（二重に持たない）
--   ・doc ID はそのまま主キー。複合キーの表は (親 ID, doc ID) の順
--
-- 値のきまり:
--   ・時刻はすべて INTEGER = Unix epoch のミリ秒（UTC）。Firestore の Timestamp をそのままミリ秒で持つ
--   ・真偽は INTEGER 0/1（CHECK で 0/1 だけ許可）
--   ・Firestore の map / list を 1 列に持つところは TEXT の JSON。ETL が json.dumps / JSON.stringify で作るので json_valid を CHECK してよい
--   ・文字列だけど中身が JSON の列（study_records.progress など、アプリが JSON.parse を try/catch で読むもの）は json_valid を CHECK しない
--   ・CHECK の length() は文字数（SQLite の仕様）。Firestore ルールの size() は UTF-8 のバイト数なので、バイト上限は Worker 側の検証で担保する
--   ・FOREIGN KEY は付けない（Firestore は親 doc の無いサブコレクションを持てるため。ETL を止めない。整合性は Worker のトランザクションで守る）
--
-- 個人情報のきまり（Firestore から増やさない）:
--   ・viewPages/*/private/* の password は移行時に破棄する（2026-12-30 方針）。このスキーマに password 列は作らない
--   ・toolbox の暗号文は復号しない（data / iv / salt / check は BLOB のまま）
--   ・メールアドレスは小文字で保存（hub_invites・hub_waitlist・timetable_inbox は CHECK でも小文字だけ許可）

-- ============================================================
-- A. アカウント・個人データ（accounts/{uid} とサブコレクション）
-- ============================================================

-- accounts/{uid}（実測 25 件・約 20.9KB）
CREATE TABLE IF NOT EXISTS accounts (
  uid TEXT PRIMARY KEY NOT NULL,                    -- accounts/{uid} の uid（SK Hub Account の UID。変えない）
  terms_version TEXT NOT NULL DEFAULT '' CHECK (length(terms_version) <= 20),
  terms_agreed_at INTEGER NOT NULL,                 -- 規約に同意した時刻（ms）
  created_at INTEGER NOT NULL,                      -- ms
  region TEXT CHECK (region IS NULL OR region IN ('jp', 'kr', 'cn', 'tw', 'eu', 'global')),
  profile_json TEXT CHECK (profile_json IS NULL OR json_valid(profile_json)),      -- { name, avatar, color }
  settings_json TEXT CHECK (settings_json IS NULL OR json_valid(settings_json)),   -- { lang, malu, qrdrop }
  services_json TEXT CHECK (services_json IS NULL OR json_valid(services_json)),   -- { yfilter, malu, nagi, toolbox, study, saetab, zhisight, zhiboxsummary }
  notices_seen_at INTEGER,                          -- お知らせを最後に読んだ時刻（ms）
  seen_json TEXT CHECK (seen_json IS NULL OR json_valid(seen_json))                -- { at, ids, tz }
);

-- accounts/{uid}/notices/{noticeId}（実測 30 件）
CREATE TABLE IF NOT EXISTS notices (
  uid TEXT NOT NULL,
  notice_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reply', 'info')),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 5000),
  contact_id TEXT CHECK (contact_id IS NULL OR length(contact_id) <= 64),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (uid, notice_id)
);
CREATE INDEX IF NOT EXISTS idx_notices_uid_created ON notices(uid, created_at DESC);

-- accounts/{uid}/maluWords/{wordId}（実測 0 件。空で開始）
CREATE TABLE IF NOT EXISTS malu_words (
  uid TEXT NOT NULL,
  word_id TEXT NOT NULL CHECK (length(word_id) <= 64),   -- 辞書と言葉から作る ID
  word TEXT NOT NULL CHECK (length(word) BETWEEN 1 AND 200),
  dictionary TEXT NOT NULL DEFAULT '' CHECK (length(dictionary) <= 40),
  note TEXT CHECK (note IS NULL OR length(note) <= 500),
  added_at INTEGER NOT NULL,
  PRIMARY KEY (uid, word_id)
);

-- accounts/{uid}/malu/history（doc ID は 'history' だけ。実測 1 件）
CREATE TABLE IF NOT EXISTS malu_history (
  uid TEXT PRIMARY KEY NOT NULL,
  items_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(items_json) AND json_type(items_json) = 'array' AND json_array_length(items_json) <= 100),
  cleared_at INTEGER NOT NULL,                      -- 履歴を消した時刻（ms。アプリは number で持つ）
  updated_at INTEGER NOT NULL
);

-- accounts/{uid}/nagi/data（doc ID は 'data' だけ。実測 4 件）
CREATE TABLE IF NOT EXISTS nagi_data (
  uid TEXT PRIMARY KEY NOT NULL,
  sessions_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(sessions_json) AND json_type(sessions_json) = 'array' AND json_array_length(sessions_json) <= 3000),
  goal INTEGER NOT NULL DEFAULT 0,
  goal_updated_at INTEGER NOT NULL DEFAULT 0,       -- 目標を変えた時刻（ms の数値）
  updated_at INTEGER NOT NULL
);

-- accounts/{uid}/studyRecords/{ctx}（ctx = クラス ID / "staff-<学校 ID>" / "admin"。実測 16 件・最大 24.1KB）
--   progress・days・tests はアプリが JSON.parse する文字列（壊れていても空として読むので json_valid は CHECK しない）
CREATE TABLE IF NOT EXISTS study_records (
  uid TEXT NOT NULL,
  ctx TEXT NOT NULL CHECK (length(ctx) BETWEEN 1 AND 80),
  progress TEXT NOT NULL DEFAULT '{}' CHECK (length(progress) <= 600000),
  days TEXT NOT NULL DEFAULT '{}' CHECK (length(days) <= 50000),
  tests TEXT NOT NULL DEFAULT '[]' CHECK (length(tests) <= 200000),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (uid, ctx)
);

-- accounts/{uid}/studyClasses/{cid}（実測 4 件）
CREATE TABLE IF NOT EXISTS study_class_links (
  uid TEXT NOT NULL,
  class_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '' CHECK (length(name) <= 60),
  teacher_name TEXT NOT NULL DEFAULT '' CHECK (length(teacher_name) <= 40),
  profile_id TEXT,
  profile_name TEXT CHECK (profile_name IS NULL OR length(profile_name) <= 40),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (uid, class_id)
);
CREATE INDEX IF NOT EXISTS idx_study_class_links_class ON study_class_links(class_id);

-- accounts/{uid}/studyStaff/{sid}（実測 2 件）
CREATE TABLE IF NOT EXISTS study_staff_links (
  uid TEXT NOT NULL,
  school_id TEXT NOT NULL,
  school_name TEXT NOT NULL DEFAULT '' CHECK (length(school_name) <= 60),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (uid, school_id)
);

-- accounts/{uid}/studyOrgs/{sid}（実測 6 件）
CREATE TABLE IF NOT EXISTS study_org_links (
  uid TEXT NOT NULL,
  school_id TEXT NOT NULL CHECK (length(school_id) <= 40),
  person_id TEXT NOT NULL CHECK (length(person_id) <= 40),
  role TEXT NOT NULL CHECK (role IN ('student', 'teacher')),
  teacher_pid TEXT,
  student_pid TEXT,
  code TEXT CHECK (code IS NULL OR (length(code) = 6 AND code NOT GLOB '*[^A-Z0-9]*')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (uid, school_id)
);
CREATE INDEX IF NOT EXISTS idx_study_org_links_school ON study_org_links(school_id, person_id);

-- accounts/{uid}/toolbox/{settings,todo,memo,countdown,calc,timetable,roulette}（暗号文。実測 39 件・最大 97.8KB）
CREATE TABLE IF NOT EXISTS toolbox_docs (
  uid TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  v INTEGER NOT NULL,                               -- 形式の版（いまは 1）
  k TEXT NOT NULL,                                  -- 鍵の id（16 進 16 文字）
  z INTEGER NOT NULL CHECK (z IN (0, 1)),           -- gzip したか
  iv BLOB NOT NULL,
  data BLOB NOT NULL,                               -- 暗号文（復号しない）
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (uid, doc_id)
);

-- accounts/{uid}/toolbox/key（同期のパスフレーズから鍵を作るためのメタ。実測 7 件）
CREATE TABLE IF NOT EXISTS toolbox_keys (
  uid TEXT PRIMARY KEY NOT NULL,
  v INTEGER NOT NULL,
  id TEXT NOT NULL,                                 -- 鍵の id（16 進 16 文字）
  salt BLOB NOT NULL,                               -- 16 バイト
  iter INTEGER NOT NULL CHECK (iter > 0),
  iv BLOB NOT NULL,
  check_hash BLOB NOT NULL,                         -- 合言葉が正しいかを確かめる暗号文（Firestore のフィールド名は check。予約語なので列名を変えた）
  created_at INTEGER NOT NULL
);

-- ============================================================
-- B. SK Study（トップレベルと studySchools・studyClasses の配下）
-- ============================================================

-- studyTeacherApps/{uid}（実測 1 件）
CREATE TABLE IF NOT EXISTS study_teacher_apps (
  uid TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  org TEXT NOT NULL DEFAULT '' CHECK (length(org) <= 80),
  purpose TEXT NOT NULL DEFAULT '' CHECK (length(purpose) <= 500),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  note TEXT CHECK (note IS NULL OR length(note) <= 500)
);

-- studyTeachers/{uid}（実測 1 件）
CREATE TABLE IF NOT EXISTS study_teachers (
  uid TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  org TEXT NOT NULL DEFAULT '' CHECK (length(org) <= 80),
  approved_at INTEGER NOT NULL,
  approved_by TEXT NOT NULL,
  code TEXT CHECK (code IS NULL OR (length(code) = 6 AND code NOT GLOB '*[^A-Z0-9]*'))   -- 先生のコードで本人が承認されたときだけ入る（実測 1 件は無し）
);

-- studyContentEditors/{uid}（実測 1 件）
CREATE TABLE IF NOT EXISTS study_content_editors (
  uid TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  granted_at INTEGER NOT NULL,
  granted_by TEXT NOT NULL
);

-- studySkContent/{docId}（docId = kind + '__' + ref。実測 0 件。空で開始）
CREATE TABLE IF NOT EXISTS study_sk_content (
  doc_id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('set', 'course')),
  ref TEXT NOT NULL CHECK (length(ref) BETWEEN 1 AND 40 AND ref NOT GLOB '*[^A-Za-z0-9_-]*' AND substr(ref, 1, 1) GLOB '[A-Za-z0-9]'),
  deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
  json TEXT NOT NULL DEFAULT '' CHECK (length(json) <= 900000),
  title TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 80),
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  CHECK (doc_id = kind || '__' || ref),
  CHECK (deleted = 1 OR length(json) > 0)
);

-- studySkDrafts/{docId}（編集者の申請。docId = kind + '__' + ref。実測 0 件。空で開始）
CREATE TABLE IF NOT EXISTS study_sk_drafts (
  doc_id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('set', 'course')),
  ref TEXT NOT NULL CHECK (length(ref) BETWEEN 1 AND 40 AND ref NOT GLOB '*[^A-Za-z0-9_-]*' AND substr(ref, 1, 1) GLOB '[A-Za-z0-9]'),
  deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
  json TEXT NOT NULL DEFAULT '' CHECK (length(json) <= 900000),
  title TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 80),
  author TEXT NOT NULL,
  author_name TEXT NOT NULL DEFAULT '' CHECK (length(author_name) <= 40),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status = 'pending'),
  updated_at INTEGER NOT NULL,
  CHECK (doc_id = kind || '__' || ref),
  CHECK (deleted = 1 OR length(json) > 0)
);
CREATE INDEX IF NOT EXISTS idx_study_sk_drafts_author ON study_sk_drafts(author);

-- studyJoinCodes/{code}（6 文字。クラス参加用と学校名簿用の 2 種。実測 22 件）
CREATE TABLE IF NOT EXISTS study_join_codes (
  code TEXT PRIMARY KEY NOT NULL CHECK (length(code) = 6 AND code NOT GLOB '*[^A-Z0-9]*'),
  owner_uid TEXT NOT NULL,
  class_id TEXT,
  class_name TEXT CHECK (class_name IS NULL OR length(class_name) BETWEEN 1 AND 60),
  teacher_name TEXT CHECK (teacher_name IS NULL OR length(teacher_name) <= 40),
  profile_id TEXT CHECK (profile_id IS NULL OR length(profile_id) <= 40),
  profile_name TEXT CHECK (profile_name IS NULL OR length(profile_name) BETWEEN 1 AND 40),
  school_id TEXT CHECK (school_id IS NULL OR length(school_id) BETWEEN 1 AND 40),
  person_id TEXT CHECK (person_id IS NULL OR length(person_id) BETWEEN 1 AND 40),
  person_name TEXT CHECK (person_name IS NULL OR length(person_name) BETWEEN 1 AND 40),
  role TEXT CHECK (role IS NULL OR role IN ('student', 'teacher')),
  school_name TEXT CHECK (school_name IS NULL OR length(school_name) BETWEEN 1 AND 60),
  created_at INTEGER NOT NULL,
  -- クラス参加用（classId 系だけ）か、学校名簿用（schoolId・personId・role だけ）のどちらか
  CHECK (
    (class_id IS NOT NULL AND class_name IS NOT NULL AND school_id IS NULL AND person_id IS NULL)
    OR
    (school_id IS NOT NULL AND person_id IS NOT NULL AND role IN ('student', 'teacher') AND class_id IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_study_join_codes_owner ON study_join_codes(owner_uid);
CREATE INDEX IF NOT EXISTS idx_study_join_codes_class ON study_join_codes(class_id);
CREATE INDEX IF NOT EXISTS idx_study_join_codes_school ON study_join_codes(school_id);

-- studyAdmins/{uid}（実測 2 件）
CREATE TABLE IF NOT EXISTS study_admins (
  uid TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  org TEXT NOT NULL DEFAULT '' CHECK (length(org) <= 80),
  code TEXT CHECK (code IS NULL OR (length(code) = 6 AND code NOT GLOB '*[^A-Z0-9]*')),
  created_at INTEGER NOT NULL
);

-- studyStaffCodes/{code}（6 文字。実測 3 件）
CREATE TABLE IF NOT EXISTS study_staff_codes (
  code TEXT PRIMARY KEY NOT NULL CHECK (length(code) = 6 AND code NOT GLOB '*[^A-Z0-9]*'),
  role TEXT NOT NULL CHECK (role IN ('admin', 'teacher')),
  school_id TEXT CHECK (school_id IS NULL OR length(school_id) BETWEEN 1 AND 40),
  school_name TEXT CHECK (school_name IS NULL OR length(school_name) BETWEEN 1 AND 60),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  owner_uid TEXT NOT NULL,
  claimed_by TEXT,
  claimed_at INTEGER,
  created_at INTEGER NOT NULL,
  CHECK (role = 'admin' OR (school_id IS NOT NULL AND school_name IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_study_staff_codes_owner ON study_staff_codes(owner_uid);
CREATE INDEX IF NOT EXISTS idx_study_staff_codes_school ON study_staff_codes(school_id);

-- studySchools/{sid}（実測 1 件）
CREATE TABLE IF NOT EXISTS study_schools (
  school_id TEXT PRIMARY KEY NOT NULL CHECK (length(school_id) BETWEEN 1 AND 40),
  owner_uid TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_study_schools_owner ON study_schools(owner_uid);

-- studySchools/{sid}/people/{pid}（名簿。実測 15 件）
CREATE TABLE IF NOT EXISTS study_people (
  school_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  role TEXT NOT NULL CHECK (role IN ('student', 'teacher')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  claimed_by TEXT,
  claimed_at INTEGER,
  legacy_class_id TEXT CHECK (legacy_class_id IS NULL OR length(legacy_class_id) BETWEEN 1 AND 40),
  legacy_staff INTEGER CHECK (legacy_staff IS NULL OR legacy_staff IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (school_id, person_id)
);
CREATE INDEX IF NOT EXISTS idx_study_people_claimed_by ON study_people(claimed_by);

-- studySchools/{sid}/people/{pid}/secret/code（専用コード。doc ID は 'code' だけ。実測 9 件）
CREATE TABLE IF NOT EXISTS study_people_codes (
  school_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  code TEXT NOT NULL CHECK (length(code) = 6 AND code NOT GLOB '*[^A-Z0-9]*'),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (school_id, person_id)
);
CREATE INDEX IF NOT EXISTS idx_study_people_codes_code ON study_people_codes(code);

-- studySchools/{sid}/people/{pid}/classes/{cid}（在籍クラス。実測 14 件）
CREATE TABLE IF NOT EXISTS study_people_classes (
  school_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  class_id TEXT NOT NULL,
  class_name TEXT NOT NULL CHECK (length(class_name) BETWEEN 1 AND 60),
  role TEXT NOT NULL CHECK (role IN ('student', 'teacher')),
  added_at INTEGER NOT NULL,
  PRIMARY KEY (school_id, person_id, class_id)
);

-- studySchools/{sid}/staff/{uid}（学校の先生。実測 1 件）
--   code は未設定のとき空文字（実測 1 件は ''）。3-C のドライランで CHECK 違反が出たため '' を許容した（2026-12-30）
CREATE TABLE IF NOT EXISTS study_school_staff (
  school_id TEXT NOT NULL,
  uid TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  code TEXT NOT NULL DEFAULT '' CHECK (code = '' OR (length(code) = 6 AND code NOT GLOB '*[^A-Z0-9]*')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (school_id, uid)
);

-- studyClasses/{cid}（実測 3 件）
CREATE TABLE IF NOT EXISTS study_classes (
  class_id TEXT PRIMARY KEY NOT NULL,
  owner_uid TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  teacher_name TEXT NOT NULL DEFAULT '' CHECK (length(teacher_name) <= 40),
  school_id TEXT CHECK (school_id IS NULL OR length(school_id) BETWEEN 1 AND 40),
  school_name TEXT CHECK (school_name IS NULL OR length(school_name) <= 60),
  org_model INTEGER CHECK (org_model IS NULL OR org_model IN (0, 1)),   -- 1 = 組織モデル
  join_code TEXT CHECK (join_code IS NULL OR (length(join_code) = 6 AND join_code NOT GLOB '*[^A-Z0-9]*')),
  open INTEGER CHECK (open IS NULL OR open IN (0, 1)),                  -- 参加を受け付けるか
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_study_classes_owner ON study_classes(owner_uid);
CREATE INDEX IF NOT EXISTS idx_study_classes_school ON study_classes(school_id);

-- studyClasses/{cid}/teachers/{pid}（担任。実測 2 件）
CREATE TABLE IF NOT EXISTS study_class_teachers (
  class_id TEXT NOT NULL,
  pid TEXT NOT NULL,
  person_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  added_by TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (class_id, pid)
);

-- studyClasses/{cid}/enrollments/{pid}（在籍。実測 12 件）
CREATE TABLE IF NOT EXISTS study_class_enrollments (
  class_id TEXT NOT NULL,
  pid TEXT NOT NULL,
  person_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  slot_id TEXT,                                     -- 提出・採点の ID（省略時は pid と同じ）
  added_by TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (class_id, pid)
);

-- studyClasses/{cid}/members/{uid}（従来の参加の仕方の生徒。実測 4 件）
CREATE TABLE IF NOT EXISTS study_class_members (
  class_id TEXT NOT NULL,
  uid TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  code TEXT NOT NULL CHECK (length(code) = 6 AND code NOT GLOB '*[^A-Z0-9]*'),
  profile_id TEXT,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (class_id, uid)
);

-- studyClasses/{cid}/profiles/{pid}（従来の生徒プロファイル。実測 9 件）
CREATE TABLE IF NOT EXISTS study_class_profiles (
  class_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  code TEXT NOT NULL CHECK (length(code) = 6 AND code NOT GLOB '*[^A-Z0-9]*'),
  claimed_by TEXT,
  claimed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (class_id, profile_id)
);
CREATE INDEX IF NOT EXISTS idx_study_class_profiles_claimed_by ON study_class_profiles(claimed_by);

-- studyClasses/{cid}/announcements/{nid}（実測 0 件。空で開始）
CREATE TABLE IF NOT EXISTS study_announcements (
  class_id TEXT NOT NULL,
  nid TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 2000),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (class_id, nid)
);

-- studyClasses/{cid}/assignments/{aid}（実測 13 件・最大 51.8KB）
CREATE TABLE IF NOT EXISTS study_assignments (
  class_id TEXT NOT NULL,
  aid TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('words', 'wordtest', 'print')),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  due INTEGER,                                      -- 期限（ms）。null 可
  published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1)),
  results_open INTEGER NOT NULL DEFAULT 0 CHECK (results_open IN (0, 1)),
  no_copy INTEGER CHECK (no_copy IS NULL OR no_copy IN (0, 1)),
  answer_key TEXT CHECK (answer_key IS NULL OR length(answer_key) <= 64),
  set_json TEXT CHECK (set_json IS NULL OR json_valid(set_json)),     -- { title, lang, langName, speech, description, words[] }
  test_json TEXT CHECK (test_json IS NULL OR json_valid(test_json)),  -- { count, format }
  print_html TEXT CHECK (print_html IS NULL OR length(print_html) <= 1000000),  -- プリントの HTML（1MB。将来 R2 に逃がせる）
  print_exam INTEGER CHECK (print_exam IS NULL OR print_exam IN (0, 1)),
  print_minutes INTEGER CHECK (print_minutes IS NULL OR print_minutes BETWEEN 0 AND 600),
  print_blanks INTEGER CHECK (print_blanks IS NULL OR print_blanks >= 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (class_id, aid),
  CHECK (print_html IS NOT NULL OR (print_exam IS NULL AND print_minutes IS NULL AND print_blanks IS NULL))
);

-- studyClasses/{cid}/assignments/{aid}/submissions/{sid}（提出物。実測 10 件）
CREATE TABLE IF NOT EXISTS study_submissions (
  class_id TEXT NOT NULL,
  aid TEXT NOT NULL,
  sid TEXT NOT NULL,                                -- 生徒のスロット（pid / slotId / 旧 members の UID）
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  score_ok NUMERIC NOT NULL DEFAULT 0,
  score_total NUMERIC NOT NULL DEFAULT 0,
  score_pct NUMERIC NOT NULL DEFAULT 0,
  data TEXT NOT NULL DEFAULT '' CHECK (length(data) <= 200000),   -- 解答（JSON 文字列。アプリが読むので json_valid は CHECK しない）
  submitted_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (class_id, aid, sid)
);

-- studyClasses/{cid}/assignments/{aid}/grades/{sid}（採点。実測 0 件。空で開始）
CREATE TABLE IF NOT EXISTS study_grades (
  class_id TEXT NOT NULL,
  aid TEXT NOT NULL,
  sid TEXT NOT NULL,
  ok NUMERIC NOT NULL,
  total NUMERIC NOT NULL,
  pct NUMERIC NOT NULL,
  marks TEXT NOT NULL DEFAULT '{}' CHECK (length(marks) <= 20000),   -- 解答欄ごとの ○△×（JSON 文字列。20,000 文字で切ることがあるので json_valid は CHECK しない）
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  graded_at INTEGER NOT NULL,
  PRIMARY KEY (class_id, aid, sid)
);

-- ============================================================
-- C. 時間割・端末・Windows（timetable*・teams・devices・requests）
-- ============================================================

-- timetableInbox/{email}（小文字メールがキー。実測 13 件）
CREATE TABLE IF NOT EXISTS timetable_inbox (
  email TEXT PRIMARY KEY NOT NULL CHECK (length(email) <= 254 AND email = lower(email)),
  tids_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(tids_json) AND json_type(tids_json) = 'array' AND json_array_length(tids_json) <= 20),
  join_code TEXT CHECK (join_code IS NULL OR length(join_code) BETWEEN 8 AND 16),
  updated_at INTEGER NOT NULL
);

-- timetableInvites/{code}（8〜16 文字。実測 4 件）
CREATE TABLE IF NOT EXISTS timetable_invites (
  code TEXT PRIMARY KEY NOT NULL CHECK (length(code) BETWEEN 8 AND 16),
  tid TEXT NOT NULL CHECK (length(tid) <= 40),
  title TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 80),
  owner_uid TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_timetable_invites_expires ON timetable_invites(expires_at);
CREATE INDEX IF NOT EXISTS idx_timetable_invites_tid ON timetable_invites(tid);

-- timetables/{tid}（実測 1 件・16KB）
CREATE TABLE IF NOT EXISTS timetables (
  tid TEXT PRIMARY KEY NOT NULL CHECK (length(tid) BETWEEN 1 AND 40),
  title TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 80),
  json TEXT NOT NULL DEFAULT '' CHECK (length(json) <= 100000),    -- 時間割の JSON 文字列
  owner_uid TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- timetables/{tid}/joins/{uid}（参加者。実測 10 件）
CREATE TABLE IF NOT EXISTS timetable_joins (
  tid TEXT NOT NULL,
  uid TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '' CHECK (length(email) <= 254),
  name TEXT NOT NULL DEFAULT '' CHECK (length(name) <= 60),
  photo TEXT NOT NULL DEFAULT '' CHECK (length(photo) <= 500),
  color TEXT NOT NULL DEFAULT '' CHECK (length(color) <= 20),
  code TEXT NOT NULL DEFAULT '' CHECK (length(code) <= 16),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (tid, uid)
);

-- timetables/{tid}/private/members（配信先メール。doc ID は 'members' だけ。実測 1 件）
CREATE TABLE IF NOT EXISTS timetable_private (
  tid TEXT NOT NULL,
  doc_id TEXT NOT NULL CHECK (doc_id = 'members'),
  emails_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(emails_json) AND json_type(emails_json) = 'array' AND json_array_length(emails_json) <= 200),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tid, doc_id)
);

-- teams/{teamId}（管理グループ。teamId = 持ち主の UID。実測 4 件）
--   members（UID の配列）と memberInfo（{ [uid]: { email, name, joinedAt } }）は team_members に正規化して持つ
CREATE TABLE IF NOT EXISTS teams (
  team_id TEXT PRIMARY KEY NOT NULL,
  owner_uid TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_invite TEXT CHECK (last_invite IS NULL OR length(last_invite) = 8)   -- 最後に使った招待コード（参加のときだけ入る）
);

-- teams/{teamId}.members と memberInfo を 1 人 1 行にしたもの（ETL で作る。認可の判定用）
CREATE TABLE IF NOT EXISTS team_members (
  team_id TEXT NOT NULL,
  uid TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '' CHECK (length(email) <= 254),
  name TEXT NOT NULL DEFAULT '' CHECK (length(name) <= 40),
  joined_at INTEGER,
  PRIMARY KEY (team_id, uid)
);
CREATE INDEX IF NOT EXISTS idx_team_members_uid ON team_members(uid);

-- teams/{teamId}/backups/{deviceId}（自分の端末の設定バックアップ。実測 1 件）
CREATE TABLE IF NOT EXISTS team_backups (
  team_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL DEFAULT '' CHECK (length(device_name) <= 60),
  settings_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(settings_json)),
  extension_version TEXT CHECK (extension_version IS NULL OR length(extension_version) <= 20),   -- 古い 1 件は未設定（実測で無かった）
  saved_at INTEGER NOT NULL,
  PRIMARY KEY (team_id, device_id)
);

-- teamInvites/{code}（8 文字。実測 0 件。空で開始）
CREATE TABLE IF NOT EXISTS team_invites (
  code TEXT PRIMARY KEY NOT NULL CHECK (length(code) = 8 AND code NOT GLOB '*[^A-HJ-NP-Z2-9]*'),
  team_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_team_invites_expires ON team_invites(expires_at);
CREATE INDEX IF NOT EXISTS idx_team_invites_team ON team_invites(team_id);

-- pairingCodes/{code}（8 文字。実測 1 件）
CREATE TABLE IF NOT EXISTS pairing_codes (
  code TEXT PRIMARY KEY NOT NULL CHECK (length(code) = 8 AND code NOT GLOB '*[^A-HJ-NP-Z2-9]*'),
  owner_uid TEXT NOT NULL,                          -- 登録先の管理グループ
  created_by TEXT,
  mode TEXT NOT NULL DEFAULT 'managed' CHECK (mode IN ('managed', 'personal')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pairing_codes_expires ON pairing_codes(expires_at);
CREATE INDEX IF NOT EXISTS idx_pairing_codes_owner ON pairing_codes(owner_uid);

-- windowsLogons/{code}（8 文字。作ってから 10 分だけ有効。実測 3 件）
CREATE TABLE IF NOT EXISTS windows_logons (
  code TEXT PRIMARY KEY NOT NULL CHECK (length(code) = 8 AND code NOT GLOB '*[^A-HJ-NP-Z2-9]*'),
  pc_uid TEXT NOT NULL,
  pc_name TEXT NOT NULL CHECK (length(pc_name) <= 64),
  purpose TEXT NOT NULL CHECK (purpose IN ('signin', 'register')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied')),
  pc_key TEXT CHECK (pc_key IS NULL OR length(pc_key) = 86),        -- 公開鍵（X||Y の base64url）
  pc_key_id TEXT CHECK (pc_key_id IS NULL OR length(pc_key_id) = 16),   -- 指紋
  nonce TEXT CHECK (nonce IS NULL OR length(nonce) = 32),           -- 16 バイトの 16 進
  signature TEXT CHECK (signature IS NULL OR length(signature) = 86),
  uid TEXT,                                         -- 承認した人の UID
  key_id TEXT,                                      -- 承認ページが確かめた鍵の指紋
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_windows_logons_created ON windows_logons(created_at);

-- devices/{deviceId}（Y-FILTER. の端末。deviceId = 端末の UID。実測 2 件）
--   reported.lastSeenAt は掃除（1 年）で引くので reported_last_seen_at 列にも持つ（ETL で写す）
CREATE TABLE IF NOT EXISTS devices (
  device_id TEXT PRIMARY KEY NOT NULL,
  owner_uid TEXT NOT NULL,
  pairing_code TEXT NOT NULL CHECK (length(pairing_code) = 8),
  name TEXT NOT NULL DEFAULT '' CHECK (length(name) <= 60),
  paired_at INTEGER NOT NULL,
  mode TEXT NOT NULL DEFAULT 'managed' CHECK (mode IN ('managed', 'personal')),
  settings_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(settings_json)),
  settings_rev INTEGER NOT NULL DEFAULT 0 CHECK (settings_rev >= 0),
  settings_updated_at INTEGER,
  settings_updated_by TEXT,
  reported_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(reported_json)),
  reported_last_seen_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_devices_owner ON devices(owner_uid);
CREATE INDEX IF NOT EXISTS idx_devices_reported_last_seen ON devices(reported_last_seen_at);

-- requests/{requestId}（requestId = <端末の UID>_<ドメイン / extend-日付>。実測 0 件。空で開始）
CREATE TABLE IF NOT EXISTS requests (
  request_id TEXT PRIMARY KEY NOT NULL,
  owner_uid TEXT NOT NULL,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL DEFAULT '' CHECK (length(device_name) <= 60),
  url TEXT NOT NULL DEFAULT '' CHECK (length(url) <= 2048),
  domain TEXT NOT NULL DEFAULT '' CHECK (length(domain) <= 253),
  category TEXT NOT NULL DEFAULT '' CHECK (length(category) <= 100),
  message TEXT NOT NULL DEFAULT '' CHECK (length(message) <= 200),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  kind TEXT CHECK (kind IS NULL OR kind IN ('site', 'extend')),
  minutes INTEGER CHECK (minutes IS NULL OR minutes BETWEEN 1 AND 240),
  date TEXT CHECK (date IS NULL OR length(date) = 10),             -- YYYY-MM-DD（延長のとき）
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT,
  -- 延長のリクエスト（kind = extend）は minutes と date が必須（サイトのリクエストは kind 省略か 'site'）
  CHECK (kind IS NULL OR kind = 'site' OR (kind = 'extend' AND minutes IS NOT NULL AND date IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_requests_owner_status ON requests(owner_uid, status);
CREATE INDEX IF NOT EXISTS idx_requests_status ON requests(status);
CREATE INDEX IF NOT EXISTS idx_requests_created ON requests(created_at);
CREATE INDEX IF NOT EXISTS idx_requests_decided ON requests(decided_at);

-- ============================================================
-- D. 設定・ログ・コンテンツ・決済・その他
-- ============================================================

-- config/developers（uids だけの 1 文書。実測 1 件・83B）
--   認可（isDeveloper）に使うので KV ではなく D1 に置く（eventual consistency を持ち込まない）。1 行だけの表
CREATE TABLE IF NOT EXISTS config_developers (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  uids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(uids_json) AND json_type(uids_json) = 'array')
);

-- categoryHistory/{historyId}（Y-FILTER ブロックリストの変更履歴。実測 1 件・20.9KB）
CREATE TABLE IF NOT EXISTS category_history (
  history_id TEXT PRIMARY KEY NOT NULL,
  json TEXT NOT NULL DEFAULT '' CHECK (length(json) <= 900000),
  version INTEGER NOT NULL,
  saved_at INTEGER NOT NULL,
  saved_by TEXT NOT NULL
);

-- hub_access_logs/{logId}（アクセスチェックの記録。実測 6,953 件・4.8MB。全体の 93%）
CREATE TABLE IF NOT EXISTS hub_access_logs (
  log_id TEXT PRIMARY KEY NOT NULL,
  uuid TEXT NOT NULL CHECK (length(uuid) = 36 AND uuid NOT GLOB '*[^0-9a-fA-F-]*'),   -- 端末のサポート ID
  page TEXT NOT NULL CHECK (length(page) <= 512),
  referrer TEXT NOT NULL DEFAULT '' CHECK (length(referrer) <= 512),
  user_agent TEXT NOT NULL DEFAULT '' CHECK (length(user_agent) <= 512),
  language TEXT NOT NULL DEFAULT '' CHECK (length(language) <= 32),
  status TEXT NOT NULL CHECK (status IN ('normal', 'blocked')),
  created_at INTEGER NOT NULL,
  expire_at INTEGER                                                -- 作成から約 1 年後（無い行もある: 実測 71 件）
);
CREATE INDEX IF NOT EXISTS idx_hub_access_logs_created ON hub_access_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_hub_access_logs_expire ON hub_access_logs(expire_at);

-- hub_blocklist/{supportId}（アクセス制限。supportId = サポート ID（小文字の UUID）。実測 0 件。空で開始）
--   Firestore コンソールで作った中身のない文書もあるので reason などは NULL を許す
CREATE TABLE IF NOT EXISTS hub_blocklist (
  support_id TEXT PRIMARY KEY NOT NULL CHECK (length(support_id) = 36 AND support_id NOT GLOB '*[^0-9a-f-]*'),
  reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
  created_at INTEGER,
  created_by TEXT
);

-- hub_entitlements/{uid}（プランの権利。実測 2 件）
CREATE TABLE IF NOT EXISTS hub_entitlements (
  uid TEXT PRIMARY KEY NOT NULL,
  plans_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(plans_json)),   -- { plus?, sponsor?, teacher?, yfilter? }
  flags_json TEXT CHECK (flags_json IS NULL OR json_valid(flags_json)),   -- ["mcp"]
  updated_at INTEGER NOT NULL
);

-- hub_subscriptions/{subscriptionId}（Stripe の購読。書くのは billing Worker だけ。実測 0 件。空で開始）
CREATE TABLE IF NOT EXISTS hub_subscriptions (
  subscription_id TEXT PRIMARY KEY NOT NULL,
  owner_type TEXT NOT NULL DEFAULT 'user',
  owner_id TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'plus',
  interval TEXT NOT NULL DEFAULT 'month',
  currency TEXT NOT NULL DEFAULT 'jpy',
  status TEXT NOT NULL DEFAULT 'active',
  current_period_end INTEGER,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_period_end IN (0, 1)),
  stripe_customer_id TEXT NOT NULL DEFAULT '',
  stripe_subscription_id TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_hub_subscriptions_owner ON hub_subscriptions(owner_id);

-- hub_billing_events/{eventId}（Stripe webhook の冪等判定。実測 0 件。空で開始）
CREATE TABLE IF NOT EXISTS hub_billing_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL DEFAULT '',
  livemode INTEGER NOT NULL DEFAULT 0 CHECK (livemode IN (0, 1)),
  received_at INTEGER NOT NULL,
  uid TEXT NOT NULL DEFAULT '',
  subscription_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_hub_billing_events_received ON hub_billing_events(received_at);

-- hub_invites/{email}（招待制のゲート。小文字メールがキー。実測 10 件）
CREATE TABLE IF NOT EXISTS hub_invites (
  email TEXT PRIMARY KEY NOT NULL CHECK (length(email) <= 254 AND email = lower(email)),
  products_json TEXT NOT NULL
    CHECK (json_valid(products_json) AND json_type(products_json) = 'array'
      AND json_array_length(products_json) BETWEEN 1 AND 5),        -- ["study", "office", "yfilter", "*"] のいずれか
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  mailed_at INTEGER
);

-- hub_waitlist/{entryId}（順番待ち。entryId = product + '__' + email。実測 7 件）
CREATE TABLE IF NOT EXISTS hub_waitlist (
  entry_id TEXT PRIMARY KEY NOT NULL,
  product TEXT NOT NULL CHECK (product IN ('study', 'office', 'yfilter')),
  email TEXT NOT NULL CHECK (length(email) <= 254 AND email = lower(email)),
  created_at INTEGER NOT NULL,
  CHECK (entry_id = product || '__' || email)
);

-- adminLogs/{logId}（管理操作の記録。実測 139 件）
CREATE TABLE IF NOT EXISTS admin_logs (
  log_id TEXT PRIMARY KEY NOT NULL,
  action TEXT NOT NULL CHECK (length(action) <= 40),
  target TEXT NOT NULL DEFAULT '' CHECK (length(target) <= 200),
  detail TEXT NOT NULL DEFAULT '' CHECK (length(detail) <= 500),
  uid TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expire_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_logs_expire ON admin_logs(expire_at);
CREATE INDEX IF NOT EXISTS idx_admin_logs_created ON admin_logs(created_at);

-- viewPages/{pageId}（限定公開ページ。pageId = パスワードから PBKDF2 で作った 16 進 64 文字。実測 4 件）
CREATE TABLE IF NOT EXISTS view_pages (
  page_id TEXT PRIMARY KEY NOT NULL CHECK (length(page_id) = 64 AND page_id NOT GLOB '*[^0-9a-f]*'),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 3000),
  items_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(items_json) AND json_type(items_json) = 'array' AND json_array_length(items_json) <= 30),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- viewPages/{pageId}/docs/{docId}（HTML。docId = 英小文字・数字 8〜24 文字。実測 4 件・最大 29.6KB）
CREATE TABLE IF NOT EXISTS view_docs (
  page_id TEXT NOT NULL,
  doc_id TEXT NOT NULL CHECK (length(doc_id) BETWEEN 8 AND 24 AND doc_id NOT GLOB '*[^a-z0-9]*'),
  html TEXT NOT NULL CHECK (length(html) <= 900000),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (page_id, doc_id)
);

-- viewPages/{pageId}/private/admin（管理メモ。doc ID は 'admin' だけ。実測 4 件）
--   ・Firestore には password フィールドもあったが、移行時に破棄する（2026-12-30 方針）。password 列は作らない
CREATE TABLE IF NOT EXISTS view_page_private (
  page_id TEXT NOT NULL,
  doc_id TEXT NOT NULL CHECK (doc_id = 'admin'),
  memo TEXT NOT NULL DEFAULT '' CHECK (length(memo) <= 500),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (page_id, doc_id)
);

-- contacts/{contactId}（お問い合わせ。実測 7 件）
CREATE TABLE IF NOT EXISTS contacts (
  contact_id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('bug', 'question', 'request', 'data', 'other')),
  product TEXT NOT NULL CHECK (product IN ('y-filter', 'malu', 'hub', 'account', 'lab', 'site', 'other')),
  message TEXT NOT NULL CHECK (length(message) BETWEEN 5 AND 2000),
  email TEXT NOT NULL DEFAULT '' CHECK (length(email) <= 254),
  support_id TEXT NOT NULL DEFAULT '' CHECK (length(support_id) <= 36),
  user_agent TEXT NOT NULL DEFAULT '' CHECK (length(user_agent) <= 512),
  language TEXT NOT NULL DEFAULT '' CHECK (length(language) <= 32),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'done')),
  uid TEXT,
  via TEXT,
  created_at INTEGER NOT NULL,
  handled_at INTEGER,
  replied_at INTEGER,
  expire_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_contacts_expire ON contacts(expire_at);
CREATE INDEX IF NOT EXISTS idx_contacts_created ON contacts(created_at);

-- hub_identities/{identityUid}（SK Hub ID の対応表。accountUid → accounts の UID。実測 2 件）
--   Phase 2 の auth_identities（provider, subject → account_uid）とは別物。identity_uid は SK Hub ID の Firebase Auth の UID
CREATE TABLE IF NOT EXISTS hub_identities (
  identity_uid TEXT PRIMARY KEY NOT NULL,
  account_uid TEXT,                                 -- まだ結びついていないときは NULL
  kind TEXT NOT NULL DEFAULT 'hub_id',              -- hub_id / google / github / line / kakao / passkey
  email TEXT NOT NULL DEFAULT '' CHECK (length(email) <= 254 AND email = lower(email)),
  email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_sign_in_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_hub_identities_account_uid ON hub_identities(account_uid);
CREATE INDEX IF NOT EXISTS idx_hub_identities_email ON hub_identities(email);
