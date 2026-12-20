// node assets/hub/artichoke-connect.test.mjs
// Artichoke Account（SK 系列アダプタ https://artichoke.sk-hub.jp）への接続の小道具のテスト（外部通信なし）
import assert from "node:assert/strict";
import {
  ARTICHOKE_ADAPTER, ARTICHOKE_ENDPOINT, ARTICHOKE_STORE_KEY,
  artichokeErrorCode, artichokeRequest, clearArtichokeConnection, parseArtichokeResult,
  readArtichokeConnection, saveArtichokeConnection
} from "./artichoke-core.js";

// 保存先の代わり（メモリ）
function memory(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)); },
    removeItem: (k) => { data.delete(k); }
  };
}

const rejects = (fn, code) => {
  try { fn(); } catch (e) { assert.equal(e.code, code); return e; }
  assert.fail("通ってしまった: " + code);
};

// ---- リクエスト ----
assert.equal(ARTICHOKE_ADAPTER, "https://artichoke.sk-hub.jp");
assert.equal(ARTICHOKE_ENDPOINT, "https://artichoke.sk-hub.jp/v1/shadow/from-firebase");
const { url, init } = artichokeRequest("id-token-value");
assert.equal(url, ARTICHOKE_ENDPOINT);
assert.equal(init.method, "POST");
assert.equal(init.credentials, "omit");
assert.equal(init.headers["Content-Type"], "application/json");
assert.deepEqual(JSON.parse(init.body), { idToken: "id-token-value" });
assert.ok(!url.includes("id-token-value"), "ID トークンを URL に載せない");
// /register は中央からの HMAC 署名つきサーバー間呼び出し専用（ブラウザからは呼ばない）
assert.ok(!ARTICHOKE_ENDPOINT.includes("/register"));

// ---- 応答の読み取り（成功） ----
let r = parseArtichokeResult(201, { ok: true, shadow_id: "sk_abc123", created: true, login_option: "firebase" }, 1000);
assert.deepEqual(r, { shadowId: "sk_abc123", created: true, connectedAt: 1000 });
r = parseArtichokeResult(200, { ok: true, shadow_id: "sk_abc123", created: false }, 2000);
assert.deepEqual(r, { shadowId: "sk_abc123", created: false, connectedAt: 2000 });
// 大文字の ID・記号入りの ID（normalizeId の許可文字）も読む
assert.equal(parseArtichokeResult(200, { ok: true, shadow_id: "sk_a.b-c_d~e", created: false }, 1).shadowId, "sk_a.b-c_d~e");

// ---- 応答の読み取り（失敗 → code のついた Error） ----
rejects(() => parseArtichokeResult(401, { ok: false, error: { code: "invalid_token" } }, 1), "sk/artichoke-token");
rejects(() => parseArtichokeResult(403, { ok: false, error: { code: "account_disabled" } }, 1), "sk/artichoke-disabled");
rejects(() => parseArtichokeResult(409, { ok: false, error: { code: "account_not_linked" } }, 1), "sk/artichoke-not-ready");
rejects(() => parseArtichokeResult(409, { ok: false, error: { code: "account_not_linkable" } }, 1), "sk/artichoke-not-ready");
rejects(() => parseArtichokeResult(409, { ok: false, error: { code: "shadow_id_conflict" } }, 1), "sk/artichoke-conflict");
rejects(() => parseArtichokeResult(409, { ok: false, error: { code: "shadow_email_conflict" } }, 1), "sk/artichoke-conflict");
rejects(() => parseArtichokeResult(409, { ok: false, error: { code: "link_conflict" } }, 1), "sk/artichoke-conflict");
rejects(() => parseArtichokeResult(429, { ok: false, error: { code: "rate_limited" } }, 1), "sk/artichoke-busy");
rejects(() => parseArtichokeResult(503, { ok: false, error: { code: "series_auth_unavailable" } }, 1), "sk/artichoke-unavailable");
rejects(() => parseArtichokeResult(500, null, 1), "sk/artichoke-unavailable");
rejects(() => parseArtichokeResult(403, { ok: false, error: { code: "origin_not_allowed" } }, 1), "sk/artichoke-failed");
// 2xx でも ok:true でない・shadow_id が sk_ でない・形が変なものは成功にしない
rejects(() => parseArtichokeResult(200, { ok: false }, 1), "sk/artichoke-failed");
rejects(() => parseArtichokeResult(200, { ok: true, shadow_id: 123 }, 1), "sk/artichoke-failed");
rejects(() => parseArtichokeResult(200, { ok: true, shadow_id: "someoneelse" }, 1), "sk/artichoke-failed");
rejects(() => parseArtichokeResult(200, { ok: true, shadow_id: "sk_" }, 1), "sk/artichoke-failed");
rejects(() => parseArtichokeResult(200, { ok: true, shadow_id: "sk_has space" }, 1), "sk/artichoke-failed");
rejects(() => parseArtichokeResult(200, null, 1), "sk/artichoke-failed");
assert.equal(artichokeErrorCode(0, ""), "sk/artichoke-unavailable");

// ---- 接続の印（localStorage の代わりのメモリ） ----
const store = memory();
assert.equal(readArtichokeConnection(store), null);
saveArtichokeConnection(store, { uid: "u-1", shadowId: "sk_u-1", created: true, connectedAt: 1234 });
let c = readArtichokeConnection(store);
assert.deepEqual(c, { shadowId: "sk_u-1", created: true, connectedAt: 1234, uid: "u-1" });
// 保存した中身に ID トークンは入らない
assert.deepEqual(Object.keys(JSON.parse(store.getItem(ARTICHOKE_STORE_KEY))).sort(), ["connectedAt", "created", "shadowId", "uid", "v"]);
assert.ok(!store.getItem(ARTICHOKE_STORE_KEY).includes("idToken"));
// uid を渡すと、別のアカウントの印は null
assert.equal(readArtichokeConnection(store, "u-1").shadowId, "sk_u-1");
assert.equal(readArtichokeConnection(store, "u-2"), null);
assert.equal(readArtichokeConnection(store, "").shadowId, "sk_u-1");
// 壊れた値・形の変な値は null
assert.equal(readArtichokeConnection(memory({ [ARTICHOKE_STORE_KEY]: "not-json" })), null);
assert.equal(readArtichokeConnection(memory({ [ARTICHOKE_STORE_KEY]: "{}" })), null);
assert.equal(readArtichokeConnection(memory({ [ARTICHOKE_STORE_KEY]: JSON.stringify({ shadowId: "xyz" }) })), null);
// 消す
clearArtichokeConnection(store);
assert.equal(readArtichokeConnection(store), null);
// 保存できない環境でも投げない
const broken = { setItem() { throw new Error("quota"); }, getItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); } };
assert.doesNotThrow(() => saveArtichokeConnection(broken, { shadowId: "sk_x", connectedAt: 1 }));
assert.equal(readArtichokeConnection(broken), null);
assert.doesNotThrow(() => clearArtichokeConnection(broken));

console.log("artichoke-connect: all assertions passed");
