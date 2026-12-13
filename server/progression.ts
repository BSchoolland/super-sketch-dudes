import type { BountyDef, BountyTier, Reward } from "../shared/bounties";

/**
 * Drawings, bounties, XP and levels: every number a player earns by playing. Edit freely. A bounty's `id` keeps the progress of
 * players who hold it today, so give a changed bounty a new id. `npm test` checks all of it (test/bounties.test.ts).
 */
export const BOUNTY_RULES = {
  /** How many of each tier a player is dealt a day. */
  deal: { easy: 2, medium: 2, hard: 2 } satisfies Record<BountyTier, number>,
  /** The day's bounties together pay between these many drawings: the deal is redrawn until they do. */
  drawRange: [8, 12] as [number, number],
  /** The day starts at midnight here: bounties are dealt, the day's gift is given, and unclaimed drawings turn into XP. */
  timeZone: "America/Chicago",
};

/** The most drawings a player can hold. A reward past it waits to be claimed, or turns into XP. */
export const DRAWING_CAP = 15;
/** Drawings a player is given the first time they play each day. */
export const DAILY_GIFT = { player: 3, guest: 1 };
/** XP one unclaimed drawing turns into. */
export const XP_PER_DRAWING = 30;

/** XP every finished match pays, whatever the bounties. */
export const MATCH_XP = { played: 10, won: 15 };

/**
 * The levels, from level 2: the XP that reaches each (in all, not since the last) and what reaching it pays. Past the
 * last one, every `AFTER_LAST.xp` more is another level paying `AFTER_LAST.reward`.
 */
export const LEVELS: { xp: number; reward: Reward }[] = [
  { xp: 50, reward: { draws: 1 } },
  { xp: 120, reward: { draws: 1 } },
  { xp: 220, reward: { draws: 1 } },
  { xp: 350, reward: { draws: 2 } },
  { xp: 520, reward: { draws: 1 } },
  { xp: 730, reward: { draws: 1 } },
  { xp: 980, reward: { draws: 1 } },
  { xp: 1280, reward: { draws: 1 } },
  { xp: 1630, reward: { draws: 2 } },
  { xp: 2030, reward: { draws: 1 } },
  { xp: 2480, reward: { draws: 1 } },
  { xp: 2980, reward: { draws: 1 } },
  { xp: 3530, reward: { draws: 1 } },
  { xp: 4130, reward: { draws: 3 } },
];
export const AFTER_LAST = { xp: 650, reward: { draws: 1 } satisfies Reward };

export const BOUNTY_POOL: BountyDef[] = [
  // easy: a match or two
  { id: "play-2", tier: "easy", text: "Finish 2 battles", reward: { draws: 1, xp: 20 }, goal: { count: 2, of: "play" } },
  { id: "play-own-1", tier: "easy", text: "Battle with a character you drew", reward: { draws: 1, xp: 20 }, goal: { count: 1, of: "play", using: "own" } },
  { id: "win-1", tier: "easy", text: "Win a battle", reward: { draws: 1, xp: 20 }, goal: { count: 1, of: "win" } },
  { id: "ko-3", tier: "easy", text: "Knock out 3 fighters", reward: { draws: 1, xp: 20 }, goal: { count: 3, of: "ko" } },
  { id: "vs-community-1", tier: "easy", text: "Fight someone else's character", reward: { draws: 1, xp: 20 }, goal: { count: 1, of: "play", against: "community" } },
  { id: "play-community-1", tier: "easy", text: "Battle as a character someone else drew", reward: { xp: 40 }, goal: { count: 1, of: "play", using: "community" } },

  // medium: a sitting
  { id: "win-cpu-3", tier: "medium", text: "Beat the CPU 3 times", reward: { draws: 2, xp: 40 }, goal: { count: 3, of: "win", where: "cpu" } },
  { id: "win-own-2", tier: "medium", text: "Win 2 battles with a character you drew", reward: { draws: 2, xp: 40 }, goal: { count: 2, of: "win", using: "own" } },
  { id: "play-online-2", tier: "medium", text: "Battle 2 people online", reward: { draws: 2, xp: 50 }, goal: { count: 2, of: "play", where: "online" } },
  { id: "ko-10", tier: "medium", text: "Knock out 10 fighters", reward: { draws: 2, xp: 40 }, goal: { count: 10, of: "ko" } },
  { id: "win-vs-community-2", tier: "medium", text: "Beat 2 characters other players drew", reward: { draws: 2, xp: 40 }, goal: { count: 2, of: "win", against: "community" } },
  { id: "play-5", tier: "medium", text: "Finish 5 battles", reward: { draws: 1, xp: 60 }, goal: { count: 5, of: "play" } },

  // hard: playing a good while, or well
  { id: "win-online-3", tier: "hard", text: "Win 3 online battles", reward: { draws: 4, xp: 100 }, goal: { count: 3, of: "win", where: "online" } },
  { id: "win-own-5", tier: "hard", text: "Win 5 battles with a character you drew", reward: { draws: 3, xp: 80 }, goal: { count: 5, of: "win", using: "own" } },
  { id: "ko-25", tier: "hard", text: "Knock out 25 fighters", reward: { draws: 3, xp: 80 }, goal: { count: 25, of: "ko" } },
  { id: "win-8", tier: "hard", text: "Win 8 battles", reward: { draws: 3, xp: 80 }, goal: { count: 8, of: "win" } },
];
