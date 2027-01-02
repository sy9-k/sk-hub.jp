// node assets/hub/data-api.test.mjs
// Phase 5-B: data.sk-hub.jp / auth.sk-hub.jp の共通クライアントのテスト（外部通信なし。fetch は差し替え）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  DATA_ORIGIN, AUTH_ORIGIN, DATA_API_ENABLED, dataUrl, authUrl, requestInit, isFresh, sessionFromTokenResponse, sameUser,
  dataError, networkError, inviteResult, viewPageFromApi
} from "./data-api-core.js";
import {
  configureDataApi, resetDataApiState, setFirebaseTokenProvider, getAccessToken, dataRequest, authLogout
} from "./data-api.js";
// Phase 6 PR 6-13-B: AUTH_CLIENT_V2 が ON のときの経路（auth-client のセッションだけを使う）を確かめる
import * as authClient from "./auth-client.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");

let passed = 0;
const ok = (name, cond, extra) => { assert.ok(cond, name + (extra !== undefined ? " :: " + JSON.stringify(extra) : "")); passed++; };
// Phase 6 PR 6-14: (cond, name) の順で確実に検査するヘルパ（ok は呼び出しの引数が逆の箇所があり空回りするため）
const check = (cond, name) => { assert.ok(cond, name); passed++; };
const eq = (a, b, name) => { assert.deepEqual(a, b, name); passed++; };

// ---------- 1. 定数・URL ----------
eq(DATA_ORIGIN, "https://data.sk-hub.jp", "DATA_ORIGIN");
eq(AUTH_ORIGIN, "https://auth.sk-hub.jp", "AUTH_ORIGIN");
eq(DATA_API_ENABLED, true, "切替フラグは 5-E で ON（新 API）");
eq(dataUrl("/me/account"), "https://data.sk-hub.jp/me/account", "dataUrl");
eq(dataUrl("view-pages/abc"), "https://data.sk-hub.jp/view-pages/abc", "dataUrl は / を補う");
eq(authUrl("/session/refresh"), "https://auth.sk-hub.jp/session/refresh", "authUrl");

// ---------- 2. requestInit ----------
eq(requestInit({ method: "GET" }), { method: "GET", headers: {} }, "GET はヘッダーなし");
eq(requestInit({ method: "PATCH", body: { a: 1 }, token: "t1" }), {
  method: "PATCH", headers: { "Content-Type": "application/json", Authorization: "Bearer t1" }, body: "{\"a\":1}"
}, "PATCH + body + token");
eq(requestInit({ method: "POST", body: {}, credentials: "include" }).credentials, "include", "credentials");
eq(requestInit({ method: "POST", body: undefined }).body, undefined, "body なしは本文なし");
ok(!("Authorization" in requestInit({ method: "GET", token: "" }).headers), "トークンが空なら Authorization を付けない");

// ---------- 3. セッション（メモリ） ----------
const NOW = 1_800_000_000_000;
eq(sessionFromTokenResponse({ access_token: "a.b.c", expires_in: 900, uid: "u1" }, NOW), { token: "a.b.c", expiresAt: NOW + 900000, uid: "u1" }, "token 応答 → セッション");
eq(sessionFromTokenResponse({ expires_in: 900 }, NOW), null, "access_token が無ければ null");
eq(sessionFromTokenResponse({ access_token: "x" }, NOW).expiresAt, NOW + 900000, "expires_in が無ければ 15 分");
ok(isFresh({ token: "t", expiresAt: NOW + 60000 }, NOW), "期限内は使える");
ok(!isFresh({ token: "t", expiresAt: NOW + 20000 }, NOW), "30 秒の余裕を切ったら更新する");
ok(!isFresh(null, NOW), "セッションなし");
ok(sameUser({ uid: "u1" }, "u1") && !sameUser({ uid: "u1" }, "u2"), "同じ人のセッションだけ使う");
ok(sameUser({ uid: "u1" }, "") && sameUser({ uid: "" }, "u1"), "uid が空のほうを比べない");

// ---------- 4. エラー ----------
let e = dataError(400, { error: "invalid-region" });
eq([e.status, e.code, e.dataError], [400, "sk/data-invalid-region", "invalid-region"], "dataError");
e = dataError(401, null);
eq(e.code, "sk/data-unauthorized", "401 は unauthorized");
e = dataError(503, { error: "not-configured" });
eq(e.code, "sk/data-not-configured", "503 not-configured");
e = networkError();
eq([e.status, e.code], [0, "sk/data-network"], "networkError");

// ---------- 5. 応答の変換 ----------
eq(inviteResult({ invited: true }), { ok: true }, "招待あり");
eq(inviteResult({ invited: false, reason: "not-google" }), { ok: false, reason: "not-google" }, "Google 以外");
eq(inviteResult({ invited: false, reason: "not-invited" }), { ok: false, reason: "not-invited" }, "招待なし");
eq(inviteResult(null), { ok: false, reason: "not-invited" }, "応答なしは not-invited");
const vp = viewPageFromApi({ title: "T", note: "N", items: [{ type: "html", docId: "d1" }], expiresAt: 123, createdAt: 1, updatedAt: 2, enabled: true });
eq(vp, { title: "T", note: "N", items: [{ type: "html", docId: "d1" }], expiresAt: 123, createdAt: 1, updatedAt: 2 }, "viewPageFromApi");
eq(viewPageFromApi({ title: "x" }).expiresAt, null, "expiresAt なしは null");

// ---------- 6. クライアント（fetch 差し替え） ----------
// 6-1〜9 は従来経路（Firebase 併用・OFF 時）の検査なので、フラグを OFF に固定してから始める
//   （2027-01-02 の本番切替で定数の既定は true。テスト用の上書きで false にする）
authClient.setAuthClientV2ForTests(false);

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
  };
}
function mockFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, method: (init && init.method) || "GET", headers: (init && init.headers) || {}, body: init ? init.body : undefined, credentials: init ? init.credentials : undefined });
    return handler(url, init, calls.length);
  };
  fn.calls = calls;
  return fn;
}

// 6-1. 公開 API（トークンなし・Authorization なし）
{
  resetDataApiState();
  const f = mockFetch((url) => {
    if (url === DATA_ORIGIN + "/config/maintenance") return response(200, { active: false, items: [] });
    if (url === DATA_ORIGIN + "/view-pages/abc") return response(404, { error: "not-found" });
    return response(404, { error: "not-found" });
  });
  configureDataApi({ fetch: f, now: () => NOW });
  const m = await dataRequest("/config/maintenance");
  eq(m, { active: false, items: [] }, "公開 GET の応答");
  eq(f.calls[0].headers.Authorization, undefined, "公開 GET に Authorization を付けない");
  eq(f.calls[0].credentials, "omit", "公開 GET は credentials omit");
  let err = null;
  try { await dataRequest("/view-pages/abc"); } catch (x) { err = x; }
  eq([err.status, err.code], [404, "sk/data-not-found"], "404 は status と code のついた Error");
  // 通信できないとき
  configureDataApi({ fetch: async () => { throw new TypeError("failed"); } });
  try { await dataRequest("/config/maintenance"); } catch (x) { err = x; }
  eq([err.status, err.code], [0, "sk/data-network"], "通信失敗は sk/data-network");
}

// 6-2. ログイン API: セッション Cookie から refresh でアクセストークンを受ける（exchange は呼ばない）
{
  resetDataApiState();
  let n = 0;
  const f = mockFetch((url, init) => {
    if (url === AUTH_ORIGIN + "/session/refresh") {
      return response(200, { token_type: "Bearer", access_token: "es256-access-1", expires_in: 900, uid: "u1" });
    }
    if (url === DATA_ORIGIN + "/me/account") {
      eq(f.calls[f.calls.length - 1].headers.Authorization, "Bearer es256-access-1", "新 Auth のアクセストークンを Bearer に付ける");
      return response(200, { account: { uid: "u1", termsVersion: "2026-10-14" } });
    }
    n++;
    return response(500, { error: "unexpected" });
  });
  configureDataApi({ fetch: f, now: () => NOW });
  setFirebaseTokenProvider(async () => ({ token: "firebase-id-token", uid: "u1" }));
  const res = await dataRequest("/me/account", { auth: true });
  eq(res.account.uid, "u1", "/me/account の応答");
  eq(f.calls[0].url, AUTH_ORIGIN + "/session/refresh", "まず refresh を呼ぶ");
  eq(f.calls[0].credentials, "include", "refresh は Cookie を送る（credentials include）");
  ok(f.calls.every((c) => !JSON.stringify(c).includes("firebase-id-token")), "Firebase のトークンは使わない");
  eq(n, 0, "知らない URL は呼ばない");
  // 2 回目はメモリのアクセストークンをそのまま使う（refresh を増やさない）
  await dataRequest("/me/account", { auth: true });
  eq(f.calls.filter((c) => c.url === AUTH_ORIGIN + "/session/refresh").length, 1, "期限内は refresh を繰り返さない");
  // 期限が切れたら refresh する
  configureDataApi({ now: () => NOW + 900000 });
  await dataRequest("/me/account", { auth: true });
  eq(f.calls.filter((c) => c.url === AUTH_ORIGIN + "/session/refresh").length, 2, "期限切れで refresh");
}

// 6-3. refresh が失敗 → exchange（Firebase の ID トークン → 新セッション）→ そのトークンを使う
{
  resetDataApiState();
  const f = mockFetch((url, init) => {
    if (url === AUTH_ORIGIN + "/session/refresh") return response(401, { error: "invalid-refresh-token" });
    if (url === AUTH_ORIGIN + "/session/exchange") {
      eq(init.headers.Authorization, "Bearer firebase-id-token", "exchange に Firebase の ID トークンを付ける");
      return response(200, { token_type: "Bearer", access_token: "es256-access-2", expires_in: 900, uid: "u1" });
    }
    if (url === DATA_ORIGIN + "/me/notices?limit=1") {
      eq(init.headers.Authorization, "Bearer es256-access-2", "交換したアクセストークンを使う");
      return response(200, { notices: [], unread: 3, noticesSeenAt: null });
    }
    return response(404, { error: "not-found" });
  });
  configureDataApi({ fetch: f, now: () => NOW });
  setFirebaseTokenProvider(async () => ({ token: "firebase-id-token", uid: "u1" }));
  const r = await dataRequest("/me/notices?limit=1", { auth: true });
  eq(r.unread, 3, "unread");
  eq(f.calls.map((c) => c.url), [
    AUTH_ORIGIN + "/session/refresh", AUTH_ORIGIN + "/session/exchange", DATA_ORIGIN + "/me/notices?limit=1"
  ], "refresh → exchange → data の順");
}

// 6-4. refresh も exchange も駄目 → Firebase の ID トークンでそのまま（dual verify）
{
  resetDataApiState();
  const f = mockFetch((url, init) => {
    if (url.startsWith(AUTH_ORIGIN)) return response(503, { error: "not-configured" });
    if (url === DATA_ORIGIN + "/me/account") {
      eq(init.headers.Authorization, "Bearer firebase-id-token", "Firebase の ID トークンで呼ぶ");
      return response(200, { account: null });
    }
    return response(404, { error: "not-found" });
  });
  configureDataApi({ fetch: f, now: () => NOW });
  setFirebaseTokenProvider(async () => ({ token: "firebase-id-token", uid: "u1" }));
  const r = await dataRequest("/me/account", { auth: true });
  eq(r.account, null, "アカウント未作成");
  const state = await getAccessToken();
  eq(state, { token: "firebase-id-token", source: "firebase" }, "トークンの出どころは firebase");
}

// 6-5. 別の人のセッション Cookie は使わない（refresh が別 uid → Firebase のトークンに倒す）
{
  resetDataApiState();
  const f = mockFetch((url, init) => {
    if (url === AUTH_ORIGIN + "/session/refresh") return response(200, { access_token: "other-access", expires_in: 900, uid: "u-other" });
    if (url === AUTH_ORIGIN + "/session/exchange") return response(401, { error: "invalid-token" });
    if (url === DATA_ORIGIN + "/me/account") return response(200, { account: null });
    return response(404, { error: "not-found" });
  });
  configureDataApi({ fetch: f, now: () => NOW });
  setFirebaseTokenProvider(async () => ({ token: "firebase-id-token", uid: "u1" }));
  await dataRequest("/me/account", { auth: true });
  const call = f.calls.find((c) => c.url === DATA_ORIGIN + "/me/account");
  eq(call.headers.Authorization, "Bearer firebase-id-token", "別 uid のセッションは使わない");
}

// 6-6. 401 → 1 回だけ tokens を更新してやり直す
{
  resetDataApiState();
  let dataHits = 0;
  const f = mockFetch((url, init) => {
    if (url === AUTH_ORIGIN + "/session/refresh") {
      const n = f.calls.filter((c) => c.url === AUTH_ORIGIN + "/session/refresh").length;
      return response(200, { access_token: n === 1 ? "access-old" : "access-new", expires_in: 900, uid: "u1" });
    }
    if (url === DATA_ORIGIN + "/me/entitlements") {
      dataHits++;
      if (dataHits === 1) return response(401, { error: "invalid-token" });
      eq(init.headers.Authorization, "Bearer access-new", "更新したトークンでやり直す");
      return response(200, { entitlement: null });
    }
    return response(404, { error: "not-found" });
  });
  configureDataApi({ fetch: f, now: () => NOW });
  setFirebaseTokenProvider(async () => ({ token: "firebase-id-token", uid: "u1" }));
  const r = await dataRequest("/me/entitlements", { auth: true });
  eq(r.entitlement, null, "やり直して成功");
  eq(dataHits, 2, "2 回呼ぶ");
  eq(f.calls.filter((c) => c.url === AUTH_ORIGIN + "/session/refresh").length, 2, "2 回目の refresh で新しいトークン");
}

// 6-7. PATCH / DELETE の本文とメソッド
{
  resetDataApiState();
  const f = mockFetch((url, init) => {
    if (url.startsWith(AUTH_ORIGIN)) return response(401, { error: "no-cookie" });
    if (url === DATA_ORIGIN + "/me/account" && init.method === "PATCH") {
      eq(JSON.parse(init.body), { profile: { name: "n", avatar: "letter", color: "blue" } }, "PATCH の JSON 本文");
      return response(200, { account: { uid: "u1" } });
    }
    if (url === DATA_ORIGIN + "/me/notices/n1" && init.method === "DELETE") return response(200, { ok: true });
    return response(404, { error: "not-found" });
  });
  configureDataApi({ fetch: f, now: () => NOW });
  setFirebaseTokenProvider(async () => ({ token: "fb-token", uid: "u1" }));
  await dataRequest("/me/account", { method: "PATCH", auth: true, body: { profile: { name: "n", avatar: "letter", color: "blue" } } });
  await dataRequest("/me/notices/n1", { method: "DELETE", auth: true });
  const patch = f.calls.find((c) => c.url === DATA_ORIGIN + "/me/account");
  eq(patch.headers["Content-Type"], "application/json", "Content-Type");
  eq(patch.credentials, "omit", "data API は credentials omit");
}

// 6-8. ログアウト（新 Auth のセッションも失効させる）
{
  resetDataApiState();
  let loggedOut = false;
  const f = mockFetch((url) => {
    if (url === AUTH_ORIGIN + "/session/exchange") return loggedOut ? response(401, { error: "invalid-token" }) : response(200, { access_token: "a", expires_in: 900, uid: "u1" });
    if (url === AUTH_ORIGIN + "/session/refresh") return response(400, { error: "refresh-token-required" });
    if (url === AUTH_ORIGIN + "/session/logout") { loggedOut = true; return response(200, { ok: true }); }
    return response(404, { error: "not-found" });
  });
  configureDataApi({ fetch: f, now: () => NOW });
  setFirebaseTokenProvider(async () => ({ token: "fb", uid: "u1" }));
  eq((await getAccessToken()).token, "a", "exchange でアクセストークンを受ける");
  ok(await authLogout(), "logout 成功");
  const lo = f.calls.find((c) => c.url === AUTH_ORIGIN + "/session/logout");
  eq(lo.method, "POST", "logout は POST");
  eq(lo.credentials, "include", "logout は Cookie を送る");
  eq(await getAccessToken(), { token: "fb", source: "firebase" }, "logout 後はメモリのアクセストークンを使わない");
}

// 6-9. 同時の refresh は 1 回にまとめる（付け替えでセッションが失効しないように）
{
  resetDataApiState();
  let pending = 0;
  let refreshCount = 0;
  const f = mockFetch(async (url) => {
    if (url === AUTH_ORIGIN + "/session/refresh") {
      refreshCount++;
      pending++;
      await new Promise((r) => setTimeout(r, 5));
      pending--;
      return response(200, { access_token: "access-shared", expires_in: 900, uid: "u1" });
    }
    if (url === DATA_ORIGIN + "/me/account") return response(200, { account: null });
    return response(404, { error: "not-found" });
  });
  configureDataApi({ fetch: f, now: () => NOW });
  setFirebaseTokenProvider(async () => ({ token: "fb", uid: "u1" }));
  await Promise.all([dataRequest("/me/account", { auth: true }), dataRequest("/me/account", { auth: true }), dataRequest("/me/account", { auth: true })]);
  eq(refreshCount, 1, "同時の refresh は 1 回だけ");
  eq(pending, 0, "終わっている");
}

// 6-10. ログインしていない（トークンなし）→ Authorization なしで呼ぶ（401 になる）
{
  resetDataApiState();
  const f = mockFetch((url, init) => {
    if (url.startsWith(AUTH_ORIGIN)) return response(400, { error: "refresh-token-required" });
    eq(init.headers.Authorization, undefined, "トークンが無ければ Authorization なし");
    return response(401, { error: "no-token" });
  });
  configureDataApi({ fetch: f, now: () => NOW });
  let err = null;
  try { await dataRequest("/me/account", { auth: true }); } catch (x) { err = x; }
  eq([err.status, err.code], [401, "sk/data-no-token"], "トークンなしは 401 no-token");
}

// ---------- 7. 契約: 呼ぶ経路が Worker 側に実在する ----------
{
  const worker = readFileSync(join(repo, "_workers/hub-data/src/worker.js"), "utf8");
  const authWorker = readFileSync(join(repo, "_workers/auth/src/worker.js"), "utf8");
  for (const p of ["/config/maintenance", "/config/categories", "view-pages", "hub/blocklist", "/hub/access-logs", "/contacts", "/hub/waitlist"]) {
    ok("hub-data に公開経路 " + p, worker.includes(p), p);
  }
  for (const p of ["/me/account", "/me/notices", "/me/notices/seen", "/me/entitlements", "/authz/invite", "/authz/developer"]) {
    ok("hub-data に認証経路 " + p, worker.includes("\"" + p + "\"") || worker.includes("`" + p), p);
  }
  for (const p of ["/session/refresh", "/session/exchange", "/session/logout"]) {
    ok("auth Worker に " + p, authWorker.includes("\"" + p + "\""), p);
  }
  // ブラウザの主なオリジンが CORS の許可リストにある
  const http = readFileSync(join(repo, "_workers/hub-data/src/http.js"), "utf8");
  for (const o of ["https://sk-hub.jp", "https://account.sk-hub.jp", "https://support.sk-hub.jp"]) {
    ok("hub-data の CORS 許可 Origin " + o, http.includes("\"" + o + "\""), o);
    ok("auth の CORS 許可 Origin " + o, authWorker.includes("\"" + o + "\""), o);
  }
  // フロントの各ファイルがこのクライアントを使っている（切替の入り口がある）
  for (const rel of ["assets/maintenance.js", "view/view.js", "frameworks/check-heavy.js", "support/contact/contact.js",
    "assets/hub/invite.js", "assets/hub/plan.js", "assets/brand/notice-panel.js", "assets/hub/account.js", "account/account-page.js"]) {
    const src = readFileSync(join(repo, rel), "utf8");
    ok(rel + " に Phase 5-B の切替がある", /data-api|DATA_API/.test(src), rel);
  }
}

// ---------- 8. 5-E の最終スイッチ（すべての切替フラグが ON） ----------
{
  const core = readFileSync(join(repo, "assets/hub/data-api-core.js"), "utf8");
  ok("data-api-core は 5-E で ON", /export const DATA_API_ENABLED = true;/.test(core));
  const maint = readFileSync(join(repo, "assets/maintenance.js"), "utf8");
  ok("maintenance.js は 5-E で ON", /var DATA_API = true;/.test(maint));
  ok("maintenance.js は data.sk-hub.jp の /config/maintenance を読む", maint.includes("https://data.sk-hub.jp/config/maintenance"));
  const contact = readFileSync(join(repo, "support/contact/contact.js"), "utf8");
  ok("contact.js は 5-E で ON", /const DATA_API = true;/.test(contact));
  const check = readFileSync(join(repo, "frameworks/check.js"), "utf8");
  ok("check.js は 5-E で ON", /DATA_API: true,/.test(check));
  // 切替のときは両方の行き先が残っている（ロールバックできる）
  const acc = readFileSync(join(repo, "assets/hub/account.js"), "utf8");
  ok("account.js は Firestore と新 API の両方を持つ", acc.includes("updateDoc(accountRef") && acc.includes("dataRequest(\"/me/account\""));
  ok("account.js はサインアウトで新 Auth のセッションも失効させる", acc.includes("authLogout()"));
  ok("account.js は data-api に Firebase のトークンの取り出し口を渡す", acc.includes("setFirebaseTokenProvider("));
}

// ---------- 9. 契約: 実際の hub-data Worker とクライアントをつなぐ（/config/maintenance） ----------
{
  const { default: worker } = await import("../../_workers/hub-data/src/worker.js");
  resetDataApiState();
  const env = {
    CONFIG: {
      get: async (key) => key === "config/maintenance"
        ? JSON.stringify({ active: true, close: false, level: "info", message: "hi", services: [], startsAt: null, endsAt: null, updatedAt: 1700000000000, updatedBy: "u", items: [] })
        : null
    }
  };
  configureDataApi({ fetch: (url, init) => worker.fetch(new Request(url, init), env), now: () => NOW });
  const m = await dataRequest("/config/maintenance");
  eq(m.active, true, "Worker の /config/maintenance をクライアントで読める");
  eq(m.updatedAt, 1700000000000, "updatedAt はミリ秒の数値（fromRest なしでそのまま使える）");
  let err = null;
  try { await dataRequest("/config/categories"); } catch (x) { err = x; }
  eq([err.status, err.code], [404, "sk/data-not-found"], "KV に無い設定は 404");
  const res = await worker.fetch(new Request("https://data.sk-hub.jp/config/maintenance", { headers: { Origin: "https://sk-hub.jp" } }), env);
  eq(res.headers.get("access-control-allow-origin"), "https://sk-hub.jp", "CORS の ACAO（sk-hub.jp）");
  const acc = await worker.fetch(new Request("https://data.sk-hub.jp/config/maintenance", { headers: { Origin: "https://account.sk-hub.jp" } }), env);
  eq(acc.headers.get("access-control-allow-origin"), "https://account.sk-hub.jp", "account.sk-hub.jp からの読み取り");
  const bad = await worker.fetch(new Request("https://data.sk-hub.jp/config/maintenance", { headers: { Origin: "https://evil.example" } }), env);
  eq(bad.status, 403, "許可外 Origin は 403");
}

// 10 節からは V2（ON）の検査。上書きを外して定数の既定（true）に戻す
authClient.setAuthClientV2ForTests(null);
eq(authClient.isAuthClientV2(), true, "10 節の前: フラグは定数の既定（ON）");

// ---------- 10. AUTH_CLIENT_V2 が ON のとき（PR 6-13-B）: auth-client のセッションだけを使い、③④ を通らない ----------
{
  const plain = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

  // 10-1. getAccessToken は auth-client のアクセストークンだけ。Firebase のトークンの取り出し口を呼ばず、/session/exchange も呼ばない
  resetDataApiState();
  authClient.resetAuthClientState();
  authClient.setAuthClientV2ForTests(true);
  eq(authClient.isAuthClientV2(), true, "V2: フラグ ON");
  const calls = [];
  const fetchV2 = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || "GET", headers: init.headers || {}, credentials: init.credentials });
    if (u === AUTH_ORIGIN + "/session/refresh") return plain(200, { token_type: "Bearer", access_token: "v2-access-1", expires_in: 900, uid: "u1" });
    if (u === AUTH_ORIGIN + "/session/exchange") return plain(500, { error: "exchange-should-not-be-called" });
    if (u === DATA_ORIGIN + "/me/account") {
      eq(init.headers.Authorization, "Bearer v2-access-1", "V2: auth-client のアクセストークンを Bearer に付ける");
      return plain(200, { account: { uid: "u1", termsVersion: "2026-10-14" } });
    }
    return plain(404, { error: "not-found" });
  };
  let fbCalls = 0;
  configureDataApi({ fetch: fetchV2, now: () => NOW });
  authClient.configureAuthClient({ fetch: fetchV2, now: () => NOW });
  setFirebaseTokenProvider(async () => { fbCalls++; return { token: "firebase-id-token", uid: "u1" }; });
  const r10 = await dataRequest("/me/account", { auth: true });
  eq(r10.account.uid, "u1", "V2: /me/account の応答");
  eq(calls.map((c) => c.url), [AUTH_ORIGIN + "/session/refresh", DATA_ORIGIN + "/me/account"], "V2: refresh → data の順（exchange を通らない）");
  eq(fbCalls, 0, "V2: Firebase のトークンの取り出し口を呼ばない");
  ok(!calls.some((c) => c.url === AUTH_ORIGIN + "/session/exchange"), "V2: /session/exchange を呼ばない");
  ok(!JSON.stringify(calls).includes("firebase-id-token"), "V2: Firebase の ID トークンを送らない");
  eq(await getAccessToken(), { token: "v2-access-1", source: "session" }, "V2: getAccessToken は auth-client のセッションだけ");
  eq(fbCalls, 0, "V2: getAccessToken でも Firebase を呼ばない");
  eq(calls.filter((c) => c.url === AUTH_ORIGIN + "/session/refresh").length, 1, "V2: 期限内は refresh を繰り返さない");
  eq(calls.filter((c) => c.url === AUTH_ORIGIN + "/session/exchange").length, 0, "V2: exchange の呼び出しは 0 回");
  check(fbCalls === 0, "V2: 新 Auth のセッションがあるときは Firebase のトークンの取り出し口を呼ばない");
  check(!calls.some((c) => c.url === AUTH_ORIGIN + "/session/exchange"), "V2: 新 Auth のセッションがあるときは exchange を呼ばない");
  check(!JSON.stringify(calls).includes("firebase-id-token"), "V2: 新 Auth のセッションがあるときは Firebase の ID トークンを送らない");

  // 10-2. Phase 6 PR 6-14（併用移行）: 新 Auth のセッションが無いときは、Firebase の従来セッション（LINE・Kakao・パスキー等）の ID トークンにフォールバックする
  //   （/session/exchange は呼ばない。data.sk-hub.jp は dual verify で Firebase のトークンも受け付ける）
  resetDataApiState();
  authClient.resetAuthClientState();
  authClient.setAuthClientV2ForTests(true);
  const calls2 = [];
  const fetchV2Fail = async (url, init = {}) => {
    const u = String(url);
    calls2.push({ url: u, headers: init.headers || {} });
    if (u === AUTH_ORIGIN + "/session/refresh") return plain(401, { error: "invalid-refresh-token" });
    if (u === AUTH_ORIGIN + "/session/exchange") return plain(200, { access_token: "should-not-be-used", expires_in: 900, uid: "u1" });
    return plain(401, { error: "no-token" });
  };
  let fbCalls2 = 0;
  configureDataApi({ fetch: fetchV2Fail, now: () => NOW });
  authClient.configureAuthClient({ fetch: fetchV2Fail, now: () => NOW });
  setFirebaseTokenProvider(async () => { fbCalls2++; return { token: "firebase-id-token", uid: "u1" }; });
  eq(await getAccessToken(), { token: "firebase-id-token", source: "firebase" }, "V2: 新 Auth のセッションが無ければ Firebase の ID トークンを使う（併用）");
  eq(fbCalls2, 1, "V2: Firebase のトークンの取り出し口を 1 回呼ぶ");
  check(!calls2.some((c) => c.url === AUTH_ORIGIN + "/session/exchange"), "V2: フォールバックでも exchange を呼ばない");
  check(!JSON.stringify(calls2).includes("should-not-be-used"), "V2: exchange の応答は使わない");
  let err10 = null;
  try { await dataRequest("/me/account", { auth: true }); } catch (x) { err10 = x; }
  eq(err10 && err10.status, 401, "V2: data が 401 を返したら 401 のエラー");
  check(calls2.some((c) => c.url === DATA_ORIGIN + "/me/account" && c.headers.Authorization === "Bearer firebase-id-token"), "V2: 従来セッションの dataRequest は Firebase の ID トークンを Bearer に付ける");
  check(calls2.every((c) => c.url !== AUTH_ORIGIN + "/session/exchange"), "V2: exchange は一度も呼ばない");

  // 10-2b. 新 Auth のセッションも Firebase の従来セッションも無ければ、空のトークン（未ログイン・exchange は呼ばない）
  resetDataApiState();
  authClient.resetAuthClientState();
  authClient.setAuthClientV2ForTests(true);
  const calls2b = [];
  const fetchV2None = async (url, init = {}) => {
    const u = String(url);
    calls2b.push({ url: u, headers: init.headers || {} });
    if (u === AUTH_ORIGIN + "/session/refresh") return plain(401, { error: "invalid-refresh-token" });
    if (u === AUTH_ORIGIN + "/session/exchange") return plain(200, { access_token: "should-not-be-used", expires_in: 900, uid: "u1" });
    return plain(401, { error: "no-token" });
  };
  configureDataApi({ fetch: fetchV2None, now: () => NOW });
  authClient.configureAuthClient({ fetch: fetchV2None, now: () => NOW });
  setFirebaseTokenProvider(async () => "");
  eq(await getAccessToken(), { token: "", source: "" }, "V2: どちらのセッションも無ければ空のトークン");
  let err10b = null;
  try { await dataRequest("/me/account", { auth: true }); } catch (x) { err10b = x; }
  eq([err10b && err10b.status, err10b && err10b.code], [401, "sk/data-no-token"], "V2: 未ログインの dataRequest は 401");
  check(calls2b.every((c) => !c.headers.Authorization), "V2: 未ログインの dataRequest に Authorization を付けない");
  check(!calls2b.some((c) => c.url === AUTH_ORIGIN + "/session/exchange"), "V2: exchange を呼ばない")

  // 10-3. 401 → auth-client の refresh で取り直して 1 回だけやり直す
  resetDataApiState();
  authClient.resetAuthClientState();
  authClient.setAuthClientV2ForTests(true);
  let dataHits = 0;
  const calls3 = [];
  const fetchV2Retry = async (url, init = {}) => {
    const u = String(url);
    calls3.push({ url: u, headers: init.headers || {} });
    if (u === AUTH_ORIGIN + "/session/refresh") {
      const n = calls3.filter((c) => c.url === u).length;
      return plain(200, { access_token: n === 1 ? "v2-old" : "v2-new", expires_in: 900, uid: "u1" });
    }
    if (u === DATA_ORIGIN + "/me/entitlements") {
      dataHits++;
      if (dataHits === 1) return plain(401, { error: "invalid-token" });
      eq(init.headers.Authorization, "Bearer v2-new", "V2: 更新したトークンでやり直す");
      return plain(200, { entitlement: null });
    }
    return plain(404, { error: "not-found" });
  };
  configureDataApi({ fetch: fetchV2Retry, now: () => NOW });
  authClient.configureAuthClient({ fetch: fetchV2Retry, now: () => NOW });
  setFirebaseTokenProvider(async () => ({ token: "firebase-id-token", uid: "u1" }));
  const r10b = await dataRequest("/me/entitlements", { auth: true });
  eq([r10b.entitlement, dataHits], [null, 2], "V2: 401 → refresh → やり直しで成功");
  eq(calls3.filter((c) => c.url === AUTH_ORIGIN + "/session/exchange").length, 0, "V2: やり直しでも exchange は呼ばない");
  eq(calls3.filter((c) => c.url === AUTH_ORIGIN + "/session/refresh").length, 2, "V2: refresh は 2 回（初回と 401 のあと）");

  // 10-4. authLogout は auth-client の logout() だけ（V2）
  resetDataApiState();
  authClient.resetAuthClientState();
  authClient.setAuthClientV2ForTests(true);
  const calls4 = [];
  const fetchV2Logout = async (url, init = {}) => {
    const u = String(url);
    calls4.push({ url: u, method: init.method || "GET", credentials: init.credentials, headers: init.headers || {} });
    if (u === AUTH_ORIGIN + "/auth/password/login") return plain(200, { token_type: "Bearer", access_token: "v2-login", expires_in: 900, uid: "u1", login_provider: "hub_id" });
    if (u === AUTH_ORIGIN + "/session/logout") return plain(200, { ok: true });
    return plain(404, { error: "not-found" });
  };
  configureDataApi({ fetch: fetchV2Logout, now: () => NOW });
  authClient.configureAuthClient({ fetch: fetchV2Logout, now: () => NOW });
  await authClient.signInWithPassword("a@example.jp", "password-1");
  eq(await authLogout(), true, "V2: authLogout 成功");
  eq(calls4.filter((c) => c.url === AUTH_ORIGIN + "/session/logout").length, 1, "V2: /session/logout は 1 回だけ（auth-client の logout を通る）");
  eq(calls4.find((c) => c.url === AUTH_ORIGIN + "/session/logout").credentials, "include", "V2: logout は Cookie を送る");
  eq(authClient.currentSession(), null, "V2: auth-client のセッションも消える");
  eq(calls4.filter((c) => c.url === AUTH_ORIGIN + "/session/exchange").length, 0, "V2: logout でも exchange は呼ばない");

  // 後始末: フラグを既定（定数の値・ON）に戻す
  authClient.resetAuthClientState();
  resetDataApiState();
  eq(authClient.isAuthClientV2(), true, "後始末: フラグは既定（ON）に戻った");
}

resetDataApiState();
console.log(`data-api tests: ALL PASSED (${passed} checks)`);
