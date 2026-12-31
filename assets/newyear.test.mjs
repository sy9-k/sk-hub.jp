// node assets/newyear.test.mjs
// お正月（2027-01-01 00:00:00 JST 〜 2027-01-03 23:59:59 JST）のあいさつ（assets/newyear.js・newyear.css・assets/site.js のつなぎ）を、
// 時刻の境目・?newyear=1/0・言語・トップの判定・ことばの中身・読み込み方で確かめる。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const require = createRequire(import.meta.url);
const NY = require("./newyear.js");

const at = (iso) => Date.parse(iso);
const JST = (s) => at(s + "+09:00"); // "2027-01-01T00:00:00" → ミリ秒

// ---------- 期間（日本時間） ----------
assert.equal(new Date(NY.START).toISOString(), "2026-12-31T15:00:00.000Z", "START = 2027-01-01 00:00:00 JST");
assert.equal(NY.START, JST("2027-01-01T00:00:00"));
assert.equal(NY.END, JST("2027-01-04T00:00:00"), "END は 2027-01-03 23:59:59 JST の次の時刻（END ちょうどは含まない）");

// ---------- 時刻の境目（?newyear= なし） ----------
const boundary = [
  ["2026-12-31T23:59:59", false, "2026-12-31 23:59:59 JST は出さない"],
  ["2026-12-31T23:59:59.999", false, "2026-12-31 23:59:59.999 JST は出さない"],
  ["2027-01-01T00:00:00", true, "2027-01-01 00:00:00 JST で出す"],
  ["2027-01-01T00:00:01", true, "2027-01-01 00:00:01 JST も出す"],
  ["2027-01-02T12:00:00", true, "まんなかの日も出す"],
  ["2027-01-03T23:59:59", true, "2027-01-03 23:59:59 JST も出す"],
  ["2027-01-03T23:59:59.999", true, "2027-01-03 23:59:59.999 JST も出す"],
  ["2027-01-04T00:00:00", false, "2027-01-04 00:00:00 JST は出さない"]
];
for (const [local, want, label] of boundary) {
  const r = NY.resolveMode(JST(local), "");
  assert.equal(r.show, want, label);
  assert.equal(r.forced, false, label + "（強制ではない）");
}
// UTC で書いた同じ瞬間でも同じ結果（端末のタイムゾーンに寄らない）
assert.equal(NY.resolveMode(Date.parse("2026-12-31T15:00:00Z"), "").show, true, "UTC の 2026-12-31 15:00 = 2027-01-01 00:00 JST で出す");
assert.equal(NY.resolveMode(Date.parse("2026-12-31T14:59:59.999Z"), "").show, false, "その 1 ミリ秒前は出さない");
assert.equal(NY.resolveMode(Date.parse("2027-01-03T14:59:59.999Z"), "").show, true, "UTC の 2027-01-03 14:59:59.999 = 23:59:59.999 JST も出す");
assert.equal(NY.resolveMode(Date.parse("2027-01-03T15:00:00Z"), "").show, false, "UTC の 2027-01-03 15:00 = 2027-01-04 00:00 JST は出さない");

// ---------- ?newyear=1 / ?newyear=0 ----------
const out = JST("2026-12-31T23:59:59");
const mid = JST("2027-01-02T12:00:00");
assert.deepEqual(NY.resolveMode(out, "?newyear=1"), { show: true, forced: true }, "期間の外でも ?newyear=1 で出す（強制）");
assert.deepEqual(NY.resolveMode(out, "?newyear=0"), { show: false, forced: false }, "期間の外の ?newyear=0 は出さない");
assert.deepEqual(NY.resolveMode(mid, "?newyear=0"), { show: false, forced: false }, "期間の中でも ?newyear=0 で出さない");
assert.deepEqual(NY.resolveMode(mid, "?newyear=1"), { show: true, forced: true }, "期間の中の ?newyear=1 は強制");
assert.deepEqual(NY.resolveMode(out, "?hl=ko&newyear=1"), { show: true, forced: true }, "ほかのクエリと一緒でも ?newyear=1 を拾う");
assert.deepEqual(NY.resolveMode(mid, "?newyear=0&hl=en"), { show: false, forced: false }, "?newyear=0 のあとにほかのクエリがあっても拾う");
assert.deepEqual(NY.resolveMode(out, "?newyear=11"), { show: false, forced: false }, "?newyear=11 は見ない");
assert.deepEqual(NY.resolveMode(mid, "?newyear=yes"), { show: true, forced: false }, "?newyear=yes は見ない（時刻どおり）");
assert.deepEqual(NY.resolveMode(mid, "?newyear="), { show: true, forced: false }, "空の ?newyear= は見ない");
assert.deepEqual(NY.resolveMode(mid, "?newyear"), { show: true, forced: false }, "値なしの ?newyear は見ない");

// ---------- 言語 ----------
const langCases = [
  ["ja", "ja"], ["ja-JP", "ja"], ["JA", "ja"],
  ["en", "en"], ["en-US", "en"], ["en-GB", "en"],
  ["ko", "ko"], ["ko-KR", "ko"], ["ko_KR", "ko"],
  ["zh-CN", "zh-CN"], ["zh-cn", "zh-CN"], ["zh-Hans", "zh-CN"], ["zh", "zh-CN"], ["zh_CN", "zh-CN"],
  ["zh-TW", "zh-TW"], ["zh-tw", "zh-TW"], ["zh-Hant", "zh-TW"], ["zh-HK", "zh-TW"],
  ["", "ja"], [null, "ja"], [undefined, "ja"], ["fr", "ja"]
];
for (const [tag, want] of langCases) assert.equal(NY.normalizeLang(tag), want, `normalizeLang(${JSON.stringify(tag)}) = ${want}`);

// ---------- トップのページ ----------
for (const p of ["/", "/index.html", "/kr/", "/kr", "/kr/index.html", "/cn/", "/tw/", "/eu/", "/global/"]) {
  assert.equal(NY.isTopPath(p), true, `トップ: ${p}`);
}
for (const p of ["/about/", "/kr/products/", "/products/malu/", "/korea/", "/krx/", "/newyear/", "/index.htm", "/kr/about/"]) {
  assert.equal(NY.isTopPath(p), false, `トップではない: ${p}`);
}

// ---------- ことば（5 言語） ----------
assert.deepEqual(NY.LANGS, ["ja", "en", "ko", "zh-CN", "zh-TW"]);
assert.equal(NY.TEXT.ja.bar, "2027年　明けましておめでとうございます。本年も SK Hub をよろしくお願いいたします。", "日本語の帯は決められた文（全角スペース入り）");
assert.equal(NY.TEXT.ja.date, "2027 · 元日");
assert.equal(NY.TEXT.ja.greet, "明けましておめでとうございます");
for (const lang of NY.LANGS) {
  const tx = NY.TEXT[lang];
  assert.ok(tx, `${lang} のことばがある`);
  for (const k of ["label", "bar", "date", "greet", "msg", "close"]) {
    assert.equal(typeof tx[k], "string", `${lang}.${k} は文字`);
    assert.ok(tx[k].trim().length > 0, `${lang}.${k} は空でない`);
  }
  assert.ok(tx.bar.includes("2027"), `${lang} の帯に 2027`);
  assert.ok(tx.bar.includes("SK Hub"), `${lang} の帯に SK Hub`);
  assert.ok(tx.msg.includes("SK Hub"), `${lang} のカードのひとことに SK Hub`);
  if (lang !== "ja") assert.notEqual(tx.msg, NY.TEXT.ja.msg, `${lang} のカードのひとことは日本語と違う`);
  assert.ok(tx.bar.includes(tx.msg), `${lang} の帯はカードのひとことを含む`);
  assert.ok(tx.date.includes("2027"), `${lang} の日付に 2027`);
  if (lang !== "ja") assert.notEqual(tx.bar, NY.TEXT.ja.bar, `${lang} の帯は日本語と違う`);
  if (tx.breakAfter !== undefined) {
    const i = tx.bar.indexOf(tx.breakAfter);
    assert.ok(i >= 0, `${lang}.breakAfter は帯の文の中にある`);
    assert.ok(i + tx.breakAfter.length < tx.bar.length, `${lang}.breakAfter のあとにも文がある`);
  }
}
assert.equal(NY.TEXT.en.breakAfter, undefined, "英語は単語の切れ目で折り返すので breakAfter なし");
assert.equal(NY.TEXT.ko.breakAfter, undefined, "韓国語は単語の切れ目で折り返すので breakAfter なし");
assert.equal(NY.TEXT.ja.msg, "本年も SK Hub をよろしくお願いいたします。", "トップの賀正カードのひとこと");
console.log("ok: 時刻の境目・?newyear=1/0・言語・トップの判定・5 言語のことば");

// ---------- 見た目と DOM が組み合っているか（ソースの照合） ----------
const js = fs.readFileSync(path.join(HERE, "newyear.js"), "utf8");
const css = fs.readFileSync(path.join(HERE, "newyear.css"), "utf8");
const site = fs.readFileSync(path.join(HERE, "site.js"), "utf8");

assert.ok(site.includes('import("/assets/newyear.js")'), "assets/site.js が assets/newyear.js を読む");
assert.equal((site.match(/\/assets\/newyear\.js/g) || []).length, 1, "site.js の読み込みは 1 か所（import の 1 つだけ）");
assert.ok(js.includes('"/assets/newyear.css"'), "newyear.js が newyear.css を読む");
assert.ok(js.includes('sessionStorage.getItem(CLOSE_KEY) === "1"') && js.includes("sessionStorage.setItem(CLOSE_KEY"), "閉じた印は sessionStorage（同じタブのあいだだけ）");
assert.ok(js.includes('document.createElement("button")') || js.includes('el("button", "sk-ny-bar-close")'), "閉じるは button");
assert.ok(js.includes('btn.setAttribute("aria-label", tx.close)'), "閉じるに言語ごとの aria-label");

for (const cls of ["sk-ny-bar", "sk-ny-bar-in", "sk-ny-bar-mark", "sk-ny-bar-msg", "sk-ny-bar-br", "sk-ny-bar-close", "sk-ny-card", "sk-ny-card-in", "sk-ny-card-rule", "sk-ny-card-date", "sk-ny-card-greet", "sk-ny-card-msg", "sk-ny-card-close"]) {
  assert.ok(js.includes(`"${cls}"`), `newyear.js が付けるクラス ${cls}`);
  assert.ok(css.includes("." + cls), `newyear.css に .${cls} の見た目`);
}
// トップは帯を出さず賀正カード 1 枚に一本化し、カードは .bx-hero の外（直前）に置く
assert.ok(js.includes("hero.parentNode.insertBefore(card, hero)"), "賀正カードは .bx-hero の外側の直前に置く");
assert.ok(!js.includes(".bx-hero .bx-wrap"), "賀正カードを .bx-hero の中には入れない");
assert.ok(js.includes("if (top && renderCard(lang)) return;"), "トップでは賀正カードだけ出して帯は出さない");
assert.ok(typeof NY.renderCard === "function" && typeof NY.renderBar === "function", "renderCard と renderBar");
assert.ok(/@media \(prefers-color-scheme: dark\)[\s\S]*:root:not\(\[data-theme="light"\]\) \.sk-ny-bar/.test(css), "端末がダークのときの帯の色（data-theme=\"light\" のとき以外）");
assert.ok(css.includes(':root[data-theme="dark"] .sk-ny-bar'), "「ダーク」を選んだときの帯の色");
assert.ok(/@media \(prefers-color-scheme: dark\)[\s\S]*:root:not\(\[data-theme="light"\]\) \.sk-ny-card\s*\{[^}]*#131a2c/.test(css), "端末がダークのときの賀正カードの地 #131a2c");
assert.ok(/:root\[data-theme="dark"\] \.sk-ny-card\s*\{[^}]*#131a2c/.test(css), "「ダーク」を選んだときの賀正カードの地 #131a2c");
assert.ok(css.includes("#d9796c"), "ダークの朱 #d9796c");
assert.ok(css.includes("#fbfaf5"), "賀正カードの地は生成り #fbfaf5");
assert.ok(!/gradient\(|box-shadow|text-shadow/.test(css), "影・グラデーションは使わない（Sky Gureum のきまり）");
assert.ok(css.includes("#051766"), "文字は SK Navy");
assert.ok(css.includes("#b5382a"), "朱のアクセント");
console.log("ok: site.js とのつなぎ・クラスと CSS・ダークモード・影とグラデーションなし");

// ---------- 動的 import（ブラウザと同じ読み込み方）でも読み込める（ESM として構文が通る） ----------
const mod = await import("./newyear.js");
assert.equal(typeof mod.default === "undefined" || typeof mod.default === "object", true);
assert.equal(typeof globalThis.SK_NEWYEAR.resolveMode, "function", "import() したときも window.SK_NEWYEAR に載る");
assert.equal(globalThis.SK_NEWYEAR.resolveMode(JST("2027-01-02T00:00:00"), "").show, true);
console.log("ok: import()（ESM）でも読み込めて、SK_NEWYEAR が使える");

console.log("newyear: all tests passed");
