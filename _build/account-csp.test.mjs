// node _build/account-csp.test.mjs
// Phase 6 PR 6-13-A: ログインを扱う 7 ページの CSP（connect-src）が、ビルドの元（_build/build.py の ACCOUNT_CSP）と一致していることを確かめる。
//   Phase 5-E の準備（f78cfef）で生成 HTML にだけ足した https://data.sk-hub.jp と https://auth.sk-hub.jp が
//   _build/build.py に無く、再ビルドすると巻き戻る状態だったので、元と出力の両方を見張る。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; };
const eq = (a, b, name) => { assert.deepEqual(a, b, name); passed++; };

function cspOf(html) {
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html);
  return m ? m[1] : "";
}
function directive(csp, name) {
  const part = csp.split(";").map((s) => s.trim()).find((s) => s.startsWith(name + " "));
  return part ? part.split(/\s+/) : [];
}

// 1. ビルドの元（ACCOUNT_CSP）
const buildPy = readFileSync(join(here, "build.py"), "utf8");
const accountCspBlock = /ACCOUNT_CSP = r'''([\s\S]*?)'''/.exec(buildPy);
ok(accountCspBlock, "_build/build.py に ACCOUNT_CSP がある");
const sourceConnect = directive(cspOf(accountCspBlock[1]), "connect-src");
ok(sourceConnect.includes("https://data.sk-hub.jp"), "ACCOUNT_CSP の connect-src に data.sk-hub.jp がある");
ok(sourceConnect.includes("https://auth.sk-hub.jp"), "ACCOUNT_CSP の connect-src に auth.sk-hub.jp がある");
ok(sourceConnect.includes("'self'"), "connect-src に 'self' がある");
eq(sourceConnect.filter((t) => t === "https://data.sk-hub.jp" || t === "https://auth.sk-hub.jp").length, 2, "data/auth は重複させない");

// 2. 生成された 7 ページ（ACCOUNT_CSP を使うページ全部）
const pages = [
  "account/index.html",
  "login/index.html",
  "account/artichoke-check/index.html",
  "account/id/index.html",
  "account/id/signup/index.html",
  "account/id/reset/index.html",
  "account/id/settings/index.html"
];
for (const rel of pages) {
  const html = readFileSync(join(repo, rel), "utf8");
  const csp = cspOf(html);
  ok(csp, `${rel}: CSP の meta がある`);
  const connect = directive(csp, "connect-src");
  ok(connect.includes("https://data.sk-hub.jp"), `${rel}: connect-src に data.sk-hub.jp`);
  ok(connect.includes("https://auth.sk-hub.jp"), `${rel}: connect-src に auth.sk-hub.jp`);
  eq(connect, sourceConnect, `${rel}: connect-src はビルドの元（ACCOUNT_CSP）と同じ（再ビルドで巻き戻らない）`);
}

console.log(`account-csp tests: ALL PASSED (${passed} checks)`);
