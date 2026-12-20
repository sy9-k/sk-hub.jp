-- SK 系列アダプタ（sk-artichoke）— D1 スキーマ
-- 正キーは SK Hub Account の sk_uid。Artichoke の user_id = 'sk_' + lowercase(sk_uid)。

-- SK 所有のアカウント（Artichoke から見た shadow）。SK に存在するアカウントだけをここに置く。
CREATE TABLE IF NOT EXISTS shadow_accounts (
  id TEXT PRIMARY KEY NOT NULL,        -- Artichoke の user_id = 'sk_' + lowercase(sk_uid)
  account_uid TEXT NOT NULL,           -- SK Hub Account の sk_uid（元の大文字小文字を保つ）
  email TEXT,                          -- 小文字・照合用（任意）
  name TEXT,                           -- 表示名（任意）
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);
-- 同じ sk_uid から別の shadow_id を作らない／同じメールで別 shadow_id を作らない
CREATE UNIQUE INDEX IF NOT EXISTS idx_shadow_accounts_account_uid ON shadow_accounts(account_uid);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shadow_accounts_email ON shadow_accounts(email) WHERE email IS NOT NULL;

-- 1 つの shadow_id に複数の Firebase UID を束ねる（Google の sk_uid と SK Hub ID の identity_uid など）
CREATE TABLE IF NOT EXISTS shadow_firebase_links (
  firebase_uid TEXT PRIMARY KEY NOT NULL,
  shadow_id TEXT NOT NULL REFERENCES shadow_accounts(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shadow_firebase_links_shadow ON shadow_firebase_links(shadow_id);

-- トークンは SHA-256 ハッシュだけを保存する（生トークン・decrypt_key は保存しない）
CREATE TABLE IF NOT EXISTS artichoke_tokens (
  token_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  series_id TEXT NOT NULL DEFAULT 'sk',
  token_hash TEXT NOT NULL,            -- 64 桁 hex (SHA-256 of raw token)
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | active | revoked | expired
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_artichoke_tokens_user ON artichoke_tokens(user_id);

-- /v1/artichoke/data の request_id 重複排除（最小メタのみ・24 時間 TTL）
CREATE TABLE IF NOT EXISTS artichoke_request_dedup (
  request_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  token_id TEXT,
  status TEXT NOT NULL DEFAULT 'processing', -- processing | done
  response_json TEXT,                  -- {"dedup":true,"status":200,"ok":true} のみ（本文・復号データは保存しない）
  response_status INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_artichoke_request_dedup_created ON artichoke_request_dedup(created_at);

-- /v1/storage/* の値（パスは平文、値のみ AES-256-GCM。AAD に user_id と path を束縛）
-- SK の既存データは Firestore accounts/{sk_uid} にあり、ここへ移さない（PLAN.md §7④）。
CREATE TABLE IF NOT EXISTS artichoke_storage (
  user_id TEXT NOT NULL,
  path TEXT NOT NULL,
  value_ciphertext TEXT NOT NULL,      -- "v1." + base64url(iv(12) || ciphertext+tag)
  value_chars INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, path)
);
