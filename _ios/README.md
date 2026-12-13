# SK Study for iOS

SK Study（`/study/`）の iOS アプリ。**SwiftUI のフルネイティブ**で、iOS 17 以上に対応し、iOS 26 以降では Liquid Glass を使います。

`_` で始まるフォルダなので、GitHub Pages では公開されません。

## 必要なもの

- Xcode 26 以降（Liquid Glass の API は iOS 26 SDK にあります。deployment target は iOS 17）
- [XcodeGen](https://github.com/yonaskolb/XcodeGen)（`.xcodeproj` はリポジトリに入れず、`project.yml` から作ります）

```bash
brew install xcodegen
cd _ios && xcodegen generate && open SKStudy.xcodeproj
```

**Mac がなくても**、`_ios/` や `study/sets.json` を変えて push すると、GitHub Actions（`.github/workflows/ios-build.yml`）が macOS ランナーでビルドとテストをします。実機・App Store 配信には、最終的に Mac と Apple Developer Program が要ります。

## 作り

```
SKStudy/
  Models/    Word・WordSet・ProgressRec、SRS（復習間隔）、Grade（書き取りの採点）、Prefs
  Store/     StudyStore（単語帳・覚えぐあい・設定の保存）、SyncService（クラウド同期の差し込み口）
  Quiz/      Question（出題）、StudySession（1 回の学習の進行）
  Services/  Speaker（読み上げ AVSpeechSynthesizer）
  UI/        SwiftUI の画面。GlassCompat.swift に Liquid Glass の切りかえ
```

- 単語帳のデータは Web 版の `study/sets.json` をそのままアプリに入れています（`project.yml`）。項目名も Web 版（`w` `m` `r` `ex` `exm`）に合わせてあります。
- 復習間隔（箱 0〜6・`[0,1,2,4,7,15,30]` 日）・出題・採点の規則は、`study/store.js`・`study/app.js`・`study/grade.js` と同じです。Web 版の規則を変えたら、`SRS.swift`・`Question.swift`・`Grade.swift` も合わせてください。
- 端末への保存は `Application Support/study.json`（1 ファイル）。

## Liquid Glass

- 標準の `TabView`・`NavigationStack`・ツールバー・シートは、iOS 26 SDK でビルドすれば自動で Liquid Glass になります。
- 自分で作るカードやボタンだけ、`GlassCompat.swift` の `skGlass`・`skGlassCapsule`・`skProminentButton`・`skSecondaryButton` を通します。iOS 26 は `glassEffect` / `.glass` / `.glassProminent`、iOS 17〜25 は Material / `.bordered` に自動で切りかわります。

## いまできること

ホーム（今日の目標・続けた日数・今日の復習）／ SK の単語帳の一覧と検索 ／ 学習（4 択・書き取り・単語カード・小テスト）／ 読み上げ ／ マイ単語帳の作成・編集・まとめて追加・コピー ／ 設定

**生徒として（クラスタブ・Firebase）**: Google ログイン（招待・アカウント・SK Study 接続の確認）／ 専用コードで学校・クラスに参加（学校の名簿・従来のクラスのプロファイルの両方）／ お知らせ ／ 課題（単語帳は学習の進み具合を送る・単語の小テストは提出と結果の確認）。プリント・試験は Web 版で開く。

**先生として（先生タブ）**: 先生用の専用コードで学校に入る／ 担任のクラスの一覧・クラスを作る／ お知らせの配信・直す・削除／ 課題の一覧（提出の数）と、公開・非公開・結果の返却の切りかえ・削除／ 学校の名簿から生徒をクラスに入れる・外す。課題をつくる・採点する画面と、学校の総合管理者の画面は、これから。

動かすには `GoogleService-Info.plist`（y-filter-systems の iOS アプリ）と、`project.yml` の URL スキームが要ります（どちらも入っています）。

## Firebase 連携

Web 版は Firestore の `accounts/{uid}/studyRecords/{プロファイルID}` に学習の記録を預けています（`study/cloud.js`・`study/records.js`）。アプリも同じ場所を読み書きして、Web 版・ほかの端末と記録を合わせます。

すでにあるもの:

- `SyncService`（`Store/StudyStore.swift`）… 同期の差し込み口。いまは何もしない `NoopSync`
- `StudyStore.merge(remote:)` … Web 版 `mergeRecords` と同じマージ規則（単語は新しく答えたほう・学習した日は多いほう・小テストは足し合わせ）。テストあり
- `StudyStore.syncNow()` … 起動時に呼ばれる。ログイン中なら、読み込み → マージ → 足りなければ送信

これから:

1. Firebase iOS SDK を `project.yml` の `packages` で追加（`FirebaseAuth`・`FirebaseFirestore`）
2. Firebase コンソールで iOS アプリ（`jp.sk-hub.study`）を登録し、`GoogleService-Info.plist` を入れる
3. SK Hub Systems のアカウントでログインする画面（Web 版は Google・GitHub・LINE・Kakao・パスキー・0F8。`assets/hub/`）。ネイティブでの認証方法を決める
4. `FirestoreSync: SyncService` を実装して `StudyStore(sync:)` に渡す。権限は `y-filter` リポジトリの `systems/firestore.rules`
5. 先生・クラス・課題（`teach*.js`・`classroom.js`・`org.js`）の移植

## 未対応（Web 版にあってまだないもの）

SK Hub Systems アカウント・クラウド同期・クラス／先生用の機能・プリント（PDF）・共有リンクからの取り込み・AI 判定（Gemini）・「SK の声」・多言語表示（いまは日本語のみ）

## プロファイルと下のタブバー

Web 版 SK Study と同じく、プロファイルで画面を完全に分けています。左上のボタンで切り替え（選んだものは端末に残ります）。

| プロファイル | 下のタブバー |
| --- | --- |
| 個人 | ホーム ・ 単語帳 ・ マイ単語帳 ・ 設定 |
| 学校の生徒 | クラス ・ 学習 ・ 設定 |
| 学校の先生 | クラス（担任・課題・採点）・ 学習 ・ 設定 |
| 総合管理者 | 学校の管理（学校・名簿と専用コード・担任）・ 設定 |

専用コードでの参加は、プロファイルのメニューの「コードで学校・クラスに参加」から。
