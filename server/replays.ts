import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import express from "express";
import { replayProblem, type Replay } from "../shared/replay";
import { playerOf } from "./auth";
import { staffIds } from "./budget";
import { facts } from "./facts";
import { clientIp } from "./school";

/** Gzipped, as the client sent them: `<data>/replays/<trace>.json.gz`. */
export const REPLAY_DIR = "replays";
/** A replay's JSON, unzipped: an hour of six slots changing input every frame stays well under this. */
const MAX_JSON = 16 * 1024 * 1024;
/** One upload, gzipped: a 3-minute match is a few KB to tens of KB. */
const MAX_UPLOAD = "256kb";
/** Uploads an hour, per address and per player: far more matches than anyone plays. */
const PER_HOUR = 60;
/** All replays kept: past this the server stops taking them, and says so. */
const MAX_TOTAL_BYTES = 3 * 1024 ** 3;

/** Counts per key in the current hour. */
function hourlyLimit(max: number): (key: string) => boolean {
  let hour = 0;
  const counts = new Map<string, number>();
  return (key) => {
    const now = Math.floor(Date.now() / 3_600_000);
    if (now !== hour) { hour = now; counts.clear(); }
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    return n <= max;
  };
}

/**
 * POST /replays/<trace>: a match's inputs from a player in it (shared/replay.ts), for a match the facts already hold.
 * Every player of an online match sends one; the copy with the most frames is kept, and the facts note it. Capped per
 * upload, per address and player an hour, and in total. GET /replays/<trace>: staff only, to watch it.
 */
export function attachReplays(api: express.Router, dataDir: string): void {
  const dir = path.join(dataDir, REPLAY_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const fileOf = (trace: string): string => path.join(dir, `${trace}.json.gz`);

  const byIp = hourlyLimit(PER_HOUR), byPlayer = hourlyLimit(PER_HOUR);
  api.post("/replays/:trace", express.raw({ type: "application/gzip", limit: MAX_UPLOAD }), (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "sign in first" });
    if (!byIp(clientIp(req)) || !byPlayer(player.id)) return res.status(429).json({ error: "too many replays this hour" });
    if (!facts().hasMatch(req.params.trace)) return res.status(404).json({ error: "no such match" });
    if (facts().replayBytes() > MAX_TOTAL_BYTES) {
      console.error(`replays: over ${MAX_TOTAL_BYTES} bytes kept, refusing ${req.params.trace}`);
      return res.status(507).json({ error: "the server keeps no more replays" });
    }
    const gz = req.body as Buffer;
    if (!Buffer.isBuffer(gz) || !gz.length) return res.status(400).json({ error: "expected a gzipped replay" });
    let replay: Replay;
    try {
      replay = JSON.parse(zlib.gunzipSync(gz, { maxOutputLength: MAX_JSON }).toString("utf8")) as Replay;
    } catch (error) {
      return res.status(400).json({ error: `not a gzipped JSON replay: ${(error as Error).message}` });
    }
    const problem = replayProblem(replay) ?? (replay.trace !== req.params.trace ? "trace doesn't match the path" : null);
    if (problem) return res.status(400).json({ error: problem });
    const kept = facts().replay(replay.trace);
    if (kept && kept.frames >= replay.frames) return res.status(204).end();
    fs.writeFileSync(fileOf(replay.trace), gz);
    facts().keepReplay(replay, gz.length);
    res.status(204).end();
  });

  api.get("/replays/:trace", (req, res) => {
    const player = playerOf(req);
    if (!player || !staffIds().has(player.id)) return res.status(403).json({ error: "staff only" });
    if (!facts().replay(req.params.trace)) return res.status(404).json({ error: "no replay of that match" });
    res.set({ "content-type": "application/json", "content-encoding": "gzip" }).send(fs.readFileSync(fileOf(req.params.trace)));
  });
}
