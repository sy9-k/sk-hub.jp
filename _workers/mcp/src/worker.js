// SK Hub MCP（mcp.sk-hub.jp）— SK+ 必須の AI 連携（MCP）Worker。Phase 1
// 設計: work/sk-hub-mcp-design/DESIGN.md（正本）。スキーマ: schema.sql（mcp_* の 3 表だけを既存の sk-hub-data に足す）
//
// ・公開（ログイン不要）
//   GET    /health                    … { ok: true, service: "sk-hub-mcp" }
// ・MCP（Authorization: Bearer skm_… のパーソナルトークン。毎リクエストで SK+ 再判定）
//   POST   /mcp                       … Streamable HTTP・ステートレス。initialize・ping・tools/list・tools/call・server/discover
//                                         Origin ヘッダーがあれば常に 403。GET は 405
// ・本人の設定 API（dual verify = _workers/auth/src/verify.js の verifyAnyToken。Origin は MCP_ALLOWED_ORIGINS の完全一致のみ）
//   POST   /api/me/tokens             … トークン発行（名前・スコープ・期限。SK+ ゲート必須。平文はここで 1 回だけ）→ 201
//   GET    /api/me/tokens             … { gate: { ok, reason }, tokens: [...] }（ハッシュ・平文は返さない）
//   DELETE /api/me/tokens/:id         … 即失効（冪等。他人の id は 404）→ { ok: true }
//   PUT    /api/me/toolbox-key        … Toolbox のデータ鍵を預ける（{ keyId, key }。同期パスフレーズは受け取らない）
//   GET    /api/me/toolbox-key        … { linked, keyId?, updatedAt? }（鍵は返さない）
//   DELETE /api/me/toolbox-key        … 預けをやめる → { ok: true }
// ・Cron（毎日 04:15 UTC）: mcp_audit_logs の期限切れ（365 日）を消す（1 回 400 行まで）
// ・値（トークン・鍵・メール・メモの本文）はログにもレスポンスにも不要に出さない

import { json, withSecurityHeaders, readJson, cleanText, allowedOrigins, corsHeaders, byteLength } from "./http.js";
import { verifyAnyToken, bearer } from "../../auth/src/verify.js";
import { handleMcp } from "./mcp.js";
import { createToken, listTokens, revokeToken, TOKEN_ID_RE, SCOPES, normalizeEmail } from "./tokens.js";
import { loadGate } from "./gate.js";
import { wrapDataKey, isKeyId } from "./toolbox-key.js";
import { b64ToBytes } from "./ids.js";
import { writeAudit, purgeExpiredAuditLogs } from "./audit.js";

function onlyKeys(obj, allowed) {
  return Object.keys(obj).every((k) => allowed.includes(k));
}

// 短い回数制限（RATE_LIMIT バインディングを uid ごとのキーで使う）。超えたら true
async function overLimit(env, key) {
  if (!env || !env.RATE_LIMIT || typeof env.RATE_LIMIT.limit !== "function") return false;
  try {
    const r = await env.RATE_LIMIT.limit({ key });
    return !(r && r.success);
  } catch {
    return false;
  }
}

// ログイン中（dual verify）の確認。{ principal } か { status, error }
async function authenticate(request, env) {
  const token = bearer(request);
  if (!token) return { status: 401, error: "no-token" };
  let principal = null;
  try {
    principal = await verifyAnyToken(env, token);
  } catch {
    principal = null;
  }
  if (!principal) return { status: 401, error: "invalid-token" };
  if (env && env.DB && typeof principal.uid === "string" && principal.uid) {
    try {
      const row = await env.DB.prepare(
        "SELECT 1 AS x FROM hub_identities WHERE status = 'disabled' AND (identity_uid = ? OR account_uid = ?) LIMIT 1"
      ).bind(principal.uid, principal.uid).first();
      if (row) return { status: 403, error: "disabled" };
    } catch { /* 確認できないときは認証自体は止めない */ }
  }
  return { principal };
}

function methodNotAllowed(allow, origin) {
  return json(405, { error: "method" }, { origin, headers: { Allow: allow } });
}

// ---------- /api/me/tokens ----------

async function handleTokensPost({ request, env, origin, principal }) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  if (await overLimit(env, `mcp-token-create:${principal.uid}`)) return json(429, { error: "rate-limited" }, { origin });

  const now = Date.now();
  const gate = await loadGate(env.DB, principal.uid, { now });
  if (!gate.ok) return json(403, { ok: false, error: "forbidden", reason: gate.reason }, { origin });

  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["name", "scopes", "expiresInDays"])) return json(400, { error: "invalid-field" }, { origin });

  const name = cleanText(b.name);
  if (!name || name.length > 40 || byteLength(name) > 40) return json(400, { error: "invalid-name" }, { origin });

  const scopes = b.scopes === undefined ? "read,write" : b.scopes;
  if (!SCOPES.includes(scopes)) return json(400, { error: "invalid-scopes" }, { origin });

  let expiresInDays = null;
  if (b.expiresInDays !== undefined && b.expiresInDays !== null) {
    if (b.expiresInDays !== 30 && b.expiresInDays !== 90) return json(400, { error: "invalid-expires" }, { origin });
    expiresInDays = b.expiresInDays;
  }

  // 確認済みのメールアドレスだけを token 行に持たせる（/mcp にメールのクレームが無いため。応答・ログには出さない）
  let email = principal.emailVerified === true ? normalizeEmail(principal.email) : "";
  if (!email || email.length > 254) email = "";

  const made = await createToken(env.DB, principal.uid, { name, scopes, expiresInDays, email }, now);
  if (made.error === "too-many-tokens") return json(409, { error: "too-many-tokens" }, { origin });
  if (made.error === "rate-limited") return json(429, { error: "rate-limited" }, { origin });

  await writeAudit(env.DB, { uid: principal.uid, tokenId: made.token.id, tool: "token.create", ok: true, now });
  return json(201, {
    id: made.token.id, name: made.token.name, prefix: made.token.prefix, token: made.plain,
    scopes: made.token.scopes, createdAt: made.token.createdAt, expiresAt: made.token.expiresAt
  }, { origin });
}

async function handleTokensGet({ env, origin, principal }) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  const now = Date.now();
  const gate = await loadGate(env.DB, principal.uid, { now });
  const tokens = await listTokens(env.DB, principal.uid);
  return json(200, { gate: { ok: gate.ok, reason: gate.reason }, tokens }, { origin });
}

async function handleTokenDelete({ env, origin, principal, tokenId }) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  if (!TOKEN_ID_RE.test(tokenId)) return json(404, { error: "not-found" }, { origin });
  const now = Date.now();
  const r = await revokeToken(env.DB, principal.uid, tokenId, now);
  if (r.error) return json(404, { error: "not-found" }, { origin });
  if (r.revoked) await writeAudit(env.DB, { uid: principal.uid, tokenId, tool: "token.revoke", ok: true, now });
  return json(200, { ok: true }, { origin });
}

// ---------- /api/me/toolbox-key ----------

async function handleToolboxKeyGet({ env, origin, principal }) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  const row = await env.DB.prepare("SELECT key_id, updated_at FROM mcp_toolbox_keys WHERE uid = ?").bind(principal.uid).first();
  if (!row) return json(200, { linked: false }, { origin });
  return json(200, { linked: true, keyId: row.key_id, updatedAt: row.updated_at }, { origin });
}

async function handleToolboxKeyPut({ request, env, origin, principal }) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  if (await overLimit(env, `mcp-toolbox-key:${principal.uid}`)) return json(429, { error: "rate-limited" }, { origin });

  const parsed = await readJson(request, 2 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;
  if (!onlyKeys(b, ["keyId", "key"])) return json(400, { error: "invalid-field" }, { origin });
  if (!isKeyId(b.keyId)) return json(400, { error: "invalid-key-id" }, { origin });
  if (!b64ToBytes(b.key, { exact: 32 })) return json(400, { error: "invalid-key" }, { origin });

  // アカウントの toolbox_keys.id（いま使っている鍵の id）と一致すること
  const tk = await env.DB.prepare("SELECT id FROM toolbox_keys WHERE uid = ?").bind(principal.uid).first();
  if (!tk) return json(400, { error: "no-toolbox-key" }, { origin });
  if (tk.id !== b.keyId) return json(400, { error: "invalid-key-id" }, { origin });

  const wrapped = await wrapDataKey(env, principal.uid, b.keyId, b.key);
  if (wrapped.error === "not-configured") return json(503, { error: "not-configured" }, { origin });
  if (wrapped.error === "invalid-key") return json(400, { error: "invalid-key" }, { origin });

  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO mcp_toolbox_keys (uid, key_id, wrap_v, wrap_iv, key_wrap, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) " +
    "ON CONFLICT(uid) DO UPDATE SET key_id = excluded.key_id, wrap_v = excluded.wrap_v, wrap_iv = excluded.wrap_iv, key_wrap = excluded.key_wrap, updated_at = excluded.updated_at"
  ).bind(principal.uid, b.keyId, wrapped.wrapV, wrapped.iv, wrapped.wrap, now, now).run();
  await writeAudit(env.DB, { uid: principal.uid, tool: "toolbox_key.put", ok: true, now });
  return json(200, { linked: true, keyId: b.keyId, updatedAt: now }, { origin });
}

async function handleToolboxKeyDelete({ env, origin, principal }) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  const now = Date.now();
  await env.DB.prepare("DELETE FROM mcp_toolbox_keys WHERE uid = ?").bind(principal.uid).run();
  await writeAudit(env.DB, { uid: principal.uid, tool: "toolbox_key.delete", ok: true, now });
  return json(200, { ok: true }, { origin });
}

// ---------- ルーティング ----------

async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const originHeader = request.headers.get("Origin") || "";

  // /mcp: ブラウザ用ではない。Origin ヘッダーがあれば常に 403（handleMcp の中で見る）
  if (path === "/mcp") {
    return handleMcp(request, env, { origin: originHeader });
  }

  if (path === "/" || path === "/health") {
    if (method !== "GET") return methodNotAllowed("GET", "");
    return json(200, { ok: true, service: "sk-hub-mcp" });
  }

  if (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp") {
    // Phase 2（OAuth 2.1）で PRM を返すまで 404（WWW-Authenticate の resource_metadata は先に案内している）
    return json(404, { error: "not-found" });
  }

  const isMePath = path === "/api/me/tokens" || path.startsWith("/api/me/tokens/") || path === "/api/me/toolbox-key";
  if (isMePath) {
    // Origin があるのに許可外なら断る（CORS ヘッダーも付けない）。Origin なし（curl・Worker 間）は CORS なしで通す
    if (originHeader && !allowedOrigins(env).includes(originHeader)) return json(403, { error: "origin" });
    const origin = originHeader;
    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: origin ? corsHeaders(origin) : { Vary: "Origin" } });
    }
    if (!env.DB) return json(503, { error: "not-configured" }, { origin });

    // 経路とメソッド（認証の前に 405 を返す）
    let route = null;
    if (path === "/api/me/tokens") {
      if (!["GET", "POST"].includes(method)) return methodNotAllowed("GET, POST", origin);
      route = { handle: (c) => (method === "GET" ? handleTokensGet(c) : handleTokensPost(c)) };
    } else if (path === "/api/me/toolbox-key") {
      if (!["GET", "PUT", "DELETE"].includes(method)) return methodNotAllowed("GET, PUT, DELETE", origin);
      route = { handle: (c) => (method === "GET" ? handleToolboxKeyGet(c) : method === "PUT" ? handleToolboxKeyPut(c) : handleToolboxKeyDelete(c)) };
    } else {
      const m = /^\/api\/me\/tokens\/([^/]+)$/.exec(path);
      if (m) {
        if (method !== "DELETE") return methodNotAllowed("DELETE", origin);
        let tokenId = "";
        try { tokenId = decodeURIComponent(m[1]); } catch { tokenId = ""; }
        route = { handle: (c) => handleTokenDelete({ ...c, tokenId }) };
      }
    }
    if (!route) return json(404, { error: "not-found" }, { origin });

    const auth = await authenticate(request, env);
    if (auth.error) return json(auth.status, { error: auth.error }, { origin });
    return route.handle({ request, env, origin, principal: auth.principal });
  }

  return json(404, { error: "not-found" });
}

export default {
  async fetch(request, env) {
    try {
      // セキュリティヘッダーは、どの応答にも付ける（CORS は各応答で）
      return withSecurityHeaders(await handle(request, env || {}));
    } catch (e) {
      console.error("mcp-failed", String((e && e.message) || e).slice(0, 80));
      return withSecurityHeaders(json(500, { error: "server" }));
    }
  },

  // Cron Triggers（毎日 04:15 UTC）: 期限切れの監査ログを消す（1 回 400 行まで。消えた行数だけログに残す）
  async scheduled(event, env) {
    try {
      const removed = await purgeExpiredAuditLogs(env && env.DB, Date.now());
      console.log("mcp-audit-purge", JSON.stringify({ removed }));
    } catch (e) {
      console.error("mcp-audit-purge-failed", String((e && e.message) || e).slice(0, 80));
    }
  }
};
