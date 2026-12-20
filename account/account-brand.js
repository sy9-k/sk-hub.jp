// ログイン前の「SNS・パスキー」「SK Hub ID」のタブの切り替え（画面は account/index.html・login/index.html）。
// ログインの仕組みは account-page.js・assets/hub/account.js。
// 0F8 の埋め込みログイン（Search3958 の iframe・OF8Account.loginEmbedded）は 2026-12-20 に切り離した。
// SK Hub ID のタブは、Firebase Authentication のメール＋パスワードのフォーム（account-page.js が動かす）。
(function () {
  "use strict";
  var tabs = Array.prototype.slice.call(document.querySelectorAll("[data-acct-ltab]"));
  if (!tabs.length) return;

  function select(name, moveFocus) {
    var box = tabs[0].closest(".acct-login-r") || document;
    tabs.forEach(function (t) {
      var on = t.dataset.acctLtab === name;
      t.classList.toggle("on", on);
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      if (on && moveFocus) t.focus();
    });
    box.querySelectorAll("[data-acct-lpane]").forEach(function (p) { p.hidden = p.dataset.acctLpane !== name; });
  }

  tabs.forEach(function (tab, i) {
    tab.addEventListener("click", function () { select(tab.dataset.acctLtab); });
    tab.addEventListener("keydown", function (e) {
      var next = null;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") next = tabs[(i + 1) % tabs.length];
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = tabs[(i - 1 + tabs.length) % tabs.length];
      else if (e.key === "Home") next = tabs[0];
      else if (e.key === "End") next = tabs[tabs.length - 1];
      if (next) { e.preventDefault(); select(next.dataset.acctLtab, true); }
    });
  });

  // #sk-hub-id で開いたときは SK Hub ID のタブを開いた状態にする
  if (location.hash === "#sk-hub-id") select("b");
  else if (location.hash === "#sns-passkey") select("a");
})();
