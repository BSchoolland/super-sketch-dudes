import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { GeneratorStanding, Player } from "../shared/account";
import type { WorkerState } from "./worker-watch";
import { bonusLeft, currentGrants, type BonusGrant } from "./bonus";

/**
 * The character generator's budget. Every generation is an Opus agent session paid for out of a weekly subscription limit, so the
 * server holds the character generator to a number of generations a week, in 7-day windows counted from `weekStartsAt` (the instant
 * the subscription's window resets), and each player to a share of it.
 *
 * <dataDir>/generator-budget.json, read at startup (a malformed file stops the server; restart to apply a change):
 *   perWeek          generations the worker may claim in one window; a claim is when the money is spent, so a generation
 *                    that later fails or is blocked by the moderator counts, and so does each retry
 *   weekStartsAt     an ISO instant a window starts at; windows run 7 days from it in both directions
 *   paused           null, or why the character generator is paused (the kill switch: nothing new is claimed)
 *   waitingPerPlayer drawings a player may leave waiting while the character generator rests (paused, offline, unavailable or the week spent)
 *   guest            { perIpPerDay: drawings guests on one network may send a day between them }
 * What each player may send is the drawings they hold (server/bounties.ts).
 * Missing, it is DEFAULT_BUDGET. <dataDir>/staff.json (a JSON array of player ids; missing means none) lists
 * players who may fill their own pile to try things; their generations still count toward the week. Bonus characters
 * (server/bonus.ts) are spent once a player's pile is empty, and count toward the week too.
 */
export interface GeneratorBudget {
  perWeek: number;
  weekStartsAt: string;
  paused: string | null;
  waitingPerPlayer: number;
  guest: { perIpPerDay: number };
}

export const DEFAULT_BUDGET: GeneratorBudget = {
  perWeek: 100,
  weekStartsAt: "2026-11-06T19:00:00Z",
  paused: null,
  waitingPerPlayer: 1,
  guest: { perIpPerDay: 3 },
};

/** Which allowance a job drew on when it was sent: the player's own, or a bonus character once that was used up. */
export type Allowance = GeneratorStanding["kind"] | "bonus";

/** What the budget reads off a character job. */
export interface BudgetJob {
  owner: string;
  status: "queued" | "running" | "done" | "failed";
  createdAt: number;
  /** Every time the worker claimed it: each one is a generation paid for. */
  claims: number[];
  allowance: Allowance;
  /** A guest's network (a hash of its address), for the per-network cap; null for everyone else. */
  ipKey: string | null;
}

/** A job's claims; one from before the budget kept only its last claim time. */
export const claimsOf = (j: { claims?: number[]; claimedAt: number }): number[] => j.claims ?? (j.claimedAt ? [j.claimedAt] : []);

export const DAY_MS = 86_400_000, WEEK_MS = 7 * DAY_MS;

export function parseBudget(raw: unknown, where: string): GeneratorBudget {
  const fail = (why: string): never => { throw new Error(`${where}: ${why} (see server/budget.ts)`); };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("must be a JSON object");
  const b = raw as Record<string, unknown>;
  const known = ["perWeek", "weekStartsAt", "paused", "waitingPerPlayer", "guest"];
  for (const k of Object.keys(b)) if (!known.includes(k)) fail(`unknown field "${k}"`);
  for (const k of known) if (!(k in b)) fail(`"${k}" is missing`);
  const count = (v: unknown, name: string): number => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : fail(`${name} must be a whole number, 0 or more`));
  if (typeof b.weekStartsAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(b.weekStartsAt) || Number.isNaN(Date.parse(b.weekStartsAt))) {
    fail(`weekStartsAt must be an ISO instant with its offset, like "2026-11-06T19:00:00Z"`);
  }
  if (b.paused !== null && (typeof b.paused !== "string" || !b.paused.trim())) fail("paused must be null or the reason, a non-empty string");
  const g = b.guest as Record<string, unknown> | null;
  if (!g || typeof g !== "object" || Array.isArray(g)) fail("guest must be { perIpPerDay }");
  for (const k of Object.keys(g!)) if (k !== "perIpPerDay") fail(`unknown field "guest.${k}"`);
  return {
    perWeek: count(b.perWeek, "perWeek"),
    weekStartsAt: b.weekStartsAt as string,
    paused: b.paused as string | null,
    waitingPerPlayer: count(b.waitingPerPlayer, "waitingPerPlayer"),
    guest: { perIpPerDay: count(g!.perIpPerDay, "guest.perIpPerDay") },
  };
}

export function parseStaff(raw: unknown, where: string): Set<string> {
  if (!Array.isArray(raw) || !raw.every((v) => typeof v === "string" && v)) throw new Error(`${where} must be a JSON array of player ids`);
  return new Set(raw);
}

let budget: GeneratorBudget = DEFAULT_BUDGET;
let staff = new Set<string>();

/** Fields the budget no longer has: each player's own pile (server/bounties.ts) took their place. */
const RETIRED = { top: ["perPlayerPerDay"], guest: ["lifetime"] };

/** A budget written before the pile of drawings, with its retired fields gone, and which those were. */
export function retireFields(raw: unknown): { raw: unknown; dropped: string[] } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { raw, dropped: [] };
  const b = { ...(raw as Record<string, unknown>) }, dropped: string[] = [];
  for (const k of RETIRED.top) if (k in b) { delete b[k]; dropped.push(k); }
  const g = b.guest;
  if (g && typeof g === "object" && !Array.isArray(g)) {
    const guest = { ...(g as Record<string, unknown>) };
    for (const k of RETIRED.guest) if (k in guest) { delete guest[k]; dropped.push(`guest.${k}`); }
    b.guest = guest;
  }
  return { raw: b, dropped };
}

/** Reads generator-budget.json (rewriting it once without retired fields) and staff.json; throws on a malformed one. */
export function loadBudget(dataDir: string): GeneratorBudget {
  const file = path.join(dataDir, "generator-budget.json");
  if (fs.existsSync(file)) {
    const { raw, dropped } = retireFields(JSON.parse(fs.readFileSync(file, "utf8")));
    budget = parseBudget(raw, file);
    if (dropped.length) {
      fs.writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`);
      console.log(`${file}: dropped ${dropped.join(", ")}, retired by the pile of drawings (server/bounties.ts)`);
    }
  } else {
    budget = DEFAULT_BUDGET;
    console.warn(`no ${file}: the generator budget is the default, ${JSON.stringify(DEFAULT_BUDGET)}`);
  }
  const staffFile = path.join(dataDir, "staff.json");
  staff = fs.existsSync(staffFile) ? parseStaff(JSON.parse(fs.readFileSync(staffFile, "utf8")), staffFile) : new Set();
  return budget;
}

export const currentBudget = (): GeneratorBudget => budget;

export const staffIds = (): ReadonlySet<string> => staff;

/** The 7-day window `now` falls in, counted from the anchor either way. */
export function weekOf(anchor: string, now: number): { start: number; end: number } {
  const a = Date.parse(anchor);
  const start = a + Math.floor((now - a) / WEEK_MS) * WEEK_MS;
  return { start, end: start + WEEK_MS };
}

export function claimsBetween(jobs: Iterable<Pick<BudgetJob, "claims">>, start: number, end: number): number {
  let n = 0;
  for (const j of jobs) for (const t of j.claims) if (t >= start && t < end) n++;
  return n;
}

let alsoSpent: () => Iterable<Pick<BudgetJob, "claims">> = () => [];
/** Other claims that spend the character generator's week: the map generator's (server/map-jobs.ts), each as many as it costs. */
export function spendsTheWeekToo(claims: () => Iterable<Pick<BudgetJob, "claims">>): void { alsoSpent = claims; }

/** Why the character generator isn't taking jobs, or null when it is. `worker`: whether it's there and able to work (worker-watch.ts). */
export function restingOf(jobs: Iterable<BudgetJob>, now: number, worker: WorkerState, b = budget): GeneratorStanding["resting"] {
  if (b.paused !== null) return { kind: "paused", reason: b.paused };
  if (worker.offline !== null) return { kind: "offline" };
  if (worker.unavailable && now < worker.unavailable.retryAt) return { kind: "unavailable", until: worker.unavailable.until };
  const week = weekOf(b.weekStartsAt, now);
  return claimsBetween([...jobs, ...alsoSpent()], week.start, week.end) >= b.perWeek ? { kind: "week", until: week.end } : null;
}

export const allowanceOf = (player: Player, s: ReadonlySet<string> = staff): GeneratorStanding["kind"] =>
  s.has(player.id) ? "staff" : player.id.startsWith("guest-") ? "guest" : "player";

/** A network's key on a guest's jobs: the address itself isn't kept. */
// the salt stays as it is: stored jobs carry these keys
export const ipKeyOf = (ip: string): string => crypto.createHash("sha256").update(`sketch-battle forge ${ip}`).digest("hex").slice(0, 16);

/**
 * Where a player stands: `held` is the drawings they hold (server/bounties.ts), `day` the day the per-network cap on
 * guests counts in, when more drawings are next given.
 */
export function standing(player: Player, ip: string, jobs: readonly BudgetJob[], now: number, worker: WorkerState, held: number, day: { start: number; end: number }, b = budget, s: ReadonlySet<string> = staff, g: ReadonlyMap<string, BonusGrant> = currentGrants()): Omit<GeneratorStanding, "gift"> {
  const kind = allowanceOf(player, s);
  const mine = jobs.filter((j) => j.owner === player.id);
  const bonus = bonusLeft(player.id, mine, g);
  const waiting = mine.filter((j) => j.status === "queued").length;
  const resting = restingOf(jobs, now, worker, b);
  let left = held, wall: GeneratorStanding["wall"] = null, moreAt: number | null = null;
  if (!left) { wall = "empty"; moreAt = day.end; }
  else if (kind === "guest") {
    const key = ipKeyOf(ip);
    if (jobs.filter((j) => j.allowance === "guest" && j.ipKey === key && j.createdAt >= day.start).length >= b.guest.perIpPerDay) { left = 0; wall = "network"; moreAt = day.end; }
  }
  if (wall && bonus) { wall = null; moreAt = null; }
  if (!wall && resting && waiting >= b.waitingPerPlayer) wall = "waiting";
  return { kind, left, wall, moreAt, resting, waiting, waitingPerPlayer: b.waitingPerPlayer, bonus };
}

const REFUSALS: Record<NonNullable<GeneratorStanding["wall"]>, string> = {
  empty: "you're out of drawings: bounties earn more",
  network: "guests on this network have made today's characters: sign in to draw more",
  waiting: "new characters are paused and your drawing is already waiting in line",
};
const OFFLINE_WAITING = "new characters are on a break and your drawing is already saved for when they're back";
const UNAVAILABLE_WAITING = "character creation is temporarily unavailable and your drawing is already saved for when it's back";

/** May this player send a drawing now: the allowance it draws on (a bonus character once their pile is empty), or why not. */
export function admit(st: Omit<GeneratorStanding, "gift">): { allowance: Allowance } | { refused: string } {
  if (!st.wall) return { allowance: st.left ? st.kind : "bonus" };
  if (st.wall === "waiting" && st.resting?.kind === "offline") return { refused: OFFLINE_WAITING };
  if (st.wall === "waiting" && st.resting?.kind === "unavailable") return { refused: UNAVAILABLE_WAITING };
  return { refused: REFUSALS[st.wall] };
}
