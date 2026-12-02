// SK+ / For Teachersの判定（「このアカウントは使えるか」を、どのサービス・Worker でも同じ方法で決める）
//   ・このファイルは import を持たない純粋なコード。ブラウザ（assets/hub/plan.js）と Worker（wrangler が束ねる）の両方から読む
//   ・読むのは hub_entitlements/{uid} だけ。決済の中身は見ない（設計: _sk-plus-foundation.md）
//
//   hub_entitlements/{uid} = {
//     plans: { plus?: PlanGrant, teacher?: PlanGrant },   // 入っていないプランは Free
//     flags: ["mcp", ...],                                 // 招待の旗（MCP など、招待したアカウントだけに開く機能）
//     updatedAt
//   }
//   PlanGrant = { tier?: "professional" | "max"（yfilter など、段階のあるプラン）, until: Timestamp | null, source: "manual" | "invite" | "subscription", canceled?: boolean, note?: string, grantedAt, grantedBy }
//     until が null … 期限なし（手動で付けたときだけ）
//     canceled … 解約の予約（期限までは使える。期限が来たら権利は切れる）

// プランの一覧。新しいプランは、ここに足すだけで管理画面・判定に出る（アカウント画面・料金ページは、必要なら別に足す）
//   tiers があるプランは、段階（低い → 高い）を持つ。付与のときに段階を選び、判定は「この段階以上」で行う
export const PLANS = {
  plus: { name: "SK+" },
  teacher: { name: "For Teachers" },
  yfilter: { name: "Y-FILTER.", tiers: { professional: "For Professional", max: "For Max" } }
};
const TIER_ORDER = { yfilter: ["professional", "max"] };
export const SOURCES = { manual: "手動", invite: "招待", subscription: "購読" };
export const FLAGS = { mcp: "MCP（AI 連携）の招待" };

// 期限が来てからの猶予。支払いが遅れても、すぐには止めない（購読のときだけ。手動・招待はぴったりで切る）
export const GRACE_MS = { subscription: 3 * 24 * 60 * 60 * 1000, manual: 0, invite: 0 };

// 機能ごとの条件。feature 名は「サービス.機能」
//   plans: どれかのプランがあればよい / regions: アカウントの地域がこの中にあること / flag: entitlements.flags に入っていること
//   （地域・旗は、足すだけで条件になる。Free でも使える機能は、ここに書かない）
export const FEATURES = {
  "study.voice": { plans: ["plus"], label: "「SK の声」の読み上げ" },
  "study.history": { plans: ["plus"], label: "学習履歴の長期保存" },
  "study.multilang": { plans: ["plus"], label: "多言語の全機能" },
  "study.class-plus": { plans: ["teacher"], label: "クラス・生徒数の上限拡大、お知らせ配信" },
  "office.share-manage": { plans: ["plus"], label: "共有リンクの管理" },
  "malu.history-sync": { plans: ["plus"], label: "検索履歴の同期" },
  "malu.wordbook": { plans: ["plus"], label: "単語帳の保存" },
  "malu.send-to-study": { plans: ["plus"], label: "Study への単語の送り込み" },
  "nagi.stats-long": { plans: ["plus"], label: "長期の統計" },
  "nagi.sync-wide": { plans: ["plus"], label: "端末間同期の範囲の拡大" },
  "hub.early": { plans: ["plus"], label: "新機能の先行利用" },
  "hub.priority-support": { plans: ["plus"], label: "サポートの優先対応" },
  "yfilter.remote": { plans: ["yfilter:professional"], label: "離れた場所からの設定変更と通知" },
  "yfilter.report-detail": { plans: ["yfilter:max"], label: "詳細な利用レポート" },
  "mcp": { plans: ["plus"], regions: ["jp", "kr"], flag: "mcp", label: "AI 連携（MCP）" }
};

// 数で決まる上限（Free と SK+）。null は上限なし。数字は仮（決まったらここだけ直す）
//   使い方: limitOf(ent, "office.collab-people") → 数、または null（上限なし）
export const LIMITS = {
  "office.collab-people": { free: 3, plus: null, label: "共同編集の人数（1 ファイルあたり）" },
  "office.files": { free: 20, plus: null, label: "共同編集のファイル数" }
};
export function limitOf(ent, key, ctx = {}) {
  const l = LIMITS[key];
  if (!l) return null;
  return planStatus(ent, "plus", ctx.now || Date.now()).usable ? l.plus : l.free;
}

// プランの比較表（料金ページ・アカウント画面の表示用。_subscription-design.md 2 章の表）
//   feature がある行は、FEATURES と同じもの（表と判定が同じ元になる）。Free の欄が空でない行は「Free でもここまで使える」
export const CATALOG = [
  { product: "study", name: "SK Study", rows: [
    { feature: "study.voice", free: "端末の読み上げ", plus: "「SK の声」の読み上げ" },
    { feature: "study.history", free: "基本の学習", plus: "学習履歴の長期保存" },
    { feature: "study.multilang", free: "基本の言語", plus: "多言語の全機能" }
  ] },
  { product: "office", name: "SK Office", rows: [
    { limit: "office.collab-people", free: "個人利用・共同編集は少人数まで", plus: "共同編集の人数・ファイル数の上限なし" },
    { feature: "office.share-manage", free: "共有リンクの作成", plus: "共有リンクの管理" }
  ] },
  { product: "malu", name: "MALU", rows: [
    { feature: "malu.history-sync", free: "辞書検索", plus: "検索履歴の同期" },
    { feature: "malu.wordbook", free: "-", plus: "単語帳の保存" },
    { feature: "malu.send-to-study", free: "-", plus: "Study への単語の送り込み" }
  ] },
  { product: "nagi", name: "Nagi", rows: [
    { feature: "nagi.stats-long", free: "基本のタイマー", plus: "長期の統計" },
    { feature: "nagi.sync-wide", free: "基本の同期", plus: "端末間同期の範囲の拡大" }
  ] },
  { product: "hub", name: "SK Hub", rows: [
    { feature: "hub.early", free: "SK アカウント", plus: "新機能の先行利用" },
    { feature: "hub.priority-support", free: "通常のサポート", plus: "サポートの優先対応" },
    { feature: "mcp", free: "-", plus: "AI 連携（MCP。招待制・日本と韓国のみ）" }
  ] }
];

// Firestore の値 → ミリ秒。Timestamp（toMillis）・REST の { timestampValue }・数値・Date・null を受ける
export function toMillis(v) {
  if (v == null) return null;
  if (typeof v === "number") return v;
  if (v instanceof Date) return v.getTime();
  if (typeof v.toMillis === "function") return v.toMillis();
  if (typeof v.timestampValue === "string") return Date.parse(v.timestampValue);
  if (typeof v.seconds === "number") return v.seconds * 1000 + Math.floor((v.nanoseconds || 0) / 1e6);
  return null;
}

// Firestore REST のドキュメント → ふつうのオブジェクト（Worker 用。timestamp は { timestampValue } のまま残して toMillis で読む）
export function fromRest(value) {
  if (value == null || typeof value !== "object") return value;
  if ("fields" in value) return fromRest({ mapValue: { fields: value.fields } });
  if ("mapValue" in value) {
    const out = {};
    Object.entries(value.mapValue.fields || {}).forEach(([k, v]) => { out[k] = fromRest(v); });
    return out;
  }
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(fromRest);
  if ("stringValue" in value) return value.stringValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("nullValue" in value) return null;
  if ("timestampValue" in value) return value;
  return null;
}

// あるプランの状態
//   none … Free / active … 使える / ending … 使える（解約の予約あり・期限まで）/ grace … 期限は過ぎたが猶予の間は使える / expired … 切れた
export function planStatus(ent, plan, now = Date.now()) {
  const g = ent && ent.plans && ent.plans[plan];
  if (!g) return { status: "none", usable: false, until: null, source: null };
  const until = toMillis(g.until);
  const source = SOURCES[g.source] ? g.source : "manual";
  const tiers = PLANS[plan] && PLANS[plan].tiers;
  const base = { until, source, canceled: !!g.canceled, note: g.note || "", tier: tiers && tiers[g.tier] ? g.tier : null };
  if (until == null) return { ...base, status: "active", usable: true };
  if (now < until) return { ...base, status: g.canceled ? "ending" : "active", usable: true };
  if (now < until + (GRACE_MS[source] || 0)) return { ...base, status: "grace", usable: true };
  return { ...base, status: "expired", usable: false };
}

// アカウントの要約: 使えるプラン・旗（画面に出すとき用）
// 必要なプラン "plus" / "yfilter:professional"（その段階以上）を満たすか
export function planOk(ent, need, now = Date.now()) {
  const [plan, tier] = String(need).split(":");
  const s = planStatus(ent, plan, now);
  if (!s.usable) return false;
  if (!tier) return true;
  const order = TIER_ORDER[plan] || [];
  return order.indexOf(s.tier) >= order.indexOf(tier) && order.indexOf(s.tier) >= 0;
}

export function summarize(ent, now = Date.now()) {
  const plans = {};
  Object.keys(PLANS).forEach((p) => { plans[p] = planStatus(ent, p, now); });
  const flags = Array.isArray(ent && ent.flags) ? ent.flags.filter((f) => FLAGS[f]) : [];
  return { plans, flags, plus: plans.plus.usable, teacher: plans.teacher.usable };
}

// 機能が使えるか。{ ok, reason }
//   reason: unknown-feature / region（提供地域外・地域が分からない）/ plan（プランが足りない）/ invite（招待がない）
//   ctx = { region: "jp" | "kr" | ... , now? }（region は accounts/{uid}.region。条件に regions があるときだけ見る）
//   条件の順番は、止めたときに案内しやすい順（地域 → プラン → 招待）。MCP の設計メモ（_mcp-design.md 3 章）と同じ
export function can(ent, feature, ctx = {}) {
  const f = FEATURES[feature];
  if (!f) return { ok: false, reason: "unknown-feature" };
  const now = ctx.now || Date.now();
  if (f.regions && !f.regions.includes(ctx.region || "")) return { ok: false, reason: "region" };
  if (f.plans && !f.plans.some((p) => planOk(ent, p, now))) return { ok: false, reason: "plan" };
  if (f.flag && !(Array.isArray(ent && ent.flags) && ent.flags.includes(f.flag))) return { ok: false, reason: "invite" };
  return { ok: true, reason: null };
}

// Worker 用: hub_entitlements/{uid} を、本人の ID トークンで読んで判定する（invite-mail.js と同じ方式。
//   Firestore のルールが「本人か開発者だけ読める」ので、トークンが本物かどうかも Firestore が確かめる）
//   戻り値は { ent, region }。ドキュメントがなければ ent は null（= Free）
const PROJECT = "y-filter-systems";
const FIRESTORE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
export async function fetchEntitlement(uid, idToken) {
  const headers = { Authorization: `Bearer ${idToken}` };
  const [e, a] = await Promise.all([
    fetch(`${FIRESTORE}/hub_entitlements/${encodeURIComponent(uid)}`, { headers }),
    fetch(`${FIRESTORE}/accounts/${encodeURIComponent(uid)}`, { headers })
  ]);
  if (e.status === 401 || e.status === 403) throw Object.assign(new Error("denied"), { status: e.status });
  if (!e.ok && e.status !== 404) throw Object.assign(new Error("firestore"), { status: e.status });
  const ent = e.ok ? fromRest(await e.json()) : null;
  const acct = a.ok ? fromRest(await a.json()) : null;
  return { ent, region: (acct && acct.region) || "" };
}
