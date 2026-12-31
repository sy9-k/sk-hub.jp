#!/usr/bin/env node
// SK Hub Data（Cloudflare D1: sk-hub-data）— Firestore → D1 / KV の ETL（Phase 3-C、2026-12-30）
//
//   読み取り専用: Firestore（y-filter-systems）は GET / runQuery / runAggregationQuery の読み取りだけ。
//   書き込み先（--apply のときだけ）: Cloudflare メインアカウント 5bb201dc8251c0c7d7c7d8bd2a159664 の
//     D1 `sk-hub-data`（b179836a-6720-45b9-95ee-970d7d6655dd）と KV `sk-hub-config`（1c0fbdf1d69448cf98f0045b21bf93a0）。
//     Artichoke-DG 側には絶対に書かない（--apply の冒頭でアカウント・D1 名・KV 名を照合する）。
//
//   既定は --dry-run（何も書き込まない）:
//     ・Firestore を読んで :memory: の SQLite（schema.sql 適用済み）へ全件流し込み、
//       表ごとの投入件数を INVENTORY.md の実測（7,431 件＋派生の team_members）と照合
//     ・PK 重複 / CHECK 違反 / NOT NULL 違反 / 型変換エラー を記録（0 件であること）
//     ・KV 3 文書（config/billing・config/maintenance・config/categories）の JSON 生成とバイト数
//     ・housekeeping.sql が投入後のデータでエラーなく動くこと（表ごとの削除件数）
//   値を標準出力・ログ・ファイルには出さない（表名・フィールド名・型・件数・バイト数だけ）。
//   生データはメモリ上にだけ持つ（ディスクには保存しない）。
//
// 使い方:
//   FIREBASE_SERVICE_ACCOUNT_JSON=... node _workers/hub-data/scripts/etl.mjs --dry-run
//   FIREBASE_SERVICE_ACCOUNT_JSON=... CLOUDFLARE_API_TOKEN=... node _workers/hub-data/scripts/etl.mjs --apply
//     --apply は先に --dry-run と同じ検証を行い、エラー 0 件のときだけ書き込む。
//     対象 D1 の表が空でないときは中止する（消してから入れ直すなら --truncate を付ける）。
//
// 移さないもの: articles（sk-support-chat D1 に移行済み）・karaokeRooms・accounts/*/search3958/*/items。
// viewPages/*/private/* の password は移行時に破棄（列が無い。読んでも行に入れない）。

import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite"; // Node 22.13 以降（test.mjs と同じ）

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER_DIR = path.resolve(HERE, "..");

// ---------- 定数 ----------

export const PROJECT = "y-filter-systems";
export const DATABASE = "(default)";
const FS_DOCS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/${DATABASE}/documents`;
const FS_RUNQ = `${FS_DOCS}:runQuery`;
const FS_AGG = `${FS_DOCS}:runAggregationQuery`;
const TOKEN_URI = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/datastore";

// --apply の書き込み先（メインアカウント。wrangler whoami で確認済みの値）
export const MAIN_ACCOUNT_ID = "5bb201dc8251c0c7d7c7d8bd2a159664";
export const D1_NAME = "sk-hub-data";
export const D1_ID = "b179836a-6720-45b9-95ee-970d7d6655dd";
export const KV_NAME = "sk-hub-config";
export const KV_ID = "1c0fbdf1d69448cf98f0045b21bf93a0";
const CF_API = "https://api.cloudflare.com/client/v4";

// D1 の 1 文あたりバインド上限（Cloudflare の limits）
export const BIND_LIMIT = 100;

// 読み込むルートコレクション（存在してもしなくてもよい）
export const ROOT_COLLECTIONS = [
  "accounts", "studyTeacherApps", "studyTeachers", "studyContentEditors", "studySkContent", "studySkDrafts",
  "studyJoinCodes", "studyAdmins", "studyStaffCodes", "studySchools", "studyClasses", "timetableInbox",
  "timetableInvites", "timetables", "teams", "teamInvites", "pairingCodes", "windowsLogons", "devices",
  "requests", "config", "categoryHistory", "hub_access_logs", "hub_blocklist", "hub_entitlements",
  "hub_subscriptions", "hub_billing_events", "hub_invites", "hub_waitlist", "adminLogs", "viewPages",
  "contacts", "hub_identities"
];
// 移さないルートコレクション（読み取り対象外。件数だけ集計して報告）
export const SKIPPED_ROOTS = ["articles", "karaokeRooms"];

// サブコレクションは collection group で読む（中間 doc の無い search3958/*/items もこれで拾えるが、それは移さない）
export const GROUP_COLLECTIONS = [
  "notices", "maluWords", "malu", "nagi", "studyRecords", "studyStaff", "studyOrgs", "toolbox",
  "studyClasses", "people", "secret", "classes", "staff", "teachers", "enrollments", "members",
  "profiles", "announcements", "assignments", "submissions", "grades", "joins", "private", "backups", "docs"
];
// 移さないサブコレクション（collection group で出てきたら数えるだけ。表は作らない）
const SKIPPED_GROUPS = new Set(["search3958", "items"]);

// KV へ移す config の 3 文書と、必須キー（名前だけ確認）
export const KV_KEYS = {
  "config/billing": ["publicOpen", "updatedAt", "updatedBy"],
  "config/maintenance": ["active", "close", "level", "message", "services", "startsAt", "endsAt", "updatedAt", "updatedBy", "items"],
  "config/categories": ["json", "version", "updatedAt", "updatedBy"]
};

// 期待行数（README §2 / INVENTORY.md の実測。team_members は teams からの派生なので null）
export const EXPECTED_COUNTS = {
  accounts: 25, notices: 30, malu_words: 0, malu_history: 1, nagi_data: 4, study_records: 16,
  study_class_links: 4, study_staff_links: 2, study_org_links: 6, toolbox_docs: 39, toolbox_keys: 7,
  study_teacher_apps: 1, study_teachers: 1, study_content_editors: 1, study_sk_content: 0, study_sk_drafts: 0,
  study_join_codes: 22, study_admins: 2, study_staff_codes: 3, study_schools: 1, study_people: 15,
  study_people_codes: 9, study_people_classes: 14, study_school_staff: 1, study_classes: 3,
  study_class_teachers: 2, study_class_enrollments: 12, study_class_members: 4, study_class_profiles: 9,
  study_announcements: 0, study_assignments: 13, study_submissions: 10, study_grades: 0,
  timetable_inbox: 13, timetable_invites: 4, timetables: 1, timetable_joins: 10, timetable_private: 1,
  teams: 4, team_members: null, team_backups: 1, team_invites: 0, pairing_codes: 1, windows_logons: 3,
  devices: 2, requests: 0, config_developers: 1, category_history: 1, hub_access_logs: 6965,
  hub_blocklist: 0, hub_entitlements: 2, hub_subscriptions: 0, hub_billing_events: 0, hub_invites: 10,
  hub_waitlist: 7, admin_logs: 140, view_pages: 4, view_docs: 4, view_page_private: 4, contacts: 7,
  hub_identities: 2
};
export const EXPECTED_D1_TOTAL = 7444; // team_members を除く（2026-12-31 17:55 JST 実測の Firestore 件数）

// 投入する順番（外部キーは無いが、README §7 の推奨に合わせて hub_access_logs を最後に）
export const TABLE_ORDER = [
  "accounts", "notices", "malu_words", "malu_history", "nagi_data", "study_records", "study_class_links",
  "study_staff_links", "study_org_links", "toolbox_docs", "toolbox_keys", "study_teacher_apps", "study_teachers",
  "study_content_editors", "study_sk_content", "study_sk_drafts", "study_join_codes", "study_admins",
  "study_staff_codes", "study_schools", "study_people", "study_people_codes", "study_people_classes",
  "study_school_staff", "study_classes", "study_class_teachers", "study_class_enrollments", "study_class_members",
  "study_class_profiles", "study_announcements", "study_assignments", "study_submissions", "study_grades",
  "timetable_inbox", "timetable_invites", "timetables", "timetable_joins", "timetable_private", "teams",
  "team_members", "team_backups", "team_invites", "pairing_codes", "windows_logons", "devices", "requests",
  "config_developers", "category_history", "hub_entitlements", "hub_subscriptions", "hub_billing_events",
  "hub_invites", "hub_waitlist", "view_pages", "view_docs", "view_page_private", "contacts", "hub_identities",
  "hub_blocklist", "admin_logs", "hub_access_logs"
];

// 各表の列（schema.sql と同じ順）
export const COLUMNS = {
  accounts: ["uid", "terms_version", "terms_agreed_at", "created_at", "region", "profile_json", "settings_json", "services_json", "notices_seen_at", "seen_json"],
  notices: ["uid", "notice_id", "kind", "title", "body", "contact_id", "created_at"],
  malu_words: ["uid", "word_id", "word", "dictionary", "note", "added_at"],
  malu_history: ["uid", "items_json", "cleared_at", "updated_at"],
  nagi_data: ["uid", "sessions_json", "goal", "goal_updated_at", "updated_at"],
  study_records: ["uid", "ctx", "progress", "days", "tests", "updated_at"],
  study_class_links: ["uid", "class_id", "name", "teacher_name", "profile_id", "profile_name", "joined_at"],
  study_staff_links: ["uid", "school_id", "school_name", "joined_at"],
  study_org_links: ["uid", "school_id", "person_id", "role", "teacher_pid", "student_pid", "code", "joined_at"],
  toolbox_docs: ["uid", "doc_id", "v", "k", "z", "iv", "data", "updated_at"],
  toolbox_keys: ["uid", "v", "id", "salt", "iter", "iv", "check_hash", "created_at"],
  study_teacher_apps: ["uid", "name", "org", "purpose", "status", "created_at", "decided_at", "note"],
  study_teachers: ["uid", "name", "org", "approved_at", "approved_by", "code"],
  study_content_editors: ["uid", "name", "granted_at", "granted_by"],
  study_sk_content: ["doc_id", "kind", "ref", "deleted", "json", "title", "updated_at", "updated_by"],
  study_sk_drafts: ["doc_id", "kind", "ref", "deleted", "json", "title", "author", "author_name", "status", "updated_at"],
  study_join_codes: ["code", "owner_uid", "class_id", "class_name", "teacher_name", "profile_id", "profile_name", "school_id", "person_id", "person_name", "role", "school_name", "created_at"],
  study_admins: ["uid", "name", "org", "code", "created_at"],
  study_staff_codes: ["code", "role", "school_id", "school_name", "name", "owner_uid", "claimed_by", "claimed_at", "created_at"],
  study_schools: ["school_id", "owner_uid", "name", "created_at", "updated_at"],
  study_people: ["school_id", "person_id", "name", "role", "status", "note", "claimed_by", "claimed_at", "legacy_class_id", "legacy_staff", "created_at", "updated_at"],
  study_people_codes: ["school_id", "person_id", "code", "updated_at"],
  study_people_classes: ["school_id", "person_id", "class_id", "class_name", "role", "added_at"],
  study_school_staff: ["school_id", "uid", "name", "code", "joined_at"],
  study_classes: ["class_id", "owner_uid", "name", "teacher_name", "school_id", "school_name", "org_model", "join_code", "open", "created_at", "updated_at"],
  study_class_teachers: ["class_id", "pid", "person_id", "name", "added_by", "added_at"],
  study_class_enrollments: ["class_id", "pid", "person_id", "name", "slot_id", "added_by", "added_at"],
  study_class_members: ["class_id", "uid", "name", "code", "profile_id", "joined_at"],
  study_class_profiles: ["class_id", "profile_id", "name", "code", "claimed_by", "claimed_at", "created_at", "updated_at"],
  study_announcements: ["class_id", "nid", "title", "body", "pinned", "created_at", "updated_at"],
  study_assignments: ["class_id", "aid", "kind", "title", "due", "published", "results_open", "no_copy", "answer_key", "set_json", "test_json", "print_html", "print_exam", "print_minutes", "print_blanks", "created_at", "updated_at"],
  study_submissions: ["class_id", "aid", "sid", "name", "score_ok", "score_total", "score_pct", "data", "submitted_at", "updated_at"],
  study_grades: ["class_id", "aid", "sid", "ok", "total", "pct", "marks", "note", "graded_at"],
  timetable_inbox: ["email", "tids_json", "join_code", "updated_at"],
  timetable_invites: ["code", "tid", "title", "owner_uid", "expires_at", "created_at"],
  timetables: ["tid", "title", "json", "owner_uid", "updated_at"],
  timetable_joins: ["tid", "uid", "email", "name", "photo", "color", "code", "joined_at"],
  timetable_private: ["tid", "doc_id", "emails_json", "updated_at"],
  teams: ["team_id", "owner_uid", "created_at", "last_invite"],
  team_members: ["team_id", "uid", "email", "name", "joined_at"],
  team_backups: ["team_id", "device_id", "device_name", "settings_json", "extension_version", "saved_at"],
  team_invites: ["code", "team_id", "created_at", "expires_at"],
  pairing_codes: ["code", "owner_uid", "created_by", "mode", "created_at", "expires_at"],
  windows_logons: ["code", "pc_uid", "pc_name", "purpose", "status", "pc_key", "pc_key_id", "nonce", "signature", "uid", "key_id", "created_at", "decided_at"],
  devices: ["device_id", "owner_uid", "pairing_code", "name", "paired_at", "mode", "settings_json", "settings_rev", "settings_updated_at", "settings_updated_by", "reported_json", "reported_last_seen_at"],
  requests: ["request_id", "owner_uid", "device_id", "device_name", "url", "domain", "category", "message", "status", "kind", "minutes", "date", "created_at", "decided_at", "decided_by"],
  config_developers: ["id", "uids_json"],
  category_history: ["history_id", "json", "version", "saved_at", "saved_by"],
  hub_access_logs: ["log_id", "uuid", "page", "referrer", "user_agent", "language", "status", "created_at", "expire_at"],
  hub_blocklist: ["support_id", "reason", "created_at", "created_by"],
  hub_entitlements: ["uid", "plans_json", "flags_json", "updated_at"],
  hub_subscriptions: ["subscription_id", "owner_type", "owner_id", "plan", "interval", "currency", "status", "current_period_end", "cancel_at_period_end", "stripe_customer_id", "stripe_subscription_id", "updated_at", "updated_by"],
  hub_billing_events: ["event_id", "type", "livemode", "received_at", "uid", "subscription_id"],
  hub_invites: ["email", "products_json", "created_at", "created_by", "mailed_at"],
  hub_waitlist: ["entry_id", "product", "email", "created_at"],
  admin_logs: ["log_id", "action", "target", "detail", "uid", "created_at", "expire_at"],
  view_pages: ["page_id", "title", "note", "items_json", "enabled", "expires_at", "created_at", "updated_at"],
  view_docs: ["page_id", "doc_id", "html", "updated_at"],
  view_page_private: ["page_id", "doc_id", "memo", "updated_at"],
  contacts: ["contact_id", "kind", "product", "message", "email", "support_id", "user_agent", "language", "status", "uid", "via", "created_at", "handled_at", "replied_at", "expire_at"],
  hub_identities: ["identity_uid", "account_uid", "kind", "email", "email_verified", "status", "created_at", "updated_at", "last_sign_in_at"]
};

// ---------- Firestore の値のデコード（値はログに出さない） ----------

export function parseMs(iso) {
  if (typeof iso !== "string") return NaN;
  // Firestore の timestampValue は小数 6〜9 桁のことがある（例 2026-09-26T11:17:14.893647Z）
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/.exec(iso);
  if (!m) return Date.parse(iso);
  const frac = m[2] ? "." + (m[2] + "000").slice(0, 3) : "";
  return Date.parse(`${m[1]}${frac}${m[3]}`);
}

export function decodeValue(fv) {
  if (fv === null || fv === undefined) return null;
  if ("nullValue" in fv) return null;
  if ("booleanValue" in fv) return fv.booleanValue === true;
  if ("integerValue" in fv) return Number(fv.integerValue);
  if ("doubleValue" in fv) {
    const n = Number(fv.doubleValue);
    return Number.isFinite(n) ? n : null;
  }
  if ("timestampValue" in fv) return parseMs(fv.timestampValue);
  if ("stringValue" in fv) return fv.stringValue;
  if ("bytesValue" in fv) return Buffer.from(fv.bytesValue, "base64");
  if ("referenceValue" in fv) return fv.referenceValue;
  if ("arrayValue" in fv) return (fv.arrayValue.values || []).map(decodeValue);
  if ("mapValue" in fv) return decodeFields(fv.mapValue.fields || {});
  if ("geoPointValue" in fv) return fv.geoPointValue;
  return null;
}

export function decodeFields(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = decodeValue(v);
  return out;
}

// ---------- 型エラー（値ではなく、表・フィールド名・型だけを持つ） ----------

export class ConversionError extends Error {
  constructor(table, field, expected, got) {
    super(`${table}.${field}: expected ${expected}, got ${got}`);
    this.table = table;
    this.field = field;
    this.expected = expected;
    this.got = got;
  }
}

export function typeName(v) {
  if (v === null) return "null";
  if (v === undefined) return "missing";
  if (Array.isArray(v)) return "array";
  if (Buffer.isBuffer(v)) return "bytes";
  return typeof v;
}

function makeAccessor(table) {
  const str = (o, k, def) => {
    const v = o[k];
    if (v === undefined || v === null) {
      if (def === undefined) throw new ConversionError(table, k, "string", typeName(v));
      return def;
    }
    if (typeof v !== "string") throw new ConversionError(table, k, "string", typeName(v));
    return v;
  };
  const num = (o, k, def) => {
    const v = o[k];
    if (v === undefined || v === null) {
      if (def === undefined) throw new ConversionError(table, k, "number", typeName(v));
      return def;
    }
    if (typeof v !== "number" || !Number.isFinite(v)) throw new ConversionError(table, k, "number", typeName(v));
    return v;
  };
  const b01 = (o, k, def) => {
    const v = o[k];
    if (v === undefined || v === null) {
      if (def === undefined) throw new ConversionError(table, k, "boolean", typeName(v));
      return def;
    }
    if (typeof v !== "boolean") throw new ConversionError(table, k, "boolean", typeName(v));
    return v ? 1 : 0;
  };
  const buf = (o, k, def) => {
    const v = o[k];
    if (v === undefined || v === null) {
      if (def === undefined) throw new ConversionError(table, k, "bytes", typeName(v));
      return def;
    }
    if (!Buffer.isBuffer(v)) throw new ConversionError(table, k, "bytes", typeName(v));
    return v;
  };
  const json = (o, k, def = null) => {
    const v = o[k];
    if (v === undefined || v === null) return def;
    return JSON.stringify(v);
  };
  return { str, num, b01, buf, json };
}

// ---------- パス ----------

export function pathInfo(docName) {
  const marker = "/documents/";
  const i = String(docName).indexOf(marker);
  const rest = i >= 0 ? String(docName).slice(i + marker.length) : String(docName);
  const seg = rest.split("/");
  const ids = [];
  const pat = [];
  for (let k = 0; k < seg.length; k++) {
    if (k % 2 === 0) pat.push(seg[k]);
    else { pat.push("*"); ids.push(seg[k]); }
  }
  let pattern = pat.join("/");
  if (pattern.endsWith("/*")) pattern = pattern.slice(0, -2); // 根のコレクションは末尾の /* を付けない（例 accounts）
  return { pattern, ids };
}

function row(table, values) {
  const cols = COLUMNS[table];
  if (!cols) throw new Error(`unknown table: ${table}`);
  if (values.length !== cols.length) throw new Error(`column count mismatch: ${table} expected ${cols.length} got ${values.length}`);
  return { table, values };
}

// 1 つの Firestore doc → { pattern, rows: [{table, values}], kv: {key, value} | null, unmapped?: true }
export function mapDoc(doc) {
  const { pattern, ids } = pathInfo(doc.name);
  const f = decodeFields(doc.fields || {});
  const docId = ids[ids.length - 1];

  switch (pattern) {
    // ---------- A. アカウント・個人データ ----------
    case "accounts": {
      const a = makeAccessor("accounts");
      return { pattern, kv: null, rows: [row("accounts", [
        docId,
        a.str(f, "termsVersion", ""),
        a.num(f, "termsAgreedAt"),
        a.num(f, "createdAt"),
        a.str(f, "region", null),
        a.json(f, "profile", null),
        a.json(f, "settings", null),
        a.json(f, "services", null),
        a.num(f, "noticesSeenAt", null),
        a.json(f, "seen", null)
      ])] };
    }
    case "accounts/*/notices": {
      const a = makeAccessor("notices");
      return { pattern, kv: null, rows: [row("notices", [
        ids[0], docId, a.str(f, "kind"), a.str(f, "title"), a.str(f, "body"),
        a.str(f, "contactId", null), a.num(f, "createdAt")
      ])] };
    }
    case "accounts/*/maluWords": {
      const a = makeAccessor("malu_words");
      return { pattern, kv: null, rows: [row("malu_words", [
        ids[0], docId, a.str(f, "word"), a.str(f, "dictionary", ""), a.str(f, "note", null), a.num(f, "addedAt")
      ])] };
    }
    case "accounts/*/malu": {
      const a = makeAccessor("malu_history");
      return { pattern, kv: null, rows: [row("malu_history", [
        ids[0], a.json(f, "items", "[]"), a.num(f, "clearedAt"), a.num(f, "updatedAt")
      ])] };
    }
    case "accounts/*/nagi": {
      const a = makeAccessor("nagi_data");
      return { pattern, kv: null, rows: [row("nagi_data", [
        ids[0], a.json(f, "sessions", "[]"), a.num(f, "goal", 0), a.num(f, "goalUpdatedAt", 0), a.num(f, "updatedAt")
      ])] };
    }
    case "accounts/*/studyRecords": {
      const a = makeAccessor("study_records");
      return { pattern, kv: null, rows: [row("study_records", [
        ids[0], docId, a.str(f, "progress", "{}"), a.str(f, "days", "{}"), a.str(f, "tests", "[]"), a.num(f, "updatedAt")
      ])] };
    }
    case "accounts/*/studyClasses": {
      const a = makeAccessor("study_class_links");
      return { pattern, kv: null, rows: [row("study_class_links", [
        ids[0], docId, a.str(f, "name", ""), a.str(f, "teacherName", ""), a.str(f, "profileId", null),
        a.str(f, "profileName", null), a.num(f, "joinedAt")
      ])] };
    }
    case "accounts/*/studyStaff": {
      const a = makeAccessor("study_staff_links");
      return { pattern, kv: null, rows: [row("study_staff_links", [
        ids[0], docId, a.str(f, "schoolName", ""), a.num(f, "joinedAt")
      ])] };
    }
    case "accounts/*/studyOrgs": {
      const a = makeAccessor("study_org_links");
      return { pattern, kv: null, rows: [row("study_org_links", [
        ids[0], docId, a.str(f, "personId"), a.str(f, "role"), a.str(f, "teacherPid", null),
        a.str(f, "studentPid", null), a.str(f, "code", null), a.num(f, "joinedAt")
      ])] };
    }
    case "accounts/*/toolbox": {
      // 鍵メタ（salt / iter / check / id）がある doc → toolbox_keys、それ以外 → toolbox_docs
      if ("salt" in f || "check" in f || "iter" in f) {
        const a = makeAccessor("toolbox_keys");
        return { pattern, kv: null, rows: [row("toolbox_keys", [
          ids[0], a.num(f, "v"), a.str(f, "id"), a.buf(f, "salt"), a.num(f, "iter"), a.buf(f, "iv"),
          a.buf(f, "check"), a.num(f, "createdAt")
        ])] };
      }
      const a = makeAccessor("toolbox_docs");
      return { pattern, kv: null, rows: [row("toolbox_docs", [
        ids[0], docId, a.num(f, "v"), a.str(f, "k"), a.b01(f, "z", 0), a.buf(f, "iv"), a.buf(f, "data"), a.num(f, "updatedAt")
      ])] };
    }

    // ---------- B. SK Study ----------
    case "studyTeacherApps": {
      const a = makeAccessor("study_teacher_apps");
      return { pattern, kv: null, rows: [row("study_teacher_apps", [
        docId, a.str(f, "name"), a.str(f, "org", ""), a.str(f, "purpose", ""),
        a.str(f, "status", "pending"), a.num(f, "createdAt"), a.num(f, "decidedAt", null), a.str(f, "note", null)
      ])] };
    }
    case "studyTeachers": {
      const a = makeAccessor("study_teachers");
      return { pattern, kv: null, rows: [row("study_teachers", [
        docId, a.str(f, "name"), a.str(f, "org", ""), a.num(f, "approvedAt"), a.str(f, "approvedBy"), a.str(f, "code", null)
      ])] };
    }
    case "studyContentEditors": {
      const a = makeAccessor("study_content_editors");
      return { pattern, kv: null, rows: [row("study_content_editors", [
        docId, a.str(f, "name"), a.num(f, "grantedAt"), a.str(f, "grantedBy")
      ])] };
    }
    case "studySkContent": {
      const a = makeAccessor("study_sk_content");
      const [kind, ...rest] = docId.split("__");
      return { pattern, kv: null, rows: [row("study_sk_content", [
        docId, kind, rest.join("__"), a.b01(f, "deleted", 0), a.str(f, "json", ""), a.str(f, "title", ""),
        a.num(f, "updatedAt"), a.str(f, "updatedBy")
      ])] };
    }
    case "studySkDrafts": {
      const a = makeAccessor("study_sk_drafts");
      const [kind, ...rest] = docId.split("__");
      return { pattern, kv: null, rows: [row("study_sk_drafts", [
        docId, kind, rest.join("__"), a.b01(f, "deleted", 0), a.str(f, "json", ""), a.str(f, "title", ""),
        a.str(f, "author"), a.str(f, "authorName", ""), a.str(f, "status", "pending"), a.num(f, "updatedAt")
      ])] };
    }
    case "studyJoinCodes": {
      const a = makeAccessor("study_join_codes");
      return { pattern, kv: null, rows: [row("study_join_codes", [
        docId, a.str(f, "ownerUid"), a.str(f, "classId", null), a.str(f, "className", null),
        a.str(f, "teacherName", null), a.str(f, "profileId", null), a.str(f, "profileName", null),
        a.str(f, "schoolId", null), a.str(f, "personId", null), a.str(f, "personName", null),
        a.str(f, "role", null), a.str(f, "schoolName", null), a.num(f, "createdAt")
      ])] };
    }
    case "studyAdmins": {
      const a = makeAccessor("study_admins");
      return { pattern, kv: null, rows: [row("study_admins", [
        docId, a.str(f, "name"), a.str(f, "org", ""), a.str(f, "code", null), a.num(f, "createdAt")
      ])] };
    }
    case "studyStaffCodes": {
      const a = makeAccessor("study_staff_codes");
      return { pattern, kv: null, rows: [row("study_staff_codes", [
        docId, a.str(f, "role"), a.str(f, "schoolId", null), a.str(f, "schoolName", null), a.str(f, "name"),
        a.str(f, "ownerUid"), a.str(f, "claimedBy", null), a.num(f, "claimedAt", null), a.num(f, "createdAt")
      ])] };
    }
    case "studySchools": {
      const a = makeAccessor("study_schools");
      return { pattern, kv: null, rows: [row("study_schools", [
        docId, a.str(f, "ownerUid"), a.str(f, "name"), a.num(f, "createdAt"), a.num(f, "updatedAt")
      ])] };
    }
    case "studySchools/*/people": {
      const a = makeAccessor("study_people");
      return { pattern, kv: null, rows: [row("study_people", [
        ids[0], docId, a.str(f, "name"), a.str(f, "role"), a.str(f, "status", "active"), a.str(f, "note", ""),
        a.str(f, "claimedBy", null), a.num(f, "claimedAt", null), a.str(f, "legacyClassId", null),
        a.b01(f, "legacyStaff", null), a.num(f, "createdAt"), a.num(f, "updatedAt")
      ])] };
    }
    case "studySchools/*/people/*/secret": {
      const a = makeAccessor("study_people_codes");
      return { pattern, kv: null, rows: [row("study_people_codes", [
        ids[0], ids[1], a.str(f, "code"), a.num(f, "updatedAt")
      ])] };
    }
    case "studySchools/*/people/*/classes": {
      const a = makeAccessor("study_people_classes");
      return { pattern, kv: null, rows: [row("study_people_classes", [
        ids[0], ids[1], docId, a.str(f, "className"), a.str(f, "role"), a.num(f, "addedAt")
      ])] };
    }
    case "studySchools/*/staff": {
      const a = makeAccessor("study_school_staff");
      return { pattern, kv: null, rows: [row("study_school_staff", [
        ids[0], docId, a.str(f, "name"), a.str(f, "code"), a.num(f, "joinedAt")
      ])] };
    }
    case "studyClasses": {
      const a = makeAccessor("study_classes");
      return { pattern, kv: null, rows: [row("study_classes", [
        docId, a.str(f, "ownerUid"), a.str(f, "name"), a.str(f, "teacherName", ""), a.str(f, "schoolId", null),
        a.str(f, "schoolName", null), a.b01(f, "orgModel", null), a.str(f, "joinCode", null),
        a.b01(f, "open", null), a.num(f, "createdAt"), a.num(f, "updatedAt")
      ])] };
    }
    case "studyClasses/*/teachers": {
      const a = makeAccessor("study_class_teachers");
      return { pattern, kv: null, rows: [row("study_class_teachers", [
        ids[0], docId, a.str(f, "personId"), a.str(f, "name"), a.str(f, "addedBy"), a.num(f, "addedAt")
      ])] };
    }
    case "studyClasses/*/enrollments": {
      const a = makeAccessor("study_class_enrollments");
      return { pattern, kv: null, rows: [row("study_class_enrollments", [
        ids[0], docId, a.str(f, "personId"), a.str(f, "name"), a.str(f, "slotId", null), a.str(f, "addedBy"), a.num(f, "addedAt")
      ])] };
    }
    case "studyClasses/*/members": {
      const a = makeAccessor("study_class_members");
      return { pattern, kv: null, rows: [row("study_class_members", [
        ids[0], docId, a.str(f, "name"), a.str(f, "code"), a.str(f, "profileId", null), a.num(f, "joinedAt")
      ])] };
    }
    case "studyClasses/*/profiles": {
      const a = makeAccessor("study_class_profiles");
      return { pattern, kv: null, rows: [row("study_class_profiles", [
        ids[0], docId, a.str(f, "name"), a.str(f, "code"), a.str(f, "claimedBy", null),
        a.num(f, "claimedAt", null), a.num(f, "createdAt"), a.num(f, "updatedAt")
      ])] };
    }
    case "studyClasses/*/announcements": {
      const a = makeAccessor("study_announcements");
      return { pattern, kv: null, rows: [row("study_announcements", [
        ids[0], docId, a.str(f, "title"), a.str(f, "body", ""), a.b01(f, "pinned", 0), a.num(f, "createdAt"), a.num(f, "updatedAt")
      ])] };
    }
    case "studyClasses/*/assignments": {
      const a = makeAccessor("study_assignments");
      const p = (f.print && typeof f.print === "object") ? f.print : null;
      const hasHtml = !!(p && typeof p.html === "string");
      return { pattern, kv: null, rows: [row("study_assignments", [
        ids[0], docId, a.str(f, "kind"), a.str(f, "title"), a.num(f, "due", null), a.b01(f, "published", 0),
        a.b01(f, "resultsOpen", 0), a.b01(f, "noCopy", null), a.str(f, "answerKey", null),
        a.json(f, "set", null), a.json(f, "test", null),
        hasHtml ? p.html : null,
        hasHtml ? (typeof p.exam === "boolean" ? (p.exam ? 1 : 0) : null) : null,
        hasHtml ? (typeof p.minutes === "number" ? p.minutes : null) : null,
        hasHtml ? (typeof p.blanks === "number" ? p.blanks : null) : null,
        a.num(f, "createdAt"), a.num(f, "updatedAt")
      ])] };
    }
    case "studyClasses/*/assignments/*/submissions": {
      const a = makeAccessor("study_submissions");
      const sc = (f.score && typeof f.score === "object") ? f.score : {};
      const snum = (k) => (typeof sc[k] === "number" && Number.isFinite(sc[k])) ? sc[k] : 0;
      return { pattern, kv: null, rows: [row("study_submissions", [
        ids[0], ids[1], docId, a.str(f, "name"), snum("ok"), snum("total"), snum("pct"),
        a.str(f, "data", ""), a.num(f, "submittedAt"), a.num(f, "updatedAt")
      ])] };
    }
    case "studyClasses/*/assignments/*/grades": {
      const a = makeAccessor("study_grades");
      const marks = typeof f.marks === "string" ? f.marks : (f.marks === undefined || f.marks === null ? "{}" : JSON.stringify(f.marks));
      return { pattern, kv: null, rows: [row("study_grades", [
        ids[0], ids[1], docId, a.num(f, "ok"), a.num(f, "total"), a.num(f, "pct"),
        marks, a.str(f, "note", ""), a.num(f, "gradedAt")
      ])] };
    }

    // ---------- C. 時間割・端末・Windows ----------
    case "timetableInbox": {
      const a = makeAccessor("timetable_inbox");
      return { pattern, kv: null, rows: [row("timetable_inbox", [
        docId, a.json(f, "tids", "[]"), a.str(f, "joinCode", null), a.num(f, "updatedAt")
      ])] };
    }
    case "timetableInvites": {
      const a = makeAccessor("timetable_invites");
      return { pattern, kv: null, rows: [row("timetable_invites", [
        docId, a.str(f, "tid"), a.str(f, "title", ""), a.str(f, "ownerUid"), a.num(f, "expiresAt"), a.num(f, "createdAt")
      ])] };
    }
    case "timetables": {
      const a = makeAccessor("timetables");
      return { pattern, kv: null, rows: [row("timetables", [
        docId, a.str(f, "title", ""), a.str(f, "json", ""), a.str(f, "ownerUid"), a.num(f, "updatedAt")
      ])] };
    }
    case "timetables/*/joins": {
      const a = makeAccessor("timetable_joins");
      return { pattern, kv: null, rows: [row("timetable_joins", [
        ids[0], docId, a.str(f, "email", ""), a.str(f, "name", ""), a.str(f, "photo", ""),
        a.str(f, "color", ""), a.str(f, "code", ""), a.num(f, "joinedAt")
      ])] };
    }
    case "timetables/*/private": {
      const a = makeAccessor("timetable_private");
      return { pattern, kv: null, rows: [row("timetable_private", [
        ids[0], docId, a.json(f, "emails", "[]"), a.num(f, "updatedAt")
      ])] };
    }
    case "teams": {
      const a = makeAccessor("teams");
      const rows = [row("teams", [docId, a.str(f, "ownerUid"), a.num(f, "createdAt"), a.str(f, "lastInvite", null)])];
      // members[] と memberInfo{uid: {email, name, joinedAt}} → team_members に 1 人 1 行
      const members = Array.isArray(f.members) ? f.members.filter((x) => typeof x === "string") : [];
      const info = (f.memberInfo && typeof f.memberInfo === "object") ? f.memberInfo : {};
      const uids = [...new Set([...members, ...Object.keys(info)])];
      for (const uid of uids) {
        const mi = (info[uid] && typeof info[uid] === "object") ? info[uid] : {};
        const m = makeAccessor("team_members");
        rows.push(row("team_members", [
          docId, uid,
          m.str(mi, "email", ""),
          m.str(mi, "name", ""),
          m.num(mi, "joinedAt", null)
        ]));
      }
      return { pattern, kv: null, rows };
    }
    case "teams/*/backups": {
      const a = makeAccessor("team_backups");
      return { pattern, kv: null, rows: [row("team_backups", [
        ids[0], docId, a.str(f, "deviceName", ""), a.json(f, "settings", "{}"),
        a.str(f, "extensionVersion", null), a.num(f, "savedAt")
      ])] };
    }
    case "teamInvites": {
      const a = makeAccessor("team_invites");
      return { pattern, kv: null, rows: [row("team_invites", [
        docId, a.str(f, "teamId"), a.num(f, "createdAt"), a.num(f, "expiresAt")
      ])] };
    }
    case "pairingCodes": {
      const a = makeAccessor("pairing_codes");
      return { pattern, kv: null, rows: [row("pairing_codes", [
        docId, a.str(f, "ownerUid"), a.str(f, "createdBy", null), a.str(f, "mode", "managed"),
        a.num(f, "createdAt"), a.num(f, "expiresAt")
      ])] };
    }
    case "windowsLogons": {
      const a = makeAccessor("windows_logons");
      return { pattern, kv: null, rows: [row("windows_logons", [
        docId, a.str(f, "pcUid"), a.str(f, "pcName"), a.str(f, "purpose"), a.str(f, "status", "pending"),
        a.str(f, "pcKey", null), a.str(f, "pcKeyId", null), a.str(f, "nonce", null), a.str(f, "signature", null),
        a.str(f, "uid", null), a.str(f, "keyId", null), a.num(f, "createdAt"), a.num(f, "decidedAt", null)
      ])] };
    }
    case "devices": {
      const a = makeAccessor("devices");
      const reported = (f.reported && typeof f.reported === "object") ? f.reported : {};
      const lastSeen = (typeof reported.lastSeenAt === "number" && Number.isFinite(reported.lastSeenAt)) ? reported.lastSeenAt : null;
      return { pattern, kv: null, rows: [row("devices", [
        docId, a.str(f, "ownerUid"), a.str(f, "pairingCode"), a.str(f, "name", ""), a.num(f, "pairedAt"),
        a.str(f, "mode", "managed"), a.json(f, "settings", "{}"), a.num(f, "settingsRev", 0),
        a.num(f, "settingsUpdatedAt", null), a.str(f, "settingsUpdatedBy", null),
        a.json(f, "reported", "{}"), lastSeen
      ])] };
    }
    case "requests": {
      const a = makeAccessor("requests");
      return { pattern, kv: null, rows: [row("requests", [
        docId, a.str(f, "ownerUid"), a.str(f, "deviceId"), a.str(f, "deviceName", ""), a.str(f, "url", ""),
        a.str(f, "domain", ""), a.str(f, "category", ""), a.str(f, "message", ""), a.str(f, "status", "pending"),
        a.str(f, "kind", null), a.num(f, "minutes", null), a.str(f, "date", null),
        a.num(f, "createdAt"), a.num(f, "decidedAt", null), a.str(f, "decidedBy", null)
      ])] };
    }

    // ---------- D. 設定・ログ・コンテンツ・決済・その他 ----------
    case "config": {
      if (docId === "developers") {
        const a = makeAccessor("config_developers");
        return { pattern, kv: null, rows: [row("config_developers", [1, a.json(f, "uids", "[]")])] };
      }
      const key = `config/${docId}`;
      if (key in KV_KEYS) {
        // KV の値は Firestore のフィールド名（camelCase）のまま、Timestamp だけ ms の数値に直した JSON の素の object
        return { pattern, kv: { key, value: f }, rows: [] };
      }
      return { pattern: `${pattern}#${docId}`, kv: null, rows: [], unmapped: true };
    }
    case "categoryHistory": {
      const a = makeAccessor("category_history");
      return { pattern, kv: null, rows: [row("category_history", [
        docId, a.str(f, "json", ""), a.num(f, "version"), a.num(f, "savedAt"), a.str(f, "savedBy")
      ])] };
    }
    case "hub_access_logs": {
      const a = makeAccessor("hub_access_logs");
      return { pattern, kv: null, rows: [row("hub_access_logs", [
        docId, a.str(f, "uuid"), a.str(f, "page"), a.str(f, "referrer", ""), a.str(f, "userAgent", ""),
        a.str(f, "language", ""), a.str(f, "status"), a.num(f, "createdAt"), a.num(f, "expireAt", null)
      ])] };
    }
    case "hub_blocklist": {
      const a = makeAccessor("hub_blocklist");
      return { pattern, kv: null, rows: [row("hub_blocklist", [
        docId, a.str(f, "reason", ""), a.num(f, "createdAt", null), a.str(f, "createdBy", null)
      ])] };
    }
    case "hub_entitlements": {
      const a = makeAccessor("hub_entitlements");
      return { pattern, kv: null, rows: [row("hub_entitlements", [
        docId, a.json(f, "plans", "{}"), a.json(f, "flags", null), a.num(f, "updatedAt")
      ])] };
    }
    case "hub_subscriptions": {
      const a = makeAccessor("hub_subscriptions");
      return { pattern, kv: null, rows: [row("hub_subscriptions", [
        docId, a.str(f, "ownerType", "user"), a.str(f, "ownerId"), a.str(f, "plan", "plus"),
        a.str(f, "interval", "month"), a.str(f, "currency", "jpy"), a.str(f, "status", "active"),
        a.num(f, "currentPeriodEnd", null), a.b01(f, "cancelAtPeriodEnd", 0), a.str(f, "stripeCustomerId", ""),
        a.str(f, "stripeSubscriptionId", ""), a.num(f, "updatedAt"), a.str(f, "updatedBy", "")
      ])] };
    }
    case "hub_billing_events": {
      const a = makeAccessor("hub_billing_events");
      return { pattern, kv: null, rows: [row("hub_billing_events", [
        docId, a.str(f, "type", ""), a.b01(f, "livemode", 0), a.num(f, "receivedAt"),
        a.str(f, "uid", ""), a.str(f, "subscriptionId", "")
      ])] };
    }
    case "hub_invites": {
      const a = makeAccessor("hub_invites");
      return { pattern, kv: null, rows: [row("hub_invites", [
        docId, a.json(f, "products"), a.num(f, "createdAt"), a.str(f, "createdBy"), a.num(f, "mailedAt", null)
      ])] };
    }
    case "hub_waitlist": {
      const a = makeAccessor("hub_waitlist");
      return { pattern, kv: null, rows: [row("hub_waitlist", [
        docId, a.str(f, "product"), a.str(f, "email"), a.num(f, "createdAt")
      ])] };
    }
    case "adminLogs": {
      const a = makeAccessor("admin_logs");
      return { pattern, kv: null, rows: [row("admin_logs", [
        docId, a.str(f, "action"), a.str(f, "target", ""), a.str(f, "detail", ""), a.str(f, "uid"),
        a.num(f, "createdAt"), a.num(f, "expireAt")
      ])] };
    }
    case "viewPages": {
      const a = makeAccessor("view_pages");
      return { pattern, kv: null, rows: [row("view_pages", [
        docId, a.str(f, "title"), a.str(f, "note", ""), a.json(f, "items", "[]"), a.b01(f, "enabled", 0),
        a.num(f, "expiresAt", null), a.num(f, "createdAt"), a.num(f, "updatedAt")
      ])] };
    }
    case "viewPages/*/docs": {
      const a = makeAccessor("view_docs");
      return { pattern, kv: null, rows: [row("view_docs", [
        ids[0], docId, a.str(f, "html"), a.num(f, "updatedAt")
      ])] };
    }
    case "viewPages/*/private": {
      // password は移行時に破棄（読むだけで、行にもログにも入れない）
      const a = makeAccessor("view_page_private");
      return { pattern, kv: null, rows: [row("view_page_private", [
        ids[0], docId, a.str(f, "memo", ""), a.num(f, "updatedAt")
      ])] };
    }
    case "contacts": {
      const a = makeAccessor("contacts");
      return { pattern, kv: null, rows: [row("contacts", [
        docId, a.str(f, "kind"), a.str(f, "product"), a.str(f, "message"), a.str(f, "email", ""),
        a.str(f, "supportId", ""), a.str(f, "userAgent", ""), a.str(f, "language", ""), a.str(f, "status", "new"),
        a.str(f, "uid", null), a.str(f, "via", null), a.num(f, "createdAt"), a.num(f, "handledAt", null),
        a.num(f, "repliedAt", null), a.num(f, "expireAt", null)
      ])] };
    }
    case "hub_identities": {
      const a = makeAccessor("hub_identities");
      return { pattern, kv: null, rows: [row("hub_identities", [
        docId, a.str(f, "accountUid", null), a.str(f, "kind", "hub_id"), a.str(f, "email", ""),
        a.b01(f, "emailVerified", 0), a.str(f, "status", "active"), a.num(f, "createdAt"),
        a.num(f, "updatedAt"), a.num(f, "lastSignInAt", null)
      ])] };
    }
    default:
      return { pattern, kv: null, rows: [], unmapped: true };
  }
}

// 全 doc をまとめて変換。KV 対象・変換エラー・未対応パターンもここで分ける
export function mapAll(docs) {
  const rows = [];          // [{table, values}]
  const kv = [];            // [{key, value}]
  const conversionErrors = []; // [{table, field, expected, got}]
  const unmapped = {};      // pattern -> count
  const patternCounts = {};
  for (const doc of docs) {
    let out;
    try {
      out = mapDoc(doc);
    } catch (e) {
      if (e instanceof ConversionError) {
        conversionErrors.push({ table: e.table, field: e.field, expected: e.expected, got: e.got });
        continue;
      }
      throw e;
    }
    patternCounts[out.pattern] = (patternCounts[out.pattern] || 0) + 1;
    if (out.kv) kv.push(out.kv);
    if (out.unmapped) unmapped[out.pattern] = (unmapped[out.pattern] || 0) + 1;
    for (const r of out.rows) rows.push(r);
  }
  return { rows, kv, conversionErrors, unmapped, patternCounts };
}

// KV の値（object）の必須キー確認と JSON 化・バイト数（値は返さない・出さない）
export function summarizeKv(kvEntries) {
  const out = [];
  for (const key of Object.keys(KV_KEYS)) {
    const e = kvEntries.find((x) => x.key === key);
    if (!e) {
      out.push({ key, found: false, bytes: 0, jsonValid: false, missingKeys: KV_KEYS[key], otherKeys: [] });
      continue;
    }
    const missingKeys = KV_KEYS[key].filter((k) => !(k in e.value));
    const otherKeys = Object.keys(e.value).filter((k) => !KV_KEYS[key].includes(k));
    let jsonValid = true;
    let str = "";
    try { str = JSON.stringify(e.value); JSON.parse(str); } catch { jsonValid = false; }
    out.push({ key, found: true, bytes: Buffer.byteLength(str, "utf8"), jsonValid, missingKeys, otherKeys });
  }
  return out;
}

// ---------- SQL 文の組み立て（D1 のバインド上限 100 を守る） ----------

export function rowsPerStatement(table) {
  const n = COLUMNS[table].length;
  return Math.max(1, Math.floor(BIND_LIMIT / n));
}

// [{table, values}] → 表ごとにまとめた D1 用ステートメント [{table, sql, params, rowCount}]
export function buildStatements(rows) {
  const byTable = new Map();
  for (const r of rows) {
    if (!byTable.has(r.table)) byTable.set(r.table, []);
    byTable.get(r.table).push(r.values);
  }
  const statements = [];
  for (const table of TABLE_ORDER) {
    const list = byTable.get(table);
    if (!list || list.length === 0) continue;
    const cols = COLUMNS[table];
    const chunk = rowsPerStatement(table);
    for (let i = 0; i < list.length; i += chunk) {
      const part = list.slice(i, i + chunk);
      const tuple = `(${cols.map(() => "?").join(", ")})`;
      const sql = `INSERT INTO ${table} (${cols.join(", ")}) VALUES ${part.map(() => tuple).join(", ")}`;
      const params = [];
      for (const v of part) for (const x of v) params.push(x);
      if (params.length > BIND_LIMIT) throw new Error(`bind limit exceeded: ${table} ${params.length}`);
      statements.push({ table, sql, params, rowCount: part.length });
    }
  }
  return statements;
}

// ---------- 検証ロード（:memory: SQLite） ----------

function classifySqliteError(msg) {
  if (/UNIQUE constraint failed|PRIMARY KEY/i.test(msg)) return "pk";
  if (/CHECK constraint failed/i.test(msg)) return "check";
  if (/NOT NULL constraint failed/i.test(msg)) return "notnull";
  if (/datatype mismatch/i.test(msg)) return "type";
  return "other";
}

// SQLite のエラーメッセージはスキーマ上の制約名・列名だけで、値は含まない（念のため切り詰める）
function sanitizeError(msg) {
  return String(msg || "").replace(/\s+/g, " ").slice(0, 200);
}

export function loadIntoDb(db, rows) {
  const stmts = new Map();
  const counts = {};
  const errors = [];
  for (const r of rows) {
    const cols = COLUMNS[r.table];
    let stmt = stmts.get(r.table);
    if (!stmt) {
      stmt = db.prepare(`INSERT INTO ${r.table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`);
      stmts.set(r.table, stmt);
    }
    try {
      stmt.run(...r.values);
      counts[r.table] = (counts[r.table] || 0) + 1;
    } catch (e) {
      errors.push({ table: r.table, kind: classifySqliteError(e.message), detail: sanitizeError(e.message) });
    }
  }
  return { counts, errors };
}

export function tableCount(db, table) {
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
}

export function countAllTables(db) {
  const out = {};
  for (const t of TABLE_ORDER) out[t] = tableCount(db, t);
  return out;
}

// ---------- Firestore 読み取り（読み取り専用） ----------

function base64url(input) {
  return Buffer.from(input).toString("base64url");
}

export async function getAccessToken(env = process.env, fetchImpl = fetch) {
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON がありません");
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(JSON.stringify({
    iss: sa.client_email, scope: SCOPE, aud: sa.token_uri || TOKEN_URI, iat: now, exp: now + 3600
  }));
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  signer.end();
  const signature = signer.sign(sa.private_key).toString("base64url");
  const assertion = `${header}.${claims}.${signature}`;
  const res = await fetchImpl(sa.token_uri || TOKEN_URI, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString()
  });
  if (!res.ok) throw new Error(`Google OAuth token request failed: HTTP ${res.status}`);
  const data = await res.json();
  if (!data.access_token) throw new Error("Google OAuth token missing in response");
  return data.access_token;
}

async function fsFetch(fetchImpl, url, init, retries = 4) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(120000) });
      if (res.status === 404) return { status: 404, json: null };
      if (res.ok) return { status: res.status, json: await res.json() };
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (e) {
      lastErr = new Error(String(e && e.name || "fetch error"));
    }
    await new Promise((r) => setTimeout(r, 800 * (i + 1)));
  }
  throw lastErr;
}

const authHeaders = (token) => ({ Authorization: `Bearer ${token}` });

export async function listCollection(fetchImpl, token, collectionPath) {
  const docs = [];
  let pageToken = null;
  do {
    const q = new URLSearchParams({ pageSize: "300" });
    if (pageToken) q.set("pageToken", pageToken);
    const res = await fsFetch(fetchImpl, `${FS_DOCS}/${collectionPath}?${q.toString()}`, { method: "GET", headers: authHeaders(token) });
    if (res.status === 404) break;
    for (const d of res.json.documents || []) docs.push(d);
    pageToken = res.json.nextPageToken || null;
  } while (pageToken);
  return docs;
}

export async function runCollectionGroup(fetchImpl, token, groupId, limit = 1000) {
  const docs = [];
  let last = null;
  const seen = new Set();
  for (;;) {
    const sq = {
      from: [{ collectionId: groupId, allDescendants: true }],
      orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
      limit
    };
    if (last) sq.startAfter = { values: [{ referenceValue: last }] };
    const res = await fsFetch(fetchImpl, FS_RUNQ, {
      method: "POST",
      headers: { ...authHeaders(token), "Content-Type": "application/json" },
      body: JSON.stringify({ structuredQuery: sq })
    });
    const batch = (res.json || []).filter((r) => r && r.document).map((r) => r.document);
    for (const d of batch) {
      if (seen.has(d.name)) continue;
      seen.add(d.name);
      docs.push(d);
    }
    if (batch.length < limit) break;
    last = batch[batch.length - 1].name;
  }
  return docs;
}

export async function countCollection(fetchImpl, token, collectionId, allDescendants = false) {
  const sq = { from: [{ collectionId, ...(allDescendants ? { allDescendants: true } : {}) }] };
  const res = await fsFetch(fetchImpl, FS_AGG, {
    method: "POST",
    headers: { ...authHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify({ structuredAggregationQuery: { structuredQuery: sq, aggregations: [{ alias: "n", count: {} }] } })
  });
  const rows = res.json || [];
  for (const r of rows) {
    const n = r && r.result && r.result.aggregateFields && r.result.aggregateFields.n;
    if (n) return Number(n.integerValue ?? n.doubleValue ?? 0);
  }
  return 0;
}

// ルートの collection id を検出（新規の未知コレクションを見落とさないため）
export async function listRootCollectionIds(fetchImpl, token) {
  const ids = [];
  let pageToken = null;
  do {
    const body = { pageSize: 100 };
    if (pageToken) body.pageToken = pageToken;
    const res = await fsFetch(fetchImpl, `${FS_DOCS}:listCollectionIds`, {
      method: "POST",
      headers: { ...authHeaders(token), "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    for (const c of (res.json && res.json.collectionIds) || []) ids.push(c);
    pageToken = (res.json && res.json.nextPageToken) || null;
  } while (pageToken);
  return ids;
}

// Firestore から移行対象の全 doc を読む（読み取り専用）。スキップ対象は読まない
export async function readAllDocs({ token, fetchImpl = fetch, log = () => {} }) {
  const docs = [];
  let rootDocs = 0;
  for (const c of ROOT_COLLECTIONS) {
    const list = await listCollection(fetchImpl, token, c);
    rootDocs += list.length;
    for (const d of list) docs.push(d);
    log(`[root] ${c}: ${list.length}`);
  }
  let groupDocs = 0;
  const groupCounts = {};
  for (const g of GROUP_COLLECTIONS) {
    const list = await runCollectionGroup(fetchImpl, token, g);
    let n = 0;
    for (const d of list) {
      const { pattern } = pathInfo(d.name);
      // ルート直下（studyClasses など）はルートの list で読んでいるので重複させない
      if (pattern.split("/").length === 1) continue;
      const leaf = pattern.split("/").pop();
      if (SKIPPED_GROUPS.has(leaf)) continue; // search3958 / items は移さない
      docs.push(d);
      n++;
    }
    groupDocs += n;
    groupCounts[g] = n;
    log(`[group] ${g}: ${n}`);
  }
  return { docs, stats: { rootDocs, groupDocs, groupCounts } };
}

// 移行しないコレクションの件数（集計のみ・中身は読まない）
export async function countSkipped({ token, fetchImpl = fetch }) {
  const out = {};
  try { out.articles = await countCollection(fetchImpl, token, "articles", false); } catch { out.articles = null; }
  try { out.karaokeRooms = await countCollection(fetchImpl, token, "karaokeRooms", true); } catch { out.karaokeRooms = null; }
  return out;
}

// ---------- housekeeping.sql ----------

export function runHousekeeping(db, housekeepingSql) {
  const before = countAllTables(db);
  let error = null;
  try {
    db.exec(housekeepingSql);
  } catch (e) {
    error = sanitizeError(e.message);
  }
  const after = countAllTables(db);
  const deleted = {};
  for (const t of TABLE_ORDER) {
    const d = before[t] - after[t];
    if (d > 0) deleted[t] = d;
  }
  return { error, deleted, totalDeleted: Object.values(deleted).reduce((a, b) => a + b, 0) };
}

// ---------- ドライラン本体（:memory:） ----------

export function dryRunInMemory({ docs, schemaSql, housekeepingSql, log = () => {} }) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(schemaSql);
    const mapped = mapAll(docs);
    const loaded = loadIntoDb(db, mapped.rows);
    // 期待件数と照合
    const expectedRows = [];
    let expTotal = 0;
    let actTotal = 0;
    for (const t of TABLE_ORDER) {
      const exp = EXPECTED_COUNTS[t];
      const act = loaded.counts[t] || 0;
      const diff = exp === null ? null : act - exp;
      if (exp !== null) { expTotal += exp; actTotal += act; }
      expectedRows.push({ table: t, expected: exp, actual: act, diff });
    }
    const kvSummary = summarizeKv(mapped.kv);
    const housekeeping = housekeepingSql ? runHousekeeping(db, housekeepingSql) : null;
    return { loaded, mapped, expectedRows, expTotal, actTotal, kvSummary, housekeeping };
  } finally {
    db.close();
  }
}

// ---------- Cloudflare API（--apply のみ） ----------

export function cfFetchFactory(fetchImpl, token) {
  return async function cf(method, apiPath, body, contentType = "application/json") {
    const res = await fetchImpl(`${CF_API}${apiPath}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { "Content-Type": contentType } : {}) },
      body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body)),
      signal: AbortSignal.timeout(60000)
    });
    let json = null;
    try { json = await res.json(); } catch { /* そのまま */ }
    if (!res.ok || !json || json.success === false) {
      const errs = json && Array.isArray(json.errors) ? json.errors.map((e) => e.code).join(",") : "";
      throw new Error(`Cloudflare API ${method} ${apiPath.split("?")[0].replace(/\/accounts\/[0-9a-f]+/, "/accounts/<acct>")}: HTTP ${res.status}${errs ? ` (${errs})` : ""}`);
    }
    return json.result;
  };
}

export async function verifyCloudflareTarget(cf) {
  const accounts = await cf("GET", "/accounts");
  if (!Array.isArray(accounts) || !accounts.some((a) => a.id === MAIN_ACCOUNT_ID)) {
    throw new Error("このトークンではメインアカウント 5bb201dc8251c0c7d7c7d8bd2a159664 が見えません（--apply 中止）");
  }
  const dbInfo = await cf("GET", `/accounts/${MAIN_ACCOUNT_ID}/d1/database/${D1_ID}`);
  if (!dbInfo || dbInfo.name !== D1_NAME) throw new Error("D1 の名前が sk-hub-data と一致しません（--apply 中止）");
  const namespaces = await cf("GET", `/accounts/${MAIN_ACCOUNT_ID}/storage/kv/namespaces?per_page=100`);
  const ns = (namespaces || []).find((n) => n.id === KV_ID);
  if (!ns || ns.title !== KV_NAME) throw new Error("KV namespace が sk-hub-config と一致しません（--apply 中止）");
  return { accountId: MAIN_ACCOUNT_ID, database: dbInfo.name, namespace: ns.title };
}

export async function applyToD1({ cf, rows, truncate = false, log = () => {} }) {
  const statements = buildStatements(rows);
  const dbPath = `/accounts/${MAIN_ACCOUNT_ID}/d1/database/${D1_ID}/query`;
  const query = async (sql, params) => {
    const body = params === undefined ? { sql } : { sql, params };
    const result = await cf("POST", dbPath, body);
    const first = Array.isArray(result) ? result[0] : null;
    if (first && first.success === false) throw new Error(`D1 query failed (${sql.slice(0, 40)})`);
    return first;
  };
  // 空でない表があれば中止（--truncate のときだけ消す）
  const tables = [...new Set(statements.map((s) => s.table))];
  const nonEmpty = [];
  for (const t of tables) {
    const r = await query(`SELECT COUNT(*) AS n FROM ${t}`);
    const n = Number(r.results && r.results[0] ? r.results[0].n : 0);
    if (n > 0) nonEmpty.push({ table: t, rows: n });
  }
  if (nonEmpty.length && !truncate) {
    throw new Error(`D1 の表が空ではありません（${nonEmpty.map((x) => `${x.table}:${x.rows}`).join(", ")}）。入れ直すなら --truncate を付けてください`);
  }
  if (nonEmpty.length && truncate) {
    for (const t of TABLE_ORDER) {
      if (tables.includes(t)) await query(`DELETE FROM ${t}`);
    }
    log(`[apply] 既存行を削除: ${nonEmpty.reduce((a, b) => a + b.rows, 0)} 行（${nonEmpty.map((x) => x.table).join(", ")}）`);
  }
  let done = 0;
  for (const s of statements) {
    await query(s.sql, s.params);
    done += s.rowCount;
  }
  return { statements: statements.length, rows: done };
}

export async function applyToKV({ cf, kvEntries, log = () => {} }) {
  const written = [];
  for (const e of kvEntries) {
    const value = JSON.stringify(e.value);
    await cf("PUT", `/accounts/${MAIN_ACCOUNT_ID}/storage/kv/namespaces/${KV_ID}/values/${encodeURIComponent(e.key)}`, value, "application/json");
    written.push({ key: e.key, bytes: Buffer.byteLength(value, "utf8") });
    log(`[apply] KV put ${e.key} (${Buffer.byteLength(value, "utf8")} B)`);
  }
  return written;
}

// ---------- CLI ----------

function parseArgs(argv) {
  const args = { mode: "dry-run", truncate: false, quiet: false };
  for (const a of argv) {
    if (a === "--dry-run") args.mode = "dry-run";
    else if (a === "--apply") args.mode = "apply";
    else if (a === "--truncate") args.truncate = true;
    else if (a === "--quiet") args.quiet = true;
    else if (a === "--help" || a === "-h") args.help = true;
    else throw new Error(`不明な引数: ${a}`);
  }
  return args;
}

const fmt = (n) => (n === null || n === undefined ? "—" : Number(n).toLocaleString("en-US"));

export function formatReport(res) {
  const lines = [];
  lines.push("== Phase 3-C ETL ドライラン結果（Firestore 読み取り専用 → :memory: SQLite） ==");
  lines.push(`取得 doc: ${fmt(res.readStats.docs)}（ルート ${fmt(res.readStats.rootDocs)} / グループ ${fmt(res.readStats.groupDocs)}）`);
  if (res.skipped) lines.push(`移行しない（集計のみ）: articles ${fmt(res.skipped.articles)}・karaokeRooms ${fmt(res.skipped.karaokeRooms)}`);
  lines.push("");
  lines.push("[表別件数] 表 | 期待(INVENTORY) | 投入 | 差");
  for (const r of res.expectedRows) {
    const diff = r.diff === null ? "" : (r.diff === 0 ? "0" : (r.diff > 0 ? `+${r.diff}` : String(r.diff)));
    lines.push(`  ${r.table.padEnd(24)} ${String(fmt(r.expected)).padStart(5)} ${String(fmt(r.actual)).padStart(5)}  ${diff}`);
  }
  lines.push(`  合計（team_members を除く）: 期待 ${fmt(res.expTotal)} / 投入 ${fmt(res.actTotal)} / 差 ${res.actTotal - res.expTotal}`);
  const tm = res.expectedRows.find((r) => r.table === "team_members");
  if (tm) lines.push(`  team_members（teams からの派生）: ${fmt(tm.actual)} 行`);
  lines.push("");
  const byKind = {};
  for (const e of res.loaded.errors) byKind[e.kind] = (byKind[e.kind] || 0) + 1;
  lines.push("[検証]");
  lines.push(`  PK 重複: ${byKind.pk || 0} / CHECK 違反: ${byKind.check || 0} / NOT NULL 違反: ${byKind.notnull || 0} / 型エラー: ${byKind.type || 0} / その他: ${byKind.other || 0}`);
  lines.push(`  型変換エラー（mapper）: ${res.mapped.conversionErrors.length}`);
  const unmappedKeys = Object.keys(res.mapped.unmapped);
  lines.push(`  未対応パターン: ${unmappedKeys.length ? unmappedKeys.map((k) => `${k} (${res.mapped.unmapped[k]})`).join(", ") : "なし"}`);
  if (res.loaded.errors.length) {
    lines.push("  違反の詳細（表・制約のみ。値は含めない）:");
    for (const e of res.loaded.errors.slice(0, 50)) lines.push(`   - [${e.kind}] ${e.table}: ${e.detail}`);
    if (res.loaded.errors.length > 50) lines.push(`   …他 ${res.loaded.errors.length - 50} 件`);
  }
  if (res.mapped.conversionErrors.length) {
    lines.push("  型変換エラーの詳細（表・フィールド・型のみ）:");
    for (const e of res.mapped.conversionErrors.slice(0, 50)) lines.push(`   - ${e.table}.${e.field}: expected ${e.expected}, got ${e.got}`);
  }
  lines.push("");
  lines.push("[KV] 3 文書（config/*）→ KV sk-hub-config");
  for (const k of res.kvSummary) {
    lines.push(`  ${k.key}: ${k.found ? `${fmt(k.bytes)} B / JSON ${k.jsonValid ? "OK" : "NG"} / 必須キー欠落 ${k.missingKeys.length ? k.missingKeys.join(",") : "なし"}${k.otherKeys.length ? ` / 追加キー ${k.otherKeys.join(",")}` : ""}` : "見つからない"}`);
  }
  lines.push("");
  if (res.housekeeping) {
    const h = res.housekeeping;
    lines.push(`[housekeeping.sql] ${h.error ? `エラー: ${h.error}` : "エラーなし"}`);
    if (!h.error) {
      lines.push(`  削除: ${fmt(h.totalDeleted)} 行${h.totalDeleted ? `（${Object.entries(h.deleted).map(([t, n]) => `${t}:${n}`).join(", ")}）` : "（期限切れ 0）"}`);
    }
  }
  lines.push(`所要: ${res.elapsedSec.toFixed(1)} 秒`);
  return lines.join("\n");
}

export async function main(argv = process.argv.slice(2), env = process.env, fetchImpl = fetch) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log("使い方: node _workers/hub-data/scripts/etl.mjs [--dry-run | --apply [--truncate]] [--quiet]");
    return 0;
  }
  const schemaSql = readFileSync(path.join(WORKER_DIR, "schema.sql"), "utf8");
  const housekeepingSql = readFileSync(path.join(WORKER_DIR, "housekeeping.sql"), "utf8");
  const started = Date.now();
  const log = args.quiet ? () => {} : (m) => console.error(m);

  log("[1/3] Google OAuth（サービスアカウント）…");
  const token = await getAccessToken(env, fetchImpl);
  log("[2/3] Firestore 読み取り（読み取り専用）…");
  const roots = await listRootCollectionIds(fetchImpl, token);
  const knownRoots = new Set([...ROOT_COLLECTIONS, ...SKIPPED_ROOTS]);
  const unknownRoots = roots.filter((c) => !knownRoots.has(c));
  const { docs, stats } = await readAllDocs({ token, fetchImpl, log });
  const skipped = await countSkipped({ token, fetchImpl });
  log("[3/3] 変換・:memory: SQLite へ投入・検証…");
  const res = dryRunInMemory({ docs, schemaSql, housekeepingSql, log });
  res.readStats = { docs: docs.length, ...stats, unknownRoots };
  res.skipped = skipped;
  res.elapsedSec = (Date.now() - started) / 1000;

  const report = formatReport(res);
  console.log(report);
  if (unknownRoots.length) console.log(`\n注意: Firestore に未知のルートコレクションがあります（読み取り対象外）: ${unknownRoots.join(", ")}`);

  const hasErrors = res.loaded.errors.length > 0 || res.mapped.conversionErrors.length > 0;
  const kvOk = res.kvSummary.every((k) => k.found && k.jsonValid && k.missingKeys.length === 0);
  const countOk = res.expTotal === res.actTotal && res.expectedRows.every((r) => r.diff === null || r.diff === 0);
  const hkOk = res.housekeeping && !res.housekeeping.error;

  if (args.mode === "dry-run") {
    return hasErrors ? 1 : 0;
  }

  // ---- --apply ----
  if (hasErrors) {
    console.error("検証エラーがあるため --apply を中止しました（値は書き込んでいません）");
    return 1;
  }
  if (!kvOk) {
    console.error("KV の生成結果に問題があるため --apply を中止しました");
    return 1;
  }
  if (!env.CLOUDFLARE_API_TOKEN) {
    console.error("CLOUDFLARE_API_TOKEN がありません（--apply には必要）");
    return 1;
  }
  if (!countOk) console.error("注意: 期待件数と一致しない表があります（ライブのログ増加の可能性）。投入は続けます。");
  if (!hkOk) console.error("注意: housekeeping.sql の確認に問題がありました。");

  const cf = cfFetchFactory(fetchImpl, env.CLOUDFLARE_API_TOKEN);
  const target = await verifyCloudflareTarget(cf);
  log(`[apply] 対象: account=${target.accountId} D1=${target.database} KV=${target.namespace}`);
  const d1 = await applyToD1({ cf, rows: res.mapped.rows, truncate: args.truncate, log });
  const kv = await applyToKV({ cf, kvEntries: res.mapped.kv, log });
  console.log(`\n== --apply 完了 ==\nD1: ${fmt(d1.rows)} 行（${d1.statements} 文）を投入\nKV: ${kv.length} キー（${kv.map((x) => `${x.key} ${fmt(x.bytes)}B`).join(", ")}）`);
  return 0;
}

// ---------- エントリポイント ----------

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code)).catch((err) => {
    console.error("ETL に失敗しました:", err && err.message ? err.message : err);
    process.exit(1);
  });
}
