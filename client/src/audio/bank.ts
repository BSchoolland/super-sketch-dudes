import url from "./bank.mp3?url";
import { CLIPS } from "./bank-map";
import type { Voice } from "./engine";

/**
 * The game's own sounds, pre-rendered by tools/sfx into one file, decoded once and cut into clips. Playing one is a
 * buffer source and a gain, so a busy fight costs next to nothing.
 */
export type Clip = keyof typeof CLIPS;

const RATE = 48000;
const clips = new Map<Clip, AudioBuffer[]>();

/** The file, asked for again after 2 and 8 seconds: one dropped request would otherwise mute the whole visit. */
async function download(): Promise<ArrayBuffer> {
  for (const wait of [2, 8, null]) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.arrayBuffer();
    } catch (err) {
      if (wait === null) throw err;
      console.error(`sound effects failed to download, trying again in ${wait} s`, err);
      await new Promise((again) => setTimeout(again, wait * 1000));
    }
  }
  throw new Error("unreachable");
}

async function load(): Promise<void> {
  const file = await download();
  // an offline context decodes before the page has been touched, when a live one may not exist yet
  const pcm = (await new OfflineAudioContext(1, 1, RATE).decodeAudioData(file)).getChannelData(0);
  const click = pcm.subarray(0, RATE / 2).findIndex((x) => Math.abs(x) > 0.3);
  if (click < 0) throw new Error("no opening click");
  for (const [name, { takes }] of Object.entries(CLIPS)) {
    clips.set(name as Clip, takes.map(([at, length]) => {
      const from = click + Math.round(at * RATE), n = Math.round(length * RATE);
      const buffer = new AudioBuffer({ length: n, sampleRate: RATE, numberOfChannels: 1 });
      buffer.copyToChannel(pcm.subarray(from, from + n), 0);
      return buffer;
    }));
  }
}

/** Settles when the sounds can play. Nothing waits on it but the offline reel: a sound asked for earlier stays silent. */
export const bankReady: Promise<void> = load();
bankReady.catch((err) => console.error("sound effects failed to load", err));

/** The take each clip played last, so the next one differs. */
const last = new Map<Clip, number>();

export interface Playing {
  gain?: number;
  rate?: number;
  delay?: number;
  /** Play only a stretch: from this second, for this long, faded at both ends. */
  part?: { from: number; length: number; fade: number };
}

export function clip(v: Voice, name: Clip, o: Playing = {}): void {
  const buffers = clips.get(name);
  if (!buffers) return;
  let take = Math.floor(Math.random() * buffers.length);
  if (take === last.get(name)) take = (take + 1) % buffers.length;
  last.set(name, take);
  const { send, takes } = CLIPS[name];
  const t = v.t + (o.delay ?? 0), rate = (o.rate ?? 1) * v.vary, level = takes[take][2] * (o.gain ?? 1);
  const src = v.c.createBufferSource(); src.buffer = buffers[take]; src.playbackRate.value = rate;
  const g = v.c.createGain(); g.gain.value = level;
  src.connect(g); g.connect(v.out);
  v.send.gain.value = Math.max(v.send.gain.value, send);
  let end = t + buffers[take].duration / rate;
  if (o.part) {
    const { from, length, fade } = o.part;
    end = t + length;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + fade);
    g.gain.setValueAtTime(level, end - fade);
    g.gain.linearRampToValueAtTime(0, end);
    src.start(t, from, length * rate);
  } else src.start(t);
  v.end = Math.max(v.end, end);
}
