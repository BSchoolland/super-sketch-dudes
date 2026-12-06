import { matchResult } from "../../../shared/wide";
import type { MatchConfig } from "../../../shared/sim";
import type { State } from "../../../shared/types";
import type { WideEvent } from "../../../shared/wide";
import { clientEvent, finishEvent, randomHex, soon } from "./events";
import { hashState } from "../../../shared/sim";
import type { InputRecorder } from "../../../shared/replay";
import { uploadReplay } from "./replay";

/** Where a local match was started from: a real one (VS BOTS, a friend at the keyboard) or a map's test fight. */
export type LocalOrigin = "play" | "maptest";

/**
 * One local match (against the CPU, or a friend on the same keyboard) as a wide event inside the page session: its setup,
 * who held each slot, and how it ended. Online matches have MatchTelemetry; nothing else records these.
 */
export class LocalMatchRecord {
  private readonly event: WideEvent;
  private finished = false;
  private replaySent = false;
  get trace(): string { return this.event.trace; }

  /**
   * `names`: per slot, the person's name, or null for a CPU; `bundles`: per slot, the fighter bundle; `recorder`: the
   * match's inputs, sent as its replay when it ends (or when they quit before it did).
   */
  constructor(private readonly cfg: MatchConfig, private readonly names: (string | null)[], private readonly bundles: string[], private readonly recorder: InputRecorder, origin: LocalOrigin) {
    this.event = clientEvent("localmatch", `l-${randomHex(12)}`)
      .set("match", { seed: cfg.seed, stage: cfg.stage, rules: cfg.rules ?? null, origin, map: cfg.map?.id ?? null })
      .set("slots", cfg.players.map((p, slot) => ({ slot, fighter: p.fighter, cpu: p.cpu ?? 0, team: p.team ?? null, name: names[slot] })));
    // the server takes a replay only for a match it knows: it hears of this one now, not at the next 10 s flush
    soon();
  }

  /** The match is over: how it ended and its replay, kept even if the tab closes on the result screen. */
  ended(state: State): void {
    if (!this.event.business.result) this.event.set("result", matchResult(state));
    this.sendReplay(state);
  }

  private sendReplay(state: State): void {
    if (this.replaySent || !this.recorder.frames) return;
    this.replaySent = true;
    uploadReplay(this.recorder.replay({ trace: this.event.trace, build: __BUILD__, config: this.cfg, bundles: this.bundles, names: this.names, hash: hashState(state) }));
  }

  /** They left the match: its record ends (with its replay, if they quit before it was over). */
  finish(state: State, exit: "done" | "quit"): void {
    if (this.finished) { console.error(`local match finished twice (${exit})`); return; }
    this.finished = true;
    if (state.ended) this.ended(state);
    else {
      this.event.set("result", { ...matchResult(state), winner: -1 });
      this.sendReplay(state);
    }
    finishEvent(this.event, exit);
  }
}
