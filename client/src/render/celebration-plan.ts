import type { Fighter, State } from "../../../shared/types";

/** When things happen in the win celebration, in seconds from its start. */
export const BEAT = {
  /** The drawing hits the floor. */
  land: 0.32,
  /** The name starts writing itself in. */
  name: 1.0,
  /** It snaps into its taunt drawing (or, with none, hops). */
  pose: 1.05,
  /** WINS! stamps down. */
  stamp: 2.0,
  /** Team-mates drop in this far apart. */
  stagger: 0.12,
} as const;

/** How long the celebration runs: a win clip longer than the shortest stretches it, to the longest. */
export const LENGTH = { min: 6, max: 11 } as const;
/** A clip that runs past what it's given fades out over this long; win clips are mostly slices that end abruptly. */
export const CLIP_FADE = 1.3;
/** The celebration fades into the result screen over this long. */
export const OUTRO = 0.3;

/** Who celebrates a finished match: the winner, or every fighter on the winning team; `voice` is whose sounds play. */
export interface Celebrants { slots: number[]; voice: number; team: number | null }

export function celebrantsOf(state: Pick<State, "winner" | "fighters" | "rules">): Celebrants | null {
  const w = state.winner;
  if (w < 0) return null;
  if (!state.rules.teams) return { slots: [w], voice: w, team: null };
  const side = state.fighters.filter((f) => f.team === w);
  if (!side.length) throw new Error(`team ${w} won with nobody on it`);
  // the voice is whoever is still standing with the most stocks, the first slot on a tie
  const voice = side.reduce((best: Fighter, f) => (f.stocks > best.stocks ? f : best), side[0]);
  return { slots: side.map((f) => f.slot), voice: voice.slot, team: w };
}

/** How long the celebration runs for a win clip of `clip` seconds (null: no clip). */
export function celebrationLength(clip: number | null): number {
  if (clip === null) return LENGTH.min;
  return Math.max(LENGTH.min, Math.min(LENGTH.max, clip + 0.6));
}

/**
 * How a clip starting `at` seconds in plays out in a celebration `length` long, in seconds from the clip's start: where it
 * stops (its own end, or the celebration's) and, when it plays for at least two fades' worth, where its fade-out starts
 * so it reaches silence there.
 */
export function clipPlan(clip: number, at: number, length: number): { stop: number; fadeFrom: number | null } {
  const stop = Math.max(0, Math.min(clip, length - at));
  return { stop, fadeFrom: stop >= CLIP_FADE * 2 ? stop - CLIP_FADE : null };
}

/**
 * The fighter's own colour from its drawing's pixels (RGBA): the average of the solid, saturated ones, so the black
 * ink and the white paper don't count. Null when the drawing has none (all ink).
 */
export function inkColour(px: ArrayLike<number>): string | null {
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i + 3 < px.length; i += 4) {
    const hi = Math.max(px[i], px[i + 1], px[i + 2]), lo = Math.min(px[i], px[i + 1], px[i + 2]);
    if (px[i + 3] > 200 && hi - lo > 60) { r += px[i]; g += px[i + 1]; b += px[i + 2]; n++; }
  }
  return n ? `rgb(${Math.round(r / n)},${Math.round(g / n)},${Math.round(b / n)})` : null;
}
