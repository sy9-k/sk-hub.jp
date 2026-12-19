# obang の Worker（obang.sk-hub.jp）

`obang.sk-hub.jp` を、`sk-hub.jp`（GitHub Pages）の `/obang/` につなぐ中継です（`_workers/develop/` と同じしくみ）。サイトのファイルはこのリポジトリの `obang/` にあり、**直すときはプッシュするだけ**（Worker の deploy はいりません。反映まで最大 60 秒）。

## はじめて出すとき（1 回だけ）

```
cd _workers/obang
npx wrangler deploy
```

- ゾーン `sk-hub.jp` が同じ Cloudflare アカウントにあれば、`obang.sk-hub.jp` の DNS は自動で作られます。
- ヘッダーのメニューは `obang/obang.js`（`window.SK_HEADER`）。ヘッダー・アカウント・言語は sk-hub.jp と同じ `/assets/site.js` が動かします。
- 公開前の間は、`obang/index.html` に `noindex` を入れてあります。公開するときに外します。
