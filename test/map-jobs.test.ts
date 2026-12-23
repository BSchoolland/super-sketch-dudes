import { afterAll, describe, expect, it } from "vitest";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { attachAuth } from "../server/auth";
import { initLibrary, upsertCharacter } from "../server/library";
import type { LibraryEntry, MakerPage } from "../shared/account";
import { attachMapJobs, MAP_CLAIM_COST, NO_MAPS } from "../server/map-jobs";
import { attachMaker } from "../server/maker";
import { attachMapCommunity, roomMaps } from "../server/map-community";
import { boardOf, dayOf, loadBounties } from "../server/bounties";
import { DEFAULT_BUDGET, loadBudget, restingOf } from "../server/budget";
import { attachModeration } from "../server/moderation";
import { MAP_PAD, parseMapStrokes } from "../shared/map-strokes";
import { isMadeMapBundlePath } from "../shared/gen/map-load";

/** The map generator's server side: the player's endpoints, each map paid for with a map generation; the worker's behind the generator token. */
const TOKEN = "test-generator-token";
const servers: Server[] = [];
const dirs: string[] = [];
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const strokes = {
  version: 1, size: [MAP_PAD.w, MAP_PAD.h],
  layers: { drawing: [{ kind: "pen", color: "#329854", width: 12, points: [100, 600, 900, 610, 1500, 590] }], markup: [{ kind: "pen", color: "#e4483f", width: 6, points: [800, 300, 820, 200] }] },
  texts: [{ x: 830, y: 190, text: "this flies past", size: 40, color: "#e4483f" }],
};
const files = (extra: Record<string, string> = {}) => ({
  "bundle.json": Buffer.from(JSON.stringify({ format: 1, id: "x", name: "X", stage: "stage.js", draw: "draw.js", art: ["art/a.json"] })).toString("base64"),
  "stage.js": Buffer.from("export default function make(api) { return {}; }").toString("base64"),
  "draw.js": Buffer.from("export default function make(kit) { return { stage() {} }; }").toString("base64"),
  "art/a.json": Buffer.from("{}").toString("base64"),
  ...extra,
});

/**
 * `maps`: map generations each player holds; `staff`: staff.json; `devLogin`: a dev server, where anyone makes maps;
 * `resting`: whether the character generator rests (no map is claimed then).
 */
async function site(opts: { maps?: Record<string, number>; staff?: string[]; devLogin?: boolean; resting?: { now: boolean } } = {}) {
  const app = express();
  const api = express.Router();
  api.use(express.json({ limit: "80mb" }));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "map-jobs-"));
  dirs.push(dataDir);
  const day = dayOf(Date.now()).key;
  fs.writeFileSync(path.join(dataDir, "bounties.json"), JSON.stringify(Object.fromEntries(Object.entries(opts.maps ?? {}).map(([id, maps]) => [id, { day, cards: [], held: 0, maps, waiting: [], xp: 0, matches: [], seq: 0 }]))));
  fs.writeFileSync(path.join(dataDir, "staff.json"), JSON.stringify(opts.staff ?? []));
  loadBudget(dataDir);
  loadBounties(dataDir, { devLogin: !!opts.devLogin });
  initLibrary(dataDir);
  attachModeration(dataDir);
  attachAuth(api, { dataDir, devLogin: true, botKey: null, discord: { api: "http://discord.invalid", clientSecret: null }, crazygames: { jwks: "http://crazygames.invalid", gameId: null } });
  const genDir = attachMapJobs(api, { token: TOKEN, dataDir, genBase: "/map-gen", resting: () => opts.resting?.now ?? false });
  attachMapCommunity(api, { dataDir });
  attachMaker(api);
  app.use("/api", api);
  app.use("/map-gen", express.static(genDir));
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}${p.startsWith("/map-gen") ? "" : "/api"}${p}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const signIn = async (name: string) => {
    const { session } = await (await call("POST", "/auth/dev", { name })).json();
    return { "x-session": session as string };
  };
  const worker = { "x-generator-token": TOKEN };
  /** A map sent, judged `verdicts` (both pass by default) and, unless blocked, made: its id. */
  const ready = async (who: Record<string, string>, name: string, verdicts: [string, string] = ["pass", "pass"]) => {
    const { id } = await (await call("POST", "/maps", { name, drawing: PNG, markup: PNG, strokes }, who)).json();
    expect((await (await call("GET", "/worker/map-jobs/next", undefined, worker)).json()).id).toBe(id);
    const [harsh, lenient] = verdicts.map((verdict) => ({ verdict, reason: "r" }));
    const d = await (await call("POST", `/worker/map-jobs/${id}/moderation`, { harsh, lenient }, worker)).json();
    if (!d.blocked) expect((await call("POST", `/worker/map-jobs/${id}/complete`, { name, files: files(), report: {} }, worker)).status).toBe(204);
    return id as string;
  };
  return { call, signIn, worker, dataDir, ready };
}

afterAll(() => {
  for (const s of servers) s.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

describe("map strokes", () => {
  it("keeps both layers and the notes' text, and says what's wrong with a bad one", () => {
    const ok = parseMapStrokes(strokes);
    expect(typeof ok).toBe("object");
    expect(parseMapStrokes({ ...strokes, texts: [{ x: 1, y: 2, text: "x", size: 10, color: "red" }] })).toMatch(/color must be #rrggbb/);
    expect(parseMapStrokes({ ...strokes, layers: { drawing: [{ kind: "pen", color: "#000000", width: 3, points: [1] }], markup: [] } })).toMatch(/^drawing: mark 0/);
  });
});

describe("map generator", () => {
  it("the generator token's holder can put a map back on a maker's account from its files", async () => {
    const s = await site();
    const body = { owner: "dev-ben", ownerName: "Ben", name: "default", description: "keep it boring", drawing: PNG, markup: PNG, strokes };
    const ben = await s.signIn("Ben");
    expect((await s.call("POST", "/worker/map-jobs/import", body, ben)).status).toBe(401);
    const { id } = await (await s.call("POST", "/worker/map-jobs/import", body, s.worker)).json();
    const mine = (await (await s.call("GET", "/maps", undefined, ben)).json()).maps;
    expect(mine).toMatchObject([{ id, name: "DEFAULT", status: "queued" }]);
    // the queue is the module's own, shared with the next tests: leave it empty
    expect((await s.call("DELETE", `/maps/${id}`, undefined, ben)).status).toBe(204);
  });

  it("a map spends a map generation, and a player without one can't send it; it goes through judging and making to served files", async () => {
    const s = await site({ maps: { "dev-ben": 1 } });
    const kid = await s.signIn("Kid");
    // a description longer than the (generous) cap is refused
    const ben0 = await s.signIn("Ben");
    expect((await s.call("POST", "/maps", { name: "X", description: "x".repeat(2001), drawing: PNG, markup: PNG, strokes }, ben0)).status).toBe(400);
    const refused = await s.call("POST", "/maps", { name: "X", drawing: PNG, markup: PNG, strokes }, kid);
    expect([refused.status, (await refused.json()).error]).toEqual([429, NO_MAPS]);
    // everyone has a MAPS screen, empty until they make one
    expect(await (await s.call("GET", "/maps", undefined, kid)).json()).toEqual({ maps: [] });

    const ben = await s.signIn("Ben");
    const made = await s.call("POST", "/maps", { name: "sky island", description: "a floating island; the tree can be chopped", drawing: PNG, markup: PNG, strokes }, ben);
    expect(made.status).toBe(200);
    const { id } = await made.json();
    expect(id).toMatch(/^fmap-[0-9a-f]{10}$/);
    expect(boardOf("dev-ben").maps).toBe(0);
    expect((await s.call("POST", "/maps", { name: "AGAIN", drawing: PNG, markup: PNG, strokes }, ben)).status).toBe(429);
    // what it was drawn and written with comes back for a copy, to its maker only
    const src = await (await s.call("GET", `/maps/${id}/source`, undefined, ben)).json();
    expect(src).toMatchObject({ name: "SKY ISLAND", description: "a floating island; the tree can be chopped", strokes: { texts: [{ text: "this flies past" }] } });
    expect((await s.call("GET", `/maps/${id}/source`, undefined, kid)).status).toBe(404);
    // the drawing is the maker's alone
    expect((await s.call("GET", `/maps/${id}/drawing.png`, undefined, ben)).status).toBe(200);
    expect((await s.call("GET", `/maps/${id}/drawing.png`, undefined, kid)).status).toBe(404);

    expect((await s.call("GET", "/worker/map-jobs/next")).status).toBe(401);
    const job = await (await s.call("GET", "/worker/map-jobs/next", undefined, s.worker)).json();
    expect(job).toMatchObject({ id, name: "SKY ISLAND", description: "a floating island; the tree can be chopped", playerName: "Ben", moderated: false });
    expect((await s.call("GET", "/worker/map-jobs/next", undefined, s.worker)).status).toBe(204);
    expect((await s.call("GET", `/worker/map-jobs/${id}/strokes.json`, undefined, s.worker)).ok).toBe(true);
    expect((await (await s.call("GET", "/maps", undefined, ben)).json()).maps[0]).toMatchObject({ status: "judging" });

    // not before the judges have seen it
    expect((await s.call("POST", `/worker/map-jobs/${id}/complete`, { name: "SKY ISLAND", files: files(), report: {} }, s.worker)).status).toBe(409);
    const pass = { verdict: "pass", reason: "fine" };
    const verdict = await (await s.call("POST", `/worker/map-jobs/${id}/moderation`, { harsh: pass, lenient: pass }, s.worker)).json();
    expect(verdict.blocked).toBe(false);
    await s.call("POST", `/worker/map-jobs/${id}/progress`, { stage: "tracing the drawing" }, s.worker);
    expect((await (await s.call("GET", "/maps", undefined, ben)).json()).maps[0]).toMatchObject({ status: "making", stage: "tracing the drawing" });

    // a payload that reaches outside its folder, or lacks what bundle.json names, is refused
    expect((await s.call("POST", `/worker/map-jobs/${id}/complete`, { files: files({ "../evil.js": "eA==" }) }, s.worker)).status).toBe(400);
    expect((await s.call("POST", `/worker/map-jobs/${id}/complete`, { files: { ...files(), "art/a.json": undefined } }, s.worker)).status).toBe(400);
    expect((await s.call("POST", `/worker/map-jobs/${id}/complete`, { name: "SKY ISLAND", files: files(), report: {} }, s.worker)).status).toBe(204);

    const ready = (await (await s.call("GET", "/maps", undefined, ben)).json()).maps[0];
    expect(ready).toMatchObject({ status: "ready", error: null });
    const served = await s.call("GET", ready.bundleUrl);
    expect(served.status).toBe(200);
    expect((await served.json()).stage).toBe("stage.js");

    // its card picture is anyone's to see now: rooms show each member's maps
    const thumb = await s.call("GET", `/maps/${id}/thumb.webp`);
    expect(thumb.status).toBe(200);
    expect(thumb.headers.get("content-type")).toBe("image/webp");
    expect(isMadeMapBundlePath(ready.bundleUrl, id)).toBe(true);
    expect(isMadeMapBundlePath(ready.bundleUrl, "fmap-0000000000")).toBe(false);
    // under a site's base path, as staging serves it
    expect(isMadeMapBundlePath(`/super-sketch-staging${ready.bundleUrl}`, id)).toBe(true);
    expect(isMadeMapBundlePath("/map-gen/../secrets/bundle.json", id)).toBe(false);

    // the token's holder can replace a finished map's files: a new version, the old one gone
    expect((await s.call("POST", `/worker/map-jobs/${id}/revise`, { files: files() }, ben)).status).toBe(401);
    const revised = await (await s.call("POST", `/worker/map-jobs/${id}/revise`, { files: files() }, s.worker)).json();
    expect(revised.bundleUrl).not.toBe(ready.bundleUrl);
    expect((await s.call("GET", revised.bundleUrl)).status).toBe(200);
    expect((await s.call("GET", ready.bundleUrl)).status).toBe(404);
  });

  it("a map's name goes through the name filter: other players see it", async () => {
    const s = await site({ devLogin: true });
    const ann = await s.signIn("Filter Ann");
    for (const name of ["big ass hill", "SH1T CREEK"]) expect(await (await s.call("POST", "/maps", { name, drawing: PNG, markup: PNG, strokes }, ann)).json()).toEqual({ error: "pick a different name" });
    expect((await (await s.call("GET", "/maps", undefined, ann)).json()).maps).toEqual([]);
  });

  it("a map both judges flag is blocked with the reason, and can't be tried again", async () => {
    const s = await site({ maps: { "dev-ben": 1 } });
    const ben = await s.signIn("Ben");
    const { id } = await (await s.call("POST", "/maps", { name: "RUDE", drawing: PNG, markup: PNG, strokes }, ben)).json();
    await s.call("GET", "/worker/map-jobs/next", undefined, s.worker);
    const flag = { verdict: "inappropriate", reason: "no" };
    expect((await (await s.call("POST", `/worker/map-jobs/${id}/moderation`, { harsh: flag, lenient: flag }, s.worker)).json()).blocked).toBe(true);
    const entry = (await (await s.call("GET", "/maps", undefined, ben)).json()).maps[0];
    expect(entry.status).toBe("blocked");
    expect(entry.error).toMatch(/blocked your map/);
    expect((await s.call("POST", `/maps/${id}/retry`, {}, ben)).status).toBe(409);
  });

  it("a failed map shows the maker a plain sorry, goes back once on TRY AGAIN, and as often as the token's holder sends it", async () => {
    const s = await site({ maps: { "dev-ben": 1 } });
    const ben = await s.signIn("Ben");
    const { id } = await (await s.call("POST", "/maps", { name: "OOPS", drawing: PNG, markup: PNG, strokes }, ben)).json();
    const fail = async () => {
      await s.call("GET", "/worker/map-jobs/next", undefined, s.worker);
      await s.call("POST", `/worker/map-jobs/${id}/fail`, { error: "agent stopped: stage.js lint line 3" }, s.worker);
      return (await (await s.call("GET", "/maps", undefined, ben)).json()).maps[0];
    };
    const entry = await fail();
    expect(entry).toMatchObject({ status: "failed", retryable: true });
    expect(entry.error).not.toMatch(/lint/);
    expect((await (await s.call("POST", `/maps/${id}/retry`, {}, ben)).json()).status).toBe("queued");
    expect(await fail()).toMatchObject({ status: "failed", retryable: false });
    expect((await s.call("POST", `/maps/${id}/retry`, {}, ben)).status).toBe(409);
    expect(boardOf("dev-ben").maps).toBe(0);
    // the site's own failures go back by the token's requeue, not held to that once
    expect((await (await s.call("POST", `/worker/map-jobs/${id}/requeue`, {}, s.worker)).json()).status).toBe("queued");
    expect((await (await s.call("GET", "/worker/map-jobs/next", undefined, s.worker)).json()).id).toBe(id);
    // and deleting it takes everything with it
    expect((await s.call("DELETE", `/maps/${id}`, undefined, ben)).status).toBe(204);
    expect(fs.existsSync(path.join(s.dataDir, "map-drawings", id))).toBe(false);
  });

  it("offers a room every member's made maps with the maker's name; held ones only to their maker alone, blocked and deleted ones never", async () => {
    const s = await site({ devLogin: true });
    const ann = await s.signIn("Offer Ann"), bob = await s.signIn("Offer Bob");
    const annIds = ["dev-offer-ann"], both = ["dev-offer-ann", "dev-offer-bob"];
    const first = await s.ready(ann, "ANN ONE"), second = await s.ready(ann, "ANN TWO");
    const held = await s.ready(ann, "ANN HELD", ["pass", "inappropriate"]);
    await s.ready(ann, "ANN RUDE", ["gore", "gore"]);
    const bobs = await s.ready(bob, "BOB ONE");
    // still in line: not a map yet
    const later = (await (await s.call("POST", "/maps", { name: "ANN LATER", drawing: PNG, markup: PNG, strokes }, ann)).json()).id;

    const offer = roomMaps(both);
    expect(offer.map((m) => [m.id, m.name, m.maker])).toEqual([[second, "ANN TWO", "Offer Ann"], [first, "ANN ONE", "Offer Ann"], [bobs, "BOB ONE", "Offer Bob"]]);
    expect(offer[0].bundleUrl).toMatch(new RegExp(`^/map-gen/${second}/[0-9a-f]{8}/bundle\\.json$`));
    expect(offer[0].thumbUrl).toBe(`/maps/${second}/thumb.webp`);
    // alone (VS BOTS), Ann has her held map too; a player in a room twice counts once
    expect(roomMaps(annIds).map((m) => m.id)).toEqual([held, second, first]);
    expect(roomMaps([...annIds, ...annIds]).map((m) => m.id)).toEqual([second, first]);
    // a held map's card is its maker's alone
    expect((await s.call("GET", `/maps/${held}/thumb.webp`, undefined, bob)).status).toBe(404);
    expect((await s.call("GET", `/maps/${held}/thumb.webp`, undefined, ann)).status).toBe(200);

    // Ben releases it into rooms, or holds one by hand
    expect((await s.call("POST", `/worker/map-jobs/${held}/release-hold`, {}, ann)).status).toBe(401);
    await s.call("POST", `/worker/map-jobs/${held}/release-hold`, {}, s.worker);
    expect(roomMaps(both).map((m) => m.id)).toContain(held);
    await s.call("POST", `/worker/map-jobs/${first}/hold`, {}, s.worker);
    expect(roomMaps(both).map((m) => m.id)).not.toContain(first);
    // deleted: gone from every offer
    await s.call("DELETE", `/maps/${second}`, undefined, ann);
    expect(roomMaps(both).map((m) => m.id)).toEqual([held, bobs]);
    expect((await s.call("GET", `/maps/${second}/thumb.webp`)).status).toBe(404);
    await s.call("DELETE", `/maps/${later}`, undefined, ann);
  });

  it("lists COMMUNITY by BEST, MOST SAVED and NEWEST; a saved map is in its saver's MINE, their rooms and COPY DRAWING", async () => {
    const s = await site({ devLogin: true, staff: ["dev-comm-ben"] });
    const ann = await s.signIn("Comm Ann"), bob = await s.signIn("Comm Bob"), ben = await s.signIn("Comm Ben");
    const older = await s.ready(ann, "OLDER"), newer = await s.ready(ann, "NEWER");
    // the other tests' maps are listed too: just these two, in the order they come
    const ids = async (sort: string, who = bob) => ((await (await s.call("GET", `/maps/community?sort=${sort}`, undefined, who)).json()).maps as { id: string }[]).map((m) => m.id).filter((id) => id === older || id === newer);
    expect(await ids("newest")).toEqual([newer, older]);
    // saving: not your own, counted, in your MINE and your rooms
    expect((await s.call("POST", `/maps/saved/${older}`, undefined, ann)).status).toBe(409);
    expect((await s.call("POST", `/maps/saved/${older}`, undefined, bob)).status).toBe(200);
    expect(await ids("saved")).toEqual([older, newer]);
    const listed = (await (await s.call("GET", `/maps/community/${older}`, undefined, bob)).json()).map;
    expect(listed).toMatchObject({ id: older, saves: 1, saved: true, best: false });
    expect((await (await s.call("GET", "/maps/saved", undefined, bob)).json()).maps.map((m: { id: string }) => m.id)).toEqual([older]);
    expect(roomMaps(["dev-comm-bob"]).map((m) => m.id)).toEqual([older]);
    expect(roomMaps(["dev-comm-ann", "dev-comm-bob"]).map((m) => m.id)).toEqual([newer, older]);
    // anyone may copy a community map's drawing
    expect((await (await s.call("GET", `/maps/${newer}/source`, undefined, bob)).json()).name).toBe("NEWER");
    // BEST: an admin's pick leads
    expect((await s.call("POST", `/maps/community/${newer}/best`, { best: true }, bob)).status).toBe(403);
    expect((await s.call("POST", `/maps/community/${newer}/best`, { best: true }, ben)).status).toBe(200);
    expect(await ids("best")).toEqual([newer, older]);
    expect((await (await s.call("GET", "/maps/community", undefined, ben)).json()).picker).toBe(true);
    // unsaved
    expect((await s.call("DELETE", `/maps/saved/${older}`, undefined, bob)).status).toBe(200);
    expect(roomMaps(["dev-comm-bob"])).toEqual([]);
  });

  it("a player's page has what they share, characters and maps, by any one of them, and never their id", async () => {
    const s = await site({ devLogin: true });
    const eve = await s.signIn("Page Eve"), fay = await s.signIn("Page Fay");
    const character = (id: string, createdAt: number, over: Partial<LibraryEntry> = {}) => upsertCharacter({
      id, owner: "dev-page-eve", status: "ready", stage: "done", error: null, name: id, tagline: null, description: null, drawingUrl: `/gen/${id}/drawing.png`,
      bundleUrl: `/gen/${id}/bundle.json`, sheetUrl: null, createdAt, origin: "creator", public: true, ...over,
    });
    character("pg-old", 1); character("pg-new", 2); character("pg-private", 3, { public: false }); character("pg-held", 4, { held: true });
    character("pg-other", 5, { owner: "dev-page-fay" });
    const older = await s.ready(eve, "OLDER"), newer = await s.ready(eve, "NEWER"), secret = await s.ready(eve, "SECRET"), fays = await s.ready(fay, "FAYS");
    await s.call("POST", `/maps/${secret}/public`, { public: false }, eve);
    await s.call("POST", `/maps/saved/${older}`, undefined, fay);
    for (const of of ["character/pg-old", `map/${newer}`]) {
      const said = await (await s.call("GET", `/maker/${of}`, undefined, fay)).text();
      expect(said).not.toContain("dev-page-eve");
      const page = JSON.parse(said) as MakerPage;
      expect(page.name).toBe("Page Eve");
      expect(page.characters.map((c) => c.id)).toEqual(["pg-new", "pg-old"]);
      expect(page.maps.map((m) => [m.id, m.saved])).toEqual([[newer, false], [older, true]]);
    }
    expect((await (await s.call("GET", `/maker/map/${fays}`)).json()).characters.map((c: { id: string }) => c.id)).toEqual(["pg-other"]);
    // nothing they keep to themselves leads to the page, not even for them
    for (const of of ["character/pg-private", "character/pg-held", `map/${secret}`, "character/nobody", "map/nobody"]) expect((await s.call("GET", `/maker/${of}`, undefined, eve)).status).toBe(404);
  });

  it("SHARE WITH EVERYONE unticked keeps a map to its maker; FAVORITE puts one first in its player's rooms", async () => {
    const s = await site({ devLogin: true });
    const cy = await s.signIn("Priv Cy"), dee = await s.signIn("Priv Dee");
    const first = await s.ready(cy, "FIRST"), second = await s.ready(cy, "SECOND");
    await s.call("POST", `/maps/saved/${first}`, undefined, dee);
    const listed = async () => ((await (await s.call("GET", "/maps/community?sort=newest", undefined, dee)).json()).maps as { id: string }[]).map((m) => m.id).filter((id) => id === first || id === second);
    expect(await listed()).toEqual([second, first]);
    expect((await s.call("POST", `/maps/${first}/public`, { public: false }, dee)).status).toBe(404);
    expect((await (await s.call("POST", `/maps/${first}/public`, { public: false }, cy)).json())).toMatchObject({ public: false, shared: false });
    expect(await listed()).toEqual([second]);
    expect(roomMaps(["dev-priv-dee"])).toEqual([]);
    expect((await s.call("GET", `/maps/community/${first}`, undefined, dee)).status).toBe(404);
    expect((await s.call("GET", `/maps/${first}/source`, undefined, dee)).status).toBe(404);
    // still its maker's, alone and with others
    expect(roomMaps(["dev-priv-cy", "dev-priv-dee"]).map((m) => m.id)).toEqual([second]);
    expect(roomMaps(["dev-priv-cy"]).map((m) => m.id)).toEqual([second, first]);
    await s.call("POST", `/maps/${first}/public`, { public: true }, cy);
    expect(await listed()).toEqual([second, first]);
    // favorites: your own or saved ones only, first in your rooms
    expect((await s.call("POST", `/maps/${second}/favorite`, { favorite: true }, dee)).status).toBe(404);
    expect((await s.call("POST", `/maps/${first}/favorite`, { favorite: true }, cy)).status).toBe(200);
    expect(roomMaps(["dev-priv-cy"]).map((m) => m.id)).toEqual([first, second]);
    expect((await (await s.call("GET", "/maps/favorites", undefined, cy)).json()).favorites).toHaveProperty(first);
    expect((await s.call("POST", `/maps/${first}/favorite`, { favorite: true }, dee)).status).toBe(200);
    await s.call("POST", `/maps/${first}/favorite`, { favorite: false }, cy);
    expect(roomMaps(["dev-priv-cy"]).map((m) => m.id)).toEqual([second, first]);
  });

  it("claims maps only while the character generator isn't resting, and each claim spends MAP_CLAIM_COST of its week", async () => {
    const resting = { now: true };
    const s = await site({ devLogin: true, resting });
    const cat = await s.signIn("Claim Cat");
    // the week starts now: earlier tests' claims (the module's jobs are shared) fall before it
    const now = Date.now();
    const week = { ...DEFAULT_BUDGET, weekStartsAt: new Date(now).toISOString(), perWeek: MAP_CLAIM_COST + 1 };
    const up = { offline: null, unavailable: null };
    expect(restingOf([], now, up, week)).toBeNull();
    const { id } = await (await s.call("POST", "/maps", { name: "WAITS", drawing: PNG, markup: PNG, strokes }, cat)).json();
    expect((await s.call("GET", "/worker/map-jobs/next", undefined, s.worker)).status).toBe(204);
    expect((await (await s.call("GET", "/maps", undefined, cat)).json()).maps[0].status).toBe("queued");
    resting.now = false;
    expect((await (await s.call("GET", "/worker/map-jobs/next", undefined, s.worker)).json()).id).toBe(id);
    expect(restingOf([], Date.now(), up, week)).toBeNull();
    expect(restingOf([], Date.now(), up, { ...week, perWeek: MAP_CLAIM_COST })).toMatchObject({ kind: "week" });
    // handed back (its agent out of usage, or judges that couldn't run): unclaimed, first in line again
    expect((await s.call("POST", `/worker/map-jobs/${id}/release`, { until: null, retryAt: "soon" }, s.worker)).status).toBe(400);
    expect((await s.call("POST", `/worker/map-jobs/${id}/release`, {}, s.worker)).status).toBe(204);
    expect(restingOf([], Date.now(), up, { ...week, perWeek: MAP_CLAIM_COST })).toBeNull();
    const again = await (await s.call("GET", "/worker/map-jobs/next", undefined, s.worker)).json();
    expect(again).toMatchObject({ id, attempts: 1 });
    await s.call("DELETE", `/maps/${id}`, undefined, cat);
  });

  it("staff and a dev server's players make maps without a map generation, spending the ones they hold first", async () => {
    const clear = async (s: Awaited<ReturnType<typeof site>>, who: Record<string, string>) => {
      for (const m of (await (await s.call("GET", "/maps", undefined, who)).json()).maps) await s.call("DELETE", `/maps/${m.id}`, undefined, who);
    };
    const staff = await site({ maps: { "dev-boss": 1 }, staff: ["dev-boss"] });
    const boss = await staff.signIn("Boss");
    for (let i = 0; i < 3; i++) expect((await staff.call("POST", "/maps", { name: `M${i}`, drawing: PNG, markup: PNG, strokes }, boss)).status).toBe(200);
    expect(boardOf("dev-boss")).toMatchObject({ maps: 0, mapsUnlimited: true });
    expect((await staff.call("POST", "/maps", { name: "NO", drawing: PNG, markup: PNG, strokes }, await staff.signIn("Kid"))).status).toBe(429);
    await clear(staff, boss);
    const dev = await site({ devLogin: true });
    const kid = await dev.signIn("Kid");
    expect((await dev.call("POST", "/maps", { name: "FREE", drawing: PNG, markup: PNG, strokes }, kid)).status).toBe(200);
    expect(boardOf("dev-kid").mapsUnlimited).toBe(true);
    await clear(dev, kid);
  });
});
