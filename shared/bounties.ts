/**
 * Drawings, map generations, bounties and levels. A player holds a pile of drawings (new characters they may send to
 * the character generator) and a few map generations (maps they may send to the map generator), each up to a cap.
 * Each day they play, they're given a few drawings and dealt a few bounties (server/progression.ts holds every one
 * that can be dealt) that pay drawings, map generations, XP or a mix; bounties are the only way to earn map
 * generations. Every finished match pays XP too, and each level reached pays its own reward. What doesn't fit waits to
 * be claimed, or turns into XP. Shared so the client can word them.
 */

export const TIERS = ["easy", "medium", "hard"] as const;
export type BountyTier = (typeof TIERS)[number];

/**
 * What a bounty asks for. Every kind of finished battle counts the same (VS BOTS, here, online):
 *   count      how many
 *   of         "play": battles finished; "win": battles won; "ko": fighters knocked out; "stages": different stages
 *              battled on; "save": other players' characters saved from COMMUNITY (not a battle)
 * and of battles, only those where (each missing means any):
 *   using      "own": the player fought as a character they drew; "community": as one someone else drew
 *   featuring  "community": some character in it, theirs or anyone's, was drawn by another player
 *   fighters   at least this many different characters were in it
 *   on         "player-map": it was on a map a player drew
 */
export interface BountyGoal {
  count: number;
  of: "play" | "win" | "ko" | "stages" | "save";
  using?: "own" | "community";
  featuring?: "community";
  fighters?: number;
  on?: "player-map";
}

/** What a bounty or a level pays: new characters to draw, map generations, XP. */
export interface Reward {
  draws?: number;
  maps?: number;
  xp?: number;
}

export interface BountyDef {
  /** Stable: progress is kept under it, so don't reuse one for a different bounty. */
  id: string;
  tier: BountyTier;
  /** What the player reads. */
  text: string;
  reward: Reward;
  goal: BountyGoal;
  /** Dealt only to a player who has what it needs: "map", a finished map of their own to battle on. */
  needs?: "map";
}

/** One of a player's bounties today, as they see it. */
export interface BountyCard {
  id: string;
  tier: BountyTier;
  text: string;
  reward: Reward;
  progress: number;
  count: number;
  done: boolean;
}

/** Where a player is on the levels. */
export interface LevelStanding {
  level: number;
  /** XP in all. */
  xp: number;
  /** XP the current level started at, and the next one starts at. */
  from: number;
  to: number;
  /** What reaching the next level pays. */
  next: Reward;
}

/** Drawings or map generations a reward paid that didn't fit under their cap: claimed once there's room, or turned into XP. */
export interface Waiting {
  id: string;
  /** What paid them: "Showed up today", a bounty's text, "Level 4". */
  from: string;
  draws: number;
  maps: number;
}

/** A player's drawings, today's bounties and their level. */
export interface BountyBoard {
  /** Drawings they hold. */
  held: number;
  /** The most they can hold. */
  cap: number;
  /** Drawings showing up each day gives them. */
  gift: number;
  cards: BountyCard[];
  waiting: Waiting[];
  level: LevelStanding;
  /** Map generations they hold, and the most they can. */
  maps: number;
  mapCap: number;
  /** They make maps without spending one (staff, a dev server): what they hold is spent first. */
  mapsUnlimited: boolean;
  /** They hold a map generation and haven't yet been shown what it's for. */
  mapNudge: boolean;
  /** XP a waiting drawing, and a waiting map generation, turns into. */
  xpPerDrawing: number;
  xpPerMap: number;
  /** When today's bounties end (waiting drawings turn into XP) and tomorrow's gift is due, epoch ms. */
  resetsAt: number;
}

/** What a client tells the server about a match it finished (POST /bounties/match). */
export interface MatchReport {
  /** The match's trace: a match counts once. */
  trace: string;
  /** "online": the relay's match; "local": this computer only, as VS BOTS with nobody else in the room is. Logged; every kind counts the same. */
  kind: "online" | "local";
  /** The reporting player's slot. */
  slot: number;
  /** Per slot: the fighter id, whether a CPU played it, and its team (null outside team battles). */
  slots: { fighter: string; cpu: boolean; team: number | null; kos: number }[];
  /** The winning slot (the winning team's number in a team battle), or -1 for none (a draw, or quit before the end). */
  winner: number;
  teams: boolean;
  frames: number;
  /** The stage it was on: a stock stage's id, or a player's map's (fmap-…). */
  stage: string;
}

/** What one finished match was, for one player, in the terms a goal asks about. */
export interface MatchFacts {
  won: boolean;
  kos: number;
  /** Who drew the fighter they played: themselves, someone else, or the house (a starter). */
  using: "own" | "community" | "house";
  /** Some character in it, theirs or anyone's, was drawn by another player. */
  community: boolean;
  /** Different characters in it. */
  fighters: number;
  stage: string;
  /** The stage is a map a player drew. */
  playerMap: boolean;
}

/** Something a player did that a bounty can count. */
export type BountyEvent = { kind: "match"; facts: MatchFacts } | { kind: "save"; character: string };

/**
 * How much one event moves a goal. Goals of different things ("stages", "save") count each thing once: `seen` is
 * what the bounty already counted, and `saw` the thing to add to it.
 */
export function progressOf(goal: BountyGoal, e: BountyEvent, seen: readonly string[] = []): { by: number; saw?: string } {
  const none = { by: 0 };
  if (e.kind === "save") return goal.of === "save" && !seen.includes(e.character) ? { by: 1, saw: e.character } : none;
  const m = e.facts;
  if (goal.of === "save") return none;
  if (goal.using && goal.using !== m.using) return none;
  if (goal.featuring === "community" && !m.community) return none;
  if (goal.fighters && m.fighters < goal.fighters) return none;
  if (goal.on === "player-map" && !m.playerMap) return none;
  switch (goal.of) {
    case "play": return { by: 1 };
    case "win": return { by: m.won ? 1 : 0 };
    case "ko": return { by: m.kos };
    case "stages": return seen.includes(m.stage) ? none : { by: 1, saw: m.stage };
  }
}

/** What a match, a finished bounty or a level-up gave the player, for the result screen. */
export interface Payout {
  xp: number;
  /** Drawings and map generations it added to what they hold. */
  draws: number;
  maps: number;
  /** What it paid that didn't fit: it waits on the board. */
  waiting: { draws: number; maps: number };
  /** Bounties it finished. */
  bounties: { id: string; text: string; reward: Reward }[];
  /** Levels it reached, each with what it paid. */
  levels: { level: number; reward: Reward }[];
}
