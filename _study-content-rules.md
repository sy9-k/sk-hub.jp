# SK認定コンテンツの編集者: Firestore ルールの追加分

状態: `y-filter/systems/firestore.rules` に追加ずみ（ブランチ feat/study-org-model-rules の作業ツリー・未コミット）。テストは `systems/rules-test/study-content.test.mjs`（`npm run test:study-content`、42 件とも通過）。**Firebase への反映（deploy）はまだです。**

管理画面（/editors/）で権限を付けた人が、SK Study の SK認定コンテンツ（単語帳・講座・レッスン）を作る・直す・消せるようにするための、
`y-filter/systems/firestore.rules` への**追加分**です。反映（`firebase deploy --only firestore:rules`）するまで、
管理画面の「権限を付ける」と、Study での保存は `permission-denied` になります。

`isTeacher()` などが並んでいる「SK Study」の節（`function isTeacher()` の下）に、関数を 1 つ足します。

```
    // SK認定コンテンツの編集者 … 開発者が管理画面（/editors/）で権限を付けた人（studyContentEditors/{UID} がある）
    function isContentEditor() {
      return isAdmin() && exists(/databases/$(database)/documents/studyContentEditors/$(request.auth.uid)) && invitedTo('study');
    }
```

`match /studyTeachers/{uid}` の近くに、`studyContentEditors`（権限）・`studySkContent`（公開された内容。**書けるのは開発者だけ**）・`studySkDrafts`（編集者の申請）の 3 つの `match` を足します。
中身は `y-filter/systems/firestore.rules` の同じ名前の箇所を見てください（そちらが正です）。

## 流れ

1. 編集者が SK Study で「申請する」→ `studySkDrafts/{kind}__{ID}`（`status: pending`）。出し直すと置きかわる。本人は取り下げもできる。
2. 開発者が管理画面（/editors/）の「申請」で中身を確かめ、「公開」→ `studySkContent` に書いて申請を消す（本人に「お知らせ」）。「差し戻す」→ 理由つきで申請を消して本人に知らせる。
3. SK Study は、`studySkContent` を `sets.json`・`courses/*.json` に重ねて表示する（同じ ID は上書き、`deleted: true` は一覧から消す）。

## 補足

- 編集者は、公開済みの内容を直接は変えられません（申請だけ）。
- 読めるのは、ログインして SK Study に接続した（招待された）人だけです。ログインしていない人には、これまでどおり静的ファイルの内容だけが出ます。
