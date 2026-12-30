// node --no-warnings _workers/hub-data/scripts/etl.test.mjs
// ETL（_workers/hub-data/scripts/etl.mjs）の単体テスト。外部通信なし・Node 22.13+ の node:sqlite（:memory:）だけ。
// 架空の Firestore REST 形式の doc を渡して、変換・分割・検証・エラー分類を確かめる（実データ・秘密値は使わない）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  COLUMNS, TABLE_ORDER, EXPECTED_COUNTS, EXPECTED_D1_TOTAL, KV_KEYS, BIND_LIMIT,
  parseMs, decodeValue, pathInfo, mapDoc, mapAll, summarizeKv, buildStatements, rowsPerStatement,
  loadIntoDb, dryRunInMemory, countAllTables, runHousekeeping
} from "./etl.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const workerDir = join(here, "..");
const schemaSql = readFileSync(join(workerDir, "schema.sql"), "utf8");
const housekeepingSql = readFileSync(join(workerDir, "housekeeping.sql"), "utf8");

let passed = 0;
const check = (cond, label) => { assert.ok(cond, label); passed++; };
const eq = (a, b, label) => { assert.deepEqual(a, b, label); passed++; };

const DOC_PREFIX = "projects/y-filter-systems/databases/(default)/documents";
const doc = (p, fields) => ({ name: `${DOC_PREFIX}/${p}`, fields });
const ts = (iso) => ({ timestampValue: iso });
const str = (s) => ({ stringValue: s });
const int = (n) => ({ integerValue: String(n) });
const bool = (b) => ({ booleanValue: b });
const b64 = (buf) => ({ bytesValue: Buffer.from(buf).toString("base64") });
const arr = (values) => ({ arrayValue: { values } });
const map = (fields) => ({ mapValue: { fields } });

// ---------- 1. 表・列・期待件数の整合 ----------
{
  eq(Object.keys(COLUMNS).length, 61, "COLUMNS は 61 表");
  eq(TABLE_ORDER.length, 61, "TABLE_ORDER は 61 表");
  eq([...TABLE_ORDER].sort(), Object.keys(COLUMNS).sort(), "TABLE_ORDER と COLUMNS の表が一致");
  eq(Object.keys(EXPECTED_COUNTS).sort(), Object.keys(COLUMNS).sort(), "EXPECTED_COUNTS の表が一致");

  let sum = 0;
  for (const [t, n] of Object.entries(EXPECTED_COUNTS)) {
    if (t === "team_members") { eq(n, null, "team_members は派生なので期待値なし"); continue; }
    sum += n;
  }
  eq(sum, 7431, "期待件数の合計（team_members を除く） = 7,431");
  eq(EXPECTED_D1_TOTAL, 7431, "EXPECTED_D1_TOTAL = 7,431");

  // schema.sql の列と COLUMNS の並びが一致
  const db = new DatabaseSync(":memory:");
  db.exec(schemaSql);
  for (const t of TABLE_ORDER) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    eq(COLUMNS[t], cols, `${t} の列が schema.sql と一致`);
  }
  eq(Object.keys(KV_KEYS).length, 3, "KV キーは 3 本");
  db.close();
  console.log("ok 1. 表・列・期待件数・KV キーの整合");
}

// ---------- 2. 値のデコード ----------
{
  eq(parseMs("2026-09-26T11:17:14.893647Z"), Date.parse("2026-09-26T11:17:14.893Z"), "小数 6 桁の timestamp を ms に");
  eq(parseMs("2026-09-26T11:17:14Z"), Date.parse("2026-09-26T11:17:14Z"), "小数なしの timestamp");
  eq(parseMs("2026-09-26T20:17:14.893+09:00"), Date.parse("2026-09-26T11:17:14.893Z"), "オフセット付き timestamp");

  const bytes = Buffer.from([1, 2, 3]);
  const v = decodeValue(map({
    t: ts("2026-01-01T00:00:00.500Z"),
    i: int(42),
    d: { doubleValue: 1.5 },
    b: bool(false),
    s: str("x"),
    n: { nullValue: null },
    by: b64(bytes),
    a: arr([int(1), str("a")]),
    m: map({ k: ts("2026-01-01T00:00:00Z") })
  }));
  eq(v.t, Date.parse("2026-01-01T00:00:00.500Z"), "timestampValue → ms");
  eq(v.i, 42, "integerValue → number");
  eq(v.d, 1.5, "doubleValue → number");
  eq(v.b, false, "booleanValue → boolean");
  eq(v.n, null, "nullValue → null");
  check(Buffer.isBuffer(v.by) && v.by.equals(bytes), "bytesValue → Buffer（base64 デコード）");
  eq(v.a, [1, "a"], "arrayValue");
  eq(v.m.k, Date.parse("2026-01-01T00:00:00Z"), "入れ子の timestamp も ms に");
  console.log("ok 2. Firestore 値のデコード");
}

// ---------- 3. 変換（トリッキーな表） ----------
const HEX64 = "a".repeat(64);
const UUID = "12345678-1234-1234-1234-123456789abc";
const KEY86 = "k".repeat(86);
const ID16 = "0123456789abcdef";
const NONCE32 = "0123456789abcdef0123456789abcdef";

{
  // accounts
  const out = mapDoc(doc("accounts/u1", {
    termsVersion: str("v1"),
    termsAgreedAt: ts("2026-10-01T00:00:00Z"),
    createdAt: ts("2026-10-01T00:00:00.250Z"),
    region: str("jp"),
    profile: map({ name: str("A"), avatar: str("letter"), color: str("blue") }),
    settings: map({ lang: str("ja") }),
    services: map({ toolbox: map({}) }),
    noticesSeenAt: ts("2026-10-02T00:00:00Z"),
    seen: map({ at: ts("2026-10-02T00:00:00Z"), ids: arr([str("n1")]), tz: str("Asia/Tokyo") })
  }));
  eq(out.pattern, "accounts", "accounts パターン");
  const r = out.rows[0];
  eq(r.table, "accounts", "→ accounts 表");
  eq(r.values.length, COLUMNS.accounts.length, "accounts の列数");
  eq(r.values[0], "u1", "uid");
  eq(r.values[2], Date.parse("2026-10-01T00:00:00Z"), "terms_agreed_at は ms");
  eq(JSON.parse(r.values[9]).at, Date.parse("2026-10-02T00:00:00Z"), "seen_json の at は ms");
  check(JSON.parse(r.values[5]).name === "A", "profile_json は JSON 文字列");
}
{
  // toolbox: 本文（docs）と鍵メタ（keys）の分け方
  const bytesIv = Buffer.alloc(12, 7);
  const bytesData = Buffer.alloc(32, 9);
  const d = mapDoc(doc("accounts/u1/toolbox/memo", {
    v: int(1), k: str(ID16), z: bool(true), iv: b64(bytesIv), data: b64(bytesData), updatedAt: ts("2026-12-01T00:00:00Z")
  }));
  eq(d.rows[0].table, "toolbox_docs", "暗号文本体は toolbox_docs");
  eq(d.rows[0].values[4], 1, "z: boolean true → 1");
  check(Buffer.isBuffer(d.rows[0].values[5]) && d.rows[0].values[5].equals(bytesIv), "iv は BLOB（Buffer）");
  check(Buffer.isBuffer(d.rows[0].values[6]) && d.rows[0].values[6].equals(bytesData), "data は BLOB（Buffer）");

  const k = mapDoc(doc("accounts/u1/toolbox/key", {
    v: int(1), id: str(ID16), salt: b64(Buffer.alloc(16, 1)), iter: int(100000), iv: b64(bytesIv),
    check: b64(Buffer.alloc(16, 2)), createdAt: ts("2026-10-01T00:00:00Z")
  }));
  eq(k.rows[0].table, "toolbox_keys", "鍵メタは toolbox_keys");
  check(Buffer.isBuffer(k.rows[0].values[6]) && k.rows[0].values[6].length === 16, "check_hash は BLOB");
  eq(k.rows[0].values[4], 100000, "iter");
}
{
  // teams → team_members 派生
  const out = mapDoc(doc("teams/u1", {
    ownerUid: str("u1"),
    createdAt: ts("2026-10-01T00:00:00Z"),
    members: arr([str("u1"), str("u2")]),
    memberInfo: map({
      u1: map({ email: str("a@example.com"), name: str("A"), joinedAt: ts("2026-10-01T00:00:00Z") }),
      u2: map({ email: str("b@example.com"), name: str("B"), joinedAt: ts("2026-10-02T00:00:00Z") }),
      u3: map({ email: str("c@example.com"), name: str("C"), joinedAt: ts("2026-10-03T00:00:00Z") })
    })
  }));
  eq(out.rows.map((r) => r.table), ["teams", "team_members", "team_members", "team_members"], "teams + team_members（members ∪ memberInfo）");
  const tm = out.rows.filter((r) => r.table === "team_members").map((r) => r.values[1]).sort();
  eq(tm, ["u1", "u2", "u3"], "team_members は 1 人 1 行（重複なし）");
  eq(out.rows[0].values[3], null, "teams.last_invite は無ければ null");
}
{
  // devices: reported.lastSeenAt → reported_last_seen_at
  const out = mapDoc(doc("devices/d1", {
    mode: str("managed"), name: str("PC"), ownerUid: str("u1"), pairedAt: ts("2026-10-01T00:00:00Z"),
    pairingCode: str("ABCD2345"), settingsRev: int(3), settings: map({ uiMode: str("a") }),
    reported: map({ lastSeenAt: ts("2026-11-01T00:00:00Z"), appliedRev: int(3) })
  }));
  const v = out.rows[0].values;
  eq(out.rows[0].table, "devices", "→ devices");
  eq(v[COLUMNS.devices.indexOf("reported_last_seen_at")], Date.parse("2026-11-01T00:00:00Z"), "reported_last_seen_at は ms");
  check(JSON.parse(v[COLUMNS.devices.indexOf("reported_json")]).lastSeenAt === Date.parse("2026-11-01T00:00:00Z"), "reported_json 内も ms");
  eq(v[COLUMNS.devices.indexOf("settings_rev")], 3, "settings_rev");
}
{
  // viewPages/*/private: password は書かない・行にも残らない
  const out = mapDoc(doc("viewPages/" + HEX64 + "/private/admin", {
    memo: str("memo"), password: str("SECRET-PASSWORD-VALUE"), updatedAt: ts("2026-11-01T00:00:00Z")
  }));
  const r = out.rows[0];
  eq(r.table, "view_page_private", "→ view_page_private");
  eq(COLUMNS.view_page_private, ["page_id", "doc_id", "memo", "updated_at"], "view_page_private に password 列は無い");
  check(!JSON.stringify(r.values).includes("SECRET-PASSWORD-VALUE"), "password の値が行に入らない");
  eq(r.values[1], "admin", "doc_id は 'admin'");
}
{
  // study_assignments: print と set の分解
  const p = mapDoc(doc("studyClasses/c1/assignments/a1", {
    kind: str("print"), title: str("T"), due: { nullValue: null }, published: bool(true), resultsOpen: bool(false),
    print: map({ html: str("<p>x</p>"), exam: bool(true), minutes: int(30), blanks: int(3) }),
    createdAt: ts("2026-11-01T00:00:00Z"), updatedAt: ts("2026-11-01T00:00:00Z")
  }));
  const v = p.rows[0].values;
  const col = (name) => v[COLUMNS.study_assignments.indexOf(name)];
  eq(col("print_html"), "<p>x</p>", "print_html");
  eq(col("print_exam"), 1, "print_exam bool→1");
  eq(col("print_minutes"), 30, "print_minutes");
  eq(col("print_blanks"), 3, "print_blanks");
  eq(col("no_copy"), null, "noCopy 無しは null");
  eq(col("due"), null, "due null");
  const s = mapDoc(doc("studyClasses/c1/assignments/a2", {
    kind: str("words"), title: str("W"), due: { nullValue: null }, published: bool(true), resultsOpen: bool(false), noCopy: bool(true),
    set: map({ title: str("W"), lang: str("en"), description: str("d"), words: arr([map({ term: str("a") })]) }),
    createdAt: ts("2026-11-01T00:00:00Z"), updatedAt: ts("2026-11-01T00:00:00Z")
  }));
  const sv = s.rows[0].values;
  eq(sv[COLUMNS.study_assignments.indexOf("no_copy")], 1, "noCopy bool→1");
  check(JSON.parse(sv[COLUMNS.study_assignments.indexOf("set_json")]).words[0].term === "a", "set_json");
  eq(sv[COLUMNS.study_assignments.indexOf("print_html")], null, "set のみは print_html null");
  eq(sv[COLUMNS.study_assignments.indexOf("print_exam")], null, "print_exam null（CHECK: print_html が無いのに print メタだけ書かない）");
}
{
  // study_submissions: score{ok,total,pct}
  const out = mapDoc(doc("studyClasses/c1/assignments/a1/submissions/p1", {
    name: str("S"), score: map({ ok: int(3), total: int(4), pct: int(75) }), data: str("{}"),
    submittedAt: ts("2026-11-01T00:00:00Z"), updatedAt: ts("2026-11-01T00:00:00Z")
  }));
  const v = out.rows[0].values;
  eq([v[4], v[5], v[6]], [3, 4, 75], "score_ok/total/pct");
}
{
  // studyJoinCodes: クラス用・学校用の 2 種
  const c = mapDoc(doc("studyJoinCodes/ABC123", {
    ownerUid: str("u1"), classId: str("c1"), className: str("Class"), teacherName: str("T"), createdAt: ts("2026-11-01T00:00:00Z")
  }));
  eq(c.rows[0].values[2], "c1", "クラス用 class_id");
  eq(c.rows[0].values[7], null, "クラス用は school_id null");
  const s = mapDoc(doc("studyJoinCodes/ABC124", {
    ownerUid: str("u1"), schoolId: str("s1"), personId: str("p1"), personName: str("N"), role: str("student"), schoolName: str("School"), createdAt: ts("2026-11-01T00:00:00Z")
  }));
  eq(s.rows[0].values[7], "s1", "学校用 school_id");
  eq(s.rows[0].values[2], null, "学校用は class_id null");
}
{
  // config: billing → KV、developers → D1、未知の config は unmapped
  const billing = mapDoc(doc("config/billing", {
    publicOpen: bool(true), updatedAt: ts("2026-12-21T00:00:00Z"), updatedBy: str("u1")
  }));
  eq(billing.kv.key, "config/billing", "config/billing は KV");
  eq(billing.kv.value.updatedAt, Date.parse("2026-12-21T00:00:00Z"), "KV 値は camelCase のまま Timestamp を ms に");
  eq(billing.rows.length, 0, "KV 対象は D1 行を作らない");
  const dev = mapDoc(doc("config/developers", { uids: arr([str("u1"), str("u2")]) }));
  eq(dev.rows[0].table, "config_developers", "config/developers は D1");
  eq(dev.rows[0].values[0], 1, "id=1");
  eq(JSON.parse(dev.rows[0].values[1]), ["u1", "u2"], "uids_json");
  const other = mapDoc(doc("config/unknown", { a: int(1) }));
  eq(other.unmapped, true, "未知の config は unmapped");
}
{
  // ルート直下の studyClasses（accounts/*/studyClasses と混同しない）
  eq(pathInfo(`${DOC_PREFIX}/studyClasses/c1`).pattern, "studyClasses", "トップ studyClasses");
  eq(pathInfo(`${DOC_PREFIX}/accounts/u1/studyClasses/c1`).pattern, "accounts/*/studyClasses", "accounts 配下");
  eq(pathInfo(`${DOC_PREFIX}/accounts/u1/studyClasses/c1`).ids, ["u1", "c1"], "ids の順");
  // timetable private と viewPages private の振り分け
  const t = mapDoc(doc("timetables/t1/private/members", { emails: arr([str("a@example.com")]), updatedAt: ts("2026-11-01T00:00:00Z") }));
  eq(t.rows[0].table, "timetable_private", "timetables/*/private → timetable_private");
  eq(t.rows[0].values[1], "members", "doc_id");
  // hub_access_logs
  const l = mapDoc(doc("hub_access_logs/l1", {
    uuid: str(UUID), page: str("https://sk-hub.jp/"), referrer: str(""), userAgent: str("UA"), language: str("ja"),
    status: str("normal"), createdAt: ts("2026-11-01T00:00:00Z"), expireAt: ts("2027-11-01T00:00:00Z")
  }));
  eq(l.rows[0].table, "hub_access_logs", "→ hub_access_logs");
  eq(l.rows[0].values[8], Date.parse("2027-11-01T00:00:00Z"), "expire_at");
  // windowsLogons: 古い形（鍵なし）
  const w = mapDoc(doc("windowsLogons/ABCD4567", {
    pcUid: str("pc1"), pcName: str("PC"), purpose: str("signin"), status: str("pending"), createdAt: ts("2026-11-01T00:00:00Z")
  }));
  eq(w.rows[0].values[5], null, "pc_key 無しは null");
  eq(w.rows[0].values[12], null, "decided_at 無しは null");
  console.log("ok 3. doc → 行の変換（分割表・派生列・password 破棄・KV）");
}

// ---------- 4. エラーは値ではなく表・制約だけ ----------
{
  // termsVersion が数値 → ConversionError（mapDoc が投げる）
  let err = null;
  try { mapDoc(doc("accounts/u1", { termsVersion: int(123), termsAgreedAt: ts("2026-10-01T00:00:00Z"), createdAt: ts("2026-10-01T00:00:00Z") })); } catch (e) { err = e; }
  check(err && err.table === "accounts" && err.field === "termsVersion" && err.got === "number", "型変換エラーは表・フィールド・型だけ持つ");
  check(!String(err.message).includes("123"), "型変換エラーのメッセージに値は入らない");
  const mapped = mapAll([doc("accounts/u1", { termsVersion: int(1), termsAgreedAt: ts("2026-10-01T00:00:00Z"), createdAt: ts("2026-10-01T00:00:00Z") })]);
  eq(mapped.conversionErrors.length, 1, "mapAll が変換エラーを記録");
  eq(mapped.rows.length, 0, "変換エラーの doc は行にしない");
}
{
  // CHECK 違反・PK 重複の分類（値は detail に出ない）
  const db = new DatabaseSync(":memory:");
  db.exec(schemaSql);
  const bad = [
    { table: "accounts", values: ["u1", "v1", 1000, 1000, "zz", null, null, null, null, null] },   // region CHECK
    { table: "accounts", values: ["u2", "v1", 1000, 1000, "jp", null, null, null, null, null] },   // OK
    { table: "accounts", values: ["u2", "v1", 1000, 1000, "jp", null, null, null, null, null] }    // PK 重複
  ];
  const res = loadIntoDb(db, bad);
  eq(res.counts.accounts, 1, "OK 行だけ数える");
  eq(res.errors.map((e) => e.kind), ["check", "pk"], "CHECK 違反と PK 重複を分類");
  check(res.errors.every((e) => !e.detail.includes("zz")), "エラー詳細に値は含まれない");
  db.close();
}
{
  // 未対応パターン・KV の必須キー欠落
  const mapped = mapAll([
    doc("karaokeRooms/r1", { open: bool(true) }),
    doc("config/billing", { publicOpen: bool(true) })
  ]);
  eq(mapped.unmapped["karaokeRooms"], 1, "未対応パターンは数えるだけ（行にしない）");
  const kv = summarizeKv(mapped.kv);
  const row = kv.find((k) => k.key === "config/billing");
  eq(row.found, true, "KV config/billing が見つかる");
  eq(row.missingKeys, ["updatedAt", "updatedBy"], "必須キーの欠落は名前だけ");
  check(row.bytes > 0, "バイト数");
  console.log("ok 4. 違反・型エラー・未対応の記録（値は出さない）");
}

// ---------- 5. D1 ステートメント分割（バインド上限 100） ----------
{
  eq(rowsPerStatement("hub_access_logs"), 11, "9 列の hub_access_logs は 1 文 11 行（99 パラメータ）");
  const row = (i) => ({ table: "hub_access_logs", values: [`l${i}`, UUID, "https://x", "", "UA", "ja", "normal", 1000, null] });
  const rows = Array.from({ length: 25 }, (_, i) => row(i));
  const stmts = buildStatements(rows);
  eq(stmts.length, 3, "25 行 → 3 文（11 + 11 + 3）");
  eq(stmts.map((s) => s.rowCount), [11, 11, 3], "行数の内訳");
  check(stmts.every((s) => s.params.length <= BIND_LIMIT), "全ステートメントが 100 バインド以内");
  check(stmts.every((s) => (s.sql.match(/\?/g) || []).length === s.params.length), "プレースホルダ数とパラメータ数が一致");

  // 全 61 表で、列数から決めた最大行数が上限を超えない
  for (const t of TABLE_ORDER) {
    const n = COLUMNS[t].length;
    const k = rowsPerStatement(t);
    check(k * n <= BIND_LIMIT || k === 1, `${t}: ${k} 行 × ${n} 列 ≤ 100（または 1 行）`);
  }
  console.log("ok 5. D1 ステートメントの分割（バインド上限 100）");
}

// ---------- 6. ドライラン（:memory: 一括）と housekeeping ----------
{
  const now = Date.now();
  const fakeDocs = [
    doc("accounts/u1", { termsVersion: str("v1"), termsAgreedAt: ts("2026-10-01T00:00:00Z"), createdAt: ts("2026-10-01T00:00:00Z") }),
    // 期限切れのお問い合わせ（housekeeping の 1 本目で消えるはず）
    doc("contacts/c_old", {
      kind: str("question"), product: str("hub"), message: str("Hello!"), email: str("a@example.com"),
      supportId: str(UUID), userAgent: str("UA"), language: str("ja"), status: str("new"),
      createdAt: ts("2025-01-01T00:00:00Z"), handledAt: ts("2025-01-02T00:00:00Z"), expireAt: ts("2026-01-01T00:00:00Z")
    }),
    doc("config/billing", { publicOpen: bool(true), updatedAt: ts("2026-12-21T00:00:00Z"), updatedBy: str("u1") }),
    doc("config/maintenance", {
      active: bool(false), close: bool(false), level: str("info"), message: str("ok"),
      services: arr([str("hub")]), startsAt: ts("2026-12-01T00:00:00Z"), endsAt: ts("2026-12-02T00:00:00Z"),
      updatedAt: ts("2026-12-01T00:00:00Z"), updatedBy: str("u1"),
      items: arr([map({ id: str("i1"), active: bool(false), close: bool(false), level: str("info"), message: str("m"), services: arr([]), startsAt: ts("2026-12-01T00:00:00Z"), endsAt: ts("2026-12-02T00:00:00Z") })])
    }),
    doc("config/categories", { json: str("{\"x\":[]}"), version: int(3), updatedAt: ts("2026-12-01T00:00:00Z"), updatedBy: str("u1") })
  ];
  const res = dryRunInMemory({ docs: fakeDocs, schemaSql, housekeepingSql });
  eq(res.loaded.errors.length, 0, "架空 doc の投入でエラー 0");
  eq(res.loaded.counts.accounts, 1, "accounts 1 行");
  eq(res.loaded.counts.contacts, 1, "contacts 1 行");
  eq(res.kvSummary.map((k) => k.found), [true, true, true], "KV 3 本とも生成できた");
  check(res.kvSummary.every((k) => k.jsonValid && k.missingKeys.length === 0), "KV JSON OK・必須キー欠落なし");
  eq(res.housekeeping.error, null, "housekeeping.sql がエラーなく動く");
  eq(res.housekeeping.deleted, { contacts: 1 }, "期限切れの contacts 1 行だけ消える");
  eq(res.expectedRows.find((r) => r.table === "accounts").actual, 1, "表別件数に入る");
  eq(res.expectedRows.find((r) => r.table === "team_members").expected, null, "team_members の期待値は null（派生）");
  // 期限切れが無ければ 0 行
  const db = new DatabaseSync(":memory:");
  db.exec(schemaSql);
  const hk = runHousekeeping(db, housekeepingSql);
  eq(hk.error, null, "空 DB でも housekeeping.sql はエラーなし");
  eq(hk.totalDeleted, 0, "空 DB では削除 0");
  eq(Object.keys(countAllTables(db)).length, 61, "61 表すべて数えられる");
  db.close();
  console.log("ok 6. ドライラン（:memory:）と housekeeping の検証");
}

console.log(`\nALL PASSED (${passed} checks)`);
