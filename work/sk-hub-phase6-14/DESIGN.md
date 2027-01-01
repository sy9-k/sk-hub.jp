# Phase 6 PR 6-14 設計書 — ログイン画面の新 Auth 切替（A案・併用移行）＋ `/account/id/verify/` ＋ 認証 CORS 拡張

- 対象: フロント（`account/account-page.js`・`account/id/id-page.js`・`account/id/*/index.html`・`_build/build.py`・`_build/pages/id-*.html`・`assets/hub/account.js`・`assets/hub/account-session.js`・`assets/hub/data-api.js`）＋ `_workers/auth`（CORS 許可オリジン）＋ テスト
- ブランチ: `feat/phase6-14-hybrid-auth-ui`
- ブランチ元: `main` = `3783d83`（PR #287 / 6-13-B マージ後、2027-01-01 09:53 JST）
- 前提: PR #286（6-13-A: `auth-client.js`・`ACCOUNT_CSP`）と PR #287（6-13-B: `account-session.js`・`account.js` の V2 分岐・`data-api.js` の ③④ 非通過）は `main` にマージ済み。**`AUTH_CLIENT_V2 = false`（既定 OFF）のまま**。
- 方針（ユーザー指示 2027-01-01 10:18・A案）: **Google / GitHub と SK Hub ID（サインイン・サインアップ・メール確認・PW 再設定・変更）を新 Auth（`auth.sk-hub.jp`）へ切り替え、LINE / Kakao（とパスキー）は当面 Firebase 併用のまま残す**。既存ユーザーを締め出さない。
- 追加指示（同日 10:28・10:32）: LINE / Kakao も完全に新システムへ移行できるか調査し、**Firebase プロジェクト `y-filter-systems` を CLOSE しても全機能が動く状態**を最終ゴールとして、設計・チェックリストをまとめる（下記 §7・§8、別紙 `LINE-KAKAO-MIGRATION.md`・`FIREBASE-ZERO-ROADMAP.md`）。
- やっていないこと: `main` へのマージ・Worker デプロイ・本番フラグ ON・Cloudflare シークレット変更・D1/Firebase への書き込み・実メール送信・他ブランチ操作。**既定 `AUTH_CLIENT_V2 = false` のあいだ、本番の動きは 1 つも変わらない**（新設の `/account/id/verify/` は未リンクの新しい画面で、既存の動線には影響しない）。

---

## 1. 変更したファイル

| ファイル | 中身 |
|---|---|
| `_workers/auth/src/worker.js` | `ALLOWED_ORIGINS`（コードの既定リスト）に `https://www.sk-hub.jp`・`https://admin.sk-hub.jp`・`https://kr.sk-hub.jp`・`https://cn.sk-hub.jp`・`https://tw.sk-hub.jp`・`https://eu.sk-hub.jp`・`https://global.sk-hub.jp`・`https://develop.sk-hub.jp` を追加（13 オリジン。`wrangler.jsonc` と同じ並び） |
| `_workers/auth/wrangler.jsonc` | vars `ALLOWED_ORIGINS` に同じ 8 オリジンを追加（`https://sk-hub.jp,https://www.sk-hub.jp,https://account.sk-hub.jp,https://admin.sk-hub.jp,https://support.sk-hub.jp,https://yeorm.sk-hub.jp,https://obang.sk-hub.jp,https://kr.sk-hub.jp,https://cn.sk-hub.jp,https://tw.sk-hub.jp,https://eu.sk-hub.jp,https://global.sk-hub.jp,https://develop.sk-hub.jp`） |
| `_workers/auth/README.md` | CORS 許可オリジンの説明を 13 オリジンに更新 |
| `_workers/auth/test.mjs` | 地域ホストの CORS プリフライト（204/403）・OAuth の `return_to`（地域ホスト可）・`wrangler.jsonc` の `ALLOWED_ORIGINS` が 13 オリジンでコードの既定と一致することの検査を追加 |
| `_build/pages/id-verify.html`（新規） | `/account/id/verify/` の本文（確認中・確認できた・確認できなかった＋確認メール再送フォーム） |
| `_build/build.py` | `pages` に `id-verify.html → account/id/verify/index.html` を追加、`BRAND_SHELL`（`id.css`）と `EXTRA`（`ACCOUNT_CSP` ＋ `/account/id/id-page.js`）に登録。コメントの画面数を更新 |
| `_build/pages/id-reset.html` | 再設定メールのリンク（`?token=…`）用の新しいパスワード入力（`token`）と完了（`token-done`）の状態を追加。左カラムの表示条件に `token token-done` を追加 |
| `_build/pages/id-settings.html` | メールアドレス変更ダイアログに「いまのパスワード（本人の確認）」欄（`data-id-email-cur-field`／`data-id-email-cur-pass`、既定 hidden）を追加 |
| `account/id/verify/index.html`（新規・ビルド生成） | 上記から生成（CSP は `ACCOUNT_CSP`・`auth.sk-hub.jp` を含む） |
| `account/id/reset/index.html`・`account/id/settings/index.html` | 再ビルド（差分は上記の追加部分のみ。`sitemap.xml` は日付差分なので戻した） |
| `account/id/id-page.js` | `initVerify`（`?token=` → 新 Auth `verifyEmail`、エラー別文言、確認メール再送 `resendVerification`）。`initReset` に `?token=` の新パスワード確定（`confirmHubIdPasswordReset` → `POST /auth/password/reset/confirm`）。`initSettings` に `?change_email_token=`（`confirmHubIdEmailChange`）、V2 の新 Auth セッション対応（identity 画面・パスワード変更・メール変更要求にいまのパスワード・削除・手段の有無を `GET /auth/methods` で確認・未対応の「パスワード追加」は準備中の案内）。`initSignup` の V2 対応（hub-id セッションを見ない・再送はメールアドレスで新 Auth へ）。`initUnlinked` の V2 優先表示。ログアウトは V2 で `signOutAccount`（新 Auth と Firebase の両方） |
| `account/account-page.js` | 新 Auth の SK Hub ID ログイン成功後に `watchAccount(render)` で画面を出し直す（`res.viaNewAuth`）。`renderLogins` で新 Auth のセッションは「追加」を準備中にする（解除は `unlinkLogin` の V2 分岐）。`errText` に新 Auth のエラー文言を追加 |
| `assets/hub/account-session.js` | 併用移行の純粋な部品: `NEW_AUTH_LOGIN_KEYS`（google/github/microsoft）・`FIREBASE_KEPT_LOGIN_KEYS`（line/kakao/passkey）・`usesNewAuthLogin`・`isFirebaseKeptLogin`・`hubIdCodeFromAuthError`（新 Auth のエラー → 既存の `sk/hub-id-*` コード）・`needsLegacyHubIdFallback`（未連携のときだけ従来経路へ） |
| `assets/hub/account.js` | V2 を **併用移行**に更新: `signIn` は google/github/microsoft を `redirectToOAuth`（`/auth/:provider/start`）、line/kakao/passkey は従来どおり。`currentUser`/`watchMainAuth`/`watchAccount`/`backgroundSync` は **新 Auth → Firebase の従来セッション**の順で見る（`hybridCurrentUser`・`watchHybridAuth`・`backgroundSyncHybrid`・`backgroundSyncForUser`）。`externalResult` は V2 でも動く（LINE/Kakao の戻り）。`signOutAccount` は V2 で新 Auth と Firebase の両方をログアウト。`signInWithHubId` は V2 で `POST /auth/password/login`、未連携（`not-linked`）のときだけ従来の hub-id（Firebase）経路へ戻す。`createHubId`→`signUp`、`sendHubIdPasswordReset`→`requestPasswordReset`、`resendHubIdVerification`（文字列のとき）→`resendVerification`、`changeHubIdPassword`→`changePassword`、`changeHubIdEmail`→`requestEmailChange`、`confirmHubIdPasswordReset`・`confirmHubIdEmailChange`・`newAuthMethods` を追加、`deleteHubId`→`DELETE /auth/account`、`unlinkLogin`→`DELETE /auth/methods/:provider`、`linkLogin` は V2 の新セッションでは準備中（`sk/hub-id-link-unavailable`）、`confirmIdentity`/`deleteLogin` は V2 の新セッションで `auth_time`（4 分以内）と新 Auth 削除を使う |
| `assets/hub/data-api.js` | V2 の `getAccessToken` を併用移行に: 新 Auth のアクセストークン優先、無ければ **Firebase の ID トークンへフォールバック**（LINE/Kakao 等の従来セッションを data API で締め出さない。`/session/exchange` は呼ばない） |
| `assets/hub/account-session.test.mjs` | 併用移行の純粋関数テスト・V2 の配線（signIn/signInWithHubId/各 SK Hub ID 関数/data-api フォールバック/`id-page.js`・`account-page.js` の新規部分）を追加（100 → 147 checks）。※ 従来の静的検査は `ok()` の引数順が逆で空回りしていたため、引数順を吸収する形に直し、実際に検査されるようにした |
| `assets/hub/auth-client.test.mjs` | 同じく `ok()` の引数順を吸収する形に直し、コメントを除いたコードで静的検査（コメント中の「Firebase」記述で落ちないように）。`data-api.js` の V2 分岐の検査を併用フォールバックに合わせて更新（119 checks） |
| `assets/hub/data-api.test.mjs` | 10 節を併用移行に合わせて更新（V2 でも新 Auth が無ければ Firebase の ID トークンにフォールバック・exchange は呼ばない・どちらも無ければ 401）。141 → 148 checks |
| `_build/account-csp.test.mjs` | 対象ページに `account/id/verify/index.html` を追加＋ verify ページの登録・生成・CSP・`initVerify` の配線検査（33 → 49 checks） |
| `work/sk-hub-phase6-14/DESIGN.md` | この文書 |
| `work/sk-hub-phase6-14/LINE-KAKAO-MIGRATION.md` | LINE / Kakao の実体調査と新 Auth 完全移行の設計（別紙） |
| `work/sk-hub-phase6-14/FIREBASE-ZERO-ROADMAP.md` | Firebase プロジェクト CLOSE までの全チェックリスト（別紙） |

`sitemap.xml` は再ビルドで `lastmod` だけ変わるためコミットに含めない（`git checkout -- sitemap.xml`）。`_build/__pycache__/`・`_build/i18n/missing/` も untracked のまま。`python _build/build.py` の他の出力（`assets/i18n/*.js`・`assets/search-index.json`・既存ページ）は差分なしを確認。

---

## 2. なぜ「併用移行（A案）」なのか（LINE / Kakao の調査結果の要約）

- Google / GitHub と SK Hub ID は、新 Auth（`_workers/auth`）に OAuth 開始・callback・パスワードログイン・サインアップ・メール確認・再設定・変更・セッション管理が既にあり（PR #260・#281・#286・#287）、画面を替えるだけで移せる。
- LINE / Kakao は `api.sk-hub.jp`（Worker `sk-api`）が本人確認して **Firebase のカスタムトークン**を発行する仕組みで、**`sk-api` のソースはこのリポジトリにも手元にも無い**（Cloudflare に 2026-12-05 の版がデプロイ済みのバンドルのみ。`_account-sso-design.md` 12 章）。新 Auth には LINE / Kakao の受け口がまだ無い（PR 6-12 未着手）。
- したがって 6-14 では LINE / Kakao を Firebase のまま残し、**セッション判定を「新 Auth → Firebase の順」**にして共存させる。既存の LINE / Kakao のみの利用者は Firebase のカスタムトークンでそのままログインでき、`data-api` も Firebase ID トークンへフォールバックするので締め出されない。
- LINE / Kakao 自体を新 Auth へ完全移行する具体設計・必要なコンソール作業・シークレット名・移行 SQL は `LINE-KAKAO-MIGRATION.md` にまとめた（**別 PR（6-12 系）で実施**が現実的。理由は同書 §7）。

---

## 3. 併用移行（`AUTH_CLIENT_V2 = true`）の動き

### 3-1. ログインの入口ごとの行き先

| 入口 | V2 での行き先 | 実装 |
|---|---|---|
| Google | 新 Auth `GET /auth/google/start?return_to=<現在の URL>` → callback → Cookie セッション → 元ページへ 302 | `account.js` `signIn()` が `usesNewAuthLogin(key)` で `redirectToOAuth(key, location.href)` |
| GitHub | 同上（`/auth/github/start`） | 同上 |
| Microsoft | 同上（`/auth/microsoft/start`。client_id 未設定のあいだ 503） | 同上（`MICROSOFT_LOGIN=false` のまま） |
| SK Hub ID ログイン | 新 Auth `POST /auth/password/login`（D1 優先・無ければ Firebase で照合して lazy migration） | `signInWithHubId()` の V2 分岐。成功で `{destination:"account", viaNewAuth:true}` → account-page が `watchAccount(render)` |
| SK Hub ID（未連携の人） | 新 Auth が `403 not-linked` → **従来の hub-id（Firebase）ログインにフォールバック**し、`/account/id/` の連携・作成案内へ（従来どおり） | `needsLegacyHubIdFallback(err)` のときだけ下の従来経路へ |
| SK Hub ID サインアップ | 新 Auth `POST /auth/password/signup`（メール確認リンクは `/account/id/verify/?token=…`） | `createHubId()` の V2 分岐 |
| メール確認 | 新設 `/account/id/verify/` → `POST /auth/email/verify`。失敗時は同じ画面で `POST /auth/email/resend` | `id-page.js` `initVerify` |
| PW 再設定（要求） | 新 Auth `POST /auth/password/reset/request`（リンクは `/account/id/reset/?token=…`） | `sendHubIdPasswordReset()` の V2 分岐 |
| PW 再設定（確定） | `/account/id/reset/?token=…` で新しいパスワードを入力 → `POST /auth/password/reset/confirm` | `id-page.js` `initReset` の token 分岐 |
| PW 変更 | 設定画面 → 新 Auth `POST /auth/password/change`（いまのパスワード） | `changeHubIdPassword()` の V2 分岐（`isNewAuthSession` のとき） |
| メール変更 | 設定画面 → `POST /auth/email/change/request`（いまのパスワード欄を表示）→ リンク `/account/id/settings/?change_email_token=…` → `POST /auth/email/change/confirm` | `changeHubIdEmail()`・`confirmHubIdEmailChange()`・`initSettings` |
| アカウント削除（SK Hub ID） | 設定画面 → `DELETE /auth/account`（Auth D1 のデータのみ） | `deleteHubId()` の V2 分岐 |
| LINE / Kakao | **従来どおり** `api.sk-hub.jp` `/auth/start` → `#sk-auth=…` → `/auth/exchange` → Firebase `signInWithCustomToken` | `goExternal`・`externalResult`（V2 でも動くよう戻した） |
| パスキー | 従来どおり `api.sk-hub.jp` の `/passkey/*` → カスタムトークン | `passkeyToken` |
| LIFF | 従来どおり（`signInWithLiff`） | 未変更 |

### 3-2. セッションの判定（新 Auth 優先 → Firebase フォールバック）

- `newAuthCurrentUser()`: `GET /session/me`（アクセストークンはメモリ＋ HttpOnly Cookie `__Host-sk_auth_rt`）。無ければ null。
- `hybridCurrentUser()`: 新 Auth のユーザー → いればそれを返す。いなければ Firebase `onAuthStateChanged` の現在ユーザー（LINE / Kakao / パスキー・切り替え前の Firebase セッション）。
- `watchAccount` → `watchHybridAuth`: ① `externalResult`（LINE / Kakao の戻り交換）を待つ → ② 新 Auth `me()` → いれば `handleAuthUser` → ③ いなければ `watchAuth`（Firebase `onAuthStateChanged` → `handleAuthUser`）。状態判定（acounts 読み込み・ヒント・設定同期・未読）は Firebase と共通の `handleAuthUser`。
- `watchMainAuth`・`backgroundSync` も同じ優先順位。
- `signOutAccount`（V2）: `clearHint`・ローカル掃除・`artichokeSignOut` → `authLogout()`（`POST /session/logout`）→ `signOut(auth)`（Firebase の従来セッションも消す）。
- `data-api.js` `getAccessToken`（V2）: 新 Auth のアクセストークン → 無ければ Firebase ID トークン（`source: "firebase"`）。`/session/exchange` は呼ばない。data 側は dual verify で両方を受け付ける。
- **両方のセッションが残っている場合**（例: 切り替え前に Firebase で Google ログインし、V2 で新 Auth の Google ログインをした）は新 Auth を優先する。ログアウトで両方消える。

### 3-3. SK Hub ID の画面まわり（V2）

- `/account/id/`（未連携の案内）: 新 Auth のセッション（連携済みの SK Hub Account）があるときは main-box（連携済みの案内）を優先し、残っていた hub-id の Firebase セッションで「未連携」画面を出さない。未連携で従来経路（Firebase の hub-id）に入った人は、従来どおりこの画面で作成・連携できる。
- `/account/id/settings/`: 新 Auth のセッションが `hub_id` クレームを持つときは identity 画面（メール変更・パスワード変更・削除・ログアウト）を出す。操作は `account.js` の V2 分岐で新 Auth の API を呼ぶ。Google / GitHub でログインした新 Auth セッションは account 画面（`GET /auth/methods` で password 手段の有無を確認。**パスワードの追加（OAuth だけのアカウントに後から付ける）は新 Auth に API がまだ無いため「準備中」**）。従来の Firebase セッション（LINE / Kakao 等）は従来どおり `linkWithCredential` でパスワード追加できる。
- ログイン手段の**追加**（Google / GitHub / LINE / Kakao をあとからつなぐ）は新 Auth に link API が無いため V2 の新セッションでは「準備中」。**解除**は `DELETE /auth/methods/:provider`（`unlinkLogin` の V2 分岐、最近の再認証が必要）。
- アカウント削除（`/account/`）: `confirmIdentity` は V2 の新セッションでは `auth_time`（4 分以内）で確認。`deleteLogin` は新 Auth の `DELETE /auth/account` を呼ぶ。SK Hub Account の本体は従来どおり `DELETE /me/account`（data API）。

### 3-4. `AUTH_CLIENT_V2 = false`（既定 OFF）では変わらないこと

- `account.js` の V2 分岐はすべて `if (isAuthClientV2())` の内側。OFF では従来の行（Firebase の `onAuthStateChanged`・`ssoSync`・`signInWithPopup`・`signOut(auth)`・従来の SK Hub ID 関数）をそのまま通る。
- `data-api.js` の V2 分岐も OFF では入らない（従来の ①〜④）。
- `id-page.js` の V2 分岐も OFF では入らない（`initVerify` と `?token=` の reset だけは新規で、既存の動線からは開かれない）。
- `_workers/auth` は **ALLOWED_ORIGINS の追加だけ**（CORS 許可オリジンが増えるのみ。認証の挙動は変えない）。deploy はまだしない。

---

## 4. 落とし穴への対応

1. **`/account/id/verify/` の新設**: `_build/pages/id-verify.html` を追加し、`build.py` の `pages`・`BRAND_SHELL`（`id.css`）・`EXTRA`（`ACCOUNT_CSP` ＋ `/account/id/id-page.js`）に登録 → `account/id/verify/index.html` を生成。CSP は `ACCOUNT_CSP`（`connect-src` に `https://auth.sk-hub.jp` あり）。`initVerify` が `?token=` を `verifyEmail`（`POST /auth/email/verify`）に渡し、成否で表示を切り替える。トークンは成功時に URL から消す。失敗時は同じ画面で確認メール再送（`POST /auth/email/resend`、メールアドレス入力）。`account.sk-hub.jp` は `/account/…` をそのまま `sk-hub.jp/account/…` に中継するので、メールのリンク `https://account.sk-hub.jp/account/id/verify/?token=…` で開ける（`_workers/account` の既存挙動）。
2. **`ALLOWED_ORIGINS` の不足**: コードから実測した sk-hub.jp 系のホスト（Worker の route 定義: sk-hub.jp・www・account・admin・support・yeorm・obang・kr・cn・tw・eu・global・develop）のうち、コード既定リストに無かった 8 オリジン（www・admin・地域 5・develop）を `_workers/auth/src/worker.js` と `wrangler.jsonc` の両方に追加。テストで 13 オリジンの一致・地域ホストのプリフライト 204・似た別ホスト/http の 403・地域ホストへの `return_to` 許可を確認。
3. **画面の共存・セッション判定**: §3 のとおり（新 Auth 優先 → Firebase フォールバック、両方ログアウト、data-api フォールバック、未連携 SK Hub ID の従来経路フォールバック、LINE / Kakao の `externalResult` 温存）。フラグは既定 OFF のまま。
4. **`build.py` の差分**: 再ビルドで変わったのは `account/id/reset/index.html`・`account/id/settings/index.html`・新規 `account/id/verify/index.html` だけ。`sitemap.xml` は戻し、`assets/i18n/*.js`・`assets/search-index.json`・他のページに差分なしを `git status` で確認。

---

## 5. テストと結果（2027-01-01・Node v22.12.0）

```
node assets/hub/auth-client.test.mjs                       ALL PASSED (119 checks)
node assets/hub/account-session.test.mjs                   ALL PASSED (147 checks)  ※100→147
node --experimental-sqlite assets/hub/data-api.test.mjs    ALL PASSED (148 checks)  ※141→148
node _build/account-csp.test.mjs                           ALL PASSED (49 checks)   ※33→49
node _workers/auth/test.mjs                                auth claims / auth worker: all tests passed（CORS・return_to・wrangler の新規検査を含む）
node _workers/security-headers.test.mjs                    all tests passed
node assets/newyear.test.mjs / assets/regions.test.mjs     all tests passed
node --experimental-sqlite assets/hub/apps-api.test.mjs    ALL PASSED (207 checks)
node --experimental-sqlite assets/hub/admin-api.test.mjs   ALL PASSED (336 checks)
node assets/hub/artichoke-sso.test.mjs / artichoke-connect.test.mjs  all tests passed
node _workers/sso/test.mjs / _workers/hub-id/test.mjs      all tests passed
cd _workers/auth && npx wrangler deploy --dry-run          成功（Total Upload 120.99 KiB / gzip 24.05 KiB・--dry-run: exiting now.）
node --input-type=module --check（account.js・account-session.js・data-api.js・id-page.js・account-page.js）  OK
```

- `account.js`・`account-page.js`・`id-page.js` は Firebase SDK や https の import を含み Node から実行できないため、V2 の配線はソース検査（`account-session.test.mjs` §2・§4）と純粋関数の実行テスト（`account-session.js`）、生成ページの検査（`account-csp.test.mjs`）で確かめている。
- `auth-client.test.mjs`・`account-session.test.mjs`・`data-api.test.mjs` の `ok()` は呼び出し側の引数順が逆で検査が空回りしている箇所があったため、引数順を吸収するヘルパに直し、コメントを除いたコードで静的検査をするようにした（今回の変更で落ちる検査は新しい実装に合わせて更新）。

---

## 6. 本番切替（マージ・deploy・`AUTH_CLIENT_V2 = true`）の前に残っている確認事項

- [ ] **`_workers/auth` の最新 `main` を deploy**（`cd _workers/auth && npx wrangler deploy`）。今回の ALLOWED_ORIGINS 追加もこのとき反映される。
- [ ] **Google / GitHub の OAuth クライアントに callback URL が登録済みか確認**: `https://auth.sk-hub.jp/auth/google/callback`・`https://auth.sk-hub.jp/auth/github/callback`（開始の 302 は 6-13-A で実測済み。callback は実ログインで要確認）。
- [ ] **`auth_identities` の状態確認**: Google 19 行・GitHub 3 行（distinct `account_uid` 21）。`accounts` 25 行との差 4 件の内訳は下記（LINE / Kakao のみ 3 ＋ 旧 0F8 のみ 1）。LINE / Kakao のみの 3 人は Firebase 併用のままなので 6-14 では締め出さない。**旧 0F8 のみの 1 人は 0F8 切り離し（2026-12-20）以降ログイン手段が無い状態**なので、本人への案内（Google / SK Hub ID での作り直し・連携）を別途検討（`FIREBASE-ZERO-ROADMAP.md` にも記載）。
- [ ] **`RESEND_API_KEY`**: auth 用は 2027-01-01 10:05 に投入済み（`/auth/password/signup` が `400 invalid-request` を返すことを確認）。Resend の送信ドメイン `sk-hub.jp` 検証済みか、実メール到達を確認。
- [ ] **SK Hub ID の新規サインアップ → 確認 → ログインの通し確認**: 新 Auth のサインアップは `auth_credentials(source=signup_pending)` を作るが、**SK Hub Account が無い人には `POST /auth/password/login` が `403 not-linked` を返し、従来の Firebase hub-id フォールバックも Firebase ユーザーが無いため通らない**（新 Auth には「SK Hub ID から SK Hub Account を作る」API がまだ無い）。**V2 を ON にする前に、`/auth/hub-id/create-account` 相当（または hub-id broker の `/create-account` の新 Auth 版）を用意するか、新規サインアップの導線だけ従来の Firebase のまま残すかを決める**（6-16 候補。既存 SK Hub ID ユーザー・既存 Google/GitHub ユーザーは影響なし）。
- [ ] **OAuth callback 失敗時の見え方**: `/auth/:provider/callback` の `403 not-linked` などは現在 JSON をそのまま返す（auth_identities に無い人が Google ボタンを押した場合）。画面に戻す（`return_to` へエラー付きで 302 など）かは別 PR で検討。
- [ ] **リンクの追加とパスワードの追加**（新 Auth に link API が無い）は V2 では「準備中」。必要な機能かを確認（解除・変更・削除は対応済み）。
- [ ] **`admin/ops/app.js`（管理コンソール）と `y-filter/console.js` の Google ログイン**は、独自の Firebase Auth アプリ・独自 CSP・ID トークンを admin API / pickle-bridge / y-filter API に渡しているため、6-14 では触っていない（**6-14-B** で新 Auth のリダイレクト＋新トークンへ。`admin/ops/index.html` の独自 CSP も同時に）。
- [ ] **実アカウントでの確認（V2 を ON にした後）**: Google・GitHub・SK Hub ID パスワードの 3 通りでログイン → ログアウト → 再ログイン、LINE・Kakao のログイン（従来どおり Firebase カスタムトークン）、data API（accounts 読み込み）が LINE・Kakao でも動くこと、確認メールのリンク（`/account/id/verify/`）、パスワード再設定リンク（`/account/id/reset/?token=`）、メール変更リンク（`/account/id/settings/?change_email_token=`）、地域ホスト（kr / cn / tw / eu / global）からの OAuth 開始、iPhone PWA・LINE アプリ内・KakaoTalk 内。
- [ ] ロールバックは `auth-client.js` の `AUTH_CLIENT_V2` を 1 行 `false` に戻すだけ（OFF の経路はすべて残置）。

---

## 7. LINE / Kakao の完全移行についての判断（2027-01-01 10:28 の追加指示への回答）

- 調査の詳細は **`LINE-KAKAO-MIGRATION.md`**。要点:
  - LINE / Kakao のログインは `api.sk-hub.jp`（Worker `sk-api`、ソースは Cloudflare 上のバンドルのみ）が OAuth を処理し、Firebase のカスタムトークン（`skLogin: line|kakao`）を発行している。フロントは `POST /auth/start` → プロバイダ → `https://api.sk-hub.jp/auth/callback/<provider>` → `#sk-auth=<code>` → `POST /auth/exchange` → `signInWithCustomToken`。
  - **マッピングは残っている**: `sk-api` の D1 `logins(provider, sub, uid)` に **line 4 行（4 uid）・kakao 1 行（1 uid）**。うち 2 uid は既存の google/github の `auth_identities` と重複、3 uid は LINE/Kakao のみ。5 uid すべて `accounts` に存在。→ **新 Auth の `auth_identities` へ移せる（SQL で可能。データは失われていない）**。
  - LINE のチャネル ID（2012009401）と Kakao の REST API キー（`70bc7b…`）は `sk-api` の `/auth/start` の応答 URL から確認。既存の callback は `https://api.sk-hub.jp/auth/callback/{line,kakao}`。新 Auth へ移すには **LINE Developers / Kakao Developers で callback URL `https://auth.sk-hub.jp/auth/{line,kakao}/callback` の追加**、**シークレットの移設**（`sk-api` の `LINE_CHANNEL_SECRET`・`KAKAO_CLIENT_SECRET` 相当を `sk-hub-auth` へ。値は出さない）、`_workers/auth` に LINE / Kakao の OIDC プロバイダ実装＋テストが必要。
  - **この PR には実装を入れない**。理由: ①`sk-api` のソースが無く、現行の LINE / Kakao 検証（id_token のクレーム・nonce・scope、LINE の profile 取得の違い）を実物で確かめながら新規実装する必要がある、②コンソール変更・シークレット移設・D1 書き込み（`logins` → `auth_identities`）はこの PR の禁止事項、③6-14 の Google/GitHub/SK Hub ID の切替を壊さず検証を保つため。**別 PR（6-12-B）で実施**（見積: Auth 実装＋テスト L 1〜1.5 日、コンソール・移行・フロント 0.5 日）。
  - 併せて **パスキー**（`sk-api` の `passkeys` 2 行/2 uid）と **LIFF**（`/auth/liff`）も `sk-api` 依存で、Firebase CLOSE には新 Auth への移設が必要（同じく 6-12 系）。

---

## 8. Firebase プロジェクト CLOSE までの道筋

**`FIREBASE-ZERO-ROADMAP.md`** に、Firebase 依存の全棚卸し（Auth の全手段・既存 4 ユーザーの移行元・Firestore／Storage／Functions／Hosting の残存参照・外部リポジトリ `sk-api`・`sy9-k/y-filter`・`office`・`search3958.github.io`・`_windows-logon`・Worker の `FIREBASE_*`/`SA_PRIVATE_KEY`・CSP・コンソール作業・シークレット名・PR 分割順）と、`y-filter-systems` を CLOSE できる条件をチェックリストにした。要約:

1. **6-14（この PR）**: Google / GitHub / SK Hub ID の画面を新 Auth へ（フラグ OFF のまま）。LINE / Kakao / パスキーは Firebase 併用。
2. **6-12-B（新規・次）**: `_workers/auth` に LINE / Kakao OAuth と LIFF 1 回コード、パスキー（WebAuthn）を実装 → `sk-api` の `logins`（line 4・kakao 1）と `passkeys`（2）を `auth_identities` / `auth_passkeys` へ移行 → コンソールの callback URL 追加・シークレット移設 → フロントの LINE / Kakao を新 Auth のリダイレクトへ（`externalResult` 撤去）。
3. **6-15**: `_workers/auth`・`hub-id`・`sso`・`billing`・`support`・`admin`・`pickle-bridge`・`hub-data` の Firebase 検証・`/session/exchange`・`firebase-auth.js`・`firestore.js`・`account-status.js`・`y-filter/firebase-config.js`・`FIREBASE_*`/`SA_*` を撤去。
4. **6-16**: SK Hub ID の未連携サインアップの受け皿（新 Auth でのアカウント作成）と lazy migration の残数対応。
5. **6-17**: `artichoke-adapter` の Firebase 依存除去。**6-18〜6-22**: 匿名認証の置換（`POST /session/device`・Windows ログオン・Y-FILTER 拡張・lyrics）と拡張の別リポジトリ対応。
6. **6-5〜6-10**: 旧分岐・Firestore SDK import・`firebase-config.js` の完全撤去（データはすでに D1、フラグは ON）。
7. **6-23〜6-25**: 規約・文言（「Firebase Authentication が管理」等）・i18n・CSP から Firebase オリジンを削除。
8. **6-27**: 全項目チェック後、Firebase コンソールで Auth/Firestore の停止 → キー失効 → プロジェクト削除（取り消し不可・最後）。
