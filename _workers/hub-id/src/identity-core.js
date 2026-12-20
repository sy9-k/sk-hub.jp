// SK Hub ID（認証レイヤー）× SK Hub Account（本体）の判定ロジック（Phase 1 の土台）
//
// 設計: /_sk-hub-id-design.md
// ・まだ本番のどこからも読み込んでいない（未使用・未デプロイ）。このフォルダに wrangler.jsonc は置かない（誤 deploy 防止）。
// ・ここには DOM・ネットワーク・Firebase SDK を持ち込まず、純粋な関数だけを置く（node でそのままテストできる）。
// ・ドメインや URL もここでは決めない（設計 9 章の判断待ち）。
//
// 2 層のモデル:
//   SK Hub ID   … Firebase Authentication のメール＋パスワードのユーザー（identity_uid）。hub_identities/{identity_uid} に情報を持つ
//   SK Hub Account … 既存の accounts/{sk_uid}（データ・プラン・権限の本体）。UID は変えない
//   ログイン時の確認後、broker（別 Worker）が sk_uid のカスタムトークンを発行する。

export const HUB_ID_KIND = "hub_id";
// Firebase Auth の Email/Password でログインしたトークンの firebase.sign_in_provider
export const HUB_ID_PROVIDER_ID = "password";
// Firestore のコレクション名（クライアントからは読み書きさせない。broker のサービスアカウントだけ）
export const IDENTITY_COLLECTION = "hub_identities";
export const IDENTITY_STATUS = { ACTIVE: "active", DISABLED: "disabled" };
// SK Hub ID・SK Hub Account のログイン方法として、これから使う種類。
//   0F8（skLogin: "of8"）は 2026-12-20 の方針で切り離す。classifyFirebaseToken では移行中に誤判定しないためだけに "of8" を返す
export const IDENTITY_KINDS = ["hub_id", "google", "github", "line", "kakao", "passkey"];
// パスワードの条件（Firebase Auth 側の最低 6 文字より厳しく、8 文字以上にする）
export const HUB_ID_PASSWORD_MIN = 8;
export const HUB_ID_PASSWORD_MAX = 128;

// 招待の照合と同じ、実用的なメールアドレスの形（assets/hub/invite.js の EMAIL_RE と同じ）
const EMAIL_RE = /^[^\s@/]{1,64}@[^\s@/]{1,190}\.[^\s@/]{2,}$/;

// メールアドレスを小文字にそろえる（Firebase Auth のメールと同じ。照合・保存はこれで統一する）
export function normalizeEmail(email) {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

export function isValidEmail(email) {
  const e = normalizeEmail(email);
  return e.length <= 254 && EMAIL_RE.test(e);
}

// Firestore のドキュメント ID に使える UID か（Firebase Auth の UID・sk_uid のどちらにも使う）
export function isValidUid(uid) {
  return typeof uid === "string" && uid.length > 0 && uid.length <= 128
    && !uid.includes("/") && uid !== "." && uid !== ".." && !/^__.*__$/.test(uid);
}

// パスワードの条件。問題なければ "" を返す（例: "too-short" / "too-long" / "same-as-email" / "required"）
export function passwordPolicyProblem(password, email = "") {
  if (typeof password !== "string" || password.length === 0) return "required";
  if (password.length < HUB_ID_PASSWORD_MIN) return "too-short";
  if (password.length > HUB_ID_PASSWORD_MAX) return "too-long";
  if (email && normalizeEmail(password) === normalizeEmail(email)) return "same-as-email";
  return "";
}

// hub_identities/{identity_uid} のドキュメント ID（identity_uid = SK Hub ID の Firebase Auth UID）
export function identityDocId(identityUid) {
  if (!isValidUid(identityUid)) throw new TypeError("invalid identity uid");
  return identityUid;
}

// 新しい SK Hub ID のドキュメント（Firebase Auth でユーザーを作った直後、または初回サインイン時に作る）
//   now … サーバー側で入れる時刻（本来は Firestore の serverTimestamp。ここでは引数で受ける）
export function newIdentityDoc({ identityUid, email, emailVerified = false, now = null }) {
  identityDocId(identityUid);
  if (!isValidEmail(email)) throw new TypeError("invalid email");
  return {
    kind: HUB_ID_KIND,
    email: normalizeEmail(email),
    emailVerified: !!emailVerified,
    accountUid: null, // まだ SK Hub Account に紐付いていない
    status: IDENTITY_STATUS.ACTIVE,
    createdAt: now,
    updatedAt: now,
    lastSignInAt: null
  };
}

// Firebase の ID トークンのクレーム（デコード済み）から、どの種類のログインかを判定する
//   password → hub_id（SK Hub ID のメール＋パスワード）
//   google.com / github.com / microsoft.com → そのまま
//   custom + skLogin（line・kakao・passkey）→ その名前
//   custom + skLogin == "of8" → "of8"（切り離し予定の旧 0F8 ログイン。移行中に誤判定しないためだけに残す）
//   custom + hub_id（broker が発行する SK Hub Account のトークン）→ hub_id
//   custom + sso → sso（account.sk-hub.jp からの引き継ぎ）
export function classifyFirebaseToken(claims) {
  const c = claims && typeof claims === "object" ? claims : {};
  const fb = c.firebase && typeof c.firebase === "object" ? c.firebase : {};
  const provider = String(fb.sign_in_provider || "");
  const email = normalizeEmail(c.email);
  const emailVerified = c.email_verified === true;
  const make = (kind) => ({ kind, provider, email, emailVerified, isHubId: kind === HUB_ID_KIND });

  if (provider === HUB_ID_PROVIDER_ID) return make(HUB_ID_KIND);
  if (provider === "google.com") return make("google");
  if (provider === "github.com") return make("github");
  if (provider === "microsoft.com") return make("microsoft");
  if (provider === "anonymous") return make("anonymous");
  if (provider === "custom") {
    const skLogin = typeof c.skLogin === "string" ? c.skLogin : "";
    if (["line", "kakao", "passkey", "of8"].includes(skLogin)) return make(skLogin);
    if (c.hub_id === true) return make(HUB_ID_KIND);
    if (c.sso === true) return make("sso");
  }
  return make("unknown");
}

// 旧 0F8 アカウントでログインしたトークンか（切り離しの確認・移行用）
export function isLegacyOf8Token(claims) {
  return classifyFirebaseToken(claims).kind === "of8";
}

// SK Hub ID のログイン（メール＋パスワードの Firebase ユーザー）のトークンか。
//   broker の /exchange は、このトークンだけを受け付ける（引数は Firebase の accounts:lookup で確かめた後の想定でも使える）
export function isHubIdCredential({ provider, emailVerified } = {}) {
  return provider === HUB_ID_PROVIDER_ID && emailVerified === true;
}

// SK Hub ID でログインしたときの判定（設計 3.3 の A〜D）
//   identity            … hub_identities/{identity_uid} の中身（まだなければ null）
//   accountExists       … identity.accountUid の accounts/{sk_uid} があるか
//   matchingAccountUid  … 同じ確認済みメールの SK Hub Account の sk_uid（なければ null）
//   linkPolicy          … "require-existing-login"（既定。既存方法でログインして紐付け）| "auto-link"（確認済みメールなら自動で紐付け）
// 戻り値 action:
//   "provision-identity" … 初回。ドキュメントを作る（メール確認後）
//   "verify-email"       … メール未確認。確認メールの案内だけ
//   "sign-in"            … 紐付き済み。accountUid のカスタムトークンを発行
//   "relink"             … 対応表はあるが本体の accounts/{sk_uid} がない（データ不整合。手当てが必要）
//   "link-needed"        … 同じメールの既存アカウントがある。既存の方法でログインして紐付けてもらう
//   "link-and-sign-in"   … auto-link のとき、既存アカウントに紐付けてサインイン
//   "create-account"     … 新しい sk_uid を採番して SK Hub Account を作る
//   "deny"               … 無効化など（reason に理由）
export function resolveHubIdSignIn({ identity = null, accountExists = false, matchingAccountUid = null, linkPolicy = "require-existing-login" } = {}) {
  if (!identity) return { action: "provision-identity" };
  if (identity.kind !== HUB_ID_KIND) return { action: "deny", reason: "not-hub-id" };
  if (identity.status !== IDENTITY_STATUS.ACTIVE) return { action: "deny", reason: "disabled" };
  if (!identity.emailVerified) return { action: "verify-email" };
  if (identity.accountUid) {
    if (accountExists) return { action: "sign-in", accountUid: identity.accountUid };
    return { action: "relink", accountUid: identity.accountUid };
  }
  if (matchingAccountUid) {
    if (linkPolicy === "auto-link") return { action: "link-and-sign-in", accountUid: matchingAccountUid };
    return { action: "link-needed", accountUid: matchingAccountUid };
  }
  return { action: "create-account" };
}

// 統合ログイン画面で SK Hub ID でログインしたあとに、次に表示する画面の判定（2026-12-20 15:33 の SK の追加指示）
//   ・SK Hub Account に連携済み（identity.accountUid があり、本体の accounts/{sk_uid} がある）→ SK Hub Account の画面（"account"）
//   ・未連携（同じメールの既存アカウントあり・メール未確認・新規作成前・紐付けの不整合）→ SK Hub ID の画面（"hub-id"。連携の案内を含む）
//   ・無効化など → ログインさせない（"deny"）
//   resolution … resolveHubIdSignIn() の戻り値
// 戻り値:
//   { destination: "account", accountUid }           … SK Hub Account の画面へ
//   { destination: "hub-id", reason, accountUid? }   … SK Hub ID の画面へ
//       reason: "link-needed"（同じメールの既存 SK Hub Account がある）| "create-account"（新規に SK Hub Account を作る）
//             | "provision-identity"（初回）| "verify-email"（メール未確認）| "relink"（対応表と本体の不整合）
//   { destination: "deny", reason }                  … ログイン不可
export const POST_LOGIN_DESTINATIONS = { ACCOUNT: "account", HUB_ID: "hub-id", DENY: "deny" };

export function hubIdPostLoginDestination(resolution) {
  const action = resolution && typeof resolution === "object" ? resolution.action : "";
  const accountUid = resolution && isValidUid(resolution.accountUid) ? resolution.accountUid : null;
  if (action === "sign-in" || action === "link-and-sign-in") {
    if (!accountUid) return { destination: POST_LOGIN_DESTINATIONS.HUB_ID, reason: "relink" };
    return { destination: POST_LOGIN_DESTINATIONS.ACCOUNT, accountUid };
  }
  if (action === "relink") return { destination: POST_LOGIN_DESTINATIONS.HUB_ID, reason: "relink", ...(accountUid ? { accountUid } : {}) };
  if (action === "link-needed") return { destination: POST_LOGIN_DESTINATIONS.HUB_ID, reason: "link-needed", ...(accountUid ? { accountUid } : {}) };
  if (action === "create-account" || action === "provision-identity" || action === "verify-email") {
    return { destination: POST_LOGIN_DESTINATIONS.HUB_ID, reason: action };
  }
  if (action === "deny") return { destination: POST_LOGIN_DESTINATIONS.DENY, reason: resolution.reason || "denied" };
  return { destination: POST_LOGIN_DESTINATIONS.DENY, reason: "unknown" };
}

// SK Hub ID を SK Hub Account に紐付ける（メール確認済みのときだけ）
export function linkIdentityToAccount(identity, accountUid, now = null) {
  if (!identity || identity.kind !== HUB_ID_KIND) throw new TypeError("not hub id");
  if (identity.status !== IDENTITY_STATUS.ACTIVE) throw new Error("disabled");
  if (!identity.emailVerified) throw new Error("email-unverified");
  if (!isValidUid(accountUid)) throw new TypeError("invalid account uid");
  return { ...identity, accountUid, updatedAt: now, lastSignInAt: now };
}

// SK Hub ID の紐付けを外す。SK Hub Account にはログイン方法を 1 つ以上残す必要がある（既存 unlinkLogin と同じ）
//   otherLoginCount … この SK Hub Account に残るほかのログイン方法の数（Google・GitHub・LINE・Kakao・パスキーなど）
export function unlinkIdentityFromAccount(identity, { otherLoginCount = 0, now = null } = {}) {
  if (!identity || identity.kind !== HUB_ID_KIND) throw new TypeError("not hub id");
  if (!identity.accountUid) return { ok: false, reason: "not-linked" };
  if (otherLoginCount < 1) return { ok: false, reason: "last-login" };
  return { ok: true, identity: { ...identity, accountUid: null, updatedAt: now } };
}

// broker が SK Hub Account のカスタムトークンに載せるクレーム（設計 4.5）
//   sso: true … いまの Firestore ルールの isSso()（＝isAdmin()）を通すための橋渡し。将来ルール側で hub_id を明示的に見るようになったら外す
//   google: true は絶対に載せない（招待制は Google 限定のまま。SK Hub ID で招待制プロダクトを開けるようになるのは別判断）
export function hubIdGrantClaims({ email, emailVerified } = {}) {
  if (emailVerified !== true) throw new Error("email-unverified");
  if (!isValidEmail(email)) throw new TypeError("invalid email");
  return { sso: true, hub_id: true, email: normalizeEmail(email), email_verified: true };
}

// いまの Firestore ルールの inviteGoogle() と同じ判定（現状の招待制は Google 限定）。
//   SK Hub ID のクレーム（hubIdGrantClaims）は false になることをテストで固定しておく
export function inviteEligible(claims) {
  const c = claims && typeof claims === "object" ? claims : {};
  const fb = c.firebase && typeof c.firebase === "object" ? c.firebase : {};
  const provider = String(fb.sign_in_provider || "");
  if (provider === "google.com" && c.email_verified === true) return true;
  if (provider === "custom" && c.sso === true && c.google === true && c.email_verified === true) return true;
  return false;
}

// アカウントのページ（サインインとセキュリティ）に出す、SK Hub ID の表示用の情報（内部の accountUid は出さない）
export function publicIdentityView(identity) {
  if (!identity) return null;
  return {
    kind: identity.kind,
    email: identity.email,
    emailVerified: !!identity.emailVerified,
    linked: !!identity.accountUid,
    lastSignInAt: identity.lastSignInAt || null
  };
}
