// SK Hub Auth（auth.sk-hub.jp）— SK Hub ID（identity_uid）→ SK Hub Account（sk_uid）の解決
//
// _workers/hub-id/src/worker.js の /exchange と同じ規則（純粋な関数だけ）:
//   ① hub_identities/{identity_uid}.accountUid があり、accounts/{accountUid} が実在 → その accountUid（sk_uid）
//   ② 無ければ accounts/{identity_uid} が実在（既存 SK Hub Account にパスワードを足した人）→ identity_uid
//   ③ どちらも無ければ未連携（SK Hub Account を作る前）。同じメールの別アカウントがあっても自動で合流しない
//   ・hub_identities の status が disabled の人は拒否
//
// 引数:
//   identityUid      … SK Hub ID の Firebase Auth UID
//   identity         … hub_identities/{identity_uid} の中身（無ければ null）{ accountUid, status }
//   accountExists    … accounts/{identity.accountUid} が実在するか
//   ownAccountExists … accounts/{identityUid} が実在するか
// 戻り値:
//   { action: "sign-in", accountUid }                 … この sk_uid でセッションを発行してよい
//   { action: "not-linked", reason }                  … 拒否。reason: "unlinked" | "create-account" | "relink"
//   { action: "deny", reason: "disabled" | ... }      … 拒否
export const IDENTITY_STATUS_ACTIVE = "active";
export const IDENTITY_STATUS_DISABLED = "disabled";

export function resolveSkUid({ identityUid, identity = null, accountExists = false, ownAccountExists = false } = {}) {
  if (typeof identityUid !== "string" || !identityUid) return { action: "deny", reason: "invalid-identity" };
  if (identity && identity.status === IDENTITY_STATUS_DISABLED) return { action: "deny", reason: "disabled" };
  if (identity && typeof identity.accountUid === "string" && identity.accountUid) {
    // ① 対応表 → 本体が実在
    if (accountExists) return { action: "sign-in", accountUid: identity.accountUid };
    // 対応表はあるが本体が無い。同じ uid への連携は作成途中（create-account）、別の uid なら連携の不整合（relink）
    return { action: "not-linked", reason: identity.accountUid === identityUid ? "create-account" : "relink" };
  }
  // ② accounts/{identity_uid} が実在（既存 SK Hub Account にパスワードを足した人）
  if (ownAccountExists) return { action: "sign-in", accountUid: identityUid };
  // ③ 未連携
  return { action: "not-linked", reason: "unlinked" };
}
