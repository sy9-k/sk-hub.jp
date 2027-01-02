-- sk-hub-mcp（mcp.sk-hub.jp）— D1 スキーマ（既存の sk-hub-data に mcp_* の 3 表だけを足す）
--   * 既存の 61 表（_workers/hub-data/schema.sql）は触らない。CREATE ... IF NOT EXISTS なので何度流しても壊れない。
--   * 適用（本番は SK さんの確認後）:
--       cd _workers/mcp && npx wrangler d1 execute sk-hub-data --file=schema.sql --remote
--
-- 設計: work/sk-hub-mcp-design/DESIGN.md §8
--   * 平文のトークン・平文のデータ鍵・メモ本文・単語は保存しない。
--   * 時刻はすべて Unix epoch のミリ秒（UTC）。

-- パーソナルトークン（skm_… を 1 回だけ表示・SHA-256 hex だけ保存・即失効）
--   email … トークンを発行したときに確認済みだったメールアドレス（小文字）。/mcp のリクエストには
--           JWT のようなメールのクレームが無いので、「uid の確認済みメールの受け取り箱（timetable_inbox）」
--           を見るために token 行に持たせる。応答・ログには出さない（DESIGN の表に 1 列だけ追加）
CREATE TABLE IF NOT EXISTS mcp_tokens (
  token_id   TEXT PRIMARY KEY NOT NULL,                          -- 16 バイト hex（32 文字）
  uid        TEXT NOT NULL,                                      -- SK Hub Account の uid
  name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  prefix     TEXT NOT NULL CHECK (length(prefix) = 8),           -- 表示用（skm_ の後ろ 8 文字）
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  scopes     TEXT NOT NULL DEFAULT 'read,write' CHECK (scopes IN ('read', 'read,write')),
  email      TEXT NOT NULL DEFAULT '' CHECK (length(email) <= 254 AND (email = '' OR email = lower(email))),
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  expires_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_uid ON mcp_tokens(uid, created_at DESC);

-- MCP 用に預かった Toolbox のデータ鍵（MCP_KEY_WRAP_SECRET の AES-GCM で包んだ封筒。平文の鍵は置かない）
CREATE TABLE IF NOT EXISTS mcp_toolbox_keys (
  uid        TEXT PRIMARY KEY NOT NULL,
  key_id     TEXT NOT NULL CHECK (length(key_id) <= 32),         -- toolbox_keys.id と一致
  wrap_v     INTEGER NOT NULL DEFAULT 1 CHECK (wrap_v IN (1)),   -- 包み方の版（シークレットのローテーション用）
  wrap_iv    TEXT NOT NULL CHECK (length(wrap_iv) <= 32),        -- base64（12 バイト）
  key_wrap   TEXT NOT NULL CHECK (length(key_wrap) <= 256),      -- base64（暗号文＋16 バイトのタグ）
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- ツール呼び出しの監査ログ（引数・本文・単語・メモの内容は残さない）
CREATE TABLE IF NOT EXISTS mcp_audit_logs (
  log_id      TEXT PRIMARY KEY NOT NULL,
  uid         TEXT NOT NULL,
  token_id    TEXT NOT NULL DEFAULT '',
  tool        TEXT NOT NULL CHECK (length(tool) <= 64),
  ok          INTEGER NOT NULL CHECK (ok IN (0, 1)),
  error_code  TEXT NOT NULL DEFAULT '' CHECK (length(error_code) <= 40),
  duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  created_at  INTEGER NOT NULL,
  expire_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mcp_audit_logs_expire ON mcp_audit_logs(expire_at);
CREATE INDEX IF NOT EXISTS idx_mcp_audit_logs_uid ON mcp_audit_logs(uid, created_at DESC);
