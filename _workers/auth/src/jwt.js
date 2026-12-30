// SK Hub Auth（auth.sk-hub.jp）— 署名付き JWT（ES256 = ECDSA P-256 + SHA-256）と JWKS の小道具
//
// ・Cloudflare Workers と Node（20+）の WebCrypto で同じように動く（外部ライブラリなし）
// ・署名鍵は Cloudflare のシークレット AUTH_SIGNING_JWK（EC 秘密鍵の JWK を JSON 文字列にしたもの）から読む。
//   秘密鍵の値はログ・レスポンス・エラーメッセージに出さない。
// ・公開鍵（JWKS）は GET /.well-known/jwks.json で配る。ほかの Worker はそれを使って署名を確かめる（verify.js）。
// ・鍵のローテーション用に、検証だけに使う公開鍵を AUTH_VERIFY_JWKS（公開 JWK の JSON 配列）で足せる。

const enc = new TextEncoder();
const dec = new TextDecoder();

export const AUTH_ALG = "ES256";
export const JWKS_MAX_AGE = 300; // /.well-known/jwks.json の Cache-Control（秒）

export function b64url(input) {
  const bytes = typeof input === "string" ? enc.encode(input) : new Uint8Array(input);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).split("+").join("-").split("/").join("_").split("=").join("");
}

export function b64urlDecode(part) {
  const pad = part.length % 4 ? "=".repeat(4 - (part.length % 4)) : "";
  const b64 = part.split("-").join("+").split("_").join("/") + pad;
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function b64urlJson(part) {
  return JSON.parse(dec.decode(b64urlDecode(part)));
}

function isP256Jwk(jwk) {
  return !!jwk && typeof jwk === "object" && jwk.kty === "EC" && jwk.crv === "P-256"
    && typeof jwk.x === "string" && jwk.x && typeof jwk.y === "string" && jwk.y;
}

// RFC 7638 の JWK thumbprint（P-256 の公開部分の SHA-256）を 16 進で。kid が無いときの既定の kid にする
export async function jwkThumbprint(jwk) {
  const canonical = JSON.stringify({ crv: "P-256", kty: "EC", x: jwk.x, y: jwk.y });
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(canonical)));
  let hex = "";
  for (const b of digest) hex += b.toString(16).padStart(2, "0");
  return hex.slice(0, 16);
}

// AUTH_SIGNING_JWK（JSON 文字列 or そのまま JWK）→ 秘密鍵の JWK。無い・壊れているときは null
export function parseSigningJwk(env) {
  const raw = env && env.AUTH_SIGNING_JWK;
  if (!raw) return null;
  try {
    const jwk = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!isP256Jwk(jwk) || typeof jwk.d !== "string" || !jwk.d) return null;
    return jwk;
  } catch (e) {
    return null;
  }
}

export function hasSigningKey(env) {
  return parseSigningJwk(env) !== null;
}

// 公開用の JWK（d を持たない。kid・alg・use を付ける）
export function publicJwk(jwk, kid) {
  return { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, kid, alg: AUTH_ALG, use: "sig" };
}

let signCache = null;

// 署名鍵（CryptoKey）と kid を返す。同じシークレットのあいだは使い回す
export async function signingKey(env) {
  const jwk = parseSigningJwk(env);
  if (!jwk) throw new Error("signing-key-missing");
  const raw = JSON.stringify(jwk);
  if (signCache && signCache.raw === raw) return signCache;
  const kid = typeof jwk.kid === "string" && jwk.kid ? jwk.kid : await jwkThumbprint(jwk);
  const key = await crypto.subtle.importKey(
    "jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d },
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]
  );
  signCache = { raw, key, kid, publicJwk: publicJwk(jwk, kid) };
  return signCache;
}

// ES256 の JWT を作る（ヘッダーは alg/typ/kid を自動で付ける）
export async function signJwt(env, payload, { header = {} } = {}) {
  const { key, kid } = await signingKey(env);
  const head = b64url(JSON.stringify({ alg: AUTH_ALG, typ: "JWT", kid, ...header }));
  const body = b64url(JSON.stringify(payload));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(sig)}`;
}

// この Worker 自身が検証に使う公開鍵の一覧（kid → 公開 JWK）。
//   AUTH_VERIFY_JWKS（ローテーション前の旧鍵）＋ いまの署名鍵の公開部分
export async function localPublicJwks(env) {
  const map = new Map();
  const extra = env && env.AUTH_VERIFY_JWKS;
  if (extra) {
    let list = [];
    try { list = typeof extra === "string" ? JSON.parse(extra) : extra; } catch (e) { list = []; }
    for (const jwk of Array.isArray(list) ? list : []) {
      if (isP256Jwk(jwk) && typeof jwk.kid === "string" && jwk.kid) map.set(jwk.kid, publicJwk(jwk, jwk.kid));
    }
  }
  const active = await signingKey(env);
  map.set(active.kid, active.publicJwk);
  return map;
}

// 公開 JWKS の配列（今の鍵＋旧鍵）。同じ kid は今の鍵を優先する
export async function publicJwksList(env) {
  const map = await localPublicJwks(env);
  return Array.from(map.values());
}

// ES256 の署名を確かめる（JWK の公開鍵で）。だめなら false
export async function verifyEs256(jwk, signingInput, sigBytes) {
  try {
    const key = await crypto.subtle.importKey(
      "jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, ext: true },
      { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]
    );
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, sigBytes, enc.encode(signingInput));
  } catch (e) {
    return false;
  }
}
