import { describe, expect, it } from "vitest";
import type { ServerMessage } from "../shared/protocol";
import { MatchRelay } from "../server/relay";

/** The match relay by itself: what each slot was sent. */
function started(players: number): { relay: MatchRelay; sent: ServerMessage[][] } {
  const sent: ServerMessage[][] = Array.from({ length: players }, () => []);
  const relay = new MatchRelay(players, (slot, message) => sent[slot].push(message));
  for (let slot = 0; slot < players; slot++) relay.loaded(slot, true);
  return { relay, sent };
}
const inputs = (from: number, to: number) => ({ t: "inputs" as const, frame: to, inputs: Array.from({ length: to - from + 1 }, (_, i) => [from + i, 0, 0, 0, 0]) });

describe("a player whose link was replaced", () => {
  it("hears the go they missed", () => {
    const { relay } = started(2);
    expect(relay.catchUp(1, [0, 0])).toEqual([{ t: "go" }]);
  });

  it("hears nothing of a go before there was one", () => {
    const relay = new MatchRelay(2, () => {});
    relay.loaded(0, true);
    expect(relay.catchUp(0, [0, 0])).toEqual([]);
  });

  it("hears that someone left even when they already have every input of theirs", () => {
    const { relay } = started(3);
    relay.inputs(2, inputs(1, 40));
    relay.leave(2, 12);
    expect(relay.catchUp(0, [0, 0, 40])).toContainEqual({ t: "left", id: 12, slot: 2, duringMatch: true, frame: 40 });
  });
});

describe("the go", () => {
  it("comes once everyone still in the match has loaded", () => {
    const sent: ServerMessage[] = [];
    const relay = new MatchRelay(3, (slot, message) => { if (slot === 0) sent.push(message); });
    expect(relay.loaded(0, true)).toBe(false);
    expect(relay.loaded(1, true)).toBe(false);
    relay.leave(2, 9);
    expect(relay.afterLeave()).toBe(true);
    expect(sent.map((m) => m.t)).toEqual(["left", "go"]);
  });
});
