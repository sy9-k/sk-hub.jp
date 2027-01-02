# プロフィール列の追加（`auth_identities.display_name` / `photo_url`）— 反映手順と SQL

**この文書の SQL はまだ実行しない（PR 作成時点では本番 D1 `sk-hub-auth` を変更していない）。** マージ後に、下の順で実行する。

OAuth ログイン（Google / GitHub / Microsoft / LINE / Kakao・LINE LIFF）のプロフィールから取り込んだ表示用の名前・アイコンを
`auth_identities` に保存し、`GET /session/me` の `display_name` / `photo_url` として返す（`assets/hub/account-session.js` が
`user.displayName` / `user.photoURL` に反映する）。追加するのは 2 列だけで、既存の行・`provider` / `subject` / `account_uid` / `email` は変えない。

- 対象: Cloudflare D1 `sk-hub-auth`（database_id `143f74d2-b8e7-4314-a713-c666cb3cdfe7`）の `auth_identities`
  - 追加する列（どちらも `NOT NULL DEFAULT ''`。既存の行は空文字で埋まる）:
    - `display_name TEXT NOT NULL DEFAULT ''` … 表示用の名前（最大 100 文字。前後の空白・制御文字は落とす）
    - `photo_url TEXT NOT NULL DEFAULT ''` … 表示用のアイコンの URL（`https://` だけ。最大 512 文字。`javascript:`・`data:`・`http:` は保存しない）
  - 既存の行は空のまま（次のログインで、そのプロバイダの名前・アイコンが入る。空の値では既存の保存値を消さない）
- スキーマ定義: `_workers/auth/schema.sql` の `auth_identities`（新規作成時は 2 列を含む）

## 反映の順番（`ALTER TABLE` → `sk-hub-auth` デプロイ → Pages 反映）

1. **列を足す（D1）**: 下の「1. 追加」の 2 行を `sk-hub-auth` に実行する
2. **Worker をデプロイ**: `_workers/auth` で `npx wrangler deploy`（`sk-hub-auth`）
3. **Pages を反映**: `assets/hub/account-session.js` の変更を本番 Pages に出す（`main` マージ後の Pages デプロイ）
4. **確認**: 下の「4. 確認」を読み取りで確かめる

> 順番を入れ替えても落ちない（コード側の備え）:
> - `display_name` / `photo_url` の列がまだ無い D1 に Worker を先にデプロイしても、`GET /session/me` は空文字で 200 を返し、
>   OAuth callback / LIFF のログインも保存だけ見送って成功する（`identities.js` の `readAccountProfile` / `updateAuthIdentityProfile` を参照）。
> - ただし、その間にログインした人の名前・アイコンは保存されない（次回ログインで入る）。順番どおり `ALTER TABLE` を先に実行するのが確実。

## 1. 追加（`sk-hub-auth` に実行する。1 回だけ）

先に列が無いことを確かめる:

```bash
cd _workers/auth
npx wrangler d1 execute sk-hub-auth --remote \
  --command="SELECT name FROM pragma_table_info('auth_identities') ORDER BY cid"
# 期待（追加前）: provider, subject, account_uid, email, created_at, updated_at（display_name / photo_url は無い）
```

```sql
-- sk-hub-auth に実行する（2 行）。SQLite の ALTER TABLE は同じ列があると失敗するので、1 回だけ実行する
ALTER TABLE auth_identities ADD COLUMN display_name TEXT NOT NULL DEFAULT '';
ALTER TABLE auth_identities ADD COLUMN photo_url TEXT NOT NULL DEFAULT '';
```

```bash
# 上の 2 行をファイルにして流す場合
npx wrangler d1 execute sk-hub-auth --remote --file=add-auth-identities-profile-columns.sql
```

## 2. デプロイ

```bash
cd _workers/auth
npx wrangler deploy
```

## 3. Pages 反映

`assets/hub/account-session.js` の変更は `main` マージで本番 Pages（`account.sk-hub.jp` ほか）に出る。

## 4. 確認（読み取りだけ。値は出さない）

```bash
cd _workers/auth
# 列が 2 つ増えている（8 列）
npx wrangler d1 execute sk-hub-auth --remote \
  --command="SELECT name, type, \"notnull\", dflt_value FROM pragma_table_info('auth_identities') ORDER BY cid"

# 件数だけ（既存の行は空のまま増えていないこと。生の値は出さない）
npx wrangler d1 execute sk-hub-auth --remote \
  --command="SELECT COUNT(*) AS n, SUM(CASE WHEN display_name <> '' THEN 1 ELSE 0 END) AS with_name, SUM(CASE WHEN photo_url <> '' THEN 1 ELSE 0 END) AS with_photo, SUM(CASE WHEN photo_url <> '' AND photo_url NOT LIKE 'https://%' THEN 1 ELSE 0 END) AS bad_photo FROM auth_identities"
# 期待: n は追加前と同じ。with_name / with_photo は 0 から（ログインのたびに増える）。bad_photo は 0

# 紐付けが壊れていない（追加前と同じ件数）
npx wrangler d1 execute sk-hub-auth --remote \
  --command="SELECT COUNT(*) AS n, COUNT(DISTINCT account_uid) AS uids FROM auth_identities"
```

ログイン後の確認:

```bash
# アクセストークンで GET /session/me を 1 回（トークンは画面・ログに出さない）
#   期待: display_name と photo_url が応答に入る（未ログイン・未保存の人でも空文字で入る）
```

## 戻し方

- コードを戻すだけなら、列は残してよい（古いコードは `auth_identities` の既存 6 列しか SELECT / INSERT しないので、追加列があっても動く）。
- 列自体を消す必要が出た場合だけ（SQLite 3.35+ の `ALTER TABLE ... DROP COLUMN`）:

```sql
ALTER TABLE auth_identities DROP COLUMN photo_url;
ALTER TABLE auth_identities DROP COLUMN display_name;
```
