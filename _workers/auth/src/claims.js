// SK Hub Auth（auth.sk-hub.jp）— トークンのクレーム（純粋な関数だけ。DOM・ネットワーク・鍵を持ち込まない）
//
// ・新しいセッションの「だれが・どの方法でログインしたか」を 1 つの形（principal）にそろえる
// ・新しいアクセストークンに載せるクレームを作る（login_provider / email_verified / sso / hub_id ほか）
// ・Firebase の ID トークン（デコード済み）からも同じ形にそろえる（dual verify 用）
//
// ログイン手段の判定は _workers/hub-id/src/identity-core.js の classifyFirebaseToken と同じ意味にする
// （auth を独立して deploy できるように、ここでは小さな関数だけ自前で持つ）。

export const LOGIN_PROVIDERS = {
  GOOGLE: "google",
  GITHUB: "github",
  MICROSOFT: "microsoft",
  HUB_ID: "hub_id",
  LINE: "line",
  KAKAO: "kakao",
  PASSKEY: "passkey",
  SSO: "sso",
  ANONYMOUS: "anonymous",
  OF8: "of8", // 切り離し済みの旧 0F8。新しいセッションでは受け付けない
  UNKNOWN: "unknown"
};

export const DEFAULT_ISSUER = "https://auth.sk-hub.jp";
export const DEFAULT_AUDIENCE = "sk-hub";
export const DEFAULT_ACCESS_TTL = 900; // 15 分
export const DEFAULT_REFRESH_TTL = 30 * 24 * 3600; // 30 日（更新のたびに延びる）

const EMAIL_RE = /^[^\s@/]{1,64}@[^\s@/]{1,190}\.[^\s@/]{1,63}$/;

export function normalizeEmail(email) {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

// ---------- 表示用の名前・アイコン（OAuth のプロフィールから取り込み、GET /session/me で返す） ----------
//   ・display_name … 前後の空白と制御文字を落とし、連続する空白は 1 つに。100 文字（コードポイント）まで
export const DISPLAY_NAME_MAX = 100;
export function sanitizeDisplayName(value) {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  const chars = Array.from(cleaned);
  return chars.length <= DISPLAY_NAME_MAX ? cleaned : chars.slice(0, DISPLAY_NAME_MAX).join("").trim();
}

//   ・photo_url … https:// の URL だけ（javascript:・data:・http:・資格情報付きの URL は空）。512 文字まで
export const PHOTO_URL_MAX = 512;
export function sanitizePhotoUrl(value) {
  if (typeof value !== "string") return "";
  const raw = value.trim();
  if (!raw || raw.length > PHOTO_URL_MAX) return "";
  let u;
  try { u = new URL(raw); } catch (e) { return ""; }
  if (u.protocol !== "https:") return "";
  if (u.username || u.password) return "";
  if (!u.hostname) return "";
  const out = u.toString();
  return out.length > PHOTO_URL_MAX ? "" : out;
}

export function isValidEmail(email) {
  const e = normalizeEmail(email);
  return e.length <= 254 && EMAIL_RE.test(e);
}

// accounts/{uid}・Firestore のドキュメント ID に使える UID か（Firebase Auth の UID と sk_uid の両方）
export function isValidUid(uid) {
  return typeof uid === "string" && uid.length > 0 && uid.length <= 128
    && !uid.includes("/") && uid !== "." && uid !== ".." && !/^__.*__$/.test(uid);
}

// Phase 6 PR 6-16-B: 新 Auth だけで作った SK Hub Account の UID か（Firebase Auth に対応するアカウントが無い）
//   ・SK Hub ID の新規サインアップ（6-16）… hubid_ + base64url(16 バイト) 22 文字
//   ・Google / GitHub の初回アカウント作成（6-16-B）… sk_ + base64url(16 バイト) 22 文字
//   ・Firebase Auth の UID は 28 文字の英数字（接頭辞なし）なので、既存の auth_identities の行はこれに当たらない
//   → Firebase への disabled 確認（accounts:lookup）は Firebase 側にアカウントがある人にだけ意味がある。
//     これらに当たる uid は問い合わせない（Firebase に無い＝disabled 扱いで締め出さない）
export function isNewAuthAccountUid(uid) {
  return typeof uid === "string" && /^(?:hubid|sk)_[A-Za-z0-9_-]{22}$/.test(uid);
}

export function authIssuer(env) {
  return env && typeof env.AUTH_ISSUER === "string" && env.AUTH_ISSUER ? env.AUTH_ISSUER : DEFAULT_ISSUER;
}

export function authAudience(env) {
  return env && typeof env.AUTH_AUDIENCE === "string" && env.AUTH_AUDIENCE ? env.AUTH_AUDIENCE : DEFAULT_AUDIENCE;
}

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function accessTtl(env) {
  return positiveInt(env && env.AUTH_ACCESS_TTL, DEFAULT_ACCESS_TTL);
}

export function refreshTtl(env) {
  return positiveInt(env && env.AUTH_REFRESH_TTL, DEFAULT_REFRESH_TTL);
}

// JWT の aud は文字列か配列。どちらでも一致を見る
export function audMatches(aud, expected) {
  if (typeof aud === "string") return aud === expected;
  if (Array.isArray(aud)) return aud.includes(expected);
  return false;
}

// Firebase の ID トークンのクレーム（デコード済み）から、どの種類のログインかを判定する
//   password → hub_id（SK Hub ID のメール＋パスワード）
//   google.com / github.com / microsoft.com / anonymous → そのまま
//   custom + skLogin（line・kakao・passkey）→ その名前
//   custom + hub_id → hub_id ／ custom + sso → sso ／ custom + skLogin == "of8" → of8（旧 0F8）
export function classifyFirebaseClaims(claims) {
  const c = claims && typeof claims === "object" ? claims : {};
  const fb = c.firebase && typeof c.firebase === "object" ? c.firebase : {};
  const provider = String(fb.sign_in_provider || "");
  const email = normalizeEmail(c.email);
  const emailVerified = c.email_verified === true;
  const skLogin = typeof c.skLogin === "string" ? c.skLogin : "";
  let loginProvider = LOGIN_PROVIDERS.UNKNOWN;
  if (provider === "password") loginProvider = LOGIN_PROVIDERS.HUB_ID;
  else if (provider === "google.com") loginProvider = LOGIN_PROVIDERS.GOOGLE;
  else if (provider === "github.com") loginProvider = LOGIN_PROVIDERS.GITHUB;
  else if (provider === "microsoft.com") loginProvider = LOGIN_PROVIDERS.MICROSOFT;
  else if (provider === "anonymous") loginProvider = LOGIN_PROVIDERS.ANONYMOUS;
  else if (provider === "custom") {
    if (skLogin === "line" || skLogin === "kakao" || skLogin === "passkey") loginProvider = skLogin;
    else if (c.hub_id === true) loginProvider = LOGIN_PROVIDERS.HUB_ID;
    else if (c.sso === true) loginProvider = LOGIN_PROVIDERS.SSO;
    else if (skLogin === "of8") loginProvider = LOGIN_PROVIDERS.OF8;
  }
  return {
    loginProvider,
    provider,
    email,
    emailVerified,
    skLogin,
    sso: c.sso === true,
    google: loginProvider === LOGIN_PROVIDERS.GOOGLE && emailVerified,
    hubId: loginProvider === LOGIN_PROVIDERS.HUB_ID,
    authTime: typeof c.auth_time === "number" ? c.auth_time : (typeof c.iat === "number" ? c.iat : null)
  };
}

// Firebase の ID トークン（確かめ済みの payload）→ dual verify の共通の形（principal）
export function normalizeFirebasePrincipal(payload) {
  const cls = classifyFirebaseClaims(payload);
  return {
    source: "firebase",
    uid: typeof payload.sub === "string" ? payload.sub : "",
    email: cls.email,
    emailVerified: cls.emailVerified,
    loginProvider: cls.loginProvider,
    provider: cls.provider,
    authTime: cls.authTime,
    expiresAt: typeof payload.exp === "number" ? payload.exp : 0,
    claims: payload
  };
}

// 新しいアクセストークンに載せるクレームを作る
//   login_provider … 正（google / github / microsoft / hub_id / line / kakao / passkey / sso）
//   email_verified … メール確認済みか
//   sso / hub_id / google / skLogin … 互換クレーム（dual verify の期間中、既存の claims 判定をそのまま通すため）
//     sso       … 新トークンでは「SK Hub のセッションとして発行済み（匿名以外）」の意味で true
//     hub_id    … SK Hub ID でログインしたとき true
//     google    … Google でログインしてメール確認済みのときだけ true（_workers/sso の googleClaims と同じ）
//     skLogin   … LINE・Kakao・パスキーのとき
export function buildAccessClaims({
  uid, email = "", emailVerified = false, loginProvider, provider = "",
  authTime = null, sid, now, ttl, issuer, audience
}) {
  if (!isValidUid(uid)) throw new TypeError("invalid uid");
  if (!isValidUid(sid)) throw new TypeError("invalid sid");
  if (typeof loginProvider !== "string" || !loginProvider) throw new TypeError("invalid login_provider");
  if (!Number.isFinite(now)) throw new TypeError("invalid now");
  if (!Number.isFinite(ttl) || ttl <= 0) throw new TypeError("invalid ttl");
  if (typeof issuer !== "string" || !issuer || typeof audience !== "string" || !audience) throw new TypeError("invalid issuer/audience");

  const emailNorm = normalizeEmail(email);
  const verified = emailVerified === true;
  const claims = {
    iss: issuer,
    aud: audience,
    sub: uid,
    iat: now,
    exp: now + Math.floor(ttl),
    auth_time: Number.isFinite(authTime) ? authTime : now,
    token_use: "access",
    sid,
    email: emailNorm,
    email_verified: verified,
    login_provider: loginProvider
  };
  if (provider) claims.provider = provider;
  if (loginProvider === LOGIN_PROVIDERS.HUB_ID) claims.hub_id = true;
  if (loginProvider === LOGIN_PROVIDERS.GOOGLE && verified) claims.google = true;
  if (loginProvider === LOGIN_PROVIDERS.LINE || loginProvider === LOGIN_PROVIDERS.KAKAO || loginProvider === LOGIN_PROVIDERS.PASSKEY) {
    claims.skLogin = loginProvider;
  }
  if (loginProvider !== LOGIN_PROVIDERS.ANONYMOUS && loginProvider !== LOGIN_PROVIDERS.UNKNOWN && loginProvider !== LOGIN_PROVIDERS.OF8) {
    claims.sso = true;
  }
  return claims;
}

// 新しいアクセストークンのクレーム（確かめ済みの payload）→ principal
export function normalizeAuthPrincipal(payload) {
  const loginProvider = typeof payload.login_provider === "string" && payload.login_provider ? payload.login_provider : LOGIN_PROVIDERS.UNKNOWN;
  return {
    source: "auth",
    uid: typeof payload.sub === "string" ? payload.sub : "",
    email: normalizeEmail(payload.email),
    emailVerified: payload.email_verified === true,
    loginProvider,
    provider: typeof payload.provider === "string" && payload.provider ? payload.provider : loginProvider,
    authTime: typeof payload.auth_time === "number" ? payload.auth_time : (typeof payload.iat === "number" ? payload.iat : null),
    expiresAt: typeof payload.exp === "number" ? payload.exp : 0,
    sid: typeof payload.sid === "string" ? payload.sid : "",
    claims: payload
  };
}

// 招待制プロダクト（SK Study・Office・Y-FILTER.）の判定 — 当面は Google 限定（2026-12-30 SK 確定）
//   ・Google ログイン（login_provider === "google"）かつメール確認済みのときだけ true
//   ・SK Hub ID（hub_id）・GitHub・LINE・Kakao・パスキー・SSO・匿名・unknown はすべて false
//   ・新トークン（source:"auth"）でも Firebase トークン（source:"firebase"）でも同じ形の principal で使える
//     （Firebase の互換クレーム google は「Google でログインしてメール確認済み」のときだけ true と同じ意味）
export function isGoogleLogin(principal) {
  if (!principal || typeof principal !== "object") return false;
  return principal.loginProvider === LOGIN_PROVIDERS.GOOGLE
    && principal.emailVerified === true
    && isValidUid(principal.uid);
}

// /session/me などで返す、外に出してよい形（内部の sid やクレームの全部は出さない）
export function publicPrincipal(principal) {
  if (!principal) return null;
  return {
    uid: principal.uid,
    email: principal.email,
    email_verified: principal.emailVerified === true,
    login_provider: principal.loginProvider,
    auth_time: principal.authTime || null,
    expires_at: principal.expiresAt || null,
    source: principal.source
  };
}
