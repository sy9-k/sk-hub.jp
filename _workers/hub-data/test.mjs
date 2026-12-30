// node _workers/hub-data/test.mjs
// SK Hub Data（Phase 3-B の D1 スキーマ）のテスト。外部通信なし・Node 22 の node:sqlite（:memory:）だけで動く。
//   1. schema.sql が 2 回流しても壊れない（IF NOT EXISTS）・表 61・索引 39・全表に主キーがある
//   2. 実測（INVENTORY.md §9）のフィールドの形をした行が全 61 表に入る
//   3. Firestore ルールの条件に対応する CHECK が、悪い値を弾く
//   4. housekeeping.sql の 9 本が、期限切れだけを消す（1 回 400 行まで）
//   5. 掃除の条件が索引を使う（EXPLAIN QUERY PLAN）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const here = dirname(fileURLToPath(import.meta.url));
const schemaSql = readFileSync(join(here, "schema.sql"), "utf8");
const housekeepingSql = readFileSync(join(here, "housekeeping.sql"), "utf8");

const EXPECTED_TABLES = [
  "accounts", "admin_logs", "category_history", "config_developers", "contacts", "devices",
  "hub_access_logs", "hub_billing_events", "hub_blocklist", "hub_entitlements", "hub_identities",
  "hub_invites", "hub_subscriptions", "hub_waitlist", "malu_history", "malu_words", "nagi_data",
  "notices", "pairing_codes", "requests", "study_admins", "study_announcements", "study_assignments",
  "study_class_enrollments", "study_class_links", "study_class_members", "study_class_profiles",
  "study_class_teachers", "study_classes", "study_content_editors", "study_grades", "study_join_codes",
  "study_org_links", "study_people", "study_people_classes", "study_people_codes", "study_records",
  "study_school_staff", "study_schools", "study_sk_content", "study_sk_drafts", "study_staff_codes",
  "study_staff_links", "study_submissions", "study_teacher_apps", "study_teachers", "team_backups",
  "team_invites", "team_members", "teams", "timetable_inbox", "timetable_invites", "timetable_joins",
  "timetable_private", "timetables", "toolbox_docs", "toolbox_keys", "view_docs", "view_page_private",
  "view_pages", "windows_logons"
];

const EXPECTED_INDEXES = [
  "idx_admin_logs_created", "idx_admin_logs_expire", "idx_contacts_created", "idx_contacts_expire",
  "idx_devices_owner", "idx_devices_reported_last_seen", "idx_hub_access_logs_created",
  "idx_hub_access_logs_expire", "idx_hub_billing_events_received", "idx_hub_identities_account_uid",
  "idx_hub_identities_email", "idx_hub_subscriptions_owner", "idx_notices_uid_created",
  "idx_pairing_codes_expires", "idx_pairing_codes_owner", "idx_requests_created", "idx_requests_decided",
  "idx_requests_owner_status", "idx_requests_status", "idx_study_class_links_class",
  "idx_study_class_profiles_claimed_by", "idx_study_classes_owner", "idx_study_classes_school",
  "idx_study_join_codes_class", "idx_study_join_codes_owner", "idx_study_join_codes_school",
  "idx_study_org_links_school", "idx_study_people_claimed_by", "idx_study_people_codes_code",
  "idx_study_schools_owner", "idx_study_sk_drafts_author", "idx_study_staff_codes_owner",
  "idx_study_staff_codes_school", "idx_team_invites_expires", "idx_team_invites_team",
  "idx_team_members_uid", "idx_timetable_invites_expires", "idx_timetable_invites_tid",
  "idx_windows_logons_created"
];

// 除外したコレクション（D1 の表にしない。README §3）
const EXCLUDED_TABLES = [
  "articles",             // sk-support-chat D1 の articles に一本化済み（2026-12-29）
  "karaoke_rooms",        // 全件期限切れ（移行しない）
  "timetable_user_inbox", // Firestore に存在しない（0 件）
  "hub_billing", "hub_stripe_customers", "hub_stripe_events", "staff", "staff_invites",
  "search3958_items"
];

let passed = 0;
function check(cond, label) {
  assert.ok(cond, label);
  passed++;
}
function eq(actual, expected, label) {
  assert.deepEqual(actual, expected, label);
  passed++;
}

function openDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(schemaSql);
  return db;
}
const names = (rows, key) => rows.map((r) => r[key]);

// ---------- 1. スキーマの適用・表・索引・主キー ----------
{
  const db = new DatabaseSync(":memory:");
  db.exec(schemaSql);
  db.exec(schemaSql); // 2 回流しても壊れない

  const tables = names(db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all(), "name");
  eq(tables, [...EXPECTED_TABLES].sort(), "表が 61 個ちょうど");
  eq(tables.length, 61, "表の数 = 61");

  for (const t of EXCLUDED_TABLES) check(!tables.includes(t), `除外した表 ${t} が無い`);

  const indexes = names(db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all(), "name");
  eq(indexes, [...EXPECTED_INDEXES].sort(), "索引が 39 個ちょうど");

  for (const t of EXPECTED_TABLES) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all();
    check(cols.some((c) => c.pk > 0), `${t} に主キーがある`);
  }

  // viewPage の private に password 列は作らない（移行時に破棄）
  const privCols = names(db.prepare("PRAGMA table_info(view_page_private)").all(), "name");
  check(!privCols.includes("password"), "view_page_private に password 列が無い");
  eq(privCols.sort(), ["doc_id", "memo", "page_id", "updated_at"], "view_page_private の列は page_id / doc_id / memo / updated_at");

  db.close();
  console.log(`ok 1. スキーマ: 表 ${EXPECTED_TABLES.length}・索引 ${EXPECTED_INDEXES.length}・主キー全表あり`);
}

// ---------- 2. 実測の形をした行が全表に入る ----------
{
  const db = openDb();
  const hex64 = "a".repeat(64);
  const key86 = "k".repeat(86);
  const id16 = "0123456789abcdef";
  const nonce32 = "0123456789abcdef0123456789abcdef";
  const blob = (n) => Buffer.alloc(n, 7);

  // [表, INSERT 文, パラメータ] — INVENTORY.md §9 のフィールド名どおりの最小の行（値は架空）
  const VALID = [
    ["accounts", "INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at, region, profile_json, settings_json, services_json, notices_seen_at, seen_json) VALUES (?,?,?,?,?,?,?,?,?,?)",
      ["u1", "v1", 1000, 1000, "jp", '{"name":"A","avatar":"letter","color":"blue"}', '{"lang":"ja","malu":"x","qrdrop":"y"}', '{"toolbox":{},"study":{}}', 2000, '{"at":2000,"ids":["n1"],"tz":"Asia/Tokyo"}']],
    ["notices", "INSERT INTO notices (uid, notice_id, kind, title, body, contact_id, created_at) VALUES (?,?,?,?,?,?,?)",
      ["u1", "n1", "reply", "Title", "Body", "c1", 1000]],
    ["malu_words", "INSERT INTO malu_words (uid, word_id, word, dictionary, note, added_at) VALUES (?,?,?,?,?,?)",
      ["u1", "w1", "사과", "ko", "note", 1000]],
    ["malu_history", "INSERT INTO malu_history (uid, items_json, cleared_at, updated_at) VALUES (?,?,?,?)",
      ["u1", '[{"term":"사과","dictionaryKey":"ko","timestamp":1000}]', 1000, 2000]],
    ["nagi_data", "INSERT INTO nagi_data (uid, sessions_json, goal, goal_updated_at, updated_at) VALUES (?,?,?,?,?)",
      ["u1", '[{"i":"s1","s":1000,"m":25}]', 60, 1000, 2000]],
    ["study_records", "INSERT INTO study_records (uid, ctx, progress, days, tests, updated_at) VALUES (?,?,?,?,?,?)",
      ["u1", "admin", '{"a":1}', '{"2026-12-30":5}', '[]', 1000]],
    ["study_class_links", "INSERT INTO study_class_links (uid, class_id, name, teacher_name, profile_id, profile_name, joined_at) VALUES (?,?,?,?,?,?,?)",
      ["u1", "c1", "Class", "Teacher", "p1", "Name", 1000]],
    ["study_staff_links", "INSERT INTO study_staff_links (uid, school_id, school_name, joined_at) VALUES (?,?,?,?)",
      ["u1", "s1", "School", 1000]],
    ["study_org_links", "INSERT INTO study_org_links (uid, school_id, person_id, role, teacher_pid, student_pid, code, joined_at) VALUES (?,?,?,?,?,?,?,?)",
      ["u1", "s1", "p1", "student", null, "p1", "ABC123", 1000]],
    ["toolbox_docs", "INSERT INTO toolbox_docs (uid, doc_id, v, k, z, iv, data, updated_at) VALUES (?,?,?,?,?,?,?,?)",
      ["u1", "memo", 1, id16, 1, blob(12), blob(32), 1000]],
    ["toolbox_keys", "INSERT INTO toolbox_keys (uid, v, id, salt, iter, iv, check_hash, created_at) VALUES (?,?,?,?,?,?,?,?)",
      ["u1", 1, id16, blob(16), 100000, blob(12), blob(16), 1000]],
    ["study_teacher_apps", "INSERT INTO study_teacher_apps (uid, name, org, purpose, status, created_at, decided_at, note) VALUES (?,?,?,?,?,?,?,?)",
      ["u1", "Name", "Org", "purpose", "pending", 1000, null, null]],
    ["study_teachers", "INSERT INTO study_teachers (uid, name, org, approved_at, approved_by, code) VALUES (?,?,?,?,?,?)",
      ["u1", "Name", "Org", 1000, "dev1", null]],
    ["study_content_editors", "INSERT INTO study_content_editors (uid, name, granted_at, granted_by) VALUES (?,?,?,?)",
      ["u1", "Name", 1000, "dev1"]],
    ["study_sk_content", "INSERT INTO study_sk_content (doc_id, kind, ref, deleted, json, title, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?)",
      ["set__abc", "set", "abc", 0, '{"title":"T"}', "T", 1000, "dev1"]],
    ["study_sk_drafts", "INSERT INTO study_sk_drafts (doc_id, kind, ref, deleted, json, title, author, author_name, status, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      ["set__abc", "set", "abc", 0, '{"title":"T"}', "T", "u1", "Name", "pending", 1000]],
    ["study_join_codes", "INSERT INTO study_join_codes (code, owner_uid, class_id, class_name, teacher_name, profile_id, profile_name, school_id, person_id, person_name, role, school_name, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ["ABC123", "u1", "c1", "Class", "Teacher", "p1", "Name", null, null, null, null, null, 1000]],
    ["study_admins", "INSERT INTO study_admins (uid, name, org, code, created_at) VALUES (?,?,?,?,?)",
      ["u1", "Name", "Org", "ABC124", 1000]],
    ["study_staff_codes", "INSERT INTO study_staff_codes (code, role, school_id, school_name, name, owner_uid, claimed_by, claimed_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ["ABC125", "teacher", "s1", "School", "Name", "u1", null, null, 1000]],
    ["study_schools", "INSERT INTO study_schools (school_id, owner_uid, name, created_at, updated_at) VALUES (?,?,?,?,?)",
      ["s1", "u1", "School", 1000, 1000]],
    ["study_people", "INSERT INTO study_people (school_id, person_id, name, role, status, note, claimed_by, claimed_at, legacy_class_id, legacy_staff, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      ["s1", "p1", "Student", "student", "active", "", null, null, "c1", 0, 1000, 1000]],
    ["study_people_codes", "INSERT INTO study_people_codes (school_id, person_id, code, updated_at) VALUES (?,?,?,?)",
      ["s1", "p1", "ABC126", 1000]],
    ["study_people_classes", "INSERT INTO study_people_classes (school_id, person_id, class_id, class_name, role, added_at) VALUES (?,?,?,?,?,?)",
      ["s1", "p1", "c1", "Class", "student", 1000]],
    ["study_school_staff", "INSERT INTO study_school_staff (school_id, uid, name, code, joined_at) VALUES (?,?,?,?,?)",
      ["s1", "u2", "Teacher", "ABC127", 1000]],
    ["study_classes", "INSERT INTO study_classes (class_id, owner_uid, name, teacher_name, school_id, school_name, org_model, join_code, open, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      ["c1", "u1", "Class", "Teacher", "s1", "School", 1, null, null, 1000, 1000]],
    ["study_class_teachers", "INSERT INTO study_class_teachers (class_id, pid, person_id, name, added_by, added_at) VALUES (?,?,?,?,?,?)",
      ["c1", "p9", "p9", "Teacher", "u1", 1000]],
    ["study_class_enrollments", "INSERT INTO study_class_enrollments (class_id, pid, person_id, name, slot_id, added_by, added_at) VALUES (?,?,?,?,?,?,?)",
      ["c1", "p1", "p1", "Student", null, "u1", 1000]],
    ["study_class_members", "INSERT INTO study_class_members (class_id, uid, name, code, profile_id, joined_at) VALUES (?,?,?,?,?,?)",
      ["c1", "u1", "Name", "ABC128", "p1", 1000]],
    ["study_class_profiles", "INSERT INTO study_class_profiles (class_id, profile_id, name, code, claimed_by, claimed_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
      ["c1", "p2", "Name", "ABC129", null, null, 1000, 1000]],
    ["study_announcements", "INSERT INTO study_announcements (class_id, nid, title, body, pinned, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
      ["c1", "n1", "Title", "Body", 1, 1000, 1000]],
    ["study_assignments", "INSERT INTO study_assignments (class_id, aid, kind, title, due, published, results_open, no_copy, answer_key, set_json, test_json, print_html, print_exam, print_minutes, print_blanks, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ["c1", "a1", "words", "Words", null, 1, 0, 1, "key", '{"words":[]}', null, null, null, null, null, 1000, 1000]],
    ["study_submissions", "INSERT INTO study_submissions (class_id, aid, sid, name, score_ok, score_total, score_pct, data, submitted_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      ["c1", "a1", "p1", "Student", 3, 4, 75, '{"a":"b"}', 1000, 1000]],
    ["study_grades", "INSERT INTO study_grades (class_id, aid, sid, ok, total, pct, marks, note, graded_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ["c1", "a1", "p1", 3, 4, 75, '{"1":"o"}', "", 1000]],
    ["timetable_inbox", "INSERT INTO timetable_inbox (email, tids_json, join_code, updated_at) VALUES (?,?,?,?)",
      ["a@example.com", '["t1"]', null, 1000]],
    ["timetable_invites", "INSERT INTO timetable_invites (code, tid, title, owner_uid, expires_at, created_at) VALUES (?,?,?,?,?,?)",
      ["INVITE12", "t1", "Title", "u1", 9999999999999, 1000]],
    ["timetables", "INSERT INTO timetables (tid, title, json, owner_uid, updated_at) VALUES (?,?,?,?,?)",
      ["t1", "Title", '{"slots":[]}', "u1", 1000]],
    ["timetable_joins", "INSERT INTO timetable_joins (tid, uid, email, name, photo, color, code, joined_at) VALUES (?,?,?,?,?,?,?,?)",
      ["t1", "u2", "b@example.com", "Name", "", "#fff", "INVITE12", 1000]],
    ["timetable_private", "INSERT INTO timetable_private (tid, doc_id, emails_json, updated_at) VALUES (?,?,?,?)",
      ["t1", "members", '["a@example.com"]', 1000]],
    ["teams", "INSERT INTO teams (team_id, owner_uid, created_at, last_invite) VALUES (?,?,?,?)",
      ["u1", "u1", 1000, null]],
    ["team_members", "INSERT INTO team_members (team_id, uid, email, name, joined_at) VALUES (?,?,?,?,?)",
      ["u1", "u1", "a@example.com", "Name", 1000]],
    ["team_backups", "INSERT INTO team_backups (team_id, device_id, device_name, settings_json, extension_version, saved_at) VALUES (?,?,?,?,?,?)",
      ["u1", "d1", "PC", '{"a":1}', null, 1000]],
    ["team_invites", "INSERT INTO team_invites (code, team_id, created_at, expires_at) VALUES (?,?,?,?)",
      ["ABCD2345", "u1", 1000, 9999999999999]],
    ["pairing_codes", "INSERT INTO pairing_codes (code, owner_uid, created_by, mode, created_at, expires_at) VALUES (?,?,?,?,?,?)",
      ["ABCD3456", "u1", "u1", "managed", 1000, 9999999999999]],
    ["windows_logons", "INSERT INTO windows_logons (code, pc_uid, pc_name, purpose, status, pc_key, pc_key_id, nonce, signature, uid, key_id, created_at, decided_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ["ABCD4567", "pc1", "PC-01", "signin", "pending", key86, id16, nonce32, key86, null, null, 1000, null]],
    ["devices", "INSERT INTO devices (device_id, owner_uid, pairing_code, name, paired_at, mode, settings_json, settings_rev, settings_updated_at, settings_updated_by, reported_json, reported_last_seen_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      ["d1", "u1", "ABCD3456", "PC", 1000, "managed", '{"dailyLimit":{}}', 0, null, null, '{"lastSeenAt":1000}', 1000]],
    ["requests", "INSERT INTO requests (request_id, owner_uid, device_id, device_name, url, domain, category, message, status, kind, minutes, date, created_at, decided_at, decided_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ["d1_example.com", "u1", "d1", "PC", "https://example.com", "example.com", "未分類", "", "pending", "site", null, null, 1000, null, null]],
    ["config_developers", "INSERT INTO config_developers (id, uids_json) VALUES (?,?)",
      [1, '["u1","u2"]']],
    ["category_history", "INSERT INTO category_history (history_id, json, version, saved_at, saved_by) VALUES (?,?,?,?,?)",
      ["h1", '{"items":[]}', 1, 1000, "u1"]],
    ["hub_access_logs", "INSERT INTO hub_access_logs (log_id, uuid, page, referrer, user_agent, language, status, created_at, expire_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ["l1", "12345678-1234-1234-1234-123456789abc", "https://sk-hub.jp/", "", "UA", "ja", "normal", 1000, null]],
    ["hub_blocklist", "INSERT INTO hub_blocklist (support_id, reason, created_at, created_by) VALUES (?,?,?,?)",
      ["12345678-1234-1234-1234-123456789abc", "spam", 1000, "u1"]],
    ["hub_entitlements", "INSERT INTO hub_entitlements (uid, plans_json, flags_json, updated_at) VALUES (?,?,?,?)",
      ["u1", '{"plus":{"until":9999999999999,"source":"subscription","canceled":false}}', '["mcp"]', 1000]],
    ["hub_subscriptions", "INSERT INTO hub_subscriptions (subscription_id, owner_type, owner_id, plan, interval, currency, status, current_period_end, cancel_at_period_end, stripe_customer_id, stripe_subscription_id, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ["sub_1", "user", "u1", "plus", "month", "jpy", "active", 9999999999999, 0, "cus_1", "sub_1", 1000, "billing"]],
    ["hub_billing_events", "INSERT INTO hub_billing_events (event_id, type, livemode, received_at, uid, subscription_id) VALUES (?,?,?,?,?,?)",
      ["evt_1", "checkout.session.completed", 1, 1000, "u1", "sub_1"]],
    ["hub_invites", "INSERT INTO hub_invites (email, products_json, created_at, created_by, mailed_at) VALUES (?,?,?,?,?)",
      ["a@example.com", '["study","*"]', 1000, "dev1", null]],
    ["hub_waitlist", "INSERT INTO hub_waitlist (entry_id, product, email, created_at) VALUES (?,?,?,?)",
      ["study__a@example.com", "study", "a@example.com", 1000]],
    ["admin_logs", "INSERT INTO admin_logs (log_id, action, target, detail, uid, created_at, expire_at) VALUES (?,?,?,?,?,?,?)",
      ["l1", "cleanup.auto", "", "", "u1", 1000, 9999999999999]],
    ["view_pages", "INSERT INTO view_pages (page_id, title, note, items_json, enabled, expires_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
      [hex64, "Title", "note", '[{"id":"abcd1234"}]', 1, null, 1000, 1000]],
    ["view_docs", "INSERT INTO view_docs (page_id, doc_id, html, updated_at) VALUES (?,?,?,?)",
      [hex64, "abcd1234", "<html></html>", 1000]],
    ["view_page_private", "INSERT INTO view_page_private (page_id, doc_id, memo, updated_at) VALUES (?,?,?,?)",
      [hex64, "admin", "memo", 1000]],
    ["contacts", "INSERT INTO contacts (contact_id, kind, product, message, email, support_id, user_agent, language, status, uid, via, created_at, handled_at, replied_at, expire_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ["c1", "question", "hub", "Hello!", "a@example.com", "12345678-1234-1234-1234-123456789abc", "UA", "ja", "new", "u1", null, 1000, 1000, null, null]],
    ["hub_identities", "INSERT INTO hub_identities (identity_uid, account_uid, kind, email, email_verified, status, created_at, updated_at, last_sign_in_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ["id1", "u1", "hub_id", "a@example.com", 1, "active", 1000, 1000, 1000]]
  ];

  eq(VALID.length, EXPECTED_TABLES.length, "有効な行の数 = 表の数");
  const seen = new Set();
  for (const [table, sql, params] of VALID) {
    db.prepare(sql).run(...params);
    seen.add(table);
  }
  eq([...seen].sort(), [...EXPECTED_TABLES].sort(), "全 61 表に 1 行ずつ入った");

  // 実データにある 2 種・空コレクションの形も通る
  db.prepare("INSERT INTO study_join_codes (code, owner_uid, class_id, class_name, teacher_name, profile_id, profile_name, school_id, person_id, person_name, role, school_name, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("ABC130", "u1", null, null, null, null, null, "s1", "p2", "Person", "teacher", "School", 1000);
  db.prepare("INSERT INTO study_staff_codes (code, role, school_id, school_name, name, owner_uid, claimed_by, claimed_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run("ABC131", "admin", null, null, "Name", "u1", null, null, 1000);
  db.prepare("INSERT INTO study_sk_content (doc_id, kind, ref, deleted, json, title, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?)")
    .run("course__del", "course", "del", 1, "", "", 1000, "dev1");
  db.prepare("INSERT INTO requests (request_id, owner_uid, device_id, device_name, url, domain, category, message, status, kind, minutes, date, created_at, decided_at, decided_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("d1_extend-2026-12-30", "u1", "d1", "PC", "", "", "", "もっと", "pending", "extend", 30, "2026-12-30", 1000, null, null);
  db.prepare("INSERT INTO study_assignments (class_id, aid, kind, title, due, published, results_open, no_copy, answer_key, set_json, test_json, print_html, print_exam, print_minutes, print_blanks, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("c1", "a2", "print", "Print", 5000, 1, 1, 0, null, null, '{"count":10,"format":"auto"}', "<html></html>", 1, 30, 3, 1000, 1000);
  db.prepare("INSERT INTO hub_blocklist (support_id) VALUES (?)").run("87654321-4321-4321-4321-cba987654321"); // Firebase コンソールで作った中身なし
  db.prepare("INSERT INTO study_classes (class_id, owner_uid, name, teacher_name, school_id, school_name, org_model, join_code, open, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .run("c2", "u1", "Legacy", "", null, null, 0, "XYZ123", 1, 1000, 1000);
  db.prepare("INSERT INTO windows_logons (code, pc_uid, pc_name, purpose, status, created_at) VALUES (?,?,?,?,?,?)")
    .run("ABCD5678", "pc2", "PC-02", "register", "pending", 1000); // 古い形（鍵なし）
  db.prepare("INSERT INTO study_school_staff (school_id, uid, name, code, joined_at) VALUES (?,?,?,?,?)")
    .run("s1", "u3", "Teacher2", "", 1000); // 3-C のドライランで実測: code が空文字の先生を許容（2026-12-30）

  // 主キーの重複は弾く
  assert.throws(() => db.prepare("INSERT INTO accounts (uid, terms_agreed_at, created_at) VALUES (?,?,?)").run("u1", 1, 1), /UNIQUE|PRIMARY KEY/);
  assert.throws(() => db.prepare("INSERT INTO study_classes (class_id, owner_uid, name, created_at, updated_at) VALUES (?,?,?,?,?)").run("c1", "u1", "x", 1, 1), /UNIQUE|PRIMARY KEY/);
  assert.throws(() => db.prepare("INSERT INTO hub_access_logs (log_id, uuid, page, status, created_at) VALUES (?,?,?,?,?)").run("l1", "12345678-1234-1234-1234-123456789abc", "https://x", "normal", 1), /UNIQUE|PRIMARY KEY/);
  passed += 3;

  db.close();
  console.log("ok 2. 全 61 表に実測どおりの形の行が入る・主キー重複を弾く");
}

// ---------- 3. CHECK が悪い値を弾く（Firestore ルールの条件に対応） ----------
{
  const db = openDb();
  const hex64 = "a".repeat(64);
  const ok = (sql, params) => db.prepare(sql).run(...params);

  const BAD = [
    ["accounts の region が一覧外", "INSERT INTO accounts (uid, terms_agreed_at, created_at, region) VALUES (?,?,?,?)", ["x", 1, 1, "xx"]],
    ["accounts の terms_version が 21 文字", "INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at) VALUES (?,?,?,?)", ["x", "v".repeat(21), 1, 1]],
    ["accounts の settings_json が壊れた JSON", "INSERT INTO accounts (uid, terms_agreed_at, created_at, settings_json) VALUES (?,?,?,?)", ["x", 1, 1, "{"]],
    ["notices の kind が不正", "INSERT INTO notices (uid, notice_id, kind, title, body, created_at) VALUES (?,?,?,?,?,?)", ["u", "n", "spam", "t", "b", 1]],
    ["notices の body が空", "INSERT INTO notices (uid, notice_id, kind, title, body, created_at) VALUES (?,?,?,?,?,?)", ["u", "n", "info", "t", "", 1]],
    ["malu_words の word が 201 文字", "INSERT INTO malu_words (uid, word_id, word, dictionary, added_at) VALUES (?,?,?,?,?)", ["u", "w", "a".repeat(201), "ko", 1]],
    ["malu_history の items_json が配列でない", "INSERT INTO malu_history (uid, items_json, cleared_at, updated_at) VALUES (?,?,?,?)", ["u", '{"a":1}', 1, 1]],
    ["nagi_data の sessions_json が壊れた JSON", "INSERT INTO nagi_data (uid, sessions_json, goal, goal_updated_at, updated_at) VALUES (?,?,?,?,?)", ["u", "x", 0, 0, 1]],
    ["toolbox_docs の z が 0/1 以外", "INSERT INTO toolbox_docs (uid, doc_id, v, k, z, iv, data, updated_at) VALUES (?,?,?,?,?,?,?,?)", ["u", "memo", 1, "k", 2, Buffer.alloc(1), Buffer.alloc(1), 1]],
    ["study_org_links の role が不正", "INSERT INTO study_org_links (uid, school_id, person_id, role, joined_at) VALUES (?,?,?,?,?)", ["u", "s", "p", "admin", 1]],
    ["study_org_links の code が小文字", "INSERT INTO study_org_links (uid, school_id, person_id, role, code, joined_at) VALUES (?,?,?,?,?,?)", ["u", "s", "p", "student", "abc123", 1]],
    ["study_teacher_apps の status が不正", "INSERT INTO study_teacher_apps (uid, name, status, created_at) VALUES (?,?,?,?)", ["u", "n", "done", 1]],
    ["study_sk_content の doc_id が kind__ref と違う", "INSERT INTO study_sk_content (doc_id, kind, ref, deleted, json, updated_at, updated_by) VALUES (?,?,?,?,?,?,?)", ["course__a", "set", "a", 0, "{}", 1, "d"]],
    ["study_sk_content の ref に記号", "INSERT INTO study_sk_content (doc_id, kind, ref, deleted, json, updated_at, updated_by) VALUES (?,?,?,?,?,?,?)", ["set__a b", "set", "a b", 0, "{}", 1, "d"]],
    ["study_sk_content の deleted=0 で json が空", "INSERT INTO study_sk_content (doc_id, kind, ref, deleted, json, updated_at, updated_by) VALUES (?,?,?,?,?,?,?)", ["set__a", "set", "a", 0, "", 1, "d"]],
    ["study_sk_drafts の status が pending でない", "INSERT INTO study_sk_drafts (doc_id, kind, ref, deleted, json, title, author, status, updated_at) VALUES (?,?,?,?,?,?,?,?,?)", ["set__a", "set", "a", 0, "{}", "t", "u", "approved", 1]],
    ["study_join_codes の code が小文字", "INSERT INTO study_join_codes (code, owner_uid, class_id, class_name, created_at) VALUES (?,?,?,?,?)", ["abc123", "u", "c", "C", 1]],
    ["study_join_codes がクラス用でも学校用でもない", "INSERT INTO study_join_codes (code, owner_uid, created_at) VALUES (?,?,?)", ["ABC123", "u", 1]],
    ["study_join_codes が両方の形", "INSERT INTO study_join_codes (code, owner_uid, class_id, class_name, school_id, person_id, role, created_at) VALUES (?,?,?,?,?,?,?,?)", ["ABC123", "u", "c", "C", "s", "p", "student", 1]],
    ["study_staff_codes の teacher に school_id が無い", "INSERT INTO study_staff_codes (code, role, name, owner_uid, created_at) VALUES (?,?,?,?,?)", ["ABC123", "teacher", "n", "u", 1]],
    ["study_staff_codes の role が不正", "INSERT INTO study_staff_codes (code, role, name, owner_uid, created_at) VALUES (?,?,?,?,?)", ["ABC124", "owner", "n", "u", 1]],
    ["study_people の role が不正", "INSERT INTO study_people (school_id, person_id, name, role, created_at, updated_at) VALUES (?,?,?,?,?,?)", ["s", "p", "n", "admin", 1, 1]],
    ["study_people の status が不正", "INSERT INTO study_people (school_id, person_id, name, role, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)", ["s", "p", "n", "student", "paused", 1, 1]],
    ["study_people_codes の code が 5 文字", "INSERT INTO study_people_codes (school_id, person_id, code, updated_at) VALUES (?,?,?,?)", ["s", "p", "ABC12", 1]],
    ["study_school_staff の code が 5 文字", "INSERT INTO study_school_staff (school_id, uid, name, code, joined_at) VALUES (?,?,?,?,?)", ["s1", "u4", "Teacher", "ABC12", 1000]],
    ["study_people_classes の role が不正", "INSERT INTO study_people_classes (school_id, person_id, class_id, class_name, role, added_at) VALUES (?,?,?,?,?,?)", ["s", "p", "c", "C", "admin", 1]],
    ["study_classes の join_code が小文字", "INSERT INTO study_classes (class_id, owner_uid, name, join_code, created_at, updated_at) VALUES (?,?,?,?,?,?)", ["c", "u", "n", "abc123", 1, 1]],
    ["study_classes の org_model が 2", "INSERT INTO study_classes (class_id, owner_uid, name, org_model, created_at, updated_at) VALUES (?,?,?,?,?,?)", ["c", "u", "n", 2, 1, 1]],
    ["study_class_profiles の code が 7 文字", "INSERT INTO study_class_profiles (class_id, profile_id, name, code, created_at, updated_at) VALUES (?,?,?,?,?,?)", ["c", "p", "n", "ABC1234", 1, 1]],
    ["study_announcements の pinned が 2", "INSERT INTO study_announcements (class_id, nid, title, pinned, created_at, updated_at) VALUES (?,?,?,?,?,?)", ["c", "n", "t", 2, 1, 1]],
    ["study_assignments の kind が quiz", "INSERT INTO study_assignments (class_id, aid, kind, title, created_at, updated_at) VALUES (?,?,?,?,?,?)", ["c", "a", "quiz", "t", 1, 1]],
    ["study_assignments の print_minutes が 601", "INSERT INTO study_assignments (class_id, aid, kind, title, print_html, print_minutes, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)", ["c", "a", "print", "t", "<p></p>", 601, 1, 1]],
    ["study_assignments の print メタだけある（html なし）", "INSERT INTO study_assignments (class_id, aid, kind, title, print_minutes, created_at, updated_at) VALUES (?,?,?,?,?,?,?)", ["c", "a", "print", "t", 10, 1, 1]],
    ["study_submissions の data が 200,001 文字", "INSERT INTO study_submissions (class_id, aid, sid, name, data, submitted_at, updated_at) VALUES (?,?,?,?,?,?,?)", ["c", "a", "p", "n", "x".repeat(200001), 1, 1]],
    ["study_grades の marks が 20,001 文字", "INSERT INTO study_grades (class_id, aid, sid, ok, total, pct, marks, graded_at) VALUES (?,?,?,?,?,?,?,?)", ["c", "a", "p", 1, 1, 100, "x".repeat(20001), 1]],
    ["timetable_inbox の email が大文字", "INSERT INTO timetable_inbox (email, updated_at) VALUES (?,?)", ["A@example.com", 1]],
    ["timetable_inbox の tids が 21 件", "INSERT INTO timetable_inbox (email, tids_json, updated_at) VALUES (?,?,?)", ["a@example.com", JSON.stringify(Array.from({ length: 21 }, (_, i) => `t${i}`)), 1]],
    ["timetable_invites の code が 7 文字", "INSERT INTO timetable_invites (code, tid, owner_uid, expires_at, created_at) VALUES (?,?,?,?,?)", ["ABCDEFG", "t", "u", 1, 1]],
    ["timetables の json が 100,001 文字", "INSERT INTO timetables (tid, owner_uid, json, updated_at) VALUES (?,?,?,?)", ["t", "u", "x".repeat(100001), 1]],
    ["timetable_private の doc_id が members でない", "INSERT INTO timetable_private (tid, doc_id, updated_at) VALUES (?,?,?)", ["t", "other", 1]],
    ["team_invites の code に使わない文字 0", "INSERT INTO team_invites (code, team_id, created_at, expires_at) VALUES (?,?,?,?)", ["ABCD0EFG", "u", 1, 1]],
    ["pairing_codes の code が 7 文字", "INSERT INTO pairing_codes (code, owner_uid, created_at, expires_at) VALUES (?,?,?,?)", ["ABCD234", "u", 1, 1]],
    ["pairing_codes の mode が不正", "INSERT INTO pairing_codes (code, owner_uid, mode, created_at, expires_at) VALUES (?,?,?,?,?)", ["ABCD2345", "u", "shared", 1, 1]],
    ["windows_logons の code に使わない文字 I", "INSERT INTO windows_logons (code, pc_uid, pc_name, purpose, created_at) VALUES (?,?,?,?,?)", ["ABCDIFGH", "p", "PC", "signin", 1]],
    ["windows_logons の purpose が不正", "INSERT INTO windows_logons (code, pc_uid, pc_name, purpose, created_at) VALUES (?,?,?,?,?)", ["ABCD2345", "p", "PC", "logout", 1]],
    ["windows_logons の status が不正", "INSERT INTO windows_logons (code, pc_uid, pc_name, purpose, status, created_at) VALUES (?,?,?,?,?,?)", ["ABCD2346", "p", "PC", "signin", "pending2", 1]],
    ["devices の mode が不正", "INSERT INTO devices (device_id, owner_uid, pairing_code, paired_at, mode) VALUES (?,?,?,?,?)", ["d", "u", "ABCD2345", 1, "shared"]],
    ["requests の status が不正", "INSERT INTO requests (request_id, owner_uid, device_id, status, created_at) VALUES (?,?,?,?,?)", ["r", "u", "d", "done", 1]],
    ["requests の kind=extend で minutes なし", "INSERT INTO requests (request_id, owner_uid, device_id, kind, created_at) VALUES (?,?,?,?,?)", ["r", "u", "d", "extend", 1]],
    ["requests の minutes が 241", "INSERT INTO requests (request_id, owner_uid, device_id, kind, minutes, date, created_at) VALUES (?,?,?,?,?,?,?)", ["r", "u", "d", "extend", 241, "2026-12-30", 1]],
    ["config_developers の id が 2", "INSERT INTO config_developers (id, uids_json) VALUES (?,?)", [2, "[]"]],
    ["category_history の json が 900,001 文字", "INSERT INTO category_history (history_id, json, version, saved_at, saved_by) VALUES (?,?,?,?,?)", ["h", "x".repeat(900001), 1, 1, "u"]],
    ["hub_access_logs の uuid が UUID でない", "INSERT INTO hub_access_logs (log_id, uuid, page, status, created_at) VALUES (?,?,?,?,?)", ["l", "u1", "https://x", "normal", 1]],
    ["hub_access_logs の status が不正", "INSERT INTO hub_access_logs (log_id, uuid, page, status, created_at) VALUES (?,?,?,?,?)", ["l", "12345678-1234-1234-1234-123456789abc", "https://x", "ok", 1]],
    ["hub_blocklist の support_id が大文字", "INSERT INTO hub_blocklist (support_id) VALUES (?)", ["12345678-1234-1234-1234-123456789ABC"]],
    ["hub_entitlements の plans_json が壊れた JSON", "INSERT INTO hub_entitlements (uid, plans_json, updated_at) VALUES (?,?,?)", ["u", "nope", 1]],
    ["hub_subscriptions の cancel_at_period_end が 2", "INSERT INTO hub_subscriptions (subscription_id, owner_id, cancel_at_period_end, updated_at) VALUES (?,?,?,?)", ["s", "u", 2, 1]],
    ["hub_billing_events の livemode が 2", "INSERT INTO hub_billing_events (event_id, livemode, received_at) VALUES (?,?,?)", ["e", 2, 1]],
    ["hub_invites の email が大文字", "INSERT INTO hub_invites (email, products_json, created_at, created_by) VALUES (?,?,?,?)", ["A@example.com", '["study"]', 1, "d"]],
    ["hub_invites の products が空", "INSERT INTO hub_invites (email, products_json, created_at, created_by) VALUES (?,?,?,?)", ["a@example.com", "[]", 1, "d"]],
    ["hub_invites の products が 6 件", "INSERT INTO hub_invites (email, products_json, created_at, created_by) VALUES (?,?,?,?)", ["a@example.com", '["study","study","study","study","study","study"]', 1, "d"]],
    ["hub_waitlist の entry_id が product__email と違う", "INSERT INTO hub_waitlist (entry_id, product, email, created_at) VALUES (?,?,?,?)", ["study__b@example.com", "study", "a@example.com", 1]],
    ["hub_waitlist の product が不正", "INSERT INTO hub_waitlist (entry_id, product, email, created_at) VALUES (?,?,?,?)", ["other__a@example.com", "other", "a@example.com", 1]],
    ["admin_logs の action が 41 文字", "INSERT INTO admin_logs (log_id, action, uid, created_at, expire_at) VALUES (?,?,?,?,?)", ["l", "a".repeat(41), "u", 1, 1]],
    ["view_pages の page_id が 63 文字", "INSERT INTO view_pages (page_id, title, created_at, updated_at) VALUES (?,?,?,?)", ["a".repeat(63), "t", 1, 1]],
    ["view_pages の page_id が 16 進でない", "INSERT INTO view_pages (page_id, title, created_at, updated_at) VALUES (?,?,?,?)", ["g".repeat(64), "t", 1, 1]],
    ["view_docs の doc_id が大文字", "INSERT INTO view_docs (page_id, doc_id, html, updated_at) VALUES (?,?,?,?)", [hex64, "ABCD1234", "<p></p>", 1]],
    ["view_page_private の doc_id が admin でない", "INSERT INTO view_page_private (page_id, doc_id, updated_at) VALUES (?,?,?)", [hex64, "other", 1]],
    ["contacts の kind が不正", "INSERT INTO contacts (contact_id, kind, product, message, created_at) VALUES (?,?,?,?,?)", ["c", "praise", "hub", "Hello!", 1]],
    ["contacts の message が 4 文字", "INSERT INTO contacts (contact_id, kind, product, message, created_at) VALUES (?,?,?,?,?)", ["c", "question", "hub", "abcd", 1]],
    ["contacts の status が不正", "INSERT INTO contacts (contact_id, kind, product, message, status, created_at) VALUES (?,?,?,?,?,?)", ["c", "question", "hub", "Hello!", "closed", 1]],
    ["hub_identities の status が不正", "INSERT INTO hub_identities (identity_uid, status, created_at, updated_at) VALUES (?,?,?,?)", ["i", "blocked", 1, 1]],
    ["hub_identities の email が大文字", "INSERT INTO hub_identities (identity_uid, email, created_at, updated_at) VALUES (?,?,?,?)", ["i", "A@example.com", 1, 1]]
  ];

  // 念のため: 有効な行で CHECK に引っかからないことを 1 件で確認（上の VALID と同じ形）
  ok("INSERT INTO accounts (uid, terms_agreed_at, created_at, region) VALUES (?,?,?,?)", ["good", 1, 1, "global"]);

  for (const [label, sql, params] of BAD) {
    assert.throws(() => db.prepare(sql).run(...params), /CHECK constraint failed/, label);
    passed++;
  }

  db.close();
  console.log(`ok 3. CHECK ${BAD.length} 本が悪い値を弾く（Firestore ルールの条件に対応）`);
}

// ---------- 4. housekeeping.sql の 9 本 ----------
{
  const db = openDb();
  const now = Date.now();
  const HOUR = 3600000, DAY = 86400000;
  const insert = (sql, params) => db.prepare(sql).run(...params);
  const IDs = (sql, ...params) => names(db.prepare(sql).all(...params), "id").sort();

  // contacts: 1 年（expire_at）
  insert("INSERT INTO contacts (contact_id, kind, product, message, created_at, expire_at) VALUES (?,?,?,?,?,?)", ["c_old", "question", "hub", "Hello!", now, now - 1000]);
  insert("INSERT INTO contacts (contact_id, kind, product, message, created_at, expire_at) VALUES (?,?,?,?,?,?)", ["c_new", "question", "hub", "Hello!", now, now + DAY]);
  insert("INSERT INTO contacts (contact_id, kind, product, message, created_at, expire_at) VALUES (?,?,?,?,?,?)", ["c_null", "question", "hub", "Hello!", now, null]);

  // hub_access_logs: 1 年（created_at）
  const log = "INSERT INTO hub_access_logs (log_id, uuid, page, status, created_at, expire_at) VALUES (?,?,?,?,?,?)";
  const uuid = "12345678-1234-1234-1234-123456789abc";
  insert(log, ["l_old", uuid, "https://sk-hub.jp/", "normal", now - 366 * DAY, now + DAY]);      // created が 1 年超 → 消す（expire_at が未来でも）
  insert(log, ["l_new", uuid, "https://sk-hub.jp/", "normal", now - 364 * DAY, now + DAY]);      // 1 年未満 → 残す
  insert(log, ["l_nullexp", uuid, "https://sk-hub.jp/", "normal", now - 366 * DAY, null]);       // expire_at なしでも created_at で消す

  // admin_logs: expire_at
  const al = "INSERT INTO admin_logs (log_id, action, uid, created_at, expire_at) VALUES (?,?,?,?,?)";
  insert(al, ["a_old", "x", "u", now - 400 * DAY, now - 1000]);
  insert(al, ["a_new", "x", "u", now - 400 * DAY, now + DAY]);

  // pairing_codes: 期限から 1 時間（grace）
  const pc = "INSERT INTO pairing_codes (code, owner_uid, created_at, expires_at) VALUES (?,?,?,?)";
  insert(pc, ["AAAA2345", "u", now, now - HOUR - 1000]); // 1 時間超 → 消す
  insert(pc, ["AAAA2346", "u", now, now - HOUR + 60000]); // 期限切れだが 1 時間以内 → 残す
  insert(pc, ["AAAA2347", "u", now, now + HOUR]); // 有効 → 残す

  // team_invites: 期限から 1 時間
  const ti = "INSERT INTO team_invites (code, team_id, created_at, expires_at) VALUES (?,?,?,?)";
  insert(ti, ["BBBB2345", "u", now, now - HOUR - 1000]);
  insert(ti, ["BBBB2346", "u", now, now - HOUR + 60000]);

  // requests: 返事から 7 日（decided_at）／30 日（created_at）
  const rq = "INSERT INTO requests (request_id, owner_uid, device_id, status, decided_at, created_at) VALUES (?,?,?,?,?,?)";
  insert(rq, ["r_dec_old", "u", "d", "approved", now - 8 * DAY, now - 8 * DAY]);   // 返事から 7 日超 → 消す
  insert(rq, ["r_dec_new", "u", "d", "approved", now - 6 * DAY, now - 20 * DAY]);   // 返事から 6 日 → 残す
  insert(rq, ["r_pend_old", "u", "d", "pending", null, now - 31 * DAY]);            // 30 日超 → 消す（requestsOld）
  insert(rq, ["r_pend_new", "u", "d", "pending", null, now - 29 * DAY]);            // 29 日 → 残す
  insert(rq, ["r_dec_recent_but_old", "u", "d", "approved", now - 2 * DAY, now - 31 * DAY]); // 返事は最近でも送信が 30 日超 → 消す

  // devices: reported_last_seen_at から 1 年
  const dv = "INSERT INTO devices (device_id, owner_uid, pairing_code, paired_at, reported_last_seen_at) VALUES (?,?,?,?,?)";
  insert(dv, ["d_old", "u", "AAAA2345", now, now - 366 * DAY]);
  insert(dv, ["d_new", "u", "AAAA2345", now, now - 364 * DAY]);
  insert(dv, ["d_null", "u", "AAAA2345", now, null]);

  // timetable_invites: 期限切れ（grace なし）
  const tvi = "INSERT INTO timetable_invites (code, tid, owner_uid, expires_at, created_at) VALUES (?,?,?,?,?)";
  insert(tvi, ["INVITE01", "t", "u", now - 1000, now - DAY]);
  insert(tvi, ["INVITE02", "t", "u", now + HOUR, now]);

  db.exec(housekeepingSql);

  eq(IDs("SELECT contact_id AS id FROM contacts ORDER BY contact_id"), ["c_new", "c_null"], "contacts: expire_at の期限切れだけ消す");
  eq(IDs("SELECT log_id AS id FROM hub_access_logs ORDER BY log_id"), ["l_new"], "hub_access_logs: created_at が 1 年超だけ消す");
  eq(IDs("SELECT log_id AS id FROM admin_logs ORDER BY log_id"), ["a_new"], "admin_logs: expire_at の期限切れだけ消す");
  eq(IDs("SELECT code AS id FROM pairing_codes ORDER BY code"), ["AAAA2346", "AAAA2347"], "pairing_codes: 期限から 1 時間超だけ消す");
  eq(IDs("SELECT code AS id FROM team_invites ORDER BY code"), ["BBBB2346"], "team_invites: 期限から 1 時間超だけ消す");
  eq(IDs("SELECT request_id AS id FROM requests ORDER BY request_id"), ["r_dec_new", "r_pend_new"], "requests: 返事から 7 日超と送信から 30 日超だけ消す");
  eq(IDs("SELECT device_id AS id FROM devices ORDER BY device_id"), ["d_new", "d_null"], "devices: 最後の報告から 1 年超だけ消す");
  eq(IDs("SELECT code AS id FROM timetable_invites ORDER BY code"), ["INVITE02"], "timetable_invites: 期限切れだけ消す");

  db.close();
  console.log("ok 4. housekeeping.sql の 9 本が期限切れだけを消す");
}

// ---------- 4-b. 1 回 400 行まで（残りは次の実行で） ----------
{
  const db = openDb();
  const now = Date.now();
  const ins = db.prepare("INSERT INTO pairing_codes (code, owner_uid, created_at, expires_at) VALUES (?,?,?,?)");
  const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const code = (n) => {
    let s = "";
    for (let i = 0; i < 8; i++) { s = ALPHABET[n % 32] + s; n = Math.floor(n / 32); }
    return s;
  };
  db.exec("BEGIN");
  for (let i = 0; i < 450; i++) ins.run(code(i), "u", now, now - 3600000 - 1000);
  db.exec("COMMIT");
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM pairing_codes").get().n;

  db.exec(housekeepingSql);
  eq(count(), 50, "1 回目の掃除で 400 行だけ消える（450 → 50）");
  db.exec(housekeepingSql);
  eq(count(), 0, "2 回目で残り 50 行が消える");
  db.close();
  console.log("ok 4-b. 掃除は 1 回 400 行まで（450 行 → 50 行 → 0 行）");
}

// ---------- 5. 掃除の条件が索引を使う ----------
{
  const db = openDb();
  const NOW = "CAST(strftime('%s', 'now') AS INTEGER) * 1000";
  const LOOKUPS = [
    ["contacts", `SELECT rowid FROM contacts WHERE expire_at < ${NOW} LIMIT 400`],
    ["hub_access_logs", `SELECT rowid FROM hub_access_logs WHERE created_at < ${NOW} - 31536000000 LIMIT 400`],
    ["admin_logs", `SELECT rowid FROM admin_logs WHERE expire_at < ${NOW} LIMIT 400`],
    ["pairing_codes", `SELECT rowid FROM pairing_codes WHERE expires_at < ${NOW} - 3600000 LIMIT 400`],
    ["team_invites", `SELECT rowid FROM team_invites WHERE expires_at < ${NOW} - 3600000 LIMIT 400`],
    ["requests(decided_at)", `SELECT rowid FROM requests WHERE decided_at < ${NOW} - 604800000 LIMIT 400`],
    ["requests(created_at)", `SELECT rowid FROM requests WHERE created_at < ${NOW} - 2592000000 LIMIT 400`],
    ["devices", `SELECT rowid FROM devices WHERE reported_last_seen_at < ${NOW} - 31536000000 LIMIT 400`],
    ["timetable_invites", `SELECT rowid FROM timetable_invites WHERE expires_at < ${NOW} LIMIT 400`]
  ];
  for (const [label, sql] of LOOKUPS) {
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail).join(" | ");
    check(/USING (COVERING )?INDEX/.test(plan), `${label} の掃除が索引を使う: ${plan}`);
  }
  db.close();
  console.log(`ok 5. 掃除 9 本の条件がすべて索引を使う`);
}

console.log(`\nALL PASSED (${passed} checks)`);
