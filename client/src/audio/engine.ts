/** One sound being played: a panned input into the mix, when it starts, and when its last source stops. */
export interface Voice {
  c: BaseAudioContext;
  /** Panned input for this sound; feeds the dry bus and the reverb send. */
  out: AudioNode;
  /** Reverb send level, 0..1. */
  send: GainNode;
  t: number;
  /** Random pitch factor for this trigger, so repeats don't machine-gun. */
  vary: number;
  /** When the last of this voice's sources has stopped; the sounds push it out as they schedule. */
  end: number;
}

/** A stereo room: decaying noise that darkens as it fades. */
function roomImpulse(c: BaseAudioContext, seconds = 1.8): AudioBuffer {
  const sr = c.sampleRate, len = Math.floor(sr * seconds);
  const ir = c.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const cut = 0.9 - t * 0.8;
      lp += (Math.random() * 2 - 1 - lp) * cut;
      d[i] = lp * Math.pow(1 - t, 3.2) * (i < sr * 0.012 ? i / (sr * 0.012) : 1);
    }
  }
  return ir;
}

/**
 * The live audio graph. Sound effects: voice → panner → sfx bus (+ room send) → limiter → ceiling → out.
 * Music runs on its own bus beside the limiter, so hits never pump the song; KOs duck it on purpose.
 */
export interface Mix {
  c: BaseAudioContext;
  sfx: GainNode;
  room: ConvolverNode;
  music: GainNode;
}

/**
 * The limiter lets the first milliseconds of a pile-up through, louder than full scale: this rounds them off, and
 * leaves the music room on top. Untouched below 0.6, never past 0.85.
 */
const CEILING_SPAN = 4;
const CEILING = Float32Array.from({ length: 4097 }, (_, i) => {
  const x = (i / 2048 - 1) * CEILING_SPAN, a = Math.abs(x);
  return a < 0.6 ? x : Math.sign(x) * (0.6 + 0.25 * Math.tanh((a - 0.6) / 0.25));
});

/** Builds the sfx and music buses on any context; the offline sound reel uses the same graph. */
export function buildMix(c: BaseAudioContext, dest: AudioNode): Mix {
  const limiter = c.createDynamicsCompressor();
  limiter.threshold.value = -10; limiter.knee.value = 6; limiter.ratio.value = 12; limiter.attack.value = 0.002; limiter.release.value = 0.15;
  const sfx = c.createGain();
  const room = c.createConvolver(); room.buffer = roomImpulse(c);
  const roomReturn = c.createGain(); roomReturn.gain.value = 0.55;
  sfx.connect(limiter); room.connect(roomReturn); roomReturn.connect(limiter);
  const ceiling = c.createWaveShaper(); ceiling.curve = CEILING;
  const into = c.createGain(); into.gain.value = 1 / CEILING_SPAN;
  limiter.connect(into); into.connect(ceiling); ceiling.connect(dest);
  const music = c.createGain();
  music.connect(dest);
  return { c, sfx, room, music };
}

export function voiceOn(mix: Mix, t: number, pan: number, vary: number): Voice {
  const c = mix.c;
  const out = c.createStereoPanner(); out.pan.value = Math.max(-1, Math.min(1, pan));
  const send = c.createGain(); send.gain.value = 0.12;
  out.connect(mix.sfx); out.connect(send); send.connect(mix.room);
  return { c, out, send, t, end: t, vary: 1 + (Math.random() * 2 - 1) * vary };
}

let ctx: AudioContext | null = null;
let mix: (Mix & { c: AudioContext }) | null = null;
const volumes = { sfx: 0.8, music: 0.5 };
/** The tracks are mastered around -15 LUFS; this sits them under the fight at any MUSIC setting. */
const MUSIC_TRIM = 0.4;

export function live(): Mix & { c: AudioContext } {
  if (mix) return mix;
  ctx = new AudioContext({ latencyHint: "interactive" });
  mix = { ...buildMix(ctx, ctx.destination), c: ctx };
  applyVolumes();
  return mix;
}

export function unlockAudio(): void {
  live();
  if (ctx!.state === "suspended") ctx!.resume().catch((err) => console.error("audio resume failed", err));
}
for (const ev of ["keydown", "pointerdown", "touchstart"]) window.addEventListener(ev, unlockAudio, { passive: true });

export function running(): (Mix & { c: AudioContext }) | null { return ctx?.state === "running" ? mix : null; }

let muted = false;
function applyVolumes(): void {
  if (!mix) return;
  mix.sfx.gain.value = muted ? 0 : volumes.sfx;
  mix.music.gain.value = muted ? 0 : volumes.music * MUSIC_TRIM;
}
export function setVolume(v: number): void { volumes.sfx = v; applyVolumes(); }
export function setMusicVolume(v: number): void { volumes.music = v; applyVolumes(); }
/** CrazyGames' mute, over the player's own volumes. */
export function setMuted(on: boolean): void { muted = on; applyVolumes(); }

/** Screen x in world units → stereo position. Stages are ~±1250 wide; keep it off the hard edges. */
export const panOf = (x: number | undefined): number => (x === undefined ? 0 : Math.max(-1, Math.min(1, x / 1100)) * 0.7);

/** Run a sound on the live mix. vary is the random pitch spread; musical cues pass 0. */
export function play(sound: (v: Voice) => void, opts: { x?: number; pan?: number; delay?: number; vary?: number } = {}): void {
  const m = running();
  if (!m) return;
  const v = voiceOn(m, m.c.currentTime + 0.005 + (opts.delay ?? 0), opts.pan ?? panOf(opts.x), opts.vary ?? 0.05);
  sound(v);
  // A finished voice stays wired into the mix otherwise, and WebKit keeps rendering it, silent, forever: a minute of
  // fighting buried an iPhone's audio thread.
  setTimeout(() => { v.out.disconnect(); v.send.disconnect(); }, (v.end - m.c.currentTime) * 1000 + 250);
}
