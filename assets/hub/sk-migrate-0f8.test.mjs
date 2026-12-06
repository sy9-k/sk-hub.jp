// node assets/hub/sk-migrate-0f8.test.mjs
import assert from "node:assert/strict";
globalThis.localStorage = { _m: {}, getItem(k) { return this._m[k] ?? null; }, setItem(k, v) { this._m[k] = String(v); } };
// sk-store.js は Firebase を読み込むので、移行のロジックだけを、同じ中身で確かめる
const src = (await import("node:fs")).readFileSync(new URL("./sk-migrate-0f8.js", import.meta.url), "utf8")
  .replace('import { skStore } from "./sk-store.js";', "const skStore = () => { throw new Error('no store'); };");
const mod = await import("data:text/javascript;base64," + Buffer.from(src.replace('"./sk-store-core.js"', JSON.stringify(new URL("./sk-store-core.js", import.meta.url).href))).toString("base64"));
const mem = new Map();
const store = { isLoggedIn: async () => true, getItem: async (k) => mem.get(k) ?? null, setItem: async (k, v) => { mem.set(k, v); } };
const of8 = (items, loggedIn = true) => { const o = { loggedIn, isLoggedIn: async () => o.loggedIn, login: async () => { o.loggedIn = true; }, sync: async () => ({ items }) }; return o; };

mem.set("b", "既にある");
const big = "x".repeat(900001);
let r = await mod.migrateFrom0F8("girog", { filter: () => true, store, of8: of8({ a: "1", b: "2", c: big, d: 5 }) });
assert.deepEqual(r, { total: 4, copied: 1, existed: 1, skipped: 2 });
assert.equal(mem.get("a"), "1"); assert.equal(mem.get("b"), "既にある");
assert.equal(mod.isMigrated("girog"), true); assert.equal(mod.isMigrated("saetab"), false);
// filter: そのアプリのキーだけ。なければ断る
{
  const m2 = new Map(); const st = { isLoggedIn: async () => true, getItem: async (k) => m2.get(k) ?? null, setItem: async (k, v) => { m2.set(k, v); } };
  const r2 = await mod.migrateFrom0F8("girog", { filter: (k) => k.startsWith("record-memo/"), store: st, of8: of8({ "record-memo/a": "1", "newtab/x": "2", zs1_apps: "[]" }) });
  assert.deepEqual(r2, { total: 1, copied: 1, existed: 0, skipped: 0 }); assert.deepEqual([...m2.keys()], ["record-memo/a"]);
  await assert.rejects(() => mod.migrateFrom0F8("girog", { store: st, of8: of8({}) }), (e) => e.code === "sk/migrate-filter");
}
// SK にログインしていない
await assert.rejects(() => mod.migrateFrom0F8("girog", { filter: () => true, store: { ...store, isLoggedIn: async () => false }, of8: of8({}) }), (e) => e.code === "sk/migrate-login");
// 0F8 にログインしていなければ、ログインを呼ぶ
const o = of8({ z: "1" }, false); await mod.migrateFrom0F8("zhisight", { filter: () => true, store, of8: o }); assert.equal(o.loggedIn, true);
console.log("sk-migrate-0f8: all tests passed");
