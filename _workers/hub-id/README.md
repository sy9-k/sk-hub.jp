# SK Hub ID の broker（hub-id.sk-hub.jp）

`_` で始まるフォルダなので、GitHub Pages では公開されません。設計は [`/_sk-hub-id-design.md`](../../_sk-hub-id-design.md)。

SK Hub ID（Firebase Authentication のメール＋パスワード。`identity_uid`）でログインした人の ID トークンを確かめ、
連携している SK Hub Account（`sk_uid`）のカスタムトークンを出す Worker です。`_workers/sso` と同じく、sk-api には触らない別の Worker。

| ファイル | 中身 |
|---|---|
| `src/identity-core.js` | 純粋な判定ロジック（ドキュメント形・トークン判定・紐付け・解除・クレーム） |
| `src/worker.js` | broker 本体（`/exchange`・`/create-account`・`/link`・`/unlink`・`/provision`・`GET /`） |
| `wrangler.jsonc` | Worker の設定（`hub-id.sk-hub.jp`・vars・レート制限） |
| `test.mjs` | 判定ロジックと broker のテスト（外部通信なし） |

## しくみ

許可 Origin（完全一致）: `https://sk-hub.jp`・`https://account.sk-hub.jp`・`https://yeorm.sk-hub.jp`・`https://obang.sk-hub.jp`。
Origin があるのに一覧にないリクエストは 403 `origin`（CORS ヘッダーなし）。Origin のないリクエスト（curl など）は CORS ヘッダーなしで通します。

ID トークンは Firebase の公開鍵（`https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com` の JWKS。kid ごとに使い回し、知らない kid は 1 回だけ取り直す）で RS256 署名を確かめ、
`aud`（プロジェクト ID）・`iss`（`https://securetoken.google.com/<project>`）・`exp`・`iat`・`sub` を見ます。
`/exchange`・`/create-account`・`/link` の SK Hub ID トークンは、そこに `firebase.sign_in_provider == "password"`・`email_verified == true` も要求します。

### `POST /exchange`

`Authorization: Bearer <SK Hub ID の Firebase ID トークン>`

1. 対応表 `hub_identities/{identity_uid}.accountUid` があれば、その SK Hub Account が実在するときだけ `sk_uid` として使う（無ければ `reason: "relink"`）。
2. 対応表が無ければ、`accounts/{identity_uid}` が実在するか見る。実在すれば、既存の SK Hub Account にパスワードを足した人なので、その uid（`identity_uid == sk_uid`）を使い、次回から解決できるよう `hub_identities/{identity_uid}` にも記録する。
3. どちらも無ければ未連携。

| 応答 | 意味 |
|---|---|
| 200 `{ token, destination: "account" }` | `sk_uid` のカスタムトークン（1 時間・RS256・`claims: { sso: true, hub_id: true, email, email_verified: true }`） |
| 200 `{ destination: "hub-id", reason: "unlinked" \| "relink" \| "create-account" }` | 未連携（SK Hub ID の画面へ）。`create-account` は同じ uid への連携はあるが `accounts/{sk_uid}` がまだ無い（`/create-account` で作り始めて規約同意の前、または削除済み） |
| 401 `no-token` / `invalid-token` | トークンがない・使えない（期限切れ・署名不正・別プロジェクト・password 以外・メール未確認など） |
| 403 `origin` / `disabled` | 許可していない Origin・無効化された SK Hub ID |
| 429 `rate-limited` | 1 分に 30 回（IP ごと）を超えた |
| 500 `server` | 鍵・Google への問い合わせの失敗（トークンや鍵はログに出さない） |

「`sso: true`」は現行の Firestore ルールの `isSso()` を通すための橋渡しです（ルールは触っていません）。`google: true` は載せません（招待制のプロダクトは Google 限定のまま）。

### `POST /create-account`

`Authorization: Bearer <SK Hub ID の Firebase ID トークン>`（`/exchange` と同じく password プロバイダ・メール確認済みだけ）

Google・GitHub・LINE・Kakao・パスキーを使わず、**SK Hub ID（メール＋パスワード）単体で新しい SK Hub Account を作り始める**口です。

1. すでに連携済み（対応表 `hub_identities/{identity_uid}.accountUid` の `accounts/{sk_uid}` が実在）→ 重複作成せず、その SK Hub Account のカスタムトークンを返す（200 `{ token, destination: "account" }`。`/exchange` と同じ。何度呼んでも同じ）。
   別の uid への連携があるのに本体が無いときは 409 `relink`。
2. `accounts/{identity_uid}` がすでに実在（同じ uid の SK Hub Account。既存 SK Hub Account にパスワードを足した人など）→ 重複作成せず、対応表を書いてその uid のトークンを返す。
3. 同じメールアドレスの別の SK Hub Account がある（Firebase Auth の `projects/accounts:lookup` を email 指定で引き、別ユーザーの `accounts/{uid}` が実在。または対応表 `hub_identities` を email で引いて別の `identity_uid` に紐付いた `accounts/{accountUid}` が実在）→ 無断で重複作成・合流をせず **409 `link-needed`**（UI で「既存の方法でログインして連携」を案内）。
4. 未連携・重複なし → **`sk_uid = identity_uid`**（SK Hub ID の Firebase Auth UID をそのまま SK Hub Account の UID にする）で、対応表 `hub_identities/{identity_uid}.accountUid = identity_uid` を保存し、`claims: { sso: true, hub_id: true, email, email_verified: true }`（`google` なし）のカスタムトークンを返す（200 `{ token, destination: "account" }`）。
   クライアントはそのトークンで SK Hub Account のセッションに入り、既存の規約同意画面で `accounts/{sk_uid}` を作る（`register()`）。
   まだ `accounts/{sk_uid}` が無いあいだ `/exchange` は `reason: "create-account"` を返し、`/create-account` をもう一度呼べば続きから進められる（何も書かないので途中でやめても壊れない）。

| 応答 | 意味 |
|---|---|
| 200 `{ token, destination: "account" }` | 新しい SK Hub Account（`identity_uid == sk_uid`）のカスタムトークン。連携済み・同じ uid の既存アカウントがあるときはそのアカウントのトークン |
| 401 `no-token` / `invalid-token` | トークンがない・使えない（password 以外・メール未確認など） |
| 403 `origin` / `disabled` | 許可していない Origin・無効化された SK Hub ID |
| 409 `link-needed` | 同じメールアドレスの別の SK Hub Account がある（作成しない） |
| 409 `relink` | 別の SK Hub Account への連携が外れている（対応表はあるが本体が無い） |
| 429 `rate-limited` | 1 分に 30 回（IP ごと）を超えた |
| 500 `server` | 鍵・Google への問い合わせの失敗（トークンや鍵はログに出さない） |

### `POST /link`

`Authorization: Bearer <SK Hub Account の ID トークン>`、本文 `{ "hubIdToken": "<SK Hub ID の ID トークン>" }`（`idToken` も可）

対応表 `hub_identities/{identity_uid}` に `{ kind, email, emailVerified, accountUid, status, createdAt, updatedAt, lastSignInAt }` を保存します。
すでに別の `accountUid` に紐付いていれば 409 `already-linked`。同じアカウントへは何度でも成功します（冪等）。
SK Hub Account の `accounts/{uid}` が無ければ 404 `no-account`。

### `POST /unlink`

`Authorization: Bearer <SK Hub Account の ID トークン>`、本文 `{ "identityUid": "<identity_uid>" }`

対応表を削除します。ほかにログイン方法が残っているときだけ（`identity-core.js` の `unlinkIdentityFromAccount`。Firebase の `accounts:lookup` で `providerUserInfo` を数える）。
`identity_uid == sk_uid`（同じ Firebase ユーザーにパスワードを足した人）のときは `password` プロバイダを数から除きます。
最後のログイン方法なら 409 `last-login`、紐付いていなければ 404 `not-linked`。

> 注意（既知の制限）: `identity_uid == sk_uid` の人の場合は対応表を消すだけで、Firebase ユーザーに足したパスワード（`password` プロバイダ）自体は残ります。その状態では次の `/exchange` で ② の分岐からまた紐付くため、実質的な解除には Firebase のプロバイダ削除（`accounts:update` の `deleteProvider`）が必要です（Phase 2 の課題）。

### `POST /provision`

Phase 1 では未実装で 501 `not-implemented` を返します（新規作成の口は `/create-account` として実装）。

### `GET /`（`/health` も同じ）

`{ "ok": true, "service": "sk-hub-id" }`

## 最初にすること（1 回だけ）

1. シークレット `SA_PRIVATE_KEY` は `_workers/sso` と同じサービスアカウントの秘密鍵（`private_key`）。**値はリポジトリにもチャットにも出さない。**
   - 既存の `SA_PRIVATE_KEY` と同じ値を使う。値は Vault の名前付きシークレット（`FIREBASE_SERVICE_ACCOUNT_JSON` など）から取り出し、`wrangler secret put` の標準入力へ直接流し込む（画面・ログに出さない）。
2. `wrangler.jsonc` の `SA_EMAIL` は `firebase-adminsdk-fbsvc@y-filter-systems.iam.gserviceaccount.com`（sso と同じ）。
3. Firestore の `hub_identities` はクライアントから読み書きさせない（本番ルールのデプロイは別作業。サービスアカウントはルールを越えて読み書きできる）。

## deploy

```
cd _workers/hub-id
npx wrangler deploy
```

初めての deploy で `hub-id.sk-hub.jp` の DNS とカスタムドメインが自動で作られます。`workers_dev` は `false`。

## テスト

```
node _workers/hub-id/test.mjs
```

鍵を作り、JWKS・Firebase・Firestore への問い合わせを差し替えて、判定ロジックと broker の振る舞い（CORS・トークン検証・未連携・対応表・既存アカウント合流・/create-account の新規作成・重複防止・/link・/unlink・/provision・回数制限・署名）を確かめます（外には出ません）。

## 確かめ方（本番）

- `curl -s https://hub-id.sk-hub.jp/` → `{"ok":true,"service":"sk-hub-id"}`
- `curl -s -X POST https://hub-id.sk-hub.jp/exchange -H "Authorization: Bearer invalid"` → 401 `{"error":"invalid-token"}`
- `https://sk-hub.jp/account/id/`（または `https://account.sk-hub.jp/`）から、ブラウザの Console で `fetch("https://hub-id.sk-hub.jp/", { headers: { Origin: "https://sk-hub.jp" } })` が CORS で読めること
- 実アカウントでの確認: Google で SK Hub Account にログイン → 設定でパスワードを追加 → SK Hub ID タブでメール＋パスワード → `/exchange` が 200 `{ token }` になり SK Hub Account の画面が開く
- 新規（SK Hub ID だけ）の確認: SK Hub ID を新規作成 → 確認メール → 統合ログイン画面の「SK Hub ID」タブでログイン → SK Hub ID の画面（未連携）→「SK Hub Account を作成して連携」→ 規約同意 → SK Hub Account のホーム。次にログアウトして SK Hub ID でログインすると、同じ SK Hub Account の画面が開く

> 注意: `/create-account` はサービスアカウントのアクセストークンに `https://www.googleapis.com/auth/identitytoolkit` のスコープを使います（重複チェックの email 指定 lookup のため）。`_workers/sso` と同じサービスアカウント（`SA_EMAIL`）で、権限はそのままで足ります。
