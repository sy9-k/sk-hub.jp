// Phase 5-D-2: 管理画面（admin/*）と Y-FILTER. の管理コンソール（y-filter/console.js）の
//   data.sk-hub.jp（sk-hub-data）の API を呼ぶ薄い層。Firebase は読み込まない
//   ・呼ぶ側が ADMIN_DATA_API_ENABLED（admin/*）／YFILTER_DATA_API_ENABLED（console.js）で振り分ける。
//     OFF のあいだは呼ばれない（既存の Firestore のコードパスがそのまま通る）
//   ・認証は assets/hub/data-api.js の dataRequest(path, { auth: true })（dual verify。
//     新 Auth のアクセストークン → refresh → Firebase ID トークンの exchange → Firebase ID トークンのまま）
//   ・管理画面の API はすべて開発者（isDeveloper）だけ。スタッフ権限（staff・share.*）は D1 に無いので使わない
//   ・404 を「無い（null）」として扱う読み取りは *OrNull で包む（Firestore の exists() false と同じ意味）
//   ・設計・契約: work/sk-hub-phase4d/DESIGN.md §4・work/sk-hub-phase5d2/DESIGN.md
import { dataRequest } from "./data-api.js";

const enc = encodeURIComponent;
const auth = (path, opts = {}) => dataRequest(path, { ...opts, auth: true });
const qs = (params) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== "") s.set(k, String(v));
  const q = s.toString();
  return q ? "?" + q : "";
};
// data.sk-hub.jp の応答 { error: "<code>" } を、画面が使う symbol（"not-found" など）で見分ける
export function dataReason(err) {
  return err && typeof err.dataError === "string" ? err.dataError : "";
}
export function isDataError(err, reason) {
  return !!(err && err.name === "DataApiError" && err.dataError === reason);
}
// 404 を null に（「無い」を exists() false と同じ扱いにする読み取り）
async function orNull(promise) {
  try { return await promise; } catch (e) { if (e && e.status === 404) return null; throw e; }
}

// ---------- 開発者・設定（KV） ----------
export async function isDeveloper() {
  try {
    const res = await auth("/authz/developer");
    return !!(res && res.isDeveloper);
  } catch (e) { return false; }
}
export async function getBillingConfig() {
  return await orNull(auth("/config/billing")); // 無ければ null（{ publicOpen, updatedAt, updatedBy }）
}
export async function putBillingConfig(body) {
  const res = await auth("/admin/config/billing", { method: "PUT", body });
  return (res && res.config) || null;
}
export async function getMaintenanceConfig() {
  return await orNull(auth("/config/maintenance")); // 無ければ null
}
export async function putMaintenanceConfig(body) {
  const res = await auth("/admin/config/maintenance", { method: "PUT", body });
  return (res && res.config) || null;
}
export async function getCategoriesConfig() {
  return await orNull(auth("/config/categories")); // { json, version, updatedAt, updatedBy } | null
}
export async function getDevelopers() {
  const res = await auth("/config/developers");
  return (res && Array.isArray(res.uids)) ? res.uids : [];
}

// ---------- 操作の記録（admin_logs） ----------
export async function listLogs(limit = 300) {
  const res = await auth("/admin/logs" + qs({ limit }));
  return (res && res.logs) || [];
}
export async function createLog(body) {
  const res = await auth("/admin/logs", { method: "POST", body });
  return (res && res.log) || null;
}
export async function deleteLog(logId) {
  return await auth(`/admin/logs/${enc(logId)}`, { method: "DELETE" });
}

// ---------- お問い合わせ（contacts） ----------
export async function listContacts({ status, uid, supportId, limit } = {}) {
  const res = await auth("/admin/contacts" + qs({ status, uid, supportId, limit }));
  return (res && res.contacts) || [];
}
export async function getContact(contactId) {
  const res = await auth(`/admin/contacts/${enc(contactId)}`);
  return (res && res.contact) || null;
}
export async function patchContact(contactId, body) {
  const res = await auth(`/admin/contacts/${enc(contactId)}`, { method: "PATCH", body });
  return (res && res.contact) || null;
}
export async function deleteContact(contactId) {
  return await auth(`/admin/contacts/${enc(contactId)}`, { method: "DELETE" });
}

// ---------- アカウント（accounts・notices） ----------
export async function getAccountOrNull(uid) {
  try {
    const res = await auth(`/accounts/${enc(uid)}`);
    return (res && res.account) || null;
  } catch (e) {
    if (e && e.status === 404) return null; // この UID のアカウントは無い（Firestore の exists() false）
    throw e;
  }
}
// 新しい順の 1 ページ（既定 50・最大 200）。続きは nextBefore・nextBeforeUid を渡す
export async function listAccounts(limit = 50, { before, beforeUid } = {}) {
  const res = await auth("/accounts" + qs({ limit, before, beforeUid }));
  return res || { accounts: [], nextBefore: null, nextBeforeUid: null };
}
// 全件（ページをたどる。管理画面の人数の集計・お知らせの一斉送信用。既定は最大 5000 人で打ち切り）
export async function listAllAccounts(max = 5000) {
  const out = [];
  let before, beforeUid;
  while (out.length < max) {
    const res = await listAccounts(200, { before, beforeUid });
    const page = (res && res.accounts) || [];
    out.push(...page);
    if (page.length < 200 || res.nextBefore == null) break;
    before = res.nextBefore;
    beforeUid = res.nextBeforeUid;
  }
  return out.slice(0, max);
}
// お知らせを 1 件作る（開発者）。{ kind: "info"|"reply", title, body, contactId? }
export async function createNotice(uid, body) {
  const res = await auth(`/accounts/${enc(uid)}/notices`, { method: "POST", body });
  return (res && res.notice) || null;
}

// ---------- ブロックリスト（hub_blocklist） ----------
export async function listBlocklist(limit = 500) {
  const res = await auth("/admin/blocklist" + qs({ limit }));
  return (res && res.blocklist) || [];
}
export async function putBlocklist(supportId, reason) {
  const res = await auth(`/admin/blocklist/${enc(supportId)}`, { method: "PUT", body: { reason: String(reason || "").slice(0, 200) } });
  return (res && res.blocklist) || null;
}
export async function deleteBlocklist(supportId) {
  return await auth(`/admin/blocklist/${enc(supportId)}`, { method: "DELETE" });
}
// 公開の確認（ログイン不要）。GET /hub/blocklist/:supportId → { blocked }
export async function isBlocked(supportId) {
  try {
    const res = await dataRequest(`/hub/blocklist/${enc(String(supportId).toLowerCase())}`);
    return !!(res && res.blocked);
  } catch (e) {
    return false;
  }
}

// ---------- 早期アクセス（hub_waitlist） ----------
export async function listWaitlist(limit = 500) {
  const res = await auth("/admin/waitlist" + qs({ limit }));
  return (res && res.waitlist) || [];
}
export async function deleteWaitlistEntry(entryId) {
  return await auth(`/admin/waitlist/${enc(entryId)}`, { method: "DELETE" });
}

// ---------- アクセスチェックの記録（hub_access_logs） ----------
export async function listAccessLogs({ uuid, status, site, limit } = {}) {
  const res = await auth("/admin/access-logs" + qs({ uuid, status, site, limit }));
  return (res && res.logs) || [];
}
export async function deleteAccessLog(logId) {
  return await auth(`/admin/access-logs/${enc(logId)}`, { method: "DELETE" });
}

// ---------- 招待（hub_invites） ----------
export async function listInvites(limit = 500) {
  const res = await auth("/admin/invites" + qs({ limit }));
  return (res && res.invites) || [];
}
export async function putInvite(email, products) {
  const res = await auth(`/admin/invites/${enc(email)}`, { method: "PUT", body: { products } });
  return (res && res.invite) || null;
}
export async function markInviteMailed(email) {
  const res = await auth(`/admin/invites/${enc(email)}/mailed`, { method: "POST", body: {} });
  return (res && res.invite) || null;
}
export async function deleteInvite(email) {
  return await auth(`/admin/invites/${enc(email)}`, { method: "DELETE" });
}

// ---------- プランの権利（hub_entitlements） ----------
export async function listEntitlements(limit = 500) {
  const res = await auth("/admin/entitlements" + qs({ limit }));
  return (res && res.entitlements) || [];
}
// { uid, entitlement: { uid, plans, flags, updatedAt } | null }（開発者）
export async function getEntitlement(uid) {
  const res = await auth(`/entitlements/${enc(uid)}`);
  return (res && res.entitlement) || null;
}
export async function patchEntitlement(uid, body) {
  const res = await auth(`/admin/entitlements/${enc(uid)}`, { method: "PATCH", body });
  return (res && res.entitlement) || null;
}
export async function deleteEntitlement(uid) {
  return await auth(`/admin/entitlements/${enc(uid)}`, { method: "DELETE" });
}

// ---------- ブロックリストの変更履歴（category_history） ----------
export async function listCategoryHistory(limit = 10) {
  const res = await auth("/admin/category-history" + qs({ limit }));
  return (res && res.history) || [];
}

// ---------- SK Share（view_pages・view_docs・view_page_private） ----------
export async function listViewPages(limit = 500) {
  const res = await auth("/admin/view-pages" + qs({ limit }));
  return (res && res.pages) || [];
}
// { page | null, docs: [{ docId, html, updatedAt }], private: { memo, updatedAt } | null }
export async function getViewPage(pageId) {
  return await auth(`/admin/view-pages/${enc(pageId)}`);
}
export async function putViewPage(pageId, body) {
  const res = await auth(`/admin/view-pages/${enc(pageId)}`, { method: "PUT", body });
  return (res && res.page) || null;
}
export async function deleteViewPage(pageId) {
  return await auth(`/admin/view-pages/${enc(pageId)}`, { method: "DELETE" });
}
export async function putViewDoc(pageId, docId, html) {
  const res = await auth(`/admin/view-pages/${enc(pageId)}/docs/${enc(docId)}`, { method: "PUT", body: { html } });
  return (res && res.doc) || null;
}
export async function deleteViewDoc(pageId, docId) {
  return await auth(`/admin/view-pages/${enc(pageId)}/docs/${enc(docId)}`, { method: "DELETE" });
}
export async function putViewPrivate(pageId, memo) {
  const res = await auth(`/admin/view-pages/${enc(pageId)}/private`, { method: "PUT", body: { memo } });
  return (res && res.private) || null;
}

// ---------- SK Study の管理（指導者・編集者・総合管理者・認定コンテンツ） ----------
export async function listTeacherApps() {
  const res = await auth("/study/teacher-apps");
  return (res && res.apps) || [];
}
export async function patchTeacherApp(uid, body) {
  const res = await auth(`/study/teacher-apps/${enc(uid)}`, { method: "PATCH", body });
  return (res && res.app) || null;
}
export async function listTeachers() {
  const res = await auth("/study/teachers");
  return (res && res.teachers) || [];
}
export async function putTeacher(uid, body) {
  const res = await auth(`/study/teachers/${enc(uid)}`, { method: "PUT", body });
  return (res && res.teacher) || null;
}
export async function deleteTeacher(uid) {
  return await auth(`/study/teachers/${enc(uid)}`, { method: "DELETE" });
}
export async function listContentEditors() {
  const res = await auth("/study/content-editors");
  return (res && res.editors) || [];
}
export async function putContentEditor(uid, body) {
  const res = await auth(`/study/content-editors/${enc(uid)}`, { method: "PUT", body });
  return (res && res.editor) || null;
}
export async function deleteContentEditor(uid) {
  return await auth(`/study/content-editors/${enc(uid)}`, { method: "DELETE" });
}
export async function listStudyAdmins() {
  const res = await auth("/study/admins");
  return (res && res.admins) || [];
}
export async function deleteStudyAdmin(uid) {
  return await auth(`/study/admins/${enc(uid)}`, { method: "DELETE" });
}
export async function listStaffCodes() {
  const res = await auth("/study/staff-codes");
  return (res && res.staffCodes) || [];
}
export async function createStaffCode(body) {
  const res = await auth("/study/staff-codes", { method: "POST", body });
  return (res && res.staffCode) || null;
}
export async function deleteStaffCode(code) {
  return await auth(`/study/staff-codes/${enc(code)}`, { method: "DELETE" });
}
export async function listSkDrafts() {
  const res = await auth("/study/sk-drafts");
  return (res && res.drafts) || [];
}
export async function putSkContent(docId, body) {
  const res = await auth(`/study/sk-content/${enc(docId)}`, { method: "PUT", body });
  return (res && res.content) || null;
}
export async function deleteSkDraft(docId) {
  return await auth(`/study/sk-drafts/${enc(docId)}`, { method: "DELETE" });
}

// ---------- 時間割の招待コード（期限切れの掃除で全件を見る） ----------
export async function listTimetableInvites() {
  const res = await auth("/admin/timetable-invites");
  return (res && res.invites) || [];
}
export async function deleteTimetableInvite(code) {
  return await auth(`/admin/timetable-invites/${enc(code)}`, { method: "DELETE" });
}
