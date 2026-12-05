# ドメイン招待（学校・教育機関向け）のルールの追加分

状態: **コードは用意ずみ。Firestore のルールは未反映**（`y-filter/systems/firestore.rules` はこのリポジトリの外なので、ここでは書き換えていません）。
**先にルールを反映してから**、管理画面（/invites/）でドメインを登録してください。反映前に登録しても、ルールが読ませないので「招待なし」のままで、壊れはしません。

## 何ができるか

- 管理画面 `/invites/` の「学校・教育機関をドメインで招待する」に、学校のドメイン（例: `example-school.ed.jp`）を 1 回登録する。
- そのドメインの Google アカウント（メールアドレス確認ずみ）は、個別に招待しなくても SK Study を開ける。生徒・先生を 1 人ずつ招待する必要がない。
- 取り消すと、そのドメインの人は（個別に招待されていなければ）すぐ開けなくなる。
- 個人の Gmail など無料メールのドメインは登録できない（画面側とルール側の両方で止める）。

## データ

`hub_invite_domains/{ドメイン（小文字）}` = `{ products: ["study"], label, createdAt, createdBy }`

## ルールの追加案

`hub_invites` の近くに追加し、`invitedTo` を「個別の招待 **または** ドメイン招待」にする。

```
// だれでも取れる無料メールのドメイン（assets/hub/invite.js の FREE_MAIL_DOMAINS と同じ）
function freeMail(d) {
  return d in ['gmail.com','googlemail.com','yahoo.co.jp','yahoo.com','outlook.com','outlook.jp','hotmail.com','hotmail.co.jp','live.com','live.jp','icloud.com','me.com','docomo.ne.jp','ezweb.ne.jp','au.com','softbank.ne.jp','i.softbank.jp','ymobile.ne.jp','nifty.com','biglobe.ne.jp','ocn.ne.jp','proton.me','protonmail.com'];
}
function mailDomain() { return request.auth.token.email.split('@')[1].lower(); }
function googleVerified() {
  return request.auth.token.email_verified == true
      && request.auth.token.firebase.sign_in_provider == 'google.com';
}
function domainInvitedTo(p) {
  return googleVerified() && !freeMail(mailDomain())
      && exists(/databases/$(database)/documents/hub_invite_domains/$(mailDomain()))
      && (p in get(/databases/$(database)/documents/hub_invite_domains/$(mailDomain())).data.products
          || '*' in get(/databases/$(database)/documents/hub_invite_domains/$(mailDomain())).data.products);
}
// 既存の invitedTo(p) の式の最後に  || domainInvitedTo(p)  を足す

match /hub_invite_domains/{domain} {
  // 開発者だけが書く。ログイン中の人は、自分のドメインの分だけ読める（開けるか確かめるため）
  allow read: if isAdmin() || (request.auth != null && googleVerified() && domain == mailDomain());
  allow write: if isAdmin() && !freeMail(domain);
}
```

注意:

- ルールの式の数の上限（1000）・1 回の操作でのアクセス数の上限（10）に、`invitedTo` を使う各ルールで `get` / `exists` が増える分だけ近づく（`_study-org-model-design.md` にも同じ注意）。`firestore.rules` を直したあとは、エミュレーターの確かめ（`test:study` `test:study-org` `test:invites` など）を通してから反映してください。
- **ドメインの持ち主を確かめる仕組みはありません。** 学校が Google Workspace などで本当にそのドメインを持っているか（個人が自由にアカウントを作れるドメインではないか）は、登録する前に管理者が確かめてください。
- 生徒が学校のアカウントではなく個人の Gmail を使う場合は、このしくみでは開けません（従来どおり個別の招待、または今後の「学校のコードから自動で招待」の案）。
