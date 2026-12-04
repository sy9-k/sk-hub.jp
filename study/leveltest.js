// SK認定コンテンツのレベル確認テスト（同じ言語・レベルの単語から、プリントを作る）
//   ・書き取り … 日本語の意味を見て、外国語を書く（四角。自動で採点）
//   ・記号問題 … 外国語の意味（または、意味に合う外国語）を ア〜エ から選ぶ（自動で採点）
//   ・例文 … 例文の空欄に入る語を書く（四角。自動で採点）
//   作ったプリントは、プリント機能（print.js）に保存して開く。練習用（解答・解説つき）
import { tx } from "./i18n.js";
import { buildPrintHtml } from "./printfmt.js";
import { addPrint } from "./print.js";

const KEYS = "アイウエ";
export const MIN_WORDS = 8; // これより少ないと、確認テストを出さない
const N_DICTATION = 10, N_CHOICE = 10, N_EXAMPLE = 5;

const shuffle = (a) => { const r = [...a]; for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; };
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// 同じ言語・レベルのセットをまとめる。[{ key, lang, level, sets, words }]
export function levelGroups(sets) {
  const map = new Map();
  for (const s of sets) {
    if (!s.level) continue;
    const key = `${s.lang}|${s.level}`;
    if (!map.has(key)) map.set(key, { key, lang: s.lang, level: s.level, sets: [], words: [] });
    const g = map.get(key);
    g.sets.push(s);
    g.words.push(...s.words);
  }
  return [...map.values()].filter((g) => g.words.length >= MIN_WORDS);
}

// 例文の中の語を空欄にする（見つからなければ null）
function blankExample(w) {
  if (!w.ex || !w.w) return null;
  const word = String(w.w).trim();
  const re = /^[\x20-\x7e]+$/.test(word) ? new RegExp(`\\b${esc(word)}\\b`, "i") : new RegExp(esc(word));
  const m = String(w.ex).match(re);
  return m ? { text: String(w.ex).replace(re, "{{1}}"), answer: m[0] } : null;
}

export function buildLevelTestData(group, langName) {
  const words = shuffle(group.words.filter((w) => w.w && w.m));
  const title = tx("{lang} {level} 確認テスト", { lang: langName, level: group.level });
  const sections = [];

  const dict = words.slice(0, N_DICTATION);
  sections.push({
    name: tx("書き取り"),
    questions: dict.map((w, i) => ({
      n: String(i + 1),
      text: tx("「{m}」を {lang} で書きましょう。{{1}}", { m: w.m, lang: langName }),
      blanks: [{ kind: "box", answer: w.w }]
    }))
  });

  const pick = shuffle(words).slice(0, N_CHOICE);
  sections.push({
    name: tx("記号問題"),
    questions: pick.map((w, i) => {
      const toJa = i % 2 === 0; // 外国語 → 意味 / 意味 → 外国語 を交互に
      const field = toJa ? "m" : "w";
      const wrong = shuffle(words.filter((x) => x[field] !== w[field])).slice(0, 3);
      const opts = shuffle([w, ...wrong]);
      const ans = KEYS[opts.indexOf(w)];
      return {
        n: String(i + 1),
        text: toJa ? tx("「{w}」の意味を、ア〜エから選びましょう。{{1}}", { w: w.w }) : tx("「{m}」にあたる {lang} を、ア〜エから選びましょう。{{1}}", { m: w.m, lang: langName }),
        choices: opts.map((o, k) => ({ k: KEYS[k], t: o[field] })),
        blanks: [{ kind: "choice", answer: ans }]
      };
    })
  });

  const ex = [];
  for (const w of shuffle(words)) {
    if (ex.length >= N_EXAMPLE) break;
    const b = blankExample(w);
    if (b) ex.push({ n: String(ex.length + 1), text: `${b.text}\n（${w.exm || w.m}）`, blanks: [{ kind: "box", answer: b.answer }] });
  }
  if (ex.length) {
    sections.push({ name: tx("例文の空欄"), questions: ex });
  }
  return { title, articles: [{ title, sections }] };
}

// プリントを作って保存する。戻り値は プリントの ID
export async function createLevelTest(group, langName) {
  const data = buildLevelTestData(group, langName);
  const html = await buildPrintHtml(data, { mode: "practice" });
  return addPrint(html, data.title);
}
