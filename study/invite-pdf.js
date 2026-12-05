// 参加コードの案内 PDF（SK Study）。コードを渡すときに、コードの入れ方の説明といっしょに 1 人 1 枚で出す
//   ブラウザの印刷の画面を開く（送信先を「PDF に保存」にすると PDF になる）。パソコンの印刷でも、そのまま配れる
//   kind: student（生徒のクラスのコード）/ teacher（学校の先生のコード）/ admin（総合管理者のコード）/ orgStudent・orgTeacher（学校の名簿のユーザーのコード。組織モデル）
//   items: [{ name, code }]（1 人 1 ページ）
//   手順には、実際の SK Study の画面（/study/guide/ の画像。スマホの枠に入れ、押すところに赤いわくをつける）をつける。画像には、個人の名前・メール・学校名を入れない
import { tx, lang } from "./i18n.js";
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- 手順の画面（実際の SK Study の画面。/study/guide/ の画像。個人の名前・メールなどは入っていない） ----------
//   絵の上の赤いわくは、画像の中の位置 [x, y, 幅, 高さ, ラベル]（画像の大きさは SIZE）
const SIZE = { login: [390, 844] };
const DEF_SIZE = [342, 740];
const PHONE = (origin, img, hls) => {
  const [W, H] = SIZE[img] || DEF_SIZE;
  const POS = { a: ["-100%", "calc(-100% - 5px)", 0, -4], b: ["-100%", "0", 0, 6], r: ["0", "-50%", 8, 0.5], i: ["-100%", "-50%", -8, 0.5] };   // ラベルの置き場所（a 上・b 下・r 右・i わくの中の右）
  const boxes = hls.map(([x, y, w, h, label, pos = "b"]) => {
    const [tX, tY, dx, k] = POS[pos];
    const lx = pos === "r" ? x + w + dx : x + w + dx - 4, ly = pos === "a" ? y + k : pos === "b" ? y + h + k : y + h * k;
    return `<i class="hl" style="left:${(x - 4) / W * 100}%;top:${(y - 4) / H * 100}%;width:${(w + 8) / W * 100}%;height:${(h + 8) / H * 100}%"></i>${label ? `<em class="hlt" style="left:${lx / W * 100}%;top:${ly / H * 100}%;transform:translate(${tX},${tY})">${esc(label)}</em>` : ""}`;
  }).join("");
  return `<div class="ph"><div class="scr"><img src="${esc(origin)}/study/guide/${img}.jpg" alt="">${boxes}</div></div>`;
};
const PUSH = () => tx("押す");
// 手順は [見出し, 説明, 画像の名前, 赤いわく]。説明の <b> は強調（ここで書いた文字だけ。名前などの入力は esc を通す）
const ST = {
  login: (who) => [tx("ログインする"), `<span>${tx("SK Hub Systems アカウントで入ります。招待制です。開けないときは{who}へ。", { who })}</span><span>${tx("初めてのときだけ。画面の案内どおりに接続します。")}</span>`, "login", [[44, 493, 302, 40, PUSH(), "b"]]],
  menu: () => [tx("メニューを開く"), tx("左上の<b>「≡」</b>を押して、<b>「アカウント」</b>を開きます。"), "menu", [[0, 528, 286, 48, PUSH(), "i"]]],
  school: () => [tx("「学校のコード」を押す"), tx("<b>「コードを入れる」</b>の中の<b>「学校のコード」</b>を押します。"), "acct-code", [[36, 330, 141, 36, PUSH(), "r"]]],
  klass: () => [tx("「クラスの参加コード」を押す"), tx("<b>「コードを入れる」</b>の中の<b>「クラスの参加コード」</b>を押します。"), "acct-code", [[36, 374, 243, 36, PUSH(), "a"]]],
  admin: () => [tx("「総合管理者のコード」を押す"), tx("<b>「コードを入れる」</b>の中の<b>「総合管理者のコード」</b>を押します。"), "acct-code", [[36, 418, 185, 36, PUSH(), "r"]]],
  dlg: (title, desc, img) => [title, desc, img, [[64, 385, 214, 55, tx("入れる"), "a"], [204, 464, 90, 36, PUSH(), "b"]]],
  profile: (title, desc, row) => [title, desc, "profiles", [[48, row, 246, 48]]]
};
const KINDS = {
  student: {
    role: tx("生徒として参加"), greet: tx("さあ、クラスに参加しよう！"),
    steps: () => [ST.login(tx("先生")), ST.menu(), ST.klass(), ST.dlg(tx("コードを入れて参加"), tx("上のコードを入れて<b>「確かめる」</b>→<b>「参加する」</b>を押せば完了です。"), "dlg-class")],
    notes: [tx("このコードは、あなた専用です。ほかの人に教えないでください。"), tx("コードは 1 回だけ使えます。参加したあとは、左上のアカウントの欄から、個人とクラスのプロファイルを切り替えられます。")]
  },
  teacher: {
    role: tx("先生として参加"), greet: tx("学校の先生として、はじめよう！"),
    steps: (c) => [ST.login(tx("総合管理者")), ST.menu(), ST.admin(), ST.dlg(tx("コードを入れる"), tx("上のコードを入れて<b>「確かめる」</b>→<b>「このコードを使う」</b>を押します。"), "dlg-staff"), ST.profile(tx("先生のプロファイルで入る"), tx("左上のアカウントの欄を押し、<b>先生のプロファイル</b>を選びます。クラスを作って配信できます。"), 299)],
    notes: [tx("このコードは、あなた専用です。ほかの人に教えないでください。"), tx("コードは 1 回だけ使えます。先生のプロファイルは、個人のプロファイルとは教材・学習の記録が別になります。")]
  },
  // 学校のユーザー（組織モデル。学校の名簿のコード）。生徒・先生とも、学校に入ると、クラスは学校の側で紐づけられる
  orgStudent: {
    role: tx("生徒として参加"), greet: tx("さあ、学校に参加しよう！"),
    steps: () => [ST.login(tx("先生")), ST.menu(), ST.school(), ST.dlg(tx("コードを入れて参加"), tx("上のコードを入れて<b>「確かめる」</b>→<b>「参加する」</b>を押せば完了です。クラスは、学校の先生が決めて、自動で入ります。"), "dlg-school")],
    notes: [tx("このコードは、あなた専用です。ほかの人に教えないでください。"), tx("コードは 1 回だけ使えます。クラスに入るのに、コードは要りません（学校の先生が、あなたをクラスに入れます）。")]
  },
  orgTeacher: {
    role: tx("先生として参加"), greet: tx("学校の先生として、はじめよう！"),
    steps: () => [ST.login(tx("総合管理者")), ST.menu(), ST.school(), ST.dlg(tx("コードを入れて参加"), tx("上のコードを入れて<b>「確かめる」</b>→<b>「参加する」</b>を押せば完了です。担任のクラスは、総合管理者が紐づけます（自分でも、クラスを作れます）。"), "dlg-school")],
    notes: [tx("このコードは、あなた専用です。ほかの人に教えないでください。"), tx("コードは 1 回だけ使えます。")]
  },
  admin: {
    role: tx("総合管理者として参加"), greet: tx("学校をまとめる総合管理者へ！"),
    steps: () => [ST.login("SK"), ST.menu(), ST.admin(), ST.dlg(tx("コードを入れる"), tx("上のコードを入れて<b>「確かめる」</b>→<b>「このコードを使う」</b>を押します。"), "dlg-staff"), ST.profile(tx("総合管理者のプロファイルで入る"), tx("左上のアカウントの欄を押し、<b>総合管理者のプロファイル</b>を選びます。学校を作って先生にコードを配れます。"), 395)],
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
.head { flex: none; display: flex; justify-content: space-between; align-items: flex-start; padding: 9mm 15mm 0; }
.tag { display: inline-block; margin: 0 0 2.500mm; padding: 1px 12px; border: 1.500px solid var(--ink); border-radius: 4px; font-size: 11.500px; font-weight: 700; }
.head small { display: block; font: 800 15px/1.2 "M PLUS 1", "Noto Sans JP", sans-serif; letter-spacing: .08em; color: #000; }
.head h1 { margin: 0; font-size: 34px; line-height: 1.25; letter-spacing: .03em; }
.logo { display: flex; align-items: center; gap: 8px; margin-top: 1mm; font: 800 20px/1 "M PLUS 1", "Noto Sans JP", sans-serif; letter-spacing: .03em; color: #000; }
.logo img { width: 15mm; height: 15mm; border-radius: 4mm; }
.body { padding: 3mm 15mm 0; display: flex; flex-direction: column; flex: 1; }
.who { margin: 0 0 3.500mm; font-size: 14px; color: var(--sub); }
.who b { font-size: 24px; color: var(--ink); font-weight: 700; margin-right: 4px; }
.who span { margin-left: 8mm; }
.who span { font-weight: 600; color: var(--ink); }
h2 { margin: 0 0 3mm; font-size: 21px; line-height: 1.3; }
h2 small { margin-left: 10px; font-size: 12px; font-weight: 500; color: var(--sub); }
.steps { list-style: none; margin: 0; padding: 0; display: grid; gap: 4mm 6mm; flex: 1; align-content: start; }
.st { position: relative; min-width: 0; }
.st:not(:last-child)::after { content: ""; position: absolute; right: -4.200mm; top: 52%; border-left: 5px solid var(--blue); border-top: 5px solid transparent; border-bottom: 5px solid transparent; }
.st .hd { display: flex; align-items: flex-start; gap: 6px; margin-bottom: 2mm; min-height: 14mm; }
.num { flex: none; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; border: 2px solid var(--blue); color: var(--blue-d); font-weight: 800; font-size: 12px; }
.st h3 { margin: 0; font-size: 12.500px; line-height: 1.35; padding-top: 1px; }
.ph { width: 100%; max-width: 40mm; margin: 0 auto; padding: 1.200mm; border-radius: 6mm; background: #1f2937; box-shadow: 0 1px 4px rgba(15, 23, 42, .25); }
.ph .scr { position: relative; border-radius: 4.800mm; overflow: hidden; background: #fff; }
.ph img { display: block; width: 100%; height: auto; }
.hl { position: absolute; border: 2px dashed #ef4444; border-radius: 9px; background: rgba(239, 68, 68, .09); }
.hlt { position: absolute; font-style: normal; padding: 2px 7px; border-radius: 999px; background: #ef4444; color: #fff; font-size: 9px; line-height: 1.3; font-weight: 700; white-space: nowrap; }
.st p { margin: 2mm 0 0; color: #2b3242; font-size: 11px; line-height: 1.6; }
.st p span { display: block; margin-bottom: 1mm; }
.st b { color: var(--ink); background: linear-gradient(transparent 72%, #dbe7ff 72%); font-weight: 700; }
.faq { align-self: stretch; padding: 3mm 5mm; border-radius: 12px; background: #f1f6ff; margin: 4mm 0 5mm; }
.faq h3 { margin: 0 0 1.500mm; font-size: 14px; color: var(--blue-d); }
.faq ul { margin: 0; padding: 0; list-style: none; font-size: 11.500px; line-height: 1.6; }
.faq li { position: relative; padding-left: 1.300em; margin-bottom: 1mm; }
.faq li::before { content: "!"; position: absolute; left: 0; top: 4px; display: grid; place-items: center; width: 12px; height: 12px; border-radius: 50%; background: var(--blue); color: #fff; font-size: 9px; font-weight: 800; line-height: 1; }
.band { flex: none; margin-top: auto; display: flex; align-items: center; gap: 7mm; padding: 8mm 15mm 4mm; background: linear-gradient(180deg, #2f6df0, #1f56d6); color: #fff; position: relative; }
.band .side { flex: none; width: 34mm; text-align: center; }
.band .qr { width: 32mm; height: 32mm; padding: 1.500mm; margin: 0 auto 1.500mm; background: #fff; border-radius: 6px; }
.band .qr img, .band .qr canvas { width: 100% !important; height: 100% !important; display: block; }
.band .side p { margin: 0; font-size: 9px; line-height: 1.4; word-break: keep-all; overflow-wrap: anywhere; color: #dbe7ff; }
.band .main { flex: 1; }
.band h2 { margin: 0 0 2.500mm; font-size: 19px; color: #fff; letter-spacing: .05em; }
.codebox { padding: 2mm 4mm 2.200mm; border-radius: 12px; background: #fff; border: 3px solid #fff; text-align: center; box-shadow: 0 0 0 2px rgba(255,255,255,.35); }
.code { font: 800 54px/1.15 "Consolas", "SF Mono", "Courier New", monospace; letter-spacing: .26em; padding-left: .26em; color: var(--blue-d); }
.band .once { margin: 2.500mm 0 0; font-size: 12.500px; color: #eaf1ff; text-align: center; }
.band .foot { position: absolute; left: 15mm; right: 15mm; bottom: 1.800mm; display: flex; justify-content: space-between; font-size: 9px; color: #bcd2fb; }
.band { padding-bottom: 9mm; }
@media print { html, body { background: #fff; } .page { margin: 0; } }
`;

// QR コードの部品（cdnjs の qrcodejs。読めなかったら QR の欄ごと消す）
const QR_LIB = "https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js";
const SCRIPT = `
function fit(){document.querySelectorAll(".page").forEach(function(p){var b=p.querySelector(".body"),f=p.querySelector(".band"),z=1;while(z>.8&&f.getBoundingClientRect().bottom>p.getBoundingClientRect().bottom+.5){z-=.02;b.style.zoom=z}})}
var done=false;function go(){if(done)return;done=true;(document.fonts?document.fonts.ready:Promise.resolve()).then(function(){fit();setTimeout(function(){print()},400)})}
function noqr(){document.querySelectorAll(".band .side").forEach(function(e){e.remove()})}
addEventListener("load",function(){
  var s=document.createElement("script");s.src="${QR_LIB}";
  s.onload=function(){try{document.querySelectorAll(".qr").forEach(function(e){new QRCode(e,{text:e.getAttribute("data-url"),width:256,height:256,correctLevel:QRCode.CorrectLevel.M})})}catch(x){noqr()}setTimeout(go,300)};
  s.onerror=function(){noqr();go()};
  document.head.appendChild(s);setTimeout(function(){if(!done){noqr();go()}},4000);
});`;

// name = 案内をもらう人の名前、org = 学校・クラスの名前（絵の中の表示に使う）
export function inviteSheetHtml({ kind = "student", orgName = "", items = [], origin = location.origin }) {
  const k = KINDS[kind] || KINDS.student;
  origin = origin.replace("//admin.", "//");   // 管理サイト（admin.sk-hub.jp）から出しても、案内の URL・QR・画像は公開のサイトのものにする
  const url = `${origin}/study/`;
  const icon = `${origin}/study/ico/icon-192.png`;
  const host = origin.replace(/^https?:\/\//, "");
  const pages = items.map((it) => {
    const org = it.org != null ? it.org : orgName;   // 1 人ごとに組織名を変えられる（学校ごとの先生など）
    const ctx = { url, host, name: it.name, org, code: it.code };
    // 「開く・ログイン・つなぐ」の 3 つは、だれでも同じ作業なので 1 つにまとめる（絵はログインの画面）
    const list = k.steps(ctx);
    const cells = list.map(([t, d, img, hls], i) => `<li class="st"><div class="hd"><span class="num">${i + 1}</span><h3>${esc(t)}</h3></div>${PHONE(origin, img, hls)}<p>${d}</p></li>`);
    const notes = `<ul>${k.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`;
    return `
  <section class="page">
    <div class="head">
      <div><p class="tag">${esc(k.role)}</p><small>SK Study</small><h1>${tx("参加のご案内")}</h1></div>
      <div class="logo"><img src="${esc(icon)}" alt="">SK Study</div>
    </div>
    <div class="body">
      <p class="who"><b>${esc(it.name)}</b>${tx("さん")}${org ? `<span>${esc(org)}</span>` : ""}</p>
      <h2>${tx("参加のしかた")}<small>${tx("赤いわくのところを押します")}</small></h2>
      <ol class="steps" style="grid-template-columns:repeat(${list.length},1fr)">${cells.join("")}</ol>
      <div class="faq"><h3>${tx("ご注意")}</h3>${notes}</div>
    </div>
    <div class="band">
      <div class="side"><div class="qr" data-url="${esc(url)}"></div><p>${tx("スマホ・タブレットは、ここから開けます")}</p></div>
      <div class="main">
        <h2>${tx("参加コードはこちら")}</h2>
        <div class="codebox"><div class="code">${esc(it.code)}</div></div>
        <p class="once">${esc(k.greet)}　${tx("あなた専用 ・ 1 回だけ使えます")}</p>
      </div>
      <div class="foot"><span>SK Study　${tx("単語・プリント・クラス")}</span><span>${esc(host)}/study/</span></div>
    </div>
  </section>`;
  }).join("");
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=M+PLUS+1:wght@800&amp;text=SK%20Study&amp;display=block"><title>${tx("SK Study 参加のご案内")}</title><style>${CSS}</style></head><body>${pages}<script>${SCRIPT}</script></body></html>`;
}

// 画像を、PDF の中に埋め込める形（data URL）にする。別のサイトから出すとき・Service Worker・読み込みの待ち時間に左右されず、印刷の前に必ず揃う
async function toDataUrl(url) {
  const res = await fetch(url, { mode: "cors" });
  if (!res.ok) throw new Error(String(res.status));
  const blob = await res.blob();
  return new Promise((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.onerror = reject; fr.readAsDataURL(blob); });
}
async function embedImages(html) {
  const urls = [...new Set([...html.matchAll(/src="(https?:\/\/[^"]+\.(?:jpg|png))"/g)].map((m) => m[1]))];
  const got = await Promise.all(urls.map((u) => toDataUrl(u).then((d) => [u, d]).catch(() => null)));   // 読めなかった画像は、そのまま（アドレスで読む）
  for (const g of got) if (g) html = html.split(`src="${g[0]}"`).join(`src="${g[1]}"`);
  return html;
}

// 印刷の画面を開く（ポップアップをさえぎられたら、false）。ボタンを押した直後に窓を開き、画像をそろえてから中身を書く
export function openInviteSheet(opts) {
  const items = (opts.items || []).filter((i) => i && i.code);
  if (!items.length) return false;
  const w = window.open("", "_blank");
  if (!w) return false;
  w.document.open();
  w.document.write(`<!doctype html><meta charset="utf-8"><title>${esc(tx("SK Study 参加のご案内"))}</title><p style="font:14px sans-serif;color:#5b6475;padding:24px">${esc(tx("案内を作っています…"))}</p>`);
  w.document.close();
  embedImages(inviteSheetHtml({ ...opts, items })).then((html) => {
    if (w.closed) return;
    w.document.open();
    w.document.write(html);
    w.document.close();
  });
  return true;
}
