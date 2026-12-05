// 招待制（SK Study・SK Office・Y-FILTER. は、いまは招待した人だけが開ける）
//   ・招待 = hub_invites/{メールアドレス（小文字）} に { products: ["study", "office"], ... } を置くこと（開発者が管理画面 /invites/ で追加する）
//     招待すると、使いはじめ方のメールが自動で届く（admin.sk-hub.jp の /api/invite-mail。_workers/admin/README.md）
//   ・招待された人は、その Google アカウントでログインしたときだけ開ける（Google 以外のログインでは開けない）
//   ・ドメイン招待 = hub_invite_domains/{ドメイン（小文字）} に { products, label, ... } を置くこと。学校・教育機関ごとに 1 回登録すれば、
//     そのドメインの Google アカウント（メール確認ずみ）の全員が、個別に招待しなくても開ける。gmail.com などの無料メールのドメインは登録できない
//     データの形と権限は、このリポジトリの _study-domain-invite-rules.md（y-filter の systems/firestore.rules に足す分）
//   ・早期アクセス = hub_waitlist/{プロダクト}__{メールアドレス}。だれでも 1 回だけ登録できる（読めるのは開発者だけ）
//   ・データの形と権限は y-filter リポジトリの systems/firestore.rules の「hub_invites」「hub_waitlist」
//   ・この画面の判定は、使いはじめの入り口を閉じるためのもの。SK Study のクラスなどの Firestore のデータは、ルール側でも守る（invitedTo('study')）
//   ・SK Hub Office（office.sk-hub.jp）は、office リポジトリの shared/invite-gate.js が bridge（op: "invite"）で聞く
import { doc, getDoc, serverTimestamp, setDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db } from "/assets/hub/account.js";

export const INVITE_PRODUCTS = { study: "SK Study", office: "SK Office", yfilter: "Y-FILTER." };
export const WAITING_URL = (product) => `/waiting/?product=${encodeURIComponent(product)}`;

export const emailKey = (email) => String(email || "").trim().toLowerCase();

// ドメイン招待に使えない（だれでも取れる）メールのドメイン。ルールの側にも同じ一覧がある（_study-domain-invite-rules.md）
export const FREE_MAIL_DOMAINS = ["gmail.com", "googlemail.com", "yahoo.co.jp", "yahoo.com", "outlook.com", "outlook.jp", "hotmail.com", "hotmail.co.jp", "live.com", "live.jp", "icloud.com", "me.com", "docomo.ne.jp", "ezweb.ne.jp", "au.com", "softbank.ne.jp", "i.softbank.jp", "ymobile.ne.jp", "nifty.com", "biglobe.ne.jp", "ocn.ne.jp", "proton.me", "protonmail.com"];
export const domainKey = (d) => String(d || "").trim().toLowerCase().replace(/^@/, "");
const DOMAIN_RE = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
export const validDomain = (d) => DOMAIN_RE.test(domainKey(d)) && !FREE_MAIL_DOMAINS.includes(domainKey(d));
const includesProduct = (data, product) => !!data && Array.isArray(data.products) && (data.products.includes(product) || data.products.includes("*"));
const EMAIL_RE = /^[^\s@/]{1,64}@[^\s@/]{1,190}\.[^\s@/]{2,}$/;
export const validEmail = (email) => EMAIL_RE.test(emailKey(email)) && emailKey(email).length <= 254;

// 招待されているか。{ ok, reason }  reason: not-google（Google 以外でログイン）/ not-invited（招待されていない）
// 確かめられなかったとき（ネットワークなど）は例外を投げる
export async function inviteStatus(user, product) {
  const tok = await user.getIdTokenResult();
  if (tok.signInProvider !== "google.com") return { ok: false, reason: "not-google" };
  if (!user.email || !user.emailVerified) return { ok: false, reason: "not-invited" };
  const email = emailKey(user.email);
  const snap = await getDoc(doc(db, "hub_invites", email));
  if (includesProduct(snap.exists() ? snap.data() : null, product)) return { ok: true };
  // 個別の招待がなければ、ドメイン招待（学校・教育機関）を見る。読めなかったとき（ルール未反映など）は「招待なし」として扱う
  const domain = email.slice(email.lastIndexOf("@") + 1);
  if (domain && !FREE_MAIL_DOMAINS.includes(domain)) {
    try {
      const dsnap = await getDoc(doc(db, "hub_invite_domains", domain));
      if (includesProduct(dsnap.exists() ? dsnap.data() : null, product)) return { ok: true, via: "domain" };
    } catch (err) {
      if (!(err && err.code === "permission-denied")) throw err;
    }
  }
  return { ok: false, reason: "not-invited" };
}

// 早期アクセスに登録する。登録済みのときは { already: true }
export async function joinWaitlist(product, email) {
  const e = emailKey(email);
  if (!INVITE_PRODUCTS[product]) throw new Error("product");
  if (!validEmail(e)) throw new Error("email");
  try {
    await setDoc(doc(db, "hub_waitlist", `${product}__${e}`), { product, email: e, createdAt: serverTimestamp() });
    return { already: false };
  } catch (err) {
    // 同じ人が 2 回目に登録すると、ルールが断る（更新はできない）= 登録済み
    if (err && err.code === "permission-denied") return { already: true };
    throw err;
  }
}
