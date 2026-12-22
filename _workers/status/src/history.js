// 履歴（90 日分のバー）のための任意の D1 保存。
// STATUS_DB が結び付けられていない・テーブルがまだ無い・エラーになるときは、
// 何もせず履歴なしで動く（ステータス表示は常に成立する）。
import { jstDay } from "./check.js";

export const SHOW_DAYS = 90;

export function getDb(env) {
  const db = env && env.STATUS_DB;
  return db && typeof db.prepare === "function" ? db : null;
}

export async function readHistory(db, nowMs) {
  if (!db) return null;
  try {
    const from = jstDay(nowMs - (SHOW_DAYS - 1) * 86400000);
    const { results } = await db.prepare(
      "SELECT day, target, ok, slow, down, sum_ms, samples FROM status_samples WHERE day >= ? ORDER BY day ASC, target ASC"
    ).bind(from).all();
    if (!Array.isArray(results)) return null;
    const out = {};
    for (const r of results) {
      const list = out[r.target] || (out[r.target] = []);
      list.push({
        day: r.day,
        ok: Number(r.ok) || 0,
        slow: Number(r.slow) || 0,
        down: Number(r.down) || 0,
        other: 0,
        avgMs: r.samples ? Math.round(Number(r.sum_ms) / Number(r.samples)) : null
      });
    }
    return out;
  } catch (e) {
    return null;
  }
}

export async function recordHistory(db, checkedAt, items) {
  if (!db) return;
  try {
    const day = jstDay(checkedAt);
    const stmts = items.map((it) => db.prepare(
      "INSERT INTO status_samples (day, target, ok, slow, down, sum_ms, samples) VALUES (?, ?, ?, ?, ?, ?, 1) " +
      "ON CONFLICT(day, target) DO UPDATE SET " +
      "ok = ok + excluded.ok, slow = slow + excluded.slow, down = down + excluded.down, " +
      "sum_ms = sum_ms + excluded.sum_ms, samples = samples + 1"
    ).bind(
      day,
      it.id,
      it.state === "ok" ? 1 : 0,
      it.state === "slow" ? 1 : 0,
      it.state === "down" ? 1 : 0,
      it.state === "down" ? 0 : (it.ms || 0)
    ));
    if (typeof db.batch === "function") await db.batch(stmts);
    else for (const s of stmts) await s.run();
  } catch (e) {
    /* 履歴は任意。失敗しても表示は続ける */
  }
}
