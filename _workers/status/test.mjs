// node _workers/status/test.mjs
// ステータス Worker の単体テスト（fetch を差し替えて、チェック・キャッシュ・ヘッダー・任意 D1 を確かめる）
import assert from "node:assert/strict";
import worker, { createWorker, CACHE_TTL_MS, MIN_REFRESH_MS, langFromRequest } from "./src/worker.js";
import { GROUPS, TARGETS, SLOW_MS, TIMEOUT_MS } from "./src/targets.js";
import { SKY_WEBP_BYTES } from "./src/sky.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
const MAINT_URL = "https://data.sk-hub.jp/config/maintenance";
const CATEGORIES_URL = "https://data.sk-hub.jp/config/categories";
const isMaint = (url) => String(url) === MAINT_URL;
const isCategories = (url) => String(url) === CATEGORIES_URL;
// KV の config/categories の形（data.sk-hub.jp が KV の値をそのまま JSON で返す）
const categoriesData = (version = 7) => ({ json: "{}", version, updatedAt: 1797692564591, updatedBy: "uid" });
// 監視対象の呼び出しだけ（メンテナンス告知の読み取りを除く）
const targetCalls = (calls) => calls.filter((c) => !isMaint(c.url));
const maintData = (over = {}) => ({
  active: false, close: false, level: "maintenance", message: "", services: [], startsAt: null, endsAt: null,
  updatedAt: 1797692564591, updatedBy: "uid", items: [], ...over
});

function okFetch(calls = []) {
  return async (url, init = {}) => {
    calls.push({ url, init });
    if (isCategories(url)) return json(categoriesData(7));
    if (isMaint(url)) return json(maintData());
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
// 監視先は Cloudflare の新しい基盤（data.sk-hub.jp / auth.sk-hub.jp）へ
const byId = Object.fromEntries(TARGETS.map((t) => [t.id, t]));
assert.equal(byId.database.url, "https://data.sk-hub.jp/health", "データベースは data.sk-hub.jp/health");
assert.equal(byId.database.okStatus, undefined, "database は 200 系だけ正常（401/403 を許さない）");
assert.equal(byId.blocklist.url, "https://data.sk-hub.jp/config/categories", "ブロックリストは data.sk-hub.jp の公開設定");
assert.equal(byId.login.url, "https://auth.sk-hub.jp/health", "ログインは auth.sk-hub.jp/health");
assert.equal(byId.login.link, "https://account.sk-hub.jp/", "ログインのリンク先はアカウント画面のまま");
for (const id of ["database", "blocklist", "login"]) {
  assert.ok(!/firebase|firestore/i.test(byId[id].name + byId[id].desc + byId[id].nameEn + byId[id].descEn), "Firebase の表記なし: " + id);
  assert.ok(!/firebase|firestore/i.test(byId[id].url), "Firebase の URL なし: " + id);
}
assert.ok(byId.database.desc.includes("Cloudflare") && byId.database.descEn.includes("Cloudflare"), "database の説明は Cloudflare");
assert.ok(byId.login.desc.includes("Cloudflare") && byId.login.descEn.includes("Cloudflare"), "login の説明は Cloudflare");
assert.equal(byId.newtab.url, "https://search3958.github.io/newtab/", "newtab（Search3958）は 6-4 まで触らない");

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
  // 全対象に 1 回ずつ、並列に確認した（＋メンテナンス告知の読み取りが 1 回）
  assert.equal(targetCalls(calls).length, 16);
  assert.equal(new Set(targetCalls(calls).map((c) => c.url)).size, 16);
  assert.equal(calls.length, 17, "メンテナンス告知も読む");
  assert.equal(calls.filter((c) => isMaint(c.url)).length, 1);
  const mc = calls.find((c) => isMaint(c.url));
  assert.match(mc.init.headers["User-Agent"], /^SK-Hub-Status\//);
  assert.equal(mc.init.method, "GET");
  assert.ok(mc.init.signal, "タイムアウト用の signal");
  assert.match(targetCalls(calls)[0].init.headers["User-Agent"], /^SK-Hub-Status\//);
  assert.ok(targetCalls(calls)[0].init.signal, "タイムアウト用の signal");
  assert.equal("notice" in data, false, "告知が無いときは notice なし");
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

// ---- HTTP 500 は停止、403 も停止（ヘルスチェックは 200 系だけ正常） ----
{
  const fetchImpl = async (url) => {
    if (String(url).includes("/lab/")) return new Response("error", { status: 503 });
    if (isCategories(url)) return json(categoriesData(1));
    if (String(url) === "https://data.sk-hub.jp/health") return new Response("no auth", { status: 403 });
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
  assert.equal(db.state, "down", "data.sk-hub.jp/health の 403 は停止扱い");
  assert.equal(db.status, 403);
  assert.equal(data.summary.state, "down");
  assert.equal(data.summary.down, 2);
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
    if (isCategories(url)) return json(categoriesData(1));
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
  assert.equal(targetCalls(calls).length, 16, "1 回目");
  await (await get(w, "/api/status")).json();
  assert.equal(targetCalls(calls).length, 16, "キャッシュから返る");
  await new Promise((r) => setTimeout(r, 20));
  // refresh=1 でも 10 秒（MIN_REFRESH_MS）未満は確認し直さない
  const resRefresh = await get(w, "/api/status?refresh=1");
  assert.equal(resRefresh.headers.get("cache-control"), "no-store");
  await resRefresh.json();
  assert.equal(targetCalls(calls).length, 16, "refresh=1 でも最短間隔まではキャッシュ");
  // 決めた時間をテスト用に短くして確かめる
  const calls2 = [];
  const w2 = createWorker({ fetchImpl: okFetch(calls2), cacheTtlMs: 120, minRefreshMs: 50 });
  await (await get(w2, "/api/status")).json();
  assert.equal(targetCalls(calls2).length, 16);
  await sleep(60);
  await (await get(w2, "/api/status")).json();
  assert.equal(targetCalls(calls2).length, 16, "キャッシュ有効（60ms < 120ms）");
  await (await get(w2, "/api/status?refresh=1")).json();
  assert.equal(targetCalls(calls2).length, 32, "refresh=1 で 60ms ≥ 50ms なので確認し直す");
  await sleep(130);
  await (await get(w2, "/api/status")).json();
  assert.equal(targetCalls(calls2).length, 48, "キャッシュ期限切れ（130ms ≥ 120ms）");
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

// ---- メンテナンス告知（data.sk-hub.jp/config/maintenance）との連動 ----
{
  const NOW = 1798700000000; // 固定の「いま」（2026-12-31 ごろ）
  const baseFetch = (maint) => async (url, init = {}) => {
    if (isMaint(url)) {
      if (typeof maint === "function") return maint(url, init);
      return json(maint);
    }
    if (isCategories(url)) return json(categoriesData(7));
    return new Response("ok", { status: 200 });
  };
  // シナリオごとに新しい Worker（キャッシュを持たない）で 1 回だけ確認する
  const run = async (maint, opts = {}) => {
    const calls = [];
    const f = baseFetch(maint);
    const w = createWorker({ fetchImpl: (url, init) => { calls.push({ url, init }); return f(url, init); }, now: () => NOW, ...opts });
    const res = await get(w, "/api/status");
    const data = await res.json();
    return { res, data, calls };
  };
  const msg = "12月31日 22時からメンテナンスを行います。この間、ログインが使えません。";
  const item = (over = {}) => ({
    id: "m1", active: true, close: true, level: "maintenance", message: msg, services: [],
    startsAt: NOW - 3600 * 1000, endsAt: NOW + 3600 * 1000, ...over
  });
  const doc = (items, lead = items[0] || {}) => ({
    items, updatedAt: NOW - 1000, updatedBy: "uid",
    active: !!lead.active, close: !!lead.close, level: lead.level || "maintenance", message: lead.message || "",
    services: lead.services || [], startsAt: lead.startsAt ?? null, endsAt: lead.endsAt ?? null
  });

  // 1) メンテナンス中（有効期間内）… notice が出る。確認結果本体は普通に返る
  {
    const it = item();
    const { res, data, calls } = await run(doc([it]));
    assert.equal(res.status, 200);
    assert.equal(data.summary.state, "ok", "告知があっても確認結果は普通");
    assert.equal(data.summary.ok, 16);
    assert.deepEqual(data.notice, { level: "maintenance", message: msg, startsAt: it.startsAt, endsAt: it.endsAt });
    assert.equal(calls.filter((c) => isMaint(c.url)).length, 1, "data.sk-hub.jp を 1 回読む");
    const mc = calls.find((c) => isMaint(c.url));
    assert.equal(mc.init.headers.Accept, "application/json");
    // 同じ Worker の 2 回目（キャッシュ）にも notice が乗る
    const w2 = createWorker({ fetchImpl: baseFetch(doc([it])), now: () => NOW });
    const d1 = await (await get(w2, "/api/status")).json();
    const d2 = await (await get(w2, "/api/status")).json();
    assert.deepEqual(d1.notice, d2.notice);
  }

  // 2) 終了済み（endsAt が過去）… 出さない
  {
    const { data } = await run(doc([item({ endsAt: NOW - 1 })]));
    assert.equal("notice" in data, false, "終わった告知は出さない");
  }
  // 3) 開始前（startsAt が未来）… 出さない
  {
    const { data } = await run(doc([item({ startsAt: NOW + 1 })]));
    assert.equal("notice" in data, false, "まだの告知は出さない");
  }
  // 4) 出していない（active: false）… 出さない
  {
    const off = item({ active: false });
    const { data } = await run(doc([off], off));
    assert.equal("notice" in data, false);
  }
  // 5) items が空配列（告知なし）… 出さない。上に古い写しがあっても見ない（assets/maintenance.js の list() と同じ）
  {
    const { data } = await run({ ...doc([item()]), items: [] });
    assert.equal("notice" in data, false, "items が空なら告知なし");
  }
  // 6) startsAt/endsAt が無い（ずっと出している）… 期間の制限なしで出る
  {
    const it = item({ startsAt: null, endsAt: null });
    const { data } = await run(doc([it]));
    assert.deepEqual(data.notice, { level: "maintenance", message: msg, startsAt: null, endsAt: null });
  }
  // 7) 古い形（items がない。全体が 1 件）… 出る。services は絞らない（稼働状況はいつも出すページ）
  {
    const old = { active: true, close: false, level: "warning", message: "障害が起きています", services: ["malu"], startsAt: null, endsAt: null };
    const { data } = await run(old);
    assert.deepEqual(data.notice, { level: "warning", message: "障害が起きています", startsAt: null, endsAt: null });
  }
  // 8) close だけで message が空 … 閉じる画面と同じ文を入れて出す
  {
    const it = item({ message: "" });
    const { data } = await run(doc([it]));
    assert.equal(data.notice.level, "maintenance");
    assert.equal(data.notice.message, "ご不便をおかけしてすみません。終わるまで、しばらくお待ちください。");
  }
  // 9) 複数あるとき … 有効なものだけ。レベルは maintenance > warning > info、同じなら items の順
  {
    const info = item({ id: "i1", level: "info", message: "復旧しました", close: false });
    const warn = item({ id: "w1", level: "warning", message: "障害が起きています", close: false });
    const offMaint = item({ id: "x1", active: false });
    const maint = item({ id: "m2", message: "メンテナンス中です（2件目）" });
    const expired = item({ id: "e1", endsAt: NOW - 10 });
    const { data } = await run(doc([info, warn, offMaint, expired, maint]));
    assert.equal(data.notice.level, "maintenance");
    assert.equal(data.notice.message, "メンテナンス中です（2件目）");
    // maintenance が無ければ warning
    const r2 = await run(doc([info, warn]));
    assert.equal(r2.data.notice.level, "warning");
    assert.equal(r2.data.notice.message, "障害が起きています");
    // 同じレベルなら先頭
    const m1 = item({ id: "m3", message: "先頭のメンテ" });
    const r3 = await run(doc([info, m1, maint]));
    assert.equal(r3.data.notice.message, "先頭のメンテ");
    // 知らないレベルは info 扱い
    const r4 = await run(doc([item({ level: "bogus", message: "謎の告知" })]));
    assert.equal(r4.data.notice.level, "info");
  }
  // 10) data.sk-hub.jp の障害 … ステータスページ本体は壊れない（200・確認結果あり・notice なし）
  {
    const cases = [
      ["通信エラー", () => { throw new TypeError("network down"); }],
      ["HTTP 500", () => new Response("error", { status: 500 })],
      ["HTTP 404", () => new Response("{\"error\":\"not-found\"}", { status: 404 })],
      ["壊れた JSON", () => new Response("<html>oops</html>", { status: 200 })],
      ["想定外の形（配列）", () => json([{ active: true, message: "x" }])],
      ["想定外の形（null）", () => json(null)]
    ];
    for (const [label, fn] of cases) {
      const { res, data } = await run(fn);
      assert.equal(res.status, 200, label);
      assert.equal(data.summary.state, "ok", label + ": 確認結果は普通");
      assert.equal(data.groups.flatMap((g) => g.items).length, 16, label);
      assert.equal("notice" in data, false, label + ": notice なし");
    }
    // タイムアウト（返ってこない）でも全体を待たせず、notice なしで返す
    const started = Date.now();
    const { res, data } = await run(() => new Promise(() => {}), { maintenanceTimeoutMs: 40 });
    const elapsed = Date.now() - started;
    assert.equal(res.status, 200);
    assert.equal(data.summary.ok, 16, "告知がタイムアウトしても確認結果は ok");
    assert.equal("notice" in data, false);
    assert.ok(elapsed < 1500, "告知のタイムアウトで打ち切る elapsed=" + elapsed);
    // 監視対象が落ちていても告知は出る
    const wDown = createWorker({
      fetchImpl: async (url) => {
        if (isMaint(url)) return json(doc([item()]));
        if (String(url).includes("/lab/")) return new Response("error", { status: 503 });
        if (isCategories(url)) return json(categoriesData(1));
        return new Response("ok", { status: 200 });
      },
      now: () => NOW
    });
    const dDown = await (await get(wDown, "/api/status")).json();
    assert.equal(dDown.summary.state, "down");
    assert.equal(dDown.notice.level, "maintenance", "監視対象の障害と告知は別");
  }
}

console.log("status worker tests: ALL PASS");
