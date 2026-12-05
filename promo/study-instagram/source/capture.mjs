import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)(process.env.PW || "playwright");
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "stills"); mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
await p.goto("file://" + join(here, "story.html"));
await p.evaluate(() => document.fonts.ready);
const names = ["01_cover", "02_card", "03_modes", "04_cta"];
for (let i = 1; i <= 4; i++) {
  await p.evaluate((i) => document.querySelectorAll(".s").forEach((e) => e.classList.toggle("on", e.id === "s" + i)), i);
  await p.waitForTimeout(300);
  await p.screenshot({ path: join(out, names[i - 1] + ".png") });
}
await b.close();
