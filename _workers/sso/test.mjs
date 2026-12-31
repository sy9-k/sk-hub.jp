// node _workers/sso/test.mjs  （鍵を作り、Firebase・Google への問い合わせを差し替えて、/exchange の振る舞いを確かめる）
import crypto from "node:crypto";
import assert from "node:assert/strict";
import worker from "./src/worker.js";
import { signJwt, publicJwksList } from "../auth/src/jwt.js";

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs8", format: "pem" });
const env = {
  FIREBASE_API_KEY: "test-key", FIREBASE_PROJECT: "proj", SA_EMAIL: "sa@proj.iam.gserviceaccount.com",
  // シークレットに \n の文字のまま入っていた場合も読めること
  SA_PRIVATE_KEY: pem.split("\n").join("\\n"),
  INTERNAL_KEY: "test-internal-key"
};

// 新 Auth（auth.sk-hub.jp）の ES256 トークンを模す署名鍵（dual verify のテスト用）
const ecJwk = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
const authSigningJwk = { ...ecJwk, kid: "auth-kid-1", alg: "ES256", use: "sig" };
const AUTH_JWKS_URL = "https://jwks.test/auth";
const authEnv = { ...env, AUTH_SIGNING_JWK: JSON.stringify(authSigningJwk), AUTH_JWKS_URL };
const nowSec = Math.floor(Date.now() / 1000);
const b64url = (s) => Buffer.from(s).toString("base64url");
const authPayload = (over = {}) => ({
  iss: "https://auth.sk-hub.jp", aud: "sk-hub", sub: "uid-1", iat: nowSec, exp: nowSec + 900, auth_time: nowSec,
  token_use: "access", sid: "sid-1", email: "sakuei@example.com", email_verified: true, login_provider: "google",
  sso: true, google: true, ...over
});
const authToken = (over = {}) => signJwt(authEnv, authPayload(over));

let users = {
  good: { localId: "uid-1" }, off: { localId: "uid-2", disabled: true }, noacct: { localId: "uid-3" },
  // 本物のログインが Google の人（招待制のプロダクトを開ける）。メールアドレスは大文字小文字を混ぜて、小文字にして載せることを見る
  google: { localId: "uid-1", email: "Sakuei@Example.com", emailVerified: true, providerUserInfo: [{ providerId: "password" }, { providerId: "google.com" }] },
  // Google 以外（LINE など）の人（招待制のプロダクトは開けない）
  line: { localId: "uid-1", email: "sakuei@example.com", emailVerified: true, providerUserInfo: [{ providerId: "line.com" }] },
  // Google だがメールアドレスを確かめていない人
  unverified: { localId: "uid-1", email: "sakuei@example.com", emailVerified: false, providerUserInfo: [{ providerId: "google.com" }] }
};
let accounts = new Set(["uid-1", "uid-2"]);
const calls = [];
let firestoreCalls = 0;
let internalKeyOk = true;
globalThis.fetch = async (url, init) => {
  url = String(url);
  calls.push(url);
  if (url === AUTH_JWKS_URL) return new Response(JSON.stringify({ keys: await publicJwksList(authEnv) }), { headers: { "Cache-Control": "public, max-age=300" } });
  if (url.startsWith("https://identitytoolkit.googleapis.com/v1/accounts:lookup")) {
    const { idToken } = JSON.parse(init.body);
    const u = users[idToken];
    if (!u) return new Response(JSON.stringify({ error: { message: "INVALID_ID_TOKEN" } }), { status: 400 });
    return new Response(JSON.stringify({ users: [u] }));
  }
  if (url === "https://oauth2.googleapis.com/token") return new Response(JSON.stringify({ access_token: "at", expires_in: 3600 }));
  if (url.startsWith("https://firestore.googleapis.com/")) { firestoreCalls++; throw new Error("firestore should not be called"); }
  if (url.startsWith("https://data.sk-hub.jp/internal/accounts/")) {
    const key = init && init.headers && typeof init.headers.get === "function" ? init.headers.get("X-Internal-Key") : null;
    if (key !== "test-internal-key") { internalKeyOk = false; return new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }); }
    const uid = decodeURIComponent(url.split("/internal/accounts/")[1].split("?")[0]);
    const account = accounts.has(uid) ? { uid, services: uid === "uid-1" ? { saetab: {} } : {} } : null;
    return new Response(JSON.stringify({ uid, account }));
  }
  throw new Error("unexpected fetch " + url);
};

const call = (init = {}, path = "/exchange") => worker.fetch(new Request("https://sso.sk-hub.jp" + path, init), env);
const post = (token, origin = "https://sk-hub.jp") => call({ method: "POST", headers: { ...(origin ? { Origin: origin } : {}), ...(token ? { Authorization: "Bearer " + token } : {}) } });

// 正常: 同じ UID のカスタムトークン。署名が検証でき、claims が正しい
let r = await post("good");
assert.equal(r.status, 200);
assert.equal(r.headers.get("access-control-allow-origin"), "https://sk-hub.jp");
assert.equal(r.headers.get("cache-control"), "no-store");
const { token } = await r.json();
const [h, b, s] = token.split(".");
assert.ok(crypto.verify("sha256", Buffer.from(h + "." + b), publicKey, Buffer.from(s, "base64url")), "署名");
const claims = JSON.parse(Buffer.from(b, "base64url"));
assert.equal(claims.uid, "uid-1");
assert.equal(claims.iss, env.SA_EMAIL);
assert.equal(claims.sub, env.SA_EMAIL);
assert.equal(claims.aud, "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit");
assert.deepEqual(claims.claims, { sso: true });
assert.ok(claims.exp - claims.iat <= 3600);
assert.equal(JSON.parse(Buffer.from(h, "base64url")).alg, "RS256");

// 本物のログインが Google でメールアドレスが確認済みのとき: 招待制のプロダクト用に、google・email（小文字）・email_verified も載せる
const claimsOf = async (which) => JSON.parse(Buffer.from((await (await post(which)).json()).token.split(".")[1], "base64url")).claims;
assert.deepEqual(await claimsOf("google"), { sso: true, google: true, email: "sakuei@example.com", email_verified: true });
// Google 以外のログイン・メールアドレスを確かめていないときは載せない（招待制のプロダクトは開けない）
assert.deepEqual(await claimsOf("line"), { sso: true });
assert.deepEqual(await claimsOf("unverified"), { sso: true });

// サブドメインのブランドサイト（yeorm・obang）も /exchange を呼べる（CORS もそのサイトに返す）
for (const o of ["https://yeorm.sk-hub.jp", "https://obang.sk-hub.jp"]) {
  r = await post("good", o);
  assert.equal(r.status, 200, o);
  assert.equal(r.headers.get("access-control-allow-origin"), o);
  r = await call({ method: "OPTIONS", headers: { Origin: o, "Access-Control-Request-Method": "POST" } });
  assert.equal(r.status, 204, o);
  assert.equal(r.headers.get("access-control-allow-origin"), o);
}

// 使えないトークン・無効化・アカウント未登録
r = await post("bad"); assert.equal(r.status, 401); assert.equal((await r.json()).error, "invalid-token");
r = await post("off"); assert.equal(r.status, 403); assert.equal((await r.json()).error, "disabled");
r = await post("noacct"); assert.equal(r.status, 404); assert.equal((await r.json()).error, "no-account");
r = await post(""); assert.equal(r.status, 401);

// Origin: 許可していないもの・ないものは断る（CORS ヘッダーも付けない）
for (const o of ["https://evil.example", "https://sk-hub.jp.evil.example", "http://sk-hub.jp", "https://account.sk-hub.jp", "https://yeorm.sk-hub.jp.evil.example", "http://yeorm.sk-hub.jp", "https://obang.sk-hub.jp.evil.example", ""]) {
  r = await post("good", o);
  assert.equal(r.status, 403, o);
  assert.equal(r.headers.get("access-control-allow-origin"), null, o);
}

// プリフライト
r = await call({ method: "OPTIONS", headers: { Origin: "https://sk-hub.jp", "Access-Control-Request-Method": "POST" } });
assert.equal(r.status, 204);
assert.equal(r.headers.get("access-control-allow-origin"), "https://sk-hub.jp");
assert.match(r.headers.get("access-control-allow-headers"), /Authorization/);
r = await call({ method: "OPTIONS", headers: { Origin: "https://evil.example" } }); assert.equal(r.status, 403);

// /grant（Search3958 など、別のサイトに SK Hub ID のログインを渡す）。呼べるのは account.sk-hub.jp だけ
const grant = (token, rp, origin = "https://account.sk-hub.jp", body) => call({
  method: "POST",
  headers: { ...(origin ? { Origin: origin } : {}), ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" },
  body: body === undefined ? JSON.stringify({ rp }) : body
}, "/grant");
r = await grant("good", "https://search3958.github.io");
assert.equal(r.status, 200);
assert.equal(r.headers.get("access-control-allow-origin"), "https://account.sk-hub.jp");
{
  const [gh, gb, gs] = (await r.json()).token.split(".");
  assert.ok(crypto.verify("sha256", Buffer.from(gh + "." + gb), publicKey, Buffer.from(gs, "base64url")), "grant の署名");
  const gc = JSON.parse(Buffer.from(gb, "base64url"));
  assert.equal(gc.uid, "uid-1");
  assert.deepEqual(gc.claims, { sso: true, rp: "https://search3958.github.io" });
}
// service: 連携しているアプリだけ。していない・一覧にないものは断る
const grantSvc = (service) => call({ method: "POST", headers: { Origin: "https://account.sk-hub.jp", Authorization: "Bearer good", "Content-Type": "application/json" }, body: JSON.stringify({ rp: "https://search3958.github.io", service }) }, "/grant");
r = await grantSvc("saetab"); assert.equal(r.status, 200);
assert.deepEqual(JSON.parse(Buffer.from((await r.json()).token.split(".")[1], "base64url")).claims, { sso: true, rp: "https://search3958.github.io", service: "saetab" });
r = await grantSvc("toolbox"); assert.equal(r.status, 403); assert.equal((await r.json()).error, "not-connected"); // 記録メモは Toolbox と連携してログインする
r = await grantSvc("girog"); assert.equal(r.status, 400); // 記録メモ専用の連携は、もうない
// rp: 一覧にないもの・部分一致・なし・壊れた中身は断る（完全一致だけ）
for (const rp of ["https://evil.example", "https://search3958.github.io.evil.example", "http://search3958.github.io", "https://search3958.github.io/", "https://sk-hub.jp", "https://yeorm.sk-hub.jp", "https://obang.sk-hub.jp", "", undefined]) {
  r = await grant("good", rp); assert.equal(r.status, 400, String(rp));
}
r = await grant("good", "", "https://account.sk-hub.jp", "not json"); assert.equal(r.status, 400);
// Origin: account.sk-hub.jp 以外は断る（sk-hub.jp からも、RP のサイトからも呼べない）
for (const o of ["https://sk-hub.jp", "https://yeorm.sk-hub.jp", "https://obang.sk-hub.jp", "https://search3958.github.io", "https://evil.example", "https://account.sk-hub.jp.evil.example", ""]) {
  r = await grant("good", "https://search3958.github.io", o);
  assert.equal(r.status, 403, o);
  assert.equal(r.headers.get("access-control-allow-origin"), null, o);
}
r = await grant("bad", "https://search3958.github.io"); assert.equal(r.status, 401);
r = await grant("off", "https://search3958.github.io"); assert.equal(r.status, 403);
r = await grant("noacct", "https://search3958.github.io"); assert.equal(r.status, 404);
r = await grant("", "https://search3958.github.io"); assert.equal(r.status, 401);
r = await call({ method: "OPTIONS", headers: { Origin: "https://account.sk-hub.jp" } }, "/grant"); assert.equal(r.status, 204);
r = await call({ method: "OPTIONS", headers: { Origin: "https://sk-hub.jp" } }, "/grant"); assert.equal(r.status, 403);
// /exchange は、account.sk-hub.jp からは呼べないまま
r = await post("good", "https://account.sk-hub.jp"); assert.equal(r.status, 403);

// そのほか
r = await call({ method: "GET" }); assert.equal(r.status, 405, "GET は断る");
r = await call({}, "/health"); assert.equal(r.status, 200);
r = await call({}, "/nope"); assert.equal(r.status, 404);

// ---------- dual verify（Step 2）: 新 Auth の ES256 トークンも受け付ける ----------
const postAuth = (token, origin = "https://sk-hub.jp") => worker.fetch(new Request("https://sso.sk-hub.jp/exchange", {
  method: "POST", headers: { ...(origin ? { Origin: origin } : {}), ...(token ? { Authorization: "Bearer " + token } : {}) }
}), authEnv);
const claimsOfAuth = async (token) => JSON.parse(Buffer.from((await (await postAuth(token)).json()).token.split(".")[1], "base64url"));

// 新 Auth の Google ログイン（メール確認済み）: 同じ uid のカスタムトークンに google・email・email_verified が載る
{
  const lookupCallsBefore = calls.filter((u) => u.includes("accounts:lookup")).length;
  const r = await postAuth(await authToken());
  assert.equal(r.status, 200);
  assert.equal(calls.filter((u) => u.includes("accounts:lookup")).length, lookupCallsBefore, "新 Auth のトークンで accounts:lookup を呼ばない");
  const c = await claimsOfAuth(await authToken());
  assert.equal(c.uid, "uid-1");
  assert.deepEqual(c.claims, { sso: true, google: true, email: "sakuei@example.com", email_verified: true });
}
// 新 Auth の SK Hub ID（hub_id）ログイン: google は載せない（招待制のプロダクトは開けない）
assert.deepEqual((await claimsOfAuth(await authToken({ login_provider: "hub_id", google: false }))).claims, { sso: true });
// 新 Auth の Google でもメール未確認なら google を載せない
assert.deepEqual((await claimsOfAuth(await authToken({ email_verified: false, google: false }))).claims, { sso: true });
// 新 Auth の GitHub ログイン: google は載せない
assert.deepEqual((await claimsOfAuth(await authToken({ login_provider: "github", google: false }))).claims, { sso: true });
// アカウント未登録（accounts/{uid} なし）は 404 no-account
assert.equal((await postAuth(await authToken({ sub: "uid-3" }))).status, 404);
// 不正・改ざん・期限切れ・別鍵・aud 違い・refresh 用・alg none は 401 invalid-token
{
  const good = await authToken();
  const [h, b, s] = good.split(".");
  const tampered = b64url(JSON.stringify({ ...JSON.parse(Buffer.from(b, "base64url").toString()), sub: "uid-1", email_verified: false }));
  const otherKeyEnv = { ...authEnv, AUTH_SIGNING_JWK: JSON.stringify({ ...crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" }), kid: "auth-kid-1", alg: "ES256", use: "sig" }) };
  for (const bad of [
    `${h}.${tampered}.${s}`,
    await authToken({ iat: nowSec - 3600, exp: nowSec - 1 }),
    await signJwt(otherKeyEnv, authPayload()),
    await authToken({ aud: "other" }),
    await authToken({ token_use: "refresh" }),
    `${b64url(JSON.stringify({ alg: "none", typ: "JWT", kid: "auth-kid-1" }))}.${b}.`
  ]) {
    const r = await postAuth(bad);
    assert.equal(r.status, 401, "bad ES256 token");
    assert.equal((await r.json()).error, "invalid-token");
  }
}
// 新 Auth のトークンでも Origin 制限は同じ（/grant は account.sk-hub.jp だけ、/exchange は account.sk-hub.jp から 403）
assert.equal((await postAuth(await authToken(), "https://account.sk-hub.jp")).status, 403);
assert.equal((await postAuth(await authToken(), "https://evil.example")).status, 403);

// 回数制限
const limited = { ...env, RATE_LIMIT: { limit: async () => ({ success: false }) } };
r = await worker.fetch(new Request("https://sso.sk-hub.jp/exchange", { method: "POST", headers: { Origin: "https://sk-hub.jp", Authorization: "Bearer good" } }), limited);
assert.equal(r.status, 429);

// Phase 5-A: Firestore / oauth2 token は呼ばない（内部 API 経由）
assert.equal(calls.filter((u) => u === "https://oauth2.googleapis.com/token").length, 0);
assert.equal(firestoreCalls, 0);
assert.equal(internalKeyOk, true);

console.log("sso worker: all tests passed");
