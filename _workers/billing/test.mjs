// node _workers/billing/test.mjs
//   鍵を作り、Firebase（lookup）・Stripe・data.sk-hub.jp 内部 API への問い合わせを差し替えて、決済の Worker の振る舞いを確かめる（外には出ない）
import crypto from "node:crypto";
import assert from "node:assert/strict";
import worker, { verifySignature } from "./src/worker.js";
import { signJwt as signAuthJwt, publicJwksList as authPublicJwksList } from "../auth/src/jwt.js";

// ---------- 鍵（サービスアカウントの JSON をそのまま入れた場合も読めること） ----------
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs8", format: "pem" });
const sa = { type: "service_account", project_id: "proj", client_email: "billing@proj.iam.gserviceaccount.com", private_key: pem };
const env = {
  FIREBASE_API_KEY: "test-key",
  FIREBASE_PROJECT: "proj",
  FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(sa),
  STRIPE_SECRET_KEY: "sk_test_x",
  STRIPE_WEBHOOK_SECRET: "whsec_test",
  STRIPE_PRICE_PLUS_MONTH: "price_plus_m",
  STRIPE_PRICE_PLUS_YEAR: "price_plus_y",
  STRIPE_PRICE_TEACHER_MONTH: "price_teacher_m",
  STRIPE_PRICE_TEACHER_YEAR: "price_teacher_y",
  STRIPE_PRICE_PLUS_MONTH_KRW: "price_plus_m_krw",
  STRIPE_PRICE_PLUS_YEAR_KRW: "price_plus_y_krw",
  SITE_ORIGIN: "https://sk-hub.jp",
  TRIAL_DAYS: "14",
  INTERNAL_KEY: "test-internal-key"
};

// dual verify（Step 2）: 新 Auth（auth.sk-hub.jp）の ES256 トークンを模す署名鍵
const authEcJwk = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
const authSigningJwk = { ...authEcJwk, kid: "auth-kid-1", alg: "ES256", use: "sig" };
const AUTH_JWKS_URL = "https://jwks.test/auth";
const authEnv = { ...env, AUTH_SIGNING_JWK: JSON.stringify(authSigningJwk), AUTH_JWKS_URL };
const nowAuthSec = Math.floor(Date.now() / 1000);
const authPayload = (over = {}) => ({
  iss: "https://auth.sk-hub.jp", aud: "sk-hub", sub: "dev", iat: nowAuthSec, exp: nowAuthSec + 900, auth_time: nowAuthSec,
  token_use: "access", sid: "sid-1", email: "dev@example.com", email_verified: true, login_provider: "google",
  sso: true, google: true, ...over
});
const authTok = (over = {}) => signAuthJwt(authEnv, authPayload(over));

// ---------- 差し替える外の世界 ----------
const developers = new Set(["dev"]);       // config_developers の uids
const accounts = new Map();                // uid -> { region }
const subscriptionsMap = new Map();        // subscriptionId -> subscriptionView 形
const entitlements = new Map();            // uid -> { plans, flags }
const billingEvents = new Map();           // eventId -> event 形
let billingConfig = { publicOpen: false, updatedAt: null, updatedBy: "" };
const calls = [];                          // 外への問い合わせ（検証用）
let stripeSub = null;                      // GET /v1/subscriptions/{id} が返すもの
let firestoreCalls = 0;
let oauthCallsCount = 0;
let internalKeyOk = true;
let internalKeySeen = 0;
const seed = () => {
  developers.clear(); developers.add("dev");
  accounts.clear();
  accounts.set("uid-1", { region: "jp" });
  accounts.set("kr1", { region: "kr" });
  billingConfig = { publicOpen: false, updatedAt: null, updatedBy: "" };
};
seed();

const subView = (over = {}) => ({
  id: "sub_old", ownerType: "user", ownerId: "uid-1", plan: "plus", interval: "month", currency: "jpy",
  status: "active", currentPeriodEnd: null, cancelAtPeriodEnd: false,
  stripeCustomerId: "cus_old", stripeSubscriptionId: "sub_old", updatedAt: Date.now(), updatedBy: "billing",
  ...over
});
const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  const method = (init.method || "GET").toUpperCase();
  calls.push({ url: u, method, body: init.body || "", headers: init.headers || {} });
  if (u.startsWith("https://firestore.googleapis.com/")) { firestoreCalls++; throw new Error("firestore should not be called"); }
  if (u === "https://oauth2.googleapis.com/token") { oauthCallsCount++; return jsonRes({ access_token: "at", expires_in: 3600 }); }
  if (u === AUTH_JWKS_URL) return new Response(JSON.stringify({ keys: await authPublicJwksList(authEnv) }), { headers: { "Cache-Control": "public, max-age=300" } });
  if (u.startsWith("https://identitytoolkit.googleapis.com/v1/accounts:lookup")) {
    const { idToken } = JSON.parse(init.body);
    const prov = [{ providerId: "google.com" }];
    if (idToken === "good") return jsonRes({ users: [{ localId: "uid-1", email: "u1@example.com", providerUserInfo: prov }] });
    if (idToken === "kr1") return jsonRes({ users: [{ localId: "kr1", email: "kr1@example.com", providerUserInfo: prov }] });
    if (idToken === "dev") return jsonRes({ users: [{ localId: "dev", email: "dev@example.com", providerUserInfo: prov }] });
    if (idToken === "off") return jsonRes({ users: [{ localId: "uid-2", disabled: true, providerUserInfo: prov }] });
    return jsonRes({ error: { message: "INVALID_ID_TOKEN" } }, 400);
  }
  if (u.startsWith("https://data.sk-hub.jp/internal/")) {
    internalKeySeen++;
    const key = init.headers && typeof init.headers.get === "function" ? init.headers.get("X-Internal-Key") : (init.headers && init.headers["X-Internal-Key"]);
    if (key !== "test-internal-key") { internalKeyOk = false; return jsonRes({ error: "forbidden" }, 403); }
    const parsed = new URL(u);
    const path = parsed.pathname;
    let m;
    if (path === "/internal/authz/developer") {
      const uid = parsed.searchParams.get("uid") || "";
      const lp = parsed.searchParams.get("login_provider") || "";
      const adminProviders = ["google","github","microsoft","line","kakao","passkey","sso"];
      return jsonRes({ uid, isDeveloper: adminProviders.includes(lp) && developers.has(uid) });
    }
    if (path === "/internal/config/billing") return jsonRes({ ...billingConfig });
    if (path === "/internal/subscriptions" && method === "GET") {
      const ownerId = parsed.searchParams.get("ownerId") || "";
      const list = [...subscriptionsMap.values()].filter((x) => !ownerId || x.ownerId === ownerId)
        .sort((a,b) => (b.updatedAt||0)-(a.updatedAt||0)).slice(0, 500);
      return jsonRes({ subscriptions: list });
    }
    if ((m = /^\/internal\/subscriptions\/([^/]+)$/.exec(path))) {
      const id = decodeURIComponent(m[1]);
      if (method === "GET") return jsonRes({ subscriptionId: id, subscription: subscriptionsMap.get(id) || null });
      if (method === "PUT") {
        const b = JSON.parse(init.body || "{}");
        const cur = subscriptionsMap.get(id) || {};
        const view = { id, ownerType: b.ownerType ?? cur.ownerType ?? "user", ownerId: b.ownerId ?? cur.ownerId ?? "", plan: b.plan ?? cur.plan ?? "plus", interval: b.interval ?? cur.interval ?? "month", currency: b.currency ?? cur.currency ?? "jpy", status: b.status ?? cur.status ?? "active", currentPeriodEnd: b.currentPeriodEnd ?? cur.currentPeriodEnd ?? null, cancelAtPeriodEnd: !!b.cancelAtPeriodEnd, stripeCustomerId: b.stripeCustomerId ?? cur.stripeCustomerId ?? "", stripeSubscriptionId: b.stripeSubscriptionId ?? cur.stripeSubscriptionId ?? "", updatedAt: Date.now(), updatedBy: b.updatedBy ?? cur.updatedBy ?? "" };
        subscriptionsMap.set(id, view);
        return jsonRes({ subscription: view, created: !cur.id }, cur.id ? 200 : 201);
      }
      if (method === "PATCH") {
        const cur = subscriptionsMap.get(id);
        if (!cur) return jsonRes({ error: "not-found" }, 404);
        const b = JSON.parse(init.body || "{}");
        Object.assign(cur, b, { updatedAt: Date.now() });
        return jsonRes({ subscription: cur });
      }
    }
    if ((m = /^\/internal\/accounts\/([^/]+)$/.exec(path))) {
      const uid = decodeURIComponent(m[1]);
      const acct = accounts.get(uid);
      return jsonRes({ uid, account: acct ? { uid, region: acct.region || "" } : null });
    }
    if ((m = /^\/internal\/entitlements\/([^/]+)$/.exec(path))) {
      const uid = decodeURIComponent(m[1]);
      if (method === "GET") {
        const e = entitlements.get(uid);
        return jsonRes({ uid, entitlement: e ? { uid, plans: e.plans || {}, flags: e.flags ?? null, updatedAt: e.updatedAt || null } : null });
      }
      if (method === "PUT") {
        const b = JSON.parse(init.body || "{}");
        const view = { plans: b.plans || {}, flags: ("flags" in b ? b.flags : null), updatedAt: Date.now() };
        entitlements.set(uid, view);
        return jsonRes({ uid, entitlement: { uid, ...view } }, 200);
      }
    }
    if ((m = /^\/internal\/billing-events\/([^/]+)$/.exec(path))) {
      const id = decodeURIComponent(m[1]);
      if (method === "GET") return jsonRes({ eventId: id, event: billingEvents.get(id) || null });
      if (method === "PUT") {
        if (billingEvents.has(id)) return jsonRes({ created: false, event: billingEvents.get(id) }, 200);
        const b = JSON.parse(init.body || "{}");
        const ev = { type: b.type || "", livemode: !!b.livemode, receivedAt: b.receivedAt || Date.now(), uid: b.uid || "", subscriptionId: b.subscriptionId || "" };
        billingEvents.set(id, ev);
        return jsonRes({ created: true, event: ev }, 201);
      }
    }
    throw new Error("unexpected data path " + method + " " + path);
  }
  if (u === "https://api.stripe.com/v1/checkout/sessions" && method === "POST") {
    return new Response(JSON.stringify({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" }));
  }
  if (u === "https://api.stripe.com/v1/billing_portal/sessions" && method === "POST") {
    return new Response(JSON.stringify({ id: "bps_1", url: "https://billing.stripe.com/p/session/bps_1" }));
  }
  if (u.startsWith("https://api.stripe.com/v1/subscriptions/") && method === "GET") {
    if (!stripeSub) return new Response(JSON.stringify({ error: { type: "invalid_request_error", message: "no sub" } }), { status: 404 });
    return new Response(JSON.stringify(stripeSub));
  }
  throw new Error("unexpected fetch " + method + " " + u);
};

const emptyStore = () => { subscriptionsMap.clear(); entitlements.clear(); billingEvents.clear(); seed(); };
const openBilling = () => { billingConfig = { publicOpen: true, updatedAt: Date.now(), updatedBy: "test" }; };
const call = (path, init = {}) => worker.fetch(new Request("https://billing.sk-hub.jp" + path, init), env);
const post = (path, { token, origin = "https://sk-hub.jp", body } = {}) => call(path, {
  method: "POST",
  headers: { ...(origin ? { Origin: origin } : {}), ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body)
});
const get = (path, { token, origin = "https://sk-hub.jp" } = {}) => call(path, {
  method: "GET", headers: { ...(origin ? { Origin: origin } : {}), ...(token ? { Authorization: "Bearer " + token } : {}) }
});
const sign = (secret, ts, body) => `t=${ts},v1=${crypto.createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex")}`;
const nowSec = () => Math.floor(Date.now() / 1000);
const hook = async (event, { secret = env.STRIPE_WEBHOOK_SECRET, ts = nowSec(), signature } = {}) => {
  const body = typeof event === "string" ? event : JSON.stringify(event);
  return call("/billing/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Stripe-Signature": signature === undefined ? sign(secret, ts, body) : signature },
    body
  });
};
const stripeCalls = (path) => calls.filter((c) => c.url === `https://api.stripe.com/v1${path}`);
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass += 1; console.log("ok   " + name); } catch (e) { fail += 1; console.log("FAIL " + name + " … " + (e.message || e)); } };

// ---------- 署名の検証 ----------
await t("署名: 正しいものは通る（複数の v1 でもよい）", async () => {
  const ts = nowSec(), body = '{"id":"evt"}';
  assert.equal(await verifySignature(body, `t=${ts},v1=deadbeef,v1=${sign("s", ts, body).split("v1=")[1]}`, "s"), true);
});
await t("署名: 本文が変わっていたら通らない", async () => {
  const ts = nowSec(), body = '{"id":"evt"}';
  assert.equal(await verifySignature('{"id":"evt2"}', sign("s", ts, body), "s"), false);
});
await t("署名: 鍵が違えば通らない", async () => {
  const ts = nowSec(), body = "{}";
  assert.equal(await verifySignature(body, sign("other", ts, body), "s"), false);
});
await t("署名: 古すぎる時刻・未来すぎる時刻は通らない", async () => {
  const body = "{}", old = nowSec() - 400;
  assert.equal(await verifySignature(body, sign("s", old, body), "s"), false);
  assert.equal(await verifySignature(body, sign("s", nowSec() + 400, body), "s"), false);
});
await t("署名: 形が違う・空は通らない", async () => {
  assert.equal(await verifySignature("{}", "v1=abc", "s"), false);
  assert.equal(await verifySignature("{}", "t=abc,v1=abc", "s"), false);
  assert.equal(await verifySignature("{}", "", "s"), false);
  assert.equal(await verifySignature("", "t=1,v1=ab", "s"), false);
});

// ---------- /billing/status ----------
await t("status: 公開前・未ログイン → 購入できない", async () => {
  const r = await get("/billing/status");
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.publicOpen, false);
  assert.equal(b.developer, false);
  assert.equal(b.canPurchase, false);
  assert.equal(b.testMode, false);
  assert.equal(b.catalog.length, 4);
  assert.equal(b.catalog.find((x) => x.plan === "plus" && x.interval === "month").available, true);
});
await t("status: 公開前でも開発者はテストできる（テストモードの表示）", async () => {
  const b = await (await get("/billing/status", { token: "dev" })).json();
  assert.equal(b.developer, true);
  assert.equal(b.canPurchase, true);
  assert.equal(b.testMode, true);
});
await t("status: 公開したらだれでも購入できる", async () => {
  openBilling();
  const b = await (await get("/billing/status", { token: "good" })).json();
  assert.equal(b.publicOpen, true);
  assert.equal(b.canPurchase, true);
  assert.equal(b.testMode, false);
  emptyStore();
});
await t("status: 許可していない Origin は 403（CORS のヘッダーも付けない）", async () => {
  const r = await get("/billing/status", { origin: "https://evil.example" });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get("access-control-allow-origin"), null);
  assert.equal((await r.json()).error, "origin");
});
await t("status: POST は 405・プリフライトは 204", async () => {
  assert.equal((await post("/billing/status", { origin: "https://sk-hub.jp" })).status, 405);
  const r = await call("/billing/checkout", { method: "OPTIONS", headers: { Origin: "https://sk-hub.jp" } });
  assert.equal(r.status, 204);
  assert.match(r.headers.get("access-control-allow-headers"), /Authorization/);
});

// ---------- /billing/checkout ----------
await t("checkout: トークンなしは 401", async () => {
  const r = await post("/billing/checkout", { body: { plan: "plus", interval: "month" } });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, "no-token");
});
await t("checkout: 使えないトークンは 401・無効化は 403", async () => {
  assert.equal((await post("/billing/checkout", { token: "bad" })).status, 401);
  const r = await post("/billing/checkout", { token: "off" });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, "disabled");
});
await t("checkout: 公開前の一般ユーザーは 403 not-open（Stripe を呼ばない）", async () => {
  calls.length = 0;
  const r = await post("/billing/checkout", { token: "good", body: { plan: "plus", interval: "month" } });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, "not-open");
  assert.equal(stripeCalls("/checkout/sessions").length, 0);
});
await t("checkout: 公開前でも開発者は Checkout を作れる（パラメータも正しい）", async () => {
  calls.length = 0;
  subscriptionsMap.clear();
  const r = await post("/billing/checkout", { token: "dev", body: { plan: "plus", interval: "month" } });
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.url, "https://checkout.stripe.com/c/pay/cs_test_1");
  const c = stripeCalls("/checkout/sessions")[0];
  const p = new URLSearchParams(c.body);
  assert.equal(p.get("mode"), "subscription");
  assert.equal(p.get("client_reference_id"), "dev");
  assert.equal(p.get("line_items[0][price]"), "price_plus_m");
  assert.equal(p.get("line_items[0][quantity]"), "1");
  assert.equal(p.get("metadata[uid]"), "dev");
  assert.equal(p.get("metadata[plan]"), "plus");
  assert.equal(p.get("metadata[interval]"), "month");
  assert.equal(p.get("subscription_data[metadata][uid]"), "dev");  // 更新・解約の Webhook で uid が分かるように
  assert.equal(p.get("subscription_data[trial_period_days]"), "14"); // 初回だけ無料お試し
  assert.equal(p.get("customer_email"), "dev@example.com");
  assert.match(p.get("success_url"), /^https:\/\/sk-hub\.jp\/account\/\?billing=done#plan$/);
});
await t("checkout: 前の契約があれば同じ顧客を使い、無料お試しは付けない", async () => {
  calls.length = 0;
  subscriptionsMap.set("sub_old", subView());
  openBilling();
  const r = await post("/billing/checkout", { token: "good", body: { plan: "plus", interval: "year" } });
  assert.equal(r.status, 200);
  const p = new URLSearchParams(stripeCalls("/checkout/sessions")[0].body);
  assert.equal(p.get("customer"), "cus_old");
  assert.equal(p.get("customer_email"), null);
  assert.equal(p.get("subscription_data[trial_period_days]"), null);
  assert.equal(p.get("line_items[0][price]"), "price_plus_y");
});
await t("checkout: プラン・期間が違えば 400", async () => {
  const r = await post("/billing/checkout", { token: "dev", body: { plan: "gold", interval: "month" } });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, "plan");
  assert.equal((await post("/billing/checkout", { token: "dev", body: { plan: "plus", interval: "week" } })).status, 400);
});
await t("checkout: Price ID がまだ入っていなければ 503", async () => {
  const bare = { ...env, STRIPE_PRICE_TEACHER_YEAR: "" };
  const r = await worker.fetch(new Request("https://billing.sk-hub.jp/billing/checkout", {
    method: "POST", headers: { Origin: "https://sk-hub.jp", Authorization: "Bearer dev", "Content-Type": "application/json" },
    body: JSON.stringify({ plan: "teacher", interval: "year" })
  }), bare);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error, "price-not-configured");
  emptyStore();
});

// ---------- 地域と通貨（日本は円・韓国はウォン） ----------
await t("status: 地域で通貨が変わる（jp は円・kr はウォン）", async () => {
  openBilling();
  const jp = await (await get("/billing/status", { token: "good" })).json();
  assert.equal(jp.region, "jp");
  assert.equal(jp.currency, "jpy");
  assert.equal(jp.catalog.find((x) => x.plan === "plus" && x.interval === "month").amount, 480);
  const kr = await (await get("/billing/status", { token: "kr1" })).json();
  assert.equal(kr.region, "kr");
  assert.equal(kr.currency, "krw");
  const plusMonth = kr.catalog.find((x) => x.plan === "plus" && x.interval === "month");
  assert.equal(plusMonth.currency, "krw");
  assert.equal(plusMonth.amount, 4900);
  assert.equal(plusMonth.currencies.krw.available, true);
  // 先生のウォン価格はまだない → 円のまま
  const teacher = kr.catalog.find((x) => x.plan === "teacher" && x.interval === "month");
  assert.equal(teacher.currency, "jpy");
  assert.equal(teacher.amount, 980);
});
await t("checkout: 韓国の人はウォンの Price になる（metadata にも通貨）", async () => {
  calls.length = 0;
  subscriptionsMap.clear();
  const r = await post("/billing/checkout", { token: "kr1", body: { plan: "plus", interval: "month" } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).currency, "krw");
  const p = new URLSearchParams(stripeCalls("/checkout/sessions")[0].body);
  assert.equal(p.get("line_items[0][price]"), "price_plus_m_krw");
  assert.equal(p.get("metadata[currency]"), "krw");
  assert.equal(p.get("subscription_data[metadata][currency]"), "krw");
});
await t("checkout: ウォンの Price が未設定なら円に戻す（フォールバック）", async () => {
  calls.length = 0;
  const bare = { ...env, STRIPE_PRICE_PLUS_MONTH_KRW: "" };
  const r = await worker.fetch(new Request("https://billing.sk-hub.jp/billing/checkout", {
    method: "POST", headers: { Origin: "https://sk-hub.jp", Authorization: "Bearer kr1", "Content-Type": "application/json" },
    body: JSON.stringify({ plan: "plus", interval: "month" })
  }), bare);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).currency, "jpy");
  // bare の env は oauth のキャッシュを共有するので、Stripe の呼び出しだけ見る
  const call = calls.find((c) => c.url === "https://api.stripe.com/v1/checkout/sessions");
  assert.equal(new URLSearchParams(call.body).get("line_items[0][price]"), "price_plus_m");
});
await t("checkout: 自分の地域の通貨以外は選べない（安い通貨で払えない）", async () => {
  const asked = await post("/billing/checkout", { token: "good", body: { plan: "plus", interval: "month", currency: "krw" } });
  assert.equal(asked.status, 400);
  assert.equal((await asked.json()).error, "currency");
  const asked2 = await post("/billing/checkout", { token: "kr1", body: { plan: "plus", interval: "month", currency: "jpy" } });
  assert.equal(asked2.status, 400);
  const asked3 = await post("/billing/checkout", { token: "kr1", body: { plan: "plus", interval: "month", currency: "usd" } });
  assert.equal(asked3.status, 400);
  // 自分の地域と同じ通貨を明示するのはよい
  const same = await post("/billing/checkout", { token: "kr1", body: { plan: "plus", interval: "month", currency: "krw" } });
  assert.equal(same.status, 200);
  emptyStore();
});
await t("checkout: Stripe の秘密鍵がなければ 503", async () => {
  const bare = { ...env, STRIPE_SECRET_KEY: "" };
  const r = await worker.fetch(new Request("https://billing.sk-hub.jp/billing/checkout", {
    method: "POST", headers: { Origin: "https://sk-hub.jp", Authorization: "Bearer dev", "Content-Type": "application/json" },
    body: JSON.stringify({ plan: "plus", interval: "month" })
  }), bare);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error, "stripe-not-configured");
});

// ---------- /billing/portal ----------
await t("portal: 契約（Stripe の顧客）がなければ 404", async () => {
  subscriptionsMap.clear();
  const r = await post("/billing/portal", { token: "good" });
  assert.equal(r.status, 404);
  assert.equal((await r.json()).error, "no-customer");
});
await t("portal: 顧客があれば Customer Portal の URL を返す", async () => {
  calls.length = 0;
  subscriptionsMap.set("sub_old", subView());
  const r = await post("/billing/portal", { token: "good" });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).url, "https://billing.stripe.com/p/session/bps_1");
  const p = new URLSearchParams(stripeCalls("/billing_portal/sessions")[0].body);
  assert.equal(p.get("customer"), "cus_old");
  assert.equal(p.get("return_url"), "https://sk-hub.jp/account/#plan");
});

// ---------- /billing/webhook ----------
await t("webhook: 署名が違えば 400（何も書かない）", async () => {
  emptyStore();
  const event = { id: "evt_bad", type: "checkout.session.completed", data: { object: {} } };
  const r = await hook(event, { secret: "other" });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, "signature");
  assert.equal(billingEvents.has("evt_bad"), false);
});
await t("webhook: 古い署名（リプレイ）も 400", async () => {
  const event = { id: "evt_old", type: "checkout.session.completed", data: { object: {} } };
  const r = await hook(event, { ts: nowSec() - 400 });
  assert.equal(r.status, 400);
});
await t("webhook: checkout の完了で契約と権利を作る", async () => {
  const end = nowSec() + 14 * 86400;
  stripeSub = { id: "sub_new", status: "trialing", current_period_end: end, cancel_at_period_end: false, customer: "cus_1", metadata: { uid: "uid-1", plan: "plus", interval: "month" } };
  const event = {
    id: "evt_checkout", type: "checkout.session.completed", livemode: false,
    data: { object: { id: "cs_1", mode: "subscription", client_reference_id: "uid-1", customer: "cus_1", subscription: "sub_new", metadata: { uid: "uid-1", plan: "plus", interval: "month" } } }
  };
  const r = await hook(event);
  assert.equal(r.status, 200);
  // 契約（支払いの単位）
  const sub = subscriptionsMap.get("sub_new");
  assert.equal(sub.ownerId, "uid-1");
  assert.equal(sub.plan, "plus");
  assert.equal(sub.interval, "month");
  assert.equal(sub.status, "trialing");
  assert.equal(sub.stripeCustomerId, "cus_1");
  assert.equal(sub.cancelAtPeriodEnd, false);
  assert.equal(sub.currentPeriodEnd, end * 1000);
  // 権利（アプリはここだけ読む）
  const ent = entitlements.get("uid-1");
  const plus = ent.plans.plus;
  assert.equal(plus.source, "subscription");
  assert.equal(plus.canceled, false);
  assert.equal(plus.until, end * 1000);
  // 処理済みの記録
  const ev = billingEvents.get("evt_checkout");
  assert.equal(ev.type, "checkout.session.completed");
  assert.equal(ev.uid, "uid-1");
  assert.equal(ev.subscriptionId, "sub_new");
});
await t("webhook: 同じイベントが 2 回届いても、何もしない（冪等）", async () => {
  calls.length = 0;
  const event = { id: "evt_checkout", type: "checkout.session.completed", data: { object: { id: "cs_1" } } };
  const r = await hook(event);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).duplicate, true);
  assert.equal(stripeCalls("/subscriptions/sub_new").length, 0);
});
await t("webhook: 解約（deleted）で権利を外す（期限はそのまま・データは消さない）", async () => {
  const end = nowSec() - 600;
  const event = {
    id: "evt_deleted", type: "customer.subscription.deleted",
    data: { object: { id: "sub_new", status: "canceled", current_period_end: end, cancel_at_period_end: false, customer: "cus_1", metadata: { uid: "uid-1", plan: "plus", interval: "month" } } }
  };
  assert.equal((await hook(event)).status, 200);
  const ent = entitlements.get("uid-1");
  const plus = ent.plans.plus;
  assert.equal(plus.canceled, true);
  assert.equal(plus.until, end * 1000);
  assert.equal(subscriptionsMap.get("sub_new").status, "canceled");
});
await t("webhook: 更新（updated）は期間末の解約予約を権利に反映する", async () => {
  const end = nowSec() + 30 * 86400;
  const event = {
    id: "evt_updated", type: "customer.subscription.updated",
    data: { object: { id: "sub_new", status: "active", current_period_end: end, cancel_at_period_end: true, customer: "cus_1", metadata: { uid: "uid-1", plan: "plus", interval: "month" } } }
  };
  assert.equal((await hook(event)).status, 200);
  const plus = entitlements.get("uid-1").plans.plus;
  assert.equal(plus.canceled, true);
  assert.equal(plus.until, end * 1000);
});
await t("webhook: 権利に、ほかのプランや旗があっても消さない", async () => {
  const keepUntil = (nowSec() + 10 * 86400) * 1000;
  entitlements.set("uid-1", {
    plans: { teacher: { until: keepUntil, source: "manual", canceled: false } },
    flags: ["mcp"],
    updatedAt: Date.now()
  });
  const end = nowSec() + 20 * 86400;
  const event = {
    id: "evt_keep", type: "customer.subscription.updated",
    data: { object: { id: "sub_new", status: "active", current_period_end: end, cancel_at_period_end: false, customer: "cus_1", metadata: { uid: "uid-1", plan: "plus", interval: "month" } } }
  };
  assert.equal((await hook(event)).status, 200);
  const ent = entitlements.get("uid-1");
  assert.equal(ent.plans.teacher.source, "manual");
  assert.equal(ent.plans.teacher.until, keepUntil);
  assert.deepEqual(ent.flags, ["mcp"]);
  assert.equal(ent.plans.plus.source, "subscription");
  assert.equal(ent.plans.plus.until, end * 1000);
});
await t("webhook: 支払いの失敗は past_due だけ（権利は消さない）", async () => {
  const before = JSON.parse(JSON.stringify(entitlements.get("uid-1")));
  const event = { id: "evt_failed", type: "invoice.payment_failed", data: { object: { id: "in_1", subscription: "sub_new", customer: "cus_1" } } };
  assert.equal((await hook(event)).status, 200);
  assert.equal(subscriptionsMap.get("sub_new").status, "past_due");
  assert.deepEqual(entitlements.get("uid-1"), before); // 権利は変えない
});
await t("webhook: 知らない種類も処理済みとして残す（200）", async () => {
  const event = { id: "evt_other", type: "customer.created", data: { object: { id: "cus_9" } } };
  const r = await hook(event);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).ignored, undefined); // 応答は { ok, type }
  assert.equal(billingEvents.get("evt_other").type, "customer.created");
});
await t("webhook: subscription のモードでない完了は無視する", async () => {
  const event = { id: "evt_onetime", type: "checkout.session.completed", data: { object: { id: "cs_9", mode: "payment" } } };
  const r = await hook(event);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).ignored, "checkout.session.completed");
  assert.equal(entitlements.has("undefined"), false);
});
await t("webhook: 本文が壊れていたら 400", async () => {
  const r = await hook("not json", {});
  assert.equal(r.status, 400);
});
await t("webhook: GET は 405", async () => {
  const r = await worker.fetch(new Request("https://billing.sk-hub.jp/billing/webhook"), env);
  assert.equal(r.status, 405);
});

// ---------- そのほか ----------
await t("health・知らない道・回数制限", async () => {
  assert.equal((await worker.fetch(new Request("https://billing.sk-hub.jp/health"), env)).status, 200);
  assert.equal((await get("/nope")).status, 404);
  const limited = { ...env, RATE_LIMIT: { limit: async () => ({ success: false }) } };
  const r = await worker.fetch(new Request("https://billing.sk-hub.jp/billing/status", { headers: { Origin: "https://sk-hub.jp" } }), limited);
  assert.equal(r.status, 429);
});
await t("Phase 5-A: Firestore / oauth2 token を呼ばず、data.sk-hub.jp の内部 API（X-Internal-Key 付き）だけを使う", async () => {
  assert.equal(firestoreCalls, 0);
  assert.equal(oauthCallsCount, 0);
  assert.ok(internalKeySeen > 0);
  assert.equal(internalKeyOk, true);
});

// ---------- dual verify（Step 2）: 新 Auth の ES256 トークンも受け付ける ----------
const callAuth = (path, init = {}) => worker.fetch(new Request("https://billing.sk-hub.jp" + path, init), authEnv);
await t("dual verify: status は新 Auth の ES256 トークンでも開発者を判定する（accounts:lookup を呼ばない）", async () => {
  calls.length = 0;
  const r = await callAuth("/billing/status", { headers: { Origin: "https://sk-hub.jp", Authorization: "Bearer " + await authTok() } });
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.developer, true);
  assert.equal(b.canPurchase, true);
  assert.equal(calls.filter((c) => c.url.includes("accounts:lookup")).length, 0);
});
await t("dual verify: 不正な ES256 トークン（改ざん・期限切れ・別鍵・aud 違い・refresh 用）は無視・または 401", async () => {
  const good = await authTok();
  const [h, b, sat] = good.split(".");
  const tampered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(b, "base64url").toString()), sub: "uid-1" })).toString("base64url");
  const otherKeyEnv = { ...authEnv, AUTH_SIGNING_JWK: JSON.stringify({ ...crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" }), kid: "auth-kid-1", alg: "ES256", use: "sig" }) };
  const bads = [
    `${h}.${tampered}.${sat}`,
    await authTok({ iat: nowAuthSec - 3600, exp: nowAuthSec - 1 }),
    await signAuthJwt(otherKeyEnv, authPayload()),
    await authTok({ aud: "other" }),
    await authTok({ token_use: "refresh" }),
    `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT", kid: "auth-kid-1" })).toString("base64url")}.${b}.`
  ];
  for (const bad of bads) {
    // status はトークンがだめなら未ログイン扱い（developer は false）
    const s = await callAuth("/billing/status", { headers: { Origin: "https://sk-hub.jp", Authorization: "Bearer " + bad } });
    assert.equal(s.status, 200);
    assert.equal((await s.json()).developer, false);
    // 認証が要る API は 401 invalid-token
    const p = await callAuth("/billing/portal", { method: "POST", headers: { Origin: "https://sk-hub.jp", Authorization: "Bearer " + bad } });
    assert.equal(p.status, 401);
    assert.equal((await p.json()).error, "invalid-token");
  }
  // 無効化は Firebase のトークンで今までどおり 403
  const off = await callAuth("/billing/portal", { method: "POST", headers: { Origin: "https://sk-hub.jp", Authorization: "Bearer off" } });
  assert.equal(off.status, 403);
  assert.equal((await off.json()).error, "disabled");
});
await t("dual verify: 新 Auth の ES256 トークンで checkout・portal ができる（Firebase のトークンと同じ振る舞い）", async () => {
  calls.length = 0;
  subscriptionsMap.clear();
  developers.clear(); developers.add("dev");
  accounts.set("uid-1", { region: "jp" });
  accounts.set("kr1", { region: "kr" });
  billingConfig = { publicOpen: false, updatedAt: Date.now(), updatedBy: "test" };
  let r = await callAuth("/billing/checkout", { method: "POST", headers: { Origin: "https://sk-hub.jp", Authorization: "Bearer " + await authTok(), "Content-Type": "application/json" }, body: JSON.stringify({ plan: "plus", interval: "month" }) });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).url, "https://checkout.stripe.com/c/pay/cs_test_1");
  const p = new URLSearchParams(stripeCalls("/checkout/sessions")[0].body);
  assert.equal(p.get("client_reference_id"), "dev");
  assert.equal(p.get("customer_email"), "dev@example.com");
  assert.equal(p.get("metadata[uid]"), "dev");
  // 地域が kr の人の新 Auth トークンはウォンで checkout（Firebase の kr1 と同じ経路）
  openBilling();
  calls.length = 0;
  r = await callAuth("/billing/checkout", { method: "POST", headers: { Origin: "https://sk-hub.jp", Authorization: "Bearer " + await authTok({ sub: "kr1", email: "kr1@example.com" }), "Content-Type": "application/json" }, body: JSON.stringify({ plan: "plus", interval: "month" }) });
  assert.equal(r.status, 200);
  assert.equal(new URLSearchParams(stripeCalls("/checkout/sessions")[0].body).get("metadata[currency]"), "krw");
  // portal: 契約が無ければ 404 no-customer（同じ規則で 404）
  r = await callAuth("/billing/portal", { method: "POST", headers: { Origin: "https://sk-hub.jp", Authorization: "Bearer " + await authTok() } });
  assert.equal(r.status, 404);
  assert.equal((await r.json()).error, "no-customer");
  // 一般ユーザー（開発者でない）の新 Auth トークンは公開前は 403 not-open
  billingConfig = { publicOpen: false, updatedAt: Date.now(), updatedBy: "test" };
  r = await callAuth("/billing/checkout", { method: "POST", headers: { Origin: "https://sk-hub.jp", Authorization: "Bearer " + await authTok({ sub: "uid-1", email: "u1@example.com" }), "Content-Type": "application/json" }, body: JSON.stringify({ plan: "plus", interval: "month" }) });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, "not-open");
});

console.log(fail ? `billing worker: ${fail} 件が失敗しました（${pass} 件は通りました）` : `billing worker: all ${pass} tests passed`);
process.exit(fail ? 1 : 0);
