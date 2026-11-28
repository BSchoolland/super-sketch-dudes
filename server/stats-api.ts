import { execFile } from "node:child_process";
import path from "node:path";
import express from "express";
import { playerOf } from "./auth";
import { staffIds } from "./budget";

/** Ben's days. */
const STATS_TZ = "America/Chicago";
const FRESH_MS = 5 * 60_000;

/**
 * GET /stats, staff only: who's playing (server/stats.ts). Reading the whole event store takes seconds and hundreds of MB,
 * so it runs in its own lowest-priority process (dist/stats.mjs, or scripts/stats.ts under tsx in dev), never in the
 * one relaying matches; an answer is reused for FRESH_MS.
 */
export function attachStats(api: express.Router, opts: { dataDir: string; here: string }): void {
  const bundled = path.basename(opts.here) === "dist";
  const script = bundled ? [path.join(opts.here, "stats.mjs")] : ["--import", "tsx", path.join(opts.here, "..", "scripts", "stats.ts")];
  let last: { at: number; json: Promise<string> } | null = null;
  const run = (): Promise<string> => new Promise((resolve, reject) => {
    execFile("nice", ["-n", "19", process.execPath, ...script, "--json", "--data", opts.dataDir, "--tz", STATS_TZ], { maxBuffer: 16 * 1024 * 1024, timeout: 120_000 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`stats failed: ${error.message}\n${stderr}`));
      else resolve(stdout);
    });
  });

  api.get("/stats", (req, res) => {
    const player = playerOf(req);
    if (!player || !staffIds().has(player.id)) return res.status(403).json({ error: "staff only" });
    if (!last || Date.now() - last.at > FRESH_MS || req.query.fresh === "1") {
      const json = run();
      last = { at: Date.now(), json };
      // a failed run isn't kept: the next request tries again
      json.catch(() => { if (last?.json === json) last = null; });
    }
    last.json.then(
      (json) => res.type("json").send(json),
      (error: Error) => { console.error(error); res.status(500).json({ error: error.message }); },
    );
  });
}
