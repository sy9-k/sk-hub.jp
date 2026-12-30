// SK Hub Data（data.sk-hub.jp）— Firestore → Cloudflare 移行 Phase 4-B: hub_identities の API（Worker 間のみ）
//
// 設計: work/sk-hub-phase4b/DESIGN.md。スキーマは schema.sql の hub_identities。
// ・元は Firestore の hub_identities/{identity_uid}（SK Hub ID の Firebase Auth UID → SK Hub Account の UID の対応表）。
//   クライアントからは読めない（Firestore ルールに match が無い＝全拒否。設計メモ _sk-hub-id-design.md の「クライアントからは読めない」）。
//   読み書きしていたのは _workers/hub-id（SA）と _workers/artichoke-adapter（SA）だけなので、API も /internal/…（X-Internal-Key）だけにする。
// ・PUT は作成または置き換え（hub-id の writeIdentity が updateMask で全項目を書くのと同じ）。
//   updated_at はサーバ時刻。created_at は省略なら新規は今・既存は今の値を残す。last_sign_in_at は省略なら null。
// ・時刻はすべてミリ秒 epoch（hub-data の他の表と同じ）。kind はスキーマに CHECK が無いので Worker で検証する。
// ・値（メールアドレス等）はログにもレスポンスにも不要以上に出さない。

import { json, readJson, normalizeEmail, isValidEmail, isValidUid } from "./http.js";
import { checkInternal } from "./auth.js";

// _workers/hub-id/src/identity-core.js の IDENTITY_KINDS と同じ
export const IDENTITY_KINDS = ["hub_id", "google", "github", "line", "kakao", "passkey"];
export const IDENTITY_STATUS = ["active", "disabled"];

const IDENTITY_COLUMNS = "identity_uid, account_uid, kind, email, email_verified, status, created_at, updated_at, last_sign_in_at";
const EMAIL_MAX_BYTES = 254;
const LIST_LIMIT_DEFAULT = 20;
const LIST_LIMIT_MAX = 50;

export function identityView(row) {
  if (!row) return null;
  return {
    identityUid: row.identity_uid,
    accountUid: row.account_uid == null ? null : row.account_uid,
    kind: row.kind,
    email: row.email,
    emailVerified: Number(row.email_verified) === 1,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSignInAt: row.last_sign_in_at == null ? null : row.last_sign_in_at
  };
}

function isMs(v) {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}

// GET /internal/identities/:identityUid → { identityUid, identity: {...} | null }（無ければ null。内部 entitlements と同じ形）
export async function handleInternalIdentityGet({ request, env, origin, identityUid }) {
  const denied = checkInternal(request, env);
  if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(identityUid)) return json(400, { error: "invalid-uid" }, { origin });
  const row = await env.DB.prepare(`SELECT ${IDENTITY_COLUMNS} FROM hub_identities WHERE identity_uid = ?`).bind(identityUid).first();
  return json(200, { identityUid, identity: identityView(row) }, { origin });
}

// GET /internal/identities?email=…&limit=… → { identities: [...] }（hub-id の findMatchingAccountUid が使う）
export async function handleInternalIdentityList({ request, env, origin, url }) {
  const denied = checkInternal(request, env);
  if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });

  const email = normalizeEmail(url.searchParams.get("email") || "");
  if (!isValidEmail(email) || email.length > EMAIL_MAX_BYTES) return json(400, { error: "invalid-email" }, { origin });

  let limit = LIST_LIMIT_DEFAULT;
  const lr = url.searchParams.get("limit");
  if (lr !== null && lr !== "") {
    if (!/^\d{1,2}$/.test(lr)) return json(400, { error: "invalid-limit" }, { origin });
    limit = Number(lr);
    if (limit < 1 || limit > LIST_LIMIT_MAX) return json(400, { error: "invalid-limit" }, { origin });
  }

  const listed = await env.DB.prepare(
    `SELECT ${IDENTITY_COLUMNS} FROM hub_identities WHERE email = ? ORDER BY created_at ASC, identity_uid ASC LIMIT ?`
  ).bind(email, limit).all();
  const rows = (listed && listed.results) || [];
  return json(200, { identities: rows.map(identityView) }, { origin });
}

// PUT /internal/identities/:identityUid → 作成（201）または置き換え（200）。{ identity, created }
export async function handleInternalIdentityPut({ request, env, origin, identityUid }) {
  const denied = checkInternal(request, env);
  if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(identityUid)) return json(400, { error: "invalid-uid" }, { origin });

  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;

  const allowed = ["kind", "email", "emailVerified", "accountUid", "status", "createdAt", "lastSignInAt"];
  for (const k of Object.keys(b)) if (!allowed.includes(k)) return json(400, { error: "invalid-field" }, { origin });

  const kind = b.kind === undefined ? "hub_id" : b.kind;
  if (!IDENTITY_KINDS.includes(kind)) return json(400, { error: "invalid-kind" }, { origin });

  const email = normalizeEmail(b.email);
  if (!isValidEmail(email) || email.length > EMAIL_MAX_BYTES) return json(400, { error: "invalid-email" }, { origin });

  const emailVerified = b.emailVerified === undefined ? false : b.emailVerified;
  if (typeof emailVerified !== "boolean") return json(400, { error: "invalid-email-verified" }, { origin });

  let accountUid = null;
  if (b.accountUid !== undefined && b.accountUid !== null) {
    if (!isValidUid(b.accountUid)) return json(400, { error: "invalid-account-uid" }, { origin });
    accountUid = b.accountUid;
  }

  const status = b.status === undefined ? "active" : b.status;
  if (!IDENTITY_STATUS.includes(status)) return json(400, { error: "invalid-status" }, { origin });

  let createdAt = null;
  if (b.createdAt !== undefined && b.createdAt !== null) {
    if (!isMs(b.createdAt)) return json(400, { error: "invalid-created-at" }, { origin });
    createdAt = b.createdAt;
  }
  let lastSignInAt = null;
  if (b.lastSignInAt !== undefined && b.lastSignInAt !== null) {
    if (!isMs(b.lastSignInAt)) return json(400, { error: "invalid-last-sign-in-at" }, { origin });
    lastSignInAt = b.lastSignInAt;
  }

  const existing = await env.DB.prepare("SELECT created_at FROM hub_identities WHERE identity_uid = ?").bind(identityUid).first();
  const now = Date.now();
  const created = !existing;
  const finalCreatedAt = createdAt != null ? createdAt : (existing ? Number(existing.created_at) : now);

  await env.DB.prepare(
    "INSERT INTO hub_identities (identity_uid, account_uid, kind, email, email_verified, status, created_at, updated_at, last_sign_in_at) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
    "ON CONFLICT(identity_uid) DO UPDATE SET account_uid = excluded.account_uid, kind = excluded.kind, email = excluded.email, " +
    "email_verified = excluded.email_verified, status = excluded.status, created_at = excluded.created_at, " +
    "updated_at = excluded.updated_at, last_sign_in_at = excluded.last_sign_in_at"
  ).bind(identityUid, accountUid, kind, email, emailVerified ? 1 : 0, status, finalCreatedAt, now, lastSignInAt).run();

  const row = await env.DB.prepare(`SELECT ${IDENTITY_COLUMNS} FROM hub_identities WHERE identity_uid = ?`).bind(identityUid).first();
  return json(created ? 201 : 200, { identity: identityView(row), created }, { origin });
}

// DELETE /internal/identities/:identityUid → 200 { ok: true }（無ければ 404 not-found）
export async function handleInternalIdentityDelete({ request, env, origin, identityUid }) {
  const denied = checkInternal(request, env);
  if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(identityUid)) return json(400, { error: "invalid-uid" }, { origin });
  const res = await env.DB.prepare("DELETE FROM hub_identities WHERE identity_uid = ?").bind(identityUid).run();
  if (!(res && res.meta && Number(res.meta.changes) > 0)) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}
