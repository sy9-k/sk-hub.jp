// node support/articles.test.mjs
// サポート記事の読み込み（support/articles.js）の 2 段構成（Cloudflare D1 の /api/articles → 予備の articles.json）を、
// 小さなブラウザもどき（window・sessionStorage・fetch）の上で実際に動かして確かめる。外部通信なし。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, "articles.js"), "utf8");

function boot(fetchImpl, hostname = "support.sk-hub.jp") {
  const calls = [];
  const storage = new Map();
  const sessionStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)); },
    removeItem: (k) => { storage.delete(k); }
  };
  const window = {};
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return fetchImpl(String(url), init);
  };
  const context = vm.createContext({ window, document: {}, location: { hostname }, sessionStorage, fetch });
  vm.runInContext(SRC, context, { filename: "support/articles.js" });
  return { SK: window.SKArticles, calls, storage };
}

const res = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const article = (id, extra = {}) => ({ id, order: 1, type: "guide", date: "2026-12-01", category: "MALU", title: "記事 " + id, summary: "", body: [{ p: "本文" }], ...extra });
const isFirestore = (url) => /firestore|firebase|googleapis/i.test(url);
// VM の中の配列はこのファイルの配列と別の世界なので、外の配列に写してから比べる
const ids = (out) => Array.from(out.articles, (a) => a.id);

// 公開している形
{
  const { SK } = boot(async () => res({ articles: [] }));
  assert.equal(SK.ARTICLES_API, "/api/articles", "support.sk-hub.jp では同じ場所の /api/articles");
  for (const name of ["load", "clearCache", "parseBody", "bodyToText", "renderBody", "inline", "fromJson", "fromCloudflare"]) {
    assert.equal(typeof SK[name], "function", name);
  }
}

// 1) Cloudflare（/api/articles）が返れば、それを使う。articles.json は読まない
{
  const { SK, calls } = boot(async (url) => {
    if (url === "/api/articles") return res({ articles: [article("cf-1")] });
    return res({ articles: [article("json-1")] });
  });
  const out = await SK.load();
  assert.deepEqual(ids(out), ["cf-1"], "Cloudflare D1 の記事を使う");
  assert.deepEqual(calls.map((c) => c.url), ["/api/articles"], "articles.json は読まない");
}

// 2) Cloudflare が落ちていたら、予備の articles.json を読む（Firestore には取りに行かない）
{
  const { SK, calls } = boot(async (url) => {
    if (url === "/api/articles") return res({ error: "server" }, 500);
    if (url === "/support/articles.json") return res({ articles: [article("json-1")] });
    throw new Error("unexpected: " + url);
  });
  const out = await SK.load();
  assert.deepEqual(ids(out), ["json-1"], "予備の articles.json から読む");
  assert.deepEqual(calls.map((c) => c.url), ["/api/articles", "/support/articles.json"]);
  assert.equal(calls.some((c) => isFirestore(c.url)), false, "Firestore は呼ばない");
}

// 3) Cloudflare が空配列・形が違う・JSON でないときも articles.json へ
for (const [label, response] of [
  ["空配列", () => res({ articles: [] })],
  ["形が違う", () => res({ items: [] })],
  ["JSON でない", () => new Response("<html>oops</html>", { status: 200 })]
]) {
  const { SK, calls } = boot(async (url) => {
    if (url === "/api/articles") return response();
    if (url === "/support/articles.json") return res({ articles: [article("json-2")] });
    throw new Error("unexpected: " + url);
  });
  const out = await SK.load();
  assert.deepEqual(ids(out), ["json-2"], label + ": 予備の articles.json");
  assert.deepEqual(calls.map((c) => c.url), ["/api/articles", "/support/articles.json"], label);
  assert.equal(calls.some((c) => isFirestore(c.url)), false, label + ": Firestore は呼ばない");
}

// 4) 両方だめなら空の記事（例外にしない）
{
  const { SK, calls } = boot(async (url) => {
    if (url === "/api/articles") throw new TypeError("network down");
    if (url === "/support/articles.json") return res({ error: "not-found" }, 404);
    throw new Error("unexpected: " + url);
  });
  const out = await SK.load();
  assert.equal(out.articles.length, 0, "記事は空");
  assert.equal(out.categories.length, 0, "カテゴリも空");
  assert.equal(calls.some((c) => isFirestore(c.url)), false);
}

// 5) 同じタブでは 5 分間はキャッシュを使う。clearCache で読み直す
{
  let n = 0;
  const { SK, calls } = boot(async () => res({ articles: [article("cf-" + (++n))] }));
  await SK.load();
  await SK.load();
  assert.equal(calls.length, 1, "2 回目はキャッシュ");
  SK.clearCache();
  const again = await SK.load();
  assert.equal(calls.length, 2, "clearCache のあとは読み直す");
  assert.equal(ids(again)[0], "cf-2");
}

// 6) ソースに Firestore の参照が残っていない（Phase 6-3 で撤去済み）
assert.ok(!/firestore|firebase|runQuery/i.test(SRC), "Firestore の参照なし");
assert.ok(!/fromHub|fromFirestore/.test(SRC), "Firestore 読み込みの関数なし");

console.log("support articles tests: ALL PASS");
