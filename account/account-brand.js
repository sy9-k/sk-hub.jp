// ログイン前の「SNS・パスキー」「SK Hub ID」の切り替え（見た目だけ。ログインの仕組みは account-page.js）
document.addEventListener("click", (e) => {
  const tab = e.target.closest("[data-acct-ltab]");
  if (!tab) return;
  const box = tab.closest(".acct-login-r");
  box.querySelectorAll("[data-acct-ltab]").forEach((t) => { const on = t === tab; t.classList.toggle("on", on); t.setAttribute("aria-selected", String(on)); });
  box.querySelectorAll("[data-acct-lpane]").forEach((p) => { p.hidden = p.dataset.acctLpane !== tab.dataset.acctLtab; });
});
