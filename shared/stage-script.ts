import type { Fighter, Hitbox, Stage, State } from "./types";
import type { Capsule } from "./hits";

/**
 * A stage that does things: platforms it moves or takes away, objects attacks can hit, hazards that hit back.
 * Everything it remembers lives in `state.stageVars` (numbers only), so rollback, replays and the state hash
 * cover it like the rest of the match. Like a fighter's hooks, it must be deterministic (shared/fixed.ts math).
 */
export interface StageScript {
  /** The stage's variables at the start of a match. */
  init(stage: Stage): Record<string, number>;
  /**
   * Where scripted platform `i` is this frame (an offset from its rest position) and whether it's there at all;
   * null leaves it to its `motion`. Runs before anyone moves, so riders are carried and fall when it goes.
   */
  place?(state: State, stage: Stage, i: number): Placement | null;
  /** Once a frame after everyone has moved and before hits resolve: wind, hazards, timers. */
  step?(state: State, stage: Stage): void;
  /** What attacks can hit this frame, in world space. */
  targets?(state: State, stage: Stage): StageTarget[];
  /** An attack (or a fighter's projectile, `by` its owner) hit target `id`. */
  hit?(state: State, stage: Stage, id: string, by: Fighter, hb: Hitbox, facing: 1 | -1): void;
  /** For the CPU: how bad it is to be at (x, y) right now (0 safe, higher worse). */
  danger?(state: State, x: number, y: number): number;
}

export interface Placement { dx: number; dy: number; off?: boolean }
export interface StageTarget extends Capsule { id: string }

/** A stage hazard's blow. `angle` is in world degrees: 0 launches right, 90 straight up. */
export interface StageBlow {
  x: number; y: number;
  damage: number;
  angle: number;
  base: number;
  growth: number;
  fx?: string;
}
