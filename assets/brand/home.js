  // お知らせ・アップデートは、既存のトップと同じデータを読んで、新しい見た目で表示する
  document.addEventListener("DOMContentLoaded", function () {
    var nb = document.querySelector("[data-bx-news]");
    if (nb && window.SKArticles) {
      window.SKArticles.load().then(function (d) {
        var list = (d.articles || []).filter(function (a) { return a.type === "news"; }).sort(function (a, b) { return b.date.localeCompare(a.date); }).slice(0, 5);
        if (!list.length) return;
        nb.textContent = "";
        list.forEach(function (a) {
          var el = document.createElement("a"); el.href = "https://support.sk-hub.jp/?a=" + encodeURIComponent(a.id);
          var t = document.createElement("time"); t.dateTime = a.date; t.textContent = a.date.replace(/-/g, "/");
          var g = document.createElement("span"); g.className = "tag" + (a.important ? " imp" : ""); g.textContent = a.important ? "重要" : a.category;
          var s = document.createElement("strong"); s.textContent = a.title;
          el.append(t, g, s); el.insertAdjacentHTML("beforeend", '<span class="msr" aria-hidden="true">arrow_forward</span>'); nb.appendChild(el);
        });
      }).catch(function () { nb.innerHTML = '<a href="https://support.sk-hub.jp/?type=news"><span></span><span></span><strong>お知らせを見る</strong><span class="msr" aria-hidden="true">arrow_forward</span></a>'; });
    }
    var ub = document.querySelector("[data-bx-updates]");
    if (ub) {
      fetch("/updates/updates.json").then(function (r) { return r.json(); }).then(function (d) {
        ub.textContent = "";
        (d.items || []).slice(0, 3).forEach(function (it) {
          var r = document.createElement("div"); r.className = "r up";
          var t = document.createElement("time"); t.dateTime = it.date; t.textContent = it.date.replace(/-/g, "/");
          var b = document.createElement("div");
          var c = document.createElement("span"); c.className = "c"; c.textContent = it.category;
          var h = document.createElement("div"); h.className = "t"; h.textContent = it.title;
          var p = document.createElement("p"); p.textContent = it.body;
          b.append(c, h, p);
          if (it.link) { var a = document.createElement("a"); a.className = "bx-more"; a.style.cssText = "display:inline-block;margin-top:10px;font-size:13px"; a.href = it.link.href; a.textContent = it.link.label; b.appendChild(a); }
          r.append(t, b); ub.appendChild(r);
        });
      });
    }
  });
  
