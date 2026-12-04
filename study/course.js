// SK Study の「講座」（SK認定コンテンツの中の、順番に学ぶコース）
//   データ: courses.json … { courses: [{ id, lang, title, level, description, pass: { test }, units: [{ id, title, minutes, setId, lesson, soon }] }] }
//     ・ユニットの単語は、sets.json の単語セット（setId）。学習・小テスト・覚えぐあいは、ふつうの単語セットと同じ仕組み
//     ・soon: true のユニットは「準備中」（題名だけ出す）
//   画面: #/course/<講座>（ユニットの一覧）・#/course/<講座>/<ユニットの番号>（読む → 単語 → 小テスト）
//   進み具合: 「読んだ」の印だけ sk_study_course に残す。小テストの点は store の sk_study_tests、覚えぐあいは sk_study_progress を使う
//   ユニットの修了 = 「読んだ」＋ 小テストで合格点（pass.test）以上。全ユニットを修了したら講座の修了（SK認定）
//   個人のプロファイルだけ（クラス・先生のプロファイルでは出さない。app.js 側で止める）
import { tx, lang } from "./i18n.js";
import * as store from "./store.js";

const STATE_KEY = "sk_study_course";
// 講座の一覧は store.js が sets.json といっしょに読み込む（courses.json → courses/<ID>.json）
export function loadCourses() {
  return Promise.resolve(store.getCourses());
}

function readState() {
  try { const o = JSON.parse(localStorage.getItem(store.ctxKey(STATE_KEY)) || "{}"); return o && typeof o === "object" ? o : {}; } catch (e) { return {}; }
}
function writeState(s) {
  try { localStorage.setItem(store.ctxKey(STATE_KEY), JSON.stringify(s)); } catch (e) { /* 残せなくても動く */ }
}
function markRead(courseId, unitId) {
  const s = readState();
  (s[courseId] || (s[courseId] = {}))[unitId] = { read: true, at: Date.now() };
  writeState(s);
}

// 講座の言語（custom のときは langName・speech を講座に持たせる。日本語を学ぶ講座など）
function courseLang(c) {
  return store.langOf(c.lang === "custom" ? { lang: "custom", langName: c.langName, speech: c.speech } : { lang: c.lang });
}

// ユニットの状態: { read, tested, best（小テストの最高点 0〜1）, done, stats }
export function unitStatus(course, unit) {
  const set = store.getSet(unit.setId);
  const read = !!(readState()[course.id] || {})[unit.id];
  const need = set ? Math.min(10, set.words.length) : 0;
  const tests = set ? store.testsOf(set.id).filter((t) => t.total >= need) : [];
  const best = tests.reduce((m, t) => Math.max(m, t.total ? t.ok / t.total : 0), 0);
  const passLine = (course.pass && course.pass.test) || 0.8;
  const tested = tests.length > 0 && best >= passLine;
  return { set, read, tested, best, passLine, done: read && tested, stats: set ? store.setStats(set) : null };
}

export function courseProgress(course) {
  const open = course.units.filter((u) => !u.soon);
  const done = open.filter((u) => unitStatus(course, u).done).length;
  return { done, open: open.length, total: course.units.length, complete: done === course.units.length };
}

// ---------- 講座の一覧（SK認定コンテンツの上） ----------

export async function mountCourseList(box, env) {
  const { h, icon, tx: t } = env;
  let list;
  try { list = await loadCourses(); } catch (e) { console.error(e); return; }
  // 講座の対象の言語（for）と表示言語が合うものだけ出す。どれも合わない言語（英語・中国語など）のときは、すべて出す
  const mine = list.filter((c) => !c.for || c.for.includes(lang));
  list = mine.length ? mine : list;
  if (!list.length) return;
  // 講座の一覧: 言語ごとの「〜講座」を 1 枚のカードにする（押すと Level の一覧）
  const series = seriesOf(list);
  box.replaceChildren(
    h("h2", { class: "course-h2" }, t("講座")),
    h("div", { class: "course-cards" }, series.map((g) => {
      const lang = courseLang(g.items[0]);
      const total = g.items.reduce((m, c) => m + c.units.length, 0);
      const done = g.items.reduce((m, c) => m + courseProgress(c).done, 0);
      const open = g.items.some((c) => courseProgress(c).open > 0);
      return h("a", { class: "course-card", href: `#/course/${encodeURIComponent(g.id)}` },
        h("span", { class: "course-card-top" }, env.thumb(lang), open ? null : h("span", { class: "course-badge" }, t("準備中"))),
        h("span", { class: "set-row-sub" }, env.langBadge(lang), h("span", null, t("Level 1〜{n}", { n: g.items.length }))),
        h("span", { class: "course-card-title" }, g.name),
        h("span", { class: "course-card-desc" }, g.desc || ""),
        open ? h("span", { class: "set-row-meta" }, h("span", null, icon("task_alt"), t("{done} / {total} ユニット修了", { done, total }))) : null);
    })));
}

// 講座を series（韓国語講座など）ごとにまとめる。series を持たない講座は 1 つずつ別のまとまりにする
function seriesOf(list) {
  const out = [];
  list.forEach((c) => {
    const id = c.seriesId || c.id;
    let g = out.find((x) => x.id === id);
    if (!g) out.push(g = { id, name: c.series || c.title, desc: c.seriesDesc || "", items: [] });
    g.items.push(c);
  });
  return out;
}

// ---------- 講座・ユニットの画面 ----------

export async function renderCourse(parts, env) {
  const { app, h, icon, backLink, renderMessage } = env;
  let list;
  try { list = await loadCourses(); } catch (e) { console.error(e); renderMessage(tx("講座を読み込めませんでした"), tx("通信を確かめて、もう一度開いてください。")); return; }
  const course = list.find((c) => c.id === parts[0]);
  if (!course && parts[1] == null) {
    const g = seriesOf(list).find((x) => x.id === parts[0]);
    if (g) { renderSeries(g, env); return; }
  }
  if (!course) { renderMessage(tx("講座が見つかりません"), tx("リンクがまちがっているかもしれません。")); return; }
  if (parts[1] != null) {
    const n = Number(parts[1]);
    const unit = Number.isInteger(n) ? course.units[n - 1] : null;
    if (!unit || unit.soon) { renderMessage(tx("このユニットは準備中です"), tx("できしだい、ここで学べるようになります。")); return; }
    renderUnit(course, unit, n, env);
  } else {
    renderCourseHome(course, env);
  }
}

function renderSeries(g, env) {
  const { app, h, icon, backLink } = env;
  document.title = `${g.name} - SK Study`;
  app.append(
    backLink(tx("SK認定コンテンツ"), "#/sets"),
    h("header", { class: "page-head" }, h("div", { class: "page-head-text" },
      h("h1", null, g.name),
      g.desc ? h("p", null, g.desc) : null)),
    h("div", { class: "course-cards" }, g.items.map((c) => {
      const p = courseProgress(c);
      const lang = courseLang(c);
      return h("a", { class: "course-card", href: `#/course/${encodeURIComponent(c.id)}` },
        h("span", { class: "course-card-top" }, env.thumb(lang), p.complete ? h("span", { class: "course-badge" }, icon("workspace_premium"), tx("修了")) : p.open === 0 ? h("span", { class: "course-badge" }, tx("準備中")) : null),
        h("span", { class: "set-row-sub" }, env.langBadge(lang), h("span", null, c.level)),
        h("span", { class: "course-card-title" }, c.title),
        h("span", { class: "course-card-desc" }, c.description),
        p.open === 0 ? null : h("span", { class: "set-row-meta" },
          h("span", null, icon("task_alt"), tx("{done} / {total} ユニット修了", { done: p.done, total: p.total }))));
    })));
}

function renderCourseHome(course, env) {
  const { app, h, icon, backLink, pageHead, linkButton } = env;
  document.title = `${course.title} - SK Study`;
  const p = courseProgress(course);
  const lang = courseLang(course);
  const rows = course.units.map((u, i) => {
    const n = i + 1;
    if (u.soon) {
      return h("li", { class: "unit-row is-soon" },
        h("span", { class: "unit-no" }, String(n)),
        h("div", { class: "unit-body" }, h("span", { class: "unit-title" }, u.title), h("span", { class: "unit-meta" }, tx("準備中"))));
    }
    const s = unitStatus(course, u);
    const state = s.done ? tx("修了") : s.read || (s.stats && s.stats.started) ? tx("学習中") : tx("未開始");
    return h("li", { class: "unit-row" + (s.done ? " is-done" : "") },
      h("span", { class: "unit-no" }, s.done ? icon("check") : String(n)),
      h("a", { class: "unit-body unit-link", href: `#/course/${encodeURIComponent(course.id)}/${n}` },
        h("span", { class: "unit-title" }, u.title),
        h("span", { class: "unit-meta" }, tx("約 {m} 分", { m: u.minutes || 10 }), " ・ ", state, s.stats ? ` ・ ${tx("記憶度")} ${s.stats.memory}%` : "")),
      icon("chevron_right", "unit-go"));
  });
  app.append(
    backLink(course.series || tx("SK認定コンテンツ"), course.seriesId ? `#/course/${encodeURIComponent(course.seriesId)}` : "#/sets"),
    h("section", { class: "set-head" },
      env.thumb(lang),
      h("div", null,
        h("p", { class: "set-row-sub" }, env.langBadge(lang), h("span", null, course.level)),
        h("h1", null, course.title),
        h("p", { class: "set-desc" }, course.description),
        h("p", { class: "muted small" }, icon("verified"), tx("SK 公式の講座です。TOPIK・JLPT などの公的な資格ではありません。")),
        env.isEditor ? linkButton("outlined", tx("講座を編集"), "edit", `#/course-edit/${encodeURIComponent(course.id)}`) : null)),
    h("section", { class: "memory-card" },
      h("h2", null, tx("進み具合")),
      h("p", { class: p.complete ? "course-progress is-complete" : "course-progress" },
        p.complete ? [icon("workspace_premium"), tx("修了おめでとうございます！ SK認定 {title}", { title: course.title })]
          : tx("{done} / {total} ユニット修了（公開中のユニット: {open}）", { done: p.done, total: p.total, open: p.open }))),
    h("section", { class: "section" },
      h("h2", null, tx("ユニット")),
      h("ol", { class: "unit-list" }, rows)));
}

function renderUnit(course, unit, n, env) {
  const { app, h, icon, backLink, button, linkButton, speakButton, langAttr } = env;
  const set = store.getSet(unit.setId);
  if (!set) { env.renderMessage(tx("単語セットが見つかりません"), tx("このユニットの単語がありません。")); return; }
  document.title = `${unit.title} - ${course.title} - SK Study`;
  const lang = store.langOf(set);
  const la = langAttr(lang);
  const lesson = unit.lesson || {};
  const base = `/course/${encodeURIComponent(course.id)}/${n}`;
  const back = encodeURIComponent(base);
  const s = unitStatus(course, unit);

  const tile = (main, sub, feel, ex, speakText, extra) => h("button", {
    type: "button", class: "lesson-tile",
    onclick: (e) => {
      const grid = e.currentTarget.parentNode;
      grid.querySelectorAll(".is-on").forEach((x) => x.classList.remove("is-on"));
      e.currentTarget.classList.add("is-on");
      env.tts.speak(speakText, lang.speech);
    }
  },
    h("span", { class: "lesson-jamo", lang: la }, main),
    h("span", { class: "lesson-rr" }, sub),
    h("span", { class: "lesson-feel" }, feel),
    ex ? h("span", { class: "lesson-ex", lang: la }, ex) : null,
    extra || null);

  // ブロック（lesson.blocks）: text・phrases・table・tip・tiles
  function block(b) {
    if (b.type === "text") return [b.title ? h("h3", null, b.title) : null, h("p", { class: "lesson-p" }, b.body)];
    if (b.type === "tiles") {
      return [b.title ? h("h3", null, b.title) : null, b.note ? h("p", { class: "muted small" }, b.note) : null,
        h("div", { class: "lesson-grid" + (b.wide ? " lesson-grid--cons" : "") }, b.items.map((x) => tile(x.main, x.sub, x.feel || "", x.ex || null, x.speak || x.main, x.badge ? h("span", { class: "lesson-kind" }, x.badge) : null)))];
    }
    if (b.type === "tip") return h("div", { class: "lesson-tip", role: "note" }, h("strong", null, b.title || ""), h("p", null, b.body));
    if (b.type === "table") {
      return [b.title ? h("h3", null, b.title) : null, b.note ? h("p", { class: "muted small" }, b.note) : null,
        h("div", { class: "lesson-table-wrap" }, h("table", { class: "lesson-table" },
          b.head ? h("thead", null, h("tr", null, b.head.map((c) => h("th", null, c)))) : null,
          h("tbody", null, b.rows.map((row) => h("tr", null, row.map((c, i) => h(i === 0 ? "th" : "td", i === 0 ? null : { lang: i === 1 && b.speakCol ? la : null }, c)))))))];
    }
    if (b.type === "phrases") {
      return [b.title ? h("h3", null, b.title) : null, b.note ? h("p", { class: "muted small" }, b.note) : null,
        h("ul", { class: "lesson-words lesson-phrases" }, b.items.map((x) => h("li", null,
          h("span", { class: "lp-ko", lang: la }, x.ko),
          h("span", { class: "lp-body" }, h("span", { class: "lw-r" }, x.r || ""), h("span", { class: "lw-m" }, x.ja), x.note ? h("span", { class: "lp-note" }, x.note) : null),
          speakButton(x.ko, lang.speech))))];
    }
    return null;
  }

  // 1 読む（スライド形式: ブロックごとに 1 枚。前へ／次へで進む）
  const slides = [];
  if (lesson.intro) slides.push([h("p", { class: "lesson-p" }, lesson.intro)]);
  (lesson.blocks || []).forEach((b) => slides.push([block(b)]));
  if (lesson.vowels) slides.push([
    h("h3", null, lesson.vowelsTitle),
    lesson.vowelsNote ? h("p", { class: "muted small" }, lesson.vowelsNote) : null,
    h("div", { class: "lesson-grid" }, lesson.vowels.map((x) => tile(x.c, x.rr, x.feel, `${x.ex}（${x.exm}）`, x.ex)))]);
  if (lesson.consonants) slides.push([
    h("h3", null, lesson.consonantsTitle),
    lesson.consonantsNote ? h("p", { class: "muted small" }, lesson.consonantsNote) : null,
    h("div", { class: "lesson-grid lesson-grid--cons" }, lesson.consonants.map((x) => tile(`${x.c} → ${x.syl}`, x.rr, x.feel, null, x.syl, h("span", { class: "lesson-kind" }, x.kind))))]);
  if (lesson.tip) slides.push([h("div", { class: "lesson-tip", role: "note" }, h("strong", null, lesson.tipTitle || ""), h("p", null, lesson.tip))]);
  if (lesson.later) slides.push([h("p", { class: "muted small" }, lesson.later)]);
  const total = slides.length || 1;
  let cur = 0;
  const stage = h("div", { class: "slide-stage" });
  const dots = h("div", { class: "slide-dots", "aria-hidden": "true" });
  const count = h("span", { class: "slide-count" });
  const prevBtn = button("outlined", tx("前へ"), "chevron_left", () => show(cur - 1));
  const nextBtn = button("filled", tx("次へ"), "chevron_right", () => show(cur + 1));
  const doneBox = h("div", { class: "lesson-done" },
    s.read ? h("span", { class: "step-ok" }, icon("check_circle"), tx("読みました")) : button("filled", tx("読んだ"), "done", () => { markRead(course.id, unit.id); go(); }));
  function show(i) {
    cur = Math.max(0, Math.min(total - 1, i));
    stage.replaceChildren(h("div", { class: "slide" }, slides[cur] || []));
    dots.replaceChildren(...slides.map((_, k) => h("span", { class: "slide-dot" + (k === cur ? " is-on" : k < cur ? " is-past" : "") })));
    count.textContent = `${cur + 1} / ${total}`;
    prevBtn.disabled = cur === 0;
    nextBtn.hidden = cur === total - 1;
    doneBox.hidden = cur !== total - 1;
  }
  const readSection = h("section", { class: "section lesson", tabindex: "0",
    onkeydown: (e) => { if (e.key === "ArrowRight") show(cur + 1); else if (e.key === "ArrowLeft") show(cur - 1); } },
    h("h2", null, h("span", { class: "step-no" }, "1"), tx("読む")),
    h("div", { class: "slide-bar" }, dots, count),
    stage,
    h("div", { class: "slide-nav" }, prevBtn, nextBtn),
    doneBox);
  show(0);

  // 2 単語（今までの Study の学習・単語カード）
  const wordSection = h("section", { class: "section lesson" },
    h("h2", null, h("span", { class: "step-no" }, "2"), tx("単語を覚える（{n} 語）", { n: set.words.length })),
    h("p", { class: "lesson-p" }, tx("単語カードや 4 択、書き取りで覚えます。記憶度は {memory}% です。", { memory: s.stats.memory })),
    h("ul", { class: "lesson-words" }, set.words.map((w) => h("li", null,
      h("span", { class: "lw-w", lang: la }, w.w), h("span", { class: "lw-r" }, w.r || ""), h("span", { class: "lw-m" }, w.m), speakButton(w.w, lang.speech)))),
    h("div", { class: "lesson-actions" },
      linkButton("filled", tx("学習する"), "play_arrow", `#/learn/${encodeURIComponent(set.id)}?mode=learn&back=${back}`),
      linkButton("tonal", tx("単語カードで覚える"), "style", `#/learn/${encodeURIComponent(set.id)}?mode=card&back=${back}`)));

  // 3 小テスト
  const pct = (v) => Math.round(v * 100);
  const testSection = h("section", { class: "section lesson" },
    h("h2", null, h("span", { class: "step-no" }, "3"), tx("小テスト")),
    h("p", { class: "lesson-p" }, tx("{n} 問以上の小テストで、{pass}% 以上とれば合格です。問題の数は、単語セットの画面の「問題の数」で変えられます（{n} 問以上にしてください）。", { n: Math.min(10, set.words.length), pass: pct(s.passLine) })),
    s.best ? h("p", { class: s.tested ? "step-ok" : "muted" }, icon(s.tested ? "check_circle" : "quiz"), tx("最高 {best}%", { best: pct(s.best) }), s.tested ? tx("（合格）") : "") : null,
    h("div", { class: "lesson-actions" },
      linkButton(s.read ? "filled" : "outlined", tx("小テストを受ける"), "quiz", `#/learn/${encodeURIComponent(set.id)}?mode=test&back=${back}`)),
    s.read ? null : h("p", { class: "muted small" }, tx("修了には、1 の「読んだ」も必要です。")));

  const doneBanner = s.done ? h("section", { class: "lesson-banner" },
    icon("celebration"), h("div", null, h("strong", null, tx("ユニット {n} を修了しました", { n })),
      h("p", null, n < course.units.length ? tx("次のユニットは、できしだい公開します。") : ""),
      linkButton("tonal", tx("講座へ戻る"), "arrow_back", `#/course/${encodeURIComponent(course.id)}`))) : null;

  app.append(
    backLink(course.title, `#/course/${encodeURIComponent(course.id)}`),
    h("header", { class: "page-head" }, h("div", { class: "page-head-text" },
      h("p", { class: "set-row-sub" }, env.langBadge(lang), h("span", null, tx("ユニット {n}", { n }))),
      h("h1", null, unit.title),
      h("p", null, tx("約 {m} 分", { m: unit.minutes || 10 })))),
    ...(doneBanner ? [doneBanner] : []), readSection, wordSection, testSection);

  // 「読んだ」を押したあと、同じ場所のまま画面を描き直す
  function go() {
    const y = window.scrollY;
    app.replaceChildren();
    renderUnit(course, unit, n, env);
    window.scrollTo(0, y);
  }
}
