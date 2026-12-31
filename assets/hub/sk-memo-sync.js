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
// Phase 5-D-1: APPS_DATA_API_ENABLED が true のときは data.sk-hub.jp の /me/toolbox/*（apps-api.js）を使う
import { APPS_DATA_API_ENABLED } from "./data-api.js";
import * as appsApi from "./apps-api.js";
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

// Phase 5-D-1: 新 API の backend（Firestore のトランザクションの代わりに、読む → まとめる → 書く → もう一度読んで確かめる）
export function dataApiBackend() {
  const me = async () => { await auth.authStateReady(); return auth.currentUser ? { uid: auth.currentUser.uid } : null; };
  return {
    async user() { return await me(); },
    async account() { return await appsApi.getAccount(); },
    async keyDoc() {
      const k = await appsApi.getToolboxDoc("key");
      if (!k) return null;
      return { id: k.id, iter: k.iter, salt: appsApi.b64ToBytes(k.salt), iv: appsApi.b64ToBytes(k.iv), check: appsApi.b64ToBytes(k.check) };
    },
    async createKeyDoc(_uid, k) {
      // すでにあれば書けない（409 already-exists）。ほかの端末で先に決めていたときは exists
      if (await appsApi.getToolboxDoc("key")) { const e = new Error("exists"); e.code = "exists"; throw e; }
      try {
        await appsApi.putToolboxDoc("key", {
          v: 1, id: k.id, iter: k.iter,
          salt: appsApi.bytesToB64(k.salt), iv: appsApi.bytesToB64(k.iv), check: appsApi.bytesToB64(k.check)
        });
      } catch (err) {
        if (appsApi.isDataError(err, "already-exists")) { const e = new Error("exists"); e.code = "exists"; throw e; }
        throw err;
      }
    },
    // memoTx(uid, fn): 読む → fn（まとめる）→ 書く → もう一度読んで確かめる。別の端末に上書きされていたら読み直してまとめ直す（最大 3 回）
    async memoTx(_uid, fn) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const d = await appsApi.getToolboxDoc("memo");
        const remote = d && { k: d.k, z: d.z, iv: appsApi.b64ToBytes(d.iv), data: appsApi.b64ToBytes(d.data) };
        const out = await fn(remote || null);
        if (!out.write) return out.value;
        const sent = {
          v: 1, k: out.write.k, z: out.write.z,
          iv: appsApi.bytesToB64(out.write.iv), data: appsApi.bytesToB64(out.write.data)
        };
        await appsApi.putToolboxDoc("memo", sent);
        if (attempt < 2) {
          const again = await appsApi.getToolboxDoc("memo");
          const same = again && again.k === sent.k && !!again.z === !!sent.z && again.iv === sent.iv && again.data === sent.data;
          if (!same) continue;
        }
        return out.value;
      }
      return undefined;
    }
  };
}

export function skMemoSync(storage = localStorage) {
  if (APPS_DATA_API_ENABLED) return createMemoSync({ backend: dataApiBackend(), storage });
  return createMemoSync({ backend: firestoreBackend(getFirestore(app)), storage });
}
