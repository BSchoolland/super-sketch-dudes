// Ships the map: runs the gate (check.ts) and a short played check in the real game (draw.js must not throw), then
// writes payload.json next to the bundle folder: bundle.json and exactly the files it names, which is all that leaves
// this checkout. Usage: npx tsx generator/map-tools/deploy.ts <bundleDir> --name "…"
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { checkMap } from "./check";
import { MAP_NAME_MAX } from "../../shared/map-strokes";

const args = process.argv.slice(2);
const i = args.indexOf("--name");
const name = (i >= 0 ? args[i + 1] : "").trim().toUpperCase();
const dir = args.find((a, k) => !a.startsWith("--") && (k === 0 || args[k - 1] !== "--name"));
if (!dir || !name) { console.error('usage: npx tsx generator/map-tools/deploy.ts <bundleDir> --name "…"'); process.exit(2); }
if (name.length > MAP_NAME_MAX) { console.error(`the name is ${name.length} letters; at most ${MAP_NAME_MAX}`); process.exit(2); }
const bundleDir = path.resolve(dir);

const check = await checkMap(bundleDir);
if (!check.ok) { console.error(`not deployed, the check failed:\n${check.failures.map((f) => `  ${f}`).join("\n")}`); process.exit(1); }
try {
  execFileSync("npx", ["tsx", path.join(path.dirname(new URL(import.meta.url).pathname), "clip.ts"), bundleDir, "--no-video", "--seconds", "10", "--out", path.join(bundleDir, "..", "deploy-check.mp4")], { stdio: "pipe" });
} catch (e) {
  const err = e as { stderr?: Buffer; stdout?: Buffer };
  console.error(`not deployed, it errors while it plays:\n${String(err.stderr ?? "").trim() || String(err.stdout ?? "").trim()}`);
  process.exit(1);
}

const bundle = JSON.parse(fs.readFileSync(path.join(bundleDir, "bundle.json"), "utf8"));
if (typeof bundle.thumb !== "string" || !fs.existsSync(path.join(bundleDir, bundle.thumb))) { console.error('not deployed: bundle.json needs "thumb", the map\'s picture (a still you picked from your clip), and the file it names'); process.exit(1); }
const files: Record<string, string> = {};
for (const rel of ["bundle.json", bundle.stage, bundle.draw, ...bundle.art, bundle.thumb] as string[]) files[rel] = fs.readFileSync(path.join(bundleDir, rel)).toString("base64");
const payload = { name, files, report: { check: { matches: check.matches, notes: check.notes, artBytes: check.artBytes } } };
const out = path.join(bundleDir, "..", "payload.json");
fs.writeFileSync(out, JSON.stringify(payload));
console.log(`deployed ${name}: ${Object.keys(files).length} files, ${(check.artBytes / 1e3).toFixed(0)} KB of art -> ${out}`);
