// サポート記事（お知らせ・サポート記事）の配信と管理（_workers/support/src/articles.js）
// 2026-12-29: 記事の置き場所を Cloudflare D1（この Worker の DB、テーブル articles）に一本化した（Cloudflare が唯一の正）。
//   ・公開: GET /api/articles … 公開中の記事を articles.json と同じ形（本文は段落のリスト、訳は i18n）で返す
//   ・管理: GET /api/admin/articles・PUT|DELETE /api/admin/articles/:id … 記事エディター（admin.sk-hub.jp/articles/）から使う。
//          CORS とログイン（Firebase ID トークン＋ config/developers）は api.js の handleAdmin が確かめてからここへ来る
//
// 本文は記事エディターと同じ「書き方の文字列」（1 行 = 1 段落）で DB に持ち、公開 API で段落のリストに直す。
// parseBody の規則は support/articles.js（画面側）と同じ。変えるときは両方そろえる。

const LANG_CODES = ["en", "zh-CN", "zh-TW", "ko"];
const REGION_CODES = ["jp", "kr", "cn", "tw", "eu", "global"];
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TITLE = 200;
const MAX_SUMMARY = 500;
const MAX_CATEGORY = 80;
const MAX_BODY = 30000; // 1 つの言語の本文（書き方の文字列）の長さの上限（記事エディターの本文欄の maxlength と同じ）
const MAX_ARTICLE_CHARS = 512 * 1024; // 保存のリクエスト本文の上限（記事 1 本。訳 4 言語ぶんでも収まる大きさ）

function json(status, body, extraHeaders) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(extraHeaders || {}),
    },
  });
}

function withCors(res, cors) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
  return out;
}

function parseJson(text, fallback) {
  try {
    const v = JSON.parse(text);
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}

// ---------- 本文の書き方（support/articles.js の parseBody と同じ） ----------
// 1 行 = 1 段落。行の頭で種類が決まる（空の行は無視）
//   ## 見出し   > 補足   1. 手順（続けて書くと 1 つの手順にまとまる）   - 箇条書き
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

// ---------- DB の行 → API の形 ----------

// 公開 API（articles.json と同じ形。本文は段落のリスト、訳は i18n）
export function rowToPublic(row) {
  const out = { id: row.id, type: row.type };
  if (row.important) out.important = true;
  out.date = row.date || "";
  out.category = row.category || "";
  out.title = row.title || "";
  out.summary = row.summary || "";
  out.order = Number(row.sort_order) || 0;
  out.body = parseBody(row.body || "");
  const regions = parseJson(row.regions, []);
  if (Array.isArray(regions) && regions.length) out.regions = regions.filter((x) => typeof x === "string");
  const i18n = {};
  const trs = parseJson(row.translations, {});
  for (const [code, tr] of Object.entries(trs && typeof trs === "object" ? trs : {})) {
    if (!tr || typeof tr !== "object" || typeof tr.title !== "string" || !tr.title) continue;
    i18n[code] = { title: tr.title, summary: typeof tr.summary === "string" ? tr.summary : "", body: parseBody(tr.body || "") };
  }
  if (Object.keys(i18n).length) out.i18n = i18n;
  return out;
}

// 管理 API（記事エディターが読む形。本文は書き方の文字列のまま）
export function rowToAdmin(row) {
  const regions = parseJson(row.regions, []);
  const translations = parseJson(row.translations, {});
  return {
    id: row.id,
    type: row.type,
    important: !!row.important,
    date: row.date,
    category: row.category,
    title: row.title,
    summary: row.summary || "",
    body: row.body || "",
    order: Number(row.sort_order) || 0,
    regions: Array.isArray(regions) ? regions : [],
    published: !!row.published,
    translations: translations && typeof translations === "object" ? translations : {},
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// ---------- 保存するときの検証（記事エディターの入力をそのまま受け取る） ----------

function cleanText(value, max, { required = false } = {}) {
  if (value == null) value = "";
  if (typeof value !== "string") return null;
  const s = value.replace(/\r\n?/g, "\n").trim();
  if (required && !s) return null;
  if (s.length > max) return null;
  return s;
}

// 記事 1 本の入力を、DB に入れる形にそろえる。だめなときは { error }
export function normalizeArticle(id, body) {
  if (typeof id !== "string" || !ID_RE.test(id)) return { error: "invalid-id" };
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "bad-request" };

  let type = "guide";
  if (body.type === "news") type = "news";
  else if (body.type != null && body.type !== "guide") return { error: "invalid-type" };

  const date = typeof body.date === "string" ? body.date.trim() : "";
  if (!DATE_RE.test(date)) return { error: "invalid-date" };

  const title = cleanText(body.title, MAX_TITLE, { required: true });
  if (title === null) return { error: "invalid-title" };
  const summary = cleanText(body.summary, MAX_SUMMARY);
  if (summary === null) return { error: "invalid-summary" };
  const text = cleanText(body.body, MAX_BODY);
  if (text === null) return { error: "invalid-body" };
  const category = cleanText(body.category, MAX_CATEGORY, { required: true });
  if (category === null) return { error: "invalid-category" };

  const orderNum = Number(body.order);
  const sortOrder = Number.isFinite(orderNum) ? Math.max(-2147483648, Math.min(2147483647, Math.trunc(orderNum))) : 0;

  let regions = [];
  if (body.regions != null) {
    if (!Array.isArray(body.regions) || body.regions.length > REGION_CODES.length) return { error: "invalid-regions" };
    for (const r of body.regions) {
      if (typeof r !== "string" || !REGION_CODES.includes(r)) return { error: "invalid-regions" };
      if (!regions.includes(r)) regions.push(r);
    }
  }

  const translations = {};
  if (body.translations != null) {
    if (typeof body.translations !== "object" || Array.isArray(body.translations)) return { error: "invalid-translations" };
    for (const [code, tr] of Object.entries(body.translations)) {
      if (!LANG_CODES.includes(code)) return { error: "invalid-translations" };
      if (!tr || typeof tr !== "object" || Array.isArray(tr)) return { error: "invalid-translations" };
      const tTitle = cleanText(tr.title, MAX_TITLE);
      if (tTitle === null) return { error: "invalid-translations" };
      if (!tTitle) continue; // タイトルが空の言語は保存しない（記事エディターと同じ）
      const tSummary = cleanText(tr.summary, MAX_SUMMARY);
      const tBody = cleanText(tr.body, MAX_BODY);
      if (tSummary === null || tBody === null) return { error: "invalid-translations" };
      translations[code] = { title: tTitle, summary: tSummary, body: tBody };
    }
  }

  return {
    value: {
      id,
      type,
      important: type === "news" && body.important === true,
      date,
      category,
      title,
      summary,
      body: text,
      sort_order: sortOrder,
      regions,
      published: body.published !== false,
      translations,
    },
  };
}

async function readJson(request) {
  const len = Number(request.headers.get("Content-Length") || 0);
  if (len > MAX_ARTICLE_CHARS * 4) return { response: json(413, { error: "too-large" }) };
  let text;
  try {
    text = await request.text();
  } catch {
    return { response: json(400, { error: "bad-request" }) };
  }
  if (text.length > MAX_ARTICLE_CHARS) return { response: json(413, { error: "too-large" }) };
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("shape");
    return { value };
  } catch {
    return { response: json(400, { error: "bad-request" }) };
  }
}

// ---------- 公開 API: GET /api/articles ----------

export async function handlePublicArticles(request, env) {
  if (!env.DB) return json(503, { error: "not-configured" });
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json(405, { error: "method" }, { Allow: "GET, HEAD" });
  }

  // 版（件数＋いちばん新しい updated_at）。変わっていなければ 304 を返す
  const head = await env.DB.prepare("SELECT COUNT(*) AS n, MAX(updated_at) AS m FROM articles WHERE published = 1").first();
  const count = Number((head && head.n) || 0);
  const version = `a${count}-${Number((head && head.m) || 0)}`;
  const etag = `W/"${version}"`;
  const cacheHeaders = { ETag: etag, "Cache-Control": "public, max-age=60" };
  const inm = request.headers.get("If-None-Match");
  if (inm && inm.split(",").map((s) => s.trim()).includes(etag)) {
    return new Response(null, { status: 304, headers: cacheHeaders });
  }

  const res = await env.DB.prepare("SELECT * FROM articles WHERE published = 1 ORDER BY date DESC, sort_order ASC, id ASC").all();
  const articles = (res.results || []).map(rowToPublic);
  const body = JSON.stringify({ source: "cloudflare", version, count: articles.length, articles });
  const headers = { "Content-Type": "application/json; charset=utf-8", ...cacheHeaders };
  return new Response(request.method === "HEAD" ? null : body, { status: 200, headers });
}

// ---------- 管理 API（api.js の handleAdmin から呼ぶ。cors はもう入っているもの） ----------

export async function adminListArticles(env, cors) {
  if (!env.DB) return json(503, { error: "not-configured" }, cors);
  const res = await env.DB.prepare("SELECT * FROM articles ORDER BY date DESC, sort_order ASC, id ASC").all();
  return json(200, { articles: (res.results || []).map(rowToAdmin) }, cors);
}

export async function adminSaveArticle(request, env, id, cors) {
  if (!env.DB) return json(503, { error: "not-configured" }, cors);
  const parsed = await readJson(request);
  if (parsed.response) return withCors(parsed.response, cors);
  const norm = normalizeArticle(id, parsed.value);
  if (norm.error) return json(400, { error: norm.error }, cors);
  const a = norm.value;
  const now = Date.now();
  const existing = await env.DB.prepare("SELECT id, created_at FROM articles WHERE id = ?").bind(id).first();
  const createdAt = existing && existing.created_at != null ? Number(existing.created_at) : now;

  await env.DB.prepare(
    `INSERT INTO articles (id, type, important, date, category, title, summary, body, sort_order, regions, published, translations, source, source_updated_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'admin', NULL, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       type = excluded.type, important = excluded.important, date = excluded.date, category = excluded.category,
       title = excluded.title, summary = excluded.summary, body = excluded.body, sort_order = excluded.sort_order,
       regions = excluded.regions, published = excluded.published, translations = excluded.translations,
       source = 'admin', updated_at = excluded.updated_at`
  )
    .bind(a.id, a.type, a.important ? 1 : 0, a.date, a.category, a.title, a.summary, a.body, a.sort_order,
      JSON.stringify(a.regions), a.published ? 1 : 0, JSON.stringify(a.translations), createdAt, now)
    .run();

  const row = await env.DB.prepare("SELECT * FROM articles WHERE id = ?").bind(id).first();
  return json(existing ? 200 : 201, { article: rowToAdmin(row) }, cors);
}

export async function adminDeleteArticle(env, id, cors) {
  if (!env.DB) return json(503, { error: "not-configured" }, cors);
  if (!ID_RE.test(id)) return json(400, { error: "invalid-id" }, cors);
  const info = await env.DB.prepare("DELETE FROM articles WHERE id = ?").bind(id).run();
  const changes = info && info.meta ? Number(info.meta.changes) : 0;
  if (!changes) return json(404, { error: "not-found" }, cors);
  return json(200, { ok: true }, cors);
}

export const ARTICLE_LIMITS = { LANG_CODES, REGION_CODES, MAX_TITLE, MAX_SUMMARY, MAX_BODY, ID_RE };
