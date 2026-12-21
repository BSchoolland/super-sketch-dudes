import { clip, type Clip } from "./bank";
import type { Voice } from "./engine";

/**
 * What plays for each thing that happens. The clips themselves are recipes in tools/sfx/cues.py; here they are picked,
 * layered and scaled by how hard the thing happened.
 */

// ---- fight -------------------------------------------------------------------------------

/** The core of a hit by damage: [from this damage, clip, damage its own pitch and level are for]. */
const CORES: [number, Clip, number][] = [[17, "hit_huge", 21], [11.5, "hit_strong", 14], [6, "hit_medium", 8.5], [0, "hit_light", 3.5]];

/** What a hit's fx tag adds over the core. */
const FX: Partial<Record<string, Clip>> = {
  tip: "tip", heavy: "heavy", energy: "energy", slash: "slash", quake: "quake", guard: "guard", burst: "burst", fire: "fire",
};

export function hit(v: Voice, damage: number, fx: string, kb: number): void {
  const [, core, middle] = CORES.find(([from]) => damage >= from)!;
  // harder is lower and louder, so damage still reads between the four sizes
  const over = Math.max(-1, Math.min(1, (damage - middle) / middle));
  clip(v, core, { rate: 1 - over * 0.12, gain: 1 + over * 0.25 });
  const extra = FX[fx] ?? (damage >= 14 ? "heavy" : undefined);
  if (extra) clip(v, extra, { gain: 0.8 + Math.min(1, damage / 20) * 0.3 });
  if (kb > 140) {
    const far = Math.min(1, (kb - 140) / 160);
    clip(v, "launch", { delay: 0.03, rate: 1.1 - far * 0.2, gain: 0.6 + far * 0.6 });
  }
}

export function shieldHit(v: Voice, damage: number): void {
  if (damage < 10) clip(v, "shield_light", { rate: 1.1 - damage * 0.02, gain: 0.8 + damage * 0.03 });
  else clip(v, "shield_heavy", { rate: 1.1 - Math.min(damage, 20) * 0.01, gain: 0.7 + Math.min(damage, 20) * 0.02 });
}

export const parry = (v: Voice): void => clip(v, "parry");
export const shieldBreak = (v: Voice): void => clip(v, "shield_break");
export const land = (v: Voice, hard: boolean): void => clip(v, hard ? "land_hard" : "land_soft");
export const jump = (v: Voice, double: boolean): void => clip(v, double ? "jump_double" : "jump");
export const dash = (v: Voice): void => clip(v, "dash");

const SWINGS = ["swing_light", "swing_mid", "swing_smash"] as const;
export const swing = (v: Voice, weight: 0 | 1 | 2): void => clip(v, SWINGS[weight]);

/** How often a held smash charge asks for its next grain. */
export const CHARGE_EVERY = 0.07;
/** One grain of the smash charge, level 0..1: the stretch of the long strain that this much charge has reached. */
export function charge(v: Voice, level: number): void {
  const fade = 0.025;
  clip(v, "charge", { part: { from: level + (level === 1 ? Math.random() * 0.3 : 0), length: CHARGE_EVERY + fade, fade } });
}

export const tech = (v: Voice): void => clip(v, "tech");
export const ledge = (v: Voice): void => clip(v, "ledge");
export const grab = (v: Voice): void => clip(v, "grab");
export const throwSound = (v: Voice): void => clip(v, "throw");
export const ko = (v: Voice): void => clip(v, "ko");
export const respawn = (v: Voice): void => clip(v, "respawn");

const SHOTS = ["shot_flick", "shot_blow", "shot_zip"] as const;
/** Each kind of projectile keeps one voice and one pitch, so a fighter's shot is recognisable. */
export function projectile(v: Voice, kind: string): void {
  let h = 0;
  for (let i = 0; i < kind.length; i++) h = (h * 31 + kind.charCodeAt(i)) >>> 0;
  clip(v, SHOTS[h % 3], { rate: 0.8 + (Math.floor(h / 3) % 7) * 0.07 });
}

// ---- match flow ---------------------------------------------------------------------------

export const countdown = (v: Voice): void => clip(v, "countdown");
export const go = (v: Voice): void => clip(v, "go");
export const gameEnd = (v: Voice): void => clip(v, "game_end");
export const suddenDeath = (v: Voice): void => clip(v, "sudden_death");

// ---- menus --------------------------------------------------------------------------------

export const menuMove = (v: Voice): void => clip(v, "menu_move");
export const menuConfirm = (v: Voice): void => clip(v, "menu_confirm");
export const menuBack = (v: Voice): void => clip(v, "menu_back");
