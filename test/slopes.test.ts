import { beforeAll, describe, expect, it } from "vitest";
import { cloneState, createMatch, hashState, stageOf, step, type MatchConfig } from "../shared/sim";
import { B, EMPTY_INPUT, type InputFrame } from "../shared/input";
import { roster } from "../shared/fighters/index";
import { cpuInput } from "../shared/cpu";
import { checkTop, FLOOR_GRADE, gradeAt, topAt, walkRun, walkRuns } from "../shared/ground";
import { surfaces, route, legs, surfaceOn } from "../shared/nav";
import { groundY, stepProjectiles } from "../shared/physics";
import type { State } from "../shared/types";
import { registerStage, stageList, stages } from "../shared/stages/index";
import { loadMapDir } from "../shared/gen/map-files";
import { loadAllHouse } from "./house";
import { testStage, type TestBlock, type TestPiece } from "./arena";

let landingAt: (dir: number) => { x: number; y: number };
beforeAll(async () => {
  await loadAllHouse();
  // Sky Island is a made map: its exemplar bundle, the same files the game and the character generator read
  const sky = await loadMapDir(new URL("../client/public/maps/skyisland", import.meta.url).pathname, "skyisland");
  landingAt = sky.shared.landingAt as typeof landingAt;
  for (const id of ["desert", "island", "overpass", "skyline"]) await loadMapDir(new URL(`../client/public/maps/${id}`, import.meta.url).pathname, id);
});

const ID = "test-slopes";
/** The ground of a stage made of `pieces`: its first block. */
const groundOf = (pieces: TestPiece[]) => testStage(ID, pieces).platforms[0];
/** A match on a stage made of `pieces` (the first is the ground); fighter 0 standing at `x`, fighter 1 parked out of the way. */
function arena(pieces: TestPiece[], x: number, park = -100000): State {
  const ground = groundOf(pieces);
  const at = { x: pieces[0].x + 40, y: topAt(ground, pieces[0].x + 40) };
  registerStage(testStage(ID, pieces, ([1, -1, 1, -1] as const).map((facing) => ({ ...at, facing }))));
  const cfg: MatchConfig = { stage: ID, players: [{ fighter: "lampjack" }, { fighter: "lampjack" }], seed: 1 };
  const s = createMatch(cfg);
  const f = s.fighters[0];
  f.x = x; f.y = topAt(ground, x);
  if (park > -100000) s.fighters[1].x = park;
  else { s.fighters[1].stocks = 0; s.fighters[1].action = "dead"; }
  return s;
}
const inp = (p: Partial<InputFrame>): InputFrame => ({ ...EMPTY_INPUT, ...p });
const run = (s: State, frames: number, input: InputFrame, watch?: (f: State["fighters"][0]) => void) => { for (let i = 0; i < frames; i++) { s.events.length = 0; step(s, [input, EMPTY_INPUT]); watch?.(s.fighters[0]); } };

/** A hill: flat, up 30° to a plateau, down 30° and flat again, on a 2400-wide block. */
const HILL: TestBlock = { kind: "terrain", x: -1200, y: 0, w: 2400, h: 600, top: [[0, 0], [700, 0], [1000, -173], [1400, -173], [1700, 0], [2400, 0]] };

describe("ground geometry", () => {
  const p = groundOf([HILL]);
  it("tops interpolate between points and clamp at the ends", () => {
    expect(topAt(p, -1200)).toBe(0);
    expect(topAt(p, -350)).toBeCloseTo(-86.5, 5);
    expect(topAt(p, 0)).toBe(-173);
    expect(topAt(p, 5000)).toBe(0);
    expect(p.y).toBe(-173);
  });
  it("grade at a bend is the side you're heading", () => {
    expect(gradeAt(p, -500, 1)).toBeCloseTo(-173 / 300, 6);
    expect(gradeAt(p, -500, -1)).toBe(0);
  });
  it("a wall too steep to stand on splits the top into walkable runs", () => {
    const cliff = groundOf([{ kind: "terrain", x: 0, y: 0, w: 1000, h: 500, top: [[0, 0], [400, 0], [420, -200], [1000, -200]] }]);
    expect(walkRuns(cliff)).toEqual([{ x1: 0, x2: 400 }, { x1: 420, x2: 1000 }]);
    expect(walkRun(cliff, 100)).toMatchObject({ x2: 400, wallR: true });
    expect(walkRun(cliff, 700)).toMatchObject({ x1: 420, wallL: false });
    expect(200 / 20).toBeGreaterThan(FLOOR_GRADE);
  });
  it("stages check their sloped tops", () => {
    expect(checkTop(groundOf([{ ...HILL, top: [[0, 0], [10, 700]] }])).join(" ")).toMatch(/run from x1 to x2/);
    expect(checkTop(groundOf([{ ...HILL, top: [[0, 0], [700, 0], [600, -10], [2400, 0]] }])).join(" ")).toMatch(/left to right/);
    expect(checkTop(groundOf([HILL]))).toEqual([]);
  });
});

describe("walking on slopes", () => {
  it("walks up and over a hill without leaving the ground, feet on the surface all the way", () => {
    const s = arena([HILL], -800);
    const f = s.fighters[0];
    let air = 0, off = 0;
    run(s, 240, inp({ x: 100 }), (g) => { if (!g.grounded) air++; off = Math.max(off, Math.abs(g.y - topAt(groundOf([HILL]), g.x))); });
    expect(f.x).toBeGreaterThan(350);
    expect(air).toBe(0);
    expect(off).toBeLessThan(0.001);
  });
  it("ground speed is along the slope: climbing covers less ground per frame than running flat", () => {
    const flat = arena([HILL], -1100), hill = arena([HILL], -480);
    run(flat, 40, inp({ x: 100 })); run(hill, 40, inp({ x: 100 }));
    const f = flat.fighters[0], h = hill.fighters[0];
    run(flat, 10, inp({ x: 100 })); run(hill, 10, inp({ x: 100 }));
    expect(Math.abs(h.vx)).toBeCloseTo(Math.abs(f.vx), 3);
    // same speed, but on the slope each frame's x step is shortened by cos 30°
    const fx0 = f.x, hx0 = h.x;
    run(flat, 1, inp({ x: 100 })); run(hill, 1, inp({ x: 100 }));
    expect((h.x - hx0) / (f.x - fx0)).toBeCloseTo(300 / Math.sqrt(300 * 300 + 173 * 173), 2);
  });
  it("lands on a slope where its feet cross it, and stands there", () => {
    const s = arena([HILL], -350);
    const f = s.fighters[0];
    f.grounded = false; f.platform = -1; f.action = "air"; f.y = -400; f.vy = 0;
    run(s, 60, EMPTY_INPUT);
    expect(f.grounded).toBe(true);
    expect(f.y).toBeCloseTo(topAt(groundOf([HILL]), f.x), 6);
  });
  it("running up a slope fast and hopping doesn't sink into it", () => {
    const s = arena([HILL], -700);
    const f = s.fighters[0];
    let below = 0;
    const hill = groundOf([HILL]);
    run(s, 20, inp({ x: 100 }));
    run(s, 80, inp({ x: 100, b: B.JUMP }), (g) => { if (g.y > topAt(hill, g.x) + 0.5) below++; });
    expect(below).toBe(0);
  });
  it("a wall too steep to climb stops a walker; a jump gets over it", () => {
    const cliff: TestBlock = { kind: "terrain", x: -600, y: 0, w: 1400, h: 500, top: [[0, 0], [700, 0], [710, -120], [1400, -120]] };
    const s = arena([cliff], -100);
    const f = s.fighters[0];
    run(s, 80, inp({ x: 100 }));
    expect(f.grounded).toBe(true);
    expect(f.x).toBeCloseTo(100, 3);
    run(s, 6, inp({ x: 100, b: B.JUMP }));
    run(s, 100, inp({ x: 100 }));
    expect(f.grounded).toBe(true);
    expect(f.y).toBe(-120);
  });
  it("too steep to stand on: it slides down, never stopping on the face", () => {
    const spire: TestBlock = { kind: "terrain", x: -600, y: 0, w: 1200, h: 500, top: [[0, 0], [500, 0], [600, -300], [700, 0], [1200, 0]] };
    const s = arena([spire], -100);
    const f = s.fighters[0];
    f.grounded = false; f.platform = -1; f.action = "air"; f.x = -30; f.y = -280; f.vy = 0; f.vx = 0;
    run(s, 90, EMPTY_INPUT);
    expect(f.grounded).toBe(true);
    expect(f.y).toBe(0);
    expect(f.x).toBeLessThan(-100);
  });
  it("a tumble off a slope bounces the way the slope faces", () => {
    const ramp: TestBlock = { kind: "terrain", x: -800, y: 0, w: 1600, h: 600, top: [[0, 0], [1600, -800 * 0.5774 * 2]] };
    const s = arena([ramp], 0);
    const f = s.fighters[0];
    const top = topAt(groundOf([ramp]), 0);
    f.grounded = false; f.platform = -1; f.action = "tumble"; f.hitstun = 60; f.frame = 2; f.techWindow = 0; f.x = 0; f.y = top - 30; f.vx = 0; f.vy = 25;
    run(s, 2, EMPTY_INPUT);
    // the slope rises to the right, so a straight drop onto it bounces up and to the left
    expect(f.vy).toBeLessThan(0);
    expect(f.vx).toBeLessThan(-5);
  });
  it("a bouncing shot comes off a slope at its angle", () => {
    const ramp: TestBlock = { kind: "terrain", x: -800, y: 0, w: 1600, h: 600, top: [[0, 0], [1600, -924]] };
    const s = arena([ramp], -700);
    const top = topAt(groundOf([ramp]), 0);
    s.projectiles.push({ id: 1, owner: 0, from: 0, kind: "ball", x: 0, y: top - 5, vx: 0, vy: 10, age: 0, life: 99, facing: 1, hb: { frames: [0, 99], x: 0, y: 0, r: 10, damage: 1, angle: 0, base: 0, growth: 0 }, hitLog: {}, reflected: 0, dead: false, data: { bounce: 3 } } as never);
    const p = s.projectiles[0];
    stepProjectiles(s, testStage(ID, [ramp]));
    expect(p.vy).toBeLessThan(0);
    expect(p.vx).toBeLessThan(0);
  });

  /** A shot with gravity that never stops bouncing, set down on the ground at `x`: what a summoned walker or a rolling spark is. */
  const walker = (s: State, i: number, x: number, g: number): State["projectiles"][0] => {
    s.projectiles = [{ id: 1, owner: 0, from: 0, kind: "walker", x, y: groundY(s, stageOf(s), i, x) - 6, vx: 0, vy: 0, age: 0, life: 9999, facing: 1, hb: { frames: [0, 0], x: 0, y: 0, r: 1, damage: 0, angle: 0, base: 0, growth: 0 }, hitLog: {}, reflected: 0, dead: false, data: { g, bounce: 1e9 } } as never];
    return s.projectiles[0];
  };
  it.each(["desert", "island", "overpass", "skyisland", "skyline"])("a walking or rolling shot stays on the ground of %s", (id) => {
    for (const [g, speed] of [[0.5, 1.6], [0.6, 6.5]]) for (let k = 0; k < 24; k++) {
      const s = createMatch({ stage: id, players: [{ fighter: "lampjack" }, { fighter: "lampjack" }], seed: 1 });
      const ground = stageOf(s).platforms[0];
      const p = walker(s, 0, ground.x1 + (ground.x2 - ground.x1) * (0.1 + 0.8 * ((k * 0.618) % 1)), g);
      let dir = k % 2 ? 1 : -1;
      for (let i = 0; i < 600; i++) {
        if (p.x < ground.x1 + 40) dir = 1;
        if (p.x > ground.x2 - 40) dir = -1;
        p.vx = dir * speed * (1 + k * 0.004);
        stepProjectiles(s, stageOf(s));
        expect(p.y - topAt(ground, p.x), `${id}: speed ${speed}, run ${k}, frame ${i}, x ${p.x}`).toBeLessThan(1e-6);
      }
    }
  });
  it("a rolling shot that starts inside a slope comes out on top of it", () => {
    const ramp: TestBlock = { kind: "terrain", x: -800, y: 0, w: 1600, h: 600, top: [[0, 0], [1600, -500]] };
    const s = arena([ramp], -700);
    const p = walker(s, 0, 0, 0.6);
    p.y += 22; p.vx = 6.5;
    for (let i = 0; i < 40; i++) { stepProjectiles(s, stageOf(s)); expect(p.y - groundY(s, stageOf(s), 0, p.x)).toBeLessThan(1e-6); }
  });
  it("a walking shot that steps past the end of the ground and turns back is on it again", () => {
    const ramp: TestBlock = { kind: "terrain", x: -800, y: 0, w: 1600, h: 600, top: [[0, 0], [1600, 200]] };
    const s = arena([ramp], -700);
    const ground = stageOf(s).platforms[0];
    const p = walker(s, 0, ground.x2 - 1, 0.5);
    p.x = ground.x2 + 1; p.y = topAt(ground, ground.x2) + 0.02;
    for (let i = 0; i < 40; i++) { p.vx = -1.5; if (i === 0) p.vy = -0.5; stepProjectiles(s, stageOf(s)); }
    expect(p.x).toBeLessThan(ground.x2);
    expect(p.y - topAt(ground, p.x)).toBeLessThan(1e-6);
  });
  it("a platform rising under a settled shot lifts it", () => {
    const s = createMatch({ stage: "elevators", players: [{ fighter: "lampjack" }, { fighter: "lampjack" }], seed: 1 });
    const lift = stageOf(s).platforms[1], x = (lift.x1 + lift.x2) / 2;
    const p = walker(s, 1, x, 0.5);
    for (let i = 0; i < lift.motion!.period; i++) {
      s.events.length = 0;
      step(s, [EMPTY_INPUT, EMPTY_INPUT]);
      expect(p.y - groundY(s, stageOf(s), 1, x), `frame ${i}`).toBeLessThan(1e-6);
    }
  });
});

describe("CPUs on slopes", () => {
  it("splits a cliffed top into two surfaces and routes up the cliff with a jump", () => {
    const cliff: TestBlock = { kind: "terrain", x: -600, y: 0, w: 1400, h: 500, top: [[0, 0], [700, 0], [710, -120], [1400, -120]] };
    const s = arena([cliff], -100);
    const st = testStage(ID, [cliff]);
    const surfs = surfaces(s, st);
    expect(surfs).toHaveLength(2);
    const path = route(surfs, surfaceOn(surfs, 0, -100)!, surfaceOn(surfs, 0, 400)!, legs(s.fighters[0], st));
    expect(path?.map((p) => p.id)).toEqual([0, 1]);
  });
  it("a CPU climbs a cliff to reach its target on top", () => {
    const cliff: TestBlock = { kind: "terrain", x: -900, y: 0, w: 1800, h: 500, top: [[0, 0], [900, 0], [910, -150], [1800, -150]] };
    const s = arena([cliff], -500, 500);
    const v = s.fighters[1];
    v.y = -150; v.grounded = true; v.platform = 0; v.action = "idle";
    let up = false;
    for (let i = 0; i < 600 && !up; i++) {
      s.events.length = 0;
      step(s, [cpuInput(s, 0, 5), EMPTY_INPUT]);
      v.x = 500; v.y = -150; v.percent = 0;
      if (s.fighters[0].grounded && s.fighters[0].x > 20) up = true;
    }
    expect(up).toBe(true);
  });
});

describe("Sky Island (a scripted stage)", () => {
  const sky = (seed = 3) => createMatch({ stage: "skyisland", seed, players: ["rocket", "wizard", "woodstove", "slugbert"].map((fighter) => ({ fighter, cpu: 9 })), rules: { stocks: 3, time: 0 } });
  it("plays the same from a clone, stage state and all", () => {
    const a = sky();
    let snap: State | null = null;
    for (let i = 0; i < 3000; i++) { a.events.length = 0; step(a, a.fighters.map((f) => cpuInput(a, f.slot, 5))); if (i === 1499) snap = cloneState(a); }
    const b = snap!;
    for (let i = 1500; i < 3000; i++) { b.events.length = 0; step(b, b.fighters.map((f) => cpuInput(b, f.slot, 5))); }
    expect(hashState(b)).toBe(hashState(a));
    expect(b.stageVars).toEqual(a.stageVars);
  });
  it("chopping the tree drops whoever stands in its branches, and it falls away from the chopper", () => {
    const s = sky();
    for (let i = 0; i < 30; i++) step(s, s.fighters.map(() => EMPTY_INPUT));
    const f = s.fighters[3];
    f.x = -220; f.y = -330; f.vx = 0; f.vy = 0; f.grounded = true; f.platform = 5; f.action = "idle";
    s.stageVars.treeHp = 1;
    const hitter = s.fighters[0];
    hitter.x = -150;
    const stage = stages.skyisland;
    stage.script!.hit!(s, stage, "tree", hitter, { frames: [1, 1], x: 0, y: 0, r: 1, damage: 5, angle: 0, base: 0, growth: 0 }, 1);
    expect(s.stageVars.tree).toBe(1);
    expect(s.stageVars.treeDir).toBe(1);
    step(s, s.fighters.map(() => EMPTY_INPUT));
    expect(f.grounded).toBe(false);
    expect(s.platOffsets[5].off).toBe(true);
  });
  it("a felled tree lands with a blast, is scenery while it lies, then regrows its branches", () => {
    const s = sky();
    s.stageVars.tree = 1; s.stageVars.treeT = s.frame; s.stageVars.treeDir = 1;
    // someone under where the canopy comes down
    const f = s.fighters[2];
    const at = landingAt(1);
    let shook = false, blows = 0;
    for (let i = 0; i < 90; i++) {
      if (s.stageVars.tree === 1) { f.x = at.x; f.y = at.y; f.vx = 0; f.vy = 0; f.grounded = true; f.platform = 0; f.action = "idle"; f.hitlag = 0; f.pending = null; f.invuln = 0; }
      s.events.length = 0;
      step(s, s.fighters.map(() => EMPTY_INPUT));
      if (s.events.some((e) => e.t === "fx" && e.kind === "shake")) shook = true;
      blows += s.events.filter((e) => e.t === "hit" && e.attacker === -1 && e.victim === f.slot).length;
    }
    expect(s.stageVars.tree).toBe(2);
    expect(shook).toBe(true);
    // flattened once: by the falling canopy or by the landing, not both
    expect(blows).toBe(1);
    // nothing of the felled tree to stand on: the stage's platforms are the island, the branches (gone) and the plane
    expect(stages.skyisland.platforms).toHaveLength(9);
    expect([5, 6, 7].every((i) => s.platOffsets[i].off)).toBe(true);
    for (let i = 0; i < 900 + 45 + 600 + 5; i++) { s.events.length = 0; step(s, s.fighters.map(() => EMPTY_INPUT)); }
    expect(s.stageVars.tree).toBe(0);
    expect(s.platOffsets[5].off).toBeFalsy();
  });
});


describe("stage targets", () => {
  it("two blows on the tree in the frame it falls don't break anything", () => {
    const s = createMatch({ stage: "skyisland", seed: 1, players: [{ fighter: "rocket" }, { fighter: "wizard" }] });
    const stage = stages.skyisland;
    const hb = { frames: [1, 1] as [number, number], x: 0, y: 0, r: 1, damage: 99, angle: 0, base: 0, growth: 0 };
    stage.script!.hit!(s, stage, "tree", s.fighters[0], hb, 1);
    expect(() => stage.script!.hit!(s, stage, "tree", s.fighters[1], hb, -1)).not.toThrow();
    expect(s.stageVars.tree).toBe(1);
  });
});

describe("a stage script that throws", () => {
  it("switches itself off for the rest of the match instead of crashing it, the same on every client", async () => {
    const src = `export default function make(api) {
      return {
        stage: { platforms: [{ x1: -600, x2: 600, y: 0, solid: true, bottom: 300 }], ledges: [], blast: { left: -1500, right: 1500, top: -1200, bottom: 800 },
          camera: { left: -1300, right: 1300, top: -1000, bottom: 600, minWidth: 900 },
          spawns: [{ x: -300, y: 0, facing: 1 }, { x: 300, y: 0, facing: -1 }, { x: -100, y: 0, facing: 1 }, { x: 100, y: 0, facing: -1 }], respawn: { x: 0, y: -500 } },
        script: { init: () => ({ n: 0 }), step(state) { state.stageVars.n++; if (state.stageVars.n === 30) throw new Error("boom at 30"); } },
      };
    }`;
    const { buildMapStage } = await import("../shared/gen/map-load");
    const { registerStage } = await import("../shared/stages/index");
    const { stage } = await buildMapStage("fmap-00000000b0", "BOOM", src);
    registerStage(stage);
    const a = createMatch({ stage: stage.id, seed: 2, players: [{ fighter: "rocket", cpu: 9 }, { fighter: "wizard", cpu: 9 }] });
    const errors: string[] = [];
    let snap: State | null = null;
    for (let i = 0; i < 120; i++) {
      a.events.length = 0;
      step(a, a.fighters.map((f) => cpuInput(a, f.slot, 5)));
      for (const e of a.events) if (e.t === "stageError") errors.push(e.error);
      if (i === 10) snap = cloneState(a);
    }
    expect(errors).toEqual(["boom at 30"]);
    expect(a.stageVars.n).toBe(30);
    const b = snap!;
    for (let i = 11; i < 120; i++) { b.events.length = 0; step(b, b.fighters.map((f) => cpuInput(b, f.slot, 5))); }
    expect(hashState(b)).toBe(hashState(a));
  });
});

describe("a platform rising into someone falling onto it", () => {
  // a ledge that rises 300 and comes back every 120 frames (up to ~8 px a frame), over the ground
  const LIFT: TestPiece = { kind: "platform", x: -200, y: -100, w: 400, motion: { kind: "line", dx: 0, dy: -300, period: 120, phase: 0 } };
  const GROUND: TestBlock = { kind: "terrain", x: -1200, y: 400, w: 2400, h: 400 };
  /** Where each drop (one per frame of the lift's cycle) ended up: the platform it landed on, or -1. */
  function drops(solid: boolean, fast: boolean): string[] {
    const missed: string[] = [];
    for (let start = 0; start < 120; start++) {
      const s = arena([GROUND, LIFT], 0);
      // a building rising out of the street (Skyline's rebuild): a solid block moving the same way
      if (solid) { const st = stageOf(s); st.platforms[1] = { ...st.platforms[1], solid: true, bottom: 100 }; }
      const f = s.fighters[0];
      run(s, start, EMPTY_INPUT);
      f.x = 0; f.y = -480; f.vy = 0; f.grounded = false; f.platform = -1; f.action = "air";
      let landed = -1;
      for (let k = 0; k < 300 && landed < 0; k++) {
        run(s, 1, inp(fast && k > 2 ? { y: 1 } : {}));
        if (f.grounded) landed = f.platform;
      }
      if (landed !== 1) missed.push(`start ${start}: ${landed} at y ${f.y.toFixed(0)}`);
    }
    return missed;
  }
  it("a ledge catches them, however their fall lines up with its rise", () => {
    expect(drops(false, false)).toEqual([]);
  });
  it("a solid block catches them, fast-falling or not", () => {
    expect(drops(true, false)).toEqual([]);
    expect(drops(true, true)).toEqual([]);
  });
});

describe("the drawn maps in the stage select", () => {
  it("each one builds, and a CPU match on it runs and replays the same", async () => {
    for (const id of ["overpass", "skyline", "island", "default", "desert"]) {
      await loadMapDir(new URL(`../client/public/maps/${id}`, import.meta.url).pathname, id);
      const cfg: MatchConfig = { stage: id, players: [{ fighter: "lampjack", cpu: 3 }, { fighter: "lampjack", cpu: 3 }], seed: 7 };
      const a = createMatch(cfg), b = createMatch(cfg);
      for (let i = 0; i < 600; i++) {
        const ia = [cpuInput(a, 0, 3), cpuInput(a, 1, 3)], ib = [cpuInput(b, 0, 3), cpuInput(b, 1, 3)];
        step(a, ia); step(b, ib);
      }
      expect(hashState(a), id).toBe(hashState(b));
    }
  });
});

describe("a platform dropping away under someone", () => {
  const GROUND: TestBlock = { kind: "terrain", x: -1200, y: 600, w: 2400, h: 400 };
  /** Stands fighter 0 on a ledge that sinks 400 and back every `period` frames; whether it stays on all the way down. */
  function ride(period: number): { stayed: boolean; lowest: number } {
    const s = arena([GROUND, { kind: "platform", x: -200, y: -100, w: 400, motion: { kind: "line", dx: 0, dy: 400, period, phase: 0 } }], 0);
    const f = s.fighters[0];
    f.x = 0; f.y = -100; f.grounded = true; f.platform = 1; f.vy = 0; f.action = "idle";
    let stayed = true, lowest = -Infinity;
    run(s, period / 2, EMPTY_INPUT, (g) => { if (!(g.grounded && g.platform === 1)) stayed = false; lowest = Math.max(lowest, g.y); });
    return { stayed, lowest };
  }
  it("a slow one carries its rider down", () => {
    expect(ride(600).stayed).toBe(true);
  });
  it("one that drops faster than they can fall leaves them in the air, falling after it", () => {
    const r = ride(24);
    expect(r.stayed).toBe(false);
  });

  it("every moving platform on the built-in stages keeps its riders all the way round", () => {
    const lost: string[] = [];
    for (const stage of stageList) {
      stage.platforms.forEach((p, i) => {
        if (!p.motion) return;
        const s = createMatch({ stage: stage.id, players: [{ fighter: "lampjack" }, { fighter: "lampjack" }], seed: 1 });
        s.fighters[1].stocks = 0; s.fighters[1].action = "dead";
        const f = s.fighters[0], o = s.platOffsets[i];
        f.x = (p.x1 + p.x2) / 2 + o.dx; f.y = topAt(p, f.x - o.dx) + o.dy; f.grounded = true; f.platform = i; f.vy = 0; f.action = "idle";
        for (let k = 0; k < p.motion.period; k++) {
          s.events.length = 0; step(s, [EMPTY_INPUT, EMPTY_INPUT]);
          if (!(f.grounded && f.platform === i)) { lost.push(`${stage.id} platform ${i} at frame ${k}`); break; }
        }
      });
    }
    expect(lost).toEqual([]);
  });
});
