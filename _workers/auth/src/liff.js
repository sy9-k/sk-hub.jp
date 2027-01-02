// SK Hub Auth（auth.sk-hub.jp）— LINE ミニアプリ（LIFF）からのログイン（Phase 6 PR 6-12-D）
//
// 旧 sk-api（api.sk-hub.jp の POST /auth/liff）の置き換え。
//   LINE の中で開いた SK Hub のページ（line/center.js・toolbox/shared/line.js）が LIFF SDK のアクセストークンを送ってくるので、
//   LINE 側で「有効なトークンか・許可したチャネルのものか」を確かめ（oauth2/v2.1/verify）、
//   プロフィール（v2/profile）の userId を LINE の sub として auth_identities(provider='line', subject=userId) を引く。
//   見つかれば既存の SK Hub Account（account_uid）で新しいセッションを発行する。
//
//   POST /auth/liff（別名 POST /auth/line/liff）
//     body: { accessToken }
//     200 { token_type, access_token, expires_in, uid, login_provider: "line" } ＋ Set-Cookie（refresh）
//     401 { error: "bad-token" } … verify に通らない・プロフィールが取れない
//     403 { error: "not-linked" } … その LINE ユーザーに繋がった SK Hub Account が無い
//     403 { error: "disabled" } / 503 { error: "not-configured" } / 502 { error: "upstream" }
//
// ・旧 sk-api は create: true で新しい uid を作っていたが、新 Auth は自動でアカウントを作らない（OAuth の not-linked と同じ方針）。
//   LINE だけの新規作成は対象外（Google / GitHub の初回アカウント作成と同じ扱いにそろえる）。
// ・アクセストークンの値・userId・プロフィールはログにもレスポンスにも出さない（名前・アイコンも返さない）。
//   プロフィールの名前・アイコン（displayName / pictureUrl）は表示用として auth_identities の display_name / photo_url に保存し、GET /session/me で返す。

import { json, readJson } from "./http.js";
import { isValidUid, isNewAuthAccountUid, LOGIN_PROVIDERS, sanitizeDisplayName, sanitizePhotoUrl } from "./claims.js";
import { findAuthIdentity, updateAuthIdentityProfile } from "./identities.js";
import { lookupAccountStatusByUid } from "./account-status.js";
import { issueSessionResponse } from "./session-issue.js";

const LINE_API = "https://api.line.me";
const TOKEN_RE = /^[\w.\-~+/=]{20,2000}$/;

// アクセストークンの発行元として許可する LINE のチャネル ID（公開値）
//   env.LINE_LIFF_CHANNEL_IDS（カンマ区切り）→ 無ければ LINE_LOGIN_CHANNEL_ID だけ
//   旧 sk-api の LIFF_CHANNEL_IDS は 2011967990,2011967991,2011967992(ツールボックス),2012009401(アカウントセンター)
export function liffChannelIds(env) {
  const raw = env && typeof env.LINE_LIFF_CHANNEL_IDS === "string" ? env.LINE_LIFF_CHANNEL_IDS.trim() : "";
  if (raw) return raw.split(",").map((s) => s.trim()).filter(Boolean);
  const single = env && typeof env.LINE_LOGIN_CHANNEL_ID === "string" ? env.LINE_LOGIN_CHANNEL_ID.trim() : "";
  return single ? [single] : [];
}

// LIFF のアクセストークンを LINE で確かめ、プロフィールの userId（= LINE の sub）を返す。だめなら null
//   1) GET https://api.line.me/oauth2/v2.1/verify?access_token=… … client_id が許可チャネル・expires_in > 0
//   2) GET https://api.line.me/v2/profile（Bearer）… userId と表示用の displayName / pictureUrl（サニタイズして返す）
export async function verifyLiffAccessToken(env, accessToken) {
  if (typeof accessToken !== "string" || !TOKEN_RE.test(accessToken)) return null;
  const allowed = liffChannelIds(env);
  if (!allowed.length) return null;
  let v;
  try {
    v = await fetch(`${LINE_API}/oauth2/v2.1/verify?access_token=${encodeURIComponent(accessToken)}`);
  } catch (e) {
    return null;
  }
  if (!v.ok) return null;
  const info = await v.json().catch(() => ({}));
  if (!info || !allowed.includes(String(info.client_id || "")) || !(Number(info.expires_in) > 0)) return null;
  let p;
  try {
    p = await fetch(`${LINE_API}/v2/profile`, { headers: { Authorization: `Bearer ${accessToken}` } });
  } catch (e) {
    return null;
  }
  if (!p.ok) return null;
  const prof = await p.json().catch(() => ({}));
  const userId = prof && typeof prof.userId === "string" ? prof.userId : "";
  if (!userId || userId.length > 255) return null;
  return {
    userId,
    displayName: sanitizeDisplayName(prof && prof.displayName),
    pictureUrl: sanitizePhotoUrl(prof && prof.pictureUrl)
  };
}

// 無効化（disabled）されたアカウントにはセッションを出さない（OAuth callback と同じ扱い）
//   Phase 6 PR 6-15: Firebase の accounts:lookup ではなく hub-data の hub_identities.status を見る
async function accountActive(env, uid) {
  if (isNewAuthAccountUid(uid)) return { ok: true };
  const status = await lookupAccountStatusByUid(env, uid);
  if (!status.ok) {
    if (status.error === "not-configured") return { ok: false, status: 503, error: "not-configured" };
    if (status.error === "invalid-token") return { ok: false, status: 403, error: "not-linked" };
    return { ok: false, status: 502, error: "upstream" };
  }
  if (status.disabled) return { ok: false, status: 403, error: "disabled" };
  return { ok: true };
}

// ---------- POST /auth/liff（POST /auth/line/liff） ----------
export async function handleLiffSignIn(request, env, origin) {
  if (!env.DB || (!env.LINE_LOGIN_CHANNEL_ID && !env.LINE_LIFF_CHANNEL_IDS)) return json(503, { error: "not-configured" }, origin);
  if (!origin) return json(403, { error: "origin" }, origin);
  const body = await readJson(request);
  const who = await verifyLiffAccessToken(env, body && body.accessToken);
  if (!who) return json(401, { error: "bad-token" }, origin);

  const identity = await findAuthIdentity(env, "line", who.userId);
  const uid = identity && typeof identity.account_uid === "string" ? identity.account_uid : "";
  if (!isValidUid(uid)) return json(403, { error: "not-linked" }, origin);
  const active = await accountActive(env, uid);
  if (!active.ok) return json(active.status, { error: active.error }, origin);

  // 表示用の名前・アイコンを取り込む（OAuth callback と同じ。空なら既存の保存値を消さないし、列がまだ無い D1 でもログインは止めない）
  try {
    await updateAuthIdentityProfile(env, "line", who.userId, {
      displayName: who.displayName, photoUrl: who.pictureUrl, now: Math.floor(Date.now() / 1000)
    });
  } catch (e) {
    // 表示用の保存に失敗してもログインは続ける
  }

  return issueSessionResponse(env, origin, {
    uid, email: "", emailVerified: false,
    provider: LOGIN_PROVIDERS.LINE
  });
}
