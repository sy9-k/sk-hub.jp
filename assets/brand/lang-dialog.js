// 地域と言語を、ページを移らずに、ダイアログで選ぶ（モック _bx-lang.js の実装）。
//   ヘッダー・フッターの地球儀（/lang/ へのリンク）を押すと、このダイアログを出す。「適用」で、/lang/ と同じ動きをする
//   ・同じ地域の言語 → localStorage の sk_lang に保存して、いまのページを選んだ言語で開き直す
//   ・別の地域 → その地域のサイト（sk-hub.jp の /kr / /cn / /tw / /eu / /global）へ、?setlang= で言語を引き継いで移る（本番のアドレスで開いているときだけ）
//   ・地域ごとのアドレス・言語・出すプロダクト・名前・移る先の決めごとは、共通設定（assets/regions.js の window.SK_REGION_CONFIG）にある
//   ・別の地域へ移るとき、移る先でも出しているページ（トップ・/products/ など。MIRROR）なら同じページのまま移る。出していなければトップへ
//   /lang/ のページの中・アプリから開いたとき・JS が使えないときは、これまでどおり /lang/ のページへ移る
(function () {
  "use strict";
  var I = window.SKI18N;
  if (!I || /^\/lang\//.test(location.pathname) || document.documentElement.hasAttribute("data-lang-app")) return;
  var CFG = window.SK_REGION_CONFIG;
  if (!CFG) return;

  var LANGUAGE_NAMES = {};
  (I.LANGS || []).forEach(function (l) { LANGUAGE_NAMES[l.code] = l.name; });
  function regName(code) { return CFG.regionName(code, I.lang); }
  // 地域の一覧（共通設定の順）。[[code, [[言語コード, 言語の名前], ...]], ...]
  var REG = CFG.order.map(function (code) {
    return [code, CFG.regions[code].langs.map(function (l) { return [l, LANGUAGE_NAMES[l] || l]; })];
  });
  var onProd = /(^|\.)sk-hub\.jp$/.test(location.hostname);
  var REGION_PREFIX = /^\/(kr|cn|tw|eu|global)(?=\/|$)/;
  // いまの地域: サポートのサイト（support.sk-hub.jp）では SKRegion（sk-hub.jp と同期している地域。support/support.js）、
  //   それ以外は地域のサイトで Worker が入れる window.SK_REGION を先に見て、なければアドレスの頭（/kr/ など）で分かる
  var hereRegion = (window.SKRegion && typeof window.SKRegion.get === "function" && window.SKRegion.get())
    || CFG.regionForPage(window.SK_REGION, location.pathname);
  var relPath = CFG.stripRegion(location.pathname);
  var TX = {
    ja: ["地域と言語を選択", "選択された国または言語に応じて、ご利用いただけるサービスやその他の機能が適用されます。", "国/地域", "言語", "適用", "閉じる", "検索"],
    en: ["Choose your region and language", "The services and features available to you depend on the region and language you choose.", "Country / region", "Language", "Apply", "Close", "Search"],
    ko: ["지역과 언어 선택", "선택한 국가 또는 언어에 따라 이용할 수 있는 서비스와 기능이 적용됩니다.", "국가/지역", "언어", "적용", "닫기", "검색"],
    "zh-CN": ["选择地区和语言", "可使用的服务和功能，会依所选的国家或语言而定。", "国家/地区", "语言", "应用", "关闭", "搜索"],
    "zh-TW": ["選擇地區與語言", "可使用的服務與功能，會依所選的國家或語言而定。", "國家/地區", "語言", "套用", "關閉", "搜尋"]
  };
  var tx = TX[I.lang] || TX.en;

  var st = { r: hereRegion, l: I.stored() || I.lang }, orig = { r: st.r, l: st.l };
  var back, last;
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function regOf(c) { return REG.filter(function (x) { return x[0] === c; })[0]; }

  function build() {
    var css = document.createElement("style");
    css.textContent =
      ".lg-back{position:fixed;inset:0;z-index:2147483000;display:none;align-items:center;justify-content:center;padding:20px;background:rgba(5,23,102,.4)}.lg-back.on{display:flex}" +
      ".lg-box{position:relative;width:min(520px,100%);max-height:92vh;padding:36px 36px 32px;border-radius:28px;background:#fff;color:#051766;font-family:'Google Sans Flex','Noto Sans JP','Noto Sans KR',system-ui,sans-serif;font-weight:300}" +
      ".lg-x{position:absolute;top:20px;right:22px;width:36px;height:36px;border:0;border-radius:50%;background:none;color:#051766;font-size:24px;line-height:1;cursor:pointer;display:grid;place-items:center}.lg-x:hover{background:#e1eff9}" +
      ".lg-box h2{margin:8px 0 14px;font-weight:300;font-size:28px;line-height:1.4}.lg-box p{margin:0 0 22px;font-size:15px;line-height:1.8}" +
      ".lg-box label{display:block;margin:18px 0 8px;font-size:15px}" +
      ".lg-sel{position:relative}.lg-btn{position:relative;width:100%;padding:16px 46px 16px 20px;border:1px solid #d5deee;border-radius:14px;background:#fff;color:#051766;font:inherit;font-size:16px;text-align:left;cursor:pointer}" +
      ".lg-btn::after{content:'expand_more';position:absolute;right:14px;top:50%;transform:translateY(-50%);font-family:'SK Material Symbols','Material Symbols Rounded';font-size:24px;line-height:1;font-weight:400;font-variation-settings:'FILL' 0,'wght' 400,'GRAD' 0,'opsz' 24;color:#051766;pointer-events:none}" +
      ".lg-sel.open .lg-btn{padding:15px 45px 15px 19px;border:2px solid #051766}.lg-sel.open .lg-btn::after{transform:translateY(-50%) rotate(180deg)}" +
      ".lg-pop{display:none;position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:3;padding:12px;border:1px solid #d5deee;border-radius:14px;background:#fff}.lg-sel.open .lg-pop{display:block}" +
      ".lg-pop input{width:100%;margin-bottom:8px;padding:12px 14px;border:2px solid #051766;border-radius:12px;color:#051766;font:inherit;font-size:15px;box-sizing:border-box}" +
      ".lg-list{max-height:200px;overflow:auto}.lg-opt{display:block;width:100%;padding:12px 14px;border:0;border-radius:8px;background:none;color:#051766;font:inherit;font-size:15px;text-align:left;cursor:pointer}.lg-opt:hover,.lg-opt.cur{background:#e1eff9}.lg-opt.cur{font-weight:500}" +
      ".lg-ok{display:block;margin:30px 0 0 auto;padding:14px 46px;border:0;border-radius:999px;background:#051766;color:#fff;font:inherit;font-size:16px;cursor:pointer}.lg-ok:disabled{background:#9db4d6;cursor:default}" +
      ".lg-x:focus-visible,.lg-btn:focus-visible,.lg-opt:focus-visible,.lg-ok:focus-visible{outline:2px solid #3a9fe0;outline-offset:2px}" +
      ".lg-x .msr{display:none}" +
      // モバイル: 閉じるを他のパネルと同じ統一仕様に（44×44・円・Navy・hover で Wash・Material Symbols の close）
      "@media (max-width:680px){.lg-box{padding:52px 36px 32px}.lg-x{top:6px;right:12px;display:grid;place-items:center;width:44px;height:44px;padding:0;border:0;border-radius:50%;background:transparent;color:#051766;font-size:24px;line-height:1;cursor:pointer;-webkit-appearance:none;appearance:none;transition:background-color .15s ease}.lg-x .lg-x-mark{display:none}.lg-x .msr{display:inline-block;font-size:24px;line-height:1}.lg-x:hover,.lg-x:active{background:#e1eff9}}";
    document.head.appendChild(css);
    back = document.createElement("div");
    back.className = "lg-back";
    back.innerHTML =
      '<div class="lg-box" role="dialog" aria-modal="true" aria-labelledby="lg-t" data-i18n-skip><button type="button" class="lg-x sk-close" aria-label="' + esc(tx[5]) + '"><span class="lg-x-mark" aria-hidden="true">×</span><span class="msr" aria-hidden="true">close</span></button><h2 id="lg-t">' + esc(tx[0]) + "</h2><p>" + esc(tx[1]) + "</p>" +
      "<label>" + esc(tx[2]) + '</label><div class="lg-sel" data-k="r"><button type="button" class="lg-btn"></button><div class="lg-pop"><input type="search" aria-label="' + esc(tx[6]) + '"><div class="lg-list"></div></div></div>' +
      "<label>" + esc(tx[3]) + '</label><div class="lg-sel" data-k="l"><button type="button" class="lg-btn"></button><div class="lg-pop"><div class="lg-list"></div></div></div>' +
      '<button type="button" class="lg-ok" disabled>' + esc(tx[4]) + "</button></div>";
    document.body.appendChild(back);

    back.addEventListener("click", function (e) {
      if (e.target === back || e.target.closest(".lg-x")) return close();
      var b = e.target.closest(".lg-btn");
      if (b) {
        var s = b.parentNode, was = s.classList.contains("open");
        back.querySelectorAll(".lg-sel").forEach(function (x) { x.classList.remove("open"); });
        if (!was) { s.classList.add("open"); var i = s.querySelector("input"); if (i) i.focus(); }
        return;
      }
      var o = e.target.closest(".lg-opt");
      if (o) { var sel = o.closest(".lg-sel"); st[sel.dataset.k] = o.dataset.v; sel.classList.remove("open"); render(); return; }
      var ok = e.target.closest(".lg-ok");
      if (ok && !ok.disabled) apply();
    });
    back.addEventListener("input", function (e) { if (e.target.matches("input")) render(); });
  }

  function render() {
    var rs = back.querySelector("[data-k=r]"), ls = back.querySelector("[data-k=l]");
    var lg = regOf(st.r)[1];
    if (!lg.some(function (x) { return x[0] === st.l; })) st.l = lg[0][0];
    rs.querySelector(".lg-btn").textContent = regName(st.r);
    ls.querySelector(".lg-btn").textContent = lg.filter(function (x) { return x[0] === st.l; })[0][1];
    var q = (rs.querySelector("input").value || "").toLowerCase();
    rs.querySelector(".lg-list").innerHTML = REG.filter(function (x) {
      var name = regName(x[0]).toLowerCase();
      return name.indexOf(q) > -1 || x[0].indexOf(q) > -1;
    }).map(function (x) {
      return '<button type="button" class="lg-opt' + (x[0] === st.r ? " cur" : "") + '" data-v="' + x[0] + '">' + esc(regName(x[0])) + "</button>";
    }).join("");
    ls.querySelector(".lg-list").innerHTML = lg.map(function (x) {
      return '<button type="button" class="lg-opt' + (x[0] === st.l ? " cur" : "") + '" data-v="' + x[0] + '">' + esc(x[1]) + "</button>";
    }).join("");
    back.querySelector(".lg-ok").disabled = st.r === orig.r && st.l === orig.l;
  }

  function open() {
    if (!back) build();
    last = document.activeElement;
    st = { r: hereRegion, l: I.stored() || I.lang };
    if (!regOf(st.r)[1].some(function (x) { return x[0] === st.l; })) st.l = regOf(st.r)[1][0][0];
    orig = { r: st.r, l: st.l };
    back.classList.add("on");
    render();
    back.querySelector(".lg-x").focus();
  }
  function close() {
    back.classList.remove("on");
    back.querySelectorAll(".lg-sel").forEach(function (s) { s.classList.remove("open"); });
    if (last && last.focus) last.focus();
  }
  function apply() {
    var next = location.pathname + location.search + location.hash;
    // サポートのサイト（support.sk-hub.jp）は別の場所なので、選んだ地域・言語を sk-hub.jp にも保存してから移る・開き直す
    //   （SKBridge.set。順番が逆だと、開き直したときに橋渡しの古い地域・言語で戻ってしまう）
    var bridge = window.SKBridge;
    var viaBridge = !!(bridge && typeof bridge.set === "function");
    if (onProd || viaBridge) { try { localStorage.setItem("sk_region", st.r); } catch (e) { /* 保存できなくても移る */ } }
    function go(url, reload) {
      if (!viaBridge) { if (reload) I.setLang(st.l, url); else location.href = url; return; }
      try { localStorage.setItem("sk_lang", st.l); } catch (e) { /* 保存できなくても移る */ }
      Promise.all([Promise.resolve(bridge.set("sk_lang", st.l)), Promise.resolve(bridge.set("sk_region", st.r))]).then(function () {
        if (reload) I.setLang(st.l, url); else location.href = url;
      });
    }
    if (onProd && st.r !== hereRegion) {
      // 移る先の地域で同じページを出していれば同じページのまま、出していなければトップへ
      //   （サポートのサイトには地域ごとのページがないので、地域のトップへ。選んだ言語は ?setlang= で渡る）
      go(CFG.switchURL(st.r, st.l, viaBridge ? "/" : relPath + location.search + location.hash), false);
    } else {
      go(next, true);
    }
  }

  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && back && back.classList.contains("on")) close(); });
  // 修飾キー付き（別のタブで開く）はそのまま /lang/ へ
  document.addEventListener("click", function (e) {
    if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
    var a = e.target.closest && e.target.closest("a[data-lang-link], a[href^='/lang/']");
    if (!a) return;
    e.preventDefault();
    open();
  });
})();
