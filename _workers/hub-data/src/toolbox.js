// SK Hub Data（data.sk-hub.jp）— Phase 4-D: SK's Toolbox オンライン同期（toolbox_docs・toolbox_keys）
//
// 元の Firestore ルール: match /accounts/{uid}/toolbox/{docId}（firestore-rules-prod-2026-12-26.txt §A）
// ・本人（トークンの uid）だけ。読み取り・削除は本人なら誰でも（接続していなくても）。
//   作成・更新は accounts/{uid}.services.toolbox != null（Toolbox に接続済み）のときだけ。
// ・中身は端末で暗号化した暗号文。サーバは復号しない（iv・data・salt・check を BLOB のまま保存し、base64 で往復する）。
// ・key は作るだけで変えられない（409 already-exists）。消すのは本人（wipe は全部まとめて消す）。
// ・上限は Firestore ルールの toolboxLimit()（settings 20000 / todo 400000 / memo 1000000 / countdown 100000 /
//   calc 50000 / timetable 100000 / roulette 50000 バイト）。
// ・書き込みは RATE_LIMIT を uid ごとに 1 回（toolbox-write:<uid>）。

import { json, readJson, rateLimitKey } from "./http.js";
import {
  dbMissing, onlyKeys, changesOf, b64ToBytes, bytesToB64, toU8, readService,
  TOOLBOX_LIMITS, TOOLBOX_DOC_IDS, TOOLBOX_KEY_ID, TOOLBOX_ALL_IDS, mcpTablesPresent
} from "./phase4d-core.js";

const RATE_PREFIX = "toolbox-write";

function limited(env, origin, principal) {
  return rateLimitKey(env, `${RATE_PREFIX}:${principal.uid}`, origin);
}

export function toolboxDocId(value) {
  return typeof value === "string" && TOOLBOX_ALL_IDS.includes(value) ? value : null;
}

export function toolboxDocMeta(row) {
  const data = toU8(row.data);
  return { id: row.doc_id, v: row.v, k: row.k, z: Number(row.z) === 1, bytes: data ? data.length : 0, updatedAt: row.updated_at };
}

export function toolboxDocView(row) {
  return {
    id: row.doc_id, v: row.v, k: row.k, z: Number(row.z) === 1,
    iv: bytesToB64(row.iv), data: bytesToB64(row.data), updatedAt: row.updated_at
  };
}

export function toolboxKeyView(row) {
  return {
    v: row.v, id: row.id, salt: bytesToB64(row.salt), iter: row.iter,
    iv: bytesToB64(row.iv), check: bytesToB64(row.check_hash), createdAt: row.created_at
  };
}

// GET /me/toolbox → { hasKey, docs: [メタ（中身なし）] }
export async function handleListMyToolbox({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const docs = (await env.DB.prepare(
    "SELECT doc_id, v, k, z, data, updated_at FROM toolbox_docs WHERE uid = ? ORDER BY doc_id ASC"
  ).bind(principal.uid).all()).results || [];
  const key = await env.DB.prepare("SELECT 1 AS hit FROM toolbox_keys WHERE uid = ?").bind(principal.uid).first();
  return json(200, { hasKey: !!key, docs: docs.map(toolboxDocMeta) }, { origin });
}

// GET /me/toolbox/:docId → key なら { key }、それ以外は { doc }（無ければ null）
export async function handleGetMyToolboxDoc({ env, origin, principal, docId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!toolboxDocId(docId)) return json(400, { error: "invalid-doc-id" }, { origin });
  if (docId === TOOLBOX_KEY_ID) {
    const row = await env.DB.prepare(
      "SELECT uid, v, id, salt, iter, iv, check_hash, created_at FROM toolbox_keys WHERE uid = ?"
    ).bind(principal.uid).first();
    return json(200, { key: row ? toolboxKeyView(row) : null }, { origin });
  }
  const row = await env.DB.prepare(
    "SELECT uid, doc_id, v, k, z, iv, data, updated_at FROM toolbox_docs WHERE uid = ? AND doc_id = ?"
  ).bind(principal.uid, docId).first();
  return json(200, { doc: row ? toolboxDocView(row) : null }, { origin });
}

// PUT /me/toolbox/:docId
//   key  … { v: 1, id, salt, iter, iv, check }（base64）。作るだけ（既にあれば 409 already-exists）
//   doc  … { v: 1, k, z, iv, data }（base64）。作成・更新（暗号文は復号しない）
export async function handlePutMyToolboxDoc({ request, env, origin, principal, docId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!toolboxDocId(docId)) return json(400, { error: "invalid-doc-id" }, { origin });
  const blocked = await limited(env, origin, principal);
  if (blocked) return blocked;

  const svc = await readService(env.DB, principal.uid, "toolbox");
  if (!svc.account) return json(403, { error: "no-account" }, { origin });
  if (!svc.connected) return json(403, { error: "not-connected" }, { origin });

  if (docId === TOOLBOX_KEY_ID) {
    const parsed = await readJson(request, 4 * 1024);
    if (parsed.response) return parsed.response;
    const b = parsed.value;
    if (!onlyKeys(b, ["v", "id", "salt", "iter", "iv", "check"])) return json(400, { error: "invalid-field" }, { origin });
    if (b.v !== 1) return json(400, { error: "invalid-version" }, { origin });
    if (!(typeof b.id === "string" && b.id.length > 0 && new TextEncoder().encode(b.id).length <= 32)) {
      return json(400, { error: "invalid-key-id" }, { origin });
    }
    const salt = b64ToBytes(b.salt, { exact: 16 });
    if (!salt) return json(400, { error: "invalid-salt" }, { origin });
    if (!(Number.isInteger(b.iter) && b.iter >= 100000 && b.iter <= 2000000)) return json(400, { error: "invalid-iter" }, { origin });
    const iv = b64ToBytes(b.iv, { exact: 12 });
    if (!iv) return json(400, { error: "invalid-iv" }, { origin });
    const check = b64ToBytes(b.check, { max: 64 });
    if (!check) return json(400, { error: "invalid-check" }, { origin });

    const existing = await env.DB.prepare("SELECT 1 AS hit FROM toolbox_keys WHERE uid = ?").bind(principal.uid).first();
    if (existing) return json(409, { error: "already-exists" }, { origin });
    const now = Date.now();
    try {
      await env.DB.prepare(
        "INSERT INTO toolbox_keys (uid, v, id, salt, iter, iv, check_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(principal.uid, 1, b.id, salt, b.iter, iv, check, now).run();
    } catch (e) {
      if (/UNIQUE|PRIMARY KEY/i.test(String((e && e.message) || e))) return json(409, { error: "already-exists" }, { origin });
      throw e;
    }
    const row = await env.DB.prepare(
      "SELECT uid, v, id, salt, iter, iv, check_hash, created_at FROM toolbox_keys WHERE uid = ?"
    ).bind(principal.uid).first();
    return json(201, { key: toolboxKeyView(row) }, { origin });
  }

  // アプリの暗号文（settings 等）
  const limit = TOOLBOX_LIMITS[docId];
  const maxChars = Math.ceil(limit / 3) * 4 + 2048;
  const parsed = await readJson(request, maxChars);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["v", "k", "z", "iv", "data"])) return json(400, { error: "invalid-field" }, { origin });
  if (b.v !== 1) return json(400, { error: "invalid-version" }, { origin });
  if (!(typeof b.k === "string" && b.k.length > 0 && new TextEncoder().encode(b.k).length <= 32)) {
    return json(400, { error: "invalid-key-id" }, { origin });
  }
  if (typeof b.z !== "boolean") return json(400, { error: "invalid-z" }, { origin });
  const iv = b64ToBytes(b.iv, { exact: 12 });
  if (!iv) return json(400, { error: "invalid-iv" }, { origin });
  const data = b64ToBytes(b.data, { max: limit });
  if (!data) {
    const wellFormed = typeof b.data === "string" && b.data.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(b.data);
    return json(400, { error: wellFormed ? "too-large" : "invalid-data" }, { origin });
  }

  const now = Date.now();
  const existing = await env.DB.prepare(
    "SELECT doc_id FROM toolbox_docs WHERE uid = ? AND doc_id = ?"
  ).bind(principal.uid, docId).first();
  if (existing) {
    await env.DB.prepare(
      "UPDATE toolbox_docs SET v = 1, k = ?, z = ?, iv = ?, data = ?, updated_at = ? WHERE uid = ? AND doc_id = ?"
    ).bind(b.k, b.z ? 1 : 0, iv, data, now, principal.uid, docId).run();
  } else {
    await env.DB.prepare(
      "INSERT INTO toolbox_docs (uid, doc_id, v, k, z, iv, data, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?)"
    ).bind(principal.uid, docId, b.k, b.z ? 1 : 0, iv, data, now).run();
  }
  const row = await env.DB.prepare(
    "SELECT uid, doc_id, v, k, z, iv, data, updated_at FROM toolbox_docs WHERE uid = ? AND doc_id = ?"
  ).bind(principal.uid, docId).first();
  return json(existing ? 200 : 201, { doc: toolboxDocMeta(row) }, { origin });
}

// DELETE /me/toolbox/:docId → 200 { ok: true, deleted }
export async function handleDeleteMyToolboxDoc({ env, origin, principal, docId }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  if (!toolboxDocId(docId)) return json(400, { error: "invalid-doc-id" }, { origin });
  const blocked = await limited(env, origin, principal);
  if (blocked) return blocked;
  let res;
  if (docId === TOOLBOX_KEY_ID) {
    res = await env.DB.prepare("DELETE FROM toolbox_keys WHERE uid = ?").bind(principal.uid).run();
  } else {
    res = await env.DB.prepare("DELETE FROM toolbox_docs WHERE uid = ? AND doc_id = ?").bind(principal.uid, docId).run();
  }
  return json(200, { ok: true, deleted: changesOf(res) > 0 }, { origin });
}

// DELETE /me/toolbox → 全部消す（wipe。暗号文も key も消す。MCP に預けた鍵も一緒に消す）
export async function handleWipeMyToolbox({ env, origin, principal }) {
  if (dbMissing(env)) return json(503, { error: "not-configured" }, { origin });
  const blocked = await limited(env, origin, principal);
  if (blocked) return blocked;
  const mcp = await mcpTablesPresent(env.DB);
  const stmts = [
    env.DB.prepare("DELETE FROM toolbox_docs WHERE uid = ?").bind(principal.uid),
    env.DB.prepare("DELETE FROM toolbox_keys WHERE uid = ?").bind(principal.uid)
  ];
  // MCP（sk-hub-mcp）に預けたデータ鍵。鍵が作り直されたら使えなくなるので、wipe では一緒に消す
  if (mcp.has("mcp_toolbox_keys")) stmts.push(env.DB.prepare("DELETE FROM mcp_toolbox_keys WHERE uid = ?").bind(principal.uid));
  const results = await env.DB.batch(stmts);
  const [a, b] = results;
  return json(200, {
    ok: true, docs: changesOf(a), key: changesOf(b) > 0,
    mcp_key: results.length > 2 ? changesOf(results[2]) > 0 : false
  }, { origin });
}

export { TOOLBOX_DOC_IDS };
