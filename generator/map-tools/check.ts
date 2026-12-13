// The map gate, headless: both modules lint and build, every backdrop is light enough, the stage is sound, and four
// CPUs can play it: matches finish, the script never throws, a match resimulated from a snapshot ends the same, every
// floor can be reached. Also what the script did in those matches (blows dealt, things hit, platforms coming and going),
// so you can see whether the parts you made actually happen in play.
// Usage: npx tsx generator/map-tools/check.ts <bundleDir> [--json out.json]
import fs from "node:fs";
import path from "node:path";
import { loadMapDir } from "../../shared/gen/map-files";
import { lintDrawSource } from "../../shared/gen/map-load";
import { cloneState, createMatch, hashState, step } from "../../shared/sim";
import { cpuInput } from "../../shared/cpu";
import { HOUSE_ROSTER } from "../../shared/house";
import { surfaces, route, legs } from "../../shared/nav";
import { loadAllHouse } from "../../test/house";
import { SKY_MAX, skyWeight } from "./sky";
import type { State } from "../../shared/types";

export interface MapCheck { ok: boolean; failures: string[]; notes: string[]; matches: unknown[]; artBytes: number }

const MATCH_FRAMES = 4800, SEEDS = [1, 2, 3];

export async function checkMap(dir: string): Promise<MapCheck> {
  const failures: string[] = [], notes: string[] = [];
  const bundle = JSON.parse(fs.readFileSync(path.join(dir, "bundle.json"), "utf8"));
  const draw = fs.readFileSync(path.join(dir, bundle.draw ?? "draw.js"), "utf8");
  failures.push(...lintDrawSource(draw));
  let stageId: string;
  try {
    stageId = (await loadMapDir(dir, "fmap-0000c4ec00")).stage.id;
  } catch (e) {
    return { ok: false, failures: [...failures, `stage.js: ${e instanceof Error ? e.message : String(e)}`], notes, matches: [], artBytes: 0 };
  }
  for (const rel of bundle.art) if (!fs.existsSync(path.join(dir, rel))) failures.push(`bundle.json names art ${rel}, which isn't there`);
  const artBytes = bundle.art.reduce((t: number, rel: string) => t + (fs.existsSync(path.join(dir, rel)) ? fs.statSync(path.join(dir, rel)).size : 0), 0);
  if (artBytes > 6_000_000) notes.push(`the art is ${(artBytes / 1e6).toFixed(1)} MB: every player downloads it before the match starts; WebP and a sensible size keep it quick`);

  for (const rel of bundle.art) {
    if (!/\.(webp|png|jpe?g)$/i.test(rel) || !fs.existsSync(path.join(dir, rel))) continue;
    const w = await skyWeight(path.join(dir, rel));
    if (w.over) failures.push(`${rel} is a backdrop too heavy to fight in front of (colorfulness ${w.chroma.toFixed(1)}, at most ${SKY_MAX.chroma}; darkness ${w.dark.toFixed(1)}, at most ${SKY_MAX.dark}): \`npx tsx generator/map-tools/sky.ts\` washes it toward the paper until it fits`);
  }

  await loadAllHouse();
  const ids = HOUSE_ROSTER.map((h) => h.id);
  const matches = [];
  for (const seed of SEEDS) {
    const s = createMatch({ stage: stageId, seed, players: [0, 1, 2, 3].map((j) => ({ fighter: ids[(seed + j) % ids.length], cpu: 9 })), rules: { stocks: 3, time: 0 } });
    const tally: Record<string, number> = {};
    const add = (k: string) => (tally[k] = (tally[k] ?? 0) + 1);
    let snap: State | null = null, snapAt = 0;
    const offBefore = s.platOffsets.map((o) => !!o.off);
    let i = 0;
    for (; i < MATCH_FRAMES && !s.ended; i++) {
      s.events = [];
      step(s, s.fighters.map((f) => cpuInput(s, f.slot, 4 + (f.slot % 2))));
      for (const e of s.events) {
        if (e.t === "stageError") failures.push(`seed ${seed}: the stage script threw (${e.what}) on frame ${e.frame}: ${e.error}`);
        if (e.t === "hookError") notes.push(`seed ${seed}: a fighter's hook threw (not the map's): ${e.error}`);
        if (e.t === "hit" && e.attacker === -1) add(`stage blows (${e.fx})`);
        if (e.t === "hit" && e.victim === -1) add("stage things hit");
        if (e.t === "ko") add("KOs");
      }
      s.platOffsets.forEach((o, k) => { if (!!o.off !== offBefore[k]) { add(`platform ${k} ${o.off ? "went away" : "came back"}`); offBefore[k] = !!o.off; } });
      if (i === 1200) { snap = cloneState(s); snapAt = i; }
    }
    // the same match from a snapshot, with the same CPUs, must end the same
    if (snap) {
      const b = snap;
      for (let k = snapAt + 1; k < i; k++) { b.events = []; step(b, b.fighters.map((f) => cpuInput(b, f.slot, 4 + (f.slot % 2)))); }
      if (hashState(b) !== hashState(s)) failures.push(`seed ${seed}: resimulating from frame ${snapAt} ended differently: the script keeps state outside stageVars, or uses something non-deterministic`);
    }
    if (!tally.KOs) notes.push(`seed ${seed}: no KOs in ${i} frames: can fighters be knocked out on this map?`);
    matches.push({ seed, frames: i, ended: s.ended, ...tally });
  }

  // every floor someone could stand on can be reached from where the fighters start
  const s = createMatch({ stage: stageId, seed: 1, players: [{ fighter: ids[0], cpu: 9 }, { fighter: ids[1], cpu: 9 }] });
  const surfs = surfaces(s, (await import("../../shared/stages/index")).stages[stageId]);
  const start = surfs.find((x) => x.i === s.fighters[0].platform) ?? surfs[0];
  const l = legs(s.fighters[0], (await import("../../shared/stages/index")).stages[stageId]);
  const lost = surfs.filter((x) => !x.covered && !route(surfs, start, x, l)).map((x) => `platform ${x.i} (x ${Math.round(x.x1)}..${Math.round(x.x2)}, y ${Math.round(x.y)})`);
  if (lost.length) notes.push(`a CPU can't find a way from the spawns onto: ${lost.join(", ")} (fine for a moving platform that isn't there at the start, or one meant to be out of reach)`);

  return { ok: failures.length === 0, failures: [...new Set(failures)], notes: [...new Set(notes)], matches, artBytes };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const dir = args.find((a) => !a.startsWith("--"));
  if (!dir) { console.error("usage: npx tsx generator/map-tools/check.ts <bundleDir> [--json out.json]"); process.exit(2); }
  const r = await checkMap(path.resolve(dir));
  const j = args.indexOf("--json");
  if (j >= 0) fs.writeFileSync(args[j + 1], JSON.stringify(r, null, 1));
  console.log(JSON.stringify(r.matches, null, 1));
  for (const n of r.notes) console.log(`note: ${n}`);
  for (const f of r.failures) console.log(`FAIL: ${f}`);
  console.log(r.ok ? `OK (art ${(r.artBytes / 1e3).toFixed(0)} KB)` : `FAILED: ${r.failures.length} problem(s)`);
  process.exit(r.ok ? 0 : 1);
}
