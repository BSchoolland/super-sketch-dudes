// This week's generator budget: the window, used and remaining (map claims count MAP_CLAIM_COST each), the top spenders,
// guests' share, and the drawings waiting for a resting generator. Reads the live server's data over ssh (read-only), or a local data dir.
// Usage: npm run generator-budget [-- --data <dir>] [--top 10]
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { claimsOf, DEFAULT_BUDGET, parseBudget, retireFields, parseStaff, restingOf, spendsTheWeekToo, weekOf, type BudgetJob } from "../server/budget";
import { MAP_CLAIM_COST } from "../server/map-jobs";

const arg = (name: string): string | null => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const data = arg("--data");
const top = Number(arg("--top") ?? 10);
/** A data file's text, or null when it doesn't exist. */
function read(file: string): string | null {
  if (data) return fs.existsSync(path.join(data, file)) ? fs.readFileSync(path.join(data, file), "utf8") : null;
  const out = execFileSync("ssh", ["ssd-server", `f=~/sketch-battle/server-data/${file}; if [ -f $f ]; then cat $f; else echo MISSING; fi`], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return out.trim() === "MISSING" ? null : out;
}

const budgetText = read("generator-budget.json");
const budget = budgetText === null ? DEFAULT_BUDGET : parseBudget(retireFields(JSON.parse(budgetText)).raw, "generator-budget.json");
const staffText = read("staff.json");
const staff = staffText === null ? new Set<string>() : parseStaff(JSON.parse(staffText), "staff.json");
const jobsText = read("character-jobs.json");
if (jobsText === null) throw new Error("no character-jobs.json");
type Job = BudgetJob & { playerName: string; claimedAt: number };
const jobs = (JSON.parse(jobsText) as Job[]).map((j) => ({ ...j, claims: claimsOf(j), allowance: j.allowance ?? "player", ipKey: j.ipKey ?? null }));
const mapJobsText = read("map-jobs.json");
const mapJobs = mapJobsText === null ? [] : (JSON.parse(mapJobsText) as { owner: string; ownerName: string; claimedAt: number; claims?: number[] }[]).map((j) => ({ ...j, claims: claimsOf(j) }));
spendsTheWeekToo(() => mapJobs.map((j) => ({ claims: j.claims.flatMap((t) => Array<number>(MAP_CLAIM_COST).fill(t)) })));

const now = Date.now();
const week = weekOf(budget.weekStartsAt, now);
const inWeek = (t: number) => t >= week.start && t < week.end;
const mapClaims = mapJobs.reduce((n, j) => n + j.claims.filter(inWeek).length, 0);
const used = jobs.reduce((n, j) => n + j.claims.filter(inWeek).length, 0) + mapClaims * MAP_CLAIM_COST;
const byOwner = new Map<string, { name: string; characters: number; maps: number; kind: string }>();
let guests = 0;
for (const j of jobs) {
  const n = j.claims.filter(inWeek).length;
  if (!n) continue;
  if (j.allowance === "guest") guests += n;
  const o = byOwner.get(j.owner) ?? { name: j.playerName, characters: 0, maps: 0, kind: staff.has(j.owner) ? "staff" : j.owner.startsWith("guest-") ? "guest" : "player" };
  o.characters += n;
  byOwner.set(j.owner, o);
}
for (const j of mapJobs) {
  const n = j.claims.filter(inWeek).length;
  if (!n) continue;
  const o = byOwner.get(j.owner) ?? { name: j.ownerName, characters: 0, maps: 0, kind: staff.has(j.owner) ? "staff" : j.owner.startsWith("guest-") ? "guest" : "player" };
  o.maps += n;
  byOwner.set(j.owner, o);
}
// the worker's polls are in the server's memory, not its data: this is the budget's rest alone
const resting = restingOf(jobs, now, { offline: null, unavailable: null }, budget);
console.log(JSON.stringify({
  source: data ?? "ssd-server",
  budget: budgetText === null ? { ...budget, note: "no generator-budget.json: the default" } : budget,
  week: { from: new Date(week.start).toISOString(), to: new Date(week.end).toISOString() },
  used, maps: mapClaims, remaining: Math.max(0, budget.perWeek - used),
  resting: resting && (resting.kind === "week" ? { until: new Date(resting.until).toISOString() } : resting),
  guests: { characters: guests, share: used ? +(guests / used).toFixed(3) : 0 },
  waiting: { drawings: jobs.filter((j) => j.status === "queued").length, players: new Set(jobs.filter((j) => j.status === "queued").map((j) => j.owner)).size, forTheGeneratorToReopen: !!resting },
  topSpenders: [...byOwner.values()].sort((a, b) => b.characters + b.maps * MAP_CLAIM_COST - (a.characters + a.maps * MAP_CLAIM_COST)).slice(0, top),
}, null, 1));
