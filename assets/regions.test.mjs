// node assets/regions.test.mjs
// 地域の共通設定（assets/regions.js）の判定と、lang/lang.js・assets/brand/lang-dialog.js・assets/region-hint.js・
// unavailable/unavailable.js の現在地域の判定・ページを保った地域の切り替えを、小さな DOM の上で実際に動かして確かめる。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const require = createRequire(import.meta.url);
const CFG = require("./regions.js");

const LANGS = [
  { code: "ja", name: "日本語" }, { code: "en", name: "English" }, { code: "zh-CN", name: "简体中文" },
  { code: "zh-TW", name: "繁體中文" }, { code: "ko", name: "한국어" }
];

// ---------- 小さな DOM（テスト用）----------
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

function decodeEntities(s) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

function parseFragment(html) {
  const root = { type: "root", children: [] };
  const stack = [root];
  const parent = () => stack[stack.length - 1];
  let i = 0;
  while (i < html.length) {
    if (html.startsWith("<!--", i)) { const j = html.indexOf("-->", i + 2); i = j < 0 ? html.length : j + 3; continue; }
    if (html[i] === "<") {
      if (html[i + 1] === "/") {
        const j = html.indexOf(">", i);
        const name = html.slice(i + 2, j).trim().toLowerCase();
        for (let k = stack.length - 1; k > 0; k--) if (stack[k].tag === name) { stack.length = k; break; }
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
      const node = { type: "element", tag, attrs, children: [], parent: parent() };
      parent().children.push(node);
      i = j + 1;
      if (!VOID.has(tag) && !selfClose) stack.push(node);
      continue;
    }
    const next = html.indexOf("<", i);
    const end = next < 0 ? html.length : next;
    parent().children.push({ type: "text", value: html.slice(i, end), parent: parent() });
    i = end;
  }
  return root.children;
}

function matchSimple(node, sel) {
  sel = sel.trim();
  let rest = sel;
  const tagM = /^[a-zA-Z][\w-]*/.exec(rest);
  if (tagM) { if (node.tag !== tagM[0].toLowerCase()) return false; rest = rest.slice(tagM[0].length); }
  const re = /(\.([\w-]+))|(\[([\w-]+)(?:(\^=|\$=|=)(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\])/g;
  let consumed = 0, m;
  while ((m = re.exec(rest))) {
    if (m[1]) {
      if (!(node.attrs.find((a) => a[0] === "class")?.[1] || "").split(/\s+/).includes(m[2])) return false;
    } else {
      const a = node.attrs.find((x) => x[0] === m[4].toLowerCase());
      if (!a) return false;
      const op = m[5], val = m[6] ?? m[7] ?? m[8] ?? "";
      if (op === "=" && a[1] !== val) return false;
      if (op === "^=" && !a[1].startsWith(val)) return false;
      if (op === "$=" && !a[1].endsWith(val)) return false;
    }
    consumed += m[0].length;
  }
  return consumed === rest.length;
}
function matchSel(node, selector) {
  if (!node || node.type !== "element") return false;
  return selector.split(",").some((part) => matchSimple(node, part));
}

function createEnv(bodyHtml, { url = "https://sk-hub.jp/", cookie = "" } = {}) {
  const wrappers = new WeakMap();
  const listeners = new WeakMap();
  const docListeners = {};

  function wrap(node) {
    if (node.type === "text") return node;
    if (wrappers.has(node)) return wrappers.get(node);
    const el = new El(node);
    wrappers.set(node, el);
    return el;
  }

  class El {
    constructor(node) {
      this.node = node;
      this.disabled = false;
      this.value = "";
      this.hidden = node.attrs.some((a) => a[0] === "hidden");
      const self = this;
      this.dataset = new Proxy({}, {
        get(_, p) { const v = self.getAttribute("data-" + String(p).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())); return v == null ? undefined : v; },
        set(_, p, v) { self.setAttribute("data-" + String(p).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()), String(v)); return true; }
      });
    }
    get tagName() { return this.node.tag.toUpperCase(); }
    get href() { return this.getAttribute("href") || ""; }
    set href(v) { this.setAttribute("href", v); }
    getAttribute(n) { const a = this.node.attrs.find((x) => x[0] === n.toLowerCase()); return a ? a[1] : null; }
    setAttribute(n, v) {
      n = n.toLowerCase();
      const a = this.node.attrs.find((x) => x[0] === n);
      if (a) a[1] = String(v); else this.node.attrs.push([n, String(v)]);
    }
    hasAttribute(n) { return this.node.attrs.some((x) => x[0] === n.toLowerCase()); }
    removeAttribute(n) { this.node.attrs = this.node.attrs.filter((x) => x[0] !== n.toLowerCase()); }
    get className() { return this.getAttribute("class") || ""; }
    set className(v) { this.setAttribute("class", v); }
    get classList() {
      const self = this;
      const list = () => self.className.split(/\s+/).filter(Boolean);
      return {
        add(...c) { const s = new Set(list()); c.forEach((x) => s.add(x)); self.className = [...s].join(" "); },
        remove(...c) { self.className = list().filter((x) => !c.includes(x)).join(" "); },
        contains(c) { return list().includes(c); },
        toggle(c, force) { const on = force === undefined ? !list().includes(c) : !!force; if (on) this.add(c); else this.remove(c); return on; }
      };
    }
    get parentNode() { return this.node.parent && this.node.parent.type === "element" ? wrap(this.node.parent) : null; }
    get children() { return this.node.children.filter((c) => c.type === "element").map(wrap); }
    appendChild(child) { child.node.parent = this.node; this.node.children.push(child.node); return child; }
    append(...items) { for (const it of items) { if (it && it.node) this.appendChild(it); else this.node.children.push({ type: "text", value: String(it), parent: this.node }); } }
    remove() { if (this.node.parent) { this.node.parent.children = this.node.parent.children.filter((c) => c !== this.node); this.node.parent = null; } }
    get textContent() { return this.node.children.map((c) => c.type === "text" ? decodeEntities(c.value) : c.type === "element" ? wrap(c).textContent : "").join(""); }
    set textContent(v) { this.node.children = v === "" || v == null ? [] : [{ type: "text", value: String(v), parent: this.node }]; }
    get innerHTML() { return this.node.children.map((c) => c.type === "text" ? c.value : serialize(c)).join(""); }
    set innerHTML(html) { const kids = parseFragment(String(html)); kids.forEach((k) => { k.parent = this.node; }); this.node.children = kids; }
    addEventListener(type, fn) { let m = listeners.get(this.node); if (!m) { m = {}; listeners.set(this.node, m); } (m[type] ||= []).push(fn); }
    dispatch(type, ev) { const m = listeners.get(this.node); (m?.[type] || []).forEach((fn) => fn(ev)); }
    focus() { document.activeElement = this; }
    matches(sel) { return matchSel(this.node, sel); }
    closest(sel) { let cur = this; while (cur) { if (cur.matches(sel)) return cur; cur = cur.parentNode; } return null; }
    querySelectorAll(sel) {
      const out = [];
      const visit = (n) => { for (const c of n.children) { if (c.type !== "element") continue; if (matchSel(c, sel)) out.push(wrap(c)); visit(c); } };
      visit(this.node);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  function serialize(node) {
    if (node.type === "text") return node.value;
    const attrs = node.attrs.map(([k, v]) => ` ${k}="${String(v)}"`).join("");
    if (VOID.has(node.tag)) return `<${node.tag}${attrs}>`;
    return `<${node.tag}${attrs}>${node.children.map(serialize).join("")}</${node.tag}>`;
  }

  const docRoot = { type: "root", children: [], parent: null };
  const htmlNode = { type: "element", tag: "html", attrs: [], children: [], parent: docRoot };
  const headNode = { type: "element", tag: "head", attrs: [], children: [], parent: htmlNode };
  const bodyNode = { type: "element", tag: "body", attrs: [], children: [], parent: htmlNode };
  htmlNode.children.push(headNode, bodyNode);
  docRoot.children.push(htmlNode);
  const bodyKids = parseFragment(bodyHtml);
  bodyKids.forEach((k) => { k.parent = bodyNode; bodyNode.children.push(k); });

  const u = new URL(url);
  const loc = { origin: u.origin, hostname: u.hostname, pathname: u.pathname, search: u.search, hash: u.hash, href: u.toString(), replace(h) { this.href = h; } };
  const store = new Map();
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const root = wrap(htmlNode);
  const document = {
    documentElement: root,
    head: wrap(headNode),
    body: wrap(bodyNode),
    referrer: "",
    activeElement: null,
    cookie,
    createElement(tag) { const n = { type: "element", tag: tag.toLowerCase(), attrs: [], children: [], parent: null }; return wrap(n); },
    querySelector(sel) { return root.querySelector(sel) || wrap(bodyNode).querySelector(sel); },
    querySelectorAll(sel) { return [...wrap(bodyNode).querySelectorAll(sel)]; },
    addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
    title: ""
  };
  function fireDocument(type, ev) { (docListeners[type] || []).forEach((fn) => fn(ev)); }
  function click(target) {
    const ev = { target, defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, preventDefault() { this.defaultPrevented = true; } };
    fireDocument("click", ev);
    if (target && target.node && !ev.defaultPrevented) target.dispatch("click", ev);
    return ev;
  }
  function clickEl(el) {
    const ev = { target: el, defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, preventDefault() { this.defaultPrevented = true; } };
    el.dispatch("click", ev);
    return ev;
  }
  return { document, location: loc, localStorage, history: { length: 1, back() {}, replaceState() {}, state: null }, fireDocument, click, clickEl, bodyEl: wrap(bodyNode), rootEl: root, store };
}

function runScript(env, relPath, extra = {}) {
  const sandbox = {
    document: env.document,
    location: env.location,
    localStorage: env.localStorage,
    history: env.history,
    URL, URLSearchParams,
    console,
    SK_REGION_CONFIG: CFG,
    ...extra
  };
  sandbox.window = sandbox;
  sandbox.top = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(REPO, relPath), "utf8"), sandbox, { filename: relPath });
  return sandbox;
}

const TZ = (tz) => ({ DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: tz }) }) });

// ===================== 1. 共通設定の判定 =====================
assert.equal(CFG.regionFromPath("/kr/"), "kr");
assert.equal(CFG.regionFromPath("/kr"), "kr");
assert.equal(CFG.regionFromPath("/krx/"), "jp");
assert.equal(CFG.regionFromPath("/global/products/"), "global");
assert.equal(CFG.regionFromPath("/"), "jp");
assert.equal(CFG.stripRegion("/kr/products/study/"), "/products/study/");
assert.equal(CFG.stripRegion("/kr"), "/");
assert.equal(CFG.stripRegion("/kr/"), "/");
assert.equal(CFG.stripRegion("/"), "/");

// いまの地域: window.SK_REGION を先に見る。なければパス
assert.equal(CFG.regionForPage("kr", "/anywhere/"), "kr");
assert.equal(CFG.regionForPage(undefined, "/tw/products/"), "tw");
assert.equal(CFG.regionForPage("", "/eu/"), "eu");
assert.equal(CFG.regionForPage("xx", "/global/"), "global");
assert.equal(CFG.regionForPage(undefined, "/about/"), "jp");

// 同じページを保つか（MIRROR のページで、切替先の地域でも出しているもの）
const KEEP = [
  ["/", true, true, true, true, true, true],
  ["/products/", true, true, true, true, true, true],
  ["/products/study/", true, true, false, false, false, false],
  ["/products/office/", true, true, false, false, false, false],
  ["/products/nagi/", true, true, true, true, true, true],
  ["/products/toolbox/", true, true, true, true, true, true],
  ["/products/malu/", true, true, false, false, false, false],
  ["/products/y-filter/", true, true, false, false, false, false],
  ["/policies/", true, true, true, true, true, true],
  ["/updates/", true, true, true, true, true, true],
  ["/brand/", true, true, true, true, true, true],
  ["/credits/", true, true, true, true, true, true],
  ["/sk-hub-systems/", true, true, false, true, true, true],
  ["/account/", true, true, false, true, true, true],
  ["/waiting/", true, true, false, false, false, false],
  ["/account/invites/", true, true, false, false, false, false],
  ["/plus/", true, true, false, false, false, false],
  ["/plans/study/", true, true, false, false, false, false],
  ["/about/", false, false, false, false, false, false],
  ["/nagi/", false, false, false, false, false, false],
  ["/unavailable/", false, false, false, false, false, false]
];
const ORDER = CFG.order;
for (const [p, ...expects] of KEEP) {
  ORDER.forEach((code, i) => assert.equal(CFG.shouldKeepPage(code, p), expects[i], `shouldKeepPage(${code}, ${p})`));
}
// switchURL: 同じページを保つ／落とす、言語の引き継ぎ、日本の site=jp
assert.equal(CFG.switchURL("jp", "en", "/products/study/"), "https://sk-hub.jp/products/study/?setlang=en&nohint=1&site=jp");
assert.equal(CFG.switchURL("kr", "en", "/products/study/"), "https://sk-hub.jp/kr/products/study/?setlang=en&nohint=1");
assert.equal(CFG.switchURL("cn", "zh-CN", "/products/study/"), "https://sk-hub.jp/cn/?setlang=zh-CN&nohint=1");
assert.equal(CFG.switchURL("tw", "zh-TW", "/products/"), "https://sk-hub.jp/tw/products/?setlang=zh-TW&nohint=1");
assert.equal(CFG.switchURL("tw", "zh-TW", "/about/"), "https://sk-hub.jp/tw/?setlang=zh-TW&nohint=1");
assert.equal(CFG.switchURL("eu", "en", "/sk-hub-systems/"), "https://sk-hub.jp/eu/sk-hub-systems/?setlang=en&nohint=1");
assert.equal(CFG.switchURL("cn", "en", "/sk-hub-systems/"), "https://sk-hub.jp/cn/?setlang=en&nohint=1");
assert.equal(CFG.switchURL("tw", "zh-TW", "/unavailable/?product=study"), "https://sk-hub.jp/tw/?setlang=zh-TW&nohint=1");
assert.equal(CFG.switchURL("kr", "ko", "/"), "https://sk-hub.jp/kr/?setlang=ko&nohint=1");
assert.equal(CFG.switchURL("kr", "ko", "/products/study/?x=1#h"), "https://sk-hub.jp/kr/products/study/?x=1&setlang=ko&nohint=1#h");
console.log("ok: 共通設定の判定（現在地域・ページ維持・switchURL）");

// ===================== 2. lang/lang.js（/lang/ のページ）=====================
function langCardHtml() {
  const langs = { jp: ["ja", "en", "ko"], kr: ["ko", "en", "ja"], cn: ["zh-CN", "en"], tw: ["zh-TW", "en"], eu: ["en"], global: ["en", "ja"] };
  let h = '<div data-lang-card>';
  for (const code of ORDER) h += `<button class="loc-card" data-loc="${code}"></button><div class="loc-panel" data-panel="${code}"></div>`;
  for (const code of ORDER) for (const l of langs[code]) h += `<button class="loc-link" data-loc="${code}" data-lang="${l}"></button>`;
  h += "</div><a data-lang-back></a>";
  return h;
}
function runLang({ next, skRegion, lang = "ko", stored = "ko", hostname = "sk-hub.jp" }) {
  const env = createEnv(langCardHtml(), { url: "https://" + hostname + "/lang/?next=" + encodeURIComponent(next) });
  const calls = [];
  const ski = { lang, stored: () => stored, setLang: (l, n) => calls.push([l, n]) };
  const sb = runScript(env, "lang/lang.js", { SKI18N: ski, SK_REGION: skRegion });
  const btn = (loc, l) => env.document.querySelector(`.loc-link[data-loc="${loc}"][data-lang="${l}"]`);
  return { env, sb, calls, btn, ski };
}
{
  // next が /kr/… なら、いまの地域は kr（パスで判定）。いまの言語 kr の ko に印
  const t = runLang({ next: "/kr/products/study/" });
  assert.ok(t.btn("kr", "ko").getAttribute("aria-current") === "true", "kr の ko が現在");
  assert.equal(t.btn("kr", "ko").classList.contains("is-current"), true);
  // 同じ地域の別の言語 → localStorage の言語を変えて同じページへ（戻り先は /kr/products/study/）
  t.env.click(t.btn("kr", "en"));
  assert.deepEqual(t.calls, [["en", "/kr/products/study/"]]);
  // 別の地域（日本）へ → jp は SK Study を出しているので同じページを保つ
  t.env.click(t.btn("jp", "en"));
  assert.equal(t.env.location.href, "https://sk-hub.jp/products/study/?setlang=en&nohint=1&site=jp");
  // 別の地域（中国）へ → cn は SK Study を出していないのでトップへ
  t.env.click(t.btn("cn", "zh-CN"));
  assert.equal(t.env.location.href, "https://sk-hub.jp/cn/?setlang=zh-CN&nohint=1");
  // 台湾へ（SK Hub Systems は出している）→ 同じページを保つ
  const t2 = runLang({ next: "/kr/sk-hub-systems/" });
  t2.env.click(t2.btn("tw", "zh-TW"));
  assert.equal(t2.env.location.href, "https://sk-hub.jp/tw/sk-hub-systems/?setlang=zh-TW&nohint=1");
  // 台湾へ（/waiting/ は出していない）→ トップへ
  const t3 = runLang({ next: "/kr/waiting/" });
  t3.env.click(t3.btn("tw", "zh-TW"));
  assert.equal(t3.env.location.href, "https://sk-hub.jp/tw/?setlang=zh-TW&nohint=1");
  // /about/ は MIRROR でないので、どの地域へ移ってもその地域のトップ
  const t4 = runLang({ next: "/kr/about/" });
  t4.env.click(t4.btn("tw", "zh-TW"));
  assert.equal(t4.env.location.href, "https://sk-hub.jp/tw/?setlang=zh-TW&nohint=1");
  // /updates/ はどの地域にもあるので保つ
  const t5 = runLang({ next: "/kr/updates/" });
  t5.env.click(t5.btn("eu", "en"));
  assert.equal(t5.env.location.href, "https://sk-hub.jp/eu/updates/?setlang=en&nohint=1");
  // /unavailable/ は切り替えた先のトップへ
  const t6 = runLang({ next: "/kr/unavailable/?product=study" });
  t6.env.click(t6.btn("jp", "ja"));
  assert.equal(t6.env.location.href, "https://sk-hub.jp/?setlang=ja&nohint=1&site=jp");
  // window.SK_REGION があれば、そちらを優先（ここは /lang/ のページなのでふつう無いが）
  const t7 = runLang({ next: "/", skRegion: "tw", lang: "zh-TW", stored: "zh-TW" });
  assert.equal(t7.btn("tw", "zh-TW").getAttribute("aria-current"), "true");
  // 手元（localhost）では地域を切り替えず、言語だけ
  const t8 = runLang({ next: "/kr/products/study/", hostname: "localhost" });
  t8.env.click(t8.btn("jp", "en"));
  assert.deepEqual(t8.calls, [["en", "/kr/products/study/"]]);
}
console.log("ok: /lang/（lang/lang.js）の現在地域と切り替え先");

// ===================== 3. lang-dialog.js（ダイアログ）=====================
function runDialog({ url, skRegion, lang = "ko", stored = "ko" }) {
  const env = createEnv('<a data-lang-link href="/lang/">言語</a>', { url });
  const calls = [];
  const ski = { LANGS, lang, stored: () => stored, setLang: (l, n) => calls.push([l, n]) };
  runScript(env, "assets/brand/lang-dialog.js", { SKI18N: ski, SK_REGION: skRegion });
  const anchor = env.document.querySelector("a[data-lang-link]");
  env.click(anchor);
  const back = env.document.body.querySelector(".lg-back");
  assert.ok(back, "ダイアログが開く");
  const clickOn = (el) => back.dispatch("click", { target: el });
  function pick(region, language) {
    clickOn(back.querySelector('[data-k="r"]').querySelector(`.lg-opt[data-v="${region}"]`));
    if (language) clickOn(back.querySelector('[data-k="l"]').querySelector(`.lg-opt[data-v="${language}"]`));
    clickOn(back.querySelector(".lg-ok"));
  }
  return { env, back, calls, pick, clickOn, ski };
}
{
  // いまの地域の判定はパスから（/kr/ → 大韓民国）。EU の名前は言語ごと
  const t = runDialog({ url: "https://sk-hub.jp/kr/products/study/", skRegion: undefined, lang: "ko", stored: "ko" });
  assert.equal(t.back.querySelector('[data-k="r"]').querySelector(".lg-btn").textContent, "대한민국");
  const namesKo = t.back.querySelector('[data-k="r"]').querySelectorAll(".lg-opt").map((e) => e.textContent);
  assert.ok(namesKo.includes("유럽(EEA·영국·스위스)"), "EU の名前が韓国語: " + namesKo.join(" | "));
  assert.ok(!namesKo.some((n) => n.includes("英国・スイス")), "日本語の EU 名は出ない");
  // 地域を cn、言語を en にして適用 → cn は SK Study を出していないので /cn/ へ
  t.pick("cn", "en");
  assert.equal(t.env.location.href, "https://sk-hub.jp/cn/?setlang=en&nohint=1");
  // 日本語のときの EU の名前
  const ja = runDialog({ url: "https://sk-hub.jp/about/", skRegion: undefined, lang: "ja", stored: "ja" });
  assert.ok(ja.back.querySelector('[data-k="r"]').querySelectorAll(".lg-opt").map((e) => e.textContent).includes("ヨーロッパ（EEA・英国・スイス）"));
  // 英語のときの EU / 日本の名前
  const en = runDialog({ url: "https://sk-hub.jp/about/", skRegion: undefined, lang: "en", stored: "en" });
  const namesEn = en.back.querySelector('[data-k="r"]').querySelectorAll(".lg-opt").map((e) => e.textContent);
  assert.ok(namesEn.includes("Europe (EEA, UK, Switzerland)"), namesEn.join(" | "));
  assert.ok(namesEn.includes("Japan"), namesEn.join(" | "));
  assert.equal(en.back.querySelector('[data-k="r"]').querySelector(".lg-btn").textContent, "Japan");
  // /about/ は MIRROR でないので、kr を選んで適用すると /kr/ へ（言語は kr で有効な en のまま）
  en.pick("kr");
  assert.equal(en.env.location.href, "https://sk-hub.jp/kr/?setlang=en&nohint=1");
  // 同じ地域の言語を変える → setLang で保存して同じページ
  const same = runDialog({ url: "https://sk-hub.jp/kr/products/study/", skRegion: "kr", lang: "ko", stored: "ko" });
  same.pick("kr", "en");
  assert.deepEqual(same.calls, [["en", "/kr/products/study/"]]);
  // window.SK_REGION = tw の /tw/sk-hub-systems/ から日本へ → 日本も SK Hub Systems を出しているので同じページのまま
  const keep = runDialog({ url: "https://sk-hub.jp/tw/sk-hub-systems/", skRegion: "tw", lang: "zh-TW", stored: "zh-TW" });
  assert.equal(keep.back.querySelector('[data-k="r"]').querySelector(".lg-btn").textContent, "台灣・香港・澳門");
  keep.pick("jp", "ja");
  assert.equal(keep.env.location.href, "https://sk-hub.jp/sk-hub-systems/?setlang=ja&nohint=1&site=jp");
  // /kr/products/study/ から台湾へ → 台湾は SK Study を出していないので /tw/ へ
  const blocked = runDialog({ url: "https://sk-hub.jp/kr/products/study/", skRegion: "kr", lang: "ko", stored: "ko" });
  blocked.pick("tw");
  assert.equal(blocked.env.location.href, "https://sk-hub.jp/tw/?setlang=zh-TW&nohint=1");
  // 台灣・香港・澳門 の /tw/plus/ から日本へ → 日本は SK+ を出しているので同じページのまま
  const plus = runDialog({ url: "https://sk-hub.jp/tw/plus/", skRegion: "tw", lang: "zh-TW", stored: "zh-TW" });
  plus.pick("jp", "ja");
  assert.equal(plus.env.location.href, "https://sk-hub.jp/plus/?setlang=ja&nohint=1&site=jp");
}
console.log("ok: 言語ダイアログ（lang-dialog.js）の現在地域・地域名の言語・ページ維持");

// ===================== 4. region-hint.js（この地域ではありませんか？）=====================
function hintFor(opts) {
  // localStorage に言語を先に入れてからスクリプトを動かす
  const env = createEnv("", { url: opts.url, cookie: opts.cookie || "" });
  if (opts.stored) env.localStorage.setItem("sk_lang", opts.stored);
  const sb = runScript(env, "assets/region-hint.js", { SKI18N: { lang: opts.lang || "ko" }, SK_REGION: opts.skRegion, Intl: TZ(opts.tz) });
  const box = env.document.body.querySelector(".region-hint");
  return { env, sb, box, go: box ? box.querySelector(".region-hint-go") : null };
}
{
  // 韓国のサイト（/kr/products/study/）を台湾の端末で開く → 台湾のサイトへ。台湾は SK Study を出していないので /tw/ へ
  const a = hintFor({ url: "https://sk-hub.jp/kr/products/study/", skRegion: "kr", tz: "Asia/Taipei", stored: "ko" });
  assert.ok(a.box, "案内が出る");
  assert.equal(a.box.lang, "zh-TW");
  assert.equal(a.go.href, "https://sk-hub.jp/tw/?setlang=zh-TW&nohint=1");
  assert.equal(a.go.textContent, "前往台灣・香港・澳門站點");
  // 日本のトップ（/）を韓国の端末で開く → 韓国のトップへ。言語は地域の標準（ko）
  const b = hintFor({ url: "https://sk-hub.jp/", tz: "Asia/Seoul", stored: "" });
  assert.equal(b.go.href, "https://sk-hub.jp/kr/?setlang=ko&nohint=1");
  assert.equal(b.box.lang, "ko");
  // 日本の /products/study/ を韓国の端末で開く → 韓国は SK Study を出しているので同じページへ
  const c = hintFor({ url: "https://sk-hub.jp/products/study/", tz: "Asia/Seoul", stored: "en" });
  assert.equal(c.go.href, "https://sk-hub.jp/kr/products/study/?setlang=en&nohint=1", "保存している言語 en を使う");
  // /about/ は MIRROR でないのでトップへ
  const d = hintFor({ url: "https://sk-hub.jp/about/", tz: "Asia/Seoul", stored: "" });
  assert.equal(d.go.href, "https://sk-hub.jp/kr/?setlang=ko&nohint=1");
  // /sk-hub-systems/・/waiting/・/plus/ は韓国も出しているので保つ
  for (const p of ["/sk-hub-systems/", "/waiting/", "/plus/"]) {
    const x = hintFor({ url: "https://sk-hub.jp" + p, tz: "Asia/Seoul", stored: "" });
    assert.equal(x.go.href, `https://sk-hub.jp/kr${p}?setlang=ko&nohint=1`, p);
  }
  // 同じ地域（韓国のサイト・韓国の端末）なら出さない
  const same = hintFor({ url: "https://sk-hub.jp/kr/", skRegion: "kr", tz: "Asia/Seoul", stored: "ko" });
  assert.equal(same.box, null, "同じ地域なら案内しない");
  // 韓国の /kr/plus/ を台湾の端末で → 台湾は SK+ を出していないので /tw/ へ
  const f = hintFor({ url: "https://sk-hub.jp/kr/plus/", skRegion: "kr", tz: "Asia/Taipei", stored: "ko" });
  assert.equal(f.go.href, "https://sk-hub.jp/tw/?setlang=zh-TW&nohint=1");
  // /kr/unavailable/ を台湾の端末で → /tw/ のトップへ（/unavailable/ は保たない）
  const g = hintFor({ url: "https://sk-hub.jp/kr/unavailable/?product=study", skRegion: "kr", tz: "Asia/Taipei", stored: "ko" });
  assert.equal(g.go.href, "https://sk-hub.jp/tw/?setlang=zh-TW&nohint=1");
  // 日本のサイトを日本を選んだ人（cookie sk_site=jp）には出さない
  const h = hintFor({ url: "https://sk-hub.jp/", tz: "Asia/Seoul", stored: "", cookie: "sk_site=jp" });
  assert.equal(h.box, null);
  // その他の国の人に、日本のサイト（日本語）から「その他」を案内しない
  const z = hintFor({ url: "https://sk-hub.jp/", tz: "America/New_York", stored: "", lang: "ja" });
  assert.equal(z.box, null);
}
console.log("ok: 地域の案内（region-hint.js）の現在地域・ページ維持");

// ===================== 5. region-hint.js のリンク（地域の外へ移るリンクに setlang を付ける）=====================
{
  const env = createEnv('<a data-id="in" href="/kr/products/study/">in</a><a data-id="out" href="/about/">out</a><a data-id="shared" href="/assets/site.js">js</a>', { url: "https://sk-hub.jp/kr/" });
  env.localStorage.setItem("sk_lang", "ko");
  runScript(env, "assets/region-hint.js", { SKI18N: { lang: "ko" }, SK_REGION: "kr", Intl: TZ("Asia/Seoul") });
  const fire = (el) => {
    // クリック（document の capture の listener が decorate する）
    const docEl = env.document.body;
    env.fireDocument("click", { target: { closest: () => el } });
  };
  fire(env.document.querySelector('[data-id="in"]'));
  assert.equal(env.document.querySelector('[data-id="in"]').href, "/kr/products/study/"); // 地域のサイトに置くページ（MIRROR）はそのまま
  fire(env.document.querySelector('[data-id="out"]'));
  assert.equal(env.document.querySelector('[data-id="out"]').href, "https://sk-hub.jp/about/?setlang=ko"); // 置いていないページには言語を付ける
  fire(env.document.querySelector('[data-id="shared"]'));
  assert.equal(env.document.querySelector('[data-id="shared"]').href, "/assets/site.js"); // 部品（.js）には付けない
  // Worker が地域のパスを付けたリンク（/kr/account/ など）は MIRROR なので付けない
  const env2 = createEnv('<a data-id="acc" href="/kr/account/">acc</a><a data-id="plus" href="/plus/">plus</a><a data-id="ap" href="/about/">ap</a>', { url: "https://sk-hub.jp/tw/" });
  env2.localStorage.setItem("sk_lang", "en");
  runScript(env2, "assets/region-hint.js", { SKI18N: { lang: "en" }, SK_REGION: "tw", Intl: TZ("Asia/Taipei") });
  const fire2 = (el) => env2.fireDocument("click", { target: { closest: () => el } });
  fire2(env2.document.querySelector('[data-id="acc"]'));
  assert.equal(env2.document.querySelector('[data-id="acc"]').href, "/kr/account/"); // 別の地域のパスなので地域の外（元から setlang なし）
  const plus = env2.document.querySelector('[data-id="plus"]');
  fire2(plus);
  assert.equal(plus.href, "/plus/"); // /plus/ は MIRROR のページ（TW では Worker が案内へ。同じアドレスなので言語の引き継ぎは要らない）
}
console.log("ok: 地域の案内のリンク（setlang・region）");

// ===================== 6. unavailable/unavailable.js（案内ページの文言）=====================
const UNAVAIL_HTML = fs.readFileSync(path.join(REPO, "_build/pages/unavailable.html"), "utf8");
function runUnavailable({ pathname, search = "", skRegion, lang }) {
  const env = createEnv(UNAVAIL_HTML, { url: "https://sk-hub.jp" + pathname + search });
  const sb = runScript(env, "unavailable/unavailable.js", { SKI18N: { lang }, SK_REGION: skRegion });
  const q = (sel) => env.document.querySelector(sel);
  return { env, sb, q };
}
{
  // 台湾（zh-TW）で SK Study の案内
  const tw = runUnavailable({ pathname: "/tw/unavailable/", search: "?product=study", skRegion: "tw", lang: "zh-TW" });
  assert.equal(tw.q("[data-unavail-title]").textContent, "此服務不在您所在的地區提供");
  assert.equal(tw.q("[data-unavail-product-row]").hidden, false);
  assert.equal(tw.q("[data-unavail-product]").textContent, "SK Study");
  assert.equal(tw.q("[data-unavail-region-name]").textContent, "台灣・香港・澳門");
  assert.equal(tw.q("[data-unavail-home]").href, "https://sk-hub.jp/tw/");
  assert.equal(tw.q("[data-unavail-home]").textContent, "返回該地區首頁");
  assert.equal(tw.q("[data-unavail-switch]").href, "/lang/?next=" + encodeURIComponent("/tw/unavailable/?product=study"));
  assert.equal(tw.q("[data-unavail-switch]").textContent, "切換地區");
  assert.equal(tw.env.document.title, "此服務不在您所在的地區提供 | SK");
  // 韓国語・中国語・日本語・英語
  // 韓国は全プロダクトを出しているので、product に何を書いても対象の行は出さない（直接開いたとき）
  const ko = runUnavailable({ pathname: "/kr/unavailable/", search: "?product=study", skRegion: "kr", lang: "ko" });
  assert.equal(ko.q("[data-unavail-title]").textContent, "이 서비스는 거주하시는 지역에서 제공되지 않습니다");
  assert.equal(ko.q("[data-unavail-product-row]").hidden, true);
  assert.equal(ko.q("[data-unavail-region-name]").textContent, "대한민국");
  // プロダクトの名前（5 言語）
  assert.equal(CFG.productName("plus", "ja"), "SK+（有料プラン）");
  assert.equal(CFG.productName("plus", "en"), "SK+ (paid plan)");
  assert.equal(CFG.productName("plus", "ko"), "SK+(유료 플랜)");
  assert.equal(CFG.productName("plus", "zh-CN"), "SK+（付费方案）");
  assert.equal(CFG.productName("plus", "zh-TW"), "SK+（付費方案）");
  assert.equal(CFG.productName("invites", "en"), "Invite-only early access");
  assert.equal(CFG.productName("study", "ko"), "SK Study");
  assert.equal(ko.q("[data-unavail-home]").href, "https://sk-hub.jp/kr/");
  assert.equal(ko.q("[data-unavail-home]").textContent, "지역 홈으로 돌아가기");
  const cn = runUnavailable({ pathname: "/cn/unavailable/", search: "?product=study", skRegion: "cn", lang: "zh-CN" });
  assert.equal(cn.q("[data-unavail-title]").textContent, "此服务不在您所在的地区提供");
  assert.equal(cn.q("[data-unavail-product]").textContent, "SK Study");
  assert.equal(cn.q("[data-unavail-region-name]").textContent, "中国大陆");
  const en = runUnavailable({ pathname: "/eu/unavailable/", search: "?product=office", skRegion: "eu", lang: "en" });
  assert.equal(en.q("[data-unavail-title]").textContent, "This service is not available in your region");
  assert.equal(en.q("[data-unavail-product]").textContent, "SK Hub Office");
  assert.equal(en.q("[data-unavail-region-name]").textContent, "Europe (EEA, UK, Switzerland)");
  assert.equal(en.q("[data-unavail-home]").href, "https://sk-hub.jp/eu/");
  // 言語を選ばずに開いたら、地域の標準の言語（uz はないので地域の lang）
  const fallback = runUnavailable({ pathname: "/eu/unavailable/", search: "?product=study", skRegion: "eu", lang: "ja" });
  assert.equal(fallback.q("[data-unavail-title]").textContent, "このサービスはお住まいの地域では提供されていません");
  // 日本（地域のパスなし）で直接開いたとき
  const jp = runUnavailable({ pathname: "/unavailable/", search: "?product=study", skRegion: undefined, lang: "ja" });
  assert.equal(jp.q("[data-unavail-title]").textContent, "このサービスはお住まいの地域では提供されていません");
  assert.equal(jp.q("[data-unavail-region-name]").textContent, "日本");
  assert.equal(jp.q("[data-unavail-home]").href, "https://sk-hub.jp/");
  // product がない・その地域でも出しているプロダクトのときは、対象の行を出さない
  const noProduct = runUnavailable({ pathname: "/kr/unavailable/", search: "?product=study", skRegion: "kr", lang: "ko" });
  assert.equal(noProduct.q("[data-unavail-product-row]").hidden, true, "KR は SK Study を出しているので対象にしない");
  const none = runUnavailable({ pathname: "/tw/unavailable/", search: "", skRegion: "tw", lang: "zh-TW" });
  assert.equal(none.q("[data-unavail-product-row]").hidden, true);
}
console.log("ok: 案内ページ（unavailable.js）の文言（5 言語）");

// ---------- サポートの記事の地域分け（support/support.js） ----------
// サポートサイトが地域ごとに記事を出す・出さないの表が、共通設定（assets/regions.js）と一致していること
{
  const supportSrc = fs.readFileSync(path.join(REPO, "support/support.js"), "utf8");
  const rpMatch = /const REGION_PRODUCTS = (\{[\s\S]*?\n  \});/.exec(supportSrc);
  const cpMatch = /const CATEGORY_PRODUCT = (\{[\s\S]*?\n  \});/.exec(supportSrc);
  assert.ok(rpMatch, "support.js の REGION_PRODUCTS を見つけられる");
  assert.ok(cpMatch, "support.js の CATEGORY_PRODUCT を見つけられる");
  const RP = new Function("return " + rpMatch[1])();
  const CP = new Function("return " + cpMatch[1])();
  for (const code of CFG.order) {
    const want = CFG.regions[code].products;
    const got = RP[code];
    if (code === "jp") assert.equal(got, null, "日本は null（すべて）");
    else assert.deepEqual([...(got || [])].sort(), [...want].sort(), `support.js の REGION_PRODUCTS.${code} が共通設定と一致する`);
  }
  for (const [cat, product] of Object.entries(CP)) assert.ok(CFG.products.includes(product), `CATEGORY_PRODUCT[${cat}] = ${product} は共通設定のプロダクト`);
}
console.log("ok: サポートの記事の地域分け（support/support.js）が共通設定と一致");

console.log("regions: all tests passed");
