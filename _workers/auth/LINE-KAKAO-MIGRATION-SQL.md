# LINE / Kakao の対応表移行 SQL テンプレート（sk-api `logins` → sk-hub-auth `auth_identities`）

**この文書の SQL はまだ実行しない（6-12-C で実行する）。** 6-12-B（この PR）は実装とテストだけで、D1 への書き込みはしない。
値（`sub` / `uid`）は個人情報なので、このリポジトリ・ログ・PR には書かない。実行時にプレースホルダを実値に差し替える。

- 移行元: Cloudflare D1 `sk-api`（database_id `134fc54a-e44b-46f3-9cf5-9f2090b56da1`）の `logins`
  - 列: `provider, sub, uid, name, linked_at, used_at`（PRIMARY KEY `(provider, sub)`・UNIQUE `(uid, provider)`）
  - 対象: `provider IN ('line', 'kakao')`。調査時点（2027-01-01）で **line 4 行・kakao 1 行（5 uid）**
- 移行先: Cloudflare D1 `sk-hub-auth`（database_id `143f74d2-b8e7-4314-a713-c666cb3cdfe7`）の `auth_identities`
  - 列: `provider, subject, account_uid, email, created_at, updated_at`（PRIMARY KEY `(provider, subject)`）
  - `account_uid` には `logins.uid` をそのまま入れる（既存の SK Hub Account の UID を変えない）
  - `email` は LINE / Kakao では取らないので空文字 `''`
- 移行後: `/auth/line/callback`・`/auth/kakao/callback` は ID トークンの `sub` で `auth_identities(provider, subject)` を引き、`account_uid` の既存アカウントでセッションを発行する（未登録なら `403 not-linked`）。
- `sk-api` 側の `logins` は移行後も**消さない**（ロールバック用）。

## 1. 移行元から読み取る（SELECT のみ・読み取り専用）

```bash
cd _workers/auth
npx wrangler d1 execute sk-api --remote \
  --command="SELECT provider, sub, uid, linked_at, used_at FROM logins WHERE provider IN ('line','kakao') ORDER BY provider, linked_at"
```

件数の確認（生の値は出ない）:

```bash
npx wrangler d1 execute sk-api --remote \
  --command="SELECT provider, COUNT(*) AS n FROM logins WHERE provider IN ('line','kakao') GROUP BY provider ORDER BY provider"
-- 期待: line 4 / kakao 1
```

## 2. 移行先の現在の件数（読み取り専用）

```bash
npx wrangler d1 execute sk-hub-auth --remote \
  --command="SELECT provider, COUNT(*) AS n FROM auth_identities GROUP BY provider ORDER BY provider"
-- 期待（移行前）: google 19 / github 3
```

## 3. 移行先へ INSERT（6-12-C で実行。ここでは実行しない）

`<LINE_SUB_1>` などのプレースホルダを 1 行ずつ実値に置き換えて実行する（`subject` と `account_uid` は `logins` の `sub` / `uid` の値）。
`INSERT OR IGNORE` なので、同じ `(provider, subject)` がすでにあれば何もしない（再実行で壊れない）。
`created_at` / `updated_at` は `logins.linked_at`（無ければ現在時刻）を使う。

```sql
-- sk-hub-auth に実行する。5 行ぶん（line 4・kakao 1）
INSERT OR IGNORE INTO auth_identities (provider, subject, account_uid, email, created_at, updated_at)
VALUES ('line', '<LINE_SUB_1>', '<UID_1>', '', <LINKED_AT_1>, <LINKED_AT_1>);

INSERT OR IGNORE INTO auth_identities (provider, subject, account_uid, email, created_at, updated_at)
VALUES ('line', '<LINE_SUB_2>', '<UID_2>', '', <LINKED_AT_2>, <LINKED_AT_2>);

INSERT OR IGNORE INTO auth_identities (provider, subject, account_uid, email, created_at, updated_at)
VALUES ('line', '<LINE_SUB_3>', '<UID_3>', '', <LINKED_AT_3>, <LINKED_AT_3>);

INSERT OR IGNORE INTO auth_identities (provider, subject, account_uid, email, created_at, updated_at)
VALUES ('line', '<LINE_SUB_4>', '<UID_4>', '', <LINKED_AT_4>, <LINKED_AT_4>);

INSERT OR IGNORE INTO auth_identities (provider, subject, account_uid, email, created_at, updated_at)
VALUES ('kakao', '<KAKAO_SUB_1>', '<UID_5>', '', <LINKED_AT_5>, <LINKED_AT_5>);
```

- 5 uid のうち **2 件は google / github の `auth_identities` とも同じ `account_uid`** を持つ（行は増えるが、アカウントは同じ）。残り 3 件は LINE / Kakao のみの uid。
- メールが同じというだけの自動リンクはしない。`account_uid` は必ず `logins.uid` の値を使う。

## 4. 移行後の確認（読み取り専用）

```bash
npx wrangler d1 execute sk-hub-auth --remote \
  --command="SELECT provider, COUNT(*) AS n FROM auth_identities GROUP BY provider ORDER BY provider"
-- 期待: google 19 / github 3 / line 4 / kakao 1

# 移行元と移行先の突き合わせ（件数だけ。値は出さない）
npx wrangler d1 execute sk-hub-auth --remote \
  --command="SELECT COUNT(*) AS n FROM auth_identities WHERE provider IN ('line','kakao')"
-- 期待: 5

# どの account_uid にも google/github 以外の重複がないか（行数だけ）
npx wrangler d1 execute sk-hub-auth --remote \
  --command="SELECT account_uid, COUNT(*) AS n FROM auth_identities GROUP BY account_uid HAVING n > 1"
```

## 5. 実ログインでの突き合わせ（6-12-C で 1 件ずつ）

1. LINE Developers のチャネル `2012009401` の Callback URL に `https://auth.sk-hub.jp/auth/line/callback` を追加する（既存の `https://api.sk-hub.jp/auth/callback/line` は残す）。
2. Kakao Developers の Redirect URI に `https://auth.sk-hub.jp/auth/kakao/callback` を追加する（既存の `https://api.sk-hub.jp/auth/callback/kakao` は残す）。
3. `cd _workers/auth` で `LINE_LOGIN_CHANNEL_SECRET` と `KAKAO_CLIENT_SECRET` を Vault から `wrangler secret put` で投入する（値は画面・ログ・PR に出さない）。
4. 実際に LINE / Kakao でログインし、ID トークンの `sub` が `logins.sub` と一致するか確認する（LINE は `U` + 32 hex、Kakao は数字）。**一致しない場合は `logins.sub` を正として `auth_identities.subject` を当て直す。**

```sql
-- 当て直しの例（6-12-C で必要になったときだけ。ここでは実行しない）
UPDATE auth_identities SET subject = '<LOGINS_SUB>', updated_at = <NOW>
WHERE provider = '<line|kakao>' AND subject = '<ID_TOKEN_SUB>' AND account_uid = '<UID>';
```

## 6. ロールバック

移行先の `auth_identities` から `provider IN ('line','kakao')` の行を消せば元に戻る（`sk-api` の `logins` は残してあるので、旧ログイン経路はそのまま動く）。

```sql
-- 6-12-C で戻すときだけ
DELETE FROM auth_identities WHERE provider IN ('line','kakao');
```
