import { describe, expect, it } from "vitest";
import { admit, DAY_MS, DEFAULT_BUDGET, ipKeyOf, parseBudget, parseStaff, restingOf, standing as standingIn, WEEK_MS, weekOf, type BudgetJob, type ForgeBudget } from "../server/budget";

const ANCHOR = "2026-11-06T19:00:00Z";
const A = Date.parse(ANCHOR);
const H = 3_600_000;
const budget = (over: Partial<ForgeBudget> = {}): ForgeBudget => ({ ...DEFAULT_BUDGET, weekStartsAt: ANCHOR, perWeek: 5, perPlayerPerDay: 2, waitingPerPlayer: 1, guest: { perDay: 1, perIpPerDay: 2 }, ...over });
const job = (owner: string, createdAt: number, over: Partial<BudgetJob> = {}): BudgetJob => ({ owner, status: "done", createdAt, claims: [createdAt + 60_000], allowance: "player", ipKey: null, ...over });
const who = (id: string) => ({ id, name: "Fixture", avatar: null });
const none = new Set<string>();
/** Days run from A, in whole days (bounties' day is a time zone's midnight; here it is the anchor's). */
const dayAt = (t: number) => { const start = A + Math.floor((t - A) / DAY_MS) * DAY_MS; return { start, end: start + DAY_MS }; };
/** Where they stand holding no earned characters. */
const standing = (p: ReturnType<typeof who>, ip: string, jobs: readonly BudgetJob[], now: number, offline: number | null, b?: ForgeBudget, s?: ReadonlySet<string>, r?: ReadonlyMap<string, number>) => standingIn(p, ip, jobs, now, offline, dayAt(now), 0, b, s, r);

describe("the forge week", () => {
  it("runs 7 days from the anchor, before it as well as after", () => {
    expect(weekOf(ANCHOR, A)).toEqual({ start: A, end: A + WEEK_MS });
    expect(weekOf(ANCHOR, A - 1)).toEqual({ start: A - WEEK_MS, end: A });
    expect(weekOf(ANCHOR, A + WEEK_MS + 5 * H).start).toBe(A + WEEK_MS);
    expect(weekOf(ANCHOR, A - 3 * WEEK_MS + H).start).toBe(A - 3 * WEEK_MS);
  });

  it("moves with a changed anchor: the same claims fall in the new windows", () => {
    const jobs = [job("p1", A + 2 * DAY_MS), job("p2", A + 4 * DAY_MS), job("p3", A + 6 * DAY_MS)];
    const now = A + 6 * DAY_MS + 2 * H;
    expect(restingOf(jobs, now, null, budget({ perWeek: 3 }))).toEqual({ kind: "week", until: A + WEEK_MS });
    // the limit window now resets on Tuesdays at noon: only the claim after Tuesday counts
    const tuesday = "2026-11-10T12:00:00Z";
    expect(weekOf(tuesday, now)).toEqual({ start: Date.parse(tuesday), end: Date.parse(tuesday) + WEEK_MS });
    expect(restingOf(jobs, now, null, budget({ perWeek: 3, weekStartsAt: tuesday }))).toBeNull();
    expect(restingOf(jobs, now, null, budget({ perWeek: 1, weekStartsAt: tuesday }))).toEqual({ kind: "week", until: Date.parse(tuesday) + WEEK_MS });
  });

  it("counts every claim (a job claimed twice was paid for twice), failed and blocked ones too, never unclaimed ones", () => {
    const jobs = [
      job("p1", A + H, { claims: [A + H, A + 2 * H] }),
      job("p2", A + H, { status: "failed" }),
      job("p3", A + H, { status: "queued", claims: [] }),
      job("p4", A - DAY_MS),
    ];
    expect(restingOf(jobs, A + 3 * H, null, budget({ perWeek: 3 }))).not.toBeNull();
    expect(restingOf(jobs, A + 3 * H, null, budget({ perWeek: 4 }))).toBeNull();
  });

  it("rests while the kill switch is on, with the reason, whatever is left", () => {
    expect(restingOf([], A, null, budget({ paused: "fixing the forge" }))).toEqual({ kind: "paused", reason: "fixing the forge" });
    const st = standing(who("dev-a"), "1.1.1.1", [], A, null, budget({ paused: "fixing the forge" }), none);
    expect(st.resting).toEqual({ kind: "paused", reason: "fixing the forge" });
    expect(st.wall).toBeNull();
  });
});

describe("a signed-in player's day", () => {
  it("is so many free drawings a day, back when the day ends", () => {
    const b = budget();
    expect(standing(who("dev-a"), "", [], A, null, b, none)).toMatchObject({ kind: "player", left: 2, freeLeft: 2, earned: 0, allowance: 2, wall: null, moreAt: null });
    const jobs = [job("dev-a", A + H), job("dev-a", A + 5 * H), job("dev-b", A + 5 * H)];
    expect(standing(who("dev-a"), "", jobs.slice(0, 1), A + 2 * H, null, b, none)).toMatchObject({ left: 1, wall: null });
    const out = standing(who("dev-a"), "", jobs, A + 6 * H, null, b, none);
    expect(out).toMatchObject({ left: 0, wall: "day", moreAt: A + DAY_MS });
    expect(admit(out)).toEqual({ refused: expect.stringMatching(/bounties/) });
    expect(standing(who("dev-a"), "", jobs, A + DAY_MS, null, b, none)).toMatchObject({ left: 2, wall: null });
    expect(admit(standing(who("dev-b"), "", jobs, A + 6 * H, null, b, none))).toEqual({ allowance: "player", paid: "free" });
  });

  it("spends earned drawings once the free ones are gone, and earned ones don't use up free ones", () => {
    const b = budget();
    const jobs = [job("dev-a", A + H), job("dev-a", A + 2 * H)];
    const st = standingIn(who("dev-a"), "", jobs, A + 3 * H, null, dayAt(A + 3 * H), 2, b, none);
    expect(st).toMatchObject({ left: 2, freeLeft: 0, earned: 2, wall: null });
    expect(admit(st)).toEqual({ allowance: "player", paid: "earned" });
    const spent = [...jobs, job("dev-a", A + 4 * H, { paid: "earned" }), job("dev-a", A + 4 * H, { paid: "earned" })];
    expect(standingIn(who("dev-a"), "", spent, A + 5 * H, null, dayAt(A + 5 * H), 0, b, none)).toMatchObject({ left: 0, wall: "day" });
    expect(standingIn(who("dev-a"), "", [job("dev-a", A + H, { paid: "earned" })], A + 2 * H, null, dayAt(A + 2 * H), 0, b, none)).toMatchObject({ freeLeft: 2 });
  });

  it("gives staff a player's day, which they can start over; their forges still count toward the week", () => {
    const staff = new Set(["dev-boss"]);
    const jobs = [0, 1, 2].map((i) => job("dev-boss", A + i * H, { allowance: "staff" }));
    const st = standing(who("dev-boss"), "", jobs, A + 3 * H, null, budget(), staff);
    expect(st).toMatchObject({ kind: "staff", left: 0, wall: "day" });
    expect(standing(who("dev-boss"), "", jobs, A + 3 * H, null, budget(), staff, new Map([["dev-boss", A + 2.5 * H]]))).toMatchObject({ kind: "staff", left: 2, wall: null });
    expect(admit(standing(who("dev-boss"), "", jobs, A + 3 * H, null, budget(), staff, new Map([["dev-boss", A + 2.5 * H]])))).toEqual({ allowance: "staff", paid: "free" });
  });


  it("while the forge rests, lets each player leave so many drawings waiting", () => {
    const spent = [0, 1, 2, 3, 4].map((i) => job("dev-x", A + i * H - 2 * DAY_MS, { claims: [A + i * H] }));
    const st = standing(who("dev-a"), "", spent, A + 6 * H, null, budget(), none);
    expect(st).toMatchObject({ wall: null, waiting: 0, resting: { until: A + WEEK_MS } });
    const left = [...spent, job("dev-a", A + 6 * H, { status: "queued", claims: [] })];
    expect(standing(who("dev-a"), "", left, A + 7 * H, null, budget(), none)).toMatchObject({ wall: "waiting", waiting: 1, left: 1 });
    expect(standing(who("dev-a"), "", left, A + 7 * H, null, budget({ waitingPerPlayer: 2 }), none)).toMatchObject({ wall: null });
    expect(standing(who("dev-boss"), "", [...left, job("dev-boss", A + 7 * H, { status: "queued", claims: [] })], A + 7 * H, null, budget(), new Set(["dev-boss"])).wall).toBe("waiting");
  });
});

describe("guests", () => {
  const ip = "203.0.113.9";
  it("get fewer free drawings a day, and earn more like anyone", () => {
    const b = budget({ guest: { perDay: 1, perIpPerDay: 10 } });
    expect(standing(who("guest-1"), ip, [], A, null, b, none)).toMatchObject({ kind: "guest", left: 1, allowance: 1, perPlayerPerDay: 2 });
    const jobs = [job("guest-1", A + H, { allowance: "guest", ipKey: ipKeyOf(ip) })];
    const st = standing(who("guest-1"), ip, jobs, A + 2 * H, null, b, none);
    expect(st).toMatchObject({ left: 0, wall: "day", moreAt: A + DAY_MS });
    expect(admit(standingIn(who("guest-1"), ip, jobs, A + 2 * H, null, dayAt(A + 2 * H), 3, b, none))).toEqual({ allowance: "guest", paid: "earned" });
    expect(standing(who("guest-1"), ip, jobs, A + DAY_MS + H, null, b, none)).toMatchObject({ left: 1 });
  });

  it("from one network get so many a day between them, however many guest ids it mints", () => {
    const b = budget();
    const g = (id: string, at: number, from = ip) => job(id, at, { allowance: "guest", ipKey: ipKeyOf(from) });
    const jobs = [g("guest-1", A), g("guest-2", A + H), g("guest-3", A + H, "198.51.100.1")];
    const st = standing(who("guest-4"), ip, jobs, A + 2 * H, null, b, none);
    expect(st).toMatchObject({ left: 0, wall: "network", moreAt: A + DAY_MS });
    expect(admit(st)).toEqual({ refused: expect.stringMatching(/network/) });
    expect(standing(who("guest-4"), "198.51.100.1", jobs, A + 2 * H, null, b, none)).toMatchObject({ left: 1, wall: null });
    expect(standing(who("guest-4"), ip, jobs, A + DAY_MS, null, b, none)).toMatchObject({ left: 1, wall: null });
    // a signed-in player on the same network isn't held to it
    expect(standing(who("dev-a"), ip, jobs, A + 2 * H, null, b, none).wall).toBeNull();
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
      [{ ...DEFAULT_BUDGET, perPlayerPerDay: 2.5 }, /perPlayerPerDay/],
      [{ ...DEFAULT_BUDGET, weekStartsAt: "Friday 7pm" }, /weekStartsAt/],
      [{ ...DEFAULT_BUDGET, weekStartsAt: "2026-11-06T19:00:00" }, /weekStartsAt/],
      [{ ...DEFAULT_BUDGET, paused: true }, /paused/],
      [{ ...DEFAULT_BUDGET, paused: "" }, /paused/],
      [{ ...DEFAULT_BUDGET, guest: { lifetime: 1, perDay: 1, perIpPerDay: 3 } }, /unknown field "guest.lifetime"/],
      [{ ...DEFAULT_BUDGET, guest: { perDay: 1 } }, /perIpPerDay/],
      [{ ...DEFAULT_BUDGET, perweek: 3 }, /unknown field "perweek"/],
      [(({ waitingPerPlayer: _, ...rest }) => rest)(DEFAULT_BUDGET), /waitingPerPlayer.*missing/],
    ];
    for (const [raw, why] of bad) expect(() => parseBudget(raw, "forge-budget.json")).toThrow(why);
    expect(() => parseStaff({ ids: [] }, "staff.json")).toThrow(/array/);
    expect(parseStaff(["a", "b"], "staff.json")).toEqual(new Set(["a", "b"]));
  });
});
