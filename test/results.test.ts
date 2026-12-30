import { beforeEach, describe, expect, it, vi } from "vitest";

const screen = vi.hoisted(() => ({ scale: 1 }));
vi.mock("../client/src/screens/ui", () => ({ label: vi.fn(), title: vi.fn(), grow: (size: number, css: number) => (screen.scale < 0.5 ? Math.max(size, css / screen.scale) : size) }));
vi.mock("../client/src/render/sprite", () => ({ cellImages: vi.fn() }));
vi.mock("../client/src/render/celebration", () => ({ reducedMotion: vi.fn(), winDrawings: vi.fn() }));
vi.mock("../client/src/render/paper", () => ({ FONT: "", INK: "", PENCIL: "", inkLine: vi.fn(), noise: vi.fn(), paperCard: vi.fn() }));
import { resultColumns, restLayout } from "../client/src/screens/results";

const four = [1, 2, 3, 4].map((place, slot) => ({ slot, place }));

describe("the losers' result cards", () => {
  beforeEach(() => { screen.scale = 1; });

  it("step down like a podium on a big screen", () => {
    expect(resultColumns(four, true, 890).map((c) => c.y)).toEqual([40, 150, 195, 240]);
  });

  it("all keep room for their drawing on a short phone, where the text is grown", () => {
    screen.scale = 320 / 1080;
    for (const c of resultColumns(four, true, 750).slice(1)) expect(restLayout(c).drawing.h).toBeGreaterThanOrEqual(130);
  });
});
