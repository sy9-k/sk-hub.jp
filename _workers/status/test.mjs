// node _workers/status/test.mjs
// ステータス Worker の単体テスト（fetch を差し替えて、チェック・キャッシュ・ヘッダー・任意 D1 を確かめる）
import assert from "node:assert/strict";
import worker, { createWorker, CACHE_TTL_MS, MIN_REFRESH_MS, langFromRequest } from "./src/worker.js";
import { GROUPS, TARGETS, SLOW_MS, TIMEOUT_MS } from "./src/targets.js";
import { SKY_WEBP_BYTES } from "./src/sky.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });

function okFetch(calls = []) {
  return async (url, init = {}) => {
    calls.push({ url, init });
    if (String(url).includes("/documents/config/categories")) {
      return json({ fields: { version: { integerValue: "7" } } });
    }
    return new Response("ok", { status: 200 });
  };
}
const get = (w, path, env = {}, init = {}) => w.fetch(new Request("https://status.sk-hub.jp" + path, init), env);
const post = (w, path, env = {}, init = {}) => w.fetch(new Request("https://status.sk-hub.jp" + path, { method: "POST", ...init }), env);

// ---- 設定（監視対象） ----
assert.equal(GROUPS.length, 4, "4 グループ");
assert.equal(TARGETS.length, 16, "16 項目");
assert.equal(new Set(TARGETS.map((t) => t.id)).size, 16, "id は重複なし");
assert.equal(SLOW_MS, 2500);
assert.equal(TIMEOUT_MS, 8000);
for (const t of TARGETS) {
  assert.ok(t.id && t.name && t.desc, "id/name/desc: " + t.id);
  assert.ok(t.nameEn && t.descEn && t.linkLabelEn, "英語の文言（nameEn/descEn/linkLabelEn）: " + t.id);
  assert.ok(/^https:\/\//.test(t.url), "url は https: " + t.id);
  assert.ok(/^https:\/\//.test(t.link), "link は https: " + t.id);
}
for (const g of GROUPS) assert.ok(g.nameEn, "グループの英語名: " + g.name);
assert.deepEqual(GROUPS.map((g) => g.name), ["サイト", "アプリ", "SK Hub Systems", "外部サービス"]);
assert.deepEqual(TARGETS.map((t) => t.id), ["site", "old", "malu", "nagi", "toolbox", "lab", "view", "console", "database", "blocklist", "accesscheck", "login", "articles", "contact", "line", "newtab"]);

// ---- 正常 ----
{
  const calls = [];
  const w = createWorker({ fetchImpl: okFetch(calls) });
  const res = await get(w, "/api/status");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(res.headers.get("cross-origin-resource-policy"), "cross-origin");
  assert.match(res.headers.get("cache-control"), /max-age=15/);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  const data = await res.json();
  assert.equal(data.groups.length, 4);
  const items = data.groups.flatMap((g) => g.items);
  assert.equal(items.length, 16);
  for (const it of items) {
    assert.equal(it.state, "ok", it.id);
    assert.equal(typeof it.ms, "number", it.id);
    assert.ok(it.ms >= 0);
    assert.equal(it.checkedAt, data.checkedAt);
    assert.ok(it.link);
  }
  assert.equal(data.summary.state, "ok");
  assert.equal(data.summary.ok, 16);
  assert.equal(data.summary.total, 16);
  assert.equal(data.slowMs, 2500);
  assert.equal(data.showDays, 90);
  assert.ok(data.today.match(/^\d{4}-\d{2}-\d{2}$/));
  assert.equal(data.generatedAt >= data.checkedAt, true);
  // ブロックリストの版番号
  const blocklist = items.find((i) => i.id === "blocklist");
  assert.equal(blocklist.note, "ブロックリスト 第 7 版を配信中");
  assert.equal(blocklist.noteEn, "Blocklist v7 is being served");
  // 英語の文言も API に含まれる
  for (const g of data.groups) {
    assert.ok(g.nameEn, "group nameEn: " + g.name);
    for (const it of g.items) {
      assert.ok(it.nameEn && it.descEn && it.linkLabelEn, "item en: " + it.id);
    }
  }
  // 全対象に 1 回ずつ、並列に確認した
  assert.equal(calls.length, 16);
  assert.equal(new Set(calls.map((c) => c.url)).size, 16);
  assert.match(calls[0].init.headers["User-Agent"], /^SK-Hub-Status\//);
  assert.ok(calls[0].init.signal, "タイムアウト用の signal");
  // HEAD は同じヘッダーで本文なし
  const head = await get(w, "/api/status", {}, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  assert.equal(head.headers.get("content-type"), "application/json; charset=utf-8");
}

// ---- 遅延（2.5 秒未満の閾値をテスト用に下げて、nagi だけ遅らせる） ----
{
  const fetchImpl = async (url) => {
    if (String(url).includes("/nagi/")) await sleep(150);
    else return new Response("ok", { status: 200 });
    return new Response("ok", { status: 200 });
  };
  const w = createWorker({ fetchImpl, slowMs: 60 });
  const res = await get(w, "/api/status");
  const data = await res.json();
  const items = data.groups.flatMap((g) => g.items);
  const nagi = items.find((i) => i.id === "nagi");
  const site = items.find((i) => i.id === "site");
  assert.equal(nagi.state, "slow");
  assert.ok(nagi.ms >= 60, "nagi ms=" + nagi.ms);
  assert.equal(site.state, "ok");
  assert.equal(data.summary.state, "slow");
  assert.equal(data.summary.slow, 1);
  assert.equal(data.summary.down, 0);
}

// ---- HTTP 500 は停止、許可した 403 は正常 ----
{
  const fetchImpl = async (url) => {
    if (String(url).includes("/lab/")) return new Response("error", { status: 503 });
    if (String(url).includes("/documents/config/categories")) return json({ fields: { version: { integerValue: "1" } } });
    if (String(url).includes("/databases/(default)")) return new Response("no auth", { status: 403 });
    return new Response("ok", { status: 200 });
  };
  const w = createWorker({ fetchImpl });
  const data = await (await get(w, "/api/status")).json();
  const items = data.groups.flatMap((g) => g.items);
  const lab = items.find((i) => i.id === "lab");
  const db = items.find((i) => i.id === "database");
  assert.equal(lab.state, "down");
  assert.equal(lab.status, 503);
  assert.equal(lab.error, "HTTP 503");
  assert.equal(db.state, "ok", "Firestore の 403 は正常扱い");
  assert.equal(db.status, 403);
  assert.equal(data.summary.state, "down");
  assert.equal(data.summary.down, 1);
}

// ---- タイムアウト ----
{
  const fetchImpl = async (url) => {
    if (String(url).includes("/nagi/")) return await new Promise(() => {}); // 返ってこない
    return new Response("ok", { status: 200 });
  };
  const w = createWorker({ fetchImpl, timeoutMs: 30 });
  const started = Date.now();
  const data = await (await get(w, "/api/status")).json();
  const elapsed = Date.now() - started;
  const nagi = data.groups.flatMap((g) => g.items).find((i) => i.id === "nagi");
  assert.equal(nagi.state, "down");
  assert.equal(nagi.error, "timeout");
  assert.equal(nagi.status, null);
  assert.equal(data.summary.state, "down");
  assert.ok(elapsed < 1500, "タイムアウトで打ち切られる elapsed=" + elapsed);
}

// ---- 通信エラー（fetch が throw） ----
{
  const fetchImpl = async (url) => {
    if (String(url).includes("/view/")) throw new TypeError("network down");
    if (String(url).includes("/documents/config/categories")) return json({ fields: { version: { integerValue: "1" } } });
    return new Response("ok", { status: 200 });
  };
  const w = createWorker({ fetchImpl });
  const data = await (await get(w, "/api/status")).json();
  const view = data.groups.flatMap((g) => g.items).find((i) => i.id === "view");
  assert.equal(view.state, "down");
  assert.equal(view.error, "network");
  assert.equal(view.status, null);
}

// ---- 並列チェック（16 対象 × 20ms が直列 320ms にならず、まとめて終わる） ----
{
  const fetchImpl = async () => { await sleep(20); return new Response("ok", { status: 200 }); };
  const w = createWorker({ fetchImpl });
  const started = Date.now();
  const data = await (await get(w, "/api/status")).json();
  const elapsed = Date.now() - started;
  assert.equal(data.summary.ok, 16);
  assert.ok(elapsed < 220, "並列チェック elapsed=" + elapsed);
}

// ---- キャッシュと手動更新の最短間隔 ----
{
  const calls = [];
  const w = createWorker({ fetchImpl: okFetch(calls) });
  await (await get(w, "/api/status")).json();
  assert.equal(calls.length, 16, "1 回目");
  await (await get(w, "/api/status")).json();
  assert.equal(calls.length, 16, "キャッシュから返る");
  await new Promise((r) => setTimeout(r, 20));
  // refresh=1 でも 10 秒（MIN_REFRESH_MS）未満は確認し直さない
  const resRefresh = await get(w, "/api/status?refresh=1");
  assert.equal(resRefresh.headers.get("cache-control"), "no-store");
  await resRefresh.json();
  assert.equal(calls.length, 16, "refresh=1 でも最短間隔まではキャッシュ");
  // 決めた時間をテスト用に短くして確かめる
  const calls2 = [];
  const w2 = createWorker({ fetchImpl: okFetch(calls2), cacheTtlMs: 120, minRefreshMs: 50 });
  await (await get(w2, "/api/status")).json();
  assert.equal(calls2.length, 16);
  await sleep(60);
  await (await get(w2, "/api/status")).json();
  assert.equal(calls2.length, 16, "キャッシュ有効（60ms < 120ms）");
  await (await get(w2, "/api/status?refresh=1")).json();
  assert.equal(calls2.length, 32, "refresh=1 で 60ms ≥ 50ms なので確認し直す");
  await sleep(130);
  await (await get(w2, "/api/status")).json();
  assert.equal(calls2.length, 48, "キャッシュ期限切れ（130ms ≥ 120ms）");
}
assert.equal(CACHE_TTL_MS, 30000);
assert.equal(MIN_REFRESH_MS, 10000);

// ---- CORS・メソッド・エラー時 JSON ----
{
  const w = createWorker({ fetchImpl: okFetch() });
  const opt = await get(w, "/api/status", {}, { method: "OPTIONS" });
  assert.equal(opt.status, 204);
  assert.equal(opt.headers.get("access-control-allow-origin"), "*");
  assert.equal(opt.headers.get("access-control-allow-methods"), "GET, HEAD, OPTIONS");
  const bad = await post(w, "/api/status");
  assert.equal(bad.status, 405);
  assert.equal(bad.headers.get("allow"), "GET, HEAD, OPTIONS");
  const badJson = await bad.json();
  assert.equal(badJson.error, "method_not_allowed");

  const broken = createWorker({ now: () => { throw new Error("clock broken"); } });
  const res = await get(broken, "/api/status");
  assert.equal(res.status, 500);
  assert.match(res.headers.get("content-type"), /application\/json/);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const err = await res.json();
  assert.equal(err.error, "internal_error");
  assert.ok(err.message);
}

// ---- HTML・静的ファイル・セキュリティヘッダー ----
{
  const res = await get(worker, "/");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
  const csp = res.headers.get("content-security-policy");
  assert.ok(csp.includes("default-src 'none'"));
  assert.ok(csp.includes("script-src 'self'"));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.match(res.headers.get("strict-transport-security"), /max-age=31536000/);
  assert.equal(res.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=()");
  const html = await res.text();
  assert.match(html, /<html lang="ja"/);
  assert.match(html, /<title>システム稼働状況 \| SK<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/status\.sk-hub\.jp\/">/);
  assert.ok(!/name="robots"[^>]*noindex/i.test(html), "通常公開（noindex なし）");
  for (const href of [
    "https://sk-hub.jp/", "https://support.sk-hub.jp/", "https://support.sk-hub.jp/contact/",
    "https://support.sk-hub.jp/?type=news", "https://sk-hub.jp/policies/"
  ]) assert.ok(html.includes('href="' + href + '"'), "導線: " + href);
  assert.match(html, /data-refresh/);
  assert.match(html, /data-groups/);
  assert.match(html, /fonts\.googleapis\.com[^"]*Google\+Sans\+Flex/);
  assert.match(html, /Noto\+Sans\+JP:wght@300/);
  assert.ok(html.includes("--ink:#051766") === false, "CSS は別ファイル");
  // HEAD は本文なし
  const head = await get(worker, "/", {}, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");

  const css = await get(worker, "/style.css");
  assert.equal(css.status, 200);
  assert.match(css.headers.get("content-type"), /^text\/css/);
  const cssText = await css.text();
  assert.ok(cssText.includes("--ink:#051766"));
  assert.ok(cssText.includes("--wash:#e1eff9"));
  assert.ok(cssText.includes("--signal:#3a9fe0"));
  assert.ok(cssText.includes("--mute:#52618f"));
  assert.ok(cssText.includes("--line:#d5deee"));
  assert.ok(cssText.includes("border-radius:28px"));
  assert.ok(cssText.includes("border-radius:24px"));
  assert.ok(!cssText.includes("box-shadow:0 8px"), "影なし");
  assert.ok(cssText.includes("prefers-reduced-motion"));

  const js = await get(worker, "/app.js");
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type"), /^text\/javascript/);
  const jsText = await js.text();
  assert.ok(jsText.includes("REFRESH_MS = 60 * 1000"));
  assert.ok(jsText.includes("COOLDOWN_MS = 30 * 1000"));
  assert.ok(jsText.includes("document.hidden"));
  assert.ok(jsText.includes("/api/status?refresh=1"));

  const fav = await get(worker, "/favicon.svg");
  assert.equal(fav.status, 200);
  assert.match(fav.headers.get("content-type"), /^image\/svg\+xml/);
  assert.match(await fav.text(), /^<svg/);

  const robots = await get(worker, "/robots.txt");
  assert.equal(robots.status, 200);
  assert.match(await robots.text(), /Allow: \//);

  const notFound = await get(worker, "/nope");
  assert.equal(notFound.status, 404);
  assert.match(notFound.headers.get("content-type"), /^text\/html/);
  assert.match(await notFound.text(), /ページが見つかりません/);
  const badPost = await post(worker, "/");
  assert.equal(badPost.status, 405);
}

// ---- 任意の D1（履歴）: 未バインドでも動き、バインド時は days が付く。壊れていても止まらない ----
{
  const rows = [
    { day: "2026-12-21", target: "site", ok: 288, slow: 0, down: 0, sum_ms: 50000, samples: 288 },
    { day: "2026-12-21", target: "nagi", ok: 280, slow: 8, down: 0, sum_ms: 2000, samples: 288 },
    { day: "2026-12-22", target: "site", ok: 100, slow: 1, down: 0, sum_ms: 12000, samples: 101 }
  ];
  const inserted = [];
  const db = {
    prepare(sql) {
      return {
        bind: (...args) => ({
          sql, args,
          run: async () => { inserted.push({ sql, args }); },
          all: async () => ({ results: rows })
        })
      };
    },
    async batch(stmts) { for (const s of stmts) await s.run(); }
  };

  // 未バインド: days なし・エラーなし
  const w1 = createWorker({ fetchImpl: okFetch() });
  const d1 = await (await get(w1, "/api/status")).json();
  assert.equal(d1.groups.flatMap((g) => g.items).some((i) => i.days), false);

  // バインドあり: 読み出しと記録
  const w2 = createWorker({ fetchImpl: okFetch() });
  const d2 = await (await get(w2, "/api/status", { STATUS_DB: db })).json();
  const items2 = d2.groups.flatMap((g) => g.items);
  const site = items2.find((i) => i.id === "site");
  const nagi = items2.find((i) => i.id === "nagi");
  assert.equal(site.days.length, 2);
  assert.equal(site.days[0].avgMs, 174);
  assert.equal(nagi.days[0].slow, 8);
  assert.equal(items2.find((i) => i.id === "malu").days, undefined);
  assert.equal(inserted.length, 16, "16 対象分を記録");
  assert.equal(inserted[0].args[1], "site");
  assert.equal(inserted[0].args.length, 6);

  // 壊れた D1: 表示は続く
  const broken = { prepare() { throw new Error("no such table"); } };
  const w3 = createWorker({ fetchImpl: okFetch() });
  const res3 = await get(w3, "/api/status", { STATUS_DB: broken });
  assert.equal(res3.status, 200);
  const d3 = await res3.json();
  assert.equal(d3.summary.state, "ok");
  assert.equal(d3.groups.flatMap((g) => g.items).some((i) => i.days), false);
}

// ---- 言語の切り替え（?setlang=ja|en・Accept-Language）と空の背景 ----
{
  assert.equal(langFromRequest(new Request("https://status.sk-hub.jp/?setlang=en"), new URL("https://status.sk-hub.jp/?setlang=en")), "en");
  assert.equal(langFromRequest(new Request("https://status.sk-hub.jp/?setlang=ja"), new URL("https://status.sk-hub.jp/?setlang=ja")), "ja");
  assert.equal(langFromRequest(new Request("https://status.sk-hub.jp/?setlang=EN"), new URL("https://status.sk-hub.jp/?setlang=EN")), "en");
  assert.equal(langFromRequest(new Request("https://status.sk-hub.jp/"), new URL("https://status.sk-hub.jp/")), "ja", "指定なしは ja");
  assert.equal(langFromRequest(new Request("https://status.sk-hub.jp/", { headers: { "Accept-Language": "en-US,en;q=0.9" } }), new URL("https://status.sk-hub.jp/")), "en");
  assert.equal(langFromRequest(new Request("https://status.sk-hub.jp/", { headers: { "Accept-Language": "ja-JP,ja;q=0.9,en;q=0.8" } }), new URL("https://status.sk-hub.jp/")), "ja");
  assert.equal(langFromRequest(new Request("https://status.sk-hub.jp/?setlang=ja", { headers: { "Accept-Language": "en-US" } }), new URL("https://status.sk-hub.jp/?setlang=ja")), "ja", "クエリが Accept-Language より優先");
  assert.equal(langFromRequest(new Request("https://status.sk-hub.jp/?setlang=fr"), new URL("https://status.sk-hub.jp/?setlang=fr")), "ja", "未対応の言語は ja");

  const w = createWorker({ fetchImpl: okFetch() });
  // 日本語（既定）
  {
    const res = await get(w, "/?setlang=ja");
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<html lang="ja"[^>]*data-lang="ja"/);
    assert.match(html, /<title>システム稼働状況 \| SK<\/title>/);
    assert.ok(html.includes('data-setlang="ja" aria-pressed="true"'), "JA ボタンが押された状態");
    assert.ok(html.includes('data-setlang="en" aria-pressed="false"'), "EN ボタンがある");
    assert.ok(html.includes(">日本語</button>") && html.includes(">English</button>"), "日本語 / English の表示");
    assert.ok(html.includes("システム稼働状況"), "日本語の見出し");
    assert.ok(html.includes('data-legend') && html.includes('data-hist-note') && html.includes('data-events'), "凡例・履歴・最近の停止の枠");
    assert.ok(html.includes('data-notice'), "お知らせ帯の枠");
    assert.ok(html.includes('class="hero"'), "見出しの帯（空の背景）");
    assert.ok(html.includes("Vary") === false, "Vary はヘッダー");
    assert.equal(res.headers.get("vary"), "Accept-Language");
    assert.ok(!/noindex/i.test(html), "通常公開");
  }
  // 英語（?setlang=en）
  {
    const res = await get(w, "/?setlang=en");
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<html lang="en"[^>]*data-lang="en"/);
    assert.match(html, /<title>System Status \| SK<\/title>/);
    assert.ok(html.includes('data-setlang="en" aria-pressed="true"'), "EN ボタンが押された状態");
    assert.ok(html.includes('data-setlang="ja" aria-pressed="false"'));
    assert.ok(html.includes(">System Status</h1>"), "英語の見出し");
    assert.ok(html.includes("All systems") === false, "状態文言は JS が描く");
    assert.ok(html.includes('property="og:locale" content="en_US"'));
    assert.ok(html.includes('h1 data-i18n="h1"'), "i18n キー付き");
    assert.ok(html.includes(">Home</a>") && html.includes(">Contact</a>"), "英語のフッター");
    assert.ok(!html.includes("システム稼働状況</h1>"), "見出しは日本語でない");
  }
  // Accept-Language が en なら英語で返す
  {
    const res = await get(w, "/", {}, { headers: { "Accept-Language": "en-US,en;q=0.9" } });
    const html = await res.text();
    assert.match(html, /<html lang="en"/);
    assert.match(html, /<title>System Status \| SK<\/title>/);
  }

  // app.js に言語切り替えのしくみ（?setlang・localStorage・navigator.language・replaceState）
  const jsText = await (await get(w, "/app.js")).text();
  assert.ok(jsText.includes("sk_status_lang"), "保存キー");
  assert.ok(jsText.includes("setlang"), "?setlang を読む");
  assert.ok(jsText.includes("navigator.language"), "ブラウザの言語");
  assert.ok(jsText.includes("localStorage"), "localStorage に保存");
  assert.ok(jsText.includes("history.replaceState"), "URL にも保存");
  assert.ok(jsText.includes('data-setlang'), "切り替えボタン");
  // 両言語の文言が app.js に入っている
  assert.ok(jsText.includes("All systems are running normally"));
  assert.ok(jsText.includes("すべてのシステムは正常に動いています"));
  assert.ok(jsText.includes("System Status | SK"));

  // style.css に空の背景（/bg-sky.webp）とシート・凡例・バーの色
  const cssText = await (await get(w, "/style.css")).text();
  assert.ok(cssText.includes("url(/bg-sky.webp)"), "空の背景を CSS で使う");
  assert.ok(cssText.includes("border-radius:28px 28px 0 0"), "空の帯に重ねる白いシート");
  assert.ok(cssText.includes(".lang"), "言語切り替えのスタイル");
  assert.ok(cssText.includes(".legend") && cssText.includes(".events") && cssText.includes(".tip"), "凡例・最近の停止・ツールチップ");
  assert.ok(cssText.includes(".bar.lv-ok") && cssText.includes(".bar.lv-down") && cssText.includes(".bar.lv-none"));

  // /bg-sky.webp は Worker 自身が配る（WebP のマジックバイト・サイズ一致）
  const sky = await get(w, "/bg-sky.webp");
  assert.equal(sky.status, 200);
  assert.equal(sky.headers.get("content-type"), "image/webp");
  assert.match(sky.headers.get("cache-control"), /max-age=86400/);
  const bytes = new Uint8Array(await sky.arrayBuffer());
  assert.equal(bytes.length, SKY_WEBP_BYTES, "埋め込んだ画像のサイズ");
  assert.equal(Buffer.from(bytes.slice(0, 4)).toString("ascii"), "RIFF", "RIFF ヘッダー");
  assert.equal(Buffer.from(bytes.slice(8, 12)).toString("ascii"), "WEBP", "WEBP ヘッダー");
  const skyHead = await get(w, "/bg-sky.webp", {}, { method: "HEAD" });
  assert.equal(skyHead.status, 200);
  assert.equal(await skyHead.text(), "");
  assert.equal((await get(w, "/bg-sky.webp", {}, { method: "POST" })).status, 405);
}

console.log("status worker tests: ALL PASS");
