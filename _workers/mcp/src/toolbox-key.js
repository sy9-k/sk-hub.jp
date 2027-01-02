// sk-hub-mcp — Toolbox のデータ鍵の封筒（mcp_toolbox_keys）
//   * 預かるのは Toolbox の同期の暗号鍵（32 バイト）だけ。同期パスフレーズは受け取らない・保存しない
//   * MCP_KEY_WRAP_SECRET（32 バイト base64 の Worker シークレット）で AES-GCM に包んで保存する
//       AAD = "mcp-toolbox-key:" + uid + ":" + keyId、iv は 12 バイトのランダム
//   * 平文の鍵は D1 に置かない。リクエストごとに包みを解いてメモリ上だけで使う
//   * 包みの形式は wrap_v = 1 だけ（シークレットのローテーション用に版を持たせてある）

import { b64ToBytes, bytesToB64, randomBytes } from "./ids.js";

const te = new TextEncoder();

function aad(uid, keyId) {
  return te.encode(`mcp-toolbox-key:${uid}:${keyId}`);
}

function secretRaw(env) {
  const raw = env && typeof env.MCP_KEY_WRAP_SECRET === "string" ? env.MCP_KEY_WRAP_SECRET.trim() : "";
  if (!raw) return null;
  return b64ToBytes(raw, { exact: 32 });
}

async function importWrapKey(env) {
  const bytes = secretRaw(env);
  if (!bytes) return null;
  return crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

// データ鍵（base64 の 32 バイト）を包む。{ wrapV, iv, wrap } か { error }
export async function wrapDataKey(env, uid, keyId, keyB64) {
  const keyBytes = b64ToBytes(keyB64, { exact: 32 });
  if (!keyBytes) return { error: "invalid-key" };
  const wrapKey = await importWrapKey(env);
  if (!wrapKey) return { error: "not-configured" };
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(uid, keyId) }, wrapKey, keyBytes));
  return { wrapV: 1, iv: bytesToB64(iv), wrap: bytesToB64(ct) };
}

// 包みを解いてデータ鍵（base64）に戻す。{ key } か { error }
export async function unwrapDataKey(env, uid, row) {
  const wrapKey = await importWrapKey(env);
  if (!wrapKey) return { error: "not-configured" };
  if (Number(row.wrap_v) !== 1) return { error: "unsupported" };
  const iv = b64ToBytes(row.wrap_iv, { exact: 12 });
  const ct = b64ToBytes(row.key_wrap, { max: 256 });
  if (!iv || !ct) return { error: "corrupt" };
  try {
    const raw = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: aad(uid, row.key_id) }, wrapKey, ct));
    if (raw.length !== 32) return { error: "corrupt" };
    return { key: bytesToB64(raw) };
  } catch {
    return { error: "corrupt" };
  }
}

export function isKeyId(value) {
  return typeof value === "string" && value.length > 0 && new TextEncoder().encode(value).length <= 32;
}
