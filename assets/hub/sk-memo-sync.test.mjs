// node assets/hub/sk-memo-sync.test.mjs
import assert from "node:assert/strict";
import { createMemoSync } from "./sk-memo-sync-core.js";
import { open, seal, importKey } from "../../toolbox/shared/sync-crypto.js";

// Firestore の代わり（アカウント 1 つ。端末はストレージ 2 つ）
const cloud = { account: { services: { toolbox: {} } }, key: null, memo: null };
const backend = {
  async user() { return { uid: "u1" }; },
  async account() { return cloud.account; },
  async keyDoc() { return cloud.key; },
  async createKeyDoc(uid, k) { if (cloud.key) { const e = new Error("exists"); e.code = "exists"; throw e; } cloud.key = k; },
  async memoTx(uid, fn) { const out = await fn(cloud.memo); if (out.write) cloud.memo = out.write; return out.value; }
};
const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const sa = store(), sb = store();
const A = createMemoSync({ backend, storage: sa });
const B = createMemoSync({ backend, storage: sb });

const g = (uid, title, content, t, extra) => ({ uid, title, content, isDeleted: false, createdAt: t, updatedAt: t, ...extra });

// 状態
assert.equal((await A.state()).status, "no-key");
await assert.rejects(() => A.sync([]), /locked/);
await A.createKey("hello pass");
assert.equal((await A.state()).status, "ready");
assert.equal((await B.state()).status, "locked");
await assert.rejects(() => B.unlock("wrong"), /wrong/);
await B.unlock("hello pass");

// A → クラウド → B
let r = await A.sync([g("n1", "買い物", "牛乳", 100), g("n2", "二つめ", "", 110)]);
assert.equal(r.result, "pushed"); assert.equal(r.notes.length, 2);
r = await A.sync(r.notes);
assert.equal(r.result, "same");
r = await B.sync([]);
assert.equal(r.result, "pulled"); assert.deepEqual(r.notes.map((n) => n.uid).sort(), ["n1", "n2"]);
assert.equal(r.notes.find((n) => n.uid === "n1").content, "牛乳");

// Toolbox 側の編集（装飾つきのメモ・ロックしたメモ・フォルダ）を、クラウドに直接書く
const keyOf = () => importKey(JSON.parse(sa.getItem("sk_memo_sync")).key);
const tb = async (fn) => {
  const key = await keyOf();
  const snap = await open(key, "u1", "memo", cloud.memo);
  fn(snap);
  const box = await seal(key, "u1", "memo", snap);
  cloud.memo = { k: cloud.memo.k, z: box.z, iv: box.iv, data: box.data };
};
await tb((s) => {
  s.l.folders.push({ id: "f1", name: "仕事", updated: 1 });
  s.l.notes.push({ id: "r1", html: "<div><b>太字</b></div><div>本文</div>", text: "太字\n本文", folder: "f1", pinned: true, created: 120, updated: 120 });
  s.l.notes.push({ id: "l1", locked: true, enc: { iv: "a", ct: "b" }, html: "", text: "", folder: "notes", pinned: false, created: 130, updated: 130 });
  s.l.notes.find((n) => n.id === "n1").text = "買い物\n牛乳と卵"; // 文字だけの編集（html も）
  s.l.notes.find((n) => n.id === "n1").html = "<div>買い物</div><div>牛乳と卵</div>";
  s.l.notes.find((n) => n.id === "n1").updated = 200;
});
r = await A.sync(r.notes);
const byId = (x, id) => x.notes.find((n) => n.uid === id);
assert.equal(byId(r, "n1").content, "牛乳と卵");
assert.equal(byId(r, "r1").readonly, true); assert.equal(byId(r, "r1").title, "太字");
assert.equal(byId(r, "l1"), undefined); // ロックしたメモは出さない

// 記録メモで編集・追加・ごみ箱 → Toolbox 側のフォルダ・ピン留め・ロックしたメモ・装飾は残る
const edited = r.notes.map((n) => n.uid === "n2" ? { ...n, title: "二つめ（直した）", updatedAt: 300 } : n.uid === "n1" ? { ...n, isDeleted: true, updatedAt: 310 } : n)
  .concat([g("n3", "新しい", "本文", 320)]);
r = await A.sync(edited);
assert.equal(r.result, "pushed");
const snap = await open(await keyOf(), "u1", "memo", cloud.memo);
assert.deepEqual(snap.l.folders.map((f) => f.id), ["f1"]);
const rich = snap.l.notes.find((n) => n.id === "r1");
assert.equal(rich.html, "<div><b>太字</b></div><div>本文</div>"); assert.equal(rich.folder, "f1"); assert.equal(rich.pinned, true);
assert.ok(snap.l.notes.find((n) => n.id === "l1").locked);
assert.ok(snap.l.notes.find((n) => n.id === "n1").deleted);
assert.equal(snap.l.notes.find((n) => n.id === "n2").text, "二つめ（直した）");

// B に届く（B は前回の記録がない端末。ロックしたメモ・フォルダも、いったん受け取って、次に書いても消さない）
r = await B.sync([]);
assert.deepEqual(r.notes.map((n) => n.uid).sort(), ["n1", "n2", "n3", "r1"]);
assert.equal(byId(r, "n1").isDeleted, true);
r = await B.sync(r.notes.map((n) => n.uid === "n3" ? { ...n, content: "Bで直した", updatedAt: 400 } : n));
const snap2 = await open(await keyOf(), "u1", "memo", cloud.memo);
assert.equal(snap2.l.notes.find((n) => n.id === "n3").text, "新しい\nBで直した");
assert.ok(snap2.l.notes.find((n) => n.id === "l1")); assert.equal(snap2.l.folders.length, 1);

// 大きすぎるときは送らない
const big = Array.from({ length: 900 }, (_, i) => g("b" + i, "t" + i, Array.from({ length: 200 }, () => Math.random().toString(36)).join(" "), 500 + i));
r = await A.sync(big);
assert.equal(r.result, "too-big");

// ほかの端末で鍵を作り直された
cloud.memo = { ...cloud.memo, k: "other" };
await assert.rejects(() => A.sync([]), /key-changed/);
assert.equal(sa.getItem("sk_memo_sync"), null);

// つながっていない
cloud.account = { services: {} };
assert.equal((await A.state()).status, "not-connected");
console.log("sk-memo-sync: all tests passed");
