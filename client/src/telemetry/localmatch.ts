import { matchResult } from "../../../shared/wide";
import type { MatchConfig } from "../../../shared/sim";
import type { State } from "../../../shared/types";
import type { WideEvent } from "../../../shared/wide";
import { clientEvent, finishEvent, randomHex } from "./events";

/** Where a local match was started from: a real one (VS BOTS, a friend at the keyboard) or a map's test fight. */
export type LocalOrigin = "play" | "maptest";

/**
 * One local match (against the CPU, or a friend on the same keyboard) as a wide event inside the page session: its setup,
 * who held each slot, and how it ended. Online matches have MatchTelemetry; nothing else records these.
 */
export class LocalMatchRecord {
  private readonly event: WideEvent;
  private finished = false;

  /** `names`: per slot, the person's name, or null for a CPU. */
  constructor(cfg: MatchConfig, names: (string | null)[], origin: LocalOrigin) {
    this.event = clientEvent("localmatch", `l-${randomHex(12)}`)
      .set("match", { seed: cfg.seed, stage: cfg.stage, rules: cfg.rules ?? null, origin, map: cfg.map?.id ?? null })
      .set("slots", cfg.players.map((p, slot) => ({ slot, fighter: p.fighter, cpu: p.cpu ?? 0, team: p.team ?? null, name: names[slot] })));
  }

  /** The match is over: how it ended, kept even if the tab closes before they leave the result screen. */
  ended(state: State): void {
    if (!this.event.business.result) this.event.set("result", matchResult(state));
  }

  finish(state: State, exit: "done" | "quit"): void {
    if (this.finished) { console.error(`local match finished twice (${exit})`); return; }
    this.finished = true;
    if (state.ended) this.ended(state);
    else this.event.set("result", { ...matchResult(state), winner: -1 });
    finishEvent(this.event, exit);
  }
}
