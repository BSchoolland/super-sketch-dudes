import { chromium } from "playwright";
import { openOnline as signInOnline } from "./menu-nav.mjs";

const base = process.argv[2] ?? "http://localhost:5175/";
const server = process.argv[3] ?? base;
// --stage <id>: the host picks this stage (a drawn map included) instead of the first card
const stage = process.argv.includes("--stage") ? process.argv[process.argv.indexOf("--stage") + 1] : null;
const health = new URL("api/health", server.endsWith("/") ? server : `${server}/`);

function fail(message) {
  throw new Error(message);
}

let browser;
try {
  const response = await fetch(health);
  if (!response.ok) fail(`server health returned ${response.status} at ${health}`);

  browser = await chromium.launch();
  const pageA = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  const pageB = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  const errors = [];
  for (const [name, page] of [["host", pageA], ["guest", pageB]]) {
    page.on("pageerror", (error) => errors.push(`${name} page error: ${error}`));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(`${name} console error: ${message.text()}`);
    });
  }

  async function press(page, key) {
    await page.keyboard.press(key);
    await page.waitForTimeout(80);
  }

  await signInOnline(pageA, base, "Host");
  await press(pageA, "ArrowDown");
  await press(pageA, "Space");
  // CREATE ROOM asks PUBLIC or PRIVATE first
  await pageA.waitForFunction(() => window.sketchbattle.screen.phase === "create");
  await press(pageA, "Space");
  await pageA.waitForFunction(() => window.sketchbattle.screen.roomCode !== null);
  const code = await pageA.evaluate(() => window.sketchbattle.screen.roomCode);
  if (!/^[A-Z2-9]{4}$/.test(code)) fail(`invalid room code ${code}`);

  await signInOnline(pageB, base, "Guest");
  await press(pageB, "ArrowDown");
  await press(pageB, "ArrowDown");
  await press(pageB, "Space");
  await pageB.keyboard.type(code, { delay: 30 });
  await press(pageB, "Enter");

  await Promise.all([
    pageA.waitForFunction(() => window.sketchbattle.screen.lobbyDebug?.()?.members.length === 2),
    pageB.waitForFunction(() => window.sketchbattle.screen.lobbyDebug?.()?.members.length === 2),
  ]);
  // Space on the roster puts each player's token on the highlighted box (RANDOM: some fighter)
  await press(pageA, "Space");
  await press(pageB, "Space");
  await Promise.all([
    pageA.waitForFunction(() => window.sketchbattle.screen.canFight?.()),
    pageB.waitForFunction(() => window.sketchbattle.screen.canFight?.()),
  ]);
  // FIGHT!, from the guest: the host's stage screen opens; the host's Enter there starts the match
  await pageB.waitForTimeout(400);
  await press(pageB, "Enter");
  await pageA.waitForFunction(() => !!window.sketchbattle.screen.picker);
  if (stage) {
    await pageA.waitForFunction((id) => window.sketchbattle.screen.picker.choices.some((c) => c.stage.id === id), stage, { timeout: 20_000 });
    await pageA.evaluate((id) => { const p = window.sketchbattle.screen.picker; p.show({ ...p.setup, stage: id, map: null }); }, stage);
  }
  await press(pageA, "Enter");

  await Promise.all([
    pageA.waitForFunction(() => typeof window.sketchbattle.screen.netDebug === "function"),
    pageB.waitForFunction(() => typeof window.sketchbattle.screen.netDebug === "function"),
  ]);
  await pageA.waitForTimeout(20_000);
  if (stage) await pageB.screenshot({ path: `/tmp/onlinecheck-${stage}.png` });

  const currentA = await pageA.evaluate(() => window.sketchbattle.screen.netDebug());
  const currentB = await pageB.evaluate(() => window.sketchbattle.screen.netDebug());
  const frame = Math.min(currentA.frame, currentB.frame);
  const stateA = await pageA.evaluate((target) => window.sketchbattle.screen.netDebug(target), frame);
  const stateB = await pageB.evaluate((target) => window.sketchbattle.screen.netDebug(target), frame);
  if (stateA.hash === null || stateB.hash === null) fail(`frame ${frame} fell outside a rollback history`);
  if (stateA.hash !== stateB.hash) fail(`hash mismatch at frame ${frame}: ${stateA.hash} !== ${stateB.hash}`);
  if (errors.length) fail(errors.join("\n"));

  console.log("PASS onlinecheck");
  console.log(`room ${code}`);
  console.log(`frame ${frame}${stage ? ` on ${stage}` : ""}`);
  console.log(`hash ${stateA.hash}`);
} catch (error) {
  console.error("FAIL onlinecheck");
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
