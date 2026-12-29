-- SK Hub Support（Cloudflare D1）— スキーマ
-- 適用: npx wrangler d1 execute sk-support-chat --file=schema.sql --remote
-- すべて IF NOT EXISTS なので、何度実行しても壊れない（新しい列を足すときは別途 migrations を用意する）。
--
-- 2026-12-29: サポート記事の置き場所を Cloudflare に一本化した（articles テーブル）。
--   これまでは Firestore（y-filter-systems の articles）が本体で、support/articles.json が予備だった。
--   読み書きは Worker の API（/api/articles・/api/admin/articles、src/articles.js）が行う。
--   記事エディター（admin.sk-hub.jp/articles/）は Firestore ではなくこのテーブルに保存する。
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

-- サポート記事（お知らせ・サポート記事）。Cloudflare D1 が唯一の正（single source of truth）
--   body と translations の中身は記事エディターと同じ「書き方の文字列」（1 行 = 1 段落。## 見出し / > 補足 / 1. 手順 / - 箇条書き）。
--   公開 API（GET /api/articles）が段落のリストに直して返す。
CREATE TABLE IF NOT EXISTS articles (
  id TEXT PRIMARY KEY NOT NULL,                  -- 記事 ID（URL の /support/?a=ID）。英小文字・数字・ハイフン
  type TEXT NOT NULL DEFAULT 'guide' CHECK (type IN ('guide', 'news')),
  important INTEGER NOT NULL DEFAULT 0,          -- 1 = 重要なお知らせ（type = 'news' のときだけ 1）
  date TEXT NOT NULL DEFAULT '',                 -- YYYY-MM-DD（記事の日付）
  category TEXT NOT NULL DEFAULT '',             -- カテゴリ（例: アカウント・MALU）
  title TEXT NOT NULL DEFAULT '',                -- 日本語（元）のタイトル
  summary TEXT NOT NULL DEFAULT '',              -- 日本語（元）の要約
  body TEXT NOT NULL DEFAULT '',                 -- 日本語（元）の本文（書き方の文字列）
  sort_order INTEGER NOT NULL DEFAULT 0,         -- 同じ日付の並び順（小さいほど先。記事エディターの「並び順」）
  regions TEXT NOT NULL DEFAULT '[]',            -- 出す地域の JSON 配列（例 ["jp","kr"]）。空 = カテゴリのプロダクトで決まる
  published INTEGER NOT NULL DEFAULT 1,          -- 1 = 公開中、0 = 下書き（公開 API には出ない）
  translations TEXT NOT NULL DEFAULT '{}',       -- 訳の JSON: { "en": { "title", "summary", "body" }, ... }
  source TEXT NOT NULL DEFAULT '',               -- 取り込み元（firestore / articles.json / admin）
  source_updated_at TEXT,                        -- 取り込み時の元の更新日時（Firestore の updatedAt）
  created_at INTEGER NOT NULL,                   -- ミリ秒 epoch
  updated_at INTEGER NOT NULL                    -- ミリ秒 epoch（保存のたびに変わる。公開 API の ETag にも使う）
);

CREATE INDEX IF NOT EXISTS idx_articles_published_date ON articles(published, date DESC, sort_order);
