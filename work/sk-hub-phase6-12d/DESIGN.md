# Phase 6 PR 6-12-D — パスキー（WebAuthn）と LIFF を新 Auth（sk-hub-auth）へ

- 2027-01-02 作成。`main` = `3490341`（PR #290・#291 マージ後）の上に積む。
- ねらい: 旧 `sk-api`（`api.sk-hub.jp`、ソースは Cloudflare 上のバンドルのみ）の `/passkey/*` と `POST /auth/liff` を `_workers/auth` に移し、Firebase のカスタムトークン発行を無くす（Firebase CLOSE への最後の大きな認証依存）。
- **この PR ではデプロイ・D1 書き込み・マージをしない。** `AUTH_CLIENT_V2 = false` は変えない。

## 1. 実装したもの

### 1-1. パスキー（`src/webauthn.js`・`src/passkey.js`）

| ルート | 内容 |
|---|---|
| `POST /passkey/register/options` | Bearer（新 Auth のアクセストークン）必須。`{ ticket, options }`（`rp.id = PASSKEY_RP_ID` 既定 `sk-hub.jp`、ES256/RS256、`attestation: "none"`、`excludeCredentials`、`residentKey: "required"`）。1 uid・1 rp_id 10 件まで |
| `POST /passkey/register/verify` | `{ ticket, response, name }` → `auth_passkeys` に 1 行（`public_key` は COSE の base64url）。重複は 409 in-use |
| `POST /passkey/login/options` | `{ ticket, options }`（discoverable credential。`allowCredentials: []`） |
| `POST /passkey/login/verify` | `{ ticket, response, expectUid? }` → 検証して `login_provider: "passkey"` のセッションを発行（access_token ＋ `__Host-sk_auth_rt` Cookie） |

- 検証は外部ライブラリなし（WebCrypto）。CBOR デコーダ・COSE 鍵（EC2 P-256 = ES256 / RSA = RS256）・authenticatorData（rpIdHash・UP・AT・署名カウンタ）・clientDataJSON（type/challenge/origin/crossOrigin）・署名（`authData || SHA-256(clientData)`。ECDSA は DER→r||s）・attestation は `fmt = "none"`（attStmt 空）だけ許可。
- チャレンジは D1 `auth_passkey_challenges` に 5 分だけ置き、`DELETE ... RETURNING` で 1 回きり。
- 旧 `sk-api` と同じ定数: `PASSKEY_MAX = 10`・`CHALLENGE_TTL = 300s`・`rpName = "SK Hub Systems"`・許可 Origin は `https://sk-hub.jp,https://account.sk-hub.jp`（旧 `SITE_ORIGINS` と同じ。`PASSKEY_ORIGINS` で変更可）。
- 旧 `sk-api` は Firebase カスタムトークンを返していた → 新 Auth はそのまま新しいセッションを発行する（`src/session-issue.js` を共通化）。
- Firebase の `disabled` 確認は OAuth callback と同じ（`isNewAuthAccountUid` の uid は問い合わせない）。

### 1-2. LIFF（`src/liff.js`）

| ルート | 内容 |
|---|---|
| `POST /auth/liff`（別名 `POST /auth/line/liff`） | `{ accessToken }` → LINE の `oauth2/v2.1/verify`（`client_id` が `LINE_LIFF_CHANNEL_IDS`。未設定なら `LINE_LOGIN_CHANNEL_ID`・`expires_in > 0`）→ `v2/profile` の `userId` → `auth_identities(provider='line', subject=userId)` → `login_provider: "line"` のセッション |

- 旧 `sk-api` の `create: true`（新規 uid 作成）は**しない**（OAuth の未登録と同じく `403 not-linked`。自動でアカウントを作らない方針にそろえる）。
- 名前・アイコンは返さない（新 Auth のセッションはプロフィールを持たない。旧フロントの `updateProfile` 相当は不要）。

### 1-3. スキーマ・設定（公開値のみ）

- `schema.sql`: `auth_passkeys`・`auth_passkey_challenges` を追加（`IF NOT EXISTS`。既存 D1 にもう一度流せばよい）。
- `wrangler.jsonc` vars: `PASSKEY_RP_ID = "sk-hub.jp"`・`PASSKEY_ORIGINS = "https://sk-hub.jp,https://account.sk-hub.jp"`・`LINE_LIFF_CHANNEL_IDS = "2011967990,2011967991,2011967992,2012009401"`（旧 `sk-api` の `LIFF_CHANNEL_IDS` と同じ公開値）。新しいシークレットは不要。
- 移行 SQL テンプレート: `_workers/auth/PASSKEY-LIFF-MIGRATION-SQL.md`（**未実行**。生の値は書かない）。

### 1-4. フロント（`AUTH_CLIENT_V2 = true` のときだけ新 Auth を使う）

- `assets/hub/auth-client.js`: `passkeyLoginOptions`・`verifyPasskeyLogin`・`passkeyRegisterOptions`・`verifyPasskeyRegistration`・`signInWithLiff` を追加。
- `assets/hub/account.js`: V2 のとき `signIn("passkey")`・`registerPasskey`（`linkLogin(user,"passkey")` を含む）・`signInWithLiff` が新 Auth の口を使う。既定（`false`）のあいだは従来の Firebase／`api.sk-hub.jp` のまま。
- `AUTH_CLIENT_V2 = false` は変更なし。`assets/hub/account-session.js` の `NEW_AUTH_LOGIN_KEYS` も変えない（パスキーはリダイレクトではなく JS の分岐）。

## 2. この PR でやっていないこと（残り・要確認）

1. **D1 への適用と移行の実行**（承認後）: `schema.sql` 適用 → `sk-api.passkeys` 2 行（2 uid・rp_id は両方 `sk-hub.jp`・counter 0・COSE 形式）を `PASSKEY-LIFF-MIGRATION-SQL.md` で `auth_passkeys` へ。`sk-api` 側は残す（ロールバック用）。
2. **deploy と実ログイン確認**: `sk-hub-auth` の本番デプロイ → 既存パスキー 2 件でログイン、新規登録 → ログイン、LIFF（`line/center.js`・`toolbox/shared/line.js`）でのログイン。この PR では deploy していない。
3. **`/auth/methods` へのパスキー追加**（一覧・解除）: いまは `auth_passkeys` を読む口が `/auth/methods` に無い（旧 `/logins` は Firebase トークン前提）。V2 のアカウント画面で「パスキー◯個」を出す・外すには別途 `auth_passkeys` の一覧／解除 API とアカウント画面の対応が要る。
4. **account-page.js の V2 表示**: `externalLoginsOf(user)`（旧 `/logins`）は新 Auth のセッションでは空なので、パスキー数・「追加」ボタンの表示は従来のまま。アカウント画面の UI 統合は (3) と一緒に行う。
5. **LINE だけの新規ユーザー**: 新 Auth では LINE/LIFF で自動アカウントを作らない（`403 not-linked`）。作成が必要なら 6-16 系の判断と同じく別途決める。
6. **`sk-api` のログイン口の停止**: パスキー・LIFF の移行完了後（ダッシュボード作業。ソースが無いためバンドルを保存してから）。

## 3. テスト（実行済み・全 PASS）

```
node _workers/auth/test.mjs          # auth claims: all tests passed / auth worker: all tests passed
node assets/hub/auth-client.test.mjs # 134 checks ALL PASSED
node assets/hub/account-session.test.mjs # 148 checks ALL PASSED
node assets/hub/data-api.test.mjs    # 148 checks ALL PASSED
```

- `test.mjs` に追加した確認: webauthn の CBOR/COSE/DER/登録・アサーション検証（正常系と challenge・origin・カウンタ巻き戻り）、登録 options（Bearer なし 401・Origin 制限・excludeCredentials・上限 10 件）、登録 verify（invalid-challenge・1 回きり ticket・invalid-origin・unsupported-attestation・in-use・別ユーザーの ticket・uid 不一致）、ログイン options/verify（Origin なし・invalid-challenge・unknown-passkey・正常系で passkey セッションとカウンタ更新・ticket 再利用・invalid-counter・expectUid mismatch・disabled・期限切れ）、LIFF（Origin・正常系で line セッション・別名ルート・not-linked・bad-token 各種・disabled・未設定 503）。生の認証情報はログにもレスポンスにも出さない。
