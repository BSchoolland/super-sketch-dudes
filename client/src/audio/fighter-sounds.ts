import type { SoundCue } from "../../../shared/gen/load";
import type { Action, GameEvent, State } from "../../../shared/types";
import { roster } from "../../../shared/fighters/index";
import { defOf } from "../../../shared/fighter";
import { site } from "../base";
import { live, play } from "./engine";

/**
 * Each fighter's own sounds (bundle.sounds, from the character generator's second pass), over the synthesised core.
 * A move's "start" sound belongs to that move: it fades out fast when the fighter is knocked out of it, and the
 * fighter's next move with a sound replaces it. A move can have more sounds at later frames (`<move>@<frame>`, a charge's
 * release): each replaces the one playing the same way. A move's "hit" sound plays on its first hit of each use, so a
 * multi-hit move doesn't stack it, and a grab catching someone counts as its hit; a projectile's hit has its own (`<kind>@hit`), on every hit.
 */

/** The MEME SOUNDS setting: off, fighters play only the game's own sounds. */
let enabled = true;
export function setMemeSounds(on: boolean): void {
  enabled = on;
  if (!on) cutFighterSounds();
}
/** A fighter's own cue, if MEME SOUNDS is on. */
export const ownCue = (cue: SoundCue | undefined): SoundCue | null => (enabled && cue) || null;

/** Per file, its decoded sound; null while it loads or after it failed (reported once). */
const buffers = new Map<string, AudioBuffer | null>();
/** Per file, its load, settled either way. */
const loads = new Map<string, Promise<void>>();

/** Starts fetching and decoding the fighters' sounds. Never waited on: a sound not there yet just doesn't play. */
export function prepareFighterSounds(ids: readonly string[]): void {
  for (const id of new Set(ids)) for (const [slot, cue] of Object.entries(roster[id]?.sounds ?? {})) {
    if (buffers.has(cue.url)) continue;
    buffers.set(cue.url, null);
    loads.set(cue.url, decode(cue.url).then(
      (buffer) => { buffers.set(cue.url, buffer); },
      (error: unknown) => console.error(`fighter sound failed to load: ${id} ${slot} ${cue.url}`, error),
    ));
  }
}

/** Resolves once every sound asked for so far has loaded or failed: a clip's renderer waits, a match never does. */
export async function fighterSoundsSettled(): Promise<void> {
  await Promise.all(loads.values());
}

/** A cue's decoded sound, once it has loaded. */
export function cueBuffer(cue: SoundCue): AudioBuffer | null {
  return buffers.get(cue.url) ?? null;
}

async function decode(url: string): Promise<AudioBuffer> {
  const res = await fetch(new URL(url, new URL(site.base, location.href)));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return live().c.decodeAudioData(await res.arrayBuffer());
}

/** The "start" sound each fighter slot is playing, so being knocked out of the move can cut it. */
const playing = new Map<number, { move: string; source: AudioBufferSourceNode; gain: GainNode }>();

/** The move use (moveInstance) each fighter slot last played its move's hit sound for, and on what frame (a new match starts over at frame 0). */
const hitSounded = new Map<number, { instance: number; frame: number }>();

/** States a fighter is knocked into: a move's sound stops when its fighter lands in one. */
const KNOCKED: ReadonlySet<Action> = new Set<Action>(["hitstun", "tumble", "knockdown", "grabbed", "thrown", "shieldBreak", "dead", "respawn"]);

function cut(slot: number): void {
  const p = playing.get(slot);
  if (!p) return;
  playing.delete(slot);
  const t = p.gain.context.currentTime;
  p.gain.gain.setTargetAtTime(0, t, 0.015);
  p.source.stop(t + 0.08);
}

/** Stops every fighter's move sound: the character card's demo starting a showing over. */
export function cutFighterSounds(): void {
  for (const slot of [...playing.keys()]) cut(slot);
  reached.clear();
  hitSounded.clear();
}

/** How far into its move each fighter slot was when last looked at, for its frame sounds. */
const reached = new Map<number, { instance: number; frame: number }>();

/**
 * What a batch of sim events does to the fighters' sounds, in order: a cue starts (owned by a fighter's move when being
 * knocked out of the move should cut it), or a fighter's move sound is cut. `frame` is the sim frame it happens on.
 */
export type SoundOp =
  | { op: "play"; frame: number; cue: SoundCue; x: number; owner?: { slot: number; move: string } }
  | { op: "cut"; frame: number; slot: number };

/** The `<move>@<frame>` sounds of the frames each fighter's move went through since the last look. */
function frameSounds(state: State, ops: SoundOp[]): void {
  for (const f of state.fighters) {
    const move = f.action === "attack" || f.action === "attackHold" || f.action === "smashCharge" ? f.move : null;
    if (!move) { reached.delete(f.slot); continue; }
    const was = reached.get(f.slot);
    // a new move counts from its start (frame sounds are frame 1 on)
    const from = was && was.instance === f.moveInstance ? was.frame : 0;
    reached.set(f.slot, { instance: f.moveInstance, frame: f.frame });
    const sounds = defOf(f).sounds;
    if (!sounds) continue;
    for (let n = from + 1; n <= f.frame; n++) {
      const cue = ownCue(sounds[`${move}@${n}`]);
      if (!cue) continue;
      const frame = state.frame - (f.frame - n);
      ops.push({ op: "cut", frame, slot: f.slot }, { op: "play", frame, cue, x: f.x, owner: { slot: f.slot, move } });
    }
  }
}

function cueOf(state: State, slot: number, name: string): SoundCue | null {
  const f = state.fighters[slot];
  return f ? ownCue(defOf(f).sounds?.[name]) : null;
}

/** Starts a cue's buffer on the sfx bus; `plan` stops it early, fading out over its last stretch. */
function start(cue: SoundCue, buffer: AudioBuffer, at: { x?: number; pan?: number }, plan: { stop: number; fadeFrom: number | null } | null, onEnded: (source: AudioBufferSourceNode) => void, started: (source: AudioBufferSourceNode, gain: GainNode) => void): void {
  play((v) => {
    const source = v.c.createBufferSource(); source.buffer = buffer;
    const gain = v.c.createGain(); gain.gain.value = cue.gain;
    source.connect(gain); gain.connect(v.out);
    source.start(v.t);
    v.end = v.t + (plan?.stop ?? buffer.duration);
    if (plan) {
      if (plan.fadeFrom !== null) { gain.gain.setValueAtTime(cue.gain, v.t + plan.fadeFrom); gain.gain.linearRampToValueAtTime(0, v.t + plan.stop); }
      source.stop(v.t + plan.stop);
    }
    source.onended = () => { source.disconnect(); gain.disconnect(); onEnded(source); };
    started(source, gain);
  }, { ...at, vary: 0 });
}

function sound(cue: SoundCue, x: number, owner?: { slot: number; move: string }): void {
  const buffer = buffers.get(cue.url);
  if (!buffer) return;
  start(cue, buffer, { x }, null,
    (source) => { if (owner && playing.get(owner.slot)?.source === source) playing.delete(owner.slot); },
    (source, gain) => { if (owner) playing.set(owner.slot, { move: owner.move, source, gain }); });
}

/** A cue's length in seconds, once it has loaded. */
export function cueSeconds(cue: SoundCue): number | null {
  return buffers.get(cue.url)?.duration ?? null;
}

/** A cue played outside a match's events (the win celebration, the character card's demo), which its owner can fade. */
export interface CueVoice { fade(secs: number): void }

/** Plays a cue centred; `plan` (celebration-plan.ts clipPlan) stops it early with a fade. Null when it hasn't loaded. */
export function playCue(cue: SoundCue, plan: { stop: number; fadeFrom: number | null } | null = null): CueVoice | null {
  if (!enabled) return null;
  const buffer = buffers.get(cue.url);
  if (!buffer) return null;
  let voice: { source: AudioBufferSourceNode; gain: GainNode } | null = null;
  let ended = false;
  start(cue, buffer, { pan: 0 }, plan, () => { ended = true; }, (source, gain) => { voice = { source, gain }; });
  return {
    fade(secs) {
      if (!voice || ended) return;
      const { source, gain } = voice, t = gain.context.currentTime;
      gain.gain.cancelScheduledValues(t);
      gain.gain.setValueAtTime(gain.gain.value, t);
      gain.gain.linearRampToValueAtTime(0, t + secs);
      source.stop(t + secs);
    },
  };
}

/** What one batch of sim events does to the fighters' own sounds. */
export function fighterSoundOps(state: State, events: readonly GameEvent[]): SoundOp[] {
  const ops: SoundOp[] = [];
  for (const e of events) {
    switch (e.t) {
      case "move": {
        const cue = cueOf(state, e.slot, e.move);
        if (cue?.on !== "start") break;
        ops.push({ op: "cut", frame: e.frame, slot: e.slot }, { op: "play", frame: e.frame, cue, x: e.x, owner: { slot: e.slot, move: e.move } });
        break;
      }
      case "hit":
      case "grab": {
        const name = e.t === "hit" && e.proj !== undefined ? `${e.proj}@hit` : e.move;
        if (name === undefined) break;
        const cue = cueOf(state, e.attacker, name);
        if (cue?.on !== "hit") break;
        if (e.t === "grab" || e.proj === undefined) {
          const instance = state.fighters[e.attacker].moveInstance, last = hitSounded.get(e.attacker);
          if (last && last.instance === instance && last.frame <= e.frame) break;
          hitSounded.set(e.attacker, { instance, frame: e.frame });
        }
        ops.push({ op: "play", frame: e.frame, cue, x: e.x });
        break;
      }
      case "hookError": ops.push({ op: "cut", frame: e.frame, slot: e.slot }); break;
      // a KO plays the game's own sting, never the fighter's (older bundles still carry a ko sound)
      case "ko": ops.push({ op: "cut", frame: e.frame, slot: e.slot }); break;
    }
  }
  frameSounds(state, ops);
  for (const f of state.fighters) if (KNOCKED.has(f.action)) ops.push({ op: "cut", frame: state.frame, slot: f.slot });
  return ops;
}

/** The fighters' own sounds for one batch of sim events. */
export function playFighterSounds(state: State, events: readonly GameEvent[]): void {
  for (const o of fighterSoundOps(state, events)) {
    if (o.op === "cut") cut(o.slot);
    else sound(o.cue, o.x, o.owner);
  }
}
