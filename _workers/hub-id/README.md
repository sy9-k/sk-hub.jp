# SK Hub ID（認証レイヤー）の土台（未デプロイ・未使用）

`_` で始まるフォルダなので、GitHub Pages では公開されません。
設計は [`/_sk-hub-id-design.md`](../../_sk-hub-id-design.md)。

## いまの状態（Phase 1 の土台だけ）

- **まだ本番のどこからも読み込んでいません。deploy もしていません。**
- `wrangler.jsonc` はわざと置いていません（誤って deploy しないため）。
- 中身は **純粋な判定ロジックだけ**です（DOM・ネットワーク・Firebase SDK なし）。
- 2026-12-20 の方針: **0F8 アカウント連携は切り離す**（Sentaro 系のアプリ連携は残す）。**ログイン画面は 1 つに統合**し（既存の SK Hub Account ログイン画面をベースに、0F8 のタブ・iframe を外して SK Hub ID と SNS・パスキーを 1 画面で扱う）、**SK Hub ID の新規作成・設定画面は別々のまま**（`_mockups/sk-hub-id/` のモックを参照）。`identity-core.js` は旧 0F8 のトークンを移行中に誤判定しないためだけに `of8` と判定できます（`isLegacyOf8Token`）。これから使う `IDENTITY_KINDS` に `of8` は入れていません。
- 2026-12-20 15:33 の追加: **統合ログイン後の遷移**は、SK Hub Account と連携済みなら SK Hub Account の画面、未連携なら SK Hub ID の画面（連携の案内を含む）。連携済みの人は SK Hub Account の「サインインとセキュリティ」→「SK Hub ID のセキュリティ」から SK Hub ID の画面を開けます。

| ファイル | 中身 |
|---|---|
| `src/identity-core.js` | SK Hub ID のドキュメント形、トークンの種類の判定、ログイン時の判定（`resolveHubIdSignIn`）、ログイン後の遷移先の判定（`hubIdPostLoginDestination`）、紐付け・解除、カスタムトークンのクレーム、招待制の可否 |
| `test.mjs` | 上の判定を node で確かめる（外部通信なし） |

## テスト

```
node _workers/hub-id/test.mjs
```

## この先（判断が済んでから）

設計 9 章の Phase 1 本実装で、`_workers/sso` と同じ作り（別の Worker、`SA_PRIVATE_KEY` を再利用、許可 Origin の完全一致、レート制限）の broker をこのフォルダに足します。

| 口（案） | 入力 | 出力 |
|---|---|---|
| `POST /exchange` | `Authorization: Bearer <SK Hub ID の Firebase ID トークン>` | `{ token }`（SK Hub Account の `sk_uid` のカスタムトークン） |
| `POST /link` | SK Hub Account のセッション + SK Hub ID の ID トークン | 対応表 `hub_identities/{identity_uid}.accountUid` を保存 |
| `POST /unlink` | SK Hub Account のセッション | 対応表を外す（ほかのログインが残っているときだけ） |
| `POST /provision` | メール確認済みの SK Hub ID の ID トークン | 新しい `sk_uid` を採番して対応表に保存 |

デプロイするときは、SK の確認後に `wrangler.jsonc` を足して `npx wrangler deploy`（判断待ち: ドメイン・パス。ログイン画面は `account.sk-hub.jp` の統合ログインに載るので、broker は別サブドメインでも `account.sk-hub.jp` の口でもよい）。
