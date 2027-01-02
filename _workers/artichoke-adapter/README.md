# Artichoke SK 系列アダプタ（`_workers/artichoke-adapter`）

Artichoke Account（中央）と SK 系列をつなぐ Cloudflare Worker アダプタ（`sk-artichoke` / `https://artichoke.sk-hub.jp`）です。
契約は artichoke-account の `docs/SK_SERIES_SPEC.md`、設計は `work/artichoke-sk-connect/PLAN.md`（ワークスペース）に合わせています。

- 正キーは SK Hub Account の `sk_uid`。Artichoke の `user_id` = `sk_` + lowercase(`sk_uid`)
- 秘密値はこのリポジトリに無い（`wrangler secret put` で入れる。テストはダミー定数のみ）

## ファイル

| ファイル | 内容 |
|---|---|
| `src/index.js` | ルーティング・CORS（許可 Origin の完全一致のみ反射）・IP レート制限・署名検証の入口・エラーハンドリング（`createWorker({ verifyModes })` で verify の mode を差し替え可能） |
| `src/hmac.js` | HMAC-SHA256 署名検証（`timingSafeEqual`・±5 分）、署名生成 `signRequest`、ハッシュ等の小道具 |
| `src/dedup.js` | `artichoke_request_dedup` の最小メタ保存・24 時間 TTL・replay / conflict / in-progress 判定 |
| `src/storage-guard.js` | `/v1/storage/*` を `shadow_accounts` に存在する SK 所有 ID だけに許可するガード（403 `series_account_mismatch`） |
| `src/verify-modes.js` | `verify` の mode ごとの検証（`passkey` / `password`（新 Auth の内部 API 照合）/ `both`） |
| `src/shadow-password.js` | 裏アカウントの資格情報（アカウント作成時に完全ランダムなパスワードを生成し PBKDF2-HMAC-SHA-256＋ランダム salt でハッシュ化。平文は保存・返却・ログ出力しない） |
| `src/firebase.js` | 新 Auth（sk-hub-auth）の内部 API 呼び出し（`/internal/password/verify`・`/internal/account/password`・`/internal/sessions/revoke-all`。`env.AUTH` バインディング＋`X-Internal-Key: INTERNAL_KEY`）・新 Auth の ES256 アクセストークンの検証（`verifyAccountPassword`・`changeAccountPassword`・`revokeAuthSessions`・`credentialBelongsToShadow`・`verifyBearerToken`）・hub-data 経由のアカウント実在確認。**PR-A2 までの残置**: `/v1/sk/firebase-token` の RS256 カスタムトークン署名（`signCustomToken`。`SA_EMAIL`／`SA_PRIVATE_KEY`）だけが Firebase 依存として残る（Firebase Identity Toolkit・Admin REST・RS256 ID トークン検証は Phase 6 PR 6-17-A で撤去） |
| `src/http.js` | `HttpError`・JSON 応答・`normalizeId`・CORS ヘルパー |
| `src/handlers/verify.js` | `POST /v1/artichoke/verify` |
| `src/handlers/register.js` | `POST /v1/artichoke/register`（裏アカウント作成。HMAC 必須） |
| `src/handlers/store-token-hash.js` | `POST /v1/artichoke/store-token-hash`（冪等） |
| `src/handlers/data.js` | `POST /v1/artichoke/data`（トークン検証・重複排除・`/v1/storage/*`・`/v1/migrate` no-op・`/v1/sk/firebase-token` Cookie SSO ブリッジ） |
| `src/handlers/account.js` | `POST /v1/artichoke/account/{profile,usage,password,logout-all,delete}`（HMAC 必須・中央からの管理画面用） |
| `src/handlers/revoke.js` | `POST /v1/artichoke/revoke`（冪等） |
| `src/handlers/migrate.js` | `POST /v1/artichoke/migrate`（no-op。何も読まない・書かない・消さない） |
| `src/handlers/shadow.js` | `POST /v1/shadow/from-firebase`（新 Auth の ES256 アクセストークン → `shadow_id`。ログインのたびに非空の新メールへ更新、別 shadow と衝突したら `409 shadow_email_conflict`） |
| `src/handlers/sso-grant.js` | `POST /v1/shadow/sso-grant`（新 Auth の ES256 アクセストークン → Cookie SSO 用の短寿命 grant。ブラウザ公開口） |
| `src/handlers/health.js` | `GET /health`・`GET /v1/artichoke/health`（設定の有無だけ返す） |
| `schema.sql` | D1 スキーマ（`shadow_accounts`・`shadow_firebase_links`・`shadow_credentials`・`artichoke_tokens`・`artichoke_request_dedup`・`artichoke_storage`） |
| `migrations/0002_register_shadow_password.sql` | 既存本番 D1 向け差分（`shadow_credentials` を `CREATE TABLE IF NOT EXISTS` で追加。既存テーブルは変更しない） |
| `test.mjs` | ローカルテスト（`node:sqlite` のインメモリ D1 シム＋ダミー秘密値。外部通信なし） |
| `wrangler.jsonc` | Worker 設定（D1 `sk-artichoke`・変数・レート制限 2005） |

## エンドポイント

| パス | 扱い | 内容 |
|---|---|---|
| `POST /v1/artichoke/verify` | 必須 | ログイン情報の検証と pending トークンの active 昇格。mode は `passkey` / `password` / `both` |
| `POST /v1/artichoke/store-token-hash` | 必須 | トークン（SHA-256 ハッシュ）の保管。同じ payload の再送は冪等、revoked は 409 で復活させない |
| `POST /v1/artichoke/data` | 必須 | トークン検証 → SK 所有ガード → `request_id` 重複排除 → 論理パス実行。成功は HTTP 200 エンベロープ |
| `POST /v1/artichoke/revoke` | 必須 | `user_id = id` の一致行を revoked に（冪等） |
| `GET /health`・`GET /v1/artichoke/health` | 任意 | 設定の有無（boolean）だけ返す。秘密値の値は返さない |
| `POST /v1/artichoke/migrate` | 任意 | **no-op**（SK に旧 0F8 暗号化データは無い。Firestore には読み書きしない） |
| `POST /v1/artichoke/register` | 追加 | 裏アカウント（shadow）作成。HMAC 署名必須。`{ id, password?, name? }` → 201 `{ ok:true, registered:true, user:{id,name} }`（下記） |
| `POST /v1/shadow/from-firebase` | 追加口 | ブラウザから新 Auth のアクセストークン（ES256）を送り `shadow_id` を受け取る（下記） |
| `POST /v1/shadow/sso-grant` | 追加口 | ブラウザから新 Auth のアクセストークン（`Authorization: Bearer`）を送り、中央の Cookie SSO ブートストラップ用 grant を受け取る（下記） |
| `POST /v1/artichoke/account/profile` | 追加（HMAC 必須） | `shadow_accounts.name` の取得・更新（下記） |
| `POST /v1/artichoke/account/usage` | 追加（HMAC 必須） | `artichoke_storage` の合計文字数・件数（`limitChars: null`・`limits`） |
| `POST /v1/artichoke/account/password` | 追加（HMAC 必須） | 新 Auth の内部 API で現在のパスワードを照合 → 新パスワードへ更新＋その人のセッションを全失効（下記） |
| `POST /v1/artichoke/account/logout-all` | 追加（HMAC 必須） | 新 Auth のセッション（`account_uid` の `auth_sessions`）を全失効＋`artichoke_tokens` を revoked に |
| `POST /v1/artichoke/account/delete` | 追加（HMAC 必須） | パスワード照合 → SK D1 の shadow 関連行・storage・credentials を削除（SK Hub Account・新 Auth の資格情報は消さない） |

### 署名検証（`/v1/artichoke/*` の POST）

`X-Artichoke-Timestamp`＋`X-Artichoke-Signature`（HMAC-SHA256）が必要です。
署名対象は `{timestamp}\n{METHOD}\n{pathname}{search}\n{rawBody}`（`await request.text()` をそのまま、再シリアライズしない）。
タイムスタンプは ±5 分（`SERIES_TIMESTAMP_TOLERANCE_MS` で変更可）、署名比較は `timingSafeEqual`。
共有秘密は `SERIES_SECRET_SK` 優先、無ければ `SERIES_AUTH_SECRET`（32 文字以上）。
失敗は `401 series_auth_required` / `series_auth_expired` / `series_auth_invalid`、シークレット未設定は `503 series_auth_unavailable`。
本文が 400,000 文字を超えると `413 request_too_large`。

### CORS

`ALLOWED_ORIGINS`（カンマ区切り）と**完全一致**する Origin だけ反射します（`Access-Control-Allow-Origin` ＋ `Access-Control-Allow-Credentials: true` ＋ `Vary: Origin`）。
許可外の Origin は `403 origin_not_allowed`（CORS ヘッダーなし）。Origin なし（サーバー間・curl）は CORS ヘッダーなしで通します。
現在の許可 Origin: `https://sk-hub.jp`・`https://account.sk-hub.jp`・`https://yeorm.sk-hub.jp`・`https://obang.sk-hub.jp`。

### `verify` の mode

| mode | 検証内容 |
|---|---|
| `passkey` | `shadow_accounts` に `id` があり、中央で WebAuthn 検証済みの `passkey.verified === true` を HMAC チャネル上で信用する（参照実装どおり） |
| `password` | `shadow_accounts.email`（小文字）＋ `password` を、新 Auth（sk-hub-auth）の内部 API `POST /internal/password/verify`（`X-Internal-Key: INTERNAL_KEY`）で `auth_credentials`（PBKDF2-HMAC-SHA-256）に照合。戻った `identity_uid`／解決した `account_uid` がこの shadow のもの（`account_uid` の一致 or `shadow_firebase_links` のリンク）であることを確認する。パスワード・トークンは保存しない・ログに出さない。資格情報が無い人（Google などの OAuth だけ）は `password_not_set` として失敗扱い（401） |
| `both` | `password` と `passkey.verified === true` の両方 |

成功は `{ ok:true, verified:true, user:{id,name}, token_id }` で pending → active。失敗は pending 行を削除して `401 invalid_credentials`（設定不備は 5xx）。

### `data` の扱い

- 認証・トークン・ガードの失敗だけ HTTP 4xx のエラーエンベロープ。論理パスの結果（未検出 404・大きすぎ 413 など）は HTTP 200 の `{ ok:true, request_id, status, data }` に入れる。
- `request_id` は 8〜80 文字の `[A-Za-z0-9_-]`。**同じ `request_id` の再送（最大 3 回リトライ）は処理をやり直さず**、`artichoke_request_dedup` の最小メタ `{"dedup":true,"status":…,"ok":true}` から `{ ok, request_id, dedup:true, replayed:true, status }` だけを返す（本文・復号データは返さない・保存しない）。他ユーザーの `request_id` は 409 `request_id_conflict`、処理中は 409 `request_in_progress`、5xx・例外では行を DELETE して再送可能にする。
- `artichoke_request_dedup` は 24 時間を超えた行を次の要求時に掃除する（ベストエフォート）。
- 論理パス: `/v1/storage/list`・`/v1/storage/get`・`/v1/storage/put`（値 ≤ 100,000 文字、超えると `data.status: 413` `value_too_large`）・`/v1/storage/delete`・`/v1/migrate`（no-op）・`/v1/sk/firebase-token`（下記）。
- ストレージの値は `STORAGE_MASTER_KEY` 由来の AES-256-GCM（AAD に `artichoke-storage\0{user_id}\0{path}`）、保存形式 `v1.` + base64url(iv12 || ct)。パスは平文。
- **SK 所有ガード**: `/v1/storage/*` は `shadow_accounts` に存在する SK 所有 `user_id` だけ。それ以外は HTTP 403 `series_account_mismatch`。
  中央はログイン時に全系列へ同じトークンハッシュを同期し、`data` は `body.series_id` で他系列へも転送できるため、`artichoke_tokens` には他系列ユーザーの行も入りうる。ストレージ消費を防ぐためのガード。
- **`migrate` は no-op 固定**。Firestore への読み書きも、旧データを空化する処理も入れていない（`/v1/artichoke/migrate` と data 内 `/v1/migrate` の両方）。

### `POST /v1/artichoke/register`（裏アカウント作成。HMAC 必須）

千太郎さんの設計ドキュメント「SK系列」（2026-12-20）に沿った、SK 系列の裏アカウント（shadow）作成口です。中央の `handleRegister` が HMAC 署名付きのサーバー間呼び出しで使います。

- リクエスト: `{ id, password?, name? }`
  - `id`: `normalizeId`（trim＋小文字化・1–64 文字）のあと `sk_` + 1 文字以上（= `sk_` + lowercase(`sk_uid`) の shadow_id）を要求。外れは `400 invalid_id`。
  - `password`: 任意。値があるときだけ中央と同じ規則（8–128 文字・コードポイント数）で検査し、外れは `400 invalid_password`。**SK の資格情報としては使わない**（保存もハッシュ化もせず、ログにも出さない）。
  - `name`: 任意。文字列なら trim し 80 文字で切り詰め。空・未指定は `null`。
- 成功: `201 { ok: true, registered: true, user: { id, name } }`（中央は HTTP 2xx かつ `ok !== false` かつ `registered === true` を成功とみなす）
- 重複: 既に `shadow_accounts` に同じ `id` がある（`/v1/shadow/from-firebase` で作られた分も含む）→ `409 id_exists`。既存の行・資格情報は書き換えない（再送しても安全）。
- 作成時に `shadow_credentials` へ**完全ランダムなパスワード**（`crypto.getRandomValues` 32 バイト）の **PBKDF2-HMAC-SHA-256（100,000 回・16 バイトのランダム salt・32 バイト導出鍵）** ハッシュだけを保存する。平文・salt は応答にもログにも出さない（作成後は誰も知らない）。`/v1/shadow/from-firebase` の新規作成（と資格情報がまだ無い既存 shadow への初回アクセス）でも同じ資格情報を用意する。
- 表の認証は新 Auth（sk-hub-auth）のセッション。`verify` の `password` mode は新 Auth の `auth_credentials` 照合で、このランダムパスワードではログインできない（`verify` の挙動は変えていない）。
- `register` が作った行の `account_uid` には、元の UID の大文字小文字が分からないため小文字の uid を仮置きする。後で `/v1/shadow/from-firebase` が本来の UID（大文字小文字付き）で来たとき、仮置きと大文字小文字だけの違いなら同じアカウントとみなして `account_uid` を直す（大文字小文字だけが違う別人は従来どおり `409 shadow_id_conflict`）。
- **ID 長（中央 `artichoke-account` との整合）**: SK の shadow_id は `sk_` + lowercase(`sk_uid`) で 28 文字前後。中央の login / verify / data / revoke（`util.js` の `normalizeUserId`）は 1–64 文字だが、中央 `/v1/auth/register` の `validateRegisterId`（`artichoke-worker/src/index.js`）だけが 1–20 文字。SK 側は中央の他経路と同じ 1–64 文字を正として受け付ける（短縮 ID は作らない）。中央の `/v1/auth/register` から `series_id:"sk"` で登録するには、中央 `validateRegisterId` の上限を 64 に緩める調整が必要（2026-12-20 せんたろうさん回答「1: はい、やっといて大丈夫」）。中央 Worker は SK 側では変更していない。

### `POST /v1/artichoke/account/*`（管理画面用・HMAC 必須）

中央 Artichoke の `POST /v1/account/{info,name,password,logout-all,delete}` から HMAC 署名つきで呼ばれます。

- `profile` `{ id, action?: "get"|"update", name? }` → `{ ok:true, account:{ id, name, iconMimeType:null } }`。`shadow_accounts.name` だけを読み書きし、SK Hub Account 側の表示名は触らない。名前は trim・1–80 文字。未登録は `404 account_not_found`。
- `usage` `{ id }` → `{ ok:true, usage:{ usedChars, usedBytes, limitChars:null, limitBytes:null, percent:null, domains:0, items, limits:{ maxStorageValueChars:100000, maxStoragePaths:1000, maxBodyChars:400000, maxNameLength:80 } } }`。`artichoke_storage` の `SUM(value_chars)` と件数だけを数える（SK の合計上限は無し）。
- `password` `{ id, current_password, new_password }` → 成功 `{ ok:true, password_changed:true }`。
  1. `id` 正規化 → shadow 取得（無ければ 404）。`email` も `account_uid` も無ければ `409 password_not_set`。
  2. 新 Auth の内部 API `POST /internal/account/password`（`email`・`account_uid`・`current_password`・`new_password`）を呼ぶ。新 Auth が `auth_credentials` を引き、`account_uid` の一致（所有）と現在のパスワードを確かめて、新しい PBKDF2 ハッシュに差し替え、その人の `auth_sessions` を全失効する。
  3. 対応: 資格情報が無ければ `409 password_not_set`、パスワード違い・別アカウントの資格情報は `401 invalid_current_password`、新 Auth の通信異常は `502 auth_unavailable`、`INTERNAL_KEY` 未設定は `503 auth_not_configured`。
  4. `shadow_credentials` は変更しない。パスワードは保存・ログ出力しない。
- `logout-all` `{ id }` → 新 Auth の内部 API `POST /internal/sessions/revoke-all` で `account_uid` の `auth_sessions` を全失効（`auth_sessions_revoked`）し、`artichoke_tokens` の `user_id = id` を `revoked` に。
- `delete` `{ id, password }` → パスワード照合（上と同じ。失敗は 401/409）→ SK アダプタ D1 の `shadow_firebase_links`・`shadow_credentials`・`shadow_accounts`・`artichoke_storage`・`artichoke_tokens`・`artichoke_request_dedup` を削除して `{ ok:true, deleted:true, deleted_counts:{…} }`。**SK Hub Account と新 Auth の資格情報（auth_credentials）は削除しない**（SK にログインし直して `sso-grant`／`from-firebase` が来ると shadow は再作成される＝Artichoke 連携の解除に相当）。

### `POST /v1/shadow/sso-grant`（ブラウザ公開口・Cookie SSO）

`Authorization: Bearer <新 Auth（auth.sk-hub.jp）の ES256 アクセストークン>`（ES256 専用。旧 Firebase の RS256 ID トークンは受け付けない）。`/v1/shadow/from-firebase` と同じ手順で uid 解決＋shadow upsert をする。応答 `{ ok:true, id, grant }`。
`grant` は `base64url(JSON payload) + "." + base64url(HMAC-SHA256(SERIES_SECRET_SK, base64url(JSON payload)))`。
payload は `{ series_id:"sk", id, sub:<uid>, iat:<Unix 秒>, exp:<iat+60>, nonce:<18 バイト乱数 base64url 24 文字> }`。
呼び出し側（SK アカウントのページ `assets/hub/artichoke-sso.js`）は `{ series_id:"sk", id, grant }` を中央 `POST https://artichoke-account.artichoke-dg.workers.dev/v1/sso/bootstrap` に `credentials:"include"` で送る。grant は保存しない。

### data の論理パス `/v1/sk/firebase-token`（Cookie SSO ブリッジ。**PR-A2 で置き換え予定**）

`POST` のみ。SK 所有の shadow（`shadow_accounts` に存在）に限り（それ以外は HTTP 403 `series_account_mismatch`）、`account_uid` の Firebase カスタムトークン（RS256・寿命 3600 秒・claims `{ sso:true, artichoke:true, email, email_verified:true }`、**`google` は載せない**。メールが無い shadow では email クレームを省く）を作り `{ ok:true, firebase_token }` として返す。
トークンは D1・重複排除メタ・ログに保存しない（同じ `request_id` の再送は本文を返さない）。SK アカウントのページは「Artichoke の id が現在の SK ユーザーの `sk_<uid小文字>` と一致するとき（または SK 未ログインで id が `sk_` のとき）」にだけこのパスを呼び、`signInWithCustomToken` でログインする。
※ Phase 6 PR 6-17-A では **この 1 本と `signCustomToken`（`SA_EMAIL`／`SA_PRIVATE_KEY`）だけ** を Firebase 依存として残置した（PR-A1 単独マージで Artichoke→SK 自動ログインを壊さないため）。PR-A2（6-17-B）で新 Auth のセッション発行に置き換え、そのとき `SA_EMAIL`／`SA_PRIVATE_KEY` とこの節を削除する。

### `POST /v1/shadow/from-firebase`（ブラウザ公開口）

リクエスト: `{ "idToken": "<新 Auth のアクセストークン（ES256）>" }`

1. 新 Auth のアクセストークン（ES256）を `_workers/auth/src/verify.js` の `verifyAnyToken`（`AUTH_SIGNING_JWK`／`AUTH_JWKS_URL` の公開鍵）で検証する。不正は `401 invalid_token`。ES256 以外のヘッダー（旧 Firebase の RS256・alg none など）は検証せずに `401 invalid_token`。
   - 既存 shadow の更新では、非空の新しいメールなら `email` を上書きする（SK 側でメールを変えたとき用）。そのメールが別 shadow のものなら `409 shadow_email_conflict`。`name` は未設定のときだけ埋める。
2. uid 解決:
   - (a) hub-data の `accounts/{uid}` が実在 → その uid が `sk_uid`（新 Auth のトークンの sub は sk_uid）
   - (b) `login_provider == "hub_id"`（SK Hub ID）→ hub-data の `hub_identities/{uid}.accountUid` を読み、`accounts/{accountUid}` の実在を確認
   - どちらも無ければ `409 account_not_linked`（shadow は作らない）
3. `shadow_id = "sk_" + lowercase(sk_uid)` を `shadow_accounts` に upsert（`account_uid` は元の大文字小文字、`email` は小文字、`name` は displayName）。`shadow_firebase_links` に `firebase_uid → shadow_id` を張る。
   - lowercase 衝突（同じ `shadow_id` に別 `sk_uid`）は `409 shadow_id_conflict`
   - 同じメールの別 `shadow_id` は `409 shadow_email_conflict`
   - 既存 shadow は `created:false`（200）、新規は `created:true`（201）
4. 応答: `{ ok:true, shadow_id, created, login_option:"firebase", next:"sign_out_firebase_and_use_shadow_id" }`
- 表のログイン用パスワードは新 Auth の `auth_credentials` 側にある。作成時（と資格情報が無い既存 shadow の初回）には `shadow_credentials` に裏アカウント用の完全ランダムなパスワードの PBKDF2 ハッシュだけを作る（平文は保存しない・返さない）。アクセストークンは保存しない・ログに出さない。
- データ参照は **読むだけ**（hub-data の内部 API。`accounts/{uid}` の存在と `hub_identities/{uid}.accountUid`。`X-Internal-Key: INTERNAL_KEY`）。Firestore・Firebase は使わない。

## 正キーと ID

- 正キーは SK Hub Account の `sk_uid`（Firestore `accounts/{sk_uid}` の文書 ID）。
- Artichoke の `user_id`（shadow_id）は **`sk_` + lowercase(`sk_uid`)**。
  `shadow_accounts.id` にこの値、`account_uid` に元の大文字小文字の `sk_uid` を保存する。
- 複数の uid（Google ログインの `sk_uid` と SK Hub ID の `identity_uid` など）は `shadow_firebase_links` で 1 つの shadow_id に束ねる（列名・パス名はレガシーで、中身は新 Auth の uid）。
- `normalizeId` は中央と同じ「小文字 1–64 文字」。`sk_` + `sk_uid` が 64 文字を超える UID 形式の場合は要対処（sk-api の UID 形式の確認待ち）。

## 環境変数・シークレット（名前だけ。値は書かない）

| 種別 | 名前 | 用途 |
|---|---|---|
| D1 binding | `DB` | 専用 D1（`sk-artichoke`） |
| Service binding | `DATA`・`AUTH` | `sk-hub-data`（hub-data の内部 API）・`sk-hub-auth`（新 Auth の内部 API。Phase 6 PR 6-17-A） |
| Secret（優先） | `SERIES_SECRET_SK` | 系列専用の共有シークレット（32 文字以上）。あれば `SERIES_AUTH_SECRET` より優先 |
| Secret | `SERIES_AUTH_SECRET` | 共有シークレット（32 文字以上。`SERIES_SECRET_SK` が無いとき） |
| Secret | `STORAGE_MASTER_KEY` | ストレージ暗号化鍵（32 バイト base64url か 32 文字以上） |
| Secret | `INTERNAL_KEY` | `sk-hub-data` と `sk-hub-auth` の内部 API 用の共有シークレット（`X-Internal-Key`。**3 Worker とも同じ値**を入れる） |
| Secret | `SA_PRIVATE_KEY` | サービスアカウントの秘密鍵。**PR-A2（6-17-B）まで** `/v1/sk/firebase-token` のカスタムトークン署名にだけ使う（`_workers/sso` と同じ） |
| Var | `ARTICHOKE_SERIES_ID` | `sk`（固定） |
| Var | `SERIES_TIMESTAMP_TOLERANCE_MS` | タイムスタンプ許容幅（既定 300000 = ±5 分） |
| Var | `ALLOWED_ORIGINS` | 反射する許可 Origin（完全一致・カンマ区切り） |
| Var | `SA_EMAIL` | サービスアカウントのメール。**PR-A2 まで** カスタムトークン署名の iss / sub にだけ使う（`FIREBASE_API_KEY`・`FIREBASE_PROJECT` は PR 6-17-A で削除） |

`wrangler.jsonc` の `ratelimits.namespace_id` は `2005`（`sso`=2001・`billing`=2002・`hub-id`=2004 と重ならない番号）。1 分に 30 回（IP ごと、POST のみ）。

## ローカルでの確かめ方

### テスト

```sh
cd _workers/artichoke-adapter
node test.mjs     # Node 22（node:sqlite）。外部通信なし・ダミー秘密値のみ
```

69 ケース（Phase 6 PR 6-17-A 後）: 署名検証・register・shadow-password・verify（passkey / password（新 Auth の内部 API 照合・リンク確認・未設定/別 shadow/障害）・`both`・プラガブル）・store-token-hash・data・storage ガードと暗号化・migrate no-op・revoke・health（`authConfigured`）・CORS・レート制限・shadow/from-firebase（ES256 トークン・旧 RS256/alg none は 401・衝突・登録・メール更新）／account 5 エンドポイント（無署名 401・profile・usage・password（`/internal/account/password` 照合・パスワード非保存・`shadow_credentials` 不変・誤り/未設定/別アカウント/INTERNAL_KEY 未設定）・logout-all（`/internal/sessions/revoke-all`・tokens revoked）・delete（D1 のみ削除・新 Auth 不変）・`env.AUTH` バインディング経由の呼び出し）／sso-grant（認証なし 401・Origin 403・grant の形式と HMAC 検証・nonce・未連携・hub_id）／data `/v1/sk/firebase-token`（PR-A2 までの残置。カスタムトークンの署名検証・claims・google なし・非保存・403・GET 405）。Firebase の設定（`FIREBASE_API_KEY` など）なしで全ケースが通る。
（新 Auth の内部 API 3 本の単体テストは `node _workers/auth/test.mjs`）

### `wrangler dev`

```sh
cd _workers/artichoke-adapter
npx wrangler d1 execute sk-artichoke --local --file=schema.sql
# ローカル用のシークレット（.dev.vars は .gitignore 済み。ダミー値だけを書く）
#   SERIES_SECRET_SK=… / STORAGE_MASTER_KEY=… / INTERNAL_KEY=…（sk-hub-auth と同じダミー値）
npx wrangler dev
```

## デプロイ（実施済み）

- Worker: `sk-artichoke`（`https://artichoke.sk-hub.jp`、custom domain）
- D1: `sk-artichoke`（database_id `5ceb4a83-686b-495c-92cc-8fc49379fd5f`、`schema.sql` 適用済み）
- シークレット `SERIES_SECRET_SK`・`STORAGE_MASTER_KEY`・`SA_PRIVATE_KEY` は**未設定**。未設定のあいだ `/v1/artichoke/*` は 503 `series_auth_unavailable`、`/health` は設定有無 false を返す。中央からの疎通には `SERIES_SECRET_SK` の受け渡しと `wrangler secret put` が必要。
- 中央側（Artichoke）への依頼: `ALLOWED_ORIGINS` に `https://sk-hub.jp`・`https://account.sk-hub.jp` を追加してもらうこと、系列 `sk` の登録（`base_url: https://artichoke.sk-hub.jp`、`secret_env: SERIES_SECRET_SK`）。

## 再デプロイ手順

```sh
cd _workers/artichoke-adapter
node test.mjs
npx wrangler deploy
```

### D1 マイグレーション（既存本番 D1 へ `shadow_credentials` を追加）

`schema.sql` は新規作成用。既存の本番 D1（`sk-artichoke`）には差分だけを適用します（既存 5 テーブルは変更しない・`CREATE TABLE IF NOT EXISTS` なので再実行しても安全）:

```sh
cd _workers/artichoke-adapter
npx wrangler d1 execute sk-artichoke --remote --file=migrations/0002_register_shadow_password.sql
```

本番反映の順番: D1 マイグレーション → `npx wrangler deploy` →（中央 `/v1/auth/register` 経由で使う場合）中央 `artichoke-worker/src/index.js` の `validateRegisterId` の上限（現在 1–20 文字）を 64 文字に調整。

secret の投入（値はチャットに書かず、安全な経路で受け取ってから）:

```sh
npx wrangler secret put SERIES_SECRET_SK      # 系列専用（推奨）
npx wrangler secret put STORAGE_MASTER_KEY
npx wrangler secret put SA_PRIVATE_KEY        # _workers/sso と同じサービスアカウントの鍵
```

## Phase 6 PR 6-17-A のデプロイ順（マージ後）

1. **先に `sk-hub-auth`（`_workers/auth`）をデプロイ**: `cd _workers/auth && npx wrangler deploy`（内部 API 3 本を先に本番へ。古い adapter はまだ使わないので無害）。
2. **シークレットの確認**: `sk-hub-auth` と `sk-artichoke` の `INTERNAL_KEY` が同じ値であること（`sk-artichoke` は Phase 5-A から `sk-hub-data` 用に持っている値。`sk-hub-auth` は Phase 6 PR 6-15 から `sk-hub-data` 用に持っている値なので、どちらも `sk-hub-data` と同じ値ならそのまま一致する）。
3. **後に `sk-artichoke`（`_workers/artichoke-adapter`）をデプロイ**: `cd _workers/artichoke-adapter && npx wrangler deploy`（`AUTH` サービスバインディングが追加され、Firebase の照合・Admin REST が新 Auth の内部 API に切り替わる）。
4. 本番スモーク: `GET https://artichoke.sk-hub.jp/v1/artichoke/health` の `authConfigured` が `{ serviceBinding: true, internalKey: true }`、Artichoke 中央からの `verify`（password mode）・`account/password`・`logout-all`・`delete` の結合確認。
5. `SA_EMAIL` vars と `SA_PRIVATE_KEY` secret は PR-A2（Phase 6 PR 6-17-B。`/v1/sk/firebase-token` の置き換え）まで残す（PR-A1 だけでは削除しない）。

## まだやっていないこと

- 中央への系列登録・`ALLOWED_ORIGINS` 追加（先方の設定変更なので SK 側では触らない。2026-12-21 に中央側で対応中）。
- 実アカウントでの E2E（Cookie SSO の往復・パスワード変更・削除）は未実施。モックテストと本番の非破壊プローブで確認している。
- フロント統合（Cookie SSO）は `assets/hub/artichoke-sso.js`（SDK は `assets/hub/artichoke-client.js`）で実装済み（2026-12-21）。
