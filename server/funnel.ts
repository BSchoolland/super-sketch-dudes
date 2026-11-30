import { sourceLabel } from "../shared/source";
import { SHARE_REF, type ShareEvent } from "../shared/share";
import { isGuest } from "../shared/account";
import type { StoredEvent } from "./eventlog";
import { sourceOf, visitors } from "./visitors";

/** How far visitors (see visitors.ts) got, per source, from the wide event store. */
export const STEPS = ["arrived", "guest", "drew", "forged", "forgeDone", "played", "bots", "online", "touch", "signedIn", "cameBack"] as const;
export type Step = (typeof STEPS)[number];
export type Counts = Record<Step, number>;
export interface FunnelRow { source: string; counts: Counts }
export interface Funnel {
  rows: FunnelRow[];
  total: Counts;
  sessions: number;
  excluded: { sessions: number; visitors: number; why: Record<string, number> };
  /** Sessions whose only snapshot is the opening one: no screen ever reached the server. */
  screenless: number;
  /** Players who sent a forge job in the window without a page session in it. */
  orphanForges: number;
}

export const UNRECORDED = "(unrecorded)";
/** Local matches entered from these are practice against the dummy or a map test, not a match. */
const NOT_A_MATCH_FROM = new Set(["LibraryScreen", "MapEditorScreen"]);

export const screensOf = (s: StoredEvent): string[] => ((s.business.screens as [string, number][] | undefined) ?? []).map(([name]) => name);

/** Whether screen `i` is a local match that wasn't practice: by what came before it, past the loading screen and rematches. */
export function isLocalMatch(screens: string[], i: number): boolean {
  if (screens[i] !== "VersusScreen") return false;
  let j = i - 1;
  while (j >= 0 && (screens[j] === "LoadingScreen" || screens[j] === "VersusScreen")) j--;
  return j >= 0 && !NOT_A_MATCH_FROM.has(screens[j]);
}

/** A local match that wasn't practice anywhere in the session. */
export const playedLocal = (screens: string[]): boolean => screens.some((_, i) => isLocalMatch(screens, i));

/** The page sessions that were in a relay match (either side's record), since `since`. */
export function onlineSessions(events: StoredEvent[], since: number): Set<string> {
  const online = new Set<string>();
  for (const e of events) {
    if (e.kind !== "match" || e.t0 < since) continue;
    if (e.source === "client" && e.parent) online.add(e.parent);
    if (e.source === "server") for (const m of e.business.members as { session?: string }[]) if (m.session) online.add(m.session);
  }
  return online;
}

/** `staff`: player ids of the people who run the game, left out of the count. */
export function funnel(events: StoredEvent[], since: number, timeZone: string, staff: Set<string>): Funnel {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const sessions = events.filter((e) => e.kind === "session" && e.t0 >= since);
  const { humans, all, excluded, visitorOf, adopters } = visitors(events, since, staff);

  const forged = new Set<string>(), forgeDone = new Set<string>(), online = onlineSessions(events, 0);
  for (const e of events) {
    if (e.kind === "forge" && e.t0 >= since) {
      const owner = visitorOf((e.business.job as { owner: string }).owner);
      forged.add(owner);
      if (e.final && (e.business.result as { bundleUrl?: string } | undefined)?.bundleUrl) forgeDone.add(owner);
    }
  }

  const zero = (): Counts => Object.fromEntries(STEPS.map((k) => [k, 0])) as Counts;
  const bySource = new Map<string, Counts>();
  const total = zero();
  for (const { key, sessions: list } of humans) {
    const firstSource = sourceOf(list[0]);
    const days = new Set(list.map((s) => day.format(s.t0)));
    const firstDay = day.format(list[0].t0);
    const traces = list.map((s) => s.trace);
    const screens = list.map(screensOf);
    const bots = screens.some(playedLocal), net = traces.some((t) => online.has(t));
    const players = list.flatMap((s) => (s.client!.player ? [s.client!.player.id] : []));
    const reached: Record<Step, boolean> = {
      arrived: true,
      guest: players.some(isGuest) || adopters.has(key),
      drew: screens.some((l) => l.includes("CreateScreen")),
      forged: forged.has(key),
      forgeDone: forgeDone.has(key),
      played: bots || net,
      bots,
      online: net,
      touch: list.some((s) => ((s.business.touch as { matches: number } | undefined)?.matches ?? 0) > 0),
      signedIn: players.some((id) => !isGuest(id)),
      cameBack: days.size > 1 || list.some((s) => { const first = sourceOf(s)?.first; return !!first && day.format(first.at) < firstDay; }),
    };
    const label = firstSource ? sourceLabel(firstSource.first) : UNRECORDED;
    const counts = bySource.get(label) ?? zero();
    bySource.set(label, counts);
    for (const k of STEPS) if (reached[k]) { counts[k]++; total[k]++; }
  }

  const screenless = sessions.filter((s) => s.seq === 1 && !s.business.screens).length;
  const rows = [...bySource].map(([source, counts]) => ({ source, counts })).sort((a, b) => b.counts.arrived - a.counts.arrived || a.source.localeCompare(b.source));
  const orphanForges = [...forged].filter((owner) => !all.has(owner)).length;
  return { rows, total, sessions: new Set(sessions.map((s) => s.trace)).size, excluded, screenless, orphanForges };
}

export interface ShareRow { fighter: string; shares: number; sharers: number; newcomers: number }

/** The fighter a share link landed on, from the arrival's path (`…/c/<id>`). */
export function sharedFighterOf(landing: string): string | null {
  const m = /\/c\/([^/]+)$/.exec(landing);
  return m ? decodeURIComponent(m[1]) : null;
}

/**
 * Per character: SHARE presses and the visitors who pressed them, and newcomers: visitors whose browser first ever
 * arrived through a share link to it. Visitors as in the funnel (bots and staff left out).
 */
export function shareFunnel(events: StoredEvent[], since: number, staff: Set<string>): ShareRow[] {
  const { humans } = visitors(events, since, staff);
  const rows = new Map<string, { shares: number; sharers: Set<string>; newcomers: number }>();
  const row = (fighter: string) => {
    let r = rows.get(fighter);
    if (!r) rows.set(fighter, (r = { shares: 0, sharers: new Set(), newcomers: 0 }));
    return r;
  };
  for (const { key, sessions } of humans) {
    for (const s of sessions) for (const sh of (s.business.shares as ShareEvent[] | undefined) ?? []) {
      const r = row(sh.fighter);
      r.shares++;
      r.sharers.add(key);
    }
    const first = sourceOf(sessions[0])?.first;
    const fighter = first?.ref === SHARE_REF ? sharedFighterOf(first.landing) : null;
    if (fighter) row(fighter).newcomers++;
  }
  return [...rows].map(([fighter, r]) => ({ fighter, shares: r.shares, sharers: r.sharers.size, newcomers: r.newcomers }))
    .sort((a, b) => b.newcomers - a.newcomers || b.shares - a.shares || a.fighter.localeCompare(b.fighter));
}
