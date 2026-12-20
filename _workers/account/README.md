# SK Hub Systems アカウントの Worker（account.sk-hub.jp）

`_` で始まるフォルダなので、GitHub Pages では公開されません。support.sk-hub.jp の Worker と同じしくみです。

## しくみ

account.sk-hub.jp にはページを置いていません。この Worker が、来たアクセスごとに sk-hub.jp（GitHub Pages）の `/account/` を取ってきて返します。

| account.sk-hub.jp | 取ってくるところ |
|---|---|
| `/` | `https://sk-hub.jp/account/` |
| `/invites/` | `https://sk-hub.jp/account/invites/` |
| `/account/…`（ページの中の絶対パス） | 同じパス。`/account/` と `/account/invites/` だけ `/`・`/invites/` に移す |
| `/assets/…`・`/y-filter/firebase-config.js` など（`SHARED`） | `https://sk-hub.jp/` の同じパス |
| それ以外 | `https://sk-hub.jp/` の同じページに移す（`/products/` `/waiting/` など） |

アカウントのページを直すときは、sk-hub.jp のリポジトリにプッシュするだけです（この Worker の deploy はいりません）。

## sk-hub.jp/account/ からの切り替え

`sk-hub.jp/account/` と `/account/invites/` を account.sk-hub.jp へ移す処理は、`_workers/kr` の Worker（`sk-hub.jp/account/*` の route を持っている）に入っています。`_workers/kr/wrangler.jsonc` の `vars.ACCOUNT_SUBDOMAIN` が `"1"` のときだけ動き、いまは `"0"`（移さない）です。

**`"1"` にするのは、ログインの引き継ぎが揃ってから**にします。ログインの状態（Firebase）はアドレスごとに別なので、account.sk-hub.jp でログインしても、sk-hub.jp の SK Study や Toolbox などには届きません。

## 切り替えまでにやること（引き継ぎ）

1. api.sk-hub.jp（sk-api）に、account.sk-hub.jp でのログインを sk-hub.jp 側に渡す口を足す（1 回だけのコード → カスタムトークン。LINE・Kakao の `#sk-auth` と同じ形）。account.sk-hub.jp を CORS・戻り先の許可に入れる。
2. sk-hub.jp の各ページが、ログイン済みかを account.sk-hub.jp に静かに確かめて、自動でログインする（Google のように、最初からログイン済みに見える形）。ログアウトも両方に届ける。
3. Firebase コンソール → Authentication → 設定 → 承認済みドメインに `account.sk-hub.jp` を足す（ポップアップのログイン用）。
4. LINE（LIFF のエンドポイント URL・コールバック）・Kakao（リダイレクト URI）・パスキー（rpId を `sk-hub.jp` にして、サブドメインでも使えるように）を確かめる。
5. 0F8（Sentaro さんのアカウント）を SK Hub アカウントに統合する（このあと）。

## deploy

```
cd _workers/account
npx wrangler deploy
```

wrangler は sakueinakai2023@gmail.com の Cloudflare アカウントにログインして使います。初めての deploy で、account.sk-hub.jp の DNS とカスタムドメインが自動で作られます。この時点では、アドレスを直接開いたときだけ動き（検索には出さない `noindex`）、sk-hub.jp からは移りません。

kr の Worker の変更（`ACCOUNT_SUBDOMAIN`）を反映するときは、`cd _workers/kr` → `npx wrangler deploy`。
