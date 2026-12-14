// A fighter's sounds. You can't hear, so every command describes the audio as text: its length, its loudness over time
// (one mark per slice, where it starts and stops), how bright it is, whether it's clipped, and the words in it (speech
// recognition, lyrics included: look shows them for up to 15 s of audio, cut always; get doesn't).
//   npx tsx generator/tools/sound.ts get <url> <rawDir> [--section 12-15.5]   download into a new folder of its own under rawDir
//   npx tsx generator/tools/sound.ts look <file> [--from s] [--to s]           describe any audio file, or a stretch of it
//   npx tsx generator/tools/sound.ts cut <file> <sfxDir> <slot> [--keep-silence]
//       -> <sfxDir>/<slot>.mp3: the whole sound, silence trimmed off its ends, mono, levelled to -16 LUFS, 96 kbps;
//          refused if silent or clipped. It never shortens a sound: find one that's already the right length.
//   npx tsx generator/tools/sound.ts check <sfxDir>                            every finished sound, against what the game takes
import fs from "node:fs";
import path from "node:path";
import { cutSound, fetchSound, look, soundProblems } from "../sound";

const args = process.argv.slice(2);
const opt = (k: string): string | undefined => { const i = args.indexOf(`--${k}`); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const num = (k: string): number | undefined => { const v = opt(k); if (v === undefined) return undefined; const n = Number(v); if (!Number.isFinite(n)) throw new Error(`--${k} must be a number`); return n; };
const flag = (k: string): boolean => { const i = args.indexOf(`--${k}`); if (i >= 0) args.splice(i, 1); return i >= 0; };
const usage = () => { console.error("usage: sound.ts get <url> <rawDir> [--section a-b] | look <file> [--from s --to s] | cut <file> <sfxDir> <slot> [--keep-silence] | check <sfxDir>"); process.exit(2); };

try {
  const cmd = args.shift();
  if (cmd === "get") {
    const section = opt("section");
    const [url, raw] = args;
    if (!url || !raw) usage();
    const file = fetchSound(url, raw, section);
    console.log(`downloaded -> ${file}\n${look(file, undefined, undefined, "none").text}\nwords: not transcribed on download; look (up to 15 s) or cut shows them`);
  } else if (cmd === "look") {
    const from = num("from"), to = num("to");
    if (!args[0]) usage();
    console.log(look(args[0], from, to).text);
  } else if (cmd === "cut") {
    const keepSilence = flag("keep-silence");
    const [src, sfx, slot] = args;
    if (!src || !sfx || !slot) usage();
    const st = cutSound(src, sfx, slot, { keepSilence });
    console.log(`ready -> ${path.join(sfx, `${slot}.mp3`)}\n${st.text}`);
  } else if (cmd === "check") {
    if (!args[0]) usage();
    let bad = 0;
    for (const f of fs.readdirSync(args[0]).filter((x) => x.endsWith(".mp3")).sort()) {
      const st = look(path.join(args[0], f), undefined, undefined, "none");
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
