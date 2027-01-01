// Phase 6 PR 6-13-B: AUTH_CLIENT_V2 が true のとき、assets/hub/account.js のセッションの源を新しい認証基盤（auth.sk-hub.jp）にするための部品
//   GET /session/me の応答（{ uid, email, email_verified, login_provider, auth_time, expires_at, source }）を、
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

// providerData の 1 件（Firebase の UserInfo と同じ項目）。分からないログイン方法なら空配列
export function providerDataFromLoginProvider(loginProvider) {
  const id = providerIdForLoginProvider(loginProvider);
  if (!id) return [];
  return [{ providerId: id, uid: "", displayName: "", email: "", phoneNumber: "", photoURL: "" }];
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
  const user = {
    uid: data.uid,
    email: typeof data.email === "string" ? data.email : "",
    emailVerified: data.email_verified === true,
    displayName: "",
    photoURL: "",
    providerData: providerDataFromLoginProvider(data.login_provider),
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
      user.providerData = providerDataFromLoginProvider(next.login_provider);
      user.loginProvider = typeof next.login_provider === "string" ? next.login_provider : "";
      user.claims = claimsFromMe(next);
    }
  };
  return user;
}
