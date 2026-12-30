// SK Hub Support チャットの API（_workers/support/src/api.js）
//   Worker の fetch が /api/… のときだけここを通す（それ以外は今までどおり sk-hub.jp の /support/ を中継する）。
//
// 公開 API（support.sk-hub.jp と同じオリジンのウィジェット、および sk-hub.jp・account.sk-hub.jp・develop.sk-hub.jp のページのウィジェットから。
//   CORS は許可した Origin にだけヘッダーを付ける（env.PUBLIC_ORIGINS でカンマ区切りに差しかえられる）。それ以外の Origin には CORS ヘッダーを付けない）
//   POST /api/chat/threads                 → 201 { thread, threadToken, message }（threadToken はこの 1 回だけ。DB にはハッシュだけ）
//   GET  /api/chat/threads/:id/messages    → 200 { thread, messages }（X-Thread-Token か、ログイン中の本人の Authorization: Bearer）
//   POST /api/chat/threads/:id/messages    → 201 { thread, message }
//   OPTIONS /api/chat/…                    → 204（プリフライト。許可した Origin 以外は 403）
//
// 管理者 API（admin.sk-hub.jp からの CORS だけ許可。Authorization: Bearer <Firebase ID トークン> + config/developers が読めること）
//   GET    /api/admin/chats                 → 200 { threads, counts: { open, done } }（?status=open|done|all）
//   GET    /api/admin/chats/:id/messages    → 200 { thread, messages }（読んだ時刻 admin_read_at を更新）
//   POST   /api/admin/chats/:id/reply       → 201 { thread, message }（body: { message }）
//   PATCH  /api/admin/chats/:id             → 200 { thread }（body: { status: "open" | "done" }。done で expire_at = 1 年後）
//   DELETE /api/admin/chats/:id             → 200 { ok: true }
//   GET    /api/admin/articles              → 200 { articles }（下書きも含む。記事エディターが読む）
//   PUT    /api/admin/articles/:id          → 200/201 { article }（保存。body は記事エディターの入力そのまま）
//   DELETE /api/admin/articles/:id          → 200 { ok: true }
//
// 公開の記事 API（記事の正は Cloudflare D1 の articles。詳細は src/articles.js）
//   GET    /api/articles                    → 200 { source, version, count, articles }（公開中のものだけ。ETag つき）
//   OPTIONS /api/articles                   → 204（プリフライト）
//
// 入力はすべて検証する（文字数・配列の長さ・形）。本文は文字としてそのまま保存し、HTML としては読まない
// （画面側も textContent で出す）。threadToken は 32 バイトのランダム値を base64url にしたもの（43 文字）。

import { bearer, checkDeveloper, projectId, verifyToken } from "./auth.js";
import { adminDeleteArticle, adminListArticles, adminSaveArticle, handlePublicArticles } from "./articles.js";

const MAX_MESSAGE = 2000;
const MAX_ROUTE_STEPS = 12;
const MAX_ROUTE_STEP = 80;
const MAX_BODY_CHARS = 16 * 1024;
const MAX_LIST = 200;
const THREAD_TTL_MS = 365 * 24 * 60 * 60 * 1000; // 完了（done）から 1 年で消す
const DEFAULT_ADMIN_ORIGINS = ["https://admin.sk-hub.jp"];
// 公開 API を呼んでよいページの Origin（ウィジェットを読み込む公開ページのホスト）
const DEFAULT_PUBLIC_ORIGINS = ["https://sk-hub.jp", "https://www.sk-hub.jp", "https://support.sk-hub.jp", "https://account.sk-hub.jp", "https://develop.sk-hub.jp"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRODUCT_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const THREAD_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

const enc = new TextEncoder();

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

function methodNotAllowed(allow) {
  return json(405, { error: "method" }, { Allow: allow });
}

// ---------- 入力の掃除 ----------

// 改行は \n にそろえ、制御文字を取り除く。空・長すぎるときは null
function cleanMessage(value) {
  if (typeof value !== "string") return null;
  let s = value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  if (!s || s.length > MAX_MESSAGE) return null;
  return s;
}

// 文字列の配列（最大 12 段・1 段 80 文字）。だめなら null
function cleanRoute(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > MAX_ROUTE_STEPS) return null;
  const out = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    const s = item.replace(/[\u0000-\u001F\u007F]/g, "").trim();
    if (!s || s.length > MAX_ROUTE_STEP) return null;
    out.push(s);
  }
  return out;
}

function cleanProduct(value) {
  if (value == null || value === "") return "";
  if (typeof value !== "string" || !PRODUCT_RE.test(value)) return null;
  return value;
}

// サポート ID（skhub_uuid）。無いときは null、形が変なら undefined
function cleanSupportId(value) {
  if (value == null || value === "") return null;
  if (typeof value === "string" && UUID_RE.test(value)) return value.toLowerCase();
  return undefined;
}

function parseRoute(text) {
  try {
    const v = JSON.parse(text || "[]");
    if (!Array.isArray(v)) return [];
    return v.filter((x) => typeof x === "string").slice(0, MAX_ROUTE_STEPS);
  } catch {
    return [];
  }
}

async function readJson(request) {
  const len = Number(request.headers.get("Content-Length") || 0);
  if (len > MAX_BODY_CHARS * 4) return { response: json(413, { error: "too-large" }) };
  let text;
  try {
    text = await request.text();
  } catch {
    return { response: json(400, { error: "bad-request" }) };
  }
  if (text.length > MAX_BODY_CHARS) return { response: json(413, { error: "too-large" }) };
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("shape");
    return { value };
  } catch {
    return { response: json(400, { error: "bad-request" }) };
  }
}

// ---------- ハッシュ・トークン ----------

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// 長さが同じ 16 進の文字列を、全文字比べる（途中で抜けない）
function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length || !a) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function randomToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let raw = "";
  for (const b of bytes) raw += String.fromCharCode(b);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ---------- レート制限（公開の書き込みだけ） ----------

async function rateLimit(request, env) {
  if (!env.RATE_LIMIT) return null;
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  try {
    const { success } = await env.RATE_LIMIT.limit({ key: "chat:" + ip });
    if (!success) return json(429, { error: "rate-limited" });
  } catch {
    // 制限の仕組みがこけただけで相談を止めない
  }
  return null;
}

// ---------- 共通の読み出し ----------

function threadFields(row) {
  return {
    id: row.id,
    status: row.status,
    product: row.product || "",
    route_path: parseRoute(row.route_path),
    created_at: row.created_at,
    updated_at: row.updated_at,
    expire_at: row.expire_at == null ? null : row.expire_at,
  };
}

function adminThreadFields(row) {
  return {
    ...threadFields(row),
    uid: row.uid || null,
    support_id: row.support_id || null,
    admin_read_at: row.admin_read_at == null ? null : row.admin_read_at,
  };
}

function messageFields(row) {
  return { id: row.id, role: row.role, body: row.body, created_at: row.created_at };
}

async function getThread(db, id) {
  return db.prepare("SELECT * FROM chat_threads WHERE id = ?").bind(id).first();
}

async function getMessages(db, id) {
  const res = await db.prepare("SELECT * FROM chat_messages WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC").bind(id).all();
  return (res.results || []).map(messageFields);
}

// 公開 API の持ち主確認: X-Thread-Token（ハッシュ比較）か、ログイン中の uid が thread.uid と同じ
async function authorizeThread(request, env, thread) {
  const headerToken = (request.headers.get("X-Thread-Token") || "").trim();
  if (headerToken) {
    if (!THREAD_TOKEN_RE.test(headerToken)) return false;
    const hash = await sha256Hex(headerToken);
    return timingSafeEqualHex(hash, thread.thread_token_hash);
  }
  const token = bearer(request);
  if (!token) return false;
  const verified = await verifyToken(env, token);
  if (!verified) return false;
  return !!(thread.uid && verified.uid === thread.uid);
}

// 期限（done + 1 年）を過ぎたスレッドを消す。管理画面の一覧を開いたときにまとめて
async function purgeExpired(db, now = Date.now()) {
  await db.batch([
    db.prepare("DELETE FROM chat_messages WHERE thread_id IN (SELECT id FROM chat_threads WHERE expire_at IS NOT NULL AND expire_at < ?)").bind(now),
    db.prepare("DELETE FROM chat_threads WHERE expire_at IS NOT NULL AND expire_at < ?").bind(now),
  ]);
}

// ---------- 公開 API ----------

function publicOrigins(env) {
  const raw = typeof env.PUBLIC_ORIGINS === "string" && env.PUBLIC_ORIGINS.trim() ? env.PUBLIC_ORIGINS : DEFAULT_PUBLIC_ORIGINS.join(",");
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

// 公開 API の CORS（sk-hub.jp のページから support.sk-hub.jp の API を呼ぶため）。許可した Origin にだけヘッダーを付ける
function publicCors(request, env) {
  const origin = request.headers.get("Origin") || "";
  if (!origin || !publicOrigins(env).includes(origin)) return null;
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Thread-Token",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin",
  };
}

async function handlePublic(request, env, url) {
  const cors = publicCors(request, env);
  // プリフライト（X-Thread-Token・Content-Type・Authorization を付けるので、クロスオリジンでは先に OPTIONS が来る）
  if (request.method === "OPTIONS") {
    if (!cors) return json(403, { error: "origin" });
    return new Response(null, { status: 204, headers: cors });
  }
  const reply = (res) => (cors ? withCors(res, cors) : res);
  if (!env.DB) return reply(json(503, { error: "not-configured" }));

  if (url.pathname === "/api/chat/threads") {
    if (request.method === "POST") return reply(await createThread(request, env));
    return reply(methodNotAllowed("POST"));
  }
  const m = /^\/api\/chat\/threads\/([^/]+)\/messages$/.exec(url.pathname);
  if (!m) return reply(json(404, { error: "not-found" }));
  let id;
  try { id = decodeURIComponent(m[1]); } catch { return reply(json(404, { error: "not-found" })); }
  if (!UUID_RE.test(id)) return reply(json(404, { error: "not-found" }));
  if (request.method === "GET") return reply(await getThreadMessages(request, env, id));
  if (request.method === "POST") return reply(await postUserMessage(request, env, id));
  return reply(methodNotAllowed("GET, POST"));
}

async function createThread(request, env) {
  const limited = await rateLimit(request, env);
  if (limited) return limited;

  // ログイン中なら（Authorization があれば）uid をひもづける。無ければ未ログインの相談
  let uid = null;
  const token = bearer(request);
  if (token) {
    const verified = await verifyToken(env, token);
    if (!verified) return json(401, { error: "invalid-token" });
    uid = verified.uid;
  }

  const parsed = await readJson(request);
  if (parsed.response) return parsed.response;
  const body = parsed.value;

  const message = cleanMessage(body.message);
  if (!message) return json(400, { error: "invalid-message" });
  const route = cleanRoute(body.route_path);
  if (!route) return json(400, { error: "invalid-route" });
  const product = cleanProduct(body.product);
  if (product === null) return json(400, { error: "invalid-product" });
  const supportId = cleanSupportId(body.support_id);
  if (supportId === undefined) return json(400, { error: "invalid-support-id" });

  const id = crypto.randomUUID();
  const msgId = crypto.randomUUID();
  const threadToken = randomToken();
  const tokenHash = await sha256Hex(threadToken);
  const now = Date.now();

  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO chat_threads (id, status, uid, support_id, product, route_path, thread_token_hash, created_at, updated_at) VALUES (?, 'open', ?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, uid, supportId, product, JSON.stringify(route), tokenHash, now, now),
    env.DB.prepare("INSERT INTO chat_messages (id, thread_id, role, body, created_at) VALUES (?, ?, 'user', ?, ?)").bind(msgId, id, message, now),
  ]);

  return json(201, {
    thread: { id, status: "open", product, route_path: route, created_at: now, updated_at: now, expire_at: null },
    threadToken,
    message: { id: msgId, role: "user", body: message, created_at: now },
  });
}

async function getThreadMessages(request, env, id) {
  if (!env.DB) return json(503, { error: "not-configured" });
  const thread = await getThread(env.DB, id);
  if (!thread) return json(404, { error: "not-found" });
  if (thread.expire_at != null && thread.expire_at < Date.now()) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM chat_messages WHERE thread_id = ?").bind(id),
      env.DB.prepare("DELETE FROM chat_threads WHERE id = ?").bind(id),
    ]);
    return json(404, { error: "not-found" });
  }
  if (!(await authorizeThread(request, env, thread))) return json(403, { error: "forbidden" });
  const messages = await getMessages(env.DB, id);
  return json(200, { thread: threadFields(thread), messages });
}

async function postUserMessage(request, env, id) {
  if (!env.DB) return json(503, { error: "not-configured" });
  const limited = await rateLimit(request, env);
  if (limited) return limited;
  const thread = await getThread(env.DB, id);
  if (!thread) return json(404, { error: "not-found" });
  if (!(await authorizeThread(request, env, thread))) return json(403, { error: "forbidden" });
  const parsed = await readJson(request);
  if (parsed.response) return parsed.response;
  const message = cleanMessage(parsed.value.message);
  if (!message) return json(400, { error: "invalid-message" });
  if (thread.status !== "open") return json(409, { error: "closed" });

  const msgId = crypto.randomUUID();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO chat_messages (id, thread_id, role, body, created_at) VALUES (?, ?, 'user', ?, ?)").bind(msgId, id, message, now),
    env.DB.prepare("UPDATE chat_threads SET updated_at = ? WHERE id = ?").bind(now, id),
  ]);
  const updated = await getThread(env.DB, id);
  return json(201, {
    thread: threadFields(updated),
    message: { id: msgId, role: "user", body: message, created_at: now },
  });
}

// ---------- 管理者 API ----------

function adminOrigins(env) {
  const raw = typeof env.ADMIN_ORIGINS === "string" && env.ADMIN_ORIGINS.trim() ? env.ADMIN_ORIGINS : DEFAULT_ADMIN_ORIGINS.join(",");
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

function adminCors(request, env) {
  const origin = request.headers.get("Origin") || "";
  if (!origin || !adminOrigins(env).includes(origin)) return null;
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin",
  };
}

async function handleAdmin(request, env, url) {
  const cors = adminCors(request, env);
  if (!cors) return json(403, { error: "origin" });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (!env.DB) return json(503, { error: "not-configured" }, cors);

  // ログイン（Firebase ID トークンの署名・期限・宛先、または新 Auth の ES256 トークン）＋ 既存の管理者（config/developers が読める）
  const token = bearer(request);
  if (!token || token.length > 4096) return json(401, { error: "signed-out" }, cors);
  const verified = await verifyToken(env, token);
  if (!verified) return json(401, { error: "invalid-token" }, cors);
  if (verified.source === "auth") {
    // 新 Auth のトークンでは本人のトークンで Firestore（config/developers）を読めないので、
    // developers 判定を新 API（Step 5）に移すまでは安全に拒否する（dual verify の設計書 9.2）
    return json(403, { error: "not-developer" }, cors);
  }
  const dev = await checkDeveloper(env, token);
  if (!dev.ok) return json(dev.status, { error: dev.error }, cors);

  const path = url.pathname;

  // サポート記事（Cloudflare D1 の articles。記事エディターから使う。詳細は src/articles.js）
  if (path === "/api/admin/articles") {
    if (request.method !== "GET") return withCors(methodNotAllowed("GET"), cors);
    return adminListArticles(env, cors);
  }
  const articleM = /^\/api\/admin\/articles\/([^/]+)$/.exec(path);
  if (articleM) {
    let id; try { id = decodeURIComponent(articleM[1]); } catch { return json(404, { error: "not-found" }, cors); }
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) return json(400, { error: "invalid-id" }, cors);
    if (request.method === "PUT") return adminSaveArticle(request, env, id, cors);
    if (request.method === "DELETE") return adminDeleteArticle(env, id, cors);
    return withCors(methodNotAllowed("PUT, DELETE"), cors);
  }

  const replyM = /^\/api\/admin\/chats\/([^/]+)\/reply$/.exec(path);
  if (replyM) {
    let id; try { id = decodeURIComponent(replyM[1]); } catch { return json(404, { error: "not-found" }, cors); }
    if (!UUID_RE.test(id)) return json(404, { error: "not-found" }, cors);
    if (request.method !== "POST") return withCors(methodNotAllowed("POST"), cors);
    return adminReply(request, env, id, cors);
  }
  const msgM = /^\/api\/admin\/chats\/([^/]+)\/messages$/.exec(path);
  if (msgM) {
    let id; try { id = decodeURIComponent(msgM[1]); } catch { return json(404, { error: "not-found" }, cors); }
    if (!UUID_RE.test(id)) return json(404, { error: "not-found" }, cors);
    if (request.method !== "GET") return withCors(methodNotAllowed("GET"), cors);
    return adminThreadDetail(env, id, cors);
  }
  const oneM = /^\/api\/admin\/chats\/([^/]+)$/.exec(path);
  if (oneM) {
    let id; try { id = decodeURIComponent(oneM[1]); } catch { return json(404, { error: "not-found" }, cors); }
    if (!UUID_RE.test(id)) return json(404, { error: "not-found" }, cors);
    if (request.method === "PATCH") return adminPatchThread(request, env, id, cors);
    if (request.method === "DELETE") return adminDeleteThread(env, id, cors);
    return withCors(methodNotAllowed("PATCH, DELETE"), cors);
  }
  if (path === "/api/admin/chats") {
    if (request.method !== "GET") return withCors(methodNotAllowed("GET"), cors);
    return adminListThreads(env, url, cors);
  }
  return json(404, { error: "not-found" }, cors);
}

function withCors(res, cors) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
  return out;
}

const LIST_SQL = `
  SELECT t.id, t.status, t.uid, t.support_id, t.product, t.route_path, t.created_at, t.updated_at, t.expire_at, t.admin_read_at,
    (SELECT body FROM chat_messages m WHERE m.thread_id = t.id ORDER BY created_at DESC, rowid DESC LIMIT 1) AS last_body,
    (SELECT role FROM chat_messages m WHERE m.thread_id = t.id ORDER BY created_at DESC, rowid DESC LIMIT 1) AS last_role,
    (SELECT created_at FROM chat_messages m WHERE m.thread_id = t.id ORDER BY created_at DESC, rowid DESC LIMIT 1) AS last_at,
    (SELECT MAX(created_at) FROM chat_messages m WHERE m.thread_id = t.id AND m.role = 'user') AS last_user_at,
    (SELECT COUNT(*) FROM chat_messages m WHERE m.thread_id = t.id) AS message_count
  FROM chat_threads t`;

async function adminListThreads(env, url, cors) {
  await purgeExpired(env.DB);
  const status = url.searchParams.get("status") || "all";
  const want = status === "open" || status === "done" ? status : null;
  const stmt = want
    ? env.DB.prepare(`${LIST_SQL} WHERE t.status = ? ORDER BY t.updated_at DESC LIMIT ?`).bind(want, MAX_LIST)
    : env.DB.prepare(`${LIST_SQL} ORDER BY t.updated_at DESC LIMIT ?`).bind(MAX_LIST);
  const res = await stmt.all();
  const countRes = await env.DB.prepare("SELECT status, COUNT(*) AS n FROM chat_threads GROUP BY status").all();
  const counts = { open: 0, done: 0 };
  for (const r of countRes.results || []) if (r.status === "open" || r.status === "done") counts[r.status] = Number(r.n);
  const threads = (res.results || []).map((r) => ({
    ...adminThreadFields(r),
    last_message: r.last_body != null ? { role: r.last_role, body: r.last_body, created_at: r.last_at } : null,
    last_user_at: r.last_user_at == null ? null : r.last_user_at,
    message_count: Number(r.message_count || 0),
    unread: !!(r.last_user_at && r.last_user_at > (r.admin_read_at || 0)),
  }));
  return json(200, { threads, counts }, cors);
}

async function adminThreadDetail(env, id, cors) {
  const thread = await getThread(env.DB, id);
  if (!thread) return json(404, { error: "not-found" }, cors);
  const now = Date.now();
  await env.DB.prepare("UPDATE chat_threads SET admin_read_at = ? WHERE id = ?").bind(now, id).run();
  const messages = await getMessages(env.DB, id);
  return json(200, { thread: adminThreadFields({ ...thread, admin_read_at: now }), messages }, cors);
}

async function adminReply(request, env, id, cors) {
  const thread = await getThread(env.DB, id);
  if (!thread) return json(404, { error: "not-found" }, cors);
  const parsed = await readJson(request);
  if (parsed.response) return withCors(parsed.response, cors);
  const message = cleanMessage(parsed.value.message);
  if (!message) return json(400, { error: "invalid-message" }, cors);

  const msgId = crypto.randomUUID();
  const now = Date.now();
  // 解決済み（done）のスレッドに管理者が返信したときは、また未対応（open）に戻す（利用者のウィジェットは done のあいだポーリングを止めているため）
  await env.DB.batch([
    env.DB.prepare("INSERT INTO chat_messages (id, thread_id, role, body, created_at) VALUES (?, ?, 'admin', ?, ?)").bind(msgId, id, message, now),
    env.DB.prepare("UPDATE chat_threads SET updated_at = ?, admin_read_at = ?, status = 'open', expire_at = NULL WHERE id = ?").bind(now, now, id),
  ]);
  const updated = await getThread(env.DB, id);
  return json(201, {
    thread: adminThreadFields(updated),
    message: { id: msgId, role: "admin", body: message, created_at: now },
  }, cors);
}

async function adminPatchThread(request, env, id, cors) {
  const thread = await getThread(env.DB, id);
  if (!thread) return json(404, { error: "not-found" }, cors);
  const parsed = await readJson(request);
  if (parsed.response) return withCors(parsed.response, cors);
  const status = parsed.value.status;
  if (status !== "open" && status !== "done") return json(400, { error: "invalid-status" }, cors);
  const now = Date.now();
  const expireAt = status === "done" ? now + THREAD_TTL_MS : null;
  await env.DB.prepare("UPDATE chat_threads SET status = ?, expire_at = ?, admin_read_at = ? WHERE id = ?").bind(status, expireAt, now, id).run();
  const updated = await getThread(env.DB, id);
  return json(200, { thread: adminThreadFields(updated) }, cors);
}

async function adminDeleteThread(env, id, cors) {
  const thread = await getThread(env.DB, id);
  if (!thread) return json(404, { error: "not-found" }, cors);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM chat_messages WHERE thread_id = ?").bind(id),
    env.DB.prepare("DELETE FROM chat_threads WHERE id = ?").bind(id),
  ]);
  return json(200, { ok: true }, cors);
}

// ---------- 入口 ----------

export async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === "/api/health") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return json(200, { ok: true, service: "sk-support-chat", d1: !!env.DB, project: projectId(env) });
  }
  if (path === "/api/articles") {
    // 公開の記事 API（Cloudflare D1 が正）。CORS は公開 API と同じ許可した Origin にだけ付ける
    const cors = publicCors(request, env);
    if (request.method === "OPTIONS") {
      if (!cors) return json(403, { error: "origin" });
      return new Response(null, { status: 204, headers: cors });
    }
    const res = await handlePublicArticles(request, env);
    return cors ? withCors(res, cors) : res;
  }
  if (path === "/api/admin/chats" || path.startsWith("/api/admin/chats/")) return handleAdmin(request, env, url);
  if (path === "/api/admin/articles" || path.startsWith("/api/admin/articles/")) return handleAdmin(request, env, url);
  if (path === "/api/chat/threads" || path.startsWith("/api/chat/threads/")) return handlePublic(request, env, url);
  return json(404, { error: "not-found" });
}
