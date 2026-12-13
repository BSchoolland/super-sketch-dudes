// The map generator on one map, with no site: npx tsx generator/map-cli.ts <strokes.json> <outdir> --name "…" [--description "…"]
// Renders the drawing and the notes from the strokes (as the pad would), runs the map generator in a worktree of HEAD (commit
// first: the worktree is made from a commit) and leaves the payload and everything the agent made in <outdir>.
// Nothing reaches the live game.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { runMap } from "./map";

const args = process.argv.slice(2);
const i = args.indexOf("--name");
const name = (i >= 0 ? args[i + 1] : "").toUpperCase();
const [strokes, out] = args.filter((a, k) => !a.startsWith("--") && (k === 0 || !args[k - 1].startsWith("--")));
if (!strokes || !out || !name) { console.error('usage: npx tsx generator/map-cli.ts <strokes.json> <outdir> --name "…"'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
const pics = path.join(out, "input");
execFileSync("python3", ["-E", path.join(path.dirname(new URL(import.meta.url).pathname), "map-tools", "art.py"), path.resolve(strokes), pics], { stdio: "inherit" });
const id = `cli-${Date.now().toString(36)}`;
const payload = await runMap(
  { id, mapId: "fmap-c11c11c11c", name, description: (args.includes("--description") ? args[args.indexOf("--description") + 1] : ""), playerName: "cli", attempts: 1, moderated: true },
  { drawing: path.join(pics, "drawing.png"), markup: path.join(pics, "markup.png"), strokes: path.resolve(strokes) },
  out,
  { progress: async (stage) => console.log(`[stage] ${stage}`), log: (line) => console.log(line) },
);
fs.writeFileSync(path.join(out, "payload.json"), JSON.stringify(payload));
console.log(`done: ${payload.name}, ${Object.keys(payload.files).length} files, ${(payload.report.wallMs / 60000).toFixed(1)} min, agent $${payload.report.costUsd.toFixed(2)}`);
