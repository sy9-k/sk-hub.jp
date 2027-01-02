// sk-hub-mcp — Toolbox のスナップショット（toolbox_docs）の読み書き
//   * 暗号と形式はクライアントと同じ toolbox/shared/sync-crypto.js を使う（AAD は `${uid}/${app}`、z は gzip）
//   * 鍵は mcp_toolbox_keys の封筒を解いてメモリ上だけで使う（平文は D1 に置かない）
//   * 書き込みは「読む → 変える → seal → 書く → 読み直して確かめる」を最大 3 回（クライアントの sync-core-api.js と同じ）
//   * スナップショットが無ければ toolbox_not_synced。鍵が作り直されていたら toolbox_key_changed

import { importKey, open as openBox, seal } from "../../../toolbox/shared/sync-crypto.js";
import { unwrapDataKey } from "./toolbox-key.js";
import { bytesEqual, toU8 } from "./ids.js";
import { ToolError } from "./validate.js";

// 暗号文の上限（バイト。hub-data の TOOLBOX_LIMITS・Firestore ルールと同じ）
export const TOOLBOX_LIMITS = {
  settings: 20000,
  todo: 400000,
  memo: 1000000,
  countdown: 100000,
  calc: 50000,
  timetable: 100000,
  roulette: 50000
};

// 預かっている鍵を開いて、使える形（CryptoKey）にする。{ key, keyId } か { error }
export async function loadToolboxKey(env, uid) {
  const stored = await env.DB.prepare(
    "SELECT uid, key_id, wrap_v, wrap_iv, key_wrap, updated_at FROM mcp_toolbox_keys WHERE uid = ?"
  ).bind(uid).first();
  if (!stored) return { error: "toolbox_key_required" };

  // toolbox_keys.id（＝いまアカウントで使っている鍵の id）と一致すること
  const tk = await env.DB.prepare("SELECT id FROM toolbox_keys WHERE uid = ?").bind(uid).first();
  if (!tk || tk.id !== stored.key_id) return { error: "toolbox_key_changed" };

  const unwrapped = await unwrapDataKey(env, uid, stored);
  if (unwrapped.error === "not-configured") return { error: "server_not_configured" };
  if (unwrapped.error) return { error: "toolbox_key_changed" };
  try {
    const key = await importKey(unwrapped.key);
    return { key, keyId: stored.key_id };
  } catch {
    return { error: "toolbox_key_changed" };
  }
}

async function readRow(env, uid, app) {
  return env.DB.prepare("SELECT k, z, iv, data FROM toolbox_docs WHERE uid = ? AND doc_id = ?").bind(uid, app).first();
}

async function openRow(kctx, uid, app, row) {
  if (!row) throw new ToolError("toolbox_not_synced");
  if (row.k !== kctx.keyId) throw new ToolError("toolbox_key_changed");
  try {
    return await openBox(kctx.key, uid, app, { z: Number(row.z) === 1, iv: toU8(row.iv), data: toU8(row.data) });
  } catch {
    throw new ToolError("toolbox_decrypt_failed");
  }
}

export async function readSnapshot(env, uid, kctx, app) {
  const row = await readRow(env, uid, app);
  return openRow(kctx, uid, app, row);
}

// mutate(nextSnap) がスナップショットを書きかえて結果を返す。戻り値は mutate の結果
export async function writeSnapshot(env, uid, kctx, app, mutate) {
  const limit = TOOLBOX_LIMITS[app];
  let lastResult = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await readRow(env, uid, app);
    const snap = await openRow(kctx, uid, app, row);
    const next = JSON.parse(JSON.stringify(snap));
    if (!next.l || typeof next.l !== "object") next.l = {};
    if (!next.f || typeof next.f !== "object") next.f = {};
    lastResult = await mutate(next);

    let box;
    try {
      box = await seal(kctx.key, uid, app, next);
    } catch {
      throw new ToolError("toolbox_encrypt_failed");
    }
    // 暗号文（gzip 後のバイト数）が上限を超えるなら書かない
    if (box.data.length > limit) throw new ToolError("too_large");

    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO toolbox_docs (uid, doc_id, v, k, z, iv, data, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(uid, doc_id) DO UPDATE SET v = 1, k = excluded.k, z = excluded.z, iv = excluded.iv, data = excluded.data, updated_at = excluded.updated_at"
    ).bind(uid, app, kctx.keyId, box.z ? 1 : 0, box.iv, box.data, now).run();

    // 書いたあとにもう一度読み、ほかの書き込み（端末の同期）に割り込まれていないか確かめる
    const again = await readRow(env, uid, app);
    if (again && again.k === kctx.keyId && Number(again.z) === (box.z ? 1 : 0)
      && bytesEqual(toU8(again.iv), box.iv) && bytesEqual(toU8(again.data), box.data)) {
      return lastResult;
    }
  }
  // 3 回とも食い違ったら、こちらの書き込みを採用して続行（次回の端末の同期が 3 方向マージでまとめる）
  return lastResult;
}
