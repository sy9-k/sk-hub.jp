// SK認定コンテンツの編集者（/editors/）。開発者だけ
//   SK Study の「SK認定コンテンツ」（単語帳・講座・レッスン）の編集者。studyContentEditors/{UID} がある人
//   編集者は直接は公開できず、「申請」（studySkDrafts/{kind}__{ID}）を出す。ここで中身を確かめて「公開」すると studySkContent に入る（開発者だけが書ける）。「差し戻し」は理由つきで本人に知らせる
//   UID（アカウントを探す画面でコピーできる）を入れて付ける・外す。付ける・外すは、本人のアカウントの「お知らせ」でも知らせる
//   データの形と権限は y-filter リポジトリの systems/firestore.rules（このリポジトリの _study-content-rules.md に追加分）
import {
  collection, deleteDoc, doc, getDoc, getDocs, serverTimestamp, setDoc, writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  $, ADMIN_DATA_API_ENABLED, adminApi, busy, button, card, confirmDialog, db, el, empty, errorNote, fmtDateTime, listItem, logAction, note, promptDialog, startAdmin, toMillis, toast
} from "/shared/admin.js";

const root = $("[data-page]");
let currentUid = "";

// ---------- UID を入れる ----------
const form = el("form", "ad-search");
const field = el("label", "m3-field");
const input = el("input", "m3-field__input ad-mono");
input.autocomplete = "off";
input.spellcheck = false;
input.placeholder = "UID（「アカウントを探す」でコピーできます）";
field.append(el("span", "m3-field__label", "UID"), input);
const add = button("権限を付ける", { iconName: "add", type: "submit" });
form.append(field, add);
form.addEventListener("submit", (e) => {
  e.preventDefault();
  const uid = input.value.trim();
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(uid)) { toast("UID の形が違います"); return; }
  busy(add, () => grant(uid));
});

const draftBox = el("div");
const listBox = el("div");
root.replaceChildren(
  draftBox,
  card("edit_note", "権限を付ける",
    note("編集者が作った内容は、すぐには公開されません。上の「申請」で中身を確かめて、公開したものだけが SK Study に出ます。"),
    note("SK Study にログインして使うアカウントの UID を入れます。付けると、その人は SK認定コンテンツの単語帳・講座・レッスンを作ったり直したり、消したりできます（ほかの人の学習の記録は見られません）。"),
    form),
  listBox);

async function grant(uid) {
  let acct;
  try {
    if (ADMIN_DATA_API_ENABLED) acct = await adminApi.getAccountOrNull(uid);
    else { const s = await getDoc(doc(db, "accounts", uid)); acct = s.exists() ? s.data() : null; }
  } catch (err) { root.prepend(errorNote(err)); return; }
  if (!acct) { toast("この UID のアカウントはありません。UID が合っているか確かめてください"); return; }
  const name = String((acct.profile && acct.profile.name) || "").trim().slice(0, 40) || "（名前なし）";
  const ok = await confirmDialog({ title: `${name} さんに編集者の権限を付けますか？`, text: "SK認定コンテンツを、作る・直す・消す「申請」を出せるようになります（公開は、ここで確かめてからです）。", ok: "付ける" });
  if (!ok) return;
  try {
    if (ADMIN_DATA_API_ENABLED) {
      // PUT /study/content-editors/:uid → POST /accounts/:uid/notices（2 回に分かれる。先に権限、そのあとお知らせ）
      await adminApi.putContentEditor(uid, { name });
      await adminApi.createNotice(uid, {
        kind: "info", title: "SK認定コンテンツの編集者になりました",
        body: "SK Study（https://sk-hub.jp/study/）の「SK認定コンテンツ」で、単語帳や講座を作ったり直したりして、公開の申請を出せるようになりました。SK が確かめると公開されます。"
      });
    } else {
      const b = writeBatch(db);
      b.set(doc(db, "studyContentEditors", uid), { name, grantedAt: serverTimestamp(), grantedBy: currentUid });
      b.set(doc(collection(db, "accounts", uid, "notices")), {
        kind: "info", title: "SK認定コンテンツの編集者になりました",
        body: "SK Study（https://sk-hub.jp/study/）の「SK認定コンテンツ」で、単語帳や講座を作ったり直したりして、公開の申請を出せるようになりました。SK が確かめると公開されます。", createdAt: serverTimestamp()
      });
      await b.commit();
    }
    await logAction("editor.grant", uid, name);
    input.value = "";
    toast("権限を付けました");
  } catch (err) { root.prepend(errorNote(err)); }
  load();
}

async function revoke(uid, e) {
  const ok = await confirmDialog({ title: `${e.name} さんの編集者の権限を外しますか？`, text: "SK認定コンテンツを直せなくなります。この人が作ったコンテンツは残ります。", ok: "外す" });
  if (!ok) return;
  try {
    if (ADMIN_DATA_API_ENABLED) await adminApi.deleteContentEditor(uid);
    else await deleteDoc(doc(db, "studyContentEditors", uid));
    await logAction("editor.revoke", uid, e.name);
    toast("外しました");
  } catch (err) { root.prepend(errorNote(err)); }
  load();
}

// ---------- 申請 ----------
function summary(d) {
  let data = null;
  try { data = d.json ? JSON.parse(d.json) : null; } catch (e) { data = null; }
  if (d.deleted) return "消す申請";
  if (!data) return "（中身を読めません）";
  return d.kind === "course"
    ? `講座 ・ ${(data.units || []).length} ユニット ・ 単語セット ${(data.sets || []).length}`
    : `単語帳 ・ ${(data.words || []).length} 語`;
}

async function publish(id, d) {
  const what = `「${d.title || d.ref}」`;
  const ok = await confirmDialog({
    title: d.deleted ? `${what}を、SK認定コンテンツから消しますか？` : `${what}を公開しますか？`,
    text: d.deleted ? "みんなの一覧から消えます（あとで、もう一度公開すれば戻せます）。" : "SK Study の SK認定コンテンツに、すぐ出ます。同じ ID のものは置きかわります。",
    ok: d.deleted ? "消す" : "公開する"
  });
  if (!ok) return;
  try {
    if (ADMIN_DATA_API_ENABLED) {
      // PUT /study/sk-content/:id → DELETE /study/sk-drafts/:id → POST /accounts/:author/notices（先に公開してから申請を消す）
      await adminApi.putSkContent(id, { kind: d.kind, ref: d.ref, deleted: !!d.deleted, json: d.deleted ? "" : d.json, title: d.deleted ? "" : d.title || "" });
      await adminApi.deleteSkDraft(id);
      if (d.author) await adminApi.createNotice(d.author, { kind: "info", title: d.deleted ? "SK認定コンテンツの消す申請を承認しました" : "SK認定コンテンツの申請を公開しました", body: `${what}の申請を承認しました。` });
    } else {
      const b = writeBatch(db);
      b.set(doc(db, "studySkContent", id), { kind: d.kind, ref: d.ref, deleted: !!d.deleted, json: d.deleted ? "" : d.json, title: d.deleted ? "" : d.title || "", updatedAt: serverTimestamp(), updatedBy: currentUid });
      b.delete(doc(db, "studySkDrafts", id));
      if (d.author) b.set(doc(collection(db, "accounts", d.author, "notices")), { kind: "info", title: d.deleted ? "SK認定コンテンツの消す申請を承認しました" : "SK認定コンテンツの申請を公開しました", body: `${what}の申請を承認しました。`, createdAt: serverTimestamp() });
      await b.commit();
    }
    await logAction("content.publish", d.ref, `${d.kind}${d.deleted ? "（消す）" : ""}`);
    toast("反映しました");
  } catch (err) { root.prepend(errorNote(err)); }
  load();
}

async function sendBack(id, d) {
  const reason = await promptDialog({ title: `「${d.title || d.ref}」を差し戻します`, label: "本人に伝える理由（空でもよい）", placeholder: "例: 日本語の訳を直してください", ok: "差し戻す", maxLength: 300 });
  if (reason === null) return;
  try {
    if (ADMIN_DATA_API_ENABLED) {
      await adminApi.deleteSkDraft(id);
      if (d.author) await adminApi.createNotice(d.author, { kind: "info", title: "SK認定コンテンツの申請について", body: `「${d.title || d.ref}」の申請は、公開されませんでした。${reason ? `理由: ${reason}` : ""}直して、もう一度申請できます。` });
    } else {
      const b = writeBatch(db);
      b.delete(doc(db, "studySkDrafts", id));
      if (d.author) b.set(doc(collection(db, "accounts", d.author, "notices")), { kind: "info", title: "SK認定コンテンツの申請について", body: `「${d.title || d.ref}」の申請は、公開されませんでした。${reason ? `理由: ${reason}` : ""}直して、もう一度申請できます。`, createdAt: serverTimestamp() });
      await b.commit();
    }
    await logAction("content.reject", d.ref, reason);
    toast("差し戻しました");
  } catch (err) { root.prepend(errorNote(err)); }
  load();
}

async function loadDrafts() {
  let docs;
  try {
    // OFF: Firestore の studySkDrafts、ON: GET /study/sk-drafts（新しい順・Phase 5-D-2）
    docs = ADMIN_DATA_API_ENABLED
      ? (await adminApi.listSkDrafts()).map((x) => ({ ...x }))
      : (await getDocs(collection(db, "studySkDrafts"))).docs.map((x) => ({ id: x.id, ...x.data() }));
  } catch (err) { draftBox.replaceChildren(errorNote(err)); return; }
  docs.sort((a, b) => (toMillis(b.updatedAt) || 0) - (toMillis(a.updatedAt) || 0));
  const list = el("ul", "ad-list");
  if (!docs.length) list.append(empty("確認待ちの申請はありません。", "task_alt"));
  for (const d of docs) {
    const sub = el("span", "ad-li__sub");
    sub.append(document.createTextNode(`${summary(d)} ・ ${d.authorName || "（名前なし）"} ・ ${fmtDateTime(d.updatedAt)} ・ ID ${d.ref}`));
    if (!d.deleted && d.json) {
      const det = el("details");
      det.append(el("summary", null, "中身を見る"));
      const pre = el("pre", "ad-mono");
      pre.style.cssText = "max-height:320px;overflow:auto;white-space:pre-wrap;font-size:12px;";
      try { pre.textContent = JSON.stringify(JSON.parse(d.json), null, 1).slice(0, 40000); } catch (e) { pre.textContent = d.json.slice(0, 40000); }
      det.append(pre);
      sub.append(document.createElement("br"), det);
    }
    const ok = button(d.deleted ? "消す" : "公開", { iconName: d.deleted ? "delete" : "check", small: true });
    ok.addEventListener("click", () => busy(ok, () => publish(d.id, d)));
    const ng = button("差し戻す", { kind: "text-btn", iconName: "undo", small: true });
    ng.addEventListener("click", () => busy(ng, () => sendBack(d.id, d)));
    list.append(listItem({ iconName: d.kind === "course" ? "school" : "style", title: d.title || d.ref, sub, end: [ok, ng] }));
  }
  draftBox.replaceChildren(card("pending_actions", `申請（確認待ち ${docs.length}）`,
    note("編集者が出した、公開の申請です。中身を確かめて、「公開」すると SK Study に出ます。"), list));
}

async function load() {
  loadDrafts();
  listBox.replaceChildren(note("読み込み中…"));
  let rows;
  try {
    rows = ADMIN_DATA_API_ENABLED
      ? (await adminApi.listContentEditors()).map((e) => ({ id: e.uid, e }))
      : (await getDocs(collection(db, "studyContentEditors"))).docs.map((d) => ({ id: d.id, e: d.data() }));
  } catch (err) { listBox.replaceChildren(errorNote(err)); return; }
  const list = el("ul", "ad-list");
  if (!rows.length) list.append(empty("まだ編集者はいません。", "edit_note"));
  for (const d of rows) {
    const e = d.e;
    const rm = button("外す", { kind: "text-btn", iconName: "person_remove", small: true });
    rm.addEventListener("click", () => busy(rm, () => revoke(d.id, e)));
    list.append(listItem({ iconName: "edit_note", title: e.name || "（名前なし）", sub: `${fmtDateTime(e.grantedAt)} に付与 ・ UID ${d.id}`, end: [rm] }));
  }
  listBox.replaceChildren(card("groups", `編集者（${rows.length}）`, list));
}

startAdmin({
  page: "editors",
  onReady: ({ user }) => { currentUid = user.uid; load(); }
});
