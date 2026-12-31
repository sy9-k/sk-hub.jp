// node _workers/hub-id/test.mjs
// SK Hub ID × SK Hub Account の判定ロジック（Phase 1 の土台）を確かめる。外部通信なし。
import assert from "node:assert/strict";
import crypto from "node:crypto";
import worker from "./src/worker.js";
import { signJwt as signAuthJwt, publicJwksList as authPublicJwksList } from "../auth/src/jwt.js";
import {
  HUB_ID_KIND, IDENTITY_STATUS, HUB_ID_PASSWORD_MIN, HUB_ID_PASSWORD_MAX,
  normalizeEmail, isValidEmail, isValidUid, passwordPolicyProblem, identityDocId, newIdentityDoc,
  classifyFirebaseToken, isHubIdCredential, resolveHubIdSignIn, hubIdPostLoginDestination, POST_LOGIN_DESTINATIONS,
  linkIdentityToAccount, unlinkIdentityFromAccount,
  hubIdGrantClaims, inviteEligible, publicIdentityView, isLegacyOf8Token, IDENTITY_KINDS
} from "./src/identity-core.js";

// メールアドレス
assert.equal(normalizeEmail("  Sakuei@Example.COM "), "sakuei@example.com");
assert.equal(isValidEmail("sakuei@example.com"), true);
assert.equal(isValidEmail("not-an-email"), false);
assert.equal(isValidEmail("a@b"), false);
assert.equal(isValidEmail(""), false);

// UID（Firestore のドキュメント ID）
assert.equal(isValidUid("uid-1"), true);
assert.equal(isValidUid("a/b"), false);
assert.equal(isValidUid("."), false);
assert.equal(isValidUid(".."), false);
assert.equal(isValidUid("__x__"), false);
assert.equal(isValidUid(""), false);
assert.throws(() => identityDocId("bad/id"), TypeError);

// パスワードの条件
assert.equal(passwordPolicyProblem("", "a@example.com"), "required");
assert.equal(passwordPolicyProblem("short", "a@example.com"), "too-short");
assert.equal(passwordPolicyProblem("x".repeat(HUB_ID_PASSWORD_MAX + 1)), "too-long");
assert.equal(passwordPolicyProblem("Sakuei@example.com", "sakuei@example.com"), "same-as-email");
assert.equal(passwordPolicyProblem("correct-horse", "sakuei@example.com"), "");
assert.ok(HUB_ID_PASSWORD_MIN >= 8);

// SK Hub ID のドキュメント
const now = "2026-12-20T00:00:00Z";
const base = newIdentityDoc({ identityUid: "id-1", email: " Sakuei@Example.com ", emailVerified: true, now });
assert.deepEqual(base, {
  kind: HUB_ID_KIND, email: "sakuei@example.com", emailVerified: true, accountUid: null,
  status: IDENTITY_STATUS.ACTIVE, createdAt: now, updatedAt: now, lastSignInAt: null
});
assert.throws(() => newIdentityDoc({ identityUid: "id-1", email: "bad", now }), TypeError);

// Firebase ID トークンの種類の判定
assert.equal(classifyFirebaseToken({ firebase: { sign_in_provider: "password" }, email: "A@Example.com", email_verified: true }).kind, "hub_id");
assert.equal(classifyFirebaseToken({ firebase: { sign_in_provider: "password" }, email: "a@example.com" }).isHubId, true);
assert.equal(classifyFirebaseToken({ firebase: { sign_in_provider: "google.com" }, email_verified: true }).kind, "google");
assert.equal(classifyFirebaseToken({ firebase: { sign_in_provider: "github.com" } }).kind, "github");
assert.equal(classifyFirebaseToken({ firebase: { sign_in_provider: "custom" }, skLogin: "line" }).kind, "line");
assert.equal(classifyFirebaseToken({ firebase: { sign_in_provider: "custom" }, skLogin: "kakao" }).kind, "kakao");
assert.equal(classifyFirebaseToken({ firebase: { sign_in_provider: "custom" }, skLogin: "passkey" }).kind, "passkey");
assert.equal(classifyFirebaseToken({ firebase: { sign_in_provider: "custom" }, skLogin: "of8" }).kind, "of8");
// 0F8 は切り離す。これから使う種類には入れないが、旧トークンは誤判定しないよう of8 と分かる
assert.equal(IDENTITY_KINDS.includes("of8"), false);
assert.equal(isLegacyOf8Token({ firebase: { sign_in_provider: "custom" }, skLogin: "of8" }), true);
assert.equal(isLegacyOf8Token({ firebase: { sign_in_provider: "password" }, email_verified: true }), false);
assert.equal(classifyFirebaseToken({ firebase: { sign_in_provider: "custom" }, sso: true }).kind, "sso");
assert.equal(classifyFirebaseToken({ firebase: { sign_in_provider: "custom" }, sso: true, hub_id: true }).kind, "hub_id");
assert.equal(classifyFirebaseToken({ firebase: { sign_in_provider: "anonymous" } }).kind, "anonymous");
assert.equal(classifyFirebaseToken({}).kind, "unknown");

// メール＋パスワードでも未確認は SK Hub ID の資格情報として認めない
assert.equal(isHubIdCredential({ provider: "password", emailVerified: true }), true);
assert.equal(isHubIdCredential({ provider: "password", emailVerified: false }), false);
assert.equal(isHubIdCredential({ provider: "google.com", emailVerified: true }), false);

// ログイン時の判定（設計 3.3 の A〜D）
assert.deepEqual(resolveHubIdSignIn({ identity: null }), { action: "provision-identity" });
const unverified = { ...base, emailVerified: false };
assert.deepEqual(resolveHubIdSignIn({ identity: unverified, matchingAccountUid: "sk-1" }), { action: "verify-email" });
const disabled = { ...base, status: IDENTITY_STATUS.DISABLED };
assert.deepEqual(resolveHubIdSignIn({ identity: disabled }), { action: "deny", reason: "disabled" });
const linked = { ...base, accountUid: "sk-1" };
assert.deepEqual(resolveHubIdSignIn({ identity: linked, accountExists: true }), { action: "sign-in", accountUid: "sk-1" });
assert.deepEqual(resolveHubIdSignIn({ identity: linked, accountExists: false }), { action: "relink", accountUid: "sk-1" });
// 未紐付け・同じメールの既存アカウントあり → 既定は「既存の方法でログインして紐付け」
assert.deepEqual(resolveHubIdSignIn({ identity: base, matchingAccountUid: "sk-1" }), { action: "link-needed", accountUid: "sk-1" });
assert.deepEqual(resolveHubIdSignIn({ identity: base, matchingAccountUid: "sk-1", linkPolicy: "auto-link" }), { action: "link-and-sign-in", accountUid: "sk-1" });
// 未紐付け・既存アカウントなし → 新規作成
assert.deepEqual(resolveHubIdSignIn({ identity: base }), { action: "create-account" });

// 統合ログイン後の遷移（2026-12-20 15:33 の指示）
//   連携済み → SK Hub Account の画面（"account"）
//   未連携 → SK Hub ID の画面（"hub-id"。連携の案内を含む）
assert.equal(POST_LOGIN_DESTINATIONS.ACCOUNT, "account");
assert.equal(POST_LOGIN_DESTINATIONS.HUB_ID, "hub-id");
assert.deepEqual(hubIdPostLoginDestination(resolveHubIdSignIn({ identity: linked, accountExists: true })), { destination: "account", accountUid: "sk-1" });
// auto-link で紐付いてサインインできたときも SK Hub Account の画面へ
assert.deepEqual(hubIdPostLoginDestination(resolveHubIdSignIn({ identity: base, matchingAccountUid: "sk-1", linkPolicy: "auto-link" })), { destination: "account", accountUid: "sk-1" });
// 未連携（同じメールの既存 SK Hub Account がある）→ SK Hub ID の画面へ（連携の案内）
assert.deepEqual(hubIdPostLoginDestination(resolveHubIdSignIn({ identity: base, matchingAccountUid: "sk-1" })), { destination: "hub-id", reason: "link-needed", accountUid: "sk-1" });
// 未連携（SK Hub Account はまだない）→ SK Hub ID の画面へ（新規作成の案内）
assert.deepEqual(hubIdPostLoginDestination(resolveHubIdSignIn({ identity: base })), { destination: "hub-id", reason: "create-account" });
// 初回・メール未確認 → SK Hub ID の画面へ
assert.deepEqual(hubIdPostLoginDestination(resolveHubIdSignIn({ identity: null })), { destination: "hub-id", reason: "provision-identity" });
assert.deepEqual(hubIdPostLoginDestination(resolveHubIdSignIn({ identity: unverified })), { destination: "hub-id", reason: "verify-email" });
// 対応表はあるが本体がない → 連携のし直し（SK Hub ID の画面へ）
assert.deepEqual(hubIdPostLoginDestination(resolveHubIdSignIn({ identity: linked, accountExists: false })), { destination: "hub-id", reason: "relink", accountUid: "sk-1" });
// 無効化・不正な入力 → ログインさせない
assert.deepEqual(hubIdPostLoginDestination(resolveHubIdSignIn({ identity: disabled })), { destination: "deny", reason: "disabled" });
assert.deepEqual(hubIdPostLoginDestination(null), { destination: "deny", reason: "unknown" });

// 紐付け（メール確認済みのときだけ）
const linkedDoc = linkIdentityToAccount(base, "sk-1", "2026-12-20T01:00:00Z");
assert.equal(linkedDoc.accountUid, "sk-1");
assert.equal(linkedDoc.lastSignInAt, "2026-12-20T01:00:00Z");
assert.throws(() => linkIdentityToAccount(unverified, "sk-1"), /email-unverified/);
assert.throws(() => linkIdentityToAccount(base, "bad/uid"), TypeError);

// 解除（ほかのログイン方法が残っているときだけ）
assert.deepEqual(unlinkIdentityFromAccount(base), { ok: false, reason: "not-linked" });
assert.deepEqual(unlinkIdentityFromAccount(linkedDoc, { otherLoginCount: 0 }), { ok: false, reason: "last-login" });
const unlinked = unlinkIdentityFromAccount(linkedDoc, { otherLoginCount: 1, now: "2026-12-20T02:00:00Z" });
assert.equal(unlinked.ok, true);
assert.equal(unlinked.identity.accountUid, null);
assert.equal(unlinked.identity.updatedAt, "2026-12-20T02:00:00Z");

// SK Hub Account のカスタムトークンのクレーム
assert.deepEqual(hubIdGrantClaims({ email: "Sakuei@Example.com", emailVerified: true }), {
  sso: true, hub_id: true, email: "sakuei@example.com", email_verified: true
});
assert.throws(() => hubIdGrantClaims({ email: "sakuei@example.com", emailVerified: false }), /email-unverified/);

// 招待制（現状は Google 限定）。SK Hub ID のクレームは今のルールでは通らない
assert.equal(inviteEligible({ firebase: { sign_in_provider: "google.com" }, email_verified: true }), true);
assert.equal(inviteEligible({ firebase: { sign_in_provider: "custom" }, sso: true, google: true, email_verified: true }), true);
assert.equal(inviteEligible({ ...hubIdGrantClaims({ email: "sakuei@example.com", emailVerified: true }), firebase: { sign_in_provider: "custom" } }), false);
assert.equal(inviteEligible({ firebase: { sign_in_provider: "password" }, email_verified: true }), false);

// 表示用（accountUid は出さない）
assert.deepEqual(publicIdentityView(linkedDoc), {
  kind: HUB_ID_KIND, email: "sakuei@example.com", emailVerified: true, linked: true, lastSignInAt: "2026-12-20T01:00:00Z"
});
assert.equal(publicIdentityView(null), null);

console.log("hub-id identity-core: all tests passed");

// ---------- broker Worker（src/worker.js）のテスト ----------
// 鍵を作り、Google の公開鍵（JWKS）・Firebase・data.sk-hub.jp 内部 API への問い合わせを差し替えて確かめる（外部通信なし）
{
  const saPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const saPem = saPair.privateKey.export({ type: "pkcs8", format: "pem" });
  const idPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const wrongPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const idJwk = { ...idPair.publicKey.export({ format: "jwk" }), kid: "test-kid", alg: "RS256", use: "sig" };

  const wEnv = {
    FIREBASE_API_KEY: "test-key", FIREBASE_PROJECT: "proj", SA_EMAIL: "sa@proj.iam.gserviceaccount.com",
    SA_PRIVATE_KEY: saPem.split("\n").join("\\n"), // シークレットに \n の文字のまま入っていても読めること
    INTERNAL_KEY: "test-internal-key"
  };

  // dual verify（Step 2）: 新 Auth（auth.sk-hub.jp）の ES256 トークンを模す署名鍵
  const authEcJwk = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
  const authSigningJwk = { ...authEcJwk, kid: "auth-kid-1", alg: "ES256", use: "sig" };
  const AUTH_JWKS_URL = "https://jwks.test/auth";
  const authEnv = { ...wEnv, AUTH_SIGNING_JWK: JSON.stringify(authSigningJwk), AUTH_JWKS_URL };
  const nowAuthSec = Math.floor(Date.now() / 1000);
  const authPayload = (over = {}) => ({
    iss: "https://auth.sk-hub.jp", aud: "sk-hub", sub: "es256-hub-1", iat: nowAuthSec, exp: nowAuthSec + 900, auth_time: nowAuthSec,
    token_use: "access", sid: "sid-1", email: "es256@example.com", email_verified: true, login_provider: "hub_id",
    hub_id: true, sso: true, ...over
  });
  const authTok = (over = {}) => signAuthJwt(authEnv, authPayload(over));

  const b64u = (buf) => Buffer.from(buf).toString("base64url");
  function signJwtRS256(payload, { kid = "test-kid", key = idPair.privateKey } = {}) {
    const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
    const body = b64u(JSON.stringify(payload));
    const sig = crypto.sign("sha256", Buffer.from(`${head}.${body}`), key);
    return `${head}.${body}.${b64u(sig)}`;
  }
  function payloadOf({ uid, email = "sakuei@example.com", provider = "password", emailVerified = true, ...rest } = {}) {
    const nowSec = Math.floor(Date.now() / 1000);
    return {
      iss: "https://securetoken.google.com/proj", aud: "proj", iat: nowSec, exp: nowSec + 3600, auth_time: nowSec,
      sub: uid, user_id: uid, email, email_verified: emailVerified,
      firebase: { sign_in_provider: provider, identities: { email: [email] } },
      ...rest
    };
  }
  const hubTok = (uid, over = {}) => signJwtRS256(payloadOf({ uid, ...over }));
  const acctTok = (uid, over = {}) => signJwtRS256(payloadOf({ uid, email: "acct@example.com", provider: "google.com", ...over }));

  // data.sk-hub.jp 内部 API（hub_identities・accounts）と Firebase Auth の代わりのメモリ
  const identities = new Map(); // identity_uid -> 素の identity（時刻は ms）
  const accounts = new Set();
  const fbUsers = new Map(); // uid -> { providers, disabled }
  let jwksFetches = 0;
  let firestoreCalls = 0;
  let internalKeyOk = true;
  const SEED_MS = Date.parse("2026-12-20T00:00:00.000Z");

  function seedIdentity(uid, { accountUid = null, email = "sakuei@example.com", status = "active" } = {}) {
    identities.set(uid, {
      identityUid: uid, kind: "hub_id", email, emailVerified: true,
      accountUid, status, createdAt: SEED_MS, updatedAt: SEED_MS, lastSignInAt: null
    });
  }

  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    if (url === AUTH_JWKS_URL) return new Response(JSON.stringify({ keys: await authPublicJwksList(authEnv) }), { headers: { "Cache-Control": "public, max-age=300" } });
    if (url === "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com") {
      jwksFetches++;
      return new Response(JSON.stringify({ keys: [idJwk] }), { headers: { "Cache-Control": "public, max-age=3600" } });
    }
    if (url === "https://oauth2.googleapis.com/token") return new Response(JSON.stringify({ access_token: "at", expires_in: 3600 }));
    if (url.startsWith("https://identitytoolkit.googleapis.com/v1/accounts:lookup")) {
      let uid = "";
      try { uid = JSON.parse(Buffer.from(JSON.parse(init.body).idToken.split(".")[1], "base64url")).sub; } catch (e) { /* 不正なら下で null */ }
      const u = fbUsers.get(uid);
      if (!u) return new Response(JSON.stringify({ error: { message: "INVALID_ID_TOKEN" } }), { status: 400 });
      return new Response(JSON.stringify({ users: [{ localId: uid, disabled: !!u.disabled, providerUserInfo: (u.providers || []).map((providerId) => ({ providerId })) }] }));
    }
    // 管理 API（サービスアカウントのアクセストークン）: /create-account の重複チェックで email 指定で呼ぶ
    if (url.startsWith("https://identitytoolkit.googleapis.com/v1/projects/proj/accounts:lookup")) {
      const b = JSON.parse(init.body || "{}");
      const emails = Array.isArray(b.email) ? b.email.map((x) => String(x).toLowerCase()) : [];
      const users = [];
      for (const [uid, u] of fbUsers) {
        if (u.email && emails.includes(String(u.email).toLowerCase())) {
          users.push({ localId: uid, email: u.email, disabled: !!u.disabled, providerUserInfo: (u.providers || []).map((providerId) => ({ providerId })) });
        }
      }
      return new Response(JSON.stringify({ users }));
    }
    if (url.startsWith("https://firestore.googleapis.com/")) { firestoreCalls++; throw new Error("firestore should not be called"); }
    if (url.startsWith("https://data.sk-hub.jp/internal/")) {
      const key = init.headers && typeof init.headers.get === "function" ? init.headers.get("X-Internal-Key") : (init.headers && init.headers["X-Internal-Key"]);
      if (key !== "test-internal-key") { internalKeyOk = false; return new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }); }
      const u = new URL(url);
      const method = (init.method || "GET").toUpperCase();
      let m;
      if (u.pathname === "/internal/identities" && method === "GET") {
        const email = (u.searchParams.get("email") || "").toLowerCase();
        const list = [...identities.values()].filter((x) => x.email === email);
        return new Response(JSON.stringify({ identities: list }));
      }
      if ((m = /^\/internal\/identities\/([^/]+)$/.exec(u.pathname))) {
        const id = decodeURIComponent(m[1]);
        if (method === "GET") {
          const it = identities.get(id);
          return it ? new Response(JSON.stringify({ identityUid: id, identity: it })) : new Response(JSON.stringify({ identityUid: id, identity: null }));
        }
        if (method === "PUT") {
          const b = JSON.parse(init.body || "{}");
          const cur = identities.get(id) || {};
          const view = {
            identityUid: id, kind: b.kind ?? cur.kind ?? "hub_id", email: b.email ?? cur.email ?? "",
            emailVerified: b.emailVerified ?? cur.emailVerified ?? false, accountUid: ("accountUid" in b ? b.accountUid : (cur.accountUid ?? null)),
            status: b.status ?? cur.status ?? "active", createdAt: b.createdAt ?? cur.createdAt ?? null,
            updatedAt: Date.now(), lastSignInAt: b.lastSignInAt ?? cur.lastSignInAt ?? null
          };
          identities.set(id, view);
          return new Response(JSON.stringify({ identityUid: id, identity: view }));
        }
        if (method === "DELETE") {
          if (!identities.delete(id)) return new Response(JSON.stringify({ error: "not-found" }), { status: 404 });
          return new Response(JSON.stringify({ ok: true, deleted: true }));
        }
      }
      if ((m = /^\/internal\/accounts\/([^/]+)$/.exec(u.pathname))) {
        const id = decodeURIComponent(m[1]);
        return new Response(JSON.stringify({ uid: id, account: accounts.has(id) ? { uid: id } : null }));
      }
      throw new Error("unexpected data path " + method + " " + u.pathname);
    }
    throw new Error("unexpected fetch " + url);
  };

  const call = (path, { method = "POST", origin, token, body, env = wEnv } = {}) => worker.fetch(new Request("https://hub-id.sk-hub.jp" + path, {
    method,
    headers: {
      ...(origin ? { Origin: origin } : {}),
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {})
    },
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {})
  }), env);

  const O1 = "https://sk-hub.jp";
  const O2 = "https://account.sk-hub.jp";
  let r;

  // GET / と /health・不明なパス・GET は断る
  r = await call("/", { method: "GET" });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, service: "sk-hub-id" });
  r = await call("/health", { method: "GET" }); assert.equal(r.status, 200);
  r = await call("/nope"); assert.equal(r.status, 404);
  r = await call("/exchange", { method: "GET", origin: O1 }); assert.equal(r.status, 405);

  // Origin: 許可したものだけ CORS を返す。許可外は 403（CORS ヘッダーなし）。Origin なし（curl など）は CORS ヘッダーなしで通す
  r = await call("/exchange", { origin: O1 });
  assert.equal(r.status, 401);
  assert.equal(r.headers.get("access-control-allow-origin"), O1);
  assert.equal(r.headers.get("cache-control"), "no-store");
  r = await call("/exchange", { origin: O2 });
  assert.equal(r.headers.get("access-control-allow-origin"), O2);
  r = await call("/exchange", { method: "OPTIONS", origin: O1 });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get("access-control-allow-origin"), O1);
  assert.match(r.headers.get("access-control-allow-headers"), /Authorization/);
  for (const bad of ["https://evil.example", "https://sk-hub.jp.evil.example", "http://sk-hub.jp", "https://account.sk-hub.jp.evil.example"]) {
    r = await call("/exchange", { method: "OPTIONS", origin: bad });
    assert.equal(r.status, 403, bad);
    assert.equal(r.headers.get("access-control-allow-origin"), null, bad);
    r = await call("/exchange", { origin: bad, token: "x" });
    assert.equal(r.status, 403, bad);
    assert.equal(r.headers.get("access-control-allow-origin"), null, bad);
  }
  // Origin なしの curl（デプロイ確認の形）: トークンが不正なら 401
  r = await call("/exchange", { token: "invalid" });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, "invalid-token");
  r = await call("/exchange", {});
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, "no-token");

  // トークンの検証（署名・aud・iss・期限・sign_in_provider・email_verified）
  const HUB1 = "hub-uid-1";
  const goodHub1 = hubTok(HUB1);
  r = await call("/exchange", { origin: O1, token: goodHub1 }); // 未連携
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { destination: "hub-id", reason: "unlinked" });
  assert.equal(jwksFetches, 1, "公開鍵は使い回す");

  const nowSec = Math.floor(Date.now() / 1000);
  const badTokens = {
    expired: hubTok(HUB1, { exp: nowSec - 1 }),
    futureIat: hubTok(HUB1, { iat: nowSec + 600 }),
    wrongAud: hubTok(HUB1, { aud: "other-project" }),
    wrongIss: hubTok(HUB1, { iss: "https://securetoken.google.com/other-project" }),
    google: hubTok(HUB1, { provider: "google.com" }),
    unverified: hubTok(HUB1, { emailVerified: false }),
    badEmail: hubTok(HUB1, { email: "not-an-email" }),
    wrongSig: signJwtRS256(payloadOf({ uid: HUB1 }), { key: wrongPair.privateKey }),
    algNone: `${b64u(JSON.stringify({ alg: "none", typ: "JWT", kid: "test-kid" }))}.${b64u(JSON.stringify(payloadOf({ uid: HUB1 })))}.`
  };
  for (const [name, token] of Object.entries(badTokens)) {
    r = await call("/exchange", { token });
    assert.equal(r.status, 401, name);
  }
  // 知らない kid は 1 回だけ鍵を取り直す（鍵が回った直後のため）。それでもなければ 401
  r = await call("/exchange", { token: signJwtRS256(payloadOf({ uid: HUB1 }), { kid: "unknown-kid" }) });
  assert.equal(r.status, 401);
  assert.equal(jwksFetches, 2);
  r = await call("/exchange", { token: goodHub1 });
  assert.equal(r.status, 200);
  assert.equal(jwksFetches, 2, "使える鍵はまた使い回す");

  // ① 対応表 hub_identities/{identity_uid}.accountUid → sk_uid のカスタムトークン
  seedIdentity(HUB1, { accountUid: "sk-1" });
  accounts.add("sk-1");
  r = await call("/exchange", { origin: O1, token: goodHub1 });
  assert.equal(r.status, 200);
  {
    const body = await r.json();
    assert.equal(body.destination, "account");
    const [h, b, s] = body.token.split(".");
    assert.ok(crypto.verify("sha256", Buffer.from(`${h}.${b}`), saPair.publicKey, Buffer.from(s, "base64url")), "カスタムトークンの署名");
    const c = JSON.parse(Buffer.from(b, "base64url"));
    assert.equal(c.uid, "sk-1");
    assert.equal(c.iss, wEnv.SA_EMAIL);
    assert.equal(c.sub, wEnv.SA_EMAIL);
    assert.equal(c.aud, "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit");
    assert.deepEqual(c.claims, { sso: true, hub_id: true, email: "sakuei@example.com", email_verified: true });
    assert.equal(c.exp - c.iat, 3600);
    assert.equal(JSON.parse(Buffer.from(h, "base64url")).alg, "RS256");
    // 招待制（Google 限定）には通らない
    assert.equal(inviteEligible({ ...c.claims, firebase: { sign_in_provider: "custom" } }), false);
  }

  // 対応表はあるが本体の accounts/{sk_uid} がない → relink
  accounts.delete("sk-1");
  r = await call("/exchange", { token: goodHub1 });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { destination: "hub-id", reason: "relink" });
  accounts.add("sk-1");

  // ② accounts/{identity_uid} が実在（既存 SK Hub Account にパスワードを足した人）→ 同じ uid のトークン＋対応表に記録
  const SAME = "acct-with-password";
  accounts.add(SAME);
  const sameTok = hubTok(SAME, { email: "Same@Example.com" });
  r = await call("/exchange", { token: sameTok });
  assert.equal(r.status, 200);
  {
    const body = await r.json();
    assert.equal(body.destination, "account");
    assert.equal(JSON.parse(Buffer.from(body.token.split(".")[1], "base64url")).uid, SAME);
  }
  assert.ok(identities.has(SAME), "対応表にも記録する");
  {
    const f = identities.get(SAME);
    assert.equal(f.kind, "hub_id");
    assert.equal(f.email, "same@example.com");
    assert.equal(f.emailVerified, true);
    assert.equal(f.accountUid, SAME);
    assert.equal(f.status, "active");
    assert.ok(typeof f.createdAt === "number");
    assert.ok(typeof f.updatedAt === "number");
    assert.ok(typeof f.lastSignInAt === "number");
  }
  r = await call("/exchange", { token: sameTok });
  assert.equal(r.status, 200);
  assert.ok((await r.json()).token, "2 回目は対応表で解決する");

  // 無効化した SK Hub ID は断る
  seedIdentity("hub-disabled", { accountUid: "sk-1", status: "disabled" });
  r = await call("/exchange", { token: hubTok("hub-disabled") });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, "disabled");

  // /link: SK Hub Account のセッション＋SK Hub ID の ID トークン → 対応表に保存。別のアカウントに紐付いていれば 409
  const ACCT2 = "sk-2";
  accounts.add(ACCT2);
  const acct2Tok = acctTok(ACCT2);
  const HUB2 = "hub-uid-2";
  const hub2Tok = hubTok(HUB2, { email: "new@example.com" });
  r = await call("/link", { origin: O2, token: acct2Tok, body: { hubIdToken: hub2Tok } });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, linked: true });
  {
    const f = identities.get(HUB2);
    assert.equal(f.accountUid, ACCT2);
    assert.equal(f.email, "new@example.com");
    assert.equal(f.kind, "hub_id");
    assert.ok(typeof f.createdAt === "number" && typeof f.updatedAt === "number");
  }
  // 同じアカウントへは何度でも（冪等）
  r = await call("/link", { token: acct2Tok, body: { hubIdToken: hub2Tok } });
  assert.equal(r.status, 200);
  // 別の SK Hub Account に紐付けようとすると 409
  accounts.add("sk-3");
  r = await call("/link", { token: acctTok("sk-3"), body: { hubIdToken: hub2Tok } });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).error, "already-linked");
  // 不正な SK Hub ID トークン・本文なし・アカウント未登録
  r = await call("/link", { token: acct2Tok, body: { hubIdToken: hubTok(HUB2, { emailVerified: false }) } });
  assert.equal(r.status, 401);
  r = await call("/link", { token: acct2Tok, body: {} });
  assert.equal(r.status, 400);
  r = await call("/link", { token: acctTok("no-such-account"), body: { hubIdToken: hub2Tok } });
  assert.equal(r.status, 404);
  r = await call("/link", { body: { hubIdToken: hub2Tok } });
  assert.equal(r.status, 401);
  // /link した SK Hub ID で /exchange すると、その SK Hub Account のトークンが返る
  r = await call("/exchange", { token: hub2Tok });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(Buffer.from((await r.json()).token.split(".")[1], "base64url")).uid, ACCT2);

  // /unlink: ほかのログイン方法が残っているときだけ対応表を削除する
  fbUsers.set(ACCT2, { providers: ["google.com"] });
  r = await call("/unlink", { origin: O2, token: acct2Tok, body: { identityUid: HUB2 } });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, unlinked: true });
  assert.equal(identities.has(HUB2), false);
  r = await call("/unlink", { token: acct2Tok, body: { identityUid: HUB2 } });
  assert.equal(r.status, 404);
  // 最後のログイン方法なら断る
  seedIdentity("hub-uid-3", { accountUid: "sk-4" });
  accounts.add("sk-4");
  fbUsers.set("sk-4", { providers: [] });
  r = await call("/unlink", { token: acctTok("sk-4"), body: { identityUid: "hub-uid-3" } });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).error, "last-login");
  assert.ok(identities.has("hub-uid-3"));
  // 相手の SK Hub Account の対応表は外せない
  fbUsers.set("sk-4", { providers: ["google.com"] });
  r = await call("/unlink", { token: acct2Tok, body: { identityUid: "hub-uid-3" } });
  assert.equal(r.status, 404);
  // 同じ Firebase ユーザーにパスワードを足した人（identity_uid == sk_uid）は password を除いて数える
  seedIdentity("sk-5", { accountUid: "sk-5" });
  accounts.add("sk-5");
  fbUsers.set("sk-5", { providers: ["google.com", "password"] });
  r = await call("/unlink", { token: hubTok("sk-5"), body: { identityUid: "sk-5" } });
  assert.equal(r.status, 200);
  assert.equal(identities.has("sk-5"), false);
  seedIdentity("sk-6", { accountUid: "sk-6" });
  accounts.add("sk-6");
  fbUsers.set("sk-6", { providers: ["password"] });
  r = await call("/unlink", { token: hubTok("sk-6"), body: { identityUid: "sk-6" } });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).error, "last-login");
  r = await call("/unlink", {});
  assert.equal(r.status, 401);

  // /provision は Phase 1 では未実装（501）
  r = await call("/provision", { token: goodHub1 });
  assert.equal(r.status, 501);
  assert.equal((await r.json()).error, "not-implemented");

  // 回数制限
  const limitedEnv = { ...wEnv, RATE_LIMIT: { limit: async () => ({ success: false }) } };
  r = await call("/exchange", { token: goodHub1, env: limitedEnv });
  assert.equal(r.status, 429);
  assert.equal((await r.json()).error, "rate-limited");

  // ---------- /create-account: SK Hub ID 単体で新しい SK Hub Account を作る ----------
  // 成功: 未連携・同じメールの既存 SK Hub Account なし → identity_uid == sk_uid のカスタムトークン・対応表・クレーム
  const NEWHUB = "hub-new-1";
  const newHubTok = hubTok(NEWHUB, { email: "Fresh@Example.com" });
  r = await call("/create-account", { origin: O2, token: newHubTok });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), O2);
  {
    const body = await r.json();
    assert.equal(body.destination, "account");
    const [h, b, s] = body.token.split(".");
    assert.ok(crypto.verify("sha256", Buffer.from(`${h}.${b}`), saPair.publicKey, Buffer.from(s, "base64url")), "カスタムトークンの署名");
    const c = JSON.parse(Buffer.from(b, "base64url"));
    assert.equal(c.uid, NEWHUB, "sk_uid は identity_uid と同じ");
    assert.deepEqual(c.claims, { sso: true, hub_id: true, email: "fresh@example.com", email_verified: true });
    assert.equal(c.claims.google, undefined, "google クレームは載せない");
  }
  {
    const f = identities.get(NEWHUB);
    assert.ok(f, "対応表を作る");
    assert.equal(f.kind, "hub_id");
    assert.equal(f.email, "fresh@example.com");
    assert.equal(f.emailVerified, true);
    assert.equal(f.accountUid, NEWHUB);
    assert.equal(f.status, "active");
    assert.ok(typeof f.createdAt === "number" && typeof f.updatedAt === "number" && typeof f.lastSignInAt === "number");
  }
  // 規約同意（accounts/{sk_uid} の作成）前の /exchange は create-account（作成の続きを案内）
  r = await call("/exchange", { token: newHubTok });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { destination: "hub-id", reason: "create-account" });
  // 作成の途中でもう一度 /create-account を呼んでも同じ uid のトークンで続けられる
  r = await call("/create-account", { token: newHubTok });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(Buffer.from((await r.json()).token.split(".")[1], "base64url")).uid, NEWHUB);
  // クライアントが規約同意で accounts/{sk_uid} を作ったあと、同じ SK Hub ID の /exchange で同じ SK Hub Account に入れる
  accounts.add(NEWHUB);
  r = await call("/exchange", { token: newHubTok });
  assert.equal(r.status, 200);
  {
    const body = await r.json();
    assert.equal(body.destination, "account");
    assert.equal(JSON.parse(Buffer.from(body.token.split(".")[1], "base64url")).uid, NEWHUB);
  }
  // すでに連携済み: 重複作成せず既存 SK Hub Account のトークンを返す（何度呼んでも同じ・対応表は変えない）
  r = await call("/create-account", { token: goodHub1 }); // HUB1 → sk-1
  assert.equal(r.status, 200);
  {
    const body = await r.json();
    assert.equal(body.destination, "account");
    assert.equal(JSON.parse(Buffer.from(body.token.split(".")[1], "base64url")).uid, "sk-1");
  }
  assert.equal(identities.get(HUB1).accountUid, "sk-1");
  // 同じ uid の SK Hub Account がすでに実在（既存アカウントにパスワードを足した人）: 重複作成せず対応表をそろえる
  const SAMEHUB = "acct-same-pw";
  accounts.add(SAMEHUB);
  r = await call("/create-account", { token: hubTok(SAMEHUB, { email: "samepw@example.com" }) });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(Buffer.from((await r.json()).token.split(".")[1], "base64url")).uid, SAMEHUB);
  assert.equal(identities.get(SAMEHUB).accountUid, SAMEHUB);
  assert.equal(identities.get(SAMEHUB).email, "samepw@example.com");

  // 同じメールアドレスの別の SK Hub Account がある → 409 link-needed（重複作成しない）
  fbUsers.set("google-owner", { email: "taken@example.com", providers: ["google.com"] });
  accounts.add("google-owner");
  const TAKENHUB = "hub-taken";
  r = await call("/create-account", { origin: O2, token: hubTok(TAKENHUB, { email: "Taken@Example.com" }) });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).error, "link-needed");
  assert.equal(identities.has(TAKENHUB), false, "重複する SK Hub Account は作らない");
  assert.equal(accounts.has(TAKENHUB), false);
  // 同じメールの Firebase ユーザーがいても、SK Hub Account（accounts/{uid}）が無ければ link-needed にしない
  fbUsers.set("google-noacct", { email: "noacct@example.com", providers: ["google.com"] });
  r = await call("/create-account", { token: hubTok("hub-noacct", { email: "noacct@example.com" }) });
  assert.equal(r.status, 200);
  accounts.delete("hub-noacct");
  identities.delete("hub-noacct");
  // 対応表の別の SK Hub ID（同じメール）が既存 SK Hub Account に紐付いている場合も 409 link-needed
  seedIdentity("other-hub-mail", { accountUid: "sk-mail-owner", email: "viahub@example.com" });
  accounts.add("sk-mail-owner");
  r = await call("/create-account", { token: hubTok("hub-viahub", { email: "viahub@example.com" }) });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).error, "link-needed");
  assert.equal(identities.has("hub-viahub"), false);

  // トークンの検証: 未確認メール・password 以外・トークンなしを断る
  for (const [name, opts] of Object.entries({
    unverified: { token: hubTok("hub-bad-1", { email: "bad1@example.com", emailVerified: false }) },
    google: { token: hubTok("hub-bad-2", { email: "bad2@example.com", provider: "google.com" }) },
    invalid: { token: "invalid" },
    noToken: {}
  })) {
    r = await call("/create-account", opts);
    assert.equal(r.status, 401, name);
  }
  assert.equal(identities.has("hub-bad-1") || identities.has("hub-bad-2"), false, "断ったときは何も書かない");
  // CORS・Origin の確認
  r = await call("/create-account", { origin: "https://evil.example", token: newHubTok });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get("access-control-allow-origin"), null);
  r = await call("/create-account", { method: "OPTIONS", origin: O1 });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get("access-control-allow-origin"), O1);
  r = await call("/create-account", { method: "GET", origin: O1 });
  assert.equal(r.status, 405);
  // 無効化された SK Hub ID は断る
  seedIdentity("hub-disabled-create", { status: "disabled" });
  r = await call("/create-account", { token: hubTok("hub-disabled-create", { email: "disabled@example.com" }) });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, "disabled");
  // 回数制限（/exchange と同じく /create-account にも効く）
  r = await call("/create-account", { token: newHubTok, env: limitedEnv });
  assert.equal(r.status, 429);
  assert.equal((await r.json()).error, "rate-limited");

  // ---------- dual verify（Step 2）: 新 Auth の ES256 トークンも受け付ける ----------
  // /exchange: 新 Auth の SK Hub ID（login_provider=hub_id・メール確認済み）→ 同じ規則で sk_uid を解決してカスタムトークンを返す
  accounts.add("es256-hub-1");
  r = await call("/exchange", { origin: O1, token: await authTok(), env: authEnv });
  assert.equal(r.status, 200);
  {
    const body = await r.json();
    assert.equal(body.destination, "account");
    const c = JSON.parse(Buffer.from(body.token.split(".")[1], "base64url"));
    assert.equal(c.uid, "es256-hub-1");
    assert.deepEqual(c.claims, { sso: true, hub_id: true, email: "es256@example.com", email_verified: true });
  }
  assert.equal(identities.get("es256-hub-1").accountUid, "es256-hub-1");
  // 新 Auth でも SK Hub ID 以外（Google・メール未確認・メールの形が不正）は /exchange で断る
  for (const [name, over] of Object.entries({
    google: { login_provider: "google", google: true },
    github: { login_provider: "github" },
    unverified: { email_verified: false },
    badEmail: { email: "not-an-email" }
  })) {
    r = await call("/exchange", { token: await authTok(over), env: authEnv });
    assert.equal(r.status, 401, name);
    assert.equal((await r.json()).error, "invalid-token", name);
  }
  // 新 Auth の不正な ES256 トークン（改ざん・期限切れ・別鍵・aud 違い・refresh 用・alg none）は 401
  {
    const good = await authTok();
    const [h, b, sat] = good.split(".");
    const tampered = b64u(JSON.stringify({ ...JSON.parse(Buffer.from(b, "base64url").toString()), sub: "someone-else" }));
    const otherKeyEnv = { ...authEnv, AUTH_SIGNING_JWK: JSON.stringify({ ...crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" }), kid: "auth-kid-1", alg: "ES256", use: "sig" }) };
    for (const [name, bad] of Object.entries({
      tampered: `${h}.${tampered}.${sat}`,
      expired: await authTok({ iat: nowAuthSec - 3600, exp: nowAuthSec - 1 }),
      wrongKey: await signAuthJwt(otherKeyEnv, authPayload()),
      wrongAud: await authTok({ aud: "other" }),
      refresh: await authTok({ token_use: "refresh" }),
      algNone: `${b64u(JSON.stringify({ alg: "none", typ: "JWT", kid: "auth-kid-1" }))}.${b}.`
    })) {
      r = await call("/exchange", { token: bad, env: authEnv });
      assert.equal(r.status, 401, name);
    }
  }
  // /create-account: 新 Auth の SK Hub ID でも新規作成できる
  accounts.delete("es256-hub-new");
  r = await call("/create-account", { origin: O2, token: await authTok({ sub: "es256-hub-new", email: "new-es256@example.com" }), env: authEnv });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(Buffer.from((await r.json()).token.split(".")[1], "base64url")).uid, "es256-hub-new");
  assert.equal(identities.get("es256-hub-new").accountUid, "es256-hub-new");
  // /link: 新 Auth の SK Hub Account トークン（Google）＋新 Auth の SK Hub ID トークンで紐付けられる
  accounts.add("es256-acct-1");
  r = await call("/link", {
    origin: O2,
    token: await authTok({ sub: "es256-acct-1", email: "acct-es256@example.com", login_provider: "google", google: true, hub_id: undefined }),
    body: { hubIdToken: await authTok({ sub: "es256-hub-link", email: "link-es256@example.com" }) },
    env: authEnv
  });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, linked: true });
  assert.equal(identities.get("es256-hub-link").accountUid, "es256-acct-1");
  // /unlink: 新 Auth のトークンでは Firebase の lookupUser が通らないため 401（紐付けは解除されない）
  r = await call("/unlink", {
    origin: O2,
    token: await authTok({ sub: "es256-acct-1", email: "acct-es256@example.com", login_provider: "google", google: true, hub_id: undefined }),
    body: { identityUid: "es256-hub-link" },
    env: authEnv
  });
  assert.equal(r.status, 401);
  assert.equal(identities.get("es256-hub-link").accountUid, "es256-acct-1", "解除されない");

  assert.equal(firestoreCalls, 0, "Firestore は呼ばない");
  assert.equal(internalKeyOk, true, "X-Internal-Key が正しい");
  console.log("hub-id broker worker: all tests passed");
}
