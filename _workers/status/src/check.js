// 対象 1 つを確認する。応答コードと時間（ms）を測る。
// slowMs 以上かかった正常応答は "slow"、つながらない・エラー応答は "down"。

export function jstDay(ms) {
  return new Date(ms + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function isOkStatus(target, status) {
  if (Array.isArray(target.okStatus)) return target.okStatus.includes(status);
  return status >= 200 && status < 400;
}

export function stateOf(target, status, ms, slowMs) {
  if (!isOkStatus(target, status)) return "down";
  return ms >= slowMs ? "slow" : "ok";
}

export async function checkTarget(target, { fetchImpl, now, slowMs, timeoutMs }) {
  const started = now();
  const controller = new AbortController();
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const err = new Error("timeout");
      err.name = "TimeoutError";
      reject(err);
    }, timeoutMs);
  });

  try {
    const request = fetchImpl(target.url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": "SK-Hub-Status/1.0 (+https://status.sk-hub.jp/)",
        "Accept": "*/*"
      }
    });
    // fetchImpl が同期的に throw しても Promise.race で受けられるよう包む
    const res = await Promise.race([
      Promise.resolve().then(() => request),
      timeout
    ]);
    const ms = Math.max(0, Math.round(now() - started));

    let note = null;
    let noteEn = null;
    if (target.id === "blocklist" && isOkStatus(target, res.status)) {
      // 公開ドキュメントの版番号だけを読む（本文は 20KB ほど。読めなくても状態には影響しない）
      try {
        const json = await Promise.race([res.json(), timeout]);
        const version = json && json.fields && json.fields.version && json.fields.version.integerValue;
        if (version) {
          note = `ブロックリスト 第 ${version} 版を配信中`;
          noteEn = `Blocklist v${version} is being served`;
        }
      } catch (e) { /* note なしで続ける */ }
    } else {
      try { if (res.body && typeof res.body.cancel === "function") await res.body.cancel(); } catch (e) { /* そのまま */ }
    }

    const state = stateOf(target, res.status, ms, slowMs);
    return {
      id: target.id,
      state,
      status: res.status,
      ms,
      note,
      noteEn,
      error: state === "down" ? `HTTP ${res.status}` : null
    };
  } catch (err) {
    const ms = Math.max(0, Math.round(now() - started));
    const name = err && err.name;
    const timedOut = controller.signal.aborted || name === "AbortError" || name === "TimeoutError";
    return {
      id: target.id,
      state: "down",
      status: null,
      ms,
      note: null,
      noteEn: null,
      error: timedOut ? "timeout" : "network"
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
