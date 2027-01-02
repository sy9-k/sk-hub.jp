// GET /health, GET /v1/artichoke/health
// 設定の有無（boolean）だけを返す。秘密値の値は絶対に返さない。
// Phase 6 PR 6-17-A: Firebase の設定（firebaseConfigured）は廃止し、新 Auth（sk-hub-auth）の内部 API を呼べるかの boolean を返す。
import { json } from "../http.js";
import { seriesSecret } from "../hmac.js";

const hasStorageKey = (env) => typeof env.STORAGE_MASTER_KEY === "string" && env.STORAGE_MASTER_KEY.length >= 32;
const has = (value) => typeof value === "string" && value.length > 0;

export function handleHealth(_request, env, path) {
  const db = !!env.DB;
  const secretsConfigured = {
    seriesAuthSecret: !!seriesSecret(env),
    storageMasterKey: hasStorageKey(env),
    internalKey: has(env.INTERNAL_KEY),
    // PR-A2（Phase 6 PR 6-17-B）まで /v1/sk/firebase-token のカスタムトークン署名に使う
    saPrivateKey: has(env.SA_PRIVATE_KEY),
  };
  // 新 Auth（sk-hub-auth）の内部 API の設定。値は返さず有無だけ
  //   serviceBinding … wrangler.jsonc の services バインディング AUTH（無ければ https://auth.sk-hub.jp へ直接）
  //   internalKey    … X-Internal-Key に使う共有シークレット INTERNAL_KEY（sk-hub-auth・sk-hub-data と同じ値）
  const authConfigured = {
    serviceBinding: !!env.AUTH,
    internalKey: has(env.INTERNAL_KEY),
  };
  if (path === "/v1/artichoke/health") {
    return json({
      ok: db && secretsConfigured.seriesAuthSecret && secretsConfigured.storageMasterKey,
      service: "sk-artichoke",
      series_id: "sk",
      bindings: { db, auth: !!env.AUTH },
      secretsConfigured,
      authConfigured,
    });
  }
  return json({
    ok: db,
    service: "sk-artichoke",
    series_id: "sk",
    bindings: { db, auth: !!env.AUTH },
    secretsConfigured,
    authConfigured,
  });
}
