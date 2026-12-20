// 記録メモ（Search3958）を、SK's Toolbox の Memo と同期する本体（保存先の Firestore は差し替えられる形。テストできる）
//   Toolbox の同期（/toolbox/shared/sync-core.js）と同じしくみ: 同期用のパスフレーズ → 鍵 → 端末で暗号化 → accounts/{UID}/toolbox/memo
//   ・まとめ方も Toolbox と同じ（sync-merge.js の merge）。前回そろえたときの指紋（base）と、前回の Toolbox 側のスナップショット（last）を、この端末に覚える
//   ・記録メモに無いもの（フォルダ・ロックしたメモ・装飾のあるメモの中身・ロックの設定）は、last のまま通す（消えない）
//
// backend:
//   user() → { uid } | null
//   account(uid) → アカウントの文書 | null
//   keyDoc(uid) → { id, iter, salt, iv, check（どれも Uint8Array、iter は数） } | null
//   createKeyDoc(uid, 上と同じ形) … すでにあれば exists を投げる
//   memoTx(uid, fn) … トランザクション。fn(remote) の remote は { k, z, iv, data } | null。fn は { write: {k,z,iv,data} | null, value } を返し、value を返す
import { ITERATIONS, derive, exportKey, fail, hex, importKey, makeCheck, open, random, seal, verifyCheck } from "../../toolbox/shared/sync-crypto.js";
import { Conflict, baseOf, isEmpty, merge, sameSnap } from "../../toolbox/shared/sync-merge.js";
import { fromToolbox, toToolbox } from "./sk-memo-map.js";

export const MEMO_LIMIT = 1000000; // 暗号文の大きさの上限（バイト。Toolbox と同じ）
export const STATE_KEY = "sk_memo_sync";
const APP = "memo";

export function createMemoSync({ backend, storage }) {
  // 端末の状態: { uid, key, keyId, base, last }
  const load = () => { try { return JSON.parse(storage.getItem(STATE_KEY) || "null"); } catch (e) { return null; } };
  const save = (s) => storage.setItem(STATE_KEY, JSON.stringify(s));

  // status: signed-out / not-connected（Toolbox と連携していない）/ no-key（パスフレーズがまだない）/ locked（この端末でパスフレーズを入れていない）/ ready
  async function state() {
    const u = await backend.user();
    if (!u) return { status: "signed-out" };
    const account = await backend.account(u.uid);
    if (!account || !account.services || !account.services.toolbox) return { status: "not-connected", uid: u.uid };
    const key = await backend.keyDoc(u.uid);
    if (!key) return { status: "no-key", uid: u.uid };
    const s = load();
    return { status: s && s.uid === u.uid && s.keyId === key.id ? "ready" : "locked", uid: u.uid };
  }

  const start = (uid, key, keyId) => {
    const old = load();
    // 同じアカウントの同じ鍵なら、前回の記録を引きつぐ
    const keep = old && old.uid === uid && old.keyId === keyId ? old : {};
    save({ uid, key, keyId, base: keep.base || null, last: keep.last || null });
  };

  async function createKey(passphrase) {
    const u = await backend.user();
    if (!u) throw fail("signed-out");
    const salt = random(16), id = hex(random(8));
    const key = await derive(passphrase, salt, ITERATIONS);
    const { iv, check } = await makeCheck(key);
    await backend.createKeyDoc(u.uid, { id, iter: ITERATIONS, salt, iv, check });
    start(u.uid, await exportKey(key), id);
  }

  async function unlock(passphrase) {
    const u = await backend.user();
    if (!u) throw fail("signed-out");
    const d = await backend.keyDoc(u.uid);
    if (!d) throw fail("no-key");
    const key = await derive(passphrase, d.salt, d.iter);
    if (!(await verifyCheck(key, d.iv, d.check))) throw fail("wrong");
    start(u.uid, await exportKey(key), d.id);
  }

  // この端末のパスフレーズを忘れる（アカウントのデータは消えない）
  const forget = () => storage.removeItem(STATE_KEY);

  // 記録メモのメモの一覧 → Toolbox のスナップショット
  function localSnap(notes, last) {
    const prev = new Map(((last && last.l.notes) || []).map((n) => [n.id, n]));
    const out = [];
    const used = new Set();
    for (const g of notes) {
      const id = String(g.uid);
      used.add(id);
      out.push(toToolbox(g, prev.get(id)));
    }
    // ロックしたメモは、記録メモには出していない。そのまま残す
    prev.forEach((n, id) => { if (!used.has(id) && n.locked) out.push(n); });
    return { l: { folders: (last && last.l.folders) || [], notes: out }, f: { lock: last && last.f ? last.f.lock : null } };
  }

  // notes … 記録メモのメモの一覧（{ uid, title, content, isDeleted, createdAt, updatedAt }）
  // 戻り値: { notes: まとめたあとの一覧（readonly: Toolbox で編集するメモ）, result: same | pulled | pushed | both | too-big }
  //   鍵がほかの端末で作り直されていたら key-changed（パスフレーズを入れ直してもらう）。ロックの設定が食いちがっていたら memo-lock
  async function sync(notes) {
    const u = await backend.user();
    if (!u) throw fail("signed-out");
    const s = load();
    if (!s || s.uid !== u.uid) throw fail("locked");
    const key = await importKey(s.key);
    const local = localSnap(notes, s.last);
    let r;
    try {
      r = await backend.memoTx(u.uid, async (remoteDoc) => {
        let remote = null;
        if (remoteDoc) {
          if (remoteDoc.k !== s.keyId) throw fail("key-changed");
          remote = await open(key, u.uid, APP, remoteDoc);
        }
        const merged = merge(APP, local, remote, s.base);
        const pull = !sameSnap(merged, local);
        let push = remote ? !sameSnap(merged, remote) : !isEmpty(merged);
        let write = null, tooBig = false;
        if (push) {
          const box = await seal(key, u.uid, APP, merged);
          if (box.data.length > MEMO_LIMIT) { tooBig = true; push = false; }
          else write = { k: s.keyId, z: box.z, iv: box.iv, data: box.data };
        }
        return { write, value: { merged, remote, pull, push, tooBig } };
      });
    } catch (e) {
      if (e && e.code === "key-changed") forget();
      throw e;
    }
    s.last = r.tooBig ? (r.remote || s.last) : r.merged;
    s.base = r.tooBig ? (r.remote ? baseOf(APP, r.remote) : null) : baseOf(APP, r.merged);
    save(s);
    const view = r.merged.l.notes.map(fromToolbox).filter(Boolean);
    return { notes: view, result: r.tooBig ? "too-big" : r.pull && r.push ? "both" : r.pull ? "pulled" : r.push ? "pushed" : "same" };
  }

  return { state, createKey, unlock, forget, sync };
}
export { Conflict };
