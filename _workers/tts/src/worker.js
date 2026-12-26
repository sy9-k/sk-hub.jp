// SK Study の読み上げの声（https://tts.sk-hub.jp/）
// Cloudflare Workers AI の MeloTTS で作った音声（mp3）を返す。同じ言葉は Cloudflare に置いておくので、2 回目からは AI を呼ばない。
//
//   GET /?l=en-US&t=Hello   → audio/mpeg
//   l … 言語（LANGS のキー）  t … 読む言葉（200 文字まで）
//   GET /a/<言語>/<ID>.mp3  → 事前に作った音声（R2）。ID は SHA-256(言語 + "\n" + 言葉) の 16 進の先頭 24 文字
//   速さは端末側（audio.playbackRate）で変える。なので速さが違っても同じ音声を使い回せる
const MODEL = "@cf/myshell-ai/melotts";
const LANGS = { "en-US": "en", "ko-KR": "kr", "zh-CN": "zh" };
const ALLOWED_ORIGINS = [/^https:\/\/(www\.)?sk-hub\.jp$/, /^https:\/\/[a-z0-9-]+\.sk-hub\.jp$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/];
const MAX_CHARS = 200;

function cors(origin) {
  return { "Access-Control-Allow-Origin": origin, "Vary": "Origin" };
}
const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin"
};
function withSecurityHeaders(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
  return out;
}
const fail = (status, message, origin) =>
  new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...(origin ? cors(origin) : {}) } });

async function handle(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    const okOrigin = ALLOWED_ORIGINS.some((re) => re.test(origin)) ? origin : "";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...(okOrigin ? cors(okOrigin) : {}), "Access-Control-Allow-Methods": "GET" } });
    if (request.method !== "GET") return fail(405, "Method Not Allowed", okOrigin);
    if (!okOrigin) return fail(403, "Forbidden", "");

    const url = new URL(request.url);

    // 事前に作った音声: GET /a/<言語>/<ID>.mp3（R2 の sk-study-audio）。なければ 404（クライアントは端末の声などに回る）
    const pack = url.pathname.match(/^\/a\/(en-US|ko-KR|zh-CN|ja-JP)\/([0-9a-f]{24})\.mp3$/);
    if (pack) {
      const obj = env.AUDIO ? await env.AUDIO.get(`${pack[1]}/${pack[2]}.mp3`) : null;
      if (!obj) return fail(404, "not found", okOrigin);
      return new Response(obj.body, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "public, max-age=31536000, immutable", ...cors(okOrigin) } });
    }

    const lang = LANGS[url.searchParams.get("l")];
    const text = (url.searchParams.get("t") || "").trim();
    if (!lang) return fail(400, "unknown language", okOrigin);
    if (!text || text.length > MAX_CHARS) return fail(400, "bad text", okOrigin);

    // 同じ言葉・同じ声は置いておく（キーに Origin は入れない）
    const cache = caches.default;
    const key = new Request(`https://tts.sk-hub.jp/_c/${url.searchParams.get("l")}/${encodeURIComponent(text)}`);
    let res = await cache.match(key);
    if (!res) {
      let out;
      try { out = await env.AI.run(MODEL, { prompt: text, lang }); } catch (e) { return fail(502, "tts failed", okOrigin); }
      if (!out || !out.audio) return fail(502, "tts failed", okOrigin);
      const bin = Uint8Array.from(atob(out.audio), (c) => c.charCodeAt(0));
      res = new Response(bin, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "public, max-age=31536000, immutable" } });
      ctx.waitUntil(cache.put(key, res.clone()));
    }
    const reply = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors(okOrigin))) reply.headers.set(k, v);
    return reply;
}

export default {
  async fetch(request, env, ctx) {
    return withSecurityHeaders(await handle(request, env, ctx));
  }
};
