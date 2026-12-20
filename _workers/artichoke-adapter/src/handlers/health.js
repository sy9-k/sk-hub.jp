// GET /health, GET /v1/artichoke/health
// 設定の有無（boolean）だけを返す。秘密値の値は絶対に返さない。
import { json } from "../http.js";
import { seriesSecret } from "../hmac.js";

const hasStorageKey = (env) => typeof env.STORAGE_MASTER_KEY === "string" && env.STORAGE_MASTER_KEY.length >= 32;
const has = (value) => typeof value === "string" && value.length > 0;

export function handleHealth(_request, env, path) {
  const db = !!env.DB;
  const secretsConfigured = {
    seriesAuthSecret: !!seriesSecret(env),
    storageMasterKey: hasStorageKey(env),
    saPrivateKey: has(env.SA_PRIVATE_KEY),
  };
  const firebaseConfigured = {
    apiKey: has(env.FIREBASE_API_KEY),
    project: has(env.FIREBASE_PROJECT),
    saEmail: has(env.SA_EMAIL),
  };
  if (path === "/v1/artichoke/health") {
    return json({
      ok: db && secretsConfigured.seriesAuthSecret && secretsConfigured.storageMasterKey,
      service: "sk-artichoke",
      series_id: "sk",
      bindings: { db },
      secretsConfigured,
      firebaseConfigured,
    });
  }
  return json({
    ok: db,
    service: "sk-artichoke",
    series_id: "sk",
    bindings: { db },
    secretsConfigured,
    firebaseConfigured,
  });
}
