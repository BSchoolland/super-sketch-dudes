import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import type express from "express";
import type { Player } from "../shared/account";
import { MAP_FORGE_JOB_MINUTES } from "../shared/config";
import { MAP_NAME_MAX, MAP_STROKES_MAX, parseMapStrokes, type MapStrokes } from "../shared/map-strokes";
import { checkBundle } from "../shared/gen/map-load";
import { isJudgement, VERDICTS, type Judgements } from "../shared/moderation";
import { blockedError, decide } from "./moderation";
import { badWordIn } from "./name-filter";
import { playerOf } from "./auth";
import { decodePng } from "./characters";
import { workerPolled } from "./forge-watch";
import { spendMap } from "./bounties";

/**
 * Forged maps (docs/MAP-FORGE.md): a map maker submits a two-layer drawing, the judges look at it, the forge worker on
 * Ben's machine makes it a stage and posts the files back, and the site serves them. Like the character forge, the
 * worker polls with the forge token and nothing here calls out to it. Sending a map spends one of the player's map
 * generations (server/bounties.ts: bounties pay them); staff and a dev server's players make maps without one.
 * A map that fails through no fault of the player's goes back once, free (TRY AGAIN), like a character.
 */
export interface MapJob {
  id: string;
  owner: string;
  ownerName: string;
  name: string;
  /** What the maker wrote about it, like a character's description: what it is, what it does. */
  description: string;
  status: "queued" | "running" | "done" | "failed";
  /** What the worker is doing ("judging the drawing", "tracing the drawing", …), for the maker's list. */
  stage: string;
  error: string | null;
  blocked: boolean;
  attempts: number;
  /** Times the maker sent it back after it failed: one is free. */
  retries: number;
  claimedAt: number;
  createdAt: number;
  updatedAt: number;
  moderation: Judgements | null;
  /** The live version's folder name under map-gen/<id>/, once one is made. Earlier versions stay on disk. */
  version: string | null;
  /** The maker starred it: it's in their stage select, and in online rooms they host. */
  favorite?: boolean;
}

export interface MapEntry {
  id: string; name: string; description: string;
  status: "queued" | "judging" | "forging" | "ready" | "failed" | "blocked";
  stage: string | null; error: string | null;
  createdAt: number; updatedAt: number;
  drawingUrl: string; bundleUrl: string | null;
  favorite: boolean;
  /** Failed through no fault of the maker: TRY AGAIN sends it back once without spending a map generation. */
  retryable: boolean;
}

/** Generous on purpose (developer tool): one payload, its files, one file. */
export const MAP_PAYLOAD_MAX = { bytes: 60_000_000, files: 400, file: 25_000_000 };
/** Generous (developer tool): a map can take more explaining than a character. */
export const MAP_DESCRIPTION_MAX = 2000;
const MAP_ID_RE = /^fmap-[0-9a-f]{10}$/;
/** Why a map can't be sent: the player holds no map generations. */
export const NO_MAPS = "you have no map generations: bounties earn them";
/** A payload's relative path: folders and a file name of plain characters, no dot-dot, no leading slash. */
const FILE_RE = /^(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)+$/;

const jobs = new Map<string, MapJob>();
const queue: string[] = [];
let root = "", genRoot = "", jobsFile = "", genBase = "";

const RETRIES = 1;
const retryable = (job: MapJob): boolean => job.status === "failed" && !job.blocked && job.retries < RETRIES;

const jobDir = (id: string) => path.join(root, id);
const persist = (): void => { if (jobsFile) fs.writeFileSync(jobsFile, JSON.stringify([...jobs.values()])); };
const touch = (job: MapJob): void => { job.updatedAt = Date.now(); persist(); };

function restore(): void {
  if (!fs.existsSync(jobsFile)) return;
  for (const job of JSON.parse(fs.readFileSync(jobsFile, "utf8")) as MapJob[]) {
    jobs.set(job.id, job);
    if (job.status === "queued") queue.push(job.id);
    // the worker outlives a server restart and may still be on it; the stale-claim check takes it back if not
    if (job.status === "running") job.claimedAt = Date.now();
    job.description ??= "";
    job.retries ??= 0;
  }
}

export function entryOf(job: MapJob): MapEntry {
  const judging = job.status === "running" && !job.moderation;
  return {
    id: job.id, name: job.name, description: job.description ?? "",
    status: job.blocked ? "blocked" : job.status === "done" ? "ready" : job.status === "failed" ? "failed" : job.status === "queued" ? "queued" : judging ? "judging" : "forging",
    stage: job.status === "running" || job.status === "queued" ? job.stage || null : null,
    // the moderator's reason is written for the maker; the rest is our plumbing
    error: job.status === "failed" ? (job.blocked ? job.error : "Something went wrong making this map. You can try it again.") : null,
    createdAt: job.createdAt, updatedAt: job.updatedAt,
    // under the API root, like every /api path the client asks for
    drawingUrl: `/map-forge/${job.id}/drawing.png`,
    bundleUrl: job.status === "done" && job.version ? `${genBase}/${job.id}/${job.version}/bundle.json` : null,
    favorite: !!job.favorite,
    retryable: retryable(job),
  };
}

export const mapJobsOf = (owner: string): MapJob[] => [...jobs.values()].filter((j) => j.owner === owner).sort((a, b) => b.createdAt - a.createdAt);
export const hasOpenMapJobs = (): boolean => [...jobs.values()].some((j) => j.status === "running");
/** A finished map the judges let through. */
export const isReadyMap = (id: string): boolean => { const j = jobs.get(id); return !!j && j.status === "done" && !j.blocked; };
/** The player has a finished map of their own. */
export const hasReadyMap = (owner: string): boolean => [...jobs.values()].some((j) => j.owner === owner && isReadyMap(j.id));

/** A guest who signs in takes their maps along. */
export function moveMapJobs(from: string, to: Player): void {
  let moved = false;
  for (const j of jobs.values()) if (j.owner === from) { j.owner = to.id; j.ownerName = to.name; moved = true; }
  if (moved) persist();
}

/** A renamed player's maps carry the new name to the forge. */
export function renameMapJobsOf(player: Player): void {
  let renamed = false;
  for (const j of jobs.values()) if (j.owner === player.id) { j.ownerName = player.name; renamed = true; }
  if (renamed) persist();
}

/** A swept guest's maps go: their jobs, drawings and every version. */
export function forgetMapJobs(owner: string): void {
  for (const j of [...jobs.values()]) if (j.owner === owner) remove(j);
}

function remove(job: MapJob): void {
  jobs.delete(job.id);
  const qi = queue.indexOf(job.id);
  if (qi >= 0) queue.splice(qi, 1);
  fs.rmSync(jobDir(job.id), { recursive: true, force: true });
  fs.rmSync(path.join(genRoot, job.id), { recursive: true, force: true });
  persist();
}

/** A new map in line: its drawings and strokes on disk, its job queued. */
function queueMap(owner: Pick<Player, "id" | "name">, name: string, description: string, drawing: Buffer, markup: Buffer, strokes: MapStrokes): string {
  const id = `fmap-${crypto.randomBytes(5).toString("hex")}`, now = Date.now();
  fs.mkdirSync(jobDir(id), { recursive: true });
  fs.writeFileSync(path.join(jobDir(id), "drawing.png"), drawing);
  fs.writeFileSync(path.join(jobDir(id), "markup.png"), markup);
  fs.writeFileSync(path.join(jobDir(id), "strokes.json.gz"), zlib.gzipSync(JSON.stringify(strokes), { level: 9 }));
  const job: MapJob = { id, owner: owner.id, ownerName: owner.name, name, description, status: "queued", stage: "waiting in line", error: null, blocked: false, attempts: 0, retries: 0, claimedAt: 0, createdAt: now, updatedAt: now, moderation: null, version: null };
  jobs.set(id, job); queue.push(id); persist();
  return id;
}

/** Checks a payload's files and writes them as a new version; throws with what's wrong. */
export function storeMapFiles(mapId: string, body: unknown): string {
  const b = body as { files?: unknown } | null;
  if (!b || typeof b.files !== "object" || !b.files || Array.isArray(b.files)) throw new Error("payload needs files { path: base64 }");
  const entries = Object.entries(b.files as Record<string, unknown>);
  if (entries.length > MAP_PAYLOAD_MAX.files) throw new Error(`${entries.length} files; at most ${MAP_PAYLOAD_MAX.files}`);
  const files = new Map<string, Buffer>();
  let total = 0;
  for (const [rel, data] of entries) {
    if (!FILE_RE.test(rel) || rel.split("/").some((part) => part === "." || part === "..")) throw new Error(`bad file path: ${rel.slice(0, 80)}`);
    if (typeof data !== "string") throw new Error(`${rel}: contents must be base64`);
    const buf = Buffer.from(data, "base64");
    if (buf.length > MAP_PAYLOAD_MAX.file) throw new Error(`${rel}: ${buf.length} bytes; at most ${MAP_PAYLOAD_MAX.file}`);
    total += buf.length;
    files.set(rel, buf);
  }
  if (total > MAP_PAYLOAD_MAX.bytes) throw new Error(`${total} bytes in all; at most ${MAP_PAYLOAD_MAX.bytes}`);
  const manifest = files.get("bundle.json");
  if (!manifest) throw new Error("payload has no bundle.json");
  let bundle: Record<string, unknown>;
  try { bundle = JSON.parse(manifest.toString("utf8")); } catch { throw new Error("bundle.json is not JSON"); }
  const problems = checkBundle(bundle);
  if (problems.length) throw new Error(`bundle.json: ${problems.join("; ")}`);
  for (const rel of [bundle.stage, bundle.draw, ...(bundle.art as string[])] as string[]) if (!files.has(rel)) throw new Error(`bundle.json names ${rel}, which the payload doesn't have`);
  const version = crypto.randomBytes(4).toString("hex");
  const dir = path.join(genRoot, mapId, version);
  for (const [rel, buf] of files) {
    const out = path.join(dir, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, buf);
  }
  return version;
}

export interface MapForgeOptions { token: string; dataDir: string; genBase: string }

/** Mounts the maker's and the worker's map endpoints; serving map-gen/ is index.ts's (`mapGenDir`). */
export function attachMapForge(api: express.Router, opts: MapForgeOptions): string {
  root = path.join(opts.dataDir, "map-forge");
  genRoot = path.join(opts.dataDir, "map-gen");
  jobsFile = path.join(opts.dataDir, "map-jobs.json");
  genBase = opts.genBase;
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(genRoot, { recursive: true });
  restore();

  const set = (job: MapJob, status: MapJob["status"], stage: string, error: string | null = null): void => {
    job.status = status; job.stage = stage; job.error = error;
    touch(job);
  };

  // a job the worker claimed but never finished goes back in line once; the worker's own limit runs out first
  setInterval(() => {
    for (const job of jobs.values()) {
      if (job.status !== "running" || Date.now() - job.claimedAt <= (MAP_FORGE_JOB_MINUTES + 2) * 60_000) continue;
      console.error(`map-forge: ${job.id} claimed ${Math.round((Date.now() - job.claimedAt) / 60_000)} min ago and never finished`);
      if (job.attempts >= 2) set(job, "failed", "", "gave up after two tries");
      else { queue.push(job.id); set(job, "queued", "back in line"); }
    }
  }, 15_000).unref();

  const maker = (req: express.Request, res: express.Response): Player | null => {
    const player = playerOf(req);
    if (!player) { res.status(401).json({ error: "not signed in" }); return null; }
    return player;
  };
  const own = (req: express.Request, res: express.Response): MapJob | null => {
    const player = maker(req, res);
    if (!player) return null;
    const job = MAP_ID_RE.test(req.params.id) ? jobs.get(req.params.id) : undefined;
    if (!job || job.owner !== player.id) { res.status(404).json({ error: "not one of your maps" }); return null; }
    return job;
  };

  api.get("/map-forge", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    res.json({ canMake: true, maps: mapJobsOf(player.id).map(entryOf) });
  });

  api.post("/map-forge", (req, res) => {
    const player = maker(req, res);
    if (!player) return;
    const body = req.body as { name?: unknown; description?: unknown; drawing?: unknown; markup?: unknown; strokes?: unknown } | null;
    const description = typeof body?.description === "string" ? body.description.trim() : "";
    if (description.length > MAP_DESCRIPTION_MAX) return res.status(400).json({ error: `the description is too long (at most ${MAP_DESCRIPTION_MAX} letters)` });
    const name = typeof body?.name === "string" ? body.name.trim().toUpperCase() : "";
    if (!name || name.length > MAP_NAME_MAX) return res.status(400).json({ error: `the map needs a name of up to ${MAP_NAME_MAX} letters` });
    if (badWordIn(name)) return res.status(400).json({ error: "pick a different name" });
    const drawing = typeof body?.drawing === "string" ? decodePng(body.drawing) : null;
    const markup = typeof body?.markup === "string" ? decodePng(body.markup) : null;
    if (!drawing || !markup) return res.status(400).json({ error: "drawing and markup must be PNGs" });
    const raw = JSON.stringify(body?.strokes ?? null);
    if (raw.length > MAP_STROKES_MAX.bytes) return res.status(413).json({ error: "the drawing's strokes are too big to send" });
    const strokes = parseMapStrokes(body?.strokes);
    if (typeof strokes === "string") return res.status(400).json({ error: `strokes: ${strokes}` });
    if (!spendMap(player.id)) return res.status(429).json({ error: NO_MAPS });
    const id = queueMap(player, name, description, drawing, markup, strokes);
    res.json({ id });
  });

  api.get("/map-forge/:id/drawing.png", (req, res) => {
    const job = own(req, res);
    if (job) res.sendFile(path.join(jobDir(job.id), "drawing.png"));
  });

  // what the maker drew and wrote, to start a copy from
  api.get("/map-forge/:id/source", (req, res) => {
    const job = own(req, res);
    if (!job) return;
    const strokes = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(jobDir(job.id), "strokes.json.gz"))).toString("utf8"));
    res.json({ name: job.name, description: job.description, strokes });
  });

  api.post("/map-forge/:id/favorite", (req, res) => {
    const job = own(req, res);
    if (!job) return;
    if (typeof req.body?.on !== "boolean") return res.status(400).json({ error: "on must be true or false" });
    if (req.body.on && job.status !== "done") return res.status(409).json({ error: "only a finished map can be a favorite" });
    job.favorite = req.body.on;
    touch(job);
    res.json(entryOf(job));
  });

  api.post("/map-forge/:id/retry", (req, res) => {
    const job = own(req, res);
    if (!job) return;
    if (job.status !== "failed" || job.blocked) return res.status(409).json({ error: "only a failed map can be tried again" });
    if (!retryable(job)) return res.status(409).json({ error: "it was already tried again" });
    job.attempts = 0; job.retries++; queue.push(job.id); set(job, "queued", "waiting in line");
    res.json(entryOf(job));
  });

  api.delete("/map-forge/:id", (req, res) => {
    const job = own(req, res);
    if (!job) return;
    remove(job);
    res.status(204).end();
  });

  // the worker
  const forgeAuth = (req: express.Request, res: express.Response): boolean => {
    const t = req.get("x-forge-token") ?? "";
    if (!opts.token || t !== opts.token) { res.status(401).json({ error: "bad forge token" }); return false; }
    return true;
  };
  const running = (req: express.Request, res: express.Response): MapJob | null => {
    if (!forgeAuth(req, res)) return null;
    const job = jobs.get(req.params.id);
    if (!job || job.status !== "running") { res.status(409).json({ error: "job not running" }); return null; }
    return job;
  };

  api.get("/forge/map-jobs/next", (req, res) => {
    if (!forgeAuth(req, res)) return;
    workerPolled();
    const id = queue.shift();
    const job = id ? jobs.get(id) : undefined;
    if (!job) return res.status(204).end();
    job.claimedAt = Date.now(); job.attempts++;
    set(job, "running", job.moderation ? "being made" : "being judged");
    res.json({ id: job.id, mapId: job.id, name: job.name, description: job.description, playerName: job.ownerName, attempts: job.attempts, moderated: !!job.moderation });
  });
  for (const file of ["drawing.png", "markup.png"]) {
    api.get(`/forge/map-jobs/:id/${file}`, (req, res) => {
      if (!forgeAuth(req, res)) return;
      const job = jobs.get(req.params.id);
      if (!job) return res.status(404).end();
      res.sendFile(path.join(jobDir(job.id), file));
    });
  }
  api.get("/forge/map-jobs/:id/strokes.json", (req, res) => {
    if (!forgeAuth(req, res)) return;
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).end();
    res.type("json").send(zlib.gunzipSync(fs.readFileSync(path.join(jobDir(job.id), "strokes.json.gz"))));
  });
  api.post("/forge/map-jobs/:id/progress", (req, res) => {
    const job = running(req, res);
    if (!job) return;
    set(job, "running", String(req.body?.stage ?? "").slice(0, 80));
    res.status(204).end();
  });
  api.post("/forge/map-jobs/:id/moderation", (req, res) => {
    const job = running(req, res);
    if (!job) return;
    if (job.moderation) return res.status(409).json({ error: "already moderated" });
    const { harsh, lenient } = req.body ?? {};
    if (!isJudgement(harsh, VERDICTS) || !isJudgement(lenient, VERDICTS)) return res.status(400).json({ error: "harsh and lenient judgements required" });
    job.moderation = { harsh, lenient };
    const d = decide(job.owner, { mapId: job.id }, job.moderation);
    if (d.blocked) { job.blocked = true; set(job, "failed", "", blockedError(d.flags).replace("character", "map")); }
    else touch(job);
    res.json({ blocked: d.blocked, held: d.held, before: d.before, after: d.after });
  });
  api.post("/forge/map-jobs/:id/fail", (req, res) => {
    const job = running(req, res);
    if (!job) return;
    const error = String(req.body?.error ?? "couldn't be made").slice(0, 2000);
    console.error(`map-forge: ${job.id} failed: ${error}`);
    set(job, "failed", "", error);
    res.status(204).end();
  });
  api.post("/forge/map-jobs/:id/complete", (req, res) => {
    const job = running(req, res);
    if (!job) return;
    if (!job.moderation) return res.status(409).json({ error: "a map can't be finished before the judges have seen it" });
    try {
      job.version = storeMapFiles(job.id, req.body);
      set(job, "done", "");
      res.status(204).end();
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });
  // a finished map's files replaced by hand (the token's holder only), as a new version; the old one goes
  api.post("/forge/map-jobs/:id/revise", (req, res) => {
    if (!forgeAuth(req, res)) return;
    const job = jobs.get(req.params.id);
    if (!job || job.status !== "done" || !job.version) return res.status(409).json({ error: "only a finished map can be revised" });
    try {
      const old = job.version;
      job.version = storeMapFiles(job.id, req.body);
      fs.rmSync(path.join(genRoot, job.id, old), { recursive: true, force: true });
      touch(job);
      res.json(entryOf(job));
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });
  // a map put back on a maker's account from its files (one deleted by mistake, kept by the worker): the token's
  // holder only; it goes through the judges and the forge like any new map
  api.post("/forge/map-jobs/import", (req, res) => {
    if (!forgeAuth(req, res)) return;
    const b = req.body as { owner?: unknown; ownerName?: unknown; name?: unknown; description?: unknown; drawing?: unknown; markup?: unknown; strokes?: unknown } | null;
    const owner = typeof b?.owner === "string" ? b.owner : "", ownerName = typeof b?.ownerName === "string" ? b.ownerName : "";
    const name = typeof b?.name === "string" ? b.name.trim().toUpperCase() : "";
    const description = typeof b?.description === "string" ? b.description.trim() : "";
    const drawing = typeof b?.drawing === "string" ? decodePng(b.drawing) : null;
    const markup = typeof b?.markup === "string" ? decodePng(b.markup) : null;
    const strokes = parseMapStrokes(b?.strokes);
    if (!owner || !ownerName || !name || name.length > MAP_NAME_MAX || description.length > MAP_DESCRIPTION_MAX || !drawing || !markup || typeof strokes === "string") {
      return res.status(400).json({ error: typeof strokes === "string" ? `strokes: ${strokes}` : "owner, ownerName, name, drawing, markup and strokes are required" });
    }
    const id = queueMap({ id: owner, name: ownerName }, name, description, drawing, markup, strokes);
    res.json({ id });
  });

  // a failure that was the site's fault: the token's holder sends it back for the maker
  api.post("/forge/map-jobs/:id/requeue", (req, res) => {
    if (!forgeAuth(req, res)) return;
    const job = jobs.get(req.params.id);
    if (!job || job.status !== "failed" || job.blocked) return res.status(409).json({ error: "only a failed, unblocked map goes back" });
    job.attempts = 0; queue.push(job.id); set(job, "queued", "back in line");
    res.json(entryOf(job));
  });

  return genRoot;
}

