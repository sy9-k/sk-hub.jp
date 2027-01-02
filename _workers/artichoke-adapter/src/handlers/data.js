// POST /v1/artichoke/data
// ① token_id + user_id で artichoke_tokens を検索 → revoked / active 以外 / 期限切れ / ハッシュ不一致を検証
// ② /v1/storage/* は SK 所有 ID（shadow_accounts に存在）だけ許可（storage-guard.js）
// ③ artichoke_request_dedup で request_id の重複排除（同じ request_id の再送は最小メタだけ返す）
// ④ 論理パス実行（/v1/storage/list|get|put|delete、/v1/migrate は no-op、/v1/sk/firebase-token は Cookie SSO ブリッジ）
// 成功は HTTP 200 のエンベロープ { ok:true, request_id, status, data:{…} }。
// 認証・トークン・ガードのエラーだけ HTTP 4xx のエラーエンベロープ。
import { HttpError, json, normalizeId } from "../http.js";
import { b64url, fromB64url, randomBytes, sha256Bytes, sha256Hex, timingSafeEqual } from "../hmac.js";
import { beginRequest, completeRequest, abortRequest } from "../dedup.js";
import { assertSkOwned, guardStorageRequest } from "../storage-guard.js";
import { signCustomToken } from "../firebase.js";

const enc = new TextEncoder();
const dec = new TextDecoder();
const MAX_VALUE_CHARS = 100000;

// /v1/migrate（data 内の論理パス）の no-op 応答。SK に旧データは無い。
const MIGRATE_NOOP = Object.freeze({
  ok: true,
  migrated: false,
  empty: true,
  noop: true,
  domains_count: 0,
  domains: {},
  skipped_legacy_keys: [],
  failed_keys: [],
  new_storage: { copied_paths: [] },
});

export async function handleData(env, body) {
  const id = normalizeId(body.id);
  const tokenId = typeof body.token_id === "string" ? body.token_id : "";
  const rawToken = typeof body.token === "string" ? body.token : "";
  const requestId = typeof body.request_id === "string" ? body.request_id : "";
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(requestId)) throw new HttpError(400, "invalid_request_id", "Invalid request_id.");
  if (!tokenId || !rawToken) throw new HttpError(400, "invalid_token_payload", "token_id and token are required.");

  const rec = await env.DB.prepare("SELECT * FROM artichoke_tokens WHERE token_id = ? AND user_id = ? LIMIT 1").bind(tokenId, id).first();
  if (!rec) throw new HttpError(401, "token_invalid", "Token is unknown.");
  if (rec.status === "revoked") throw new HttpError(401, "token_revoked", "Token has been revoked.");
  if (rec.status !== "active") throw new HttpError(401, "token_invalid", "Token is not active.");
  const now = Date.now();
  if (Number(rec.expires_at) <= now) {
    await env.DB.prepare("UPDATE artichoke_tokens SET status='expired' WHERE token_id = ? AND status = 'active'").bind(tokenId).run();
    throw new HttpError(401, "token_expired", "Token has expired.");
  }
  if (!timingSafeEqual(await sha256Hex(rawToken), rec.token_hash)) {
    throw new HttpError(401, "token_invalid", "Token hash mismatch.");
  }

  const request = body.request && typeof body.request === "object" ? body.request : {};
  const requestPath = typeof request.path === "string" ? request.path : "";

  // 他系列ユーザーが series_id:"sk" で SK の D1 をストレージとして使えないようにするガード
  await guardStorageRequest(env, id, requestPath);

  const begun = await beginRequest(env, { requestId, userId: id, tokenId, now });
  if (begun.kind === "replay") {
    return json({ ok: begun.meta.ok === true, request_id: requestId, dedup: true, replayed: true, status: begun.meta.status }, 200);
  }
  try {
    const result = await executeRequest(env, id, request);
    await completeRequest(env, requestId, { status: result.status, ok: true });
    return json({ ok: true, request_id: requestId, status: result.status, data: result.body }, 200);
  } catch (error) {
    await abortRequest(env, requestId);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// ストレージ（値のみ AES-256-GCM、AAD に user_id と path を束縛）
// ---------------------------------------------------------------------------

async function storageKeyBytes(env) {
  if (typeof env.STORAGE_MASTER_KEY !== "string" || env.STORAGE_MASTER_KEY.length < 32) {
    throw new HttpError(500, "storage_key_missing", "STORAGE_MASTER_KEY is not configured.");
  }
  try {
    const b = fromB64url(env.STORAGE_MASTER_KEY);
    if (b.length === 32) return b;
  } catch {
    // base64url でなければ文字列から SHA-256 で導く
  }
  return sha256Bytes(env.STORAGE_MASTER_KEY);
}

function storageAad(userId, path) {
  return enc.encode(`artichoke-storage\0${userId}\0${path}`);
}

async function putStorage(env, userId, path, value) {
  const key = await crypto.subtle.importKey("raw", await storageKeyBytes(env), { name: "AES-GCM" }, false, ["encrypt"]);
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: storageAad(userId, path), tagLength: 128 },
    key,
    enc.encode(value)
  ));
  const packed = new Uint8Array(12 + ct.length);
  packed.set(iv, 0);
  packed.set(ct, 12);
  const ciphertext = "v1." + b64url(packed);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO artichoke_storage (user_id, path, value_ciphertext, value_chars, created_at, updated_at) VALUES (?,?,?,?,?,?) " +
    "ON CONFLICT(user_id, path) DO UPDATE SET value_ciphertext=excluded.value_ciphertext, value_chars=excluded.value_chars, updated_at=excluded.updated_at"
  ).bind(userId, path, ciphertext, value.length, now, now).run();
  return now;
}

async function getStorage(env, userId, path) {
  const row = await env.DB.prepare("SELECT * FROM artichoke_storage WHERE user_id = ? AND path = ? LIMIT 1").bind(userId, path).first();
  if (!row) return null;
  const packed = fromB64url(String(row.value_ciphertext).replace(/^v1\./, ""));
  const key = await crypto.subtle.importKey("raw", await storageKeyBytes(env), { name: "AES-GCM" }, false, ["decrypt"]);
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: packed.subarray(0, 12), additionalData: storageAad(userId, path), tagLength: 128 },
      key,
      packed.subarray(12)
    );
    return { ...row, value: dec.decode(pt) };
  } catch {
    throw new HttpError(500, "stored_value_decrypt_failed", "Stored value could not be decrypted.");
  }
}

function validatePath(p) {
  if (typeof p !== "string" || p.length < 1 || p.length > 500 || !/^[A-Za-z0-9._~\-/:]+$/.test(p) || p.includes("..")) {
    throw new HttpError(400, "invalid_path", "Invalid path.");
  }
  return p;
}

// ---------------------------------------------------------------------------
// 論理パスの実行（戻り値 { status, body }。HTTP 自体は 200 エンベロープで返す）
// ---------------------------------------------------------------------------

async function executeRequest(env, userId, request) {
  const method = String(request?.method || "GET").toUpperCase();
  const path = String(request?.path || "");
  const reqBody = request?.body && typeof request.body === "object" ? request.body : {};
  const query = request?.query && typeof request.query === "object" ? request.query : {};

  if (path === "/v1/storage/list") {
    const prefix = typeof reqBody.prefix === "string" ? reqBody.prefix : (typeof query.prefix === "string" ? query.prefix : "");
    if (prefix.length > 500) return { status: 400, body: { ok: false, error: { code: "invalid_path", message: "prefix is too long." } } };
    const likePrefix = prefix.replace(/[\\%_]/g, (m) => "\\" + m) + "%";
    const rows = await env.DB.prepare(
      "SELECT path, value_chars, created_at, updated_at FROM artichoke_storage WHERE user_id = ? AND path LIKE ? ESCAPE '\\' ORDER BY path LIMIT 1000"
    ).bind(userId, likePrefix).all();
    return { status: 200, body: { ok: true, prefix, items: rows.results || [] } };
  }
  if (path === "/v1/storage/get") {
    const p = validatePath(typeof reqBody.path === "string" ? reqBody.path : query.path);
    const row = await getStorage(env, userId, p);
    if (!row) return { status: 404, body: { ok: false, error: { code: "not_found", message: "Path not found." } } };
    return { status: 200, body: { ok: true, path: row.path, value: row.value, value_chars: row.value_chars, created_at: row.created_at, updated_at: row.updated_at } };
  }
  if (path === "/v1/storage/put") {
    if (method !== "PUT" && method !== "POST") return { status: 405, body: { ok: false, error: { code: "method_not_allowed", message: "Use PUT." } } };
    const p = validatePath(reqBody.path);
    if (reqBody.value === undefined) return { status: 400, body: { ok: false, error: { code: "value_required", message: "value is required." } } };
    const value = typeof reqBody.value === "string" ? reqBody.value : JSON.stringify(reqBody.value);
    if (value.length > MAX_VALUE_CHARS) {
      return { status: 413, body: { ok: false, error: { code: "value_too_large", message: "value too large." } } };
    }
    const updatedAt = await putStorage(env, userId, p, value);
    return { status: 200, body: { ok: true, path: p, stored: true, updated_at: updatedAt } };
  }
  if (path === "/v1/storage/delete") {
    const p = validatePath(typeof reqBody.path === "string" ? reqBody.path : query.path);
    const res = await env.DB.prepare("DELETE FROM artichoke_storage WHERE user_id = ? AND path = ?").bind(userId, p).run();
    return { status: 200, body: { ok: true, path: p, deleted: Number(res?.meta?.changes || 0) > 0 } };
  }
  // SK に旧 0F8 暗号化データは無い。何も読まず・書かず・消さず、no-op を返すだけ。
  if (path === "/v1/migrate") return { status: 200, body: { ...MIGRATE_NOOP } };
  // Cookie SSO ブリッジ（Artichoke の Cookie でログイン済みのブラウザを SK の Firebase セッションにする）:
  // SK 所有の shadow に限り、account_uid（sk_uid）の Firebase カスタムトークンを 1 時間だけ発行して返す。
  // claims に google: true は載せない（招待制プロダクトは Google ログイン限定のまま）。トークンは保存・ログ出力しない。
  // ※ Phase 6 PR 6-17-A では残置（PR-A2 / 6-17-B で新 Auth のセッション発行に置き換える）。signCustomToken は firebase.js の残置部分。
  if (path === "/v1/sk/firebase-token") {
    if (method !== "POST") return { status: 405, body: { ok: false, error: { code: "method_not_allowed", message: "Use POST." } } };
    const account = await assertSkOwned(env, userId);
    const email = typeof account.email === "string" ? account.email : "";
    const claims = { sso: true, artichoke: true, ...(email ? { email, email_verified: true } : {}) };
    const token = await signCustomToken(env, account.account_uid, claims);
    return { status: 200, body: { ok: true, firebase_token: token } };
  }
  return { status: 404, body: { ok: false, error: { code: "unsupported_request", message: "Unsupported request path." } } };
}
