import { beforeAll, describe, expect, it } from "vitest";
import { createMatch, step } from "../shared/sim";
import { B, EMPTY_INPUT, type InputFrame } from "../shared/input";
import { C } from "../shared/config";
import type { GameEvent } from "../shared/types";
import { loadAllHouse } from "./house";

beforeAll(loadAllHouse);
const press = (b: number): InputFrame => ({ ...EMPTY_INPUT, b });

/**
 * Two LAMPJACKs `gap` apart facing each other; `a` sends `ia` on the first frame and `b` sends `ib` on frame `bAt`
 * (`air` lifts both off the stage first). Every event for `frames`.
 */
function exchange(gap: number, ia: InputFrame, ib: InputFrame, opts: { teams?: boolean; frames?: number; bAt?: number; air?: boolean } = {}) {
  const s = createMatch({ stage: "proving", players: [{ fighter: "lampjack", team: 0 }, { fighter: "lampjack", team: 0 }], rules: { teams: !!opts.teams }, seed: 5 });
  const [a, b] = s.fighters;
  a.x = 0; b.x = gap; a.facing = 1; b.facing = -1;
  if (opts.air) for (const f of [a, b]) { f.y -= 300; f.grounded = false; f.action = "air"; }
  const events: GameEvent[] = [];
  for (let i = 0; i < (opts.frames ?? 30); i++) {
    step(s, [i === 0 ? ia : EMPTY_INPUT, i === (opts.bAt ?? 0) ? ib : EMPTY_INPUT]);
    events.push(...s.events);
    s.events.length = 0;
  }
  return { s, a, b, events };
}

describe("clashing", () => {
  it("two attacks close in damage cancel: nobody is hurt, both freeze a beat, then bounce apart", () => {
    const s = createMatch({ stage: "proving", players: [{ fighter: "lampjack" }, { fighter: "lampjack" }], seed: 5 });
    const [a, b] = s.fighters;
    a.x = 0; b.x = 200; a.facing = 1; b.facing = -1;
    let clashAt = -1;
    for (let i = 0; i < 12 && clashAt < 0; i++) {
      step(s, i === 0 ? [press(B.ATTACK), press(B.ATTACK)] : [EMPTY_INPUT, EMPTY_INPUT]);
      if (s.events.some((e) => e.t === "clash")) clashAt = i;
      s.events.length = 0;
    }
    expect(clashAt).toBeGreaterThan(0);
    expect([a.action, b.action]).toEqual(["idle", "idle"]);
    expect([a.hitlag, b.hitlag]).toEqual([C.CLASH_HITLAG, C.CLASH_HITLAG]);
    expect([a.percent, b.percent]).toEqual([0, 0]);
    for (let i = 0; i < C.CLASH_HITLAG + 3; i++) step(s, [EMPTY_INPUT, EMPTY_INPUT]);
    expect(a.x).toBeLessThan(0);
    expect(b.x).toBeGreaterThan(200);
  });

  it("happens once per exchange, and only when the hitboxes actually meet", () => {
    expect(exchange(200, press(B.ATTACK), press(B.ATTACK)).events.filter((e) => e.t === "clash")).toHaveLength(1);
    const far = exchange(600, press(B.ATTACK), press(B.ATTACK));
    expect(far.events.some((e) => e.t === "clash")).toBe(false);
  });

  it("an attack more than CLASH_WINDOW stronger wins: the weaker one is cancelled and the stronger one lands", () => {
    // a's forward smash meets b's jab mid-swing
    const { a, b, events } = exchange(200, { ...EMPTY_INPUT, cx: 100 }, press(B.ATTACK), { bAt: 8, frames: 40 });
    const clash = events.findIndex((e) => e.t === "clash");
    expect(clash).toBeGreaterThanOrEqual(0);
    const hits = events.filter((e) => e.t === "hit");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ attacker: a.slot, victim: b.slot });
    expect(hits[0].damage).toBeGreaterThan(C.CLASH_WINDOW);
    expect(a.percent).toBe(0);
  });

  it("aerials never clash: two attacks in the air trade hits", () => {
    const { a, b, events } = exchange(150, press(B.ATTACK), press(B.ATTACK), { air: true });
    expect(events.some((e) => e.t === "clash")).toBe(false);
    expect(a.percent).toBeGreaterThan(0);
    expect(b.percent).toBeGreaterThan(0);
  });

  it("an attack into someone who isn't attacking still hits", () => {
    const { b, events } = exchange(90, press(B.ATTACK), EMPTY_INPUT);
    expect(events.some((e) => e.t === "clash")).toBe(false);
    expect(events.some((e) => e.t === "hit")).toBe(true);
    expect(b.percent).toBeGreaterThan(0);
  });

  it("teammates' attacks pass through each other, and specials never clash", () => {
    expect(exchange(200, press(B.ATTACK), press(B.ATTACK), { teams: true }).events.some((e) => e.t === "clash")).toBe(false);
    expect(exchange(200, press(B.SPECIAL), press(B.ATTACK), { frames: 60 }).events.some((e) => e.t === "clash")).toBe(false);
  });
});
