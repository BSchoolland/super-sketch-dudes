import { T, TT, keyOf, pack, unpack, type Rect, type Rgba } from "./tile";

/** How far (summed RGB) a pixel can be from the tapped one and still fill: soaks up a line's antialiased fringe. */
const FILL_TOLERANCE = 96;
/** The fill reaches this far past its region to recolor the line's fringe instead of leaving a pale seam. */
const FILL_GROW = 2;
/** How far (squared RGB) a pixel can be from a blend of two colours and still count as one. */
const BLEND_MISS = 3 * 12 * 12;

/** What a fill leaves on one tile: all of it one colour (packed RGBA), or runs of [start pixel, length, packed RGBA]. */
export type FillResult = number | Uint32Array;

/** A tile's pixels as the fill reads them: RGBA bytes, or one colour throughout. */
export interface Cell { data: Uint8ClampedArray | null; solid: number }

/** Flood state for one tile. Its pixels aren't kept: they're asked for again when needed, so a page-wide fill holds little. */
interface Spot {
  tx: number; ty: number;
  /** One colour throughout (as seen over paper), or null for a tile of pixels. */
  solid: [number, number, number] | null;
  /** The region's pixels, one bit each (a tile of pixels only). */
  bits: Uint32Array | null;
  /** The region row by row: [x0, x1, x0, x1, …] inclusive, or undefined for a row it isn't in. */
  rows: (number[] | undefined)[] | null;
  /** All of a one-colour tile (within the bounds) is in the region. */
  full: boolean;
  any: boolean;
  /** The bounds, in this tile's own pixels (inclusive). */
  x0: number; y0: number; x1: number; y1: number;
  /** Where in the tile the region is (inclusive; empty while bx0 > bx1). */
  bx0: number; by0: number; bx1: number; by1: number;
}

/** Sides of a tile, for a neighbour flooded all along the shared edge. */
const LEFT = 1, RIGHT = 2, UP = 4, DOWN = 8;

/**
 * Flood fills from (sx, sy) in `rgb` within `bounds`: null when the region is already that colour, "leaks" (as soon as
 * it touches it, before flooding the rest) when it reaches the bounds' edge unless `toEdge`.
 *
 * A pixel near the region is a blend of the tapped colour and the line beside it. Only the tapped colour's share is
 * swapped for the new one, so ink stays ink and a line keeps its width however many times its neighbour is recoloured.
 *
 * It works tile by tile, a row's span at a time: a one-colour tile is taken whole, so a big empty page costs a step
 * per tile, and in a tile of pixels the blend sums run only along the region's edge. `cell` hands back a tile's
 * pixels; a see-through one (unless `opaque` says none is) is read over `paper`.
 */
export function flood(cell: (tx: number, ty: number) => Cell, sx: number, sy: number, rgb: Rgba, bounds: Rect, toEdge: boolean, paper: Rgba, opaque: boolean): Map<number, FillResult> | "leaks" | null {
  const B = bounds;
  if (sx < B.x || sy < B.y || sx >= B.x + B.w || sy >= B.y + B.h) return null;
  const inB = (tx: number, ty: number) => tx * T < B.x + B.w && (tx + 1) * T > B.x && ty * T < B.y + B.h && (ty + 1) * T > B.y;
  const spots = new Map<number, Spot>();
  /** A tile's pixels as seen over paper, as RGBA words. */
  const words = (tx: number, ty: number): Uint32Array => {
    const raw = cell(tx, ty).data!, d = opaque ? raw : overPaper(raw, paper);
    return new Uint32Array(d.buffer, d.byteOffset, TT);
  };
  const spot = (tx: number, ty: number): Spot => {
    const key = keyOf(tx, ty);
    let s = spots.get(key);
    if (s) return s;
    const c = cell(tx, ty), ox = tx * T, oy = ty * T;
    s = {
      tx, ty, solid: c.data ? null : flat(unpack(c.solid), paper), bits: null, rows: null, full: false, any: false,
      x0: Math.max(0, B.x - ox), y0: Math.max(0, B.y - oy), x1: Math.min(T - 1, B.x + B.w - 1 - ox), y1: Math.min(T - 1, B.y + B.h - 1 - oy),
      bx0: T, by0: T, bx1: -1, by1: -1,
    };
    spots.set(key, s);
    return s;
  };

  const first = spot(Math.floor(sx / T), Math.floor(sy / T));
  const si = (sy - first.ty * T) * T + (sx - first.tx * T);
  let s: [number, number, number];
  if (first.solid) s = first.solid;
  else { const w = words(first.tx, first.ty)[si]; s = [w & 255, (w >>> 8) & 255, (w >>> 16) & 255]; }
  if (Math.abs(s[0] - rgb[0]) + Math.abs(s[1] - rgb[1]) + Math.abs(s[2] - rgb[2]) < 8) return null;
  const sWord = wordOf(s);
  const near = (w: number) => {
    if (w === sWord) return true;
    const r = (w & 255) - s[0], g = ((w >>> 8) & 255) - s[1], b = ((w >>> 16) & 255) - s[2];
    return (r < 0 ? -r : r) + (g < 0 ? -g : g) + (b < 0 ? -b : b) <= FILL_TOLERANCE;
  };

  // the flood: tiles waiting with the stretches of rows (or whole sides) it reached them by
  const waiting = new Map<number, { sides: number; at: number[] }>();
  const queue: number[] = [];
  const reach = (tx: number, ty: number, sides: number, y = -1, xa = 0, xb = 0) => {
    const key = keyOf(tx, ty);
    let w = waiting.get(key);
    if (!w) { w = { sides: 0, at: [] }; waiting.set(key, w); queue.push(key); }
    w.sides |= sides;
    if (y >= 0) w.at.push(y, xa, xb);
  };
  reach(first.tx, first.ty, 0, si >> 8, si & (T - 1), si & (T - 1));
  const onEdgeX = (gx: number) => gx === B.x || gx === B.x + B.w - 1, onEdgeY = (gy: number) => gy === B.y || gy === B.y + B.h - 1;

  while (queue.length) {
    const key = queue.pop()!, w = waiting.get(key)!;
    waiting.delete(key);
    const t = spot(Math.floor(key / 0x10000) - 0x8000, (key % 0x10000) - 0x8000), ox = t.tx * T, oy = t.ty * T;
    const leftOut = ox > B.x, rightOut = ox + T < B.x + B.w, upOut = oy > B.y, downOut = oy + T < B.y + B.h;
    if (t.solid) {
      if (t.full || !near(wordOf(t.solid))) continue;
      t.full = t.any = true;
      t.bx0 = t.x0; t.by0 = t.y0; t.bx1 = t.x1; t.by1 = t.y1;
      if (!toEdge && (onEdgeX(ox + t.x0) || onEdgeX(ox + t.x1) || onEdgeY(oy + t.y0) || onEdgeY(oy + t.y1))) return "leaks";
      if (t.x0 === 0 && leftOut) reach(t.tx - 1, t.ty, RIGHT);
      if (t.x1 === T - 1 && rightOut) reach(t.tx + 1, t.ty, LEFT);
      if (t.y0 === 0 && upOut) reach(t.tx, t.ty - 1, DOWN);
      if (t.y1 === T - 1 && downOut) reach(t.tx, t.ty + 1, UP);
      continue;
    }
    const px = words(t.tx, t.ty), bits = (t.bits ??= new Uint32Array(TT / 32)), rows = (t.rows ??= new Array(T));
    const seeds = w.at;
    if (w.sides & LEFT) for (let y = t.y0; y <= t.y1; y++) seeds.push(y, 0, 0);
    if (w.sides & RIGHT) for (let y = t.y0; y <= t.y1; y++) seeds.push(y, T - 1, T - 1);
    if (w.sides & UP) seeds.push(0, t.x0, t.x1);
    if (w.sides & DOWN) seeds.push(T - 1, t.x0, t.x1);
    const open = (i: number) => !((bits[i >>> 5] >>> (i & 31)) & 1) && near(px[i]);
    // each seed is a stretch of a row to look along for pixels to start a span from
    while (seeds.length) {
      const xb = seeds.pop()!, xa = seeds.pop()!, y = seeds.pop()!, row = y * T;
      for (let x = xa; x <= xb; x++) {
        if (!open(row + x)) continue;
        let l = x, r = x;
        while (l > t.x0 && open(row + l - 1)) l--;
        while (r < t.x1 && open(row + r + 1)) r++;
        for (let i = row + l; i <= row + r; i++) bits[i >>> 5] |= 1 << (i & 31);
        (rows[y] ??= []).push(l, r);
        t.any = true;
        if (l < t.bx0) t.bx0 = l; if (r > t.bx1) t.bx1 = r; if (y < t.by0) t.by0 = y; if (y > t.by1) t.by1 = y;
        if (!toEdge && (onEdgeX(ox + l) || onEdgeX(ox + r) || onEdgeY(oy + y))) return "leaks";
        if (l === 0 && leftOut) reach(t.tx - 1, t.ty, 0, y, T - 1, T - 1);
        if (r === T - 1 && rightOut) reach(t.tx + 1, t.ty, 0, y, 0, 0);
        if (y > t.y0) seeds.push(y - 1, l, r); else if (y === 0 && upOut) reach(t.tx, t.ty - 1, 0, T - 1, l, r);
        if (y < t.y1) seeds.push(y + 1, l, r); else if (y === T - 1 && downOut) reach(t.tx, t.ty + 1, 0, 0, l, r);
        x = r;
      }
    }
  }

  // what's painted: every tile the region is in, and the ones beside it its grown edge can reach
  const out = new Map<number, FillResult>();
  const todo = new Set<number>();
  for (const t of spots.values()) {
    if (!t.any) continue;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      // a neighbour only if the region comes within FILL_GROW of it
      if ((dx < 0 && t.bx0 >= FILL_GROW) || (dx > 0 && t.bx1 < T - FILL_GROW) || (dy < 0 && t.by0 >= FILL_GROW) || (dy > 0 && t.by1 < T - FILL_GROW)) continue;
      if (inB(t.tx + dx, t.ty + dy)) todo.add(keyOf(t.tx + dx, t.ty + dy));
    }
  }
  const paint = edgePainter(spot, words, inB, s, rgb, near);
  // row by row, so the tiles a tile reads round it were read moments ago (and are still to hand on a big page)
  for (const key of [...todo].sort((a, b) => (a % 0x10000) - (b % 0x10000) || a - b)) {
    const t = spot(Math.floor(key / 0x10000) - 0x8000, (key % 0x10000) - 0x8000);
    if (t.full && quiet(t, spot, inB)) {
      const c = pack(clamp(t.solid![0] + rgb[0] - s[0]), clamp(t.solid![1] + rgb[1] - s[1]), clamp(t.solid![2] + rgb[2] - s[2]), 255);
      out.set(key, t.x0 === 0 && t.y0 === 0 && t.x1 === T - 1 && t.y1 === T - 1 ? c : runsOver(t, c));
      continue;
    }
    const r = paint(t);
    if (r) out.set(key, r);
  }
  return out;
}

/** A whole one-colour tile in the region with only whole one-colour region tiles round it: no line near, a plain recolor. */
function quiet(t: Spot, spot: (tx: number, ty: number) => Spot, inB: (tx: number, ty: number) => boolean): boolean {
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if ((!dx && !dy) || !inB(t.tx + dx, t.ty + dy)) continue;
    const n = spot(t.tx + dx, t.ty + dy);
    if (!n.solid || !n.full) return false;
  }
  return true;
}

/** One colour over the bounds' part of a tile, as runs. */
function runsOver(t: Spot, c: number): Uint32Array {
  const runs = new Uint32Array((t.y1 - t.y0 + 1) * 3);
  for (let y = t.y0, j = 0; y <= t.y1; y++, j += 3) { runs[j] = y * T + t.x0; runs[j + 1] = t.x1 - t.x0 + 1; runs[j + 2] = c; }
  return runs;
}

/**
 * Paints a tile's part of the fill: every pixel within FILL_GROW of the region (a square round each), recolored by
 * the tapped colour's share of it. A pixel of the tapped colour is all its share; any other weighs the line pixels
 * (those off the tapped colour) round it, and with none it keeps its difference from the tapped colour.
 */
function edgePainter(spot: (tx: number, ty: number) => Spot, words: (tx: number, ty: number) => Uint32Array, inB: (tx: number, ty: number) => boolean,
  s: [number, number, number], rgb: Rgba, near: (w: number) => boolean) {
  const G = FILL_GROW, plain = pack(rgb[0], rgb[1], rgb[2], 255), sWord = wordOf(s), dr = rgb[0] - s[0], dg = rgb[1] - s[1], db = rgb[2] - s[2];
  const swap = new Uint8ClampedArray(3);
  return (t: Spot): FillResult | null => {
    // the 3×3 tiles round it: their region, and their pixels once asked for
    const around: (Spot | null)[] = [], px: (Uint32Array | null | undefined)[] = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { around.push(inB(t.tx + dx, t.ty + dy) ? spot(t.tx + dx, t.ty + dy) : null); px.push(undefined); }
    const pixels = (n: number): Uint32Array | null => {
      if (px[n] === undefined) { const a = around[n]!; px[n] = a.solid ? null : words(a.tx, a.ty); }
      return px[n]!;
    };
    const solidWord = around.map((a) => (a?.solid ? wordOf(a.solid) : 0));
    const mine = pixels(4), myWord = solidWord[4];
    /** The pixel at (x, y) in this tile's coordinates, reaching into the tiles round it: its word, or -1 outside the bounds. */
    const at = (x: number, y: number): number => {
      if (x >= t.x0 && x <= t.x1 && y >= t.y0 && y <= t.y1) return mine ? mine[y * T + x] : myWord;
      const dx = x < 0 ? -1 : x >= T ? 1 : 0, dy = y < 0 ? -1 : y >= T ? 1 : 0, n = (dy + 1) * 3 + dx + 1, a = around[n];
      if (!a || n === 4) return -1;
      const lx = x - dx * T, ly = y - dy * T;
      if (lx < a.x0 || lx > a.x1 || ly < a.y0 || ly > a.y1) return -1;
      const p = pixels(n);
      return p ? p[ly * T + lx] : solidWord[n];
    };
    const runs: number[] = [];
    let count = 0, same = true, firstC = 0;
    const emit = (i: number, c: number) => {
      if (!count) firstC = c; else if (c !== firstC) same = false;
      count++;
      const r = runs.length - 3;
      if (r >= 0 && runs[r] + runs[r + 1] === i && runs[r + 2] === c) runs[r + 1]++;
      else runs.push(i, 1, c);
    };
    const spans: number[] = [];
    for (let y = t.y0; y <= t.y1; y++) {
      // the region within G rows of this one, widened by G, from this tile and the ones beside it
      spans.length = 0;
      for (let yy = y - G; yy <= y + G; yy++) {
        const dy = yy < 0 ? -1 : yy >= T ? 1 : 0, ly = yy - dy * T;
        for (let dx = -1; dx <= 1; dx++) {
          const a = around[(dy + 1) * 3 + dx + 1];
          if (!a?.any) continue;
          if (a.full) { if (ly >= a.y0 && ly <= a.y1) spans.push(a.x0 + dx * T - G, a.x1 + dx * T + G); continue; }
          const row = a.rows![ly];
          if (row) for (let k = 0; k < row.length; k += 2) spans.push(row[k] + dx * T - G, row[k + 1] + dx * T + G);
        }
      }
      if (!spans.length) continue;
      const merged = merge(spans, t.x0, t.x1);
      for (let k = 0; k < merged.length; k += 2) {
        for (let x = merged[k]; x <= merged[k + 1]; x++) {
          const i = y * T + x, w = mine ? mine[i] : myWord;
          if (w === sWord) { emit(i, plain); continue; }
          const pr = w & 255, pg = (w >>> 8) & 255, pb = (w >>> 16) & 255;
          // how much of the line this pixel holds: it's a blend of the tapped colour and the strongest neighbour off it that explains it
          let share = 0, fits = false, best = Infinity;
          for (let yy = -G; yy <= G; yy++) for (let xx = -G; xx <= G; xx++) {
            const l = at(x + xx, y + yy);
            if (l === -1 || near(l)) continue;
            const lr = (l & 255) - s[0], lg = ((l >>> 8) & 255) - s[1], lb = ((l >>> 16) & 255) - s[2];
            const dot = (pr - s[0]) * lr + (pg - s[1]) * lg + (pb - s[2]) * lb, len = lr * lr + lg * lg + lb * lb;
            const u = Math.min(1, Math.max(0, dot / len));
            const mr = pr - s[0] - u * lr, mg = pg - s[1] - u * lg, mb = pb - s[2] - u * lb, miss = mr * mr + mg * mg + mb * mb;
            if (miss <= BLEND_MISS) {
              if (!fits || u < share) share = u;
              fits = true;
            } else if (!fits && miss < best) { best = miss; share = u; }
          }
          if (share === 1) continue;
          swap[0] = pr + (1 - share) * dr; swap[1] = pg + (1 - share) * dg; swap[2] = pb + (1 - share) * db;
          emit(i, pack(swap[0], swap[1], swap[2], 255));
        }
      }
    }
    if (!count) return null;
    if (count === TT && same) return firstC;
    return Uint32Array.from(runs);
  };
}

/** Intervals [a, b, a, b, …] merged where they touch and clipped to [lo, hi], in order. */
function merge(v: number[], lo: number, hi: number): number[] {
  const pairs: [number, number][] = [];
  for (let k = 0; k < v.length; k += 2) { const a = Math.max(lo, v[k]), b = Math.min(hi, v[k + 1]); if (a <= b) pairs.push([a, b]); }
  pairs.sort((p, q) => p[0] - q[0]);
  const out: number[] = [];
  for (const [a, b] of pairs) {
    if (out.length && a <= out[out.length - 1] + 1) out[out.length - 1] = Math.max(out[out.length - 1], b);
    else out.push(a, b);
  }
  return out;
}

const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

/** An opaque RGB as the RGBA word a Uint32Array over its bytes reads (little-endian, as every browser is). */
const wordOf = (c: readonly number[]): number => (c[0] | (c[1] << 8) | (c[2] << 16) | (255 << 24)) >>> 0;

function flat(c: readonly number[], paper: Rgba): [number, number, number] {
  const a = c[3] / 255;
  return [Math.round(c[0] * a + paper[0] * (1 - a)), Math.round(c[1] * a + paper[1] * (1 - a)), Math.round(c[2] * a + paper[2] * (1 - a))];
}

/** A see-through tile's pixels as seen over paper. */
function overPaper(d: Uint8ClampedArray, paper: Rgba): Uint8ClampedArray {
  const out = new Uint8ClampedArray(d.length);
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    out[i] = d[i] * a + paper[0] * (1 - a); out[i + 1] = d[i + 1] * a + paper[1] * (1 - a); out[i + 2] = d[i + 2] * a + paper[2] * (1 - a); out[i + 3] = 255;
  }
  return out;
}
