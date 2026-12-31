// SK Hub Data（data.sk-hub.jp）— Firestore → Cloudflare 移行 Phase 4-A（公開系・認可の土台）＋ 4-B（accounts・notices・hub_identities）＋ 4-C（SK Study）＋ 4-D（残りの API）の Worker 本体
// 設計は work/sk-hub-phase4/PHASE4A_DESIGN.md・work/sk-hub-phase4b/DESIGN.md・work/sk-hub-phase4c/DESIGN.md（リポジトリ内）／README.md。スキーマは schema.sql、掃除は housekeeping.sql。
//
// ・公開（ログイン不要）
//   GET  /health                              … { ok: true, service: "sk-hub-data" }
//   GET  /config/maintenance                  … KV config/maintenance（5 分キャッシュ）
//   GET  /config/categories                   … KV config/categories（5 分キャッシュ）
//   GET  /view-pages/:pageId                  … view_pages（enabled かつ期限内のものだけ。無ければ 404）
//   GET  /view-pages/:pageId/docs/:docId      … view_docs（ページが見られるときだけ）
//   GET  /hub/blocklist/:supportId            … { blocked: true | false }
//   POST /hub/access-logs                     … hub_access_logs に 1 件追加（回数制限つき）
//   POST /contacts                            … contacts に 1 件追加（任意で Bearer = ログイン中の uid をひもづける。回数制限つき）
//   POST /hub/waitlist                        … hub_waitlist に 1 件追加（登録済みは already: true。回数制限つき）
//
// ・ログインが必要（Authorization: Bearer。dual verify = 新 Auth の ES256 と Firebase の RS256 の両方）
//   GET  /config/billing                      … KV config/billing（ログイン中の人）
//   GET  /config/developers                   … { uids }（開発者だけ）
//   GET  /authz/developer                     … { uid, isDeveloper }（自分のトークンから判定）
//   GET  /authz/invite?product=study          … { invited, reason? }（invitedTo 相当。Google ログイン＋メール確認済みだけ）
//   GET  /me/entitlements                     … { entitlement }（自分のプランの権利）
//   GET  /entitlements/:uid                   … { uid, entitlement }（本人か開発者だけ）
//   ── Phase 4-B（accounts 本体・notices） ──
//   GET    /me/account                        … { account }（無ければ null）
//   POST   /me/account                        … アカウント作成（規約同意の記録。{ termsVersion, region? }）→ 201
//   PATCH  /me/account                        … 部分更新（{ termsVersion } 単独 | { profile?, settings?, region?, connect?, disconnect?, services?, seen? }）
//   DELETE /me/account                        … アカウント削除（accounts と notices を 1 batch で消す）
//   GET    /me/notices?limit=30               … { notices, unread, noticesSeenAt }（自分のお知らせ）
//   POST   /me/notices/seen                   … お知らせを開いた印（noticesSeenAt = サーバ時刻）
//   DELETE /me/notices/:noticeId              … 自分のお知らせを 1 件消す
//   GET    /accounts?limit=&before=&beforeUid= … { accounts, nextBefore, nextBeforeUid }（開発者だけ）
//   GET    /accounts/:uid                     … { account }（本人か開発者だけ）
//   POST   /accounts/:uid/notices             … お知らせを作る（開発者だけ。宛先の accounts が実在すること）
//   ── Phase 4-C（SK Study）… ルート表は src/study-routes.js、判定は src/study-core.js ──
//   /me/study/classes・/me/study/staff・/me/study/orgs・/me/study/records/:ctx … 本人の Study データ（study_* の accounts 配下）
//   /study/join・/study/staff-codes…（利用）・/study/join-codes/:code・/study/teacher-apps・/study/teachers・
//   /study/content-editors・/study/admins・/study/sk-content・/study/sk-drafts・/study/schools（people・code・classes・staff）・
//   /study/classes（members・profiles・teachers・enrollments・announcements・assignments・submissions・grades）
//   ── Phase 4-D（残り。ルート表は src/routes4d.js） ──
//   /me/toolbox（暗号文の同期）・/me/malu/words・/me/malu/history・/me/nagi・/me/timetables・/me/timetable-inbox・
//   /me/timetable-joins・/me/subscriptions・/timetables/:tid/join
//   /teams（管理グループ）・/team-invites・/pairing-codes・/devices・/requests
//   /admin/logs・contacts・waitlist・access-logs・blocklist・invites・entitlements・subscriptions・category-history・
//   view-pages（SK Share）・timetables・timetable-invites・config/*（KV の更新）
//
// ・ほかの Worker から（サービスバインディング経由。X-Internal-Key = env.INTERNAL_KEY）
//   GET    /internal/authz/developer?uid=&login_provider=       … { uid, isDeveloper }
//   GET    /internal/authz/invite?email=&product=&login_provider=&email_verified= … { invited, reason? }
//   GET    /internal/entitlements/:uid                          … { uid, entitlement }
//   GET    /internal/accounts/:uid                              … { uid, account }（無ければ account: null）
//   GET    /internal/identities/:identityUid                    … { identityUid, identity }（無ければ identity: null）
//   GET    /internal/identities?email=&limit=                   … { identities }（hub-id の findMatchingAccountUid 用）
//   PUT    /internal/identities/:identityUid                    … 作成 201 / 置き換え 200 { identity, created }
//   DELETE /internal/identities/:identityUid                    … 200 { ok: true }（無ければ 404）
//   ── Phase 4-D（billing Worker 用） ──
//   PUT    /internal/entitlements/:uid                          … { plans?, flags? } を置く（201/200）
//   PUT    /internal/subscriptions/:subscriptionId              … 作成 201 / 置き換え 200
//   DELETE /internal/subscriptions/:subscriptionId              … 200 { ok, deleted }
//   GET    /internal/billing-events/:eventId                    … { eventId, event | null }
//   PUT    /internal/billing-events/:eventId                    … 冪等（201 created:true / 200 created:false）
//   ── Phase 5-A（既存 Worker の切替用） ──
//   GET    /internal/config/billing                             … { publicOpen, updatedAt, updatedBy }（KV、欠落時は既定値）
//   GET    /internal/subscriptions?ownerId=&limit=              … { subscriptions }（updated_at DESC）
//   GET    /internal/subscriptions/:subscriptionId              … { subscriptionId, subscription|null }
//   PATCH  /internal/subscriptions/:subscriptionId              … { status?, updatedBy? }（無ければ 404）
//   GET    /internal/invites/:email                             … { email, invite|null, products }
//
// ・Cron（scheduled）: 1 時間ごとに housekeeping.sql の 9 本を順に流し、消えた行数だけをログに残す（1 回 400 行まで）
// ・秘密値（INTERNAL_KEY）・トークン・メールアドレス・本文の値はログにもレスポンスにも出さない

import {
  json, withSecurityHeaders, readJson, cleanText, normalizeEmail, isValidEmail, isValidContactEmail,
  isUuid, PAGE_ID_RE, DOC_ID_RE, allowedOrigins, corsHeaders, rateLimitByIp
} from "./http.js";
import {
  authenticate, checkInternal, readDeveloperUids, isDeveloper, isDeveloperIn
} from "./auth.js";
import { runHousekeeping } from "./housekeeping.js";
import {
  handleGetMyAccount, handleCreateMyAccount, handleUpdateMyAccount, handleDeleteMyAccount,
  handleListMyNotices, handleMarkNoticesSeen, handleDeleteMyNotice,
  handleGetAccount, handleListAccounts, handleCreateNotice, handleInternalAccount
} from "./accounts.js";
import {
  handleInternalIdentityGet, handleInternalIdentityList, handleInternalIdentityPut, handleInternalIdentityDelete
} from "./identities.js";
import { matchStudyRoute } from "./study-routes.js";
import { matchPhase4dRoute } from "./routes4d.js";
import {
  handleInternalEntitlementPut, handleInternalSubscriptionPut, handleInternalSubscriptionDelete,
  handleInternalSubscriptionGet, handleInternalSubscriptionList, handleInternalSubscriptionPatch, handleInternalInviteGet,
  handleInternalBillingEventGet, handleInternalBillingEventPut
} from "./admin.js";
import { handleInternalConfigBillingGet } from "./config-kv.js";

const INVITE_PRODUCTS = ["study", "office", "yfilter"];
const CONTACT_KINDS = ["bug", "question", "request", "data", "other"];
const CONTACT_PRODUCTS = ["y-filter", "malu", "hub", "account", "lab", "site", "other"];
const LOG_RETENTION_MS = 365 * 24 * 60 * 60 * 1000; // アクセスの記録は 1 年（Firestore 版と同じ）

const enc = new TextEncoder();
export function byteLength(s) {
  return enc.encode(String(s)).length;
}

// ---------- 共通 ----------

function methodNotAllowed(allow, origin) {
  return json(405, { error: "method" }, { origin, headers: { Allow: allow } });
}

// 公開 POST の回数制限（IP ごと）。Phase 4-A と同じ呼び方
function rateLimit(request, env, prefix, origin) {
  return rateLimitByIp(request, env, prefix, origin);
}

// ---------- 公開: 設定（KV） ----------

async function handlePublicConfig(env, origin, key) {
  if (!env.CONFIG || typeof env.CONFIG.get !== "function") return json(503, { error: "not-configured" }, { origin });
  let raw = null;
  try {
    raw = await env.CONFIG.get(key);
  } catch {
    return json(500, { error: "server" }, { origin });
  }
  if (raw == null) return json(404, { error: "not-found" }, { origin });
  let value;
  try {
    value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("shape");
  } catch {
    return json(500, { error: "server" }, { origin });
  }
  return json(200, value, { origin, headers: { "Cache-Control": "public, max-age=60" } });
}

// ---------- 公開: 限定公開ページ（view_pages / view_docs） ----------

function viewPageViewable(row, now) {
  return Number(row.enabled) === 1 && (row.expires_at == null || row.expires_at > now);
}

async function handleViewPage(env, origin, pageId) {
  if (!PAGE_ID_RE.test(pageId)) return json(404, { error: "not-found" }, { origin });
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  const row = await env.DB.prepare(
    "SELECT page_id, title, note, items_json, enabled, expires_at, created_at, updated_at FROM view_pages WHERE page_id = ?"
  ).bind(pageId).first();
  if (!row || !viewPageViewable(row, Date.now())) return json(404, { error: "not-found" }, { origin });
  let items = [];
  try {
    const v = JSON.parse(row.items_json || "[]");
    if (Array.isArray(v)) items = v;
  } catch { /* 空のまま返す */ }
  return json(200, {
    pageId: row.page_id,
    title: row.title,
    note: row.note,
    items,
    enabled: true,
    expiresAt: row.expires_at == null ? null : row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }, { origin, headers: { "Cache-Control": "private, max-age=60" } });
}

async function handleViewDoc(env, origin, pageId, docId) {
  if (!PAGE_ID_RE.test(pageId) || !DOC_ID_RE.test(docId)) return json(404, { error: "not-found" }, { origin });
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  const row = await env.DB.prepare(
    "SELECT d.doc_id, d.html, d.updated_at, p.enabled, p.expires_at FROM view_docs d JOIN view_pages p ON p.page_id = d.page_id WHERE d.page_id = ? AND d.doc_id = ?"
  ).bind(pageId, docId).first();
  if (!row || !viewPageViewable(row, Date.now())) return json(404, { error: "not-found" }, { origin });
  return json(200, { pageId, docId: row.doc_id, html: row.html, updatedAt: row.updated_at }, {
    origin, headers: { "Cache-Control": "private, max-age=60" }
  });
}

// ---------- 公開: ブロックリストの確認（hub_blocklist） ----------

async function handleBlocklist(env, origin, supportId) {
  if (!isUuid(supportId)) return json(400, { error: "invalid-support-id" }, { origin });
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  const id = supportId.toLowerCase(); // 表は小文字だけ（スキーマの CHECK）
  const row = await env.DB.prepare("SELECT 1 AS hit FROM hub_blocklist WHERE support_id = ?").bind(id).first();
  return json(200, { blocked: !!row }, { origin });
}

// ---------- 公開: アクセスチェックの記録（hub_access_logs に 1 件追加） ----------

async function handleAccessLog(request, env, origin) {
  const limited = await rateLimit(request, env, "access-logs", origin);
  if (limited) return limited;
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });

  const parsed = await readJson(request, 8 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;

  const uuid = typeof b.uuid === "string" ? b.uuid.toLowerCase() : "";
  if (!isUuid(uuid)) return json(400, { error: "invalid-uuid" }, { origin });
  const page = cleanText(b.page);
  if (!page || page.length > 512 || byteLength(page) > 512 || !/^https?:\/\//.test(page)) {
    return json(400, { error: "invalid-page" }, { origin });
  }
  const referrer = b.referrer == null ? "" : cleanText(b.referrer);
  if (referrer == null || referrer.length > 512 || byteLength(referrer) > 512) return json(400, { error: "invalid-referrer" }, { origin });
  const userAgent = b.userAgent == null ? "" : cleanText(b.userAgent);
  if (userAgent == null || userAgent.length > 512 || byteLength(userAgent) > 512) return json(400, { error: "invalid-user-agent" }, { origin });
  const language = b.language == null ? "" : cleanText(b.language);
  if (language == null || language.length > 32 || byteLength(language) > 32) return json(400, { error: "invalid-language" }, { origin });
  const status = b.status;
  if (status !== "normal" && status !== "blocked") return json(400, { error: "invalid-status" }, { origin });

  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO hub_access_logs (log_id, uuid, page, referrer, user_agent, language, status, created_at, expire_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), uuid, page, referrer, userAgent, language, status, now, now + LOG_RETENTION_MS).run();
  return json(201, { ok: true }, { origin });
}

// ---------- 公開: お問い合わせ（contacts に 1 件追加） ----------

async function handleContact(request, env, origin) {
  const limited = await rateLimit(request, env, "contacts", origin);
  if (limited) return limited;
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });

  // ログイン中なら（Authorization があれば）uid をひもづける。トークンが壊れていたら断る
  let uid = null;
  if ((request.headers.get("Authorization") || "").trim()) {
    const auth = await authenticate(request, env);
    if (auth.error) return json(auth.status, { error: auth.error }, { origin });
    uid = auth.principal.uid;
  }

  const parsed = await readJson(request, 16 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;

  const kind = b.kind;
  if (!CONTACT_KINDS.includes(kind)) return json(400, { error: "invalid-kind" }, { origin });
  const product = b.product;
  if (!CONTACT_PRODUCTS.includes(product)) return json(400, { error: "invalid-product" }, { origin });
  const message = cleanText(b.message);
  if (!message || message.length < 5 || message.length > 2000 || byteLength(message) > 2000) {
    return json(400, { error: "invalid-message" }, { origin });
  }
  const email = b.email == null ? "" : cleanText(b.email);
  if (email == null || email.length > 254 || byteLength(email) > 254 || (email && !isValidContactEmail(email))) {
    return json(400, { error: "invalid-email" }, { origin });
  }
  let supportId = "";
  if (b.supportId != null && b.supportId !== "") {
    if (typeof b.supportId !== "string" || !isUuid(b.supportId)) return json(400, { error: "invalid-support-id" }, { origin });
    supportId = b.supportId.toLowerCase();
  }
  const userAgent = b.userAgent == null ? "" : cleanText(b.userAgent);
  if (userAgent == null || userAgent.length > 512 || byteLength(userAgent) > 512) return json(400, { error: "invalid-user-agent" }, { origin });
  const language = b.language == null ? "" : cleanText(b.language);
  if (language == null || language.length > 32 || byteLength(language) > 32) return json(400, { error: "invalid-language" }, { origin });

  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO contacts (contact_id, kind, product, message, email, support_id, user_agent, language, status, uid, via, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, NULL, ?)"
  ).bind(id, kind, product, message, email, supportId, userAgent, language, uid, now).run();
  return json(201, { ok: true, id, receipt: id.slice(0, 8).toUpperCase() }, { origin });
}

// ---------- 公開: 順番待ち（hub_waitlist に 1 件追加。登録済みは already: true） ----------

async function handleWaitlist(request, env, origin) {
  const limited = await rateLimit(request, env, "waitlist", origin);
  if (limited) return limited;
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });

  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;

  const product = b.product;
  if (!INVITE_PRODUCTS.includes(product)) return json(400, { error: "invalid-product" }, { origin });
  const email = normalizeEmail(b.email);
  if (!isValidEmail(email) || byteLength(email) > 254) return json(400, { error: "invalid-email" }, { origin });

  const entryId = `${product}__${email}`;
  const res = await env.DB.prepare(
    "INSERT OR IGNORE INTO hub_waitlist (entry_id, product, email, created_at) VALUES (?, ?, ?, ?)"
  ).bind(entryId, product, email, Date.now()).run();
  const inserted = Number(res && res.meta && res.meta.changes) > 0;
  if (!inserted) return json(200, { ok: true, already: true }, { origin });
  return json(201, { ok: true, already: false }, { origin });
}

// ---------- 認可の土台（ログイン必須） ----------

async function handleBillingConfig(env, origin) {
  if (!env.CONFIG || typeof env.CONFIG.get !== "function") return json(503, { error: "not-configured" }, { origin });
  let raw = null;
  try {
    raw = await env.CONFIG.get("config/billing");
  } catch {
    return json(500, { error: "server" }, { origin });
  }
  if (raw == null) return json(404, { error: "not-found" }, { origin });
  let value;
  try {
    value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("shape");
  } catch {
    return json(500, { error: "server" }, { origin });
  }
  return json(200, value, { origin, headers: { "Cache-Control": "private, max-age=60" } });
}

async function handleDevelopersConfig(env, origin, principal) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  if (!(await isDeveloper(env.DB, principal))) return json(403, { error: "not-developer" }, { origin });
  const uids = await readDeveloperUids(env.DB);
  return json(200, { uids }, { origin });
}

async function handleDeveloperCheck(env, origin, principal) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  const dev = await isDeveloper(env.DB, principal);
  return json(200, { uid: principal.uid, isDeveloper: dev }, { origin });
}

// 招待の判定（invitedTo）。Google ログイン＋メール確認済みのときだけ hub_invites を引く
async function inviteOf(env, { email, loginProvider, emailVerified, product }) {
  const google = loginProvider === "google" && emailVerified === true;
  if (!google) return { invited: false, reason: "not-google" };
  const e = normalizeEmail(email);
  if (!e || byteLength(e) > 254) return { invited: false, reason: "not-invited" };
  const row = await env.DB.prepare("SELECT products_json FROM hub_invites WHERE email = ?").bind(e).first();
  if (!row) return { invited: false, reason: "not-invited" };
  let products = [];
  try {
    const v = JSON.parse(row.products_json);
    if (Array.isArray(v)) products = v;
  } catch { products = []; }
  const invited = products.includes(product) || products.includes("*");
  return invited ? { invited: true } : { invited: false, reason: "not-invited" };
}

async function handleInviteCheck(env, origin, principal, url) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  const product = url.searchParams.get("product") || "";
  if (!INVITE_PRODUCTS.includes(product)) return json(400, { error: "invalid-product" }, { origin });
  const r = await inviteOf(env, {
    email: principal.email, loginProvider: principal.loginProvider,
    emailVerified: principal.emailVerified === true, product
  });
  return json(200, { ...r, product }, { origin });
}

async function readEntitlement(db, uid) {
  const row = await db.prepare(
    "SELECT uid, plans_json, flags_json, updated_at FROM hub_entitlements WHERE uid = ?"
  ).bind(uid).first();
  if (!row) return null;
  let plans = {};
  try {
    const v = JSON.parse(row.plans_json || "{}");
    if (v && typeof v === "object" && !Array.isArray(v)) plans = v;
  } catch { plans = {}; }
  let flags = [];
  try {
    const v = row.flags_json == null ? [] : JSON.parse(row.flags_json);
    if (Array.isArray(v)) flags = v;
  } catch { flags = []; }
  return { uid: row.uid, plans, flags, updatedAt: row.updated_at };
}

async function handleMyEntitlements(env, origin, principal) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  const entitlement = await readEntitlement(env.DB, principal.uid);
  return json(200, { entitlement }, { origin });
}

async function handleEntitlementByUid(env, origin, principal, uid) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  if (!uid || uid.length > 128 || uid.includes("/")) return json(400, { error: "invalid-uid" }, { origin });
  if (uid !== principal.uid && !(await isDeveloper(env.DB, principal))) {
    return json(403, { error: "forbidden" }, { origin });
  }
  const entitlement = await readEntitlement(env.DB, uid);
  return json(200, { uid, entitlement }, { origin });
}

// ---------- ほかの Worker から（X-Internal-Key） ----------

async function handleInternalDeveloper(request, env, origin, url) {
  const denied = checkInternal(request, env);
  if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  const uid = url.searchParams.get("uid") || "";
  const loginProvider = url.searchParams.get("login_provider") || "";
  if (!uid || !loginProvider) return json(400, { error: "invalid-request" }, { origin });
  const uids = await readDeveloperUids(env.DB);
  return json(200, { uid, isDeveloper: isDeveloperIn(uids, uid, loginProvider) }, { origin });
}

async function handleInternalInvite(request, env, origin, url) {
  const denied = checkInternal(request, env);
  if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  const email = normalizeEmail(url.searchParams.get("email") || "");
  const product = url.searchParams.get("product") || "";
  const loginProvider = url.searchParams.get("login_provider") || "";
  const ev = url.searchParams.get("email_verified");
  const emailVerified = ev === "1" || ev === "true";
  if (!INVITE_PRODUCTS.includes(product)) return json(400, { error: "invalid-product" }, { origin });
  if (!loginProvider) return json(400, { error: "invalid-request" }, { origin });
  const r = await inviteOf(env, { email, loginProvider, emailVerified, product });
  return json(200, { ...r, product }, { origin });
}

async function handleInternalEntitlement(request, env, origin, uid) {
  const denied = checkInternal(request, env);
  if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  if (!uid || uid.length > 128 || uid.includes("/")) return json(400, { error: "invalid-uid" }, { origin });
  const entitlement = await readEntitlement(env.DB, uid);
  return json(200, { uid, entitlement }, { origin });
}

// ---------- ルーティング ----------

async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const originHeader = request.headers.get("Origin") || "";

  // Origin があるのに許可外なら断る（CORS ヘッダーも付けない）。Origin なし（curl・Worker 間）は CORS なしで通す
  if (originHeader && !allowedOrigins(env).includes(originHeader)) return json(403, { error: "origin" });
  const origin = originHeader;

  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: origin ? corsHeaders(origin) : { Vary: "Origin" } });
  }

  if (path === "/" || path === "/health") {
    if (method !== "GET") return methodNotAllowed("GET", origin);
    return json(200, { ok: true, service: "sk-hub-data" }, { origin });
  }

  // ---- 公開 ----
  if (path === "/config/maintenance" || path === "/config/categories") {
    if (method !== "GET") return methodNotAllowed("GET", origin);
    return handlePublicConfig(env, origin, path.slice(1)); // "config/maintenance" 等が KV のキー
  }

  let m = /^\/view-pages\/([^/]+)$/.exec(path);
  if (m) {
    if (method !== "GET") return methodNotAllowed("GET", origin);
    let pageId; try { pageId = decodeURIComponent(m[1]); } catch { return json(404, { error: "not-found" }, { origin }); }
    return handleViewPage(env, origin, pageId);
  }
  m = /^\/view-pages\/([^/]+)\/docs\/([^/]+)$/.exec(path);
  if (m) {
    if (method !== "GET") return methodNotAllowed("GET", origin);
    let pageId, docId;
    try { pageId = decodeURIComponent(m[1]); docId = decodeURIComponent(m[2]); } catch { return json(404, { error: "not-found" }, { origin }); }
    return handleViewDoc(env, origin, pageId, docId);
  }
  m = /^\/hub\/blocklist\/([^/]+)$/.exec(path);
  if (m) {
    if (method !== "GET") return methodNotAllowed("GET", origin);
    let supportId; try { supportId = decodeURIComponent(m[1]); } catch { return json(400, { error: "invalid-support-id" }, { origin }); }
    return handleBlocklist(env, origin, supportId);
  }
  if (path === "/hub/access-logs") {
    if (method !== "POST") return methodNotAllowed("POST", origin);
    return handleAccessLog(request, env, origin);
  }
  if (path === "/contacts") {
    if (method !== "POST") return methodNotAllowed("POST", origin);
    return handleContact(request, env, origin);
  }
  if (path === "/hub/waitlist") {
    if (method !== "POST") return methodNotAllowed("POST", origin);
    return handleWaitlist(request, env, origin);
  }

  // ---- ほかの Worker から（X-Internal-Key。Origin は問わない） ----
  if (path === "/internal/authz/developer") {
    if (method !== "GET") return methodNotAllowed("GET", origin);
    return handleInternalDeveloper(request, env, origin, url);
  }
  if (path === "/internal/authz/invite") {
    if (method !== "GET") return methodNotAllowed("GET", origin);
    return handleInternalInvite(request, env, origin, url);
  }
  m = /^\/internal\/entitlements\/([^/]+)$/.exec(path);
  if (m) {
    let uid; try { uid = decodeURIComponent(m[1]); } catch { return json(400, { error: "invalid-uid" }, { origin }); }
    if (method === "GET") return handleInternalEntitlement(request, env, origin, uid);
    if (method === "PUT") return handleInternalEntitlementPut({ request, env, origin, uid });
    return methodNotAllowed("GET, PUT", origin);
  }
  // Phase 4-D: 決済（billing Worker 用）
  // Phase 5-A: billing 設定（KV）
  if (path === "/internal/config/billing") {
    if (method !== "GET") return methodNotAllowed("GET", origin);
    return handleInternalConfigBillingGet({ request, env, origin });
  }
  if (path === "/internal/subscriptions") {
    if (method !== "GET") return methodNotAllowed("GET", origin);
    return handleInternalSubscriptionList({ request, env, origin, url });
  }
  m = /^\/internal\/invites\/([^/]+)$/.exec(path);
  if (m) {
    if (method !== "GET") return methodNotAllowed("GET", origin);
    let email; try { email = decodeURIComponent(m[1]); } catch { return json(400, { error: "invalid-email" }, { origin }); }
    return handleInternalInviteGet({ request, env, origin, email });
  }
  m = /^\/internal\/subscriptions\/([^/]+)$/.exec(path);
  if (m) {
    let subscriptionId; try { subscriptionId = decodeURIComponent(m[1]); } catch { return json(400, { error: "invalid-subscription-id" }, { origin }); }
    if (method === "GET") return handleInternalSubscriptionGet({ request, env, origin, subscriptionId });
    if (method === "PUT") return handleInternalSubscriptionPut({ request, env, origin, subscriptionId });
    if (method === "PATCH") return handleInternalSubscriptionPatch({ request, env, origin, subscriptionId });
    if (method === "DELETE") return handleInternalSubscriptionDelete({ request, env, origin, subscriptionId });
    return methodNotAllowed("GET, PUT, PATCH, DELETE", origin);
  }
  m = /^\/internal\/billing-events\/([^/]+)$/.exec(path);
  if (m) {
    let eventId; try { eventId = decodeURIComponent(m[1]); } catch { return json(400, { error: "invalid-event-id" }, { origin }); }
    if (method === "GET") return handleInternalBillingEventGet({ request, env, origin, eventId });
    if (method === "PUT") return handleInternalBillingEventPut({ request, env, origin, eventId });
    return methodNotAllowed("GET, PUT", origin);
  }
  // Phase 4-B: accounts 本体（存在・中身）
  m = /^\/internal\/accounts\/([^/]+)$/.exec(path);
  if (m) {
    if (method !== "GET") return methodNotAllowed("GET", origin);
    let uid; try { uid = decodeURIComponent(m[1]); } catch { return json(400, { error: "invalid-uid" }, { origin }); }
    return handleInternalAccount({ request, env, origin, uid });
  }
  // Phase 4-B: hub_identities（SK Hub ID ↔ SK Hub Account の対応表）
  if (path === "/internal/identities") {
    if (method !== "GET") return methodNotAllowed("GET", origin);
    return handleInternalIdentityList({ request, env, origin, url });
  }
  m = /^\/internal\/identities\/([^/]+)$/.exec(path);
  if (m) {
    let identityUid; try { identityUid = decodeURIComponent(m[1]); } catch { return json(400, { error: "invalid-uid" }, { origin }); }
    if (method === "GET") return handleInternalIdentityGet({ request, env, origin, identityUid });
    if (method === "PUT") return handleInternalIdentityPut({ request, env, origin, identityUid });
    if (method === "DELETE") return handleInternalIdentityDelete({ request, env, origin, identityUid });
    return methodNotAllowed("GET, PUT, DELETE", origin);
  }

  // ---- ログインが必要（dual verify） ----
  const route = matchAuthRoute(path);
  if (route) {
    if (!route.methods.includes(method)) return methodNotAllowed(route.methods.join(", "), origin);
    const auth = await authenticate(request, env);
    if (auth.error) return json(auth.status, { error: auth.error }, { origin });
    return route.handle({ request, env, origin, url, method, principal: auth.principal });
  }

  return json(404, { error: "not-found" }, { origin });
}

// ログインが必要な経路の対応表（パス → 許可メソッドとハンドラ）。該当なしは null
function matchAuthRoute(path) {
  let m;
  if (path === "/config/billing") return { methods: ["GET"], handle: (c) => handleBillingConfig(c.env, c.origin) };
  if (path === "/config/developers") return { methods: ["GET"], handle: (c) => handleDevelopersConfig(c.env, c.origin, c.principal) };
  if (path === "/authz/developer") return { methods: ["GET"], handle: (c) => handleDeveloperCheck(c.env, c.origin, c.principal) };
  if (path === "/authz/invite") return { methods: ["GET"], handle: (c) => handleInviteCheck(c.env, c.origin, c.principal, c.url) };
  if (path === "/me/entitlements") return { methods: ["GET"], handle: (c) => handleMyEntitlements(c.env, c.origin, c.principal) };
  m = /^\/entitlements\/([^/]+)$/.exec(path);
  if (m) {
    let uid; try { uid = decodeURIComponent(m[1]); } catch { uid = ""; }
    return { methods: ["GET"], handle: (c) => handleEntitlementByUid(c.env, c.origin, c.principal, uid) };
  }
  // ---- Phase 4-B: accounts 本体・notices ----
  if (path === "/me/account") {
    return {
      methods: ["GET", "POST", "PATCH", "DELETE"],
      handle: (c) => {
        if (c.method === "GET") return handleGetMyAccount(c);
        if (c.method === "POST") return handleCreateMyAccount(c);
        if (c.method === "PATCH") return handleUpdateMyAccount(c);
        return handleDeleteMyAccount(c);
      }
    };
  }
  if (path === "/me/notices") return { methods: ["GET"], handle: (c) => handleListMyNotices(c) };
  if (path === "/me/notices/seen") return { methods: ["POST"], handle: (c) => handleMarkNoticesSeen(c) };
  m = /^\/me\/notices\/([^/]+)$/.exec(path);
  if (m) {
    let noticeId; try { noticeId = decodeURIComponent(m[1]); } catch { noticeId = ""; }
    return { methods: ["DELETE"], handle: (c) => handleDeleteMyNotice({ ...c, noticeId }) };
  }
  if (path === "/accounts") return { methods: ["GET"], handle: (c) => handleListAccounts(c) };
  m = /^\/accounts\/([^/]+)$/.exec(path);
  if (m) {
    let uid; try { uid = decodeURIComponent(m[1]); } catch { uid = ""; }
    return { methods: ["GET"], handle: (c) => handleGetAccount({ ...c, uid }) };
  }
  m = /^\/accounts\/([^/]+)\/notices$/.exec(path);
  if (m) {
    let uid; try { uid = decodeURIComponent(m[1]); } catch { uid = ""; }
    return { methods: ["POST"], handle: (c) => handleCreateNotice({ ...c, uid }) };
  }
  // ---- Phase 4-C: SK Study（ルート表は study-routes.js） ----
  const studyRoute = matchStudyRoute(path);
  if (studyRoute) return studyRoute;
  // ---- Phase 4-D: 残りの API（ルート表は routes4d.js） ----
  const p4dRoute = matchPhase4dRoute(path);
  if (p4dRoute) return p4dRoute;
  return null;
}

export default {
  async fetch(request, env) {
    try {
      return withSecurityHeaders(await handle(request, env || {}));
    } catch (e) {
      // 値は出さない（エラーの種類だけ）
      console.error("hub-data-failed", String((e && e.message) || e).slice(0, 80));
      return withSecurityHeaders(json(500, { error: "server" }));
    }
  },

  // Cron Triggers（1 時間ごと）。housekeeping.sql の 9 本を順に流す。消えた行数だけをログに残す（値・メール・UA は出さない）
  async scheduled(event, env) {
    try {
      const result = await runHousekeeping(env && env.DB);
      console.log("housekeeping", JSON.stringify(result));
    } catch (e) {
      console.error("housekeeping-failed", String((e && e.message) || e).slice(0, 80));
    }
  }
};
