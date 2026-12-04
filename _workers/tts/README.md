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

## 事前に作った音声（R2）

教材の単語・例文は、あらかじめ Google Cloud Text-to-Speech で mp3 にして R2 のバケット `sk-study-audio` に置く。Study は、まずここから取り、なければ上の MeloTTS、それもなければ端末の声で読む。

- 配信: `GET /a/<言語>/<ID>.mp3`（この Worker が R2 から返す。なければ 404）。ID は SHA-256(`言語 + "\n" + 言葉`) の 16 進の先頭 24 文字。`study/speech.js` の `audioId()` と同じ式
- 作る: `node tools/build-audio.mjs`（数えるだけ）→ `GOOGLE_TTS_API_KEY` を環境変数に入れて `node tools/build-audio.mjs --make`（上限 `--max-chars`、既定 6 万文字）→ `--upload`（`npx wrangler login` 済みで、R2 に置く）。作った mp3 は `out/`（Git には入れない）
- 声: ja-JP は Neural2-B、ko-KR は Neural2-A、en-US は Neural2-F、zh-CN は WaveNet-A（`tools/build-audio.mjs` の `VOICES`）。無料枠は Neural2 が月 100 万文字、WaveNet が 400 万文字（2026-12 時点の公式の料金表）
- Google Cloud: プロジェクト「SK Hub Systems」。API キー `sk-study-tts`（API の制限は Text-to-Speech のみ）、予算アラート `sk-study-tts-alert`（月 150 円）
- deploy: `npx wrangler deploy`（`wrangler.jsonc` の `r2_buckets` で `AUDIO` をバケットにつなぐ）
