# SK Hub の MCP サーバー（mcp.sk-hub.jp）

`_` で始まるフォルダなので、GitHub Pages では公開されません。設計は `../../_mcp-design.md`。

## いまの段階

設計メモの「進め方」2 まで。**認証なしの `ping` ツールだけ**で、Claude などから繋がるかを確かめるための雛形です。
ユーザーのデータを返すツールは、OAuth・Firebase 連携・プラン判定（SK+ / 招待 / 地域）を入れるまで足さないこと。

- 方式: Streamable HTTP のステートレス版（`agents/mcp/server` の `createMcpHandler` + `@modelcontextprotocol/server` v2）。
  `McpAgent` は feature-frozen で非推奨になったので使わない。Durable Objects も要らない。
- エンドポイント: `https://mcp.sk-hub.jp/mcp`

## ローカルで試す

```
cd _workers/mcp
npm install
npx wrangler dev --port 8799
npm test          # 別のターミナルで。initialize → tools/list → ping を通す
```

## deploy

```
cd _workers/mcp
npx wrangler deploy
```

公開アドレス `mcp.sk-hub.jp` は、ゾーン `sk-hub.jp` が同じ Cloudflare アカウントにあれば deploy で自動で作られます（`judge` / `tts` と同じ）。

## Claude で繋ぐ

設定 → コネクタ →「カスタムコネクタを追加」に `https://mcp.sk-hub.jp/mcp` を入れる。
（OAuth を入れる前なので、いまは `ping` が返るだけ。**一般公開しない**こと。）

## 次にやること

設計メモ 7 の 3 以降: OAuth（PKCE・動的クライアント登録）と Firebase ログインの連携 → Toolbox の読み取り → 書き込みとプラン判定 → Study / MALU。
