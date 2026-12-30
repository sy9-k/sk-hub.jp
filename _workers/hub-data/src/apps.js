// SK Hub Data（data.sk-hub.jp）— Phase 4-D: その他のアプリ（MALU の単語帳・検索履歴、Nagi の集中の記録）
//
// 元の Firestore ルール: match /accounts/{uid}/maluWords/{wordId}・match /accounts/{uid}/malu/{docId}・
// match /accounts/{uid}/nagi/{docId}（firestore-rules-prod-2026-12-26.txt §A）
// ・本人（トークンの uid）だけ。作る・変える・書き込むには services.<アプリ> != null（接続済み）のときだけ。
//   読み取り・削除は本人なら誰でも（接続していなくても）。
// ・MALU の履歴（malu/history）は services.malu.connected かつ services.malu.historySync === true のときだけ書ける。
// ・Nagi の goal は 10〜1440 の整数。sessions は 3000 件まで。
// ・時刻（addedAt・updatedAt）はサーバ時刻。クライアントからは受け取らない。
// ・書き込みは RATE_LIMIT を uid ごとに 1 回（app-write:<uid>）。

import { json, readJson, rateLimitKey, isBoundedString, byteLength } from "./http.js";
import {
  dbMissing, onlyKeys, changesOf, readService, parseJsonObject, parseJsonArray, isDocId
} from "./phase4d-core.js";

const RATE_PREFIX = "app-write";

function limited(env, origin, principal) {
  return rateLimitKey(env, `${RATE_PREFIX}:${principal.uid}`, origin);
}

// ---------- 行 → レスポンス ----------

export function maluWordView(row) {
  return {
    id: row.word_id, word: row.word, dictionary: row.dictionary,
    note: row.note == null ? null : row.note, addedAt: row.added_at
  };
}

export function maluHistoryView(row) {
  const items = parseJsonArray(row.items_json);
  return { items: items || [], clearedAt: row.cleared_at, updatedAt: row.updated_at };
}

export function nagiView(row) {
  const sessions = parseJsonArray(row.sessions_json);
  return { sessions: sessions || [], goal: row.goal, goalUpdatedAt: row.goal_updated_at, updatedAt: row.updated_at };
}

// ---------- MALU 単語帳（malu_words） ----------

export async function handleListMyMaluWords({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const rows = (await env.DB.prepare(
    "SELECT uid, word_id, word, dictionary, note, added_at FROM malu_words WHERE uid = ? ORDER BY added_at DESC, word_id ASC"
  ).bind(principal.uid).all()).results || [];
  return json(200, { words: rows.map(maluWordView) }, { origin });
}

export async function handleGetMyMaluWord({ env, origin, principal, wordId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(wordId, 64)) return json(400, { error: "invalid-word-id" }, { origin });
  const row = await env.DB.prepare(
    "SELECT uid, word_id, word, dictionary, note, added_at FROM malu_words WHERE uid = ? AND word_id = ?"
  ).bind(principal.uid, wordId).first();
  return json(200, { word: row ? maluWordView(row) : null }, { origin });
}

// PUT /me/malu/words/:wordId → { word, dictionary, note? }。作る（201）か更新（200。addedAt は変えない）
export async function handlePutMyMaluWord({ request, env, origin, principal, wordId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(wordId, 64)) return json(400, { error: "invalid-word-id" }, { origin });
  const blocked = await limited(env, origin, principal);
  if (blocked) return blocked;

  const svc = await readService(env.DB, principal.uid, "malu");
  if (!svc.account) return json(403, { error: "no-account" }, { origin });
  if (!svc.connected) return json(403, { error: "not-connected" }, { origin });

  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["word", "dictionary", "note"])) return json(400, { error: "invalid-field" }, { origin });
  if (!isBoundedString(b.word, 1, 200)) return json(400, { error: "invalid-word" }, { origin });
  const dictionary = b.dictionary === undefined ? "" : b.dictionary;
  if (!(typeof dictionary === "string" && byteLength(dictionary) <= 40)) return json(400, { error: "invalid-dictionary" }, { origin });
  let note = null;
  if ("note" in b && b.note !== null) {
    if (!(typeof b.note === "string" && byteLength(b.note) <= 500)) return json(400, { error: "invalid-note" }, { origin });
    note = b.note;
  }

  const existing = await env.DB.prepare("SELECT added_at FROM malu_words WHERE uid = ? AND word_id = ?")
    .bind(principal.uid, wordId).first();
  const now = Date.now();
  if (existing) {
    await env.DB.prepare(
      "UPDATE malu_words SET word = ?, dictionary = ?, note = ? WHERE uid = ? AND word_id = ?"
    ).bind(b.word, dictionary, note, principal.uid, wordId).run();
  } else {
    await env.DB.prepare(
      "INSERT INTO malu_words (uid, word_id, word, dictionary, note, added_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).bind(principal.uid, wordId, b.word, dictionary, note, now).run();
  }
  const row = await env.DB.prepare(
    "SELECT uid, word_id, word, dictionary, note, added_at FROM malu_words WHERE uid = ? AND word_id = ?"
  ).bind(principal.uid, wordId).first();
  return json(existing ? 200 : 201, { word: maluWordView(row) }, { origin });
}

export async function handleDeleteMyMaluWord({ env, origin, principal, wordId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!isDocId(wordId, 64)) return json(400, { error: "invalid-word-id" }, { origin });
  const blocked = await limited(env, origin, principal);
  if (blocked) return blocked;
  const res = await env.DB.prepare("DELETE FROM malu_words WHERE uid = ? AND word_id = ?").bind(principal.uid, wordId).run();
  return json(200, { ok: true, deleted: changesOf(res) > 0 }, { origin });
}

// ---------- MALU 検索履歴（malu_history） ----------

export async function handleGetMyMaluHistory({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const row = await env.DB.prepare(
    "SELECT uid, items_json, cleared_at, updated_at FROM malu_history WHERE uid = ?"
  ).bind(principal.uid).first();
  return json(200, { history: row ? maluHistoryView(row) : null }, { origin });
}

// PUT /me/malu/history → { items, clearedAt }。services.malu 接続＋historySync === true のときだけ
export async function handlePutMyMaluHistory({ request, env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const blocked = await limited(env, origin, principal);
  if (blocked) return blocked;

  const svc = await readService(env.DB, principal.uid, "malu");
  if (!svc.account) return json(403, { error: "no-account" }, { origin });
  if (!svc.connected) return json(403, { error: "not-connected" }, { origin });
  if (!(svc.value && svc.value.historySync === true)) return json(403, { error: "history-sync-off" }, { origin });

  const parsed = await readJson(request, 64 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["items", "clearedAt"])) return json(400, { error: "invalid-field" }, { origin });
  if (!Array.isArray(b.items) || b.items.length > 100) return json(400, { error: "invalid-items" }, { origin });
  if (!(typeof b.clearedAt === "number" && Number.isFinite(b.clearedAt))) return json(400, { error: "invalid-cleared-at" }, { origin });

  const itemsJson = JSON.stringify(b.items);
  if (byteLength(itemsJson) > 60 * 1024) return json(400, { error: "invalid-items" }, { origin });

  const existing = await env.DB.prepare("SELECT uid FROM malu_history WHERE uid = ?").bind(principal.uid).first();
  const now = Date.now();
  if (existing) {
    await env.DB.prepare("UPDATE malu_history SET items_json = ?, cleared_at = ?, updated_at = ? WHERE uid = ?")
      .bind(itemsJson, b.clearedAt, now, principal.uid).run();
  } else {
    await env.DB.prepare("INSERT INTO malu_history (uid, items_json, cleared_at, updated_at) VALUES (?, ?, ?, ?)")
      .bind(principal.uid, itemsJson, b.clearedAt, now).run();
  }
  const row = await env.DB.prepare("SELECT uid, items_json, cleared_at, updated_at FROM malu_history WHERE uid = ?")
    .bind(principal.uid).first();
  return json(existing ? 200 : 201, { history: maluHistoryView(row) }, { origin });
}

export async function handleDeleteMyMaluHistory({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const blocked = await limited(env, origin, principal);
  if (blocked) return blocked;
  const res = await env.DB.prepare("DELETE FROM malu_history WHERE uid = ?").bind(principal.uid).run();
  return json(200, { ok: true, deleted: changesOf(res) > 0 }, { origin });
}

// ---------- Nagi（nagi_data） ----------

export async function handleGetMyNagi({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const row = await env.DB.prepare(
    "SELECT uid, sessions_json, goal, goal_updated_at, updated_at FROM nagi_data WHERE uid = ?"
  ).bind(principal.uid).first();
  return json(200, { nagi: row ? nagiView(row) : null }, { origin });
}

// PUT /me/nagi → { sessions, goal, goalUpdatedAt }。services.nagi 接続のときだけ
export async function handlePutMyNagi({ request, env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const blocked = await limited(env, origin, principal);
  if (blocked) return blocked;

  const svc = await readService(env.DB, principal.uid, "nagi");
  if (!svc.account) return json(403, { error: "no-account" }, { origin });
  if (!svc.connected) return json(403, { error: "not-connected" }, { origin });

  const parsed = await readJson(request, 256 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["sessions", "goal", "goalUpdatedAt"])) return json(400, { error: "invalid-field" }, { origin });
  if (!Array.isArray(b.sessions) || b.sessions.length > 3000) return json(400, { error: "invalid-sessions" }, { origin });
  if (!(Number.isInteger(b.goal) && b.goal >= 10 && b.goal <= 1440)) return json(400, { error: "invalid-goal" }, { origin });
  if (!(typeof b.goalUpdatedAt === "number" && Number.isFinite(b.goalUpdatedAt))) return json(400, { error: "invalid-goal-updated-at" }, { origin });

  const sessionsJson = JSON.stringify(b.sessions);
  if (byteLength(sessionsJson) > 240 * 1024) return json(400, { error: "invalid-sessions" }, { origin });

  const existing = await env.DB.prepare("SELECT uid FROM nagi_data WHERE uid = ?").bind(principal.uid).first();
  const now = Date.now();
  if (existing) {
    await env.DB.prepare(
      "UPDATE nagi_data SET sessions_json = ?, goal = ?, goal_updated_at = ?, updated_at = ? WHERE uid = ?"
    ).bind(sessionsJson, b.goal, b.goalUpdatedAt, now, principal.uid).run();
  } else {
    await env.DB.prepare(
      "INSERT INTO nagi_data (uid, sessions_json, goal, goal_updated_at, updated_at) VALUES (?, ?, ?, ?, ?)"
    ).bind(principal.uid, sessionsJson, b.goal, b.goalUpdatedAt, now).run();
  }
  const row = await env.DB.prepare(
    "SELECT uid, sessions_json, goal, goal_updated_at, updated_at FROM nagi_data WHERE uid = ?"
  ).bind(principal.uid).first();
  return json(existing ? 200 : 201, { nagi: nagiView(row) }, { origin });
}

export async function handleDeleteMyNagi({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const blocked = await limited(env, origin, principal);
  if (blocked) return blocked;
  const res = await env.DB.prepare("DELETE FROM nagi_data WHERE uid = ?").bind(principal.uid).run();
  return json(200, { ok: true, deleted: changesOf(res) > 0 }, { origin });
}

export { parseJsonObject };
