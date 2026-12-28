import { describe, expect, it } from "vitest";
import { HINT_MOVE_MAX, parseHint, playerSaid } from "../shared/account";

describe("what a player types about a drawing", () => {
  it("keeps the words on each special, one line each and capped, and drops empty or unknown ones", () => {
    const hint = parseHint({ name: "zap", moves: { special: "  shoots\na bolt ", up: "   ", side: "x".repeat(HINT_MOVE_MAX + 50), taunt: "dances", down: 7 } });
    expect(hint).toEqual({ name: "ZAP", description: "", moves: { special: "shoots a bolt", side: "x".repeat(HINT_MOVE_MAX), down: "7" } });
  });

  it("is null when nothing was typed, and has no moves when none were", () => {
    expect(parseHint({ moves: { special: " " } })).toBeNull();
    expect(parseHint({ moves: "special" })).toBeNull();
    expect(parseHint({ description: "a tank" })).toEqual({ name: "", description: "a tank" });
  });

  it("reaches the generator as one sentence a move, in the moves' order", () => {
    const hint = parseHint({ name: "zap", description: "a robot", moves: { down: "a shield", special: "a bolt" } })!;
    expect(playerSaid(hint, "says")).toBe('The player named it "ZAP". The player says: "a robot". About its special, the player says: "a bolt". About its down special, the player says: "a shield".');
    expect(playerSaid({ name: "", description: "" }, "said")).toBe("");
  });
});
