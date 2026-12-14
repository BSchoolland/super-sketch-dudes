// The map played by four CPUs in the real game, drawn by its own draw.js: a video, and a contact sheet of stills, so
// you can watch it the way a player will. --set makes something happen on a given frame (stageVars, so you don't have
// to wait for the CPUs to chop the tree): "300:tree=1,treeT=@" sets tree to 1 and treeT to the current frame at
// frame 300. Each --at takes a still at that frame too, zoomed in on x,y if given ("400@120,-300,1.8").
// A draw.js that throws, or anything else erroring in the page, fails the clip (exit 1) with the error.
// --empty takes its still of the map alone: no fighters, effects or HUD, the whole camera box unless pinned (for the map's picture).
// Usage: npx tsx generator/map-tools/clip.ts <bundleDir> [--out clip.mp4] [--seconds 30] [--fighters a,b,c,d]
//          [--set frame:k=v,...]... [--at frame[@x,y,zoom]]... [--empty frame[@x,y,zoom]]... [--no-video]
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer, type Plugin } from "vite";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const opt = (k: string): string | null => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : null; };
const all = (k: string): string[] => args.flatMap((a, i) => (a === `--${k}` ? [args[i + 1]] : []));
const dir = args.find((a, i) => !a.startsWith("--") && (i === 0 || !args[i - 1].startsWith("--") || args[i - 1] === "--no-video"));
if (!dir || !fs.existsSync(path.join(dir, "bundle.json"))) { console.error("usage: npx tsx generator/map-tools/clip.ts <bundleDir> [--out clip.mp4] [--seconds 30] [--set frame:k=v,...] [--at frames]"); process.exit(2); }
const bundleDir = path.resolve(dir);
const out = path.resolve(opt("out") ?? path.join(bundleDir, "..", "clip.mp4"));
const seconds = Number(opt("seconds") ?? 30);
const fighters = opt("fighters") ?? "rocket,wizard,woodstove,slugbert";
const noVideo = args.includes("--no-video");
const sets = all("set").map((s) => { const [f, kv] = s.split(":"); return { frame: Number(f), vars: Object.fromEntries(kv.split(",").map((p) => p.split("="))) as Record<string, string> }; });
// one --at per still: "frame" or "frame@x,y[,zoom]"
const stills = [...all("at").map((a) => ({ a, empty: false })), ...all("empty").map((a) => ({ a, empty: true }))].map(({ a, empty }) => {
  const [f, at] = a.split("@");
  const [x, y, z] = (at ?? "").split(",").map(Number);
  if (!Number.isFinite(Number(f)) || (at && !(Number.isFinite(x) && Number.isFinite(y)))) { console.error(`--at ${a}: want frame or frame@x,y[,zoom]`); process.exit(2); }
  return { frame: Number(f), pin: at ? { x, y, zoom: Number.isFinite(z) ? z : 1.6 } : null, empty };
});

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const serveCandidate: Plugin = {
  name: "map-candidate",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const url = decodeURIComponent((req.url ?? "").split("?")[0]);
      const prefix = "/map-preview/";
      if (!url.startsWith(prefix)) return next();
      const file = path.resolve(bundleDir, url.slice(prefix.length));
      if (!file.startsWith(bundleDir) || !fs.existsSync(file)) { res.statusCode = 404; res.end(); return; }
      res.setHeader("cache-control", "no-store");
      res.end(fs.readFileSync(file));
    });
  },
};

const server = await createServer({ configFile: path.join(root, "client/vite.config.ts"), root: path.join(root, "client"), plugins: [serveCandidate], logLevel: "silent", server: { port: 5600 + Math.floor(Math.random() * 100), strictPort: false, host: "127.0.0.1" } });
await server.listen();
const url = server.resolvedUrls!.local[0];
const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on("pageerror", (e) => errors.push(String(e)));
  // the dev server has no game backend: its sign-in and telemetry 500s are not the map's
  page.on("console", (m) => { if (m.type() === "error" && !/status of 500|HTTP 500|sign-in|class-time|wide events/.test(m.text())) errors.push(m.text()); });
  await page.goto(`${url}?quick=1&p1=cpu&p2=cpu&cpu=9&f=${fighters}&mapbundle=map-preview/bundle.json&seed=4&stocks=3`);
  await page.waitForFunction(() => (window as any).sketchbattle?.screen?.match, null, { timeout: 90_000 });
  if (!noVideo) await page.evaluate(() => {
    const stream = document.querySelector("canvas")!.captureStream(60);
    const rec = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp9", videoBitsPerSecond: 5_000_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    (window as any).__rec = { rec, chunks };
    rec.start(1000);
  });
  const frameNow = () => page.evaluate(() => (window as any).sketchbattle.screen.match.state.frame as number);
  const shots: string[] = [];
  const sheetDir = out.replace(/\.mp4$/, "") + "-stills";
  fs.rmSync(sheetDir, { recursive: true, force: true });
  fs.mkdirSync(sheetDir, { recursive: true });
  const t0 = Date.now();
  const pending = [...sets].sort((a, b) => a.frame - b.frame), wanted = [...stills].sort((a, b) => a.frame - b.frame);
  let nextStill = 2000;
  while (Date.now() - t0 < seconds * 1000) {
    const f = await frameNow();
    while (pending.length && pending[0].frame <= f) {
      const s = pending.shift()!;
      await page.evaluate((vars) => {
        const st = (window as any).sketchbattle.screen.match.state;
        for (const [k, v] of Object.entries(vars)) st.stageVars[k] = v === "@" ? st.frame : Number(v);
      }, s.vars);
    }
    while (wanted.length && wanted[0].frame <= f) {
      const w = wanted.shift()!;
      await page.evaluate(({ pin, empty }) => { const r = (window as any).sketchbattle.screen.renderer; if (pin) r.cam.pinned = pin; else if (empty) r.cam.whole = true; r.empty = empty; }, { pin: w.pin, empty: w.empty });
      await page.waitForTimeout(w.pin || w.empty ? 120 : 0);
      const p = path.join(sheetDir, `f${String(f).padStart(5, "0")}${w.pin ? "-zoom" : ""}${w.empty ? "-empty" : ""}.png`);
      await page.screenshot({ path: p }); shots.push(p);
      await page.evaluate(() => { const r = (window as any).sketchbattle.screen.renderer; r.cam.pinned = null; r.cam.whole = false; r.empty = false; });
    }
    if (Date.now() - t0 >= nextStill) {
      const p = path.join(sheetDir, `f${String(f).padStart(5, "0")}.png`);
      await page.screenshot({ path: p }); shots.push(p);
      nextStill += 3000;
    }
    await page.waitForTimeout(50);
  }
  if (!noVideo) {
    const webm = await page.evaluate(async () => {
      const { rec, chunks } = (window as any).__rec;
      await new Promise((r) => { rec.onstop = r; rec.stop(); });
      const buf = await new Blob(chunks).arrayBuffer();
      let s = ""; const b = new Uint8Array(buf);
      for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
      return btoa(s);
    });
    const tmp = out.replace(/\.mp4$/, ".webm");
    fs.writeFileSync(tmp, Buffer.from(webm, "base64"));
    await promisify(execFile)("ffmpeg", ["-v", "error", "-y", "-i", tmp, "-c:v", "libx264", "-crf", "28", "-preset", "veryfast", "-vf", "scale=960:-2", out]);
    fs.rmSync(tmp);
    console.log(`video: ${out}`);
  }
  // a contact sheet of the stills, three across
  if (shots.length) {
    const sheet = out.replace(/\.mp4$/, "") + "-sheet.png";
    await promisify(execFile)("python3", ["-I", "-c", `
import sys
from PIL import Image
shots = sys.argv[2:]
ims = [Image.open(p).resize((640, 360)) for p in shots]
cols = 3; rows = (len(ims) + cols - 1) // cols
g = Image.new("RGB", (cols * 640, rows * 360), "white")
for i, im in enumerate(ims): g.paste(im, ((i % cols) * 640, (i // cols) * 360))
g.save(sys.argv[1])`, sheet, ...shots]);
    console.log(`stills: ${sheetDir} (${shots.length}), sheet: ${sheet}`);
  }
} finally {
  await browser.close();
  await server.close();
}
if (errors.length) {
  console.error(`errors in the page while it played:\n${[...new Set(errors)].map((e) => `  ${e.slice(0, 400)}`).join("\n")}`);
  process.exit(1);
}
console.log("no errors in the page");
