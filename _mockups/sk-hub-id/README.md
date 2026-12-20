# SK Hub ID・統合ログインの画面モックアップ

2026-12-20 15:31 の SK の指示「ログイン画面は統合したい。」と 15:33 の追加指示（連携済みなら SK Hub Account の画面へ、未連携なら SK Hub ID の画面へ。連携済みの人は SK Hub Account の「サインインとセキュリティ」→「SK Hub ID のセキュリティ」から SK Hub ID の画面へ）を反映した画面のイメージです。
`_` で始まるフォルダなので GitHub Pages には公開されません。**見た目だけのモックで、Firebase にはつながっていません。本番の画面は変更していません。**

設計: [`/_sk-hub-id-design.md`](../../_sk-hub-id-design.md)

| ファイル | 何の画面 |
|---|---|
| `index.html` | モックアップの入口（一覧） |
| `unified-login.html`（`unified-login.css`） | **統合ログイン画面**（`https://account.sk-hub.jp/`・`/login/` 想定）。既存の SK Hub Account ログイン画面をベースに、0F8 のタブ・iframe を外し、Google・GitHub・LINE・Kakao・パスキーと **SK Hub ID（メール＋パスワード）** を 1 画面で扱う |
| `id-signup.html` | **SK Hub ID の新規作成画面**（別 URL・別 UI のまま。メール＋パスワード → 確認メール → SK Hub Account と連携） |
| `id-manage.html` | **SK Hub ID の設定画面（連携済み）**。メール・パスワード・パスキー・連携している SK Hub Account・セッション・削除。SK Hub Account の「サインインとセキュリティ」→「SK Hub ID のセキュリティ」から開く。SK Hub Account のデータ・プラン・サービスは出さない |
| `id-unlinked.html` | **SK Hub ID の画面（未連携）**。統合ログインで SK Hub ID でログインしたとき、SK Hub Account と未連携ならこの画面を表示し、連携の案内を出す |
| `account-security-after.html` | SK Hub Account の「サインインとセキュリティ」を **0F8 連携の切り離し後＋「SK Hub ID のセキュリティ」セクション**にした参考案（決定ではない） |

- ログイン画面は 1 つ（統合ログイン画面）にし、別 URL `id.sk-hub.jp` のログイン画面は廃止／統合しました（以前の `id-login.html` は削除）。
- 設定（管理）画面は別々のままです（SK Hub ID の設定：メール・パスワード・パスキー・連携 SK Hub Account・セッション／SK Hub Account の設定：プロフィール・プラン・サービス接続）。
- SK's Brand（`/brand/`）の色（`#051766`・`#e1eff9`・`#c3e1f5`・`#3a9fe0`・`#1d6fb8`・`#52618f`・`#d5deee`）・文字（Google Sans Flex＋Noto Sans JP 300）・角丸・ピル型ボタンに合わせています。統合ログイン画面は既存の SK Hub Account ログイン画面（空色の帯＋白い 2 カラムのカード＋濃紺のフッター）の構成を踏襲しています。
