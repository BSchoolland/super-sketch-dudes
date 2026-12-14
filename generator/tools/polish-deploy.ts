// Upload the second pass: the fighter with its taunt, the taunt cell, the sounds. Usage:
//   npx tsx generator/tools/polish-deploy.ts <workDir> [--no-taunt "why this character can't have one"]
// Refuses unless the fighter plays exactly like the live one (stats, every move but the taunt, a frame-for-frame match,
// the CPU's study), the taunt is a real one, and every sound in sfx/sounds.json is there and passes. It writes the upload
// as <workDir>/polish.json; the worker sends it. Nothing else you changed leaves this checkout.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { polishGate, workOf } from "../polish-gate";

const args = process.argv.slice(2);
const i = args.indexOf("--no-taunt");
const noTaunt = i >= 0 ? args.splice(i, 2)[1]?.trim() ?? "" : undefined;
const [work] = args;
if (!work || noTaunt === "") { console.error('usage: npx tsx generator/tools/polish-deploy.ts <workDir> [--no-taunt "why"]'); process.exit(2); }
const base = JSON.parse(fs.readFileSync(path.join(work, "base", "bundle.json"), "utf8"));
const w = workOf(work, base.id, base);
const r = await polishGate(w, { requireTaunt: noTaunt === undefined });
for (const n of r.notes) console.log(`  note: ${n}`);
if (r.problems.length) {
  console.log(`FAILED:\n${r.problems.map((p) => `  - ${p}`).join("\n")}\n\nnot uploaded: fix the failures above and run again`);
  process.exit(1);
}
// taunt cells go up as 256-colour PNGs, like the rest
const squashed = (f: string) => execFileSync("python3", [new URL("../img/squash.py", import.meta.url).pathname, f], { maxBuffer: 16 << 20 }).toString("base64");
const payload = {
  source: r.bundle.source,
  cells: Object.fromEntries(r.tauntCells.map((c) => [c, squashed(path.join(w.cells, `${c}.png`))])),
  sounds: Object.fromEntries(Object.entries(r.sounds).map(([slot, d]) => [slot, { file: fs.readFileSync(path.join(w.sfx, `${slot}.mp3`)).toString("base64"), on: d.on, gain: d.gain }])),
  win: r.bundle.win,
  report: { sounds: Object.fromEntries(Object.entries(r.sounds).map(([slot, d]) => [slot, { on: d.on, gain: d.gain, what: d.what ?? "", from: d.from ?? "" }])), noTaunt: noTaunt ?? null, notes: r.notes },
};
fs.writeFileSync(path.join(work, "polish.json"), JSON.stringify(payload));
console.log(`OK: plays exactly like the live fighter. ${r.tauntCells.length ? `Taunt (${r.tauntCells.join(", ")})` : "No taunt"} and ${Object.keys(r.sounds).length} sounds ready to upload -> ${path.join(work, "polish.json")}`);
