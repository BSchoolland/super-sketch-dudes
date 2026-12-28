// Benchmarks the map pad in headless Chromium: this checkout's against another's (the old engine), same marks.
// Usage: node scripts/drawbench.mjs [other checkout, default ../sketch-battle] [--only new|old] [--big] [--edge]
// --edge: only fill taps on blank pages, whose regions all reach the edge
// Headless Chromium draws in software, so this measures the CPU side (painting, fills, undo, uploads), not the GPU.
import { build } from "esbuild";
import { chromium } from "playwright";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const other = path.resolve(process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : path.join(here, "../sketch-battle"));
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;

async function bundle(root) {
  const out = await build({
    entryPoints: [path.join(here, "scripts/drawbench/bench.ts")], bundle: true, write: false, format: "iife", platform: "browser",
    // the pad needs only the UI's font from the screens' module, which brings the whole game with it: a stub stands in
    plugins: [{
      name: "pad-under-test",
      setup(b) {
        // the bench's pad is the chosen checkout's
        b.onResolve({ filter: /mapgen\/pad$/ }, (a) => (a.importer.endsWith("bench.ts") ? { path: path.join(root, "client/src/mapgen/pad.ts") } : undefined));
        b.onResolve({ filter: /\/screens\/ui$|^\.\/ui$/ }, () => ({ path: "ui", namespace: "stub" }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export const FONT = 'sans-serif';", loader: "js" }));
      },
    }],
    logLevel: "error",
    define: { __BUILD__: "\"bench\"", "import.meta.env": JSON.stringify({ BASE_URL: "/", DEV: false, PROD: true, MODE: "production" }) },
  });
  return out.outputFiles[0].text;
}

const browser = await chromium.launch({ args: ["--enable-precise-memory-info", "--js-flags=--max-old-space-size=8192"] });
async function bench(root, opts, fn = "bench") {
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.error("page error:", e.message));
  await page.setContent("<!doctype html><body></body>");
  await page.addScriptTag({ content: await bundle(root) });
  return page.evaluate(([f, o]) => window[f](...o), [fn, fn === "bench" ? [opts] : opts]).finally(() => page.close());
}

if (process.argv.includes("--edge")) {
  const sizes = [[1600, 1000], [4800, 3000], [48000, 30000]];
  if (only !== "old") console.log("## new\n" + JSON.stringify(await bench(here, [sizes, 20], "edgeTaps"), null, 1));
  if (only !== "new") console.log("## old\n" + JSON.stringify(await bench(other, [sizes.slice(0, 2), 10], "edgeTaps"), null, 1));
  await browser.close();
  process.exit(0);
}

const SAME = { w: 4800, h: 3000, load: 3000, loadFills: 150, strokes: 150, fills: 40, undos: 190 };
// fills tapped at random here would mostly land on the open background, each a page-wide flood: the load has one
const BIG = { w: 48000, h: 30000, load: 100_000, loadFills: 3000, strokes: 150, fills: 0, undos: 150, background: 1 };
const rows = [];
// the old pad repaints every fill on each undo: a handful is all it can do in a sitting
if (only !== "new") rows.push(["old, 4800x3000", await bench(other, { ...SAME, fills: 10, undos: 3 })]);
if (only !== "old") rows.push(["new, 4800x3000", await bench(here, SAME)]);
if (process.argv.includes("--big") && only !== "old") rows.push(["new, 48000x30000 (100x)", await bench(here, BIG)]);
for (const [name, r] of rows) console.log(`\n## ${name}\n${JSON.stringify(r, null, 1)}`);
await browser.close();
