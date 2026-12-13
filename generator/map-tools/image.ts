// An image made from the maker's drawing by the image model (codex's image tool on Ben's ChatGPT login): a backdrop,
// a far layer, a thing the drawing doesn't show. Usage: npx tsx generator/map-tools/image.ts <reference.png> <out.png> --prompt "…"
// The image comes back on a flat paper background; generator/map-tools/key.py makes that see-through.
// Look at every image before it ships: anything it added that generator/moderate.ts would block must not go in.
import fs from "node:fs";
import { codexBusy, drawSheetCodex } from "../codex-sheet";

const args = process.argv.slice(2);
const i = args.indexOf("--prompt");
const prompt = i >= 0 ? args[i + 1] : "";
const [ref, out] = args.filter((a, k) => !a.startsWith("--") && (k === 0 || args[k - 1] !== "--prompt"));
if (!ref || !out || !prompt) { console.error('usage: npx tsx generator/map-tools/image.ts <reference.png> <out.png> --prompt "…"'); process.exit(2); }
if (!fs.existsSync(ref)) { console.error(`no reference image at ${ref}`); process.exit(2); }

const busy = await codexBusy();
if (busy) {
  console.error(`the image model isn't available for maps right now (${busy}). Draw what you needed with the kit instead (marker strokes, coloring in), in the maker's colors.`);
  process.exit(3);
}
try {
  const r = await drawSheetCodex(ref, out, prompt);
  console.log(`wrote ${out} in ${(r.ms / 1000).toFixed(0)}s`);
} catch (e) {
  const why = e instanceof Error ? e.message : String(e);
  // a refusal (usually the image reads as someone else's character) comes back the same every time
  if (/safety|refus|blocked|moderation/i.test(why)) console.error(`refused by the image model's safety system; retrying won't help. Draw it yourself with the kit. (${why.slice(0, 300)})`);
  else console.error(`image failed: ${why.slice(0, 500)}`);
  process.exit(1);
}
