// A fighter's sounds, for an agent that can't hear: fetching them into their own folders, cutting and levelling them to
// the game's standard, and describing any audio as text (how loud it is over time, where it starts, how bright it is).
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { soundSlot, SOUND_SLOT_WORDS } from "../shared/gen/load";

const TRANSCRIBE = path.join(path.dirname(fileURLToPath(import.meta.url)), "transcribe.py");

/** The level every fighter's sound is cut to (the game's 1.0 gain), in LUFS. */
export const SOUND_LUFS = -16;
const LUFS_SLACK = 1.5, MAX_TRUE_PEAK = -0.5, SILENT_LUFS = -45;
const RATE = 16_000;

function run(cmd: string, args: string[], opts: { input?: Buffer; maxBuffer?: number } = {}): { out: Buffer; err: string } {
  const r = spawnSync(cmd, args, { input: opts.input, maxBuffer: opts.maxBuffer ?? 256 << 20 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 4).join(" ")}…: ${r.stderr.toString().trim().split("\n").slice(-3).join(" | ")}`);
  return { out: r.stdout, err: r.stderr.toString() };
}

const range = (from?: number, to?: number): string[] => [...(from !== undefined ? ["-ss", String(from)] : []), ...(to !== undefined ? ["-to", String(to)] : [])];

/** Mono 16 kHz samples, -1..1. */
function samples(file: string, from?: number, to?: number): Float32Array {
  const { out } = run("ffmpeg", ["-v", "error", ...range(from, to), "-i", file, "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"]);
  const pcm = new Int16Array(out.buffer, out.byteOffset, Math.floor(out.length / 2));
  return Float32Array.from(pcm, (v) => v / 32768);
}

/** Integrated loudness and true peak. Short sounds are padded with silence first: loudness is measured over 400 ms blocks. */
function loudness(file: string, from?: number, to?: number): { lufs: number; truePeak: number } {
  const { err } = run("ffmpeg", ["-hide_banner", "-nostats", ...range(from, to), "-i", file, "-af", "apad=whole_dur=3,ebur128=peak=true", "-f", "null", "-"]);
  const summary = err.slice(err.lastIndexOf("Summary:"));
  const lufs = Number(/I:\s+(-?[\d.]+|-inf) LUFS/.exec(summary)?.[1] ?? NaN);
  const truePeak = Number(/Peak:\s+(-?[\d.]+|-inf) dBFS/.exec(summary)?.[1] ?? NaN);
  return { lufs: Number.isFinite(lufs) ? lufs : -Infinity, truePeak: Number.isFinite(truePeak) ? truePeak : -Infinity };
}

export interface SoundStats { seconds: number; lufs: number; truePeak: number; clipped: number; channels: number; codec: string; text: string; /** What it says, as Whisper heard it ("" for no words). */ words: string }

/** The words in an audio file (or a stretch of it), as Whisper hears them. */
export function wordsIn(file: string, from?: number, to?: number): string {
  let src = file, tmp: string | null = null;
  if (from !== undefined || to !== undefined) {
    tmp = path.join(fs.mkdtempSync(path.join(path.dirname(file), ".words-")), "part.wav");
    run("ffmpeg", ["-v", "error", ...range(from, to), "-i", file, tmp]);
    src = tmp;
  }
  try {
    const said = JSON.parse(run("python3", ["-E", TRANSCRIBE, src]).out.toString()) as Record<string, string>;
    return said[src];
  } finally {
    if (tmp) fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  }
}

const db = (x: number) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
const BARS = " ▁▂▃▄▅▆▇█";

/** The longest stretch `look` transcribes by itself: past it, the agent narrows the range or cuts the sound. */
export const WORDS_MAX_SECONDS = 15;
const wordsLine = (words: string) => (words ? `words (as speech recognition heard them, lyrics included): "${words}"` : "words: none heard");

/**
 * What an audio file (or a stretch of it) sounds like, as text. `words`: "short" transcribes it only up to
 * WORDS_MAX_SECONDS, "none" leaves the words out.
 */
export function look(file: string, from?: number, to?: number, words: "short" | "none" = "short"): SoundStats {
  const s = samples(file, from, to);
  const seconds = s.length / RATE;
  const probe = JSON.parse(run("ffprobe", ["-v", "error", "-show_streams", "-select_streams", "a:0", "-of", "json", file]).out.toString()).streams?.[0] ?? {};
  const { lufs, truePeak } = loudness(file, from, to);
  const clipped = clipFraction(file, from, to);
  const said = words === "short" && seconds <= WORDS_MAX_SECONDS ? wordsIn(file, from, to) : null;
  // one mark per window: 50 ms for a short sound, longer for a long recording, so a line stays readable
  const win = seconds <= 4 ? 0.05 : seconds <= 30 ? 0.25 : 1;
  const n = Math.max(1, Math.ceil(seconds / win)), per = Math.max(1, Math.round(win * RATE));
  const rms: number[] = [], zc: number[] = [];
  for (let i = 0; i < n; i++) {
    let sum = 0, cross = 0;
    const a = i * per, b = Math.min(s.length, a + per);
    for (let k = a; k < b; k++) { sum += s[k] * s[k]; if (k > a && (s[k] >= 0) !== (s[k - 1] >= 0)) cross++; }
    rms.push(db(Math.sqrt(sum / Math.max(1, b - a))));
    zc.push(b > a ? cross / ((b - a) / RATE) / 2 : 0);
  }
  const mark = (v: number) => BARS[Math.max(0, Math.min(8, Math.round((v + 60) / 60 * 8)))];
  const lines: string[] = [];
  const start = from ?? 0;
  for (let i = 0; i < n; i += 40) lines.push(`  ${(start + i * win).toFixed(2).padStart(7)}s |${rms.slice(i, i + 40).map(mark).join("")}|`);
  const loud = rms.map((v, i) => [v, i] as const).filter(([v]) => v > -40);
  const on = loud.length ? loud[0][1] * win : null, off = loud.length ? (loud[loud.length - 1][1] + 1) * win : null;
  const onsets = rms.flatMap((v, i) => (i > 0 && v > -35 && v - rms[i - 1] >= 12 ? [(start + i * win).toFixed(2)] : [])).slice(0, 12);
  const active = zc.filter((_, i) => rms[i] > -40);
  const hz = active.length ? active.reduce((x, y) => x + y, 0) / active.length : 0;
  const tone = hz < 250 ? "low and boomy" : hz < 900 ? "low-mid" : hz < 2500 ? "mid, voice-like range" : hz < 5000 ? "bright" : "hissy or noisy";
  const text = [
    `${path.basename(file)}: ${seconds.toFixed(2)} s, ${lufs.toFixed(1)} LUFS, true peak ${truePeak.toFixed(1)} dBTP, ${probe.channels ?? "?"} channel(s), ${probe.codec_name ?? "?"} ${probe.sample_rate ? `${Math.round(probe.sample_rate / 1000)} kHz` : ""}`,
    `loudness over time (each mark ${win * 1000} ms; blank silent, █ full):`,
    ...lines,
    on === null ? "no sound above -40 dBFS anywhere: it's silent" : `sound from ${(start + on).toFixed(2)} s to ${(start + off!).toFixed(2)} s${onsets.length ? `; sudden starts at ${onsets.join(", ")} s` : ""}`,
    `tone: ${tone} (zero crossings about ${Math.round(hz)} Hz)${clipped ? `; ${(clipped * 100).toFixed(2)}% of it clipped flat` : ""}`,
    ...(said !== null ? [wordsLine(said)] : words === "short" ? [`words: not transcribed past ${WORDS_MAX_SECONDS} s; look at a stretch of it (--from/--to) or cut it to read them`] : []),
  ].join("\n");
  return { seconds, lufs, truePeak, clipped, channels: probe.channels ?? 0, codec: probe.codec_name ?? "", text, words: said ?? "" };
}

/** The share of samples, at the file's own rate and channels, in flat tops: runs of 3 or more at full scale. */
function clipFraction(file: string, from?: number, to?: number): number {
  const { out } = run("ffmpeg", ["-v", "error", ...range(from, to), "-i", file, "-f", "s16le", "-"]);
  const pcm = new Int16Array(out.buffer, out.byteOffset, Math.floor(out.length / 2));
  let flat = 0, runLen = 0;
  for (const v of pcm) {
    if (Math.abs(v) >= 32440) runLen++;
    else { if (runLen >= 3) flat += runLen; runLen = 0; }
  }
  if (runLen >= 3) flat += runLen;
  return pcm.length ? flat / pcm.length : 0;
}

/** What's wrong with a finished sound for `slot`, or nothing. */
export function soundProblems(slot: string, st: SoundStats): string[] {
  const p: string[] = [];
  if (st.lufs < SILENT_LUFS) p.push(`it's silent (${st.lufs.toFixed(1)} LUFS)`);
  else if (Math.abs(st.lufs - SOUND_LUFS) > LUFS_SLACK) p.push(`its loudness is ${st.lufs.toFixed(1)} LUFS, not ${SOUND_LUFS}: cut it again with the sound tool`);
  if (st.truePeak > MAX_TRUE_PEAK) p.push(`it peaks at ${st.truePeak.toFixed(1)} dBTP: over ${MAX_TRUE_PEAK}, it would distort`);
  if (st.clipped > 0.02) p.push(`${(st.clipped * 100).toFixed(1)}% of it is clipped: it will sound distorted`);
  if (st.seconds < 0.05) p.push(`it's ${st.seconds.toFixed(2)} s: too short to hear`);
  if (st.codec !== "mp3" || st.channels !== 1) p.push(`it's ${st.channels}-channel ${st.codec}, not mono mp3: cut it with the sound tool`);
  return p;
}

/**
 * Downloads `url` into a new folder of its own under `rawDir` (a direct audio or video file with curl, anything else a
 * page yt-dlp knows, `section` "a-b" seconds of it). Returns the file. What comes down is data: it's only ever decoded.
 */
export function fetchSound(url: string, rawDir: string, section?: string): string {
  if (!/^https?:\/\//.test(url)) throw new Error("only http(s) URLs");
  fs.mkdirSync(rawDir, { recursive: true });
  let n = 1;
  while (fs.existsSync(path.join(rawDir, String(n)))) n++;
  const dir = path.join(rawDir, String(n));
  fs.mkdirSync(dir);
  const file = path.join(dir, "download");
  const r = spawnSync("curl", ["-sSL", "--max-time", "60", "--max-filesize", "40000000", "-A", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
    "-o", file, "-w", "%{http_code} %{content_type}", "--", url], { encoding: "utf8" });
  const [code, type = ""] = (r.stdout ?? "").trim().split(" ");
  const media = r.status === 0 && code.startsWith("2") && /^(audio|video)\/|application\/ogg|octet-stream/.test(type);
  if (media) {
    const ext = (/\.(mp3|ogg|oga|wav|m4a|aac|flac|opus|webm|mp4)(\?|$)/i.exec(url)?.[1] ?? type.split("/")[1]?.split(/[;+]/)[0] ?? "bin").toLowerCase();
    const named = path.join(dir, `sound.${ext}`);
    fs.renameSync(file, named);
    return named;
  }
  fs.rmSync(file, { force: true });
  const y = spawnSync("yt-dlp", ["--no-playlist", "--no-progress", "-x", "--audio-format", "wav", "--max-filesize", "60M", "-o", path.join(dir, "sound.%(ext)s"),
    ...(section ? ["--download-sections", `*${section}`] : []), "--", url], { encoding: "utf8", timeout: 180_000 });
  const got = fs.readdirSync(dir).filter((f) => f.startsWith("sound."));
  if (y.status !== 0 || !got.length) {
    throw new Error(`no sound came down from ${url} (curl: HTTP ${code} ${type}; yt-dlp: ${(y.stderr || y.stdout || "").trim().split("\n").slice(-2).join(" | ")}). ` +
      "If it's a page with a player on it, open the page and get the .mp3/.ogg/.wav link itself (myinstants pages have one under /media/sounds/).");
  }
  return path.join(dir, got[0]);
}

/**
 * `src` (from..to seconds, played `speed` times as fast and as high) as `<sfxDir>/<slot>.mp3`: mono, silence trimmed
 * off both ends, levelled to SOUND_LUFS under a limiter, 96 kbps. Throws, leaving nothing, if the result is silent,
 * or clipped.
 */
export function cutSound(src: string, sfxDir: string, slot: string, o: { keepSilence?: boolean } = {}): SoundStats {
  if (!soundSlot(slot)) throw new Error(`slot ${slot}: ${SOUND_SLOT_WORDS}`);
  fs.mkdirSync(sfxDir, { recursive: true });
  const tmp = path.join(sfxDir, `.${slot}.wav`), out = path.join(sfxDir, `${slot}.mp3`);
  const trim = "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.01";
  const filters = [
    "aformat=channel_layouts=mono", "aresample=48000",
    ...(o.keepSilence ? [] : [trim, "areverse", trim, "areverse"]),
    "afade=t=in:d=0.004", "areverse", "afade=t=in:d=0.02", "areverse",
  ];
  try {
    run("ffmpeg", ["-v", "error", "-y", "-i", src, "-af", filters.join(","), tmp]);
    const raw = look(tmp, undefined, undefined, "none");
    if (raw.lufs < SILENT_LUFS) throw new Error(`that stretch is silent (${raw.lufs.toFixed(1)} LUFS): find another sound`);
    if (raw.clipped > 0.02) throw new Error(`${(raw.clipped * 100).toFixed(1)}% of that stretch is clipped (distorted at the source): find a cleaner copy`);
    let gain = SOUND_LUFS - raw.lufs;
    let st: SoundStats | null = null;
    // a peaky sound loses loudness to the limiter: once more with the shortfall made up
    for (let pass = 0; pass < 2; pass++) {
      run("ffmpeg", ["-v", "error", "-y", "-i", tmp, "-af", `volume=${gain.toFixed(2)}dB,alimiter=limit=0.84:attack=1:release=40:level=false`, "-ac", "1", "-ar", "48000", "-c:a", "libmp3lame", "-b:a", "96k", out]);
      st = look(out, undefined, undefined, "none");
      if (Math.abs(st.lufs - SOUND_LUFS) <= LUFS_SLACK / 2) break;
      gain += Math.min(6, SOUND_LUFS - st.lufs);
    }
    const problems = soundProblems(slot, st!);
    if (problems.length) throw new Error(`${slot}.mp3 isn't usable: ${problems.join("; ")}\n${st!.text}`);
    const words = wordsIn(out);
    return { ...st!, words, text: `${st!.text}\n${wordsLine(words)}` };
  } catch (e) {
    fs.rmSync(out, { force: true });
    throw e;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
