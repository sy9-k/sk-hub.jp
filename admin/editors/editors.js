// SK認定コンテンツの編集者（/editors/）。開発者だけ
//   SK Study の「SK認定コンテンツ」（単語帳・講座・レッスン）を作る・直す・消せる人。studyContentEditors/{UID} がある人
//   UID（アカウントを探す画面でコピーできる）を入れて付ける・外す。付ける・外すは、本人のアカウントの「お知らせ」でも知らせる
//   データの形と権限は y-filter リポジトリの systems/firestore.rules（このリポジトリの _study-content-rules.md に追加分）
import {
  collection, deleteDoc, doc, getDoc, getDocs, serverTimestamp, setDoc, writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  $, busy, button, card, confirmDialog, db, el, empty, errorNote, fmtDateTime, listItem, logAction, note, startAdmin, toast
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

const listBox = el("div");
root.replaceChildren(
  card("edit_note", "権限を付ける",
    note("SK Study にログインして使うアカウントの UID を入れます。付けると、その人は SK認定コンテンツの単語帳・講座・レッスンを作ったり直したり、消したりできます（ほかの人の学習の記録は見られません）。"),
    form),
  listBox);

async function grant(uid) {
  let acct;
  try {
    const s = await getDoc(doc(db, "accounts", uid));
    acct = s.exists() ? s.data() : null;
  } catch (err) { root.prepend(errorNote(err)); return; }
  if (!acct) { toast("この UID のアカウントはありません。UID が合っているか確かめてください"); return; }
  const name = String((acct.profile && acct.profile.name) || "").trim().slice(0, 40) || "（名前なし）";
  const ok = await confirmDialog({ title: `${name} さんに編集者の権限を付けますか？`, text: "SK認定コンテンツを、作る・直す・消すことができるようになります。", ok: "付ける" });
  if (!ok) return;
  try {
    const b = writeBatch(db);
    b.set(doc(db, "studyContentEditors", uid), { name, grantedAt: serverTimestamp(), grantedBy: currentUid });
    b.set(doc(collection(db, "accounts", uid, "notices")), {
      kind: "info", title: "SK認定コンテンツの編集者になりました",
      body: "SK Study（https://sk-hub.jp/study/）の「SK認定コンテンツ」で、単語帳や講座を作ったり直したりできるようになりました。", createdAt: serverTimestamp()
    });
    await b.commit();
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
    await deleteDoc(doc(db, "studyContentEditors", uid));
    await logAction("editor.revoke", uid, e.name);
    toast("外しました");
  } catch (err) { root.prepend(errorNote(err)); }
  load();
}

async function load() {
  listBox.replaceChildren(note("読み込み中…"));
  let snap;
  try { snap = await getDocs(collection(db, "studyContentEditors")); } catch (err) { listBox.replaceChildren(errorNote(err)); return; }
  const list = el("ul", "ad-list");
  if (snap.empty) list.append(empty("まだ編集者はいません。", "edit_note"));
  for (const d of snap.docs) {
    const e = d.data();
    const rm = button("外す", { kind: "text-btn", iconName: "person_remove", small: true });
    rm.addEventListener("click", () => busy(rm, () => revoke(d.id, e)));
    list.append(listItem({ iconName: "edit_note", title: e.name || "（名前なし）", sub: `${fmtDateTime(e.grantedAt)} に付与 ・ UID ${d.id}`, end: [rm] }));
  }
  listBox.replaceChildren(card("groups", `編集者（${snap.size}）`, list));
}

startAdmin({
  page: "editors",
  onReady: ({ user }) => { currentUid = user.uid; load(); }
});
