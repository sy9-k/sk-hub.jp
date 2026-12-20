# ログイン引き継ぎの Worker（sso.sk-hub.jp）

`_` で始まるフォルダなので、GitHub Pages では公開されません。設計は `/_account-sso-design.md`。

api.sk-hub.jp（sk-api）は、ソースが手元にない（Cloudflare に deploy されたものだけ）ので触らず、**引き継ぎ専用の別の Worker** にしています。

## しくみ

`POST https://sso.sk-hub.jp/exchange`（`Authorization: Bearer <Firebase の ID トークン>`）

1. `Origin` が許可したサイト（`ALLOWED_ORIGINS`。`https://sk-hub.jp`・`https://yeorm.sk-hub.jp`・`https://obang.sk-hub.jp`）でなければ 403（ブラウザの CORS も同じ一覧）。
   サイトを足すときは、この一覧と `assets/hub/sso-client.js` の `SSO_RP_ORIGINS`・`assets/hub/sso.js` の `ALLOWED_ORIGINS`・`_workers/account` の `FRAME_ALLOW` の 4 か所を同じにする（`_workers/sso` と `_workers/account` は deploy が要る）。
2. ID トークンを Firebase（Identity Toolkit の `accounts:lookup`）に確かめてもらう。期限切れ・失効・不正は 401 `invalid-token`、無効化されたユーザーは 403 `disabled`。
3. `accounts/{UID}`（アカウントの登録）がなければ 404 `no-account`。
4. 同じ UID のカスタムトークン（RS256・寿命 1 時間・`claims: { sso: true }`）を `{ token }` で返す。本物のログインが Google でメールアドレスが確認済みのときは、`claims` に `google: true`・`email`（小文字）・`email_verified: true` も載せる（招待制のプロダクトの Firestore のルールが、Google でログインしたトークンと同じに扱えるようにするため）。

| 応答 | 意味 |
|---|---|
| 200 `{ token }` | カスタムトークン |
| 401 `no-token` / `invalid-token` | トークンがない・使えない |
| 403 `origin` / `disabled` | 許可していない Origin・無効化されたユーザー |
| 404 `no-account` | アカウントが未登録 |
| 429 `rate-limited` | 1 分に 30 回（IP ごと）を超えた |
| 500 `server` | 鍵・Google への問い合わせの失敗（トークンや鍵はログに出さない） |

`GET /health` は動いているかだけ。

## 外部のサイト向け: `/grant`

`POST https://sso.sk-hub.jp/grant`（`Authorization: Bearer <ID トークン>`、本文 `{ "rp": "https://search3958.github.io" }`）

- `Origin` は `https://account.sk-hub.jp` だけ（ログイン用のポップアップから呼ぶ）。`rp` は Worker の `RP_ORIGINS`（完全一致）にあるサイトだけ、なければ 400 `rp`。
- 返すのは `claims: { sso: true, rp }` のカスタムトークン。ポップアップが `window.opener.postMessage` で `rp` のサイトに渡す（`assets/hub/sk-login.js`）。
- サイトを足すときは、Worker の `RP_ORIGINS` と `assets/hub/account.js` の `RP_GRANT_ORIGINS` の両方に足し、Firebase の「承認済みドメイン」にも足す。

## 最初にすること（1 回だけ）

1. **サービスアカウントの鍵を作る**: Firebase コンソール → プロジェクト `y-filter-systems` → プロジェクトの設定 → サービスアカウント →「新しい秘密鍵を生成」。ダウンロードした JSON を開く。**この JSON は、リポジトリに入れない・チャットに貼らない。**
2. `wrangler.jsonc` の `SA_EMAIL` を、JSON の `client_email` に書き換える。
3. シークレットを登録する（JSON の `private_key` の値を、そのまま貼る）:

   ```
   cd _workers/sso
   npx wrangler secret put SA_PRIVATE_KEY
   ```

4. Firestore を読めるように、そのサービスアカウントに権限があること（Firebase Admin SDK のサービスアカウントは、はじめから持っている）。
5. deploy（下）。鍵の JSON は、登録が済んだら消してよい。

## deploy

```
cd _workers/sso
npx wrangler deploy
```

初めての deploy で、`sso.sk-hub.jp` の DNS とカスタムドメインが自動で作られます。

## テスト

```
node _workers/sso/test.mjs
```

鍵を作り、Firebase・Google への問い合わせを差し替えて、正常・トークン不正・無効化・未登録・Origin・プリフライト・回数制限・署名の検証を確かめます（外には出ません）。

## 確かめ方（本番）

- `https://sso.sk-hub.jp/health` → `{"ok":true}`。
- ブラウザの開発者ツールの Console で、`https://sk-hub.jp` のページから `fetch("https://sso.sk-hub.jp/exchange", { method: "POST" })` → 401 `no-token`（CORS で読める）。ほかのサイトからは読めない。
- ここまで動いたら、`assets/hub/account.js` の `SSO_ENABLED` を true にする前に、設計メモ 7 章の順に進める。
