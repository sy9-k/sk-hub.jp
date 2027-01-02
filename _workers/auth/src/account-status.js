// SK Hub Auth（auth.sk-hub.jp）— アカウントの無効化（disabled）の確認
//
// Phase 6 PR 6-15: 通常の動線（/session/refresh・OAuth callback・パスキー・LIFF・SK Hub ID ログイン）から
// Firebase の accounts:lookup を外し、既存 uid の disabled の確認は D1（hub-data の hub_identities.status）を見るようにした。
//  ・/session/exchange（移行ブリッジ）は、これまでどおり Firebase の ID トークンをそのまま渡して accounts:lookup で確かめる
//    （ウェブ用の公開 API キー env.FIREBASE_API_KEY。移行ブリッジそのものが Firebase のトークンを確かめる口なので残している）
//  ・それ以外の既存 uid（Firebase Auth 時代の uid。新 Auth だけで作った hubid_ / sk_ の uid は呼ばない）は
//    hub-data の内部 API（GET /internal/identities/:uid）で hub_identities.status を見る。
//     ・行が無い → 無効化の記録は無いので通す（found: true, disabled: false）
//     ・status === "disabled" → 403 disabled（セッションは失効させる）
//     ・INTERNAL_KEY が未設定 → not-configured ／ hub-data の障害 → upstream（どちらも閉じる方向）
//  ・秘密値（API キー・アクセストークン・ID トークン・INTERNAL_KEY）はログ・レスポンス・エラーに載せない
//  ・戻り値:
//     { ok: true, found: true, disabled: false | true }
//     { ok: false, error: "not-configured" | "invalid-token" | "upstream" }

import { hasDataAccess, readHubIdentity } from "./hub-data.js";

const IT_ENDPOINT = "https://identitytoolkit.googleapis.com/v1";

// 確認できた（またはアカウントが無い）ときは ok: true。通信・上流の障害は ok: false（呼び出し側は閉じる方向）
//   /session/exchange 用（Firebase の ID トークンをそのまま渡して disabled を見る）
export async function lookupFirebaseAccountByIdToken(env, idToken) {
  if (typeof env.FIREBASE_API_KEY !== "string" || !env.FIREBASE_API_KEY) return { ok: false, error: "not-configured" };
  let res;
  try {
    res = await fetch(`${IT_ENDPOINT}/accounts:lookup?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken })
    });
  } catch (e) {
    return { ok: false, error: "upstream" };
  }
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    const data = await res.json().catch(() => ({}));
    const msg = String((data && data.error && data.error.message) || "");
    if (/API_KEY_INVALID|API key not valid/i.test(msg)) return { ok: false, error: "not-configured" };
    if (/USER_DISABLED/.test(msg)) return { ok: true, found: true, disabled: true };
    if (/INVALID_ID_TOKEN|TOKEN_EXPIRED|USER_NOT_FOUND|MISSING_ID_TOKEN/.test(msg)) return { ok: false, error: "invalid-token" };
    return { ok: false, error: "upstream" };
  }
  if (!res.ok) return { ok: false, error: "upstream" };
  const data = await res.json().catch(() => ({}));
  const user = Array.isArray(data && data.users) ? data.users[0] : null;
  if (!user) return { ok: true, found: false, disabled: false };
  return { ok: true, found: true, disabled: user.disabled === true };
}

// 既存アカウント（uid = sk_uid）が無効化（disabled）されていないか。Firebase は呼ばず、hub-data の hub_identities を見る
//   Phase 6 PR 6-15: これまでの lookupFirebaseAccountByUid（サービスアカウントで accounts:lookup）の置き換え。
//   SA_PRIVATE_KEY・SA_EMAIL・FIREBASE_PROJECT は要らない（hub-data の内部 API に INTERNAL_KEY で聞く）
export async function lookupAccountStatusByUid(env, uid) {
  if (typeof uid !== "string" || !uid) return { ok: false, error: "invalid-token" };
  if (!hasDataAccess(env)) return { ok: false, error: "not-configured" };
  let identity;
  try {
    identity = await readHubIdentity(env, uid);
  } catch (e) {
    return { ok: false, error: "upstream" };
  }
  if (!identity) return { ok: true, found: true, disabled: false };
  return { ok: true, found: true, disabled: identity.status === "disabled" };
}
