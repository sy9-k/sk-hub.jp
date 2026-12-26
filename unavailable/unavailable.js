// /unavailable/（地域版で、その地域では出さないプロダクトのページに来たときの専用の案内）。
//   地域は Worker が入れる window.SK_REGION（なければアドレスの頭）、言語は SKI18N.lang（なければ地域の標準言語）で文言を入れる。
//   対象のプロダクトは ?product=<id>、地域の名前とプロダクトの名前は共通設定（assets/regions.js の window.SK_REGION_CONFIG）から取る。
//   「地域のトップへ戻る」は /kr/ などその地域のトップ、「地域を切り替える」は /lang/（data-lang-link でダイアログが開く）。
(function () {
  "use strict";
  var root = document.querySelector("[data-unavail]");
  var CFG = window.SK_REGION_CONFIG;
  if (!root || !CFG) return;

  var T = {
    ja: {
      title: "このサービスはお住まいの地域では提供されていません",
      lead: "お住まいの地域では、このサービスをご利用いただけません。ほかの地域からはご利用いただけます。",
      product: "対象のサービス", region: "現在の地域", home: "地域のトップへ戻る", switch: "地域を切り替える"
    },
    en: {
      title: "This service is not available in your region",
      lead: "This service is not offered in your region. It is available in other regions.",
      product: "Service", region: "Your region", home: "Back to the region's home", switch: "Switch region"
    },
    ko: {
      title: "이 서비스는 거주하시는 지역에서 제공되지 않습니다",
      lead: "거주하시는 지역에서는 이 서비스를 이용하실 수 없습니다. 다른 지역에서는 이용하실 수 있습니다.",
      product: "대상 서비스", region: "현재 지역", home: "지역 홈으로 돌아가기", switch: "지역 전환"
    },
    "zh-CN": {
      title: "此服务不在您所在的地区提供",
      lead: "您所在的地区不提供此服务。在其他地区可以使用。",
      product: "服务", region: "当前地区", home: "返回该地区首页", switch: "切换地区"
    },
    "zh-TW": {
      title: "此服務不在您所在的地區提供",
      lead: "您所在的地區未提供此服務。在其他地區可以使用。",
      product: "服務", region: "目前地區", home: "返回該地區首頁", switch: "切換地區"
    }
  };

  var region = CFG.regionForPage(window.SK_REGION, location.pathname);
  var info = CFG.regions[region] || CFG.regions.jp;
  var lang = (window.SKI18N && window.SKI18N.lang) || info.lang;
  var t = T[lang] || T.en;

  var product = "";
  try { product = new URLSearchParams(location.search).get("product") || ""; } catch (e) { /* なし */ }
  if (!CFG.productNames[product]) product = "";
  // その地域でも出しているプロダクトが来たとき（アドレスを直接打ったときなど）は、対象として出さない
  if (product && info.products.indexOf(product) >= 0) product = "";

  function setText(sel, text) { var el = root.querySelector(sel); if (el) el.textContent = text; }
  var regionName = CFG.regionName(region, lang);
  setText("[data-unavail-title]", t.title);
  setText("[data-unavail-lead]", t.lead);
  setText("[data-unavail-product-label]", t.product);
  setText("[data-unavail-region-label]", t.region);
  setText("[data-unavail-region]", regionName);
  setText("[data-unavail-region-name]", regionName);
  var row = root.querySelector("[data-unavail-product-row]");
  if (product) {
    setText("[data-unavail-product]", CFG.productName(product, lang));
    if (row) row.hidden = false;
  }
  var home = root.querySelector("[data-unavail-home]");
  if (home) { home.textContent = t.home; home.href = info.url + "/"; }
  var sw = root.querySelector("[data-unavail-switch]");
  if (sw) {
    sw.textContent = t.switch;
    sw.setAttribute("href", "/lang/?next=" + encodeURIComponent(location.pathname + location.search));
  }
  // ブラウザのタブの名前も、いまの言語にそろえる
  document.title = t.title + " | SK";
})();
