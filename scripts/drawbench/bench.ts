// The map pad under load, in a browser. scripts/drawbench.mjs builds it against either checkout's pad.
import { MapPad } from "../../client/src/mapgen/pad";

// reaches the pad's private pointer handler, as a real pointer would
type Pad = Record<string, any>;
const RECT = { x: 40, y: 110, w: 1440, h: 900 };
const COLORS = ["#292722", "#e4483f", "#e98a2d", "#ddb51d", "#329854", "#287ad4", "#8b5a2b", "#7b4fb8"];

let seed = 12345;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

/** A wandering line of n points inside w×h, from (x, y) or anywhere. */
function scribble(w: number, h: number, x = rnd() * w, y = rnd() * h, n = 24): number[] {
  let a = rnd() * 6.28;
  const p: number[] = [];
  for (let i = 0; i < n; i++) {
    a += (rnd() - 0.5) * 0.8;
    x = Math.max(0, Math.min(w - 1, x + Math.cos(a) * 8)); y = Math.max(0, Math.min(h - 1, y + Math.sin(a) * 8));
    p.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10);
  }
  return p;
}

/**
 * A drawing as people make one: things drawn in clusters (on a big page, islands with open sky between), each a
 * closed shape coloured in plus loose lines, and a few fills of the open background.
 */
function marks(w: number, h: number, strokes: number, fills: number, background = 4) {
  const out: any[] = [], spots = Math.max(1, Math.round((w * h) / (2400 * 2400)));
  const centres = Array.from({ length: spots }, () => [rnd() * w, rnd() * h]);
  const reach = Math.min(w, h, 2400) / 2;
  const shapes = Math.max(0, fills - background), loose = strokes - shapes;
  for (let i = 0; i < strokes; i++) {
    const [cx, cy] = centres[i % spots], x = Math.max(150, Math.min(w - 150, cx + (rnd() - 0.5) * 2 * reach)), y = Math.max(150, Math.min(h - 150, cy + (rnd() - 0.5) * 2 * reach));
    if (i < shapes) {
      const r = 15 + rnd() * 100, p: number[] = [];
      for (let k = 0; k <= 40; k++) p.push(Math.round((x + Math.cos(k / 40 * 6.283) * r) * 10) / 10, Math.round((y + Math.sin(k / 40 * 6.283) * r) * 10) / 10);
      p.push(p[2], p[3]);
      out.push({ kind: "pen", color: COLORS[0], width: [4, 7, 11][i % 3], points: p });
      out.push({ kind: "fill", x: Math.floor(x), y: Math.floor(y), color: COLORS[1 + (i % 7)] });
    } else out.push({ kind: "pen", color: COLORS[i % 8], width: [2, 4, 7, 11, 16, 22][i % 6], points: scribble(w, h, x, y) });
    if (loose > 0 && i === strokes - 1) for (let k = 0; k < background; k++) out.push({ kind: "fill", x: Math.floor(rnd() * w), y: Math.floor(rnd() * h), color: COLORS[2 + k] });
  }
  return out;
}

const ms = (t: number) => Math.round((performance.now() - t) * 10) / 10;
const heap = () => Math.round(((performance as any).memory?.usedJSHeapSize ?? 0) / 2 ** 20);
const pct = (a: number[], q: number) => { const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 10) / 10; };

const canvas = document.createElement("canvas");
canvas.width = 1920; canvas.height = 1080;
document.body.append(canvas);
const ctx = canvas.getContext("2d")!;
/** One frame, with the pixels forced out (a readback of one pixel waits for the drawing). */
function frame(pad: Pad): number {
  const t = performance.now();
  ctx.clearRect(0, 0, 1920, 1080);
  pad.draw(ctx);
  ctx.getImageData(0, 0, 1, 1);
  return performance.now() - t;
}
function frames(pad: Pad, n: number) { const f: number[] = []; for (let i = 0; i < n; i++) f.push(frame(pad)); return { p50: pct(f, 0.5), max: pct(f, 1) }; }

/** Draws on the pad the way a pointer would, in surface pixels. */
function penStroke(pad: Pad, pts: number[]) {
  const v = (i: number) => pad.toView(pts[i], pts[i + 1]);
  pad.pointer({ id: 1, phase: "down", points: [v(0)] });
  for (let i = 2; i < pts.length; i += 2) pad.pointer({ id: 1, phase: "move", points: [v(i)] });
  pad.pointer({ id: 1, phase: "up", points: [v(pts.length - 2)] });
}
function tapFill(pad: Pad, x: number, y: number) {
  pad.tool = "fill";
  const p = pad.toView(x, y);
  pad.pointer({ id: 2, phase: "down", points: [p] });
  pad.pointer({ id: 2, phase: "up", points: [p] });
  pad.tool = "pen";
}

export async function run(o: { w: number; h: number; load: number; loadFills: number; strokes: number; fills: number; undos: number; background?: number }) {
  const r: Record<string, unknown> = { page: `${o.w}x${o.h}` };
  const pad = new MapPad(RECT) as unknown as Pad;
  let t = performance.now();
  const m = marks(o.w, o.h, o.load, o.loadFills, o.background ?? 4);
  t = performance.now();
  pad.load({ version: 1, size: [o.w, o.h], layers: { drawing: m, markup: [] }, texts: [] });
  r.loadMs = ms(t); r.loaded = `${o.load} strokes + ${o.loadFills} fills`;
  r.fitFirstFrameMs = Math.round(frame(pad)); r.fitFrames = frames(pad, 20);
  // frames' spare time brings every tile's thumbnail up to date
  t = performance.now(); let n0 = 0;
  for (const s of Object.values(pad.surfaces ?? {}) as any[]) while (s.unsettled.size) { frame(pad); n0++; }
  r.settled = { ms: ms(t), frames: n0 };
  pad.zoomAt(o.w / 1600);
  r.zoom1Frames = frames(pad, 20);
  // live drawing where the view is
  const vis = (pts: number[]) => { const c = pad.toPad(RECT.x + RECT.w / 2, RECT.y + RECT.h / 2); return pts.map((v, i) => v + (i % 2 ? c.y - 450 : c.x - 720)); };
  const sTimes: number[] = [];
  for (let i = 0; i < o.strokes; i++) { const p = vis(scribble(1440, 900)); t = performance.now(); penStroke(pad, p); frame(pad); sTimes.push(performance.now() - t); }
  r.strokeMs = { p50: pct(sTimes, 0.5), max: pct(sTimes, 1) };
  const fTimes: number[] = [];
  for (let i = 0; i < o.fills; i++) { const c = pad.toPad(RECT.x + rnd() * RECT.w, RECT.y + rnd() * RECT.h); t = performance.now(); tapFill(pad, Math.floor(c.x), Math.floor(c.y)); frame(pad); fTimes.push(performance.now() - t); }
  r.fillMs = { p50: pct(fTimes, 0.5), max: pct(fTimes, 1) };
  const n = Math.min(o.undos, o.strokes + o.fills);
  t = performance.now(); for (let i = 0; i < n; i++) pad.undo(); r[`undo×${n}Ms`] = ms(t);
  r.frameAfterUndosMs = Math.round(frame(pad));
  t = performance.now(); for (let i = 0; i < n; i++) pad.redo(); r[`redo×${n}Ms`] = ms(t);
  r.frameAfterRedosMs = Math.round(frame(pad));
  const reps = o.undos >= 20 ? 60 : 0, k = Math.min(20, n);
  t = performance.now(); for (let i = 0; i < (reps ? 200 : 2); i++) { pad.undo(); pad.redo(); } r[`undo+redo×${reps ? 200 : 2} (no frames)Ms`] = ms(t);
  const ur: number[] = [];
  for (let i = 0; i < Math.max(1, reps); i++) { t = performance.now(); for (let j = 0; j < k; j++) pad.undo(); frame(pad); for (let j = 0; j < k; j++) pad.redo(); frame(pad); ur.push(performance.now() - t); }
  r[`${k} undos+frame+${k} redos+frame`] = { p50: pct(ur, 0.5), max: pct(ur, 1) };
  pad.fit();
  r.fitFramesAfter = frames(pad, 10);
  t = performance.now(); const png = await pad.drawingPng(); r.drawingPngMs = ms(t); r.drawingPngKB = Math.round(png.length * 0.75 / 1000);
  r.heapMB = heap();
  return r;
}
/** Fill taps on a blank page of each size, where every region reaches the edge: what one costs (refused, or flooded on a pad that allows it). */
export function edgeTaps(sizes: [number, number][], taps: number) {
  const out: Record<string, unknown> = {};
  for (const [w, h] of sizes) {
    const pad = new MapPad(RECT) as unknown as Pad;
    pad.load({ version: 1, size: [w, h], layers: { drawing: [], markup: [] }, texts: [] });
    const times: number[] = [];
    for (let i = 0; i < taps; i++) {
      const c = pad.toPad(RECT.x + rnd() * RECT.w, RECT.y + rnd() * RECT.h), t = performance.now();
      tapFill(pad, Math.floor(c.x), Math.floor(c.y));
      times.push(performance.now() - t);
      // each tap on a blank page: undo a fill a pad let through
      if (pad.canUndo) pad.undo();
    }
    out[`${w}x${h}`] = { p50: pct(times, 0.5), max: pct(times, 1) };
  }
  return out;
}

(window as any).bench = run;
(window as any).edgeTaps = edgeTaps;
