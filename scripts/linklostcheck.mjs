// The relay goes for good during a match against bots: MENU still leaves. VS BOTS comes back in a new room with the
// same fighter, and a room with a code says CONNECTION LOST. Then an old Google
// sign-in address: a signed-in player lands on the title, a guest is told it expired. Starts its own server and Vite.
//   node scripts/linklostcheck.mjs
// Ports: SERVER_PORT 4552, VITE_PORT 6652.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { viewToCss } from "./lib/view.mjs";

const SERVER_PORT = Number(process.env.SERVER_PORT ?? 4552), VITE_PORT = Number(process.env.VITE_PORT ?? 6652);
const base = `http://localhost:${VITE_PORT}/`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), "linklost-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const problems = [];
const check = (ok, what) => { if (!ok) problems.push(what); console.log(`  ${ok ? "ok" : "PROBLEM"}: ${what}`); };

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

const onTitle = (page) => page.waitForFunction(() => window.sketchbattle?.screen?.constructor.name === "TitleScreen", null, { timeout: 30000 });
const where = (page) => page.evaluate(() => { const s = window.sketchbattle.screen, r = s.context?.room; return { screen: s.constructor.name, phase: s.phase, error: s.error, code: r?.code, mine: r?.members[0]?.fighter }; });

/** `name` plays a bot to the end in an `entry` room, the relay goes mid-match, and they press MENU. */
async function leaveDead(browser, name, entry) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("sketchbattle.settings", JSON.stringify({ volume: 0, music: 0 })));
  await page.goto(`${base}?dev=${name}`);
  await onTitle(page);
  await page.evaluate(async (entry) => {
    const { OnlineScreen } = await import("/src/screens/online.ts"), ui = await import("/src/screens/ui.ts"), fighters = await import("/src/fighters.ts"), flow = await import("/src/screens/flow.ts");
    await fighters.refreshLibrary();
    ui.goTo(new OnlineScreen(() => flow.menus().title(), entry, null));
  }, entry);
  await page.waitForFunction(() => window.sketchbattle.screen.context?.room, null, { timeout: 15000 });
  if (entry !== "bots") await page.evaluate(() => window.sketchbattle.screen.addBot());
  await page.waitForFunction(() => window.sketchbattle.screen.context.room.bots?.length === 1, null, { timeout: 8000 });
  await page.evaluate(() => { const s = window.sketchbattle.screen, c = s.botChoices(); s.pick(c[0]); s.pickBot(0, c[1]); });
  await page.waitForFunction(() => { const r = window.sketchbattle.screen.context.room; return r.members[0].fighter && r.bots[0].fighter; }, null, { timeout: 8000 });
  const before = await where(page);
  await page.evaluate(() => { window.relay = window.sketchbattle.screen.context.transport; window.sketchbattle.screen.fight(); });
  await page.waitForFunction(() => !!window.sketchbattle.screen.picker, null, { timeout: 8000 });
  await sleep(500);
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.sketchbattle.screen.match && window.sketchbattle.screen.countdown <= 0, null, { timeout: 30000 });
  await page.evaluate(() => {
    const old = window.relay.ws;
    window.relay.fail();
    old.close(1000);
  });
  await page.waitForFunction(() => {
    const st = window.sketchbattle.screen.match.state, f = st.fighters[1];
    if (!st.ended) { f.stocks = 1; f.x = 99999; }
    return st.ended;
  }, null, { timeout: 15000, polling: 200 });
  await page.waitForFunction(() => { const s = window.sketchbattle.screen; return s.endButtons && !s.celebration && s.resultFor > 1; }, null, { timeout: 15000 });
  const r = await page.evaluate(() => window.sketchbattle.screen.endButtonRects().menu);
  await page.mouse.click(...viewToCss(page.viewportSize(), false, r.x + r.w / 2, r.y + r.h / 2));
  await sleep(2500);
  return { page, before, after: await where(page), errors };
}

let chrome;
try {
  run("npx", ["tsx", "server/index.ts"], { PORT: String(SERVER_PORT), SKETCHBATTLE_DATA: data, DEV_LOGIN: "1", GENERATOR_TOKEN: "" });
  run("npx", ["vite", "--config", "client/vite.config.ts", "--port", String(VITE_PORT), "--strictPort"], { SKETCHBATTLE_SERVER: `http://localhost:${SERVER_PORT}` });
  await Promise.all([up(`http://localhost:${SERVER_PORT}/api/health`, "server"), up(base, "vite")]);
  chrome = await chromium.launch();

  const bots = await leaveDead(chrome, "Bo", "bots");
  console.log(JSON.stringify([bots.before, bots.after, bots.errors]));
  check(!bots.errors.length, "VS BOTS: MENU throws nothing");
  check(bots.after.phase === "lobby" && bots.after.code !== bots.before.code && bots.after.mine === bots.before.mine, "VS BOTS: a new room, with the same fighter");

  const room = await leaveDead(chrome, "Ro", "private");
  console.log(JSON.stringify([room.after, room.errors]));
  check(!room.errors.length && room.after.phase === "error" && room.after.error === "CONNECTION LOST", "a room with a code: CONNECTION LOST");
  // LATER, on the card that offers the draw pad after a first battle
  const later = await room.page.evaluate(() => window.sketchbattle.tourCard.find((b) => b.id === "skip"));
  await room.page.mouse.click(...viewToCss(room.page.viewportSize(), false, later.x + later.w / 2, later.y + later.h / 2));
  await sleep(400);
  await room.page.keyboard.press("Escape");
  await sleep(1000);
  check((await where(room.page)).screen === "TitleScreen", `BACK from it: the title (${JSON.stringify(await where(room.page))})`);

  const signedIn = room.page;
  await signedIn.goto(`${base}auth?old#id_token=old`);
  await onTitle(signedIn).catch(() => {});
  check((await where(signedIn)).screen === "TitleScreen", `an old sign-in address, signed in: the title (${(await where(signedIn)).screen})`);

  const guest = await (await chrome.newContext()).newPage();
  await guest.goto(base);
  await onTitle(guest);
  await guest.goto(`${base}auth?old#id_token=old`);
  await guest.waitForFunction(() => window.sketchbattle?.screen, null, { timeout: 30000 });
  check((await where(guest)).screen === "SignInScreen", `an old sign-in address, as a guest: told to sign in again (${(await where(guest)).screen})`);

  if (problems.length) { console.log(`problems:\n  ${problems.join("\n  ")}`); process.exitCode = 1; }
  else console.log("PASS linklostcheck");
} finally {
  await chrome?.close();
  for (const child of children) { try { process.kill(-child.pid, "SIGTERM"); } catch { /* gone */ } }
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
}
