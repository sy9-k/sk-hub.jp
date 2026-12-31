# Phase 5-B 設計メモ：公開系＋アカウント基盤フロントの D1／新 Auth 切替（切替フラグ付き）

- 日付: 2026-12-31
- 状態: **OPEN の PR まで。マージ・本番デプロイ・Cloudflare 設定変更・本番 D1/KV/Firestore への書き込みは一切していない**
- 前提（完了済み）: Phase 2（`auth.sk-hub.jp`）／Phase 3（D1 `sk-hub-data`）／Phase 4-A〜4-D（`hub-data` Worker の公開系・accounts・Study・残り API）／Phase 5-A（既存 6 Worker を内部 API へ切替、PR #269 マージ済み）
- 入力: `06-migration-order.md` Step 4・6／`02-collections.md`／Phase 4-A の §7.2 フロント差し替え表／`assets/hub/account.js`・`account/account-page.js` ほか

## 0. この PR でやること・やらないこと

**やること**

- **切替フラグを付けたフロントの実装**（すべて既定 **OFF** ＝ これまでどおり Cloud Firestore / Firebase Authentication のまま。マージしても挙動は変わらない）
  - 新規 `assets/hub/data-api-core.js`（純粋な関数。定数・切替フラグ・URL・ヘッダー・エラー・応答の変換）
  - 新規 `assets/hub/data-api.js`（`data.sk-hub.jp` / `auth.sk-hub.jp` を呼ぶ共通クライアント。セッションはメモリ、refresh は HttpOnly Cookie）
  - 公開系フロント 5 モジュールをフラグで切替: `assets/maintenance.js`・`view/view.js`・`frameworks/check-heavy.js`（＋`frameworks/check.js` の設定）・`support/contact/contact.js`・`assets/hub/invite.js`
  - アカウント基盤フロントをフラグで切替: `assets/hub/account.js`（認証クライアント共通部）・`account/account-page.js`（5-B の範囲）・`assets/hub/plan.js`・`assets/brand/notice-panel.js`
- 新規テスト `assets/hub/data-api.test.mjs`（クライアントのユニットテスト＋ひも付け表の契約テスト＋実 Worker との `/config/maintenance` 疎通テスト）
- この設計メモ（`work/sk-hub-phase5b/DESIGN.md`）

**やらないこと（この PR の範囲外）**

- **Worker の変更は無し（フロントのみ）**。`sk-hub-data` / `sk-hub-auth` は既存の API・CORS で足りている（§5）。deploy・dry-run の対象は無い
- **CSP（`connect-src`）・Service Worker のキャッシュ除外は触らない**（Phase 5-E の最終スイッチで一括）
- SK Study フロント（5-C）、Toolbox・辞書・Nagi・LINE・Windows・管理画面・`admin/invites/invites.js` の 1 行修正（5-D）
- ログイン UI そのものの新 Auth への移行（Google/GitHub の新 OAuth、`POST /auth/password/login`）・Firebase の撤収（Phase 6）
- 匿名 Auth 依存（`_windows-logon`・`lyrics`）と外部リポ（`y-filter` 拡張・`office`・`search3958.github.io`）は触っていない

## 1. 切替フラグ（既定は安全側＝OFF）

| 場所 | 定数 | 値 | 意味 |
|---|---|---|---|
| `assets/hub/data-api-core.js` | `DATA_API_ENABLED` | `false` | アカウント基盤（account.js・account-page.js・plan.js・notice-panel.js・invite.js）の切替。`data-api.js` から再輸出 |
| `assets/maintenance.js` | `DATA_API` | `false` | `config/maintenance` を `GET https://data.sk-hub.jp/config/maintenance` から読む |
| `frameworks/check.js`（`CONFIG.HUB.DATA_API`） | `DATA_API` | `false` | `check-heavy.js` の blocklist／access-logs を `data.sk-hub.jp` へ |
| `support/contact/contact.js` | `DATA_API` | `false` | contacts を `POST https://data.sk-hub.jp/contacts` へ |

- これらは既存の `SSO_ENABLED`（`assets/hub/sso-client.js`）と同じ「定数を 1 つ書き換える」方式。**ロールバックはフラグを `false` に戻して再配信するだけ**（Worker の切り戻しは不要）。
- OFF のときは Firebase のコードパスをそのまま通る（新しい import は構文チェックのみで、ネットワークは呼ばない）。
- `assets/maintenance.js` は `sy9-k/sy9-k.github.io` にも同じファイルを置いている（コメントに記載）。同リポジトリへの反映は 5-E で行う。

## 2. 対象ファイル一覧（棚卸しと切替の有無）

### 2.1 公開系フロント（Firestore / Firebase を直接参照していた箇所）

| ファイル | いま（OFF） | 切替後（ON） | この PR |
|---|---|---|---|
| `assets/maintenance.js` L22 | Firestore REST `config/maintenance`（API キー）＋`fromRest` | `GET https://data.sk-hub.jp/config/maintenance`（KV の値をそのまま JSON。`updatedAt`/`startsAt`/`endsAt` はミリ秒の数値） | **切替済み** |
| `view/view.js` L72・L165（`view/view-core.js` は定数のみ） | `getDoc(viewPages/{id})`・`getDoc(viewPages/{id}/docs/{docId})` | `GET /view-pages/:id`・`GET /view-pages/:id/docs/:docId`。404 は従来の「パスワードが違うか公開終了」に写す。`expiresAt` はミリ秒数値に対応 | **切替済み** |
| `frameworks/check-heavy.js` L43・L96（設定は `frameworks/check.js` L81-86） | Firestore REST `hub_blocklist/{uuid}` GET・`hub_access_logs` POST（API キー） | `GET /hub/blocklist/:uuid` → `{blocked}`・`POST /hub/access-logs`（JSON。時刻・保存期限はサーバが入れる） | **切替済み** |
| `support/contact/contact.js` L11・L117 | Firestore REST `contacts` POST | `POST /contacts`（Bearer があれば uid をサーバが付ける。`{ ok, id, receipt }`） | **切替済み**（このファイルは 2026-12-29 のチャット一本化で読み込み停止済み。キャッシュされた古いページ用に残置） |
| `assets/hub/invite.js` L70・L82 | `getDoc(hub_invites/{email})`・`setDoc(hub_waitlist/{product}__{email})` | `GET /authz/invite?product=`（Bearer。応答 `{invited, reason}`）・`POST /hub/waitlist`（201 新規／200 `already:true`） | **切替済み** |
| `assets/hub/plan.js` L21-22 | `getDoc(hub_entitlements/{uid})`・`getDoc(accounts/{uid})` | `GET /me/entitlements`・`GET /me/account`（`region`） | **切替済み** |
| `assets/brand/notice-panel.js` L289-296 | `accounts/{uid}`・`accounts/{uid}/notices` | `GET /me/account`・`GET /me/notices?limit=30` | **切替済み** |
| `config/categories` | 公開フロントの読者は無し（読むのは `admin/settings/settings.js` と status Worker の監視 URL） | `GET /config/categories`（API は 4-A で存在） | 変更なし（`admin` は 5-D、status は監視先 URL の更新を Phase 6 で） |
| `support/articles.js` L12 | 予備の Firestore `articles` runQuery（正は `support.sk-hub.jp/api/articles` の D1） | — | 変更なし（4-A で対象外。Firestore 予備は Phase 6 で撤去） |
| `toolbox/naming/index.html` L228 | Firestore REST `contacts` POST | `POST /contacts` | 変更なし（Toolbox ＝ 5-D） |
| `assets/hub/sk-login.js`・`sk-store.js`（Search3958） | Firebase Auth カスタムトークン＋`accounts/*/search3958/*/items` | 移行しない（Phase 6 で削除） | 変更なし |

### 2.2 アカウント基盤フロント（`account/`・認証クライアント共通部）

| ファイル・関数 | いま（OFF） | 切替後（ON） | この PR |
|---|---|---|---|
| `assets/hub/account.js` `watchAuth`・`backgroundSync` | `getDoc(accounts/{uid})` | `GET /me/account`（`account: null` で未作成） | **切替済み** |
| `saveProfile` L69 | `updateDoc({ profile })` | `PATCH /me/account { profile }` | **切替済み** |
| `saveRegion` L113 | `updateDoc({ region })` | `PATCH /me/account { region }`（`invalid-region` は従来の permission-denied と同様 `false`） | **切替済み** |
| `connectService` / `disconnectService` L191-202 | `updateDoc({ "services.<key>": … / deleteField() })` | `PATCH /me/account { connect: [key] }` / `{ disconnect: [key] }` | **切替済み** |
| `syncSettings` L902・`saveLanguage` L914 | `updateDoc({ "settings.<key>": … })` | `PATCH /me/account { settings: {…} }`（キーごとの部分マージ） | **切替済み** |
| `countUnread` L937-943 | `getCountFromServer(notices)` | `GET /me/notices?limit=1` の `unread` | **切替済み** |
| `markNoticesSeen` L945 | `updateDoc({ noticesSeenAt })` | `POST /me/notices/seen` | **切替済み** |
| `recordSeen` L965 | `updateDoc({ seen: { tz, ids, at } })` | `PATCH /me/account { seen: { tz, ids } }`（`at` はサーバが入れる。`prev.at` の数値／Timestamp 両対応） | **切替済み** |
| `register` L1136/L1144 | `setDoc(accounts/{uid})` | `POST /me/account { termsVersion, region? }`（`invalid-region` は region なしで 1 回やり直す） | **切替済み** |
| `agreeLatestTerms` L1150 | `updateDoc({ termsVersion, termsAgreedAt })` | `PATCH /me/account { termsVersion }` | **切替済み** |
| `signOutAccount` | `signOut(auth)` のみ | ＋ `POST auth.sk-hub.jp/session/logout`（新 Auth のセッションを失効。失敗しても続行） | **切替済み** |
| `account/account-page.js` お知らせ一覧 L754・削除 L856 | `getDocs(accounts/{uid}/notices)`・`deleteDoc` | `GET /me/notices?limit=30`・`DELETE /me/notices/:id` | **切替済み** |
| `account/account-page.js` 開発者判定 L519 | `getDoc(config/developers)` | `GET /authz/developer` の `isDeveloper` | **切替済み** |
| `account/account-page.js` 設定同期の再読込 L1261・登録直後 L1743 | `getDoc(accounts/{uid})` | `GET /me/account` | **切替済み** |
| `account/account-page.js` アカウント削除 L1858 | `deleteDoc(accounts/{uid})` | `DELETE /me/account`（accounts＋notices を 1 回で。サブコレクションは従来どおり先に `deleteServiceData` が Firestore で消す） | **切替済み** |
| `account/account-page.js` エクスポート L1755-1830・削除のサブ L1871-1941・件数 L1401/L1413/L1426/L1443/L1566-1567 | accounts 以外のサブ（malu・nagi・toolbox・studyClasses・teams・devices 等） | 各サブの API（5-C／5-D） | 対象外（§6） |
| `account/id/id-page.js`・`account/id/*/index.html`・`account/artichoke-check/*`・`assets/hub/sk-login.js`・`assets/hub/artichoke-*.js` | Firebase Authentication（SK Hub ID の別アプリ `hub-id`・Artichoke へのトークン渡し） | 新 Auth のログイン UI は未実装（§4） | 変更なし（Firebase のまま） |
| `login/index.html`・`account/index.html` | `account-page.js` を読み込むだけ（CSP の `connect-src` は Firebase のまま） | CSP に `data.sk-hub.jp`・`auth.sk-hub.jp` を追加（5-E） | 変更なし |

## 3. 旧 Firebase 呼び出し → 新 API の対応表（まとめ）

| 旧（Firestore / Firebase） | 新 `data.sk-hub.jp` / `auth.sk-hub.jp` | 備考 |
|---|---|---|
| `GET config/maintenance`（REST） | `GET /config/maintenance` | 公開。KV の JSON をそのまま（`updatedAt` 等はミリ秒） |
| `GET viewPages/{id}`・`/docs/{docId}` | `GET /view-pages/:id`・`/view-pages/:id/docs/:docId` | 公開。無効・期限切れ・無しは 404 |
| `GET hub_blocklist/{uuid}` | `GET /hub/blocklist/:uuid` | 公開。`{blocked}`。エラー時は通す（verified:false）は従来どおり |
| `POST hub_access_logs` | `POST /hub/access-logs` | 公開。`{uuid,page,referrer,userAgent,language,status}`。時刻・+365 日はサーバ |
| `POST contacts` | `POST /contacts` | 公開（Bearer があれば uid を付与）。`{ok,id,receipt}` |
| `GET hub_invites/{email}` | `GET /authz/invite?product=` | **Bearer 必須**。サーバがトークンのログイン方法＋メール確認で判定（Google 限定） |
| `POST hub_waitlist` | `POST /hub/waitlist` | 公開。201 新規／200 `already` |
| `GET hub_entitlements/{uid}`・`accounts/{uid}.region` | `GET /me/entitlements`・`GET /me/account` | Bearer |
| `accounts/{uid}` 読み・作成・更新・削除 | `GET`・`POST`・`PATCH`・`DELETE /me/account` | Bearer。時刻はすべてサーバ |
| `accounts/{uid}/notices` 一覧・既読・削除 | `GET /me/notices`・`POST /me/notices/seen`・`DELETE /me/notices/:id` | Bearer |
| `config/developers` 読み（本人が開発者か） | `GET /authz/developer` | Bearer。`{uid, isDeveloper}` |
| Firebase ID トークン（Bearer） | 新 Auth の ES256 アクセストークン（Bearer）または Firebase ID トークン（dual verify） | §4 |
| `getCountFromServer` 系の未読数 | `GET /me/notices` の `unread` | 未読は全件数（limit に依存しない） |

## 4. 認証トークン・セッションの扱い（`assets/hub/data-api.js`）

```
ブラウザ（sk-hub.jp / account.sk-hub.jp / support.sk-hub.jp …）
  │
  ├─ 公開 API（maintenance・view-pages・blocklist・access-logs・contacts・waitlist）
  │    fetch(DATA_ORIGIN + path, { credentials: "omit" })             … トークンなし
  │
  └─ ログイン API（/me/*・/authz/*）
       dataRequest(path, { auth: true })
         ① メモリの新 Auth アクセストークン（15 分。期限 30 秒前まで有効なら使う）
         ② POST https://auth.sk-hub.jp/session/refresh
              HttpOnly Cookie __Host-sk_auth_rt（credentials: "include"・同一サイト sk-hub.jp）で更新
         ③ Firebase の ID トークンがあれば POST https://auth.sk-hub.jp/session/exchange で新セッションに交換
              （応答の uid が Firebase の uid と違えば使わない）
         ④ どれも駄目なら Firebase の ID トークンをそのまま Authorization に付ける
              （sk-hub-data は dual verify で Firebase RS256 トークンも受け付ける）
       → 401 のときは 1 回だけ ②〜④ をやり直す
```

- **アクセストークンは JS のメモリだけ**（localStorage・sessionStorage に置かない）。リフレッシュトークンは `auth.sk-hub.jp` の `__Host-` HttpOnly Cookie で、JS からは見えない。
- **ログインそのものは当面 Firebase のまま**（Google/GitHub/LINE/Kakao/パスキー/SK Hub ID の既存 UI）。新 Auth は `/session/exchange` の移行ブリッジで併用し、Firebase のログインから新しいセッションを作る。
  - 新 Auth にはサインアップ・メール確認・パスワード再設定・メール変更・再認証・パスキー・LINE/Kakao/LIFF がまだ無い（Phase 2 の §13.3 未着手）ため、ログイン UI の切替は 5-E 以降・Phase 6 の Firebase 撤収とセットにする。
- **タブをまたぐ refresh の直列化**: `/session/refresh` は呼ぶたびにリフレッシュトークンを付け替え、同じ旧トークンの 2 回目は「再利用」とみなしてセッション全体を失効させる（PR #270 の High #1 修正）。複数タブが同時に開くとrefresh が重なりうるため、クライアントは `navigator.locks.request("sk-hub-auth-refresh", …)` でタブ間を直列化し、ロックの中で「別のタブが更新済みか」を確かめ直す（未対応ブラウザはそのまま実行）。万一失効しても④の Firebase トークンにフォールバックするので、並行稼働中は操作が止まらない。
- **サインアウト**: `signOutAccount` が Firebase の `signOut` の前に `POST auth.sk-hub.jp/session/logout`（credentials include）を呼び、新 Auth のセッションも失効させる（失敗しても続行）。
- **uid の一致**: refresh/exchange の応答 uid が、いまログインしている Firebase ユーザーの uid と違うときは、そのセッションを使わない（別アカウントのデータを読まないため）。uid が空の応答（テスト・旧版）は一致扱い。
- **呼び出し回数**: exchange はリフレッシュ Cookie が無いときだけ（初回ログイン後・ログアウト後）。ふだんは refresh で更新する。ページを開くたびに `auth_sessions` の行が増えることはない（refresh は同じ行の付け替え）。
- **招待判定（`/authz/invite`）とログイン引き継ぎ**: sk-hub.jp のセッションが account.sk-hub.jp の写し（custom トークン、`sso:true`・`hub_id` なし・`skLogin` なし）のときは、`sso.html`（見えない iframe）から受け取った**本物の ID トークン**で `/authz/invite` を呼ぶ。iframe から確かめられないときは従来どおり `sso-unverified` を投げる。SK Hub ID（`hub_id`）・LINE/Kakao/パスキー・SSO は Google ではないので `not-google` になる（2026-12-30 の Q6: 招待制は当面 Google 限定）。

## 5. CORS・Worker 変更の有無

- **Worker の変更は無し（フロントのみ）**。既存の `sk-hub-data`（4-A〜5-A）と `sk-hub-auth`（Phase 2）で必要な経路・CORS がそろっている。
  - `sk-hub-data` の CORS 許可メソッドは `GET, POST, PATCH, PUT, DELETE, OPTIONS`、許可ヘッダーは `Authorization, Content-Type`（4-B で拡張済み）。
  - 許可 Origin（既定 `DEFAULT_ALLOWED_ORIGINS`）: `https://sk-hub.jp`・`www.sk-hub.jp`・`account.sk-hub.jp`・`admin.sk-hub.jp`・`support.sk-hub.jp`・`develop.sk-hub.jp`・`status.sk-hub.jp`・`yeorm.sk-hub.jp`・`obang.sk-hub.jp`。
  - `sk-hub-auth` の許可 Origin（既定 `ALLOWED_ORIGINS`）: `https://sk-hub.jp`・`account.sk-hub.jp`・`yeorm.sk-hub.jp`・`obang.sk-hub.jp`・`support.sk-hub.jp`。`Allow-Credentials: true`・`Allow-Headers: Authorization, Content-Type`。
  - 地域サイト（`kr`・`cn`・`tw`・`eu`・`global`）は旧サブドメインが `sk-hub.jp/<地域>/…` へ 301 されるため、実オリジンは `https://sk-hub.jp`（両方許可済み）。
- **足りていないもの（5-E までに判断・対応。5-B は既定 OFF なので今は影響なし）**:
  1. `www.sk-hub.jp` は `sk-hub-auth` の許可リストに無い（`www` から auth Worker を呼ぶと 403 origin → refresh/exchange が失敗し Firebase トークンにフォールバック）。`sk-hub-auth` の var `ALLOWED_ORIGINS` に `https://www.sk-hub.jp` を足す（コード変更なし）。
  2. CSP: `data.sk-hub.jp`・`auth.sk-hub.jp` を `connect-src` に足す（`assets/maintenance.js` を読み込む全 HTML と、`account/`・`login/`・`account/id/*`・`account/artichoke-check/`・`account/invites/`・`view/`・`waiting/`・`support/contact/` 等。R-10）。
  3. Service Worker（`toolbox/*/sw.js`・`qr-prj/sw.js`）のキャッシュ除外に `data.sk-hub.jp`・`auth.sk-hub.jp` を追加（R-11）。
  4. `sk-hub-auth` の POST レート制限（30 回/分/IP・`/session/refresh` も対象）は、ページを開くたびに refresh が 1 回走る形だと短時間の連続遷移で上限に近づく。5-E で「refresh は IP 制限の対象外」または上限緩和を検討（§9 の確認事項 3）。
- **ロールバック手順（5-E で ON にしたあと）**:
  1. §1 のフラグを `false` に戻して配信（4 ファイルの定数。ビルド不要の静的ファイル）。
  2. それだけで全ページが従来の Firestore／Firebase の経路に戻る（Firebase のデータ・セッションは並行稼働中ずっと生きている）。
  3. Worker 側は変更していないので切り戻し不要。`auth_sessions` に残ったセッションは放置でよい（30 日で切れる。必要なら `POST /session/logout`）。

## 6. 5-C・5-D に残るもの（この PR では Firestore のまま。ON にしても Firebase 認証は生きているので並行動作）

- **5-C（SK Study）**: `study/cloud.js`・`study/org.js`・`study/teach.js`・`study/teach-school.js`、`account/account-page.js` の `account-page.js` L1401（`studyClasses` 件数）・L1900（削除）。
- **5-D（Toolbox・その他アプリ・管理画面）**:
  - `toolbox/shared/sync-core.js`・`toolbox/shared/line-account.js`・`assets/hub/sk-memo-sync.js`・`toolbox/timetable/share.js`
  - `dictionary/account.js`・`nagi/account.js`・`line/center.js`・`pc/pc.js`・`y-filter/console.js`・`y-filter/link/link.js`
  - `admin/*` 18 ファイル（`admin/ops/app.js` 含む）・`admin/invites/invites.js` の 1 行修正
  - `account/account-page.js` のエクスポート（L1755-1830）・削除のサブ（`deleteServiceData` L1871-1941）・管理コンソールの件数（L1413/L1426/L1443/L1566-1567）
  - `assets/hub/plan-core.js` の `fetchEntitlement()`（Firestore REST。いまは未使用。使うなら `/internal/entitlements/:uid` か `/me/entitlements` へ）
- **5-E（最終スイッチ・メンテ切替）**: フラグ ON・CSP・SW・`sy9-k/sy9-k.github.io` 側の `maintenance.js`・`www.sk-hub.jp` の CORS・auth のレート制限見直し
- **Phase 6（Firebase 撤収）**: 匿名 Auth（`_windows-logon`・`lyrics`）、`assets/hub/sk-store.js`（`search3958` の items）、`support/articles.js` の Firestore 予備、status Worker の監視 URL、`login` の Firebase ログイン UI、`y-filter/firebase-config.js` 削除

## 7. テスト・検証の結果（2026-12-31、Node 22.24.0）

| 実行 | 結果 |
|---|---|
| `node assets/hub/data-api.test.mjs`（新規） | **ALL PASSED (113 checks)** |
| 既存フロントのテスト（`assets/hub/*.test.mjs`・`assets/regions.test.mjs`・`view/view-core.test.mjs`・`toolbox/shared/sync-crypto.test.mjs`） | すべて通過 |
| 既存 Worker のテスト（`security-headers`・`hub-data` 4 本・`auth`・`support`・`billing`・`hub-id`・`sso`・`pickle-bridge`・`artichoke-adapter`・`status`・`admin/invite-mail`・`kr/region-routing`） | すべて通過（Worker は無変更） |
| 構文チェック（変更した 12 ファイルを `node --check`） | すべて OK |
| `wrangler deploy --dry-run` | **実施不要（Worker の変更なし＝フロントのみ）** |

`data-api.test.mjs` が確かめること:

1. 定数・URL（`data-api-core.js`）と「既定フラグはすべて OFF」
2. `requestInit`（GET／PATCH＋本文＋Bearer／credentials）、セッションの有効判定・uid 一致
3. エラー変換（`sk/data-invalid-region`・`sk/data-unauthorized`・`sk/data-not-found`・`sk/data-network`）、`inviteResult`・`viewPageFromApi`
4. 公開 API はトークンなし・Authorization なし・credentials omit
5. ログイン API: ①Cookie から refresh → ES256 トークンで呼ぶ ②期限内は refresh を繰り返さない ③期限切れで refresh
6. refresh 失敗 → exchange（Firebase ID トークン）→ 交換したトークンで呼ぶ
7. refresh も exchange も駄目 → Firebase ID トークンをそのまま使う（dual verify）
8. 別 uid のセッション Cookie は使わない
9. 401 → 1 回だけ更新してやり直す
10. PATCH／DELETE の本文とメソッド、Content-Type、credentials
11. ログアウトで新 Auth のセッションを失効させ、メモリのトークンを使わなくなる
12. 同時 3 本の呼び出しで refresh は 1 回（付け替えでセッションを失効させない）
13. トークンなし → Authorization なし → 401 `no-token`
14. 契約: クライアントが呼ぶ経路が `_workers/hub-data/src/worker.js`・`_workers/auth/src/worker.js` に実在し、主なオリジンが CORS 許可リストにある。フロント 9 ファイルに切替の入り口がある
15. 実 Worker との疎通: `sk-hub-data` の `fetch()` を fetch の代わりに差し込み、`dataRequest("/config/maintenance")` が KV の JSON（ミリ秒数値）をそのまま読めること、404・ACAO（`sk-hub.jp`・`account.sk-hub.jp`）・許可外 Origin 403 を確認

## 8. ファイル一覧（この PR）

| パス | 中身 |
|---|---|
| `assets/hub/data-api-core.js`（新規） | 定数・切替フラグ・URL・ヘッダー・セッション変換・エラー・応答変換（純粋関数） |
| `assets/hub/data-api.js`（新規） | `dataRequest()`（公開／`auth:true`）・`getAccessToken()`・`authLogout()`・`configureDataApi()`／`resetDataApiState()`（テスト用） |
| `assets/hub/data-api.test.mjs`（新規） | テスト 113 チェック |
| `assets/hub/account.js` | フラグ・`data-api` 接続・accounts／notices／settings／seen／connect／register／terms／signOut の切替 |
| `account/account-page.js` | お知らせ・開発者判定・登録直後・同期再読込・アカウント削除の切替 |
| `assets/hub/plan.js` | `/me/entitlements`・`/me/account` |
| `assets/hub/invite.js` | `/authz/invite`・`/hub/waitlist` |
| `assets/brand/notice-panel.js` | `/me/account`・`/me/notices` |
| `assets/maintenance.js` | `GET /config/maintenance` |
| `view/view.js` | `GET /view-pages/:id`・`/view-pages/:id/docs/:docId` |
| `frameworks/check-heavy.js`・`frameworks/check.js` | `/hub/blocklist/:uuid`・`POST /hub/access-logs` と設定フラグ |
| `support/contact/contact.js` | `POST /contacts` |
| `work/sk-hub-phase5b/DESIGN.md`（新規） | この設計メモ |

## 9. SK に確認してほしい判断点（推奨付き）

| # | 論点 | この PR の実装（案） | 推奨・確認したいこと |
|---:|---|---|---|
| 1 | 切替フラグの既定 | **すべて OFF**（マージしても今までどおり Firestore／Firebase）。ON は 5-E の最終スイッチで行う | このままでよいか（マージ直後に 1 つのページだけ ON で試すなら、`localStorage` 等の開発用上書きは付けていないので、定数を書き換えて配信する） |
| 2 | ログインの切替範囲 | **ログイン UI は Firebase のまま**。新 Auth は `/session/exchange` のブリッジで併用し、トークンは新 Auth（あれば）→ Firebase の順。新 Auth の OAuth／`POST /auth/password/login` へのログイン UI 移行は 5-E 以降（サインアップ・メール確認・再設定・パスキー・LINE/Kakao が新 Auth に未実装のため） | この段取りでよいか（先に新 Auth のログイン UI を 5-B で一部だけでも切り替えたいか） |
| 3 | `sk-hub-auth` の refresh のレート制限 | クライアントは refresh をタブ間で直列化（`navigator.locks`）し、失敗時は Firebase トークンにフォールバック。ただし auth Worker の POST 制限（30 回/分/IP）は refresh も数える | 5-E までに「`/session/refresh` は IP レート制限の対象外」または上限を上げる（例 120 回/分）変更を入れてよいか（コード変更を伴うので今回は入れていない） |
| 4 | `www.sk-hub.jp` の CORS | `sk-hub-data` は許可済み、`sk-hub-auth` は未許可（www からは refresh/exchange が失敗し Firebase トークンで動く） | `sk-hub-auth` の var `ALLOWED_ORIGINS` に `https://www.sk-hub.jp` を足す（vars だけの変更）でよいか |
| 5 | CSP・SW の追加時期 | 5-B では触らない（既定 OFF のため不要）。ON のときは `data.sk-hub.jp`・`auth.sk-hub.jp` を `connect-src` に足す必要がある | 5-E で一括（`sy9-k/sy9-k.github.io` 側の同じ `maintenance.js` も同時）でよいか |
