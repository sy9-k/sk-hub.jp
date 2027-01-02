# Phase 6 PR 6-14-B — 管理コンソール（admin.sk-hub.jp/ops/）と Y-FILTER. 管理コンソール（y-filter/console.js）のログインを新 Auth へ

- 2027-01-02 作成。`main` = `5c9d032`（PR #292・6-12-D マージ後）の上に積む。
- ねらい: `admin/ops/app.js` と `y-filter/console.js` の独自 Firebase Auth（Google ポップアップ・ID トークン）を、新 Auth（`auth.sk-hub.jp`）の Google OAuth リダイレクト＋アクセストークンに切り替える（`FIREBASE-ZERO-ROADMAP.md` §3 の 6-14-B）。`admin/ops/index.html` の独自 CSP からも Firebase のオリジンを外す。
- **この PR ではマージ・本番デプロイ・D1 書き込み・シークレット変更をしない。`AUTH_CLIENT_V2 = false` は変えない。**

## 1. 変更したファイル

| ファイル | 中身 |
|---|---|
| `assets/hub/console-auth.js`（新規） | 2 つのコンソールが使う共通部品。`consoleSignIn(returnTo)`（`redirectToOAuth("google", returnTo)`）、`authErrorFromHash(hash)`（`#sk-auth-error=…` を読む）、`consoleSessionUser()`（`GET /session/me` → `account-session.js` の `sessionUserFromMe` で Firebase の User と同じ形に）、`consoleAccessToken()`（`accessToken()`）、`consoleSignOut()`（`logout()`）。`AUTH_CLIENT_V2` は読み書きしない |
| `admin/ops/app.js` | Firebase SDK の import（`firebase-app.js`・`firebase-auth.js`・`firebase-config.js`）と Google ポップアップ・`onAuthStateChanged` を削除。起動時に `checkSession()`（`consoleSessionUser()` → いれば `showChat`、いなければ `showLogin`）。ログインボタンは `consoleSignIn(location.href)` で `/auth/google/start` へ移動。`apiFetch`・添付画像は `consoleAccessToken()` を Bearer に（空なら unauthorized）。ログアウト・401/403（`handleAuthFailure`）は `consoleSignOut()`。403 の文言「このアカウントにはアクセス権限がありません。」は従来のまま |
| `admin/ops/index.html` | 独自 CSP から Firebase のオリジン（`www.gstatic.com`・`apis.google.com`・`identitytoolkit.googleapis.com`・`securetoken.googleapis.com`・`www.googleapis.com`・`y-filter-systems.firebaseapp.com`・`accounts.google.com`）を削除し、`connect-src` に `https://auth.sk-hub.jp` を追加（`frame-src 'none'`）。ページ移動のインラインスクリプトの sha256 は従来のまま。コメントも更新 |
| `y-filter/console.js` | `firebase-auth.js` の import（`getAuth`・`GoogleAuthProvider`・`onAuthStateChanged`・`signInWithPopup`）と `getAuth(app)` を削除（Firestore の旧分岐・`firebase-config.js` はロールバック用に残置）。ログインボタンは `consoleSignIn(location.href)`。`onAuthStateChanged` の中身を `applySessionUser(user)` に切り出し、起動時に `startSession()`（`#sk-auth-error=…` を読んでハッシュから消す → `consoleSessionUser()` → `applySessionUser(user)`）。「ログアウト」は `consoleSignOut()` → `signOutAccount()` → `applySessionUser(null)`（ログイン引き継ぎのあるホストでは `signOutAccount()` が account のログアウトへ移動する） |
| `_workers/pickle-bridge/src/worker.js` | ヘッダーのコメントだけ更新（フロントは新 Auth のアクセストークンを送る。検証は既存の dual verify のまま。挙動は変えない） |
| `assets/hub/console-auth.test.mjs`（新規） | 77 checks。`console-auth.js` の実行テスト（fetch 差し替えで `/session/refresh` → `/session/me` → `getIdToken()`・`getIdTokenResult()` → `/session/logout`）、2 コンソールの配線のソース検査、`admin/ops/index.html` の CSP、`return_to` の許可（`admin.sk-hub.jp`・`sk-hub.jp`）、`AUTH_CLIENT_V2 === false` |
| `work/sk-hub-phase6-14b/DESIGN.md` | この文書 |

## 2. 切り替えの仕組み（`AUTH_CLIENT_V2 = false` のまま）

- ログイン: 両コンソールとも `GET https://auth.sk-hub.jp/auth/google/start?return_to=<いまの URL>` へページごと移動（`prompt=select_account` は auth 側で付く）。callback がリフレッシュトークンを HttpOnly Cookie `__Host-sk_auth_rt`（`auth.sk-hub.jp` のみ・`SameSite=Lax`）に入れて `return_to` へ 302。戻ったページで `POST /session/refresh`（`credentials: "include"`）→ アクセストークンをメモリに → `GET /session/me` でユーザーを確認。
  - `admin.sk-hub.jp` と `sk-hub.jp` はどちらも `sk-hub.jp` のサブドメイン／同じサイトなので、`SameSite=Lax` の Cookie は cross-origin の `fetch`（`credentials: include`）でも送られる。`_workers/auth` の `ALLOWED_ORIGINS`（13 オリジン。6-14 で追加・本番反映済み）に両方入っている。
- 管理コンソールの API（`pickle-bridge.sk-hub.jp`）: 既存の dual verify が新 Auth の ES256 アクセストークンを受ける（`loginProvider === "google"`・`emailVerified`・`ALLOWED_EMAILS`。`_workers/pickle-bridge/test.mjs` の §dual verify で検証済み）。Worker の変更・再デプロイは不要。
- Y-FILTER. コンソールの API（`data.sk-hub.jp`）: `appsApi` → `data-api.js` の `getAccessToken`。既定（`AUTH_CLIENT_V2 = false`）の経路でも、Firebase のユーザーがいなければ（`firebaseToken()` が空）`POST /session/refresh`（Cookie）で新 Auth のセッションのトークンに切り替わる。401 のときは `forceRefresh` で 1 回更新してやり直す。`/authz/invite`（`invite.js`）は `sessionUserFromMe` の `getIdToken()` をそのまま使う。
- `consoleSessionUser()` が返すユーザーは `sessionUserFromMe`（`isNewAuthSession: true`・`getIdToken()`・`getIdTokenResult()` 付き）。`account.js` の `profileOf`・`rememberAccount`・`isConnected`・`disconnectService` と `invite.js` の `inviteStatus` がそのまま使える。
- ログアウト: `consoleSignOut()`（`POST /session/logout`＋メモリ消去）→ `signOutAccount()`（ヒントの削除・既存の引き継ぎログアウト。`authLogout()` で Cookie のセッションも失効）。`consoleSignOut()` はメモリのセッションを消してから通信するので、通信に失敗しても手元はログアウトになる。
- OAuth の失敗で `return_to` に `#sk-auth-error=<理由>` が付いて戻ったとき（例: `link-needed`）は、ログイン画面に「ログインできませんでした（…）」と出し、ハッシュは URL から消す。

## 3. 変えていないこと・既知の注意点

- `AUTH_CLIENT_V2 = false`（`auth-client.js`）・`account.js` の V2 分岐・`data-api.js`・`_workers/auth`・`_workers/hub-data` は触っていない。一般のログイン画面（`/login/`・`/account/`）と `admin/*`（ops 以外）・`y-filter/link/` の動きは 6-14 のまま。
- `y-filter/console.js` は旧 Firestore 分岐（`YFILTER_DATA_API_ENABLED = false` のとき）を残しているため、`firebase-app.js`・`firebase-firestore.js`・`firebase-config.js`・`configured` の確認はそのまま（`account.js` 経由で Firebase SDK もまだ読み込まれる）。撤去は 6-9 / 6-15。
- OAuth callback が `403 not-linked` などを返したときは、これまでどおり JSON がそのまま表示される（画面に戻すのは別 PR。6-14 の §6 に記載の既知の挙動）。
- ローカル（`localhost`）は `ALLOWED_ORIGINS` に無いので、新 Auth のログインは本番ホストだけで動く（管理コンソールは非公開・本番のみ）。
- 管理コンソールの認証はこれまでどおりサーバー側（`pickle-bridge` の `ALLOWED_EMAILS`・google 限定）で判定する。新 Auth で未登録の Google アカウントは 6-16-B で SK Hub Account が作られるが、許可メールでなければ 403 →「このアカウントにはアクセス権限がありません。」でログアウトする。

## 4. テストと結果（2027-01-02・Node v22.12.0）

```
node assets/hub/console-auth.test.mjs                      ALL PASSED (77 checks)  ※新規
node assets/hub/auth-client.test.mjs                       ALL PASSED (134 checks)
node assets/hub/account-session.test.mjs                   ALL PASSED (148 checks)
node --experimental-sqlite assets/hub/data-api.test.mjs    ALL PASSED (148 checks)
node --experimental-sqlite assets/hub/admin-api.test.mjs   ALL PASSED (336 checks)
node _build/account-csp.test.mjs                           ALL PASSED (49 checks)
node _workers/auth/test.mjs                                auth claims / auth worker: all tests passed
node _workers/security-headers.test.mjs                    all tests passed
node --experimental-sqlite _workers/pickle-bridge/test.mjs 407 checks passed
node --input-type=module --check（admin/ops/app.js・y-filter/console.js・assets/hub/console-auth.js） OK
```

- `admin/ops/app.js`・`y-filter/console.js` はブラウザ用のモジュール（DOM・Firebase に触れる）なので、Node では構文検査とソース検査（`console-auth.test.mjs`）で確かめる。新 Auth の流れ（refresh → `/session/me` → トークン → logout）は `console-auth.js` を Node から実行して確認している。

## 5. マージ・本番反映の前に必要な作業

- **この PR のマージだけで有効になる**（GitHub Pages の配信＋`admin.sk-hub.jp` の Worker のキャッシュ 60 秒）。Worker のデプロイ・D1 変更・シークレット変更は不要（`sk-hub-auth` は 6-14 の 13 オリジンが反映済みであること）。
- 実機確認（マージ後）: ① `https://admin.sk-hub.jp/ops/` を開く → 「Google でログイン」→ Google の画面 → 戻ってチャットが表示される → 送信・添付・ログアウト → 再度ログイン ② `https://sk-hub.jp/y-filter/` を開く → Google でログイン → 端末・管理グループが読める → ログアウト ③ 許可外の Google アカウントで管理コンソール → 403 の文言。
- ロールバックはこの PR を revert するだけ（Firebase 側の設定・データは変えていない）。
