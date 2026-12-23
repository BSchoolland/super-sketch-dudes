import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentLimit } from "../generator/limit";
import { ClaimPause } from "../generator/claim-pause";
import { claimLoop, type WorkerIO } from "../generator/claims";

const fake = vi.hoisted(() => ({
  // the live worker leaves its update flag under the real home
  home: (process.env.HOME = "/nonexistent"),
  judge: async (): Promise<unknown> => null, make: async (): Promise<unknown> => null, polish: async (): Promise<unknown> => null, alerts: [] as string[], abandoned: 0,
}));
vi.mock("../generator/moderate", () => {
  class ModerationUnavailable extends Error {}
  return { ModerationUnavailable, moderate: () => fake.judge(), moderateName: () => fake.judge(), moderateMap: () => fake.judge() };
});
vi.mock("../generator/character", () => ({ prepareCharacter: () => ({}), abandonCharacter: () => { fake.abandoned++; }, stopSheet: () => {}, runCharacter: () => fake.make() }));
vi.mock("../generator/polish", () => ({ fetchLive: async () => {}, runPolish: () => fake.polish() }));
vi.mock("../generator/mod-alerts", () => {
  const alert = (what: string) => async () => { fake.alerts.push(what); };
  return {
    alertFlagged: alert("flagged"), alertFlaggedName: alert("flagged name"), alertUnavailable: alert("unavailable"), alertOutOfUsage: alert("out of usage"), queueReview: alert("review"), tellBen: alert("told"),
    sendAlert: (_io: unknown, _tag: string, _what: string, p: Promise<void>) => p,
  };
});
import { ModerationUnavailable } from "../generator/moderate";
import { pollCharacters } from "../generator/character-worker";
import { pollNames } from "../generator/name-worker";
import { pollPolish } from "../generator/polish-worker";

const verdicts = (v: "pass" | "block") => ({ harsh: { verdict: v, reason: "" }, lenient: { verdict: v, reason: "" } });
const made = { name: "Made", report: { costUsd: 0, sheetCostUsd: 0 } };
/** What the site hands out, by claim endpoint. */
let waiting: Record<string, { id: string }[]>, posts: string[], io: WorkerIO, home: string;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
  home = fs.mkdtempSync(path.join(os.tmpdir(), "sb-worker-"));
  waiting = { "/t/next": [], "/jobs/next": [], "/names/next": [], "/polish/next": [] }; posts = []; fake.alerts = []; fake.abandoned = 0;
  io = {
    api: async (p) => {
      if (!(p in waiting)) return new Response("file");
      const job = waiting[p].shift();
      return job ? Response.json(job) : new Response(null, { status: 204 });
    },
    post: async (p, body) => {
      posts.push(p);
      return Response.json({ blocked: (body as ReturnType<typeof verdicts>).lenient?.verdict === "block", held: false, before: 0, after: 0 });
    },
    log: () => {}, runs: path.join(home, "runs"), pause: new ClaimPause(),
  };
});
// a loop never ends: going back to real timers leaves it asleep on a fake one
afterEach(() => { vi.useRealTimers(); fs.rmSync(home, { recursive: true, force: true }); });

const pass = async (ms: number) => {
  for (let t = 0; t < ms; t += 500) {
    await vi.advanceTimersByTimeAsync(500);
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  }
};
const character = (id: string, moderated = false) => ({ id, fighterId: `gen-${id}`, playerName: "Ann", attempts: 1, moderated });

it("claims into its own slots, leaves a job claimed twice to the first run, and claims nothing while held", async () => {
  const running = new Map<string, () => void>(), started: string[] = [];
  let held = false;
  void claimLoop(io, { name: "t", next: "/t/next", slots: 2, pollMs: 1000, held: () => held, run: (j: { id: string }) => { started.push(j.id); return new Promise<void>((r) => running.set(j.id, r)); } });
  waiting["/t/next"].push({ id: "a" }, { id: "a" }, { id: "b" }, { id: "c" });
  await pass(5000);
  expect(started).toEqual(["a", "b"]);
  held = true;
  running.get("a")!();
  await pass(5000);
  expect(started).toEqual(["a", "b"]);
  held = false;
  await pass(5000);
  expect(started).toEqual(["a", "b", "c"]);
});

it("makes a judged drawing, throws a blocked one's sheet away, and sends an unjudged one on for review", async () => {
  fake.make = async () => made;
  fake.judge = async () => verdicts("pass");
  void pollCharacters(io, 1);
  waiting["/jobs/next"].push(character("ok"));
  await pass(3000);
  expect(posts).toEqual(["/jobs/ok/progress", "/jobs/ok/moderation", "/jobs/ok/complete"]);
  expect(fake.alerts).toEqual([]);

  posts = []; fake.judge = async () => verdicts("block");
  waiting["/jobs/next"].push(character("bad"));
  await pass(3000);
  expect(posts).toEqual(["/jobs/bad/progress", "/jobs/bad/moderation"]);
  expect(fake.alerts).toEqual(["flagged"]);
  expect(fake.abandoned).toBe(1);

  posts = []; fake.alerts = []; fake.judge = async () => { throw new ModerationUnavailable("down"); };
  waiting["/jobs/next"].push(character("unseen"));
  await pass(3000);
  expect(posts).toEqual(["/jobs/unseen/progress", "/jobs/unseen/complete"]);
  expect(fake.alerts).toEqual(["unavailable", "review"]);
});

it("holds characters too when a second pass finds the account out of usage, till past its reset", async () => {
  fake.polish = async () => { throw new AgentLimit("5-hour limit", Date.now() + 60_000); };
  fake.make = async () => made;
  waiting["/polish/next"].push(character("second"));
  void pollPolish(io, "http://site.invalid");
  await pass(1000);
  expect(posts).toEqual(["/polish/second/release"]);

  void pollCharacters(io, 1);
  waiting["/jobs/next"].push(character("next", true));
  await pass(100_000);
  expect(posts).toHaveLength(1);
  await pass(30_000);
  expect(posts).toContain("/jobs/next/complete");
});

it("puts a name back while the judges are down, tells Ben once, and judges none for five minutes", async () => {
  fake.judge = async () => { throw new Error("no judges"); };
  void pollNames(io);
  const name = (id: string) => ({ id, name: "Zed", player: "u", playerName: "Ann" });
  waiting["/names/next"].push(name("one"));
  await pass(3000);
  waiting["/names/next"].push(name("two"));
  await pass(200_000);
  expect(posts).toEqual(["/names/one/release"]);
  await pass(120_000);
  expect(posts).toEqual(["/names/one/release", "/names/two/release"]);
  expect(fake.alerts).toEqual(["told"]);
});
