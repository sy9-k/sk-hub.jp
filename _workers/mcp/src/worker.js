// SK Hub の MCP サーバー（https://mcp.sk-hub.jp/mcp）
// Streamable HTTP のステートレス版（セッションを持たない）。設計は ../../_mcp-design.md
//
// いまは雛形の段階: 認証なしの `ping` だけ。Claude から繋がるかを確かめるためのもの。
// OAuth・Firebase 連携・プラン判定を入れるまで、ユーザーのデータを返すツールは足さない。
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

function createServer() {
  const server = new McpServer({ name: "sk-hub", version: "0.0.1" });

  server.registerTool(
    "ping",
    {
      title: "疎通確認",
      description: "SK Hub の MCP サーバーとつながっているか確かめる。呼ぶと pong と現在時刻を返す。ユーザーのデータには触れない。",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async () => ({ content: [{ type: "text", text: `pong ${new Date().toISOString()}` }] })
  );

  return server;
}

const mcp = createMcpHandler(createServer, { route: "/mcp" });

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") return mcp(request, env, ctx);
    if (pathname === "/") return new Response("SK Hub MCP server. Endpoint: /mcp\n", { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    return new Response("Not Found", { status: 404 });
  }
};
