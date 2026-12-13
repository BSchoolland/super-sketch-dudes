// How the move demos on the character card come out across generated fighters: per showing, what the dummy does, and the moves no scene hits.
import fs from "node:fs";
import path from "node:path";
import { registerFighter, roster } from "../shared/fighters/index";
import { buildGenerated, type GeneratedBundle } from "../shared/gen/load";
import { demoMoves, showings, type Showing } from "../client/src/screens/demorun";
import { cliArgs, dataDir } from "./lib/cli";

const USAGE = `npm run demo-survey -- [--data <dir>] [--limit N] [--misses]
Works out every move demo (client/src/screens/demorun.ts) of every generated fighter some library in <data>/players
holds, at the version it holds, against the practice dummy in <data>/dummy.json. Prints how often the dummy stands, springs, walks in or
attacks, the showings nothing hits, and the slowest fighters to work out. --misses lists every miss.`;
const { flag, value } = cliArgs(["--data", "--limit", "--misses"], USAGE);
const data = dataDir(value("--data"), import.meta.url);
const limit = Number(value("--limit") ?? Infinity);

const genDir = path.join(data, "gen"), playersDir = path.join(data, "players");
/** Fighter id -> the bundle files libraries hold of it (an older version stays where it was saved). */
const held = new Map<string, Set<string>>();
for (const f of fs.readdirSync(playersDir)) {
  for (const [, id, version] of fs.readFileSync(path.join(playersDir, f), "utf8").matchAll(/(gen-[a-z0-9-]+)\/([0-9a-f]+)\/bundle\.json/g)) {
    held.set(id, (held.get(id) ?? new Set()).add(path.join(genDir, id, version, "bundle.json")));
  }
}
const load = async (file: string): Promise<string> => {
  const def = await buildGenerated(JSON.parse(fs.readFileSync(file, "utf8")) as GeneratedBundle);
  registerFighter(def);
  return def.id;
};

const dummyId = JSON.parse(fs.readFileSync(path.join(data, "dummy.json"), "utf8")) as string;
const dummyFile = [...(held.get(dummyId) ?? [])][0];
if (!dummyFile) throw new Error(`no library holds the practice dummy ${dummyId}`);
await load(dummyFile);

const kinds: Record<string, number> = {};
const misses: string[] = [], broken: string[] = [], threw: string[] = [], slow: { id: string; name: string; ms: number }[] = [];
let fighters = 0, total = 0;
for (const file of [...held.values()].flatMap((files) => [...files]).sort()) {
  if (fighters >= limit) break;
  if (!fs.existsSync(file)) { broken.push(`${path.relative(genDir, file)}: held by a library, missing on disk`); continue; }
  let fid: string;
  try { fid = await load(file); } catch (e) { broken.push(`${path.relative(genDir, file)}: ${(e as Error).message.split("\n")[0]}`); continue; }
  fighters++;
  const t = performance.now();
  const worked: { m: ReturnType<typeof demoMoves>[number]; list: Showing[] }[] = [];
  try {
    for (const m of demoMoves(roster[fid])) {
      const job = showings(fid, dummyId, m);
      let r = job.next();
      while (!r.done) r = job.next();
      worked.push({ m, list: r.value });
    }
  } catch (e) { threw.push(`${roster[fid].name} (${fid}): ${(e as Error).message.split("\n")[0]}`); continue; }
  for (const { m, list } of worked) {
    for (const s of list) {
      total++;
      const kind = s.hitAt === null ? "missed" : s.scene.kind;
      kinds[kind] = (kinds[kind] ?? 0) + 1;
      if (s.hitAt === null) misses.push(`${roster[fid].name} (${fid}) ${m.name} ${s.rep.dir}${s.rep.bar ? ` +${s.rep.bar}` : ""}${s.rep.tap ? " tap" : ""}`);
    }
  }
  slow.push({ id: fid, name: roster[fid].name, ms: performance.now() - t });
}

const pct = (n: number) => `${((100 * n) / Math.max(1, total)).toFixed(1)}%`;
console.log(`${fighters} fighters, ${total} showings, dummy ${roster[dummyId].name}`);
for (const [k, n] of Object.entries(kinds).sort((a, b) => b[1] - a[1])) console.log(`  ${k.padEnd(8)} ${String(n).padStart(6)}  ${pct(n)}`);
const ms = slow.map((s) => s.ms).sort((a, b) => a - b);
console.log(`work per fighter: median ${Math.round(ms[Math.floor(ms.length / 2)] ?? 0)}ms, slowest ${slow.sort((a, b) => b.ms - a.ms).slice(0, 5).map((s) => `${s.name} ${Math.round(s.ms)}ms`).join(", ")}`);
if (threw.length) console.log(`\n${threw.length} threw working out their demos (the card's demo would too):\n  ${threw.join("\n  ")}`);
if (broken.length) console.log(`\n${broken.length} didn't build:\n  ${broken.join("\n  ")}`);
console.log(`\n${misses.length} showings nothing hits${flag("--misses") ? `:\n  ${misses.join("\n  ")}` : " (--misses lists them)"}`);
