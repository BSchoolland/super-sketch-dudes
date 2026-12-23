import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RelayPeer, startRelay, type TestRelay } from "./relay-peer";
import express from "express";
import { attachAuth, playerFromSession } from "../server/auth";
import { attachMapJobs, isReadyMap } from "../server/map-jobs";
import { loadBounties } from "../server/bounties";
import { attachModeration } from "../server/moderation";
import { MAP_PAD } from "../shared/map-strokes";
import { rollStage } from "../shared/lobby";

/** The room's map offer through the real lobby: every member's made maps, gone when they leave or delete one. */
const TOKEN = "room-maps-token";
let relay: TestRelay;
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const strokes = { version: 1, size: [MAP_PAD.w, MAP_PAD.h], layers: { drawing: [], markup: [] }, texts: [] };
const files = {
  "bundle.json": Buffer.from(JSON.stringify({ format: 1, id: "x", name: "X", stage: "stage.js", draw: "draw.js", art: [] })).toString("base64"),
  "stage.js": Buffer.from("export default function make(api) { return {}; }").toString("base64"),
  "draw.js": Buffer.from("export default function make(kit) { return { stage() {} }; }").toString("base64"),
};
const call = (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(`http://127.0.0.1:${relay.port}/api${p}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const worker = { "x-generator-token": TOKEN };

class Peer extends RelayPeer {
  session = "";
  constructor(trace: string) { super(relay.port, trace); }
  async signIn(name: string): Promise<void> {
    this.session = (await (await call("POST", "/auth/dev", { name })).json()).session;
    await this.ready();
  }
  get headers() { return { "x-session": this.session }; }
}

/** A map sent by `who` and made: its id. */
async function made(who: Peer, name: string): Promise<string> {
  const { id } = await (await call("POST", "/maps", { name, drawing: PNG, markup: PNG, strokes }, who.headers)).json();
  expect((await (await call("GET", "/worker/map-jobs/next", undefined, worker)).json()).id).toBe(id);
  const pass = { verdict: "pass", reason: "fine" };
  await call("POST", `/worker/map-jobs/${id}/moderation`, { harsh: pass, lenient: pass }, worker);
  expect((await call("POST", `/worker/map-jobs/${id}/complete`, { name, files, report: {} }, worker)).status).toBe(204);
  return id;
}
const ids = (room: any) => room.maps.map((m: any) => m.id);

beforeAll(async () => {
  relay = await startRelay({
    mount: (app, dataDir) => {
      attachModeration(dataDir);
      const api = express.Router();
      api.use(express.json({ limit: "8mb" }));
      attachAuth(api, { dataDir, devLogin: true, botKey: null, discord: { api: "http://discord.invalid", clientSecret: null }, crazygames: { jwks: "http://crazygames.invalid", gameId: null } });
      loadBounties(dataDir, { devLogin: true });
      attachMapJobs(api, { token: TOKEN, dataDir, genBase: "/map-gen", resting: () => false });
      app.use("/api", api);
    },
    playerOf: playerFromSession,
  });
});
afterAll(() => relay.stop());

describe("a room's maps", () => {
  it("offers every member's maps once they say who they are, drops a leaver's and a deleted one, and only starts on one on offer", async () => {
    const ann = new Peer("s-rm-ann"), bob = new Peer("s-rm-bob");
    await Promise.all([ann.signIn("Rooms Ann"), bob.signIn("Rooms Bob")]);
    const [a1, a2] = [await made(ann, "ANN ONE"), await made(ann, "ANN TWO")];
    const b1 = await made(bob, "BOB ONE");

    ann.send({ t: "create", public: false });
    const empty = await ann.expect("room");
    expect(empty.maps).toEqual([]);
    ann.send({ t: "name", session: ann.session });
    // alone: her own maps (VS BOTS is a room like this)
    const alone = await ann.expect("room", (m) => m.maps.length === 2);
    expect(alone.maps.map((m: any) => [m.id, m.name, m.maker])).toEqual([[a2, "ANN TWO", "Rooms Ann"], [a1, "ANN ONE", "Rooms Ann"]]);

    bob.send({ t: "join", code: alone.code });
    bob.send({ t: "name", session: bob.session });
    const both = await bob.expect("room", (m) => m.maps.length === 3);
    expect(ids(both)).toEqual([a2, a1, b1]);
    expect(both.maps[2].maker).toBe("Rooms Bob");
    // a match on one is played on a player-made map, for that bounty: its stage is the map's id
    expect(both.maps.every((m: any) => isReadyMap(m.id))).toBe(true);

    // a map deleted while they're in the room leaves the offer at once
    await call("DELETE", `/maps/${a1}`, undefined, ann.headers);
    expect(ids(await bob.expect("room", (m) => !ids(m).includes(a1)))).toEqual([a2, b1]);
    // and a map made meanwhile joins it
    const a3 = await made(ann, "ANN THREE");
    expect(ids(await bob.expect("room", (m) => ids(m).includes(a3)))).toEqual([a3, a2, b1]);

    for (const p of [ann, bob]) p.send({ t: "pick", fighter: "slugbert", bundleUrl: "/house/slugbert/bundle.json" });
    await ann.expect("room", (m) => m.members.every((x: any) => x.fighter));
    const bobMap = both.maps[2];
    ann.send({ t: "picking", pick: { stage: bobMap.id, stocks: 3, time: 0, mapBundle: bobMap.bundleUrl } });
    expect((await bob.expect("room", (m) => m.picking?.stage === bobMap.id)).picking.mapBundle).toBe(bobMap.bundleUrl);

    // Bob leaves: his map is out of the offer
    bob.send({ t: "leave" });
    expect(ids(await ann.expect("room", (m) => m.members.length === 1))).toEqual([a3, a2]);
    bob.send({ t: "join", code: alone.code });
    const back = await ann.expect("room", (m) => m.members.length === 2 && ids(m).join() === [a3, a2, b1].join());
    bob.send({ t: "pick", fighter: "slugbert", bundleUrl: "/house/slugbert/bundle.json" });
    await ann.expect("room", (m) => m.members.every((x: any) => x.fighter));
    // a pick or a start on a map no longer on offer (deleted as the host chose it) is refused
    await call("DELETE", `/maps/${b1}`, undefined, bob.headers);
    await ann.expect("room", (m) => m.members.length === 2 && !ids(m).includes(b1));
    ann.send({ t: "picking", pick: { stage: bobMap.id, stocks: 3, time: 0, mapBundle: bobMap.bundleUrl } });
    ann.send({ t: "start", config: { stage: bobMap.id, rules: { stocks: 3, time: 0 }, mapBundle: bobMap.bundleUrl } });
    expect((await ann.expect("error")).error).toBe("that map has left the room");
    expect(bob.inbox.some((m) => m.t === "room" && m.picking?.stage === bobMap.id && m.members.length === 2)).toBe(false);
    const annMap = back.maps.find((m: any) => m.id === a3);
    ann.send({ t: "start", config: { stage: a3, rules: { stocks: 3, time: 0 }, mapBundle: annMap.bundleUrl } });
    expect((await bob.expect("start")).config.mapBundle).toBe(annMap.bundleUrl);
    ann.ws.close(); bob.ws.close();
  }, 15_000);
});

describe("RANDOM with the room's maps", () => {
  const roll = (choices: { id: string; map?: true }[], n = 4000) => {
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const counts = new Map<string, number>();
    for (let i = 0; i < n; i++) { const c = rollStage(choices, random).id; counts.set(c, (counts.get(c) ?? 0) + 1); }
    return counts;
  };
  const own = Array.from({ length: 6 }, (_, i) => ({ id: `stage${i}` }));
  const maps = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `fmap-${i}`, map: true as const }));
  const share = (counts: Map<string, number>) => [...counts].filter(([id]) => id.startsWith("fmap")).reduce((n, [, k]) => n + k, 0) / 4000;

  it("lands on the room's maps as often as their share of the cards, at most half the time", () => {
    expect(share(roll(own))).toBe(0);
    expect(share(roll([...own, ...maps(2)]))).toBeCloseTo(2 / 8, 1);
    expect(share(roll([...own, ...maps(40)]))).toBeCloseTo(0.5, 1);
    expect(share(roll(maps(3)))).toBe(1);
    expect(roll([...own, ...maps(40)]).size).toBe(46);
  });
});
