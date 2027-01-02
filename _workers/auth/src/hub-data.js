// SK Hub Auth（auth.sk-hub.jp）— SK Hub Account・対応表（hub_identities）の読み取りを hub-data の内部 API で行う（Phase 6 PR 6-15）
//
// ・これまで Firestore REST（SA_EMAIL / SA_PRIVATE_KEY。src/firestore.js）で読んでいたものを、
//   data.sk-hub.jp（sk-hub-data）の内部 API に置き換えたもの。Firebase・サービスアカウントは使わない。
// ・呼び出しは _workers/hub-data/src/data-client.js（hub-id と同じ共通クライアント）:
//     env.DATA（サービスバインディング。無ければ https://data.sk-hub.jp）＋ secret env.INTERNAL_KEY
//   どちらかが無い環境では hasDataAccess(env) が false（呼び出し側で 503 not-configured などにする）
// ・失敗（非 2xx・通信エラー）は例外として投げる（呼び出し側で閉じる方向に扱う）。INTERNAL_KEY の値はログ・例外に出さない
// ・読み取りだけ（書き込まない）

import { getIdentity, getAccount } from "../../hub-data/src/data-client.js";

// hub-data の内部 API を呼べる設定か（INTERNAL_KEY が要る。DATA バインディングが無ければ https://data.sk-hub.jp へ）
export function hasDataAccess(env) {
  return !!(env && typeof env.INTERNAL_KEY === "string" && env.INTERNAL_KEY);
}

// hub_identities/{identityUid}（無ければ null）。
//   戻り値の形はこれまでの readHubIdentity と同じ { status, accountUid }（identity.js の resolveSkUid が使う）。
//   hub-data の identity は { identityUid, accountUid, kind, email, emailVerified, status, createdAt, updatedAt, lastSignInAt }
export async function readHubIdentity(env, identityUid) {
  if (!hasDataAccess(env)) return null;
  if (typeof identityUid !== "string" || !identityUid) return null;
  const identity = await getIdentity(env, identityUid);
  if (!identity) return null;
  return {
    status: typeof identity.status === "string" && identity.status ? identity.status : "active",
    accountUid: typeof identity.accountUid === "string" && identity.accountUid ? identity.accountUid : null
  };
}

// accounts/{uid} が実在するか（hub-data の accounts テーブル）
export async function hubAccountExists(env, uid) {
  if (!hasDataAccess(env)) return false;
  if (typeof uid !== "string" || !uid) return false;
  return (await getAccount(env, uid)) !== null;
}
