// SK's Toolbox のオンライン同期の暗号（ES モジュール。通信も Firebase も使わない）
//   /toolbox/shared/sync-core.js（Toolbox）と、/assets/hub/sk-memo-sync.js（Search3958 の記録メモ）が、同じ形式で読み書きするために共有する。
//   形式は sync-core.js の先頭に書いてある（PBKDF2 → AES-GCM 256 ビット。暗号化の前に gzip。追加データは「UID/アプリ名」）。変えると、Toolbox のデータが読めなくなる
export const ITERATIONS = 310000;
export const CHECK = "sk-toolbox-sync-v1";

const te = new TextEncoder();
const td = new TextDecoder();

export function fail(code) { const e = new Error(code); e.code = code; return e; }
export function random(n) { return crypto.getRandomValues(new Uint8Array(n)); }
export function hex(bytes) { return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""); }
export function b64(bytes) { let s = ""; bytes.forEach((b) => { s += String.fromCharCode(b); }); return btoa(s); }
export function unb64(s) { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); }

// ---------- 鍵 ----------
export async function derive(passphrase, salt, iterations) {
  const base = await crypto.subtle.importKey("raw", te.encode(passphrase.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
}
export async function exportKey(key) { return b64(new Uint8Array(await crypto.subtle.exportKey("raw", key))); }
export function importKey(raw) { return crypto.subtle.importKey("raw", unb64(raw), "AES-GCM", false, ["encrypt", "decrypt"]); }

// パスフレーズが合っているかを確かめるための暗号文（accounts/{UID}/toolbox/key の iv・check）
export async function makeCheck(key) {
  const iv = random(12);
  const check = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: te.encode("key") }, key, te.encode(CHECK)));
  return { iv, check };
}
// 合っていれば true
export async function verifyCheck(key, iv, check) {
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: te.encode("key") }, key, check);
    return td.decode(plain) === CHECK;
  } catch (e) { return false; }
}

// ---------- 圧縮 ----------
async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
const canZip = typeof CompressionStream === "function" && typeof DecompressionStream === "function";

// ---------- 暗号化 ----------
// snap を暗号化する。戻り値 { z, iv, data }（iv・data は Uint8Array）
export async function seal(key, uid, app, snap) {
  let bytes = te.encode(JSON.stringify(snap));
  const z = canZip;
  if (z) bytes = await pipe(bytes, new CompressionStream("gzip"));
  const iv = random(12);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: te.encode(uid + "/" + app) }, key, bytes));
  return { z, iv, data };
}
// d … { z, iv, data }（iv・data は Uint8Array）。開けなければ decrypt
export async function open(key, uid, app, d) {
  let bytes;
  try {
    bytes = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: d.iv, additionalData: te.encode(uid + "/" + app) }, key, d.data));
  } catch (e) { throw fail("decrypt"); }
  if (d.z) {
    if (!canZip) throw fail("unsupported");
    bytes = await pipe(bytes, new DecompressionStream("gzip"));
  }
  const snap = JSON.parse(td.decode(bytes));
  if (!snap || typeof snap !== "object" || typeof snap.l !== "object" || typeof snap.f !== "object") throw fail("decrypt");
  return snap;
}
