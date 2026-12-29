-- SK Hub Support チャット（Cloudflare D1）— スキーマ
-- 適用: npx wrangler d1 execute sk-support-chat --file=schema.sql --remote
-- すべて IF NOT EXISTS なので、何度実行しても壊れない（新しい列を足すときは別途 migrations を用意する）。
--
-- 個人情報を最小にする決めごと:
--   ・未ログインの人の閲覧トークン（threadToken）は平文で保存しない。SHA-256 のハッシュ（thread_token_hash）だけを持つ
--   ・uid はログイン中の相談のときだけ。support_id は本人が同意して添付したときだけ
--   ・完了（done）にした日から 1 年で消す。expire_at を過ぎたスレッドは、管理画面の一覧を開いたときにまとめて削除する

CREATE TABLE IF NOT EXISTS chat_threads (
  id TEXT PRIMARY KEY NOT NULL,                  -- crypto.randomUUID()
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  uid TEXT,                                      -- Firebase Auth の UID（ログイン中の相談だけ。未ログインは NULL）
  support_id TEXT,                               -- SK Hub サポート ID（同意して添付されたときだけ。UUID）
  product TEXT NOT NULL DEFAULT '',              -- 相談しているプロダクト（y-filter / systems / toolbox など。空 = 未指定）
  route_path TEXT NOT NULL DEFAULT '[]',         -- ボタン分岐の履歴（JSON の文字列配列。例: ["アカウント・ログイン","ログインできない"])
  thread_token_hash TEXT NOT NULL,               -- SHA-256(threadToken) の16進。平文の threadToken は保存しない
  created_at INTEGER NOT NULL,                   -- ミリ秒 epoch
  updated_at INTEGER NOT NULL,                   -- ミリ秒 epoch（メッセージが増えるたびに更新）
  expire_at INTEGER,                             -- done にした日 + 1 年のミリ秒 epoch（open のあいだは NULL）
  admin_read_at INTEGER                          -- 管理者が最後に読んだ時刻（これより新しい user メッセージがあれば未読）
);

CREATE INDEX IF NOT EXISTS idx_chat_threads_status_updated ON chat_threads(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_threads_expire ON chat_threads(expire_at);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY NOT NULL,                  -- crypto.randomUUID()
  thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'admin')),
  body TEXT NOT NULL,                            -- 本文（最大 2000 文字。HTML は受け付けず、画面には文字として出す）
  created_at INTEGER NOT NULL                    -- ミリ秒 epoch
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_thread_created ON chat_messages(thread_id, created_at);
