// POST /v1/artichoke/revoke
// user_id = id かつ（token_id または token_hash が一致）かつ status != 'revoked' を revoked にする。
// 何度呼んでも安全（冪等）。{ ok:true, revoked:n, id, token_id? }
import { HttpError, json, normalizeId } from "../http.js";

export async function handleRevoke(env, body) {
  const id = normalizeId(body.id);
  const tokenId = typeof body.token_id === "string" ? body.token_id : "";
  const tokenHash = typeof body.token_hash === "string" ? body.token_hash : "";
  if (!tokenId && !tokenHash) {
    throw new HttpError(400, "invalid_token_payload", "token_id or token_hash is required.");
  }
  const now = Date.now();
  let res;
  if (tokenId && tokenHash) {
    res = await env.DB.prepare(
      "UPDATE artichoke_tokens SET status='revoked', revoked_at=? WHERE user_id=? AND status != 'revoked' AND token_id=? AND token_hash=?"
    ).bind(now, id, tokenId, tokenHash).run();
  } else if (tokenId) {
    res = await env.DB.prepare(
      "UPDATE artichoke_tokens SET status='revoked', revoked_at=? WHERE user_id=? AND status != 'revoked' AND token_id=?"
    ).bind(now, id, tokenId).run();
  } else {
    res = await env.DB.prepare(
      "UPDATE artichoke_tokens SET status='revoked', revoked_at=? WHERE user_id=? AND status != 'revoked' AND token_hash=?"
    ).bind(now, id, tokenHash).run();
  }
  return json({
    ok: true,
    revoked: Number(res?.meta?.changes || 0),
    id,
    ...(tokenId ? { token_id: tokenId } : {}),
    ...(tokenHash ? { token_hash: tokenHash } : {}),
  });
}
