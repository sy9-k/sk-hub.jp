// node assets/hub/account-session.test.mjs
// Phase 6 PR 6-13-B: AUTH_CLIENT_V2 が ON のときのセッションの源（assets/hub/account-session.js と assets/hub/account.js の分岐）のテスト
//   ・account-session.js は純粋な関数だけなので、そのまま import して動かす（外部通信なし）
//   ・account.js は Firebase SDK の https import を持つため Node からは読み込めない。分岐の配線と、既定 OFF で従来の経路が残っていることをソースで確かめる
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { sessionUserFromMe, claimsFromMe, providerIdForLoginProvider, providerDataFromLoginProvider } from "./account-session.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");

let passed = 0;
const ok = (name, cond, extra) => { assert.ok(cond, name + (extra !== undefined ? " :: " + JSON.stringify(extra) : "")); passed++; };
const eq = (a, b, name) => { assert.deepEqual(a, b, name); passed++; };

// ---------- 1. セッションユーザーを作る（GET /session/me → Firebase User と同じ形） ----------
const NOW_SEC = 1_800_000_000;
const ME_GOOGLE = { uid: "u1", email: "sakuei@example.com", email_verified: true, login_provider: "google", auth_time: NOW_SEC, expires_at: NOW_SEC + 900, source: "access" };

eq(sessionUserFromMe(null), null, "応答なしは null");
eq(sessionUserFromMe({}), null, "uid なしは null");
eq(sessionUserFromMe({ uid: "" }), null, "uid が空は null");
eq(sessionUserFromMe("x"), null, "オブジェクトでないものは null");

{
  let tokenCalls = 0;
  const user = sessionUserFromMe(ME_GOOGLE, { getToken: async () => { tokenCalls++; return "at-" + tokenCalls; } });
  eq([user.uid, user.email, user.emailVerified], ["u1", "sakuei@example.com", true], "uid・email・emailVerified");
  eq(user.displayName, "", "displayName は空（新しいセッションは名前を持たない）");
  eq(user.photoURL, "", "photoURL は空");
  eq(user.loginProvider, "google", "loginProvider");
  eq(user.isNewAuthSession, true, "新しいセッションのユーザーだと分かる印");
  eq(user.providerData.map((p) => p.providerId), ["google.com"], "providerData は login_provider から直した 1 件（loginsOf が使える）");
  eq(user.claims, { email: "sakuei@example.com", email_verified: true, login_provider: "google", google: true, sso: true }, "claims はアクセストークンと同じ意味");
  eq(await user.getIdToken(), "at-1", "getIdToken は呼ばれるたびにいまのアクセストークンを取る");
  eq(await user.getIdToken(), "at-2", "2 回目も取り直す");

  const tok = await user.getIdTokenResult();
  eq(tok.token, "at-3", "getIdTokenResult.token");
  eq(tok.signInProvider, "google", "signInProvider は login_provider（custom ではない）");
  eq(new Date(tok.authTime).getTime(), NOW_SEC * 1000, "authTime は ISO 文字列（秒から）");
  eq(new Date(tok.expirationTime).getTime(), (NOW_SEC + 900) * 1000, "expirationTime は expires_at から");
  eq(tok.claims, user.claims, "getIdTokenResult.claims は同じ内容のコピー");
  ok(tok.claims !== user.claims, "claims はコピーを返す（外から書き換えても中身は変わらない）");

  // assets/hub/invite.js の「ログイン引き継ぎの写し（custom トークン）」の判定に当たらない
  const bridged = tok.claims.sso === true && tok.claims.hub_id !== true && !tok.claims.skLogin && tok.signInProvider === "custom";
  eq(bridged, false, "新しいセッションは invite.js の引き継ぎ（bridged）判定に当たらない");
}

// getToken が無い・失敗したときは空文字（例外にしない）
{
  const user = sessionUserFromMe(ME_GOOGLE);
  eq(await user.getIdToken(), "", "getToken が無ければ空文字");
  const failing = sessionUserFromMe(ME_GOOGLE, { getToken: async () => { throw new Error("network"); } });
  eq(await failing.getIdToken(), "", "getToken が失敗しても空文字");
  eq((await failing.getIdTokenResult()).token, "", "getIdTokenResult も空文字のトークンで返す");
}

// ログイン方法ごとのクレームと providerData
{
  const hub = sessionUserFromMe({ uid: "u1", email: "a@example.com", email_verified: true, login_provider: "hub_id" });
  eq(hub.claims, { email: "a@example.com", email_verified: true, login_provider: "hub_id", hub_id: true, sso: true }, "SK Hub ID は hub_id: true（google は付かない）");
  eq(hub.providerData.map((p) => p.providerId), ["password"], "SK Hub ID の providerData は password（hasPasswordProvider が true）");
  ok(hub.providerData.some((p) => p.providerId === "password"), "hasPasswordProvider と同じ見方でパスワードあり");

  const gh = sessionUserFromMe({ uid: "u1", email: "a@example.com", email_verified: true, login_provider: "github" });
  eq(gh.claims.google, undefined, "GitHub に google クレームは付かない");
  eq(gh.providerData.map((p) => p.providerId), ["github.com"], "GitHub の providerData");
  eq(gh.claims.sso, true, "GitHub も sso: true");

  const line = sessionUserFromMe({ uid: "u1", email: "", email_verified: false, login_provider: "line" });
  eq(line.claims.skLogin, "line", "LINE は skLogin: line");
  eq(line.claims.google, undefined, "LINE に google は付かない");
  eq(line.providerData.map((p) => p.providerId), ["line"], "LINE の providerData");

  const unverified = sessionUserFromMe({ uid: "u1", email: "a@example.com", email_verified: false, login_provider: "google" });
  eq(unverified.claims.google, undefined, "Google でもメール未確認なら google: false にしない（クレームなし）");
  eq(unverified.emailVerified, false, "emailVerified は false");

  eq(sessionUserFromMe({ uid: "u1", login_provider: "anonymous" }).claims.sso, undefined, "匿名には sso を付けない");
  eq(sessionUserFromMe({ uid: "u1", login_provider: "unknown" }).claims.sso, undefined, "unknown には sso を付けない");
}

// reload（メール確認の状態などを確かめ直す）
{
  let calls = 0;
  const fresh = [
    { uid: "u1", email: "a@example.com", email_verified: false, login_provider: "google" },
    { uid: "u1", email: "a@example.com", email_verified: true, login_provider: "google" },
    { uid: "u-other", email: "x@example.com", email_verified: true, login_provider: "github" }
  ];
  const results = [fresh[1], fresh[2]];
  const user = sessionUserFromMe(fresh[0], { refresh: async () => results[Math.min(calls++, results.length - 1)] });
  eq(user.emailVerified, false, "はじめは未確認");
  await user.reload();
  eq([user.emailVerified, user.claims.google, calls], [true, true, 1], "reload で確認済みに変わる");
  await user.reload();
  eq([user.email, user.loginProvider, calls], ["a@example.com", "google", 2], "別の uid が返ってきたら入れ替えない");
  const noRefresh = sessionUserFromMe(fresh[0]);
  await noRefresh.reload();
  eq(noRefresh.emailVerified, false, "refresh が無ければ reload は何もしない");
  const failing = sessionUserFromMe(fresh[0], { refresh: async () => { throw new Error("network"); } });
  await failing.reload();
  eq(failing.emailVerified, false, "refresh が失敗しても元の値のまま");
}

// 純粋な対応表
eq(providerIdForLoginProvider("google"), "google.com", "google → google.com");
eq(providerIdForLoginProvider("hub_id"), "password", "hub_id → password");
eq(providerIdForLoginProvider("passkey"), "passkey", "passkey → passkey");
eq(providerIdForLoginProvider("sso"), "", "sso は Firebase の providerId に対応しない");
eq(providerDataFromLoginProvider("sso"), [], "対応しない login_provider の providerData は空");
eq(claimsFromMe(null), { email: "", email_verified: false, login_provider: "" }, "claimsFromMe(null) は空の形");

// ---------- 2. account.js の分岐（ソースで確かめる） ----------
const src = readFileSync(join(here, "account.js"), "utf8");

// 2-1. 新しい認証基盤の部品を使う配線
ok(src.includes('import { isAuthClientV2, me as authClientMe, accessToken as authClientToken } from "./auth-client.js";'), "account.js は auth-client.js の isAuthClientV2・me・accessToken を使う");
ok(src.includes('import { sessionUserFromMe } from "./account-session.js";'), "account.js は account-session.js の sessionUserFromMe を使う");
ok(/async function newAuthCurrentUser\(\) \{\s*try \{\s*const data = await authClientMe\(\);\s*return sessionUserFromMe\(data, \{ getToken: \(\) => authClientToken\(\), refresh: \(\) => authClientMe\(\) \}\);/.test(src), "newAuthCurrentUser は GET /session/me と auth-client の accessToken でセッションユーザーを作る");

// 2-2. フラグ ON の分岐（currentUser・watchMainAuth・watchAccount・backgroundSync・signOutAccount）
ok(/export function currentUser\(\) \{\s*if \(isAuthClientV2\(\)\) return newAuthCurrentUser\(\);/.test(src), "currentUser は V2 で新 Auth のセッション（newAuthCurrentUser）");
ok(/export function watchMainAuth\(callback\) \{\s*if \(isAuthClientV2\(\)\) \{\s*let stopped = false;\s*newAuthCurrentUser\(\)\.then\(\(user\) => \{ if \(!stopped\) callback\(user\); \}\);\s*return \(\) => \{ stopped = true; \};\s*\}\s*return onAuthStateChanged\(auth, callback\);/.test(src), "watchMainAuth は V2 で /session/me を 1 回確かめて知らせる（OFF は onAuthStateChanged）");
ok(src.includes("if (isAuthClientV2()) return watchSessionAuth(callback);"), "watchAccount は V2 で watchSessionAuth（Firebase も SSO 引き継ぎも使わない）");
ok(src.includes("if (isAuthClientV2()) return backgroundSyncV2();"), "backgroundSync は V2 で backgroundSyncV2");
ok(/export async function signOutAccount\(\) \{[\s\S]*?if \(isAuthClientV2\(\)\) \{[\s\S]*?await authLogout\(\)\.catch\(\(\) => \{\}\);[\s\S]*?return;[\s\S]*?\}\s*\/\/ 引き継ぎが有効なサイトか/.test(src), "signOutAccount は V2 で authLogout（auth-client の logout）だけして戻る");
ok(src.includes("export const externalResult = isAuthClientV2() ? Promise.resolve(null) : (async () => {"), "externalResult は V2 では使わない（LINE・Kakao の戻り処理を動かさない）");
ok(src.includes("export const redirectResult = isAuthClientV2() ? Promise.resolve(null) : getRedirectResult(auth)"), "redirectResult は V2 では Firebase を呼ばない");
ok(/function watchSessionAuth\(callback\) \{\s*let stopped = false;\s*newAuthCurrentUser\(\)\.then\(\(user\) => \{ if \(!stopped\) handleAuthUser\(user, callback\); \}\);\s*return \(\) => \{ stopped = true; \};\s*\}/.test(src), "watchSessionAuth は /session/me のユーザーを同じ handleAuthUser に渡す");
ok(/async function handleAuthUser\(user, callback\) \{/.test(src), "handleAuthUser は Firebase のときと共通（V2 と OFF で同じ状態判定）");
ok(src.includes("return onAuthStateChanged(auth, (user) => { handleAuthUser(user, callback); });"), "watchAuth（OFF）は従来どおり onAuthStateChanged を handleAuthUser につなぐ");

// 2-3. 既定 OFF（フラグ false）のときの従来経路が残っている（消していない）
ok(src.includes("const viaAccount = ssoActive();"), "signOutAccount（OFF）の SSO ログアウトの経路が残っている");
ok(src.includes("await signOut(auth);"), "signOutAccount（OFF）の Firebase signOut が残っている");
ok(src.includes("if (DATA_API_ENABLED) await authLogout().catch(() => {});"), "signOutAccount（OFF）の新 Auth セッション失効が残っている");
ok(src.includes("const synced = ssoActive() ? ssoSyncRecent() : Promise.resolve();"), "currentUser（OFF）の SSO 同期が残っている");
ok(src.includes("const sso = ssoActive() ? ssoSync().catch(() => {}) : Promise.resolve();"), "watchAccount（OFF）の SSO 同期が残っている");
ok(src.includes("const stop = onAuthStateChanged(auth, async (user) => {"), "backgroundSync（OFF）の onAuthStateChanged が残っている");
ok(src.includes("const reply = await fetch(SSO_API + \"/exchange\""), "ssoSyncRun（OFF）の SSO ブリッジ呼び出しが残っている");
ok(src.includes("setFirebaseTokenProvider(async () => (auth.currentUser ?"), "Firebase のトークンの取り出し口の登録が残っている");
ok(src.includes("export function watchHubId(callback) { return onAuthStateChanged(hubIdAuth(), callback); }"), "SK Hub ID の watchHubId は残っている");

// 2-4. 新 Auth 未対応の経路（パスキー・LINE・Kakao・LIFF・SK Hub ID・Artichoke）は消さずに温存
for (const [name, needle] of [
  ["signIn（google/github/microsoft・パスキー・LINE/Kakao）", "export async function signIn(key = \"google\")"],
  ["LINE・Kakao への移動 goExternal", "async function goExternal(key, mode, returnTo = location.href, user = null)"],
  ["LIFF signInWithLiff", "export async function signInWithLiff(accessToken, create = false)"],
  ["パスキー passkeyToken", "async function passkeyToken(expectUid)"],
  ["パスキー登録 registerPasskey", "async function registerPasskey(user)"],
  ["SK Hub ID ログイン signInWithHubId", "export async function signInWithHubId(email, password)"],
  ["SK Hub ID 作成 createAccountWithHubId", "export async function createAccountWithHubId()"],
  ["SK Hub ID 再設定 sendHubIdPasswordReset", "export async function sendHubIdPasswordReset(email, idAuth = null)"],
  ["SK Hub ID 作成 createHubId", "export async function createHubId(email, password)"],
  ["SK Hub ID 確認メール resendHubIdVerification", "export async function resendHubIdVerification(user)"],
  ["SK Hub ID パスワード設定 setHubIdPassword", "export async function setHubIdPassword(user, email, newPassword)"],
  ["SK Hub ID パスワード変更 changeHubIdPassword", "export async function changeHubIdPassword(user, currentPassword, newPassword)"],
  ["SK Hub ID メール変更 changeHubIdEmail", "export async function changeHubIdEmail(user, newEmail)"],
  ["SK Hub ID 削除 deleteHubId", "export async function deleteHubId(user)"],
  ["本人確認 confirmIdentity", "export async function confirmIdentity(user, returnTo = location.href)"],
  ["ログイン手段の追加 linkLogin", "export function linkLogin(user, key)"],
  ["ログイン手段の解除 unlinkLogin", "export async function unlinkLogin(user, key)"],
  ["SSO のログイン引き継ぎ ssoSyncRun", "async function ssoSyncRun()"],
  ["Artichoke カスタムトークン signInWithSkCustomToken", "export function signInWithSkCustomToken(token)"]
]) {
  ok(src.includes(needle), "温存: " + name);
}
// フラグ ON でも Firebase のログイン関数を消してはいない（signInWithPopup・signInWithCustomToken が残っている）
ok(src.includes("signInWithPopup(auth, provider(key))"), "signInWithPopup の経路が残っている");
ok(src.includes("signInWithCustomToken(auth, token)"), "signInWithCustomToken の経路が残っている");

// 2-5. account-session.js は Firebase・DOM・ネットワークを読み込まない（純粋）
const sessionSrc = readFileSync(join(here, "account-session.js"), "utf8");
ok(!/firebasejs|gstatic\.com|firebase-config\.js/.test(sessionSrc), "account-session.js は Firebase SDK を参照しない");
ok(!/\bdocument\b|\bwindow\b|localStorage|fetch\(/.test(sessionSrc), "account-session.js は DOM・保存領域・通信を持たない");
ok(!/^\s*import\s/m.test(sessionSrc), "account-session.js は import を持たない（純粋な関数だけ）");

// ---------- 3. data-api.js と auth-client.js のフラグの配線 ----------
{
  const dataApiSrc = readFileSync(join(here, "data-api.js"), "utf8");
  ok(dataApiSrc.includes("if (isAuthClientV2()) {\n    const token = await authClientAccessToken({ forceRefresh });"), "data-api.js の getAccessToken は V2 で auth-client のトークンだけを返す");
  ok(dataApiSrc.includes("async function exchangeSession(idToken, uid)"), "data-api.js の /session/exchange（OFF 用）は残っている");
  ok(dataApiSrc.includes("if (fb.token) {"), "data-api.js の Firebase ID トークンのフォールバック（OFF 用）は残っている");
  // V2 の早期 return が exchangeSession の呼び出しより前にある
  const getTokenStart = dataApiSrc.indexOf("export async function getAccessToken");
  const v2Branch = dataApiSrc.indexOf("if (isAuthClientV2()) {", getTokenStart);
  const exchangeCall = dataApiSrc.indexOf("await exchangeSession(fb.token, fb.uid)", getTokenStart);
  const fbFallback = dataApiSrc.indexOf('return { token: fb.token, source: "firebase" };', getTokenStart);
  ok(getTokenStart >= 0 && v2Branch > getTokenStart, "getAccessToken に V2 の分岐がある");
  ok(v2Branch < exchangeCall && v2Branch < fbFallback, "V2 の分岐は exchange・Firebase フォールバックより前（return で抜ける）");
  const authSrc = readFileSync(join(here, "auth-client.js"), "utf8");
  ok(/export const AUTH_CLIENT_V2 = false;/.test(authSrc), "auth-client.js の AUTH_CLIENT_V2 は既定 false");
  ok(authSrc.includes("export function isAuthClientV2()"), "auth-client.js に isAuthClientV2() がある");
}

console.log(`account-session tests: ALL PASSED (${passed} checks)`);
