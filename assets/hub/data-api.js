// Phase 5-B: data.sk-hub.jp（sk-hub-data）と auth.sk-hub.jp（sk-hub-auth）を呼ぶ共通クライアント（ブラウザ用。Firebase は読み込まない）
//  ・dataRequest(path, opts) … 公開 API はそのまま、auth: true のときは Authorization: Bearer を付けて呼ぶ
//  ・トークンの決め方（auth: true）
//      ① メモリにある新 Auth のアクセストークン（15 分。まだ期限内ならそのまま）
//      ② auth.sk-hub.jp の POST /session/refresh（HttpOnly Cookie __Host-sk_auth_rt。credentials: include）で更新
//      ③ Firebase の ID トークンがあれば POST /session/exchange で新しいセッションに交換
//      ④ どれも駄目なら Firebase の ID トークンをそのまま使う（data Worker は dual verify で Firebase のトークンも受け付ける）
//    リフレッシュトークンは更新のたびに付け替わり、同時に 2 回送ると再利用とみなされてセッションごと失効する。
//    そのため refresh はタブ間で navigator.locks を使って直列化する（1 つのタブが終わってから次が新しい Cookie で更新する）
//  ・アクセストークンはメモリだけに置く（localStorage・sessionStorage には保存しない）
//  ・秘密値・トークンはログにもエラーにも出さない
//  ・Phase 6 PR 6-13-B: 切替フラグ AUTH_CLIENT_V2（auth-client.js・既定 false）が true のときは、この中のセッションと Firebase へのフォールバック（③④）を使わず、
//    auth-client.js（新しい認証基盤のフロント用クライアント）が持つアクセストークンだけを使う（getAccessToken が早期に返し、/session/exchange へ進まない。authLogout も auth-client に任せる）。
//    false のあいだはこれまでどおり（このファイルの動きは変わらない）
// 設計: work/sk-hub-phase5b/DESIGN.md
import {
  DATA_API_ENABLED, dataUrl, authUrl, requestInit, isFresh, sessionFromTokenResponse, sameUser, dataError, networkError
} from "./data-api-core.js";
// Phase 6 PR 6-13-A: 新しい認証クライアント（Firebase SDK を読み込まない）。isAuthClientV2()（既定は AUTH_CLIENT_V2 = false）が true のときだけ使う
// Phase 6 PR 6-13-B: フラグの判定を isAuthClientV2() に（テストで ON/OFF を確かめられるように。本番は AUTH_CLIENT_V2 の値のまま）
import { isAuthClientV2, accessToken as authClientAccessToken, logout as authClientLogout } from "./auth-client.js";
// 呼ぶ側が 1 つの import で済むように、定数もここから出しておく
export { DATA_API_ENABLED, STUDY_DATA_API_ENABLED, APPS_DATA_API_ENABLED, ADMIN_DATA_API_ENABLED, YFILTER_DATA_API_ENABLED, DATA_ORIGIN, AUTH_ORIGIN } from "./data-api-core.js";

let fetchImpl = null;
let nowImpl = () => Date.now();
let firebaseTokenProvider = null; // () => Promise<{ token, uid } | "">（assets/hub/account.js が入れる）
let session = null;               // { token, expiresAt, uid } メモリだけ
let refreshing = null;

// テスト用: fetch と時計を差し替える
export function configureDataApi({ fetch, now } = {}) {
  if (fetch) fetchImpl = fetch;
  if (now) nowImpl = now;
}
export function resetDataApiState() {
  fetchImpl = null;
  nowImpl = () => Date.now();
  firebaseTokenProvider = null;
  session = null;
  refreshing = null;
}

const doFetch = (url, init) => (fetchImpl || globalThis.fetch)(url, init);
const now = () => nowImpl();

// Firebase の ID トークンの取り出し口を入れる（account.js。戻り値は { token, uid } か空文字）
export function setFirebaseTokenProvider(fn) {
  firebaseTokenProvider = typeof fn === "function" ? fn : null;
}

async function firebaseToken() {
  if (!firebaseTokenProvider) return { token: "", uid: "" };
  try {
    const v = await firebaseTokenProvider();
    if (typeof v === "string") return { token: v, uid: "" };
    return { token: (v && typeof v.token === "string" && v.token) || "", uid: (v && typeof v.uid === "string" && v.uid) || "" };
  } catch (e) {
    return { token: "", uid: "" };
  }
}

// タブをまたいで refresh を 1 つずつにする（navigator.locks が無いブラウザではそのまま）
function withRefreshLock(fn) {
  const locks = typeof navigator !== "undefined" && navigator && navigator.locks && typeof navigator.locks.request === "function" ? navigator.locks : null;
  if (!locks) return fn();
  try {
    return locks.request("sk-hub-auth-refresh", fn);
  } catch (e) {
    return fn();
  }
}

async function postAuth(path, { body, token, credentials = "include" } = {}) {
  let res;
  try {
    res = await doFetch(authUrl(path), requestInit({ method: "POST", body, token, credentials }));
  } catch (e) {
    return { res: null, data: null };
  }
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  return { res, data };
}

// POST /session/refresh（HttpOnly Cookie のリフレッシュトークンで更新）。失敗は null
async function refreshSession() {
  const { res, data } = await postAuth("/session/refresh", { body: {} });
  if (!res || !res.ok) return null;
  const next = sessionFromTokenResponse(data, now());
  if (next) session = next;
  return next;
}

// POST /session/exchange（Firebase の ID トークン → 新しいセッション）。失敗は null
async function exchangeSession(idToken, uid) {
  const { res, data } = await postAuth("/session/exchange", { token: idToken, credentials: "omit" });
  if (!res || !res.ok) return null;
  const next = sessionFromTokenResponse(data, now());
  if (!next) return null;
  if (uid && next.uid && next.uid !== uid) return null; // 別の人のセッションには交換しない
  session = next;
  return next;
}

// いま使うトークン { token, source: "session" | "firebase" | "" }
export async function getAccessToken({ forceRefresh = false } = {}) {
  // Phase 6 PR 6-13-B: isAuthClientV2() が true なら新しい認証クライアントのセッションだけを使う。
  //   ここで返して下へ進まない ＝ ③ POST /session/exchange と ④ Firebase ID トークンのまま送るフォールバックを通らない。
  //   このファイルが持つ session・refreshing・firebaseTokenProvider も V2 のあいだは使わない。
  //   既定（AUTH_CLIENT_V2 = false）ではこの分岐に入らず、これまでどおり ①〜④ の順で探す
  if (isAuthClientV2()) {
    const token = await authClientAccessToken({ forceRefresh });
    if (token) return { token, source: "session" };
    // Phase 6 PR 6-14（A案・併用移行）: 新 Auth のセッションが無いときは、Firebase の従来セッション（LINE・Kakao・パスキー等）の
    //   ID トークンをそのまま使う（data.sk-hub.jp は dual verify で Firebase のトークンも受け付ける）。/session/exchange は呼ばない。
    //   既定（AUTH_CLIENT_V2 = false）ではこの分岐に入らず、これまでどおり ①〜④ の順で探す
    const fb = await firebaseToken();
    if (fb.token) return { token: fb.token, source: "firebase" };
    return { token: "", source: "" };
  }
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const fb = await firebaseToken();
    if (!forceRefresh && isFresh(session, now()) && sameUser(session, fb.uid)) {
      return { token: session.token, source: "session" };
    }
    // 付け替えの同時送信を避けるため、待っているあいだに別のタブが更新したかもしれない → ロックの中で確かめ直す
    const refreshed = await withRefreshLock(async () => {
      if (!forceRefresh && isFresh(session, now()) && sameUser(session, fb.uid)) return session;
      return await refreshSession();
    });
    if (refreshed && sameUser(refreshed, fb.uid)) return { token: refreshed.token, source: "session" };
    if (fb.token) {
      const exchanged = await exchangeSession(fb.token, fb.uid);
      if (exchanged) return { token: exchanged.token, source: "session" };
      return { token: fb.token, source: "firebase" };
    }
    return { token: "", source: "" };
  })().finally(() => { refreshing = null; });
  return refreshing;
}

async function rawRequest(path, init) {
  let res;
  try {
    res = await doFetch(dataUrl(path), init);
  } catch (e) {
    throw networkError();
  }
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!res.ok) throw dataError(res.status, data);
  return data;
}

// data.sk-hub.jp を呼ぶ。opts = { method, body, token, auth }
//   auth: true … トークンを自動で付ける（上記 ①〜④）。401 のときは 1 回だけ更新してやり直す
//   返り値は JSON。失敗は status と code（sk/data-…）を持つ Error
export async function dataRequest(path, opts = {}) {
  const method = opts.method || "GET";
  const body = opts.body;
  if (!opts.auth) {
    return rawRequest(path, requestInit({ method, body, token: opts.token, credentials: "omit" }));
  }
  const first = await getAccessToken();
  try {
    return await rawRequest(path, requestInit({ method, body, token: first.token, credentials: "omit" }));
  } catch (e) {
    if (e && e.status === 401 && first.token) {
      const retry = await getAccessToken({ forceRefresh: true });
      if (retry.token && retry.token !== first.token) {
        try {
          return await rawRequest(path, requestInit({ method, body, token: retry.token, credentials: "omit" }));
        } catch (e2) {
          if (e2 && e2.status === 401) session = null;
          throw e2;
        }
      }
      session = null;
    }
    throw e;
  }
}

// POST /session/logout（新 Auth のセッションを失効させ、Cookie を消す）。失敗しても止めない
export async function authLogout() {
  // Phase 6 PR 6-13-B: isAuthClientV2() が true のときは、新しい認証クライアントのログアウト（セッションを消して POST /session/logout）に任せる。
  //   このファイルの postAuth は使わない（V2 のあいだ、セッションを持っているのは auth-client.js だけ）
  if (isAuthClientV2()) {
    session = null;
    return await authClientLogout();
  }
  const had = !!session;
  session = null;
  const { res } = await postAuth("/session/logout", { body: {}, credentials: "include" });
  return !!(res && res.ok) || !had;
}
