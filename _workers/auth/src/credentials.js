// SK Hub Auth（auth.sk-hub.jp）— SK Hub ID のパスワード資格情報（Cloudflare D1: sk-hub-auth の auth_credentials テーブル）
//
// ・uid … SK Hub ID の identity_uid（Firebase Auth のメール＋パスワードの UID。hub_identities/{identity_uid} のキー）
//          SK Hub Account の sk_uid とは別（連携しているときは hub_identities の規則で sk_uid を引く）
// ・email … 照合用の小文字だけ（index で引く）
// ・password_hash … PBKDF2-HMAC-SHA-256 の導出値（password.js）。平文は保存しない
// ・source … 由来・状態。
//   firebase_lazy   … Firebase の signInWithPassword で照合できたときに保存したもの（メール確認済み）
//   signup_pending  … 新規サインアップ（POST /auth/password/signup）直後。メール未確認。このあいだはログインさせない
//   signup          … メール確認（POST /auth/email/verify）が済んだ新規サインアップ
// ・値はすべて引数（bind）で渡し、SQL に埋め込まない

export const CREDENTIAL_SOURCE_FIREBASE_LAZY = "firebase_lazy";
export const CREDENTIAL_SOURCE_SIGNUP_PENDING = "signup_pending";
export const CREDENTIAL_SOURCE_SIGNUP = "signup";

const CREDENTIAL_COLUMNS = "uid, email, scheme, iterations, salt, password_hash, source, created_at, updated_at";

// メール（小文字）で 1 行。無ければ null
export async function findCredentialByEmail(env, email) {
  const row = await env.DB.prepare(
    `SELECT ${CREDENTIAL_COLUMNS} FROM auth_credentials WHERE email = ? LIMIT 1`
  ).bind(email).first();
  return row || null;
}

// identity_uid で 1 行。無ければ null
export async function findCredentialByUid(env, uid) {
  const row = await env.DB.prepare(
    `SELECT ${CREDENTIAL_COLUMNS} FROM auth_credentials WHERE uid = ? LIMIT 1`
  ).bind(uid).first();
  return row || null;
}

// 保存の文（1 本の prepared statement）。単独で run() するほか、ほかの文と env.DB.batch([...]) にまとめるときにも使う
//   ＊auth_credentials の列・衝突時の更新を変えるときはここだけを直す
export function credentialUpsertStatement(env, {
  uid, email, scheme, iterations, salt, passwordHash, source = CREDENTIAL_SOURCE_FIREBASE_LAZY, now
}) {
  return env.DB.prepare(
    "INSERT INTO auth_credentials (uid, email, scheme, iterations, salt, password_hash, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
    "ON CONFLICT(uid) DO UPDATE SET email = excluded.email, scheme = excluded.scheme, iterations = excluded.iterations, " +
    "salt = excluded.salt, password_hash = excluded.password_hash, source = excluded.source, updated_at = excluded.updated_at"
  ).bind(
    uid, email, scheme, Math.floor(iterations), salt, passwordHash, source, Math.floor(now), Math.floor(now)
  );
}

// 保存（同じ uid の行があればハッシュを置き換える。created_at は残す）
export async function saveCredential(env, record) {
  await credentialUpsertStatement(env, record).run();
}
