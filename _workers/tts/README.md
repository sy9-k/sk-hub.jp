# SK Study の読み上げの声の Worker（tts.sk-hub.jp）

`_` で始まるフォルダなので、GitHub Pages では公開されません。

## しくみ

SK Study の読み上げで、端末の声のほかに「SK の声」（英語・韓国語・中国語）を選べるようにする Worker です。
Cloudflare Workers AI の MeloTTS（`@cf/myshell-ai/melotts`）で mp3 を作って返し、同じ言葉は Cloudflare に置いておきます（2 回目からは AI を呼びません）。
速さは端末側で変えるので、速さが違っても同じ音声を使い回します。API キーはいりません（無料枠は毎日 10,000 Neurons）。

| study の言語 | MeloTTS の lang |
|---|---|
| en-US | en |
| ko-KR | kr（未確認） |
| zh-CN | zh（未確認） |

注意: Cloudflare のモデルページで MeloTTS は「非推奨（2026/11/20）」と表示されている。止まっていたら別のモデルに替える（`src/worker.js` の `MODEL`）。

## deploy

```
cd _workers/tts
npx wrangler deploy
```

確かめ方: `https://tts.sk-hub.jp/?l=ko-KR&t=안녕하세요` を、Origin が sk-hub.jp のページから fetch する（直接ブラウザで開くと 403）。
使えないときは、SK の声を選んでいても端末の声で読み上げます。
