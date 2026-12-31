// SK's Toolbox オンライン同期のうち、data.sk-hub.jp の /me/toolbox/*・/me/notices を使う側（Phase 5-D-1: APPS_DATA_API_ENABLED のとき）。
//   /toolbox/shared/sync-core.js が、APPS_DATA_API_ENABLED のときだけこのモジュールの関数を呼ぶ（OFF は Firestore のトランザクションのまま）。
//   ・Firebase・DOM は読み込まない（currentUser・アカウントの判定・data API は呼ぶ側から渡す。テストでそのまま動かせる）
//   ・Firestore のトランザクションの代わりに「読む → まとめる → 書く → もう一度読んで確かめる」。
//     送ったあとに別の端末の書き込みが入っていたら（k・z・iv・data が変わっていたら）読み直してまとめ直す（最大 3 回）。
//     それでも食い違ったときは書き込みを受け入れて続行し、次の同期でまたまとめる（暗号文はそのまま、サーバは復号しない）
//   ・暗号文は標準 base64 の文字列で往復する（bytesToB64 / b64ToBytes）
//   ・まとめ方・暗号は Firestore 版と同じ（sync-merge.js・sync-crypto.js）
import { Conflict, SYNC_APPS, baseOf, isEmpty, merge, readLocal, sameSnap, writeLocal } from "./sync-merge.js";
import { ITERATIONS, derive, exportKey, fail, hex, importKey, makeCheck, open as openBox, random, seal, verifyCheck } from "./sync-crypto.js";

// 暗号文の大きさの上限（バイト。Firestore のセキュリティルール・4-D の API と同じ）
export const LIMITS = { settings: 20000, todo: 400000, memo: 1000000, countdown: 100000, calc: 50000, timetable: 100000, roulette: 50000 };

// currentUser() → Promise<{ uid } | null>
// hub … { accountUsable, isConnected, rememberAccount, setUnreadHint }（/assets/hub/account.js）
// api … /assets/hub/apps-api.js（getAccount・getToolboxDoc・putToolboxDoc・wipeToolbox・listNotices・bytesToB64・b64ToBytes・isDataError）
export function createSyncCoreApi({ currentUser, hub, api }) {
  function rawOf(app) {
    const def = SYNC_APPS[app];
    const keys = def.keys ? Object.values(def.keys) : [def.storage];
    return keys.map((k) => { try { return localStorage.getItem(k); } catch (e) { return null; } }).join("\u0000");
  }

  const open = (key, uid, app, d) => openBox(key, uid, app, { z: d.z, iv: api.b64ToBytes(d.iv), data: api.b64ToBytes(d.data) });

  // status: signed-out / unregistered / not-connected / ready（hasKey: 同期用のパスフレーズがもう決まっているか）
  async function accountState() {
    const user = await currentUser();
    if (!user) return { status: "signed-out" };
    const account = await api.getAccount();
    if (!account || !hub.accountUsable(account)) return { status: "unregistered", user };
    hub.rememberAccount(user, account);
    if (!hub.isConnected(account, "toolbox")) return { status: "not-connected", user, account };
    const key = await api.getToolboxDoc("key");
    return { status: "ready", user, account, hasKey: !!key };
  }

  // はじめて同期するとき: パスフレーズを決めて、確かめるための値をアカウントに保存する（PUT /me/toolbox/key。既にあれば exists）
  async function createKey(passphrase) {
    const user = await currentUser();
    if (!user) throw fail("signed-out");
    const salt = random(16), id = hex(random(8));
    const key = await derive(passphrase, salt, ITERATIONS);
    const { iv, check } = await makeCheck(key);
    if (await api.getToolboxDoc("key")) throw fail("exists");
    try {
      await api.putToolboxDoc("key", {
        v: 1, id, iter: ITERATIONS,
        salt: api.bytesToB64(salt), iv: api.bytesToB64(iv), check: api.bytesToB64(check)
      });
    } catch (e) {
      if (api.isDataError(e, "already-exists")) throw fail("exists");
      throw e;
    }
    return { uid: user.uid, key: await exportKey(key), keyId: id };
  }

  // ほかの端末で決めたパスフレーズを入れたとき。違えば wrong
  async function unlock(passphrase) {
    const user = await currentUser();
    if (!user) throw fail("signed-out");
    const d = await api.getToolboxDoc("key");
    if (!d) throw fail("no-key");
    const key = await derive(passphrase, api.b64ToBytes(d.salt), d.iter);
    if (!(await verifyCheck(key, api.b64ToBytes(d.iv), api.b64ToBytes(d.check)))) throw fail("wrong");
    return { uid: user.uid, key: await exportKey(key), keyId: d.id };
  }

  // アカウントに保存した Toolbox の同期のデータを、すべて削除する（DELETE /me/toolbox の wipe）
  async function wipe() {
    const user = await currentUser();
    if (!user) throw fail("signed-out");
    await api.wipeToolbox();
  }

  // 同期するアプリを 1 つずつ合わせる。戻り値は Firestore 版と同じ { results, changed }
  async function syncApps(cfg, apps) {
    const user = await currentUser();
    if (!user) throw fail("signed-out");
    if (user.uid !== cfg.uid) throw fail("other-user");
    const key = await importKey(cfg.key);
    const uid = user.uid;
    cfg.base = cfg.base || {};
    const results = {};
    const changed = [];

    for (const app of apps) {
      if (!SYNC_APPS[app]) continue;
      try {
        let r = null;
        let pushed = false;
        for (let attempt = 0; attempt < 3 && !r; attempt += 1) {
          const doc = await api.getToolboxDoc(app);
          let remote = null;
          if (doc) {
            if (doc.k !== cfg.keyId) throw fail("key-changed");
            remote = await open(key, uid, app, doc);
          }
          const raw = rawOf(app);
          const local = readLocal(app);
          const merged = merge(app, local, remote, cfg.base[app] || null);
          const pull = !sameSnap(merged, local);
          let push = remote ? !sameSnap(merged, remote) : !isEmpty(merged);
          let tooBig = false;
          let sent = null;
          if (push) {
            const box = await seal(key, uid, app, merged);
            if (box.data.length > LIMITS[app]) { tooBig = true; push = false; }
            else {
              sent = { v: 1, k: cfg.keyId, z: box.z, iv: api.bytesToB64(box.iv), data: api.bytesToB64(box.data) };
              await api.putToolboxDoc(app, sent);
              pushed = true;
            }
          }
          // 送ったあとに別の端末の書き込みが入っていないか確かめる（変わっていたら読み直してまとめ直す）
          if (sent && attempt < 2) {
            const again = await api.getToolboxDoc(app);
            const same = again && again.k === sent.k && !!again.z === !!sent.z && again.iv === sent.iv && again.data === sent.data;
            if (!same) continue;
          }
          // 前の試行で送っていたなら、読み直した相手がそのままでも、結果は pushed（送った）のままにする
          r = { merged, remote, pull, push: push || pushed, tooBig, raw };
        }
        // 同期のあいだに、この端末で書きかえていたら、こちらには書かない（前回そろえたときのまま。次の同期でまとめる）
        if (r.pull && rawOf(app) !== r.raw) { results[app] = "same"; continue; }
        if (r.pull) changed.push(...writeLocal(app, r.merged));
        // 大きすぎて送れなかったとき、アカウントとそろっているのは、アカウントにあるほう
        cfg.base[app] = r.tooBig ? (r.remote ? baseOf(app, r.remote) : null) : baseOf(app, r.merged);
        results[app] = r.tooBig ? "too-big" : r.pull && r.push ? "both" : r.pull ? "pulled" : r.push ? "pushed" : "same";
      } catch (e) {
        if (e.code === "key-changed") throw e;
        results[app] = e instanceof Conflict ? e.code : "error";
        if (!(e instanceof Conflict)) console.warn("[Toolbox sync]", app, e);
      }
    }
    return { results, changed };
  }

  // お知らせ（GET /me/notices?limit=5）。Firestore 版と同じく「開いた印（noticesSeenAt）より新しいもの」だけを items にする
  // 戻り値: { unread, items: [{ id, kind, title, body, at }] }
  async function notices() {
    const user = await currentUser();
    if (!user) return null;
    const res = await api.listNotices(5);
    const seen = res && res.noticesSeenAt != null ? Number(res.noticesSeenAt) : null;
    const unread = Number(res && res.unread) || 0;
    hub.setUnreadHint(unread);
    const items = ((res && res.notices) || [])
      .filter((n) => seen == null || (Number(n.createdAt) || 0) > seen)
      .map((n) => ({
        id: n.id,
        kind: n.kind,
        title: String(n.title || ""),
        body: String(n.body || "").slice(0, 200),
        at: Number(n.createdAt) || 0
      }));
    return { unread, items };
  }

  return { accountState, createKey, unlock, wipe, syncApps, notices };
}
