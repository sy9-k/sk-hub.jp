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
CREATE INDEX IF NOT EXISTS idx_auth_sessions_uid ON auth_sessions(uid);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);
