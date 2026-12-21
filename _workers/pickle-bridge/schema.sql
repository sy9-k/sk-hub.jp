-- ピクくん専用 Web チャット（sk-pickle-bridge）— D1 スキーマ
-- 1 つの会話スレッド。読み書きできるのは ALLOWED_EMAILS の本人だけで、Worker が認証してから D1 を触る。
-- 適用: npx wrangler d1 execute sk-pickle-bridge --file=schema.sql --remote

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY NOT NULL,              -- crypto.randomUUID()
  role TEXT NOT NULL CHECK (role IN ('user', 'agent')),
  text TEXT NOT NULL,                        -- 本文（最大 4000 文字）
  sender_email TEXT NOT NULL DEFAULT '',     -- user メッセージの送信元（小文字に正規化したメール）。agent は空
  status TEXT NOT NULL CHECK (status IN ('pending', 'replied', 'sent')),
                                             -- user: pending（確認待ち）→ replied（返信済み） / agent: sent
  reply_to TEXT,                             -- agent メッセージ: 返信先の user メッセージ id（複数件にまとめて返信したときは最後の 1 件）
  created_at INTEGER NOT NULL,               -- ミリ秒 epoch
  delivered_at INTEGER,                      -- agent が /api/agent/ack で確認した時刻（返信はまだ）
  replied_at INTEGER                         -- user メッセージが「返信済み」になった時刻
);

CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at);
CREATE INDEX IF NOT EXISTS idx_messages_role_status ON messages(role, status);
