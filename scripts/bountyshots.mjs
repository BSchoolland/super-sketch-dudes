// Bounties, levels and map generations as players meet them, in a real browser: a server on a fresh data dir and Vite.
// Screenshots, on a desktop, a phone held sideways and a phone held upright: the title's corner (a new player, one with
// some of everything, one with rewards waiting), BOUNTIES mid-day and full with rewards waiting, a battle's result with
// what it paid, MAPS with map generations and without, and the map pad's send step.
// Usage: node scripts/bountyshots.mjs [outdir=/tmp/ssd-bounty-shots]   (ports: SHOTS_SERVER_PORT, SHOTS_VITE_PORT)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SERVER_PORT = Number(process.env.SHOTS_SERVER_PORT ?? 3160), VITE_PORT = Number(process.env.SHOTS_VITE_PORT ?? 5360);
const out = process.argv[2] ?? "/tmp/ssd-bounty-shots";
fs.mkdirSync(out, { recursive: true });
const data = fs.mkdtempSync(path.join(os.tmpdir(), "bountyshots-"));
const base = `http://localhost:${VITE_PORT}/`;
const server = `http://localhost:${SERVER_PORT}`;
const children = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(cmd, args, env) {
  const child = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  children.push({ child, log: () => log });
  return child;
}
async function up(url, what) {
  for (let i = 0; i < 150; i++) {
    try { if ((await fetch(url)).ok) return; } catch { /* not listening yet */ }
    await sleep(200);
  }
  throw new Error(`${what} never came up at ${url}\n${children.map((c) => c.log()).join("\n").slice(-3000)}`);
}

const VIEWS = {
  desktop: { viewport: { width: 1920, height: 1080 } },
  sideways: { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  upright: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
};

fs.writeFileSync(path.join(data, "generator-budget.json"), JSON.stringify({ perWeek: 250, weekStartsAt: new Date(Date.now() - 3_600_000).toISOString(), paused: null, waitingPerPlayer: 1, guest: { perIpPerDay: 3 } }));
const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(Date.now());
const card = (id, progress = 0, done = false, seen) => ({ id, progress, done, ...(seen ? { seen } : {}) });
const player = (over) => ({ day, held: 0, maps: 0, waiting: [], xp: 0, matches: [], seq: 0, cards: [], ...over });
// Ben has played today: 7 drawings, a map generation, level 4, a deal partly done; his next battle (on a seventh stage) finishes a bounty that pays a map
// Max is full of both, with rewards waiting; Sam spent his map generation on a map and has none
/** Every view starts from the same day: the server reads this when it starts. */
const seed = () => fs.writeFileSync(path.join(data, "bounties.json"), JSON.stringify({
  "dev-ben": player({ held: 7, maps: 1, xp: 240, cards: [card("play-2", 1), card("crowd-4", 1, true), card("ko-10", 6), card("stages-3", 1, false, ["moon"]), card("stages-7", 6, false, ["moon", "snow", "desk", "gym", "ship", "islands"]), card("own-win-6", 1)] }),
  "dev-max": player({
    held: 15, maps: 3, xp: 1500, seq: 3,
    waiting: [{ id: "w1", from: "Battle on 7 different stages", draws: 2, maps: 1 }, { id: "w2", from: "Level 10", draws: 2, maps: 0 }, { id: "w3", from: "Play 5 battles", draws: 2, maps: 0 }],
    cards: [card("play-2", 2, true), card("save-1", 1, true), card("play-5", 5, true), card("win-3", 1), card("stages-3", 3, true, ["moon", "snow", "desk"]), card("play-10-map", 7)],
  }),
  "dev-sam": player({ held: 2, maps: 0, xp: 90, cards: [card("play-2", 1), card("ko-4"), card("ko-10", 4), card("as-community-3"), card("own-win-6", 2), card("play-10-map", 4)] }),
}));
const map = (id, owner, name, status) => ({ id, owner, ownerName: owner.slice(4), name, description: "", status, stage: status === "queued" ? "waiting in line" : "", error: null, blocked: false, attempts: status === "done" ? 1 : 0, retries: 0, claimedAt: 0, createdAt: Date.now() - 3_600_000, updatedAt: Date.now(), moderation: null, version: status === "done" ? "abcd1234" : null });
const MAPS = [map("fmap-00000000b1", "dev-ben", "SKY ISLAND", "done"), map("fmap-00000000b2", "dev-ben", "LAVA DESK", "queued"), map("fmap-00000000c1", "dev-sam", "TREEHOUSE", "done")];
fs.writeFileSync(path.join(data, "map-jobs.json"), JSON.stringify(MAPS));

let browser;
try {
  const startServer = async () => {
    seed();
    const child = run("npx", ["tsx", "server/index.ts"], { PORT: String(SERVER_PORT), SKETCHBATTLE_DATA: data, DEV_LOGIN: "1", GENERATOR_TOKEN: "shots" });
    await up(`${server}/api/health`, "server");
    return child;
  };
  let serverChild = await startServer();
  run("npx", ["vite", "--config", "client/vite.config.ts", "--port", String(VITE_PORT), "--strictPort"], { SKETCHBATTLE_SERVER: server });
  await up(base, "vite");
  browser = await chromium.launch();

  // the maps' drawings: an ink scribble each, drawn in the browser
  const scribbler = await browser.newPage();
  for (const [i, m] of MAPS.entries()) {
    const png = await scribbler.evaluate((seed) => {
      const c = document.createElement("canvas"); c.width = 800; c.height = 500;
      const g = c.getContext("2d");
      g.fillStyle = "#fff"; g.fillRect(0, 0, 800, 500);
      g.lineWidth = 9; g.lineCap = "round"; g.strokeStyle = ["#329854", "#2a2722", "#c4572e"][seed % 3];
      g.beginPath(); g.moveTo(80, 380); g.bezierCurveTo(250, 330 - seed * 30, 520, 420, 720, 360); g.stroke();
      g.strokeStyle = "#2a2722"; g.lineWidth = 7;
      g.strokeRect(200 + seed * 60, 220, 160, 22); g.strokeRect(470 - seed * 40, 160 + seed * 20, 140, 22);
      return c.toDataURL("image/png").split(",")[1];
    }, i);
    fs.mkdirSync(path.join(data, "map-drawings", m.id), { recursive: true });
    fs.writeFileSync(path.join(data, "map-drawings", m.id, "drawing.png"), Buffer.from(png, "base64"));
  }
  await scribbler.close();

  const errors = [];
  for (const [view, opts] of Object.entries(VIEWS)) {
    if (view !== "desktop") {
      process.kill(-serverChild.pid, "SIGTERM");
      while (await fetch(`${server}/api/health`).then(() => true, () => false)) await sleep(100);
      serverChild = await startServer();
    }
    const dir = path.join(out, view);
    fs.mkdirSync(dir, { recursive: true });
    /** A browser signed in as `name`; a dev server makes maps without map generations, so the board says otherwise here, as for anyone. */
    const as = async (name) => {
      const ctx = await browser.newContext(opts);
      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(`${view} ${name}: ${e.stack ?? e}`));
      page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|WebSocket|HTTP 429/.test(m.text())) errors.push(`${view} ${name}: ${m.text()}`); });
      await page.route("**/api/bounties**", async (route) => {
        const r = await route.fetch();
        if (r.status() !== 200) return route.fulfill({ response: r });
        const body = await r.json();
        for (const b of [body, body.board]) if (b && "mapsUnlimited" in b) b.mapsUnlimited = false;
        await route.fulfill({ response: r, json: body });
      });
      await page.addInitScript(() => {
        localStorage.setItem("sketchbattle.settings", JSON.stringify({ volume: 0, music: 0 }));
        localStorage.setItem("sketchbattle.mobileNote", "1");
        const get = Storage.prototype.getItem;
        Storage.prototype.getItem = function (key) {
          if (key !== "sketchbattle.tour") return get.call(this, key);
          const id = JSON.parse(get.call(this, "sketchbattle.account") ?? "null")?.player?.id;
          return JSON.stringify(id ? { [id]: "done" } : {});
        };
      });
      await page.goto(`${base}?dev=${name}`);
      await page.waitForFunction(() => window.sketchbattle?.screen?.constructor.name === "TitleScreen" && window.sketchbattle.screen.items.length, null, { timeout: 30000 });
      if (view === "desktop") await page.mouse.move(2, 2);
      const shot = async (file, ms = 1200) => { await sleep(ms); await page.screenshot({ path: path.join(dir, `${file}.png`) }); console.log(`shot ${view}/${file}`); };
      const go = (make, arg) => page.evaluate(make, arg);
      const open = (screen) => go(async (screen) => {
        const ui = await import("/src/screens/ui.ts"), flow = await import("/src/screens/flow.ts");
        const nav = flow.menus();
        if (screen === "bounties") { const b = await import("/src/screens/bounties.ts"); ui.goTo(new b.BountiesScreen(() => nav.title())); }
        else ui.goTo(nav[screen]());
      }, screen);
      return { page, shot, go, open, close: () => ctx.close() };
    };

    const newbie = await as("Newbie");
    await newbie.shot("1-title-new-player", 1800);
    await newbie.open("bounties");
    await newbie.shot("2-bounties-first-day");
    await newbie.open("maps");
    await newbie.shot("7-maps-none-yet");
    await newbie.close();

    const ben = await as("Ben");
    await ben.shot("3-title-some", 1800);
    await ben.open("bounties");
    await ben.shot("4-bounties-mid-day");
    await ben.open("maps");
    await ben.shot("8-maps-with-balance", 1800);
    // one battle, played for real up to its end, which is forced: on a seventh stage
    await ben.go(async () => {
      const ui = await import("/src/screens/ui.ts"), lm = await import("/src/screens/localmatch.ts"), fighters = await import("/src/fighters.ts"), flow = await import("/src/screens/flow.ts");
      const [you, cpu] = fighters.houseChoices();
      ui.goTo(lm.localMatch([{ fighter: you, source: { device: "kb1", cpu: 0 } }, { fighter: cpu, source: { device: null, cpu: 3 } }], { stage: "proving", stocks: 3, time: 0, map: null }, () => flow.menus().title()));
    });
    await ben.page.waitForFunction(() => window.sketchbattle.screen.constructor.name === "VersusScreen", null, { timeout: 20000 });
    await sleep(4000);
    await ben.go(() => {
      const st = window.sketchbattle.screen.match.state;
      st.frame = Math.max(st.frame, 3600);
      st.fighters[0].kos = 3; st.fighters[1].stocks = 0; st.fighters[0].dealt = 412;
      st.winner = 0; st.ended = true;
    });
    await ben.shot("6-result-payout", 3500);
    await ben.go(async () => {
      const tf = await import("/src/screens/textfield.ts"), ui = await import("/src/screens/ui.ts"), flow = await import("/src/screens/flow.ts");
      ui.goTo(flow.menus().mapDraw());
      while (window.sketchbattle.screen.constructor.name !== "MapDrawScreen") await new Promise((r) => setTimeout(r, 50));
      const s = window.sketchbattle.screen;
      s.step = "name";
      s.name = new tf.TextField({ maxLength: 24, upper: true, value: "CLOUD FORT" });
      s.description = new tf.TextField({ maxLength: 2000, multiline: true, quiet: true, value: "a fort on a cloud; the drawbridge goes up and down" });
    });
    await ben.shot("10-map-pad-send");
    await ben.close();

    const max = await as("Max");
    await max.shot("3-title-waiting", 1800);
    await max.open("bounties");
    await max.shot("5-bounties-full-waiting");
    await max.close();

    const sam = await as("Sam");
    await sam.open("maps");
    await sam.shot("9-maps-out-of-generations", 1800);
    await sam.close();
  }
  if (errors.length) console.error(`page errors:\n${errors.join("\n")}`);
} finally {
  await browser?.close();
  for (const { child } of children) try { process.kill(-child.pid, "SIGTERM"); } catch { /* gone */ }
  fs.rmSync(data, { recursive: true, force: true });
}
