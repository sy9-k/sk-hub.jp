// 統合ログイン画面のモックアップ用: 「SNS・パスキー」「SK Hub ID」の2タブ切り替え。
// 本番の SK Hub Account ログイン画面（account/account-brand.js）と同じく、role="tab" の clicked なタブに
// class="on" と aria-selected を移し、role="tabpanel" の hidden を切り替えるだけで動かす。
// キーボード（←→↑↓ / Home / End）でも切り替えられる。URL の #sk-hub-id で SK Hub ID タブを開いた状態にする。
(function () {
  "use strict";
  var tabs = Array.prototype.slice.call(document.querySelectorAll("[data-ul-tab]"));
  var panes = Array.prototype.slice.call(document.querySelectorAll("[data-ul-pane]"));
  if (!tabs.length) return;

  function select(name, moveFocus) {
    var exists = tabs.some(function (t) { return t.dataset.ulTab === name; });
    if (!exists) return;
    tabs.forEach(function (t) {
      var on = t.dataset.ulTab === name;
      t.classList.toggle("on", on);
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      if (on && moveFocus) t.focus();
    });
    panes.forEach(function (p) { p.hidden = p.dataset.ulPane !== name; });
  }

  tabs.forEach(function (tab, i) {
    tab.addEventListener("click", function () { select(tab.dataset.ulTab); });
    tab.addEventListener("keydown", function (e) {
      var next = null;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") next = tabs[(i + 1) % tabs.length];
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = tabs[(i - 1 + tabs.length) % tabs.length];
      else if (e.key === "Home") next = tabs[0];
      else if (e.key === "End") next = tabs[tabs.length - 1];
      if (next) { e.preventDefault(); select(next.dataset.ulTab, true); }
    });
  });

  if (location.hash === "#sk-hub-id") select("id");
  else if (location.hash === "#sns-passkey") select("sns");
})();
