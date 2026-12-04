// 参加コードの案内 PDF（SK Study）。コードを渡すときに、コードの入れ方の説明といっしょに 1 人 1 枚で出す
//   ブラウザの印刷の画面を開く（送信先を「PDF に保存」にすると PDF になる）。パソコンの印刷でも、そのまま配れる
//   kind: student（生徒のクラスのコード）/ teacher（学校の先生のコード）/ admin（総合管理者のコード）/ orgStudent・orgTeacher（学校の名簿のユーザーのコード。組織モデル）
//   items: [{ name, code }]（1 人 1 ページ）
//   手順には、実際の画面をまねた絵（どこを押すか・何を入れるか）をつける。絵はすべてこのファイルの中の SVG（外の画像・フォントは使わない）
import { tx, lang } from "./i18n.js";
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- 画面の絵の部品（viewBox 252 × 108） ----------
const FONT = `font-family="'Noto Sans JP','Hiragino Sans','Yu Gothic',Meiryo,sans-serif"`;
const R = (x, y, w, h, r, fill, stroke = "none", sw = 1) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
const T = (x, y, size, txt, { w = 500, c = "#1f2937", a = "start", ls = 0 } = {}) => `<text x="${x}" y="${y}" font-size="${size}" font-weight="${w}" fill="${c}" text-anchor="${a}" letter-spacing="${ls}" ${FONT}>${esc(txt)}</text>`;
// 押すところ・見るところを、赤い点線のわくで囲む
const HL = (x, y, w, h, r = 5) => `<rect x="${x - 3}" y="${y - 3}" width="${w + 6}" height="${h + 6}" rx="${r + 3}" fill="rgba(239,68,68,.08)" stroke="#ef4444" stroke-width="2.6" stroke-dasharray="5 3"/>`;
const CURSOR = (x, y) => `<path transform="translate(${x} ${y})" d="M0 0 L0 16 L4.200 12.200 L7.200 19 L10.400 17.600 L7.400 11 L13 11Z" fill="#111827" stroke="#fff" stroke-width="1.500" stroke-linejoin="round"/>`;
// ふき出し（x, y = 左上。しっぽは左下）
const CALL = (x, y, txt) => {
  const w = [...txt].length * 9.500 + 14;
  return `<g><path d="M${x + 8} ${y + 16} l-3 6 l9 -6Z" fill="#ef4444"/>${R(x, y, w, 17, 8.500, "#ef4444")}${T(x + w / 2, y + 12.200, 9.500, txt, { w: 700, c: "#fff", a: "middle" })}</g>`;
};
const BTN = (x, y, w, h, label, { fill = "#2563eb", c = "#fff", size = 9.500 } = {}) => `${R(x, y, w, h, 5, fill)}${T(x + w / 2, y + h / 2 + size * 0.36, size, label, { w: 700, c, a: "middle" })}`;
const MOCK = (inner) => `<svg viewBox="0 0 252 108" xmlns="http://www.w3.org/2000/svg">${R(0, 0, 252, 108, 8, "#eef2f9")}${inner}</svg>`;
const ARROW = (x, y) => `<path d="M${x} ${y} h14 m-5 -5 l5 5 l-5 5" stroke="#2563eb" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
// ブラウザの窓
const WIN = (title) => `${R(8, 7, 236, 94, 7, "#fff", "#cbd5e1")}${R(8, 7, 236, 20, 7, "#e2e8f0")}<rect x="8" y="20" width="236" height="7" fill="#e2e8f0"/><circle cx="19" cy="17" r="2.600" fill="#f87171"/><circle cx="27" cy="17" r="2.600" fill="#fbbf24"/><circle cx="35" cy="17" r="2.600" fill="#34d399"/>${R(46, 11, 190, 12, 6, "#fff", "#94a3b8")}${T(54, 19.800, 8, title, { c: "#475569" })}`;
// 左のメニュー（ドロワー）
const DRAWER = (x, y, w, items, active, head = null) => {
  let s = R(x, y, w, 94, 7, "#fff", "#cbd5e1");
  let yy = y + 8;
  if (head) { s += `<circle cx="${x + 14}" cy="${yy + 6}" r="6" fill="#bfdbfe"/>${T(x + 24, yy + 9, 8.500, head, { w: 700 })}<path d="M${x + w - 12} ${yy + 3} l3 -3 l3 3 M${x + w - 12} ${yy + 9} l3 3 l3 -3" stroke="#64748b" stroke-width="1.500" fill="none" stroke-linecap="round"/>`; yy += 20; }
  for (const it of items) {
    if (it === active) s += R(x + 4, yy - 3, w - 8, 14, 7, "#dbeafe");
    s += R(x + 9, yy, 7, 7, 2, it === active ? "#2563eb" : "#cbd5e1") + T(x + 21, yy + 7, 8.500, it, { w: it === active ? 700 : 500, c: it === active ? "#1d4ed8" : "#475569" });
    yy += 16;
  }
  return s;
};

const MOCKS = {
  // 1 SK Study を開く: アドレスバーに URL
  open: ({ host }) => MOCK(`${WIN(`${host}/study/`)}${R(112, 50, 28, 28, 8, "#2563eb")}${T(126, 69, 13, "SK", { w: 800, c: "#fff", a: "middle" })}${T(126, 92, 10, "SK Study", { w: 700, a: "middle" })}${HL(46, 11, 190, 12, 6)}${CURSOR(206, 26)}${CALL(66, 28, tx("URL を入れて開く"))}`),
  // 2 ログイン
  login: () => MOCK(`${WIN("sk-hub.jp/study/")}${T(126, 47, 10.500, tx("ログインしてください"), { w: 700, a: "middle" })}${T(126, 60, 7.500, tx("SK Hub Systems アカウントで入ります"), { c: "#64748b", a: "middle" })}${BTN(86, 68, 80, 20, tx("ログイン"))}${HL(86, 68, 80, 20)}${CURSOR(150, 80)}${CALL(176, 64, tx("ここを押す"))}`),
  // 3 SK Study につなぐ
  link: () => MOCK(`${WIN("sk-hub.jp/account/")}${T(126, 46, 10, tx("SK Study に接続しますか？"), { w: 700, a: "middle" })}${T(126, 59, 7.500, tx("初めてのときだけです"), { c: "#64748b", a: "middle" })}${BTN(76, 68, 100, 20, tx("SK Study に接続する"))}${HL(76, 68, 100, 20)}${CURSOR(160, 80)}${CALL(184, 64, tx("ここを押す"))}`),
  // 4 生徒: メニューの「クラス」→「参加コードを入れる」
  classStudent: () => MOCK(`${DRAWER(8, 7, 104, [tx("ホーム"), tx("SK認定コンテンツ"), tx("マイ単語帳"), tx("プリント"), tx("クラス")], tx("クラス"))}${HL(12, 76, 96, 14, 7)}${CURSOR(88, 88)}${ARROW(116, 50)}${R(134, 7, 110, 94, 7, "#fff", "#cbd5e1")}${T(144, 25, 10, tx("クラス"), { w: 700 })}${R(144, 34, 90, 14, 4, "#f1f5f9")}${T(150, 44, 7.500, tx("まだ参加していません"), { c: "#64748b" })}${BTN(144, 62, 90, 20, tx("参加コードを入れる"), { size: 8.500 })}${HL(144, 62, 90, 20)}${CURSOR(220, 76)}`),
  // 4 学校のユーザー（生徒・先生）: メニューの「アカウント」→「コードを入れる」
  accountCode: () => MOCK(`${DRAWER(8, 7, 104, [tx("ホーム"), tx("SK認定コンテンツ"), tx("マイ単語帳"), tx("プリント"), tx("アカウント")], tx("アカウント"))}${HL(12, 76, 96, 14, 7)}${CURSOR(88, 88)}${ARROW(116, 50)}${R(134, 7, 110, 94, 7, "#fff", "#cbd5e1")}${T(144, 25, 10, tx("アカウント"), { w: 700 })}${R(144, 34, 90, 14, 4, "#f1f5f9")}${T(150, 44, 7.500, tx("コードを入れる"), { c: "#64748b" })}${BTN(144, 62, 90, 20, tx("学校のコード"), { size: 8.500 })}${HL(144, 62, 90, 20)}${CURSOR(220, 76)}`),
  // 4 先生・総合管理者: 「クラス」画面の「先生・管理者の方はこちら」→「コードを入れる」
  staffEntry: () => MOCK(`${R(8, 7, 116, 94, 7, "#fff", "#cbd5e1")}${T(18, 25, 10, tx("クラス"), { w: 700 })}${R(18, 32, 96, 12, 6, "none", "#2563eb", 1.200)}${T(66, 40.500, 7.500, tx("先生・管理者の方はこちら"), { w: 700, c: "#1d4ed8", a: "middle" })}${HL(18, 32, 96, 12, 6)}${CURSOR(98, 42)}${R(18, 56, 96, 22, 4, "#f1f5f9")}${T(66, 70, 7.500, tx("クラスの一覧"), { c: "#64748b", a: "middle" })}${ARROW(127, 50)}${R(146, 7, 98, 94, 7, "#fff", "#cbd5e1")}${T(156, 25, 10, tx("先生・総合管理者"), { w: 700 })}${T(156, 40, 7, tx("コードを入れると"), { c: "#64748b" })}${T(156, 50, 7, tx("プロファイルができます"), { c: "#64748b" })}${BTN(156, 62, 78, 20, tx("コードを入れる"), { size: 8.500 })}${HL(156, 62, 78, 20)}${CURSOR(222, 76)}`),
  // 5 コードを入れる: ダイアログ
  codeDialog: ({ code, title, ok }) => MOCK(`${R(40, 8, 172, 92, 10, "#fff", "#cbd5e1")}${T(52, 27, 10.500, title, { w: 700 })}${T(52, 40, 7.500, tx("渡された 6 けたのコードを入れてください"), { c: "#64748b" })}${R(52, 47, 148, 20, 4, "#fff", "#2563eb", 1.600)}${T(126, 61.500, 14, code, { w: 800, c: "#1d4ed8", a: "middle", ls: 4 })}${HL(52, 47, 148, 20, 4)}${BTN(138, 74, 62, 19, ok, { size: 8.500 })}${HL(138, 74, 62, 19)}${CURSOR(186, 86)}${CALL(70, 72, tx("ここを押す"))}`),
  // 6 プロファイルを切りかえる
  switchProfile: ({ who }) => MOCK(`${DRAWER(8, 7, 120, [tx("指導者メニュー"), tx("SK認定コンテンツ"), tx("マイ単語帳")], tx("指導者メニュー"), tx("個人"))}${HL(10, 11, 116, 18, 6)}${CURSOR(104, 24)}${ARROW(132, 22)}${R(150, 7, 94, 56, 7, "#fff", "#cbd5e1")}${T(158, 22, 8, tx("個人"), { c: "#475569" })}${R(154, 30, 86, 15, 7, "#dbeafe")}${T(160, 40.200, 6.600, who, { w: 700, c: "#1d4ed8" })}${HL(154, 30, 86, 15, 7)}${CURSOR(226, 42)}${T(158, 56, 6.500, tx("↑ これを選ぶ"), { w: 700, c: "#ef4444" })}`)
};

// ---------- ヘッダーのイラスト ----------
const star = (x, y, s, c = "#fff") => `<path transform="translate(${x} ${y}) scale(${s})" d="M0-10 L2.6-2.6 L10 0 L2.6 2.6 L0 10 L-2.6 2.6 L-10 0 L-2.6-2.6Z" fill="${c}"/>`;
const HERO = {
  student: `<svg viewBox="0 0 270 150" xmlns="http://www.w3.org/2000/svg"><path d="M28 130 L135 144 L242 130 L242 62 L135 76 L28 62Z" fill="#fff"/><path d="M135 76 L135 144" stroke="#93c5fd" stroke-width="3"/><path d="M44 80 L120 92 M44 96 L120 108 M150 92 L226 80 M150 108 L226 96" stroke="#bfdbfe" stroke-width="4" stroke-linecap="round"/><g transform="rotate(-12 70 36)"><rect x="34" y="12" width="72" height="46" rx="10" fill="#fbbf24"/><text x="70" y="45" font-size="26" font-weight="800" text-anchor="middle" fill="#fff" ${FONT}>Abc</text></g><g transform="rotate(9 200 34)"><rect x="166" y="8" width="68" height="46" rx="10" fill="#f472b6"/><text x="200" y="43" font-size="28" font-weight="800" text-anchor="middle" fill="#fff" ${FONT}>あ</text></g><g transform="rotate(-4 135 18)"><rect x="104" y="0" width="62" height="40" rx="10" fill="#34d399"/><text x="135" y="28" font-size="22" font-weight="800" text-anchor="middle" fill="#fff" ${FONT}>안녕</text></g>${star(22, 30, 1)}${star(252, 80, .9)}</svg>`,
  teacher: `<svg viewBox="0 0 270 150" xmlns="http://www.w3.org/2000/svg"><rect x="30" y="8" width="210" height="116" rx="10" fill="#b45309"/><rect x="38" y="16" width="194" height="100" rx="6" fill="#14532d"/><text x="62" y="62" font-size="30" font-weight="800" fill="#fff" ${FONT}>Hello!</text><text x="62" y="98" font-size="24" font-weight="700" fill="#fde68a" ${FONT}>こんにちは</text><path d="M150 46 Q172 30 196 48 T230 40" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round" stroke-dasharray="2 7"/><rect x="30" y="124" width="210" height="8" rx="4" fill="#92400e"/><circle cx="214" cy="120" r="12" fill="#ef4444"/><path d="M214 109 q-1 -8 7 -10" stroke="#166534" stroke-width="3" fill="none" stroke-linecap="round"/>${star(18, 28, 1)}${star(256, 12, .8)}</svg>`,
  admin: `<svg viewBox="0 0 270 150" xmlns="http://www.w3.org/2000/svg"><rect x="130" y="2" width="4" height="30" fill="#e5e7eb"/><path d="M134 4 L168 12 L134 22Z" fill="#f472b6"/><path d="M52 62 L135 30 L218 62Z" fill="#fff"/><rect x="62" y="62" width="146" height="76" fill="#eef4ff"/><rect x="52" y="136" width="166" height="10" rx="3" fill="#fff"/><g fill="#bfdbfe"><rect x="76" y="70" width="14" height="60" rx="3"/><rect x="104" y="70" width="14" height="60" rx="3"/><rect x="152" y="70" width="14" height="60" rx="3"/><rect x="180" y="70" width="14" height="60" rx="3"/></g><path d="M124 138 v-38 a11 11 0 0 1 22 0 v38Z" fill="#2563eb"/><g transform="translate(206 84)"><path d="M0 0 L34 0 L34 28 Q34 46 17 54 Q0 46 0 28Z" fill="#34d399"/><circle cx="17" cy="20" r="6.500" fill="none" stroke="#fff" stroke-width="3.200"/><path d="M17 27 v12 M17 33 h5" stroke="#fff" stroke-width="3.200" stroke-linecap="round"/></g>${star(24, 44, 1)}${star(252, 36, .9)}</svg>`
};
const TICKET_KEY = `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"><circle cx="22" cy="32" r="14" fill="#fbbf24"/><circle cx="22" cy="32" r="6" fill="#fff7d6"/><rect x="34" y="28" width="26" height="8" rx="3" fill="#fbbf24"/><rect x="48" y="36" width="6" height="9" rx="2" fill="#fbbf24"/><rect x="38" y="36" width="6" height="6" rx="2" fill="#fbbf24"/></svg>`;

// 手順は [見出し, 説明, 絵の種類, 絵に渡すもの]。説明の <b> は強調（ここで書いた文字だけ。名前などの入力は esc を通す）
const STEPS = {
  open: (url) => [tx("SK Study を開く"), tx("ブラウザで <b>{url}</b> を開きます。", { url: esc(url) }), "open"],
  login: (who) => [tx("ログインする"), tx("SK Hub Systems アカウントで入ります。招待制です。開けないときは{who}へ。", { who }), "login"],
  link: () => [tx("SK Study につなぐ"), tx("初めてのときだけ。画面の案内どおりに接続します。"), "link"]
};
const KINDS = {
  student: {
    role: tx("生徒として参加"), label: tx("クラス"), subLabel: tx("管理人"), greet: tx("さあ、クラスに参加しよう！"),
    steps: (c) => [
      STEPS.open(c.url), STEPS.login(tx("先生")), STEPS.link(),
      [tx("「クラス」→「参加コードを入れる」"), tx("左のメニューの<b>「クラス」</b>を開き、<b>「参加コードを入れる」</b>を押します。"), "classStudent"],
      [tx("コードを入れて参加"), tx("上のコードを入れて<b>「確かめる」</b>→<b>「参加する」</b>を押せば完了です。"), "codeDialog", { title: tx("クラスに参加"), ok: tx("確かめる") }]
    ],
    notes: [tx("このコードは、あなた専用です。ほかの人に教えないでください。"), tx("コードは 1 回だけ使えます。参加したあとは、左上のアカウントの欄から、個人とクラスのプロファイルを切り替えられます。")]
  },
  teacher: {
    role: tx("先生として参加"), label: tx("学校"), subLabel: tx("担当"), greet: tx("学校の先生として、はじめよう！"),
    steps: (c) => [
      STEPS.open(c.url), STEPS.login(tx("総合管理者")), STEPS.link(),
      [tx("「先生・管理者の方はこちら」"), tx("左のメニューの「クラス」で<b>「先生・管理者の方はこちら」</b>を押し、<b>「コードを入れる」</b>を押します。"), "staffEntry"],
      [tx("コードを入れる"), tx("上のコードを入れて<b>「確かめる」</b>→<b>「このコードを使う」</b>を押します。"), "codeDialog", { title: tx("コードを入れる"), ok: tx("確かめる") }],
      [tx("先生のプロファイルで入る"), tx("左上のアカウントの欄を押し、<b>先生のプロファイル</b>を選びます。クラスを作って配信できます。"), "switchProfile", { who: tx("{name}（先生）", { name: c.name }) }]
    ],
    notes: [tx("このコードは、あなた専用です。ほかの人に教えないでください。"), tx("コードは 1 回だけ使えます。先生のプロファイルは、個人のプロファイルとは教材・学習の記録が別になります。")]
  },
  // 学校のユーザー（組織モデル。学校の名簿のコード）。生徒・先生とも、学校に入ると、クラスは学校の側で紐づけられる
  orgStudent: {
    role: tx("生徒として参加"), label: tx("学校"), subLabel: "", greet: tx("さあ、学校に参加しよう！"),
    steps: (c) => [
      STEPS.open(c.url), STEPS.login(tx("先生")), STEPS.link(),
      [tx("「アカウント」→「コードを入れる」"), tx("左のメニューの<b>「アカウント」</b>を開き、<b>「学校のコード」</b>を押します。"), "accountCode"],
      [tx("コードを入れて参加"), tx("上のコードを入れて<b>「確かめる」</b>→<b>「参加する」</b>を押せば完了です。クラスは、学校の先生が決めて、自動で入ります。"), "codeDialog", { title: tx("学校に参加"), ok: tx("確かめる") }]
    ],
    notes: [tx("このコードは、あなた専用です。ほかの人に教えないでください。"), tx("コードは 1 回だけ使えます。クラスに入るのに、コードは要りません（学校の先生が、あなたをクラスに入れます）。")]
  },
  orgTeacher: {
    role: tx("先生として参加"), label: tx("学校"), subLabel: "", greet: tx("学校の先生として、はじめよう！"),
    steps: (c) => [
      STEPS.open(c.url), STEPS.login(tx("総合管理者")), STEPS.link(),
      [tx("「アカウント」→「コードを入れる」"), tx("左のメニューの<b>「アカウント」</b>を開き、<b>「学校のコード」</b>を押します。"), "accountCode"],
      [tx("コードを入れて参加"), tx("上のコードを入れて<b>「確かめる」</b>→<b>「参加する」</b>を押せば完了です。担任のクラスは、総合管理者が紐づけます（自分でも、クラスを作れます）。"), "codeDialog", { title: tx("学校に参加"), ok: tx("確かめる") }]
    ],
    notes: [tx("このコードは、あなた専用です。ほかの人に教えないでください。"), tx("コードは 1 回だけ使えます。")]
  },
  admin: {
    role: tx("総合管理者として参加"), label: tx("役割"), subLabel: tx("担当"), greet: tx("学校をまとめる総合管理者へ！"),
    steps: (c) => [
      STEPS.open(c.url), STEPS.login("SK"), STEPS.link(),
      [tx("「先生・管理者の方はこちら」"), tx("左のメニューの「クラス」で<b>「先生・管理者の方はこちら」</b>を押し、<b>「コードを入れる」</b>を押します。"), "staffEntry"],
      [tx("コードを入れる"), tx("上のコードを入れて<b>「確かめる」</b>→<b>「このコードを使う」</b>を押します。"), "codeDialog", { title: tx("コードを入れる"), ok: tx("確かめる") }],
      [tx("総合管理者のプロファイルで入る"), tx("左上のアカウントの欄を押し、<b>総合管理者のプロファイル</b>を選びます。学校を作って先生にコードを配れます。"), "switchProfile", { who: tx("{name}（総合管理者）", { name: c.name }) }]
    ],
    notes: [tx("このコードは、あなた専用です。ほかの人に教えないでください。"), tx("コードは 1 回だけ使えます。")]
  }
};

const CSS = `
@page { size: A4; margin: 0; }
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
:root { --blue: #2563eb; --blue-d: #1d4ed8; --ink: #14171f; --sub: #5b6475; --line: #e3e7ef; }
html, body { margin: 0; background: #e9ecf2; }
body { font: 14px/1.7 "Noto Sans JP", "Hiragino Sans", "Yu Gothic UI", "Yu Gothic", Meiryo, sans-serif; color: var(--ink); }
svg { display: block; width: 100%; height: auto; }
.page { position: relative; width: 210mm; height: 297mm; margin: 0 auto 8mm; background: #fff; overflow: hidden; page-break-after: always; break-after: page; display: flex; flex-direction: column; }
.page:last-child { page-break-after: auto; break-after: auto; }
.hero { flex: none; position: relative; height: 27mm; padding: 6mm 15mm 0; background: #eef4ff; border-bottom: 3px solid var(--blue); overflow: hidden; }
.brand { display: flex; align-items: center; gap: 8px; margin: 0 0 1mm; font-weight: 700; font-size: 13px; letter-spacing: .06em; color: var(--blue-d); }
.mark { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 7px; background: var(--blue); color: #fff; font-size: 11px; font-weight: 800; letter-spacing: 0; }
.hero h1 { display: inline-block; margin: 0; font-size: 25px; line-height: 1.3; letter-spacing: .05em; }
.chip { display: inline-block; margin-left: 10px; padding: 1px 13px; border-radius: 999px; background: var(--blue); color: #fff; font-size: 12.500px; font-weight: 700; vertical-align: 3px; }
.art { position: absolute; right: 13mm; bottom: 0; width: 38mm; isolation: isolate; }
.art::before { content: ""; position: absolute; left: 3mm; right: 3mm; top: -2mm; bottom: -12mm; border-radius: 50%; background: #c9dcfd; z-index: -1; }
.body { padding: 5mm 15mm 0; display: flex; flex-direction: column; flex: 1; }
.who { display: flex; align-items: flex-end; justify-content: space-between; gap: 10mm; margin-bottom: 3.500mm; }
.name { margin: 0; font-size: 27px; line-height: 1.25; font-weight: 700; }
.name small { margin-left: 6px; font-size: 15px; font-weight: 500; color: var(--sub); }
.meta { margin: 0; text-align: right; color: var(--sub); font-size: 12.500px; line-height: 1.55; }
.meta b { color: var(--ink); font-weight: 500; }
.top { display: flex; gap: 4mm; margin-bottom: 3mm; }
.ticket { position: relative; flex: 1; padding: 3.500mm 5mm 3.500mm 24mm; border-radius: 16px; border: 3px solid var(--blue); text-align: center; display: flex; flex-direction: column; justify-content: center; }
.ticket .key { position: absolute; left: 5mm; top: 50%; width: 14mm; margin-top: -7mm; transform: rotate(-18deg); }
.ticket .cap { margin: 0; color: var(--blue-d); font-size: 12px; font-weight: 800; letter-spacing: .3em; }
.code { font: 800 46px/1.15 "Consolas", "SF Mono", "Courier New", monospace; letter-spacing: .26em; padding-left: .26em; color: var(--ink); }
.ticket .once { margin: 0; color: var(--sub); font-size: 11px; }
.qrbox { flex: none; width: 47mm; padding: 2.500mm; border-radius: 16px; border: 1.500px solid #d5deef; text-align: center; background: #fff; }
.qrbox .qr { width: 30mm; height: 30mm; margin: 0 auto 1.500mm; }
.qrbox .qr img, .qrbox .qr canvas { width: 100% !important; height: 100% !important; display: block; }
.qrbox p { margin: 0; font-size: 9.500px; line-height: 1.45; color: var(--sub); word-break: keep-all; overflow-wrap: anywhere; }
.qrbox b { display: block; color: var(--ink); font-size: 11px; }
.notes { margin: 0 0 3.500mm; padding: 2mm 5mm; list-style: none; border-radius: 10px; background: #fff8e6; border: 1px solid #f6dfa1; font-size: 11.500px; line-height: 1.55; color: #5b4a12; }
.notes li { position: relative; padding-left: 1.300em; }
.notes li::before { content: "!"; position: absolute; left: 0; top: 3px; display: grid; place-items: center; width: 12px; height: 12px; border-radius: 50%; background: #e6a700; color: #fff; font-size: 9px; font-weight: 800; line-height: 1; }
h2 { display: flex; align-items: center; gap: 8px; margin: 0 0 2.500mm; font-size: 16px; }
h2::before { content: ""; width: 5px; height: 17px; border-radius: 3px; background: var(--blue); }
h2 small { font-size: 11.500px; font-weight: 500; color: var(--sub); }
.steps { position: relative; list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 3mm; }
.steps::before { content: ""; position: absolute; left: 5.200mm; top: 8mm; bottom: 8mm; border-left: 3px dotted #aac4f7; }
.steps li { position: relative; display: grid; grid-template-columns: 11mm 92mm 1fr; gap: 4mm; align-items: center; }
.num { position: relative; z-index: 1; display: grid; place-items: center; width: 11mm; height: 11mm; border-radius: 50%; background: var(--blue); color: #fff; font-weight: 800; font-size: 20px; box-shadow: 0 0 0 3px #dbe7ff, 0 0 0 6px #fff; }
.steps .pic { border-radius: 10px; overflow: hidden; border: 1.500px solid #d5deef; }
.steps h3 { margin: 0 0 1mm; font-size: 15.500px; line-height: 1.4; }
.steps p { margin: 0; color: #2b3242; font-size: 12px; line-height: 1.65; }
.steps li:last-child::after { content: ""; position: absolute; left: 0; width: 11mm; top: calc(50% + 7mm); bottom: 0; background: #fff; }
.steps p span { display: block; margin-bottom: .6mm; }
.steps b { color: var(--ink); background: linear-gradient(transparent 72%, #dbe7ff 72%); font-weight: 700; }
.foot { margin: auto 15mm 0; padding: 2mm 0 4.500mm; display: flex; justify-content: space-between; align-items: center; color: var(--sub); font-size: 10.500px; border-top: 1px solid var(--line); }
.foot b { color: var(--blue-d); letter-spacing: .04em; }
@media print { html, body { background: #fff; } .page { margin: 0; } }
`;

// QR コードの部品（cdnjs の qrcodejs。読めなかったら QR の欄ごと消す）
const QR_LIB = "https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js";
const SCRIPT = `
function fit(){document.querySelectorAll(".page").forEach(function(p){var b=p.querySelector(".body"),f=p.querySelector(".foot"),z=1;while(z>.8&&f.getBoundingClientRect().bottom>p.getBoundingClientRect().bottom+.5){z-=.02;b.style.zoom=z}})}
var done=false;function go(){if(done)return;done=true;fit();setTimeout(function(){print()},400)}
function noqr(){document.querySelectorAll(".qrbox").forEach(function(e){e.remove()})}
addEventListener("load",function(){
  var s=document.createElement("script");s.src="${QR_LIB}";
  s.onload=function(){try{document.querySelectorAll(".qr").forEach(function(e){new QRCode(e,{text:e.getAttribute("data-url"),width:256,height:256,correctLevel:QRCode.CorrectLevel.M})})}catch(x){noqr()}setTimeout(go,300)};
  s.onerror=function(){noqr();go()};
  document.head.appendChild(s);setTimeout(function(){if(!done){noqr();go()}},4000);
});`;

// name = 案内をもらう人の名前、org = 学校・クラスの名前（絵の中の表示に使う）
export function inviteSheetHtml({ kind = "student", orgName = "", subName = "", items = [], origin = location.origin }) {
  const k = KINDS[kind] || KINDS.student;
  const art = HERO[kind.replace("org", "").toLowerCase()] || HERO.student;
  const url = `${origin}/study/`;
  const host = origin.replace(/^https?:\/\//, "");
  const pages = items.map((it) => {
    const ctx = { url, host, name: it.name, org: orgName, code: it.code };
    // 「開く・ログイン・つなぐ」の 3 つは、だれでも同じ作業なので 1 つにまとめる（絵はログインの画面）
    const raw = k.steps(ctx);
    const merged = [[raw[1][0], raw.slice(0, 3).map((r) => `<span>${r[1]}</span>`).join(""), "login"], ...raw.slice(3)];
    const steps = merged.map(([t, d, mk, extra], i) => `<li><span class="num">${i + 1}</span><div class="pic">${MOCKS[mk]({ ...ctx, ...(extra || {}) })}</div><div><h3>${esc(t)}</h3><p>${d}</p></div></li>`).join("");
    return `
  <section class="page">
    <div class="hero">
      <p class="brand"><span class="mark">SK</span>SK Study</p>
      <h1>${tx("参加のご案内")}</h1><span class="chip">${esc(k.role)}</span>
      <div class="art">${art}</div>
    </div>
    <div class="body">
      <div class="who">
        <p class="name">${esc(it.name)}<small>${tx("さん")}</small></p>
        <p class="meta">${orgName && kind !== "teacher" ? `${esc(k.label)}　<b>${esc(orgName)}</b><br>` : ""}${subName ? `${esc(k.subLabel)}　<b>${esc(subName)}</b>` : ""}</p>
      </div>
      <div class="top">
        <div class="ticket">
          <div class="key">${TICKET_KEY}</div>
          <p class="cap">${tx("参加コード")}</p>
          <div class="code">${esc(it.code)}</div>
          <p class="once">${esc(k.greet)}　${tx("あなた専用 ・ 1 回だけ使えます")}</p>
        </div>
        <div class="qrbox"><div class="qr" data-url="${esc(url)}"></div><p><b>SK Study</b>${tx("スマホ・タブレットは、ここから開けます")}</p></div>
      </div>
      <ul class="notes">${k.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>
      <h2>${tx("参加のしかた")}　<small>${tx("赤いわくのところを押します")}</small></h2>
      <ol class="steps">${steps}</ol>
    </div>
    <div class="foot"><span><b>SK Study</b>　${tx("単語・プリント・クラス")}</span><span>${esc(host)}/study/</span></div>
  </section>`;
  }).join("");
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${tx("SK Study 参加のご案内")}</title><style>${CSS}</style></head><body>${pages}<script>${SCRIPT}</script></body></html>`;
}

// 印刷の画面を開く（ポップアップをさえぎられたら、false）
export function openInviteSheet(opts) {
  const items = (opts.items || []).filter((i) => i && i.code);
  if (!items.length) return false;
  const w = window.open("", "_blank");
  if (!w) return false;
  w.document.open();
  w.document.write(inviteSheetHtml({ ...opts, items }));
  w.document.close();
  return true;
}
