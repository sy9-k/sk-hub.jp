// SK Study の「覚えぐあい」の判定（https://judge.sk-hub.jp/）
// 学習が終わったときに、その回に答えた単語をまとめて受け取り、単語ごとの「状態」と「次に出す日」を返す。
//
//   POST /  { items: [{ id, w, m, lang, h: [[ok(0|1), type("c"|"w"), dir("f"|"b")], …（古い順・最大 8）], ok, ng }, …（30 件まで）] }
//     → { items: [{ id, state: "new"|"weak"|"learning"|"mastered", days: 0〜60 }, …] }
//   w … 単語  m … 意味  lang … en / ko / zh / custom  h … 直近の答え方  ok・ng … これまでの正解・まちがいの数
// AI が使えない・答えが読めないときは 502。呼び出し側は、ルールで動かした記録のままにする。
// 送られるのは、単語・意味・答えた記録だけ。アカウントの情報は受け取らない。
const MODEL = "@cf/google/gemma-4-26b-a4b-it";
const ALLOWED_ORIGINS = [/^https:\/\/(www\.)?sk-hub\.jp$/, /^https:\/\/[a-z0-9-]+\.sk-hub\.jp$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/];
const LANG_NAMES = { en: "English", ko: "Korean", zh: "Chinese", custom: "a school subject" };
const STATES = ["new", "weak", "learning", "mastered"];
const MAX_ITEMS = 30;

const cors = (origin) => ({ "Access-Control-Allow-Origin": origin, "Vary": "Origin" });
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
const json = (data, status, origin) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...(origin ? cors(origin) : {}) } });
const clip = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);

function line(it) {
  const h = it.h.map(([ok, t, d]) => `${ok ? "O" : "X"}${t === "w" ? "typed" : "choice"}${d === "b" ? "(JA→foreign)" : ""}`).join(" ");
  return `${it.id}. [${LANG_NAMES[it.lang]}] "${it.w}" = "${it.m}" | recent: ${h} | total ${it.ok} correct, ${it.ng} wrong`;
}

async function handle(request, env) {
    const origin = request.headers.get("Origin") || "";
    const okOrigin = ALLOWED_ORIGINS.some((re) => re.test(origin)) ? origin : "";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...(okOrigin ? cors(okOrigin) : {}), "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type" } });
    if (request.method !== "POST") return json({ error: "Method Not Allowed" }, 405, okOrigin);
    if (!okOrigin) return json({ error: "Forbidden" }, 403, "");

    let body;
    try { body = await request.json(); } catch (e) { return json({ error: "bad json" }, 400, okOrigin); }
    const items = (Array.isArray(body.items) ? body.items : []).slice(0, MAX_ITEMS).map((x) => {
      const h = (Array.isArray(x.h) ? x.h : []).slice(-8).map((y) => Array.isArray(y) ? [y[0] ? 1 : 0, y[1] === "w" ? "w" : "c", y[2] === "b" ? "b" : "f"] : null).filter(Boolean);
      return {
        id: Number(x.id), w: clip(x.w, 100), m: clip(x.m, 200), lang: LANG_NAMES[x.lang] ? x.lang : "custom", h,
        ok: Math.max(0, Math.min(999, Number(x.ok) || 0)), ng: Math.max(0, Math.min(999, Number(x.ng) || 0))
      };
    }).filter((x) => Number.isInteger(x.id) && x.w && x.m && x.h.length);
    if (!items.length) return json({ error: "bad input" }, 400, okOrigin);

    const prompt = `You are a spaced-repetition tutor. For each vocabulary item, judge how well the student knows it and when to show it next.
Answer history legend: O=correct, X=wrong, "typed"=typed answer (strong evidence), "choice"=multiple choice or card (weak evidence), (JA→foreign)=answered in the foreign language (harder). Oldest first.
States: new (hardly practiced), weak (recent mistakes), learning (getting there), mastered (steady recall, e.g. recent correct answers including typed ones or both directions).
days = days from today until it should appear again: weak 0-1, learning 1-4, mastered 7-30. Long or hard items get shorter intervals; short easy items longer. When unsure, choose learning with a short interval.
Items:
${items.map(line).join("\n")}
Reply as JSON only: one entry per item id.`;
    let out;
    const params = {
      messages: [{ role: "user", content: prompt }],
      max_tokens: 1500 + items.length * 40, // 推論のぶんも見込む
      response_format: {
        type: "json_schema",
        json_schema: {
          type: "object",
          properties: { items: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, state: { type: "string", enum: STATES }, days: { type: "integer" } }, required: ["id", "state", "days"] } } },
          required: ["items"]
        }
      }
    };
    try {
      // 推論に時間がかかるので、抑える指定を付けてみる。受けつけないモデルなら、付けずにもう一度
      try { out = await env.AI.run(MODEL, { ...params, reasoning_effort: "low", chat_template_kwargs: { enable_thinking: false } }); }
      catch (e) { out = await env.AI.run(MODEL, params); }
    } catch (e) { return json({ error: "ai failed", detail: clip(e && e.message, 300) }, 502, okOrigin); }
    // モデルによって、返りの形（response / choices[0].message.content）も、JSON を ``` で囲むかどうかも違う
    let r = out && (out.response !== undefined ? out.response : out.choices && out.choices[0] && out.choices[0].message && out.choices[0].message.content);
    if (typeof r === "string") {
      const text = r.replace(/^[\s\S]*?```(?:json)?\s*([\s\S]*?)```[\s\S]*$/i, "$1").trim();
      try { r = JSON.parse(text); } catch (e) { try { r = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)); } catch (e2) { r = null; } }
    }
    if (!r || !Array.isArray(r.items)) return json({ error: "bad answer", detail: clip(JSON.stringify(out), 300) }, 502, okOrigin);
    const ids = new Set(items.map((x) => x.id));
    const res = r.items.filter((x) => x && ids.has(x.id) && STATES.includes(x.state)).map((x) => ({ id: x.id, state: x.state, days: Math.max(0, Math.min(60, Math.round(Number(x.days)) || 0)) }));
    if (!res.length) return json({ error: "bad answer" }, 502, okOrigin);
    return json({ items: res }, 200, okOrigin);
}

export default {
  async fetch(request, env) {
    return withSecurityHeaders(await handle(request, env));
  }
};
