// SK Study の読み上げ（ブラウザの音声合成 = Web Speech API）
//   ・言語（lang）だけを指定すると、ブラウザが名前順で最初の声を使うことがある
//     （Mac の Chrome では en-US が「Albert」「Bad News」などのおもしろ音声になる）。なので声を自分で選ぶ
//   ・選び方: 本人が設定で選んだ声 → なければ「いちばんきれいな声」（rank()）
//   ・声の一覧はあとから届くことがある（voiceschanged）。届いたら選び直す
//   ・声は、まずネットから取る（おまかせ = ネットの声）。端末の声を選んだときだけ、端末の声で読む
//     ネットの声は 2 段: ① 事前に作った音声（tts.sk-hub.jp/a/<言語>/<ID>.mp3。ID は音声の ID の作り方を参照）
//     ② なければ Worker が Cloudflare AI の MeloTTS で作る mp3（英語・韓国語・中国語だけ）。どちらも使えないときは端末の声で読む
//   ・設定は localStorage の sk_study_speech = { auto, rate, voices: { "en-US": 声の名前 or "sk", … } }
//     auto（既定 true）… 外国語の単語が出たとき（問題・答え合わせ・カード）に自動で読み上げる。日本語は読まない
import { tx } from "./i18n.js";
const KEY = "sk_study_speech";

export const supported = "speechSynthesis" in window && typeof SpeechSynthesisUtterance === "function";
export const RATES = [[0.7, tx("ゆっくり")], [0.9, tx("ふつう")], [1.1, tx("はやい")]];

// 使わない声（効果音のような声・古い声）。名前の一部でも当てはまれば外す
const NOVELTY = /albert|bad news|bahh|bells?|boing|bubbles|cellos|deranged|good news|hysterical|jester|junior|organ|ralph|superstar|trinoids|whisper|wobble|zarvox|fred|grandma|grandpa|rocko|ささやき|オルガン|スーパースター|トリノイド|ベル|道化|震え|おばあさん|おじいさん/i;
// よい声のしるし（大きいほど優先）
const GOOD = [
  [/natural|neural|online/i, 60],          // Edge の「Microsoft … Online (Natural)」
  [/premium|enhanced|拡張|プレミアム/i, 50], // Mac・iPhone で追加でダウンロードした声
  [/siri/i, 45],
  [/^google/i, 40],                         // Chrome の Google の声（ネットにつながっているとき）
  [/samantha|alex|ava|allison|susan|zoe|yuna|sora|ting-?ting|tian-?tian|li-?mu|kyoko|otoya|daniel|karen/i, 30]
];

// SK の声（tts.sk-hub.jp）。対応している言語だけ
const SK_URL = "https://tts.sk-hub.jp/";
const PACK_URL = "https://tts.sk-hub.jp/a/";                 // 事前に作った音声: <PACK_URL><言語>/<ID>.mp3
const SK_LANGS = ["en-US", "ko-KR", "zh-CN", "ja-JP"];       // ネットの声がある言語
const WORKER_LANGS = ["en-US", "ko-KR", "zh-CN"];            // その場で作れる言語（MeloTTS）
export const SK_VOICES = [["sk", tx("ネットの声")]];
export const hasSkVoice = (lang) => SK_LANGS.includes(lang);
export const isSkVoice = (id) => id === "sk";
// 声を選んでいない（おまかせ）か "sk" のとき、ネットの声を先に使う。端末の声を選んだときだけ端末の声
const wantsNet = (lang) => { const id = getSettings().voices[lang]; return hasSkVoice(lang) && (!id || isSkVoice(id)); };
const skFailed = new Set(); // Worker が使えなかった言語（今回の起動のあいだは端末の声にする）
const skAudio = new Map();  // 取ってきた音声を覚えておく（同じ言葉をすぐ読める）
const packMiss = new Set(); // 事前の音声がなかった言葉
let packTries = 0, packHits = 0; // 最初の数回がすべて空振りなら、今回の起動のあいだは事前の音声を探さない

// 音声の ID: SHA-256( 言語 + "\n" + 言葉 ) の 16 進の先頭 24 文字。事前に作るスクリプトも同じ式で名前を付ける
async function audioId(lang, text) {
  const data = new TextEncoder().encode(`${lang}\n${text}`);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
}

let voices = [];
const listeners = new Set();

function loadVoices() {
  if (!supported) return;
  voices = speechSynthesis.getVoices();
  listeners.forEach((fn) => fn());
}
if (supported) {
  loadVoices();
  speechSynthesis.addEventListener("voiceschanged", loadVoices);
}
export function onVoicesChanged(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getSettings() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (e) { /* 既定のまま */ }
  return { auto: true, rate: 0.9, voices: {}, ...s };
}
export function saveSettings(patch) {
  const next = { ...getSettings(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch (e) { /* 保存できなくても動く */ }
  return next;
}

const base = (lang) => String(lang || "").toLowerCase().split(/[-_]/)[0];
function sameLang(voice, lang) {
  const v = voice.lang.toLowerCase().replace("_", "-");
  const l = lang.toLowerCase();
  if (base(v) !== base(l)) return false;
  // 中国語は 普通話（zh-CN）と台湾・香港を分ける
  if (base(l) === "zh") return /cn|hans/.test(l) ? !/tw|hk|hant/.test(v) : true;
  return true;
}
function rank(voice, lang) {
  let score = 0;
  if (voice.lang.replace("_", "-").toLowerCase() === lang.toLowerCase()) score += 20;
  for (const [re, pts] of GOOD) if (re.test(voice.name)) { score += pts; break; }
  if (voice.localService) score += 5; // ネットがなくても話せる
  if (voice.default) score += 2;
  return score;
}

// その言語で使える声（よい順）。おもしろ音声は外す
export function voicesFor(lang) {
  return voices
    .filter((v) => sameLang(v, lang) && !NOVELTY.test(v.name))
    .sort((a, b) => rank(b, lang) - rank(a, lang));
}

export function pickVoice(lang) {
  const chosen = getSettings().voices[lang];
  const list = voicesFor(lang);
  return (chosen && list.find((v) => v.name === chosen)) || list[0] || null;
}

export function canSpeak(lang) {
  if (!lang) return false;
  if (wantsNet(lang)) return true;
  if (!supported) return false;
  // 声の一覧がまだ届いていないブラウザでは、とりあえず話せることにする
  return !voices.length || voicesFor(lang).length > 0;
}

// いま音声を取っている・再生している間は true（正解で次の問題に進むのを、読み上げが終わるまで待つのに使う）
let busy = false;
export const isBusy = () => busy;
let current = null; // Chrome は話している途中の発話を片づけて止めてしまうことがあるので、参照を持っておく
let skPlayer = null;
function mark(button, on) {
  if (!button) return;
  button.classList.toggle("is-speaking", on);
}
function clearMarks() {
  document.querySelectorAll(".speak.is-speaking").forEach((b) => b.classList.remove("is-speaking"));
}

// ネットの音声を取る: ① 事前に作った音声 → ② Worker。どちらもなければ null（端末の声にする）
async function fetchNet(text, lang) {
  const key = `${lang}|${text}`;
  if (skAudio.has(key)) return skAudio.get(key);
  let blob = null;
  if (!packMiss.has(key) && !(packTries >= 5 && packHits === 0) && globalThis.crypto && crypto.subtle) {
    packTries++;
    try {
      const res = await fetch(`${PACK_URL}${lang}/${await audioId(lang, text)}.mp3`);
      if (res.ok) { blob = await res.blob(); packHits++; } else packMiss.add(key);
    } catch (e) { packMiss.add(key); }
  }
  if (!blob && WORKER_LANGS.includes(lang) && !skFailed.has(lang)) {
    const q = new URLSearchParams({ l: lang, t: text });
    const res = await fetch(`${SK_URL}?${q}`);
    if (!res.ok) throw new Error(String(res.status));
    blob = await res.blob();
  }
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  skAudio.set(key, url);
  return url;
}

async function speakSk(text, lang, button) {
  const blobUrl = await fetchNet(text, lang);
  if (!blobUrl) throw new Error("no net voice");
  const a = new Audio(blobUrl);
  a.playbackRate = getSettings().rate;
  const done = () => { if (skPlayer === a) { skPlayer = null; busy = false; } mark(button, false); };
  a.addEventListener("ended", done);
  a.addEventListener("error", done);
  skPlayer = a;
  await a.play();
}

function speakDevice(text, lang, button) {
  if (!supported) { busy = false; return; }
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(String(text));
  u.lang = lang;
  const voice = pickVoice(lang);
  if (voice) u.voice = voice;
  u.rate = getSettings().rate;
  const done = () => { if (current === u) busy = false; if (button) mark(button, false); };
  u.addEventListener("end", done);
  u.addEventListener("error", done);
  if (button) mark(button, true);
  current = u;
  // Chrome は cancel() の直後の speak() を落とすことがあるので、少し待つ
  setTimeout(() => { if (current === u) speechSynthesis.speak(u); }, 30);
}

export function speak(text, lang, { button = null } = {}) {
  if (!lang || !text) return;
  stop();
  busy = true;
  if (button) { clearMarks(); mark(button, true); }
  if (wantsNet(lang)) {
    speakSk(String(text), lang, button).catch((e) => {
      // ネットや Worker が使えない・音声がない・ブラウザが再生を止めた → 端末の声で読む
      if (e && e.name === "NotAllowedError") { busy = false; mark(button, false); return; }
      if (e && e.message !== "no net voice" && WORKER_LANGS.includes(lang)) skFailed.add(lang);
      speakDevice(text, lang, button);
    });
    return;
  }
  speakDevice(text, lang, button);
}

export function stop() {
  busy = false;
  current = null;
  if (skPlayer) { skPlayer.pause(); skPlayer = null; }
  if (supported) speechSynthesis.cancel();
  clearMarks();
}
