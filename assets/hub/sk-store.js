// Search3958 のアプリ向け: SK Hub Systems アカウントに、キーと値を保存する（0F8 の OF8Account の代わり）
//
// 使い方（search3958.github.io のアプリ）:
//   import { skStore } from "https://sk-hub.jp/assets/hub/sk-store.js";
//   const store = skStore("girog");              // アプリごとの名前（英数字・-・_）。assets/hub/account.js の SERVICES のキー（saetab / girog / zhisight / zhiboxsummary）と同じにする。login() はそのアプリの連携の確認つき
//   await store.login();                         // SK Hub Systems アカウントでログイン（ボタンのクリックの中で）
//   await store.setItem("memo-1", "本文");        // 文字列だけ
//   await store.getItem("memo-1");               // "本文" | null
//   const { items } = await store.sync();        // すべて { キー: 値 }
//
// 保存先: accounts/{UID}/search3958/{アプリ}/items/{キー} = { key, value, updatedAt }
//   本人だけが読み書きできる（Firestore のルールは _search3958-store-design.md）。暗号化はしない（SK の運営が読める状態で、本人以外には見えない）
// OF8Account との違い: 値は文字列だけ。1 件 900,000 文字まで（Firestore の 1 件 1MiB の上限のため）。キーは 200 文字まで
import {
  collection, deleteDoc, doc, getDoc, getDocs, getFirestore, serverTimestamp, setDoc, writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { app, auth, skLogin, skLogout, skOnUser } from "./sk-login.js";
import { LIMITS, createStore, keyToId } from "./sk-store-core.js";
export { LIMITS, createStore, keyToId };

// 保存先（Firestore）を差し替えられる形にしてある（テスト用）
export function firestoreBackend(db) {
  const col = (uid, appId) => collection(db, "accounts", uid, "search3958", appId, "items");
  return {
    async get(uid, appId, id) { const s = await getDoc(doc(col(uid, appId), id)); return s.exists() ? s.data().value : null; },
    async set(uid, appId, id, key, value) { await setDoc(doc(col(uid, appId), id), { key, value, updatedAt: serverTimestamp() }); },
    // accounts/{UID}.services.{アプリ} があるか（連携の確認に同意したか）
    async connected(uid, appId) { return !!(await getDoc(doc(db, "accounts", uid))).data()?.services?.[appId]; },
    async remove(uid, appId, id) { await deleteDoc(doc(col(uid, appId), id)); },
    async all(uid, appId) { const s = await getDocs(col(uid, appId)); return s.docs.map((d) => ({ key: d.data().key, value: d.data().value })); },
    async clear(uid, appId) {
      const s = await getDocs(col(uid, appId));
      for (let i = 0; i < s.docs.length; i += 400) {
        const batch = writeBatch(db);
        s.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    }
  };
}

export function skStore(appId) {
  return createStore(appId, { user: () => auth.currentUser, backend: firestoreBackend(getFirestore(app)), login: () => skLogin({ service: appId }), logout: skLogout, ready: () => auth.authStateReady() });
}
export { skOnUser };

// 0F8 の OF8Account と同じ形で呼べるもの（login() と accountInfo() が { account } を返す）。0F8 から差し替えるアプリ向け
export function of8Compat(appId) {
  const store = skStore(appId);
  const info = async () => {
    const i = await store.accountInfo();
    return { account: i ? { id: i.id, name: i.name || i.email, photoURL: i.photoURL } : null };
  };
  return Object.assign(Object.create(store), {
    login: async () => { await store.login(); return info(); },
    accountInfo: info,
    getAccountInfo: info
  });
}
