import type { Platform } from "./types";

/**
 * Sloped ground. A platform's top is `top` (points from x1 to x2, x increasing) or, without it, flat at `y`.
 * Everything here works in the platform's rest coordinates; callers add the motion offset.
 */

/** Steeper than this (rise over run, about 50°) is a wall you slide off, not a floor you stand on. */
export const FLOOR_GRADE = 1.2;

/** The height of the top at `x` (clamped to the platform's ends). */
export function topAt(p: Platform, x: number): number {
  const t = p.top;
  if (!t) return p.y;
  if (x <= t[0][0]) return t[0][1];
  for (let k = 1; k < t.length; k++) {
    const [bx, by] = t[k];
    if (x <= bx) {
      const [ax, ay] = t[k - 1];
      return ay + ((by - ay) * (x - ax)) / (bx - ax);
    }
  }
  return t[t.length - 1][1];
}

/** Which segment `x` is on; at a vertex, the one on the `dir` side (right for 0). */
function segmentAt(t: readonly (readonly [number, number])[], x: number, dir: number): number {
  for (let k = 1; k < t.length; k++) if (dir < 0 ? x <= t[k][0] : x < t[k][0]) return k - 1;
  return t.length - 2;
}

/** dy/dx of the top at `x` (y grows downward: positive goes downhill to the right). */
export function gradeAt(p: Platform, x: number, dir = 0): number {
  const t = p.top;
  if (!t) return 0;
  const k = segmentAt(t, x, dir);
  return (t[k + 1][1] - t[k][1]) / (t[k + 1][0] - t[k][0]);
}

export const steep = (grade: number): boolean => grade > FLOOR_GRADE || grade < -FLOOR_GRADE;

/**
 * The stretch of walkable top around `x`: it ends at the platform's ends or at a segment too steep to stand on.
 * `wallL`/`wallR`: past that end the ground climbs steeply (a wall to walk into) rather than dropping away.
 */
export function walkRun(p: Platform, x: number): { x1: number; x2: number; wallL: boolean; wallR: boolean } {
  const t = p.top;
  if (!t) return { x1: p.x1, x2: p.x2, wallL: false, wallR: false };
  const g = (k: number) => (t[k + 1][1] - t[k][1]) / (t[k + 1][0] - t[k][0]);
  let k = segmentAt(t, x, 0);
  // standing on the bend at the foot (or top) of a steep face: the walkable side
  if (steep(g(k)) && k > 0 && x <= t[k][0] && !steep(g(k - 1))) k--;
  else if (steep(g(k)) && k < t.length - 2 && x >= t[k + 1][0] && !steep(g(k + 1))) k++;
  let lo = k, hi = k;
  while (lo > 0 && !steep(g(lo - 1))) lo--;
  while (hi < t.length - 2 && !steep(g(hi + 1))) hi++;
  return { x1: t[lo][0], x2: t[hi + 1][0], wallL: lo > 0 && g(lo - 1) > FLOOR_GRADE, wallR: hi < t.length - 2 && g(hi + 1) < -FLOOR_GRADE };
}

/** Every walkable stretch of a platform's top, left to right. */
export function walkRuns(p: Platform): { x1: number; x2: number }[] {
  const t = p.top;
  if (!t) return [{ x1: p.x1, x2: p.x2 }];
  const out: { x1: number; x2: number }[] = [];
  let start = -1;
  for (let k = 0; k < t.length - 1; k++) {
    const ok = !steep((t[k + 1][1] - t[k][1]) / (t[k + 1][0] - t[k][0]));
    if (ok && start < 0) start = k;
    if (!ok && start >= 0) { out.push({ x1: t[start][0], x2: t[k][0] }); start = -1; }
  }
  if (start >= 0) out.push({ x1: t[start][0], x2: t[t.length - 1][0] });
  return out;
}

/** The x values where the top bends, inside [x1, x2]. */
export function bendsIn(p: Platform, x1: number, x2: number): number[] {
  return p.top ? p.top.map((v) => v[0]).filter((x) => x > x1 && x < x2) : [];
}

/** What's wrong with a sloped top; empty when it's usable. */
export function checkTop(p: Platform): string[] {
  const t = p.top;
  if (!t) return [];
  const out: string[] = [];
  if (t.length < 2) out.push("a sloped top needs at least two points");
  else {
    if (t[0][0] !== p.x1 || t[t.length - 1][0] !== p.x2) out.push("a sloped top must run from x1 to x2");
    for (let k = 1; k < t.length; k++) if (!(t[k][0] > t[k - 1][0])) out.push("a sloped top's points must go left to right");
    if (p.y !== Math.min(...t.map((v) => v[1]))) out.push("a sloped platform's y must be its highest point");
    if (p.solid && t.some((v) => v[1] >= p.bottom!)) out.push("a sloped top must stay above the bottom");
  }
  return out;
}
