import type { GameEvent, Move, State } from "../../../shared/types";
import { defOf } from "../../../shared/fighter";
import { C } from "../../../shared/config";
import { panOf, play } from "./engine";
import type { Voice } from "./engine";
import * as S from "./sounds";
import { music } from "./music";
import { playFighterSounds } from "./fighter-sounds";

export { music } from "./music";
export { setMusicVolume, setMuted, setVolume, unlockAudio } from "./engine";

const hitVary = 0.06;

export const sfx = {
  menuMove: (): void => play(S.menuMove, { vary: 0.03 }),
  menuConfirm: (): void => play(S.menuConfirm, { vary: 0 }),
  menuBack: (): void => play(S.menuBack, { vary: 0 }),
  countdown: (): void => play(S.countdown, { vary: 0 }),
  go: (): void => play(S.go, { vary: 0 }),
};

/** Whoosh weight for a move, or null when it has nothing to swing (grabs, throws, pure spawns). */
function swingWeight(id: string, mv: Move): 0 | 1 | 2 | null {
  const strikes = mv.hitboxes.filter((h) => !h.grab && !h.wind);
  if (!strikes.length || /grab|throw|pummel/i.test(id)) return null;
  if (mv.smash) return 2;
  const big = Math.max(...strikes.map((h) => h.damage)) >= 12;
  if (big || /special|dashAttack|fair|bair|dair/.test(id)) return 1;
  return 0;
}

/** A sound to play: its synth, where it sits and how much its pitch may wander; `delay` is in sim frames. */
export interface Cue { sound: (v: Voice) => void; x?: number; pan?: number; vary?: number; delay?: number }

/** The sound a sim event makes, or null. `late`: how many frames ago it happened (a move's whoosh lands on its first active frame). */
export function eventSound(state: State, e: GameEvent, late: number): Cue | null {
  switch (e.t) {
    case "hit": return { sound: (v) => S.hit(v, e.damage, e.fx, e.kb), x: e.x, vary: hitVary };
    case "shieldHit": return { sound: (v) => S.shieldHit(v, e.damage), x: e.x };
    case "parry": case "clash": return { sound: S.parry, x: e.x, vary: 0 };
    case "shieldBreak": return { sound: S.shieldBreak, x: e.x };
    case "land": return { sound: (v) => S.land(v, e.hard), x: e.x };
    case "jump": return { sound: (v) => S.jump(v, e.double), x: e.x };
    case "dash": return { sound: S.dash, x: e.x };
    case "tech": return { sound: S.tech, x: e.x };
    case "ledge": return { sound: S.ledge, x: e.x };
    case "grab": return { sound: S.grab, x: e.x };
    case "throw": return { sound: S.throwSound, x: e.x };
    case "ko": return { sound: S.ko, pan: e.side === "left" ? -0.8 : e.side === "right" ? 0.8 : panOf(e.x), vary: 0.03 };
    case "respawn": return { sound: S.respawn, x: e.x, vary: 0 };
    case "projectile": return { sound: (v) => S.projectile(v, e.kind), x: e.x, vary: 0.03 };
    case "end": return { sound: S.gameEnd, vary: 0 };
    case "suddenDeath": return { sound: S.suddenDeath, vary: 0 };
    case "move": {
      const f = state.fighters[e.slot];
      const mv = f && defOf(f).moves[e.move];
      if (!mv) return null;
      const w = swingWeight(e.move, mv);
      if (w === null) return null;
      const first = Math.min(...mv.hitboxes.filter((h) => !h.grab && !h.wind).map((h) => h.frames[0]));
      return { sound: (v) => S.swing(v, w), x: e.x, delay: Math.max(0, first - late) };
    }
    default: return null;
  }
}

/** More hits than this in one batch play as this many: a multi-hit flurry stays a flurry, not a wall. */
export const HITS_PER_BATCH = 3;

/** Sounds for one batch of sim events. */
export function playEvents(state: State, events: GameEvent[]): void {
  playFighterSounds(state, events);
  let hits = 0;
  for (const e of events) {
    if (e.t === "hit" && hits++ >= HITS_PER_BATCH) continue;
    const cue = eventSound(state, e, state.frame - e.frame);
    if (cue) play(cue.sound, { x: cue.x, pan: cue.pan, vary: cue.vary, delay: (cue.delay ?? 0) / 60 });
    if (e.t === "ko") music.duck();
    if (e.t === "end") music.muffle(true);
  }
}

/** Sounds that follow fighter state rather than events: the smash charge strain. */
export class StateSounds {
  private grain = new Map<number, number>();
  update(dt: number, state: State): void {
    for (const f of state.fighters) {
      if (f.action !== "smashCharge") { this.grain.delete(f.slot); continue; }
      const left = (this.grain.get(f.slot) ?? 0) - dt;
      if (left > 0) { this.grain.set(f.slot, left); continue; }
      this.grain.set(f.slot, S.CHARGE_EVERY);
      const level = Math.min(1, f.charge / C.SMASH_CHARGE_MAX);
      play((v) => S.charge(v, level), { x: f.x, vary: 0 });
    }
  }
}
