-- 90 日分の稼働の記録（任意）。
-- 使うときだけ D1 を作り、wrangler.jsonc に STATUS_DB を結び付けて実行する:
--   npx wrangler d1 execute sk-status-history --remote --file=schema.sql
CREATE TABLE IF NOT EXISTS status_samples (
  day TEXT NOT NULL,      -- 日本時間の YYYY-MM-DD
  target TEXT NOT NULL,   -- targets.js の id
  ok INTEGER NOT NULL DEFAULT 0,
  slow INTEGER NOT NULL DEFAULT 0,
  down INTEGER NOT NULL DEFAULT 0,
  sum_ms INTEGER NOT NULL DEFAULT 0,
  samples INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, target)
);
