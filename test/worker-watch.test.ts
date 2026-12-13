import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import http from "node:http";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { attachAuth } from "../server/auth";
import { attachCharacterJobs } from "../server/character-jobs";
import { attachCharacters } from "../server/characters";
import { initLibrary } from "../server/library";
import { initEvents } from "../server/events";
import { admit, DEFAULT_BUDGET, standing, type GeneratorBudget } from "../server/budget";
import { checkWorker, initWorkerWatch, offlineAt, OFFLINE_MS, polled, SETTLE_MS, watchStep, workerOfflineSince, type Watch } from "../server/worker-watch";

const A = Date.parse("2026-11-29T02:02:00Z"); // 8:02 PM Central
const MIN = 60_000;
const DAY = { start: 0, end: Number.MAX_SAFE_INTEGER };
const budget = (over: Partial<GeneratorBudget> = {}): GeneratorBudget => ({ ...DEFAULT_BUDGET, weekStartsAt: "2026-11-27T19:00:00Z", ...over });
const who = (id: string) => ({ id, name: "Fixture", avatar: null });

/** Runs the watch through `events` (a poll at a time, or a check with so many drawings waiting) and returns what it said. */
function run(start: Watch, events: ({ poll: number } | { check: number; waiting?: number })[]): string[] {
  let w = start;
  const said: string[] = [];
  for (const e of events) {
    if ("poll" in e) { w = polled(w, e.poll); continue; }
    const step = watchStep(w, e.check, e.waiting ?? 0);
    w = step.watch;
    if (step.say) said.push(step.say);
  }
  return said;
}

describe("the worker watch", () => {
  it("calls the worker offline once the worker has been quiet for five minutes", () => {
    const w: Watch = { lastPoll: A, down: null };
    expect(OFFLINE_MS).toBe(5 * MIN);
    expect(offlineAt(w, A + 5 * MIN - 1)).toBeNull();
    expect(offlineAt(w, A + 5 * MIN)).toBe(A);
    expect(offlineAt(polled(w, A + 5 * MIN), A + 5 * MIN)).toBeNull();
  });

  it("says nothing about one slow poll", () => {
    expect(run({ lastPoll: A, down: null }, [{ check: A + 4 * MIN }, { check: A + 4.9 * MIN }, { poll: A + 4.9 * MIN }, { check: A + 9 * MIN }, { poll: A + 9.5 * MIN }, { check: A + 12 * MIN }])).toEqual([]);
  });

  it("alerts once when it goes offline and once when it's back, with how long and what's waiting", () => {
    const checks = Array.from({ length: 40 }, (_, i) => ({ check: A + 5 * MIN + i * 3 * MIN, waiting: 3 }));
    const back = A + 113 * MIN;
    expect(run({ lastPoll: A, down: null }, [
      ...checks,
      { poll: back }, { check: back + MIN, waiting: 3 }, { poll: back + 1.5 * MIN }, { poll: back + SETTLE_MS }, { check: back + SETTLE_MS, waiting: 3 }, { check: back + SETTLE_MS + MIN, waiting: 3 },
    ])).toEqual([
      "⚠️ Generator worker offline: no poll for 5 min (since 8:02 PM CT). 3 drawings waiting.",
      "✅ Generator worker back after 1h 53m. 3 drawings waiting.",
    ]);
  });

  it("keeps a flap inside the settling time as the same outage", () => {
    expect(run({ lastPoll: A, down: null }, [
      { check: A + 6 * MIN, waiting: 1 },
      { poll: A + 10 * MIN }, { check: A + 11 * MIN },
      // quiet again before it settled: no "back", no second "offline"
      { check: A + 16 * MIN }, { check: A + 30 * MIN },
      { poll: A + 40 * MIN }, { poll: A + 41 * MIN }, { poll: A + 42 * MIN }, { check: A + 42 * MIN, waiting: 1 },
    ])).toEqual([
      "⚠️ Generator worker offline: no poll for 5 min (since 8:02 PM CT). 1 drawing waiting.",
      "✅ Generator worker back after 40m. 1 drawing waiting.",
    ]);
  });
});

describe("the character generator standing while the worker is offline", () => {
  it("rests, saying it's offline, and still takes a player's drawing", () => {
    const st = standing(who("dev-a"), "", [], A, { offline: A - 10 * MIN, unavailable: null }, 1, DAY, budget());
    expect(st).toMatchObject({ resting: { kind: "offline" }, wall: null, left: 1 });
    expect(admit(st)).toEqual({ allowance: "player" });
    const waiting = standing(who("dev-a"), "", [{ owner: "dev-a", status: "queued", createdAt: A, claims: [], allowance: "player", ipKey: null }], A, { offline: A - 10 * MIN, unavailable: null }, 1, DAY, budget());
    expect(waiting).toMatchObject({ resting: { kind: "offline" }, wall: "waiting", waiting: 1 });
    expect(admit(waiting)).toEqual({ refused: "new characters are on a break and your drawing is already saved for when they're back" });
  });

  it("gives Ben's pause first, then the outage, then the spent week", () => {
    const spent = Array.from({ length: 5 }, (_, i) => ({ owner: "dev-x", status: "done" as const, createdAt: A - i * MIN, claims: [A - i * MIN], allowance: "player" as const, ipKey: null }));
    expect(standing(who("dev-a"), "", [], A, { offline: A - 10 * MIN, unavailable: null }, 1, DAY, budget({ paused: "tune-up" })).resting).toEqual({ kind: "paused", reason: "tune-up" });
    expect(standing(who("dev-a"), "", spent, A, { offline: A - 10 * MIN, unavailable: null }, 1, DAY, budget({ perWeek: 5 })).resting).toEqual({ kind: "offline" });
    expect(standing(who("dev-a"), "", spent, A, { offline: null, unavailable: null }, 1, DAY, budget({ perWeek: 5 })).resting).toMatchObject({ kind: "week" });
  });
});

describe("the worker watch, over HTTP", () => {
  const TOKEN = "t0k";
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const sent: string[] = [];
  let server: http.Server, port: number, dataDir: string;
  const api = (p: string, init?: RequestInit & { as?: string }) => fetch(`http://127.0.0.1:${port}/api${p}`, {
    ...init,
    headers: { "x-generator-token": TOKEN, "content-type": "application/json", ...(init?.as ? { "x-session": init.as } : {}) },
  });

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(A);
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-watch-"));
    const app = express();
    app.use(express.json({ limit: "12mb" }));
    const router = express.Router();
    app.use("/api", router);
    initLibrary(dataDir);
    initEvents(dataDir);
    attachAuth(router, { dataDir, devLogin: true, botKey: null, discord: { api: "http://discord.invalid", clientSecret: null }, crazygames: { jwks: "http://crazygames.invalid", gameId: null } });
    attachCharacterJobs(router, { token: TOKEN, dataDir, genBase: "/gen", alert: async (text) => { sent.push(text); } });
    attachCharacters(router, TOKEN);
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => { vi.useRealTimers(); server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  it("queues drawings while the worker is gone, alerts once each way, and the worker takes them when it's back", async () => {
    const ann = (await (await api("/auth/dev", { method: "POST", body: JSON.stringify({ name: "Ann" }) })).json()).session;
    expect((await api("/worker/jobs/next")).status).toBe(204);
    vi.setSystemTime(A + 6 * MIN);
    checkWorker(Date.now(), 0);
    expect(sent).toEqual(["⚠️ Generator worker offline: no poll for 5 min (since 8:02 PM CT). No drawings waiting."]);
    expect(fs.existsSync(path.join(dataDir, "worker-outage.json"))).toBe(true);

    const drew = await api("/characters", { method: "POST", as: ann, body: JSON.stringify({ png }) });
    expect(drew.status).toBe(200);
    const { character, standing } = await drew.json();
    expect(character.status).toBe("queued");
    expect(standing).toMatchObject({ resting: { kind: "offline" }, waiting: 1 });
    expect((await (await api("/library", { as: ann })).json()).standing.resting).toEqual({ kind: "offline" });

    // a restart during the outage remembers it: no second "offline"
    initWorkerWatch(dataDir, async (text) => { sent.push(text); }, Date.now());
    vi.setSystemTime(A + 60 * MIN);
    checkWorker(Date.now(), 1);
    expect(sent).toHaveLength(1);
    expect(workerOfflineSince()).toBe(A);

    const job = await (await api("/worker/jobs/next")).json();
    expect(job.fighterId).toBe(character.id);
    expect((await (await api("/library", { as: ann })).json()).standing.resting).toBeNull();
    checkWorker(Date.now(), 0);
    expect(sent).toHaveLength(1);
    vi.setSystemTime(A + 60 * MIN + SETTLE_MS);
    expect((await api("/worker/health")).status).toBe(200);
    checkWorker(Date.now(), 0);
    expect(sent).toEqual([
      "⚠️ Generator worker offline: no poll for 5 min (since 8:02 PM CT). No drawings waiting.",
      "✅ Generator worker back after 1h. No drawings waiting.",
    ]);
    expect(fs.existsSync(path.join(dataDir, "worker-outage.json"))).toBe(false);
  });
});
