// SK Hub Systems アクセスチェック
// RedFlag Checker OSS by Sentaro（search3958/search3958.github.io の frameworks/check-oss.js）を SK 向けに改変したものです。
// 元ファイル: "You are permitted to freely modify this file."
//
// 使い方: <script src="/frameworks/check.js" defer></script>
//         規約・サポートなど、ブロック中の人も読めるべきページは ?check=none を付ける
//         （同意カードと情報ウィジェットは出るが、リダイレクトはしない）
(function() {
    "use strict";

    // SK's Toolbox を LINE のミニアプリとして開いているときは、同意カード・情報ウィジェット・チェックを出さない
    //（/toolbox/shared/line.js。規約とポリシーは、Toolbox の設定・LINE の同意の画面から読める）
    if ((function () { try { return /[?&]line=/.test(location.search) || /[?&]liff\.state=/.test(location.search) || !!sessionStorage.getItem("sk_line"); } catch (e) { return false; } })()) return;

    const LOG_PREFIX = "[SKHubCheck]";
    const HEAVY_SCRIPT_ATTR = "data-RedCheckOSS-heavy-script";

    const SCRIPT_SOURCE = (() => {
        try {
            const currentScript = document.currentScript;

            if (currentScript && currentScript.src) {
                return currentScript.src;
            }

            const scripts = document.getElementsByTagName("script");

            for (let index = scripts.length - 1; index >= 0; index -= 1) {
                const script = scripts[index];

                if (!script || typeof script.src !== "string" || !script.src) {
                    continue;
                }

                try {
                    const scriptUrl = new URL(script.src, document.baseURI);
                    if (scriptUrl.pathname.endsWith("/check.js")) {
                        return scriptUrl.href;
                    }
                } catch (error) {
                    console.error(
                        `${LOG_PREFIX} ❌ Script URL parse error:`,
                        error
                    );
                }
            }

            return "";
        } catch (error) {
            console.error(
                `${LOG_PREFIX} ❌ Script source detection error:`,
                error
            );
            return "";
        }
    })();

    const SCRIPT_CHECK_MODE = (() => {
        if (!SCRIPT_SOURCE) {
            return null;
        }

        try {
            return new URL(
                SCRIPT_SOURCE,
                document.baseURI
            ).searchParams.get("check");
        } catch (error) {
            console.error(
                `${LOG_PREFIX} ❌ check.js query parse error:`,
                error
            );
            return null;
        }
    })();

    const RedCheckOSS = {
        CONFIG: {
            // SK Hub Systems（Firebase プロジェクト y-filter-systems）
            // 値は y-filter/firebase-config.js と同じ。Firestore のルールは y-filter リポジトリの systems/firestore.rules（hub_access_logs・hub_blocklist）。
            HUB: {
                FIREBASE_PROJECT_ID: "y-filter-systems",
                FIREBASE_API_KEY: "AIzaSyB4gqzPEPyP0NrEJw33-OTAxUrF48MmiuI",
                LOG_COLLECTION: "hub_access_logs",
                BLOCKLIST_COLLECTION: "hub_blocklist",
                // Phase 5-B: true のときは data.sk-hub.jp の公開 API（GET /hub/blocklist/:uuid・POST /hub/access-logs）を使う
                //   （OFF のあいだは、これまでどおり Firestore の REST）。切り替えるときは各ページの CSP connect-src に https://data.sk-hub.jp を足す（Phase 5-E）
                DATA_API: false,
                DATA_ORIGIN: "https://data.sk-hub.jp"
            },
            ENTRY_URL:
                "/usercheck/entry.html",
            BLOCKED_URL:
                "/usercheck/blocked.html",
            ABOUT_URL:
                "/about/",
            POLICIES_URL:
                "/policies/",
            SYSTEMS_URL:
                "/sk-hub-systems/",
            // 右下に出すアイコン（暗い背景のボタンなので、白〜水色の SK アイコン。64px を 22px で表示）
            ICON_URL:
                window.SK_CHECK_ICON || "/assets/sk-dark.png", // ブランドごとに変えるときは、読み込む前に window.SK_CHECK_ICON を入れる（yeorm・OBANG）
            UUID_KEY:
                "skhub_uuid",
            TERMS_ACCEPTED_KEY:
                "skhub_terms_accepted",
            TERMS_NOTICE_SHOWN_KEY:
                "skhub_terms_notice_shown",
            // check.js からの相対パス
            HEAVY_SCRIPT_NAME:
                "check-heavy.js"
        },

        STATE: {
            scriptSource: SCRIPT_SOURCE,
            checkMode: SCRIPT_CHECK_MODE,
            uuid: null,
            termsState: null,
            serverStatus: null,
            // ブロックリストの照会に成功して判定できたか（通信エラーのときは false）。古い check-heavy.js が verified を返さないときは true 扱い
            serverVerified: null,
            // 最後にサーバーへ照会した時刻（「HH:MM 確認」の表示に使う）
            checkedAt: null,
            // 読み込んだ check-heavy.js（「もう一度確認」で使う）
            heavy: null,
            initialized: false,
            heavyLoadPromise: null
        },

        async init() {
            console.log(
                `${LOG_PREFIX} 🔧 MODE=${
                    this.STATE.checkMode === "none"
                        ? "check=none"
                        : "normal"
                }`
            );

            // Heavy is mandatory and is loaded before any core processing.
            let heavy;
            try {
                heavy = await this.loadHeavyScript();
            } catch (error) {
                console.error(
                    `${LOG_PREFIX} ❌ Heavy module is required but failed to load:`,
                    error
                );
                return;
            }

            if (
                !heavy ||
                typeof heavy.generateUUID !== "function" ||
                typeof heavy.checkServerStatus !== "function"
            ) {
                console.error(
                    `${LOG_PREFIX} ❌ Heavy core is unavailable`
                );
                return;
            }

            this.STATE.heavy = heavy;

            let termsState = null;

            try {
                termsState = localStorage.getItem(this.CONFIG.TERMS_ACCEPTED_KEY);
                this.STATE.termsState = termsState;
            } catch (error) {
                console.error(
                    `${LOG_PREFIX} ❌ Failed to read termsAccepted:`,
                    error
                );
            }

            const termsPending =
                termsState === null ||
                (typeof termsState === "string" && termsState.trim() === "");

            let noticeShown = false;

            try {
                noticeShown =
                    localStorage.getItem(
                        this.CONFIG.TERMS_NOTICE_SHOWN_KEY
                    ) === "true";
            } catch (error) {
                console.error(
                    `${LOG_PREFIX} ❌ Failed to read initial notice state:`,
                    error
                );
            }

            // まだ同意していない（「同意して閉じる」も「同意しない」も押していない）: 押すまで、どのページでも帯を出す。
            // 同意するまでは、アクセスチェックの記録を送らない（SK 利用規約 第二条2・SK プライバシーポリシー 第三条5）
            if (termsPending) {
                const injected = this.injectConsentCard();

                if (!injected) {
                    console.error(
                        `${LOG_PREFIX} ❌ Initial consent UI injection failed`
                    );
                    return;
                }

                try {
                    localStorage.setItem(
                        this.CONFIG.TERMS_NOTICE_SHOWN_KEY,
                        "true"
                    );
                } catch (error) {
                    console.error(
                        `${LOG_PREFIX} ❌ Failed to save initial notice flag:`,
                        error
                    );
                }

                return;
            }

            if (termsState === "false") {
                if (this.STATE.checkMode !== "none") {
                    window.location.replace(this.CONFIG.ENTRY_URL);
                }
                // 同意していない人の情報はサーバーに送らない
                return;
            }

            let uuid = null;

            try {
                uuid = localStorage.getItem(this.CONFIG.UUID_KEY);
            } catch (error) {
                console.error(
                    `${LOG_PREFIX} ❌ Failed to read UUID:`,
                    error
                );
            }

            if (!uuid) {
                try {
                    uuid = heavy.generateUUID();
                    localStorage.setItem(this.CONFIG.UUID_KEY, uuid);
                } catch (error) {
                    console.error(
                        `${LOG_PREFIX} ❌ Failed to generate/save UUID:`,
                        error
                    );
                    return;
                }
            }

            this.STATE.uuid = uuid;

            try {
                const serverResult =
                    await heavy.checkServerStatus(uuid, this.CONFIG.HUB);

                this.STATE.serverStatus =
                    serverResult.status;
                this.STATE.serverVerified =
                    serverResult.verified !== false;
                this.STATE.checkedAt = new Date();

                if (
                    this.STATE.checkMode !== "none" &&
                    serverResult.status === "blocked"
                ) {
                    window.location.replace(
                        this.CONFIG.BLOCKED_URL
                    );
                    return;
                }

                if (termsPending) {
                    try {
                        localStorage.setItem(
                            this.CONFIG.TERMS_ACCEPTED_KEY,
                            "true"
                        );
                        this.STATE.termsState = "true";
                    } catch (error) {
                        console.error(
                            `${LOG_PREFIX} ❌ Failed to save termsAccepted:`,
                            error
                        );
                    }
                }

                this.injectViewTransitionStyle();
                this.injectInfoWidget();
                this.STATE.initialized = true;
                document.dispatchEvent(new CustomEvent("skhub:ready", { detail: { uuid } }));
            } catch (error) {
                console.error(
                    `${LOG_PREFIX} ❌ Heavy module execution failed:`,
                    error
                );
            }
        },

        async loadHeavyScript() {
            if (
                window.RedCheckOSSHeavy &&
                typeof window.RedCheckOSSHeavy.checkServerStatus === "function" &&
                typeof window.RedCheckOSSHeavy.generateUUID === "function"
            ) {
                return window.RedCheckOSSHeavy;
            }

            if (this.STATE.heavyLoadPromise) {
                return this.STATE.heavyLoadPromise;
            }

            this.STATE.heavyLoadPromise = new Promise((resolve, reject) => {
                const target =
                    document.head ||
                    document.documentElement;

                if (!target) {
                    reject(
                        new Error("No valid script injection target")
                    );
                    return;
                }

                const existingScript =
                    document.querySelector(
                        `script[${HEAVY_SCRIPT_ATTR}="true"]`
                    );

                if (existingScript) {
                    if (
                        window.RedCheckOSSHeavy &&
                        typeof window.RedCheckOSSHeavy.checkServerStatus === "function" &&
                        typeof window.RedCheckOSSHeavy.generateUUID === "function"
                    ) {
                        resolve(window.RedCheckOSSHeavy);
                        return;
                    }
                }

                let heavyUrl;

                try {
                    heavyUrl = new URL(
                        this.CONFIG.HEAVY_SCRIPT_NAME,
                        this.STATE.scriptSource ||
                            document.baseURI ||
                            window.location.href
                    ).href;
                } catch (error) {
                    reject(error);
                    return;
                }

                const script = document.createElement("script");
                script.src = heavyUrl;
                script.async = false;
                script.setAttribute(HEAVY_SCRIPT_ATTR, "true");

                script.onload = () => {
                    if (
                        window.RedCheckOSSHeavy &&
                        typeof window.RedCheckOSSHeavy.checkServerStatus === "function" &&
                        typeof window.RedCheckOSSHeavy.generateUUID === "function"
                    ) {
                        resolve(window.RedCheckOSSHeavy);
                        return;
                    }

                    reject(
                        new Error("RedCheckOSSHeavy global was not initialized")
                    );
                };

                script.onerror = () => {
                    reject(
                        new Error(`Failed to load ${heavyUrl}`)
                    );
                };

                target.appendChild(script);
            });

            try {
                return await this.STATE.heavyLoadPromise;
            } catch (error) {
                this.STATE.heavyLoadPromise = null;
                throw error;
            }
        },

        injectConsentCard() {
            if (!document.body || !document.head) {
                return false;
            }

            if (
                document.querySelector(
                    '[data-RedCheckOSS-consent-card="true"]'
                )
            ) {
                return true;
            }

            this.removeInfoWidget();

            const style = document.createElement("style");
            style.setAttribute(
                "data-RedCheckOSS-style",
                "consent-card"
            );
            // 初回の案内は、画面の下いっぱいの帯（スマホでは文とボタンを 2 段に）
            style.textContent = `
                .RedCheckOSS-consent-card{
                    position:fixed;
                    left:0;
                    right:0;
                    bottom:0;
                    z-index:2147483647;
                    box-sizing:border-box;
                    font-family:Inter,"Noto Sans JP",system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
                    animation:RedCheckOSS-bar-in .35s cubic-bezier(.22,1,.36,1) both;
                }
                @keyframes RedCheckOSS-bar-in{from{transform:translateY(100%)}to{transform:none}}
                .RedCheckOSS-consent-card__panel{
                    display:flex;
                    align-items:center;
                    gap:12px 20px;
                    box-sizing:border-box;
                    width:100%;
                    padding:12px max(16px,calc((100% - 1120px) / 2)) calc(12px + env(safe-area-inset-bottom));
                    background:#fff;
                    color:#1d1d1f;
                    border-top:1px solid #e3e5e8;
                    box-shadow:0 -6px 24px rgba(0,0,0,.08);
                }
                .RedCheckOSS-consent-card__text{
                    flex:1;
                    min-width:0;
                    margin:0;
                    color:#3a3a3c;
                    font-size:13px;
                    line-height:1.65;
                }
                .RedCheckOSS-consent-card__title{
                    margin:0 6px 0 0;
                    color:#1d1d1f;
                    font-size:13px;
                    font-weight:700;
                }
                .RedCheckOSS-consent-card__text a{
                    color:#2563eb;
                    text-decoration:underline;
                    text-underline-offset:2px;
                }
                .RedCheckOSS-consent-card__actions{
                    display:flex;
                    align-items:center;
                    gap:8px;
                    flex:none;
                }
                .RedCheckOSS-consent-card__extra:empty{display:none}
                .RedCheckOSS-consent-card__extra{margin-right:6px}
                .RedCheckOSS-consent-card__button{
                    display:inline-flex;
                    align-items:center;
                    justify-content:center;
                    min-height:34px;
                    box-sizing:border-box;
                    padding:0 14px;
                    border:0;
                    border-radius:999px;
                    font:inherit;
                    font-size:12.5px;
                    font-weight:600;
                    line-height:1;
                    white-space:nowrap;
                    cursor:pointer;
                    transition:background-color .15s ease,opacity .15s ease;
                }
                .RedCheckOSS-consent-card__button--deny{
                    background:#f0f1f3;
                    color:#1d1d1f;
                }
                .RedCheckOSS-consent-card__button--deny:hover{background:#e6e7ea}
                .RedCheckOSS-consent-card__button--agree{
                    background:#2563eb;
                    color:#fff;
                }
                .RedCheckOSS-consent-card__button--agree:hover{background:#1d4fd8}
                @media(max-width:720px){
                    .RedCheckOSS-consent-card__panel{flex-direction:column;align-items:stretch;gap:10px}
                    .RedCheckOSS-consent-card__actions{flex-wrap:wrap}
                    .RedCheckOSS-consent-card__extra{flex:1 1 100%;margin-right:0}
                    .RedCheckOSS-consent-card__button{flex:1}
                }
                @media(prefers-reduced-motion:reduce){
                    .RedCheckOSS-consent-card{animation:none}
                    .RedCheckOSS-consent-card__button{transition:none}
                }
            `;

            const card = document.createElement("div");
            const panel = document.createElement("div");

            card.className = "RedCheckOSS-consent-card";
            card.setAttribute(
                "data-RedCheckOSS-consent-card",
                "true"
            );

            panel.className = "RedCheckOSS-consent-card__panel";
            panel.setAttribute("role", "region");
            panel.setAttribute(
                "aria-labelledby",
                "RedCheckOSS-consent-card-title"
            );

            // 多言語（assets/i18n.js があるページだけ。ないページは日本語）
            const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
            const tx = (s) => esc(window.SKI18N ? window.SKI18N.t(s) : s);
            const lx = (u) => (window.SKI18N ? window.SKI18N.path(u) : u);
            const policy = (hash, label) => `<a href="${lx(this.CONFIG.POLICIES_URL)}#${hash}" target="_blank" rel="noopener noreferrer">${tx(label)}</a>`;
            // 文の中の {terms}・{privacy} をリンクにする（文は訳してから入れ替える）
            const sentence = tx("使う前に、{terms}と{privacy}を確認して、同意してください。")
                .replace("{terms}", policy("sk-terms", "利用規約"))
                .replace("{privacy}", policy("sk-privacy", "プライバシーポリシー"));
            // __extra … ほかのスクリプトが選択肢を足す場所（assets/analytics.js がアクセス解析のスイッチを入れる）
            panel.innerHTML = `
                <p class="RedCheckOSS-consent-card__text"><strong
                    id="RedCheckOSS-consent-card-title"
                    class="RedCheckOSS-consent-card__title"
                >${tx("ようこそ！")}</strong>${sentence}</p>
                <div class="RedCheckOSS-consent-card__actions">
                    <div class="RedCheckOSS-consent-card__extra" data-RedCheckOSS-consent-extra></div>
                    <button
                        type="button"
                        class="RedCheckOSS-consent-card__button RedCheckOSS-consent-card__button--deny"
                        data-RedCheckOSS-consent-action="deny"
                    >${tx("同意しない")}</button>
                    <button
                        type="button"
                        class="RedCheckOSS-consent-card__button RedCheckOSS-consent-card__button--agree"
                        data-RedCheckOSS-consent-action="agree"
                    >${tx("同意して閉じる")}</button>
                </div>
            `;

            const agreeButton =
                panel.querySelector(
                    '[data-RedCheckOSS-consent-action="agree"]'
                );
            const denyButton =
                panel.querySelector(
                    '[data-RedCheckOSS-consent-action="deny"]'
                );

            if (!agreeButton || !denyButton) {
                return false;
            }

            agreeButton.addEventListener("click", () => {
                try {
                    localStorage.setItem(this.CONFIG.TERMS_ACCEPTED_KEY, "true");
                    this.STATE.termsState = "true";
                    card.remove();
                    this.init().catch(error => {
                        console.error(
                            `${LOG_PREFIX} ❌ Init failed after agreement:`,
                            error
                        );
                    });
                } catch (error) {
                    console.error(
                        `${LOG_PREFIX} ❌ Agreement handling failed:`,
                        error
                    );
                }
            });

            denyButton.addEventListener("click", () => {
                try {
                    localStorage.setItem(this.CONFIG.TERMS_ACCEPTED_KEY, "false");
                    this.STATE.termsState = "false";
                    window.location.replace(this.CONFIG.ENTRY_URL);
                } catch (error) {
                    console.error(
                        `${LOG_PREFIX} ❌ Deny handling failed:`,
                        error
                    );
                }
            });

            document.head.appendChild(style);
            card.appendChild(panel);
            document.body.appendChild(card);
            return true;
        },

        injectInfoWidget() {
            if (!document.body || !document.head) {
                return false;
            }

            if (
                document.querySelector(
                    '[data-RedCheckOSS-consent-card="true"]'
                )
            ) {
                return false;
            }

            if (
                document.querySelector(
                    '[data-RedCheckOSS-info-widget="true"]'
                )
            ) {
                this.setupLogoDiagnostic();
                return true;
            }

            const style = document.createElement("style");
            style.setAttribute(
                "data-RedCheckOSS-style",
                "info-widget"
            );
            style.textContent = `
                .RedCheckOSS-info-widget{
                    position:fixed;
                    right:16px;
                    bottom:16px;
                    z-index:2147483646;
                    display:flex;
                    flex-direction:row-reverse;
                    align-items:stretch;
                    gap:0;
                    padding:5px;
                    background:rgba(0,0,0,.3);
                    border:none;
                    border-radius:99px;
                    corner-shape:superellipse(1.5);
                    backdrop-filter:blur(4px);
                    -webkit-backdrop-filter:blur(4px);
                    font-family:Inter,"Noto Sans JP",system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
                    cursor:pointer;
                }
                .RedCheckOSS-info-widget:hover{background:rgba(0,0,0,.8)}
                .RedCheckOSS-info-widget__toggle{
                    display:flex;
                    align-items:center;
                    justify-content:center;
                    flex:0 0 20px;
                    width:20px;
                    height:20px;
                    padding:0;
                    margin:2px;
                    border:0;
                    color:#fff9;
                }
                .RedCheckOSS-info-widget__toggle img{
                    display:block;
                    width:22px;
                    height:22px;
                    border-radius:6px;
                }
                /* 横に伸びるのではなく、アイコンの上にカードがふわっと開く（右下から） */
                .RedCheckOSS-info-widget__links{
                    position:absolute;
                    right:0;
                    bottom:100%;
                    margin-bottom:10px;
                    display:flex;
                    flex-direction:column;
                    gap:2px;
                    min-width:244px;
                    padding:6px;
                    background:rgba(28,28,30,.94);
                    border-radius:20px;
                    corner-shape:superellipse(1.5);
                    box-shadow:0 12px 36px rgba(0,0,0,.28);
                    -webkit-backdrop-filter:blur(14px);
                    backdrop-filter:blur(14px);
                    opacity:0;
                    visibility:hidden;
                    pointer-events:none;
                    transform:translateY(8px) scale(.94);
                    transform-origin:100% 100%;
                    transition:opacity .18s ease,transform .22s cubic-bezier(.2,.8,.2,1),visibility 0s linear .22s;
                }
                /* アイコンとカードのすき間でも、閉じないように */
                .RedCheckOSS-info-widget__links::after{content:"";position:absolute;left:0;right:0;top:100%;height:12px}
                .RedCheckOSS-info-widget:hover .RedCheckOSS-info-widget__links,
                .RedCheckOSS-info-widget:focus-within .RedCheckOSS-info-widget__links,
                .RedCheckOSS-info-widget.is-open .RedCheckOSS-info-widget__links{
                    opacity:1;
                    visibility:visible;
                    pointer-events:auto;
                    transform:none;
                    transition:opacity .18s ease,transform .22s cubic-bezier(.2,.8,.2,1),visibility 0s;
                }
                .RedCheckOSS-info-widget__head{
                    display:flex;
                    align-items:center;
                    gap:10px;
                    padding:8px 10px 10px;
                    color:#fff;
                }
                /* 「サイト情報」の行は、押すと画面内ダイアログを開く本物のボタン */
                button.RedCheckOSS-info-widget__head{
                    width:100%;
                    margin:0;
                    border:0;
                    border-radius:12px;
                    background:transparent;
                    font:inherit;
                    text-align:left;
                    cursor:pointer;
                    -webkit-appearance:none;
                    appearance:none;
                }
                button.RedCheckOSS-info-widget__head:hover,
                button.RedCheckOSS-info-widget__head:focus-visible{
                    background:#fff3;
                    outline:none;
                }
                button.RedCheckOSS-info-widget__head:focus-visible{
                    outline:2px solid currentColor;
                    outline-offset:-2px;
                }
                .RedCheckOSS-info-widget__headtext{flex:1;min-width:0}
                .RedCheckOSS-info-widget__head img{width:28px;height:28px;border-radius:8px;flex:none}
                .RedCheckOSS-info-widget__head b{display:block;font-size:13px;font-weight:600;line-height:1.3}
                .RedCheckOSS-info-widget__head small{display:block;font-size:11px;font-weight:400;line-height:1.4;color:#a8a8ae;white-space:nowrap}
                .RedCheckOSS-info-widget__head svg{width:14px;height:14px;flex:none;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;opacity:.5}
                .RedCheckOSS-info-widget__link{
                    display:flex;
                    align-items:center;
                    gap:10px;
                    width:100%;
                    padding:11px 10px;
                    border-radius:12px;
                    corner-shape:superellipse(1.6);
                    background:#0000;
                    color:#e3e3e3;
                    text-decoration:none;
                    text-align:left;
                    white-space:nowrap;
                    font-size:13px;
                    font-weight:500;
                    line-height:1 !important;
                    transition:background-color .15s ease,color .15s ease;
                }
                .RedCheckOSS-info-widget__link svg{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
                .RedCheckOSS-info-widget__link span{flex:1}
                .RedCheckOSS-info-widget__link .chev{width:14px;height:14px;opacity:.5}
                button.RedCheckOSS-info-widget__link{border:0;font-family:inherit;cursor:pointer}
                .RedCheckOSS-info-widget__link:hover,
                .RedCheckOSS-info-widget__link:focus-visible{
                    background:#fff3;
                    color:#fff;
                    outline:none;
                }
                @media(max-width:600px){
                    .RedCheckOSS-info-widget{
                        right:10px;
                        bottom:10px;
                    }
                }
                @media(prefers-reduced-motion:reduce){
                    .RedCheckOSS-info-widget,
                    .RedCheckOSS-info-widget__links,
                    .RedCheckOSS-info-widget__toggle,
                    .RedCheckOSS-info-widget__link{
                        transition:none;
                    }
                }
            `;

            const toggle = document.createElement("div");
            toggle.className = "RedCheckOSS-info-widget__toggle";
            toggle.setAttribute("aria-hidden", "true");
            // 右下のアイコン（SK の小さいアイコン）
            const toggleIcon = document.createElement("img");
            toggleIcon.src = this.CONFIG.ICON_URL;
            toggleIcon.alt = "";
            toggleIcon.width = 22;
            toggleIcon.height = 22;
            toggle.appendChild(toggleIcon);

            const links = document.createElement("div");
            links.className = "RedCheckOSS-info-widget__links";

            // yeorm・OBANG のサブドメインでは、SKについて・規約は sk-hub.jp のページを開く
            const main = /^(yeorm|obang)\.sk-hub\.jp$/.test(location.hostname) ? "https://sk-hub.jp" : "";
            const aboutLink = document.createElement("a");
            aboutLink.className = "RedCheckOSS-info-widget__link";
            const tw = (s) => (window.SKI18N ? window.SKI18N.t(s) : s);
            const lw = (u) => (window.SKI18N ? window.SKI18N.path(u) : u);
            aboutLink.href = main + lw(this.CONFIG.ABOUT_URL);
            aboutLink.textContent = tw("SKについて");
            aboutLink.setAttribute("aria-label", tw("SKについて"));

            const policyLink = document.createElement("a");
            policyLink.className = "RedCheckOSS-info-widget__link";
            policyLink.href = main + lw(this.CONFIG.POLICIES_URL);
            policyLink.textContent = tw("利用規約・プライバシー");
            policyLink.setAttribute("aria-label", tw("利用規約・プライバシーポリシー"));

            // 設定: アカウントがなくても、このブラウザの同意（規約・プライバシー、アクセス解析）を見直せる
            const settingsLink = document.createElement("button");
            settingsLink.type = "button";
            settingsLink.className = "RedCheckOSS-info-widget__link";
            settingsLink.textContent = tw("設定");
            settingsLink.setAttribute("aria-label", tw("設定"));
            settingsLink.addEventListener("click", () => this.openSettings());

            // 各項目に、アイコン・名前・矢印をつける
            const svg = (d, cls) => '<svg viewBox="0 0 24 24" aria-hidden="true"' + (cls ? ' class="' + cls + '"' : "") + ">" + d + "</svg>";
            const decorate = (el, d) => {
                const label = el.textContent;
                el.textContent = "";
                el.insertAdjacentHTML("beforeend", svg(d) + "<span></span>" + svg("<path d=\"M9 6l6 6-6 6\"/>", "chev"));
                el.querySelector("span").textContent = label;
            };
            decorate(aboutLink, "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 8h.01M11 12h1v4h1\"/>");
            decorate(policyLink, "<path d=\"M14 3v4a1 1 0 0 0 1 1h4\"/><path d=\"M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z\"/><path d=\"M9 13h6M9 17h6\"/>");
            decorate(settingsLink, "<path d=\"M4 6h8m4 0h4M4 12h2m4 0h10M4 18h10m4 0h2\"/><circle cx=\"14\" cy=\"6\" r=\"2\"/><circle cx=\"8\" cy=\"12\" r=\"2\"/><circle cx=\"16\" cy=\"18\" r=\"2\"/>");

            // 見出し（「サイト情報」）: 押すとこのページの情報ダイアログを開くボタン。ブランドのアイコンと、同意・アクセス解析の今の状態
            const readKey = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
            const head = document.createElement("button");
            head.type = "button";
            head.className = "RedCheckOSS-info-widget__head";
            head.setAttribute("aria-haspopup", "dialog");
            const headIcon = document.createElement("img");
            headIcon.src = this.CONFIG.ICON_URL;
            headIcon.alt = "";
            headIcon.width = 28;
            headIcon.height = 28;
            const headText = document.createElement("span");
            headText.className = "RedCheckOSS-info-widget__headtext";
            const headTitle = document.createElement("b");
            headTitle.textContent = tw("サイト情報");
            const headState = document.createElement("small");
            const refreshState = () => {
                headState.textContent = (readKey(this.CONFIG.TERMS_ACCEPTED_KEY) ? tw("同意済み") : tw("未同意")) + " ・ " + (readKey("sk_analytics") === "granted" ? tw("アクセス解析 オン") : tw("アクセス解析 オフ"));
            };
            refreshState();
            headText.appendChild(headTitle);
            headText.appendChild(headState);
            head.appendChild(headIcon);
            head.appendChild(headText);
            head.insertAdjacentHTML("beforeend", svg("<path d=\"M9 6l6 6-6 6\"/>"));

            links.appendChild(head);
            links.appendChild(aboutLink);
            links.appendChild(policyLink);
            links.appendChild(settingsLink);

            const widget = document.createElement("div");
            widget.className = "RedCheckOSS-info-widget";
            widget.setAttribute(
                "data-RedCheckOSS-info-widget",
                "true"
            );
            widget.setAttribute("aria-label", tw("サイト情報"));
            widget.appendChild(toggle);
            widget.appendChild(links);

            // スマホなど、カーソルを乗せられない端末では、アイコンを押して開く・閉じる
            widget.addEventListener("mouseenter", () => refreshState());
            widget.addEventListener("click", (event) => {
                if (links.contains(event.target)) return;
                event.stopPropagation();
                refreshState();
                widget.classList.toggle("is-open");
            });
            // 「サイト情報」ボタン: ポップオーバーを閉じて、画面内ダイアログを開く（Enter・Space でも click が来る）
            head.addEventListener("click", (event) => {
                event.stopPropagation();
                widget.classList.remove("is-open");
                this.openSiteInfo(head);
            });
            document.addEventListener("click", (event) => {
                if (!widget.contains(event.target)) widget.classList.remove("is-open");
            });

            document.head.appendChild(style);
            document.body.appendChild(widget);

            // 明るい背景のマーク（SK Hub のブランドのページなど）では、白いアイコンが薄く見えるので、色つきのアイコンにする
            if (!window.SK_CHECK_ICON) {
                const m = (getComputedStyle(widget).backgroundColor.match(/[\d.]+/g) || []).map(Number);
                const light = m.length >= 3 && (m[3] === undefined || m[3] > 0.5) && (m[0] * 299 + m[1] * 587 + m[2] * 114) / 1000 > 160;
                if (light) {
                    toggleIcon.src = "/assets/sk-64.png";
                    headIcon.src = "/assets/sk-64.png";
                }
            }

            this.setupLogoDiagnostic();
            return true;
        },

        // 設定のパネル。アカウントとは関係なく、このブラウザの同意だけを変える
        openSettings() {
            if (document.querySelector('[data-RedCheckOSS-settings="true"]')) {
                return;
            }

            const tw = (s) => (window.SKI18N ? window.SKI18N.t(s) : s);
            const lw = (u) => (window.SKI18N ? window.SKI18N.path(u) : u);

            if (!document.querySelector('[data-RedCheckOSS-style="settings"]')) {
                const style = document.createElement("style");
                style.setAttribute("data-RedCheckOSS-style", "settings");
                style.textContent = `
                    .RedCheckOSS-set{
                        --bg:#fff;--fg:#1d1d1f;--sub:#6e6e73;--line:#0000001a;--soft:#f2f2f7;--acc:#2563eb;
                        position:fixed;inset:0;z-index:2147483647;display:flex;align-items:flex-end;justify-content:center;
                        padding:16px;background:rgba(0,0,0,.35);
                        -webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);
                        font:14px/1.5 Inter,"Noto Sans JP",system-ui,-apple-system,"Segoe UI",sans-serif;
                        animation:RedCheckOSS-set-fade .18s ease;
                    }
                    @media(min-width:600px){.RedCheckOSS-set{align-items:center}}
                    @media(prefers-color-scheme:dark){
                        :root:not([data-theme="light"]) .RedCheckOSS-set{--bg:#1c1c1e;--fg:#f5f5f7;--sub:#98989f;--line:#ffffff1f;--soft:#2c2c2e}
                    }
                    :root[data-theme="dark"] .RedCheckOSS-set{--bg:#1c1c1e;--fg:#f5f5f7;--sub:#98989f;--line:#ffffff1f;--soft:#2c2c2e}
                    .RedCheckOSS-set__card{
                        width:min(400px,100%);padding:6px 6px 16px;border-radius:28px;corner-shape:superellipse(1.5);
                        background:var(--bg);color:var(--fg);box-shadow:0 20px 60px rgba(0,0,0,.35);
                        animation:RedCheckOSS-set-rise .22s cubic-bezier(.2,.8,.2,1);
                    }
                    .RedCheckOSS-set__head{display:flex;align-items:center;justify-content:space-between;padding:14px 14px 6px 18px}
                    .RedCheckOSS-set__title{font-size:18px;font-weight:700;letter-spacing:.01em}
                    .RedCheckOSS-set__x{
                        width:32px;height:32px;border:0;border-radius:50%;background:var(--soft);color:var(--sub);
                        font-size:18px;line-height:1;cursor:pointer;transition:filter .15s;
                    }
                    .RedCheckOSS-set__x:hover{filter:brightness(.94)}
                    .RedCheckOSS-set__x .msr{display:none}
                    @media(max-width:680px){
                        .RedCheckOSS-set__head{padding-right:6px}
                        .RedCheckOSS-set__x.sk-close{
                            display:grid;place-items:center;width:44px;height:44px;padding:0;border:0;border-radius:50%;
                            background:transparent;color:#051766;font-size:24px;line-height:1;cursor:pointer;
                            -webkit-appearance:none;appearance:none;transition:background-color .15s ease;
                        }
                        .RedCheckOSS-set__x.sk-close .rcset-x-mark{display:none}
                        .RedCheckOSS-set__x.sk-close .msr{display:inline-block}
                        .RedCheckOSS-set__x.sk-close:hover,.RedCheckOSS-set__x.sk-close:active{background:#e1eff9;filter:none}
                    }
                    .RedCheckOSS-set__lead{margin:0;padding:0 18px 12px;color:var(--sub);font-size:12.5px}
                    .RedCheckOSS-set__group{margin:0 10px;border-radius:18px;background:var(--soft);overflow:hidden}
                    .RedCheckOSS-set__row{display:flex;align-items:center;gap:12px;padding:14px 16px;min-height:56px}
                    .RedCheckOSS-set__row + .RedCheckOSS-set__row{border-top:1px solid var(--line)}
                    .RedCheckOSS-set__text{flex:1;min-width:0}
                    .RedCheckOSS-set__name{display:block;font-size:14px;font-weight:600}
                    .RedCheckOSS-set__desc{display:block;margin-top:1px;color:var(--sub);font-size:12px}
                    .RedCheckOSS-set__ok{display:inline-block;margin-top:4px;padding:1px 8px;border-radius:99px;background:#16a34a22;color:#16a34a;font-size:11.5px;font-weight:600}
                    .RedCheckOSS-set__go{
                        flex:none;padding:7px 12px;border-radius:99px;background:var(--bg);color:#dc2626;
                        font-size:12.5px;font-weight:600;text-decoration:none;white-space:nowrap;
                    }
                    .RedCheckOSS-set__go:hover{filter:brightness(.95)}
                    .RedCheckOSS-set__switch{position:relative;flex:none;width:46px;height:28px;cursor:pointer}
                    .RedCheckOSS-set__switch input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
                    .RedCheckOSS-set__switch i{position:absolute;inset:0;border-radius:99px;background:#78788052;transition:background-color .18s}
                    .RedCheckOSS-set__switch i::after{
                        content:"";position:absolute;top:2px;left:2px;width:24px;height:24px;border-radius:50%;
                        background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.3);transition:transform .18s;
                    }
                    .RedCheckOSS-set__switch input:checked + i{background:var(--acc)}
                    .RedCheckOSS-set__switch input:checked + i::after{transform:translateX(18px)}
                    .RedCheckOSS-set__switch input:focus-visible + i{outline:2px solid var(--acc);outline-offset:2px}
                    .RedCheckOSS-set__foot{padding:12px 18px 0;font-size:12.5px}
                    .RedCheckOSS-set__foot a{color:var(--acc);text-decoration:none}
                    .RedCheckOSS-set__foot a:hover{text-decoration:underline}
                    @keyframes RedCheckOSS-set-fade{from{opacity:0}}
                    @keyframes RedCheckOSS-set-rise{from{opacity:0;transform:translateY(12px) scale(.98)}}
                    @media(prefers-reduced-motion:reduce){
                        .RedCheckOSS-set,.RedCheckOSS-set__card{animation:none}
                        .RedCheckOSS-set__switch i,.RedCheckOSS-set__switch i::after{transition:none}
                    }
                `;
                document.head.appendChild(style);
            }

            const el = (tag, cls, text) => {
                const e = document.createElement(tag);
                e.className = "RedCheckOSS-set" + cls;
                if (text !== undefined) e.textContent = text;
                return e;
            };

            const overlay = el("div", "");
            overlay.setAttribute("data-RedCheckOSS-settings", "true");
            overlay.setAttribute("role", "dialog");
            overlay.setAttribute("aria-modal", "true");
            overlay.setAttribute("aria-label", tw("設定"));

            const card = el("div", "__card");

            const close = () => {
                overlay.remove();
                document.removeEventListener("keydown", onKey);
            };
            const onKey = (e) => { if (e.key === "Escape") close(); };

            const head = el("div", "__head");
            // 共通ヘッダー（#hd-menu）があるページだけ、閉じるを他のパネルと同じ統一仕様（Material Symbols の close。モバイル）に
            const siteChrome = !!document.getElementById("hd-menu");
            const x = el("button", siteChrome ? "__x sk-close" : "__x", siteChrome ? undefined : "×");
            if (siteChrome) x.innerHTML = '<span class="rcset-x-mark" aria-hidden="true">×</span><span class="msr" aria-hidden="true">close</span>';
            x.type = "button";
            x.setAttribute("aria-label", tw("閉じる"));
            x.addEventListener("click", close);
            head.append(el("span", "__title", tw("設定")), x);
            card.append(head, el("p", "__lead", tw("アカウントがなくても使えます。このブラウザだけの設定です。")));

            const group = el("div", "__group");

            // 利用規約・プライバシー: 撤回は、案内のページ（/usercheck/entry.html → terms_not_accepted.html）に移る
            const terms = el("div", "__row");
            const termsText = el("div", "__text");
            termsText.append(
                el("span", "__name", tw("利用規約・プライバシーポリシー")),
                el("span", "__ok", "✓ " + tw("同意しています"))
            );
            const revoke = el("a", "__go", tw("同意を撤回する"));
            revoke.href = lw(this.CONFIG.ENTRY_URL);
            terms.append(termsText, revoke);
            group.appendChild(terms);

            // アクセス解析（assets/analytics.js があるページだけ）
            const analytics = window.SKAnalytics;
            if (analytics && analytics.enabled()) {
                const row = el("label", "__row");
                const text = el("span", "__text");
                text.append(
                    el("span", "__name", tw("アクセス解析")),
                    el("span", "__desc", tw("見られたページなどを、Google アナリティクスで集計します。広告には使いません。"))
                );
                const sw = el("span", "__switch");
                const box = document.createElement("input");
                box.type = "checkbox";
                box.checked = analytics.choice() === "granted";
                box.addEventListener("change", () => analytics.set(box.checked ? "granted" : "denied"));
                sw.append(box, document.createElement("i"));
                row.append(text, sw);
                group.appendChild(row);
            }
            card.appendChild(group);

            const foot = el("div", "__foot");
            const policy = document.createElement("a");
            policy.href = lw(this.CONFIG.POLICIES_URL);
            policy.textContent = tw("利用規約・プライバシーを読む");
            foot.appendChild(policy);
            card.appendChild(foot);

            overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
            document.addEventListener("keydown", onKey);
            overlay.appendChild(card);
            document.body.appendChild(overlay);
            x.focus();
        },

        // 「サイト情報」の画面内ダイアログ（案1: 超コンパクト・ブラウザの鍵マーク風）。
        // 出す値は、check.js が実際に持っている値（location・STATE・このブラウザの localStorage）だけ。
        openSiteInfo(returnFocus) {
            if (document.querySelector('[data-RedCheckOSS-site-info="true"]')) {
                return;
            }

            const tw = (s, vars) => {
                if (window.SKI18N) return window.SKI18N.t(s, vars);
                return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m)) : s;
            };
            const lw = (u) => (window.SKI18N ? window.SKI18N.path(u) : u);
            const readKey = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
            // yeorm・OBANG のサブドメインでは、SK のページは sk-hub.jp のもの（ポップオーバーと同じ）
            const main = /^(yeorm|obang)\.sk-hub\.jp$/.test(location.hostname) ? "https://sk-hub.jp" : "";

            if (!document.querySelector('[data-RedCheckOSS-style="site-info"]')) {
                const style = document.createElement("style");
                style.setAttribute("data-RedCheckOSS-style", "site-info");
                style.textContent = `
                    /* ---- サイト情報ダイアログ（案1）。SK's Brand: 白い面、1px の線、影なし、丸いボタン。ブランドの CSS（brand.css・yeorm.css・obang.css）の色は変数で受け取る ---- */
                    .RedCheckOSS-set--info{
                        --bg:#fff;--fg:#051766;--sub:#52618f;--line:#d5deee;--soft:#e1eff9;
                        --ri-accent:#5b9bdc;--ri-divider:#eef2f7;--ri-link:#1d6fb8;
                        font-family:Inter,"Noto Sans JP",system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
                        font-weight:400;
                    }
                    .RedCheckOSS-set.RedCheckOSS-set--info{
                        position:fixed;inset:0;z-index:2147483647;
                        display:flex;align-items:center;justify-content:center;
                        box-sizing:border-box;padding:16px;
                        background:rgba(5,23,102,.32);
                        -webkit-backdrop-filter:none;backdrop-filter:none;
                        animation:RedCheckOSS-info-fade .16s ease;
                    }
                    .RedCheckOSS-set--info .RedCheckOSS-set__card{
                        box-sizing:border-box;width:min(340px,100%);margin:0;padding:0;
                        border:1px solid var(--line);border-radius:20px;
                        background:var(--bg);color:var(--fg);box-shadow:none;
                        overflow:hidden;
                        animation:RedCheckOSS-info-pop .2s cubic-bezier(.2,.8,.2,1);
                    }
                    .RedCheckOSS-info__head{display:flex;align-items:center;gap:9px;padding:13px 10px 11px 16px}
                    .RedCheckOSS-info__brand{display:block;flex:none;width:22px;height:22px;border-radius:22%}
                    .RedCheckOSS-info__title{flex:1;min-width:0;margin:0;color:inherit;font-size:13.5px;font-weight:500;letter-spacing:.01em;line-height:1.4}
                    .RedCheckOSS-info__x{
                        flex:none;display:grid;place-items:center;width:32px;height:32px;padding:0;margin:0;
                        border:0;border-radius:50%;background:transparent;color:var(--sub);font:inherit;cursor:pointer;
                        -webkit-appearance:none;appearance:none;transition:background-color .15s ease,color .15s ease;
                    }
                    .RedCheckOSS-info__x:hover{background:var(--soft);color:var(--fg)}
                    .RedCheckOSS-info__x:focus-visible{outline:2px solid var(--ri-accent);outline-offset:2px}
                    .RedCheckOSS-info__x svg{display:block;width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
                    .RedCheckOSS-info__subtitle{margin:-4px 16px 8px;color:var(--sub);font-size:11.5px;line-height:1.5;letter-spacing:.01em}
                    .RedCheckOSS-info__subtitle[hidden]{display:none}
                    .RedCheckOSS-info__body{padding:2px 16px 13px}
                    .RedCheckOSS-info__line{display:flex;align-items:center;gap:8px;min-height:26px}
                    .RedCheckOSS-info__line--domain{gap:7px;min-height:32px;padding-bottom:3px}
                    .RedCheckOSS-info__ic{display:block;flex:none;width:15px;height:15px;color:var(--fg);fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
                    .RedCheckOSS-info__ic--sky{color:var(--ri-accent)}
                    .RedCheckOSS-info__domain{font-size:15.5px;font-weight:500;letter-spacing:.015em;line-height:1.3;overflow-wrap:anywhere}
                    .RedCheckOSS-info__badge{
                        display:inline-flex;align-items:center;gap:3px;
                        padding:2px 8px 2px 6px;border-radius:999px;
                        background:var(--soft);color:var(--fg);
                        font-size:10.5px;font-weight:500;line-height:1.5;letter-spacing:.02em;white-space:nowrap;
                    }
                    .RedCheckOSS-info__badge svg{display:block;flex:none;width:10px;height:10px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
                    .RedCheckOSS-info__t{font-size:12.5px;line-height:1.5;letter-spacing:.01em}
                    .RedCheckOSS-info__sub{margin-left:auto;flex:none;font-size:11.5px;line-height:1.5;color:var(--sub);letter-spacing:.01em;white-space:nowrap}
                    .RedCheckOSS-info__more{
                        display:flex;align-items:center;justify-content:center;gap:2px;
                        width:100%;box-sizing:border-box;min-height:44px;margin:0;padding:11px 16px 12px;
                        border:0;border-top:1px solid var(--ri-divider);background:transparent;
                        color:var(--sub);font:inherit;font-size:12px;letter-spacing:.02em;cursor:pointer;
                        -webkit-appearance:none;appearance:none;transition:background-color .15s ease,color .15s ease;
                    }
                    .RedCheckOSS-info__more:hover{background:var(--soft);color:var(--fg)}
                    .RedCheckOSS-info__more:focus-visible{outline:2px solid var(--ri-accent);outline-offset:-2px}
                    .RedCheckOSS-info__more svg{display:block;flex:none;width:13px;height:13px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;transition:transform .18s ease}
                    .RedCheckOSS-info__more[aria-expanded="true"] svg{transform:rotate(90deg)}
                    .RedCheckOSS-info__details{padding:2px 16px 14px;border-top:1px solid var(--ri-divider)}
                    .RedCheckOSS-info__details[hidden]{display:none}
                    .RedCheckOSS-info__rows{margin:0;padding:0}
                    .RedCheckOSS-info__row{display:flex;align-items:center;gap:12px;min-height:40px;padding:6px 0;border-bottom:1px solid var(--ri-divider)}
                    .RedCheckOSS-info__label{flex:none;margin:0;color:var(--sub);font-size:11.5px;line-height:1.4;letter-spacing:.01em}
                    .RedCheckOSS-info__value{
                        flex:1;min-width:0;display:flex;align-items:center;justify-content:flex-end;gap:8px;
                        text-align:right;font-size:12.5px;line-height:1.5;overflow-wrap:anywhere;
                    }
                    .RedCheckOSS-info__path,.RedCheckOSS-info__id{
                        font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;letter-spacing:.02em;
                        overflow-wrap:anywhere;word-break:break-all;
                    }
                    .RedCheckOSS-info__copy{
                        flex:none;min-height:30px;padding:0 12px;margin:0;border:0;border-radius:999px;
                        background:var(--soft);color:var(--fg);font:inherit;font-size:11px;font-weight:500;
                        white-space:nowrap;cursor:pointer;-webkit-appearance:none;appearance:none;transition:filter .15s ease;
                    }
                    .RedCheckOSS-info__copy:hover{filter:brightness(.96)}
                    .RedCheckOSS-info__copy:focus-visible{outline:2px solid var(--ri-accent);outline-offset:2px}
                    .RedCheckOSS-info__note{margin:10px 0 0;color:var(--sub);font-size:11px;line-height:1.6;letter-spacing:.01em}
                    .RedCheckOSS-info__links{display:flex;flex-wrap:wrap;gap:2px 12px;margin-top:8px}
                    .RedCheckOSS-info__links a{
                        display:inline-flex;align-items:center;min-height:28px;padding:2px 0;border-radius:6px;
                        color:var(--ri-link);font-size:11.5px;line-height:1.4;text-decoration:none;
                    }
                    .RedCheckOSS-info__links a:hover{text-decoration:underline}
                    .RedCheckOSS-info__links a:focus-visible{outline:2px solid var(--ri-accent);outline-offset:2px}
                    .RedCheckOSS-info__actions{display:flex;margin-top:12px}
                    .RedCheckOSS-info__recheck{
                        display:inline-flex;align-items:center;justify-content:center;gap:6px;
                        min-height:36px;padding:0 16px;margin:0;border:1px solid var(--line);border-radius:999px;
                        background:var(--bg);color:var(--fg);font:inherit;font-size:12px;font-weight:500;
                        cursor:pointer;-webkit-appearance:none;appearance:none;transition:background-color .15s ease;
                    }
                    .RedCheckOSS-info__recheck:hover{background:var(--soft)}
                    .RedCheckOSS-info__recheck:focus-visible{outline:2px solid var(--ri-accent);outline-offset:2px}
                    .RedCheckOSS-info__recheck[disabled]{opacity:.6;cursor:default}
                    .RedCheckOSS-info__recheck svg{display:block;flex:none;width:13px;height:13px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
                    @media(max-width:599px){
                        .RedCheckOSS-set.RedCheckOSS-set--info{align-items:flex-end;padding:0}
                        .RedCheckOSS-set--info .RedCheckOSS-set__card{
                            width:100%;border-left:0;border-right:0;border-bottom:0;
                            border-radius:24px 24px 0 0;
                            padding-bottom:env(safe-area-inset-bottom);
                            animation:RedCheckOSS-info-rise .24s cubic-bezier(.2,.8,.2,1);
                        }
                        .RedCheckOSS-info__head{padding:10px 8px 8px 16px}
                        .RedCheckOSS-info__x{width:44px;height:44px}
                        .RedCheckOSS-info__x svg{width:17px;height:17px}
                        .RedCheckOSS-info__row{min-height:48px}
                        .RedCheckOSS-info__copy{min-height:44px;padding:0 16px;font-size:12px}
                        .RedCheckOSS-info__links a{min-height:44px;padding:0 6px}
                        .RedCheckOSS-info__recheck{min-height:44px;width:100%}
                    }
                    @keyframes RedCheckOSS-info-fade{from{opacity:0}}
                    @keyframes RedCheckOSS-info-pop{from{opacity:0;transform:translateY(8px) scale(.98)}}
                    @keyframes RedCheckOSS-info-rise{from{opacity:0;transform:translateY(16px)}}
                    @media(prefers-reduced-motion:reduce){
                        .RedCheckOSS-set.RedCheckOSS-set--info,
                        .RedCheckOSS-set--info .RedCheckOSS-set__card{animation:none}
                        .RedCheckOSS-info__x,.RedCheckOSS-info__more,.RedCheckOSS-info__more svg,.RedCheckOSS-info__copy,.RedCheckOSS-info__recheck{transition:none}
                    }
                    /* メンテナンスで閉鎖中（html.skm-locked）は、右下のボタンと同じく出さない */
                    html.skm-locked .RedCheckOSS-set--info{display:none!important}
                `;
                document.head.appendChild(style);
            }

            const state = this.STATE;
            const host = location.hostname;
            const isHttps = location.protocol === "https:";
            const official = host === "sk-hub.jp" || /\.sk-hub\.jp$/i.test(host);
            const pad2 = (n) => String(n).padStart(2, "0");
            const hhmm = (d) => {
                const t = d instanceof Date ? d : new Date(d || Date.now());
                return pad2(t.getHours()) + ":" + pad2(t.getMinutes());
            };

            const ICON = {
                globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.4 3.8 5.2 3.8 8.5s-1.3 6.1-3.8 8.5c-2.5-2.4-3.8-5.2-3.8-8.5s1.3-6.1 3.8-8.5z"/>',
                shield: '<path d="M12 3l7 3v5c0 4.4-2.9 7.7-7 9-4.1-1.3-7-4.6-7-9V6l7-3z"/><path d="M9 12l2.2 2.2L15 10.4"/>',
                lock: '<rect x="5" y="11" width="14" height="9" rx="2.2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
                unlock: '<rect x="5" y="11" width="14" height="9" rx="2.2"/><path d="M8 11V8a4 4 0 0 1 7.7-1.5"/>',
                check: '<circle cx="12" cy="12" r="8.5"/><path d="M8.3 12.2l2.5 2.5 4.9-5.1"/>',
                alert: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5.4M12 16.3h.01"/>',
                help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1.1.8-1.1 1.7M12 16.4h.01"/>',
                x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
                chevron: '<path d="M9.5 6l6 6-6 6"/>',
                refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v4h-4"/>'
            };
            const makeSvg = (inner, cls) => {
                const holder = document.createElement("div");
                holder.innerHTML = '<svg' + (cls ? ' class="' + cls + '"' : "") + ' viewBox="0 0 24 24" aria-hidden="true">' + inner + "</svg>";
                return holder.firstElementChild;
            };
            const el = (tag, cls, text) => {
                const node = document.createElement(tag);
                if (cls) node.className = cls;
                if (text !== undefined) node.textContent = text;
                return node;
            };

            const overlay = el("div", "RedCheckOSS-set RedCheckOSS-set--info");
            overlay.setAttribute("data-RedCheckOSS-site-info", "true");
            overlay.setAttribute("role", "dialog");
            overlay.setAttribute("aria-modal", "true");
            overlay.setAttribute("aria-labelledby", "RedCheckOSS-info-title");

            const card = el("section", "RedCheckOSS-set__card");

            // ヘッダー: SK のアイコン＋見出し＋右上に ×
            // ダイアログは白い面なので、色つきのブランドアイコンを使う（ダーク用の白い sk-dark.png は使わない）
            const headBar = el("header", "RedCheckOSS-info__head");
            const brand = el("img", "RedCheckOSS-info__brand");
            brand.src = window.SK_CHECK_ICON || "/assets/sk-64.png";
            brand.alt = "";
            brand.width = 22;
            brand.height = 22;
            const title = el("h2", "RedCheckOSS-info__title");
            title.id = "RedCheckOSS-info-title";
            const x = el("button", "RedCheckOSS-info__x");
            x.type = "button";
            x.setAttribute("aria-label", tw("閉じる"));
            x.appendChild(makeSvg(ICON.x, ""));
            headBar.append(brand, title, x);

            const subtitle = el("p", "RedCheckOSS-info__subtitle");
            subtitle.hidden = true;

            // 最初に見せる3行: ドメイン（＋SK の公式バッジ）・接続・アクセス制限
            const body = el("div", "RedCheckOSS-info__body");
            const domainLine = el("div", "RedCheckOSS-info__line RedCheckOSS-info__line--domain");
            domainLine.appendChild(makeSvg(ICON.globe, "RedCheckOSS-info__ic"));
            domainLine.appendChild(el("span", "RedCheckOSS-info__domain", host));
            if (official) {
                const badge = el("span", "RedCheckOSS-info__badge");
                badge.appendChild(makeSvg(ICON.shield, ""));
                badge.appendChild(document.createTextNode(tw("SK の公式")));
                domainLine.appendChild(badge);
            }
            body.appendChild(domainLine);

            const connectLine = el("div", "RedCheckOSS-info__line");
            connectLine.appendChild(makeSvg(isHttps ? ICON.lock : ICON.unlock, "RedCheckOSS-info__ic" + (isHttps ? " RedCheckOSS-info__ic--sky" : "")));
            connectLine.appendChild(el("span", "RedCheckOSS-info__t", isHttps ? tw("HTTPS で暗号化") : tw("HTTPS ではありません")));
            body.appendChild(connectLine);

            const accessLine = el("div", "RedCheckOSS-info__line");
            body.appendChild(accessLine);

            // 「詳細を表示 ›」アコーディオン（初期状態は閉じ）
            const more = el("button", "RedCheckOSS-info__more");
            more.type = "button";
            more.setAttribute("aria-expanded", "false");
            more.setAttribute("aria-controls", "RedCheckOSS-info-details");
            const moreLabel = el("span", "", tw("詳細を表示"));
            more.append(moreLabel, makeSvg(ICON.chevron, ""));

            const details = el("div", "RedCheckOSS-info__details");
            details.id = "RedCheckOSS-info-details";
            details.hidden = true;

            const rows = el("div", "RedCheckOSS-info__rows");
            const addRow = (label, valueNode) => {
                const row = el("div", "RedCheckOSS-info__row");
                row.appendChild(el("span", "RedCheckOSS-info__label", label));
                row.appendChild(valueNode);
                rows.appendChild(row);
            };

            // ページパス（? 以降・# 以降は出さない）
            let pathText = location.pathname || "/";
            try { pathText = decodeURI(pathText); } catch (e) { /* そのまま出す */ }
            addRow(tw("ページ"), el("span", "RedCheckOSS-info__value RedCheckOSS-info__path", pathText));

            // 利用規約・プライバシー（このブラウザの同意）
            const agreed = readKey(this.CONFIG.TERMS_ACCEPTED_KEY) === "true";
            addRow(tw("利用規約・プライバシー"), el("span", "RedCheckOSS-info__value", agreed ? tw("同意済み") : tw("未同意")));

            // アクセス解析（このブラウザの設定）
            const analyticsOn = readKey("sk_analytics") === "granted";
            addRow(tw("アクセス解析"), el("span", "RedCheckOSS-info__value", analyticsOn ? tw("オン") : tw("オフ")));

            // サポートID（先頭8文字＋コピー）
            const idValue = el("span", "RedCheckOSS-info__value");
            if (state.uuid) {
                idValue.appendChild(el("span", "RedCheckOSS-info__id", state.uuid.slice(0, 8) + "…"));
                const copy = el("button", "RedCheckOSS-info__copy", tw("コピー"));
                copy.type = "button";
                copy.addEventListener("click", async () => {
                    let ok = false;
                    try {
                        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
                            await navigator.clipboard.writeText(state.uuid);
                            ok = true;
                        }
                    } catch (e) { ok = false; }
                    if (!ok) {
                        try {
                            const ta = document.createElement("textarea");
                            ta.value = state.uuid;
                            ta.setAttribute("readonly", "");
                            ta.style.position = "fixed";
                            ta.style.opacity = "0";
                            document.body.appendChild(ta);
                            ta.select();
                            ok = document.execCommand("copy");
                            ta.remove();
                        } catch (e) { ok = false; }
                    }
                    copy.textContent = ok ? tw("コピーしました") : tw("コピーできませんでした");
                    window.setTimeout(() => { copy.textContent = tw("コピー"); }, 2000);
                });
                idValue.appendChild(copy);
            } else {
                idValue.textContent = "—";
            }
            addRow(tw("サポートID"), idValue);
            details.appendChild(rows);

            if (state.checkMode === "none") {
                details.appendChild(el("p", "RedCheckOSS-info__note", tw("このページは、規約など、制限中でも読めるページです。")));
            }
            details.appendChild(el("p", "RedCheckOSS-info__note", tw("アクセスチェックの記録はプライバシーポリシー（第三条・第七条）に沿って1年保存されます。名前・メールアドレス・IPアドレスは記録しません。")));

            const links = el("div", "RedCheckOSS-info__links");
            const addLink = (href, label) => {
                const a = el("a", "", tw(label));
                a.href = href;
                links.appendChild(a);
            };
            addLink(main + lw(this.CONFIG.POLICIES_URL) + "#sk-privacy", "プライバシーポリシー");
            addLink(main + lw(this.CONFIG.SYSTEMS_URL), "SK Hub Systems");
            addLink(main + lw(this.CONFIG.ABOUT_URL), "SKについて");
            details.appendChild(links);

            const actions = el("div", "RedCheckOSS-info__actions");
            const recheck = el("button", "RedCheckOSS-info__recheck");
            recheck.type = "button";
            const recheckLabel = el("span", "", tw("もう一度確認"));
            recheck.append(makeSvg(ICON.refresh, ""), recheckLabel);
            actions.appendChild(recheck);
            details.appendChild(actions);

            // 状態の行と見出し（check=none・通信エラー・非 HTTPS に応じて、言い方を安全な側に倒す）
            const renderStatus = () => {
                const blocked = state.serverStatus === "blocked";
                const verified = state.serverVerified !== false;

                if (verified && blocked) {
                    title.textContent = tw("アクセスが制限されています");
                    subtitle.textContent = state.checkMode === "none" ? tw("このページは、制限中でも読めるページです。") : "";
                    subtitle.hidden = !subtitle.textContent;
                } else if (!isHttps) {
                    title.textContent = tw("このページは保護されていません");
                    subtitle.textContent = "";
                    subtitle.hidden = true;
                } else {
                    title.textContent = tw("このページは保護されています");
                    subtitle.textContent = "";
                    subtitle.hidden = true;
                }

                accessLine.textContent = "";
                if (!verified) {
                    accessLine.appendChild(makeSvg(ICON.help, "RedCheckOSS-info__ic"));
                    accessLine.appendChild(el("span", "RedCheckOSS-info__t", tw("確認できませんでした")));
                } else if (blocked) {
                    accessLine.appendChild(makeSvg(ICON.alert, "RedCheckOSS-info__ic"));
                    accessLine.appendChild(el("span", "RedCheckOSS-info__t", tw("該当あり")));
                } else {
                    accessLine.appendChild(makeSvg(ICON.check, "RedCheckOSS-info__ic RedCheckOSS-info__ic--sky"));
                    accessLine.appendChild(el("span", "RedCheckOSS-info__t", tw("アクセス制限なし")));
                }
                if (state.checkedAt) {
                    accessLine.appendChild(el("span", "RedCheckOSS-info__sub", tw("{time} 確認", { time: hhmm(state.checkedAt) })));
                }
            };
            renderStatus();

            more.addEventListener("click", () => {
                const expanded = more.getAttribute("aria-expanded") === "true";
                more.setAttribute("aria-expanded", expanded ? "false" : "true");
                details.hidden = expanded;
                moreLabel.textContent = expanded ? tw("詳細を表示") : tw("詳細を閉じる");
            });

            // もう一度確認: 再照会して時刻と判定を更新する（アクセスログは sessionStorage の重複防止で増えない）
            recheck.addEventListener("click", async () => {
                if (recheck.disabled) return;
                recheck.disabled = true;
                recheckLabel.textContent = tw("確認中…");
                try {
                    let heavy = state.heavy || window.RedCheckOSSHeavy;
                    if (!heavy) heavy = await this.loadHeavyScript();
                    if (!heavy || typeof heavy.checkServerStatus !== "function") {
                        throw new Error("Heavy core is unavailable");
                    }
                    state.heavy = heavy;
                    const result = await heavy.checkServerStatus(state.uuid, this.CONFIG.HUB);
                    state.serverStatus = result.status;
                    state.serverVerified = result.verified !== false;
                    state.checkedAt = new Date();
                    if (state.checkMode !== "none" && result.status === "blocked") {
                        window.location.replace(this.CONFIG.BLOCKED_URL);
                        return;
                    }
                } catch (error) {
                    console.warn(`${LOG_PREFIX} ⚠️ recheck failed:`, error);
                    state.serverVerified = false;
                    state.checkedAt = new Date();
                }
                renderStatus();
                recheckLabel.textContent = tw("もう一度確認");
                recheck.disabled = false;
            });

            card.append(headBar, subtitle, body, more, details);
            overlay.appendChild(card);

            const root = document.documentElement;
            const prevRootOverflow = root.style.overflow;
            const prevBodyOverflow = document.body.style.overflow;
            let closed = false;
            const close = () => {
                if (closed) return;
                closed = true;
                overlay.remove();
                document.removeEventListener("keydown", onKey, true);
                root.style.overflow = prevRootOverflow;
                document.body.style.overflow = prevBodyOverflow;
                if (returnFocus && document.contains(returnFocus) && typeof returnFocus.focus === "function") {
                    // サイト情報ボタンはポップオーバーの中にあり、閉じているあいだは visibility:hidden。
                    // フォーカスを戻す前にポップオーバーを開いておく（開かないと focus() が効かない）
                    const widget = typeof returnFocus.closest === "function" ? returnFocus.closest(".RedCheckOSS-info-widget") : null;
                    if (widget) {
                        widget.classList.add("is-open");
                        void widget.offsetWidth;
                    }
                    try { returnFocus.focus({ preventScroll: true }); } catch (e) { try { returnFocus.focus(); } catch (e2) { /* 戻せないときはそのまま */ } }
                }
            };
            const onKey = (e) => {
                if (closed) return;
                if (e.key === "Escape" || e.key === "Esc") {
                    e.preventDefault();
                    e.stopPropagation();
                    close();
                    return;
                }
                if (e.key !== "Tab") return;
                // Tab はダイアログの中を巡回（フォーカストラップ）
                const items = Array.from(card.querySelectorAll('button:not([disabled]), a[href]')).filter(node => node.offsetParent !== null);
                if (!items.length) return;
                const first = items[0];
                const last = items[items.length - 1];
                const active = document.activeElement;
                if (!overlay.contains(active)) {
                    e.preventDefault();
                    (e.shiftKey ? last : first).focus();
                } else if (e.shiftKey && active === first) {
                    e.preventDefault();
                    last.focus();
                } else if (!e.shiftKey && active === last) {
                    e.preventDefault();
                    first.focus();
                }
            };

            x.addEventListener("click", close);
            overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
            document.addEventListener("keydown", onKey, true);
            document.body.appendChild(overlay);
            root.style.overflow = "hidden";
            document.body.style.overflow = "hidden";
            x.focus();
        },

        removeInfoWidget() {
            document
                .querySelectorAll(
                    '[data-RedCheckOSS-info-widget="true"]'
                )
                .forEach(widget => widget.remove());
        },

        setupLogoDiagnostic() {
            if (!document.body) {
                return;
            }

            const selector =
                '[data-RedCheckOSS-logo-diagnostic="true"]';

            if (document.querySelector(selector)) {
                return;
            }

            const attach = logoElement => {
                if (
                    !logoElement ||
                    !logoElement.classList ||
                    logoElement.getAttribute(
                        "data-RedCheckOSS-logo-diagnostic"
                    ) === "true"
                ) {
                    return !!logoElement;
                }

                logoElement.classList.add(
                    "RedCheckOSS-logo-diagnostic-trigger"
                );
                logoElement.setAttribute(
                    "data-RedCheckOSS-logo-diagnostic",
                    "true"
                );
                logoElement.setAttribute("tabindex", "0");
                logoElement.setAttribute("role", "button");
                logoElement.setAttribute(
                    "aria-label",
                    "SK Hub Systems debug"
                );
                logoElement.style.cursor = "pointer";

                let clickCount = 0;
                let resetTimer = null;

                const handlePress = () => {
                    clickCount += 1;

                    if (resetTimer !== null) {
                        window.clearTimeout(resetTimer);
                        resetTimer = null;
                    }

                    if (clickCount >= 5) {
                        clickCount = 0;
                        this.showDebugState();
                        return;
                    }

                    resetTimer = window.setTimeout(() => {
                        clickCount = 0;
                        resetTimer = null;
                    }, 1800);
                };

                logoElement.addEventListener("click", handlePress);
                logoElement.addEventListener("keydown", event => {
                    if (
                        event &&
                        (event.key === "Enter" || event.key === " ")
                    ) {
                        event.preventDefault();
                        handlePress();
                    }
                });

                return true;
            };

            const findInjectedLogo = () =>
                document.querySelector(
                    '[data-RedCheckOSS-info-widget="true"] .RedCheckOSS-info-widget__toggle'
                );

            const initialLogo = findInjectedLogo();

            if (initialLogo) {
                attach(initialLogo);
                return;
            }

            if (typeof MutationObserver !== "function") {
                return;
            }

            const observer = new MutationObserver(() => {
                const logo = findInjectedLogo();

                if (!logo) {
                    return;
                }

                if (attach(logo)) {
                    observer.disconnect();
                }
            });

            observer.observe(document.body, {
                childList: true,
                subtree: true
            });
        },

        showDebugState() {
            try {
                const state = {
                    "SK Hub Systems (based on RedFlag Checker OSS by Sentaro)": "3",
                    モード:
                        this.STATE.checkMode === "none"
                            ? "check=none"
                            : "normal",
                    ソース: this.STATE.scriptSource || null,
                    UUID: this.STATE.uuid || null,
                    利用規約の同意: this.STATE.termsState,
                    サーバー判定: this.STATE.serverStatus,
                    現在位置: window.location.href,
                    読み込み状態: document.readyState,
                    言語: navigator.language,
                    環境: navigator.userAgent,
                    時間: new Date().toISOString()
                };

                window.alert(
                    Object.entries(state)
                        .map(
                            ([key, value]) =>
                                `${key}:${value}`
                        )
                        .join("\n")
                );
            } catch (error) {
                console.error(
                    `${LOG_PREFIX} ❌ DEBUG STATE ERROR:`,
                    error
                );
            }
        },

        injectViewTransitionStyle() {
            const head =
                document.head ||
                document.documentElement;

            if (!head) {
                return false;
            }

            if (
                !document.querySelector(
                    'meta[name="view-transition"]'
                )
            ) {
                const meta = document.createElement("meta");
                meta.name = "view-transition";
                meta.content = "same-origin";
                head.appendChild(meta);
            }

            if (
                document.querySelector(
                    '[data-RedCheckOSS-style="view-transition"]'
                )
            ) {
                return true;
            }

            const style = document.createElement("style");
            style.setAttribute(
                "data-RedCheckOSS-style",
                "view-transition"
            );
            // assets/header.css と同じ内容（header.css を読み込まないページ用。値を変えるときは両方そろえる）
            style.textContent = `
                @view-transition{navigation:auto}
                ::view-transition-old(root){
                    animation:sk-page-out .3s cubic-bezier(.4,.04,0,1) both;
                }
                ::view-transition-new(root){
                    animation:sk-page-in .3s cubic-bezier(.4,.04,0,1) both;
                }
                @keyframes sk-page-out{
                    to{opacity:0;transform:scale(.96)}
                }
                @keyframes sk-page-in{
                    from{opacity:0;transform:scale(.96)}
                }
                @media(prefers-reduced-motion:reduce){
                    ::view-transition-old(root),::view-transition-new(root){animation:none}
                }
            `;

            head.appendChild(style);
            return true;
        }
    };

    if (window.RedCheckOSS) {
        console.warn(
            `${LOG_PREFIX} ⚠️ Existing RedCheckOSS global detected; replacing it`
        );
    }

    window.RedCheckOSS = RedCheckOSS;

    const start = () => {
        try {
            RedCheckOSS.init().catch(error => {
                console.error(
                    `${LOG_PREFIX} ❌ INIT FATAL ERROR:`,
                    error
                );
            });
        } catch (error) {
            console.error(
                `${LOG_PREFIX} ❌ INIT START ERROR:`,
                error
            );
        }
    };

    const boot = () => {
        try {
            // Heavy is intentionally loaded on every boot.
            // UI/config remain entirely in check.js.
            start();
        } catch (error) {
            console.error(
                `${LOG_PREFIX} ❌ BOOT ERROR:`,
                error
            );
        }
    };

    if (document.readyState === "loading") {
        document.addEventListener(
            "DOMContentLoaded",
            boot,
            { once: true }
        );
    } else {
        boot();
    }
})();
