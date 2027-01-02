// node _workers/security-headers.test.mjs
// 各 Worker の応答に、共通のセキュリティヘッダー（HSTS・nosniff・Referrer-Policy）が付くことを確かめる。
// 外部通信はしない（中継役の Worker は fetch を差し替える）。
import assert from "node:assert/strict";
import accountWorker from "./account/src/worker.js";
import adminWorker from "./admin/src/worker.js";
import artichokeWorker from "./artichoke-adapter/src/index.js";
import authWorker from "./auth/src/worker.js";
import billingWorker from "./billing/src/worker.js";
import developWorker from "./develop/src/worker.js";
import hubDataWorker from "./hub-data/src/worker.js";
import hubIdWorker from "./hub-id/src/worker.js";
import judgeWorker from "./judge/src/worker.js";
import krWorker from "./kr/src/worker.js";
import mcpWorker from "./mcp/src/worker.js";
import obangWorker from "./obang/src/worker.js";
import pickleBridgeWorker from "./pickle-bridge/src/worker.js";
import ssoWorker from "./sso/src/worker.js";
import supportWorker from "./support/src/worker.js";
import ttsWorker from "./tts/src/worker.js";
import yeormWorker from "./yeorm/src/worker.js";

const HSTS = "max-age=31536000; includeSubDomains";

function assertSecurityHeaders(res, label, expectedReferrer = "strict-origin-when-cross-origin") {
  assert.equal(res.headers.get("strict-transport-security"), HSTS, `${label}: Strict-Transport-Security`);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff", `${label}: X-Content-Type-Options`);
  assert.equal(res.headers.get("referrer-policy"), expectedReferrer, `${label}: Referrer-Policy`);
}

const originalFetch = globalThis.fetch;
const upstreamHtml = () => new Response("<!doctype html><title>ok</title>", {
  status: 200,
  headers: { "Content-Type": "text/html; charset=utf-8" }
});
globalThis.fetch = async () => upstreamHtml();

try {
  // GitHub Pages を中継する静的サイトの Worker
  for (const [label, worker, host, env] of [
    ["account", accountWorker, "account.sk-hub.jp", {}],
    ["develop", developWorker, "develop.sk-hub.jp", {}],
    ["obang", obangWorker, "obang.sk-hub.jp", {}],
    ["yeorm", yeormWorker, "yeorm.sk-hub.jp", {}],
    ["support", supportWorker, "support.sk-hub.jp", {}],
    ["kr (apex)", krWorker, "sk-hub.jp", {}],
  ]) {
    const res = await worker.fetch(new Request(`https://${host}/`), env);
    assert.equal(res.status, 200, `${label}: status`);
    assertSecurityHeaders(res, label);
    await res.text();
  }

  // admin は Referrer-Policy: same-origin と X-Frame-Options: DENY を残す
  {
    const res = await adminWorker.fetch(new Request("https://admin.sk-hub.jp/"), {});
    assertSecurityHeaders(res, "admin", "same-origin");
    assert.equal(res.headers.get("x-frame-options"), "DENY", "admin: X-Frame-Options");
    await res.text();
  }

  // JSON API の Worker（外部通信のいらない経路だけ）
  {
    const res = await ssoWorker.fetch(new Request("https://sso.sk-hub.jp/health"), {});
    assert.equal(res.status, 200, "sso: status");
    assertSecurityHeaders(res, "sso");
    await res.text();
  }
  {
    const res = await hubIdWorker.fetch(new Request("https://hub-id.sk-hub.jp/health"), {});
    assert.equal(res.status, 200, "hub-id: status");
    assertSecurityHeaders(res, "hub-id");
    await res.text();

    const preflight = await hubIdWorker.fetch(new Request("https://hub-id.sk-hub.jp/exchange", {
      method: "OPTIONS",
      headers: { Origin: "https://sk-hub.jp" }
    }), {});
    assert.equal(preflight.status, 204, "hub-id OPTIONS: status");
    assertSecurityHeaders(preflight, "hub-id OPTIONS");
  }
  {
    const res = await billingWorker.fetch(new Request("https://billing.sk-hub.jp/health"), {});
    assert.equal(res.status, 200, "billing: status");
    assertSecurityHeaders(res, "billing");
    await res.text();
  }
  {
    const res = await hubDataWorker.fetch(new Request("https://data.sk-hub.jp/health"), {});
    assert.equal(res.status, 200, "hub-data: status");
    assertSecurityHeaders(res, "hub-data");
    await res.text();

    const preflight = await hubDataWorker.fetch(new Request("https://data.sk-hub.jp/authz/developer", {
      method: "OPTIONS",
      headers: { Origin: "https://sk-hub.jp" }
    }), {});
    assert.equal(preflight.status, 204, "hub-data OPTIONS: status");
    assertSecurityHeaders(preflight, "hub-data OPTIONS");
  }
  {
    const res = await judgeWorker.fetch(new Request("https://judge.sk-hub.jp/", {
      method: "POST",
      headers: { Origin: "https://sk-hub.jp", "Content-Type": "application/json" },
      body: "{}"
    }), {});
    assert.equal(res.status, 400, "judge: status");
    assertSecurityHeaders(res, "judge");
    await res.text();
  }
  {
    const res = await ttsWorker.fetch(new Request("https://tts.sk-hub.jp/", { method: "POST" }), {});
    assert.equal(res.status, 405, "tts: status");
    assertSecurityHeaders(res, "tts");
    await res.text();
  }
  {
    const res = await pickleBridgeWorker.fetch(new Request("https://pickle-bridge.sk-hub.jp/health"), {});
    assert.equal(res.status, 200, "pickle-bridge: status");
    assertSecurityHeaders(res, "pickle-bridge");
    await res.text();
  }
  {
    const res = await artichokeWorker.fetch(new Request("https://artichoke.sk-hub.jp/health"), {});
    assert.equal(res.status, 200, "artichoke: status");
    // artichoke は既存の Referrer-Policy: no-referrer を維持する
    assertSecurityHeaders(res, "artichoke", "no-referrer");
    await res.text();
  }
  {
    const res = await authWorker.fetch(new Request("https://auth.sk-hub.jp/health"), {});
    assert.equal(res.status, 200, "auth: status");
    assertSecurityHeaders(res, "auth");
    await res.text();

    const preflight = await authWorker.fetch(new Request("https://auth.sk-hub.jp/session/exchange", {
      method: "OPTIONS",
      headers: { Origin: "https://sk-hub.jp" }
    }), {});
    assert.equal(preflight.status, 204, "auth OPTIONS: status");
    assertSecurityHeaders(preflight, "auth OPTIONS");
  }
  {
    const res = await mcpWorker.fetch(new Request("https://mcp.sk-hub.jp/health"), {});
    assert.equal(res.status, 200, "mcp: status");
    assertSecurityHeaders(res, "mcp");
    await res.text();
  }
} finally {
  globalThis.fetch = originalFetch;
}

console.log("security headers: all tests passed");
