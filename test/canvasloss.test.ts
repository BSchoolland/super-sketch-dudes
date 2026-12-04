import { describe, expect, it } from "vitest";
import { canvasEpoch, onCanvasReset, resetCanvases, watchCanvasLoss } from "../client/src/render/canvasloss";

describe("canvas loss", () => {
  it("resets every registered cache and moves the epoch when the watched canvas is restored", () => {
    const canvas = new EventTarget();
    const ran: string[] = [];
    onCanvasReset(() => ran.push("paper"));
    onCanvasReset(() => ran.push("sprites"));
    const stop = watchCanvasLoss(canvas);
    const before = canvasEpoch();
    canvas.dispatchEvent(new Event("contextlost"));
    expect(ran).toEqual([]);
    canvas.dispatchEvent(new Event("contextrestored"));
    expect(ran).toEqual(["paper", "sprites"]);
    expect(canvasEpoch()).toBe(before + 1);
    stop();
    canvas.dispatchEvent(new Event("contextrestored"));
    expect(ran).toEqual(["paper", "sprites"]);
    expect(canvasEpoch()).toBe(before + 1);
  });

  it("runs the rest when one reset throws, then throws what failed", () => {
    const ran: string[] = [];
    onCanvasReset(() => { throw new Error("hatch tile"); });
    onCanvasReset(() => ran.push("hud"));
    expect(() => resetCanvases()).toThrow("hatch tile");
    expect(ran).toEqual(["hud"]);
    onCanvasReset(() => { throw new Error("stage art"); });
    let thrown: unknown;
    try { resetCanvases(); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(AggregateError);
    expect((thrown as AggregateError).errors.map((e: Error) => e.message)).toEqual(["hatch tile", "stage art"]);
    expect(ran).toEqual(["hud", "hud"]);
  });
});
