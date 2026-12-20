// ログイン前の「SNS・パスキー」「SK Hub ID」の切り替え。ログインの仕組みは account-page.js・assets/hub/account.js
// SK Hub ID のタブを開いたら、Search3958 のログイン画面を iframe（埋め込み）で出し、SK Hub ID のボタンと同じ流れ（signIn("of8")）で結果を待つ
let embedStarted = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function startEmbed(box) {
  const pane = box.querySelector('[data-acct-lpane="b"]');
  const frame = pane.querySelector("[data-acct-of8-frame]");
  const btn = pane.querySelector('[data-acct-signin="of8"]');
  for (let i = 0; i < 60 && !window.OF8Account; i++) await sleep(100);
  if (!window.OF8Account || typeof window.OF8Account.loginEmbedded !== "function") { pane.classList.add("no-embed"); return; }
  embedStarted = true;
  pane.classList.add("is-embed");
  frame.hidden = false;
  btn.click();
}
document.addEventListener("click", (e) => {
  const tab = e.target.closest("[data-acct-ltab]");
  if (!tab) return;
  const box = tab.closest(".acct-login-r");
  if (tab.dataset.acctLtab === "a" && embedStarted) { location.reload(); return; } // 待っているログインをやめる（ほかの方法をすぐ使えるように）
  box.querySelectorAll("[data-acct-ltab]").forEach((t) => { const on = t === tab; t.classList.toggle("on", on); t.setAttribute("aria-selected", String(on)); });
  box.querySelectorAll("[data-acct-lpane]").forEach((p) => { p.hidden = p.dataset.acctLpane !== tab.dataset.acctLtab; });
  if (tab.dataset.acctLtab === "b" && !embedStarted) startEmbed(box);
});
// iframe の高さ（Search3958 のログイン画面から届く。送り元と窓を確かめる）
window.addEventListener("message", (e) => {
  if (e.origin !== "https://search3958.github.io" || !e.data || e.data.type !== "OF8_EMBED_HEIGHT") return;
  const frame = document.querySelector("[data-acct-of8-frame]");
  if (!frame || e.source !== frame.contentWindow || !(e.data.height > 0)) return;
  frame.style.height = Math.min(Math.ceil(e.data.height), 900) + "px";
});
