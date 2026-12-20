// SK 所有 ID ガード。
// 中央はログイン時に全系列へ同じ token_hash を同期し、data は body.series_id で他系列へも
// 転送できる。そのため SK の D1 には他系列ユーザーのトークン行も入りうる。
// /v1/storage/* は shadow_accounts に存在する SK 系列のアカウント（sk_ + lowercase(sk_uid)）だけに許す。
import { HttpError } from "./http.js";

export function isStoragePath(requestPath) {
  return typeof requestPath === "string" && requestPath.startsWith("/v1/storage/");
}

export function findShadowAccount(env, userId) {
  return env.DB.prepare(
    "SELECT id, account_uid, email, name FROM shadow_accounts WHERE id = ? LIMIT 1"
  ).bind(userId).first();
}

export async function assertSkOwned(env, userId) {
  const account = await findShadowAccount(env, userId);
  if (!account) throw new HttpError(403, "series_account_mismatch", "This user is not an SK series account.");
  return account;
}

// storage 系の論理パスだけを守る（/v1/migrate などの非 storage パスは素通し）
export async function guardStorageRequest(env, userId, requestPath) {
  if (!isStoragePath(requestPath)) return;
  await assertSkOwned(env, userId);
}
