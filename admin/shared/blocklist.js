// アクセスの制限（hub_blocklist）。ドキュメント ID = 制限するサポート ID（端末のブラウザごとの ID。frameworks/check.js の skhub_uuid）
//   ドキュメントがあれば制限（中身は見ていない）。frameworks/check-heavy.js が ID を指定して 1 件だけ読む
//   管理画面から作るものは { reason, createdAt, createdBy（管理者の UID） }。Firebase コンソールで作った、中身のないものもある
//   Phase 5-D-2: ADMIN_DATA_API_ENABLED が true のときは data.sk-hub.jp の API（GET /hub/blocklist/:id・/admin/blocklist）を使う
import { deleteDoc, doc, getDoc, serverTimestamp, setDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { ADMIN_DATA_API_ENABLED, adminApi, db, logAction, me } from "/shared/admin.js";

export const SUPPORT_ID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export const REASON_MAX = 200;

export async function isBlocked(supportId) {
  if (ADMIN_DATA_API_ENABLED) return adminApi.isBlocked(supportId);
  return (await getDoc(doc(db, "hub_blocklist", supportId))).exists();
}

export async function block(supportId, reason) {
  const id = supportId.trim().toLowerCase();
  if (!SUPPORT_ID.test(id)) throw Object.assign(new Error("サポート ID の形が違います（8-4-4-4-12 の英数字）"), { code: "invalid-argument" });
  if (ADMIN_DATA_API_ENABLED) {
    // 新規だけ（既にあれば 409 already-exists → explain() が「すでにあります」と出す）
    await adminApi.putBlocklist(id, reason);
  } else {
    await setDoc(doc(db, "hub_blocklist", id), { reason: String(reason || "").slice(0, REASON_MAX), createdAt: serverTimestamp(), createdBy: me().uid });
  }
  logAction("block.add", id, reason || "");
  return id;
}

export async function unblock(supportId) {
  if (ADMIN_DATA_API_ENABLED) await adminApi.deleteBlocklist(supportId);
  else await deleteDoc(doc(db, "hub_blocklist", supportId));
  logAction("block.remove", supportId, "");
}
