// A lost 2D canvas context (client/src/render/canvasloss.ts), simulated in headless Chromium, which never loses one
// for real: its canvases are software. For each stage it plays a training match, reads the frame back, then does
// what Chrome does on a GPU loss: contextlost on the main canvas, every GPU canvas cleared (willReadFrequently ones
// are software and keep their pixels), every pattern made before it drawing nothing, and the main canvas reset and
// sent contextrestored. A few frames later the frame must look like it did before: paper, not black, with as much ink.
// Usage: node scripts/ctxlosscheck.mjs [base url] [--shots <dir>]   (base defaults to the dev server, http://localhost:5175/)
import { chromium } from "playwright";
import fs from "node:fs";

const base = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "http://localhost:5175/";
const shotsAt = process.argv.indexOf("--shots");
const shots = shotsAt > 0 ? process.argv[shotsAt + 1] : "/tmp/ssd-ctxloss-shots";
fs.mkdirSync(shots, { recursive: true });
const STAGES = ["rooftops", "skyline", "stadium", "proving"];

/** Keeps every canvas the page makes and every pattern, so the check can blank them the way a lost context does. */
function instrument() {
  const canvases = [];
  const make = Document.prototype.createElement;
  Document.prototype.createElement = function (tag, ...rest) {
    const el = make.call(this, tag, ...rest);
    if (String(tag).toLowerCase() === "canvas") canvases.push(el);
    return el;
  };
  const software = new WeakSet();
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind, opts) {
    if (opts?.willReadFrequently) software.add(this);
    return getContext.call(this, kind, opts);
  };
  const patterns = [];
  const stale = new WeakSet();
  const createPattern = CanvasRenderingContext2D.prototype.createPattern;
  CanvasRenderingContext2D.prototype.createPattern = function (...args) {
    const p = createPattern.apply(this, args);
    if (p) patterns.push(p);
    return p;
  };
  const fill = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, "fillStyle");
  Object.defineProperty(CanvasRenderingContext2D.prototype, "fillStyle", {
    get() { return fill.get.call(this); },
    set(v) { fill.set.call(this, stale.has(v) ? "rgba(0,0,0,0)" : v); },
  });
  window.__ctxloss = {
    lose(main) {
      main.dispatchEvent(new Event("contextlost"));
      let cleared = 0;
      for (const c of canvases) if (c !== main && !software.has(c)) { c.width = c.width; cleared++; }
      for (const p of patterns) stale.add(p);
      const lostPatterns = patterns.length;
      patterns.length = 0;
      main.width = main.width;
      main.dispatchEvent(new Event("contextrestored"));
      return { cleared, lostPatterns };
    },
  };
}

/**
 * The main canvas read back at full size (a small one blurs the hatching into the paper): the share that is paper,
 * near black, or anything else (ink). Kept as `window.__frame`; with `compare`, also how much of each fighter's box
 * and of the HUD band changed since the kept frame (training fighters stand still: with the hitboxes off, a drawn
 * fighter barely changes).
 */
function readFrame(compare) {
  const main = document.getElementById("game");
  const w = main.width, h = main.height;
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(main, 0, 0);
  const d = g.getImageData(0, 0, w, h).data;
  let paper = 0, black = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (Math.abs(d[i] - 0xf4) + Math.abs(d[i + 1] - 0xef) + Math.abs(d[i + 2] - 0xe4) <= 12) paper++;
    else if (d[i] + d[i + 1] + d[i + 2] < 20) black++;
  }
  const n = w * h;
  const out = { paper: paper / n, black: black / n, ink: 1 - (paper + black) / n, changed: {} };
  const k = w / 1920;
  const v = window.sketchbattle.screen;
  const boxes = { hud: [0, 1080 - 160, 1920, 1080] };
  v.match.state.fighters.forEach((f, i) => {
    const p = v.renderer.cam.toScreen(f.x, f.y), z = v.renderer.cam.zoom;
    boxes[`p${i + 1}`] = [p.x - 70 * z, p.y - 200 * z, p.x + 70 * z, p.y + 10 * z];
  });
  if (compare) {
    const was = window.__frame;
    for (const [name, [x0, y0, x1, y1]] of Object.entries(boxes)) {
      let all = 0, diff = 0;
      for (let y = Math.max(0, Math.floor(y0 * k)); y < Math.min(h, y1 * k); y++) for (let x = Math.max(0, Math.floor(x0 * k)); x < Math.min(w, x1 * k); x++) {
        const i = (y * w + x) * 4;
        all++;
        if (Math.abs(d[i] - was[i]) + Math.abs(d[i + 1] - was[i + 1]) + Math.abs(d[i + 2] - was[i + 2]) > 60) diff++;
      }
      out.changed[name] = all ? diff / all : 0;
    }
  }
  window.__frame = d;
  return out;
}

const browser = await chromium.launch();
let failed = 0;
for (const stage of STAGES) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript(instrument);
  await page.goto(new URL(`?quick=1&training=1&f=woodstove,rocket&stage=${stage}&seed=3`, base).href);
  await page.waitForFunction(() => window.sketchbattle?.screen?.match, null, { timeout: 20000 });
  await page.evaluate(() => { window.sketchbattle.screen.renderer.showHitboxes = false; });
  await page.waitForTimeout(3500);
  await page.evaluate(readFrame, false);
  await page.waitForTimeout(500);
  // what changes between two frames anyway (the stage's boiling lines, the idle fighters)
  const before = await page.evaluate(readFrame, true);
  await page.screenshot({ path: `${shots}/${stage}-before.png` });
  const lost = await page.evaluate(() => window.__ctxloss.lose(document.getElementById("game")));
  await page.waitForTimeout(1500);
  const after = await page.evaluate(readFrame, true);
  await page.screenshot({ path: `${shots}/${stage}-after.png` });
  const fmt = (f) => `paper ${f.paper.toFixed(3)} black ${f.black.toFixed(3)} ink ${f.ink.toFixed(3)}${Object.entries(f.changed).map(([n, c]) => ` · ${n} ${(c * 100).toFixed(1)}% changed`).join("")}`;
  const problems = [];
  if (after.black > before.black + 0.01) problems.push("black where the paper was");
  if (after.paper < before.paper - 0.05) problems.push("less paper");
  if (after.ink < before.ink * 0.8) problems.push("ink gone (fighters, hatching, HUD)");
  for (const [name, c] of Object.entries(after.changed)) if (c > before.changed[name] + 0.03) problems.push(`${name} isn't drawn as it was`);
  if (errors.length) problems.push(`page errors: ${errors.join(" | ")}`);
  console.log(`${problems.length ? "FAIL" : "ok  "} ${stage}: ${lost.cleared} canvases cleared, ${lost.lostPatterns} patterns lost\n      before ${fmt(before)}\n      after  ${fmt(after)}${problems.length ? `\n      ${problems.join("; ")}` : ""}`);
  if (problems.length) failed++;
  await page.close();
}
await browser.close();
console.log(`screenshots in ${shots}`);
if (failed) { console.error(`${failed} of ${STAGES.length} stages did not recover`); process.exitCode = 1; }
