import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync as Database, StatementSync } from "node:sqlite";
import type { MatchResult, WideEventRecord } from "../shared/wide";
import type { Replay } from "../shared/replay";
import type { VisitSource } from "../shared/source";
import { isLocalMatch } from "./funnel";

/**
 * The facts: who came, what they made, and every match, kept for good in `<data>/facts.db` (SQLite). The wide event
 * store is a debugging firehose that rotates; this is what the game's history is read from. It is a projection of the
 * events: `ingest` takes every record the store writes, and replaying old logs through it (scripts/facts-backfill.ts)
 * rebuilds the same rows, so a record seen twice changes nothing.
 */
export const FACTS_FILE = "facts.db";
// vitest 2's module runner doesn't know node:sqlite is built in (a static import fails to resolve there)
const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");

const SCHEMA = `
-- one page session event: a bundle swap carries a session on in a second event under the same trace
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, trace TEXT NOT NULL, seq INTEGER NOT NULL, t0 INTEGER NOT NULL, t1 INTEGER NOT NULL,
  player_id TEXT, player_name TEXT, tab TEXT, ua TEXT NOT NULL, build TEXT,
  first_ref TEXT, first_referrer TEXT, first_landing TEXT, first_at INTEGER,
  screens TEXT NOT NULL, touch_matches INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_t0 ON sessions(t0);
CREATE INDEX IF NOT EXISTS sessions_trace ON sessions(trace);
CREATE TABLE IF NOT EXISTS adoptions (guest TEXT PRIMARY KEY, player TEXT NOT NULL, at INTEGER NOT NULL);
-- the player of the first API request on a page session's trace that had one (visitors.ts)
CREATE TABLE IF NOT EXISTS trace_players (trace TEXT PRIMARY KEY, player TEXT NOT NULL, at INTEGER NOT NULL);
-- one character job: a drawing sent to the character generator
CREATE TABLE IF NOT EXISTS generations (
  id TEXT PRIMARY KEY, t0 INTEGER NOT NULL, t1 INTEGER NOT NULL, owner TEXT NOT NULL, fighter TEXT, origin TEXT, done INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS generations_t0 ON generations(t0);
-- kind: online (the relay's record) or local (a client's). origin, for local: play, maptest, or screens (worked out from an old session's screens: nothing but when)
CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, origin TEXT, t0 INTEGER NOT NULL, t1 INTEGER NOT NULL,
  stage TEXT, seed INTEGER, rules TEXT, room TEXT, session TEXT, exit TEXT, winner INTEGER, frames INTEGER, final INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS matches_t0 ON matches(t0);
CREATE INDEX IF NOT EXISTS matches_session ON matches(session);
-- a person (name; session when online) or a CPU (cpu > 0); stocks..dealt once the match ended
CREATE TABLE IF NOT EXISTS match_slots (
  match_id TEXT NOT NULL, slot INTEGER NOT NULL, name TEXT, session TEXT, cpu INTEGER NOT NULL, fighter TEXT, team INTEGER,
  stocks INTEGER, kos INTEGER, falls INTEGER, dealt INTEGER,
  PRIMARY KEY (match_id, slot)
);
CREATE INDEX IF NOT EXISTS match_slots_session ON match_slots(session);
-- the replay kept of a match (replays/<trace>.json.gz): the longest one its players sent
CREATE TABLE IF NOT EXISTS replays (trace TEXT PRIMARY KEY, frames INTEGER NOT NULL, bytes INTEGER NOT NULL, build TEXT NOT NULL, hash INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

const GENERATION_UPSERT = "ON CONFLICT(id) DO UPDATE SET t1 = MAX(t1, excluded.t1), fighter = COALESCE(excluded.fighter, fighter), done = MAX(done, excluded.done)";

/** The generations table was `forges` before the character generator was named for what it is. */
function renameForges(db: Database): void {
  const has = (t: string): boolean => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  if (!has("forges")) return;
  db.exec("BEGIN");
  // both: a rolled-back build wrote some under the old name again
  if (has("generations")) db.exec(`INSERT INTO generations SELECT * FROM forges WHERE true ${GENERATION_UPSERT}; DROP TABLE forges;`);
  else db.exec("ALTER TABLE forges RENAME TO generations; DROP INDEX IF EXISTS forges_t0;");
  db.exec("COMMIT");
  console.log("facts: the forges table is now generations");
}

type Business = Record<string, unknown>;
interface ConfigPlayer { fighter: string; cpu?: number; team?: number }
interface MatchConfigish { stage?: string; seed?: number; rules?: unknown; players?: ConfigPlayer[] }

export class FactStore {
  readonly db: Database;
  private readonly put: Record<string, StatementSync>;
  /** Records ingest refused, since this store was opened: a projection bug, said out loud on the STATS screen. */
  readonly errors: { n: number; last: string } = { n: 0, last: "" };

  constructor(file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 10000;");
    renameForges(this.db);
    this.db.exec(SCHEMA);
    this.put = {
      // a snapshot only replaces an older one of the same session
      session: this.db.prepare(`INSERT INTO sessions VALUES (:id, :trace, :seq, :t0, :t1, :player_id, :player_name, :tab, :ua, :build, :first_ref, :first_referrer, :first_landing, :first_at, :screens, :touch_matches)
        ON CONFLICT(id) DO UPDATE SET seq = excluded.seq, t0 = MIN(t0, excluded.t0), t1 = MAX(t1, excluded.t1), player_id = COALESCE(excluded.player_id, player_id), player_name = COALESCE(excluded.player_name, player_name),
          tab = COALESCE(excluded.tab, tab), ua = excluded.ua, build = excluded.build, first_ref = COALESCE(excluded.first_ref, first_ref), first_referrer = COALESCE(excluded.first_referrer, first_referrer),
          first_landing = COALESCE(excluded.first_landing, first_landing), first_at = COALESCE(excluded.first_at, first_at), screens = excluded.screens, touch_matches = excluded.touch_matches
        WHERE excluded.seq >= sessions.seq OR excluded.t1 > sessions.t1`),
      adoption: this.db.prepare("INSERT INTO adoptions VALUES (?, ?, ?) ON CONFLICT(guest) DO UPDATE SET player = excluded.player, at = excluded.at"),
      tracePlayer: this.db.prepare("INSERT INTO trace_players VALUES (?, ?, ?) ON CONFLICT(trace) DO UPDATE SET player = excluded.player, at = excluded.at WHERE excluded.at < trace_players.at"),
      generation: this.db.prepare(`INSERT INTO generations VALUES (:id, :t0, :t1, :owner, :fighter, :origin, :done) ${GENERATION_UPSERT}`),
      match: this.db.prepare(`INSERT INTO matches VALUES (:id, :kind, :origin, :t0, :t1, :stage, :seed, :rules, :room, :session, :exit, :winner, :frames, :final)
        ON CONFLICT(id) DO UPDATE SET t0 = MIN(t0, excluded.t0), t1 = MAX(t1, excluded.t1), stage = COALESCE(excluded.stage, stage), seed = COALESCE(excluded.seed, seed),
          rules = COALESCE(excluded.rules, rules), room = COALESCE(excluded.room, room), session = COALESCE(excluded.session, session), exit = COALESCE(excluded.exit, exit),
          winner = COALESCE(excluded.winner, winner), frames = COALESCE(excluded.frames, frames), final = MAX(final, excluded.final)`),
      slot: this.db.prepare(`INSERT INTO match_slots VALUES (:match_id, :slot, :name, :session, :cpu, :fighter, :team, :stocks, :kos, :falls, :dealt)
        ON CONFLICT(match_id, slot) DO UPDATE SET name = COALESCE(excluded.name, name), session = COALESCE(excluded.session, session), cpu = excluded.cpu, fighter = COALESCE(excluded.fighter, fighter),
          team = COALESCE(excluded.team, team), stocks = COALESCE(excluded.stocks, stocks), kos = COALESCE(excluded.kos, kos), falls = COALESCE(excluded.falls, falls), dealt = COALESCE(excluded.dealt, dealt)`),
      // an online match's outcome comes from its players: only the stats, never who held the slot
      outcome: this.db.prepare("UPDATE match_slots SET stocks = :stocks, kos = :kos, falls = :falls, dealt = :dealt WHERE match_id = :match_id AND slot = :slot"),
      meta: this.db.prepare("INSERT INTO meta VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"),
    };
  }

  /** One record as the event store writes it. Throws on a record it can't make sense of; the caller decides how loud. */
  ingest(r: WideEventRecord): void {
    const b = r.business as Business;
    if (r.kind === "session" && r.source === "client") this.session(r, b);
    else if (r.kind === "request") {
      const a = b.adopted as { guest: string; player: string } | undefined;
      if (a) this.put.adoption.run(a.guest, a.player, r.t0);
      const player = b.player as { id: string } | undefined;
      if (player) this.put.tracePlayer.run(r.trace, player.id, r.t0);
    } else if (r.kind === "generation" && r.source === "server") {
      // an open event's first snapshot is written before its details are set
      if (!b.job) return;
      const job = b.job as { owner: string; fighterId?: string; origin?: string };
      const done = r.final && !!(b.result as { bundleUrl?: string } | undefined)?.bundleUrl;
      this.put.generation.run({ id: r.id, t0: r.t0, t1: r.t1, owner: job.owner, fighter: job.fighterId ?? null, origin: job.origin ?? null, done: done ? 1 : 0 });
    } else if (r.kind === "match" && r.source === "server") this.relayMatch(r, b);
    else if (r.kind === "match" && r.source === "client") this.onlineReport(r, b);
    else if (r.kind === "localmatch") this.localMatch(r, b);
  }

  private session(r: WideEventRecord, b: Business): void {
    const source = b.source as VisitSource | undefined, c = r.client!;
    const screens = (b.screens as [string, number][] | undefined) ?? [];
    this.put.session.run({
      id: r.id, trace: r.trace, seq: r.seq, t0: r.t0, t1: r.t1, player_id: c.player?.id ?? null, player_name: c.player?.name ?? null,
      tab: source?.visit.session ?? null, ua: c.ua, build: c.build,
      first_ref: source?.first.ref ?? null, first_referrer: source?.first.referrer ?? null, first_landing: source?.first.landing ?? null, first_at: source?.first.at ?? null,
      screens: JSON.stringify(screens), touch_matches: (b.touch as { matches: number } | undefined)?.matches ?? 0,
    });
  }

  private relayMatch(r: WideEventRecord, b: Business): void {
    if (!b.match) return;
    const m = b.match as { room: string; seed: number; config: MatchConfigish };
    const members = b.members as { name: string; slot: number; session?: string; fighter?: string }[];
    this.put.match.run({ id: r.trace, kind: "online", origin: null, t0: r.t0, t1: r.t1, stage: m.config.stage ?? null, seed: m.seed, rules: JSON.stringify(m.config.rules ?? null), room: m.room, session: null, exit: (b.exit as string | undefined) ?? null, winner: null, frames: null, final: r.final ? 1 : 0 });
    const players = m.config.players ?? [];
    players.forEach((p, slot) => {
      const member = members.find((x) => x.slot === slot);
      this.put.slot.run({ match_id: r.trace, slot, name: member?.name ?? null, session: member?.session ?? null, cpu: member ? 0 : (p.cpu ?? 0), fighter: p.fighter, team: p.team ?? null, stocks: null, kos: null, falls: null, dealt: null });
    });
  }

  /** A player's view of an online match: their own slot's page session, and how it ended, when it did. */
  private onlineReport(r: WideEventRecord, b: Business): void {
    const result = b.result as Partial<MatchResult> | undefined;
    const members = (b.members as { name: string; slot: number; fighter: string | null; local: boolean }[] | undefined) ?? [];
    this.put.match.run({ id: r.trace, kind: "online", origin: null, t0: r.t0, t1: r.t1, stage: null, seed: null, rules: null, room: null, session: null, exit: null, winner: result?.winner ?? null, frames: result?.frames ?? null, final: 0 });
    for (const m of members) this.put.slot.run({ match_id: r.trace, slot: m.slot, name: m.name, session: m.local ? r.parent : null, cpu: 0, fighter: m.fighter, team: null, stocks: null, kos: null, falls: null, dealt: null });
    result?.slots?.forEach((s, slot) => this.put.outcome.run({ match_id: r.trace, slot, ...s }));
  }

  private localMatch(r: WideEventRecord, b: Business): void {
    const m = b.match as { seed: number; stage: string; rules: unknown; origin: string };
    const slots = b.slots as { slot: number; fighter: string; cpu: number; team: number | null; name: string | null }[];
    const result = b.result as MatchResult | undefined;
    this.put.match.run({ id: r.trace, kind: "local", origin: m.origin, t0: r.t0, t1: r.t1, stage: m.stage, seed: m.seed, rules: JSON.stringify(m.rules), room: null, session: r.parent, exit: (b.exit as string | undefined) ?? null, winner: result?.winner ?? null, frames: result?.frames ?? null, final: r.final ? 1 : 0 });
    for (const s of slots) {
      const out = result?.slots[s.slot];
      this.put.slot.run({ match_id: r.trace, slot: s.slot, name: s.name, session: s.cpu ? null : r.parent, cpu: s.cpu, fighter: s.fighter, team: s.team, stocks: out?.stocks ?? null, kos: out?.kos ?? null, falls: out?.falls ?? null, dealt: out?.dealt ?? null });
    }
  }

  /**
   * Local matches from builds before clients recorded them, worked out from their sessions' screens (a fight screen
   * that wasn't practice, to the next screen): when and who, nothing else. Sessions with a recorded one are left be.
   */
  deriveLocalMatches(): number {
    const rows = this.db.prepare(`SELECT id, trace, t0, t1, player_name, screens FROM sessions s WHERE screens LIKE '%"VersusScreen"%'
      AND NOT EXISTS (SELECT 1 FROM matches m WHERE m.kind = 'local' AND m.origin != 'screens' AND m.session = s.trace)`).all() as { id: string; trace: string; t0: number; t1: number; player_name: string | null; screens: string }[];
    let n = 0;
    this.db.exec("BEGIN");
    for (const s of rows) {
      const screens = JSON.parse(s.screens) as [string, number][];
      const names = screens.map(([name]) => name);
      screens.forEach(([, at], i) => {
        if (!isLocalMatch(names, i)) return;
        const id = `screens-${s.id}-${i}`, t0 = s.t0 + at * 1000, t1 = i + 1 < screens.length ? s.t0 + screens[i + 1][1] * 1000 : s.t1;
        this.put.match.run({ id, kind: "local", origin: "screens", t0, t1, stage: null, seed: null, rules: null, room: null, session: s.trace, exit: null, winner: null, frames: null, final: 1 });
        this.put.slot.run({ match_id: id, slot: 0, name: s.player_name, session: s.trace, cpu: 0, fighter: null, team: null, stocks: null, kos: null, falls: null, dealt: null });
        n++;
      });
    }
    this.db.exec("COMMIT");
    return n;
  }

  hasMatch(id: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM matches WHERE id = ?").get(id);
  }
  /** What every kept replay takes, gzipped. */
  replayBytes(): number {
    return (this.db.prepare("SELECT COALESCE(SUM(bytes), 0) n FROM replays").get() as { n: number }).n;
  }

  /** The replay kept of a match, if any. */
  replay(trace: string): { frames: number; bytes: number } | null {
    return (this.db.prepare("SELECT frames, bytes FROM replays WHERE trace = ?").get(trace) as { frames: number; bytes: number } | undefined) ?? null;
  }
  keepReplay(r: Replay, bytes: number): void {
    this.db.prepare("INSERT INTO replays VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(trace) DO UPDATE SET frames = excluded.frames, bytes = excluded.bytes, build = excluded.build, hash = excluded.hash, at = excluded.at")
      .run(r.trace, r.frames, bytes, r.build, r.hash, Date.now());
  }

  setMeta(key: string, value: string): void { this.put.meta.run(key, value); }
  meta(key: string): string | null {
    return (this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
  }
}

let store: FactStore | null = null;
/** The server's store, opened by initFacts. */
export function facts(): FactStore {
  if (!store) throw new Error("initFacts was never called");
  return store;
}
export function initFacts(dataDir: string): FactStore {
  store = new FactStore(path.join(dataDir, FACTS_FILE));
  return store;
}

/** Ingests records as the server writes them: a record it can't take is logged and counted, never lost from the event store. */
export function ingestLive(records: WideEventRecord[]): void {
  if (!store) throw new Error("initFacts was never called");
  for (const r of records) {
    try {
      store.ingest(r);
    } catch (error) {
      store.errors.n++;
      store.errors.last = `${r.kind} ${r.trace}: ${(error as Error).message}`;
      console.error(`facts: couldn't ingest ${r.kind} ${r.trace}`, error);
    }
  }
}
