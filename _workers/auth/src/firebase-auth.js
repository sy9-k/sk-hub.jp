// SK Hub Auth（auth.sk-hub.jp）— SK Hub ID（メール＋パスワード）の照合のうち、Firebase 側（案A: lazy migration）
//
// ・D1 auth_credentials にまだ無い人だけ、Firebase Identity Toolkit の accounts:signInWithPassword に照合する
//   （_workers/artichoke-adapter/src/firebase.js の signInWithPassword と同じ方式）
// ・成功したら返ってきた ID トークン（Google から直接受け取ったもの）を verifyFirebaseToken で確かめ、
//   password プロバイダ・email_verified・localId 一致を見てから identity_uid（localId）を返す
// ・パスワード・API キー・ID トークンの値は返さない・ログに出さない
// ・FIREBASE_API_KEY 未設定は "not-configured"（呼び出し側で 503 にする）

import { verifyFirebaseToken } from "./verify.js";
import { LOGIN_PROVIDERS, normalizeEmail } from "./claims.js";

// 戻り値: { ok: true, localId, email } |
//         { ok: false, error: "not-configured" | "invalid" | "unverified" | "disabled" | "upstream" }
export async function firebaseSignInWithPassword(env, email, password) {
  if (typeof env.FIREBASE_API_KEY !== "string" || !env.FIREBASE_API_KEY) return { ok: false, error: "not-configured" };
  if (typeof email !== "string" || !email || typeof password !== "string" || !password) return { ok: false, error: "invalid" };

  const url = `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`;
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true })
    });
  } catch (e) {
    return { ok: false, error: "upstream" };
  }

  if (res.status === 400 || res.status === 401 || res.status === 403) {
    const data = await res.json().catch(() => ({}));
    const msg = String((data && data.error && data.error.message) || "");
    if (/^USER_DISABLED/.test(msg)) return { ok: false, error: "disabled" };
    if (/API_KEY_INVALID|API key not valid/i.test(msg)) return { ok: false, error: "not-configured" };
    if (/INVALID_LOGIN_CREDENTIALS|EMAIL_NOT_FOUND|INVALID_PASSWORD|INVALID_EMAIL|MISSING_PASSWORD/.test(msg)) {
      return { ok: false, error: "invalid" };
    }
    return { ok: false, error: "upstream" };
  }
  if (!res.ok) return { ok: false, error: "upstream" };

  const data = await res.json().catch(() => ({}));
  const localId = data && typeof data.localId === "string" ? data.localId : "";
  const idToken = data && typeof data.idToken === "string" ? data.idToken : "";
  if (!localId || !idToken) return { ok: false, error: "upstream" };

  const principal = await verifyFirebaseToken(env, idToken);
  if (!principal) return { ok: false, error: "upstream" };
  if (principal.uid !== localId) return { ok: false, error: "upstream" };
  if (principal.loginProvider !== LOGIN_PROVIDERS.HUB_ID) return { ok: false, error: "invalid" };
  if (!principal.emailVerified) return { ok: false, error: "unverified" };
  const normalized = normalizeEmail(email);
  if (principal.email !== normalized) return { ok: false, error: "invalid" };

  return { ok: true, localId, email: normalized };
}
