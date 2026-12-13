import { isGuest } from "../shared/account";
import { SPANS, type Actives, type Cohort, type MatchSpan, type PlayerStats, type Returned, type SpanId } from "../shared/stats";
import type { FactStore } from "./facts";
import { groupVisitors, type SessionWho } from "./visitors";

/** Whole days from a to b, both YYYY-MM-DD. */
const between = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const addDays = (d: string, n: number): string => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const mondayOf = (d: string): string => addDays(d, -((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7));

interface SessionRow { trace: string; t0: number; player_id: string | null; tab: string | null; ua: string; screens: string }
interface MatchRow { id: string; kind: "online" | "local"; origin: string | null; t0: number; t1: number; session: string | null }
interface SlotRow { match_id: string; name: string | null; session: string | null; cpu: number }

const read = (s: SessionRow): SessionWho => ({ trace: s.trace, t0: s.t0, playerId: s.player_id, tab: s.tab, ua: s.ua });

/**
 * Active players per day, who drew and played, whether new players come back, and the latest matches, from the facts.
 * A player is a visitor (visitors.ts) with a player id: page loads that never got a guest or an account don't count,
 * nor do bots and `staff`.
 */
export function playerStats(store: FactStore, now: number, timeZone: string, staff: Set<string>): PlayerStats {
  const db = store.db;
  const dayOf = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const today = dayOf.format(now);
  const sessions = db.prepare("SELECT trace, t0, player_id, tab, ua, screens FROM sessions ORDER BY t0").all() as unknown as SessionRow[];
  const accountOf = new Map((db.prepare("SELECT guest, player FROM adoptions").all() as { guest: string; player: string }[]).map((a) => [a.guest, a.player]));
  const requestPlayers = new Map((db.prepare("SELECT trace, player FROM trace_players").all() as { trace: string; player: string }[]).map((p) => [p.trace, p.player]));
  const { humans, adopters, visitorOf, who } = groupVisitors(sessions, read, { accountOf, playerOfTrace: requestPlayers }, staff);

  /** Per day, the players active on it, those who opened the draw pad, sent a drawing to the character generator, played locally, played online. */
  const active = new Map<string, Set<string>>(), opened = new Map<string, Set<string>>(), drew = new Map<string, Set<string>>(), bots = new Map<string, Set<string>>(), online = new Map<string, Set<string>>();
  const mark = (m: Map<string, Set<string>>, t: number, key: string): void => {
    const d = dayOf.format(t);
    m.set(d, (m.get(d) ?? new Set()).add(key));
  };
  const players = new Map<string, { first: string; later: number[]; signedIn: boolean; ids: number }>();
  /** The player behind each page session trace. */
  const playerOfTrace = new Map<string, string>();
  for (const { key, sessions: list } of humans) {
    if (!key.startsWith("p:")) continue;
    for (const s of list) {
      playerOfTrace.set(s.trace, key);
      mark(active, s.t0, key);
      if (s.screens.includes('"CreateScreen"')) mark(opened, s.t0, key);
    }
    const played = [...new Set(list.map((s) => dayOf.format(s.t0)))].sort();
    const ids = new Set(list.flatMap((s) => who(s).playerId ?? []));
    players.set(key, { first: played[0], later: played.slice(1).map((d) => between(played[0], d)), signedIn: !isGuest(key.slice(2)), ids: ids.size });
  }
  for (const f of db.prepare("SELECT owner, t0 FROM generations").all() as { owner: string; t0: number }[]) {
    const key = visitorOf(f.owner);
    if (players.has(key)) mark(drew, f.t0, key);
  }

  const matches = db.prepare("SELECT id, kind, origin, t0, t1, session FROM matches WHERE origin IS NULL OR origin != 'maptest' ORDER BY t0").all() as unknown as MatchRow[];
  const slotsOf = new Map<string, SlotRow[]>();
  for (const s of db.prepare("SELECT match_id, name, session, cpu FROM match_slots").all() as unknown as SlotRow[]) slotsOf.set(s.match_id, [...(slotsOf.get(s.match_id) ?? []), s]);
  // the start of yesterday in UTC is before the start of today anywhere
  const recentFrom = Date.parse(`${addDays(today, -1)}T00:00:00Z`);
  const recent: MatchSpan[] = [];
  const replays = new Set((db.prepare("SELECT trace FROM replays").all() as { trace: string }[]).map((r) => r.trace));
  for (const m of matches) {
    const slots = slotsOf.get(m.id) ?? [];
    const people = slots.filter((s) => !s.cpu);
    const keys = new Set((m.kind === "online" ? people.map((s) => s.session) : [m.session]).flatMap((t) => (t && playerOfTrace.has(t) ? [playerOfTrace.get(t)!] : [])));
    for (const key of keys) mark(m.kind === "online" ? online : bots, m.t0, key);
    // a match counts when anyone in it is a player here: staff testing alone don't
    if (keys.size && m.t1 >= recentFrom) {
      recent.push({ id: m.id, t0: m.t0, t1: m.t1, online: m.kind === "online", people: people.map((s) => s.name ?? "?"), bots: m.origin === "screens" ? null : slots.length - people.length, replay: replays.has(m.id) });
    }
  }

  const on = (m: Map<string, Set<string>>, ds: string[]): Set<string> => new Set(ds.flatMap((d) => [...(m.get(d) ?? [])]));
  const actives = (ds: string[]): Actives => {
    const keys = [...on(active, ds)];
    const guests = keys.filter((k) => !players.get(k)!.signedIn).length;
    return {
      active: keys.length, guests, accounts: keys.length - guests, wasGuest: keys.filter((k) => adopters.has(k)).length,
      startedDrawing: on(opened, ds).size, drew: on(drew, ds).size,
      matched: new Set([...on(bots, ds), ...on(online, ds)]).size, bots: on(bots, ds).size, online: on(online, ds).size,
    };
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

  return {
    at: now,
    timeZone,
    firstDay: sessions.length ? dayOf.format(sessions[0].t0) : today,
    today,
    days: month.map((day) => ({ day, ...actives([day]) })),
    week: actives(last(7)),
    month: actives(month),
    merged: [...players.entries()].filter(([key, p]) => p.ids > 1 && on(active, month).has(key)).length,
    cohorts,
    matches: recent,
    returning: { guests: returned(fresh.filter((p) => !p.signedIn), 1, -1), signedIn: returned(fresh.filter((p) => p.signedIn), 1, -1) },
    facts: { backfilledAt: store.meta("backfilledAt"), refused: store.errors.n, lastRefused: store.errors.last },
  };
}
