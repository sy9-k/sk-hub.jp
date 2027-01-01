# LINE / Kakao の実体調査と、新 Auth（sk-hub-auth）への完全移行設計

- 調査日: 2027-01-01（読み取りのみ: D1 への `SELECT`、`/auth/start` への GET 相当の POST 1 回、`wrangler secret list`（名前だけ）。書き込み・デプロイ・シークレット変更・実メール送信なし）
- 結論（先に）:
  - LINE / Kakao のログインは **`api.sk-hub.jp`（Worker `sk-api`）** が OAuth を処理し、**Firebase のカスタムトークン**を発行してフロントが `signInWithCustomToken` している。`sk-api` のソースは**このリポジトリにも手元にもない**（Cloudflare に 2026-12-05 の版 `03636222` がデプロイ済みのバンドルのみ）。
  - 既存ユーザーの対応表は **`sk-api` の D1 `logins` テーブルに残っている**（`line` 4 行・`kakao` 1 行、5 distinct uid。うち 3 uid が LINE/Kakao のみ、2 uid は google/github の `auth_identities` と重複、5 uid すべて `accounts` に存在）。**データは失われていない**ので、新 Auth の `auth_identities` へ移せる。
  - 新 Auth に LINE / Kakao の OAuth を実装し（`/auth/line/start|callback`・`/auth/kakao/start|callback`）、コンソールの callback URL 追加・シークレット移設・`logins` の移行を行えば**完全移行は可能**。
  - **この 6-14 PR には入れない（別 PR・6-12-B を推奨）**。理由は §7。

---

## 1. いまの LINE / Kakao ログインの実体

### 1-1. フロント（`repos/sk-hub.jp`）

| 場所 | 動き |
|---|---|
| `assets/hub/account.js` `goExternal(key, mode, returnTo, user)` | `POST https://api.sk-hub.jp/auth/start`（`Authorization: Bearer <Firebase ID token>` は link/reauth のとき）に `{ provider: "line"｜"kakao", mode: "signin"｜"link"｜"reauth", returnTo }` → 応答 `{ url }` へ `location.assign` |
| プロバイダ → callback | `https://api.sk-hub.jp/auth/callback/line`・`/auth/callback/kakao` → sk-api が本人確認 → `returnTo` へ `#sk-auth=<1 回だけのコード>` を付けて戻す |
| `assets/hub/account.js` `externalResult` | 戻ってきたら `POST https://api.sk-hub.jp/auth/exchange { code }` → `{ token（Firebase カスタムトークン）, provider, mode, isNew, name, picture }` → `signInWithCustomToken(auth, res.token)`。表示名・アイコンが無ければ LINE/Kakao の名前・アイコンを Firebase プロフィールに設定 |
| `signInWithLiff(accessToken, create)`（LINE ミニアプリ・SK's Toolbox） | `POST https://api.sk-hub.jp/auth/liff { accessToken, create }` → 同じく Firebase カスタムトークンでログイン（`line/center.js`・`toolbox/shared/line.js` 等） |
| `loadExternalLogins(user)`／`externalLoginsOf` | `GET https://api.sk-hub.jp/logins`（Bearer: Firebase ID token）→ LINE / Kakao / パスキーの連携一覧。解除は `DELETE /logins/:provider` |
| パスキー（`passkeyToken`・`registerPasskey`） | `POST https://api.sk-hub.jp/passkey/*`（WebAuthn）→ Firebase カスタムトークン |
| LINE 通知・ボット | `GET /line/status`・`POST /line/notify`（`assets/hub/account.js`）・`line/center.js`・`admin/inbox/inbox.js`（LINE 返信 API） |

- 既存の LINE / Kakao ユーザーの Firebase トークンは `sign_in_provider: custom`・`skLogin: "line"｜"kakao"`。`uid` は sk-api が作った ID（例: `AYZ…` 形式）で、`accounts/{uid}` の UID と一致している。

### 1-2. Worker `sk-api`（`api.sk-hub.jp`）— ソースは Cloudflare 上のバンドルのみ

- Cloudflare アカウント: メイン（`sakueinakai2023@gmail.com`）。最新デプロイ 2026-12-05 12:04 UTC（`_account-sso-design.md` 12 章のダッシュボード直接編集 `03636222`）。
- シークレット名（`wrangler secret list --name sk-api`、**値は見ていない**）: `FIREBASE_SA`・`KAKAO_CLIENT_SECRET`・`LINE_BOT_SECRET`・`LINE_CHANNEL_SECRET`・`OF8_TOKEN_KEY_V1`・`RESEND_API_KEY`。
- D1 `sk-api`（database_id `134fc54a-e44b-46f3-9cf5-9f2090b56da1`）のテーブル: `logins`・`passkeys`・`states`・`codes`・`challenges`・`line_notify`・`line_chat`・`line_meta`・`line_ai`・`line_contacts`・`of8_tokens`・`of8_limits`。
  - `logins`: `(provider, sub, uid, name, linked_at, used_at)` PRIMARY KEY `(provider, sub)`・UNIQUE `(uid, provider)`。
  - `passkeys`: `(id, uid, rp_id, public_key, counter, transports, name, created_at, used_at)`。
- KV `sk-hub-config` が 1 つある（sk-api の設定用かは未確認）。

### 1-3. 外部プロバイダ設定（`/auth/start` の応答 URL から確認。クライアント ID は公開値）

| プロバイダ | 認可 URL・スコープ | 公開クライアント ID | 既存の callback URL |
|---|---|---|---|
| LINE | `https://access.line.me/oauth2/v2.1/authorize`・`response_type=code`・`scope=openid profile`・`nonce`・`state`（PKCE なし） | LINE Login チャネル ID `2012009401` | `https://api.sk-hub.jp/auth/callback/line` |
| Kakao | `https://kauth.kakao.com/oauth/authorize`・`response_type=code`・`scope=openid profile_nickname profile_image`・`nonce`・`state`（PKCE なし） | REST API キー `70bc7b223690981d5e94604f3a3492e2`（公開の client_id） | `https://api.sk-hub.jp/auth/callback/kakao` |

- 秘密: LINE は `LINE_CHANNEL_SECRET`（LINE Login チャネルのチャネルシークレット。`LINE_BOT_SECRET` は Messaging API のボット用と思われる）、Kakao は `KAKAO_CLIENT_SECRET`（Kakao Developers の REST API キーに紐づくクライアントシークレット）。**値はこの文書にもコードにも出さない**（移設は Vault → `wrangler secret put`）。
- LINE / Kakao とも **OIDC の ID トークン（`openid` スコープ・nonce 付き）**を使っている。`sub` は LINE の userId（`U` + 32 hex、長さ 33）／Kakao の会員番号（数字 10 桁）で、`sk-api` の `logins.sub` と一致している（下記の長さの実測と一致）。

---

## 2. 既存ユーザーの対応表（`sk-api` D1 `logins`）と 4 人の正体

読み取り専用の集計（uid・sub の生の値は出さない）:

| 項目 | 実測 |
|---|---|
| `logins` の行 | **line 4 行（4 uid）・kakao 1 行（1 uid）**・of8 4 行（4 uid、2026-12-20 に切り離し済み） |
| LINE/Kakao の 5 uid | **5 uid すべて `accounts` に存在** |
| うち google/github の `auth_identities` にもある uid | **2**（Google/GitHub と LINE/Kakao の両方を持つ人） |
| LINE/Kakao のみ（`auth_identities` に無い） | **3** |
| `passkeys` | 2 行・2 uid。2 uid とも `accounts` と `auth_identities` に存在し、LINE/Kakao の 5 uid にも含まれる |
| `auth_identities`（`sk-hub-auth`） | google 19 行/19 uid・github 3 行/3 uid（計 21 uid、すべて `accounts` に存在） |
| `accounts`（`sk-hub-data`） | 25 行 |
| `accounts` のうち google/github の対応表が無い 4 件の内訳 | **LINE/Kakao のみ 3 件**（上記）＋ **旧 0F8 のみ 1 件**（of8 の uid で、LINE/Kakao・google/github のどちらにも無い。`hub_identities` にも無い） |

→ 6-13B の「差 4 件 = LINE/Kakao 系」は正しくは **LINE/Kakao のみ 3 件 ＋ 旧 0F8 のみ 1 件**。LINE/Kakao の 3 人は `logins` から `auth_identities` へ移せば新 Auth でログインできる。**旧 0F8 のみの 1 人は 0F8 切り離し済みのため LINE/Kakao では救済できない**（本人に Google / SK Hub ID での作り直し・連携を案内するか、そのままにするかを決める。`FIREBASE-ZERO-ROADMAP.md` の未決事項）。

---

## 3. 新 Auth への完全移行の設計

### 3-1. `_workers/auth` に足すもの

1. **`src/oauth.js` に LINE / Kakao を追加**（`OAUTH_PROVIDERS = ["google", "github", "microsoft", "line", "kakao"]`）
   - LINE:
     - authorize: `https://access.line.me/oauth2/v2.1/authorize`（`response_type=code`, `scope=openid profile`, `nonce`, `state`, `prompt=consent` は任意）
     - token: `https://api.line.me/oauth2/v2.1/token`（client_id・client_secret・code・redirect_uri・grant_type=authorization_code）
     - ID トークン検証: JWKS `https://api.line.me/oauth2/v2.1/certs`（`iss=https://access.line.me`・`aud=<LINE_LOGIN_CHANNEL_ID>`・`nonce` 一致・`exp`）。必要なら `https://api.line.me/oauth2/v2.1/verify` でも可。`sub` = LINE userId。
     - 表示名・アイコン: ID トークンの `name`・`picture`（profile スコープ）。メールは取得しない（現行 scope と同じ）。
   - Kakao:
     - authorize: `https://kauth.kakao.com/oauth/authorize`（`response_type=code`, `scope=openid profile_nickname profile_image`, `nonce`, `state`）
     - token: `https://kauth.kakao.com/oauth/token`
     - ID トークン検証: JWKS `https://kauth.kakao.com/.well-known/jwks.json`（`iss=https://kauth.kakao.com`・`aud=<KAKAO_CLIENT_ID>`・`nonce` 一致）。`sub` = Kakao 会員番号。表示名・アイコンは `nickname`・`picture` クレーム。
   - 既存の Google / GitHub / Microsoft と同じく PKCE S256・state 署名 Cookie（`__Host-sk_auth_oauth`）・`/auth/:provider/callback` の共通処理に乗せる（`callback` の `not-linked` は同じく 403）。
2. **vars / secrets（`wrangler.jsonc`・Vault → `wrangler secret put`）**
   - vars: `LINE_LOGIN_CHANNEL_ID`（`2012009401`）・`KAKAO_CLIENT_ID`（`70bc7b…`）
   - secrets: `LINE_LOGIN_CHANNEL_SECRET`（sk-api の `LINE_CHANNEL_SECRET` と同じ値）・`KAKAO_CLIENT_SECRET`（sk-api の `KAKAO_CLIENT_SECRET` と同じ値）
   - callback: `https://auth.sk-hub.jp/auth/line/callback`・`https://auth.sk-hub.jp/auth/kakao/callback`
3. **セッションのクレーム**
   - `login_provider`: `line` / `kakao`（`claims.js` の `LOGIN_PROVIDERS` に LINE・KAKAO は既にある）
   - `skLogin: "line"|"kakao"`・`sso: true`・`email: ""`・`email_verified: false`（`buildAccessClaims` の既存の互換クレームのまま。LINE/Kakao は現行スコープではメールを取らない）
   - `uid`（`sub`）= `auth_identities.account_uid`（＝既存の `accounts.uid` を変えない）
   - 表示名・アイコンは新 Auth のセッションに載せない（従来 `signInWithCustomToken` 後に `updateProfile` で Firebase に書いていただけ。必須なら `GET /session/me` に `name`/`picture` を追加するか UI はプロフィール未設定のままでよい）。
4. **`auth_identities` の provider に `line` / `kakao` を許容**（`schema.sql` のコメント更新・`identity` 系の `METHOD_PROVIDERS` に後で追加。解除 `DELETE /auth/methods/:provider` を LINE/Kakao にも効かせる）
5. **旧 uid（`sk-api` の uid）の扱い**: `login_provider: line/kakao` の最初のログインで、`logins.uid` を `account_uid` としてそのまま使う（新しい uid を振らない）。
6. **LIFF**（LINE ミニアプリ用）: `POST /auth/liff` の置き換え。`sk-api` は LIFF のアクセストークンを受け取って LINE の `https://api.line.me/v2/profile` 等で `sub` を確かめ、`logins(line, sub)` の uid でカスタムトークンを出していた。新 Auth では `POST /auth/line/liff`（または `/auth/line/exchange`）として、LINE の `GET https://api.line.me/v2/profile`（Bearer: LIFF access token）で `userId` を確認 → `auth_identities('line', userId)` → `POST /session/external` 相当の 1 回コード、または LINE の `access_line` ドメイン内からは CORS が要るため、`sk-hub.jp` 側の JS（`line/center.js`・`toolbox/shared/line.js`）が受け取って新 Auth のセッションを張る形にする。スコープが大きいので別 PR（6-12-C）に分けるのがよい。

### 3-2. 移行データ（`logins` → `auth_identities`）

`sk-api` の D1 `logins` から `provider IN ('line','kakao')` の 5 行を、`sk-hub-auth` の `auth_identities` に移す（**この PR では書き込んでいない**。実施は deploy の段階で）。

```sql
-- ① sk-api の D1 から読み取る（SELECT のみ）
SELECT provider, sub, uid, linked_at, used_at FROM logins WHERE provider IN ('line','kakao');
-- 実測: line 4 行・kakao 1 行（5 uid）
```

```sql
-- ② sk-hub-auth へ INSERT（今は実行しない。provider は 'line'|'kakao'、subject は sub、account_uid は uid）
INSERT OR IGNORE INTO auth_identities (provider, subject, account_uid, email, created_at, updated_at)
VALUES (?, ?, ?, '', ?, ?);
-- 件数: 5 行。既存の google/github 21 行と重複する account_uid は 2 件（行は増える）。
-- 確認: SELECT provider, COUNT(*) FROM auth_identities GROUP BY provider → google 19 / github 3 / line 4 / kakao 1
```

- 移行後は `resolveSkUid` と同じく `auth_identities(provider, subject)` → `account_uid` で既存の SK Hub Account にそのまま入る。
- **LINE / Kakao の `sub` と `logins.sub` が同じ形式であることは確認済み**（LINE は 33 文字 = `U`+32 hex、Kakao は 10 桁の数字。移行前に 1 件ずつ、実ログインの ID トークンの `sub` と `logins.sub` を突き合わせて確かめる。**一致しない場合は `logins` の sub を正として当て直す**）。
- 旧 0F8 のみの 1 uid（LINE/Kakao・google/github なし）は移行できない → 本人への案内方針を決める。

### 3-3. フロントの変更（別 PR）

- `assets/hub/account.js` `signIn(key)`: `line` / `kakao` を `redirectToOAuth(key, location.href)` に（新 Auth の `/auth/line/start`・`/auth/kakao/start`）。`externalResult` の `/auth/exchange`（sk-api）は使わなくなる。`goExternal` は link / reauth 用に残すか新 Auth の link へ。
- LINE アプリ内ブラウザ（`inLineApp()`）・KakaoTalk 内（`inKakaoApp()`）: いまは `availableLogins()` が LINE だけ／Kakao だけを出す。新 Auth のリダイレクトでも同じ（`return_to` は現在 URL。LINE アプリ内でも https の `sk-hub.jp` は許可オリジン）。
- `loadExternalLogins`: 新 Auth の `GET /auth/methods` に寄せる（provider `line`/`kakao` を返すようにする）。
- 地域ホスト（kr / cn / tw / eu / global）は `availableLogins` の `REGIONAL_LOGINS`（今は google/github/microsoft のみ）に line/kakao を足すかは別途（CORS は 6-14 で追加済み）。
- ログイン UI は変更なし（`data-acct-signin="line"｜"kakao"` のボタンがそのまま `signIn("line")` を呼ぶ）。

### 3-4. 外部コンソール・シークレット作業（キー名のみ）

| 場所 | 作業 |
|---|---|
| LINE Developers（プロバイダ・LINE Login チャネル `2012009401`） | Callback URL に `https://auth.sk-hub.jp/auth/line/callback` を追加（既存の `https://api.sk-hub.jp/auth/callback/line` は移行完了まで残す）。スコープ `openid profile` のまま。チャネルシークレットは既存値 |
| Kakao Developers（アプリ、REST API キー `70bc7b…`） | Redirect URI に `https://auth.sk-hub.jp/auth/kakao/callback` を追加（既存 `https://api.sk-hub.jp/auth/callback/kakao` は残す）。Kakao Login・OIDC・同意項目（profile_nickname / profile_image）は既存のまま |
| Cloudflare `sk-hub-auth` | `wrangler secret put LINE_LOGIN_CHANNEL_SECRET`・`wrangler secret put KAKAO_CLIENT_SECRET`（値は Vault → 標準入力。既存 `sk-api` の `LINE_CHANNEL_SECRET`・`KAKAO_CLIENT_SECRET` と同じ値。**値は画面・ログ・PR に出さない**） |
| Cloudflare `sk-hub-auth` | vars `LINE_LOGIN_CHANNEL_ID`・`KAKAO_CLIENT_ID` を `wrangler.jsonc` に追加して deploy |
| Cloudflare `sk-api`（移行後） | LINE / Kakao / パスキー / LIFF の受け口を止める（ログイン 410 など）。LINE ボット（`LINE_BOT_SECRET`・`line_notify` 等）と LINE 返信・お問い合わせチャットはメッセージ機能なので残す |
| Cloudflare `sk-api` D1 `logins` | 移行後も **消さずに残す**（ロールバック用。`passkeys` も同様） |

### 3-5. パスキー・LIFF（Firebase CLOSE には必要、LINE/Kakao とセットで 6-12 系）

- パスキー: `sk-api` の `passkeys`（2 行/2 uid）を `_workers/auth` の `auth_passkeys`（または同等の D1 表）へ移し、WebAuthn 検証（rpID `sk-hub.jp` 固定・origin は `https://sk-hub.jp` と `https://account.sk-hub.jp`）を `_workers/auth` に実装。登録済みの公開鍵はそのまま使える想定（rpID を変えない）。登録・ログインのエンドポイントを新 Auth に用意し、`account.js` の `passkeyToken` / `registerPasskey` を差し替える。
- LIFF: §3-1-6。LINE のチャネル設定（LIFF アプリのエンドポイント URL）と `line/center.js`・`toolbox/shared/line.js` の差し替え。

---

## 4. 実装の規模・PR 分割

| PR（案） | 内容 | 見積 |
|---|---|---|
| **6-12-B** | `_workers/auth`: LINE / Kakao OAuth（oauth.js・worker.js・wrangler.jsonc・README・test.mjs）＋ `auth_identities` の provider 拡張。**この PR のテストと同じく fetch 差し替えで ID トークン検証・nonce・aud・not-linked・セッション発行を実テスト** | L（1〜1.5 日） |
| **6-12-C** | データ移行（`logins` 5 行 → `auth_identities`）＋コンソールの callback 追加＋シークレット移設＋フロントを新 Auth リダイレクトへ（`externalResult` 撤去）＋実ログイン確認 | M〜L（0.5〜1 日） |
| **6-12-D** | パスキー（WebAuthn）を新 Auth へ＋`passkeys` 2 行移行、LIFF の置き換え | L（1 日） |

（上記は 2026-12-31 の PLAN の PR 6-12 を 3 つに分けたもの。6-12 は 1 本の見積 L 1.5 日だが、LINE / Kakao / パスキー / LIFF を 1 本にすると検証が大きいので分けた。）

---

## 5. この PR（6-14）でやったこと・やらなかったこと

- やった: Google / GitHub / SK Hub ID の画面を新 Auth へ切り替える（`AUTH_CLIENT_V2 = false` のまま、OFF では従来どおり）。LINE / Kakao は Firebase 併用のまま動くよう、セッション判定を新 Auth → Firebase の順にし、`externalResult` を V2 でも動かし、`data-api` を Firebase ID トークンへフォールバックさせた。`/account/id/verify/` の新設、`ALLOWED_ORIGINS` の地域ホスト追加。
- やらなかった: LINE / Kakao の OAuth 実装とデータ移行（上記 §3、別 PR 6-12-B〜D）。コンソール変更・シークレット変更・D1 書き込みは禁止事項のため。
- リスク・未確認: 実アカウントでの LINE / Kakao ログインの最終確認はまだ（Firebase のままなので今回の変更では動線不変）。`logins.sub` と LINE/Kakao の ID トークン `sub` の一致は 1 件ずつ実ログインで確認が必要（§3-2）。
