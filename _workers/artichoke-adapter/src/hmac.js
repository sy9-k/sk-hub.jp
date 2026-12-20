// 署名検証（HMAC-SHA256）と暗号まわりの小道具。
// 署名対象: `${timestamp}\n${METHOD}\n${pathname}${search}\n${rawBody}`（本文は再シリアライズしない）
// 中央（artichoke-worker/src/index.js の signSeriesRequest）と同じ式。
import { HttpError } from "./http.js";

export const SERIES_ID = "sk";
export const DEFAULT_TOLERANCE_MS = 5 * 60 * 1000;
const enc = new TextEncoder();

export const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export const b64url = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};

export const fromB64url = (value) => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]*$/.test(value)) throw new Error("Invalid base64url.");
  const bin = atob((value + "=".repeat((4 - (value.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

export const randomBytes = (n) => {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
};

export async function sha256Bytes(value) {
  const v = typeof value === "string" ? enc.encode(value) : value;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", v));
}

export const sha256Hex = async (value) => hex(await sha256Bytes(value));

// 定数時間比較（署名・トークンハッシュの比較に使う）
export function timingSafeEqual(a, b) {
  const aa = typeof a === "string" ? enc.encode(a) : a;
  const bb = typeof b === "string" ? enc.encode(b) : b;
  if (!(aa instanceof Uint8Array) || !(bb instanceof Uint8Array) || aa.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < aa.length; i++) diff |= aa[i] ^ bb[i];
  return diff === 0;
}

export async function hmacSha256(secret, value) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(value)));
}

export async function signRequest(secret, timestamp, method, pathWithQuery, rawBody) {
  return hex(await hmacSha256(secret, `${timestamp}\n${String(method).toUpperCase()}\n${pathWithQuery}\n${rawBody}`));
}

// 系列専用の SERIES_SECRET_SK を優先し、無ければ共有の SERIES_AUTH_SECRET（どちらも 32 文字以上）
export function seriesSecret(env) {
  const per = env[`SERIES_SECRET_${SERIES_ID.toUpperCase()}`];
  if (typeof per === "string" && per.length >= 32) return per;
  if (typeof env.SERIES_AUTH_SECRET === "string" && env.SERIES_AUTH_SECRET.length >= 32) return env.SERIES_AUTH_SECRET;
  return null;
}

// 共通規約 §2.2: ヘッダー欠落/形式不正 → 401 series_auth_required、
// ±5 分超 → 401 series_auth_expired、署名不一致 → 401 series_auth_invalid、鍵未設定 → 503。
export async function verifyArtichokeRequest(request, env, url, bodyText) {
  const secret = seriesSecret(env);
  if (!secret) throw new HttpError(503, "series_auth_unavailable", "SERIES_AUTH_SECRET is not configured.");
  const ts = request.headers.get("X-Artichoke-Timestamp") || "";
  const sig = request.headers.get("X-Artichoke-Signature") || "";
  if (!/^\d{10,16}$/.test(ts) || !/^[0-9a-f]{64}$/.test(sig)) {
    throw new HttpError(401, "series_auth_required", "Artichoke signature headers are required.");
  }
  const tolerance = Number(env.SERIES_TIMESTAMP_TOLERANCE_MS) > 0 ? Number(env.SERIES_TIMESTAMP_TOLERANCE_MS) : DEFAULT_TOLERANCE_MS;
  if (Math.abs(Date.now() - Number(ts)) > tolerance) {
    throw new HttpError(401, "series_auth_expired", "Timestamp outside the allowed window.");
  }
  const expected = await signRequest(secret, ts, request.method, `${url.pathname}${url.search}`, bodyText);
  if (!timingSafeEqual(expected, sig)) {
    throw new HttpError(401, "series_auth_invalid", "Signature is invalid.");
  }
}
