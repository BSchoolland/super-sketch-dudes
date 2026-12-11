import { beforeAll, describe, expect, it } from "vitest";
import { createMatch, hashState, step } from "../shared/sim";
import { platformMotion } from "../shared/physics";
import { registerStage } from "../shared/stages/index";
import { cpuInput } from "../shared/cpu";
import { EMPTY_INPUT } from "../shared/input";
import { roster } from "../shared/fighters/index";
import { loadAllHouse } from "./house";
import { FLOOR, spawnsOn, testStage, type TestSpawn } from "./arena";

beforeAll(loadAllHouse);

const ID = "test-platforms";
/** FLOOR, a block off to the right, a still platform, one going back and forth and one orbiting. */
function stage(spawns?: TestSpawn[]) {
  return testStage(ID, [
    FLOOR,
    { kind: "terrain", x: 700, y: -120, w: 300, h: 200 },
    { kind: "platform", x: -200, y: -180, w: 200 },
    { kind: "platform", x: 100, y: -300, w: 160, motion: { kind: "line", dx: 300, dy: -200, period: 300, phase: 0 } },
    { kind: "platform", x: -500, y: -400, w: 120, motion: { kind: "orbit", cx: -500, cy: -400, rx: 200, ry: 200, period: 600, phase: 100 } },
  ], spawns);
}
const two = { stage: ID, players: [{ fighter: "lampjack" }, { fighter: "lampjack" }] };

describe("platform motion", () => {
  it("a line eases out to its far end and back over one period", () => {
    const p = { x1: 0, x2: 100, y: 0, motion: { kind: "line" as const, dx: 300, dy: -200, period: 300, phase: 0 } };
    expect(platformMotion(p, 0)).toEqual({ dx: 0, dy: 0 });
    expect(platformMotion(p, 150).dx).toBeCloseTo(300, 3);
    expect(platformMotion(p, 150).dy).toBeCloseTo(-200, 3);
    expect(platformMotion(p, 300).dx).toBeCloseTo(0, 3);
    expect(platformMotion(p, 75).dx).toBeCloseTo(150, 3);
  });
});

describe("a match among moving platforms", () => {
  it("runs deterministically with CPUs", () => {
    registerStage(stage());
    const cfg = { ...two, seed: 11 };
    const a = createMatch(cfg), b = createMatch(cfg);
    expect(a.fighters.every((f) => f.grounded && f.platform === 0)).toBe(true);
    for (let i = 0; i < 900; i++) {
      step(a, [cpuInput(a, 0, 5), cpuInput(a, 1, 5)]);
      step(b, [cpuInput(b, 0, 5), cpuInput(b, 1, 5)]);
      a.events.length = 0; b.events.length = 0;
    }
    expect(hashState(a)).toBe(hashState(b));
    expect(a.platOffsets[4]).not.toEqual({ dx: 0, dy: 0 });
  });
  it("a spawn over nothing starts airborne; a spawn on a platform stands on it", () => {
    const spawns = spawnsOn(FLOOR);
    spawns[0] = { x: -100, y: -180, facing: 1 };
    spawns[1] = { x: 3000, y: -900, facing: -1 };
    registerStage(stage(spawns));
    const s = createMatch({ ...two, seed: 1 });
    expect(s.fighters[0].grounded).toBe(true);
    expect(s.fighters[0].platform).toBe(2);
    expect(s.fighters[1].grounded).toBe(false);
  });
  it("a runner stops at the wall of a pillar standing on the floor instead of walking into it", () => {
    registerStage(testStage(ID, [FLOOR, { kind: "terrain", x: 200, y: -300, w: 200, h: 300 }]));
    const s = createMatch({ ...two, seed: 1 });
    const f = s.fighters[0];
    f.x = -300; s.fighters[1].x = -500;
    for (let i = 0; i < 150; i++) step(s, [{ ...EMPTY_INPUT, x: 100 }, EMPTY_INPUT]);
    const halfW = roster.lampjack.stats.width / 2;
    expect(f.grounded).toBe(true);
    expect(f.x).toBeGreaterThan(100);
    expect(f.x).toBeLessThanOrEqual(200 - halfW + 0.01);
  });
});

describe("registerStage", () => {
  it("refuses a stage named like a shipped one", () => {
    expect(() => registerStage({ ...stage(), id: "rooftops" })).toThrow(/built in/);
  });
});
