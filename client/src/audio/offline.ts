import type { FighterDef, GameEvent, State } from "../../../shared/types";
import { buildMix, panOf, voiceOn, type Mix } from "./engine";
import { eventSound, HITS_PER_BATCH } from "./audio";
import { cueBuffer, type SoundOp } from "./fighter-sounds";
import type { SoundCue } from "../../../shared/gen/load";
import { BEAT, celebrationLength, clipPlan } from "../render/celebration-plan";
import * as S from "./sounds";

/** A sim event placed on a clip's timeline: `t` seconds in, played at `rate` (below 1 in slow motion: lower and slower). */
export interface TimedEvent { t: number; e: GameEvent; rate: number }

/**
 * The game's sound effects for a clip, rendered offline through the same mix the game plays them on, so a recorded
 * match gets the sounds it made, frame-accurate. A slowed event drops in pitch by its rate and its delays stretch.
 * Returns interleaved 16-bit stereo PCM as a WAV file, base64.
 */
export async function renderSfx(state: State, events: TimedEvent[], seconds: number, sampleRate = 48000): Promise<string> {
  const c = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate);
  const mix = buildMix(c, c.destination);
  mix.sfx.gain.value = 0.8;
  const perFrame = new Map<number, number>();
  for (const { t, e, rate } of events) {
    if (e.t === "hit") {
      const n = perFrame.get(e.frame) ?? 0;
      perFrame.set(e.frame, n + 1);
      if (n >= HITS_PER_BATCH) continue;
    }
    const cue = eventSound(state, e, 0);
    if (!cue) continue;
    const at = t + (cue.delay ?? 0) / 60 / rate;
    if (at >= seconds) continue;
    const v = voiceOn(mix, at, cue.pan ?? panOf(cue.x), cue.vary ?? 0.05);
    v.vary *= rate;
    cue.sound(v);
  }
  return wav(await c.startRendering());
}

/** A fighter sound op (fighter-sounds.ts) placed on a clip's timeline, `t` seconds in. */
export interface TimedOp { t: number; op: SoundOp }

/** A cue's buffer on the mix at `t`; `plan` stops it early, fading out over its last stretch. */
function clip(mix: Mix, cue: SoundCue, t: number, pan: number, plan: { stop: number; fadeFrom: number | null } | null): { source: AudioBufferSourceNode; gain: GainNode } {
  const buffer = cueBuffer(cue);
  if (!buffer) throw new Error(`fighter sound not loaded: ${cue.url}`);
  const v = voiceOn(mix, t, pan, 0);
  const source = mix.c.createBufferSource(); source.buffer = buffer;
  const gain = mix.c.createGain(); gain.gain.value = cue.gain;
  source.connect(gain); gain.connect(v.out);
  source.start(t);
  if (plan) {
    if (plan.fadeFrom !== null) { gain.gain.setValueAtTime(cue.gain, t + plan.fadeFrom); gain.gain.linearRampToValueAtTime(0, t + plan.stop); }
    source.stop(t + plan.stop);
  }
  return { source, gain };
}

/**
 * The fighters' own sounds for a clip, rendered offline on the game's mix: the ops a fight made, each at its place, and
 * the win celebration's sounds from `celebration.at` for `celebration.winner` (what Celebration plays live: its win
 * clip and, with a taunt drawing, its taunt clip; without a win clip the game's thud and sting). They play at their own
 * speed through slow motion. Returns a base64 WAV.
 */
export async function renderVoices(ops: TimedOp[], seconds: number, celebration: { at: number; winner: FighterDef } | null, sampleRate = 48000): Promise<string> {
  const c = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate);
  const mix = buildMix(c, c.destination);
  mix.sfx.gain.value = 0.8;
  const owned = new Map<number, { source: AudioBufferSourceNode; gain: GainNode }>();
  for (const { t, op } of [...ops].sort((a, b) => a.t - b.t)) {
    if (t >= seconds) continue;
    if (op.op === "cut") {
      const p = owned.get(op.slot);
      if (!p) continue;
      owned.delete(op.slot);
      p.gain.gain.setTargetAtTime(0, t, 0.015);
      p.source.stop(t + 0.08);
    } else {
      const voice = clip(mix, op.cue, t, panOf(op.x), null);
      if (op.owner) owned.set(op.owner.slot, voice);
    }
  }
  if (celebration) {
    const { at, winner } = celebration, sounds = winner.sounds;
    const secs = (name: string): number | null => { const cue = sounds?.[name]; return cue ? cueBuffer(cue)?.duration ?? null : null; };
    const win = secs("win"), length = celebrationLength(win);
    if (win !== null) clip(mix, sounds!.win, at, 0, clipPlan(win, 0, length));
    else {
      S.land(voiceOn(mix, at + BEAT.land, 0, 0), true);
      S.go(voiceOn(mix, at + BEAT.stamp, 0, 0));
    }
    const taunt = winner.moves.taunt && winner.sprite.cells.taunt ? secs("taunt") : null;
    if (taunt !== null) clip(mix, sounds!.taunt, at + BEAT.pose, 0, clipPlan(taunt, BEAT.pose, length));
  }
  return wav(await c.startRendering());
}

function wav(buf: AudioBuffer): string {
  const l = buf.getChannelData(0), r = buf.getChannelData(1), n = l.length;
  const b = new DataView(new ArrayBuffer(44 + n * 4));
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) b.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); b.setUint32(4, 36 + n * 4, true); str(8, "WAVEfmt "); b.setUint32(16, 16, true);
  b.setUint16(20, 1, true); b.setUint16(22, 2, true); b.setUint32(24, buf.sampleRate, true); b.setUint32(28, buf.sampleRate * 4, true);
  b.setUint16(32, 4, true); b.setUint16(34, 16, true); str(36, "data"); b.setUint32(40, n * 4, true);
  for (let i = 0; i < n; i++) {
    b.setInt16(44 + i * 4, Math.round(Math.max(-1, Math.min(1, l[i])) * 32767), true);
    b.setInt16(46 + i * 4, Math.round(Math.max(-1, Math.min(1, r[i])) * 32767), true);
  }
  const bytes = new Uint8Array(b.buffer);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
