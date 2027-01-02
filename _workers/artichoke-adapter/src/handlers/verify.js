// POST /v1/artichoke/verify
// 手順（SK_SERIES_SPEC.md §3.1 / PLAN.md §3.2）:
//   1. id 正規化
//   2. artichoke_tokens に token_id が無ければ pending で仮登録（409 token_conflict / token_revoked）
//   3. mode ごとの資格情報検証（verify-modes.js。passkey / password（新 Auth の内部 API 照合）/ both）
//   4. 失敗 → pending 行を削除して 401 invalid_credentials
//   5. 成功 → active に更新し { ok:true, verified:true, user:{id,name}, token_id }
import { HttpError, json, normalizeId, timestampOr } from "../http.js";
import { resolveVerifyMode } from "../verify-modes.js";

export const TOKEN_TTL_DEFAULT_MS = 3 * 24 * 60 * 60 * 1000;

export async function handleVerify(env, body, options = {}) {
  const id = normalizeId(body.id);
  const mode = typeof body.mode === "string" && body.mode ? body.mode : "passkey";
  const tokenId = typeof body.token_id === "string" ? body.token_id : "";
  const tokenHash = typeof body.token_hash === "string" ? body.token_hash : "";
  if (!tokenId || tokenId.length > 200 || !/^[0-9a-f]{64}$/.test(tokenHash)) {
    throw new HttpError(400, "invalid_token_payload", "token_id and token_hash are required.");
  }
  const now = Date.now();
  const issuedAt = timestampOr(body.issued_at, now);
  const expiresAt = timestampOr(body.expires_at, now + TOKEN_TTL_DEFAULT_MS);

  const existing = await env.DB.prepare(
    "SELECT token_id, user_id, token_hash, status FROM artichoke_tokens WHERE token_id = ? LIMIT 1"
  ).bind(tokenId).first();
  if (existing) {
    if (existing.user_id !== id || existing.token_hash !== tokenHash) {
      throw new HttpError(409, "token_conflict", "token_id conflict.");
    }
    if (existing.status === "revoked") throw new HttpError(409, "token_revoked", "Token has been revoked.");
  } else {
    await env.DB.prepare(
      "INSERT INTO artichoke_tokens (token_id, user_id, series_id, token_hash, issued_at, expires_at, status, created_at) VALUES (?,?,?,?,?,?,'pending',?)"
    ).bind(tokenId, id, "sk", tokenHash, issuedAt, expiresAt, now).run();
  }

  const account = await env.DB.prepare(
    "SELECT id, account_uid, email, name FROM shadow_accounts WHERE id = ? LIMIT 1"
  ).bind(id).first();
  const verifier = resolveVerifyMode(mode, options.modes);
  if (!account || !verifier) {
    await dropPending(env, tokenId);
    throw new HttpError(401, "invalid_credentials", "ID or credentials are incorrect.");
  }

  let verdict = { verified: false };
  try {
    verdict = (await verifier({ env, body, id, account, mode })) || { verified: false };
  } catch (error) {
    if (error instanceof HttpError && error.status < 500) {
      verdict = { verified: false };
    } else {
      // 設定不備・通信不能などは資格情報の誤りとして扱わない（pending 行は片付けてから返す）
      await dropPending(env, tokenId);
      throw error;
    }
  }
  if (verdict.verified !== true) {
    await dropPending(env, tokenId);
    throw new HttpError(401, "invalid_credentials", "ID or credentials are incorrect.");
  }

  await env.DB.prepare("UPDATE artichoke_tokens SET status = 'active' WHERE token_id = ? AND status = 'pending'").bind(tokenId).run();
  return json({
    ok: true,
    verified: true,
    user: { id, name: verdict.name ?? account.name ?? null },
    token_id: tokenId,
  });
}

function dropPending(env, tokenId) {
  return env.DB.prepare("DELETE FROM artichoke_tokens WHERE token_id = ? AND status = 'pending'").bind(tokenId).run();
}
