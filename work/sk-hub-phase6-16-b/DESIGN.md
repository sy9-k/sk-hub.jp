# Phase 6 PR 6-16-B: Google / GitHub の未登録ユーザーの初回アカウント作成

- 作成: 2027-01-01（PR 6-16-B）
- 基準: `feat/phase6-16-hubid-signup-receptacle`（PR #290 の HEAD `27e52cb`。OPEN・未マージ）の上に **stacked** したブランチ `feat/phase6-16b-oauth-first-account`。PR の base は同じブランチ。PR #290 が `main` にマージされると、この PR の差分は 6-16-B の分だけのまま `main` へ向き直る（マージ順は #290 → 6-16-B）
- 前提: `AUTH_CLIENT_V2 = false` のまま（既定 OFF）。マージ・deploy・フラグ ON・本番 D1 への書き込みはしない。
- 関連: `work/sk-hub-phase6-16/DESIGN.md` §5-1 の 1（6-16-B として残っていた項目）・`work/sk-hub-phase6-14/FIREBASE-ZERO-ROADMAP.md` §4 未決 1

## 1. 何が足りなかったか（実コードで確認した穴）

| 経路 | `main`＋PR #290 の動き | 結果 |
|---|---|---|
| Google / GitHub の未登録ユーザー | `GET /auth/:provider/callback` が `auth_identities(provider, subject)` に無ければ `403 not-linked`（`reason: unlinked`）。自動で作らない・自動でリンクしない | V2 ON だと、新しい Google / GitHub アカウントの人は SK Hub Account を作れない（既存 27 行の人は影響なし） |
| 新 Auth だけで作った SK Hub Account のセッション更新 | `POST /session/refresh` が `lookupFirebaseAccountByUid`（Firebase の `accounts:lookup`）で `disabled` を確認し、**Firebase に居ない uid は `found: false` → `403 disabled` でセッションを失効** | 6-16（SK Hub ID の新規サインアップ）の `hubid_…` のセッションも、6-16-B の `sk_…` のセッションも、Firebase に同じ uid が居ないので更新できない（OAuth callback はリフレッシュ Cookie しか返さないので、クライアントの最初の `POST /session/refresh` で詰まる）。6-16-B とあわせて最小限の手当てが要る |

## 2. 設計（最小・安全）

1. **`GET /auth/:provider/callback`（`_workers/auth/src/worker.js`）** — `auth_identities(provider, subject)` に**行が無い場合だけ**の分岐を追加（既存の行があるログインは従来のまま）。
   - 対象は **Google / GitHub の、メール確認済み（`emailVerified === true`）で有効なメールがあるプロフィール**だけ（`src/oauth.js` の `canCreateFirstAccount`。`completeOAuthProfile` の検証に加えた二重のガード）。
     - LINE / Kakao はメールを取らないので対象外。**Microsoft も対象外**（どちらも未登録なら従来どおり `403 not-linked` / `reason: unlinked`）。
     - メール未確認のプロフィールは従来どおり作らない（Google / GitHub とも `completeOAuthProfile` が `403 email-not-verified`）。
   - **同じメールが `auth_identities` の別アカウントに既にあるときは作らない・自動リンクしない**（`findAuthIdentityByEmail`）。`return_to` に `#sk-auth-error=link-needed` を付けて `302`（セッションは出さない。OAuth の state Cookie は即削除）。
     - callback はブラウザのトップレベル遷移なので、JSON を返すと画面に JSON が出るだけになる。LINE / Kakao の戻りと同じ既存のハッシュ `#sk-auth-error=<理由>` に載せ、アカウントのページ（`assets/hub/account.js` の `externalResult` → `account/account-page.js` の `RETURN_ERRORS`）が文言を出す。理由の種類だけを載せ、メール・subject・トークンは URL に載せない。
   - 同じメールが無ければ、**新しい `account_uid`（`sk_` + base64url 16 バイト = 22 文字。`newOAuthAccountUid`）** を発行し、`auth_identities` に 1 行 `INSERT`（`insertAuthIdentity`）→ セッション発行 → `return_to` へ `302`（成功経路は従来と同じ）。
     - 同時に同じ `(provider, subject)` を処理した callback が先に勝った（PRIMARY KEY の衝突）ときは、読み直した行の `account_uid` で続ける（二重に作らない）。
     - アカウント本体（`accounts/{uid}`）はここでは作らない。クライアントが未登録（`GET /me/account` が `account: null`）として規約同意の画面を出し、既存の `POST /me/account`（data.sk-hub.jp）で作る（6-16 と同じ受け皿。フロントの新しい画面・API は要らない）。
   - 新 Auth だけで作った uid（`hubid_…` / `sk_…`。`src/claims.js` の `isNewAuthAccountUid`）は、Firebase に対応するアカウントが無いので **Firebase の disabled 確認（`accounts:lookup`）を呼ばない**（callback と `/session/refresh` の 2 か所）。呼ぶと「Firebase にアカウントが無い」＝ `disabled` 扱いになり、初回ログイン・セッション更新ができない。
     - 既存の Firebase Auth の uid（接頭辞なしの 28 文字英数字）はこれに当たらないので、**既存 27 行の `disabled` 確認・ログイン・更新は従来のまま**（`isNewAuthAccountUid` の正規表現は `hubid_` / `sk_` + 22 文字だけに一致）。
2. **フロント（`account/account-page.js`）** — `RETURN_ERRORS` に `link-needed` の文言を 1 行追加しただけ（V2 のときだけ届く。既存の `#sk-auth-error` の仕組みをそのまま使う）。
3. スキーマ変更・新しいシークレット・新しいバインディング・新しいルートは**無し**（`schema.sql` は変えない。本番 D1 への書き込みもしない）。

### 安全ガード（まとめ）

- 自動で作るのは **Google / GitHub かつ `emailVerified === true` かつ有効なメールあり**の未登録プロフィールだけ。それ以外は従来のエラー（`403 not-linked` / `403 email-not-verified`）。
- 同じメールが `auth_identities` に既にあれば、**作らず・リンクせず** `link-needed`（二重の SK Hub Account を作らない）。
- 既存行（`auth_identities` 27 行）のログイン・メール更新・`disabled` 確認は一切変えない。
- 新しい `sk_…` の uid は発行前に D1 の既存行と突き合わせない（128 ビット乱数。衝突は実質ゼロ）。`auth_identities` の制約違反だけは読み直しで回復する。
- `AUTH_CLIENT_V2 = false` のあいだ、本番のフロントは新 Auth の OAuth を使わない（`/auth/:provider/start` へは行かない）。

### なぜこの形にしたか

- 6-16（SK Hub ID）と同じ「うすいセッション → 未登録 → 規約同意 → `POST /me/account`」経路に乗るので、新しい画面・新しい API・フロントの切替が要らない。
- `link-needed` は既存の `#sk-auth-error` の仕組み（LINE / Kakao の戻り）に乗せたので、アカウントのページ側は文言の追加だけで済む。

## 3. 変更ファイル

| ファイル | 変更 |
|---|---|
| `_workers/auth/src/worker.js` | `handleOAuthCallback` の未登録分岐（`canCreateFirstAccount`・`findAuthIdentityByEmail` → `#sk-auth-error=link-needed` の 302・`insertAuthIdentity`・衝突時の読み直し）、新 Auth uid は Firebase の disabled 確認を呼ばない（callback と `/session/refresh`）、`authErrorReturnUrl`、コメント |
| `_workers/auth/src/oauth.js` | `OAUTH_FIRST_ACCOUNT_PROVIDERS`（google / github）と `canCreateFirstAccount(provider, profile)` |
| `_workers/auth/src/identities.js` | `newOAuthAccountUid()`（`sk_` + 22 文字）と `insertAuthIdentity()` |
| `_workers/auth/src/claims.js` | `isNewAuthAccountUid(uid)`（`hubid_…` / `sk_…` の判定） |
| `_workers/auth/test.mjs` | 偽 D1 に `auth_identities` の `INSERT`（重複は D1 と同じく失敗）と同時挿入のフックを追加。純粋関数のテスト、Google の未登録の既存テストを新しい動きに更新、`Phase 6 PR 6-16-B` の節（下記） |
| `_workers/auth/README.md` | `/auth/:provider/callback`・`/session/refresh`・エラー一覧・OAuth の説明・テストの記述を更新 |
| `account/account-page.js` | `RETURN_ERRORS` に `link-needed` の文言 |
| `work/sk-hub-phase6-14/FIREBASE-ZERO-ROADMAP.md` | §4 未決 1 に 6-16-B の状況を追記 |
| `work/sk-hub-phase6-16-b/DESIGN.md` | この文書（新規） |

## 4. テスト（2027-01-01・Node v22.24.0）

```
node _workers/auth/test.mjs                         auth claims: all tests passed / auth worker: all tests passed
node assets/hub/account-session.test.mjs            account-session tests: ALL PASSED (148 checks)
node assets/hub/auth-client.test.mjs                auth-client tests: ALL PASSED (119 checks)
node _build/account-csp.test.mjs                    account-csp tests: ALL PASSED (49 checks)
node _workers/security-headers.test.mjs             security headers: all tests passed
node assets/hub/artichoke-sso.test.mjs / artichoke-connect.test.mjs  all tests passed
node _workers/sso/test.mjs / _workers/hub-id/test.mjs  all tests passed
node --experimental-sqlite assets/hub/data-api.test.mjs   data-api tests: ALL PASSED (148 checks)
node --experimental-sqlite assets/hub/apps-api.test.mjs   ALL PASSED (207 checks)
node --experimental-sqlite assets/hub/admin-api.test.mjs  ALL PASSED (336 checks)
cd _workers/auth && wrangler deploy --dry-run       成功（--dry-run: exiting now.）
```

- `_workers/auth/test.mjs` の追加分（`Phase 6 PR 6-16-B` の節と純粋関数）:
  - `canCreateFirstAccount`（Google / GitHub のメール確認済みだけ true。Microsoft・LINE・Kakao・未確認・メールなし・subject なしは false）、`newOAuthAccountUid` / `isNewAuthAccountUid` の形
  - Google のメール確認済みの未登録プロフィール → `sk_…` の account_uid で `auth_identities` に 1 行・小文字のメール・セッション・`Set-Cookie: __Host-sk_auth_rt`・state Cookie は即削除・Firebase の `accounts:lookup` を呼ばない → `/session/refresh` でアクセストークン（`sub`・`login_provider: google`・`google: true`・`sso: true`）→ `/session/me` が通る
  - 2 回目のログイン（同じ subject）→ 同じ account_uid・行は増えない・新しいセッション・`return_to` へ戻す
  - GitHub のメール確認済みの未登録プロフィール → 同じく作る（primary かつ verified のメールだけ・小文字）。refresh のトークンは `login_provider: github`・`google` クレームなし
  - 同じメールが `auth_identities` の別アカウントに既にある（Google / GitHub）→ `302` で `Location` が `return_to` + `#sk-auth-error=link-needed`（`return_to` のパス・クエリはそのまま）、リフレッシュトークンを出さない・セッションを作らない・行を作らない・既存行を書き換えない・URL にメールを載せない
  - メール未確認（Google `email_verified: false` / GitHub の primary が未確認）→ `403 email-not-verified`・行もセッションも作らない
  - Microsoft の未登録（メール確認済み）→ 従来どおり `403 not-linked`（`reason: unlinked`）・行を作らない
  - 同時に同じ `(provider, subject)` を処理した callback が先に書いた → 読み直した行の account_uid でセッション・行は 1 つだけ
  - 6-16 の受け皿（`hubid_…` の uid）のセッションも `/session/refresh` で Firebase の `accounts:lookup` を呼ばずに更新できる
- LINE / Kakao の未登録 → `403 not-linked`、既存 `auth_identities` の行のログイン、Firebase で `disabled` のアカウント → `403 disabled` は既存のテストのまま（すべて PASS）。

## 5. 影響しないもの

- 既存の `auth_identities` 27 行（google 19・github 3・line 4・kakao 1）のログイン・メール更新・`disabled` 確認は変えていない。
- LINE / Kakao / Microsoft の未登録の `403 not-linked`、Google / GitHub のメール未確認の `403 email-not-verified` は従来のまま。
- 6-16（SK Hub ID の新規サインアップ）の動きは変えていない（`/session/refresh` の Firebase 確認を飛ばす分だけ、`hubid_…` のセッションが更新できるようになる）。
- `AUTH_CLIENT_V2 = false` のあいだ、本番のフロントは新 Auth の OAuth を使わない。

## 6. 残る手順・未決（この PR ではやらない）

1. **V2 ON の前の実機確認**: Google / GitHub の実アカウントで「未登録 → 初回アカウント作成 → 規約同意 → `POST /me/account` → アカウントのページ」の通しと、同じメールが既にあるときの `link-needed` の表示（`account.sk-hub.jp` で）。callback URL は登録済み（6-14 の確認事項）。
2. **SK Hub ID 側の同じメールとの突き合わせはしていない**: この判定は `auth_identities`（OAuth の対応表）だけを見る。SK Hub ID の既存ユーザー（`hub_identities` / `auth_credentials`）に同じメールの人がいて、その人が Google で初めてログインすると、別の `sk_…` の SK Hub Account ができる余地が残る（6-16 のサインアップ側も `auth_identities` だけを見る同じ形）。必要なら 6-15（Firebase 読み取り撤去・`hub_identities` の D1 移行）のときに、hub-data の `accounts` も含めたメールの突き合わせを入れる。
3. **後付けのリンク API が無い**: `link-needed` は「前に使った方法でログインしてください」と伝えるだけで、V2 ではあとから Google を足す連携がまだできない（6-14 §5-1 の 4）。`link-needed` の人が前に使った方法で入れるなら問題ない。
4. **callback の失敗表示**: `#sk-auth-error` を読むのはアカウントのページ（`/account/`）だけ。他の `return_to` のページに戻ったときや、`not-linked` など他のエラーは従来どおり JSON がそのまま返る（6-14 §5-1 の 5 で別途）。
5. **Firebase の `disabled` 確認の撤去（6-15）**: 新 Auth の uid だけを飛ばす最小限の手当て。`accounts:lookup` 自体の撤去・`verify.js` の Firebase JWKS・Firestore 読みは 6-15 のまま。
6. **Microsoft は対象外のまま**（未登録なら `403 not-linked`）。対象にするなら `OAUTH_FIRST_ACCOUNT_PROVIDERS` に `microsoft` を足すだけだが、Azure のアプリ登録待ちのため今回は入れていない。

## 7. ロールバック

- 本 PR は `main` にマージするまで本番に何も起きない（deploy はしない）。マージ後に deploy した場合も、`AUTH_CLIENT_V2 = false` のあいだはフロントは新 Auth の OAuth を使わない。
- 戻すときはこの PR の revert（または deploy 前の版を `wrangler deploy`）。PR #290 とは独立して revert できる（base は #290 のブランチだが、変更は別ファイル・別関数に閉じている）。
