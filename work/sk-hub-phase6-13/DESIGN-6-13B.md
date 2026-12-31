# Phase 6 PR 6-13-B 設計書 — セッション移行（`account.js` のセッションの源を新 Auth へ・`data-api.js` の ③④ 非通過・`_workers/sso` の互換ブリッジ整理）

- 対象: フロント（`assets/hub/account.js`・`assets/hub/data-api.js`・`assets/hub/auth-client.js`・`assets/hub/account-session.js` 新規）＋ `_workers/sso` のコメント/README、テスト
- ブランチ: `feat/phase6-13b-auth-session`
- ブランチ元: `main` = `6764fd4`（PR #286 / 6-13-A マージ後、2027-01-01 00:43 JST）
- 前提: 6-13-A（`auth-client.js`・`data-api.js` のフラグ分岐・`ACCOUNT_CSP` 修正）は `main` にマージ済み。`AUTH_CLIENT_V2 = false` のまま使う。
- やっていないこと: `main` へのマージ・デプロイ・切替フラグ ON・Cloudflare シークレット変更・本番データ更新・`RESEND_API_KEY` 投入。**既定 `AUTH_CLIENT_V2 = false` のあいだ本番の動きは 1 つも変わらない。**

---

## 1. 変更したファイル

| ファイル | 中身 |
|---|---|
| `assets/hub/auth-client.js` | `isAuthClientV2()`（`AUTH_CLIENT_V2` を読む。既定 `false`）とテスト用の `setAuthClientV2ForTests()` を追加。`resetAuthClientState()` で上書きを消す。`AUTH_CLIENT_V2 = false` の 1 行はそのまま（ロールバックはこの 1 行） |
| `assets/hub/data-api.js` | 6-13-A の `if (AUTH_CLIENT_V2)` を `if (isAuthClientV2())` に。`getAccessToken` は V2 のとき auth-client のトークンだけを返して早期に return（③ `/session/exchange`・④ Firebase ID トークンのフォールバックへ進まない）。`authLogout` も V2 のとき auth-client の `logout()` に任せる。コメント整備（新規行は 3 行程度。③④ のコードは OFF 用に残置） |
| `assets/hub/account-session.js`（新規・約 100 行） | V2 のときのセッションユーザーを作る純粋な関数だけのモジュール（DOM・Firebase・通信なし）。`sessionUserFromMe(meData, { getToken, refresh })` が `GET /session/me` の応答を Firebase User と同じ形（`uid`・`email`・`emailVerified`・`displayName`・`photoURL`・`providerData`・`getIdToken()`・`getIdTokenResult()`・`reload()`）にする。`claimsFromMe()` はアクセストークンと同じクレーム（`hub_id`・`google`（Google かつ未確認でないときだけ）・`skLogin`・`sso`）。`providerData` は `login_provider` から Firebase の providerId へ（`google→google.com`・`hub_id→password`・`github→github.com` など） |
| `assets/hub/account.js` | V2（`isAuthClientV2()`）のときだけ、セッションの源を新 Auth（`auth-client.js` の `me()`・`accessToken()`、ログアウトは `data-api.js` の `authLogout` 経由で auth-client の `logout()`）に切り替える。分岐は `currentUser()`・`watchMainAuth()`・`watchAccount()`・`backgroundSync()`・`signOutAccount()` の 5 つ＋読み込み時の `externalResult`・`redirectResult`。OFF の経路（Firebase の `onAuthStateChanged`・`ssoSync`・`signOut(auth)`・SSO へのログアウト移動）と、新 Auth 未対応の経路（パスキー・LINE・Kakao・LIFF・SK Hub ID・Artichoke）は消さずに残した。状態判定の本体は `handleAuthUser(user, callback)` に切り出して Firebase と V2 で共通にした |
| `assets/hub/auth-client.test.mjs` | フラグ関数（既定 false・上書き・reset）の確認と、`data-api.js` の V2 分岐のソース検査を追加（110→119 checks） |
| `assets/hub/data-api.test.mjs` | 10 節「AUTH_CLIENT_V2 が ON のとき」を追加（113→141 checks）。V2 では auth-client のアクセストークンだけを使い、`firebaseTokenProvider` を呼ばず、`/session/exchange` を呼ばず、refresh 失敗時も Firebase に落ちないこと、401→refresh→1 回だけやり直し、`authLogout` が auth-client の logout だけを通ること |
| `assets/hub/account-session.test.mjs`（新規） | `account-session.js` の実行テスト（セッションユーザーの形・claims・providerData・getIdToken・getIdTokenResult・reload・invite.js の bridged 判定に当たらないこと）と、`account.js` の V2/OFF 分岐・温存経路のソース検査、`data-api.js` の V2 早期 return の位置検査（100 checks） |
| `_workers/sso/src/worker.js`・`_workers/sso/README.md` | **挙動の変更なし（コメント・README のみ）**。6-13-B での位置づけ（互換ブリッジ）を明記。§4 参照 |
| `work/sk-hub-phase6-13/DESIGN-6-13B.md` | この文書 |

`sitemap.xml` は触っていない（再ビルドしていない）。`_build/__pycache__/`・`_build/i18n/missing/` は untracked のままコミットしない。

---

## 2. 既定 OFF（`AUTH_CLIENT_V2 = false`）で本番の動きが変わらない理由

- `isAuthClientV2()` は上書きが無いかぎり `AUTH_CLIENT_V2`（`false`）を返す。上書きは `setAuthClientV2ForTests()` を呼んだテストの中だけで、本番のコードは誰も呼ばない。
- `account.js` の 5 つの分岐はすべて `if (isAuthClientV2())` の内側で、false のときは従来の行をそのまま通る（`currentUser`・`watchMainAuth`・`watchAccount`・`backgroundSync`・`signOutAccount`）。
  - `watchAccount` は OFF では従来どおり `ssoSync()`・`externalResult`・`redirectResult` を待ってから `watchAuth`（`onAuthStateChanged(auth, …)`）へ。`watchAuth` は `handleAuthUser` を呼ぶだけで、中身は 6-13-A までの `watchAuth` と同じ。
  - `signOutAccount` は OFF では従来どおり `clearHint()`→`ssoActive` 判定→`artichokeSignOut`→`authLogout`→`signOut(auth)`→必要なら account へ移動。
- 読み込み時の `externalResult`・`redirectResult` は、OFF では従来どおり IIFE／`getRedirectResult(auth)` が走る（式の形が変わっただけ）。
- `data-api.js` の `getAccessToken`・`authLogout` は OFF では 6-13-A までと同じ行を通る（`isAuthClientV2()` が false を返すだけ）。
- `_workers/sso` は挙動変更なし。

---

## 3. フラグ ON のときの動き（6-14 以降の画面切替の前提）

| 関数 | V2（`isAuthClientV2() === true`）の動き |
|---|---|
| `currentUser()` | `authClientMe()`（`GET /session/me`）→ `sessionUserFromMe()`。Cookie のセッションが無い・失効・通信不可なら `null`（`me()` は必要なら `POST /session/refresh` を Cookie で行う） |
| `watchMainAuth(cb)` | `/session/me` を 1 回確かめて `cb(user \| null)`。戻り値は購読解除の関数（新 Auth には状態変化の通知が無いため） |
| `watchAccount(cb)` | `watchSessionAuth` → `handleAuthUser`（accounts の読み込み・`saveHint`・`syncSettings`・`countUnread` は Firebase のときと同じ）。`ssoSync`（account.sk-hub.jp のトークン→`sso.sk-hub.jp/exchange`→カスタムトークン）はしない |
| `backgroundSync()` | `backgroundSyncV2()`（`/session/me` → `readMyAccount` → `saveHint`・`syncSettings`・`countUnread`） |
| `signOutAccount()` | `clearHint()`・ローカル掃除・`artichokeSignOut` → `authLogout()`（V2 では auth-client の `logout()` が `POST /session/logout` を Cookie 付きで 1 回だけ。手元のセッションも消える）。Firebase の `signOut` と account.sk-hub.jp への移動はしない |
| `externalResult` / `redirectResult` | `Promise.resolve(null)`（Firebase のカスタムトークン交換・リダイレクト結果の読み取りをしない） |

- **SSO は Cookie の共通化でそのまま成立**: 新 Auth のリフレッシュ Cookie `__Host-sk_auth_rt` は `auth.sk-hub.jp` の host-only・`SameSite=Lax`。`sk-hub.jp`・`account.sk-hub.jp`・`yeorm`・`obang` は同じサイト（`sk-hub.jp`）なので、`credentials: "include"` の `POST https://auth.sk-hub.jp/session/refresh` に Cookie が乗る（auth の `ALLOWED_ORIGINS` にこの 5 オリジンは既に入っている）。よって V2 の `account.js` は RP 側でも、account.sk-hub.jp のログインと同じセッションを `/session/me` で見られる。
- 未対応経路の扱い（消していない）: パスキー（`passkeyToken`・`registerPasskey`）・LINE/Kakao（`goExternal`・`externalResult`・`api("/logins")`）・LIFF（`signInWithLiff`）・SK Hub ID（`signInWithHubId`・`createHubId`・`createAccountWithHubId`・`sendHubIdPasswordReset`・`resendHubIdVerification`・`setHubIdPassword`・`changeHubIdPassword`・`changeHubIdEmail`・`deleteHubId`・`watchHubId`・`signInHubIdSession`）・Artichoke（`connectArtichoke`・`signInWithSkCustomToken`）。V2 のあいだこれらを押すと Firebase 側にログインしてしまい新 Auth のセッションにはならない（画面の切替は 6-14、必要なら 6-14 で V2 時は非表示または案内にする）。
- 既知の差（6-14 で吸収）: セッションユーザーは `displayName`・`photoURL` が空（プロフィールは `accounts.profile` から読むので表示は保たれる）、`getRedirectResult` の履歴なし。`api.sk-hub.jp` 系（`/logins` など）は新 Auth のアクセストークンを受け付けないため、V2 では `loadExternalLogins` が空配列に落ちる（例外は握られている）。

---

## 4. `_workers/sso` の整備 — 挙動は変えず「互換ブリッジ」と位置づけ（分離判断）

設計書の 6-13-B には「`_workers/sso` のブリッジを新セッション発行へ（Firebase カスタムトークンを配らない）」とあるが、実装は **コメント・README のみ**（新規の D1 バインディング・署名鍵・エンドポイントは増やさない）とした。

理由:

1. **新 Auth のトークンはすでに受け付けている**: `_workers/sso` は Step 2（`f3aa275`）で dual verify 済みで、`/exchange` は新 Auth のアクセストークン（ES256）を `verifyAnyToken` で確かめ、同じ UID の Firebase カスタムトークンを返す（`login_provider: "google"` かつ `email_verified: true` のときは `google`・`email`・`email_verified` のクレームも載る。テスト済み）。account.sk-hub.jp が V2 に切り替わったあとも、まだ Firebase で動く RP（`AUTH_CLIENT_V2 = false`）へそのままログインを渡せる = 互換ブリッジが既に成立している。
2. **V2 のページは sso.sk-hub.jp を呼ばない**: 新 Auth のセッションは `auth.sk-hub.jp` の Cookie で共通（§3）。V2 の `account.js` は `ssoSync` をしないので、新セッション発行のための別口は要らない。
3. **新セッション発行をここに持つと大きくなる**: 発行には `_workers/auth` の署名鍵（`AUTH_SIGNING_JWK`）と D1（`sk-hub-auth`）が要る。sso Worker に D1 バインディングと署名鍵を二重に持たせるのは、鍵・セッション発行の管理点が増えるだけで安全性・保守性の利点がない。発行は `auth.sk-hub.jp`（`_workers/auth`）の 1 か所のままにする。
4. したがって 6-13-B では `_workers/sso` の **deploy は不要**（コードの挙動は変わらない）。`/exchange` は RP を新 Auth に切り替える 6-15 で役目が終わる（そのとき Firebase カスタムトークンの発行と Firebase の検証を撤去）。

確認: `node _workers/sso/test.mjs` は全 PASS、`cd _workers/sso && wrangler deploy --dry-run` も成功（Upload 21.07 KiB / gzip 6.10 KiB・bindings: DATA・RATE_LIMIT・FIREBASE_API_KEY・FIREBASE_PROJECT・SA_EMAIL）。

---

## 5. テストと結果（2027-01-01・Node v22.12.0）

```bash
node assets/hub/auth-client.test.mjs          # ALL PASSED (119 checks)
node assets/hub/account-session.test.mjs      # ALL PASSED (100 checks)  ← 新規
node --experimental-sqlite assets/hub/data-api.test.mjs   # ALL PASSED (141 checks)
node _build/account-csp.test.mjs              # ALL PASSED (33 checks)
node _workers/security-headers.test.mjs       # all tests passed
node assets/newyear.test.mjs                  # all tests passed
node assets/regions.test.mjs                  # all tests passed
node --experimental-sqlite assets/hub/apps-api.test.mjs   # ALL PASSED (207 checks)
node --experimental-sqlite assets/hub/admin-api.test.mjs  # ALL PASSED (336 checks)
node assets/hub/artichoke-sso.test.mjs        # all tests passed
node assets/hub/artichoke-connect.test.mjs    # all assertions passed
node _workers/auth/test.mjs                   # auth claims / auth worker: all tests passed
node _workers/sso/test.mjs                    # sso worker: all tests passed
cd _workers/sso && wrangler deploy --dry-run  # 成功（--dry-run: exiting now.）
```

- 6-13-A の既存テストのうち、`data-api.js` の import 行を見ていた 1 か所だけ新しい import（`isAuthClientV2`）に合わせて更新（意図は同じ）。
- `account.js` は Firebase SDK を https で import するため Node から実行できない。V2/OFF の分岐はソース検査で、セッションユーザーの変換は `account-session.js` を実体でテストしている。

---

## 6. `auth_identities` の移行状況（2027-01-01・読み取りのみ）

`wrangler d1 execute --remote` で件数だけ確認（データの中身は見ていない。書き込みなし）。

| 項目 | 値 |
|---|---|
| `sk-hub-auth` のテーブル | `auth_credentials`・`auth_email_tokens`・`auth_identities`・`auth_refresh_history`・`auth_sessions`（＋`_cf_KV`）。**`auth_email_tokens` も作成済み**（6-11 の schema は適用済み） |
| `auth_identities` の行数 | **22**（`google` 19・`github` 3）。distinct `account_uid` は **21**（1 人が google と github の 2 行を持つ） |
| 作成・更新時刻 | 全行 `created_at` = `updated_at` = `1798595735` = **2026-12-30 01:55:35 UTC**（1 回の初期化バッチ） |
| `sk-hub-data` の `accounts` 行数 | **25**（参考値） |
| `auth_credentials` | **0**（SK Hub ID のパスワードはまだ誰も lazy migration されていない＝V2 のパスワードログインはまだ本番で使われていない） |
| `auth_sessions` | **16**（Phase 5-E 以降の `/session/exchange` などで発行済みのセッション） |
| `auth_email_tokens`・`auth_refresh_history` | 0・0 |

注意点:

- Google/GitHub の既存ユーザー 21 人ぶんの対応表は 12-30 のバッチで入っている。ただし `accounts` 25 行との差 **4 件**は対応表が無い（SK Hub ID・LINE・Kakao・パスキーだけの人や、アカウント作成が先の古い行など。中身は見ていないので推測）。**対応表が無い人の Google/GitHub ログインは `/auth/:provider/callback` で `403 not-linked`** になるので、V2 に切り替える前に「どのアカウントが対応表に無いか」を `auth_identities` の `account_uid` と `accounts` の突き合わせで確認する（6-14 の前）。
- 12-30 のバッチ以降に作られたアカウント・その後に Google/GitHub を「つないだ」人は、`auth_identities` に入る経路（OAuth callback の自動リンクはしない仕様）を 6-14 で用意するか、ETL をもう一度回す。
- `RESEND_API_KEY` は依然として未投入（6-13-A の実測どおり。今回はシークレットを触っていない）。

---

## 7. 6-14（画面）と本番切替の前に必要な作業

1. 画面の付け替え: `account/account-page.js`・`account/id/id-page.js`・`login/` のログインボタン・サインアップ・パスワード再設定・設定（パスワード変更・メール変更・セッション一覧・ログイン手段・アカウント削除・再認証）を `auth-client.js` の関数へ。`admin/ops/app.js` と `y-filter/console.js` の Google ログインを `/auth/google/start?return_to=…` へ（`admin/ops/index.html` の独自 CSP も）。
2. `/account/id/verify/` を新設（`?token=` を `verifyEmail` に渡す → 続けて `signInWithPassword`）。
3. 地域ホスト（`kr` / `cn` / `tw` / `eu` / `global`、必要なら `develop.sk-hub.jp`）を auth の `ALLOWED_ORIGINS`（`wrangler.jsonc` と `worker.js`）に追加して deploy。**地域ホストはまだ V2 にしない**（それまでは Firebase のまま）。
4. `account.js` が読み込まれるページの CSP `connect-src` に `https://auth.sk-hub.jp` が入っているか確認（`ACCOUNT_CSP` は 6-13-A で修正済み。独自 CSP の画面は個別に確認）。
5. V2 のときの未対応 UI（パスキー・LINE・Kakao・LIFF・SK Hub ID 画面など）を非表示または「準備中」にするか、Firebase のまま残すかを 6-14 で決める。
6. 本番切替の前に: `RESEND_API_KEY` 投入（`cd _workers/auth && npx wrangler secret put RESEND_API_KEY`）・Resend の送信ドメイン確認・Google/GitHub OAuth の redirect URI 確認・`auth_identities` の突き合わせ・`_workers/auth` の最新 `main` を deploy・実ログイン確認（Google/GitHub/パスワードの 3 通り、ログアウト→再ログイン、確認メール、地域ホスト）。
7. `AUTH_CLIENT_V2 = true` は 6-14 の画面切替と同じ PR か、その次の最終スイッチで（1 行でロールバック可能）。

---

## 8. 完了条件との対応

| 依頼 | 対応 |
|---|---|
| 6-13-B の実装（`account.js`・`data-api.js`・`_workers/sso`・必要なら `sso-client.js`） | §1〜§4。`account.js` は 5 関数＋読み込み時の 2 式をフラグで分岐。`data-api.js` は V2 で ③④ へ進まないことをテストで確認。`_workers/sso` は挙動変更なしの互換ブリッジ（コメント・README のみ、分離判断を §4 に明記）。`sso-client.js` は変更不要（ヒント同期はトークンに依存せず、ログアウト時のヒント消去も従来の経路でそろう） |
| 既定 OFF で 1 つも変えない・未対応経路を温存 | §2・§3・`account-session.test.mjs` のソース検査 |
| テスト追加・全 PASS | §5（新規 100 checks・data-api +28・auth-client +9、既存テストすべて PASS） |
| `DESIGN-6-13B.md` 作成（変更ファイル・既定 OFF の安全性・6-14 の作業・`auth_identities` の状況） | この文書（§1・§2・§7・§6） |
| push・OPEN PR（マージ・デプロイ・シークレット・データ更新なし） | PR 本文に記載。ブランチ `feat/phase6-13b-auth-session` |
