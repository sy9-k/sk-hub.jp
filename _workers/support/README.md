# SK Hub Support の Worker（support.sk-hub.jp）

`_` で始まるフォルダなので、GitHub Pages では公開されません。

## しくみ

support.sk-hub.jp にはページを置いていません。この Worker が、来たアクセスごとに sk-hub.jp（GitHub Pages）の `/support/` を取ってきて返します。

| support.sk-hub.jp | 取ってくるところ |
|---|---|
| `/` | `https://sk-hub.jp/support/` |
| `/contact/` | `https://sk-hub.jp/support/contact/` |
| `/assets/…`・`/frameworks/…` など（`SHARED`） | `https://sk-hub.jp/` の同じパス |
| `/support/…` | `/…` に移す（記事の中の古いリンク） |
| sk-hub.jp の `/support/` にないもの | `https://sk-hub.jp/` の同じページに移す |
| `/api/…` | 中継しない。この Worker が答える（下の「サポートチャット」） |

- **記事・ページの見た目・お問い合わせを直すときは、sk-hub.jp のリポジトリにプッシュするだけ**です（この Worker の deploy はいりません）。Cloudflare に 60 秒だけ置いておくので、出るまで最大 1 分ほどかかります。
- sk-hub.jp の `/support/` を開くと、ページの最初のスクリプトで support.sk-hub.jp の同じページに移ります（`/contact/` も）。
- support.sk-hub.jp は sk-hub.jp と別の場所なので、言語・表示・サポートID・ログインは sk-hub.jp の `/assets/hub/bridge.html`（見えない iframe）から受け取ります（`support/support.js` の `SKBridge`）。

## サポートチャット（D1）

ページ右下のウィジェット（`support/chat-widget.js`・`support/chat-flows.json`）と、管理画面のお問い合わせ「チャット（D1）」タブ（`admin/inbox/chat-inbox.js`）が使う API です。
費用は Cloudflare の無料枠（Workers・D1）の範囲で動きます。D1 は**専用の DB**です。

### 初回だけ必要な手順（本番）

1. D1 の DB を作る（初回だけ）

   ```
   cd _workers/support
   npx wrangler d1 create sk-support-chat
   ```

   表示された `database_id` を `wrangler.jsonc` の `d1_databases[0].database_id` に貼り替える
   （いま入っている `00000000-0000-4000-8000-000000000000` は**仮の値**。置き換えるまで deploy は失敗します）。

2. 表を作る（初回だけ・スキーマを変えたときも同じコマンド）

   ```
   npx wrangler d1 execute sk-support-chat --file=schema.sql --remote
   ```

3. deploy する

   ```
   npx wrangler deploy
   ```

4. 確認する

   ```
   curl https://support.sk-hub.jp/api/health
   # → {"ok":true,"service":"sk-support-chat","d1":true,"project":"y-filter-systems"}
   ```

管理画面（`https://admin.sk-hub.jp/inbox/`）の「チャット（D1）」タブは、`https://admin.sk-hub.jp` からの CORS を既定で許可しています（`ADMIN_ORIGINS` を vars で変えたときだけ、カンマ区切りの Origin になります）。
ログインは Firebase Auth（`y-filter-systems`）の ID トークンを `Authorization: Bearer` で送り、Worker が公開鍵（JWKS）で署名などを確かめたうえで、Firestore の `config/developers` を読めるか（＝既存の管理者か）を確かめます。

### API

| メソッド・パス | だれが | 内容 |
|---|---|---|
| `POST /api/chat/threads` | 公開（レート制限つき） | スレッド作成。body: `{ message, route_path?, product?, support_id? }`。ランダムな `threadToken` をこの 1 回だけ返す（DB には SHA-256 のハッシュだけ） |
| `GET /api/chat/threads/:id/messages` | 本人（`X-Thread-Token` か、ログイン中の `Authorization: Bearer`） | 自分のスレッドのメッセージ |
| `POST /api/chat/threads/:id/messages` | 同上（レート制限つき） | 追加の返信（`done` のスレッドには 409） |
| `GET /api/admin/chats?status=open\|done\|all` | 管理者のみ（CORS: `admin.sk-hub.jp`） | 一覧（未読・件数つき）。期限切れの掃除もここで行う |
| `GET /api/admin/chats/:id/messages` | 管理者のみ | スレッド詳細（読んだ時刻を更新） |
| `POST /api/admin/chats/:id/reply` | 管理者のみ | 管理者の返信。body: `{ message }` |
| `PATCH /api/admin/chats/:id` | 管理者のみ | `{ status: "open" \| "done" }`。`done` で `expire_at` = 1 年後 |
| `DELETE /api/admin/chats/:id` | 管理者のみ | スレッドとメッセージを削除 |

- 文字数など: メッセージは 1〜2000 文字。`route_path` は最大 12 段・1 段 80 文字。リクエストの本文は 16KB まで。
- 完了（`done`）から 1 年たったスレッドは、管理画面の一覧を開いたときに消えます（`expire_at`）。
- D1 の結果は JSON で返し、HTML としては扱いません。画面側もすべて `textContent` で表示します。
- 表は `schema.sql`（`chat_threads`・`chat_messages`）。
- 手元のテスト（Node 22・D1 の代わりのインメモリ SQLite）: `node _workers/support/test.mjs`
- `ratelimits` の `namespace_id` は `2007`（ほかの Worker と重ならない番号）。
- `wrangler.jsonc` の `FIREBASE_PROJECT` は `y-filter-systems`。`ADMIN_ORIGINS` を足すと管理画面の許可 Origin を変えられます。

## Worker を直したとき（deploy）

```
cd _workers/support
npx wrangler deploy
```

wrangler は sakueinakai2023@gmail.com の Cloudflare アカウントにログインして使います（sk-status・sk-api と同じ）。初めての deploy で、support.sk-hub.jp の DNS とカスタムドメインが自動で作られます。

Cloudflare の「Workers Builds」（Git 連携）でこのリポジトリをつなぎ、ルートディレクトリを `_workers/support` にすると、プッシュしたら自動で deploy されるようにもできます。
