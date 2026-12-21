-- 002_channels.sql — 会話チャンネル分離（main / Cue）のための安全な移行 SQL（既存の本番 D1 用）
--
-- 適用（1 回だけ。D1 Console または wrangler）:
--   npx wrangler d1 execute sk-pickle-bridge --file=_workers/pickle-bridge/migrations/002_channels.sql --remote
--   ※ 既存の messages / reactions / attachments / agent_status は消さない。既存メッセージはすべて channel = 'main' になる。
--   ※ ALTER TABLE ADD COLUMN は SQLite では 2 回目が「duplicate column name: channel」で失敗する（＝二重適用の検出になる）。
--      適用前に `PRAGMA table_info(messages);` で channel 列が無いことを確かめるとよい。
--
-- 内容:
--   1) messages に channel 列（TEXT NOT NULL DEFAULT 'main'）を追加
--   2) チャンネル検索用のインデックスを 2 本追加
--   3) チャンネル別ステータス表 channel_status を新設（旧 agent_status は残す＝ダウンタイムゼロ）
--   4) 旧 agent_status（id = 1）の現在値を main チャンネルへ引き継ぐ

-- 1) 既存行はすべて 'main' になる
ALTER TABLE messages ADD COLUMN channel TEXT NOT NULL DEFAULT 'main';

-- 2) インデックス
CREATE INDEX IF NOT EXISTS idx_messages_channel_created ON messages(channel, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_channel_status ON messages(channel, status, created_at);

-- 3) チャンネル別「今やっていること」表示（旧 agent_status はそのまま残す）
CREATE TABLE IF NOT EXISTS channel_status (
  channel TEXT PRIMARY KEY CHECK (channel IN ('main', 'cue')),
  state TEXT NOT NULL CHECK (state IN ('idle', 'working')),
  text TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

-- 4) 現在の agent_status を main チャンネルへ引き継ぐ（行が無ければ何もしない）
INSERT OR IGNORE INTO channel_status (channel, state, text, updated_at)
  SELECT 'main', state, text, updated_at FROM agent_status WHERE id = 1;
