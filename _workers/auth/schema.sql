-- SK Hub Auth（Cloudflare D1: sk-hub-auth）— スキーマ（土台）
-- 適用: cd _workers/auth && npx wrangler d1 execute sk-hub-auth --file=schema.sql --remote
-- すべて IF NOT EXISTS なので、何度実行しても壊れない。
--
-- 個人情報を最小にする決めごと:
--   ・リフレッシュトークンは生の値を保存しない。SHA-256（16 進 64 桁）だけを持つ
--   ・メールアドレスは照合用の小文字だけ。IP アドレス・User-Agent・ログイン履歴は持たない
--   ・uid は SK Hub Account の UID（accounts/{uid} の UID。変えない）
--
-- 注: hub_identities（SK Hub ID の対応表）の D1 移行は Step 3/6b の ETL で行う（このファイルには含めない）。

CREATE TABLE IF NOT EXISTS auth_sessions (
  sid TEXT PRIMARY KEY NOT NULL,          -- セッション ID（ランダム 16 バイトの base64url。アクセストークンの sid クレームと同じ）
  uid TEXT NOT NULL,                      -- SK Hub Account の UID（accounts/{uid} の UID。変えない）
  refresh_hash TEXT NOT NULL,             -- SHA-256(refresh token) の 16 進 64 桁。生の refresh token は保存しない
  provider TEXT NOT NULL,                 -- login_provider（google / github / microsoft / hub_id / line / kakao / passkey / sso）
  email TEXT NOT NULL DEFAULT '',         -- 小文字
  email_verified INTEGER NOT NULL DEFAULT 0,
  auth_time INTEGER NOT NULL,             -- 元のログイン時刻（秒）
  created_at INTEGER NOT NULL,            -- セッション作成（秒）
  last_refreshed_at INTEGER NOT NULL,     -- 最後に更新（refresh）した時刻（秒）
  expires_at INTEGER NOT NULL,            -- リフレッシュの期限（秒）。更新のたびに延びる
  revoked_at INTEGER                      -- ログアウトした時刻（秒）。NULL なら有効
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_sessions_refresh_hash ON auth_sessions(refresh_hash);

-- 付け替え済み（ローテーション前）のリフレッシュトークンのハッシュ。再利用（盗まれた旧トークンの持ち込み）の検知用
--   ・refresh のたびに、使った旧ハッシュを 1 行残す（生のトークンは保存しない）
--   ・あとから旧ハッシュが持ち込まれたら、同じセッション（sid）を失効させる
--   ・40 日より古い行は付け替えのついでに消す
CREATE TABLE IF NOT EXISTS auth_refresh_history (
  refresh_hash TEXT PRIMARY KEY NOT NULL,   -- 付け替え前の refresh_hash（SHA-256 の 16 進 64 桁）
  sid TEXT NOT NULL,                        -- そのトークンが属していたセッション
  rotated_at INTEGER NOT NULL               -- 付け替えた時刻（秒）
);

CREATE INDEX IF NOT EXISTS idx_auth_refresh_history_sid ON auth_refresh_history(sid);
CREATE INDEX IF NOT EXISTS idx_auth_refresh_history_rotated_at ON auth_refresh_history(rotated_at);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_uid ON auth_sessions(uid);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);

-- SK Hub ID（メール＋パスワード）のパスワードハッシュ。案A（lazy migration。2026-12-30 SK 確定）
--   ・当面は Firebase の accounts:signInWithPassword で照合し、成功したら PBKDF2-HMAC-SHA-256（100,000 回・16 バイト salt・32 バイト導出）でここに保存する
--   ・次回からはこの表だけで照合する（Firebase に問い合わせない）
--   ・uid は SK Hub ID の identity_uid（Firebase Auth のメール＋パスワードの UID。hub_identities/{identity_uid} のキー）。
--     SK Hub Account の sk_uid（accounts/{uid}）とは別で、ログインで使う sk_uid は hub_identities / accounts の規則で引く
--   ・平文のパスワードは保存しない。salt と password_hash は base64url（_workers/artichoke-adapter の shadow_credentials と同じ形式）
CREATE TABLE IF NOT EXISTS auth_credentials (
  uid TEXT PRIMARY KEY NOT NULL,          -- identity_uid（SK Hub ID の Firebase Auth UID）
  email TEXT NOT NULL DEFAULT '',         -- 照合用の小文字アドレス（変更時は updated_at も変える）
  scheme TEXT NOT NULL DEFAULT 'pbkdf2-sha256',  -- ハッシュ方式（いまは pbkdf2-sha256 だけ）
  iterations INTEGER NOT NULL,            -- 100000（Cloudflare Workers の PBKDF2 反復上限）
  salt TEXT NOT NULL,                     -- 16 バイトの乱数（base64url）
  password_hash TEXT NOT NULL,            -- 32 バイトの導出値（base64url）
  source TEXT NOT NULL DEFAULT 'firebase_lazy',  -- 由来（firebase_lazy: Firebase 照合成功時に保存）
  created_at INTEGER NOT NULL,            -- 最初に保存した時刻（秒）
  updated_at INTEGER NOT NULL             -- 最後に更新した時刻（秒）
);

CREATE INDEX IF NOT EXISTS idx_auth_credentials_email ON auth_credentials(email);

-- OAuth（Google / GitHub / Microsoft）の外部 ID → SK Hub Account（account_uid = sk_uid）の対応表
--   ・provider … 'google' | 'github' | 'microsoft'
--   ・subject  … プロバイダの安定 ID（Google: sub / GitHub: 数値 id の文字列 / Microsoft: oid（無ければ sub））
--   ・account_uid … SK Hub Account の UID（accounts/{uid} の uid。変えない。新 Auth の sub になる）
--   ・email … 照合用の小文字（ログインのたびに最新の値へ更新する）
--   ・初期化は Step 0 の Firebase Auth エクスポートから（users[].localId → account_uid、providerUserInfo[].providerId / rawId → subject）
--   ・対応表に無い人は自動でアカウントを作らない・メールが同じだけでは自動リンクしない（403 not-linked）
CREATE TABLE IF NOT EXISTS auth_identities (
  provider TEXT NOT NULL,                 -- 'google' | 'github' | 'microsoft'
  subject TEXT NOT NULL,                  -- プロバイダの安定なユーザー ID
  account_uid TEXT NOT NULL,              -- SK Hub Account の UID（sk_uid）
  email TEXT NOT NULL DEFAULT '',         -- 小文字（照合用）
  created_at INTEGER NOT NULL,            -- 最初に登録した時刻（秒）
  updated_at INTEGER NOT NULL,            -- 最後に更新した時刻（秒）
  PRIMARY KEY (provider, subject)
);

CREATE INDEX IF NOT EXISTS idx_auth_identities_account_uid ON auth_identities(account_uid);
