// Phase 5-D-1: アプリ系（SK's Toolbox 同期・MALU・Nagi・LINE のアカウントセンター・時間割の配信・アカウント画面の残り）の
//   data.sk-hub.jp（sk-hub-data）の API を呼ぶ薄い層。Firebase は読み込まない
//   ・呼ぶ側（toolbox/shared/sync-core.js・assets/hub/sk-memo-sync.js・dictionary/account.js・nagi/account.js・
//     line/center.js・toolbox/timetable/share.js・account/account-page.js）が APPS_DATA_API_ENABLED で振り分ける。
//     OFF のあいだは呼ばれない（既存の Firestore のコードパスがそのまま通る）
//   ・認証は assets/hub/data-api.js の dataRequest(path, { auth: true })（新 Auth のアクセストークン → refresh →
//     Firebase ID トークンの exchange → Firebase ID トークン、の順。dual verify）
//   ・暗号文（Toolbox）は標準 base64 の文字列で往復する（サーバは復号しない）
//   ・設計: work/sk-hub-phase5d/DESIGN.md（契約: work/sk-hub-phase4d/DESIGN.md §4）
import { dataRequest } from "./data-api.js";

const enc = encodeURIComponent;
const auth = (path, opts = {}) => dataRequest(path, { ...opts, auth: true });
const qs = (params) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== "") s.set(k, String(v));
  const q = s.toString();
  return q ? "?" + q : "";
};

// ---------- base64（標準）⇄ バイト列 ----------
export function bytesToB64(u8) {
  let text = "";
  for (const b of u8) text += String.fromCharCode(b);
  return btoa(text);
}
export function b64ToBytes(text) {
  const s = atob(String(text || ""));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// ---------- エラー ----------
// data.sk-hub.jp の応答 { error: "<code>" } を、画面が使う symbol（"too-many" など）で見分ける
export function dataReason(err) {
  return err && typeof err.dataError === "string" ? err.dataError : "";
}
export function isDataError(err, reason) {
  return !!(err && err.name === "DataApiError" && err.dataError === reason);
}

// ---------- アカウント・お知らせ・開発者判定 ----------
export async function getAccount() {
  const res = await auth("/me/account");
  return (res && res.account) || null;
}
export async function isDeveloper() {
  try {
    const res = await auth("/authz/developer");
    return !!(res && res.isDeveloper);
  } catch (e) {
    return false;
  }
}
export async function listNotices(limit = 30) {
  return await auth("/me/notices" + qs({ limit }));
}
export async function markNoticesSeen() {
  return await auth("/me/notices/seen", { method: "POST", body: {} });
}

// ---------- SK's Toolbox 同期（toolbox_docs・toolbox_keys。暗号文は base64 のまま） ----------
export async function getToolboxDoc(docId) {
  const res = await auth(`/me/toolbox/${enc(docId)}`);
  if (docId === "key") return res && res.key ? res.key : null;
  return res && res.doc ? res.doc : null;
}
export async function putToolboxDoc(docId, body) {
  return await auth(`/me/toolbox/${enc(docId)}`, { method: "PUT", body });
}
export async function deleteToolboxDoc(docId) {
  return await auth(`/me/toolbox/${enc(docId)}`, { method: "DELETE" });
}
export async function wipeToolbox() {
  return await auth("/me/toolbox", { method: "DELETE" });
}

// ---------- MALU（単語帳・検索履歴） ----------
export async function listMaluWords() {
  const res = await auth("/me/malu/words");
  return (res && res.words) || [];
}
export async function putMaluWord(wordId, body) {
  const res = await auth(`/me/malu/words/${enc(wordId)}`, { method: "PUT", body });
  return (res && res.word) || null;
}
export async function deleteMaluWord(wordId) {
  return await auth(`/me/malu/words/${enc(wordId)}`, { method: "DELETE" });
}
export async function getMaluHistory() {
  const res = await auth("/me/malu/history");
  return (res && res.history) || null;
}
export async function putMaluHistory(body) {
  const res = await auth("/me/malu/history", { method: "PUT", body });
  return (res && res.history) || null;
}
export async function deleteMaluHistory() {
  return await auth("/me/malu/history", { method: "DELETE" });
}
// services.malu.historySync（検索履歴の同期の切りかえ）。PATCH /me/account の services（接続済みのサービスに限る）
export async function setMaluHistorySync(on) {
  const res = await auth("/me/account", { method: "PATCH", body: { services: { malu: { historySync: !!on } } } });
  return (res && res.account) || null;
}

// ---------- Nagi（集中の記録と目標） ----------
export async function getNagi() {
  const res = await auth("/me/nagi");
  return (res && res.nagi) || null;
}
export async function putNagi(body) {
  const res = await auth("/me/nagi", { method: "PUT", body });
  return (res && res.nagi) || null;
}
export async function deleteNagi() {
  return await auth("/me/nagi", { method: "DELETE" });
}

// ---------- 時間割の配信（受け取る人） ----------
export async function listMyTimetables() {
  const res = await auth("/me/timetables");
  return (res && res.timetables) || [];
}
export async function getTimetableInvite(code) {
  try {
    const res = await auth(`/timetable-invites/${enc(code)}`);
    return (res && res.invite) || null;
  } catch (e) {
    if (e && e.status === 400) return null;
    throw e;
  }
}
export async function getMyTimetableInbox() {
  try {
    const res = await auth("/me/timetable-inbox");
    return (res && res.inbox) || null;
  } catch (e) {
    if (e && e.status === 403) return null; // Google ログインでない・メール確認が済んでいない
    throw e;
  }
}
export async function deleteMyTimetableInbox() {
  return await auth("/me/timetable-inbox", { method: "DELETE" });
}
export async function joinTimetableByCode(body) {
  return await auth("/me/timetable-inbox/join", { method: "POST", body });
}
export async function listMyTimetableJoins() {
  const res = await auth("/me/timetable-joins");
  return (res && res.joins) || [];
}
export async function joinTimetableByEmail(tid, body) {
  return await auth(`/timetables/${enc(tid)}/join`, { method: "POST", body });
}
export async function leaveTimetable(tid) {
  return await auth(`/timetables/${enc(tid)}/join`, { method: "DELETE" });
}

// ---------- 時間割の配信（開発者） ----------
export async function adminGetTimetable(tid) {
  return await auth(`/admin/timetables/${enc(tid)}`);
}
export async function adminPutTimetable(tid, body) {
  return await auth(`/admin/timetables/${enc(tid)}`, { method: "PUT", body });
}
export async function adminDeleteTimetable(tid) {
  return await auth(`/admin/timetables/${enc(tid)}`, { method: "DELETE" });
}
export async function adminListTimetableInvites(tid) {
  const res = await auth("/admin/timetable-invites" + qs({ tid }));
  return (res && res.invites) || [];
}
export async function adminCreateTimetableInvite(body) {
  const res = await auth("/admin/timetable-invites", { method: "POST", body });
  return (res && res.invite) || null;
}
export async function adminDeleteTimetableInvite(code) {
  return await auth(`/admin/timetable-invites/${enc(code)}`, { method: "DELETE" });
}
export async function adminListTimetableJoins(tid) {
  const res = await auth(`/admin/timetables/${enc(tid)}/joins`);
  return (res && res.joins) || [];
}
export async function adminRemoveTimetableJoin(tid, uid) {
  return await auth(`/admin/timetables/${enc(tid)}/joins/${enc(uid)}`, { method: "DELETE" });
}

// ---------- アカウント画面の残り（エクスポート・削除・件数。管理グループ・端末・バックアップ） ----------
export async function listMyTeams() {
  const res = await auth("/teams");
  return (res && res.teams) || [];
}
export async function listMyDevices() {
  const res = await auth("/devices");
  return (res && res.devices) || [];
}
export async function listTeamBackups(teamId) {
  const res = await auth(`/teams/${enc(teamId)}/backups`);
  return (res && res.backups) || [];
}
export async function leaveTeam(teamId) {
  return await auth(`/teams/${enc(teamId)}/leave`, { method: "POST", body: {} });
}
export async function deleteTeam(teamId) {
  return await auth(`/teams/${enc(teamId)}`, { method: "DELETE" });
}

// ---------- Y-FILTER. の管理コンソール（Phase 5-D-2。YFILTER_DATA_API_ENABLED のとき y-filter/console.js が使う） ----------
//   管理グループ・端末・リクエスト・ペアリングコード・共同管理者の招待・自分の端末のバックアップ
export async function getTeam(teamId) {
  const res = await auth(`/teams/${enc(teamId)}`);
  return (res && res.team) || null;
}
export async function createMyTeam(teamId, body = {}) {
  const res = await auth(`/teams/${enc(teamId)}`, { method: "PUT", body });
  return (res && res.team) || null;
}
export async function patchTeamMember(teamId, uid, body) {
  const res = await auth(`/teams/${enc(teamId)}/members/${enc(uid)}`, { method: "PATCH", body });
  return (res && res.member) || null;
}
export async function removeTeamMember(teamId, uid) {
  return await auth(`/teams/${enc(teamId)}/members/${enc(uid)}`, { method: "DELETE" });
}
export async function createTeamInvite(hours = 24) {
  const res = await auth("/team-invites", { method: "POST", body: { hours } });
  return (res && res.invite) || null;
}
export async function listTeamInvites(teamId) {
  const res = await auth("/team-invites" + qs({ teamId }));
  return (res && res.invites) || [];
}
export async function getTeamInvite(code) {
  const res = await auth(`/team-invites/${enc(code)}`);
  return (res && res.invite) || null;
}
export async function joinTeamByInvite(code, body = {}) {
  return await auth(`/team-invites/${enc(code)}/join`, { method: "POST", body });
}
export async function deleteTeamInvite(code) {
  return await auth(`/team-invites/${enc(code)}`, { method: "DELETE" });
}
export async function deleteTeamBackup(teamId, deviceId) {
  return await auth(`/teams/${enc(teamId)}/backups/${enc(deviceId)}`, { method: "DELETE" });
}
export async function listPairingCodes(teamId) {
  const res = await auth("/pairing-codes" + qs({ teamId }));
  return (res && res.pairingCodes) || [];
}
export async function createPairingCode(body = {}) {
  const res = await auth("/pairing-codes", { method: "POST", body });
  return (res && res.pairingCode) || null;
}
export async function deletePairingCode(code) {
  return await auth(`/pairing-codes/${enc(code)}`, { method: "DELETE" });
}
export async function listDevices(teamId) {
  const res = await auth("/devices" + qs({ teamId }));
  return (res && res.devices) || [];
}
export async function patchDevice(deviceId, body) {
  const res = await auth(`/devices/${enc(deviceId)}`, { method: "PATCH", body });
  return (res && res.device) || null;
}
export async function deleteDevice(deviceId) {
  return await auth(`/devices/${enc(deviceId)}`, { method: "DELETE" });
}
export async function listRequests({ teamId, status, limit } = {}) {
  const res = await auth("/requests" + qs({ teamId, status, limit }));
  return (res && res.requests) || [];
}
export async function patchRequest(requestId, body) {
  const res = await auth(`/requests/${enc(requestId)}`, { method: "PATCH", body });
  return (res && res.request) || null;
}
export async function deleteRequest(requestId) {
  return await auth(`/requests/${enc(requestId)}`, { method: "DELETE" });
}
// ブロックリスト（カテゴリ）の読み取り（公開。ログイン不要）
export async function getCategoriesConfig() {
  try {
    return await dataRequest("/config/categories");
  } catch (e) {
    if (e && e.status === 404) return null;
    throw e;
  }
}
