// 動いている Worker（wrangler dev）に MCP のやり取りを流して確かめる。使い方: npm test  （BASE で向き先を替えられる）
const BASE = process.env.BASE || "http://127.0.0.1:8799";
const rpc = async (id, method, params) => {
  const r = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params })
  });
  const t = await r.text();
  const m = t.match(/^data: (.*)$/m);
  return JSON.parse(m ? m[1] : t);
};
const ok = (c, msg) => { if (!c) { console.error("NG:", msg); process.exit(1); } console.log("OK:", msg); };

const init = await rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
ok(init.result?.serverInfo?.name === "sk-hub", "initialize");
const list = await rpc(2, "tools/list");
ok(list.result?.tools?.some((t) => t.name === "ping"), "tools/list に ping がある");
const call = await rpc(3, "tools/call", { name: "ping", arguments: {} });
ok(/^pong /.test(call.result?.content?.[0]?.text || ""), "ping が pong を返す");
