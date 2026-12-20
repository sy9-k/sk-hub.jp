// SK 系列アダプタ（Cloudflare Worker）— Artichoke Account 系列アダプタ契約のローカル実装
// 契約: work/artichoke-sk-connect/artichoke-account/docs/SK_SERIES_SPEC.md
// 設計: work/artichoke-sk-connect/PLAN.md
//
// - 正キーは SK Hub Account の sk_uid。Artichoke の user_id = `sk_` + lowercase(sk_uid)
// - 必須4本: /v1/artichoke/verify・store-token-hash・data・revoke
// - 任意: GET /health・/v1/artichoke/health、POST /v1/artichoke/migrate（no-op）
// - /v1/artichoke/register は実装しない（404。アカウント作成は SK 側の Firebase で行う）
// - 秘密値はログ・応答・例外メッセージに出さない
import { HttpError, errorResponse, json } from "./http.js";
import { SERIES_ID, verifyArtichokeRequest } from "./hmac.js";
import { handleVerify } from "./handlers/verify.js";
import { handleStoreTokenHash } from "./handlers/store-token-hash.js";
import { handleData } from "./handlers/data.js";
import { handleRevoke } from "./handlers/revoke.js";
import { handleMigrate } from "./handlers/migrate.js";
import { handleHealth } from "./handlers/health.js";

const MAX_BODY_CHARS = 400000;

// createWorker({ verifyModes }) で verify の mode 検証を外から差し替えられる（ブートストラップ方式の差し替え口）
export function createWorker(options = {}) {
  return {
    fetch(request, env, ctx) {
      return handleRequest(request, env, ctx, options);
    },
  };
}

export default createWorker();

async function handleRequest(request, env, _ctx, options = {}) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();
  try {
    if (method === "OPTIONS") return new Response(null, { status: 204 });

    if (method === "GET" && (path === "/health" || path === "/v1/artichoke/health")) {
      return handleHealth(request, env, path);
    }

    // 任意エンドポイントだが SK では実装しない（404）
    if (path === "/v1/artichoke/register") {
      throw new HttpError(404, "not_found", "Endpoint not found.");
    }

    if (path.startsWith("/v1/artichoke/")) {
      if (method !== "POST") throw new HttpError(405, "method_not_allowed", "POST is required.");
      if (!env.DB) throw new HttpError(500, "db_missing", "D1 binding DB is missing.");
      const bodyText = await request.text();
      if (bodyText.length > MAX_BODY_CHARS) throw new HttpError(413, "request_too_large", "Request body is too large.");
      await verifyArtichokeRequest(request, env, url, bodyText);
      let body;
      try {
        body = bodyText ? JSON.parse(bodyText) : {};
      } catch {
        throw new HttpError(400, "invalid_json", "Invalid JSON.");
      }
      if (path === "/v1/artichoke/verify") return await handleVerify(env, body, { modes: options.verifyModes });
      if (path === "/v1/artichoke/store-token-hash") return await handleStoreTokenHash(env, body);
      if (path === "/v1/artichoke/data") return await handleData(env, body);
      if (path === "/v1/artichoke/revoke") return await handleRevoke(env, body);
      if (path === "/v1/artichoke/migrate") return await handleMigrate(env, body);
      throw new HttpError(404, "not_found", "Endpoint not found.");
    }

    throw new HttpError(404, "not_found", "Endpoint not found.");
  } catch (error) {
    if (error instanceof HttpError) return errorResponse(error);
    // 秘密値やリクエスト本文をログに出さないよう、メッセージ先頭 80 文字だけにする
    const message = error instanceof Error ? String(error.message || "error").slice(0, 80) : "unknown";
    console.error("[sk-artichoke] request_failed", message);
    return json({ ok: false, error: { code: "internal_error", message: "Internal server error." } }, 500);
  }
}
