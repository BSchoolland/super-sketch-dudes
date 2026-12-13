import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FactStore } from "../server/facts";
import { playerStats } from "../server/stats";
import type { EventKind, WideEventRecord } from "../shared/wide";

const T0 = Date.UTC(2026, 10, 20, 18);
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/156.0.0.0 Safari/537.36";
let n = 0;

function record(kind: EventKind, source: "client" | "server", trace: string, parent: string | null, t0: number, business: Record<string, unknown>, extra: Partial<WideEventRecord> = {}): WideEventRecord {
  return { id: `e${++n}`, kind, source, trace, parent, level: "info", headline: null, t0, t1: t0 + 60_000, seq: 3, final: true, issues: [], business, ...extra };
}
const client = (session: string, player: { id: string; name: string } | null, ua = UA) => ({ client: { session, build: "dev", bundle: "", ua, w: 1280, h: 720, dpr: 1, player } });
const session = (trace: string, t0: number, player: { id: string; name: string } | null, screens: string[] = [], extra: Partial<WideEventRecord> = {}) =>
  record("session", "client", trace, null, t0, { screens: screens.map((s, i) => [s, i * 60]) }, { ...client(trace, player), ...extra });

const tess = { id: "guest-tess", name: "Tess" }, kit = { id: "google-kit", name: "Kit" };
const result = (winner: number, stocks: number[]) => ({ winner, frames: 3600, stocks, slots: stocks.map((s, i) => ({ stocks: s, kos: i === winner ? 2 : 0, falls: s ? 0 : 2, dealt: 100 })) });
const relayStart = (t0: number, final: boolean) => record("match", "server", "m-ROOM-00000001", "r-ROOM", t0, {
  match: { room: "ROOM", seed: 1, config: { stage: "rooftops", seed: 1, rules: { stocks: 2 }, players: [{ fighter: "a" }, { fighter: "b" }, { fighter: "c", cpu: 3 }] } },
  members: [{ id: 1, name: "Tess", slot: 0, session: "s-tess" }, { id: 2, name: "Kit", slot: 1, session: "s-kit" }],
  ...(final ? { exit: "host ended" } : {}),
}, { final });
const report = (sessionTrace: string, slot: number) => record("match", "client", "m-ROOM-00000001", sessionTrace, T0 + 1000, {
  members: [{ name: "Tess", slot: 0, fighter: "a", local: slot === 0 }, { name: "Kit", slot: 1, fighter: "b", local: slot === 1 }],
  result: result(1, [0, 1, 0]),
});
const local = (trace: string, sessionTrace: string, t0: number, origin = "play") => record("localmatch", "client", trace, sessionTrace, t0, {
  match: { seed: 9, stage: "desk", rules: { stocks: 1 }, origin },
  slots: [{ slot: 0, fighter: "a", cpu: 0, team: null, name: "Tess" }, { slot: 1, fighter: "b", cpu: 2, team: null, name: null }],
  result: result(0, [1, 0]),
  exit: "done",
});

let dir = "", store: FactStore;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "facts-"));
  store = new FactStore(path.join(dir, "facts.db"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const rows = (sql: string, ...args: (string | number)[]) => store.db.prepare(sql).all(...args) as Record<string, unknown>[];

describe("facts", () => {
  it("an online match: who held each slot from the relay, how it ended from a player", () => {
    for (const r of [session("s-tess", T0, tess), session("s-kit", T0, kit), relayStart(T0, false), report("s-kit", 1), relayStart(T0, true)]) store.ingest(r);
    expect(rows("SELECT kind, stage, exit, winner, frames, final FROM matches")).toEqual([{ kind: "online", stage: "rooftops", exit: "host ended", winner: 1, frames: 3600, final: 1 }]);
    expect(rows("SELECT slot, name, session, cpu, stocks, kos FROM match_slots ORDER BY slot")).toEqual([
      { slot: 0, name: "Tess", session: "s-tess", cpu: 0, stocks: 0, kos: 0 },
      { slot: 1, name: "Kit", session: "s-kit", cpu: 0, stocks: 1, kos: 2 },
      { slot: 2, name: null, session: null, cpu: 3, stocks: 0, kos: 0 },
    ]);
  });

  it("a local match and its slots, the person on their page session", () => {
    store.ingest(session("s-tess", T0, tess, ["TitleScreen", "VersusScreen"]));
    store.ingest(local("l-1", "s-tess", T0 + 5000));
    expect(rows("SELECT kind, origin, session, winner FROM matches")).toEqual([{ kind: "local", origin: "play", session: "s-tess", winner: 0 }]);
    expect(rows("SELECT slot, session, cpu, stocks FROM match_slots ORDER BY slot")).toEqual([{ slot: 0, session: "s-tess", cpu: 0, stocks: 1 }, { slot: 1, session: null, cpu: 2, stocks: 0 }]);
  });

  it("taking every record twice, or an older snapshot after a newer one, changes nothing", () => {
    const newer = session("s-tess", T0, tess, ["TitleScreen", "CreateScreen"], { id: "sess", seq: 5, t1: T0 + 600_000 });
    const older = { ...newer, seq: 2, t1: T0 + 60_000, business: { screens: [["TitleScreen", 0]] } };
    const all = [newer, relayStart(T0, true), report("s-kit", 1), local("l-1", "s-tess", T0), older];
    for (const r of all) store.ingest(r);
    const snapshot = () => [rows("SELECT * FROM sessions"), rows("SELECT * FROM matches ORDER BY id"), rows("SELECT * FROM match_slots ORDER BY match_id, slot")];
    const once = snapshot();
    for (const r of all) store.ingest(r);
    expect(snapshot()).toEqual(once);
    expect(rows("SELECT seq, t1, screens FROM sessions")).toEqual([{ seq: 5, t1: T0 + 600_000, screens: JSON.stringify([["TitleScreen", 0], ["CreateScreen", 60]]) }]);
  });

  it("an open event's first snapshot, before its details, is skipped", () => {
    store.ingest(record("match", "server", "m-X-1", null, T0, {}, { final: false }));
    store.ingest(record("generation", "server", "f-1", null, T0, {}, { final: false }));
    expect(rows("SELECT COUNT(*) n FROM matches")[0].n).toBe(0);
    expect(rows("SELECT COUNT(*) n FROM generations")[0].n).toBe(0);
  });

  it("local matches from before they were recorded come from the screens, once, and never beside a recorded one", () => {
    store.ingest(session("s-old", T0, tess, ["TitleScreen", "BattleMenuScreen", "OnlineScreen", "LoadingScreen", "VersusScreen", "VersusScreen", "TitleScreen", "LibraryScreen", "VersusScreen"]));
    store.ingest(session("s-new", T0, kit, ["TitleScreen", "OnlineScreen", "VersusScreen"]));
    store.ingest(local("l-new", "s-new", T0));
    expect(store.deriveLocalMatches()).toBe(2);
    store.deriveLocalMatches();
    // the fight and its rematch; practice from the library isn't a match
    expect(rows("SELECT session, t0, t1 FROM matches WHERE origin = 'screens' ORDER BY t0")).toEqual([
      { session: "s-old", t0: T0 + 240_000, t1: T0 + 300_000 },
      { session: "s-old", t0: T0 + 300_000, t1: T0 + 360_000 },
    ]);
  });

  it("stats: a guest who signs in is one player; headless browsers and map tests don't count", () => {
    const guest = { id: "guest-ann", name: "Ann" }, account = { id: "google-ann", name: "Ann" };
    store.ingest(session("s-1", T0, guest, ["TitleScreen", "CreateScreen"]));
    store.ingest(session("s-2", T0 + 3_600_000, account));
    store.ingest(record("request", "server", "q-1", null, T0 + 3_000_000, { adopted: { guest: guest.id, player: account.id } }));
    store.ingest(record("generation", "server", "f-1", null, T0, { job: { owner: guest.id } }));
    store.ingest(session("s-bot", T0, { id: "guest-robot", name: "Robot" }, [], client("s-bot", { id: "guest-robot", name: "Robot" }, "Mozilla/5.0 HeadlessChrome/153")));
    store.ingest(local("l-test", "s-2", T0 + 3_700_000, "maptest"));
    store.ingest(local("l-play", "s-2", T0 + 3_800_000));
    const s = playerStats(store, T0 + 7_200_000, "UTC", new Set());
    const today = s.days[s.days.length - 1];
    expect(today).toMatchObject({ active: 1, guests: 0, accounts: 1, wasGuest: 1, startedDrawing: 1, drew: 1, bots: 1, online: 0, matched: 1 });
    expect(s.matches).toEqual([{ id: "l-play", t0: T0 + 3_800_000, t1: T0 + 3_860_000, online: false, people: ["Tess"], bots: 1, replay: false }]);
  });

  it("keeps the first request's player per trace, and stats count a session the page never said the player of as theirs", () => {
    const ann = { id: "google-ann", name: "Ann" }, owner = { id: "email-own", name: "Owner" };
    const request = (trace: string, t0: number, player: { id: string; name: string }) => record("request", "server", trace, null, t0, { player });
    store.ingest(session("s-beacon", T0, null));
    store.ingest(request("s-beacon", T0 + 5000, owner));
    store.ingest(request("s-beacon", T0 + 200, ann));
    store.ingest(request("s-beacon", T0 + 9000, owner));
    store.ingest(session("s-staff", T0, null));
    store.ingest(request("s-staff", T0 + 200, owner));
    store.ingest(session("s-anon", T0, null));
    expect(rows("SELECT trace, player FROM trace_players ORDER BY trace")).toEqual([{ trace: "s-beacon", player: ann.id }, { trace: "s-staff", player: owner.id }]);
    const today = playerStats(store, T0 + 3_600_000, "UTC", new Set([owner.id])).days.at(-1);
    expect(today).toMatchObject({ active: 1, guests: 0, accounts: 1 });
  });
});
