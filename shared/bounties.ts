/**
 * Drawings, bounties and levels. A player holds a pile of drawings (new characters they may send to the forge), up to
 * a cap. Each day they play, they're given a few, and dealt a few bounties (server/progression.ts holds every one that
 * can be dealt) that pay drawings, XP or both. Every finished match pays XP too, and each level reached pays its own
 * reward. Drawings that don't fit wait to be claimed, or turn into XP. Shared so the client can word them.
 */

export const TIERS = ["easy", "medium", "hard"] as const;
export type BountyTier = (typeof TIERS)[number];

/**
 * What a bounty asks for, counted over finished matches:
 *   count      how many
 *   of         "play": matches finished; "win": matches won; "ko": opponents knocked out
 *   where      "online": against another person over the internet; "cpu": against the computer; missing: either
 *   using      "own": a character you drew; "community": someone else's character you play; missing: anyone
 *   against    "community": at least one opponent is a character another player drew; missing: anyone
 */
export interface BountyGoal {
  count: number;
  of: "play" | "win" | "ko";
  where?: "online" | "cpu";
  using?: "own" | "community";
  against?: "community";
}

/** What a bounty or a level pays: new characters to draw, XP, or both. */
export interface Reward {
  draws?: number;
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

/** Drawings a reward paid that didn't fit under the cap: claimed once there's room, or turned into XP. */
export interface Waiting {
  id: string;
  /** What paid them: "Showed up today", a bounty's text, "Level 4". */
  from: string;
  draws: number;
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
  /** XP a waiting drawing turns into. */
  xpPerDrawing: number;
  /** When today's bounties end (waiting drawings turn into XP) and tomorrow's gift is due, epoch ms. */
  resetsAt: number;
}

/** What a client tells the server about a match it finished (POST /bounties/match). */
export interface MatchReport {
  /** The match's trace: a match counts once. */
  trace: string;
  /** "online": the relay's room (VS BOTS too); "local": this computer only. */
  kind: "online" | "local";
  /** The reporting player's slot. */
  slot: number;
  /** Per slot: the fighter id, whether a CPU played it, and its team (null outside team battles). */
  slots: { fighter: string; cpu: boolean; team: number | null; kos: number }[];
  /** The winning slot (the winning team's number in a team battle), or -1 for none (a draw, or quit before the end). */
  winner: number;
  teams: boolean;
  frames: number;
}

/** What one finished match was, for one player, in the terms a goal asks about. */
export interface MatchFacts {
  won: boolean;
  kos: number;
  /** Another person was in it over the internet. */
  online: boolean;
  /** At least one opponent was the computer. */
  cpu: boolean;
  /** Who drew the fighter they played: themselves, someone else, or the house (a starter). */
  using: "own" | "community" | "house";
  /** At least one opponent played a character another player drew. */
  againstCommunity: boolean;
}

/** How much one match moves a goal. */
export function progressOf(goal: BountyGoal, m: MatchFacts): number {
  if (goal.where === "online" && !m.online) return 0;
  if (goal.where === "cpu" && !m.cpu) return 0;
  if (goal.using && goal.using !== m.using) return 0;
  if (goal.against === "community" && !m.againstCommunity) return 0;
  return goal.of === "play" ? 1 : goal.of === "win" ? (m.won ? 1 : 0) : m.kos;
}

/** What a match, a finished bounty or a level-up gave the player, for the result screen. */
export interface Payout {
  xp: number;
  /** Drawings it added to the pile. */
  draws: number;
  /** Drawings it paid that didn't fit: they wait on the board. */
  waiting: number;
  /** Bounties it finished. */
  bounties: { id: string; text: string; reward: Reward }[];
  /** Levels it reached, each with what it paid. */
  levels: { level: number; reward: Reward }[];
}
