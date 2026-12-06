// 0F8（OF8Account）に保存したデータを、SK Hub Systems アカウントへ移す（Search3958 のアプリ用。一度きり）
//
// 使い方（search3958.github.io のアプリ。ボタンのクリックの中で呼ぶ）:
//   import { migrateFrom0F8, isMigrated } from "https://sk-hub.jp/assets/hub/sk-migrate-0f8.js";
//   const result = await migrateFrom0F8("girog", { filter: (key) => key.startsWith("record-memo/") });   // { total, copied, existed, skipped }
//   0F8 のデータは、search3958.github.io のすべてのアプリで同じ入れ物なので、filter で、そのアプリのキーだけを選ぶ（必須）
//
// 仕組み: 0F8 のデータは、パスワードから作った鍵で暗号化してあり、サーバー側では読めない。
//   なので、アプリのページの中で、0F8 にログインして（ポップアップ）、復号された中身を読み、SK 側の保存（skStore）に書く。
//   ・SK 側に、同じキーがすでにあるものは、上書きしない（existed）
//   ・1 件が大きすぎるもの（900,000 文字まで）は、移さない（skipped）
//   ・0F8 側のデータは、消さない（移したあとで、必要なら 0F8 の管理画面で消す）
import { LIMITS } from "./sk-store-core.js";
import { skStore } from "./sk-store.js";

const CLIENT_URL = "https://search3958.github.io/frameworks/client-service.js";
const flagKey = (appId) => "sk_migrated_0f8_" + appId;

function fail(code, message) { const e = new Error(message); e.code = code; return e; }

export function isMigrated(appId) {
  try { return localStorage.getItem(flagKey(appId)) === "1"; } catch (e) { return false; }
}
export function markMigrated(appId) {
  try { localStorage.setItem(flagKey(appId), "1"); } catch (e) { /* 保存できなければ、また出る */ }
}

function loadClient() {
  if (window.OF8Account) return Promise.resolve(window.OF8Account);
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = CLIENT_URL;
    s.onload = () => (window.OF8Account ? resolve(window.OF8Account) : reject(fail("sk/migrate-client", "0F8 を読み込めませんでした。")));
    s.onerror = () => reject(fail("sk/migrate-client", "0F8 を読み込めませんでした。"));
    document.head.appendChild(s);
  });
}

// store: テスト用に差し替えられる（既定は skStore(appId)）。of8: 同じく 0F8 の代わり
export async function migrateFrom0F8(appId, { filter, store = skStore(appId), of8 = null, onProgress = () => {} } = {}) {
  if (typeof filter !== "function") throw fail("sk/migrate-filter", "filter（そのアプリのキーを選ぶ関数）が必要です。");
  if (!(await store.isLoggedIn())) throw fail("sk/migrate-login", "先に SK Hub Systems アカウントでログインしてください。");
  const OF8 = of8 || (await loadClient());
  if (!(await OF8.isLoggedIn())) await OF8.login(); // 0F8 のログイン（ポップアップ）。やめたときは、そのエラーが出る
  const { items } = await OF8.sync();
  const entries = Object.entries(items || {}).filter(([key]) => filter(key));
  const result = { total: entries.length, copied: 0, existed: 0, skipped: 0 };
  let done = 0;
  for (const [key, value] of entries) {
    onProgress(++done, entries.length);
    if (typeof value !== "string" || value.length > LIMITS.value || key.length > LIMITS.key) { result.skipped++; continue; }
    if ((await store.getItem(key)) != null) { result.existed++; continue; }
    await store.setItem(key, value);
    result.copied++;
  }
  markMigrated(appId);
  return result;
}
