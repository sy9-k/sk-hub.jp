// SK+ の予告ページ（/plus/）の動き
//   ・表紙: 会員カードを、マウスに合わせて少し傾けて光らせる
//   ・「基本は、ずっと無料のまま。…」の文を、スクロールに合わせて 1 つずつ光らせる
//   ・「考えていること」のカード: マウスの位置に光をあてる
//   ・data-px-reveal のついたものを、画面に入ったときに浮かび上がらせる
// <html class="px-js"> は <head> で付ける（build.py の EXTRA。これが読めなかったら 3 秒で外れて、ふつうに見せる）
(function () {
  "use strict";
  window.__pxReady = true;
  var root = document.documentElement;
  root.classList.add("px-js");
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var fine = window.matchMedia("(pointer: fine)").matches;

  // ---------- 会員カード ----------
  var hero = document.querySelector(".px-hero");
  var card = document.querySelector("[data-px-card]");
  if (hero && card && !reduced && fine) {
    hero.addEventListener("pointermove", function (e) {
      var r = hero.getBoundingClientRect();
      var x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      card.style.setProperty("--rx", (x * 2 - 1).toFixed(3));
      card.style.setProperty("--ry", (y * 2 - 1).toFixed(3));
      card.style.setProperty("--gx", (x * 100).toFixed(1) + "%");
      card.style.setProperty("--gy", (y * 100).toFixed(1) + "%");
    });
    hero.addEventListener("pointerleave", function () {
      card.style.setProperty("--rx", "0");
      card.style.setProperty("--ry", "0");
      card.style.setProperty("--gx", "30%");
      card.style.setProperty("--gy", "20%");
    });
  }

  // ---------- カードの光 ----------
  if (!reduced && fine) {
    document.querySelectorAll("[data-px-spot]").forEach(function (el) {
      el.addEventListener("pointermove", function (e) {
        var r = el.getBoundingClientRect();
        el.style.setProperty("--mx", (e.clientX - r.left) + "px");
        el.style.setProperty("--my", (e.clientY - r.top) + "px");
      });
    });
  }

  // ---------- 文を 1 つずつ光らせる ----------
  var parts = document.querySelectorAll("[data-px-statement] span");
  function onScroll() {
    var vh = window.innerHeight;
    parts.forEach(function (s) { s.classList.toggle("is-lit", reduced || s.getBoundingClientRect().top < vh * 0.72); });
  }
  var ticking = false;
  window.addEventListener("scroll", function () {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () { ticking = false; onScroll(); });
  }, { passive: true });
  window.addEventListener("resize", onScroll);
  onScroll();

  // ---------- 浮かび上がる ----------
  var items = document.querySelectorAll("[data-px-reveal]");
  if (reduced || !("IntersectionObserver" in window)) {
    items.forEach(function (el) { el.classList.add("is-in"); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) { en.target.classList.add("is-in"); io.unobserve(en.target); }
      });
    }, { threshold: 0.12, rootMargin: "0px 0px -6% 0px" });
    items.forEach(function (el) { io.observe(el); });
  }
  // ---------- プロダクトごとの違い ----------
  // assets/hub/plan-core.js の CATALOG（アカウントの判定と同じ元）を読んで描く。読めなければ、この節は出さない
  var cmp = document.querySelector("[data-px-compare]");
  if (cmp) {
    import("/assets/hub/plan-core.js").then(function (m) {
      var body = cmp.querySelector("[data-px-compare-body]");
      var mk = function (tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
      m.CATALOG.forEach(function (g) {
        var box = mk("div", "px-compare-group");
        box.appendChild(mk("h3", "px-compare-name", g.name));
        var head = mk("div", "px-compare-row px-compare-row--head");
        head.append(mk("span", null, "FREE"), mk("span", null, "SK+"));
        box.appendChild(head);
        g.rows.forEach(function (r) {
          var row = mk("div", "px-compare-row");
          row.append(mk("span", "px-compare-free", r.free), mk("span", "px-compare-plus", r.plus));
          box.appendChild(row);
        });
        body.appendChild(box);
      });
      cmp.hidden = false;
    }).catch(function () { /* 出さない */ });
  }
})();
