// sk-hub-mcp — SK+ ゲート（毎リクエスト判定）
//   正本は D1 の hub_entitlements（plans_json / flags_json）＋ accounts.region。
//   assets/hub/plan-core.js の can(ent, "mcp", { region }) で判定する（正本は plan-core.js だけ）。
//   sk-billing には問い合わせない。hub_identities が disabled のアカウントは断る。

import { can } from "../../../assets/hub/plan-core.js";

function parseObject(raw) {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

export async function readEntitlement(db, uid) {
  const row = await db.prepare("SELECT uid, plans_json, flags_json, updated_at FROM hub_entitlements WHERE uid = ?").bind(uid).first();
  if (!row) return null;
  let flags = [];
  try {
    const v = row.flags_json == null ? [] : JSON.parse(row.flags_json);
    if (Array.isArray(v)) flags = v;
  } catch { flags = []; }
  return { uid: row.uid, plans: parseObject(row.plans_json || "{}"), flags, updatedAt: row.updated_at };
}

// 判定の結果: { ok, reason, account, region, entitlement, services, toolboxConnected }
//   reason … "no-account"（トークンの uid のアカウントが無い） / "disabled" / "region" / "plan"
export async function loadGate(db, uid, { now = Date.now() } = {}) {
  const account = await db.prepare("SELECT uid, region, services_json FROM accounts WHERE uid = ?").bind(uid).first();
  if (!account) return { ok: false, reason: "no-account", account: false, region: "", services: {}, toolboxConnected: false };

  const disabled = await db.prepare(
    "SELECT 1 AS x FROM hub_identities WHERE status = 'disabled' AND (identity_uid = ? OR account_uid = ?) LIMIT 1"
  ).bind(uid, uid).first();
  const services = parseObject(account.services_json);
  if (disabled) {
    return { ok: false, reason: "disabled", account: true, region: account.region || "", services, toolboxConnected: false };
  }

  const ent = await readEntitlement(db, uid);
  const region = typeof account.region === "string" ? account.region : "";
  const r = can(ent, "mcp", { region, now });
  return {
    ok: r.ok, reason: r.reason, account: true, region, entitlement: ent, services,
    toolboxConnected: services.toolbox != null
  };
}
