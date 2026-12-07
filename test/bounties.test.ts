import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { boardOf, checkLevels, checkPool, claimWaiting, convertWaiting, countMatch, dayOf, deal, factsOf, heldOf, levelOf, loadBounties, moveBounties, refillDrawings, spendDrawing } from "../server/bounties";
import { AFTER_LAST, BOUNTY_POOL, BOUNTY_RULES, DAILY_GIFT, DRAWING_CAP, LEVELS, XP_PER_DRAWING } from "../server/progression";
import { progressOf, type MatchFacts, type MatchReport } from "../shared/bounties";

const facts = (over: Partial<MatchFacts> = {}): MatchFacts => ({ won: true, kos: 2, online: false, cpu: true, using: "house", againstCommunity: false, ...over });

describe("the pool and the levels in server/progression.ts", () => {
  it("can be dealt, and every deal pays within the range", () => {
    expect(() => checkPool(BOUNTY_POOL, BOUNTY_RULES)).not.toThrow();
    expect(() => checkLevels(LEVELS, AFTER_LAST)).not.toThrow();
    let seed = 1;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 200; i++) {
      const d = deal(BOUNTY_POOL, BOUNTY_RULES, random);
      const draws = d.reduce((n, b) => n + (b.reward.draws ?? 0), 0);
      expect(draws).toBeGreaterThanOrEqual(BOUNTY_RULES.drawRange[0]);
      expect(draws).toBeLessThanOrEqual(BOUNTY_RULES.drawRange[1]);
      expect(new Set(d.map((b) => b.id)).size).toBe(d.length);
    }
  });
  it("refuses a pool that can't be dealt", () => {
    expect(() => checkPool(BOUNTY_POOL.filter((b) => b.tier !== "hard"), BOUNTY_RULES)).toThrow(/hard/);
    expect(() => checkPool([...BOUNTY_POOL, BOUNTY_POOL[0]], BOUNTY_RULES)).toThrow(/twice/);
    expect(() => checkPool(BOUNTY_POOL, { ...BOUNTY_RULES, drawRange: [90, 99] })).toThrow(/drawRange/);
    expect(() => checkLevels([{ xp: 50, reward: { draws: 1 } }, { xp: 40, reward: { draws: 1 } }], AFTER_LAST)).toThrow(/level 3/);
  });
});

describe("a goal", () => {
  it("counts only the matches it asks about", () => {
    expect(progressOf({ count: 3, of: "win", where: "online" }, facts())).toBe(0);
    expect(progressOf({ count: 3, of: "win", where: "online" }, facts({ online: true }))).toBe(1);
    expect(progressOf({ count: 3, of: "ko" }, facts({ kos: 4 }))).toBe(4);
    expect(progressOf({ count: 1, of: "play", using: "own" }, facts({ using: "community" }))).toBe(0);
    expect(progressOf({ count: 1, of: "win", against: "community" }, facts({ againstCommunity: true, won: false }))).toBe(0);
  });
});

describe("a reported match", () => {
  const report = (over: Partial<MatchReport> = {}): MatchReport => ({
    trace: "l-x", kind: "online", slot: 0, winner: 0, teams: false, frames: 3600,
    slots: [{ fighter: "mine", cpu: false, team: null, kos: 2 }, { fighter: "theirs", cpu: false, team: null, kos: 0 }, { fighter: "rocket", cpu: true, team: null, kos: 1 }], ...over,
  });
  const owners = (f: string) => (f === "mine" ? "p1" : f === "theirs" ? "p2" : null);
  it("is read from the player's side", () => {
    expect(factsOf("p1", report(), owners)).toEqual({ won: true, kos: 2, online: true, cpu: true, using: "own", againstCommunity: true });
    expect(factsOf("p1", report({ kind: "local" }), owners)).toMatchObject({ online: false });
    expect(factsOf("p1", report({ winner: 1 }), owners)).toMatchObject({ won: false });
  });
  it("counts a team's win for everyone on it", () => {
    const teams = report({ teams: true, winner: 1, slots: [{ fighter: "mine", cpu: false, team: 1, kos: 0 }, { fighter: "rocket", cpu: true, team: 1, kos: 2 }, { fighter: "theirs", cpu: false, team: 0, kos: 1 }] });
    expect(factsOf("p1", teams, owners)).toMatchObject({ won: true, againstCommunity: true, cpu: false });
  });
  it("doesn't count a CPU's slot, a match too short, or one with nobody to fight", () => {
    expect(factsOf("p1", report({ slot: 2 }), owners)).toMatch(/slot/);
    expect(factsOf("p1", report({ frames: 100 }), owners)).toMatch(/short/);
    expect(factsOf("p1", report({ teams: true, slots: [{ fighter: "mine", cpu: false, team: 0, kos: 0 }, { fighter: "rocket", cpu: true, team: 0, kos: 0 }] }), owners)).toMatch(/nobody/);
  });
});

describe("a player's drawings, bounties and levels", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bounties-"));
  loadBounties(dir);
  const noon = Date.parse("2026-12-06T18:00:00Z"), tomorrow = noon + 86_400_000;
  const big = facts({ kos: 30, online: true, using: "own", againstCommunity: true });
  const logged = (player: string) => fs.readFileSync(path.join(dir, "bounties.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.player === player);

  it("gives the day's drawings and deals the bounties at the first look of the day, once", () => {
    const first = boardOf("p-a", noon);
    expect(first).toMatchObject({ held: DAILY_GIFT.player, cap: DRAWING_CAP, gift: DAILY_GIFT.player, waiting: [] });
    expect(first.cards).toHaveLength(6);
    const later = boardOf("p-a", noon + 3_600_000);
    expect(later.cards.map((c) => c.id)).toEqual(first.cards.map((c) => c.id));
    expect(later.held).toBe(DAILY_GIFT.player);
    expect(first.resetsAt).toBe(Date.parse("2026-12-07T06:00:00Z"));
    expect(first.level).toMatchObject({ level: 1, xp: 0, from: 0, to: LEVELS[0].xp });
    expect(heldOf("guest-a", noon)).toBe(DAILY_GIFT.guest);
    // drawings are kept: tomorrow's gift is on top of today's
    spendDrawing("p-a", noon);
    expect(heldOf("p-a", tomorrow)).toBe(2 * DAILY_GIFT.player - 1);
  });

  it("pays XP for every match, bounties and levels at once, and counts a match once", () => {
    const pay = countMatch("p-b", "m-1", big, noon);
    if (typeof pay === "string") throw new Error(pay);
    expect(pay.xp).toBeGreaterThanOrEqual(25);
    expect(pay.bounties.length).toBeGreaterThan(0);
    expect(heldOf("p-b", noon)).toBe(DAILY_GIFT.player + pay.draws);
    expect(countMatch("p-b", "m-1", facts(), noon)).toBe("already counted");
    const levels = [pay, ...[2, 3, 4].map((i) => countMatch("p-b", `m-${i}`, facts(), noon))].flatMap((p) => (typeof p === "string" ? [] : p.levels.map((l) => l.level)));
    expect(levels[0]).toBe(2);
    expect(boardOf("p-b", noon).level.level).toBe(levels[levels.length - 1]);
    expect(logged("p-b").map((l) => l.what)).toEqual(expect.arrayContaining(["gift", "dealt", "done", "level"]));
  });

  it("never holds more than the cap: the rest waits, to claim once there's room or turn into XP", () => {
    refillDrawings("p-c", noon);
    for (let i = 0; i < 8; i++) countMatch("p-c", `m-${i}`, big, noon);
    const b = boardOf("p-c", noon);
    expect(b.held).toBe(DRAWING_CAP);
    expect(b.waiting.length).toBeGreaterThan(1);
    const [first, second] = b.waiting;
    expect(claimWaiting("p-c", first.id, noon)).toMatch(/most you can/);
    spendDrawing("p-c", noon);
    expect(claimWaiting("p-c", first.id, noon)).toBeNull();
    expect(heldOf("p-c", noon)).toBe(DRAWING_CAP);
    const xp = boardOf("p-c", noon).level.xp;
    expect(convertWaiting("p-c", second.id, noon)).toBeNull();
    expect(boardOf("p-c", noon).level.xp).toBeGreaterThanOrEqual(xp + second.draws * XP_PER_DRAWING);
    expect(boardOf("p-c", noon).waiting.find((w) => w.id === second.id)).toBeUndefined();
    // what's still waiting at midnight turns into XP by itself, and a full pile gets tomorrow's gift as waiting too
    const left = boardOf("p-c", noon);
    const next = boardOf("p-c", tomorrow);
    expect(next.level.xp).toBeGreaterThanOrEqual(left.level.xp + left.waiting.reduce((n, w) => n + w.draws, 0) * XP_PER_DRAWING);
    expect(next.waiting).toContainEqual(expect.objectContaining({ from: "Showed up today", draws: DAILY_GIFT.player }));
    expect(next.held).toBe(DRAWING_CAP);
    expect(logged("p-c").filter((l) => l.what === "converted").some((l) => l.auto)).toBe(true);
  });

  it("moves a guest's drawings and XP to the account they sign in as", () => {
    countMatch("guest-z", "m-1", facts({ kos: 30 }), noon);
    const g = boardOf("guest-z", noon);
    const before = boardOf("p-d", noon);
    moveBounties("guest-z", "p-d", noon);
    // the guest's XP can reach the account a level, which pays drawings too
    expect(boardOf("p-d", noon).held).toBeGreaterThanOrEqual(before.held + g.held);
    expect(boardOf("p-d", noon).level.xp).toBeGreaterThanOrEqual(before.level.xp + g.level.xp);
  });

  it("climbs levels past the table at a steady step", () => {
    const last = LEVELS[LEVELS.length - 1].xp;
    expect(levelOf(last).level).toBe(LEVELS.length + 1);
    expect(levelOf(last + AFTER_LAST.xp)).toMatchObject({ level: LEVELS.length + 2, from: last + AFTER_LAST.xp, to: last + 2 * AFTER_LAST.xp, next: AFTER_LAST.reward });
  });
});

describe("the day", () => {
  it("starts at midnight Central, through a DST change", () => {
    expect(dayOf(Date.parse("2026-12-06T05:59:00Z"))).toMatchObject({ key: "2026-12-05", end: Date.parse("2026-12-06T06:00:00Z") });
    expect(dayOf(Date.parse("2026-03-08T12:00:00Z"))).toEqual({ key: "2026-03-08", start: Date.parse("2026-03-08T06:00:00Z"), end: Date.parse("2026-03-09T05:00:00Z") });
  });
});
