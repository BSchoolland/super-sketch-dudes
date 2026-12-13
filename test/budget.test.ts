import { describe, expect, it } from "vitest";
import { admit, DAY_MS, DEFAULT_BUDGET, ipKeyOf, parseBudget, parseStaff, restingOf, retireFields, standing as standingIn, WEEK_MS, weekOf, type BudgetJob, type GeneratorBudget } from "../server/budget";
import type { WorkerState } from "../server/worker-watch";
import type { BonusGrant } from "../server/bonus";

const ANCHOR = "2026-11-06T19:00:00Z";
const A = Date.parse(ANCHOR);
const H = 3_600_000;
const budget = (over: Partial<GeneratorBudget> = {}): GeneratorBudget => ({ ...DEFAULT_BUDGET, weekStartsAt: ANCHOR, perWeek: 5, waitingPerPlayer: 1, guest: { perIpPerDay: 2 }, ...over });
const job = (owner: string, createdAt: number, over: Partial<BudgetJob> = {}): BudgetJob => ({ owner, status: "done", createdAt, claims: [createdAt + 60_000], allowance: "player", ipKey: null, ...over });
const who = (id: string) => ({ id, name: "Fixture", avatar: null });
const none = new Set<string>();
/** The worker there and able to work. */
const UP: WorkerState = { offline: null, unavailable: null };
/** Days run from A, in whole days (bounties' day is a time zone's midnight; here it is the anchor's). */
const dayAt = (t: number) => { const start = A + Math.floor((t - A) / DAY_MS) * DAY_MS; return { start, end: start + DAY_MS }; };
const noGrants = new Map<string, BonusGrant>();
/** Where they stand holding `held` drawings (one, unless said). */
const standing = (p: ReturnType<typeof who>, ip: string, jobs: readonly BudgetJob[], now: number, worker: WorkerState, b?: GeneratorBudget, s?: ReadonlySet<string>, held = 1, g = noGrants) => standingIn(p, ip, jobs, now, worker, held, dayAt(now), b, s, g);

describe("the character generator week", () => {
  it("runs 7 days from the anchor, before it as well as after", () => {
    expect(weekOf(ANCHOR, A)).toEqual({ start: A, end: A + WEEK_MS });
    expect(weekOf(ANCHOR, A - 1)).toEqual({ start: A - WEEK_MS, end: A });
    expect(weekOf(ANCHOR, A + WEEK_MS + 5 * H).start).toBe(A + WEEK_MS);
    expect(weekOf(ANCHOR, A - 3 * WEEK_MS + H).start).toBe(A - 3 * WEEK_MS);
  });

  it("moves with a changed anchor: the same claims fall in the new windows", () => {
    const jobs = [job("p1", A + 2 * DAY_MS), job("p2", A + 4 * DAY_MS), job("p3", A + 6 * DAY_MS)];
    const now = A + 6 * DAY_MS + 2 * H;
    expect(restingOf(jobs, now, UP, budget({ perWeek: 3 }))).toEqual({ kind: "week", until: A + WEEK_MS });
    // the limit window now resets on Tuesdays at noon: only the claim after Tuesday counts
    const tuesday = "2026-11-10T12:00:00Z";
    expect(weekOf(tuesday, now)).toEqual({ start: Date.parse(tuesday), end: Date.parse(tuesday) + WEEK_MS });
    expect(restingOf(jobs, now, UP, budget({ perWeek: 3, weekStartsAt: tuesday }))).toBeNull();
    expect(restingOf(jobs, now, UP, budget({ perWeek: 1, weekStartsAt: tuesday }))).toEqual({ kind: "week", until: Date.parse(tuesday) + WEEK_MS });
  });

  it("counts every claim (a job claimed twice was paid for twice), failed and blocked ones too, never unclaimed ones", () => {
    const jobs = [
      job("p1", A + H, { claims: [A + H, A + 2 * H] }),
      job("p2", A + H, { status: "failed" }),
      job("p3", A + H, { status: "queued", claims: [] }),
      job("p4", A - DAY_MS),
    ];
    expect(restingOf(jobs, A + 3 * H, UP, budget({ perWeek: 3 }))).not.toBeNull();
    expect(restingOf(jobs, A + 3 * H, UP, budget({ perWeek: 4 }))).toBeNull();
  });

  it("rests while the kill switch is on, with the reason, whatever is left", () => {
    expect(restingOf([], A, UP, budget({ paused: "fixing the character generator" }))).toEqual({ kind: "paused", reason: "fixing the character generator" });
    const st = standing(who("dev-a"), "1.1.1.1", [], A, UP, budget({ paused: "fixing the character generator" }), none);
    expect(st.resting).toEqual({ kind: "paused", reason: "fixing the character generator" });
    expect(st.wall).toBeNull();
  });
});

describe("a player's drawings", () => {
  it("are what they may send; out of them, they're walled until the day's gift", () => {
    const b = budget();
    expect(standing(who("dev-a"), "", [], A, UP, b, none, 4)).toMatchObject({ kind: "player", left: 4, wall: null, moreAt: null });
    expect(admit(standing(who("dev-a"), "", [], A, UP, b, none, 4))).toEqual({ allowance: "player" });
    const out = standing(who("dev-a"), "", [], A + 6 * H, UP, b, none, 0);
    expect(out).toMatchObject({ left: 0, wall: "empty", moreAt: A + DAY_MS });
    expect(admit(out)).toEqual({ refused: expect.stringMatching(/bounties/) });
    expect(admit(standing(who("dev-boss"), "", [], A, UP, b, new Set(["dev-boss"]), 2))).toEqual({ allowance: "staff" });
  });

  it("spend bonus characters only once the pile is empty, and a bonus character never touches the pile", () => {
    const grants = new Map([["dev-a", { characters: 2, fighterIds: [], note: "sorry", grantedAt: ANCHOR }]]);
    expect(admit(standing(who("dev-a"), "", [], A, UP, budget(), none, 3, grants))).toEqual({ allowance: "player" });
    const empty = standing(who("dev-a"), "", [], A, UP, budget(), none, 0, grants);
    expect(empty).toMatchObject({ left: 0, bonus: 2, wall: null });
    expect(admit(empty)).toEqual({ allowance: "bonus" });
    const spent = [job("dev-a", A, { allowance: "bonus" }), job("dev-a", A + H, { allowance: "bonus" })];
    expect(standing(who("dev-a"), "", spent, A + 2 * H, UP, budget({ perWeek: 50 }), none, 0, grants)).toMatchObject({ bonus: 0, wall: "empty" });
  });

  it("while the character generator rests, lets each player leave so many drawings waiting", () => {
    const spent = [0, 1, 2, 3, 4].map((i) => job("dev-x", A + i * H - 2 * DAY_MS, { claims: [A + i * H] }));
    const st = standing(who("dev-a"), "", spent, A + 6 * H, UP, budget(), none);
    expect(st).toMatchObject({ wall: null, waiting: 0, resting: { until: A + WEEK_MS } });
    const left = [...spent, job("dev-a", A + 6 * H, { status: "queued", claims: [] })];
    expect(standing(who("dev-a"), "", left, A + 7 * H, UP, budget(), none)).toMatchObject({ wall: "waiting", waiting: 1, left: 1 });
    expect(standing(who("dev-a"), "", left, A + 7 * H, UP, budget({ waitingPerPlayer: 2 }), none)).toMatchObject({ wall: null });
    expect(standing(who("dev-boss"), "", [...left, job("dev-boss", A + 7 * H, { status: "queued", claims: [] })], A + 7 * H, UP, budget(), new Set(["dev-boss"])).wall).toBe("waiting");
  });
});

describe("guests", () => {
  const ip = "203.0.113.9";
  it("from one network get so many a day between them, however many guest ids it mints", () => {
    const b = budget();
    const g = (id: string, at: number, from = ip) => job(id, at, { allowance: "guest", ipKey: ipKeyOf(from) });
    const jobs = [g("guest-1", A), g("guest-2", A + H), g("guest-3", A + H, "198.51.100.1")];
    const st = standing(who("guest-4"), ip, jobs, A + 2 * H, UP, b, none);
    expect(st).toMatchObject({ left: 0, wall: "network", moreAt: A + DAY_MS });
    expect(admit(st)).toEqual({ refused: expect.stringMatching(/network/) });
    expect(standing(who("guest-4"), "198.51.100.1", jobs, A + 2 * H, UP, b, none)).toMatchObject({ left: 1, wall: null });
    expect(standing(who("guest-4"), ip, jobs, A + DAY_MS, UP, b, none)).toMatchObject({ left: 1, wall: null });
    // a signed-in player on the same network isn't held to it
    expect(standing(who("dev-a"), ip, jobs, A + 2 * H, UP, b, none).wall).toBeNull();
  });
});

describe("the budget file", () => {
  it("takes the documented shape", () => {
    expect(parseBudget(JSON.parse(JSON.stringify(DEFAULT_BUDGET)), "f")).toEqual(DEFAULT_BUDGET);
    expect(parseBudget({ ...DEFAULT_BUDGET, paused: "back soon", weekStartsAt: "2026-11-06T11:00:00-08:00" }, "f").paused).toBe("back soon");
  });
  it("refuses anything else, loudly", () => {
    const bad: [unknown, RegExp][] = [
      [[], /object/],
      [{ ...DEFAULT_BUDGET, perWeek: "100" }, /perWeek/],
      [{ ...DEFAULT_BUDGET, perWeek: -1 }, /perWeek/],
      [{ ...DEFAULT_BUDGET, waitingPerPlayer: 2.5 }, /waitingPerPlayer/],
      [{ ...DEFAULT_BUDGET, perPlayerPerDay: 3 }, /unknown field "perPlayerPerDay"/],
      [{ ...DEFAULT_BUDGET, weekStartsAt: "Friday 7pm" }, /weekStartsAt/],
      [{ ...DEFAULT_BUDGET, weekStartsAt: "2026-11-06T19:00:00" }, /weekStartsAt/],
      [{ ...DEFAULT_BUDGET, paused: true }, /paused/],
      [{ ...DEFAULT_BUDGET, paused: "" }, /paused/],
      [{ ...DEFAULT_BUDGET, guest: { lifetime: 1, perIpPerDay: 3 } }, /unknown field "guest.lifetime"/],
      [{ ...DEFAULT_BUDGET, guest: {} }, /perIpPerDay/],
      [{ ...DEFAULT_BUDGET, perweek: 3 }, /unknown field "perweek"/],
      [(({ waitingPerPlayer: _, ...rest }) => rest)(DEFAULT_BUDGET), /waitingPerPlayer.*missing/],
    ];
    for (const [raw, why] of bad) expect(() => parseBudget(raw, "generator-budget.json")).toThrow(why);
    expect(() => parseBudget(retireFields({ ...DEFAULT_BUDGET, guest: { perIpPerDay: 3, often: 1 } }).raw, "f")).toThrow(/unknown field "guest.often"/);
    expect(() => parseStaff({ ids: [] }, "staff.json")).toThrow(/array/);
    expect(parseStaff(["a", "b"], "staff.json")).toEqual(new Set(["a", "b"]));
  });
});
