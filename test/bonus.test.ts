import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import http from "node:http";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { attachAuth } from "../server/auth";
import { attachForge } from "../server/forge";
import { attachCharacters } from "../server/characters";
import { initLibrary } from "../server/library";
import { initEvents } from "../server/events";
import { admit, DAY_MS, DEFAULT_BUDGET, standing, type BudgetJob } from "../server/budget";
import { parseGrants, type BonusGrant } from "../server/bonus";
import { giftWords } from "../client/src/screens/gift-words";

const A = Date.parse("2026-12-11T18:00:00Z"), H = 3_600_000;
const UP = { offline: null, unavailable: null };
const NOTE = "Dec 10-11 forge outage";
const b = { ...DEFAULT_BUDGET, perPlayerPerDay: 2 };
const who = (id: string) => ({ id, name: "Fixture", avatar: null });
const grants = (id: string, characters: number): Map<string, BonusGrant> => new Map([[id, { characters, fighterIds: [], note: NOTE, grantedAt: "2026-12-11T12:00:00Z" }]]);
const none = new Set<string>(), noResets = new Map<string, number>();

describe("bonus characters", () => {
  it("are spent only once the day's allowance is, and don't use up the next day's", () => {
    const g = grants("dev-a", 3);
    const jobs: BudgetJob[] = [];
    const send = (t: number): string => {
      const st = standing(who("dev-a"), "", jobs, t, UP, b, none, noResets, g);
      const a = admit(st);
      if ("refused" in a) return "refused";
      jobs.push({ owner: "dev-a", status: "done", createdAt: t, claims: [t], allowance: a.allowance, ipKey: null });
      return a.allowance;
    };
    expect(standing(who("dev-a"), "", jobs, A, UP, b, none, noResets, g)).toMatchObject({ left: 2, bonus: 3, wall: null });
    expect([send(A), send(A + 1)]).toEqual(["player", "player"]);
    expect(standing(who("dev-a"), "", jobs, A + 2, UP, b, none, noResets, g)).toMatchObject({ left: 0, bonus: 3, wall: null });
    expect([send(A + 2), send(A + 3)]).toEqual(["bonus", "bonus"]);
    // the next day the day's allowance comes back whole, and is spent first again
    expect(standing(who("dev-a"), "", jobs, A + DAY_MS + 4, UP, b, none, noResets, g)).toMatchObject({ left: 2, bonus: 1 });
    expect([send(A + DAY_MS + 4), send(A + DAY_MS + 5), send(A + DAY_MS + 6), send(A + DAY_MS + 7)]).toEqual(["player", "player", "bonus", "refused"]);
    expect(standing(who("dev-a"), "", jobs, A + DAY_MS + 8, UP, b, none, noResets, g)).toMatchObject({ left: 0, bonus: 0, wall: "day" });
  });

  it("work for a guest, after the guest's one", () => {
    const g = grants("guest-1", 2);
    const st = standing(who("guest-1"), "", [{ owner: "guest-1", status: "done", createdAt: A, claims: [A], allowance: "guest", ipKey: "k" }], A + H, UP, b, none, noResets, g);
    expect(st).toMatchObject({ kind: "guest", left: 0, bonus: 2, wall: null });
    expect(admit(st)).toEqual({ allowance: "bonus" });
  });

  it("say sorry on their card, naming the player's characters", () => {
    const heading = "Sorry, character creation broke for a while there!";
    expect(giftWords(5, ["Blaze"])).toEqual({ heading, body: "Blaze should be in your character list now. Here's 5 extra character generations, use them wisely!" });
    expect(giftWords(5, ["Blaze", "Rex"]).body).toBe("Blaze and Rex should all be in your character list now. Here's 5 extra character generations, use them wisely!");
    expect(giftWords(3, ["Blaze", "Rex", "Mo"]).body).toBe("Blaze, Rex and Mo should all be in your character list now. Here's 3 extra character generations, use them wisely!");
    expect(giftWords(5, []).body).toBe("Here's 5 extra character generations, use them wisely!");
  });

  it("refuse a malformed grants file", () => {
    expect(() => parseGrants({ "dev-a": { characters: 5, note: "x", grantedAt: "2026-12-11T12:00:00Z" } }, "g.json")).toThrow(/fighterIds/);
    expect(() => parseGrants({ "dev-a": { characters: 0, fighterIds: [], note: "x", grantedAt: "2026-12-11T12:00:00Z" } }, "g.json")).toThrow(/characters/);
    expect(() => parseGrants({ "dev-a": { characters: 5, fighterIds: [], note: "x", grantedAt: "yesterday" } }, "g.json")).toThrow(/grantedAt/);
  });
});

describe("the bonus card, over HTTP", () => {
  const TOKEN = "t0k";
  let server: http.Server, port: number, dataDir: string;
  const api = (p: string, init?: RequestInit & { as?: string }) => fetch(`http://127.0.0.1:${port}/api${p}`, {
    ...init, headers: { "x-forge-token": TOKEN, "content-type": "application/json", ...(init?.as ? { "x-session": init.as } : {}) },
  });
  const forge = async (as: string) => (await (await api("/library", { as })).json()).forge;

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(A);
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-bonus-"));
    fs.writeFileSync(path.join(dataDir, "bonus-grants.json"), JSON.stringify({ "guest-one": { characters: 5, fighterIds: ["gen-one-a1"], note: NOTE, grantedAt: "2026-12-11T12:00:00Z" } }));
    fs.writeFileSync(path.join(dataDir, "sessions.json"), JSON.stringify([["g-one", { player: { id: "guest-one", name: "Guest", avatar: null }, at: A }]]));
    const app = express();
    app.use(express.json());
    const router = express.Router();
    app.use("/api", router);
    initLibrary(dataDir);
    initEvents(dataDir);
    attachAuth(router, { dataDir, devLogin: true, botKey: null, discord: { api: "http://discord.invalid", clientSecret: null }, crazygames: { jwks: "http://crazygames.invalid", gameId: null } });
    attachForge(router, { token: TOKEN, dataDir, genBase: "/gen", alert: null });
    attachCharacters(router, TOKEN);
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => { vi.useRealTimers(); server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  it("shows once, until the player closes it, and the server remembers", async () => {
    expect(await forge("g-one")).toMatchObject({ bonus: 5, gift: { characters: 5, fighterIds: ["gen-one-a1"] } });
    expect((await (await api("/characters/bonus/close", { method: "POST", as: "g-one" })).json()).forge).toMatchObject({ bonus: 5, gift: null });
    expect((await forge("g-one")).gift).toBeNull();
    expect((await api("/characters/bonus/close", { method: "POST", as: "g-one" })).status).toBe(409);
    const ann = (await (await api("/auth/dev", { method: "POST", body: JSON.stringify({ name: "Ann" }) })).json()).session;
    expect(await forge(ann)).toMatchObject({ bonus: 0, gift: null });
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, "bonus-seen.json"), "utf8"))).toEqual({ "guest-one": "2026-12-11T12:00:00Z" });
  });
});
