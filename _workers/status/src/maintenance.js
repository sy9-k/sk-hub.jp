// メンテナンス告知の取り込み（https://data.sk-hub.jp/config/maintenance）
//   sk-hub.jp の各ページに出る帯（assets/maintenance.js）と同じ告知を、管理画面 /admin/maintenance/ が書く。
//   形は assets/maintenance.js と同じ:
//     { items: [ { id, active, close, level: info|warning|maintenance, message, services: [], startsAt, endsAt } ], updatedAt, updatedBy,
//       ＋ 古い読み手のために、先頭の 1 件と同じ active・close・level・message・services・startsAt・endsAt }
//     items がない（古い形）ときは、ドキュメント全体を 1 件として扱う。
//       ※ いまの data.sk-hub.jp は items が空配列のときも items を付けて返す（そのときは告知なし）。
//   「出している」の判定も assets/maintenance.js の live() に揃える:
//     active で、message か close があり、startsAt ≤ いま < endsAt（どちらかが無ければその側は制限なし）。
//     時刻はミリ秒の数値（文字列の日時が来ても読めるようにしておく）。
//   稼働状況のページは assets/maintenance.js でも「いつも帯を出す」ページ（ALWAYS）なので、services では絞らない。
//   出せるものが 1 件でもあれば、/api/status の notice（ページのお知らせ帯がそのまま出す形）に 1 件だけ返す。
//   複数あるときはレベル（maintenance > warning > info）を優先し、同じなら items の順。
//   close だけで message が空の告知は、ページを閉じる画面（assets/maintenance.js）と同じ文を代わりに入れる。
//   data.sk-hub.jp が落ちている・遅い・壊れた JSON のときは null（お知らせなし）。本体の確認はそのまま続ける。
export const MAINTENANCE_URL = "https://data.sk-hub.jp/config/maintenance";
export const MAINTENANCE_TIMEOUT_MS = 3000;
const LEVEL_RANK = { maintenance: 0, warning: 1, info: 2 };
const CLOSE_ONLY_MESSAGE = "ご不便をおかけしてすみません。終わるまで、しばらくお待ちください。";

export function toMs(v) {
  if (v == null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
  if (typeof v === "object" && typeof v.toMillis === "function") {
    const t = v.toMillis();
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

// ドキュメントを、お知らせ 1 件ずつの並びにする（古い形は全体で 1 件）
export function listMaintenance(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  if (Array.isArray(data.items)) {
    return data.items
      .filter((x) => x && typeof x === "object" && !Array.isArray(x))
      .map((x, i) => ({ ...x, id: x.id || String(i) }));
  }
  return [{ ...data, id: data.id || "0" }];
}

// assets/maintenance.js の live() と同じ判定
export function isLive(m, now) {
  if (!m || !m.active || !(m.message || m.close)) return false;
  const start = toMs(m.startsAt);
  const end = toMs(m.endsAt);
  return (!start || start <= now) && (!end || end > now);
}

// いま出せる告知から、/api/status の notice（{ level, message, startsAt, endsAt }）を 1 件作る。無ければ null
export function noticeFrom(data, now) {
  const live = listMaintenance(data).filter((m) => isLive(m, now));
  if (!live.length) return null;
  // 安定ソートなので、同じレベルなら items の順のまま
  live.sort((a, b) => {
    const ra = Object.prototype.hasOwnProperty.call(LEVEL_RANK, a.level) ? LEVEL_RANK[a.level] : 3;
    const rb = Object.prototype.hasOwnProperty.call(LEVEL_RANK, b.level) ? LEVEL_RANK[b.level] : 3;
    return ra - rb;
  });
  const m = live[0];
  const level = m.level === "warning" || m.level === "maintenance" ? m.level : "info";
  const message = typeof m.message === "string" && m.message ? m.message : (m.close ? CLOSE_ONLY_MESSAGE : "");
  if (!message) return null;
  return {
    level,
    message,
    startsAt: toMs(m.startsAt),
    endsAt: toMs(m.endsAt)
  };
}

// data.sk-hub.jp から告知を読む。失敗・タイムアウト・想定外の形は null（本文の確認を止めない）
export async function fetchMaintenanceNotice({ fetchImpl, now, timeoutMs = MAINTENANCE_TIMEOUT_MS }) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (controller) controller.abort();
      const err = new Error("timeout");
      err.name = "TimeoutError";
      reject(err);
    }, timeoutMs);
  });
  try {
    const request = fetchImpl(MAINTENANCE_URL, {
      method: "GET",
      redirect: "follow",
      ...(controller ? { signal: controller.signal } : {}),
      headers: {
        "User-Agent": "SK-Hub-Status/1.0 (+https://status.sk-hub.jp/)",
        "Accept": "application/json"
      }
    });
    const res = await Promise.race([Promise.resolve().then(() => request), timeout]);
    if (!res || !res.ok) {
      try { if (res && res.body && typeof res.body.cancel === "function") await res.body.cancel(); } catch (e) { /* そのまま */ }
      return null;
    }
    const data = await Promise.race([res.json(), timeout]);
    return noticeFrom(data, now());
  } catch (err) {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
