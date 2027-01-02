// Phase 6 PR 6-13-B: AUTH_CLIENT_V2 が true のとき、assets/hub/account.js のセッションの源を新しい認証基盤（auth.sk-hub.jp）にするための部品
//   GET /session/me の応答（{ uid, email, email_verified, login_provider, auth_time, expires_at, source, display_name, photo_url }）を、
//   account.js の呼び出し側（account/account-page.js・admin・study など）が期待する Firebase の User と同じ形にそろえる。
//   DOM・Firebase・ネットワークは読み込まない（純粋な関数だけ。Node のテストからそのまま import できる）。
//
//   ・ここで作るユーザーは「メモリのセッションユーザー」。Firebase の User ではない（isNewAuthSession: true）
//   ・アクセストークンは持たない。getIdToken() は呼ばれたときに auth-client.js の accessToken()（メモリと HttpOnly Cookie）から取る
//   ・getIdTokenResult().claims は新しいアクセストークンのクレーム（_workers/auth/src/claims.js の buildAccessClaims）と同じ意味にする
//   ・providerData は login_provider から Firebase の providerId に直した 1 件だけ（loginsOf()・hasPasswordProvider()・
//     assets/hub/sso.js の providers がそのまま使えるように）
//   ・signInProvider は login_provider の値（"custom" にはしない）。assets/hub/invite.js の「引き継ぎ（custom トークン）の写し」の
//     判定に当たらない ＝ 新しいセッションでは本人のログイン方法をそのまま持っているため

// Phase 6 PR 6-14（A案・併用移行）: どのログイン方法を新 Auth に切り替え、どれを Firebase に残すか
//   ・新 Auth: Google / GitHub（/auth/:provider/start のリダイレクト）と Microsoft（未設定だが同じ OAuth の口）
//   ・Firebase 併用で残す: LINE / Kakao（api.sk-hub.jp のカスタムトークン）・パスキー（api.sk-hub.jp の WebAuthn）
//     既存の LINE / Kakao だけのユーザー（auth_identities に Google / GitHub が無い 4 人）を締め出さないため
//   ・SK Hub ID（メール＋パスワード）は新 Auth（POST /auth/password/login 等）。ただし未連携の人だけ従来の hub-id（Firebase）に戻す
export const NEW_AUTH_LOGIN_KEYS = ["google", "github", "microsoft"];
export const FIREBASE_KEPT_LOGIN_KEYS = ["line", "kakao", "passkey"];
export function usesNewAuthLogin(key) {
  return NEW_AUTH_LOGIN_KEYS.includes(String(key || ""));
}
export function isFirebaseKeptLogin(key) {
  return FIREBASE_KEPT_LOGIN_KEYS.includes(String(key || ""));
}

// 新 Auth のエラー（AuthApiError: code = "sk/auth-…", reason）→ 既存の画面が知っている SK Hub ID のコード（sk/hub-id-…）
//   画面（account-page.js・id-page.js）の文言表をそのまま使えるようにする
const AUTH_ERROR_TO_HUB_ID = {
  "sk/auth-invalid-credentials": "sk/hub-id-invalid",
  "sk/auth-invalid-request": "sk/hub-id-invalid",
  "sk/auth-email-not-verified": "sk/hub-id-unverified",
  "sk/auth-disabled": "sk/hub-id-disabled",
  "sk/auth-rate-limited": "sk/hub-id-too-many",
  "sk/auth-not-configured": "sk/hub-id-not-enabled",
  "sk/auth-mail-not-configured": "sk/hub-id-mail-not-configured",
  "sk/auth-mail-failed": "sk/hub-id-mail-not-configured",
  "sk/auth-network": "auth/network-request-failed",
  "sk/auth-email-in-use": "sk/hub-id-link-email-in-use",
  "sk/auth-same-email": "sk/hub-id-email-same",
  "sk/auth-reauth-required": "auth/requires-recent-login",
  "sk/auth-no-password": "sk/hub-id-no-password",
  "sk/auth-last-method": "sk/hub-id-last-method",
  "sk/auth-token-used": "sk/hub-id-token-used",
  "sk/auth-token-expired": "sk/hub-id-token-expired",
  "sk/auth-invalid-token": "sk/hub-id-invalid-token",
  "sk/auth-not-linked": "sk/hub-id-not-linked",
  // Phase 6 PR 6-16: SK Hub ID の新規サインアップの受け皿で、同じメールが別のログイン方法（Google など）に使われていたとき
  "sk/auth-link-needed": "sk/hub-id-link-needed",
  "sk/auth-server": "sk/hub-id-failed",
  "sk/auth-upstream": "sk/hub-id-failed"
};
export function hubIdCodeFromAuthError(err) {
  const code = typeof err === "string" ? err : (err && typeof err.code === "string" ? err.code : "");
  const reason = err && typeof err === "object" && typeof err.reason === "string" ? err.reason : "";
  if (code === "sk/auth-invalid-password") {
    if (reason === "too-short" || reason === "required" || reason === "") return "sk/hub-id-weak-password";
    if (reason === "too-long") return "sk/hub-id-password-too-long";
    if (reason === "same-as-email") return "sk/hub-id-password-same-as-email";
    return "sk/hub-id-weak-password";
  }
  return AUTH_ERROR_TO_HUB_ID[code] || "sk/hub-id-failed";
}
// 新 Auth の SK Hub ID ログインが「未連携（SK Hub Account が無い・対応表にこの人を指す行が無い）」で断られたか
//   → 従来の hub-id（Firebase）のログインに戻して、/account/id/ の連携・作成の案内へ進める（締め出さない）
export function needsLegacyHubIdFallback(err) {
  const code = typeof err === "string" ? err : (err && typeof err.code === "string" ? err.code : "");
  return code === "sk/auth-not-linked";
}

// new Auth の login_provider → Firebase の providerId（LOGIN_PROVIDERS[k].id と同じ綴り）
const PROVIDER_IDS = {
  google: "google.com",
  github: "github.com",
  microsoft: "microsoft.com",
  hub_id: "password",
  line: "line",
  kakao: "kakao",
  passkey: "passkey"
};

export function providerIdForLoginProvider(loginProvider) {
  return PROVIDER_IDS[String(loginProvider || "")] || "";
}

// ---------- 表示用の名前・アイコン（GET /session/me の display_name / photo_url） ----------
//   OAuth のログインで auth_identities に取り込んだ値を、ユーザー（Firebase の User）の displayName / photoURL に入れる。
//   ・account ページ側（account-page.js の profileOf）は、本人が決めた accounts.profile の名前・アイコンの選択を優先する
//     （p.name || user.displayName ・ avatar === "letter" なら user.photoURL は使わない）。ここは Firebase の User.displayName / photoURL と同じ位置づけ
//   ・画面に入れる前にここでもサニタイズする（サーバーでも同じに切りそろえている。js の URL を img.src に入れないための二重のガード）
export const DISPLAY_NAME_MAX = 100;
export const PHOTO_URL_MAX = 512;
export function safeDisplayName(value) {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  const chars = Array.from(cleaned);
  return chars.length <= DISPLAY_NAME_MAX ? cleaned : chars.slice(0, DISPLAY_NAME_MAX).join("").trim();
}
export function safePhotoUrl(value) {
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

// providerData の 1 件（Firebase の UserInfo と同じ項目）。分からないログイン方法なら空配列
//   profile … { displayName, photoURL }（GET /session/me の表示用の名前・アイコン。省略なら空）
export function providerDataFromLoginProvider(loginProvider, { displayName = "", photoURL = "" } = {}) {
  const id = providerIdForLoginProvider(loginProvider);
  if (!id) return [];
  return [{ providerId: id, uid: "", displayName: safeDisplayName(displayName), email: "", phoneNumber: "", photoURL: safePhotoUrl(photoURL) }];
}

// GET /session/me の応答 → アクセストークンのクレームと同じ形
//   buildAccessClaims と同じく、hub_id / google（Google かつメール確認済み）/ skLogin / sso を入れる
export function claimsFromMe(data) {
  const d = data && typeof data === "object" ? data : {};
  const login = typeof d.login_provider === "string" ? d.login_provider : "";
  const verified = d.email_verified === true;
  const claims = { email: typeof d.email === "string" ? d.email : "", email_verified: verified, login_provider: login };
  if (login === "hub_id") claims.hub_id = true;
  if (login === "google" && verified) claims.google = true;
  if (login === "line" || login === "kakao" || login === "passkey") claims.skLogin = login;
  if (login && login !== "anonymous" && login !== "unknown" && login !== "of8") claims.sso = true;
  return claims;
}

const isoFromSeconds = (sec) => (Number.isFinite(sec) && sec > 0 ? new Date(sec * 1000).toISOString() : "");

// GET /session/me の応答 → Firebase の User と同じ形のユーザー（ログインしていなければ null）
//   opts.getToken … () => Promise<string>（auth-client.js の accessToken を渡す）
//   opts.refresh  … () => Promise<me の応答>（reload() で確かめ直す。省略なら reload は何もしない）
export function sessionUserFromMe(meData, { getToken, refresh } = {}) {
  let data = meData;
  if (!data || typeof data !== "object" || typeof data.uid !== "string" || !data.uid) return null;
  const getTokenSafe = async () => {
    if (typeof getToken !== "function") return "";
    try { return (await getToken()) || ""; } catch (e) { return ""; }
  };
  const displayName = safeDisplayName(data.display_name);
  const photoURL = safePhotoUrl(data.photo_url);
  const user = {
    uid: data.uid,
    email: typeof data.email === "string" ? data.email : "",
    emailVerified: data.email_verified === true,
    displayName,
    photoURL,
    providerData: providerDataFromLoginProvider(data.login_provider, { displayName, photoURL }),
    loginProvider: typeof data.login_provider === "string" ? data.login_provider : "",
    claims: claimsFromMe(data),
    isNewAuthSession: true,
    // Firebase の User と同じく、呼ばれるたびにいまのアクセストークンを取る
    getIdToken: () => getTokenSafe(),
    getIdTokenResult: async () => {
      const token = await getTokenSafe();
      return {
        token,
        claims: { ...user.claims },
        authTime: isoFromSeconds(Number(data.auth_time)),
        expirationTime: isoFromSeconds(Number(data.expires_at)),
        signInProvider: user.loginProvider
      };
    },
    // 確かめ直す（メール確認の状態など）。同じ uid のときだけ中身を入れ替える
    reload: async () => {
      if (typeof refresh !== "function") return;
      let next = null;
      try { next = await refresh(); } catch (e) { return; }
      if (!next || typeof next !== "object" || next.uid !== user.uid) return;
      data = next;
      user.email = typeof next.email === "string" ? next.email : "";
      user.emailVerified = next.email_verified === true;
      user.displayName = safeDisplayName(next.display_name);
      user.photoURL = safePhotoUrl(next.photo_url);
      user.providerData = providerDataFromLoginProvider(next.login_provider, { displayName: user.displayName, photoURL: user.photoURL });
      user.loginProvider = typeof next.login_provider === "string" ? next.login_provider : "";
      user.claims = claimsFromMe(next);
    }
  };
  return user;
}

// ---------- 概要の「ログイン方法」の数（2027-01-02 表示バグ修正） ----------
// 新 Auth の GET /auth/methods が返す methods（[{ provider, email?, linked_at? }]）→ 概要の「ログイン方法」に並べるキー
//   provider は password（SK Hub ID）・google・github・microsoft・line・kakao。password も 1 つのログイン方法として数える
//   （パスキーは methods には入らず passkeys に分かれて返るので、ここでは除く）
//   methods をまだ読めていない（null・配列でない）ときは null。呼び出し側は、いま分かっている分のままにする
export function loginKeysFromMethods(methods) {
  if (!Array.isArray(methods)) return null;
  const keys = [];
  for (const m of methods) {
    const provider = m && typeof m.provider === "string" ? m.provider : "";
    if (!provider || provider === "passkey" || keys.includes(provider)) continue;
    keys.push(provider);
  }
  return keys;
}

// そのセッションの providerData（Firebase の UserInfo と同じ形）→ 概要の「ログイン方法」のキー
//   providerId は Firebase の綴り（google.com など）。"password" は SK Hub ID（メール＋パスワード）
//   新 Auth のセッションでは login_provider を 1 件に直したものなので、GET /auth/methods を読む前は今回のログイン方法 1 つだけになる
const LOGIN_KEY_BY_PROVIDER_ID = {
  "google.com": "google",
  "github.com": "github",
  "microsoft.com": "microsoft",
  "password": "password",
  "line": "line",
  "kakao": "kakao",
  "passkey": "passkey"
};
export function loginKeysFromProviderData(providerData) {
  const keys = [];
  for (const p of Array.isArray(providerData) ? providerData : []) {
    const key = LOGIN_KEY_BY_PROVIDER_ID[String((p && p.providerId) || "")];
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

// 概要の「ログイン方法」に並べるキー（チップとその数）。1 つの方法は 1 つと数える（パスキーは何個登録していても 1 つ）
//   ・isNewAuthSession（V2 の新 Auth のセッション）: GET /auth/methods の methods（password を含む）＋登録しているパスキーが正
//     methods をまだ読めていない（null）ときは、いま分かっている分（providerData ＝ 今回のログイン方法）のまま崩れないようにする
//   ・旧 Firebase のセッション: legacyKeys（loginsOf(user)。LINE・Kakao・パスキーは loadExternalLogins のあとに足される）
export function loginKeysForOverview({ isNewAuthSession = false, methods = null, passkeys = null, providerData = null, legacyKeys = [] } = {}) {
  if (!isNewAuthSession) return Array.isArray(legacyKeys) ? legacyKeys.slice() : [];
  const keys = loginKeysFromMethods(methods) || loginKeysFromProviderData(providerData);
  if (Array.isArray(passkeys) && passkeys.length > 0 && !keys.includes("passkey")) keys.push("passkey");
  return keys;
}

// ---------- ログアウトの寄り道（2027-01-02 表示バグ修正） ----------
// Firebase Authentication の旧セッションはオリジンごと（IndexedDB）に保存されるので、account.sk-hub.jp で signOut(auth) しても
//   sk-hub.jp に残った分は消えない。account.sk-hub.jp からログアウトしたときだけ、sk-hub.jp/login/?signout=1&from=account に
//   1 回寄り道して、sk-hub.jp 側の signOut(auth) も行う。
//   ・寄り道するのは account.sk-hub.jp からだけ。寄り道先は sk-hub.jp なので、そこからは寄り道しない（行き来は最大 1 回・ループしない）
//   ・from=account が付いていたら寄り道しない（届いた URL に付いている印でも止める）
//   ・ホーム画面のアプリ（PWA）では、別のホストに移るとアプリの外が開いてしまうので寄り道しない
//   ・next は https の絶対 URL のときだけ渡す（寄り道先でのログアウトのあと、その URL に戻る）。signout を含む URL には戻さない
export const SIGN_OUT_RELAY_FROM_ACCOUNT = "https://sk-hub.jp/login/?signout=1&from=account";
export function signOutRelayTarget({ hostname = "", standalone = false, arrivedFromPeer = false, next = "" } = {}) {
  if (standalone || arrivedFromPeer) return "";
  if (hostname !== "account.sk-hub.jp") return "";
  const back = String(next || "");
  if (!/^https:\/\//.test(back) || /[?&]signout=/.test(back)) return SIGN_OUT_RELAY_FROM_ACCOUNT;
  return SIGN_OUT_RELAY_FROM_ACCOUNT + "&next=" + encodeURIComponent(back);
}

// もう一方のオリジン（sk-hub.jp）からの寄り道で届いたページか（?signout=1&from=account）
export function isSignOutRelayArrival(search = "") {
  try {
    const q = new URLSearchParams(String(search || ""));
    return q.has("signout") && q.get("from") === "account";
  } catch (e) {
    return false;
  }
}
