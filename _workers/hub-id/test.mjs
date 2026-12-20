// node _workers/hub-id/test.mjs
// SK Hub ID × SK Hub Account の判定ロジック（Phase 1 の土台）を確かめる。外部通信なし。
import assert from "node:assert/strict";
import {
  HUB_ID_KIND, IDENTITY_STATUS, HUB_ID_PASSWORD_MIN, HUB_ID_PASSWORD_MAX,
  normalizeEmail, isValidEmail, isValidUid, passwordPolicyProblem, identityDocId, newIdentityDoc,
  classifyFirebaseToken, isHubIdCredential, resolveHubIdSignIn, linkIdentityToAccount, unlinkIdentityFromAccount,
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
