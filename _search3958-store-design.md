# Search3958 のアプリの保存（SK Hub Systems アカウント）

0F8 の `OF8Account`（ドメインごとのキーと値の保存庫）の代わりに、SK Hub Systems アカウントの Firestore に保存する。
暗号化はしない（本人だけが読める。SK の運営は読める）。

## 部品
- `assets/hub/sk-login.js` … ログイン（ポップアップ）。search3958.github.io のページから使う
- `assets/hub/sk-store.js` … 保存庫。`skStore("アプリ名")` で OF8Account と同じ感覚の API（login / logout / isLoggedIn / accountInfo / getItem / setItem / removeItem / clear / keys / length / key / sync / usage）。値は文字列だけ
- `assets/hub/sk-store-core.js` … Firebase を使わない本体（`node assets/hub/sk-store.test.mjs` でテスト）

## 保存先
`accounts/{UID}/search3958/{アプリ}/items/{キー}` = `{ key, value, updatedAt }`
- 文書 ID は `encodeURIComponent(キー)`（"/" や "." だけのキーを避けるための変換）。元のキーは `key` に入っている
- 1 件 900,000 文字まで・キーは 200 文字まで・アプリ名は英数字と `-` `_` の 40 文字まで

## Firestore のルール
`y-filter` リポジトリの `systems/firestore.rules` にある（`accounts/{uid}` の中の `match /search3958/{app}/items/{itemId}`）。
```
match /search3958/{app}/items/{itemId} {
  allow get, list, delete: if isOwner();
  allow create, update: if isOwner()
    && request.resource.data.keys().hasOnly(['key', 'value', 'updatedAt'])
    && request.resource.data.key is string && request.resource.data.key.size() > 0 && request.resource.data.key.size() <= 200
    && request.resource.data.value is string && request.resource.data.value.size() <= 900000
    && request.resource.data.updatedAt == request.time;
}
```
`isOwner()` は本人の UID だけ（ログイン引き継ぎの `/grant` が渡す `rp`・`service` のクレームを持つトークンも、`sso` のクレームで `isAdmin()` になるので通る）。

連携（`services.saetab`・`services.zhisight`・`services.zhiboxsummary`）をアカウントに書き込めるかは、**ルールの `validServices()` がそのキーを許しているか**で決まる。ここが足りていないと、ログインのポップアップで「連携しますか？」に「続ける」を押したところで `permission-denied` になり、ログインが完了しない。

## 0F8 からの移行
サーバー側では移せない（0F8 のデータは、パスワードから作った鍵で暗号化されている）。アプリ側に一度だけの「移行」を付ける:
ユーザーが 0F8 にログイン → `OF8Account.sync()` で読む → `skStore(...).setItem` で書く。

## アプリごとの付け替え
| アプリ | 0F8 の使い方 | 付け替え |
|---|---|---|
| Zhibox 要約（namu） | login / logout / accountInfo | ログインだけ |
| 記録メモ（girog・search3958.github.io） | login / isLoggedIn / accountInfo / sync / setItem / removeItem | SDK の差し替え |
| ZhiSight 統計（namu） | login / logout / isLoggedIn / accountInfo / getItem / setItem | SDK の差し替え |
| SaeTab 7（newtab） | login / isLoggedIn / getItem / setItem / removeItem | SDK の差し替え。壁紙を同期しているなら、値が大きくなるので要確認 |
