import type { VisitSource } from "../shared/source";
import type { StoredEvent } from "./eventlog";

/**
 * Page sessions grouped by who was behind them. A visitor is a player (a guest or an account; a guest who signed in is
 * the account they signed in to, joined by the sign-in request's `adopted`), else a page session with no player; those
 * in a tab that later has one join that player (the tab's recorded source links them). A page session that never says
 * its player (one that only sent its opening snapshot, say) is the player of the first API request on its trace, when
 * one was made: the server knows the caller even when the page hadn't told its telemetry yet. A trace can carry two
 * players (signing out and in as someone else in one page); the first one's request decides.
 */
export interface Visitor<S = StoredEvent> {
  /** `p:<player id>` for a player, `t:<tab session>` or `s:<trace>` for a session that never had one. */
  key: string;
  /** Oldest first. A bundle swap carries a page session on in a new event under the same trace: both are here. */
  sessions: S[];
}
export interface Visitors<S = StoredEvent> {
  humans: Visitor<S>[];
  /** Every visitor key, the excluded ones too. */
  all: Set<string>;
  excluded: { sessions: number; visitors: number; why: Record<string, number> };
  /** The visitor key a player id counts under. */
  visitorOf: (playerId: string) => string;
  /** Visitors who were a guest before signing in. */
  adopters: Set<string>;
  /** Who was behind a session, its player taken from the requests when the page didn't say. */
  who: (s: S) => SessionWho;
}

/** What says who was behind a page session, from a wide event or a stored fact. */
export interface SessionWho { trace: string; t0: number; playerId: string | null; tab: string | null; ua: string }

export const sourceOf = (s: StoredEvent): VisitSource | undefined => s.business.source as VisitSource | undefined;

function nonHuman(s: SessionWho, visitor: string, staff: Set<string>): string | null {
  if (/HeadlessChrome/.test(s.ua)) return "headless browser";
  if (/bot|crawl|spider|slurp|meta-external|meta-webindexer|facebookexternalhit/i.test(s.ua)) return "bot user agent";
  // every browser and webview sends Mozilla/5.0 first; scripts with their own name (RootEvidence/1.0) or a botched one don't
  if (!s.ua.startsWith("Mozilla/5.0 ")) return "not a browser user agent";
  if (s.playerId?.startsWith("bot-")) return "bench bot account";
  if (visitor.startsWith("p:") && staff.has(visitor.slice(2))) return "staff account";
  return null;
}

/** What the server's API requests say about who was behind page sessions. */
export interface RequestWho {
  /** The guest each sign-in adopted, to the account it went to. */
  accountOf: ReadonlyMap<string, string>;
  /** The player of the first request on each trace that had one. */
  playerOfTrace: ReadonlyMap<string, string>;
}

export function requestWho(events: StoredEvent[]): RequestWho {
  const accountOf = new Map<string, string>();
  const first = new Map<string, { id: string; t0: number }>();
  for (const e of events) {
    if (e.kind !== "request") continue;
    const adopted = e.business.adopted as { guest: string; player: string } | undefined;
    if (adopted) accountOf.set(adopted.guest, adopted.player);
    const player = e.business.player as { id: string } | undefined;
    const had = first.get(e.trace);
    if (player && (!had || e.t0 < had.t0)) first.set(e.trace, { id: player.id, t0: e.t0 });
  }
  return { accountOf, playerOfTrace: new Map([...first].map(([trace, p]) => [trace, p.id])) };
}

/** Page sessions of any shape grouped into visitors: `read` reads one as the page told it. */
export function groupVisitors<S>(sessions: S[], read: (s: S) => SessionWho, { accountOf, playerOfTrace }: RequestWho, staff: Set<string>): Visitors<S> {
  const visitorOf = (id: string): string => `p:${accountOf.get(id) ?? id}`;
  const whoOf = new Map(sessions.map((s) => {
    const w = read(s);
    return [s, w.playerId ? w : { ...w, playerId: playerOfTrace.get(w.trace) ?? null }];
  }));
  const who = (s: S): SessionWho => {
    const w = whoOf.get(s);
    if (!w) throw new Error("who: a session that wasn't grouped");
    return w;
  };
  const adopters = new Set([...accountOf.values()].map((id) => `p:${id}`));

  // the first player to sign in in a tab owns its signed-out sessions
  const tabPlayer = new Map<string, { id: string; t0: number }>();
  for (const s of sessions) {
    const { tab, playerId, t0 } = who(s);
    if (!tab || !playerId) continue;
    const had = tabPlayer.get(tab);
    if (!had || t0 < had.t0) tabPlayer.set(tab, { id: playerId, t0 });
  }
  const grouped = new Map<string, S[]>();
  for (const s of sessions) {
    const { tab, playerId, trace } = who(s);
    const key = playerId ? visitorOf(playerId) : tab ? (tabPlayer.has(tab) ? visitorOf(tabPlayer.get(tab)!.id) : `t:${tab}`) : `s:${trace}`;
    grouped.set(key, [...(grouped.get(key) ?? []), s]);
  }

  const humans: Visitor<S>[] = [];
  const excluded = { sessions: 0, visitors: 0, why: {} as Record<string, number> };
  for (const [key, list] of grouped) {
    const reasons = list.map((s) => nonHuman(who(s), key, staff));
    if (reasons.some(Boolean)) {
      excluded.visitors++;
      excluded.sessions += new Set(list.map((s) => who(s).trace)).size;
      for (const why of reasons) if (why) excluded.why[why] = (excluded.why[why] ?? 0) + 1;
      continue;
    }
    humans.push({ key, sessions: list.sort((a, b) => who(a).t0 - who(b).t0) });
  }
  return { humans, all: new Set(grouped.keys()), excluded, visitorOf, adopters, who };
}

export const whoOfEvent = (s: StoredEvent): SessionWho => ({ trace: s.trace, t0: s.t0, playerId: s.client!.player?.id ?? null, tab: sourceOf(s)?.visit.session ?? null, ua: s.client!.ua });

/** `staff`: player ids of the people who run the game, left out with the bots. */
export function visitors(events: StoredEvent[], since: number, staff: Set<string>): Visitors {
  const sessions = events.filter((e) => e.kind === "session" && e.t0 >= since);
  return groupVisitors(sessions, whoOfEvent, requestWho(events), staff);
}
