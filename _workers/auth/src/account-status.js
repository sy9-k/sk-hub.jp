// SK Hub Auth（auth.sk-hub.jp）— Firebase アカウントの無効化（disabled）の確認
//
// ・新しいログイン経路（Firebase の ID トークン → セッション交換 / リフレッシュ）は、Firebase Auth で
//   無効化（disabled）されたアカウントを通さない。Firebase の ID トークンにも新 Auth のアクセストークンにも
//   disabled の印は載らないので、Identity Toolkit の accounts:lookup で確かめる。
//   ・/session/exchange … 確かめ済みの Firebase ID トークンをそのまま渡す（ウェブ用の公開 API キー env.FIREBASE_API_KEY）
//   ・/session/refresh  … セッションの uid（localId）で引く（サービスアカウント SA_EMAIL / SA_PRIVATE_KEY。scope は identitytoolkit）
// ・秘密値（API キー・アクセストークン・ID トークン）はログ・レスポンス・エラーに載せない
// ・戻り値:
//     { ok: true, found: true, disabled: false | true }
//     { ok: true, found: false, disabled: false }   … アカウントがもう無い
//     { ok: false, error: "not-configured" | "invalid-token" | "upstream" }
//   not-configured … FIREBASE_API_KEY（exchange）／ SA（refresh）が無い

import { saAccessToken, hasFirestoreAccess, SA_SCOPE_IDENTITY_TOOLKIT } from "./firestore.js";

const IT_ENDPOINT = "https://identitytoolkit.googleapis.com/v1";

// 確認できた（またはアカウントが無い）ときは ok: true。通信・上流の障害は ok: false（呼び出し側は閉じる方向）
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

export async function lookupFirebaseAccountByUid(env, uid) {
  if (!hasFirestoreAccess(env)) return { ok: false, error: "not-configured" };
  if (typeof uid !== "string" || !uid) return { ok: false, error: "invalid-token" };
  return lookupFirebaseAccountByField(env, { localId: [uid] }, (u) => u && u.localId === uid);
}

// メールアドレスで Firebase Auth にアカウントがあるか（サインアップの重複防止。移行期間中だけ使う）
//   Phase 6 PR 6-11: POST /auth/password/signup と /auth/email/change/request。Firebase が無くなったら（PRO 6-15）一緒に消す
//   戻り値の形は lookupFirebaseAccountByUid と同じ
export async function lookupFirebaseAccountByEmail(env, email) {
  if (!hasFirestoreAccess(env)) return { ok: false, error: "not-configured" };
  const addr = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!addr) return { ok: false, error: "invalid-token" };
  return lookupFirebaseAccountByField(env, { email: [addr] }, () => true);
}

// サービスアカウント（identitytoolkit scope）で projects/{project}/accounts:lookup を呼ぶ共通部
async function lookupFirebaseAccountByField(env, body, match) {
  let token;
  try {
    token = await saAccessToken(env, SA_SCOPE_IDENTITY_TOOLKIT);
  } catch (e) {
    return { ok: false, error: "upstream" };
  }
  let res;
  try {
    res = await fetch(`${IT_ENDPOINT}/projects/${encodeURIComponent(env.FIREBASE_PROJECT)}/accounts:lookup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body)
    });
  } catch (e) {
    return { ok: false, error: "upstream" };
  }
  if (!res.ok) return { ok: false, error: "upstream" };
  const data = await res.json().catch(() => ({}));
  const user = Array.isArray(data && data.users) ? data.users.find(match) : null;
  if (!user) return { ok: true, found: false, disabled: false };
  return { ok: true, found: true, disabled: user.disabled === true };
}
