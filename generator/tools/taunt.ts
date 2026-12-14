// The fighter's taunt pose, drawn from the drawing and cut into <cellsDir>/taunt.png at the fighter's scale.
// Usage: npx tsx generator/tools/taunt.ts <drawing.png> <cellsDir> "<what the body and face are doing in the taunt>" [--cell taunt-<form> | --cell win]
// (--cell win draws a victory pose instead, for the win celebration)
// Writes <cellsDir>/<cell>-sheet.png (left: the fighter at rest, a size reference; right: the taunt), <cellsDir>/<cell>.png,
// and adds the cell to cells.json. Run it again with a better line to redraw; the earlier image is kept beside it.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadGeneratorEnv } from "../env";
import { drawFromDrawing } from "../sheet";

loadGeneratorEnv();
const args = process.argv.slice(2);
const cellAt = args.indexOf("--cell");
const cell = cellAt >= 0 ? args.splice(cellAt, 2)[1] ?? "" : "taunt";
const [drawing, cells, line] = args;
if (!drawing || !cells || !line?.trim() || !/^(taunt(-[\w-]+)?|win)$/.test(cell)) {
  console.error('usage: npx tsx generator/tools/taunt.ts <drawing.png> <cellsDir> "<the taunt>" [--cell taunt-<form> | --cell win]');
  process.exit(2);
}
if (!fs.existsSync(path.join(cells, "cells.json"))) { console.error(`no cells.json in ${cells}`); process.exit(2); }
const prompt = `This image is a player's hand-drawn character for a 2D fighting game, drawn in 90 seconds.

Redraw THIS EXACT CHARACTER twice, side by side, separated by one thin light pencil line down the middle:
- LEFT panel: standing at rest, exactly as in the input. This is only a size reference.
- RIGHT panel: ${cell === "win" ? "its victory pose, celebrating that it just won the match" : "its taunt, mocking the opponent"}: ${line.trim()}
  Make it funny. Commit the whole body to the bit: squash, stretch, lean, parts thrown out of line.

Hard rules:
- Recognisably the SAME character in both panels: same proportions, same parts, same colours, same line weight. Do not restyle it.
- Every countable feature of the input (legs, arms, eyes, wheels, dots, stripes, teeth, spikes) appears EXACTLY as many times as in the input.
- Same scale in both panels, feet/base at the same height, full body fully inside its panel. The character faces RIGHT overall.
- Add nothing to the character: no props, clothes, accessories, new parts or effects that aren't in the input. Only what the input has, on blank paper.
- No ground line, floor, shadow or scenery. No text, no speech bubbles, no labels.
- Same hand-drawn pencil-on-paper look as the input, same off-white paper background.`;
const sheet = path.join(cells, `${cell}-sheet.png`);
if (fs.existsSync(sheet)) {
  let n = 1;
  while (fs.existsSync(path.join(cells, `rejected-${cell}-sheet-${n}.png`))) n++;
  fs.renameSync(sheet, path.join(cells, `rejected-${cell}-sheet-${n}.png`));
}
fs.writeFileSync(path.join(cells, `${cell}-prompt.txt`), prompt);
const ledger = process.env.GENERATOR_SHEET_LEDGER;
const record = (row: object) => { if (ledger) fs.appendFileSync(ledger, JSON.stringify({ at: new Date().toISOString(), image: cell, ...row }) + "\n"); };
const r = await drawFromDrawing(path.resolve(drawing), sheet, prompt).catch((e: Error & { code?: string }) => {
  record({ error: e.message });
  if (e.code === "moderation_blocked") {
    console.error("The image model's safety system refused this taunt (moderation_blocked). Write a tamer line: the same line is refused again.");
    process.exit(3);
  }
  throw e;
});
record({ backend: r.backend, codexError: r.codexError, ms: r.ms, tokens: r.tokens, costUsd: r.costUsd });
const cut = spawnSync("python3", [new URL("../img/taunt_cell.py", import.meta.url).pathname, sheet, cells, cell], { encoding: "utf8" });
if (cut.status !== 0) { console.error(cut.stderr || cut.stdout); process.exit(1); }
console.log(`taunt drawn in ${(r.ms / 1000).toFixed(0)}s -> ${path.join(cells, `${cell}.png`)} (the two-panel original: ${sheet})\n${cut.stdout.trim()}`);
