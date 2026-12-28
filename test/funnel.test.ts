import { describe, expect, it } from "vitest";
import { funnel, type Counts } from "../server/funnel";
import type { StoredEvent } from "../server/eventlog";
import type { Arrival, VisitSource } from "../shared/source";
import type { EventKind } from "../shared/wide";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 9, 1, 15);
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/156.0.0.0 Safari/537.36";
let n = 0;

function event(kind: EventKind, source: "client" | "server", trace: string, parent: string | null, t0: number, business: Record<string, unknown>, extra: Partial<StoredEvent> = {}): StoredEvent {
  return { at: "", id: `e${++n}`, kind, source, trace, parent, level: "info", headline: null, t0, t1: t0 + 60_000, seq: 3, final: true, issues: [], business, ...extra };
}
const arrival = (referrer: string | null, at: number, ref: string | null = null): Arrival => ({ referrer, ref, utm: { source: null, medium: null, campaign: null }, landing: "/sketch-battle/", at });
interface SessionOpts { player?: { id: string; name: string }; screens?: string[]; source?: VisitSource; ua?: string; seq?: number; touchMatches?: number }
function session(trace: string, t0: number, o: SessionOpts = {}): StoredEvent {
  return event("session", "client", trace, null, t0, { ...(o.screens ? { screens: o.screens.map((s, i) => [s, i]) } : {}), ...(o.source ? { source: o.source } : {}), ...(o.touchMatches ? { touch: { matches: o.touchMatches } } : {}) }, {
    seq: o.seq ?? 3,
    client: { session: trace, build: "dev", bundle: "", ua: o.ua ?? UA, w: 1280, h: 720, dpr: 1, player: o.player ?? null },
  });
}
const sent = (owner: string, t0: number, done: boolean) => event("generation", "server", "f-1", "s-x", t0, { job: { owner }, ...(done ? { result: { bundleUrl: "/gen/x/bundle.json" } } : {}) });
const clientMatch = (session: string, t0: number) => event("match", "client", "m-AAAA-00000001", session, t0, {});
const serverMatch = (sessions: string[], t0: number) => event("match", "server", "m-BBBB-00000002", "r-BBBB", t0, { members: sessions.map((s, slot) => ({ slot, session: s })) });

const ann = { id: "google-ann", name: "Ann" };
const itch = (session: string, at: number): VisitSource => ({ visit: { ...arrival("itch.io", at), session }, first: arrival("itch.io", at) });
const only = (c: Counts, ...steps: (keyof Counts)[]) => Object.fromEntries(Object.keys(c).map((k) => [k, steps.includes(k as keyof Counts) ? 1 : 0]));

const STAFF = new Set(["discord-1", "email-b2", "email-bb"]);

describe("funnel", () => {
  it("joins the signed-out half of an OAuth round trip to the player, and attributes them to where the tab came from", () => {
    const f = funnel([
      session("s-land", T0, { screens: ["SignInScreen"], source: itch("s-land", T0) }),
      session("s-back", T0 + 30_000, { player: ann, screens: ["TitleScreen", "LibraryScreen", "CreateScreen", "DescribeScreen", "GeneratingScreen"], source: itch("s-land", T0) }),
      sent("google-ann", T0 + 40_000, true),
    ], T0 - DAY, "UTC", STAFF);
    expect(f.rows.map((r) => r.source)).toEqual(["itch.io"]);
    expect(f.total).toEqual(only(f.total, "arrived", "signedIn", "drew", "sent", "made"));
    expect(f.sessions).toBe(2);
  });

  it("tells a match against bots from practice and map tests, and finds online matches from either side's record", () => {
    const f = funnel([
      session("s-practice", T0, { player: { id: "email-p", name: "Pip" }, screens: ["TitleScreen", "LibraryScreen", "LoadingScreen", "VersusScreen", "VersusScreen", "MapEditorScreen", "LoadingScreen", "VersusScreen"] }),
      session("s-bots", T0, { player: { id: "email-b", name: "Bo" }, screens: ["TitleScreen", "BattleMenuScreen", "OnlineScreen", "LoadingScreen", "VersusScreen"] }),
      session("s-client", T0, { player: { id: "email-c", name: "Cy" }, screens: ["TitleScreen"] }),
      session("s-server", T0, { player: { id: "email-d", name: "Di" }, screens: ["TitleScreen"] }),
      clientMatch("s-client", T0 + 1000),
      serverMatch(["s-server", "s-not-in-window"], T0 + 1000),
    ], T0 - DAY, "UTC", STAFF);
    expect(f.total).toMatchObject({ arrived: 4, signedIn: 4, played: 3, bots: 1, online: 2 });
  });

  it("tells the players who played a match on the touch controls", () => {
    const f = funnel([
      session("s-phone", T0, { player: { id: "email-t", name: "Tam" }, screens: ["TitleScreen", "BattleMenuScreen", "OnlineScreen", "LoadingScreen", "VersusScreen"], touchMatches: 2 }),
      session("s-desk", T0, { player: { id: "email-k", name: "Kit" }, screens: ["TitleScreen", "BattleMenuScreen", "OnlineScreen", "LoadingScreen", "VersusScreen"] }),
    ], T0 - DAY, "UTC", STAFF);
    expect(f.total).toMatchObject({ arrived: 2, bots: 2, touch: 1 });
  });

  it("counts a visit on a later calendar day, or a browser that first arrived on an earlier one, as coming back", () => {
    const eve = Date.UTC(2026, 9, 1, 23, 0);
    const f = funnel([
      session("s-a1", eve, { player: ann, screens: ["TitleScreen"] }),
      session("s-a2", eve + 2 * 3_600_000, { player: ann, screens: ["TitleScreen"] }),
      session("s-anon", T0 + 3 * DAY, { screens: ["SignInScreen"], source: { visit: { ...arrival(null, T0 + 3 * DAY), session: "s-anon" }, first: arrival("itch.io", T0) } }),
      session("s-same-day", T0, { player: { id: "email-s", name: "Sam" }, screens: ["TitleScreen"] }),
      session("s-same-day2", T0 + 3_600_000, { player: { id: "email-s", name: "Sam" }, screens: ["TitleScreen"] }),
    ], T0 - DAY, "UTC", STAFF);
    expect(f.total).toMatchObject({ arrived: 3, cameBack: 2 });
    // the same two visits are one calendar day in Chicago
    expect(funnel([session("s-a1", eve, { player: ann }), session("s-a2", eve + 2 * 3_600_000, { player: ann })], T0 - DAY, "America/Chicago", STAFF).total.cameBack).toBe(0);
  });

  it("buckets sessions from before sources were recorded, and leaves out non-humans and Ben", () => {
    const f = funnel([
      session("s-old", T0, { screens: ["SignInScreen"] }),
      session("s-ghost", T0, { seq: 1 }),
      session("s-headless", T0, { ua: "Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/153.0.0.0 Safari/537.36" }),
      session("s-crawler", T0, { ua: "DuckDuckBot/1.0; (+http://duckduckgo.com/duckduckbot.html)" }),
      session("s-meta", T0, { player: { id: "guest-meta", name: "Meta" }, ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 (compatible; meta-externalagent/1.1 (+https://developers.f" }),
      session("s-bench", T0, { player: { id: "bot-host", name: "Host" } }),
      session("s-ben", T0, { player: { id: "discord-1", name: "Owner" } }),
      session("s-ben-tab", T0 - 1000, { screens: ["SignInScreen"], source: itch("s-ben-tab", T0) }),
      session("s-ben-signed", T0, { player: { id: "email-b2", name: "Owner" }, source: itch("s-ben-tab", T0) }),
      session("s-benbot", T0, { player: { id: "email-bb", name: "BenBotGuest" } }),
      session("s-before-window", T0 - 2 * DAY, { screens: ["SignInScreen"] }),
    ], T0 - DAY, "UTC", STAFF);
    expect(f.rows).toEqual([{ source: "(unrecorded)", counts: { ...only(f.total), arrived: 2 } }]);
    expect(f.screenless).toBe(1);
    expect(f.excluded).toEqual({ sessions: 8, visitors: 7, why: { "headless browser": 1, "bot user agent": 2, "bench bot account": 1, "staff account": 4 } });
  });

  it("counts drawings sent by their owner, and says when an owner has no session in the window", () => {
    const f = funnel([
      session("s-a", T0, { player: ann, screens: ["TitleScreen", "CreateScreen"] }),
      sent("google-ann", T0 + 1000, false),
      sent("google-ann", T0 - 2 * DAY, true),
      sent("email-elsewhere", T0 + 1000, true),
    ], T0 - DAY, "UTC", STAFF);
    expect(f.total).toMatchObject({ drew: 1, sent: 1, made: 0 });
    expect(f.orphanSenders).toBe(1);
  });
});

describe("funnel with guests", () => {
  const guestA = { id: "guest-aaa", name: "Brave Otter" };
  const adopted = (guest: string, player: string, t0: number) => event("request", "server", "s-x", null, t0, { adopted: { guest, player, characters: 1, saved: 0 } });

  it("counts a guest who never signed in as a guest, not signed in, and joins their sessions across days", () => {
    const f = funnel([
      session("s-g1", T0, { player: guestA, screens: ["TitleScreen", "BattleMenuScreen", "OnlineScreen", "LoadingScreen", "VersusScreen"], source: itch("s-g1", T0) }),
      session("s-g2", T0 + 2 * DAY, { player: guestA, screens: ["TitleScreen"], source: { visit: { ...arrival(null, T0 + 2 * DAY), session: "s-g2" }, first: arrival("itch.io", T0) } }),
    ], T0 - DAY, "UTC", STAFF);
    expect(f.total).toEqual(only(f.total, "arrived", "guest", "played", "bots", "cameBack"));
  });

  it("joins a guest to the account they signed in to: one visitor, guest and signed in, drawings counted once", () => {
    const f = funnel([
      session("s-g", T0, { player: { id: "guest-bbb", name: "Jolly Yak" }, screens: ["TitleScreen", "CreateScreen", "DescribeScreen"], source: itch("s-g", T0) }),
      sent("guest-bbb", T0 + 1000, true),
      adopted("guest-bbb", "google-bee", T0 + 5000),
      session("s-acct", T0 + 6000, { player: { id: "google-bee", name: "Bee" }, screens: ["TitleScreen"], source: itch("s-g", T0) }),
    ], T0 - DAY, "UTC", STAFF);
    expect(f.rows).toHaveLength(1);
    expect(f.total).toEqual(only(f.total, "arrived", "guest", "drew", "sent", "made", "signedIn"));
    expect(f.orphanSenders).toBe(0);
  });

  it("a guest who signs in to a staff account is staff", () => {
    const f = funnel([
      session("s-sg", T0, { player: { id: "guest-ccc", name: "Tiny Owl" }, screens: ["TitleScreen"] }),
      adopted("guest-ccc", "discord-1", T0 + 1000),
    ], T0 - DAY, "UTC", STAFF);
    expect(f.total.arrived).toBe(0);
    expect(f.excluded.visitors).toBe(1);
  });
});

describe("funnel: sessions the page never said the player of", () => {
  const request = (trace: string, t0: number, player: { id: string; name: string }, path = "/api/me/played") =>
    event("request", "server", trace, null, t0, { player }, { request: { method: "POST", path, status: 200, ms: 1 } });

  it("are the player of the requests on their trace: an exit beacon is no new visitor", () => {
    const f = funnel([
      session("s-play", T0, { player: ann, screens: ["TitleScreen", "CreateScreen"] }),
      session("s-beacon", T0 + DAY, { seq: 1 }),
      request("s-beacon", T0 + DAY + 200, ann),
    ], T0 - DAY, "UTC", STAFF);
    expect(f.total).toEqual(only(f.total, "arrived", "drew", "signedIn", "cameBack"));
    expect(f.screenless).toBe(1);
  });

  it("the beacon alone in the window still counts its player as signed in", () => {
    const f = funnel([session("s-beacon", T0, { seq: 1 }), request("s-beacon", T0 + 200, ann)], T0 - DAY, "UTC", STAFF);
    expect(f.total).toEqual(only(f.total, "arrived", "signedIn"));
  });

  it("go with staff when the request was staff's", () => {
    const f = funnel([session("s-staff-beacon", T0, { seq: 1 }), request("s-staff-beacon", T0 + 200, { id: "email-b2", name: "Owner" })], T0 - DAY, "UTC", STAFF);
    expect(f.total.arrived).toBe(0);
    expect(f.excluded).toEqual({ sessions: 1, visitors: 1, why: { "staff account": 1 } });
  });

  it("go with the first player when a trace's requests carry two", () => {
    const f = funnel([
      session("s-switch", T0, { seq: 1 }),
      request("s-switch", T0 + 5000, { id: "email-b2", name: "Owner" }),
      request("s-switch", T0 + 200, ann),
    ], T0 - DAY, "UTC", STAFF);
    expect(f.total).toEqual(only(f.total, "arrived", "signedIn"));
    expect(f.excluded.visitors).toBe(0);
  });

  it("with no request on their trace are still their own visitor", () => {
    const f = funnel([
      session("s-play", T0, { player: ann }),
      session("s-anon", T0, { seq: 1 }),
      request("s-other", T0 + 200, ann),
    ], T0 - DAY, "UTC", STAFF);
    expect(f.total.arrived).toBe(2);
    expect(f.total.signedIn).toBe(1);
  });

  it("leave out user agents no browser sends", () => {
    const f = funnel([
      session("s-root", T0, { ua: "RootEvidence/1.0" }),
      session("s-quoted", T0, { ua: '"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/102.0.0.0 Safari/537.36"' }),
      session("s-phone", T0, { ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1" }),
    ], T0 - DAY, "UTC", STAFF);
    expect(f.total.arrived).toBe(1);
    expect(f.excluded).toEqual({ sessions: 2, visitors: 2, why: { "not a browser user agent": 2 } });
  });
});
