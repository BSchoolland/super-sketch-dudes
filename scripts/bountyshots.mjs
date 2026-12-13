// Bounties and levels as a player meets them, in a real browser: a server on a fresh data dir and Vite. Screenshots
// the title, the BOUNTIES board (fresh, then part done), a battle's result with what it paid, and the creator's count.
// Usage: node scripts/bountyshots.mjs [outdir=/tmp/ssd-bounty-shots]
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SERVER_PORT = 3160, VITE_PORT = 5360;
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
}
async function up(url, what) {
  for (let i = 0; i < 150; i++) {
    try { if ((await fetch(url)).ok) return; } catch { /* not listening yet */ }
    await sleep(200);
  }
  throw new Error(`${what} never came up at ${url}\n${children.map((c) => c.log()).join("\n").slice(-3000)}`);
}

fs.writeFileSync(path.join(data, "forge-budget.json"), JSON.stringify({ perWeek: 250, weekStartsAt: new Date(Date.now() - 3_600_000).toISOString(), paused: null, waitingPerPlayer: 1, guest: { perIpPerDay: 3 } }));
// Ben has played today already: 12 drawings, level 4, a fixed deal partly done; the next battles fill the pile and a reward waits
const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(Date.now());
const card = (id, progress = 0) => ({ id, progress, done: false });
fs.writeFileSync(path.join(data, "bounties.json"), JSON.stringify({ "dev-ben": {
  day, held: 12, waiting: [], xp: 240, matches: [], seq: 0,
  cards: [card("play-2", 1), card("ko-3", 1), card("win-cpu-3", 1), card("play-5", 2), card("win-8", 2), card("win-online-3")],
} }));

let browser;
try {
  run("npx", ["tsx", "server/index.ts"], { PORT: String(SERVER_PORT), SKETCHBATTLE_DATA: data, DEV_LOGIN: "1", FORGE_TOKEN: "shots" });
  await up(`${server}/api/health`, "server");
  run("npx", ["vite", "--config", "client/vite.config.ts", "--port", String(VITE_PORT), "--strictPort"], { SKETCHBATTLE_SERVER: server });
  await up(base, "vite");
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? String(e)));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|WebSocket/.test(m.text())) errors.push(m.text()); });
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
  const shot = async (name, ms = 900) => { await sleep(ms); await page.screenshot({ path: path.join(out, `${name}.png`) }); console.log(`shot ${name}`); };
  const go = (make) => page.evaluate(make);

  await page.goto(`${base}?dev=Ben`);
  await page.waitForFunction(() => window.sketchbattle?.screen?.constructor.name === "TitleScreen" && window.sketchbattle.screen.items.length, null, { timeout: 30000 });
  await page.mouse.move(2, 2);
  await page.evaluate(() => { const s = window.sketchbattle.screen; s.sel = s.items.findIndex((it) => it.id === "bounties"); });
  await shot("1-title", 1500);

  const openBounties = () => go(async () => {
    const ui = await import("/src/screens/ui.ts"), b = await import("/src/screens/bounties.ts"), flow = await import("/src/screens/flow.ts");
    ui.goTo(new b.BountiesScreen(() => flow.menus().title()));
  });
  await openBounties();
  await shot("2-bounties-before", 1500);

  // a session's worth of battles against the CPU: some won, a few KOs each
  const report = (i, won) => page.evaluate(async ([i, won]) => {
    const { session } = JSON.parse(localStorage.getItem("sketchbattle.account"));
    const r = await fetch("api/bounties/match", { method: "POST", headers: { "content-type": "application/json", "x-session": session }, body: JSON.stringify({
      trace: `l-shots${i}`, kind: "local", slot: 0, winner: won ? 0 : 1, teams: false, frames: 3000,
      slots: [{ fighter: "rocket", cpu: false, team: null, kos: won ? 3 : 1 }, { fighter: "wizard", cpu: true, team: null, kos: won ? 1 : 3 }],
    }) });
    return r.json();
  }, [i, won]);
  for (let i = 0; i < 2; i++) await report(i, true);
  await openBounties();
  await shot("3-bounties-waiting", 1500);

  // one more battle, played for real up to its end, which is forced: the result screen shows what it paid
  await go(async () => {
    const ui = await import("/src/screens/ui.ts"), lm = await import("/src/screens/localmatch.ts"), fighters = await import("/src/fighters.ts"), flow = await import("/src/screens/flow.ts");
    const [you, cpu] = fighters.houseChoices();
    ui.goTo(lm.localMatch([{ fighter: you, source: { device: "kb1", cpu: 0 } }, { fighter: cpu, source: { device: null, cpu: 3 } }], { stage: "proving", stocks: 3, time: 0, map: null }, () => flow.menus().title()));
  });
  await page.waitForFunction(() => window.sketchbattle.screen.constructor.name === "VersusScreen", null, { timeout: 20000 });
  await sleep(5000);
  await go(() => {
    const st = window.sketchbattle.screen.match.state;
    st.frame = Math.max(st.frame, 3600);
    st.fighters[0].kos = 3; st.fighters[1].stocks = 0; st.fighters[0].dealt = 412;
    st.winner = 0; st.ended = true;
  });
  await shot("4-result-payout", 3500);

  await go(async () => {
    const ui = await import("/src/screens/ui.ts"), flow = await import("/src/screens/flow.ts");
    ui.goTo(flow.menus().title());
  });
  await page.waitForFunction(() => window.sketchbattle.screen.constructor.name === "TitleScreen");
  await page.evaluate(() => { const s = window.sketchbattle.screen; s.sel = s.items.findIndex((it) => it.id === "create"); });
  await shot("5-title-after", 1500);
  await openBounties();
  await shot("6-bounties-after", 1500);

  if (errors.length) console.error(`page errors:\n${errors.join("\n")}`);
  console.log(fs.readFileSync(path.join(data, "bounties.jsonl"), "utf8"));
} finally {
  await browser?.close();
  for (const { child } of children) try { process.kill(-child.pid, "SIGTERM"); } catch { /* gone */ }
}
