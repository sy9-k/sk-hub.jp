# SK認定コンテンツの編集者: Firestore ルールの追加分

状態: `y-filter/systems/firestore.rules` に追加ずみ（ブランチ feat/study-org-model-rules の作業ツリー・未コミット）。テストは `systems/rules-test/study-content.test.mjs`（`npm run test:study-content`、27 件とも通過）。**Firebase への反映（deploy）はまだです。**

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

`match /studyTeachers/{uid}` の近くに、次の 2 つを足します。

```
    // SK認定コンテンツの編集者。開発者だけが付ける・外す。本人は自分の分だけ読める（Study が編集ボタンを出すか決めるため）
    match /studyContentEditors/{uid} {
      allow get: if isDeveloper() || (isAdmin() && request.auth.uid == uid);
      allow list, delete: if isDeveloper();
      allow create, update: if isDeveloper()
        && request.resource.data.keys().hasOnly(['name', 'grantedAt', 'grantedBy'])
        && shortText(request.resource.data.name, 1, 40)
        && request.resource.data.grantedAt == request.time
        && request.resource.data.grantedBy == request.auth.uid;
    }

    // SK認定コンテンツ（sets.json・courses/*.json に重ねる内容）。招待された Study の利用者はだれでも読める。書けるのは編集者だけ
    //   docId = kind + '__' + ref（kind: set / course）。deleted: true は「一覧から消す」。json は内容の JSON 文字列（約 900KB まで）
    match /studySkContent/{docId} {
      allow get, list: if studyUser();
      allow create, update: if isContentEditor()
        && request.resource.data.keys().hasOnly(['kind', 'ref', 'deleted', 'json', 'title', 'updatedAt', 'updatedBy'])
        && request.resource.data.kind in ['set', 'course']
        && request.resource.data.ref is string && request.resource.data.ref.matches('^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$')
        && docId == request.resource.data.kind + '__' + request.resource.data.ref
        && request.resource.data.deleted is bool
        && request.resource.data.json is string && request.resource.data.json.size() <= 900000
        && (request.resource.data.deleted || request.resource.data.json.size() > 0)
        && request.resource.data.title is string && request.resource.data.title.size() <= 80
        && request.resource.data.updatedAt == request.time
        && request.resource.data.updatedBy == request.auth.uid;
      allow delete: if isDeveloper();
    }
```

## 補足

- `shortText(...)`・`studyUser()`・`isDeveloper()` は、いまのルールにある関数です。
- 編集者は、ドキュメントを本当に消すことはできません（「消した」印の `deleted: true` を付けるだけ。もとに戻せます）。
- 静的ファイル（sets.json・courses/*.json）にある内容を直すと、同じ ID の内容を Firestore のものが上書きします。消すと、その ID は一覧から消えます。
- 読めるのは、ログインして SK Study に接続した（招待された）人だけです。ログインしていない人には、これまでどおり静的ファイルの内容だけが出ます。
