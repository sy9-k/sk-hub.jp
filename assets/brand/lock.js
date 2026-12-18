// 新デザインは「ライト 1 つ・テーマカラーなし」。
// 既存の site.js が読む sk_theme を、このページの中だけ「ライト・SK's Blue」に固定する（保存はしない）
(function () {
  var get = Storage.prototype.getItem, set = Storage.prototype.setItem;
  Storage.prototype.getItem = function (k) { return k === "sk_theme" ? '{"mode":"light","accent":"blue"}' : get.call(this, k); };
  Storage.prototype.setItem = function (k, v) { if (k === "sk_theme") return; return set.call(this, k, v); };
  document.documentElement.setAttribute("data-theme", "light");
})();

// 文字をグラデーションで切り抜いている見出しは、グラデーションを消すと見えなくなるので、ふつうの文字の色にする
(function () {
  function fix() {
    document.querySelectorAll("main *").forEach(function (el) {
      var cs = getComputedStyle(el);
      if ((cs.webkitBackgroundClip || cs.backgroundClip) === "text") {
        el.style.setProperty("-webkit-text-fill-color", "#051766", "important");
        el.style.setProperty("color", "#051766", "important");
        el.style.setProperty("-webkit-background-clip", "border-box", "important");
      }
    });
  }
  document.addEventListener("DOMContentLoaded", function () { fix(); setTimeout(fix, 600); });
})();
