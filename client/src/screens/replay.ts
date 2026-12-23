import { createMatch, hashState, step } from "../../../shared/sim";
import { B, EMPTY_INPUT, type InputFrame } from "../../../shared/input";
import { InputPlayer, type Replay } from "../../../shared/replay";
import type { GameEvent, State } from "../../../shared/types";
import type { MatchDriver, SlotSource } from "../match";
import { readPlayer } from "../input/devices";
import { PENCIL } from "../render/paper";
import { VIEW_W } from "../render/camera";
import { RED } from "./character";
import { label, settings, type Screen, INK } from "./ui";
import { VersusScreen } from "./versus";

/** Plays a replay's inputs through the sim; Esc (keyboard 1's pause) pauses it like a match. */
export class ReplayDriver implements MatchDriver {
  state: State;
  readonly sources: SlotSource[];
  paused = false;
  readonly stalled = false;
  lastInputs: InputFrame[];
  /** Past the last recorded frame: whether the state hashes as the recording's did. */
  faithful: boolean | null = null;
  private readonly player: InputPlayer;
  private events: GameEvent[] = [];
  private pauseHeld = false;

  constructor(readonly replay: Replay) {
    this.state = createMatch(replay.config);
    this.sources = replay.config.players.map(() => ({ device: null, cpu: 0 }));
    this.player = new InputPlayer(replay);
    this.lastInputs = this.sources.map(() => ({ ...EMPTY_INPUT }));
  }

  tick(): boolean {
    const pause = (readPlayer("kb1", ["kb1"], { tapJump: settings.tapJump }).b & B.PAUSE) !== 0;
    if (pause && !this.pauseHeld && !this.state.ended) this.paused = !this.paused;
    this.pauseHeld = pause;
    if (this.paused || this.faithful !== null) return false;
    const inputs = this.player.next();
    if (!inputs) {
      this.faithful = hashState(this.state) === this.replay.hash;
      return false;
    }
    this.lastInputs = inputs;
    step(this.state, inputs);
    this.events.push(...this.state.events);
    this.state.events.length = 0;
    return true;
  }

  result(): State | null { return this.state.ended ? this.state : null; }
  takeEvents(): GameEvent[] { const e = this.events; this.events = []; return e; }
}

/** A recorded match, played back under the players' names; REMATCH watches it again. */
export class ReplayScreen extends VersusScreen {
  private readonly replayDriver: ReplayDriver;

  constructor(private readonly replay: Replay, private readonly back: () => Screen) {
    const driver = new ReplayDriver(replay);
    super(replay.config, driver.sources, back, () => new ReplayScreen(replay, back), false, driver);
    this.replayDriver = driver;
    this.renderer.names = replay.names.map((n) => n ?? "CPU");
  }

  override update(dt: number, m: Parameters<VersusScreen["update"]>[1]): Screen | null {
    // a recording that stops before the match ended (they quit) holds its last frame until Esc
    if (this.replayDriver.faithful !== null && !this.match.state.ended && m.back) return this.back();
    return super.update(dt, m);
  }

  override draw(ctx: CanvasRenderingContext2D, dt: number): void {
    super.draw(ctx, dt);
    const d = this.replayDriver, older = this.replay.build !== __BUILD__;
    const note = d.faithful === null
      ? `REPLAY${older ? ` · recorded on build ${this.replay.build}, may drift on this one` : ""}`
      : d.faithful ? "REPLAY · end of the recording, exactly as it was played" : "REPLAY · end of the recording: it drifted from what was played";
    label(ctx, note, VIEW_W / 2, 34, 22, d.faithful === false ? RED : older ? PENCIL : INK, "center", 800);
  }
}
