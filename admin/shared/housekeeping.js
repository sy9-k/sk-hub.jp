// 期限切れのデータの掃除（/cleanup/ と、ダッシュボード・お問い合わせを開いたときの自動の掃除）
// Firestore の TTL は有料プランが必要なので、管理者が画面を開いたときに消す（SK プライバシーポリシー第七条・SK Hub Systems 規約第六条）
//   auto: true のものは、ダッシュボードかお問い合わせを開いたときに自動で消す（12 時間に 1 回まで）
//   それ以外は /cleanup/ で数を確かめてから消す
import {
  Timestamp, collection, limit, query, where
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { ADMIN_DATA_API_ENABLED, DAY_MS, YEAR_MS, adminApi, countWhere, db, logAction, purgeWhere } from "/shared/admin.js";
import * as appsApi from "/assets/hub/apps-api.js";

const HOUR_MS = 60 * 60 * 1000;
const now = () => Timestamp.now();
const before = (ms) => Timestamp.fromMillis(Date.now() - ms);

export const TASKS = [
  {
    id: "contacts",
    auto: true,
    icon: "mail",
    label: "対応から 1 年たったお問い合わせ",
    desc: "対応済みにしてから 1 年（expireAt）を過ぎたもの。",
    query: () => query(collection(db, "contacts"), where("expireAt", "<", now()))
  },
  {
    id: "accessLogs",
    auto: true,
    icon: "receipt_long",
    label: "1 年を過ぎたアクセスチェックの記録",
    desc: "RedFlag Checker（frameworks/check.js）の hub_access_logs。",
    query: () => query(collection(db, "hub_access_logs"), where("createdAt", "<", before(YEAR_MS)))
  },
  {
    id: "adminLogs",
    auto: true,
    icon: "history",
    label: "1 年を過ぎた操作の記録",
    desc: "管理画面の操作の記録（adminLogs）。",
    query: () => query(collection(db, "adminLogs"), where("expireAt", "<", now()))
  },
  {
    id: "pairingCodes",
    icon: "pin",
    label: "期限切れのペアリングコード",
    desc: "Y-FILTER. の端末をつなぐ 8 文字のコード。期限から 1 時間を過ぎたもの。",
    query: () => query(collection(db, "pairingCodes"), where("expiresAt", "<", before(HOUR_MS)))
  },
  {
    id: "teamInvites",
    icon: "group_add",
    label: "期限切れの共同管理者の招待コード",
    desc: "管理グループへの招待コード。期限から 1 時間を過ぎたもの。",
    query: () => query(collection(db, "teamInvites"), where("expiresAt", "<", before(HOUR_MS)))
  },
  {
    id: "requestsDecided",
    icon: "rule",
    label: "返事をして 7 日たったリクエスト",
    desc: "Y-FILTER. の「このサイトを開きたい」「あと○分使いたい」で、許可・却下してから 7 日を過ぎたもの（管理コンソールと同じ）。",
    query: () => query(collection(db, "requests"), where("decidedAt", "<", before(7 * DAY_MS)))
  },
  {
    id: "requestsOld",
    icon: "hourglass_bottom",
    label: "30 日より前のリクエスト",
    desc: "返事がないまま 30 日を過ぎたものも含めて、30 日より前に送られたリクエスト。",
    query: () => query(collection(db, "requests"), where("createdAt", "<", before(30 * DAY_MS)))
  },
  {
    id: "devicesIdle",
    icon: "devices_off",
    label: "1 年以上つながっていない端末",
    desc: "最後の報告から 1 年を過ぎた Y-FILTER. の端末（SK Hub Systems 規約 第六条6）。持ち主の管理グループから消えます。",
    danger: true,
    query: () => query(collection(db, "devices"), where("reported.lastSeenAt", "<", before(YEAR_MS)))
  },
  {
    id: "timetableInvites",
    icon: "event_busy",
    label: "期限切れの時間割の招待コード",
    desc: "SK's Toolbox の Timetable の招待コード（timetableInvites）。ルールを合わせるまでは「権限がありません」と出ます。",
    query: () => query(collection(db, "timetableInvites"), where("expiresAt", "<", now()))
  }
];

export async function countTask(task) {
  if (ADMIN_DATA_API_ENABLED) return (await apiTargets(task)).length;
  return countWhere(task.query());
}

export async function runTask(task) {
  if (ADMIN_DATA_API_ENABLED) {
    // Firestore 版と同じく 1 回は 400 件まで。条件に合うものを 1 件ずつ消す（消せなかったものは数えない）
    const ids = (await apiTargets(task)).slice(0, 400);
    let n = 0;
    for (const id of ids) {
      try { await apiRemove(task, id); n += 1; } catch (e) { /* 消せなかったものは数えない */ }
    }
    return n;
  }
  return purgeWhere(query(task.query(), limit(400)));
}

// ---------- Phase 5-D-2: data.sk-hub.jp の API での掃除（ADMIN_DATA_API_ENABLED のとき） ----------
//   Firestore のクエリは「期限切れの条件つきの一覧」なので、API では一覧を読んでブラウザで同じ条件に絞る。
//   一覧の API は新しい順に最大 500 件（端末は 1000 件）なので、それを超えるデータがあると古いものは見えない（DESIGN §5-2）。
//   ペアリングコード・招待コード・リクエスト・端末は「自分が入っている管理グループ」（GET /teams）の分を集める。
async function apiTeams() {
  try { return await appsApi.listMyTeams(); } catch (e) { return []; }
}
async function apiTargets(task) {
  const now = Date.now();
  switch (task.id) {
    case "contacts": return (await adminApi.listContacts({ limit: 500 })).filter((x) => x.expireAt != null && x.expireAt < now).map((x) => x.id);
    case "accessLogs": return (await adminApi.listAccessLogs({ limit: 500 })).filter((x) => x.createdAt < now - YEAR_MS).map((x) => x.id);
    case "adminLogs": return (await adminApi.listLogs(500)).filter((x) => x.expireAt != null && x.expireAt < now).map((x) => x.id);
    case "pairingCodes": {
      const out = [];
      for (const t of await apiTeams()) (await adminApi.listPairingCodes(t.id)).filter((p) => p.expiresAt < now - HOUR_MS).forEach((p) => out.push(p.code));
      return out;
    }
    case "teamInvites": {
      const out = [];
      for (const t of await apiTeams()) (await adminApi.listTeamInvites(t.id)).filter((i) => i.expiresAt < now - HOUR_MS).forEach((i) => out.push(i.code));
      return out;
    }
    case "requestsDecided": {
      const out = [];
      for (const t of await apiTeams()) (await appsApi.listRequests({ teamId: t.id, limit: 500 })).filter((r) => r.decidedAt != null && r.decidedAt < now - 7 * DAY_MS).forEach((r) => out.push(r.id));
      return out;
    }
    case "requestsOld": {
      const out = [];
      for (const t of await apiTeams()) (await appsApi.listRequests({ teamId: t.id, limit: 500 })).filter((r) => r.createdAt < now - 30 * DAY_MS).forEach((r) => out.push(r.id));
      return out;
    }
    case "devicesIdle": {
      const out = [];
      for (const t of await apiTeams()) {
        (await appsApi.listDevices(t.id))
          .filter((d) => (d.reportedLastSeenAt != null ? d.reportedLastSeenAt : d.pairedAt) < now - YEAR_MS)
          .forEach((d) => out.push(d.id));
      }
      return out;
    }
    case "timetableInvites": return (await adminApi.listTimetableInvites()).filter((x) => x.expiresAt < now).map((x) => x.code);
    default: return [];
  }
}
async function apiRemove(task, id) {
  switch (task.id) {
    case "contacts": return adminApi.deleteContact(id);
    case "accessLogs": return adminApi.deleteAccessLog(id);
    case "adminLogs": return adminApi.deleteLog(id);
    case "pairingCodes": return adminApi.deletePairingCode(id);
    case "teamInvites": return adminApi.deleteTeamInvite(id);
    case "requestsDecided":
    case "requestsOld": return appsApi.deleteRequest(id);
    case "devicesIdle": return appsApi.deleteDevice(id);
    case "timetableInvites": return adminApi.deleteTimetableInvite(id);
    default: return null;
  }
}

// 自動の掃除（12 時間に 1 回まで）。消した数を返す
const AUTO_KEY = "sk_admin_autoclean";
export async function autoCleanup() {
  try {
    const last = Number(localStorage.getItem(AUTO_KEY) || 0);
    if (Date.now() - last < 12 * HOUR_MS) return null;
    localStorage.setItem(AUTO_KEY, String(Date.now()));
  } catch (e) { /* 保存できないときも続ける */ }
  const result = {};
  for (const task of TASKS.filter((t) => t.auto)) {
    try { result[task.id] = await runTask(task); } catch (err) { result[task.id] = null; }
  }
  const total = Object.values(result).reduce((a, b) => a + (b || 0), 0);
  if (total) logAction("cleanup.auto", "", TASKS.filter((t) => result[t.id]).map((t) => `${t.label} ${result[t.id]} 件`).join("・"));
  return { result, total };
}

