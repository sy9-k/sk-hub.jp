// node --experimental-sqlite assets/hub/apps-api.test.mjs
// Phase 5-D-1: アプリ系フロント（Toolbox 同期・MALU・Nagi・LINE のアカウントセンター・時間割の配信・アカウント画面の残り）の
//   data.sk-hub.jp 切替のテスト。
// ・node:sqlite の :memory: D1 シム＋メモリのレート制限で、実際の _workers/hub-data の API を呼ぶ（外部通信なし）
// ・dual verify の JWKS は globalThis.fetch を差し替えて返す（study/api.test.mjs と同じ方式。使い捨て鍵だけ）
// ・テストデータはすべて架空（uid・メール・名前はこのファイルの中だけ）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../../_workers/hub-data/src/worker.js";
import { matchPhase4dRoute } from "../../_workers/hub-data/src/routes4d.js";
import { signJwt, publicJwksList } from "../../_workers/auth/src/jwt.js";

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

// ---------- 1. 切替フラグ・入り口（既定は OFF・Firestore と新 API の両方を持つ） ----------
{
  const core = readFileSync(join(repo, "assets/hub/data-api-core.js"), "utf8");
  ok("APPS_DATA_API_ENABLED の既定は false", /export const APPS_DATA_API_ENABLED = false;/.test(core));
  const dapiSrc = readFileSync(join(repo, "assets/hub/data-api.js"), "utf8");
  ok("data-api.js は APPS_DATA_API_ENABLED を再輸出する", dapiSrc.includes("APPS_DATA_API_ENABLED"));
  ok("data-api.js は auth:true の共通クライアントを持つ", dapiSrc.includes("export async function dataRequest"));

  const files = {
    "toolbox/shared/sync-core.js": ["APPS_DATA_API_ENABLED", "apiAccountState", "createSyncCoreApi"],
    "toolbox/shared/sync-core-api.js": ["export function createSyncCoreApi", "export const LIMITS", "getToolboxDoc"],
    "toolbox/shared/line-account.js": ["readMyAccount"],
    "assets/hub/sk-memo-sync.js": ["APPS_DATA_API_ENABLED", "dataApiBackend"],
    "dictionary/account.js": ["APPS_DATA_API_ENABLED", "listMaluWords", "setMaluHistorySync"],
    "nagi/account.js": ["APPS_DATA_API_ENABLED", "getNagi", "putNagi"],
    "line/center.js": ["APPS_DATA_API_ENABLED", "listNotices", "readMyAccount"],
    "toolbox/timetable/share.js": ["APPS_DATA_API_ENABLED", "adminPutTimetable", "getTimetableInvite"],
    "account/account-page.js": ["APPS_DATA_API_ENABLED", "wipeToolbox", "listMyTeams"]
  };
  for (const [rel, needles] of Object.entries(files)) {
    const src = readFileSync(join(repo, rel), "utf8");
    for (const n of needles) ok(rel + " に " + n + " がある", src.includes(n));
  }
  // ロールバックできる（Firestore のコードパスが残っている）
  ok("sync-core.js は Firestore のトランザクションの経路を残す", readFileSync(join(repo, "toolbox/shared/sync-core.js"), "utf8").includes("runTransaction(db"));
  ok("dictionary/account.js は Firestore の単語帳の経路を残す", readFileSync(join(repo, "dictionary/account.js"), "utf8").includes("fs.onSnapshot(fs.collection(hub.db, \"accounts\", user.uid, \"maluWords\")"));
  ok("nagi/account.js は Firestore の経路を残す", readFileSync(join(repo, "nagi/account.js"), "utf8").includes("fs.doc(hub.db, \"accounts\", user.uid, \"nagi\", \"data\")"));
  ok("timetable/share.js は Firestore の配信の経路を残す", readFileSync(join(repo, "toolbox/timetable/share.js"), "utf8").includes("batch.set(doc(db, \"timetables\", id)"));
  ok("account-page.js は Firestore の削除の経路を残す", readFileSync(join(repo, "account/account-page.js"), "utf8").includes("getDocs(collection(db, \"accounts\", uid, \"maluWords\"))"));
  ok("line-account.js は Firestore を直接読まなくなった（readMyAccount 経由）", !readFileSync(join(repo, "toolbox/shared/line-account.js"), "utf8").includes("firebase-firestore.js"));
  ok("account.js は readMyAccount を輸出する", /export async function readMyAccount/.test(readFileSync(join(repo, "assets/hub/account.js"), "utf8")));
  ok("account.js の readMyAccount は APPS_DATA_API_ENABLED でも新 API を読む", readFileSync(join(repo, "assets/hub/account.js"), "utf8").includes("DATA_API_ENABLED || APPS_DATA_API_ENABLED"));
  const naming = readFileSync(join(repo, "toolbox/naming/index.html"), "utf8");
  ok("naming/index.html に DATA_API の切替（既定 false）がある", naming.includes("var DATA_API = false;") && naming.includes("https://data.sk-hub.jp/contacts"));
  // Toolbox の Service Worker は新モジュール sync-core-api.js を事前キャッシュに入れる（study/sw.js と同じ扱い）
  for (const sw of ["toolbox/sw.js", "toolbox/todo/sw.js", "toolbox/timetable/sw.js"]) {
    ok(sw + " は /toolbox/shared/sync-core-api.js をキャッシュ対象に入れている", readFileSync(join(repo, sw), "utf8").includes("'/toolbox/shared/sync-core-api.js'"));
  }
}

// 動的 import
const coreFlags = await import("./data-api-core.js");
const dapi = await import("./data-api.js");
const appsApi = await import("./apps-api.js");
const { createSyncCoreApi } = await import("../../toolbox/shared/sync-core-api.js");
eq(coreFlags.APPS_DATA_API_ENABLED, false, "APPS_DATA_API_ENABLED（読んだ値）は false");
eq(dapi.APPS_DATA_API_ENABLED, false, "data-api.js から見た値も false");

// ---------- 2. 契約: apps-api.js が呼ぶ経路が Worker に実在する ----------
{
  const src = readFileSync(join(here, "apps-api.js"), "utf8");
  const found = new Set();
  for (const m of src.matchAll(/["`](\/(?:me|admin|teams|team-invites|devices|authz|timetables|timetable-invites)\/[^"`]*)["`]/g)) {
    let t = m[1];
    for (let i = 0; i < 4; i++) t = t.replace(/\$\{[^{}]*\}/g, "x1");
    if (t.includes("${")) continue;
    t = t.split("?")[0].replace(/\/$/, "");
    found.add(t);
  }
  ok("apps-api.js から経路を抽出できた", found.size >= 20, found.size);
  const workerSrc = readFileSync(join(repo, "_workers/hub-data/src/worker.js"), "utf8");
  for (const p of found) {
    const r = matchPhase4dRoute(p);
    if (r) { ok("Phase 4-D の経路にある: " + p, r.methods.length > 0, p); continue; }
    ok("worker.js の経路にある: " + p, workerSrc.includes(`"${p}"`), p);
  }
  const pairs = [
    ["GET", "/me/account"], ["GET", "/me/notices"], ["POST", "/me/notices/seen"], ["GET", "/authz/developer"],
    ["GET", "/me/toolbox"], ["GET", "/me/toolbox/key"], ["PUT", "/me/toolbox/key"], ["DELETE", "/me/toolbox"], ["DELETE", "/me/toolbox/memo"],
    ["GET", "/me/malu/words"], ["PUT", "/me/malu/words/x1"], ["DELETE", "/me/malu/words/x1"], ["GET", "/me/malu/history"], ["PUT", "/me/malu/history"], ["DELETE", "/me/malu/history"],
    ["GET", "/me/nagi"], ["PUT", "/me/nagi"], ["DELETE", "/me/nagi"],
    ["GET", "/me/timetables"], ["GET", "/timetable-invites/x1"], ["GET", "/me/timetable-inbox"], ["DELETE", "/me/timetable-inbox"], ["POST", "/me/timetable-inbox/join"],
    ["GET", "/me/timetable-joins"], ["POST", "/timetables/x1/join"], ["DELETE", "/timetables/x1/join"],
    ["GET", "/admin/timetables/x1"], ["PUT", "/admin/timetables/x1"], ["DELETE", "/admin/timetables/x1"],
    ["GET", "/admin/timetable-invites"], ["POST", "/admin/timetable-invites"], ["DELETE", "/admin/timetable-invites/x1"],
    ["GET", "/admin/timetables/x1/joins"], ["DELETE", "/admin/timetables/x1/joins/x1"],
    ["GET", "/teams"], ["GET", "/devices"], ["GET", "/teams/x1/backups"], ["POST", "/teams/x1/leave"], ["DELETE", "/teams/x1"], ["PATCH", "/me/account"]
  ];
  for (const [m, p] of pairs) {
    const r = matchPhase4dRoute(p);
    const inWorker = (r && r.methods.includes(m)) || (p === "/me/account" && ["GET", "PATCH", "DELETE", "POST"].includes(m))
      || (p === "/me/notices" && m === "GET") || (p === "/me/notices/seen" && m === "POST") || (p === "/authz/developer" && m === "GET");
    ok(`${m} ${p} が Worker にある`, !!inWorker, r && r.methods);
  }
  // Worker 側の Phase 5-D-1 の追加（2 経路）
  ok("timetable.js に handleGetTimetableInvite がある", readFileSync(join(repo, "_workers/hub-data/src/timetable.js"), "utf8").includes("export async function handleGetTimetableInvite"));
  ok("accounts.js に validateServicesPatch がある", readFileSync(join(repo, "_workers/hub-data/src/accounts.js"), "utf8").includes("export function validateServicesPatch"));
  ok("sync-core.js は LIMITS を sync-core-api.js から再輸出する", readFileSync(join(repo, "toolbox/shared/sync-core.js"), "utf8").includes("export { APP_KEYS, LIMITS }"));
}

// ---------- 3. 小物のユニット ----------
{
  const all = new Uint8Array(256).map((_, i) => i);
  const b64 = appsApi.bytesToB64(all);
  eq([...appsApi.b64ToBytes(b64)], [...all], "bytesToB64 → b64ToBytes で全バイトが一致（無劣化）");
  eq(appsApi.bytesToB64(new Uint8Array([0, 255, 128])), "AP+A", "base64 は標準形式（+/）");
  const e1 = { name: "DataApiError", status: 409, dataError: "too-many" };
  ok("isDataError は dataError で見分ける", appsApi.isDataError(e1, "too-many") && !appsApi.isDataError(e1, "not-found"));
  ok("isDataError は DataApiError でないものを弾く", !appsApi.isDataError(new Error("x"), "too-many"));
  eq(appsApi.dataReason(e1), "too-many", "dataReason");
}

// ---------- 4. 実 Worker との結合テスト（:memory: D1） ----------
const schemaSql = readFileSync(join(repo, "_workers/hub-data/schema.sql"), "utf8");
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
const NOW = Date.now();
const run = (sql, ...p) => db.raw.prepare(sql).run(...p.map(norm));

const U = { u1: "u-uid-1", u2: "u-uid-2", u3: "u-uid-3", dev: "dev-uid-1", app: "u-uid-app" };
const E = { u1: "u1@example.com", u2: "u2@example.com", u3: "u3@example.com", dev: "dev@example.com", app: "app@example.com" };
function esPayload(sub, email, over = {}) {
  const n = Math.floor(Date.now() / 1000);
  return { iss: "https://auth.sk-hub.jp", aud: "sk-hub", sub, iat: n, exp: n + 900, auth_time: n, token_use: "access", sid: "sid-1", email, email_verified: true, login_provider: "google", ...over };
}
const TOK = {};
for (const k of ["u1", "u2", "dev", "app"]) TOK[k] = await signJwt(authJwkEnv, esPayload(U[k], E[k]));
// u3 は LINE ログイン（メールなし・Google でない）
TOK.u3 = await signJwt(authJwkEnv, esPayload(U.u3, "", { login_provider: "line", email_verified: false, email: "" }));

{
  run("INSERT INTO config_developers (id, uids_json) VALUES (1, ?)", JSON.stringify([U.dev]));
  const svc = (o) => JSON.stringify(o);
  run("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at, region, services_json) VALUES (?, '2026-10-14', ?, ?, 'jp', ?)", U.u1, NOW, NOW, svc({ toolbox: { connectedAt: NOW }, malu: { connectedAt: NOW }, nagi: { connectedAt: NOW } }));
  run("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at, region, services_json) VALUES (?, '2026-10-14', ?, ?, 'jp', ?)", U.u2, NOW, NOW, svc({ malu: { connectedAt: NOW } }));
  run("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at, region, services_json) VALUES (?, '2026-10-14', ?, ?, 'jp', NULL)", U.u3, NOW, NOW);
  run("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at, region, services_json) VALUES (?, '2026-10-14', ?, ?, 'jp', NULL)", U.dev, NOW, NOW);
  run("INSERT INTO accounts (uid, terms_version, terms_agreed_at, created_at, region, services_json) VALUES (?, '2026-10-14', ?, ?, 'jp', ?)", U.app, NOW, NOW, svc({ toolbox: { connectedAt: NOW }, malu: { connectedAt: NOW }, nagi: { connectedAt: NOW } }));
}
const env = { DB: db, RATE_LIMIT: limiter, AUTH_JWKS_URL, FIREBASE_JWKS_URL, FIREBASE_PROJECT: PROJECT, INTERNAL_KEY: "test-internal-key" };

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

// ---- 4-1. アカウント・お知らせ・開発者判定 ----
{
  as("u1");
  const acc = await appsApi.getAccount();
  ok("getAccount: services に toolbox・malu・nagi", !!(acc.services.toolbox && acc.services.malu && acc.services.nagi));
  eq(acc.termsVersion, "2026-10-14", "getAccount: termsVersion");
  eq(await appsApi.isDeveloper(), false, "isDeveloper（一般のユーザーは false）");
  as("dev");
  eq(await appsApi.isDeveloper(), true, "isDeveloper（config_developers に居る）");

  run("INSERT INTO notices (uid, notice_id, kind, title, body, created_at) VALUES (?, 'n1', 'info', 'お知らせ1', '本文1', ?)", U.u1, NOW - 5000);
  run("INSERT INTO notices (uid, notice_id, kind, title, body, created_at) VALUES (?, 'n2', 'reply', 'お知らせ2', '本文2', ?)", U.u1, NOW - 1000);
  as("u1");
  const ns = await appsApi.listNotices(30);
  eq(ns.notices.length, 2, "listNotices: 2 件");
  eq(ns.notices[0].id, "n2", "listNotices: 新しい順");
  eq(ns.unread, 2, "listNotices: 未読 2");
  await appsApi.markNoticesSeen();
  as("u1");
  eq((await appsApi.listNotices(30)).unread, 0, "markNoticesSeen → 未読 0");
}

// ---- 4-2. MALU（単語帳・検索履歴・historySync）----
{
  as("u1");
  eq((await appsApi.listMaluWords()).length, 0, "listMaluWords: 最初は空");
  const w = await appsApi.putMaluWord("word-1", { word: "사과", dictionary: "krja" });
  ok(w && w.word === "사과" && typeof w.addedAt === "number", "putMaluWord: 作成（addedAt はサーバ時刻の ms）");
  eq((await appsApi.listMaluWords()).length, 1, "listMaluWords: 1 語");
  eq(await appsApi.getMaluHistory(), null, "getMaluHistory: 最初は null");
  await rejects(appsApi.putMaluHistory({ items: [{ term: "사과", dictionaryKey: "krja", timestamp: NOW }], clearedAt: 0 }), (e) => e.dataError === "history-sync-off", "historySync off は 403 history-sync-off");
  const acc1 = await appsApi.setMaluHistorySync(true);
  ok(acc1.services.malu.historySync === true && !!acc1.services.malu.connectedAt, "setMaluHistorySync(true): connectedAt を保ったまま historySync が付く");
  eq((await appsApi.getAccount()).services.malu.historySync, true, "historySync が保存された");
  const h = await appsApi.putMaluHistory({ items: [{ term: "사과", dictionaryKey: "krja", timestamp: NOW }], clearedAt: 0 });
  eq(h.items.length, 1, "putMaluHistory");
  eq((await appsApi.getMaluHistory()).items[0].term, "사과", "getMaluHistory");
  await appsApi.deleteMaluHistory();
  eq(await appsApi.getMaluHistory(), null, "deleteMaluHistory");
  await appsApi.deleteMaluWord("word-1");
  eq((await appsApi.listMaluWords()).length, 0, "deleteMaluWord");

  // services の検証（PATCH /me/account の Phase 5-D-1 追加分）
  await rejects(dapi.dataRequest("/me/account", { method: "PATCH", auth: true, body: { services: { nagi: { historySync: true } } } }), (e) => e.status === 400 && e.dataError === "invalid-services", "services: malu 以外は 400 invalid-services");
  await rejects(dapi.dataRequest("/me/account", { method: "PATCH", auth: true, body: { services: { malu: { historySync: "yes" } } } }), (e) => e.status === 400 && e.dataError === "invalid-services", "services: 真偽でない値は 400 invalid-services");
  await rejects(dapi.dataRequest("/me/account", { method: "PATCH", auth: true, body: { services: { malu: {} } } }), (e) => e.status === 400 && e.dataError === "invalid-services", "services: 空のオブジェクトは 400 invalid-services");
  as("u3");
  await rejects(dapi.dataRequest("/me/account", { method: "PATCH", auth: true, body: { services: { malu: { historySync: true } } } }), (e) => e.status === 400 && e.dataError === "not-connected", "services: 接続していないサービスは 400 not-connected");
}

// ---- 4-3. Nagi ----
{
  as("u1");
  eq(await appsApi.getNagi(), null, "getNagi: 最初は null");
  const n = await appsApi.putNagi({ sessions: [{ i: "s1", s: NOW - 60000, m: 25 }], goal: 60, goalUpdatedAt: NOW });
  eq(n.goal, 60, "putNagi: goal");
  eq((await appsApi.getNagi()).sessions.length, 1, "getNagi: sessions");
  await rejects(appsApi.putNagi({ sessions: [], goal: 5, goalUpdatedAt: NOW }), (e) => e.dataError === "invalid-goal", "putNagi: goal が範囲外なら 400 invalid-goal");
  await appsApi.deleteNagi();
  eq(await appsApi.getNagi(), null, "deleteNagi");
}

// ---- 4-4. 暗号のまま同期（sync-core-api.js × 実 Worker × :memory: D1）----
function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}
{
  const seenHints = [];
  const hub = {
    accountUsable: (a) => !!a && a.termsVersion === "2026-10-14" && (!a.region || a.region === "jp"),
    isConnected: (a, k) => !!(a && a.services && a.services[k]),
    rememberAccount: () => {},
    setUnreadHint: (n) => { seenHints.push(n); }
  };
  const current = { uid: null };
  const currentUser = async () => (current.uid ? { uid: current.uid } : null);
  const coreA = createSyncCoreApi({ currentUser, hub, api: appsApi });

  const storageA = memoryStorage();
  globalThis.localStorage = storageA;
  as("u1"); current.uid = U.u1;

  let st = await coreA.accountState();
  eq(st.status, "ready", "accountState: toolbox 接続済みは ready");
  eq(st.hasKey, false, "accountState: キーはまだ無い");
  const k = await coreA.createKey("passphrase-A-1");
  ok(k.uid === U.u1 && typeof k.key === "string" && k.keyId.length === 16, "createKey: 鍵（base64）と keyId");
  await rejects(coreA.createKey("again"), (e) => e.code === "exists", "createKey: 二度目は exists");
  await rejects(coreA.unlock("wrong-pass"), (e) => e.code === "wrong", "unlock: 合わないパスフレーズは wrong");
  const unlocked = await coreA.unlock("passphrase-A-1");
  eq(unlocked.keyId, k.keyId, "unlock: 同じ keyId");

  // 送った暗号文は base64 の文字列で、サーバは復号しない（中身が平文で出ていない）
  storageA.setItem("sk_todo", JSON.stringify({ lists: [{ id: "l1", name: "リスト" }], tasks: [{ id: "t1", text: "数学の宿題" }] }));
  const cfgA = { uid: U.u1, key: k.key, keyId: k.keyId, base: {} };
  const r1 = await coreA.syncApps(cfgA, ["todo"]);
  eq(r1.results.todo, "pushed", "syncApps: 最初は pushed");
  const remoteDoc = await appsApi.getToolboxDoc("todo");
  ok(remoteDoc && typeof remoteDoc.iv === "string" && typeof remoteDoc.data === "string" && remoteDoc.k === k.keyId, "リモートは base64 の iv・data と keyId");
  ok(!remoteDoc.data.includes("数学"), "暗号文に平文は入っていない");
  const r1b = await coreA.syncApps(cfgA, ["todo"]);
  eq(r1b.results.todo, "same", "syncApps: 2 回目は same");

  // 別の端末（storage B）で解錠して受け取る
  const storageB = memoryStorage();
  globalThis.localStorage = storageB;
  const coreB = createSyncCoreApi({ currentUser, hub, api: appsApi });
  const kB = await coreB.unlock("passphrase-A-1");
  const cfgB = { uid: U.u1, key: kB.key, keyId: kB.keyId, base: {} };
  const r2 = await coreB.syncApps(cfgB, ["todo"]);
  eq(r2.results.todo, "pulled", "端末 B: pulled");
  eq(JSON.parse(storageB.getItem("sk_todo")).tasks[0].text, "数学の宿題", "端末 B にタスクが届いた");

  // B で足して送る → A が受け取る
  storageB.setItem("sk_todo", JSON.stringify({ lists: [{ id: "l1", name: "リスト" }], tasks: [{ id: "t1", text: "数学の宿題" }, { id: "t2", text: "英語の宿題" }] }));
  eq((await coreB.syncApps(cfgB, ["todo"])).results.todo, "pushed", "端末 B: pushed");
  globalThis.localStorage = storageA;
  const r3 = await coreA.syncApps(cfgA, ["todo"]);
  eq(r3.results.todo, "pulled", "端末 A: pulled（B のタスクが届く）");
  eq(JSON.parse(storageA.getItem("sk_todo")).tasks.length, 2, "端末 A に 2 件そろった");

  // 鍵が作り直されていたら key-changed
  await rejects(coreA.syncApps({ uid: U.u1, key: k.key, keyId: "0000000000000000", base: {} }, ["todo"]), (e) => e.code === "key-changed", "別の鍵の keyId では key-changed");

  // 送ったあとに別の端末の書き込みが入っていたら、読み直してまとめ直す（verify の再読で 1 回だけ食い違わせる）
  let reads = 0, injected = false;
  const flaky = {
    ...appsApi,
    async getToolboxDoc(id) {
      const v = await appsApi.getToolboxDoc(id);
      if (id === "countdown" && ++reads === 2 && !injected) { injected = true; return { ...v, iv: "AAAAAAAAAAAAAAAA", data: "BBBB" }; }
      return v;
    }
  };
  const coreF = createSyncCoreApi({ currentUser, hub, api: flaky });
  storageA.setItem("sk_countdown", JSON.stringify({ events: [{ id: "e1", title: "テスト", at: NOW + 86400000 }] }));
  const cfgF = { uid: U.u1, key: k.key, keyId: k.keyId, base: {} };
  const rF = await coreF.syncApps(cfgF, ["countdown"]);
  eq(rF.results.countdown, "pushed", "食い違い（別の端末の書き込み）があっても読み直して pushed");
  ok(injected && reads >= 3, "確かめの再読で食い違って読み直した", { reads, injected });
  eq(JSON.parse(storageA.getItem("sk_countdown")).events[0].title, "テスト", "端末のデータは残る");

  // お知らせ: noticesSeenAt より新しいものだけが items に入る
  run("UPDATE accounts SET notices_seen_at = ? WHERE uid = ?", NOW - 2000, U.u1);
  const nres = await coreF.notices();
  eq(nres.items.length, 1, "notices: 開いた印より新しい 1 件だけ");
  eq(nres.items[0].id, "n2", "notices: 新しいお知らせ");
  eq(nres.unread, 1, "notices: 未読 1");
  eq(seenHints[seenHints.length - 1], 1, "setUnreadHint に未読数が渡る");

  // 他の人には見えない
  as("app"); current.uid = U.app;
  eq(await appsApi.getToolboxDoc("todo"), null, "他のアカウントからは見えない");
  // wipe で全部消える
  as("u1"); current.uid = U.u1;
  await coreA.wipe();
  eq(await appsApi.getToolboxDoc("todo"), null, "wipe で暗号文が消える");
  eq(await appsApi.getToolboxDoc("key"), null, "wipe で鍵も消える");
  eq(await coreA.accountState().then((s) => s.hasKey), false, "wipe 後は hasKey false");
}

// ---- 4-5. 時間割の配信（開発者 → 受け取る人 → 招待コード） ----
{
  const TID = "tid-0123456789abcd";
  as("dev");
  eq(await appsApi.isDeveloper(), true, "isDeveloper（配信する人）");
  const put = await appsApi.adminPutTimetable(TID, { title: "高1の時間割", json: "{\"mon\":[\"国語\"]}", emails: ["u1@example.com", "u2@example.com"] });
  eq(put.members.length, 2, "adminPutTimetable: 配信先 2 人");
  as("u1");
  const mine = await appsApi.listMyTimetables();
  eq(mine.length, 1, "listMyTimetables: メールあてで 1 件届く");
  eq(mine[0].title, "高1の時間割", "listMyTimetables: タイトル");
  as("u3");
  eq((await appsApi.listMyTimetables()).length, 0, "listMyTimetables: 別の人は届かない");
  eq(await appsApi.getMyTimetableInbox(), null, "getMyTimetableInbox: Google でない人は null（403 を吸収）");

  as("dev");
  const inv = await appsApi.adminCreateTimetableInvite({ tid: TID, title: "高1の時間割", days: 7 });
  const CODE = inv.code;
  ok(typeof CODE === "string" && CODE.length === 8, "adminCreateTimetableInvite: 8 文字のコード");
  eq((await appsApi.adminListTimetableInvites(TID)).length, 1, "adminListTimetableInvites: 1 件");
  // 期限切れ・不明なコード
  run("INSERT INTO timetable_invites (code, tid, title, owner_uid, expires_at, created_at) VALUES ('ZZZZZZZZ', ?, '古い', ?, ?, ?)", TID, U.dev, NOW - 1, NOW - 86400000);
  as("u2");
  await rejects(appsApi.joinTimetableByCode({ code: "ZZZZZZZZ", name: "生徒2", photo: "", color: "" }), (e) => e.dataError === "invite-expired", "期限切れの招待コードは 409 invite-expired");
  eq(await appsApi.getTimetableInvite("ZZZZZZZZ").then((x) => x.title), "古い", "getTimetableInvite: 期限切れでも見本は返る");
  eq(await appsApi.getTimetableInvite("NOSUCH99"), null, "getTimetableInvite: 無いコードは null");
  eq(await appsApi.getTimetableInvite("ab"), null, "getTimetableInvite: 形が違えば null");
  // 招待コードで参加（u2 は Google ログイン＋メール確認済み）
  const joined = await appsApi.joinTimetableByCode({ code: CODE, name: "生徒2", photo: "https://example.com/a.png", color: "#334155" });
  eq(joined.tid, TID, "joinTimetableByCode: 参加した tid");
  const inbox = await appsApi.getMyTimetableInbox();
  ok(inbox && inbox.tids.includes(TID), "getMyTimetableInbox: tids に tid が入る");
  eq((await appsApi.listMyTimetableJoins()).length, 1, "listMyTimetableJoins: 1 件");
  // 参加した人は一覧にも届く
  as("u2");
  ok((await appsApi.listMyTimetables()).some((t) => t.tid === TID), "listMyTimetables: 参加した分も届く");
  // Google でない人（u3）は招待コードで参加できない（4-D の認可）
  as("u3");
  await rejects(appsApi.joinTimetableByCode({ code: CODE, name: "生徒3", photo: "", color: "" }), (e) => e.status === 403 && e.dataError === "forbidden", "Google でない人は招待コードで参加できない");
  // メールの配信先（u1）が名前とアイコンを出す
  as("u1");
  const self = await appsApi.joinTimetableByEmail(TID, { name: "生徒1", photo: "", color: "" });
  eq(self.join.name, "生徒1", "joinTimetableByEmail: 名前が入る");
  as("u3");
  await rejects(appsApi.joinTimetableByEmail(TID, { name: "生徒3", photo: "", color: "" }), (e) => e.status === 403, "配信先でない人は joinTimetableByEmail 403");
  // 開発者の一覧・削除
  as("dev");
  eq((await appsApi.adminGetTimetable(TID)).members.length, 2, "adminGetTimetable: 配信先 2 人");
  eq((await appsApi.adminListTimetableJoins(TID)).length, 2, "adminListTimetableJoins: u1・u2");
  await appsApi.adminRemoveTimetableJoin(TID, U.u2);
  eq((await appsApi.adminListTimetableJoins(TID)).length, 1, "adminRemoveTimetableJoin: u2 を外す");
  await appsApi.adminPutTimetable(TID, { title: "高1の時間割", json: "{}", emails: ["u2@example.com"] });
  as("u1");
  eq((await appsApi.getMyTimetableInbox()).tids.includes(TID), false, "配信先から外れると受け取り箱の tids から消える");
  // u1 は参加者（joins）としても残っているので、 remove されて初めて届かなくなる
  ok((await appsApi.listMyTimetables()).some((t) => t.tid === TID), "参加者（joins）としてはまだ届く（4-D の仕様）");
  as("dev");
  await appsApi.adminRemoveTimetableJoin(TID, U.u1);
  as("u1");
  eq((await appsApi.listMyTimetables()).length, 0, "参加者からも外すと届かなくなる");
  as("dev");
  await appsApi.adminDeleteTimetable(TID);
  eq((await appsApi.adminListTimetableInvites(TID)).length, 0, "adminDeleteTimetable: 招待コードも消える");
  as("u1");
  await rejects(appsApi.adminPutTimetable(TID, { title: "x", json: "{}" }), (e) => e.status === 403 && e.dataError === "not-developer", "開発者でない人は配信できない");
}

// ---- 4-6. アカウント画面の残り（管理グループ・端末・バックアップ） ----
{
  run("INSERT INTO teams (team_id, owner_uid, created_at) VALUES (?, ?, ?)", U.u1, U.u1, NOW);
  run("INSERT INTO teams (team_id, owner_uid, created_at) VALUES ('team-x', 'other-owner', ?)", NOW);
  run("INSERT INTO team_members (team_id, uid, email, name, joined_at) VALUES ('team-x', ?, ?, '共同', ?)", U.u1, E.u1, NOW);
  run("INSERT INTO devices (device_id, owner_uid, pairing_code, name, paired_at, mode, settings_json) VALUES ('dev-1', ?, 'ABCDEFGH', 'PC1', ?, 'managed', '{\"allowList\":[]}')", U.u1, NOW);
  run("INSERT INTO team_backups (team_id, device_id, device_name, settings_json, saved_at) VALUES (?, 'dev-1', 'PC1', '{\"a\":1}', ?)", U.u1, NOW);
  as("u1");
  const teams = await appsApi.listMyTeams();
  eq(teams.length, 2, "listMyTeams: 自分のグループ＋共同管理者のグループ");
  eq((await appsApi.listMyDevices()).length, 1, "listMyDevices: 自分の端末 1 台");
  const bk = await appsApi.listTeamBackups(U.u1);
  eq(bk.length, 1, "listTeamBackups: 1 件");
  eq(bk[0].deviceId, "dev-1", "listTeamBackups: deviceId");
  await appsApi.leaveTeam("team-x");
  eq((await appsApi.listMyTeams()).length, 1, "leaveTeam: 共同管理者のグループから抜けた");
  await appsApi.deleteTeam(U.u1);
  eq((await appsApi.listMyTeams()).length, 0, "deleteTeam: 自分のグループが消えた");
  eq((await appsApi.listMyDevices()).length, 0, "deleteTeam: 端末も一緒に消える");
  await rejects(appsApi.listTeamBackups(U.u2), (e) => e.status === 403, "listTeamBackups: グループが無い人は 403（画面は catch して空にする）");
}

console.log("ALL PASSED (" + passed + " checks)");
