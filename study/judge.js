// 学習が終わったときの「覚えぐあい」の AI 判定（judge.sk-hub.jp の Worker）
//   ・その回に答えた単語をまとめて 1 回だけ送る。送るのは、単語・意味・答えた記録だけ（アカウントの情報は送らない）
//   ・AI は単語ごとに state（new / weak / learning / mastered）と days（次に出すまでの日数）を返す
//   ・使えない（オフライン・時間切れ・上限）ときは null。呼び出し側は、ルールで動かした記録のままにする
const URL_JUDGE = "https://judge.sk-hub.jp/";
const TIMEOUT = 60000; // 推論に十数秒〜かかることがある。学習が終わったあとの裏の処理なので待てる
export const MAX_ITEMS = 30;

// items: [{ id, w, m, lang, h, ok, ng }] → Map(id → { state, days }) か null
export async function askJudgement(items) {
  if (!items.length) return new Map();
  if (typeof navigator !== "undefined" && navigator.onLine === false) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT);
  try {
    const res = await fetch(URL_JUDGE, {
      method: "POST", signal: ctl.signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: items.slice(0, MAX_ITEMS) })
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !Array.isArray(data.items)) return null;
    return new Map(data.items.filter((x) => x && typeof x.id === "number" && typeof x.state === "string").map((x) => [x.id, { state: x.state, days: Number(x.days) || 0 }]));
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
