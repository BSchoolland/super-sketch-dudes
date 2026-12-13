import { describe, expect, it, vi } from "vitest";
import type { GeneratorStanding, LibraryEntry } from "../shared/account";

vi.hoisted(() => { (globalThis as Record<string, unknown>).__BUILD__ = "test"; });
const { couldDrawFirst } = await import("../client/src/fighters");

const entry = (over: Partial<LibraryEntry>): LibraryEntry => ({ id: "gen-1", owner: "p1", status: "ready", stage: "", error: null, name: "GRUG", tagline: null, description: null, drawingUrl: "", bundleUrl: "/b.json", sheetUrl: null, createdAt: 1, origin: "creator", public: true, ...over });
const standing = (over: Partial<GeneratorStanding> = {}): GeneratorStanding => ({ kind: "guest", left: 1, wall: null, moreAt: null, resting: null, waiting: 0, waitingPerPlayer: 1, bonus: 0, gift: null, ...over });

describe("DRAW YOUR OWN FIGHTER after a match", () => {
  it("is for a player whose library holds only starters and characters saved from others", () => {
    expect(couldDrawFirst({ entries: [], standing: standing() })).toBe(true);
    expect(couldDrawFirst({ entries: [entry({ starter: true }), entry({ id: "gen-2", saved: 5 })], standing: standing() })).toBe(true);
  });

  it("isn't for one who has drawn a character, ready or still being made", () => {
    expect(couldDrawFirst({ entries: [entry({})], standing: standing() })).toBe(false);
    expect(couldDrawFirst({ entries: [entry({ status: "queued", bundleUrl: null })], standing: standing() })).toBe(false);
  });

  it("isn't offered when they couldn't send a drawing, or before the library has loaded", () => {
    expect(couldDrawFirst({ entries: [], standing: standing({ wall: "network" }) })).toBe(false);
    expect(couldDrawFirst({ entries: null, standing: standing() })).toBe(false);
    expect(couldDrawFirst({ entries: [], standing: null })).toBe(false);
  });

  it("is offered while the character generator rests: the drawing waits for it", () => {
    expect(couldDrawFirst({ entries: [], standing: standing({ resting: { kind: "offline" } }) })).toBe(true);
  });
});
