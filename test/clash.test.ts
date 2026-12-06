import { beforeAll, describe, expect, it } from "vitest";
import { createMatch, step } from "../shared/sim";
import { B, EMPTY_INPUT, type InputFrame } from "../shared/input";
import { C } from "../shared/config";
import type { GameEvent } from "../shared/types";
import { loadAllHouse } from "./house";

beforeAll(loadAllHouse);
const press = (b: number): InputFrame => ({ ...EMPTY_INPUT, b });

/** Two LAMPJACKs `gap` apart facing each other, pressing `pa` and `pb` on the first frame; every event for `frames`. */
function exchange(gap: number, pa: number, pb: number, opts: { teams?: boolean; frames?: number } = {}) {
  const s = createMatch({ stage: "proving", players: [{ fighter: "lampjack", team: 0 }, { fighter: "lampjack", team: 0 }], rules: { teams: !!opts.teams }, seed: 5 });
  const [a, b] = s.fighters;
  a.x = 0; b.x = gap; a.facing = 1; b.facing = -1;
  const events: GameEvent[] = [];
  for (let i = 0; i < (opts.frames ?? 30); i++) {
    step(s, i === 0 ? [press(pa), press(pb)] : [EMPTY_INPUT, EMPTY_INPUT]);
    events.push(...s.events);
    s.events.length = 0;
  }
  return { s, a, b, events };
}

describe("clashing", () => {
  it("two attacks that meet cancel: nobody is hurt, both freeze a beat, then bounce apart", () => {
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
    expect(exchange(200, B.ATTACK, B.ATTACK).events.filter((e) => e.t === "clash")).toHaveLength(1);
    const far = exchange(600, B.ATTACK, B.ATTACK);
    expect(far.events.some((e) => e.t === "clash")).toBe(false);
  });

  it("an attack into someone who isn't attacking still hits", () => {
    const { b, events } = exchange(90, B.ATTACK, 0);
    expect(events.some((e) => e.t === "clash")).toBe(false);
    expect(events.some((e) => e.t === "hit")).toBe(true);
    expect(b.percent).toBeGreaterThan(0);
  });

  it("teammates' attacks pass through each other, and specials never clash", () => {
    expect(exchange(200, B.ATTACK, B.ATTACK, { teams: true }).events.some((e) => e.t === "clash")).toBe(false);
    expect(exchange(200, B.SPECIAL, B.ATTACK, { frames: 60 }).events.some((e) => e.t === "clash")).toBe(false);
  });
});
