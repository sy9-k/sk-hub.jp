# ログイン引き継ぎ（account.sk-hub.jp）の設計

`_` で始まるので公開されない。2026-12-05。`_workers/account`（PR #110）の続き。**実装はまだ**。

## 1. 目的と前提

- **目的**: Google のアカウント（accounts.google.com）と Google ドキュメントの関係にする。`account.sk-hub.jp` がアカウントのページとログインの本拠地で、**ほかのプロダクト（sk-hub.jp/study/ など）を開くと、最初からログイン済み**。ログイン・ログアウトも、どこでしても全部に届く。
- 0F8（Sentaro さんのアカウント）の統合は、**Search3958 のページが SK アカウントでログインする形**（9 章）。sk-hub.jp 側の引き継ぎ（3 章）のあとに、cross-site 用のポップアップ＋コードの形で足す。
- **Firebase のセッションはオリジンごと**（IndexedDB）。account.sk-hub.jp でログインしても、sk-hub.jp には見えない。Google は `.google.com` の共有 cookie で解くが、こちらは Firebase なので、**カスタムトークンで同じ UID のセッションを sk-hub.jp 側にも作る**。
- account.sk-hub.jp と sk-hub.jp は**同じサイト**（registrable domain が同じ）。iframe の中でも保存場所が分けられない（ストレージのパーティションの対象外）。いまの `assets/hub/bridge.html`（support / office が使っている）と同じ前提。

## 2. 役割

| | 役割 | Firebase のセッション |
|---|---|---|
| `account.sk-hub.jp` | IdP（ログイン・ログアウト・アカウントの設定） | 本物（Google・GitHub・LINE・パスキーなど。0F8 もここ） |
| `sk-hub.jp`（と、のちに kr / cn / tw / eu / global） | RP（プロダクトの置き場） | account の UID でつくった**写し**（カスタムトークン） |

RP のページは、いまと同じ `watchAccount()` で動く（Firestore のルールも UID で判定するので変わらない）。変わるのは「ログイン状態をどう手に入れるか」だけ。

## 3. 流れ

### 3.1 すでに account でログイン済みの人が、プロダクトを開く（静かに引き継ぐ）

```
sk-hub.jp/study/（ログインなし）
  1. 見えない iframe で https://account.sk-hub.jp/assets/hub/sso.html を開く
  2. postMessage { sk:"sso", id, op:"session" }
  3. sso.html（account 側）が ID トークンを返す（ログインしていなければ null）。
     event.origin が ALLOWED_ORIGINS（https://sk-hub.jp ほか）のときだけ答える
  4. RP が api.sk-hub.jp に POST /sso/exchange（Authorization: Bearer <ID トークン>）
  5. api が ID トークンを確かめ、同じ UID のカスタムトークンを返す
  6. RP が signInWithCustomToken → onAuthStateChanged が「ログイン済み」で動く
```

画面がちらつかないように、いまある**ヒント**（localStorage の `skhub_account`。ログイン中らしいかだけ）で、確かめるあいだも「ログイン済み」の見た目を出す。

### 3.2 ログインしていない人が、プロダクトでログインを押す

```
sk-hub.jp/study/ →「ログイン」
  → https://account.sk-hub.jp/?next=https%3A%2F%2Fsk-hub.jp%2Fstudy%2F   （accountPageUrl）
  → account でログイン（Google・LINE・0F8 など。いまのページそのまま）
  → next（許可したオリジンだけ）へ戻る
  → sk-hub.jp/study/ が 3.1 の流れで静かにログイン
```

URL にトークンやコードは載せない（戻るだけ）。`safeNext` は、同じサイトのパスに加えて、**許可したオリジンの絶対 URL**（`https://sk-hub.jp/…`）も通すようにする（オープンリダイレクトにならないよう、許可リストの完全一致）。

### 3.3 ログアウト

- どこで「ログアウト」を押しても、`https://account.sk-hub.jp/?signout=1&next=…` に移して、**account のセッションを消してから戻す**（RP のボタンは account の URL へ向ける）。
- RP は、ページを開いたとき・タブに戻ってきたとき（`visibilitychange`）に 3.1 の `op:"session"` を確かめ、**答えが null で、手元のセッションが引き継ぎ由来（`localStorage.skhub_sso = "1"`）なら `signOut`**。別の UID を返したら、手元を `signOut` して入れ替える（アカウントの切り替え）。
- 確かめられなかったとき（iframe が開けない・タイムアウト 2.5 秒）は、**手元のセッションをそのまま使う**（止めない）。

### 3.4 iframe が使えないとき（LINE などのアプリ内ブラウザ・ストレージを止めている環境）

`op:"session"` が応答しないとき、「ログイン」を押した場合だけ、いまの `#sk-auth` の形を使う。account が ID トークンから**1 回だけのコード**（KV・60 秒）を作り、`https://sk-hub.jp/study/#sk-auth=<コード>` に戻す。RP は**既存の `/auth/exchange`** で引き換えて `signInWithCustomToken`（`externalResult` がすでにやっている）。新しいのは「コードを作る口」だけ。

## 4. api.sk-hub.jp（sk-api）に足すもの

| 口 | 入力 | 出力 | 中身 |
|---|---|---|---|
| `POST /sso/exchange` | `Authorization: Bearer <ID トークン>` | `{ token }`（カスタムトークン） | ID トークンを確かめ（失効も確認）、**同じ UID**で `createCustomToken`。`sso: true` のクレームを付ける。`Origin` が許可リスト（sk-hub.jp と地域のサイト）のときだけ。アカウントのドキュメント（`accounts/{UID}`）がなければ 404 |
| `POST /sso/code` | `Authorization: Bearer <ID トークン>`、`{ returnTo }` | `{ code }` | 3.4 のとき。コードは 1 回だけ・60 秒・`returnTo` のオリジンに結びつけて保存。引き換えは既存の `/auth/exchange`（`mode: "signin"`） |
| `POST /sso/adopt`（任意。8 章） | `Authorization: Bearer <RP の ID トークン>` | `{ token }` | `/sso/exchange` と同じ。**account 側**が、RP のログインを引き継ぐために使う（Origin は account.sk-hub.jp） |

- CORS: `https://account.sk-hub.jp` を許可に入れる（いまの `Access-Control-Allow-Origin` の一覧と、LINE・Kakao の戻り先の許可）。
- ID トークンの有効期間は 1 時間。`/sso/exchange` は、**ログインから間もない**ことは要求しない（静かな引き継ぎのため）。ただし**失効（`revokeRefreshTokens`）は確かめる**。
- レート制限（IP・UID あたり）を付ける。カスタムトークン・ID トークンは**ログに残さない**。
- カスタムトークンで入ったユーザーは `providerData` が空になる。RP のページは、プロフィールの名前・メール・アイコンに `user.displayName` などを使っているが、これらは Firebase のユーザー情報から入る（LINE のログインが同じ形ですでに動いている）。サインイン方法の一覧（`loginsOf`）は**account のページだけ**が使うので、RP では困らない。

## 5. sk-hub.jp 側（このリポジトリ）に足すもの

| 場所 | 変更 |
|---|---|
| `assets/hub/sso.html` ＋ `sso.js`（新規。account.sk-hub.jp で使う） | iframe の相手。`ALLOWED_ORIGINS` からだけ受け、`op: "session"`（ID トークンか null）・`op: "signout"`・`op: "adopt"`（8 章）に答える。**bridge.js と同じ作り**（`event.origin` の照合・`targetOrigin` を指定して返す・`id` で応答を結ぶ） |
| `assets/hub/account.js`（RP の側） | `ssoSession()`（iframe を 1 つだけ作って使い回す・タイムアウト 2.5 秒）を足し、`watchAuth` の「ログインなし」と判断する前に呼ぶ。`SSO_ENABLED` の定数（初期値 `false`）で切り替え。`accountPageUrl` は `SSO_ENABLED` のとき account.sk-hub.jp の絶対 URL に。`signOutAccount` は account の `?signout=1` へ |
| `account/account-page.js` | `next` に許可したオリジンの絶対 URL を通す（`safeNext`）。ログイン後・`?signout=1` の後に戻す |
| `assets/hub/account-button.js`・各ページの「アカウント」リンク | `SSO_ENABLED` のとき account.sk-hub.jp へ（ヘッダーの `data-account-link` は 1 か所で付け替えられる） |
| `_workers/account/src/worker.js` | `sso.html` には `Content-Security-Policy: frame-ancestors https://sk-hub.jp https://*.sk-hub.jp`、**ほかのページには `frame-ancestors 'none'`**（アカウントのページが iframe で包まれる＝クリックジャッキングを防ぐ）。いまの `X-Robots-Tag: noindex` は切り替えのときに外す |
| `assets/hub/bridge.js` | しばらくそのまま（support / office は sk-hub.jp の写しのセッションを読む。写しは残るので動く）。落ち着いたら account の iframe に一本化できる |
| 地域のサイト（kr / cn / tw / eu / global.sk-hub.jp） | 同じサイトなので、`ALLOWED_ORIGINS` と CORS に足せば RP にできる。いまの「地域のサイトではログインできません」が解ける（cn は Google・Firebase に届かないので対象外のまま） |

## 6. セキュリティの確認項目

- postMessage は**必ず** `event.origin` の完全一致の照合と、`targetOrigin` の指定（`*` は使わない）。ID トークンは URL・localStorage・ログに載せない。
- `next` / `returnTo` は許可リストの完全一致（`https://sk-hub.jp` ほか。部分一致・サブドメインのワイルドカードは使わない）。
- account のページは iframe に入れさせない（5 章の `frame-ancestors`）。`sso.html` だけを例外にする。
- ログアウトは account のセッションの削除＋ RP の `signOut`。「すべての端末からログアウト」は、`revokeRefreshTokens` を呼ぶ口を後で足す（`/sso/exchange` が失効を確かめるので、写しの更新も止まる）。
- RP の写しの寿命は、Firebase のリフレッシュトークンのまま。ただし 3.3 のとおり、開くたび・戻るたびに account に照合するので、account でログアウトすれば、次に開いたときに写しも消える。

## 7. 切り替えの順番（ロールバックできるように）

1. sk-api に `/sso/exchange`・`/sso/code` と CORS を足して deploy（RP がまだ使っていないので、何も変わらない）。
2. このリポジトリに 5 章を入れる（`SSO_ENABLED = false`・`ACCOUNT_SUBDOMAIN = "0"` のまま）。`_workers/account` を deploy して account.sk-hub.jp を開けるようにする。
3. Firebase の承認済みドメイン・LINE・Kakao・パスキー（rpId）を済ませる（`_workers/account/README.md` の 3〜4）。
4. 確かめる（10 章）。
5. `SSO_ENABLED = true` にして push、`ACCOUNT_SUBDOMAIN = "1"` にして kr の Worker を deploy。
6. **戻すとき**: `ACCOUNT_SUBDOMAIN = "0"`・`SSO_ENABLED = false`。RP の写しのセッションは残るので、ログインは消えない。

## 8. いまログイン中の人（移行）

切り替えた直後は、account.sk-hub.jp にセッションがない（これまでは sk-hub.jp にだけある）。そのままだと、全員がログインし直しになるので、**RP が自分のセッションを account に引き継ぐ**。

- RP が `op: "adopt"` ＋ 自分の ID トークンを iframe に送る → account 側が `/sso/adopt` で同じ UID のカスタムトークンを取り、`signInWithCustomToken` で account にもセッションを作る。
- やるのは、**RP にセッションがあって、account にはない**ときだけ（`skhub_sso` が付いていない＝引き継ぎ由来ではない）。1 回済んだら `skhub_sso = "1"` にして、以後は 3.1 の向き。
- 元のログイン方法（Google・GitHub など）の情報は、カスタムトークンでは account 側のセッションに入らない（`providerData` が空）。account のページの「サインインとセキュリティ」には出ないので、**引き継ぎで入った人には、account のページで「もう一度ログインして」と促す**（最初に account のページを開いたとき）。これを避けたければ、移行は「もう一度ログインしてもらう」に割り切る（人数が少ないうちは、こちらが単純）。

## 9. 0F8（Search3958）の統合 ＝ Search3958 のページに「SK アカウントでログイン」を入れる

**向きは決まり**: 0F8 のアカウントを SK に取り込むのではなく、**Search3958 のページが SK アカウントを使う**（Sentaro さんの了承は済み）。Search3958 のページの中に SK のログインを入れる形で、Search3958 は「RP」の 1 つになる。

### 9.1 sk-hub.jp の RP と何がちがうか

Search3958 は `search3958.github.io`（GitHub Pages）で、**sk-hub.jp とは別のサイト（cross-site）**。3 章の iframe での静かな引き継ぎは、ブラウザが別サイトの iframe の保存場所を分けるので（Safari・Firefox・Chrome のサードパーティ保存の制限）、**使えない**。代わりに、Google・LINE・GitHub の「〇〇でログイン」と同じ、**ポップアップ＋コードの形**にする。

```
search3958.github.io のページ →「SK アカウントでログイン」
  1. SDK（sk-login.js）が、ポップアップで https://account.sk-hub.jp/authorize?origin=https://search3958.github.io&state=… を開く
  2. account でログイン（すでにログイン済みなら、確認だけ。account のページそのまま）
  3. account が api に POST /sso/code（Bearer ID トークン、returnTo = 呼び出し元のオリジン）→ 1 回だけのコード
  4. ポップアップが window.opener.postMessage({ sk:"sso-code", code, state }, 呼び出し元のオリジン) して閉じる
  5. SDK が api に POST /sso/token { code } → { uid, name, picture, idToken相当のセッション }（下の 9.2）
  6. Search3958 のページは、そのセッションを自分のオリジンに保存して「ログイン済み」にする
```

- ポップアップがブロックされる環境（アプリ内ブラウザなど）は、`account.sk-hub.jp/authorize?…&mode=redirect` で全画面に移し、`#sk-auth=<コード>` で戻す（3.4 と同じ）。
- **SDK は、いまの 0F8 の SDK（`client-service.js`）と同じ形にする**。Search3958 のページは、その SDK の読み込み先と呼び方を変えるだけで済み、Search3958 の各ページを大きく直さなくてよい。

### 9.2 Search3958 のページが受け取るもの

Search3958 は Firebase を使っていない（0F8 の独自のアカウント）ので、カスタムトークンではなく、**api が署名した短い寿命のトークン**を渡す。

- `POST /sso/token { code, origin }` → `{ uid, name, picture, token, expiresAt }`。`token` は sk-api が署名する JWT（`iss: api.sk-hub.jp`、`aud: 呼び出し元のオリジン`、`sub: SK の UID`、有効 1 時間）。
- Search3958 の側で必要なら、**検証用の口**（`GET /sso/verify`、または JWKS）を sk-api が公開する。0F8 のサーバー側（Sentaro さんの Worker）が、これまで 0F8 のトークンを見ていた場所で、SK のトークンを見るようにする。
- 更新は、期限が切れる前に `POST /sso/refresh`（SK の ID トークンではなく、Search3958 に保存した更新用のコード）か、もう一度ポップアップ。**ここは、Search3958 のページが何日ログインを保つ必要があるか**で決める。
- 保存場所は `search3958.github.io` の localStorage（同じサイトのページ同士で共有される）。Search3958 のページ同士のログインは、いまの 0F8 と同じように続く。

### 9.3 0F8 のいまのアカウントをどうするか（決めること）

- **0F8 のアカウントだけで使っている人**（SK アカウントがない）は、SK アカウントを新しく作る必要がある。同じメールアドレスの SK アカウントがあれば、**つなぐ**か、**新規に作る**か。つなぐ場合は、`api.sk-hub.jp` に残っている 0F8 のログイン（`of8` の連携）を使って、**0F8 でログイン → SK アカウントに移行**できる（いまの `OF8_LOGIN` が、そのまま移行の入口になる）。
- 0F8 で作った人のデータ（0F8 の側にだけあるもの）を、SK の UID に結びつけるか。結びつけるなら、**対応表（0F8 の ID → SK の UID）**が要る。
- 0F8 のサーバー側（Sentaro さんの Worker）の変更範囲と、いつ 0F8 のログインを止めるか（併用の期間）。
- 規約・個人情報の取り扱い（SK Hub Systems アカウント規約に一本化する）。
- この 4 つは、Sentaro さんと決める。決まるまでは、**0F8 ログインを account のページに残したまま**（今のまま）にして、壊さない。

### 9.4 sk-api に足すもの（9 章ぶん）

| 口 | 中身 |
|---|---|
| `POST /sso/code` | 4 章と同じ。`returnTo`（ポップアップの呼び出し元）のオリジンを**許可リスト**（`https://search3958.github.io` と、Search3958 の他のドメイン）で照合 |
| `POST /sso/token` | コード → Search3958 用の署名つきトークン。コードは 1 回だけ・60 秒・オリジンに結びつけ |
| `GET /sso/verify`（または JWKS） | Search3958 のサーバー側が、トークンを確かめる |
| `POST /sso/refresh`（任意） | 9.2 の更新 |

### 9.5 account 側（このリポジトリ）に足すもの

- `account/authorize/`（新規ページ）: ポップアップの中身。ログインしていなければログインを出し、ログイン済みなら「Search3958 にログインしますか？（名前・メールアドレスを渡します）」を出して、同意したらコードを返す。**同意の画面は必須**（どのサービスに何を渡すかを本人が確かめる。OAuth の同意画面と同じ）。
- `assets/hub/sk-login.js`（SDK。Search3958 のページが読み込む）: ポップアップを開き、コードを受け取り、`/sso/token` を呼ぶ。
- 許可するオリジンの一覧（`SSO_RP_ORIGINS`）は 1 か所に集める（sk-api と account 側で同じ一覧）。
- Search3958 の各ページの修正（0F8 の SDK 呼び出しを SK の SDK に）は、**Search3958 のリポジトリ（`search3958.github.io`）**での作業。

## 10. 確かめること

- account でログイン → 別のタブで sk-hub.jp/study/ を開く → ログイン済みで開く（ちらつきなし）。
- 未ログインで study の「ログイン」→ account → 戻る → ログイン済み。
- account でログアウト → study のタブに戻る → ログアウトされている。別のアカウントでログインし直す → 戻ると、入れ替わっている。
- iframe が開けない環境（LINE のアプリ内・Safari のプライベートなど）で、3.4 のコードの流れでログインできる。
- 引き継ぎ前からログイン中の人（8 章）が、ログインし直しにならない（または、割り切った案内が出る）。
- `account.sk-hub.jp/?next=https://evil.example/` では戻らない（許可リスト）。account のページを別のサイトの iframe に入れられない。
- 管理画面（admin.sk-hub.jp）・support・office・Y-FILTER. の管理コンソールなど、`watchAccount` を使う全ページ（`grep -rl "assets/hub/account.js"`）が、これまでどおり動く。

## 11. 見積もりと担当

| 作業 | どこ | 目安 |
|---|---|---|
| `/sso/exchange`・`/sso/code`・CORS | sk-api（別のセッション） | 小 |
| `sso.html`・`account.js`・`safeNext`・リンクの付け替え・Worker のヘッダー | このリポジトリ | 中（`account.js` は 1,000 行近いので、差分は小さく） |
| Firebase の承認済みドメイン・LINE・Kakao・パスキー | あなた（コンソール） | 小 |
| 0F8（9 章: authorize ページ・SDK・sk-api の口・Search3958 のページの修正） | 3 章のあと。9.3 を Sentaro さんと決めてから | 中〜大（Search3958 のリポジトリの作業を含む） |
| 移行（8 章） | 方針が決まってから | — |

## 12. 実装の状況（2026-12-05）

**このリポジトリ側（3.1・3.3・5 章）は入れた。`SSO_ENABLED = false` なので、何も変わらない。**

| もの | 場所 |
|---|---|
| account 側の iframe の相手 | `assets/hub/sso.html`・`sso.js`（`op: "session"` だけ。account.sk-hub.jp 以外・許可していないオリジンには答えない。ログインのヒントがなければ Firebase を読み込まない） |
| RP 側（`ssoSession`・`ssoSync`・`watchAccount`・`signOutAccount`・`accountPageUrl`・`safeNext`） | `assets/hub/account.js`（`SSO_ENABLED`・`SSO_ORIGIN`・`SSO_RP_ORIGINS`） |
| `?signout=1&next=…` のあと next に戻す | `account/account-page.js` |
| iframe に入れていいのは sso.html だけ（`frame-ancestors`） | `_workers/account/src/worker.js` |

**まだ**: 3.4（iframe が使えないときのコード）・8 章（移行。割り切りで「ログインし直し」）・9 章（0F8）。

### 引き継ぎの口は別の Worker（`_workers/sso`、sso.sk-hub.jp）

sk-api のソースが手元にない（Cloudflare に deploy されたものだけ）ため、sk-api には触らず、**`POST https://sso.sk-hub.jp/exchange`** だけを持つ別の Worker にした（4 章の `/sso/exchange` は、ここに読み替える）。ID トークンを Firebase に確かめてもらい、`accounts/{UID}` があれば、同じ UID のカスタムトークンを返す。Origin は `https://sk-hub.jp` だけ。手順・応答は `_workers/sso/README.md`、テストは `node _workers/sso/test.mjs`。**使うには、サービスアカウントの鍵（`SA_PRIVATE_KEY`）の登録が要る。**

### 切り替えるとき

`assets/hub/account.js` の `SSO_ENABLED = true`、`assets/i18n.js` の `ACCOUNT_SUBDOMAIN = true`、`_workers/kr/wrangler.jsonc` の `ACCOUNT_SUBDOMAIN = "1"`（kr を deploy）。順番は 7 章。`_workers/account`（`sso.html` と `frame-ancestors` が要る）と `_workers/sso` を先に deploy する。

### ヘッダーだけのページ（2026-12-05 追記）

ヘッダー（`assets/site.js`・`assets/hub/account-button.js`）は Firebase を読み込まず、ヒント（`skhub_account`）だけで描く。そのため、`watchAccount` を呼ばないページ（トップなど）では、account でログイン・ログアウトしても表示が変わらなかった。`assets/hub/sso-client.js`（Firebase を読み込まない）の `ssoHeaderSync` が、iframe の `op: "hint"`（トークンを含まない表示用の情報）で、ヒントを account にそろえる（`site.js` が読み込む。タブに戻ったとき・戻る/進むでも実行）。`SSO_ENABLED`・許可するサイトの一覧・iframe への問い合わせは、`account.js` ではなく `sso-client.js` にある。

### sk-api（api.sk-hub.jp）をダッシュボードで直した記録（2026-12-05）

sk-api のソースが手元になく（Cloudflare に deploy されたバンドルだけ）、account.sk-hub.jp から LINE・Kakao・パスキー・0F8 のログインと `/logins` を使えるように、**Cloudflare のダッシュボード（sk-api → Edit code）で 2 か所だけ直して deploy した**（deploy 後のバージョン ID は 03636222）。ソースの repo がないので、**次に sk-api を wrangler などで deploy し直すときは、この 2 か所を必ず入れる**（入れないと、account.sk-hub.jp の LINE・Kakao・パスキー・0F8 が止まる）。

1. 許可する Origin（CORS・`returnTo`・`/auth/exchange`・LIFF・0F8 すべてがここを見る）:
   - 前: `var SITE_ORIGINS = ["https://sk-hub.jp"];`
   - 後: `var SITE_ORIGINS = ["https://sk-hub.jp", "https://account.sk-hub.jp"];`
2. パスキーの rpID（以前は Origin のホスト名＝`sk-hub.jp`。account.sk-hub.jp から使うと `account.sk-hub.jp` になり、いまのパスキーが使えなくなるので、固定する）:
   - 前: `return { origin, rpID: new URL(origin).hostname };`（`relyingParty` の中）
   - 後: `return { origin, rpID: "sk-hub.jp" };`

確認した（本番）: `OPTIONS /logins`・`/auth/start` が account.sk-hub.jp に `Access-Control-Allow-Origin` を返す。sk-hub.jp はそのまま。許可していない Origin は返さず、`returnTo` も `bad-return` で断る。`POST /auth/start`（LINE）が account.sk-hub.jp から認可 URL を返す。**まだ実機で確かめていない**: account.sk-hub.jp での LINE・Kakao の最後までのログイン、パスキー（登録・ログイン）、0F8（`OF8_ORIGIN` は 0F8 に名乗る Origin で、sk-hub.jp のままにしてある）。

LINE・Kakao の開発者コンソールのコールバック URL は `https://api.sk-hub.jp/auth/callback/<provider>`（api.sk-hub.jp 側）なので、Origin を足しても変わらない。LIFF（LINE のミニアプリ）のエンドポイントは sk-hub.jp のままで、account.sk-hub.jp では LIFF は使わない。
