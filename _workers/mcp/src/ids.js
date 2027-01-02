// sk-hub-mcp — ID の小道具（ツールの項目 ID はクライアントと同じ形: Date.now の 36 進＋ランダム 5 文字）

export function bytesToHex(u8) {
  let s = "";
  for (let i = 0; i < u8.length; i++) s += u8[i].toString(16).padStart(2, "0");
  return s;
}

export function bytesToB64(u8) {
  let bin = "";
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function b64ToBytes(value, { exact = null, min = 0, max = Infinity } = {}) {
  if (typeof value !== "string" || value.length % 4 !== 0 || value.length > 4_000_000) return null;
  if (value.length && !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  let bin;
  try { bin = atob(value); } catch { return null; }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  if (exact != null && out.length !== exact) return null;
  if (out.length < min || out.length > max) return null;
  return out;
}

export function randomBytes(n) {
  const u = new Uint8Array(n);
  crypto.getRandomValues(u);
  return u;
}

export function b64url(u8) {
  return bytesToB64(u8).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// クライアント（remind.js・memo.js・countdown.js の newId）と同じ形の項目 ID。existing は id の Set（省略可）
const B36 = "0123456789abcdefghijklmnopqrstuvwxyz";
export function newItemId(existing = null) {
  const bytes = randomBytes(5);
  let suffix = "";
  for (let j = 0; j < 5; j++) suffix += B36[bytes[j] % 36];
  for (let i = 0; i < 20; i++) {
    const id = Date.now().toString(36) + suffix;
    if (!existing || !existing.has(id)) return id;
    suffix = B36[randomBytes(1)[0] % 36] + suffix.slice(1);
  }
  return Date.now().toString(36) + Array.from(randomBytes(5), (b) => B36[b % 36]).join("");
}

export function toU8(value) {
  if (value == null) return null;
  if (value instanceof Uint8Array) return value;
  if (typeof ArrayBuffer !== "undefined" && value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value)) return Uint8Array.from(value);
  return null;
}

export function bytesEqual(a, b) {
  const x = toU8(a), y = toU8(b);
  if (!x || !y || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
