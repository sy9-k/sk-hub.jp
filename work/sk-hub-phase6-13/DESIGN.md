# Phase 6 PR 6-13-A 設計書 — フロント認証クライアント `auth-client.js`（既定 OFF）＋ ACCOUNT_CSP の根本修正

- 対象: フロント（`assets/hub/auth-client.js` 新規・`assets/hub/data-api.js` のフラグ分岐・`_build/build.py` の `ACCOUNT_CSP`）
- ブランチ: `feat/phase6-13-auth-frontend`
- ブランチ元: `main` = `adcf04c`（PR #285 マージ後、2026-12-31 23:35 JST）
- 前提: PR 6-11（`_workers/auth` のサインアップ・メール確認・再設定・再認証・セッション/手段管理・アカウント削除）は `main` に入り、`auth.sk-hub.jp` に 2026-12-30 にデプロイ済み（ただし `RESEND_API_KEY` は未投入）
- 分割: PLAN の 6-13（フロント認証クライアント・XL）を **6-13-A（この PR）** と **6-13-B** に分けた。
  - 6-13-A（この PR）: Firebase を読み込まない認証クライアント `assets/hub/auth-client.js` を既定 OFF の切替フラグ `AUTH_CLIENT_V2` 付きで追加し、`data-api.js` のトークン取得・ログアウトをフラグで切り替えられるようにする。あわせて 5-E の準備（`f78cfef`）で生成 HTML にだけ足した CSP の `connect-src https://data.sk-hub.jp https://auth.sk-hub.jp` をビルドの元（`_build/build.py` の `ACCOUNT_CSP`）へ反映し、再ビルドで巻き戻らないようにする。**既定 OFF のあいだ本番の動きは 1 つも変わらない。**
  - 6-13-B（次の PR）: `account.js` のセッションの源を新 Auth に替え、`data-api.js` の `/session/exchange`・Firebase ID トークンのフォールバック（③④）をフラグ ON 時だけ通らないように整理し、`_workers/sso` のブリッジを新セッション発行へ。
  - 6-14（その次）: 画面（`account/account-page.js`・`account/id/id-page.js`・`login/`・`admin/ops/app.js`・`y-filter/console.js`）のボタン・導線を新 Auth へ。`/account/id/verify/` の新規画面もここ。
- 触っていないもの: `_workers/*`（auth・sso・hub-data など）、`assets/hub/account.js`、`account/*`・`login/*`・`admin/*`・`y-filter/*` の画面 JS、`y-filter/firebase-config.js`。`main` へのマージ・デプロイ・シークレット変更・本番切替はしていない。

---

## 1. 変更したファイル

| ファイル | 中身 |
|---|---|
| `_build/build.py` | `ACCOUNT_CSP` の `connect-src` に `https://data.sk-hub.jp https://auth.sk-hub.jp` を追加（`'self'` の直後。5-E 準備で生成 HTML にだけ入っていたものと同じ順）。コメントにも data / auth の説明を追記 |
| `account/index.html`・`login/index.html`・`account/artichoke-check/index.html`・`account/id/{index,signup,reset,settings}/index.html`（7 ページ） | `python _build/build.py` で再生成。差分は **CSP の上のコメント 1 行だけ**（`connect-src` は既に data/auth 入りで変わらない ＝ 元の修正が効いている確認） |
| `assets/hub/auth-client.js`（新規・約 380 行） | Firebase SDK を読み込まない新しい認証クライアント。auth.sk-hub.jp の API 20 本を fetch で呼ぶ。既定 OFF の切替フラグ `AUTH_CLIENT_V2 = false` |
| `assets/hub/data-api.js` | `AUTH_CLIENT_V2` が true のときだけ、(1) `getAccessToken` が auth-client のアクセストークンだけを使う（`/session/exchange` と Firebase ID トークンのまま送るフォールバックをしない）、(2) `authLogout` が auth-client の `logout()` に任せる。**false（既定）のあいだは既存の行をそのまま通る** |
| `assets/hub/auth-client.test.mjs`（新規） | auth-client のテスト（110 checks。fetch 差し替え・外部通信なし） |
| `_build/account-csp.test.mjs`（新規） | `_build/build.py` の `ACCOUNT_CSP` と生成 7 ページの `connect-src` が一致し、`data.sk-hub.jp`・`auth.sk-hub.jp` を含むことを確かめる（33 checks） |
| `work/sk-hub-phase6-13/DESIGN.md` | この文書 |

`sitemap.xml` は再ビルドで `lastmod` の日付だけ変わるため、コミットに含めていない（`git checkout -- sitemap.xml` で戻した）。`_build/__pycache__/`・`_build/i18n/missing/` も untracked のまま。

---

## 2. `auth.sk-hub.jp` の実測状態（2027-01-01 00:31〜00:35 JST・読み取りのみ）

| 項目 | 実測 | 意味 |
|---|---|---|
| `GET /health` | `200 {"ok":true,"service":"sk-hub-auth"}` | 稼働中 |
| デプロイ | 2026-12-30 01:46 UTC（Version `4dfb76dd-…`）。`/auth/password/reset/request` が `503 mail-not-configured` を返す ＝ PR 6-11 のコードは本番に入っている | `main` のコードが**まだデプロイされていない**可能性がある（6-11 のマージは 12-31 20:15 JST）。本番で動いているのは 6-11 のデプロイ（12-30）以降の版 |
| シークレット名（`wrangler secret list`・値は見ていない） | `AUTH_SIGNING_JWK`・`GOOGLE_OAUTH_CLIENT_SECRET`・`GITHUB_OAUTH_CLIENT_SECRET`・`SA_PRIVATE_KEY` の 4 つ。**`RESEND_API_KEY` は無い** | 認証メールを送る口は 503 のまま |
| `GET /auth/google/start` | `302` → `https://accounts.google.com/o/oauth2/v2/auth?...&redirect_uri=https%3A%2F%2Fauth.sk-hub.jp%2Fauth%2Fgoogle%2Fcallback&scope=openid+email+profile&state=…&nonce=…&code_challenge=…&code_challenge_method=S256&prompt=select_account` ＋ `Set-Cookie: __Host-sk_auth_oauth=…`（HttpOnly・10 分） | Google OAuth の開始は設定済みで動く（client secret も入っている） |
| `GET /auth/github/start` | `302` → `https://github.com/login/oauth/authorize?client_id=Ov23liURWnlmmeeuzjfq&redirect_uri=https%3A%2F%2Fauth.sk-hub.jp%2Fauth%2Fgithub%2Fcallback&scope=read%3Auser+user%3Aemail&state=…&code_challenge=…&code_challenge_method=S256` ＋ 同上の Cookie | GitHub OAuth の開始も設定済みで動く |
| Microsoft | `MICROSOFT_OAUTH_CLIENT_ID` が空 | `/auth/microsoft/*` は `503 not-configured` |
| `POST /auth/password/reset/request`（存在しないメール・fail-closed の確認） | `503 {"error":"mail-not-configured"}` | `RESEND_API_KEY` 未設定。照合の前に閉じるので副作用（メール送信・トークン発行）なし |
| `POST /auth/email/resend`（同上） | `503 {"error":"mail-not-configured"}` | 同上 |

**そのまま切り替えると動くもの / 止まるもの**

- 動く見込み: SK Hub ID のパスワード**ログイン**（`POST /auth/password/login`。D1 の `auth_credentials` が優先、無ければ Firebase `signInWithPassword` で照合して D1 に移す lazy migration。ただし下の「落とし穴」参照）、Google / GitHub の OAuth **開始**（callback の `auth_identities` 次第）。
- 止まる（未設定・未実装）: 新規**サインアップ**・**確認メール再送**・**パスワード再設定の要求**・**メールアドレス変更の要求**（4 口とも `RESEND_API_KEY` 未設定で 503 `mail-not-configured`）。**確認メールのリンク先 `/account/id/verify/` の画面がまだ無い**（`account/id/` にあるのは index・signup・reset・settings・about だけ）。Microsoft（503）。パスキー・LINE・Kakao・LIFF（新 Auth に受け口が無い・PR 6-12 と `sk-api`）。

---

## 3. ログイン入口の Firebase Auth 依存の棚卸し

| 入口 | 依存している Firebase Auth | 6-13-A での扱い | 切替先（次段） |
|---|---|---|---|
| `assets/hub/account.js` | `firebase-app.js`・`firebase-auth.js`・`firebase-firestore.js` を `www.gstatic.com/firebasejs/10.12.2` から import、`firebaseConfig` を `/y-filter/firebase-config.js` から import。`auth`（既定アプリ）と `hub-id` アプリの 2 つ。`signIn`（Google/GitHub/Microsoft は `signInWithPopup`／iOS PWA は `signInWithRedirect`、LINE/Kakao/パスキーは `api.sk-hub.jp`→`signInWithCustomToken`）、`signInWithHubId`・`createHubId`・`sendHubIdPasswordReset`・`resendHubIdVerification`・`changeHubIdPassword`・`setHubIdPassword`・`changeHubIdEmail`・`deleteHubId`（SK Hub ID は別アプリ `hub-id`）、`signOutAccount`（`signOut` ＋ `authLogout`）、`confirmIdentity`（`reauthenticateWithPopup`）、`deleteLogin`（`deleteUser`）、`linkLogin`/`unlinkLogin`（`linkWithPopup`/`unlink`）、`currentUser`/`watchMainAuth`/`watchHubId`（`onAuthStateChanged`）、`redirectResult`、`signInWithSkCustomToken` | 未変更。`authLogout`（新 Auth の Cookie 失効）は既存のまま。`AUTH_CLIENT_V2` が true のときは `data-api.js` のトークン取得・ログアウトだけ auth-client 経由になる | 6-13-B でセッションの源を新 Auth に。`onAuthStateChanged` の置き換えは `GET /session/me` ＋ メモリのセッション |
| `account/account-page.js`（`/account/`・`/login/` の本体） | 上の `account.js` から `signIn`・`signInAndLinkPending`・`signInWithHubId`・`redirectResult`・`availableLogins`・`confirmIdentity`・`deleteLogin`・`linkLogin`・`unlinkLogin`・`externalResult` など。Firestore（`firebase-firestore.js`）も直接 import（5-D-1 で API 優先に切替済みの分岐の外は残置） | 未変更 | 6-13-B（クライアント）→ 6-14（画面） |
| `login/index.html`（`/login/`） | 生成ページ。中身は `account.html` と同じ（`PAGE_BODY = {"login.html": "account.html"}`）で、`/account/account-page.js` を読む。CSP は `ACCOUNT_CSP` | **`ACCOUNT_CSP` の元を修正**（再ビルドで CSP が巻き戻らない）。画面の中身は未変更 | 6-14 |
| `account/index.html`（`/account/`） | `ACCOUNT_CSP` ＋ `account-page.js` | 同上 | 6-14 |
| `account/id/id-page.js`（`/account/id/`・`/signup/`・`/reset/`・`/settings/`） | `account.js` の `watchHubId`・`hubIdAuth`・`signInHubIdSession`・`sendHubIdPasswordReset`・`createHubId`・`resendHubIdVerification`・`signOutHubId`・`refreshHubIdUser`・`changeHubIdPassword`・`setHubIdPassword`・`hasPasswordProvider`・`changeHubIdEmail`・`deleteHubId`・`createAccountWithHubId`（Firebase `hub-id` アプリ） | 未変更。CSP は `ACCOUNT_CSP` で元を修正 | 6-14（新 Auth のサインアップ・確認・再設定・再認証 API へ。`/account/id/verify/` を新設） |
| `account/artichoke-check/` | `ACCOUNT_CSP`。ページ自体は Artichoke 連携の確認用（`assets/hub/artichoke-sso.js` 経由） | CSP のみ | 6-17 |
| `admin/ops/index.html`・`admin/ops/app.js` | 独自の Firebase アプリ（`APP_NAME`）で `getAuth`・`GoogleAuthProvider`・`signInWithPopup`・`onAuthStateChanged`・`signOut`。`index.html` は**独自の CSP**（inline。`identitytoolkit.googleapis.com`・`securetoken.googleapis.com`・`https://*.firebaseapp.com` の frame-src など） | 未変更（このページの CSP は `ACCOUNT_CSP` ではない） | 6-14（`/auth/google/start?return_to=…` へのリダイレクトに。CSP も 6-25 で整理） |
| `y-filter/console.js` | `initializeApp`・`getAuth`・`GoogleAuthProvider`・`signInWithPopup` ＋ Firestore（5-D-2 で API に切替済みの分岐のほか）。`account.js` の `signOutAccount` なども import | 未変更 | 6-14 |
| `admin/dashboard.js` | `firebase-firestore.js` の import だけ（ログイン確認は 6-1 で `auth.sk-hub.jp/health` へ） | 未変更 | 6-15（Firebase import 撤去） |
| `assets/hub/data-api.js` | ③ `POST /session/exchange`（Firebase ID トークン→新セッション）・④ Firebase ID トークンのまま data API に送るフォールバック | **`AUTH_CLIENT_V2` で分岐**（既定 false は従来どおり） | 6-13-B でフラグ ON 時に ③④ のコードを撤去 |
| `assets/hub/sso-client.js`・`sso.js`・`_workers/sso` | SSO ブリッジ（account.sk-hub.jp → 各サイト）が Firebase の ID トークンを受け取り `accounts:lookup` で確かめて Firebase カスタムトークンを発行 | 未変更 | 6-13-B（ブリッジを新セッション発行へ）・6-15（検証撤去） |
| `assets/hub/artichoke-sso.js`・`_workers/artichoke-adapter` | `/v1/shadow/from-firebase`・`/v1/sk/firebase-token`・`signCustomToken` など | 未変更 | 6-17 |
| 匿名認証（`_windows-logon`・`lyrics/*`・`sy9-k/y-filter` 拡張） | Firebase 匿名 Auth（signUp で端末トークン） | 未変更 | 6-18〜6-22 |

---

## 4. `assets/hub/auth-client.js` の設計

### 4-1. 切替フラグ

```js
export const AUTH_CLIENT_V2 = false;   // 既定 OFF
```

- **false（既定）**: どこからもログインに使われない。`data-api.js` の `getAccessToken`・`authLogout` は既存の行をそのまま通る（この PR で本番の動きは変わらない）。
- **true（6-13-B 以降）**: `data-api.js` の `getAccessToken` は auth-client の `accessToken()` だけを返し、`/session/exchange`・Firebase ID トークンのまま送るフォールバックをしない。`authLogout` は auth-client の `logout()` に任せる。ロールバックは 1 行（`AUTH_CLIENT_V2`）を false に戻すだけ。

### 4-2. セッションと refresh

- アクセストークンはモジュールのメモリだけ（`localStorage`・`sessionStorage`・`document.cookie`・IndexedDB には置かない）。リフレッシュトークンは auth.sk-hub.jp の HttpOnly Cookie `__Host-sk_auth_rt` で JS から読めない。
- `accessToken({ forceRefresh })`: 期限内（30 秒の余裕）ならそのまま、切れていれば `POST /session/refresh`（body `{}`・`credentials: "include"`）。
- refresh は**単一飛行**（実行中の Promise を共有）＋ **`navigator.locks` のロック名 `sk-hub-auth-refresh`**（`data-api.js` と同じ名前）で、タブをまたいでも 1 つずつ。更新のたびに Cookie が付け替わる（同時 2 回で再利用とみなされ失効する）のを避ける。
- 失敗したら `AuthApiError`。401・403 のときはセッションを消す。通信できないだけ（status 0・`sk/auth-network`）のときは消さない。
- Bearer が要る API は共通の `bearerCall` を通り、401 のときは 1 回だけ refresh して新しいアクセストークンでやり直す。それでも 401 ならセッションを消してエラーを投げる。

### 4-3. 呼べる API（auth.sk-hub.jp の全 20 本）

| 関数 | メソッド・パス | 認証 | 備考 |
|---|---|---|---|
| `signInWithPassword(email, password)` | POST `/auth/password/login` | Cookie 発行 | 成功でセッション。戻り値 `{ uid, loginProvider, migrated }` |
| `oauthStartUrl(provider, returnTo)`・`redirectToOAuth` | GET `/auth/:provider/start?return_to=…` | — | `google` / `github` / `microsoft` だけ。URL は許可オリジンの https のみ通る |
| `logout()` | POST `/session/logout` | Cookie | 手元のセッションも消す。通信できなくても false で終わる |
| `me()` | GET `/session/me` | Bearer | `{ uid, email, email_verified, login_provider, … }` |
| `signUp(email, password)` | POST `/auth/password/signup` | — | 列挙防止で常に 200。現在は 503 `mail-not-configured` |
| `verifyEmail(token)` | POST `/auth/email/verify` | — | セッションは発行しない |
| `resendVerification(email)` | POST `/auth/email/resend` | — | 同上 |
| `requestPasswordReset(email)` | POST `/auth/password/reset/request` | — | 同上 |
| `confirmPasswordReset(token, newPassword)` | POST `/auth/password/reset/confirm` | — | body は `{ token, new_password }` |
| `changePassword({ currentPassword?, newPassword, revokeOthers? })` | POST `/auth/password/change` | Bearer | 再認証（240 秒）か現在のパスワード |
| `requestEmailChange({ newEmail, currentPassword? })`・`confirmEmailChange(token)` | POST `/auth/email/change/request`・`/confirm` | Bearer／— | 現在は 503 `mail-not-configured` |
| `reauthPassword(password)` | POST `/auth/reauth/password` | Bearer | 新しいアクセストークンをセッションに（`uid` は残す） |
| `listSessions()`・`revokeSession(sid)`・`revokeAll({ keepCurrent? })` | GET `/session/list`・DELETE `/session/:sid`・POST `/session/revoke-all` | Bearer | 今のセッションを消すと手元も消える |
| `listMethods()`・`unlinkMethod(provider)` | GET `/auth/methods`・DELETE `/auth/methods/:provider` | Bearer | 最後の 1 手段は 409 `last-method` |
| `deleteAccount()` | DELETE `/auth/account` | Bearer | Auth 側のデータだけ。SK Hub Account 本体は別途 `DELETE /me/account` |

- リクエストは全部 `credentials: "include"`（auth.sk-hub.jp の Cookie を送受信する）。`Content-Type: application/json`、Bearer は `Authorization: Bearer <token>`。
- エラーは `AuthApiError`（`name`）で `status`・`code`（`"sk/auth-" + サーバーの error`。例 `sk/auth-invalid-credentials`・`sk/auth-mail-not-configured`・`sk/auth-last-method`・`sk/auth-network`）・`reason`（`invalid-password` のときの `required`/`too-short`/`too-long`/`same-as-email`）。パスワード・トークン・メールをメッセージに載せない。
- `passwordProblem(password, email)` はサーバー（`_workers/auth/src/password.js` の `passwordPolicyProblem`）と同じ条件（8〜128 文字・メールアドレスと同じにしない）。
- 共同部品は `assets/hub/data-api-core.js`（`authUrl`・`requestInit`・`isFresh`・`sessionFromTokenResponse`）だけを使う。Firebase SDK・`firebase-config.js`・外部 URL の import は無い（テストで確認）。

---

## 5. 既存ユーザーの扱い・落とし穴（正直な整理）

| ログイン方法 | 新 Auth の状態 | 切り替えたときの扱い |
|---|---|---|
| SK Hub ID（メール＋パスワード）**ログイン** | `POST /auth/password/login` あり。D1 `auth_credentials` が優先、無ければ Firebase で照合して D1 に保存（lazy migration）。成功で `access_token` ＋ Cookie | 切替可。ただし下の「落とし穴」1〜3 |
| SK Hub ID の**新規サインアップ**・**確認メール再送** | API はある（PR 6-11）。`RESEND_API_KEY` 未設定で **503 `mail-not-configured`** | **今は切替不可**。キー投入後に有効。キーが入っても確認画面 `/account/id/verify/` が無い（6-14） |
| SK Hub ID の**パスワード再設定（要求）** | 同上（503） | **今は切替不可**（キー投入待ち）。確定 `reset/confirm` の API はあるが、要求メールが送れないので使えない。既存の `/account/id/reset/` は Firebase のまま動かす |
| **メールアドレス変更** | 要求が 503 | 切替不可（キー待ち） |
| **Google / GitHub OAuth** | `/auth/{google,github}/start` は 302 で正常（実測）。callback で `auth_identities(provider, subject)` → `account_uid` が無いと `403 not-linked`（自動で作らない）。**Firebase のユーザーから `auth_identities` への初期化（`firebase auth:export` → ETL、ゲート B-3）が済んでいるか未確認** | 開始は切替可。全員が入れるかは `auth_identities` の移行状況次第。ポップアップではなく `return_to` へのリダイレクト方式なので、画面の導線を置き換える（6-14） |
| Microsoft | `MICROSOFT_OAUTH_CLIENT_ID` 空 → 503 | 切替不可（Azure 登録待ち・任意） |
| **パスキー・LINE・Kakao・LIFF** | 新 Auth に受け口が無い（PR 6-12・`sk-api` 別リポジトリ） | **残す**（Firebase 経由のまま。`account.js` の該当部分は消さない） |
| **SSO ブリッジ**（account ↔ sk-hub.jp/yeorm/obang） | `_workers/sso` は Firebase のカスタムトークン発行のまま | 残す（6-13-B・6-15） |
| **Artichoke ブリッジ** | `artichoke-adapter` が Firebase 依存 | 残す（6-17） |
| **匿名認証**（Windows ログオン・lyrics カラオケ・Y-FILTER 拡張） | 端末トークン（`POST /session/device`）は未実装 | 残す（6-18〜6-22） |

**落とし穴**

1. **`RESEND_API_KEY` が未投入**: サインアップ・確認メール再送・パスワード再設定の要求・メールアドレス変更の要求が全部 `503 mail-not-configured`。サインアップ画面を先に新 Auth に切り替えると**新規登録ができない**ので、6-14 で画面を切り替える前にキーを入れる（または画面側は Firebase のまま残す）。
2. **`/account/id/verify/` が存在しない**: 確認メールのリンクは `https://account.sk-hub.jp/account/id/verify/?token=…`（`_workers/auth` の `verifyLink`）。画面が無いので今リンクを踏むと 404。6-14 で作る。
3. **クレーム・未確認の挙動**: 未確認のサインアップ（`signup_pending`）は正しいパスワードでも `403 email-not-verified`（パスワード違いは `401 invalid-credentials`）。D1 に資格情報が無い既存 SK Hub ID ユーザーは Firebase 照合で移行するが、2FA や電話番号ログインなど Firebase 側の追加要素は扱わない（メール＋パスワードのみ）。Firebase で disabled のアカウントは `403 disabled`。
4. **CORS の許可オリジン**: auth の `ALLOWED_ORIGINS` は `sk-hub.jp`・`www`・`account`・`admin`・`support`・`yeorm`・`obang` の 7 つ＋`wrangler.jsonc` の同じ 7 つ。**地域ホスト（kr / cn / tw / eu / global）と `develop.sk-hub.jp` は入っていない** → そこから新 Auth を呼ぶと `403 origin`。地域ホストのログインを切り替える前に追加が要る（`assets/hub/account.js` の `REGIONAL_LOGINS` は今 google/github/microsoft だけ）。
5. **全員いったんログアウト状態になる（R-22）**: 既存ブラウザの Firebase セッション（IndexedDB）は新 Auth の Cookie と別物。切り替えたら一度ログインし直しになる。`skhub_account` ヒントの掃除（`sso-client.js`・`account.js`）を 6-13-B/6-14 で揃える。
6. **2 つのモジュールが別々に refresh しないように**: `data-api.js` と `auth-client.js` はどちらも `navigator.locks` の同じ名前（`sk-hub-auth-refresh`）で直列にする。`AUTH_CLIENT_V2` が true のあいだは `data-api.js` は自分のセッションを使わないので、refresh を呼ぶのは auth-client だけになる。false のあいだは auth-client は使われないので、これまでどおり `data-api.js` だけが refresh する。
7. **auth の本番デプロイ**: 2026-12-30 の版が動いている。PR 6-11 は 12-31 20:15 JST に `main` へマージされたが、`wrangler deployments list` の最新は 12-30 01:46 UTC のまま。新 Auth に切り替える前に、`main` の `_workers/auth` をデプロイし直すか（6-11 の 15 API が本当に載っているか）を確かめる。今回の実測では `/auth/password/reset/request` が `503 mail-not-configured` を返したので 6-11 のコード自体は動いている。

---

## 6. テスト

```bash
node assets/hub/auth-client.test.mjs     # 110 checks
node _build/account-csp.test.mjs         # 33 checks
node --experimental-sqlite assets/hub/data-api.test.mjs   # 113 checks（既存・フラグ false の経路）
node _workers/security-headers.test.mjs
node assets/newyear.test.mjs
node assets/regions.test.mjs
node --experimental-sqlite assets/hub/apps-api.test.mjs
node --experimental-sqlite assets/hub/admin-api.test.mjs
node assets/hub/artichoke-sso.test.mjs
node assets/hub/artichoke-connect.test.mjs
node _workers/auth/test.mjs
```

すべて PASS（結果は PR 本文）。Node 22.12（`/workspace/.local/node/bin/node`）で実行。

- `auth-client.test.mjs` が見ていること: Firebase SDK の URL・`firebase-config.js` を参照しない／`localStorage`・`sessionStorage`・`document.cookie`・IndexedDB に置かない（静的検査）、フラグ既定 OFF、`passwordProblem`、エラー変換、OAuth URL とプロバイダ検証、パスワードログインの URL・本文・`credentials: include`・セッション記憶、期限切れ→refresh、同時 2 回でも refresh は 1 回（単一飛行）、refresh 401/403 でセッション消去、通信エラーは status 0、ログインの各エラーコード、Bearer API の 401→refresh→再試行（1 回だけ）、全 20 API の URL・メソッド・snake_case の本文・Bearer、`revokeSession`/`revokeAll`/`unlinkMethod`/`deleteAccount` の手元セッション消去、`logout`、`navigator.locks` のロック名。
- `account-csp.test.mjs` が見ていること: `_build/build.py` の `ACCOUNT_CSP` の `connect-src` に `https://data.sk-hub.jp`・`https://auth.sk-hub.jp` があり重複が無い、生成 7 ページの `connect-src` がビルドの元と完全に同じ（＝再ビルドで巻き戻らない）。

---

## 7. 次の段と、本番切替（マージ＆ON）の前にユーザー側で必要な作業

**6-13-B（次の PR）**
1. `assets/hub/account.js` のセッションの源を新 Auth に（`currentUser`・`watchMainAuth` を `GET /session/me` とメモリのセッションに。Firebase の `onAuthStateChanged` 依存を外す）。
2. `data-api.js` の `/session/exchange`・Firebase ID トークンのフォールバック（③④）を `AUTH_CLIENT_V2` の分岐の外から消す。
3. `_workers/sso` のブリッジを新セッション発行へ（Firebase カスタムトークンを配らない）。
4. `data-api.test.mjs` にフラグ ON の経路のテストを追加。

**6-14（画面）**
1. `account/account-page.js`・`account/id/id-page.js`・`login/` のログインボタン・サインアップ・再設定・設定（パスワード変更・メール変更・セッション一覧・ログイン手段・アカウント削除・再認証）を auth-client の関数へ。
2. `/account/id/verify/` の新規画面（`?token=` を `verifyEmail` に渡す）。
3. `admin/ops/app.js` の Google ログインを `/auth/google/start?return_to=…` へ（`admin/ops/index.html` の独自 CSP も一緒に）。
4. `y-filter/console.js` のログインを同様に。
5. 全員再ログインの案内と `skhub_account` ヒントの掃除。

**本番切替（マージ＆ON）の前にユーザー側で必要な作業**
- [ ] **Resend の API キーを auth 用に発行して `sk-hub-auth` に投入**（`cd _workers/auth && npx wrangler secret put RESEND_API_KEY`。Vault の名前付きシークレットから流す。sk-admin の壊れた既存キーには触らない）。未投入のあいだ、サインアップ・確認メール再送・パスワード再設定の要求・メール変更の要求はすべて 503。
- [ ] **Resend 側で送信ドメイン `sk-hub.jp` が検証済み**であること（`AUTH_MAIL_FROM = SK Hub Systems <noreply@sk-hub.jp>` で送る。招待メールと同じ）。
- [ ] **Google / GitHub の OAuth クライアントのリダイレクト URI に `https://auth.sk-hub.jp/auth/google/callback`・`https://auth.sk-hub.jp/auth/github/callback` が登録されていること**（開始の 302 は実測 OK。callback は実ログインで要確認）。
- [ ] **`auth_identities` の初期化状況の確認**（既存の Google/GitHub ユーザーが `account_uid` に紐付いているか。未移行の人は `403 not-linked` になる）。
- [ ] **`_workers/auth` の D1 `sk-hub-auth` に `schema.sql` を再適用**（`auth_email_tokens` が既にあるか確認。`npx wrangler d1 execute sk-hub-auth --command "SELECT name FROM sqlite_master WHERE type='table'" --remote`）。
- [ ] **`_workers/auth` の最新 `main` をデプロイ**（今の本番は 12-30 の版。`/auth/password/reset/request` の 503 から 6-11 は載っているのを確認済みだが、マージ後の `main` と一致するか確認）。
- [ ] 実ログイン確認（6-13-B/6-14 の後）: Google・GitHub・SK Hub ID パスワードの 3 通りを account.sk-hub.jp で 1 回ずつ、ログアウト→再ログイン、パスワード再設定メールの到達、確認メールのリンク（`/account/id/verify/`）、地域ホスト（必要なら CORS 追加後）。

---

## 8. 完了条件との対応

| 依頼 | 対応 |
|---|---|
| `sk-hub-auth` の稼働・シークレット状況（読み取りのみ） | §2（`/health` 200・secret list 4 名・`RESEND_API_KEY` なし・Google/GitHub start 302・mail 系 503） |
| OAuth 開始が 302 で正しいリダイレクト先と `redirect_uri=https://auth.sk-hub.jp/...` を返すか | §2（実測。Google・GitHub とも OK） |
| `RESEND_API_KEY` 未設定で `503 mail-not-configured` のままか | §2（reset/request・email/resend で実測） |
| `ACCOUNT_CSP` に data/auth が未反映で再ビルドすると巻き戻る問題の根本修正 | `_build/build.py` を修正＋再生成（コメント 1 行だけの差分）＋`_build/account-csp.test.mjs` で元と出力の一致を見張る |
| 6-13 の設計・既定 OFF の切替フラグ・テスト PASS の OPEN PR | `auth-client.js`（`AUTH_CLIENT_V2 = false`）＋`data-api.js` のフラグ分岐＋テスト 110＋33 checks PASS。OPEN PR で作成（マージ・デプロイ・シークレット変更なし） |
| 既存ユーザーの扱い・落とし穴の整理 | §3（入口ごとの棚卸し）・§5（方法ごとの可否・落とし穴 7 件） |
