-- SK Hub Data（Cloudflare D1: sk-hub-data）— 掃除クエリ（TTL 相当）
--
-- admin/shared/housekeeping.js の TASKS 9 本（Firestore の TTL は有料プランなので、管理画面を開いたときに消していたもの）を、
-- Cron Triggers（Scheduled Worker の scheduled()）で回せるようにしたもの。1 本あたり最大 400 行（Firestore 版の limit(400) と同じ）。
-- 残りは次の実行で消える（Cron は 1 回の実行で 9 本を順に流し、消えた行の数をログに残すだけ。値・メール・UA はログに出さない）。
--
-- 時刻はすべてミリ秒 epoch。now は D1 の時計: CAST(strftime('%s','now') AS INTEGER) * 1000
--   Firestore 版はクライアントの時計だったが、Cron では D1 の時計に合わせる。
-- 適用例: cd _workers/hub-data && npx wrangler d1 execute sk-hub-data --file=housekeeping.sql --remote
--
-- 9 本の一覧（housekeeping.js との対応）:
--   1. contacts            対応から 1 年（expire_at）           … auto
--   2. accessLogs          hub_access_logs の 1 年（created_at） … auto
--   3. adminLogs           操作の記録の 1 年（expire_at）        … auto
--   4. pairingCodes        期限から 1 時間（expires_at）         … 手動 → Cron
--   5. teamInvites         期限から 1 時間（expires_at）         … 手動 → Cron
--   6. requestsDecided     返事から 7 日（decided_at）           … 手動 → Cron
--   7. requestsOld         30 日より前のリクエスト（created_at） … 手動 → Cron
--   8. devicesIdle         最後の報告から 1 年（reported_last_seen_at）… 手動 → Cron
--   9. timetableInvites    期限切れ（expires_at）                … 手動 → Cron
--
-- 9 本には入っていないが同じ種類の期限付きデータ（参考。Cron で消すならここに足す）:
--   ・windows_logons  … 作ってから 10 分（created_at に索引あり）。Firestore では PC 自身と開発者が消していた
--   ・hub_access_logs の expire_at … 6,953 件のうち 6,882 件に約 1 年後が入っている（2 番の created_at 基準とほぼ同じ。消すときは両方）
--   ・teams/*/backups  … 接続を解除した端末の 1 年より前（y-filter/console.js が管理コンソールを開いたときに消す。Cron 対象外）

-- ── 1. contacts: 対応から 1 年たったお問い合わせ（expire_at） ──
DELETE FROM contacts
 WHERE rowid IN (
   SELECT rowid FROM contacts
    WHERE expire_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000
    LIMIT 400
 );

-- ── 2. accessLogs: 1 年を過ぎたアクセスチェックの記録（created_at < now - 365 日） ──
--   注: 無い行もある expire_at ではなく、Firestore 版と同じく created_at で見る
DELETE FROM hub_access_logs
 WHERE rowid IN (
   SELECT rowid FROM hub_access_logs
    WHERE created_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 31536000000
    LIMIT 400
 );

-- ── 3. adminLogs: 1 年を過ぎた管理操作の記録（expire_at） ──
DELETE FROM admin_logs
 WHERE rowid IN (
   SELECT rowid FROM admin_logs
    WHERE expire_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000
    LIMIT 400
 );

-- ── 4. pairingCodes: 期限から 1 時間を過ぎたペアリングコード（expires_at < now - 1 時間） ──
DELETE FROM pairing_codes
 WHERE rowid IN (
   SELECT rowid FROM pairing_codes
    WHERE expires_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 3600000
    LIMIT 400
 );

-- ── 5. teamInvites: 期限から 1 時間を過ぎた共同管理者の招待コード（expires_at < now - 1 時間） ──
DELETE FROM team_invites
 WHERE rowid IN (
   SELECT rowid FROM team_invites
    WHERE expires_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 3600000
    LIMIT 400
 );

-- ── 6. requestsDecided: 返事をして 7 日たったリクエスト（decided_at < now - 7 日） ──
DELETE FROM requests
 WHERE rowid IN (
   SELECT rowid FROM requests
    WHERE decided_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 604800000
    LIMIT 400
 );

-- ── 7. requestsOld: 30 日より前に送られたリクエスト（created_at < now - 30 日。返事のないものも含む） ──
DELETE FROM requests
 WHERE rowid IN (
   SELECT rowid FROM requests
    WHERE created_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 2592000000
    LIMIT 400
 );

-- ── 8. devicesIdle: 1 年以上つながっていない端末（reported.lastSeenAt < now - 365 日） ──
--   reported.lastSeenAt を ETL が reported_last_seen_at 列に写している（無い端末は対象外）
DELETE FROM devices
 WHERE rowid IN (
   SELECT rowid FROM devices
    WHERE reported_last_seen_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 31536000000
    LIMIT 400
 );

-- ── 9. timetableInvites: 期限切れの時間割の招待コード（expires_at < now） ──
DELETE FROM timetable_invites
 WHERE rowid IN (
   SELECT rowid FROM timetable_invites
    WHERE expires_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000
    LIMIT 400
 );

-- ── 確認用（任意）: 9 タスクの対象件数。Cron の前後で数を見たいときだけ流す ──
-- SELECT 'contacts' AS task, COUNT(*) AS n FROM contacts WHERE expire_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000
-- UNION ALL SELECT 'accessLogs', COUNT(*) FROM hub_access_logs WHERE created_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 31536000000
-- UNION ALL SELECT 'adminLogs', COUNT(*) FROM admin_logs WHERE expire_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000
-- UNION ALL SELECT 'pairingCodes', COUNT(*) FROM pairing_codes WHERE expires_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 3600000
-- UNION ALL SELECT 'teamInvites', COUNT(*) FROM team_invites WHERE expires_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 3600000
-- UNION ALL SELECT 'requestsDecided', COUNT(*) FROM requests WHERE decided_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 604800000
-- UNION ALL SELECT 'requestsOld', COUNT(*) FROM requests WHERE created_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 2592000000
-- UNION ALL SELECT 'devicesIdle', COUNT(*) FROM devices WHERE reported_last_seen_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 31536000000
-- UNION ALL SELECT 'timetableInvites', COUNT(*) FROM timetable_invites WHERE expires_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000;
