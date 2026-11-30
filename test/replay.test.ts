import { describe, expect, it } from "vitest";
import { InputPlayer, InputRecorder, replayProblem } from "../shared/replay";
import type { InputFrame } from "../shared/input";

const input = (x: number, b = 0): InputFrame => ({ x, y: 0, cx: 0, cy: 0, b });
const head = { trace: "l-abc", build: "dev", config: { stage: "proving" as const, seed: 1, players: [{ fighter: "a" }, { fighter: "b", cpu: 3 }] }, bundles: ["/a", "/b"], names: ["Tess", null], hash: 5 };

describe("replay", () => {
  it("records frames as runs and plays them back frame for frame", () => {
    const frames = [[input(0), input(0)], [input(0), input(0)], [input(50, 1), input(0)], [input(50, 1), input(-20)], [input(0), input(-20)]];
    const rec = new InputRecorder(2);
    frames.forEach((f) => rec.add(f));
    const replay = rec.replay(head);
    expect(replay.inputs[0]).toEqual([2, 0, 0, 0, 0, 0, 2, 50, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0]);
    expect(replayProblem(replay)).toBeNull();
    const player = new InputPlayer(replay);
    const back: InputFrame[][] = [];
    for (let f = player.next(); f; f = player.next()) back.push(f);
    expect(back).toEqual(frames);
  });

  it("refuses a replay whose runs don't cover its frames", () => {
    const rec = new InputRecorder(2);
    rec.add([input(0), input(0)]);
    const replay = rec.replay(head);
    expect(replayProblem({ ...replay, frames: 2 })).toMatch(/cover 1 of 2/);
    expect(replayProblem({ ...replay, trace: "../../etc" })).toBe("bad trace");
  });
});
