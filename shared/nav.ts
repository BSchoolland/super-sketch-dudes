import type { Fighter, Platform, Stage, State } from "./types";
import { defOf } from "./fighter";
import { bendsIn, topAt, walkRuns } from "./ground";

/**
 * Where a CPU can stand and how it gets between those places: every walkable stretch of a platform's top is a
 * surface (a slope too steep to stand on splits one top into two), and two surfaces connect when a jump (or a
 * drop) can cross between them. Moving platforms count at their best position, so a route can wait for one to
 * come round.
 */
export interface Surface {
  /** Its index in the list `surfaces` returns. */
  id: number;
  /** The platform it is part of. */
  i: number;
  p: Platform;
  /** Where the platform's motion has it now. */
  dx: number; dy: number;
  x1: number; x2: number;
  /** The highest point of its top. */
  y: number;
  /** How far its motion can still carry it left, right, up and down from where it is now (0 when static). */
  left: number; right: number; lift: number; sink: number;
  moving: boolean;
  /** A solid platform sits right above it (the inside of a stack of blocks): nobody stands here. */
  covered: boolean;
}

/** The surface's top at `x`, where it is now. */
export function yAt(s: Surface, x: number): number {
  return topAt(s.p, x - s.dx) + s.dy;
}

/** The range of offsets a platform's motion covers. */
function sweep(p: Platform): { dx1: number; dx2: number; dy1: number; dy2: number } {
  const m = p.motion;
  if (!m) return { dx1: 0, dx2: 0, dy1: 0, dy2: 0 };
  if (m.kind === "line") return { dx1: Math.min(0, m.dx), dx2: Math.max(0, m.dx), dy1: Math.min(0, m.dy), dy2: Math.max(0, m.dy) };
  const cx = m.cx - (p.x1 + p.x2) / 2, cy = m.cy - p.y;
  return { dx1: cx - m.rx, dx2: cx + m.rx, dy1: cy - m.ry, dy2: cy + m.ry };
}

export function surfaces(state: State, stage: Stage): Surface[] {
  const out: Surface[] = [];
  stage.platforms.forEach((p, i) => {
    const o = state.platOffsets[i] ?? { dx: 0, dy: 0 };
    if (o.off) return;
    const w = sweep(p);
    for (const r of walkRuns(p)) {
      const ys = [r.x1, r.x2, ...bendsIn(p, r.x1, r.x2)].map((x) => topAt(p, x));
      out.push({
        id: out.length, i, p, dx: o.dx, dy: o.dy, x1: r.x1 + o.dx, x2: r.x2 + o.dx, y: Math.min(...ys) + o.dy,
        left: o.dx - w.dx1, right: w.dx2 - o.dx, lift: o.dy - w.dy1, sink: w.dy2 - o.dy,
        moving: !!p.motion, covered: false,
      });
    }
  });
  for (const s of out) {
    for (let j = 0; j < stage.platforms.length; j++) {
      const p = stage.platforms[j];
      const o = state.platOffsets[j] ?? { dx: 0, dy: 0 };
      if (j === s.i || !p.solid || o.off) continue;
      const bottom = p.bottom! + o.dy;
      const overlap = Math.min(s.x2, p.x2 + o.dx) - Math.max(s.x1, p.x1 + o.dx);
      if (bottom <= s.y && s.y - bottom < 100 && overlap > (s.x2 - s.x1) * 0.6) { s.covered = true; break; }
    }
  }
  return out;
}

/** The surface of platform `platform` that `x` is on (the nearest of its stretches when between them). */
export function surfaceOn(surfs: Surface[], platform: number, x: number): Surface | null {
  let best: Surface | null = null, bd = Infinity;
  for (const s of surfs) {
    if (s.i !== platform) continue;
    const d = Math.max(s.x1 - x, x - s.x2, 0);
    if (d < bd) { best = s; bd = d; }
  }
  return best;
}

/** The surface a point would land on: the nearest top at or below it that spans its x. */
export function surfaceUnder(surfs: Surface[], x: number, y: number): Surface | null {
  let best: Surface | null = null, bestY = Infinity;
  for (const s of surfs) {
    if (s.covered || x < s.x1 || x > s.x2) continue;
    const top = yAt(s, x);
    if (top < y - 6) continue;
    if (top < bestY) { best = s; bestY = top; }
  }
  return best;
}

interface Legs { rise: number; reach: number }

/** How high and how far a fighter's jumps carry it. */
export function legs(f: Fighter, stage: Stage): Legs {
  const st = defOf(f).stats;
  const rise = (st.fullHop * st.fullHop + Math.max(0, st.jumps - 1) * st.doubleJump * st.doubleJump) / (2 * st.gravity * (stage.gravity ?? 1)) * 0.9;
  return { rise, reach: st.airSpeed * 70 + 40 };
}

/**
 * The easiest way from `a` onto `b` as they stand now: where to leave `a` (ax), where to come down on `b` (bx),
 * how far up that is (negative is down) and the gap between them. Over an overlap it is the spot where `b` is
 * least far above `a`; across a gap, the facing ends.
 */
export function crossing(a: Surface, b: Surface): { ax: number; bx: number; rise: number; gap: number } {
  const lo = Math.max(a.x1, b.x1), hi = Math.min(a.x2, b.x2);
  if (lo <= hi) {
    let x = lo, rise = Infinity;
    for (const c of [lo, hi, ...bendsIn(a.p, lo - a.dx, hi - a.dx).map((v) => v + a.dx), ...bendsIn(b.p, lo - b.dx, hi - b.dx).map((v) => v + b.dx)]) {
      const r = yAt(a, c) - yAt(b, c);
      if (r < rise) { rise = r; x = c; }
    }
    return { ax: x, bx: x, rise, gap: 0 };
  }
  const ax = b.x1 > a.x2 ? a.x2 : a.x1, bx = b.x1 > a.x2 ? b.x1 : b.x2;
  return { ax, bx, rise: yAt(a, ax) - yAt(b, bx), gap: Math.abs(bx - ax) };
}

/** Can a fighter standing on `a` get onto `b`? `now` judges moving platforms where they are, else where they will be at best. */
export function canCross(a: Surface, b: Surface, l: Legs, now: boolean): boolean {
  if (b.covered) return false;
  const c = crossing(a, b);
  let rise = c.rise, gap = c.gap;
  if (!now) {
    rise -= a.lift + b.sink;
    // the platforms' motion can close the gap from either side
    const toward = b.x1 > a.x2 ? a.right + b.left : a.left + b.right;
    gap = Math.max(0, gap - toward);
  }
  if (rise > l.rise) return false;
  const drop = Math.max(0, -rise);
  return gap <= l.reach + drop * 0.6;
}

/** Breadth-first over surfaces; the path starts at `from` and ends at `to`, or null. */
export function route(surfs: Surface[], from: Surface, to: Surface, l: Legs): Surface[] | null {
  if (from.id === to.id) return [from];
  const prev = new Map<number, number>([[from.id, -1]]);
  const queue = [from];
  for (let q = 0; q < queue.length; q++) {
    const a = queue[q];
    for (const b of surfs) {
      if (prev.has(b.id) || !canCross(a, b, l, false)) continue;
      prev.set(b.id, a.id);
      if (b.id === to.id) {
        const path: Surface[] = [];
        for (let i: number = b.id; i !== -1; i = prev.get(i)!) path.push(surfs[i]);
        return path.reverse();
      }
      queue.push(b);
    }
  }
  return null;
}
