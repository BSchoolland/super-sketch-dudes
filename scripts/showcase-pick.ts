// Simulates 1-stock CPU fights headless at full speed, scores them for a promo clip (a real KO by the opponent, close,
// hits both ways, lots of different moves, specials and smashes used; a drawn map's hazards hitting someone are counted) and prints a summary per CPU tier plus the best
// fights as JSON (with the moves each fighter used). Every tier fights the same matchups on the same seeds.
// Usage: tsx scripts/showcase-pick.ts [--stage final,overpass] [--fighters 16 | --fighters <id or name>,<id or name>,...]
//          [--seeds 2] [--tiers 5,showman] [--top 8]
// --stage is the map the clip will be on (stages differ in layout, so it is chosen first; showcase-stage.ts suggests one);
// a drawn map (overpass, skyline, island, default) is loaded from client/public/forged/<id>.
// --fighters is how many of the most played community characters, or exactly these. Fight k of a matchup has seed 1 + k * 7919.
// A tier is 1-5 or "showman". The site is $SSD_SITE (default https://supersketchdudes.com).
import { parseArgs } from "node:util";
import { createMatch, step } from "../shared/sim";
import { cpuInput } from "../shared/cpu";
import { SHOWMAN_TIER } from "../shared/cpu-skill";
import { showOf } from "../shared/cpu-show";
import { roster } from "../shared/fighters/index";
import { community, load, loadStages, mostPlayed, named } from "./showcase-lib";

const { values: args } = parseArgs({ options: {
  stage: { type: "string", default: "final,proving" }, fighters: { type: "string", default: "16" },
  seeds: { type: "string", default: "2" }, tiers: { type: "string", default: "5,showman" }, top: { type: "string", default: "8" },
} });
const SEEDS = Number(args.seeds), STAGES = args.stage!.split(","), TOP = Number(args.top);
const TIERS = args.tiers!.split(",").map(tierOf);
await loadStages(STAGES);
const MAX_FRAMES = 60 * 90;
/** A hit this big is one viewers should see land. */
const HEAVY = 15;

function tierOf(arg: string): number {
  if (arg === "showman") return SHOWMAN_TIER;
  const t = Number(arg);
  if (!Number.isInteger(t) || t < 1 || t > 5) throw new Error(`tier ${arg}: 1 to 5 or showman`);
  return t;
}
const tierLabel = (t: number) => (t === SHOWMAN_TIER ? "showman" : `tier ${t}`);

const all = await community(/^\d+$/.test(args.fighters!) ? [] : args.fighters!.split(","));
const list = /^\d+$/.test(args.fighters!) ? mostPlayed(all, Number(args.fighters)) : named(all, args.fighters!.split(","));
await load(list);
const names: Record<string, string> = Object.fromEntries(list.map((c) => [c.id, c.name]));

interface Fight {
  score: number; stage: string; seed: number; ids: string[]; names: string[]; secs: number;
  real: boolean; selfKO: boolean; close: number; hits: number[]; moves: number[]; used: string[][]; bigKinds: number[]; bigUses: number[]; bigLands: number[]; heavy: number; blocked: number; mapHits: number; byMap: boolean; winner: number;
}

const isBig = (m: string) => /special|smash/i.test(m);

function fight(ids: string[], stage: string, seed: number, tier: number): Fight {
  const s = createMatch({ stage, players: ids.map((fighter) => ({ fighter, cpu: tier })), rules: { stocks: 1, time: 0 }, seed });
  const shows = ids.map((id) => showOf(roster[id]).big);
  const moves = [new Set<string>(), new Set<string>()], bigKinds = [new Set<string>(), new Set<string>()], bigUses = [0, 0], hits = [0, 0], bigLands = [0, 0];
  let ko: { slot: number; by: number } | null = null, heavy = 0, blocked = 0, mapHits = 0;
  const mapHitAt = [-1e9, -1e9];
  /** Who landed the last hit on each fighter (-1: the map). */
  const lastHitBy = [-2, -2];
  while (!s.ended && s.frame < MAX_FRAMES) {
    step(s, [cpuInput(s, 0, tier), cpuInput(s, 1, tier)]);
    for (const e of s.events) {
      if (e.t === "move") { moves[e.slot].add(e.move); if (isBig(e.move)) { bigUses[e.slot]++; bigKinds[e.slot].add(e.move); } }
      if (e.t === "hit" && e.victim >= 0) lastHitBy[e.victim] = e.attacker < 0 ? -1 : e.attacker;
      if (e.t === "hit" && e.victim >= 0 && e.attacker < 0) { mapHits++; mapHitAt[e.victim] = s.frame; if (e.damage >= HEAVY) heavy++; }
      else if (e.t === "hit" && e.victim >= 0) {
        hits[e.attacker]++;
        const big = shows[e.attacker];
        if (s.fighters[e.attacker].move === big.id || e.damage >= big.power * 0.8) bigLands[e.attacker]++;
        if (e.damage >= HEAVY) heavy++;
      }
      if (e.t === "shieldHit" && e.damage >= HEAVY) blocked++;
      if (e.t === "ko" && !ko) ko = { slot: e.slot, by: e.by };
    }
    s.events.length = 0;
  }
  const secs = s.frame / 60;
  // a KO by a drawn map's hazard isn't one the Short can be cut around (plan.mjs needs a fighter's blow); it's counted, not picked
  // the game credits a KO to the last fighter who hit them, even when a car sent them off afterwards
  const byMap = !!ko && (lastHitBy[ko.slot] === -1 || ko.by < 0) && s.frame - mapHitAt[ko.slot] <= 180;
  const real = !!ko && ko.by >= 0 && ko.by !== ko.slot && !byMap;
  const dealt = s.fighters.map((f) => f.dealt);
  const close = Math.min(...dealt) / Math.max(1, ...dealt);
  const variety = Math.min(moves[0].size, moves[1].size) + 0.5 * Math.max(moves[0].size, moves[1].size);
  const length = secs < 12 ? secs / 12 : secs > 45 ? 45 / secs : 1;
  // distinct showpieces and landed big hits count, raw special counts are capped so one spammed projectile can't win
  const score = real ? (variety * 3 + Math.min(...bigKinds.map((k) => k.size)) * 6 + Math.min(...bigLands) * 4 + Math.min(8, ...bigUses) + Math.min(...hits) * 0.3 + close * 10 + Math.min(2, mapHits) * 3) * length : 0;
  return {
    score: +score.toFixed(1), stage, seed, ids, names: ids.map((x) => names[x]), secs: +secs.toFixed(1), real, selfKO: !!ko && !real,
    close: +close.toFixed(2), hits, moves: moves.map((x) => x.size), used: moves.map((x) => [...x]), bigKinds: bigKinds.map((k) => k.size), bigUses, bigLands, heavy, blocked, mapHits, byMap, winner: s.winner,
  };
}

const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const pct = (n: number, d: number) => `${((100 * n) / Math.max(1, d)).toFixed(0)}%`;

function summary(rs: Fight[]): Record<string, string> {
  const real = rs.filter((r) => r.real), fighters = rs.flatMap((r) => [0, 1].map((i) => ({ r, i })));
  return {
    fights: String(rs.length),
    "real KO": pct(real.length, rs.length),
    "self-destruct": pct(rs.filter((r) => r.selfKO).length, rs.length),
    "no KO in 90 s": pct(rs.filter((r) => !r.real && !r.selfKO).length, rs.length),
    "avg length (s)": avg(rs.map((r) => r.secs)).toFixed(1),
    "length 20-45 s": pct(rs.filter((r) => r.secs >= 20 && r.secs <= 45).length, rs.length),
    "under 20 s": pct(rs.filter((r) => r.secs < 20).length, rs.length),
    "over 45 s": pct(rs.filter((r) => r.secs > 45).length, rs.length),
    "distinct moves / fighter": avg(fighters.map(({ r, i }) => r.moves[i])).toFixed(1),
    "specials+smashes / fighter": avg(fighters.map(({ r, i }) => r.bigUses[i])).toFixed(1),
    "hits / fighter": avg(fighters.map(({ r, i }) => r.hits[i])).toFixed(1),
    "hits, fewer side": avg(rs.map((r) => Math.min(...r.hits))).toFixed(1),
    closeness: avg(rs.map((r) => r.close)).toFixed(2),
    "biggest move lands / fighter": avg(fighters.map(({ r, i }) => r.bigLands[i])).toFixed(2),
    "biggest move landed at least once": pct(fighters.filter(({ r, i }) => r.bigLands[i] > 0).length, fighters.length),
    [`${HEAVY}+ damage hits taken / fight`]: avg(rs.map((r) => r.heavy)).toFixed(1),
    [`${HEAVY}+ damage hits shielded / fight`]: avg(rs.map((r) => r.blocked)).toFixed(1),
    "hits by the map / fight": avg(rs.map((r) => r.mapHits)).toFixed(1),
    "avg score": avg(rs.map((r) => r.score)).toFixed(1),
  };
}

const sums: Record<string, Record<string, string>> = {}, tops: Record<string, Fight[]> = {};
for (const tier of TIERS) {
  const t0 = Date.now(), results: Fight[] = [];
  let n = 0;
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) for (const stage of STAGES) for (let k = 0; k < SEEDS; k++) {
    results.push(fight([list[i].id, list[j].id], stage, 1 + k * 7919, tier));
    n++;
  }
  console.error(`${tierLabel(tier)}: ${n} fights from ${list.length} fighters in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  sums[tierLabel(tier)] = summary(results);
  tops[tierLabel(tier)] = [...results].sort((a, b) => b.score - a.score).slice(0, TOP);
}
console.error(`\n${"".padEnd(34)}${Object.keys(sums).map((k) => k.padStart(10)).join("")}`);
for (const row of Object.keys(Object.values(sums)[0])) console.error(`${row.padEnd(34)}${Object.values(sums).map((s) => s[row].padStart(10)).join("")}`);
console.log(JSON.stringify(tops, null, 1));
