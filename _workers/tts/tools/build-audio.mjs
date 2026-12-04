// SK Study の読み上げ音声を、事前に Google Cloud Text-to-Speech で作って R2 に置く
//   node tools/build-audio.mjs                … 数えるだけ（何も作らない・API も呼ばない）
//   node tools/build-audio.mjs --make         … まだ作っていない音声を作る（環境変数 GOOGLE_TTS_API_KEY が必要）
//   node tools/build-audio.mjs --make --upload … 作ったあと R2（sk-study-audio）に置く（wrangler login 済みであること）
//   --max-chars N … 今回作る文字数の上限（既定 60000）。超える手前で止まる。Google の無料枠は月 100 万文字（Neural2）・400 万文字（Standard / WaveNet）
//   --lang ja-JP  … 1 つの言語だけ
// 音声の ID は study/speech.js の audioId() と同じ式（SHA-256(言語 + "\n" + 言葉) の先頭 24 文字）。ファイルは out/<言語>/<ID>.mp3
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../out");
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const MAX_CHARS = Number(opt("--max-chars", 60000));
const ONLY = opt("--lang", "");

// 言語ごとの声（Google の languageCode と name）。Neural2 は月 100 万文字まで無料。中国語は Neural2 がないので WaveNet
const VOICES = {
  "ja-JP": { languageCode: "ja-JP", name: "ja-JP-Neural2-B" },
  "ko-KR": { languageCode: "ko-KR", name: "ko-KR-Neural2-A" },
  "en-US": { languageCode: "en-US", name: "en-US-Neural2-F" },
  "zh-CN": { languageCode: "cmn-CN", name: "cmn-CN-Wavenet-A" }
};
const SPEECH_OF = { en: "en-US", ko: "ko-KR", zh: "zh-CN" };

const audioId = (lang, text) => createHash("sha256").update(`${lang}\n${text}`).digest("hex").slice(0, 24);
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

// 教材から読み上げる言葉を集める（講座の単語・例文・「読む」の例文、ふつうの単語セットの単語・例文）
function collect() {
  const map = new Map(); // `${lang}\n${text}` -> { lang, text }
  const add = (lang, text) => { text = String(text || "").trim(); if (lang && VOICES[lang] && text) map.set(`${lang}\n${text}`, { lang, text }); };
  // 設定の「声」の画面の試し聞き（study/app.js の VOICE_LANGS と同じ文）
  //   ネットの声の分は、声の自己紹介（SAMPLES）。端末の声の分（ふつうのあいさつ）は端末で読むので、ここには入れない
  const SAMPLES = {
    "ja-JP": "こんにちは。初めまして。私は、Google Cloudから届く声です。この声で、単語や例文を読み上げます。",
    "en-US": "Hello. Nice to meet you. I'm the voice from Google Cloud. I'll read your words and example sentences aloud.",
    "ko-KR": "안녕하세요. 처음 뵙겠습니다. 저는 Google Cloud에서 오는 목소리예요. 이 목소리로 단어와 예문을 읽어 드릴게요.",
    "zh-CN": "你好，初次见面。我是来自 Google Cloud 的声音。我会用这个声音为你朗读单词和例句。"
  };
  for (const [l, t] of Object.entries(SAMPLES)) add(l, t);
  const study = path.join(root, "study");
  const sets = readJson(path.join(study, "sets.json"));
  for (const s of sets.sets || sets) {
    const lang = s.lang === "custom" ? s.speech : SPEECH_OF[s.lang];
    for (const w of s.words || []) { add(lang, w.w); add(lang, w.ex); }
  }
  const cdir = path.join(study, "courses");
  for (const f of readdirSync(cdir).filter((x) => x.endsWith(".json"))) {
    const c = readJson(path.join(cdir, f));
    const lang = c.lang === "custom" ? c.speech : SPEECH_OF[c.lang];
    for (const s of c.sets || []) for (const w of s.words || []) { add(lang, w.w); add(lang, w.ex); }
    for (const u of c.units || []) for (const b of (u.lesson && u.lesson.blocks) || []) {
      if (b.type === "phrases") for (const i of b.items) add(lang, i.ko);
      if (b.type === "tiles") for (const i of b.items) add(lang, i.speak || i.main);
    }
  }
  return [...map.values()].filter((x) => !ONLY || x.lang === ONLY);
}

const items = collect().map((x) => ({ ...x, id: audioId(x.lang, x.text) }));
const fileOf = (x) => path.join(outDir, x.lang, `${x.id}.mp3`);
const todo = items.filter((x) => !existsSync(fileOf(x)));
const sum = (a) => a.reduce((n, x) => n + x.text.length, 0);
console.log(`教材の言葉: ${items.length} 本 / ${sum(items)} 文字`);
for (const l of Object.keys(VOICES)) { const a = items.filter((x) => x.lang === l); if (a.length) console.log(`  ${l}: ${a.length} 本 / ${sum(a)} 文字`); }
console.log(`まだ作っていない: ${todo.length} 本 / ${sum(todo)} 文字（今回の上限 ${MAX_CHARS} 文字）`);

async function synth(x, key) {
  const v = VOICES[x.lang];
  const res = await fetch(`https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(key)}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input: { text: x.text }, voice: v, audioConfig: { audioEncoding: "MP3", speakingRate: 1.0 } })
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
  return Buffer.from((await res.json()).audioContent, "base64");
}

if (flag("--make")) {
  const key = process.env.GOOGLE_TTS_API_KEY;
  if (!key) { console.error("環境変数 GOOGLE_TTS_API_KEY がありません。作らずに止まります。"); process.exit(1); }
  let used = 0, made = 0;
  for (const x of todo) {
    if (used + x.text.length > MAX_CHARS) { console.log(`上限（${MAX_CHARS} 文字）の手前で止めます。残りは次回。`); break; }
    try {
      const buf = await synth(x, key);
      mkdirSync(path.dirname(fileOf(x)), { recursive: true });
      writeFileSync(fileOf(x), buf);
      used += x.text.length; made++;
      if (made % 50 === 0) console.log(`  ${made} 本（${used} 文字）`);
    } catch (e) { console.error(`失敗 ${x.lang} ${x.text}: ${e.message}`); process.exit(1); }
  }
  console.log(`作った: ${made} 本 / ${used} 文字`);
}

if (flag("--upload")) {
  // 置いたものは out/.uploaded.json に記録し、2 回目からは飛ばす。--concurrency N（既定 8）本ずつ同時に送る
  const logFile = path.join(outDir, ".uploaded.json");
  const done = new Set(existsSync(logFile) ? JSON.parse(readFileSync(logFile, "utf8")) : []);
  const queue = items.filter((x) => existsSync(fileOf(x)) && !done.has(`${x.lang}/${x.id}`));
  const N = Math.max(1, Number(opt("--concurrency", 8)));
  const cwd = path.resolve(outDir, "..");
  console.log(`R2 に置く: ${queue.length} 本（${done.size} 本は置き済み）`);
  let ok = 0, ng = 0;
  const put = (x) => new Promise((resolve) => {
    const c = spawn("npx", ["wrangler", "r2", "object", "put", `sk-study-audio/${x.lang}/${x.id}.mp3`, "--file", fileOf(x), "--content-type", "audio/mpeg", "--remote"], { shell: true, cwd, stdio: "ignore" });
    c.on("close", (code) => {
      if (code === 0) { ok++; done.add(`${x.lang}/${x.id}`); } else ng++;
      if ((ok + ng) % 50 === 0) { writeFileSync(logFile, JSON.stringify([...done])); console.log(`  ${ok + ng} / ${queue.length}`); }
      resolve();
    });
  });
  const workers = Array.from({ length: N }, async () => { for (let x; (x = queue.shift());) await put(x); });
  const total = queue.length;
  await Promise.all(workers);
  writeFileSync(logFile, JSON.stringify([...done]));
  console.log(`R2 に置いた: ${ok} 本 / 失敗: ${ng} 本（失敗はもう一度 --upload で再開できます）`);
}
