// node toolbox/shared/sync-crypto.test.mjs
import assert from "node:assert/strict";
import { ITERATIONS, derive, exportKey, importKey, makeCheck, verifyCheck, seal, open, random } from "./sync-crypto.js";

const salt = random(16);
const key = await derive("ひみつ", salt, 1000);
// パスフレーズの確かめ
const { iv, check } = await makeCheck(key);
assert.equal(await verifyCheck(key, iv, check), true);
assert.equal(await verifyCheck(await derive("ちがう", salt, 1000), iv, check), false);
// 鍵の書き出し・読み込み
const key2 = await importKey(await exportKey(key));
// 暗号化・復号（UID/アプリ名を結び付ける）
const snap = { l: { notes: [{ id: "a", text: "こんにちは" }] }, f: { lock: null } };
const box = await seal(key, "u1", "memo", snap);
assert.deepEqual(await open(key2, "u1", "memo", box), snap);
await assert.rejects(() => open(key2, "u2", "memo", box), (e) => e.code === "decrypt");
await assert.rejects(() => open(key2, "u1", "todo", box), (e) => e.code === "decrypt");
const wrongKey = await derive("ちがう", salt, 1000);
await assert.rejects(() => open(wrongKey, "u1", "memo", box), (e) => e.code === "decrypt");
assert.equal(ITERATIONS, 310000);
console.log("sync-crypto: all tests passed");
