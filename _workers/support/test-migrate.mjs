// node _workers/support/test-migrate.mjs
//   移行スクリプト（scripts/migrate-articles.mjs）のローカル検証。
//   Firestore 相当のモック（runQuery の応答と同じ形）＋ articles.json 相当 → 移行スクリプト → 手元の SQLite（--local-db）
//   → 実際の Worker（src/worker.js）の GET /api/articles で、全公開記事が Cloudflare 側から引けることを確かめる。
//   ・ID の重複なし ・同じ ID は Firestore の内容が勝つ ・articles.json だけの記事も段落の形のまま入る
//   ・訳（en / zh-CN / zh-TW / ko）が欠けない ・SQL ファイルの文字（クォートなど）が壊れない
//   ・insert-missing は D1 にある記事を上書きしない／upsert は上書きする
//   外部通信・本番環境・実在の秘密値は一切使わない。Node 22（node:sqlite）で動かす。
import { DatabaseSync } from "node:sqlite";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import worker from "./src/worker.js";

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "scripts", "migrate-articles.mjs");
const SCHEMA = path.join(HERE, "schema.sql");
const NODE = process.execPath;

let passed = 0;
function ok(name, cond, extra) {
  if (!cond) {
    console.error("FAIL:", name, extra === undefined ? "" : JSON.stringify(extra));
    process.exit(1);
  }
  passed++;
}

// ---------- Firestore のダンプ（runQuery の応答）を作る ----------
const S = (v) => ({ stringValue: v });
const B = (v) => ({ booleanValue: v });
const I = (v) => ({ integerValue: String(v) });
const T = (v) => ({ timestampValue: v });
const A = (values) => ({ arrayValue: { values } });
const M = (fields) => ({ mapValue: { fields } });
const doc = (id, fields) => ({ document: { name: `projects/y-filter-systems/databases/(default)/documents/articles/${id}`, fields } });

function firestoreDump(overrides = {}) {
  const docs = [
    doc("fs-guide-all-langs", {
      type: S("guide"), important: B(false), date: S("2026-12-01"), category: S("アカウント"),
      title: S(overrides.title || "4 言語の記事"), summary: S("4 言語の要約"),
      body: S("## 見出し\n段落です。\n> 補足\n1. 手順一\n2. 手順二\n- 箇条書き"),
      order: I(4), published: B(true), regions: A([S("jp"), S("kr")]),
      createdAt: T("2026-12-01T00:00:00.000Z"), updatedAt: T("2026-12-20T13:58:36.139Z"),
      translations: M({
        en: M({ title: S("Guide in English"), summary: S("English summary"), body: S("## Heading\nParagraph.\n- Bullet") }),
        "zh-CN": M({ title: S("简体中文标题"), summary: S("摘要"), body: S("正文。") }),
        "zh-TW": M({ title: S("繁體中文標題"), summary: S("摘要"), body: S("正文。") }),
        ko: M({ title: S("한국어 제목"), summary: S("요약"), body: S("본문입니다.") }),
      }),
    }),
    doc("fs-news-important", {
      type: S("news"), important: B(true), date: S("2026-12-20"), category: S("アカウント"),
      title: S("重要なお知らせ"), summary: S("要約"), body: S("お知らせの本文"), order: I(-1), published: B(true),
      createdAt: T("2026-12-20T00:00:00.000Z"), updatedAt: T("2026-12-20T01:00:00.000Z"),
      translations: M({ en: M({ title: S("Important news"), summary: S("Summary"), body: S("Body") }) }),
    }),
    doc("fs-guide-ja-only", {
      type: S("guide"), important: B(false), date: S("2026-09-26"), category: S("MALU"),
      title: S("日本語だけの記事"), summary: S(""), body: S("本文だけ"), order: I(2), published: B(true),
      createdAt: T("2026-09-26T00:00:00.000Z"), updatedAt: T("2026-09-26T00:00:00.000Z"),
      translations: M({}),
    }),
    doc("shared-article", {
      type: S("guide"), important: B(false), date: S("2026-09-27"), category: S("アカウント"),
      title: S(overrides.sharedTitle || "共有記事（Firestore 版）"), summary: S("Firestore の要約"), body: S("Firestore の本文"),
      order: I(5), published: B(true),
      createdAt: T("2026-09-27T00:00:00.000Z"), updatedAt: T("2026-12-20T13:58:36.139Z"),
      translations: M({ en: M({ title: S("Shared (Firestore)"), summary: S("S"), body: S("Firestore body") }) }),
    }),
  ];
  return docs;
}

const JSON_ONLY_BODY = [{ p: "JSON だけの段落" }, { h: "見出し" }, { note: "補足" }, { steps: ["一", "二"] }, { list: ["A", "B"] }];
const ARTICLES_JSON = {
  _note: "テスト用",
  categories: ["MALU", "アカウント"],
  articles: [
    {
      id: "shared-article", type: "guide", date: "2026-09-27", category: "アカウント",
      title: "共有記事（articles.json 版）", summary: "JSON の要約", body: [{ p: "JSON の本文" }],
      i18n: { en: { title: "Shared (JSON)", summary: "", body: [{ p: "JSON body" }] } },
    },
    {
      id: "json-only-1", type: "news", date: "2026-10-25", category: "SK Hub Office",
      title: "JSON だけの記事", summary: "JSON だけの要約", body: JSON_ONLY_BODY,
      i18n: { en: { title: "Only in JSON", summary: "S", body: [{ p: "Paragraph" }, { list: ["x"] }] } },
    },
    {
      id: "json-only-2", type: "guide", date: "2026-12-01", category: "SK's Toolbox",
      title: "It's O'Reilly's 引用の記事", summary: "クォート ' と改行\nを含む要約", body: [{ p: "x" }],
    },
  ],
};

// ---------- 手元の SQLite を D1 の代わりにする（test.mjs と同じ方式の最小シム） ----------
function norm(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" || typeof v === "bigint" || typeof v === "string") return v;
  if (v instanceof Uint8Array) return v;
  return JSON.stringify(v);
}
class SqliteD1 {
  constructor(file) { this.raw = new DatabaseSync(file); }
  exec(sql) { this.raw.exec(sql); }
  prepare(sql) {
    const raw = this.raw;
    return {
      _params: [],
      bind(...params) { this._params = params.map(norm); return this; },
      async first() { const row = raw.prepare(sql).get(...this._params); return row ? { ...row } : null; },
      async all() { const rows = raw.prepare(sql).all(...this._params); return { success: true, results: rows.map((r) => ({ ...r })) }; },
      async run() { const info = raw.prepare(sql).run(...this._params); return { success: true, meta: { changes: Number(info.changes) }, results: [] }; },
    };
  }
}

const tmp = await mkdtemp(path.join(os.tmpdir(), "sk-articles-migrate-"));
try {
  const dumpPath = path.join(tmp, "firestore-raw.json");
  const jsonPath = path.join(tmp, "articles.json");
  const outDir = path.join(tmp, "out");
  const localDb = path.join(tmp, "local.sqlite");

  await writeFile(dumpPath, JSON.stringify(firestoreDump()));
  await writeFile(jsonPath, JSON.stringify(ARTICLES_JSON));

  async function migrate(extra = [], dump = dumpPath) {
    const args = [SCRIPT, "--firestore-dump", dump, "--articles-json", jsonPath, "--out-dir", outDir, "--local-db", localDb, "--schema", SCHEMA, ...extra];
    const { stdout, stderr } = await run(NODE, args, { env: { ...process.env } });
    return { stdout, stderr };
  }

  // ---------- 1 回目: 移行 ----------
  const first = await migrate();
  ok("report: firestore 4", /Firestore（published == true）: 4 件/.test(first.stdout), first.stdout);
  ok("report: json 3 (overlap 1, json-only 2)", /articles\.json: 3 件（うち Firestore と重複 1 件、articles\.json だけ 2 件）/.test(first.stdout), first.stdout);
  ok("report: total 6", /Cloudflare D1 へ流し込む記事: 6 件/.test(first.stdout), first.stdout);
  ok("report: no duplicate ids", /ID の重複: 0/.test(first.stdout), first.stdout);
  ok("report: differing overlap uses Firestore", /同じ ID で内容が違うもの（Firestore を採用）: shared-article/.test(first.stdout), first.stdout);
  ok("report: local sqlite has 6 rows", /記事 6 件（公開 6 件）/.test(first.stdout), first.stdout);

  const sql = await readFile(path.join(outDir, "articles-seed.sql"), "utf8");
  ok("seed sql uses INSERT OR IGNORE by default", sql.includes("INSERT OR IGNORE INTO articles") && !sql.includes("ON CONFLICT(id) DO UPDATE"), sql.slice(0, 300));
  ok("seed sql has 6 inserts", (sql.match(/INSERT OR IGNORE INTO articles/g) || []).length === 6, (sql.match(/INSERT OR IGNORE INTO articles/g) || []).length);
  ok("snapshot written with 6 articles", JSON.parse(await readFile(path.join(outDir, "articles-snapshot.json"), "utf8")).articles.length === 6);

  // SQL ファイル自体をまっさらな DB に当てて、文字（クォート・改行）が壊れないことを確かめる
  {
    const fresh = new DatabaseSync(":memory:");
    fresh.exec(await readFile(SCHEMA, "utf8"));
    fresh.exec(sql);
    const row = fresh.prepare("SELECT title, summary FROM articles WHERE id = 'json-only-2'").get();
    ok("seed sql preserves quotes and newlines", row.title === "It's O'Reilly's 引用の記事" && row.summary === "クォート ' と改行\nを含む要約", row);
    const count = fresh.prepare("SELECT COUNT(*) AS n FROM articles").get();
    ok("seed sql applied to fresh db → 6", Number(count.n) === 6, count);
    fresh.close();
  }

  // ---------- 実際の Worker で GET /api/articles ----------
  const d1 = new SqliteD1(localDb);
  const env = { DB: d1, FIREBASE_PROJECT: "y-filter-systems", JWKS_URL: "https://jwks.test/securetoken/keys" };
  const res = await worker.fetch(new Request("https://support.sk-hub.jp/api/articles", { headers: { Origin: "https://support.sk-hub.jp" } }), env);
  ok("GET /api/articles → 200", res.status === 200, res.status);
  ok("public API ACAO", res.headers.get("Access-Control-Allow-Origin") === "https://support.sk-hub.jp", res.headers.get("Access-Control-Allow-Origin"));
  ok("public API has ETag", !!res.headers.get("ETag"), res.headers.get("ETag"));
  const data = await res.json();
  const arts = data.articles;
  ok("all 6 articles served from D1", data.count === 6 && arts.length === 6 && data.source === "cloudflare", { count: data.count, ids: arts.map((a) => a.id) });
  const ids = arts.map((a) => a.id);
  ok("no duplicate ids", new Set(ids).size === ids.length, ids);
  ok("all expected ids present", ["fs-guide-all-langs", "fs-news-important", "fs-guide-ja-only", "shared-article", "json-only-1", "json-only-2"].every((id) => ids.includes(id)), ids);
  const by = Object.fromEntries(arts.map((a) => [a.id, a]));

  // Firestore の記事（4 言語）がそのまま出る
  const gl = by["fs-guide-all-langs"];
  ok("4-language article: all langs present", ["en", "zh-CN", "zh-TW", "ko"].every((c) => gl.i18n && gl.i18n[c] && gl.i18n[c].title && gl.i18n[c].summary && Array.isArray(gl.i18n[c].body) && gl.i18n[c].body.length > 0), Object.keys(gl.i18n || {}));
  ok("4-language article: ja body blocks", JSON.stringify(gl.body) === JSON.stringify([{ h: "見出し" }, { p: "段落です。" }, { note: "補足" }, { steps: ["手順一", "手順二"] }, { list: ["箇条書き"] }]), gl.body);
  ok("4-language article: en body blocks", JSON.stringify(gl.i18n.en.body) === JSON.stringify([{ h: "Heading" }, { p: "Paragraph." }, { list: ["Bullet"] }]), gl.i18n.en.body);
  ok("4-language article: regions + order + summary", JSON.stringify(gl.regions) === JSON.stringify(["jp", "kr"]) && gl.order === 4 && gl.summary === "4 言語の要約" && !("important" in gl), { regions: gl.regions, order: gl.order });

  // news + important + en だけ
  const news = by["fs-news-important"];
  ok("news important + only en translation", news.type === "news" && news.important === true && JSON.stringify(Object.keys(news.i18n)) === JSON.stringify(["en"]), { important: news.important, i18n: Object.keys(news.i18n || {}) });

  // 訳なし
  ok("ja-only article has no i18n", !("i18n" in by["fs-guide-ja-only"]) && by["fs-guide-ja-only"].body.length === 1, by["fs-guide-ja-only"]);

  // 同じ ID は Firestore が勝つ
  ok("overlap: Firestore wins", by["shared-article"].title === "共有記事（Firestore 版）" && by["shared-article"].summary === "Firestore の要約" && by["shared-article"].i18n.en.title === "Shared (Firestore)", by["shared-article"]);

  // articles.json だけの記事: 段落のリストがそのまま戻る、訳も段落のリスト
  const j1 = by["json-only-1"];
  ok("json-only article blocks roundtrip", JSON.stringify(j1.body) === JSON.stringify(JSON_ONLY_BODY), j1.body);
  ok("json-only article i18n blocks", JSON.stringify(j1.i18n.en.body) === JSON.stringify([{ p: "Paragraph" }, { list: ["x"] }]), j1.i18n && j1.i18n.en && j1.i18n.en.body);
  ok("json-only article order after Firestore items on the same date", by["json-only-2"].order >= 100000, by["json-only-2"].order);

  // 並び順: 日付の新しい順 → 同じ日付は order の小さい順
  const expectedOrder = ["fs-news-important", "fs-guide-all-langs", "json-only-2", "json-only-1", "shared-article", "fs-guide-ja-only"];
  ok("public order (date desc, sort_order asc)", JSON.stringify(ids) === JSON.stringify(expectedOrder), ids);

  // 訳のフィールド点検: どの記事も、訳がある言語は title / summary / body がそろっている
  for (const a of arts) {
    for (const [code, tr] of Object.entries(a.i18n || {})) {
      ok(`i18n fields complete: ${a.id} ${code}`, typeof tr.title === "string" && tr.title.length > 0 && typeof tr.summary === "string" && Array.isArray(tr.body), tr);
    }
  }

  // ---------- 2 回目: 既定（insert-missing）は D1 の記事を上書きしない ----------
  {
    const dump2 = path.join(tmp, "firestore-raw-2.json");
    await writeFile(dump2, JSON.stringify(firestoreDump({ sharedTitle: "共有記事（Firestore の新しい版）", title: "4 言語の記事（新しい版）" })));
    const second = await migrate([], dump2);
    ok("rerun report still 6", /Cloudflare D1 へ流し込む記事: 6 件/.test(second.stdout), second.stdout);
    const r2 = await (await worker.fetch(new Request("https://support.sk-hub.jp/api/articles"), env)).json();
    const b2 = Object.fromEntries(r2.articles.map((a) => [a.id, a]));
    ok("insert-missing keeps D1 content (not overwritten)", b2["shared-article"].title === "共有記事（Firestore 版）" && b2["fs-guide-all-langs"].title === "4 言語の記事", { s: b2["shared-article"].title, g: b2["fs-guide-all-langs"].title });
    ok("no duplicated rows after rerun", r2.count === 6, r2.count);

    // ---------- 3 回目: upsert は上書きする ----------
    const third = await migrate(["--mode", "upsert"], dump2);
    ok("upsert report says mode upsert", /mode: upsert/.test(third.stdout), third.stdout);
    const r3 = await (await worker.fetch(new Request("https://support.sk-hub.jp/api/articles"), env)).json();
    const b3 = Object.fromEntries(r3.articles.map((a) => [a.id, a]));
    ok("upsert overwrites with source content", b3["shared-article"].title === "共有記事（Firestore の新しい版）" && b3["fs-guide-all-langs"].title === "4 言語の記事（新しい版）", { s: b3["shared-article"].title, g: b3["fs-guide-all-langs"].title });
    ok("upsert keeps total 6", r3.count === 6, r3.count);
  }

  // ---------- 直接の関数: 重複 ID は止める ----------
  {
    const mod = await import(pathToFileURL(SCRIPT).href);
    let threw = false;
    try {
      mod.mergeSources([mod.rowFromFirestore(firestoreDump()[0].document), mod.rowFromFirestore(firestoreDump()[0].document)], [], Date.now());
    } catch (e) { threw = /同じ ID/.test(e.message); }
    ok("mergeSources rejects duplicate ids in Firestore", threw);
    let threw2 = false;
    try { mod.mergeSources([], [{ id: "dup-1", type: "guide", date: "2026-01-01", category: "MALU", title: "a", body: [{ p: "x" }] }, { id: "dup-1", type: "guide", date: "2026-01-01", category: "MALU", title: "b", body: [{ p: "y" }] }]); } catch (e) { threw2 = /同じ ID/.test(e.message); }
    ok("mergeSources rejects duplicate ids in articles.json", threw2);
  }

  console.log(`OK: ${passed} checks passed`);
} finally {
  await rm(tmp, { recursive: true, force: true });
}
