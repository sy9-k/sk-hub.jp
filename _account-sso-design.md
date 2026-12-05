# ログイン引き継ぎ（account.sk-hub.jp）の設計

`_` で始まるので公開されない。2026-12-05。`_workers/account`（PR #110）の続き。**実装はまだ**。

## 1. 目的と前提

- **目的**: Google のアカウント（accounts.google.com）と Google ドキュメントの関係にする。`account.sk-hub.jp` がアカウントのページとログインの本拠地で、**ほかのプロダクト（sk-hub.jp/study/ など）を開くと、最初からログイン済み**。ログイン・ログアウトも、どこでしても全部に届く。
- 0F8（Sentaro さんのアカウント）の統合は、この仕組みの**あと**（9 章）。先に account 側に「本物のログイン」を集めておけば、0F8 もそこに足すだけで全プロダクトに届く。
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

## 9. 0F8 の統合（この設計のあと）

- 0F8 のログイン（ポップアップ・`/frameworks/client-service.js`・`api.sk-hub.jp` の `of8.js`）は、**account のページに集める**（すでに `OF8_LOGIN` がある）。account にログインできれば、RP へは 3.1 で届く。
- **決めることが残る**: ① 0F8 の人と SK のアカウントの UID の対応（0F8 のアカウントだけの人は SK アカウントを新しく作るか／同じメールで自動でつなぐか）、② 0F8 側のサービス（Sentaro さんのサイト）が SK アカウントを使うのか、SK が 0F8 を使うのか（向き）、③ 規約・個人情報（Sentaro さんとの取り決め）、④ 0F8 の既存のセッションの扱い。**Sentaro さんと決めてから**設計する。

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
| 移行（8 章）・0F8（9 章） | 方針が決まってから | — |
