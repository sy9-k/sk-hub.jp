# SK Hub ステータス（status.sk-hub.jp）の Worker

`_` で始まるフォルダなので、GitHub Pages では公開されません。
`sy9-k/sk-hub.jp` の外（GitHub 未登録のローカルリポジトリ `sk-status`）にあったステータスページを、このリポジトリへ新しく作り直したものです。

## しくみ

- **Cloudflare Worker 単体で完結**します。シークレット不要・D1/KV なしでもそのまま動きます。
- アクセスごとに、監視対象 16 件へ並列に HTTPS の GET を送り、応答コードと時間（ms）を測ります。
  - 2.5 秒以上かかった正常応答は「遅延」、つながらない・エラー応答は「停止」。
  - 確認結果は 30 秒メモリに置いて使い回します（`?refresh=1` の手動更新は、前回の確認から 10 秒たっていれば確認し直します）。
- ページ（`/`）は Sky Gureum の基準（白面＋1px の線・角丸 24〜28px・影なし・ライト専用・ピルボード・Google Sans Flex + Noto Sans JP 300）で、1 分ごとに自動更新します（タブが隠れているときは止まります）。
- ヒーローは SK Hub 共通の**空の背景**（`bg-sky.webp`）の帯＋重ねる白いシート（角丸 28px）。画像は sk-hub.jp（GitHub Pages）が開けないときにも消えないよう、Worker 自身が `/bg-sky.webp` で配ります。
- **日本語 / English** を切り替えられます（ヘッダーの `日本語 | English`・`?setlang=ja|en`・`localStorage` の `sk_status_lang`・未指定ならブラウザの言語、既定は日本語）。
- 現行ページにあった **90 日間の稼働バー（90 マス固定・凡例・日ごとのツールチップ）** と **最近の停止** を引き継ぎました。履歴（D1）がまだ無いときは「履歴データがたまり始めると表示されます」と自然に案内します。**お知らせ帯**は `/api/status` に `notice` があるときだけ出ます。

| パス | 出すもの |
|---|---|
| `/`・`/index.html` | ステータスページ（HTML。`?setlang=` と `Accept-Language` で日本語 / 英語） |
| `/style.css`・`/app.js`・`/favicon.svg`・`/bg-sky.webp` | ページの部品（別ファイル。CSP は `'self'` のみ） |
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
| SK Hub Systems | database | データベース | `https://data.sk-hub.jp/health`（200 系だけ正常） | https://sk-hub.jp/sk-hub-systems/ |
| SK Hub Systems | blocklist | ブロックリストの配信 | `https://data.sk-hub.jp/config/categories`（KV の公開設定。版番号を note に表示） | https://sk-hub.jp/sk-hub-systems/ |
| SK Hub Systems | accesscheck | アクセスチェック | `https://sk-hub.jp/frameworks/check.js` | https://sk-hub.jp/sk-hub-systems/ |
| SK Hub Systems | login | アカウントのログイン | `https://auth.sk-hub.jp/health` | https://account.sk-hub.jp/ |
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
    { "name": "サイト", "nameEn": "Site", "items": [
      { "id": "site", "name": "ウェブサイト", "nameEn": "Website", "desc": "sk-hub.jp（GitHub Pages）", "descEn": "sk-hub.jp (GitHub Pages)", "link": "https://sk-hub.jp/", "linkLabel": "sk-hub.jp を開く", "linkLabelEn": "Open sk-hub.jp",
        "state": "ok", "ms": 194, "status": 200, "note": null, "noteEn": null, "error": null, "checkedAt": 1797904815558 }
    ]}
  ]
}
```

- `state` は `ok` / `slow` / `down`。`summary.state` は `down` があれば `down`、なければ `slow` があれば `slow`、それ以外は `ok`。
- `nameEn` / `descEn` / `linkLabelEn` / `noteEn`（グループは `nameEn`）は英語表示用の文言です（既存のキーはそのまま）。
- 内部エラー時は 500 と `{ "error": "internal_error", "message": "…" }` の JSON を返します。
- `GET` / `HEAD` / `OPTIONS` に対応（`Access-Control-Allow-Origin: *`）。
- 旧 API に合わせて `notice`（お知らせ）と `events`（最近の停止）のキーがあるときは、ページ側がそのまま表示します（`notice` はメンテナンス告知との連動で付けます。下の「メンテナンス告知」を参照。`events` が無くても `days` があれば日ごとの記録から最近の停止を組み立てます）。

## メンテナンス告知（data.sk-hub.jp との連動）

`https://data.sk-hub.jp/config/maintenance`（管理画面 `/admin/maintenance/` が書く、だれでも読める KV の値）を、確認のたび（ページの 30 秒キャッシュと同じ間隔）に Worker の中から読んで、**有効期間内の告知があるときだけ `/api/status` に `notice` を 1 件付けます**。ページのお知らせ帯（`[data-notice]`）がそのまま「メンテナンス中です」などを出します。

- 判定は `assets/maintenance.js` の `live()` と同じ: `active` で、`message` か `close` があり、`startsAt ≤ いま < endsAt`（どちらかが無ければその側は制限なし。時刻はミリ秒）。
- 形は `items: [ { id, active, close, level, message, services, startsAt, endsAt } ]` の配列か、`items` が無い古い形（全体で 1 件）。`items` が空配列なら告知なし（古い読み手向けの上に写した値は見ない）。
- `notice` の形は `{ level: "maintenance" | "warning" | "info", message, startsAt, endsAt }`（`startsAt`/`endsAt` はミリ秒の数値か `null`）。
- 出せる告知が複数あるときはレベル（`maintenance` > `warning` > `info`）を優先し、同じなら `items` の順で 1 件だけ返します。
- `services` では絞りません（稼働状況のページは `assets/maintenance.js` でも「いつも帯を出す」ページのため）。
- `close` だけで `message` が空の告知は、閉じる画面と同じ文（「ご不便をおかけしてすみません。終わるまで、しばらくお待ちください。」）を入れます。
- **フェイルセーフ**: 読み取りは監視対象の確認と並行に 3 秒で打ち切り（`MAINTENANCE_TIMEOUT_MS`）。通信エラー・タイムアウト・HTTP エラー・壊れた JSON・想定外の形のときは `notice` なしで普通に応答します（確認結果には影響しません）。
- 読み取りは Worker 側で行うので、ページの CSP（`connect-src 'self'`）と `wrangler.jsonc`（バインディング）は変更していません。

## 空の背景（`/bg-sky.webp`）

`assets/brand/img/bg-sky.webp`（4000×2252・約 140KB）を、帯に使う 1600px 幅に縮小して WebP（約 8KB）にしたものを `src/sky.js` に base64 で埋め込み、Worker が `/bg-sky.webp` として配ります。sk-hub.jp（GitHub Pages）が落ちていても背景が消えないためです。差し替えるときは元画像から作り直してください。

## 言語（日本語 / English）

- `?setlang=ja` / `?setlang=en` を最優先で使います（サーバー側の HTML もその言語で返します。未指定なら `Accept-Language` の先頭が `en` のときだけ英語、それ以外は日本語）。
- 画面の `日本語 | English` を押すと、リロードせずに即時に切り替わり、`localStorage`（キー `sk_status_lang`）と URL の `?setlang=` の両方に保存します。リロードしても保持されます。
- クエリも保存も無いときは `navigator.language` に従います（`ja` 系は日本語、`en` 系は英語、それ以外は日本語）。
- 文言は `src/page.js` の `STR` にまとめてあり、HTML（`data-i18n`）と JS の両方が同じ表を使います。`.html lang`・`<title>`・OGP も切り替わります。

## 履歴（任意・D1）

90 日分のバー（稼働率）は、D1 を結び付けたときだけ記録・表示します。**未設定でもエラーにならず、そのときは `days` が付かず、バーの代わりに「90 日間の稼働バーは、履歴データがたまり始めると表示されます」と案内します。**

1. D1 を作る（例: `npx wrangler d1 create sk-status-history`）
2. `wrangler.jsonc` のコメントを外して `STATUS_DB` を結び付ける
3. `schema.sql` を実行: `npx wrangler d1 execute sk-status-history --remote --file=schema.sql`
4. `npx wrangler deploy`

`src/history.js` が確認ごとに `status_samples` へ 1 行足していきます（日付は日本時間）。ページは `showDays`（90）分のマスを古い日から「90日前 … 今日」で並べ、記録の無い日は「記録なし」の色にします。バーに乗せると、その日の状態・稼働率・確認回数・応答の平均が出ます。

## テスト

```
node _workers/status/test.mjs
```

正常・遅延・HTTP 500・タイムアウト・通信エラー・並列チェック・キャッシュ・`refresh=1` の最短間隔・CORS/セキュリティヘッダー・エラー時 JSON・任意 D1（未バインド／バインド／壊れている）に加えて、`?setlang=ja|en` と `Accept-Language` の言語選択・英語の文言（API と HTML）・`/bg-sky.webp`（WebP のマジックバイトとサイズ）・空の背景の CSS・メンテナンス告知の連動（有効期間内／終了済み／開始前／`active: false`／`items` が空／古い形／`close` だけ／複数告知の優先順／`data.sk-hub.jp` の障害・タイムアウト・壊れた JSON のとき `notice` なしで 200）を確かめます。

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
