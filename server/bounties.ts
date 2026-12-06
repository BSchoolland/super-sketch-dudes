import fs from "node:fs";
import path from "node:path";
import type express from "express";
import { TIERS, progressOf, type BountyBoard, type BountyDef, type LevelStanding, type MatchFacts, type MatchReport, type Payout, type Reward } from "../shared/bounties";
import { isGuest, type Player } from "../shared/account";
import { TRACE_RE } from "../shared/wide";
import { AFTER_LAST, BOUNTY_POOL, BOUNTY_RULES, LEVELS, MATCH_XP } from "./progression";
import { findCharacter, starterIds } from "./library";
import { playerOf } from "./auth";

/**
 * Each player's bounties and XP: bounties dealt from the pool at the first look each day, both moved along by the
 * matches their client reports, and paid out as earned characters (spent through server/budget.ts) and levels. Kept
 * in <data>/bounties.json; every deal, completion, level-up and spend is a line in <data>/bounties.jsonl.
 */

interface Held { id: string; progress: number; done: boolean }
interface PlayerBounties {
  /** The day (YYYY-MM-DD in BOUNTY_RULES.timeZone) `cards` were dealt for. */
  day: string;
  cards: Held[];
  earned: number;
  /** XP in all, kept across days. */
  xp: number;
  /** Matches already counted today. */
  matches: string[];
}

type Rules = typeof BOUNTY_RULES;
type Log = { t: number; player: string; what: "dealt"; ids: string[]; draws: number } | { t: number; player: string; what: "done"; id: string; reward: Reward } | { t: number; player: string; what: "level"; level: number; reward: Reward } | { t: number; player: string; what: "spent"; earnedLeft: number } | { t: number; player: string; what: "kept"; from: number; kept: number };

/** A match shorter than this (frames at 60 a second) doesn't count. */
export const MIN_MATCH_FRAMES = 10 * 60;
/** Matches counted for one player a day, at most. */
export const MATCHES_PER_DAY = 60;

const byPlayer = new Map<string, PlayerBounties>();
let file = "", logFile = "";

export function loadBounties(dataDir: string): void {
  file = path.join(dataDir, "bounties.json");
  logFile = path.join(dataDir, "bounties.jsonl");
  byPlayer.clear();
  if (fs.existsSync(file)) for (const [id, b] of Object.entries(JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, PlayerBounties>)) byPlayer.set(id, b);
  checkPool(BOUNTY_POOL, BOUNTY_RULES);
  checkLevels(LEVELS, AFTER_LAST);
}
function save(): void {
  if (file) fs.writeFileSync(file, JSON.stringify(Object.fromEntries(byPlayer)));
}
function log(entry: Log): void {
  if (logFile) fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`);
}

/** The pool can be dealt by the rules: ids are unique, every tier has enough, and some deal lands in the reward range. Throws when not. */
export function checkPool(pool: readonly BountyDef[], rules: Rules): void {
  const ids = new Set<string>();
  for (const b of pool) {
    if (ids.has(b.id)) throw new Error(`bounty pool: "${b.id}" is in it twice`);
    ids.add(b.id);
    checkReward(b.reward, `bounty "${b.id}"`);
    if (!Number.isInteger(b.goal.count) || b.goal.count < 1) throw new Error(`bounty pool: "${b.id}" must ask for a whole count, 1 or more`);
  }
  for (const tier of TIERS) {
    const have = pool.filter((b) => b.tier === tier).length;
    if (have < rules.deal[tier]) throw new Error(`bounty pool: ${rules.deal[tier]} ${tier} bounties are dealt a day but the pool has ${have}`);
  }
  const lo = TIERS.reduce((n, t) => n + lowest(pool, t, rules.deal[t]), 0), hi = TIERS.reduce((n, t) => n + highest(pool, t, rules.deal[t]), 0);
  if (hi < rules.drawRange[0] || lo > rules.drawRange[1]) throw new Error(`bounty pool: a day's deal pays ${lo} to ${hi} characters, never within drawRange ${rules.drawRange.join(" to ")}`);
}
/** The levels climb, and each pays something. */
export function checkLevels(levels: readonly { xp: number; reward: Reward }[], after: { xp: number; reward: Reward }): void {
  levels.forEach((l, i) => {
    if (!Number.isInteger(l.xp) || l.xp <= (levels[i - 1]?.xp ?? 0)) throw new Error(`levels: level ${i + 2} must need more XP than level ${i + 1}`);
    checkReward(l.reward, `level ${i + 2}`);
  });
  if (!Number.isInteger(after.xp) || after.xp < 1) throw new Error("levels: AFTER_LAST.xp must be a whole number, 1 or more");
  checkReward(after.reward, "AFTER_LAST");
}
function checkReward(r: Reward, what: string): void {
  for (const [k, v] of Object.entries(r)) if ((k !== "draws" && k !== "xp") || !Number.isInteger(v) || (v as number) < 1) throw new Error(`${what}: a reward is { draws?, xp? }, each a whole number 1 or more`);
  if (!r.draws && !r.xp) throw new Error(`${what} pays nothing`);
}
const drawsOf = (r: Reward): number => r.draws ?? 0;
const rewards = (pool: readonly BountyDef[], tier: string): number[] => pool.filter((b) => b.tier === tier).map((b) => drawsOf(b.reward)).sort((a, b) => a - b);
const lowest = (pool: readonly BountyDef[], tier: string, n: number): number => rewards(pool, tier).slice(0, n).reduce((a, b) => a + b, 0);
const highest = (pool: readonly BountyDef[], tier: string, n: number): number => rewards(pool, tier).slice(-n || Infinity).reduce((a, b) => a + b, 0);

/** A day's deal: so many of each tier, redrawn until together they earn within the reward range. */
export function deal(pool: readonly BountyDef[], rules: Rules, random: () => number = Math.random): BountyDef[] {
  for (let attempt = 0; attempt < 500; attempt++) {
    const picked = TIERS.flatMap((tier) => {
      const left = pool.filter((b) => b.tier === tier);
      return Array.from({ length: rules.deal[tier] }, () => left.splice(Math.floor(random() * left.length), 1)[0]);
    });
    const total = picked.reduce((n, b) => n + drawsOf(b.reward), 0);
    if (total >= rules.drawRange[0] && total <= rules.drawRange[1]) return picked;
  }
  throw new Error(`bounty pool: 500 deals and none paid within drawRange ${rules.drawRange.join(" to ")}`);
}

/** The day `now` is in, in `timeZone`: its date and when it starts and ends. */
export function dayOf(now: number, timeZone = BOUNTY_RULES.timeZone): { key: string; start: number; end: number } {
  const key = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const midnight = (date: string): number => {
    // the zone's offset at UTC midnight of that date, applied twice so a DST change that day lands right
    const utc = Date.parse(`${date}T00:00:00Z`);
    let t = utc;
    for (let i = 0; i < 2; i++) t = utc - offsetAt(t, timeZone);
    return t;
  };
  const next = new Date(Date.parse(`${key}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return { key, start: midnight(key), end: midnight(next) };
}
function offsetAt(t: number, timeZone: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(t).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000;
}

const defOf = (id: string): BountyDef | undefined => BOUNTY_POOL.find((b) => b.id === id);

/** The player's bounties for today: dealt now if they haven't been, and yesterday's earned ones cut to what's kept. */
function today(playerId: string, now: number): PlayerBounties {
  const day = dayOf(now).key;
  let b = byPlayer.get(playerId);
  if (b?.day === day) return b;
  const earned = Math.min(b?.earned ?? 0, BOUNTY_RULES.keepEarned);
  if (b && b.earned !== earned) log({ t: now, player: playerId, what: "kept", from: b.earned, kept: earned });
  const dealt = deal(BOUNTY_POOL, BOUNTY_RULES);
  b = { day, cards: dealt.map((d) => ({ id: d.id, progress: 0, done: false })), earned, xp: b?.xp ?? 0, matches: [] };
  byPlayer.set(playerId, b);
  log({ t: now, player: playerId, what: "dealt", ids: dealt.map((d) => d.id), draws: dealt.reduce((n, d) => n + drawsOf(d.reward), 0) });
  save();
  return b;
}

export function boardOf(playerId: string, now = Date.now()): BountyBoard {
  const b = today(playerId, now);
  return {
    cards: b.cards.flatMap((c) => {
      const d = defOf(c.id);
      // a bounty taken out of the pool mid-day leaves the board
      return d ? [{ id: d.id, tier: d.tier, text: d.text, reward: d.reward, progress: Math.min(c.progress, d.goal.count), count: d.goal.count, done: c.done }] : [];
    }),
    level: levelOf(b.xp),
    earned: b.earned,
    resetsAt: dayOf(now).end,
    keepEarned: BOUNTY_RULES.keepEarned,
  };
}

/** Earned characters the player holds now. */
export const earnedOf = (playerId: string, now = Date.now()): number => today(playerId, now).earned;

/** One earned character paid for a drawing. */
export function spendEarned(playerId: string, now = Date.now()): void {
  const b = today(playerId, now);
  if (b.earned < 1) throw new Error(`${playerId} spent an earned character they don't have`);
  b.earned--;
  log({ t: now, player: playerId, what: "spent", earnedLeft: b.earned });
  save();
}

/** What a reported match was for the reporting player, or why it doesn't count. */
export function factsOf(playerId: string, r: MatchReport, owners: (fighter: string) => string | null): MatchFacts | string {
  const me = r.slots[r.slot];
  if (!me || me.cpu) return "that slot isn't you";
  if (r.frames < MIN_MATCH_FRAMES) return "too short to count";
  const foes = r.slots.filter((s, i) => i !== r.slot && (me.team === null || s.team !== me.team));
  if (!foes.length) return "nobody to fight";
  const ownerOf = (fighter: string): "own" | "community" | "house" => {
    const owner = owners(fighter);
    return owner === null ? "house" : owner === playerId ? "own" : "community";
  };
  return {
    won: r.winner >= 0 && (r.teams ? me.team === r.winner : r.winner === r.slot),
    kos: me.kos,
    online: r.kind === "online" && foes.some((s) => !s.cpu),
    cpu: foes.some((s) => s.cpu),
    using: ownerOf(me.fighter),
    againstCommunity: foes.some((s) => { const o = ownerOf(s.fighter); return o === "community"; }),
  };
}

/** XP reaching level `n` (2 and up). */
function xpFor(n: number): number {
  if (n <= LEVELS.length + 1) return LEVELS[n - 2].xp;
  return LEVELS[LEVELS.length - 1].xp + (n - LEVELS.length - 1) * AFTER_LAST.xp;
}
const rewardFor = (n: number): Reward => (n <= LEVELS.length + 1 ? LEVELS[n - 2].reward : AFTER_LAST.reward);

export function levelOf(xp: number): LevelStanding {
  let level = 1;
  while (xp >= xpFor(level + 1)) level++;
  return { level, xp, from: level === 1 ? 0 : xpFor(level), to: xpFor(level + 1), next: rewardFor(level + 1) };
}

/** A finished match moves the player's bounties and XP: what it paid, bounties and levels paid out at once. */
export function countMatch(playerId: string, trace: string, facts: MatchFacts, now = Date.now()): Payout | string {
  const b = today(playerId, now);
  if (b.matches.includes(trace)) return "already counted";
  if (b.matches.length >= MATCHES_PER_DAY) return "enough matches counted today";
  b.matches.push(trace);
  const pay: Payout = { xp: 0, draws: 0, bounties: [], levels: [] };
  const take = (r: Reward): void => { pay.xp += r.xp ?? 0; pay.draws += r.draws ?? 0; };
  take({ xp: MATCH_XP.played + (facts.won ? MATCH_XP.won : 0) });
  for (const c of b.cards) {
    const d = defOf(c.id);
    if (!d || c.done) continue;
    c.progress += progressOf(d.goal, facts);
    if (c.progress >= d.goal.count) {
      c.done = true;
      take(d.reward);
      pay.bounties.push({ id: d.id, text: d.text, reward: d.reward });
      log({ t: now, player: playerId, what: "done", id: d.id, reward: d.reward });
    }
  }
  // a level's own XP can reach the next one
  const before = levelOf(b.xp).level;
  b.xp += pay.xp;
  for (let n = before + 1; n <= levelOf(b.xp).level; n++) {
    const reward = rewardFor(n);
    pay.levels.push({ level: n, reward });
    take(reward);
    if (reward.xp) b.xp += reward.xp;
    log({ t: now, player: playerId, what: "level", level: n, reward });
  }
  b.earned += pay.draws;
  save();
  return pay;
}

/** A guest signed in: what they earned goes with them (the account's own bounties for today stay as they are). */
export function moveBounties(from: string, to: string, now = Date.now()): void {
  const g = byPlayer.get(from);
  if (!g) return;
  byPlayer.delete(from);
  const into = today(to, now);
  if (g.day === dayOf(now).key) into.earned += g.earned;
  into.xp += g.xp;
  save();
}
export function forgetBounties(playerId: string): void {
  if (byPlayer.delete(playerId)) save();
}

/** Who drew a fighter: a player id, or null for the house's (starters and the built-in roster). */
function ownerOf(fighter: string): string | null {
  if (starterIds().includes(fighter)) return null;
  return findCharacter(fighter)?.owner ?? null;
}

function parseReport(v: unknown): MatchReport | null {
  const r = v as Partial<MatchReport> | null;
  if (!r || typeof r.trace !== "string" || !TRACE_RE.test(r.trace) || (r.kind !== "online" && r.kind !== "local")) return null;
  if (!Number.isInteger(r.slot) || !Number.isInteger(r.winner) || !Number.isInteger(r.frames) || !Array.isArray(r.slots) || r.slots.length < 2 || r.slots.length > 8) return null;
  const slots = r.slots.map((s) => (s && typeof s.fighter === "string" && typeof s.cpu === "boolean" && (s.team === null || Number.isInteger(s.team)) && Number.isInteger(s.kos) && s.kos >= 0 && s.kos < 100 ? { fighter: s.fighter, cpu: s.cpu, team: s.team, kos: s.kos } : null));
  if (slots.some((s) => !s)) return null;
  if (typeof r.teams !== "boolean") return null;
  return { trace: r.trace, kind: r.kind, slot: r.slot!, winner: r.winner!, teams: r.teams, frames: r.frames!, slots: slots as MatchReport["slots"] };
}

export function attachBounties(api: express.Router): void {
  api.get("/bounties", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    res.json(boardOf(player.id));
  });

  // the client finished a match: { MatchReport } -> what it completed and the board after
  api.post("/bounties/match", (req, res) => {
    const player: Player | null = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    const report = parseReport(req.body);
    if (!report) return res.status(400).json({ error: "not a match report" });
    const event = res.locals.event as { set(k: string, v: unknown): unknown } | undefined;
    const facts = factsOf(player.id, report, ownerOf);
    const counted = typeof facts === "string" ? facts : countMatch(player.id, report.trace, facts);
    event?.set("bounties", { trace: report.trace, guest: isGuest(player.id), ...(typeof counted === "string" ? { skipped: counted } : { xp: counted.xp, draws: counted.draws, done: counted.bounties.map((d) => d.id), levels: counted.levels.map((l) => l.level) }) });
    res.json({ payout: typeof counted === "string" ? null : counted, skipped: typeof counted === "string" ? counted : null, board: boardOf(player.id) });
  });
}
