import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { parseStrokes, STROKES_MAX_BYTES } from "../shared/strokes";

/**
 * A drawing's strokes (shared/strokes.ts), archived gzipped at <data>/strokes/<fighter id>.json.gz. Not under the
 * public /gen: a stroke record keeps what was drawn before a clear, which the PNG the moderators judge doesn't show.
 */
export const strokesFileOf = (dir: string, fighterId: string): string => path.join(dir, `${fighterId}.json.gz`);

/** Checks and writes one drawing's strokes; throws why they can't be kept. */
export function storeStrokes(dir: string, fighterId: string, raw: unknown): { bytes: number; stored: number; marks: number } {
  const bytes = Buffer.byteLength(JSON.stringify(raw ?? null));
  if (bytes > STROKES_MAX_BYTES) throw new Error(`${bytes} bytes; at most ${STROKES_MAX_BYTES}`);
  const strokes = parseStrokes(raw);
  if (typeof strokes === "string") throw new Error(strokes);
  const gz = zlib.gzipSync(JSON.stringify(strokes), { level: 9 });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(strokesFileOf(dir, fighterId), gz);
  return { bytes, stored: gz.length, marks: strokes.marks.length };
}

export function forgetStrokes(dir: string, fighterId: string): void {
  fs.rmSync(strokesFileOf(dir, fighterId), { force: true });
}
