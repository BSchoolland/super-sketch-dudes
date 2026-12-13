import fs from "node:fs";
import path from "node:path";

/**
 * Data files and folders that had "forge" in their names, and their names now. At startup each old one moves to its
 * new name and leaves a symlink behind, so a rolled-back build and the worker's update.sh from before the rename (its
 * busy check reads forge-jobs.json over ssh) still find it.
 */
export const RENAMED_DATA: readonly (readonly [old: string, now: string])[] = [
  ["forge-jobs.json", "character-jobs.json"],
  ["forge-budget.json", "generator-budget.json"],
  ["forge-outage.json", "worker-outage.json"],
  ["forge-unavailable.json", "worker-unavailable.json"],
  ["map-forge", "map-drawings"],
];

const lstat = (p: string): fs.Stats | null => {
  try { return fs.lstatSync(p); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
};

/** Moves what's still under an old name; throws when an old and a new one are both real (one of them is stale). */
export function migrateDataNames(dataDir: string, log: (line: string) => void = console.log): void {
  for (const [old, now] of RENAMED_DATA) {
    const from = path.join(dataDir, old), to = path.join(dataDir, now);
    const was = lstat(from);
    if (!was) continue;
    if (was.isSymbolicLink()) {
      const target = fs.readlinkSync(from);
      if (target !== now) throw new Error(`${from} is a symlink to ${target}, not to ${now}`);
      continue;
    }
    if (lstat(to)) throw new Error(`${from} and ${to} both exist: keep the one that's current, delete the other, then start the server again`);
    fs.renameSync(from, to);
    fs.symlinkSync(now, from);
    log(`data: ${old} is now ${now} (${old} links to it)`);
  }
}
