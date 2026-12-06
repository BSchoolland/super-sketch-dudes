import { describe, expect, it, vi } from "vitest";
import type { ForgeStanding, LibraryEntry } from "../shared/account";

vi.hoisted(() => { (globalThis as Record<string, unknown>).__BUILD__ = "test"; });
const { couldDrawFirst } = await import("../client/src/fighters");

const entry = (over: Partial<LibraryEntry>): LibraryEntry => ({ id: "gen-1", owner: "p1", status: "ready", stage: "", error: null, name: "GRUG", tagline: null, description: null, drawingUrl: "", bundleUrl: "/b.json", sheetUrl: null, createdAt: 1, origin: "creator", public: true, ...over });
const forge = (over: Partial<ForgeStanding> = {}): ForgeStanding => ({ kind: "guest", left: 1, freeLeft: 1, earned: 0, allowance: 1, perPlayerPerDay: 3, wall: null, moreAt: null, resting: null, waiting: 0, waitingPerPlayer: 1, ...over });

describe("DRAW YOUR OWN FIGHTER after a match", () => {
  it("is for a player whose library holds only starters and characters saved from others", () => {
    expect(couldDrawFirst({ entries: [], forge: forge() })).toBe(true);
    expect(couldDrawFirst({ entries: [entry({ starter: true }), entry({ id: "gen-2", saved: 5 })], forge: forge() })).toBe(true);
  });

  it("isn't for one who has drawn a character, ready or still being made", () => {
    expect(couldDrawFirst({ entries: [entry({})], forge: forge() })).toBe(false);
    expect(couldDrawFirst({ entries: [entry({ status: "queued", bundleUrl: null })], forge: forge() })).toBe(false);
  });

  it("isn't offered when they couldn't send a drawing, or before the library has loaded", () => {
    expect(couldDrawFirst({ entries: [], forge: forge({ wall: "network" }) })).toBe(false);
    expect(couldDrawFirst({ entries: null, forge: forge() })).toBe(false);
    expect(couldDrawFirst({ entries: [], forge: null })).toBe(false);
  });

  it("is offered while the forge rests: the drawing waits for it", () => {
    expect(couldDrawFirst({ entries: [], forge: forge({ resting: { kind: "offline" } }) })).toBe(true);
  });
});
