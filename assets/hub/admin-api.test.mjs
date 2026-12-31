// node --experimental-sqlite assets/hub/admin-api.test.mjs
// Phase 5-D-2: 管理画面 admin/* と Y-FILTER. の管理コンソール（y-filter/console.js）の data.sk-hub.jp 切替のテスト。
// ・node:sqlite の :memory: D1 シム＋メモリのレート制限で、実際の _workers/hub-data の API を呼ぶ（外部通信なし）
// ・dual verify の JWKS は globalThis.fetch を差し替えて返す（apps-api.test.mjs と同じ方式。使い捨て鍵だけ）
// ・テストデータはすべて架空（uid・メール・名前はこのファイルの中だけ）
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../../_workers/hub-data/src/worker.js";
import { matchPhase4dRoute } from "../../_workers/hub-data/src/routes4d.js";
import { matchStudyRoute } from "../../_workers/hub-data/src/study-routes.js";
import { signJwt, publicJwksList } from "../../_workers/auth/src/jwt.js";
import { joinTargetsForRemoval } from "../../toolbox/timetable/join-targets.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../..");

let passed = 0;
function ok(name, cond, extra) {
  if (!cond) {
    console.error("FAIL:", name, extra === undefined ? "" : JSON.stringify(extra).slice(0, 700));
    process.exit(1);
  }
  passed++;
}
function eq(a, b, name) {
  assert.deepEqual(a, b, name);
  passed++;
}
const read = (rel) => readFileSync(join(repo, rel), "utf8");

// ---------- 1. 切替フラグ・入り口（既定は OFF・Firestore の経路も残っている） ----------
{
  const core = read("assets/hub/data-api-core.js");
  ok("ADMIN_DATA_API_ENABLED は 5-E で ON（true）", /export const ADMIN_DATA_API_ENABLED = true;/.test(core));
  ok("YFILTER_DATA_API_ENABLED は 5-E で ON（true）", /export const YFILTER_DATA_API_ENABLED = true;/.test(core));
  const dapiSrc = read("assets/hub/data-api.js");
  ok("data-api.js は ADMIN_DATA_API_ENABLED と YFILTER_DATA_API_ENABLED を再輸出する", dapiSrc.includes("ADMIN_DATA_API_ENABLED") && dapiSrc.includes("YFILTER_DATA_API_ENABLED"));
  ok("data-api.js は auth:true の共通クライアントを持つ", dapiSrc.includes("export async function dataRequest"));

  const files = {
    "admin/shared/admin.js": ["ADMIN_DATA_API_ENABLED", "adminApi.isDeveloper", "adminApi.createLog", "adminApi.listContacts"],
    "admin/shared/blocklist.js": ["ADMIN_DATA_API_ENABLED", "adminApi.putBlocklist", "adminApi.isBlocked"],
    "admin/shared/housekeeping.js": ["ADMIN_DATA_API_ENABLED", "apiTargets", "apiRemove"],
    "admin/dashboard.js": ["ADMIN_DATA_API_ENABLED", "listAllAccounts", "listAccessLogs"],
    "admin/access/access.js": ["ADMIN_DATA_API_ENABLED", "listAccessLogs", "listBlocklist"],
    "admin/accounts/accounts.js": ["ADMIN_DATA_API_ENABLED", "getAccountOrNull", "listAccounts"],
    "admin/editors/editors.js": ["ADMIN_DATA_API_ENABLED", "putSkContent", "deleteSkDraft"],
    "admin/inbox/inbox.js": ["ADMIN_DATA_API_ENABLED", "patchContact", "createNotice", "loadContacts"],
    "admin/invites/invites.js": ["ADMIN_DATA_API_ENABLED", "markInviteMailed", "putInvite", "deleteInvite"],
    "admin/logs/logs.js": ["ADMIN_DATA_API_ENABLED", "listLogs"],
    "admin/maintenance/maintenance.js": ["ADMIN_DATA_API_ENABLED", "putMaintenanceConfig", "getMaintenanceConfig"],
    "admin/migration/migration.js": ["ADMIN_DATA_API_ENABLED", "listAccessLogs"],
    "admin/notices/notices.js": ["ADMIN_DATA_API_ENABLED", "createNotice", "listAllAccounts"],
    "admin/plans/plans.js": ["ADMIN_DATA_API_ENABLED", "patchEntitlement", "getEntitlement", "listEntitlements"],
    "admin/settings/settings.js": ["ADMIN_DATA_API_ENABLED", "listCategoryHistory", "getCategoriesConfig", "getDevelopers"],
    "admin/share/share.js": ["ADMIN_DATA_API_ENABLED", "putViewDoc", "deleteViewPage", "listViewPages"],
    "admin/teachers/teachers.js": ["ADMIN_DATA_API_ENABLED", "putTeacher", "createStaffCode", "listTeacherApps"],
    "y-filter/console.js": ["YFILTER_DATA_API_ENABLED", "appsApi.listMyTeams", "appsApi.patchDevice", "apiReloadTeam", "apiReloadTeams"]
  };
  for (const [rel, needles] of Object.entries(files)) {
    const src = read(rel);
    for (const n of needles) ok(rel + " に " + n + " がある", src.includes(n));
  }
  // ロールバックできる（Firestore のコードパスが残っている）
  ok("admin/dashboard.js は Firestore の数のクエリの経路を残す", read("admin/dashboard.js").includes("countWhere(collection(db, \"accounts\"))"));
  ok("admin/inbox/inbox.js は Firestore の onSnapshot の経路を残す", read("admin/inbox/inbox.js").includes("onSnapshot("));
  ok("admin/share/share.js は Firestore の onSnapshot の経路を残す", read("admin/share/share.js").includes("onSnapshot(collection(db, PAGES)"));
  ok("admin/plans/plans.js は Firestore の setDoc の経路を残す", read("admin/plans/plans.js").includes("setDoc(doc(db, \"hub_entitlements\", uid)"));
  ok("y-filter/console.js は Firestore の onSnapshot の経路を残す", read("y-filter/console.js").includes("onSnapshot("));
  ok("admin/shared/housekeeping.js は Firestore の purgeWhere の経路を残す", read("admin/shared/housekeeping.js").includes("purgeWhere(query(task.query(), limit(400)))"));

  // 5-D-2 の引き継ぎ: invites.js の MAIL_ERRORS の "data" 1 行
  ok("invites.js の MAIL_ERRORS に \"data\" の文言がある", read("admin/invites/invites.js").includes("\"data\": \"データのしくみに届きませんでした。少し待ってからもう一度お試しください。\""));

  // ADMIN_DATA_API_ENABLED を使う admin の JS の数（対象 18 ファイル）
  const adminJs = [];
  (function walk(dir) {
    for (const name of readdirSync(join(repo, dir))) {
      const rel = dir + "/" + name;
      if (statSync(join(repo, rel)).isDirectory()) walk(rel);
      else if (rel.endsWith(".js")) adminJs.push(rel);
    }
  })("admin");
  const switched = adminJs.filter((f) => read(f).includes("ADMIN_DATA_API_ENABLED"));
  // 直接フラグを見る 17 ファイル＋ admin/cleanup/cleanup.js（housekeeping.js の countTask・runTask がフラグで振り分ける）＝ 18
  eq(switched.length, 17, "ADMIN_DATA_API_ENABLED で切り替えた admin の JS は 17 ファイル");
  ok("admin/cleanup/cleanup.js はフラグ対応の countTask・runTask を使う", read("admin/cleanup/cleanup.js").includes("countTask") && read("admin/cleanup/cleanup.js").includes("runTask"));
  ok("admin/articles/articles.js は Firestore を使わない（support の D1 API のまま）", !read("admin/articles/articles.js").includes("firebase-firestore"));
  ok("admin/files/files.js・admin/ops/app.js は Firestore を使わない", !read("admin/files/files.js").includes("firebase-firestore") && !read("admin/ops/app.js").includes("firebase-firestore"));
  ok("admin/inbox/chat-inbox.js は Firestore を使わない（support のチャット API のまま）", !read("admin/inbox/chat-inbox.js").includes("firebase-firestore"));
  ok("admin-api.js は独立の層（Firebase を読み込まない）", !read("assets/hub/admin-api.js").includes("firebase") && read("assets/hub/admin-api.js").includes("export async function putViewPage"));

  // 時間割の removePerson の小修正（PR #273 確認点 #3）
  ok("share.js は joinTargetsForRemoval を再輸出する", read("toolbox/timetable/share.js").includes("export { joinTargetsForRemoval } from \"./join-targets.js\""));
  ok("timetable.js の removePerson は joinTargetsForRemoval を使う", read("toolbox/timetable/timetable.js").includes("m.joinTargetsForRemoval(p, adminCache.joins)"));
  ok("share.js の removeJoin は API の 404 を成功として扱う", read("toolbox/timetable/share.js").includes("if (!(e && e.status === 404)) throw e;"));
  ok("timetable/sw.js は join-targets.js を事前キャッシュしてキャッシュ名を上げた", read("toolbox/timetable/sw.js").includes("'/toolbox/timetable/join-targets.js'") && read("toolbox/timetable/sw.js").includes("sk-timetable-v21"));
  ok("toolbox/sw.js も join-targets.js を事前キャッシュしてキャッシュ名を上げた", read("toolbox/sw.js").includes("'/toolbox/timetable/join-targets.js'") && read("toolbox/sw.js").includes("sk-toolbox-v33"));
}

// 動的 import
const coreFlags = await import("./data-api-core.js");
const dapi = await import("./data-api.js");
const adminApi = await import("./admin-api.js");
const appsApi = await import("./apps-api.js");
eq(coreFlags.ADMIN_DATA_API_ENABLED, true, "ADMIN_DATA_API_ENABLED（読んだ値）は true");
eq(coreFlags.YFILTER_DATA_API_ENABLED, true, "YFILTER_DATA_API_ENABLED（読んだ値）は true");
eq(dapi.ADMIN_DATA_API_ENABLED, true, "data-api.js から見た ADMIN_DATA_API_ENABLED も true");
eq(dapi.YFILTER_DATA_API_ENABLED, true, "data-api.js から見た YFILTER_DATA_API_ENABLED も true");

// ---------- 2. 契約: admin-api.js・apps-api.js が呼ぶ経路が Worker に実在する ----------
{
  const workerSrc = read("_workers/hub-data/src/worker.js");
  const exists = (method, p) => {
    const r4 = matchPhase4dRoute(p);
    if (r4) return r4.methods.includes(method);
    const rs = matchStudyRoute(p);
    if (rs) return rs.methods.includes(method);
    // worker.js の直書きの経路（/accounts・/accounts/:uid・/accounts/:uid/notices・/authz/developer・/config/*・/entitlements/:uid・/hub/blocklist/:id）
    const direct = {
      "/accounts": ["GET"], "/accounts/x1": ["GET"], "/accounts/x1/notices": ["POST"],
      "/entitlements/x1": ["GET"], "/hub/blocklist/x1": ["GET"], "/authz/developer": ["GET"],
      "/config/billing": ["GET"], "/config/developers": ["GET"], "/config/maintenance": ["GET"], "/config/categories": ["GET"]
    };
    if (direct[p]) return direct[p].includes(method);
    return false;
  };
  const adminSrc = read("assets/hub/admin-api.js");
  const found = new Set();
  for (const m of adminSrc.matchAll(/[\"`](\/(?:admin|accounts|study|entitlements|config|authz|hub)\/[^\"`]*)[\"`]/g)) {
    let t = m[1];
    for (let i = 0; i < 4; i++) t = t.replace(/\$\{[^{}]*\}/g, "x1");
    if (t.includes("${")) continue;
    t = t.split("?")[0].replace(/\/$/, "");
    found.add(t);
  }
  ok("admin-api.js から経路を抽出できた", found.size >= 30, found.size);
  // worker.js に直書きの経路（/accounts…・/entitlements/:uid・/config/*・/hub/blocklist/:id・/authz/developer）も見る
  const directRoute = (p) => {
    if (matchPhase4dRoute(p) || matchStudyRoute(p)) return true;
    const pats = [
      [/^\/accounts$/, workerSrc.includes("\"/accounts\"")],
      [/^\/accounts\/[^/]+$/, workerSrc.includes("\\/accounts\\/([^/]+)$")],
      [/^\/accounts\/[^/]+\/notices$/, workerSrc.includes("\\/accounts\\/([^/]+)\\/notices$")],
      [/^\/entitlements\/[^/]+$/, workerSrc.includes("\\/entitlements\\/([^/]+)$")],
      [/^\/hub\/blocklist\/[^/]+$/, workerSrc.includes("\\/hub\\/blocklist\\/([^/]+)$")],
      [/^\/config\/(billing|developers|categories|maintenance)$/, workerSrc.includes(`"${p}"`)]
    ];
    for (const [re, hit] of pats) if (re.test(p)) return hit;
    return workerSrc.includes(`"${p}"`);
  };
  for (const p of found) ok("admin-api.js の経路がある: " + p, directRoute(p), p);
  const adminPairs = [
    ["GET", "/authz/developer"], ["GET", "/config/billing"], ["PUT", "/admin/config/billing"], ["GET", "/config/maintenance"], ["PUT", "/admin/config/maintenance"],
    ["GET", "/config/categories"], ["GET", "/config/developers"],
    ["GET", "/admin/logs"], ["POST", "/admin/logs"], ["DELETE", "/admin/logs/x1"],
    ["GET", "/admin/contacts"], ["GET", "/admin/contacts/x1"], ["PATCH", "/admin/contacts/x1"], ["DELETE", "/admin/contacts/x1"],
    ["GET", "/admin/waitlist"], ["DELETE", "/admin/waitlist/x1"],
    ["GET", "/admin/access-logs"], ["DELETE", "/admin/access-logs/x1"],
    ["GET", "/admin/blocklist"], ["PUT", "/admin/blocklist/x1"], ["DELETE", "/admin/blocklist/x1"], ["GET", "/hub/blocklist/x1"],
    ["GET", "/admin/invites"], ["PUT", "/admin/invites/x1"], ["POST", "/admin/invites/x1/mailed"], ["DELETE", "/admin/invites/x1"],
    ["GET", "/admin/entitlements"], ["PATCH", "/admin/entitlements/x1"], ["DELETE", "/admin/entitlements/x1"], ["GET", "/entitlements/x1"],
    ["GET", "/admin/category-history"],
    ["GET", "/admin/view-pages"], ["GET", "/admin/view-pages/x1"], ["PUT", "/admin/view-pages/x1"], ["DELETE", "/admin/view-pages/x1"],
    ["PUT", "/admin/view-pages/x1/docs/x1"], ["DELETE", "/admin/view-pages/x1/docs/x1"], ["PUT", "/admin/view-pages/x1/private"],
    ["GET", "/study/teacher-apps"], ["PATCH", "/study/teacher-apps/x1"], ["GET", "/study/teachers"], ["PUT", "/study/teachers/x1"], ["DELETE", "/study/teachers/x1"],
    ["GET", "/study/content-editors"], ["PUT", "/study/content-editors/x1"], ["DELETE", "/study/content-editors/x1"],
    ["GET", "/study/admins"], ["DELETE", "/study/admins/x1"], ["GET", "/study/staff-codes"], ["POST", "/study/staff-codes"], ["DELETE", "/study/staff-codes/x1"],
    ["GET", "/study/sk-drafts"], ["PUT", "/study/sk-content/x1"], ["DELETE", "/study/sk-drafts/x1"],
    ["GET", "/admin/timetable-invites"], ["DELETE", "/admin/timetable-invites/x1"],
    ["GET", "/accounts"], ["GET", "/accounts/x1"], ["POST", "/accounts/x1/notices"],
    ["GET", "/teams"], ["GET", "/teams/x1"], ["PUT", "/teams/x1"], ["PATCH", "/teams/x1/members/x1"], ["DELETE", "/teams/x1/members/x1"],
    ["POST", "/teams/x1/leave"], ["DELETE", "/teams/x1"],
    ["POST", "/team-invites"], ["GET", "/team-invites"], ["GET", "/team-invites/x1"], ["POST", "/team-invites/x1/join"], ["DELETE", "/team-invites/x1"],
    ["DELETE", "/teams/x1/backups/x1"], ["GET", "/pairing-codes"], ["POST", "/pairing-codes"], ["DELETE", "/pairing-codes/x1"],
    ["GET", "/devices"], ["PATCH", "/devices/x1"], ["DELETE", "/devices/x1"], ["GET", "/requests"], ["PATCH", "/requests/x1"], ["DELETE", "/requests/x1"]
  ];
  for (const [m, p] of adminPairs) {
    ok(`${m} ${p} が Worker にある`, exists(m, p), p);
  }
}

// ---------- 3. 小物のユニット ----------
{
  ok("dataReason は dataError を返す", adminApi.dataReason({ name: "DataApiError", dataError: "not-found" }) === "not-found");
  ok("isDataError は DataApiError だけを見分ける", adminApi.isDataError({ name: "DataApiError", dataError: "x" }, "x") && !adminApi.isDataError(new Error("x"), "x"));

  // 時間割 removePerson: joins から外す対象（PR #273 確認点 #3）
  const joins = [
    { uid: "u-a", email: "a@example.com" },
    { uid: "u-b", email: "B@Example.com" },
    { uid: "u-c", email: "c@example.com" }
  ];
  let t = joinTargetsForRemoval({ uid: "u-a", email: "a@example.com", member: true }, joins);
  eq(t.map((x) => x.uid), ["u-a"], "本人（uid）だけ。他のメールの人には触らない");
  t = joinTargetsForRemoval({ email: "b@example.com", pending: true, member: true, uid: undefined }, joins);
  eq(t, [{ uid: "u-b", email: "B@Example.com" }], "メールだけで配信された行 → 同じメールの joins（大文字小文字を問わない）を外す対象にする");
  t = joinTargetsForRemoval({ uid: "u-a", email: "a@example.com", member: true }, [...joins, { uid: "u-d", email: "A@example.com" }]);
  eq(t.map((x) => x.uid), ["u-a", "u-d"], "uid が別でもメールが同じ joins も外す");
  t = joinTargetsForRemoval({ email: "nobody@example.com", pending: true, member: true }, joins);
  eq(t.length, 1, "一致する joins が無い配信先は、従来どおり本人を 1 回 removeJoin に渡す");
  eq(t[0].email, "nobody@example.com", "その相手は元の行");
  eq(joinTargetsForRemoval({ uid: "u-z" }, []).map((x) => x.uid), ["u-z"], "joins が無くても本人は外す");
}

// ---------- 4. 実 Worker との結合テスト（:memory: D1） ----------
const schemaSql = read("_workers/hub-data/schema.sql");
const { publicKey: fbPublicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const fbJwk = fbPublicKey.export({ format: "jwk" });
Object.assign(fbJwk, { kid: "test-kid-1", alg: "RS256", use: "sig" });
const authEc = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const authSigningJwk = { ...authEc.privateKey.export({ format: "jwk" }), kid: "auth-kid-1", alg: "ES256", use: "sig" };
const authJwkEnv = { AUTH_SIGNING_JWK: JSON.stringify(authSigningJwk) };
const AUTH_JWKS_URL = "https://jwks.test/auth";
const FIREBASE_JWKS_URL = "https://jwks.test/firebase";
const PROJECT = "y-filter-systems";
globalThis.fetch = async (input) => {
  const url = typeof input === "string" ? input : input.url;
  if (url === AUTH_JWKS_URL) return new Response(JSON.stringify({ keys: await publicJwksList(authJwkEnv) }), { status: 200, headers: { "Content-Type": "application/json" } });
  if (url === FIREBASE_JWKS_URL) return new Response(JSON.stringify({ keys: [fbJwk] }), { status: 200, headers: { "Content-Type": "application/json" } });
  throw new Error("unexpected fetch: " + url);
};

function norm(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" || typeof v === "bigint" || typeof v === "string") return v;
  if (v instanceof Uint8Array) return v;
  return JSON.stringify(v);
}
class SqliteD1 {
  constructor() { this.raw = new DatabaseSync(":memory:"); this.raw.exec(schemaSql); }
  prepare(sql) {
    const raw = this.raw;
    return {
      _params: [],
      bind(...params) { this._params = params.map(norm); return this; },
      async first() { const r = raw.prepare(sql).get(...this._params); return r ? { ...r } : null; },
      async all() { return { success: true, results: raw.prepare(sql).all(...this._params).map((r) => ({ ...r })) }; },
      async run() {
        const info = raw.prepare(sql).run(...this._params);
        return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) }, results: [] };
      }
    };
  }
  async batch(statements) {
    const results = [];
    this.raw.exec("BEGIN");
    try { for (const st of statements) results.push(await st.run()); this.raw.exec("COMMIT"); }
    catch (e) { this.raw.exec("ROLLBACK"); throw e; }
    return results;
  }
}
const db = new SqliteD1();
const limiter = { async limit() { return { success: true }; } };
// 公開設定（KV）の代わり（メモリ）
const kv = new Map();
const CONFIG = { async get(k) { return kv.has(k) ? kv.get(k) : null; }, async put(k, v) { kv.set(k, v); } };
const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;
const run = (sql, ...p) => db.raw.prepare(sql).run(...p.map(norm));

const U = { dev: "dev-uid-1", u1: "u-uid-1", u2: "u-uid-2", u3: "u-uid-3" };
const E = { dev: "dev@example.com", u1: "u1@example.com", u2: "u2@example.com", u3: "u3@example.com" };
function esPayload(sub, email, over = {}) {
  const n = Math.floor(Date.now() / 1000);
  return { iss: "https://auth.sk-hub.jp", aud: "sk-hub", sub, iat: n, exp: n + 900, auth_time: n, token_use: "access", sid: "sid-1", email, email_verified: true, login_provider: "google", ...over };
}
const TOK = {};
for (const k of ["dev", "u1", "u2", "u3"]) TOK[k] = await signJwt(authJwkEnv, esPayload(U[k], E[k]));
{
  run("INSERT INTO config_developers (id, uids_json) VALUES (1, ?)", JSON.stringify([U.dev]));
  for (const k of ["dev", "u1", "u2", "u3"]) {
    run("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at, region, services_json) VALUES (?, '2026-10-14', ?, ?, 'jp', NULL)", U[k], NOW - 3 * DAY, NOW - 3 * DAY);
  }
}
const env = { DB: db, RATE_LIMIT: limiter, CONFIG, AUTH_JWKS_URL, FIREBASE_JWKS_URL, FIREBASE_PROJECT: PROJECT, INTERNAL_KEY: "test-internal-key" };

function as(who) {
  dapi.resetDataApiState();
  dapi.configureDataApi({
    fetch: (url, init) => String(url).startsWith(dapi.AUTH_ORIGIN)
      ? Promise.resolve(new Response(JSON.stringify({ error: "not-found" }), { status: 404, headers: { "Content-Type": "application/json" } }))
      : worker.fetch(new Request(url, init), env),
    now: () => Date.now()
  });
  dapi.setFirebaseTokenProvider(async () => ({ token: TOK[who], uid: U[who] }));
  return { user: { uid: U[who] }, name: who };
}
async function rejects(promise, check, name) {
  let err = null;
  try { await promise; } catch (e) { err = e; }
  ok(name, !!err && check(err), err && { code: err.code, dataError: err.dataError, msg: err.message, status: err.status });
}

// ---- 4-1. 開発者判定と設定（KV） ----
{
  as("u1");
  eq(await adminApi.isDeveloper(), false, "isDeveloper: 一般のユーザーは false");
  await rejects(adminApi.createLog({ action: "account.view", target: "x" }), (e) => e.dataError === "not-developer", "非開発者は操作の記録を作れない（403 not-developer）");
  as("dev");
  eq(await adminApi.isDeveloper(), true, "isDeveloper: 開発者は true");
  eq((await adminApi.getDevelopers()).includes(U.dev), true, "getDevelopers: 開発者の UID が入っている");
  eq(await adminApi.getBillingConfig(), null, "getBillingConfig: まだ無ければ null");
  await adminApi.putBillingConfig({ publicOpen: true });
  const bill = await adminApi.getBillingConfig();
  eq([bill.publicOpen, bill.updatedBy], [true, U.dev], "putBillingConfig → getBillingConfig（updatedBy はサーバが入れる）");
  eq(await adminApi.getMaintenanceConfig(), null, "getMaintenanceConfig: まだ無ければ null");
  await adminApi.putMaintenanceConfig({ active: true, close: false, level: "info", message: "点検します", services: ["toolbox"], startsAt: NOW + 1000, endsAt: null, items: [{ id: "a1", active: true, close: false, level: "info", message: "点検します", services: ["toolbox"], startsAt: NOW + 1000, endsAt: null }] });
  const mt = await adminApi.getMaintenanceConfig();
  eq([mt.active, mt.message, mt.services[0], mt.startsAt, mt.items.length, mt.updatedBy], [true, "点検します", "toolbox", NOW + 1000, 1, U.dev], "putMaintenanceConfig → getMaintenanceConfig");
  await dapi.dataRequest("/admin/config/categories", { method: "PUT", auth: true, body: { json: "{\"SNS\":{\"domains\":[\"a.com\"],\"keywords\":[\"kw\"]}}", version: 3 } });
  const cats = await adminApi.getCategoriesConfig();
  eq([cats.version, JSON.parse(cats.json).SNS.domains[0]], [3, "a.com"], "getCategoriesConfig: KV の値を読む（公開 GET）");
}

// ---- 4-2. 操作の記録（admin_logs） ----
{
  as("dev");
  const log = await adminApi.createLog({ action: "account.view", target: U.u1, detail: "UID で調べた" });
  ok(log && log.action === "account.view" && log.uid === U.dev, "createLog: 作れる（uid はトークンの uid）");
  const logs = await adminApi.listLogs(300);
  ok(logs.some((x) => x.id === log.id), "listLogs: 作った記録が出る");
  await rejects(adminApi.deleteLog(log.id), (e) => e.status === 403 && e.dataError === "not-expired", "期限内の記録は消せない（403 not-expired）");
  run("INSERT INTO admin_logs (log_id, action, target, detail, uid, created_at, expire_at) VALUES ('old-log-1', 'cleanup.run', '', '', ?, ?, ?)", U.dev, NOW - 400 * DAY, NOW - DAY);
  await adminApi.deleteLog("old-log-1");
  ok(!(await adminApi.listLogs(300)).some((x) => x.id === "old-log-1"), "期限切れの記録は消せる");
}

// ---- 4-3. お問い合わせ（contacts） ----
const CONTACT1 = crypto.randomUUID();
const CONTACT2 = crypto.randomUUID();
{
  run("INSERT INTO contacts (contact_id, kind, product, message, email, support_id, user_agent, language, status, uid, via, created_at) VALUES (?, 'question', 'hub', 'ログインできません', 'u1@example.com', '', '', 'ja', 'new', ?, NULL, ?)", CONTACT1, U.u1, NOW - 1000);
  run("INSERT INTO contacts (contact_id, kind, product, message, email, support_id, user_agent, language, status, uid, via, created_at) VALUES (?, 'bug', 'malu', '単語帳が消えます', '', ?, '', 'ja', 'done', NULL, NULL, ?)", CONTACT2, "11111111-2222-3333-4444-555555555555", NOW - 5000);
  as("dev");
  eq((await adminApi.listContacts({ status: "new" })).length, 1, "listContacts(status=new): 未対応 1 件");
  eq((await adminApi.listContacts({ uid: U.u1 })).length, 1, "listContacts(uid): そのアカウントの 1 件");
  eq((await adminApi.listContacts({ supportId: "11111111-2222-3333-4444-555555555555" })).length, 1, "listContacts(supportId): サポート ID の 1 件");
  eq((await adminApi.listContacts({ limit: 5 })).length, 2, "listContacts(limit=5): 全部 2 件（新しい順）");
  eq((await adminApi.getContact(CONTACT1)).message, "ログインできません", "getContact");
  const done = await adminApi.patchContact(CONTACT1, { status: "done", handledAt: NOW, repliedAt: NOW + 1, expireAt: NOW + 365 * DAY });
  eq([done.status, done.handledAt, done.expireAt], ["done", NOW, NOW + 365 * DAY], "patchContact: 対応済みに");
  const back = await adminApi.patchContact(CONTACT1, { status: "new", handledAt: null, expireAt: null });
  eq([back.status, back.handledAt, back.expireAt], ["new", null, null], "patchContact: 未対応に戻す（null で消す）");
  await adminApi.deleteContact(CONTACT2);
  eq(await adminApi.getContact(CONTACT2), null, "deleteContact: 消えれば null");
}

// ---- 4-4. 早期アクセス（hub_waitlist）とアクセスチェックの記録（hub_access_logs） ----
{
  as("dev");
  await dapi.dataRequest("/hub/waitlist", { method: "POST", body: { product: "yfilter", email: "w1@example.com" } });
  const wl = await adminApi.listWaitlist(500);
  eq(wl.length, 1, "listWaitlist: 1 件");
  eq([wl[0].id, wl[0].email, wl[0].product], ["yfilter__w1@example.com", "w1@example.com", "yfilter"], "listWaitlist: entryId と中身");
  await adminApi.deleteWaitlistEntry(wl[0].id);
  eq((await adminApi.listWaitlist(500)).length, 0, "deleteWaitlistEntry: 消える");

  const SID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  for (const [page, status] of [["https://sk-hub.jp/index.html", "normal"], ["https://sy9-k.github.io/index.html", "blocked"], ["https://sk-hub.jp/study/", "blocked"]]) {
    await dapi.dataRequest("/hub/access-logs", { method: "POST", body: { uuid: SID, page, referrer: "", userAgent: "test", language: "ja", status } });
  }
  eq((await adminApi.listAccessLogs({ limit: 100 })).length, 3, "listAccessLogs: 3 件");
  eq((await adminApi.listAccessLogs({ uuid: SID, limit: 500 })).length, 3, "listAccessLogs(uuid)");
  eq((await adminApi.listAccessLogs({ status: "blocked", limit: 500 })).length, 2, "listAccessLogs(status=blocked)");
  eq((await adminApi.listAccessLogs({ site: "old", limit: 500 })).length, 1, "listAccessLogs(site=old)");
  eq((await adminApi.listAccessLogs({ site: "new", limit: 500 })).length, 2, "listAccessLogs(site=new)");
  eq(typeof (await adminApi.listAccessLogs({ limit: 1 }))[0].createdAt, "number", "listAccessLogs: createdAt はミリ秒の数値");
  const one = (await adminApi.listAccessLogs({ limit: 1 }))[0];
  await adminApi.deleteAccessLog(one.id);
  eq((await adminApi.listAccessLogs({ limit: 100 })).length, 2, "deleteAccessLog: 1 件減る");
}

// ---- 4-5. ブロックリスト（hub_blocklist） ----
{
  const SID = "12345678-1234-1234-1234-123456789abc";
  as("dev");
  eq(await adminApi.isBlocked(SID), false, "isBlocked: 最初は false（公開 GET）");
  await adminApi.putBlocklist(SID, "いたずら");
  eq(await adminApi.isBlocked(SID), true, "putBlocklist → isBlocked が true");
  const list = await adminApi.listBlocklist(500);
  eq([list.length, list[0].supportId, list[0].reason, list[0].createdBy], [1, SID, "いたずら", U.dev], "listBlocklist: 1 件");
  await rejects(adminApi.putBlocklist(SID, "重ねて"), (e) => e.status === 409 && e.dataError === "already-exists", "同じサポート ID は 409 already-exists");
  await adminApi.deleteBlocklist(SID);
  eq(await adminApi.isBlocked(SID), false, "deleteBlocklist → isBlocked が false");
}

// ---- 4-6. 招待（hub_invites） ----
{
  as("dev");
  const inv = await adminApi.putInvite("friend@example.com", ["study", "office"]);
  eq([inv.email, inv.products, inv.mailedAt], ["friend@example.com", ["study", "office"], null], "putInvite: 作成（mailedAt は null）");
  eq((await adminApi.listInvites(500)).length, 1, "listInvites: 1 件");
  const mailed = await adminApi.markInviteMailed("friend@example.com");
  eq(typeof mailed.mailedAt, "number", "markInviteMailed: mailedAt が入る");
  const again = await adminApi.putInvite("friend@example.com", ["study"]);
  eq([again.products, again.mailedAt], [["study"], null], "putInvite: 再招待で products が置きかわり mailedAt は消える");
  await adminApi.deleteInvite("friend@example.com");
  eq((await adminApi.listInvites(500)).length, 0, "deleteInvite: 消える");
}

// ---- 4-7. プランの権利（hub_entitlements） ----
{
  as("dev");
  eq(await adminApi.getEntitlement(U.u1), null, "getEntitlement: 最初は null");
  const until = NOW + 30 * DAY;
  const e1 = await adminApi.patchEntitlement(U.u1, { plans: { plus: { until, source: "manual", canceled: false, note: "テスト", grantedAt: NOW, grantedBy: U.dev } } });
  eq([e1.plans.plus.until, e1.plans.plus.source, e1.plans.plus.note], [until, "manual", "テスト"], "patchEntitlement: plus を付ける");
  const e2 = await adminApi.patchEntitlement(U.u1, { flags: ["mcp"] });
  eq([e2.flags, !!e2.plans.plus], [["mcp"], true], "patchEntitlement(flags): 旗を足してもプランは残る");
  const e3 = await adminApi.patchEntitlement(U.u1, { plans: { plus: null } });
  eq([e3.plans.plus, e3.flags], [undefined, ["mcp"]], "patchEntitlement(plans.plus=null): プランだけ外れる");
  eq((await adminApi.listEntitlements(500)).map((x) => x.uid), [U.u1], "listEntitlements: 1 件");
  eq((await adminApi.getEntitlement(U.u1)).flags[0], "mcp", "getEntitlement: 旗が読める");
}

// ---- 4-8. ブロックリストの変更履歴（category_history） ----
{
  as("dev");
  eq((await adminApi.listCategoryHistory(10)).length, 0, "listCategoryHistory: 最初は空");
  await dapi.dataRequest("/admin/category-history", { method: "POST", auth: true, body: { json: "{\"SNS\":{}}", version: 4 } });
  const hist = await adminApi.listCategoryHistory(10);
  eq([hist.length, hist[0].version, hist[0].savedBy], [1, 4, U.dev], "listCategoryHistory: 1 件（savedBy はサーバ）");
}

// ---- 4-9. SK Share（view_pages・view_docs・view_page_private） ----
const PAGE1 = "a".repeat(64);
const PAGE2 = "b".repeat(64);
{
  as("dev");
  eq((await adminApi.listViewPages(500)).length, 0, "listViewPages: 最初は空");
  const page = await adminApi.putViewPage(PAGE1, { title: "高1 保護者会", note: "案内", items: [{ type: "html", title: "資料", docId: "doc12345a" }, { type: "youtube", title: "動画", videoId: "abc12345678" }], enabled: true, expiresAt: NOW + DAY });
  eq([page.pageId, page.title, page.enabled, page.items.length, page.expiresAt], [PAGE1, "高1 保護者会", true, 2, NOW + DAY], "putViewPage: 作成");
  await adminApi.putViewDoc(PAGE1, "doc12345a", "<p>こんにちは</p>");
  await adminApi.putViewPrivate(PAGE1, "管理メモ");
  const got = await adminApi.getViewPage(PAGE1);
  eq([got.page.title, got.docs.length, got.docs[0].docId, got.docs[0].html, got.private.memo], ["高1 保護者会", 1, "doc12345a", "<p>こんにちは</p>", "管理メモ"], "getViewPage: page・docs・private");
  eq((await adminApi.listViewPages(500)).map((p) => p.pageId), [PAGE1], "listViewPages: 1 件");
  eq(await adminApi.getViewPage(PAGE2).then((r) => r.page), null, "getViewPage: 無いページは page が null");
  await adminApi.deleteViewDoc(PAGE1, "doc12345a");
  eq((await adminApi.getViewPage(PAGE1)).docs.length, 0, "deleteViewDoc: 文書が消える");
  await adminApi.deleteViewPage(PAGE1);
  eq(await adminApi.getViewPage(PAGE1).then((r) => r.page), null, "deleteViewPage: ページが消える");
}

// ---- 4-10. アカウント（accounts・notices） ----
{
  as("dev");
  const page = await adminApi.listAccounts(2);
  eq([page.accounts.length, typeof page.nextBefore], [2, "number"], "listAccounts(2): 2 件と続きの目印");
  const all = await adminApi.listAllAccounts();
  eq(all.length, 4, "listAllAccounts: ページをたどって全件（4 人）");
  eq((await adminApi.getAccountOrNull(U.u1)).uid, U.u1, "getAccountOrNull: あるアカウント");
  eq(await adminApi.getAccountOrNull("no-such-uid-zz"), null, "getAccountOrNull: 無い UID は null（404 を吸収）");
  const notice = await adminApi.createNotice(U.u2, { kind: "reply", title: "お問い合わせへの返事", body: "ありがとうございます", contactId: CONTACT1 });
  ok(notice && notice.id && notice.kind === "reply", "createNotice: 作れる");
  const row = db.raw.prepare("SELECT title, body, contact_id FROM notices WHERE uid = ? AND notice_id = ?").get(U.u2, notice.id);
  eq([row.title, row.body, row.contact_id], ["お問い合わせへの返事", "ありがとうございます", CONTACT1], "createNotice: D1 の notices に入る");
  await rejects(adminApi.createNotice("no-such-uid-zz", { kind: "info", title: "t", body: "b" }), (e) => e.status === 404 && e.dataError === "no-account", "createNotice: アカウントが無ければ 404 no-account");
}

// ---- 4-11. SK Study の管理（指導者・編集者・総合管理者・認定コンテンツ） ----
{
  run("INSERT INTO study_teacher_apps (uid, name, org, purpose, status, created_at) VALUES (?, '先生一', 'テスト高校', '授業で使いたい', 'pending', ?)", U.u1, NOW - 1000);
  as("dev");
  eq((await adminApi.listTeacherApps()).length, 1, "listTeacherApps: 1 件");
  await adminApi.putTeacher(U.u1, { name: "先生一", org: "テスト高校" });
  const patched = await adminApi.patchTeacherApp(U.u1, { status: "approved" });
  eq(patched.status, "approved", "patchTeacherApp: 承認");
  const teachers = await adminApi.listTeachers();
  eq([teachers.length, teachers[0].uid, teachers[0].name], [1, U.u1, "先生一"], "listTeachers: 1 件");
  await adminApi.patchTeacherApp(U.u1, { status: "rejected", note: "取り消し" });
  await adminApi.deleteTeacher(U.u1);
  eq((await adminApi.listTeachers()).length, 0, "deleteTeacher: 消える");

  const ed = await adminApi.putContentEditor(U.u2, { name: "編集者一" });
  eq([ed.uid, ed.name], [U.u2, "編集者一"], "putContentEditor: 付ける");
  eq((await adminApi.listContentEditors()).length, 1, "listContentEditors: 1 件");
  await adminApi.deleteContentEditor(U.u2);
  eq((await adminApi.listContentEditors()).length, 0, "deleteContentEditor: 外す");

  const code = await adminApi.createStaffCode({ role: "admin", name: "総合管理者一" });
  ok(code && /^[A-Z0-9]{6}$/.test(code.code), "createStaffCode: 6 文字のコードができる");
  eq((await adminApi.listStaffCodes()).length, 1, "listStaffCodes: 1 件");
  await adminApi.deleteStaffCode(code.code);
  eq((await adminApi.listStaffCodes()).length, 0, "deleteStaffCode: 消える");
  eq((await adminApi.listStudyAdmins()).length, 0, "listStudyAdmins: 空");
  await rejects(adminApi.deleteStudyAdmin(U.u3), (e) => e.status === 404, "deleteStudyAdmin: 居なければ 404");

  // 認定コンテンツ（申請 → 公開）
  run("INSERT INTO study_sk_drafts (doc_id, kind, ref, deleted, json, title, author, author_name, status, updated_at) VALUES ('set__test-1', 'set', 'test-1', 0, '{\"words\":[]}', 'テスト単語帳', ?, '編集者一', 'pending', ?)", U.u2, NOW - 1000);
  const drafts = await adminApi.listSkDrafts();
  eq([drafts.length, drafts[0].id, drafts[0].title], [1, "set__test-1", "テスト単語帳"], "listSkDrafts: 1 件");
  const content = await adminApi.putSkContent("set__test-1", { kind: "set", ref: "test-1", deleted: false, json: "{\"words\":[]}", title: "テスト単語帳" });
  eq([content.id, content.title], ["set__test-1", "テスト単語帳"], "putSkContent: 公開");
  await adminApi.deleteSkDraft("set__test-1");
  eq((await adminApi.listSkDrafts()).length, 0, "deleteSkDraft: 申請が消える");
}

// ---- 4-12. 時間割の招待コードの一覧・削除（期限切れの掃除で使う） ----
{
  run("INSERT INTO timetable_invites (code, tid, title, owner_uid, expires_at, created_at) VALUES ('ABCD2345', 'tid-1', '高1の時間割', ?, ?, ?)", U.dev, NOW - DAY, NOW - 8 * DAY);
  as("dev");
  const invs = await adminApi.listTimetableInvites();
  eq([invs.length, invs[0].code, invs[0].expiresAt < NOW], [1, "ABCD2345", true], "listTimetableInvites: 1 件（期限切れ）");
  await adminApi.deleteTimetableInvite("ABCD2345");
  eq((await adminApi.listTimetableInvites()).length, 0, "deleteTimetableInvite: 消える");
}

// ---- 4-13. Y-FILTER. の管理コンソール（teams・devices・requests・pairing-codes・team-invites） ----
{
  as("u1");
  eq((await appsApi.listMyTeams()).length, 0, "listMyTeams: 最初は空");
  const team = await appsApi.createMyTeam(U.u1, { name: "生徒一", email: E.u1 });
  eq([team.id, team.ownerUid, team.members], [U.u1, U.u1, [U.u1]], "createMyTeam: 自分のグループ");
  eq((await appsApi.getTeam(U.u1)).memberInfo[U.u1].name, "生徒一", "getTeam: memberInfo");
  const patched = await appsApi.patchTeamMember(U.u1, U.u1, { name: "生徒一改", email: E.u1 });
  eq(patched.name, "生徒一改", "patchTeamMember: 表示名を直す");
  // 招待 → 参加
  const inv = await appsApi.createTeamInvite(24);
  ok(inv && /^[A-HJ-NP-Z2-9]{8}$/.test(inv.code), "createTeamInvite: 8 文字のコード");
  eq((await appsApi.listTeamInvites(U.u1)).length, 1, "listTeamInvites: 1 件");
  as("u2");
  await appsApi.createMyTeam(U.u2, { name: "生徒二", email: E.u2 });
  eq((await appsApi.getTeamInvite(inv.code)).teamId, U.u1, "getTeamInvite: コードのグループ");
  const joined = await appsApi.joinTeamByInvite(inv.code, { name: "生徒二", email: E.u2 });
  eq(joined.teamId, U.u1, "joinTeamByInvite: 参加したグループ");
  eq((await appsApi.listMyTeams()).length, 2, "listMyTeams: 自分の＋参加したグループ");
  await rejects(appsApi.joinTeamByInvite(inv.code, { name: "生徒二" }), (e) => e.status === 404 || e.dataError === "invite-used", "同じコードはもう使えない（1 回きり）");
  // 持ち主がメンバーを外す → u2 の一覧から消える
  as("u1");
  await appsApi.removeTeamMember(U.u1, U.u2);
  as("u2");
  eq((await appsApi.listMyTeams()).length, 1, "removeTeamMember: 外された人の一覧から消える");
  // もう一度招待して、u2 が自分で抜ける
  as("u1");
  const inv2 = await appsApi.createTeamInvite(24);
  as("u2");
  await appsApi.joinTeamByInvite(inv2.code, { name: "生徒二", email: E.u2 });
  await appsApi.leaveTeam(U.u1);
  eq((await appsApi.listMyTeams()).length, 1, "leaveTeam: 自分で抜ける");
  // 招待コードの削除・自分のグループの削除
  as("u1");
  const inv3 = await appsApi.createTeamInvite(24);
  await appsApi.deleteTeamInvite(inv3.code);
  eq((await appsApi.listTeamInvites(U.u1)).length, 0, "deleteTeamInvite: 消える（参加で使ったコードは参加のときに消えている）");

  // 端末
  run("INSERT INTO devices (device_id, owner_uid, pairing_code, name, paired_at, mode, settings_json, settings_rev, reported_json, reported_last_seen_at) VALUES ('dev-1', ?, 'ABCDEFGH', 'PC1', ?, 'managed', '{\"allowList\":[]}', 1, '{\"lastSeenAt\":1}', ?)", U.u1, NOW - DAY, NOW - 60000);
  run("INSERT INTO devices (device_id, owner_uid, pairing_code, name, paired_at, mode, settings_json, settings_rev, reported_json, reported_last_seen_at) VALUES ('dev-2', ?, 'ABCDEFGJ', 'PC2', ?, 'personal', '{}', 0, '{}', NULL)", U.u1, NOW - DAY);
  as("u1");
  const devs = await appsApi.listDevices(U.u1);
  eq(devs.length, 2, "listDevices: 持ち主は personal も含めて 2 台");
  eq([devs[0].id, devs[0].reported.lastSeenAt, devs[0].settingsRev], ["dev-1", 1, 1], "listDevices: 端末の中身");
  const nd = await appsApi.patchDevice("dev-1", { name: "PC1-new", settings: { allowList: ["a.com"] }, settingsRev: 2, settingsUpdatedBy: E.u1 });
  eq([nd.name, nd.settingsRev, nd.settings.allowList[0], nd.settingsUpdatedBy], ["PC1-new", 2, "a.com", E.u1], "patchDevice: 設定の配信（配信番号 +1）");
  await rejects(appsApi.patchDevice("dev-1", { settingsRev: 1 }), (e) => e.dataError === "invalid-settings-rev", "patchDevice: 配信番号は戻せない（400 invalid-settings-rev）");
  await appsApi.deleteDevice("dev-1");
  eq((await appsApi.listDevices(U.u1)).map((d) => d.id), ["dev-2"], "deleteDevice: 消える");

  // リクエスト
  run("INSERT INTO requests (request_id, owner_uid, device_id, device_name, url, domain, category, message, status, kind, created_at) VALUES ('req-1', ?, 'dev-2', 'PC2', 'https://example.com/', 'example.com', '学習', '', 'pending', 'site', ?)", U.u1, NOW - 1000);
  const reqs = await appsApi.listRequests({ teamId: U.u1, status: "pending" });
  eq([reqs.length, reqs[0].id, reqs[0].domain], [1, "req-1", "example.com"], "listRequests: 未処理 1 件");
  const decided = await appsApi.patchRequest("req-1", { status: "approved", decidedBy: E.u1 });
  eq([decided.status, decided.decidedBy, typeof decided.decidedAt], ["approved", E.u1, "number"], "patchRequest: 許可");
  eq((await appsApi.listRequests({ teamId: U.u1, status: "pending" })).length, 0, "listRequests: 未処理は 0 件に");
  await appsApi.deleteRequest("req-1");
  eq((await appsApi.listRequests({ teamId: U.u1 })).length, 0, "deleteRequest: 消える");

  // ペアリングコード
  const pc = await appsApi.createPairingCode({ teamId: U.u1, ttlMinutes: 30 });
  ok(pc && /^[A-HJ-NP-Z2-9]{8}$/.test(pc.code) && pc.expiresAt > Date.now(), "createPairingCode: コードと期限");
  eq((await appsApi.listPairingCodes(U.u1)).length, 1, "listPairingCodes: 1 件");
  await appsApi.deletePairingCode(pc.code);
  eq((await appsApi.listPairingCodes(U.u1)).length, 0, "deletePairingCode: 消える");

  // 自分の端末のバックアップ
  run("INSERT INTO team_backups (team_id, device_id, device_name, settings_json, saved_at) VALUES (?, 'dev-2', 'PC2', '{\"allowList\":[]}', ?)", U.u1, NOW - 1000);
  eq((await appsApi.listMyTeams()).length, 1, "listMyTeams: 自分のグループ 1 件");
  const done = await appsApi.deleteTeamBackup(U.u1, "dev-2");
  eq(done.ok, true, "deleteTeamBackup: 消せる");
  // グループ削除（持ち主だけ）
  as("u2");
  await appsApi.deleteTeam(U.u2);
  eq((await appsApi.listMyTeams()).length, 0, "deleteTeam: グループが無くなる");
  as("u1");
  await rejects(appsApi.deleteTeam(U.u2), (e) => e.status === 403, "deleteTeam: 人のグループは消せない（403）");
}

// ---- 4-14. 時間割の「外す」の結果（メール配信を外しても joins が残れば届く → joins も外す） ----
{
  const TID = "tid-remove-test01";
  as("dev");
  await appsApi.adminPutTimetable(TID, { title: "高1の時間割", json: "{}", emails: [E.u3] });
  as("u3");
  await appsApi.joinTimetableByEmail(TID, { name: "生徒三", photo: "", color: "" });
  as("dev");
  // 配信先のメールから外すだけだと、joins が残るので届き続ける（これが PR #273 確認点 #3）
  await appsApi.adminPutTimetable(TID, { title: "高1の時間割", json: "{}", emails: [] });
  as("u3");
  ok((await appsApi.listMyTimetables()).some((t) => t.tid === TID), "メールの配信先を外しても joins が残れば届く（仕様）");
  // joinTargetsForRemoval が joins（メール一致）を外す対象に選び、adminRemoveTimetableJoin で外すと届かなくなる
  const targets = joinTargetsForRemoval({ email: E.u3, pending: true, member: true }, await (async () => { as("dev"); return appsApi.adminListTimetableJoins(TID); })());
  eq(targets.map((x) => x.uid), [U.u3], "joinTargetsForRemoval: メールが一致する joins を外す対象にする");
  as("dev");
  await appsApi.adminRemoveTimetableJoin(TID, targets[0].uid);
  as("u3");
  eq((await appsApi.listMyTimetables()).length, 0, "joins も外すと届かなくなる");
  // すでに居ない joins を外しても大丈夫（removeJoin は 404 を成功として扱う）
  as("dev");
  let status = 0;
  try { await appsApi.adminRemoveTimetableJoin(TID, U.u3); } catch (e) { status = e.status; }
  eq(status, 404, "2 回目の adminRemoveTimetableJoin は 404（removeJoin 側で吸収する）");
  await appsApi.adminDeleteTimetable(TID);
}

console.log(`ALL PASSED (${passed} checks)`);
