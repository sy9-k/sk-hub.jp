// SK Hub Auth（auth.sk-hub.jp）— パスキー（WebAuthn）の登録・ログイン（Phase 6 PR 6-12-D）
//
// 旧 sk-api（api.sk-hub.jp の /passkey/*）の置き換え。旧実装は Firebase のカスタムトークンを返していたが、
// 新 Auth では同じ場所で新しいセッション（アクセストークン＋リフレッシュ Cookie）を発行する。
//
//   POST /passkey/register/options … ログイン中の人（Bearer アクセストークン）に、この端末のパスキーを足す準備（{ ticket, options }）
//   POST /passkey/register/verify  … ブラウザが作った登録（attestation）を検証して auth_passkeys に 1 行足す
//   POST /passkey/login/options    … パスキーでログインする準備（{ ticket, options }。discoverable credential）
//   POST /passkey/login/verify     … アサーションを検証し、そのパスキーの uid でセッションを発行（200 + refresh Cookie）
//
// ・rpID は既定で "sk-hub.jp"。旧 sk-api の登録も rp_id = "sk-hub.jp" なので、移した公開鍵はそのまま使える（RP ID は変えない）
// ・許可する Origin は既定で https://sk-hub.jp と https://account.sk-hub.jp（旧 sk-api の SITE_ORIGINS と同じ）。
//   env.PASSKEY_ORIGINS（カンマ区切り）で差し替えられる
// ・チャレンジは D1 の auth_passkey_challenges に 5 分だけ置き、使うときに 1 回で消す（DELETE ... RETURNING）
// ・公開鍵は COSE 形式のまま base64url で保存する（旧 sk-api の passkeys.public_key と同じ形式。移行時にそのまま入る）
// ・credential ID・公開鍵・生の認証データはログにもレスポンスにも出さない

import { json, readJson } from "./http.js";
import { randomToken } from "./sessions.js";
import { b64url, b64urlDecode } from "./jwt.js";
import { isValidUid, isNewAuthAccountUid, LOGIN_PROVIDERS } from "./claims.js";
import { lookupAccountStatusByUid } from "./account-status.js";
import { authenticate, REAUTH_WINDOW_SECONDS, passkeyPidOf } from "./account-api.js";
import { verifyPasskeyRegistration, verifyPasskeyAssertion } from "./webauthn.js";
import { issueSessionResponse } from "./session-issue.js";

export const PASSKEY_RP_NAME = "SK Hub Systems";
export const PASSKEY_MAX = 10;          // 1 アカウント・1 rp_id あたりの上限（旧 sk-api と同じ）
export const PASSKEY_CHALLENGE_TTL = 300; // 秒（旧 sk-api の CHALLENGE_TTL_S と同じ）
export const PASSKEY_TIMEOUT_MS = 60000;
export const PASSKEY_NAME_MAX = 40;
const DEFAULT_PASSKEY_ORIGINS = ["https://sk-hub.jp", "https://account.sk-hub.jp"];

// ---------- 設定（公開してよい値だけ） ----------
export function passkeyRpId(env) {
  const v = env && typeof env.PASSKEY_RP_ID === "string" ? env.PASSKEY_RP_ID.trim() : "";
  return /^[A-Za-z0-9.-]{1,253}$/.test(v) ? v : "sk-hub.jp";
}

export function passkeyOrigins(env) {
  const raw = env && typeof env.PASSKEY_ORIGINS === "string" ? env.PASSKEY_ORIGINS.trim() : "";
  const list = raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : DEFAULT_PASSKEY_ORIGINS;
  return list;
}

// リクエストの Origin から relying party（origin と rpID）を決める。許可外・Origin なしは null
//   localhost（開発）は rpID を "localhost" にする（旧 sk-api の relyingParty と同じ）
export function passkeyRelyingParty(request, env) {
  const origin = request.headers.get("Origin") || "";
  if (!passkeyOrigins(env).includes(origin)) return null;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return { origin, rpId: "localhost" };
  return { origin, rpId: passkeyRpId(env) };
}

// ---------- D1（auth_passkeys・auth_passkey_challenges） ----------
export async function listPasskeys(env, uid, rpId) {
  const res = await env.DB.prepare(
    "SELECT id, transports FROM auth_passkeys WHERE uid = ? AND rp_id = ? ORDER BY created_at ASC"
  ).bind(uid, rpId).all();
  return (res && Array.isArray(res.results)) ? res.results : [];
}

export async function countPasskeys(env, uid) {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM auth_passkeys WHERE uid = ?").bind(uid).first();
  return Number((row && row.n) || 0);
}

export async function findPasskey(env, id, rpId) {
  const row = await env.DB.prepare(
    "SELECT id, uid, rp_id, public_key, counter, transports, name, created_at, used_at FROM auth_passkeys WHERE id = ? AND rp_id = ? LIMIT 1"
  ).bind(id, rpId).first();
  return row || null;
}

async function saveChallenge(env, { kind, challenge, rpId, origin, uid, now }) {
  const ticket = randomToken(16);
  // 期限切れの掃除（失敗しても保存は続ける）
  try {
    await env.DB.prepare("DELETE FROM auth_passkey_challenges WHERE expires_at < ?").bind(now).run();
  } catch (e) { /* 掃除だけの失敗は無視 */ }
  await env.DB.prepare(
    "INSERT INTO auth_passkey_challenges (ticket, kind, challenge, rp_id, origin, uid, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(ticket, kind, challenge, rpId, origin, uid || "", now, now + PASSKEY_CHALLENGE_TTL).run();
  return ticket;
}

async function takeChallenge(env, ticket, kind, now) {
  if (typeof ticket !== "string" || !ticket || ticket.length > 128) return null;
  let row = null;
  try {
    row = await env.DB.prepare("DELETE FROM auth_passkey_challenges WHERE ticket = ? RETURNING *").bind(ticket).first();
  } catch (e) {
    return null;
  }
  if (!row || row.kind !== kind) return null;
  if (!(Number(row.expires_at) > now)) return null;
  return row;
}

// 無効化（disabled）されたアカウントにはセッションを出さない（OAuth callback と同じ扱い）
//   Phase 6 PR 6-15: Firebase の accounts:lookup ではなく hub-data の hub_identities.status を見る
//   新 Auth だけで作った SK Hub Account（hubid_ / sk_ の uid）は確認を飛ばす
async function accountActive(env, uid) {
  if (isNewAuthAccountUid(uid)) return { ok: true };
  const status = await lookupAccountStatusByUid(env, uid);
  if (!status.ok) {
    if (status.error === "not-configured") return { ok: false, status: 503, error: "not-configured" };
    if (status.error === "invalid-token") return { ok: false, status: 403, error: "disabled" };
    return { ok: false, status: 502, error: "upstream" };
  }
  if (status.disabled) return { ok: false, status: 403, error: "disabled" };
  return { ok: true };
}

// ---------- POST /passkey/register/options ----------
export async function handlePasskeyRegisterOptions(request, env, origin) {
  const auth = await authenticate(request, env, origin);
  if (auth.response) return auth.response;
  const rp = passkeyRelyingParty(request, env);
  if (!rp) return json(403, { error: "origin" }, origin);
  const now = Math.floor(Date.now() / 1000);

  let existing;
  try {
    existing = await listPasskeys(env, auth.principal.uid, rp.rpId);
  } catch (e) {
    return json(503, { error: "not-configured" }, origin);
  }
  if (existing.length >= PASSKEY_MAX) return json(409, { error: "too-many" }, origin);

  const body = await readJson(request);
  const label = String((body && body.userName) || "").trim().slice(0, 64) || PASSKEY_RP_NAME;
  const displayName = String((body && body.displayName) || "").trim().slice(0, 64) || label;

  const challenge = randomToken(32);
  const options = {
    rp: { name: PASSKEY_RP_NAME, id: rp.rpId },
    user: { id: b64url(new TextEncoder().encode(auth.principal.uid)), name: label, displayName },
    challenge,
    pubKeyCredParams: [
      { alg: -7, type: "public-key" },   // ES256
      { alg: -257, type: "public-key" }  // RS256
    ],
    timeout: PASSKEY_TIMEOUT_MS,
    attestation: "none",
    excludeCredentials: existing.map((r) => ({
      id: r.id,
      type: "public-key",
      ...(r.transports ? { transports: String(r.transports).split(",").filter(Boolean) } : {})
    })),
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" }
  };
  let ticket;
  try {
    ticket = await saveChallenge(env, { kind: "register", challenge, rpId: rp.rpId, origin: rp.origin, uid: auth.principal.uid, now });
  } catch (e) {
    return json(503, { error: "not-configured" }, origin);
  }
  return json(200, { ticket, options }, origin);
}

// ---------- POST /passkey/register/verify ----------
export async function handlePasskeyRegisterVerify(request, env, origin) {
  const auth = await authenticate(request, env, origin);
  if (auth.response) return auth.response;
  const rp = passkeyRelyingParty(request, env);
  if (!rp) return json(403, { error: "origin" }, origin);
  const now = Math.floor(Date.now() / 1000);
  const body = await readJson(request);
  const ch = await takeChallenge(env, body && body.ticket, "register", now);
  if (!ch) return json(400, { error: "expired" }, origin);
  if (ch.uid !== auth.principal.uid || ch.origin !== rp.origin || ch.rp_id !== rp.rpId) return json(400, { error: "expired" }, origin);

  let challengeBytes = null;
  try { challengeBytes = b64urlDecode(String(ch.challenge || "")); } catch (e) { challengeBytes = null; }
  if (!challengeBytes || challengeBytes.length !== 32) return json(400, { error: "expired" }, origin);
  const v = await verifyPasskeyRegistration({
    response: body && body.response,
    expectedChallengeBytes: challengeBytes,
    expectedOrigin: rp.origin,
    rpId: rp.rpId
  });
  if (!v.ok) return json(400, { error: v.error }, origin);
  const name = String((body && body.name) || "").trim().slice(0, PASSKEY_NAME_MAX);
  try {
    await env.DB.prepare(
      "INSERT INTO auth_passkeys (id, uid, rp_id, public_key, counter, transports, name, created_at, used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(v.credentialId, auth.principal.uid, rp.rpId, v.publicKey, v.counter, v.transports.join(","), name, now, now).run();
  } catch (e) {
    return json(409, { error: "in-use" }, origin);
  }
  return json(200, { ok: true }, origin);
}

// ---------- POST /passkey/login/options ----------
export async function handlePasskeyLoginOptions(request, env, origin) {
  const rp = passkeyRelyingParty(request, env);
  if (!rp) return json(403, { error: "origin" }, origin);
  if (!env.DB) return json(503, { error: "not-configured" }, origin);
  const now = Math.floor(Date.now() / 1000);
  const challenge = randomToken(32);
  const options = {
    rpId: rp.rpId,
    challenge,
    timeout: PASSKEY_TIMEOUT_MS,
    userVerification: "preferred",
    allowCredentials: []
  };
  let ticket;
  try {
    ticket = await saveChallenge(env, { kind: "login", challenge, rpId: rp.rpId, origin: rp.origin, uid: "", now });
  } catch (e) {
    return json(503, { error: "not-configured" }, origin);
  }
  return json(200, { ticket, options }, origin);
}

// ---------- DELETE /passkey/:pid ----------
// 登録したパスキーを 1 つ外す（pid は GET /auth/methods の passkeys[].id = credential ID の SHA-256 の先頭 16 桁）。
//   ・ログイン中の人（Bearer）だけ。ほかの人のパスキーは 404 not-found（あることを漏らさない）
//   ・最近の再認証（auth_time から 4 分以内）が要る（403 reauth-required）
//   ・最後の 1 つのログイン方法（ほかにパスキー・パスワード・OAuth の連携が無い）は外せない（409 last-method）
export async function handlePasskeyDelete(request, env, origin, pid) {
  const auth = await authenticate(request, env, origin);
  if (auth.response) return auth.response;
  const { principal, session, now } = auth;
  if (!env.DB) return json(503, { error: "not-configured" }, origin);
  const authTime = Number(session.auth_time);
  if (!(Number.isFinite(authTime) && now - authTime <= REAUTH_WINDOW_SECONDS)) return json(403, { error: "reauth-required" }, origin);
  if (typeof pid !== "string" || !/^[0-9a-f]{16}$/.test(pid)) return json(404, { error: "not-found" }, origin);

  let rows;
  try {
    const res = await env.DB.prepare(
      "SELECT id, name, transports, created_at, used_at FROM auth_passkeys WHERE uid = ? ORDER BY created_at ASC"
    ).bind(principal.uid).all();
    rows = (res && Array.isArray(res.results)) ? res.results : [];
  } catch (e) {
    return json(503, { error: "not-configured" }, origin);
  }
  let target = null;
  for (const r of rows) {
    if ((await passkeyPidOf(r.id)) === pid) { target = r; break; }
  }
  if (!target) return json(404, { error: "not-found" }, origin);

  // ほかにログイン手段が残るか（パスキー・パスワード・OAuth の連携のどれか 1 つ以上）。数えられないときは外さない
  let credN = 0, identN = 0;
  try {
    const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM auth_credentials WHERE uid = ?").bind(principal.uid).first();
    credN = Number((c && c.n) || 0);
    const i = await env.DB.prepare("SELECT COUNT(*) AS n FROM auth_identities WHERE account_uid = ?").bind(principal.uid).first();
    identN = Number((i && i.n) || 0);
  } catch (e) {
    return json(503, { error: "not-configured" }, origin);
  }
  if (rows.length - 1 + credN + identN <= 0) return json(409, { error: "last-method" }, origin);

  try {
    await env.DB.prepare("DELETE FROM auth_passkeys WHERE id = ? AND uid = ?").bind(target.id, principal.uid).run();
  } catch (e) {
    return json(503, { error: "not-configured" }, origin);
  }
  return json(200, { ok: true, id: pid }, origin);
}

// ---------- POST /passkey/login/verify ----------
export async function handlePasskeyLoginVerify(request, env, origin) {
  const rp = passkeyRelyingParty(request, env);
  if (!rp) return json(403, { error: "origin" }, origin);
  if (!env.DB) return json(503, { error: "not-configured" }, origin);
  const now = Math.floor(Date.now() / 1000);
  const body = await readJson(request);
  const ch = await takeChallenge(env, body && body.ticket, "login", now);
  if (!ch) return json(400, { error: "expired" }, origin);
  if (ch.origin !== rp.origin || ch.rp_id !== rp.rpId) return json(400, { error: "expired" }, origin);

  const response = body && body.response;
  const id = response && typeof response.id === "string" ? response.id : "";
  if (!id || id.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(id)) return json(400, { error: "invalid-response" }, origin);
  const pk = await findPasskey(env, id, rp.rpId);
  if (!pk) return json(404, { error: "unknown-passkey" }, origin);
  if (body && typeof body.expectUid === "string" && body.expectUid && body.expectUid !== pk.uid) {
    return json(409, { error: "mismatch" }, origin);
  }

  let challengeBytes = null;
  try { challengeBytes = b64urlDecode(String(ch.challenge || "")); } catch (e) { challengeBytes = null; }
  if (!challengeBytes || challengeBytes.length !== 32) return json(400, { error: "expired" }, origin);
  const v = await verifyPasskeyAssertion({
    response,
    expectedChallengeBytes: challengeBytes,
    expectedOrigin: rp.origin,
    rpId: rp.rpId,
    publicKey: pk.public_key,
    storedCounter: Number(pk.counter) || 0
  });
  if (!v.ok) return json(401, { error: v.error === "invalid-signature" ? "invalid-signature" : v.error }, origin);

  const uid = typeof pk.uid === "string" ? pk.uid : "";
  if (!isValidUid(uid)) return json(403, { error: "not-linked", reason: "unlinked" }, origin);
  const active = await accountActive(env, uid);
  if (!active.ok) return json(active.status, active.error === "not-linked" ? { error: "not-linked", reason: "unlinked" } : { error: active.error }, origin);

  try {
    await env.DB.prepare("UPDATE auth_passkeys SET counter = ?, used_at = ? WHERE id = ?").bind(v.counter, now, pk.id).run();
  } catch (e) {
    // カウンタの更新に失敗してもログインは続ける（次のログインで同じカウンタが来ても prev=0 なら通る）
  }
  return issueSessionResponse(env, origin, {
    uid, email: "", emailVerified: false,
    provider: LOGIN_PROVIDERS.PASSKEY, authTime: now
  });
}
