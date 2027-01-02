// sk-hub-mcp — 日付の小道具（すべて Asia/Tokyo の暦日で数える。サーバーは UTC なので Date.UTC で計算する）
//   "YYYY-MM-DD" は文字列のまま比較できる（同じ暦なら辞書順＝日付順）

export const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

function pad(n) { return (n < 10 ? "0" : "") + n; }

export function fmtUtcYmd(d) {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

// いまの Asia/Tokyo の日付 "YYYY-MM-DD"
export function todayYmd(now = Date.now()) {
  return fmtUtcYmd(new Date(now + JST_OFFSET_MS));
}

// 1970-01-01 を 0 とする通し日数（暦日。時刻は切り捨て）
export function ymdToDayNum(ymd) {
  const [y, m, d] = String(ymd).split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

export function parseYmd(ymd) {
  const [y, m, d] = String(ymd).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

// 0 = 月曜 … 5 = 土曜 … 6 = 日曜（時間割の曜日インデックス）
export function weekdayMon0(ymd) {
  const js = parseYmd(ymd).getUTCDay(); // 0 = 日曜
  return (js + 6) % 7;
}

// 繰り返しの次の日付（toolbox/shared/remind.js の nextDue と同じ規則。月曜始まりではなく暦の計算）
export function nextDueYmd(due, repeat) {
  const d = parseYmd(due);
  if (isNaN(d.getTime())) return null;
  if (repeat === "daily") d.setUTCDate(d.getUTCDate() + 1);
  else if (repeat === "weekdays") { do { d.setUTCDate(d.getUTCDate() + 1); } while (d.getUTCDay() === 0 || d.getUTCDay() === 6); }
  else if (repeat === "weekly") d.setUTCDate(d.getUTCDate() + 7);
  else if (repeat === "biweekly") d.setUTCDate(d.getUTCDate() + 14);
  else if (repeat === "monthly") {
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + 1);
    const dim = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, dim));
  } else if (repeat === "yearly") d.setUTCFullYear(d.getUTCFullYear() + 1);
  else return null;
  return fmtUtcYmd(d);
}
