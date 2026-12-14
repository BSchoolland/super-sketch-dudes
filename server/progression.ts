import type { BountyDef, BountyTier, Reward } from "../shared/bounties";

/**
 * Drawings, map generations, bounties, XP and levels: every number a player earns by playing. Edit freely. A bounty's
 * `id` keeps the progress of players who hold it today, so give a changed bounty a new id. `npm test` checks all of it
 * (test/bounties.test.ts).
 */
export const BOUNTY_RULES = {
  /** How many of each tier a player is dealt a day. */
  deal: { easy: 2, medium: 2, hard: 2 } satisfies Record<BountyTier, number>,
  /** The day's bounties together pay between these many drawings, and these many map generations: the deal is redrawn until they do. */
  drawRange: [8, 12] as [number, number],
  mapRange: [2, 2] as [number, number],
  /** The day starts at midnight here: bounties are dealt, the day's gift is given, and unclaimed rewards turn into XP. */
  timeZone: "America/Chicago",
};

/** The most drawings a player can hold. A reward past it waits to be claimed, or turns into XP. */
export const DRAWING_CAP = 15;
/** The most map generations a player can hold, the same way. Only bounties pay them. */
export const MAP_CAP = 3;
/** Drawings a player is given the first time they play each day. */
export const DAILY_GIFT = { player: 3, guest: 1 };
/** XP one unclaimed drawing, and one unclaimed map generation, turns into. */
export const XP_PER_DRAWING = 30;
export const XP_PER_MAP = 60;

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

/** Each asks the player to try a different part of the game; VS BOTS, here and online all count. */
export const BOUNTY_POOL: BountyDef[] = [
  // easy: a battle or two (sizes: easy 1-2 battles, medium 3-6, hard 7-12, at about 3 KOs and a 60% win rate a battle)
  { id: "play-2", tier: "easy", text: "Play 2 battles", reward: { draws: 1, xp: 20 }, goal: { count: 2, of: "play" } },
  { id: "own-1", tier: "easy", text: "Battle with a character you drew", reward: { draws: 1, xp: 20 }, goal: { count: 1, of: "play", using: "own" } },
  { id: "community-1", tier: "easy", text: "Battle with someone else's character", reward: { draws: 1, xp: 20 }, goal: { count: 1, of: "play", featuring: "community" } },
  { id: "crowd-4", tier: "easy", text: "Battle with 4 different characters in it", reward: { draws: 1, xp: 20 }, goal: { count: 1, of: "play", fighters: 4 } },
  { id: "ko-4", tier: "easy", text: "Knock out 4 fighters", reward: { draws: 1, xp: 20 }, goal: { count: 4, of: "ko" } },
  { id: "save-1", tier: "easy", text: "Save someone else's character", reward: { draws: 1, xp: 20 }, goal: { count: 1, of: "save" } },

  // medium: a sitting
  { id: "ko-10", tier: "medium", text: "Knock out 10 fighters", reward: { draws: 2, xp: 40 }, goal: { count: 10, of: "ko" } },
  { id: "play-5", tier: "medium", text: "Play 5 battles", reward: { draws: 2, xp: 40 }, goal: { count: 5, of: "play" } },
  { id: "stages-3", tier: "medium", text: "Battle on 3 different stages", reward: { draws: 2, xp: 40 }, goal: { count: 3, of: "stages" } },
  { id: "as-community-3", tier: "medium", text: "Play 3 battles as characters someone else drew", reward: { draws: 1, xp: 40 }, goal: { count: 3, of: "play", using: "community" } },
  { id: "win-3", tier: "medium", text: "Win 3 battles", reward: { draws: 1, xp: 40 }, goal: { count: 3, of: "win" } },
  { id: "player-map-3", tier: "medium", text: "Play 3 battles on maps players drew", reward: { draws: 2, xp: 40 }, goal: { count: 3, of: "play", on: "player-map" }, needs: "map" },

  // hard: a good while, or every corner of the game; the only map generations there are
  { id: "ko-30", tier: "hard", text: "Knock out 30 fighters", reward: { draws: 3, xp: 80 }, goal: { count: 30, of: "ko" } },
  { id: "play-10-map", tier: "hard", text: "Play 10 battles", reward: { draws: 2, maps: 1, xp: 60 }, goal: { count: 10, of: "play" } },
  { id: "win-7-map", tier: "hard", text: "Win 7 battles", reward: { draws: 2, maps: 1, xp: 60 }, goal: { count: 7, of: "win" } },
  { id: "stages-7", tier: "hard", text: "Battle on 7 different stages", reward: { draws: 2, maps: 1, xp: 60 }, goal: { count: 7, of: "stages" } },
  { id: "own-win-6", tier: "hard", text: "Win 6 battles with characters you drew", reward: { draws: 2, maps: 1, xp: 60 }, goal: { count: 6, of: "win", using: "own" } },
];
