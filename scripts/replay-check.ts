// Plays stored replays (server/replays.ts) through the sim headless and checks each ends as it was played; see USAGE.
// Bundled to dist/replay-check.mjs to run on the server.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { createMatch, hashState, step } from "../shared/sim";
import { registerFighter, unregisterFighter } from "../shared/fighters/index";
import { buildGenerated, type GeneratedBundle } from "../shared/gen/load";
import { InputPlayer, replayProblem, type Replay } from "../shared/replay";
import { REPLAY_DIR } from "../server/replays";
import { cliArgs, dataDir } from "./lib/cli";

const USAGE = `node dist/replay-check.mjs [--data <dir>] [--last N] [trace…]
Re-simulates the replays named (or the newest --last N, default 20) from their inputs, with the fighter bundles they
played with, and compares the final state's hash with the one recorded. Faithful only on the build that recorded it.
Exits non-zero if any drifted.`;
const { value } = cliArgs(["--data", "--last"], USAGE);
const data = dataDir(value("--data"), import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
// house bundles ship with the client: dist/client bundled, client/public from the source
const clientDir = path.basename(here) === "dist" ? path.join(here, "client") : path.join(here, "..", "client", "public");
const dir = path.join(data, REPLAY_DIR);
const named = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !all[i - 1]?.startsWith("--"));
const files = named.length
  ? named.map((t) => path.join(dir, `${t}.json.gz`))
  : fs.readdirSync(dir).map((f) => path.join(dir, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs).slice(0, Number(value("--last") ?? 20));

function bundleFile(url: string): string {
  const rel = url.replace(/[?#].*$/, "").replace(/^.*?\/(gen|house)\//, "$1/");
  return rel.startsWith("gen/") ? path.join(data, rel) : path.join(clientDir, rel);
}

let drifted = 0;
for (const file of files) {
  const replay = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8")) as Replay;
  const problem = replayProblem(replay);
  if (problem) throw new Error(`${file}: ${problem}`);
  const defs = await Promise.all([...new Set(replay.bundles)].map(async (url) => buildGenerated(JSON.parse(fs.readFileSync(bundleFile(url), "utf8")) as GeneratedBundle)));
  defs.forEach(registerFighter);
  const state = createMatch(replay.config);
  const player = new InputPlayer(replay);
  for (let inputs = player.next(); inputs; inputs = player.next()) step(state, inputs);
  const ok = hashState(state) === replay.hash;
  if (!ok) drifted++;
  const who = replay.names.map((n) => n ?? "CPU").join(" vs ");
  console.log(`${ok ? "ok     " : "DRIFTED"} ${replay.trace} · ${who} · ${replay.frames} frames · build ${replay.build}${state.ended ? ` · winner slot ${state.winner}` : " · not over"}`);
  defs.forEach((d) => unregisterFighter(d.id));
}
console.log(`${files.length - drifted} of ${files.length} replays end exactly as played`);
if (drifted) process.exit(1);
