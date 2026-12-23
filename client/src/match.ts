import { createMatch, step, cloneState, type MatchConfig } from "../../shared/sim";
import { InputRecorder } from "../../shared/replay";
import { cpuInput } from "../../shared/cpu";
import { profileOf } from "../../shared/cpu-profile";
import { showOf } from "../../shared/cpu-show";
import { SHOWMAN_TIER } from "../../shared/cpu-skill";
import { defOf } from "../../shared/fighter";
import { B, EMPTY_INPUT, type InputFrame } from "../../shared/input";
import type { GameEvent, State } from "../../shared/types";
import { readPlayer, type DeviceId } from "./input/devices";
import { settings } from "./screens/ui";
import type { PracticeKey } from "./input/practicekey";

export interface SlotSource { device: DeviceId | null; cpu: number }

export interface MatchDriver {
  readonly state: State;
  readonly sources: SlotSource[];
  paused: boolean;
  readonly stalled: boolean;
  lastInputs: InputFrame[];
  tick(): boolean;
  takeEvents(): GameEvent[];
  /** The finished match, once nothing can change how it ended; null before. */
  result(): State | null;
  /** Online: how far rollbacks moved fighters under the renderer since the last call. */
  takeCorrections?(): { slot: number; dx: number; dy: number }[];
}

/** Drives a local match: input sampling, fixed-step sim, events out. Online swaps the input source. */
export class LocalMatch implements MatchDriver {
  state: State;
  sources: SlotSource[];
  paused = false;
  readonly stalled = false;
  pauseEdge = false;
  events: GameEvent[] = [];
  lastInputs: InputFrame[];
  /** Every stepped frame's inputs, for the match's replay. */
  readonly recorder: InputRecorder;
  /** Practice: player 1's taunt key doubles as the helper key (lastInputs keep it as pressed). */
  practiceKey: PracticeKey | null = null;
  constructor(cfg: MatchConfig, sources: SlotSource[]) {
    this.state = createMatch(cfg);
    this.recorder = new InputRecorder(cfg.players.length);
    this.sources = sources;
    // the CPU probes each fighter's specials on first use; do it now rather than in the first frame
    sources.forEach((s, i) => {
      if (s.device || s.cpu <= 0) return;
      profileOf(defOf(this.state.fighters[i]));
      if (s.cpu === SHOWMAN_TIER) showOf(defOf(this.state.fighters[i]));
    });
    this.lastInputs = sources.map(() => ({ ...EMPTY_INPUT }));
  }
  sample(): InputFrame[] {
    return this.sources.map((s, i) => {
      if (s.device) return readPlayer(s.device, this.sources.map((o) => o.device), { tapJump: settings.tapJump });
      if (s.cpu > 0) return cpuInput(this.state, i, s.cpu);
      return { ...EMPTY_INPUT };
    });
  }
  /** One sim frame with freshly sampled inputs. Returns false if paused. */
  tick(): boolean {
    const inputs = this.sample();
    const pausePressed = inputs.some((inp, i) => (inp.b & B.PAUSE) && !(this.lastInputs[i].b & B.PAUSE));
    this.lastInputs = inputs;
    if (pausePressed && !this.state.ended) this.paused = !this.paused;
    if (this.paused) return false;
    const sim = this.practiceKey ? inputs.map((inp, i) => (i === 0 ? this.practiceKey!.filter(inp) : inp)) : inputs;
    this.recorder.add(sim);
    step(this.state, sim);
    this.events.push(...this.state.events);
    this.state.events.length = 0;
    return true;
  }
  takeEvents(): GameEvent[] { const e = this.events; this.events = []; return e; }
  result(): State | null { return this.state.ended ? this.state : null; }
  snapshot(): State { return cloneState(this.state); }
}
