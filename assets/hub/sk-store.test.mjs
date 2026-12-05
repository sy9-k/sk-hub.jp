// node assets/hub/sk-store.test.mjs
import assert from "node:assert/strict";
import { LIMITS, checkApp, createStore, keyToId } from "./sk-store-core.js";

// 保存先の代わり（メモリ）
function memory() {
  const data = new Map();
  const k = (u, a, id) => `${u}/${a}/${id}`;
  return {
    data,
    async get(u, a, id) { return data.has(k(u, a, id)) ? data.get(k(u, a, id)).value : null; },
    async set(u, a, id, key, value) { data.set(k(u, a, id), { key, value }); },
    async remove(u, a, id) { data.delete(k(u, a, id)); },
    async all(u, a) { return [...data].filter(([x]) => x.startsWith(`${u}/${a}/`)).map(([, v]) => v); },
    async clear(u, a) { for (const x of [...data.keys()]) if (x.startsWith(`${u}/${a}/`)) data.delete(x); }
  };
}
const rejects = async (fn, code) => { try { await fn(); } catch (e) { assert.equal(e.code, code); return; } assert.fail("通ってしまった: " + code); };

// キー → 文書 ID
assert.equal(keyToId("memo-1"), "memo-1");
assert.equal(keyToId("a/b"), "a%2Fb");              // "/" は使えない
assert.equal(keyToId("."), "%2E");                  // "." だけは使えない
assert.equal(keyToId(".."), "%2E%2E");
assert.equal(keyToId("__x__"), "k___x__");          // __ で始まって終わるものは使えない
assert.equal(keyToId("日本語"), encodeURIComponent("日本語"));
assert.notEqual(keyToId("a/b"), keyToId("a%2Fb"));  // 別のキーは別の ID
await rejects(async () => keyToId(""), "sk/store-key");
await rejects(async () => keyToId("x".repeat(LIMITS.key + 1)), "sk/store-key");
await rejects(async () => keyToId(5), "sk/store-key");
// アプリ名
assert.equal(checkApp("girog"), "girog");
for (const bad of ["", "a b", "a/b", "x".repeat(41), null]) assert.throws(() => checkApp(bad), (e) => e.code === "sk/store-app");

// 保存庫
let user = null;
const backend = memory();
const mk = (app) => createStore(app, { user: () => user, backend, login: async () => {}, logout: async () => {} });
const store = mk("girog");
await rejects(() => store.getItem("a"), "sk/store-login");   // ログインしていない
assert.equal(await store.isLoggedIn(), false);
assert.equal(await store.accountInfo(), null);

user = { uid: "u1", displayName: "Sakue", email: "a@example.com" };
assert.equal(await store.isLoggedIn(), true);
assert.deepEqual(await store.accountInfo(), { id: "u1", name: "Sakue", email: "a@example.com", photoURL: "" });
await store.setItem("memo/1", "こんにちは");
assert.equal(await store.getItem("memo/1"), "こんにちは");
assert.equal(await store.getItem("none"), null);
await store.setItem("b", "2"); await store.setItem("a", "1");
assert.deepEqual(await store.keys(), ["a", "b", "memo/1"]);
assert.equal(await store.length(), 3);
assert.equal(await store.key(0), "a");
assert.equal(await store.key(9), null);
assert.deepEqual((await store.sync()).items, { "memo/1": "こんにちは", b: "2", a: "1" });
const usage = await store.usage();
assert.equal(usage.items, 3); assert.ok(usage.bytes > 0);
await store.removeItem("b");
assert.equal(await store.getItem("b"), null);
// 値の検査
await rejects(() => store.setItem("x", 5), "sk/store-value");
await rejects(() => store.setItem("x", "a".repeat(LIMITS.value + 1)), "sk/store-too-large");
await store.setItem("big", "a".repeat(LIMITS.value));
// アプリ・ユーザーごとに分かれている
const other = mk("zhibox-sight");
assert.equal(await other.getItem("a"), null);
user = { uid: "u2" };
assert.equal(await store.getItem("a"), null);
user = { uid: "u1" };
assert.equal(await store.getItem("a"), "1");
// 0F8 と同じ名前
assert.equal((await store.getAccountInfo()).id, "u1");
await store.deleteDomainData();
assert.equal(await store.length(), 0);
assert.equal(await other.length(), 0);
console.log("sk-store: all tests passed");

// 連携: 同じサイトで、ほかのアプリで入っていても、このアプリと連携していなければ使えない
{
  const connectedApps = new Set(["girog"]);
  const mkc = (app) => createStore(app, { user: () => user, backend: { ...backend, connected: async (uid, a) => connectedApps.has(a) }, login: async () => {}, logout: async () => {} });
  const g = mkc("girog"), z = mkc("zhisight");
  assert.equal(await g.isLoggedIn(), true);
  assert.equal(await z.isLoggedIn(), false);
  assert.equal(await z.accountInfo(), null);
  await rejects(() => z.getItem("a"), "sk/store-login");
  await rejects(() => z.setItem("a", "1"), "sk/store-login");
  connectedApps.add("zhisight");
  assert.equal(await z.isLoggedIn(), true);
}

// idToken: ログイン中で連携しているときだけ
{
  const u2 = { uid: "u9", getIdToken: async () => "TOKEN" };
  const prev = user; user = u2;
  const ok = createStore("zhiboxsummary", { user: () => user, backend: { ...backend, connected: async () => true }, login: async () => {}, logout: async () => {} });
  const no = createStore("zhiboxsummary", { user: () => user, backend: { ...backend, connected: async () => false }, login: async () => {}, logout: async () => {} });
  assert.equal(await ok.idToken(), "TOKEN");
  assert.equal(await no.idToken(), null);
  user = null; assert.equal(await ok.idToken(), null);
  user = prev;
}
