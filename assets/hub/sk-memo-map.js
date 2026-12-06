// 記録メモ（Search3958）のメモ ⇄ SK's Toolbox の Memo のメモ（同期は文字だけ）
//
//   記録メモ:  { uid, title, content, isDeleted, createdAt, updatedAt }
//   Toolbox:   { id, html, text, folder, pinned, created, updated, deleted?（ごみ箱に入れた時刻） }   … /toolbox/memo/memo.js
//     html … 本文。行ごとに <div>…</div>（空の行は <div><br></div>）。1 行目がメモの題名
//     text … 本文の文字だけ
//   ・Toolbox 側で、太字・画像・表などの装飾を付けたメモは、記録メモでは文字だけを読める（readonly）。書きかえない（装飾が消えないように）
//   ・Toolbox 側で、パスワードでロックしたメモは、記録メモには出さない（locked。そのまま残す）

const DEFAULT_FOLDER = "notes";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const unesc = (s) => String(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

// 行ごとの <div> と <br> だけで、装飾がないか
export function isPlainHtml(html) {
  if (typeof html !== "string") return true;
  return !/<(?!\/?div>|br\s*\/?>)/i.test(html);
}

function linesToHtml(lines) {
  return lines.map((l) => "<div>" + (l ? esc(l) : "<br>") + "</div>").join("");
}

// html から文字だけ（装飾のないメモ用の簡易版）
function plainText(html) {
  return unesc(String(html || "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/div>\s*<div>/gi, "\n").replace(/<\/?div>/gi, "")).trim();
}

function split(text) {
  const t = String(text || "");
  const i = t.indexOf("\n");
  return i < 0 ? { title: t, content: "" } : { title: t.slice(0, i), content: t.slice(i + 1).replace(/^\n+/, "") };
}

// Toolbox のメモ → 記録メモ。ロックしたメモは null
export function fromToolbox(n) {
  if (!n || n.locked) return null;
  const text = typeof n.text === "string" && n.text !== "" ? n.text : plainText(n.html);
  const { title, content } = split(text);
  return {
    uid: String(n.id), title, content,
    isDeleted: !!n.deleted,
    createdAt: Number(n.created) || 0, updatedAt: Number(n.updated) || Number(n.created) || 0,
    readonly: !isPlainHtml(n.html)
  };
}

// 記録メモ → Toolbox のメモ。prev … 前回同期した Toolbox 側のメモ（フォルダ・ピン留めを引きつぐ。装飾のあるメモは、そのまま返す）
export function toToolbox(g, prev) {
  if (prev && (prev.locked || !isPlainHtml(prev.html))) return prev;
  // 前回と中身が同じなら、前回のまま返す（作り直して html がちがうだけで、同期のたびに「変わった」とならないように）
  if (prev) {
    const v = fromToolbox(prev);
    if (v && v.title === String(g.title || "") && v.content === String(g.content || "") && v.isDeleted === !!g.isDeleted
      && v.createdAt === (Number(g.createdAt) || 0) && v.updatedAt === (Number(g.updatedAt) || Number(g.createdAt) || 0)) return prev;
  }
  const lines = (String(g.title || "") + (g.content ? "\n" + g.content : "")).split("\n");
  const note = {
    id: String(g.uid),
    html: linesToHtml(lines),
    text: lines.join("\n").replace(/\s+$/, ""),
    folder: (prev && prev.folder) || DEFAULT_FOLDER,
    pinned: !!(prev && prev.pinned),
    created: Number(g.createdAt) || 0,
    updated: Number(g.updatedAt) || Number(g.createdAt) || 0
  };
  if (g.isDeleted) note.deleted = (prev && prev.deleted) || note.updated || Date.now();
  return note;
}
