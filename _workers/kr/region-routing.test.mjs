// node _workers/kr/region-routing.test.mjs
// 地域の設定（assets/regions.js と src/worker.js）が一致していることと、地域版の Worker のルーティングを確かめる。
// 外部通信はしない（GitHub Pages への fetch を、このリポジトリのファイルを返すものに差し替える）。
// HTMLRewriter は Node にないので、この Worker が使う選択子・操作（要素の消去・属性・head への追加・title の文字）だけを真似た小さなものを用意する。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const require = createRequire(import.meta.url);
const CFG = require("../../assets/regions.js");

// ---------- 小さな HTMLRewriter（テスト用）----------
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

function parseHTML(html) {
  const root = { type: "root", children: [], attrs: [], removed: false };
  const stack = [root];
  const parent = () => stack[stack.length - 1];
  const add = (node) => { node.parent = parent(); parent().children.push(node); return node; };
  let i = 0;
  const lower = html.toLowerCase();
  while (i < html.length) {
    if (html.startsWith("<!--", i)) {
      const j = html.indexOf("-->", i + 2);
      const end = j < 0 ? html.length : j + 3;
      add({ type: "comment", value: html.slice(i, end) });
      i = end;
      continue;
    }
    if (html[i] === "<") {
      if (html[i + 1] === "!") {
        const j = html.indexOf(">", i);
        add({ type: "raw", value: html.slice(i, j + 1) });
        i = j + 1;
        continue;
      }
      if (html[i + 1] === "/") {
        const j = html.indexOf(">", i);
        const name = html.slice(i + 2, j).trim().toLowerCase();
        for (let k = stack.length - 1; k > 0; k--) {
          if (stack[k].tag === name) { stack.length = k; break; }
        }
        i = j + 1;
        continue;
      }
      let j = i + 1, q = null;
      while (j < html.length) {
        const c = html[j];
        if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === ">") break;
        j++;
      }
      const raw = html.slice(i + 1, j);
      const selfClose = raw.trimEnd().endsWith("/");
      const body = selfClose ? raw.trimEnd().slice(0, -1) : raw;
      const m = /^([a-zA-Z][\w-]*)([\s\S]*)$/.exec(body);
      const tag = m[1].toLowerCase();
      const attrs = [];
      const attrRe = /([^\s=/"']+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let am;
      while ((am = attrRe.exec(m[2]))) attrs.push([am[1].toLowerCase(), am[3] ?? am[4] ?? am[5] ?? ""]);
      const node = add({ type: "element", tag, attrs, children: [], removed: false });
      i = j + 1;
      if (!VOID.has(tag) && !selfClose) {
        if (tag === "script" || tag === "style") {
          const close = lower.indexOf(`</${tag}`, i);
          const end = close < 0 ? html.length : close;
          if (end > i) node.children.push({ type: "text", value: html.slice(i, end) });
          i = end;
          continue;
        }
        stack.push(node);
      }
      continue;
    }
    const next = html.indexOf("<", i);
    const end = next < 0 ? html.length : next;
    add({ type: "text", value: html.slice(i, end) });
    i = end;
  }
  return root;
}

function parseSelector(selector) {
  const m = /^([a-zA-Z][\w-]*)?((?:\[[^\]]+\])+)$/.exec(selector);
  if (!m) {
    if (/^[a-zA-Z][\w-]*$/.test(selector)) return { tag: selector.toLowerCase(), conds: [] };
    throw new Error("mock HTMLRewriter: 未対応の選択子 " + selector);
  }
  const conds = [];
  for (const c of m[2].matchAll(/\[([\w-]+)(?:(\^=|\$=|=)(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g)) {
    conds.push({ name: c[1].toLowerCase(), op: c[2] || null, value: c[3] ?? c[4] ?? c[5] ?? null });
  }
  return { tag: m[1] ? m[1].toLowerCase() : null, conds };
}

function matches(node, sel) {
  if (node.type !== "element") return false;
  if (sel.tag && node.tag !== sel.tag) return false;
  return sel.conds.every((c) => {
    const a = node.attrs.find((x) => x[0] === c.name);
    if (!a) return false;
    if (!c.op) return true;
    if (c.op === "=") return a[1] === c.value;
    if (c.op === "^=") return a[1].startsWith(c.value);
    if (c.op === "$=") return a[1].endsWith(c.value);
    return false;
  });
}

function markInjected(node) {
  node.injected = true;
  if (node.children) node.children.forEach(markInjected);
}

class El {
  constructor(node) { this.node = node; this.tagName = node.tag.toUpperCase(); }
  getAttribute(name) { const a = this.node.attrs.find((x) => x[0] === name.toLowerCase()); return a ? a[1] : null; }
  setAttribute(name, value) {
    name = name.toLowerCase();
    const a = this.node.attrs.find((x) => x[0] === name);
    if (a) a[1] = String(value); else this.node.attrs.push([name, String(value)]);
  }
  removeAttribute(name) { name = name.toLowerCase(); this.node.attrs = this.node.attrs.filter((x) => x[0] !== name); }
  remove() { this.node.removed = true; }
  // append / prepend で入れた HTML は、HTMLRewriter と同じく、ほかの選択子では処理しない
  prepend(html) { for (const c of parseHTML(html).children) { c.parent = this.node; markInjected(c); this.node.children.unshift(c); } }
  append(html) { for (const c of parseHTML(html).children) { c.parent = this.node; markInjected(c); this.node.children.push(c); } }
}

function serialize(node) {
  if (node.type === "root") return node.children.map(serialize).join("");
  if (node.removed) return "";
  if (node.type === "text" || node.type === "comment" || node.type === "raw") return node.value;
  const attrs = node.attrs.map(([k, v]) => ` ${k}="${String(v).replace(/"/g, "&quot;")}"`).join("");
  if (VOID.has(node.tag)) return `<${node.tag}${attrs}>`;
  return `<${node.tag}${attrs}>` + node.children.map(serialize).join("") + `</${node.tag}>`;
}

class MockHTMLRewriter {
  constructor() { this.rules = []; }
  on(selector, handler) { this.rules.push({ sel: parseSelector(selector), handler, selector }); return this; }
  transform(res) {
    return (async () => {
      const html = await res.text();
      const tree = parseHTML(html);
      const visit = (node) => {
        for (const child of [...node.children]) {
          if (child.type !== "element" || child.injected) continue;
          for (const rule of this.rules) {
            if (!matches(child, rule.sel)) continue;
            if (rule.handler.element) rule.handler.element(new El(child));
            if (rule.handler.text && child.tag === "title") {
              // Worker の title の扱い（文字を集めて、最後に 1 回 replace）に合わせる
              const texts = child.children.filter((c) => c.type === "text");
              let replaced = null, removed = false;
              const ctx = {};
              texts.forEach((t, k) => {
                const chunk = {
                  text: t.value,
                  get lastInTextNode() { return k === texts.length - 1; },
                  remove() { removed = true; },
                  replace(s) { ctx.replacement = s; }
                };
                rule.handler.text(chunk);
              });
              if (ctx.replacement != null) {
                child.children = [{ type: "text", value: ctx.replacement }];
              } else if (removed) {
                child.children = child.children.filter((c) => c.type !== "text");
              }
            }
          }
          if (child.removed) continue;
          visit(child);
        }
      };
      visit(tree);
      return new Response(serialize(tree), { status: res.status, headers: res.headers });
    })();
  }
}

// ---------- Worker（テスト用に内部の定義も export する）----------
const workerSource = fs.readFileSync(path.join(HERE, "src/worker.js"), "utf8") +
  "\nexport { ORIGIN, EEA, PRODUCTS, PRODUCT_PATHS, PRODUCT_CATEGORY, PRODUCT_NAMES, MIRROR, REGIONS, ORDER, DESC, hiddenProducts, blockedProductFor, hreflangTags, regionForCountry };\n";
const W = await import("data:text/javascript;base64," + Buffer.from(workerSource).toString("base64"));
const worker = W.default;

// ---------- fetch（GitHub Pages のかわりに、このリポジトリのファイルを返す）----------
function readRepo(pathname) {
  let p = decodeURIComponent(pathname);
  if (p.endsWith("/")) p += "index.html";
  const fp = path.join(REPO, p);
  if (!fp.startsWith(REPO) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) return null;
  const ext = path.extname(p);
  const type = ext === ".html" ? "text/html; charset=utf-8" : ext === ".js" ? "text/javascript; charset=utf-8"
    : ext === ".css" ? "text/css; charset=utf-8" : ext === ".json" ? "application/json" : ext === ".xml" ? "application/xml" : "application/octet-stream";
  return new Response(fs.readFileSync(fp), { status: 200, headers: { "Content-Type": type } });
}

let fetchCalls = 0;
async function stubFetch(input) {
  const urlStr = typeof input === "string" ? input : input.url;
  const u = new URL(urlStr);
  fetchCalls++;
  // office.sk-hub.jp の配信元（GitHub Pages）のかわり。そのまま通ったことが分かるように 200 で返す
  if (u.hostname === "office.sk-hub.jp") return new Response("office", { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
  if (u.origin !== "https://sk-hub.jp") return new Response("not found", { status: 404 });
  return readRepo(u.pathname) || new Response("not found", { status: 404, headers: { "Content-Type": "text/html" } });
}

const originalFetch = globalThis.fetch;
globalThis.fetch = stubFetch;
globalThis.HTMLRewriter = MockHTMLRewriter;

async function call(url, { country = "", headers = {}, method = "GET" } = {}) {
  const request = {
    url: new URL(url, "https://sk-hub.jp").toString(),
    method,
    headers: new Headers({ "User-Agent": "Mozilla/5.0 (test)", Accept: "text/html", ...headers }),
    cf: { country }
  };
  const res = await worker.fetch(request, {});
  return res;
}

const ALL = ["nagi", "toolbox", "systems", "invites", "study", "office", "plus", "malu", "y-filter", "yeorm"];
const REG_CODES = ["kr", "cn", "tw", "eu", "global"];

try {
  // ===== 1. 設定の一致（assets/regions.js と src/worker.js）=====
  const srcNorm = (s) => s.replace(/\\\//g, "/");
  assert.equal(W.ORIGIN, CFG.origin, "ORIGIN");
  assert.deepEqual(W.ORDER, CFG.order, "ORDER");
  assert.deepEqual(W.PRODUCTS, CFG.products, "PRODUCTS");
  assert.deepEqual(W.EEA, CFG.eea, "EEA");
  assert.deepEqual(Object.fromEntries(Object.entries(W.PRODUCT_PATHS).map(([k, v]) => [k, srcNorm(v.source)])), CFG.productPaths, "PRODUCT_PATHS");
  assert.deepEqual(W.PRODUCT_CATEGORY, CFG.productCategory, "PRODUCT_CATEGORY");
  assert.deepEqual(W.PRODUCT_NAMES, CFG.productNames, "PRODUCT_NAMES");
  assert.deepEqual(W.MIRROR.map((r) => srcNorm(r.source)), CFG.mirror, "MIRROR");
  assert.deepEqual(W.DESC, CFG.desc, "DESC");
  assert.deepEqual(W.REGIONS, CFG.regions, "REGIONS");
  for (const code of CFG.order) {
    assert.deepEqual([...W.hiddenProducts(W.REGIONS[code])].sort(), [...CFG.hiddenProducts(code)].sort(), `hiddenProducts ${code}`);
  }
  console.log("ok: assets/regions.js と worker.js の定義が一致");

  // ===== 2. 新しいルール（地域ごとの公開プロダクト・言語）=====
  assert.deepEqual(CFG.regions.jp.products, ALL, "JP は全プロダクト");
  assert.deepEqual(CFG.regions.kr.products, ALL, "KR は JP と同じ全プロダクト");
  assert.deepEqual(CFG.regions.cn.products, ["nagi", "toolbox", "yeorm"], "CN");
  for (const code of ["tw", "eu", "global"]) assert.deepEqual(CFG.regions[code].products, ["nagi", "toolbox", "systems", "yeorm"], code);
  assert.deepEqual(CFG.regions.cn.langs, ["zh-CN", "en"]);
  assert.deepEqual(CFG.regions.tw.langs, ["zh-TW", "en"]);
  assert.deepEqual(CFG.regions.eu.langs, ["en"]);
  assert.deepEqual(CFG.regions.global.langs, ["en", "ja"]);
  assert.deepEqual(CFG.regions.kr.langs, ["ko", "en", "ja"]);
  assert.deepEqual(CFG.regions.jp.langs, ["ja", "en", "ko"]);
  assert.equal(CFG.regions.cn.dropGoogle, true);
  for (const code of CFG.order) {
    assert.deepEqual(Object.keys(CFG.regions[code].names).sort(), ["en", "ja", "ko", "zh-CN", "zh-TW"], `names ${code}`);
  }
  // 地域の名前が 5 言語に分かれている（EU が日本語のまま、になっていない）
  assert.notEqual(CFG.regions.eu.names.ja, CFG.regions.eu.names.en);
  assert.equal(CFG.regionName("eu", "en"), "Europe (EEA, UK, Switzerland)");
  assert.equal(CFG.regionName("eu", "ko"), "유럽(EEA·영국·스위스)");
  console.log("ok: 地域ごとの公開プロダクトと言語");

  // ===== 3. プロダクトの URL × 6 地域 =====
  // product: null はどの地域でも出さないプロダクトではないページ
  const CASES = [
    ["/", null],
    ["/products/", null],
    ["/policies/", null],
    ["/updates/", null],
    ["/brand/", null],
    ["/credits/", null],
    ["/products/nagi/", "nagi"],
    ["/nagi/", "nagi"],
    ["/products/toolbox/", "toolbox"],
    ["/toolbox/", "toolbox"],
    ["/sk-hub-systems/", "systems"],
    ["/account/", "systems"],
    ["/products/study/", "study"],
    ["/study/", "study"],
    ["/plans/study/", "study"],
    ["/products/office/", "office"],
    ["/office/", "office"],
    ["/plus/", "plus"],
    ["/products/malu/", "malu"],
    ["/dictionary/", "malu"],
    ["/products/y-filter/", "y-filter"],
    ["/y-filter/", "y-filter"],
    ["/plans/y-filter/", "y-filter"],
    ["/lab/", "yeorm"],
    ["/qr-prj/", "yeorm"],
    ["/smart-dash/", "yeorm"],
    ["/lyrics/", "yeorm"],
    ["/waiting/", "invites"],
    ["/account/invites/", "invites"]
  ];
  // plus は JP/KR だけ、yeorm は全地域 OK、study / office は JP/KR だけ
  for (const [p, product] of CASES) {
    assert.equal(CFG.blockedProduct("jp", p), null, `jp: ${p} は出している`);
    assert.equal(CFG.isBlocked("kr", p), false, `kr: ${p} は全プロダクトなので出している`);
    if (product) {
      for (const code of ["cn", "tw", "eu", "global"]) {
        const allowed = CFG.regions[code].products.includes(product);
        assert.equal(CFG.isBlocked(code, p), !allowed, `${code}: ${p}`);
      }
    }
  }
  for (const code of ["jp", "kr"]) {
    for (const p of ["/plus/", "/products/study/", "/products/office/", "/study/", "/office/", "/plans/study/", "/plans/y-filter/"]) {
      assert.equal(CFG.blockedProduct(code, p), null, `${code}: ${p}`);
    }
  }
  for (const code of ["cn", "tw", "eu", "global"]) {
    for (const p of ["/plus/", "/products/study/", "/study/", "/plans/study/", "/products/office/", "/office/", "/plans/y-filter/"]) {
      assert.ok(CFG.blockedProduct(code, p), `${code}: ${p} は塞ぐ`);
    }
    for (const p of ["/products/nagi/", "/products/toolbox/", "/lab/", "/qr-prj/", "/smart-dash/", "/lyrics/"]) {
      assert.equal(CFG.blockedProduct(code, p), null, `${code}: ${p} は yeorm など出しているもの`);
    }
  }
  assert.equal(CFG.blockedProduct("cn", "/sk-hub-systems/"), "systems");
  assert.equal(CFG.blockedProduct("cn", "/account/"), "systems");
  assert.equal(CFG.blockedProduct("tw", "/sk-hub-systems/"), null);
  assert.equal(CFG.blockedProduct("tw", "/products/study/"), "study");
  assert.equal(CFG.blockedProduct("eu", "/products/office/"), "office");
  assert.equal(CFG.blockedProduct("global", "/plus/"), "plus");
  assert.equal(CFG.blockedProduct("cn", "/products/office/"), "office");
  console.log("ok: プロダクトの URL の可否（plus=JP/KR, yeorm=全地域, study/office=JP/KR）");

  // ===== 4. 地域のパスのルーティング（/<地域>/…）=====
  let checked = 0;
  for (const code of REG_CODES) {
    const r = CFG.regions[code];
    for (const [p, product] of CASES) {
      const allowed = !product || r.products.includes(product);
      const res = await call(`https://sk-hub.jp/${code}${p}`);
      if (!allowed) {
        assert.equal(res.status, 302, `${code}${p} は案内ページへ 302`);
        const loc = res.headers.get("Location");
        const expectProduct = CFG.blockedProduct(code, p);
        assert.equal(loc, `https://sk-hub.jp/${code}/unavailable/?product=${expectProduct}`, `${code}${p} → 案内ページ`);
        assert.ok(loc && !loc.endsWith(`/${code}/`), `${code}${p} は無言でトップへ飛ばさない`);
      } else if (p === "/") {
        assert.equal(res.status, 200, `${code}/ は 200`);
        const html = await res.text();
        assert.ok(html.includes(`window.SK_REGION=${JSON.stringify(code)}`), `${code}/ に SK_REGION`);
      } else if (CFG.isMirror(p)) {
        assert.equal(res.status, 200, `${code}${p} は MIRROR のページなので 200（実際: ${res.status} ${res.headers.get("Location") || ""}）`);
        const html = await res.text();
        assert.ok(html.includes(`window.SK_REGION=${JSON.stringify(code)}`), `${code}${p} に SK_REGION`);
      } else {
        // アプリ・ログインが要るページは sk-hub.jp の同じページへ（?hl=<言語>）。案内ページではない
        assert.equal(res.status, 302, `${code}${p} は 302`);
        const loc = res.headers.get("Location") || "";
        assert.ok(!loc.includes("/unavailable/"), `${code}${p} は出しているので案内にしない: ${loc}`);
        assert.ok(loc.startsWith(`https://sk-hub.jp${p}`), `${code}${p} → ${loc}`);
        assert.equal(new URL(loc).searchParams.get("hl"), r.lang, `${code}${p} に hl=${r.lang}`);
      }
      checked++;
    }
  }
  console.log(`ok: 地域のパスのルーティング（5 地域 × ${CASES.length} URL = ${checked}）`);

  // ===== 5. 案内ページ（/unavailable/）は 302 のあと 200 で返り、リダイレクトのループがない =====
  const BLOCKED = [
    ["cn", "/products/study/", "study", "zh-CN"],
    ["cn", "/plus/", "plus", "zh-CN"],
    ["tw", "/products/study/", "study", "zh-TW"],
    ["tw", "/plus/", "plus", "zh-TW"],
    ["eu", "/products/study/", "study", "en"],
    ["eu", "/products/office/", "office", "en"],
    ["global", "/products/study/", "study", "en"]
  ];
  for (const [code, p, pid, lang] of BLOCKED) {
    const first = await call(`https://sk-hub.jp/${code}${p}`);
    assert.equal(first.status, 302, `${code}${p}`);
    const loc = first.headers.get("Location");
    assert.equal(loc, `https://sk-hub.jp/${code}/unavailable/?product=${pid}`, `${code}${p} → 案内`);
    const res = await call(loc);
    assert.equal(res.status, 200, `${loc} は 200（ループしない）`);
    assert.equal(res.headers.get("Location"), null);
    const html = await res.text();
    assert.ok(html.includes("data-unavail"), "案内ページの本文がある");
    assert.ok(html.includes(`window.SK_REGION=${JSON.stringify(code)}`), "地域の印");
    // タイトルと説明文を地域の言語にしてある（辞書）
    const dictSrc = fs.readFileSync(path.join(REPO, `assets/i18n/${lang}.js`), "utf8");
    const dict = JSON.parse(dictSrc.slice(dictSrc.indexOf("{")).replace(/;\s*$/, ""));
    const t = dict["この地域では提供されていません | SK"];
    assert.ok(html.includes(`<title>${t}</title>`), `${code} の案内のタイトル: ${t}`);
    assert.ok(html.includes(`<meta name="description" content="${dict["お住まいの地域では提供されていない SK のサービスについてのご案内。"]}">`), `${code} の説明文`);
    assert.ok(/<meta name="robots" content="noindex">/.test(html), "noindex");
  }
  // /kr/unavailable/ は KR に無いプロダクトがないので、直接開いたときも 200（ループなし）
  {
    const res = await call("https://sk-hub.jp/kr/unavailable/?product=study");
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes("data-unavail"));
    assert.ok(html.includes("<title>이 지역에서는 제공되지 않습니다 | SK</title>"), "KR は韓国語のタイトル");
    const hls = [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(hls.map((x) => x[0]).sort(), ["ja", "ko", "x-default"]);
    assert.equal(hls.filter((x) => x[0] === "ja").length, 1, "ja は 1 本");
    assert.ok(!html.includes('hreflang="zh-CN"'), "もとの HTML の zh-CN の hreflang は残らない");
  }
  console.log("ok: /unavailable/ の案内ページ（5 言語・noindex・ループなし）");

  // ===== 6. hreflang が二重にならない =====
  const hlOf = (html) => [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map((m) => m[1]);
  const expectHl = { kr: ["ko", "ja", "x-default"], cn: ["zh-CN", "ja", "x-default"], tw: ["zh-TW", "ja", "x-default"], eu: ["ja", "x-default"], global: ["ja", "x-default"] };
  for (const code of REG_CODES) {
    for (const p of ["/", "/products/", "/updates/"]) {
      const res = await call(`https://sk-hub.jp/${code}${p}`);
      assert.equal(res.status, 200, `${code}${p}`);
      const html = await res.text();
      const hls = hlOf(html);
      assert.deepEqual([...hls].sort(), [...expectHl[code]].sort(), `${code}${p} の hreflang: ${hls.join(",")}`);
      assert.equal(new Set(hls).size, hls.length, `${code}${p} に重複なし`);
      // もとの sk-hub.jp の hreflang（ja / ko / zh-CN / zh-TW / x-default の 5 本）は消えている
      if (code !== "kr") assert.ok(!hls.includes("ko"), `${code}${p} に ko は出ない`);
      if (code !== "cn") assert.ok(!hls.includes("zh-CN"), `${code}${p} に zh-CN は出ない`);
      if (code !== "tw") assert.ok(!hls.includes("zh-TW"), `${code}${p} に zh-TW は出ない`);
    }
  }
  // 元の HTML（build が hreflang 5 本を入れているページ）に、地域版の出力が重複しない
  {
    const baseHtml = fs.readFileSync(path.join(REPO, "products/index.html"), "utf8");
    assert.equal((baseHtml.match(/hreflang="/g) || []).length, 5, "元の HTML には 5 本ある");
    const krHtml = await (await call("https://sk-hub.jp/kr/products/")).text();
    assert.equal((krHtml.match(/hreflang="/g) || []).length, 3, "地域版では 3 本（重複なし）");
  }
  console.log("ok: hreflang の重複なし");

  // ===== 7. data-product="plus" / yeorm の出し分け（HTML の中身）=====
  {
    const krHtml = await (await call("https://sk-hub.jp/kr/")).text();
    assert.ok(krHtml.includes('data-product="plus"'), "KR は SK+ を出す");
    assert.ok(krHtml.includes('data-product="yeorm"'), "KR は yeorm を出す");
    assert.ok(krHtml.includes('data-product="systems"'), "KR は SK Hub Systems を出す");
    assert.ok(!krHtml.includes('data-product="lab"'), "旧 lab の印は残っていない");
    const twHtml = await (await call("https://sk-hub.jp/tw/")).text();
    assert.ok(!twHtml.includes('data-product="plus"'), "TW は SK+ の要素を消す");
    assert.ok(twHtml.includes('data-product="yeorm"'), "TW は yeorm を出す");
    assert.ok(twHtml.includes('data-product="systems"'), "TW は SK Hub Systems を出す");
    assert.ok(!twHtml.includes('data-product="study"'), "TW は SK Study の要素を消す");
    assert.ok(!twHtml.includes('data-product="malu"'), "TW は MALU の要素を消す");
    assert.ok(!twHtml.includes('data-product="y-filter"'), "TW は Y-FILTER. の要素を消す");
    const cnHtml = await (await call("https://sk-hub.jp/cn/")).text();
    assert.ok(!cnHtml.includes('data-product="plus"'), "CN は SK+ を消す");
    assert.ok(!cnHtml.includes('data-product="systems"'), "CN は SK Hub Systems（アカウント）を消す");
    assert.ok(!cnHtml.includes('data-product="study"'), "CN は SK Study を消す");
    assert.ok(cnHtml.includes('data-product="yeorm"'), "CN は yeorm を出す");
    assert.ok(cnHtml.includes('data-product="nagi"'), "CN は Nagi を出す");
    assert.ok(cnHtml.includes('data-product="toolbox"'), "CN は SK's Toolbox を出す");
    // 中国は Google Fonts・アナリティクスを読まない
    assert.ok(!cnHtml.includes('/assets/fonts.js'), "CN は fonts.js を外す");
    assert.ok(!cnHtml.includes('/assets/analytics.js'), "CN は analytics.js を外す");
  }
  console.log("ok: data-product の出し分け（plus・yeorm・systems・study など）");

  // ===== 8. /plus/ は JP/KR だけ、/products/study/ は JP/KR だけ =====
  {
    const krPlus = await call("https://sk-hub.jp/kr/plus/");
    assert.equal(krPlus.status, 200, "KR は /plus/ を見られる（MIRROR）");
    await krPlus.text();
    for (const code of ["cn", "tw", "eu", "global"]) {
      const res = await call(`https://sk-hub.jp/${code}/plus/`);
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("Location"), `https://sk-hub.jp/${code}/unavailable/?product=plus`);
    }
    const krStudy = await call("https://sk-hub.jp/kr/products/study/");
    assert.equal(krStudy.status, 200);
    await krStudy.text();
    const twStudy = await call("https://sk-hub.jp/tw/products/study/");
    assert.equal(twStudy.status, 302);
    assert.equal(twStudy.headers.get("Location"), "https://sk-hub.jp/tw/unavailable/?product=study");
  }
  console.log("ok: /plus/ と /products/study/ の出し分け");

  // ===== 9. apexHost（その国の人が sk-hub.jp を開いたとき）=====
  {
    // 日本（または国が不明）は、何もしない
    const jp = await call("https://sk-hub.jp/products/study/", { country: "JP" });
    assert.equal(jp.status, 200, "JP はそのまま");
    const unknown = await call("https://sk-hub.jp/products/study/", { country: "XX" });
    assert.equal(unknown.status, 200, "国が不明（XX）はそのまま");
    const tor = await call("https://sk-hub.jp/products/study/", { country: "T1" });
    assert.equal(tor.status, 200, "Tor（T1）はそのまま");
    // Global（JP / KR / CN / TW / EU 以外。US・AU・SG など）:
    //   出さないプロダクトのページへ直アクセスしたときだけ /global/unavailable/?product=<id> へ案内する
    for (const [country, p, pid] of [
      ["US", "/study/", "study"], ["US", "/products/study/", "study"], ["AU", "/plans/study/", "study"],
      ["SG", "/office/", "office"], ["US", "/products/office/", "office"], ["CA", "/plus/", "plus"],
      ["US", "/y-filter/", "y-filter"], ["US", "/plans/y-filter/", "y-filter"], ["US", "/dictionary/", "malu"],
      ["AU", "/waiting/", "invites"], ["US", "/account/invites/", "invites"], ["US", "/products/y-filter/", "y-filter"]
    ]) {
      const res = await call("https://sk-hub.jp" + p, { country });
      assert.equal(res.status, 302, `${country}: ${p} は案内へ 302`);
      assert.equal(res.headers.get("Location"), `https://sk-hub.jp/global/unavailable/?product=${pid}`, `${country}: ${p} → /global/unavailable/`);
    }
    //   Global でも、トップ / や公開中のページ（Nagi・Toolbox・Systems など）は素通り（勝手に移さない）
    for (const p of ["/", "/products/", "/products/nagi/", "/products/toolbox/", "/sk-hub-systems/", "/account/", "/about/", "/policies/", "/updates/", "/brand/", "/credits/", "/lab/"]) {
      for (const country of ["US", "AU"]) {
        const res = await call("https://sk-hub.jp" + p, { country });
        assert.equal(res.status, 200, `${country}: ${p} は素通り（200）`);
        assert.equal(res.headers.get("Location"), null, `${country}: ${p} は移さない`);
        await res.text();
      }
    }
    //   Global でも、?site=jp（日本を選んだ人）とボットには何もしない
    const usJp = await call("https://sk-hub.jp/products/study/", { country: "US", headers: { Cookie: "sk_site=jp" } });
    assert.equal(usJp.status, 200, "US でも site=jp はそのまま");
    const usBot = await call("https://sk-hub.jp/products/study/", { country: "US", headers: { "User-Agent": "Googlebot/2.1" } });
    assert.equal(usBot.status, 200, "US でもボットはそのまま");
    //   Global の案内先（/global/unavailable/?product=office）は 200 で返る（ループしない）
    {
      const res = await call("https://sk-hub.jp/global/unavailable/?product=office");
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.ok(html.includes("data-unavail"));
    }
    // 韓国: 読むページは /kr の同じページへ。全プロダクトなので案内にはしない
    const kr = await call("https://sk-hub.jp/products/study/", { country: "KR" });
    assert.equal(kr.status, 302);
    assert.equal(kr.headers.get("Location"), "https://sk-hub.jp/kr/products/study/");
    const krPlus = await call("https://sk-hub.jp/plus/", { country: "KR" });
    assert.equal(krPlus.headers.get("Location"), "https://sk-hub.jp/kr/plus/");
    // 台湾: SK Study は出していない → その地域の専用の案内ページ
    const tw = await call("https://sk-hub.jp/products/study/", { country: "TW" });
    assert.equal(tw.status, 302);
    assert.equal(tw.headers.get("Location"), "https://sk-hub.jp/tw/unavailable/?product=study");
    // 中国: SK+ は出していない → 案内ページ
    const cn = await call("https://sk-hub.jp/plus/", { country: "CN" });
    assert.equal(cn.status, 302);
    assert.equal(cn.headers.get("Location"), "https://sk-hub.jp/cn/unavailable/?product=plus");
    // ドイツ（EU）: SK Study は出していない → /eu/unavailable/
    const eu = await call("https://sk-hub.jp/products/office/", { country: "DE" });
    assert.equal(eu.status, 302);
    assert.equal(eu.headers.get("Location"), "https://sk-hub.jp/eu/unavailable/?product=office");
    const euOk = await call("https://sk-hub.jp/products/nagi/", { country: "DE" });
    assert.equal(euOk.headers.get("Location"), "https://sk-hub.jp/eu/products/nagi/");
    // 台湾で Nagi のアプリ（MIRROR でない）は、そのまま
    const twNagi = await call("https://sk-hub.jp/nagi/", { country: "TW" });
    assert.equal(twNagi.status, 200);
    // アカウント（/account/）は systems のある地域では地域サイトへ、ない CN は案内へ
    const twAccount = await call("https://sk-hub.jp/account/", { country: "TW" });
    assert.equal(twAccount.headers.get("Location"), "https://sk-hub.jp/tw/account/");
    const cnAccount = await call("https://sk-hub.jp/account/", { country: "CN" });
    assert.equal(cnAccount.headers.get("Location"), "https://sk-hub.jp/cn/unavailable/?product=systems");
    // 以前のサブドメインは 301 で新しいパスへ
    const old = await call("https://kr.sk-hub.jp/products/study/");
    assert.equal(old.status, 301);
    assert.equal(old.headers.get("Location"), "https://sk-hub.jp/kr/products/study/");
  }
  console.log("ok: apexHost（その国の人が sk-hub.jp を開いたとき）");

  // ===== 10. 国コード → 地域（regionForCountry）=====
  {
    assert.equal(W.regionForCountry("JP"), "", "JP は日本（空）");
    assert.equal(W.regionForCountry(""), "", "空は日本（空）");
    assert.equal(W.regionForCountry("XX"), "", "XX は日本（空）");
    assert.equal(W.regionForCountry("T1"), "", "T1 は日本（空）");
    assert.equal(W.regionForCountry("KR"), "kr");
    assert.equal(W.regionForCountry("CN"), "cn");
    for (const c of ["TW", "HK", "MO"]) assert.equal(W.regionForCountry(c), "tw", c);
    for (const c of ["DE", "FR", "GB", "CH", "IS", "NO"]) assert.equal(W.regionForCountry(c), "eu", c);
    for (const c of ["US", "CA", "AU", "SG", "NZ", "BR", "IN", "ZA"]) assert.equal(W.regionForCountry(c), "global", c);
    assert.equal(W.regionForCountry("us"), "global", "小文字でも global");
    assert.equal(W.regionForCountry("J"), "", "1 文字は空");
    assert.equal(W.regionForCountry("123"), "", "国コードでないものは空");
  }
  console.log("ok: regionForCountry（JP/空/XX/T1 は素通り、KR/CN/TW/EU はその地域、それ以外の 2 文字は global）");

  // ===== 11. office.sk-hub.jp（SK Hub Office の別サブドメイン）=====
  {
    for (const country of ["JP", "KR", "", "XX", "T1"]) {
      const res = await call("https://office.sk-hub.jp/", { country });
      assert.equal(res.status, 200, `office ${country || "空"} はそのまま通す`);
      assert.equal(await res.text(), "office");
    }
    // CN / TW / EU / Global は、日本と同じパスの案内（/<地域>/unavailable/?product=office）へ 302
    for (const [country, region] of [["CN", "cn"], ["TW", "tw"], ["HK", "tw"], ["MO", "tw"], ["DE", "eu"], ["GB", "eu"], ["US", "global"], ["AU", "global"], ["SG", "global"]]) {
      for (const p of ["/", "/doc/", "/sheet/", "/slide/"]) {
        const res = await call("https://office.sk-hub.jp" + p, { country });
        assert.equal(res.status, 302, `${country}: office${p} は 302`);
        assert.equal(res.headers.get("Location"), `https://sk-hub.jp/${region}/unavailable/?product=office`, `${country}: office${p} → /${region}/unavailable/`);
      }
    }
    // 案内先は 200 で返る（ループしない）
    for (const region of ["cn", "tw", "eu", "global"]) {
      const res = await call(`https://sk-hub.jp/${region}/unavailable/?product=office`);
      assert.equal(res.status, 200, `${region} の office 案内は 200`);
      const html = await res.text();
      assert.ok(html.includes("data-unavail"), `${region} の案内ページの本文`);
    }
    // 静的アセット・共通の部品は 302 しない（同じく Global の国でも）
    for (const p of ["/shared/office.js", "/shared/office.css", "/doc/app.js", "/sw.js", "/manifest.json", "/icons/office-logo.png", "/assets/site.js", "/frameworks/x.js"]) {
      for (const country of ["US", "CN"]) {
        const res = await call("https://office.sk-hub.jp" + p, { country });
        assert.equal(res.status, 200, `${country}: アセット ${p} は通す`);
        await res.text();
      }
    }
    // ?site=jp（日本を選んだ人）・ボット・スクリプトの fetch（Sec-Fetch-Mode: cors）・GET/HEAD 以外は通す
    const jpCookie = await call("https://office.sk-hub.jp/", { country: "US", headers: { Cookie: "sk_site=jp" } });
    assert.equal(jpCookie.status, 200, "site=jp は通す");
    const bot = await call("https://office.sk-hub.jp/", { country: "US", headers: { "User-Agent": "Googlebot/2.1" } });
    assert.equal(bot.status, 200, "ボットは通す");
    const cors = await call("https://office.sk-hub.jp/", { country: "US", headers: { "Sec-Fetch-Mode": "cors", Accept: "*/*" } });
    assert.equal(cors.status, 200, "Sec-Fetch-Mode: cors は通す");
    const json = await call("https://office.sk-hub.jp/", { country: "US", headers: { Accept: "application/json" } });
    assert.equal(json.status, 200, "Accept: application/json は通す");
    const post = await call("https://office.sk-hub.jp/", { country: "US", method: "POST" });
    assert.equal(post.status, 200, "POST は通す");
    // ブラウザのページ遷移（Sec-Fetch-Mode: navigate）は 302
    const nav = await call("https://office.sk-hub.jp/", { country: "US", headers: { "Sec-Fetch-Mode": "navigate" } });
    assert.equal(nav.status, 302);
    assert.equal(nav.headers.get("Location"), "https://sk-hub.jp/global/unavailable/?product=office");
  }
  console.log("ok: office.sk-hub.jp（JP/KR は通り、CN/TW/EU/Global は /<地域>/unavailable/?product=office へ。アセット・site=jp・ボットは通す）");

  // ===== 12. 地域の sitemap は、その地域で出すページだけ =====
  {
    const tw = await (await call("https://sk-hub.jp/tw/sitemap.xml")).text();
    assert.ok(tw.includes("<loc>https://sk-hub.jp/tw/products/nagi/</loc>"), "TW の sitemap に Nagi");
    assert.ok(!tw.includes("/tw/products/study/"), "TW の sitemap に SK Study はない");
    assert.ok(!tw.includes("/tw/plus/"), "TW の sitemap に SK+ はない");
    const kr = await (await call("https://sk-hub.jp/kr/sitemap.xml")).text();
    assert.ok(kr.includes("<loc>https://sk-hub.jp/kr/products/study/</loc>"), "KR の sitemap に SK Study");
    assert.ok(kr.includes("<loc>https://sk-hub.jp/kr/plus/</loc>"), "KR の sitemap に SK+");
    assert.ok(kr.includes('hreflang="ko" href="https://sk-hub.jp/kr/"'));
  }
  console.log("ok: 地域の sitemap");
} finally {
  globalThis.fetch = originalFetch;
  delete globalThis.HTMLRewriter;
}

console.log("region-routing: all tests passed");
