/** A tile's side in pixels. A surface is kept as tiles this size, made only where something was drawn. */
export const T = 256;
export const TT = T * T;

export interface Rect { x: number; y: number; w: number; h: number }
export type Rgba = readonly [r: number, g: number, b: number, a: number];

/** A tile's address as one number (tile columns and rows within ±32768). */
export const keyOf = (tx: number, ty: number): number => (tx + 0x8000) * 0x10000 + (ty + 0x8000);
export const txOf = (key: number): number => Math.floor(key / 0x10000) - 0x8000;
export const tyOf = (key: number): number => (key % 0x10000) - 0x8000;

/** RGBA as one non-negative number. */
export const pack = (r: number, g: number, b: number, a: number): number => ((r * 256 + g) * 256 + b) * 256 + a;
export const unpack = (v: number): [number, number, number, number] => [Math.floor(v / 0x1000000), Math.floor(v / 0x10000) % 256, Math.floor(v / 0x100) % 256, v % 256];

export function hexRgba(hex: string): Rgba {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255, 255];
}

/** Every tile (tx, ty) that `r` overlaps. */
export function* tilesIn(r: Rect): Generator<[number, number]> {
  if (r.w <= 0 || r.h <= 0) return;
  const tx1 = Math.floor((r.x + r.w - 1) / T), ty1 = Math.floor((r.y + r.h - 1) / T);
  for (let ty = Math.floor(r.y / T); ty <= ty1; ty++) for (let tx = Math.floor(r.x / T); tx <= tx1; tx++) yield [tx, ty];
}

export function intersect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) };
}

/**
 * Pixel k4 (its red byte) moves toward `c` by coverage `cov`. An opaque pixel under an opaque colour mixes straight
 * (the draw pad's rule since the start); otherwise it's "over" for a colour and fades out for a clear one (an eraser
 * on a see-through layer).
 */
export function blendPx(d: Uint8ClampedArray, k4: number, c: Rgba, cov: number): void {
  const da = d[k4 + 3];
  if (da === 255 && c[3] === 255) {
    d[k4] = c[0] * cov + d[k4] * (1 - cov);
    d[k4 + 1] = c[1] * cov + d[k4 + 1] * (1 - cov);
    d[k4 + 2] = c[2] * cov + d[k4 + 2] * (1 - cov);
    return;
  }
  const a0 = da / 255, ca = (c[3] / 255) * cov, keep = a0 * (1 - cov), a = ca + keep;
  if (a <= 0) { d[k4 + 3] = 0; return; }
  d[k4] = (c[0] * ca + d[k4] * keep) / a;
  d[k4 + 1] = (c[1] * ca + d[k4 + 1] * keep) / a;
  d[k4 + 2] = (c[2] * ca + d[k4 + 2] * keep) / a;
  d[k4 + 3] = a * 255;
}
