// SK Hub ステータス（https://status.sk-hub.jp/）
// Cloudflare Worker 単体で完結。シークレット不要・D1/KV なしでも即時稼働する。
//   /            ステータスページ（Sky Gureum）
//   /style.css   /app.js   /favicon.svg   /robots.txt
//   /api/status  JSON API（並列チェック＋30 秒のメモリキャッシュ）
//
// 履歴（90 日分のバー）は任意。STATUS_DB（D1）が結び付けられているときだけ記録・表示する。
import { GROUPS, SLOW_MS, TIMEOUT_MS } from "./targets.js";
import { checkTarget, jstDay } from "./check.js";
import { getDb, readHistory, recordHistory, SHOW_DAYS } from "./history.js";
import { renderHtml, STYLE_CSS, APP_JS, FAVICON_SVG, ROBOTS_TXT, NOT_FOUND_HTML } from "./page.js";

export const CACHE_TTL_MS = 30_000;
export const MIN_REFRESH_MS = 10_000;

const BASE_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin"
};

const HTML_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data: https://sk-hub.jp",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join("; ");

const API_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Accept, Content-Type",
  "Access-Control-Max-Age": "86400",
  // 公開の JSON API なので、ほかのオリジンからも読めるようにする
  "Cross-Origin-Resource-Policy": "cross-origin"
};

function jsonResponse(data, status = 200, extra = {}, head = false) {
  const headers = { "Content-Type": "application/json; charset=utf-8", ...BASE_HEADERS, ...extra };
  if (head) return new Response(null, { status, headers });
  return new Response(JSON.stringify(data), { status, headers });
}

function textResponse(body, contentType, status = 200, extra = {}, head = false) {
  const headers = { "Content-Type": contentType, ...BASE_HEADERS, ...extra };
  return new Response(head ? null : body, { status, headers });
}

export function createWorker(overrides = {}) {
  const cfg = {
    fetchImpl: (input, init) => fetch(input, init),
    now: () => Date.now(),
    slowMs: SLOW_MS,
    timeoutMs: TIMEOUT_MS,
    cacheTtlMs: CACHE_TTL_MS,
    minRefreshMs: MIN_REFRESH_MS,
    ...overrides
  };

  let cache = null; // { at, data }
  let inflight = null;

  async function runChecks(env) {
    const flat = GROUPS.flatMap((g) => g.items);
    const results = await Promise.all(flat.map((target) => checkTarget(target, {
      fetchImpl: cfg.fetchImpl,
      now: cfg.now,
      slowMs: cfg.slowMs,
      timeoutMs: cfg.timeoutMs
    })));
    const byId = new Map(results.map((r) => [r.id, r]));
    const checkedAt = cfg.now();
    const db = getDb(env);
    const history = db ? await readHistory(db, checkedAt) : null;

    const groups = GROUPS.map((g) => ({
      name: g.name,
      items: g.items.map((t) => {
        const r = byId.get(t.id);
        const item = {
          id: t.id,
          name: t.name,
          desc: t.desc,
          link: t.link,
          linkLabel: t.linkLabel,
          state: r.state,
          ms: r.ms,
          status: r.status,
          note: r.note,
          error: r.error,
          checkedAt
        };
        if (history && history[t.id] && history[t.id].length) item.days = history[t.id];
        return item;
      })
    }));

    const counts = { ok: 0, slow: 0, down: 0 };
    for (const g of groups) for (const it of g.items) counts[it.state] = (counts[it.state] || 0) + 1;
    const state = counts.down > 0 ? "down" : counts.slow > 0 ? "slow" : "ok";
    const data = {
      generatedAt: cfg.now(),
      checkedAt,
      today: jstDay(checkedAt),
      showDays: SHOW_DAYS,
      slowMs: cfg.slowMs,
      timeoutMs: cfg.timeoutMs,
      summary: { state, ok: counts.ok, slow: counts.slow, down: counts.down, total: counts.ok + counts.slow + counts.down },
      groups
    };

    if (db) await recordHistory(db, checkedAt, groups.flatMap((g) => g.items));
    return data;
  }

  async function getSnapshot(env, refresh) {
    const t = cfg.now();
    const age = cache ? t - cache.at : Infinity;
    const useCache = age < cfg.cacheTtlMs && !(refresh && age >= cfg.minRefreshMs);
    if (useCache) return cache.data;
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const data = await runChecks(env);
        cache = { at: cfg.now(), data };
        return data;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  async function handle(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = (request.method || "GET").toUpperCase();
    const head = method === "HEAD";
    const isRead = method === "GET" || method === "HEAD";

    if (path === "/api/status") {
      if (method === "OPTIONS") {
        return new Response(null, { status: 204, headers: { ...BASE_HEADERS, ...API_CORS } });
      }
      if (!isRead) {
        return jsonResponse(
          { error: "method_not_allowed", message: "GET で呼び出してください。" },
          405,
          { ...API_CORS, "Allow": "GET, HEAD, OPTIONS", "Cache-Control": "no-store" }
        );
      }
      try {
        const refresh = url.searchParams.get("refresh") === "1";
        const data = await getSnapshot(env, refresh);
        return jsonResponse(data, 200, {
          ...API_CORS,
          "Cache-Control": refresh ? "no-store" : "public, max-age=15, must-revalidate"
        }, head);
      } catch (err) {
        return jsonResponse({
          error: "internal_error",
          message: "状況を取得できませんでした。少し待ってからもう一度お試しください。"
        }, 500, { ...API_CORS, "Cache-Control": "no-store" }, head);
      }
    }

    if (path === "/" || path === "/index.html") {
      if (!isRead) return textResponse("Method Not Allowed", "text/plain; charset=utf-8", 405, { Allow: "GET, HEAD" });
      return textResponse(renderHtml(), "text/html; charset=utf-8", 200, {
        "Cache-Control": "public, max-age=0, must-revalidate",
        "Content-Security-Policy": HTML_CSP
      }, head);
    }
    if (path === "/style.css") {
      if (!isRead) return textResponse("Method Not Allowed", "text/plain; charset=utf-8", 405, { Allow: "GET, HEAD" });
      return textResponse(STYLE_CSS, "text/css; charset=utf-8", 200, {
        "Cache-Control": "public, max-age=300",
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'"
      }, head);
    }
    if (path === "/app.js") {
      if (!isRead) return textResponse("Method Not Allowed", "text/plain; charset=utf-8", 405, { Allow: "GET, HEAD" });
      return textResponse(APP_JS, "text/javascript; charset=utf-8", 200, {
        "Cache-Control": "public, max-age=300",
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'"
      }, head);
    }
    if (path === "/favicon.svg") {
      if (!isRead) return textResponse("Method Not Allowed", "text/plain; charset=utf-8", 405, { Allow: "GET, HEAD" });
      return textResponse(FAVICON_SVG, "image/svg+xml; charset=utf-8", 200, {
        "Cache-Control": "public, max-age=86400"
      }, head);
    }
    if (path === "/robots.txt") {
      if (!isRead) return textResponse("Method Not Allowed", "text/plain; charset=utf-8", 405, { Allow: "GET, HEAD" });
      return textResponse(ROBOTS_TXT, "text/plain; charset=utf-8", 200, { "Cache-Control": "public, max-age=3600" }, head);
    }

    if (!isRead) return textResponse("Method Not Allowed", "text/plain; charset=utf-8", 405, { Allow: "GET, HEAD" });
    return textResponse(NOT_FOUND_HTML, "text/html; charset=utf-8", 404, {
      "Cache-Control": "no-store",
      "Content-Security-Policy": HTML_CSP
    }, head);
  }

  return {
    async fetch(request, env) {
      return handle(request, env || {});
    }
  };
}

export default createWorker();
