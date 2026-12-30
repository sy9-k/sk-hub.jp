// SK Hub Data（data.sk-hub.jp）の内部 API 用 共通クライアント（Phase 5-A）
// ・呼び出し側の Worker は env.DATA（サービスバインディング）があれば env.DATA.fetch、無ければ
//   https://data.sk-hub.jp へ fetch し、どちらも X-Internal-Key: env.INTERNAL_KEY を付ける
// ・失敗（非 2xx・通信エラー・不正な JSON）は例外を投げる。呼び出し側は「閉じる方向」に処理する（fail-closed）
// ・INTERNAL_KEY はログ・例外メッセージに出さない
// ・パスは "/internal/..." 形式。クエリは params で渡す（encodeURIComponent する）

const BASE_URL = "https://data.sk-hub.jp";

function internalFetch(env, url, init) {
  const key = env && env.INTERNAL_KEY;
  if (typeof key !== "string" || !key) throw new Error("data-client: INTERNAL_KEY is not configured");
  const headers = new Headers((init && init.headers) || undefined);
  headers.set("X-Internal-Key", key);
  if (init && init.body !== undefined && init.body !== null) headers.set("Content-Type", "application/json");
  const next = { ...(init || {}), headers };
  if (env && env.DATA && typeof env.DATA.fetch === "function") return env.DATA.fetch(url, next);
  return fetch(url, next);
}

async function call(env, method, path, { params, body } = {}) {
  let url = BASE_URL + path;
  if (params) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null) continue;
      qs.set(k, String(v));
    }
    const s = qs.toString();
    if (s) url += "?" + s;
  }
  const init = { method };
  if (body !== undefined) init.body = JSON.stringify(body);
  let res;
  try {
    res = await internalFetch(env, url, init);
  } catch (e) {
    // 秘密値を含まない形で投げ直す（元の例外メッセージにキーが含まれることは無い想定だが、念のため固定文にする）
    throw new Error(`data-client: ${method} ${path} failed`);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const code = data && typeof data.error === "string" ? data.error : "unknown";
    const err = new Error(`data-client: ${method} ${path} -> ${res.status} ${code}`);
    err.status = res.status;
    err.code = code;
    throw err;
  }
  return data;
}

export const dataGet = (env, path, params) => call(env, "GET", path, { params });
export const dataPut = (env, path, body) => call(env, "PUT", path, { body });
export const dataPatch = (env, path, body) => call(env, "PATCH", path, { body });
export const dataDelete = (env, path) => call(env, "DELETE", path, {});

// 便宜ヘルパ（各 Worker の呼び出しでよく使う形）
export async function getAccount(env, uid) {
  const r = await dataGet(env, `/internal/accounts/${encodeURIComponent(uid)}`);
  return (r && r.account) || null;
}
export async function getIdentity(env, identityUid) {
  const r = await dataGet(env, `/internal/identities/${encodeURIComponent(identityUid)}`);
  return (r && r.identity) || null;
}
export async function listIdentitiesByEmail(env, email, limit) {
  const r = await dataGet(env, "/internal/identities", { email, limit });
  return (r && r.identities) || [];
}
export async function putIdentity(env, identityUid, identity) {
  return dataPut(env, `/internal/identities/${encodeURIComponent(identityUid)}`, identity);
}
export async function deleteIdentity(env, identityUid) {
  return dataDelete(env, `/internal/identities/${encodeURIComponent(identityUid)}`);
}
export async function isDeveloper(env, uid, loginProvider) {
  const r = await dataGet(env, "/internal/authz/developer", { uid, login_provider: loginProvider });
  return !!(r && r.isDeveloper);
}
export async function getBillingConfig(env) {
  const r = await dataGet(env, "/internal/config/billing");
  return {
    publicOpen: !!(r && r.publicOpen === true),
    updatedAt: r && typeof r.updatedAt === "number" ? r.updatedAt : null,
    updatedBy: r && typeof r.updatedBy === "string" ? r.updatedBy : ""
  };
}
export async function getEntitlement(env, uid) {
  const r = await dataGet(env, `/internal/entitlements/${encodeURIComponent(uid)}`);
  return (r && r.entitlement) || null;
}
export async function putEntitlement(env, uid, entitlement) {
  return dataPut(env, `/internal/entitlements/${encodeURIComponent(uid)}`, entitlement);
}
export async function listSubscriptions(env, ownerId, limit) {
  const r = await dataGet(env, "/internal/subscriptions", { ownerId, limit });
  return (r && r.subscriptions) || [];
}
export async function getSubscription(env, subscriptionId) {
  const r = await dataGet(env, `/internal/subscriptions/${encodeURIComponent(subscriptionId)}`);
  return (r && r.subscription) || null;
}
export async function putSubscription(env, subscriptionId, subscription) {
  return dataPut(env, `/internal/subscriptions/${encodeURIComponent(subscriptionId)}`, subscription);
}
export async function patchSubscription(env, subscriptionId, patch) {
  return dataPatch(env, `/internal/subscriptions/${encodeURIComponent(subscriptionId)}`, patch);
}
export async function deleteSubscription(env, subscriptionId) {
  return dataDelete(env, `/internal/subscriptions/${encodeURIComponent(subscriptionId)}`);
}
export async function getBillingEvent(env, eventId) {
  const r = await dataGet(env, `/internal/billing-events/${encodeURIComponent(eventId)}`);
  return (r && r.event) || null;
}
export async function putBillingEvent(env, eventId, event) {
  return dataPut(env, `/internal/billing-events/${encodeURIComponent(eventId)}`, event);
}
export async function getInvite(env, email) {
  const r = await dataGet(env, `/internal/invites/${encodeURIComponent(email)}`);
  return r || { email, invite: null, products: [] };
}
