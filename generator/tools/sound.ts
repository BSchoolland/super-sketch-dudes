// A fighter's sounds. You can't hear, so every command describes the audio as text: its length, its loudness over time
// (one mark per slice, where it starts and stops), how bright it is, whether it's clipped, and every word said in it
// with its time (Whisper).
//   npx tsx generator/tools/sound.ts get <url> <rawDir> [--section 12-15.5]   download into a new folder of its own under rawDir
//   npx tsx generator/tools/sound.ts look <file> [--from s] [--to s]           describe any audio file, or a stretch of it
//   npx tsx generator/tools/sound.ts cut <file> <sfxDir> <slot> [--from s] [--to s] [--speed 1.3] [--keep-silence]
//       -> <sfxDir>/<slot>.mp3: mono, trimmed, levelled to -16 LUFS, 96 kbps; warns if it drops a word; refused if it comes
//          out silent, clipped or too long (moves 4 s, ko, win and taunt 6 s)
//   npx tsx generator/tools/sound.ts check <sfxDir>                            every finished sound, against what the game takes
import fs from "node:fs";
import path from "node:path";
import { cutSound, fetchSound, look, soundProblems, words, wordsText } from "../sound";

const args = process.argv.slice(2);
const opt = (k: string): string | undefined => { const i = args.indexOf(`--${k}`); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const num = (k: string): number | undefined => { const v = opt(k); if (v === undefined) return undefined; const n = Number(v); if (!Number.isFinite(n)) throw new Error(`--${k} must be a number`); return n; };
const flag = (k: string): boolean => { const i = args.indexOf(`--${k}`); if (i >= 0) args.splice(i, 1); return i >= 0; };
const usage = () => { console.error("usage: sound.ts get <url> <rawDir> [--section a-b] | look <file> [--from s --to s] | cut <file> <sfxDir> <slot> [--from s --to s --speed x --keep-silence] | check <sfxDir>"); process.exit(2); };

try {
  const cmd = args.shift();
  if (cmd === "get") {
    const section = opt("section");
    const [url, raw] = args;
    if (!url || !raw) usage();
    const file = fetchSound(url, raw, section);
    console.log(`downloaded -> ${file}\n${look(file).text}\n${wordsText(words(file))}`);
  } else if (cmd === "look") {
    const from = num("from"), to = num("to");
    if (!args[0]) usage();
    console.log(`${look(args[0], from, to).text}\n${wordsText(words(args[0]).filter((w) => w.end > (from ?? 0) && w.start < (to ?? Infinity)))}`);
  } else if (cmd === "cut") {
    const from = num("from"), to = num("to"), speed = num("speed"), keepSilence = flag("keep-silence");
    const [src, sfx, slot] = args;
    if (!src || !sfx || !slot) usage();
    const st = cutSound(src, sfx, slot, { from, to, speed, keepSilence });
    const out = path.join(sfx, `${slot}.mp3`);
    console.log(`ready -> ${out}\n${st.text}\n${wordsText(words(out))}${st.warning ? `\n${st.warning}` : ""}`);
  } else if (cmd === "check") {
    if (!args[0]) usage();
    let bad = 0;
    for (const f of fs.readdirSync(args[0]).filter((x) => x.endsWith(".mp3")).sort()) {
      const st = look(path.join(args[0], f));
      const p = soundProblems(f.replace(/\.mp3$/, ""), st);
      if (p.length) bad++;
      console.log(`${p.length ? "FAIL" : "ok  "} ${f}: ${st.seconds.toFixed(2)} s, ${st.lufs.toFixed(1)} LUFS${p.length ? `: ${p.join("; ")}` : ""}`);
    }
    process.exit(bad ? 1 : 0);
  } else usage();
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
