# Firebase プロジェクト `y-filter-systems` を CLOSE するための全チェックリスト

- 作成: 2027-01-01（PR 6-14 作業中・読み取り調査のみ。書き込み・デプロイ・シークレット変更なし）
- 最終ゴール（ユーザー指示 2027-01-01 10:32）: **`y-filter-systems`（Firebase プロジェクト）を完全に停止・削除（CLOSE）しても SK Hub の全機能が動く状態**。
- 基準: `main` = `3783d83`（6-13-B まで）＋ 本 PR（6-14・OPEN・未マージ）。関連: `work/sk-hub-phase6/PLAN.md`（PR 6-5〜6-27）・`work/sk-hub-integration-audit/03-auth.md`・`05-risk-checklist.md`・`06-migration-order.md`（2026-12-30 時点）・別紙 `LINE-KAKAO-MIGRATION.md`。
- 前提（完了済み）: データ層（Firestore → D1/KV）は **5-E（2026-12-31）で本番切替済み**。フロントのデータ用フラグはすべて ON（`DATA_API_ENABLED`・`STUDY_DATA_API_ENABLED`・`APPS_DATA_API_ENABLED`・`ADMIN_DATA_API_ENABLED`・`YFILTER_DATA_API_ENABLED` = true）。新 Auth（`auth.sk-hub.jp`）は Google / GitHub OAuth・セッション・SK Hub ID の機能（6-11）まで本番に載っている（6-13 フロントは `AUTH_CLIENT_V2 = false`）。

---

## 1. 残っている Firebase 依存の棚卸し（2027-01-01 時点のコード実測）

### 1-1. Firebase Authentication（ログイン・トークン発行/検証）

| 手段・経路 | いまの実体 | 状態・移行先 |
|---|---|---|
| Google OAuth | Firebase Auth のポップアップ（`account.js`・`admin/ops/app.js`・`y-filter/console.js`） | **6-14 で画面を新 Auth へ**（`AUTH_CLIENT_V2 = true` で有効）。`admin/ops`・`y-filter/console` は 6-14-B。新 Auth `/auth/google/*` は実装済み |
| GitHub OAuth | Firebase Auth のポップアップ | 同上（`/auth/github/*` 実装済み） |
| Microsoft | `MICROSOFT_LOGIN = false`（未使用） | 新 Auth に枠だけ（Azure 登録待ち・任意） |
| SK Hub ID（メール＋パスワード） | Firebase Auth の別アプリ `hub-id`（`hub_id`）＋ broker `hub-id.sk-hub.jp` | **6-14 で画面を新 Auth へ**。パスワードは 6-14 のログインで D1 `auth_credentials` に lazy migration。**未連携の新規サインアップの受け皿は 6-16 で必要**（§4 未決 1） |
| 既存 SK Hub ID のパスワード | Firebase Auth にまだ残る（`auth_credentials` = 0 行。新 Auth でログインした人から順に D1 へ移る） | **6-16**: lazy migration の残数確認（Firebase Auth ユーザー一覧と D1 の突き合わせ）→ 0 になる or 一斉リセット案内 → `firebase-auth.js` の Firebase 照合を撤去 |
| LINE | `api.sk-hub.jp`（`sk-api`）が OAuth → **Firebase カスタムトークン**（`skLogin: line`） | **6-12-B〜C**（別紙 `LINE-KAKAO-MIGRATION.md`）。`logins` に line 4 行（4 uid） |
| Kakao | 同上（`skLogin: kakao`） | 同上。`logins` に kakao 1 行（1 uid） |
| パスキー | `api.sk-hub.jp`（`sk-api`）の `/passkey/*` → Firebase カスタムトークン | **6-12-D**: `_workers/auth` に `auth_passkeys`＋WebAuthn 検証。`sk-api` の `passkeys` 2 行（2 uid）を移行（rpID `sk-hub.jp` 固定） |
| LIFF（LINE ミニアプリ） | `POST api.sk-hub.jp/auth/liff` → Firebase カスタムトークン | **6-12-D**: 新 Auth の LINE 交換口へ（`line/center.js`・`toolbox/shared/line.js`） |
| LINE / Kakao の通知・ボット・返信 | `sk-api` の `/line/*`・`line_notify`・`line_chat`・`line_ai`・`line_contacts`・`LINE_BOT_SECRET` | ログインではない（Messaging API）。**Firebase には依存しない**ので CLOSE 後も `sk-api` のまま残してよい（`FIREBASE_SA` だけ使わなくなる） |
| カスタムトークン（SSO ブリッジ） | `sso.sk-hub.jp`（`_workers/sso`）が Firebase ID トークンを `accounts:lookup` で確かめ、SA でカスタムトークン署名 → RP が `signInWithCustomToken` | **6-15**: 新 Auth のアクセストークン（dual verify 済み）を受けて RP を新セッションへ。`/exchange` の Firebase 検証と署名を撤去 |
| カスタムトークン（SK Hub ID broker） | `hub-id.sk-hub.jp`（`_workers/hub-id`）が Firebase ID トークン（hub-id アプリ）を JWKS で検証 → SA カスタムトークン | **6-15/6-16**: 新 Auth の SK Hub ID に置き換われば不要。Worker の退役も |
| カスタムトークン（Artichoke ブリッジ） | `_workers/artichoke-adapter` の `/v1/shadow/from-firebase`・`/v1/sk/firebase-token`・`signCustomToken`・`accounts:lookup`・`accounts:signInWithPassword`・`projects:accounts:update` | **6-17**: 新 Auth のトークン・セッション・D1 パスワードへ（`assets/hub/artichoke-sso.js`・`artichoke-client.js` も） |
| SSO のログイン引き継ぎ（account.sk-hub.jp → 各サイト） | `assets/hub/sso-client.js`・`sso.js`・`_workers/account` の iframe | 6-14 の新 Auth Cookie 共通化で RP 側は `/session/me` で見られる。6-15 で旧ブリッジ撤去 |
| 匿名認証（Windows ログオン） | `_windows-logon/src/common/skhub.cpp`（匿名 signUp → securetoken refresh → Firestore REST） | **6-18〜6-20**: `POST /session/device` ＋ hub-data の端末 API → クライアント差し替え・実機確認・バイナリ配布（利用者の更新が要る） |
| 匿名認証（lyrics カラオケのルーム） | `lyrics/room-firebase.js`（`signInAnonymously`）→ Firestore `karaokeRooms` | **6-22**: 退役（推奨。ルームは期限切れ・実使用なし）または device トークン化 |
| 端末側（Y-FILTER 拡張） | 別リポジトリ `sy9-k/y-filter`（手元 clone は 2026-12-08 の版）: `background.js`・`systems-client.js` が匿名 Auth＋Firestore 直書き、`systems/firebase.json`・`systems/firestore.rules` を持つ | **6-21**: 最新版の確認 → device トークン＋ data API へ（別リポジトリ・拡張の再配布） |
| 外部サイト（Search3958） | `search3958.github.io` の `sk-login.js` / `sk-store.js`（`assets/hub/sk-login.js` は外部公開） | **6-15/6-26**: 新 Auth へ。使われなくなっていれば退役（6-4 で Search3958 システム連携は退役済み） |
| 管理コンソールのログイン | `admin/ops/app.js` 独自 Firebase アプリ（Google ポップアップ）→ `getIdToken()` を pickle-bridge 等へ | **6-14-B/6-15**: 新 Auth `/auth/google/start` へ。CSP（`admin/ops/index.html`）も |
| Y-FILTER 管理コンソールのログイン | `y-filter/console.js` 独自 Firebase アプリ（Google ポップアップ） | **6-14-B/6-15**: 同上（`y-filter/console.js` は Firestore 旧分岐 27 呼び出しも 6-9 で撤去） |
| 各子アプリの `auth.currentUser` / `getIdToken()` | `account.js` の `auth` を共有（`admin/invites`・`admin/inbox`・`admin/shared/admin.js`・`study/cloud.js`・`plan.js`・`invite.js`・`assets/hub/bridge.js` ほか） | 6-15: `account.js` から Firebase Auth SDK を外す（`sessionUserFromMe` の `getIdToken()` が新 Auth のトークンを返す） |

### 1-2. Firestore・Firebase Storage・Functions・Hosting

| 項目 | 実測（2027-01-01） | CLOSE への影響・作業 |
|---|---|---|
| Firestore の本番データ | **データ層は D1/KV に切替済み**（5-E）。クライアントのデータ用フラグはすべて ON | 参照が残っているのは **旧分岐（ロールバック用）と SDK import**。動いてはいないが SDK を gstatic から落とす・古い分岐が残る。**6-5〜6-10** で削除。**6-27 の前に Firestore の最終エクスポートを取得**してから削除する |
| Firestore を直接読む REST（未ログイン） | `assets/maintenance.js`・`frameworks/check-heavy.js`・`support/contact/contact.js`・`toolbox/naming/index.html`・`assets/hub/plan.js`・`invite.js`・`view/view.js`・`assets/brand/notice-panel.js` などの旧分岐（REST 直読み） | **6-5** で撤去（新 API は 5-A〜5-D で実装済み） |
| Firestore クライアント SDK の import | 34 ファイル（`account/account-page.js`・`assets/hub/account.js`・`assets/hub/invite.js`・`plan.js`・`assets/brand/notice-panel.js`・`dictionary/account.js`・`nagi/account.js`・`line/center.js`・`pc/pc.js`・`view/view.js`・`study/cloud.js`・`study/print.js`・`study/sw.js`・`toolbox/shared/sync-core.js`・`toolbox/timetable/share.js`・`y-filter/console.js`・`y-filter/link/link.js`・`admin/*` 17 ファイル・`lyrics/room-firebase.js`） | **6-6（アカウント・データ系）・6-7（Study）・6-8（admin 17 ファイル）・6-9（y-filter console）・6-10（SW 9 本の `firestore.googleapis.com` 除外）** で旧分岐ごと削除。削除後に「`firebasejs` を import するファイル 0」を確認 |
| `firebase-config.js` | `y-filter/firebase-config.js`（公開の Web 設定）を `account.js`・`admin/ops/app.js`・`y-filter/console.js`・`lyrics/room-firebase.js`・`frameworks/check.js` 等が import。7 Worker の `SHARED`（`_workers/account`・`admin`・`develop`・`kr`・`obang`・`yeorm`・`support`）が `/y-filter/firebase-config.js` を中継 | **6-15** で削除＋`SHARED` から除外（`_workers/*/src/worker.js` の計 7〜10 行） |
| Firebase Storage | 参照なし（`storageBucket` は `_workers/artichoke-adapter/src/handlers/data.js` の Firestore フィールドのみ） | なし |
| Firebase Functions | 参照なし | なし |
| Firebase Hosting | `firebase.json`・`.firebaserc` なし（サイトは GitHub Pages ＋ Workers） | なし。コンソールに Hosting が残っていれば最後に削除 |
| Firestore セキュリティルール | ルールの正本は別リポジトリ `sy9-k/y-filter` の `systems/firestore.rules`。本番ルールはコンソールで追記された版（1,699 行・12-10 時点） | **`firebase deploy --only firestore:rules` は禁止**（減る）。CLOSE までの間もデプロイしない。ルールはもう本番の認可に使われていない（5-E 以降）ので、6-27 の CLOSE と一緒に消える |
| 認証メール（Firebase Auth が送っていた） | 新 Auth は Resend（`RESEND_API_KEY` 投入済み 2027-01-01 10:05）。Firebase のメールテンプレートは 6-14/6-16 で使わなくなる | 新 Auth の実メール到達確認（確認・再設定・メール変更）を 6-14 の実機確認で |

### 1-3. Worker の Firebase 依存（コード・vars・シークレット）

| Worker | 依存の中身 | 関連 PR |
|---|---|---|
| `_workers/auth`（sk-hub-auth） | `verify.js` の Firebase JWKS 検証（dual verify）・`claims.js` の Firebase 分類・`/session/exchange`・`/auth/password/login` の Firebase 照合（`firebase-auth.js`）・Firestore REST 読み（`firestore.js`）・`account-status.js`（`accounts:lookup`）・vars `FIREBASE_PROJECT`・`FIREBASE_API_KEY`・`SA_EMAIL`・secret `SA_PRIVATE_KEY` | **6-15**（検証撤去）＋**6-16**（lazy migration 完了）。それまで 6-14 の SK Hub ID ログインは Firebase 照合と Firestore 読みを使う |
| `_workers/sso` | `accounts:lookup` 検証・SA カスタムトークン署名・Firestore `accounts/{uid}` 読み | **6-15**（`/exchange` は新 Auth トークン → 新セッションへ） |
| `_workers/hub-id` | Firebase JWKS 検証・`accounts:lookup`・Firestore `hub_identities` / `accounts` 読み書き・カスタムトークン署名・vars `FIREBASE_API_KEY`・`FIREBASE_PROJECT`・`SA_EMAIL`・secret `SA_PRIVATE_KEY` | **6-15/6-16**（新 Auth の SK Hub ID に置換後、退役） |
| `_workers/billing` | `accounts:lookup`（ID トークン検証）・Firestore 読み書き（billing 系は 5-E で D1 化済み? 旧分岐残置）・vars `FIREBASE_API_KEY`・`FIREBASE_PROJECT` | **6-15** |
| `_workers/support` | `src/auth.js` の Firebase JWKS 検証・`config/developers` を本人トークンで Firestore GET・var `FIREBASE_PROJECT` | **6-15** |
| `_workers/admin` | `src/invite-mail.js` が ID トークンで Firestore ルールに委譲（`hub_invites` GET） | **6-15** |
| `_workers/pickle-bridge` | Firebase JWKS 検証（メール許可リスト）・var `FIREBASE_PROJECT` | **6-15** |
| `_workers/artichoke-adapter` | `src/firebase.js`（SA トークン・`accounts:lookup`・`accounts:signInWithPassword`・`projects:accounts:update`・`signCustomToken`・Firestore REST）・vars `FIREBASE_API_KEY`・`FIREBASE_PROJECT`・`SA_EMAIL`・secret `SA_PRIVATE_KEY` | **6-17** |
| `_workers/hub-data` | `verifyAnyToken` の dual verify（`auth.js`）・var `FIREBASE_PROJECT`・`scripts/etl.mjs`（Firestore → D1、移行完了後は不要） | **6-15**（dual verify の Firebase 分岐を削除）・ETL は 6-15/6-26 で退役 |
| `_workers/account`・`develop`・`kr`・`yeorm`・`obang` | `SHARED` の `/y-filter/firebase-config.js` 中継だけ | **6-15**（`firebase-config.js` 削除の前に外す） |
| `_workers/status` | `src/targets.js` の監視対象に Firebase 系 URL があるか要確認（`gstatic` 等の表示） | 6-25/6-27 |
| 外部 `sk-api`（api.sk-hub.jp） | secret `FIREBASE_SA` でカスタムトークン署名（＋Firestore 読み）。ソースは Cloudflare 上のバンドルのみ | **6-12-B〜D** で LINE/Kakao/パスキー/LIFF が新 Auth へ移ったあと、`FIREBASE_SA` を使わなくなる。ソースが無いため、バンドルの該当箇所を止めるのはダッシュボード作業（要確認） |

### 1-4. 既存ユーザーの対応表（2027-01-01・読み取りのみ）

| データ | 実測 | 移行先 |
|---|---|---|
| `sk-hub-auth.auth_identities` | google 19 行・github 3 行（distinct `account_uid` 21） | そのまま |
| `sk-hub-data.accounts` | 25 行 | そのまま（uid は変えない） |
| `sk-api.logins` | line 4 行（4 uid）・kakao 1 行（1 uid）・of8 4 行（4 uid、切り離し済み） | line/kakao の 5 行 → `auth_identities`（§LINE-KAKAO §3-2）。2 uid は google/github と重複、3 uid が LINE/Kakao のみ |
| `sk-api.passkeys` | 2 行（2 uid） | 6-12-D で新 Auth へ |
| `sk-hub-data.hub_identities` | 2 行（kind は `hub_id` のみ） | 新 Auth の `auth_credentials` へ lazy migration（6-16） |
| `sk-hub-auth.auth_credentials` | 0 行 | 6-14 の SK Hub ID ログイン・6-16 で増える |
| 対応表が無い `accounts` 4 件 | **LINE/Kakao のみ 3 件 ＋ 旧 0F8 のみ 1 件** | LINE/Kakao 3 件は上記移行で救済。旧 0F8 1 件は §4 未決 2 |
| その他 | `of8_tokens` 4 行（0F8 トークン・切り離し済み）・`sk-hub-auth.auth_sessions` 16 行 | `of8_tokens` は使わない（6-26/6-27 で退役確認） |

### 1-5. フロントの CSP・SW・文言・規約

| 場所 | 残っている Firebase 系の記述 | 関連 PR |
|---|---|---|
| `ACCOUNT_CSP`（`_build/build.py`）と生成 8 ページ（`account/`・`login/`・`account/artichoke-check/`・`account/id/{index,signup,reset,settings,verify}/`） | `script-src` の `www.gstatic.com`・`apis.google.com`、`connect-src` の `*.googleapis.com`・`*.firebaseio.com`・`wss://*.firebaseio.com`・`www.gstatic.com`、`frame-src` の `y-filter-systems.firebaseapp.com`・`accounts.google.com`・`apis.google.com` | **6-25**（ログインが新 Auth だけで動くようになったら削除して再ビルド。CSP を先に削るとログインが壊れる） |
| `admin/ops/index.html` の独自 CSP | `identitytoolkit.googleapis.com`・`securetoken.googleapis.com`・`www.gstatic.com`・`apis.google.com`・`*.firebaseapp.com` | **6-14-B/6-25** |
| Service Worker 9 本（`toolbox/*/sw.js`・`qr-prj/sw.js`） | `firestore.googleapis.com` の除外リスト | **6-10** |
| 文言・i18n（`assets/i18n/{en,ko,zh-CN,zh-TW}.js`・`_build/i18n/*.json`・`_build/pages/*.html`・`support/articles.json`・`domain/index.html`） | 「Firebase Authentication が管理」「Firebase の上で動いています」等 | **6-24** |
| 規約・プライバシー（`policies/docs/*.txt`・`policies/privacy/index.html` ほか 5 言語） | 保存先・委託先としての Firebase の記載 | **6-23**（法的判断・版上げ・再同意） |
| `support/articles.json`・`support/` の記事 | Firebase に触れる記事 | **6-24**（記事の更新。削除はしない） |

### 1-6. 外部リポジトリ・外部クライアント（このリポジトリの外）

| 対象 | Firebase 依存 | 対応 |
|---|---|---|
| `sk-api`（Cloudflare 上のバンドルのみ・`api.sk-hub.jp`） | LINE/Kakao/パスキー/LIFF のカスタムトークン署名（`FIREBASE_SA`）・Firestore 読み | 6-12-B〜D で新 Auth へ移したあと、ログイン系の口を止める（LINE ボット・通知は残す） |
| `sy9-k/y-filter`（Y-FILTER 拡張・`systems/`） | 匿名 Auth・Firestore 直書き・`systems/firebase.json`・`firestore.rules` | 6-21（device トークン＋data API、拡張の再配布） |
| `office`（SK Hub Office デスクトップ版・`bridge.js` の invite op 等） | `assets/hub/bridge.js` が `getIdToken()` を使う | 6-15（新 Auth のトークン）＋配布 |
| `search3958.github.io`（`sk-login.js`・`sk-store.js`） | Firebase カスタムトークンでログイン | 6-15（使っていなければ退役） |
| `_windows-logon` バイナリ（配布済み） | 匿名 Auth・securetoken・Firestore REST | 6-20（新バイナリの配布と旧版の失効猶予） |

---

## 2. 外部コンソール作業・シークレット（キー名のみ。値はこの文書に出さない）

| コンソール / 保管先 | 作業 | 使う PR |
|---|---|---|
| Resend（`sk-hub.jp` 送信ドメイン） | 検証済みの確認。`sk-hub-auth` に `RESEND_API_KEY` 投入済み（2027-01-01 10:05）。実メール到達の確認 | 6-14 の実機確認 |
| Google Cloud / Google Auth Platform（OAuth クライアント「SK Hub Auth (Cloudflare)」） | 承認済みリダイレクト URI に `https://auth.sk-hub.jp/auth/google/callback`（登録済みか確認）。`GOOGLE_OAUTH_CLIENT_ID` は vars、`GOOGLE_OAUTH_CLIENT_SECRET` は `sk-hub-auth` の secret 投入済み | 6-14 確認 |
| GitHub（OAuth App「SK Hub Auth (Cloudflare)」） | callback `https://auth.sk-hub.jp/auth/github/callback` の登録確認。`GITHUB_OAUTH_CLIENT_ID` vars・`GITHUB_OAUTH_CLIENT_SECRET` secret 投入済み | 6-14 確認 |
| LINE Developers（LINE Login チャネル `2012009401`） | Callback URL に `https://auth.sk-hub.jp/auth/line/callback` を追加。シークレットは既存の `LINE_CHANNEL_SECRET` 相当 → `sk-hub-auth` の `LINE_LOGIN_CHANNEL_SECRET` へ（Vault 経由）。LINE ボット用 `LINE_BOT_SECRET` は `sk-api` に残す | 6-12-B/C |
| Kakao Developers（REST API キー `70bc7b…`） | Redirect URI に `https://auth.sk-hub.jp/auth/kakao/callback` を追加。`KAKAO_CLIENT_SECRET` 相当を `sk-hub-auth` へ。OIDC・同意項目（profile_nickname・profile_image）の確認 | 6-12-B/C |
| Microsoft Entra（任意） | `MICROSOFT_OAUTH_CLIENT_ID`・`MICROSOFT_OAUTH_CLIENT_SECRET`（未使用なので必須ではない） | — |
| Cloudflare `sk-hub-auth` の vars/secrets | 既存: `AUTH_SIGNING_JWK`・`SA_PRIVATE_KEY`・`GOOGLE_OAUTH_CLIENT_SECRET`・`GITHUB_OAUTH_CLIENT_SECRET`・`RESEND_API_KEY`（投入済み）。追加: `LINE_LOGIN_CHANNEL_SECRET`・`KAKAO_CLIENT_SECRET`。やがて不要: `SA_PRIVATE_KEY`・`FIREBASE_API_KEY`・`FIREBASE_PROJECT`・`SA_EMAIL` | 6-12-B／6-15 |
| Cloudflare 各 Worker（`sso`・`hub-id`・`billing`・`support`・`admin`・`pickle-bridge`・`artichoke-adapter`・`hub-data`・`account`・`develop`・`kr`・`yeorm`・`obang`） | `FIREBASE_PROJECT`・`FIREBASE_API_KEY`・`SA_EMAIL`・`SA_PRIVATE_KEY`・`FIREBASE_SERVICE_ACCOUNT_JSON` を 6-15/6-17 の deploy で外す | 6-15/6-17 |
| Cloudflare `sk-api` | ログイン系の口（LINE/Kakao/パスキー/LIFF/`/logins`）を止める。`FIREBASE_SA` が不要になる（`RESEND_API_KEY`・`LINE_BOT_SECRET`・`OF8_TOKEN_KEY_V1` は別機能の確認） | 6-12-C/D 後 |
| Firebase コンソール（`y-filter-systems`） | 6-27: ① 最終エクスポート（Auth ユーザー一覧・Firestore 全データ）を保管 ② Auth のプロバイダ停止・API キー制限/失効 ③ Firestore・Storage・Hosting・Functions の停止 ④ サービスアカウント鍵の失効 ⑤ プロジェクト削除（取り消し不可） | 6-27（最後） |
| Firebase プロジェクトの API キー・SA | `FIREBASE_API_KEY`（公開 Web キー `AIzaSy…`）・`SA_EMAIL`（`firebase-adminsdk-fbsvc@y-filter-systems.iam.gserviceaccount.com`）・`SA_PRIVATE_KEY`（Vault の名前付きシークレット） | 6-15 以降に失効 |

---

## 3. CLOSE までの最短ルート（PR 順・依存関係つき）

```
[済] 5-E データ切替（D1/KV）
[済] 6-11 新 Auth 機能（+ #281）
[済] 6-13-A/B フロント認証クライアント・セッション（AUTH_CLIENT_V2=false）
 → 6-14（この PR）Google/GitHub/SK Hub ID の画面を新 Auth へ（フラグ OFF）
 → 6-12-B/C LINE・Kakao を新 Auth へ（OAuth 実装・logins 移行・コンソール・シークレット） ★Firebase Auth 依存の最後の大物
 → 6-12-D パスキー・LIFF を新 Auth へ
 → 6-16 SK Hub ID の未連携サインアップの受け皿＋lazy migration 完了（Firebase 照合を撤去）
 → [ゲート: AUTH_CLIENT_V2 = true で全ログイン手段が新 Auth だけで動く実機確認]
 → 6-15 Firebase 検証の撤去（auth・sso・hub-id 退役・billing・support・admin・pickle-bridge・hub-data・firebase-config.js 削除）
 → 6-17 artichoke-adapter の Firebase 除去
 → 6-18〜6-22 匿名系（device トークン・Windows ログオン・Y-FILTER 拡張・lyrics 退役）
 → 6-5〜6-10 旧分岐・Firestore SDK import・SW 除外・firebase-config.js の残りを撤去
 → 6-23〜6-25 規約・i18n 文言・CSP から Firebase を削除
 → [ゲート: リポジトリの grep で Firebase 参照ゼロ（設計メモ・履歴を除く）＋全機能確認]
 → 6-27 Firebase プロジェクト CLOSE（エクスポート→停止→鍵失効→削除）
```

| 順 | PR | 内容 | 見積 | 依存 |
|---|---|---|---|---|
| 1 | **6-14**（この PR・OPEN） | Google/GitHub/SK Hub ID の画面切替（併用移行）・`/account/id/verify/`・ALLOWED_ORIGINS | — | 6-13 |
| 2 | **6-14-B** | `admin/ops/app.js`・`y-filter/console.js` のログインを新 Auth へ（独自 CSP も） | M（0.5 日） | 6-14 |
| 3 | **6-12-B** | `_workers/auth` に LINE / Kakao OAuth（`oauth.js`・ルート・vars・テスト）。`auth_identities` の provider 拡張 | L（1〜1.5 日） | 6-11 |
| 4 | **6-12-C** | `sk-api.logins`（line 4・kakao 1）→ `auth_identities` 移行、コンソールの callback 追加、シークレット移設、フロントを新 Auth リダイレクトへ（`externalResult` 撤去）、実ログイン確認 | M〜L（0.5〜1 日） | 6-12-B |
| 5 | **6-12-D** | パスキー（WebAuthn・`auth_passkeys`・`passkeys` 2 行移行）・LIFF を新 Auth へ | L（1 日） | 6-12-B |
| 6 | **6-16** | SK Hub ID の未連携サインアップの受け皿（新 Auth でのアカウント作成 or サインアップだけ従来維持の判断）・lazy migration 完了・`hub-id` Worker 退役 | M（0.5〜1 日） | 6-14 |
| 7 | **6-15** | Firebase 検証の撤去（`_workers/auth` の Firebase 分岐・`/session/exchange`・`firebase-auth.js`・`firestore.js`・`account-status.js`、`sso`／`hub-id`／`billing`／`support`／`admin`／`pickle-bridge`／`hub-data` の dual verify、`firebase-config.js`、`FIREBASE_*`/`SA_*`） | L（1 日） | ゲート B（全手段が新 Auth で動く） |
| 8 | **6-17** | `artichoke-adapter` の Firebase 除去 | L（1〜2 日） | 6-15 |
| 9 | **6-18〜6-22** | `POST /session/device` → Windows ログオン（`_windows-logon` の C++・配布）・Y-FILTER 拡張（別リポジトリ）・lyrics 退役 | 各 M〜L（計 3〜5 日） | 6-15 |
| 10 | **6-5〜6-10** | 旧分岐・Firestore SDK import（34 ファイル）・SW 9 本・`firebase-config.js` の残りを削除 | 計 L（1〜2 日） | 6-15 |
| 11 | **6-23〜6-25** | 規約改定（法務判断・再同意）・i18n/文言・CSP 整理 | M（1 日）＋承認待ち | 6-14/6-15 |
| 12 | **6-26** | ドキュメント・設計メモの掃除（任意） | S | — |
| 13 | **6-27** | Firebase コンソールで CLOSE（エクスポート→停止→鍵失効→削除） | S（0.5 日・取り消し不可） | ゲート C（参照ゼロ・全機能確認） |

**最短の目安**: 認証系（6-14-B・6-12-B〜D・6-16・6-15・6-17）で約 5〜7 日、匿名系（6-18〜6-22）で 3〜5 日、掃除・規約・CSP で 2〜3 日。**合計およそ 10〜15 作業日**（外部配布・コンソール承認・規約の再同意待ちは別枠）。6-12-B〜D と 6-15 の一部は並行可能。

---

## 4. 未決事項（CLOSE の前に決めること）

1. **SK Hub ID の新規サインアップの受け皿（6-16）**: 新 Auth の `POST /auth/password/signup` は `auth_credentials` を作るが SK Hub Account を作る API が無い。確認後の `POST /auth/password/login` は `403 not-linked` になり、従来の Firebase `hub-id` フォールバックも Firebase ユーザーが無いので通らない。**既存の SK Hub ID・Google/GitHub ユーザーには影響しないが、新規サインアップだけは 6-16 の API（`POST /auth/hub-id/create-account` 相当）が要る**。それまで V2 を ON にする場合は、サインアップ画面だけ従来の Firebase のまま残す選択肢もある（要判断）。
   - **2027-01-01・PR 6-16 で SK Hub ID 分を実装（OPEN・未マージ）**: `POST /auth/password/login` が `source = signup` の新規サインアップに Firebase を引かずに `identity_uid` を sk_uid としてセッションを出し（`new_account: true`）、規約同意と `POST /me/account` は既存のクライアント経路のまま。同じメールが `auth_identities` の別アカウントにあるときは `409 link-needed`。詳細と残りは `work/sk-hub-phase6-16/DESIGN.md`。**Google / GitHub / LINE / Kakao の未登録ユーザーの初回作成（6-16-B）は未対応**。
   - **2027-01-01・PR 6-16-B で Google / GitHub の未登録ユーザーの初回アカウント作成も実装（PR 6-16 の上に stacked・OPEN・未マージ）**: `GET /auth/:provider/callback` が、Google / GitHub のメール確認済みの未登録プロフィールに限り `sk_…` の sk_uid を発行して `auth_identities` に 1 行足し、セッションを出す（規約同意と `POST /me/account` は既存のクライアント経路のまま）。同じメールが別アカウントに既にあれば作らず `#sk-auth-error=link-needed` で戻す。LINE / Kakao / Microsoft とメール未確認は従来どおり `403 not-linked` / `403 email-not-verified`。詳細は `work/sk-hub-phase6-16-b/DESIGN.md`。
2. **旧 0F8 のみのアカウント 1 件**: `accounts` にあり、google/github の `auth_identities` にも `sk-api.logins` の line/kakao にも無い。0F8 は 2026-12-20 に切り離し済みなので、この人はいまログイン手段が無い。本人への案内（Google or SK Hub ID での再作成/連携）をどうするか決める（データは残す）。
3. **LINE / Kakao の `logins.sub` と新 Auth の ID トークン `sub` の一致確認**: 6-12-C の移行前に、実際にログインして 1 件ずつ突き合わせる（LINE は `U`+32 hex の 33 文字、Kakao は数字 10 桁で形式は一致）。
4. **`sk-api` のソースが無い問題**: LINE ボット・通知・パスキー・LIFF が含まれる。ログイン系だけを止めても、`sk-api` のバンドルは残る（Firebase を使わなければ CLOSE は可能）。将来 `sk-api` を触る必要が出たら、先に Cloudflare ダッシュボードから現行バンドルを取得・保存する（`_account-sso-design.md` 12 章の 2 箇所の修正を忘れない）。
5. **`sk-admin` の壊れた `RESEND_API_KEY`**: auth 用とは別。CLOSE とは無関係だが、既存の壊れたシークレットには触らない方針のまま。
6. **Firestore の最終エクスポート**: 6-27 の前に必ず取得（Auth ユーザー一覧と Firestore 全データ）。取ってから削除する。

---

## 5. CLOSE 前の最終確認チェックリスト（ゲート C）

- [ ] `grep -rn "firebasejs\|gstatic\.com/firebasejs\|firebase-config\|identitytoolkit\|securetoken\|firebaseapp\.com\|firestore\.googleapis\.com\|SA_PRIVATE_KEY\|FIREBASE_PROJECT\|FIREBASE_API_KEY"` が、コード・設定・CSP・SW・公開文言から 0 件（設計メモ・`work/`・テストのモックは除く）
- [ ] `firebase-config.js` が削除され、全 Worker の `SHARED` から外れている
- [ ] `_workers/*` に `FIREBASE_*`・`SA_EMAIL`・`SA_PRIVATE_KEY` の vars/secrets が無い（deploy 済みの Worker のシークレットも削除）
- [ ] ログイン: Google・GitHub・SK Hub ID（新規/既存/再設定/変更）・LINE・Kakao・パスキー・LIFF・SSO 引き継ぎ・Artichoke 接続が全部新 Auth だけで動く
- [ ] データ: accounts・Study・Toolbox 同期・時間割・MALU・Nagi・view・Y-FILTER コンソール・管理画面 18 画面・決済 webhook が data.sk-hub.jp だけで動く（Firestore の読み書き 0）
- [ ] 匿名系: Windows ログオン（新バイナリ・`pc/`）・Y-FILTER 拡張（新バージョン）・lyrics（退役済み）が動く
- [ ] 外部: Search3958（sk-login/sk-store）・office デスクトップ・配布済み `_windows-logon` の旧版の扱いが決まっている
- [ ] CSP: 8 ページ＋`admin/ops` のコンソールに Firebase 系の CSP 違反エラーが 0（6-25 後）
- [ ] 文言・規約: 5 言語の規約・プライバシー・記事・i18n に Firebase の記載が無い（6-23・6-24 後）
- [ ] バックアップ: Auth ユーザー一覧・Firestore エクスポート・`sk-api` D1 の `logins`/`passkeys` を保管
- [ ] 並行稼働: 新 Auth 切替から最低 7 日（推奨 14 日）無事故（PLAN のゲート A と同じ考え方）

**CLOSE 手順（6-27・取り消し不可）**: ① 上記チェックリスト完了 → ② Firebase コンソールで最終エクスポート → ③ Authentication のプロバイダを無効化 → ④ Firestore のアクセスを停止（30 日後に削除） → ⑤ サービスアカウント鍵・API キーを失効 → ⑥ プロジェクト `y-filter-systems` を削除 → ⑦ `gcloud auth` 等のローカル認証情報を整理。
