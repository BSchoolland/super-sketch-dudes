import type { GameEvent, State } from "../../../shared/types";
import { buildMix, panOf, voiceOn } from "./engine";
import { eventSound, HITS_PER_BATCH } from "./audio";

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
