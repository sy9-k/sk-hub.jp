// SK Hub ID の画面（/account/id/・/account/id/settings/・/account/id/signup/）の動き。
// ログインの実体は /assets/hub/account.js（Firebase Authentication のメール＋パスワード。SK Hub Account とは別のアプリ "hub-id"）。
// 設計: /_sk-hub-id-design.md。SK Hub Account のセッション（デフォルトのアプリ）とは混ぜない。
import {
  hubIdAuth, watchHubId, watchMainAuth, signInHubIdSession, sendHubIdPasswordReset, createHubId, resendHubIdVerification,
  signOutHubId, refreshHubIdUser, changeHubIdPassword, changeHubIdEmail, deleteHubId, hubIdPasswordProblem, normalizeHubIdEmail
} from "/assets/hub/account.js";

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
  "sk/hub-id-email-in-use": "このメールアドレスは、すでに SK Hub ID として登録されています。ログインするか、パスワードを再設定してください。",
  "sk/hub-id-weak-password": "パスワードは 8 文字以上にしてください。",
  "sk/hub-id-password-too-long": "パスワードは 128 文字以下にしてください。",
  "sk/hub-id-password-same-as-email": "パスワードはメールアドレスと同じにしないでください。",
  "sk/hub-id-password-mismatch": "パスワード（確認）が一致しません。",
  "sk/hub-id-no-session": "SK Hub ID でログインしてから、もう一度お試しください。",
  "auth/requires-recent-login": "安全のため、いったんログアウトしてから SK Hub ID でもう一度ログインして、もう一度お試しください。",
  "auth/network-request-failed": "通信できませんでした。インターネットの接続を確認してください。"
};
const coded = (code) => { const e = new Error(code); e.code = code; return e; };
const errorText = (err) => {
  const code = (err && err.code) || "";
  return ID_ERRORS[code] || `うまくいきませんでした（${code || (err && err.message) || "error"}）`;
};
const setMsg = (el, text, isError) => { if (!el) return; el.textContent = text || ""; el.classList.toggle("is-error", !!isError); };
const initial = (mail) => ((mail || "S").trim().charAt(0) || "S").toUpperCase();

// ボタンを押したときの共通の流れ（連打を止める・メッセージを出す）
async function act(btn, msgEl, fn) {
  if (btn && btn.disabled) return;
  if (btn) btn.disabled = true;
  setMsg(msgEl, "");
  try {
    await fn();
  } catch (err) {
    setMsg(msgEl, errorText(err), true);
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
  $$("[data-id-signout]", document).forEach((b) => b.addEventListener("click", async () => {
    await signOutHubId();
  }));
}

// ---------- /account/id/（未連携・連携の案内） ----------
function initUnlinked(root) {
  const show = stateSwitcher(root);
  const m = $("[data-id-msg]", root);
  wireDialogs(root);
  watchHubId(async (user) => {
    if (!user) { show("signed-out"); return; }
    await refreshHubIdUser(user).catch(() => {});
    fillMe(root, user.email || "");
    fillVerified(root, user.emailVerified);
    show("unlinked");
  });
  $$("[data-id-resend]", root).forEach((b) => b.addEventListener("click", () => act(b, m, async () => {
    const user = hubIdAuth().currentUser;
    if (!user) throw coded("sk/hub-id-no-session");
    await resendHubIdVerification(user);
    setMsg(m, "確認メールを送りました。メールに書かれたリンクを開いてください。");
  })));
}

// ---------- /account/id/settings/（SK Hub ID の設定） ----------
function initSettings(root) {
  const show = stateSwitcher(root);
  const m = $("[data-id-msg]", root);
  wireDialogs(root);
  let idUser = hubIdAuth().currentUser || null;
  let mainUser = null;
  let mainClaims = {};

  const paint = () => {
    if (idUser) {
      fillMe(root, idUser.email || "");
      fillVerified(root, idUser.emailVerified);
      show("identity");
    } else if (mainUser && mainClaims.hub_id === true) {
      const mail = String(mainClaims.email || "");
      fillMe(root, mail);
      $$("[data-id-account-name]", root).forEach((el) => { el.textContent = mainUser.displayName || "SK Hub Account"; });
      const reEmail = $("[data-id-reenter-email]", root);
      if (reEmail && !reEmail.value) reEmail.value = mail;
      show("linked");
    } else {
      show("none");
    }
  };

  watchHubId((user) => { idUser = user || null; paint(); });
  watchMainAuth(async (user) => {
    mainUser = user || null;
    mainClaims = {};
    if (mainUser) {
      try { mainClaims = (await mainUser.getIdTokenResult()).claims || {}; } catch (e) { mainClaims = {}; }
    }
    paint();
  });

  // 確認メールの再送
  $$("[data-id-resend]", root).forEach((b) => b.addEventListener("click", () => act(b, m, async () => {
    if (!idUser) throw coded("sk/hub-id-no-session");
    await resendHubIdVerification(idUser);
    setMsg(m, "確認メールを送りました。メールに書かれたリンクを開いてください。");
  })));

  // メールアドレスの変更（確認メールを送る）
  const emailDialog = $("[data-id-email-dialog]");
  const emailInput = $("[data-id-new-email]", emailDialog);
  const emailDMsg = $("[data-id-dialog-msg]", emailDialog);
  $("[data-id-email-open]", root)?.addEventListener("click", () => {
    if (!idUser) return;
    emailInput.value = idUser.email || "";
    setMsg(emailDMsg, "");
    emailDialog.showModal();
  });
  $("[data-id-email-save]", emailDialog).addEventListener("click", (e) => act(e.currentTarget, emailDMsg, async () => {
    if (!idUser) throw coded("sk/hub-id-no-session");
    const next = normalizeHubIdEmail(emailInput.value);
    if (!EMAIL_RE.test(next)) throw coded("sk/hub-id-email-invalid");
    if (next === normalizeHubIdEmail(idUser.email || "")) throw coded("sk/hub-id-email-same");
    await changeHubIdEmail(idUser, next);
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
    curPass.value = ""; newPass.value = ""; newPass2.value = "";
    setMsg(passDMsg, "");
    passDialog.showModal();
  });
  $("[data-id-pass-save]", passDialog).addEventListener("click", (e) => act(e.currentTarget, passDMsg, async () => {
    if (!idUser) throw coded("sk/hub-id-no-session");
    if (!curPass.value) throw coded("sk/hub-id-password-required");
    const prob = hubIdPasswordProblem(newPass.value, idUser.email || "");
    if (prob) throw coded(prob === "same-as-email" ? "sk/hub-id-password-same-as-email" : prob === "too-long" ? "sk/hub-id-password-too-long" : "sk/hub-id-weak-password");
    if (newPass.value !== newPass2.value) throw coded("sk/hub-id-password-mismatch");
    await changeHubIdPassword(idUser, curPass.value, newPass.value);
    passDialog.close();
    setMsg(m, "パスワードを変えました。");
  }));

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
    await deleteHubId(idUser);
    deleteDialog.close();
    idUser = null;
    await signOutHubId();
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

  const paint = (user) => {
    fillMe(root, user && user.email ? user.email : "");
    if (!user) { show("form"); return; }
    show(user.emailVerified ? "verified" : "sent");
  };
  watchHubId((user) => paint(user));

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const btn = $("[data-id-signup-submit]", root);
    act(btn, m, async () => {
      const email = normalizeHubIdEmail($("[data-id-email-input]", root).value);
      const pw = $("[data-id-pass-input]", root).value;
      const pw2 = $("[data-id-pass2-input]", root).value;
      if (!EMAIL_RE.test(email)) throw coded("sk/hub-id-email-invalid");
      const prob = hubIdPasswordProblem(pw, email);
      if (prob) throw coded(prob === "same-as-email" ? "sk/hub-id-password-same-as-email" : prob === "too-long" ? "sk/hub-id-password-too-long" : "sk/hub-id-weak-password");
      if (pw !== pw2) throw coded("sk/hub-id-password-mismatch");
      const user = await createHubId(email, pw);
      paint(user);
    });
  });

  $$("[data-id-resend]", root).forEach((b) => b.addEventListener("click", () => act(b, m, async () => {
    const user = hubIdAuth().currentUser;
    if (!user) throw coded("sk/hub-id-no-session");
    await resendHubIdVerification(user);
    setMsg(m, "確認メールをもう一度送りました。");
  })));

  $$("[data-id-check]", root).forEach((b) => b.addEventListener("click", () => act(b, m, async () => {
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

const root = $("[data-id]");
const page = (root && root.dataset.idPage) || document.body.dataset.idPage || "unlinked";
if (root) {
  if (page === "settings") initSettings(root);
  else if (page === "signup") initSignup(root);
  else if (page === "reset") initReset(root);
  else initUnlinked(root);
}
