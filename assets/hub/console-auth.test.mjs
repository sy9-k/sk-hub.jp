// node assets/hub/console-auth.test.mjs
// Phase 6 PR 6-14-B: 管理コンソール（admin/ops/app.js）と Y-FILTER. 管理コンソール（y-filter/console.js）の
//   ログインを新 Auth（auth.sk-hub.jp）へ切り替えたことのテスト（外部通信なし。fetch は差し替え）
//   ・console-auth.js の実行テスト（auth-client.js の fetch を差し替えて、refresh → /session/me → getIdToken・ログアウトまで）
//   ・コンソールのソース検査（Firebase Authentication SDK のログインを使わない・console-auth.js を通す）
//   ・admin/ops/index.html の独自 CSP の検査（auth.sk-hub.jp を許可・Firebase のオリジンを残さない）
//   ・OAuth の return_to の許可（admin.sk-hub.jp・sk-hub.jp）と AUTH_CLIENT_V2 = true（2027-01-02 本番切替）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { AUTH_CLIENT_V2, configureAuthClient, resetAuthClientState, accessToken, currentSession, me } from "./auth-client.js";
import { consoleSignIn, authErrorFromHash, consoleSessionUser, consoleAccessToken, consoleSignOut, CONSOLE_LOGIN_PROVIDER } from "./console-auth.js";
import { validateReturnTo } from "../../_workers/auth/src/oauth.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");

let passed = 0;
function ok(cond, name, extra) {
  assert.ok(cond, String(name) + (extra !== undefined ? " :: " + JSON.stringify(extra) : ""));
  passed++;
}
function eq(a, b, name) { assert.deepEqual(a, b, name); passed++; }
const read = (rel) => readFileSync(join(repo, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

// ---------- 1. 静的な作り（Firebase を読み込まない・フラグは本番 ON） ----------
{
  eq(AUTH_CLIENT_V2, true, "AUTH_CLIENT_V2 は本番 ON（2027-01-02 切替）");
  const src = read("assets/hub/console-auth.js");
  const code = stripComments(src);
  ok(!/firebasejs|gstatic\.com|firebase-config\.js|firebase-app\.js|firebase-auth\.js/.test(code), "console-auth.js は Firebase SDK の URL・設定を参照しない（コード部分）");
  ok(!/localStorage|sessionStorage|indexedDB|document\.cookie/.test(code), "console-auth.js はブラウザの保存領域・Cookie を触らない");
  ok(!/\bimport\b[^\n]*from\s+"https?:/.test(code), "console-auth.js は外部モジュールを import しない");
  ok(/from "\.\/auth-client\.js"/.test(code) && /from "\.\/account-session\.js"/.test(code), "console-auth.js は auth-client.js と account-session.js だけを使う");
  ok(!/\bAUTH_CLIENT_V2\b/.test(code), "console-auth.js は切替フラグを読み書きしない");
  eq(CONSOLE_LOGIN_PROVIDER, "google", "コンソールのログインは Google だけ");
}

// ---------- 2. admin/ops/app.js（管理コンソール）の配線 ----------
{
  const src = read("admin/ops/app.js");
  const code = stripComments(src);
  ok(!/firebasejs|gstatic\.com|firebase-config\.js|firebase-app\.js|firebase-auth\.js/.test(code), "admin/ops/app.js は Firebase SDK を読み込まない（コード部分）");
  ok(!/signInWithPopup|signInWithRedirect|onAuthStateChanged|getRedirectResult/.test(code), "admin/ops/app.js は Firebase のログインを使わない");
  ok(!/getIdToken/.test(code), "admin/ops/app.js は Firebase の getIdToken を使わない");
  ok(/import \{ consoleSessionUser, consoleAccessToken, consoleSignIn, consoleSignOut, authErrorFromHash \} from "\/assets\/hub\/console-auth\.js";/.test(code), "admin/ops/app.js は console-auth.js から新 Auth の部品を import する");
  ok(/consoleSignIn\(location\.href\)/.test(code), "ログインボタンは新 Auth の Google ログイン（redirectToOAuth）へ移動する");
  ok(/const token = await consoleAccessToken\(\);/.test(code) && /if \(!token\) throw Object\.assign\(new Error\("unauthorized"\)/.test(code), "API と添付画像は consoleAccessToken() のアクセストークンを Bearer で送る（取れなければ unauthorized）");
  ok(/async function checkSession\(\)/.test(code) && /const user = await consoleSessionUser\(\);/.test(code) && /checkSession\(\);/.test(code), "起動時に checkSession() が新 Auth のセッションを確かめる");
  ok(/authErrorFromHash\(location\.hash\)/.test(code), "OAuth から戻ったときの #sk-auth-error=… を読む");
  ok(/await consoleSignOut\(\)/.test(code), "ログアウト・401/403 は consoleSignOut() で新 Auth のセッションを失効させる");
  ok(src.includes("このアカウントにはアクセス権限がありません。"), "403 の文言（このアカウントにはアクセス権限がありません。）は従来のまま");
  ok(src.includes("管理者ログイン") === false || src.includes("管理者専用"), "admin/ops/app.js の文言は既存のまま（画面は index.html）");
  // API の送り先（pickle-bridge）とローカルの中継は従来のまま
  ok(src.includes("https://pickle-bridge.sk-hub.jp"), "API の送り先は pickle-bridge.sk-hub.jp のまま");
  ok(src.includes("LOCAL_HOSTS.includes(location.hostname) ? \"\" : \"https://pickle-bridge.sk-hub.jp\""), "ローカルでは同じオリジンの /api/* のまま");
}

// ---------- 3. admin/ops/index.html の独自 CSP ----------
{
  const html = read("admin/ops/index.html");
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html);
  ok(!!m, "admin/ops/index.html に独自の CSP がある");
  const csp = m ? m[1] : "";
  const dir = (name) => {
    const part = csp.split(";").map((s) => s.trim()).find((s) => s.startsWith(name + " "));
    return part ? part.slice(name.length + 1).trim().split(/\s+/) : [];
  };
  ok(dir("connect-src").includes("https://auth.sk-hub.jp"), "connect-src に https://auth.sk-hub.jp がある（新 Auth の refresh・/me・logout）");
  ok(dir("connect-src").includes("https://pickle-bridge.sk-hub.jp"), "connect-src に pickle-bridge.sk-hub.jp がある（従来のまま）");
  ok(dir("connect-src").includes("'self'"), "connect-src に 'self' がある");
  ok(csp.includes("script-src 'self' 'sha256-QPnnrA/BRKQPTIlYp2Py9uniMjvVeaQ2pXolN29Uq8U='"), "script-src は 'self' とページ移動のインラインスクリプトのハッシュだけ");
  for (const origin of ["https://www.gstatic.com", "https://apis.google.com", "https://identitytoolkit.googleapis.com", "https://securetoken.googleapis.com", "https://www.googleapis.com", "https://y-filter-systems.firebaseapp.com", "https://accounts.google.com"]) {
    ok(!csp.includes(origin), "CSP に Firebase のオリジンが残っていない: " + origin);
  }
  ok(dir("frame-src")[0] === "'none'", "frame-src は 'none'（ポップアップの iframe を使わない）");
  ok(dir("img-src").includes("blob:") && dir("img-src").includes("data:"), "img-src の data:・blob:（添付画像）は従来のまま");
  ok(csp.includes("base-uri 'none'") && csp.includes("object-src 'none'") && csp.includes("form-action 'none'"), "base-uri・object-src・form-action は従来のまま");
  ok(html.includes("if(/^(www\\.)?sk-hub\\.jp$/.test(location.hostname))location.replace(\"https://admin.sk-hub.jp\""), "sk-hub.jp/admin/ops/ を admin.sk-hub.jp/ops/ に移すインラインスクリプトは残っている（ハッシュと一致）");
  ok(html.includes("管理者専用のページです。Google アカウントでログインしてください。"), "ログイン画面の案内文は従来のまま");
  ok(!html.includes("ぴくん"), "画面に「ぴくん」の名称を出さない");
  ok(html.includes("<script type=\"module\" src=\"./app.js\"></script>"), "app.js の読み込みは従来のまま");
}

// ---------- 4. y-filter/console.js（Y-FILTER. 管理コンソール）の配線 ----------
{
  const src = read("y-filter/console.js");
  const code = stripComments(src);
  ok(!/firebase-auth\.js/.test(code) && !/getAuth|GoogleAuthProvider|signInWithPopup|onAuthStateChanged/.test(code), "y-filter/console.js は Firebase Authentication SDK のログインを使わない");
  ok(/import \{ consoleSessionUser, consoleSignIn, consoleSignOut, authErrorFromHash \} from "\/assets\/hub\/console-auth\.js";/.test(code), "y-filter/console.js は console-auth.js から新 Auth の部品を import する");
  ok(/consoleSignIn\(location\.href\)/.test(code), "ログインボタンは新 Auth の Google ログインへ移動する");
  ok(/async function startSession\(\)/.test(code) && /const user = await consoleSessionUser\(\);/.test(code) && /startSession\(\);/.test(code), "起動時に startSession() が新 Auth のセッションを確かめる");
  ok(/async function applySessionUser\(user\)/.test(code) && /await applySessionUser\(user\)/.test(code), "画面の切り替えは applySessionUser(user)（従来の onAuthStateChanged の中身と同じ）");
  ok(/document\.addEventListener\("skconsole:signout"/.test(code) && /await consoleSignOut\(\);/.test(code) && /await applySessionUser\(null\);/.test(code), "ログアウトは新 Auth のセッションを失効させてからログイン画面に戻す");
  ok(/authErrorFromHash\(location\.hash\)/.test(code), "OAuth から戻ったときの #sk-auth-error=… を読む");
  // 6-9 で消すまでの Firestore の旧分岐（YFILTER_DATA_API_ENABLED = false のとき）は残っている
  ok(/onSnapshot\(/.test(src) && /YFILTER_DATA_API_ENABLED/.test(src), "Firestore の旧分岐（ロールバック用）は残っている");
  // データ取得は従来どおり data.sk-hub.jp の API（appsApi → data-api.js）のまま
  ok(/appsApi\.listMyTeams/.test(src) && /appsApi\.patchDevice/.test(code), "data.sk-hub.jp の API（appsApi）は従来のまま");
  ok(!/getIdToken/.test(code), "y-filter/console.js は getIdToken を直接呼ばない（sessionUserFromMe の getIdToken() を account.js・invite.js が使う）");
}

// ---------- 5. OAuth の return_to（admin.sk-hub.jp・sk-hub.jp が許可されている） ----------
{
  // 許可オリジンは _workers/auth/src/worker.js のコード既定リスト（本番の wrangler.jsonc と同じ 13）
  const worker = read("_workers/auth/src/worker.js");
  const listMatch = /const ALLOWED_ORIGINS = \[([\s\S]*?)\];/.exec(worker);
  const origins = listMatch ? [...listMatch[1].matchAll(/"(https:\/\/[^"]+)"/g)].map((x) => x[1]) : [];
  ok(origins.includes("https://admin.sk-hub.jp") && origins.includes("https://sk-hub.jp"), "ALLOWED_ORIGINS に https://admin.sk-hub.jp と https://sk-hub.jp がある");
  const adminRt = validateReturnTo("https://admin.sk-hub.jp/ops/#cue", origins);
  ok(adminRt.ok && adminRt.value === "https://admin.sk-hub.jp/ops/#cue", "管理コンソールの return_to（https://admin.sk-hub.jp/ops/#cue）は通る");
  const yfRt = validateReturnTo("https://sk-hub.jp/y-filter/", origins);
  ok(yfRt.ok && yfRt.value === "https://sk-hub.jp/y-filter/", "Y-FILTER. 管理コンソールの return_to（https://sk-hub.jp/y-filter/）は通る");
  ok(!validateReturnTo("http://admin.sk-hub.jp/ops/", origins).ok, "http の return_to は通らない");
  ok(!validateReturnTo("https://evil.example/ops/", origins).ok, "別ホストの return_to は通らない");
}

// ---------- 6. console-auth.js の実行（fetch を差し替えて、refresh → /session/me → トークン → ログアウト） ----------
{
  let calls = [];
  let handler = () => ({ status: 500, body: { error: "unexpected" } });
  const testFetch = async (url, init = {}) => {
    const c = {
      url: String(url), method: init.method || "GET", headers: init.headers || {}, credentials: init.credentials,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined
    };
    calls.push(c);
    const r = await handler(c);
    return new Response(r.body === undefined ? "" : JSON.stringify(r.body), { status: r.status || 200, headers: { "Content-Type": "application/json" } });
  };
  resetAuthClientState();
  configureAuthClient({ fetch: testFetch, now: () => 1_800_000_000_000 });

  // 6-1. ログインは新 Auth の Google（/auth/google/start?return_to=…）へ移動する
  let navigated = "";
  configureAuthClient({ navigate: (u) => { navigated = u; } });
  let u1 = consoleSignIn("https://admin.sk-hub.jp/ops/");
  eq([navigated, u1], ["https://auth.sk-hub.jp/auth/google/start?return_to=https%3A%2F%2Fadmin.sk-hub.jp%2Fops%2F", "https://auth.sk-hub.jp/auth/google/start?return_to=https%3A%2F%2Fadmin.sk-hub.jp%2Fops%2F"], "管理コンソールのログインは /auth/google/start（return_to=管理コンソール）");
  const u2 = consoleSignIn("https://sk-hub.jp/y-filter/");
  eq(u2, "https://auth.sk-hub.jp/auth/google/start?return_to=https%3A%2F%2Fsk-hub.jp%2Fy-filter%2F", "Y-FILTER. 管理コンソールのログインは /auth/google/start（return_to=/y-filter/）");

  // 6-2. セッションが無いとき: refresh が 401 → null（ログイン画面）
  calls = [];
  handler = (c) => ({ status: 401, body: { error: "no-session" } });
  eq(await consoleSessionUser(), null, "Cookie のセッションが無ければ null");
  eq([calls[0].url, calls[0].method, calls[0].credentials], ["https://auth.sk-hub.jp/session/refresh", "POST", "include"], "最初に POST /session/refresh（Cookie を送る）");
  eq(await consoleAccessToken(), "", "セッションが無ければアクセストークンは空文字");
  resetAuthClientState();
  configureAuthClient({ fetch: testFetch, now: () => 1_800_000_000_000 });

  // 6-3. Cookie のセッションがあるとき: refresh → /session/me → Firebase の User と同じ形のユーザー
  calls = [];
  handler = (c) => {
    if (c.url.endsWith("/session/refresh")) return { status: 200, body: { token_type: "Bearer", access_token: "at-1", expires_in: 900, uid: "u-1" } };
    if (c.url.endsWith("/session/me")) return { status: 200, body: { uid: "u-1", email: "admin@example.jp", email_verified: true, login_provider: "google", auth_time: 1799999900, expires_at: 1800000800, source: "auth" } };
    return { status: 500, body: { error: "unexpected" } };
  };
  const user = await consoleSessionUser();
  ok(!!user, "Cookie のセッションがあればユーザーを返す");
  eq([user.uid, user.email, user.emailVerified, user.loginProvider, user.isNewAuthSession], ["u-1", "admin@example.jp", true, "google", true], "uid・email・emailVerified・loginProvider・isNewAuthSession");
  eq(calls.map((c) => [c.url, c.method]), [["https://auth.sk-hub.jp/session/refresh", "POST"], ["https://auth.sk-hub.jp/session/me", "GET"]], "refresh のあと GET /session/me（Bearer）");
  eq(calls[1].headers.Authorization, "Bearer at-1", "/session/me はアクセストークンを Bearer で送る");
  eq(await user.getIdToken(), "at-1", "user.getIdToken() は新 Auth のアクセストークンを返す（account.js・invite.js がそのまま使える）");
  const tokRes = await user.getIdTokenResult();
  eq([tokRes.signInProvider, tokRes.claims.login_provider, tokRes.claims.email_verified], ["google", "google", true], "getIdTokenResult() の signInProvider・claims");
  eq(await consoleAccessToken(), "at-1", "consoleAccessToken() はアクセストークンを返す");
  eq(await accessToken(), "at-1", "auth-client.js のメモリのセッションも同じトークン");

  // 6-4. ログアウト: POST /session/logout（Cookie 付き）→ メモリのセッションが消える
  calls = [];
  handler = (c) => c.url.endsWith("/session/logout") ? { status: 200, body: { ok: true } } : { status: 500, body: { error: "unexpected" } };
  eq(await consoleSignOut(), true, "consoleSignOut() は POST /session/logout の成否を返す");
  eq([calls[0].url, calls[0].method, calls[0].credentials], ["https://auth.sk-hub.jp/session/logout", "POST", "include"], "POST /session/logout（Cookie を送る）");
  eq(currentSession(), null, "メモリのセッションは消える");
  eq(await consoleAccessToken(), "", "ログアウト後はアクセストークンが空になる");
  resetAuthClientState();
}

// ---------- 7. #sk-auth-error=… の読み取り ----------
{
  eq(authErrorFromHash("#sk-auth-error=link-needed"), "link-needed", "link-needed");
  eq(authErrorFromHash("#sk-auth-error=not%2Dlinked"), "not-linked", "URL エンコードを戻す");
  eq(authErrorFromHash("#main"), "", "チャンネルのハッシュは空");
  eq(authErrorFromHash(""), "", "空は空");
  eq(authErrorFromHash(null), "", "null は空");
  eq(authErrorFromHash("#cue&sk-auth-error=email-not-verified"), "email-not-verified", "ほかのハッシュのあとに続いても読む");
}

console.log(`console-auth tests: ALL PASSED (${passed} checks)`);
