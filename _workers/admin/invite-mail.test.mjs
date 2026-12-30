// node _workers/admin/invite-mail.test.mjs
// 招待メール（admin.sk-hub.jp/api/invite-mail）の認証を確かめる（外部通信なし）。
//   ・Firebase の ID トークン（RS256）は今までどおり Firestore（config/developers・hub_invites）を本人のトークンで読んで判定する
//   ・新 Auth（auth.sk-hub.jp）の ES256 トークンは dual verify で確かめ、developers 判定は Step 5 待ちなので 403 not-developer
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { handleInviteMail } from "./src/invite-mail.js";
import { signJwt as signAuthJwt, publicJwksList as authPublicJwksList } from "../auth/src/jwt.js";

const BASE = "https://admin.sk-hub.jp/api/invite-mail";
const FS = "https://firestore.googleapis.com/v1/projects/y-filter-systems/databases/(default)/documents";

// 新 Auth（auth.sk-hub.jp）の ES256 トークンを模す署名鍵
const authEcJwk = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
const authSigningJwk = { ...authEcJwk, kid: "auth-kid-1", alg: "ES256", use: "sig" };
const AUTH_JWKS_URL = "https://jwks.test/auth";
const env = {
  AUTH_SIGNING_JWK: JSON.stringify(authSigningJwk),
  AUTH_JWKS_URL,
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

// Firestore にそのまま渡す Firebase の ID トークン（RS256 の形。署名の確認は Firestore がするので、ここではダミー）
const fbHeader = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "fb-kid" })).toString("base64url");
const fbPayload = Buffer.from(JSON.stringify({ sub: "uid-dev", aud: "y-filter-systems", email: "sakueinakai2023@gmail.com", email_verified: true })).toString("base64url");
const FB_TOKEN = `${fbHeader}.${fbPayload}.${Buffer.from("dummy-signature").toString("base64url")}`;
const FB_TOKEN_NOT_DEV = `${fbHeader}.${Buffer.from(JSON.stringify({ sub: "uid-other" })).toString("base64url")}.${Buffer.from("dummy-signature").toString("base64url")}`;
const FB_TOKEN_NO_INVITE = `${fbHeader}.${Buffer.from(JSON.stringify({ sub: "uid-dev-noinv" })).toString("base64url")}.${Buffer.from("dummy-signature").toString("base64url")}`;

const calls = [];
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  calls.push(url);
  if (url === AUTH_JWKS_URL) {
    return new Response(JSON.stringify({ keys: await authPublicJwksList(env) }), { headers: { "Cache-Control": "public, max-age=300" } });
  }
  if (url === `${FS}/config/developers`) {
    const auth = (init.headers && init.headers.Authorization) || "";
    if (auth === `Bearer ${FB_TOKEN}` || auth === `Bearer ${FB_TOKEN_NO_INVITE}`) return new Response(JSON.stringify({ name: "config/developers" }), { status: 200 });
    if (auth === `Bearer ${FB_TOKEN_NOT_DEV}`) return new Response(JSON.stringify({ error: { code: 403 } }), { status: 403 });
    return new Response(JSON.stringify({ error: { code: 401 } }), { status: 401 });
  }
  if (url.startsWith(`${FS}/hub_invites/`)) {
    const auth = (init.headers && init.headers.Authorization) || "";
    if (auth === `Bearer ${FB_TOKEN_NO_INVITE}`) return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 });
    if (decodeURIComponent(url).endsWith("/invited@example.com")) {
      return new Response(JSON.stringify({ fields: { products: { arrayValue: { values: [{ stringValue: "study" }] } } } }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 });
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

// ---------- 既存の Firebase の ID トークン（RS256）の振る舞いは変えない ----------
{
  calls.length = 0;
  const r = await post(FB_TOKEN);
  assert.equal(r.status, 200, "Firebase 開発者 + 招待あり → 200");
  assert.deepEqual(await r.json(), { ok: true, products: ["study"] });
  assert.ok(calls.includes("https://api.resend.com/emails"), "Resend に送る");
  assert.ok(calls.includes(`${FS}/config/developers`), "Firestore で developers を読む（今までどおり）");
}
{
  const r = await post(FB_TOKEN_NOT_DEV);
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, "not-developer");
}
{
  const r = await post(FB_TOKEN_NO_INVITE);
  assert.equal(r.status, 404);
  assert.equal((await r.json()).error, "not-invited");
}
{
  // トークンが無い・形が壊れている（Firestore の 401 になる）→ 401 signed-out
  assert.equal((await post("")).status, 401);
  const r = await post("not-a-jwt");
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, "signed-out");
}

// ---------- dual verify: 新 Auth の ES256 アクセストークン ----------
{
  calls.length = 0;
  const r = await post(await authTok());
  assert.equal(r.status, 403, "新 Auth のトークンは developers 判定を新 API に移すまで拒否");
  assert.equal((await r.json()).error, "not-developer");
  assert.equal(calls.includes("https://api.resend.com/mails"), false);
  assert.equal(calls.filter((u) => u === "https://api.resend.com/emails").length, 0, "メールは送らない");
  assert.equal(calls.includes(`${FS}/config/developers`), false, "ES256 のトークンで Firestore を読まない");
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

console.log("admin invite-mail: all tests passed");
