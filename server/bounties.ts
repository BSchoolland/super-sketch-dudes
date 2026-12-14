import fs from "node:fs";
import path from "node:path";
import type express from "express";
import { TIERS, progressOf, type BountyBoard, type BountyDef, type BountyEvent, type LevelStanding, type MatchFacts, type MatchReport, type Payout, type Reward, type Waiting } from "../shared/bounties";
import { isGuest, type Player } from "../shared/account";
import { TRACE_RE } from "../shared/wide";
import { AFTER_LAST, BOUNTY_POOL, BOUNTY_RULES, DAILY_GIFT, DRAWING_CAP, LEVELS, MAP_CAP, MATCH_XP, XP_PER_DRAWING, XP_PER_MAP } from "./progression";
import { findCharacter, starterIds } from "./library";
import { playerOf } from "./auth";
import { staffIds } from "./budget";
import { hasReadyMap, isReadyMap } from "./map-jobs";

/**
 * Each player's drawings, map generations, bounties and XP. The first look each day gives the day's gift and deals
 * bounties from the pool; the matches their client reports (and the characters they save) move bounties and XP
 * along; rewards and levels add drawings and map generations, each up to its cap, and what doesn't fit waits to be
 * claimed or turned into XP (at the day's end, by itself). Drawings are spent through server/budget.ts, map
 * generations by server/map-jobs.ts. Kept in <data>/bounties.json; every gift, deal, completion, level-up, claim,
 * conversion and spend is a line in <data>/bounties.jsonl.
 */

/** `seen`: for a bounty of different things (stages, saves), the ones it counted. */
interface Held { id: string; progress: number; done: boolean; seen?: string[] }
interface PlayerBounties {
  /** The day (YYYY-MM-DD in BOUNTY_RULES.timeZone) `cards` were dealt and the gift given for. */
  day: string;
  cards: Held[];
  /** Drawings held, at most DRAWING_CAP. */
  held: number;
  /** Map generations held, at most MAP_CAP. */
  maps: number;
  waiting: Waiting[];
  /** XP in all, kept across days. */
  xp: number;
  /** Matches already counted today. */
  matches: string[];
  /** Numbers waiting rewards' ids. */
  seq: number;
  /** They've been shown (or found by themselves) what a map generation is for: the nudge isn't shown again. */
  mapNudged?: boolean;
}

type Rules = typeof BOUNTY_RULES;
type Log = { t: number; player: string } & (
  | { what: "dealt"; ids: string[]; draws: number; maps: number }
  | { what: "gift"; draws: number }
  | { what: "done"; id: string; reward: Reward }
  | { what: "level"; level: number; reward: Reward }
  | { what: "waiting"; from: string; draws: number; maps: number }
  | { what: "claimed"; from: string; draws: number; maps: number }
  | { what: "converted"; from: string; draws: number; maps: number; xp: number; auto: boolean }
  | { what: "spent"; held: number }
  | { what: "spent-map"; maps: number }
  | { what: "refilled" }
  | { what: "map-nudged" }
);

/** A match shorter than this (frames at 60 a second) doesn't count. */
export const MIN_MATCH_FRAMES = 10 * 60;
/** Matches counted for one player a day, at most. */
export const MATCHES_PER_DAY = 60;

const byPlayer = new Map<string, PlayerBounties>();
let file = "", logFile = "", devLogin = false;

export function loadBounties(dataDir: string, opts: { devLogin: boolean }): void {
  file = path.join(dataDir, "bounties.json");
  logFile = path.join(dataDir, "bounties.jsonl");
  devLogin = opts.devLogin;
  byPlayer.clear();
  if (fs.existsSync(file)) for (const [id, b] of Object.entries(JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, PlayerBounties>)) {
    // kept before map generations were
    b.maps ??= 0;
    for (const w of b.waiting) w.maps ??= 0;
    byPlayer.set(id, b);
  }
  checkPool(BOUNTY_POOL, BOUNTY_RULES);
  checkLevels(LEVELS, AFTER_LAST);
}
function save(): void {
  if (file) fs.writeFileSync(file, JSON.stringify(Object.fromEntries(byPlayer)));
}
function log(entry: Log): void {
  if (logFile) fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`);
}

/**
 * The pool can be dealt by the rules, to anyone: ids are unique, every tier has enough without the bounties that need
 * something, and some deal lands in both reward ranges. Throws when not.
 */
export function checkPool(pool: readonly BountyDef[], rules: Rules): void {
  const ids = new Set<string>();
  for (const b of pool) {
    if (ids.has(b.id)) throw new Error(`bounty pool: "${b.id}" is in it twice`);
    ids.add(b.id);
    checkReward(b.reward, `bounty "${b.id}"`);
    if (!Number.isInteger(b.goal.count) || b.goal.count < 1) throw new Error(`bounty pool: "${b.id}" must ask for a whole count, 1 or more`);
  }
  const anyone = pool.filter((b) => !b.needs);
  for (const tier of TIERS) {
    const have = anyone.filter((b) => b.tier === tier).length;
    if (have < rules.deal[tier]) throw new Error(`bounty pool: ${rules.deal[tier]} ${tier} bounties are dealt a day but the pool has ${have} anyone can be dealt`);
  }
  for (const [what, range, of] of [["characters", rules.drawRange, drawsOf], ["map generations", rules.mapRange, mapsOf]] as const) {
    const lo = TIERS.reduce((n, t) => n + lowest(anyone, t, rules.deal[t], of), 0), hi = TIERS.reduce((n, t) => n + highest(anyone, t, rules.deal[t], of), 0);
    if (hi < range[0] || lo > range[1]) throw new Error(`bounty pool: a day's deal pays ${lo} to ${hi} ${what}, never within ${range.join(" to ")}`);
  }
}
/** The levels climb, and each pays something: drawings or XP, never map generations (bounties alone pay those). */
export function checkLevels(levels: readonly { xp: number; reward: Reward }[], after: { xp: number; reward: Reward }): void {
  levels.forEach((l, i) => {
    if (!Number.isInteger(l.xp) || l.xp <= (levels[i - 1]?.xp ?? 0)) throw new Error(`levels: level ${i + 2} must need more XP than level ${i + 1}`);
    checkReward(l.reward, `level ${i + 2}`);
    if (l.reward.maps) throw new Error(`levels: level ${i + 2} pays map generations, which only bounties pay`);
  });
  if (!Number.isInteger(after.xp) || after.xp < 1) throw new Error("levels: AFTER_LAST.xp must be a whole number, 1 or more");
  checkReward(after.reward, "AFTER_LAST");
  if (after.reward.maps) throw new Error("levels: AFTER_LAST pays map generations, which only bounties pay");
}
function checkReward(r: Reward, what: string): void {
  for (const [k, v] of Object.entries(r)) if (!["draws", "maps", "xp"].includes(k) || !Number.isInteger(v) || (v as number) < 1) throw new Error(`${what}: a reward is { draws?, maps?, xp? }, each a whole number 1 or more`);
  if (!r.draws && !r.maps && !r.xp) throw new Error(`${what} pays nothing`);
}
const drawsOf = (r: Reward): number => r.draws ?? 0;
const mapsOf = (r: Reward): number => r.maps ?? 0;
type Of = (r: Reward) => number;
const rewards = (pool: readonly BountyDef[], tier: string, of: Of): number[] => pool.filter((b) => b.tier === tier).map((b) => of(b.reward)).sort((a, b) => a - b);
const lowest = (pool: readonly BountyDef[], tier: string, n: number, of: Of): number => rewards(pool, tier, of).slice(0, n).reduce((a, b) => a + b, 0);
const highest = (pool: readonly BountyDef[], tier: string, n: number, of: Of): number => rewards(pool, tier, of).slice(-n || Infinity).reduce((a, b) => a + b, 0);

/**
 * A day's deal: so many of each tier, of the bounties this player can be dealt (`has`: what they have that a bounty
 * needs), redrawn until together they pay within both reward ranges.
 */
export function deal(pool: readonly BountyDef[], rules: Rules, random: () => number = Math.random, has: { map: boolean } = { map: false }): BountyDef[] {
  const open = pool.filter((b) => !b.needs || has[b.needs]);
  for (let attempt = 0; attempt < 500; attempt++) {
    const picked = TIERS.flatMap((tier) => {
      const left = open.filter((b) => b.tier === tier);
      return Array.from({ length: rules.deal[tier] }, () => left.splice(Math.floor(random() * left.length), 1)[0]);
    });
    const draws = picked.reduce((n, b) => n + drawsOf(b.reward), 0), maps = picked.reduce((n, b) => n + mapsOf(b.reward), 0);
    if (draws >= rules.drawRange[0] && draws <= rules.drawRange[1] && maps >= rules.mapRange[0] && maps <= rules.mapRange[1]) return picked;
  }
  throw new Error(`bounty pool: 500 deals and none paid within drawRange ${rules.drawRange.join(" to ")} and mapRange ${rules.mapRange.join(" to ")}`);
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

/** The player's day: on the first look of a new one, yesterday's waiting rewards turn into XP, bounties are dealt and the gift is given. */
function today(playerId: string, now: number): PlayerBounties {
  const day = dayOf(now).key;
  const was = byPlayer.get(playerId);
  if (was?.day === day) return was;
  const b: PlayerBounties = { day, cards: [], held: was?.held ?? 0, maps: was?.maps ?? 0, waiting: [], xp: was?.xp ?? 0, matches: [], seq: was?.seq ?? 0, mapNudged: was?.mapNudged };
  byPlayer.set(playerId, b);
  for (const w of was?.waiting ?? []) convert(b, playerId, w, now, true);
  const dealt = deal(BOUNTY_POOL, BOUNTY_RULES, Math.random, { map: hasReadyMap(playerId) });
  b.cards = dealt.map((d) => ({ id: d.id, progress: 0, done: false }));
  log({ t: now, player: playerId, what: "dealt", ids: dealt.map((d) => d.id), draws: dealt.reduce((n, d) => n + drawsOf(d.reward), 0), maps: dealt.reduce((n, d) => n + mapsOf(d.reward), 0) });
  const gift = giftFor(playerId);
  log({ t: now, player: playerId, what: "gift", draws: gift });
  pay(b, playerId, { draws: gift }, "Showed up today", now);
  save();
  return b;
}
const giftFor = (playerId: string): number => (isGuest(playerId) ? DAILY_GIFT.guest : DAILY_GIFT.player);

/** A reward's drawings and map generations to what the player holds, as many as fit; the rest wait. Its XP is the caller's. */
function pay(b: PlayerBounties, playerId: string, r: Reward, from: string, now: number, out?: Payout): void {
  const draws = Math.min(drawsOf(r), DRAWING_CAP - b.held), maps = Math.min(mapsOf(r), MAP_CAP - b.maps);
  b.held += draws;
  b.maps += maps;
  if (out) { out.draws += draws; out.maps += maps; }
  const over = { draws: drawsOf(r) - draws, maps: mapsOf(r) - maps };
  if (!over.draws && !over.maps) return;
  b.waiting.push({ id: `w${++b.seq}`, from, ...over });
  if (out) { out.waiting.draws += over.draws; out.waiting.maps += over.maps; }
  log({ t: now, player: playerId, what: "waiting", from, ...over });
}

/** XP, and what every level it reaches pays (a level's own XP can reach the next one). */
function addXp(b: PlayerBounties, playerId: string, xp: number, now: number, out?: Payout): void {
  const before = levelOf(b.xp).level;
  b.xp += xp;
  if (out) out.xp += xp;
  for (let n = before + 1; n <= levelOf(b.xp).level; n++) {
    const reward = rewardFor(n);
    out?.levels.push({ level: n, reward });
    log({ t: now, player: playerId, what: "level", level: n, reward });
    pay(b, playerId, reward, `Level ${n}`, now, out);
    if (reward.xp) { b.xp += reward.xp; if (out) out.xp += reward.xp; }
  }
}

const xpOf = (w: Pick<Waiting, "draws" | "maps">): number => w.draws * XP_PER_DRAWING + w.maps * XP_PER_MAP;

function convert(b: PlayerBounties, playerId: string, w: Waiting, now: number, auto: boolean): void {
  b.waiting = b.waiting.filter((x) => x !== w);
  const xp = xpOf(w);
  log({ t: now, player: playerId, what: "converted", from: w.from, draws: w.draws, maps: w.maps, xp, auto });
  addXp(b, playerId, xp, now);
}

/** Makes maps without holding a map generation: staff, and anyone on a dev server. What they hold is spent first. */
export const mapsUnlimited = (playerId: string): boolean => devLogin || staffIds().has(playerId);

export function boardOf(playerId: string, now = Date.now()): BountyBoard {
  const b = today(playerId, now);
  return {
    held: b.held, cap: DRAWING_CAP, gift: giftFor(playerId),
    maps: b.maps, mapCap: MAP_CAP, mapsUnlimited: mapsUnlimited(playerId),
    mapNudge: !b.mapNudged && b.maps > 0 && !mapsUnlimited(playerId),
    cards: b.cards.flatMap((c) => {
      const d = defOf(c.id);
      // a bounty taken out of the pool mid-day leaves the board
      return d ? [{ id: d.id, tier: d.tier, text: d.text, reward: d.reward, progress: Math.min(c.progress, d.goal.count), count: d.goal.count, done: c.done }] : [];
    }),
    waiting: b.waiting,
    level: levelOf(b.xp),
    xpPerDrawing: XP_PER_DRAWING,
    xpPerMap: XP_PER_MAP,
    resetsAt: dayOf(now).end,
  };
}

/** Drawings the player holds now. */
export const heldOf = (playerId: string, now = Date.now()): number => today(playerId, now).held;
/** Map generations the player holds now. */
export const mapsHeldOf = (playerId: string, now = Date.now()): number => today(playerId, now).maps;

/** One drawing spent on a character. */
export function spendDrawing(playerId: string, now = Date.now()): void {
  const b = today(playerId, now);
  if (b.held < 1) throw new Error(`${playerId} spent a drawing they don't have`);
  b.held--;
  log({ t: now, player: playerId, what: "spent", held: b.held });
  save();
}

/** A map is sent: one of their map generations is spent, if they hold one. False when they hold none and must. */
export function spendMap(playerId: string, now = Date.now()): boolean {
  const b = today(playerId, now);
  if (b.maps < 1) return mapsUnlimited(playerId);
  b.maps--;
  b.mapNudged = true;
  log({ t: now, player: playerId, what: "spent-map", maps: b.maps });
  save();
  return true;
}

/** They saw the map nudge: it isn't shown again. */
export function seeMapNudge(playerId: string, now = Date.now()): void {
  const b = today(playerId, now);
  if (b.mapNudged) return;
  b.mapNudged = true;
  log({ t: now, player: playerId, what: "map-nudged" });
  save();
}

/** Staff fill their pile to the cap, to try things. */
export function refillDrawings(playerId: string, now = Date.now()): void {
  today(playerId, now).held = DRAWING_CAP;
  log({ t: now, player: playerId, what: "refilled" });
  save();
}

/** A waiting reward into what they hold, as much as fits now. A string is why none could be. */
export function claimWaiting(playerId: string, id: string, now = Date.now()): string | null {
  const b = today(playerId, now);
  const w = b.waiting.find((x) => x.id === id);
  if (!w) return "nothing like that is waiting";
  const draws = Math.min(w.draws, DRAWING_CAP - b.held), maps = Math.min(w.maps, MAP_CAP - b.maps);
  if (!draws && !maps) return w.maps && !w.draws ? `you're holding ${MAP_CAP} map generations, the most you can: draw a map first` : `you're holding ${DRAWING_CAP}, the most you can: draw one first`;
  b.held += draws;
  b.maps += maps;
  w.draws -= draws;
  w.maps -= maps;
  if (!w.draws && !w.maps) b.waiting = b.waiting.filter((x) => x !== w);
  log({ t: now, player: playerId, what: "claimed", from: w.from, draws, maps });
  save();
  return null;
}

/** A waiting reward turned into XP now. */
export function convertWaiting(playerId: string, id: string, now = Date.now()): string | null {
  const b = today(playerId, now);
  const w = b.waiting.find((x) => x.id === id);
  if (!w) return "nothing like that is waiting";
  convert(b, playerId, w, now, false);
  save();
  return null;
}

/**
 * What a reported match was for the reporting player, or why it doesn't count. `owners`: who drew a fighter (null for
 * the house's); `playerMap`: whether a stage is a map a player drew.
 */
export function factsOf(playerId: string, r: MatchReport, owners: (fighter: string) => string | null, playerMap: (stage: string) => boolean): MatchFacts | string {
  const me = r.slots[r.slot];
  if (!me || me.cpu) return "that slot isn't you";
  if (r.frames < MIN_MATCH_FRAMES) return "too short to count";
  const foes = r.slots.filter((s, i) => i !== r.slot && (!r.teams || s.team !== me.team));
  if (!foes.length) return "nobody to fight";
  const ownerOf = (fighter: string): "own" | "community" | "house" => {
    const owner = owners(fighter);
    return owner === null ? "house" : owner === playerId ? "own" : "community";
  };
  return {
    won: r.winner >= 0 && (r.teams ? me.team === r.winner : r.winner === r.slot),
    kos: me.kos,
    using: ownerOf(me.fighter),
    community: r.slots.some((s) => ownerOf(s.fighter) === "community"),
    fighters: new Set(r.slots.map((s) => s.fighter)).size,
    stage: r.stage,
    playerMap: playerMap(r.stage),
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

/** Moves the day's bounties by an event: what they paid, into `out`, and the XP their rewards carry. */
function advance(b: PlayerBounties, playerId: string, e: BountyEvent, now: number, out: Payout): number {
  let xp = 0;
  for (const c of b.cards) {
    const d = defOf(c.id);
    if (!d || c.done) continue;
    const step = progressOf(d.goal, e, c.seen);
    if (!step.by) continue;
    c.progress += step.by;
    if (step.saw) c.seen = [...(c.seen ?? []), step.saw];
    if (c.progress < d.goal.count) continue;
    c.done = true;
    out.bounties.push({ id: d.id, text: d.text, reward: d.reward });
    log({ t: now, player: playerId, what: "done", id: d.id, reward: d.reward });
    pay(b, playerId, d.reward, d.text, now, out);
    xp += d.reward.xp ?? 0;
  }
  return xp;
}
const nothing = (): Payout => ({ xp: 0, draws: 0, maps: 0, waiting: { draws: 0, maps: 0 }, bounties: [], levels: [] });

/** A finished match moves the player's bounties and XP: what it paid, bounties and levels paid out at once. */
export function countMatch(playerId: string, trace: string, facts: MatchFacts, now = Date.now()): Payout | string {
  const b = today(playerId, now);
  if (b.matches.includes(trace)) return "already counted";
  if (b.matches.length >= MATCHES_PER_DAY) return "enough matches counted today";
  b.matches.push(trace);
  const out = nothing();
  const xp = MATCH_XP.played + (facts.won ? MATCH_XP.won : 0) + advance(b, playerId, { kind: "match", facts }, now, out);
  addXp(b, playerId, xp, now, out);
  save();
  return out;
}

/** The player saved someone else's character from COMMUNITY: it moves the bounties that ask for that. */
export function countSave(playerId: string, character: string, now = Date.now()): Payout {
  const b = today(playerId, now);
  const out = nothing();
  const xp = advance(b, playerId, { kind: "save", character }, now, out);
  if (xp) addXp(b, playerId, xp, now, out);
  save();
  return out;
}

/** A guest signed in: their drawings, map generations, waiting rewards and XP go with them (the account's bounties for today stay as they are). */
export function moveBounties(from: string, to: string, now = Date.now()): void {
  const g = byPlayer.get(from);
  if (!g) return;
  byPlayer.delete(from);
  const into = today(to, now);
  // a guest's leftover from an earlier day was never converted: it is now
  if (g.day !== dayOf(now).key) for (const w of g.waiting) addXp(g, from, xpOf(w), now);
  else for (const w of g.waiting) into.waiting.push({ ...w, id: `w${++into.seq}` });
  pay(into, to, { draws: g.held, maps: g.maps }, "What you had as a guest", now);
  addXp(into, to, g.xp, now);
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
  if (typeof r.stage !== "string" || !r.stage || r.stage.length > 64) return null;
  const slots = r.slots.map((s) => (s && typeof s.fighter === "string" && typeof s.cpu === "boolean" && (s.team === null || Number.isInteger(s.team)) && Number.isInteger(s.kos) && s.kos >= 0 && s.kos < 100 ? { fighter: s.fighter, cpu: s.cpu, team: s.team, kos: s.kos } : null));
  if (slots.some((s) => !s)) return null;
  if (typeof r.teams !== "boolean") return null;
  return { trace: r.trace, kind: r.kind, slot: r.slot!, winner: r.winner!, teams: r.teams, frames: r.frames!, slots: slots as MatchReport["slots"], stage: r.stage };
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
    const facts = factsOf(player.id, report, ownerOf, isReadyMap);
    const counted = typeof facts === "string" ? facts : countMatch(player.id, report.trace, facts);
    event?.set("bounties", { trace: report.trace, kind: report.kind, guest: isGuest(player.id), ...(typeof counted === "string" ? { skipped: counted } : { xp: counted.xp, draws: counted.draws, maps: counted.maps, waiting: counted.waiting, done: counted.bounties.map((d) => d.id), levels: counted.levels.map((l) => l.level) }) });
    res.json({ payout: typeof counted === "string" ? null : counted, skipped: typeof counted === "string" ? counted : null, board: boardOf(player.id) });
  });

  api.post("/bounties/map-nudge", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    seeMapNudge(player.id);
    res.json(boardOf(player.id));
  });

  // a waiting reward: into what they hold (as much as fits), or turned into XP
  for (const [route, act] of [["claim", claimWaiting], ["convert", convertWaiting]] as const) {
    api.post(`/bounties/waiting/:id/${route}`, (req, res) => {
      const player = playerOf(req);
      if (!player) return res.status(401).json({ error: "not signed in" });
      const why = act(player.id, req.params.id);
      if (why) return res.status(409).json({ error: why, board: boardOf(player.id) });
      res.json(boardOf(player.id));
    });
  }
}
