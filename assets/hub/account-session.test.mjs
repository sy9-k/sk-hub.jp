// node assets/hub/account-session.test.mjs
// Phase 6 PR 6-13-B: AUTH_CLIENT_V2 が ON のときのセッションの源（assets/hub/account-session.js と assets/hub/account.js の分岐）のテスト
//   ・account-session.js は純粋な関数だけなので、そのまま import して動かす（外部通信なし）
//   ・account.js は Firebase SDK の https import を持つため Node からは読み込めない。分岐の配線と、既定 OFF で従来の経路が残っていることをソースで確かめる
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  sessionUserFromMe, claimsFromMe, providerIdForLoginProvider, providerDataFromLoginProvider,
  usesNewAuthLogin, isFirebaseKeptLogin, hubIdCodeFromAuthError, needsLegacyHubIdFallback,
  loginKeysFromMethods, loginKeysFromProviderData, loginKeysForOverview, signOutRelayTarget, isSignOutRelayArrival,
  DISPLAY_NAME_MAX, PHOTO_URL_MAX, safeDisplayName, safePhotoUrl
} from "./account-session.js";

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
  eq(user.displayName, "", "displayName は応答に display_name が無ければ空");
  eq(user.photoURL, "", "photoURL は応答に photo_url が無ければ空");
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

// ---------- 表示用の名前・アイコン（GET /session/me の display_name / photo_url → displayName / photoURL） ----------
{
  // 取り込んだ名前・https のアイコンがそのまま user.displayName / user.photoURL と providerData に入る
  const withProfile = sessionUserFromMe({
    ...ME_GOOGLE, display_name: " 亥榮 SK ", photo_url: "https://lh3.googleusercontent.com/a/profile1"
  });
  eq(withProfile.displayName, "亥榮 SK", "display_name が displayName に入る（前後の空白は落とす）");
  eq(withProfile.photoURL, "https://lh3.googleusercontent.com/a/profile1", "photo_url が photoURL に入る");
  eq(withProfile.providerData[0].displayName, "亥榮 SK", "providerData にも名前を渡す");
  eq(withProfile.providerData[0].photoURL, "https://lh3.googleusercontent.com/a/profile1", "providerData にもアイコンを渡す");

  // photo_url は https:// だけ。javascript:・data:・http: などは空にする（img.src に入れない）
  for (const bad of ["javascript:alert(1)", "data:image/png;base64,AAAA", "http://example.com/p.png", "//example.com/p.png", "not a url", 123, null]) {
    eq(sessionUserFromMe({ ...ME_GOOGLE, display_name: "SK", photo_url: bad }).photoURL, "", "https 以外の photo_url は空: " + String(bad));
  }
  for (const bad of ["javascript:alert(document.cookie)", "vbscript:msgbox(1)", "  JaVaScRiPt:alert(1)"]) {
    eq(safePhotoUrl(bad), "", "safePhotoUrl は javascript: 系を弾く: " + bad);
  }
  eq(sessionUserFromMe({ ...ME_GOOGLE, photo_url: "https://example.com/p.png" }).photoURL, "https://example.com/p.png", "https は通る");
  eq(sessionUserFromMe({ ...ME_GOOGLE, photo_url: "https://user:pass@example.com/p.png" }).photoURL, "", "資格情報付きの https URL は弾く");
  eq(sessionUserFromMe({ ...ME_GOOGLE, photo_url: "https://example.com/" + "a".repeat(500) }).photoURL, "", "512 文字を超える URL は弾く");

  // 名前は 100 文字まで・制御文字は空白に・文字列以外は空
  eq(DISPLAY_NAME_MAX, 100, "DISPLAY_NAME_MAX");
  eq(PHOTO_URL_MAX, 512, "PHOTO_URL_MAX");
  eq(safeDisplayName("a".repeat(150)), "a".repeat(100), "100 文字までに切る");
  eq(safeDisplayName("😀".repeat(120)), "😀".repeat(100), "サロゲートペアを分割しない");
  eq(safeDisplayName("SK\n\tHub"), "SK Hub", "制御文字は空白に・連続する空白は 1 つに");
  eq(safeDisplayName("   \n "), "", "空白だけは空");
  eq(safeDisplayName(null), "", "文字列以外は空");
  eq(sessionUserFromMe({ ...ME_GOOGLE, display_name: 123 }).displayName, "", "数値の display_name は空");

  // reload でも displayName / photoURL を入れ替える（同じ uid のときだけ）
  const first = { uid: "u1", email: "a@example.com", email_verified: true, login_provider: "google", display_name: "古い名前", photo_url: "https://example.com/old.png" };
  const second = { uid: "u1", email: "a@example.com", email_verified: true, login_provider: "google", display_name: "新しい名前", photo_url: "https://example.com/new.png" };
  const u = sessionUserFromMe(first, { refresh: async () => second });
  eq([u.displayName, u.photoURL], ["古い名前", "https://example.com/old.png"], "はじめの名前・アイコン");
  await u.reload();
  eq([u.displayName, u.photoURL], ["新しい名前", "https://example.com/new.png"], "reload で名前・アイコンも入れ替える");
  eq(u.providerData[0].displayName, "新しい名前", "reload で providerData の名前も入れ替える");
  const other = sessionUserFromMe(first, { refresh: async () => ({ ...second, uid: "u-other", display_name: "他人", photo_url: "https://example.com/other.png" }) });
  await other.reload();
  eq([other.displayName, other.photoURL], ["古い名前", "https://example.com/old.png"], "別の uid が返ってきたら名前・アイコンも入れ替えない");

  // 既存の accounts.profile の優先ルール（assets/hub/account.js の profileOf）は変えていない:
  //   p.name || user.displayName・avatar === "letter" なら user.photoURL は使わない
  const accountSrc = readFileSync(join(here, "account.js"), "utf8");
  ok(accountSrc.includes("const name = (p.name || user.displayName || \"\").trim();"), "profileOf は本人の名前（accounts.profile.name）を user.displayName より優先する");
  ok(accountSrc.includes("const photo = p.avatar !== \"letter\" && user.photoURL ? user.photoURL : \"\";"), "profileOf は avatar=letter なら user.photoURL を使わない");
}

// 純粋な対応表
eq(providerIdForLoginProvider("google"), "google.com", "google → google.com");
eq(providerIdForLoginProvider("hub_id"), "password", "hub_id → password");
eq(providerIdForLoginProvider("passkey"), "passkey", "passkey → passkey");
eq(providerIdForLoginProvider("sso"), "", "sso は Firebase の providerId に対応しない");
eq(providerDataFromLoginProvider("sso"), [], "対応しない login_provider の providerData は空");
eq(claimsFromMe(null), { email: "", email_verified: false, login_provider: "" }, "claimsFromMe(null) は空の形");

// ---------- 1b. Phase 6 PR 6-14（併用移行）の純粋な部品 ----------
eq([usesNewAuthLogin("google"), usesNewAuthLogin("github")], [true, true], "Google・GitHub は新 Auth のログイン");
eq([usesNewAuthLogin("microsoft"), usesNewAuthLogin("line"), usesNewAuthLogin("kakao"), usesNewAuthLogin("passkey")], [true, false, false, false], "Microsoft は新 Auth、LINE・Kakao・パスキーは Firebase 側");
eq([isFirebaseKeptLogin("line"), isFirebaseKeptLogin("kakao"), isFirebaseKeptLogin("passkey"), isFirebaseKeptLogin("google")], [true, true, true, false], "残す 3 手段（LINE・Kakao・パスキー）");
eq(hubIdCodeFromAuthError({ code: "sk/auth-invalid-credentials" }), "sk/hub-id-invalid", "invalid-credentials → hub-id-invalid");
eq(hubIdCodeFromAuthError({ code: "sk/auth-email-not-verified" }), "sk/hub-id-unverified", "email-not-verified → hub-id-unverified");
eq(hubIdCodeFromAuthError({ code: "sk/auth-disabled" }), "sk/hub-id-disabled", "disabled → hub-id-disabled");
eq(hubIdCodeFromAuthError({ code: "sk/auth-rate-limited" }), "sk/hub-id-too-many", "rate-limited → hub-id-too-many");
eq(hubIdCodeFromAuthError({ code: "sk/auth-mail-not-configured" }), "sk/hub-id-mail-not-configured", "mail-not-configured");
eq(hubIdCodeFromAuthError({ code: "sk/auth-network" }), "auth/network-request-failed", "network");
eq(hubIdCodeFromAuthError({ code: "sk/auth-reauth-required" }), "auth/requires-recent-login", "reauth-required");
eq(hubIdCodeFromAuthError({ code: "sk/auth-token-used" }), "sk/hub-id-token-used", "token-used");
eq(hubIdCodeFromAuthError({ code: "sk/auth-invalid-password", reason: "too-short" }), "sk/hub-id-weak-password", "invalid-password too-short");
eq(hubIdCodeFromAuthError({ code: "sk/auth-invalid-password", reason: "same-as-email" }), "sk/hub-id-password-same-as-email", "invalid-password same-as-email");
eq(hubIdCodeFromAuthError({ code: "sk/auth-unknown" }), "sk/hub-id-failed", "知らないコードは hub-id-failed");
// Phase 6 PR 6-16: 新 Auth の新規サインアップの受け皿で、同じメールが別のログイン方法に使われていたとき
eq(hubIdCodeFromAuthError({ code: "sk/auth-link-needed" }), "sk/hub-id-link-needed", "link-needed → hub-id-link-needed");
eq([needsLegacyHubIdFallback({ code: "sk/auth-not-linked" }), needsLegacyHubIdFallback({ code: "sk/auth-invalid-credentials" })], [true, false], "未連携のときだけ従来の hub-id に戻す");

// ---------- 2. account.js の分岐（ソースで確かめる） ----------
const src = readFileSync(join(here, "account.js"), "utf8");

// 2-1. 新しい認証基盤の部品を使う配線
ok(/import \{[\s\S]*?isAuthClientV2, me as authClientMe, accessToken as authClientToken[\s\S]*?\} from "\.\/auth-client\.js";/.test(src), "account.js は auth-client.js の isAuthClientV2・me・accessToken を使う");
ok(/import \{[^}]*sessionUserFromMe[^}]*\} from "\.\/account-session\.js";/.test(src), "account.js は account-session.js の sessionUserFromMe を使う");
ok(/async function newAuthCurrentUser\(\) \{\s*try \{\s*const data = await authClientMe\(\);\s*return sessionUserFromMe\(data, \{ getToken: \(\) => authClientToken\(\), refresh: \(\) => authClientMe\(\) \}\);/.test(src), "newAuthCurrentUser は GET /session/me と auth-client の accessToken でセッションユーザーを作る");

// 2-2. フラグ ON（併用移行）の分岐（currentUser・watchMainAuth・watchAccount・backgroundSync・signOutAccount）
ok(/export function currentUser\(\) \{\s*if \(isAuthClientV2\(\)\) return hybridCurrentUser\(\);/.test(src), "currentUser は V2 で新 Auth → Firebase の順で見る（hybridCurrentUser）");
ok(/async function hybridCurrentUser\(\) \{\s*const viaNew = await newAuthCurrentUser\(\);\s*if \(viaNew\) return viaNew;\s*return new Promise\(\(resolve\) => \{\s*const stop = onAuthStateChanged\(auth, \(user\) => \{ stop\(\); resolve\(user\); \}\);/.test(src), "hybridCurrentUser は新 Auth のセッションが無ければ Firebase の従来セッションに戻る");
ok(/export function watchMainAuth\(callback\) \{\s*if \(isAuthClientV2\(\)\) \{[\s\S]*?newAuthCurrentUser\(\)\.then\(\(user\) => \{[\s\S]*?if \(user\) \{ callback\(user\); return; \}[\s\S]*?unsub = onAuthStateChanged\(auth, callback\);[\s\S]*?return onAuthStateChanged\(auth, callback\);/.test(src), "watchMainAuth は V2 で新 Auth → Firebase の順（OFF は onAuthStateChanged）");
ok(src.includes("if (isAuthClientV2()) return watchHybridAuth(callback);"), "watchAccount は V2 で watchHybridAuth（新 Auth → Firebase）");
ok(src.includes("if (isAuthClientV2()) return backgroundSyncHybrid();"), "backgroundSync は V2 で backgroundSyncHybrid");
ok(/export async function signOutAccount\(options = \{\}\) \{[\s\S]*?if \(isAuthClientV2\(\)\) \{[\s\S]*?await authLogout\(\)\.catch\(\(\) => \{\}\);[\s\S]*?await signOut\(auth\)\.catch\(\(\) => \{\}\);[\s\S]*?return;[\s\S]*?\}\s*\/\/ 引き継ぎが有効なサイトか/.test(src), "signOutAccount は V2 で新 Auth と Firebase の両方をログアウトする");
ok(src.includes("export const externalResult = (async () => {") && !src.includes("export const externalResult = isAuthClientV2()"), "externalResult は V2 でも LINE・Kakao の戻り処理を行う");
ok(src.includes("export const redirectResult = isAuthClientV2() ? Promise.resolve(null) : getRedirectResult(auth)"), "redirectResult は V2 では Firebase を呼ばない");
ok(/function watchHybridAuth\(callback\) \{\s*let stopped = false, stopFirebase = null;\s*\(async \(\) => \{\s*try \{ await externalResult; \}[\s\S]*?const user = await newAuthCurrentUser\(\);[\s\S]*?if \(user\) \{ handleAuthUser\(user, callback\); return; \}[\s\S]*?stopFirebase = watchAuth\(callback\);/.test(src), "watchHybridAuth は externalResult → 新 Auth → Firebase の順で handleAuthUser／watchAuth につなぐ");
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
  ["SK Hub ID メール変更 changeHubIdEmail", "export async function changeHubIdEmail(user, newEmail, currentPassword = \"\")"],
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
  ok(dataApiSrc.includes("if (isAuthClientV2()) {\n    const token = await authClientAccessToken({ forceRefresh });\n    if (token) return { token, source: \"session\" };"), "data-api.js の getAccessToken は V2 で auth-client のトークンを優先する");
  ok(/if \(isAuthClientV2\(\)\) \{[\s\S]*?const fb = await firebaseToken\(\);\s*if \(fb\.token\) return \{ token: fb\.token, source: "firebase" \};\s*return \{ token: "", source: "" \};\s*\}/.test(dataApiSrc), "data-api.js は V2 でも新 Auth が無ければ Firebase の ID トークンにフォールバック（LINE・Kakao 等の従来セッションを締め出さない）");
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
  ok(/export const AUTH_CLIENT_V2 = true;/.test(authSrc), "auth-client.js の AUTH_CLIENT_V2 は本番 ON（2027-01-02 切替）");
  ok(authSrc.includes("export function isAuthClientV2()"), "auth-client.js に isAuthClientV2() がある");
}

// ---------- 4. Phase 6 PR 6-14（A案・併用移行）の配線 ----------
{
  // 4-1. account.js: Google/GitHub は新 Auth のリダイレクト、LINE/Kakao/パスキーは従来のまま
  ok(/export async function signIn\(key = "google"\) \{[\s\S]*?if \(isAuthClientV2\(\) && usesNewAuthLogin\(key\)\) \{\s*authClientRedirectOAuth\(key, typeof location !== "undefined" \? location.href : undefined\);\s*return new Promise\(\(\) => \{\}\);\s*\}/.test(src), "signIn は V2 で Google/GitHub/Microsoft を新 Auth の OAuth 開始（/auth/:provider/start）へリダイレクト");
  ok(src.includes('if (key === "passkey") return signInWithCustomToken(auth, await passkeyToken());') && src.includes('if (isExternal(key)) return goExternal(key, "signin");'), "LINE・Kakao・パスキーは従来の Firebase／api.sk-hub.jp の経路が残っている");
  ok(/export async function signInWithHubId\(email, password\) \{[\s\S]*?if \(isAuthClientV2\(\)\) \{\s*try \{\s*await authClientSignInWithPassword\(mail, password\);\s*return \{ destination: "account", viaNewAuth: true \};\s*\} catch \(err\) \{\s*if \(!needsLegacyHubIdFallback\(err\)\) throw hubIdCoded\(hubIdCodeFromAuthError\(err\), "auth-password-login"\);\s*\}\s*\}/.test(src), "signInWithHubId は V2 で新 Auth の POST /auth/password/login。未連携のときだけ従来の hub-id へ戻す");
  ok(/export async function createHubId\(email, password\) \{[\s\S]*?if \(isAuthClientV2\(\)\) \{\s*try \{\s*await authClientSignUp\(mail, password\);/.test(src), "createHubId は V2 で新 Auth の signup を呼ぶ");
  ok(/export async function sendHubIdPasswordReset\(email, idAuth = null\) \{[\s\S]*?if \(isAuthClientV2\(\)\) \{\s*try \{\s*await authClientRequestPasswordReset\(mail\);/.test(src), "sendHubIdPasswordReset は V2 で新 Auth の reset/request を呼ぶ");
  ok(/export async function confirmHubIdPasswordReset\(token, newPassword\)/.test(src) && src.includes("await authClientConfirmPasswordReset(token, newPassword);"), "confirmHubIdPasswordReset は新 Auth の reset/confirm を呼ぶ");
  ok(/export async function resendHubIdVerification\(user\) \{[\s\S]*?if \(isAuthClientV2\(\) && typeof user === "string"\) \{[\s\S]*?await authClientResendVerification\(mail\);/.test(src), "resendHubIdVerification は V2 で文字列（新 Auth のサインアップ）のときだけ新 Auth の email/resend へ");
  ok(/export async function changeHubIdPassword\(user, currentPassword, newPassword\) \{[\s\S]*?if \(isAuthClientV2\(\) && user && user\.isNewAuthSession\) \{[\s\S]*?await authClientChangePassword\(\{ currentPassword, newPassword \}\);/.test(src), "changeHubIdPassword は V2 の新しいセッションで新 Auth の password/change を呼ぶ");
  ok(/export async function changeHubIdEmail\(user, newEmail, currentPassword = ""\) \{[\s\S]*?if \(isAuthClientV2\(\) && user && user\.isNewAuthSession\) \{[\s\S]*?await authClientRequestEmailChange\(\{ newEmail: mail, currentPassword \}\);/.test(src), "changeHubIdEmail は V2 の新しいセッションで新 Auth の email/change/request を呼ぶ");
  ok(src.includes("export async function confirmHubIdEmailChange(token)") && src.includes("await authClientConfirmEmailChange(token);"), "confirmHubIdEmailChange は新 Auth の email/change/confirm を呼ぶ");
  ok(/export async function deleteHubId\(user\) \{[\s\S]*?if \(isAuthClientV2\(\) && user && user\.isNewAuthSession\) \{[\s\S]*?await authClientDeleteAccount\(/.test(src), "deleteHubId は V2 の新しいセッションで新 Auth の DELETE /auth/account を呼ぶ");
  ok(/export async function newAuthMethods\(\) \{[\s\S]*?return await authClientListMethods\(\);/.test(src), "newAuthMethods は新 Auth の GET /auth/methods");
  ok(/export async function unlinkLogin\(user, key\) \{[\s\S]*?if \(isAuthClientV2\(\) && user && user\.isNewAuthSession && !isExternal\(key\)\) \{[\s\S]*?await authClientUnlinkMethod\(key\);/.test(src), "unlinkLogin は V2 の新しいセッションで新 Auth の DELETE /auth/methods/:provider");
  ok(/export function linkLogin\(user, key\) \{[\s\S]*?if \(isAuthClientV2\(\) && user && user\.isNewAuthSession\) \{[\s\S]*?if \(key === "passkey"\) return registerPasskey\(user\);\s*if \(usesNewAuthLogin\(key\)\) \{\s*authClientRedirectOAuthLink\(key, typeof location !== "undefined" \? location\.href : undefined\);\s*return new Promise\(\(\) => \{\}\);\s*\}/.test(src), "linkLogin は V2 の新しいセッションで Google / GitHub / Microsoft を GET /auth/:provider/link へ（パスキーは従来どおり registerPasskey）");
  ok(src.includes('redirectToOAuthLink as authClientRedirectOAuthLink'), "account.js は auth-client.js の redirectToOAuthLink を使う");
  ok(/export async function unlinkLogin\(user, key\) \{[\s\S]*?if \(isAuthClientV2\(\) && user && user\.isNewAuthSession && !isExternal\(key\)\) \{[\s\S]*?await authClientUnlinkMethod\(key\);/.test(src), "unlinkLogin は V2 の新しいセッションで新 Auth の DELETE /auth/methods/:provider");
  ok(src.indexOf('if (isAuthClientV2() && user && user.isNewAuthSession && !isExternal(key)) {', src.indexOf('export async function unlinkLogin')) < src.indexOf('if (loginsOf(user).length <= 1)', src.indexOf('export async function unlinkLogin')), "unlinkLogin の V2 分岐は loginsOf の最後の 1 手段ガードより前（新しいセッションはサーバーが数える）");
  ok(/const provider = hash\.get\("sk-auth-provider"\) \|\| "";[\s\S]*?if \(error\) return \{ error, provider \};/.test(src), "externalResult は #sk-auth-error と #sk-auth-provider を読む");
  ok(/export async function confirmIdentity\(user, returnTo = location\.href\) \{[\s\S]*?if \(isAuthClientV2\(\) && user && user\.isNewAuthSession\) \{/.test(src), "confirmIdentity は V2 の新しいセッションで最近のログイン（auth_time）で確かめる");
  ok(/export async function deleteLogin\(user\) \{[\s\S]*?if \(isAuthClientV2\(\) && user && user\.isNewAuthSession\) \{[\s\S]*?await authClientDeleteAccount\(/.test(src), "deleteLogin は V2 の新しいセッションで新 Auth のアカウント削除を呼ぶ");

  // 4-2. account-page.js: 新 Auth の SK Hub ID ログイン成功後に画面を出し直す／Google・GitHub は signIn 経由でそのまま移動
  const pageSrc = readFileSync(join(here, "..", "..", "account", "account-page.js"), "utf8");
  ok(pageSrc.includes("if (res && res.viaNewAuth) { watchAccount(render); return; }"), "account-page.js は新 Auth の SK Hub ID ログイン成功後に watchAccount(render) で画面を出し直す");
  ok(pageSrc.includes("const newAuthSession = !!(user && user.isNewAuthSession);"), "renderLogins は新 Auth のセッションを区別する");
  ok(pageSrc.includes("newAuthSession && Array.isArray(newAuthMethodsList)"), "renderLogins は V2 で GET /auth/methods の methods からつないでいる手段を並べる");
  ok(pageSrc.includes("if (newAuthSession) await loadNewAuthMethods(current.user);"), "V2 の解除・リンクのあとは loadNewAuthMethods で一覧を読み直す");
  ok(pageSrc.includes("const linkReady = !newAuthSession || usesNewAuthLogin(key);"), "新 Auth のセッションでも Google / GitHub の「追加」を出す（LINE / Kakao は準備中）");
  ok(pageSrc.includes('import { usesNewAuthLogin } from "/assets/hub/account-session.js";'), "account-page.js は usesNewAuthLogin を使う");
  ok(pageSrc.includes('const provider = hash.get("sk-auth-linked");') && pageSrc.includes('linkedNow = provider;'), "account-page.js は #sk-auth-linked=<provider> を読んで「つなぎました」を知らせる");
  ok(pageSrc.includes('"not-linked": "この {name} アカウントは、まだ SK Hub Account とつながっていません。') && pageSrc.includes('"invalid-state": "時間がたちすぎました。もう一度お試しください。"'), "RETURN_ERRORS に OAuth callback の失敗（not-linked・invalid-state など）の日本語文言がある");
  ok(/if \(code === "sk\/hub-id-link-unavailable"\)/.test(pageSrc), "errText に新 Auth のエラー文言がある");

  // 4-2b. パスキーのログインUI（A案の中央モーダル）と、V2 アカウント画面のパスキー一覧・追加・解除
  ok(/export async function newAuthPasskeys\(\) \{[\s\S]*?return await authClientListPasskeys\(\);/.test(src), "newAuthPasskeys は新 Auth の GET /auth/methods の passkeys");
  ok(/export async function removePasskey\(user, pid\) \{[\s\S]*?await authClientDeletePasskey\(pid\);/.test(src), "removePasskey は新 Auth の DELETE /passkey/:pid");
  ok(pageSrc.includes('const pkDialog = document.querySelector("[data-acct-passkey-dialog]");'), "account-page.js はパスキーのモーダル（data-acct-passkey-dialog・.acct の外にあるので document から）を使う");
  ok(pageSrc.includes('pkDialog.querySelector("[data-acct-pk-continue]")'), "「パスキーで続ける」はモーダルの中から探す");
  ok(pageSrc.includes('if (key === "passkey") { openPasskeyDialog(btn); return; }'), "ログイン前の「パスキー」は、いきなり OS を呼ばず、モーダルを開く");
  ok(pageSrc.includes('await signIn("passkey");'), "モーダルの「パスキーで続ける」は signIn(\"passkey\")（V2 なら新 Auth の /passkey/login/*・false なら従来）");
  ok(pageSrc.includes('pkMsg.textContent = err?.code === "sk/cancelled"'), "キャンセル・失敗はモーダルの中で知らせる");
  ok(pageSrc.includes('function renderPasskeyManager(user)'), "V2 のパスキー一覧・追加・解除の UI（renderPasskeyManager）がある");
  ok(pageSrc.includes('await linkLogin(current.user, "passkey");'), "パスキーの追加は linkLogin(user, \"passkey\")（新 Auth の /passkey/register/*）");
  ok(pageSrc.includes('await removePasskey(current.user, pk.id);'), "パスキーの解除は removePasskey(user, id)");
  ok(pageSrc.includes('/data-acct-pk-mgr/') || pageSrc.includes('data-acct-pk-mgr'), "パスキー管理の差し込み先（data-acct-pk-mgr）を使う");
  {
    const acctHtml = readFileSync(join(here, "..", "..", "account", "index.html"), "utf8");
    ok(acctHtml.includes('data-acct-passkey-dialog'), "account/index.html にパスキーのモーダルがある");
    ok(acctHtml.includes('パスキーで続ける') && acctHtml.includes('別の方法でログイン'), "モーダルに「パスキーで続ける」「別の方法でログイン」がある");
    ok(acctHtml.includes('data-acct-pk-mgr'), "account/index.html にパスキー管理の差し込み先（data-acct-pk-mgr）がある");
    const loginHtml = readFileSync(join(here, "..", "..", "login", "index.html"), "utf8");
    ok(loginHtml.includes('data-acct-passkey-dialog'), "login/index.html にも同じモーダルがある（account.html と同じ中身）");
  }

  // 4-3. id-page.js: /account/id/verify/・reset の token・settings の change_email_token・V2 の切り替え
  const idPage = readFileSync(join(here, "..", "..", "account", "id", "id-page.js"), "utf8");
  ok(idPage.includes('import { isAuthClientV2, verifyEmail as authClientVerifyEmail, resendVerification as authClientResendVerification } from "/assets/hub/auth-client.js";'), "id-page.js は auth-client の verifyEmail・resendVerification を使う");
  ok(idPage.includes('else if (page === "verify") initVerify(root);'), "id-page.js の振り分けに verify がある");
  ok(/function initVerify\(root\) \{[\s\S]*?authClientVerifyEmail\(token\)/.test(idPage), "initVerify は POST /auth/email/verify を呼ぶ");
  ok(/function initVerify\(root\) \{[\s\S]*?authClientResendVerification\(mail\)/.test(idPage), "initVerify の再送は POST /auth/email/resend を呼ぶ");
  ok(/function initReset\(root\) \{[\s\S]*?confirmHubIdPasswordReset\(linkToken, pw\)/.test(idPage), "initReset は ?token=… のとき confirmHubIdPasswordReset を呼ぶ");
  ok(/function initSettings\(root\) \{[\s\S]*?confirmHubIdEmailChange\(changeEmailToken\)/.test(idPage), "initSettings は ?change_email_token=… のとき confirmHubIdEmailChange を呼ぶ");
  ok(idPage.includes("if (!isAuthClientV2()) watchHubId((user) => paint(user));"), "initSignup は V2 で従来の hub-id セッションを見ない");
  ok(idPage.includes("if (isAuthClientV2()) {\n      const mail = signupEmail || normalizeHubIdEmail"), "initSignup の再送は V2 でメールアドレスを新 Auth に渡す");
  ok(idPage.includes("const needsPass = isAuthClientV2() && idUser.isNewAuthSession;"), "settings のメール変更は V2 で「いまのパスワード」欄を出す");
  ok(idPage.includes("if (mainUser.isNewAuthSession) {\n      setMsg(m, \"SK Hub ID のパスワードを追加するのは、いま準備中です。"), "settings は V2 の新しいセッションでパスワード追加が準備中であることを伝える");
}

// ---------- 5. 2027-01-02: 表示バグ2件の修正（概要の「ログイン方法」の数／ログアウトの寄り道） ----------
{
  const pageSrc = readFileSync(join(here, "..", "..", "account", "account-page.js"), "utf8");
  // 5-1. 概要の「ログイン方法」のキー（新 Auth の GET /auth/methods の methods ＋ パスキー）
  eq(loginKeysFromMethods(null), null, "methods をまだ読めていない（null）→ null（呼び出し側は既知値のまま）");
  eq(loginKeysFromMethods(undefined), null, "methods が undefined → null");
  eq(loginKeysFromMethods("x"), null, "methods が配列でない → null");
  eq(loginKeysFromMethods([]), [], "methods が空 → 0 個");
  eq(loginKeysFromMethods([{ provider: "password" }]), ["password"], "SK Hub ID（password）も 1 つのログイン方法として数える");
  eq(loginKeysFromMethods([{ provider: "password" }, { provider: "google" }, { provider: "github" }, { provider: "kakao" }]), ["password", "google", "github", "kakao"], "メインアカウントの 4 手段（password・google・github・kakao）");
  eq(loginKeysFromMethods([{ provider: "google" }, { provider: "google" }]), ["google"], "同じ provider は 1 つにまとめる");
  eq(loginKeysFromMethods([{ provider: "passkey" }, { provider: "line" }]), ["line"], "methods に passkey が紛れてもキーには入れない（passkeys 側で数える）");
  eq(loginKeysFromMethods([{}, { provider: "" }, null, { provider: "github" }]), ["github"], "空・壊れた要素は読み飛ばす");
  eq(loginKeysFromProviderData([{ providerId: "password" }]), ["password"], "providerData の password は SK Hub ID のキー");
  eq(loginKeysFromProviderData([{ providerId: "google.com" }]), ["google"], "providerData の google.com → google");
  eq(loginKeysFromProviderData([{ providerId: "password" }, { providerId: "google.com" }]), ["password", "google"], "複数あれば並び順のまま");
  eq(loginKeysFromProviderData(null), [], "providerData が無ければ空");
  eq(loginKeysFromProviderData([{ providerId: "unknown" }]), [], "知らない providerId は無視");
  {
    // 新 Auth のセッション（/session/me → providerData 1 件）での流れ
    const sessionUser = sessionUserFromMe({ uid: "u1", login_provider: "hub_id", auth_time: NOW_SEC, expires_at: NOW_SEC + 900 });
    eq(loginKeysFromProviderData(sessionUser.providerData), ["password"], "SK Hub ID で入った新しいセッションは、methods を読む前でも 1 つ（0 つにならない）");
    const googleUser = sessionUserFromMe(ME_GOOGLE);
    eq(loginKeysFromProviderData(googleUser.providerData), ["google"], "Google で入った新しいセッションは、methods を読む前は 1 つ（google）");

    // 概要の「ログイン方法 Nつ」の数（loginKeysForOverview）。読み込みの時点ごとに確かめる
    const uidAMethods = [{ provider: "password" }, { provider: "google" }, { provider: "github" }, { provider: "kakao" }];
    const uidAPasskeys = [{ id: "p1", name: "iPhone" }];
    eq(loginKeysForOverview({ isNewAuthSession: true, methods: null, passkeys: null, providerData: googleUser.providerData, legacyKeys: [] }), ["google"], "V2・読み込み前: providerData の 1 つ（既知値のまま。0 つにならない）");
    eq(loginKeysForOverview({ isNewAuthSession: true, methods: null, passkeys: null, providerData: sessionUser.providerData, legacyKeys: [] }), ["password"], "V2・SK Hub ID のログインは読み込み前でも 1 つ（0 つにならない）");
    eq(loginKeysForOverview({ isNewAuthSession: true, methods: null, passkeys: uidAPasskeys, providerData: googleUser.providerData, legacyKeys: [] }), ["google", "passkey"], "V2・パスキーだけ先に読めた: google＋passkey の 2 つ");
    eq(loginKeysForOverview({ isNewAuthSession: true, methods: uidAMethods, passkeys: null, providerData: googleUser.providerData, legacyKeys: [] }), ["password", "google", "github", "kakao"], "V2・methods が読めた（パスキーはまだ）: 4 つ");
    eq(loginKeysForOverview({ isNewAuthSession: true, methods: uidAMethods, passkeys: uidAPasskeys, providerData: googleUser.providerData, legacyKeys: [] }), ["password", "google", "github", "kakao", "passkey"], "V2・両方読めたメインアカウント: password・google・github・kakao・パスキーの 5 つ（以前は 1 つだった）");
    eq(loginKeysForOverview({ isNewAuthSession: true, methods: uidAMethods, passkeys: uidAPasskeys, providerData: googleUser.providerData, legacyKeys: [] }).length, 5, "概要の数字は 5");
    eq(loginKeysForOverview({ isNewAuthSession: true, methods: [], passkeys: [], providerData: googleUser.providerData, legacyKeys: [] }), [], "methods が空（読めた上で 0 件）なら providerData には戻さない");
    eq(loginKeysForOverview({ isNewAuthSession: false, methods: uidAMethods, passkeys: uidAPasskeys, providerData: googleUser.providerData, legacyKeys: ["google"] }), ["google"], "旧 Firebase のセッションは legacyKeys（loginsOf）のまま");
    eq(loginKeysForOverview({ isNewAuthSession: false, legacyKeys: [] }), [], "旧 Firebase で未読み込みなら 0 つ");
    eq(loginKeysForOverview({ isNewAuthSession: false, legacyKeys: ["line"] }), ["line"], "旧 Firebase・LINE のカスタムトークンは loadExternalLogins のあと 1 つ");
    eq(loginKeysForOverview(), [], "引数なしでも壊れない");
  }

  // 5-2. ログアウトの寄り道（account.sk-hub.jp → sk-hub.jp/login/?signout=1&from=account）と、ループしないこと
  const RELAY = "https://sk-hub.jp/login/?signout=1&from=account";
  eq(signOutRelayTarget({ hostname: "account.sk-hub.jp" }), RELAY, "account.sk-hub.jp からは sk-hub.jp/login/?signout=1&from=account へ寄り道する");
  eq(signOutRelayTarget({ hostname: "sk-hub.jp" }), "", "sk-hub.jp からは寄り道しない（そのまま）");
  eq(signOutRelayTarget({ hostname: "account.sk-hub.jp", standalone: true }), "", "ホーム画面のアプリ（PWA）では寄り道しない");
  eq(signOutRelayTarget({ hostname: "account.sk-hub.jp", arrivedFromPeer: true }), "", "from=account で届いたページからは寄り道しない");
  eq(signOutRelayTarget({ hostname: "kr.sk-hub.jp" }), "", "地域のホストからは寄り道しない");
  eq(signOutRelayTarget({ hostname: "localhost" }), "", "手元からは寄り道しない");
  eq(signOutRelayTarget({ hostname: "account.sk-hub.jp", next: "https://sk-hub.jp/y-filter/" }), RELAY + "&next=" + encodeURIComponent("https://sk-hub.jp/y-filter/"), "https の next は寄り道先へ渡す（ログアウトのあと元のページに戻る）");
  eq(signOutRelayTarget({ hostname: "account.sk-hub.jp", next: "/y-filter/" }), RELAY, "相対の next は渡さない");
  eq(signOutRelayTarget({ hostname: "account.sk-hub.jp", next: "http://sk-hub.jp/" }), RELAY, "http の next は渡さない");
  eq(signOutRelayTarget({ hostname: "account.sk-hub.jp", next: "https://sk-hub.jp/login/?signout=1" }), RELAY, "signout を含む next には戻さない（ログアウトの繰り返しを防ぐ）");
  ok(isSignOutRelayArrival("?signout=1&from=account"), "?signout=1&from=account は寄り道で届いたページ");
  eq(isSignOutRelayArrival("?signout=1"), false, "from の無い ?signout=1 は寄り道ではない（ログアウトを始めたページ）");
  eq(isSignOutRelayArrival("?from=account"), false, "signout の無い from=account は寄り道ではない");
  eq(isSignOutRelayArrival(""), false, "クエリ無しは寄り道ではない");
  {
    // 寄り道をたどる: account.sk-hub.jp（押したページ）→ 寄り道先（sk-hub.jp）→ そこで止まる。何回繰り返しても 2 ホップを超えない
    const visit = (url, arrived) => {
      const u = new URL(url);
      const peer = isSignOutRelayArrival(u.search) || arrived;
      return { host: u.hostname, search: u.search, arrived: peer, next: signOutRelayTarget({ hostname: u.hostname, arrivedFromPeer: peer }) };
    };
    let cur = visit("https://account.sk-hub.jp/?signout=1", false);
    ok(cur.next === RELAY, "1 回目: account.sk-hub.jp → sk-hub.jp/login/?signout=1&from=account");
    let hops = 1;
    while (cur.next && hops < 10) { cur = visit(cur.next, false); hops++; }
    ok(hops === 2, "寄り道は 1 回で止まる（行き来しない）");
    eq(cur.host, "sk-hub.jp", "寄り道先は sk-hub.jp（ログインのページ）");
    ok(cur.arrived, "寄り道先の URL には from=account が付いている（そこで寄り道を止める印）");
    ok(cur.next === "", "寄り道先からは次の寄り道をしない");
  }

  // 5-3. 配線（ソースで確かめる）: account.js と account-page.js
  ok(src.includes("signOutRelayTarget, isSignOutRelayArrival } from \"./account-session.js\";"), "account.js は account-session.js の signOutRelayTarget・isSignOutRelayArrival を使う");
  ok(/const target = relay \? signOutRelayTarget\(\{[\s\S]*?hostname: typeof location !== "undefined" \? location\.hostname : "",[\s\S]*?standalone: isStandalonePwa\(\),[\s\S]*?arrivedFromPeer: isSignOutRelayArrival\(typeof location !== "undefined" \? location\.search : ""\),[\s\S]*?next: back[\s\S]*?if \(target\) \{ location\.assign\(target\); return new Promise\(\(\) => \{\}\); \}/.test(src), "signOutAccount は V2 のログアウトのあと、寄り道先があれば location.assign で移る");
  ok(src.indexOf("await signOut(auth).catch(() => {});", src.indexOf("export async function signOutAccount")) < src.indexOf("location.assign(target)", src.indexOf("export async function signOutAccount")), "寄り道は signOut(auth) のあと（先に手元のセッションを消す）");
  ok(pageSrc.includes('import { isSignOutRelayArrival, loginKeysForOverview } from "/assets/hub/account-session.js";'), "account-page.js は寄り道の判定とログイン方法のキーの部品を使う");
  ok(pageSrc.includes('const fromPeer = isSignOutRelayArrival(location.search);'), "account-page.js の ?signout=1 は、寄り道で届いたページ（from=account）かどうかを見る");
  ok(pageSrc.includes('signOutAccount({ relay: !fromPeer, next: back }).finally('), "account-page.js は寄り道で届いたページからは寄り道しない（relay: !fromPeer）");
  ok(pageSrc.includes('const logins = overviewLoginKeys(user);'), "renderOverview は loginsOf ではなく overviewLoginKeys（V2 は /auth/methods＋パスキー）で数を出す");
  ok(/const overviewLoginKeys = \(user\) => loginKeysForOverview\(\{\s*isNewAuthSession: !!\(user && user\.isNewAuthSession\),\s*methods: newAuthMethodsList,\s*passkeys: newAuthPasskeyList,\s*providerData: user && user\.providerData,\s*legacyKeys: loginsOf\(user\)\s*\}\);/.test(pageSrc), "overviewLoginKeys は loginKeysForOverview に methods・passkeys・providerData・loginsOf を渡す");
  ok(/async function loadNewAuthPasskeys\(user\) \{[\s\S]*?if \(current\.account\) renderOverview\(user, current\.account\);/.test(pageSrc), "loadNewAuthPasskeys の完了後に概要も描き直す");
  ok(/async function loadNewAuthMethods\(user\) \{[\s\S]*?if \(current\.account\) renderOverview\(user, current\.account\);/.test(pageSrc), "loadNewAuthMethods の完了後に概要も描き直す");
  ok(/loadExternalLogins\(user\)\.then\(\(\) => \{[\s\S]*?if \(current\.account\) renderOverview\(user, current\.account\);/.test(pageSrc), "loadExternalLogins の完了後にも概要を描き直す（旧 Firebase のフォールバック）");
  ok(pageSrc.includes('{ done: overviewLoginKeys(user).length > 0, label: t("ログイン方法を設定済み"), href: "#security" }'), "安全度の「ログイン方法を設定済み」も同じキーで判定する（SK Hub ID だけの新しいセッションが未設定にならない）");
  ok(pageSrc.includes('chip.className = "acct-login-logo--password";'), "SK Hub ID（password）のチップは acct-login-logo--password（鍵のアイコン）で出す");
  ok(pageSrc.includes('$("[data-acct-ov-logins-n]").textContent = String(logins.length);'), "概要の数はキーの数（logins.length）を出す");
}

console.log(`account-session tests: ALL PASSED (${passed} checks)`);
