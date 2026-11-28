import { isGuest } from "../shared/account";
import { SPANS, type Actives, type Cohort, type PlayerStats, type Returned, type SpanId } from "../shared/stats";
import type { StoredEvent } from "./eventlog";
import { visitors } from "./visitors";

/** The event kinds playerStats reads: page sessions, sign-ins (their `adopted`) and forge jobs. */
export const STATS_KINDS: ReadonlySet<string> = new Set(["session", "request", "forge"]);

/** Whole days from a to b, both YYYY-MM-DD. */
const between = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const addDays = (d: string, n: number): string => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const mondayOf = (d: string): string => addDays(d, -((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7));

/**
 * Active players per day, drawing and forging, and whether new players come back. A player is a visitor (visitors.ts)
 * with a player id: page loads that never got a guest or an account don't count, nor do bots and `staff`.
 */
export function playerStats(events: StoredEvent[], now: number, timeZone: string, staff: Set<string>): PlayerStats {
  const dayOf = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const today = dayOf.format(now);
  const { humans, adopters, visitorOf } = visitors(events, 0, staff);

  /** Per day, the players active on it, those who opened the draw pad, and those who sent a forge job. */
  const active = new Map<string, Set<string>>(), drew = new Map<string, Set<string>>(), forged = new Map<string, Set<string>>();
  const mark = (m: Map<string, Set<string>>, t: number, key: string): void => {
    const d = dayOf.format(t);
    m.set(d, (m.get(d) ?? new Set()).add(key));
  };
  const players = new Map<string, { first: string; later: number[]; signedIn: boolean; ids: number }>();
  for (const { key, sessions } of humans) {
    if (!key.startsWith("p:")) continue;
    for (const s of sessions) {
      mark(active, s.t0, key);
      if (((s.business.screens as [string, number][] | undefined) ?? []).some(([name]) => name === "CreateScreen")) mark(drew, s.t0, key);
    }
    const played = [...new Set(sessions.map((s) => dayOf.format(s.t0)))].sort();
    const ids = new Set(sessions.flatMap((s) => (s.client!.player ? [s.client!.player.id] : [])));
    players.set(key, { first: played[0], later: played.slice(1).map((d) => between(played[0], d)), signedIn: !isGuest(key.slice(2)), ids: ids.size });
  }
  for (const e of events) {
    if (e.kind !== "forge") continue;
    const key = visitorOf((e.business.job as { owner: string }).owner);
    if (players.has(key)) mark(forged, e.t0, key);
  }

  const on = (m: Map<string, Set<string>>, ds: string[]): Set<string> => new Set(ds.flatMap((d) => [...(m.get(d) ?? [])]));
  const actives = (ds: string[]): Actives => {
    const keys = [...on(active, ds)];
    const guests = keys.filter((k) => !players.get(k)!.signedIn).length;
    return { active: keys.length, guests, accounts: keys.length - guests, wasGuest: keys.filter((k) => adopters.has(k)).length, drew: on(drew, ds).size, forged: on(forged, ds).size };
  };
  const last = (n: number): string[] => Array.from({ length: n }, (_, i) => addDays(today, i - n + 1));
  const month = last(30);

  const returned = (list: { first: string; later: number[] }[], from: number, to: number): Returned => {
    const over = list.filter((p) => to < 0 || between(p.first, today) > to);
    return { back: over.filter((p) => p.later.some((n) => n >= from && (to < 0 || n <= to))).length, of: over.length };
  };
  const byWeek = new Map<string, { first: string; later: number[]; signedIn: boolean }[]>();
  for (const p of players.values()) byWeek.set(mondayOf(p.first), [...(byWeek.get(mondayOf(p.first)) ?? []), p]);
  const cohorts: Cohort[] = [...byWeek].sort(([a], [b]) => a.localeCompare(b)).map(([week, list]) => ({
    week,
    players: list.length,
    signedIn: list.filter((p) => p.signedIn).length,
    returned: Object.fromEntries(SPANS.map((s) => [s.id, returned(list, s.from, s.to)])) as Record<SpanId, Returned>,
  }));
  const fresh = [...players.values()].filter((p) => p.first >= month[0] && p.first < today);

  const sessions = events.filter((e) => e.kind === "session");
  return {
    at: now,
    timeZone,
    firstDay: sessions.length ? dayOf.format(sessions.reduce((t, s) => Math.min(t, s.t0), Infinity)) : today,
    today,
    days: month.map((day) => ({ day, ...actives([day]) })),
    week: actives(last(7)),
    month: actives(month),
    merged: [...players.entries()].filter(([key, p]) => p.ids > 1 && on(active, month).has(key)).length,
    cohorts,
    returning: { guests: returned(fresh.filter((p) => !p.signedIn), 1, -1), signedIn: returned(fresh.filter((p) => p.signedIn), 1, -1) },
  };
}
