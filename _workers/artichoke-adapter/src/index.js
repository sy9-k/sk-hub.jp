// SK 系列アダプタ（Cloudflare Worker）
// 契約: work/artichoke-sk-connect/artichoke-account/docs/SK_SERIES_SPEC.md
// 設計: work/artichoke-sk-connect/PLAN.md
//
// - 正キーは SK Hub Account の sk_uid。Artichoke の user_id = `sk_` + lowercase(sk_uid)
// - 必須4本: /v1/artichoke/verify・store-token-hash・data・revoke
// - 任意: GET /health・/v1/artichoke/health、POST /v1/artichoke/migrate（no-op）、POST /v1/artichoke/register（裏アカウント作成）
// - 管理画面用（HMAC 必須）: /v1/artichoke/account/{profile,usage,password,logout-all,delete}（handlers/account.js）
// - ブラウザ公開口: POST /v1/shadow/from-firebase（新 Auth の ES256 アクセストークン → shadow_id）、POST /v1/shadow/sso-grant（Cookie SSO 用の短寿命 grant）
// - /v1/artichoke/register: shadow_accounts に裏アカウントを作り、完全ランダムなパスワードを PBKDF2 でハッシュ保存する
//   （表の認証は新 Auth（sk-hub-auth）の ES256 アクセストークン。手順は handlers/register.js の冒頭コメント）
// - Phase 6 PR 6-17-A: Firebase の照合（signInWithPassword）・Admin REST・RS256 ID トークン検証は撤廃。
//   パスワード照合・変更・全端末ログアウトは新 Auth の内部 API（env.AUTH → sk-hub-auth。X-Internal-Key = INTERNAL_KEY）に委ねる
// - CORS: ALLOWED_ORIGINS と完全一致する Origin だけ反射（credentials 付き）。それ以外の Origin は 403
// - 秘密値はログ・応答・例外メッセージに出さない
import { HttpError, SECURITY_HEADERS, errorResponse, json, allowedOrigins, corsHeaders, withHeaders } from "./http.js";
import { verifyArtichokeRequest } from "./hmac.js";
import { handleVerify } from "./handlers/verify.js";
import { handleStoreTokenHash } from "./handlers/store-token-hash.js";
import { handleData } from "./handlers/data.js";
import { handleRevoke } from "./handlers/revoke.js";
import { handleMigrate } from "./handlers/migrate.js";
import { handleHealth } from "./handlers/health.js";
import { handleShadowFromFirebase } from "./handlers/shadow.js";
import { handleRegister } from "./handlers/register.js";
import { handleShadowSsoGrant } from "./handlers/sso-grant.js";
import {
  handleAccountProfile, handleAccountUsage, handleAccountPassword, handleAccountLogoutAll, handleAccountDelete
} from "./handlers/account.js";

const MAX_BODY_CHARS = 400000;

// createWorker({ verifyModes }) で verify の mode 検証を外から差し替えられる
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
  const origin = request.headers.get("Origin") || "";

  // CORS: 完全一致の許可 Origin だけ反射（credentials 付き）。許可外の Origin は 403。
  if (origin && !allowedOrigins(env).includes(origin)) {
    return errorResponse(new HttpError(403, "origin_not_allowed", "Origin is not allowed."));
  }
  const cors = origin ? corsHeaders(origin) : null;

  let response;
  try {
    response = await dispatch();
  } catch (error) {
    if (error instanceof HttpError) {
      response = errorResponse(error);
    } else {
      // 秘密値やリクエスト本文をログに出さないよう、メッセージ先頭 80 文字だけにする
      const message = error instanceof Error ? String(error.message || "error").slice(0, 80) : "unknown";
      console.error("[sk-artichoke] request_failed", message);
      response = json({ ok: false, error: { code: "internal_error", message: "Internal server error." } }, 500);
    }
  }
  return cors ? withHeaders(response, cors) : response;

  async function dispatch() {
    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { Vary: "Origin", ...SECURITY_HEADERS } });
    }

    if (method === "GET" && (path === "/health" || path === "/v1/artichoke/health")) {
      return handleHealth(request, env, path);
    }

    // IP ごとの回数制限（ratelimits バインディングがあれば。_workers/sso・hub-id と同じ書き方）
    if (env.RATE_LIMIT && method === "POST") {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const { success } = await env.RATE_LIMIT.limit({ key: ip });
      if (!success) throw new HttpError(429, "rate_limited", "Too many requests.");
    }

    // ブラウザ公開口
    if (path === "/v1/shadow/from-firebase") {
      if (method !== "POST") throw new HttpError(405, "method_not_allowed", "POST is required.");
      if (!env.DB) throw new HttpError(500, "db_missing", "D1 binding DB is missing.");
      return await handleShadowFromFirebase(request, env);
    }
    if (path === "/v1/shadow/sso-grant") {
      if (method !== "POST") throw new HttpError(405, "method_not_allowed", "POST is required.");
      if (!env.DB) throw new HttpError(500, "db_missing", "D1 binding DB is missing.");
      return await handleShadowSsoGrant(request, env);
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
      if (path === "/v1/artichoke/register") return await handleRegister(env, body);
      if (path === "/v1/artichoke/verify") return await handleVerify(env, body, { modes: options.verifyModes });
      if (path === "/v1/artichoke/store-token-hash") return await handleStoreTokenHash(env, body);
      if (path === "/v1/artichoke/data") return await handleData(env, body);
      if (path === "/v1/artichoke/revoke") return await handleRevoke(env, body);
      if (path === "/v1/artichoke/migrate") return await handleMigrate(env, body);
      if (path === "/v1/artichoke/account/profile") return await handleAccountProfile(env, body);
      if (path === "/v1/artichoke/account/usage") return await handleAccountUsage(env, body);
      if (path === "/v1/artichoke/account/password") return await handleAccountPassword(env, body);
      if (path === "/v1/artichoke/account/logout-all") return await handleAccountLogoutAll(env, body);
      if (path === "/v1/artichoke/account/delete") return await handleAccountDelete(env, body);
      throw new HttpError(404, "not_found", "Endpoint not found.");
    }

    throw new HttpError(404, "not_found", "Endpoint not found.");
  }
}
