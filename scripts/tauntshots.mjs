// A taunt mid-pose in a match, on a desktop and a phone held sideways, from a dev server with test characters.
//   node scripts/tauntshots.mjs <base> <outdir> <fighter bundle url> [opponent bundle url]
import { chromium, devices } from "playwright";
import { mkdirSync } from "node:fs";

const [base, out, mine, theirs = mine] = process.argv.slice(2);
if (!base || !out || !mine) { console.error("usage: node scripts/tauntshots.mjs <base> <outdir> <bundle url> [opponent bundle url]"); process.exit(2); }
mkdirSync(out, { recursive: true });
const idOf = (url) => url.split("/")[2];
const browser = await chromium.launch();
const errors = [];
const views = [
  ["desktop", { viewport: { width: 1920, height: 1080 } }],
  ["phone", { ...devices["Pixel 7 landscape"] }],
];
for (const [name, opts] of views) {
  const context = await browser.newContext(opts);
  await context.addInitScript(() => { localStorage.setItem("sketchbattle.mobileNote", "1"); });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const gens = [...new Set([mine, theirs])].join(",");
  await page.goto(`${base}?quick=1&gen=${gens}&f=${idOf(mine)},${idOf(theirs)}&p2=cpu&cpu=0&stage=proving`);
  await page.waitForFunction(() => window.sketchbattle?.screen?.match && window.sketchbattle.screen.countdown <= 0, null, { timeout: 20000 });
  await page.waitForTimeout(400);
  await page.keyboard.down("KeyT"); await page.waitForTimeout(60); await page.keyboard.up("KeyT");
  const total = await page.evaluate(() => { const s = window.sketchbattle.screen; const f = s.match.state.fighters[0]; return f.move === "taunt" ? 1 : 0; });
  if (!total) errors.push(`${name}: the fighter isn't taunting`);
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${out}/taunt-${idOf(mine)}-${name}.png` });
  await context.close();
}
if (errors.length) { console.error(errors.join("\n")); process.exitCode = 1; }
await browser.close();
