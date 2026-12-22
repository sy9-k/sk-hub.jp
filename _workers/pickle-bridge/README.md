# ピクくん専用 Web チャットの Worker（pickle-bridge.sk-hub.jp）

`_` で始まるフォルダなので、GitHub Pages では公開されません（フロントは同じリポジトリの [`admin/ops/`](../../admin/ops/) → `https://admin.sk-hub.jp/ops/`。`_workers/admin/` の Worker が `sk-hub.jp/admin/ops/` を中継します）。
SK さん本人の Google アカウントでログインしたときだけ使える、ピクくんとの専用 Web チャットのバックエンドです。
既存の SK Hub 本番（`account.sk-hub.jp`・`hub-id.sk-hub.jp`・Firestore ルール）には触りません。

| ファイル | 中身 |
|---|---|
| `src/worker.js` | Worker 本体（`/api/messages`・`/api/send`・`/api/react`・`/api/attachments/:id`・`/api/agent/*`・`GET /health`、cue 投稿時の Webhook 通知） |
| `schema.sql` | D1 のスキーマ（`messages`・`reactions`・`attachments`・`agent_status`（旧）・`channel_status`） |
| `migrations/002_channels.sql` | 既存の本番 D1 用の安全な移行 SQL（`messages.channel` 列追加・`channel_status` 新設・旧 `agent_status` の引き継ぎ） |
| `wrangler.jsonc` | Worker の設定（`pickle-bridge.sk-hub.jp`・D1・vars・レート制限） |
| `test.mjs` | Worker のテスト（外部通信なし。D1 は `node:sqlite` のインメモリ、署名はテスト用の使い捨て RSA 鍵） |

## 会話チャンネル（完全分離: `main` / `cue`）

| チャンネル ID | 表示名（送信者ラベル・タブ） | エージェント専用トークン |
|---|---|---|
| `main`（既定・既存メッセージはすべて `main`） | **ピクル (SK Hub)** | `AGENT_API_TOKEN` |
| `cue` | **Awe (SK Hub)**（bot 名 Awe ＋アプリ名 SK Hub） | `CUE_API_TOKEN`（未設定なら cue のエージェント API はすべて 401） |

- 表示名は `src/worker.js` の `BOT_NAMES` / `APP_LABEL` の 1 箇所で変えられます（画面のタブ・送信者ラベルは `GET /api/messages` の `channels[].label` を使います）。
- **エージェント API のチャンネルは Bearer トークンだけで決まります。** リクエストのボディやクエリの `channel` は無視します。トークンが同じ設定ミス（両方一致）のときも拒否します。
- `AGENT_API_TOKEN` は `main` の pending/ack/reply/react/status/attachments だけ、`CUE_API_TOKEN` は `cue` のそれだけを読み書きできます。**別チャンネルのメッセージ id を指定した ack / reply / react / 添付 GET は 404**（何も変えない）。チャンネルを跨ぐ引用（`reply_to`）も 400 `reply-to-not-found`。
- **ユーザー API**: `GET /api/messages?channel=main|cue`（省略時 `main`・不正値は 400 `channel-invalid`）、`POST /api/send` の `channel`（既定 `main`）、`POST /api/react` の `channel`（そのチャンネルのメッセージだけ）、`GET /api/attachments/:id?channel=…`（省略時 `main`）。
- **チャンネル別ステータス**: `channel_status(channel PRIMARY KEY, state, text, updated_at)`。旧 `agent_status`（単一行 `id = 1`）は残したままで、Worker は `channel_status` だけを使います（移行時に `main` へ引き継ぎ）。
- 画面（`admin/ops/`）はヘッダー直下のタブで切り替え、URL ハッシュ（`#main` / `#cue`）でリロードしても同じ部屋が開きます。未返信がある側のタブには控えめな件数ドットが出ます。切り替え時は検索・引用・添付をクリアし、下書きテキストはチャンネル別に保持。`working` の入力中表示もチャンネルごとに独立です。

## cue Webhook 通知（`CUE_WEBHOOK_URL`）

`POST /api/send` でユーザーのメッセージを保存できたあと、**`channel === "cue"` かつ `CUE_WEBHOOK_URL`（Worker Secret）が設定されているときだけ**、Awe (Cue) の受信用 Webhook へ非同期に通知します。

- 送信は `ctx.waitUntil(...)` で行い、ユーザーへの `201` レスポンスは待ちません。Webhook が 500・タイムアウト（5 秒）・例外になっても送信自体は `201` のまま成功します。
- リクエスト: `POST <CUE_WEBHOOK_URL>`、ヘッダーは `Content-Type: application/json` のみ（`Authorization` ヘッダーは付けない）、本文は `{"channel":"cue","messageId":"<messages.id>"}`。
- `https://` スキームの URL にだけ送ります（`http://` などや壊れた URL は送らずスキップ）。`channel === "main"`（`channel` 省略時を含む）では絶対に呼びません。
- **Webhook の URL 自体が秘密値**です（受け口に追加認証がないため）。このリポジトリ・フロント・vars・ログ・レスポンスには書かず、Cloudflare Worker Secret にだけ置きます。失敗時のログは `console.warn("cue webhook failed", status)` のようにステータスや例外の種類だけで、URL は含めません。

## 認証・認可

### ユーザー向け API（`GET /api/messages`・`POST /api/send`・`POST /api/react`・`GET /api/attachments/:id`）

フロント（`https://admin.sk-hub.jp/ops/`）が Firebase Auth（`y-filter-systems`）の Google ログインで得た ID トークンを
`Authorization: Bearer <ID トークン>` で送ります。Worker は:

1. Firebase の公開鍵（`https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com` の JWKS。kid ごとに使い回し、知らない kid は 1 回だけ取り直す）で **RS256 署名**を検証
2. `aud`（`FIREBASE_PROJECT`）・`iss`（`https://securetoken.google.com/<project>`）・`exp`・`iat`（未来すぎない）・`sub` を検証 → だめなら **401 `invalid-token`**
3. `firebase.sign_in_provider === "google.com"` を要求 → 違えば **403 `google-only`**
4. `email_verified === true` を要求 → 違えば **403 `email-not-verified`**
5. `email`（小文字に正規化）が `ALLOWED_EMAILS` にあることを要求 → 違えば **403 `not-allowed`**

トークン無しは **401 `no-token`**。許可メールの既定値は `sakueinakai2023@gmail.com` と `b1230@js.kuas.ac.jp`（`ALLOWED_EMAILS` 未設定時のみ。空文字を明示すると誰も許可しない）。

### エージェント向け API（`/api/agent/pending`・`/api/agent/reply`・`/api/agent/ack`・`/api/agent/react`・`/api/agent/status`・`/api/agent/attachments/:id`）

`Authorization: Bearer <AGENT_API_TOKEN | CUE_API_TOKEN>` が必須です。トークンは Cloudflare Worker のシークレット（`npx wrangler secret put AGENT_API_TOKEN` / `npx wrangler secret put CUE_API_TOKEN`）で、
リポジトリにもフロントにも書きません。未設定・不一致は **401 `unauthorized`**（`CUE_API_TOKEN` 未設定のときは cue 用エージェント API が常に 401）。
比較は両方を SHA-256 にしてから全バイトを XOR する定数時間比較です。エージェント向け API には CORS ヘッダーを付けません。

### CORS

`ALLOWED_ORIGINS`（カンマ区切り・完全一致。既定は `https://admin.sk-hub.jp`）にない Origin が付いたリクエストは **403 `origin`**（CORS ヘッダーなし）。移動前のフロントの `https://sk-hub.jp` は入れていない（最小権限）。
許可 Origin へは `Access-Control-Allow-Origin` を反射し、`Authorization`・`Content-Type` を許可します（`OPTIONS` は 204）。

## ステータス（3 段階）とリアクション・引用・添付・agent_status

- **既読 3 段階（user メッセージ）**: `delivered_at` が NULL → **送信済み** / `delivered_at` あり・未返信 → **既読**（`/api/agent/ack`）/ `replied_at` あり → **返信済み**（`/api/agent/reply`）。DB の `status` は従来どおり（user: `pending` → `replied`、agent: `sent`）で、`deliveredAt`・`repliedAt` をレスポンスに含めて画面側で 3 段階を出す。
- **リアクション（双方向）**: `👍` `✅` `👀` `🙏` の 4 種のみ。`reactions(message_id, actor, emoji, created_at)` で PK により重複を防ぐ。同じ actor が同じ絵文字を再度 POST すると削除（トグル）。actor は `user` / `agent`。
- **リプライ引用**: `POST /api/send` と `POST /api/agent/reply` は `reply_to`（camelCase の `replyTo` も可）を受け取り、存在しない id は 400 `reply-to-not-found`。`/api/agent/reply` は既存の `messageId`（返信先）もそのまま使える。引用はレスポンスの `quote: { id, role, text }`（1 行・120 文字で `…` にトリム）として返す。
- **画像添付**: D1 の `attachments` テーブルにバイト列（BLOB）を保存。1 メッセージ最大 2 枚・1 枚最大 800KB。MIME は `image/jpeg`・`image/png`・`image/webp` のみで、**先頭バイト（マジックバイト）が MIME と一致しないものは拒否**（SVG/HTML の偽装も 400 `image-content-mismatch`）。画像だけ（本文なし）のメッセージも送れる。画像バイトは `GET /api/attachments/:id`（Bearer 認証必須・`X-Content-Type-Options: nosniff`・`Cache-Control: private, no-store`）または `GET /api/agent/attachments/:id`（`AGENT_API_TOKEN`）で取得する。`/api/messages` にはメタデータ（`id, mime, size`）だけが載る。
- **agent_status（チャンネル別）**: `channel_status`（`channel` ごとに 1 行）の `state`（`idle` / `working`）と `text`（最大 80 文字）。`GET /api/messages?channel=…` の `agentStatus` に同梱（行が無いチャンネルは `idle`）。画面は `working` のときだけ末尾に控えめな 3 点アニメーション＋テキスト（空なら「入力中…」、最大 80 文字、`textContent` で描画）を出す。

## エンドポイント

### `GET /api/messages?channel=main|cue`（ユーザー）

指定チャンネル（省略時 `main`、不正値は 400 `channel-invalid`）の最新 200 件を古い順で返します。メールアドレスは含めません。
`channels: [{ id: "main", label: "ピクル (SK Hub)", pendingCount }, { id: "cue", label: "Awe (SK Hub)", pendingCount }]` も返します。

```json
{
  "channel": "main",
  "channels": [{ "id": "main", "label": "ピクル (SK Hub)", "pendingCount": 2 }, { "id": "cue", "label": "Awe (SK Hub)", "pendingCount": 0 }],
  "messages": [
    {
      "id": "…", "role": "user", "text": "…", "status": "pending",
      "deliveredAt": 1766315050000, "repliedAt": null,
      "replyTo": null, "quote": null,
      "attachments": [{ "id": "…", "mime": "image/webp", "size": 4800 }],
      "reactions": [{ "actor": "user", "emoji": "👍" }, { "actor": "agent", "emoji": "👍" }],
      "createdAt": 1766315000000
    },
    {
      "id": "…", "role": "agent", "text": "…", "status": "sent",
      "deliveredAt": null, "repliedAt": null,
      "replyTo": "…", "quote": { "id": "…", "role": "user", "text": "（引用元を 1 行にトリム）" },
      "attachments": [], "reactions": [],
      "createdAt": 1766315100000
    }
  ],
  "agentStatus": { "state": "idle", "text": "", "updatedAt": null }
}
```

`status`: user は `pending` → `replied`、agent は `sent`。画面の「送信済み／既読／返信済み」は `deliveredAt`・`repliedAt` から出す（`agentStatus` は行が無ければ `{ state: "idle", text: "", updatedAt: null }`）。

### `POST /api/send`（ユーザー）

body: `{ "channel"?: "main" | "cue", "text"?: "...", "replyTo"?: "…", "reply_to"?: "…", "images"?: [{ "mime": "image/webp", "data": "<base64>" }] }`（`channel` 省略時は `main`。引用 `reply_to` は同じチャンネルのメッセージだけ）

- 本文は 1〜4000 文字（前後の空白を除く）。**画像があるときだけ本文は空でもよい**
- `images` は最大 2 枚。各 `mime` は `image/jpeg`・`image/png`・`image/webp` のみ、`data` は標準 base64（デコード後 800KB 以内）、先頭バイトが MIME と一致すること
- 本文全体は 2,800,000 文字まで（画像 2 枚の base64 を含む）。超えると 413 `too-large`
- 応答: `201 { "message": { … } }`

エラー: `text-required` / `text-too-long` / `invalid-images` / `too-many-images` / `image-type-not-allowed` / `image-data-required` / `image-too-large` / `invalid-image-data` / `image-content-mismatch` / `reply-to-not-found` / `invalid-json` は 400、`too-large` は 413。

### `POST /api/react`（ユーザー）・`POST /api/agent/react`（エージェント）

body: `{ "channel"?: "main" | "cue", "messageId": "…", "emoji": "👍" }`（`👍` `✅` `👀` `🙏` のいずれか。ユーザーが `channel` を省略したときは `main`。エージェントはトークンのチャンネル固定）。
同じ actor が同じ絵文字をもう一度送ると削除（トグル）。対象メッセージが無ければ 404 `message-not-found`（別チャンネルの id も 404）、絵文字が 4 種以外なら 400 `emoji-not-allowed`。
応答: `200 { "ok": true, "messageId": "…", "actor": "user" | "agent", "emoji": "👍", "added": true, "reactions": [{ "actor": "…", "emoji": "…" }] }`。

### `GET /api/attachments/:id?channel=…`（ユーザー）・`GET /api/agent/attachments/:id`（エージェント）

保存した画像のバイト列を、保存時の MIME（`image/jpeg`・`image/png`・`image/webp` のみ）で返します。
`X-Content-Type-Options: nosniff`・`Cache-Control: private, no-store`・`Content-Disposition: inline`。無ければ 404。
ユーザーは `channel`（省略時 `main`）の添付だけ、エージェントはトークンのチャンネルの添付だけを取れます（別チャンネルは 404）。

### `GET /api/agent/pending`（エージェント）

トークンのチャンネルの未返信（`role = 'user' AND status = 'pending'`）を古い順に最大 50 件返します。`deliveredAt` と `attachments`（メタデータ）付き。

```json
{ "channel": "main", "messages": [ { "id": "…", "text": "…", "email": "sakueinakai2023@gmail.com", "createdAt": 1766315000000, "deliveredAt": null, "attachments": [{ "id": "…", "mime": "image/webp", "size": 4800 }] } ] }
```

### `POST /api/agent/ack`（エージェント）

body: `{ "ids": ["…"] }`（1〜100 件）。確認した印 `delivered_at` を入れるだけで、返信済みにはしません（pending には残り、画面では「既読」になる）。
応答: `200 { "ok": true, "acked": 1 }`（すでに ack 済みの id は数えない）。

### `POST /api/agent/reply`（エージェント）

body: `{ "messageId": "…", "reply_to"?: "…", "text"?: "...", "images"?: [{ "mime": "image/webp", "data": "<base64>" }] }`、または `{ "text"?: "...", "images"?: [...] }`（`replyTo` も可）。

- `messageId` あり: その user メッセージに返信。見つからない・user でないものは 404 `message-not-found`
- `messageId` なし: 未返信の user メッセージすべてにまとめて返信（`replyTo` は最後の 1 件。未返信が 0 件なら `replyTo: null` で agent メッセージだけ追加）
- `reply_to`（または `replyTo`）を明示すると、そのメッセージを引用元にする（存在しなければ 400 `reply-to-not-found`）
- `text` / `images` は `/api/send` と同じ検証（本文 1〜4000 文字、画像があるときだけ本文なし可。`images` は最大 2 枚・各 800KB 以内・`image/jpeg` / `image/png` / `image/webp` のみ＋先頭バイト一致）。失敗時は `/api/send` と同じ 400 エラーコード

agent メッセージを 1 件追加し、対象の user メッセージを `status = 'replied'`・`replied_at` 付きにします。
応答: `201 { "ok": true, "message": { …, "attachments": [{ "id": "…", "mime": "image/png", "size": 123 }] }, "repliedIds": ["…"] }`。添付した画像のバイト列は `GET /api/attachments/:id`（ユーザー側・チャンネル指定）または `GET /api/agent/attachments/:id`（エージェント側・トークンのチャンネル）で取得します。

### `POST /api/agent/status`（エージェント）

body: `{ "state": "working", "text": "確認しています…" }`（`state` は `idle` / `working`、`text` は最大 80 文字・省略可）。
**トークンのチャンネルの行だけ**を `channel_status` に upsert（ボディの `channel` は無視）。応答: `200 { "ok": true, "channel": "main", "agentStatus": { "state": "working", "text": "確認しています…", "updatedAt": 1766315200000 } }`。

### `GET /health`

`200 { "ok": true, "service": "pickle-bridge" }`。

## 運用ルール（2026-12-21 本人指示）

**Web チャットで起きた会話・決定事項への返信や共有は、Web チャット側（`POST /api/agent/reply`）にだけ返します。
Pickle アプリ側の通常チャットにはいちいち重複して送りません（アプリ側のターンを起こすときも必ず `[silent]` にして通知を出さない）。**

エージェントの動き（5 分ごとの check から呼ばれたときの例）:

1. `GET /api/agent/pending` で未返信を確認し、処理中は `POST /api/agent/status { "state": "working", "text": "確認しています…" }`
2. 確認したメッセージは `POST /api/agent/ack { "ids": [...] }`（画面では「既読」になる）
3. 必要なら添付画像を `GET /api/agent/attachments/:id` で取得
4. 返信は `POST /api/agent/reply`（引用元があれば `reply_to`）
5. 終わったら `POST /api/agent/status { "state": "idle" }`

## セットアップ（本番デプロイは承認後）

```sh
cd _workers/pickle-bridge

# 1) D1 を作り、表示された database_id を wrangler.jsonc に貼る
npx wrangler d1 create sk-pickle-bridge
# → "database_id": "REPLACE_WITH_D1_DATABASE_ID" を置き換える

# 2) スキーマを適用（新規環境: schema.sql。既存の本番 D1 は migrations/002_channels.sql を 1 回だけ）
npx wrangler d1 execute sk-pickle-bridge --file=schema.sql --remote
# 既存の本番 D1（messages.channel 列がまだ無い）:
npx wrangler d1 execute sk-pickle-bridge --file=migrations/002_channels.sql --remote

# 3) エージェント用トークンを設定（main 用・cue 用の 2 本。例: openssl rand -base64 32 で生成した値。git には書かない）
npx wrangler secret put AGENT_API_TOKEN    # main（ピクル (SK Hub)）専用
npx wrangler secret put CUE_API_TOKEN      # cue（Awe (SK Hub)）専用。未設定のあいだ cue のエージェント API は 401

# 3.5) cue 投稿の Webhook 通知先（Awe (Cue) から共有された受信用 Webhook の URL。未設定なら通知はスキップ）
# ※ 受け口に追加認証がないため URL 自体が秘密値。vars・README・コミット・チャットに書かず、このコマンドにだけ貼る
npx wrangler secret put CUE_WEBHOOK_URL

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
`test.mjs` は 386 checks（ヘルス・認証/認可・CORS・送信・ack/reply・既読 3 段階・双方向リアクションのトグル・リプライ引用の 1 行トリム・画像添付の正常系/800KB 超/SVG・HTML 偽装の拒否/認証必須/添付 GET のバイト一致・チャンネル別ステータス・レート制限・**チャンネル分離（main/cue 専用トークンのクロスアクセス拒否・引用/リアクション/添付/ack の隔離・チャンネル別 channel_status）**・**cue Webhook 通知（cue のみ POST 1 回・Content-Type と本文・Authorization なし・main/未設定では 0 回・500/例外でも 201・非 https URL の拒否・非同期でレスポンスを待たせない・失敗ログに URL を含めない）**・**移行 SQL（旧 DB への 002_channels.sql 適用と引き継ぎ）**）。
