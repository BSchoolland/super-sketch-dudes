import { describe, expect, it } from "vitest";
import { Surface, type Op } from "../client/src/draw/surface";
import type { Rect, Rgba } from "../client/src/draw/tile";
import { fillPixels } from "./fixtures/fill-reference";

const PAPER: Rgba = [244, 239, 228, 255], INK = [41, 39, 34] as const;
const RED = "#e4483f", RED_RGB = [228, 72, 63];
const COLORS = ["#e4483f", "#287ad4", "#8b5a2b", "#ddb51d", "#329854"];
const rgbOf = (hex: string) => { const n = parseInt(hex.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };

/** A surface holding `img` (w×h, opaque), clipped to it unless `open`. */
function surfaceOf(img: Uint8ClampedArray<ArrayBuffer>, w: number, h: number, open = false): Surface {
  const s = new Surface(PAPER, PAPER, open ? null : { x: 0, y: 0, w, h });
  s.push(s.picture({ kind: "picture", source: null }, { w, h, data: img }));
  return s;
}
/** A fill tapped just now: refused at the bounds' edge. */
const tap = (s: Surface, x: number, y: number, color: string, bounds: Rect) => s.tapFill({ kind: "fill", x, y, color }, bounds);
/** A kept fill put back: floods what it flooded, edge or not. */
const kept = (s: Surface, x: number, y: number, color: string, bounds: Rect) => s.fill({ kind: "fill", x, y, color }, bounds);
const taken = (r: Op | "leaks" | null): Op => { if (!r || r === "leaks") throw new Error(`the fill was refused: ${r}`); return r; };
const rgb = (s: Surface, x: number, y: number) => s.pixel(x, y).slice(0, 3);
/** The first byte where two pictures differ, or -1 (deep equality on millions of bytes is too slow to report). */
const differs = (a: Uint8ClampedArray, b: Uint8ClampedArray) => { if (a.length !== b.length) return 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return i; return -1; };

/** Paper with an antialiased square ring of ink `width` px wide, centred on the square from c-16 to c+16, on an n×n image. */
function ring(width: number, n = 64, c = 32): Uint8ClampedArray<ArrayBuffer> {
  const img = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const inSquare = Math.max(Math.abs(x + 0.5 - c), Math.abs(y + 0.5 - c));
      const a = Math.min(1, Math.max(0, width / 2 + 0.5 - Math.abs(inSquare - 16)));
      for (let k = 0; k < 3; k++) img[(y * n + x) * 4 + k] = Math.round(INK[k] * a + PAPER[k] * (1 - a));
      img[(y * n + x) * 4 + 3] = 255;
    }
  }
  return img;
}

/** How much ink is in column cx across the ring's top edge, in pixels: each pixel's share of ink against what's beside the line there. */
function ink(s: Surface, inside: readonly number[], cx = 32, c = 32): number {
  let sum = 0;
  for (let y = c - 24; y < c - 8; y++) {
    const bg = y < c - 16 ? PAPER : inside, p = rgb(s, cx, y);
    let dot = 0, len = 0;
    for (let k = 0; k < 3; k++) { const d = INK[k] - bg[k]; dot += (p[k] - bg[k]) * d; len += d * d; }
    sum += Math.min(1, Math.max(0, dot / len));
  }
  return sum;
}

describe("fill", () => {
  const PAD = { x: 0, y: 0, w: 64, h: 64 };

  it.each([3, 5, 10])("keeps a %ipx line's width however often the region beside it is recoloured", (width) => {
    const s = surfaceOf(ring(width), 64, 64);
    const before = ink(s, PAPER);
    expect(before).toBeCloseTo(width, 0);
    for (let i = 0; i < 10; i++) {
      s.push(taken(tap(s, 32, 32, COLORS[i % COLORS.length], PAD)));
      expect(ink(s, rgbOf(COLORS[i % COLORS.length]))).toBeCloseTo(before, 1);
    }
  });

  it("recolours the line's fringe instead of leaving a pale seam", () => {
    const s = surfaceOf(ring(5), 64, 64);
    s.push(taken(tap(s, 32, 32, RED, PAD)));
    for (let y = 16; y < 32; y++) {
      const p = rgb(s, 32, y);
      let dot = 0, len = 0;
      for (let k = 0; k < 3; k++) { const d = INK[k] - RED_RGB[k]; dot += (p[k] - RED_RGB[k]) * d; len += d * d; }
      const t = Math.min(1, Math.max(0, dot / len));
      let miss = 0;
      for (let k = 0; k < 3; k++) miss += (p[k] - RED_RGB[k] - t * (INK[k] - RED_RGB[k])) ** 2;
      expect(miss, `row ${y}: ${p}`).toBeLessThan(3 * 6 * 6);
    }
  });

  it("refuses a fill that reaches the edge, and one in the colour already there", () => {
    const s = surfaceOf(ring(3), 64, 64);
    expect(tap(s, 2, 2, "#ff0000", PAD)).toBe("leaks");
    expect(tap(s, 32, 32, "#f4efe4", PAD)).toBeNull();
  });

  it("puts back a kept fill that ran off the page's edge (a map's from before taps were refused), and leaves no paper in a line's fringe", () => {
    const s = surfaceOf(ring(3), 64, 64, true), page = { x: 0, y: 0, w: 96, h: 64 };
    expect(tap(s, 94, 2, COLORS[1], page)).toBe("leaks");
    s.push(kept(s, 94, 2, COLORS[1], page)!);
    for (const [x, y] of [[32, 14], [80, 10], [95, 63]]) {
      const p = rgb(s, x, y);
      expect(Math.hypot(p[0] - PAPER[0], p[1] - PAPER[1], p[2] - PAPER[2]), `${x},${y}: ${p}`).toBeGreaterThan(60);
    }
    // outside the page is untouched
    expect(rgb(s, 96, 10)).toEqual(PAPER.slice(0, 3));
  });

  it("is the same whatever tiles the region falls across", () => {
    // the ring once inside the first tile, once straddling the corner where four tiles meet
    const a = surfaceOf(ring(4), 64, 64), b = surfaceOf(ring(4, 600, 256), 600, 600);
    a.push(taken(tap(a, 32, 32, RED, PAD)));
    b.push(taken(tap(b, 256, 256, RED, { x: 0, y: 0, w: 600, h: 600 })));
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) expect(rgb(b, x + 224, y + 224), `${x},${y}`).toEqual(rgb(a, x, y));
  });

  it.each([false, true])("paints exactly what the one-canvas fill did (to the edge: %s)", (toEdge) => {
    let seed = 99;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const area = { x: 0, y: 0, w: 600, h: 400 };
    for (let scene = 0; scene < 4; scene++) {
      const s = new Surface(PAPER, PAPER, area);
      for (let i = 0; i < 40; i++) s.push(s.line({ kind: "pen", color: COLORS[i % 5], width: 2 + rnd() * 20, points: Array.from({ length: 10 }, (_, k) => k % 2 ? rnd() * 400 : rnd() * 600) })!);
      for (let f = 0; f < 6; f++) {
        const x = Math.floor(rnd() * 600), y = Math.floor(rnd() * 400), color = COLORS[(f + scene) % 5];
        const before = s.read(area).data, want = fillPixels(before, 600, 400, x, y, rgbOf(color) as [number, number, number], toEdge);
        const r = toEdge ? kept(s, x, y, color, area) : tap(s, x, y, color, area), op = r === "leaks" ? null : r;
        expect(!!op, `scene ${scene} fill ${f}`).toBe(!!want);
        if (!op || !want) continue;
        // a tap let through floods the same when it's put back from a draft
        if (!toEdge) expect(kept(s, x, y, color, area), `scene ${scene} fill ${f}`).toEqual(op);
        for (let j = 0; j < want.h; j++) for (let i = 0; i < want.w; i++) {
          const o = (j * want.w + i) * 4, k = ((want.y + j) * 600 + want.x + i) * 4;
          if (want.data[o + 3]) for (let c = 0; c < 3; c++) before[k + c] = want.data[o + c];
        }
        s.push(op);
        expect(differs(s.read(area).data, before), `scene ${scene} fill ${f}`).toBe(-1);
      }
    }
  });

  it("floods a huge empty page a tile at a time", () => {
    const s = new Surface(PAPER, PAPER), page = { x: -24000, y: -15000, w: 48000, h: 30000 };
    const t = performance.now();
    const op = kept(s, 0, 0, RED, page)!;
    expect(performance.now() - t).toBeLessThan(3000);
    s.push(op);
    expect(rgb(s, -23999, 14999)).toEqual(RED_RGB);
    expect(rgb(s, -24001, 0)).toEqual(PAPER.slice(0, 3));
    // only the tiles the page's edge cuts through hold pixels
    const edgeTiles = 2 * (Math.ceil(48000 / 256) + Math.ceil(30000 / 256)) + 4;
    expect(s.dataBytes).toBeLessThanOrEqual(edgeTiles * 256 * 256 * 4);
  });

  it("refuses a tap on a huge empty page as soon as it touches the edge, without flooding the page first", () => {
    const s = new Surface(PAPER, PAPER), page = { x: -24000, y: -15000, w: 48000, h: 30000 };
    let asked = 0;
    const cell = s["cell"].bind(s);
    s["cell"] = (tx: number, ty: number) => { asked++; return cell(tx, ty); };
    expect(tap(s, 0, 0, RED, page)).toBe("leaks");
    // the page is 188 × 118 tiles; a straight run to its nearest edge is under 100 of them
    expect(asked).toBeLessThan(1000);
    expect(s.ops).toHaveLength(0);
  });
});

describe("surface", () => {
  it("draws a stroke as ink along its path with an antialiased edge, and leaves paper elsewhere", () => {
    const s = new Surface(PAPER, PAPER);
    s.push(s.line({ kind: "pen", color: "#292722", width: 8, points: [10, 32.25, 30, 32.25, 54, 32.25] })!);
    expect(rgb(s, 32, 32)).toEqual([41, 39, 34]);
    expect(rgb(s, 32, 10)).toEqual(PAPER.slice(0, 3));
    const edge = rgb(s, 32, 36)[0];
    expect(edge).toBeGreaterThan(INK[0]);
    expect(edge).toBeLessThan(PAPER[0]);
  });

  it("paints a dot for a single point, and nothing for a line wholly outside its clip", () => {
    const s = new Surface(PAPER, PAPER, { x: 0, y: 0, w: 32, h: 32 });
    s.push(s.line({ kind: "pen", color: "#292722", width: 6, points: [16, 16] })!);
    expect(rgb(s, 16, 16)).toEqual([41, 39, 34]);
    expect(rgb(s, 16, 24)).toEqual(PAPER.slice(0, 3));
    expect(s.line({ kind: "pen", color: "#292722", width: 6, points: [-20, 5, -10, 40] })).toBeNull();
  });

  it("lays a picture over the surface", () => {
    const red = new Uint8ClampedArray(32 * 16 * 4);
    for (let i = 0; i < red.length; i += 4) red.set([200, 0, 0, 255], i);
    const s = new Surface(PAPER, PAPER, { x: 0, y: 0, w: 64, h: 64 });
    s.push(s.picture({ kind: "picture", source: null }, { w: 32, h: 16, data: red }));
    expect(rgb(s, 10, 10)).toEqual([200, 0, 0]);
    expect(rgb(s, 10, 40)).toEqual(PAPER.slice(0, 3));
  });

  it("an eraser on a see-through layer clears it", () => {
    const s = new Surface([0, 0, 0, 0], PAPER);
    s.push(s.line({ kind: "pen", color: RED, width: 10, points: [0, 0, 100, 0] })!);
    expect(s.pixel(50, 0)[3]).toBe(255);
    s.push(s.line({ kind: "eraser", color: RED, width: 20, points: [40, 0, 60, 0] })!);
    expect(s.pixel(50, 0)[3]).toBe(0);
    expect(s.pixel(90, 0)[3]).toBe(255);
  });

  it("undoes and redoes exactly, across tiles, however many times in a row", () => {
    const s = new Surface(PAPER, PAPER), area = { x: -300, y: -300, w: 900, h: 900 };
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const snaps: Uint8ClampedArray[] = [s.read(area).data];
    for (let i = 0; i < 60; i++) {
      const op = i % 6 === 5
        ? kept(s, Math.floor(rnd() * 800 - 250), Math.floor(rnd() * 800 - 250), COLORS[i % 5], area)
        : i === 40 ? s.clear()
        : s.line({ kind: i % 7 === 3 ? "eraser" : "pen", color: COLORS[i % 5], width: 2 + rnd() * 40, points: Array.from({ length: 12 }, () => rnd() * 900 - 300) });
      if (!op) continue;
      s.push(op);
      snaps.push(s.read(area).data);
    }
    const undone = [];
    while (s.ops.length) undone.push(s.pop()!);
    expect(differs(s.read(area).data, snaps[0])).toBe(-1);
    for (let n = 0; n < 3; n++) {
      for (let i = undone.length - 1; i >= 0; i--) s.push(undone[i]);
      expect(differs(s.read(area).data, snaps[snaps.length - 1])).toBe(-1);
      for (let i = 0; i < undone.length; i++) s.pop();
    }
    for (let i = 0; i < snaps.length - 1; i++) {
      s.push(undone[undone.length - 1 - i]);
      expect(differs(s.read(area).data, snaps[i + 1]), `after ${i + 1} marks`).toBe(-1);
    }
  });

  it("gives the same pixels when a tight memory budget makes it drop tiles and rebuild them from checkpoints", () => {
    const roomy = new Surface(PAPER, PAPER), tight = new Surface(PAPER, PAPER, null, 6 * 256 * 256 * 4), area = { x: 0, y: 0, w: 1400, h: 900 };
    let seed = 3;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const steps: (() => void)[] = [];
    for (let i = 0; i < 80; i++) {
      const pts = Array.from({ length: 10 }, (_, k) => (k % 2 ? rnd() * 900 : rnd() * 1400)), w = 2 + rnd() * 30, fx = Math.floor(rnd() * 1400), fy = Math.floor(rnd() * 900);
      steps.push(() => {
        for (const s of [roomy, tight]) {
          if (i % 5 === 4) { const op = kept(s, fx, fy, COLORS[i % 5], area); if (op) s.push(op); }
          else s.push(s.line({ kind: "pen", color: COLORS[i % 5], width: w, points: pts })!);
          if (i % 9 === 8) { const a = s.pop()!, b = s.pop()!; s.push(b); s.push(a); }
        }
      });
    }
    for (const step of steps) step();
    expect(tight.dataBytes).toBeLessThanOrEqual(6 * 256 * 256 * 4 + 256 * 256 * 4);
    expect(differs(tight.read(area).data, roomy.read(area).data)).toBe(-1);
    while (roomy.ops.length > 30) { roomy.pop(); tight.pop(); }
    expect(differs(tight.read(area).data, roomy.read(area).data)).toBe(-1);
  });

  it("reads a picture a level down the same from thumbnails kept through eviction, however its marks were laid down", () => {
    const roomy = new Surface(PAPER, PAPER), tight = new Surface(PAPER, PAPER, null, 6 * 256 * 256 * 4), area = { x: 0, y: 0, w: 2000, h: 1200 };
    tight.thumbLevel = 2;
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 120; i++) {
      const pts = Array.from({ length: 10 }, (_, k) => (k % 2 ? rnd() * 1200 : rnd() * 2000)), w = 2 + rnd() * 30, fx = Math.floor(rnd() * 2000), fy = Math.floor(rnd() * 1200);
      for (const s of [roomy, tight]) {
        const op = i % 6 === 5 ? kept(s, fx, fy, COLORS[i % 5], area) : s.line({ kind: "pen", color: COLORS[i % 5], width: w, points: pts });
        // the first half as a load lays it down: unpainted until looked at
        if (op) s.push(op, i >= 60);
      }
    }
    const quarter = { x: 0, y: 0, w: 500, h: 300 };
    expect(differs(tight.read(quarter, 2).data, roomy.read(quarter, 2).data)).toBe(-1);
    for (let i = 0; i < 20; i++) { roomy.pop(); tight.pop(); }
    expect(differs(tight.read(quarter, 2).data, roomy.read(quarter, 2).data)).toBe(-1);
    expect(tight.dataBytes).toBeLessThanOrEqual(7 * 256 * 256 * 4);
  });

  it("reads a level up as the average of the pixels it covers", () => {
    const s = new Surface(PAPER, PAPER);
    s.push(s.line({ kind: "pen", color: RED, width: 40, points: [0, 100, 1000, 100] })!);
    const half = s.read({ x: 0, y: 0, w: 300, h: 100 }, 1);
    const at = (x: number, y: number) => [...half.data.slice((y * 300 + x) * 4, (y * 300 + x) * 4 + 3)];
    expect(at(100, 50)).toEqual(RED_RGB);
    expect(at(100, 5)).toEqual(PAPER.slice(0, 3));
  });
});
