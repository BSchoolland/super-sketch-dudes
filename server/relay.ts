import type { IncomingMessage, PackedInput, ServerMessage } from "../shared/protocol";
import { MAX_PLAYERS } from "../shared/sim";

/** Mid-match, a player whose inputs stop for this long is dropped: the others would otherwise wait on them forever. */
export const INPUT_TIMEOUT_MS = 20_000;
/** How far behind the second most advanced other player (in input frames at the relay) a player may fall before the relay decides their frames away. */
const FILL_BEHIND = 18;
/** Each slot's forwarded inputs are kept this many frames back, for catching up a resumed client. */
const HISTORY_FRAMES = 60 * 20;
/** How long a handed-over match waits for all its players' inputs before deciding the missing ones away again. */
const HOLD_FILLS_MS = 3000;
/** A player hears how far the relay has their inputs every this many frames. */
const FINAL_EVERY = 6;

export interface InputRun { frame: number; inputs: PackedInput[] }

/** What the relay knows of one slot, and how its inputs and hashes flowed (the match event's `relay`). */
export interface SlotRelay {
  inputs: number;
  newest: number;
  hashes: number;
  lastHashFrame: number;
  maxGapMs: number;
  stalls: number;
  lastAt: number;
  /** The newest real input frame passed on. */
  forwarded: number;
  /** The frames the relay decided away, through this one (see checkFills). */
  filled: number;
  fills: number;
  filledFrames: number;
  /** What the player was last told the relay has of theirs. */
  finalSent: number;
  /** Per slot, the frame through which this player said it holds that slot's inputs. */
  acks: number[];
  /** The frames decided away. Below a fill there can be real frames the relay doesn't have yet, vouched for by a player who got them over a link. */
  fillRanges: [number, number][];
  /** The forwarded inputs, by frame. */
  history: Map<number, PackedInput>;
}

export interface Leave { id: number; frame: number }
export interface HashMismatch { frame: number; hash: number; slot: number; other: { hash: number; slot: number } }

/** A match's state as the next server process gets it. */
export interface RelaySnapshot {
  slots: SlotRelay[];
  hashes: [number, { hash: number; slot: number }][];
  loaded: number[];
  fillers: number[];
  goAt: number;
  fills: boolean;
  left: [number, Leave][];
}

/**
 * One match's relay: it never simulates, only forwards every player's inputs to the others, decides a silent player's
 * frames away, and catches up a player whose link was replaced. It knows players by slot and speaks through `send`,
 * so a test's simulated network can drive it as the lobby's sockets do.
 */
export class MatchRelay {
  readonly slots: SlotRelay[];
  /** Set once everyone's match screen is up: `go` starts all the countdowns together. */
  goAt = 0;
  private hashes = new Map<number, { hash: number; slot: number }>();
  /** Slots whose match screen is up. */
  private loadedSlots = new Set<number>();
  /** Slots whose client understands fills. */
  private fillers = new Set<number>();
  /**
   * Whether the relay may decide a silent player away: every client understands fills, and no bundle swap is under way
   * (a bundle from before fills would desync on one).
   */
  fills = false;
  /** Slots still in the match. */
  private present: Set<number>;
  private left = new Map<number, Leave>();
  /**
   * A match the previous process handed over decides nobody away until `until` while `missing` (those who haven't sent
   * inputs since) is not empty: everyone resumes at once after a deploy, and their inputs from the gap arrive one
   * player at a time.
   */
  private hold: { until: number; missing: Set<number> } | null = null;

  constructor(players: number, private send: (slot: number, message: ServerMessage) => void) {
    const all = Array.from({ length: players }, (_, slot) => slot);
    this.present = new Set(all);
    this.slots = all.map(() => ({ inputs: 0, newest: 0, hashes: 0, lastHashFrame: 0, maxGapMs: 0, stalls: 0, lastAt: 0, forwarded: 0, filled: 0, fills: 0, filledFrames: 0, finalSent: 0, acks: all.map(() => 0), fillRanges: [], history: new Map() }));
  }

  /** The match another process handed over, with the players in `present` still in it. */
  static restore(s: RelaySnapshot, present: number[], send: (slot: number, message: ServerMessage) => void): MatchRelay {
    const relay = new MatchRelay(s.slots.length, send);
    relay.slots.splice(0, s.slots.length, ...s.slots);
    relay.goAt = s.goAt;
    relay.hashes = new Map(s.hashes);
    relay.loadedSlots = new Set(s.loaded);
    relay.fillers = new Set(s.fillers);
    relay.fills = s.fills;
    relay.present = new Set(present);
    relay.left = new Map(s.left);
    relay.hold = { until: Date.now() + HOLD_FILLS_MS, missing: new Set(present) };
    return relay;
  }

  snapshot(): RelaySnapshot {
    return { slots: this.slots, hashes: [...this.hashes], loaded: [...this.loadedSlots], fillers: [...this.fillers], goAt: this.goAt, fills: this.fills, left: [...this.left] };
  }

  /** The newest input frame any player sent. */
  newest(): number { return Math.max(0, ...this.slots.map((s) => s.newest)); }

  /** `slot`'s match screen is up. True when that starts the match. */
  loaded(slot: number, fills: boolean): boolean {
    this.loadedSlots.add(slot);
    if (fills) this.fillers.add(slot);
    return this.checkGo();
  }

  /** Everyone's match screen is up (or they're gone): the countdown starts for all at once. */
  private checkGo(): boolean {
    if (this.goAt || ![...this.present].every((slot) => this.loadedSlots.has(slot))) return false;
    this.goAt = Date.now();
    this.fills = [...this.present].every((slot) => this.fillers.has(slot));
    this.broadcast({ t: "go" });
    return true;
  }

  /** A player's run of inputs, on to the others less the frames decided away. True when it starts the match. */
  inputs(slot: number, msg: Extract<IncomingMessage, { t: "inputs" }> & { inputs: unknown[] }): boolean {
    const s = this.slots[slot];
    const frame = Number(msg.frame) | 0;
    const inputs = msg.inputs as PackedInput[];
    this.heard(s, frame);
    this.hold?.missing.delete(slot);
    // a client from before the start barrier never says it loaded: its first inputs say it
    const went = !this.loadedSlots.has(slot) && this.loaded(slot, false);
    const ahead = Array.isArray(msg.ahead) && msg.ahead.length <= MAX_PLAYERS ? { ahead: msg.ahead.map((a: unknown) => Number(a) || 0) } : {};
    const acks = Array.isArray(msg.acks) && msg.acks.length <= MAX_PLAYERS ? { acks: msg.acks.map((a: unknown) => Number(a) | 0) } : {};
    acks.acks?.forEach((a, of) => { if (of < s.acks.length) s.acks[of] = Math.max(s.acks[of], a); });
    let runs = liveRuns(frame, inputs, s.fillRanges);
    if (runs.length) s.forwarded = Math.max(s.forwarded, runs[runs.length - 1].frame);
    if (s.forwarded - s.finalSent >= FINAL_EVERY) this.sendFinal(slot);
    // an empty run (a keepalive) goes on as it came
    if (!inputs.length) runs = [{ frame, inputs }];
    for (const run of runs) this.broadcast({ t: "inputs", slot, frame: run.frame, inputs: run.inputs, ...ahead, ...acks }, slot);
    remember(s, runs);
    this.checkFills();
    return went;
  }

  private heard(s: SlotRelay, frame: number): void {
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

  private sendFinal(slot: number): void {
    const s = this.slots[slot];
    s.finalSent = s.forwarded;
    this.send(slot, { t: "final", frame: s.forwarded });
  }

  /**
   * What's known of a player: their frames the relay has or decided, or that every other player holds (over links). A
   * frame only one linked player holds doesn't count: a player without a link to them gets it only from the relay.
   */
  private vouched(slot: number): number {
    const others = [...this.present].filter((o) => o !== slot).map((o) => this.slots[o].acks[slot] ?? 0);
    return Math.max(frontier(this.slots[slot]), others.length ? Math.min(...others) : 0);
  }

  /**
   * A player whose inputs stop reaching the relay (their uplink is down) would freeze everyone. Once they are
   * FILL_BEHIND frames behind the second most advanced other player (counting frames another player holds of theirs
   * over a link: a stalled connection to the relay alone isn't a dead player), the relay decides their frames away up to there
   * and tells everyone, them included: every client plays those frames as AWAY (the fighter stands, untouchable) and
   * ignores whatever real inputs come later for them. The relay is the one place that sees every player's inputs in
   * one order, so the decision is the same everywhere; inputs that came over a peer-to-peer link are provisional
   * until the relay's copy (or its fill) confirms them.
   */
  private checkFills(): void {
    if (!this.fills || !this.goAt || this.present.size < 2) return;
    if (this.hold?.missing.size && Date.now() < this.hold.until) return;
    for (const slot of this.present) {
      const s = this.slots[slot];
      const others = [...this.present].filter((o) => o !== slot).map((o) => this.vouched(o)).sort((a, b) => b - a);
      const through = others[Math.min(1, others.length - 1)] - FILL_BEHIND;
      const from = this.vouched(slot) + 1;
      // frames between what the relay has and what others vouch for are real, coming late: only past them is away
      if (through < from) continue;
      s.filled = through;
      const last = s.fillRanges[s.fillRanges.length - 1];
      if (last && last[1] === from - 1) last[1] = through;
      else s.fillRanges.push([from, through]);
      s.fills++;
      s.filledFrames += through - from + 1;
      this.broadcast({ t: "fill", slot, from, through });
    }
  }

  /** A player's state hash, on to the others. A frame two players hashed differently comes back: a desync. */
  hash(slot: number, frame: number, hash: number): HashMismatch | null {
    const s = this.slots[slot];
    s.hashes++;
    s.lastHashFrame = Math.max(s.lastHashFrame, frame);
    const seen = this.hashes.get(frame);
    if (!seen) this.hashes.set(frame, { hash, slot });
    for (const f of this.hashes.keys()) if (f < frame - 900) this.hashes.delete(f);
    this.broadcast({ t: "hash", slot, frame, hash }, slot);
    return seen && seen.hash !== hash ? { frame, hash, slot, other: seen } : null;
  }

  /** A bundle swap is scheduled: nobody is decided away any more. */
  stopFills(): void { this.fills = false; }

  /**
   * A player is gone for good. Returns the last input frame the relay has from them: everyone has every input up to it,
   * delivered before the word of the leave. The others then need `afterLeave`.
   */
  leave(slot: number, id: number): number {
    const frame = frontier(this.slots[slot]);
    this.present.delete(slot);
    this.hold?.missing.delete(slot);
    this.left.set(slot, { id, frame });
    this.broadcast({ t: "left", id, slot, duringMatch: true, frame });
    return frame;
  }

  /** The match may have waited only on the leaver to load. True when that starts it. */
  afterLeave(): boolean { return this.present.size > 0 && this.checkGo(); }

  /** A player's link moved to a fresh socket: what they missed (see catchUp), then how far the relay has their own inputs. */
  resumed(slot: number, missed: ServerMessage[]): void {
    // "resumed" first: the client only takes messages on this socket once it knows it's the link now
    this.send(slot, { t: "resumed", ack: frontier(this.slots[slot]) });
    for (const message of missed) this.send(slot, message);
    this.sendFinal(slot);
  }

  /**
   * What a player resuming on a fresh socket may have missed, in order: the go; per slot, every fill and forwarded input after the frame
   * through which they hold that slot's final inputs (their own slot: only the fills); and every leave. Null when
   * the history no longer reaches back that far.
   */
  catchUp(own: number, final: number[]): ServerMessage[] | null {
    const out: ServerMessage[] = this.goAt ? [{ t: "go" }] : [];
    for (const [slot, s] of this.slots.entries()) {
      const end = slot === own ? s.filled : frontier(s);
      let f = Math.max(1, (final[slot] ?? 0) + 1);
      while (f <= end) {
        const fill = s.fillRanges.find(([a, b]) => f >= a && f <= b);
        if (fill) { out.push({ t: "fill", slot, from: f, through: fill[1] }); f = fill[1] + 1; continue; }
        if (slot === own) { f++; continue; }
        const inputs: PackedInput[] = [];
        while (f <= end && s.history.has(f) && !s.fillRanges.some(([a, b]) => f >= a && f <= b)) inputs.push(s.history.get(f++)!);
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
    for (const [slot, left] of this.left) out.push({ t: "left", id: left.id, slot, duringMatch: true, frame: left.frame });
    return out;
  }

  /** Who the match has waited on too long: still loading INPUT_TIMEOUT_MS after `startedAt`, or without inputs for as long since the go. */
  silent(now: number, startedAt: number): { slot: number; loading: boolean; ms: number }[] {
    return [...this.present]
      .filter((slot) => this.goAt || !this.loadedSlots.has(slot))
      .map((slot) => ({ slot, loading: !this.goAt, ms: now - (this.goAt ? this.slots[slot].lastAt || this.goAt : startedAt) }))
      .filter(({ ms }) => ms >= INPUT_TIMEOUT_MS);
  }

  private broadcast(message: ServerMessage, except?: number): void {
    for (const slot of this.present) if (slot !== except) this.send(slot, message);
  }
}

/** The frame through which the relay has or decided a slot's inputs. */
const frontier = (s: SlotRelay): number => Math.max(s.forwarded, s.filled);

/** Keeps what was forwarded, for resends to a client that resumes. */
function remember(s: SlotRelay, runs: InputRun[]): void {
  for (const run of runs) run.inputs.forEach((input, i) => s.history.set(run.frame - run.inputs.length + 1 + i, input));
  const oldest = frontier(s) - HISTORY_FRAMES;
  for (const f of s.history.keys()) { if (f >= oldest) break; s.history.delete(f); }
}

/** A run of inputs ending at `frame`, less the frames in `ranges`: the contiguous runs left, oldest first. */
export function liveRuns(frame: number, inputs: PackedInput[], ranges: [number, number][]): InputRun[] {
  const first = frame - inputs.length + 1;
  const runs: InputRun[] = [];
  let run: PackedInput[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const f = first + i;
    if (ranges.some(([a, b]) => f >= a && f <= b)) { if (run.length) runs.push({ frame: f - 1, inputs: run }); run = []; continue; }
    run.push(inputs[i]);
  }
  if (run.length) runs.push({ frame, inputs: run });
  return runs;
}
