# SK Hub ID・統合ログインの画面モックアップ

2026-12-20 15:31 の SK の指示「ログイン画面は統合したい。」、15:33 の追加指示（連携済みなら SK Hub Account の画面へ、未連携なら SK Hub ID の画面へ。連携済みの人は SK Hub Account の「サインインとセキュリティ」→「SK Hub ID のセキュリティ」から SK Hub ID の画面へ）、夕方の追加指示（ログイン画面は「SNS・パスキー」と「SK Hub ID」の2タブ分け／SK Hub ID の画面も SK Hub Account と同じ雲のイメージのバナー・デザイン）、18:33 の指示（ID の画面に「SK Hub Account のページです」と書く）、18:46 の指示（参考画像のように、ヘッダーのすぐ下に全幅の淡い帯で中央に「SK Hub Account のページです」と1行で置く）を反映した画面のイメージです。
`_` で始まるフォルダなので GitHub Pages には公開されません。**見た目だけのモックで、Firebase にはつながっていません。本番の画面は変更していません。**

設計: [`/_sk-hub-id-design.md`](../../_sk-hub-id-design.md)

| ファイル | 何の画面 |
|---|---|
| `index.html` | モックアップの入口（一覧） |
| `unified-login.html`（`unified-login.css`・`unified-login.js`） | **統合ログイン画面**（`https://account.sk-hub.jp/`・`/login/` 想定）。既存の SK Hub Account ログイン画面をベースに、**「SNS・パスキー」「SK Hub ID」の2タブ**（既存 `acct-ltabs` と同じ見た目・`role="tablist"`/`role="tab"`/`aria-selected`、クリックとキーボードで切り替え）。タブ1は Google・GitHub・LINE・Kakao・パスキー（0F8 の記載なし）、タブ2は **SK Hub ID（メール＋パスワード）** のフォーム・「お忘れですか？」・「SK Hub ID でログイン」・「SK Hub ID を新規作成」・ログイン後の遷移注記（連携済み → SK Hub Account／未連携 → SK Hub ID）。0F8 の iframe・注記はなし |
| `id-signup.html` | **SK Hub ID の新規作成画面**（別 URL・別 UI のまま。メール＋パスワード → 確認メール → SK Hub Account と連携）。SK Hub Account と同じ雲のイメージのバナー＋白いシート |
| `id-manage.html` | **SK Hub ID の設定画面（連携済み）**。メール・パスワード・パスキー・連携している SK Hub Account・セッション・削除。SK Hub Account の「サインインとセキュリティ」→「SK Hub ID のセキュリティ」から開く。SK Hub Account のデータ・プラン・サービスは出さない。SK Hub Account と同じ雲のイメージのバナー＋白いシート |
| `id-unlinked.html` | **SK Hub ID の画面（未連携）**。統合ログインで SK Hub ID でログインしたとき、SK Hub Account と未連携ならこの画面を表示し、連携の案内を出す。SK Hub Account と同じ雲のイメージのバナー＋白いシート |
| `account-security-after.html` | SK Hub Account の「サインインとセキュリティ」を **0F8 連携の切り離し後＋「SK Hub ID のセキュリティ」セクション**にした参考案（決定ではない） |
| `styles.css` | SK Hub ID の画面の共通スタイル（SK Hub Account と同じ雲のイメージのバナー `assets/brand/img/bg-sky.webp`＋重ねる白いシート・ライトトーン） |

- ログイン画面は 1 つ（統合ログイン画面）にし、別 URL `id.sk-hub.jp` のログイン画面は廃止／統合しました（以前の `id-login.html` は削除）。
- 設定（管理）画面は別々のままです（SK Hub ID の設定：メール・パスワード・パスキー・連携 SK Hub Account・セッション／SK Hub Account の設定：プロフィール・プラン・サービス接続）。
- SK Hub ID 側の画面（新規作成・設定・未連携）は、濃紺のベタ塗りヒーローではなく、SK Hub Account と同じ雲のイメージのバナー（`bg-sky.webp`）＋重ねる白いシート（角丸 28px・やわらかい影）のライトトーンに統一しています。
- SK Hub ID 側の3画面（`id-manage.html`・`id-unlinked.html`・`id-signup.html`）の**ヘッダーのすぐ下（雲バナーの上）**に、**横幅いっぱい・角丸なし・フラット**の淡い帯（`.acct-band`、背景 `#eef2f8`・文字は SK Navy `#051766`）を置き、中央揃え1行で「**SK Hub Account** のページです」（前半を太字）と表示しています。ID の画面が SK Hub Account の中のページだと一目で分かるようにするためです（2026-12-20 18:46 の参考画像つき指示。18:33 のバナー内の丸い注記ピルは削除）。統合ログイン画面（`unified-login.html`）・SK Hub Account 側の画面には付けません。
- SK Hub ID の設定・新規作成画面の URL は `account.sk-hub.jp/id/`（`/id/settings`・`/id/signup`）にします（2026-12-20 18:33 の SK の決定）。
- SK's Brand（`/brand/`）の色（`#051766`・`#e1eff9`・`#c3e1f5`・`#3a9fe0`・`#1d6fb8`・`#52618f`・`#d5deee`）・文字（Google Sans Flex＋Noto Sans JP 300）・角丸・ピル型ボタンに合わせています。統合ログイン画面は既存の SK Hub Account ログイン画面（空色の帯＋白い 2 カラムのカード＋濃紺のフッター）の構成を踏襲しています。
