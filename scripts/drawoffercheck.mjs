// The pad's card after a first battle, played: a player with no character of their own fights a bot from VS BOTS, goes
// back to the room, and a card offers the draw pad (by mouse on a desktop, by touch on a phone). DRAW ONE lands on the
// pad; LATER takes it down for good; a player who has drawn one never sees it. Starts its own server (DEV_LOGIN=1, a
// scratch data dir) and Vite.
//   node scripts/drawoffercheck.mjs [--out /tmp/ssd-drawoffer]
// Ports: SERVER_PORT 4551, VITE_PORT 6651.
import { chromium, devices } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { viewToCss } from "./lib/view.mjs";

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const OUT = arg("out", "/tmp/ssd-drawoffer");
const SERVER_PORT = Number(process.env.SERVER_PORT ?? 4551), VITE_PORT = Number(process.env.VITE_PORT ?? 6651);
const base = `http://localhost:${VITE_PORT}/`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), "drawoffer-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const problems = [];
const check = (ok, what) => { if (!ok) problems.push(what); console.log(`  ${ok ? "ok" : "PROBLEM"}: ${what}`); };
fs.mkdirSync(OUT, { recursive: true });

/** Pat has drawn one character (house art under another name). */
function seed() {
  const id = "gen-pat-0", dir = path.join(data, "gen", id, "0badf00d"), from = "client/public/house/rocket";
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(data, "gen", "drawings"), { recursive: true });
  fs.mkdirSync(path.join(data, "players"), { recursive: true });
  for (const f of fs.readdirSync(from)) fs.copyFileSync(path.join(from, f), path.join(dir, f));
  const bundle = JSON.parse(fs.readFileSync(path.join(dir, "bundle.json"), "utf8"));
  fs.writeFileSync(path.join(dir, "bundle.json"), JSON.stringify({ ...bundle, id, name: "GRUG", source: bundle.source.split(`name: "${bundle.name}"`).join(`name: "GRUG"`) }));
  fs.copyFileSync(path.join(from, "idle.png"), path.join(data, "gen", "drawings", `${id}.png`));
  const character = { id, owner: "dev-pat", status: "ready", stage: "", error: null, name: "GRUG", tagline: "t", description: "d", drawingUrl: `/gen/drawings/${id}.png`, bundleUrl: `/gen/${id}/0badf00d/bundle.json`, sheetUrl: null, createdAt: 1e5, origin: "creator", public: true };
  fs.writeFileSync(path.join(data, "players", "dev-pat.json"), JSON.stringify({ player: { id: "dev-pat", name: "Pat", avatar: null }, lastPlayed: null, characters: [character], saved: [] }));
}

const children = [];
function run(cmd, args, env) {
  children.push(spawn(cmd, args, { env: { ...process.env, ...env }, stdio: "ignore", detached: true }));
}
async function up(url, what) {
  for (let i = 0; i < 150; i++) {
    try { if ((await fetch(url)).ok) return; } catch { /* not listening yet */ }
    await sleep(200);
  }
  throw new Error(`${what} never came up at ${url}`);
}

const screenName = (page) => page.evaluate(() => window.sketchbattle.screen.constructor.name);

/** `name` from the title through VS BOTS and a finished match, back to the room. */
async function afterBattle(browser, name, options, phone) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.on("pageerror", (e) => problems.push(`${name}: ${e.message}`));
  await page.addInitScript(() => { localStorage.setItem("sketchbattle.settings", JSON.stringify({ volume: 0, music: 0 })); localStorage.setItem("sketchbattle.mobileNote", "1"); });
  await page.goto(`${base}?dev=${name}`);
  await page.waitForFunction(() => window.sketchbattle?.screen?.constructor.name === "TitleScreen" && window.sketchbattle.screen.items.length, null, { timeout: 30000 });
  await page.evaluate(async () => {
    const flow = await import("/src/screens/flow.ts"), ui = await import("/src/screens/ui.ts"), fighters = await import("/src/fighters.ts");
    await fighters.refreshLibrary();
    ui.goTo(flow.menus().bots());
  });
  await page.waitForFunction(() => window.sketchbattle.screen.context?.room?.bots?.length === 1, null, { timeout: 15000 });
  await page.evaluate(() => { const s = window.sketchbattle.screen, c = s.botChoices(); s.pick(c[0]); s.pickBot(0, c[1]); });
  await page.waitForFunction(() => { const r = window.sketchbattle.screen.context.room; return r.members[0].fighter && r.bots[0].fighter; }, null, { timeout: 8000 });
  await page.evaluate(() => window.sketchbattle.screen.fight());
  await page.waitForFunction(() => !!window.sketchbattle.screen.picker, null, { timeout: 8000 });
  await sleep(500);
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.sketchbattle.screen.match && window.sketchbattle.screen.countdown <= 0, null, { timeout: 30000 });
  if (phone) {
    const [x, y] = viewToCss(page.viewportSize(), false, 960, 300);
    await page.touchscreen.tap(x, y);
    await page.waitForFunction(() => window.sketchbattle.touch.live, null, { timeout: 5000 });
  }
  // the bot's last stock, off the side
  await page.evaluate(() => { const f = window.sketchbattle.screen.match.state.fighters[1]; f.stocks = 1; f.x = 99999; });
  await page.waitForFunction(() => window.sketchbattle.screen.match.state.ended, null, { timeout: 15000 });
  await sleep(2600);
  if ((await page.evaluate(() => !!window.sketchbattle.tourCard))) problems.push(`${name}: a card came up over the result screen`);
  const menu = await page.evaluate(() => window.sketchbattle.screen.endButtonRects().menu);
  await press(page, menu, phone);
  await page.waitForFunction(() => window.sketchbattle.screen.constructor.name === "OnlineScreen", null, { timeout: 8000 });
  await sleep(1200);
  return page;
}

async function press(page, r, phone) {
  const [x, y] = viewToCss(page.viewportSize(), false, r.x + r.w / 2, r.y + r.h / 2);
  if (phone) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y);
}
const card = (page) => page.evaluate(() => window.sketchbattle.tourCard?.map((b) => b.id) ?? null);
const cardButton = (page, id) => page.evaluate((id) => window.sketchbattle.tourCard.find((b) => b.id === id), id);

let chrome;
try {
  seed();
  run("npx", ["tsx", "server/index.ts"], { PORT: String(SERVER_PORT), SKETCHBATTLE_DATA: data, DEV_LOGIN: "1", GENERATOR_TOKEN: "" });
  await up(`http://localhost:${SERVER_PORT}/api/health`, "server");
  run("npx", ["vite", "--config", "client/vite.config.ts", "--port", String(VITE_PORT), "--strictPort"], { SKETCHBATTLE_SERVER: `http://localhost:${SERVER_PORT}` });
  await up(base, "vite");
  chrome = await chromium.launch();

  console.log("a newcomer on a desktop");
  const newcomer = await afterBattle(chrome, "Newbie", { viewport: { width: 1280, height: 720 } }, false);
  await newcomer.screenshot({ path: path.join(OUT, "desktop-newcomer-card.png") });
  check(String(await card(newcomer)) === "go,skip", `desktop: back in the room after a first battle, the pad's card is up (${await card(newcomer)})`);
  await press(newcomer, await cardButton(newcomer, "go"), false);
  await newcomer.waitForFunction(() => window.sketchbattle.screen.constructor.name === "CreateScreen", null, { timeout: 8000 }).catch(() => {});
  check((await screenName(newcomer)) === "CreateScreen", `desktop: DRAW ONE opens the draw pad (${await screenName(newcomer)})`);
  await sleep(600);
  await newcomer.screenshot({ path: path.join(OUT, "desktop-pad.png") });

  console.log("a newcomer on a phone");
  const thumb = await afterBattle(chrome, "Thumbs", devices["Pixel 7 landscape"], true);
  await thumb.screenshot({ path: path.join(OUT, "phone-newcomer-card.png") });
  check(String(await card(thumb)) === "go,skip", `phone: the pad's card is up (${await card(thumb)})`);
  await press(thumb, await cardButton(thumb, "skip"), true);
  await sleep(600);
  check((await card(thumb)) === null && (await screenName(thumb)) === "OnlineScreen", "phone: LATER takes the card down and leaves them in the room");
  await thumb.reload();
  await thumb.waitForFunction(() => window.sketchbattle?.screen?.constructor.name === "TitleScreen", null, { timeout: 30000 });
  check((await thumb.evaluate(() => JSON.parse(localStorage.getItem("sketchbattle.drawOffer")))).length === 1, "phone: it's remembered as offered");

  console.log("a player who has drawn one");
  const pat = await afterBattle(chrome, "Pat", { viewport: { width: 1280, height: 720 } }, false);
  check((await card(pat)) === null, "a player who has drawn a character gets no card");

  if (problems.length) { console.log(`problems:\n  ${problems.join("\n  ")}`); process.exitCode = 1; }
  else console.log(`PASS drawoffercheck: screenshots in ${OUT}`);
} finally {
  await chrome?.close();
  for (const child of children) { try { process.kill(-child.pid, "SIGTERM"); } catch { /* gone */ } }
  fs.rmSync(data, { recursive: true, force: true });
}
