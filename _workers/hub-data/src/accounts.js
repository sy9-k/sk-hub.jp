// SK Hub Data（data.sk-hub.jp）— Firestore → Cloudflare 移行 Phase 4-B: accounts 本体と notices の API
//
// 設計: work/sk-hub-phase4b/DESIGN.md。スキーマは schema.sql の accounts・notices。
// ・元の Firestore ルール（firestore-rules-prod-2026-12-26.txt の match /accounts/{uid} と /notices/{noticeId}）を
//   Worker の認可・検証へ写したもの。値の検証はルールの size()（UTF-8 のバイト数）に合わせる。
// ・時刻（createdAt・termsAgreedAt・noticesSeenAt・seen.at・services.*.connectedAt）はすべてサーバ時刻。
//   クライアントの時刻は受け取らない（ルールの request.time と同じ役割）。
// ・update の 2 分岐（規約への同意し直しだけ / profile・settings・region・services・seen）を 1 本の PATCH にまとめ、
//   termsVersion はほかの項目と同時に送れないようにする（terms-exclusive）。
//   services は接続済みサービスの設定の部分更新（Phase 5-D-1: { malu: { historySync: boolean } } だけ）
// ・JSON 列（profile_json・settings_json・services_json・seen_json）の read-modify-write は、
//   読んだ値と同じときだけ書き込む CAS（楽観ロック）で最大 3 回までやり直す（同時更新で片方の変更を消さない）。
// ・PATCH の対象になる書き込み系 /me/* は RATE_LIMIT を uid ごとに 1 回呼ぶ（キー account-write:<uid>）。
//   開発者のお知らせ作成（POST /accounts/:uid/notices）は一斉送信で uid ごとに呼ぶため、レート制限は付けない（認可で守る）。
// ・ログ・レスポンスにメールアドレス・トークン・値は出さない（エラーはコードだけ）。

import {
  json, readJson, isValidUid, isBoundedString, byteLength, rateLimitKey
} from "./http.js";
import { isDeveloper, checkInternal } from "./auth.js";
import { verifiedGoogle, myEmail, isValidEmailString, mcpTablesPresent } from "./phase4d-core.js";

// Firestore ルールと対応する列挙（assets/hub/account.js の REGIONS・PROFILE_COLORS・SERVICES と同じ）
export const REGIONS = ["jp", "kr", "cn", "tw", "eu", "global"];
export const PROFILE_AVATARS = ["google", "letter"];
export const PROFILE_COLORS = ["blue", "green", "amber", "violet", "pink", "teal"];
export const LANGS = ["ja", "en", "zh-CN", "zh-TW", "ko"];
export const SERVICE_KEYS = ["yfilter", "malu", "nagi", "toolbox", "study", "saetab", "zhisight", "zhiboxsummary"];
export const NOTICE_KINDS = ["reply", "info"];

// 上限（Firestore ルールの size() は UTF-8 バイト数。schema.sql の length() は文字数なので、厳しいほうのバイト数をここで見る）
export const TERMS_VERSION_MAX_BYTES = 20;
export const PROFILE_NAME_MAX_BYTES = 40;
export const SETTINGS_JSON_MAX_BYTES = 4000;
export const SEEN_TZ_MAX_BYTES = 64;
export const SEEN_IDS_MAX = 5;
export const SEEN_ID_MAX_BYTES = 64;
export const NOTICE_TITLE_MAX_BYTES = 120;
export const NOTICE_BODY_MAX_BYTES = 5000;
export const NOTICE_CONTACT_ID_MAX_BYTES = 64;
export const NOTICE_ID_MAX_CHARS = 128;

const ACCOUNT_COLUMNS = "uid, terms_version, terms_agreed_at, created_at, region, profile_json, settings_json, services_json, notices_seen_at, seen_json";
const NOTICE_COLUMNS = "notice_id, kind, title, body, contact_id, created_at";
const WRITE_RATE_PREFIX = "account-write";

// ---------- 行 → レスポンス ----------

function parseObject(raw) {
  if (raw == null) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

export function accountView(row) {
  if (!row) return null;
  return {
    uid: row.uid,
    termsVersion: row.terms_version,
    termsAgreedAt: row.terms_agreed_at,
    createdAt: row.created_at,
    region: row.region == null ? null : row.region,
    profile: parseObject(row.profile_json),
    settings: parseObject(row.settings_json),
    services: parseObject(row.services_json),
    noticesSeenAt: row.notices_seen_at == null ? null : row.notices_seen_at,
    seen: parseObject(row.seen_json)
  };
}

export function noticeView(row) {
  return {
    id: row.notice_id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    contactId: row.contact_id == null ? null : row.contact_id,
    createdAt: row.created_at
  };
}

// ---------- 検証（問題なければ null、駄目ならエラーコード） ----------

export function validateProfile(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return "invalid-profile";
  for (const k of Object.keys(p)) if (!["name", "avatar", "color"].includes(k)) return "invalid-profile";
  if ("name" in p && !(typeof p.name === "string" && byteLength(p.name) <= PROFILE_NAME_MAX_BYTES)) return "invalid-profile";
  if ("avatar" in p && !PROFILE_AVATARS.includes(p.avatar)) return "invalid-profile";
  if ("color" in p && !PROFILE_COLORS.includes(p.color)) return "invalid-profile";
  return null;
}

// 接続済みサービスの設定の部分更新（PATCH /me/account の services）。いまは MALU の historySync（真偽）だけ
//   問題なければ null、駄目ならエラーコード
export function validateServicesPatch(s) {
  if (!s || typeof s !== "object" || Array.isArray(s)) return "invalid-services";
  const keys = Object.keys(s);
  if (!keys.length) return "invalid-services";
  for (const k of keys) {
    if (k !== "malu") return "invalid-services";
    const v = s[k];
    if (!v || typeof v !== "object" || Array.isArray(v)) return "invalid-services";
    const fields = Object.keys(v);
    if (!fields.length) return "invalid-services";
    for (const f of fields) {
      if (f !== "historySync") return "invalid-services";
      if (typeof v[f] !== "boolean") return "invalid-services";
    }
  }
  return null;
}

// settings は部分更新（送ったキーだけを既存に重ねる）。値は文字列だけ（null での削除は受け付けない）
export function validateSettingsPatch(s) {
  if (!s || typeof s !== "object" || Array.isArray(s)) return "invalid-settings";
  const keys = Object.keys(s);
  if (!keys.length) return "invalid-settings";
  for (const k of keys) {
    if (!["lang", "malu", "qrdrop"].includes(k)) return "invalid-settings";
    if (k === "lang") {
      if (!LANGS.includes(s.lang)) return "invalid-settings";
    } else if (!(typeof s[k] === "string" && byteLength(s[k]) <= SETTINGS_JSON_MAX_BYTES)) {
      return "invalid-settings";
    }
  }
  return null;
}

export function validateServiceList(list) {
  if (!Array.isArray(list) || list.length > SERVICE_KEYS.length) return "invalid-service-list";
  const seen = new Set();
  for (const k of list) {
    if (typeof k !== "string" || !SERVICE_KEYS.includes(k)) return "invalid-service";
    if (seen.has(k)) return "invalid-service-list";
    seen.add(k);
  }
  return null;
}

// seen: { tz, ids }（at はサーバで入れる。クライアントの at は受け取らない）
export function validateSeen(s) {
  if (!s || typeof s !== "object" || Array.isArray(s)) return "invalid-seen";
  for (const k of Object.keys(s)) if (!["tz", "ids"].includes(k)) return "invalid-seen";
  if (!(typeof s.tz === "string" && byteLength(s.tz) <= SEEN_TZ_MAX_BYTES)) return "invalid-seen";
  if (!Array.isArray(s.ids) || s.ids.length > SEEN_IDS_MAX) return "invalid-seen";
  for (const id of s.ids) {
    if (!(typeof id === "string" && id.length > 0 && byteLength(id) <= SEEN_ID_MAX_BYTES)) return "invalid-seen";
  }
  return null;
}

export function isValidNoticeId(id) {
  return typeof id === "string" && id.length >= 1 && id.length <= NOTICE_ID_MAX_CHARS
    && !id.includes("/") && id !== "." && id !== "..";
}

// ---------- /me/account（本人） ----------

export async function handleGetMyAccount({ env, origin, principal }) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  const row = await env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE uid = ?`).bind(principal.uid).first();
  return json(200, { account: accountView(row) }, { origin });
}

// 規約への同意の記録（アカウントの作成）。termsVersion 任意（20 バイト以内）・region 任意
export async function handleCreateMyAccount({ request, env, origin, principal }) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  const limited = await rateLimitKey(env, `${WRITE_RATE_PREFIX}:${principal.uid}`, origin);
  if (limited) return limited;

  const parsed = await readJson(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;

  for (const k of Object.keys(b)) if (k !== "termsVersion" && k !== "region") return json(400, { error: "invalid-field" }, { origin });
  if (!isBoundedString(b.termsVersion, 0, TERMS_VERSION_MAX_BYTES)) return json(400, { error: "invalid-terms-version" }, { origin });
  let region = null;
  if ("region" in b) {
    if (!REGIONS.includes(b.region)) return json(400, { error: "invalid-region" }, { origin });
    region = b.region;
  }

  const now = Date.now();
  const res = await env.DB.prepare(
    "INSERT OR IGNORE INTO accounts (uid, terms_version, terms_agreed_at, created_at, region) VALUES (?, ?, ?, ?, ?)"
  ).bind(principal.uid, b.termsVersion, now, now, region).run();
  if (!(res && res.meta && Number(res.meta.changes) > 0)) return json(409, { error: "already-exists" }, { origin });

  const row = await env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE uid = ?`).bind(principal.uid).first();
  return json(201, { account: accountView(row) }, { origin });
}

// 部分更新: { termsVersion }（これだけ）| { profile?, settings?, region?, connect?, disconnect?, services?, seen? }
export async function handleUpdateMyAccount({ request, env, origin, principal }) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  const limited = await rateLimitKey(env, `${WRITE_RATE_PREFIX}:${principal.uid}`, origin);
  if (limited) return limited;

  const parsed = await readJson(request, 32 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;

  const keys = Object.keys(b);
  if (!keys.length) return json(400, { error: "no-fields" }, { origin });
  const allowed = ["termsVersion", "profile", "settings", "region", "connect", "disconnect", "services", "seen"];
  for (const k of keys) if (!allowed.includes(k)) return json(400, { error: "invalid-field" }, { origin });

  if ("termsVersion" in b) {
    // 規約への同意し直しは、ほかの項目と同じ更新に混ぜない（Firestore ルールの 2 分岐と同じ）
    if (keys.length > 1) return json(400, { error: "terms-exclusive" }, { origin });
    if (!isBoundedString(b.termsVersion, 0, TERMS_VERSION_MAX_BYTES)) return json(400, { error: "invalid-terms-version" }, { origin });
  }
  if ("profile" in b) {
    const e = validateProfile(b.profile);
    if (e) return json(400, { error: e }, { origin });
  }
  if ("settings" in b) {
    const e = validateSettingsPatch(b.settings);
    if (e) return json(400, { error: e }, { origin });
  }
  if ("region" in b && !REGIONS.includes(b.region)) return json(400, { error: "invalid-region" }, { origin });
  let connect = [], disconnect = [];
  if ("connect" in b) {
    const e = validateServiceList(b.connect);
    if (e) return json(400, { error: e }, { origin });
    connect = b.connect;
  }
  if ("disconnect" in b) {
    const e = validateServiceList(b.disconnect);
    if (e) return json(400, { error: e }, { origin });
    disconnect = b.disconnect;
  }
  if (connect.some((k) => disconnect.includes(k))) return json(400, { error: "conflict-service" }, { origin });
  // Phase 5-D-1: 接続済みサービスの設定の部分更新（いまは { malu: { historySync: true|false } } だけ）。
  //   MALU の検索履歴の同期の切りかえ（4-D の PUT /me/malu/history が historySync === true を要求する）
  let servicePatch = null;
  if ("services" in b) {
    const e = validateServicesPatch(b.services);
    if (e) return json(400, { error: e }, { origin });
    servicePatch = b.services;
  }
  if ("seen" in b) {
    const e = validateSeen(b.seen);
    if (e) return json(400, { error: e }, { origin });
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE uid = ?`).bind(principal.uid).first();
    if (!row) return json(404, { error: "no-account" }, { origin });
    const now = Date.now();

    let termsVersion = row.terms_version, termsAgreedAt = row.terms_agreed_at, region = row.region;
    let profileJson = row.profile_json, settingsJson = row.settings_json, servicesJson = row.services_json, seenJson = row.seen_json;

    if ("termsVersion" in b) { termsVersion = b.termsVersion; termsAgreedAt = now; }
    if ("profile" in b) profileJson = JSON.stringify(b.profile);
    if ("settings" in b) settingsJson = JSON.stringify({ ...(parseObject(row.settings_json) || {}), ...b.settings });
    if ("region" in b) region = b.region;
    if (connect.length || disconnect.length || servicePatch) {
      const services = { ...(parseObject(row.services_json) || {}) };
      for (const k of connect) services[k] = { connectedAt: now };
      for (const k of disconnect) delete services[k];
      if (servicePatch) {
        for (const [k, patch] of Object.entries(servicePatch)) {
          const cur = services[k];
          if (!cur || typeof cur !== "object" || Array.isArray(cur)) return json(400, { error: "not-connected" }, { origin });
          services[k] = { ...cur, ...patch };
        }
      }
      servicesJson = JSON.stringify(services);
    }
    if ("seen" in b) seenJson = JSON.stringify({ tz: b.seen.tz, ids: b.seen.ids, at: now });

    const res = await env.DB.prepare(
      "UPDATE accounts SET terms_version = ?, terms_agreed_at = ?, region = ?, profile_json = ?, settings_json = ?, services_json = ?, seen_json = ? " +
      "WHERE uid = ? AND terms_version IS ? AND terms_agreed_at IS ? AND region IS ? AND profile_json IS ? AND settings_json IS ? AND services_json IS ? AND seen_json IS ?"
    ).bind(
      termsVersion, termsAgreedAt, region, profileJson, settingsJson, servicesJson, seenJson,
      principal.uid, row.terms_version, row.terms_agreed_at, row.region, row.profile_json, row.settings_json, row.services_json, row.seen_json
    ).run();
    if (res && res.meta && Number(res.meta.changes) > 0) {
      return json(200, {
        account: accountView({
          uid: principal.uid, terms_version: termsVersion, terms_agreed_at: termsAgreedAt, created_at: row.created_at,
          region, profile_json: profileJson, settings_json: settingsJson, services_json: servicesJson,
          notices_seen_at: row.notices_seen_at, seen_json: seenJson
        })
      }, { origin });
    }
  }
  return json(409, { error: "conflict" }, { origin });
}

// アカウントの削除: 本人に紐付く D1 の行を 1 つの batch（D1 では 1 トランザクション。途中で失敗すれば 1 つも反映されない）で
//   消す・切り離す。schema.sql の全表を精査した分類（詳細は README §15「High #3: DELETE /me/account の削除範囲」）:
//   ■ 消す（本人だけのデータ）
//     accounts・notices・malu_words・malu_history・nagi_data・study_records・study_class_links・study_staff_links・
//     study_org_links・toolbox_docs・toolbox_keys・study_teacher_apps・study_teachers・study_content_editors・study_admins・
//     study_sk_drafts（author）・study_class_members（uid）・study_school_staff（uid）・study_staff_codes（claimed_by = 本人、owner_uid = 本人で未使用）・
//     timetable_joins（uid）・timetable_invites（owner_uid）・timetable_inbox（確認済みメールの箱）・
//     teams（team_id = 本人の管理グループ）とその配下（devices・requests・pairing_codes・team_invites・team_backups・team_members）・
//     team_members（ほかの人のグループから抜ける）・windows_logons（uid）・hub_entitlements・contacts（uid）
//   ■ 切り離す（共有の行は残し、本人への結びつきだけ外す。leaveOrg / leaveClass と同じ）
//     study_people.claimed_by・study_class_profiles.claimed_by
//   ■ 残す（共有データ・監査/請求の記録。誤って消さない）
//     study_schools・study_classes・study_join_codes（クラス・学校の参加コード）・study_people（行）・study_people_codes・study_people_classes・
//     study_class_teachers・study_class_enrollments・study_assignments・study_announcements・study_submissions・study_grades（提出物は先生のクラスに残る）・
//     study_sk_content・timetables・timetable_private・ほかの人の teams・hub_subscriptions・hub_billing_events（請求の記録）・
//     admin_logs（監査ログ）・hub_access_logs（uid に紐付かない）・hub_identities（hub-id の relink が扱う）・
//     hub_invites・hub_waitlist・config_developers・category_history・hub_blocklist・view_*
export async function handleDeleteMyAccount({ env, origin, principal }) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  const limited = await rateLimitKey(env, `${WRITE_RATE_PREFIX}:${principal.uid}`, origin);
  if (limited) return limited;

  const row = await env.DB.prepare("SELECT uid FROM accounts WHERE uid = ?").bind(principal.uid).first();
  if (!row) return json(404, { error: "no-account" }, { origin });
  const uid = principal.uid;
  const now = Date.now();

  const stmts = [
    // ---- 共有の行から本人の結びつきを外す（行そのものは残す） ----
    env.DB.prepare("UPDATE study_people SET claimed_by = NULL, claimed_at = NULL, updated_at = ? WHERE claimed_by = ?").bind(now, uid),
    env.DB.prepare("UPDATE study_class_profiles SET claimed_by = NULL, claimed_at = NULL, updated_at = ? WHERE claimed_by = ?").bind(now, uid),
    // ---- 本人だけのデータ ----
    env.DB.prepare("DELETE FROM notices WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM malu_words WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM malu_history WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM nagi_data WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM study_records WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM study_class_links WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM study_staff_links WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM study_org_links WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM toolbox_docs WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM toolbox_keys WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM study_teacher_apps WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM study_teachers WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM study_content_editors WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM study_admins WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM study_sk_drafts WHERE author = ?").bind(uid),
    env.DB.prepare("DELETE FROM study_class_members WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM study_school_staff WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM study_staff_codes WHERE claimed_by = ?").bind(uid),
    env.DB.prepare("DELETE FROM study_staff_codes WHERE owner_uid = ? AND claimed_by IS NULL").bind(uid),
    env.DB.prepare("DELETE FROM timetable_joins WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM timetable_invites WHERE owner_uid = ?").bind(uid),
    // 自分の管理グループ（team_id = 本人の UID）と、その配下（DELETE /teams/:id と同じ）。ほかの人のグループは残す。
    env.DB.prepare("DELETE FROM devices WHERE owner_uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM requests WHERE owner_uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM pairing_codes WHERE owner_uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM team_invites WHERE team_id = ?").bind(uid),
    env.DB.prepare("DELETE FROM team_backups WHERE team_id = ?").bind(uid),
    env.DB.prepare("DELETE FROM team_members WHERE team_id = ?").bind(uid),
    env.DB.prepare("DELETE FROM teams WHERE team_id = ?").bind(uid),
    // ほかの人のグループの共同管理者から抜ける（グループ自体は残る）
    env.DB.prepare("DELETE FROM team_members WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM windows_logons WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM hub_entitlements WHERE uid = ?").bind(uid),
    env.DB.prepare("DELETE FROM contacts WHERE uid = ?").bind(uid)
  ];
  // メールアドレスで紐付く受け取り箱（timetable_inbox）は、確認済みのメールがあるときだけ消す
  //   （DELETE /me/timetable-inbox と同じ条件: verifiedGoogle）。確認していないメールの箱には触らない。
  if (verifiedGoogle(principal)) {
    const email = myEmail(principal);
    if (isValidEmailString(email)) stmts.push(env.DB.prepare("DELETE FROM timetable_inbox WHERE email = ?").bind(email));
  }
  // MCP（sk-hub-mcp）の行。同じ uid で再登録しても古いトークン・預けた鍵・監査ログが生き残らないように
  //   （mcp_* 表は _workers/mcp/schema.sql。適用済みのときだけ 1 batch に足す）
  const mcp = await mcpTablesPresent(env.DB);
  if (mcp.has("mcp_tokens")) stmts.push(env.DB.prepare("DELETE FROM mcp_tokens WHERE uid = ?").bind(uid));
  if (mcp.has("mcp_toolbox_keys")) stmts.push(env.DB.prepare("DELETE FROM mcp_toolbox_keys WHERE uid = ?").bind(uid));
  if (mcp.has("mcp_audit_logs")) stmts.push(env.DB.prepare("DELETE FROM mcp_audit_logs WHERE uid = ?").bind(uid));
  // 最後に accounts。これがあるので、2 回目の削除は 404 no-account になる。
  stmts.push(env.DB.prepare("DELETE FROM accounts WHERE uid = ?").bind(uid));
  await env.DB.batch(stmts);
  return json(200, { ok: true }, { origin });
}

// ---------- /me/notices（本人） ----------

export async function handleListMyNotices({ env, origin, principal, url }) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  let limit = 30;
  const lr = url.searchParams.get("limit");
  if (lr !== null && lr !== "") {
    if (!/^\d{1,3}$/.test(lr)) return json(400, { error: "invalid-limit" }, { origin });
    limit = Number(lr);
    if (limit < 1 || limit > 100) return json(400, { error: "invalid-limit" }, { origin });
  }

  const acct = await env.DB.prepare("SELECT notices_seen_at FROM accounts WHERE uid = ?").bind(principal.uid).first();
  const seenAt = acct && acct.notices_seen_at != null ? Number(acct.notices_seen_at) : null;

  const listed = await env.DB.prepare(
    `SELECT ${NOTICE_COLUMNS} FROM notices WHERE uid = ? ORDER BY created_at DESC, notice_id ASC LIMIT ?`
  ).bind(principal.uid, limit).all();
  const rows = (listed && listed.results) || [];

  const countRow = seenAt == null
    ? await env.DB.prepare("SELECT COUNT(*) AS n FROM notices WHERE uid = ?").bind(principal.uid).first()
    : await env.DB.prepare("SELECT COUNT(*) AS n FROM notices WHERE uid = ? AND created_at > ?").bind(principal.uid, seenAt).first();

  return json(200, {
    notices: rows.map(noticeView),
    unread: Number((countRow && countRow.n) || 0),
    noticesSeenAt: seenAt
  }, { origin });
}

// お知らせを開いた印（noticesSeenAt = いまの時刻）
export async function handleMarkNoticesSeen({ env, origin, principal }) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  const limited = await rateLimitKey(env, `${WRITE_RATE_PREFIX}:${principal.uid}`, origin);
  if (limited) return limited;

  const now = Date.now();
  const res = await env.DB.prepare("UPDATE accounts SET notices_seen_at = ? WHERE uid = ?").bind(now, principal.uid).run();
  if (!(res && res.meta && Number(res.meta.changes) > 0)) return json(404, { error: "no-account" }, { origin });
  return json(200, { ok: true, noticesSeenAt: now }, { origin });
}

export async function handleDeleteMyNotice({ env, origin, principal, noticeId }) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  if (!isValidNoticeId(noticeId)) return json(400, { error: "invalid-notice-id" }, { origin });
  const limited = await rateLimitKey(env, `${WRITE_RATE_PREFIX}:${principal.uid}`, origin);
  if (limited) return limited;

  const res = await env.DB.prepare("DELETE FROM notices WHERE uid = ? AND notice_id = ?").bind(principal.uid, noticeId).run();
  if (!(res && res.meta && Number(res.meta.changes) > 0)) return json(404, { error: "not-found" }, { origin });
  return json(200, { ok: true }, { origin });
}

// ---------- /accounts（本人か開発者・開発者） ----------

// 1 件。本人か開発者だけ（Firestore ルール: allow get: if isOwner() / allow get, list: if isDeveloper()）
export async function handleGetAccount({ env, origin, principal, uid }) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return json(400, { error: "invalid-uid" }, { origin });
  if (uid !== principal.uid && !(await isDeveloper(env.DB, principal))) return json(403, { error: "forbidden" }, { origin });
  const row = await env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE uid = ?`).bind(uid).first();
  if (!row) return json(404, { error: "not-found" }, { origin });
  return json(200, { account: accountView(row) }, { origin });
}

// 一覧（開発者だけ）。created_at の降順・uid の昇順。続きは before（created_at）と beforeUid（uid）を付けて呼ぶ
export async function handleListAccounts({ env, origin, principal, url }) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  if (!(await isDeveloper(env.DB, principal))) return json(403, { error: "not-developer" }, { origin });

  let limit = 50;
  const lr = url.searchParams.get("limit");
  if (lr !== null && lr !== "") {
    if (!/^\d{1,3}$/.test(lr)) return json(400, { error: "invalid-limit" }, { origin });
    limit = Number(lr);
    if (limit < 1 || limit > 200) return json(400, { error: "invalid-limit" }, { origin });
  }

  const beforeRaw = url.searchParams.get("before");
  const beforeUid = url.searchParams.get("beforeUid");
  let rows;
  if (beforeRaw !== null && beforeRaw !== "") {
    if (!/^\d{1,16}$/.test(beforeRaw)) return json(400, { error: "invalid-before" }, { origin });
    const before = Number(beforeRaw);
    if (!Number.isSafeInteger(before)) return json(400, { error: "invalid-before" }, { origin });
    if (beforeUid !== null && beforeUid !== "") {
      if (!isValidUid(beforeUid)) return json(400, { error: "invalid-before" }, { origin });
      rows = (await env.DB.prepare(
        `SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE created_at < ? OR (created_at = ? AND uid > ?) ORDER BY created_at DESC, uid ASC LIMIT ?`
      ).bind(before, before, beforeUid, limit).all()).results || [];
    } else {
      rows = (await env.DB.prepare(
        `SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE created_at < ? ORDER BY created_at DESC, uid ASC LIMIT ?`
      ).bind(before, limit).all()).results || [];
    }
  } else if (beforeUid !== null && beforeUid !== "") {
    return json(400, { error: "invalid-before" }, { origin });
  } else {
    rows = (await env.DB.prepare(
      `SELECT ${ACCOUNT_COLUMNS} FROM accounts ORDER BY created_at DESC, uid ASC LIMIT ?`
    ).bind(limit).all()).results || [];
  }

  const last = rows.length === limit ? rows[rows.length - 1] : null;
  return json(200, {
    accounts: rows.map(accountView),
    nextBefore: last ? last.created_at : null,
    nextBeforeUid: last ? last.uid : null
  }, { origin });
}

// お知らせを送る（開発者だけ）。宛先の accounts/{uid} が実在すること（ルール: exists(accounts/uid)）
export async function handleCreateNotice({ request, env, origin, principal, uid }) {
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return json(400, { error: "invalid-uid" }, { origin });
  if (!(await isDeveloper(env.DB, principal))) return json(403, { error: "not-developer" }, { origin });

  const parsed = await readJson(request, 16 * 1024);
  if (parsed.response) return parsed.response;
  const b = parsed.value;

  for (const k of Object.keys(b)) if (!["kind", "title", "body", "contactId"].includes(k)) return json(400, { error: "invalid-field" }, { origin });
  if (!NOTICE_KINDS.includes(b.kind)) return json(400, { error: "invalid-kind" }, { origin });
  if (!isBoundedString(b.title, 1, NOTICE_TITLE_MAX_BYTES)) return json(400, { error: "invalid-title" }, { origin });
  if (!isBoundedString(b.body, 1, NOTICE_BODY_MAX_BYTES)) return json(400, { error: "invalid-body" }, { origin });
  let contactId = null;
  if ("contactId" in b && b.contactId !== null && b.contactId !== undefined) {
    if (!(typeof b.contactId === "string" && byteLength(b.contactId) <= NOTICE_CONTACT_ID_MAX_BYTES)) {
      return json(400, { error: "invalid-contact-id" }, { origin });
    }
    contactId = b.contactId;
  }

  const acct = await env.DB.prepare("SELECT uid FROM accounts WHERE uid = ?").bind(uid).first();
  if (!acct) return json(404, { error: "no-account" }, { origin });

  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO notices (uid, notice_id, kind, title, body, contact_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(uid, id, b.kind, b.title, b.body, contactId, now).run();
  return json(201, { notice: { id, kind: b.kind, title: b.title, body: b.body, contactId, createdAt: now } }, { origin });
}

// ---------- ほかの Worker から（X-Internal-Key） ----------

// accounts/{uid} の存在・中身（hub-id の docExists、sso の services、artichoke-adapter の存在確認の置き換え用）
export async function handleInternalAccount({ request, env, origin, uid }) {
  const denied = checkInternal(request, env);
  if (denied) return json(denied.status, { error: denied.error }, { origin });
  if (!env.DB) return json(503, { error: "not-configured" }, { origin });
  if (!isValidUid(uid)) return json(400, { error: "invalid-uid" }, { origin });
  const row = await env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE uid = ?`).bind(uid).first();
  return json(200, { uid, account: accountView(row) }, { origin });
}
