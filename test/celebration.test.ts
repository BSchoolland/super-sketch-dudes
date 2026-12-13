import { describe, expect, it } from "vitest";
import { CLIP_FADE, LENGTH, celebrantsOf, celebrationLength, clipPlan, inkColour } from "../client/src/render/celebration-plan";

type Who = Parameters<typeof celebrantsOf>[0];
const ended = (winner: number, teams: boolean, fighters: { team: number; stocks: number }[]): Who =>
  ({ winner, rules: { teams } as Who["rules"], fighters: fighters.map((f, slot) => ({ ...f, slot })) as unknown as Who["fighters"] });

describe("the win celebration", () => {
  it("celebrates the winner alone, nobody on a draw", () => {
    expect(celebrantsOf(ended(1, false, [{ team: 0, stocks: 0 }, { team: 1, stocks: 2 }]))).toEqual({ slots: [1], voice: 1, team: null });
    expect(celebrantsOf(ended(-1, false, [{ team: 0, stocks: 1 }, { team: 1, stocks: 1 }]))).toBeNull();
  });

  it("brings the whole winning team on, voiced by whoever has the most stocks left", () => {
    const st = ended(1, true, [{ team: 1, stocks: 0 }, { team: 0, stocks: 0 }, { team: 1, stocks: 2 }, { team: 0, stocks: 0 }]);
    expect(celebrantsOf(st)).toEqual({ slots: [0, 2], voice: 2, team: 1 });
    // a tie goes to the first slot
    expect(celebrantsOf(ended(0, true, [{ team: 0, stocks: 1 }, { team: 0, stocks: 1 }, { team: 1, stocks: 0 }]))?.voice).toBe(0);
  });

  it("runs 6 s, stretching to 8 s for a long win clip", () => {
    expect(celebrationLength(null)).toBe(LENGTH.min);
    expect(celebrationLength(1.2)).toBe(LENGTH.min);
    expect(celebrationLength(6.5)).toBeCloseTo(7.1);
    expect(celebrationLength(30)).toBe(LENGTH.max);
  });

  it("fades a long clip out over its last stretch, and cuts one that outruns the celebration", () => {
    // the beehive's 5.2 s win clip: whole, fading from 3.9 s
    expect(clipPlan(5.232, 0, 6)).toEqual({ stop: 5.232, fadeFrom: 5.232 - CLIP_FADE });
    // a 20 s clip stops with the celebration, faded
    expect(clipPlan(20, 0, 8)).toEqual({ stop: 8, fadeFrom: 8 - CLIP_FADE });
    // a taunt starting 1.05 s in stops 1.05 s sooner
    expect(clipPlan(20, 1.05, 8).stop).toBeCloseTo(6.95);
    // a short stinger plays as it is
    expect(clipPlan(1.1, 1.05, 6)).toEqual({ stop: 1.1, fadeFrom: null });
  });

  it("takes the ring's colour from the drawing's colour, not its ink or paper", () => {
    const px = (...rgba: number[][]) => rgba.flat();
    expect(inkColour(px([230, 185, 35, 255], [20, 20, 20, 255], [250, 250, 245, 255], [230, 185, 35, 255]))).toBe("rgb(230,185,35)");
    // faint (half-transparent) colour doesn't count
    expect(inkColour(px([20, 20, 20, 255], [200, 30, 30, 120]))).toBeNull();
  });
});
