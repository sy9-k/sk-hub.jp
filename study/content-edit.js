// SK認定コンテンツの「講座」の編集（編集者だけ。#/course-edit/<講座の ID|new>）
//   講座は 1 つの JSON（course.js の冒頭にある形）。レッスンのブロックも、単語セット（sets）も、この中に入っている
//   画面は JSON を直接直す形（見出し・レッスン・単語を 1 か所で見渡せる）。保存の前に、形と、単語セットのつながりを確かめる
//   「申請する」で SK に申請（cloud.submitSkContent）。SK が管理画面で承認すると公開され、courses/*.json に同じ ID があれば上書きする
import { tx } from "./i18n.js";

const BLOCKS = ["text", "tiles", "tip", "table", "phrases"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

const TEMPLATE = (id) => ({
  id,
  series: "",
  seriesId: "",
  lang: "en",
  title: "新しい講座",
  level: "入門",
  description: "この講座の説明",
  pass: { test: 0.8 },
  units: [{
    id: "u1", title: "ユニット 1", minutes: 10, setId: `${id}-u1`,
    lesson: { blocks: [{ type: "text", title: "見出し", body: "ここに説明を書きます。" }] }
  }],
  sets: [{
    id: `${id}-u1`, lang: "en", title: "ユニット 1 の単語", description: "",
    words: [{ w: "hello", m: "こんにちは", ex: "Hello, everyone.", exm: "みなさん、こんにちは。" }]
  }]
});

// 問題があれば、その説明（日本語）を配列で返す
export function validateCourse(c) {
  const errs = [];
  if (!c || typeof c !== "object" || Array.isArray(c)) return [tx("講座は { } で囲まれた形にしてください")];
  const str = (v, min = 1) => typeof v === "string" && v.trim().length >= min;
  if (!ID_RE.test(c.id || "")) errs.push(tx("id は、英数字と - _ だけで 40 文字までにしてください"));
  if (!str(c.title)) errs.push(tx("title（講座の名前）を入れてください"));
  if (!["en", "ko", "zh", "custom"].includes(c.lang)) errs.push(tx("lang は en / ko / zh / custom のどれかにしてください"));
  if (c.lang === "custom" && !str(c.langName)) errs.push(tx("lang が custom のときは、langName（言語の名前）も入れてください"));
  if (c.pass != null && !(typeof c.pass.test === "number" && c.pass.test > 0 && c.pass.test <= 1)) errs.push(tx("pass.test は 0 より大きく 1 以下の数にしてください（例: 0.8）"));
  if (!Array.isArray(c.units) || !c.units.length) { errs.push(tx("units（ユニット）を 1 つ以上入れてください")); return errs; }
  const sets = Array.isArray(c.sets) ? c.sets : [];
  const setIds = new Set();
  sets.forEach((s, i) => {
    const n = i + 1;
    if (!ID_RE.test(s.id || "")) errs.push(tx("sets の {n} 番目: id が正しくありません", { n }));
    else if (setIds.has(s.id)) errs.push(tx("sets の id「{id}」が 2 回あります", { id: s.id }));
    setIds.add(s.id);
    if (!Array.isArray(s.words) || !s.words.length) errs.push(tx("sets の {n} 番目: words（単語）を 1 つ以上入れてください", { n }));
    else if (s.words.some((w) => !str(w && w.w) || !str(w && w.m))) errs.push(tx("sets の {n} 番目: すべての単語に w（単語）と m（意味）が必要です", { n }));
  });
  const unitIds = new Set();
  c.units.forEach((u, i) => {
    const n = i + 1;
    if (!ID_RE.test(u.id || "")) errs.push(tx("units の {n} 番目: id が正しくありません", { n }));
    else if (unitIds.has(u.id)) errs.push(tx("units の id「{id}」が 2 回あります", { id: u.id }));
    unitIds.add(u.id);
    if (!str(u.title)) errs.push(tx("units の {n} 番目: title を入れてください", { n }));
    if (u.soon) return;
    if (!setIds.has(u.setId)) errs.push(tx("units の {n} 番目: setId「{id}」の単語セットが sets にありません", { n, id: u.setId || "" }));
    const blocks = (u.lesson && u.lesson.blocks) || [];
    blocks.forEach((b, j) => {
      if (!BLOCKS.includes(b.type)) errs.push(tx("units の {n} 番目のレッスン {j} 枚目: type は {types} のどれかにしてください", { n, j: j + 1, types: BLOCKS.join(" / ") }));
      else if ((b.type === "tiles" || b.type === "phrases") && !Array.isArray(b.items)) errs.push(tx("units の {n} 番目のレッスン {j} 枚目: items が必要です", { n, j: j + 1 }));
      else if (b.type === "table" && !Array.isArray(b.rows)) errs.push(tx("units の {n} 番目のレッスン {j} 枚目: rows が必要です", { n, j: j + 1 }));
    });
  });
  return errs;
}

export async function renderCourseEdit(id, env) {
  const { app, h, icon, button, backLink, toast, go, store, cloud } = env;
  // 申請中（まだ公開されていない）内容があれば、それを開く
  const draft = id && id !== "new" ? store.draftOf("course", id) : null;
  const existing = id && id !== "new" ? (draft && draft.data ? { ...draft.data, id } : store.getCourses().find((c) => c.id === id)) || null : null;
  if (id !== "new" && !existing) { env.renderMessage(tx("講座が見つかりません"), tx("リンクがまちがっているかもしれません。")); return; }
  document.title = `${existing ? tx("講座を編集") : tx("講座を作る")} - SK Study`;
  const initial = existing || TEMPLATE("my-course");
  let dirty = false;

  const idInput = h("input", { type: "text", class: "field-input", maxlength: "40", value: initial.id, disabled: !!existing, placeholder: "ko-1" });
  const area = h("textarea", { class: "field-input", rows: "30", spellcheck: "false", style: "font-family:ui-monospace,Consolas,monospace;font-size:13px;line-height:1.5;white-space:pre;overflow:auto;" }, JSON.stringify(initial, null, 2));
  const errorEl = h("div", { class: "form-error", role: "alert", hidden: true });
  area.addEventListener("input", () => { dirty = true; });
  // 新しい講座は、ID を直すと、JSON の id（と単語セットの id）もそろえる
  idInput.addEventListener("input", () => {
    if (existing) return;
    try {
      const c = JSON.parse(area.value);
      const old = c.id;
      c.id = idInput.value.trim();
      for (const u of c.units || []) if (typeof u.setId === "string" && u.setId.startsWith(`${old}-`)) u.setId = `${c.id}${u.setId.slice(old.length)}`;
      for (const s of c.sets || []) if (typeof s.id === "string" && s.id.startsWith(`${old}-`)) s.id = `${c.id}${s.id.slice(old.length)}`;
      area.value = JSON.stringify(c, null, 2);
      dirty = true;
    } catch (e) { /* JSON が壊れているあいだは、そのまま */ }
  });

  const show = (msgs) => {
    errorEl.replaceChildren(...msgs.map((m) => h("p", null, m)));
    errorEl.hidden = !msgs.length;
    if (msgs.length) errorEl.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  const parse = () => {
    try { return JSON.parse(area.value); } catch (e) { show([tx("JSON の書き方が正しくありません: {m}", { m: e.message })]); return null; }
  };

  async function save() {
    const c = parse();
    if (!c) return;
    if (!existing) c.id = String(c.id || "").trim();
    else if (c.id !== existing.id) { show([tx("既存の講座の id は変えられません（{id}）", { id: existing.id })]); return; }
    const errs = validateCourse(c);
    if (!existing && (store.getCourses().some((x) => x.id === c.id) || store.draftOf("course", c.id))) errs.push(tx("この id の講座はもうあります。別の id にしてください"));
    show(errs);
    if (errs.length) return;
    try {
      await cloud.submitSkContent("course", c.id, c);
      store.noteDraft("course", c.id, c);
      dirty = false;
      toast(tx("申請しました。SK が確かめると公開されます"));
      go("/sets", true);
    } catch (e) { show([cloud.explain(e)]); }
  }

  async function remove() {
    if (!(await env.confirmDialog(tx("この講座を消す申請を出しますか？"), tx("「{title}」を消す申請を出します。SK が確かめて承認すると、みんなの一覧から消えます。", { title: existing.title }), tx("申請する"), true))) return;
    try {
      await cloud.submitSkContent("course", existing.id, existing, { deleted: true });
      store.noteDraft("course", existing.id, existing, true);
      dirty = false;
      toast(tx("申請しました。SK が確かめると反映されます"));
      go("/sets", true);
    } catch (e) { show([cloud.explain(e)]); }
  }

  const format = () => { const c = parse(); if (c) { area.value = JSON.stringify(c, null, 2); show([]); } };
  const check = () => {
    const c = parse();
    if (!c) return;
    const errs = validateCourse(c);
    show(errs);
    if (!errs.length) toast(tx("問題は見つかりませんでした"));
  };

  app.append(
    h("div", { class: "edit-bar" },
      h("a", { class: "back-link", href: existing ? `#/course/${encodeURIComponent(existing.id)}` : "#/sets", onclick: async (e) => {
        if (!dirty) return;
        e.preventDefault();
        if (await env.confirmDialog(tx("編集をやめますか？"), tx("保存していない変更は消えます。"), tx("変更を捨てる"), true)) { dirty = false; location.hash = existing ? `#/course/${encodeURIComponent(existing.id)}` : "#/sets"; }
      } }, icon("close"), h("span", null, tx("やめる"))),
      button("filled", tx("申請する"), "send", save)),
    h("h1", { class: "edit-title" }, existing ? tx("講座を編集") : tx("講座を作る")),
    h("p", { class: "muted small" }, icon("verified"), tx("「申請する」で SK に申請します。SK が確かめて承認すると、SK認定コンテンツとして公開されます。")),
    draft ? h("p", { class: "muted small" }, icon("pending"), tx("申請中の内容を開いています。もう一度申請すると、置きかわります。")) : null,
    errorEl,
    h("section", { class: "edit-card" },
      h("label", { class: "field" }, h("span", { class: "field-label" }, tx("講座の id（あとから変えられません）")), idInput),
      h("details", { class: "paste" },
        h("summary", null, icon("help"), tx("書き方")),
        h("div", { class: "muted small" },
          h("p", null, tx("units … ユニット（レッスン）の並び。1 つに、title・minutes（目安の分）・setId（使う単語セットの id）・lesson を書きます。")),
          h("p", null, tx("lesson.blocks … 読む画面のスライド。type は text（title・body）／ tiles（items: main・sub・speak）／ tip（title・body）／ table（head・rows）／ phrases（items: ko・ja・r）。")),
          h("p", null, tx("sets … ユニットの単語セット。words に w（単語）・m（意味）・r（読み）・ex（例文）・exm（例文の訳）。")),
          h("p", null, tx("soon: true を付けたユニットは「準備中」と出ます。"))))),
    h("section", { class: "edit-card" },
      h("div", { class: "section-head" }, h("h2", null, tx("講座の内容（JSON）"))),
      area,
      h("div", { class: "lesson-actions" },
        button("tonal", tx("形を整える"), "format_align_left", format),
        button("tonal", tx("確かめる"), "rule", check),
        existing ? button("outlined", tx("この講座を消す申請"), "delete", remove, { "data-danger": "" }) : null)),
    h("div", { class: "edit-bottom" }, button("filled", tx("申請する"), "send", save)));

  const onBeforeUnload = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } };
  window.addEventListener("beforeunload", onBeforeUnload);
  window.addEventListener("hashchange", () => window.removeEventListener("beforeunload", onBeforeUnload), { once: true });
}
