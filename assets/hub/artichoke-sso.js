// Artichoke Account の Cookie SSO（SK Hub Account のページ用）。
//
// ねらい: Artichoke に一度ログイン（あるいは SK にログイン）しておけば、SK アカウントのページを開いたときに
// ボタンなしで SK と Artichoke の両方にログインした状態になる。
//
//   1. 起動時: completeSSORedirect() → ensureSilentSSO()（中央 `https://artichoke-account.artichoke-dg.workers.dev` の
//      HttpOnly Cookie `artichoke_sso` でログイン情報を得る。SDK は assets/hub/artichoke-client.js）
//   2. UID 一致ガード（必須）: 得た Artichoke の id（sk_<uid小文字>）が
//        - SK に未ログイン → `sk_` で始まるなら SK アダプタの `/v1/sk/firebase-token` ブリッジでカスタムトークンを受け取り、SK にログイン
//        - SK に別ユーザーでログイン中 → 混線を防ぐためブリッジを呼ばず、この端末の Artichoke 認証情報を破棄（中央の Cookie には触らない）
//        - SK に同じユーザーでログイン中 → ブリッジを呼んで SK セッションを更新する
//      `sk_` 以外の id（Sentaro 系列など）は SK にはブリッジしない。
//   3. SK ログイン済みのとき: 裏で
//        POST https://artichoke.sk-hub.jp/v1/shadow/sso-grant（Authorization: Bearer <Firebase ID トークン>）
//        → POST https://artichoke-account.artichoke-dg.workers.dev/v1/sso/bootstrap { series_id:"sk", id, grant }（credentials: "include"）
//      を呼んで中央の Cookie SSO セッションを作る。失敗（中央がまだ対応していない・届かない等）は握りつぶす。
//   4. SK ログアウト時: この端末の Artichoke 認証情報を消し、中央 `POST /v1/auth/logout` も裏で呼ぶ（確認 UI なし）。
//      中央の Cookie が残って再訪時に自動ログインで戻ってしまうループを防ぐ。
//
// 秘密値・トークンは保存しない・ログに出さない。SK 側のブリッジはサーバー間（中央 → SK アダプタの HMAC チャネル）だけで、
// ブラウザは中央 `/v1/data` に自分の Artichoke トークンを送って結果だけを受け取る。
import { ArtichokeClient } from "./artichoke-client.js";

export const ARTICHOKE_CENTRAL = "https://artichoke-account.artichoke-dg.workers.dev";
export const ARTICHOKE_ADAPTER = "https://artichoke.sk-hub.jp";
export const ARTICHOKE_SERIES_ID = "sk";
// SDK（ArtichokeClient）が使う localStorage / sessionStorage のキーと同じ
export const ARTICHOKE_CREDENTIALS_KEY = `artichoke.v1.${ARTICHOKE_SERIES_ID}.credentials`;
export const ARTICHOKE_SSO_REDIRECT_KEY = "artichoke.sso.redirect.v1";
export const ARTICHOKE_LOGGED_OUT_KEY = "artichoke.v1.loggedOut";
const GRANT_RETRY_INTERVAL_MS = 30000;

// SK Hub Account の uid から Artichoke の id を作る（アダプタの shadow_id と同じ規則）
export function shadowIdFromUid(uid) {
  return typeof uid === "string" && uid ? `sk_${uid.toLowerCase()}` : "";
}

export function createArtichokeSsoClient(options = {}) {
  return new ArtichokeClient({ baseUrl: ARTICHOKE_CENTRAL, seriesId: ARTICHOKE_SERIES_ID, ...options });
}

// 中央 Worker がこのページのオリジンを許可しているか・背景 fetch で Cookie が使えるかを確かめる。
// GET /v1/sso/session（200 `{ ok:true, authenticated }`）が CORS を通れば reachable:true。
// 許可前（403 origin_not_allowed は CORS ヘッダーが無く fetch が拒否される）や不達なら reachable:false。
// reachable:false のときは SSO の fetch・トップレベル往復をしない——許可前にページごとエラー画面へ飛ばさないため。
export async function centralSsoSession(fetchImpl = (...args) => fetch(...args)) {
  try {
    const res = await fetchImpl(ARTICHOKE_CENTRAL + "/v1/sso/session", {
      method: "GET", credentials: "include", cache: "no-store"
    });
    if (!res || !res.ok) return { reachable: false, authenticated: false };
    const body = await res.json().catch(() => null);
    if (!body || body.ok !== true) return { reachable: false, authenticated: false };
    return { reachable: true, authenticated: body.authenticated === true };
  } catch (e) {
    return { reachable: false, authenticated: false };
  }
}

export async function centralAcceptsOrigin(fetchImpl = (...args) => fetch(...args)) {
  return (await centralSsoSession(fetchImpl)).reachable;
}

// カスタムトークンの payload を読む（署名検証は Firebase が行う。ここでは uid の確認だけ）
function tokenPayload(token) {
  try {
    const part = String(token).split(".")[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (part.length % 4)) % 4);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (e) {
    return null;
  }
}

// ブリッジで受け取ったカスタムトークンが、SSO で得た Artichoke id（sk_<uid小文字>）の持ち主のものかを確かめる
export async function customTokenMatchesShadowId(token, shadowId) {
  const payload = tokenPayload(token);
  if (!payload || typeof payload.uid !== "string" || typeof shadowId !== "string") return false;
  return shadowId === shadowIdFromUid(payload.uid);
}

// SK アダプタの論理パス /v1/sk/firebase-token を中央 /v1/data 経由で呼ぶ。
// 応答: 中央 { ok, request_id, series_id, response: { ok, request_id, status, data: { ok, firebase_token } } }
// 失敗は ""（例外にしない）。request_id は SDK が毎回新しく作る。
export async function requestFirebaseToken(client) {
  try {
    const res = await client.request({ method: "POST", path: "/v1/sk/firebase-token", body: {} });
    const envelope = res && res.response;
    const data = envelope && envelope.data;
    return data && typeof data.firebase_token === "string" ? data.firebase_token : "";
  } catch (e) {
    return "";
  }
}

// SSO で得た Artichoke 認証情報を SK の Firebase セッションにする（UID 一致ガードつき）。
// 戻り値 action: "none" | "discarded" | "signed_in" | "refreshed" | "matched_no_token" | "matched_bad_token" | "matched_signin_failed" | "failed" | "failed_bad_token" | "signin_failed"
export async function applyArtichokeCredentials({ client, getSkUser, signInWithCustomToken, requestToken = requestFirebaseToken }) {
  const creds = client.loadCredentials();
  if (!creds || typeof creds.id !== "string" || !creds.id || !client.isLoggedIn()) return { action: "none" };
  const artichokeId = creds.id;

  // SK 系列以外（Sentaro など）の id は SK にブリッジしない。この端末の控えだけ片付ける
  if (!artichokeId.startsWith("sk_")) {
    client.clearCredentials();
    return { action: "discarded", reason: "not_sk_series" };
  }

  const skUser = typeof getSkUser === "function" ? await getSkUser() : null;
  if (skUser) {
    // いま SK にログイン中のユーザーと別の Artichoke アカウント → ブリッジを呼ばず、控えを破棄（混線防止）
    if (artichokeId !== shadowIdFromUid(skUser.uid)) {
      client.clearCredentials();
      return { action: "discarded", reason: "sk_user_mismatch" };
    }
    const token = await requestToken(client);
    if (!token) return { action: "matched_no_token" };
    if (!(await customTokenMatchesShadowId(token, artichokeId))) return { action: "matched_bad_token" };
    try { await signInWithCustomToken(token); return { action: "refreshed" }; }
    catch (e) { return { action: "matched_signin_failed" }; }
  }

  // SK に未ログイン: `sk_` の Artichoke アカウントなら、その sk_uid で SK にログインする
  const token = await requestToken(client);
  if (!token) return { action: "failed" };
  if (!(await customTokenMatchesShadowId(token, artichokeId))) return { action: "failed_bad_token" };
  try { await signInWithCustomToken(token); return { action: "signed_in" }; }
  catch (e) { return { action: "signin_failed" }; }
}

// 起動時: completeSSORedirect() → ensureSilentSSO() → ブリッジ（applyArtichokeCredentials）
export async function bootArtichokeSso({
  client = createArtichokeSsoClient(),
  fetchImpl = (...args) => fetch(...args),
  getSkUser = null,
  signInWithCustomToken = null,
  locationHref = typeof location !== "undefined" ? location.href : "",
} = {}) {
  // 1. /v1/sso/check から戻ってきたときの #artichoke_sso_code=… を交換する（URL のフラグメントは SDK が消す）
  try { await client.completeSSORedirect(); } catch (e) { /* 続行 */ }
  // 2. サイレント SSO（ensureSilentSSO → 必要ならトップレベル往復 /v1/sso/check）。
  //    背景 fetch で Cookie が使えれば trySilentSSO がそのまま通る。
  //    背景 fetch に Cookie が載らない環境（未ログイン or Safari/ITP）では、
  //    ensureSilentSSO のフォールバックと同じく /v1/sso/check へのトップレベル往復で確かめる
  //    （SDK 側で 60 秒のクールダウン・ログアウト直後の抑止がある）。
  //    中央がこのオリジンをまだ許可していない・届かないときは、CORS で拒否されるだけなので何も呼ばない。
  let session = { reachable: false, authenticated: false };
  try { session = await centralSsoSession(fetchImpl); } catch (e) { /* 不達 */ }
  try {
    if (client.isLoggedIn()) {
      // この端末に有効な Artichoke 認証情報がある → そのまま（ensureSilentSSO はキャッシュを返すだけ）
      await client.ensureSilentSSO({ returnTo: locationHref, redirect: false });
    } else if (session.reachable) {
      if (session.authenticated) {
        // 背景 fetch でも中央 Cookie が届いている → trySilentSSO でログイン情報を得る（リダイレクト不要）
        await client.ensureSilentSSO({ returnTo: locationHref, redirect: false });
      } else if (!(typeof client.isLoggedOutSuppressed === "function" && client.isLoggedOutSuppressed())) {
        // Cookie が背景 fetch に載らない → トップレベル往復で確かめる
        await client.checkSSOViaRedirect({ returnTo: locationHref });
      }
    }
  } catch (e) { /* 未ログイン等 */ }
  if (typeof signInWithCustomToken !== "function") return { action: "none" };
  // 3. SK セッションへのブリッジ
  try { return await applyArtichokeCredentials({ client, getSkUser, signInWithCustomToken }); }
  catch (e) { return { action: "failed" }; }
}

// ---------- SK ログイン済み → Artichoke Cookie SSO（sso-grant → bootstrap） ----------
// 同じ uid の成功は覚えておく（ページを開き直すまで再送しない）。失敗は 30 秒おきに再試行する。
const grantState = new Map();

export function resetArtichokeGrantState() {
  grantState.clear();
}

export async function syncArtichokeGrant(user, {
  fetchImpl = (...args) => fetch(...args),
  now = () => Date.now(),
  adapterOrigin = ARTICHOKE_ADAPTER,
  centralOrigin = ARTICHOKE_CENTRAL,
} = {}) {
  if (!user || typeof user.uid !== "string" || typeof user.getIdToken !== "function") return { ok: false, skipped: true };
  const uid = user.uid;
  const prev = grantState.get(uid);
  if (prev && prev.inflight) return prev.inflight;
  if (prev && prev.ok) return { ok: true, skipped: true };
  if (prev && prev.at && now() - prev.at < GRANT_RETRY_INTERVAL_MS) return { ok: false, skipped: true };

  const work = (async () => {
    const at = now();
    try {
      const idToken = await user.getIdToken();
      const res = await fetchImpl(adapterOrigin + "/v1/shadow/sso-grant", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
        credentials: "omit",
        cache: "no-store",
        body: "{}",
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || data.ok !== true || typeof data.id !== "string" || typeof data.grant !== "string") {
        grantState.set(uid, { at, ok: false, inflight: null });
        return { ok: false, step: "grant", status: res.status };
      }
      const boot = await fetchImpl(centralOrigin + "/v1/sso/bootstrap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        cache: "no-store",
        body: JSON.stringify({ series_id: ARTICHOKE_SERIES_ID, id: data.id, grant: data.grant }),
      });
      const ok = !!(boot && boot.ok);
      grantState.set(uid, { at, ok, inflight: null });
      return { ok, step: ok ? "done" : "bootstrap", status: boot ? boot.status : 0 };
    } catch (e) {
      grantState.set(uid, { at, ok: false, inflight: null });
      return { ok: false, step: "network" };
    }
  })();
  grantState.set(uid, { at: prev ? prev.at : 0, ok: false, inflight: work });
  return work;
}

// ---------- SK ログアウト時の同期 ----------
// この端末の Artichoke 認証情報を消し、このタブでは自動リダイレクト SSO を 10 分抑止（SDK と同じ印）し、
// 中央の SSO セッション・Cookie も失効させる（POST /v1/auth/logout・credentials: include・確認 UI なし）。
// keepalive でページ遷移の途中でも届くようにする。失敗しても SK のログアウトは止めない。
export async function artichokeSignOut({
  fetchImpl = (...args) => fetch(...args),
  storage = typeof localStorage !== "undefined" ? localStorage : null,
  sessionStore = typeof sessionStorage !== "undefined" ? sessionStorage : null,
  centralOrigin = ARTICHOKE_CENTRAL,
  now = () => Date.now(),
} = {}) {
  let creds = null;
  try {
    if (storage) {
      const raw = storage.getItem(ARTICHOKE_CREDENTIALS_KEY);
      if (raw) { try { creds = JSON.parse(raw); } catch (e) { creds = null; } }
      storage.removeItem(ARTICHOKE_CREDENTIALS_KEY);
    }
  } catch (e) { /* 読めなくても続ける */ }
  try {
    if (sessionStore) {
      sessionStore.setItem(ARTICHOKE_LOGGED_OUT_KEY, JSON.stringify({ v: 1, at: now() }));
      sessionStore.removeItem(ARTICHOKE_SSO_REDIRECT_KEY);
    }
  } catch (e) { /* 同上 */ }

  if (creds && typeof creds.id === "string" && creds.id && typeof creds.token_id === "string" && creds.token_id
      && typeof creds.decrypt_key === "string" && creds.decrypt_key) {
    try {
      await fetchImpl(centralOrigin + "/v1/auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        cache: "no-store",
        keepalive: true,
        body: JSON.stringify({ id: creds.id, token_id: creds.token_id, decrypt_key: creds.decrypt_key }),
      });
    } catch (e) { /* 届かなくても SK のログアウトは続ける */ }
  }
  return { ok: true };
}
