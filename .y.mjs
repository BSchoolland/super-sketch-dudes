import { chromium } from "playwright";
import fs from "node:fs";
const sess = JSON.parse(fs.readFileSync("/tmp/ssd-title/sess.json", "utf8"));
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
p.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.log("console", m.type(), m.text().slice(0, 800)); });
p.on("pageerror", (e) => console.log("pageerror", String(e.stack ?? e).slice(0, 1500)));
await p.addInitScript((s) => localStorage.setItem("sketchbattle.account", JSON.stringify(s)), sess);
await p.goto("https://bschoolland.dev/super-sketch-staging/", { waitUntil: "networkidle" });
await p.waitForTimeout(5000);
const c = async (x, y, w = 1500) => { await p.mouse.click(x, y); await p.waitForTimeout(w); };
await c(960, 587, 3000); await c(300, 330, 2500);
console.log("screen", await p.evaluate(() => window.sketchbattle.screen.constructor.name));
await p.keyboard.press("Enter"); await p.waitForTimeout(1000);
const name = () => p.evaluate(() => window.sketchbattle.screen.constructor.name);
for (let i = 0; i < 8; i++) { await p.waitForTimeout(1500); console.log("t", i, await name()); }
await p.screenshot({ path: "/tmp/ssd-ship/bug4.png" });
await b.close();
