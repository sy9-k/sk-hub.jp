// POST /v1/shadow/sso-grant（ブラウザ公開口。CORS・Origin は index.js で完全一致だけ許可）
//
// SK にログイン済みのブラウザが、Artichoke 中央へ Cookie SSO（artichoke_sso）を確立するための短寿命の grant を発行する。
//   1. Authorization: Bearer <Firebase ID トークン> を accounts:lookup で確かめる（期限・失効・無効化も見る）
//   2. /v1/shadow/from-firebase と同じ手順で sk_uid を解決し、shadow_accounts と shadow_firebase_links を upsert する
//   3. grant = base64url(JSON payload) + "." + base64url(HMAC-SHA256(SERIES_SECRET_SK, base64url(JSON payload)))
//      payload = { series_id: "sk", id: shadow_id, sub: firebase_uid, iat, exp: iat + 60（Unix 秒）, nonce（18 バイト乱数 base64url） }
//   呼び出し側は { series_id: "sk", id, grant } を中央 POST https://artichoke-account.artichoke-dg.workers.dev/v1/sso/bootstrap に送る。
//
// - grant は 60 秒だけ有効。中央側で nonce を単回消費する（使い回せない）。
// - ID トークンは保存しない・ログに出さない。grant も保存しない（その場で作って返すだけ）。
import { HttpError, json } from "../http.js";
import { lookupIdToken, jwtPayload } from "../firebase.js";
import { b64url, hmacSha256, randomBytes, seriesSecret } from "../hmac.js";
import { ensureShadowForFirebaseUser } from "./shadow.js";

export const SSO_GRANT_TTL_SECONDS = 60;
const NONCE_BYTES = 18; // base64url 24 文字

export function bearerToken(request) {
  const m = /^Bearer\s+(.+)$/i.exec(request.headers.get("Authorization") || "");
  return m ? m[1].trim() : "";
}

export async function handleShadowSsoGrant(request, env) {
  const idToken = bearerToken(request);
  if (!idToken) throw new HttpError(401, "invalid_token", "Firebase ID token is required.");

  const user = await lookupIdToken(env, idToken);
  if (!user) throw new HttpError(401, "invalid_token", "Firebase ID token is invalid.");
  if (user.disabled) throw new HttpError(403, "account_disabled", "This account is disabled.");

  const payload = jwtPayload(idToken);
  const signInProvider = String((payload && payload.firebase && payload.firebase.sign_in_provider) || "");
  const { shadowId } = await ensureShadowForFirebaseUser(env, user, signInProvider);

  const secret = seriesSecret(env);
  if (!secret) throw new HttpError(503, "series_auth_unavailable", "SERIES_AUTH_SECRET is not configured.");

  const iat = Math.floor(Date.now() / 1000);
  const grantPayload = {
    series_id: "sk",
    id: shadowId,
    sub: user.uid,
    iat,
    exp: iat + SSO_GRANT_TTL_SECONDS,
    nonce: b64url(randomBytes(NONCE_BYTES)),
  };
  const payloadB64 = b64url(new TextEncoder().encode(JSON.stringify(grantPayload)));
  const signature = b64url(await hmacSha256(secret, payloadB64));
  const grant = `${payloadB64}.${signature}`;

  return json({ ok: true, id: shadowId, grant });
}
