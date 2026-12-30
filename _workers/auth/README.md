# SK Hub Auth（auth.sk-hub.jp）— Phase 2 の新しい認証基盤（土台）

`_` で始まるフォルダなので、GitHub Pages では公開されません。設計は [`work/sk-hub-auth-phase2/DESIGN.md`](../../work/sk-hub-auth-phase2/DESIGN.md)。

Firebase Authentication の移行（Step 1）に向けた、Cloudflare Workers 上の新しい認証 Worker の土台です。
**まだ本番デプロイ・本番切替・既存 Worker の書き換えはしません**（SK の確認後に段階的に進める）。既存の Firebase Auth・Firestore・既存 Worker はそのまま動きます。

| ファイル | 中身 |
|---|---|
| `src/jwt.js` | ES256（ECDSA P-256）の JWT 署名・検証、JWKS（公開鍵）の組み立て、`AUTH_SIGNING_JWK` の読み込み |
| `src/claims.js` | クレームの判定・組み立て（純粋な関数）。`login_provider`・`email_verified`・`sso`・`hub_id`・`google`・`skLogin` の互換クレーム |
| `src/verify.js` | **新旧両対応（dual verify）の共通ヘルパの雛形**。新 Auth のトークン（ES256）と Firebase の ID トークン（RS256）を同じ形（principal）で返す |
| `src/sessions.js` | D1（`auth_sessions`）の読み書き。リフレッシュトークンは SHA-256 だけ保存、更新のたびに付け替え |
| `src/worker.js` | Worker 本体（health・JWKS・セッション発行/更新/ログアウト/me、CORS、回数制限） |
| `schema.sql` | D1 `sk-hub-auth` のスキーマ（`auth_sessions`） |
| `wrangler.jsonc` | Worker の設定（`auth.sk-hub.jp`・D1 の仮 ID・vars・レート制限 namespace 2008） |
| `test.mjs` | 単体テスト（外部通信なし。`node _workers/auth/test.mjs`） |

## API

| メソッド・パス | 中身 |
|---|---|
| `GET /`・`GET /health` | `{ "ok": true, "service": "sk-hub-auth" }` |
| `GET /.well-known/jwks.json` | アクセストークンを確かめる公開鍵（ES256）。`Cache-Control: public, max-age=300`。秘密鍵 `d` は出さない |
| `POST /session/exchange` | **移行ブリッジ**: Firebase の ID トークン（`Authorization: Bearer` か本文 `{ "idToken": "…" }`）を確かめて新しいセッションを発行。`200 { token_type, access_token, expires_in, uid, login_provider }` ＋ `Set-Cookie: __Host-sk_auth_rt=<リフレッシュトークン>; Path=/; HttpOnly; Secure; SameSite=Lax`。リフレッシュトークンは本文に出さない |
| `POST /session/refresh` | リフレッシュトークン（Cookie、または本文 `{ "refresh_token": "…" }`）でアクセストークンを更新し、リフレッシュトークンを付け替える。前のトークンは使えなくなる |
| `POST /session/logout` | Cookie（または Bearer のアクセストークン）のセッションを失効させ、Cookie を消す |
| `GET /session/me` | Bearer のアクセストークンで `{ uid, email, email_verified, login_provider, auth_time, expires_at, source }` を返す（`/api/me` 相当の最小） |

エラー: `401 no-token / invalid-token`、`401 invalid-refresh-token / session-revoked / session-expired`、`403 origin / anonymous-not-supported / provider-not-supported`、`400 refresh-token-required`、`405 method`、`429 rate-limited`、`503 not-configured`（鍵・D1 が未設定）、`500 server`。
トークン・鍵・メールアドレスの値はログにもレスポンスにも出しません（エラーの種類だけ）。

### CORS・CSRF

- `Origin` は完全一致の許可リストだけ（`https://sk-hub.jp`・`account.sk-hub.jp`・`yeorm.sk-hub.jp`・`obang.sk-hub.jp`・`support.sk-hub.jp`。`ALLOWED_ORIGINS` で上書き可）。許可外の `Origin` は 403（CORS ヘッダーなし）。`Origin` のないリクエスト（curl・サーバー間）は CORS ヘッダーなしで通す。
- リフレッシュトークンは `__Host-` Cookie（HttpOnly・Secure・SameSite=Lax・Path=/）。別オリジンの POST にはブラウザが Cookie を付けない（SameSite=Lax）＋ブラウザは POST に必ず `Origin` を付けるので、Origin の許可リストと合わせて CSRF を防ぐ。
- アクセストークンは JS がメモリに持ち、`Authorization: Bearer` で各 Worker に送る（localStorage には置かない）。

## トークン

- アクセストークン: ES256（ECDSA P-256 + SHA-256）の JWT。15 分（`AUTH_ACCESS_TTL`）。`iss=https://auth.sk-hub.jp`・`aud=sk-hub`・`sub=<accounts/{uid} の uid>`・`login_provider`・`email`・`email_verified`・`auth_time`・`sid`・`token_use=access` ＋ 互換クレーム（`sso`・`hub_id`・`google`・`skLogin`）。
- リフレッシュトークン: `rt_` + 32 バイト乱数（43 文字の base64url）。D1 には SHA-256 の 16 進だけを保存。30 日（`AUTH_REFRESH_TTL`、更新のたびに延びる）。更新のたびに付け替え（古いトークンは 401）。
- **UID は変えない**: `sub` は既存の `accounts/{uid}` の UID（`sk_uid`）。`hub_identities.accountUid` の対応表をそのまま引き継ぐ。
- `sso` は新トークンでは「SK Hub のセッションとして発行済み（匿名以外）」の意味の互換クレーム。`google` は Google ログイン＋メール確認済みのときだけ（招待制は Google 限定のまま）。`hub_id` は SK Hub ID でログインしたとき。dual verify の期間が終わったら互換クレームは外す（設計参照）。

## 最初にすること（deploy するとき。まだやらない）

1. 署名鍵（ES256 の秘密鍵 JWK）を作って Cloudflare のシークレットに入れる。**値は画面・チャット・リポジトリに出さない**（生成した JSON をそのまま Vault の名前付きシークレットに入れ、`wrangler secret put` の標準入力へ流す）。
   ```bash
   # 例: 標準出力をそのまま secret へ（画面に出さない）
   node -e 'const c=require("node:crypto");const k=c.generateKeyPairSync("ec",{namedCurve:"P-256"}).privateKey.export({format:"jwk"});process.stdout.write(JSON.stringify({...k,kid:"k-2026-12",alg:"ES256",use:"sig"}))' \
     | (cd _workers/auth && npx wrangler secret put AUTH_SIGNING_JWK)
   ```
   `kid` を省くと RFC 7638 thumbprint の先頭 16 桁が `kid` になる。
2. D1 を作って `schema.sql` を適用し、`wrangler.jsonc` の `database_id`（仮の値）を表示値に置き換える。
   ```bash
   cd _workers/auth
   npx wrangler d1 create sk-hub-auth
   npx wrangler d1 execute sk-hub-auth --file=schema.sql --remote
   ```
3. deploy（`cd _workers/auth && npx wrangler deploy`）。`auth.sk-hub.jp` の DNS とカスタムドメインは deploy で作られる。
4. 確認: `curl -s https://auth.sk-hub.jp/` → `{"ok":true,"service":"sk-hub-auth"}`、`curl -s https://auth.sk-hub.jp/.well-known/jwks.json` → `{"keys":[{"kty":"EC","crv":"P-256",…,"alg":"ES256","use":"sig"}]}`。

### 鍵のローテーション

新しい鍵を `AUTH_SIGNING_JWK` に入れ、前の鍵の**公開** JWK を `AUTH_VERIFY_JWKS`（公開 JWK の JSON 配列）に入れて deploy すると、切り替えのあいだ旧トークンも確かめられる。旧トークンの有効期限（最大 15 分）が切れたら `AUTH_VERIFY_JWKS` を外す。

## dual verify（Step 2 で 7 Worker に入れるとき）

`src/verify.js` の `verifyAnyToken(env, token)` は、トークンのヘッダーで新 Auth（ES256）か Firebase（RS256）かを振り分け、同じ形の principal を返します。各 Worker の `verifyIdToken` の置き換えはこの形:

```js
import { verifyAnyToken, bearer } from "../../auth/src/verify.js";

const principal = await verifyAnyToken(env, bearer(request));
if (!principal) return json(401, { error: "invalid-token" });
// principal = { source: "auth" | "firebase", uid, email, emailVerified, loginProvider, provider, authTime, expiresAt, claims }
```

- 新 Auth の鍵は `AUTH_JWKS_URL`（既定 `https://auth.sk-hub.jp/.well-known/jwks.json`）から取る（秘密鍵は要らない）。
- Firebase の方は `FIREBASE_PROJECT`（と任意で `FIREBASE_JWKS_URL`）を今までどおり env に持つ。Firebase を閉じたら `verifyFirebaseToken` を消す。
- 匿名（Windows の端末トークン・lyrics）と旧 0F8 は既定で `null`。匿名をそのまま通す API だけ `{ allowAnonymous: true }` を渡す。
- 「Google だけ」「メール確認済みだけ」などの判定は、`sign_in_provider` や `claims.sso` ではなく `principal.loginProvider`（`"google"` など）と `principal.emailVerified` を見る。
- `support/src/auth.js` の `checkDeveloper` や `admin/src/invite-mail.js` の Firestore 読みは、その人のトークンで Firestore を読む仕組みなので、新 Auth のトークン（`source: "auth"`）では読めない。Step 5 の config API（`GET /api/config/developers` 等）ができるまで、`source === "auth"` のときは新しい API に分岐する。

## テスト

```
node _workers/auth/test.mjs
```

鍵（ES256・RS256）を作り、JWKS・Firebase の公開鍵の問い合わせ・D1 を差し替えて、
クレームの組み立て・JWT の発行と検証（改ざん・別鍵・期限切れ・iss/aud 違い・refresh 用・alg none）・
dual verify・health・JWKS・CORS・`/session/exchange`・`/session/refresh`（付け替え）・`/session/logout`（失効）・`/session/me`・
回数制限・設定不足（鍵・D1 なし）を確かめます（外には出ません）。
