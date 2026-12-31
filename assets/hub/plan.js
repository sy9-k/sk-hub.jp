// SK+ / For Teachersの判定（ブラウザ用）。各サービスのページから、こう使う:
//   import { canUse, myPlan } from "/assets/hub/plan.js";
//   const r = await canUse(user, "study.voice");   // { ok, reason }  reason: plan / region / invite / unknown-feature
//   if (!r.ok && r.reason === "plan") …「SK+ の機能です」の案内を出す
//   const p = await myPlan(user);                  // { plus, teacher, plans: { plus: { status, until, … } }, flags, region }
//   ・読むのは hub_entitlements/{uid} だけ（本人は読める。書けるのは開発者＝管理画面だけ）
//   ・このチェックは出し分けのため。守るべきデータは、Firestore のルール・Worker 側でも判定する
//   ・条件の中身は plan-core.js（FEATURES）。Worker も同じファイルを読む
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db } from "/assets/hub/account.js";
import { CATALOG, FEATURES, LIMITS, can, limitOf, summarize } from "/assets/hub/plan-core.js";
// Phase 5-B: DATA_API_ENABLED が true のときは data.sk-hub.jp（GET /me/entitlements・GET /me/account）から読む
import { DATA_API_ENABLED, dataRequest } from "/assets/hub/data-api.js";

export { CATALOG, FEATURES, LIMITS };

const CACHE_MS = 60 * 1000;
let cache = null;

async function load(user) {
  if (cache && cache.uid === user.uid && Date.now() - cache.at < CACHE_MS) return cache;
  if (DATA_API_ENABLED) {
    const [e, a] = await Promise.all([
      dataRequest("/me/entitlements", { auth: true }),
      dataRequest("/me/account", { auth: true })
    ]);
    cache = { uid: user.uid, at: Date.now(), ent: (e && e.entitlement) || null, region: (a && a.account && a.account.region) || "" };
    return cache;
  }
  const [e, a] = await Promise.all([
    getDoc(doc(db, "hub_entitlements", user.uid)),
    getDoc(doc(db, "accounts", user.uid))
  ]);
  cache = { uid: user.uid, at: Date.now(), ent: e.exists() ? e.data() : null, region: a.exists() ? a.data().region || "" : "" };
  return cache;
}

export const clearPlanCache = () => { cache = null; };

export async function myPlan(user) {
  const c = await load(user);
  return { ...summarize(c.ent), region: c.region };
}

export async function canUse(user, feature) {
  const c = await load(user);
  return can(c.ent, feature, { region: c.region });
}

// 数の上限（null は上限なし）
export async function limitFor(user, key) {
  const c = await load(user);
  return limitOf(c.ent, key);
}
