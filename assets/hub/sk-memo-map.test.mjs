// node assets/hub/sk-memo-map.test.mjs
import assert from "node:assert/strict";
import { fromToolbox, isPlainHtml, toToolbox } from "./sk-memo-map.js";

// 装飾の判定
assert.equal(isPlainHtml("<div>a</div><div><br></div><div>b &amp; c</div>"), true);
assert.equal(isPlainHtml("<div><b>太字</b></div>"), false);
assert.equal(isPlainHtml('<div><img data-img="x"></div>'), false);
assert.equal(isPlainHtml("<table><tr><td>x</td></tr></table>"), false);
assert.equal(isPlainHtml("<ul><li>x</li></ul>"), false);

// 記録メモ → Toolbox → 記録メモ（中身が変わらない）
const g = { uid: "n1", title: "買い物", content: "牛乳\n\nパン & <バター>", isDeleted: false, createdAt: 100, updatedAt: 200 };
const t = toToolbox(g);
assert.equal(t.id, "n1"); assert.equal(t.folder, "notes"); assert.equal(t.pinned, false);
assert.equal(t.html, "<div>買い物</div><div>牛乳</div><div><br></div><div>パン &amp; &lt;バター&gt;</div>");
assert.equal(t.text, "買い物\n牛乳\n\nパン & <バター>");
assert.equal("deleted" in t, false);
const back = fromToolbox(t);
assert.deepEqual(back, { uid: "n1", title: "買い物", content: "牛乳\n\nパン & <バター>", isDeleted: false, createdAt: 100, updatedAt: 200, readonly: false });

// ごみ箱・タイトルだけ・本文だけ
const trash = toToolbox({ uid: "n2", title: "t", content: "", isDeleted: true, createdAt: 1, updatedAt: 5 });
assert.equal(trash.deleted, 5); assert.equal(fromToolbox(trash).isDeleted, true);
assert.deepEqual(fromToolbox(toToolbox({ uid: "n3", title: "", content: "本文だけ", createdAt: 1, updatedAt: 1 })), { uid: "n3", title: "", content: "本文だけ", isDeleted: false, createdAt: 1, updatedAt: 1, readonly: false });

// prev: フォルダ・ピン留め・ごみ箱に入れた時刻を引きつぐ
const prev = { id: "n1", html: "<div>x</div>", text: "x", folder: "f1", pinned: true, created: 100, updated: 150, deleted: 777 };
const t2 = toToolbox({ ...g, isDeleted: true }, prev);
assert.equal(t2.folder, "f1"); assert.equal(t2.pinned, true); assert.equal(t2.deleted, 777);

// 装飾のあるメモ: 文字だけ読めて（readonly）、書きもどすときは、元のまま
const rich = { id: "r1", html: "<div><b>太字</b>の本文</div><div>二行目</div>", text: "太字の本文\n二行目", folder: "notes", pinned: false, created: 1, updated: 2 };
const view = fromToolbox(rich);
assert.equal(view.readonly, true); assert.equal(view.title, "太字の本文"); assert.equal(view.content, "二行目");
assert.deepEqual(toToolbox({ uid: "r1", title: "書きかえ", content: "x", createdAt: 1, updatedAt: 9 }, rich), rich);

// ロックしたメモ: 出さない・そのまま残す
const locked = { id: "l1", locked: true, enc: { iv: "a", ct: "b" }, html: "", text: "" };
assert.equal(fromToolbox(locked), null);
assert.deepEqual(toToolbox({ uid: "l1", title: "x", content: "", createdAt: 1, updatedAt: 1 }, locked), locked);

// text がなくても html から読める
assert.equal(fromToolbox({ id: "h", html: "<div>題</div><div>本&amp;文</div>", created: 1, updated: 1 }).content, "本&文");
console.log("sk-memo-map: all tests passed");
