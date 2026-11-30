import type { InputFrame } from "./input";
import type { MatchConfig } from "./sim";

/**
 * A match as its inputs: the sim is deterministic, so the config (seed included), the fighter bundles and every frame's
 * inputs for every slot (CPU players' too) play it again exactly, on the same game build. `hash` is hashState after the
 * last frame, to tell a faithful replay from one that drifted (another build, a bundle that changed).
 */
export interface Replay {
  v: 1;
  /** The match's trace: m-<room>-<seed> online, l-… local. */
  trace: string;
  /** The game build that played it (client __BUILD__). */
  build: string;
  config: MatchConfig;
  /** Per slot, the fighter bundle it played with. */
  bundles: string[];
  /** Per slot, the person's name, or null for a CPU player. */
  names: (string | null)[];
  frames: number;
  hash: number;
  /** Per slot, runs of one input: [count, x, y, cx, cy, b, count, x, …]. */
  inputs: number[][];
}

export const REPLAY_VERSION = 1;
/** The most frames a replay holds: an hour. */
export const REPLAY_MAX_FRAMES = 60 * 60 * 60;

/** Collects each frame's inputs, in order, as runs. */
export class InputRecorder {
  frames = 0;
  private readonly runs: number[][];
  constructor(slots: number) {
    this.runs = Array.from({ length: slots }, () => []);
  }
  add(inputs: readonly InputFrame[]): void {
    if (inputs.length !== this.runs.length) throw new Error(`a frame of ${inputs.length} inputs for ${this.runs.length} slots`);
    if (this.frames >= REPLAY_MAX_FRAMES) {
      // its hash then won't match a replay: the cut is visible there too
      if (this.frames === REPLAY_MAX_FRAMES) console.error(`replay recording stopped at ${REPLAY_MAX_FRAMES} frames`);
      this.frames++;
      return;
    }
    this.frames++;
    inputs.forEach((i, slot) => {
      const r = this.runs[slot], at = r.length - 6;
      if (at >= 0 && r[at + 1] === i.x && r[at + 2] === i.y && r[at + 3] === i.cx && r[at + 4] === i.cy && r[at + 5] === i.b) r[at]++;
      else r.push(1, i.x, i.y, i.cx, i.cy, i.b);
    });
  }
  replay(head: Omit<Replay, "v" | "frames" | "inputs">): Replay {
    return { v: REPLAY_VERSION, ...head, frames: Math.min(this.frames, REPLAY_MAX_FRAMES), inputs: this.runs.map((r) => [...r]) };
  }
}

/** Plays a replay's inputs back, frame by frame. */
export class InputPlayer {
  private readonly at: { run: number; left: number }[];
  frame = 0;
  constructor(private readonly replay: Replay) {
    this.at = replay.inputs.map((r) => ({ run: 0, left: r[0] ?? 0 }));
  }
  /** The next frame's inputs, or null past the last frame. */
  next(): InputFrame[] | null {
    if (this.frame >= this.replay.frames) return null;
    this.frame++;
    return this.replay.inputs.map((r, slot) => {
      const a = this.at[slot];
      if (!a.left) { a.run += 6; a.left = r[a.run]; }
      if (a.left === undefined) throw new Error(`replay ${this.replay.trace}: slot ${slot} runs out at frame ${this.frame}`);
      a.left--;
      return { x: r[a.run + 1], y: r[a.run + 2], cx: r[a.run + 3], cy: r[a.run + 4], b: r[a.run + 5] };
    });
  }
}

/** Why a value isn't a replay this build can read, or null when it is one. */
export function replayProblem(v: unknown): string | null {
  if (!v || typeof v !== "object") return "not an object";
  const r = v as Partial<Replay>;
  if (r.v !== REPLAY_VERSION) return `version ${String(r.v)}`;
  if (typeof r.trace !== "string" || !/^[ml]-[\w-]{1,60}$/.test(r.trace)) return "bad trace";
  if (typeof r.build !== "string" || !r.config || typeof r.config !== "object" || !Array.isArray(r.config.players)) return "bad build or config";
  const slots = r.config.players.length;
  if (!Array.isArray(r.bundles) || r.bundles.length !== slots || !Array.isArray(r.names) || r.names.length !== slots) return "bundles or names don't match the slots";
  if (!Number.isInteger(r.frames) || r.frames! < 1 || r.frames! > REPLAY_MAX_FRAMES || !Number.isInteger(r.hash)) return "bad frames or hash";
  if (!Array.isArray(r.inputs) || r.inputs.length !== slots) return "inputs don't match the slots";
  for (const runs of r.inputs) {
    if (!Array.isArray(runs) || runs.length % 6 || !runs.every(Number.isInteger)) return "bad input runs";
    let total = 0;
    for (let i = 0; i < runs.length; i += 6) total += runs[i];
    if (total !== r.frames) return `a slot's runs cover ${total} of ${r.frames} frames`;
  }
  return null;
}
