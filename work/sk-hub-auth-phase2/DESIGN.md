# SK Hub Auth Worker（auth.sk-hub.jp）設計 — Firebase → Cloudflare 移行 Phase 2 / Step 1

- 作成: 2026-12-30（`main` = `bfe8fca` 基準・feature ブランチ `feat/auth-worker-phase2`）
- 更新: 2026-12-30（SK の決定 1〜4・6 を「確定」に反映。SK Hub ID **案A（lazy migration）**の実装＋単体テスト、招待制プロダクトの **Google 限定**判定 `isGoogleLogin` を追加。5・7 は確認待ち）
- 更新（2回目）: 2026-12-30（**Google / GitHub / Microsoft の OAuth 2.0 フロー（Authorization Code + PKCE S256 + state + nonce）**と D1 `auth_identities` を実装・単体テスト追加。Q5 は **Google/GitHub 作成済み・vault 保存済み、Microsoft 枠実装済み（Azure アプリ登録待ち）** に更新）
- 更新（3回目）: 2026-12-30（**Q7 確定（2026-12-30）**。2-1 インフラ準備として D1 `sk-hub-auth` 作成・`schema.sql` 適用・`database_id` 差し替え・secret 4 つ（`AUTH_SIGNING_JWK`・`SA_PRIVATE_KEY`・`GOOGLE_OAUTH_CLIENT_SECRET`・`GITHUB_OAUTH_CLIENT_SECRET`）投入・初回 deploy と疎通確認を実施）
- 位置づけ: Phase 2「Firebase Auth の代わりになる新しい認証基盤」の **設計＋土台の実装＋テスト**。本番デプロイ・本番切替・Firestore ルール変更・既存 Worker の書き換えは **一切していない**（PR は OPEN のまま）。
- 関連資料: `work/sk-hub-integration-audit/06-migration-order.md`（Step 0〜2）、`01-firestore-usage.md`、`02-collections.md`、`05-risk-checklist.md`、`_sk-hub-id-design.md`、`_account-sso-design.md`。

---

## 1. 目的とスコープ

| 今回やったこと | 今回やらないこと（次段階・Step 2 以降） |
|---|---|
| 新 Auth Worker（`_workers/auth/`＝`auth.sk-hub.jp`）の設計（この文書） | 本番 deploy・本番切替・DNS／ルート設定の適用 |
| Worker の骨格: `GET /`・`/health`・`GET /.well-known/jwks.json`＋ **SK Hub ID 案A（lazy migration）のパスワードログイン `POST /auth/password/login`** | SK Hub ID のサインアップ・メール確認・パスワード再設定・メール変更・メール送信（Google / GitHub / Microsoft OAuth の実フローは 2026-12-30 追加＝§4.1） |
| **Google / GitHub / Microsoft OAuth 2.0 のフロー**（`/auth/:provider/start`・`/auth/:provider/callback`）と `auth_identities`（2026-12-30 追加） | Microsoft の Azure（Entra ID）アプリ登録（SK の操作 1 回）・OAuth ユーザーの `auth_identities` 初期化（Step 0 エクスポート） |
| ES256 署名 JWT の発行・検証・リフレッシュ・ログアウト・`/session/me`、**招待制プロダクトの Google 限定判定（`isGoogleLogin`）** | 7 Worker（sso / hub-id / billing / support / admin invite-mail / artichoke-adapter / pickle-bridge）の書き換え |
| **dual verify 用の共通ヘルパの雛形**（`src/verify.js`） | Firestore → D1 のデータ移行（ETL）・クライアント（`account.js` ほか）の差し替え |
| セッション保管と SK Hub ID 資格情報の D1 スキーマ（`auth_sessions`・`auth_credentials`）と単体テスト（Node で実行） | 既存 Firebase Auth・Firestore・既存 Worker の変更（**ゼロ**） |

前提: Firestore も Firebase Authentication も本番で今までどおり動いたまま。新 Auth Worker は Firebase の **代替として育つ土台**であり、移行が終わるまで両方が併存する。

---

## 2. 現状の棚卸し（コードで確認した事実）

### 2.1 Firebase Authentication が今担っているもの
- ログイン手段: Google / GitHub（Firebase の popup・redirect）、Microsoft（現在無効 `MICROSOFT_LOGIN=false`）、メール＋パスワード（SK Hub ID）、LINE / Kakao / パスキー / LIFF（別リポジトリ `sk-api` が本人確認して Firebase の**カスタムトークン**を発行）、**匿名認証**（`_windows-logon` の端末トークン、`lyrics` のカラオケ部屋）。
- カスタムトークン: `_workers/sso`（`sso: true`・`rp`・`google`・`email_verified`）、`_workers/hub-id`（`sso`・`hub_id`・`email`・`email_verified`）、`sk-api`（`skLogin: line|kakao|passkey`）。
- ID トークン（1 時間・RS256・自動更新）、メール確認・パスワード再設定・再認証（`authTime` 4 分）・メール変更（`verifyBeforeUpdateEmail`）・アカウント削除。
- クレーム: `firebase.sign_in_provider`、`email_verified`、`sso`、`hub_id`、`google`、`skLogin`、`rp`、`service`。

### 2.2 7 Worker のトークン検証（dual verify の対象）
| Worker | 今の検証方法 | 使う claims / 追加の確認 |
|---|---|---|
| `sso/src/worker.js` L89–100 | `identitytoolkit accounts:lookup` | uid・disabled・email・emailVerified・Google か |
| `hub-id/src/worker.js` L136–190 | 自前 JWKS（RS256） | password プロバイダ＋ `email_verified`（`/exchange` 等） |
| `billing/src/worker.js` L277–288 | `accounts:lookup` | uid → `isDeveloper`（SA で `config/developers` 読み） |
| `support/src/auth.js` L63–120 | 自前 JWKS（RS256） | `checkDeveloper` は**本人のトークン**で Firestore `config/developers` を GET |
| `admin/src/invite-mail.js` L138–145 | 本人のトークンで Firestore `config/developers`・`hub_invites` を GET | 同上 |
| `artichoke-adapter/src/firebase.js` L146–172 | `accounts:lookup`（＋ `jwtPayload` で provider） | `signInWithPassword`（SK Hub ID 照合）も Firebase に依頼 |
| `pickle-bridge/src/worker.js` L145–230 | 自前 JWKS（RS256） | **Google 限定**＋ `email_verified` ＋ 許可メールリスト |

### 2.3 2 層の UID と引き継ぎ
- 本体は `accounts/{uid}`（**sk_uid**。データ・プラン・Study・Toolbox・billing の参照先。**UID は変えない**）。
- SK Hub ID は `hub_identities/{identity_uid}` の対応表 `accountUid` → `sk_uid`（`_workers/hub-id/src/worker.js` L355–365、`identity-core.js` の `resolveHubIdSignIn`）。`identity_uid == sk_uid` になるのは「既存 SK Hub Account にパスワードを足した人」と「SK Hub ID 単体で新規作成した人」。
- `accounts/{uid}` に**メールアドレスは保存していない**（Google の名前・メールは Firebase Auth にだけある。Firestore ルールのコメント）。→ 新 Auth で Google OAuth の `sub`／メールから既存の UID を引くには、Firebase Auth 側のユーザー情報（`localId`・`providerUserInfo[].rawId`・`email`）を対応表に移す必要がある（§7）。

### 2.4 claims に依存している場所（移行で壊してはいけない）
- Firestore ルール: `isSso()` / `isAdmin()`（`sign_in_provider == custom && sso`）、`inviteGoogle()`（google または `sso && google && email_verified`）、`isOf8()`。**今回は触らない**。
- クライアント: `assets/hub/invite.js` L45–68（`claims.sso` / `claims.google` / `emailVerified`）、`study/cloud.js` L85–92（`signInProvider === "custom" && claims.sso && claims.google !== true`）、`account/account-page.js` L538–541・`account/id/id-page.js` L177,249（`claims.hub_id`）。

---

## 3. 目標アーキテクチャ

```
[ブラウザ / アプリ]
   │  ログイン（Google / GitHub / SK Hub ID / LINE・Kakao / パスキー）
   ▼
auth.sk-hub.jp（_workers/auth）── 署名鍵 ES256（Cloudflare Secret）・JWKS 公開
   │  セッション発行: access JWT（15分・Bearer） ＋ refresh token（HttpOnly Cookie）
   │  D1 sk-hub-auth: auth_sessions（refresh の SHA-256 だけ）
   ▼
各 Worker（sso / hub-id / billing / support / admin / artichoke-adapter / pickle-bridge / 新 API）
   │  verifyAnyToken(): 新 Auth の ES256 トークン or 移行中の Firebase ID トークンを同じ形で検証
   ▼
（Step 3〜）D1 / R2 / KV の API（accounts・config ほか）
```

- Auth Worker の責務は「**本人確認・セッション発行・トークン検証・失効**」だけ。プロフィールや設定（`accounts/{uid}`）は持たない（Step 6 の accounts API の担当）。
- 既存 7 Worker は `verifyAnyToken()` に置き換えるだけで、**新旧どちらのトークンでも同じように本人を確定できる**（Step 2）。
- クライアントの Firestore アクセスは移行が終わるまで Firebase ID トークンのまま（Firestore は Firebase のトークンしか受け付けないため、新 Auth のトークンを Firestore に渡すことはない）。

---

## 4. API 面

### 4.1 今回実装したもの（`_workers/auth/src/worker.js`）
| メソッド・パス | 中身 |
|---|---|
| `GET /`・`GET /health` | `{ "ok": true, "service": "sk-hub-auth" }`（鍵・D1 が未設定でも 200） |
| `GET /.well-known/jwks.json` | 公開鍵の JWKS `{ keys: [{ kty:"EC", crv:"P-256", x, y, kid, alg:"ES256", use:"sig" }] }`。`Cache-Control: public, max-age=300`。秘密鍵 `d` は出さない。鍵未設定は `503 not-configured` |
| `POST /session/exchange` | **移行ブリッジ**。Firebase の ID トークン（`Authorization: Bearer` または本文 `{ "idToken" }` / `{ "firebaseToken" }`）を RS256/JWKS で検証 → `uid = sub`（＝既存 sk_uid）。`200 { token_type:"Bearer", access_token, expires_in, uid, login_provider }` ＋ `Set-Cookie: __Host-sk_auth_rt=<rt_…>; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=…`。**refresh token は本文に出さない**。匿名は `403 anonymous-not-supported`、旧 0F8・unknown は `403 provider-not-supported`、鍵・D1 未設定は `503 not-configured` |
| `POST /session/refresh` | refresh token（Cookie か本文 `{ "refresh_token" }`）を SHA-256 で引き当て、失効なし・期限内なら **新しい refresh token に付け替え**（前のは `401 invalid-refresh-token`）、新しいアクセストークンを返す（`Set-Cookie` で差し替え）。`401 session-revoked` / `401 session-expired` / `400 refresh-token-required` |
| `POST /session/logout` | Cookie の refresh token（または Bearer のアクセストークンの `sid`）のセッションに `revoked_at` を入れ、Cookie を消す（`Max-Age=0`）。`200 { ok:true }`。冪等 |
| `GET /session/me` | Bearer のアクセストークンで `{ uid, email, email_verified, login_provider, auth_time, expires_at, source:"auth" }` を返す（`/api/me` 相当の最小。プロフィールは Step 6 で accounts API と合わせる） |
| `POST /auth/password/login` | **SK Hub ID（メール＋パスワード）案A lazy migration（2026-12-30 追加）**。本文 `{ "email", "password" }`。① D1 `auth_credentials` に同じメールの行があればそこで PBKDF2 照合（間違いでも Firebase に問い合わせない）→ ② 無ければ `FIREBASE_API_KEY` で Firebase `accounts:signInWithPassword` に照合し、返った ID トークンを `verifyFirebaseToken` で確かめて（`password`・`email_verified`・`localId` 一致）成功時に PBKDF2-HMAC-SHA-256（100,000 回・16B salt・32B 導出）で `auth_credentials` に保存（`source: "firebase_lazy"`）→ ③ `hub_identities/{identity_uid}.accountUid` → `accounts/{accountUid}`、無ければ `accounts/{identity_uid}`（`_workers/hub-id` の `/exchange` と同じ規則）で sk_uid を引き継ぎ、`login_provider: "hub_id"` の新セッションを発行。`200 { token_type, access_token, expires_in, uid, login_provider:"hub_id", migrated }` ＋ `Set-Cookie: __Host-sk_auth_rt`。未連携は `403 not-linked`（`reason`: `unlinked`｜`create-account`｜`relink`）、`disabled` は `403 disabled`、メール未確認は `403 email-not-verified`、誤りは `401 invalid-credentials`、Firebase 障害は `502 upstream`、`FIREBASE_API_KEY` 未設定で D1 にも無い人は `503 not-configured` |
| `GET /auth/:provider/start` | **OAuth 2.0 開始（Google / GitHub / Microsoft。2026-12-30 追加）**。state（32B）・nonce・PKCE verifier（S256）を作り、HMAC-SHA-256 で署名した Cookie `__Host-sk_auth_oauth`（`Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`）に入れてプロバイダの認可画面へ `302`。署名鍵は `AUTH_SIGNING_JWK` の秘密値 `d` から導出（新しいシークレットなし）。任意の `return_to` は許可オリジン（CORS と同じ完全一致）の https URL だけ（駄目なら `400 invalid-return-to`・Cookie も出さない）。既定は `https://account.sk-hub.jp/`。client_id / client_secret 未設定（Microsoft は Azure アプリ登録待ち）は `503 not-configured` |
| `GET /auth/:provider/callback` | **OAuth 2.0 callback（2026-12-30 追加）**。署名 Cookie を検証し state を定数時間比較 → 成否にかかわらず Cookie を即削除（`Max-Age=0`）→ `code` をトークンに交換 → プロフィール検証（Google: id_token の `email_verified === true`／GitHub: `/user` の数値 `id` と `/user/emails` の `primary && verified`／Microsoft: id_token の `oid`（無ければ `sub`）と `xms_edov === true`）→ `auth_identities(provider, subject)` で `account_uid`（sk_uid）を引き、無ければ `403 not-linked`（`reason: "unlinked"`。自動で作らない・自動リンクしない）→ `auth_sessions` にセッション作成 → リフレッシュトークン（`__Host-sk_auth_rt`）を Cookie で付けて `return_to` へ `302`（URL にトークンを載せない。アクセストークンはクライアントが `POST /session/refresh` で受け取る）。エラー: `400 invalid-state / invalid-nonce / invalid-request / oauth-denied / invalid-return-to`、`401 invalid-id-token / invalid-profile`、`403 email-not-verified / not-linked`、`502 upstream`、`503 not-configured` |

共通: JSON は `Cache-Control: no-store`。セキュリティヘッダー（HSTS・nosniff・Referrer-Policy）を全応答に付与。POST に IP ごとのレート制限（Workers ratelimits `RATE_LIMIT`、namespace **2008**、30回/分）。`/auth/password/login` はさらにメール単位で `RATE_LIMIT` を `pw:<SHA-256(email)>` のキーでも呼ぶ（メールの生の値はキーにしない）。エラーは `{ "error": "<種別>" }` だけで、トークン・鍵・メール・パスワードの値はログにもレスポンスにも出さない。

### 4.2 将来のエンドポイント（設計のみ・未実装）
| メソッド・パス | 中身 |
|---|---|
| `POST /auth/hub-id/sign-up`・`/verify-email`・`/resend-verification`（サインインは `POST /auth/password/login` として実装済み） | SK Hub ID（メール＋パスワード）。メール確認必須 |
| `POST /auth/hub-id/password/forgot`・`/reset`・`/change`、`POST /auth/hub-id/email/change` | 再設定・変更（一回限りトークン・短命） |
| `POST /session/external` | `sk-api` からのサーバー間グラント（LINE / Kakao / LIFF / パスキー） |
| `POST /session/device` | 匿名の端末トークン（Windows ログオン・lyrics）。ユーザーセッションとは別スコープ |
| `POST /session/refresh` の再利用検知・`POST /session/introspect` | 前の refresh の再利用でセッション全体を失効、即時失効の確認が必要な API 用 |
| `POST /session/rp-grant` | Search3958 等への RP グラント（`rp`・`service` クレーム付き短命トークン。`_workers/sso` の `/grant` の後継） |
| `POST /session/revoke-all`・`DELETE /account/sessions` | 全端末ログアウト（`revokeSessionsByUid` を使用） |

### 4.3 CORS と Origin
- 許可 Origin は**完全一致**の 5 つ: `https://sk-hub.jp`・`https://account.sk-hub.jp`・`https://yeorm.sk-hub.jp`・`https://obang.sk-hub.jp`・`https://support.sk-hub.jp`（`env.ALLOWED_ORIGINS` のカンマ区切りで上書き可）。`https://search3958.github.io` は RP グラント実装時に追加判断。
- `Origin` があるのに許可外なら `403 origin`（CORS ヘッダーなし）。`Origin` のないリクエスト（curl・サーバー間）は CORS ヘッダーなしで通す（既存 Worker と同じ）。
- 許可 Origin へは `Access-Control-Allow-Origin`（その Origin）・`Allow-Credentials: true`・`Allow-Headers: Authorization, Content-Type`・`Allow-Methods: GET, POST, OPTIONS`。JWKS だけ公開で `*`。

---

## 5. トークン・セッション方式

### 5.1 採用: 「短命 Bearer アクセストークン ＋ HttpOnly Cookie のリフレッシュトークン」
| 案 | 判定 | 理由 |
|---|---|---|
| A. サーバーセッションの Cookie だけ | 不採用 | 7 Worker は Bearer 前提ですでに書かれている（dual verify と噛み合わない）。サブドメイン間で Cookie を共有する設計変更が大きい |
| **B. アクセス JWT（Bearer）＋ refresh は HttpOnly Cookie** | **採用** | 既存 Worker の Bearer 検証をそのまま置き換えられる（JWKS 検証・ステートレス）。refresh は JS から読めない（XSS で盗まれない）。`SameSite=Lax` ＋ Origin 完全一致で CSRF を防ぐ |
| C. access も refresh も localStorage | 不採用 | XSS で refresh を盗まれる |

- アクセストークンは **JS のメモリ**に持ち、各 API へ `Authorization: Bearer` で送る。リフレッシュトークンは `auth.sk-hub.jp` の `__Host-` Cookie（`Path=/; HttpOnly; Secure; SameSite=Lax`）で、`POST /session/refresh`・`/session/logout` にだけ送られる。非ブラウザ（curl・将来のネイティブ）は本文 `refresh_token` を使える。

### 5.2 アクセストークン（ES256・15 分）
- アルゴリズム: **ES256**（ECDSA P-256 + SHA-256）で確定（2026-12-30）。WebCrypto 標準で Workers・Node の両方で動き、ライブラリ不要。`EdDSA` も Workers で使えるが JWKS 互換の広さを優先した。
- クレーム: §6 の表。ヘッダーは `{ alg:"ES256", typ:"JWT", kid }`。
- 有効期限: `AUTH_ACCESS_TTL`（既定 **900 秒 = 15 分**）。`exp` は必須、`iat` は +60 秒の猶予まで。`token_use: "access"` を必須にし、refresh 用トークンはアクセストークンとして拒否。
- 検証: `verifyAuthToken(env, token, { jwks? })`。`iss === https://auth.sk-hub.jp`、`aud === sk-hub`（文字列 or 配列）、`sub` は UID として妥当、`exp`/`iat`、署名。未知の `kid` は JWKS を 1 回だけ取り直す（鍵ローテーション直後）。
- ステートレス。失効は「最大 15 分待つ」＋ refresh 失効で担保する（即時失効が必要な API は将来 `/session/introspect`）。

### 5.3 リフレッシュトークン（D1・30 日スライディング・付け替え）
- `rt_` ＋ 32 バイト乱数（43 文字 base64url）。本文には返さず `Set-Cookie` のみ。
- D1 `auth_sessions` には **SHA-256 の 16 進 64 桁だけ**を保存（生のトークンは保存しない）。
- 更新（`/session/refresh`）のたびに新しい refresh token を発行し、同じ行の `refresh_hash` を上書き。**前のトークンは `401 invalid-refresh-token`**。`expires_at` は更新のたびに now＋30 日（`AUTH_REFRESH_TTL`）に伸びる。
- ログアウトは `revoked_at` を入れる（行は消さない）。失効済みは `401 session-revoked`。
- パスワード変更・アカウント削除・全端末ログアウトは `revokeSessionsByUid(env, uid, now)`（実装済み・次段階で使う）。

### 5.4 鍵管理・JWKS・ローテーション
- 署名鍵は Cloudflare Secrets の `AUTH_SIGNING_JWK`（EC P-256 の**秘密** JWK を JSON 文字列にしたもの。`kid` を付ける。無ければ RFC 7638 thumbprint の先頭 16 桁を `kid` に）。
- 生成と投入は Vault 経由・標準入力で行い、**値は画面・チャット・リポジトリ・レポートに出さない**（`wrangler secret put AUTH_SIGNING_JWK`）。`wrangler.jsonc` には公開してよい `vars` だけ（`AUTH_ISSUER`・`AUTH_AUDIENCE`・`FIREBASE_PROJECT`・TTL）。
- ローテーション: 新しい鍵を `AUTH_SIGNING_JWK` に、前の鍵の**公開** JWK を `AUTH_VERIFY_JWKS`（JSON 配列）に入れて deploy。旧トークンが切れる（最大 15 分）まで両方を JWKS に出す。他 Worker の JWKS キャッシュは最大 5 分。
- 他の Worker は `AUTH_JWKS_URL`（既定 `https://auth.sk-hub.jp/.well-known/jwks.json`）から公開鍵を取るだけ（秘密鍵は要らない）。

### 5.5 D1（`sk-hub-auth`）スキーマ（`_workers/auth/schema.sql`）
```sql
auth_sessions (
  sid TEXT PRIMARY KEY,          -- セッション ID（16B base64url。アクセストークンの sid）
  uid TEXT NOT NULL,             -- sk_uid（accounts/{uid} の UID。変えない）
  refresh_hash TEXT NOT NULL,    -- SHA-256(refresh token) 16進64桁（UNIQUE INDEX）
  provider TEXT NOT NULL,        -- login_provider
  email TEXT NOT NULL DEFAULT '', email_verified INTEGER NOT NULL DEFAULT 0,
  auth_time INTEGER NOT NULL, created_at INTEGER NOT NULL, last_refreshed_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL, revoked_at INTEGER
)
```
- 持たないもの: IP・User-Agent・ログイン履歴・生トークン。
- 将来のテーブル案（設計のみ・Step 3/6b 以降）: `auth_passkeys(...)`、`auth_email_tokens(token_hash, identity_uid, kind, expires_at, used_at)`、`hub_identities`（Step 3/6b の ETL）。（OAuth の `auth_identities` は 2026-12-30 に追加済み＝下）
- **追加済み（2026-12-30・案A lazy migration）**: `auth_credentials
  uid TEXT PRIMARY KEY          -- SK Hub ID の identity_uid（Firebase Auth のメール＋パスワードの UID。hub_identities/{identity_uid} のキー）
  email TEXT NOT NULL           -- 照合用の小文字（idx_auth_credentials_email）
  scheme TEXT NOT NULL          -- 'pbkdf2-sha256'
  iterations INTEGER NOT NULL   -- 100000（Cloudflare Workers の PBKDF2 反復上限）
  salt TEXT NOT NULL            -- base64url(16B)
  password_hash TEXT NOT NULL   -- base64url(32B)
  source TEXT NOT NULL          -- 'firebase_lazy'（Firebase 照合成功時に保存）
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL`
  - 平文パスワードは保存しない。照合は定数時間比較（`src/password.js`）。`salt` 16B・導出 32B 以外の行や反復回数が範囲外（10,000〜600,000）の行は通さない。
  - 形式は `_workers/artichoke-adapter` の `shadow_credentials` と同じ（PBKDF2-HMAC-SHA-256・100,000 回・16B salt・32B 導出）。
- **追加済み（2026-12-30・OAuth フロー）**: `auth_identities
  provider TEXT NOT NULL, subject TEXT NOT NULL, account_uid TEXT NOT NULL, email TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (provider, subject)`（+ `idx_auth_identities_account_uid`）
  - `subject` は Google: `sub`／GitHub: 数値 id の文字列／Microsoft: `oid`（無ければ `sub`）。`account_uid` は sk_uid（変えない）。メールは小文字で、ログインのたびに最新に更新する。
  - 対応表に無い人は自動でアカウントを作らない・メール一致で自動リンクしない（`403 not-linked`）。初期化は Step 0 の Firebase Auth エクスポートから。
- `wrangler.jsonc` の `database_id` は仮の値（support と同じ流儀）。置き換えるまで deploy は失敗する（＝誤 deploy 防止）。

---

## 6. claims の載せ方と互換（dual verify 用）

| 意味 | 旧: Firebase ID トークン | 新: アクセストークン | 備考 |
|---|---|---|---|
| 本人 | `sub`（uid） | `sub`（**同じ sk_uid**） | UID は変えない（§7） |
| ログイン手段 | `firebase.sign_in_provider` ＋ `skLogin` / `sso` / `hub_id` | **`login_provider`**（`google` / `github` / `microsoft` / `hub_id` / `line` / `kakao` / `passkey` / `sso`） | 新トークンの**正**。dual verify はこちらを見る |
| 発行元・宛先 | `iss=securetoken.google.com/<project>`・`aud=<project>` | `iss=https://auth.sk-hub.jp`・`aud=sk-hub` | |
| ログイン時刻 | `auth_time` | `auth_time` | 再認証（既存 `confirmIdentity` の 4 分判定）にそのまま使える |
| メール | `email`・`email_verified` | **`email`（小文字）・`email_verified`** | 名前は同じ |
| セッション | `sid` なし | `sid`・`token_use:"access"` | refresh 失効の単位 |
| `sso` | 引き継ぎの custom のとき true | 互換: **匿名以外の新トークンは常に true** | 旧 `isSso()` 相当の判定を通すため。dual verify の期間限定 |
| `hub_id` | broker 発行の custom で true | **SK Hub ID でログインしたとき true** | `account-page.js` / `id-page.js` の `claims.hub_id` と整合 |
| `google` | 引き継ぎで本物が Google＋確認済みのとき | **`login_provider==="google" && email_verified` のときだけ true** | 招待制（Google 限定）の意味を保つ（`_workers/sso` の `googleClaims` と同じ） |
| `skLogin` | `line` / `kakao` / `passkey` | 同じ（該当時だけ） | |
| `rp`・`service` | `/grant` で付与 | 将来 `POST /session/rp-grant` で付与 | |

- `buildAccessClaims()`（`src/claims.js`）がこの表どおりに作り、`classifyFirebaseClaims()` / `normalizeFirebasePrincipal()` が Firebase トークンを同じ形（`loginProvider`・`emailVerified`・`source:"firebase"`）にそろえる。
- クライアントの `getIdTokenResult().claims` 依存（`invite.js`・`study/cloud.js`・`account-page.js`・`id-page.js`）は Step 6 で `/session/me`（や今後の `/api/me`）に置き換える。それまでは互換クレームで意味が変わらない。
- Firestore ルールには新トークンは渡らない（Firestore は Firebase ID トークンのみ）。ルールの `sso` 依存は Step 13 以降の話。

---

## 7. UID を変えない設計（`hub_identities.accountUid` の引き継ぎ）

1. **新 Auth の `sub` は常に既存 `accounts/{uid}` の `uid`（sk_uid）**。`accounts/{uid}` のデータ・Study のクラス・Toolbox の暗号文・billing の参照はそのまま使える。
2. **SK Hub ID（メール＋パスワード）**: `_workers/hub-id` の解決規則をそのまま Auth Worker に取り込む。
   - ① `hub_identities/{identity_uid}.accountUid` → `accounts/{sk_uid}` が実在すればその sk_uid。
   - ② 無ければ `accounts/{identity_uid}` が実在（既存 SK Hub Account にパスワードを足した人）→ `sk_uid = identity_uid`。
   - ③ 未連携なら `/create-account` と同じく `sk_uid = identity_uid`（新規 SK Hub ID 単体は `identity_uid == sk_uid`）。
   - 同じメールの別アカウントがあるときは自動合流しない（既存 `link-needed` 方針）。
3. **Google / GitHub など Firebase の OAuth ユーザー**: Firebase の uid は Google の `sub` から計算できないので、対応表が要る。
   - D1 `auth_identities(provider, subject, account_uid, email, created_at)`（`PRIMARY KEY (provider, subject)`、`account_uid` に索引）。
   - 初期化: Step 0 で **Firebase Auth のエクスポート（`firebase auth:export --format=json`）も取る**（**SK 確定（2026-12-30）＝§12 Q7**: 対応表 `auth_identities` 用に含める・非公開の暗号化保存・投入後に削除）。`users[].localId`（＝sk_uid）、`providerUserInfo[].providerId` と `rawId`（Google の `sub`・GitHub の数値 id・LINE/Kakao の ID）、`email`、`emailVerified` から `auth_identities` を作る。
   - 自動補完: 移行中はクライアントが Firebase でログインして `/session/exchange` を通るので、そのとき Firebase ID トークンの `firebase.identities` の `rawId` を `auth_identities` に記録していく（実装は次段階。ただし TTL 付きの記録でよい）。
   - プライバシー: `email` は小文字のみ（照合用）。Firebase Auth エクスポートは個人情報を含むので扱い注意（SK 確定（2026-12-30）: 対応表 `auth_identities` 用に非公開の暗号化保存・投入後に削除).
4. **新規ユーザー**（SK Hub ID 単体など）: Auth Worker が `sk_uid` を採番（`identity_uid == sk_uid` の規則なら Firebase の UID も不要）。
5. **Firebase Auth を閉じる前の条件**: アクティブな全ユーザーが `auth_identities` または `hub_identities` に載っていること（未ログインで放置されたユーザーの扱いを先に決める＝未決）。

---

## 8. ログイン手段の扱い

### 8.1 Google OAuth（Workers の OAuth フロー）
**状態: 実装済み（2026-12-30）。OAuth クライアント「SK Hub Auth (Cloudflare)」（プロジェクト `y-filter-systems`）は作成済み・vault 保存済み。** 公開 Client ID は `wrangler.jsonc` の vars `GOOGLE_OAUTH_CLIENT_ID`（`70230546608-qe49uanl320806h2a237sh0i4mgqf3ah.apps.googleusercontent.com`）、secret は Cloudflare Secret `GOOGLE_OAUTH_CLIENT_SECRET`（値は vault 保存済み、リポジトリ・ログ・レポートに出さない）。
- `GET /auth/google/start` → 302 で `https://accounts.google.com/o/oauth2/v2/auth`（`client_id`・`redirect_uri=https://auth.sk-hub.jp/auth/google/callback`・`response_type=code`・`scope=openid email profile`・`state`・`nonce`・`code_challenge`（S256）・`prompt=select_account`）。state・nonce・PKCE verifier は HMAC 署名 Cookie `__Host-sk_auth_oauth`（10 分）に入れる。
- `GET /auth/google/callback`: state 検証（定数時間比較・Cookie 即削除）→ `https://oauth2.googleapis.com/token` でコード交換（`client_secret` は Secret `GOOGLE_OAUTH_CLIENT_SECRET`、`code_verifier` 付き）→ `id_token` を Google の JWKS（`https://www.googleapis.com/oauth2/v3/certs`）で検証（`iss=accounts.google.com`/`https://accounts.google.com`、`aud=client_id`、`exp`、`nonce`、`email_verified === true`。false なら `403 email-not-verified`）→ ① `auth_identities('google', sub)` ② 無ければ `403 not-linked`（`reason: "unlinked"`。自動リンクしない）→ セッション発行 → `return_to`（許可オリジンだけ。既定 `https://account.sk-hub.jp/`）へ 302（refresh Cookie だけ付け、URL にトークンを載せない）。
- クライアント ID の作成・リダイレクト URI 登録は済み（§12.1 Q5）。

### 8.2 GitHub OAuth
**状態: 実装済み（2026-12-30）。GitHub OAuth App「SK Hub Auth (Cloudflare)」（App ID 4159737）は作成済み・vault 保存済み。** 公開 Client ID は vars `GITHUB_OAUTH_CLIENT_ID`（`Ov23liURWnlmmeeuzjfq`）、secret は Cloudflare Secret `GITHUB_OAUTH_CLIENT_SECRET`（値は vault 保存済み）。
- `GET /auth/github/start` → `https://github.com/login/oauth/authorize`（`client_id`・`redirect_uri=https://auth.sk-hub.jp/auth/github/callback`・`scope=read:user user:email`・`state`・`code_challenge`（S256））。GitHub は 2025-07-14 から OAuth App も PKCE 対応なので、共通の PKCE(S256) を使う（nonce は OIDC ではないので使わない）。
- callback: コード交換（Secret `GITHUB_OAUTH_CLIENT_SECRET`・`code_verifier` 付き。`Accept: application/json`）→ `GET https://api.github.com/user`（数値 `id` = subject、`User-Agent: sk-hub-auth`）＋ `GET https://api.github.com/user/emails` で `primary && verified` のメール（無ければ `403 email-not-verified`）→ `auth_identities('github', <id>)` が無ければ `403 not-linked` → セッション発行（`login_provider: "github"`、`google` クレームは付けない）→ `return_to` へ 302。アクセストークンはセッションに保存しない（ログイン時だけ使う）。

### 8.3 SK Hub ID（メール＋パスワード）
**移行方式は 2026-12-30 に案A（lazy migration）で確定。`POST /auth/password/login` として実装済み（§4.1・§5.5）。**
- 現状: Firebase Auth の Email/Password。条件は `identity-core.js`（8〜128 文字・メールと同一不可）、メール確認必須、Email Enumeration Protection 有効。
- **パスワードハッシュの移行可否**: Firebase Auth のパスワードは Firebase が保管しており、SK は持っていない。エクスポート（`firebase auth:export`）には `passwordHash` と `salt` が含まれ、Firebase の既定は **scrypt（N=2^14, r=8, p=1, keyLen=64、salt 16 バイト、Firebase 独自形式）**、ほかに標準 scrypt パラメータ指定や旧 HMAC-SHA256 も混在し得る（エクスポートで内訳を確認）。
  - **Cloudflare Workers の WebCrypto は PBKDF2 のみで scrypt を持たない**（scrypt を使うには JS/WASM 実装のバンドルと CPU 時間の実測が必要）。
- **案 A（**確定・2026-12-30**）: 段階移行（lazy migration）**
  1. 当面は `/auth/password/login` が Firebase Auth の `accounts:signInWithPassword` で照合（`_workers/artichoke-adapter/src/firebase.js` と同じ方式。返った ID トークンを `verifyFirebaseToken` で確かめ、`password` プロバイダ・`email_verified`・`localId` 一致を見る）。
  2. 成功したら新しいハッシュを D1 `auth_credentials` に保存（**PBKDF2-HMAC-SHA-256・100,000 回・16 バイト salt・32 バイト導出**。既存 `artichoke-adapter` の `shadow_credentials` と同じ形式。`source: "firebase_lazy"`）。
  3. 次回からは D1 で照合（定数時間比較）し、D1 に無い人だけ Firebase に問い合わせる。D1 にあるメールは間違っていても Firebase に問い合わせない。
  4. scrypt の実装が要らない。Firebase Auth を閉じる前に「D1 に載っていない人」のバックフィル（エクスポートのハッシュをそのまま保存し、初回ログイン時に PBKDF2 へ再ハッシュ）を行う。
  5. ログイン時の sk_uid 解決は `_workers/hub-id` の `/exchange` と同じ規則（`src/identity.js` の `resolveSkUid`）。① `hub_identities/{identity_uid}.accountUid` → `accounts/{accountUid}` が実在。② 無ければ `accounts/{identity_uid}` が実在（既存 SK Hub Account にパスワードを足した人）。③ どちらも無ければ `403 not-linked`（`reason`: `unlinked`｜`create-account`｜`relink`）。`status: disabled` は `403 disabled`。移行中はこの解決のため `src/firestore.js` がサービスアカウント（`SA_EMAIL`・`SA_PRIVATE_KEY`）で Firestore を**読むだけ**（書かない）。Step 6b で D1 に移ったら不要。
- **案 B: 一括移行**
  - エクスポートの `passwordHash`・`salt` をそのまま `auth_credentials` に取り込み、同じ方式で照合して成功時に PBKDF2 へ再ハッシュ。scrypt の JS/WASM 実装と Workers の CPU 時間（有料 30 秒/リクエスト、無料 10ms）の実測が必要。
- **保存形式**（案 A で確定・実装済み）: `auth_credentials(uid = identity_uid PK, email 小文字, scheme 'pbkdf2-sha256', iterations 100000, salt b64url(16B), password_hash b64url(32B), source 'firebase_lazy', created_at, updated_at)`。比較は定数時間。反復回数が範囲外（10,000〜600,000）の行・salt 16B/導出 32B 以外の行は通さない。将来のパスワード変更時は再ハッシュ＋`revokeSessionsByUid`。
- **メール確認・パスワード再設定・メール変更・再認証**: Firebase の `sendEmailVerification` / `sendPasswordResetEmail` / `verifyBeforeUpdateEmail` の代替を Auth Worker に置く。送信は既存の Resend（`RESEND_API_KEY`・`noreply@sk-hub.jp`。管理画面の招待メールと同じ）。トークンは一回限り・短命（確認 24 時間・再設定 1 時間）、SHA-256 ハッシュだけを D1 `auth_email_tokens` に保存。再認証は `auth_time`（ログインから 4 分以内。既存 `confirmIdentity` と同じ）で代替。
- ログイン試行の保護: Firebase Auth のブルートフォース保護が無くなるので、メール（ハッシュ）単位・IP 単位の失敗回数制限と遅延を入れる。**いまは** IP 30 回/分（routing）＋ メール単位の `RATE_LIMIT`（キー `pw:<SHA-256(email)>`）。失敗回数の段階的遅延＋ロックアウトは未決（§12.3）。

### 8.4 LINE / Kakao / LIFF（既存 `api.sk-hub.jp` のカスタムトークン連携）
- 当面: `sk-api`（別リポジトリ）が本人確認と Firebase カスタムトークン発行（`skLogin: line|kakao`）を続ける。**触らない**。
- 移行時: 最後のカスタムトークン発行だけを置き換える。`sk-api` → Auth Worker の**サーバー間グラント** `POST /session/external`:
  - `Authorization: Bearer <sk-api が署名した短命 JWT>`（`iss=sk-api`・`aud=https://auth.sk-hub.jp`・`provider`・`uid`（sk_uid）・`subject`・`email`・`email_verified`・`auth_time`・`exp=60s`。署名鍵は既存の SA 秘密鍵か新しい共有秘密を Secret に）。
  - CORS なし・Origin なし・IP 制限は署名検証で担保。成功で通常のセッション（access＋refresh）を返す。
- LIFF: 既存の 1 回コード方式（`/auth/liff` → `signInWithCustomToken`）を維持し、受け取り側を新セッションに。
- 対応表: `auth_identities('line', <LINE のユーザー ID>) = account_uid`（sk-api が持つ account_uid をそのまま subject として使う）。

### 8.5 パスキー（WebAuthn）
- 当面: `sk-api` の `/passkey/register|login/*`（公開鍵のみ保存、rpID `sk-hub.jp` 固定）を継続。
- 移行時: D1 `auth_passkeys(credential_id PK, account_uid, public_key, sign_count, transports, aaguid, created_at, last_used_at)` に移し、認証アサーション（Challenge・Origin・rpIdHash・UP・signCount）の検証を Auth Worker に置く。**rpID `sk-hub.jp` は変えないので、登録済みのパスキーはそのまま使える**。user handle は account_uid。
- ライブラリは既存と同じく `navigator.credentials` と WebCrypto で実装可能（設計のみ）。

### 8.6 匿名認証（Windows ログオン・lyrics）
**置き換え時期は SK 確定（2026-12-30・§12 Q7）: 本体移行の後に回す。**
- 用途: (a) `_windows-logon` の端末トークン（`identitytoolkit accounts:signUp` → `securetoken refresh`）、(b) `lyrics` のカラオケ部屋（`signInAnonymously`）。
- **ユーザーセッションと混ぜない**。将来 `POST /session/device`（`login_provider:"anonymous"`・`scope:"device"|"karaoke"`・短命・userId なし）を作り、`verifyAnyToken` は既定で匿名を拒否するまま、匿名を許す API だけ `{ allowAnonymous: true }` を渡す。
- Windows は C++ クライアントの配布バイナリ更新が必要なので最後（Step 9/13）。`lyrics` の `karaokeRooms` は本番ルールに存在しない（R-02）→ 生きているか確認してから決める。

### 8.7 Microsoft（Entra ID v2.0・OIDC）
**状態: 枠は実装済み（2026-12-30）・Azure（Entra ID）のアプリ登録待ち。** vars `MICROSOFT_OAUTH_CLIENT_ID` が空のあいだは `/auth/microsoft/start`・`/callback` とも `503 not-configured`（外部へは問い合わせない）。`MICROSOFT_OAUTH_TENANT`（vars、既定 `common`＝個人＋学校/仕事アカウント。`consumers`・`organizations`・テナント ID に変更可）、secret は `MICROSOFT_OAUTH_CLIENT_SECRET`。
- `GET /auth/microsoft/start` → `https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize`（`scope=openid email profile`・`state`・`nonce`・PKCE S256・`response_mode=query`・`prompt=select_account`）。
- callback: トークン交換 → `id_token` を `https://login.microsoftonline.com/{tenant}/discovery/v2.0/keys` の JWKS で検証（`aud`・`exp`・`nonce`、`iss === https://login.microsoftonline.com/{tid}/v2.0`、テナント GUID 固定時は `tid` 一致、`consumers` は MSA テナント `9188040d-6c67-4c5b-b112-36a304b66dad` のみ）。
- subject は `oid`（無ければ `sub`）。メールは `email` → `preferred_username`（メール形式のとき）。Entra は `email_verified` を出さないため、`xms_edov === true`（メールドメインの所有者確認済み）だけを確認済みとし、無ければ `403 email-not-verified` → `auth_identities('microsoft', oid)` で sk_uid 引き継ぎ（無ければ `403 not-linked`）→ セッション発行（`login_provider: "microsoft"`）。
- 有効化に必要な SK の操作（1 回）: Azure Portal → Microsoft Entra ID → アプリの登録 → 新規登録（この組織ディレクトリ内＋個人の Microsoft アカウント）→ 認証 → リダイレクト URI（Web）に `https://auth.sk-hub.jp/auth/microsoft/callback` → トークン構成 → ID トークンに任意クレーム `email`・`xms_edov` を追加 → アプリケーション（クライアント）ID を `wrangler.jsonc` の vars `MICROSOFT_OAUTH_CLIENT_ID` に、クライアントシークレットを Vault → `wrangler secret put MICROSOFT_OAUTH_CLIENT_SECRET`。

### 8.8 SSO 引き継ぎ（`sso.sk-hub.jp`）・`hub-id` ブローカーの行く末
- 新 Auth のセッションが全サービスで共通になるので、`account.sk-hub.jp` → 各サブドメインへのカスタムトークン交換（`/exchange`）は不要になっていく。
- Step 2 までは両方動かす（dual verify が Firebase のカスタムトークンも受け続ける）。クライアント切替（Step 6）のあと:
  - `/exchange` 相当 → 同じ `aud` のアクセストークンをそのまま使う（`Origin` は同じ許可リスト）。
  - `/grant` 相当 → `POST /session/rp-grant`（`rp`・`service` クレーム付き短命アクセストークン）。
  - `hub-id` の `/exchange`・`/create-account` → `/auth/password/login`（実装済み）・`/auth/hub-id/sign-up` に吸収。
- Worker の廃止は最後（Step 13）。

---

## 9. 既存 7 Worker の dual verify（Step 2）

### 9.1 共通ヘルパ `_workers/auth/src/verify.js`
```js
import { verifyAnyToken, bearer } from "../../auth/src/verify.js";

const principal = await verifyAnyToken(env, bearer(request));
if (!principal) return json(401, { error: "invalid-token" });
// principal = { source: "auth" | "firebase", uid, email, emailVerified,
//               loginProvider, provider, authTime, expiresAt, sid?, claims }
```
- 振り分けはヘッダーの `alg` で行う: `ES256` → 新 Auth（`AUTH_JWKS_URL` の公開鍵・キャッシュ 5 分・未知の `kid` は 1 回だけ取り直す）、`RS256` → Firebase（`FIREBASE_PROJECT` の JWKS。任意で `FIREBASE_JWKS_URL`）。
- どちらも `iss`・`aud`・`exp`・`iat`・`sub` を検証。失敗は `null`。
- 匿名・unknown・旧 0F8 は既定で `null`（`{ allowAnonymous: true }` のときだけ返す）。
- env に足すもの: 新 Auth を確かめるなら何も不要（`AUTH_JWKS_URL` は既定値）。Firebase 併用中は今までの `FIREBASE_PROJECT`（`FIREBASE_JWKS_URL` はテスト用）。
- **Firebase を閉じたら `verifyFirebaseToken` を消す**（dual verify は一時的なもの）。

### 9.2 7 Worker の置き換えポイント
| Worker | 置き換え | 注意 |
|---|---|---|
| `sso/src/worker.js` | `lookup()`（L89–100）→ `verifyAnyToken` | `accounts/{uid}` の SA 読みはそのまま。`/exchange`・`/grant` の応答（カスタムトークン）はクライアント切替まで維持 |
| `hub-id/src/worker.js` | `verifyIdToken()`（L136–190）→ `verifyAnyToken`。SK Hub ID のトークン判定は `principal.loginProvider === "hub_id" && principal.emailVerified` | `/exchange`・`/create-account`・`/link`・`/unlink` の Bearer。新 Auth セッション（`source:"auth"`・`hub_id`）からも通るように。`/unlink` の `lookupUser`（Firebase）は当面残す |
| `billing/src/worker.js` | `lookup()`（L277–288）→ `verifyAnyToken` | 管理者判定は SA で `config/developers` を読むので変更小 |
| `support/src/auth.js` | `verifyIdToken()`（L63–120）→ `verifyAnyToken` | `checkDeveloper()` は**本人のトークン**で Firestore を読む方式。`principal.source === "auth"` では読めないので、Step 5 の config API（例 `GET /api/config/developers`）に分岐。それまでの間は `source === "auth"` を 403 にする |
| `admin/src/invite-mail.js` | `readDoc(config/developers, token)`（L138）ほか | 同上。Firestore をユーザートークンで読む箇所は `source === "firebase"` のときだけ現行処理、`auth` は Step 5 の API 待ち |
| `artichoke-adapter/src/firebase.js` | `lookupIdToken()`（L146–172）・`jwtPayload()` → `verifyAnyToken` | `signInWithPassword`（SK Hub ID 照合）は当面 Firebase のまま（§8.3 案 A）。Bearer を受ける API は principal で |
| `pickle-bridge/src/worker.js` | `verifyIdToken()`（L145–230）→ `verifyAnyToken` | 「Google 限定・メール確認済み・許可メール」は `principal.loginProvider === "google" && principal.emailVerified && allowedEmails.includes(principal.email)` に。`claims.sso` は見ない |

### 9.3 判定の書き換え方針
- `sign_in_provider`・`claims.sso`・`claims.google` を見ていた条件は、`principal.loginProvider`（`"google"` など）と `principal.emailVerified` に置き換える（新トークンでも旧トークンでも同じ意味になる）。
- ユーザートークンで Firestore を読む箇所（developers・invites）は、`source === "firebase"` のときだけ現行処理を通す。新トークンしか来ないクライアントに切り替わるのは Step 5（config API）より後なので、それで足りる。
- 各 Worker の変更は独立して deploy・ロールバックできる（dual verify は Firebase のトークンも受け続ける）。

---

## 10. セキュリティ

- **鍵・秘密値**: `AUTH_SIGNING_JWK`、将来の OAuth の `client_secret`・`RESEND_API_KEY` などは **Cloudflare Secrets**。生成・登録は Vault の名前付きシークレットから標準入力へ流し、値は画面・ログ・チャット・リポジトリ・レポートに出さない。`wrangler.jsonc` には公開してよい `vars` だけ。
- **トークン**: access 15 分・Bearer（メモリ）。refresh は `__Host-` の HttpOnly/Secure/SameSite=Lax Cookie。D1 には SHA-256 のみ。更新のたびに付け替え。
- **CSRF**: Cookie を使う POST（`/session/refresh`・`/session/logout`）は、`SameSite=Lax`（クロスサイト POST に Cookie が付かない）＋ブラウザは POST に必ず付ける `Origin` を完全一致で確認＋JSON だけ受け付け。
- **CORS**: 完全一致の 5 オリジン。ワイルドカードなし。`Allow-Credentials` は許可オリジンにだけ。JWKS のみ `*`。
- **レート制限**: Workers ratelimits の `RATE_LIMIT`（namespace 2008・30 回/分/IP）を POST に。`/auth/password/login` はさらにメール単位（キー `pw:<SHA-256(email)>`）でも同じバインディングを呼ぶ。失敗回数の段階的遅延＋ロックアウト（Firebase の保護の代替）は未決（§12.3）。
- **ログ**: エラー種別だけ（トークン・鍵・メール・パスワードは出さない）。`console.error("auth-failed", <message 先頭 80 文字>)`。
- **OAuth**: `state`・`nonce`・PKCE(S256)、リダイレクト URI は完全一致、`next`/`returnTo` は許可オリジンの完全一致（既存 `safeNext` と同じ）。
- **OAuth の実装（2026-12-30）**: state・nonce・PKCE verifier・return_to は HMAC-SHA-256（鍵は `AUTH_SIGNING_JWK` の秘密値 `d` から導出）で署名した `__Host-sk_auth_oauth` Cookie（10 分・HttpOnly・Secure・SameSite=Lax）に保存し、callback で state を定数時間比較（`constantTimeEqualString`）して成否にかかわらず即削除（`Max-Age=0`）。成功時は `return_to`（許可オリジンだけ）へ 302 し、URL にトークンを載せない（refresh Cookie だけ）。client_secret・認可コード・id_token・プロバイダのアクセストークンはログにもレスポンスにも出さず、D1 にも保存しない。
- **即時失効**: access はステートレスなので最大 15 分。パスワード変更・アカウント削除は `revokeSessionsByUid` ＋ 将来 `/session/introspect`。refresh の再利用検知（前のハッシュを一定時間覚えて再利用ならセッション失効）は次段階。
- **プライバシー**: D1 に置くのは uid・email（小文字）・login_provider・時刻・refresh ハッシュ、と SK Hub ID のパスワードハッシュ（PBKDF2。平文は置かない）だけ。IP・User-Agent・ログイン履歴は持たない（Firebase Auth の「ログイン日時」代替が必要なら別途設計＝R-13）。
- **CSP（Step 6）**: クライアントが auth.sk-hub.jp を呼ぶときは `connect-src https://auth.sk-hub.jp` を `account/index.html`・`login/index.html`・`account/id/*`・`admin/ops/index.html` に追加（R-10 の CSP ハッシュにも注意）。

---

## 11. 移行手順とロールバック

| 段階 | やること | ロールバック |
|---|---|---|
| **2-0（本 PR）** | 設計＋`_workers/auth/` の土台＋SK Hub ID 案A（lazy migration）＋招待制 Google 限定判定＋テスト。deploy なし | なし（既存に影響ゼロ） |
| **2-1 インフラ準備** | 署名鍵を作り `wrangler secret put AUTH_SIGNING_JWK`、サービスアカウントの秘密鍵を `wrangler secret put SA_PRIVATE_KEY`。`wrangler d1 create sk-hub-auth` → `schema.sql` 適用 → `wrangler.jsonc` の仮 `database_id` 差し替え。`wrangler deploy`。`curl /`・`/.well-known/jwks.json` 確認 | Worker を消す／ルートを外すだけ。Firebase・Firestore は不変 |
| **2-2 Step 2（dual verify）** | 7 Worker に `verifyAnyToken` を 1 本ずつ入れて deploy。Firebase の既存トークンで今までどおり動くことを確認 | 各 Worker を 1 つ前のデプロイに戻す |
| **2-3 クライアント切替（Step 6 と同時）** | ログイン後に `/session/exchange`（まず Firebase ログイン → 新セッション）を併用。Firebase Auth のエクスポートで `auth_identities` を初期化。OAuth・SK Hub ID の直接ログインを実装し、クライアントの Firestore 呼び出しを新 API へ | クライアントのフラグで Firebase のログインに戻す（dual verify が Firebase を受け続ける） |
| **2-4 Firebase Auth 停止（Step 13・並行稼働 数日〜1 週間後）** | 全アクティブユーザーが `auth_identities` / `hub_identities` に載っている・パスワードが D1 に移っている・`sk-api` のグラント切替済み・7 Worker の Firebase 検証を削除、を確認してから | 停止まではいつでも Firebase に戻せる。データは消さない |

検証ポイント（各段階）: `/` と `/.well-known/jwks.json`、`/session/exchange` → `/session/me` → `/session/refresh` → `/session/logout` の一巡、7 Worker で Firebase トークンと新トークンの両方が通ること、CORS の許可外 Origin が 403、レート制限、Cookie 属性（HttpOnly・Secure・SameSite=Lax・`__Host-`）。

---

## 12. 決定事項（2026-12-30 SK 決定）

### 12.1 確定（2026-12-30 SK 決定）
| Q | 論点 | 決定 | 設計への反映 |
|---|---|---|---|
| Q1 | ドメイン・Worker 名 | **`auth.sk-hub.jp` / Worker 名 `sk-hub-auth`** で確定 | §3・`wrangler.jsonc`・§4.3 CORS |
| Q2 | トークンの持ち方 | **15 分の Bearer アクセストークン ＋ HttpOnly `__Host-` Cookie のリフレッシュトークン（30 日・更新のたびに付け替え）** で確定 | §5.1・§5.3 |
| Q3 | 署名アルゴリズム・アクセストークンの寿命 | **ES256（ECDSA P-256 + SHA-256）・アクセス寿命 15 分** で確定 | §5.2（`AUTH_ACCESS_TTL=900`） |
| Q4 | SK Hub ID のパスワード移行 | **案A（lazy migration）** で確定。当面 Firebase `accounts:signInWithPassword` で照合 → 成功時に **PBKDF2-HMAC-SHA-256・100,000 回・16B salt・32B 導出**で D1 `auth_credentials` に保存（`source: "firebase_lazy"`）→ 次回から D1 で照合 | §8.3・§5.5・`POST /auth/password/login` として実装済み（§4.1） |
| Q6 | 招待制プロダクト（SK Study・Office・Y-FILTER.） | **当面 Google 限定** で確定（互換クレーム `google` も同じ意味） | `src/claims.js` の `isGoogleLogin(principal)`（`login_provider === "google" && email_verified === true`。SK Hub ID・他プロバイダは弾く）＋単体テスト |
| Q5 | Google / GitHub / Microsoft の OAuth クライアント | **Google/GitHub 作成済み・vault 保存済み、Microsoft 枠実装済み（Azure アプリ登録待ち）** に確定（2026-12-30）。Google・GitHub の公開 Client ID は `wrangler.jsonc` の vars、secret は Cloudflare Secret 名 `GOOGLE_OAUTH_CLIENT_SECRET`・`GITHUB_OAUTH_CLIENT_SECRET`（実体は vault 保存済み）。Microsoft は `MICROSOFT_OAUTH_TENANT=common`・`MICROSOFT_OAUTH_CLIENT_ID` 空のあいだ `503 not-configured` | §8.1・§8.2・§8.7・`_workers/auth/src/oauth.js`・`wrangler.jsonc`・`schema.sql`（`auth_identities`） |
| Q7 | Step 0 エクスポートの Firebase Auth ユーザー情報と、匿名認証（Windows ログオン・lyrics）の置き換え時期 | **確定（2026-12-30）**。① Step 0 エクスポートに **Firebase Auth ユーザー情報（`firebase auth:export --format=json`）を含める**（対応表 `auth_identities` 用・非公開の暗号化保存・投入後に削除）。② **匿名認証（Windows ログオン・lyrics）の置き換えは本体移行の後に回す**（`POST /session/device` は本体移行後に着手） | §7.3・§8.6・§13.3・`schema.sql`（`auth_identities`） |

### 12.2 確認待ち（未決。SK の回答待ち）
なし（Q7 も 2026-12-30 に確定＝§12.1）。

### 12.3 そのほかの未決（次段階で詰める）
- **D1（2026-12-30 実施済み）**: `sk-hub-auth` を `wrangler d1 create sk-hub-auth` で作成（database_id `143f74d2-b8e7-4314-a713-c666cb3cdfe7`・region WNAM・sk-hub.jp と同じメインアカウント）し、`schema.sql`（`auth_sessions`・`auth_credentials`・`auth_identities`）をリモート適用、`wrangler.jsonc` の仮 `database_id` を差し替えた。refresh 再利用検知と `/session/introspect` を 2-1 に入れるか、後半（2-3 以降）でよいかは未決。
- **本番 deploy 前に必要な実設定（2026-12-30 投入済み）**: `AUTH_SIGNING_JWK`（secret・ES256 秘密 JWK。vault にも保存）・`SA_PRIVATE_KEY`（secret・`_workers/sso`/`hub-id` と同じサービスアカウントの秘密鍵。`FIREBASE_SERVICE_ACCOUNT_JSON` の `private_key` から投入）・`GOOGLE_OAUTH_CLIENT_SECRET`・`GITHUB_OAUTH_CLIENT_SECRET`（secret・vault 保存済み）を Cloudflare Secret に投入済み。D1 `sk-hub-auth` 作成と `schema.sql`（`auth_sessions`・`auth_credentials`・`auth_identities`）適用・`database_id` 差し替え・初回 deploy・疎通確認まで実施（Microsoft の `MICROSOFT_OAUTH_CLIENT_SECRET` は Azure アプリ登録後）。`FIREBASE_API_KEY`・`SA_EMAIL`・`FIREBASE_PROJECT`・`GOOGLE_OAUTH_CLIENT_ID`・`GITHUB_OAUTH_CLIENT_ID`・`MICROSOFT_OAUTH_CLIENT_ID`（空）・`MICROSOFT_OAUTH_TENANT`（`common`）は `wrangler.jsonc` の `vars` に追加済み（公開してよい値）。OAuth ユーザーをログインさせるには、Step 0 の Firebase Auth エクスポートから `auth_identities` を作っておく（未登録の人は `403 not-linked`）。
- **メール送信**: Resend の差出人・ドメイン（既存の招待メールと同じ `noreply@sk-hub.jp` でよいか）と、確認・再設定メールの文面。
- **規約・プライバシーポリシーの保存先の文言**（R-15）: いつ更新するか（Step 13 でまとめて、か）。
- **ログイン失敗の保護**: メール（ハッシュ）単位の失敗回数制限・段階的遅延・ロックアウト（Firebase Auth のブルートフォース保護の代替）。いまは IP 30 回/分 ＋ メール単位の `RATE_LIMIT` のみ。

---

## 13. 今回作ったもの

### 13.1 ファイル
| パス | 中身 |
|---|---|
| `work/sk-hub-auth-phase2/DESIGN.md` | この設計書 |
| `_workers/auth/src/jwt.js` | ES256 の署名・検証、JWKS、`AUTH_SIGNING_JWK`・`AUTH_VERIFY_JWKS`・kid（thumbprint） |
| `_workers/auth/src/claims.js` | `classifyFirebaseClaims`・`normalizeFirebasePrincipal`・`buildAccessClaims`・`normalizeAuthPrincipal`・`publicPrincipal`・**`isGoogleLogin`（招待制プロダクトは Google 限定の判定）**・TTL/iss/aud の既定値 |
| `_workers/auth/src/verify.js` | **dual verify の共通ヘルパ**: `verifyAuthToken`（ES256）・`verifyFirebaseToken`（RS256）・`verifyAnyToken`・`bearer`・`peekHeader` |
| `_workers/auth/src/sessions.js` | D1 `auth_sessions` の読み書き、refresh トークンの生成・SHA-256・付け替え・失効（`revokeSessionsByUid` 含む） |
| `_workers/auth/src/password.js` | SK Hub ID のパスワードハッシュ（PBKDF2-HMAC-SHA-256・100,000 回・16B salt・32B 導出、定数時間比較） |
| `_workers/auth/src/credentials.js` | D1 `auth_credentials` の読み書き（uid = identity_uid、email 小文字で照合、`source: firebase_lazy`） |
| `_workers/auth/src/identity.js` | SK Hub ID（identity_uid）→ SK Hub Account（sk_uid）の解決（`_workers/hub-id` の `/exchange` と同じ規則。純粋関数 `resolveSkUid`） |
| `_workers/auth/src/firestore.js` | 移行中だけ使う Firestore の読み取り（`hub_identities/{uid}`・`accounts/{uid}` の実在確認。サービスアカウントで読むだけ・書かない） |
| `_workers/auth/src/firebase-auth.js` | SK Hub ID の Firebase 照合（`accounts:signInWithPassword` → 返った ID トークンを `verifyFirebaseToken` で確認） |
| `_workers/auth/src/oauth.js` | **OAuth 2.0（Google / GitHub / Microsoft）**: state・nonce・PKCE（S256）、HMAC 署名 Cookie `__Host-sk_auth_oauth`（10 分）、認可 URL、トークン交換、id_token（RS256・JWKS）検証、プロフィール検証（Google `email_verified` / GitHub primary & verified / Microsoft `oid`・`xms_edov`）、`return_to` 検証、定数時間比較 |
| `_workers/auth/src/identities.js` | D1 `auth_identities` の読み取り（`(provider, subject)` → `account_uid`）・メール更新 |
| `_workers/auth/src/worker.js` | Worker 本体（`/`・`/health`・`/.well-known/jwks.json`・`/session/exchange`・`/session/refresh`・`/session/logout`・`/session/me`・**`POST /auth/password/login`**・**`GET /auth/:provider/start`・`GET /auth/:provider/callback`**、CORS・Origin 検証・レート制限・セキュリティヘッダー） |
| `_workers/auth/wrangler.jsonc` | `sk-hub-auth`・`auth.sk-hub.jp`・D1（仮 ID）・vars（`FIREBASE_API_KEY`・`SA_EMAIL`・`GOOGLE_OAUTH_CLIENT_ID`・`GITHUB_OAUTH_CLIENT_ID`・`MICROSOFT_OAUTH_CLIENT_ID`（空）・`MICROSOFT_OAUTH_TENANT`（`common`））・ratelimits(2008)・シークレットのコメント（`AUTH_SIGNING_JWK`・`SA_PRIVATE_KEY`・OAuth の client secret 3 つ） |
| `_workers/auth/schema.sql` | `auth_sessions`（+ 索引）・**`auth_credentials`（+ email 索引）**・**`auth_identities`（PRIMARY KEY (provider, subject) / + account_uid 索引）** |
| `_workers/auth/README.md` | API・設定・deploy 手順・鍵ローテーション・dual verify の使い方・SK Hub ID 案A の説明 |
| `_workers/auth/test.mjs` | 単体テスト（外部通信なし） |
| `_workers/security-headers.test.mjs` | auth Worker の health・OPTIONS のセキュリティヘッダーを 1 ブロック追加（既存 Worker の挙動は不変） |

### 13.2 テスト結果
- `node _workers/auth/test.mjs` → `auth claims: all tests passed` / `auth worker: all tests passed`
  - 内容: クレーム判定・組み立て、**`isGoogleLogin`（Google＋メール確認済みだけ true。SK Hub ID・GitHub・LINE・Kakao・パスキー・SSO・匿名・unknown・未確認 Google は false）**、**パスワードの PBKDF2（Node の `pbkdf2Sync` と同じ値・salt 16B／導出 32B・壊れた行・切り詰め・方式違い・反復回数範囲外を拒否・定数時間比較）**、**`resolveSkUid`（①対応表→実在、②accounts/{identity_uid}、③未連携。relink・create-account・disabled）**、ES256 の署名/検証（改ざん・別鍵・期限切れ・iss/aud 違い・refresh 用・alg none）、Firebase RS256 の検証、dual verify（新/旧/匿名/0F8）、health・JWKS（`d` を出さない）・CORS/Origin・`/session/exchange`（Google・SK Hub ID・匿名/0F8 拒否・D1 には SHA-256 だけ）・`/session/me`・`/session/refresh`（付け替えで旧トークン 401）・`/session/logout`（失効後 `session-revoked`・Cookie 消去・Bearer でも可）・**`/auth/password/login`（初回 Firebase 照合→D1 保存→新セッション、2 回目は D1 だけで照合し Firebase を呼ばない、間違ったパスワードでも D1 に居れば Firebase に問い合わせない、対応表の sk_uid を引き継ぐ、未連携 403 not-linked（unlinked/relink/create-account）、disabled、メール未確認、誤り 401、500→502 upstream、USER_DISABLED、`FIREBASE_API_KEY` なしで D1 のみ継続／D1 に無ければ 503、設定不足 503、入力不備 400、Origin 403、メール単位の 429、パスワード・メールがログとレスポンスに出ない）**・レート制限 429・鍵/D1 未設定 503。
- 既存テスト（Node 22.24 で実行）: `security-headers`・`hub-id`・`sso`・`billing`（39 tests）・`support`（182 checks）・`pickle-bridge`（386 checks）・`artichoke-adapter`（63 passed）・`status`（ALL PASS）すべて通過。
  - 注: この環境の Node 22.12 では `support`・`pickle-bridge`・`artichoke-adapter` のテストが `node:sqlite` が無くて動かない（既存の環境差。Node 22.24 では通る）。
- **OAuth（2026-12-30 追加）**: `node _workers/auth/test.mjs` 全通過。Google / GitHub / Microsoft の start（認可 URL のパラメータ・state/nonce/PKCE S256・署名 Cookie `__Host-sk_auth_oauth`（HttpOnly/Secure/SameSite=Lax/Max-Age=600）・client_secret が URL に出ない・不正 `return_to` の 400 拒否・設定不足の 503 not-configured）／callback（正常系で PKCE verifier と challenge の一致・`auth_identities` の account_uid 引き継ぎ・メール更新・refresh で access token・google/github/microsoft のクレーム・`google` クレームは Google だけ・return_to への 302・Cookie 即削除）／state 不一致（同じ長さ）・Cookie なし・改ざん・期限切れ・別プロバイダの Cookie → 400 invalid-state でセッションを作らない／nonce 違い → 400 invalid-nonce／Google `email_verified=false`・GitHub primary & verified なし・Microsoft `xms_edov` なし → 403 email-not-verified／aud・iss・署名（別鍵）・期限切れの id_token → 401 invalid-id-token／auth_identities に無い → 403 not-linked（unlinked・自動作成しない）／トークン交換・プロフィール API の障害 → 502 upstream／Microsoft 未設定（client_id 空）は start・callback とも 503 not-configured（外部へ問い合わせない）／クライアント secret・認可コード・id_token・プロバイダのアクセストークンがログにもレスポンスにも出ず D1 にも保存されない、を確認。

### 13.3 未着手（次段階）
- SK Hub ID のサインアップ・メール確認・パスワード再設定・メール変更・メール送信。
- Microsoft の有効化（Azure / Entra ID のアプリ登録 1 回 → `MICROSOFT_OAUTH_CLIENT_ID` と secret `MICROSOFT_OAUTH_CLIENT_SECRET` の投入）。
- `sk-api` からの `/session/external`、`/session/device`（匿名。置き換えは本体移行の後＝§12 Q7 SK 確定）、パスキーの取り込み、`/session/rp-grant`、`/session/introspect`。
- `auth_identities` の初期化（Step 0 の Firebase Auth エクスポートの ETL。自動補完は次段階）。`auth_passkeys`・`auth_email_tokens` と Firebase Auth エクスポートの ETL。`hub_identities` が D1 に移ったら `src/firestore.js` は不要になる（Step 6b）。
- 7 Worker の `verifyAnyToken` への書き換え（Step 2）と、`support`・`admin invite-mail` の developers 判定の新 API 化（Step 5）。
- クライアント（`assets/hub/account.js`・`account/account-page.js`・`account/id/*` ほか）の差し替え、CSP の `connect-src` 追加（Step 6）。
- 本番 deploy（SK の確認後。必要な実設定は §12.3）。

---

## 14. 参考

- `work/sk-hub-integration-audit/06-migration-order.md`（Step 0〜2）、`01-firestore-usage.md`、`02-collections.md`、`05-risk-checklist.md`
- `_sk-hub-id-design.md`（2 層モデル・claims・§10 未決）、`_account-sso-design.md`
- 既存コード: `_workers/hub-id/src/worker.js`・`src/identity-core.js`、`_workers/sso/src/worker.js`、`_workers/support/src/auth.js`、`_workers/pickle-bridge/src/worker.js` L145–230、`_workers/artichoke-adapter/src/firebase.js`、`_workers/billing/src/worker.js` L277–315、`_workers/admin/src/invite-mail.js` L138–145、`_workers/account/src/worker.js`
- クライアント: `assets/hub/account.js`（`LOGIN_PROVIDERS`・`hubIdGrantClaims` 相当・`watchAuth`）、`assets/hub/invite.js` L45–68、`study/cloud.js` L85–92、`account/account-page.js` L538–541、`account/id/id-page.js` L177,249
- Firestore ルール: `/workspace/downloads/firestore-rules-prod-2026-12-26.txt` の `isSso()` / `isAdmin()` / `inviteGoogle()` / `verifiedGoogle()`
- 既存の D1 スキーマの流儀: `_workers/support/schema.sql`、`_workers/artichoke-adapter/schema.sql`（`shadow_credentials` の PBKDF2 形式）
