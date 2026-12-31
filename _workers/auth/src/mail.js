// SK Hub Auth（auth.sk-hub.jp）— メール送信（Resend）と、認証メールの文面
//
// ・送信は Resend（https://resend.com/）。_workers/admin/src/invite-mail.js と同じ API（POST https://api.resend.com/emails）
// ・API キーは Cloudflare のシークレット RESEND_API_KEY。値はログ・レスポンス・エラーに出さない
// ・RESEND_API_KEY が未設定のときは fail-closed: mailConfigured(env) が false で、呼び出し側は 503 mail-not-configured を返す
// ・差出人は vars の AUTH_MAIL_FROM（無ければ "SK Hub Systems <noreply@sk-hub.jp>"）。
//   リンクの先頭は vars の AUTH_LINK_BASE（無ければ https://account.sk-hub.jp）
// ・メールの文面は日本語だけ。生のトークンはリンクの中にだけ入れる（ログには出さない）

export const DEFAULT_MAIL_FROM = "SK Hub Systems <noreply@sk-hub.jp>";
export const DEFAULT_LINK_BASE = "https://account.sk-hub.jp";
export const RESEND_ENDPOINT = "https://api.resend.com/emails";

export function mailConfigured(env) {
  return !!(env && typeof env.RESEND_API_KEY === "string" && env.RESEND_API_KEY.trim());
}

export function mailFrom(env) {
  const v = env && typeof env.AUTH_MAIL_FROM === "string" ? env.AUTH_MAIL_FROM.trim() : "";
  return v || DEFAULT_MAIL_FROM;
}

export function linkBase(env) {
  const v = env && typeof env.AUTH_LINK_BASE === "string" ? env.AUTH_LINK_BASE.trim() : "";
  return (v || DEFAULT_LINK_BASE).replace(/\/+$/, "");
}

// 送る。戻り値: { ok: true } | { ok: false, error: "mail-not-configured" | "upstream", status? }
// API キーの値・Resend の応答本文はログにもエラーにも出さない（ステータス番号だけ）
export async function sendAuthMail(env, { to, subject, text, html }) {
  if (!mailConfigured(env)) return { ok: false, error: "mail-not-configured" };
  if (typeof to !== "string" || !to) return { ok: false, error: "invalid-request" };
  let res;
  try {
    res = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: mailFrom(env),
        to: [to],
        subject,
        text,
        html
      })
    });
  } catch (e) {
    return { ok: false, error: "upstream" };
  }
  if (!res.ok) {
    console.error("auth-mail-failed", res.status);
    return { ok: false, error: "upstream", status: res.status };
  }
  return { ok: true };
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// SK's Brand のきまりに合わせた、白地に Navy の文字・Navy の丸いボタンだけのメール（招待メールと同じ考え方）
function mailHtml({ title, heading, paragraphs, link, button, note }) {
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:#ffffff">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff"><tr><td align="center" style="padding:48px 24px 56px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;font-family:'Google Sans Flex','Noto Sans JP','Hiragino Sans','Yu Gothic',Meiryo,sans-serif;font-weight:300;color:#051766">
      <tr><td style="padding:0 0 32px;font-size:20px;font-weight:500">SK</td></tr>
      <tr><td><h1 style="margin:0 0 20px;font-size:26px;font-weight:300;line-height:1.6">${esc(heading)}</h1>
      ${paragraphs.map((p) => `<p style="margin:0 0 20px;font-size:15px;line-height:1.95">${esc(p)}</p>`).join("\n      ")}
      ${link ? `<p style="margin:0 0 28px"><a href="${esc(link)}" style="display:inline-block;padding:14px 28px;border-radius:999px;background:#051766;color:#ffffff;font-size:15px;line-height:1;text-decoration:none">${esc(button)}</a></p>` : ""}
      ${link ? `<p style="margin:0 0 20px;font-size:12px;line-height:1.8;word-break:break-all"><a href="${esc(link)}" style="color:#1d6fb8">${esc(link)}</a></p>` : ""}
      ${note ? `<p style="margin:0 0 20px;font-size:13px;line-height:1.9;color:#52618f">${esc(note)}</p>` : ""}
      </td></tr>
      <tr><td style="padding:24px 0 0;font-size:13px;line-height:1.9;color:#52618f">SK Hub Systems<br><a href="https://sk-hub.jp/" style="color:#1d6fb8">sk-hub.jp</a></td></tr>
    </table>
  </td></tr></table>
</body></html>`;
}

const FOOTER = ["SK Hub Systems", "https://sk-hub.jp/"];

// メールアドレスの確認（サインアップ・再送）
export function buildVerifyEmailMail({ link }) {
  const subject = "[SK Hub] メールアドレスの確認";
  const text = [
    "SK Hub ID のメールアドレスの確認です。",
    "",
    "下のリンクを開くと、メールアドレスの確認が完了します（24 時間で期限切れになります）。",
    "",
    link,
    "",
    "心当たりがないときは、このメールを破棄してください。",
    "",
    ...FOOTER
  ].join("\n");
  const html = mailHtml({
    title: subject,
    heading: "メールアドレスを確認してください",
    paragraphs: [
      "SK Hub ID のメールアドレスの確認です。",
      "下の「メールアドレスを確認する」を押すと、確認が完了します（24 時間で期限切れになります）。"
    ],
    link,
    button: "メールアドレスを確認する",
    note: "心当たりがないときは、このメールを破棄してください。"
  });
  return { subject, text, html };
}

// パスワードの再設定
export function buildPasswordResetMail({ link }) {
  const subject = "[SK Hub] パスワードの再設定";
  const text = [
    "SK Hub ID のパスワードの再設定です。",
    "",
    "下のリンクを開いて、新しいパスワードを設定してください（1 時間で期限切れになります）。",
    "",
    link,
    "",
    "このメールに心当たりがないときは、何もしないでください。パスワードは変わりません。",
    "",
    ...FOOTER
  ].join("\n");
  const html = mailHtml({
    title: subject,
    heading: "パスワードを再設定します",
    paragraphs: [
      "SK Hub ID のパスワードの再設定です。",
      "下の「パスワードを再設定する」を押して、新しいパスワードを設定してください（1 時間で期限切れになります）。"
    ],
    link,
    button: "パスワードを再設定する",
    note: "このメールに心当たりがないときは、何もしないでください。パスワードは変わりません。"
  });
  return { subject, text, html };
}

// メールアドレスの変更（新しいアドレスへ送る確認メール）
export function buildChangeEmailMail({ link }) {
  const subject = "[SK Hub] メールアドレスの変更の確認";
  const text = [
    "SK Hub ID のメールアドレスを、このアドレスに変更します。",
    "",
    "下のリンクを開くと、変更が確定します（24 時間で期限切れになります）。",
    "",
    link,
    "",
    "心当たりがないときは、このメールを破棄してください。メールアドレスは変わりません。",
    "",
    ...FOOTER
  ].join("\n");
  const html = mailHtml({
    title: subject,
    heading: "メールアドレスの変更を確認してください",
    paragraphs: [
      "SK Hub ID のメールアドレスを、このアドレスに変更します。",
      "下の「変更を確定する」を押すと、変更が確定します（24 時間で期限切れになります）。"
    ],
    link,
    button: "変更を確定する",
    note: "心当たりがないときは、このメールを破棄してください。メールアドレスは変わりません。"
  });
  return { subject, text, html };
}

// 「このメールはもう登録されている」というお知らせ（サインアップで既存のメールが来たとき。列挙防止のため応答は新規と同じ）
export function buildAccountExistsMail({ link }) {
  const subject = "[SK Hub] SK Hub ID の登録について";
  const text = [
    "このメールアドレスは、すでに SK Hub ID として登録されています。",
    "",
    "パスワードを忘れたときは、次のページから再設定できます。",
    link,
    "",
    "心当たりがないときは、このメールを破棄してください。",
    "",
    ...FOOTER
  ].join("\n");
  const html = mailHtml({
    title: subject,
    heading: "すでに登録されています",
    paragraphs: [
      "このメールアドレスは、すでに SK Hub ID として登録されています。",
      "パスワードを忘れたときは、下の「パスワードを再設定する」から再設定できます。"
    ],
    link,
    button: "パスワードを再設定する",
    note: "心当たりがないときは、このメールを破棄してください。"
  });
  return { subject, text, html };
}
