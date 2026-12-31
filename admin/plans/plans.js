// プランの付与（/plans/）。SK+・For Teachersを、アカウントに手動で付けたり外したりする
//   hub_entitlements/{UID} = { plans: { plus?, teacher? }, flags: [...], updatedAt }（形と判定は assets/hub/plan-core.js）
//   権限は y-filter リポジトリの systems/firestore.rules（本人は読むだけ。書けるのは開発者だけ）
//   config/billing = { publicOpen, updatedAt, updatedBy } … Stripe 決済の一般公開のスイッチ（決済は _workers/billing/）
//   ?uid=… で開くと、そのアカウントをすぐに出す
import {
  Timestamp, arrayRemove, arrayUnion, collection, deleteField, doc, getDoc, getDocs, limit, query, serverTimestamp, setDoc, updateDoc
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { REGIONS } from "/assets/hub/account.js";
import { FLAGS, PLANS, SOURCES, summarize } from "/assets/hub/plan-core.js";
import {
  $, ADMIN_DATA_API_ENABLED, DAY_MS, adminApi, badge, busy, button, card, confirmDialog, db, el, empty, errorNote, explain, fmtDate, fmtDateTime, listItem, logAction, me, note, startAdmin, toast
} from "/shared/admin.js";

const root = $("[data-page]");
const STATUS = {
  none: ["Free", ""], active: ["使える", "ok"], ending: ["使える（解約の予約）", "warn"], grace: ["使える（猶予中）", "warn"], expired: ["期限切れ", "error"]
};

// ---------- UID を入れる ----------
const form = el("form", "ad-search");
const field = el("label", "m3-field");
const input = el("input", "m3-field__input ad-mono");
input.autocomplete = "off";
input.spellcheck = false;
input.placeholder = "UID（アカウントを探す画面でコピーできます）";
field.append(el("span", "m3-field__label", "UID"), input);
const go = button("開く", { iconName: "search", type: "submit" });
form.append(field, go);
const result = el("div", "ad-stack");
const listBox = el("div");

// ---------- 一般公開（Stripe 決済の開通） ----------
// config/billing = { publicOpen, updatedAt, updatedBy }。ドキュメントがなければ「公開していない」
//   公開前は、一般の人のアカウント画面に購入ボタンが出ず（「準備中」）、開発者だけがテスト決済できる
const publishBox = el("div", "ad-stack");
let billingState = { loaded: false, publicOpen: false, updatedAt: null, updatedBy: "" };

function renderBilling() {
  const box = el("div", "ad-stack");
  const row = el("div", "ad-row");
  row.append(el("strong", null, "Stripe 決済"), billingState.publicOpen ? badge("一般公開中", "ok") : badge("停止中（公開前）", "warn"));
  if (billingState.updatedAt) {
    row.append(el("span", "ad-hint", `最後に変えた日時 ${fmtDateTime(billingState.updatedAt)}${billingState.updatedBy && me() && billingState.updatedBy === me().uid ? "（自分）" : ""}`));
  }
  row.append(el("span", "ad-grow"), button(billingState.publicOpen ? "一般公開を止める" : "一般公開にする", {
    iconName: billingState.publicOpen ? "toggle_off" : "toggle_on",
    kind: billingState.publicOpen ? "m3-btn m3-btn--tonal" : "m3-btn",
    onClick: () => toggleBilling(!billingState.publicOpen)
  }));
  box.append(row);
  box.append(note(billingState.publicOpen
    ? "だれでも SK+・For Teachers を申し込めます（アカウント画面に購入ボタンが出ます）。止めると、すぐに購入ボタンは出なくなります。"
    : "購入ボタンは一般の人には出ません（アカウント画面は「まもなく公開予定です。」）。開発者だけは、テストモードのカードで申し込み・解約を試せます。", billingState.publicOpen ? "info" : "warn", billingState.publicOpen ? "lock_open" : "lock"));
  if (!billingState.loaded) box.prepend(el("p", "ad-hint", "読み込んでいます…"));
  publishBox.replaceChildren(box);
}

async function loadBilling() {
  try {
    // OFF: Firestore の config/billing、ON: GET /config/billing（404 は null。Phase 5-D-2）
    const d = ADMIN_DATA_API_ENABLED
      ? await adminApi.getBillingConfig()
      : await getDoc(doc(db, "config", "billing")).then((snap) => (snap.exists() ? snap.data() : null));
    billingState = {
      loaded: true,
      publicOpen: !!(d && d.publicOpen === true),
      updatedAt: d ? d.updatedAt : null,
      updatedBy: d ? d.updatedBy || "" : ""
    };
  } catch (err) {
    billingState = { loaded: true, publicOpen: false, updatedAt: null, updatedBy: "" };
    if (err && (err.code === "permission-denied" || err.dataError === "not-configured")) {
      publishBox.replaceChildren(errorNote(err));
      return;
    }
  }
  renderBilling();
}

async function toggleBilling(open) {
  const ok = await confirmDialog({
    title: open ? "Stripe 決済を一般公開しますか？" : "Stripe 決済の一般公開を止めますか？",
    text: open
      ? "アカウント画面に、SK+（月額 480円 / 年額 4,800円）と For Teachers の購入ボタンが出ます。Stripe が本番モードで、商品・価格・Webhook ができていることを確かめてから開いてください。"
      : "すぐに、一般の人のアカウント画面から購入ボタンが消えます（「まもなく公開予定です。」）。すでに契約している人の権利と支払いの管理は、そのまま使えます。",
    ok: open ? "一般公開にする" : "止める",
    danger: !open,
    icon: open ? "lock_open" : "lock"
  });
  if (!ok) return;
  try {
    if (ADMIN_DATA_API_ENABLED) await adminApi.putBillingConfig({ publicOpen: open }); // PUT /admin/config/billing
    else await setDoc(doc(db, "config", "billing"), { publicOpen: open, updatedAt: serverTimestamp(), updatedBy: me().uid });
    logAction("billing.public", open ? "open" : "close", open ? "Stripe 決済を一般公開した" : "Stripe 決済の一般公開を止めた");
    toast(open ? "一般公開にしました。すぐに購入ボタンが出ます" : "止めました。すぐに購入ボタンが消えます");
    loadBilling();
  } catch (err) { toast(explain(err)); }
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const uid = input.value.trim();
  if (!uid) return;
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(uid)) { toast("UID の形が違います"); return; }
  history.replaceState(null, "", `?uid=${encodeURIComponent(uid)}`);
  busy(go, () => show(uid));
});

// ---------- 1 人分 ----------
const PERIODS = [
  ["30", "30 日"], ["90", "90 日"], ["365", "1 年"], ["none", "期限なし"], ["date", "日付を決める"]
];

async function show(uid) {
  result.replaceChildren(el("p", "ad-hint", "読み込んでいます…"));
  let acct = null, ent = null;
  try {
    if (ADMIN_DATA_API_ENABLED) {
      // GET /accounts/:uid（404 は null）と GET /entitlements/:uid（無ければ null）
      const [a, e] = await Promise.all([adminApi.getAccountOrNull(uid), adminApi.getEntitlement(uid)]);
      acct = a;
      ent = e;
    } else {
      const [a, e] = await Promise.all([getDoc(doc(db, "accounts", uid)), getDoc(doc(db, "hub_entitlements", uid))]);
      acct = a.exists() ? a.data() : null;
      ent = e.exists() ? e.data() : null;
    }
  } catch (err) { result.replaceChildren(errorNote(err)); return; }
  const parts = [];

  // アカウント
  const info = el("div", "ad-stack");
  if (!acct) info.append(note("この UID のアカウントはありません。付けることはできますが、UID が合っているか確かめてください。", "warn"));
  else {
    const region = REGIONS[acct.region];
    info.append(el("p", null, `${(acct.profile && acct.profile.name) || "（表示名なし）"}・地域: ${region ? region.name : "未設定"}`));
  }
  parts.push(card("account_circle", uid, info));

  // いまの状態
  const now = Date.now();
  const sum = summarize(ent, now);
  const state = el("div", "ad-stack");
  Object.entries(PLANS).forEach(([key, p]) => {
    const s = sum.plans[key];
    const [label, kind] = STATUS[s.status];
    const row = el("div", "ad-row");
    row.append(el("strong", null, p.name), badge(label, kind));
    if (s.tier) row.append(badge(p.tiers[s.tier], "info"));
    if (s.status !== "none") {
      row.append(el("span", "ad-hint", `${SOURCES[s.source]}・${s.until == null ? "期限なし" : `${fmtDate(s.until)} まで`}${s.note ? `・${s.note}` : ""}`));
      row.append(el("span", "ad-grow"), button("外す", { kind: "text-btn", iconName: "remove_circle", onClick: () => revoke(uid, key, p.name) }));
    }
    state.append(row);
  });
  parts.push(card("workspace_premium", "いまのプラン", state));

  // 付ける
  parts.push(card("add_circle", "プランを付ける", grantForm(uid)));

  // 旗
  const flags = el("div", "ad-stack");
  Object.entries(FLAGS).forEach(([key, label]) => {
    const on = sum.flags.includes(key);
    const row = el("label", "ad-check");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = on;
    box.addEventListener("change", async () => {
      try {
        if (ADMIN_DATA_API_ENABLED) {
          // PATCH /admin/entitlements/:uid の flags は置き換え（Firestore の arrayUnion / arrayRemove を配列の計算で行う）
          const cur = ent && Array.isArray(ent.flags) ? ent.flags : [];
          const next = box.checked ? Array.from(new Set([...cur, key])) : cur.filter((f) => f !== key);
          await adminApi.patchEntitlement(uid, { flags: next });
          if (ent) ent.flags = next;
        } else {
          await setDoc(doc(db, "hub_entitlements", uid), { flags: box.checked ? arrayUnion(key) : arrayRemove(key), updatedAt: serverTimestamp() }, { merge: true });
        }
        logAction("plan.flag", uid, `${key}: ${box.checked ? "付けた" : "外した"}`);
        toast(box.checked ? "招待しました" : "外しました");
        loadList();
      } catch (err) { box.checked = !box.checked; toast(explain(err)); }
    });
    row.append(box, document.createTextNode(` ${label}`));
    flags.append(row);
  });
  flags.append(el("p", "ad-hint", "MCP は、SK+ ・日本か韓国の地域・この招待の 3 つがそろったアカウントだけが使えます（assets/hub/plan-core.js の FEATURES）。"));
  parts.push(card("mail_lock", "招待の旗", flags));

  result.replaceChildren(...parts);
}

function grantForm(uid) {
  const f = el("form", "ad-form");
  const planSel = document.createElement("select");
  planSel.className = "m3-field__input";
  Object.entries(PLANS).forEach(([k, p]) => planSel.append(new Option(p.name, k)));
  const tierSel = document.createElement("select");
  tierSel.className = "m3-field__input";
  const tierField = el("label", "m3-field");
  tierField.append(el("span", "m3-field__label", "段階"), tierSel);
  const syncTier = () => {
    const tiers = PLANS[planSel.value].tiers;
    tierSel.replaceChildren(...Object.entries(tiers || {}).map(([k, n]) => new Option(n, k)));
    tierField.hidden = !tiers;
  };
  planSel.addEventListener("change", syncTier);
  syncTier();
  const periodSel = document.createElement("select");
  periodSel.className = "m3-field__input";
  PERIODS.forEach(([k, label]) => periodSel.append(new Option(label, k)));
  const date = document.createElement("input");
  date.type = "date";
  date.className = "m3-field__input";
  date.hidden = true;
  periodSel.addEventListener("change", () => { date.hidden = periodSel.value !== "date"; });
  const noteIn = document.createElement("input");
  noteIn.className = "m3-field__input";
  noteIn.placeholder = "メモ（相手・理由など。任意）";
  noteIn.maxLength = 100;
  const lab = (t, c) => { const l = el("label", "m3-field"); l.append(el("span", "m3-field__label", t), c); return l; };
  const sub = button("付ける", { iconName: "check", type: "submit" });
  const row = el("div", "ad-row ad-row--end");
  row.append(sub);
  f.append(lab("プラン", planSel), tierField, lab("期間（いまから）", periodSel), date, lab("メモ", noteIn), row,
    el("p", "ad-hint", "すでにそのプランがあるときは、期間とメモを置きかえます。期限が来ると、自動で使えなくなります（手動の付与は、猶予なし）。"));
  f.addEventListener("submit", (e) => {
    e.preventDefault();
    busy(sub, async () => {
      let until = null;
      if (periodSel.value === "date") {
        if (!date.value) { toast("日付を選んでください"); return; }
        until = new Date(`${date.value}T23:59:59+09:00`).getTime();
        if (until <= Date.now()) { toast("今日より後の日付にしてください"); return; }
      } else if (periodSel.value !== "none") until = Date.now() + Number(periodSel.value) * DAY_MS;
      const plan = planSel.value;
      if (!(await confirmDialog({ title: `${PLANS[plan].name} を付けますか？`, text: `${uid}・${until ? `${fmtDate(until)} まで` : "期限なし"}`, ok: "付ける", icon: "workspace_premium" }))) return;
      try {
        const entry = { ...(PLANS[plan].tiers ? { tier: tierSel.value } : {}), until: until == null ? null : until, source: "manual", canceled: false, note: noteIn.value.trim(), grantedAt: Date.now(), grantedBy: me().uid };
        if (ADMIN_DATA_API_ENABLED) {
          // PATCH /admin/entitlements/:uid（そのプランだけ足す。ほかのプランは残る）
          await adminApi.patchEntitlement(uid, { plans: { [plan]: entry } });
        } else {
          await setDoc(doc(db, "hub_entitlements", uid), {
            plans: { [plan]: { ...entry, until: until == null ? null : Timestamp.fromMillis(until), grantedAt: serverTimestamp() } },
            updatedAt: serverTimestamp()
          }, { merge: true });
        }
        logAction("plan.grant", uid, `${plan}・${until ? fmtDate(until) : "期限なし"}`);
        toast("付けました");
        show(uid);
        loadList();
      } catch (err) { toast(explain(err)); }
    });
  });
  return f;
}

async function revoke(uid, plan, name) {
  if (!(await confirmDialog({ title: `${name} を外しますか？`, text: `${uid}。外すと、すぐにそのプランの機能が使えなくなります。`, ok: "外す", icon: "remove_circle" }))) return;
  try {
    if (ADMIN_DATA_API_ENABLED) await adminApi.patchEntitlement(uid, { plans: { [plan]: null } }); // そのプランだけ外す
    else await updateDoc(doc(db, "hub_entitlements", uid), { [`plans.${plan}`]: deleteField(), updatedAt: serverTimestamp() });
    logAction("plan.revoke", uid, plan);
    toast("外しました");
    show(uid);
    loadList();
  } catch (err) { toast(explain(err)); }
}

// ---------- プランのあるアカウント ----------
async function loadList() {
  try {
    // OFF: Firestore の hub_entitlements、ON: GET /admin/entitlements?limit=500（Phase 5-D-2）
    const all = ADMIN_DATA_API_ENABLED
      ? await adminApi.listEntitlements(500)
      : (await getDocs(query500())).docs.map((d) => ({ ...d.data(), uid: d.id }));
    const rows = all.map((x) => ({ id: x.uid, sum: summarize(x), x }))
      .filter((r) => Object.values(r.sum.plans).some((p) => p.status !== "none") || r.sum.flags.length);
    if (!rows.length) { listBox.replaceChildren(empty("プランや招待の旗が付いているアカウントはありません。", "workspace_premium")); return; }
    const ul = el("ul", "ad-list");
    rows.forEach((r) => {
      const parts = Object.entries(PLANS).filter(([k]) => r.sum.plans[k].status !== "none")
        .map(([k, p]) => `${p.name}${r.sum.plans[k].tier ? ` ${p.tiers[r.sum.plans[k].tier]}` : ""}（${STATUS[r.sum.plans[k].status][0]}${r.sum.plans[k].until ? `・${fmtDate(r.sum.plans[k].until)}まで` : ""}）`);
      r.sum.flags.forEach((f) => parts.push(FLAGS[f]));
      const li = listItem({ iconName: "workspace_premium", title: r.id, sub: parts.join("・"), href: `?uid=${encodeURIComponent(r.id)}` });
      li.querySelector(".ad-li__title").classList.add("ad-mono");
      li.addEventListener("click", (e) => { e.preventDefault(); input.value = r.id; form.requestSubmit(); window.scrollTo({ top: 0, behavior: "smooth" }); });
      ul.append(li);
    });
    listBox.replaceChildren(ul);
  } catch (err) { listBox.replaceChildren(errorNote(err)); }
}
const query500 = () => query(collection(db, "hub_entitlements"), limit(500));

root.append(note("プランの付与は操作の記録に残ります。ここで手動で付けたものは、決済とは別に残ります。", "info", "info"),
  card("toggle_on", "一般公開（Stripe 決済の開通）", publishBox), form, result, card("list", "プランのあるアカウント", listBox));

startAdmin({
  page: "plans",
  onReady: () => {
    loadBilling();
    loadList();
    const uid = new URLSearchParams(location.search).get("uid");
    if (uid) { input.value = uid; form.requestSubmit(); }
  }
});
