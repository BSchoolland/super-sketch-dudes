import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { boardOf, checkLevels, checkPool, claimWaiting, convertWaiting, countMatch, countSave, dayOf, deal, factsOf, heldOf, levelOf, loadBounties, mapsHeldOf, moveBounties, refillDrawings, seeMapNudge, spendDrawing, spendMap } from "../server/bounties";
import { AFTER_LAST, BOUNTY_POOL, BOUNTY_RULES, DAILY_GIFT, DRAWING_CAP, LEVELS, MAP_CAP, XP_PER_DRAWING, XP_PER_MAP } from "../server/progression";
import { progressOf, type BountyDef, type BountyGoal, type MatchFacts, type MatchReport } from "../shared/bounties";

const facts = (over: Partial<MatchFacts> = {}): MatchFacts => ({ won: true, kos: 2, using: "house", community: false, fighters: 2, stage: "proving", playerMap: false, ...over });
const sum = (d: BountyDef[], k: "draws" | "maps") => d.reduce((n, b) => n + (b.reward[k] ?? 0), 0);

describe("the pool and the levels in server/progression.ts", () => {
  it("can be dealt, and every deal pays within both ranges: 2 map generations a day", () => {
    expect(() => checkPool(BOUNTY_POOL, BOUNTY_RULES)).not.toThrow();
    expect(() => checkLevels(LEVELS, AFTER_LAST)).not.toThrow();
    let seed = 1;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const mapDays = [0, 0, 0];
    for (let i = 0; i < 2000; i++) {
      const d = deal(BOUNTY_POOL, BOUNTY_RULES, random, { map: i % 2 === 0 });
      expect(sum(d, "draws")).toBeGreaterThanOrEqual(BOUNTY_RULES.drawRange[0]);
      expect(sum(d, "draws")).toBeLessThanOrEqual(BOUNTY_RULES.drawRange[1]);
      mapDays[sum(d, "maps")]++;
      expect(new Set(d.map((b) => b.id)).size).toBe(d.length);
      // a bounty that needs a map of your own is dealt only to someone with one
      if (i % 2) expect(d.some((b) => b.needs)).toBe(false);
    }
    expect(mapDays).toEqual([0, 0, 2000]);
  });
  it("pays map generations from bounties alone: no level does", () => {
    expect([...LEVELS.map((l) => l.reward), AFTER_LAST.reward].some((r) => "maps" in r)).toBe(false);
    expect(() => checkLevels([{ xp: 50, reward: { maps: 1 } }], AFTER_LAST)).toThrow(/only bounties/);
  });
  it("refuses a pool that can't be dealt", () => {
    expect(() => checkPool(BOUNTY_POOL.filter((b) => b.tier !== "hard"), BOUNTY_RULES)).toThrow(/hard/);
    expect(() => checkPool([...BOUNTY_POOL, BOUNTY_POOL[0]], BOUNTY_RULES)).toThrow(/twice/);
    expect(() => checkPool(BOUNTY_POOL, { ...BOUNTY_RULES, drawRange: [90, 99] })).toThrow(/characters/);
    expect(() => checkPool(BOUNTY_POOL.map(({ reward: { maps: _, ...reward }, ...b }) => ({ ...b, reward })), BOUNTY_RULES)).toThrow(/map generations/);
    expect(() => checkLevels([{ xp: 50, reward: { draws: 1 } }, { xp: 40, reward: { draws: 1 } }], AFTER_LAST)).toThrow(/level 3/);
  });
});

describe("a goal", () => {
  const match = (over: Partial<MatchFacts> = {}) => ({ kind: "match" as const, facts: facts(over) });
  const by = (goal: BountyGoal, e: Parameters<typeof progressOf>[1], seen?: string[]) => progressOf(goal, e, seen).by;
  it("counts only the battles it asks about, whatever kind they were", () => {
    expect(by({ count: 3, of: "play" }, match())).toBe(1);
    expect(by({ count: 3, of: "ko" }, match({ kos: 4 }))).toBe(4);
    expect(by({ count: 3, of: "win" }, match({ won: false }))).toBe(0);
    expect(by({ count: 1, of: "play", using: "own" }, match({ using: "community" }))).toBe(0);
    expect(by({ count: 1, of: "play", using: "own" }, match({ using: "own" }))).toBe(1);
    expect(by({ count: 1, of: "play", featuring: "community" }, match())).toBe(0);
    expect(by({ count: 1, of: "play", featuring: "community" }, match({ community: true }))).toBe(1);
    expect(by({ count: 1, of: "play", fighters: 4 }, match({ fighters: 3 }))).toBe(0);
    expect(by({ count: 1, of: "play", fighters: 4 }, match({ fighters: 4 }))).toBe(1);
    expect(by({ count: 1, of: "play", on: "player-map" }, match())).toBe(0);
    expect(by({ count: 1, of: "play", on: "player-map" }, match({ playerMap: true }))).toBe(1);
  });
  it("counts different stages, and different saved characters, once each", () => {
    expect(progressOf({ count: 2, of: "stages" }, match({ stage: "moon" }))).toEqual({ by: 1, saw: "moon" });
    expect(by({ count: 2, of: "stages" }, match({ stage: "moon" }), ["moon"])).toBe(0);
    expect(progressOf({ count: 1, of: "save" }, { kind: "save", character: "gen-a" })).toEqual({ by: 1, saw: "gen-a" });
    expect(by({ count: 1, of: "save" }, { kind: "save", character: "gen-a" }, ["gen-a"])).toBe(0);
    expect(by({ count: 1, of: "save" }, match())).toBe(0);
    expect(by({ count: 1, of: "play" }, { kind: "save", character: "gen-a" })).toBe(0);
  });
});

describe("a reported match", () => {
  const report = (over: Partial<MatchReport> = {}): MatchReport => ({
    trace: "l-x", kind: "online", slot: 0, winner: 0, teams: false, frames: 3600, stage: "fmap-0123456789",
    slots: [{ fighter: "mine", cpu: false, team: null, kos: 2 }, { fighter: "theirs", cpu: false, team: null, kos: 0 }, { fighter: "rocket", cpu: true, team: null, kos: 1 }], ...over,
  });
  const owners = (f: string) => (f === "mine" ? "p1" : f === "theirs" ? "p2" : null);
  const maps = (stage: string) => stage === "fmap-0123456789";
  it("is read from the player's side, the same whatever kind of battle", () => {
    expect(factsOf("p1", report(), owners, maps)).toEqual({ won: true, kos: 2, using: "own", community: true, fighters: 3, stage: "fmap-0123456789", playerMap: true });
    expect(factsOf("p1", report({ kind: "local" }), owners, maps)).toEqual(factsOf("p1", report(), owners, maps));
    expect(factsOf("p1", report({ winner: 1 }), owners, maps)).toMatchObject({ won: false });
    expect(factsOf("p2", report({ slot: 1 }), owners, maps)).toMatchObject({ using: "own", community: true });
    expect(factsOf("p1", report({ stage: "moon", slots: [{ fighter: "mine", cpu: false, team: null, kos: 0 }, { fighter: "mine", cpu: true, team: null, kos: 0 }] }), owners, maps)).toMatchObject({ community: false, fighters: 1, playerMap: false });
  });
  it("counts a team's win for everyone on it", () => {
    const teams = report({ teams: true, winner: 1, slots: [{ fighter: "mine", cpu: false, team: 1, kos: 0 }, { fighter: "rocket", cpu: true, team: 1, kos: 2 }, { fighter: "theirs", cpu: false, team: 0, kos: 1 }] });
    expect(factsOf("p1", teams, owners, maps)).toMatchObject({ won: true, community: true });
  });
  it("counts a free-for-all whose slots still carry the room's teams (VS BOTS with teams off)", () => {
    const ffa = report({ teams: false, slots: [{ fighter: "mine", cpu: false, team: 0, kos: 3 }, { fighter: "woodstove", cpu: true, team: 0, kos: 1 }] });
    expect(factsOf("p1", ffa, owners, maps)).toMatchObject({ won: true, kos: 3, using: "own" });
  });
  it("doesn't count a CPU's slot, a match too short, or one with nobody to fight", () => {
    expect(factsOf("p1", report({ slot: 2 }), owners, maps)).toMatch(/slot/);
    expect(factsOf("p1", report({ frames: 100 }), owners, maps)).toMatch(/short/);
    expect(factsOf("p1", report({ teams: true, slots: [{ fighter: "mine", cpu: false, team: 0, kos: 0 }, { fighter: "rocket", cpu: true, team: 0, kos: 0 }] }), owners, maps)).toMatch(/nobody/);
  });
});

describe("a player's drawings, bounties and levels", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bounties-"));
  loadBounties(dir, { devLogin: false });
  const noon = Date.parse("2026-12-06T18:00:00Z"), tomorrow = noon + 86_400_000;
  const big = facts({ kos: 30, using: "own", community: true, fighters: 4 });
  const logged = (player: string) => fs.readFileSync(path.join(dir, "bounties.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.player === player);

  it("gives the day's drawings and deals the bounties at the first look of the day, once", () => {
    const first = boardOf("p-a", noon);
    expect(first).toMatchObject({ held: DAILY_GIFT.player, cap: DRAWING_CAP, gift: DAILY_GIFT.player, maps: 0, mapCap: MAP_CAP, mapsUnlimited: false, waiting: [] });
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
    const pays = [1, 2, 3, 4, 5].map((i) => {
      const pay = countMatch("p-b", `m-${i}`, { ...big, stage: `stage-${i}` }, noon);
      if (typeof pay === "string") throw new Error(pay);
      return pay;
    });
    expect(pays[0].xp).toBeGreaterThanOrEqual(25);
    // five battles on five stages, winning with your own character among four: something dealt is done by then
    expect(pays.flatMap((p) => p.bounties).length).toBeGreaterThan(0);
    expect(heldOf("p-b", noon)).toBe(DAILY_GIFT.player + pays.reduce((n, p) => n + p.draws, 0));
    expect(countMatch("p-b", "m-1", facts(), noon)).toBe("already counted");
    const levels = pays.flatMap((p) => p.levels.map((l) => l.level));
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
    expect(boardOf("p-c", noon).level.xp).toBeGreaterThanOrEqual(xp + second.draws * XP_PER_DRAWING + second.maps * XP_PER_MAP);
    expect(boardOf("p-c", noon).waiting.find((w) => w.id === second.id)).toBeUndefined();
    // what's still waiting at midnight turns into XP by itself, and a full pile gets tomorrow's gift as waiting too
    const left = boardOf("p-c", noon);
    const next = boardOf("p-c", tomorrow);
    expect(next.level.xp).toBeGreaterThanOrEqual(left.level.xp + left.waiting.reduce((n, w) => n + w.draws * XP_PER_DRAWING + w.maps * XP_PER_MAP, 0));
    expect(next.waiting).toContainEqual(expect.objectContaining({ from: "Showed up today", draws: DAILY_GIFT.player, maps: 0 }));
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

  it("pays map generations from bounties, holds at most MAP_CAP, and the rest waits like drawings", () => {
    // a day whose deal pays maps on every finished bounty: easy to finish, and past the cap
    const p = "p-maps";
    expect(mapsHeldOf(p, noon)).toBe(0);
    let maps = 0;
    for (let i = 0; i < 30 && maps < MAP_CAP + 1; i++) {
      const pay = countMatch(p, `m-${i}`, facts({ kos: 30, using: "own", community: true, fighters: 4, stage: `s${i}` }), noon);
      if (typeof pay === "string") throw new Error(pay);
      maps += pay.maps + pay.waiting.maps;
      expect(pay.maps + pay.waiting.maps).toBe(pay.bounties.reduce((n, b) => n + (b.reward.maps ?? 0), 0));
    }
    const dealt = boardOf(p, noon).cards.filter((c) => c.done).reduce((n, c) => n + (c.reward.maps ?? 0), 0);
    expect(maps).toBe(dealt);
    expect(dealt).toBeGreaterThanOrEqual(BOUNTY_RULES.mapRange[0]);
    expect(dealt).toBeLessThanOrEqual(BOUNTY_RULES.mapRange[1]);
    expect(spendMap(p, noon)).toBe(true);
    expect(mapsHeldOf(p, noon)).toBe(dealt - 1);
    expect(spendMap(p, noon)).toBe(dealt > 1);
    expect(spendMap(p, noon)).toBe(false);
    expect(mapsHeldOf(p, noon)).toBe(0);
  });

  it("past MAP_CAP, a map generation waits: CLAIM once there's room, or XP", () => {
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "bounties-cap-"));
    const day = dayOf(noon).key;
    const card = (id: string) => ({ id, progress: 0, done: false });
    fs.writeFileSync(path.join(dir2, "bounties.json"), JSON.stringify({ "p-full": { day, cards: [card("stages-7"), card("own-win-6"), card("play-2")], held: 0, maps: MAP_CAP, waiting: [], xp: 0, matches: [], seq: 0 } }));
    loadBounties(dir2, { devLogin: false });
    let pay;
    for (let i = 0; i < 7; i++) pay = countMatch("p-full", `m-${i}`, facts({ using: "own", stage: `stage-${i}` }), noon);
    if (typeof pay !== "object" || !pay) throw new Error(String(pay));
    const b = boardOf("p-full", noon);
    expect(b.maps).toBe(MAP_CAP);
    const waiting = b.waiting.filter((w) => w.maps);
    expect(waiting.map((w) => [w.from, w.maps])).toEqual([["Win 6 battles with characters you drew", 1], ["Battle on 7 different stages", 1]]);
    expect(claimWaiting("p-full", waiting[0].id, noon)).toMatch(/map generations/);
    spendMap("p-full", noon);
    expect(claimWaiting("p-full", waiting[0].id, noon)).toBeNull();
    expect(boardOf("p-full", noon).maps).toBe(MAP_CAP);
    const xp = boardOf("p-full", noon).level.xp;
    expect(convertWaiting("p-full", waiting[1].id, noon)).toBeNull();
    expect(boardOf("p-full", noon).level.xp).toBeGreaterThanOrEqual(xp + XP_PER_MAP);
    loadBounties(dir, { devLogin: false });
  });

  it("counts a saved character toward a save bounty, once per character", () => {
    const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), "bounties-save-"));
    fs.writeFileSync(path.join(dir3, "bounties.json"), JSON.stringify({ "p-s": { day: dayOf(noon).key, cards: [{ id: "save-1", progress: 0, done: false }, { id: "stages-3", progress: 0, done: false }], held: 0, maps: 0, waiting: [], xp: 0, matches: [], seq: 0 } }));
    loadBounties(dir3, { devLogin: false });
    expect(countSave("p-s", "gen-a", noon).bounties.map((b) => b.id)).toEqual(["save-1"]);
    expect(heldOf("p-s", noon)).toBe(1);
    countMatch("p-s", "m-1", facts({ stage: "moon" }), noon);
    countMatch("p-s", "m-2", facts({ stage: "moon" }), noon);
    expect(boardOf("p-s", noon).cards.find((c) => c.id === "stages-3")).toMatchObject({ progress: 1, done: false });
    countMatch("p-s", "m-3", facts({ stage: "snow" }), noon);
    expect(boardOf("p-s", noon).cards.find((c) => c.id === "stages-3")).toMatchObject({ progress: 2, done: false });
    countMatch("p-s", "m-4", facts({ stage: "gym" }), noon);
    expect(boardOf("p-s", noon).cards.find((c) => c.id === "stages-3")).toMatchObject({ progress: 3, done: true });
    loadBounties(dir, { devLogin: false });
  });

  it("lets a guest earn map generations and spend them like anyone", () => {
    const g = "guest-earner";
    for (let i = 0; i < 12; i++) countMatch(g, `m-${i}`, facts({ kos: 30, using: "own", community: true, fighters: 4, stage: `s${i}` }), noon);
    const earned = boardOf(g, noon).maps;
    expect(earned).toBeGreaterThanOrEqual(BOUNTY_RULES.mapRange[0]);
    expect(boardOf(g, noon).mapsUnlimited).toBe(false);
    for (let i = 0; i < earned; i++) expect(spendMap(g, noon)).toBe(true);
    expect(spendMap(g, noon)).toBe(false);
  });

  it("takes a guest's map generations along when they sign in", () => {
    const dir4 = fs.mkdtempSync(path.join(os.tmpdir(), "bounties-move-"));
    const day = dayOf(noon).key;
    fs.writeFileSync(path.join(dir4, "bounties.json"), JSON.stringify({
      "guest-m": { day, cards: [], held: 1, maps: 2, waiting: [{ id: "w1", from: "Battle on 4 different stages", draws: 0, maps: 1 }], xp: 40, matches: [], seq: 1 },
      "p-m": { day, cards: [], held: 3, maps: 2, waiting: [], xp: 0, matches: [], seq: 0 },
    }));
    loadBounties(dir4, { devLogin: false });
    moveBounties("guest-m", "p-m", noon);
    const b = boardOf("p-m", noon);
    expect(b).toMatchObject({ held: 4, maps: MAP_CAP });
    expect(b.waiting.map((w) => [w.from, w.draws, w.maps])).toEqual([["Battle on 4 different stages", 0, 1], ["What you had as a guest", 0, 1]]);
    expect(b.level.xp).toBe(40);
    loadBounties(dir, { devLogin: false });
  });

  it("nudges a player holding a map generation once, until they see it or spend one, across days", () => {
    const dir6 = fs.mkdtempSync(path.join(os.tmpdir(), "bounties-nudge-"));
    const day = dayOf(noon).key;
    fs.writeFileSync(path.join(dir6, "bounties.json"), JSON.stringify({
      "p-none": { day, cards: [], held: 0, maps: 0, waiting: [], xp: 0, matches: [], seq: 0 },
      "p-seen": { day, cards: [], held: 0, maps: 1, waiting: [], xp: 0, matches: [], seq: 0 },
      "p-spent": { day, cards: [], held: 0, maps: 2, waiting: [], xp: 0, matches: [], seq: 0 },
    }));
    loadBounties(dir6, { devLogin: false });
    expect(boardOf("p-none", noon).mapNudge).toBe(false);
    expect(boardOf("p-seen", noon).mapNudge).toBe(true);
    seeMapNudge("p-seen", noon);
    expect(boardOf("p-seen", noon).mapNudge).toBe(false);
    expect(boardOf("p-seen", noon + 86_400_000).mapNudge).toBe(false);
    expect(spendMap("p-spent", noon)).toBe(true);
    expect(boardOf("p-spent", noon).mapNudge).toBe(false);
    loadBounties(dir6, { devLogin: false });
    expect(boardOf("p-seen", noon + 86_400_000).mapNudge).toBe(false);
    loadBounties(dir, { devLogin: false });
  });

  it("reads a board kept before map generations", () => {
    const dir5 = fs.mkdtempSync(path.join(os.tmpdir(), "bounties-old-"));
    fs.writeFileSync(path.join(dir5, "bounties.json"), JSON.stringify({ "p-old": { day: dayOf(noon).key, cards: [], held: 15, waiting: [{ id: "w1", from: "Level 4", draws: 2 }], xp: 400, matches: [], seq: 1 } }));
    loadBounties(dir5, { devLogin: false });
    expect(boardOf("p-old", noon)).toMatchObject({ held: 15, maps: 0, waiting: [{ id: "w1", draws: 2, maps: 0 }] });
    loadBounties(dir, { devLogin: false });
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
