# SK Hub ID の画面モックアップ

SK Hub Account とは別の URL・別の UI で新しく作る **SK Hub ID** の画面のイメージです。
`_` で始まるフォルダなので GitHub Pages には公開されません。**見た目だけのモックで、Firebase にはつながっていません。**

設計: [`/_sk-hub-id-design.md`](../../_sk-hub-id-design.md)

| ファイル | 何の画面 |
|---|---|
| `index.html` | モックアップの入口（一覧） |
| `id-login.html` | **SK Hub ID のログイン画面**（`https://id.sk-hub.jp/` 想定）。メール＋パスワード、パスキー（Phase 2）、新規作成への導線、SK Hub Account へのリンク |
| `id-signup.html` | **SK Hub ID の新規作成画面**（メール＋パスワード → 確認メール → SK Hub Account と連携） |
| `id-manage.html` | **SK Hub ID の設定画面**（メール・パスワード・パスキー・連携している SK Hub Account・セッション・削除）。SK Hub Account のデータ・プラン・サービスは出さない |
| `account-security-after.html` | SK Hub Account の「サインインとセキュリティ」を **0F8 連携の切り離し後＋SK Hub ID の行**にした参考案（決定ではない） |

- 既存の SK Hub Account のログイン画面（`https://account.sk-hub.jp/`）は**そのまま残す**方針です。統合前提になっている箇所は、変更前のスクリーンショットと整理メモ（`work/sk-hub-id-plan/ACCOUNT_LOGIN_MEMO.md`）にまとめています。
- SK's Brand（`/brand/`）の色（`#051766`・`#e1eff9`・`#c3e1f5`・`#3a9fe0`・`#1d6fb8`・`#52618f`・`#d5deee`）・文字（Google Sans Flex＋Noto Sans JP 300）・角丸・ピル型ボタンに合わせています。
