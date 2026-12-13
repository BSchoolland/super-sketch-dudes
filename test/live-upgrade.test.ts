import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import http from "node:http";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { attachAuth } from "../server/auth";
import { attachCharacterJobs } from "../server/character-jobs";
import { attachCharacters } from "../server/characters";
import { attachMapJobs } from "../server/map-jobs";
import { attachBounties, loadBounties } from "../server/bounties";
import { initLibrary } from "../server/library";
import { initEvents } from "../server/events";
import { DAILY_GIFT } from "../server/progression";
import { currentBudget } from "../server/budget";
import { blankMap } from "./blank-map";

/**
 * The live site's data as it is before the pile of drawings: a budget with the retired per-player fields, players and
 * guests with no bounties yet, a drawing waiting in line and a map of Ben's. The new server starts on it and nothing
 * is lost.
 */
const A = Date.parse("2026-12-12T18:00:00Z");
const TOKEN = "t0k";
const LIVE_BUDGET = { perWeek: 250, weekStartsAt: "2026-12-05T19:00:00Z", paused: null, perPlayerPerDay: 10, waitingPerPlayer: 1, guest: { lifetime: 1, perIpPerDay: 3 } };
const ANN = "345678901234567890", BEN = "953441333601763358";

describe("the first start over live data", () => {
  let server: http.Server, port: number, dataDir: string;
  const logs: string[] = [];
  const api = (p: string, init?: RequestInit & { as?: string; token?: boolean }) => fetch(`http://127.0.0.1:${port}/api${p}`, {
    ...init, headers: { "content-type": "application/json", ...(init?.token ? { "x-generator-token": TOKEN } : {}), ...(init?.as ? { "x-session": init.as } : {}) },
  });
  const json = async (p: string, as: string) => (await api(p, { as })).json();

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(A);
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { logs.push(a.join(" ")); });
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-live-"));
    const write = (f: string, v: unknown) => fs.writeFileSync(path.join(dataDir, f), JSON.stringify(v, null, 2));
    write("generator-budget.json", LIVE_BUDGET);
    write("staff.json", [BEN]);
    write("allowance-resets.json", { [BEN]: A - 3_600_000 });
    write("map-makers.json", [BEN]);
    write("sessions.json", [
      ["s-ann", { player: { id: ANN, name: "Ann", avatar: null }, at: A }],
      ["s-guest", { player: { id: "guest-old", name: "Quiet Otter", avatar: null }, at: A }],
      ["s-ben", { player: { id: BEN, name: "Ben", avatar: null }, at: A }],
    ]);
    // Ann's drawing from this morning, still in line
    write("character-jobs.json", [{
      id: "aaaaaaaaaaaa", fighterId: "gen-ann-1", owner: ANN, playerName: "Ann", drawingPath: path.join(dataDir, "gen", "drawings", "gen-ann-1.png"),
      status: "queued", stage: "waiting in line", stageAt: A - 7_200_000, error: null, claimedAt: 0, attempts: 0, claims: [], allowance: "player",
      ipKey: null, blocked: false, retries: 0, origin: "creator", hint: null, public: true, createdAt: A - 7_200_000, moderation: null, result: null,
    }]);
    // one of Ben's maps, from before map generations (no retries kept)
    write("map-jobs.json", [{ id: "fmap-0123456789", owner: BEN, ownerName: "Ben", name: "SKYLINE", description: "", status: "done", stage: "", error: null, blocked: false, attempts: 1, claimedAt: A - 86_400_000, createdAt: A - 86_400_000, updatedAt: A - 86_400_000, moderation: null, version: "abcd1234", favorite: true }]);

    const app = express();
    app.use(express.json({ limit: "12mb" }));
    const router = express.Router();
    app.use("/api", router);
    initLibrary(dataDir);
    initEvents(dataDir);
    loadBounties(dataDir, { devLogin: false });
    attachAuth(router, { dataDir, devLogin: false, botKey: null, discord: { api: "http://discord.invalid", clientSecret: null }, crazygames: { jwks: "http://crazygames.invalid", gameId: null } });
    attachCharacterJobs(router, { token: TOKEN, dataDir, genBase: "/gen", alert: null });
    attachCharacters(router, TOKEN, dataDir);
    attachBounties(router);
    attachMapJobs(router, { token: TOKEN, dataDir, genBase: "/map-gen", resting: () => false });
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => { vi.restoreAllMocks(); vi.useRealTimers(); server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  it("ignores the budget's retired fields and says so, leaving the file as it was for a rollback", () => {
    const budget = JSON.parse(fs.readFileSync(path.join(dataDir, "generator-budget.json"), "utf8"));
    expect(budget).toMatchObject({ perWeek: 250, perPlayerPerDay: 10, guest: { perIpPerDay: 3, lifetime: 1 } });
    expect(currentBudget()).toEqual({ perWeek: 250, weekStartsAt: "2026-12-05T19:00:00Z", paused: null, waitingPerPlayer: 1, guest: { perIpPerDay: 3 } });
    expect(logs.some((l) => /ignoring perPlayerPerDay, guest\.lifetime/.test(l))).toBe(true);
  });

  it("gives each player their first day's gift and deal on their first look, once", async () => {
    const ann = await json("/bounties", "s-ann");
    expect(ann).toMatchObject({ held: DAILY_GIFT.player, maps: 0, waiting: [], level: { level: 1, xp: 0 } });
    expect(ann.cards).toHaveLength(6);
    expect((await json("/library", "s-ann")).standing).toMatchObject({ kind: "player", left: DAILY_GIFT.player, wall: null, waiting: 1 });
    expect((await json("/bounties", "s-ann")).cards).toEqual(ann.cards);
    expect(await json("/bounties", "s-guest")).toMatchObject({ held: DAILY_GIFT.guest, maps: 0 });
  });

  it("keeps the drawing in line going to the worker, and the player's library showing it", async () => {
    expect((await json("/library", "s-ann")).characters).toContainEqual(expect.objectContaining({ id: "gen-ann-1", status: "queued" }));
    expect(await (await api("/worker/jobs/next", { token: true })).json()).toMatchObject({ id: "aaaaaaaaaaaa", fighterId: "gen-ann-1" });
  });

  it("keeps Ben's map, makes maps for staff without the old list, and holds everyone else to map generations", async () => {
    expect((await json("/maps", "s-ben")).maps).toEqual([expect.objectContaining({ id: "fmap-0123456789", status: "ready", retryable: false })]);
    expect(await json("/bounties", "s-ben")).toMatchObject({ maps: 0, mapsUnlimited: true });
    expect(await json("/bounties", "s-ann")).toMatchObject({ maps: 0, mapsUnlimited: false });
    expect((await api("/maps", { method: "POST", as: "s-ann", body: JSON.stringify(blankMap("X")) })).status).toBe(429);
  });
});
