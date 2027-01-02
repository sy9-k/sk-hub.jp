# SK Hub Auth（auth.sk-hub.jp）— Phase 2 の新しい認証基盤（土台）

`_` で始まるフォルダなので、GitHub Pages では公開されません。設計は [`work/sk-hub-auth-phase2/DESIGN.md`](../../work/sk-hub-auth-phase2/DESIGN.md)。

Firebase Authentication の移行（Step 1）に向けた、Cloudflare Workers 上の新しい認証 Worker の土台です。
**まだ本番デプロイ・本番切替・既存 Worker の書き換えはしません**（SK の確認後に段階的に進める）。既存の Firebase Auth・Firestore・既存 Worker はそのまま動きます。

| ファイル | 中身 |
|---|---|
| `src/jwt.js` | ES256（ECDSA P-256）の JWT 署名・検証、JWKS（公開鍵）の組み立て、`AUTH_SIGNING_JWK` の読み込み |
| `src/claims.js` | クレームの判定・組み立て（純粋な関数）。`login_provider`・`email_verified`・`sso`・`hub_id`・`google`・`skLogin` の互換クレーム |
| `src/verify.js` | **新旧両対応（dual verify）の共通ヘルパの雛形**。新 Auth のトークン（ES256）と Firebase の ID トークン（RS256）を同じ形（principal）で返す |
| `src/sessions.js` | D1（`auth_sessions`）の読み書き。リフレッシュトークンは SHA-256 だけ保存、更新のたびに付け替え（CAS の 1 本の UPDATE。付け替え済みの旧ハッシュは `auth_refresh_history` に残して再利用を検知） |
| `src/password.js` | SK Hub ID のパスワードハッシュ（PBKDF2-HMAC-SHA-256・100,000 回・16 バイト salt・32 バイト導出、定数時間比較）。案A lazy migration 用 |
| `src/credentials.js` | D1 `auth_credentials` の読み書き（uid = identity_uid、email 小文字で照合、`source` = `firebase_lazy`） |
| `src/identity.js` | SK Hub ID（identity_uid）→ SK Hub Account（sk_uid）の解決（`_workers/hub-id` の `/exchange` と同じ規則。純粋関数） |
| `src/hub-data.js` | **Phase 6 PR 6-15**: hub-data（data.sk-hub.jp）の内部 API で `hub_identities/{identityUid}` と `accounts/{uid}` の実在を読む（`_workers/hub-data/src/data-client.js`。`env.DATA` サービスバインディング＋ secret `INTERNAL_KEY`。Firestore・サービスアカウントは使わない） |
| `src/account-status.js` | 無効化（disabled）の確認。`/session/exchange` はこれまでどおり Firebase の ID トークンを `accounts:lookup` で確かめ、それ以外の既存 uid（refresh・OAuth callback・パスキー・LIFF）は **Phase 6 PR 6-15** から hub-data の `hub_identities.status` を見る（Firebase は呼ばない） |
| `src/firebase-auth.js` | SK Hub ID の Firebase 照合（`accounts:signInWithPassword` → 返った ID トークンを `verifyFirebaseToken` で確認） |
| `src/oauth.js` | Google / GitHub / Microsoft / LINE / Kakao の OAuth 2.0（Authorization Code + PKCE S256 + state + nonce）。署名 Cookie（`__Host-sk_auth_oauth`・10 分）、認可 URL、トークン交換、id_token / プロフィール検証（LINE は HS256 か ES256、Kakao は RS256） |
| `src/identities.js` | D1 `auth_identities`（`(provider, subject)` → `account_uid` = sk_uid の対応表）の読み取り・メール更新・一覧（Phase 6 PR 6-11） |
| `src/http.js` | 応答と Cookie の共通の小道具（`json`・`corsHeaders`（`GET, POST, DELETE, OPTIONS`）・`refreshCookie`・`readJson`・`withSecurityHeaders`・`REFRESH_COOKIE`）。worker.js と account-api.js で共有 |
| `src/email-tokens.js` | D1 `auth_email_tokens`（メール確認・パスワード再設定・メール変更の 1 回限りのトークン。SHA-256 だけ保存・有効期限・CAS の単回消費・無効化・期限切れ掃除）。Phase 6 PR 6-11 |
| `src/mail.js` | 認証メールの送信（Resend `https://api.resend.com/emails`）と文面 4 種（確認・再設定・メール変更・登録済みのお知らせ）。`RESEND_API_KEY` 未設定は fail-closed（`mailConfigured` が false → 呼び出し側が `503 mail-not-configured`）。Phase 6 PR 6-11 |
| `src/account-api.js` | アカウント管理 API（サインアップ・メール確認/再送・パスワード再設定/変更・メール変更・再認証・セッション一覧/失効・ログイン手段の一覧/解除・アカウント削除）。Phase 6 PR 6-11 |
| `src/worker.js` | Worker 本体（health・JWKS・セッション発行/更新/ログアウト/me/一覧/失効・SK Hub ID のパスワードログイン/サインアップ/再設定・OAuth の start/callback・アカウント管理の配線、CORS、回数制限） |
| `schema.sql` | D1 `sk-hub-auth` のスキーマ（`auth_sessions`・`auth_refresh_history`・`auth_credentials`・`auth_email_tokens`・`auth_identities`） |
| `wrangler.jsonc` | Worker の設定（`auth.sk-hub.jp`・D1 の仮 ID・vars・レート制限 namespace 2008） |
| `test.mjs` | 単体テスト（外部通信なし。`node _workers/auth/test.mjs`） |
| `PHASE6-11-DESIGN.md` | Phase 6 PR 6-11（アカウント管理 API）の設計書。API 契約・スキーマ・セキュリティ配慮・本番適用の注意 |
| `LINE-KAKAO-MIGRATION-SQL.md` | Phase 6 PR 6-12-B: 旧 `sk-api` D1 の `logins`（line 4 行・kakao 1 行）を `sk-hub-auth` の `auth_identities` へ移す SQL テンプレート（**実行は 6-12-C。この PR では書き込まない**） |
| `HUB-ID-RESET-MIGRATION.md` | Phase 6 PR 6-16-C: 移行前 SK Hub ID 2 人を再設定メールで引き継ぐ手順（仮 credential の SQL・reset/request の呼び方・確認・ロールバック・旧 0F8 のみ 1 アカウントのアーカイブ方針）（**実行は SK の承認後。この PR では書き込まない**） |
| `scripts/hub-id-reset-seed-sql.mjs` | 仮 credential の `INSERT OR IGNORE` 文を読み取り専用で作るスクリプト（D1 へは書かない） |

## API

| メソッド・パス | 中身 |
|---|---|
| `GET /`・`GET /health` | `{ "ok": true, "service": "sk-hub-auth" }` |
| `GET /.well-known/jwks.json` | アクセストークンを確かめる公開鍵（ES256）。`Cache-Control: public, max-age=300`。秘密鍵 `d` は出さない |
| `POST /session/exchange` | **移行ブリッジ**: Firebase の ID トークン（`Authorization: Bearer` か本文 `{ "idToken": "…" }`）を確かめて新しいセッションを発行。Firebase Auth で無効化（`disabled`）されたアカウントは `403 disabled`（Identity Toolkit の `accounts:lookup`。`FIREBASE_API_KEY` 未設定は `503 not-configured`、上流の障害は `502 upstream` で閉じる）。`200 { token_type, access_token, expires_in, uid, login_provider }` ＋ `Set-Cookie: __Host-sk_auth_rt=<リフレッシュトークン>; Path=/; HttpOnly; Secure; SameSite=Lax`。リフレッシュトークンは本文に出さない |
| `POST /session/refresh` | リフレッシュトークン（Cookie、または本文 `{ "refresh_token": "…" }`）でアクセストークンを更新し、リフレッシュトークンを付け替える。付け替えは `WHERE sid = ? AND refresh_hash = ? AND revoked_at IS NULL AND expires_at > ?` の CAS で、変わった行数が 1 のときだけ成功。前のトークンは使えなくなる。付け替え済みの旧トークンがまた持ち込まれたら（再利用）、または同時更新に負けたら `401 refresh-token-reused` でそのセッションを失効させる。**Phase 6 PR 6-15**: 無効化（`disabled`）は Firebase の `accounts:lookup` ではなく hub-data の内部 API で `hub_identities.status` を見る（`disabled` なら `403 disabled` でセッションも失効。`INTERNAL_KEY` 未設定は `503 not-configured`、hub-data の障害は `502 upstream`）。**Phase 6 PR 6-16-B**: 新 Auth だけで作った SK Hub Account（`hubid_…` / `sk_…` の uid。`isNewAuthAccountUid`）はこの確認を呼ばずに更新する |
| `POST /session/logout` | Cookie（または Bearer のアクセストークン）のセッションを失効させ、Cookie を消す |
| `GET /session/me` | Bearer のアクセストークンで `{ uid, email, email_verified, login_provider, auth_time, expires_at, source, display_name, photo_url }` を返す（`/api/me` 相当の最小）。`display_name` / `photo_url` は OAuth のログインで `auth_identities` に取り込んだ表示用の名前・アイコン（`photo_url` は `https://` だけ。無ければ `""`） |
| `POST /auth/password/login` | SK Hub ID（メール＋パスワード）。本文 `{ "email", "password" }`。① D1 `auth_credentials` にあればそこで PBKDF2 照合、② 無ければ Firebase `accounts:signInWithPassword` で照合して成功時に PBKDF2 で D1 に保存（案A lazy migration）、③ `hub_identities` / `accounts/{uid}` の規則で既存の sk_uid を引き継いで新しいセッションを発行。**Phase 6 PR 6-16**: 新 Auth の新規サインアップ（`source = signup`・メール確認済み）は Firebase を引かずに `identity_uid` を sk_uid にしてセッションを出す（初回 SK Hub Account 作成の受け皿。同じメールが OAuth の対応表 `auth_identities` に別アカウントとしてあれば `409 link-needed`）。`200 { token_type, access_token, expires_in, uid, login_provider: "hub_id", migrated, new_account }` ＋ `Set-Cookie: __Host-sk_auth_rt`（リフレッシュトークンは本文に出さない） |
| `GET /auth/:provider/start` | `provider` は `google`・`github`・`microsoft`・`line`・`kakao`。state（32B）・nonce・PKCE verifier（S256）を作り、HMAC 署名した Cookie `__Host-sk_auth_oauth`（`Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`）に入れてプロバイダの認可画面へ `302`。任意の `return_to` は許可オリジン（CORS と同じ完全一致）の https URL だけ（駄目なら `400 invalid-return-to`・Cookie も出さない）。無ければ `https://account.sk-hub.jp/` に戻す。設定不足（client_id / client_secret なし）は `503 not-configured` |
| `GET /auth/:provider/link` | **Phase 6 V2 前の残件（後付けリンク）**: ログイン中の SK Hub Account に、あとから別のプロバイダをつなぐ OAuth の開始。最上位の遷移で呼ばれるので、`auth.sk-hub.jp` の HttpOnly Cookie `__Host-sk_auth_rt`（リフレッシュトークン）のセッションで本人を確かめ、state Cookie に `u`（つなぐ先の `uid`）を入れてプロバイダの認可画面へ `302`。`return_to` は `/start` と同じ（許可オリジンの https URL だけ。既定 `https://account.sk-hub.jp/`）。未ログイン・失効・期限切れは `401 no-session`、不正な `return_to` は `400 invalid-return-to`、未設定は `503 not-configured` |
| `GET /auth/:provider/callback` | state を Cookie と定数時間比較（成否にかかわらず Cookie を即削除 `Max-Age=0`）→ `code` をトークンに交換 → プロフィール検証（Google: `email_verified`／GitHub: `/user` の数値 id と `/user/emails` の primary & verified／Microsoft: `id_token` の `oid`・`xms_edov`／LINE: `id_token` の署名（HS256 or ES256）・`iss`・`aud`・`exp`・`nonce`・`sub`／Kakao: `id_token` の署名（RS256）・`iss`・`aud`・`exp`・`nonce`・`sub`）→ `auth_identities(provider, subject)` で `account_uid`（sk_uid）を引き、無ければ `not-linked` で戻す（自動で作らない）→ `auth_sessions` にセッションを作り、リフレッシュトークン（`__Host-sk_auth_rt`）を Cookie で付けて `return_to` へ `302`（URL にトークンを載せない）。アクセストークンはクライアントが `POST /session/refresh` で受け取る。LINE / Kakao はメールを取らないので、セッションに載せる `email` は空・`email_verified` は false（`auth_identities` のメールは更新しない）。**失敗はすべて `return_to`（許可オリジンだけ。無ければ `https://account.sk-hub.jp/`）へ `#sk-auth-error=<理由>&sk-auth-provider=<provider>` を付けて `302` で戻す**（生の JSON を返さない。`not-linked`・`disabled`・`email-not-verified`・`invalid-state`・`oauth-denied`・`invalid-nonce`・`invalid-id-token`・`upstream`・`not-configured` など）。**state Cookie に `u` があるときは後付けリンク**: セッションは作らず `auth_identities` に 1 行足して `return_to` へ `#sk-auth-linked=<provider>` で戻す（同じ `(provider, subject)` が同じアカウントなら成功扱い、ほかのアカウントなら `in-use`、つなぐ先に別の同じプロバイダがあるときは `already-linked`）。**Phase 6 PR 6-16-B**: `auth_identities` に行が無い場合でも、**Google / GitHub のメール確認済みのプロフィール**（`canCreateFirstAccount`）に限り、初回の SK Hub Account（`sk_` + 22 文字の `account_uid`）を発行して `auth_identities` に 1 行足し、セッションを出す（LINE / Kakao / Microsoft とメール未確認は `not-linked` / `email-not-verified` で戻す）。同じメールが `auth_identities` の別アカウントに既にあるときは作らず・自動リンクもせず、`#sk-auth-error=link-needed` で戻す（セッションは出さない）。新 Auth だけで作った uid（`hubid_…` / `sk_…`）は Firebase の disabled 確認を呼ばない |
| `POST /passkey/register/options`・`POST /passkey/register/verify`・`POST /passkey/login/options`・`POST /passkey/login/verify`・`POST /auth/liff`（`/auth/line/liff`） | **Phase 6 PR 6-12-D**: パスキー（WebAuthn）の登録・ログインと LIFF（LINE ミニアプリ）のログイン。詳細は下の「パスキー / LIFF（Phase 6 PR 6-12-D）」 |

### Phase 6 PR 6-11（アカウント管理 API。詳細は [`PHASE6-11-DESIGN.md`](PHASE6-11-DESIGN.md)）

| メソッド・パス | 中身 |
|---|---|
| `POST /auth/password/signup` | 新規サインアップ（`{ email, password }`）。`auth_credentials` に `source = signup_pending` で保存して確認メールを送る。メールが既にあるときも `200 { ok: true }`（列挙防止。既存には「登録済み」のお知らせ・未確認の残りには確認メール再送）。既存は D1 の資格情報と OAuth の対応表（`auth_identities` のメール。Phase 6 PR 6-16）で見る（**Phase 6 PR 6-15**: 移行期間中の Firebase のメール照合はやめた）。メール未送信は巻き戻して `502 mail-failed` |
| `POST /auth/email/verify` | `{ token }`。`verify_email` トークンを CAS で単回消費し、`source` を `signup` に（セッションは発行しない） |
| `POST /auth/email/resend` | `{ email }`。未確認のサインアップにだけ確認メールを送り直す（常に `200 { ok: true }`） |
| `POST /auth/password/reset/request` | `{ email }`。登録がありメール確認済みのときだけ再設定メール（1 時間）。応答は常に `200 { ok: true }`（列挙防止）。`RESEND_API_KEY` 未設定は照合の前に `503 mail-not-configured` |
| `POST /auth/password/reset/confirm` | `{ token, new_password }`。トークンを CAS で単回消費 → パスワードを差し替え → その人の既存セッションを全失効（1 batch） |
| `POST /auth/password/change` | Bearer。`{ current_password?, new_password, revoke_others? }`。現在のパスワードまたは最近の再認証（`auth_time` から 240 秒以内）が必要。`revoke_others: true` で今のセッション以外を失効 |
| `POST /auth/email/change/request` | Bearer。`{ new_email, current_password? }`。新しいメール宛てに確認リンク（24 時間）を送る。使用中のメールでも `200 { ok: true }`（送らない） |
| `POST /auth/email/change/confirm` | `{ token }`。トークンを CAS で単回消費 → `auth_credentials.email` と `hub_id` の有効なセッションの `email` を新しいメールにそろえる |
| `POST /auth/reauth/password` | Bearer。`{ password }`。セッションの `auth_time` を今に更新し、新しいアクセストークン（新しい `auth_time`）を返す |
| `GET /session/list` | Bearer。自分の有効なセッション一覧（`sid`・`provider`・`email`・`email_verified`・`auth_time`・`created_at`・`last_refreshed_at`・`expires_at`・`current`。`refresh_hash` は出さない） |
| `DELETE /session/:sid` | Bearer。自分の 1 セッションを失効（他人のものは `404 not-found`・冪等。今のセッションなら Cookie を消す） |
| `POST /session/revoke-all` | Bearer。`{ keep_current?: true }`。既定は全セッション失効（Cookie も消す）。`keep_current: true` は今のセッションだけ残す |
| `GET /auth/methods` | Bearer。ログイン手段の一覧（`password` / `google` / `github` / `microsoft` / `line` / `kakao`・メール・`linked_at`）と、登録しているパスキーの一覧（`passkeys`・`passkey_count`。`id` は削除用の短いハッシュ、`name`・`transports`・`created_at`・`last_used_at`。credential ID・公開鍵は返さない） |
| `DELETE /auth/methods/:provider` | Bearer。ログイン手段の解除（最近の再認証が必要）。**最後の 1 手段は `409 last-method`**（条件付き 1 本の DELETE で原子的に判定）。その手段のセッションを失効。Phase 6 PR 6-12-B で `line`・`kakao` も解除できるようにした |
| `DELETE /passkey/:pid` | Bearer。登録したパスキーを 1 つ外す（`pid` = `GET /auth/methods` の `passkeys[].id` = credential ID の SHA-256 の先頭 16 桁）。最近の再認証が必要（`403 reauth-required`）。ほかの人のパスキーは `404 not-found`、**最後の 1 つのログイン方法は `409 last-method`**（ほかにパスキー・パスワード・OAuth の連携が無いとき） |
| `DELETE /auth/account` | Bearer。**最近の再認証が必要**。Auth D1 の `auth_refresh_history` / `auth_sessions` / `auth_email_tokens` / `auth_identities` / `auth_credentials` を 1 回の `env.DB.batch`（5 文）で削除（hub-data のアカウント本体は消さない） |

ログイン中の API は Bearer のアクセストークンに加えて、そのセッション（`auth_sessions`）が D1 で有効（未失効・期限内・`uid` 一致）であることを確かめます（`401 session-revoked` / `session-expired` / `invalid-token`）。
「最近の再認証」は D1 `auth_sessions.auth_time` から 240 秒（4 分）以内（既存の `confirmIdentity` と同じ）。足りなければ `403 reauth-required`。

エラー: `400 invalid-request / refresh-token-required / invalid-return-to / invalid-state / invalid-nonce / oauth-denied`、`401 no-token / no-session / invalid-token / invalid-credentials / invalid-refresh-token / refresh-token-reused / session-revoked / session-expired / invalid-id-token / invalid-profile`、`403 origin / anonymous-not-supported / provider-not-supported / disabled / email-not-verified / not-linked`（`not-linked` は `reason`: `unlinked` | `create-account` | `relink`）、`405 method`、`409 link-needed`（SK Hub ID の初回ログインで同じメールが別のログイン手段に使われていた）、`429 rate-limited`、`502 upstream`（Firebase・OAuth プロバイダ側の障害）、`503 not-configured`、`500 server`。
**OAuth の `GET /auth/:provider/callback` の失敗は JSON ではなく `302` で `return_to`（許可オリジンのみ。無ければ `https://account.sk-hub.jp/`）へ戻し、`#sk-auth-error=<理由>&sk-auth-provider=<provider>` で理由を伝える**（アカウントのページが日本語の文言で知らせる。`/start` と `/link` の失敗は JSON のまま）。
トークン・鍵・メールアドレスの値はログにもレスポンスにも出しません（エラーの種類だけ）。

### Phase 6 PR 6-17-A（サービス間の内部 API。中身は `src/internal-api.js`）

Artichoke SK 系列アダプタ（`sk-artichoke`）が、Firebase の `accounts:signInWithPassword`・Admin REST（`projects/accounts:update`）の代わりに使う 3 本です。サーバー間専用で、共有シークレット `INTERNAL_KEY` を `X-Internal-Key` ヘッダーで送ります（hub-data の `/internal/…` と同じ値・同じ方式）。

| メソッド・パス | 中身 |
|---|---|
| `POST /internal/password/verify` | `{ account_uid?, email?, password }`。`auth_credentials` を email（小文字。無ければ `account_uid` と同じ uid）で引き、PBKDF2-HMAC-SHA-256 で照合。`200 { ok:true, result: "matched" | "invalid" | "password_not_set", identity_uid, account_uid }`。資格情報が無い人（Google などの OAuth だけ）は `password_not_set`。`matched` のときだけ hub-data の内部 API で sk_uid を解決して `account_uid` に返す |
| `POST /internal/account/password` | `{ account_uid?, email?, current_password, new_password }`。現在のパスワードを照合 → 新しいパスワード（8–128 文字・メールと同じは不可）の PBKDF2 ハッシュに差し替え → その人の `auth_sessions` を全失効（旧 Firebase の `validSince` と同じ扱い）。`account_uid` が渡されたときは資格情報の人の sk_uid と一致するときだけ変更。`200 { ok:true, changed:true, revoked_sessions }` / `409 password-not-set` / `401 invalid-credentials` / `400 invalid-request | invalid-password` |
| `POST /internal/sessions/revoke-all` | `{ account_uid }`。その uid の有効な `auth_sessions` を全部失効（`200 { ok:true, revoked_sessions }`） |

- 守り: `INTERNAL_KEY` 未設定は `503 not-configured`（閉じる）／`X-Internal-Key` が無い・不一致は `403 forbidden`（定数時間比較）。POST 以外は `405 method`、未知のパスは `404 not-found`。
- `/internal/…` は公開ルートと別扱いで、ブラウザ用の CORS（Origin）確認・IP ごとの回数制限（`RATE_LIMIT`）は通さない（サーバー間呼び出しが IP 不明の 1 バケットで 429 にならないため）。
- 新しい D1 テーブルはなし（既存の `auth_credentials`・`auth_sessions` だけを使う）。パスワード・メール・uid・キーの値はログにもレスポンスにも出さない。

### CORS・CSRF

- `Origin` は完全一致の許可リストだけ（`https://sk-hub.jp`・`www.sk-hub.jp`・`account.sk-hub.jp`・`admin.sk-hub.jp`・`support.sk-hub.jp`・`yeorm.sk-hub.jp`・`obang.sk-hub.jp`・地域ホスト `kr` / `cn` / `tw` / `eu` / `global.sk-hub.jp`・`develop.sk-hub.jp`。`wrangler.jsonc` の `ALLOWED_ORIGINS` で上書き可。コードの既定値と同じ並び）。許可外の `Origin` は 403（CORS ヘッダーなし）。`Origin` のないリクエスト（curl・サーバー間）は CORS ヘッダーなしで通す。
- リフレッシュトークンは `__Host-` Cookie（HttpOnly・Secure・SameSite=Lax・Path=/）。別オリジンの POST にはブラウザが Cookie を付けない（SameSite=Lax）＋ブラウザは POST に必ず `Origin` を付けるので、Origin の許可リストと合わせて CSRF を防ぐ。
- アクセストークンは JS がメモリに持ち、`Authorization: Bearer` で各 Worker に送る（localStorage には置かない）。

## トークン

- アクセストークン: ES256（ECDSA P-256 + SHA-256）の JWT。15 分（`AUTH_ACCESS_TTL`）。`iss=https://auth.sk-hub.jp`・`aud=sk-hub`・`sub=<accounts/{uid} の uid>`・`login_provider`・`email`・`email_verified`・`auth_time`・`sid`・`token_use=access` ＋ 互換クレーム（`sso`・`hub_id`・`google`・`skLogin`）。
- リフレッシュトークン: `rt_` + 32 バイト乱数（43 文字の base64url）。D1 には SHA-256 の 16 進だけを保存。30 日（`AUTH_REFRESH_TTL`、更新のたびに延びる）。更新のたびに付け替え（古いトークンは 401）。
- **UID は変えない**: `sub` は既存の `accounts/{uid}` の UID（`sk_uid`）。`hub_identities.accountUid` の対応表をそのまま引き継ぐ。
- `sso` は新トークンでは「SK Hub のセッションとして発行済み（匿名以外）」の意味の互換クレーム。`google` は Google ログイン＋メール確認済みのときだけ（招待制は Google 限定のまま）。`hub_id` は SK Hub ID でログインしたとき。dual verify の期間が終わったら互換クレームは外す（設計参照）。

## SK Hub ID のパスワード移行（案A: lazy migration。2026-12-30 確定）

- パスワードの保存形式: `auth_credentials(uid = identity_uid, email, scheme = 'pbkdf2-sha256', iterations = 100000, salt = b64url(16B), password_hash = b64url(32B), source = 'firebase_lazy', created_at, updated_at)`。平文は保存しない。
- `POST /auth/password/login` の流れ:
  1. D1 `auth_credentials` に同じメール（小文字）の行があれば、そこで照合（定数時間比較）。間違っていても Firebase には問い合わせない。
  2. 無ければ `FIREBASE_API_KEY` があれば Firebase の `accounts:signInWithPassword` に照合し、返った ID トークンを `verifyFirebaseToken` で確かめて（`password` プロバイダ・`email_verified`・`localId` 一致）、成功したら PBKDF2 で `auth_credentials` に保存。**Phase 6 PR 6-15**: `FIREBASE_API_KEY` が未設定なら照合せず `401 invalid-credentials`（アカウントが無いのと同じ応答）。
  3. `hub_identities/{identity_uid}.accountUid` → `accounts/{accountUid}` が実在すればその sk_uid、無ければ `accounts/{identity_uid}` が実在すれば `identity_uid`（`_workers/hub-id` の `/exchange` と同じ規則）。未連携は `403 not-linked`（`reason`: `unlinked` | `create-account` | `relink`）、`status: disabled` は `403 disabled`。**Phase 6 PR 6-15**: この読み取りは Firestore ではなく hub-data の内部 API（`GET /internal/identities/:identityUid`・`GET /internal/accounts/:uid`。`INTERNAL_KEY`）で行う。
  3'. **Phase 6 PR 6-16（新規サインアップの受け皿）**: `source = signup`（新 Auth の `POST /auth/password/signup` → `POST /auth/email/verify` 済み）の人は 3 の Firebase の読み取りをせず、`identity_uid` をそのまま sk_uid にする（旧 hub-id broker の `/create-account` と同じ `identity_uid == sk_uid` の規則）。まだ `accounts/{uid}` の行が無くてもセッションを出し、クライアントが未登録（`GET /me/account` が `account: null`）として規約同意の画面を出し、`POST /me/account`（data.sk-hub.jp）で `accounts` の行を作る。同じメールが `auth_identities`（Google など）に別アカウントとしてあれば `409 link-needed` でセッションを作らない（`account_uid` が同じ行は除く）。
  3''. **Phase 6 PR 6-16-C（移行前 SK Hub ID の「作成途中」の受け皿）**: `firebase_lazy` の人で 3 の結果が `not-linked / create-account`（`hub_identities.accountUid == identity_uid` だが `accounts/{identity_uid}` がまだ無い）のときも、認証は済んでいるので同じく `identity_uid` を sk_uid にしたセッション（`new_account: true`）を出し、`/account/` の規約同意 → `POST /me/account` で `accounts` の行を作れるようにする（別アカウントの同じメールは `409 link-needed`）。再設定メールでパスワードを新 Auth へ移した人（Firebase には新しいパスワードが無い）が従来の Firebase 経路に戻れず締め出されるのを防ぐ。移行手順は [`HUB-ID-RESET-MIGRATION.md`](HUB-ID-RESET-MIGRATION.md)。
  4. 新しいセッションを発行（`login_provider: "hub_id"`・`hub_id: true`・`sso: true`）。
- メール単位の回数制限は `RATE_LIMIT` を `pw:<SHA-256(email)>` のキーでも呼ぶ（IP 単位は POST 共通の 30 回/分）。パスワード・メール・鍵・トークンの値はログにもレスポンスにも出さない。
- 必要な環境: `DB`・`AUTH_SIGNING_JWK`・`INTERNAL_KEY`（secret。hub-data の内部 API 用。`env.DATA` サービスバインディングで `sk-hub-data` を呼ぶ。**Phase 6 PR 6-15**）。移行前の SK Hub ID（`firebase_lazy`）の sk_uid 解決と既存 uid の disabled 確認は `INTERNAL_KEY` が要り、欠けると `503 not-configured`（外部へは問い合わせない）。`SA_PRIVATE_KEY`・`SA_EMAIL`・`FIREBASE_PROJECT`（Firebase）は **Phase 6 PR 6-15 以降は要らない**（`FIREBASE_API_KEY` は移行ブリッジ `/session/exchange` と D1 に無いメールの Firebase 照合にだけ使う）。**新 Auth の新規サインアップ（`signup` / `signup_pending`）は `INTERNAL_KEY` も Firebase も無しでログインまで進める（6-16）**。
- 招待制プロダクト（SK Study・Office・Y-FILTER.）は当面 **Google 限定**。判定は `src/claims.js` の `isGoogleLogin(principal)`（`login_provider === "google" && email_verified === true`）。SK Hub ID など他のプロバイダは弾く。

## OAuth（Google / GitHub / Microsoft / LINE / Kakao）

Authorization Code + PKCE(S256) + state + nonce。クライアント ID は `wrangler.jsonc` の vars（公開）、client secret は Cloudflare Secrets（値はチャット・レポート・リポジトリに出さない）。

| プロバイダ | 状態 | Client ID（vars） | Secret（Cloudflare Secrets） | リダイレクト URI | メモ |
|---|---|---|---|---|---|
| Google | 作成済み（vault 保存済み） | `GOOGLE_OAUTH_CLIENT_ID`（`70230546608-qe49uanl320806h2a237sh0i4mgqf3ah.apps.googleusercontent.com`） | `GOOGLE_OAUTH_CLIENT_SECRET` | `https://auth.sk-hub.jp/auth/google/callback` | scope `openid email profile`・nonce・PKCE・`prompt=select_account`。id_token を Google の JWKS（`https://www.googleapis.com/oauth2/v3/certs`）で検証し、`email_verified` が true のときだけ通す |
| GitHub | 作成済み（vault 保存済み） | `GITHUB_OAUTH_CLIENT_ID`（`Ov23liURWnlmmeeuzjfq`） | `GITHUB_OAUTH_CLIENT_SECRET` | `https://auth.sk-hub.jp/auth/github/callback` | scope `read:user user:email`・state・PKCE S256（GitHub は 2025-07-14 から OAuth App も PKCE 対応。`nonce` は OIDC ではないので使わない）。`/user` の数値 id が subject、`/user/emails` の primary かつ verified のメールだけ使う。アクセストークンは保存しない |
| Microsoft | 枠は実装済み・Azure（Entra ID）のアプリ登録待ち（client_id が空のあいだ `503 not-configured`） | `MICROSOFT_OAUTH_CLIENT_ID`（空）・`MICROSOFT_OAUTH_TENANT=common` | `MICROSOFT_OAUTH_CLIENT_SECRET` | `https://auth.sk-hub.jp/auth/microsoft/callback` | scope `openid email profile`・nonce・PKCE・`response_mode=query`。id_token の `oid`（無ければ `sub`）が subject。メール確認は `xms_edov`（任意クレーム・true のときだけ通す） |
| LINE | 実装済み（Phase 6 PR 6-12-B）・secret 未投入のあいだ `503 not-configured` | `LINE_LOGIN_CHANNEL_ID`（`2012009401`） | `LINE_LOGIN_CHANNEL_SECRET`（6-12-C で投入） | `https://auth.sk-hub.jp/auth/line/callback` | LINE Login v2.1。scope `openid profile`・nonce・PKCE S256。認可 `https://access.line.me/oauth2/v2.1/authorize`、トークン `https://api.line.me/oauth2/v2.1/token`。id_token は `iss=https://access.line.me`・`aud=<チャネル ID>`・`exp`・`nonce`・`sub` を検証。**Web ログインの id_token は HS256（`LINE_LOGIN_CHANNEL_SECRET` で HMAC-SHA-256・kid なし）**、LIFF / SDK の id_token は ES256（JWKS `https://api.line.me/oauth2/v2.1/certs`・kid あり）なので両方を確かめる。メールは取らない |
| Kakao | 実装済み（Phase 6 PR 6-12-B）・secret 未投入のあいだ `503 not-configured` | `KAKAO_REST_API_KEY`（`70bc7b223690981d5e94604f3a3492e2`。旧名 `KAKAO_CLIENT_ID` でも読める） | `KAKAO_CLIENT_SECRET`（6-12-C で投入） | `https://auth.sk-hub.jp/auth/kakao/callback` | Kakao Login（OIDC）。scope `openid profile_nickname profile_image`・nonce・PKCE S256。認可 `https://kauth.kakao.com/oauth/authorize`、トークン `https://kauth.kakao.com/oauth/token`（`client_secret_post`）。id_token は RS256 を JWKS `https://kauth.kakao.com/.well-known/jwks.json` で検証。`iss=https://kauth.kakao.com`・`aud=<REST API キー>`・`exp`・`nonce`・`sub`（会員番号）。メールは取らない |

- 状態は署名付き Cookie `__Host-sk_auth_oauth`（10 分・HttpOnly・Secure・SameSite=Lax）。HMAC-SHA-256 の署名鍵は `AUTH_SIGNING_JWK` の秘密値 `d` から作る（新しいシークレットは要らない）。中身は `{ p: provider, s: state, n: nonce, v: verifier, r: return_to, e: exp }`。callback で即削除する。別プロバイダの Cookie は `saved.p !== provider` で拒否する。
- LINE / Kakao も client_id・client_secret の両方がそろわないあいだは `/auth/{line,kakao}/start`・`/callback` とも `503 not-configured` で閉じる（fail-closed。認可 URL も Cookie も出さず、外部へも問い合わせない）。
- LINE / Kakao は OIDC の id_token を必ず検証する（LINE: `iss`・`aud`・`exp`・`nonce`・`sub` と署名 HS256 / ES256、Kakao: `iss`・`aud`・`exp`・`nonce`・`sub` と署名 RS256）。`nonce` 不一致は `400 invalid-nonce`、それ以外の検証失敗は `401 invalid-id-token`。どちらもメールを取らないので `email` は空・`email_verified` は false でセッションを作り、`auth_identities` のメールは更新しない（`skLogin` は `line` / `kakao`、`sso: true`、`google` クレームは付かない）。
- `auth_identities` に無い `(provider, subject)` は自動で作らない・メール一致で自動リンクしない（`403 not-linked`）。LINE / Kakao の行は旧 `sk-api` D1 の `logins` から移す（[`LINE-KAKAO-MIGRATION-SQL.md`](LINE-KAKAO-MIGRATION-SQL.md)・6-12-C で実行）。
- **Phase 6 PR 6-16-B（未登録ユーザーの初回アカウント作成）**: `auth_identities` に行が無い場合でも、**Google / GitHub のメール確認済みプロフィール**だけは初回の SK Hub Account を作る（`src/oauth.js` の `canCreateFirstAccount`・`src/identities.js` の `newOAuthAccountUid` / `insertAuthIdentity`）。`account_uid` は `sk_` + 22 文字の乱数。セッションを出したあとは、既存の「未登録（`GET /me/account` が `account: null`）→ 規約の同意 → `POST /me/account`」の経路でアカウントを作る。同じメールが `auth_identities` の**別アカウント**に既にあるときは作らず・自動リンクもせず、`return_to` に `#sk-auth-error=link-needed` を付けて `302`（アカウントのページが既存の `#sk-auth-error` の仕組みで文言を出す）。LINE / Kakao はメールを取らないので対象外、Microsoft も対象外（どちらも未登録なら従来どおり `403 not-linked`）。既存の `auth_identities` の行のログインは変えない。
- `DELETE /auth/methods/:provider` は `line`・`kakao` の解除にも対応する（`METHOD_PROVIDERS` に追加）。
- `auth_identities(provider, subject, account_uid, email, created_at, updated_at, PRIMARY KEY (provider, subject))` で既存の sk_uid（`account_uid`）を引き継ぐ。対応表に無い人は自動でアカウントを作らない・メール一致で自動リンクしない（`403 not-linked`）。初期化は Step 0 の Firebase Auth エクスポートから（`users[].localId` → `account_uid`、`providerUserInfo[].providerId` / `rawId` → `provider` / `subject`）。
- 成功時は `302` で `return_to`（無ければ `https://account.sk-hub.jp/`）へ戻し、リフレッシュトークンだけを `__Host-sk_auth_rt` Cookie で付ける。URL にトークンは載せない。クライアントは `POST /session/refresh` でアクセストークンを受け取る。
- client_secret・認可コード・id_token・プロバイダのアクセストークンは、ログにもレスポンス本文にも出さない（D1 にも保存しない）。

### LINE / Kakao を有効にするのに必要な操作（6-12-C で行う。この PR ではしない）

1. LINE Developers（プロバイダ・LINE Login チャネル `2012009401`）: Callback URL に `https://auth.sk-hub.jp/auth/line/callback` を追加（既存の `https://api.sk-hub.jp/auth/callback/line` は移行完了まで残す）。スコープ `openid profile` のまま。
2. Kakao Developers（REST API キー `70bc7b223690981d5e94604f3a3492e2`）: Redirect URI に `https://auth.sk-hub.jp/auth/kakao/callback` を追加（既存の `https://api.sk-hub.jp/auth/callback/kakao` は残す）。Kakao Login・OIDC・同意項目（profile_nickname / profile_image）は既存のまま。
3. Cloudflare `sk-hub-auth`: `cd _workers/auth && npx wrangler secret put LINE_LOGIN_CHANNEL_SECRET` と `npx wrangler secret put KAKAO_CLIENT_SECRET`（値は Vault → 標準入力。既存 `sk-api` の `LINE_CHANNEL_SECRET`・`KAKAO_CLIENT_SECRET` と同じ値。値は画面・ログ・PR に出さない）。
4. データ移行: [`LINE-KAKAO-MIGRATION-SQL.md`](LINE-KAKAO-MIGRATION-SQL.md) の SQL テンプレートで `logins` の line 4 行・kakao 1 行を `auth_identities` へ移す。
5. フロント切替・実ログイン確認は 6-12-C（LIFF・パスキーは 6-12-D）。

### Microsoft を有効にするのに必要な操作（Azure / Entra ID のアプリ登録 1 回）

1. Azure Portal → Microsoft Entra ID → アプリの登録 → 新規登録（名前は「SK Hub Auth (Cloudflare)」など。サポートされるアカウントの種類は「この組織ディレクトリ内のアカウントと個人の Microsoft アカウント」）。
2. 「認証」→ リダイレクト URI（種類: Web）に `https://auth.sk-hub.jp/auth/microsoft/callback` を追加。
3. 「トークン構成」→ ID トークンに任意クレーム `email` と `xms_edov` を追加（メール確認に使う）。
4. 「概要」のアプリケーション（クライアント）ID を `wrangler.jsonc` の vars `MICROSOFT_OAUTH_CLIENT_ID` に、クライアント シークレットの値は Vault の名前付きシークレットに入れて `cd _workers/auth && npx wrangler secret put MICROSOFT_OAUTH_CLIENT_SECRET` で投入する（値を画面・チャット・レポート・リポジトリに出さない）。

## 認証メール（Phase 6 PR 6-11）

- 送信は Resend（`POST https://api.resend.com/emails`）。API キーは Cloudflare のシークレット `RESEND_API_KEY`、差出人は vars `AUTH_MAIL_FROM`（既定 `SK Hub Systems <noreply@sk-hub.jp>`）、リンクの先頭は vars `AUTH_LINK_BASE`（既定 `https://account.sk-hub.jp`）。
- `RESEND_API_KEY` が未設定のあいだは、メールを送る 4 口（signup・resend・reset/request・email/change/request）が `503 mail-not-configured` で閉じます（fail-closed。秘密値・登録の有無は漏らさない）。
- `RESEND_API_KEY` は auth 用に発行して `cd _workers/auth && npx wrangler secret put RESEND_API_KEY` で投入します（値は画面・チャット・ログ・リポジトリに出さない）。**sk-admin の壊れている既存の RESEND_API_KEY には触りません**。
- 既存の D1 には `auth_email_tokens` を `schema.sql` の再適用で足します（`IF NOT EXISTS` で冪等）。
- メールのリンク先（画面は PR 6-13/6-14）: 確認 `/account/id/verify/?token=…`・再設定 `/account/id/reset/?token=…`・メール変更 `/account/id/settings/?change_email_token=…`。

## 最初にすること（deploy するとき。まだやらない）

1. 署名鍵（ES256 の秘密鍵 JWK）を作って Cloudflare のシークレットに入れる。**値は画面・チャット・リポジトリに出さない**（生成した JSON をそのまま Vault の名前付きシークレットに入れ、`wrangler secret put` の標準入力へ流す）。
   ```bash
   # 例: 標準出力をそのまま secret へ（画面に出さない）
   node -e 'const c=require("node:crypto");const k=c.generateKeyPairSync("ec",{namedCurve:"P-256"}).privateKey.export({format:"jwk"});process.stdout.write(JSON.stringify({...k,kid:"k-2026-12",alg:"ES256",use:"sig"}))' \
     | (cd _workers/auth && npx wrangler secret put AUTH_SIGNING_JWK)
   ```
   `kid` を省くと RFC 7638 thumbprint の先頭 16 桁が `kid` になる。
2. D1 を作って `schema.sql` を適用し、`wrangler.jsonc` の `database_id`（仮の値）を表示値に置き換える。
   ```bash
   cd _workers/auth
   npx wrangler d1 create sk-hub-auth
   npx wrangler d1 execute sk-hub-auth --file=schema.sql --remote
   ```
   `/auth/password/login`・`/session/refresh`・`/auth/:provider/callback` などの無効化（disabled）確認と、移行前 SK Hub ID の sk_uid 解決は hub-data の内部 API を使う（**Phase 6 PR 6-15**）。`sk-hub-data` と同じ `INTERNAL_KEY` をシークレットに入れる（`wrangler secret put INTERNAL_KEY`。`wrangler.jsonc` に `DATA` サービスバインディング（`sk-hub-data`）を追加済み）。`SA_PRIVATE_KEY`（サービスアカウントの秘密鍵）はもう使わない。`FIREBASE_API_KEY`・`FIREBASE_PROJECT` は移行ブリッジ用に `wrangler.jsonc` の `vars` に残してある。
   既存の D1 に `auth_refresh_history` を足すのも `schema.sql` の再适用でよい（すべて `IF NOT EXISTS`。未适用のあいだも refresh は動くが、付け替え済みの旧トークンの再利用検知は並行更新の競合時だけになる）。
3. deploy（`cd _workers/auth && npx wrangler deploy`）。`auth.sk-hub.jp` の DNS とカスタムドメインは deploy で作られる。
4. 確認: `curl -s https://auth.sk-hub.jp/` → `{"ok":true,"service":"sk-hub-auth"}`、`curl -s https://auth.sk-hub.jp/.well-known/jwks.json` → `{"keys":[{"kty":"EC","crv":"P-256",…,"alg":"ES256","use":"sig"}]}`。

### 鍵のローテーション

新しい鍵を `AUTH_SIGNING_JWK` に入れ、前の鍵の**公開** JWK を `AUTH_VERIFY_JWKS`（公開 JWK の JSON 配列）に入れて deploy すると、切り替えのあいだ旧トークンも確かめられる。旧トークンの有効期限（最大 15 分）が切れたら `AUTH_VERIFY_JWKS` を外す。

## dual verify（Step 2 で 7 Worker に入れるとき）

`src/verify.js` の `verifyAnyToken(env, token)` は、トークンのヘッダーで新 Auth（ES256）か Firebase（RS256）かを振り分け、同じ形の principal を返します。各 Worker の `verifyIdToken` の置き換えはこの形:

```js
import { verifyAnyToken, bearer } from "../../auth/src/verify.js";

const principal = await verifyAnyToken(env, bearer(request));
if (!principal) return json(401, { error: "invalid-token" });
// principal = { source: "auth" | "firebase", uid, email, emailVerified, loginProvider, provider, authTime, expiresAt, claims }
```

- 新 Auth の鍵は `AUTH_JWKS_URL`（既定 `https://auth.sk-hub.jp/.well-known/jwks.json`）から取る（秘密鍵は要らない）。
- Firebase の方は `FIREBASE_PROJECT`（と任意で `FIREBASE_JWKS_URL`）を今までどおり env に持つ。Firebase を閉じたら `verifyFirebaseToken` を消す。
- 匿名（Windows の端末トークン・lyrics）と旧 0F8 は既定で `null`。匿名をそのまま通す API だけ `{ allowAnonymous: true }` を渡す。
- 「Google だけ」「メール確認済みだけ」などの判定は、`sign_in_provider` や `claims.sso` ではなく `principal.loginProvider`（`"google"` など）と `principal.emailVerified` を見る。
- `support/src/auth.js` の `checkDeveloper` や `admin/src/invite-mail.js` の Firestore 読みは、その人のトークンで Firestore を読む仕組みなので、新 Auth のトークン（`source: "auth"`）では読めない。Step 5 の config API（`GET /api/config/developers` 等）ができるまで、`source === "auth"` のときは新しい API に分岐する。

## テスト

```
node _workers/auth/test.mjs
```

鍵（ES256・RS256）を作り、JWKS・Firebase の公開鍵の問い合わせ・Firebase のパスワード照合・サービスアカウントの OAuth・Firestore の読み取り・D1 を差し替えて、
クレームの組み立て・`isGoogleLogin`（招待制は Google 限定）・JWT の発行と検証（改ざん・別鍵・期限切れ・iss/aud 違い・refresh 用・alg none）・
パスワードの PBKDF2（Node の `pbkdf2Sync` と同じ値・壊れた行や切り詰めを拒否）・SK Hub ID → sk_uid の解決・
dual verify・health・JWKS・CORS・`/session/exchange`・`/session/refresh`（付け替え）・`/session/logout`（失効）・`/session/me`・
（付け替え済みの旧トークンの再利用・同時更新での CAS 負け → `401 refresh-token-reused` でセッション失効、exchange・refresh・OAuth callback での Firebase `disabled` → `403 disabled`、設定不足 `503`・上流障害 `502`）、
`/auth/password/login`（初回は Firebase 照合 → D1 保存 → セッション、2 回目は D1 だけで照合、対応表の sk_uid 引き継ぎ、未連携・relink・create-account・disabled・メール未確認・誤り・障害・設定不足）、
**Phase 6 PR 6-16（新規サインアップの受け皿）: Firebase も SA も無い環境で サインアップ → メール確認 → ログイン（`uid` が `hubid_…` の identity_uid、`new_account: true`、Firebase の照合を呼ばない）・2 回目も同じ sk_uid・確認前は 403 email-not-verified・誤ったパスワードは 401、OAuth の対応表に同じメールがあれば サインアップで資格情報を作らず登録済みの知らせだけ・ログインは `409 link-needed`（同じ `account_uid` の行は除く）・メール変更の request は一致するメールに送らない、移行前の `firebase_lazy` は SA が無いと 503 not-configured のまま**、
**OAuth（Google / GitHub / Microsoft）の start（認可 URL・state/nonce/PKCE S256・署名 Cookie・不正 return_to の拒否・未設定 503）と callback（正常系・PKCE verifier と challenge の一致・auth_identities の account_uid 引き継ぎ・state 不一致・改ざん・期限切れ・別プロバイダ・nonce 違い・email_verified / xms_edov なし・aud/iss/署名/期限切れの id_token 拒否・未連携 403 not-linked（LINE / Kakao / Microsoft）・トークン交換障害 502 upstream・秘密値/コード/トークンがログとレスポンスに出ない）**、
**Phase 6 PR 6-16-B（Google / GitHub の未登録ユーザーの初回アカウント作成: `canCreateFirstAccount` の対象判定、Google / GitHub のメール確認済みの新規作成（`sk_…` の account_uid・auth_identities に 1 行・セッション・claims・`/session/me`）、2 回目は同じ account_uid で行を増やさない・return_to へ戻す、同じメールが既存 → `#sk-auth-error=link-needed` の 302 で行もセッションも作らない・既存行を書き換えない（Google / GitHub・return_to 付き）、メール未確認 → 403 email-not-verified で作らない、Microsoft は対象外で 403 not-linked、同時挿入の負けは読み直した account_uid で続ける、新 Auth だけで作った uid（`sk_…` / `hubid_…`）は `/session/refresh` で Firebase の disabled 確認を呼ばずに更新できる）**、
**Phase 6 PR 6-16-C（移行前 SK Hub ID の仮 credential から再設定メール → confirm → ログイン: 仮 credential のあいだは Firebase を呼ばず 401・再設定で `source`/`created_at` はそのまま本物のハッシュに差し替わる・`create-account` の人は 200 `new_account: true` でセッション・同じメールが別アカウントの `auth_identities` にあれば 409 link-needed・仮 credential の SQL を作る `scripts/hub-id-reset-seed-sql.mjs` の単体テスト）**、
**Phase 6 PR 6-12-B の LINE / Kakao（start の 302・redirect_uri・state・nonce・scope・PKCE S256・署名 Cookie、secret 未設定の fail-closed 503、callback の正常系（LINE: HS256 / ES256、Kakao: RS256 のモック JWKS・モック token 応答）→ auth_identities の account_uid でセッション → refresh で login_provider line/kakao・skLogin・sso、state 不一致・別プロバイダ Cookie・nonce 不一致・aud/iss/exp/alg/署名不正・sub なし・not-linked・disabled・token 交換障害 502・秘密値が出ない）**、
回数制限・設定不足（鍵・D1 なし）を確かめます（外には出ません）。

Phase 6 PR 6-11 の追加分（`test.mjs` の末尾の節・assert 324 文）: サインアップ→メール確認→ログイン、確認メール再送、パスワード再設定（列挙防止・期限切れ・単回消費・同時確定の CAS・全セッション失効）、パスワード変更（現在のパスワード / 最近の再認証・`revoke_others`）、メールアドレス変更（新メールへの確認リンク）、再認証（`auth_time` 更新と新アクセストークン）、セッション一覧・個別失効・全失効（`keep_current`）、ログイン手段の一覧・解除（`409 last-method`）、アカウント削除（再認証必須・5 表を 1 回の batch で削除）、メール未設定・送信障害時の fail-closed、メール単位の回数制限、秘密値・トークン・パスワードがログと応答に出ないことを確かめます（Resend と Firebase `accounts:lookup`（email）は fetch の差し替え）。

Phase 6 PR 6-17-A の追加分（`test.mjs` の末尾の節）: 内部 API 3 本（`/internal/password/verify`・`/internal/account/password`・`/internal/sessions/revoke-all`）の `X-Internal-Key`（ヘッダー無し・不一致 → `403 forbidden`、`INTERNAL_KEY` 未設定 → `503 not-configured`）・GET 405・未知のパス 404・JSON 不正 400・大きすぎ 413・IP の回数制限（`RATE_LIMIT`）を通さないこと・応答にキーを反射しないこと、照合（`matched` / `invalid` / `password_not_set` / `account_uid` だけ / 移行前の identity_uid→hub_identities で sk_uid 解決 / hub-data 障害 502）、パスワード変更（誤り 401・ポリシー 400・新しいパスワードで照合できる・古いパスワードは不可・`source` 引き継ぎ・その人のセッションだけ全失効・別アカウントの資格情報は 401 で不変）、全失効（件数・冪等・別ユーザーのセッションは不変）を確かめます。

## パスキー / LIFF（Phase 6 PR 6-12-D）

旧 `sk-api`（`api.sk-hub.jp`）の `/passkey/*` と `POST /auth/liff` の置き換え。旧実装は Firebase のカスタムトークンを返していたが、新 Auth では同じ場所で新しいセッション（アクセストークン＋リフレッシュ Cookie `__Host-sk_auth_rt`）を発行する。

| メソッド・パス | 中身 |
|---|---|
| `POST /passkey/register/options` | ログイン中の人（`Authorization: Bearer` 必須）にパスキーを足す準備。`{ userName, displayName }` → `{ ticket, options }`（`rp.id = PASSKEY_RP_ID`、`challenge` 32B、`pubKeyCredParams` = ES256 / RS256、`attestation: "none"`、`excludeCredentials` = 登録済み、`authenticatorSelection.residentKey: "required"`）。1 アカウント・1 rp_id につき `PASSKEY_MAX = 10` 件まで（超えると `409 too-many`）。許可 Origin は `PASSKEY_ORIGINS`（既定 `https://sk-hub.jp,https://account.sk-hub.jp`）だけ |
| `POST /passkey/register/verify` | `{ ticket, response, name }`。チャレンジは D1 `auth_passkey_challenges` から 1 回で消費（5 分で失効）。`clientDataJSON`（type `webauthn.create`・challenge・origin）・`authData`（rpIdHash・UP・AT・カウンタ）・`fmt = "none"`（attStmt 空）・COSE 公開鍵（ES256 P-256 / RS256）を検証して `auth_passkeys` に 1 行足す。同じクレデンシャルは `409 in-use` |
| `POST /passkey/login/options` | `{ ticket, options }`（`rpId`・`challenge`・`allowCredentials: []` の discoverable credential）。Origin 必須（許可外は `403 origin`） |
| `POST /passkey/login/verify` | `{ ticket, response, expectUid? }`。署名（`authenticatorData ‖ SHA-256(clientDataJSON)`・ECDSA は DER を r‖s に直して検証）・rpIdHash・UP・カウンタ（巻き戻りは `401 invalid-counter`）を検証し、`auth_passkeys.uid` の既存アカウントで **`login_provider: "passkey"`** のセッションを発行（`200 { token_type, access_token, expires_in, uid, login_provider: "passkey" }` ＋ `Set-Cookie`）。未知のクレデンシャル `404 unknown-passkey`・`expectUid` 違い `409 mismatch`・disabled（Phase 6 PR 6-15: hub-data の `hub_identities.status`）`403 disabled` |
| `POST /auth/liff`（別名 `POST /auth/line/liff`） | LINE ミニアプリ（LIFF）の `{ accessToken }`。① `GET https://api.line.me/oauth2/v2.1/verify?access_token=…` で `client_id` が許可チャネル（`LINE_LIFF_CHANNEL_IDS`。未設定なら `LINE_LOGIN_CHANNEL_ID`）かつ期限内、② `GET https://api.line.me/v2/profile` の `userId` を LINE の `sub` として `auth_identities(provider='line', subject=userId)` を引く → **`login_provider: "line"`** のセッションを発行（`200` ＋ Cookie）。未連携は `403 not-linked`（旧 sk-api の `create: true` のような自動アカウント作成はしない）。トークン不正は `401 bad-token`、Origin なし/許可外は `403 origin` |

- vars（`wrangler.jsonc` に追加済み・公開値）: `PASSKEY_RP_ID = "sk-hub.jp"`・`PASSKEY_ORIGINS = "https://sk-hub.jp,https://account.sk-hub.jp"`・`LINE_LIFF_CHANNEL_IDS = "2011967990,2011967991,2011967992,2012009401"`。新しいシークレットは不要。
- テーブル（`schema.sql` に追加）: `auth_passkeys`・`auth_passkey_challenges`。既存の D1 には `schema.sql` をもう一度流す（`CREATE TABLE IF NOT EXISTS`）。
- 旧 `sk-api` の `passkeys` 2 行（rp_id は両方 `sk-hub.jp`・公開鍵は COSE の base64url・カウンタ 0）は、[`PASSKEY-LIFF-MIGRATION-SQL.md`](PASSKEY-LIFF-MIGRATION-SQL.md) のテンプレートで `auth_passkeys` へ移す（**この PR では実行しない**）。
- フロント（`assets/hub/account.js`・`assets/hub/auth-client.js`）は `AUTH_CLIENT_V2 = true` のときだけ新 Auth の `/passkey/*`・`/auth/line/liff` を使う（既定 `false` のあいだは従来の Firebase / `api.sk-hub.jp` のまま）。
- 未対応・別 PR: `line/center.js` の表示名・アイコン（新 Auth のセッションは名前・写真を持たない）、`sk-api` 側ログイン口の停止。
- パスキーの管理（追加 PR）: `GET /auth/methods` に `passkeys`（削除用の `id`・名前・登録日・最後に使った日）と `passkey_count` を追加し、`DELETE /passkey/:pid`（最近の再認証・最後の 1 つは `409 last-method`）を足した。フロントは V2（新 Auth のセッション）のとき、アカウント画面の「サインインとセキュリティ」に一覧・追加・解除を出す（`account/account-page.js` の `renderPasskeyManager`）。ログイン前の「パスキー」は A案の中央モーダル（`dialog.acct-pk`）を開き、「パスキーで続ける」で `signIn("passkey")`（V2 なら `/passkey/login/options`・`verify`、`AUTH_CLIENT_V2 = false` では従来どおり `api.sk-hub.jp`）を呼ぶ。

## V2 ON 前の残件（後付けリンク・OAuth エラー戻し）

- **後付けリンク**: `GET /auth/:provider/link?return_to=…` でログイン中の SK Hub Account（`__Host-sk_auth_rt` のセッション）に別のプロバイダを足せる。callback は `auth_identities` に 1 行足し、`return_to` へ `#sk-auth-linked=<provider>` で戻す（セッションは新しく作らない。既存のセッションのまま）。フロントは `assets/hub/auth-client.js` の `redirectToOAuthLink`（`/auth/:provider/link`）を、`assets/hub/account.js` の `linkLogin`（V2 の新しいセッションでは Google / GitHub / Microsoft）と `account/account-page.js` の「サインインとセキュリティ」から使う。LINE / Kakao は V2 でも Firebase 側のログインのままなので、V2 のリンクは従来どおり準備中（`sk/hub-id-link-unavailable`）。
- **アカウント画面の V2 のログイン手段**: `renderLogins` は V2 のとき `GET /auth/methods` の `methods`（`password` を含む）から「つないでいる方法」を並べ、解除は `DELETE /auth/methods/:provider`（最後の 1 手段の判定はサーバー）。解除・リンクのあとは `loadNewAuthMethods` で読み直す。
- **OAuth エラー戻し**: callback の失敗は生 JSON ではなく `return_to` へ `#sk-auth-error=<理由>&sk-auth-provider=<provider>` の `302`。`assets/hub/account.js` の `externalResult` が `sk-auth-provider` も読み、`account/account-page.js` の `RETURN_ERRORS` が日本語の文言を出す（`not-linked`・`disabled`・`email-not-verified`・`oauth-denied`・`invalid-state`・`invalid-request`・`invalid-return-to`・`not-configured`・`upstream`・`server`・`in-use`・`already-linked` など）。リンク成功の `#sk-auth-linked=<provider>` は account-page.js が読んで「つなぎました」と知らせ、`#security` を開く。
- テスト: `_workers/auth/test.mjs`（callback の失敗は 302 と Location のハッシュで検証。後付けリンクの開始・成功・already-linked・in-use・未ログイン・期限切れ state・GitHub リンクを追加）、`assets/hub/auth-client.test.mjs`（`oauthLinkStartUrl`・`redirectToOAuthLink`）、`assets/hub/account-session.test.mjs`（V2 の `linkLogin`・`unlinkLogin`・`externalResult`・account-page の配線）。

## 表示用の名前・アイコン（`display_name` / `photo_url`）

- `auth_identities` に列を 2 つ足した（`display_name TEXT NOT NULL DEFAULT ''`・`photo_url TEXT NOT NULL DEFAULT ''`）。既存の `sk-hub-auth` には [`PROFILE-COLUMNS-MIGRATION-SQL.md`](PROFILE-COLUMNS-MIGRATION-SQL.md) の `ALTER TABLE` 2 行 → `sk-hub-auth` デプロイ → Pages 反映の順で当てる。
- 取り込み（OAuth callback・`POST /auth/liff`）: Google `name` / `picture`、GitHub `name`（無ければ `login`）/ `avatar_url`、Microsoft `name`、LINE `name` / `picture`（LIFF は `/v2/profile` の `displayName` / `pictureUrl`）、Kakao `nickname` / `picture`（無ければ `properties.nickname` / `properties.profile_image`）。
- サニタイズ（`src/claims.js` の `sanitizeDisplayName` / `sanitizePhotoUrl`）: 名前は制御文字を空白にして連続空白を 1 つに・前後を落とし 100 文字まで。アイコンは `https://` の URL だけ（`javascript:`・`data:`・`http:`・資格情報付きは空）で 512 文字まで。
- 保存（`src/identities.js` の `updateAuthIdentityProfile`）: `UPDATE auth_identities SET display_name = COALESCE(NULLIF(?, ''), display_name), photo_url = COALESCE(NULLIF(?, ''), photo_url), updated_at = ? WHERE provider = ? AND subject = ?`。空の値では既存の保存値を消さない。`provider` / `subject` / `account_uid` / `email` の紐付けは変えない。列がまだ無い D1 でも例外を握ってログインは続ける。
- `GET /session/me`（`readAccountProfile`）: `account_uid` で `auth_identities` を引き、名前を持つ行のうち `updated_at` がいちばん新しい行の組を返す（名前を持つ行が無ければアイコンだけの行）。保存値もここで再度サニタイズする。列がまだ無い D1 や読み取りの失敗では空文字で 200 を返す。
- フロント（`assets/hub/account-session.js`）: `sessionUserFromMe` が `display_name` / `photo_url` を `user.displayName` / `user.photoURL`（と `providerData[0]`）に入れる。`https://` 以外の `photo_url` は空にする。`reload()` でも入れ替える。本人が決めた `accounts.profile`（`account-page.js` の `profileOf`: `p.name || user.displayName`・`avatar === "letter"` なら `user.photoURL` を使わない）の優先ルールはそのまま。
- テスト: `_workers/auth/test.mjs`（プロバイダごとの取り込み・サニタイズ（`javascript:` / `data:` / `http:` / 512 文字超の拒否・名前の 100 文字切り・制御文字）・空値で消さない `COALESCE`・複数手段の優先順・`/session/me` の返却・列が無い D1 での 200 とログイン継続）、`assets/hub/account-session.test.mjs`（`displayName` / `photoURL` 反映・`javascript:` 拒否・`reload`・`profileOf` の優先ルール）。
