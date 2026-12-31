// Phase 5-B: フロントを Cloudflare（data.sk-hub.jp・auth.sk-hub.jp）へ切り替えるときの共通部品（純粋な関数だけ。DOM・ネットワーク・Firebase を持ち込まない）
//  ・切替フラグ DATA_API_ENABLED … false（既定）のあいだは、これまでどおり Cloud Firestore / Firebase Authentication を使う。
//    true にすると、公開系（メンテナンス・SK Share・アクセスチェック・待ちリスト・招待判定）とアカウント基盤（accounts・notices・settings）が
//    data.sk-hub.jp（sk-hub-data）の API を使う。ログインそのものは当面 Firebase のままで、トークンは新 Auth のアクセストークン
//    （auth.sk-hub.jp のセッション）があればそれを、無ければ Firebase の ID トークンを使う（data Worker は dual verify で両方を受け付ける）
//  ・設計: work/sk-hub-phase5b/DESIGN.md・work/sk-hub-phase5c/DESIGN.md・work/sk-hub-phase5d/DESIGN.md・work/sk-hub-phase5d2/DESIGN.md

export const DATA_ORIGIN = "https://data.sk-hub.jp";
export const AUTH_ORIGIN = "https://auth.sk-hub.jp";

// Phase 5-B の切替フラグ（5-E の最終スイッチまでは false のまま。true で並行稼働の確認をする）
export const DATA_API_ENABLED = false;

// Phase 5-C の切替フラグ（SK Study フロント。study/cloud.js・study/org.js・study/org-migrate.js・account/account-page.js の Study 部分）。
//   false のあいだは、これまでどおり Cloud Firestore を使う。true で SK Study が data.sk-hub.jp の /me/study/*・/study/* を使う。
//   5-E の最終スイッチまでは false。ロールバックはこの 1 行を false に戻すだけ
export const STUDY_DATA_API_ENABLED = false;

// Phase 5-D-1 の切替フラグ（SK's Toolbox 同期・MALU・Nagi・LINE のアカウントセンター・時間割の配信・アカウント画面の残り）。
//   false のあいだは、これまでどおり Cloud Firestore を使う。true で data.sk-hub.jp の /me/toolbox/*・/me/malu/*・/me/nagi・/me/timetables・/timetables/* などを使う。
//   管理画面（admin/*）と y-filter コンソールは 5-D-2 の別フラグ。5-E の最終スイッチまでは false。ロールバックはこの 1 行を false に戻すだけ
export const APPS_DATA_API_ENABLED = false;

// Phase 5-D-2 の切替フラグ（管理画面 admin/*。ダッシュボード・お問い合わせ・アカウント・招待・プラン・SK Share・設定・掃除）。
//   false のあいだは、これまでどおり Cloud Firestore を使う。true で admin/* が data.sk-hub.jp の /admin/*・/accounts・/study/* などを使う。
//   5-E の最終スイッチまでは false。ロールバックはこの 1 行を false に戻すだけ
export const ADMIN_DATA_API_ENABLED = false;

// Phase 5-D-2 の切替フラグ（Y-FILTER. の管理コンソール y-filter/console.js）。
//   false のあいだは、これまでどおり Cloud Firestore のリアルタイム購読を使う。true で data.sk-hub.jp の /teams・/devices・/requests・
//   /pairing-codes・/team-invites などを使う（購読の代わりに開いたとき・操作のたび・一定間隔での読み直し）。
//   5-E の最終スイッチまでは false。ロールバックはこの 1 行を false に戻すだけ
export const YFILTER_DATA_API_ENABLED = false;

export function dataUrl(path) {
  return DATA_ORIGIN + (String(path).startsWith("/") ? path : "/" + path);
}

export function authUrl(path) {
  return AUTH_ORIGIN + (String(path).startsWith("/") ? path : "/" + path);
}

// fetch に渡す init を作る（body があるときだけ Content-Type と JSON 本文。token があるときだけ Authorization）
export function requestInit({ method = "GET", body, token, credentials } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = "Bearer " + token;
  const init = { method, headers };
  if (body !== undefined) init.body = JSON.stringify(body);
  if (credentials) init.credentials = credentials;
  return init;
}

// アクセストークンをまだ使えるか（expiresAt はミリ秒。marginMs だけ早めに切らす）
export function isFresh(session, now, marginMs = 30000) {
  return !!(session && typeof session.token === "string" && session.token && Number.isFinite(session.expiresAt) && session.expiresAt - marginMs > now);
}

// /session/exchange・/session/refresh の応答 { access_token, expires_in, uid? } → メモリに持つセッション（生の値は保存しない）
export function sessionFromTokenResponse(json, now) {
  if (!json || typeof json.access_token !== "string" || !json.access_token) return null;
  const ttl = Number(json.expires_in);
  const expiresAt = now + (Number.isFinite(ttl) && ttl > 0 ? ttl : 900) * 1000;
  return { token: json.access_token, expiresAt, uid: typeof json.uid === "string" ? json.uid : "" };
}

// セッションの持ち主と、いまログインしている Firebase ユーザーが同じか（uid が分かるほうだけで比べる）
export function sameUser(session, firebaseUid) {
  if (!session) return false;
  if (!firebaseUid || !session.uid) return true;
  return session.uid === firebaseUid;
}

// data.sk-hub.jp のエラー応答 { error: "<code>" } → status と code（sk/data-…）を持つ Error
//   401 は sk/data-unauthorized、通信できないときは status 0・sk/data-network（呼ぶ側で作る）
export function dataError(status, body) {
  const raw = body && typeof body.error === "string" ? body.error : "";
  const e = new Error(raw || "data-api-" + status);
  e.name = "DataApiError";
  e.status = status;
  e.dataError = raw;
  e.code = raw ? "sk/data-" + raw : (status === 401 ? "sk/data-unauthorized" : "sk/data-failed");
  return e;
}

export function networkError() {
  const e = new Error("network");
  e.name = "DataApiError";
  e.status = 0;
  e.dataError = "";
  e.code = "sk/data-network";
  return e;
}

// GET /authz/invite?product= の応答 { invited, reason?, product } → 画面が使う { ok, reason }
//   reason: not-google（Google 以外のログイン）/ not-invited（招待されていない）
export function inviteResult(json) {
  if (json && json.invited === true) return { ok: true };
  return { ok: false, reason: json && json.reason === "not-google" ? "not-google" : "not-invited" };
}

// /view-pages/:id の応答 → 画面（view.js）が使うページの形（expiresAt などはミリ秒の数値）
export function viewPageFromApi(json) {
  if (!json || typeof json !== "object") return null;
  return {
    title: json.title || "",
    note: json.note || "",
    items: Array.isArray(json.items) ? json.items : [],
    expiresAt: Number.isFinite(json.expiresAt) ? json.expiresAt : null,
    createdAt: Number.isFinite(json.createdAt) ? json.createdAt : null,
    updatedAt: Number.isFinite(json.updatedAt) ? json.updatedAt : null
  };
}
