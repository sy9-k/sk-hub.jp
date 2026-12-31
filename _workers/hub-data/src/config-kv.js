// SK Hub Data（data.sk-hub.jp）— Phase 4-D: 公開設定（KV）の更新（管理画面から）
//
// 対象: config/billing・config/maintenance・config/categories（KV の 3 キー。表は作らない。README §4）
// 元の Firestore ルール: match /config/{docId} の作成・更新（firestore-rules-prod-2026-12-26.txt §D）
// ・billing … isDeveloper（管理画面の /plans/ の一般公開スイッチ。{ publicOpen, updatedAt, updatedBy }）
// ・maintenance … ルールは can('maintenance.edit')（開発者またはスタッフ）。staff は D1 に未移行なので開発者だけ。
//   形は { active, close, level, message, services, startsAt, endsAt, updatedAt, updatedBy, items? }
// ・categories … isDeveloper（Y-FILTER のブロックリスト。{ json (<900000 バイト), version, updatedAt, updatedBy }）
// ・時刻（updatedAt）はサーバ時刻、updatedBy はトークンの uid。読み取りは 4-A のまま（/config/maintenance・/config/categories は公開、
//   /config/billing はログイン必須）。
// ・KV が無い（バインディングなし）ときは 503 not-configured。書き込みは RATE_LIMIT を uid ごとに 1 回（admin-write:<uid>）。

import { json, readJson, rateLimitKey, isBoundedString, byteLength } from "./http.js";
import { isDeveloper, checkInternal } from "./auth.js";
import { dbMissing, onlyKeys, isMs, P4D_MAX } from "./phase4d-core.js";

const RATE_PREFIX = "admin-write";
const LEVELS = ["info", "warning", "maintenance"];

async function devOnly(env, principal, origin) {
  if (!(await isDeveloper(env.DB, principal))) return json(403, { error: "not-developer" }, { origin });
  return null;
}

function kvMissing(env) {
  return !env || !env.CONFIG || typeof env.CONFIG.put !== "function";
}

async function putConfig(env, origin, key, value, principal) {
  const blocked = await rateLimitKey(env, `${RATE_PREFIX}:${principal.uid}`, origin);
  if (blocked) return blocked;
  try {
    await env.CONFIG.put(key, JSON.stringify(value));
  } catch {
    return json(500, { error: "server" }, { origin });
  }
  return json(200, { ok: true, config: value }, { origin });
}

// PUT /admin/config/billing → { publicOpen }
export async function handlePutConfigBilling({ request, env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (kvMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const parsed = await readJson(request, 1 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["publicOpen"])) return json(400, { error: "invalid-field" }, { origin });
  if (typeof b.publicOpen !== "boolean") return json(400, { error: "invalid-public-open" }, { origin });
  const value = { publicOpen: b.publicOpen, updatedAt: Date.now(), updatedBy: principal.uid };
  return putConfig(env, origin, "config/billing", value, principal);
}

// GET /internal/config/billing（billing Worker 用。Phase 5-A）
//   KV config/billing を読む。欠落時は既定値 { publicOpen: false, updatedAt: null, updatedBy: "" } を返す
//   （旧 billing の readBilling と同じ意味）。KV バインディングが無い・読めないときは 503（閉じる方向）
export async function handleInternalConfigBillingGet({ request, env, origin }) {
  const denied = checkInternal(request, env); if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (!env || !env.CONFIG || typeof env.CONFIG.get !== "function") return json(503, { error: "not-configured" }, { origin });
  let raw = null;
  try {
    raw = await env.CONFIG.get("config/billing");
  } catch {
    return json(503, { error: "not-configured" }, { origin });
  }
  if (raw == null) return json(200, { publicOpen: false, updatedAt: null, updatedBy: "" }, { origin });
  let value;
  try {
    value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("shape");
  } catch {
    return json(200, { publicOpen: false, updatedAt: null, updatedBy: "" }, { origin });
  }
  return json(200, {
    publicOpen: value.publicOpen === true,
    updatedAt: isMs(value.updatedAt) ? value.updatedAt : null,
    updatedBy: typeof value.updatedBy === "string" ? value.updatedBy : ""
  }, { origin });
}

// PUT /admin/config/maintenance → { active, close?, level, message, services, startsAt?, endsAt?, items? }
export async function handlePutConfigMaintenance({ request, env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (kvMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const parsed = await readJson(request, 128 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["active", "close", "level", "message", "services", "startsAt", "endsAt", "items"])) {
    return json(400, { error: "invalid-field" }, { origin });
  }
  if (typeof b.active !== "boolean") return json(400, { error: "invalid-active" }, { origin });
  const close = b.close === undefined ? false : b.close;
  if (typeof close !== "boolean") return json(400, { error: "invalid-close" }, { origin });
  if (!LEVELS.includes(b.level)) return json(400, { error: "invalid-level" }, { origin });
  if (!isBoundedString(b.message, 0, P4D_MAX.text500)) return json(400, { error: "invalid-message" }, { origin });
  const services = b.services === undefined ? [] : b.services;
  if (!Array.isArray(services) || services.length > 10 || !services.every((s) => typeof s === "string" && byteLength(s) <= 64)) {
    return json(400, { error: "invalid-services" }, { origin });
  }
  let startsAt = null, endsAt = null;
  for (const k of ["startsAt", "endsAt"]) {
    if (!(k in b) || b[k] === null) continue;
    if (!isMs(b[k])) return json(400, { error: "invalid-" + k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()) }, { origin });
    if (k === "startsAt") startsAt = b[k]; else endsAt = b[k];
  }
  const items = b.items === undefined ? [] : b.items;
  if (!Array.isArray(items) || items.length > 20) return json(400, { error: "invalid-items" }, { origin });
  for (const it of items) if (!it || typeof it !== "object" || Array.isArray(it)) return json(400, { error: "invalid-items" }, { origin });
  if (byteLength(JSON.stringify(items)) > 100000) return json(400, { error: "invalid-items" }, { origin });
  const now = Date.now();
  const value = {
    active: b.active, close, level: b.level, message: b.message, services,
    startsAt, endsAt, updatedAt: now, updatedBy: principal.uid, items
  };
  return putConfig(env, origin, "config/maintenance", value, principal);
}

// PUT /admin/config/categories → { json (<900000 バイト), version }
export async function handlePutConfigCategories({ request, env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (kvMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const denied = await devOnly(env, principal, origin); if (denied) return denied;
  const parsed = await readJson(request, 900 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["json", "version"])) return json(400, { error: "invalid-field" }, { origin });
  if (!(typeof b.json === "string" && byteLength(b.json) < P4D_MAX.html900000)) return json(400, { error: "invalid-json" }, { origin });
  if (!(Number.isInteger(b.version) && b.version >= 0)) return json(400, { error: "invalid-version" }, { origin });
  const value = { json: b.json, version: b.version, updatedAt: Date.now(), updatedBy: principal.uid };
  return putConfig(env, origin, "config/categories", value, principal);
}
