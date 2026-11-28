import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { pipeline } from "node:stream/promises";

/** Where rotated event files go, gzipped, next to the store: `<data>/archive/events-until-<when>.jsonl.gz`. */
export const ARCHIVE_DIR = "archive";

/**
 * Moves a rotated event file into the archive at once (a rename, so the store can rotate on top of it) and gzips it
 * there off the event loop; the plain copy goes once the gzip is whole. A failed gzip leaves the plain file and says so.
 */
export function archiveRotated(file: string): void {
  const dir = path.join(path.dirname(file), ARCHIVE_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const raw = path.join(dir, `events-until-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
  fs.renameSync(file, raw);
  pipeline(fs.createReadStream(raw), zlib.createGzip(), fs.createWriteStream(`${raw}.gz`)).then(
    () => fs.unlinkSync(raw),
    (error: Error) => console.error(`archive: gzip of ${raw} failed, the plain file stays`, error),
  );
}

/** The archived event files, oldest first, plain ones (a gzip that never finished) included. */
export function archivedFiles(dataDir: string): string[] {
  const dir = path.join(dataDir, ARCHIVE_DIR);
  if (!fs.existsSync(dir)) return [];
  const names = fs.readdirSync(dir).filter((n) => /^events-.*\.jsonl(\.gz)?$/.test(n));
  // a plain file whose gzip also finished is the same events: keep the gzip
  return names.filter((n) => !(n.endsWith(".jsonl") && names.includes(`${n}.gz`))).sort().map((n) => path.join(dir, n));
}
