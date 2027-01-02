// SK Hub Data（data.sk-hub.jp）— Firestore → Cloudflare 移行 Phase 4-D: 残りの API の共通部分
//
// 設計: work/sk-hub-phase4d/DESIGN.md。スキーマは schema.sql（変更なし）。
// ・対象: toolbox（暗号文の同期）・MALU・Nagi・時間割の配信・管理グループ/端末/リクエスト・
//   管理画面（お問い合わせ・招待・プラン・ログ・SK Share 等）・決済の受け皿（hub_subscriptions / hub_billing_events）
// ・認証は worker.js の dual verify（Authorization: Bearer）を通過したあとの principal を使う。
//   認可は Firestore ルール（firestore-rules-prod-2026-12-26.txt）の各 match をそのまま条件に写す。
// ・時刻はすべてサーバ時刻（ミリ秒）。クライアントから時刻の列は受け取らない（内部 API の一部を除く）。
// ・BLOB（toolbox の暗号文・salt・iv・check_hash）は JSON では標準 base64 の文字列でやり取りし、
//   サーバでは中身を復号しない・解釈しない（バイト列のまま round-trip する）。

import { byteLength, normalizeEmail, isValidEmail, isUuid } from "./http.js";
import { isAdminProvider, isDeveloper } from "./auth.js";
import { isGoogleLogin } from "../../auth/src/claims.js";
import { parseObject, parseArray, isDocId, isValidCode } from "./study-core.js";

// ---------- 上限（Firestore ルールの size()＝UTF-8 バイト数） ----------

export const P4D_MAX = {
  name40: 40,
  name60: 60,
  email254: 254,
  url500: 500,
  color20: 20,
  title80: 80,
  note3000: 3000,
  json100000: 100000,
  text200: 200,
  text500: 500,
  action40: 40,
  target200: 200,
  detail500: 500,
  reason200: 200,
  memo500: 500,
  html900000: 900000,
  accountsIds5: 5
};

// toolbox の暗号文の上限（Firestore ルールの toolboxLimit() と同じバイト数）
export const TOOLBOX_LIMITS = {
  settings: 20000,
  todo: 400000,
  memo: 1000000,
  countdown: 100000,
  calc: 50000,
  timetable: 100000,
  roulette: 50000
};
export const TOOLBOX_DOC_IDS = Object.keys(TOOLBOX_LIMITS);
export const TOOLBOX_KEY_ID = "key";
export const TOOLBOX_ALL_IDS = [TOOLBOX_KEY_ID, ...TOOLBOX_DOC_IDS];

// 8 文字のコード（teamInvites・pairingCodes。schema の CHECK は A-HJ-NP-Z2-9。まぎらわしい L も使わない）
const CODE8_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE8_RE = /^[A-HJ-NP-Z2-9]{8}$/;
// 時間割の招待コード（ルールは 8〜16 文字。クライアントは英大文字と数字）
const TIMETABLE_CODE_RE = /^[A-Z0-9]{8,16}$/;

export function isCode8(value) {
  return typeof value === "string" && CODE8_RE.test(value);
}
export function newCode8() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return [...bytes].map((b) => CODE8_CHARS[b % CODE8_CHARS.length]).join("");
}
export function normalizeTimetableCode(value) {
  return String(value == null ? "" : value).normalize("NFKC").toUpperCase().replace(/[^A-Z0-9]/g, "");
}
export function isTimetableCode(value) {
  return typeof value === "string" && TIMETABLE_CODE_RE.test(value);
}

// 期限付きの 6 けたコード（study と衝突しないよう、ここでは使わない）は study-core の newCode を使う
export { isValidCode };

// ---------- base64（標準）と BLOB ----------

const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

// 標準 base64 の文字列 → Uint8Array。形が違う・長さの上限を超えるときは null
export function b64ToBytes(value, { exact = null, min = 0, max = Infinity } = {}) {
  if (typeof value !== "string" || value.length % 4 !== 0 || value.length > 4_000_000) return null;
  if (value.length && !B64_RE.test(value)) return null;
  let bin;
  try {
    bin = atob(value);
  } catch {
    return null;
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  if (exact != null && out.length !== exact) return null;
  if (out.length < min || out.length > max) return null;
  return out;
}

export function bytesToB64(value) {
  const u8 = toU8(value);
  if (!u8) return "";
  let bin = "";
  for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  return btoa(bin);
}

// D1 が返す BLOB（Uint8Array / ArrayBuffer / number[] のどれでも）→ Uint8Array
export function toU8(value) {
  if (value == null) return null;
  if (value instanceof Uint8Array) return value;
  if (typeof ArrayBuffer !== "undefined" && value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value)) return Uint8Array.from(value);
  return null;
}

// ---------- 小道具 ----------

export function isMs(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function onlyKeys(obj, allowed) {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) return false;
  return true;
}

export function changesOf(res) {
  return Number((res && res.meta && res.meta.changes) || 0);
}

export function normEmail(value) {
  return normalizeEmail(value);
}

export function parseJsonObject(raw) {
  return parseObject(raw);
}

export function parseJsonArray(raw) {
  return parseArray(raw);
}

// URL の limit を読む。invalid なら null（呼び出し側で 400 invalid-limit）
export function parseLimit(url, def, max) {
  const raw = url.searchParams.get("limit");
  if (raw === null || raw === "") return def;
  if (!/^\d{1,4}$/.test(raw)) return null;
  const n = Number(raw);
  if (n < 1 || n > max) return null;
  return n;
}

// ---------- ルールの関数の移植 ----------

// Firestore ルールの verifiedGoogle(): isAdmin() && email_verified == true && email is string
export function verifiedGoogle(principal) {
  return !!principal && isAdminProvider(principal.loginProvider)
    && principal.emailVerified === true
    && typeof principal.email === "string" && principal.email.length > 0;
}
export function myEmail(principal) {
  return normalizeEmail(principal && principal.email);
}

// Firestore ルールの inviteGoogle()（hub_invites の本人読み取り）。新 API では Google ログイン＋確認済みだけ
export function inviteSelfEmail(principal) {
  return isGoogleLogin(principal) && principal.email ? normalizeEmail(principal.email) : "";
}

export async function requireDeveloper(env, principal, origin, json) {
  if (!(await isDeveloper(env.DB, principal))) return json(403, { error: "not-developer" }, { origin });
  return null;
}

// isTeamAdmin(teamId): isAdmin() && (uid == teamId || uid in teams.members)
export async function isTeamAdmin(db, principal, teamId) {
  if (!principal || !isAdminProvider(principal.loginProvider) || !teamId) return false;
  if (principal.uid === teamId) return true;
  const row = await db.prepare("SELECT 1 AS hit FROM team_members WHERE team_id = ? AND uid = ?").bind(teamId, principal.uid).first();
  return !!row;
}

// アカウントの services.<name> を読む。アカウントが無ければ { account: false }
export async function readService(db, uid, name) {
  const row = await db.prepare("SELECT services_json FROM accounts WHERE uid = ?").bind(uid).first();
  if (!row) return { account: false, connected: false, value: null };
  const services = parseObject(row.services_json) || {};
  const value = services[name] == null ? null : services[name];
  return { account: true, connected: value != null, value };
}

export function isValidEmailString(value) {
  return typeof value === "string" && byteLength(value) <= P4D_MAX.email254 && isValidEmail(value);
}

export { isUuid, isDocId };

// 行が無ければ 503、DB の確認
export function dbMissing(env) {
  return !env || !env.DB || typeof env.DB.prepare !== "function";
}

// sk-hub-mcp（mcp_* 表）が同じ D1 にあるか。mcp の schema.sql は hub-data の schema.sql とは別ファイルなので、
// 適用済みのときだけ一緒に消す（表が無い DB・既存のテストで「no such table」にしない）
export async function mcpTablesPresent(db) {
  const names = new Set();
  if (!db || typeof db.prepare !== "function") return names;
  try {
    const res = await db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('mcp_tokens', 'mcp_toolbox_keys', 'mcp_audit_logs')"
    ).all();
    for (const r of (res && res.results) || []) if (r && typeof r.name === "string") names.add(r.name);
  } catch { /* 読めない DB では何も消さない */ }
  return names;
}
