// SK Hub ID の画面（/account/id/・/account/id/settings/・/account/id/signup/）の動き。
// ログインの実体は /assets/hub/account.js（Firebase Authentication のメール＋パスワード。SK Hub Account とは別のアプリ "hub-id"）。
// 設計: /_sk-hub-id-design.md。SK Hub Account のセッション（デフォルトのアプリ）とは混ぜない。
import {
  hubIdAuth, watchHubId, watchMainAuth, currentUser, signInHubIdSession, sendHubIdPasswordReset, createHubId, resendHubIdVerification,
  signOutHubId, refreshHubIdUser, changeHubIdPassword, setHubIdPassword, hasPasswordProvider, changeHubIdEmail, deleteHubId, hubIdPasswordProblem, normalizeHubIdEmail,
  createAccountWithHubId, signOutAccount, confirmHubIdPasswordReset, confirmHubIdEmailChange, newAuthMethods
} from "/assets/hub/account.js";
// Phase 6 PR 6-14: 新しい認証基盤（auth.sk-hub.jp）のクライアント。併用移行（AUTH_CLIENT_V2）のときはメール確認・確認メール再送・再設定の確定を新 Auth へ
import { isAuthClientV2, verifyEmail as authClientVerifyEmail, resendVerification as authClientResendVerification } from "/assets/hub/auth-client.js";

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const EMAIL_RE = /^[^\s@/]{1,64}@[^\s@/]{1,190}\.[^\s@/]{2,}$/;

const ID_ERRORS = {
  "sk/hub-id-invalid": "メールアドレスかパスワードが違います。",
  "sk/hub-id-email-invalid": "メールアドレスの形が正しくありません。",
  "sk/hub-id-email-same": "いまのメールアドレスと同じです。",
  "sk/hub-id-email-required": "メールアドレスを入力してください。",
  "sk/hub-id-password-required": "パスワードを入力してください。",
  "sk/hub-id-unverified": "メールアドレスの確認がまだです。確認メールのリンクを開いてから、もう一度お試しください。",
  "sk/hub-id-not-enabled": "SK Hub ID のメール＋パスワードは、まだ使える状態になっていません。時間をおいてお試しください。",
  "sk/hub-id-disabled": "この SK Hub ID は、いま使えない状態になっています。",
  "sk/hub-id-too-many": "試す回数が多すぎます。少し時間をおいてから、もう一度お試しください。",
  "sk/hub-id-unavailable": "SK Hub ID のログインは、いま準備中です。時間をおいて、もう一度お試しください。",
  "sk/hub-id-failed": "うまくいきませんでした。もう一度お試しください。",
  "sk/hub-id-email-in-use": "このメールアドレスは、すでに SK Hub Account で使われています。Google など、いまお使いの方法でログインしてから、SK Hub ID の設定でパスワードを追加してください。",
  "sk/hub-id-link-email-in-use": "このメールアドレスは、すでにほかのアカウントで使われています。別のメールアドレスを入力してください。",
  "sk/hub-id-link-already": "このアカウントには、すでにパスワードが設定されています。「変更する」からパスワードを変えられます。",
  "sk/hub-id-weak-password": "パスワードは 8 文字以上にしてください。",
  "sk/hub-id-password-too-long": "パスワードは 128 文字以下にしてください。",
  "sk/hub-id-password-same-as-email": "パスワードはメールアドレスと同じにしないでください。",
  "sk/hub-id-password-mismatch": "パスワード（確認）が一致しません。",
  "sk/hub-id-no-session": "SK Hub ID でログインしてから、もう一度お試しください。",
  "sk/hub-id-link-needed": "このメールアドレスの SK Hub Account がすでにあります。新しく作らず、前に使った方法（Google など）でログインして、この SK Hub ID と連携してください。",
  "sk/hub-id-relink": "この SK Hub ID の連携先が変わっています。前に使った方法（Google など）でログインして、もう一度連携してください。",
  "auth/requires-recent-login": "安全のため、いったんログアウトしてから SK Hub ID でもう一度ログインして、もう一度お試しください。",
  "auth/network-request-failed": "通信できませんでした。インターネットの接続を確認してください。",
  // Phase 6 PR 6-14: 新 Auth（auth.sk-hub.jp）のエラーを SK Hub ID のコードに直したもの
  "sk/hub-id-mail-not-configured": "メールの送信が準備中のため、いまは使えません。時間をおいて、もう一度お試しください。",
  "sk/hub-id-no-password": "このアカウントには、まだ SK Hub ID のパスワードが設定されていません。",
  "sk/hub-id-last-method": "ログインの方法は、少なくとも 1 つ残す必要があります。",
  "sk/hub-id-invalid-token": "リンクが正しくありません。メールに書かれたリンクをもう一度開いてください。",
  "sk/hub-id-token-used": "このリンクは、すでに使われています。",
  "sk/hub-id-token-expired": "リンクの期限が切れています。もう一度メールを送ってください。",
  "sk/hub-id-not-linked": "SK Hub Account と連携していません。",
  "sk/hub-id-link-unavailable": "ログインの方法を追加するのは、いま準備中です。"
};
const coded = (code) => { const e = new Error(code); e.code = code; return e; };
const errorText = (err) => {
  const code = (err && err.code) || "";
  return ID_ERRORS[code] || `うまくいきませんでした（${code || (err && err.message) || "error"}）`;
};
const setMsg = (el, text, isError) => { if (!el) return; el.textContent = text || ""; el.classList.toggle("is-error", !!isError); };
const initial = (mail) => ((mail || "S").trim().charAt(0) || "S").toUpperCase();

// ボタンを押したときの共通の流れ（連打を止める・メッセージを出す）
//   opts.errors … エラーコードごとに文言を差し替える; opts.errorText … エラーごとに文言を決める関数; opts.onError … エラーのときの後処理（リンクを出すなど）
async function act(btn, msgEl, fn, opts = {}) {
  if (btn && btn.disabled) return;
  if (btn) btn.disabled = true;
  setMsg(msgEl, "");
  try {
    await fn();
  } catch (err) {
    setMsg(msgEl, (opts.errorText && opts.errorText(err)) || (opts.errors && opts.errors[err.code]) || errorText(err), true);
    if (opts.onError) opts.onError(err);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function stateSwitcher(root) {
  const set = (state) => {
    root.dataset.idState = state;
    $$("[data-id-show]", root).forEach((el) => { el.hidden = !el.dataset.idShow.split(/\s+/).includes(state); });
  };
  return set;
}

// 未連携の案内: ログインしたときに SK Hub ID の broker が返した理由に合わせて、2 つのカードの文言を出し分ける。
//   link-needed … 同じメールアドレスの SK Hub Account がすでにある（前に使った方法でログインして連携）
//   create-account … まだ SK Hub Account がない（新しく作って連携）
//   relink … 前の連携が外れている（もう一度連携）
//   それ以外・理由が分からないとき（再読み込みなど）は、どちらの場合も書いた、そのままの案内にする
function paintReason(root, mail) {
  let reason = "";
  try { reason = sessionStorage.getItem("skHubIdReason") || ""; } catch (_) { /* 読めない */ }
  const link = $('[data-id-card="link"]', root);
  const create = $('[data-id-card="create"]', root);
  if (!link || !create) return;
  const set = (card, title, desc, main) => {
    const t = $("[data-id-card-title]", card);
    const d = $("[data-id-card-desc]", card);
    if (title && t) t.textContent = title;
    if (desc && d) d.textContent = desc;
    card.classList.toggle("is-main", main);
    card.classList.toggle("is-sub", !main);
  };
  const who = mail ? `${mail} の` : "このメールアドレスの";
  if (reason === "link-needed") {
    set(link, "同じメールアドレスの SK Hub Account があります",
      `${who} SK Hub Account が見つかりました。前に使った方法（Google など）でログインして、この SK Hub ID と連携してください。`, true);
    set(create, "", "同じ人の SK Hub Account が増えないよう、まずは上の連携をおすすめします。", false);
  } else if (reason === "create-account") {
    set(create, "SK Hub Account を新しく作りましょう",
      `${who} SK Hub Account は、まだありません。作成すると、次からこの SK Hub ID でログインできます。`, true);
    set(link, "", "前に別のメールアドレスで SK Hub Account を作っていたときは、その方法でログインして連携できます。", false);
  } else if (reason === "relink") {
    set(link, "SK Hub Account との連携が外れています",
      "前に使った方法（Google など）でログインして、もう一度この SK Hub ID と連携してください。", true);
    set(create, "", "", false);
  } else {
    [link, create].forEach((c) => c.classList.remove("is-main", "is-sub"));
  }
}

function fillMe(root, mail) {
  $$("[data-id-email]", root).forEach((el) => { el.textContent = mail || ""; });
  $$("[data-id-avatar]", root).forEach((el) => { el.textContent = initial(mail); });
}

function fillVerified(root, verified) {
  $$("[data-id-verified]", root).forEach((el) => { el.hidden = !verified; });
  $$("[data-id-unverified]", root).forEach((el) => { el.hidden = !!verified; });
}

function wireDialogs(root) {
  $$("dialog", document).forEach((d) => {
    $$("[data-id-dialog-cancel]", d).forEach((b) => b.addEventListener("click", () => d.close()));
  });
  // ヘッダーの「ログアウト」とセッションの「サインアウト」（ヘッダーは root の外にある）
  //   併用移行（V2）では SK Hub Account のセッション（新 Auth の Cookie）もログアウトする
  $$("[data-id-signout]", document).forEach((b) => b.addEventListener("click", async () => {
    await (isAuthClientV2() ? signOutAccount() : signOutHubId());
  }));
}

// ---------- /account/id/（未連携・連携の案内） ----------
function initUnlinked(root) {
  const show = stateSwitcher(root);
  const m = $("[data-id-msg]", root);
  wireDialogs(root);
  let mainUser = null;
  watchHubId(async (user) => {
    if (!user) { show("signed-out"); return; }
    // Phase 6 PR 6-14（併用移行）: 新 Auth のセッション（連携済みの SK Hub Account）があるときは、そちらの案内を優先する
    //   （切り替え前に残っていた hub-id の Firebase セッションで「未連携」の画面を出さない）
    if (isAuthClientV2()) {
      const main = mainUser || await currentUser().catch(() => null);
      if (main) { mainUser = main; show("signed-out"); return; }
    }
    await refreshHubIdUser(user).catch(() => {});
    fillMe(root, user.email || "");
    fillVerified(root, user.emailVerified);
    paintReason(root, user.email || "");
    show("unlinked");
  });
  $$("[data-id-resend]", root).forEach((b) => b.addEventListener("click", () => act(b, m, async () => {
    const user = hubIdAuth().currentUser;
    if (!user) throw coded("sk/hub-id-no-session");
    await resendHubIdVerification(user);
    setMsg(m, "確認メールを送りました。メールに書かれたリンクを開いてください。");
  })));

  // SK Hub ID 単体（メール＋パスワード）で新しい SK Hub Account を作って連携する（broker POST /create-account）。
  //   成功したら SK Hub Account のセッションに切り替わって /account/ へ移る（初回は規約同意の画面から）
  const createBtn = $("[data-id-create-account]", root);
  if (createBtn) createBtn.addEventListener("click", () => act(createBtn, m, async () => {
    setMsg(m, "SK Hub Account を作成しています…");
    await createAccountWithHubId();
    location.assign("/account/");
  }, {
    // 同じメールアドレスの既存 SK Hub Account があるときは、既存の連携カードを主役にして重複作成の案内を出す
    onError: (err) => {
      if (!err || err.code !== "sk/hub-id-link-needed") return;
      const link = $('[data-id-card="link"]', root);
      const create = $('[data-id-card="create"]', root);
      if (link) { link.classList.add("is-main"); link.classList.remove("is-sub"); }
      if (create) {
        create.classList.add("is-sub"); create.classList.remove("is-main");
        const d = $("[data-id-card-desc]", create);
        if (d) d.textContent = "同じ人の SK Hub Account が増えないよう、新しくは作りません。上の「既存の方法でログインして連携」から進んでください。";
      }
    }
  }));

  // SK Hub Account にログインしているとき（SK Hub ID のセッションはない）の案内。
  //   Google などで作った SK Hub Account には SK Hub ID のパスワードが無いので、パスワードを追加する導線を出す
  const paintMain = (user, claims) => {
    const box = $("[data-id-main-box]", root);
    if (!box) return;
    if (!user) { box.hidden = true; return; }
    const mail = user.email || "";
    const linked = !!(claims && claims.hub_id === true);
    const hasPw = hasPasswordProvider(user);
    $$("[data-id-main-avatar]", root).forEach((el) => { el.textContent = initial(mail); });
    const title = $("[data-id-main-title]", root);
    const desc = $("[data-id-main-desc]", root);
    const link = $("[data-id-main-link]", root);
    if (linked) {
      if (title) title.textContent = "SK Hub ID と連携しています";
      if (desc) desc.textContent = `${mail ? mail + " · " : ""}SK Hub ID と連携済みの SK Hub Account にログインしています。`;
      if (link) link.textContent = "SK Hub ID の設定を開く";
    } else if (hasPw) {
      if (title) title.textContent = "SK Hub Account にログインしています";
      if (desc) desc.textContent = `${mail ? mail + " · " : ""}SK Hub ID のパスワードは設定済みです。メールアドレスやパスワードは SK Hub ID の設定で変えられます。`;
      if (link) link.textContent = "SK Hub ID の設定を開く";
    } else {
      if (title) title.textContent = "SK Hub Account にログインしています";
      if (desc) desc.textContent = `${mail ? mail + " · " : ""}パスワードを追加すると、次から SK Hub ID でもログインできます。`;
      if (link) link.textContent = "SK Hub ID の設定でパスワードを追加";
    }
    box.hidden = false;
  };
  watchMainAuth(async (user) => {
    mainUser = user || null;
    let claims = {};
    if (user) { try { claims = (await user.getIdTokenResult()).claims || {}; } catch (e) { claims = {}; } }
    paintMain(user || null, claims);
    // 併用移行（V2）では、ログイン中はメインの案内（signed-out の中にある main-box）を出す
    if (isAuthClientV2() && user) show("signed-out");
  });
  // ログイン引き継ぎ（account.sk-hub.jp）があるサイトでは、本物のログインに先にそろえてから watchMainAuth に知らせる
  currentUser().catch(() => {});
}

// ---------- /account/id/settings/（SK Hub ID の設定） ----------
function initSettings(root) {
  const show = stateSwitcher(root);
  const m = $("[data-id-msg]", root);
  wireDialogs(root);
  let idUser = hubIdAuth().currentUser || null;
  let idUserIsMain = false; // V2: idUser が新 Auth の mainUser（SK Hub ID のセッション）が入れたものか
  let mainUser = null;
  let mainClaims = {};
  let mainHasPassword = null; // V2: 新 Auth のセッションの人が password 手段を持っているか（GET /auth/methods）
  // パスワードの「変更する」の対象（SK Hub ID のセッションか、SK Hub Account のセッションか）
  let passUser = null;

  // Phase 6 PR 6-14: メール変更の確認リンク（?change_email_token=…）を受けたら、新 Auth の POST /auth/email/change/confirm を呼ぶ
  const changeEmailToken = new URLSearchParams(location.search).get("change_email_token") || "";
  if (changeEmailToken) {
    try { history.replaceState(history.state, "", location.pathname); } catch (e) { /* URL が読めない */ }
    act(null, m, async () => {
      await confirmHubIdEmailChange(changeEmailToken);
      setMsg(m, "メールアドレスを変更しました。新しいメールアドレスでログインできます。");
    });
  }

  const paint = () => {
    // Phase 6 PR 6-14（併用移行）: 新 Auth の SK Hub ID セッション（hub_id クレーム）は identity の画面（メール変更・パスワード変更・削除）を使う
    if (isAuthClientV2() && mainUser && mainUser.isNewAuthSession && mainClaims.hub_id === true && (!idUser || !idUser.isNewAuthSession)) {
      idUser = mainUser;
      idUserIsMain = true;
    }
    if (idUser) {
      fillMe(root, idUser.email || "");
      fillVerified(root, idUser.isNewAuthSession ? true : idUser.emailVerified);
      show("identity");
    } else if (mainUser && mainClaims.hub_id === true) {
      const mail = String(mainClaims.email || "");
      fillMe(root, mail);
      $$("[data-id-account-name]", root).forEach((el) => { el.textContent = mainUser.displayName || "SK Hub Account"; });
      const reEmail = $("[data-id-reenter-email]", root);
      if (reEmail && !reEmail.value) reEmail.value = mail;
      show("linked");
    } else if (mainUser) {
      // SK Hub Account にログインしている（SK Hub ID のセッションはない）: password プロバイダの有無で「設定する」「変更する」を分ける
      fillMe(root, mainUser.email || "");
      $$("[data-id-account-mail]", root).forEach((el) => { el.textContent = mainUser.email ? mainUser.email + " · ログイン中" : "ログイン中"; });
      const hasPw = mainUser.isNewAuthSession ? mainHasPassword === true : hasPasswordProvider(mainUser);
      $$("[data-id-pass-unset]", root).forEach((el) => { el.hidden = hasPw; });
      $$("[data-id-pass-set]", root).forEach((el) => { el.hidden = !hasPw; });
      $$("[data-id-pass-account-open]", root).forEach((el) => { el.textContent = hasPw ? "変更する" : "設定する"; });
      show("account");
    } else {
      show("none");
    }
  };

  watchHubId((user) => {
    if (isAuthClientV2() && (idUserIsMain || mainUser)) return; // V2 では mainUser（新 Auth）を優先する
    idUser = user || null; paint();
  });
  watchMainAuth(async (user) => {
    if (idUserIsMain) { idUser = null; idUserIsMain = false; }
    mainUser = user || null;
    mainClaims = {};
    mainHasPassword = null;
    if (mainUser) {
      try { mainClaims = (await mainUser.getIdTokenResult()).claims || {}; } catch (e) { mainClaims = {}; }
      if (isAuthClientV2() && mainUser.isNewAuthSession) {
        const methods = await newAuthMethods();
        mainHasPassword = methods ? methods.some((x) => x && x.provider === "password") : false;
      }
    }
    paint();
  });
  // ログイン引き継ぎ（account.sk-hub.jp）があるサイトでは、本物のログインに先にそろえてから watchMainAuth に知らせる
  currentUser().catch(() => {});

  // 確認メールの再送
  $$("[data-id-resend]", root).forEach((b) => b.addEventListener("click", () => act(b, m, async () => {
    if (!idUser) throw coded("sk/hub-id-no-session");
    await resendHubIdVerification(idUser.isNewAuthSession ? (idUser.email || "") : idUser);
    setMsg(m, "確認メールを送りました。メールに書かれたリンクを開いてください。");
  })));

  // メールアドレスの変更（確認メールを送る）
  const emailDialog = $("[data-id-email-dialog]");
  const emailInput = $("[data-id-new-email]", emailDialog);
  const emailDMsg = $("[data-id-dialog-msg]", emailDialog);
  const emailCurField = $("[data-id-email-cur-field]", emailDialog);
  const emailCurPass = $("[data-id-email-cur-pass]", emailDialog);
  $("[data-id-email-open]", root)?.addEventListener("click", () => {
    if (!idUser) return;
    emailInput.value = idUser.email || "";
    // Phase 6 PR 6-14: 新 Auth のセッションでは、メール変更の要求に「いまのパスワード」が要る
    const needsPass = isAuthClientV2() && idUser.isNewAuthSession;
    if (emailCurField) emailCurField.hidden = !needsPass;
    if (emailCurPass) emailCurPass.value = "";
    setMsg(emailDMsg, "");
    emailDialog.showModal();
  });
  $("[data-id-email-save]", emailDialog).addEventListener("click", (e) => act(e.currentTarget, emailDMsg, async () => {
    if (!idUser) throw coded("sk/hub-id-no-session");
    const next = normalizeHubIdEmail(emailInput.value);
    if (!EMAIL_RE.test(next)) throw coded("sk/hub-id-email-invalid");
    if (next === normalizeHubIdEmail(idUser.email || "")) throw coded("sk/hub-id-email-same");
    const cur = isAuthClientV2() && idUser.isNewAuthSession ? ((emailCurPass && emailCurPass.value) || "") : "";
    await changeHubIdEmail(idUser, next, cur);
    emailDialog.close();
    setMsg(m, `新しいメールアドレス（${next}）に確認メールを送りました。メールに書かれたリンクを開くと、メールアドレスが変わります。`);
  }));

  // パスワードの変更（いまのパスワードで本人を確認してから）
  const passDialog = $("[data-id-pass-dialog]");
  const curPass = $("[data-id-cur-pass]", passDialog);
  const newPass = $("[data-id-new-pass]", passDialog);
  const newPass2 = $("[data-id-new-pass2]", passDialog);
  const passDMsg = $("[data-id-dialog-msg]", passDialog);
  $("[data-id-pass-open]", root)?.addEventListener("click", () => {
    if (!idUser) return;
    passUser = idUser;
    curPass.value = ""; newPass.value = ""; newPass2.value = "";
    setMsg(passDMsg, "");
    passDialog.showModal();
  });
  $("[data-id-pass-save]", passDialog).addEventListener("click", (e) => act(e.currentTarget, passDMsg, async () => {
    const user = passUser || idUser;
    if (!user) throw coded("sk/hub-id-no-session");
    if (!curPass.value) throw coded("sk/hub-id-password-required");
    const prob = hubIdPasswordProblem(newPass.value, user.email || "");
    if (prob) throw coded(prob === "same-as-email" ? "sk/hub-id-password-same-as-email" : prob === "too-long" ? "sk/hub-id-password-too-long" : "sk/hub-id-weak-password");
    if (newPass.value !== newPass2.value) throw coded("sk/hub-id-password-mismatch");
    await changeHubIdPassword(user, curPass.value, newPass.value);
    passDialog.close();
    paint();
    setMsg(m, "パスワードを変えました。");
  }, { errorText: (err) => (passUser && passUser !== idUser && err.code === "auth/requires-recent-login") ? "安全のため、もう一度ログインしてから、もう一度お試しください。" : errorText(err) }));

  // パスワードの設定（SK Hub Account に、あとから SK Hub ID のパスワードを追加する: linkWithCredential）
  const linkDialog = $("[data-id-link-dialog]");
  const linkEmail = $("[data-id-link-email]", linkDialog);
  const linkPass = $("[data-id-link-pass]", linkDialog);
  const linkPass2 = $("[data-id-link-pass2]", linkDialog);
  const linkDMsg = $("[data-id-dialog-msg]", linkDialog);
  // SK Hub Account のパスワード欄のボタン（未設定なら「設定する」、設定済みなら「変更する」）
  $$("[data-id-pass-account-open]", root).forEach((b) => b.addEventListener("click", () => {
    if (!mainUser) return;
    const hasPw = mainUser.isNewAuthSession ? mainHasPassword === true : hasPasswordProvider(mainUser);
    if (hasPw) {
      passUser = mainUser;
      curPass.value = ""; newPass.value = ""; newPass2.value = "";
      setMsg(passDMsg, "");
      passDialog.showModal();
      return;
    }
    // Phase 6 PR 6-14: 新 Auth のセッションには、あとからパスワードを追加する口がまだ無い（準備中）
    if (mainUser.isNewAuthSession) {
      setMsg(m, "SK Hub ID のパスワードを追加するのは、いま準備中です。時間をおいて、もう一度お試しください。", true);
      return;
    }
    linkEmail.value = mainUser.email || "";
    linkPass.value = ""; linkPass2.value = "";
    setMsg(linkDMsg, "");
    linkDialog.showModal();
  }));
  $("[data-id-link-save]", linkDialog)?.addEventListener("click", (e) => act(e.currentTarget, linkDMsg, async () => {
    if (!mainUser) throw coded("sk/hub-id-no-session");
    const email = normalizeHubIdEmail(linkEmail.value);
    if (!EMAIL_RE.test(email)) throw coded("sk/hub-id-email-invalid");
    const prob = hubIdPasswordProblem(linkPass.value, email);
    if (prob) throw coded(prob === "same-as-email" ? "sk/hub-id-password-same-as-email" : prob === "too-long" ? "sk/hub-id-password-too-long" : "sk/hub-id-weak-password");
    if (linkPass.value !== linkPass2.value) throw coded("sk/hub-id-password-mismatch");
    await setHubIdPassword(mainUser, email, linkPass.value);
    linkDialog.close();
    await mainUser.reload().catch(() => {});
    paint();
    setMsg(m, "パスワードを設定しました。次からは、このメールアドレスとパスワードでもログインできます。");
  }, { errors: { "auth/requires-recent-login": "安全のため、もう一度ログインしてから、もう一度お試しください。" } }));

  // SK Hub ID の削除
  const deleteDialog = $("[data-id-delete-dialog]");
  const deleteDMsg = $("[data-id-dialog-msg]", deleteDialog);
  $("[data-id-delete-open]", root)?.addEventListener("click", () => {
    if (!idUser) return;
    setMsg(deleteDMsg, "");
    deleteDialog.showModal();
  });
  $("[data-id-delete-confirm]", deleteDialog).addEventListener("click", (e) => act(e.currentTarget, deleteDMsg, async () => {
    if (!idUser) throw coded("sk/hub-id-no-session");
    const wasNewAuth = isAuthClientV2() && idUser.isNewAuthSession === true;
    await deleteHubId(idUser);
    deleteDialog.close();
    idUser = null;
    idUserIsMain = false;
    if (wasNewAuth) mainUser = null;
    await (isAuthClientV2() ? signOutAccount() : signOutHubId());
    paint();
    setMsg(m, "SK Hub ID を削除しました。");
  }));

  // 連携済みの状態から、SK Hub ID にもう一度ログインして設定を開く
  const reenter = $("[data-id-reenter-form]", root);
  if (reenter) reenter.addEventListener("submit", (e) => {
    e.preventDefault();
    const btn = $("[data-id-reenter-submit]", root);
    act(btn, m, async () => {
      const email = normalizeHubIdEmail($("[data-id-reenter-email]", root).value);
      const pw = $("[data-id-reenter-pass]", root).value;
      if (!email || !pw) throw coded("sk/hub-id-password-required");
      const user = await signInHubIdSession(email, pw);
      idUser = user;
      $("[data-id-reenter-pass]", root).value = "";
      paint();
    });
  });
  $("[data-id-reenter-open]", root)?.addEventListener("click", () => {
    const box = $("[data-id-reenter]", root);
    if (!box) return;
    box.scrollIntoView({ behavior: "smooth", block: "center" });
    const pass = $("[data-id-reenter-pass]", root);
    if (pass) pass.focus({ preventScroll: true });
  });

  // 連携済み: パスワード再設定メールを送る
  $("[data-id-reset-sent]", root)?.addEventListener("click", (e) => act(e.currentTarget, m, async () => {
    const mail = normalizeHubIdEmail(mainClaims.email || "");
    if (!mail) throw coded("sk/hub-id-email-required");
    await sendHubIdPasswordReset(mail);
    setMsg(m, `パスワード再設定のメールを送りました（${mail}）。メールに書かれたリンクから、新しいパスワードを設定してください。`);
  }));

  paint();
}

// ---------- /account/id/reset/（SK Hub ID のパスワード再設定） ----------
function initReset(root) {
  const show = stateSwitcher(root);
  const m = $("[data-id-msg]", root);
  const form = $("[data-id-reset-form]", root);
  const input = $("[data-id-reset-email]", root);
  let lastEmail = "";

  // Phase 6 PR 6-14: 再設定メールのリンク（/account/id/reset/?token=…）で開いたときは、新しいパスワードを決める画面を出す
  //   （新 Auth の POST /auth/password/reset/confirm を呼ぶ。トークンは単回消費で、成功したら URL から消す）
  let linkToken = "";
  try { linkToken = new URLSearchParams(location.search).get("token") || ""; } catch (e) { /* URL が読めない */ }
  if (linkToken) {
    const confirmForm = $("[data-id-reset-confirm-form]", root);
    confirmForm?.addEventListener("submit", (e) => {
      e.preventDefault();
      const btn = $("[data-id-reset-confirm-submit]", root);
      act(btn, m, async () => {
        const pw = $("[data-id-reset-new-pass]", root).value;
        const pw2 = $("[data-id-reset-new-pass2]", root).value;
        const prob = hubIdPasswordProblem(pw, "");
        if (prob) throw coded(prob === "too-long" ? "sk/hub-id-password-too-long" : "sk/hub-id-weak-password");
        if (pw !== pw2) throw coded("sk/hub-id-password-mismatch");
        await confirmHubIdPasswordReset(linkToken, pw);
        try { history.replaceState(history.state, "", location.pathname); } catch (err) { /* URL が読めない */ }
        show("token-done");
        setMsg(m, "");
      });
    });
    show("token");
    return;
  }

  // ログイン画面の「お忘れですか？」から来たときは ?email=... が入っているので、最初から入れておく
  try {
    const q = new URLSearchParams(location.search).get("email");
    if (q && input && !input.value) input.value = q.trim();
  } catch (e) { /* URL が読めないときは空のまま */ }

  const send = (btn, email) => act(btn, m, async () => {
    const next = normalizeHubIdEmail(email);
    if (!EMAIL_RE.test(next)) throw coded("sk/hub-id-email-invalid");
    await sendHubIdPasswordReset(next);
    lastEmail = next;
    fillMe(root, next);
    show("sent");
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    send($("[data-id-reset-submit]", root), input.value);
  });
  $$("[data-id-reset-resend]", root).forEach((b) => b.addEventListener("click", () => send(b, lastEmail)));

  show("form");
}

// ---------- /account/id/signup/（SK Hub ID の新規作成） ----------
function initSignup(root) {
  const show = stateSwitcher(root);
  const m = $("[data-id-msg]", root);
  const form = $("[data-id-signup-form]", root);
  let signupEmail = ""; // V2（新 Auth）では hub-id の Firebase セッションが無いので、再送はこのメールアドレスで行う

  const paint = (user) => {
    fillMe(root, user && user.email ? user.email : "");
    if (!user) { show("form"); return; }
    if (user.email) signupEmail = normalizeHubIdEmail(user.email);
    show(user.emailVerified ? "verified" : "sent");
  };
  // 併用移行（V2）では、切り替え前に残っていた hub-id の Firebase セッションでは画面を決めない（新 Auth のサインアップだけで動かす）
  if (!isAuthClientV2()) watchHubId((user) => paint(user));

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const btn = $("[data-id-signup-submit]", root);
    const links = $("[data-id-inuse-links]", root);
    if (links) links.hidden = true;
    act(btn, m, async () => {
      const email = normalizeHubIdEmail($("[data-id-email-input]", root).value);
      const pw = $("[data-id-pass-input]", root).value;
      const pw2 = $("[data-id-pass2-input]", root).value;
      if (!EMAIL_RE.test(email)) throw coded("sk/hub-id-email-invalid");
      const prob = hubIdPasswordProblem(pw, email);
      if (prob) throw coded(prob === "same-as-email" ? "sk/hub-id-password-same-as-email" : prob === "too-long" ? "sk/hub-id-password-too-long" : "sk/hub-id-weak-password");
      if (pw !== pw2) throw coded("sk/hub-id-password-mismatch");
      signupEmail = email;
      const user = await createHubId(email, pw);
      paint(user);
    }, {
      // そのメールアドレスがすでに SK Hub Account で使われているときは、ログインと SK Hub ID の設定（パスワードの追加）へのリンクを出す
      onError: (err) => { if (links) links.hidden = !(err && err.code === "sk/hub-id-email-in-use"); }
    });
  });

  $$("[data-id-resend]", root).forEach((b) => b.addEventListener("click", () => act(b, m, async () => {
    // Phase 6 PR 6-14: 併用移行（V2）では新 Auth の POST /auth/email/resend へ（メールアドレスを渡す）
    if (isAuthClientV2()) {
      const mail = signupEmail || normalizeHubIdEmail(($("[data-id-email-input]", root) || {}).value || "");
      if (!EMAIL_RE.test(mail)) throw coded("sk/hub-id-email-invalid");
      await resendHubIdVerification(mail);
      setMsg(m, "確認メールをもう一度送りました。");
      return;
    }
    const user = hubIdAuth().currentUser;
    if (!user) throw coded("sk/hub-id-no-session");
    await resendHubIdVerification(user);
    setMsg(m, "確認メールをもう一度送りました。");
  })));

  $$("[data-id-check]", root).forEach((b) => b.addEventListener("click", () => act(b, m, async () => {
    if (isAuthClientV2()) {
      // 新 Auth には hub-id のセッションが無いので、確認の状態はログイン画面で確かめてもらう
      setMsg(m, "確認メールのリンクを開いたあと、ログイン画面の「SK Hub ID」からログインしてください。");
      return;
    }
    const user = hubIdAuth().currentUser;
    if (!user) throw coded("sk/hub-id-no-session");
    await refreshHubIdUser(user);
    if (user.emailVerified) {
      paint(user);
      setMsg(m, "");
    } else {
      setMsg(m, "まだメールアドレスの確認が済んでいません。確認メールのリンクを開いてから、もう一度押してください。", true);
    }
  })));
}

// ---------- /account/id/verify/（SK Hub ID のメールアドレスの確認） ----------
// Phase 6 PR 6-14: 新 Auth の確認メールのリンク（?token=…）の受け皿。POST /auth/email/verify を呼ぶ。
//   確認が済んでもセッションは発行されないので、ログイン画面から SK Hub ID でログインしてもらう
function initVerify(root) {
  const show = stateSwitcher(root);
  const m = $("[data-id-msg]", root);
  const errEl = $("[data-id-verify-error]", root);
  const emailInput = $("[data-id-verify-email]", root);
  let token = "";
  try { token = new URLSearchParams(location.search).get("token") || ""; } catch (e) { /* URL が読めない */ }
  if (!token) {
    setMsg(errEl, "確認リンクが正しくありません。メールに書かれたリンクをもう一度開いてください。", true);
    show("error");
  } else {
    show("verifying");
    authClientVerifyEmail(token).then(() => {
      // トークンは使い終わったので URL から消す
      try { history.replaceState(history.state, "", location.pathname); } catch (e) { /* URL が読めない */ }
      show("done");
    }).catch((err) => {
      const code = (err && err.code) || "";
      const text = code === "sk/auth-token-used" ? "この確認リンクは、すでに使われています。メールアドレスの確認が済んでいる場合は、そのままログインできます。"
        : code === "sk/auth-token-expired" ? "確認リンクの期限（24 時間）が切れています。確認メールをもう一度送ってください。"
        : code === "sk/auth-invalid-token" ? "確認リンクが正しくありません。メールに書かれたリンクをもう一度開いてください。"
        : code === "sk/auth-mail-not-configured" || code === "sk/auth-not-configured" ? "ただいまメールの確認は準備中です。時間をおいて、もう一度お試しください。"
        : code === "sk/auth-network" ? "通信できませんでした。インターネットの接続を確認してください。"
        : "メールアドレスを確認できませんでした。時間をおいて、もう一度お試しください。";
      setMsg(errEl, text, true);
      show("error");
    });
  }
  const resendForm = $("[data-id-verify-resend-form]", root);
  if (resendForm) resendForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const btn = $("[data-id-verify-resend]", root);
    act(btn, m, async () => {
      const mail = normalizeHubIdEmail(emailInput ? emailInput.value : "");
      if (!EMAIL_RE.test(mail)) throw coded("sk/hub-id-email-invalid");
      await authClientResendVerification(mail);
      setMsg(m, "確認メールを送りました。メールに書かれたリンクを開いてください。");
    });
  });
}

const root = $("[data-id]");
const page = (root && root.dataset.idPage) || document.body.dataset.idPage || "unlinked";
if (root) {
  if (page === "settings") initSettings(root);
  else if (page === "signup") initSignup(root);
  else if (page === "reset") initReset(root);
  else if (page === "verify") initVerify(root);
  else initUnlinked(root);
}
