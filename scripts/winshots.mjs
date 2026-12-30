// The win celebration in a real browser: a CPU match fast-forwarded to its end, screenshots through the celebration and
// the result screen after it, and (--record) a clip with the game's sound.
// Usage: node scripts/winshots.mjs <base> <out dir> [--query "f=rocket,wizard&stage=proving&seed=3"] [--phone] [--upright] [--size 693x320]
//        [--record] [--skip 2.5] [--name prefix]
// <base> is a quick-match page (http://localhost:3123/) or any URL that ends in a match (pass --manual and get there yourself).
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const [base, out] = args;
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i < 0 ? d : args[i + 1]; };
const flag = (k) => args.includes(`--${k}`);
if (!base || !out) { console.error("usage: node scripts/winshots.mjs <base> <out dir> [--query q] [--phone] [--upright] [--size WxH] [--record] [--skip s] [--name prefix]"); process.exit(2); }
const query = opt("query", "f=rocket,wizard&stage=proving&seed=3");
const name = opt("name", "win");
const skip = opt("skip", null);
fs.mkdirSync(out, { recursive: true });

const phone = flag("phone"), upright = flag("upright");
const size = opt("size", null)?.split("x").map(Number);
const viewport = size ? { width: size[0], height: size[1] } : phone ? (upright ? { width: 390, height: 844 } : { width: 844, height: 390 }) : { width: 1280, height: 720 };
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage({ viewport, deviceScaleFactor: phone ? 3 : 1, isMobile: phone, hasTouch: phone });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
// the phone's "still working on mobile" note
await page.addInitScript(() => localStorage.setItem("sketchbattle.mobileNote", "1"));
if (flag("record")) await page.addInitScript(() => {
  const taps = new WeakMap();
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (dest, ...rest) {
    if (dest instanceof AudioDestinationNode) {
      let tap = taps.get(dest.context);
      if (!tap) { tap = dest.context.createMediaStreamDestination(); taps.set(dest.context, tap); window.__tap = tap; }
      connect.call(this, tap);
    }
    return connect.call(this, dest, ...rest);
  };
});
await page.goto(`${base}${base.includes("?") ? "&" : "?"}quick=1&p1=cpu&p2=cpu&cpu=9&stocks=1&${query}`);
await page.waitForFunction(() => window.sketchbattle?.screen?.match);
// a key or tap unlocks the audio
await (phone ? page.touchscreen.tap(viewport.width / 2, viewport.height / 2) : page.evaluate(() => window.dispatchEvent(new KeyboardEvent("keydown", { code: "F13" }))));
await page.waitForFunction(() => window.sketchbattle.screen.countdown <= 0, null, { timeout: 15000 });
// fight on fast-forward until a second before the end
await page.evaluate(async () => {
  const s = window.sketchbattle.screen;
  for (let i = 0; i < 60 * 60 * 4 && !s.match.state.ended; i++) {
    s.debugStep(1);
    if (i % 600 === 0) await new Promise((r) => setTimeout(r, 0));
  }
  if (!s.match.state.ended) throw new Error("the match didn't end in 4 minutes of sim");
});

let rec = null;
if (flag("record")) {
  await page.waitForFunction(() => window.__tap, null, { timeout: 5000 });
  rec = page.evaluate(async (ms) => {
    const stream = document.querySelector("canvas").captureStream(60);
    stream.addTrack(window.__tap.stream.getAudioTracks()[0]);
    const r = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp9,opus", videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 192_000 });
    const chunks = [];
    r.ondataavailable = (e) => chunks.push(e.data);
    const done = new Promise((res) => { r.onstop = res; });
    r.start(1000);
    await new Promise((res) => setTimeout(res, ms));
    r.stop();
    await done;
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }, 11000);
}

const shot = (label) => page.screenshot({ path: path.join(out, `${name}-${label}.png`) });
const t0 = Date.now();
const at = async (secs) => { const wait = t0 + secs * 1000 - Date.now(); if (wait > 0) await page.waitForTimeout(wait); };
const marks = skip ? [0.6, 1.6, Number(skip)] : [0.6, 1.5, 1.9, 2.4, 3.6, 5.0, 7.0];
for (const m of marks) {
  await at(m);
  if (skip && m === Number(skip)) {
    await (phone ? page.touchscreen.tap(viewport.width / 2, viewport.height / 2) : page.keyboard.press("KeyK"));
    await page.waitForTimeout(1200);
    const s = await page.evaluate(() => ({ celebrating: !!window.sketchbattle.screen.celebration }));
    if (s.celebrating) throw new Error("a key press didn't skip the celebration");
    await shot("skipped");
    break;
  }
  const t = await page.evaluate(() => window.sketchbattle.screen.celebration?.t ?? null);
  await shot(t === null ? `at${m}` : `t${t.toFixed(1)}`);
}
if (!skip) {
  await page.waitForFunction(() => window.sketchbattle.screen.celebrated && !window.sketchbattle.screen.celebration, null, { timeout: 12000 });
  await page.waitForTimeout(600);
  await shot("result");
}
if (rec) {
  const webm = await rec;
  const raw = path.join(out, `${name}.webm`), mp4 = path.join(out, `${name}.mp4`);
  fs.writeFileSync(raw, Buffer.from(webm, "base64"));
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", raw, "-c:v", "libx264", "-crf", "22", "-preset", "medium", "-pix_fmt", "yuv420p", "-r", "60", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", mp4]);
  fs.rmSync(raw);
  console.log(`wrote ${mp4}`);
}
await browser.close();
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
console.log(`shots in ${out}`);
