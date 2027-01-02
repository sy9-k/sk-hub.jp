// POST /v1/artichoke/register（HMAC 署名必須・中央からのサーバー間呼び出し専用）
//
// 契約（Artichoke 中央 handleRegister → 系列 /v1/artichoke/register）:
//   リクエスト: { id, password?, name? }
//   成功: 201 { ok: true, registered: true, user: { id, name } }
//         （中央は「HTTP 2xx かつ ok !== false かつ registered === true」を登録成功とみなす）
//   主な失敗: 400 invalid_id / 400 invalid_password / 409 id_exists
//   共通レール由来: 401 series_auth_required / series_auth_expired / series_auth_invalid、
//                   503 series_auth_unavailable、413 request_too_large、400 invalid_json、405 method_not_allowed
//
// SK 系列の設計（千太郎さんの設計ドキュメント「SK系列」2026-12-20）:
//   - 表の認証は SK Hub Account（新 Auth / sk-hub-auth のセッション。Phase 6 PR 6-17-A までは Firebase）。ログインは新 Auth のまま。
//   - register は「裏アカウント（shadow_accounts: id = sk_ + lowercase(sk_uid)）の作成」口。
//     アカウント作成時に完全ランダムなパスワードを生成し、PBKDF2-HMAC-SHA-256 + ランダム salt で
//     ハッシュ化して shadow_credentials に保存する（平文は保存しない・返さない・ログに出さない）。
//   - リクエストの password は中央の契約上 8–128 文字で送られてくるが、SK の資格情報としては使わない
//     （保存もハッシュ化もしない。値があれば中央と同じ規則で形式だけ検査する）。
//   - 同じ id が既に shadow_accounts にあれば 409 id_exists（既存の行・資格情報は変更しない＝再送しても安全）。
//
// ID 長について（中央 artichoke-account との整合）:
//   SK の shadow_id は「sk_」+ lowercase(sk_uid) で、Firebase UID が 25 文字前後のため 28 文字前後になる。
//   中央の login / verify / data / revoke（util.js の normalizeUserId）は 1–64 文字だが、
//   中央 /v1/auth/register の validateRegisterId（artichoke-worker/src/index.js・1–20 文字）だけが短い。
//   → SK 側は中央の他経路と同じ 1–64 文字（sk_ 接頭辞必須）を正として受け付ける（短縮 ID は作らない）。
//   中央の /v1/auth/register から series_id:"sk" で登録するには、中央 validateRegisterId の上限を 64 に
//   緩める調整が必要（2026-12-20 せんたろうさん回答「1: はい、やっといて大丈夫」）。中央 Worker は今回触っていない。
import { HttpError, json, normalizeId } from "../http.js";
import { ensureShadowCredential } from "../shadow-password.js";

// id は normalizeId（トリム＋小文字化・1–64 文字・許可文字）を通したあとで sk_ 接頭辞と後続 1 文字以上を要求する
const SK_SHADOW_ID = /^sk_[a-z0-9._~!$&'()*+,;=:@%-]+$/;
const MAX_NAME_CHARS = 80;
const PASSWORD_MIN_CHARS = 8;
const PASSWORD_MAX_CHARS = 128;

export async function handleRegister(env, body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "invalid_id", "ID is required.");
  }
  const id = normalizeId(body.id);
  if (!SK_SHADOW_ID.test(id)) {
    throw new HttpError(400, "invalid_id", "ID must be an SK shadow id (sk_ + lowercase(sk_uid)).");
  }
  // 中央の validateRegisterPassword と同じ規則（8–128 文字・Unicode コードポイント数）。
  // 値そのものは資格情報として使わない（保存もハッシュ化もしない・ログにも出さない）。
  if (body.password !== undefined && body.password !== null) {
    if (typeof body.password !== "string") {
      throw new HttpError(400, "invalid_password", "Password must be a string.");
    }
    const length = [...body.password].length;
    if (length < PASSWORD_MIN_CHARS || length > PASSWORD_MAX_CHARS) {
      throw new HttpError(400, "invalid_password", "Password must be 8-128 characters.");
    }
  }
  const name =
    typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, MAX_NAME_CHARS) : null;

  const now = Date.now();
  const existing = await env.DB.prepare("SELECT id, name FROM shadow_accounts WHERE id = ? LIMIT 1").bind(id).first();
  if (existing) {
    throw new HttpError(409, "id_exists", "This ID is already registered.");
  }

  // account_uid は本来の大文字小文字の sk_uid だが、register には小文字化された id しか来ないため、
  // 小文字の uid（id から sk_ を除いた部分）を仮の値として置く。
  // 後で /v1/shadow/from-firebase が本物の UID（元の大文字小文字）で来たとき、そこが同じアカウントなら
  // shadow.js の upsertShadowAccount が account_uid を本来の表記に直す（大文字小文字だけが違う別人は弾く）。
  const accountUid = id.slice(3);
  try {
    await env.DB.prepare(
      "INSERT INTO shadow_accounts (id, account_uid, email, name, created_at, last_login_at) VALUES (?,?,?,?,?,?)"
    ).bind(id, accountUid, null, name, now, null).run();
  } catch (error) {
    // 同時実行で先に入った行・UNIQUE 制約（account_uid）に当たった場合は既存と同じ扱い（id_exists）
    const again = await env.DB.prepare("SELECT id FROM shadow_accounts WHERE id = ? LIMIT 1").bind(id).first();
    if (again) throw new HttpError(409, "id_exists", "This ID is already registered.");
    throw error;
  }

  // 裏アカウントのパスワード（完全ランダム）をハッシュ化して保存する。平文はここから外へ出さない。
  try {
    await ensureShadowCredential(env, id, now);
  } catch (error) {
    // 資格情報を作れなかったら、作った shadow_accounts 行を片付けて中途半端なアカウントを残さない
    await env.DB.prepare("DELETE FROM shadow_accounts WHERE id = ?").bind(id).run().catch(() => {});
    throw error;
  }

  return json({ ok: true, registered: true, user: { id, name } }, 201);
}
