import { COLOR_RE, parseMarks, type StrokesMark } from "./strokes";

/**
 * A map's drawing as the map pad made it (docs/MAP-GENERATOR.md): two layers of marks on a page the maker can grow, Drawing (what
 * becomes the map's art) and Markup (the maker's notes to whoever builds it), plus text placed on the markup layer.
 * Points are surface pixels whatever the zoom. The map generator reads these, not just the pictures.
 */
export const MAP_STROKES_VERSION = 1;
/** The page a map starts on; scrolling past an edge grows it, up to MAP_PAD_MAX. */
export const MAP_PAD = { w: 1600, h: 1000 } as const;
export const MAP_PAD_MAX = { w: 48000, h: 30000 } as const;
/** A map's name, as the maker types it on the pad and as its bundle carries it. */
export const MAP_NAME_MAX = 28;

export interface MapText { x: number; y: number; text: string; size: number; color: string }
export interface MapStrokes {
  version: typeof MAP_STROKES_VERSION;
  size: [w: number, h: number];
  layers: { drawing: StrokesMark[]; markup: StrokesMark[] };
  /** On the markup layer; x, y is the text's left baseline. */
  texts: MapText[];
}

/** Generous on purpose: this is a developer tool for now (Ben adds maps with it). Rein in if it ever opens up. */
export const MAP_STROKES_MAX = { bytes: 90_000_000, marks: 150_000, points: 8_000_000, texts: 500, textChars: 400 };

export function parseMapStrokes(raw: unknown): MapStrokes | string {
  if (!raw || typeof raw !== "object") return "not an object";
  const r = raw as Partial<MapStrokes>;
  if (r.version !== MAP_STROKES_VERSION) return `version must be ${MAP_STROKES_VERSION}`;
  const size = r.size;
  if (!Array.isArray(size) || size.length !== 2 || !size.every((v) => Number.isInteger(v) && v > 0 && v <= Math.max(MAP_PAD_MAX.w, MAP_PAD_MAX.h))) return "size must be [w, h] in pixels";
  const [w, h] = size;
  if (!r.layers || typeof r.layers !== "object") return "layers must be { drawing, markup }";
  const drawing = parseMarks(r.layers.drawing, w, h, MAP_STROKES_MAX);
  if (typeof drawing === "string") return `drawing: ${drawing}`;
  const markup = parseMarks(r.layers.markup, w, h, MAP_STROKES_MAX);
  if (typeof markup === "string") return `markup: ${markup}`;
  if (!Array.isArray(r.texts) || r.texts.length > MAP_STROKES_MAX.texts) return `texts must be a list of at most ${MAP_STROKES_MAX.texts}`;
  const texts: MapText[] = [];
  for (const [i, t] of r.texts.entries()) {
    const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
    if (!t || !num(t.x) || !num(t.y) || !num(t.size) || !(t.size > 0)) return `text ${i}: x, y and size must be numbers`;
    if (typeof t.text !== "string" || t.text.length > MAP_STROKES_MAX.textChars) return `text ${i}: text must be at most ${MAP_STROKES_MAX.textChars} characters`;
    if (typeof t.color !== "string" || !COLOR_RE.test(t.color)) return `text ${i}: color must be #rrggbb`;
    texts.push({ x: t.x, y: t.y, text: t.text, size: t.size, color: t.color });
  }
  return { version: MAP_STROKES_VERSION, size: [w, h], layers: { drawing, markup }, texts };
}
