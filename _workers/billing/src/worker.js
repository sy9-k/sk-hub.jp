// SK+ / For Teachersの決済（https://billing.sk-hub.jp/）。手順は README.md、設計は /_subscription-design.md・/_sk-plus-foundation.md
//
//   GET  /billing/status    公開スイッチ（config/billing）と、呼び出した人が開発者かどうか、価格の一覧を返す（購入ボタンを出すかの判断に使う）
//                           ・価格は、アカウントの地域（accounts/{uid}.region）で通貨を切り替える（kr は KRW、それ以外は JPY）
//   POST /billing/checkout  Authorization: Bearer <Firebase の ID トークン>  本文 { plan: "plus"|"teacher", interval: "month"|"year", currency?: "jpy"|"krw" }
//                           ・一般公開（config/billing.publicOpen === true）か開発者だけ。それ以外は 403 not-open（公開前の入口）
//                           ・通貨は地域で決める（kr は KRW。KRW の Price ID が未設定なら JPY に戻す）。currency は地域が分からないときだけ選べる
//                           ・Stripe Checkout のセッションを作り、{ url } を返す（mode: subscription、client_reference_id: uid）
//   POST /billing/portal    Authorization: Bearer <ID トークン>
//                           ・本人の stripeCustomerId で Customer Portal のセッションを作り、{ url } を返す（解約・カードの変更は Stripe に任せる）
//   POST /billing/webhook   Stripe からの通知。Stripe-Signature を Web Crypto（HMAC-SHA256）で確かめてから処理する
//                           ・checkout.session.completed / customer.subscription.updated / customer.subscription.deleted / invoice.payment_failed
//                           ・hub_billing_events/{eventId} で冪等（同じイベントが何度届いても 1 回だけ処理する）
//                           ・hub_subscriptions（支払いの単位）と hub_entitlements（使える権利。判定は assets/hub/plan-core.js）を書く
//   GET  /health            動いているかだけ
//
// 設定（wrangler.jsonc の vars とシークレット。README.md）
//   FIREBASE_API_KEY                … ウェブ用の API キー（公開してよい値）。ID トークンを Firebase に確かめてもらうのに使う
//   FIREBASE_PROJECT                … y-filter-systems
//   FIREBASE_SERVICE_ACCOUNT_JSON   … シークレット。サービスアカウントの鍵 JSON をそのまま（Firestore の読み書き・Admin SDK 相当）
//                                     SA_EMAIL と SA_PRIVATE_KEY を分けて置いてもよい（_workers/sso と同じ）
//   STRIPE_SECRET_KEY               … シークレット。Stripe の秘密鍵（テストモードは sk_test_…）
//   STRIPE_WEBHOOK_SECRET           … シークレット。Webhook の署名の鍵（whsec_…）
//   STRIPE_PRICE_PLUS_MONTH / STRIPE_PRICE_PLUS_YEAR / STRIPE_PRICE_TEACHER_MONTH / STRIPE_PRICE_TEACHER_YEAR … Stripe の Price ID（price_…・円）
//   STRIPE_PRICE_PLUS_MONTH_KRW / STRIPE_PRICE_PLUS_YEAR_KRW … 韓国の人のためのウォンの Price ID（price_…・KRW）。未設定なら円の価格を使う
//   SITE_ORIGIN                     … 戻り先（既定 https://sk-hub.jp）
//   TRIAL_DAYS                      … 初回の無料お試しの日数（既定 14。0 でなし。2 回目からの契約には付けない）
//   RATE_LIMIT（任意）              … Workers の rate limiting のバインド。あれば IP ごとに制限する
//
// ・秘密（Stripe の鍵・サービスアカウントの鍵・Webhook の署名の鍵）は、コードにもログにも出さない
// ・決済の中身は、アプリからは見えない（アプリが読むのは hub_entitlements だけ。plan-core.js）
//
// dual verify（Step 2）: Authorization のトークンが新 Auth のアクセストークン（ES256）なら
//   _workers/auth/src/verify.js の verifyAnyToken で確かめる。Firebase の ID トークン（RS256）は今までどおり
//   lookup（accounts:lookup。無効化も見る）を使う。AUTH_ISSUER / AUTH_AUDIENCE / AUTH_JWKS_URL（任意）は既定値のままでよい
import { fromRest, toMillis } from "../../../assets/hub/plan-core.js";
import { verifyAnyToken, peekHeader } from "../../auth/src/verify.js";

// 呼べるオリジン（この Worker はブラウザから直接呼ばれる）。sk-hub.jp と、アカウントのページの account.sk-hub.jp
const ALLOWED_ORIGINS = ["https://sk-hub.jp", "https://account.sk-hub.jp"];
const STRIPE_API = "https://api.stripe.com/v1";
const SIGNATURE_TOLERANCE = 300; // Stripe-Signature の時刻の許容（秒）
const MAX_BODY = 512 * 1024; // Webhook の本文の上限（イベントは数 KB。桁違いのものは捨てる）

// 価格（表示用。Stripe に登録した Price の金額と合わせる）。Price ID は env から読む
//   プラン・期間・金額は、_subscription-design.md 2 章（月 480 円 / 年 4,800 円、先生 月 980 円 / 年 9,800 円）
//   韓国は韓国ウォンの価格を別に作る（同 2 章の共通のルール: 目安 月 4,900ウォン / 年 49,000ウォン）。
//   地域（accounts/{uid}.region）が kr の人はウォン、それ以外は円。ウォンの Price ID が未設定なら円に戻す。
//   先生のウォン価格はまだ決めていないので、設定するまでは円の価格を使う（エントリを足すだけで対応できる形にしてある）
const PLANS = [
  { plan: "plus", interval: "month", name: "SK+", label: "月額", jpy: { amount: 480, env: "STRIPE_PRICE_PLUS_MONTH" }, krw: { amount: 4900, env: "STRIPE_PRICE_PLUS_MONTH_KRW" } },
  { plan: "plus", interval: "year", name: "SK+", label: "年額", jpy: { amount: 4800, env: "STRIPE_PRICE_PLUS_YEAR" }, krw: { amount: 49000, env: "STRIPE_PRICE_PLUS_YEAR_KRW" } },
  { plan: "teacher", interval: "month", name: "For Teachers", label: "月額", jpy: { amount: 980, env: "STRIPE_PRICE_TEACHER_MONTH" } },
  { plan: "teacher", interval: "year", name: "For Teachers", label: "年額", jpy: { amount: 9800, env: "STRIPE_PRICE_TEACHER_YEAR" } }
];
const CURRENCIES = ["jpy", "krw"];
const planEntry = (plan, interval) => PLANS.find((p) => p.plan === plan && p.interval === interval) || null;
const currencyForRegion = (region) => (region === "kr" ? "krw" : "jpy");

// 使う通貨の価格。want が krw で、ウォンの Price ID が入っていなければ円（フォールバック）
function resolvePrice(env, entry, want) {
  const priceOf = (x) => (x ? String(env[x.env] || "").trim() : "");
  if (want === "krw" && entry.krw && priceOf(entry.krw)) return { currency: "krw", amount: entry.krw.amount, price: priceOf(entry.krw) };
  return { currency: "jpy", amount: entry.jpy.amount, price: priceOf(entry.jpy) };
}

const enc = new TextEncoder();

// ---------- 小さな道具 ----------
function cors(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
    Vary: "Origin"
  };
}
function json(status, body, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...(origin ? cors(origin) : { Vary: "Origin" })
    }
  });
}
const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin"
};
function withSecurityHeaders(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
  return out;
}
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
// 同じ長さの 2 つの 16 進を、時間で中身が分からないように比べる
function sameHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length || !a.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
}

// ---------- Stripe の署名 ----------
// Stripe-Signature: t=1700000000,v1=<HMAC-SHA256(secret, "t.payload")>[,v1=…]
//   時刻が離れすぎている（リプレイ）・署名が合わない・形が違うものは false。テストから呼べるように export
export async function verifySignature(rawBody, header, secret, nowSec = Math.floor(Date.now() / 1000), tolerance = SIGNATURE_TOLERANCE) {
  if (!rawBody || !header || !secret) return false;
  let t = null;
  const v1 = [];
  for (const part of String(header).split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t") t = /^\d+$/.test(v) ? Number(v) : null;
    else if (k === "v1") v1.push(v);
  }
  if (t == null || !v1.length) return false;
  if (Math.abs(nowSec - t) > tolerance) return false;
  const expected = await hmacHex(secret, `${t}.${rawBody}`);
  return v1.some((v) => sameHex(v, expected));
}

// ---------- サービスアカウント（Firestore をルールを通さずに読む・書く） ----------
// FIREBASE_SERVICE_ACCOUNT_JSON（鍵 JSON をそのまま）か、SA_EMAIL と SA_PRIVATE_KEY（_workers/sso と同じ）のどちらでもよい
function serviceAccount(env) {
  if (env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    let data;
    try { data = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON); } catch (e) { throw new Error("sa-json"); }
    const email = String(data.client_email || "").trim();
    const key = String(data.private_key || "");
    if (!email || !key) throw new Error("sa-json");
    return { email, key };
  }
  const email = String(env.SA_EMAIL || "").trim();
  const key = String(env.SA_PRIVATE_KEY || "");
  if (!email || !key) throw new Error("sa-missing");
  return { email, key };
}

function b64url(input) {
  const bytes = typeof input === "string" ? enc.encode(input) : new Uint8Array(input);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).split("+").join("-").split("/").join("_").split("=").join("");
}

// PEM（-----BEGIN PRIVATE KEY----- …）→ ArrayBuffer。シークレットに \n の文字のまま入っていても読めるようにする
function pemToDer(pem) {
  const body = String(pem)
    .split("\\n").join("\n")
    .replace("-----BEGIN PRIVATE KEY-----", "")
    .replace("-----END PRIVATE KEY-----", "")
    .split(/[ \n\r\t]+/).join("");
  const raw = atob(body);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out.buffer;
}

const keyCache = new Map();
async function signingKey(sa) {
  const cached = keyCache.get(sa.key);
  if (cached) return cached;
  const key = crypto.subtle.importKey("pkcs8", pemToDer(sa.key), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  keyCache.set(sa.key, key);
  return key;
}

async function signJwt(sa, claims) {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(claims));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await signingKey(sa), enc.encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(sig)}`;
}

// Firestore を読むための、サービスアカウントのアクセストークン（寿命の半分くらいまで使い回す）
let accessCache = { key: "", token: "", exp: 0 };
async function accessToken(env) {
  const sa = serviceAccount(env);
  const now = Math.floor(Date.now() / 1000);
  const cacheKey = `${sa.email}|${sa.key.slice(-32)}`;
  if (accessCache.token && accessCache.key === cacheKey && accessCache.exp - 300 > now) return accessCache.token;
  const assertion = await signJwt(sa, {
    iss: sa.email, sub: sa.email, aud: "https://oauth2.googleapis.com/token",
    scope: "https://www.googleapis.com/auth/datastore", iat: now, exp: now + 3600
  });
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion })
  });
  if (!res.ok) throw new Error("oauth-" + res.status);
  const data = await res.json();
  accessCache = { key: cacheKey, token: data.access_token, exp: now + (data.expires_in || 3600) };
  return accessCache.token;
}

const docsBase = (env) => `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT || "y-filter-systems")}/databases/(default)/documents`;

// 1 件読む。{ exists, data }。data は fromRest（timestamp は { timestampValue } のまま）
async function readDoc(env, path, token) {
  const res = await fetch(`${docsBase(env)}/${path}`, { headers: { Authorization: `Bearer ${token || (await accessToken(env))}` } });
  if (res.status === 404) return { exists: false, data: null };
  if (!res.ok) throw new Error("firestore-" + res.status);
  return { exists: true, data: fromRest(await res.json()) };
}

const tsValue = (ms) => ({ timestampValue: new Date(ms).toISOString() });

// ドキュメント全体を置きかえる（Worker が形を決めているドキュメント用）
async function writeDoc(env, path, fields) {
  const res = await fetch(`${docsBase(env)}/${path}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${await accessToken(env)}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fields })
  });
  if (!res.ok) throw new Error("firestore-write-" + res.status);
}

// 決まったフィールドだけを書く（ほかのプラン・旗を消さない）。mask は "plans.plus.until" のような形
//   注意: updateMask 付きの PATCH は、ドキュメントがないと 404 になる（update と同じ）。既存があると分かっているときだけ使う
async function patchDoc(env, path, fields, mask) {
  const q = mask.map((m) => `updateMask.fieldPaths=${encodeURIComponent(m)}`).join("&");
  const res = await fetch(`${docsBase(env)}/${path}?${q}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${await accessToken(env)}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fields })
  });
  if (!res.ok) throw new Error("firestore-write-" + res.status);
}

// JS の値 → Firestore REST の値（null も書けるようにしておく）
function toValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  if (typeof v === "object") {
    if (typeof v.timestampValue === "string") return { timestampValue: v.timestampValue };
    const fields = {};
    Object.entries(v).forEach(([k, x]) => { if (x !== undefined) fields[k] = toValue(x); });
    return { mapValue: { fields } };
  }
  return { nullValue: null };
}

// ownerId が uid の hub_subscriptions を探す（いちばん新しい 1 件）
async function findSubscriptions(env, uid) {
  const res = await fetch(`${docsBase(env)}:runQuery`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await accessToken(env)}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: "hub_subscriptions" }],
        where: { fieldFilter: { field: { fieldPath: "ownerId" }, op: "EQUAL", value: { stringValue: uid } } },
        limit: 5
      }
    })
  });
  if (!res.ok) throw new Error("firestore-query-" + res.status);
  const rows = await res.json();
  return (Array.isArray(rows) ? rows : []).filter((r) => r && r.document).map((r) => ({
    id: String(r.document.name || "").split("/").pop(),
    data: fromRest(r.document)
  }));
}

// ---------- ID トークン ----------
// Firebase に確かめてもらう（期限・失効・無効化も見てくれる）。使えないトークンは null
async function lookup(env, idToken) {
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(env.FIREBASE_API_KEY || "")}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idToken })
  });
  if (res.status === 400 || res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new Error("lookup-" + res.status);
  const data = await res.json();
  const user = data.users && data.users[0];
  if (!user || !user.localId) return null;
  return { uid: user.localId, disabled: !!user.disabled, email: String(user.email || "") };
}

// dual verify: 新 Auth のアクセストークン（ES256）は verifyAnyToken、Firebase の ID トークン（RS256）は今までどおり lookup。
//   返り値は同じ形（{ uid, disabled, email }。だめなら null）
async function verifyUser(env, token) {
  const head = peekHeader(token);
  if (head && head.alg === "ES256") {
    const p = await verifyAnyToken(env, token);
    if (!p) return null;
    return { uid: p.uid, disabled: false, email: p.email }; // 新 Auth のトークンには disabled の印が無い
  }
  return lookup(env, token);
}

// 開発者か（管理画面と同じ: config/developers の uids に入っていること。Firestore のルールも同じものを見ている）
async function isDeveloper(env, uid) {
  if (!uid) return false;
  const dev = await readDoc(env, "config/developers");
  const uids = dev.exists && dev.data ? dev.data.uids : null;
  return Array.isArray(uids) && uids.includes(uid);
}

// 公開スイッチ。ドキュメントがなければ「公開していない」
async function readBilling(env) {  const doc = await readDoc(env, "config/billing");
  const d = doc.exists ? doc.data || {} : {};
  return {
    publicOpen: d.publicOpen === true,
    updatedAt: toMillis(d.updatedAt),
    updatedBy: typeof d.updatedBy === "string" ? d.updatedBy : ""
  };
}

// 地域（accounts/{uid}.region）。読めなければ空（円あつかい）
async function regionOf(env, uid) {
  if (!uid) return "";
  const doc = await readDoc(env, `accounts/${encodeURIComponent(uid)}`);
  return doc.exists && doc.data ? String(doc.data.region || "") : "";
}

// ---------- Stripe ----------
async function stripe(env, method, path, params, idempotencyKey) {
  if (!env.STRIPE_SECRET_KEY) throw Object.assign(new Error("stripe-not-configured"), { code: "stripe-not-configured" });
  const init = {
    method,
    headers: {
      Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      "Content-Type": "application/x-www-form-urlencoded"
    }
  };
  if (params) init.body = form(params).toString();
  if (idempotencyKey) init.headers["Idempotency-Key"] = idempotencyKey;
  const res = await fetch(STRIPE_API + path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`stripe-${res.status}`);
    err.code = "stripe";
    err.stripeType = (data.error && data.error.type) || "";
    err.stripeMessage = (data.error && data.error.message) || "";
    throw err;
  }
  return data;
}

// Stripe の本文（入れ子のパラメータを a[b][c]=… の形にする）
function form(params, prefix = "", out = new URLSearchParams()) {
  Object.entries(params).forEach(([k, v]) => {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v == null) return;
    if (Array.isArray(v)) v.forEach((item, i) => form({ [i]: item }, key, out));
    else if (typeof v === "object") form(v, key, out);
    else out.append(key, String(v));
  });
  return out;
}

const trialDays = (env) => {
  const n = Number(env.TRIAL_DAYS);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 90) : 0;
};

// 期間の終わり（Unix 秒）。API の版によっては subscription の直下にないので、items の料金からも読む
function periodEndSec(sub) {
  if (!sub) return null;
  if (typeof sub.current_period_end === "number") return sub.current_period_end;
  const item = sub.items && Array.isArray(sub.items.data) ? sub.items.data[0] : null;
  if (item && typeof item.current_period_end === "number") return item.current_period_end;
  return null;
}

// 契約の状態 → hub_entitlements に書く内容（assets/hub/plan-core.js の PlanGrant の形）
//   until … 期間の終わり（分からなければ、いま）。期限が来れば猶予（購読は 3 日）のあとで切れる
//   canceled … 期間末で解約する予約（true でも期限までは使える）
function grantOf(sub, fallbackUntilMs) {
  const end = periodEndSec(sub);
  const until = end ? end * 1000 : fallbackUntilMs;
  return {
    until,
    source: "subscription",
    canceled: !!(sub && (sub.cancel_at_period_end || sub.status === "canceled")),
    status: (sub && sub.status) || ""
  };
}

// ---------- 保存（Webhook の処理） ----------
// hub_subscriptions/{subscriptionId} … 支払いの単位（設計メモ 4 章）
function subscriptionFields({ uid, plan, interval, currency, sub, customerId, fallbackUntilMs }) {
  const end = periodEndSec(sub);
  return {
    ownerType: { stringValue: "user" },
    ownerId: { stringValue: uid },
    plan: { stringValue: plan || "plus" },
    interval: { stringValue: interval || "month" },
    currency: { stringValue: currency || "jpy" },
    status: { stringValue: (sub && sub.status) || "active" },
    currentPeriodEnd: tsValue(end ? end * 1000 : fallbackUntilMs),
    cancelAtPeriodEnd: { booleanValue: !!(sub && sub.cancel_at_period_end) },
    stripeCustomerId: { stringValue: customerId || (sub && sub.customer) || "" },
    stripeSubscriptionId: { stringValue: (sub && sub.id) || "" },
    updatedAt: tsValue(Date.now()),
    updatedBy: { stringValue: "billing" }
  };
}

// hub_entitlements/{uid} の plans.{plan} だけを書く（ほかのプラン・旗は消さない）
async function writeEntitlement(env, uid, plan, grant) {
  const key = plan === "teacher" ? "teacher" : "plus";
  const path = `hub_entitlements/${encodeURIComponent(uid)}`;
  // ドキュメントがない人のときもあるので、いまの内容を読んでから、まとめて置きかえる
  //   （updateMask 付きの PATCH は、ないドキュメントに使うと 404 になる）
  const doc = await readDoc(env, path).catch(() => ({ exists: false, data: null }));
  const cur = doc.exists && doc.data ? doc.data : {};
  const plans = { ...(cur.plans || {}) };
  plans[key] = {
    ...(plans[key] || {}),
    // until は Timestamp で書く（設計メモ 4 章。判定の toMillis は数値でも読めるが、形をそろえておく）
    until: typeof grant.until === "number" ? { timestampValue: new Date(grant.until).toISOString() } : grant.until,
    source: "subscription",
    canceled: !!grant.canceled
  };
  const fields = { plans: toValue(plans), updatedAt: tsValue(Date.now()) };
  if (Array.isArray(cur.flags) && cur.flags.length) fields.flags = toValue(cur.flags);
  await writeDoc(env, path, fields);
}

async function handleCheckoutCompleted(env, session) {
  const uid = String(session.client_reference_id || (session.metadata && session.metadata.uid) || "");
  if (!uid) throw new Error("no-uid");
  const plan = (session.metadata && session.metadata.plan) || "plus";
  const interval = (session.metadata && session.metadata.interval) || "month";
  const currency = (session.metadata && session.metadata.currency) || "jpy";
  const subId = typeof session.subscription === "string" ? session.subscription : (session.subscription && session.subscription.id) || "";
  const customerId = typeof session.customer === "string" ? session.customer : (session.customer && session.customer.id) || "";
  let sub = null;
  if (subId) {
    const got = await stripe(env, "GET", `/subscriptions/${encodeURIComponent(subId)}`);
    sub = got;
  }
  const fallbackUntilMs = Date.now();
  await writeDoc(env, `hub_subscriptions/${encodeURIComponent(subId || `checkout_${session.id}`)}`, subscriptionFields({ uid, plan, interval, currency, sub, customerId, fallbackUntilMs }));
  await writeEntitlement(env, uid, plan, grantOf(sub, fallbackUntilMs));
  return { uid, plan, subscriptionId: subId };
}

// プラン・期間は subscription の metadata（Checkout のときに付ける）から。なければ、保存済みのもの
async function subscriptionMeta(env, sub) {
  const id = (sub && sub.id) || "";
  const md = (sub && sub.metadata) || {};
  let saved = null;
  if (id) {
    const doc = await readDoc(env, `hub_subscriptions/${encodeURIComponent(id)}`);
    saved = doc.exists ? doc.data : null;
  }
  return {
    uid: md.uid || (saved && saved.ownerId) || "",
    plan: md.plan || (saved && saved.plan) || "plus",
    interval: md.interval || (saved && saved.interval) || "month",
    currency: md.currency || (saved && saved.currency) || "jpy",
    customerId: (sub && typeof sub.customer === "string" ? sub.customer : (sub && sub.customer && sub.customer.id) || "") || (saved && saved.stripeCustomerId) || "",
    saved
  };
}

async function handleSubscriptionChange(env, sub, deleted) {
  const meta = await subscriptionMeta(env, sub);
  if (!meta.uid) throw new Error("no-uid");
  const fallbackUntilMs = Date.now();
  const effective = deleted ? { ...sub, cancel_at_period_end: true, status: "canceled" } : sub;
  await writeDoc(env, `hub_subscriptions/${encodeURIComponent(sub.id)}`, subscriptionFields({
    uid: meta.uid, plan: meta.plan, interval: meta.interval, currency: meta.currency, sub: effective, customerId: meta.customerId, fallbackUntilMs
  }));
  await writeEntitlement(env, meta.uid, meta.plan, grantOf(effective, fallbackUntilMs));
  return { uid: meta.uid, plan: meta.plan, subscriptionId: sub.id };
}

// 支払いの失敗。権利は消さず、支払いの状態だけ past_due にする（猶予の間は使える。plan-core.js の GRACE_MS）
async function handlePaymentFailed(env, invoice) {
  const subId = typeof invoice.subscription === "string" ? invoice.subscription : (invoice.subscription && invoice.subscription.id) || "";
  if (!subId) return { subscriptionId: "" };
  const path = `hub_subscriptions/${encodeURIComponent(subId)}`;
  const doc = await readDoc(env, path);
  const saved = doc.exists ? doc.data : null;
  const ownerId = (saved && saved.ownerId) || "";
  const fields = {
    status: { stringValue: "past_due" },
    updatedAt: tsValue(Date.now()),
    updatedBy: { stringValue: "billing" }
  };
  // ドキュメントに無い契約（古い・別のもの）は作らない。あるときだけ状態を変える
  if (doc.exists) await patchDoc(env, path, fields, ["status", "updatedAt", "updatedBy"]);
  return { uid: ownerId, subscriptionId: subId };
}

// ---------- エンドポイント ----------
async function status(env, request, origin) {
  const m = /^Bearer (.+)$/.exec(request.headers.get("Authorization") || "");
  let uid = "";
  if (m) {
    const user = await verifyUser(env, m[1]);
    if (user && !user.disabled) uid = user.uid;
  }
  const [billing, developer, region] = await Promise.all([readBilling(env), isDeveloper(env, uid), regionOf(env, uid)]);
  const open = billing.publicOpen || developer;
  const currency = currencyForRegion(region);
  return json(200, {
    ok: true,
    publicOpen: billing.publicOpen,
    developer,
    canPurchase: open,
    testMode: developer && !billing.publicOpen,
    updatedAt: billing.updatedAt ? new Date(billing.updatedAt).toISOString() : null,
    trialDays: trialDays(env),
    configured: !!env.STRIPE_SECRET_KEY,
    // 地域で通貨を切り替える（kr はウォン。ウォンの Price ID が未設定なら、価格は円になる）
    region,
    currency,
    catalog: PLANS.map((p) => {
      const r = resolvePrice(env, p, currency);
      return {
        plan: p.plan,
        interval: p.interval,
        name: p.name,
        label: p.label,
        amount: r.amount,
        currency: r.currency,
        available: !!r.price,
        currencies: {
          jpy: { amount: p.jpy.amount, available: !!String(env[p.jpy.env] || "").trim() },
          ...(p.krw ? { krw: { amount: p.krw.amount, available: !!String(env[p.krw.env] || "").trim() } } : {})
        }
      };
    })
  }, origin);
}

async function checkout(env, request, origin, user) {
  if (!(await canPurchaseNow(env, user.uid))) return json(403, { error: "not-open" }, origin);
  let body;
  try { body = await request.json(); } catch (e) { return json(400, { error: "bad-request" }, origin); }
  const entry = planEntry(String((body && body.plan) || ""), String((body && body.interval) || ""));
  if (!entry) return json(400, { error: "plan" }, origin);

  // 通貨: 地域が kr ならウォン（ウォンの Price ID が未設定なら円）。
  //   リクエストの currency は、地域がまだ分からないときだけ選べる（自分の地域の通貨以外は 400）。安い通貨を選んで払えないようにする
  const region = await regionOf(env, user.uid);
  const own = currencyForRegion(region);
  const asked = body && typeof body.currency === "string" ? body.currency.trim().toLowerCase() : "";
  if (asked && !CURRENCIES.includes(asked)) return json(400, { error: "currency" }, origin);
  if (asked && region && asked !== own) return json(400, { error: "currency" }, origin);
  const want = asked || own;
  const priced = resolvePrice(env, entry, want);
  if (!priced.price) return json(503, { error: "price-not-configured" }, origin);

  // 前の契約があれば、同じ顧客（Customer）を使う。無料お試しは、はじめてのときだけ
  const earlier = await findSubscriptions(env, user.uid).catch(() => []);
  const customerId = earlier.map((x) => x.data && x.data.stripeCustomerId).find(Boolean) || "";
  const site = String(env.SITE_ORIGIN || "https://sk-hub.jp").replace(/\/+$/, "");
  const params = {
    mode: "subscription",
    client_reference_id: user.uid,
    success_url: `${site}/account/?billing=done#plan`,
    cancel_url: `${site}/account/?billing=cancel#plan`,
    line_items: [{ price: priced.price, quantity: 1 }],
    metadata: { uid: user.uid, plan: entry.plan, interval: entry.interval, currency: priced.currency },
    subscription_data: { metadata: { uid: user.uid, plan: entry.plan, interval: entry.interval, currency: priced.currency } }
  };
  if (customerId) params.customer = customerId;
  else if (user.email) params.customer_email = user.email;
  const days = trialDays(env);
  if (days && !customerId && !earlier.length) params.subscription_data.trial_period_days = days;
  const session = await stripe(env, "POST", "/checkout/sessions", params);
  return json(200, { url: session.url, id: session.id, currency: priced.currency }, origin);
}

async function portal(env, request, origin, user) {
  const earlier = await findSubscriptions(env, user.uid);
  const customerId = earlier.map((x) => x.data && x.data.stripeCustomerId).find(Boolean) || "";
  if (!customerId) return json(404, { error: "no-customer" }, origin);
  const site = String(env.SITE_ORIGIN || "https://sk-hub.jp").replace(/\/+$/, "");
  const session = await stripe(env, "POST", "/billing_portal/sessions", { customer: customerId, return_url: `${site}/account/#plan` });
  return json(200, { url: session.url }, origin);
}

async function canPurchaseNow(env, uid) {
  const [billing, developer] = await Promise.all([readBilling(env), isDeveloper(env, uid)]);
  return billing.publicOpen || developer;
}

// Webhook。署名を確かめてから、イベントの種類ごとに処理する（同じイベントは 1 回だけ）
async function webhook(env, request) {
  const raw = await request.text();
  if (!raw || raw.length > MAX_BODY) return json(400, { error: "body" }, "");
  const ok = await verifySignature(raw, request.headers.get("Stripe-Signature") || "", String(env.STRIPE_WEBHOOK_SECRET || ""));
  if (!ok) return json(400, { error: "signature" }, "");
  let event;
  try { event = JSON.parse(raw); } catch (e) { return json(400, { error: "json" }, ""); }
  const id = String((event && event.id) || "");
  const type = String((event && event.type) || "");
  if (!id || !type) return json(400, { error: "event" }, "");

  // 冪等: 処理済みのイベントは、何もしないで 200 を返す（Stripe の再送で二重に書かない）
  const seen = await readDoc(env, `hub_billing_events/${encodeURIComponent(id)}`);
  if (seen.exists) return json(200, { ok: true, duplicate: true }, "");

  const object = (event.data && event.data.object) || {};
  let result = {};
  if (type === "checkout.session.completed") {
    if (object.mode && object.mode !== "subscription") return json(200, { ok: true, ignored: type }, "");
    result = await handleCheckoutCompleted(env, object);
  } else if (type === "customer.subscription.updated") {
    result = await handleSubscriptionChange(env, object, false);
  } else if (type === "customer.subscription.deleted") {
    result = await handleSubscriptionChange(env, object, true);
  } else if (type === "invoice.payment_failed") {
    result = await handlePaymentFailed(env, object);
  } else {
    // 使わない種類も、処理済みとして残す（ログ・問い合わせのときの手がかり）
    result = { ignored: true };
  }

  await writeDoc(env, `hub_billing_events/${encodeURIComponent(id)}`, {
    type: { stringValue: type },
    livemode: { booleanValue: !!event.livemode },
    receivedAt: tsValue(Date.now()),
    uid: { stringValue: String(result.uid || "") },
    subscriptionId: { stringValue: String(result.subscriptionId || "") }
  });
  return json(200, { ok: true, type }, "");
}

async function handle(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : "";

    if (url.pathname === "/health") return json(200, { ok: true }, "");

    const route = url.pathname.replace(/\/+$/, "");
    if (route === "/billing/webhook") {
      // Stripe からは Origin が付かない（ブラウザではない）。POST だけ
      if (request.method !== "POST") return json(405, { error: "method" }, "");
      try {
        return await webhook(env, request);
      } catch (e) {
        console.error("billing-webhook-failed", String((e && e.message) || e).slice(0, 80));
        return json(500, { error: "server" }, "");
      }
    }

    if (!["/billing/status", "/billing/checkout", "/billing/portal"].includes(route)) return json(404, { error: "not-found" }, allowed);
    if (request.method === "OPTIONS") {
      if (!allowed) return json(403, { error: "origin" }, "");
      return new Response(null, { status: 204, headers: cors(allowed) });
    }
    if (!allowed) return json(403, { error: "origin" }, "");
    if (route === "/billing/status" && request.method !== "GET") return json(405, { error: "method" }, allowed);
    if (route !== "/billing/status" && request.method !== "POST") return json(405, { error: "method" }, allowed);

    if (env.RATE_LIMIT) {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const { success } = await env.RATE_LIMIT.limit({ key: ip });
      if (!success) return json(429, { error: "rate-limited" }, allowed);
    }

    try {
      if (route === "/billing/status") return await status(env, request, allowed);

      const m = /^Bearer (.+)$/.exec(request.headers.get("Authorization") || "");
      if (!m) return json(401, { error: "no-token" }, allowed);
      const user = await verifyUser(env, m[1]);
      if (!user) return json(401, { error: "invalid-token" }, allowed);
      if (user.disabled) return json(403, { error: "disabled" }, allowed);
      if (route === "/billing/checkout") return await checkout(env, request, allowed, user);
      return await portal(env, request, allowed, user);
    } catch (e) {
      // 鍵・トークン・本文はログに出さない（エラーの種類だけ）
      const code = (e && e.code) || "";
      if (code === "stripe-not-configured") return json(503, { error: "stripe-not-configured" }, allowed);
      if (code === "stripe") {
        console.error("billing-stripe-failed", (e.stripeType || "").slice(0, 40), (e.stripeMessage || "").slice(0, 120));
        return json(502, { error: "stripe" }, allowed);
      }
      console.error("billing-failed", String((e && e.message) || e).slice(0, 80));
      return json(500, { error: "server" }, allowed);
    }
}

export default {
  async fetch(request, env) {
    return withSecurityHeaders(await handle(request, env));
  }
};
