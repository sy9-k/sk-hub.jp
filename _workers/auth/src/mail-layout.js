// SK Hub システムメールの共通レイアウト（A案: 現行進化・クリーンカード）
//   ・_workers/auth/src/mail.js（認証メール 4 通）と _workers/admin/src/invite-mail.js（招待メール 1 通）で共有する
//   ・SK's Brand / Sky Gureum の 8 色だけ: Navy #051766・White #ffffff・Sky #c3e1f5・Wash #e1eff9・Link #1d6fb8・Mute #52618f・Line #d5deee
//   ・table レイアウト＋インライン CSS のみ（flex/grid・影・グラデーションなし）。画像は SK 公式アイコン（PNG）だけ
//   ・ことば: です・ます、短く、やさしく、次にすることを伝える。押すところは「」で。日本語と英数字のあいだは半角スペース
//   ・渡された文字は必ず mailEsc で逃がす（件名・見出し・本文・URL・注意書きを含む）

export const MAIL_COLORS = {
  navy: "#051766",
  white: "#ffffff",
  sky: "#c3e1f5",
  wash: "#e1eff9",
  link: "#1d6fb8",
  mute: "#52618f",
  line: "#d5deee"
};

export const MAIL_FONT = "'Google Sans Flex','Noto Sans JP','Hiragino Sans','Hiragino Kaku Gothic ProN','Yu Gothic UI','Yu Gothic',Meiryo,sans-serif";
export const MAIL_ICON_URL = "https://sk-hub.jp/assets/apple-touch-icon.png";
export const SK_HUB_URL = "https://sk-hub.jp/";
export const MAIL_CARD_RADIUS = "24px";
export const MAIL_ICON_RADIUS = "22.4%";

export const mailEsc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ヘッダー: 公式アイコン 40px ＋「SK」、右に小さくラベル（認証メールは SK HUB ID / 招待メールは INVITE）
export function mailHeaderRow({ label = "SK HUB ID" } = {}) {
  const c = MAIL_COLORS;
  return `<tr><td class="sk-pad" style="padding:0 0 32px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
          <td width="52" valign="middle"><img src="${MAIL_ICON_URL}" width="40" height="40" alt="SK" style="display:block;border:0;border-radius:${MAIL_ICON_RADIUS}"></td>
          <td valign="middle" style="font-size:20px;font-weight:500;line-height:1.4;color:${c.navy}">SK</td>
          <td valign="middle" align="right" style="font-size:11.5px;font-weight:400;letter-spacing:.1em;color:${c.mute}">${mailEsc(label)}</td>
        </tr></table>
      </td></tr>`;
}

// フッター: 1px の区切り線 → SK Hub Systems ／ sk-hub.jp ／ 補足行 → 短い英語併記
export function mailFooterRows({ lines = [], en = "" } = {}) {
  const c = MAIL_COLORS;
  const extra = lines.map((l) => `<br>${mailEsc(l)}`).join("");
  const enBlock = en ? `\n        <p lang="en" style="margin:14px 0 0;font-size:12px;font-weight:300;line-height:1.8;color:${c.mute}">${mailEsc(en)}</p>` : "";
  return `<tr><td style="padding:40px 0 0"><div style="height:1px;line-height:1px;font-size:1px;background:${c.line}">&nbsp;</div></td></tr>
      <tr><td style="padding:24px 0 0;font-size:13px;font-weight:300;line-height:1.9;color:${c.mute}">
        SK Hub Systems<br>
        <a href="${SK_HUB_URL}" style="color:${c.link};text-decoration:underline">sk-hub.jp</a>${extra}${enBlock}
      </td></tr>`;
}

// メール 1 通分の外枠を組み立てる。headingHtml / bodyHtml / rows は呼び出し側で mailEsc 済みの HTML を渡す
export function mailDocument({ title, preheader = "", label = "SK HUB ID", headingHtml = "", bodyHtml = "", rows = "", footer = {} }) {
  const c = MAIL_COLORS;
  const pre = preheader
    ? `\n  <div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px">${mailEsc(preheader)}</div>`
    : "";
  const heading = headingHtml
    ? `<h1 class="sk-h1" style="margin:0 0 20px;font-size:28px;font-weight:300;line-height:1.6;color:${c.navy}">${headingHtml}</h1>\n        `
    : "";
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${mailEsc(title)}</title>
<style>@media (max-width:520px){.sk-pad{padding-left:20px!important;padding-right:20px!important}.sk-h1{font-size:24px!important}}</style></head>
<body style="margin:0;padding:0;background:${c.white};font-family:${MAIL_FONT};font-weight:300;color:${c.navy}">${pre}
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${c.white}"><tr><td align="center" class="sk-pad" style="padding:40px 24px 48px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;font-family:${MAIL_FONT};font-weight:300;color:${c.navy}">
      ${mailHeaderRow({ label })}
      <tr><td>${heading}${bodyHtml}</td></tr>
      ${rows}
      ${mailFooterRows(footer)}
    </table>
  </td></tr></table>
</body></html>`;
}

// 水色（Wash #e1eff9・角丸 24px・影なし）のアクションカード
//   有効期限 → Navy の丸ボタン → 1px の線 → 注意書き を 1 枚に集約する。
//   expiresText が無いメール（登録済みのお知らせ）は期限ブロックを省略する
export function mailActionCard({ expiresLabel = "有効期限", expiresText = "", href = "", button = "", note = [] } = {}) {
  const c = MAIL_COLORS;
  const noteLines = (Array.isArray(note) ? note : [note]).filter(Boolean);
  const expiry = expiresText
    ? `\n                  <tr><td style="padding:0 0 4px;font-size:12px;font-weight:500;letter-spacing:.08em;color:${c.mute}">${mailEsc(expiresLabel)}</td></tr>
                  <tr><td style="padding:0 0 20px;font-size:17px;font-weight:500;line-height:1.5;color:${c.navy}">${mailEsc(expiresText)}</td></tr>`
    : "";
  const btn = href && button
    ? `\n                  <tr><td style="padding:0 0 20px"><a href="${mailEsc(href)}" style="display:inline-block;padding:15px 30px;border-radius:999px;background:${c.navy};color:${c.white};font-size:15px;font-weight:400;line-height:1;text-decoration:none">${mailEsc(button)}</a></td></tr>`
    : "";
  const noteBlock = noteLines.length
    ? `\n                  <tr><td style="padding:18px 0 0;border-top:1px solid ${c.line};font-size:13px;font-weight:300;line-height:1.9;color:${c.mute}">${noteLines.map(mailEsc).join("<br>")}</td></tr>`
    : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${c.wash};border-radius:${MAIL_CARD_RADIUS}">
              <tr><td style="padding:24px 24px 22px">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${expiry}${btn}${noteBlock}
                </table>
              </td></tr>
            </table>`;
}

// カードの下: 「ボタンが開けないときは、下の URL をブラウザに貼り付けてください。」＋リンク
export function mailFallbackLink({ href }) {
  const c = MAIL_COLORS;
  return `<tr><td style="padding:24px 0 0">
            <p style="margin:0 0 6px;font-size:12.5px;font-weight:300;line-height:1.8;color:${c.mute}">ボタンが開けないときは、下の URL をブラウザに貼り付けてください。</p>
            <p style="margin:0;font-size:12px;font-weight:300;line-height:1.8;word-break:break-all"><a href="${mailEsc(href)}" style="color:${c.link}">${mailEsc(href)}</a></p>
          </td></tr>`;
}
