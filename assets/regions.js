// SK Hub の地域と言語の共通設定（ブラウザで読む。_workers/kr/src/worker.js も同じ内容を持つ。ズレはテストで検出する）
//   window.SK_REGION_CONFIG として公開する。読むのは /lang/（lang/lang.js）・言語ダイアログ（assets/brand/lang-dialog.js）・
//   地域の案内（assets/region-hint.js）・/unavailable/（unavailable/unavailable.js）。
//   地域のコードは 6 つ: jp（日本・パスなしの sk-hub.jp）・kr（/kr）・cn（/cn）・tw（/tw）・eu（/eu）・global（/global）。
//   決めごと:
//     ・PRODUCTS … プロダクトの一覧（表示・隠す順番もこの順）
//     ・PRODUCT_PATHS … プロダクトごとの、ページ・アプリのパス（正規表現の文字列）。地域の products に入っていないプロダクトは、このパスに来たら /unavailable/ の案内を出す
//     ・MIRROR … 地域のサイト（/kr/ など）に置くページ（読むだけのページ）。アプリ・ログインが要るものは sk-hub.jp へ移す
//     ・REGIONS[code].products … その地域で出すプロダクト。日本と韓国は全プロダクト、それ以外は下のとおり
//     ・REGIONS[code].langs … その地域で使える言語（先頭が標準）
(function (g) {
  "use strict";

  var ORIGIN = "https://sk-hub.jp";
  // ヨーロッパ（EEA・英国・スイス）の国（ISO の国コード）
  var EEA = ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IS", "IE", "IT", "LV", "LI", "LT", "LU", "MT", "NL", "NO", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "GB", "CH"];

  var PRODUCTS = ["nagi", "toolbox", "systems", "invites", "study", "office", "plus", "malu", "y-filter", "yeorm"];
  var PRODUCT_PATHS = {
    "y-filter": "^/(products/y-filter|y-filter|plans/y-filter)(/|$)",
    "malu": "^/(products/malu|dictionary)(/|$)",
    "yeorm": "^/(lab|qr-prj|smart-dash|lyrics)(/|$)",
    "study": "^/(products/study|study|plans/study)(/|$)",
    "office": "^/(products/office|office)(/|$)",
    "nagi": "^/(products/nagi|nagi)(/|$)",
    "toolbox": "^/(products/toolbox|toolbox)(/|$)",
    "systems": "^/(sk-hub-systems|account|waiting)(/|$)",
    // 招待制（早期アクセスの登録と招待の状況）は、日本と大韓民国だけ
    "invites": "^/(waiting|account/invites)(/|$)",
    "plus": "^/plus(/|$)"
  };
  // アップデート情報の category（地域で隠すプロダクトのものは、アップデートからも隠す）
  var PRODUCT_CATEGORY = { "y-filter": "Y-FILTER.", "malu": "MALU", "yeorm": "Lab", "nagi": "Nagi", "systems": "SK Hub Systems" };
  // プロダクトの表示名（5 言語。ほかの地域の名前は変えない）
  var PRODUCT_NAMES = {
    "nagi": { "ja": "Nagi", "en": "Nagi", "ko": "Nagi", "zh-CN": "Nagi", "zh-TW": "Nagi" },
    "toolbox": { "ja": "SK's Toolbox", "en": "SK's Toolbox", "ko": "SK's Toolbox", "zh-CN": "SK's Toolbox", "zh-TW": "SK's Toolbox" },
    "systems": { "ja": "SK Hub Systems", "en": "SK Hub Systems", "ko": "SK Hub Systems", "zh-CN": "SK Hub Systems", "zh-TW": "SK Hub Systems" },
    "invites": { "ja": "招待制の早期アクセス", "en": "Invite-only early access", "ko": "초대제 얼리 액세스", "zh-CN": "邀请制抢先体验", "zh-TW": "邀請制搶先體驗" },
    "study": { "ja": "SK Study", "en": "SK Study", "ko": "SK Study", "zh-CN": "SK Study", "zh-TW": "SK Study" },
    "office": { "ja": "SK Hub Office", "en": "SK Hub Office", "ko": "SK Hub Office", "zh-CN": "SK Hub Office", "zh-TW": "SK Hub Office" },
    "plus": { "ja": "SK+（有料プラン）", "en": "SK+ (paid plan)", "ko": "SK+(유료 플랜)", "zh-CN": "SK+（付费方案）", "zh-TW": "SK+（付費方案）" },
    "malu": { "ja": "MALU", "en": "MALU", "ko": "MALU", "zh-CN": "MALU", "zh-TW": "MALU" },
    "y-filter": { "ja": "Y-FILTER.", "en": "Y-FILTER.", "ko": "Y-FILTER.", "zh-CN": "Y-FILTER.", "zh-TW": "Y-FILTER." },
    "yeorm": { "ja": "yeorm", "en": "yeorm", "ko": "yeorm", "zh-CN": "yeorm", "zh-TW": "yeorm" }
  };
  // 地域のサイトに置くページ（読むだけのページ）
  var MIRROR = [
    "^/(products|policies|updates|brand|credits|sk-hub-systems|waiting|account|plus|unavailable)/?$",
    "^/(products|policies|brand|sk-hub-systems|plans)/.+$",
    "^/account/invites/?$"
  ];
  // 地域ごとの設定。
  //   path … アドレスの頭に付くパス（日本はなし）。url … 地域のサイトのアドレス。lang … 標準の言語。langs … 使える言語（先頭が標準）。locale … og:locale。
  //   hreflang … hreflang に出す言語（空なら出さない）。countries … この国から sk-hub.jp を開いたとき、この地域のサイトを出す（日本は標準なので空）。products … 出すプロダクト。
  //   names … 地域の名前（5 言語）
  var REGIONS = {
    jp: {
      code: "jp", path: "", url: ORIGIN, lang: "ja", langs: ["ja", "en", "ko"], locale: "ja_JP", hreflang: "ja", countries: [],
      products: ["nagi", "toolbox", "systems", "invites", "study", "office", "plus", "malu", "y-filter", "yeorm"],
      names: { "ja": "日本", "en": "Japan", "ko": "일본", "zh-CN": "日本", "zh-TW": "日本" }
    },
    kr: {
      code: "kr", path: "/kr", url: ORIGIN + "/kr", lang: "ko", langs: ["ko", "en", "ja"], locale: "ko_KR", hreflang: "ko", countries: ["KR"],
      // 韓国は日本と同じく全プロダクト
      products: ["nagi", "toolbox", "systems", "invites", "study", "office", "plus", "malu", "y-filter", "yeorm"],
      names: { "ja": "韓国", "en": "Korea", "ko": "대한민국", "zh-CN": "韩国", "zh-TW": "韓國" }
    },
    cn: {
      code: "cn", path: "/cn", url: ORIGIN + "/cn", lang: "zh-CN", langs: ["zh-CN", "en"], locale: "zh_CN", hreflang: "zh-CN", countries: ["CN"],
      // 中国: Google・Firebase に届かないので、アカウントのいらない Nagi・SK's Toolbox と yeorm だけ。Google の読み込みは外す
      products: ["nagi", "toolbox", "yeorm"], dropGoogle: true,
      names: { "ja": "中国大陸", "en": "Mainland China", "ko": "중국 대륙", "zh-CN": "中国大陆", "zh-TW": "中國大陸" }
    },
    tw: {
      code: "tw", path: "/tw", url: ORIGIN + "/tw", lang: "zh-TW", langs: ["zh-TW", "en"], locale: "zh_TW", hreflang: "zh-TW", countries: ["TW", "HK", "MO"],
      products: ["nagi", "toolbox", "systems", "yeorm"],
      names: { "ja": "台湾・香港・澳門", "en": "Taiwan, Hong Kong & Macao", "ko": "대만·홍콩·마카오", "zh-CN": "台湾、香港、澳门", "zh-TW": "台灣・香港・澳門" }
    },
    eu: {
      code: "eu", path: "/eu", url: ORIGIN + "/eu", lang: "en", langs: ["en"], locale: "en_GB", hreflang: "", countries: EEA,
      products: ["nagi", "toolbox", "systems", "yeorm"],
      names: { "ja": "ヨーロッパ（EEA・英国・スイス）", "en": "Europe (EEA, UK, Switzerland)", "ko": "유럽(EEA·영국·스위스)", "zh-CN": "欧洲（EEA、英国、瑞士）", "zh-TW": "歐洲（EEA、英國、瑞士）" }
    },
    global: {
      code: "global", path: "/global", url: ORIGIN + "/global", lang: "en", langs: ["en", "ja"], locale: "en_US", hreflang: "", countries: [],
      products: ["nagi", "toolbox", "systems", "yeorm"],
      names: { "ja": "その他の国・地域", "en": "Other countries / regions", "ko": "기타 국가·지역", "zh-CN": "其他国家或地区", "zh-TW": "其他國家或地區" }
    }
  };
  var ORDER = ["jp", "kr", "cn", "tw", "eu", "global"];

  // 検索結果・共有カードに出す、地域の説明文（日本語の説明文に、その地域で出さないプロダクトの名前が入っているページ用）。
  // ここにないページは、sk-hub.jp の辞書（assets/i18n/<言語>.js）に訳があればそれを使う
  var DESC = {
    kr: {
      "/": "고등학생 SK가 만드는 집중 타이머 Nagi, 작은 앱 도구 상자 SK's Toolbox, 학습 앱 SK Study, SK Hub Office, SK Hub Systems, SK+, Y-FILTER., MALU, yeorm의 소개와 지원 정보.",
      "/products/": "SK가 만드는 앱 목록. 집중 타이머 Nagi, 작은 앱 도구 상자 SK's Toolbox, 학습 앱 SK Study, SK Hub Office, SK Hub Systems, SK+, Y-FILTER., MALU, yeorm."
    },
    cn: {
      "/": "高中生 SK 开发的专注计时器 Nagi、小应用工具箱 SK's Toolbox 和实验性产品 yeorm 的介绍与支持信息。",
      "/products/": "SK 开发的应用列表。专注计时器 Nagi、小应用工具箱 SK's Toolbox、yeorm。"
    },
    tw: {
      "/": "高中生 SK 開發的專注計時器 Nagi、小應用工具箱 SK's Toolbox、伺服器基盤 SK Hub Systems 和實驗性產品 yeorm 的介紹與支援資訊。",
      "/products/": "SK 開發的應用列表。專注計時器 Nagi、小應用工具箱 SK's Toolbox、SK Hub Systems、yeorm。"
    },
    eu: {
      "/": "Apps by SK, a high school student: the Nagi focus timer, SK's Toolbox, SK Hub Systems and yeorm.",
      "/products/": "The apps SK builds: Nagi, SK's Toolbox, SK Hub Systems and yeorm."
    },
    global: {
      "/": "Apps by SK, a high school student: the Nagi focus timer, SK's Toolbox, SK Hub Systems and yeorm.",
      "/products/": "The apps SK builds: Nagi, SK's Toolbox, SK Hub Systems and yeorm."
    }
  };

  // ---- 判定の小さな関数（ブラウザのスクリプトは、ここを通して同じ決めごとを使う）----
  var REGION_PREFIX = /^\/(kr|cn|tw|eu|global)(?=\/|$)/;
  var MIRROR_RE = MIRROR.map(function (src) { return new RegExp(src); });
  var PATH_RE = {};
  Object.keys(PRODUCT_PATHS).forEach(function (p) { PATH_RE[p] = new RegExp(PRODUCT_PATHS[p]); });

  // その地域で出さないプロダクト（PRODUCTS の順）
  function hiddenProducts(code) {
    var r = REGIONS[code];
    if (!r) return [];
    return PRODUCTS.filter(function (p) { return r.products.indexOf(p) < 0; });
  }
  // path がその地域で出さないプロダクトのものなら、そのプロダクトの id（なければ null）
  function blockedProduct(code, path) {
    if (!REGIONS[code]) return null;
    var hidden = hiddenProducts(code);
    for (var i = 0; i < hidden.length; i++) if (PATH_RE[hidden[i]].test(path)) return hidden[i];
    return null;
  }
  function isBlocked(code, path) { return blockedProduct(code, path) !== null; }
  function isMirror(path) { return MIRROR_RE.some(function (re) { return re.test(path); }); }
  // アドレスの最後のスラッシュを気にしないパス（"/kr" も "/kr/" も "/"）
  function stripRegion(pathname) {
    var p = String(pathname || "/").replace(REGION_PREFIX, "");
    return p.charAt(0) === "/" ? p : "/" + p;
  }
  function regionFromPath(pathname) {
    var m = REGION_PREFIX.exec(String(pathname || ""));
    return m ? m[1] : "jp";
  }
  // いま見ているページの地域。Worker が入れる window.SK_REGION を先に見て、なければアドレスの頭（/kr など）で決める
  function regionForPage(skRegion, pathname) {
    if (skRegion && REGIONS[skRegion]) return skRegion;
    return regionFromPath(pathname);
  }
  // 地域を切り替えたとき、同じページのまま移るか（"/"・MIRROR のページで、切替先の地域でも出しているもの）。
  // /unavailable/（地域で出さないプロダクトの案内）は、切り替えた先のトップへ
  function shouldKeepPage(code, path) {
    if (!REGIONS[code]) return false;
    var q = String(path || "/").split(/[?#]/)[0] || "/";
    if (q === "/") return true;
    if (/^\/unavailable(\/|$)/.test(q)) return false;
    if (blockedProduct(code, q)) return false;
    return isMirror(q);
  }
  // 別の地域のサイトへ移るアドレス（選んだ言語は ?setlang= で引き継ぐ。rel は地域のパスを除いた、いまのパス＋クエリ＋ハッシュ）
  function switchURL(to, lang, rel) {
    var r = REGIONS[to];
    if (!r) return "";
    var relPath = String(rel == null ? "/" : rel);
    if (relPath.charAt(0) !== "/") relPath = "/" + relPath;
    var tail = shouldKeepPage(to, relPath) ? relPath : "/";
    var u = new URL(r.url + tail);
    if (lang) u.searchParams.set("setlang", lang);
    u.searchParams.set("nohint", "1");
    // 日本のサイトは、その国から開くと地域サイトへ移される。日本を選んだことを覚えさせる（30 日）
    if (to === "jp") u.searchParams.set("site", "jp");
    return u.toString();
  }
  // その地域で出さないプロダクトの案内ページ（/unavailable/?product=<id>）
  function unavailableURL(code, product) {
    var r = REGIONS[code] || REGIONS.jp;
    return r.url + "/unavailable/" + (product ? "?product=" + encodeURIComponent(product) : "");
  }
  // 地域の名前を、その言語で（なければ英語）
  function regionName(code, lang) {
    var r = REGIONS[code];
    if (!r) return "";
    return r.names[lang] || r.names.en || code;
  }
  function productName(product, lang) {
    var n = PRODUCT_NAMES[product];
    if (!n) return product || "";
    return n[lang] || n.en || product;
  }

  var CONFIG = {
    origin: ORIGIN,
    order: ORDER,
    regions: REGIONS,
    products: PRODUCTS,
    productPaths: PRODUCT_PATHS,
    productCategory: PRODUCT_CATEGORY,
    productNames: PRODUCT_NAMES,
    mirror: MIRROR,
    desc: DESC,
    eea: EEA,
    hiddenProducts: hiddenProducts,
    blockedProduct: blockedProduct,
    isBlocked: isBlocked,
    isMirror: isMirror,
    stripRegion: stripRegion,
    regionFromPath: regionFromPath,
    regionForPage: regionForPage,
    shouldKeepPage: shouldKeepPage,
    switchURL: switchURL,
    unavailableURL: unavailableURL,
    regionName: regionName,
    productName: productName
  };

  g.SK_REGION_CONFIG = CONFIG;
  if (typeof module !== "undefined" && module.exports) module.exports = CONFIG;
})(typeof window !== "undefined" ? window : globalThis);
