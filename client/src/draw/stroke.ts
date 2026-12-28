import { T, type Rect } from "./tile";

/** How finely a stroke's curves are cut into straight pieces, in pixels. */
const FLAT_STEP = 2;
/** How far the straight pieces may stray from the curve once merged, in pixels: well under what antialiasing shows. */
const SIMPLIFY = 0.2;

/** A pen's line ready to rasterize: its centreline as straight pieces, its radius and its bounds. */
export interface Path { pts: Float64Array; r: number; box: Rect }

export function pathOf(points: readonly number[], width: number): Path {
  const pts = new Float64Array(simplify(flatten(points)));
  const r = width / 2;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    x1 = Math.min(x1, pts[i]); x2 = Math.max(x2, pts[i]); y1 = Math.min(y1, pts[i + 1]); y2 = Math.max(y2, pts[i + 1]);
  }
  const x = Math.floor(x1 - r - 1), y = Math.floor(y1 - r - 1);
  return { pts, r, box: { x, y, w: Math.ceil(x2 + r + 1) - x + 1, h: Math.ceil(y2 + r + 1) - y + 1 } };
}

/** Whether the line can paint any pixel of `rect`. */
export function pathTouches(p: Path, rect: Rect): boolean {
  const b = p.box;
  if (b.x >= rect.x + rect.w || b.y >= rect.y + rect.h || b.x + b.w <= rect.x || b.y + b.h <= rect.y) return false;
  // pixel centres are what's measured, so the reach is to the rect's outermost centres
  const reach = p.r + 0.5, x0 = rect.x + 0.5, y0 = rect.y + 0.5, x1 = rect.x + rect.w - 0.5, y1 = rect.y + rect.h - 0.5;
  const n = Math.max(1, p.pts.length / 2 - 1);
  for (let s = 0; s < n; s++) {
    const ax = p.pts[s * 2], ay = p.pts[s * 2 + 1];
    const bx = p.pts.length > 2 ? p.pts[s * 2 + 2] : ax, by = p.pts.length > 2 ? p.pts[s * 2 + 3] : ay;
    if (segRectDist(ax, ay, bx, by, x0, y0, x1, y1) < reach) return true;
  }
  return false;
}

function segRectDist(ax: number, ay: number, bx: number, by: number, x0: number, y0: number, x1: number, y1: number): number {
  const inside = (x: number, y: number) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  if (inside(ax, ay) || inside(bx, by)) return 0;
  const ptRect = (x: number, y: number) => Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(y0 - y, 0, y - y1));
  const ptSeg = (x: number, y: number) => {
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
    return Math.hypot(x - ax - t * dx, y - ay - t * dy);
  };
  const cross = (px: number, py: number, qx: number, qy: number) => {
    // segment a-b against segment p-q
    const d = (bx - ax) * (qy - py) - (by - ay) * (qx - px);
    if (!d) return false;
    const t = ((px - ax) * (qy - py) - (py - ay) * (qx - px)) / d, u = ((px - ax) * (by - ay) - (py - ay) * (bx - ax)) / d;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1;
  };
  if (cross(x0, y0, x1, y0) || cross(x1, y0, x1, y1) || cross(x1, y1, x0, y1) || cross(x0, y1, x0, y0)) return 0;
  return Math.min(ptRect(ax, ay), ptRect(bx, by), ptSeg(x0, y0), ptSeg(x1, y0), ptSeg(x0, y1), ptSeg(x1, y1));
}

const cover = new Float32Array(T * T);
const lo = new Int32Array(T), hi = new Int32Array(T);

/**
 * Rasterizes the line onto one tile's coverage (0..1 a pixel, by distance from its centre to the centreline, painted
 * once however often the line crosses itself) and hands each covered pixel to `blend`. Tile (ox, oy) is its corner in
 * surface pixels; `clip` is in surface pixels too. A pixel's coverage is the same whichever tile it is drawn on.
 */
export function rasterTile(p: Path, ox: number, oy: number, clip: Rect | null, blend: (k: number, c: number) => void): void {
  let bx = Math.max(ox, p.box.x), by = Math.max(oy, p.box.y);
  let ex = Math.min(ox + T, p.box.x + p.box.w) - 1, ey = Math.min(oy + T, p.box.y + p.box.h) - 1;
  if (clip) { bx = Math.max(bx, clip.x); by = Math.max(by, clip.y); ex = Math.min(ex, clip.x + clip.w - 1); ey = Math.min(ey, clip.y + clip.h - 1); }
  if (bx > ex || by > ey) return;
  const { pts, r } = p, rows = ey - by + 1;
  lo.fill(T, 0, rows); hi.fill(-1, 0, rows);
  const segs = Math.max(1, pts.length / 2 - 1), reach = (r + 0.5) * (r + 0.5);
  for (let s = 0; s < segs; s++) {
    const ax = pts[s * 2], ay = pts[s * 2 + 1];
    const qx = pts.length > 2 ? pts[s * 2 + 2] : ax, qy = pts.length > 2 ? pts[s * 2 + 3] : ay;
    const sx1 = Math.max(bx, Math.floor(Math.min(ax, qx) - r - 1)), sx2 = Math.min(ex, Math.ceil(Math.max(ax, qx) + r + 1));
    const sy1 = Math.max(by, Math.floor(Math.min(ay, qy) - r - 1)), sy2 = Math.min(ey, Math.ceil(Math.max(ay, qy) + r + 1));
    if (sx1 > sx2 || sy1 > sy2) continue;
    const dx = qx - ax, dy = qy - ay, len2 = dx * dx + dy * dy;
    for (let y = sy1; y <= sy2; y++) {
      const row = (y - oy) * T - ox, py = y + 0.5 - ay, j = y - by;
      for (let x = sx1; x <= sx2; x++) {
        const px = x + 0.5 - ax;
        const t = len2 ? Math.min(1, Math.max(0, (px * dx + py * dy) / len2)) : 0;
        const vx = px - t * dx, vy = py - t * dy, d2 = vx * vx + vy * vy;
        if (d2 >= reach) continue;
        const c = r + 0.5 - Math.sqrt(d2), k = row + x;
        if (c > cover[k]) {
          cover[k] = c > 1 ? 1 : c;
          if (x - ox < lo[j]) lo[j] = x - ox;
          if (x - ox > hi[j]) hi[j] = x - ox;
        }
      }
    }
  }
  for (let j = 0; j < rows; j++) {
    const row = (by - oy + j) * T;
    for (let i = lo[j]; i <= hi[j]; i++) {
      const k = row + i, c = cover[k];
      if (c) { blend(k, c); cover[k] = 0; }
    }
  }
}

/** The stroke's centreline as straight pieces: quadratics through the midpoints, as the pad has always drawn it. */
function flatten(p: readonly number[]): number[] {
  if (p.length <= 4) return p.slice();
  const out = [p[0], p[1]];
  let cx = p[0], cy = p[1];
  for (let i = 2; i < p.length - 2; i += 2) {
    const qx = p[i], qy = p[i + 1], ex = (p[i] + p[i + 2]) / 2, ey = (p[i + 1] + p[i + 3]) / 2;
    const steps = Math.max(1, Math.ceil((Math.hypot(qx - cx, qy - cy) + Math.hypot(ex - qx, ey - qy)) / FLAT_STEP));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps, u = 1 - t;
      out.push(u * u * cx + 2 * u * t * qx + t * t * ex, u * u * cy + 2 * u * t * qy + t * t * ey);
    }
    cx = ex; cy = ey;
  }
  out.push(p[p.length - 2], p[p.length - 1]);
  return out;
}

/** Drops the points a straight piece can pass within SIMPLIFY of (Douglas-Peucker): a pen's dense points cost a raster per piece. */
function simplify(p: number[]): number[] {
  const n = p.length / 2;
  if (n <= 2) return p;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = p[a * 2], ay = p[a * 2 + 1], dx = p[b * 2] - ax, dy = p[b * 2 + 1] - ay, len2 = dx * dx + dy * dy;
    let far = -1, worst = SIMPLIFY * SIMPLIFY;
    for (let i = a + 1; i < b; i++) {
      const px = p[i * 2] - ax, py = p[i * 2 + 1] - ay;
      const t = len2 ? Math.min(1, Math.max(0, (px * dx + py * dy) / len2)) : 0;
      const ox = px - t * dx, oy = py - t * dy, d = ox * ox + oy * oy;
      if (d > worst) { worst = d; far = i; }
    }
    if (far >= 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(p[i * 2], p[i * 2 + 1]);
  return out;
}
