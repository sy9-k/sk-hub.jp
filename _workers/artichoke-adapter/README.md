# Artichoke SK 系列アダプタ（`_workers/artichoke-adapter`）— ローカル実装の下書き

Artichoke Account（中央）と SK 系列をつなぐ Cloudflare Worker アダプタの **ローカル実装** です。
契約は artichoke-account の `docs/SK_SERIES_SPEC.md`、設計は `work/artichoke-sk-connect/PLAN.md`（ワークスペース）に合わせています。

> **状態: ローカル実装・ローカルテストのみ。**
> 本番デプロイ・本番 D1 作成・`wrangler secret put`・中央への系列登録・Firestore ルール変更はまだ行っていません（すべて SK の承認後）。
> このリポジトリに入っている秘密値はゼロです（テストもダミー定数のみ）。

## ファイル

| ファイル | 内容 |
|---|---|
| `src/index.js` | ルーティング・署名検証の入口・エラーハンドリング（`createWorker({ verifyModes })` で verify の mode を差し替え可能） |
| `src/hmac.js` | HMAC-SHA256 署名検証（`timingSafeEqual`・±5 分）、署名生成 `signRequest`、ハッシュ等の小道具 |
| `src/dedup.js` | `request_dedup` の最小メタ保存・24 時間 TTL・replay / conflict / in-progress 判定 |
| `src/storage-guard.js` | `/v1/storage/*` を `shadow_accounts` に存在する SK 所有 ID だけに許可するガード |
| `src/verify-modes.js` | `verify` の mode ごとの検証（プラガブル。いまは `passkey` のみ実動、`password`/`both` は仮実装） |
| `src/http.js` | `HttpError`・JSON 応答・`normalizeId` などの共通処理 |
| `src/handlers/verify.js` | `POST /v1/artichoke/verify` |
| `src/handlers/store-token-hash.js` | `POST /v1/artichoke/store-token-hash`（冪等） |
| `src/handlers/data.js` | `POST /v1/artichoke/data`（トークン検証・重複排除・`/v1/storage/*`・`/v1/migrate` no-op） |
| `src/handlers/revoke.js` | `POST /v1/artichoke/revoke`（冪等） |
| `src/handlers/migrate.js` | `POST /v1/artichoke/migrate`（no-op。何も読まない・書かない・消さない） |
| `src/handlers/health.js` | `GET /health`・`GET /v1/artichoke/health`（設定の有無だけ返す） |
| `schema.sql` | D1 スキーマ（`shadow_accounts`・`shadow_firebase_links`・`token_hashes`・`request_dedup`・`artichoke_storage`） |
| `test.mjs` | ローカルテスト（`node:sqlite` のインメモリ D1 シム＋ダミー秘密値。外部通信なし） |
| `wrangler.jsonc` | Worker 設定の下書き（`database_id` は `TO_BE_FILLED_BY_SK`、`ALLOWED_ORIGINS` は空） |

## エンドポイント

| パス | 扱い | 内容 |
|---|---|---|
| `POST /v1/artichoke/verify` | 必須 | ログイン情報の検証と pending トークンの active 昇格。mode は `src/verify-modes.js` で分岐 |
| `POST /v1/artichoke/store-token-hash` | 必須 | トークン（SHA-256 ハッシュ）の保管。同じ payload の再送は冪等、revoked は 409 で復活させない |
| `POST /v1/artichoke/data` | 必須 | トークン検証 → SK 所有ガード → `request_id` 重複排除 → 論理パス実行。成功は HTTP 200 エンベロープ |
| `POST /v1/artichoke/revoke` | 必須 | `user_id = id` の一致行を revoked に（冪等） |
| `GET /health`・`GET /v1/artichoke/health` | 任意 | 設定の有無（boolean）だけ返す。秘密値の値は返さない |
| `POST /v1/artichoke/migrate` | 任意 | **no-op**（SK に旧 0F8 暗号化データは無い。`{ok:true, migrated:false, empty:true, ...}`） |
| `POST /v1/artichoke/register` | なし | 404。SK のアカウント作成は SK 側の Firebase で行い、中央の `/v1/auth/register` は使わない |

`/v1/artichoke/*`（POST）はすべて `X-Artichoke-Timestamp`＋`X-Artichoke-Signature`（HMAC-SHA256）が必要です。
署名対象は `{timestamp}\n{METHOD}\n{pathname}{search}\n{rawBody}`（本文は再シリアライズしない）。
タイムスタンプは ±5 分（`SERIES_TIMESTAMP_TOLERANCE_MS` で変更可）、署名比較は `timingSafeEqual`。
失敗は `401 series_auth_required` / `series_auth_expired` / `series_auth_invalid`、シークレット未設定は `503 series_auth_unavailable`。

### `data` の扱い

- 認証・トークン・ガードの失敗だけ HTTP 4xx のエラーエンベロープ。論理パスの結果（未検出 404・大きすぎ 413 など）は HTTP 200 の `{ ok:true, request_id, status, data }` に入れる。
- `request_id` は 8〜80 文字の `[A-Za-z0-9_-]`。**同じ `request_id` の再送（最大 3 回リトライ）は処理をやり直さず**、`request_dedup` の最小メタ `{"dedup":true,"status":…,"ok":true}` から `{ ok, request_id, dedup:true, replayed:true, status }` だけを返す（本文・復号データは返さない・保存しない）。他ユーザーの `request_id` は 409 `request_id_conflict`、処理中は 409 `request_in_progress`。
- `request_dedup` は 24 時間を超えた行を次の要求時に掃除する（ベストエフォート）。
- 論理パス: `/v1/storage/list`・`/v1/storage/get`・`/v1/storage/put`（値 ≤ 100,000 文字、超えると `data.status: 413`）・`/v1/storage/delete`・`/v1/migrate`（no-op）。
- ストレージの値は `STORAGE_MASTER_KEY` 由来の AES-256-GCM（AAD に `artichoke-storage\0{user_id}\0{path}`）、保存形式 `v1.` + base64url(iv12 || ct)。パスは平文。
- **SK 所有ガード**: `/v1/storage/*` は `shadow_accounts` に存在する SK 所有 `user_id` だけ。それ以外は HTTP 403 `series_account_mismatch`。
  中央はログイン時に全系列へ同じトークンハッシュを同期し、`data` は `body.series_id` で他系列へも転送できるため、`token_hashes` には他系列ユーザーの行も入りうる。ストレージ消費を防ぐためのガード。
- **`migrate` は no-op 固定**。Firestore への読み書きも、旧データを空化する処理も入れていない（`/v1/artichoke/migrate` と data 内 `/v1/migrate` の両方）。

## 正キーと ID

- 正キーは SK Hub Account の `sk_uid`（Firestore `accounts/{sk_uid}` の文書 ID）。
- Artichoke の `user_id`（shadow_id）は **`sk_` + lowercase(`sk_uid`)**。
  `shadow_accounts.id` にこの値、`account_uid` に元の大文字小文字の `sk_uid` を保存する。
- 複数の Firebase UID（Google の `sk_uid` と SK Hub ID の `identity_uid` など）は `shadow_firebase_links` で 1 つの shadow_id に束ねる。
- `normalizeId` は中央と同じ「小文字 1–64 文字」。`sk_` + `sk_uid` が 64 文字を超える UID 形式の場合は要対処（sk-api の UID 形式の確認待ち）。

## ブートストラップ（`verify` の mode 分岐はプラガブル）

最初の Artichoke ログイン手段（PLAN.md §6①）は先方と協議中です。そのため `verify` の mode 検証は `src/verify-modes.js` のレジストリに分離してあります。

- `passkey`: 参照実装どおり、中央で WebAuthn 検証済みの印（`passkey.verified === true`）を HMAC チャネル上で信用する（実動）。
- `password` / `both`: **仮実装**。いまは常に `{ verified: false }` → 401 `invalid_credentials`。秘密値もパスワードも読みません。
- 差し替え方: `VERIFY_MODES` に verifier を 1 つ足す（`async ({ env, body, id, account, mode }) => ({ verified, name? })`）、または外から `createWorker({ verifyModes: { … } })` で注入する。テストに `mode: "ticket"` を注入して動く例があります。

## 環境変数・シークレット（名前だけ。値は書かない）

| 種別 | 名前 | 用途 |
|---|---|---|
| D1 binding | `DB` | 専用 D1（`sk-artichoke`） |
| Secret（優先） | `SERIES_SECRET_SK` | 系列専用の共有シークレット（32 文字以上）。あれば `SERIES_AUTH_SECRET` より優先 |
| Secret | `SERIES_AUTH_SECRET` | 共有シークレット（32 文字以上。`SERIES_SECRET_SK` が無いとき） |
| Secret | `STORAGE_MASTER_KEY` | ストレージ暗号化鍵（32 バイト base64url か 32 文字以上） |
| Var | `ARTICHOKE_SERIES_ID` | `sk`（固定） |
| Var | `SERIES_TIMESTAMP_TOLERANCE_MS` | タイムスタンプ許容幅（既定 300000 = ±5 分） |
| Var | `ALLOWED_ORIGINS` | ブラウザ公開口（Phase 2）用。**先方の (c) 返答待ちで未確定。いまは空** |

将来（Phase 2・未実装）: `/v1/shadow/from-firebase` で `FIREBASE_PROJECT_ID` 等、パスワード検証を入れる場合は `FIREBASE_API_KEY` など。いずれもこの下書きでは使いません。

`wrangler.jsonc` の `ratelimits.namespace_id` は仮に `2003`（`sso`=2001、`billing`=2002 と重ならない番号）。deploy 前に確認すること。

## ローカルでの確かめ方

### テスト（検証済み）

```sh
cd _workers/artichoke-adapter
node test.mjs     # Node 22（node:sqlite）。外部通信なし・ダミー秘密値のみ
```

29 ケース: 正常署名 / 時刻ずれ拒否 / 改ざん拒否 / 同一 `request_id` 3 回リトライで 1 回だけ処理 / dedup TTL 期限切れと掃除 / storage ガード拒否 / migrate が no-op / verify のモード差し替え / 各 401・409・413 / health が秘密値を含まない、など。

### `wrangler dev`（手順のみ・この下書きでは未実行）

```sh
cd _workers/artichoke-adapter
# 1. D1 を作る（本番 D1 の作成は SK の承認後。ローカルだけなら --local で実行）
#    npx wrangler d1 create sk-artichoke   → 返った database_id を wrangler.jsonc に入れる（いまは TO_BE_FILLED_BY_SK）
npx wrangler d1 execute sk-artichoke --local --file=schema.sql
# 2. ローカル用のシークレット（.dev.vars は .gitignore 済み。ダミー値だけを書く）
#    SERIES_SECRET_SK=…（32 文字以上のダミー）
#    STORAGE_MASTER_KEY=…（32 文字以上のダミー）
npx wrangler dev
# 3. 例: GET http://localhost:8787/v1/artichoke/health
```

`wrangler` が入っていない環境でも `node test.mjs` が fetch ハンドラを直接叩いて 4 本の必須エンドポイントの疎通を確認します。

## 本番へ進む前に必要な作業（すべて SK の承認後）

1. D1 データベース `sk-artichoke` を作成し、`schema.sql` を適用（`--remote`）。
2. `wrangler.jsonc` の `database_id` と `ALLOWED_ORIGINS`（先方の (c) の答え合わせ後）を埋める。
3. シークレットを投入: `SERIES_SECRET_SK`（または `SERIES_AUTH_SECRET`）、`STORAGE_MASTER_KEY`。受け渡しはチャット以外の安全な経路で先方と決める。
4. 中央に系列 `sk` を登録（`POST /v1/admin/series`、`base_url: https://artichoke.sk-hub.jp`、`secret_env: SERIES_SECRET_SK`）。
5. `wrangler deploy`。
6. Phase 2（別作業）: `/v1/shadow/from-firebase`（Firebase ID トークン検証 → `sk_uid` 解決 → `shadow_accounts` / `shadow_firebase_links` 登録）、フロント統合（SK ログイン完了後に Artichoke セッションを取得）、ログアウト時の失効。

## 先方（せんたろうさん側）の返答待ちで残る穴

- **(a) ブートストラップ方式**（協議中）: `verify` は `passkey` のみ実動。`password` / `both` は仮実装で常に失敗する。短命ログンチケットなどの方式が決まったら `src/verify-modes.js` に足して差し替える。
- **(c) `ALLOWED_ORIGINS`**（確認中）: 中央の `/login` の `frame-ancestors`・CORS・`/v1/sso/check` の `return_to` に `https://sk-hub.jp` / `https://account.sk-hub.jp` を追加してもらう必要がある。アダプタ側の `ALLOWED_ORIGINS`（いまは空）もそれに合わせて決める。**ブラウザ公開口はまだ実装していないので、いまは値が必要ない**。
- **パスキー RP / 関連オリジン（(d) の共有済み事実）**: `https://artichoke-d-g.github.io/.well-known/webauthn` は**ファイル配置済み**だが、GitHub Pages が `Content-Type: application/octet-stream` で返す仕様のため、Chrome の Related Origin Requests（`application/json` 必須）が成立しないことが実測で判明している。そのため現在は `passkey.html` 中継 iframe 方式で運用中。→ SK のオリジン（`https://sk-hub.jp` 等）から SDK の直接 `login({ mode: "passkey" })` を呼ぶ経路は当分使えない前提で、ログイン UI は中継 iframe（Artichoke `/login` の popup）経由を基本にする。
- **(b) `sk_` 接頭辞の `user_id` 読み替え**（確認中）: `sk_` + lowercase(`sk_uid`) と `shadow_accounts` の形で進める前提。承認前に `hub_identities` 読み取り（identity_uid → sk_uid）は入れていない。
- **(e) 細かい確認・(f) 位置づけの認識合わせ・秘密値の受け渡し方法**（確認中）。

## この下書きでやっていないこと

- deploy / `wrangler secret put` / 本番 D1・Firestore・Worker の作成や変更 / Firestore ルール変更 / `main` へのマージ / 実在の秘密値の生成・保存。
- `/v1/shadow/from-firebase`（Firebase ID トークンの検証と `sk_uid` 解決）・フロント統合（Step 2）。
- `sk-api`・`_workers/sso`・既存 Worker への変更。
