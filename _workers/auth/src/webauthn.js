// SK Hub Auth（auth.sk-hub.jp）— パスキー（WebAuthn）の検証（Phase 6 PR 6-12-D）
//
// ・外部ライブラリなし（Cloudflare Workers と Node 20+ の WebCrypto だけで動く）。
// ・使うのは ES256（ECDSA P-256 + SHA-256）と RS256（RSASSA-PKCS1-v1_5 + SHA-256）の 2 つ。それ以外の鍵は受け付けない。
// ・登録（attestation）は fmt = "none"（attStmt が空）だけを受け付ける。旧 sk-api の登録も attestationType: "none" だった。
// ・検証の対象: clientDataJSON（type / challenge / origin / crossOrigin）・authData（rpIdHash / UP フラグ / 署名カウンタ）・
//   署名（authenticatorData || SHA-256(clientDataJSON)）・COSE 公開鍵。
// ・秘密値・生の認証情報はログにもエラーにも出さない。返り値は { ok: true, ... } か { ok: false, error: "<理由>" }。

import { b64url, b64urlDecode } from "./jwt.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

export const WEBAUTHN_ALGS = ["ES256", "RS256"];

// ---------- バイト列の小道具 ----------
export function bytesEqual(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function concatBytes(...parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ---------- CBOR（RFC 8949）の最小デコーダ ----------
//   definite / indefinite の両方の長さに対応。Map は JS の Map（整数キーと文字列キーを分けるため）。
//   tag は中身だけ返す。壊れている・大きすぎる入力は例外にする（呼び出し側で { ok:false } にする）。
export function decodeCbor(bytes, { maxDepth = 12 } = {}) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const res = decodeItem(b, 0, 0, maxDepth);
  return { value: res.value, offset: res.offset };
}

function readArg(b, off, ai) {
  if (ai < 24) return { value: ai, off };
  if (ai === 24) { need(b, off, 1); return { value: b[off], off: off + 1 }; }
  if (ai === 25) { need(b, off, 2); return { value: (b[off] << 8) | b[off + 1], off: off + 2 }; }
  if (ai === 26) { need(b, off, 4); return { value: ((b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]) >>> 0, off: off + 4 }; }
  if (ai === 27) {
    need(b, off, 8);
    const hi = ((b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]) >>> 0;
    const lo = ((b[off + 4] << 24) | (b[off + 5] << 16) | (b[off + 6] << 8) | b[off + 7]) >>> 0;
    if (hi > 0x1fffff) throw new Error("cbor-too-large");
    return { value: hi * 4294967296 + lo, off: off + 8 };
  }
  if (ai === 31) return { value: -1, off }; // indefinite（長さは呼び出し側で読む）
  throw new Error("cbor-arg");
}

function need(b, off, n) {
  if (off < 0 || off + n > b.length) throw new Error("cbor-eof");
}

function decodeItem(b, off, depth, maxDepth) {
  if (depth > maxDepth) throw new Error("cbor-depth");
  need(b, off, 1);
  const ib = b[off++];
  const major = ib >> 5;
  const ai = ib & 0x1f;
  const arg = readArg(b, off, ai);
  off = arg.off;
  const len = arg.value;

  if (major === 0) return { value: len, offset: off };
  if (major === 1) return { value: -1 - len, offset: off };

  if (major === 2 || major === 3) {
    const chunks = [];
    let total = 0;
    const readOne = (n) => {
      if (n < 0 || n > 1 << 20) throw new Error("cbor-too-large");
      need(b, off, n);
      chunks.push(b.slice(off, off + n));
      total += n;
      off += n;
    };
    if (ai === 31) {
      for (;;) {
        need(b, off, 1);
        if (b[off] === 0xff) { off++; break; }
        const item = decodeItem(b, off, depth + 1, maxDepth);
        if (!(item.value instanceof Uint8Array)) throw new Error("cbor-indef");
        chunks.push(item.value); total += item.value.length; off = item.offset;
      }
    } else readOne(len);
    const joined = concatBytes(...chunks);
    if (major === 3) return { value: dec.decode(joined), offset: off };
    return { value: joined, offset: off };
  }

  if (major === 4) {
    const arr = [];
    if (ai === 31) {
      for (;;) {
        need(b, off, 1);
        if (b[off] === 0xff) { off++; break; }
        const item = decodeItem(b, off, depth + 1, maxDepth);
        arr.push(item.value); off = item.offset;
        if (arr.length > 256) throw new Error("cbor-too-large");
      }
    } else {
      if (len > 256) throw new Error("cbor-too-large");
      for (let i = 0; i < len; i++) {
        const item = decodeItem(b, off, depth + 1, maxDepth);
        arr.push(item.value); off = item.offset;
      }
    }
    return { value: arr, offset: off };
  }

  if (major === 5) {
    const map = new Map();
    const put = (k, v) => { map.set(k, v); };
    if (ai === 31) {
      for (;;) {
        need(b, off, 1);
        if (b[off] === 0xff) { off++; break; }
        const k = decodeItem(b, off, depth + 1, maxDepth); off = k.offset;
        const v = decodeItem(b, off, depth + 1, maxDepth); off = v.offset;
        put(k.value, v.value);
        if (map.size > 256) throw new Error("cbor-too-large");
      }
    } else {
      if (len > 256) throw new Error("cbor-too-large");
      for (let i = 0; i < len; i++) {
        const k = decodeItem(b, off, depth + 1, maxDepth); off = k.offset;
        const v = decodeItem(b, off, depth + 1, maxDepth); off = v.offset;
        put(k.value, v.value);
      }
    }
    return { value: map, offset: off };
  }

  if (major === 6) { // tag: 中身だけ返す
    const item = decodeItem(b, off, depth + 1, maxDepth);
    return { value: item.value, offset: item.offset };
  }

  // major 7: simple values
  if (ai === 20) return { value: false, offset: off };
  if (ai === 21) return { value: true, offset: off };
  if (ai === 22 || ai === 23) return { value: null, offset: off };
  if (ai === 31) return { value: undefined, offset: off };
  return { value: null, offset: off };
}

// ---------- COSE 公開鍵（COSE_Key）→ WebCrypto の検証鍵 ----------
//   ES256: kty=2(EC2), crv=1(P-256), alg=-7 ／ RS256: kty=3(RSA), alg=-257
//   戻り値: { alg: "ES256" | "RS256", key: CryptoKey } | null
export async function coseToVerifyKey(coseBytes) {
  if (!(coseBytes instanceof Uint8Array) || coseBytes.length === 0 || coseBytes.length > 2048) return null;
  let m;
  try {
    const d = decodeCbor(coseBytes);
    m = d.value;
  } catch (e) {
    return null;
  }
  if (!(m instanceof Map)) return null;
  const kty = m.get(1);
  const alg = m.get(3);
  if (kty === 2) {
    const crv = m.get(-1), x = m.get(-2), y = m.get(-3);
    if (crv !== 1 || alg !== -7) return null;
    if (!(x instanceof Uint8Array) || x.length !== 32 || !(y instanceof Uint8Array) || y.length !== 32) return null;
    try {
      const key = await crypto.subtle.importKey(
        "jwk", { kty: "EC", crv: "P-256", x: b64url(x), y: b64url(y), ext: true },
        { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]
      );
      return { alg: "ES256", key };
    } catch (e) {
      return null;
    }
  }
  if (kty === 3) {
    const n = m.get(-1), e = m.get(-2);
    if (alg !== -257) return null;
    if (!(n instanceof Uint8Array) || n.length < 128 || n.length > 512 || !(e instanceof Uint8Array) || e.length === 0 || e.length > 8) return null;
    try {
      const key = await crypto.subtle.importKey(
        "jwk", { kty: "RSA", n: b64url(n), e: b64url(e), alg: "RS256", ext: true },
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]
      );
      return { alg: "RS256", key };
    } catch (e) {
      return null;
    }
  }
  return null;
}

// ---------- DER（ASN.1）の ECDSA 署名 → WebCrypto が使う r || s（64 バイト） ----------
//   認証器（ブラウザ）は ECDSA の署名を DER（SEQUENCE { INTEGER r, INTEGER s }）で返す。
//   WebCrypto の ECDSA verify は r || s の固定長（P-256 は 32+32）だけを受け付ける。
export function derToRawEcdsa(der) {
  if (!(der instanceof Uint8Array) || der.length < 8) return null;
  let i = 0;
  if (der[i++] !== 0x30) return null;
  let seqLen = der[i++];
  if (seqLen & 0x80) {
    const n = seqLen & 0x7f;
    if (n < 1 || n > 2 || i + n > der.length) return null;
    seqLen = 0;
    for (let k = 0; k < n; k++) seqLen = (seqLen << 8) | der[i++];
  }
  if (i + seqLen > der.length) return null;
  const readInt = () => {
    if (i >= der.length || der[i++] !== 0x02) return null;
    let len = der[i++];
    if (len & 0x80) {
      const n = len & 0x7f;
      if (n < 1 || n > 2 || i + n > der.length) return null;
      len = 0;
      for (let k = 0; k < n; k++) len = (len << 8) | der[i++];
    }
    if (len === 0 || i + len > der.length || len > 33) return null;
    let v = der.slice(i, i + len);
    i += len;
    while (v.length > 1 && v[0] === 0) v = v.slice(1);
    if (v.length > 32) return null;
    const out = new Uint8Array(32);
    out.set(v, 32 - v.length);
    return out;
  };
  const r = readInt();
  if (!r) return null;
  const s = readInt();
  if (!s) return null;
  return concatBytes(r, s);
}

// ---------- authenticator data ----------
//   rpIdHash(32) | flags(1) | signCount(4, big-endian) | [attestedCredentialData]
async function parseAuthData(authData, rpId, { requireAttested }) {
  if (!(authData instanceof Uint8Array) || authData.length < 37) return { ok: false, error: "invalid-authenticator-data" };
  const expected = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(rpId)));
  if (!bytesEqual(authData.slice(0, 32), expected)) return { ok: false, error: "invalid-rp-id" };
  const flags = authData[32];
  if (!(flags & 0x01)) return { ok: false, error: "user-not-present" }; // UP（利用者が認証器を操作した）
  const signCount = ((authData[33] << 24) | (authData[34] << 16) | (authData[35] << 8) | authData[36]) >>> 0;
  if (!requireAttested) return { ok: true, signCount, flags };
  if (!(flags & 0x40)) return { ok: false, error: "no-attested-credential" }; // AT
  if (authData.length < 55) return { ok: false, error: "invalid-authenticator-data" };
  const aaguid = authData.slice(37, 53);
  const idLen = (authData[53] << 8) | authData[54];
  if (idLen < 16 || idLen > 1023) return { ok: false, error: "invalid-authenticator-data" };
  if (authData.length <= 55 + idLen) return { ok: false, error: "invalid-authenticator-data" };
  const credentialId = authData.slice(55, 55 + idLen);
  const credentialPublicKey = authData.slice(55 + idLen);
  return { ok: true, signCount, flags, aaguid, credentialId, credentialPublicKey };
}

async function readClientData(b64) {
  if (typeof b64 !== "string" || !b64 || b64.length > 8192) return null;
  let bytes, data;
  try {
    bytes = b64urlDecode(b64);
    data = JSON.parse(dec.decode(bytes));
  } catch (e) {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  return { bytes, data };
}

// ---------- 登録の検証 ----------
// response … ブラウザの credentialJSON（{ id, rawId, type, response: { clientDataJSON, attestationObject, transports } }）
// 戻り値: { ok: true, credentialId, publicKey, counter, alg, transports } | { ok: false, error }
export async function verifyPasskeyRegistration({ response, expectedChallenge, expectedOrigin, rpId, expectedChallengeBytes = null }) {
  const fail = (error) => ({ ok: false, error });
  if (!response || typeof response !== "object" || !response.response || typeof response.response !== "object") return fail("invalid-response");
  if (response.type !== undefined && response.type !== "public-key") return fail("invalid-response");
  const rr = response.response;
  const id = typeof response.id === "string" && response.id ? response.id : (typeof response.rawId === "string" ? response.rawId : "");
  if (!id || id.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(id)) return fail("invalid-response");
  const cd = await readClientData(rr.clientDataJSON);
  if (!cd) return fail("invalid-client-data");
  if (cd.data.type !== "webauthn.create") return fail("invalid-client-data");
  const challengeOk = typeof cd.data.challenge === "string" && (expectedChallengeBytes
    ? (() => { try { return bytesEqual(b64urlDecode(cd.data.challenge), expectedChallengeBytes); } catch (e) { return false; } })()
    : cd.data.challenge === expectedChallenge);
  if (!challengeOk) return fail("invalid-challenge");
  if (cd.data.origin !== expectedOrigin) return fail("invalid-origin");
  if (cd.data.crossOrigin === true) return fail("invalid-origin");

  let att;
  try {
    const bytes = b64urlDecode(String(rr.attestationObject || ""));
    if (bytes.length > 16384) return fail("invalid-attestation");
    att = decodeCbor(bytes).value;
  } catch (e) {
    return fail("invalid-attestation");
  }
  if (!(att instanceof Map)) return fail("invalid-attestation");
  if (att.get("fmt") !== "none") return fail("unsupported-attestation");
  const stmt = att.get("attStmt");
  if (!(stmt instanceof Map) || stmt.size !== 0) return fail("invalid-attestation");
  const authData = att.get("authData");
  if (!(authData instanceof Uint8Array) || authData.length > 8192) return fail("invalid-attestation");

  const parsed = await parseAuthData(authData, rpId, { requireAttested: true });
  if (!parsed.ok) return fail(parsed.error);
  const imp = await coseToVerifyKey(parsed.credentialPublicKey);
  if (!imp) return fail("unsupported-key");
  const transports = Array.isArray(rr.transports)
    ? rr.transports.filter((t) => t === "usb" || t === "nfc" || t === "ble" || t === "internal" || t === "hybrid")
    : [];
  return {
    ok: true,
    credentialId: id,
    publicKey: b64url(parsed.credentialPublicKey),
    counter: parsed.signCount,
    alg: imp.alg,
    transports
  };
}

// ---------- ログイン（アサーション）の検証 ----------
//   publicKey … 登録時に保存した COSE 公開鍵（base64url）
//   storedCounter … 保存している署名カウンタ
// 戻り値: { ok: true, counter } | { ok: false, error }
export async function verifyPasskeyAssertion({ response, expectedChallenge, expectedChallengeBytes = null, expectedOrigin, rpId, publicKey, storedCounter = 0 }) {
  const fail = (error) => ({ ok: false, error });
  if (!response || typeof response !== "object" || !response.response || typeof response.response !== "object") return fail("invalid-response");
  if (response.type !== undefined && response.type !== "public-key") return fail("invalid-response");
  const rr = response.response;
  const id = typeof response.id === "string" && response.id ? response.id : (typeof response.rawId === "string" ? response.rawId : "");
  if (!id || id.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(id)) return fail("invalid-response");
  const cd = await readClientData(rr.clientDataJSON);
  if (!cd) return fail("invalid-client-data");
  if (cd.data.type !== "webauthn.get") return fail("invalid-client-data");
  const challengeOk = typeof cd.data.challenge === "string" && (expectedChallengeBytes
    ? (() => { try { return bytesEqual(b64urlDecode(cd.data.challenge), expectedChallengeBytes); } catch (e) { return false; } })()
    : cd.data.challenge === expectedChallenge);
  if (!challengeOk) return fail("invalid-challenge");
  if (cd.data.origin !== expectedOrigin) return fail("invalid-origin");
  if (cd.data.crossOrigin === true) return fail("invalid-origin");

  let authData, signature, cose;
  try {
    authData = b64urlDecode(String(rr.authenticatorData || ""));
    signature = b64urlDecode(String(rr.signature || ""));
    cose = b64urlDecode(String(publicKey || ""));
  } catch (e) {
    return fail("invalid-response");
  }
  if (authData.length > 8192 || signature.length > 1024) return fail("invalid-response");
  const parsed = await parseAuthData(authData, rpId, { requireAttested: false });
  if (!parsed.ok) return fail(parsed.error);

  const imp = await coseToVerifyKey(cose);
  if (!imp) return fail("unsupported-key");
  const cdHash = new Uint8Array(await crypto.subtle.digest("SHA-256", cd.bytes));
  const signed = concatBytes(authData, cdHash);
  let ok = false;
  try {
    if (imp.alg === "ES256") {
      const raw = derToRawEcdsa(signature);
      ok = raw ? await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, imp.key, raw, signed) : false;
    } else {
      ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", imp.key, signature, signed);
    }
  } catch (e) {
    ok = false;
  }
  if (!ok) return fail("invalid-signature");

  const counter = parsed.signCount;
  const prev = Number.isFinite(Number(storedCounter)) ? Number(storedCounter) : 0;
  if (prev > 0 && counter > 0 && counter <= prev) return fail("invalid-counter");
  return { ok: true, counter };
}
