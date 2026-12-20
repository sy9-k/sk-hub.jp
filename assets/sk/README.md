# SK のワードマークとロックアップ（Google Sans Flex）

SK の「SK」「SK Hub」の文字を **Google Sans Flex**（文字の太さは Medium = `wght` 500）で組み、パス（アウトライン）にしたもの。
文字をパスにしてあるので、**Google Sans Flex が入っていない環境でも同じ形で出る**（フォントの読み込みも要らない）。
サイトのフッターと SK's Brand のロゴの見本は、この中の「SK」の形を HTML に直接埋め込んで使っている。

## ファイル

| ファイル | 中身 | 使いどころ |
| --- | --- | --- |
| `sk-wordmark.svg` | 「SK」の文字だけ（濃い色） | 明るい背景に置く文字だけのロゴ |
| `sk-wordmark-dark.svg` | 「SK」の文字だけ（白） | 暗い背景に置く文字だけのロゴ |
| `sk-lockup.svg` | マーク＋「SK」（濃い色） | 明るい背景に置くロゴ |
| `sk-lockup-dark.svg` | マーク＋「SK」（白） | 暗い背景に置くロゴ |
| `sk-hub-lockup.svg` | マーク＋「SK Hub」（濃い色） | 明るい背景（プレスリリースなど） |
| `sk-hub-lockup-dark.svg` | マーク＋「SK Hub」（白） | 暗い背景 |

- マークは公式の `/assets/logo.svg`（256px・PNG）をそのまま埋め込んでいる。形とグラデーションを変えないため。
- 文字はすべて `<path>`。`<text>` は 1 つも使っていない。
- 色: 濃いほう `#0d1014`（サイトの `--ink`）、白 `#ffffff`。

## 大きさ

- **推奨は高さ 38px（スマホ 32px）**。高さはマークの箱の高さ（`width`/`height` を指定するときの値）。
  38px で置くと、プレスリリースのロゴと同じマークの大きさになる（マークのインクは約 34.7px、
  「SK」のキャップは約 13.8px、「SK Hub」は約 16.9px）。
- HTML では `height` だけ指定して、`width` は自動にする（縦横比を変えない）。

```html
<!-- 高さ 38px のとき: SK は幅 70.5px、SK Hub は幅 125.6px。高さ 32px なら 59.4px / 105.8px -->
<img src="/assets/sk/sk-lockup-dark.svg" alt="SK" width="70" height="38">
<img src="/assets/sk/sk-hub-lockup.svg" alt="SK Hub" width="126" height="38">
```

`sk-wordmark.svg` は文字だけなので、高さは「文字の高さ」になる（高さはそのままインクの高さ。
文字サイズにすると `0.749 × 文字サイズ` なので、高さ 38px は約 50.7px の文字に相当する）。

## 作ったときの値

| 用途 | 文字の太さ | 字間 | マークの箱 | 文字の大きさ |
| --- | --- | --- | --- | --- |
| 「SK」（`sk-wordmark`・`sk-lockup`） | 500 | 0 | 40 | 20.32px |
| 「SK Hub」（`sk-hub-lockup`） | 500 | +0.01em | 40 | 24.87px |

- 字の形は Google Sans Flex（`wght` 500、`opsz` 18）。2026-12-16 に SK さんが選んだ太さ。
  太字（800 / 700）との見くらべは `work/sk-brand-weights/` にある。
- 文字の高さと、マークとのすきまは、サイトでいま使っている比率に合わせている
  （フッターのロゴ 18px / 500、プレスリリースの「SK Hub」 23px / 500 / +0.01em）。
- サイトの中では、フッターの大きな「SK」（線だけ）と SK's Brand の見本だけ字間 `-0.06em` にしている
  （大きな文字ほど詰めて見せるため。小さいロゴは 0）。
- インクの高さは文字サイズの **0.749 倍**。サイトの CSS（`assets/site.css`・`brand/brand.css`・
  `press/press.css`）は SVG の高さを `.749em` と決め打ちしているので、作り直すときはこの値を合わせる。

## 作り直すとき

`work/sk-brand/build.py`（このフォルダの外）で作っている。Google Sans Flex の TTF を
`fonttools` で太さ・大きさごとに固定し、`uharfbuzz` で組んで、`SVGPathPen` でパスにしている。
`python3 build.py` で、このフォルダと `work/sk-brand/` の両方に書き出される。

## 書体

Google Sans Flex（Google LLC）— SIL Open Font License 1.1（https://openfontlicense.org）。
このフォルダの SVG は字形をパスにしたもので、フォントのファイルそのものは含んでいない。
