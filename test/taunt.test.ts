import { beforeAll, describe, expect, it } from "vitest";
import { cloneState, createMatch, hashState, step } from "../shared/sim";
import { B, EMPTY_INPUT, type InputFrame } from "../shared/input";
import { cpuInput } from "../shared/cpu";
import { InputPlayer, InputRecorder } from "../shared/replay";
import { hitOf } from "../shared/hits";
import { PracticeKey } from "../client/src/input/practicekey";
import { houseBundle, loadAllHouse, loadTaunter } from "./house";
import { buildGenerated } from "../shared/gen/load";

beforeAll(async () => { await loadAllHouse(); await loadTaunter(); });

const inp = (p: Partial<InputFrame>): InputFrame => ({ ...EMPTY_INPUT, ...p });
const TAUNT = inp({ b: B.TAUNT });
const match = (a = "tauntjack", b = "lampjack") => createMatch({ stage: "proving", players: [{ fighter: a }, { fighter: b }], seed: 9 });
const run = (s: ReturnType<typeof match>, n: number, a: InputFrame = EMPTY_INPUT, b: InputFrame = EMPTY_INPUT) => { for (let i = 0; i < n; i++) step(s, [a, b]); };

describe("the taunt", () => {
  it("starts on the press, standing, and plays out to idle", () => {
    const s = match(), f = s.fighters[0];
    run(s, 70);
    step(s, [TAUNT, EMPTY_INPUT]);
    expect(f.action).toBe("attack");
    expect(f.move).toBe("taunt");
    expect(s.events.some((e) => e.t === "move" && e.move === "taunt" && e.slot === 0)).toBe(true);
    // held, it doesn't start again
    const instance = f.moveInstance;
    run(s, 59, TAUNT);
    expect(f.move).toBe("taunt");
    expect(f.moveInstance).toBe(instance);
    run(s, 10);
    expect(f.action).toBe("idle");
  });

  it("starts from walking and crouching too", () => {
    const s = match(), f = s.fighters[0];
    run(s, 70);
    run(s, 10, inp({ x: 40 }));
    expect(f.action).toBe("walk");
    step(s, [inp({ x: 40, b: B.TAUNT }), EMPTY_INPUT]);
    expect(f.move).toBe("taunt");
    const t = match(), g = t.fighters[0];
    run(t, 70);
    run(t, 10, inp({ y: 100 }));
    expect(g.action).toBe("crouch");
    step(t, [inp({ y: 100, b: B.TAUNT }), EMPTY_INPUT]);
    expect(g.move).toBe("taunt");
  });

  it("is never buffered: a press during another move is gone when the move ends", () => {
    const s = match(), f = s.fighters[0];
    run(s, 70);
    step(s, [inp({ b: B.ATTACK }), EMPTY_INPUT]);
    expect(f.move).toBe("jab1");
    step(s, [TAUNT, EMPTY_INPUT]);
    expect(f.move).toBe("jab1");
    run(s, 60);
    expect(f.action).toBe("idle");
  });

  it("not in the air, on a shield or in hitstun", () => {
    const s = match(), f = s.fighters[0];
    run(s, 70);
    step(s, [inp({ b: B.JUMP }), EMPTY_INPUT]);
    run(s, 8);
    expect(f.grounded).toBe(false);
    step(s, [TAUNT, EMPTY_INPUT]);
    expect(f.move).not.toBe("taunt");

    const t = match(), g = t.fighters[0];
    run(t, 70);
    run(t, 5, inp({ b: B.SHIELD }));
    expect(g.action).toBe("shield");
    step(t, [inp({ b: B.SHIELD | B.TAUNT }), EMPTY_INPUT]);
    expect(g.move).not.toBe("taunt");

    const u = match(), h = u.fighters[0], a = u.fighters[1];
    run(u, 70);
    a.x = h.x - 60; a.facing = 1; a.moveFacing = 1; a.action = "attack"; a.move = "ftilt"; a.frame = 8; a.moveInstance = 1;
    hitOf(u, a, h, { frames: [8, 10], x: 60, y: -84, r: 14, damage: 12, angle: 40, base: 40, growth: 100 }, 0, -60);
    a.action = "idle"; a.move = null;
    run(u, 3);
    expect(["hitstun", "tumble"]).toContain(h.action);
    step(u, [TAUNT, EMPTY_INPUT]);
    expect(h.move).not.toBe("taunt");
  });

  it("a fighter without one ignores the key", () => {
    const s = match("lampjack", "tauntjack"), f = s.fighters[0];
    run(s, 70);
    step(s, [TAUNT, EMPTY_INPUT]);
    expect(f.action).toBe("idle");
    expect(f.move).toBeNull();
  });

  it("a hit knocks it out of the taunt like any move", () => {
    const s = match(), f = s.fighters[0], a = s.fighters[1];
    run(s, 70);
    step(s, [TAUNT, EMPTY_INPUT]);
    run(s, 5);
    expect(f.move).toBe("taunt");
    a.x = f.x + 60; a.facing = -1; a.moveFacing = -1; a.action = "attack"; a.move = "ftilt"; a.frame = 8; a.moveInstance = 1;
    hitOf(s, a, f, { frames: [8, 10], x: 60, y: -84, r: 14, damage: 12, angle: 40, base: 40, growth: 100 }, 0, -60);
    a.action = "idle"; a.move = null;
    run(s, 3);
    expect(f.move).toBeNull();
    expect(["hitstun", "tumble"]).toContain(f.action);
  });

  it("CPUs never press it", () => {
    const s = createMatch({ stage: "proving", players: [{ fighter: "tauntjack", cpu: 9 }, { fighter: "tauntjack", cpu: 5 }], seed: 3 });
    for (let i = 0; i < 3600; i++) {
      const inputs = s.fighters.map((f) => cpuInput(s, f.slot, f.cpu));
      for (const x of inputs) expect(x.b & B.TAUNT).toBe(0);
      step(s, inputs);
      for (const e of s.events) if (e.t === "move") expect(e.move).not.toBe("taunt");
      s.events.length = 0;
    }
  });

  it("a match with taunts replays and resimulates from a snapshot to the same hash", () => {
    const script = (slot: number, frame: number): InputFrame => ({
      x: ((frame >> 6) + slot) & 1 ? 60 : -60, y: 0, cx: 0, cy: 0,
      b: (frame % 97 === slot * 11 ? B.TAUNT : 0) | (frame % 53 < 2 ? B.ATTACK : 0) | (frame % 151 === 0 ? B.JUMP : 0),
    });
    const cfg = { stage: "proving" as const, players: [{ fighter: "tauntjack" }, { fighter: "tauntjack" }], seed: 17 };
    const a = createMatch(cfg), rec = new InputRecorder(2);
    let snap: ReturnType<typeof cloneState> | null = null, taunts = 0;
    for (let i = 0; i < 2400; i++) {
      const inputs = [script(0, i), script(1, i)];
      rec.add(inputs);
      step(a, inputs);
      taunts += a.events.filter((e) => e.t === "move" && e.move === "taunt").length;
      a.events.length = 0;
      if (i === 1000) snap = cloneState(a);
    }
    expect(taunts).toBeGreaterThan(5);
    for (let i = 1001; i < 2400; i++) { step(snap!, [script(0, i), script(1, i)]); snap!.events.length = 0; }
    expect(hashState(snap!)).toBe(hashState(a));
    const b = createMatch(cfg), player = new InputPlayer(rec.replay({ trace: "l-t", build: "dev", config: cfg, bundles: ["", ""], names: [null, null], hash: 0 }));
    for (let f = player.next(); f; f = player.next()) { step(b, f); b.events.length = 0; }
    expect(hashState(b)).toBe(hashState(a));
  });
});

describe("practice's helper key is the taunt key", () => {
  const frames = (key: PracticeKey, list: InputFrame[]) => list.map((x) => key.filter(x).b & B.TAUNT);

  it("tapped on its own, the fighter taunts as it comes up", () => {
    expect(frames(new PracticeKey(), [TAUNT, TAUNT, TAUNT, EMPTY_INPUT, EMPTY_INPUT])).toEqual([0, 0, 0, B.TAUNT, 0]);
  });

  it("used with shield, special or up/down, the fighter never sees it", () => {
    const key = new PracticeKey();
    expect(frames(key, [TAUNT, inp({ b: B.TAUNT | B.SHIELD }), TAUNT, EMPTY_INPUT])).toEqual([0, 0, 0, 0]);
    expect(frames(key, [inp({ b: B.TAUNT | B.SPECIAL }), EMPTY_INPUT])).toEqual([0, 0]);
    expect(frames(key, [inp({ b: B.TAUNT, y: -100 }), inp({ b: B.TAUNT, y: -100 }), EMPTY_INPUT])).toEqual([0, 0, 0]);
    // and the next tap taunts again
    expect(frames(key, [TAUNT, EMPTY_INPUT])).toEqual([0, B.TAUNT]);
  });

  it("leaves every other button alone", () => {
    expect(new PracticeKey().filter(inp({ b: B.TAUNT | B.SHIELD | B.DIGITAL, x: 100 }))).toEqual(inp({ b: B.SHIELD | B.DIGITAL, x: 100 }));
  });
});

describe("loading a fighter", () => {
  it("drops the stand-in taunt older fighters carry, and keeps one drawn on the sheet", async () => {
    const lamp = houseBundle("rocket");
    expect(lamp.source).toContain('taunt: mv("taunt"');
    expect((await buildGenerated(lamp)).moves.taunt).toBeUndefined();
    const source = lamp.source.replace(/(taunt: mv\("taunt".*)\{ cell: "atk-up" \}/, '$1{ cell: "taunt" }');
    const sprite = { ...lamp.sprite, cells: { ...lamp.sprite.cells, taunt: lamp.sprite.cells.idle } };
    const drawn = await buildGenerated({ ...lamp, id: "rocket-drawn", source, sprite });
    expect(drawn.moves.taunt).toBeDefined();
    await expect(buildGenerated({ ...lamp, id: "rocket-drawn", sprite })).rejects.toThrow('taunt.cell must be "taunt"');
  });
});
