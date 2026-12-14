import { describe, expect, it } from "vitest";
import { placings } from "../client/src/screens/placings";

type St = Parameters<typeof placings>[0];
const ended = (winner: number, teams: boolean, fighters: { stocks?: number; percent?: number; outFrame?: number; team?: number }[]): St =>
  ({ winner, rules: { teams } as St["rules"], fighters: fighters.map((f, slot) => ({ stocks: 0, percent: 0, outFrame: -1, team: 0, ...f, slot })) as unknown as St["fighters"] });

describe("the result screen's placings", () => {
  it("puts the winner first, then whoever was knocked out last", () => {
    const st = ended(2, false, [{ outFrame: 900 }, { outFrame: 300 }, { stocks: 2 }, { outFrame: 1200 }]);
    expect(placings(st)).toEqual([{ slot: 2, place: 1 }, { slot: 3, place: 2 }, { slot: 0, place: 3 }, { slot: 1, place: 4 }]);
  });

  it("ranks a timed match's survivors by stocks, then damage, above anyone knocked out", () => {
    const st = ended(1, false, [{ stocks: 1, percent: 80 }, { stocks: 2, percent: 120 }, { outFrame: 500 }, { stocks: 1, percent: 20 }]);
    expect(placings(st).map((p) => p.slot)).toEqual([1, 3, 0, 2]);
  });

  it("gives a tie one place, and the next place after both", () => {
    const st = ended(0, false, [{ stocks: 1 }, { outFrame: 400 }, { outFrame: 400 }, { outFrame: 100 }]);
    expect(placings(st).map((p) => p.place)).toEqual([1, 2, 2, 4]);
  });

  it("shares first on a draw", () => {
    expect(placings(ended(-1, false, [{ outFrame: 700 }, { outFrame: 700 }])).map((p) => p.place)).toEqual([1, 1]);
  });

  it("places a team as one: the winners first, the other team second, each side's last one standing leading it", () => {
    const st = ended(1, true, [{ team: 0, outFrame: 800 }, { team: 1, outFrame: 300 }, { team: 0, outFrame: 200 }, { team: 1, stocks: 1 }]);
    expect(placings(st)).toEqual([{ slot: 3, place: 1 }, { slot: 1, place: 1 }, { slot: 0, place: 2 }, { slot: 2, place: 2 }]);
  });
});
