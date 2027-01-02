// node _workers/admin/invite-mail.test.mjs
// 招待メール（admin.sk-hub.jp/api/invite-mail）の認証を確かめる（外部通信なし）。
//   ・Phase 5-A: トークンは dual verify（ES256 / RS256 両対応）で確かめ、開発者判定と招待の取得は
//     data.sk-hub.jp の内部 API（/internal/authz/developer・/internal/invites/:email）で行う
//   ・Firestore は呼ばない
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { handleInviteMail, inviteMail } from "./src/invite-mail.js";
import { signJwt as signAuthJwt, publicJwksList as authPublicJwksList } from "../auth/src/jwt.js";

const BASE = "https://admin.sk-hub.jp/api/invite-mail";

// 新 Auth（auth.sk-hub.jp）の ES256 トークンを模す署名鍵
const authEcJwk = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
const authSigningJwk = { ...authEcJwk, kid: "auth-kid-1", alg: "ES256", use: "sig" };
const AUTH_JWKS_URL = "https://jwks.test/auth";
const FB_JWKS_URL = "https://jwks.test/firebase";
const env = {
  AUTH_SIGNING_JWK: JSON.stringify(authSigningJwk),
  AUTH_JWKS_URL,
  FIREBASE_JWKS_URL: FB_JWKS_URL,
  FIREBASE_PROJECT: "y-filter-systems",
  INTERNAL_KEY: "test-internal-key",
  RESEND_API_KEY: "re_test_key",
  MAIL_FROM: "SK Hub Systems <noreply@sk-hub.jp>"
};
const nowSec = Math.floor(Date.now() / 1000);
const authPayload = (over = {}) => ({
  iss: "https://auth.sk-hub.jp", aud: "sk-hub", sub: "uid-dev-es256", iat: nowSec, exp: nowSec + 900, auth_time: nowSec,
  token_use: "access", sid: "sid-1", email: "sakueinakai2023@gmail.com", email_verified: true, login_provider: "google",
  sso: true, google: true, ...over
});
const authTok = (over = {}) => signAuthJwt(env, authPayload(over));

// Firebase の ID トークン（RS256）を実際に署名する（verify.js が JWKS で検証する）
const fbPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const fbPrivateKey = fbPair.privateKey;
const fbPublicJwk = { ...fbPair.publicKey.export({ format: "jwk" }), kid: "fb-kid-1", alg: "RS256", use: "sig" };
const b64u = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
const fbTok = (over = {}) => {
  const header = { alg: "RS256", typ: "JWT", kid: "fb-kid-1" };
  const payload = {
    iss: "https://securetoken.google.com/y-filter-systems", aud: "y-filter-systems",
    sub: "uid-dev", iat: nowSec, exp: nowSec + 3600, auth_time: nowSec,
    email: "sakueinakai2023@gmail.com", email_verified: true,
    firebase: { sign_in_provider: "google.com", identities: { email: ["sakueinakai2023@gmail.com"] } },
    ...over
  };
  const input = `${b64u(header)}.${b64u(payload)}`;
  const sig = crypto.sign("sha256", Buffer.from(input), fbPrivateKey).toString("base64url");
  return `${input}.${sig}`;
};
const FB_TOKEN = fbTok();
const FB_TOKEN_NOT_DEV = fbTok({ sub: "uid-other" });
const FB_TOKEN_NO_INVITE = fbTok({ sub: "uid-dev-noinv" });
const FB_TOKEN_EXPIRED = fbTok({ iat: nowSec - 7200, exp: nowSec - 3600 });

const calls = [];
let firestoreCalls = 0;
let internalKeyOk = true;
let dataDown = false;
const DEV_UIDS = new Set(["uid-dev", "uid-dev-noinv", "uid-dev-es256"]);
const ADMIN_PROVIDERS = new Set(["google", "github", "microsoft", "line", "kakao", "passkey", "sso"]);
const keyOf = (init) => {
  const h = init && init.headers;
  if (!h) return null;
  if (typeof h.get === "function") return h.get("X-Internal-Key");
  return h["X-Internal-Key"] || h["x-internal-key"] || null;
};
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  calls.push(url);
  if (url.startsWith("https://firestore.googleapis.com/")) { firestoreCalls++; throw new Error("firestore should not be called"); }
  if (url === AUTH_JWKS_URL) {
    return new Response(JSON.stringify({ keys: await authPublicJwksList(env) }), { headers: { "Cache-Control": "public, max-age=300" } });
  }
  if (url === FB_JWKS_URL) {
    return new Response(JSON.stringify({ keys: [fbPublicJwk] }), { headers: { "Cache-Control": "public, max-age=300" } });
  }
  if (url.startsWith("https://data.sk-hub.jp/internal/")) {
    if (dataDown) return new Response(JSON.stringify({ error: "internal" }), { status: 500 });
    if (keyOf(init) !== "test-internal-key") { internalKeyOk = false; return new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }); }
    const u = new URL(url);
    if (u.pathname === "/internal/authz/developer") {
      const uid = u.searchParams.get("uid") || "";
      const lp = u.searchParams.get("login_provider") || "";
      return new Response(JSON.stringify({ uid, isDeveloper: ADMIN_PROVIDERS.has(lp) && DEV_UIDS.has(uid) }), { status: 200 });
    }
    if (u.pathname.startsWith("/internal/invites/")) {
      const email = decodeURIComponent(u.pathname.slice("/internal/invites/".length));
      if (email === "invited@example.com") {
        return new Response(JSON.stringify({ email, invite: { email, products: ["study"] }, products: ["study"] }), { status: 200 });
      }
      return new Response(JSON.stringify({ email, invite: null, products: [] }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: "not-found" }), { status: 404 });
  }
  if (url === "https://api.resend.com/emails") return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
  throw new Error("unexpected fetch " + url);
};

const post = (token, { email = "invited@example.com", origin = "https://admin.sk-hub.jp" } = {}) => handleInviteMail(new Request(BASE, {
  method: "POST",
  headers: {
    ...(origin ? { Origin: origin } : {}),
    ...(token ? { Authorization: "Bearer " + token } : {}),
    "Content-Type": "application/json"
  },
  body: JSON.stringify({ email })
}), env);

// ---------- Firebase の ID トークン（RS256）: dual verify + 内部 API 判定 ----------
{
  calls.length = 0;
  const r = await post(FB_TOKEN);
  assert.equal(r.status, 200, "Firebase 開発者 + 招待あり → 200");
  assert.deepEqual(await r.json(), { ok: true, products: ["study"] });
  assert.ok(calls.includes("https://api.resend.com/emails"), "Resend に送る");
  assert.ok(calls.some((u) => u.includes("/internal/authz/developer")), "内部 API で developers を判定する");
  assert.ok(calls.some((u) => u.includes("/internal/invites/")), "内部 API で招待を取る");
}
{
  const r = await post(FB_TOKEN_NOT_DEV);
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, "not-developer");
}
{
  // 開発者だが、宛先に招待が無い → 404 not-invited
  const r = await post(FB_TOKEN_NO_INVITE, { email: "nobody@example.com" });
  assert.equal(r.status, 404);
  assert.equal((await r.json()).error, "not-invited");
}
{
  // トークンが無い・形が壊れている・期限切れ → 401 signed-out
  assert.equal((await post("")).status, 401);
  const r = await post("not-a-jwt");
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, "signed-out");
  const rx = await post(FB_TOKEN_EXPIRED);
  assert.equal(rx.status, 401);
  assert.equal((await rx.json()).error, "signed-out");
}

// ---------- dual verify: 新 Auth の ES256 アクセストークン ----------
{
  calls.length = 0;
  const r = await post(await authTok());
  assert.equal(r.status, 200, "新 Auth の開発者トークンは内部 API 判定で通る（Phase 5-A）");
  assert.deepEqual(await r.json(), { ok: true, products: ["study"] });
  assert.equal(calls.filter((u) => u === "https://api.resend.com/emails").length, 1, "メールを送る");
}
{
  // 新 Auth でも開発者以外・別のメールでもすべて 403 not-developer（安全側）
  const r = await post(await authTok({ sub: "uid-other", email: "other@example.com", login_provider: "github" }));
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, "not-developer");
}
{
  // 不正な ES256 トークン（改ざん・期限切れ・別鍵・aud 違い・refresh 用・alg none）は 401 signed-out
  const good = await authTok();
  const [h, b, sat] = good.split(".");
  const tampered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(b, "base64url").toString()), sub: "uid-evil" })).toString("base64url");
  const otherKeyEnv = { AUTH_SIGNING_JWK: JSON.stringify({ ...crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" }), kid: "auth-kid-1", alg: "ES256", use: "sig" }) };
  for (const bad of [
    `${h}.${tampered}.${sat}`,
    await authTok({ iat: nowSec - 3600, exp: nowSec - 1 }),
    await signAuthJwt(otherKeyEnv, authPayload()),
    await authTok({ aud: "other" }),
    await authTok({ token_use: "refresh" }),
    `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT", kid: "auth-kid-1" })).toString("base64url")}.${b}.`
  ]) {
    const r = await post(bad);
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, "signed-out");
  }
}

// そのほか（今までどおり）
{
  assert.equal((await post(FB_TOKEN, { origin: "https://evil.example" })).status, 403);
  const r = await handleInviteMail(new Request(BASE, { method: "GET" }), env);
  assert.equal(r.status, 405);
}

// 内部 API が落ちたら閉じる方向（502 data）で、メールは送らない
{
  dataDown = true;
  const r = await post(FB_TOKEN);
  assert.equal(r.status, 502);
  assert.equal((await r.json()).error, "data");
  dataDown = false;
}

assert.equal(firestoreCalls, 0, "Firestore を呼ばない");
assert.equal(internalKeyOk, true, "X-Internal-Key が正しい");

// ---------- A 案（現行進化・クリーンカード）の共通レイアウト: 認証メールと同じヘッダー・色・フッター ----------
{
  const m = inviteMail("invited@example.com", ["study"]);
  assert.ok(m.html.includes("https://sk-hub.jp/assets/apple-touch-icon.png"), "SK 公式アイコンのヘッダー");
  assert.ok(m.html.includes(">INVITE</td>"), "ヘッダー右の INVITE");
  assert.ok(m.html.includes("background:#e1eff9;border-radius:24px"), "Wash の角丸 24px カード");
  assert.ok(m.html.includes("SK Hub Systems") && m.html.includes("sk-hub.jp"), "フッターのブランド行");
  assert.ok(m.html.includes('lang="en"') && m.html.includes("You have been invited to SK Study"), "短い英語併記");
  assert.equal(m.html.includes("linear-gradient") || m.html.includes("box-shadow"), false, "グラデーション・影なし");
  const evil = inviteMail('a"><script>@example.com', ["study"]).html;
  assert.equal(evil.includes("<script>"), false, "メールアドレスなどはエスケープする");
}
console.log("admin invite-mail: all tests passed");
