import { describe, expect, it, vi } from "vitest";
import type { PointerStroke } from "../client/src/input/pointer";

const listeners: ((e: PointerStroke) => void)[] = [];
vi.mock("../client/src/input/pointer", () => ({ onPointer: (l: (e: PointerStroke) => void) => { listeners.push(l); return () => {}; } }));
const { DrawPad, PAD_PX } = await import("../client/src/screens/pad");

const RECT = { x: 0, y: 0, w: PAD_PX, h: PAD_PX };
let strokeId = 0;
function stroke(points: [number, number][]): void {
  const id = ++strokeId, at = (i: number) => [{ x: points[i][0], y: points[i][1] }];
  for (const l of listeners) l({ id, phase: "down", points: at(0) } as PointerStroke);
  for (let i = 1; i < points.length; i++) for (const l of listeners) l({ id, phase: i === points.length - 1 ? "up" : "move", points: at(i) } as PointerStroke);
}

describe("a character draft", () => {
  it("puts the drawing back exactly: lines, a fill inside them, a picture, and what undo takes back", async () => {
    const pad = new DrawPad(RECT);
    pad.attach();
    const w = 32, h = 32, data = new Uint8ClampedArray(w * h * 4).map((_, i) => (i % 4 === 3 ? 255 : (i * 7) % 256));
    pad.startFrom({ w, h, data }, "gen-1");
    pad.tool = { kind: "pen", color: "#e4483f" };
    stroke([[200, 200], [560, 200], [560, 560], [200, 560], [200, 200]]);
    pad.tool = { kind: "fill", color: "#287ad4" };
    for (const l of listeners) l({ id: ++strokeId, phase: "down", points: [{ x: 380, y: 380 }] } as PointerStroke);
    pad.tool = { kind: "pen", color: "#292722" };
    stroke([[100, 700], [700, 650]]);
    const kept = JSON.parse(JSON.stringify(await pad.saved()));
    expect(kept.map((m: { kind: string }) => m.kind)).toEqual(["picture", "pen", "fill", "pen"]);
    pad.detach();

    const back = new DrawPad(RECT);
    await back.restore(kept);
    expect(await back.toPng()).toBe(await pad.toPng());
    back.undo();
    pad.undo();
    expect(await back.toPng()).toBe(await pad.toPng());
  });

  it("only puts a draft on a blank pad", async () => {
    const pad = new DrawPad(RECT);
    pad.startFrom({ w: 1, h: 1, data: new Uint8ClampedArray([0, 0, 0, 255]) }, null);
    await expect(pad.restore([])).rejects.toThrow("blank pad");
  });
});
