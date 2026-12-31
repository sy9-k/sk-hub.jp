// メンテナンスの告知（/maintenance/）。config/maintenance を変えると、sk-hub.jp の各ページに出る（/assets/maintenance.js）
//   帯を出す（close: false）か、ページを閉じて「ただいまメンテナンス中です」の画面にする（close: true）か
//   { items: [ { id, active, close, level: info|warning|maintenance, message, services: [], startsAt, endsAt } ], updatedAt, updatedBy（管理者の UID）,
//     ＋ 古い読み手のために、先頭の 1 件と同じ active・close・level・message・services・startsAt・endsAt }
//   告知は何件でも（最大 MAX_ITEMS）。帯は、いま出せるものを全部重ねて出す。ページを閉じるのは、そのページに当てはまる最初の 1 件。
//   出し始める日時を先にしておけば、あらかじめ予約できる（複数の予約もできる）
//   ページ側は 5 分だけ覚えておくので、変えてから出る・消えるまで最大 5 分かかる
import {
  Timestamp, doc, getDoc, serverTimestamp, setDoc
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  $, ADMIN_DATA_API_ENABLED, NEW_ORIGIN, adminApi, badge, busy, button, card, confirmDialog, db, el, errorNote, explain, fmtDateTime, logAction, me, note, startAdmin, toMillis, toast
} from "/shared/admin.js";

const MESSAGE_MAX = 500;
const MAX_ITEMS = 10;
const LEVELS = [["maintenance", "メンテナンス", "construction"], ["warning", "障害", "warning"], ["info", "お知らせ", "info"]];
const SERVICES = [["y-filter", "Y-FILTER."], ["malu", "MALU"], ["nagi", "Nagi"], ["toolbox", "SK's Toolbox"], ["account", "アカウント"], ["lab", "SK's Lab"], ["view", "SK Share"]];
const TEMPLATES = [
  ["メンテナンスの予定", "maintenance", "○月○日 ○:○○〜○:○○ にメンテナンスを行います。この間、ログインと同期が使えません。"],
  ["障害が起きている", "warning", "現在、一部の機能が使えなくなっています。原因を調べています。ご迷惑をおかけしてすみません。"],
  ["障害が直った", "info", "○時ごろから起きていた障害は直りました。ご迷惑をおかけしました。"]
];

const root = $("[data-page]");
const state = { active: false, close: false, level: "maintenance", message: "", services: [], startsAt: null, endsAt: null };
let items = [];      // 保存されている告知（Firestore の items と同じ形。日時はミリ秒）
let editing = null;  // 編集中の告知の id（新しく作るときは "new"、なければ null）
let docMeta = null;  // 最後に読んだドキュメント（最後に変えた日時などの表示用）
const MODES = [[false, "帯を出す", "view_day", "ページのいちばん上に帯を出します。ページはふつうに使えます。"], [true, "ページを閉じる", "block", "ページ全体を「ただいまメンテナンス中です」の画面にして、使えなくします。終わると自動で開き直します。稼働状況・規約のページは閉じません。"]];

const current = el("div", "ad-stack");
const form = el("form", "ad-form");
const activeRow = el("label", "ad-switch-row");
const active = el("input", "tbs-switch");
active.type = "checkbox";
activeRow.append(el("span", null, "告知を出す"), active);
const modeTabs = el("div", "ad-tabs");
const modeHint = el("p", "ad-hint");
MODES.forEach(([v, label, ic]) => {
  const b = el("button", "tbs-chip m3-state");
  b.type = "button";
  b.dataset.mode = String(v);
  const i = el("span", "msr", ic);
  i.setAttribute("aria-hidden", "true");
  b.append(i, document.createTextNode(label));
  b.addEventListener("click", () => { state.close = v; sync(); });
  modeTabs.append(b);
});
const levelTabs = el("div", "ad-tabs");
LEVELS.forEach(([v, label, ic]) => {
  const b = el("button", "tbs-chip m3-state");
  b.type = "button";
  b.dataset.level = v;
  const i = el("span", "msr", ic);
  i.setAttribute("aria-hidden", "true");
  b.append(i, document.createTextNode(label));
  b.addEventListener("click", () => { state.level = v; sync(); });
  levelTabs.append(b);
});
const msgField = el("label", "m3-field");
const msg = el("textarea");
msg.rows = 3;
msg.maxLength = MESSAGE_MAX;
msgField.append(el("span", "m3-field__label", `お知らせの文（${MESSAGE_MAX} 文字まで）`), msg);
const templates = el("div", "ad-row");
templates.append(el("span", "ad-hint", "ひな形:"));
TEMPLATES.forEach(([label, level, text]) => templates.append(button(label, { kind: "text-btn", onClick: () => { state.level = level; msg.value = text; sync(); msg.focus(); } })));
const svcBox = el("div", "ad-tabs");
SERVICES.forEach(([v, label]) => {
  const b = el("button", "tbs-chip m3-state", label);
  b.type = "button";
  b.dataset.service = v;
  b.addEventListener("click", () => {
    state.services = state.services.includes(v) ? state.services.filter((s) => s !== v) : [...state.services, v];
    sync();
  });
  svcBox.append(b);
});
const svcHint = el("p", "ad-hint");
const times = el("div", "ad-fields");
const timeField = (label) => {
  const f = el("label", "m3-field");
  const i = el("input", "m3-field__input");
  i.type = "datetime-local";
  f.append(el("span", "m3-field__label", label), i);
  times.append(f);
  return i;
};
const startsAt = timeField("出し始める日時（空ならすぐ）");
const endsAt = timeField("消す日時（空なら消すまで）");
const preview = el("div");
const save = button("この告知を保存する", { iconName: "save", type: "submit" });
const cancel = button("やめる", { kind: "text-btn", onClick: () => { editing = null; showForm(); } });
const saveRow = el("div", "ad-row ad-row--end");
saveRow.append(cancel, save);
const formTitle = el("p", "ad-hint");
const skipHint = el("p", "ad-hint", "閉じているあいだに自分でページを確かめるときは、URL の最後に ?maintenance=skip を付けて開きます（そのタブだけ、閉じずに帯になります）。");
form.append(formTitle, activeRow, modeTabs, modeHint, levelTabs, msgField, templates, el("p", "ad-hint", "出すページ（選ばなければすべてのページ）"), svcBox, svcHint, times, el("p", "ad-hint", "プレビュー"), preview, skipHint, saveRow);

const toLocal = (ms) => {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const fromLocal = (v) => (v ? new Date(v).getTime() : null);

function sync() {
  levelTabs.querySelectorAll("[data-level]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.level === state.level)));
  svcBox.querySelectorAll("[data-service]").forEach((b) => b.setAttribute("aria-pressed", String(state.services.includes(b.dataset.service))));
  modeTabs.querySelectorAll("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === String(state.close))));
  modeHint.textContent = MODES.find((x) => x[0] === state.close)[3];
  skipHint.hidden = !state.close;
  const names = state.services.map((s) => SERVICES.find((x) => x[0] === s)[1]).join("・");
  svcHint.textContent = state.close
    ? (state.services.length ? `閉じるページ: ${names}（ほかのページには帯を出します）` : "すべてのページを閉じます（稼働状況・規約は閉じません）。")
    : (state.services.length ? `出すページ: ${names}（とホーム・稼働状況・サポート）` : "すべてのページに出します。");
  renderPreview();
}
function renderPreview() {
  const M = window.SKMaintenance;
  if (!M) { preview.replaceChildren(el("p", "ad-hint", "プレビューを読み込めませんでした")); return; }
  const data = { level: state.level, message: msg.value.trim() || (state.close ? "" : "（お知らせの文）"), startsAt: fromLocal(startsAt.value), endsAt: fromLocal(endsAt.value) };
  preview.className = state.close ? "ad-closed-preview" : "ad-banner-preview";
  preview.replaceChildren(state.close ? M.renderClosed(data) : M.render(data, true));
  preview.querySelectorAll("button, a").forEach((b) => { b.tabIndex = -1; b.addEventListener("click", (e) => e.preventDefault()); });
}
msg.addEventListener("input", renderPreview);
startsAt.addEventListener("input", renderPreview);
endsAt.addEventListener("input", renderPreview);

const itemMs = (v) => (v == null ? null : typeof v === "number" ? v : toMillis(v));
const kindOf = (it) => (it.close ? "ページを閉じる" : "帯を出す");
const levelOf = (it) => (LEVELS.find((x) => x[0] === it.level) || LEVELS[0])[1];
const isLive = (it, now) => it.active && !!(it.message || it.close) && (!itemMs(it.startsAt) || itemMs(it.startsAt) <= now) && (!itemMs(it.endsAt) || itemMs(it.endsAt) > now);

function itemRow(it, now) {
  const row = el("div", "ad-row");
  const start = itemMs(it.startsAt);
  const end = itemMs(it.endsAt);
  const live = isLive(it, now);
  const scheduled = it.active && !live && start && start > now;
  row.append(live ? badge(it.close ? "ページを閉じています" : "帯を出しています", it.close ? "error" : "warn")
    : scheduled ? badge(`${fmtDateTime(start)} から${it.close ? "閉じます" : "出します"}`, "info")
    : badge(it.active ? "期間が終わりました" : "出していません", "ok"));
  row.append(el("span", "ad-msg ad-grow", `${levelOf(it)}・${kindOf(it)}${it.message ? `「${it.message.slice(0, 40)}${it.message.length > 40 ? "…" : ""}」` : ""}${end ? `（〜 ${fmtDateTime(end)}）` : ""}`));
  row.append(
    button("編集", { kind: "text-btn", onClick: () => { editing = it.id; loadItem(it); showForm(); } }),
    button("消す", { kind: "text-btn", onClick: () => removeItem(it) })
  );
  return row;
}

function renderCurrent() {
  const now = Date.now();
  const box = [];
  if (!items.length) {
    box.push(el("div", "ad-row", ""));
    box[0].append(badge(docMeta ? "出している告知はありません" : "まだ一度も出していません"));
  } else {
    items.forEach((it) => box.push(itemRow(it, now)));
  }
  const foot = el("div", "ad-row");
  if (docMeta && docMeta.updatedAt) foot.append(el("span", "ad-hint", `最後に変えた日時 ${fmtDateTime(docMeta.updatedAt)}${docMeta.updatedBy && me() && docMeta.updatedBy === me().uid ? "（自分）" : ""}`));
  const open = el("a", "text-btn m3-state", "sk-hub.jp で見る");
  open.href = `${NEW_ORIGIN}/`;
  open.target = "_blank";
  open.rel = "noopener";
  const add = button("告知を足す", { iconName: "add", kind: "text-btn", onClick: () => { editing = "new"; loadItem(null); showForm(); } });
  add.disabled = items.length >= MAX_ITEMS;
  foot.append(el("span", "ad-grow"), add, open);
  box.push(foot);
  current.replaceChildren(...box);
}

// フォームに 1 件ぶんを入れる（null なら新しい告知の初期値）
function loadItem(it) {
  state.active = it ? !!it.active : true;
  state.close = it ? !!it.close : false;
  state.level = (it && it.level) || "maintenance";
  state.services = it && Array.isArray(it.services) ? [...it.services] : [];
  msg.value = it ? it.message || "" : "";
  startsAt.value = it ? toLocal(itemMs(it.startsAt)) : "";
  endsAt.value = it ? toLocal(itemMs(it.endsAt)) : "";
  active.checked = state.active;
}
function showForm() {
  formCard.style.display = editing == null ? "none" : "";
  formTitle.textContent = editing === "new" ? "新しい告知" : "告知を編集";
  sync();
  if (editing != null) formCard.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

// いまの items をドキュメントに書く。古い読み手のために、先頭の 1 件（いま出ているものを優先）を同じ名前のフィールドにも写す
async function writeAll(next, logLabel) {
  const now = Date.now();
  const lead = next.find((x) => isLive(x, now)) || next.find((x) => x.active) || next[0] || null;
  if (ADMIN_DATA_API_ENABLED) {
    // Phase 5-D-2: PUT /admin/config/maintenance（KV config/maintenance を書く。updatedAt・updatedBy はサーバが入れる）
    //   日時はミリ秒の数値（null は「なし」）。古い読み手用の先頭 1 件の写しもサーバがこの形のまま保存する
    await adminApi.putMaintenanceConfig({
      items: next.map((x) => ({ id: x.id, active: !!x.active, close: !!x.close, level: x.level, message: x.message, services: x.services, startsAt: itemMs(x.startsAt), endsAt: itemMs(x.endsAt) })),
      active: lead ? !!lead.active : false,
      close: lead ? !!lead.close : false,
      level: lead ? lead.level : "maintenance",
      message: lead ? lead.message : "",
      services: lead ? lead.services : [],
      startsAt: lead ? itemMs(lead.startsAt) : null,
      endsAt: lead ? itemMs(lead.endsAt) : null
    });
    logAction("maintenance.save", lead ? lead.level : "maintenance", logLabel);
    return;
  }
  const ts = (v) => (v ? Timestamp.fromMillis(v) : null);
  const data = {
    items: next.map((x) => ({ id: x.id, active: !!x.active, close: !!x.close, level: x.level, message: x.message, services: x.services, startsAt: ts(itemMs(x.startsAt)), endsAt: ts(itemMs(x.endsAt)) })),
    active: lead ? !!lead.active : false,
    close: lead ? !!lead.close : false,
    level: lead ? lead.level : "maintenance",
    message: lead ? lead.message : "",
    services: lead ? lead.services : [],
    startsAt: lead ? ts(itemMs(lead.startsAt)) : null,
    endsAt: lead ? ts(itemMs(lead.endsAt)) : null,
    updatedAt: serverTimestamp(),
    updatedBy: me().uid
  };
  await setDoc(doc(db, "config", "maintenance"), data);
  logAction("maintenance.save", lead ? lead.level : "maintenance", logLabel);
}

async function removeItem(it) {
  const ok = await confirmDialog({ title: "この告知を消しますか？", text: it.message ? `「${it.message.slice(0, 60)}」` : "ページを閉じる告知です。", ok: "消す", danger: true, icon: "delete" });
  if (!ok) return;
  try {
    await writeAll(items.filter((x) => x.id !== it.id), `消した「${(it.message || "").slice(0, 60)}」`);
    toast("消しました。5 分ほどで各ページから消えます");
    if (editing === it.id) editing = null;
    load();
  } catch (err) {
    toast(explain(err));
  }
}

async function load() {
  try {
    // OFF: Firestore の config/maintenance、ON: GET /config/maintenance（公開。無ければ null。Phase 5-D-2）
    const m = ADMIN_DATA_API_ENABLED
      ? await adminApi.getMaintenanceConfig()
      : await getDoc(doc(db, "config", "maintenance")).then((snap) => (snap.exists() ? snap.data() : null));
    docMeta = m;
    if (m && Array.isArray(m.items)) items = m.items.map((x, i) => ({ ...x, id: x.id || String(i) }));
    else if (m && (m.message || m.active)) items = [{ ...m, id: "0" }]; // 古い形（1 件だけ）
    else items = [];
    renderCurrent();
  } catch (err) {
    current.replaceChildren(err.code === "permission-denied" || err.dataError === "not-configured" ? note("まだ一度も出していないか、Firestore のルールが反映されていません。") : errorNote(err));
  }
  if (editing == null) formCard.style.display = "none";
  else showForm();
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  busy(save, async () => {
    const message = msg.value.trim();
    const start = fromLocal(startsAt.value);
    const end = fromLocal(endsAt.value);
    if (active.checked && !state.close && !message) { toast("お知らせの文を入れてください"); msg.focus(); return; }
    if (start && end && end <= start) { toast("消す日時は、出し始める日時より後にしてください"); endsAt.focus(); return; }
    if (active.checked && state.close) {
      const where = state.services.length ? state.services.map((x) => SERVICES.find((y) => y[0] === x)[1]).join("・") : "sk-hub.jp のすべて";
      const ok = await confirmDialog({
        title: "ページを閉じますか？",
        text: `${where}のページが${start && start > Date.now() ? ` ${fmtDateTime(start)} から` : ""}使えなくなります（稼働状況・規約は閉じません）。5 分ほどで閉じます。`,
        ok: "閉じる", danger: true, icon: "block"
      });
      if (!ok) return;
    }
    const item = {
      id: editing === "new" ? Math.random().toString(36).slice(2, 10) : editing,
      active: active.checked,
      close: state.close,
      level: state.level,
      message: message.slice(0, MESSAGE_MAX),
      services: state.services,
      startsAt: start,
      endsAt: end
    };
    const next = editing === "new" ? [...items, item] : items.map((x) => (x.id === item.id ? item : x));
    try {
      await writeAll(next, `${!item.active ? "出さない" : item.close ? "ページを閉じる" : "帯を出す"}「${message.slice(0, 60)}」`);
      toast(!item.active ? "保存しました。5 分ほどで元に戻ります" : item.close ? "保存しました。5 分ほどでページが閉じます" : start && start > Date.now() ? "予約しました。出し始める日時になると出ます" : "保存しました。5 分ほどで各ページに出ます");
      editing = null;
      load();
    } catch (err) {
      toast(explain(err));
    }
  });
});

const formCard = card("edit", "告知を変える", form);
formCard.style.display = "none";
root.append(card("campaign", "いまの告知と予約", current), formCard);

startAdmin({ page: "maintenance", onReady: load });
