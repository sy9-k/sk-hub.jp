// 招待制（SK Study・SK Office・Y-FILTER. は、いまは招待した人だけが開ける）
//   ・招待 = hub_invites/{メールアドレス（小文字）} に { products: ["study", "office"], ... } を置くこと（開発者が管理画面 /invites/ で追加する）
//     招待すると、使いはじめ方のメールが自動で届く（admin.sk-hub.jp の /api/invite-mail。_workers/admin/README.md）
//   ・招待された人は、その Google アカウントでログインしたときだけ開ける（Google 以外のログインでは開けない）
//   ・早期アクセス = hub_waitlist/{プロダクト}__{メールアドレス}。だれでも 1 回だけ登録できる（読めるのは開発者だけ）
//   ・データの形と権限は y-filter リポジトリの systems/firestore.rules の「hub_invites」「hub_waitlist」
//   ・この画面の判定は、使いはじめの入り口を閉じるためのもの。SK Study のクラスなどの Firestore のデータは、ルール側でも守る（invitedTo('study')）
//   ・SK Hub Office（office.sk-hub.jp）は、office リポジトリの shared/invite-gate.js が bridge（op: "invite"）で聞く
import { doc, getDoc, serverTimestamp, setDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db } from "/assets/hub/account.js";
import { ssoActive, ssoAsk } from "/assets/hub/sso-client.js";
// Phase 5-B: DATA_API_ENABLED が true のときは data.sk-hub.jp の API（GET /authz/invite・POST /hub/waitlist）を使う
import { DATA_API_ENABLED, dataRequest, inviteResult } from "./data-api.js";

export const INVITE_PRODUCTS = { study: "SK Study", office: "SK Office", yfilter: "Y-FILTER." };
export const WAITING_URL = (product) => `/waiting/?product=${encodeURIComponent(product)}`;

export const emailKey = (email) => String(email || "").trim().toLowerCase();
const EMAIL_RE = /^[^\s@/]{1,64}@[^\s@/]{1,190}\.[^\s@/]{2,}$/;
export const validEmail = (email) => EMAIL_RE.test(emailKey(email)) && emailKey(email).length <= 254;

// ログイン引き継ぎ（account.sk-hub.jp）で入ったセッションの、本物のログインの情報（メールアドレス・ログインの方法・メールアドレスを確かめたか）
//   signInWithCustomToken で入ると sign_in_provider は "custom" になり、providerData も空になるため、
//   account.sk-hub.jp の見えない iframe（assets/hub/sso.js）の { op: "session" } に聞く（assets/hub/sso-client.js の ssoAsk）
//   答えが返らないとき（iframe が開けない・時間切れ）は null。10 秒だけ覚えて、すぐには聞き直さない
const SSO_INFO_TTL = 10000;
const ssoInfoCache = new Map(); // uid → { at, info }
async function ssoAccountInfo(user) {
  const cached = ssoInfoCache.get(user.uid);
  if (cached && (cached.info || Date.now() - cached.at < SSO_INFO_TTL)) return cached.info;
  let info = null;
  try {
    if (ssoActive()) {
      const s = await ssoAsk("session");
      if (s && s.uid === user.uid && Array.isArray(s.providers)) {
        info = { email: String(s.email || ""), emailVerified: !!s.emailVerified, providers: s.providers.map(String) };
      }
    }
  } catch (e) { info = null; }
  ssoInfoCache.set(user.uid, { at: Date.now(), info });
  return info;
}

// 招待されているか。{ ok, reason }  reason: not-google（Google 以外でログイン）/ not-invited（招待されていない）
// 確かめられなかったとき（ネットワークなど）は例外を投げる
export async function inviteStatus(user, product) {
  const tok = await user.getIdTokenResult();
  const claims = (tok && tok.claims) || {};
  if (DATA_API_ENABLED) {
    // 招待の判定は data.sk-hub.jp の GET /authz/invite?product= に任せる（トークンのログイン方法＋メール確認済みで判定。Google 限定）
    //   ログイン引き継ぎ（account.sk-hub.jp）で入ったセッションは custom トークンの写し（sign_in_provider: custom・sso: true）で、
    //   本物のログインの情報を持たない。そのときは account.sk-hub.jp の本物の ID トークン（sso.html から受け取る）で判定する
    let token = await user.getIdToken();
    const bridged = claims.sso === true && claims.hub_id !== true && !claims.skLogin && tok.signInProvider === "custom";
    if (bridged) {
      let s = null;
      try { if (ssoActive()) s = await ssoAsk("session"); } catch (e) { s = null; }
      if (!s || s.uid !== user.uid || !s.token) throw new Error("sso-unverified"); // 確かめられない（呼ぶ側は「接続できない」として否定しない）
      token = s.token;
    }
    const res = await dataRequest(`/authz/invite?product=${encodeURIComponent(product)}`, { token });
    return inviteResult(res);
  }
  let email = user.email || "";
  let verified = !!user.emailVerified;
  let google = tok.signInProvider === "google.com";
  if (!google && claims.sso === true) {
    // ログイン引き継ぎで入った人（account.sk-hub.jp でログインしている人）。本物のログインを iframe に聞いて判断する
    const info = await ssoAccountInfo(user);
    if (info) {
      google = info.providers.includes("google.com");
      email = info.email || email;
      verified = info.emailVerified;
    } else if (claims.google === true && claims.email) {
      // Worker（_workers/sso）が本物のログインの情報をクレームに載せているときの控え（iframe に聞けないとき）。
      //   いまの Worker は載せていないので、これは使われない（載せる場合は worker.js の customToken に足す。デプロイが要る）
      google = true;
      email = String(claims.email);
      verified = true;
    } else {
      // どちらでも確かめられない（呼び出し側は「接続できない」として扱い、否定はしない）
      throw new Error("sso-unverified");
    }
  }
  if (!google) return { ok: false, reason: "not-google" };
  if (!email || !verified) return { ok: false, reason: "not-invited" };
  const snap = await getDoc(doc(db, "hub_invites", emailKey(email)));
  const data = snap.exists() ? snap.data() : null;
  const ok = !!data && Array.isArray(data.products) && (data.products.includes(product) || data.products.includes("*"));
  return ok ? { ok: true } : { ok: false, reason: "not-invited" };
}

// 早期アクセスに登録する。登録済みのときは { already: true }
export async function joinWaitlist(product, email) {
  const e = emailKey(email);
  if (!INVITE_PRODUCTS[product]) throw new Error("product");
  if (!validEmail(e)) throw new Error("email");
  if (DATA_API_ENABLED) {
    // 新規 201 { ok, already: false }　登録済み 200 { ok, already: true }
    const res = await dataRequest("/hub/waitlist", { method: "POST", body: { product, email: e } });
    return { already: !!(res && res.already) };
  }
  try {
    await setDoc(doc(db, "hub_waitlist", `${product}__${e}`), { product, email: e, createdAt: serverTimestamp() });
    return { already: false };
  } catch (err) {
    // 同じ人が 2 回目に登録すると、ルールが断る（更新はできない）= 登録済み
    if (err && err.code === "permission-denied") return { already: true };
    throw err;
  }
}
