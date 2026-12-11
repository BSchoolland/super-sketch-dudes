/**
 * The menu brawl's per-character totals, as the client posts them and server/brawl-stats.ts sums them.
 * Per-life averages are `survivedSec / lives` and `dealt / dealtLives`: each counts only the deaths that
 * came with that number, since older builds still open in someone's tab post less.
 */
export interface BrawlRow { kills: number; deaths: number; lives: number; survivedSec: number; dealt: number; dealtLives: number }
export type BrawlTally = Record<string, BrawlRow>;

export const emptyBrawlRow = (): BrawlRow => ({ kills: 0, deaths: 0, lives: 0, survivedSec: 0, dealt: 0, dealtLives: 0 });
