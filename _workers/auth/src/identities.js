// SK Hub Auth（auth.sk-hub.jp）— OAuth の外部 ID → SK Hub Account（sk_uid）の対応表（Cloudflare D1: auth_identities）
//
//   auth_identities(provider, subject, account_uid, email, created_at, updated_at, PRIMARY KEY (provider, subject))
//   ・provider … "google" | "github" | "microsoft" | "line" | "kakao"
//   ・subject  … プロバイダの安定 ID（Google: sub / GitHub: 数値 id の文字列 / Microsoft: oid（無ければ sub） /
//                    LINE: LINE のユーザー ID（U + 32 hex） / Kakao: 会員番号（数字の文字列））
//   ・account_uid … SK Hub Account の UID（accounts/{uid} の uid。変えない。新 Auth の sub になる）
//   ・email … 照合用の小文字だけ（表示用ではない。ログインのたびに最新の値へ更新する）
//
// ・初期化は Step 0 の Firebase Auth エクスポートから行う（users[].localId = account_uid、
//   providerUserInfo[].providerId / rawId = subject、email、emailVerified）
// ・対応表に無い人は自動でアカウントを作らない・メールが同じだけでは自動リンクしない（403 not-linked）
// ・値はすべて引数（bind）で渡し、SQL に埋め込まない

export const AUTH_IDENTITY_COLUMNS = "provider, subject, account_uid, email, created_at, updated_at";

// provider と subject で 1 行。無ければ null
export async function findAuthIdentity(env, provider, subject) {
  if (typeof provider !== "string" || !provider || typeof subject !== "string" || !subject) return null;
  const row = await env.DB.prepare(
    `SELECT ${AUTH_IDENTITY_COLUMNS} FROM auth_identities WHERE provider = ? AND subject = ? LIMIT 1`
  ).bind(provider, subject).first();
  return row || null;
}

// ログインしたときに分かった最新のメール（小文字）に更新する（email が変わったときだけ呼ぶ）
export async function updateAuthIdentityEmail(env, provider, subject, email, now) {
  await env.DB.prepare(
    "UPDATE auth_identities SET email = ?, updated_at = ? WHERE provider = ? AND subject = ?"
  ).bind(String(email || ""), Math.floor(now), provider, subject).run();
}

// ---------- Phase 6 PR 6-11（ログイン手段の一覧・解除） ----------

// その SK Hub Account（account_uid = sk_uid）に繋がっている OAuth のログイン手段（古い順）
//   → [{ provider, email, created_at, updated_at }]（subject は外に出さない）
export async function listAuthIdentitiesByAccountUid(env, accountUid) {
  const res = await env.DB.prepare(
    "SELECT provider, email, created_at, updated_at FROM auth_identities WHERE account_uid = ? ORDER BY created_at ASC"
  ).bind(accountUid).all();
  return (res && Array.isArray(res.results)) ? res.results : [];
}

// provider と account_uid で 1 行（解除の前に「繋がっているか」を確かめる用）
export async function findAuthIdentityByAccountAndProvider(env, provider, accountUid) {
  const row = await env.DB.prepare(
    "SELECT provider, subject, account_uid, email, created_at, updated_at FROM auth_identities WHERE provider = ? AND account_uid = ? LIMIT 1"
  ).bind(provider, accountUid).first();
  return row || null;
}

// その SK Hub Account に繋がっている OAuth のログイン手段の数
export async function countAuthIdentitiesByAccountUid(env, accountUid) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM auth_identities WHERE account_uid = ?"
  ).bind(accountUid).first();
  return Number((row && row.n) || 0);
}

// ---------- Phase 6 PR 6-16（SK Hub ID の新規サインアップの受け皿） ----------

// メールアドレス（小文字）で auth_identities を 1 行。無ければ null
//   ・新規サインアップ（POST /auth/password/signup）とメール変更で、同じメールがほかのログイン手段（Google など）に
//     使われていないかを見るのに使う（同じ人の SK Hub Account が 2 つできないように）
//   ・excludeAccountUid … この account_uid の行は除く（本人のアカウントに繋がっている行は「ほかの手段」ではない）
//   ・対象は OAuth の対応表だけ（auth_identities は 27 行ほど。email の索引は無いが全件走査で足りる）
export async function findAuthIdentityByEmail(env, email, { excludeAccountUid = "" } = {}) {
  const addr = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!addr) return null;
  const res = await env.DB.prepare(
    "SELECT provider, subject, account_uid, email, created_at, updated_at FROM auth_identities WHERE email = ? ORDER BY created_at ASC"
  ).bind(addr).all();
  const rows = (res && Array.isArray(res.results)) ? res.results : [];
  return rows.find((r) => r.account_uid !== excludeAccountUid) || null;
}
