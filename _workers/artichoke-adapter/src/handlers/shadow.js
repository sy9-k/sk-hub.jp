// POST /v1/shadow/from-firebase（ブラウザ公開口。CORS・Origin は index.js で完全一致だけ許可）
// Firebase の ID トークンを accounts:lookup で確かめ、その Firebase ユーザーが属する SK Hub Account（sk_uid）を解決して、
// shadow_accounts（id = "sk_" + lowercase(sk_uid)）と shadow_firebase_links を upsert する。
//
// uid 解決（PLAN.md §3.2）:
//   (a) accounts/{uid} が実在 → その uid が sk_uid（Google / GitHub / カスタムトークン等）
//   (b) sign_in_provider == "password" → Firestore hub_identities/{uid}.accountUid を読む
//   どちらでもなければ 409 account_not_linked（shadow は作らない）
//
// - lowercase 衝突（sk_ + lowercase が同じで別 sk_uid）は 409 shadow_id_conflict で止める（PLAN §6⑩）
// - 同じメールの別 shadow_id は 409 shadow_email_conflict（PLAN §7①）
// - 乱数パスワードは作らない（パスワードは Firebase 側にある）。ID トークンは保存しない・ログに出さない
import { HttpError, json, normalizeId } from "../http.js";
import { firestoreDocExists, jwtPayload, lookupIdToken, readHubIdentityAccountUid } from "../firebase.js";

const NEXT = "sign_out_firebase_and_use_shadow_id";

export async function handleShadowFromFirebase(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    throw new HttpError(400, "invalid_json", "Invalid JSON.");
  }
  if (!body || typeof body !== "object") throw new HttpError(400, "invalid_json", "Invalid JSON.");
  const idToken = typeof body.idToken === "string" ? body.idToken : "";
  if (!idToken) throw new HttpError(401, "invalid_token", "Firebase ID token is required.");

  const user = await lookupIdToken(env, idToken);
  if (!user) throw new HttpError(401, "invalid_token", "Firebase ID token is invalid.");
  if (user.disabled) throw new HttpError(403, "account_disabled", "This account is disabled.");

  const payload = jwtPayload(idToken);
  const signInProvider = String((payload && payload.firebase && payload.firebase.sign_in_provider) || "");

  // (a) accounts/{uid} が実在 → その uid が sk_uid
  let skUid = "";
  if (await firestoreDocExists(env, `accounts/${encodeURIComponent(user.uid)}`)) {
    skUid = user.uid;
  } else if (signInProvider === "password") {
    // (b) SK Hub ID（別 Firebase UID の identity_uid）→ hub_identities/{uid}.accountUid
    const accountUid = await readHubIdentityAccountUid(env, user.uid);
    if (accountUid && await firestoreDocExists(env, `accounts/${encodeURIComponent(accountUid)}`)) skUid = accountUid;
  }
  if (!skUid) throw new HttpError(409, "account_not_linked", "This account is not linked to an SK Hub Account.");

  // Artichoke の user_id = "sk_" + lowercase(sk_uid)。中央の normalizeUserId と同じ規則で検査する
  let shadowId;
  try {
    shadowId = normalizeId(`sk_${String(skUid).toLowerCase()}`);
  } catch {
    throw new HttpError(409, "account_not_linkable", "This account UID cannot be mapped to an Artichoke user id.");
  }
  if (shadowId !== `sk_${String(skUid).toLowerCase()}`) {
    throw new HttpError(409, "account_not_linkable", "This account UID cannot be mapped to an Artichoke user id.");
  }

  const email = typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
  const name = typeof user.displayName === "string" && user.displayName ? user.displayName.slice(0, 200) : null;
  const now = Date.now();

  const { created } = await upsertShadowAccount(env, { shadowId, skUid, email, name, now });
  await upsertFirebaseLink(env, { firebaseUid: user.uid, shadowId, now });

  return json(
    { ok: true, shadow_id: shadowId, created, login_option: "firebase", next: NEXT },
    created ? 201 : 200
  );
}

const findShadow = (env, id) =>
  env.DB.prepare("SELECT id, account_uid, email, name FROM shadow_accounts WHERE id = ? LIMIT 1").bind(id).first();

const findShadowByEmail = (env, email) =>
  env.DB.prepare("SELECT id FROM shadow_accounts WHERE email = ? LIMIT 1").bind(email).first();

async function touchShadow(env, { shadowId, email, name, now }) {
  await env.DB.prepare(
    "UPDATE shadow_accounts SET last_login_at = ?, email = COALESCE(email, ?), name = COALESCE(name, ?) WHERE id = ?"
  ).bind(now, email || null, name, shadowId).run();
}

async function upsertShadowAccount(env, { shadowId, skUid, email, name, now }) {
  const existing = await findShadow(env, shadowId);
  if (existing) {
    // lowercase 衝突: 同じ id に別の sk_uid（大文字小文字だけ違う別人）を入れない
    if (existing.account_uid !== skUid) {
      throw new HttpError(409, "shadow_id_conflict", "shadow_id is already used by another account.");
    }
    await touchShadow(env, { shadowId, email, name, now });
    return { created: false };
  }
  if (email) {
    const sameEmail = await findShadowByEmail(env, email);
    if (sameEmail && sameEmail.id !== shadowId) {
      throw new HttpError(409, "shadow_email_conflict", "This email is already mapped to another account.");
    }
  }
  try {
    await env.DB.prepare(
      "INSERT INTO shadow_accounts (id, account_uid, email, name, created_at, last_login_at) VALUES (?,?,?,?,?,?)"
    ).bind(shadowId, skUid, email || null, name, now, now).run();
    return { created: true };
  } catch (error) {
    // 同時実行で入った行・UNIQUE 制約（account_uid / email）を読み直して判定する
    const again = await findShadow(env, shadowId);
    if (again) {
      if (again.account_uid !== skUid) {
        throw new HttpError(409, "shadow_id_conflict", "shadow_id is already used by another account.");
      }
      await touchShadow(env, { shadowId, email, name, now });
      return { created: false };
    }
    if (email) {
      const sameEmail = await findShadowByEmail(env, email);
      if (sameEmail && sameEmail.id !== shadowId) {
        throw new HttpError(409, "shadow_email_conflict", "This email is already mapped to another account.");
      }
    }
    throw error;
  }
}

async function upsertFirebaseLink(env, { firebaseUid, shadowId, now }) {
  const existing = await env.DB.prepare(
    "SELECT shadow_id FROM shadow_firebase_links WHERE firebase_uid = ? LIMIT 1"
  ).bind(firebaseUid).first();
  if (existing) {
    if (existing.shadow_id !== shadowId) {
      throw new HttpError(409, "link_conflict", "This Firebase account is linked to another shadow account.");
    }
    return;
  }
  try {
    await env.DB.prepare(
      "INSERT INTO shadow_firebase_links (firebase_uid, shadow_id, created_at) VALUES (?,?,?)"
    ).bind(firebaseUid, shadowId, now).run();
  } catch (error) {
    const again = await env.DB.prepare(
      "SELECT shadow_id FROM shadow_firebase_links WHERE firebase_uid = ? LIMIT 1"
    ).bind(firebaseUid).first();
    if (!again || again.shadow_id !== shadowId) {
      throw new HttpError(409, "link_conflict", "This Firebase account is linked to another shadow account.");
    }
  }
}
