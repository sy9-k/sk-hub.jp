# パスキーの対応表移行 SQL テンプレート（sk-api `passkeys` → sk-hub-auth `auth_passkeys`）

**この文書の SQL はまだ実行しない（Phase 6 PR 6-12-D は実装とテストだけ。D1 への書き込みはしない）。**
`id`（クレデンシャル ID）・`uid`・`public_key` は個人に紐づく値なので、このリポジトリ・ログ・PR には書かない。実行時にプレースホルダを実値に差し替える。

- 移行元: Cloudflare D1 `sk-api`（database_id `134fc54a-e44b-46f3-9cf5-9f2090b56da1`）の `passkeys`
  - 列: `id, uid, rp_id, public_key, counter, transports, name, created_at, used_at`
  - 2027-01-02 時点の実測（メタ情報のみ）: **2 行・2 uid**、`rp_id` は両方とも `sk-hub.jp`、`counter` は両方 0、`public_key` は 103 文字の base64url（COSE の EC P-256 鍵）、`id` は 22〜27 文字の base64url
- 移行先: Cloudflare D1 `sk-hub-auth`（database_id `143f74d2-b8e7-4314-a713-c666cb3cdfe7`）の `auth_passkeys`
  - 先に `_workers/auth/schema.sql` を適用して表を作る（`CREATE TABLE IF NOT EXISTS auth_passkeys`・`auth_passkey_challenges`）
  - 列の意味は同じ（`id` = クレデンシャル ID、`uid` = SK Hub Account の UID（`account_uid`）、`rp_id`、`public_key` = COSE の base64url、`counter`、`transports`、`name`、`created_at`、`used_at`）
  - **値をそのまま入れる**（公開鍵の形式・rp_id を変えない。rp_id は `sk-hub.jp` のままなので、移行後も同じパスキーでログインできる）
- 移行後: `POST /passkey/login/options` → `POST /passkey/login/verify` は `auth_passkeys(id, rp_id='sk-hub.jp')` を引き、`uid` の既存アカウントで新しいセッション（`login_provider: "passkey"`）を発行する。
- `sk-api` 側の `passkeys` は移行後も**消さない**（ロールバック用）。

## 1. 移行元から読み取る（SELECT のみ・読み取り専用。生の値は出さない）

```bash
cd _workers/auth
# 件数と形式のメタ情報だけ（値は出さない）
npx wrangler d1 execute sk-api --remote \
  --command="SELECT COUNT(*) AS n, COUNT(DISTINCT uid) AS uids, MIN(LENGTH(id)) AS min_id_len, MAX(LENGTH(id)) AS max_id_len, MIN(LENGTH(public_key)) AS min_pk_len, MAX(LENGTH(public_key)) AS max_pk_len, MIN(counter) AS min_counter, MAX(counter) AS max_counter FROM passkeys"
# 期待: n=2 / uids=2 / min_id_len=22 / max_id_len=27 / min_pk_len=103 / max_pk_len=103 / counter は 0

npx wrangler d1 execute sk-api --remote \
  --command="SELECT rp_id, COUNT(*) AS n FROM passkeys GROUP BY rp_id ORDER BY rp_id"
# 期待: sk-hub.jp 2
```

## 2. 移行先の現在の件数（読み取り専用）

```bash
npx wrangler d1 execute sk-hub-auth --remote \
  --command="SELECT COUNT(*) AS n FROM auth_passkeys"
# 期待（移行前）: 0
```

## 3. 移行先へ INSERT（移行のときだけ実行。ここでは実行しない）

`sk-api` から `id, uid, rp_id, public_key, counter, transports, name, created_at, used_at` の 2 行を取得し、`<ID_1>` などのプレースホルダを実値に置き換えて 1 行ずつ実行する（値は画面・ログ・PR に出さない）。
`INSERT OR IGNORE` なので、同じ `id` がすでにあれば何もしない（再実行で壊れない）。

```sql
-- sk-hub-auth に実行する。2 行ぶん
INSERT OR IGNORE INTO auth_passkeys (id, uid, rp_id, public_key, counter, transports, name, created_at, used_at)
VALUES ('<ID_1>', '<UID_1>', 'sk-hub.jp', '<PUBLIC_KEY_1>', 0, '<TRANSPORTS_1>', '<NAME_1>', <CREATED_AT_1>, <USED_AT_1>);

INSERT OR IGNORE INTO auth_passkeys (id, uid, rp_id, public_key, counter, transports, name, created_at, used_at)
VALUES ('<ID_2>', '<UID_2>', 'sk-hub.jp', '<PUBLIC_KEY_2>', 0, '<TRANSPORTS_2>', '<NAME_2>', <CREATED_AT_2>, <USED_AT_2>);
```

- 2 uid は `auth_identities`（google / github / line / kakao）とも `sk-hub-data.accounts` とも同じ `uid`（アカウントは変えない）。

## 4. 移行後の確認（読み取り専用）

```bash
npx wrangler d1 execute sk-hub-auth --remote \
  --command="SELECT COUNT(*) AS n, COUNT(DISTINCT uid) AS uids, COUNT(DISTINCT rp_id) AS rps FROM auth_passkeys"
# 期待: n=2 / uids=2 / rps=1

# 行レベルの突き合わせ（値は出さず真偽だけ。移行元の 2 行を取得して Python 等で比較する）
```

## 5. 実ログインでの確認（移行のあと 1 件ずつ）

1. `https://account.sk-hub.jp/`（または `https://sk-hub.jp/`）からパスキーでログインし、`POST /passkey/login/verify` が `200` を返すこと。
2. ログイン後に `auth_passkeys.counter` / `used_at` が更新されること（0 のままの認証器もある）。

## 6. LIFF（LINE ミニアプリ）

- データ移行は不要（6-12-C で移した `auth_identities` の `line` 4 行をそのまま使う）。
- `wrangler.jsonc` の vars `LINE_LIFF_CHANNEL_IDS`（`2011967990,2011967991,2011967992,2012009401`。旧 `sk-api` の `LIFF_CHANNEL_IDS` と同じ公開値）が必要。未設定のあいだは `LINE_LOGIN_CHANNEL_ID` だけを許可する。
- 旧 `sk-api` の `POST /auth/liff` は `create: true` で新規 uid を作っていたが、新 Auth は自動でアカウントを作らない（`403 not-linked`）。LINE だけの新規ユーザーを作る必要があるかは別途判断。

## 7. ロールバック

`sk-hub-auth` の `auth_passkeys` / `auth_passkey_challenges` から移した行を消せば元に戻る（`sk-api` の `passkeys` は残してあるので、旧ログイン経路はそのまま動く）。

```sql
-- 移行を戻すときだけ
DELETE FROM auth_passkeys;
DELETE FROM auth_passkey_challenges;
```
