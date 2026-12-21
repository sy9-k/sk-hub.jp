-- ピクくん専用 Web チャット（sk-pickle-bridge）— D1 スキーマ
-- 1 つの会話スレッド。読み書きできるのは ALLOWED_EMAILS の本人だけで、Worker が認証してから D1 を触る。
-- 適用: npx wrangler d1 execute sk-pickle-bridge --file=schema.sql --remote
-- すべて IF NOT EXISTS なので、既存の DB に新機能（reactions・attachments・agent_status・channel_status）を足すときも同じコマンドでよい。
-- ※ 既存の本番 DB（channel 列がまだ無い messages）は schema.sql ではなく migrations/002_channels.sql を 1 回実行する。

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY NOT NULL,              -- crypto.randomUUID()
  channel TEXT NOT NULL DEFAULT 'main' CHECK (channel IN ('main', 'cue')),
                                             -- 会話チャンネル: main（表示名 ピクル）/ cue（表示名 Cue）
                                             -- 既存のメッセージはすべて main 扱い
  role TEXT NOT NULL CHECK (role IN ('user', 'agent')),
  text TEXT NOT NULL,                        -- 本文（最大 4000 文字。画像だけのメッセージは空文字）
  sender_email TEXT NOT NULL DEFAULT '',     -- user メッセージの送信元（小文字に正規化したメール）。agent は空
  status TEXT NOT NULL CHECK (status IN ('pending', 'replied', 'sent')),
                                             -- user: pending（未返信）→ replied（返信済み） / agent: sent
                                             -- 画面の 3 段階は status と delivered_at / replied_at から決める:
                                             --   delivered_at NULL → 送信済み / delivered_at あり・未返信 → 既読 / replied_at あり → 返信済み
  reply_to TEXT,                             -- 引用元メッセージの id（user / agent の両方で使う）
  created_at INTEGER NOT NULL,               -- ミリ秒 epoch
  delivered_at INTEGER,                      -- agent が /api/agent/ack で確認した時刻（既読）
  replied_at INTEGER                         -- user メッセージが「返信済み」になった時刻
);

CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at);
CREATE INDEX IF NOT EXISTS idx_messages_role_status ON messages(role, status);
CREATE INDEX IF NOT EXISTS idx_messages_channel_created ON messages(channel, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_channel_status ON messages(channel, status, created_at);

-- リアクション（双方向）。👍 ✅ 👀 🙏 の 4 種。actor は user / agent。
-- 同じ actor が同じ絵文字をもう一度押すと外れる（トグル）。PK で重複を防ぐ。
CREATE TABLE IF NOT EXISTS reactions (
  message_id TEXT NOT NULL,
  actor TEXT NOT NULL CHECK (actor IN ('user', 'agent')),
  emoji TEXT NOT NULL CHECK (emoji IN ('👍', '✅', '👀', '🙏')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, actor, emoji)
);

CREATE INDEX IF NOT EXISTS idx_reactions_message ON reactions(message_id);

-- 画像・スクショ添付（R2 は使わず D1 に直接。1 メッセージ最大 2 枚・1 枚最大 800KB）。
-- MIME は image/jpeg・image/png・image/webp のみ（SVG / HTML 等は Worker が拒否する）。
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY NOT NULL,
  message_id TEXT NOT NULL,
  mime TEXT NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
  size INTEGER NOT NULL,                     -- バイト数
  data BLOB NOT NULL,                        -- 画像のバイト列（D1 の行サイズ上限 2MB 以内）
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id);

-- 「今やっていること」表示（旧・単一行 id = 1）。後方互換のため残すが、Worker は channel_status だけを使う。
CREATE TABLE IF NOT EXISTS agent_status (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  state TEXT NOT NULL CHECK (state IN ('idle', 'working')),
  text TEXT NOT NULL DEFAULT '',             -- 最大 80 文字
  updated_at INTEGER NOT NULL                -- ミリ秒 epoch
);

-- 「今やっていること」表示（チャンネル別）。state = working のときだけその部屋の画面に出す。
-- 行が無いチャンネルは idle 扱い。旧 agent_status の行は migrations/002_channels.sql で main に引き継ぐ。
CREATE TABLE IF NOT EXISTS channel_status (
  channel TEXT PRIMARY KEY CHECK (channel IN ('main', 'cue')),
  state TEXT NOT NULL CHECK (state IN ('idle', 'working')),
  text TEXT NOT NULL DEFAULT '',             -- 最大 80 文字
  updated_at INTEGER NOT NULL                -- ミリ秒 epoch
);
