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
| `/api/…` | 中継しない。この Worker が答える（下の「サポートチャット」「サポート記事（D1）」） |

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

## サポート記事（D1）

2026-12-29 から、お知らせ・サポート記事の正（唯一の置き場所）は Cloudflare D1 の `articles` テーブル（この Worker の DB `sk-support-chat`）です。
これまでは Firestore（`y-filter-systems` の `articles`）が本体で、`support/articles.json` が予備でした。Firestore の記事は消していません・変えていませんが、いまは Cloudflare が空・届かないときの予備（読み取り専用）だけです。

| メソッド・パス | だれが | 内容 |
|---|---|---|
| `GET /api/articles` | 公開（CORS は許可した Origin） | 公開中の記事（`published = 1`）。`support/articles.json` と同じ形（本文は段落のリスト、訳は `i18n`）。`{ source, version, count, articles }`、`ETag` つき |
| `GET /api/admin/articles` | 管理者のみ | 下書きも含む全記事（記事エディターが読む。本文は書き方の文字列のまま） |
| `PUT /api/admin/articles/:id` | 管理者のみ | 保存（新規は 201、更新は 200）。body は記事エディターの入力そのまま（`regions` を省略すると消えるので、画面側は今の値を渡す） |
| `DELETE /api/admin/articles/:id` | 管理者のみ | 削除 |

- 画面側（`support/articles.js` の `window.SKArticles`）は、まず `GET /api/articles` を読み、1 本でもあればそれを使います（Firestore は読みません）。空・失敗のときだけ、これまでどおり Firestore＋`support/articles.json` の合算に戻ります。
- 記事エディター（`admin.sk-hub.jp/articles/`）とダッシュボードの「公開中の記事」も、この API（D1）を読み書きします。Firestore の `articles` にはもう書きません。
- 記事の中身（本番データ）はリポジトリに入れません。下の手順で D1 へ流し込みます。

### 本番へ反映する手順（記事の移行）

順番どおりに進めます。**`support/articles.json`・`support/chat-flows.json`・`support/chat-widget.*` は、関係する他の変更（記事追加・チャット分岐）と合流してから**、下の順で行います。

1. 他タスク（記事追加・チャット分岐）の PR を main にマージする（記事追加が `support/articles.json` にだけ入っている場合は、次の移行で一緒に吸い上げる）
2. `schema.sql` を D1 に当てる（`articles` テーブルが増える。何度でも実行できる）

   ```
   cd _workers/support
   npx wrangler d1 execute sk-support-chat --file=schema.sql --remote
   ```

3. 記事を移行する（リポジトリのルートで。Firestore の公開記事を読み取り専用で読み、`support/articles.json` だけにある記事も合わせて、いまの公開と同じ顔ぶれの SQL を作る）

   ```
   node _workers/support/scripts/migrate-articles.mjs --out-dir /tmp/sk-articles-migration
   # → /tmp/sk-articles-migration/articles-seed.sql（件数などは標準出力）
   ```

4. できた SQL を D1 に流す

   ```
   cd _workers/support
   npx wrangler d1 execute sk-support-chat --file=/tmp/sk-articles-migration/articles-seed.sql --remote
   ```

5. この PR をマージし、**Worker を deploy**する（API と記事エディターの切り替えを本番に出す）

   ```
   cd _workers/support
   npx wrangler deploy
   ```

6. 確認する

   ```
   curl -s https://support.sk-hub.jp/api/articles | head -c 300
   # → {"source":"cloudflare","version":"a75-...","count":75,"articles":[...
   ```

   `https://support.sk-hub.jp/` の一覧・記事・検索・チャットの「記事から探す」が見え方そのままで、記事エディターから保存・削除できること。ダッシュボードの「公開中の記事」が D1 の件数になること。

- 記事を後から足す・直すときは記事エディター（`admin.sk-hub.jp/articles/`）で。すぐ D1 に入り、サポートのページは次の読み直し（`ETag`）で新しい内容になる。
- `_workers/status/src/targets.js` の記事の監視先は、まだ `https://support.sk-hub.jp/articles.json` のまま（別の Worker の deploy が要るので、この移行では変えていない）。`https://support.sk-hub.jp/api/articles` に変えるのが次の候補。

### 元に戻す（ロールバック）

Firestore の記事は消していない・変えていないので、**この変更を revert して Worker を deploy し直す**と、これまでどおり Firestore＋`support/articles.json` の合算に戻ります。

```
git revert <マージコミット>   # PR の Revert ボタンでもよい
cd _workers/support && npx wrangler deploy
```

- 記事エディターも Firestore への保存に戻る（revert に含まれる）。
- D1 の `articles` テーブルは残っていても害はない（前の画面は読まない）。消すなら `npx wrangler d1 execute sk-support-chat --command="DROP TABLE articles" --remote`（D1 にだけ書いた記事は消えるので、必要なら先に書き出す）。
- 画面の読み込みだけ前に戻すなら、`support/articles.js` の `load()` で `fromCloudflare()` の結果を使う分岐を外す。

### 移行の中身と注意

- いま公開されている顔ぶれ ＝ Firestore の公開記事（`published == true`）＋ `support/articles.json` にだけある記事（同じ ID は Firestore を優先）。合流の規則は、これまで `support/articles.js` の合算と同じ。
- 既定（`--mode insert-missing`）は、D1 にまだない ID だけを足す。**D1 にある記事は上書きしない**（移行後に記事エディターで直した記事を、再実行で古い内容に戻さないため）。取り込み元の内容で上書きしたいときだけ `--mode upsert`。
- 手元で確かめるときは `--local-db /tmp/sk-support.sqlite`（`node:sqlite` に `schema.sql` を当てて流す）。テストは `node _workers/support/test.mjs` と `node _workers/support/test-migrate.mjs`。
- `articles` の列: `id`（記事 ID）・`type`（guide / news）・`important`・`date`・`category`・`title`・`summary`・`body`・`sort_order`・`regions`（JSON）・`published`・`translations`（JSON）・`source`・`source_updated_at`・`created_at`・`updated_at`。本文は記事エディターと同じ「書き方の文字列」で持ち、公開 API が段落のリストに直す（`src/articles.js` の `parseBody` は `support/articles.js` と同じ規則）。
- 訳は Firestore にあった言語（`translations` のキー）をそのまま `translations` に入れる。訳のない言語は、これまでどおり日本語のままで出る。

## Worker を直したとき（deploy）

```
cd _workers/support
npx wrangler deploy
```

wrangler は sakueinakai2023@gmail.com の Cloudflare アカウントにログインして使います（sk-status・sk-api と同じ）。初めての deploy で、support.sk-hub.jp の DNS とカスタムドメインが自動で作られます。

Cloudflare の「Workers Builds」（Git 連携）でこのリポジトリをつなぎ、ルートディレクトリを `_workers/support` にすると、プッシュしたら自動で deploy されるようにもできます。
