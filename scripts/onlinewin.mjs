// An online match to its end in two real browsers: the winner's celebration plays on both, the match states agree, a
// press skips it on one, and the host's REMATCH from the result screen takes both back to the room.
// Expects a server with DEV_LOGIN=1. Usage: node scripts/onlinewin.mjs [base] [shots dir]
import { chromium } from "playwright";
import { openOnline as signInOnline } from "./menu-nav.mjs";

const base = process.argv[2] ?? "http://localhost:5175/";
const shots = process.argv[3] ?? null;
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--autoplay-policy=no-user-gesture-required"] });
const errors = [];
const open = async (name) => {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  // one stock, so a walk off the stage ends it
  await page.addInitScript(() => localStorage.setItem("sketchbattle.settings", JSON.stringify({ stocks: 1 })));
  page.on("pageerror", (e) => errors.push(`${name}: ${e}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`${name} console: ${m.text()}`); });
  return page;
};
const press = async (p, k) => { await p.keyboard.press(k); await p.waitForTimeout(90); };
const screenName = (p) => p.evaluate(() => window.sketchbattle.screen.constructor.name);
try {
  const host = await open("host"), guest = await open("guest");
  await signInOnline(host, base, "Host");
  await press(host, "ArrowDown"); await press(host, "Space");
  await host.waitForFunction(() => window.sketchbattle.screen.phase === "create"); await press(host, "Space");
  await host.waitForFunction(() => window.sketchbattle.screen.roomCode !== null);
  const code = await host.evaluate(() => window.sketchbattle.screen.roomCode);
  await signInOnline(guest, base, "Guest");
  await press(guest, "ArrowDown"); await press(guest, "ArrowDown"); await press(guest, "Space");
  await guest.keyboard.type(code, { delay: 30 }); await press(guest, "Enter");
  for (const p of [host, guest]) await p.waitForFunction(() => window.sketchbattle.screen.lobbyDebug?.()?.members.length === 2);
  await press(host, "Space"); await press(guest, "Space");
  for (const p of [host, guest]) await p.waitForFunction(() => window.sketchbattle.screen.canFight?.());
  await guest.waitForTimeout(400); await press(guest, "Enter");
  await host.waitForFunction(() => !!window.sketchbattle.screen.picker);
  await host.evaluate(() => { const p = window.sketchbattle.screen.picker; p.show({ ...p.setup, stage: "default", map: null, stocks: 1 }); });
  await press(host, "Enter");
  for (const p of [host, guest]) await p.waitForFunction(() => typeof window.sketchbattle.screen.netDebug === "function", null, { timeout: 30000 });
  for (const p of [host, guest]) await p.waitForFunction(() => window.sketchbattle.screen.countdown <= 0, null, { timeout: 30000 });
  // the host walks off the stage
  await host.keyboard.down("KeyA");
  for (const p of [host, guest]) await p.waitForFunction(() => window.sketchbattle.screen.match.state.ended, null, { timeout: 40000 });
  await host.keyboard.up("KeyA");
  const ends = await Promise.all([host, guest].map((p) => p.evaluate(() => { const st = window.sketchbattle.screen.match.state; return { frame: st.frame, winner: st.winner }; })));
  if (ends[0].winner !== 1 || ends[1].winner !== 1) throw new Error(`the guest should have won: ${JSON.stringify(ends)}`);
  const frame = Math.min(ends[0].frame, ends[1].frame);
  const hashes = await Promise.all([host, guest].map((p) => p.evaluate((f) => window.sketchbattle.screen.netDebug(f).hash, frame)));
  if (hashes[0] !== hashes[1]) throw new Error(`the match states differ at its end: ${hashes}`);
  for (const p of [host, guest]) await p.waitForFunction(() => window.sketchbattle.screen.celebration?.t > 1.5, null, { timeout: 8000 });
  if (shots) { await host.screenshot({ path: `${shots}/online-host.png` }); await guest.screenshot({ path: `${shots}/online-guest.png` }); }
  // still agreeing once both are celebrating: the celebration touches none of the sim. The pages are read a moment apart, so on the last frame both have
  const at = Math.min(...(await Promise.all([host, guest].map((p) => p.evaluate(() => window.sketchbattle.screen.netDebug().frame)))));
  const now = await Promise.all([host, guest].map((p) => p.evaluate((f) => window.sketchbattle.screen.netDebug(f).hash, at)));
  if (now[0] === null || now[0] !== now[1]) throw new Error(`the match states differ while celebrating, at frame ${at}: ${now}`);
  // the guest skips; the host watches it through, then rematches
  await press(guest, "KeyK");
  await guest.waitForFunction(() => window.sketchbattle.screen.celebration === null && window.sketchbattle.screen.celebrated);
  if (!(await host.evaluate(() => !!window.sketchbattle.screen.celebration))) throw new Error("the guest's skip ended the host's celebration");
  await host.waitForFunction(() => window.sketchbattle.screen.celebration === null && window.sketchbattle.screen.celebrated, null, { timeout: 10000 });
  await host.waitForTimeout(600);
  if (shots) await host.screenshot({ path: `${shots}/online-result.png` });
  await press(host, "Enter");
  for (const p of [host, guest]) await p.waitForFunction(() => window.sketchbattle.screen.constructor.name === "OnlineScreen", null, { timeout: 10000 });
  if (errors.length) throw new Error(errors.join("\n"));
  console.log(`PASS onlinewin: room ${code}, ended at frame ${frame} (hash ${hashes[0]}; while celebrating, at frame ${at}, hash ${now[0]}), both back in the room: ${await screenName(host)} / ${await screenName(guest)}`);
} catch (e) {
  console.error("FAIL onlinewin");
  console.error(e instanceof Error ? e.stack : e);
  if (errors.length) console.error(errors.join("\n"));
  process.exitCode = 1;
} finally {
  await browser.close();
}
