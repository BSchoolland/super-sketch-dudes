import express from "express";
import { playerOf } from "./auth";
import { staffIds } from "./budget";
import { facts } from "./facts";
import { playerStats } from "./stats";

/** Ben's days. */
const STATS_TZ = "America/Chicago";
const FRESH_MS = 60_000;

/** GET /stats, staff only: who's playing (server/stats.ts), from the facts; an answer is reused for FRESH_MS. */
export function attachStats(api: express.Router): void {
  let last: { at: number; json: string } | null = null;
  api.get("/stats", (req, res) => {
    const player = playerOf(req);
    if (!player || !staffIds().has(player.id)) return res.status(403).json({ error: "staff only" });
    if (!last || Date.now() - last.at > FRESH_MS || req.query.fresh === "1") {
      last = { at: Date.now(), json: JSON.stringify(playerStats(facts(), Date.now(), STATS_TZ, new Set(staffIds()))) };
    }
    res.type("json").send(last.json);
  });
}
