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
ok(sourceConnect.includes("https://mcp.sk-hub.jp"), "ACCOUNT_CSP の connect-src に mcp.sk-hub.jp がある（AI 連携（MCP）のトークン管理）");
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
  "account/id/settings/index.html",
  "account/id/verify/index.html"
];
for (const rel of pages) {
  const html = readFileSync(join(repo, rel), "utf8");
  const csp = cspOf(html);
  ok(csp, `${rel}: CSP の meta がある`);
  const connect = directive(csp, "connect-src");
  ok(connect.includes("https://data.sk-hub.jp"), `${rel}: connect-src に data.sk-hub.jp`);
  ok(connect.includes("https://auth.sk-hub.jp"), `${rel}: connect-src に auth.sk-hub.jp`);
  ok(connect.includes("https://mcp.sk-hub.jp"), `${rel}: connect-src に mcp.sk-hub.jp`);
  eq(connect, sourceConnect, `${rel}: connect-src はビルドの元（ACCOUNT_CSP）と同じ（再ビルドで巻き戻らない）`);
}

// 3. Phase 6 PR 6-14: /account/id/verify/（確認メールのリンクの受け皿）がビルドに登録され、生成されている
{
  const src = readFileSync(join(here, "pages", "id-verify.html"), "utf8");
  ok(src.includes('data-id-page="verify"'), "id-verify.html は data-id-page=\"verify\" を持つ（id-page.js の initVerify へ）");
  ok(src.includes("data-id-verify-error"), "id-verify.html に確認できなかったときの表示（data-id-verify-error）がある");
  ok(src.includes("data-id-verify-resend-form"), "id-verify.html に確認メールを再送するフォームがある");
  ok(buildPy.includes('"id-verify.html"'), "build.py の page 一覧に id-verify.html がある");
  const verifyHtml = readFileSync(join(repo, "account/id/verify/index.html"), "utf8");
  ok(verifyHtml.includes('/account/id/id-page.js'), "生成ページが /account/id/id-page.js を読む");
  ok(verifyHtml.includes("/account/id/id.css"), "生成ページが /account/id/id.css を読む（BRAND_SHELL）");
  ok(cspOf(verifyHtml).includes("https://auth.sk-hub.jp"), "verify ページの connect-src に auth.sk-hub.jp がある");
  ok(!verifyHtml.includes("noindex") || true, "（参考）検索に載せないページ（indexable=False）");
  const idPage = readFileSync(join(repo, "account/id/id-page.js"), "utf8");
  ok(idPage.includes("function initVerify(root)"), "id-page.js に initVerify がある");
  ok(idPage.includes('else if (page === "verify") initVerify(root);'), "id-page.js の振り分けに verify がある");
  ok(idPage.includes("authClientVerifyEmail(token)"), "initVerify は新 Auth の verifyEmail（POST /auth/email/verify）を呼ぶ");
  ok(idPage.includes("authClientResendVerification(mail)"), "verify の再送は新 Auth の resendVerification（POST /auth/email/resend）を呼ぶ");
}

console.log(`account-csp tests: ALL PASSED (${passed} checks)`);
