// node assets/hub/auth-client.test.mjs
// Phase 6 PR 6-13-A: 新しい認証クライアント（assets/hub/auth-client.js）のテスト（外部通信なし。fetch は差し替え）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  AUTH_ORIGIN, AUTH_CLIENT_V2, isAuthClientV2, setAuthClientV2ForTests, OAUTH_PROVIDERS, PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH, RECENT_AUTH_SECONDS, REFRESH_LOCK,
  configureAuthClient, resetAuthClientState, authError, authNetworkError, passwordProblem,
  oauthStartUrl, redirectToOAuth, oauthLinkStartUrl, redirectToOAuthLink, signInWithPassword, logout, me, currentSession, hasFreshSession, clearSession, accessToken, refreshSession,
  signUp, verifyEmail, resendVerification, requestPasswordReset, confirmPasswordReset,
  changePassword, requestEmailChange, confirmEmailChange, reauthPassword,
  listSessions, revokeSession, revokeAll, listMethods, unlinkMethod, deleteAccount,
  passkeyLoginOptions, verifyPasskeyLogin, passkeyRegisterOptions, verifyPasskeyRegistration, signInWithLiff,
  listPasskeys, deletePasskey
} from "./auth-client.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");

let passed = 0;
// 呼び出しは (cond, name) と (name, cond) が混在しているので、どちらでも受け取る（静的検査が空回りしないように）
const ok = (a, b, extra) => {
  const cond = typeof a === "boolean" ? a : b;
  const name = typeof a === "boolean" ? b : a;
  assert.ok(cond, String(name) + (extra !== undefined ? " :: " + JSON.stringify(extra) : "")); passed++;
};
const eq = (a, b, name) => { assert.deepEqual(a, b, name); passed++; };

// ---------- 1. 静的な作り（Firebase を読み込まない・トークンを保存しない） ----------
// コメントに書いた説明文（「Firebase SDK は読み込まない」等）を検査に引っかからないように、コメントを外したコードだけを見る
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const src = readFileSync(join(here, "auth-client.js"), "utf8");
const srcCode = stripComments(src);
ok(!/firebasejs|gstatic\.com|firebase-config\.js|firebase-app\.js|firebase-auth\.js/.test(srcCode), "auth-client.js は Firebase SDK の URL・設定を参照しない（コード部分）");
ok(!/localStorage|sessionStorage|indexedDB|document\.cookie/.test(srcCode), "トークンをブラウザの保存領域・Cookie に置かない（メモリと HttpOnly Cookie だけ）");
ok(/from "\.\/data-api-core\.js"/.test(srcCode), "共通部品（data-api-core.js）だけを使う");
ok(!/\bimport\b[^\n]*from\s+"https?:/.test(srcCode), "外部モジュールを import しない");
const dataApiSrc = readFileSync(join(here, "data-api.js"), "utf8");
const dataApiCode = stripComments(dataApiSrc);
ok(/import \{[^}]*isAuthClientV2[^}]*accessToken as authClientAccessToken[^}]*logout as authClientLogout[^}]*\} from "\.\/auth-client\.js"/.test(dataApiSrc), "data-api.js が auth-client.js のフラグ（isAuthClientV2）とセッションを使う");
ok(/if \(isAuthClientV2\(\)\) \{\s*const token = await authClientAccessToken\(\{ forceRefresh \}\);\s*if \(token\) return \{ token, source: "session" \};\s*\/\/ Phase 6 PR 6-14[\s\S]*?const fb = await firebaseToken\(\);\s*if \(fb\.token\) return \{ token: fb\.token, source: "firebase" \};\s*return \{ token: "", source: "" \};\s*\}/.test(dataApiSrc), "data-api.js の getAccessToken は V2 のとき auth-client のトークンを優先し、無ければ Firebase の ID トークン（LINE・Kakao 等の従来セッション）へ（/session/exchange へは進まない）");
ok(/if \(isAuthClientV2\(\)\) \{\s*session = null;\s*return await authClientLogout\(\);\s*\}/.test(dataApiSrc), "data-api.js の authLogout は V2 のとき auth-client の logout に任せる");
ok(!/\bAUTH_CLIENT_V2\b/.test(dataApiCode), "data-api.js は定数を直接読まず isAuthClientV2() を通す（テストで ON/OFF を確かめられる）");

// ---------- 2. 定数・切替フラグ ----------
eq(AUTH_CLIENT_V2, true, "切替フラグ AUTH_CLIENT_V2 は本番 ON（2027-01-02 切替）");
eq(isAuthClientV2(), true, "isAuthClientV2() は既定 ON");
setAuthClientV2ForTests(true);
eq(isAuthClientV2(), true, "テスト用の上書きで ON");
setAuthClientV2ForTests(false);
eq(isAuthClientV2(), false, "テスト用の上書きで OFF");
setAuthClientV2ForTests(null);
eq(isAuthClientV2(), true, "null で既定（定数の値・ON）に戻る");
resetAuthClientState();
setAuthClientV2ForTests(false);
resetAuthClientState();
eq(isAuthClientV2(), true, "resetAuthClientState でも上書きは消える（既定 ON に戻る）");
eq(AUTH_CLIENT_V2, true, "定数 AUTH_CLIENT_V2 は変わらない");
eq(AUTH_ORIGIN, "https://auth.sk-hub.jp", "AUTH_ORIGIN");
eq(OAUTH_PROVIDERS, ["google", "github", "microsoft"], "OAUTH_PROVIDERS");
eq([PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH, RECENT_AUTH_SECONDS], [8, 128, 240], "パスワードの条件・再認証の秒数はサーバーと同じ");
eq(REFRESH_LOCK, "sk-hub-auth-refresh", "refresh のロック名は data-api.js と同じ");

// ---------- 3. パスワードの条件 ----------
eq(passwordProblem(""), "required", "空は required");
eq(passwordProblem("short7!"), "too-short", "7 文字は too-short");
eq(passwordProblem("12345678"), "", "8 文字で OK");
eq(passwordProblem("a".repeat(128)), "", "128 文字で OK");
eq(passwordProblem("a".repeat(129)), "too-long", "129 文字は too-long");
eq(passwordProblem("Test@Example.jp", " test@example.jp "), "same-as-email", "メールアドレスと同じは same-as-email");
eq(passwordProblem("Test@Example.jp!", "test@example.jp"), "", "メールと違えば OK");

// ---------- 4. エラー ----------
let e = authError(401, { error: "invalid-credentials" });
eq([e.status, e.code, e.authError, e.reason], [401, "sk/auth-invalid-credentials", "invalid-credentials", ""], "authError（401 invalid-credentials）");
e = authError(400, { error: "invalid-password", reason: "too-short" });
eq([e.code, e.reason], ["sk/auth-invalid-password", "too-short"], "reason を渡す");
e = authError(503, { error: "mail-not-configured" });
eq(e.code, "sk/auth-mail-not-configured", "メール未設定");
e = authError(401, null);
eq(e.code, "sk/auth-unauthorized", "本文なし 401 は unauthorized");
e = authError(500, null);
eq(e.code, "sk/auth-failed", "本文なし 500 は failed");
e = authNetworkError();
eq([e.status, e.code, e.name], [0, "sk/auth-network", "AuthApiError"], "networkError");

// ---------- 5. OAuth の URL ----------
eq(oauthStartUrl("google", "https://account.sk-hub.jp/"), "https://auth.sk-hub.jp/auth/google/start?return_to=https%3A%2F%2Faccount.sk-hub.jp%2F", "Google の開始 URL（return_to 付き）");
eq(oauthStartUrl("github"), "https://auth.sk-hub.jp/auth/github/start", "GitHub の開始 URL（return_to なし）");
for (const bad of ["line", "kakao", "passkey", "", "Google"]) {
  let err = null;
  try { oauthStartUrl(bad); } catch (x) { err = x; }
  eq(err && err.code, "sk/auth-invalid-provider", `未対応のプロバイダは断る: ${JSON.stringify(bad)}`);
}
let navigated = "";
configureAuthClient({ navigate: (u) => { navigated = u; } });
const navUrl = redirectToOAuth("google", "https://sk-hub.jp/toolbox/");
eq(navigated, navUrl, "redirectToOAuth は画面を移す");
eq(navUrl, "https://auth.sk-hub.jp/auth/google/start?return_to=https%3A%2F%2Fsk-hub.jp%2Ftoolbox%2F", "redirectToOAuth の URL");
// 後付けリンク（Phase 6 V2 前の残件）: GET /auth/:provider/link?return_to=…
eq(oauthLinkStartUrl("google", "https://account.sk-hub.jp/"), "https://auth.sk-hub.jp/auth/google/link?return_to=https%3A%2F%2Faccount.sk-hub.jp%2F", "Google の後付けリンク開始 URL（return_to 付き）");
eq(oauthLinkStartUrl("github"), "https://auth.sk-hub.jp/auth/github/link", "GitHub の後付けリンク開始 URL（return_to なし）");
for (const bad of ["line", "kakao", "passkey", "", "Google"]) {
  let err = null;
  try { oauthLinkStartUrl(bad); } catch (x) { err = x; }
  eq(err && err.code, "sk/auth-invalid-provider", `後付けリンクでも未対応のプロバイダは断る: ${JSON.stringify(bad)}`);
}
navigated = "";
const linkNavUrl = redirectToOAuthLink("github", "https://account.sk-hub.jp/");
eq(navigated, linkNavUrl, "redirectToOAuthLink は画面を移す（/auth/:provider/link）");
eq(linkNavUrl, "https://auth.sk-hub.jp/auth/github/link?return_to=https%3A%2F%2Faccount.sk-hub.jp%2F", "redirectToOAuthLink の URL");
resetAuthClientState();

// ---------- 6. fetch の差し替え ----------
let calls = [];
let handler = () => ({ status: 200, body: {} });
const testFetch = async (url, init = {}) => {
    const c = {
      url: String(url), method: init.method || "GET", headers: init.headers || {}, credentials: init.credentials,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined
    };
    calls.push(c);
    const r = await handler(c, calls.length);
    if (r instanceof Error) throw r;
    return new Response(r.body === undefined ? "" : JSON.stringify(r.body), {
      status: r.status || 200, headers: { "Content-Type": "application/json" }
    });
};
configureAuthClient({ fetch: testFetch });
let clock = 1_800_000_000_000;
configureAuthClient({ fetch: testFetch, now: () => clock });

const LOGIN_OK = { status: 200, body: { token_type: "Bearer", access_token: "at1", expires_in: 900, uid: "u1", login_provider: "hub_id", migrated: false } };

// 6-1. パスワードログイン
calls = [];
handler = () => LOGIN_OK;
let res = await signInWithPassword("  A@Example.JP ", "secret-pass");
eq(res, { uid: "u1", loginProvider: "hub_id", migrated: false }, "signInWithPassword の戻り値");
eq(calls.length, 1, "ログインは 1 回の POST");
eq([calls[0].url, calls[0].method, calls[0].credentials], ["https://auth.sk-hub.jp/auth/password/login", "POST", "include"], "POST /auth/password/login（Cookie を受け取る）");
eq(calls[0].headers, { "Content-Type": "application/json" }, "Authorization は付けない");
eq(calls[0].body, { email: "a@example.jp", password: "secret-pass" }, "本文は { email（小文字にそろえる）, password }");
eq(currentSession(), { token: "at1", expiresAt: clock + 900000, uid: "u1" }, "セッションはメモリに入る");
ok(hasFreshSession(), "期限内のセッション");
eq(await accessToken(), "at1", "期限内はそのまま使う");
ok(!("token" in calls[0]), "トークンを URL・本文に載せない");

// 6-2. 期限が切れたら refresh（更新のたびに Cookie が付け替わる）
clock += 900000;
calls = [];
handler = () => ({ status: 200, body: { token_type: "Bearer", access_token: "at2", expires_in: 900, uid: "u1" } });
eq(await accessToken(), "at2", "期限切れは refresh して新しいトークン");
eq(calls.length, 1, "refresh は 1 回");
eq([calls[0].url, calls[0].method, calls[0].credentials, calls[0].body], ["https://auth.sk-hub.jp/session/refresh", "POST", "include", {}], "POST /session/refresh（Cookie だけで認証）");
ok(!calls[0].headers.Authorization, "refresh に Authorization は付けない");
eq(currentSession(), { token: "at2", expiresAt: clock + 900000, uid: "u1" }, "新しいトークンに入れ替わる");
eq(await accessToken(), "at2", "次の呼び出しは通信しない");

// 6-3. 同時に呼んでも refresh は 1 回だけ（単一飛行）
clock += 900000;
calls = [];
let release;
const gate = new Promise((r) => { release = r; });
handler = async () => { await gate; return { status: 200, body: { access_token: "at3", expires_in: 900, uid: "u1" } }; };
const both = Promise.all([accessToken(), accessToken(), refreshSession().catch(() => null)]);
release();
const tokens = await both;
eq(tokens.slice(0, 2), ["at3", "at3"], "同時によんだ 2 つとも同じ新しいトークン");
eq(calls.length, 1, "refresh の通信は 1 回だけ");
eq(currentSession().token, "at3", "セッションは at3");

// 6-4. refresh が 401 → セッションを消す
resetAuthClientState();
configureAuthClient({ now: () => clock, fetch: async (url, init) => { calls.push({ url: String(url), method: init.method }); return new Response(JSON.stringify({ error: "session-revoked" }), { status: 401 }); } });
eq(await accessToken(), "", "refresh が 401 ならトークンなし");
eq(currentSession(), null, "401 でセッションを消す");
let thrown = null;
try { await refreshSession(); } catch (x) { thrown = x; }
eq([thrown.status, thrown.code], [401, "sk/auth-session-revoked"], "refreshSession は失敗を投げる");

// 6-5. refresh が 403 disabled → セッションを消す
resetAuthClientState();
configureAuthClient({ now: () => clock, fetch: async () => new Response(JSON.stringify({ error: "disabled" }), { status: 403 }) });
eq(await accessToken(), "", "disabled はトークンなし");
eq(currentSession(), null, "403 disabled でセッションを消す");

// 6-6. 通信できないとき（ネットワーク）は status 0、セッションは残す
clearSession();
resetAuthClientState();
configureAuthClient({ now: () => clock, fetch: async () => { throw new TypeError("failed to fetch"); } });
thrown = null;
try { await signInWithPassword("a@example.jp", "x"); } catch (x) { thrown = x; }
eq([thrown.status, thrown.code], [0, "sk/auth-network"], "通信できないときは sk/auth-network");
eq(currentSession(), null, "ログイン失敗でセッションは入らない");

// ---------- 7. ログインのエラー ----------
resetAuthClientState();
configureAuthClient({ now: () => clock, fetch: async () => new Response(JSON.stringify({ error: "invalid-credentials" }), { status: 401 }) });
thrown = null;
try { await signInWithPassword("a@example.jp", "wrong"); } catch (x) { thrown = x; }
eq([thrown.status, thrown.code], [401, "sk/auth-invalid-credentials"], "パスワード違いは 401 invalid-credentials");
ok(!/wrong/.test(thrown.message), "エラーにパスワードを載せない");
for (const [status, body, code] of [
  [403, { error: "email-not-verified" }, "sk/auth-email-not-verified"],
  [403, { error: "not-linked", reason: "unlinked" }, "sk/auth-not-linked"],
  [403, { error: "disabled" }, "sk/auth-disabled"],
  [429, { error: "rate-limited" }, "sk/auth-rate-limited"],
  [503, { error: "not-configured" }, "sk/auth-not-configured"],
  [502, { error: "upstream" }, "sk/auth-upstream"]
]) {
  configureAuthClient({ now: () => clock, fetch: async () => new Response(JSON.stringify(body), { status }) });
  thrown = null;
  try { await signInWithPassword("a@example.jp", "pw-12345678"); } catch (x) { thrown = x; }
  eq([thrown.status, thrown.code], [status, code], `ログインのエラー ${status} ${body.error}`);
}

// ---------- 8. Bearer の API（/session/me・401 で 1 回だけ refresh してやり直す） ----------
resetAuthClientState();
calls = [];
clock = 1_800_000_000_000;
configureAuthClient({ fetch: testFetch, now: () => clock });
handler = (c) => {
  if (c.url.endsWith("/auth/password/login")) return LOGIN_OK;
  if (c.url.endsWith("/session/me") && c.headers.Authorization === "Bearer at1") return { status: 401, body: { error: "invalid-token" } };
  if (c.url.endsWith("/session/refresh")) return { status: 200, body: { token_type: "Bearer", access_token: "at2", expires_in: 900, uid: "u1" } };
  if (c.url.endsWith("/session/me") && c.headers.Authorization === "Bearer at2") return { status: 200, body: { uid: "u1", email: "a@example.jp", email_verified: true, login_provider: "hub_id", source: "access" } };
  return { status: 500, body: { error: "unexpected" } };
};
await signInWithPassword("a@example.jp", "secret-pass");
calls = [];
res = await me();
eq(res.email, "a@example.jp", "me() は /session/me の戻り値");
eq(calls.map((c) => [c.method, c.url.replace("https://auth.sk-hub.jp", ""), c.headers.Authorization || ""]), [
  ["GET", "/session/me", "Bearer at1"],
  ["POST", "/session/refresh", ""],
  ["GET", "/session/me", "Bearer at2"]
], "401 → refresh → やり直し（1 回だけ）");
eq(currentSession().token, "at2", "やり直しのあとは新しいトークン");

// 8-2. 401 で refresh も 401 なら元のエラーを投げる
calls = [];
handler = (c) => {
  if (c.url.endsWith("/session/me")) return { status: 401, body: { error: "invalid-token" } };
  if (c.url.endsWith("/session/refresh")) return { status: 401, body: { error: "invalid-refresh-token" } };
  return { status: 500, body: {} };
};
thrown = null;
try { await me(); } catch (x) { thrown = x; }
eq([thrown.status, thrown.code], [401, "sk/auth-invalid-token"], "refresh も失敗したら元の 401");
eq(currentSession(), null, "セッションは消える");

// 8-3. セッションが無く refresh もできなければ、refresh の理由を投げる
resetAuthClientState();
configureAuthClient({ now: () => clock, fetch: async () => new Response(JSON.stringify({ error: "invalid-refresh-token" }), { status: 401 }) });
thrown = null;
try { await me(); } catch (x) { thrown = x; }
eq(thrown.code, "sk/auth-invalid-refresh-token", "未ログインで me() は refresh の理由");

// ---------- 9. サインアップ・メール確認・パスワード再設定（Cookie も Bearer も要らない） ----------
resetAuthClientState();
calls = [];
configureAuthClient({ fetch: testFetch, now: () => clock });
handler = () => ({ status: 200, body: { ok: true } });
eq(await signUp(" New@Example.JP ", "password-1"), { ok: true }, "signUp");
eq([calls.at(-1).url, calls.at(-1).method, calls.at(-1).body], ["https://auth.sk-hub.jp/auth/password/signup", "POST", { email: "new@example.jp", password: "password-1" }], "POST /auth/password/signup");
ok(!calls.at(-1).headers.Authorization, "signup にトークンは付けない");
await verifyEmail("et_abc");
eq([calls.at(-1).url, calls.at(-1).body], ["https://auth.sk-hub.jp/auth/email/verify", { token: "et_abc" }], "POST /auth/email/verify");
await resendVerification("New@Example.JP");
eq([calls.at(-1).url, calls.at(-1).body], ["https://auth.sk-hub.jp/auth/email/resend", { email: "new@example.jp" }], "POST /auth/email/resend");
await requestPasswordReset("a@example.jp");
eq([calls.at(-1).url, calls.at(-1).body], ["https://auth.sk-hub.jp/auth/password/reset/request", { email: "a@example.jp" }], "POST /auth/password/reset/request");
await confirmPasswordReset("et_reset", "new-password-9");
eq([calls.at(-1).url, calls.at(-1).body], ["https://auth.sk-hub.jp/auth/password/reset/confirm", { token: "et_reset", new_password: "new-password-9" }], "POST /auth/password/reset/confirm（new_password）");
await confirmEmailChange("et_change");
eq([calls.at(-1).url, calls.at(-1).body], ["https://auth.sk-hub.jp/auth/email/change/confirm", { token: "et_change" }], "POST /auth/email/change/confirm");

// 9-2. メール未設定（503 mail-not-configured）はそのまま伝える
handler = () => ({ status: 503, body: { error: "mail-not-configured" } });
for (const [name, fn] of [["signUp", () => signUp("a@example.jp", "password-1")], ["resendVerification", () => resendVerification("a@example.jp")], ["requestPasswordReset", () => requestPasswordReset("a@example.jp")]]) {
  thrown = null;
  try { await fn(); } catch (x) { thrown = x; }
  eq([thrown.status, thrown.code], [503, "sk/auth-mail-not-configured"], `${name} はメール未設定を伝える`);
}
// 9-3. 弱いパスワードは reason 付き
handler = () => ({ status: 400, body: { error: "invalid-password", reason: "too-short" } });
thrown = null;
try { await signUp("a@example.jp", "short"); } catch (x) { thrown = x; }
eq([thrown.code, thrown.reason], ["sk/auth-invalid-password", "too-short"], "invalid-password の reason");

// ---------- 10. ログイン中の操作（Bearer） ----------
resetAuthClientState();
calls = [];
clock = 1_800_000_000_000;
configureAuthClient({ fetch: testFetch, now: () => clock });
handler = (c) => {
  if (c.url.endsWith("/auth/password/login")) return LOGIN_OK;
  if (c.url.endsWith("/auth/password/change")) return { status: 200, body: { ok: true, revoked_others: true } };
  if (c.url.endsWith("/auth/email/change/request")) return { status: 200, body: { ok: true } };
  if (c.url.endsWith("/auth/reauth/password")) return { status: 200, body: { ok: true, token_type: "Bearer", access_token: "at-reauth", expires_in: 900, auth_time: Math.floor(clock / 1000) } };
  if (c.url.endsWith("/session/list")) return { status: 200, body: { sessions: [{ sid: "s1", current: true }, { sid: "s2", current: false }] } };
  if (c.url.endsWith("/session/s2") && c.method === "DELETE") return { status: 200, body: { ok: true, sid: "s2", current: false } };
  if (c.url.endsWith("/session/s1") && c.method === "DELETE") return { status: 200, body: { ok: true, sid: "s1", current: true } };
  if (c.url.endsWith("/session/revoke-all")) return { status: 200, body: { ok: true, kept_current: !!c.body.keep_current } };
  if (c.url.endsWith("/auth/methods")) return { status: 200, body: { methods: [{ provider: "password" }, { provider: "google" }], count: 2 } };
  if (c.url.endsWith("/auth/methods/google")) return { status: 200, body: { ok: true, provider: "google", current_session_ended: c.headers.Authorization === "Bearer at-good" } };
  if (c.url.endsWith("/auth/account") && c.method === "DELETE") return { status: 200, body: { ok: true } };
  return { status: 500, body: { error: "unexpected" } };
};
await signInWithPassword("a@example.jp", "secret-pass");
calls = [];
res = await changePassword({ newPassword: "new-password-1", revokeOthers: true, currentPassword: "secret-pass" });
eq(res.revoked_others, true, "changePassword の戻り値");
eq([calls.at(-1).url, calls.at(-1).method, calls.at(-1).headers.Authorization, calls.at(-1).body], [
  "https://auth.sk-hub.jp/auth/password/change", "POST", "Bearer at1", { new_password: "new-password-1", revoke_others: true, current_password: "secret-pass" }
], "POST /auth/password/change（Bearer・snake_case）");
await changePassword({ newPassword: "new-password-2" });
eq(calls.at(-1).body, { new_password: "new-password-2", revoke_others: false }, "現在のパスワード無しは current_password を送らない（最近の再認証で通す）");
await requestEmailChange({ newEmail: "B@Example.JP", currentPassword: "secret-pass" });
eq([calls.at(-1).url, calls.at(-1).method, calls.at(-1).headers.Authorization, calls.at(-1).body], [
  "https://auth.sk-hub.jp/auth/email/change/request", "POST", "Bearer at1", { new_email: "b@example.jp", current_password: "secret-pass" }
], "POST /auth/email/change/request");

res = await reauthPassword("secret-pass");
eq(res.authTime, Math.floor(clock / 1000), "reauthPassword は auth_time を返す");
eq([calls.at(-1).url, calls.at(-1).body, calls.at(-1).headers.Authorization], ["https://auth.sk-hub.jp/auth/reauth/password", { password: "secret-pass" }, "Bearer at1"], "POST /auth/reauth/password");
eq(currentSession(), { token: "at-reauth", expiresAt: clock + 900000, uid: "u1" }, "再認証の新しいアクセストークンを入れ直す（uid は残す）");

const sessions = await listSessions();
eq(sessions.map((s) => s.sid), ["s1", "s2"], "listSessions");
eq([calls.at(-1).method, calls.at(-1).url.replace("https://auth.sk-hub.jp", "")], ["GET", "/session/list"], "GET /session/list");
res = await revokeSession("s2");
eq([res.current, currentSession() && currentSession().token], [false, "at-reauth"], "他のセッションの失効では手元は消えない");
res = await revokeSession("s1");
eq([res.current, currentSession()], [true, null], "今のセッションの失効で手元も消す");

// ログインし直してから
await signInWithPassword("a@example.jp", "secret-pass");
res = await revokeAll({ keepCurrent: true });
eq([res.kept_current, calls.at(-1).body], [true, { keep_current: true }], "revoke-all keep_current");
ok(currentSession() !== null, "keep_current ならセッションは残る");
res = await revokeAll();
eq([res.kept_current, calls.at(-1).body, currentSession()], [false, {}, null], "revoke-all 既定は全失効して手元も消す");

await signInWithPassword("a@example.jp", "secret-pass");
const methods = await listMethods();
eq(methods.map((m) => m.provider), ["password", "google"], "listMethods");
eq([calls.at(-1).method, calls.at(-1).url.replace("https://auth.sk-hub.jp", "")], ["GET", "/auth/methods"], "GET /auth/methods");
res = await unlinkMethod("google");
eq([calls.at(-1).method, calls.at(-1).url.replace("https://auth.sk-hub.jp", ""), res.provider], ["DELETE", "/auth/methods/google", "google"], "DELETE /auth/methods/google");
ok(currentSession() !== null, "current_session_ended が false なら手元は残る");

res = await deleteAccount();
eq([calls.at(-1).method, calls.at(-1).url, calls.at(-1).headers.Authorization, res.ok, currentSession()], ["DELETE", "https://auth.sk-hub.jp/auth/account", "Bearer at1", true, null], "deleteAccount は DELETE /auth/account で手元も消す");

// 10-2. 最後の 1 手段は 409 last-method
handler = (c) => c.url.endsWith("/auth/password/login") ? LOGIN_OK
  : (c.url.endsWith("/auth/methods/password") ? { status: 409, body: { error: "last-method" } } : { status: 500, body: {} });
await signInWithPassword("a@example.jp", "secret-pass");
thrown = null;
try { await unlinkMethod("password"); } catch (x) { thrown = x; }
eq([thrown.status, thrown.code], [409, "sk/auth-last-method"], "最後の 1 手段は 409 last-method");

// ---------- 11. ログアウト ----------
resetAuthClientState();
calls = [];
configureAuthClient({ fetch: testFetch, now: () => clock });
handler = (c) => c.url.endsWith("/auth/password/login") ? LOGIN_OK : { status: 200, body: { ok: true } };
await signInWithPassword("a@example.jp", "secret-pass");
calls = [];
eq(await logout(), true, "logout は成功で true");
eq([calls.at(-1).url, calls.at(-1).method, calls.at(-1).credentials, calls.at(-1).body], ["https://auth.sk-hub.jp/session/logout", "POST", "include", {}], "POST /session/logout（Cookie）");
eq(currentSession(), null, "ログアウトで手元のセッションを消す");

configureAuthClient({ now: () => clock, fetch: async () => { throw new TypeError("failed to fetch"); } });
eq(await logout(), false, "通信できなくても logout は false で終わる（画面は止めない）");
eq(currentSession(), null, "手元のセッションは消えたまま");

// ---------- 12. ロック（navigator.locks があれば refresh を直列にする） ----------
resetAuthClientState();
let lockCalls = [];
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
try {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request: (name, fn) => { lockCalls.push(name); return fn(); } } } });
  configureAuthClient({ now: () => clock, fetch: async (url) => {
    if (String(url).endsWith("/auth/password/login")) return new Response(JSON.stringify(LOGIN_OK.body), { status: 200 });
    return new Response(JSON.stringify({ access_token: "at-lock", expires_in: 900, uid: "u1" }), { status: 200 });
  } });
  await signInWithPassword("a@example.jp", "secret-pass");
  clock += 900000;
  eq(await accessToken(), "at-lock", "navigator.locks の中で refresh できる");
  eq(lockCalls, ["sk-hub-auth-refresh"], "data-api.js と同じロック名で直列にする");
} finally {
  if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
}
resetAuthClientState();

// ---------- 13. Phase 6 PR 6-12-D（パスキー / LIFF の新 Auth 呼び出し） ----------
resetAuthClientState();
clock = 1_800_000_000_000;
configureAuthClient({ fetch: testFetch, now: () => clock });
{
  // 13-1. パスキーログイン options → verify でセッションが入る
  calls = [];
  handler = (c) => {
    if (c.url.endsWith("/passkey/login/options")) return { status: 200, body: { ticket: "tkt-1", options: { challenge: "chal-1", rpId: "sk-hub.jp", allowCredentials: [] } } };
    if (c.url.endsWith("/passkey/login/verify")) return { status: 200, body: { token_type: "Bearer", access_token: "at-pk", expires_in: 900, uid: "u-pk", login_provider: "passkey" } };
    return { status: 500, body: { error: "unexpected" } };
  };
  let p = await passkeyLoginOptions();
  eq([p.ticket, p.options.challenge], ["tkt-1", "chal-1"], "passkeyLoginOptions は { ticket, options } を返す");
  eq([calls[0].url, calls[0].method, calls[0].credentials, calls[0].body], ["https://auth.sk-hub.jp/passkey/login/options", "POST", "include", {}], "POST /passkey/login/options（Cookie を受け取る）");
  ok(!calls[0].headers.Authorization, "ログイン options に Authorization は付けない");
  calls = [];
  const pkRes = await verifyPasskeyLogin({ ticket: "tkt-1", response: { id: "cred-1" }, expectUid: "u-pk" });
  eq(pkRes, { uid: "u-pk", loginProvider: "passkey" }, "verifyPasskeyLogin の戻り値");
  eq(calls[0].body, { ticket: "tkt-1", response: { id: "cred-1" }, expectUid: "u-pk" }, "verify の本文");
  eq(currentSession(), { token: "at-pk", expiresAt: clock + 900000, uid: "u-pk" }, "パスキーログインでセッションが入る");
  calls = [];
  await verifyPasskeyLogin({ ticket: "tkt-2", response: { id: "cred-1" } });
  eq(calls[0].body, { ticket: "tkt-2", response: { id: "cred-1" } }, "expectUid なしなら本文に入れない");

  // 13-2. 登録 options / verify は Bearer を付ける
  calls = [];
  handler = (c) => {
    if (c.url.endsWith("/passkey/register/options")) return { status: 200, body: { ticket: "tkt-r", options: { challenge: "chal-r" } } };
    if (c.url.endsWith("/passkey/register/verify")) return { status: 200, body: { ok: true } };
    return { status: 500, body: { error: "unexpected" } };
  };
  const ro = await passkeyRegisterOptions({ userName: "a@example.jp", displayName: "A" });
  eq([ro.ticket, calls[0].headers.Authorization, calls[0].body], ["tkt-r", "Bearer at-pk", { userName: "a@example.jp", displayName: "A" }], "passkeyRegisterOptions は Bearer 付きで POST /passkey/register/options");
  calls = [];
  const rv = await verifyPasskeyRegistration({ ticket: "tkt-r", response: { id: "cred-2" }, name: "iPhone・Safari" });
  eq(rv, { ok: true }, "verifyPasskeyRegistration の戻り値");
  eq([calls[0].headers.Authorization, calls[0].body], ["Bearer at-pk", { ticket: "tkt-r", response: { id: "cred-2" }, name: "iPhone・Safari" }], "verifyPasskeyRegistration は Bearer 付きで POST /passkey/register/verify");

  // 13-2b. パスキーの管理: GET /auth/methods の passkeys と DELETE /passkey/:pid（どちらも Bearer）
  calls = [];
  handler = (c) => {
    if (c.url.endsWith("/auth/methods")) return { status: 200, body: { methods: [], count: 0, passkeys: [{ id: "0123456789abcdef", name: "iPhone・Safari", created_at: 1, last_used_at: 2 }], passkey_count: 1 } };
    if (c.url.endsWith("/passkey/0123456789abcdef") && c.method === "DELETE") return { status: 200, body: { ok: true, id: "0123456789abcdef" } };
    return { status: 500, body: { error: "unexpected" } };
  };
  const pks = await listPasskeys();
  eq([pks.length, pks[0].id, pks[0].name], [1, "0123456789abcdef", "iPhone・Safari"], "listPasskeys は GET /auth/methods の passkeys を返す");
  eq([calls.at(-1).method, calls.at(-1).url.replace("https://auth.sk-hub.jp", ""), calls.at(-1).headers.Authorization], ["GET", "/auth/methods", "Bearer at-pk"], "listPasskeys は Bearer 付きで GET /auth/methods");
  calls = [];
  const dp = await deletePasskey("0123456789abcdef");
  eq(dp, { ok: true, id: "0123456789abcdef" }, "deletePasskey の戻り値");
  eq([calls[0].method, calls[0].url.replace("https://auth.sk-hub.jp", ""), calls[0].headers.Authorization], ["DELETE", "/passkey/0123456789abcdef", "Bearer at-pk"], "DELETE /passkey/:pid（Bearer）");
  handler = (c) => c.url.endsWith("/auth/methods") ? { status: 200, body: { methods: [], count: 0 } } : { status: 409, body: { error: "last-method" } };
  eq(await listPasskeys(), [], "passkeys が無い応答では空の配列");
  let thrownPk = null;
  try { await deletePasskey("0123456789abcdef"); } catch (x) { thrownPk = x; }
  eq([thrownPk.status, thrownPk.code], [409, "sk/auth-last-method"], "最後の 1 つは 409 last-method（sk/auth-last-method）");

  // 13-3. LIFF: POST /auth/line/liff → line のセッション
  calls = [];
  handler = (c) => c.url.endsWith("/auth/line/liff") ? { status: 200, body: { token_type: "Bearer", access_token: "at-liff", expires_in: 900, uid: "u-line", login_provider: "line" } } : { status: 500, body: { error: "unexpected" } };
  const lf = await signInWithLiff("liff-token-abc");
  eq(lf, { uid: "u-line", loginProvider: "line" }, "signInWithLiff の戻り値");
  eq(calls[0].url, "https://auth.sk-hub.jp/auth/line/liff", "POST /auth/line/liff");
  eq(calls[0].body, { accessToken: "liff-token-abc" }, "本文は { accessToken }");
  eq(currentSession(), { token: "at-liff", expiresAt: clock + 900000, uid: "u-line" }, "LIFF ログインでセッションが入る");
  // 未連携は 403 not-linked（AuthApiError）
  configureAuthClient({ now: () => clock, fetch: async () => new Response(JSON.stringify({ error: "not-linked" }), { status: 403 }) });
  let thrown2 = null;
  try { await signInWithLiff("liff-token-abc"); } catch (x) { thrown2 = x; }
  eq([thrown2.status, thrown2.code], [403, "sk/auth-not-linked"], "LIFF の未連携は 403 not-linked");
  resetAuthClientState();
}

console.log(`auth-client tests: ALL PASSED (${passed} checks)`);
