// SK Hub Auth（auth.sk-hub.jp）— ログイン成立のあとに新しいセッションを 1 本作って返す共通の小道具（Phase 6 PR 6-12-D）
//
// ・POST /session/refresh で使うのと同じ形: アクセストークン（ES256・メモリ渡し）＋ リフレッシュトークン（HttpOnly Cookie __Host-sk_auth_rt）
// ・リフレッシュトークンの生の値は本文にも D1 にも出さない（SHA-256 だけ保存）
// ・パスキー（src/passkey.js）と LIFF（src/liff.js）が使う。既存の OAuth / SK Hub ID の各ハンドラはそのまま（差分を小さく保つ）。

import { signJwt } from "./jwt.js";
import { authIssuer, authAudience, accessTtl, refreshTtl, buildAccessClaims } from "./claims.js";
import { newSessionId, newRefreshToken, sha256Hex, createSession } from "./sessions.js";
import { json, refreshCookie } from "./http.js";

// uid の新しいセッションを作り、200 のトークン応答（＋リフレッシュ Cookie）を返す
//   provider … login_provider（"passkey" | "line" など）
export async function issueSessionResponse(env, origin, { uid, email = "", emailVerified = false, provider, authTime = null, extra = {} }) {
  const now = Math.floor(Date.now() / 1000);
  const at = Number.isFinite(authTime) && authTime > 0 ? Math.floor(authTime) : now;
  const sid = newSessionId();
  const refreshToken = newRefreshToken();
  const refreshHash = await sha256Hex(refreshToken);
  const aTtl = accessTtl(env);
  const rTtl = refreshTtl(env);

  await createSession(env, {
    sid, uid, refreshHash, provider,
    email: String(email || ""), emailVerified: emailVerified === true,
    authTime: at, createdAt: now, expiresAt: now + rTtl
  });
  const access = await signJwt(env, buildAccessClaims({
    uid, email, emailVerified: emailVerified === true,
    loginProvider: provider, authTime: at, sid, now, ttl: aTtl,
    issuer: authIssuer(env), audience: authAudience(env)
  }));
  return json(200, {
    token_type: "Bearer", access_token: access, expires_in: aTtl,
    uid, login_provider: provider, ...extra
  }, origin, { "Set-Cookie": refreshCookie(refreshToken, rTtl) });
}
