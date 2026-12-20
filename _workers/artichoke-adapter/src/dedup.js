// /v1/artichoke/data の request_id による重複排除（artichoke_request_dedup テーブル）。
// 保存するのは最小メタ {"dedup":true,"status":…,"ok":true} と response_status だけ。
// 本文・復号データ・生リクエスト・トークンは一切保存しない。24 時間を超えた行は次の要求時に掃除する。
import { HttpError } from "./http.js";

export const DEDUP_TTL_MS = 24 * 60 * 60 * 1000;

export async function sweepExpired(env, now = Date.now()) {
  try {
    await env.DB.prepare("DELETE FROM artichoke_request_dedup WHERE created_at < ?").bind(now - DEDUP_TTL_MS).run();
  } catch {
    // 掃除はベストエフォート（本処理は止めない）
  }
}

function metaFromRow(row) {
  let parsed = null;
  try {
    parsed = row.response_json ? JSON.parse(row.response_json) : null;
  } catch {
    parsed = null;
  }
  const status = Number(row.response_status ?? parsed?.status) || 200;
  return { ok: parsed?.ok === true, status };
}

function classifyExisting(row, userId) {
  if (row.user_id !== userId) throw new HttpError(409, "request_id_conflict", "request_id was already used by another user.");
  if (row.status === "done") return { kind: "replay", meta: metaFromRow(row) };
  throw new HttpError(409, "request_in_progress", "request is still being processed. Retry later.");
}

// 戻り値: { kind: "new" }（実行してよい）または { kind: "replay", meta: { ok, status } }（再実行しない）
export async function beginRequest(env, { requestId, userId, tokenId, now = Date.now() }) {
  await sweepExpired(env, now);
  const selectSql = "SELECT user_id, status, response_json, response_status FROM artichoke_request_dedup WHERE request_id = ? LIMIT 1";
  const existing = await env.DB.prepare(selectSql).bind(requestId).first();
  if (existing) return classifyExisting(existing, userId);
  try {
    await env.DB.prepare(
      "INSERT INTO artichoke_request_dedup (request_id, user_id, token_id, status, created_at) VALUES (?,?,?,'processing',?)"
    ).bind(requestId, userId, tokenId, now).run();
    return { kind: "new" };
  } catch (error) {
    // 同時実行で主キーが衝突した場合: 1 回読み直して判定する
    const again = await env.DB.prepare(selectSql).bind(requestId).first();
    if (again) return classifyExisting(again, userId);
    throw error;
  }
}

export async function completeRequest(env, requestId, { status, ok = true }) {
  const meta = JSON.stringify({ dedup: true, status, ok: ok === true });
  await env.DB.prepare(
    "UPDATE artichoke_request_dedup SET status='done', response_json=?, response_status=? WHERE request_id=?"
  ).bind(meta, status, requestId).run();
}

// 例外・5xx で終わったときは行を消して、中央の再送を受け付けられるようにする
export async function abortRequest(env, requestId) {
  await env.DB.prepare("DELETE FROM artichoke_request_dedup WHERE request_id = ?").bind(requestId).run();
}
