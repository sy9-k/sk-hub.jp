# Phase 6 PR 6-11 設計書 — SK Hub Auth 不足機能（アカウント管理 API）

- 対象: `_workers/auth`（`auth.sk-hub.jp`・D1 `sk-hub-auth`）
- ブランチ: `feat/phase6-11-auth-parity`
- ブランチ元: `main` = `799076d`（PR #279 マージ後）
- 前提: Phase 2 の新 Auth（`/session/exchange`・`/session/refresh`・`/session/logout`・`/session/me`・`/auth/password/login`・`/auth/{google,github,microsoft}/{start,callback}`・`auth_refresh_history` の CAS ローテーション・Firebase `disabled` 確認）は**一切変えない**（既存の挙動・テストはそのまま全 PASS）。
- 分割: **分割せず 1 PR（6-11）** にした。理由は、9 機能が `auth_email_tokens` と `auth_credentials.source` の状態（`signup_pending` / `signup`）と「最近の再認証（auth_time 240 秒）」を共有しており、A/B に割ると B 側で A の API 契約を 2 度直すことになるため。PR の変更は `_workers/auth/` の中だけで完結している（Worker 6 本・フロント・hub-data には触れていない）。

---

## 1. 追加・変更したファイル

| ファイル | 中身 |
|---|---|
| `_workers/auth/schema.sql` | `auth_email_tokens` テーブル＋索引 3 本を `CREATE TABLE IF NOT EXISTS` で追加（既存 D1 に再適用しても壊れない）。`auth_credentials.source` のコメントに新しい状態を追記 |
| `_workers/auth/src/http.js`（新規） | `worker.js` と `account-api.js` で共有する応答・Cookie の小道具（`json`・`corsHeaders`・`refreshCookie`・`readCookie`・`readJson`・`withSecurityHeaders`・`REFRESH_COOKIE`）。**CORS の `Access-Control-Allow-Methods` に `DELETE` を追加** |
| `_workers/auth/src/email-tokens.js`（新規） | `auth_email_tokens` の発行・検索・CAS 消費・無効化・期限切れ掃除。トークンは `et_` + 32 バイト乱数（base64url 43 文字）。D1 には SHA-256 の 16 進 64 桁だけを保存 |
| `_workers/auth/src/mail.js`（新規） | Resend（`POST https://api.resend.com/emails`）送信と 4 種のメール文面（メール確認・パスワード再設定・メール変更・登録済みのお知らせ）。`RESEND_API_KEY` 未設定は `mailConfigured(env) === false` で fail-closed |
| `_workers/auth/src/account-api.js`（新規） | 下の 15 エンドポイントのハンドラ。ログイン中の API は Bearer アクセストークン＋D1 セッションの有効確認 |
| `_workers/auth/src/sessions.js` | 追加: `listSessionsByUid`・`touchSessionAuthTime`・`revokeOtherSessions`・`revokeSessionsByUidAndProvider`・`updateSessionEmailForProvider` |
| `_workers/auth/src/credentials.js` | 追加: `credentialUpsertStatement`（batch でも使える 1 本の prepared statement に共通化）・`CREDENTIAL_SOURCE_SIGNUP_PENDING`・`CREDENTIAL_SOURCE_SIGNUP`。`saveCredential` は中身同じ |
| `_workers/auth/src/identities.js` | 追加: `listAuthIdentitiesByAccountUid`・`findAuthIdentityByAccountAndProvider`・`countAuthIdentitiesByAccountUid` |
| `_workers/auth/src/account-status.js` | 追加: `lookupFirebaseAccountByEmail`（移行期間中だけ、サインアップ・メール変更の重複確認に使う。サービスアカウントの identitytoolkit scope） |
| `_workers/auth/src/password.js` | 追加: `PASSWORD_MIN_LENGTH = 8`・`PASSWORD_POLICY_MAX_LENGTH = 128`・`passwordPolicyProblem(password, email)`（`_workers/hub-id/src/identity-core.js` の同名関数と `assets/hub/account.js` の `hubIdPasswordProblem` と同じ条件: 8〜128 文字・メールアドレスと同じにしない） |
| `_workers/auth/src/worker.js` | 新ルート 15 本の配線（静的 13＋動的 2: `DELETE /session/:sid`・`DELETE /auth/methods/:provider`）。既存ハンドラは触っていない（追加は `/auth/password/login` の `signup_pending` → `403 email-not-verified` の 1 行だけ）。共通の小道具は `http.js` から import。`REFRESH_COOKIE` は再 export（互換） |
| `_workers/auth/wrangler.jsonc` | vars `AUTH_MAIL_FROM`・`AUTH_LINK_BASE` を追加。secret `RESEND_API_KEY` の説明コメント（未設定のあいだメール口は 503 で閉じる・sk-admin の壊れた既存シークレットには触らない） |
| `_workers/auth/README.md` | API 表・環境・テストの説明を追記 |
| `_workers/auth/test.mjs` | fake D1 に `auth_email_tokens`・`batch()`・`all()` と新 SQL を追加、fetch モックに Resend と `accounts:lookup`（email）を追加。新規テスト節（assert 324 文）を追加 |

---

## 2. スキーマ

`auth_email_tokens`（`schema.sql` に `CREATE TABLE IF NOT EXISTS` で追加）:

| 列 | 型 | 意味 |
|---|---|---|
| `token_hash` | TEXT PRIMARY KEY | `SHA-256(token)` の 16 進 64 桁。**生のトークンは保存しない** |
| `uid` | TEXT NOT NULL | 対象の Auth ユーザー（`auth_credentials.uid` = SK Hub ID の `identity_uid`） |
| `account_uid` | TEXT NOT NULL DEFAULT '' | SK Hub Account の UID（`sk_uid` = セッションの `sub`）。分からなければ空 |
| `purpose` | TEXT NOT NULL | `verify_email` / `reset_password` / `change_email` |
| `email` | TEXT NOT NULL DEFAULT '' | 対象メール（小文字）。`change_email` は**新しい**メール |
| `created_at` / `expires_at` | INTEGER NOT NULL | 発行・期限（秒） |
| `used_at` | INTEGER | 使った（または新しい発行・送信失敗で無効にした）時刻。NULL なら未使用 |

索引: `idx_auth_email_tokens_uid(uid)`・`idx_auth_email_tokens_account_uid(account_uid)`・`idx_auth_email_tokens_expires(expires_at)`。

- 有効期限: `verify_email` 24 時間・`reset_password` 1 時間・`change_email` 24 時間（`EMAIL_TOKEN_TTL`）。
- 単回消費は CAS の 1 本の UPDATE: `UPDATE auth_email_tokens SET used_at = ? WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?`。`meta.changes === 1` のときだけ成功。
- 同じ `uid` + `purpose` で新しく発行すると、前の未使用トークンは `used_at` を入れて無効になる（新しいリンクだけが有効）。
- 掃除: `purgeExpiredEmailTokens(env, now, keepSeconds = 7 日)`。発行のついで（`issueEmailToken`）に `expires_at < now - 7 日` の行を消す（切れた直後は「期限切れ」の応答を返せるよう 7 日残す）。

**`auth_credentials.source` の新しい状態**（表の列は増やさない。既存 D1 に `ALTER TABLE` を流さずに済ませるため）:

| source | 意味 |
|---|---|
| `firebase_lazy` | 既存どおり（Firebase `signInWithPassword` で照合できた人。メール確認済み） |
| `signup_pending` | 新規サインアップ直後。**メール未確認**。`/auth/password/login` は正しいパスワードでも `403 email-not-verified`（誤りはこれまでどおり `401 invalid-credentials`） |
| `signup` | メール確認が済んだ新規サインアップ（ログイン可） |

---

## 3. API 契約（追加 15 エンドポイント）

共通:
- 応答は JSON・`Cache-Control: no-store`・セキュリティヘッダー（既存どおり）。`Origin` は既存の許可リスト完全一致（不一致 403 `origin`）。`OPTIONS` は 204（`Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS`）。
- POST は IP 単位の `RATE_LIMIT`（30 回/分・既存）に加え、下のメール単位などのキー（キーにメールの生の値は使わず SHA-256）: `su:<sha256(email)>`（サインアップ）・`ev:<sha256(email)>`（確認メール再送）・`rp:<sha256(email)>`（再設定要求）・`pw:<sha256(email)>`（パスワード照合: ログインと共通）。超過は `429 { error: "rate-limited" }`。
- ログイン中の API は `Authorization: Bearer <新 Auth のアクセストークン>`。**トークンの署名・iss/aud/exp に加えて、`sid` のセッションが D1 で有効（`revoked_at IS NULL` かつ期限内）で `uid` が一致すること**を確かめる。失効済みは `401 session-revoked`、期限切れは `401 session-expired`、該当なし・uid 不一致は `401 invalid-token`、トークンなしは `401 no-token`。
- 「最近の再認証」= D1 `auth_sessions.auth_time` が今から **240 秒（4 分）以内**（`REAUTH_WINDOW_SECONDS = 240`。既存 `assets/hub/account.js` の `RECENT_LOGIN_MS = 4 分` と同じ）。`POST /auth/reauth/password` が `auth_time` を更新する。足りないときは `403 { error: "reauth-required" }`。
- 秘密値（`RESEND_API_KEY`・`AUTH_SIGNING_JWK` 等）・パスワード・生トークン・メールアドレスはログにも応答にも出さない（エラーの種類だけ）。

### 3.1 サインアップ・メール確認・再送

| メソッド・パス | 本文 | 成功 | 主なエラー |
|---|---|---|---|
| `POST /auth/password/signup` | `{ email, password }` | `200 { ok: true }`（**新規でも既存でも同じ形**） | `400 invalid-request` / `400 { error: "invalid-password", reason: "required"\|"too-short"\|"too-long"\|"same-as-email" }` / `429 rate-limited` / `502 mail-failed` / `502 upstream` / `503 not-configured` / `503 mail-not-configured` |
| `POST /auth/email/verify` | `{ token }` | `200 { ok: true, verified: true }`（セッションは発行しない。確認後に `/auth/password/login`） | `400 invalid-token` / `400 token-used` / `400 token-expired` / `503 not-configured` |
| `POST /auth/email/resend` | `{ email }` | `200 { ok: true }`（未確認のサインアップがあれば確認メールを送り直す。無ければ何もしない） | `400 invalid-request` / `429 rate-limited` / `503 mail-not-configured` |

サインアップの流れ:
1. 入力検証（メール形式・パスワード条件）→ メール単位の回数制限。
2. `auth_credentials` に同じメールが既にあれば新規作成しない（未確認の `signup_pending` が残っていれば確認メールを再送、確認済みなら「登録済み」のお知らせメール）。移行期間中は Firebase Auth 側（`accounts:lookup` を email で。SA の identitytoolkit scope）にも同じメールが無いか確かめ、あれば作らない（SA 未設定なら Firebase 確認はスキップ）。
3. 新規: `uid = "hubid_" + randomToken(16)`（128 ビット）→ PBKDF2-SHA-256（既存 `password.js`・100,000 回・16B salt・32B 導出）→ `auth_credentials` に `source = "signup_pending"` で保存 → `verify_email` トークン発行 → 確認メール送信。
4. メールが送れなかったら（Resend が 2xx 以外）資格情報とトークンを `env.DB.batch` で取り消して `502 mail-failed`（登録できたことにしない）。
5. 確認（`/auth/email/verify`）: トークンを CAS で消費し、`source` を `signup` に。確認後のログインは既存の `POST /auth/password/login` がそのまま使える（`hub_identities` / `accounts/{uid}` の解決と同じ。新規 SK Hub ID で SK Hub Account がまだ無い人は、これまでどおり `403 not-linked` → クライアントがアカウント作成へ）。

確認メールのリンク: `{AUTH_LINK_BASE}/account/id/verify/?token=<生トークン>`（既定 `https://account.sk-hub.jp`。画面は PR 6-13/6-14 で用意）。

### 3.2 パスワード再設定

| メソッド・パス | 本文 | 成功 | 主なエラー |
|---|---|---|---|
| `POST /auth/password/reset/request` | `{ email }` | `200 { ok: true }`（**登録の有無にかかわらず同じ**） | `400 invalid-request` / `429 rate-limited` / `502 upstream` / `503 mail-not-configured` |
| `POST /auth/password/reset/confirm` | `{ token, new_password }` | `200 { ok: true }` | `400 invalid-token` / `400 token-used` / `400 token-expired` / `400 { error: "invalid-password", reason }` / `503 not-configured` |

- 要求: `RESEND_API_KEY` 未設定は**照合の前**に `503 mail-not-configured`（登録の有無を漏らさない）。登録がありメール確認済み（`signup_pending` 以外）のときだけ `reset_password` トークン（1 時間）を発行し、`{AUTH_LINK_BASE}/account/id/reset/?token=<生トークン>` のメールを送る。無いメール・未確認のメールには何も送らない。メール送信に失敗したらトークンを無効にし、応答は 200 のまま（列挙防止）。
- 確定: トークンを CAS で単回消費 → パスワードハッシュを差し替え（`source` は元のまま）→ **その人の既存 `auth_sessions` を全失効**（`uid = account_uid`（トークンに記録）と `uid = credential.uid` の両方；`account_uid` が空なら Firestore の `hub_identities` から引き直す）。ハッシュ更新とセッション失効は 1 回の `env.DB.batch`。
- 同時に 2 本確定されても CAS で片方だけ成功（もう片方は `400 token-used`）。

### 3.3 パスワード変更

`POST /auth/password/change`（Bearer・有効なセッション）本文 `{ current_password?, new_password, revoke_others? }`

- 認可: 現在のパスワードが正しいこと（`401 invalid-credentials`）、または最近の再認証（`auth_time` から 240 秒以内）。どちらも無ければ `403 reauth-required`。
- 対象の資格情報: セッションの人のものだけ（`credentialForSession`）。uid が一致するか、`hub_id` でログインしたセッションならメール一致、それ以外（Google など）は `hub_identities` / `accounts` の規則で解決して `sk_uid` が一致するときだけ。無ければ `409 no-password`。
- 成功: `200 { ok: true, revoked_others: true|false }`。`revoke_others: true` のとき今のセッション（`sid`）以外を `UPDATE auth_sessions SET revoked_at = ? WHERE uid = ? AND sid <> ? AND revoked_at IS NULL` で失効（今のセッションは残る）。
- パスワード照合は `pw:<sha256(email)>` の回数制限を共有（ログアウト中のログインと同じキー）。

### 3.4 メールアドレス変更

| メソッド・パス | 本文 | 成功 | 主なエラー |
|---|---|---|---|
| `POST /auth/email/change/request`（Bearer） | `{ new_email, current_password? }` | `200 { ok: true }`（**すでに使われているメールでも同じ 200**・その場合は送らない） | `400 invalid-request` / `400 same-email` / `401 invalid-credentials` / `403 reauth-required` / `409 no-password` / `429 rate-limited` / `502 mail-failed` / `503 mail-not-configured` |
| `POST /auth/email/change/confirm` | `{ token }` | `200 { ok: true, changed: true }` | `400 invalid-token` / `400 token-used` / `400 token-expired` / `409 email-in-use` |

- 要求: 現在のパスワードまたは最近の再認証（240 秒）。新しいメールが D1（＋移行期間中は Firebase）に無いときだけ `change_email` トークン（24 時間）を発行し、**新しいメール宛て**に `{AUTH_LINK_BASE}/account/id/settings/?change_email_token=<生トークン>` の確認メールを送る（confirm までメールは変わらない）。
- 確定: トークンを CAS で消費 → `auth_credentials.email` を新しい小文字に更新し、その人の有効な `hub_id` セッションの `email` も新しいものにそろえる（`UPDATE auth_sessions SET email = ? WHERE uid = ? AND provider = 'hub_id' AND revoked_at IS NULL`）。他の手段（Google 等）のセッションのメールはプロバイダの値なので変えない。1 回の `env.DB.batch`。
- 既存のアクセストークン（残り最大 15 分）の `email` クレームは古いまま。次の refresh で新しいメールになる（仕様として明記）。

### 3.5 再認証

`POST /auth/reauth/password`（Bearer・有効なセッション）本文 `{ password }`

- 現在のパスワードを照合（`pw:` の回数制限）。誤り `401 invalid-credentials`、空・長すぎ `400 invalid-request`、パスワード資格情報が無い人（Google だけ等）は `409 no-password`。
- 成功: `UPDATE auth_sessions SET auth_time = ? WHERE sid = ? AND revoked_at IS NULL` → **新しいアクセストークン**（`auth_time` が今の時刻）を `200 { ok: true, token_type: "Bearer", access_token, expires_in, auth_time }` で返す（リフレッシュトークンは変えない・返さない）。

### 3.6 セッション一覧・個別失効・全失効

| メソッド・パス | 本文 | 成功 |
|---|---|---|
| `GET /session/list`（Bearer） | — | `200 { sessions: [{ sid, provider, email, email_verified, auth_time, created_at, last_refreshed_at, expires_at, current }] }`（有効なものだけ・`last_refreshed_at` の新しい順。**`refresh_hash` は返さない**） |
| `DELETE /session/:sid`（Bearer） | — | `200 { ok: true, sid, current }`。自分の有効なセッションなら失効（既に失効済みでも 200・冪等）。他人のセッション・存在しない sid は `404 not-found`。今のセッションを消したら `Set-Cookie` でリフレッシュ Cookie を消す（`Max-Age=0`） |
| `POST /session/revoke-all`（Bearer） | `{ keep_current?: true }` | 既定は自分の全セッションを失効（今も含む）＋ Cookie 削除で `200 { ok: true }`。`keep_current: true` は今のセッションだけ残し `200 { ok: true, kept_current: true, revoked_sessions: n }` |

### 3.7 ログイン手段の一覧・解除

| メソッド・パス | 成功 | 主なエラー |
|---|---|---|
| `GET /auth/methods`（Bearer） | `200 { methods: [{ provider, email, linked_at }], count }`（`provider` は `password` / `google` / `github` / `microsoft`。`subject` は返さない） | `401`・`503` |
| `DELETE /auth/methods/:provider`（Bearer） | `200 { ok: true, provider, current_session_ended }` | `400 invalid-provider` / `403 reauth-required` / `404 not-linked` / **`409 last-method`** |

- 解除には最近の再認証（240 秒）が必要。
- `password` の解除 = `auth_credentials` の行を削除（`DELETE FROM auth_credentials WHERE uid = ? AND (SELECT COUNT(*) FROM auth_identities WHERE account_uid = ?) > 0`）。他の手段が 0 なら 0 行 → `409 last-method`。成功したら、その人の `hub_id` セッションを失効（今のセッションが `hub_id` なら Cookie も消す）。
- `google` 等の解除 = `DELETE FROM auth_identities WHERE provider = ? AND account_uid = ? AND ((SELECT COUNT(*) FROM auth_identities WHERE account_uid = ?) + ?) > 1`（`?` はパスワード資格情報があれば 1）。`last-method` の判定を**条件付きの 1 本の DELETE** で原子的に行う（同時に 2 つ外しても 0 手段にならない）。成功したら、その手段のセッションを失効（今のセッションがその手段なら Cookie も消す）。

### 3.8 アカウント削除（Auth D1 側）

`DELETE /auth/account`（Bearer・有効なセッション）

- 最近の再認証（`auth_time` から 240 秒以内）が必須（無ければ `403 reauth-required`）。手順は `POST /auth/reauth/password` → 返った新しいアクセストークンで `DELETE /auth/account`。
- 成功: `200 { ok: true }` ＋ リフレッシュ Cookie 削除。**1 回の `env.DB.batch`（5 文）**で:
  1. `DELETE FROM auth_refresh_history WHERE sid IN (SELECT sid FROM auth_sessions WHERE uid = ?)`（sessions より先）
  2. `DELETE FROM auth_sessions WHERE uid = ?`
  3. `DELETE FROM auth_email_tokens WHERE account_uid = ? OR uid IN (?, ?)`（`uid` と、セッションから引いた資格情報の `credential.uid`）
  4. `DELETE FROM auth_identities WHERE account_uid = ?`
  5. `DELETE FROM auth_credentials WHERE uid IN (?, ?)`
- ここでは **Auth D1 のデータだけ**を消す。SK Hub Account の本体（`hub-data` の `accounts` 等）は消さない。アカウント削除の画面・流れ（PR 6-13/6-14）で、`hub-data` の削除 API（`DELETE /me/account`）と組み合わせる。
- 制限（明記）: 資格情報は「セッションのメールから引いた 1 行＋`uid` と同じ行」しか消せない。`hub_identities`（Firestore）で別 `identity_uid` に紐付いた資格情報が複数あるケースは、その一覧を引く手段が Auth D1 に無いため残りうる（`hub_identities` が D1 に移った後、または PR 6-16 で扱う）。Firestore 障害で資格情報が引けないときは `502 upstream` で止める（半端に消さない）。SA 未設定の環境では `uid` の分だけ消す。

---

## 4. セキュリティ上の配慮

- **トークン**: 生の値はメールのリンクにだけ入れる。D1 には SHA-256 だけ。単回消費は CAS（同時確定でも 1 本だけ成功・テストで確認）。新しい発行で前の未使用トークンを無効化。有効期限は用途別（24h / 1h / 24h）。
- **列挙防止**:
  - `signup`: 新規でも既存でも `200 { ok: true }`。既存のメールには本人宛てに「登録済み」のお知らせを送る（送信失敗は無視して 200）。未確認の残りは確認メール再送と同じ動き。※ 例外: メール送信事業者の障害中は新規メールだけ `502 mail-failed`（資格情報は巻き戻す）になる。
  - `reset/request`: 登録の有無にかかわらず `200 { ok: true }`。`RESEND_API_KEY` 未設定は照合の前に `503`（どちらも同じ応答）。送信失敗時も 200（トークンは無効化）。
  - `resend`: 未確認の有無にかかわらず `200 { ok: true }`。送信失敗時も 200。
  - `email/change/request`: 使われているメールでも `200 { ok: true }`（送らない）。認証済みの API。
  - ログイン（既存）: `signup_pending` の `403 email-not-verified` は**パスワードが正しいときだけ**返す（誤りは `401 invalid-credentials` のまま）。
  - セッション個別失効: 他人の `sid` は `404`（存在を漏らさない）。
- **再認証（auth_time 240 秒）**: パスワード変更（現在のパスワード無しのとき）・メール変更（現在のパスワード無しのとき）・ログイン手段の解除・アカウント削除。`auth_time` は D1 の `auth_sessions.auth_time` を正とし、`POST /auth/reauth/password` で更新する（再認証後の新しいアクセストークンには新しい `auth_time` が載る）。古いアクセストークンでも、セッション行の `auth_time` が新しければ通る（サーバー側で更新されるため）。
- **他人の資格情報に触れない**: `credentialForSession`（上記 3.3）。Google セッションのメールが別アカウントの SK Hub ID のメールと同じでも、`hub_identities` / `accounts` の解決が違えば `409 no-password`（テストで確認）。
- **最後の 1 手段の解除不可**: 条件付き 1 本の DELETE で原子的に判定し、外せないときは `409 last-method`。
- **失効の即時性**: 新 API は D1 セッションの有効性を毎回確かめるので、`revoke-all`・`password/reset/confirm`・手段の解除・アカウント削除のあとは、残り時間のあるアクセストークンも新 API では使えない。既存の `/session/me`（ステートレス）は互換のため変えていない（他の Worker が毎回セッションを見るかは別 PR・dual verify の範囲）。
- **アカウント削除の原子性**: 5 表を 1 回の `env.DB.batch`（D1 のトランザクション）で削除。
- **フェイルクローズ**: `RESEND_API_KEY` 未設定 → メールを送る口はすべて `503 mail-not-configured`（サインアップ・再送・再設定要求・メール変更要求）。`DB` なし・署名鍵なしは `503 not-configured`。Firebase 照合の障害（サインアップ・再設定要求の重複確認）は `502 upstream`。
- **秘密値の非出力**: `RESEND_API_KEY`・トークン・パスワード・メールアドレスをログにも応答にも出さない（テストで `console.error` を捕まえて確認）。Resend の失敗ログは `auth-mail-failed <status>` のステータス番号だけ。
- **CORS/CSRF**: 既存どおり Origin 完全一致の許可リスト。Cookie は `__Host-sk_auth_rt`（HttpOnly・Secure・SameSite=Lax・Path=/）。`DELETE` も CORS の許可メソッドに追加し、プリフライトは Origin 許可時のみ 204。

---

## 5. 既存との互換

- `/session/exchange`・`/session/refresh`・`/session/logout`・`/session/me`・`/auth/password/login`・`/auth/:provider/{start,callback}`・`/.well-known/jwks.json`・`/`・`/health` は変更なし（ログインの `signup_pending` の 1 分岐を除く。`firebase_lazy` と Firebase 経由の既存ユーザーには影響なし）。
- `auth_sessions`・`auth_refresh_history`・`auth_identities`・`auth_credentials` の列・意味は変えていない（`auth_credentials.source` に値が 2 つ増えるだけ。既存の一意制約・索引に影響なし）。
- `REFRESH_COOKIE` は `worker.js` から再 export して従来どおり import できる。`worker.js` の中の `"/session/refresh"` などのルート文字列・`ALLOWED_ORIGINS` のオリジン文字列は残している（`assets/hub/data-api.test.mjs` の契約テストが `worker.js` のテキストを見るため）。
- `_workers/hub-data` 等には一切触れていない。`assets/hub/data-api.test.mjs`（113 checks）・`_workers/hub-data` のテスト・`security-headers.test.mjs`・`hub-id`・`sso`・`admin/invite-mail` のテストも全 PASS。

---

## 6. テスト（`_workers/auth/test.mjs`）

- 実行: `node _workers/auth/test.mjs`（Node 22。外部通信なし。fetch を差し替え）
- 既存テストはそのまま全 PASS。新規節で確かめていること（assert 324 文）:
  - 純粋関数: `passwordPolicyProblem`（required/too-short/too-long/same-as-email/OK）・`isEmailTokenFormat`/`newEmailToken`・`EMAIL_TOKEN_TTL`/`PURGE_GRACE`・`mailConfigured`/`mailFrom`/`linkBase`・4 種のメール文面・`newIdentityUid`・リンク生成・`REAUTH_WINDOW_SECONDS`・`METHOD_PROVIDERS`
  - ルーティング: OPTIONS（DELETE を含む）・405・401（no-token / invalid-token）・403 origin・503 not-configured（DB・署名鍵）
  - メール未設定の fail-closed（signup / resend / reset request → 503 mail-not-configured、メールを送らず・資格情報も作らない）
  - サインアップ: 入力検証・弱いパスワード 3 種・正常（確認メール 1 通・`signup_pending`・PBKDF2・D1 に平文も生トークンも無い・有効期限 24h）・未確認ではログイン不可（403/401）・メール確認（不正・期限切れ・正常・再利用 token-used）・確認後の既存ログイン・再送（新しいトークンで旧トークン無効・存在しない/確認済みには送らない・常に 200）・列挙防止（既存メール/D1・Firebase にだけ居るメール・未確認の再送）・メール送信失敗（502 mail-failed で資格情報とトークンを巻き戻す）
  - パスワード再設定: 存在しないメールでも同じ 200（メール送らない）・存在するメール（1 通・1 時間・`account_uid` 記録）・送信障害時は 200 のままトークン無効（ログに API キー/トークン/メールを出さない）・新しい要求で旧トークン無効・期限切れ・弱い新パスワード（トークン未消費）・正常（パスワード差し替え・既存セッション全失効・旧 refresh 401・単回消費・古いパスワード 401・新しいパスワード 200）・**同時 2 本の confirm は片方だけ 200（CAS）**
  - 再認証: 誤り 401・空 400・トークンなし 401・正常（`auth_time` 更新・新しいアクセストークンの `auth_time`/`sid` 一致・署名検証）
  - パスワード変更: auth_time 古い＋現在のパスワード無し → 403・現在のパスワード誤り 401・弱い 400・正常（`revoke_others: true` で他のセッションだけ失効・今のは残る）・最近の再認証なら現在のパスワード無しで可（`revoke_others` 無しで他セッション残る）
  - 他人のセッション/資格情報の保護（別アカウントの Google セッション → 409 no-password）
  - メールアドレス変更: same-email 400・不正 400・パスワード誤り 401・reauth-required 403・503 mail-not-configured・使用中メールは 200 で送らない・正常（新メールに 1 通）・confirm 前は不変・期限切れ・正常（資格情報と hub_id セッションのメールが変わる）・単回消費・新メールでログイン可/旧メール 401
  - セッション: 一覧（current・provider・email・refresh_hash を出さない・キー集合の完全一致）・他人の sid は 404 で失効しない・個別失効（refresh 401 session-revoked・アクセストークンも使えない・一覧から消える・冪等）・revoke-all（`keep_current` と既定、Cookie 削除）・期限切れセッション 401 session-expired・別 uid を名乗るトークン 401 invalid-token
  - ログイン手段: 一覧（password＋google、subject を出さない）・reauth-required 403・解除（Google セッション失効・今のセッションは残る・Cookie）・not-linked 404・invalid-provider 400・**最後の 1 手段は 409 last-method（password も google も・残る）**・password 解除で hub_id セッション失効・`current_session_ended`
  - アカウント削除: reauth-required 403（何も消さない）→ 再認証 → 削除 200・Cookie 削除・**batch 1 回（5 文）**・5 表の行が消える・他アカウントは残る・削除後は refresh/アクセストークン/ログイン不可
  - 回数制限: `su:`・`ev:`・`rp:`・`pw:`（reauth・password change）で 429、IP 制限（routing）も新エンドポイントに効く
  - 秘密値・パスワード・トークン・メールがログにも応答にも出ない
- 実行結果: `auth claims: all tests passed`／`auth worker: all tests passed`（exit 0）。`test.mjs` の assert 文 1009（変更前 685 → +324）。

---

## 7. 本番適用時の注意（PR は OPEN のまま。マージ・deploy・D1 適用・シークレット変更はしていない）

1. **D1 に `schema.sql` を再適用**（`auth_email_tokens` の追加のみ。すべて `IF NOT EXISTS` で冪等）:
   ```bash
   cd _workers/auth
   npx wrangler d1 execute sk-hub-auth --file=schema.sql --remote
   ```
   `auth_sessions` 等は既にあるので変化しない。`auth_email_tokens` が無いあいだは、メール確認・再設定・メール変更のトークン発行が D1 で失敗する（新しいメール系 API だけが止まり、既存のログイン・セッションはそのまま動く）。
2. **`RESEND_API_KEY` を auth 用に発行して投入**（`cd _workers/auth && npx wrangler secret put RESEND_API_KEY`。値は Vault の名前付きシークレットから標準入力へ流し、画面・チャット・ログに出さない）。**sk-admin の壊れている既存のシークレットには触らない**。未設定のあいだ、メールを送る 4 口（signup・resend・reset/request・email/change/request）は `503 mail-not-configured` で閉じる（fail-closed）。
3. vars `AUTH_MAIL_FROM`（`SK Hub Systems <noreply@sk-hub.jp>`）・`AUTH_LINK_BASE`（`https://account.sk-hub.jp`）は `wrangler.jsonc` に入れてある（Resend 側で `sk-hub.jp` の送信ドメインが検証済みであること。招待メールと同じ）。
4. deploy は `cd _workers/auth && npx wrangler deploy`（マージ後の段階で）。
5. **メールのリンク先の画面（PR 6-13/6-14）**:
   - 確認: `/account/id/verify/?token=…`（新規画面）
   - 再設定: `/account/id/reset/?token=…`（既存の `/account/id/reset/` が `token` を受け取り `POST /auth/password/reset/confirm` を呼ぶ）
   - メール変更: `/account/id/settings/?change_email_token=…`（既存の設定画面が受けて `POST /auth/email/change/confirm`）
   これらができるまで、メールのリンクを開いても画面側が未対応（API だけが先に使える状態）。
6. **移行期間の既知の制限**:
   - D1 に資格情報がまだ無い Firebase ユーザー（一度も新 Auth でログインしていない人）は、`reset/request` でメールが届かない（PR 6-16 で扱う）。
   - 新規サインアップした人は SK Hub Account がまだ無いので、確認後のログインは解決規則どおり `403 not-linked`（クライアントがアカウント作成へ）。
   - Firebase Auth の重複確認（サインアップ・メール変更）は SA（`SA_EMAIL` / `SA_PRIVATE_KEY`）の identitytoolkit scope を使う。PR 6-15 で Firebase を外すときに `lookupFirebaseAccountByEmail` の呼び出しも消す。
   - アカウント削除は Auth D1 の分だけ（hub-data の `accounts` 等は呼び出し側で `DELETE /me/account`）。

---

## 8. 完了条件との対応

| 依頼 | 対応 |
|---|---|
| `auth_email_tokens` テーブル（冪等・ハッシュのみ・purpose・期限・単回消費 CAS・期限切れ掃除） | §2・`email-tokens.js` |
| メール送信モジュール（Resend・未設定は fail-closed・テストで差し替え） | `mail.js`・§4 |
| サインアップ・メール確認・確認メール再送 | `POST /auth/password/signup`・`/auth/email/verify`・`/auth/email/resend` |
| パスワード再設定（列挙防止・確定で全セッション失効） | `/auth/password/reset/request`・`/auth/password/reset/confirm` |
| パスワード変更・メール変更 | `/auth/password/change`・`/auth/email/change/request`・`/auth/email/change/confirm` |
| 再認証 | `/auth/reauth/password` |
| セッション一覧・個別失効・全失効 | `GET /session/list`・`DELETE /session/:sid`・`POST /session/revoke-all` |
| ログイン手段の一覧・解除（最後の 1 手段は 409） | `GET /auth/methods`・`DELETE /auth/methods/:provider` |
| アカウント削除（最近の再認証・単一 batch で 5 表削除） | `DELETE /auth/account` |
| 設計書 | この文書（`work/sk-hub-phase6-11/DESIGN.md`、リポジトリ内 `_workers/auth/PHASE6-11-DESIGN.md` にも同じもの） |
| テスト・dry-run | `node _workers/auth/test.mjs` 全 PASS（§6）・`wrangler deploy --dry-run` 成功 |
