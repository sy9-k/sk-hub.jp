# SK Hub の地域版の Worker（sk-hub.jp/kr/・/cn/・/tw/・/eu/・/global/ と、その国から開いた sk-hub.jp）

`_` で始まるフォルダなので、GitHub Pages では公開されません。Worker の名前は `sk-kr` のままです（名前を変えると、ドメインの設定が作り直しになるため）。

## しくみ

地域ごとの**専用ページ**（sk-hub.jp の中の `/kr/` などのパス）です。以前のサブドメイン（kr.sk-hub.jp など）は、新しいパスへ移します（301）。専用のページは置かず、この Worker が sk-hub.jp（GitHub Pages）のページをそのつど取ってきて、**その地域で出さないプロダクトを隠し、その地域の言語で出して**返します（Samsung などの国別サイトと同じ考え方）。

| 地域 | アドレス | 言語 | 出すプロダクト |
|---|---|---|---|
| 日本 | sk-hub.jp | 日本語 | すべて |
| 大韓民国 | sk-hub.jp/kr/ | 한국어 | すべて（日本と同じ全プロダクト） |
| 中国大陆 | sk-hub.jp/cn/ | 简体中文 | Nagi・SK's Toolbox・yeorm（アカウントのいらないものだけ。Google Fonts とアナリティクスも外す） |
| 台灣・香港・澳門 | sk-hub.jp/tw/ | 繁體中文 | Nagi・SK's Toolbox・SK Hub Systems・yeorm |
| ヨーロッパ | sk-hub.jp/eu/ | English | Nagi・SK's Toolbox・SK Hub Systems・yeorm |
| その他 | sk-hub.jp/global/ | English | Nagi・SK's Toolbox・SK Hub Systems・yeorm |

日本と大韓民国は全プロダクト（Nagi・SK's Toolbox・SK Hub Systems・招待制 `invites`・SK Study・SK Hub Office・SK+ `plus`・MALU・Y-FILTER.・yeorm）です。中国大陆は Nagi・SK's Toolbox・yeorm、台灣・香港・澳門・ヨーロッパ・その他は Nagi・SK's Toolbox・SK Hub Systems・yeorm です（SK Study・SK Hub Office・SK+・MALU・Y-FILTER.・招待制は日本と大韓民国だけ）。Sentaro さんとの提携は、日本だけです。**出すものを変えるときは、`src/worker.js` の `REGIONS` の `products` を直して deploy します**（HTML は直さない）。地域の設定（地域のアドレス・言語・名前・公開プロダクト・`MIRROR`・`PRODUCT_PATHS`）は `assets/regions.js` にも同じ内容があり、ズレは `_workers/kr/region-routing.test.mjs` が検出します。

| 開いたもの | 出るもの |
|---|---|
| `sk-hub.jp/<地域>/` と `/<地域>/products/` `/<地域>/policies/` など（`MIRROR`） | sk-hub.jp の同じページを、その地域向けに整えたもの |
| 共通の部品（`/assets/…` など。`SHARED`） | 地域のパスの外にあるので、そのまま sk-hub.jp から読まれる |
| その地域で出さないプロダクトのページ・アプリ | `sk-hub.jp/<地域>/unavailable/?product=<id>`（専用の案内ページ）へ移す |
| それ以外（アプリ・ログイン・`/about/` など） | sk-hub.jp の同じページに移す（`?hl=<言語>` を付けて、地域の言語のまま開く） |
| `sk-hub.jp/` と読むページ（その国から） | その地域のページの同じページへ移す（`wrangler.jsonc` の route に並べたパスだけ） |
| `sk-hub.jp` のその地域で出さないプロダクト（その国から） | その地域の専用の案内ページ（`/unavailable/?product=<id>`）へ移す |
| `sk-hub.jp` のその地域で出さないプロダクト（Global: JP / KR / CN / TW / EU 以外の国から） | `/global/unavailable/?product=<id>` へ移す（`/study/`・`/office/`・`/plus/`・`/plans/study/`・`/plans/y-filter/`・`/y-filter/`・`/dictionary/` など）。トップ `/` や公開中のページ（Nagi・Toolbox・Systems・yeorm など）はそのまま |
| `office.sk-hub.jp/…`（SK Hub Office。別のサブドメイン） | 日本・韓国はそのまま（配信元の GitHub Pages）。CN / TW / EU / Global のページ表示は `sk-hub.jp/<地域>/unavailable/?product=office` へ 302。静的アセット・共通の部品・`?site=jp`・ボット・スクリプトの fetch はそのまま通す |
| `sk-hub.jp/?site=jp` | 日本のサイト。30 日のあいだ（cookie `sk_site=jp`）地域サイトへ移すのをやめる |

## HTML 側の印

sk-hub.jp の HTML の要素に、次の印を付けます（Worker は直さない。プッシュすれば 1 分ほどで反映）。

- `data-product="<プロダクト>"` … その地域で出さないプロダクトのとき、Worker が要素を消す（`nagi` `toolbox` `systems` `invites` `study` `office` `plus` `malu` `y-filter` `yeorm`）。プロダクトのタイル・ドック・フッターの項目・一覧などに付ける（旧 `lab` は `yeorm` に統一）
- `data-region="jp"` … 日本だけで出すもの（地域版では消す）。例: Sentaro さんとの提携、お知らせ
- `data-region="kr"` ＋ `hidden` … 地域版だけで出す言い換えの文（地域版で `hidden` が外れる）。プロダクト名は並べない（地域ごとに出すものがちがうため）
- ヘッダーのメニューとアップデート情報は HTML ではないので、Worker が入れる `window.SK_BLOCKED`・`window.SK_HIDDEN_CATEGORIES` で `assets/site.js` が出さないものを決める

## アカウントの地域

SK Hub Systems アカウントには、地域（`accounts/{UID}.region`。jp・kr・cn・tw・eu・global）があります。アカウントを作るとき（とアカウントのページの「設定」）に本人が選びます。**提供していない地域**（`assets/hub/account.js` の `REGIONS` で `provided: false`。いまは中国大陆）のアカウントでは、ログインしても「この地域では、まだ使えません」と出て、アカウントを使うアプリ（Nagi・SK's Toolbox・SK Study など）も使えません。提供する地域を広げるときは、`REGIONS` の `provided` を `true` にします（サイトの地域版は、この Worker の `REGIONS`）。地域を決めていない前からのアカウントは、止めません。Firestore のルール（y-filter リポジトリの `systems/firestore.rules`）が `region` に対応するまでは、地域は保存できず、この端末だけに覚えます（アカウントは作れます）。

## 整えるもの

- 言語を選んでいなければ、その地域の言語で出す（`<head>` の先頭にスクリプトを入れる）。
- タイトル・説明文をその地域の言語にする（sk-hub.jp の訳の辞書。トップと `/products/` は専用の説明文 `DESC`）。canonical・og:url・og:locale を地域のものにし、hreflang を付ける（元の HTML の hreflang は消してから 1 回だけ出すので、重複しない）。
- その地域で出さないプロダクトのページに来たときは、黙ってトップへ移さず、`/<地域>/unavailable/?product=<id>` の専用の案内ページ（5 言語・noindex）を出す。案内ページは `unavailable/index.html`（ソースは `_build/pages/unavailable.html`、文言は `unavailable/unavailable.js`）。
- 国は、Cloudflare がつける `request.cf.country` で見ます（韓国は `KR`、中国は `CN`、台湾と香港とマカオは `TW` `HK` `MO`、EEA・英国・スイスは `eu`）。それ以外の有効な 2 文字の国コード（`US` `AU` `SG` など）は `global` です（`JP`・空・`XX`・`T1` は日本として扱い、何もしません）。検索エンジンのクローラー（UA に bot・crawler・spider を含む）には、sk-hub.jp では出し分けません。
- **office.sk-hub.jp の route について**: `wrangler.jsonc` に `office.sk-hub.jp/*` の route を置いていますが、効くのは office.sk-hub.jp の DNS がプロキシ済み（オレンジの雲）のときだけです。いまの office.sk-hub.jp は `office` リポジトリの GitHub Pages（`CNAME` → `sy9-k.github.io`、プロキシなし）が配信元なので、そのまま deploy しても配信は変わりません。プロキシに切り替えるときは、配信元（GitHub Pages）を壊さないよう DNS の TTL と SSL（Full）を確認し、`office` リポジトリの `_workers/office`（`sk-office` の custom_domain）とは併用しないでください（同じホストに custom_domain と route は両立しません）。

## 気をつけること

- 言語・表示の設定は、アドレスごとに別に保存されます（地域のサイトと `sk-hub.jp` は別の場所）。地域のサイトから `sk-hub.jp` のアプリに移るときは、`?hl=<言語>` で、まだ言語を選んでいない人だけその言語にします（`assets/i18n.js`）。地域のサイトではログインできません（アカウントのログインやアプリは `sk-hub.jp` に移ります）。
- `/lang/`（地域と言語の選択）は、sk-hub.jp の同じページです。別の地域を選ぶと、その地域のサイトへ `?setlang=<言語>` で言語を引き継いで移ります（`lang/lang.js`）。移る先でも出しているページ（`MIRROR` の対象で、その地域で出さないプロダクトのページでないもの）なら同じページのまま移り、そうでなければその地域のトップへ移ります。
- 地域の設定は `assets/regions.js`（`window.SK_REGION_CONFIG`）にまとめています。`lang/lang.js`・`assets/brand/lang-dialog.js`・`assets/region-hint.js`・`unavailable/unavailable.js` はここを読みます。地域を足すときは、`assets/regions.js` と `src/worker.js` の両方（同じ内容）と `/lang/` のカード（`_build/pages/lang.html`）を直します。yeorm・OBANG の `lang-dialog.js` は `assets/brand/lang-dialog.js` の色だけを替えた複製です（`yeorm/index.html` などで `/assets/regions.js` も読み込む）。
- **中国（cn）**: Google・Firebase に届かないので、アカウントのいらない Nagi・SK's Toolbox・yeorm だけを出し、Google Fonts とアナリティクスの読み込みを外します。それでも、Nagi と SK's Toolbox のアプリのページ（sk-hub.jp）は、Google Fonts を読み込むため、文字が端末の文字になることがあります。中国向けのサービスとして公開するときは、現地の法令（ICP 届出など）の確認が要ります。
- `/korea/`（日本と韓国をつなぐ SK Hub の紹介ページ）は、sk-hub.jp の通常のページです（地域のサイトからは開けません）。

## 最初にすること

`sk-hub.jp/` で出し分けるには、**sk-hub.jp の DNS がプロキシ済み**（Cloudflare ダッシュボードの DNS で、雲がオレンジ）になっている必要があります。GitHub Pages に直接向いている（雲がグレー＝DNS のみ）ときは、プロキシに切り替えます。専用のサイト（`<地域>.sk-hub.jp`）だけなら、この設定はいりません。

1. Cloudflare → sk-hub.jp → DNS → `sk-hub.jp`（A / AAAA / CNAME）の雲をオレンジにする。
2. SSL/TLS の暗号化モードを **Full**（できれば Full (strict)）にする。「Flexible」だと無限にリダイレクトされます。
3. 地域のサイトの DNS は、下の deploy で自動で作られます。

プロキシに切り替えたあと、GitHub Pages の「Enforce HTTPS」が外れて見えることがあります。サイトが開けることを確認してください。

## deploy

```
cd _workers/kr
npx wrangler deploy
```

wrangler は sakueinakai2023@gmail.com の Cloudflare アカウントにログインして使います（sk-support などと同じ）。Workers Builds（Git 連携）でルートディレクトリを `_workers/kr` にすると、プッシュしたら自動で deploy されるようにもできます。

## 確かめ方

- 各地域のページ（`sk-hub.jp/kr/` など）を開く → その地域の言語のトップ（出さないプロダクトがない）。
- その地域で出さないプロダクトのページ（例: `sk-hub.jp/cn/products/study/`・`sk-hub.jp/tw/plus/`）を開く → `/<地域>/unavailable/?product=<id>` の専用の案内に移る。そこから「地域のトップへ戻る」「地域を切り替える」ができる。
- `sk-hub.jp/` を、その国の VPN で開く → その地域のサイトへ移る。`sk-hub.jp/?site=jp` で日本のサイトに戻れる。
- 出し分けが効かないとき: sk-hub.jp の DNS がプロキシ済みか、Workers の route に `sk-hub.jp/` があるかを見る（Cloudflare → Workers → sk-kr → 設定 → ドメインとルート）。

## 以前のサブドメインについて

`kr.sk-hub.jp` など 5 つは、この Worker の route（`custom_domain`）に残してあり、開くと `sk-hub.jp/<地域>/…` へ 301 で移ります。リンクが切れないよう、しばらく（目安: 半年）残してください。不要になったら、`wrangler.jsonc` の該当の route を消して deploy し、Cloudflare の DNS からレコードを消します。

## この形（パス）にしたわけ

地域ごとにサブドメインを持つと、DNS・ログインの引き継ぎ・言語の保存が、地域の数だけ別になって運用が重くなるため、sk-hub.jp の中のパスにまとめました。同じアドレスの中なので、ログインの状態と言語の設定は、そのまま共有されます。
