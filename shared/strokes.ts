/**
 * A drawing's marks as the pad made them, sent with the PNG and archived beside it (server/strokes.ts); nothing reads
 * them yet. Points are pad pixels, x then y, rounded to a tenth. A fill is its seed and colour: fillPixels replays it
 * from the marks before it. A picture is the character whose drawing was laid down, or null for an attached image
 * (its pixels aren't kept). Undone marks aren't recorded; marks before a clear are.
 */
export const STROKES_VERSION = 1;
/** Uncompressed JSON, as sent. */
export const STROKES_MAX_BYTES = 2_000_000;
export const STROKES_MAX_MARKS = 5_000;
/** Coordinate pairs across every stroke. */
export const STROKES_MAX_POINTS = 150_000;

export type StrokesMark =
  | { kind: "pen" | "eraser"; color: string; width: number; points: number[] }
  | { kind: "fill"; x: number; y: number; color: string }
  | { kind: "picture"; source: string | null }
  | { kind: "clear" };

export interface Strokes { version: typeof STROKES_VERSION; size: number; marks: StrokesMark[] }

const tenth = (v: number): number => Math.round(v * 10) / 10;

/** The record of a pad's marks (each may carry more than its record, like a fill's pixels; only the record is kept). */
export function strokesOf(marks: readonly (StrokesMark | "clear")[], size: number): Strokes {
  return {
    version: STROKES_VERSION, size,
    marks: marks.map((m): StrokesMark => {
      if (m === "clear" || m.kind === "clear") return { kind: "clear" };
      if (m.kind === "fill") return { kind: "fill", x: m.x, y: m.y, color: m.color };
      if (m.kind === "picture") return { kind: "picture", source: m.source };
      return { kind: m.kind, color: m.color, width: tenth(m.width), points: m.points.map(tenth) };
    }),
  };
}

export const COLOR_RE = /^#[0-9a-f]{6}$/i;
const COLOR = COLOR_RE;
const SOURCE = /^[\w-]{1,64}$/;

/** A strokes payload from a client, checked whole; a string is what's wrong with it. */
export function parseStrokes(raw: unknown): Strokes | string {
  if (!raw || typeof raw !== "object") return "not an object";
  const r = raw as Partial<Strokes>;
  if (r.version !== STROKES_VERSION) return `version must be ${STROKES_VERSION}`;
  const size = r.size;
  if (typeof size !== "number" || !Number.isInteger(size) || size < 1 || size > 4096) return "size must be a pixel count";
  const marks = parseMarks(r.marks, size, size, { marks: STROKES_MAX_MARKS, points: STROKES_MAX_POINTS });
  return typeof marks === "string" ? marks : { version: STROKES_VERSION, size, marks };
}

/** A list of marks on a w x h pad, checked; `max` caps the marks and the coordinate pairs across them. */
export function parseMarks(raw: unknown, w: number, h: number, max: { marks: number; points: number }): StrokesMark[] | string {
  if (!Array.isArray(raw)) return "marks must be a list";
  if (raw.length > max.marks) return `${raw.length} marks; at most ${max.marks}`;
  // a stroke dragged off the pad keeps its points out there
  const span = Math.max(w, h);
  const near = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v >= -2 * span && v <= 3 * span;
  const on = (v: unknown, n: number): boolean => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < n;
  const marks: StrokesMark[] = [];
  let points = 0;
  for (const [i, m] of raw.entries()) {
    const bad = (why: string) => `mark ${i}: ${why}`;
    if (!m || typeof m !== "object") return bad("not an object");
    if (m.kind === "clear") marks.push({ kind: "clear" });
    else if (m.kind === "picture") {
      if (m.source !== null && !(typeof m.source === "string" && SOURCE.test(m.source))) return bad("source must be a character id or null");
      marks.push({ kind: "picture", source: m.source });
    } else if (m.kind === "fill") {
      if (!on(m.x, w) || !on(m.y, h)) return bad("fill seed must be a pixel on the pad");
      if (typeof m.color !== "string" || !COLOR.test(m.color)) return bad("color must be #rrggbb");
      marks.push({ kind: "fill", x: m.x, y: m.y, color: m.color });
    } else if (m.kind === "pen" || m.kind === "eraser") {
      if (typeof m.color !== "string" || !COLOR.test(m.color)) return bad("color must be #rrggbb");
      if (typeof m.width !== "number" || !(m.width > 0 && m.width <= span)) return bad("width must be a positive pixel count");
      const p = m.points;
      if (!Array.isArray(p) || p.length < 2 || p.length % 2) return bad("points must be x, y pairs");
      points += p.length / 2;
      if (points > max.points) return `more than ${max.points} points`;
      if (!p.every(near)) return bad("points must be numbers near the pad");
      marks.push({ kind: m.kind, color: m.color, width: m.width, points: p });
    } else return bad("unknown kind");
  }
  return marks;
}
