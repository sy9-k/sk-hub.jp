// SK Hub Auth（auth.sk-hub.jp）— OAuth の外部 ID → SK Hub Account（sk_uid）の対応表（Cloudflare D1: auth_identities）
//
//   auth_identities(provider, subject, account_uid, email, created_at, updated_at, PRIMARY KEY (provider, subject))
//   ・provider … "google" | "github" | "microsoft"
//   ・subject  … プロバイダの安定 ID（Google: sub / GitHub: 数値 id の文字列 / Microsoft: oid（無ければ sub））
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
