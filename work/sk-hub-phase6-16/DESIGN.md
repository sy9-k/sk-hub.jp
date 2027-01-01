# Phase 6 PR 6-16: 新 Auth の新規サインアップの受け皿（SK Hub ID → 初回 SK Hub Account 作成）

- 作成: 2027-01-01（PR 6-16）
- 基準: `main` = `e9e057b`（PR #289 6-12-B まで）＋本 PR（OPEN・未マージ）
- 前提: `AUTH_CLIENT_V2 = false` のまま（既定 OFF）。マージ・deploy・フラグ ON・本番 D1 への書き込みはしない。
- 関連: `work/sk-hub-phase6-14/FIREBASE-ZERO-ROADMAP.md` §4 未決 1・`work/sk-hub-phase6-14/DESIGN.md` §6。

## 1. 何が足りなかったか（実コードで確認した穴）

| 経路 | いまの動き（`main`） | 結果 |
|---|---|---|
| SK Hub ID の新規サインアップ | `POST /auth/password/signup` → `POST /auth/email/verify` で `auth_credentials(source = signup, uid = hubid_…)` は作れる | そのあとの `POST /auth/password/login` が `hub_identities` / `accounts` の規則（Firestore の読み取り）で sk_uid を解決するため、**SK Hub Account が無い新規の人には `403 not-linked`（reason: unlinked）**。V2 のフロントはこれで従来の Firebase hub-id に戻るが、Firebase ユーザーは存在しないので `invalid` → 新規サインアップは完了できない |
| 新規サインアップは Firebase を引く | 上の解決が Firestore（SA）を読むため、SA が無い／Firebase を閉じたあとは `503 not-configured` | Firebase なしでログインまで進めない |
| Google / GitHub / LINE / Kakao の未登録ユーザー | `/auth/:provider/callback` が `auth_identities` に無ければ `403 not-linked`（自動で作らない） | **本 PR では未対応（残るブロッカー 6-16-B）** |

## 2. 設計（最小・safe）

新 Auth の新規サインアップ（`source = signup`、メール確認済み）は、**Firebase の対応表も accounts の読み取りも引かずに**、旧 hub-id broker の `/create-account` と同じ規則（`identity_uid == sk_uid`）でセッションを発行する。

1. `POST /auth/password/login`（`_workers/auth/src/worker.js`）
   - 先頭の `503` 条件から `hasFirestoreAccess(env)` を外し、`DB`・署名鍵だけを必須にする。
   - D1 の資格情報がある人：
     - `source = signup / signup_pending`（新 Auth の新規サインアップ）は **SA が無くても** D1 の照合だけで進める。
       - `signup_pending` は従来どおり `403 email-not-verified`（正しいパスワードのときだけ）。
       - `signup` は `identity_uid` を sk_uid にしてセッションを出す。**`new_account: true`** を返す。
         - 同じメールが `auth_identities`（Google など）に**別のアカウント（account_uid が違う行）**として使われていたら `409 link-needed`（二重の SK Hub Account を作らない）。
         - `accounts/{uid}` の行は作らない。クライアント（`account.js`）は `GET /me/account` が `account: null` なら「未登録」として規約同意の画面を出し、同意後に既存の `POST /me/account`（data.sk-hub.jp）で `accounts` の行を作る（**フロントの変更は不要**。すでにある経路のまま）。
     - `source = firebase_lazy`（移行前の SK Hub ID）は従来どおり。SA が無ければ `503 not-configured`、Firestore の規則で `403 not-linked` 等。
   - D1 の資格情報が無い人（Firebase 照合の lazy migration）は従来どおり。
2. `POST /auth/password/signup`・`POST /auth/email/change/request`・`POST /auth/email/change/confirm`（`_workers/auth/src/account-api.js`）
   - メールの重複確認に `auth_identities` のメール（OAuth の対応表）を追加した。Google アカウントに使われているメールで SK Hub ID を新規サインアップしても、資格情報を作らず「登録済み」の知らせだけ送る（`200 { ok: true }`・列挙防止のまま）。
   - メール変更も、新しいメールが `auth_identities` の別アカウントに使われていれば送らない／confirm で `409 email-in-use`（`account_uid` が自分の行は除く）。
3. フロント（既定 OFF の V2 のときだけ意味を持つ）
   - `assets/hub/account-session.js`: `sk/auth-link-needed` → `sk/hub-id-link-needed` の対応を追加。
   - `account/account-page.js`: `sk/hub-id-link-needed` の文言を追加。
4. スキーマ変更・新しいシークレット・新しいバインディング・新しいルートは**無し**（`schema.sql` は変えない。D1 への書き込みもしない）。

### なぜ「ログインでセッションを出す」形にしたか

- 旧 Firebase の流れ（hub-id broker `/create-account` → カスタムトークン uid = identity_uid → うすいセッションで規約同意 → `POST /me/account`）と同じで、クライアントの「未登録 → 規約同意 → アカウント作成」の経路をそのまま使える。新しい画面・新しい API・フロントの切替が要らない。
- `identity_uid == sk_uid` なので、`auth_credentials.uid` とセッションの `sub`（sk_uid）が同じになり、`/auth/password/change`・`/auth/methods`・`DELETE /auth/account` などの既存の突き合わせ（`credential.uid === session.uid`）がそのまま通る。

### 影響しないもの

- 既存の `auth_identities` 27 行（google 19・github 3・line 4・kakao 1）のログイン（OAuth callback）は変えていない。
- 既存の SK Hub ID（`firebase_lazy`）のログイン結果（未連携 403・relink・disabled など）は変えていない。
- `AUTH_CLIENT_V2 = false` のあいだ、フロントは新 Auth のログインを使わない（サーバ側の追加分岐は V2 を ON にしたときだけ使われる）。

## 3. 変更ファイル

| ファイル | 変更 |
|---|---|
| `_workers/auth/src/worker.js` | `handlePasswordLogin` の 6-16 分岐（`signup` の受け皿・`409 link-needed`・`new_account`）・`503` 条件の整理・コメント |
| `_workers/auth/src/identities.js` | `findAuthIdentityByEmail(env, email, { excludeAccountUid })` を追加 |
| `_workers/auth/src/account-api.js` | `emailInUse` と `handleSignup` に `auth_identities` のメール重複確認、`handleEmailChangeConfirm` に `409 email-in-use` |
| `_workers/auth/test.mjs` | 偽 D1 にメール検索の `all()` を追加、6-16 の受け皿テスト（下記） |
| `_workers/auth/README.md` | `/auth/password/login`・`/auth/password/signup`・エラー一覧・必要な環境・テストの記述を更新 |
| `assets/hub/account-session.js` | `sk/auth-link-needed` → `sk/hub-id-link-needed` |
| `assets/hub/account-session.test.mjs` | 上の対応の assert（147 → 148 checks） |
| `account/account-page.js` | `sk/hub-id-link-needed` の文言 |
| `work/sk-hub-phase6-14/FIREBASE-ZERO-ROADMAP.md` | §4 未決 1 に本 PR の状況を追記 |
| `work/sk-hub-phase6-16/DESIGN.md` | この文書 |

## 4. テスト（2027-01-01・Node v22.12.0）

```
node _workers/auth/test.mjs                         auth claims: all tests passed / auth worker: all tests passed
node assets/hub/account-session.test.mjs            ALL PASSED (148 checks) ※147→148
node assets/hub/auth-client.test.mjs                ALL PASSED (119 checks)
node _build/account-csp.test.mjs                    ALL PASSED (49 checks)
node _workers/security-headers.test.mjs             all tests passed
node assets/newyear.test.mjs / regions.test.mjs     all tests passed
node assets/hub/artichoke-sso.test.mjs / artichoke-connect.test.mjs  all tests passed
node _workers/sso/test.mjs / _workers/hub-id/test.mjs  all tests passed
node --experimental-sqlite assets/hub/data-api.test.mjs   ALL PASSED (148 checks)
node --experimental-sqlite assets/hub/apps-api.test.mjs   ALL PASSED (207 checks)
node --experimental-sqlite assets/hub/admin-api.test.mjs  ALL PASSED (336 checks)
cd _workers/auth && wrangler deploy --dry-run       成功（--dry-run: exiting now.）
```

- `_workers/auth/test.mjs` の追加分（Phase 6 PR 6-16 の節）: Firebase・SA の無い環境での サインアップ → メール確認 → ログイン（`uid` が `hubid_…` の identity_uid・`new_account: true`・Firebase の照合を呼ばない・Firestore を引かない）、確認前は `403 email-not-verified`、2 回目も同じ sk_uid で別セッション、誤ったパスワードは 401、`/session/me`・`/auth/methods` がそのセッションで通る、OAuth の対応表にあるメールは サインアップで資格情報を作らない（登録済みの知らせだけ）、ログインは `409 link-needed`（同じ `account_uid` の行は除く）、メール変更の request は対応表にあるメールに送らない、`firebase_lazy` は SA が無いと `503 not-configured` のまま。

## 5. 残る手順（V2 ON まで・Firebase CLOSE まで）

### 5-1. V2 を ON にする前に足りないもの（優先順）

| 順 | 何 | 実測・根拠 | 目安 |
|---|---|---|---|
| 1 | **OAuth 未登録ユーザーの初回アカウント作成（6-16-B）**: `/auth/:provider/callback` は `auth_identities` に無いと `403 not-linked`。V2 ON だと新しい Google / GitHub アカウントの人は SK Hub Account を作れない（既存 27 行の人は影響なし）。案: callback で「メール確認済みの未登録プロフィール」に限り新 sk_uid（例 `sk_…`）を発行 → `auth_identities` に 1 行 → セッション → 規約同意で `POST /me/account`。同じメールが既存アカウントにある場合は作らない（link-needed）。LINE / Kakao はメールを取らないので対象外（別扱い） | `worker.js` の `handleOAuthCallback`（`403 not-linked reason: unlinked`）・テスト 4 手段分 | M（0.5 日）＋実機確認 |
| 2 | **パスキー・LIFF を新 Auth へ（6-12-D）**: パスキーは `api.sk-hub.jp` の `/passkey/*` → Firebase カスタムトークン。`sk-api.passkeys` 2 行（2 uid）を `auth_passkeys` へ、LIFF は `/auth/liff` → 新 Auth の 1 回コードへ | `assets/hub/account.js` `passkeyToken` / `signInWithLiff`、`line/center.js`・`toolbox/shared/line.js` | L（1 日） |
| 3 | **管理コンソール・Y-FILTER コンソールのログイン（6-14-B）**: `admin/ops/app.js`・`y-filter/console.js` が独自 Firebase アプリ（Google ポップアップ）＋独自 CSP＋Firebase ID トークンを admin API / pickle-bridge へ渡している | 2 ファイル＋`admin/ops/index.html` の CSP | M（0.5 日） |
| 4 | **ログイン方法の後付け（リンク API）**: 新 Auth に link API が無く、V2 では「準備中」（`sk/hub-id-link-unavailable`）。既存 Google アカウントに SK Hub ID のパスワードを足す等ができない | `account.js` `linkLogin`、`account-api.js` | M（必要なら） |
| 5 | **実機確認**: 各ログイン手段の実ログイン（LINE / Kakao は callback URL 追加・シークレット投入・`logins` → `auth_identities` 移行まで済み＝残りは実ログインでの確認のみ）。確認メール・再設定・メール変更の到達 | `work/sk-hub-phase6-14/DESIGN.md` §6 | S（0.5 日） |

### 5-2. Firebase CLOSE までに足りないもの（V2 ON のあと）

| 順 | 何 | 実測（2027-01-01 読み取り） | 目安 |
|---|---|---|---|
| A | **`_workers/auth` の Firebase 読み取り撤去（6-15）**: (a) `handlePasswordLogin` の `firebase_lazy` の sk_uid 解決が Firestore 読み（SA を外すと `503 not-configured`）→ hub-data D1 の `hub_identities` / `accounts` へ（`DATA` サービスバインディング＋`INTERNAL_KEY` シークレットを `sk-hub-auth` に追加して `_workers/hub-data/src/data-client.js` 経由、または移行） (b) `/session/refresh`・`/auth/:provider/callback` の `lookupFirebaseAccountByUid`（disabled 確認） (c) `verify.js` の Firebase JWKS・`/session/exchange`・`firebase-auth.js`・`firestore.js`・`account-status.js`・`signup` の Firebase メール照合・vars `FIREBASE_*`/`SA_*` | `_workers/auth/src` 10 ファイルが Firebase/SA を参照 | L（1 日） |
| B | **SK Hub ID の lazy migration の残り**: `auth_credentials` は **0 行**。Firebase 側の SK Hub ID は `hub_identities` **2 行**（うち `accounts` の行が実在するのは 1 行、もう 1 行は `identity_uid == account_uid` のまま `accounts` が無い「作成途中」）。**CLOSE 前にこの 2 人が新 Auth で 1 回ログインしないとパスワードが D1 に移らず、閉鎖後はログインも再設定メールも出せない** | 集計のみ（生の uid は出さない） | 要判断（案内 or 仮 credential 発行で再設定へ） |
| C | **他の Worker の Firebase 検証撤去（6-15）**: `sso`（Firebase ID トークン検証＋SA カスタムトークン署名）・`hub-id`（退役）・`billing`・`support`（`src/auth.js`・`config/developers`）・`admin`（`invite-mail.js`）・`pickle-bridge`・`hub-data`（dual verify の Firebase 分岐・`scripts/etl.mjs`）・`account`/`develop`/`kr`/`yeorm`/`obang` の `SHARED`（`firebase-config.js` 中継） | Worker 15 本のうち 14 本が Firebase/SA を参照 | L（1 日） |
| D | **`artichoke-adapter` の Firebase 除去（6-17）**: `src/firebase.js`（SA トークン・`accounts:lookup`・`signInWithPassword`・`signInWithCustomToken`・Firestore REST）ほか | 10 ファイル | L（1〜2 日） |
| E | **匿名認証の置換（6-18〜6-22）**: Windows ログオン（`_windows-logon/src/common/skhub.cpp` が匿名 `accounts:signUp` → `securetoken` refresh → Firestore `windowsLogons` commit/GET/DELETE、`pc/pc.js` の承認画面）、Y-FILTER 拡張（別リポジトリ `sy9-k/y-filter`: `systems-client.js` が匿名 signUp＋Firestore 直書き、`categories-provider.js`）、lyrics のルーム（`lyrics/room-firebase.js` の `signInAnonymously` → Firestore `karaokeRooms`・退役推奨）。hub-data に `windows_logons` 表はあるが API は未公開（README「匿名 Auth 依存で Phase 6 除外」） | JS の `signInAnonymously` は 1 ファイル、C++ 1 ファイル、別リポジトリ 2 ファイル | 計 3〜5 日 |
| F | **旧分岐・SDK・SW・外部（6-5〜6-10・6-26）**: `firebasejs` import **34 ファイル**（admin 17・assets/hub 3・study/toolbox/line/nagi/view/pc/lyrics/y-filter ほか）、`firebase-config` 参照 **19 ファイル**、SW 9 本の `firestore.googleapis.com` 除外、`y-filter/firebase-config.js`、`sk-api` の `FIREBASE_SA` を止める（ソースは Cloudflare 上のみ） | `git grep` の件数 | 計 1〜2 日 |
| G | **規約・文言・i18n・CSP（6-23〜6-25）**: 5 言語の規約・プライバシー・i18n（`assets/i18n/*`・`_build/i18n/*`）、`ACCOUNT_CSP` ほか 8 ページ、`admin/ops/index.html` の CSP | 30 ファイル前後 | M（1 日）＋承認待ち |
| H | **CLOSE（6-27）**: 最終エクスポート（Auth ユーザー一覧・Firestore 全データ）→ プロバイダ停止 → 鍵失効 → 削除 | — | S（0.5 日・取り消し不可） |

### 5-3. 既存アカウントで判断が要るもの

- **旧 0F8 のみのアカウント 1 件**（2027-01-01 読み取りで再確認）: `accounts` 25 行のうち、`auth_identities` にも `hub_identities` にも無いのは 1 行だけで、`sk-api.logins` の `of8`（4 行のうちの 1 つ）にだけ紐付く。0F8 は 2026-12-20 に切り離し済みなので、いまログイン手段が無い。データは残す。本人への案内（Google / SK Hub ID での作り直し・連携）をどうするかは要判断。
- **`sk-api.logins` の kakao 2 行のうち 1 行**は `accounts` にも `auth_identities` にも無い孤児（移行 SQL は `accounts` に実在する 1 uid だけを移しており、`auth_identities` の kakao 1 行と矛盾しない）。CLOSE 前に消してよいかは要判断（消さなくても CLOSE は可能）。
- **`hub_identities` の 2 行のうち 1 行**は `accounts` の行が無い「作成途中」（`identity_uid == account_uid`）。その人は新 Auth で SK Hub ID ログインすると `403 not-linked reason: create-account` になる（従来どおり）。本 PR の `signup` の受け皿は新 Auth のサインアップだけが対象なので、この行には影響しない。

## 6. ロールバック

- 本 PR は `main` にマージするまで本番に何も起きない（deploy はしない）。マージ後に deploy した場合も、`AUTH_CLIENT_V2 = false` のあいだはフロントは新 Auth のログインを使わず、既存の `firebase_lazy` 経路の挙動は変えていない。戻すときはこの PR の revert（または deploy 前の版を `wrangler deploy`）でよい。
