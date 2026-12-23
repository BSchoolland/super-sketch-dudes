import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { B, EMPTY_INPUT, type InputFrame } from "../shared/input";
import { DEFAULT_TIER } from "../shared/cpu-skill";

const held = vi.hoisted(() => ({ input: null as unknown }));
vi.mock("../client/src/input/devices", async (actual) => ({ ...(await actual<object>()), readPlayer: () => held.input }));
import type { MenuInput } from "../client/src/input/devices";
import { VersusScreen } from "../client/src/screens/versus";
import { loadAllHouse } from "./house";

vi.stubGlobal("Image", class { src = ""; });
const NO_MENU: MenuInput = { up: false, down: false, left: false, right: false, confirm: false, back: false, start: false, any: false, from: null };
const exit = () => { throw new Error("left"); };
let v: VersusScreen;
const hold = (inp: Partial<InputFrame>, frames = 1) => { held.input = { ...EMPTY_INPUT, ...inp }; for (let i = 0; i < frames; i++) v.update(1 / 60 + 1e-6, NO_MENU); };

beforeAll(loadAllHouse);
beforeEach(() => {
  held.input = { ...EMPTY_INPUT };
  v = new VersusScreen({ stage: "proving", seed: 7, players: [{ fighter: "lampjack" }, { fighter: "slugbert" }] },
    [{ device: "kb1", cpu: 0 }, { device: null, cpu: DEFAULT_TIER }], exit, exit, true);
  v.countdown = 0;
});

it("starts against a dummy that stands still, with stocks to spare", () => {
  hold({}, 120);
  const [me, dummy] = v.match.state.fighters;
  expect([me.stocks, dummy.stocks]).toEqual([99, 99]);
  expect(dummy.cpu).toBe(0);
  expect(v.renderer.names[1]).toBe("DUMMY");
  expect(dummy.action).toBe("idle");
});

it("raises and lowers the dummy's percent with the helper key", () => {
  hold({ b: B.TAUNT, y: -100 }, 30);
  expect(v.match.state.fighters[1].percent).toBe(30);
  hold({ b: B.TAUNT, y: 100 }, 10);
  expect(v.match.state.fighters[1].percent).toBe(20);
});

it("puts everyone back with the helper key and shield", () => {
  hold({}, 60);
  const [me, dummy] = v.match.state.fighters, start = me.x;
  hold({ x: 100 }, 30);
  dummy.percent = 80;
  expect(me.x).not.toBe(start);
  hold({ b: B.TAUNT | B.SHIELD });
  expect([me.x, me.percent, dummy.percent]).toEqual([start, 0, 0]);
});

it("makes the dummy fight back, once per press", () => {
  hold({ b: B.TAUNT | B.SPECIAL }, 20);
  expect(v.match.state.fighters[1].cpu).toBe(DEFAULT_TIER);
  expect(v.renderer.names[1]).toBe("CPU");
  hold({}, 2);
  hold({ b: B.TAUNT | B.SPECIAL });
  expect(v.match.state.fighters[1].cpu).toBe(0);
  expect(v.renderer.names[1]).toBe("DUMMY");
});
