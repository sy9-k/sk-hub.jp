// SK Hub Auth（auth.sk-hub.jp）— メール送信（Resend）と、認証メールの文面
//
// ・送信は Resend（https://resend.com/）。_workers/admin/src/invite-mail.js と同じ API（POST https://api.resend.com/emails）
// ・API キーは Cloudflare のシークレット RESEND_API_KEY。値はログ・レスポンス・エラーに出さない
// ・RESEND_API_KEY が未設定のときは fail-closed: mailConfigured(env) が false で、呼び出し側は 503 mail-not-configured を返す
// ・差出人は vars の AUTH_MAIL_FROM（無ければ "SK Hub Systems <noreply@sk-hub.jp>"）。
//   リンクの先頭は vars の AUTH_LINK_BASE（無ければ https://account.sk-hub.jp）
// ・メールの文面は日本語だけ。生のトークンはリンクの中にだけ入れる（ログには出さない）
// ・HTML は A 案（現行進化・クリーンカード）。共通レイアウトは ./mail-layout.js（招待メール _workers/admin/src/invite-mail.js と共有）

import { MAIL_COLORS, mailEsc as esc, mailDocument, mailActionCard, mailFallbackLink } from "./mail-layout.js";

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

// A 案（現行進化・クリーンカード）の認証メール HTML
//   ・白地に、細い見出し＋短い本文、Wash #e1eff9 の角丸 24px カードに「有効期限 → 丸ボタン → 1px 線 → 注意書き」を 1 枚で集約
//   ・期限が無いメール（登録済みのお知らせ）は expires を渡さず、期限ブロックを省略する
//   ・文字はすべて esc（mailEsc）を通す。見た目だけを変え、件名・text 版は呼び出し側のまま
function mailHtml({ title, preheader, heading, paragraphs, link, button, note, expires, footerEn }) {
  const c = MAIL_COLORS;
  // 既存の段落は日本語の続き文なので、見出しの下で 1 つの本文としてつなげる（モックアップ A と同じ見え方）
  const bodyHtml = `<p style="margin:0 0 26px;font-size:16px;font-weight:300;line-height:1.95;color:${c.navy}">${esc(paragraphs.join(""))}</p>`;
  const noteLines = Array.isArray(note) ? note : note ? [note] : [];
  const cardRow = link
    ? `<tr><td>${mailActionCard({ expiresText: expires || "", href: link, button, note: noteLines })}</td></tr>`
    : "";
  const fallbackRow = link ? mailFallbackLink({ href: link }) : "";
  return mailDocument({
    title,
    preheader,
    label: "SK HUB ID",
    headingHtml: esc(heading),
    bodyHtml,
    rows: [cardRow, fallbackRow].filter(Boolean).join("\n      "),
    footer: { en: footerEn || "" }
  });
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
    preheader: "SK Hub ID のメールアドレスの確認です。24 時間で期限切れになります。",
    heading: "メールアドレスを確認してください",
    paragraphs: [
      "SK Hub ID のメールアドレスの確認です。",
      "下の「メールアドレスを確認する」を押すと、確認が完了します（24 時間で期限切れになります）。"
    ],
    link,
    button: "メールアドレスを確認する",
    note: "心当たりがないときは、このメールを破棄してください。",
    expires: "24 時間で期限切れになります。",
    footerEn: "A verification link was requested for your SK Hub ID. This link expires in 24 hours. If you didn't request this, you can safely ignore this email."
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
    preheader: "SK Hub ID のパスワードの再設定です。1 時間で期限切れになります。",
    heading: "パスワードを再設定します",
    paragraphs: [
      "SK Hub ID のパスワードの再設定です。",
      "下の「パスワードを再設定する」を押して、新しいパスワードを設定してください（1 時間で期限切れになります）。"
    ],
    link,
    button: "パスワードを再設定する",
    note: ["このメールに心当たりがないときは、何もしないでください。", "パスワードは変わりません。"],
    expires: "1 時間で期限切れになります。",
    footerEn: "A password reset was requested for your SK Hub ID. This link expires in 1 hour. If you didn't request this, you can safely ignore this email."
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
    preheader: "SK Hub ID のメールアドレスの変更の確認です。24 時間で期限切れになります。",
    heading: "メールアドレスの変更を確認してください",
    paragraphs: [
      "SK Hub ID のメールアドレスを、このアドレスに変更します。",
      "下の「変更を確定する」を押すと、変更が確定します（24 時間で期限切れになります）。"
    ],
    link,
    button: "変更を確定する",
    note: ["心当たりがないときは、このメールを破棄してください。", "メールアドレスは変わりません。"],
    expires: "24 時間で期限切れになります。",
    footerEn: "An email change was requested for your SK Hub ID. This link expires in 24 hours. If you didn't request this, you can safely ignore this email."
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
    preheader: "このメールアドレスは、すでに SK Hub ID として登録されています。",
    heading: "すでに登録されています",
    paragraphs: [
      "このメールアドレスは、すでに SK Hub ID として登録されています。",
      "パスワードを忘れたときは、下の「パスワードを再設定する」から再設定できます。"
    ],
    link,
    button: "パスワードを再設定する",
    note: "心当たりがないときは、このメールを破棄してください。",
    expires: "",
    footerEn: "An account already exists for this email address. You can reset your password from the link above. If you didn't request this, you can safely ignore this email."
  });
  return { subject, text, html };
}
