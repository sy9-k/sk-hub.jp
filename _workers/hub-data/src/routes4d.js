// SK Hub Data（data.sk-hub.jp）— Phase 4-D: 残りの API のルート表
//
// worker.js の matchAuthRoute() の末尾（Study の次）で呼ぶ。パス → { methods, handle }（該当なしは null）。
// 認証（dual verify の Bearer）は worker.js が経路に当たってから 1 回だけ行い、principal が渡ってくる。
// パラメータは decodeURIComponent し、失敗したら ""（各ハンドラの検証で 400 になる）。
// 固定のパス（join・mailed・docs・private・members・backups など）を [^/]+ より先に置く。

import {
  handleListMyToolbox, handleGetMyToolboxDoc, handlePutMyToolboxDoc, handleDeleteMyToolboxDoc, handleWipeMyToolbox
} from "./toolbox.js";
import {
  handleListMyMaluWords, handleGetMyMaluWord, handlePutMyMaluWord, handleDeleteMyMaluWord,
  handleGetMyMaluHistory, handlePutMyMaluHistory, handleDeleteMyMaluHistory,
  handleGetMyNagi, handlePutMyNagi, handleDeleteMyNagi
} from "./apps.js";
import {
  handleListMyTimetables, handleGetTimetableInvite, handleGetMyTimetableInbox, handleDeleteMyTimetableInbox, handleJoinTimetableByInvite,
  handleJoinTimetableByEmail, handleListMyTimetableJoins, handleLeaveTimetable,
  handleAdminListTimetables, handleAdminGetTimetable, handleAdminPutTimetable, handleAdminDeleteTimetable,
  handleAdminListTimetableInvites, handleAdminCreateTimetableInvite, handleAdminDeleteTimetableInvite,
  handleAdminListTimetableJoins, handleAdminDeleteTimetableJoin
} from "./timetable.js";
import {
  handleListTeams, handleGetTeam, handleCreateMyTeam, handlePatchTeamMember, handleDeleteTeamMember,
  handleLeaveTeam, handleDeleteTeam,
  handleCreateTeamInvite, handleListTeamInvites, handleGetTeamInvite, handleJoinTeam, handleDeleteTeamInvite,
  handleListTeamBackups, handleGetTeamBackup, handleDeleteTeamBackup,
  handleListPairingCodes, handleCreatePairingCode, handleGetPairingCode, handleDeletePairingCode,
  handleListDevices, handleGetDevice, handlePatchDevice, handleDeleteDevice,
  handleListRequests, handleGetRequest, handlePatchRequest, handleDeleteRequest
} from "./teams.js";
import {
  handleListAdminLogs, handleCreateAdminLog, handleDeleteAdminLog,
  handleListContacts, handleGetContact, handlePatchContact, handleDeleteContact,
  handleListWaitlist, handleDeleteWaitlistEntry,
  handleListAccessLogs, handleDeleteAccessLog,
  handleListBlocklist, handlePutBlocklistEntry, handleDeleteBlocklistEntry,
  handleListInvites, handleGetInvite, handlePutInvite, handleMarkInviteMailed, handleDeleteInvite,
  handleAdminListEntitlements, handlePatchEntitlement, handleDeleteEntitlement,
  handleListMySubscriptions, handleAdminListSubscriptions, handleAdminGetSubscription,
  handleListCategoryHistory, handleGetCategoryHistory, handleCreateCategoryHistory,
  handleAdminListViewPages, handleAdminGetViewPage, handleAdminPutViewPage, handleAdminDeleteViewPage,
  handleAdminListViewDocs, handleAdminGetViewDoc, handleAdminPutViewDoc, handleAdminDeleteViewDoc,
  handleAdminGetViewPrivate, handleAdminPutViewPrivate, handleAdminDeleteViewPrivate
} from "./admin.js";
import {
  handlePutConfigBilling, handlePutConfigMaintenance, handlePutConfigCategories
} from "./config-kv.js";

function dec(s) {
  try { return decodeURIComponent(s); } catch { return ""; }
}

// [パターン, パラメータ名の配列, { メソッド: ハンドラ }]
const ROUTES = [
  // ---------- 本人: Toolbox 同期（暗号文） ----------
  [/^\/me\/toolbox$/, [], { GET: handleListMyToolbox, DELETE: handleWipeMyToolbox }],
  [/^\/me\/toolbox\/([^/]+)$/, ["docId"], { GET: handleGetMyToolboxDoc, PUT: handlePutMyToolboxDoc, DELETE: handleDeleteMyToolboxDoc }],

  // ---------- 本人: MALU・Nagi ----------
  [/^\/me\/malu\/words$/, [], { GET: handleListMyMaluWords }],
  [/^\/me\/malu\/words\/([^/]+)$/, ["wordId"], { GET: handleGetMyMaluWord, PUT: handlePutMyMaluWord, DELETE: handleDeleteMyMaluWord }],
  [/^\/me\/malu\/history$/, [], { GET: handleGetMyMaluHistory, PUT: handlePutMyMaluHistory, DELETE: handleDeleteMyMaluHistory }],
  [/^\/me\/nagi$/, [], { GET: handleGetMyNagi, PUT: handlePutMyNagi, DELETE: handleDeleteMyNagi }],

  // ---------- 本人: 時間割の受け取り ----------
  [/^\/me\/timetables$/, [], { GET: handleListMyTimetables }],
  [/^\/me\/timetable-inbox\/join$/, [], { POST: handleJoinTimetableByInvite }],
  [/^\/me\/timetable-inbox$/, [], { GET: handleGetMyTimetableInbox, DELETE: handleDeleteMyTimetableInbox }],
  [/^\/me\/timetable-joins$/, [], { GET: handleListMyTimetableJoins }],
  // Phase 5-D-1: 招待コードの見本（参加前の確かめ。ログイン済みなら誰でも、tid・title・expiresAt だけ）
  [/^\/timetable-invites\/([^/]+)$/, ["code"], { GET: handleGetTimetableInvite }],
  [/^\/timetables\/([^/]+)\/join$/, ["tid"], { POST: handleJoinTimetableByEmail, DELETE: handleLeaveTimetable }],
  [/^\/me\/subscriptions$/, [], { GET: handleListMySubscriptions }],

  // ---------- 管理グループ（コンソール） ----------
  [/^\/teams$/, [], { GET: handleListTeams }],
  [/^\/teams\/([^/]+)\/members\/([^/]+)$/, ["teamId", "uid"], { PATCH: handlePatchTeamMember, DELETE: handleDeleteTeamMember }],
  [/^\/teams\/([^/]+)\/leave$/, ["teamId"], { POST: handleLeaveTeam }],
  [/^\/teams\/([^/]+)\/backups$/, ["teamId"], { GET: handleListTeamBackups }],
  [/^\/teams\/([^/]+)\/backups\/([^/]+)$/, ["teamId", "deviceId"], { GET: handleGetTeamBackup, DELETE: handleDeleteTeamBackup }],
  [/^\/teams\/([^/]+)$/, ["teamId"], { GET: handleGetTeam, PUT: handleCreateMyTeam, DELETE: handleDeleteTeam }],

  [/^\/team-invites$/, [], { GET: handleListTeamInvites, POST: handleCreateTeamInvite }],
  [/^\/team-invites\/([^/]+)\/join$/, ["code"], { POST: handleJoinTeam }],
  [/^\/team-invites\/([^/]+)$/, ["code"], { GET: handleGetTeamInvite, DELETE: handleDeleteTeamInvite }],

  [/^\/pairing-codes$/, [], { GET: handleListPairingCodes, POST: handleCreatePairingCode }],
  [/^\/pairing-codes\/([^/]+)$/, ["code"], { GET: handleGetPairingCode, DELETE: handleDeletePairingCode }],

  [/^\/devices$/, [], { GET: handleListDevices }],
  [/^\/devices\/([^/]+)$/, ["deviceId"], { GET: handleGetDevice, PATCH: handlePatchDevice, DELETE: handleDeleteDevice }],

  [/^\/requests$/, [], { GET: handleListRequests }],
  [/^\/requests\/([^/]+)$/, ["requestId"], { GET: handleGetRequest, PATCH: handlePatchRequest, DELETE: handleDeleteRequest }],

  // ---------- 管理画面: ログ・お問い合わせ・順番待ち・アクセス記録・ブロックリスト ----------
  [/^\/admin\/logs$/, [], { GET: handleListAdminLogs, POST: handleCreateAdminLog }],
  [/^\/admin\/logs\/([^/]+)$/, ["logId"], { DELETE: handleDeleteAdminLog }],

  [/^\/admin\/contacts$/, [], { GET: handleListContacts }],
  [/^\/admin\/contacts\/([^/]+)$/, ["contactId"], { GET: handleGetContact, PATCH: handlePatchContact, DELETE: handleDeleteContact }],

  [/^\/admin\/waitlist$/, [], { GET: handleListWaitlist }],
  [/^\/admin\/waitlist\/([^/]+)$/, ["entryId"], { DELETE: handleDeleteWaitlistEntry }],

  [/^\/admin\/access-logs$/, [], { GET: handleListAccessLogs }],
  [/^\/admin\/access-logs\/([^/]+)$/, ["logId"], { DELETE: handleDeleteAccessLog }],

  [/^\/admin\/blocklist$/, [], { GET: handleListBlocklist }],
  [/^\/admin\/blocklist\/([^/]+)$/, ["supportId"], { PUT: handlePutBlocklistEntry, DELETE: handleDeleteBlocklistEntry }],

  // ---------- 管理画面: 招待（hub_invites） ----------
  [/^\/admin\/invites$/, [], { GET: handleListInvites }],
  [/^\/admin\/invites\/([^/]+)\/mailed$/, ["email"], { POST: handleMarkInviteMailed }],
  [/^\/admin\/invites\/([^/]+)$/, ["email"], { GET: handleGetInvite, PUT: handlePutInvite, DELETE: handleDeleteInvite }],

  // ---------- 管理画面: プラン（hub_entitlements）・決済の閲覧・変更履歴 ----------
  [/^\/admin\/entitlements$/, [], { GET: handleAdminListEntitlements }],
  [/^\/admin\/entitlements\/([^/]+)$/, ["uid"], { PATCH: handlePatchEntitlement, DELETE: handleDeleteEntitlement }],
  [/^\/admin\/subscriptions$/, [], { GET: handleAdminListSubscriptions }],
  [/^\/admin\/subscriptions\/([^/]+)$/, ["subscriptionId"], { GET: handleAdminGetSubscription }],
  [/^\/admin\/category-history$/, [], { GET: handleListCategoryHistory, POST: handleCreateCategoryHistory }],
  [/^\/admin\/category-history\/([^/]+)$/, ["historyId"], { GET: handleGetCategoryHistory }],

  // ---------- 管理画面: SK Share（view_pages・view_docs・view_page_private） ----------
  [/^\/admin\/view-pages$/, [], { GET: handleAdminListViewPages }],
  [/^\/admin\/view-pages\/([^/]+)\/docs$/, ["pageId"], { GET: handleAdminListViewDocs }],
  [/^\/admin\/view-pages\/([^/]+)\/docs\/([^/]+)$/, ["pageId", "docId"], { GET: handleAdminGetViewDoc, PUT: handleAdminPutViewDoc, DELETE: handleAdminDeleteViewDoc }],
  [/^\/admin\/view-pages\/([^/]+)\/private$/, ["pageId"], { GET: handleAdminGetViewPrivate, PUT: handleAdminPutViewPrivate, DELETE: handleAdminDeleteViewPrivate }],
  [/^\/admin\/view-pages\/([^/]+)$/, ["pageId"], { GET: handleAdminGetViewPage, PUT: handleAdminPutViewPage, DELETE: handleAdminDeleteViewPage }],

  // ---------- 管理画面: 公開設定（KV）の更新 ----------
  [/^\/admin\/config\/billing$/, [], { PUT: handlePutConfigBilling }],
  [/^\/admin\/config\/maintenance$/, [], { PUT: handlePutConfigMaintenance }],
  [/^\/admin\/config\/categories$/, [], { PUT: handlePutConfigCategories }],

  // ---------- 管理画面: 時間割の配信 ----------
  [/^\/admin\/timetables$/, [], { GET: handleAdminListTimetables }],
  [/^\/admin\/timetables\/([^/]+)\/joins\/([^/]+)$/, ["tid", "uid"], { DELETE: handleAdminDeleteTimetableJoin }],
  [/^\/admin\/timetables\/([^/]+)\/joins$/, ["tid"], { GET: handleAdminListTimetableJoins }],
  [/^\/admin\/timetables\/([^/]+)$/, ["tid"], { GET: handleAdminGetTimetable, PUT: handleAdminPutTimetable, DELETE: handleAdminDeleteTimetable }],
  [/^\/admin\/timetable-invites$/, [], { GET: handleAdminListTimetableInvites, POST: handleAdminCreateTimetableInvite }],
  [/^\/admin\/timetable-invites\/([^/]+)$/, ["code"], { DELETE: handleAdminDeleteTimetableInvite }]
];

// パスに一致する Phase 4-D の経路を返す: { methods: ["GET", ...], handle: (c) => Promise<Response> }
export function matchPhase4dRoute(path) {
  if (!path.startsWith("/me/") && !path.startsWith("/admin/") && !path.startsWith("/teams")
    && !path.startsWith("/team-invites") && !path.startsWith("/pairing-codes") && !path.startsWith("/devices")
    && !path.startsWith("/requests") && !path.startsWith("/timetables") && !path.startsWith("/timetable-invites")) return null;
  for (const [re, names, methods] of ROUTES) {
    const m = re.exec(path);
    if (!m) continue;
    const params = {};
    for (let i = 0; i < names.length; i++) params[names[i]] = dec(m[i + 1]);
    const allowed = Object.keys(methods);
    return {
      methods: allowed,
      handle: (c) => methods[c.method]({ ...c, ...params })
    };
  }
  return null;
}

export const P4D_ROUTE_COUNT = ROUTES.length;
