# SK Hub ID（認証レイヤー）× SK Hub Account（本体）2層運用の設計

`_` で始まるので GitHub Pages には公開されない。2026-12-20。実装前の設計メモ（Phase 1 の土台は `_workers/hub-id/`、画面のモックアップは `_mockups/sk-hub-id/`。どちらも本番のどこからも読んでいない・deploy もしない）。
関連: [`_account-sso-design.md`](./_account-sso-design.md)（account.sk-hub.jp のログイン引き継ぎ）、[`_workers/sso/README.md`](./_workers/sso/README.md)。

## 0. 方針（2026-12-20 の SK の指示を含む）

1. **SK Hub ID を独自の認証レイヤー（ログイン入口）として新しく作る**。メールアドレス＋パスワードの資格情報の保管・確認は**既存の Firebase Authentication（`y-filter-systems`）に任せる**。SK は自前でパスワードを保存しない。
2. **SK Hub Account（`accounts/{sk_uid}`）はデータ・プラン・権限の本体のまま**。最初は「SK Hub ID（認証）→ SK Hub Account（本体）」の2層に分けて運用し、**いずれ完全統合**する（完全統合時にデータ移行がほぼゼロで済む形にしておく）。
3. **0F8 アカウントとの連携は切る**（2026-12-20 15:19 の追加）。いま本番の「SK Hub ID」として出ているのは Search3958 の 0F8 アカウントのこと。これは切り離し、名前「SK Hub ID」を今回の独自レイヤーに使う。
   - **Sentaro 系の連携・アプリ（記録メモ・SaeTab 7・ZhiSight 統計・Zhibox 要約、Toolbox 経由の記録メモ同期など、SK Hub 経由で動いているもの）は切らない**。2 章で「切るもの／残すもの」を分ける。
4. **ログイン画面は1つに統合し、「SNS・パスキー」と「SK Hub ID」の2タブに分ける**（2026-12-20 15:31 の SK の指示「ログイン画面は統合したい。」と追加指示「ログイン画面は SNS パスキーと ID でたぶでわけるかたちにしてほしい」）。既存の SK Hub Account ログイン画面（`acct-ltabs` の2タブ）の見た目・構成をそのまま活かし、**0F8 の iframe・ボタン・注記は切り離す**。
   - タブ1「**SNS・パスキー**」: Google・GitHub・LINE・Kakao・パスキー（0F8 の記載なし）。
   - タブ2「**SK Hub ID**」: 新 **SK Hub ID（メール＋パスワード：Firebase Auth）** のフォーム・「お忘れですか？」・「SK Hub ID でログイン」・「SK Hub ID を新規作成」リンク・ログイン後の遷移注記（連携済み → SK Hub Account／未連携 → SK Hub ID）。0F8 の iframe・注記は完全になくす。
   - 別 URL `id.sk-hub.jp` のログイン画面は廃止／統合へ整理する。
   - **設定（管理）画面は別々のまま維持**する（SK Hub ID の設定画面：メール・パスワード・パスキー・連携 SK Hub Account・セッション／SK Hub Account の設定画面：プロフィール・プラン・サービス接続）。
   - これは 15:19 の追加「SK Hub Account と SK Hub ID の画面・ログイン画面は完全に分ける」のうち、**ログイン画面の分離だけを上書き**するもの（0F8 切り離し・設定画面の分離はそのまま）。
5. **統合ログイン後の遷移**（2026-12-20 15:33 の追加指示）: SK Hub ID でログインしたとき、**SK Hub Account に連携済み → SK Hub Account の画面**、**未連携 → SK Hub ID の画面（連携の案内を含む）** を表示する。連携済みの人は、SK Hub Account の「サインインとセキュリティ」内の「**SK Hub ID のセキュリティ**」から SK Hub ID の画面へアクセスできる（3.3）。
6. **今回は本番変更ゼロ**（マージ・デプロイ・Firestore ルール公開はしない）。ドラフト PR・設計・土台モジュール・画面モック・スクリーンショットまで。

---

## 1. 現行アーキテクチャの事実（2026-12-20 時点の実コードで確認）

### 1.1 ドメイン・Worker・ファイルの役割

| もの | 実体 | 役割 |
|---|---|---|
| `sk-hub.jp` | GitHub Pages（このリポジトリ） | サイト本体。`/account/`・`/login/` のページ本体もここにある |
| `account.sk-hub.jp` | Worker `sk-account`（`_workers/account/src/worker.js`、77行） | `sk-hub.jp/account/` を毎回取りに行って返す中継役。HTML には `Content-Security-Policy: frame-ancestors 'none'`（`/assets/hub/sso.html` だけ `frame-ancestors https://sk-hub.jp https://yeorm.sk-hub.jp https://obang.sk-hub.jp`）、`X-Robots-Tag: noindex`、Cloudflare キャッシュ60秒。`sk-hub.jp/account/` からの転送は `_workers/kr` 側の `ACCOUNT_SUBDOMAIN`（現在 `"1"`） |
| `sso.sk-hub.jp` | Worker `sk-sso`（`_workers/sso/src/worker.js`、208行） | `POST /exchange`: account.sk-hub.jp の Firebase ID トークンを Firebase（Identity Toolkit `accounts:lookup`）に確かめてもらい、同じ UID の**カスタムトークン（RS256・1時間・`claims: { sso: true }`）**を返す。`POST /grant`: account.sk-hub.jp からのポップアップ用に、外部 RP（`https://search3958.github.io`）へ渡すカスタムトークン（`{ sso: true, rp, service? }`）。`GET /health`。許可 Origin は sk-hub.jp・yeorm・obang。サービスアカウント（`SA_EMAIL`、シークレット `SA_PRIVATE_KEY`）で Firestore REST の `accounts/{uid}` を読む。IP ごと 30回/分のレート制限 |
| `api.sk-hub.jp` | Worker `sk-api`（**ソースはこのリポジトリにも手元にもない**。Cloudflare に deploy 済みのバンドルのみ。`_account-sso-design.md` 12章にダッシュボード直編集の記録） | LINE・Kakao・パスキー・0F8 の本人確認とカスタムトークン発行、`/logins`（連携一覧）、`/auth/0f8/*`、`/passkey/*`、`/line/*` ほか |
| `sk-hub.jp/login/` | `login/index.html`（672行。`<html data-account-home="/login/">`） | iPhone・iPad と iPhone のホーム画面 PWA（standalone）用の**同一オリジン完結ログインページ**。別ホスト `account.sk-hub.jp` の iframe から保存場所を読めない iOS では、ここでログインを完結させる（`sso-client.js` の `ssoActive()` が iOS・PWA・/login/ 自身を除外） |
| `sk-hub.jp/account/` | `account/index.html` + `account/account-page.js`（1834行）+ `account/account-brand.js` | アカウントのページ本体（ログイン・新規登録・サインインとセキュリティ・サービス接続・プラン・設定・データのダウンロード/削除）。account.sk-hub.jp でも中身は同じコード |
| 共通クライアント | `assets/hub/account.js`（968行）、`assets/hub/sso-client.js`（147行）、`assets/hub/sso.js`、`assets/hub/sk-login.js`、`assets/hub/invite.js` | Firebase Auth / Firestore のクライアント処理、ログイン引き継ぎ、外部サイト（Search3958）用ログイン SDK、招待制の判定 |
| regional | `_workers/kr`（`sk-kr`、`_workers/kr/wrangler.jsonc`） | `sk-hub.jp/account/*` の route を持ち、`ACCOUNT_SUBDOMAIN = "1"` のとき `/account/` → `https://account.sk-hub.jp/` へ 302。地域版は PR #202 でサブドメインから `/kr/` などのパスに移行済み |

### 1.2 Firebase

- プロジェクト: **`y-filter-systems`**（`y-filter/firebase-config.js`）
  - `apiKey: AIzaSyB4gqzPEPyP0NrEJw33-OTAxUrF48MmiuI`（公開前提の Web キー）
  - `authDomain: y-filter-systems.firebaseapp.com`
  - `appId: 1:70230546608:web:530ff4609b3fba94cbc375`
- Authentication: Google・GitHub・Microsoft（フラグは今 `false`）は Firebase Auth の popup/redirect。LINE・Kakao・パスキー・0F8 は `api.sk-hub.jp` が本人確認して**カスタムトークン**で `signInWithCustomToken`。
- Firestore: `accounts/{uid}` が SK Hub Account の本体。ルールは別リポジトリ `sy9-k/y-filter` の `systems/firestore.rules`（2026-12-20 の `origin/main` で 1,187行）。**本番のルールは 2026-12-10 16:31 時点で 1,699行**（コンソールで `accounts/{uid}/search3958/{app}/items`・`config/billing`・`hub_billing_events` 等を追記したため）で、リポジトリとずれている。**当分 `firebase deploy --only firestore:rules` は禁止**（減る）。

### 1.3 ログイン手段（`LOGIN_PROVIDERS`、`assets/hub/account.js` 213〜234行）

| key | 表示名 | 実体 |
|---|---|---|
| `google` | Google | Firebase Auth（`google.com`） |
| `github` | GitHub | Firebase Auth（`github.com`） |
| `microsoft` | Microsoft | Firebase Auth（フラグ `false`） |
| `line` | LINE | `sk-api` の `/auth/start` → `/auth/exchange`（`sign_in_provider: custom`、`skLogin: line`） |
| `kakao` | Kakao | 同上（`skLogin: kakao`） |
| `passkey` | パスキー | `sk-api` の `/passkey/*`（公開鍵だけ保存）→ カスタムトークン（`skLogin: passkey`） |
| `of8` | **SK Hub ID**（〜2026-12-20） | **Search3958 の 0F8 アカウント**。`search3958.github.io` のログイン画面をポップアップ/iframe（`?embed=1`）で開き、`sk-api` の `/auth/0f8/signin` が 0F8 に問い合わせて確認 → カスタムトークン。`account/index.html` では「SNS・パスキー」「SK Hub ID」の2タブに分かれ、SK Hub ID タブは `data-acct-of8-frame` の iframe に `window.OF8Account.loginEmbedded(frame)` で埋め込む（`account/account-brand.js`）。パスワードを忘れると再設定できない（画面にも明記） |

**現行の「SK Hub ID」は 0F8 アカウントのブランド名**であって、SK が独自に持つ認証レイヤーではない。この名前は次の公開ページにも出ている:
`/press/0f8-sk-hub-id/`（共同リリース・2026-12-06）、`/sk-hub-systems/account/`（「0F8 アカウントは SK Hub ID になりました」）、`/sk-hub-systems/`（「SK Hub ID（旧 0F8 アカウント）」）、`/press/brand-renewal/`（「『SK Hub ID』の名前は、そのまま使います」）、`account/index.html` のタブ・注記、`account/account-page.js` のエラー文言、`assets/hub/account.js` の `LOGIN_PROVIDERS.of8.name`、`support/support.js`・`assets/site.js`・i18n 辞書。0F8 を切って「SK Hub ID」の名前を今回の独自レイヤーに使うため、これらの文言・案内の整理が別途必要（2.4）。

### 1.4 ログイン引き継ぎ（SSO）の流れ

```
[sk-hub.jp のページ（Google 以外のブラウザ）]
  assets/hub/sso-client.js の ssoActive()
    ・SSO_ENABLED=true、iOS でない、standalone PWA でない、/login/ でない、許可オリジン
  ① 非表示 iframe で https://account.sk-hub.jp/assets/hub/sso.html を開く
  ② postMessage { sk:"sso", id, op:"session" }（応答は 2.5 秒タイムアウト）
     account.sk-hub.jp 側の sso.js が Firebase の本物のセッションから
     { uid, token(IDトークン), email, emailVerified, providers } を返す
  ③ assets/hub/account.js の ssoSyncRun() が
     POST https://sso.sk-hub.jp/exchange（Authorization: Bearer <IDトークン>）
  ④ sk-sso が ID トークンを確かめ accounts/{uid} の存在を確認 → 同じ UID のカスタムトークン
  ⑤ sk-hub.jp 側で signInWithCustomToken（写しのセッション）。localStorage skhub_sso="1"
ヘッダーだけのページは sso-client.js の ssoHeaderSync() が op:"hint"（トークンなし）で表示だけそろえる
ログアウトは account.sk-hub.jp/?signout=1&next=… に移して本物のセッションを消す
```

- iOS（Safari タブ含む）と iPhone PWA では `ssoActive()` が false になり、`/login/`（同一オリジン）で完結する。このとき **sk-hub.jp 側の Firebase セッションが本物**になる（SSO の写しではない）。
- 外部サイト（Search3958）は `assets/hub/sk-login.js` が account.sk-hub.jp のポップアップ（`?rp=<origin>&state=<乱数>[&connect=<service>]`）を開き、`finishRp()` → `requestRpGrant()` → sk-sso `/grant` → `window.opener.postMessage({ sk:"rp-grant", state, token })` → カスタムトークンでログイン。

### 1.5 Firestore ルールの権限判定（`y-filter` リポジトリ `systems/firestore.rules`）

```
isAdmin()  = google.com / github.com / microsoft.com でログイン
           || custom トークンで skLogin ∈ [line, kakao, passkey]
           || isSso()（custom かつ sso == true）
isOf8()    = custom かつ skLogin == "of8"
isOwner()  = request.auth.uid == uid && (isAdmin() || isOf8())   … accounts/{uid}
inviteGoogle() = google.com かつ email_verified == true
               || (custom && sso == true && google == true && email_verified == true)
invitedTo(product) = inviteGoogle() && hub_invites/{email(小文字)}.products に product か '*'
```

- `accounts/{uid}` の項目: `createdAt`・`termsVersion`・`termsAgreedAt`・`region`（ルール上は後追い）・`profile`・`settings`・`noticesSeenAt`・`services`（`yfilter, malu, nagi, toolbox, study, saetab, zhisight, zhiboxsummary` のみ許可）・`seen`。サブコレクション: `notices`・`maluWords`・`malu`・`nagi`・`studyClasses`・`toolbox`・`search3958/{app}/items`。
- **`sign_in_provider == "password"`（Firebase Auth のメール＋パスワード）は、いまの `isAdmin()` にも `isOf8()` にも入っていない。** つまり SK Hub ID の Firebase セッションをそのまま `accounts/{uid}` の読み書きに使うと、ルールで弾かれる。2層運用では「SK Hub ID の確認後、broker が SK Hub Account の UID のカスタムトークン（`sso: true` 系）を出す」ことで、ルールを変えずに通す道がある（4・6章）。ルールに `password` を直接足すのは本番ルールの同期が済んでから。

### 1.6 招待制のゲート

- `assets/hub/invite.js` の `inviteStatus()` は、ログイン方法が Google であること（SSO 経由なら `sso.js` が返す `providers` に `google.com` があること、または claims の `google`）を要求する。Google 以外は `{ ok: false, reason: "not-google" }`。
- SK Study・SK Office・Y-FILTER. は招待制。**新しい SK Hub ID（メール＋パスワード）のユーザーは、このままでは招待制プロダクトを開けない**（Firestore ルールの `inviteGoogle()` も同様）。Google 限定を続けるか、SK Hub ID（メール確認済み）も許可するかは要判断（10章）。

### 1.7 既知の関連事項（この設計の範囲外・触らない）

- **`sk-account` の本番 CSP とリポジトリの差分**: 2026-12-20 02:31 のデプロイ（`5554421c`）のとき、本番にはリポジトリ `main` にない `https://support.sk-hub.jp`・`https://office.sk-hub.jp` が CSP に元から入っていたため、壊さないよう残したまま yeorm/obang を足した、という記録がある。リポジトリの `_workers/account/src/worker.js` はその差分を持っていない。**今回この Worker には触らない**（CSP を変えると account.sk-hub.jp のページが動かなくなる恐れ）。
- **yeorm・obang のヘッダー右上の黒いピル内の文字色が背景と同化して読めない不具合**（PR #200 の本番確認で発見・未修正）。SK Hub ID とは関係しないので混ぜない。
- **sk-api のソースが手元にない**ため、Phase 1 は sk-api に依存しない別 Worker（`_workers/sso` と同じ作り）で進めるのが安全。

---

## 2. 0F8 アカウント連携の切り離し（Sentaro 系は残す）

### 2.1 切るもの（0F8 アカウントとのログイン連携）— 実コードの棚卸し

| 場所 | 何が 0F8 連携か |
|---|---|
| `assets/hub/account.js` | `OF8_LOGIN = true`、`LOGIN_PROVIDERS.of8`（表示名「SK Hub ID」）、`LOGIN_FLAGS.of8`、`OF8_SDK_URL = https://search3958.github.io/frameworks/client-service.js`、`loadOf8()`、`of8Popup()`（`OF8Account.login()` / `loginEmbedded()`）、`signInWithOf8()`（`POST /auth/0f8/signin`）、`linkOf8()`（`POST /auth/0f8/link`）、`reauthOf8()`、`checkOf8()`（`POST /auth/0f8/check`）、`setOf8Cookies()`（0F8 SDK の Cookie `OF8Account.constants.cookieToken` / `cookieSignature` を `Max-Age=259200; SameSite=Strict` で書き直す）、`of8LocalLogout()`（`OF8Account.logout()`）。`signIn`・`linkLogin`・`unlinkLogin`・`confirmIdentity`・`deleteLogin` の `of8` 分岐 |
| `account/index.html`（＋同じ内容の `login/index.html`） | 「SNS・パスキー」「SK Hub ID」の2タブ（`acct-ltabs`、`data-acct-ltab="b"`）、`iframe[data-acct-of8-frame]`、`data-acct-signin="of8"` のボタン、`data-acct-of8-note`「パスワードを忘れると、再設定できません。」、CSP の `script-src`/`frame-src` の `https://search3958.github.io` と `connect-src` の `https://sentaro-0f8-accounts.takesen2278.workers.dev`（0F8 用。※ Sentaro 系アプリのアイコンは `img-src https:` で、ログイン画面のこれらは 0F8 専用）、トピックカード「0F8 アカウントは SK Hub ID になりました」（`/press/0f8-sk-hub-id/`）、地域注記「LINE・Kakao・パスキー・SK Hub IDでのログインは…」 |
| `account/account-brand.js` | 「SK Hub ID」タブを開いたときの 0F8 埋め込み（`window.OF8Account.loginEmbedded(frame)`）、`OF8_EMBED_HEIGHT` の postMessage |
| `account/account-page.js` | `loadOf8` / `checkOf8` の import、`sk/of8-*` のエラー文言8件（168〜176行）、`checkOf8Link()` と30分ごとのタイマー（503〜520行）、`loadOf8()` の先読み（1509行）、本人確認・削除での `reauthOf8` 分岐（1727行付近）、検索キーワードの「0F8」（251行） |
| `sk-api`（api.sk-hub.jp、ソースはリポジトリ外） | `/auth/0f8/signin`・`/auth/0f8/link`・`/auth/0f8/check`、`/logins` が返す `of8`、`/logins/of8` の解除、0F8 のアクセストークン・signature の暗号化保管と更新、`OF8_ORIGIN`（0F8 に名乗る Origin）。**Cloudflare のダッシュボードで直接直した箇所（`_account-sso-design.md` 12章）があるので、ソースを復元してから直す** |
| Firestore ルール（`sy9-k/y-filter`） | `isOf8()` と `isOwner()` の `(isAdmin() || isOf8())`、コメント類。本番ルール（1,699行）にも同じものがある。**今回は deploy しない**。0F8 ログインを止めて利用者の移行が済むまで残す（先に消すと、0F8 だけでログインしている人が `accounts/{uid}` を読めなくなる） |
| 公開ページ・文言 | `/sk-hub-systems/account/` の「0F8 アカウントは SK Hub ID になりました」節、`/sk-hub-systems/` の「SK Hub ID（旧 0F8 アカウント）」、`/press/brand-renewal/` の一節、`assets/site.js`・`support/support.js` のニュースリンク、`newsroom/index.html` のカード、`assets/i18n.js`・`assets/i18n/en.js` の文言。`/press/0f8-sk-hub-id/` は 2026-12-06 の共同リリースなので**記録として残す**（新しいお知らせで切り離しを説明する） |
| 関連（要確認） | `_windows-logon/` は Windows のサインインで 0F8 の ID・パスワードを `sentaro-0f8-accounts.takesen2278.workers.dev/v1/auth/login` に直接確かめる別機能（SK Hub Account のログインではない）。これも cut するかは SK の返答待ち（今回は触らない） |

**Cookie・保存場所**: 0F8 の Cookie（`OF8Account.constants.cookieToken` / `cookieSignature`、`Max-Age=259200`）は `account.sk-hub.jp` と `sk-hub.jp` の 0F8 SDK が置く。切り離し後に `setOf8Cookies` / `of8LocalLogout` を消すと新規には付かず、既存の Cookie は自然に期限切れになる（必要なら 0F8 用の Cookie 名を消すだけの後始末を1回入れる）。Search3958 の各アプリの側の localStorage は SK の origin ではないので触らない。

### 2.2 残すもの（Sentaro 系の連携・アプリ）— 触らない

| 場所 | 何を残すか |
|---|---|
| `_workers/sso/src/worker.js` | `/grant`（Origin は `account.sk-hub.jp` だけ、`RP_ORIGINS = ["https://search3958.github.io"]`、`RP_SERVICES = ["saetab", "toolbox", "zhisight", "zhiboxsummary"]`、`claims: { sso: true, rp, service? }`）。**0F8 には依存していない**（ID トークンの確認は Firebase、サービスの連携確認は `accounts/{uid}.services`）。コメントの「SK Hub ID」は表現なので残してよい（後で「SK Hub Account」に言い換え可） |
| `assets/hub/sk-login.js` | Search3958 のページから account.sk-hub.jp のポップアップで SK Hub Account にログインしてカスタムトークンを受け取る SDK。**残す** |
| `assets/hub/account.js` | `SERVICES.saetab`・`zhisight`・`zhiboxsummary`、`toolbox`（`rp: true`。記録メモの Toolbox 連携）、`RP_GRANT_ORIGINS`、`RP_SERVICE_KEYS`、`requestRpGrant()`、`signInWithGrant()`、`loadExternalLogins()` の `saetab` 等。**残す** |
| `account/account-page.js` | `finishRp()`（`?rp=` のポップアップで `/grant` を呼ぶ）、`FROM_SITES` の Search3958 表示、`connectService` 系。**残す** |
| `assets/hub/sk-store.js`・`sk-store-core.js`・`sk-memo-sync*.js`・`sk-migrate-0f8.js`・`assets/hub/account-button.js` の `migrate` 属性 | Search3958 アプリの保存（`accounts/{uid}/search3958/{app}/items`）と、Toolbox の Memo 同期、0F8 のデータから SK の保存へ移す一度きりの移行ツール。**SK Hub Account のログイン連携とは別**なので残す（`sk-migrate-0f8.js` は 0F8 にユーザーが自分でログインしてデータを読む道具。Sentaro さんと相談のうえ、移行が終わったら畳む） |
| Search3958 側のアプリ・Firestore の `accounts/{uid}/search3958/...`・`saetab` 等のルール | **残す** |

### 2.3 切り離しの手順（Sentaro 系を壊さない順番・ロールバックできる形）

1. **告知・移行の用意**（本番変更の前に）: SK Hub Account のログインに 0F8 を使っている人へ、切る日と移行先（新しい SK Hub ID を作る／既存の Google 等でログインする）を案内する。0F8 だけでログインしている人は、切る前に別のログイン方法を足してもらう（足せないと `accounts/{uid}` に入れなくなる）。
2. **UI の入口を閉じる**（このリポジトリ）: `OF8_LOGIN = false` で `availableLogins()` から外すだけでは、すでに 0F8 をつないでいる人の「サインインとセキュリティ」に `of8` の行が残る（`keys = availableLogins().concat(linked...)`）。`loginsOf` から `of8` を除く（または行を「終了」表示にする）。あわせてログイン画面を**統合ログイン画面**に更新する（3.1）: 既存の「SNS・パスキー」「SK Hub ID」の2タブ構成（`acct-ltabs`）はそのまま活かし、SK Hub ID タブの中身の 0F8 の iframe・ボタン・注記・案内カード・CSP の 0F8 origins を外して、新しい SK Hub ID（メール＋パスワード）のフォームに置き換える。
3. **コードの参照を外す**: `account/account-page.js` の `checkOf8Link` タイマー・`loadOf8` 先読み・`sk/of8-*` 文言・`reauthOf8` 分岐、`account/account-brand.js` の 0F8 埋め込み、`assets/hub/account.js` の OF8 関数群。先に参照を外しておくと、次の sk-api 変更でエラーが出ない。
4. **sk-api を止める**（SK の操作・Cloudflare）: `/auth/0f8/*` を 410/404 にして新規のログイン・連携・確認を止め、`/logins` から `of8` を返さないようにする。保存していた 0F8 のトークンは削除（Sentaro さんの 0F8 側の失効は、これまでどおり解除時に呼ぶ。止めるだけなら Sentaro 側の変更は要らない）。※ sk-api のソースが手元にないので、まずダッシュボードのコードを取得・保存してから。
5. **Firestore ルール**（あと・許可が出てから）: 本番ルールとリポジトリを同期したうえで `isOf8()` と `isOwner()` の `isOf8()` を外す。**今回は deploy しない**。
6. **文言・広報**: `/sk-hub-systems/account/`・`/sk-hub-systems/`・`/press/brand-renewal/` の 0F8＝SK Hub ID の箇所を更新し、新しい SK Hub ID と 0F8 切り離しのお知らせを出す（`/press/0f8-sk-hub-id/` は日付付きの記録として残し、注記を足す）。i18n 辞書を再生成。
7. **確かめる**: Google・GitHub・LINE・Kakao・パスキー・新 SK Hub ID のログインが動く。Search3958 の SaeTab 7・記録メモ（Toolbox 連携）・ZhiSight 統計・Zhibox 要約のログイン（`sk-login.js` → `/grant`）が今までどおり動く。0F8 のボタン・タブ・エラーがどこにも出ない。`accounts/{uid}` の既存データが読める。
8. **戻すとき**: sk-api の `/auth/0f8/*` を戻し、`OF8_LOGIN = true` と画面の 0F8 部分を戻す（データは消していないので戻せる）。sk-api の 0F8 トークンは、完全に畳むまで消さずに残すのが安全。

### 2.4 「SK Hub ID」の名前の整理（0F8 切り離しと合わせて）

- 0F8 を切ることで「SK Hub ID」の名前を今回の独自レイヤーに使える。以前の公開文言（「0F8 アカウントは SK Hub ID になりました」など）は 0F8 の切り離しと矛盾するので、上の 6 で更新する。
- 既存の 0F8 ユーザーは、新しい SK Hub ID（メール＋パスワード、Firebase Auth）を作って既存の SK Hub Account に紐付けるか、Google などの別の方法でログインする。0F8 のパスワードハッシュは 0F8 側にあり移せないので、自動移行はしない。

---

## 3. 画面の構成（ログインは統合・設定は分離）

2026-12-20 15:31 の SK の指示「ログイン画面は統合したい。」で、それまでの「SK Hub Account と SK Hub ID の画面・ログイン画面を完全に分ける」のうち、**ログイン画面だけを「1つに統合」に上書き**する。設定（管理）画面は別々のまま維持する。あわせて 15:33 の指示で、統合ログイン後の遷移と、連携済みの人が SK Hub ID の画面を開く導線を決めた。
さらに 2026-12-20 の追加指示で、**統合ログイン画面は「SNS・パスキー」と「SK Hub ID」の2タブ分け**にし（既存の SK Hub Account ログイン画面のタブと同じ見た目）、**SK Hub ID 側の画面（設定・未連携・新規作成）も SK Hub Account と同じ雲のイメージのバナー（`assets/brand/img/bg-sky.webp`）＋重ねる白いシートのデザインに統一**した（3.1・3.2）。

### 3.1 ログイン画面は1つに統合し、「SNS・パスキー」「SK Hub ID」の2タブに分ける（既存の SK Hub Account ログイン画面がベース）

- **唯一のログイン画面**: 既存の SK Hub Account のログイン画面（`account.sk-hub.jp` と `sk-hub.jp/login/`。どちらも `account/index.html`・`login/index.html` の中身は同じ）。既存の「**SNS・パスキー**」「**SK Hub ID**」の2タブ（`acct-ltabs` と同じ見た目: 2等分・下線 1px・選択中は濃紺の下線と太字）をそのまま使い、タブをクリックすると即座に切り替わる。アクセシビリティは `role="tablist"` / `role="tab"` / `aria-selected="true|false"` / `aria-controls` / `role="tabpanel"`（非選択は `hidden`）で、キーボードの ←→ / Home / End でも切り替えられる。
  - **タブ1「SNS・パスキー」**: Google・GitHub（Firebase Auth）、LINE・Kakao・パスキー（sk-api）。今のボタンをそのまま使う（0F8 の記載はない）。
  - **タブ2「SK Hub ID」（メール＋パスワード: 既存 Firebase Authentication）**: 新 SK Hub ID のフォームをスッキリ置く。メールアドレス・パスワードの入力欄、パスワード欄の「お忘れですか？」（`sendPasswordResetEmail`）、「SK Hub ID でログイン」ボタン、ログイン後の遷移注記（連携済み → SK Hub Account の画面／未連携 → SK Hub ID の画面）、「はじめての方は SK Hub ID を新規作成」→ `id-signup.html`、SK Hub ID の設定は別画面（`id-manage.html`）で管理する注記。0F8 の iframe・注記は一切置かない。
- **切り離すもの（0F8）**: SK Hub ID タブの中身の 0F8 の埋め込み — 0F8 の iframe（`data-acct-of8-frame`）・ボタン（`data-acct-signin="of8"`）・「パスワードを忘れると、再設定できません。」の注記・0F8 用の CSP origin（`search3958.github.io`・`sentaro-0f8-accounts.takesen2278.workers.dev`）、トピックカード「0F8 アカウントは SK Hub ID になりました」、地域注記のうち 0F8 を指していた「SK Hub ID」。2章の棚卸しのとおり。**タブ自体（`acct-ltabs`）は既存デザインとして残す**。
- **足すもの**:
  - タブ1の説明文（`data-acct-signin-note`）を「Google・GitHub のアカウント、LINE・Kakao、登録したパスキーでログインします。はじめての方も、この画面からアカウントを作成できます。」に、タブ2の説明文を「SK Hub ID のメールアドレスとパスワードでログインします。パスワードを忘れたときは、登録したメールアドレスに再設定のメールを送れます。」に更新。
  - SK Hub ID のログインボタン → `assets/hub/account.js` の `LOGIN_PROVIDERS` に新しいキー（例 `hub_id`）を足し、`signIn("hub_id")` でメール＋パスワード → 4.3 B の broker `/exchange` → カスタムトークンで SK Hub Account のセッションに。
  - 「はじめての方は **SK Hub ID を新規作成**」→ SK Hub ID の新規作成画面（3.2）。
  - トピックカードは「SK Hub Account とは」「はじめての SK Hub ID」「ログインでお困りですか？」の3つに。
  - 左カラムの説明文から「パスワードを新しく作る必要はありません」を外し、SK Hub ID のメール＋パスワードでも入れることを書く。
  - ログイン後の遷移（3.3）を説明する短い注記（タブ2）。
- **別 URL `id.sk-hub.jp` のログイン画面は廃止**: 前案の `id-login.html`（メール＋パスワード専用の別画面）は作らない／モックからも削除する。SK Hub ID のログイン入力は統合ログイン画面の SK Hub ID タブだけ。
- **iOS・PWA**: `/login/` の同一オリジン完結ログインも同じ統合ログイン画面の内容にする（2ファイル同じ内容を保つ）。

### 3.2 設定（管理）画面は別々のまま

| 画面 | 管理するもの | URL |
|---|---|---|
| **SK Hub ID の設定**（`id-manage.html` モック） | メールアドレス・パスワード・パスキー（Phase 2）・連携している SK Hub Account・SK Hub ID のセッション・SK Hub ID の削除 | `account.sk-hub.jp/id/`（`/id/settings`。2026-12-20 18:33 決定） |
| **SK Hub Account の設定**（既存の `account.sk-hub.jp`） | プロフィール・地域・プラン・権限・サービス接続・SK Hub Account のログイン方法 | 既存のまま |

- SK Hub ID の設定画面には SK Hub Account のプロフィール・プラン・権限・サービスは出さない（画面は `_mockups/sk-hub-id/id-manage.html` のとおり、SK Hub Account と同じ雲のイメージのバナー（`assets/brand/img/bg-sky.webp`）＋重ねる白いシートのデザイン。中身は SK Hub ID の管理項目だけの1カラム）。
- **SK Hub ID の設定画面（＋新規作成画面）の URL（2026-12-20 18:33 の SK の決定「アカウントドットSKハブJPでいいねんけど」）**: **`account.sk-hub.jp/id/`**（`account.sk-hub.jp/id/settings`・`/id/signup`）。統合ログインと同じオリジンなので、ログイン中の SK Hub Account のセッション（ID トークン）でそのまま broker に本人確認でき、追加のオリジン・引き継ぎ・CSP 変更が小さい。画面と URL は SK Hub Account の設定とは別で、UI も `id-manage.html` のまま。検討した対案（`id.sk-hub.jp/settings`・`/signup`、`sk-hub.jp/id/`）は採らない。
- **ヘッダー直下の全幅帯（2026-12-20 18:46 の SK の指示「たとえ分かりずらいかもやけどこんな感じにしてほしい」＋参考画像）**: 18:33 の「バナーの下に『SKハブアカウントのページです』」を、ヘッダー直下の帯の形に変更した。SK Hub ID 側の3画面（`id-manage.html`・`id-unlinked.html`・`id-signup.html`）の**ヘッダーのすぐ下（雲バナーの上）**に、**横幅いっぱい・角丸なし・フラット**の淡い帯（`.acct-band`、背景 `#eef2f8`・文字は SK Navy `#051766`）を置き、中央揃えの1行で **「SK Hub Account のページです」**（`SK Hub Account` は太字 500、`のページです` は通常）と表示する。雲バナー内の丸い注記ピル（旧 `.acct-note`）は削除し、バナーと白いシートの余白は注記を入れる前に戻した（PC 下端 136px・モバイル 104px）。統合ログイン画面（`unified-login.html`）・SK Hub Account 側の画面（`account-security-after.html`）には付けない。
- **新規作成画面** `id-signup.html`: 別 URL・別 UI のまま。3 ステップ（① メールアドレスとパスワード → ② 確認メール → ③ SK Hub Account と連携）。パスワードの条件（8 文字以上・128 文字以下、メールアドレスと同じにしない）。
- **SK Hub Account の「サインインとセキュリティ」**（`account-security-after.html` 参考案）: 0F8 の行をなくし、**「SK Hub ID のセキュリティ」セクション**を追加する。連携済みの人はここから SK Hub ID の設定画面を開ける（3.3）。
- **SK's Brand の基準**: 背景は白、文字は濃い紺 `#051766`、薄い空色 `#e1eff9`・`#c3e1f5`、リンク `#1d6fb8`、補足 `#52618f`、区切り `#d5deee`、ピル型のボタン、角丸 24〜28px、Google Sans Flex＋Noto Sans JP（300）。統合ログイン画面は既存の SK Hub Account ログイン画面（雲のイメージの空色のバナー `bg-sky.webp`＋白い2カラムのカード＋濃紺のフッター）の構成をそのまま踏襲する。**SK Hub ID 側の画面（`id-manage.html`・`id-unlinked.html`・`id-signup.html`）と SK Hub Account のセキュリティ画面（`account-security-after.html`）も、濃紺のベタ塗りをやめて同じ雲のイメージのバナー＋重ねる白いシートのライトトーンに統一**し、並べたときに同じ SK ファミリーの画面と一目で分かるようにする。

### 3.3 ログイン後の遷移と、SK Hub ID 画面への導線（2026-12-20 15:33 の指示）

- **統合ログイン画面で SK Hub ID でログインしたとき**（SK の指示「連携しているIDでログインされたらアカウントの方を表示して、されていなったらIDの方を表示」）:
  - **SK Hub Account と連携済み** → **SK Hub Account の画面**（いつものアカウントの画面）を表示する。
  - **未連携** → **SK Hub ID の画面**（`id-unlinked.html` モック。連携の案内を含む）を表示する。同じメールの既存 SK Hub Account があるときは「既存の方法でログインして連携」、ないときは「SK Hub Account を新しく作って連携」を案内する。
  - 判定は `_workers/hub-id/src/identity-core.js` の `hubIdPostLoginDestination(resolveHubIdSignIn(...))`（遷移先 `account` / `hub-id` / `deny` と理由を返す）で行い、テストで固定している。SNS・パスキーでのログインは今までどおり SK Hub Account の画面へ。
- **連携済みの人が SK Hub ID の画面を開く導線**: SK Hub Account の「サインインとセキュリティ」の中の「**SK Hub ID のセキュリティ**」セクション（「SK Hub ID のセキュリティを開く」）から SK Hub ID の設定画面へ。未連携のときは、そこからは開かず、統合ログイン画面の「SK Hub ID」タブからのログイン（→ SK Hub ID の画面で連携）を案内する。
- **画面の行き来（まとめ）**:
  - SK Hub Account のログイン画面（統合ログイン）→「SK Hub ID」タブでログイン → 連携済みなら SK Hub Account の画面／未連携なら SK Hub ID の画面。
  - SK Hub Account「サインインとセキュリティ」→「SK Hub ID のセキュリティを開く」→ SK Hub ID の設定画面（連携済みのひと）。
  - SK Hub Account「サインインとセキュリティ」→「SK Hub ID のセキュリティ」→「連携する」→ 統合ログイン画面（`?mode=link&return=…`）の「SK Hub ID」タブ → `POST /link` → SK Hub Account に戻る。
  - SK Hub ID の設定画面 →「SK Hub Account を開く」→ `https://account.sk-hub.jp/`。
  - 戻り先は既存の `safeNext` と同じ許可リストの完全一致。`next` にトークンは載せない。

### 3.4 スクリーンショット（`work/sk-hub-id-plan/shots/`）

| ファイル | 画面 |
|---|---|
| `unified-login-tab-sns-1280.png` / `unified-login-tab-sns-390.png` | **統合ログイン画面・タブ1「SNS・パスキー」**（PC 1280px・モバイル 390px）。Google・GitHub・LINE・Kakao・パスキー（0F8 の記載なし） |
| `unified-login-tab-id-1280.png` / `unified-login-tab-id-390.png` | **統合ログイン画面・タブ2「SK Hub ID」**。メールアドレス・パスワード・「お忘れですか？」・「SK Hub ID でログイン」・「SK Hub ID を新規作成」・ログイン後の遷移注記。0F8 の iframe・注記なし |
| `unified-login-1280.png` / `unified-login-390.png` | 2タブ化する前の統合ログイン画面（1画面に縦並び。記録として残置） |
| `skhubid-signup-1280.png` / `skhubid-signup-390.png` | SK Hub ID 新規作成画面（SK Hub Account と同じ雲のイメージのバナー＋白いシート、ヘッダー直下に全幅の帯「SK Hub Account のページです」） |
| `skhubid-manage-1280.png` / `skhubid-manage-390.png` | SK Hub ID の設定画面（連携済み。雲のイメージのバナー＋白いシート、ヘッダー直下に全幅の帯「SK Hub Account のページです」） |
| `skhubid-unlinked-1280.png` / `skhubid-unlinked-390.png` | SK Hub ID の画面（未連携・連携の案内。雲のイメージのバナー＋白いシート、ヘッダー直下に全幅の帯「SK Hub Account のページです」） |
| `account-security-after-1280.png` / `account-security-after-390.png` | SK Hub Account「サインインとセキュリティ」の 0F8 切り離し後＋「SK Hub ID のセキュリティ」セクション（参考案。雲のイメージのバナー＋白いシート） |
| `account-login-before-1280.png` / `account-login-before-390.png` | **いまの** SK Hub Account ログイン画面（本番のまま・変更なし。SNS・パスキー タブ） |
| `account-login-old-sk-hub-id-tab-1280.png` / `...-390.png` | **いまの**「SK Hub ID」タブ（中身は 0F8 のログイン。切り離し対象） |
| `account-login-option-a-minimal-*.png`・`account-login-option-b-light-*.png` | 15:31 の「統合」決定より前に検討した参考案 A/B（今は採用しない） |
| `skhubid-login-1280.png` / `skhubid-login-390.png` | 15:31 より前の別 URL ログイン画面案（廃止） |
| `mockup-index-1280.png` / `mockup-index-390.png` | モックアップの一覧ページ |

### 3.5 画面のモックアップのファイル（ドラフト PR に同梱）

`_mockups/sk-hub-id/index.html`・`unified-login.html`（`unified-login.css`・`unified-login.js`）・`id-signup.html`・`id-manage.html`・`id-unlinked.html`・`account-security-after.html`・`styles.css`・`README.md`（いずれも見た目だけのモック。Firebase・本番にはつながっていない）。`unified-login.js` は「SNS・パスキー」「SK Hub ID」のタブ切り替え（クリック・キーボード・`aria-selected`・`hidden`）だけを行う。以前の `id-login.html` は削除。

---

## 4. 2層運用モデル

### 4.1 役割分担

```
                    ┌───────────────────────────────┐
  ログインの入口    │ SK Hub ID（認証レイヤー）        │
  （外部 IdP の形） │  Firebase Auth: メール＋パスワード │
                    │  ＋将来 パスキー / OAuth 連携     │
                    │  hub_identities/{identity_uid}   │
                    │  ログイン: 統合ログイン画面        │
                    │  設定: 別画面（/id/ の下）          │
                    └───────────────┬───────────────┘
                         確認後、broker が発行
                     （SK Hub Account のカスタムトークン）
                                    │
                    ┌───────────────▼───────────────┐
  データ・権限の本体 │ SK Hub Account（本体）           │
                    │  accounts/{sk_uid}              │
                    │  プロフィール・設定・プラン・権限   │
                    │  接続サービス・Study データなど     │
                    │  画面: account.sk-hub.jp（既存）   │
                    └───────────────────────────────┘
```

- **SK Hub ID** は SK Hub Account の「外」にあるログイン方法の1つとして並ぶ。既存の Google・LINE・Kakao などと同じ立ち位置（「形的には変わらずに外部と連携するみたいな形」）。
- **ログイン画面は統合済み**: SK Hub ID も Google・LINE などと同じ「ログイン手段の1つ」として SK Hub Account の統合ログイン画面の「SK Hub ID」タブに並ぶ（3.1）。ログイン後は、連携済みなら SK Hub Account の画面、未連携なら SK Hub ID の画面（連携の案内）を表示する（3.3）。
- **SK Hub Account** は今のまま（`accounts/{sk_uid}` が本体）。既存のログイン手段はそのまま使える（0F8 を除く）。
- SK Hub ID と SK Hub Account は**別の Firebase Authentication ユーザー（別 UID）**になる。1人の人が両方を持てるのは、今 Google で作ったアカウントに LINE やパスキーを「つなぐ」のと同じ構造。
- 同じメールアドレスで SK Hub ID と既存 SK Hub Account の両方がある場合は、**メール確認済みを条件に紐付ける**。乗っ取りを避けるため、既定は「既存の方法でログインして紐付ける」流れ（6章）。

### 4.2 なぜ「同じ UID」にしないか（いずれ完全統合する前提）

- 今の SK Hub Account の UID は、Google ログインなら Firebase Auth の UID、LINE などなら `sk-api` が作った UID。ここにメール＋パスワードの Firebase ユーザーをそのまま入れ込むと、Firebase Auth のメール一意制約で既存 Google ユーザーと衝突し、「別道で作って後で繋ぐ」ができない。
- そこで **identity（認証）と account（本体）を別の ID 空間**にする:
  - `identity_uid`: SK Hub ID の Firebase Auth UID（メール＋パスワード）。
  - `sk_uid`: SK Hub Account の UID（既存）。
  - 対応表 `hub_identities/{identity_uid}.accountUid = sk_uid`。
- 完全統合のときは、`sk_uid` 側を正本のまま残し、ログイン画面の入口と対応表だけ変える（データの移し替え不要）。アカウントの UID が変わるような移行をしないので、`accounts/{sk_uid}` のデータ・Study のクラス・Toolbox の同期などは一切触らない。

### 4.3 ログイン・紐付けの流れ（Phase 1 の想定）

**A. すでに SK Hub Account がある人が、SK Hub ID を後からつなぐ**
```
account.sk-hub.jp に既存の方法（Google など）でログイン
  →「サインインとセキュリティ」→「SK Hub ID のセキュリティ」→「連携する」
  → 統合ログイン画面（?mode=link&return=…）の「SK Hub ID」タブでメール＋パスワード
     （はじめてなら「SK Hub ID を新規作成」→ 新規作成画面 → 確認メール → メール確認）
  → broker /link が、いまの SK Hub Account のセッションと SK Hub ID の ID トークンを確かめる
  → hub_identities/{identity_uid}.accountUid = 今の sk_uid を保存
  → SK Hub Account に戻り、「サインインとセキュリティ」→「SK Hub ID のセキュリティ」に連携中の SK Hub ID が出る
```

**B. SK Hub ID でログインする（すでに連携済み）**
```
統合ログイン画面（account.sk-hub.jp または /login/）の「SK Hub ID」タブでメール＋パスワード
  → Firebase が ID トークン発行（sign_in_provider: password, uid = identity_uid）
  → broker /exchange が ID トークンを Firebase に確認（accounts:lookup）し、
     hub_identities/{identity_uid}.accountUid を読む
  → 連携済み → SK Hub Account の sk_uid のカスタムトークンを返す
     claims: { sso: true, hub_id: true, email, email_verified: true }
  → クライアントは signInWithCustomToken → いつもの SK Hub Account のセッション
  → SK Hub Account の画面を表示（3.3）
```

**C. 新規に SK Hub ID で始める**
```
統合ログイン画面の「SK Hub ID を新規作成」→ SK Hub ID の新規作成画面（別 URL）
  → メール＋パスワードで Firebase ユーザー作成 → 確認メール → メール確認
  → 統合ログイン画面に戻って SK Hub ID でログイン
  → 未連携 → SK Hub ID の画面（連携の案内）
  →「SK Hub Account を新しく作る」→ broker が新しい sk_uid を採番し、
     hub_identities/{identity_uid}.accountUid = sk_uid を保存
  → sk_uid のカスタムトークンで SK Hub Account にサインイン
  → 既存の「アカウントを作成（規約への同意）」画面で accounts/{sk_uid} を作成
  → ready
```

**D. 未連携の SK Hub ID が、既存 SK Hub Account と同じメールだった**
```
統合ログイン画面で SK Hub ID でログイン → 未連携、同じ確認済みメールの SK Hub Account が存在
  → SK Hub ID の画面（未連携・id-unlinked.html のイメージ）に遷移し、
     「このメールアドレスの SK Hub Account がすでにあります。前に使った方法でログインして連携してください」
     （既存の showLinkNeeded / signInAndLinkPending と同じ考え方）
  → 既存の方法でログイン後、hub_identities に accountUid を保存
  → 以後は SK Hub ID でログインすると SK Hub Account の画面が表示される
```

**E. ログアウト・解除・削除**
- ログアウトは今どおり: account.sk-hub.jp のセッションを消す → sk-hub.jp 側も外れる。SK Hub ID のログイン入力は統合ログイン画面で、別の id.sk-hub.jp セッションは持たない。
- SK Hub ID の解除は、**ほかにログイン方法が残っているときだけ**（既存の `unlinkLogin` の「最後の1つは外せない」と同じ）。解除しても SK Hub ID 自体は残る（SK Hub ID の設定画面から削除できる）。未連携になったら、次に SK Hub ID でログインしたときは SK Hub ID の画面が表示される。
- SK Hub Account を削除しても SK Hub ID（メール＋パスワードの Firebase ユーザー）は自動では消さない。アカウント削除時に「SK Hub ID も削除するか」を確認する。

### 4.4 Phase 1 の broker の置き場所

`_workers/sso` と同じく、**sk-api に触らない別 Worker** にする（例: `hub-id.sk-hub.jp` の `/api`、または `account.sk-hub.jp` の口）。役割:
- `POST /exchange`（Authorization: Bearer <SK Hub ID の Firebase ID トークン>）→ `{ token, destination, reason }`（SK Hub Account のカスタムトークン＋3.3 の遷移先）。許可 Origin は `https://account.sk-hub.jp` と `https://sk-hub.jp`（`/login/` の同一オリジン完結ログイン）。
- `POST /link`（SK Hub Account のセッションの Bearer + SK Hub ID の ID トークン）→ 対応表に保存
- `POST /unlink`（SK Hub Account のセッション）→ 対応表を外す（ほかのログインが残っているときだけ）
- `POST /provision`（メール確認済みの SK Hub ID → 新規 `sk_uid` 採番）※ `/exchange` の中で未登録なら採番でもよい
- `GET /identity`（SK Hub Account のセッションの Bearer）→ 連携中の SK Hub ID の表示用の情報（`publicIdentityView`。連携済みの人の「SK Hub ID のセキュリティ」用）
- サービスアカウントの鍵は `_workers/sso` と同じものを使う（Firebase Auth の `accounts:lookup`、Firestore REST）。

---

## 5. 認証方式

### 5.1 メール＋パスワード（Firebase Authentication に委託）
- Firebase Auth の **Email/Password** を有効にして使う。SK はパスワードを保存しない。
- **メール確認を必須にする**: `sendEmailVerification()` → `reload()` で `emailVerified === true` を確認できるまで、SK Hub Account への紐付け・`/exchange` を断る（未確認は `verify-email`）。Email Enumeration Protection を有効にする。
- **パスワード再設定**: `sendPasswordResetEmail()`（Firebase Auth 標準）。0F8 の「忘れると再設定できない」と違い、新 SK Hub ID は再設定できるようにする。
- **パスワードの条件**: 8文字以上・最大128文字・メールアドレスと同一にしない（土台モジュールの `passwordPolicyProblem`）。
- **パスワード変更時の失効**: パスワード変更後に古いセッションを切る（`revokeRefreshTokens` を該当ユーザーに実行する口を broker に置くか、`passwordChangedAt` の確認）。重要な操作（アカウント削除）は既存どおり再認証（`confirmIdentity`、ログインから4分以内）を要求する。
- **レート制限**: sk-sso と同じ IP ごとの制限（30回/分）を broker にも付ける。Firebase Auth 側の試行制限も併用。
- **ログにトークン・パスワード・メールの中身を出さない**（エラー種別だけ）。

### 5.2 OAuth 連携（Google など）
- 任意（Phase 2）。Firebase Auth の `linkWithPopup` で同じ identity_uid に Google プロバイダを追加できる。ただし Google は既に SK Hub Account のログイン方法でもあるので、Phase 1 はメール＋パスワード（＋パスキー）に絞る。

### 5.3 パスキー（WebAuthn）
- 既存の `sk-api` パスキー（`/passkey/register|login/*`、公開鍵だけ保存、rpID `sk-hub.jp` 固定）を SK Hub ID の `identity_uid` にも広げる案を推奨（実装資産がある）。対案は Firebase Authentication のパスキー機能に寄せる。ライブラリは既存の `navigator.credentials` 直接利用を踏襲。→ 10章の後で決める事項。

### 5.4 メール確認・復旧・MFA
- 確認メールの再送を画面に用意（1分に1回くらいの制限）。
- メールアドレス変更は `verifyBeforeUpdateEmail()` で新しいアドレスを確認してから。
- MFA（TOTP/SMS）は Phase 2 で検討。メールを失った場合の本人確認手順は support.sk-hub.jp の窓口で受ける（Phase 2 の課題）。

### 5.5 セッション・トークン
- 統合ログイン画面（account.sk-hub.jp・sk-hub.jp/login/）での Firebase セッションは Firebase SDK（IndexedDB）。「SK Hub ID」タブで `signInWithEmailAndPassword` → ID トークン（一時）→ broker `/exchange` → `signInWithCustomToken` で sk_uid の SK Hub Account セッションに置き換わる。SK Hub ID の identity_uid のセッションを別に持ち続けない（統合ログイン画面のオリジンは account.sk-hub.jp と sk-hub.jp だけ）。ID トークンは 1時間で自動更新。
- broker が発行する SK Hub Account のカスタムトークンは **1時間**。`sso: true` を付けて現行ルールの `isSso()` を通し、`hub_id: true`・`email`（小文字）・`email_verified` を付ける。`google: true` は付けない（招待制は Google 限定のままなので通らない）。
- 外部サイトに SK Hub ID を OIDC 的に見せる場合（将来）は、認可コード＋**PKCE（S256）**＋state/nonce、短命の JWT（access 5〜15分、id 5分）、リフレッシュトークンはローテーション＋端末バインド、ログインセッションは **HttpOnly; Secure; SameSite=Lax** の `__Host-` Cookie、リダイレクト URI と Origin は完全一致の許可リスト。`postMessage` は `targetOrigin` を指定（`*` は使わない）。

---

## 6. データ構造（`users` / `identities` の分離）

### 6.1 Firestore の形（案）

```
hub_identities/{identity_uid}                 ← SK Hub ID（認証レイヤー）。クライアントからは読み書き不可（broker のサービスアカウントだけ）
  kind: "hub_id"
  email: "lowercase@example.com"              （Firebase Auth のメールと同じ。検索用に小文字で持つ）
  emailVerified: true
  accountUid: "sk_uid" | null                 （紐付いた SK Hub Account。未紐付けは null）
  status: "active" | "disabled"
  createdAt: timestamp
  updatedAt: timestamp
  lastSignInAt: timestamp | null

accounts/{sk_uid}                             ← SK Hub Account（本体）。既存のまま（変更なし）
  createdAt / termsVersion / termsAgreedAt / region?
  profile { name, avatar, color }
  settings { lang, malu, qrdrop }
  noticesSeenAt
  services { yfilter?, malu?, nagi?, toolbox?, study?, saetab?, zhisight?, zhiboxsummary? }
  seen { tz, ids, at }
  …
```

- **対応は 1 identity → 1 account（`accountUid`）**。1 account に複数の identity（Google・LINE・0F8…は今の Firebase providerData / sk-api `/logins` にある）を持てる形は従来どおり。
- **逆引き**（その SK Hub Account にどの SK Hub ID が紐付いているか）は broker の口（本人の SK Hub Account の ID トークンで確認して `hub_identities where accountUid == sk_uid`）で行う。`accounts/{sk_uid}` にフィールドを足してルールの `validServices` 等を触るのは避ける（今は本番ルールをデプロイできないため）。
- **`hub_identities` はクライアントから読めない・書けない**（ルールで `allow read, write: if false`、またはルール自体を置かずサービスアカウントのみ）。メールアドレスの列挙を防ぐ。複合インデックス `accountUid` を1本用意。

### 6.2 将来の完全統合のときの移行コスト

- 完全統合 =「SK Hub ID と SK Hub Account を同じ入口・同じ UID にまとめる」。
  - ログイン画面の出し分けを1本化
  - `hub_identities/{identity_uid}.accountUid` を正本として、必要なら `identity_uid` を残しつつ `accounts/{sk_uid}` をそのまま使う（UID を変えない）
  - `accounts/{sk_uid}` のデータ・Study のクラス・Toolbox の暗号文・billing の参照は**そのまま**
- 逆に、最初から同じ UID にまとめてしまうと、既存 Google アカウントとメール一意制約でぶつかったり、後から「やっぱり別道に戻す」ができなくなる。**分離したまま UID を変えない**のが移行コストゼロの鍵。

### 6.3 Firestore ルール（完全統合前・デプロイできるようになってから）

今のルールはそのまま（触らない）。SK Hub ID のログイン後は broker が発行する `sso: true, hub_id: true` のカスタムトークンで SK Hub Account の UID に入るので、現行の `isAdmin()`/`isOwner()` で通る（sk-sso と同じ理屈）。将来、次を足すときは**本番ルール（1,699行）とリポジトリ（1,187行）の同期が先**:
- `hub_identities/{identity_uid}`: すべて拒否
- `isAdmin()` に `custom && hub_id == true` を明示的に追加（`sso` 依存をやめる）
- 招待制を SK Hub ID に開くなら `inviteGoogle()` を `inviteEligible()` に変え、`hub_id == true && email_verified == true` を通す
- **0F8 切り離し後**に `isOf8()` と `isOwner()` の `isOf8()` を外す

---

## 7. 既存ユーザーへの後付けリンク導線 & 新規ユーザー導線

| ケース | 導線 |
|---|---|
| 既存 SK Hub Account（Google など）＋新規 SK Hub ID | SK Hub Account「サインインとセキュリティ」→「SK Hub ID のセキュリティ」→「連携する」→ 統合ログイン画面（`?mode=link`）の「SK Hub ID」タブから「SK Hub ID を新規作成」→ 新規作成画面（メール＋パスワード→確認メール→確認完了）→ 戻って紐付け |
| 既存 SK Hub Account ＋既に持っている SK Hub ID | 同上で統合ログイン画面の「SK Hub ID」タブにメール＋パスワード → 確認後 `accountUid` を紐付け |
| 新規（SK Hub ID だけ） | 統合ログイン画面の「SK Hub ID を新規作成」→ 新規作成画面 → メール＋パスワード → 確認メール → 統合ログイン画面で SK Hub ID でログイン → SK Hub ID の画面（未連携）→「SK Hub Account を新しく作る」→ `sk_uid` 採番 → 規約同意画面 → `accounts/{sk_uid}` 作成 |
| SK Hub ID だけど同じメールの既存 SK Hub Account がある | 統合ログイン画面で SK Hub ID でログイン → SK Hub ID の画面（未連携）に「既存のアカウントがあります」→ 既存の方法でログイン（既存の `showLinkNeeded` と同じ流れ）→ 紐付け |
| SK Hub ID だけどメール未確認 | SK Hub ID の画面で確認メールの案内だけ出す（紐付け・ログインは確認後） |
| 連携済みの人が SK Hub ID の画面を開く | SK Hub Account「サインインとセキュリティ」→「SK Hub ID のセキュリティ」→「SK Hub ID のセキュリティを開く」→ SK Hub ID の設定画面 |
| 既存の 0F8「SK Hub ID」ユーザー | 0F8 切り離しの告知に従い、新 SK Hub ID を作って既存の SK Hub Account に紐付けるか、Google など別の方法を追加する（2.3・2.4） |

---

## 8. セキュリティ設計の要点

- **トークン**: SK Hub ID の Firebase ID トークンは Firebase（`accounts:lookup`）で毎回確認（期限・失効・無効化）。broker が返す SK Hub Account のカスタムトークンは1時間。URL・localStorage・ログにトークンを載せない。
- **CORS / Origin**: broker は完全一致の許可リスト（`account.sk-hub.jp`・`sk-hub.jp`（`/login/` の同一オリジン完結ログイン）、必要なら `yeorm`・`obang`）。設定画面は `account.sk-hub.jp/id/`（決定）なので追加のオリジンは要らない。`postMessage` は `event.origin` と `event.source` を確認し、`targetOrigin` を指定。
- **リダイレクト**: `next` / `returnTo` は既存の `safeNext`（許可オリジンの完全一致）に乗せる。
- **暗号化保管**: SK Hub ID の資格情報は Firebase Auth が保管（SK は持たない）。0F8 以外の外部連携トークン（LINE・Kakao など）は今までどおり sk-api が暗号化保管。broker は秘密鍵・サービスアカウント鍵を Cloudflare のシークレットに置き、リポジトリに置かない。
- **レート制限**: IP ごと（sk-sso と同じ `ratelimits` バインディング）。ログイン失敗の多発は Firebase Auth の保護と合わせる。
- **クリックジャッキング**: SK Hub ID の画面は `frame-ancestors 'none'`（埋め込まない）。account.sk-hub.jp のページは今どおり `frame-ancestors 'none'`（sso.html のみ例外）。
- **アカウント乗っ取り対策**: 未確認メールでは紐付けない。既存アカウントと同じメールは既存の方法でのログインを求める。パスワード再設定・メール変更時は既存セッションの失効と再認証。
- **招待制**: `invite.js` と Firestore ルールの `inviteGoogle()` は Google 限定のまま。SK Hub ID を招待制に広げるかは判断（10章）。広げる場合も `email_verified` を必須にし、`hub_invites/{email}` を小文字で照合する。
- **既知の別件**: `sk-account` 本番 CSP 差分と yeorm/obang のピル文字色不具合はこの設計では触らない（1.7）。

---

## 9. 段階的ロードマップ

### Phase 1 — 土台と 0F8 切り離し・統合ログイン画面（今回用意したのは設計・未使用ロジック・画面モックまで）
1. **判断点を決める**（10章）: SK Hub ID 設定画面の URL、紐付け方針・招待制。
2. **今回のドラフト PR に同梱（未使用・未デプロイ）**:
   - `_workers/hub-id/src/identity-core.js`: メール正規化・パスワード条件・トークン判定・`resolveHubIdSignIn`・ログイン後の遷移先の判定 `hubIdPostLoginDestination`（3.3）・紐付け・トークンのクレーム・招待制の可否・解除可否。**純粋関数のみ、どこからも import されない**。`wrangler.jsonc` は置かない。
   - `_workers/hub-id/test.mjs`: 判定表のテスト（node で実行。外部通信なし）。
   - `_mockups/sk-hub-id/`: **統合ログイン画面**・SK Hub ID の新規作成・設定・未連携の画面モックと、SK Hub Account のセキュリティ参考案（`_` で始まるので公開されない）。
   - `_sk-hub-id-design.md`: この設計。
3. Firebase コンソール（SK の操作）: Email/Password を有効化、確認メール・パスワード再設定テンプレートの日本語化、Email Enumeration Protection を有効化。承認済みドメインは統合ログイン画面の `account.sk-hub.jp`・`sk-hub.jp` なので既存のまま（設定画面を `id.sk-hub.jp` にするなら追加）。
4. broker Worker（Phase 1 本実装、判断後）: `_workers/sso` と同じ作りで `POST /exchange`（遷移先も返す）・`/link`・`/unlink`・`/provision`・`GET /identity`。
5. **統合ログイン画面の更新**（3.1）: 既存の「SNS・パスキー」「SK Hub ID」の2タブ構成（`acct-ltabs`）を活かし、SK Hub ID タブから 0F8 の iframe・ボタン・注記・CSP origin・案内カードを外して、新しい SK Hub ID のメール＋パスワード欄・「お忘れですか？」・「SK Hub ID でログイン」・ログイン後の遷移注記・「SK Hub ID を新規作成」に置き換える。`account/index.html` と `login/index.html` の両方。あわせて SK Hub ID の新規作成・設定画面（別 URL、判断後）と、未連携のときに出す SK Hub ID の画面（`id-unlinked.html`）を用意（いずれも SK Hub Account と同じ雲のイメージのバナー＋白いシートのデザイン）。
6. SK Hub Account 側: 「サインインとセキュリティ」に **「SK Hub ID のセキュリティ」セクション**を足し、連携済みなら SK Hub ID の設定画面へ、未連携なら統合ログイン画面の「SK Hub ID」タブへ。`assets/hub/account.js` の `LOGIN_PROVIDERS` に新しいキー（例 `hub_id`）を追加（`signIn` / `linkLogin` / `unlinkLogin` / `confirmIdentity` / `loginsOf` に分岐）。CSP に broker の origin を追加。
7. **0F8 の切り離し**（2.3 の順番）: 告知 → UI の入口を閉じる → コードの参照を外す → sk-api の 0F8 口を止める →（ルール同期後）Firestore の `isOf8()` を外す → 文言更新。Sentaro 系は触らない。
8. 確かめること: 新規 SK Hub ID → 確認メール → 統合ログイン画面で SK Hub ID でログイン → SK Hub ID の画面（未連携）→ 連携 → 規約同意 → ready。既存 Google アカウントに後付け → ログアウト → SK Hub ID でログイン → **SK Hub Account の画面**（同じ `accounts/{sk_uid}`）。連携を外して SK Hub ID でログイン → **SK Hub ID の画面**（連携の案内）。SK Hub Account「サインインとセキュリティ」→「SK Hub ID のセキュリティ」→ SK Hub ID の設定画面。未確認メールは断る。既存の Google/LINE/Kakao/パスキーのログイン、Search3958 の SaeTab 7・記録メモ・ZhiSight 統計・Zhibox 要約の `/grant` ログインが今までどおり動く。0F8 の入口がない。アカウント削除・再認証が動く。
9. 戻すとき: 新規ログインボタンを隠すフラグ（`LOGIN_FLAGS` の新しいキーを `false`）。0F8 は sk-api の口と UI を戻せば復帰できる（データは消さない）。

### Phase 2 — 認証の強化と移行
- パスキー（WebAuthn）を SK Hub ID に追加（sk-api の既存 /passkey を拡張 or broker 実装）
- MFA・メールアドレス変更・アカウント復旧の導線
- 招待制を SK Hub ID（確認済みメール）に広げるか決めて実装（`invite.js` とルール）
- 0F8 だけでログインしていた人の移行フォロー
- 本番 Firestore ルールとリポジトリの同期 → `isAdmin()` に `hub_id` を明示追加

### Phase 3 — 完全統合
- 認証の入口は Phase 1 で統合ログイン画面に1本化済み。Phase 3 では ID を1本化（SK Hub ID → SK Hub Account の2層をやめ、同じ UID に）
- `hub_identities.accountUid` の対応表を正本のまま残す（UID は変えない）
- 規約・プライバシーポリシーの「保存する情報」「サインインとセキュリティ」の文言更新、プレスリリース

---

## 10. 要判断事項

### SK に決めてほしい最小限の選択（1点）

1. **既存 SK Hub Account との紐付け方針＋招待制**
   - 同じ確認済みメールの既存 SK Hub Account があるとき: **推奨は「既存の方法でログインして紐付ける」**（乗っ取り防止。今の Google と LINE の `link-needed` と同じ。未連携の SK Hub ID の画面で案内）。対案は「確認済みメールなら自動で紐付け」。
   - あわせて: 招待制の SK Study・SK Office・Y-FILTER. は今 **Google 限定**。SK Hub ID（確認済みメール）を許可するか、当面 Google 限定のまま（SK Hub ID では招待制プロダクトは開けない）にするか。

決定済み（2026-12-20 15:31・15:33・追加指示・18:33・18:46）: ログイン画面は統合ログイン画面に1つへ（別 URL のログイン画面は廃止）／**統合ログイン画面は「SNS・パスキー」と「SK Hub ID」の2タブ分け**（SK Hub ID タブの中身は新 SK Hub ID のメール＋パスワード。0F8 の iframe・注記はなし）／**SK Hub ID 側の画面（設定・未連携・新規作成）と SK Hub Account のセキュリティ画面は、SK Hub Account と同じ雲のイメージのバナー（`bg-sky.webp`）＋白いシートのデザイン**／SK Hub ID でログインしたら連携済み → SK Hub Account の画面、未連携 → SK Hub ID の画面／連携済みの SK Hub ID の画面は SK Hub Account「サインインとセキュリティ」→「SK Hub ID のセキュリティ」から開く／**SK Hub ID の設定・新規作成画面の URL は `account.sk-hub.jp/id/`（`/id/settings`・`/id/signup`）**／**SK Hub ID 側の3画面は、ヘッダー直下の全幅の淡い帯に「SK Hub Account のページです」**（18:46 にバナー内の注記ピルから変更）。

### 後で決める事項（Phase 1 の実装は止めない）
- パスキー: 既存 sk-api のパスキーを SK Hub ID にも広げる（推奨・実装資産あり）か、Firebase Auth のパスキーに寄せるか。
- 正本の置き場所: `hub_identities` は Firestore（推奨・`accounts` と揃う）か、Cloudflare D1（sk-api 側に寄せる）か。
- SK Hub ID 側に Google などの OAuth 連携を足すか（Phase 2）。
- メール確認・パスワード再設定のメールの送信元と文面（Firebase テンプレート）。MFA の要否。
- `_windows-logon/` の 0F8 の ID・パスワードによるサインインも一緒に切るか（SK Hub Account のログインとは別機能。今回は触っていない）。

---

## 11. 今回の成果物（本番変更ゼロ）

- ドラフト PR（マージしない）: ブランチ `feat/sk-hub-id-two-layer` → `main` への **draft PR**
  - `_sk-hub-id-design.md`（このファイル）
  - `_workers/hub-id/README.md`・`_workers/hub-id/src/identity-core.js`・`_workers/hub-id/test.mjs`（未使用・未デプロイの土台。ログイン後の遷移先の判定 `hubIdPostLoginDestination` を含む）
  - `_mockups/sk-hub-id/`（統合ログイン画面・SK Hub ID の画面モックアップ。公開されない）
- ワークスペース（リポジトリ外）:
  - `work/sk-hub-id-plan/PLAN.md`（設計書＋成果物一覧）
  - `work/sk-hub-id-plan/ACCOUNT_LOGIN_MEMO.md`（既存ログイン画面の統合前提の箇所の整理メモ。統合ログイン画面への方針を反映）
  - `work/sk-hub-id-plan/shots/`（PC 1280px・モバイル 390px のスクリーンショット一式。2タブ化した統合ログイン `unified-login-tab-sns-1280/390.png`・`unified-login-tab-id-1280/390.png`、雲のイメージのバナーに統一した `skhubid-manage-1280/390.png`・`skhubid-unlinked-1280/390.png`・`skhubid-signup-1280/390.png` を含む）
- 既存ファイルの変更: **なし**（本番の挙動・CSP・ルール・Worker に触れていない）
- Firestore ルールのデプロイ・Firebase コンソール変更・Cloudflare deploy: **なし**

## 12. 参考（実コードの場所）

- `assets/hub/account.js` — ログイン方法・`LOGIN_PROVIDERS`・0F8 連携の関数群・SSO の写し（`ssoSyncRun`）・`signIn`・`linkLogin`・`unlinkLogin`・`confirmIdentity`・`requestRpGrant`・`safeNext`・`register`
- `assets/hub/sso-client.js` — `SSO_ENABLED=true`・`ssoActive()`（iOS/PWA/login 除外）・`ssoAsk`
- `assets/hub/sso.js` — account.sk-hub.jp 側の iframe の相手（`op: "session"` / `"hint"`）
- `assets/hub/sk-login.js` — Search3958 のページ用 SDK（`?rp=…&state=…` ポップアップ。残す）
- `assets/hub/invite.js` — 招待制の Google 限定判定
- `account/account-page.js` — アカウントのページ（ログイン・登録・サインインとセキュリティ・RP ポップアップ）
- `account/account-brand.js` — 0F8「SK Hub ID」タブの iframe 埋め込み（切り離し対象）
- `account/index.html` / `login/index.html` — ログイン画面と CSP（**統合ログイン画面**にする対象。2ファイル同じ内容）
- `_workers/sso/src/worker.js`・`_workers/sso/test.mjs` — `/exchange`・`/grant` の実装とテスト
- `_workers/account/src/worker.js` — account.sk-hub.jp の中継と `frame-ancestors`
- `_workers/kr/wrangler.jsonc` — `ACCOUNT_SUBDOMAIN = "1"`
- `_account-sso-design.md` — account.sk-hub.jp 引き継ぎの元設計（sk-api のダッシュボード直編集の記録もここ）
- `sy9-k/y-filter` の `systems/firestore.rules` — `isAdmin()` / `isOf8()` / `isOwner()` / `inviteGoogle()`
- `_mockups/sk-hub-id/` — 統合ログイン画面と SK Hub ID の画面モックアップ（ドラフト PR に同梱）
