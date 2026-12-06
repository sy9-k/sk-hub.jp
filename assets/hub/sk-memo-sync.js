// 記録メモ（Search3958）を SK's Toolbox の Memo と同期する（search3958.github.io のアプリ向け）
//
//   import { skMemoSync } from "https://sk-hub.jp/assets/hub/sk-memo-sync.js";
//   const sync = skMemoSync();
//   await sync.state();            // { status: signed-out | not-connected | no-key | locked | ready }
//   await sync.createKey("…");     // はじめてのパスフレーズ（no-key のとき）。ほかの端末で決めたものは unlock
//   await sync.unlock("…");        // locked のとき
//   const { notes, result } = await sync.sync(notes);   // 記録メモのメモの一覧を渡して、まとめた一覧を受け取る
//
// ログインは skLogin({ service: "toolbox" })（Toolbox と連携する）。中身は端末で暗号化してから送る。くわしくは sk-memo-sync-core.js
import {
  Bytes, doc, getDoc, getFirestore, runTransaction, serverTimestamp, setDoc
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { app, auth } from "./sk-login.js";
import { createMemoSync } from "./sk-memo-sync-core.js";
export { MEMO_LIMIT, createMemoSync } from "./sk-memo-sync-core.js";

const u8 = (b) => b.toUint8Array();

export function firestoreBackend(db) {
  const ref = (uid, id) => doc(db, "accounts", uid, "toolbox", id);
  return {
    async user() { await auth.authStateReady(); return auth.currentUser ? { uid: auth.currentUser.uid } : null; },
    async account(uid) { const s = await getDoc(doc(db, "accounts", uid)); return s.exists() ? s.data() : null; },
    async keyDoc(uid) {
      const s = await getDoc(ref(uid, "key"));
      if (!s.exists()) return null;
      const d = s.data();
      return { id: d.id, iter: d.iter, salt: u8(d.salt), iv: u8(d.iv), check: u8(d.check) };
    },
    async createKeyDoc(uid, k) {
      // すでにあれば書けない。ほかの端末で先に決めていたときは exists
      if ((await getDoc(ref(uid, "key"))).exists()) { const e = new Error("exists"); e.code = "exists"; throw e; }
      await setDoc(ref(uid, "key"), {
        v: 1, id: k.id, iter: k.iter, createdAt: serverTimestamp(),
        salt: Bytes.fromUint8Array(k.salt), iv: Bytes.fromUint8Array(k.iv), check: Bytes.fromUint8Array(k.check)
      });
    },
    memoTx(uid, fn) {
      const r = ref(uid, "memo");
      return runTransaction(db, async (tx) => {
        const snap = await tx.get(r);
        const d = snap.exists() ? snap.data() : null;
        const out = await fn(d && { k: d.k, z: d.z, iv: u8(d.iv), data: u8(d.data) });
        if (out.write) {
          tx.set(r, { v: 1, k: out.write.k, z: out.write.z, iv: Bytes.fromUint8Array(out.write.iv), data: Bytes.fromUint8Array(out.write.data), updatedAt: serverTimestamp() });
        }
        return out.value;
      });
    }
  };
}

export function skMemoSync(storage = localStorage) {
  return createMemoSync({ backend: firestoreBackend(getFirestore(app)), storage });
}
