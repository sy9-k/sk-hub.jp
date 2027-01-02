# 移行前 SK Hub ID 2 人の引き継ぎ（A案・再設定メール方式）手順と SQL テンプレート

**この文書の手順・SQL はまだ実行しない（SK の承認後に実行する）。** PR 6-16-C は実装・テスト・手順の準備までで、本番 D1 への書き込み・メール送信・デプロイはしない。
uid・メールアドレスは個人情報なので、このリポジトリ・ログ・PR・チャットには書かない。実行時に D1 から読み取ってプレースホルダを実値に差し替える。

- 対象: Cloudflare D1 `sk-hub-data`（database_id `b179836a-6720-45b9-95ee-970d7d6655dd`）の `hub_identities` のうち `kind = 'hub_id'` の **2 人**（2027-01-02 読み取り。生の値は出さない）
  - 2 人とも `kind = hub_id`・`status = active`・`email_verified = 1`・`email` あり・`account_uid == identity_uid`（同じ uid）
  - 1 人は `sk-hub-data.accounts` の行があり、`sk-hub-auth.auth_identities` にも同じ `account_uid` の行がある（google・github は同じメール、kakao はメール空）
  - もう 1 人は `accounts` の行が無い「作成途中」（`auth_identities` にも無い）。下の「作成途中の人」を参照
- 移行先: Cloudflare D1 `sk-hub-auth`（database_id `143f74d2-b8e7-4314-a713-c666cb3cdfe7`）の `auth_credentials`（2027-01-02 時点は **0 行**）・`auth_email_tokens`（0 行）
- ゴール: 2 人が **Firebase を閉じた後も** 新 Auth の SK Hub ID（メール＋パスワード）でログインできるようにする。旧パスワードは Firebase にしか無い（忘れている前提）ので、**仮 credential を D1 に置いてから Resend の再設定メールで新しいパスワードを決めてもらう**（A案）

## 1. なぜ「仮 credential」が要るか（コードの事実・2027-01-02 時点の main `56884b9`）

| 手順 | 実装 | 仮 credential が無いとき |
|---|---|---|
| `POST /auth/password/reset/request`（`src/account-api.js` の `handlePasswordResetRequest`） | `findCredentialByEmail(env, email)` で `auth_credentials` を引き、行があって `source != signup_pending` のときだけ `auth_email_tokens(reset_password)` を発行して `sendAuthMail`（Resend） | 行が無いと **200 `{ ok: true }` を返すだけでメールは送られない**（列挙防止のため応答は同じ）。`auth_identities` や `hub_identities` からは引かない |
| `POST /auth/password/reset/confirm`（`handlePasswordResetConfirm`） | `findCredentialByUid(env, row.uid)` が**必須**（無ければ 400 `invalid-token`）。トークンを CAS で単回消費 → `credentialUpsertStatement`（`INSERT … ON CONFLICT(uid) DO UPDATE`。`source` と `created_at` は既存の値を残す）→ `account_uid` と `uid` のセッションを全失効 | 行が無いと確定できない |

- `auth_identities` は OAuth の対応表（google / github / line / kakao）専用。`password` の行を足しても使われない（パスワードは `auth_credentials`、`/auth/methods` も `credentialForSession` → `auth_credentials` を見る）。**`auth_identities` には触らない。**
- メール重複の確認は reset の request / confirm とも**行わない**（`emailInUse` は使わない）。2 人のメールは `auth_identities` のうち同じ `account_uid` の行（google・github）にだけ一致し、別アカウントの行には一致しない（2027-01-02 確認）。
- 再設定リンクは `https://account.sk-hub.jp/account/id/reset/?token=…`（`resetLink`）。有効期限 1 時間・単回消費・同じ uid で再発行すると前のトークンは無効。
- リンクを開いた画面（`account/id/id-page.js` の `initReset`）と確定（`confirmHubIdPasswordReset` → `assets/hub/auth-client.js` の `confirmPasswordReset`）は **`AUTH_CLIENT_V2` に関係なく常に新 Auth の `/auth/password/reset/confirm` を呼ぶ**。
- 一方、**`AUTH_CLIENT_V2 = false` のあいだは画面の「再設定メールを送る」ボタン（`sendHubIdPasswordReset` → Firebase の `sendPasswordResetEmail`）と、`/account/id/`・`/account/` のパスワードログイン（Firebase）は従来どおり Firebase を見る**。
  - そのため、フラグが OFF のあいだに新 Auth の再設定メールを出すには、下の 3. のとおり **API を直接呼ぶ**（`POST https://auth.sk-hub.jp/auth/password/reset/request`）
  - 再設定で決めた新しいパスワードでの画面ログインは、`AUTH_CLIENT_V2 = true` に切り替えたあと（または新 Auth の API に直接）

## 2. 仮 credential の形（`scripts/hub-id-reset-seed-sql.mjs` が作る SQL）

```sql
-- sk-hub-auth に実行する（2 人なら 2 文。実際の uid・メール・salt・hash は実行時に差し替える）
INSERT OR IGNORE INTO auth_credentials (uid, email, scheme, iterations, salt, password_hash, source, created_at, updated_at)
VALUES ('<UID_1>', '<EMAIL_1>', 'pbkdf2-sha256', 100000, '<SALT_1>', '<HASH_1>', 'firebase_lazy', <NOW>, <NOW>);

INSERT OR IGNORE INTO auth_credentials (uid, email, scheme, iterations, salt, password_hash, source, created_at, updated_at)
VALUES ('<UID_2>', '<EMAIL_2>', 'pbkdf2-sha256', 100000, '<SALT_2>', '<HASH_2>', 'firebase_lazy', <NOW>, <NOW>);
```

- `uid` = `hub_identities.identity_uid`、`email` = `hub_identities.email`（小文字）
- `salt` = 16 バイト乱数の base64url（22 文字）・`password_hash` = 32 バイト乱数の base64url（43 文字）。**どのパスワードとも一致しない**ので、`verifyPassword` は必ず false（`source` は `firebase_lazy` のまま = 移行前 SK Hub ID の解決規則を使う）
- `INSERT OR IGNORE`: 同じ `uid` の行がすでにあれば何もしない（再実行で壊れない・再設定済みの本物のハッシュを上書きしない）
- **注意（仮 credential のあいだ）**: `auth_credentials` に行があるメールのパスワードログインは D1 だけで照合し、間違っていても Firebase に戻らない（`401 invalid-credentials`）。つまり仮 credential を置いた瞬間から、その人の**旧 Firebase パスワードは新 Auth では通らない**（`AUTH_CLIENT_V2 = false` のあいだの画面ログインは Firebase を見るので影響なし）。フラグを ON にする前に新しいパスワードを決めてもらう（下の順序）。

## 3. SK 承認後の実行手順（ここでは実行しない）

前提: `PATH="/workspace/.local/node/bin:$PATH"`（node / wrangler）。作業ディレクトリは `repos/sk-hub.jp`。

### 3-0. 前提の確認（読み取り専用・生の値は出さない）

```bash
cd _workers/auth
# auth_credentials は 0 行のままか
npx wrangler d1 execute sk-hub-auth --remote --command="SELECT COUNT(*) AS n FROM auth_credentials"
# 仮 credential がまだ無い 2 人が対象か（件数だけ）
node scripts/hub-id-reset-seed-sql.mjs > /dev/null
#  → 標準エラーに "seed statements: 2 / identities: 2 / ..." と出れば対象は 2 人
```

- 「作成途中の人」（`accounts` の行が無い方）を作れるようにする **PR 6-16-C のマージ・デプロイが先**（下の §5）。デプロイ前にこの人の再設定だけしても、新しいパスワードでログインすると `403 not-linked (create-account)` のままになる。
- Firebase（Firestore）がまだ読めること: reset/request は `resolveAccountUidForIdentity` → `src/firestore.js` の `readHubIdentity`（SA で Firestore REST）を読む。`SA_PRIVATE_KEY`・`SA_EMAIL`・`FIREBASE_PROJECT` が本番 `sk-hub-auth` に設定済みか（`wrangler secret list` で名前だけ確認）。**Firestore が読めないと reset/request は `502 upstream` を返す**（そのときはメールは出ない・トークンも発行されない）。

### 3-1. 仮 credential を入れる（書き込み）

```bash
# SQL を一時ファイルへ（個人情報が入る。リポジトリには置かず、実行後に消す）
node _workers/auth/scripts/hub-id-reset-seed-sql.mjs > /tmp/sk-hub-id-reset-seed.sql
cd _workers/auth
npx wrangler d1 execute sk-hub-auth --remote --file=/tmp/sk-hub-id-reset-seed.sql
rm -f /tmp/sk-hub-id-reset-seed.sql
```

確認（読み取り専用。値は出さず件数・状態だけ）:

```bash
npx wrangler d1 execute sk-hub-auth --remote --command="SELECT COUNT(*) AS n, SUM(CASE WHEN updated_at = created_at THEN 1 ELSE 0 END) AS placeholder FROM auth_credentials"
# 期待: n=2 / placeholder=2（仮 credential のまま）
```

### 3-2. 再設定メールを送る（Resend。1 人ずつ）

```bash
# フラグ OFF のあいだは画面のボタンが Firebase にメールを出してしまうため、新 Auth の API を直接呼ぶ
curl -sS -X POST https://auth.sk-hub.jp/auth/password/reset/request \
  -H 'Origin: https://account.sk-hub.jp' -H 'Content-Type: application/json' \
  --data '{"email":"<EMAIL_1>"}'
# 期待: {"ok":true}（200）。存在するメールでも無いメールでも同じ応答）
# 502 upstream → Firestore 読み取りの失敗／503 mail-not-configured → RESEND_API_KEY 未設定／429 rate-limited → 回数制限
```

- メールの件名は「[SK Hub] パスワードの再設定」、リンクは `https://account.sk-hub.jp/account/id/reset/?token=…`（1 時間で期限切れ）。
- 上限: 同じメールは `rp:<SHA-256(email)>` の回数制限（RATE_LIMIT）、IP 単位で 30 回/分。再発行すると前のトークンは無効になる（新しいリンクだけ有効）。
- 本人がリンクを開き、新しいパスワード（8〜128 文字・メールアドレスと同じにしない）を入力して確定する。画面は `POST /auth/password/reset/confirm` を呼び、成功すると `auth_credentials` の仮ハッシュが本物の PBKDF2 ハッシュに置き換わる。

### 3-3. 再設定できたか確認（読み取り専用。値は出さない）

```bash
npx wrangler d1 execute sk-hub-auth --remote --command="SELECT COUNT(*) AS n, SUM(CASE WHEN updated_at > created_at THEN 1 ELSE 0 END) AS reset_done, SUM(CASE WHEN updated_at = created_at THEN 1 ELSE 0 END) AS placeholder FROM auth_credentials"
# 期待（1 人終わったところ）: n=2 / reset_done=1 / placeholder=1
npx wrangler d1 execute sk-hub-auth --remote --command="SELECT source, COUNT(*) AS n FROM auth_credentials GROUP BY source"
# 期待: firebase_lazy 2（再設定後も source は firebase_lazy のまま・created_at も仮 credential のときの値）
npx wrangler d1 execute sk-hub-auth --remote --command="SELECT purpose, COUNT(*) AS n, SUM(CASE WHEN used_at IS NULL THEN 1 ELSE 0 END) AS unused FROM auth_email_tokens GROUP BY purpose"
# 期待: reset_password の未使用 0〜1（使い切れなかったトークンは 1 時間で期限切れ・7 日後に掃除）
```

- 再設定の確定で、その `account_uid`（= `identity_uid`）の `auth_sessions` が全部失効する（2027-01-02 時点で「作成済みの人」に有効な新 Auth セッションが 28 本: google 25・sso 1・github 2）。新 Auth のセッションでログインしていた画面はログアウトされる（再設定画面にも「これまでのログインはログアウトされます」と表示。仕様どおり）。

### 3-4. 2 人目も 3-2〜3-3 を繰り返す。

### 3-5. ログインの確認（`AUTH_CLIENT_V2 = true` に切り替えた後、または API に直接）

```bash
# 画面で確かめるとき: https://account.sk-hub.jp/ の「SK Hub ID」フォーム（V2 ON 後は新 Auth へ）
# 2 人とも: 新しいパスワードで 200・login_provider=hub_id。uid は従来の sk_uid（= identity_uid）
# 作成済みの人: そのまま SK Hub Account の画面（/account/）
# 作成途中の人: /account/ が「未登録」→ 規約に同意 → POST /me/account で accounts/{uid} ができる（§5）
```

## 4. ロールバック（仮 credential を戻す）

再設定が済んでいない（`updated_at = created_at` のままの）仮 credential だけを消せば元に戻る（新 Auth でのパスワード照合が Firebase 照合に戻る＝`AUTH_CLIENT_V2 = false` の画面は元から Firebase なので変化なし）。

```sql
-- sk-hub-auth。仮 credential のままの行だけ（再設定済みの本物のハッシュは消さない）
DELETE FROM auth_credentials WHERE uid = '<UID_1>' AND updated_at = created_at;
DELETE FROM auth_credentials WHERE uid = '<UID_2>' AND updated_at = created_at;
-- 未使用の再設定トークンも無効にする
UPDATE auth_email_tokens SET used_at = <NOW> WHERE uid IN ('<UID_1>', '<UID_2>') AND purpose = 'reset_password' AND used_at IS NULL;
```

- 再設定が済んだ行を消すと、新しいパスワードは失われ旧 Firebase パスワード（画面・フラグ OFF のときだけ使える）に戻る。Firebase を閉じた後は戻せないので消さない。

## 5. 作成途中の人（`accounts` の行が無い方）と PR 6-16-C

- 移行前の解決規則（`src/identity.js` の `resolveSkUid`）では、`hub_identities.accountUid == identity_uid` で `accounts/{identity_uid}` がまだ無い人は `not-linked / create-account`。これまでは新 Auth のログインが `403 not-linked (create-account)` を返し、クライアントが従来の Firebase（hub-id broker の `/create-account`）に戻って SK Hub Account を作っていた。
- **再設定メール方式では新しいパスワードが新 Auth の D1 にしか無い**ので、Firebase に戻る道は使えない（Firebase には旧パスワードのまま）。そのままだと 403 のあとログインできず締め出される。
- **PR 6-16-C** は `src/worker.js` の `handlePasswordLogin`（④'）で、`firebase_lazy` の本人が `create-account` の状態のとき、新規サインアップ（③）と同じく `identity_uid` を sk_uid にしたセッション（`new_account: true`）を出し、`/account/` の規約同意 → `POST /me/account`（data.sk-hub.jp）で `accounts` の行を作れるようにする。同じメールが別アカウントの `auth_identities` にあるときは `409 link-needed`（セッションは出さない・自分の `account_uid` の行は除く）。
- この修正は作成途中の人だけでなく、Firebase へのフォールバックが無くなった後（6-15 以降）の旧 SK Hub ID 全般の `create-account` の受け皿になる。
- この人の `accounts` の行ができるまでは `auth/src/firestore.js` が読む Firestore には行が無いので、ログインのたびに `new_account: true` が付く（クライアントは `new_account` を使わず `/account/` が `GET /me/account`（data.sk-hub.jp の D1）で判定するので問題ない）。6-15 で `hub_identities` / `accounts` の読み取りが hub-data D1（`/internal/identities/:id`・`/internal/accounts/:uid`）に替われば `sign-in` になる。

## 6. 旧 0F8 のみの 1 アカウント（アーカイブ方針。2027-01-02 SK 決定）

- `sk-hub-data.accounts` 25 行のうち、`sk-hub-auth.auth_identities` にも `sk-hub-data.hub_identities` にも無い 1 行。旧 `sk-api.logins` の `of8` にだけ紐付き、0F8 は 2026-12-20 に切り離し済みで、いまログイン手段は無い。
- **方針: D1 にデータを温存し、新 Auth のログイン口は作らない・変更しない。**（`auth_credentials` の仮 credential も作らない・再設定メールも送らない・`accounts` の行も消さない・書き換えない）
- `scripts/hub-id-reset-seed-sql.mjs` は `hub_identities` の `kind = 'hub_id'` だけを対象にするので、この 1 人は対象に入らない。

## 7. 変更点（この PR）

- `src/worker.js`: `handlePasswordLogin` ④'（`create-account` のときセッション＋`new_account: true`、別アカウントの同じメールは `409 link-needed`）
- `scripts/hub-id-reset-seed-sql.mjs`: 仮 credential の SQL を作る読み取り専用スクリプト（D1 へは書かない）
- `test.mjs`: 作成途中のログイン（200・`new_account: true`・refresh 可・link-needed 409・自分の行は除外）、仮 credential → 再設定メール → confirm → ログイン（2 人分の形）、仮 credential の SQL の単体テスト
- `README.md`: 6-16-C の追記
