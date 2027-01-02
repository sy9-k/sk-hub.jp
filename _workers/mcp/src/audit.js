// sk-hub-mcp — 監査ログ（mcp_audit_logs）
//   * tools/call のたびに 1 行（tool・ok・error_code・duration_ms・created_at・expire_at = 365 日後）
//   * 入力・出力の値・メモの本文・単語・鍵・メールは残さない（エラー種別だけ）
//   * トークン発行・失効・鍵あずけも tool = "token.create" などで 1 行残す
//   * Cron（毎日 04:15 UTC）で期限切れを消す（1 回 400 行まで）

export const AUDIT_TTL_MS = 365 * 24 * 60 * 60 * 1000;

// 書き込み系ツール（1 日の書き込み上限のカウント対象）
export const WRITE_TOOLS = [
  "toolbox_todo_add", "toolbox_todo_update", "toolbox_todo_complete",
  "toolbox_memo_add", "toolbox_countdown_add", "toolbox_timetable_set_cell"
];

export const DAILY_WRITE_LIMIT = 300;

export async function writeAudit(db, { uid, tokenId = "", tool, ok, errorCode = "", durationMs = 0, now = Date.now() }) {
  try {
    const logId = crypto.randomUUID();
    await db.prepare(
      "INSERT INTO mcp_audit_logs (log_id, uid, token_id, tool, ok, error_code, duration_ms, created_at, expire_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      logId, String(uid), String(tokenId || "").slice(0, 64), String(tool).slice(0, 64),
      ok ? 1 : 0, String(errorCode || "").slice(0, 40), Math.max(0, Math.round(Number(durationMs) || 0)),
      now, now + AUDIT_TTL_MS
    ).run();
  } catch {
    // 監査ログが書けなくてもツールの結果は返す（値は出さない）
  }
}

// 1 日の書き込み回数（Asia/Tokyo のその日の 0 時から）。ok の書き込みツールだけ数える
export function dayStartJst(now = Date.now()) {
  const JST = 9 * 60 * 60 * 1000;
  const DAY = 86400000;
  return Math.floor((now + JST) / DAY) * DAY - JST;
}

export async function countWritesToday(db, uid, now = Date.now()) {
  const ph = WRITE_TOOLS.map(() => "?").join(",");
  const row = await db.prepare(
    `SELECT COUNT(*) AS n FROM mcp_audit_logs WHERE uid = ? AND ok = 1 AND created_at >= ? AND tool IN (${ph})`
  ).bind(uid, dayStartJst(now), ...WRITE_TOOLS).first();
  return Number(row && row.n) || 0;
}

// 期限切れの監査ログを消す（1 回 400 行まで。D1 の 1 文の上限に合わせる）。消した行数を返す
export async function purgeExpiredAuditLogs(db, now = Date.now()) {
  if (!db || typeof db.prepare !== "function") return 0;
  const res = await db.prepare(
    "DELETE FROM mcp_audit_logs WHERE rowid IN (SELECT rowid FROM mcp_audit_logs WHERE expire_at < ? LIMIT 400)"
  ).bind(now).run();
  return Number(res && res.meta && res.meta.changes) || 0;
}
