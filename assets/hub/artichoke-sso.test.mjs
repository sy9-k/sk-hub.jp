// node assets/hub/artichoke-sso.test.mjs
// Artichoke Account の Cookie SSO（assets/hub/artichoke-sso.js）のテスト（外部通信なし・ダミートークンのみ）
import assert from "node:assert/strict";
import {
  ARTICHOKE_ACCOUNT_URL, ARTICHOKE_ADAPTER, ARTICHOKE_CENTRAL, ARTICHOKE_CREDENTIALS_KEY, ARTICHOKE_LOGGED_OUT_KEY, ARTICHOKE_SSO_REDIRECT_KEY,
  applyArtichokeCredentials, artichokeSignOut, bootArtichokeSso, centralAcceptsOrigin, centralSsoSession, customTokenMatchesShadowId,
  requestFirebaseToken, resetArtichokeGrantState, shadowIdFromUid, startArtichokeConnect, syncArtichokeGrant,
} from "./artichoke-sso.js";

const jsonRes = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const fakeJwt = (payload) => `${Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
const memory = (initial = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)); },
    removeItem: (k) => { data.delete(k); },
  };
};

// ---------- shadowIdFromUid / customTokenMatchesShadowId ----------
assert.equal(shadowIdFromUid("AbC123"), "sk_abc123");
assert.equal(shadowIdFromUid(""), "");
assert.equal(shadowIdFromUid(null), "");
const goodToken = fakeJwt({ uid: "AbC123", claims: { sso: true, artichoke: true } });
assert.equal(await customTokenMatchesShadowId(goodToken, "sk_abc123"), true);
assert.equal(await customTokenMatchesShadowId(goodToken, "sk_other"), false);
assert.equal(await customTokenMatchesShadowId(fakeJwt({ uid: "AbC123" }), "sentaro_abc123"), false);
assert.equal(await customTokenMatchesShadowId("not-a-jwt", "sk_abc123"), false);

// ---------- centralAcceptsOrigin ----------
{
  let res = await centralAcceptsOrigin(async () => jsonRes(200, { ok: true, authenticated: false }));
  assert.equal(res, true);
  res = await centralAcceptsOrigin(async () => jsonRes(200, { ok: false }));
  assert.equal(res, false);
  res = await centralAcceptsOrigin(async () => jsonRes(403, { ok: false }));
  assert.equal(res, false);
  res = await centralAcceptsOrigin(async () => { throw new TypeError("Failed to fetch"); });
  assert.equal(res, false);
}

// ---------- requestFirebaseToken ----------
{
  const calls = [];
  const client = { request: async (req) => { calls.push(req); return { ok: true, request_id: "req", series_id: "sk", response: { ok: true, status: 200, data: { ok: true, firebase_token: "tok-123" } } }; } };
  assert.equal(await requestFirebaseToken(client), "tok-123");
  assert.deepEqual(calls[0], { method: "POST", path: "/v1/sk/firebase-token", body: {} });
  assert.equal(await requestFirebaseToken({ request: async () => { throw new Error("nope"); } }), "");
  assert.equal(await requestFirebaseToken({ request: async () => ({ ok: true, response: { ok: true, status: 403, data: { ok: false, error: { code: "series_account_mismatch" } } } }) }), "");
}

// ---------- applyArtichokeCredentials（UID 一致ガード） ----------
function fakeClient(creds) {
  const state = { creds, cleared: 0, requests: 0 };
  return {
    state,
    loadCredentials: () => state.creds,
    isLoggedIn: () => !!(state.creds && state.creds.id && !state.creds.expired),
    clearCredentials: () => { state.cleared += 1; state.creds = null; },
    request: async () => { state.requests += 1; return { ok: true, response: { ok: true, status: 200, data: { ok: true, firebase_token: goodToken } } }; },
  };
}
{
  // 認証情報なし
  let r = await applyArtichokeCredentials({ client: fakeClient(null), getSkUser: async () => null, signInWithCustomToken: async () => {} });
  assert.equal(r.action, "none");
  // 期限切れ
  r = await applyArtichokeCredentials({ client: fakeClient({ id: "sk_abc123", expired: true }), getSkUser: async () => null, signInWithCustomToken: async () => {} });
  assert.equal(r.action, "none");
  // sk_ 以外（Sentaro など）はブリッジせず控えを捨てる
  {
    const c = fakeClient({ id: "sentaro_xyz" });
    let signed = 0;
    r = await applyArtichokeCredentials({ client: c, getSkUser: async () => null, signInWithCustomToken: async () => { signed += 1; } });
    assert.equal(r.action, "discarded");
    assert.equal(r.reason, "not_sk_series");
    assert.equal(c.state.cleared, 1);
    assert.equal(c.state.requests, 0);
    assert.equal(signed, 0);
  }
  // SK 未ログイン + sk_ の id → ブリッジしてサインイン
  {
    const c = fakeClient({ id: "sk_abc123" });
    const signedWith = [];
    r = await applyArtichokeCredentials({ client: c, getSkUser: async () => null, signInWithCustomToken: async (t) => { signedWith.push(t); } });
    assert.equal(r.action, "signed_in");
    assert.equal(c.state.requests, 1);
    assert.deepEqual(signedWith, [goodToken]);
  }
  // SK で同じユーザーにログイン中 → ブリッジして更新
  {
    const c = fakeClient({ id: "sk_abc123" });
    let signed = 0;
    r = await applyArtichokeCredentials({ client: c, getSkUser: async () => ({ uid: "AbC123" }), signInWithCustomToken: async () => { signed += 1; } });
    assert.equal(r.action, "refreshed");
    assert.equal(c.state.requests, 1);
    assert.equal(signed, 1);
  }
  // SK で別ユーザーにログイン中 → ブリッジを呼ばず控えを破棄（混線防止）
  {
    const c = fakeClient({ id: "sk_abc123" });
    let signed = 0;
    r = await applyArtichokeCredentials({ client: c, getSkUser: async () => ({ uid: "OtherUid" }), signInWithCustomToken: async () => { signed += 1; } });
    assert.equal(r.action, "discarded");
    assert.equal(r.reason, "sk_user_mismatch");
    assert.equal(c.state.cleared, 1);
    assert.equal(c.state.requests, 0);
    assert.equal(signed, 0);
  }
  // ブリッジが別 uid のトークンを返したらログインしない
  {
    const c = fakeClient({ id: "sk_abc123" });
    c.request = async () => ({ ok: true, response: { ok: true, status: 200, data: { ok: true, firebase_token: fakeJwt({ uid: "SomeoneElse" }) } } });
    let signed = 0;
    r = await applyArtichokeCredentials({ client: c, getSkUser: async () => null, signInWithCustomToken: async () => { signed += 1; } });
    assert.equal(r.action, "failed_bad_token");
    assert.equal(signed, 0);
  }
  // ブリッジ失敗（トークンなし）
  {
    const c = fakeClient({ id: "sk_abc123" });
    c.request = async () => { throw new Error("403"); };
    let signed = 0;
    r = await applyArtichokeCredentials({ client: c, getSkUser: async () => null, signInWithCustomToken: async () => { signed += 1; } });
    assert.equal(r.action, "failed");
    assert.equal(signed, 0);
  }
}

// ---------- bootArtichokeSso: completeSSORedirect → ensureSilentSSO → ブリッジ の順 ----------
{
  const order = [];
  const creds = { id: "sk_abc123" };
  const client = {
    completeSSORedirect: async () => { order.push("complete"); return { ok: false, handled: false, reason: "no_redirect" }; },
    ensureSilentSSO: async (opts) => { order.push("ensure"); order.push(opts); return { ok: false, reason: "sso_session_invalid" }; },
    loadCredentials: () => { order.push("load"); return creds; },
    isLoggedIn: () => true,
    clearCredentials: () => {},
    request: async () => { order.push("request"); return { ok: true, response: { ok: true, status: 200, data: { ok: true, firebase_token: goodToken } } }; },
  };
  let signed = 0;
  const r = await bootArtichokeSso({
    client,
    fetchImpl: async () => jsonRes(200, { ok: true, authenticated: false }),
    getSkUser: async () => null,
    signInWithCustomToken: async () => { signed += 1; },
    locationHref: "https://account.sk-hub.jp/",
  });
  assert.equal(r.action, "signed_in");
  assert.deepEqual(order.slice(0, 2), ["complete", "ensure"]);
  assert.equal(order[2].redirect, false, "端末に有効な認証情報があるので往復しない");
  assert.equal(order[2].returnTo, "https://account.sk-hub.jp/");
  assert.deepEqual(order.slice(3), ["load", "request"]);
  assert.equal(signed, 1);

  // 中央がまだ SK オリジンを許可していない（fetch が拒否される）→ SSO の fetch・往復を何も呼ばない
  const order2 = [];
  const client2 = {
    completeSSORedirect: async () => ({ ok: false, handled: false, reason: "no_redirect" }),
    ensureSilentSSO: async (opts) => { order2.push(["ensure", opts]); return { ok: false, reason: "unavailable" }; },
    checkSSOViaRedirect: async () => { order2.push(["redirect"]); },
    isLoggedOutSuppressed: () => false,
    loadCredentials: () => null,
    isLoggedIn: () => false,
    clearCredentials: () => {},
    request: async () => { throw new Error("should not be called"); },
  };
  const r2 = await bootArtichokeSso({
    client: client2,
    fetchImpl: async () => { throw new TypeError("Failed to fetch"); },
    getSkUser: async () => null,
    signInWithCustomToken: async () => { throw new Error("should not sign in"); },
    locationHref: "https://sk-hub.jp/account/",
  });
  assert.equal(order2.length, 0, "中央が許可・応答するまでは SSO の fetch・往復を呼ばない");
  assert.equal(r2.action, "none");

  // 中央は許可・背景 fetch で Cookie が使える → ensureSilentSSO(redirect:false) で trySilentSSO が通る
  const order3 = [];
  const client3 = { ...client2, ensureSilentSSO: async (opts) => { order3.push(["ensure", opts]); return { ok: false, reason: "sso_session_invalid" }; } };
  await bootArtichokeSso({
    client: client3,
    fetchImpl: async () => jsonRes(200, { ok: true, authenticated: true }),
    getSkUser: async () => null,
    signInWithCustomToken: async () => {},
    locationHref: "https://account.sk-hub.jp/",
  });
  assert.equal(order3.length, 1);
  assert.equal(order3[0][0], "ensure");
  assert.equal(order3[0][1].redirect, false);

  // 中央は許可だが背景 fetch に Cookie が載らない（未ログイン or Safari/ITP）→ トップレベル往復へ
  const order4 = [];
  const client4 = {
    ...client2,
    checkSSOViaRedirect: async ({ returnTo }) => { order4.push(returnTo); return { ok: true, redirecting: true }; },
  };
  await bootArtichokeSso({
    client: client4,
    fetchImpl: async () => jsonRes(200, { ok: true, authenticated: false }),
    getSkUser: async () => null,
    signInWithCustomToken: async () => {},
    locationHref: "https://account.sk-hub.jp/",
  });
  assert.deepEqual(order4, ["https://account.sk-hub.jp/"]);

  // ログアウト直後の同じタブ（suppressed）では往復しない
  const order5 = [];
  const client5 = {
    ...client2,
    checkSSOViaRedirect: async () => { order5.push("redirect"); },
    isLoggedOutSuppressed: () => true,
  };
  await bootArtichokeSso({
    client: client5,
    fetchImpl: async () => jsonRes(200, { ok: true, authenticated: false }),
    getSkUser: async () => null,
    signInWithCustomToken: async () => {},
    locationHref: "https://account.sk-hub.jp/",
  });
  assert.equal(order5.length, 0);

  // signInWithCustomToken が無い呼び出しではブリッジしない
  const r3 = await bootArtichokeSso({
    client: { completeSSORedirect: async () => {}, ensureSilentSSO: async () => {}, checkSSOViaRedirect: async () => {}, isLoggedOutSuppressed: () => false, loadCredentials: () => creds, isLoggedIn: () => true, clearCredentials: () => {}, request: async () => { throw new Error("no"); } },
    fetchImpl: async () => jsonRes(200, { ok: true }),
    getSkUser: async () => null,
  });
  assert.equal(r3.action, "none");
}

// ---------- syncArtichokeGrant: sso-grant → bootstrap ----------
{
  resetArtichokeGrantState();
  const requests = [];
  let now = 1000000;
  const fetchImpl = async (url, init) => {
    requests.push({ url, init });
    if (url === ARTICHOKE_ADAPTER + "/v1/shadow/sso-grant") return jsonRes(200, { ok: true, id: "sk_abc123", grant: "PAYLOAD.SIG" });
    if (url === ARTICHOKE_CENTRAL + "/v1/sso/bootstrap") return jsonRes(200, { ok: true });
    throw new Error("unexpected " + url);
  };
  const user = { uid: "AbC123", getIdToken: async () => "firebase-id-token-1" };
  const r = await syncArtichokeGrant(user, { fetchImpl, now: () => now });
  assert.equal(r.ok, true);
  assert.equal(r.step, "done");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, "https://artichoke.sk-hub.jp/v1/shadow/sso-grant");
  assert.equal(requests[0].init.method, "POST");
  assert.equal(requests[0].init.headers.Authorization, "Bearer firebase-id-token-1");
  assert.equal(requests[0].init.credentials, "omit");
  assert.equal(requests[0].init.body, "{}");
  assert.equal(requests[1].url, "https://artichoke-account.artichoke-dg.workers.dev/v1/sso/bootstrap");
  assert.equal(requests[1].init.credentials, "include");
  assert.deepEqual(JSON.parse(requests[1].init.body), { series_id: "sk", id: "sk_abc123", grant: "PAYLOAD.SIG" });

  // 同じ uid の成功はページを開き直すまで再送しない
  const again = await syncArtichokeGrant(user, { fetchImpl, now: () => now });
  assert.equal(again.skipped, true);
  assert.equal(requests.length, 2);
}
{
  // sso-grant が失敗 → bootstrap は呼ばない・30 秒は再試行しない・30 秒後に再試行する
  resetArtichokeGrantState();
  let now = 2000000;
  const urls = [];
  let failing = true;
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.endsWith("/v1/shadow/sso-grant")) return failing ? jsonRes(401, { ok: false, error: { code: "invalid_token" } }) : jsonRes(200, { ok: true, id: "sk_abc123", grant: "G" });
    return jsonRes(500, { ok: false });
  };
  const user = { uid: "AbC123", getIdToken: async () => "tok" };
  let r = await syncArtichokeGrant(user, { fetchImpl, now: () => now });
  assert.equal(r.ok, false);
  assert.equal(r.step, "grant");
  assert.equal(urls.length, 1);
  r = await syncArtichokeGrant(user, { fetchImpl, now: () => now + 10000 });
  assert.equal(r.skipped, true, "30 秒以内は再試行しない");
  assert.equal(urls.length, 1);
  // 30 秒後: grant は通るが bootstrap が失敗（中央が未対応など）→ 握りつぶして ok:false
  failing = false;
  r = await syncArtichokeGrant(user, { fetchImpl, now: () => now + 31000 });
  assert.equal(r.ok, false);
  assert.equal(r.step, "bootstrap");
  assert.equal(urls.length, 3);
  // 通信エラーも握りつぶす
  resetArtichokeGrantState();
  r = await syncArtichokeGrant(user, { fetchImpl: async () => { throw new TypeError("Failed to fetch"); }, now: () => now });
  assert.equal(r.ok, false);
  assert.equal(r.step, "network");
  // user なしは何もしない
  r = await syncArtichokeGrant(null);
  assert.equal(r.skipped, true);
}

// ---------- centralSsoSession: フォーム版 bootstrap への対応（form_bootstrap）を読む ----------
{
  const s1 = await centralSsoSession(async () => jsonRes(200, { ok: true, authenticated: false, form_bootstrap: true }));
  assert.deepEqual(s1, { reachable: true, authenticated: false, formBootstrap: true });
  const s2 = await centralSsoSession(async () => jsonRes(200, { ok: true, authenticated: false }));
  assert.equal(s2.reachable, true);
  assert.equal(s2.authenticated, false);
  assert.equal(s2.formBootstrap, false, "古い Worker は form_bootstrap を返さない");
  const s3 = await centralSsoSession(async () => jsonRes(200, { ok: true, authenticated: true, form_bootstrap: true }));
  assert.deepEqual(s3, { reachable: true, authenticated: true, formBootstrap: true });
}

// ---------- startArtichokeConnect: grant → bootstrap → Cookie 確認 → 画面へ / フォーム版へ ----------
{
  // Cookie が保存された（Chrome など）→ そのまま Artichoke のアカウント画面へ（mode: "cookie"）
  const calls = [];
  const user = { uid: "AbC123", getIdToken: async () => "firebase-id-token-9" };
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url === ARTICHOKE_ADAPTER + "/v1/shadow/sso-grant") return jsonRes(200, { ok: true, id: "sk_abc123", grant: "G1" });
    if (url === ARTICHOKE_CENTRAL + "/v1/sso/bootstrap") {
      return jsonRes(200, { ok: true, token_id: "tok_secret", decrypt_key: "KEY_SECRET", id: "sk_abc123", series_id: "sk", expires_at: 999 });
    }
    if (url === ARTICHOKE_CENTRAL + "/v1/sso/session") return jsonRes(200, { ok: true, authenticated: true, form_bootstrap: true });
    throw new Error("unexpected " + url);
  };
  const r = await startArtichokeConnect(user, { fetchImpl });
  assert.deepEqual(r, { ok: true, mode: "cookie" });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].init.credentials, "omit");
  assert.equal(calls[0].init.headers.Authorization, "Bearer firebase-id-token-9");
  assert.equal(calls[1].init.credentials, "include");
  assert.deepEqual(JSON.parse(calls[1].init.body), { series_id: "sk", id: "sk_abc123", grant: "G1" });
  assert.equal(calls[2].init.credentials, "include");
  // 応答に token_id / decrypt_key を載せない（URL ハッシュにも入れない）
  assert.ok(!JSON.stringify(r).includes("KEY_SECRET") && !JSON.stringify(r).includes("tok_secret"));
}
{
  // Safari / iOS ITP: fetch の bootstrap では Cookie が保存されない → フォーム版へ。新しい grant を使い、秘密値は含めない
  const calls = [];
  let grantSeq = 0;
  const user = { uid: "AbC123", getIdToken: async () => "tok" };
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url === ARTICHOKE_ADAPTER + "/v1/shadow/sso-grant") { grantSeq += 1; return jsonRes(200, { ok: true, id: "sk_abc123", grant: "G" + grantSeq }); }
    if (url === ARTICHOKE_CENTRAL + "/v1/sso/bootstrap") {
      return jsonRes(200, { ok: true, token_id: "tok_secret", decrypt_key: "KEY_SECRET", id: "sk_abc123", series_id: "sk", expires_at: 999 });
    }
    if (url === ARTICHOKE_CENTRAL + "/v1/sso/session") return jsonRes(200, { ok: true, authenticated: false, form_bootstrap: true });
    throw new Error("unexpected " + url);
  };
  const r = await startArtichokeConnect(user, { fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.mode, "form");
  assert.equal(r.action, ARTICHOKE_CENTRAL + "/v1/sso/bootstrap-form");
  assert.deepEqual(r.fields, { series_id: "sk", id: "sk_abc123", grant: "G2", return_to: ARTICHOKE_ACCOUNT_URL });
  assert.equal(ARTICHOKE_ACCOUNT_URL, "https://artichoke-d-g.github.io/artichoke-account/");
  assert.equal(grantSeq, 2, "フォーム送信には新しい grant を使う（1 回目は fetch の bootstrap で消費済み）");
  assert.equal(calls.filter((u) => u === ARTICHOKE_ADAPTER + "/v1/shadow/sso-grant").length, 2);
  assert.ok(!JSON.stringify(r).includes("KEY_SECRET") && !JSON.stringify(r).includes("tok_secret"));
}
{
  // 古い中央 Worker（form_bootstrap 未対応）→ そのままアカウント画面へ移るだけ（mode: "navigate"）・grant は 1 回
  const calls = [];
  const user = { uid: "AbC123", getIdToken: async () => "tok" };
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.endsWith("/v1/shadow/sso-grant")) return jsonRes(200, { ok: true, id: "sk_abc123", grant: "G1" });
    if (url.endsWith("/v1/sso/bootstrap")) return jsonRes(200, { ok: true });
    if (url.endsWith("/v1/sso/session")) return jsonRes(200, { ok: true, authenticated: false });
    throw new Error("unexpected " + url);
  };
  const r = await startArtichokeConnect(user, { fetchImpl });
  assert.deepEqual(r, { ok: true, mode: "navigate" });
  assert.equal(calls.filter((u) => u.endsWith("/v1/shadow/sso-grant")).length, 1);
}
{
  // 失敗: grant 401 / bootstrap 500 / 未ログイン（user なし）は ok:false で返す（移らない）
  const user = { uid: "AbC123", getIdToken: async () => "tok" };
  let r = await startArtichokeConnect(user, { fetchImpl: async () => jsonRes(401, { ok: false, error: { code: "invalid_token" } }) });
  assert.deepEqual(r, { ok: false, step: "grant", status: 401 });
  r = await startArtichokeConnect(user, {
    fetchImpl: async (url) => (url.endsWith("/v1/shadow/sso-grant") ? jsonRes(200, { ok: true, id: "sk_abc123", grant: "G" }) : jsonRes(500, { ok: false })),
  });
  assert.deepEqual(r, { ok: false, step: "bootstrap", status: 500 });
  r = await startArtichokeConnect(null);
  assert.equal(r.ok, false);
  assert.equal(r.step, "user");
}

// ---------- artichokeSignOut: 端末の Artichoke 認証情報を消し、中央 /v1/auth/logout を裏で呼ぶ ----------
{
  const storage = memory({ [ARTICHOKE_CREDENTIALS_KEY]: JSON.stringify({ id: "sk_abc123", token_id: "t1", decrypt_key: "k1", expires_at: Date.now() + 1000 }) });
  const sessionStore = memory({ [ARTICHOKE_SSO_REDIRECT_KEY]: JSON.stringify({ v: 1, state: "s" }) });
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return jsonRes(200, { ok: true, logged_out: true }); };
  const r = await artichokeSignOut({ fetchImpl, storage, sessionStore, now: () => 123456 });
  assert.equal(r.ok, true);
  assert.equal(storage.getItem(ARTICHOKE_CREDENTIALS_KEY), null, "端末の認証情報を消す");
  assert.deepEqual(JSON.parse(sessionStore.getItem(ARTICHOKE_LOGGED_OUT_KEY)), { v: 1, at: 123456 });
  assert.equal(sessionStore.getItem(ARTICHOKE_SSO_REDIRECT_KEY), null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://artichoke-account.artichoke-dg.workers.dev/v1/auth/logout");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.credentials, "include");
  assert.equal(calls[0].init.keepalive, true);
  assert.deepEqual(JSON.parse(calls[0].init.body), { id: "sk_abc123", token_id: "t1", decrypt_key: "k1" });

  // 認証情報が無いときは中央を呼ばない（端末の印だけ片付ける）
  const storage2 = memory();
  const sessionStore2 = memory();
  let called = 0;
  await artichokeSignOut({ fetchImpl: async () => { called += 1; }, storage: storage2, sessionStore: sessionStore2 });
  assert.equal(called, 0);
  assert.ok(JSON.parse(sessionStore2.getItem(ARTICHOKE_LOGGED_OUT_KEY)).at > 0);

  // 通信に失敗しても ok:true（SK のログアウトは止めない）
  const storage3 = memory({ [ARTICHOKE_CREDENTIALS_KEY]: JSON.stringify({ id: "sk_abc123", token_id: "t1", decrypt_key: "k1" }) });
  const r3 = await artichokeSignOut({ fetchImpl: async () => { throw new TypeError("offline"); }, storage: storage3, sessionStore: memory() });
  assert.equal(r3.ok, true);
  assert.equal(storage3.getItem(ARTICHOKE_CREDENTIALS_KEY), null);
}

console.log("artichoke-sso: all tests passed");
