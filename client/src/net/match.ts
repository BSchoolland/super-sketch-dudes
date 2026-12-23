import { EMPTY_INPUT, cloneInput, type InputFrame } from "../../../shared/input";
import type { GameEvent, State } from "../../../shared/types";
import { readPlayer } from "../input/devices";
import { settings } from "../screens/ui";
import type { MatchDriver, SlotSource } from "../match";
import type { Correction, RollbackSession } from "./rollback";

export class RollbackMatch implements MatchDriver {
  readonly sources: SlotSource[];
  paused = false;
  lastInputs: InputFrame[];

  constructor(readonly session: RollbackSession, localDevice: SlotSource["device"]) {
    this.sources = session.state.fighters.map((fighter) => ({
      device: fighter.slot === session.localSlot ? localDevice : null,
      cpu: fighter.cpu,
    }));
    this.lastInputs = this.sources.map(() => cloneInput(EMPTY_INPUT));
  }

  get state(): State {
    return this.session.state;
  }

  /** Never: the session's clock moves every tick, frozen or not, and the sim catches up by itself. */
  get stalled(): boolean {
    return false;
  }

  tick(): boolean {
    const source = this.sources[this.session.localSlot];
    const input = source.device ? readPlayer(source.device, [], { tapJump: settings.tapJump }) : cloneInput(EMPTY_INPUT);
    this.lastInputs[this.session.localSlot] = input;
    return this.session.advance(input);
  }

  takeCorrections(): Correction[] {
    return this.session.takeCorrections();
  }

  /** The state shown can end on a guess at someone's inputs, winner included: the result waits for the real ones. */
  result(): State | null {
    const state = this.session.confirmedState();
    return state?.ended ? state : null;
  }

  takeEvents(): GameEvent[] {
    return this.session.takeEvents();
  }
}
