// 招待のメール（POST admin.sk-hub.jp/api/invite-mail）。管理画面の「招待と早期アクセス」（admin/invites/）が呼ぶ
//   受け取るもの: Authorization: Bearer <Firebase の ID トークン>、本文 { email }
//   ・開発者かどうかは、そのトークンで Firestore の config/developers を読めるかで確かめる（ルールで、登録された本人だけが読める）。
//     トークンが本物かどうかも Firestore が確かめるので、ここで署名を調べなくてよい
//   ・送るのは、hub_invites/{email} に招待があるときだけ（招待のプロダクトを、そのまま本文に入れる）。ほかのアドレスには送れない
//   ・送るのは Resend（https://resend.com/）。API キーは Worker のシークレット RESEND_API_KEY（手順は ../README.md）
//   ・送れたら { ok: true }。送った日時（hub_invites の mailedAt）は、管理画面が入れる
//
// dual verify（Step 2）: Authorization が新 Auth（auth.sk-hub.jp）の ES256 アクセストークンなら
//   _workers/auth/src/verify.js の verifyAnyToken で確かめる。Firebase の ID トークン（RS256）は今までどおり
//   Firestore を本人のトークンで読んで確かめる（config/developers が読めるか）。
//   新 Auth のトークンでは Firestore を読めないので、developers 判定を新 API（Step 5）に移すまでは
//   本人確認ができても 403 not-developer で止める（dual verify の設計書 9.2）。
import { verifyAnyToken, peekHeader } from "../../auth/src/verify.js";

const PROJECT = "y-filter-systems";
const FIRESTORE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const EMAIL_RE = /^[^\s@/]{1,64}@[^\s@/]{1,190}\.[^\s@/]{2,}$/;

const PRODUCTS = {
  study: { name: "SK Study", url: "https://sk-hub.jp/study/", what: "単語カード・小テスト・プリント・クラスで学習するアプリ" },
  office: { name: "SK Office", url: "https://office.sk-hub.jp/", what: "文書・表・プレゼンテーションを作るアプリ（Doc・Sheet・Slide）" },
  yfilter: { name: "Y-FILTER.", url: "https://sk-hub.jp/y-filter/", what: "有害なサイトのブロックや利用時間の管理ができるブラウザフィルター" }
};

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" }
});

const readDoc = (path, token) => fetch(`${FIRESTORE}/${path}`, { headers: { Authorization: `Bearer ${token}` } });

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// 招待のプロダクト（Firestore の REST の形）→ ["study", "office"]
function productsOf(doc) {
  const values = doc && doc.fields && doc.fields.products && doc.fields.products.arrayValue && doc.fields.products.arrayValue.values || [];
  const list = values.map((v) => v.stringValue).filter(Boolean);
  if (list.includes("*")) return Object.keys(PRODUCTS);
  return list.filter((p) => PRODUCTS[p]);
}

export function inviteMail(email, products) {
  const items = products.map((p) => PRODUCTS[p]);
  const names = items.map((x) => x.name).join("・");
  const subject = `${names} に招待されました`;
  const text = [
    `${names} に、招待されました。`,
    "",
    "いまは、招待した人だけが使えます。下のページを開いて、ログインすると、はじめられます。",
    "",
    ...items.flatMap((x) => [`${x.name}（${x.what}）`, x.url, ""]),
    "ログインのしかた",
    `1. 上のページを開きます。`,
    `2. ログインの画面で、このメールアドレス（${email}）の Google アカウントを選びます。`,
    "3. SK Hub Systems のアカウントがまだないときは、ログインの画面から無料で作れます。",
    "",
    "GitHub や LINE など、Google 以外のログインでは開けません。",
    "",
    "心当たりがないときは、このメールを破棄してください。",
    "SK は、閲覧履歴や検索語を集めません。",
    "",
    "---",
    `You have been invited to ${names}. Open the link above and sign in to your SK Hub Account with the Google account for ${email}.`,
    "",
    "SK Hub Systems",
    "https://sk-hub.jp/"
  ].join("\n");
  // SK's Brand（https://sk-hub.jp/brand/）のきまりで、組み直したメール。ライトだけ
  //   ・白い面を広くとる（白 60%）。色をつけるのは、見てほしいプロダクトのカードと、ボタンだけ
  //   ・色: SK Navy #051766（文字・ボタン）・Wash #e1eff9（カード）・Sky #c3e1f5（番号の丸）・Mute #52618f（説明）・Line #d5deee（1px の線）・Link #1d6fb8
  //   ・文字: 本文 300（行間 1.95）・小見出し 500・見出しも太くしない。日本語は Noto Sans JP（メールは Web フォントが使えないので、端末の日本語の標準のフォントにそろう）
  //   ・形: カード 24（白い面に 1px の線・影なし）・アイコン 22.4%・ボタンは Navy の丸い錠剤
  //   ・ことば: です・ます、短く、やさしく、次にすることを伝える。押すところは「」で。日本語と英数字のあいだは半角スペース
  //   ・画像は sk-hub.jp に置いてある PNG（SVG はメールで出ないことがある）
  const ICONS = { study: "https://sk-hub.jp/study/ico/icon-192.png", office: "https://office.sk-hub.jp/icons/office-logo.png", yfilter: "https://sk-hub.jp/y-filter/shared/icon-128.png" };
  const FONT = "'Google Sans Flex','Noto Sans JP','Hiragino Sans','Hiragino Kaku Gothic ProN','Yu Gothic UI','Yu Gothic',Meiryo,sans-serif";
  const card = (p) => {
    const x = PRODUCTS[p];
    return `
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 12px;background:#e1eff9;border-radius:24px"><tr><td style="padding:24px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
            <td width="64" valign="top"><img src="${esc(ICONS[p])}" width="48" height="48" alt="" style="display:block;border:0;border-radius:22.4%"></td>
            <td valign="top">
              <p style="margin:0;font-size:20px;font-weight:500;line-height:1.5;color:#051766">${esc(x.name)}</p>
              <p style="margin:2px 0 18px;font-size:14px;font-weight:300;line-height:1.8;color:#52618f">${esc(x.what)}</p>
              <a href="${esc(x.url)}" style="display:inline-block;padding:14px 28px;border-radius:999px;background:#051766;color:#ffffff;font-size:15px;font-weight:400;line-height:1;text-decoration:none">${esc(x.name)} を開く</a>
            </td>
          </tr></table>
        </td></tr></table>`;
  };
  const step = (n, body) => `
        <tr>
          <td width="40" valign="top" style="padding:0 0 14px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td width="28" height="28" align="center" valign="middle" style="width:28px;height:28px;border-radius:14px;background:#c3e1f5;font-size:13px;font-weight:500;line-height:28px;color:#051766">${n}</td></tr></table></td>
          <td valign="top" style="padding:3px 0 14px;font-size:15px;font-weight:300;line-height:1.8;color:#051766">${body}</td>
        </tr>`;
  const html = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${esc(subject)}</title>
<style>@media (max-width:520px){.sk-pad{padding-left:20px!important;padding-right:20px!important}.sk-h1{font-size:24px!important}}</style></head>
<body style="margin:0;padding:0;background:#ffffff;font-family:${FONT};font-weight:300;color:#051766">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px">${esc(names)} を使えるようになりました。「開く」を押して、ログインしてください。</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff"><tr><td align="center" class="sk-pad" style="padding:48px 24px 56px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
      <tr><td style="padding:0 0 40px">
        <table role="presentation" cellpadding="0" cellspacing="0"><tr>
          <td valign="middle"><img src="https://sk-hub.jp/assets/apple-touch-icon.png" width="40" height="40" alt="SK" style="display:block;border:0;border-radius:22.4%"></td>
          <td valign="middle" style="padding-left:12px;font-size:20px;font-weight:500;color:#051766">SK</td>
        </tr></table>
      </td></tr>
      <tr><td>
        <h1 class="sk-h1" style="margin:0 0 20px;font-size:28px;font-weight:300;line-height:1.6;color:#051766">${esc(names)} に、<br>招待されました。</h1>
        <p style="margin:0 0 32px;font-size:16px;font-weight:300;line-height:1.95;color:#051766">いまは、招待した人だけが使えます。下の「開く」を押して、ログインすると、はじめられます。</p>${items.map((_, i) => card(products[i])).join("")}
      </td></tr>
      <tr><td style="padding:36px 0 0">
        <p style="margin:0 0 16px;font-size:16px;font-weight:500;line-height:1.6;color:#051766">ログインのしかた</p>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${step(1, "「開く」を押します。")}${step(2, `ログインの画面で、このメールアドレス（<strong style="font-weight:500">${esc(email)}</strong>）の Google アカウントを選びます。`)}${step(3, "SK Hub Systems のアカウントがまだないときは、ログインの画面から無料で作れます。")}
        </table>
        <p style="margin:6px 0 0;font-size:14px;font-weight:300;line-height:1.9;color:#52618f">GitHub や LINE など、Google 以外のログインでは開けません。</p>
      </td></tr>
      <tr><td style="padding:40px 0 0"><div style="height:1px;line-height:1px;font-size:1px;background:#d5deee">&nbsp;</div></td></tr>
      <tr><td style="padding:24px 0 0;font-size:13px;font-weight:300;line-height:1.9;color:#52618f">
        心当たりがないときは、このメールを破棄してください。<br>
        SK は、閲覧履歴や検索語を集めません。<br>
        <a href="https://sk-hub.jp/" style="color:#1d6fb8;text-decoration:underline">sk-hub.jp</a>
        <p lang="en" style="margin:16px 0 0;font-size:12px;font-weight:300;line-height:1.8;color:#52618f">You have been invited to ${esc(names)}. Press the buttons above and sign in to your SK Hub Account with the Google account for ${esc(email)}.</p>
      </td></tr>
    </table>
  </td></tr></table>
</body></html>`;
  return { subject, text, html };
}

export async function handleInviteMail(request, env) {
  const url = new URL(request.url);
  if (request.method !== "POST") return json({ error: "method" }, 405);
  // 管理画面（このアドレス）からだけ
  if (request.headers.get("Origin") !== url.origin) return json({ error: "origin" }, 403);
  const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token || token.length > 4096) return json({ error: "signed-out" }, 401);
  // 新 Auth のアクセストークン（ES256）は dual verify で署名・期限・宛先を確かめる。
  //   Firebase の ID トークン（RS256）は今までどおり下の Firestore の読み取りに任せる（挙動を変えない）
  const head = peekHeader(token);
  if (head && head.alg === "ES256") {
    const principal = await verifyAnyToken(env, token);
    if (!principal) return json({ error: "signed-out" }, 401);
    return json({ error: "not-developer" }, 403); // Step 5 の config API（developers 判定）待ち
  }
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "bad-request" }, 400); }
  const email = String((body && body.email) || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) return json({ error: "bad-request" }, 400);

  // 開発者か（config/developers を読めるのは、登録された本人だけ）
  const dev = await readDoc("config/developers", token);
  if (dev.status === 401) return json({ error: "signed-out" }, 401);
  if (!dev.ok) return json({ error: "not-developer" }, 403);

  // 招待されているか
  const inv = await readDoc(`hub_invites/${encodeURIComponent(email)}`, token);
  if (inv.status === 404) return json({ error: "not-invited" }, 404);
  if (!inv.ok) return json({ error: "firestore" }, 502);
  const products = productsOf(await inv.json());
  if (!products.length) return json({ error: "not-invited" }, 404);

  if (!env.RESEND_API_KEY) return json({ error: "mail-not-configured" }, 503);
  const mail = inviteMail(email, products);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: env.MAIL_FROM || "SK Hub Systems <noreply@sk-hub.jp>",
      to: [email],
      ...(env.MAIL_REPLY_TO ? { reply_to: env.MAIL_REPLY_TO } : {}),
      subject: mail.subject,
      text: mail.text,
      html: mail.html
    })
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    console.error("resend", res.status, detail.slice(0, 500));
    return json({ error: "mail-failed", status: res.status }, 502);
  }
  return json({ ok: true, products });
}
