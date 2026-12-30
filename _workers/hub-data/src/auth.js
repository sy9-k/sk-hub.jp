// SK Hub Data（data.sk-hub.jp）— 認証（dual verify）と認可の判定
//
// ・ログインが必要な API は Authorization: Bearer のトークンを _workers/auth/src/verify.js の verifyAnyToken で確かめる
//     - 新 Auth（auth.sk-hub.jp）の ES256 アクセストークン … AUTH_JWKS_URL の公開鍵で署名・iss・aud・exp を確認
//     - Firebase の ID トークン（RS256）… Google の公開鍵（JWKS）で確認（移行中の並行稼働用。Firebase を閉じたら消す）
//     - 匿名・旧 0F8・unknown は拒否（verifyAnyToken の既定）
// ・isDeveloper は Firestore ルールの isDeveloper() をそのまま移したもの:
//     isAdmin()（google / github / microsoft / LINE・Kakao・パスキー / SSO のログイン）かつ uid が config_developers.uids に載っている
//     SK Hub ID（hub_id）・匿名・0F8・unknown は、uid が載っていても開発者として扱わない
// ・invitedTo（SK Study・Office・Y-FILTER. の招待制）は isGoogleLogin（Google ログイン＋メール確認済み）＋ hub_invites の products に
//   product または '*' があること（2026-12-30 の Q6: 招待制は当面 Google 限定）
// ・ほかの Worker からサービスバインディングで聞くとき用の /internal/… は共有シークレット INTERNAL_KEY（X-Internal-Key ヘッダー）で守る。
//   未設定なら 503 not-configured（閉じる方向に倒す）。値はログ・レスポンスに出さない

import { verifyAnyToken, bearer } from "../../auth/src/verify.js";
import { isGoogleLogin } from "../../auth/src/claims.js";
import { constantTimeEqual } from "./http.js";

// Firestore ルールの isAdmin() と対応するログイン手段
export const ADMIN_LOGIN_PROVIDERS = new Set([
  "google", "github", "microsoft", "line", "kakao", "passkey", "sso"
]);

export function isAdminProvider(loginProvider) {
  return ADMIN_LOGIN_PROVIDERS.has(String(loginProvider || ""));
}

// リクエストの Bearer トークンを確かめる。{ principal } か { status, error }
//   ・Firebase の disabled は新 Auth のトークンにも Firebase の ID トークンにも印が無いので、ここでは見ない。
//     新 Auth のセッション発行（auth.sk-hub.jp の /session/exchange・/session/refresh）で Firebase Auth の disabled を確かめて
//     通さないようにしてあり、アクセストークンの期限は最長 15 分なので、無効化から最大 15 分で届かなくなる
//   ・D1 の hub_identities（SK Hub ID → SK Hub Account の対応表）が disabled のアカウントは、ここで断る（1 クエリ）
export async function authenticate(request, env) {
  const token = bearer(request);
  if (!token) return { status: 401, error: "no-token" };
  let principal = null;
  try {
    principal = await verifyAnyToken(env, token);
  } catch {
    principal = null;
  }
  if (!principal) return { status: 401, error: "invalid-token" };
  if (env && env.DB && typeof principal.uid === "string" && principal.uid) {
    try {
      const row = await env.DB.prepare(
        "SELECT 1 AS x FROM hub_identities WHERE status = 'disabled' AND (identity_uid = ? OR account_uid = ?) LIMIT 1"
      ).bind(principal.uid, principal.uid).first();
      if (row) return { status: 403, error: "disabled" };
    } catch {
      // hub_identities をまだ読めない DB（テストの最小シムなど）でも認証自体は止めない
    }
  }
  return { principal };
}

// config_developers（1 行だけの表）の uids。無い・壊れているときは空配列
export async function readDeveloperUids(db) {
  if (!db) return [];
  let row = null;
  try {
    row = await db.prepare("SELECT uids_json FROM config_developers WHERE id = 1").first();
  } catch {
    return [];
  }
  if (!row || typeof row.uids_json !== "string") return [];
  try {
    const v = JSON.parse(row.uids_json);
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function isDeveloperIn(uids, uid, loginProvider) {
  return typeof uid === "string" && uid.length > 0
    && isAdminProvider(loginProvider)
    && Array.isArray(uids) && uids.includes(uid);
}

export async function isDeveloper(db, principal) {
  if (!principal) return false;
  if (!isAdminProvider(principal.loginProvider)) return false;
  const uids = await readDeveloperUids(db);
  return isDeveloperIn(uids, principal.uid, principal.loginProvider);
}

// /internal/… の確認。問題なければ null、駄目なら { status, error }
export function checkInternal(request, env) {
  const expected = env && typeof env.INTERNAL_KEY === "string" ? env.INTERNAL_KEY : "";
  if (!expected) return { status: 503, error: "not-configured" };
  const given = request.headers.get("X-Internal-Key") || "";
  if (!given || !constantTimeEqual(given, expected)) return { status: 403, error: "forbidden" };
  return null;
}

export { isGoogleLogin };
