// How heavy a whole-screen backdrop reads behind the fight, and washing one toward the paper until it's light enough.
// Usage: npx tsx generator/map-tools/sky.ts <in> <out.webp>   (writes the image washed to the cap; unchanged if under it)
import sharp from "sharp";
import { PAPER } from "../../client/src/render/paper";

/** Mean colorfulness and darkness against the paper (CIELAB distance), each at most this in a backdrop. */
export const SKY_MAX = { chroma: 10, dark: 12 };
/** An art image this opaque on average covers the screen: a backdrop, held to SKY_MAX. */
const OPAQUE = 0.98;

const paperRgb = [1, 3, 5].map((i) => parseInt(PAPER.slice(i, i + 2), 16));

function lab(r: number, g: number, b: number): [number, number, number] {
  const lin = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), y = f(0.2126 * R + 0.7152 * G + 0.0722 * B), z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
const paperLab = lab(paperRgb[0], paperRgb[1], paperRgb[2]);

interface Pixels { data: Buffer; width: number; height: number }
const read = async (file: string): Promise<Pixels> => {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
};

/** The pixels drawn at `a` over the paper (as canvas globalAlpha would), alpha dropped. */
function over(px: Pixels, a: number): Buffer {
  const out = Buffer.alloc(px.width * px.height * 3);
  for (let i = 0, o = 0; i < px.data.length; i += 4, o += 3) {
    const k = (a * px.data[i + 3]) / 255;
    for (let c = 0; c < 3; c++) out[o + c] = Math.round(paperRgb[c] + k * (px.data[i + c] - paperRgb[c]));
  }
  return out;
}

function weigh(rgb: Buffer): { chroma: number; dark: number } {
  let chroma = 0, dark = 0;
  // every 4th pixel is plenty for a mean
  const n = rgb.length / 3;
  let m = 0;
  for (let p = 0; p < n; p += 4) {
    const [L, A, B] = lab(rgb[p * 3], rgb[p * 3 + 1], rgb[p * 3 + 2]);
    chroma += Math.hypot(A - paperLab[1], B - paperLab[2]);
    dark += Math.abs(L - paperLab[0]);
    m++;
  }
  return { chroma: chroma / m, dark: dark / m };
}

export interface SkyWeight { backdrop: boolean; chroma: number; dark: number; over: boolean }

/** Whether an art image is a backdrop, and if so how heavy it is and whether that's over SKY_MAX. */
export async function skyWeight(file: string): Promise<SkyWeight> {
  const px = await read(file);
  let alpha = 0;
  for (let i = 3; i < px.data.length; i += 4) alpha += px.data[i];
  const backdrop = alpha / (px.width * px.height * 255) >= OPAQUE;
  const w = weigh(over(px, 1));
  return { backdrop, ...w, over: backdrop && (w.chroma > SKY_MAX.chroma || w.dark > SKY_MAX.dark) };
}

/** The strength (0..1) to wash an image to so it's within SKY_MAX, with room for WebP's rounding: 1 if it already is. */
function washFor(px: Pixels): number {
  const fits = (a: number) => { const w = weigh(over(px, a)); return w.chroma <= SKY_MAX.chroma * 0.97 && w.dark <= SKY_MAX.dark * 0.97; };
  if (fits(1)) return 1;
  let lo = 0, hi = 1;
  for (let k = 0; k < 12; k++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
  return lo;
}

/** Writes `src` washed toward the paper until it's within SKY_MAX, as an opaque WebP. Returns the strength used. */
export async function washSky(src: string, out: string): Promise<number> {
  const px = await read(src), a = washFor(px);
  await sharp(over(px, a), { raw: { width: px.width, height: px.height, channels: 3 } }).webp({ quality: 85 }).toFile(out);
  return a;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [src, out] = process.argv.slice(2);
  if (!src || !out) { console.error("usage: npx tsx generator/map-tools/sky.ts <in> <out.webp>"); process.exit(2); }
  const before = await skyWeight(src), a = await washSky(src, out), after = await skyWeight(out);
  const f = (w: SkyWeight) => `chroma ${w.chroma.toFixed(1)}/${SKY_MAX.chroma}, dark ${w.dark.toFixed(1)}/${SKY_MAX.dark}`;
  console.log(`${src}: ${f(before)} -> washed to ${Math.round(a * 100)}% -> ${out}: ${f(after)}`);
}
