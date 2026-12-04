import type { Stage, State } from "../../../shared/types";
import { noise, PAPER } from "../render/paper";
import { VIEW_H, VIEW_W, type Camera } from "../render/camera";
import { onCanvasReset } from "../render/canvasloss";

/**
 * What a forged map's draw module (draw.js) draws with: `export default function make(kit) { … }`. Pulled out of Sky
 * Island's renderer: marker strokes that boil like the fighters' lines, areas colored in with a lighter marker and
 * hatching, traced pieces drawn through any point transform (bend, spin, slide), propeller hubs found from the
 * strokes, flames and wind. Tools, not a frame: a draw module can draw anything the canvas can.
 */
export type Pt = [number, number];
/** A traced or saved stroke: color (a pen name or a hex color), width, points. */
export interface KitStroke { c: string; w: number; p: Pt[] }
/** An area the strokes close off, tagged with how much of each stroke color runs along its edge. */
export interface KitFill { tags: Record<string, number>; p: Pt[] }
export interface KitPiece { rect?: [number, number, number, number]; strokes: KitStroke[]; fills: KitFill[] }

/** The drawing pad's pens by name. */
export const PEN: Record<string, string> = { green: "#329854", brown: "#8b5a2b", tan: "#94745a", black: "#292722", blue: "#287ad4", red: "#e4483f", orange: "#e98a2d", yellow: "#ddb51d", purple: "#7b4fb8" };

/** A pen name or hex color, as a CSS color. */
export const ink = (c: string): string => PEN[c] ?? c;

/** The lighter marker a color is colored in with: the same hue, lighter (`light`, 0–1) and a little less saturated. */
export function wash(c: string, light = 0.84): string {
  const h = ink(c).replace("#", "");
  if (!/^[0-9a-f]{6}$/i.test(h)) throw new Error(`kit.wash: not a hex color: ${c}`);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const hue = d === 0 ? 0 : max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const sat = d === 0 ? 0 : d / (1 - Math.abs(max + min - 1));
  return `hsl(${Math.round(((hue * 60) + 360) % 360)}, ${Math.round(Math.min(1, sat * 0.85) * 100)}%, ${Math.round(light * 100)}%)`;
}

const hatches = new Map<string, CanvasPattern>();
onCanvasReset(() => hatches.clear());
/** Marker coloring-in: faint diagonal strokes of a color, to lay over its wash. */
export function hatch(ctx: CanvasRenderingContext2D, c: string): CanvasPattern {
  const key = ink(c);
  let pat = hatches.get(key);
  if (pat) return pat;
  const tile = document.createElement("canvas");
  tile.width = tile.height = 96;
  const g = tile.getContext("2d");
  if (!g) throw new Error("kit.hatch: Canvas 2D is required");
  g.strokeStyle = key; g.globalAlpha = 0.11; g.lineCap = "round"; g.lineWidth = 9;
  for (let i = -2; i < 5; i++) { g.beginPath(); g.moveTo(i * 30 - 10, 106); g.lineTo(i * 30 + 70, -10); g.stroke(); }
  pat = ctx.createPattern(tile, "repeat") ?? undefined;
  if (!pat) throw new Error("kit.hatch: no pattern");
  hatches.set(key, pat);
  return pat;
}

/** A marker stroke through `p` (smoothed), boiling a touch every `tick` like the fighters' lines. */
export function marker(ctx: CanvasRenderingContext2D, p: Pt[], w: number, color: string, seed: number, tick: number): void {
  if (p.length < 2) return;
  const j = (i: number): Pt => {
    const a = (noise(seed * 131 + i * 17 + tick * 7919) - 0.5) * Math.min(2.2, w * 0.22);
    const b = (noise(seed * 151 + i * 29 + tick * 6007) - 0.5) * Math.min(2.2, w * 0.22);
    return [p[i][0] + a, p[i][1] + b];
  };
  ctx.strokeStyle = ink(color); ctx.lineWidth = w; ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.beginPath();
  const q0 = j(0);
  ctx.moveTo(q0[0], q0[1]);
  for (let i = 1; i < p.length - 1; i++) {
    const a = j(i), b = j(i + 1);
    ctx.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  }
  const last = j(p.length - 1);
  ctx.lineTo(last[0], last[1]);
  ctx.stroke();
}

/** An area colored in: the color's wash, then its hatching. */
export function colorIn(ctx: CanvasRenderingContext2D, p: Pt[], c: string): void {
  ctx.beginPath();
  p.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fillStyle = wash(c); ctx.fill();
  ctx.fillStyle = hatch(ctx, c); ctx.fill();
}

/** The color that runs most of the way around an area. */
export function edgeColor(f: KitFill): string {
  let best = "black", n = -1;
  for (const [k, v] of Object.entries(f.tags)) if (v > n) { best = k; n = v; }
  return best;
}

/**
 * A traced piece: its areas colored in (`colorOf` picks each one's color; by default the color around it), then
 * `between` (anything that goes under its lines), then its strokes; every point through `at`.
 */
export function piece(ctx: CanvasRenderingContext2D, v: KitPiece, at: (p: Pt) => Pt, tick: number, seed: number, opts: { colorOf?: (f: KitFill) => string; between?: () => void } = {}): void {
  for (const f of v.fills) colorIn(ctx, f.p.map(at), (opts.colorOf ?? edgeColor)(f));
  opts.between?.();
  v.strokes.forEach((s, i) => marker(ctx, s.p.map(at), s.w, s.c, seed * 1000 + i, tick));
}

export const shift = (dx: number, dy: number) => (p: Pt): Pt => [p[0] + dx, p[1] + dy];
/** Smooth degree trig for drawing, the shape stage.js's whole-degree helpers take (`{ sin, cos }`). */
export const trig = { sin: (d: number) => Math.sin((d * Math.PI) / 180), cos: (d: number) => Math.cos((d * Math.PI) / 180) };

/**
 * A propeller (or wheel) as drawn: the hub is where its fattest short strokes are, the housing the ring of its thick
 * strokes around it; its thin strokes inside the housing are spokes. `spin` turns a spoke's point about the hub,
 * in the housing's ellipse.
 */
export interface Hub { x: number; y: number; rx: number; ry: number; spoke: number }
const hubs = new WeakMap<KitPiece, Hub>();
export function hubOf(v: KitPiece): Hub {
  let h = hubs.get(v);
  if (h) return h;
  const ws = v.strokes.map((s) => s.w).sort((p, q) => p - q), mid = ws[Math.floor(ws.length / 2)];
  const fat = v.strokes.filter((s) => s.w > mid * 1.3).flatMap((s) => s.p);
  const thick = v.strokes.filter((s) => s.w > mid * 0.75 && s.w <= mid * 1.3).flatMap((s) => s.p);
  if (!fat.length || !thick.length) throw new Error("kit.hubOf: no hub (fat strokes) or housing (thick strokes) in this piece");
  const xs = thick.map((p) => p[0]);
  const cx = fat.reduce((t, p) => t + p[0], 0) / fat.length, cy = fat.reduce((t, p) => t + p[1], 0) / fat.length;
  // the housing is the ring of thick strokes nearest the hub, not an arm reaching off to whatever holds it
  const ring = thick.filter((p) => Math.abs(p[0] - cx) < (Math.max(...xs) - Math.min(...xs)) * 0.45);
  h = { x: cx, y: cy, rx: Math.max(...ring.map((p) => Math.abs(p[0] - cx))), ry: Math.max(...ring.map((p) => Math.abs(p[1] - cy))), spoke: mid * 0.75 };
  hubs.set(v, h);
  return h;
}
export const isSpoke = (s: KitStroke, hub: Hub): boolean => s.w <= hub.spoke && s.p.every((p) => Math.hypot((p[0] - hub.x) / hub.rx, (p[1] - hub.y) / hub.ry) < 1.15);
export function spin(p: Pt, hub: Hub, radians: number): Pt {
  const u = (p[0] - hub.x) / hub.rx, w = (p[1] - hub.y) / hub.ry;
  return [hub.x + (u * Math.cos(radians) - w * Math.sin(radians)) * hub.rx, hub.y + (u * Math.sin(radians) + w * Math.cos(radians)) * hub.ry];
}

/** Flickering marker flames along a line from x1 to x2 at y: something's hot. */
export function flames(ctx: CanvasRenderingContext2D, x1: number, x2: number, y: number, now: number, seed: number, n = 5): void {
  for (let i = 0; i < n; i++) {
    const x = x1 + ((x2 - x1) * (i + 0.5)) / n, h = 26 + Math.sin(now * 0.3 + i * 1.7 + seed) * 9 + (i % 2) * 8;
    const pts: Pt[] = [[x - 12, y + 6], [x - 4, y - h * 0.55], [x - 7, y - h * 0.35], [x + 1, y - h], [x + 6, y - h * 0.4], [x + 3, y - h * 0.55], [x + 12, y + 6]];
    marker(ctx, pts, 4.5, i % 2 ? "orange" : "red", 300 + i + seed * 10, Math.floor(now / 4));
  }
}

/** Wind scribbles streaming from y in direction `dir` (1 down, -1 up) across x1..x2. */
export function wind(ctx: CanvasRenderingContext2D, x1: number, x2: number, y: number, now: number, seed: number, dir: 1 | -1 = 1, length = 260): void {
  ctx.save();
  for (let i = 0; i < 4; i++) {
    const t = ((now * 1.6 + i * 37 + seed * 19) % 150) / 150;
    const x = x1 + ((x2 - x1) * (i + 0.5)) / 4, yy = y + dir * t * length;
    ctx.globalAlpha = 0.55 * (1 - t);
    marker(ctx, [[x, yy], [x + 8, yy + dir * 18], [x - 6, yy + dir * 36], [x + 4, yy + dir * 56]], 3.5, "#7fb0e0", 400 + i, Math.floor(now / 6));
  }
  ctx.restore();
}

/** Platform `i`'s top where it is now, or null when the stage has taken it away. */
export function topNow(state: Pick<State, "platOffsets">, stage: Stage, i: number): Pt[] | null {
  const o = state.platOffsets[i];
  if (!o || o.off) return null;
  const p = stage.platforms[i];
  const pts: Pt[] = p.top ? p.top.map(([x, y]) => [x, y]) : [[p.x1, p.y], [p.x2, p.y]];
  return pts.map(([x, y]) => [x + o.dx, y + o.dy]);
}

/** Everything handed to a draw module. `art`: its bundle's art files by path (JSON parsed, images loaded). */
export interface Kit {
  art: Record<string, unknown>;
  /** What stage.js's make(api) put in `shared`. */
  shared: Record<string, unknown>;
  PAPER: string; VIEW_W: number; VIEW_H: number;
  PEN: typeof PEN;
  ink: typeof ink; wash: typeof wash; hatch: typeof hatch; marker: typeof marker; colorIn: typeof colorIn; edgeColor: typeof edgeColor;
  piece: typeof piece; shift: typeof shift; trig: typeof trig; noise: typeof noise;
  hubOf: typeof hubOf; isSpoke: typeof isSpoke; spin: typeof spin; flames: typeof flames; wind: typeof wind; topNow: typeof topNow;
}

export function makeKit(art: Record<string, unknown>, shared: Record<string, unknown>): Kit {
  return Object.freeze({ art, shared, PAPER, VIEW_W, VIEW_H, PEN, ink, wash, hatch, marker, colorIn, edgeColor, piece, shift, trig, noise, hubOf, isSpoke, spin, flames, wind, topNow });
}

/** What a draw module's make(kit) returns: what to draw behind the camera's view, the stage, and over the fighters. */
export interface MapDrawer {
  backdrop?(ctx: CanvasRenderingContext2D, cam: Camera, state: State, stage: Stage): void;
  stage(ctx: CanvasRenderingContext2D, state: State, stage: Stage): void;
  front?(ctx: CanvasRenderingContext2D, state: State, stage: Stage): void;
}
