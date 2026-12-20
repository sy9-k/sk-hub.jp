// POST /v1/artichoke/store-token-hash
// 中央がログイン・更新のたびに全系列へ同じトークンハッシュを同期する（最大 3 回リトライ）。
// 冪等: 同じ payload の再送は何度でも ok:true。revoked の token_id は復活させない（409 token_revoked）。
// 他系列ユーザーの id もそのまま入る（shadow_accounts には作らない）。
import { HttpError, json, normalizeId, timestampOr } from "../http.js";
import { TOKEN_TTL_DEFAULT_MS } from "./verify.js";

export async function handleStoreTokenHash(env, body) {
  const id = normalizeId(body.id);
  const tokenId = typeof body.token_id === "string" ? body.token_id : "";
  const tokenHash = typeof body.token_hash === "string" ? body.token_hash : "";
  if (!tokenId || tokenId.length > 200 || !/^[0-9a-f]{64}$/.test(tokenHash)) {
    throw new HttpError(400, "invalid_token_payload", "token_id and token_hash are required.");
  }
  const now = Date.now();
  const issuedAt = timestampOr(body.issued_at, now);
  const expiresAt = timestampOr(body.expires_at, now + TOKEN_TTL_DEFAULT_MS);

  const selectSql = "SELECT token_id, user_id, token_hash, status FROM artichoke_tokens WHERE token_id = ? LIMIT 1";
  const existing = await env.DB.prepare(selectSql).bind(tokenId).first();
  if (!existing) {
    try {
      await env.DB.prepare(
        "INSERT INTO artichoke_tokens (token_id, user_id, series_id, token_hash, issued_at, expires_at, status, created_at) VALUES (?,?,?,?,?,?,'pending',?)"
      ).bind(tokenId, id, "sk", tokenHash, issuedAt, expiresAt, now).run();
    } catch (error) {
      // 同時実行で主キーが衝突した場合: 読み直して同じ判定をする
      const again = await env.DB.prepare(selectSql).bind(tokenId).first();
      if (!again) throw error;
      await reconcileExisting(env, again, { id, tokenHash, issuedAt, expiresAt, tokenId });
    }
  } else {
    await reconcileExisting(env, existing, { id, tokenHash, issuedAt, expiresAt, tokenId });
  }

  await env.DB.prepare("UPDATE artichoke_tokens SET status = 'active' WHERE token_id = ? AND status = 'pending'").bind(tokenId).run();
  return json({ ok: true, stored: true, token_id: tokenId, status: "active" });
}

async function reconcileExisting(env, row, { id, tokenHash, issuedAt, expiresAt, tokenId }) {
  if (row.status === "revoked") throw new HttpError(409, "token_revoked", "Token has been revoked.");
  if (row.user_id !== id || row.token_hash !== tokenHash) {
    throw new HttpError(409, "token_conflict", "token_id already exists with different data.");
  }
  await env.DB.prepare(
    "UPDATE artichoke_tokens SET issued_at = ?, expires_at = ? WHERE token_id = ? AND status != 'revoked'"
  ).bind(issuedAt, expiresAt, tokenId).run();
}
