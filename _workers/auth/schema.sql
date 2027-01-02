-- SK Hub Auth（Cloudflare D1: sk-hub-auth）— スキーマ（土台）
-- 適用: cd _workers/auth && npx wrangler d1 execute sk-hub-auth --file=schema.sql --remote
-- すべて IF NOT EXISTS なので、何度実行しても壊れない。
--
-- 個人情報を最小にする決めごと:
--   ・リフレッシュトークンは生の値を保存しない。SHA-256（16 進 64 桁）だけを持つ
--   ・メールアドレスは照合用の小文字だけ。IP アドレス・User-Agent・ログイン履歴は持たない
--   ・uid は SK Hub Account の UID（accounts/{uid} の UID。変えない）
--
-- 注: hub_identities（SK Hub ID の対応表）の D1 移行は Step 3/6b の ETL で行う（このファイルには含めない）。

CREATE TABLE IF NOT EXISTS auth_sessions (
  sid TEXT PRIMARY KEY NOT NULL,          -- セッション ID（ランダム 16 バイトの base64url。アクセストークンの sid クレームと同じ）
  uid TEXT NOT NULL,                      -- SK Hub Account の UID（accounts/{uid} の UID。変えない）
  refresh_hash TEXT NOT NULL,             -- SHA-256(refresh token) の 16 進 64 桁。生の refresh token は保存しない
  provider TEXT NOT NULL,                 -- login_provider（google / github / microsoft / hub_id / line / kakao / passkey / sso）
  email TEXT NOT NULL DEFAULT '',         -- 小文字
  email_verified INTEGER NOT NULL DEFAULT 0,
  auth_time INTEGER NOT NULL,             -- 元のログイン時刻（秒）
  created_at INTEGER NOT NULL,            -- セッション作成（秒）
  last_refreshed_at INTEGER NOT NULL,     -- 最後に更新（refresh）した時刻（秒）
  expires_at INTEGER NOT NULL,            -- リフレッシュの期限（秒）。更新のたびに延びる
  revoked_at INTEGER                      -- ログアウトした時刻（秒）。NULL なら有効
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_sessions_refresh_hash ON auth_sessions(refresh_hash);

-- 付け替え済み（ローテーション前）のリフレッシュトークンのハッシュ。再利用（盗まれた旧トークンの持ち込み）の検知用
--   ・refresh のたびに、使った旧ハッシュを 1 行残す（生のトークンは保存しない）
--   ・あとから旧ハッシュが持ち込まれたら、同じセッション（sid）を失効させる
--   ・40 日より古い行は付け替えのついでに消す
CREATE TABLE IF NOT EXISTS auth_refresh_history (
  refresh_hash TEXT PRIMARY KEY NOT NULL,   -- 付け替え前の refresh_hash（SHA-256 の 16 進 64 桁）
  sid TEXT NOT NULL,                        -- そのトークンが属していたセッション
  rotated_at INTEGER NOT NULL               -- 付け替えた時刻（秒）
);

CREATE INDEX IF NOT EXISTS idx_auth_refresh_history_sid ON auth_refresh_history(sid);
CREATE INDEX IF NOT EXISTS idx_auth_refresh_history_rotated_at ON auth_refresh_history(rotated_at);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_uid ON auth_sessions(uid);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);

-- SK Hub ID（メール＋パスワード）のパスワードハッシュ。案A（lazy migration。2026-12-30 SK 確定）
--   ・当面は Firebase の accounts:signInWithPassword で照合し、成功したら PBKDF2-HMAC-SHA-256（100,000 回・16 バイト salt・32 バイト導出）でここに保存する
--   ・次回からはこの表だけで照合する（Firebase に問い合わせない）
--   ・uid は SK Hub ID の identity_uid（Firebase Auth のメール＋パスワードの UID。hub_identities/{identity_uid} のキー）。
--     SK Hub Account の sk_uid（accounts/{uid}）とは別で、ログインで使う sk_uid は hub_identities / accounts の規則で引く
--   ・平文のパスワードは保存しない。salt と password_hash は base64url（_workers/artichoke-adapter の shadow_credentials と同じ形式）
CREATE TABLE IF NOT EXISTS auth_credentials (
  uid TEXT PRIMARY KEY NOT NULL,          -- identity_uid（SK Hub ID の Firebase Auth UID）
  email TEXT NOT NULL DEFAULT '',         -- 照合用の小文字アドレス（変更時は updated_at も変える）
  scheme TEXT NOT NULL DEFAULT 'pbkdf2-sha256',  -- ハッシュ方式（いまは pbkdf2-sha256 だけ）
  iterations INTEGER NOT NULL,            -- 100000（Cloudflare Workers の PBKDF2 反復上限）
  salt TEXT NOT NULL,                     -- 16 バイトの乱数（base64url）
  password_hash TEXT NOT NULL,            -- 32 バイトの導出値（base64url）
  source TEXT NOT NULL DEFAULT 'firebase_lazy',  -- 由来・状態（firebase_lazy: Firebase 照合成功時に保存 / signup_pending: 新規サインアップでメール未確認 / signup: メール確認済みの新規サインアップ）
  created_at INTEGER NOT NULL,            -- 最初に保存した時刻（秒）
  updated_at INTEGER NOT NULL             -- 最後に更新した時刻（秒）
);

CREATE INDEX IF NOT EXISTS idx_auth_credentials_email ON auth_credentials(email);

-- メールで送る 1 回限りのトークン（メール確認・パスワード再設定・メール変更）。Phase 6 PR 6-11 で追加
--   適用: 既存の D1 にも schema.sql をもう一度流すだけでよい（CREATE TABLE IF NOT EXISTS）
--   ・トークンの平文は保存しない。SHA-256（16 進 64 桁）だけを持つ（生の値はメールのリンクにだけ載せる）
--   ・有効期限つき（verify_email 24 時間・reset_password 1 時間・change_email 24 時間）。使えるのは 1 回だけ
--   ・消費は CAS（UPDATE ... WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?）で 1 行だけ。
--     0 行なら使用済み・期限切れ・purpose 違い・同時消費に負けた
--   ・uid … 対象の Auth ユーザー（SK Hub ID の auth_credentials.uid = identity_uid）
--   ・account_uid … SK Hub Account の UID（sk_uid。セッションの sub）。分からなければ空
--   ・email … verify_email / reset_password は本人のメール、change_email は新しいメール（どちらも小文字）
--   ・同じ uid + purpose で新しく発行すると、前の未使用トークンは used_at を入れて無効にする（新しいものだけ有効）
--   ・期限切れの行は発行のついで（email-tokens.js の issueEmailToken）に 7 日たったものから消す
CREATE TABLE IF NOT EXISTS auth_email_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,   -- SHA-256(token) の 16 進 64 桁。生のトークンは保存しない
  uid TEXT NOT NULL,                      -- 対象の Auth ユーザー（auth_credentials.uid = identity_uid）
  account_uid TEXT NOT NULL DEFAULT '',   -- SK Hub Account の UID（sk_uid）。分からなければ空
  purpose TEXT NOT NULL,                  -- 'verify_email' | 'reset_password' | 'change_email'
  email TEXT NOT NULL DEFAULT '',         -- 対象のメール（小文字）。change_email は新しいメール
  created_at INTEGER NOT NULL,            -- 発行した時刻（秒）
  expires_at INTEGER NOT NULL,            -- 期限（秒）
  used_at INTEGER                         -- 使った（または新しい発行で無効にした）時刻（秒）。NULL なら未使用
);

CREATE INDEX IF NOT EXISTS idx_auth_email_tokens_uid ON auth_email_tokens(uid);
CREATE INDEX IF NOT EXISTS idx_auth_email_tokens_account_uid ON auth_email_tokens(account_uid);
CREATE INDEX IF NOT EXISTS idx_auth_email_tokens_expires ON auth_email_tokens(expires_at);

-- OAuth（Google / GitHub / Microsoft / LINE / Kakao）の外部 ID → SK Hub Account（account_uid = sk_uid）の対応表
--   ・provider … 'google' | 'github' | 'microsoft' | 'line' | 'kakao'
--   ・subject  … プロバイダの安定 ID（Google: sub / GitHub: 数値 id の文字列 / Microsoft: oid（無ければ sub） /
--                    LINE: LINE のユーザー ID / Kakao: 会員番号）
--   ・account_uid … SK Hub Account の UID（accounts/{uid} の uid。変えない。新 Auth の sub になる）
--   ・email … 照合用の小文字（ログインのたびに最新の値へ更新する。LINE / Kakao はメールを取らないので空のまま）
--   ・初期化は Step 0 の Firebase Auth エクスポートから（users[].localId → account_uid、providerUserInfo[].providerId / rawId → subject）
--   ・LINE / Kakao の行は旧 sk-api D1 の logins から移す（_workers/auth/LINE-KAKAO-MIGRATION-SQL.md のテンプレート）
--   ・対応表に無い人は自動でアカウントを作らない・メールが同じだけでは自動リンクしない（403 not-linked）
--   ・display_name / photo_url … ログインしたプロバイダのプロフィールから取り込んだ表示用の名前とアイコン（2027-01-02 追加）。
--       GET /session/me の display_name / photo_url になる（空なら保存値を消さない）。photo_url は https:// の URL だけを保存する
--       既存の D1 には下の 2 行の ALTER TABLE で足す（手順は _workers/auth/PROFILE-COLUMNS-MIGRATION-SQL.md）:
--         ALTER TABLE auth_identities ADD COLUMN display_name TEXT NOT NULL DEFAULT '';
--         ALTER TABLE auth_identities ADD COLUMN photo_url TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS auth_identities (
  provider TEXT NOT NULL,                 -- 'google' | 'github' | 'microsoft' | 'line' | 'kakao'
  subject TEXT NOT NULL,                  -- プロバイダの安定なユーザー ID
  account_uid TEXT NOT NULL,              -- SK Hub Account の UID（sk_uid）
  email TEXT NOT NULL DEFAULT '',         -- 小文字（照合用）
  display_name TEXT NOT NULL DEFAULT '',  -- 表示用の名前（OAuth のプロフィール。100 文字まで・制御文字なし）
  photo_url TEXT NOT NULL DEFAULT '',     -- 表示用のアイコン URL（https:// だけ・512 文字まで）
  created_at INTEGER NOT NULL,            -- 最初に登録した時刻（秒）
  updated_at INTEGER NOT NULL,            -- 最後に更新した時刻（秒）
  PRIMARY KEY (provider, subject)
);

CREATE INDEX IF NOT EXISTS idx_auth_identities_account_uid ON auth_identities(account_uid);

-- パスキー（WebAuthn）。Phase 6 PR 6-12-D
--   ・旧 sk-api D1（sk-api）の passkeys から移す（id / uid / rp_id / public_key / counter / transports / name / created_at / used_at をそのまま）
--   ・public_key … COSE 公開鍵の base64url（旧 sk-api と同じ形式。RP ID は sk-hub.jp のままなので移行後もそのまま検証できる）
--   ・counter … 署名カウンタ（0 のままの認証器もある）
--   ・id … クレデンシャル ID の base64url（JavaScript の PublicKeyCredential.id と同じ）
CREATE TABLE IF NOT EXISTS auth_passkeys (
  id TEXT PRIMARY KEY NOT NULL,
  uid TEXT NOT NULL,                       -- SK Hub Account の UID（account_uid = sk_uid）
  rp_id TEXT NOT NULL DEFAULT 'sk-hub.jp',
  public_key TEXT NOT NULL,                -- COSE 公開鍵（base64url）
  counter INTEGER NOT NULL DEFAULT 0,      -- 署名カウンタ
  transports TEXT NOT NULL DEFAULT '',     -- カンマ区切り（internal,hybrid,usb,…）。空でもよい
  name TEXT NOT NULL DEFAULT '',           -- 端末の呼び名（例: iPhone・Safari）
  created_at INTEGER NOT NULL,             -- 登録した時刻（秒）
  used_at INTEGER NOT NULL                 -- 最後にログインに使った時刻（秒）
);

CREATE INDEX IF NOT EXISTS idx_auth_passkeys_uid ON auth_passkeys(uid);

-- パスキーのチャレンジ（登録・ログインの 1 回限りの値。5 分で失効し、使うときに DELETE ... RETURNING で消す）
CREATE TABLE IF NOT EXISTS auth_passkey_challenges (
  ticket TEXT PRIMARY KEY NOT NULL,        -- ランダム 16 バイトの base64url（クライアントには ticket だけ返す）
  kind TEXT NOT NULL,                      -- 'register' | 'login'
  challenge TEXT NOT NULL,                 -- 32 バイトの乱数（base64url）
  rp_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  uid TEXT NOT NULL DEFAULT '',            -- register のときの対象 uid（login は空）
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_passkey_challenges_expires ON auth_passkey_challenges(expires_at);
