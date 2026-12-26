// node view/view-core.test.mjs
// SK Share のパスワード正規化・ページ ID（PBKDF2）・生成の確認。外部通信なし。
import assert from "node:assert/strict";
import {
  PAGES, PASSWORD_MAX, PASSWORD_MIN, generatePassword, normalizePassword, pageIdOf, randomId, youtubeIdOf
} from "./view-core.js";

assert.equal(PAGES, "viewPages");
assert.equal(PASSWORD_MIN, 8);
assert.equal(PASSWORD_MAX, 64);

// 入力のゆれ: 全角→半角・大文字→小文字・空白とハイフン（種類を問わず）を除く
assert.equal(normalizePassword("  AB3K-7MNP  "), "ab3k7mnp");
assert.equal(normalizePassword("ＡＢ３Ｋ‐７ＭＮＰ"), "ab3k7mnp");
assert.equal(normalizePassword("ab3k\u3000\u2014\u2212\u30fc7mnp"), "ab3k7mnp");
assert.equal(normalizePassword(""), "");

// ページ ID は正規化したパスワードから決まる 16 進 64 文字（ID を知っている人 = パスワードを知っている人だけが読める）
const idA = await pageIdOf("AB3K-7MNP");
const idB = await pageIdOf(" ab3k 7mnp ");
const idC = await pageIdOf("ab3k7mnq");
assert.match(idA, /^[0-9a-f]{64}$/);
assert.equal(idA, idB, "正規化後の同じパスワードは同じ ID になる");
assert.notEqual(idA, idC, "違うパスワードは違う ID になる");

// 生成パスワード: まぎらわしい文字を除いた 31 文字から 12 文字、4 文字ずつハイフンで区切る
for (let i = 0; i < 20; i += 1) {
  const pw = generatePassword();
  assert.match(pw, /^[a-hjkmnp-z2-9]{4}-[a-hjkmnp-z2-9]{4}-[a-hjkmnp-z2-9]{4}$/);
  assert.equal(normalizePassword(pw).length, 12);
}

// randomId（HTML 文書の docId）: 英小文字と数字
assert.match(randomId(), /^[a-z0-9]{12}$/);
assert.match(randomId(16), /^[a-z0-9]{16}$/);

// YouTube の動画 ID（既存の URL 解釈は変えない）
assert.equal(youtubeIdOf("https://youtu.be/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
assert.equal(youtubeIdOf("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), "dQw4w9WgXcQ");
assert.equal(youtubeIdOf("https://example.com/"), "");

console.log("view-core: all tests passed");
