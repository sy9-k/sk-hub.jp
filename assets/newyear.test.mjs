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
assert.equal(NY.YEAR, "2027", "大きく出す年は 2027");
assert.equal(NY.TEXT.ja.bar, "2027年　明けましておめでとうございます。本年も SK Hub をよろしくお願いいたします。", "日本語の帯は決められた文（全角スペース入り）");
assert.equal(NY.TEXT.ja.badge, undefined, "バッジ（元日 · 1月1日〜3日）は出さない");
assert.equal(NY.TEXT.ja.greet, "明けましておめでとうございます");
assert.equal(NY.TEXT.ja.seal, "賀正", "日本語の印は賀正");
for (const lang of NY.LANGS) {
  const tx = NY.TEXT[lang];
  assert.ok(tx, `${lang} のことばがある`);
  for (const k of ["label", "bar", "greet", "msg", "close"]) {
    assert.equal(typeof tx[k], "string", `${lang}.${k} は文字`);
    assert.ok(tx[k].trim().length > 0, `${lang}.${k} は空でない`);
  }
  assert.ok(tx.bar.includes("2027"), `${lang} の帯に 2027`);
  assert.ok(tx.bar.includes("SK Hub"), `${lang} の帯に SK Hub`);
  assert.ok(tx.msg.includes("SK Hub"), `${lang} のカードのひとことに SK Hub`);
  if (lang !== "ja") assert.notEqual(tx.msg, NY.TEXT.ja.msg, `${lang} のカードのひとことは日本語と違う`);
  assert.ok(tx.bar.includes(tx.msg), `${lang} の帯はカードのひとことを含む`);
  assert.equal(tx.badge, undefined, `${lang} にバッジのことばは無い`);
  if (lang !== "ja") assert.notEqual(tx.bar, NY.TEXT.ja.bar, `${lang} の帯は日本語と違う`);
  if (lang !== "ja") assert.notEqual(tx.greet, NY.TEXT.ja.greet, `${lang} のあいさつは日本語と違う`);
  if (tx.seal !== undefined) {
    assert.equal(typeof tx.seal, "string", `${lang}.seal は文字`);
    assert.ok(tx.seal.length >= 1 && tx.seal.length <= 2, `${lang}.seal は 1〜2 文字（印に収まる）`);
  }
  if (tx.breakAfter !== undefined) {
    const i = tx.bar.indexOf(tx.breakAfter);
    assert.ok(i >= 0, `${lang}.breakAfter は帯の文の中にある`);
    assert.ok(i + tx.breakAfter.length < tx.bar.length, `${lang}.breakAfter のあとにも文がある`);
  }
}
assert.equal(NY.TEXT.en.breakAfter, undefined, "英語は単語の切れ目で折り返すので breakAfter なし");
assert.equal(NY.TEXT.ko.breakAfter, undefined, "韓国語は単語の切れ目で折り返すので breakAfter なし");
assert.equal(NY.TEXT.en.seal, undefined, "英語には印を付けない");
assert.equal(NY.TEXT.ko.seal, "복", "韓国語の印は 복");
assert.equal(NY.TEXT["zh-CN"].seal, "賀正");
assert.equal(NY.TEXT["zh-TW"].seal, "賀正");
assert.equal(NY.TEXT.ja.msg, "本年も SK Hub をよろしくお願いいたします。", "トップの賀正ヒーローのひとこと");
console.log("ok: 時刻の境目・?newyear=1/0・言語・トップの判定・5 言語のことば");

// ---------- 見た目と DOM が組み合っているか（ソースの照合） ----------
const js = fs.readFileSync(path.join(HERE, "newyear.js"), "utf8");
const css = fs.readFileSync(path.join(HERE, "newyear.css"), "utf8");
const site = fs.readFileSync(path.join(HERE, "site.js"), "utf8");

assert.ok(site.includes('import("/assets/newyear.js")'), "assets/site.js が assets/newyear.js を読む");
assert.equal((site.match(/\/assets\/newyear\.js/g) || []).length, 1, "site.js の読み込みは 1 か所（import の 1 つだけ）");
assert.ok(js.includes('"/assets/newyear.css"'), "newyear.js が newyear.css を読む");
assert.ok(js.includes('sessionStorage.getItem(CLOSE_KEY) === "1"') && js.includes("sessionStorage.setItem(CLOSE_KEY"), "閉じた印は sessionStorage（同じタブのあいだだけ）");
assert.ok(js.includes('el("button", "sk-ny-bar-close")') && js.includes('el("button", "sk-ny-hero-close")'), "閉じるは button（帯とヒーローの両方）");
assert.ok(js.includes('btn.setAttribute("aria-label", tx.close)'), "閉じるに言語ごとの aria-label");
assert.ok(js.includes("markClosed();") && js.includes("sec.remove();") && js.includes("bar.remove();"), "閉じると帯・ヒーローがそのまま消える");

const classes = [
  "sk-ny-bar", "sk-ny-bar-in", "sk-ny-bar-mark", "sk-ny-bar-msg", "sk-ny-bar-br", "sk-ny-bar-close",
  "sk-ny-hero", "sk-ny-hero-in", "sk-ny-hero-copy", "sk-ny-hero-close",
  "sk-ny-scene", "sk-ny-sun", "sk-ny-sun-svg", "sk-ny-horizon", "sk-ny-particles", "sk-ny-particle",
  "sk-ny-year", "sk-ny-greet", "sk-ny-msg", "sk-ny-seal", "sk-ny-seal-text"
];
for (const cls of classes) {
  assert.ok(js.includes(`"${cls}"`), `newyear.js が付けるクラス ${cls}`);
  assert.ok(css.includes("." + cls), `newyear.css に .${cls} の見た目`);
}
// 元日バッジ（.sk-ny-badge）は要素も見た目も残さない
assert.ok(!js.includes("sk-ny-badge"), "newyear.js はバッジを組み立てない");
assert.ok(!css.includes("sk-ny-badge"), "newyear.css にバッジの見た目は無い");
assert.ok(!/元日|New Year's Day|새해 첫날|元旦/.test(js), "5 言語ともバッジの文言は残さない");

// トップは帯を出さず賀正ヒーロー 1 枚に一本化し、ヒーローは .bx-hero の外（直前）に置く
assert.ok(js.includes("hero.parentNode.insertBefore(sec, hero)"), "賀正ヒーローは .bx-hero の外側の直前に置く");
assert.ok(!js.includes(".bx-hero .bx-wrap"), "賀正ヒーローを .bx-hero の中には入れない");
assert.ok(js.includes("if (top && renderHero(lang)) return;"), "トップでは賀正ヒーローだけ出して帯は出さない");
assert.ok(typeof NY.renderHero === "function" && typeof NY.renderBar === "function", "renderHero と renderBar");

// ビジュアルはインライン SVG だけ（外部画像なし）・lock.js のグラデーション文字の書き換えに当たらない
assert.ok(js.includes('"http://www.w3.org/2000/svg"') && js.includes("createElementNS(SVG_NS"), "SVG はその場で組み立てる（インライン）");
assert.ok(js.includes('viewBox: "0 0 600 600"') && js.includes('viewBox: "0 0 1440 240"'), "太陽（600×600）と地平線（1440×240）の SVG");
assert.ok(!/url\(/.test(css), "CSS に外部画像（url()）なし");
assert.ok(!/url\(\s*["']?https?:/.test(js) && !/\.(?:png|jpe?g|webp|gif)\b/i.test(js), "JS に外部画像なし（SVG のグラデーション参照 url(#…) だけ）");
assert.ok(!/background-clip|text-fill-color/.test(css), "グラデーション文字（background-clip: text）は使わない（lock.js が main の中を書き換えるため）");
assert.ok(/linear-gradient/.test(css) && /radial-gradient/.test(css), "紅の地と朝日はグラデーションで");
assert.ok(js.includes("buildSun()") && js.includes("buildHorizon()"), "朝日の円と地平線を組み立てる");

// 金の光の粒は 12〜18 個、すべてに位置・大きさ・間隔・遅れ・揺れ・濃さがある
assert.ok(NY.PARTICLE_COUNT >= 12 && NY.PARTICLE_COUNT <= 18, "光の粒は 12〜18 個");
assert.equal(NY.PARTICLES.length, NY.PARTICLE_COUNT, "PARTICLES の数は PARTICLE_COUNT と同じ");
for (const p of NY.PARTICLES) {
  for (const k of ["x", "y", "s", "d", "delay", "drift", "o"]) assert.equal(typeof p[k], "number", `粒の ${k} は数`);
  assert.ok(p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100, "粒はヒーローの中");
  assert.ok(p.s >= 1.5 && p.s <= 4, "粒は小さい（1.5〜4px）");
  assert.ok(p.delay < 0, "遅れは負の値（読み込み時から途中の位置で舞っている）");
}

// 動き（ふわっと上がる・朝日が昇る・印・粒が舞う）と、動きを減らす設定では完全静止
for (const name of ["sk-ny-rise", "sk-ny-sunrise", "sk-ny-stamp", "sk-ny-fall"]) {
  assert.ok(css.includes(`@keyframes ${name}`), `@keyframes ${name}`);
}
assert.ok(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?animation: none !important/.test(css), "prefers-reduced-motion: reduce では animation: none（完全静止）");
assert.ok(css.includes("animation: sk-ny-fall var(--d) linear var(--delay) infinite"), "粒はゆっくり無限に舞う");

// 色（深い紅・金）と、ダークモードの帯（2 通りの書き方）
assert.ok(css.includes("#8f1d1d") && css.includes("#b83227") && css.includes("#c94a33"), "紅 #8f1d1d → #b83227 → #c94a33");
assert.ok(css.includes("#e8c98a") && css.includes("#d4af6a"), "金 #e8c98a / #d4af6a");
assert.ok(/@media \(prefers-color-scheme: dark\)[\s\S]*:root:not\(\[data-theme="light"\]\) \.sk-ny-bar/.test(css), "端末がダークのときの帯の色（data-theme=\"light\" のとき以外）");
assert.ok(css.includes(':root[data-theme="dark"] .sk-ny-bar'), "「ダーク」を選んだときの帯の色");
assert.ok(css.includes("#161219") && css.includes("#f2e9d9"), "ダークの帯の地と文字");
assert.ok(css.includes("#b5382a"), "朱のアクセント");
assert.ok(css.includes("#051766"), "帯の文字は SK Navy");

// 狭い画面: ヒーローは 320〜380px の高さ、閉じるは右上の丸、印は隠す
assert.ok(/@media \(max-width: 860px\)[\s\S]*\.sk-ny-hero \{ min-height: 340px;/.test(css), "スマホの賀正ヒーローは min-height: 340px");
assert.ok(css.includes(".sk-ny-hero-close") && css.includes("border-radius: 50%"), "閉じるは丸ボタン");
assert.ok(/@media \(max-width: 860px\)[\s\S]*\.sk-ny-seal \{ display: none; \}/.test(css), "狭い画面では印を隠す");
console.log("ok: site.js とのつなぎ・クラスと CSS・インライン SVG・光の粒・動き・ダークモード");

// ---------- 動的 import（ブラウザと同じ読み込み方）でも読み込める（ESM として構文が通る） ----------
const mod = await import("./newyear.js");
assert.equal(typeof mod.default === "undefined" || typeof mod.default === "object", true);
assert.equal(typeof globalThis.SK_NEWYEAR.resolveMode, "function", "import() したときも window.SK_NEWYEAR に載る");
assert.equal(globalThis.SK_NEWYEAR.resolveMode(JST("2027-01-02T00:00:00"), "").show, true);
console.log("ok: import()（ESM）でも読み込めて、SK_NEWYEAR が使える");

console.log("newyear: all tests passed");
