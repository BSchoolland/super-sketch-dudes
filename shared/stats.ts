/** Who's playing, for staff (server/stats.ts, the STATS screen and npm run stats). Days are calendar days in `timeZone`. */

/** Players on a day or over a span. A guest who signed in is the account, on every day. */
export interface Actives {
  active: number;
  /** Never signed in. */
  guests: number;
  /** Signed in (Discord, Google, email). */
  accounts: number;
  /** Accounts that played as a guest first. */
  wasGuest: number;
  /** Opened the draw pad. */
  startedDrawing: number;
  /** Finished a drawing: sent it to the character generator. */
  drew: number;
  /** Played a match: against the CPU, online, or both. */
  matched: number;
  /** Played a local match: against the CPU, or a friend at the same keyboard (practice and map tests don't count). */
  bots: number;
  /** Played an online match with other people. */
  online: number;
}

/**
 * A match: epoch ms, online or local, the names of the people in it, and the CPU players beside them (null: a local
 * match from an older build, known only by when it was).
 */
export interface MatchSpan { id: string; t0: number; t1: number; online: boolean; people: string[]; bots: number | null; replay: boolean }

/** Came back within days [from, to] of their first (to -1: ever): `back` of the `of` players whose span is over. */
export interface Returned { back: number; of: number }
export const SPANS = [
  { id: "d1", name: "next day", from: 1, to: 1 },
  { id: "w1", name: "within a week", from: 1, to: 7 },
  { id: "w2", name: "second week", from: 8, to: 14 },
  { id: "ever", name: "ever", from: 1, to: -1 },
] as const;
export type SpanId = (typeof SPANS)[number]["id"];

/** The players first seen in a week (Monday start). */
export interface Cohort { week: string; players: number; signedIn: number; returned: Record<SpanId, Returned> }

export interface PlayerStats {
  /** Epoch ms the numbers were made. */
  at: number;
  timeZone: string;
  /** The first day with any page session recorded. */
  firstDay: string;
  today: string;
  /** The last 30 days, oldest first, today (so far) last. */
  days: ({ day: string } & Actives)[];
  week: Actives;
  month: Actives;
  /** Players in the last 30 days who played as a guest, then signed in: each counted once, as the account. */
  merged: number;
  /** Oldest first. The first week's holds everyone already playing when recording began. */
  cohorts: Cohort[];
  /** Matches with any player in them (not only staff), since the start of yesterday (UTC), oldest first. */
  matches: MatchSpan[];
  /** The facts store's health: when it was last rebuilt from the logs, and records the live projection refused. */
  facts: { backfilledAt: string | null; refused: number; lastRefused: string };
  /** New players first seen in the last 30 days, before today: how many came back on a later day, by whether they ever signed in. */
  returning: { guests: Returned; signedIn: Returned };
}
