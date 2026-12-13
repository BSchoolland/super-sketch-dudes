// Players' maps in real pages: seeds two players' maps through the site's API (standing in for the worker with the
// shipped maps' files), then walks MAPS, a map's page, the pad, and a two-player room whose stage screen offers both
// players' maps. Needs a DEV_LOGIN=1 server started with GENERATOR_TOKEN (and its vite), on fresh server-data.
//   node scripts/mapscheck.mjs <base, e.g. http://localhost:5182/> <server, e.g. http://localhost:3102> <token> [outdir]
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { openOnline, signIn } from "./menu-nav.mjs";

const [base, server, token, out = "shots/maps"] = process.argv.slice(2);
if (!base || !server || !token) throw new Error("usage: node scripts/mapscheck.mjs <base> <server> <token> [outdir]");
fs.mkdirSync(out, { recursive: true });
const shipped = path.join(import.meta.dirname, "..", "client", "public", "maps");
const worker = { "x-generator-token": token };

async function call(method, p, body, headers = {}) {
  const res = await fetch(`${server}/api${p}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method} ${p}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.status === 204 ? null : res.json();
}
const sessionOf = async (name) => ({ "x-session": (await call("POST", "/auth/dev", { name })).session });
/** A shipped map's card picture as the drawing a player sent. */
const drawingOf = async (id) => `data:image/png;base64,${(await sharp(path.join(shipped, id, "art", "thumb.webp")).flatten({ background: "#ffffff" }).resize(1600, 1000, { fit: "contain", background: "#ffffff" }).png().toBuffer()).toString("base64")}`;
const filesOf = (id) => {
  const files = {};
  const walk = (dir, rel) => { for (const f of fs.readdirSync(dir)) { const p = path.join(dir, f); if (fs.statSync(p).isDirectory()) walk(p, `${rel}${f}/`); else files[`${rel}${f}`] = fs.readFileSync(p).toString("base64"); } };
  walk(path.join(shipped, id), "");
  return files;
};
const strokes = { version: 1, size: [1600, 1000], layers: { drawing: [], markup: [] }, texts: [] };

/** One map sent by `who`, then as far as `end` goes: "made", "held" (one judge flags it), "blocked", "failed" or "queued". */
async function seed(who, name, from, end = "made", description = "") {
  const drawing = await drawingOf(from);
  const { id } = await call("POST", "/maps", { name, description, drawing, markup: drawing, strokes }, who);
  if (end === "queued") return id;
  const job = await call("GET", "/worker/map-jobs/next", undefined, worker);
  if (job?.id !== id) throw new Error(`claimed ${job?.id}, expected ${id}`);
  if (end === "failed") { await call("POST", `/worker/map-jobs/${id}/fail`, { error: "agent stopped" }, worker); return id; }
  const pass = { verdict: "pass", reason: "fine" }, flag = { verdict: "inappropriate", reason: "seeded flag" };
  await call("POST", `/worker/map-jobs/${id}/moderation`, { harsh: end === "pass" || end === "made" ? pass : flag, lenient: end === "blocked" ? flag : pass }, worker);
  if (end !== "blocked") await call("POST", `/worker/map-jobs/${id}/complete`, { name, files: filesOf(from), report: {} }, worker);
  return id;
}

const ann = await sessionOf("Ann"), bob = await sessionOf("Bob");
if ((await call("GET", "/maps", undefined, ann)).maps.length) throw new Error("Ann already has maps: start the server on fresh server-data");
await seed(ann, "HIGHWAY", "overpass", "made", "Two roads, one over the other. Cars and trucks come through and run you over; wreck one and it explodes.");
await seed(ann, "CITY ROOFS", "skyline");
await seed(ann, "FLOATY ISLAND", "island");
await seed(ann, "SECRET BASE", "default", "held");
await seed(ann, "OOPS", "island", "failed");
await seed(ann, "NOPE", "default", "blocked");
await seed(bob, "BOB'S BACKYARD", "default");
await seed(bob, "TALL TOWERS", "skyline");
await seed(ann, "VOLCANO", "island", "queued");

const browser = await chromium.launch();
const errors = [];
const watch = (page, who) => {
  page.on("pageerror", (e) => errors.push(`${who}: ${e}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`${who}: ${m.text()}`); });
};
const VIEWS = { desktop: { width: 1920, height: 1080 }, landscape: { width: 844, height: 390 }, upright: { width: 390, height: 844 } };
const phone = (v) => (v === "desktop" ? {} : { isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
/** A browser context with the phone note (mobilenote.ts) already read, so it covers nothing. */
async function context(view, viewport) {
  const ctx = await browser.newContext({ viewport, ...phone(view) });
  await ctx.addInitScript(() => localStorage.setItem("sketchbattle.mobileNote", "1"));
  return ctx;
}

for (const [view, viewport] of Object.entries(VIEWS)) {
  const ctx = await context(view, viewport);
  const page = await ctx.newPage();
  watch(page, view);
  const shot = async (name, ms = 600) => { await page.waitForTimeout(ms); await page.screenshot({ path: `${out}/${view}-${name}.png` }); };
  await signIn(page, base, "Ann");
  await shot("title", 1200);
  await page.evaluate(() => { const s = window.sketchbattle.screen; s.sel = s.items.findIndex((i) => i.id === "maps"); });
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.sketchbattle.screen.constructor.name === "MapsScreen");
  await shot("maps", 1800);
  const open = async (name) => {
    await page.evaluate((n) => { const s = window.sketchbattle.screen; s.selectedId = s.maps.find((m) => m.name === n).id; }, name);
    await shot(`map-${name.toLowerCase().replace(/\W+/g, "-")}`, 1200);
    await page.evaluate(() => { window.sketchbattle.screen.selectedId = null; });
  };
  for (const name of ["HIGHWAY", "OOPS", "NOPE", "VOLCANO"]) await open(name);
  await page.evaluate(() => { window.sketchbattle.screen.next = window.sketchbattle.screen.nav.mapDraw(); });
  await page.waitForFunction(() => window.sketchbattle.screen.constructor.name === "MapDrawScreen");
  await shot("pad", 1000);
  if (view !== "upright") {
    // draw a floor and a ledge, name it, send it: it's in MAPS, waiting in line
    // a point of the 1920x1080 view on the page: the view sits letterboxed in the canvas
    const at = (X, Y) => page.evaluate(([x, y]) => {
      const r = document.querySelector("canvas").getBoundingClientRect(), k = Math.min(r.width / 1920, r.height / 1080);
      return [r.left + (r.width - 1920 * k) / 2 + x * k, r.top + (r.height - 1080 * k) / 2 + y * k];
    }, [X, Y]);
    const drag = async (pts) => {
      await page.mouse.move(...(await at(...pts[0]))); await page.mouse.down();
      for (const p of pts.slice(1)) await page.mouse.move(...(await at(...p)), { steps: 8 });
      await page.mouse.up();
    };
    await drag([[200, 800], [700, 790], [1300, 805]]);
    await drag([[500, 520], [900, 515]]);
    await page.mouse.click(...(await at(1700, 880)));
    await page.waitForFunction(() => window.sketchbattle.screen.step === "name");
    await page.keyboard.type("ROOFTOP RUN", { delay: 20 });
    await shot("pad-name", 600);
    await page.mouse.click(...(await at(1180, 905)));
    await page.waitForFunction(() => window.sketchbattle.screen.constructor.name === "MapsScreen");
    await shot("maps-after-send", 1500);
  }
  await ctx.close();
}

// two players in one room: the stage screen offers both players' maps, each with its maker's name
for (const [view, viewport] of Object.entries({ desktop: VIEWS.desktop, landscape: VIEWS.landscape })) {
  const ca = await context(view, viewport), cb = await context(view, viewport);
  const [a, b] = [await ca.newPage(), await cb.newPage()];
  watch(a, `${view} host`); watch(b, `${view} guest`);
  await openOnline(a, base, "Ann"); await openOnline(b, base, "Bob");
  const press = async (p, k) => { await p.keyboard.press(k); await p.waitForTimeout(150); };
  const choose = (p, id) => p.evaluate((i) => { const s = window.sketchbattle.screen; s.sel = s.items.findIndex((x) => x.id === i); }, id);
  await choose(a, "create"); await press(a, "Space");
  await a.waitForFunction(() => window.sketchbattle.screen.phase === "create"); await press(a, "Space");
  await a.waitForFunction(() => window.sketchbattle.screen.roomCode !== null);
  const code = await a.evaluate(() => window.sketchbattle.screen.roomCode);
  await choose(b, "join"); await press(b, "Space");
  await b.waitForFunction(() => window.sketchbattle.screen.phase === "join");
  await b.keyboard.type(code, { delay: 40 }); await press(b, "Enter");
  await a.waitForFunction(() => window.sketchbattle.screen.context.room?.members.length === 2);
  await press(a, "Space"); await press(b, "Space");
  await a.waitForFunction(() => window.sketchbattle.screen.context.room?.members.every((m) => m.fighter));
  await a.evaluate(() => window.sketchbattle.screen.fight());
  await b.waitForFunction(() => !!window.sketchbattle.screen.picker);
  // the host walks to Bob's first map
  await a.waitForFunction(() => window.sketchbattle.screen.context.room?.maps?.length === 5);
  for (let i = 0; i < 40 && !(await a.evaluate(() => window.sketchbattle.screen.picker.setup.stage === window.sketchbattle.screen.context.room.maps[3].id)); i++) await press(a, "ArrowRight");
  await a.waitForTimeout(1500);
  await a.screenshot({ path: `${out}/${view}-room-stage-host.png` });
  await b.screenshot({ path: `${out}/${view}-room-stage-guest.png` });
  // Bob leaves: his maps go from the offer, and Ann alone has her held one too
  await press(b, "Escape");
  await a.waitForFunction(() => window.sketchbattle.screen.context.room?.maps?.map((m) => m.name).join() === "SECRET BASE,FLOATY ISLAND,CITY ROOFS,HIGHWAY");
  await ca.close(); await cb.close();
}

// VS BOTS: a room of one, so Ann's own maps, the held one too, and the match on one of them
{
  const ctx = await context("desktop", VIEWS.desktop);
  const page = await ctx.newPage();
  watch(page, "bots");
  await openOnline(page, base, "Ann");
  await page.evaluate(() => { const s = window.sketchbattle.screen; s.sel = s.items.findIndex((i) => i.id === "bots"); });
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.sketchbattle.screen.context?.room?.bots?.length === 1, null, { timeout: 15000 });
  await page.waitForFunction(() => window.sketchbattle.screen.context.room.maps?.length === 4);
  await page.keyboard.press("Space");
  await page.waitForFunction(() => window.sketchbattle.screen.context.room.members[0].fighter, null, { timeout: 15000 });
  await page.evaluate(() => { const s = window.sketchbattle.screen; s.pickBot(0, s.botChoices()[1]); });
  await page.waitForFunction(() => window.sketchbattle.screen.context.room.bots[0].fighter);
  await page.evaluate(() => window.sketchbattle.screen.fight());
  await page.waitForFunction(() => !!window.sketchbattle.screen.picker);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${out}/desktop-bots-stage.png` });
  // FIGHT on one of them: it loads on the way in
  await page.evaluate(() => { const s = window.sketchbattle.screen; s.picker.picked = s.context.room.maps.find((m) => m.name === "HIGHWAY").id; });
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => !!window.sketchbattle.screen.match || window.sketchbattle.screen.constructor.name === "VersusScreen", null, { timeout: 20000 });
  await page.waitForTimeout(4000);
  await page.screenshot({ path: `${out}/desktop-bots-match-on-highway.png` });
  await ctx.close();
}

await browser.close();
if (errors.length) { console.error("page errors:\n" + errors.join("\n")); process.exitCode = 1; }
else console.log(`maps check: shots in ${out}`);
