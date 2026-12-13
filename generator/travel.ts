// A move meant to travel moves. "Meant to travel" is read from the code: a grounded move whose hook writes
// f.vx is driving the fighter, and what it writes, summed over the move on a frictionless floor, is how far it
// means to go. From standing on a normal floor (stick let go, then held forward) it has to cover STALL_SHARE of
// that. The engine takes traction × 1.2 off f.vx after the hook every grounded frame, so a hook that builds
// speed by reading f.vx back and adding to it never gets going on the ground, though it does in the air.
import { createMatch, step } from "../shared/sim";
import { startMove } from "../shared/fighter";
import { EMPTY_INPUT, type InputFrame } from "../shared/input";
import { registerStage, stages } from "../shared/stages/index";
import type { FighterDef, HookCtx, Stage } from "../shared/types";

export interface TravelProbe {
  move: string;
  /** Held through the move: nothing, or the stick the way the move faces (a hook may steer by it). */
  input: Held;
  /** Frames the hook wrote f.vx, and what it wrote summed (forward positive), both on a frictionless floor. */
  writes: number;
  intended: number;
  /** How far the fighter went over the move on a normal floor, forward being the way the move faced each frame. */
  travel: number;
}

/** Below this much intended travel a move only nudges the fighter; friction may eat a nudge by design. */
export const MIN_INTENDED = 80;
export const STALL_SHARE = 0.25;
const FRAME_CAP = 600;

const floor = (id: string, grip: number): Stage => ({
  id, name: id, theme: "proving",
  platforms: [{ x1: -4000, x2: 4000, y: 0, solid: true, bottom: 260, grip }],
  ledges: [{ x: -4000, y: 0, side: -1, platform: 0 }, { x: 4000, y: 0, side: 1, platform: 0 }],
  blast: { left: -6000, right: 6000, top: -3000, bottom: 1000 },
  camera: { left: -5000, right: 5000, top: -2000, bottom: 600, minWidth: 900 },
  spawns: [{ x: 0, y: 0, facing: 1 }, { x: 3000, y: 0, facing: -1 }],
  respawn: { x: 0, y: -400 },
});
const FLOOR = "travel-floor", ICE = "travel-ice";
if (!stages[FLOOR]) { registerStage(floor(FLOOR, 1)); registerStage(floor(ICE, 0)); }

const INPUTS = { nothing: EMPTY_INPUT, stick: { ...EMPTY_INPUT, x: 100 } } as const;
type Held = keyof typeof INPUTS;

/** Every grounded move with a hook, run from standing with each input held: what the hook asked for and what it got. */
export function probeTravel(def: FighterDef): TravelProbe[] {
  const out: TravelProbe[] = [];
  for (const [id, mv] of Object.entries(def.moves)) {
    if (!mv.hook || mv.aerial || mv.throwFrame || mv.isGrab || id === "pummel") continue;
    for (const input of Object.keys(INPUTS) as Held[]) {
      const ice = run(def, id, ICE, INPUTS[input]);
      if (ice.writes) out.push({ move: id, input, writes: ice.writes, intended: ice.intended, travel: run(def, id, FLOOR, INPUTS[input]).dx });
    }
  }
  return out;
}

const share = (p: TravelProbe): number => (p.travel * Math.sign(p.intended)) / Math.abs(p.intended);

/** The moves that asked to travel and went less than STALL_SHARE of the way, each at its worst input. */
export function stalled(probes: TravelProbe[]): TravelProbe[] {
  const out = new Map<string, TravelProbe>();
  for (const p of probes) {
    if (Math.abs(p.intended) < MIN_INTENDED || share(p) >= STALL_SHARE) continue;
    const cur = out.get(p.move);
    if (!cur || share(p) < share(cur)) out.set(p.move, p);
  }
  return [...out.values()];
}

export function stallMessage(p: TravelProbe, def: FighterDef): string {
  const how = p.input === "stick" ? " with the stick held forward" : "";
  return `travel: ${p.move} goes nowhere on the ground. Its hook ${def.moves[p.move].hook} writes f.vx on ${p.writes} frames and asks for ${Math.round(Math.abs(p.intended))} units of travel, but started standing${how} it moved ${Math.round(p.travel)}. `
    + "The engine takes the floor's friction (traction × 1.2) off f.vx after the hook every grounded frame, so speed built by reading f.vx back and adding to it never grows. Keep the speed in f.special and set f.vx from it each frame";
}

function run(def: FighterDef, move: string, stage: string, held: InputFrame): { dx: number; writes: number; intended: number } {
  const name = def.moves[move].hook!;
  const hook = def.hooks[name];
  const s = createMatch({ stage, players: [{ fighter: def.id }, { fighter: def.id }], rules: { stocks: 99, time: 0 }, seed: 1 });
  const f = s.fighters[0], dummy = s.fighters[1];
  f.x = 0; f.facing = 1; dummy.x = 3000; dummy.facing = -1;
  let writes = 0, intended = 0;
  // f.vx becomes an accessor for the hook's call, so a write counts even when it writes the value already there
  def.hooks[name] = (ctx: HookCtx) => {
    if (ctx.f !== f) return hook(ctx);
    let v = f.vx, wrote = false;
    Object.defineProperty(f, "vx", { get: () => v, set: (x: number) => { v = x; wrote = true; }, configurable: true, enumerable: true });
    try { hook(ctx); } finally { Object.defineProperty(f, "vx", { value: v, writable: true, configurable: true, enumerable: true }); }
    if (wrote) { writes++; intended += v * f.moveFacing; }
  };
  try {
    startMove(s, f, move);
    let dx = 0;
    for (let i = 0; i < FRAME_CAP && f.action === "attack" && f.move === move; i++) {
      const x = f.x;
      step(s, [held, EMPTY_INPUT]);
      s.events.length = 0;
      dx += (f.x - x) * f.moveFacing;
    }
    return { dx, writes, intended };
  } finally { def.hooks[name] = hook; }
}
