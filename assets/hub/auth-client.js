// Phase 6 PR 6-13-A: 新しい認証基盤（auth.sk-hub.jp = _workers/auth）のフロント用クライアント（ブラウザ用。Firebase SDK は読み込まない）
//   これまで assets/hub/account.js は Firebase Authentication SDK（gstatic.com の firebase-auth.js）で
//   ログイン・サインアップ・パスワード再設定・再認証・アカウント削除をしていた。ここはその置き換え先で、
//   auth.sk-hub.jp の HTTP API（PR 6-11 までに用意した 20 本）だけを fetch で呼ぶ。
//
//  ・切替フラグ AUTH_CLIENT_V2（2027-01-02 本番切替で true）
//      false のあいだは、どの画面もこのモジュールをログインに使わない（data-api.js も従来どおり Firebase の ID トークンと /session/exchange を使う）。
//      true にすると data-api.js の getAccessToken がこのクライアントのセッションだけを使い、Firebase へのフォールバック（/session/exchange・Firebase ID トークンのまま送る）をやめる。
//      画面（account/account-page.js・account/id/id-page.js・login/・admin/ops/app.js・y-filter/console.js）をこのクライアントに付け替えるのは次の段（PR 6-13-B / 6-14）。
//  ・アクセストークンはメモリだけに置く（localStorage・sessionStorage には保存しない）。リフレッシュトークンは auth.sk-hub.jp の HttpOnly Cookie（__Host-sk_auth_rt）で、JS からは読めない
//  ・refresh は更新のたびにリフレッシュトークンが付け替わる（同時に 2 回送ると再利用とみなされてセッションごと失効する）。
//    そのため data-api.js と同じ名前のロック（navigator.locks "sk-hub-auth-refresh"）でタブをまたいで 1 つずつ直列にする
//  ・リクエストは credentials: "include"（auth.sk-hub.jp の Cookie を送受信する）。Origin はブラウザが付ける許可オリジンのみ（_workers/auth の ALLOWED_ORIGINS と完全一致。地域ホスト kr/cn/tw/eu/global は未追加）
//  ・エラーは status と code（"sk/auth-" + サーバーの error。例 sk/auth-invalid-credentials・sk/auth-mail-not-configured）と
//    reason（invalid-password のときの required / too-short / too-long / same-as-email）を持つ Error
//  ・秘密値・トークン・パスワード・メールアドレスはログにもエラーにも出さない
//  API の仕様: _workers/auth/README.md・_workers/auth/PHASE6-11-DESIGN.md
import { AUTH_ORIGIN, authUrl, requestInit, isFresh, sessionFromTokenResponse } from "./data-api-core.js";

export { AUTH_ORIGIN };

// 切替フラグ（本番 ON: 2027-01-02 本番切替）。true で data-api.js・account.js がこのクライアントのセッションだけを使う。ロールバックはこの 1 行を false に戻すだけ
export const AUTH_CLIENT_V2 = true;
// 上の定数を読む関数。通常は定数の値（true）。テストで ON/OFF の両方を確かめるときだけ setAuthClientV2ForTests で上書きする
//   （本番では誰も上書きしないので、常に AUTH_CLIENT_V2 の値）
let authClientV2Override = null;
export function isAuthClientV2() {
  return authClientV2Override === null ? AUTH_CLIENT_V2 : authClientV2Override;
}
// テスト用: AUTH_CLIENT_V2 の ON/OFF を切り替える。null で既定（定数の値）に戻す
export function setAuthClientV2ForTests(value) {
  authClientV2Override = value === true ? true : value === false ? false : null;
}

// OAuth で始められるプロバイダ（_workers/auth の OAUTH_PROVIDERS と同じ。Microsoft は Azure のアプリ登録待ちで 503 not-configured）
export const OAUTH_PROVIDERS = ["google", "github", "microsoft"];

// パスワードの条件（_workers/auth/src/password.js の passwordPolicyProblem と同じ: 8〜128 文字・メールアドレスと同じにしない）
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

// 「最近の再認証」のあいだ（秒）。auth の REAUTH_WINDOW_SECONDS と同じ 240 秒（4 分）
export const RECENT_AUTH_SECONDS = 240;

// refresh の直列化に使うロックの名前（data-api.js と同じ名前にして、2 つのモジュールから同時に refresh しないようにする）
export const REFRESH_LOCK = "sk-hub-auth-refresh";

let fetchImpl = null;
let nowImpl = () => Date.now();
let navigateImpl = null;          // (url) => void（テスト用。無ければ location.assign）
let session = null;               // { token, expiresAt, uid } メモリだけ
let refreshing = null;            // 実行中の refresh（単一飛行）
let lastRefreshError = null;

// テスト用: fetch・時計・画面移動を差し替える
export function configureAuthClient({ fetch, now, navigate } = {}) {
  if (fetch) fetchImpl = fetch;
  if (now) nowImpl = now;
  if (navigate) navigateImpl = navigate;
}

export function resetAuthClientState() {
  fetchImpl = null;
  nowImpl = () => Date.now();
  navigateImpl = null;
  session = null;
  refreshing = null;
  lastRefreshError = null;
  authClientV2Override = null;
}

const doFetch = (url, init) => (fetchImpl || globalThis.fetch)(url, init);
const now = () => nowImpl();

// ---------- エラー ----------
// auth.sk-hub.jp のエラー応答 { error: "<code>", reason? } → status と code（"sk/auth-" + error）を持つ Error
export function authError(status, body) {
  const raw = body && typeof body.error === "string" ? body.error : "";
  const e = new Error(raw || "auth-" + status);
  e.name = "AuthApiError";
  e.status = status;
  e.authError = raw;
  e.reason = body && typeof body.reason === "string" ? body.reason : "";
  e.code = raw ? "sk/auth-" + raw : (status === 401 ? "sk/auth-unauthorized" : "sk/auth-failed");
  return e;
}

export function authNetworkError() {
  const e = new Error("network");
  e.name = "AuthApiError";
  e.status = 0;
  e.authError = "";
  e.reason = "";
  e.code = "sk/auth-network";
  return e;
}

// ---------- パスワードの条件 ----------
// 問題があれば "required" | "too-short" | "too-long" | "same-as-email"、無ければ ""
export function passwordProblem(password, email = "") {
  if (typeof password !== "string" || password.length === 0) return "required";
  if (password.length < PASSWORD_MIN_LENGTH) return "too-short";
  if (password.length > PASSWORD_MAX_LENGTH) return "too-long";
  if (email && password.trim().toLowerCase() === String(email).trim().toLowerCase()) return "same-as-email";
  return "";
}

// ---------- 通信 ----------
// auth.sk-hub.jp を呼ぶ。失敗は AuthApiError（通信できないときは status 0・sk/auth-network）
async function call(path, { method = "GET", body, token, credentials = "include" } = {}) {
  let res;
  try {
    res = await doFetch(authUrl(path), requestInit({ method, body, token, credentials }));
  } catch (e) {
    throw authNetworkError();
  }
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!res.ok) throw authError(res.status, data);
  return data && typeof data === "object" ? data : {};
}

function withRefreshLock(fn) {
  const locks = typeof navigator !== "undefined" && navigator && navigator.locks && typeof navigator.locks.request === "function" ? navigator.locks : null;
  if (!locks) return fn();
  try {
    return locks.request(REFRESH_LOCK, fn);
  } catch (e) {
    return fn();
  }
}

// トークン応答（/session/refresh・/auth/password/login・/auth/reauth/password）→ メモリのセッション
function remember(data, { keepUid = false } = {}) {
  const next = sessionFromTokenResponse(data, now());
  if (!next) return null;
  if (keepUid && !next.uid && session && session.uid) next.uid = session.uid;
  session = next;
  return next;
}

// いまのセッション（コピー）。無ければ null
export function currentSession() {
  return session ? { ...session } : null;
}

// まだ期限内のアクセストークンを持っているか（リフレッシュ Cookie があるかは分からない）
export function hasFreshSession() {
  return isFresh(session, now());
}

export function clearSession() {
  session = null;
}

// POST /session/refresh。リフレッシュ Cookie でアクセストークンを更新する（更新のたびに Cookie も付け替わる）
//   同時に呼ばれても実際の通信は 1 つだけ（単一飛行）＋タブをまたいでロックの中で 1 つずつ
//   失敗したら AuthApiError を投げる（401・403 のときはセッションを消す）
export function refreshSession() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const run = async () => {
      try {
        const data = await call("/session/refresh", { method: "POST", body: {} });
        const next = remember(data);
        if (!next) {
          session = null;
          throw authError(502, { error: "invalid-response" });
        }
        lastRefreshError = null;
        return next;
      } catch (e) {
        if (e && (e.status === 401 || e.status === 403)) session = null;
        lastRefreshError = e;
        throw e;
      }
    };
    return withRefreshLock(run);
  })().finally(() => { refreshing = null; });
  return refreshing;
}

// いま使えるアクセストークン（文字列）。期限内ならそのまま、切れていれば refresh する。取れなければ ""
export async function accessToken({ forceRefresh = false } = {}) {
  if (!forceRefresh && isFresh(session, now())) return session.token;
  if (refreshing) {
    try { const next = await refreshing; return next ? next.token : ""; } catch (e) { return ""; }
  }
  try {
    const next = await refreshSession();
    return next ? next.token : "";
  } catch (e) {
    return "";
  }
}

// アクセストークンが要る API（Authorization: Bearer）。401 のときは 1 回だけ refresh してやり直す
async function bearerCall(path, { method = "GET", body } = {}) {
  let token = await accessToken();
  if (!token) throw lastRefreshError || authError(401, { error: "no-session" });
  try {
    return await call(path, { method, body, token });
  } catch (e) {
    if (e && e.status === 401) {
      const retryToken = await accessToken({ forceRefresh: true });
      if (retryToken && retryToken !== token) {
        return await call(path, { method, body, token: retryToken });
      }
      session = null;
    }
    throw e;
  }
}

// ---------- OAuth（Google / GitHub / Microsoft） ----------
// ログインの画面の URL。return_to は許可オリジン（auth の ALLOWED_ORIGINS と完全一致）の https URL だけが通る（違えば 400 invalid-return-to）
export function oauthStartUrl(provider, returnTo = "") {
  if (!OAUTH_PROVIDERS.includes(provider)) {
    const e = new Error("invalid-provider");
    e.name = "AuthApiError";
    e.status = 0;
    e.code = "sk/auth-invalid-provider";
    throw e;
  }
  const url = authUrl("/auth/" + provider + "/start");
  return returnTo ? url + "?return_to=" + encodeURIComponent(returnTo) : url;
}

// ログインの画面へ移動する（戻ってきたら、Cookie のセッションでログイン済み）
export function redirectToOAuth(provider, returnTo = typeof location !== "undefined" ? location.href : "") {
  const url = oauthStartUrl(provider, returnTo);
  if (navigateImpl) navigateImpl(url);
  else if (typeof location !== "undefined") location.assign(url);
  return url;
}

// 後付けリンク（ログイン中のアカウントに、あとから別のプロバイダをつなぐ）の開始 URL。
//   GET /auth/:provider/link?return_to=…。auth.sk-hub.jp の HttpOnly Cookie（__Host-sk_auth_rt）のセッションで本人を確かめる
export function oauthLinkStartUrl(provider, returnTo = "") {
  if (!OAUTH_PROVIDERS.includes(provider)) {
    const e = new Error("invalid-provider");
    e.name = "AuthApiError";
    e.status = 0;
    e.code = "sk/auth-invalid-provider";
    throw e;
  }
  const url = authUrl("/auth/" + provider + "/link");
  return returnTo ? url + "?return_to=" + encodeURIComponent(returnTo) : url;
}

// 後付けリンクの画面へ移動する（成功したら returnTo へ #sk-auth-linked=<provider> で戻る）
export function redirectToOAuthLink(provider, returnTo = typeof location !== "undefined" ? location.href : "") {
  const url = oauthLinkStartUrl(provider, returnTo);
  if (navigateImpl) navigateImpl(url);
  else if (typeof location !== "undefined") location.assign(url);
  return url;
}

// ---------- ログイン・ログアウト・いまのユーザー ----------
// POST /auth/password/login（SK Hub ID: メール＋パスワード）。成功でセッション（アクセストークンはメモリ・リフレッシュ Cookie）が入る
//   戻り値 { uid, loginProvider, migrated }
//   主なエラー: 401 invalid-credentials・403 email-not-verified・403 not-linked（reason 付き）・403 disabled・429 rate-limited・503 not-configured
export async function signInWithPassword(email, password) {
  const data = await call("/auth/password/login", { method: "POST", body: { email: String(email || "").trim().toLowerCase(), password } });
  const next = remember(data);
  if (!next) throw authError(502, { error: "invalid-response" });
  return { uid: data.uid || next.uid || "", loginProvider: data.login_provider || "", migrated: data.migrated === true };
}

// POST /session/logout。セッションを失効させ、Cookie を消す。失敗しても手元のセッションは消す（戻り値は成否）
export async function logout() {
  session = null;
  lastRefreshError = null;
  try {
    const data = await call("/session/logout", { method: "POST", body: {} });
    return data.ok !== false;
  } catch (e) {
    return false;
  }
}

// GET /session/me（Bearer）。{ uid, email, email_verified, login_provider, auth_time, expires_at, source }
export async function me() {
  const data = await bearerCall("/session/me");
  if (data.uid && session && !session.uid) session.uid = data.uid;
  return data;
}

// ---------- サインアップ・メール確認・パスワード再設定 ----------
// POST /auth/password/signup。新規でも既存でも { ok: true }（列挙防止）。メール確認のリンクが届く
//   RESEND_API_KEY 未設定のあいだは 503 mail-not-configured（fail-closed）
export function signUp(email, password) {
  return call("/auth/password/signup", { method: "POST", body: { email: String(email || "").trim().toLowerCase(), password } });
}

// POST /auth/email/verify。確認リンクの token を消費してメール確認済みにする（セッションは発行しない。続けて signInWithPassword）
//   エラー: 400 invalid-token / token-used / token-expired
export function verifyEmail(token) {
  return call("/auth/email/verify", { method: "POST", body: { token: String(token || "") } });
}

// POST /auth/email/resend。未確認のサインアップがあれば確認メールを送り直す（無くても 200）
export function resendVerification(email) {
  return call("/auth/email/resend", { method: "POST", body: { email: String(email || "").trim().toLowerCase() } });
}

// POST /auth/password/reset/request。登録の有無にかかわらず 200（列挙防止）。RESEND_API_KEY 未設定は 503 mail-not-configured
export function requestPasswordReset(email) {
  return call("/auth/password/reset/request", { method: "POST", body: { email: String(email || "").trim().toLowerCase() } });
}

// POST /auth/password/reset/confirm。token は単回消費。成功すると、その人の既存セッションはすべて失効する
//   エラー: 400 invalid-token / token-used / token-expired / invalid-password（reason 付き）
export function confirmPasswordReset(token, newPassword) {
  return call("/auth/password/reset/confirm", { method: "POST", body: { token: String(token || ""), new_password: newPassword } });
}

// ---------- ログイン中の操作（Bearer） ----------
// POST /auth/password/change。現在のパスワードか、最近の再認証（240 秒）が要る。revokeOthers: true で今のセッション以外を失効
//   本文は { current_password?, new_password, revoke_others? }（current_password は入力があるときだけ送る）
export function changePassword({ currentPassword = "", newPassword, revokeOthers = false } = {}) {
  const body = { new_password: newPassword, revoke_others: revokeOthers === true };
  if (currentPassword) body.current_password = currentPassword;
  return bearerCall("/auth/password/change", { method: "POST", body });
}

// POST /auth/email/change/request。新しいメール宛てに確認リンクが届く（confirm までメールは変わらない）
//   すでに使われているメールでも 200（送らない）。主なエラー: 400 same-email・401 invalid-credentials・403 reauth-required・409 no-password・503 mail-not-configured
export function requestEmailChange({ newEmail, currentPassword = "" } = {}) {
  const body = { new_email: String(newEmail || "").trim().toLowerCase() };
  if (currentPassword) body.current_password = currentPassword;
  return bearerCall("/auth/email/change/request", { method: "POST", body });
}

// POST /auth/email/change/confirm。確認リンクの token を消費してメールアドレスを変える
//   エラー: 400 invalid-token / token-used / token-expired・409 email-in-use
export function confirmEmailChange(token) {
  return call("/auth/email/change/confirm", { method: "POST", body: { token: String(token || "") } });
}

// POST /auth/reauth/password。現在のパスワードで再認証し、auth_time が今のアクセストークンをもらう（セッションに入れ直す）
//   戻り値 { authTime }
//   エラー: 401 invalid-credentials・409 no-password（パスワード資格情報が無い人）
export async function reauthPassword(password) {
  const data = await bearerCall("/auth/reauth/password", { method: "POST", body: { password } });
  remember(data, { keepUid: true });
  return { authTime: data.auth_time };
}

// GET /session/list。有効なセッションの一覧（refresh_hash は返らない。current が今のセッション）
export async function listSessions() {
  const data = await bearerCall("/session/list");
  return Array.isArray(data.sessions) ? data.sessions : [];
}

// DELETE /session/:sid。自分のセッションを 1 つ失効させる（今のセッションなら Cookie も消え、手元も消す）
//   エラー: 404 not-found（他人のものは存在を明かさない）
export async function revokeSession(sid) {
  const data = await bearerCall("/session/" + encodeURIComponent(String(sid || "")), { method: "DELETE" });
  if (data.current) session = null;
  return data;
}

// POST /session/revoke-all。既定は全セッション（今も含む）。keepCurrent: true で今の 1 本だけ残す
export async function revokeAll({ keepCurrent = false } = {}) {
  const data = await bearerCall("/session/revoke-all", { method: "POST", body: keepCurrent ? { keep_current: true } : {} });
  if (!keepCurrent) session = null;
  return data;
}

// GET /auth/methods。つないでいるログイン手段（password / google / github / microsoft）
export async function listMethods() {
  const data = await bearerCall("/auth/methods");
  return Array.isArray(data.methods) ? data.methods : [];
}

// DELETE /auth/methods/:provider。ログイン手段を外す（最近の再認証が要る。最後の 1 つは 409 last-method で外せない）
export async function unlinkMethod(provider) {
  const data = await bearerCall("/auth/methods/" + encodeURIComponent(String(provider || "")), { method: "DELETE" });
  if (data.current_session_ended) session = null;
  return data;
}

// DELETE /auth/account。Auth 側のアカウント（資格情報・セッション・手段）を消す（最近の再認証が要る）。
//   SK Hub Account の本体（data.sk-hub.jp の accounts 等）は別途 DELETE /me/account で消す
export async function deleteAccount() {
  const data = await bearerCall("/auth/account", { method: "DELETE" });
  session = null;
  return data;
}

// ---------- パスキー（WebAuthn）Phase 6 PR 6-12-D ----------
// 準備（options）と検証（verify）の 2 段。ブラウザの navigator.credentials を呼ぶのは account.js 側。
// ログイン: POST /passkey/login/options → 認証器で署名 → POST /passkey/login/verify（成功でセッションが入る）
//   主なエラー: 401 invalid-challenge / invalid-signature / invalid-counter・404 unknown-passkey・403 disabled・409 mismatch・400 expired
export async function passkeyLoginOptions() {
  const data = await call("/passkey/login/options", { method: "POST", body: {} });
  return { ticket: data.ticket || "", options: data.options || {} };
}

export async function verifyPasskeyLogin({ ticket, response, expectUid = "" } = {}) {
  const payload = { ticket, response };
  if (expectUid) payload.expectUid = expectUid;
  const data = await call("/passkey/login/verify", { method: "POST", body: payload });
  const next = remember(data);
  if (!next) throw authError(502, { error: "invalid-response" });
  return { uid: data.uid || next.uid || "", loginProvider: data.login_provider || "passkey" };
}

// POST /passkey/register/options … token が要る（ログイン中の新 Auth のアクセストークン）。{ ticket, options }
export async function passkeyRegisterOptions({ userName = "", displayName = "" } = {}) {
  const data = await bearerCall("/passkey/register/options", { method: "POST", body: { userName, displayName } });
  return { ticket: data.ticket || "", options: data.options || {} };
}

export async function verifyPasskeyRegistration({ ticket, response, name = "" } = {}) {
  return await bearerCall("/passkey/register/verify", { method: "POST", body: { ticket, response, name } });
}

// GET /auth/methods の passkeys（登録しているパスキーの一覧）。credential ID は返らず、削除用の短い id・名前・登録日・最後に使った日だけ
//   戻り値 [{ id, name, transports, created_at, last_used_at }]
export async function listPasskeys() {
  const data = await bearerCall("/auth/methods");
  return Array.isArray(data.passkeys) ? data.passkeys : [];
}

// DELETE /passkey/:pid。登録したパスキーを 1 つ外す（最近の再認証が要る。最後の 1 つは 409 last-method）
export async function deletePasskey(pid) {
  return await bearerCall("/passkey/" + encodeURIComponent(String(pid || "")), { method: "DELETE" });
}

// ---------- LIFF（LINE ミニアプリ）Phase 6 PR 6-12-D ----------
// POST /auth/line/liff { accessToken }。成功でセッション（login_provider: "line"）が入る
//   主なエラー: 401 bad-token・403 not-linked・403 disabled・403 origin・503 not-configured
export async function signInWithLiff(accessToken) {
  const data = await call("/auth/line/liff", { method: "POST", body: { accessToken: String(accessToken || "") } });
  const next = remember(data);
  if (!next) throw authError(502, { error: "invalid-response" });
  return { uid: data.uid || next.uid || "", loginProvider: data.login_provider || "line" };
}
