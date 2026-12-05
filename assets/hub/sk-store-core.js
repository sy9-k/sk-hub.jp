// Search3958 のアプリ向けの保存庫の本体（Firebase を読み込まない部分。sk-store.js が Firestore をつないで使う）。テスト: node assets/hub/sk-store.test.mjs
export const LIMITS = { value: 900000, key: 200, app: 40 };

export function fail(code, message) { const e = new Error(message || code); e.code = code; return e; }

// キーを、Firestore の文書 ID にする（"/" は使えない・"." ".." と __ で始まって終わるものは使えない）
export function keyToId(key) {
  if (typeof key !== "string" || !key || [...key].length > LIMITS.key) throw fail("sk/store-key", "キーは 1〜200 文字の文字列にしてください。");
  const id = encodeURIComponent(key).replace(/\./g, "%2E");
  return /^__.*__$/.test(id) ? "k_" + id : id;
}

export function checkApp(appId) {
  if (typeof appId !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(appId)) throw fail("sk/store-app", "アプリの名前は、英数字・-・_ の 1〜40 文字にしてください。");
  return appId;
}

// 本体。user() は今のユーザー（{ uid, ... } か null）を返す。auth とバックエンドは、テストのために引数で受け取れる
// ready: ページを開いた直後に、ログインの復元を待つ関数（なければ待たない）
export function createStore(appId, { user, backend, login, logout, ready }) {
  checkApp(appId);
  const wait = async () => { if (ready) await ready(); };
  // ログイン中で、しかもこのアプリと連携しているときだけ、使える（Search3958 のアプリは同じサイトなので、ほかのアプリでログインしていても、連携していなければ使えない）
  const who = async () => {
    await wait();
    const u = user();
    if (!u) return null;
    if (backend.connected && !(await backend.connected(u.uid, appId))) return null;
    return u;
  };
  const need = async () => { const u = await who(); if (!u) throw fail("sk/store-login", "ログインしてください。"); return u; };
  return {
    app: appId,
    login,
    logout,
    isLoggedIn: async () => !!(await who()),
    // 自分の Worker などに、SK Hub Systems アカウントのログインを示すもの（Firebase の ID トークン。連携していなければ null）
    idToken: async () => { const u = await who(); return u && u.getIdToken ? u.getIdToken() : null; },
    accountInfo: async () => {
      const u = await who();
      return u ? { id: u.uid, name: u.displayName || "", email: u.email || "", photoURL: u.photoURL || "" } : null;
    },
    async getItem(key) { await wait(); return backend.get((await need()).uid, appId, keyToId(key)); },
    async setItem(key, value) {
      const id = keyToId(key);
      if (typeof value !== "string") throw fail("sk/store-value", "値は文字列にしてください。");
      if (value.length > LIMITS.value) throw fail("sk/store-too-large", "値が大きすぎます（" + LIMITS.value + " 文字まで）。");
      await wait();
      await backend.set((await need()).uid, appId, id, key, value);
    },
    async removeItem(key) { await wait(); await backend.remove((await need()).uid, appId, keyToId(key)); },
    async clear() { await wait(); await backend.clear((await need()).uid, appId); },
    async keys() { await wait(); return (await backend.all((await need()).uid, appId)).map((r) => r.key).sort(); },
    async length() { await wait(); return (await backend.all((await need()).uid, appId)).length; },
    async key(index) { return (await this.keys())[index] ?? null; },
    async sync() {
      await wait();
      const items = {};
      (await backend.all((await need()).uid, appId)).forEach((r) => { items[r.key] = r.value; });
      return { items };
    },
    async usage() {
      await wait();
      const rows = await backend.all((await need()).uid, appId);
      return { items: rows.length, bytes: rows.reduce((n, r) => n + new TextEncoder().encode(r.key + r.value).length, 0) };
    },
    // 0F8 と同じ名前で呼ばれても動くように
    getAccountInfo() { return this.accountInfo(); },
    getUsage() { return this.usage(); },
    deleteDomainData() { return this.clear(); }
  };
}
