# SK Study の「覚えぐあい」の判定の Worker（judge.sk-hub.jp）

`_` で始まるフォルダなので、GitHub Pages では公開されません。

## しくみ

学習が終わったときに、その回に答えた単語（30 語まで）を SK Study がまとめて 1 回だけ送ります。
単語・意味・直近 8 回の答え方（正誤・4 択か書き取りか・向き）・これまでの正解とまちがいの数を Cloudflare Workers AI（`@cf/google/gemma-4-26b-a4b-it`）に渡し、単語ごとに次を返します。

- `state` … `new`（新しい）・`weak`（弱点）・`learning`（記憶中）・`mastered`（記憶済み）
- `days` … 次に出すまでの日数（0〜60）

アプリは、学習中はルールで箱を動かし（オフラインでも進む）、AI の答えが届いたら箱と次に出す日を上書きします（`store.applyJudgement`）。
API キーはいりません（無料枠は毎日 10,000 Neurons）。送るのは単語・意味・答えた記録だけで、アカウントの情報は送りません。

- 使えないとき（オフライン・上限・Worker の不調）は、ルールで動かした記録のままです。
- 単語カードのときは呼びません（クラスの課題の単語帳は呼びます。判定を反映した進み具合は、先生にも送り直します）。

## deploy

```
cd _workers/judge
npx wrangler deploy
```

確かめ方: Origin が sk-hub.jp のページから fetch する（直接ブラウザで開くと 403）。

```js
fetch("https://judge.sk-hub.jp/", { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ items: [{ id: 0, w: "apple", m: "りんご", lang: "en", h: [[1,"c","f"],[1,"w","b"]], ok: 2, ng: 0 }] }) }).then((r) => r.json())
```

モデルが止まったら `src/worker.js` の `MODEL` を替える。
