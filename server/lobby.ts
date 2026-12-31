import type { WebSocketServer, WebSocket } from "ws";
import type { IncomingMessage } from "node:http";
import crypto from "node:crypto";
import { isBundlePath, type Player } from "../shared/account";
import { CPU_TIERS } from "../shared/cpu-skill";
import { MAX_PLAYERS, TEAMS, smallestTeam } from "../shared/sim";
import { isMadeMapBundlePath } from "../shared/gen/map-load";
import { matchTrace, TRACE_RE, type WideEvent } from "../shared/wide";
import { finish, newTrace, openEvent } from "./events";
import { recordPlays } from "./library";
import { iceServers } from "./ice";
import { CLOSE_CANNOT_RESUME, CLOSE_ELSEWHERE, CLOSE_SUPERSEDED, RESUME_GRACE_MS } from "../shared/resume";
import { fightBlock } from "../shared/lobby";
import { onMapsChanged } from "./map-jobs";
import { roomMaps } from "./map-community";

/**
 * Lobby and input relay. The server never simulates: it pairs clients into rooms,
 * picks the seed and slot order, and forwards every input frame to the other members.
 * Message shapes are documented in ARCHITECTURE.md.
 */
export interface Client {
  ws: WebSocket;
  id: number;
  name: string;
  /** The signed-in player behind it, once its page sent its session (see "name"): their maps are on offer in its room. */
  player: string | null;
  room: Room | null;
  /** Relay slot. -1 = spectator: inputs from this client are dropped. */
  slot: number;
  lastPing: number;
  /** Smoothed round trip to the relay in ms, from WebSocket pings; null until the first pong. */
  rtt: number | null;
  /** Fighter id and the bundle every client loads it from; "" until they put their token on one (that's being ready). */
  fighter: string;
  bundleUrl: string;
  /** Their side when the room plays teams. */
  team: number;
  /** This connection's wide event, traced by the page session that opened it. */
  event: WideEvent;
  /** Round trips this client measured over its peer-to-peer links, by member id: what auto input delay uses for those pairs. */
  peerRtt: Map<number, number>;
  /** Proves a fresh socket is this client when it resumes mid-match (see "resume"). */
  token: string;
  /** Mid-match, the socket broke: the slot is kept until this timer gives up on a resume. */
  grace: ReturnType<typeof setTimeout> | null;
}
export interface Room {
  code: string; trace: string; members: Client[]; started: boolean; host: Client; seed: number; config: unknown;
  /** Listed in JOIN ROOM and joinable by QUICK MATCH; private rooms need the code. */ public: boolean;
  /** Set while the host is on the stage screen after FIGHT!: what they have picked so far, for everyone to watch. */ picking: StagePick | null;
  /** Game bundle hash the room plays on; null = whatever the page loaded. */ game: string | null;
  /** CPU players the host added: they take the slots after the members'. */ bots: RoomBot[];
  /** Team battle: members and bots fight on their `team`'s side. */ teams: boolean;
  /** A Discord Activity launch's room: everyone in the voice channel who opens the game lands in it (see "call"). */ instance: string | null;
  /** People who opened the call's room mid-match: they join when it reopens. */ waiting: Client[];
  event: WideEvent;
  match: RelayMatch | null;
}
/** A CPU at `level`, or (level 0) a friend playing on the host's computer with `device` (keyboard 2, a pad); `fighter` "" until the host puts its token on one. */
export interface RoomBot { fighter: string; bundleUrl: string; level: number; team: number; device?: string }

/** What the relay sees of one match: per slot, how inputs and hashes flowed. */
/**
 * `forwarded`: the newest real input frame passed on; `filled`: the frames the relay decided away (see checkFills),
 * through this one; `finalSent`: what the player was last told the relay has of theirs; `acks`: per slot, the frame
 * through which this player said it holds that slot's inputs; `fillRanges` the frames decided away (below a fill
 * there can be real frames the relay doesn't have yet, vouched for by a player who got them over a link).
 */
export interface SlotRelay { inputs: number; newest: number; hashes: number; lastHashFrame: number; maxGapMs: number; stalls: number; lastAt: number; forwarded: number; filled: number; fills: number; filledFrames: number; finalSent: number; acks: number[]; fillRanges: [number, number][]; history: Map<number, unknown> }
/**
 * `loaded`: members whose match screen is up; `go` is sent once they all are, and starts everyone's countdown together.
 * `fills`: whether the relay may decide a silent player away (every member said it understands fills, and no bundle
 * swap is under way: a bundle from before fills would desync on one); `fillers` the members that said so.
 */
/**
 * `handoff`: a match the previous process handed over decides nobody away until `until` while `players` (those who
 * haven't sent inputs since) is not empty: everyone resumes at once after a deploy, and their inputs from the gap
 * arrive one player at a time.
 */
export interface RelayMatch { event: WideEvent; slots: SlotRelay[]; hashes: Map<number, { hash: number; slot: number }>; loaded: Set<Client>; goAt: number; fillers: Set<Client>; fills: boolean; left: Map<number, { id: number; frame: number }>; handoff?: { until: number; players: Set<Client> } }
/** Each slot's forwarded inputs are kept this many frames back, for catching up a resumed client. */
const HISTORY_FRAMES = 60 * 20;

let nextId = 1;
/** Client ids go on from `id`: a handed-over match's players keep theirs (see handoff.ts). */
export function idsFrom(id: number): void { nextId = Math.max(nextId, id); }
export const nextClientId = (): number => nextId;
/** Every connected client by id, so a fresh socket can resume one. */
export const clients = new Map<number, Client>();
export const rooms = new Map<string, Room>();
const ROOM_SIZE = MAX_PLAYERS;
export interface StagePick { stage: string; stocks: number; time: number; mapBundle?: string }
/** Whether `stage` on `bundle` is one of the room's members' maps on offer now. */
const offered = (room: Room, stage: string, bundle: string): boolean => mapsOf(room).some((m) => m.id === stage && m.bundleUrl === bundle);
const mapsOf = (room: Room) => roomMaps(room.members.flatMap((m) => (m.player ? [m.player] : [])));

function stagePick(v: unknown): StagePick | null {
  if (!v || typeof v !== "object") return null;
  const p = v as Record<string, unknown>;
  if (typeof p.stage !== "string" || typeof p.stocks !== "number" || typeof p.time !== "number") return null;
  const pick: StagePick = { stage: p.stage.slice(0, 32), stocks: p.stocks | 0, time: p.time | 0 };
  // a map document from a client older than made maps: no client can play it now
  if (p.map !== undefined && p.map !== null) return null;
  if (p.mapBundle !== undefined && p.mapBundle !== null) {
    if (typeof p.mapBundle !== "string" || !isMadeMapBundlePath(p.mapBundle, pick.stage)) return null;
    pick.mapBundle = p.mapBundle;
  }
  return pick;
}

const RTT_PING_MS = 1000;
/** An SDP offer with every candidate is a few kB. */
const RTC_MAX = 16_000;
/** The largest message a socket may send, for its WebSocketServer: the game's own stay under 16 kB (signaling, and 120 frames of inputs). */
export const MESSAGE_MAX_BYTES = 64 * 1024;
const FRAME_MS = 1000 / 60;
/** Rollback covers this many frames of latency; input delay covers the rest, so rollbacks stay shallow at any ping. */
const ROLLBACK_BUDGET = 4;
const MIN_DELAY = 2, MAX_DELAY = 6;

/**
 * The input delay for a match from each member's round trip to the relay, or for a pair with a peer-to-peer link,
 * that link's round trip (`peerRtt`). Inputs crossing the relay take half the sum of the two round trips one way,
 * inputs on a direct link half its round trip; the worst pair decides.
 */
export function autoInputDelay(rtts: number[], peerRtt: (i: number, j: number) => number | null = () => null): { delay: number; oneWayMs: number; rtts: number[]; direct: number } {
  let oneWayMs = 0, direct = 0;
  for (let i = 0; i < rtts.length; i++) {
    for (let j = i + 1; j < rtts.length; j++) {
      const p2p = peerRtt(i, j);
      if (p2p !== null) direct++;
      oneWayMs = Math.max(oneWayMs, p2p !== null ? p2p / 2 : (rtts[i] + rtts[j]) / 2);
    }
  }
  const delay = Math.max(MIN_DELAY, Math.min(MAX_DELAY, Math.round(oneWayMs / FRAME_MS) - ROLLBACK_BUDGET));
  return { delay, oneWayMs: Math.round(oneWayMs), rtts: rtts.map(Math.round), direct };
}
/** The pair's direct-link round trip as both ends measured it (their mean), or null without one. */
function peerRoundTrip(a: Client, b: Client): number | null {
  const ab = a.peerRtt.get(b.id), ba = b.peerRtt.get(a.id);
  if (ab === undefined && ba === undefined) return null;
  if (ab === undefined) return ba!;
  if (ba === undefined) return ab;
  return (ab + ba) / 2;
}

/** Mid-match, a player whose inputs stop for this long is dropped: the others would otherwise wait on them forever. */
export const INPUT_TIMEOUT_MS = 20_000;

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function makeCode(): string {
  let c = "";
  do { c = ""; for (let i = 0; i < 4; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]; } while (rooms.has(c));
  return c;
}
export function send(c: Client, msg: unknown): void {
  if ((msg as { t?: unknown }).t === "error") pushCapped(c.event.business, "errorsSent", (msg as { error: string }).error);
  if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(msg));
}
function pushCapped(business: Record<string, unknown>, key: string, value: unknown, cap = 40): void {
  const list = (business[key] ??= []) as unknown[];
  if (list.length < cap) list.push(value);
}
const since = (e: WideEvent): number => Date.now() - e.t0;

export function newRoom(host: Client, isPublic: boolean, instance: string | null = null): Room {
  const code = makeCode();
  const trace = `r-${code}-${Date.now().toString(36)}`;
  const room: Room = { code, trace, members: [], started: false, host, seed: 0, config: null, public: isPublic, picking: null, game: null, bots: [], teams: false, instance, waiting: [], match: null, event: openEvent("room", trace, host.event.trace) };
  room.event.set("room", { code, host: host.name, public: isPublic, ...(instance ? { instance } : {}) });
  rooms.set(code, room);
  return room;
}

/** The relay's own record of a match, on the trace every participant's client uses. */
export function startRelayMatch(room: Room, seed: number, config: unknown, members: Client[]): void {
  if (room.match) endRelayMatch(room, "replaced by the next start");
  const trace = matchTrace(room.code, seed);
  const slots: SlotRelay[] = members.map(() => ({ inputs: 0, newest: 0, hashes: 0, lastHashFrame: 0, maxGapMs: 0, stalls: 0, lastAt: 0, forwarded: 0, filled: 0, fills: 0, filledFrames: 0, finalSent: 0, acks: members.map(() => 0), fillRanges: [], history: new Map() }));
  const event = openEvent("match", trace, room.trace)
    .set("match", { room: room.code, seed, config })
    .set("members", members.map((m) => ({ id: m.id, name: m.name, slot: m.slot, session: m.event.trace, fighter: m.fighter, bundleUrl: m.bundleUrl })))
    .set("relay", slots);
  room.match = { event, slots, hashes: new Map(), loaded: new Set(), goAt: 0, fillers: new Set(), fills: false, left: new Map() };
  pushCapped(room.event.business, "matches", trace, 200);
}
export function endRelayMatch(room: Room, exit: string): void {
  const m = room.match;
  if (!m) return;
  room.match = null;
  const frames = Math.max(0, ...m.slots.map((s) => s.newest));
  m.event.set("exit", exit).set("summary", { message: `${m.slots.length}p · ${frames} frames · ${exit}` });
  finish(m.event);
}
function relayInput(m: RelayMatch, slot: number, frame: number): void {
  const s = m.slots[slot];
  if (!s) return;
  const now = Date.now();
  if (s.lastAt) {
    const gap = now - s.lastAt;
    s.maxGapMs = Math.max(s.maxGapMs, gap);
    if (gap > 1000) s.stalls++;
  }
  s.lastAt = now;
  s.inputs++;
  s.newest = Math.max(s.newest, frame);
}
/** Everyone's match screen is up (or they're gone): the countdown starts for all at once. */
function checkGo(room: Room): void {
  const m = room.match;
  if (!m || m.goAt || !room.started || !room.members.every((c) => m.loaded.has(c))) return;
  m.goAt = Date.now();
  m.fills = room.members.every((c) => m.fillers.has(c));
  m.event.set("goMs", since(m.event)).set("fills", m.fills);
  broadcast(room, { t: "go" });
}
/** How far behind the second most advanced other player (in input frames at the relay) a player may fall before the relay decides their frames away. */
export const FILL_BEHIND = 18;
const frontier = (s: SlotRelay): number => Math.max(s.forwarded, s.filled);
/**
 * What's known of a player: their frames the relay has or decided, or that every other player holds (over links). A
 * frame only one linked player holds doesn't count: a player without a link to them gets it only from the relay.
 */
const vouched = (m: RelayMatch, slot: number, live: Client[]): number => {
  const others = live.filter((c) => c.slot !== slot).map((c) => m.slots[c.slot]?.acks[slot] ?? 0);
  return Math.max(frontier(m.slots[slot]), others.length ? Math.min(...others) : 0);
};

/**
 * A player whose inputs stop reaching the relay (their uplink is down) would freeze everyone. Once they are
 * FILL_BEHIND frames behind the second most advanced other player (counting frames another player holds of theirs
 * over a link: a stalled connection to the relay alone isn't a dead player), the relay decides their frames away up to there
 * and tells everyone, them included: every client plays those frames as AWAY (the fighter stands, untouchable) and
 * ignores whatever real inputs come later for them. The relay is the one place that sees every player's inputs in
 * one order, so the decision is the same everywhere; inputs that came over a peer-to-peer link are provisional
 * until the relay's copy (or its fill) confirms them.
 */
export function checkFills(room: Room): void {
  const m = room.match;
  if (!m || !m.fills || !m.goAt) return;
  if (m.handoff?.players.size && Date.now() < m.handoff.until) return;
  const live = room.members.filter((c) => m.slots[c.slot]);
  if (live.length < 2) return;
  for (const c of live) {
    const s = m.slots[c.slot];
    const others = live.filter((o) => o !== c).map((o) => vouched(m, o.slot, live)).sort((a, b) => b - a);
    const through = others[Math.min(1, others.length - 1)] - FILL_BEHIND;
    const from = vouched(m, c.slot, live) + 1;
    // frames between what the relay has and what others vouch for are real, coming late: only past them is away
    if (through < from) continue;
    s.filled = through;
    const last = s.fillRanges[s.fillRanges.length - 1];
    if (last && last[1] === from - 1) last[1] = through;
    else s.fillRanges.push([from, through]);
    s.fills++;
    s.filledFrames += through - from + 1;
    broadcast(room, { t: "fill", slot: c.slot, from, through });
  }
}
/** A run of inputs ending at `frame`, less the frames in `ranges`: the contiguous runs left, oldest first. */
export function liveRuns(frame: number, inputs: unknown[], ranges: [number, number][]): { frame: number; inputs: unknown[] }[] {
  const first = frame - inputs.length + 1;
  const runs: { frame: number; inputs: unknown[] }[] = [];
  let run: unknown[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const f = first + i;
    if (ranges.some(([a, b]) => f >= a && f <= b)) { if (run.length) runs.push({ frame: f - 1, inputs: run }); run = []; continue; }
    run.push(inputs[i]);
  }
  if (run.length) runs.push({ frame, inputs: run });
  return runs;
}
function relayHash(m: RelayMatch, slot: number, frame: number, hash: number): void {
  const s = m.slots[slot];
  if (s) { s.hashes++; s.lastHashFrame = Math.max(s.lastHashFrame, frame); }
  const seen = m.hashes.get(frame);
  if (!seen) m.hashes.set(frame, { hash, slot });
  else if (seen.hash !== hash) m.event.issue("error", "desync", `frame ${frame}: slot ${seen.slot} hashed ${seen.hash}, slot ${slot} hashed ${hash}`);
  for (const f of m.hashes.keys()) if (f < frame - 900) m.hashes.delete(f);
}
/**
 * Closes the socket of every mid-match player the relay hasn't heard inputs from in INPUT_TIMEOUT_MS since the go, or
 * who still hasn't loaded INPUT_TIMEOUT_MS after the start; the close handler drops them.
 */
export function dropSilentPlayers(now = Date.now()): void {
  for (const room of rooms.values()) {
    const m = room.match;
    if (!m || !room.started) continue;
    for (const c of room.members) {
      if (!m.goAt) {
        if (m.loaded.has(c) || now - m.event.t0 < INPUT_TIMEOUT_MS) continue;
        m.event.issue("warn", "timeout", `${c.name} (slot ${c.slot}) still loading after ${Math.round((now - m.event.t0) / 1000)} s: dropped`);
        c.ws.close(4001, "not loaded after 20 s");
        continue;
      }
      const s = m.slots[c.slot];
      if (!s) continue;
      const silentMs = now - (s.lastAt || m.goAt);
      if (silentMs < INPUT_TIMEOUT_MS) continue;
      m.event.issue("warn", "timeout", `${c.name} (slot ${c.slot}) sent no inputs for ${Math.round(silentMs / 1000)} s: dropped`);
      c.ws.close(4001, "no inputs for 20 s");
    }
  }
}
export function broadcast(room: Room, msg: unknown, except?: Client): void {
  for (const m of room.members) if (m !== except) send(m, msg);
}
// a bot gives its slot up to a person joining (see joinRoom), so bots never make a room full
const open = (room: Room): boolean => room.public && !room.started && room.members.length < ROOM_SIZE;
/** What JOIN ROOM lists: public rooms with a free slot, not mid-match. */
function publicRooms(): unknown {
  return { t: "rooms", rooms: [...rooms.values()].filter(open).map((r) => ({ code: r.code, host: r.host.name, members: r.members.map((m) => m.name) })) };
}
function roomInfo(room: Room): unknown {
  return {
    t: "room",
    code: room.code,
    trace: room.trace,
    host: room.host.id,
    started: room.started,
    public: room.public,
    picking: room.picking,
    game: room.game,
    // `ready` is for bundles from before picking was readying, still open until they swap
    members: room.members.map((m) => ({ id: m.id, name: m.name, slot: m.slot, fighter: m.fighter, bundleUrl: m.bundleUrl, ready: m.fighter !== "", team: m.team })),
    maps: mapsOf(room),
    bots: room.bots,
    teams: room.teams,
    call: room.instance !== null,
  };
}

export function leaveRoom(c: Client): void {
  for (const r of rooms.values()) if (r.waiting.includes(c)) r.waiting = r.waiting.filter((w) => w !== c);
  const room = c.room;
  if (!room) return;
  const slot = c.slot;
  const duringMatch = room.started;
  c.room = null;
  room.members = room.members.filter((m) => m !== c);
  pushCapped(room.event.business, "leaves", { id: c.id, name: c.name, at: since(room.event), duringMatch });
  // the last input frame the relay has from the leaver: everyone has every input up to it, delivered before this message
  const frame = room.match?.slots[slot] ? frontier(room.match.slots[slot]) : 0;
  if (room.match && duringMatch) {
    room.match.handoff?.players.delete(c);
    room.match.left.set(slot, { id: c.id, frame });
    room.match.event.issue("warn", "left", `${c.name} (slot ${slot}) left mid-match at relay frame ${frame}`);
    pushCapped(room.match.event.business, "left", { id: c.id, name: c.name, slot, at: since(room.match.event), newest: frame });
  }
  if (!room.members.length && room.waiting.length) {
    endRelayMatch(room, "everyone left");
    room.started = false;
    admitWaiting(room);
    return;
  }
  if (!room.members.length) {
    rooms.delete(room.code);
    endRelayMatch(room, "everyone left");
    const joins = (room.event.business.joins as unknown[] | undefined)?.length ?? 0;
    const matches = (room.event.business.matches as unknown[] | undefined)?.length ?? 0;
    room.event.set("summary", { message: `room ${room.code} · ${joins} joined · ${matches} matches` });
    finish(room.event.set("exit", "empty"));
    return;
  }
  if (room.host === c) room.host = room.members[0];
  if (room.members.length + room.bots.length < 2) room.picking = null;
  // mid-match the relay keeps everyone's slot: the clients carry on without an eliminated player, and the host's "end" reopens the room
  if (!duringMatch) room.members.forEach((m, i) => (m.slot = i));
  broadcast(room, { t: "left", id: c.id, slot, duringMatch, frame });
  broadcast(room, roomInfo(room));
  if (duringMatch) checkGo(room);
}
export function joinRoom(c: Client, room: Room): void {
  leaveRoom(c);
  c.room = room;
  c.slot = room.members.length;
  // everyone arrives with their token in hand
  c.fighter = "";
  c.bundleUrl = "";
  c.team = smallestTeam([...room.members.map((m) => m.team), ...room.bots.map((b) => b.team)]);
  room.members.push(c);
  // a person takes the last bot's place when the room is full
  if (room.members.length + room.bots.length > ROOM_SIZE) room.bots = room.bots.slice(0, ROOM_SIZE - room.members.length);
  room.picking = null;
  pushCapped(room.event.business, "joins", { id: c.id, name: c.name, session: c.event.trace, at: since(room.event) });
  pushCapped(c.event.business, "rooms", room.code);
  broadcast(room, roomInfo(room));
}

/** The call's room reopened: whoever was waiting on the match joins, the first of them hosting if nobody else is left. */
function admitWaiting(room: Room): void {
  const waiting = room.waiting.splice(0);
  if (!room.members.length) room.host = waiting[0];
  for (const c of waiting) joinRoom(c, room);
}

/** The 128-bit hex digest of a Discord Activity's instance id the client sends: never the id itself, which names the server and channel. */
const INSTANCE_KEY = /^[0-9a-f]{32}$/;

/**
 * A Discord Activity launch: the first person in the voice channel to open the game makes the room and hosts it, and
 * everyone after joins it. Mid-match, they wait and join when it reopens; past ROOM_SIZE people (waiting counts) they
 * are told it's full, and play bots on their own.
 */
function joinCall(c: Client, key: string): void {
  leaveRoom(c);
  const room = [...rooms.values()].find((r) => r.instance === key);
  if (!room) { joinRoom(c, newRoom(c, false, key)); return; }
  if (room.members.length + room.waiting.length >= ROOM_SIZE) { send(c, { t: "full" }); return; }
  if (!room.started) { joinRoom(c, room); return; }
  room.waiting.push(c);
  pushCapped(room.event.business, "waits", { id: c.id, name: c.name, at: since(room.event) });
  send(c, { t: "waiting" });
}

/** A client gone for good: out of its room, its connection event finished. */
function dropClient(c: Client, exit: unknown, summary: string): void {
  clients.delete(c.id);
  leaveRoom(c);
  c.event.set("exit", exit).set("summary", { message: `${c.name} · rooms ${((c.event.business.rooms as string[] | undefined) ?? []).join(" ") || "none"} · ${summary}` });
  finish(c.event);
}
/** Keeps the client's slot RESUME_GRACE_MS for a fresh socket to resume it; dropped after that unless one did. */
export function holdForResume(c: Client, exit: unknown, summary: string): void {
  const ws = c.ws;
  c.grace = setTimeout(() => { c.grace = null; if (c.ws === ws) dropClient(c, exit, summary); }, RESUME_GRACE_MS);
}

/** Keeps what was forwarded, for resends to a client that resumes (see catchUp). */
function remember(s: SlotRelay, runs: { frame: number; inputs: unknown[] }[]): void {
  for (const run of runs) run.inputs.forEach((input, i) => s.history.set(run.frame - run.inputs.length + 1 + i, input));
  const oldest = frontier(s) - HISTORY_FRAMES;
  for (const f of s.history.keys()) { if (f >= oldest) break; s.history.delete(f); }
}

/**
 * What a client resuming mid-match missed, in order: per slot, every fill and forwarded input after the frame through
 * which it holds that slot's final inputs (its own slot: only the fills), and the leaves since. Null when the history
 * no longer reaches back that far.
 */
export function catchUp(m: RelayMatch, own: number, final: number[]): unknown[] | null {
  const out: unknown[] = [];
  for (const [slot, s] of m.slots.entries()) {
    const end = slot === own ? s.filled : frontier(s);
    let f = Math.max(1, (final[slot] ?? 0) + 1);
    while (f <= end) {
      const fill = s.fillRanges.find(([a, b]) => f >= a && f <= b);
      if (fill) { out.push({ t: "fill", slot, from: f, through: fill[1] }); f = fill[1] + 1; continue; }
      if (slot === own) { f++; continue; }
      const inputs: unknown[] = [];
      while (f <= end && s.history.has(f) && !s.fillRanges.some(([a, b]) => f >= a && f <= b)) inputs.push(s.history.get(f++));
      // below a fill there can be frames another player vouched for that never reached the relay: nothing to resend
      if (!inputs.length) {
        const next = s.fillRanges.find(([a]) => a > f);
        if (!next || [...s.history.keys()].some((k) => k > f && k < next[0])) return null;
        f = next[0];
        continue;
      }
      out.push({ t: "inputs", slot, frame: f - 1, inputs });
    }
  }
  for (const [slot, left] of m.left) if ((final[slot] ?? 0) < left.frame) out.push({ t: "left", id: left.id, slot, duringMatch: true, frame: left.frame });
  return out;
}

/** `playerOf`: who a session token belongs to (auth.ts); a member is shown by that player's name, never one the client claims. */
export function attachLobby(wss: WebSocketServer, playerOf: (session: unknown) => Player | null): void {
  const sweep = setInterval(dropSilentPlayers, 1000);
  onMapsChanged((owner) => {
    for (const room of rooms.values()) if (room.members.some((m) => m.player === owner)) broadcast(room, roomInfo(room));
  });
  wss.on("close", () => clearInterval(sweep));
  wss.on("connection", (ws, req: IncomingMessage) => {
    const id = nextId++;
    // the page's session trace rides on the socket URL, so the connection files under the session that opened it
    const session = new URL(req.url ?? "", "http://relay").searchParams.get("trace");
    let event = openEvent("connection", session && TRACE_RE.test(session) ? session : newTrace("c"));
    const msgs: Record<string, number> = {};
    event.set("connection", { id, ua: String(req.headers["user-agent"] ?? "").slice(0, 200) }).set("msgs", msgs);
    // `c` becomes another client if this socket resumes one mid-match
    let c: Client = { ws, id, name: `guest${id}`, player: null, room: null, slot: 0, lastPing: Date.now(), rtt: null, fighter: "", bundleUrl: "", team: 0, event, peerRtt: new Map(), token: crypto.randomBytes(12).toString("base64url"), grace: null };
    clients.set(id, c);
    let pingAt = 0;
    ws.on("pong", () => {
      const sample = Date.now() - pingAt;
      c.rtt = c.rtt === null ? sample : c.rtt + (sample - c.rtt) * 0.25;
    });
    // the first ping goes out with the hello: joining and picking take round trips of their own, so a member
    // always has a measurement by the time the room can fight
    const ping = () => { pingAt = Date.now(); ws.ping(); };
    ping();
    const pinger = setInterval(ping, RTT_PING_MS);
    ws.on("close", () => clearInterval(pinger));
    send(c, { t: "hello", id: c.id, token: c.token });
    ws.on("message", (raw) => {
      let msg: any;
      try { msg = JSON.parse(String(raw)); } catch { event.issue("warn", "protocol", "a message that isn't JSON"); return; }
      if (!msg || typeof msg.t !== "string") { event.issue("warn", "protocol", "a message without a type"); return; }
      const t = msg.t.slice(0, 24);
      if (t in msgs || Object.keys(msgs).length < 40) msgs[t] = (msgs[t] ?? 0) + 1;
      switch (msg.t) {
        case "name": {
          const player = playerOf(msg.session);
          if (!player) { event.issue("warn", "protocol", "a name without a session"); break; }
          c.name = player.name;
          c.player = player.id;
          event.set("name", c.name);
          // one game per player: the page they opened last takes over from any other
          for (const other of [...clients.values()]) {
            if (other === c || other.player !== player.id) continue;
            if (other.grace) clearTimeout(other.grace);
            other.grace = null;
            dropClient(other, { code: CLOSE_ELSEWHERE, reason: "opened in another tab" }, `replaced by client ${c.id}`);
            other.ws.close(CLOSE_ELSEWHERE, "opened in another tab");
          }
          if (c.room) broadcast(c.room, roomInfo(c.room));
          break;
        }
        case "ping": send(c, { t: "pong", at: msg.at }); break;
        // a fresh socket taking over a client whose link broke or stuck (mid-match, or across a deploy: see handoff.ts)
        case "resume": {
          const old = clients.get(Number(msg.id) | 0);
          const final = Array.isArray(msg.final) ? msg.final.map((f: unknown) => Number(f) | 0) : null;
          const m = old?.room?.started ? old.room.match : null;
          const s = old && m ? m.slots[old.slot] : undefined;
          // mid-match it has to be caught up; outside one the socket just changes
          const missed = !old || old.token !== msg.token || c.room !== null ? null : m ? (s && final ? catchUp(m, old.slot, final) : null) : [];
          if (!old || !missed) {
            event.issue("warn", "resume", `couldn't resume client ${Number(msg.id) | 0}`);
            ws.close(CLOSE_CANNOT_RESUME, "cannot resume");
            break;
          }
          const previous = old.ws;
          if (old.grace) clearTimeout(old.grace);
          old.grace = null;
          old.ws = ws;
          old.rtt = c.rtt;
          clients.delete(c.id);
          finish(event.set("exit", { resumed: old.id }).set("summary", { message: `resumed ${old.name} (client ${old.id})` }));
          if (m) pushCapped(m.event.business, "resumes", { slot: old.slot, at: since(m.event), resent: missed.length });
          pushCapped(old.event.business, "resumes", since(old.event));
          c = old;
          event = old.event;
          if (previous.readyState === previous.OPEN || previous.readyState === previous.CONNECTING) previous.close(CLOSE_SUPERSEDED, "resumed on another socket");
          if (!s) {
            send(c, { t: "resumed", ack: 0 });
            if (c.room) send(c, roomInfo(c.room));
            break;
          }
          // "resumed" first: the client only takes messages on this socket once it knows it's the link now
          send(c, { t: "resumed", ack: frontier(s) });
          for (const message of missed) send(c, message);
          s.finalSent = s.forwarded;
          send(c, { t: "final", frame: s.forwarded });
          break;
        }
        case "create": joinRoom(c, newRoom(c, !!msg.public)); break;
        case "call": {
          const key = String(msg.key ?? "");
          if (!INSTANCE_KEY.test(key)) { send(c, { t: "error", error: "bad call key" }); break; }
          joinCall(c, key);
          break;
        }
        case "rooms": send(c, publicRooms()); break;
        // the fullest open public room, so lobbies fill up before new ones open
        case "quick": {
          leaveRoom(c);
          const best = [...rooms.values()].filter(open).sort((a, b) => b.members.length - a.members.length)[0];
          joinRoom(c, best ?? newRoom(c, true));
          break;
        }
        case "join": {
          const room = rooms.get(String(msg.code ?? "").toUpperCase());
          if (!room) { send(c, { t: "error", error: "no such room" }); break; }
          if (room.started) { send(c, { t: "error", error: "match in progress" }); break; }
          if (room.members.length + room.waiting.length >= ROOM_SIZE) { send(c, { t: "error", error: "room full" }); break; }
          joinRoom(c, room);
          break;
        }
        case "leave": leaveRoom(c); break;
        // a member's token onto a fighter, or (fighter "") back in their hand; `ready` from older bundles means nothing now
        case "pick": {
          if (!c.room || c.room.started) break;
          const fighter = String(msg.fighter ?? "");
          const bundleUrl = typeof msg.bundleUrl === "string" ? msg.bundleUrl : "";
          if (fighter !== "" && !isBundlePath(bundleUrl, fighter)) { send(c, { t: "error", error: "unknown fighter" }); break; }
          c.fighter = fighter;
          c.bundleUrl = fighter ? bundleUrl : "";
          if (!fighter) c.room.picking = null;
          broadcast(c.room, roomInfo(c.room));
          break;
        }
        // the host's CPU players: the whole list each time
        case "bots": {
          const room = c.room;
          if (!room || room.host !== c || room.started) break;
          const bots = roomBots(msg.bots, ROOM_SIZE - room.members.length);
          if (typeof bots === "string") { send(c, { t: "error", error: bots }); break; }
          room.bots = bots;
          room.picking = null;
          broadcast(room, roomInfo(room));
          break;
        }
        // the host turns team battle on or off; on, everyone is split between red and blue to start
        case "teams": {
          const room = c.room;
          if (!room || room.host !== c || room.started) break;
          room.teams = !!msg.on;
          if (room.teams) {
            room.members.forEach((m, i) => (m.team = i % 2));
            room.bots.forEach((b, i) => (b.team = (room.members.length + i) % 2));
          }
          room.picking = null;
          broadcast(room, roomInfo(room));
          break;
        }
        // a member picking their own side
        case "team": {
          const room = c.room;
          const team = Number(msg.team);
          if (!room || room.started) break;
          if (!Number.isInteger(team) || team < 0 || team >= TEAMS) { send(c, { t: "error", error: "bad team" }); break; }
          c.team = team;
          room.picking = null;
          broadcast(room, roomInfo(room));
          break;
        }
        // the host, alone with bots, plays the match on their own computer: the room is busy until their "end"
        case "local": {
          const room = c.room;
          if (!room || room.host !== c || room.started || room.members.length !== 1 || fightBlock(room)) break;
          room.started = true;
          room.picking = null;
          pushCapped(room.event.business, "matches", { local: true, bots: room.bots.length, at: since(room.event) });
          broadcast(room, roomInfo(room));
          break;
        }
        // anyone's FIGHT!: the host is asked to open the stage screen. Only once every slot has a fighter, and only while
        // nobody is on it yet, so two people pressing it at once (or one pressing as another lifts a token) does nothing more
        case "fight": {
          const room = c.room;
          if (!room || room.started || room.picking) break;
          const block = fightBlock(room);
          if (block) { pushCapped(room.event.business, "fightRefused", { id: c.id, block, at: since(room.event) }); break; }
          send(room.host, { t: "fight", from: c.id });
          break;
        }
        // the host moving between the lobby and the stage screen, and every change they make there
        case "picking": {
          const room = c.room;
          if (!room || room.host !== c || room.started) break;
          // a token lifted while the host's FIGHT! was on its way: they stay in the lobby with everyone else
          const block = msg.pick === null ? null : fightBlock(room);
          if (block) { pushCapped(room.event.business, "fightRefused", { id: c.id, block, at: since(room.event) }); break; }
          const pick = msg.pick === null ? null : stagePick(msg.pick);
          if (msg.pick !== null && !pick) {
            const mapped = !!msg.pick && typeof msg.pick === "object" && ("map" in msg.pick || "mapBundle" in msg.pick);
            send(c, { t: "error", error: mapped ? "invalid map" : "invalid stage pick" });
            break;
          }
          // a map that left with its maker (or was deleted or held) as the host picked it: their picker moves off it
          if (pick?.mapBundle && !offered(room, pick.stage, pick.mapBundle)) break;
          room.picking = pick;
          broadcast(room, roomInfo(room));
          break;
        }
        case "start": {
          const room = c.room;
          // a host alone with bots plays them locally (see "local"); the relay only runs matches with two people in them
          if (!room || room.host !== c || room.members.length < 2 || room.started) break;
          if (fightBlock(room) === "picking") { send(c, { t: "error", error: "not everyone has a fighter" }); break; }
          if (room.bots.some((b) => b.level === 0)) { send(c, { t: "error", error: "friends on the host's computer can only play local games" }); break; }
          if (room.teams && new Set([...room.members.map((m) => m.team), ...room.bots.map((b) => b.team)]).size < 2) { send(c, { t: "error", error: "everyone is on one team" }); break; }
          if (!msg.config || typeof msg.config !== "object" || Array.isArray(msg.config)) { send(c, { t: "error", error: "invalid match config" }); break; }
          const requested = msg.config as Record<string, unknown>;
          if (requested.map !== undefined && requested.map !== null) { send(c, { t: "error", error: "invalid map" }); break; }
          if (requested.mapBundle !== undefined && (typeof requested.mapBundle !== "string" || !isMadeMapBundlePath(requested.mapBundle, String(requested.stage)))) {
            send(c, { t: "error", error: "invalid map" }); break;
          }
          if (requested.mapBundle !== undefined && !offered(room, String(requested.stage), requested.mapBundle as string)) {
            send(c, { t: "error", error: "that map has left the room" }); break;
          }
          room.started = true;
          room.picking = null;
          room.seed = (Math.random() * 0xffffffff) >>> 0;
          const members = room.members;
          const auto = autoInputDelay(members.map((m) => m.rtt ?? 0), (i, j) => peerRoundTrip(members[i], members[j]));
          requested.inputDelay = auto.delay;
          const unmeasured = room.members.filter((m) => m.rtt === null).map((m) => m.name);
          const team = (t: number) => (room.teams ? { team: t } : {});
          room.config = {
            ...requested,
            rules: { ...(requested.rules as object), teams: room.teams },
            players: [...room.members.map((m) => ({ fighter: m.fighter, bundleUrl: m.bundleUrl, ...team(m.team) })), ...room.bots.map((b) => ({ fighter: b.fighter, bundleUrl: b.bundleUrl, cpu: b.level, ...team(b.team) }))],
          };
          startRelayMatch(room, room.seed, room.config, room.members);
          recordPlays(room.members.map((m) => m.fighter));
          room.match?.event.set("inputDelay", auto);
          if (unmeasured.length) room.match?.event.issue("error", "rtt", `auto input delay without a round trip for ${unmeasured.join(", ")}`);
          broadcast(room, { t: "start", seed: room.seed, config: room.config, members: room.members.map((m) => ({ id: m.id, name: m.name, slot: m.slot })) });
          break;
        }
        case "inputs": {
          if (!c.room?.started || c.slot < 0 || !Array.isArray(msg.inputs)) break;
          const m = c.room.match;
          const frame = msg.frame | 0;
          const inputs: unknown[] = msg.inputs;
          if (m) {
            relayInput(m, c.slot, frame);
            m.handoff?.players.delete(c);
            // a client from before the start barrier never says it loaded: its first inputs say it
            if (!m.loaded.has(c)) { m.loaded.add(c); checkGo(c.room); }
          }
          const ahead = Array.isArray(msg.ahead) && msg.ahead.length <= ROOM_SIZE ? { ahead: msg.ahead.map((a: unknown) => Number(a) || 0) } : {};
          const acks: number[] | null = Array.isArray(msg.acks) && msg.acks.length <= ROOM_SIZE ? msg.acks.map((a: unknown) => Number(a) | 0) : null;
          // the runs of frames that go on: frames decided away are gone for good
          let runs: { frame: number; inputs: unknown[] }[] = [{ frame, inputs }];
          const s = m?.slots[c.slot];
          if (s) {
            if (acks) acks.forEach((a, slot) => { if (slot < s.acks.length) s.acks[slot] = Math.max(s.acks[slot], a); });
            runs = liveRuns(frame, inputs, s.fillRanges);
            if (runs.length) s.forwarded = Math.max(s.forwarded, runs[runs.length - 1].frame);
            if (s.forwarded - s.finalSent >= 6) { s.finalSent = s.forwarded; send(c, { t: "final", frame: s.forwarded }); }
          }
          // an empty run (a keepalive) goes on as it came
          if (!inputs.length) runs = [{ frame, inputs }];
          for (const run of runs) broadcast(c.room, { t: "inputs", slot: c.slot, frame: run.frame, inputs: run.inputs, ...ahead, ...(acks ? { acks } : {}) }, c);
          if (s) remember(s, runs);
          checkFills(c.room);
          break;
        }
        case "loaded":
          if (!c.room?.match || !c.room.started) break;
          c.room.match.loaded.add(c);
          if (msg.fills === true) c.room.match.fillers.add(c);
          checkGo(c.room);
          break;
        // peer-to-peer signaling: offers, answers and ICE candidates between two members of one room
        case "rtc": {
          const to = c.room?.members.find((m) => m.id === msg.to);
          if (!to || to === c) break;
          if (String(raw).length > RTC_MAX) { event.issue("warn", "protocol", "an rtc message over the size limit"); break; }
          send(to, { ...msg, from: c.id });
          break;
        }
        case "ice": send(c, { t: "ice", servers: iceServers(String(c.id)) }); break;
        case "peers": {
          if (!msg.rtt || typeof msg.rtt !== "object") break;
          c.peerRtt.clear();
          for (const [id, ms] of Object.entries(msg.rtt as Record<string, unknown>).slice(0, ROOM_SIZE)) {
            if (typeof ms === "number" && Number.isFinite(ms) && ms >= 0 && ms < 10_000) c.peerRtt.set(Number(id), ms);
          }
          event.set("peerRtt", Object.fromEntries(c.peerRtt));
          break;
        }
        case "hash":
          if (!c.room?.started || c.slot < 0) break;
          if (c.room.match) relayHash(c.room.match, c.slot, msg.frame | 0, msg.hash >>> 0);
          broadcast(c.room, { t: "hash", slot: c.slot, frame: msg.frame | 0, hash: msg.hash >>> 0 }, c);
          break;
        // the host picks the frame everyone swaps bundles at; relayed to the whole room, host included
        case "gameAt":
          if (!c.room || c.room.host !== c || typeof msg.hash !== "string") break;
          if (c.room.match) {
            pushCapped(c.room.match.event.business, "swaps", { hash: msg.hash, frame: msg.frame | 0 });
            c.room.match.fills = false;
          }
          broadcast(c.room, { t: "gameAt", hash: msg.hash, frame: msg.frame | 0 });
          break;
        case "end": if (c.room && c.room.host === c) { endRelayMatch(c.room, "host ended"); c.room.started = false; c.room.members.forEach((m, i) => (m.slot = i)); broadcast(c.room, roomInfo(c.room)); if (c.room.waiting.length) admitWaiting(c.room); } break;
      }
    });
    // ws closes the socket itself after a broken or oversized message; without a listener the error ends the process
    ws.on("error", (err) => event.issue("warn", "protocol", err.message));
    ws.on("close", (code, reason) => {
      // a socket a resume replaced, or a client already dropped (another tab took over)
      if (c.ws !== ws || clients.get(c.id) !== c) return;
      const exit = { code, reason: String(reason).slice(0, 120) };
      // mid-match a broken socket keeps its slot for a while: a fresh socket can resume it (the others play on meanwhile)
      const m = c.room?.match;
      if (c.room?.started && m?.slots[c.slot] && code !== 1000 && code !== 4001) {
        pushCapped(m.event.business, "broken", { slot: c.slot, at: since(m.event), code });
        holdForResume(c, exit, `closed ${code}`);
        return;
      }
      dropClient(c, exit, `closed ${code}`);
    });
  });
}

/** A host's bot list, checked: at most `room` of them, each a known bundle (or none yet) at a CPU level. A string is why it's refused. */
function roomBots(value: unknown, room: number): RoomBot[] | string {
  if (!Array.isArray(value)) return "bots must be a list";
  if (value.length > room) return "too many bots for the room";
  const out: RoomBot[] = [];
  for (const raw of value) {
    const b = (raw ?? {}) as Record<string, unknown>;
    const fighter = String(b.fighter ?? ""), bundleUrl = typeof b.bundleUrl === "string" ? b.bundleUrl : "", level = Number(b.level), team = Number(b.team ?? 0);
    if (fighter !== "" && !isBundlePath(bundleUrl, fighter)) return "unknown bot fighter";
    if (!Number.isInteger(level) || level < 0 || level > CPU_TIERS.length) return "bad bot level";
    if (!Number.isInteger(team) || team < 0 || team >= TEAMS) return "bad bot team";
    if (level === 0) {
      const device = String(b.device ?? "");
      if (!/^(kb2|pad\d)$/.test(device)) return "bad device for a friend";
      out.push({ fighter, bundleUrl: fighter ? bundleUrl : "", level, team, device });
    } else out.push({ fighter, bundleUrl: fighter ? bundleUrl : "", level, team });
  }
  return out;
}
