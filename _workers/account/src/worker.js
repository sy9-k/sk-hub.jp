// SK Hub Systems アカウント（https://account.sk-hub.jp/）
// ページは置かず、sk-hub.jp（GitHub Pages）の /account/ をそのつど取ってきて返す中継役（support.sk-hub.jp と同じしくみ）。
// なので、アカウントのページを直すときは sk-hub.jp のリポジトリにプッシュするだけでよい（この Worker の deploy はいらない）。
//
//   account.sk-hub.jp/            → sk-hub.jp/account/
//   account.sk-hub.jp/invites/    → sk-hub.jp/account/invites/
//   account.sk-hub.jp/account/…   → ページの中の絶対パス（/account/account-page.js など）はそのまま取ってくる。/account/ と /account/invites/ だけ /・/invites/ に移す
//   account.sk-hub.jp/assets/…    → sk-hub.jp/assets/…（共通の部品は同じパスのまま。SHARED）
//   上のどれでもないもの          → sk-hub.jp の同じページへ移す（ページの中の /products/ や /waiting/ へのリンク）
//
// ログインの状態（Firebase）はアドレスごとに別なので、account.sk-hub.jp でログインしても、sk-hub.jp のプロダクトには届かない。
// その引き継ぎ（api.sk-hub.jp 側）ができるまで、sk-hub.jp/account/ からここへ移す切り替えは入れない（kr の Worker の ACCOUNT_SUBDOMAIN）。
const ORIGIN = "https://sk-hub.jp";
const SHARED = [
  /^\/assets\//, /^\/frameworks\//, /^\/icons\//, /^\/policies\/docs\//, /^\/updates\/updates\.json$/, /^\/google[0-9a-f]+\.html$/,
  /^\/y-filter\/(firebase-config\.js|shared\/)/, /^\/support\/articles\.js$/, /^\/support\/chat-widget\.(css|js)$/, /^\/support\/chat-flows\.json$/, /^\/waiting\/[^/]+\.(css|js|png)$/,
  /^\/(dictionary\/ico|nagi\/ico|toolbox\/icon|study\/ico|study\/icon)/
];
const CACHE_SECONDS = 60; // GitHub Pages から取ったものを Cloudflare に置いておく時間（直してから出るまで最大これだけかかる）
// sso.html を iframe に入れていいページ。assets/hub/sso.js の ALLOWED_ORIGINS（実際に聞いてくるページ）に加えて、
// support.sk-hub.jp（そのページの見えない iframe が sk-hub.jp の bridge.html を開き、その中の iframe が sso.html を開くので、祖先に support.sk-hub.jp が入る）
const FRAME_ALLOW = "frame-ancestors https://sk-hub.jp https://yeorm.sk-hub.jp https://obang.sk-hub.jp https://support.sk-hub.jp";
const isHtml = (res) => (res.headers.get("Content-Type") || "").includes("text/html");
const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin"
};
// 応答に共通のセキュリティヘッダーを付ける（すでに付いているものは変えない）
function withSecurityHeaders(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
  return out;
}

async function handle(request) {
    const url = new URL(request.url);
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });

    const path = url.pathname;
    if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /\n", { headers: { "Content-Type": "text/plain; charset=utf-8" } });

    // /account/ と /account/invites/ は、このアドレスでは / と /invites/
    if (/^\/account\/?$/.test(path)) { url.pathname = "/"; return Response.redirect(url.toString(), 301); }
    if (/^\/account\/invites\/?$/.test(path)) { url.pathname = "/invites/"; return Response.redirect(url.toString(), 301); }

    let upstreamPath;
    if (path === "/") upstreamPath = "/account/";
    else if (/^\/invites\/?$/.test(path)) upstreamPath = "/account/invites/";
    else if (path.startsWith("/account/") || SHARED.some((re) => re.test(path))) upstreamPath = path;
    else return Response.redirect(ORIGIN + path + url.search, 302); // アカウントのものではない → sk-hub.jp の同じページへ

    const upstream = new URL(upstreamPath + url.search, ORIGIN);
    const res = await fetch(upstream.toString(), {
      method: request.method,
      redirect: "manual",
      headers: { "User-Agent": "sk-account-worker", "Accept": request.headers.get("Accept") || "*/*", "X-SK-Account-Proxy": "1" },
      cf: { cacheTtl: CACHE_SECONDS, cacheEverything: true }
    });

    if (res.status === 404) return Response.redirect(ORIGIN + path + url.search, 302);

    // GitHub Pages の移動（/account/invites → /account/invites/ など）を、このアドレスに合わせる
    if (res.status >= 300 && res.status < 400) {
      let target = res.headers.get("Location") || "";
      try {
        const u = new URL(target, upstream);
        if (u.origin === ORIGIN && (u.pathname === "/account/" || u.pathname === "/account/invites/")) {
          target = url.origin + u.pathname.slice("/account".length) + u.search + u.hash;
        } else if (u.origin === ORIGIN && (u.pathname.startsWith("/account/") || SHARED.some((re) => re.test(u.pathname)))) {
          target = url.origin + u.pathname + u.search + u.hash;
        } else {
          target = u.toString();
        }
      } catch (e) { /* そのまま返す */ }
      return new Response(null, { status: res.status, headers: { Location: target } });
    }

    let out = new Response(res.body, res);
    // 検索に出すのは、切り替えまでは sk-hub.jp/account/ のまま（canonical は HTML のまま）。ここは noindex にしておく
    out.headers.set("X-Robots-Tag", "noindex");
    // iframe に入れていいのは sso.html だけ（sk-hub.jp のページから、ログイン中かを聞く）。ほかのページは入れさせない
    if (isHtml(res)) out.headers.set("Content-Security-Policy", path === "/assets/hub/sso.html" ? FRAME_ALLOW : "frame-ancestors 'none'");
    out.headers.set("Cache-Control", `public, max-age=${CACHE_SECONDS}`);
    for (const h of ["x-github-request-id", "x-served-by", "x-cache", "x-cache-hits", "x-timer", "x-fastly-request-id", "via"]) out.headers.delete(h);
    return out;
}

export default {
  async fetch(request) {
    return withSecurityHeaders(await handle(request));
  }
};
