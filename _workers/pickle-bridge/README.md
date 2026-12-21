# ピクくん専用 Web チャットの Worker（pickle-bridge.sk-hub.jp）

`_` で始まるフォルダなので、GitHub Pages では公開されません（フロントは同じリポジトリの [`admin/ops/`](../../admin/ops/) → `https://admin.sk-hub.jp/ops/`。`_workers/admin/` の Worker が `sk-hub.jp/admin/ops/` を中継します）。
SK さん本人の Google アカウントでログインしたときだけ使える、ピクくんとの専用 Web チャットのバックエンドです。
既存の SK Hub 本番（`account.sk-hub.jp`・`hub-id.sk-hub.jp`・Firestore ルール）には触りません。

| ファイル | 中身 |
|---|---|
| `src/worker.js` | Worker 本体（`/api/messages`・`/api/send`・`/api/agent/*`・`GET /health`） |
| `schema.sql` | D1 のスキーマ（`messages` テーブル） |
| `wrangler.jsonc` | Worker の設定（`pickle-bridge.sk-hub.jp`・D1・vars・レート制限） |
| `test.mjs` | Worker のテスト（外部通信なし。D1 は `node:sqlite` のインメモリ、署名はテスト用の使い捨て RSA 鍵） |

## 認証・認可

### ユーザー向け API（`GET /api/messages`・`POST /api/send`）

フロント（`https://admin.sk-hub.jp/ops/`）が Firebase Auth（`y-filter-systems`）の Google ログインで得た ID トークンを
`Authorization: Bearer <ID トークン>` で送ります。Worker は:

1. Firebase の公開鍵（`https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com` の JWKS。kid ごとに使い回し、知らない kid は 1 回だけ取り直す）で **RS256 署名**を検証
2. `aud`（`FIREBASE_PROJECT`）・`iss`（`https://securetoken.google.com/<project>`）・`exp`・`iat`（未来すぎない）・`sub` を検証 → だめなら **401 `invalid-token`**
3. `firebase.sign_in_provider === "google.com"` を要求 → 違えば **403 `google-only`**
4. `email_verified === true` を要求 → 違えば **403 `email-not-verified`**
5. `email`（小文字に正規化）が `ALLOWED_EMAILS` にあることを要求 → 違えば **403 `not-allowed`**

トークン無しは **401 `no-token`**。許可メールの既定値は `sakueinakai2023@gmail.com` と `b1230@js.kuas.ac.jp`（`ALLOWED_EMAILS` 未設定時のみ。空文字を明示すると誰も許可しない）。

### エージェント向け API（`/api/agent/pending`・`/api/agent/reply`・`/api/agent/ack`）

`Authorization: Bearer <AGENT_API_TOKEN>` が必須です。`AGENT_API_TOKEN` は Cloudflare Worker のシークレット（`npx wrangler secret put AGENT_API_TOKEN`）で、
リポジトリにもフロントにも書きません。未設定・不一致は **401 `unauthorized`**。
比較は両方を SHA-256 にしてから全バイトを XOR する定数時間比較です。エージェント向け API には CORS ヘッダーを付けません。

### CORS

`ALLOWED_ORIGINS`（カンマ区切り・完全一致。既定は `https://admin.sk-hub.jp`）にない Origin が付いたリクエストは **403 `origin`**（CORS ヘッダーなし）。移動前のフロントの `https://sk-hub.jp` は入れていない（最小権限）。
許可 Origin へは `Access-Control-Allow-Origin` を反射し、`Authorization`・`Content-Type` を許可します（`OPTIONS` は 204）。

## エンドポイント

### `GET /api/messages`（ユーザー）

最新 200 件を古い順で返します。メールアドレスは含めません。

```json
{ "messages": [
  { "id": "…", "role": "user", "text": "…", "status": "pending", "replyTo": null, "createdAt": 1766315000000, "repliedAt": null },
  { "id": "…", "role": "agent", "text": "…", "status": "sent", "replyTo": "…", "createdAt": 1766315100000, "repliedAt": null }
] }
```

`status`: user は `pending`（確認待ち）→ `replied`（返信済み）、agent は `sent`。

### `POST /api/send`（ユーザー）

body: `{ "text": "..." }`（前後の空白を除いて 1〜4000 文字）。`201 { message }` を返し、`status` は `pending`。
空・4000 文字超は 400、20,000 文字を超える本文は 413。

### `GET /api/agent/pending`（エージェント）

未返信（`role = 'user' AND status = 'pending'`）を古い順に最大 50 件返します。

```json
{ "messages": [ { "id": "…", "text": "…", "email": "sakueinakai2023@gmail.com", "createdAt": 1766315000000, "deliveredAt": null } ] }
```

### `POST /api/agent/ack`（エージェント）

body: `{ "ids": ["…"] }`（1〜100 件）。確認した印 `delivered_at` を入れるだけで、返信済みにはしません（pending には残ります）。
応答: `200 { "ok": true, "acked": 1 }`（すでに ack 済みの id は数えない）。

### `POST /api/agent/reply`（エージェント）

body: `{ "messageId": "…", "text": "..." }`、または `{ "text": "..." }`。

- `messageId` あり: その user メッセージに返信。見つからない・user でないものは 404 `message-not-found`
- `messageId` なし: 未返信の user メッセージすべてにまとめて返信（`replyTo` は最後の 1 件。未返信が 0 件なら `replyTo: null` で agent メッセージだけ追加）

agent メッセージを 1 件追加し、対象の user メッセージを `status = 'replied'`・`replied_at` 付きにします。
応答: `201 { "ok": true, "message": { … }, "repliedIds": ["…"] }`。

### `GET /health`

`200 { "ok": true, "service": "pickle-bridge" }`。

## 運用ルール（2026-12-21 本人指示）

**Web チャットで起きた会話・決定事項への返信や共有は、Web チャット側（`POST /api/agent/reply`）にだけ返します。
Pickle アプリ側の通常チャットにはいちいち重複して送りません（アプリ側のターンを起こすときも必ず `[silent]` にして通知を出さない）。**

## セットアップ（本番デプロイは承認後）

```sh
cd _workers/pickle-bridge

# 1) D1 を作り、表示された database_id を wrangler.jsonc に貼る
npx wrangler d1 create sk-pickle-bridge
# → "database_id": "REPLACE_WITH_D1_DATABASE_ID" を置き換える

# 2) スキーマを適用
npx wrangler d1 execute sk-pickle-bridge --file=schema.sql --remote

# 3) エージェント用トークンを設定（例: openssl rand -base64 32 で生成した値。git には書かない）
npx wrangler secret put AGENT_API_TOKEN

# 4) デプロイ（zone sk-hub.jp に pickle-bridge.sk-hub.jp のカスタムドメインが作られる）
npx wrangler deploy

# 5) 確認
curl -fsS https://pickle-bridge.sk-hub.jp/health
curl -s -o /dev/null -w '%{http_code}\n' https://pickle-bridge.sk-hub.jp/api/messages          # 401
curl -s -o /dev/null -w '%{http_code}\n' -H 'Authorization: Bearer wrong' https://pickle-bridge.sk-hub.jp/api/agent/pending  # 401
```

フロントは GitHub Pages（`main` にマージすると `admin/ops/` が `https://sk-hub.jp/admin/ops/` で公開され、`https://admin.sk-hub.jp/ops/` は既存の `_workers/admin` の Worker がそのまま中継する。この Worker の deploy はいらない）。
Firebase Auth（`y-filter-systems`）の Google プロバイダと、承認済みドメインに `admin.sk-hub.jp` があることは既存の管理画面（`admin.sk-hub.jp`）のログインで実績あり（念のため Firebase コンソールで確認）。
**`firebase deploy --only firestore:rules` は絶対に実行しないこと**（この機能は Firestore を使わない）。

## テスト

```sh
node _workers/pickle-bridge/test.mjs
```

Node 22（`node:sqlite`）で動きます。外部通信・本番環境・実在の秘密値は一切使いません。
