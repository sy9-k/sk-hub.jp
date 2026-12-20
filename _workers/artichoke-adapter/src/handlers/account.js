// /v1/artichoke/account/*（HMAC 署名必須・中央 Artichoke からのサーバー間呼び出し専用）
//
//   POST /v1/artichoke/account/profile     { id, action?: "get"|"update", name? }
//   POST /v1/artichoke/account/usage       { id }
//   POST /v1/artichoke/account/password    { id, current_password, new_password }
//   POST /v1/artichoke/account/logout-all  { id }
//   POST /v1/artichoke/account/delete      { id, password }
//
// SK 系列の正は Firebase（SK Hub Account）と SK の Firestore。ここは Artichoke 側の shadow（shadow_accounts）と
// SK アダプタ D1 の artichoke_storage / artichoke_tokens だけを扱う。
// - パスワードは Firebase の現在のパスワードを accounts:signInWithPassword で照合し、Firebase Admin REST（projects/accounts:update）で変更する。
//   shadow_credentials（誰も知らない乱数の PBKDF2 ハッシュ）は変更しない。パスワードは保存しない・ログに出さない。
// - 削除では Firebase ユーザーと Firestore 本体は絶対に消さない（消すのは SK アダプタ D1 の shadow 関連行だけ）。
import { HttpError, json, normalizeId } from "../http.js";
import { adminLookupUser, adminRevokeTokensSince, adminUpdatePassword, signInWithPassword } from "../firebase.js";

export const MAX_NAME_CHARS = 80;
export const MAX_STORAGE_VALUE_CHARS = 100000;
export const MAX_STORAGE_PATHS = 1000;
export const MAX_BODY_CHARS = 400000;
const PASSWORD_MIN_CHARS = 8;
const PASSWORD_MAX_CHARS = 128;

const loadShadow = (env, id) =>
  env.DB.prepare("SELECT id, account_uid, email, name FROM shadow_accounts WHERE id = ? LIMIT 1").bind(id).first();

const linkedFirebaseUids = async (env, shadowId) => {
  const rows = await env.DB.prepare("SELECT firebase_uid FROM shadow_firebase_links WHERE shadow_id = ?").bind(shadowId).all();
  return (rows.results || []).map((r) => r.firebase_uid).filter((v) => typeof v === "string" && v);
};

// 現在のパスワードを Firebase で照合する。成功: 照合した localId。
// - shadow にメールが無い → 409 password_not_set
// - パスワードが違う → 401 invalid_current_password
// - 照合に失敗し、リンクされた Firebase ユーザーのどれにもパスワードプロバイダが無い（Google 等だけ）→ 409 password_not_set
async function verifyCurrentPassword(env, { account, password }) {
  const email = typeof account.email === "string" ? account.email : "";
  if (!email) throw new HttpError(409, "password_not_set", "A password is not set for this account.");
  if (typeof password !== "string" || !password) {
    throw new HttpError(401, "invalid_current_password", "Current password is incorrect.");
  }
  const result = await signInWithPassword(env, email, password);
  if (result.ok && result.localId) {
    const link = await env.DB.prepare("SELECT shadow_id FROM shadow_firebase_links WHERE firebase_uid = ? LIMIT 1")
      .bind(result.localId).first();
    if (link && link.shadow_id === account.id) return result.localId;
    throw new HttpError(401, "invalid_current_password", "Current password is incorrect.");
  }
  // 照合できなかった: パスワードプロバイダがそもそも無いアカウントか確かめる
  const uids = await linkedFirebaseUids(env, account.id);
  if (account.account_uid && !uids.includes(account.account_uid)) uids.push(account.account_uid);
  for (const uid of uids) {
    const user = await adminLookupUser(env, uid);
    if (user && user.providers.includes("password")) {
      throw new HttpError(401, "invalid_current_password", "Current password is incorrect.");
    }
  }
  throw new HttpError(409, "password_not_set", "A password is not set for this account.");
}

// POST /v1/artichoke/account/profile — shadow_accounts.name の取得・更新（Firebase の displayName は触らない）
export async function handleAccountProfile(env, body) {
  const id = normalizeId(body.id);
  const action = body.action === undefined ? undefined : body.action;
  if (action !== undefined && action !== "get" && action !== "update") {
    throw new HttpError(400, "invalid_action", "action must be get or update.");
  }
  const account = await loadShadow(env, id);
  if (!account) throw new HttpError(404, "account_not_found", "Account not found.");
  let name = typeof account.name === "string" && account.name ? account.name : null;
  const wantsUpdate = action === "update" || typeof body.name === "string";
  if (wantsUpdate) {
    const requested = typeof body.name === "string" ? body.name.trim() : "";
    if (!requested) throw new HttpError(400, "invalid_name", "Name cannot be empty.");
    if ([...requested].length > MAX_NAME_CHARS) throw new HttpError(400, "invalid_name", `Name must be ${MAX_NAME_CHARS} characters or fewer.`);
    await env.DB.prepare("UPDATE shadow_accounts SET name = ? WHERE id = ?").bind(requested, id).run();
    name = requested;
  }
  return json({ ok: true, account: { id, name, iconMimeType: null } });
}

// POST /v1/artichoke/account/usage — artichoke_storage の合計文字数と件数。SK は合計上限なし（limitChars: null）
export async function handleAccountUsage(env, body) {
  const id = normalizeId(body.id);
  const account = await loadShadow(env, id);
  if (!account) throw new HttpError(404, "account_not_found", "Account not found.");
  const row = await env.DB.prepare(
    "SELECT COALESCE(SUM(value_chars), 0) AS used_chars, COUNT(*) AS items FROM artichoke_storage WHERE user_id = ?"
  ).bind(id).first();
  const usedChars = Math.max(0, Number(row && row.used_chars) || 0);
  const items = Math.max(0, Number(row && row.items) || 0);
  return json({
    ok: true,
    usage: {
      usedChars,
      usedBytes: usedChars,
      limitChars: null,
      limitBytes: null,
      percent: null,
      domains: 0,
      items,
      limits: {
        maxStorageValueChars: MAX_STORAGE_VALUE_CHARS,
        maxStoragePaths: MAX_STORAGE_PATHS,
        maxBodyChars: MAX_BODY_CHARS,
        maxNameLength: MAX_NAME_CHARS,
      },
    },
  });
}

// POST /v1/artichoke/account/password — 現在のパスワードを Firebase で照合 → Firebase のパスワードを変更（validSince で旧トークン失効）
export async function handleAccountPassword(env, body) {
  const id = normalizeId(body.id);
  const currentPassword = typeof body.current_password === "string" ? body.current_password : "";
  const newPassword = typeof body.new_password === "string" ? body.new_password : "";
  const length = [...newPassword].length;
  if (length < PASSWORD_MIN_CHARS || length > PASSWORD_MAX_CHARS) {
    throw new HttpError(400, "invalid_password", "Password must be 8-128 characters.");
  }
  if (currentPassword && currentPassword === newPassword) {
    throw new HttpError(400, "same_password", "New password must be different.");
  }
  const account = await loadShadow(env, id);
  if (!account) throw new HttpError(404, "account_not_found", "Account not found.");
  if (!account.email) throw new HttpError(409, "password_not_set", "A password is not set for this account.");

  const localId = await verifyCurrentPassword(env, { account, password: currentPassword });
  const validSince = Math.floor(Date.now() / 1000);
  await adminUpdatePassword(env, localId, newPassword, { validSince });
  // shadow_credentials は変更しない（乱数のまま・照合には使わない）
  return json({ ok: true, password_changed: true });
}

// POST /v1/artichoke/account/logout-all — 紐づく全 Firebase UID の validSince を更新し、SK D1 の artichoke_tokens を revoked に
export async function handleAccountLogoutAll(env, body) {
  const id = normalizeId(body.id);
  const account = await loadShadow(env, id);
  if (!account) throw new HttpError(404, "account_not_found", "Account not found.");

  const uids = await linkedFirebaseUids(env, id);
  if (account.account_uid && !uids.includes(account.account_uid)) uids.push(account.account_uid);
  const nowSec = Math.floor(Date.now() / 1000);
  let firebaseRevoked = 0;
  for (const uid of uids) {
    if (await adminRevokeTokensSince(env, uid, nowSec)) firebaseRevoked += 1;
  }

  const now = Date.now();
  const res = await env.DB.prepare(
    "UPDATE artichoke_tokens SET status = 'revoked', revoked_at = ? WHERE user_id = ? AND status != 'revoked'"
  ).bind(now, id).run();
  return json({
    ok: true, id,
    revoked_tokens: Number(res && res.meta && res.meta.changes) || 0,
    firebase_uids_revoked: firebaseRevoked,
  });
}

// POST /v1/artichoke/account/delete — 現在のパスワードを Firebase で照合 → SK アダプタ D1 の shadow 関連行・storage・credentials を削除。
// Firebase ユーザーと Firestore 本体（SK Hub Account）は絶対に消さない。
export async function handleAccountDelete(env, body) {
  const id = normalizeId(body.id);
  const password = typeof body.password === "string" ? body.password : "";
  if (!password) throw new HttpError(400, "password_required", "Password is required.");
  const account = await loadShadow(env, id);
  if (!account) throw new HttpError(404, "account_not_found", "Account not found.");

  // 照合だけする（Firebase のユーザー・パスワード・Firestore には触らない）
  await verifyCurrentPassword(env, { account, password });

  const del = async (sql, param) => Number(((await env.DB.prepare(sql).bind(param).run()) || {}).meta?.changes) || 0;
  const counts = {
    links: await del("DELETE FROM shadow_firebase_links WHERE shadow_id = ?", id),
    credentials: await del("DELETE FROM shadow_credentials WHERE shadow_id = ?", id),
    shadow: await del("DELETE FROM shadow_accounts WHERE id = ?", id),
    storage: await del("DELETE FROM artichoke_storage WHERE user_id = ?", id),
    tokens: await del("DELETE FROM artichoke_tokens WHERE user_id = ?", id),
    dedup: await del("DELETE FROM artichoke_request_dedup WHERE user_id = ?", id),
  };
  return json({ ok: true, deleted: true, deleted_counts: counts });
}
