import { chromium } from "playwright";
import fs from "node:fs";
const sess = JSON.parse(fs.readFileSync("/tmp/ssd-title/sess.json", "utf8"));
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
await p.addInitScript((s) => localStorage.setItem("sketchbattle.account", JSON.stringify(s)), sess);
await p.goto("https://bschoolland.dev/super-sketch-staging/", { waitUntil: "networkidle" });
await p.waitForTimeout(5000);
const steps = JSON.parse(process.argv[2]);
let n = 0;
for (const s of steps) {
  if (s.key) await p.keyboard.press(s.key);
  if (s.click) await p.mouse.click(s.click[0], s.click[1]);
  await p.waitForTimeout(s.wait ?? 700);
  if (s.shot) await p.screenshot({ path: `/tmp/ssd-ship/${s.shot}.png` });
  n++;
}
await b.close();
