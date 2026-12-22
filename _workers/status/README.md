# SK Hub ステータス（status.sk-hub.jp）の Worker

`_` で始まるフォルダなので、GitHub Pages では公開されません。
`sy9-k/sk-hub.jp` の外（GitHub 未登録のローカルリポジトリ `sk-status`）にあったステータスページを、このリポジトリへ新しく作り直したものです。

## しくみ

- **Cloudflare Worker 単体で完結**します。シークレット不要・D1/KV なしでもそのまま動きます。
- アクセスごとに、監視対象 16 件へ並列に HTTPS の GET を送り、応答コードと時間（ms）を測ります。
  - 2.5 秒以上かかった正常応答は「遅延」、つながらない・エラー応答は「停止」。
  - 確認結果は 30 秒メモリに置いて使い回します（`?refresh=1` の手動更新は、前回の確認から 10 秒たっていれば確認し直します）。
- ページ（`/`）は Sky Gureum の基準（白面＋1px の線・角丸 24〜28px・影なし・ライト専用・ピルボード・Google Sans Flex + Noto Sans JP 300）で、1 分ごとに自動更新します（タブが隠れているときは止まります）。

| パス | 出すもの |
|---|---|
| `/`・`/index.html` | ステータスページ（HTML） |
| `/style.css`・`/app.js`・`/favicon.svg` | ページの部品（別ファイル。CSP は `'self'` のみ） |
| `/robots.txt` | `Allow: /` |
| `/api/status` | 現在の状態（JSON・CORS `*`・`Cache-Control` 付き） |

セキュリティヘッダー（CSP `default-src 'none'` / `script-src 'self'` / `frame-ancestors 'none'`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy`、`Strict-Transport-Security`、`Permissions-Policy`）を付けています。

## 監視対象（現行 `status.sk-hub.jp` の `/api/status` から引き継ぎ）

| グループ | id | 名前 | 確認するアドレス（Worker の中） | ページのリンク |
|---|---|---|---|---|
| サイト | site | ウェブサイト | `https://sk-hub.jp/` | https://sk-hub.jp/ |
| サイト | old | 古いアドレス | `https://sy9-k.github.io/` | https://sy9-k.github.io/ |
| アプリ | malu | MALU | `https://sk-hub.jp/dictionary/` | https://sk-hub.jp/dictionary/ |
| アプリ | nagi | Nagi | `https://sk-hub.jp/nagi/` | https://sk-hub.jp/nagi/ |
| アプリ | toolbox | SK's Toolbox | `https://sk-hub.jp/toolbox/` | https://sk-hub.jp/toolbox/ |
| アプリ | lab | SK's Lab | `https://sk-hub.jp/lab/` | https://sk-hub.jp/lab/ |
| アプリ | view | SK Share | `https://sk-hub.jp/view/` | https://sk-hub.jp/view/ |
| アプリ | console | 管理コンソール | `https://sk-hub.jp/y-filter/` | https://sk-hub.jp/y-filter/ |
| SK Hub Systems | database | データベース | Firestore REST `…/databases/(default)`（401 でも正常） | https://sk-hub.jp/sk-hub-systems/ |
| SK Hub Systems | blocklist | ブロックリストの配信 | Firestore の公開ドキュメント `config/categories`（版番号を note に表示） | https://sk-hub.jp/sk-hub-systems/ |
| SK Hub Systems | accesscheck | アクセスチェック | `https://sk-hub.jp/frameworks/check.js` | https://sk-hub.jp/sk-hub-systems/ |
| SK Hub Systems | login | アカウントのログイン | `https://account.sk-hub.jp/` | https://account.sk-hub.jp/ |
| SK Hub Systems | articles | お知らせ・サポート記事の配信 | `https://support.sk-hub.jp/articles.json` | https://support.sk-hub.jp/ |
| SK Hub Systems | contact | お問い合わせ | `https://support.sk-hub.jp/contact/` | https://support.sk-hub.jp/contact/ |
| 外部サービス | line | LINE ミニアプリ | `https://liff.line.me/2012009401-6XZgXLIL` | https://sk-hub.jp/line/ |
| 外部サービス | newtab | Newtab（Search3958） | `https://search3958.github.io/newtab/` | https://search3958.github.io/newtab/ |

- 対象・閾値（`SLOW_MS` 2500 / `TIMEOUT_MS` 8000）は `src/targets.js` で変えます。
- **整理対象**: `newtab`（Newtab（Search3958））は現行本番の監視対象をそのまま引き継いだものです。0F8/Search3958 系列との連携は 2026-12-20 に終了済みなので、残すか外すかはユーザーの判断待ちです（勝手に本番と食い違う構成にはしていません）。

## `/api/status` の形

```json
{
  "generatedAt": 1797904994333,
  "checkedAt": 1797904815558,
  "today": "2026-12-22",
  "showDays": 90,
  "slowMs": 2500,
  "timeoutMs": 8000,
  "summary": { "state": "ok", "ok": 16, "slow": 0, "down": 0, "total": 16 },
  "groups": [
    { "name": "サイト", "items": [
      { "id": "site", "name": "ウェブサイト", "desc": "sk-hub.jp（GitHub Pages）", "link": "https://sk-hub.jp/", "linkLabel": "sk-hub.jp を開く",
        "state": "ok", "ms": 194, "status": 200, "note": null, "error": null, "checkedAt": 1797904815558 }
    ]}
  ]
}
```

- `state` は `ok` / `slow` / `down`。`summary.state` は `down` があれば `down`、なければ `slow` があれば `slow`、それ以外は `ok`。
- 内部エラー時は 500 と `{ "error": "internal_error", "message": "…" }` の JSON を返します。
- `GET` / `HEAD` / `OPTIONS` に対応（`Access-Control-Allow-Origin: *`）。

## 履歴（任意・D1）

90 日分のバー（稼働率）は、D1 を結び付けたときだけ記録・表示します。**未設定でもエラーにならず、そのときは `days` が付かずバーも出ません。**

1. D1 を作る（例: `npx wrangler d1 create sk-status-history`）
2. `wrangler.jsonc` のコメントを外して `STATUS_DB` を結び付ける
3. `schema.sql` を実行: `npx wrangler d1 execute sk-status-history --remote --file=schema.sql`
4. `npx wrangler deploy`

`src/history.js` が 5 分ごとの確認ごとに `status_samples` へ 1 行足していきます（日付は日本時間）。

## テスト

```
node _workers/status/test.mjs
```

正常・遅延・HTTP 500・タイムアウト・通信エラー・並列チェック・キャッシュ・`refresh=1` の最短間隔・CORS/セキュリティヘッダー・エラー時 JSON・任意 D1（未バインド／バインド／壊れている）を確かめます。

## deploy と、本番の切り替え

**この Worker の名前は `sk-status-next` です。** いま本番の `status.sk-hub.jp` を配信している Worker（`sk-status`）を上書き・切り替えしないよう、別名にしてあります。

### プレビュー（本番に影響しない）

```
cd _workers/status
npx wrangler deploy
```

→ `https://sk-status-next.<Cloudflare のサブドメイン>.workers.dev/` に出ます。wrangler は sakueinakai2023@gmail.com の Cloudflare アカウントにログインして使います（sk-support・sk-admin・sk-status と同じ）。

### 本番の切り替え（ユーザーの承認後）

まだ実行しません。切り替えるときは、どちらかで:

- **A. 同じ名前の Worker を置き換える**: `wrangler.jsonc` の `name` を `sk-status` にし、`routes` のコメントを外して `{ "pattern": "status.sk-hub.jp", "custom_domain": true }` を付けて `npx wrangler deploy`。
  - 既存 `sk-status` のコードは置き換わります。旧 Worker に D1・Cron・環境変数があった場合は、新しい `wrangler.jsonc` に同じ D1（`STATUS_DB`）を結び付けないと履歴を引き継げません。必要なら先に Cloudflare 側で旧 Worker の設定を確認・退避してください。
- **B. Cloudflare のダッシュボードで付け替える**: `sk-status-next` を deploy したあと、`status.sk-hub.jp` のカスタムドメインを旧 `sk-status` から `sk-status-next` へ変更する。

### 注意

- カスタムドメイン（`status.sk-hub.jp`）は 1 つの Worker にしか付けられません。**付ける前に必ずプレビューで確認**してください。付けると既存の `status.sk-hub.jp` は新しい Worker の応答に切り替わります。
- 旧 Worker の 90 日履歴データ（D1/KV 等）は、このリポジトリからの新実装では空から始まります（`STATUS_DB` に旧 DB を結び付けて項目名を合わせるまではバーは出ません）。
- `sk-hub.jp/status/index.html` は転送用のまま残しています（コメントだけ現状に合わせて直しています）。
- **`firebase deploy --only firestore:rules` は使いません**（この Worker は Firestore のルールを触りません）。
