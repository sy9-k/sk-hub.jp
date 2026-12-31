// SK Hub Data（data.sk-hub.jp）— Phase 4-D: 管理画面・決済の受け皿の API
//
// 対象（Firestore ルール firestore-rules-prod-2026-12-26.txt §D・§C）:
//   admin_logs（操作の記録）・contacts（お問い合わせの閲覧・対応）・hub_waitlist（閲覧・削除）・
//   hub_access_logs（閲覧・削除）・hub_blocklist（一覧・追加・解除）・hub_invites（招待の一覧・作成・変更・削除）・
//   hub_entitlements（プランの権利の一覧・付与・取消。内部 API は billing Worker 用）・
//   hub_subscriptions / hub_billing_events（決済。読みは本人・開発者、書きは /internal/… = billing Worker 用）・
//   category_history（ブロックリストの変更履歴）・view_pages / view_docs / view_page_private（SK Share の管理）
// ・対応表: 管理画面の操作は開発者（isDeveloper）だけ。Firestore の staff（can('share.*') など）は D1 に移していない
//   （staff・staffInvites は schema.sql に無い）ので、スタッフ権限の分岐は付けない（DESIGN §7 の差分）。
// ・view_page_private の password は列が無いので、読まない・返さない・書かない。
// ・書き込みは RATE_LIMIT を uid ごとに 1 回（admin-write:<uid>）。

import { json, readJson, rateLimitKey, isBoundedString, byteLength, isValidUid, isUuid, PAGE_ID_RE, DOC_ID_RE } from "./http.js";
import { isDeveloper, checkInternal } from "./auth.js";
import {
  dbMissing, onlyKeys, changesOf, parseJsonObject, parseJsonArray, parseLimit,
  isMs, normEmail, isValidEmailString, inviteSelfEmail, P4D_MAX, isDocId
} from "./phase4d-core.js";

const RATE_PREFIX = "admin-write";

function limited(env, origin, principal) {
  return rateLimitKey(env, `${RATE_PREFIX}:${principal.uid}`, origin);
}

async function devOnly(env, principal, origin) {
  if (!(await isDeveloper(env.DB, principal))) return json(403, { error: "not-developer" }, { origin });
  return null;
}

// ---------- view ----------

export function adminLogView(r) {
  return { id: r.log_id, action: r.action, target: r.target, detail: r.detail, uid: r.uid, createdAt: r.created_at, expireAt: r.expire_at };
}
export function contactView(r) {
  return {
    id: r.contact_id, kind: r.kind, product: r.product, message: r.message, email: r.email,
    supportId: r.support_id, userAgent: r.user_agent, language: r.language, status: r.status,
    uid: r.uid == null ? null : r.uid, via: r.via == null ? null : r.via,
    createdAt: r.created_at, handledAt: r.handled_at == null ? null : r.handled_at,
    repliedAt: r.replied_at == null ? null : r.replied_at, expireAt: r.expire_at == null ? null : r.expire_at
  };
}
export function waitlistView(r) {
  return { id: r.entry_id, product: r.product, email: r.email, createdAt: r.created_at };
}
export function accessLogView(r) {
  return {
    id: r.log_id, uuid: r.uuid, page: r.page, referrer: r.referrer, userAgent: r.user_agent,
    language: r.language, status: r.status, createdAt: r.created_at, expireAt: r.expire_at == null ? null : r.expire_at
  };
}
export function blocklistView(r) {
  return { supportId: r.support_id, reason: r.reason, createdAt: r.created_at == null ? null : r.created_at, createdBy: r.created_by == null ? null : r.created_by };
}
export function inviteView(r) {
  return {
    email: r.email, products: parseJsonArray(r.products_json) || [], createdAt: r.created_at,
    createdBy: r.created_by, mailedAt: r.mailed_at == null ? null : r.mailed_at
  };
}
export function entitlementView(r) {
  return {
    uid: r.uid, plans: parseJsonObject(r.plans_json) || {},
    flags: r.flags_json == null ? null : (parseJsonArray(r.flags_json) || []), updatedAt: r.updated_at
  };
}
export function subscriptionView(r) {
  return {
    id: r.subscription_id, ownerType: r.owner_type, ownerId: r.owner_id, plan: r.plan, interval: r.interval,
    currency: r.currency, status: r.status, currentPeriodEnd: r.current_period_end == null ? null : r.current_period_end,
    cancelAtPeriodEnd: Number(r.cancel_at_period_end) === 1, stripeCustomerId: r.stripe_customer_id,
    stripeSubscriptionId: r.stripe_subscription_id, updatedAt: r.updated_at, updatedBy: r.updated_by
  };
}
export function billingEventView(r) {
  return { id: r.event_id, type: r.type, livemode: Number(r.livemode) === 1, receivedAt: r.received_at, uid: r.uid, subscriptionId: r.subscription_id };
}
export function categoryHistoryView(r) {
  return { id: r.history_id, json: r.json, version: r.version, savedAt: r.saved_at, savedBy: r.saved_by };
}
export function viewPageView(r) {
  return {
    pageId: r.page_id, title: r.title, note: r.note, items: parseJsonArray(r.items_json) || [],
    enabled: Number(r.enabled) === 1, expiresAt: r.expires_at == null ? null : r.expires_at,
    createdAt: r.created_at, updatedAt: r.updated_at
  };
}
export function viewDocView(r) {
  return { docId: r.doc_id, html: r.html, updatedAt: r.updated_at };
}
export function viewPrivateView(r) {
  return { pageId: r.page_id, memo: r.memo, updatedAt: r.updated_at };
}

const LOG_COLS = "log_id, action, target, detail, uid, created_at, expire_at";
const CONTACT_COLS = "contact_id, kind, product, message, email, support_id, user_agent, language, status, uid, via, created_at, handled_at, replied_at, expire_at";
const ACCESS_COLS = "log_id, uuid, page, referrer, user_agent, language, status, created_at, expire_at";
const INVITE_COLS = "email, products_json, created_at, created_by, mailed_at";
const ENT_COLS = "uid, plans_json, flags_json, updated_at";
const SUB_COLS = "subscription_id, owner_type, owner_id, plan, interval, currency, status, current_period_end, cancel_at_period_end, stripe_customer_id, stripe_subscription_id, updated_at, updated_by";
const EVENT_COLS = "event_id, type, livemode, received_at, uid, subscription_id";
const VIEWPAGE_COLS = "page_id, title, note, items_json, enabled, expires_at, created_at, updated_at";

// ---------- admin_logs ----------

export async function handleListAdminLogs({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const limit = parseLimit(url, 300, 500);
  if (limit === null) return json(400, { error: "invalid-limit" }, { origin });
  const rows = (await env.DB.prepare(
    `SELECT ${LOG_COLS} FROM admin_logs ORDER BY created_at DESC, log_id ASC LIMIT ?`
  ).bind(limit).all()).results || [];
  return json(200, { logs: rows.map(adminLogView) }, { origin });
}

// POST /admin/logs → { action, target?, detail?, expireAt? }（expireAt は既定で 365 日後、最大 366 日後）
export async function handleCreateAdminLog({ request, env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const blocked = await limited(env, origin, principal); if (blocked) return blocked;
  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["action", "target", "detail", "expireAt"])) return json(400, { error: "invalid-field" }, { origin });
  if (!isBoundedString(b.action, 0, P4D_MAX.action40)) return json(400, { error: "invalid-action" }, { origin });
  const target = b.target === undefined ? "" : b.target;
  const detail = b.detail === undefined ? "" : b.detail;
  if (!isBoundedString(target, 0, P4D_MAX.target200)) return json(400, { error: "invalid-target" }, { origin });
  if (!isBoundedString(detail, 0, P4D_MAX.detail500)) return json(400, { error: "invalid-detail" }, { origin });
  const now = Date.now();
  let expireAt = now + 365 * 86400000;
  if ("expireAt" in b) {
    if (!isMs(b.expireAt) || b.expireAt > now + 366 * 86400000) return json(400, { error: "invalid-expire-at" }, { origin });
    expireAt = b.expireAt;
  }
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO admin_logs (log_id, action, target, detail, uid, created_at, expire_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, b.action, target, detail, principal.uid, now, expireAt).run();
  return json(201, { log: adminLogView({ log_id: id, action: b.action, target, detail, uid: principal.uid, created_at: now, expire_at: expireAt }) }, { origin });
}

export async function handleDeleteAdminLog({ env, origin, principal, logId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!isDocId(logId, 128)) return json(400, { error: "invalid-log-id" }, { origin });
  const row = await env.DB.prepare("SELECT expire_at FROM admin_logs WHERE log_id = ?").bind(logId).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  if (Number(row.expire_at) >= Date.now()) return json(403, { error: "not-expired" }, { origin });
  await env.DB.prepare("DELETE FROM admin_logs WHERE log_id = ?").bind(logId).run();
  return json(200, { ok: true }, { origin });
}

// ---------- contacts（公開 POST は 4-A。ここは管理側の閲覧・対応・削除） ----------

export async function handleListContacts({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const limit = parseLimit(url, 100, 500);
  if (limit === null) return json(400, { error: "invalid-limit" }, { origin });
  const conds = [];
  const args = [];
  const status = url.searchParams.get("status") || "";
  if (status) { if (status !== "new" && status !== "done") return json(400, { error: "invalid-status" }, { origin }); conds.push("status = ?"); args.push(status); }
  const uid = url.searchParams.get("uid") || "";
  if (uid) { if (!isValidUid(uid)) return json(400, { error: "invalid-uid" }, { origin }); conds.push("uid = ?"); args.push(uid); }
  const supportId = (url.searchParams.get("supportId") || "").toLowerCase();
  if (supportId) { if (!isUuid(supportId)) return json(400, { error: "invalid-support-id" }, { origin }); conds.push("support_id = ?"); args.push(supportId); }
  const where = conds.length ? ` WHERE ${conds.join(" AND ")}` : "";
  const rows = (await env.DB.prepare(
    `SELECT ${CONTACT_COLS} FROM contacts${where} ORDER BY created_at DESC, contact_id ASC LIMIT ?`
  ).bind(...args, limit).all()).results || [];
  return json(200, { contacts: rows.map(contactView) }, { origin });
}

export async function handleGetContact({ env, origin, principal, contactId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!isDocId(contactId, 128)) return json(400, { error: "invalid-contact-id" }, { origin });
  const row = await env.DB.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE contact_id = ?`).bind(contactId).first();
  return json(200, { contact: row ? contactView(row) : null }, { origin });
}

// PATCH /admin/contacts/:contactId → { status?, handledAt?, repliedAt?, expireAt? }（null で消す）
export async function handlePatchContact({ request, env, origin, principal, contactId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!isDocId(contactId, 128)) return json(400, { error: "invalid-contact-id" }, { origin });
  const blocked = await limited(env, origin, principal); if (blocked) return blocked;
  const row = await env.DB.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE contact_id = ?`).bind(contactId).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["status", "handledAt", "repliedAt", "expireAt"])) return json(400, { error: "invalid-field" }, { origin });
  if (!Object.keys(b).length) return json(400, { error: "no-fields" }, { origin });
  let status = row.status, handledAt = row.handled_at, repliedAt = row.replied_at, expireAt = row.expire_at;
  if ("status" in b) { if (b.status !== "new" && b.status !== "done") return json(400, { error: "invalid-status" }, { origin }); status = b.status; }
  for (const [k, cur] of [["handledAt", handledAt], ["repliedAt", repliedAt], ["expireAt", expireAt]]) {
    if (!(k in b)) continue;
    if (b[k] === null) { if (k === "handledAt") handledAt = null; else if (k === "repliedAt") repliedAt = null; else expireAt = null; continue; }
    if (!isMs(b[k])) return json(400, { error: "invalid-" + k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()) }, { origin });
    if (k === "handledAt") handledAt = b[k]; else if (k === "repliedAt") repliedAt = b[k]; else expireAt = b[k];
  }
  await env.DB.prepare("UPDATE contacts SET status = ?, handled_at = ?, replied_at = ?, expire_at = ? WHERE contact_id = ?")
    .bind(status, handledAt, repliedAt, expireAt, contactId).run();
  const updated = await env.DB.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE contact_id = ?`).bind(contactId).first();
  return json(200, { contact: contactView(updated) }, { origin });
}

export async function handleDeleteContact({ env, origin, principal, contactId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!isDocId(contactId, 128)) return json(400, { error: "invalid-contact-id" }, { origin });
  const res = await env.DB.prepare("DELETE FROM contacts WHERE contact_id = ?").bind(contactId).run();
  return json(200, { ok: true, deleted: changesOf(res) > 0 }, { origin });
}

// ---------- hub_waitlist（公開 POST は 4-A） ----------

export async function handleListWaitlist({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const limit = parseLimit(url, 500, 500);
  if (limit === null) return json(400, { error: "invalid-limit" }, { origin });
  const rows = (await env.DB.prepare(
    "SELECT entry_id, product, email, created_at FROM hub_waitlist ORDER BY created_at ASC, entry_id ASC LIMIT ?"
  ).bind(limit).all()).results || [];
  return json(200, { waitlist: rows.map(waitlistView) }, { origin });
}

export async function handleDeleteWaitlistEntry({ env, origin, principal, entryId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!entryId || entryId.length > 300 || entryId.includes("/")) return json(400, { error: "invalid-entry-id" }, { origin });
  const res = await env.DB.prepare("DELETE FROM hub_waitlist WHERE entry_id = ?").bind(entryId).run();
  return json(200, { ok: true, deleted: changesOf(res) > 0 }, { origin });
}

// ---------- hub_access_logs（公開 POST は 4-A。ここは閲覧・削除） ----------

export async function handleListAccessLogs({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const limit = parseLimit(url, 100, 500);
  if (limit === null) return json(400, { error: "invalid-limit" }, { origin });
  const conds = [];
  const args = [];
  const uuid = (url.searchParams.get("uuid") || "").toLowerCase();
  if (uuid) { if (!isUuid(uuid)) return json(400, { error: "invalid-uuid" }, { origin }); conds.push("uuid = ?"); args.push(uuid); }
  const status = url.searchParams.get("status") || "";
  if (status) { if (status !== "normal" && status !== "blocked") return json(400, { error: "invalid-status" }, { origin }); conds.push("status = ?"); args.push(status); }
  const site = url.searchParams.get("site") || "";
  if (site) {
    if (site === "old") { conds.push("page >= ? AND page < ?"); args.push("https://sy9-k.github.io", "https://sy9-k.github.io\uffff"); }
    else if (site === "new") { conds.push("page >= ? AND page < ?"); args.push("https://sk-hub.jp", "https://sk-hub.jp\uffff"); }
    else return json(400, { error: "invalid-site" }, { origin });
  }
  const where = conds.length ? ` WHERE ${conds.join(" AND ")}` : "";
  const rows = (await env.DB.prepare(
    `SELECT ${ACCESS_COLS} FROM hub_access_logs${where} ORDER BY created_at DESC, log_id ASC LIMIT ?`
  ).bind(...args, limit).all()).results || [];
  return json(200, { logs: rows.map(accessLogView) }, { origin });
}

export async function handleDeleteAccessLog({ env, origin, principal, logId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!isDocId(logId, 128)) return json(400, { error: "invalid-log-id" }, { origin });
  const res = await env.DB.prepare("DELETE FROM hub_access_logs WHERE log_id = ?").bind(logId).run();
  return json(200, { ok: true, deleted: changesOf(res) > 0 }, { origin });
}

// ---------- hub_blocklist（公開 GET は 4-A。ここは一覧・追加・解除） ----------

export async function handleListBlocklist({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const limit = parseLimit(url, 500, 500);
  if (limit === null) return json(400, { error: "invalid-limit" }, { origin });
  const rows = (await env.DB.prepare(
    "SELECT support_id, reason, created_at, created_by FROM hub_blocklist ORDER BY created_at DESC, support_id ASC LIMIT ?"
  ).bind(limit).all()).results || [];
  return json(200, { blocklist: rows.map(blocklistView) }, { origin });
}

// PUT /admin/blocklist/:supportId → { reason? }（新規だけ。既にあれば 409 already-exists）
export async function handlePutBlocklistEntry({ request, env, origin, principal, supportId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!isUuid(supportId) || supportId !== supportId.toLowerCase()) return json(400, { error: "invalid-support-id" }, { origin });
  const blocked = await limited(env, origin, principal); if (blocked) return blocked;
  const parsed = await readJson(request, 1 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["reason"])) return json(400, { error: "invalid-field" }, { origin });
  const reason = b.reason === undefined ? "" : b.reason;
  if (!isBoundedString(reason, 0, P4D_MAX.reason200)) return json(400, { error: "invalid-reason" }, { origin });
  const now = Date.now();
  try {
    await env.DB.prepare("INSERT INTO hub_blocklist (support_id, reason, created_at, created_by) VALUES (?, ?, ?, ?)")
      .bind(supportId, reason, now, principal.uid).run();
  } catch (e) {
    if (/UNIQUE|PRIMARY KEY/i.test(String((e && e.message) || e))) return json(409, { error: "already-exists" }, { origin });
    throw e;
  }
  return json(201, { blocklist: blocklistView({ support_id: supportId, reason, created_at: now, created_by: principal.uid }) }, { origin });
}

export async function handleDeleteBlocklistEntry({ env, origin, principal, supportId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!isUuid(supportId)) return json(400, { error: "invalid-support-id" }, { origin });
  const res = await env.DB.prepare("DELETE FROM hub_blocklist WHERE support_id = ?").bind(supportId.toLowerCase()).run();
  return json(200, { ok: true, deleted: changesOf(res) > 0 }, { origin });
}

// ---------- hub_invites ----------

export async function handleListInvites({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const limit = parseLimit(url, 500, 500);
  if (limit === null) return json(400, { error: "invalid-limit" }, { origin });
  const rows = (await env.DB.prepare(
    `SELECT ${INVITE_COLS} FROM hub_invites ORDER BY created_at DESC, email ASC LIMIT ?`
  ).bind(limit).all()).results || [];
  return json(200, { invites: rows.map(inviteView) }, { origin });
}

// GET /admin/invites/:email → 開発者か、本人（Google ログイン＋メール確認済みでメール一致）だけ
export async function handleGetInvite({ env, origin, principal, email }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const e = normEmail(email);
  if (!isValidEmailString(e)) return json(400, { error: "invalid-email" }, { origin });
  const dev = await isDeveloper(env.DB, principal);
  const self = inviteSelfEmail(principal);
  if (!dev && (!self || self !== e)) return json(403, { error: "forbidden" }, { origin });
  const row = await env.DB.prepare(`SELECT ${INVITE_COLS} FROM hub_invites WHERE email = ?`).bind(e).first();
  return json(200, { invite: row ? inviteView(row) : null }, { origin });
}

// PUT /admin/invites/:email → { products }（作る 201 / 招待し直す 200。mailed_at は消す）
export async function handlePutInvite({ request, env, origin, principal, email }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const e = normEmail(email);
  if (!isValidEmailString(e) || email !== e) return json(400, { error: "invalid-email" }, { origin });
  const blocked = await limited(env, origin, principal); if (blocked) return blocked;
  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["products"])) return json(400, { error: "invalid-field" }, { origin });
  const allowedProducts = ["study", "office", "yfilter", "*"];
  if (!Array.isArray(b.products) || b.products.length < 1 || b.products.length > 5) return json(400, { error: "invalid-products" }, { origin });
  for (const p of b.products) if (!allowedProducts.includes(p)) return json(400, { error: "invalid-products" }, { origin });
  const now = Date.now();
  const existing = await env.DB.prepare("SELECT email FROM hub_invites WHERE email = ?").bind(e).first();
  if (existing) {
    await env.DB.prepare("UPDATE hub_invites SET products_json = ?, created_at = ?, created_by = ?, mailed_at = NULL WHERE email = ?")
      .bind(JSON.stringify(b.products), now, principal.uid, e).run();
  } else {
    await env.DB.prepare("INSERT INTO hub_invites (email, products_json, created_at, created_by, mailed_at) VALUES (?, ?, ?, ?, NULL)")
      .bind(e, JSON.stringify(b.products), now, principal.uid).run();
  }
  const row = await env.DB.prepare(`SELECT ${INVITE_COLS} FROM hub_invites WHERE email = ?`).bind(e).first();
  return json(existing ? 200 : 201, { invite: inviteView(row) }, { origin });
}

// POST /admin/invites/:email/mailed → mailed_at = いまの時刻
export async function handleMarkInviteMailed({ env, origin, principal, email }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const e = normEmail(email);
  if (!isValidEmailString(e)) return json(400, { error: "invalid-email" }, { origin });
  const res = await env.DB.prepare("UPDATE hub_invites SET mailed_at = ? WHERE email = ?").bind(Date.now(), e).run();
  if (changesOf(res) === 0) return json(404, { error: "not-found" }, { origin });
  const row = await env.DB.prepare(`SELECT ${INVITE_COLS} FROM hub_invites WHERE email = ?`).bind(e).first();
  return json(200, { invite: inviteView(row) }, { origin });
}

export async function handleDeleteInvite({ env, origin, principal, email }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const e = normEmail(email);
  if (!isValidEmailString(e)) return json(400, { error: "invalid-email" }, { origin });
  const res = await env.DB.prepare("DELETE FROM hub_invites WHERE email = ?").bind(e).run();
  return json(200, { ok: true, deleted: changesOf(res) > 0 }, { origin });
}

// ---------- hub_entitlements（読みの土台は 4-A。ここは管理画面の一覧・付与・取消と billing 用の内部 API） ----------

const PLAN_KEYS = ["plus", "sponsor", "teacher", "yfilter"];

function validatePlansPatch(plans) {
  if (!plans || typeof plans !== "object" || Array.isArray(plans)) return false;
  for (const [k, v] of Object.entries(plans)) {
    if (!PLAN_KEYS.includes(k)) return false;
    if (v !== null && (typeof v !== "object" || Array.isArray(v))) return false;
  }
  return true;
}

function validateFlagsPatch(flags) {
  return Array.isArray(flags) && flags.length <= 10 && flags.every((f) => f === "mcp");
}

export async function handleAdminListEntitlements({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const limit = parseLimit(url, 500, 500);
  if (limit === null) return json(400, { error: "invalid-limit" }, { origin });
  const rows = (await env.DB.prepare(`SELECT ${ENT_COLS} FROM hub_entitlements ORDER BY updated_at DESC, uid ASC LIMIT ?`)
    .bind(limit).all()).results || [];
  return json(200, { entitlements: rows.map(entitlementView) }, { origin });
}

// PATCH /admin/entitlements/:uid → { plans?, flags? }
//   plans: { plus?: {...} | null, sponsor? ... }（null でそのプランを外す。ほかのプランは残す）/ flags: ['mcp']（置き換え）
export async function handlePatchEntitlement({ request, env, origin, principal, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!isValidUid(uid)) return json(400, { error: "invalid-uid" }, { origin });
  const blocked = await limited(env, origin, principal); if (blocked) return blocked;
  const parsed = await readJson(request, 16 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["plans", "flags"])) return json(400, { error: "invalid-field" }, { origin });
  if (!Object.keys(b).length) return json(400, { error: "no-fields" }, { origin });
  if ("plans" in b && !validatePlansPatch(b.plans)) return json(400, { error: "invalid-plans" }, { origin });
  if ("flags" in b && !validateFlagsPatch(b.flags)) return json(400, { error: "invalid-flags" }, { origin });

  // 読んで重ねて書くので、ほかの更新に負けていないときだけ書く CAS（最大 3 回）
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await env.DB.prepare(`SELECT ${ENT_COLS} FROM hub_entitlements WHERE uid = ?`).bind(uid).first();
    const plans = { ...(row ? (parseJsonObject(row.plans_json) || {}) : {}) };
    if ("plans" in b) {
      for (const [k, v] of Object.entries(b.plans)) {
        if (v === null) delete plans[k]; else plans[k] = v;
      }
    }
    let flagsJson = row ? row.flags_json : null;
    if ("flags" in b) flagsJson = JSON.stringify(b.flags);
    const plansJson = JSON.stringify(plans);
    const now = Date.now();
    if (row) {
      const res = await env.DB.prepare(
        "UPDATE hub_entitlements SET plans_json = ?, flags_json = ?, updated_at = ? WHERE uid = ? AND plans_json IS ? AND flags_json IS ?"
      ).bind(plansJson, flagsJson, now, uid, row.plans_json, row.flags_json).run();
      if (changesOf(res) === 0) continue;
    } else {
      try {
        await env.DB.prepare("INSERT INTO hub_entitlements (uid, plans_json, flags_json, updated_at) VALUES (?, ?, ?, ?)")
          .bind(uid, plansJson, flagsJson, now).run();
      } catch (e) {
        if (/UNIQUE|PRIMARY KEY/i.test(String((e && e.message) || e))) continue;
        throw e;
      }
    }
    const updated = await env.DB.prepare(`SELECT ${ENT_COLS} FROM hub_entitlements WHERE uid = ?`).bind(uid).first();
    return json(row ? 200 : 201, { entitlement: entitlementView(updated) }, { origin });
  }
  return json(409, { error: "conflict" }, { origin });
}

export async function handleDeleteEntitlement({ env, origin, principal, uid }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!isValidUid(uid)) return json(400, { error: "invalid-uid" }, { origin });
  const res = await env.DB.prepare("DELETE FROM hub_entitlements WHERE uid = ?").bind(uid).run();
  return json(200, { ok: true, deleted: changesOf(res) > 0 }, { origin });
}

// PUT /internal/entitlements/:uid（billing Worker 用）→ { plans?, flags? } を丸ごと置く
export async function handleInternalEntitlementPut({ request, env, origin, uid }) {
  const denied = checkInternal(request, env); if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return json(400, { error: "invalid-uid" }, { origin });
  const parsed = await readJson(request, 16 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["plans", "flags"])) return json(400, { error: "invalid-field" }, { origin });
  const plans = b.plans === undefined ? {} : b.plans;
  if (!plans || typeof plans !== "object" || Array.isArray(plans)) return json(400, { error: "invalid-plans" }, { origin });
  for (const k of Object.keys(plans)) if (!PLAN_KEYS.includes(k)) return json(400, { error: "invalid-plans" }, { origin });
  let flagsJson = null;
  if ("flags" in b && b.flags !== null) {
    if (!Array.isArray(b.flags) || b.flags.length > 10 || !b.flags.every((f) => typeof f === "string" && f.length <= 40)) {
      return json(400, { error: "invalid-flags" }, { origin });
    }
    flagsJson = JSON.stringify(b.flags);
  }
  const existing = await env.DB.prepare("SELECT uid FROM hub_entitlements WHERE uid = ?").bind(uid).first();
  const now = Date.now();
  if (existing) {
    await env.DB.prepare("UPDATE hub_entitlements SET plans_json = ?, flags_json = ?, updated_at = ? WHERE uid = ?")
      .bind(JSON.stringify(plans), flagsJson, now, uid).run();
  } else {
    await env.DB.prepare("INSERT INTO hub_entitlements (uid, plans_json, flags_json, updated_at) VALUES (?, ?, ?, ?)")
      .bind(uid, JSON.stringify(plans), flagsJson, now).run();
  }
  const row = await env.DB.prepare(`SELECT ${ENT_COLS} FROM hub_entitlements WHERE uid = ?`).bind(uid).first();
  return json(existing ? 200 : 201, { uid, entitlement: entitlementView(row) }, { origin });
}

// ---------- hub_subscriptions・hub_billing_events ----------

export async function handleListMySubscriptions({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const rows = (await env.DB.prepare(`SELECT ${SUB_COLS} FROM hub_subscriptions WHERE owner_id = ? ORDER BY updated_at DESC, subscription_id ASC`)
    .bind(principal.uid).all()).results || [];
  return json(200, { subscriptions: rows.map(subscriptionView) }, { origin });
}

export async function handleAdminListSubscriptions({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const limit = parseLimit(url, 100, 500);
  if (limit === null) return json(400, { error: "invalid-limit" }, { origin });
  const ownerId = url.searchParams.get("ownerId") || "";
  if (ownerId && !isValidUid(ownerId)) return json(400, { error: "invalid-owner-id" }, { origin });
  const rows = ownerId
    ? ((await env.DB.prepare(`SELECT ${SUB_COLS} FROM hub_subscriptions WHERE owner_id = ? ORDER BY updated_at DESC LIMIT ?`).bind(ownerId, limit).all()).results || [])
    : ((await env.DB.prepare(`SELECT ${SUB_COLS} FROM hub_subscriptions ORDER BY updated_at DESC LIMIT ?`).bind(limit).all()).results || []);
  return json(200, { subscriptions: rows.map(subscriptionView) }, { origin });
}

export async function handleAdminGetSubscription({ env, origin, principal, subscriptionId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!isDocId(subscriptionId, 128)) return json(400, { error: "invalid-subscription-id" }, { origin });
  const row = await env.DB.prepare(`SELECT ${SUB_COLS} FROM hub_subscriptions WHERE subscription_id = ?`).bind(subscriptionId).first();
  return json(200, { subscription: row ? subscriptionView(row) : null }, { origin });
}

// PUT /internal/subscriptions/:subscriptionId（billing Worker 用）→ 作成 201 / 置き換え 200
export async function handleInternalSubscriptionPut({ request, env, origin, subscriptionId }) {
  const denied = checkInternal(request, env); if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(subscriptionId, 128)) return json(400, { error: "invalid-subscription-id" }, { origin });
  const parsed = await readJson(request, 8 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["ownerType", "ownerId", "plan", "interval", "currency", "status", "currentPeriodEnd", "cancelAtPeriodEnd", "stripeCustomerId", "stripeSubscriptionId", "updatedBy"])) {
    return json(400, { error: "invalid-field" }, { origin });
  }
  const str = (v, max) => typeof v === "string" && byteLength(v) <= max;
  const ownerType = b.ownerType === undefined ? "user" : b.ownerType;
  const ownerId = b.ownerId;
  const plan = b.plan === undefined ? "plus" : b.plan;
  const interval = b.interval === undefined ? "month" : b.interval;
  const currency = b.currency === undefined ? "jpy" : b.currency;
  const status = b.status === undefined ? "active" : b.status;
  const cancel = b.cancelAtPeriodEnd === undefined ? false : b.cancelAtPeriodEnd;
  const updatedBy = b.updatedBy === undefined ? "" : b.updatedBy;
  const stripeCustomerId = b.stripeCustomerId === undefined ? "" : b.stripeCustomerId;
  const stripeSubscriptionId = b.stripeSubscriptionId === undefined ? "" : b.stripeSubscriptionId;
  if (!str(ownerId, 128) || !ownerId || !isValidUid(ownerId)) return json(400, { error: "invalid-owner-id" }, { origin });
  if (!str(ownerType, 40) || !str(plan, 40) || !str(interval, 40) || !str(currency, 40) || !str(status, 40)) return json(400, { error: "invalid-field" }, { origin });
  if (typeof cancel !== "boolean") return json(400, { error: "invalid-cancel-at-period-end" }, { origin });
  if (!str(stripeCustomerId, 255) || !str(stripeSubscriptionId, 255) || !str(updatedBy, 254)) return json(400, { error: "invalid-field" }, { origin });
  let currentPeriodEnd = null;
  if (b.currentPeriodEnd !== undefined && b.currentPeriodEnd !== null) {
    if (!isMs(b.currentPeriodEnd)) return json(400, { error: "invalid-current-period-end" }, { origin });
    currentPeriodEnd = b.currentPeriodEnd;
  }
  const existing = await env.DB.prepare("SELECT subscription_id FROM hub_subscriptions WHERE subscription_id = ?").bind(subscriptionId).first();
  const now = Date.now();
  if (existing) {
    await env.DB.prepare(
      "UPDATE hub_subscriptions SET owner_type = ?, owner_id = ?, plan = ?, interval = ?, currency = ?, status = ?, current_period_end = ?, cancel_at_period_end = ?, stripe_customer_id = ?, stripe_subscription_id = ?, updated_at = ?, updated_by = ? WHERE subscription_id = ?"
    ).bind(ownerType, ownerId, plan, interval, currency, status, currentPeriodEnd, cancel ? 1 : 0, stripeCustomerId, stripeSubscriptionId, now, updatedBy, subscriptionId).run();
  } else {
    await env.DB.prepare(
      "INSERT INTO hub_subscriptions (subscription_id, owner_type, owner_id, plan, interval, currency, status, current_period_end, cancel_at_period_end, stripe_customer_id, stripe_subscription_id, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(subscriptionId, ownerType, ownerId, plan, interval, currency, status, currentPeriodEnd, cancel ? 1 : 0, stripeCustomerId, stripeSubscriptionId, now, updatedBy).run();
  }
  const row = await env.DB.prepare(`SELECT ${SUB_COLS} FROM hub_subscriptions WHERE subscription_id = ?`).bind(subscriptionId).first();
  return json(existing ? 200 : 201, { subscription: subscriptionView(row), created: !existing }, { origin });
}

export async function handleInternalSubscriptionDelete({ request, env, origin, subscriptionId }) {
  const denied = checkInternal(request, env); if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(subscriptionId, 128)) return json(400, { error: "invalid-subscription-id" }, { origin });
  const res = await env.DB.prepare("DELETE FROM hub_subscriptions WHERE subscription_id = ?").bind(subscriptionId).run();
  return json(200, { ok: true, deleted: changesOf(res) > 0 }, { origin });
}

// GET /internal/subscriptions/:subscriptionId → { subscriptionId, subscription|null }（billing Worker の保存済み参照用）
export async function handleInternalSubscriptionGet({ request, env, origin, subscriptionId }) {
  const denied = checkInternal(request, env); if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(subscriptionId, 128)) return json(400, { error: "invalid-subscription-id" }, { origin });
  const row = await env.DB.prepare(`SELECT ${SUB_COLS} FROM hub_subscriptions WHERE subscription_id = ?`).bind(subscriptionId).first();
  return json(200, { subscriptionId, subscription: row ? subscriptionView(row) : null }, { origin });
}

// GET /internal/subscriptions?ownerId=&limit= → { subscriptions: [subscriptionView] }（billing の findSubscriptions 用。updated_at DESC）
export async function handleInternalSubscriptionList({ request, env, origin, url }) {
  const denied = checkInternal(request, env); if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const ownerId = url.searchParams.get("ownerId") || "";
  if (!ownerId || !isValidUid(ownerId)) return json(400, { error: "invalid-owner-id" }, { origin });
  const limit = parseLimit(url, 5, 500);
  if (limit === null) return json(400, { error: "invalid-limit" }, { origin });
  const rows = (await env.DB.prepare(`SELECT ${SUB_COLS} FROM hub_subscriptions WHERE owner_id = ? ORDER BY updated_at DESC, subscription_id ASC LIMIT ?`).bind(ownerId, limit).all()).results || [];
  return json(200, { subscriptions: rows.map(subscriptionView) }, { origin });
}

// PATCH /internal/subscriptions/:subscriptionId → { status?, updatedBy? } の部分更新（updated_at はサーバ時刻。無ければ 404）
//   billing の invoice.payment_failed（status=past_due のパッチ）をそのまま移すためのもの。ほかの列は変えない
export async function handleInternalSubscriptionPatch({ request, env, origin, subscriptionId }) {
  const denied = checkInternal(request, env); if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(subscriptionId, 128)) return json(400, { error: "invalid-subscription-id" }, { origin });
  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["status", "updatedBy"])) return json(400, { error: "invalid-field" }, { origin });
  if (!Object.keys(b).length) return json(400, { error: "no-fields" }, { origin });
  const str = (v, max) => typeof v === "string" && byteLength(v) <= max;
  if ("status" in b && (!str(b.status, 40) || !b.status)) return json(400, { error: "invalid-status" }, { origin });
  if ("updatedBy" in b && !str(b.updatedBy, 254)) return json(400, { error: "invalid-updated-by" }, { origin });
  const existing = await env.DB.prepare("SELECT status, updated_by FROM hub_subscriptions WHERE subscription_id = ?").bind(subscriptionId).first();
  if (!existing) return json(404, { error: "not-found" }, { origin });
  const status = "status" in b ? b.status : existing.status;
  const updatedBy = "updatedBy" in b ? b.updatedBy : existing.updated_by;
  const now = Date.now();
  await env.DB.prepare("UPDATE hub_subscriptions SET status = ?, updated_by = ?, updated_at = ? WHERE subscription_id = ?")
    .bind(status, updatedBy, now, subscriptionId).run();
  const row = await env.DB.prepare(`SELECT ${SUB_COLS} FROM hub_subscriptions WHERE subscription_id = ?`).bind(subscriptionId).first();
  return json(200, { subscription: subscriptionView(row) }, { origin });
}

// GET /internal/invites/:email → { email, invite | null, products }（admin 招待メール用。無ければ invite: null・products: []）
export async function handleInternalInviteGet({ request, env, origin, email }) {
  const denied = checkInternal(request, env); if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const e = normEmail(email);
  if (!isValidEmailString(e)) return json(400, { error: "invalid-email" }, { origin });
  const row = await env.DB.prepare(`SELECT ${INVITE_COLS} FROM hub_invites WHERE email = ?`).bind(e).first();
  const invite = row ? inviteView(row) : null;
  return json(200, { email: e, invite, products: invite ? invite.products : [] }, { origin });
}

export async function handleInternalBillingEventGet({ request, env, origin, eventId }) {
  const denied = checkInternal(request, env); if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(eventId, 200)) return json(400, { error: "invalid-event-id" }, { origin });
  const row = await env.DB.prepare(`SELECT ${EVENT_COLS} FROM hub_billing_events WHERE event_id = ?`).bind(eventId).first();
  return json(200, { eventId, event: row ? billingEventView(row) : null }, { origin });
}

// PUT /internal/billing-events/:eventId → 冪等: 新規 201 { created: true } / 既存 200 { created: false }
export async function handleInternalBillingEventPut({ request, env, origin, eventId }) {
  const denied = checkInternal(request, env); if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(eventId, 200)) return json(400, { error: "invalid-event-id" }, { origin });
  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["type", "livemode", "receivedAt", "uid", "subscriptionId"])) return json(400, { error: "invalid-field" }, { origin });
  const type = b.type === undefined ? "" : b.type;
  if (!(typeof type === "string" && byteLength(type) <= 120)) return json(400, { error: "invalid-type" }, { origin });
  const livemode = b.livemode === undefined ? false : b.livemode;
  if (typeof livemode !== "boolean") return json(400, { error: "invalid-livemode" }, { origin });
  const uid = b.uid === undefined ? "" : b.uid;
  const subscriptionId = b.subscriptionId === undefined ? "" : b.subscriptionId;
  if (!(typeof uid === "string" && byteLength(uid) <= 128) || !(typeof subscriptionId === "string" && byteLength(subscriptionId) <= 128)) {
    return json(400, { error: "invalid-field" }, { origin });
  }
  let receivedAt = Date.now();
  if (b.receivedAt !== undefined) {
    if (!isMs(b.receivedAt)) return json(400, { error: "invalid-received-at" }, { origin });
    receivedAt = b.receivedAt;
  }
  const res = await env.DB.prepare(
    "INSERT OR IGNORE INTO hub_billing_events (event_id, type, livemode, received_at, uid, subscription_id) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(eventId, type, livemode ? 1 : 0, receivedAt, uid, subscriptionId).run();
  const created = changesOf(res) > 0;
  const row = await env.DB.prepare(`SELECT ${EVENT_COLS} FROM hub_billing_events WHERE event_id = ?`).bind(eventId).first();
  return json(created ? 201 : 200, { created, event: billingEventView(row) }, { origin });
}

// ---------- category_history ----------

export async function handleListCategoryHistory({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const limit = parseLimit(url, 10, 100);
  if (limit === null) return json(400, { error: "invalid-limit" }, { origin });
  const rows = (await env.DB.prepare(
    "SELECT history_id, json, version, saved_at, saved_by FROM category_history ORDER BY saved_at DESC, history_id ASC LIMIT ?"
  ).bind(limit).all()).results || [];
  return json(200, { history: rows.map(categoryHistoryView) }, { origin });
}

export async function handleGetCategoryHistory({ env, origin, principal, historyId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!isDocId(historyId, 128)) return json(400, { error: "invalid-history-id" }, { origin });
  const row = await env.DB.prepare("SELECT history_id, json, version, saved_at, saved_by FROM category_history WHERE history_id = ?").bind(historyId).first();
  return json(200, { history: row ? categoryHistoryView(row) : null }, { origin });
}

// POST /admin/category-history → { json, version } → 201（保存のたびに前の内容を残す）
export async function handleCreateCategoryHistory({ request, env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const blocked = await limited(env, origin, principal); if (blocked) return blocked;
  const parsed = await readJson(request, 900 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["json", "version"])) return json(400, { error: "invalid-field" }, { origin });
  if (!(typeof b.json === "string" && byteLength(b.json) < P4D_MAX.html900000)) return json(400, { error: "invalid-json" }, { origin });
  if (!(Number.isInteger(b.version) && b.version >= 0)) return json(400, { error: "invalid-version" }, { origin });
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare("INSERT INTO category_history (history_id, json, version, saved_at, saved_by) VALUES (?, ?, ?, ?, ?)")
    .bind(id, b.json, b.version, now, principal.uid).run();
  return json(201, { history: categoryHistoryView({ history_id: id, json: b.json, version: b.version, saved_at: now, saved_by: principal.uid }) }, { origin });
}

// ---------- view_pages / view_docs / view_page_private（SK Share の管理。公開 GET は 4-A） ----------

export async function handleAdminListViewPages({ env, origin, principal, url }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const limit = parseLimit(url, 500, 500);
  if (limit === null) return json(400, { error: "invalid-limit" }, { origin });
  const rows = (await env.DB.prepare(`SELECT ${VIEWPAGE_COLS} FROM view_pages ORDER BY updated_at DESC, page_id ASC LIMIT ?`)
    .bind(limit).all()).results || [];
  return json(200, { pages: rows.map(viewPageView) }, { origin });
}

export async function handleAdminGetViewPage({ env, origin, principal, pageId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!PAGE_ID_RE.test(pageId)) return json(400, { error: "invalid-page-id" }, { origin });
  const row = await env.DB.prepare(`SELECT ${VIEWPAGE_COLS} FROM view_pages WHERE page_id = ?`).bind(pageId).first();
  const docs = (await env.DB.prepare("SELECT doc_id, html, updated_at FROM view_docs WHERE page_id = ? ORDER BY doc_id ASC").bind(pageId).all()).results || [];
  const priv = await env.DB.prepare("SELECT page_id, memo, updated_at FROM view_page_private WHERE page_id = ? AND doc_id = 'admin'").bind(pageId).first();
  return json(200, {
    page: row ? viewPageView(row) : null,
    docs: docs.map(viewDocView),
    private: priv ? viewPrivateView(priv) : null
  }, { origin });
}

// PUT /admin/view-pages/:pageId → { title, note?, items?, enabled?, expiresAt? }（作る 201 / 置き換え 200）
export async function handleAdminPutViewPage({ request, env, origin, principal, pageId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!PAGE_ID_RE.test(pageId)) return json(400, { error: "invalid-page-id" }, { origin });
  const blocked = await limited(env, origin, principal); if (blocked) return blocked;
  const parsed = await readJson(request, 128 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["title", "note", "items", "enabled", "expiresAt"])) return json(400, { error: "invalid-field" }, { origin });
  if (!isBoundedString(b.title, 1, 120)) return json(400, { error: "invalid-title" }, { origin });
  const note = b.note === undefined ? "" : b.note;
  if (!isBoundedString(note, 0, P4D_MAX.note3000)) return json(400, { error: "invalid-note" }, { origin });
  const items = b.items === undefined ? [] : b.items;
  if (!Array.isArray(items) || items.length > 30) return json(400, { error: "invalid-items" }, { origin });
  for (const it of items) if (!it || typeof it !== "object" || Array.isArray(it)) return json(400, { error: "invalid-items" }, { origin });
  const itemsJson = JSON.stringify(items);
  if (byteLength(itemsJson) > 100000) return json(400, { error: "invalid-items" }, { origin });
  const enabled = b.enabled === undefined ? false : b.enabled;
  if (typeof enabled !== "boolean") return json(400, { error: "invalid-enabled" }, { origin });
  let expiresAt = null;
  if ("expiresAt" in b && b.expiresAt !== null) {
    if (!isMs(b.expiresAt)) return json(400, { error: "invalid-expires-at" }, { origin });
    expiresAt = b.expiresAt;
  }
  const existing = await env.DB.prepare("SELECT page_id, created_at FROM view_pages WHERE page_id = ?").bind(pageId).first();
  const now = Date.now();
  if (existing) {
    await env.DB.prepare(
      "UPDATE view_pages SET title = ?, note = ?, items_json = ?, enabled = ?, expires_at = ?, updated_at = ? WHERE page_id = ?"
    ).bind(b.title, note, itemsJson, enabled ? 1 : 0, expiresAt, now, pageId).run();
  } else {
    await env.DB.prepare(
      "INSERT INTO view_pages (page_id, title, note, items_json, enabled, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(pageId, b.title, note, itemsJson, enabled ? 1 : 0, expiresAt, now, now).run();
  }
  const row = await env.DB.prepare(`SELECT ${VIEWPAGE_COLS} FROM view_pages WHERE page_id = ?`).bind(pageId).first();
  return json(existing ? 200 : 201, { page: viewPageView(row) }, { origin });
}

// DELETE /admin/view-pages/:pageId → ページ・HTML 文書・管理メモを 1 batch で消す
export async function handleAdminDeleteViewPage({ env, origin, principal, pageId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!PAGE_ID_RE.test(pageId)) return json(400, { error: "invalid-page-id" }, { origin });
  const existing = await env.DB.prepare("SELECT page_id FROM view_pages WHERE page_id = ?").bind(pageId).first();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM view_docs WHERE page_id = ?").bind(pageId),
    env.DB.prepare("DELETE FROM view_page_private WHERE page_id = ?").bind(pageId),
    env.DB.prepare("DELETE FROM view_pages WHERE page_id = ?").bind(pageId)
  ]);
  if (!existing) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}

export async function handleAdminListViewDocs({ env, origin, principal, pageId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!PAGE_ID_RE.test(pageId)) return json(400, { error: "invalid-page-id" }, { origin });
  const rows = (await env.DB.prepare("SELECT doc_id, length(html) AS html_length, updated_at FROM view_docs WHERE page_id = ? ORDER BY doc_id ASC")
    .bind(pageId).all()).results || [];
  return json(200, { docs: rows.map((r) => ({ docId: r.doc_id, htmlLength: r.html_length, updatedAt: r.updated_at })) }, { origin });
}

export async function handleAdminGetViewDoc({ env, origin, principal, pageId, docId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!PAGE_ID_RE.test(pageId) || !DOC_ID_RE.test(docId)) return json(400, { error: "invalid-id" }, { origin });
  const row = await env.DB.prepare("SELECT doc_id, html, updated_at FROM view_docs WHERE page_id = ? AND doc_id = ?").bind(pageId, docId).first();
  return json(200, { doc: row ? viewDocView(row) : null }, { origin });
}

// PUT /admin/view-pages/:pageId/docs/:docId → { html }（≤900,000 バイト）
export async function handleAdminPutViewDoc({ request, env, origin, principal, pageId, docId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!PAGE_ID_RE.test(pageId) || !DOC_ID_RE.test(docId)) return json(400, { error: "invalid-id" }, { origin });
  const blocked = await limited(env, origin, principal); if (blocked) return blocked;
  const parsed = await readJson(request, 1200 * 1000);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["html"])) return json(400, { error: "invalid-field" }, { origin });
  if (!isBoundedString(b.html, 0, P4D_MAX.html900000)) return json(400, { error: "invalid-html" }, { origin });
  const existing = await env.DB.prepare("SELECT doc_id FROM view_docs WHERE page_id = ? AND doc_id = ?").bind(pageId, docId).first();
  const now = Date.now();
  if (existing) {
    await env.DB.prepare("UPDATE view_docs SET html = ?, updated_at = ? WHERE page_id = ? AND doc_id = ?").bind(b.html, now, pageId, docId).run();
  } else {
    await env.DB.prepare("INSERT INTO view_docs (page_id, doc_id, html, updated_at) VALUES (?, ?, ?, ?)").bind(pageId, docId, b.html, now).run();
  }
  return json(existing ? 200 : 201, { doc: { docId, updatedAt: now } }, { origin });
}

export async function handleAdminDeleteViewDoc({ env, origin, principal, pageId, docId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!PAGE_ID_RE.test(pageId) || !DOC_ID_RE.test(docId)) return json(400, { error: "invalid-id" }, { origin });
  const res = await env.DB.prepare("DELETE FROM view_docs WHERE page_id = ? AND doc_id = ?").bind(pageId, docId).run();
  return json(200, { ok: true, deleted: changesOf(res) > 0 }, { origin });
}

export async function handleAdminGetViewPrivate({ env, origin, principal, pageId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!PAGE_ID_RE.test(pageId)) return json(400, { error: "invalid-page-id" }, { origin });
  const row = await env.DB.prepare("SELECT page_id, memo, updated_at FROM view_page_private WHERE page_id = ? AND doc_id = 'admin'").bind(pageId).first();
  return json(200, { private: row ? viewPrivateView(row) : null }, { origin });
}

// PUT /admin/view-pages/:pageId/private → { memo }（password は保存も返却もしない）
export async function handleAdminPutViewPrivate({ request, env, origin, principal, pageId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!PAGE_ID_RE.test(pageId)) return json(400, { error: "invalid-page-id" }, { origin });
  const blocked = await limited(env, origin, principal); if (blocked) return blocked;
  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["memo"])) return json(400, { error: "invalid-field" }, { origin });
  const memo = b.memo === undefined ? "" : b.memo;
  if (!isBoundedString(memo, 0, P4D_MAX.memo500)) return json(400, { error: "invalid-memo" }, { origin });
  const existing = await env.DB.prepare("SELECT page_id FROM view_page_private WHERE page_id = ? AND doc_id = 'admin'").bind(pageId).first();
  const now = Date.now();
  if (existing) {
    await env.DB.prepare("UPDATE view_page_private SET memo = ?, updated_at = ? WHERE page_id = ? AND doc_id = 'admin'").bind(memo, now, pageId).run();
  } else {
    await env.DB.prepare("INSERT INTO view_page_private (page_id, doc_id, memo, updated_at) VALUES (?, 'admin', ?, ?)").bind(pageId, memo, now).run();
  }
  return json(existing ? 200 : 201, { private: viewPrivateView({ page_id: pageId, memo, updated_at: now }) }, { origin });
}

export async function handleAdminDeleteViewPrivate({ env, origin, principal, pageId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  if (!PAGE_ID_RE.test(pageId)) return json(400, { error: "invalid-page-id" }, { origin });
  const res = await env.DB.prepare("DELETE FROM view_page_private WHERE page_id = ? AND doc_id = 'admin'").bind(pageId).run();
  return json(200, { ok: true, deleted: changesOf(res) > 0 }, { origin });
}
