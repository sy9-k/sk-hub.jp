-- SK 系列アダプタ（sk-artichoke）D1 差分マイグレーション 0002
-- POST /v1/artichoke/register 実装に伴う追加: 裏アカウントの資格情報テーブル shadow_credentials。
--
-- 設計ドキュメント「SK系列」（2026-12-20）: 表の認証は Firebase のまま、裏に Firebase UUID 由来の
-- shadow_id（sk_ + lowercase(sk_uid)）の裏アカウントを持ち、アカウント作成時に完全ランダムなパスワードを
-- PBKDF2-HMAC-SHA-256（100,000 回）＋ ランダム salt でハッシュ化して保存する。
-- 平文パスワードは保存しない・返さない・ログに出さない。
--
-- 既存の本番テーブル（shadow_accounts・shadow_firebase_links・artichoke_tokens・
-- artichoke_request_dedup・artichoke_storage）は変更しない（追加のみ・何度流しても安全）。
--
-- 適用（本番 D1 へは許可を得てから実行する。このタスクでは未実行）:
--   cd _workers/artichoke-adapter
--   npx wrangler d1 execute sk-artichoke --remote --file=migrations/0002_register_shadow_password.sql

CREATE TABLE IF NOT EXISTS shadow_credentials (
  shadow_id TEXT PRIMARY KEY NOT NULL REFERENCES shadow_accounts(id),
  scheme TEXT NOT NULL,               -- 'pbkdf2-sha256'
  iterations INTEGER NOT NULL,         -- 100000（Cloudflare Workers の PBKDF2 反復上限）
  salt TEXT NOT NULL,                  -- base64url(16 バイト乱数)
  password_hash TEXT NOT NULL,         -- base64url(32 バイトの導出鍵)
  created_at INTEGER NOT NULL
);
