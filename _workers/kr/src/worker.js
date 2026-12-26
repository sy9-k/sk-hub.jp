// SK Hub の地域版（sk-hub.jp/kr/・/cn/・/tw/・/eu/・/global/ と、その国から開いた https://sk-hub.jp/）
// 地域ごとの専用ページ。ページは置かず、sk-hub.jp（GitHub Pages）のページをそのつど取ってきて、
// その地域で出さないプロダクトを隠し、地域の言語で出して返す中継役（Samsung などの国別サイトと同じ考え方）。
// なので、ページを直すときは sk-hub.jp のリポジトリにプッシュするだけでよい（この Worker の deploy は、地域や出すものを変えるときだけ）。
// 以前の kr / cn / tw / eu / global.sk-hub.jp は、いま使っている人のリンクを切らないよう、新しいパスへ移す（301）。
//
//   sk-hub.jp/<地域>/                 → sk-hub.jp/ を、その地域向けに整えて出す（どの国から開いても）
//   sk-hub.jp/<地域>/products/ など   → sk-hub.jp の同じページを、同じように整えて出す（MIRROR）
//   sk-hub.jp/<地域>/出さないもの      → sk-hub.jp/<地域>/unavailable/?product=<id>（専用の案内ページ）へ移す
//   sk-hub.jp/<地域>/それ以外          → sk-hub.jp の同じページへ移す（アプリ・ログインが要るもの。?hl=言語 を付ける）
//   sk-hub.jp/（その国から）           → その地域のページへ移す（トップ・読むページは同じページへ、出さないプロダクトは専用の案内ページへ）
//   sk-hub.jp/（Global: JP/KR/CN/TW/EU 以外の国から）→ 出さないプロダクト（study・office・plus など）のページだけ専用の案内ページへ。トップ・公開中のページはそのまま
//   sk-hub.jp/（日本・国が不明・XX・T1 から）→ いつもの日本語のトップ（Worker は何もしない）。日本を選んだ人（?site=jp）にも何もしない
//   <地域>.sk-hub.jp/…                → sk-hub.jp/<地域>/… へ移す（301。以前のアドレス）
//   office.sk-hub.jp/…（SK Hub Office。別のサブドメイン）→ 日本と韓国はそのまま配信元（GitHub Pages）へ。CN/TW/EU/Global のページ表示は sk-hub.jp/<地域>/unavailable/?product=office へ案内（部品・アセットは通す）
//
// 同じアドレス（sk-hub.jp）の中なので、共通の部品（/assets/ など）は、そのまま sk-hub.jp から読まれる。
// 地域ごとに出すプロダクトは、下の REGIONS の products で決める（assets/regions.js と同じ内容をここにも持つ。単体で deploy するため）。
// 「地域向けに整える」の中身（HTMLRewriter）
//   ・data-region="jp" の付いた要素を消す（日本だけで出すもの。例: Sentaro さんとの提携、SaeTab、お知らせ）
//   ・data-region="kr" の付いた hidden の要素を出す（地域版だけで出す、言い換えの文）
//   ・data-product="<プロダクト>" の付いた要素のうち、その地域で出さないプロダクトのものを消す
//   ・ページの中のリンク（/products/ など、読むページ）に、地域のパス（/kr）を付ける。あとから作られるリンク（メニューなど）は、ページの中の小さなスクリプトが付ける
//   ・言語を選んでいなければ、その地域の言語で出す
//   ・タイトル・説明文をその地域の言語にし、canonical・og:url を地域のアドレスにそろえ、hreflang を付ける（元の HTML の hreflang は消してから、1 回だけ）
//   ・中国（cn）は、Google Fonts と Google アナリティクスを読み込む部品を外す（中国から届かないため）
// 隠したいものがあるときは、sk-hub.jp の HTML にその要素へ data-region / data-product を付けるだけでよい（Worker は直さない）。
//
// その国から開いても日本のサイトを見たいとき: sk-hub.jp/?site=jp を開く（30 日のあいだ、地域のページへ移すのをやめる）。
// 検索エンジンのクローラー（UA に bot・crawler・spider を含むもの）には、sk-hub.jp では出し分けをしない。
const ORIGIN = "https://sk-hub.jp";
const MAIN = ["nagi", "toolbox", "study", "office", "systems"];
const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin"
};
// 応答に共通のセキュリティヘッダーを付ける（すでに付いているものは変えない）
function withSecurityHeaders(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
  return out;
}
// SK Hub Office の別サブドメイン（配信元は office リポジトリの GitHub Pages。route は wrangler.jsonc）
const OFFICE_HOST = "office.sk-hub.jp";
// リダイレクトしない静的な部品（拡張子と、Office の共通の部品の置き場所）
const ASSET_PATH = /\.(?:js|mjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|json|xml|txt|webmanifest|pdf|wasm)$/i;
const OFFICE_SHARED = [/^\/(assets|frameworks|icons)\//, /^\/shared\//, /^\/toolbox\/shared\//];

// ---- 地域の設定 ----
// products: その地域で出すプロダクト（nagi・toolbox・study・office・systems・malu・y-filter・lab）
//   ※ いまの一覧と決めごとは下の PRODUCTS と assets/regions.js（上の括弧と MAIN は以前のもの。日本と韓国は全プロダクト）
//   systems … SK Hub Systems（アカウントとログイン。study・office は、これがないと使えない）
//   plus … SK+（有料プラン）。invites … 招待制（早期アクセスの登録 /waiting/ と招待の状況 /account/invites/。日本と韓国だけ）
// countries: その国から sk-hub.jp/ を開いたとき、この地域のサイトを出す（ISO の国コード）
// ※ この Worker は単体で deploy するので、assets/regions.js と同じ内容（REGIONS・PRODUCTS・PRODUCT_PATHS・MIRROR・PRODUCT_NAMES・DESC・EEA）を持つ。
//   ズレがないことは _workers/kr/region-routing.test.mjs で確かめる
const EEA = ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IS", "IE", "IT", "LV", "LI", "LT", "LU", "MT", "NL", "NO", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "GB", "CH"];
const PRODUCTS = ["nagi", "toolbox", "systems", "invites", "study", "office", "plus", "malu", "y-filter", "yeorm"];
const PRODUCT_PATHS = {
  "y-filter": /^\/(products\/y-filter|y-filter|plans\/y-filter)(\/|$)/,
  malu: /^\/(products\/malu|dictionary)(\/|$)/,
  yeorm: /^\/(lab|qr-prj|smart-dash|lyrics)(\/|$)/,
  study: /^\/(products\/study|study|plans\/study)(\/|$)/,
  office: /^\/(products\/office|office)(\/|$)/,
  nagi: /^\/(products\/nagi|nagi)(\/|$)/,
  toolbox: /^\/(products\/toolbox|toolbox)(\/|$)/,
  systems: /^\/(sk-hub-systems|account|waiting)(\/|$)/,
  // 招待制（早期アクセスの登録と招待の状況）は、日本と大韓民国だけ
  invites: /^\/(waiting|account\/invites)(\/|$)/,
  plus: /^\/plus(\/|$)/
};
// アップデート情報の category（地域で隠すプロダクトのものは、アップデートからも隠す）
const PRODUCT_CATEGORY = { "y-filter": "Y-FILTER.", malu: "MALU", yeorm: "Lab", nagi: "Nagi", systems: "SK Hub Systems" };
// プロダクトの表示名（5 言語。/unavailable/ の案内に出す）
const PRODUCT_NAMES = {
  nagi: { ja: "Nagi", en: "Nagi", ko: "Nagi", "zh-CN": "Nagi", "zh-TW": "Nagi" },
  toolbox: { ja: "SK's Toolbox", en: "SK's Toolbox", ko: "SK's Toolbox", "zh-CN": "SK's Toolbox", "zh-TW": "SK's Toolbox" },
  systems: { ja: "SK Hub Systems", en: "SK Hub Systems", ko: "SK Hub Systems", "zh-CN": "SK Hub Systems", "zh-TW": "SK Hub Systems" },
  invites: { ja: "招待制の早期アクセス", en: "Invite-only early access", ko: "초대제 얼리 액세스", "zh-CN": "邀请制抢先体验", "zh-TW": "邀請制搶先體驗" },
  study: { ja: "SK Study", en: "SK Study", ko: "SK Study", "zh-CN": "SK Study", "zh-TW": "SK Study" },
  office: { ja: "SK Hub Office", en: "SK Hub Office", ko: "SK Hub Office", "zh-CN": "SK Hub Office", "zh-TW": "SK Hub Office" },
  plus: { ja: "SK+（有料プラン）", en: "SK+ (paid plan)", ko: "SK+(유료 플랜)", "zh-CN": "SK+（付费方案）", "zh-TW": "SK+（付費方案）" },
  malu: { ja: "MALU", en: "MALU", ko: "MALU", "zh-CN": "MALU", "zh-TW": "MALU" },
  "y-filter": { ja: "Y-FILTER.", en: "Y-FILTER.", ko: "Y-FILTER.", "zh-CN": "Y-FILTER.", "zh-TW": "Y-FILTER." },
  yeorm: { ja: "yeorm", en: "yeorm", ko: "yeorm", "zh-CN": "yeorm", "zh-TW": "yeorm" }
};
// 地域のサイトに置くページ（読むだけのページ。アプリやログインが要るものは sk-hub.jp へ移す）
// アカウントのページ（/account/・/account/invites/・/sk-hub-systems/account/）も出す。アカウントを出さない地域（cn）では、systems が隠されているので出ない。
//   ログインは地域のサイトでもできる（Google・GitHub。ログインの状態はアドレスごとなので、sk-hub.jp のアプリでは、もう一度ログインする）
const MIRROR = [
  /^\/(products|policies|updates|brand|credits|sk-hub-systems|waiting|account|plus|unavailable)\/?$/,
  /^\/(products|policies|brand|sk-hub-systems|plans)\/.+$/,
  /^\/account\/invites\/?$/
];
const REGIONS = {
  jp: {
    code: "jp", path: "", url: ORIGIN, lang: "ja", langs: ["ja", "en", "ko"], locale: "ja_JP", hreflang: "ja", countries: [],
    products: ["nagi", "toolbox", "systems", "invites", "study", "office", "plus", "malu", "y-filter", "yeorm"],
    names: { ja: "日本", en: "Japan", ko: "일본", "zh-CN": "日本", "zh-TW": "日本" }
  },
  kr: {
    code: "kr", path: "/kr", url: ORIGIN + "/kr", lang: "ko", langs: ["ko", "en", "ja"], locale: "ko_KR", hreflang: "ko", countries: ["KR"],
    // 韓国は日本と同じく全プロダクト
    products: ["nagi", "toolbox", "systems", "invites", "study", "office", "plus", "malu", "y-filter", "yeorm"],
    names: { ja: "韓国", en: "Korea", ko: "대한민국", "zh-CN": "韩国", "zh-TW": "韓國" }
  },
  cn: {
    code: "cn", path: "/cn", url: ORIGIN + "/cn", lang: "zh-CN", langs: ["zh-CN", "en"], locale: "zh_CN", hreflang: "zh-CN", countries: ["CN"],
    // 中国: Google・Firebase に届かないので、アカウントのいらない Nagi・SK's Toolbox と yeorm だけ。Google の読み込みは外す
    products: ["nagi", "toolbox", "yeorm"], dropGoogle: true,
    names: { ja: "中国大陸", en: "Mainland China", ko: "중국 대륙", "zh-CN": "中国大陆", "zh-TW": "中國大陸" }
  },
  tw: {
    code: "tw", path: "/tw", url: ORIGIN + "/tw", lang: "zh-TW", langs: ["zh-TW", "en"], locale: "zh_TW", hreflang: "zh-TW", countries: ["TW", "HK", "MO"],
    products: ["nagi", "toolbox", "systems", "yeorm"],
    names: { ja: "台湾・香港・澳門", en: "Taiwan, Hong Kong & Macao", ko: "대만·홍콩·마카오", "zh-CN": "台湾、香港、澳门", "zh-TW": "台灣・香港・澳門" }
  },
  eu: {
    code: "eu", path: "/eu", url: ORIGIN + "/eu", lang: "en", langs: ["en"], locale: "en_GB", hreflang: "", countries: EEA,
    products: ["nagi", "toolbox", "systems", "yeorm"],
    names: { ja: "ヨーロッパ（EEA・英国・スイス）", en: "Europe (EEA, UK, Switzerland)", ko: "유럽(EEA·영국·스위스)", "zh-CN": "欧洲（EEA、英国、瑞士）", "zh-TW": "歐洲（EEA、英國、瑞士）" }
  },
  global: {
    code: "global", path: "/global", url: ORIGIN + "/global", lang: "en", langs: ["en", "ja"], locale: "en_US", hreflang: "", countries: [],
    products: ["nagi", "toolbox", "systems", "yeorm"],
    names: { ja: "その他の国・地域", en: "Other countries / regions", ko: "기타 국가·지역", "zh-CN": "其他国家或地区", "zh-TW": "其他國家或地區" }
  }
};
const ORDER = ["jp", "kr", "cn", "tw", "eu", "global"];
const HOSTS = Object.fromEntries(Object.entries(REGIONS).filter(([code]) => code !== "jp").map(([code]) => [`${code}.sk-hub.jp`, code])); // 以前のサブドメイン（新しいパスへ移す）
const PATH_RE = /^\/(kr|cn|tw|eu|global)(\/.*)?$/;

const SHARED = [
  /^\/assets\//, /^\/frameworks\//, /^\/icons\//, /^\/lang\//, /^\/about\/(about\.css|about\.js)$/, /^\/korea\/[^/]+\.[a-z0-9]+$/,
  /^\/policies\/docs\//, /^\/y-filter\/(firebase-config\.js|shared\/)/, /^\/updates\/updates\.json$/,
  /^\/(waiting|account|account\/invites)\/[^/]+\.(css|js|png)$/,
  /^\/(dictionary\/ico|nagi\/ico|toolbox\/icon|study\/ico|products\/[a-z-]+|unavailable|plus|plans)\/[^/]+\.(css|js|png|webp|svg)$/
];
const CACHE_SECONDS = 60; // GitHub Pages から取ったものを Cloudflare に置いておく時間（直してから出るまで最大これだけかかる）
const SKIP_COOKIE = "sk_site";
const SKIP_DAYS = 30;

// 検索結果・共有カードに出す、地域の説明文（日本語の説明文に、その地域で出さないプロダクトの名前が入っているページ用）。
// ここにないページは、sk-hub.jp の辞書（assets/i18n/<言語>.js）に訳があればそれを使う
const DESC = {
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

function hiddenProducts(r) { return PRODUCTS.filter((p) => !r.products.includes(p)); }
// path がその地域で出さないプロダクトのものなら、そのプロダクトの id（なければ null）。PRODUCTS の順に見る
function blockedProductFor(r, path) {
  for (const p of hiddenProducts(r)) if (PRODUCT_PATHS[p].test(path)) return p;
  return null;
}
function blockedRegex(r) {
  const list = hiddenProducts(r).map((p) => PRODUCT_PATHS[p].source);
  return list.length ? new RegExp(list.join("|")) : /(?!)/;
}
// 国コード（Cloudflare の request.cf.country。ISO 3166-1 alpha-2 の大文字 2 文字）から地域を決める。
//   JP・空（不明）・XX（不明）・T1（Tor）は ""（日本の通常表示。Worker は何もしない）
//   KR / CN / TW / EU はその地域。それ以外の有効な 2 文字の国コード（US・CA・AU・SG など）は "global"
function regionForCountry(country) {
  const c = String(country || "").toUpperCase();
  if (!c || c === "JP" || c === "XX" || c === "T1") return "";
  for (const code of ORDER) if (REGIONS[code].countries.includes(c)) return code;
  if (/^[A-Z]{2}$/.test(c)) return "global";
  return "";
}
// 地域で出さないプロダクトのページに来たときの案内ページ（/unavailable/?product=<id>）
function unavailableLocation(code, product) {
  const r = REGIONS[code];
  return `${ORIGIN}${r.path}/unavailable/` + (product ? `?product=${encodeURIComponent(product)}` : "");
}

// 地域版のページに出す hreflang（元の HTML にある hreflang は消してから、これを 1 回だけ出す。同じ言語の重複は出さない）
function hreflangTags(code, path) {
  const r = REGIONS[code];
  const tags = [];
  const seen = new Set();
  const add = (hl, href) => {
    if (!hl || seen.has(hl)) return;
    seen.add(hl);
    tags.push(`<link rel="alternate" hreflang="${hl}" href="${href}">`);
  };
  add(r.hreflang, `${ORIGIN}${r.path}${path}`);
  add("ja", `${ORIGIN}${path}`);
  add("x-default", `${ORIGIN}${path}`);
  return tags.join("");
}

// sk-hub.jp の訳の辞書（assets/i18n/<言語>.js の window.SK_I18N_DICT）。言語ごとに、しばらく覚えておく
const dictCache = {};
async function dictFor(lang) {
  const hit = dictCache[lang];
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.dict;
  let dict = hit ? hit.dict : {};
  try {
    const r = await fetch(`${ORIGIN}/assets/i18n/${lang}.js`, { cf: { cacheTtl: CACHE_SECONDS, cacheEverything: true } });
    const t = await r.text();
    dict = JSON.parse(t.slice(t.indexOf("{")).replace(/;\s*$/, ""));
    dictCache[lang] = { dict, at: Date.now() };
  } catch (e) { /* 取れなければ前のまま（なければ訳なし） */ }
  return dict;
}

// 地域の印と、出さないもの（window.SK_REGION・SK_BLOCKED・SK_HIDDEN_CATEGORIES。assets/site.js のメニューとアップデート情報が見る）と、
// 言語を選んでいなければ地域の言語（i18n.js より前に入れる）
function bootScript(code, r) {
  const hidden = hiddenProducts(r);
  const blocked = hidden.map((p) => PRODUCT_PATHS[p].source);
  const cats = hidden.map((p) => PRODUCT_CATEGORY[p]).filter(Boolean);
  const mirror = MIRROR.map((re) => re.source);
  // あとから作られるリンク（メニューなど）にも、地域のパスを付ける（読むページだけ。アプリや日本のページは付けない）
  const fixer = `(function(){var P=${JSON.stringify(r.path)},M=${JSON.stringify(mirror)}.map(function(x){return new RegExp(x)}),B=new RegExp(${JSON.stringify(blocked.join("|") || "(?!)")});` +
    `function f(a){var h=a.getAttribute&&a.getAttribute("href");if(!h||h.charAt(0)!=="/"||h.charAt(1)==="/")return;var p=h.split(/[?#]/)[0];if(p===P||p.indexOf(P+"/")===0)return;` +
    `if(p==="/"||(M.some(function(re){return re.test(p)})&&!B.test(p)))a.setAttribute("href",P+h);}` +
    `function all(n){if(n.nodeType!==1)return;if(n.tagName==="A")f(n);var l=n.querySelectorAll?n.querySelectorAll('a[href^="/"]'):[];for(var i=0;i<l.length;i++)f(l[i]);}` +
    `new MutationObserver(function(ms){ms.forEach(function(m){m.addedNodes.forEach(all)})}).observe(document.documentElement,{childList:true,subtree:true});` +
    `document.addEventListener("DOMContentLoaded",function(){all(document.documentElement)});})();`;
  return "<script>" +
    `window.SK_REGION=${JSON.stringify(code)};window.SK_REGION_PREFIX=${JSON.stringify(r.path)};window.SK_BLOCKED=${JSON.stringify(blocked)};window.SK_HIDDEN_CATEGORIES=${JSON.stringify(cats)};` +
    fixer +
    `(function(){try{if(!localStorage.getItem("sk_lang"))localStorage.setItem("sk_lang",${JSON.stringify(r.lang)});}catch(e){}})();` +
    "</script>";
}

function isBot(request) {
  return /bot|crawler|spider|slurp|facebookexternalhit|preview/i.test(request.headers.get("User-Agent") || "");
}
function wantsJapanese(request) {
  return new RegExp("(?:^|;\\s*)" + SKIP_COOKIE + "=jp(?:;|$)").test(request.headers.get("Cookie") || "");
}
function isHtml(res) {
  return (res.headers.get("Content-Type") || "").includes("text/html");
}

// 上流（GitHub Pages）の応答から、サーバー情報のヘッダーを取り除く
function clean(res) {
  const out = new Response(res.body, res);
  for (const h of ["x-github-request-id", "x-served-by", "x-cache", "x-cache-hits", "x-timer", "x-fastly-request-id", "via"]) out.headers.delete(h);
  return out;
}

// HTML を地域向けに整える（regionUrl は地域のサイトのとき、そのページのアドレス。sk-hub.jp/ のときは null）
async function localize(res, code, regionUrl) {
  if (!isHtml(res)) return res;
  const r = REGIONS[code];
  const rw = new HTMLRewriter()
    .on("head", { element(el) { el.prepend(bootScript(code, r), { html: true }); } })
    .on('[data-region="jp"]', { element(el) { el.remove(); } })
    .on('[data-region="kr"]', { element(el) { el.removeAttribute("hidden"); } });
  for (const p of hiddenProducts(r)) {
    rw.on(`[data-product="${p}"]`, { element(el) { el.remove(); } });
    if (PRODUCT_CATEGORY[p]) rw.on(`[data-updates-filter="${PRODUCT_CATEGORY[p]}"]`, { element(el) { el.remove(); } });
  }
  if (r.dropGoogle) {
    // 中国から届かない Google Fonts と Google アナリティクスを読み込まない（文字は端末の文字になる）
    rw.on('script[src$="/fonts.js"]', { element(el) { el.remove(); } })
      .on('script[src$="/analytics.js"]', { element(el) { el.remove(); } });
  }
  // ページの中の、読むページへのリンクに、地域のパスを付ける（あとから作られるものは、bootScript のスクリプトが付ける）
  const blocked = blockedRegex(r);
  rw.on('a[href^="/"]', { element(el) {
    const h = el.getAttribute("href") || "";
    if (h.startsWith("//")) return;
    const p = h.split(/[?#]/)[0];
    if (p === r.path || p.startsWith(r.path + "/")) return;
    if (p === "/" || (MIRROR.some((re) => re.test(p)) && !blocked.test(p))) el.setAttribute("href", r.path + h);
  } });
  if (regionUrl) {
    const path = new URL(regionUrl).pathname.slice(r.path.length) || "/";
    const dict = await dictFor(r.lang);
    const tr = (text) => dict[text] || text;
    const desc = (text) => (DESC[code] && DESC[code][path]) || tr(text);
    let title = "";
    rw.on('link[rel="canonical"]', { element(el) { el.setAttribute("href", regionUrl); } })
      .on('meta[property="og:url"]', { element(el) { el.setAttribute("content", regionUrl); } })
      .on('meta[property="og:locale"]', { element(el) { el.setAttribute("content", r.locale); } })
      // 元の HTML の hreflang（build が入れている 5 本）は消す。同じ言語が二重にならないよう、下で 1 回だけ出す
      .on('link[rel="alternate"][hreflang]', { element(el) { el.remove(); } })
      // 検索エンジンは JavaScript の訳を読まないことがあるので、タイトルと説明文は Worker で地域の言語にしておく
      .on("title", { text(t) {
        title += t.text; t.remove();
        if (t.lastInTextNode) { t.replace(tr(title.trim()), { html: false }); title = ""; }
      } })
      .on('meta[name="description"]', { element(el) { el.setAttribute("content", desc(el.getAttribute("content") || "")); } })
      .on('meta[property="og:description"]', { element(el) { el.setAttribute("content", desc(el.getAttribute("content") || "")); } })
      .on('meta[property="og:title"]', { element(el) { el.setAttribute("content", tr(el.getAttribute("content") || "")); } })
      // 日本版と地域版を検索エンジンに伝える
      .on("head", { element(el) { el.append(hreflangTags(code, path), { html: true }); } });
  }
  return rw.transform(res);
}

async function upstream(path, search, request) {
  return fetch(new URL(path + search, ORIGIN).toString(), {
    method: request.method,
    redirect: "manual",
    headers: { "User-Agent": "sk-region-worker", "Accept": request.headers.get("Accept") || "*/*" },
    cf: { cacheTtl: CACHE_SECONDS, cacheEverything: true }
  });
}

// sk-hub.jp/<地域>/… を出す（path は、地域のパスを除いた、sk-hub.jp 上のパス）
async function regionPath(request, url, code, path) {
  const r = REGIONS[code];
  const blocked = blockedRegex(r);
  const base = ORIGIN + r.path;
  if (path === "/sitemap.xml") {
    // sk-hub.jp の sitemap から、この地域で出すページだけを選んで、日本版を alternate に付ける
    let paths = ["/"];
    try {
      const xml = await (await fetch(ORIGIN + "/sitemap.xml", { cf: { cacheTtl: 3600, cacheEverything: true } })).text();
      for (const m of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
        const p = new URL(m[1]).pathname;
        if (p !== "/" && !blocked.test(p) && MIRROR.some((re) => re.test(p))) paths.push(p);
      }
    } catch (e) { /* 取れなければトップだけ */ }
    const self = r.hreflang ? (p) => `<xhtml:link rel="alternate" hreflang="${r.hreflang}" href="${base}${p}"/>` : () => "";
    const items = paths.map((p) => `  <url><loc>${base}${p}</loc>` + self(p) +
      `<xhtml:link rel="alternate" hreflang="ja" href="${ORIGIN}${p}"/></url>`).join("\n");
    const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${items}\n</urlset>\n`;
    return new Response(body, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
  }

  const shared = SHARED.some((re) => re.test(path));
  if (shared) return Response.redirect(ORIGIN + path + url.search, 302); // 共通の部品は、地域のパスの外にある
  // その地域で出さないプロダクトのページは、黙ってトップへ飛ばさず、専用の案内ページへ（?product=<id>）
  if (blocked.test(path)) {
    return new Response(null, {
      status: 302,
      headers: { Location: unavailableLocation(code, blockedProductFor(r, path)), "Cache-Control": "private, no-cache" }
    });
  }
  if (!MIRROR.some((re) => re.test(path)) && path !== "/") {
    // 読むだけのページでないもの（アプリ・ログイン・日本向けのページなど）は、sk-hub.jp の同じページへ。
    // 言語は別の場所に保存されるので、まだ選んでいない人がその地域の言語のまま開けるよう ?hl= を付ける（assets/i18n.js）
    const to = new URL(path + url.search, ORIGIN);
    if (!to.searchParams.has("hl")) to.searchParams.set("hl", r.lang);
    return Response.redirect(to.toString(), 302);
  }

  const res = await upstream(path, url.search, request);

  // GitHub Pages の移動（/products → /products/ など）を、地域のパスに合わせる
  if (res.status >= 300 && res.status < 400) {
    let target = res.headers.get("Location") || "";
    try {
      const u = new URL(target, ORIGIN);
      target = u.origin === ORIGIN ? base + u.pathname + u.search + u.hash : u.toString();
    } catch (e) { /* そのまま返す */ }
    return new Response(null, { status: res.status, headers: { Location: target } });
  }
  if (res.status === 404) return Response.redirect(ORIGIN + path + url.search, 302);

  const out = clean(await localize(res, code, base + path));
  // 中身が整えてある HTML は、ブラウザに長く置かせない（隠すものを直したらすぐ出るように）。ほかはそのまま置く
  out.headers.set("Cache-Control", isHtml(res) ? "private, no-cache" : `public, max-age=${CACHE_SECONDS}`);
  return out;
}

// sk-hub.jp/account/ → account.sk-hub.jp（env.ACCOUNT_SUBDOMAIN が "1" のときだけ。wrangler.jsonc の vars）。
//   ログインの引き継ぎ（api.sk-hub.jp）が揃うまでは "0"。account.sk-hub.jp の Worker（_workers/account）が取りに来たときは移さない
function accountRedirect(request, url, env) {
  if (!env || env.ACCOUNT_SUBDOMAIN !== "1" || request.headers.get("X-SK-Account-Proxy")) return null;
  const m = /^\/account(\/invites)?\/?$/.exec(url.pathname);
  if (!m) return null;
  return new Response(null, {
    status: 302,
    headers: { Location: "https://account.sk-hub.jp" + (m[1] ? "/invites/" : "/") + url.search, "Cache-Control": "private, no-cache" }
  });
}

async function apexHost(request, url, country, env) {
  if (request.method !== "GET" && request.method !== "HEAD") return fetch(request);
  const toAccount = accountRedirect(request, url, env);
  if (toAccount) return toAccount;

  // ?site=jp … 日本のサイトを見る。30 日のあいだ、現地の地域サイトへ移すのをやめる印をつける
  if (url.searchParams.get("site") === "jp") {
    const res = await fetch(request);
    const out = new Response(res.body, res);
    out.headers.append("Set-Cookie", `${SKIP_COOKIE}=jp; Path=/; Max-Age=${SKIP_DAYS * 86400}; Secure; SameSite=Lax`);
    out.headers.set("Cache-Control", "private, no-cache");
    return out;
  }
  // 現地（その地域の国）から開いたら、その地域の専用サイトを出す。
  //   トップ・読むだけのページ → 地域サイトの同じページ、その地域で出さないプロダクト → 地域サイトの専用の案内ページ。
  //   アプリ（出すもの）・共通の部品は、そのまま。検索エンジンのクローラーと、日本を選んだ人（?site=jp）には何もしない
  const code = regionForCountry(country);
  if (!code || wantsJapanese(request) || isBot(request)) return fetch(request);
  const r = REGIONS[code];
  const path = url.pathname;
  if (SHARED.some((re) => re.test(path))) return fetch(request);
  // その地域で出さないプロダクトのページは、黙って通さず専用の案内ページへ（Global も同じ）
  if (blockedRegex(r).test(path)) {
    return new Response(null, {
      status: 302,
      headers: { Location: unavailableLocation(code, blockedProductFor(r, path)), "Cache-Control": "private, no-cache", "Vary": "Cookie" }
    });
  }
  // Global（JP / KR / CN / TW / EU 以外）は、出さないプロダクトの直アクセスだけを案内する。
  //   トップ / や公開中のページ（Nagi・Toolbox など）は、日本と同じようにそのまま（検索から来た人を勝手に移さない）
  if (code === "global") return fetch(request);
  let to = "";
  if (path === "/") to = "/";
  else if (MIRROR.some((re) => re.test(path))) to = path + url.search;
  if (!to) return fetch(request);
  return new Response(null, {
    status: 302,
    headers: { Location: `${ORIGIN}${r.path}${to}`, "Cache-Control": "private, no-cache", "Vary": "Cookie" }
  });
}

// office.sk-hub.jp（SK Hub Office）は日本と韓国だけに出す。
//   CN / TW / EU / Global からページを開いたときだけ、https://sk-hub.jp/<地域>/unavailable/?product=office へ 302 する。
//   日本・韓国・国が不明・?site=jp（日本を選んだ人）・ボット・静的アセット・共通の部品・スクリプトの fetch・GET/HEAD 以外は、そのまま配信元へ通す。
//   ※ この Worker の route（wrangler.jsonc の office.sk-hub.jp/*）が効くのは、office.sk-hub.jp の DNS がプロキシ済み（オレンジの雲）のときだけ
function officeAsset(path) {
  return ASSET_PATH.test(path) || OFFICE_SHARED.some((re) => re.test(path));
}
async function officeHost(request, url, country) {
  if (request.method !== "GET" && request.method !== "HEAD") return fetch(request);
  if (wantsJapanese(request) || isBot(request)) return fetch(request);
  const code = regionForCountry(country);
  if (!code || code === "kr") return fetch(request); // 日本（""）と韓国はそのまま
  const path = url.pathname;
  if (officeAsset(path)) return fetch(request);
  // ページを開くリクエスト（アドレス入力・リンク）だけを案内する。スクリプトの fetch など（Sec-Fetch-Mode: cors / no-cors）と JSON などは通す
  const mode = request.headers.get("Sec-Fetch-Mode") || "";
  const accept = request.headers.get("Accept") || "";
  if (mode ? mode !== "navigate" : (accept && !accept.includes("text/html"))) return fetch(request);
  return new Response(null, {
    status: 302,
    headers: { Location: unavailableLocation(code, "office"), "Cache-Control": "private, no-cache", "Vary": "Cookie" }
  });
}

async function handle(request, env) {
    const url = new URL(request.url);
    const country = (request.cf && request.cf.country) || "";
    // office.sk-hub.jp（SK Hub Office の別サブドメイン）は、未対応の地域からのページ表示だけ案内へ
    if (url.hostname === OFFICE_HOST) return officeHost(request, url, country);
    // 以前のサブドメイン（kr.sk-hub.jp など）は、新しいパスへ移す
    const oldCode = HOSTS[url.hostname];
    if (oldCode) return Response.redirect(ORIGIN + REGIONS[oldCode].path + url.pathname + url.search, 301);
    const m = PATH_RE.exec(url.pathname);
    if (m) {
      if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
      if (!m[2]) return Response.redirect(`${ORIGIN}/${m[1]}/${url.search}`, 301); // /kr → /kr/
      return regionPath(request, url, m[1], m[2]);
    }
    return apexHost(request, url, country, env);
}

export default {
  async fetch(request, env) {
    return withSecurityHeaders(await handle(request, env));
  }
};
