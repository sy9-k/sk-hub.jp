#!/usr/bin/env node
// サポート記事を Cloudflare D1 へ取り込む移行スクリプト（2026-12-29）
//
//   これまで: 記事は Firestore（y-filter-systems の articles、published == true）が本体で、support/articles.json は予備。
//             サポートページ（support/articles.js）は両方を合算して読んでいた（同じ ID は Firestore を優先）。
//   これから: Cloudflare D1（sk-support-chat の articles テーブル）が唯一の正（single source of truth）。
//             このスクリプトは、いま公開されているのと同じ顔ぶれ（Firestore の公開記事 ＋ articles.json だけにある記事）を
//             D1 へ流し込む SQL と、取り込んだ内容のスナップショットを書き出す。
//
//   ・Firestore には書き込まない（公開の REST API を読むだけ。または保存済みのダンプを読む）。D1 にも直接は書かない
//     （--local-db で手元の SQLite に入れて確かめられる。本番へは、書き出した SQL を wrangler で流す。README の手順）
//   ・既定（--mode insert-missing）では、まだ D1 にない ID を足すだけ。D1 にある記事は上書きしない（D1 のほうが新しい正）
//     取り込み元の内容で上書きしたいときは --mode upsert
//
// 使い方:
//   node _workers/support/scripts/migrate-articles.mjs
//   node _workers/support/scripts/migrate-articles.mjs --firestore-dump raw.json --articles-json support/articles.json --out-dir out
//   node _workers/support/scripts/migrate-articles.mjs --local-db /tmp/sk-support.sqlite
//
// 出力（既定は _workers/support/scripts/out/。git には入れない）:
//   articles-seed.sql         … D1 に入れる SQL（wrangler d1 execute sk-support-chat --file=... --remote）
//   articles-snapshot.json    … 取り込む内容（公開 API と同じ形。件数・ID の確認用）
//
// オプション:
//   --firestore-dump <path>   Firestore の runQuery（published == true）の応答 JSON（配列）。省略時は公開 REST API を読む
//   --articles-json <path>    予備の articles.json（既定: リポジトリの support/articles.json）
//   --out-dir <dir>           出力先（既定: このスクリプトの隣の out/）
//   --mode <name>             insert-missing（既定）| upsert
//   --local-db <path>         手元の SQLite ファイルに schema.sql を当てて流し込む（確認用）
//   --schema <path>           スキーマ（既定: ../schema.sql）
//   --quiet                   要約だけ出す

import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER_DIR = path.resolve(HERE, "..");
const REPO_ROOT = path.resolve(WORKER_DIR, "..", "..");

// support/articles.js（画面側）と同じ公開のクエリ（published == true だけが誰でも読める）
export const FIRESTORE_QUERY_URL =
  "https://firestore.googleapis.com/v1/projects/y-filter-systems/databases/(default)/documents:runQuery?key=AIzaSyB4gqzPEPyP0NrEJw33-OTAxUrF48MmiuI";
const FIRESTORE_QUERY = {
  structuredQuery: {
    from: [{ collectionId: "articles" }],
    where: { fieldFilter: { field: { fieldPath: "published" }, op: "EQUAL", value: { booleanValue: true } } },
  },
};

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LANG_CODES = ["en", "zh-CN", "zh-TW", "ko"];
// articles.json だけにある記事（order がない）に付ける並び順。いまの合算（Firestore の記事のあとに続く）と同じく、
// Firestore の order（ふつうは -100〜100 くらい）より後ろに並ぶ大きな値にする
const JSON_ONLY_ORDER_BASE = 100000;

// ---------- 引数 ----------

function parseArgs(argv) {
  const args = { mode: "insert-missing", quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--quiet") { args.quiet = true; continue; }
    if (!a.startsWith("--")) throw new Error(`不明な引数: ${a}`);
    const key = a.slice(2);
    const value = argv[++i];
    if (value === undefined || value.startsWith("--")) throw new Error(`${a} に値がありません`);
    args[key] = value;
  }
  if (!["insert-missing", "upsert"].includes(args.mode)) throw new Error(`--mode は insert-missing か upsert: ${args.mode}`);
  return args;
}

// ---------- 本文の書き方（support/articles.js の bodyToText・parseBody と同じ規則） ----------

export function bodyToText(blocks) {
  const lines = [];
  (blocks || []).forEach((b) => {
    if (b.h) lines.push(`## ${b.h}`);
    if (b.p) lines.push(b.p);
    if (b.note) lines.push(`> ${b.note}`);
    if (b.steps) b.steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
    if (b.list) b.list.forEach((s) => lines.push(`- ${s}`));
  });
  return lines.join("\n");
}

export function parseBody(text) {
  const blocks = [];
  String(text || "").split(/\r?\n/).forEach((raw) => {
    const line = raw.trim();
    if (!line) return;
    let m;
    const last = blocks[blocks.length - 1];
    if ((m = line.match(/^##\s+(.*)$/))) blocks.push({ h: m[1] });
    else if ((m = line.match(/^>\s?(.*)$/))) blocks.push({ note: m[1] });
    else if ((m = line.match(/^\d+[.．)]\s*(.*)$/))) {
      if (last && last.steps) last.steps.push(m[1]);
      else blocks.push({ steps: [m[1]] });
    } else if ((m = line.match(/^[-・*]\s+(.*)$/))) {
      if (last && last.list) last.list.push(m[1]);
      else blocks.push({ list: [m[1]] });
    } else blocks.push({ p: line });
  });
  return blocks;
}

// ---------- 取り込み元 → DB の行 ----------

function firestoreValue(f) {
  if (!f) return null;
  if ("stringValue" in f) return f.stringValue;
  if ("booleanValue" in f) return f.booleanValue;
  if ("integerValue" in f) return Number(f.integerValue);
  if ("doubleValue" in f) return f.doubleValue;
  if ("timestampValue" in f) return f.timestampValue;
  if ("arrayValue" in f) return (f.arrayValue.values || []).map(firestoreValue);
  if ("mapValue" in f) return Object.fromEntries(Object.entries(f.mapValue.fields || {}).map(([k, x]) => [k, firestoreValue(x)]));
  return null;
}

export function rowFromFirestore(doc) {
  const f = doc.fields || {};
  const id = String(doc.name || "").split("/").pop();
  const type = firestoreValue(f.type) === "news" ? "news" : "guide";
  const translations = {};
  const tmap = (((f.translations || {}).mapValue || {}).fields) || {};
  for (const [code, x] of Object.entries(tmap)) {
    if (!LANG_CODES.includes(code)) continue;
    const tf = (((x || {}).mapValue || {}).fields) || {};
    const title = String(firestoreValue(tf.title) || "").trim();
    if (!title) continue;
    translations[code] = {
      title,
      summary: String(firestoreValue(tf.summary) || ""),
      body: String(firestoreValue(tf.body) || "").replace(/\r\n?/g, "\n").trim(),
    };
  }
  const created = Date.parse(firestoreValue(f.createdAt) || "");
  const updated = Date.parse(firestoreValue(f.updatedAt) || "");
  const now = Date.now();
  const regions = firestoreValue(f.regions);
  return {
    id,
    type,
    important: type === "news" && firestoreValue(f.important) === true,
    date: String(firestoreValue(f.date) || ""),
    category: String(firestoreValue(f.category) || ""),
    title: String(firestoreValue(f.title) || "").trim(),
    summary: String(firestoreValue(f.summary) || ""),
    body: String(firestoreValue(f.body) || "").replace(/\r\n?/g, "\n").trim(),
    sort_order: Number(firestoreValue(f.order) || 0) || 0,
    regions: Array.isArray(regions) ? regions.filter((x) => typeof x === "string") : [],
    published: true,
    translations,
    source: "firestore",
    source_updated_at: firestoreValue(f.updatedAt) || null,
    created_at: Number.isFinite(created) ? created : now,
    updated_at: Number.isFinite(updated) ? updated : now,
  };
}

export function rowFromJson(article, index, now = Date.now()) {
  const type = article.type === "news" ? "news" : "guide";
  const translations = {};
  for (const [code, tr] of Object.entries(article.i18n || {})) {
    if (!LANG_CODES.includes(code) || !tr || !String(tr.title || "").trim()) continue;
    translations[code] = {
      title: String(tr.title).trim(),
      summary: String(tr.summary || ""),
      body: bodyToText(tr.body).replace(/\r\n?/g, "\n").trim(),
    };
  }
  return {
    id: article.id,
    type,
    important: type === "news" && article.important === true,
    date: String(article.date || ""),
    category: String(article.category || ""),
    title: String(article.title || "").trim(),
    summary: String(article.summary || ""),
    body: bodyToText(article.body).replace(/\r\n?/g, "\n").trim(),
    sort_order: typeof article.order === "number" ? article.order : JSON_ONLY_ORDER_BASE + index,
    regions: Array.isArray(article.regions) ? article.regions.filter((x) => typeof x === "string") : [],
    published: true,
    translations,
    source: "articles.json",
    source_updated_at: null,
    created_at: now,
    updated_at: now,
  };
}

// 取り込む前の点検（公開ページと同じものが確実に出るように、形が崩れていたら止める）
export function validateRow(row) {
  if (!ID_RE.test(row.id)) throw new Error(`記事 ID が使えない形です: ${row.id}`);
  if (!DATE_RE.test(row.date)) throw new Error(`日付が YYYY-MM-DD ではありません: ${row.id} (${row.date})`);
  if (!row.title) throw new Error(`タイトルが空です: ${row.id}`);
  if (!row.category) throw new Error(`カテゴリが空です: ${row.id}`);
  for (const [code, tr] of Object.entries(row.translations)) {
    if (!LANG_CODES.includes(code)) throw new Error(`知らない言語コードです: ${row.id} (${code})`);
    if (!tr.title) throw new Error(`訳のタイトルが空です: ${row.id} (${code})`);
    if (typeof tr.body !== "string") throw new Error(`訳の本文が文字列ではありません: ${row.id} (${code})`);
  }
  return row;
}

// ---------- 2 つの取り込み元を、いま公開されているのと同じ顔ぶれに合流 ----------
// Firestore の公開記事（同じ ID はこちらを優先）＋ articles.json だけにある記事
export function mergeSources(firestoreRows, jsonArticles, now = Date.now()) {
  const byId = new Map();
  const firestoreIds = new Set();
  for (const r of firestoreRows) {
    if (byId.has(r.id)) throw new Error(`Firestore に同じ ID が 2 件あります: ${r.id}`);
    if (!ID_RE.test(r.id)) throw new Error(`記事 ID が使えない形です: ${r.id}`);
    validateRow(r);
    byId.set(r.id, r);
    firestoreIds.add(r.id);
  }
  const jsonIds = new Set();
  const jsonOnly = [];
  let overlap = 0;
  let differing = [];
  for (const [i, a] of jsonArticles.entries()) {
    if (!a || typeof a !== "object" || !a.id) throw new Error(`articles.json の ${i} 件目に id がありません`);
    if (jsonIds.has(a.id)) throw new Error(`articles.json に同じ ID が 2 件あります: ${a.id}`);
    jsonIds.add(a.id);
    if (byId.has(a.id)) {
      overlap++;
      const jr = rowFromJson(a, i, now);
      const fr = byId.get(a.id);
      if (!sameContent(fr, jr)) differing.push(a.id);
      continue; // 同じ ID は Firestore を優先
    }
    const r = validateRow(rowFromJson(a, i, now));
    byId.set(a.id, r);
    jsonOnly.push(r);
  }
  const rows = [...byId.values()].sort((x, y) => x.id.localeCompare(y.id));
  return {
    rows,
    stats: {
      firestore: firestoreRows.length,
      json: jsonArticles.length,
      overlap,
      jsonOnly: jsonOnly.length,
      total: rows.length,
      differingInOverlap: differing,
    },
  };
}

function sameContent(a, b) {
  const keys = ["type", "important", "date", "category", "title", "summary", "body"];
  for (const k of keys) if (a[k] !== b[k]) return false;
  const langs = new Set([...Object.keys(a.translations), ...Object.keys(b.translations)]);
  for (const code of langs) {
    const x = a.translations[code];
    const y = b.translations[code];
    if (!x || !y) return false;
    if (x.title !== y.title || x.summary !== y.summary || x.body !== y.body) return false;
  }
  if (JSON.stringify(a.regions) !== JSON.stringify(b.regions)) return false;
  return true;
}

// ---------- SQL ----------

function sqlText(s) {
  if (s == null) return "NULL";
  return `'${String(s).replace(/'/g, "''")}'`;
}

const COLUMNS = "id, type, important, date, category, title, summary, body, sort_order, regions, published, translations, source, source_updated_at, created_at, updated_at";

function sqlValues(row) {
  return [
    sqlText(row.id), sqlText(row.type), row.important ? 1 : 0, sqlText(row.date), sqlText(row.category),
    sqlText(row.title), sqlText(row.summary), sqlText(row.body), Number(row.sort_order) || 0,
    sqlText(JSON.stringify(row.regions || [])), row.published ? 1 : 0, sqlText(JSON.stringify(row.translations || {})),
    sqlText(row.source || ""), sqlText(row.source_updated_at), Number(row.created_at) || 0, Number(row.updated_at) || 0,
  ].join(", ");
}

export function buildInsertSql(row, mode) {
  const values = sqlValues(row);
  if (mode === "upsert") {
    return `INSERT INTO articles (${COLUMNS}) VALUES (${values})\n  ON CONFLICT(id) DO UPDATE SET type = excluded.type, important = excluded.important, date = excluded.date, category = excluded.category, title = excluded.title, summary = excluded.summary, body = excluded.body, sort_order = excluded.sort_order, regions = excluded.regions, published = excluded.published, translations = excluded.translations, source = excluded.source, source_updated_at = excluded.source_updated_at, updated_at = excluded.updated_at;`;
  }
  return `INSERT OR IGNORE INTO articles (${COLUMNS}) VALUES (${values});`;
}

export function buildSeedSql(rows, mode) {
  const head = [
    "-- サポート記事を Cloudflare D1（sk-support-chat の articles テーブル）へ流し込む SQL",
    `-- _workers/support/scripts/migrate-articles.mjs が生成（mode: ${mode}）`,
    "--   mode insert-missing: まだ D1 にない ID を足すだけ（D1 にある記事は上書きしない）",
    "--   mode upsert: 取り込み元の内容で上書きする",
    "-- 先に schema.sql を当てて articles テーブルを作ってから流すこと。",
    "",
  ];
  return head.join("\n") + rows.map((r) => buildInsertSql(r, mode)).join("\n") + "\n";
}

// 公開 API と同じ形（段落のリスト・i18n）のスナップショット。確認と差分に使う
export function rowToPublicShape(row) {
  const out = { id: row.id, type: row.type };
  if (row.important) out.important = true;
  out.date = row.date;
  out.category = row.category;
  out.title = row.title;
  out.summary = row.summary || "";
  out.order = Number(row.sort_order) || 0;
  out.body = parseBody(row.body);
  if (row.regions && row.regions.length) out.regions = row.regions;
  const i18n = {};
  for (const [code, tr] of Object.entries(row.translations || {})) {
    if (!tr || !tr.title) continue;
    i18n[code] = { title: tr.title, summary: tr.summary || "", body: parseBody(tr.body) };
  }
  if (Object.keys(i18n).length) out.i18n = i18n;
  return out;
}

// ---------- 手元の SQLite（--local-db） ----------

async function applyLocalDb(dbPath, schemaPath, rows, mode) {
  const { DatabaseSync } = await import("node:sqlite");
  const schema = await readFile(schemaPath, "utf8");
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(schema);
    const stmt = mode === "upsert"
      ? db.prepare(`INSERT INTO articles (${COLUMNS}) VALUES (${Array(16).fill("?").join(", ")})
          ON CONFLICT(id) DO UPDATE SET type = excluded.type, important = excluded.important, date = excluded.date, category = excluded.category,
            title = excluded.title, summary = excluded.summary, body = excluded.body, sort_order = excluded.sort_order, regions = excluded.regions,
            published = excluded.published, translations = excluded.translations, source = excluded.source, source_updated_at = excluded.source_updated_at,
            updated_at = excluded.updated_at`)
      : db.prepare(`INSERT OR IGNORE INTO articles (${COLUMNS}) VALUES (${Array(16).fill("?").join(", ")})`);
    db.exec("BEGIN");
    try {
      for (const r of rows) {
        stmt.run(r.id, r.type, r.important ? 1 : 0, r.date, r.category, r.title, r.summary, r.body, Number(r.sort_order) || 0,
          JSON.stringify(r.regions || []), r.published ? 1 : 0, JSON.stringify(r.translations || {}),
          r.source || "", r.source_updated_at || null, Number(r.created_at) || 0, Number(r.updated_at) || 0);
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    const total = db.prepare("SELECT COUNT(*) AS n, SUM(published) AS p FROM articles").get();
    db.close();
    return { total: Number(total.n), published: Number(total.p || 0) };
  } catch (e) {
    try { db.close(); } catch { /* そのまま */ }
    throw e;
  }
}

// ---------- 本体 ----------

async function loadFirestoreRows(dumpPath, quiet) {
  let raw;
  if (dumpPath) {
    raw = JSON.parse(await readFile(dumpPath, "utf8"));
  } else {
    const res = await fetch(FIRESTORE_QUERY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(FIRESTORE_QUERY),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`Firestore の読み取りに失敗しました（HTTP ${res.status}）`);
    raw = await res.json();
    if (!quiet) console.error("Firestore の公開記事を読みました（読み取りのみ）");
  }
  if (!Array.isArray(raw)) throw new Error("Firestore のダンプは runQuery の応答（配列）を期待しています");
  return raw.filter((r) => r && r.document).map((r) => rowFromFirestore(r.document));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const articlesJsonPath = path.resolve(args["articles-json"] || path.join(REPO_ROOT, "support", "articles.json"));
  const outDir = path.resolve(args["out-dir"] || path.join(HERE, "out"));
  const schemaPath = path.resolve(args.schema || path.join(WORKER_DIR, "schema.sql"));

  const firestoreRows = await loadFirestoreRows(args["firestore-dump"] ? path.resolve(args["firestore-dump"]) : null, args.quiet);
  const jsonData = JSON.parse(await readFile(articlesJsonPath, "utf8"));
  const jsonArticles = Array.isArray(jsonData) ? jsonData : jsonData.articles || [];

  const now = Date.now();
  const { rows, stats } = mergeSources(firestoreRows, jsonArticles, now);

  await mkdir(outDir, { recursive: true });
  const sqlPath = path.join(outDir, "articles-seed.sql");
  const snapshotPath = path.join(outDir, "articles-snapshot.json");
  const sql = buildSeedSql(rows, args.mode);
  await writeFile(sqlPath, sql, "utf8");
  await writeFile(snapshotPath, JSON.stringify({
    generatedAt: new Date(now).toISOString(),
    mode: args.mode,
    stats,
    articles: rows.map(rowToPublicShape),
  }, null, 2) + "\n", "utf8");

  const langCount = {};
  for (const r of rows) {
    for (const code of Object.keys(r.translations)) langCount[code] = (langCount[code] || 0) + 1;
  }
  const noTranslation = rows.filter((r) => Object.keys(r.translations).length === 0).length;

  let local = null;
  if (args["local-db"]) local = await applyLocalDb(path.resolve(args["local-db"]), schemaPath, rows, args.mode);

  const out = [];
  out.push(`Firestore（published == true）: ${stats.firestore} 件`);
  out.push(`articles.json: ${stats.json} 件（うち Firestore と重複 ${stats.overlap} 件、articles.json だけ ${stats.jsonOnly} 件）`);
  out.push(`Cloudflare D1 へ流し込む記事: ${stats.total} 件（mode: ${args.mode}）`);
  out.push(` ・ID の重複: 0（合流の時点で確認）`);
  out.push(` ・訳の言語: ${Object.entries(langCount).map(([k, v]) => `${k} ${v}`).join(" / ") || "なし"}／訳なし ${noTranslation} 件`);
  if (stats.differingInOverlap.length) out.push(` ・同じ ID で内容が違うもの（Firestore を採用）: ${stats.differingInOverlap.join(", ")}`);
  out.push(`SQL: ${sqlPath}（${sql.length} 文字）`);
  out.push(`スナップショット: ${snapshotPath}`);
  if (local) out.push(`手元の SQLite（${args["local-db"]}）: 記事 ${local.total} 件（公開 ${local.published} 件）`);
  console.log(out.join("\n"));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error("移行に失敗しました:", err && err.message ? err.message : err);
    process.exit(1);
  });
}
