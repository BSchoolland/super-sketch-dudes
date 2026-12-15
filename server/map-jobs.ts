import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import type express from "express";
import type { Player } from "../shared/account";
import { MAP_JOB_MINUTES } from "../shared/config";
import { MAP_NAME_MAX, MAP_STROKES_MAX, parseMapStrokes, type MapStrokes } from "../shared/map-strokes";
import sharp from "sharp";
import { checkBundle } from "../shared/gen/map-load";
import { isJudgement, VERDICTS, type Judgements } from "../shared/moderation";
import type { RoomMap } from "../shared/lobby";
import { blockedError, decide } from "./moderation";
import { badWordIn } from "./name-filter";
import { playerOf } from "./auth";
import { decodePng } from "./characters";
import { workerPolled, workerUnavailable } from "./worker-watch";
import { spendsTheWeekToo } from "./budget";
import { spendMap } from "./bounties";
import { requireToken } from "./worker-auth";

/**
 * Player-made maps (docs/MAP-GENERATOR.md): a player submits a two-layer drawing, the judges look at it, the worker on
 * Ben's machine makes it a stage with the map generator and posts the files back, and the site serves them. Like the
 * character generator, the worker polls with the generator token and nothing here calls out to it. Sending a map spends
 * one of the player's map generations (server/bounties.ts: bounties pay them); staff and a dev server's players make
 * maps without one. A map that fails through no fault of the player's goes back once, free (TRY AGAIN), like a
 * character.
 *
 * A map job is claimed only while the character generator isn't resting, and each claim spends MAP_CLAIM_COST of the
 * generator's week (server/budget.ts). Every member's offerable maps are on offer in the rooms they're in (`roomMaps`).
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
  /** Bumped by anything that changes it later (sharing, holds), so it says nothing about how long making it took. */
  updatedAt: number;
  /** When the worker last finished it; absent on maps finished before this was recorded. */
  doneAt?: number;
  moderation: Judgements | null;
  /** The live version's folder name under map-gen/<id>/, once one is made. Earlier versions stay on disk. */
  version: string | null;
  /** One judge flagged it (or Ben held it): its maker can play it, nobody else is offered it, until Ben releases it. */
  held?: true;
  /** Its maker unticked SHARE WITH EVERYONE: theirs alone, like a held one, until they tick it again. */
  private?: true;
  /** Every time the worker claimed it: each spends MAP_CLAIM_COST of the generator's week. */
  claims: number[];
}

export interface MapEntry {
  id: string; name: string; description: string;
  status: "queued" | "judging" | "making" | "ready" | "failed" | "blocked";
  stage: string | null; error: string | null;
  /** Failed through no fault of the maker, and not sent back yet: TRY AGAIN sends it back once without spending a map generation. */
  retryable: boolean;
  createdAt: number; updatedAt: number;
  drawingUrl: string; bundleUrl: string | null;
  /** Its picture once it's made (the generator's pick from the map in play), under the API root. */
  thumbUrl: string | null;
  /** When it should be ready, while it's in line or being made. */
  readyAt: number | null;
  /** When the worker took it, while it's being made. */
  startedAt: number | null;
  /** Made and offered to everyone (not held, not private): in COMMUNITY, with a share link that opens. */
  shared: boolean;
  /** SHARE WITH EVERYONE, as its maker left it. */
  public: boolean;
}

/** Everyone's map, offered to play in MAPS' COMMUNITY tab: how many players saved it, whether the caller did, whether it's a BEST pick. */
export interface CommunityMap { id: string; name: string; description: string; maker: string; bundleUrl: string; thumbUrl: string; createdAt: number; saves: number; saved: boolean; best: boolean }

/**
 * What one map claim spends of the generator's weekly budget, in character claims: a map session runs 10-15 minutes of
 * Opus against a character's 5-7, and cost about twice as much on the first ones (OVERPASS $3.25, SIR POINTY $1.71).
 */
export const MAP_CLAIM_COST = 2;
/** Generous on purpose (developer tool): one payload, its files, one file. */
export const MAP_PAYLOAD_MAX = { bytes: 60_000_000, files: 400, file: 25_000_000 };
/** Generous (developer tool): a map can take more explaining than a character. */
export const MAP_DESCRIPTION_MAX = 2000;
const MAP_ID_RE = /^fmap-[0-9a-f]{10}$/;
/** A map's card picture, the size the shipped maps' are. */
const THUMB = { w: 640, h: 400 };
/** Why a map can't be sent: the player holds no map generations. */
export const NO_MAPS = "you have no map generations: bounties earn them";
/** A payload's relative path: folders and a file name of plain characters, no dot-dot, no leading slash. */
const FILE_RE = /^(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)+$/;

const jobs = new Map<string, MapJob>();
const queue: string[] = [];
let root = "", genRoot = "", jobsFile = "", genBase = "";

/** Told whose maps changed (made, deleted, held, released, renamed, moved), so the rooms they're in offer the change. */
const listeners: ((owner: string) => void)[] = [];
export const onMapsChanged = (f: (owner: string) => void): void => { listeners.push(f); };
export const mapsChanged = (owner: string): void => { for (const f of listeners) f(owner); };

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
    job.claims ??= job.claimedAt ? [job.claimedAt] : [];
    job.retries ??= 0;
  }
}

export function entryOf(job: MapJob): MapEntry {
  const judging = job.status === "running" && !job.moderation;
  return {
    id: job.id, name: job.name, description: job.description ?? "",
    status: job.blocked ? "blocked" : job.status === "done" ? "ready" : job.status === "failed" ? "failed" : job.status === "queued" ? "queued" : judging ? "judging" : "making",
    stage: job.status === "running" || job.status === "queued" ? job.stage || null : null,
    // the moderator's reason is written for the maker; the rest is our plumbing
    error: job.status === "failed" ? (job.blocked ? job.error : retryable(job) ? "Something went wrong making this map. You can try it again." : "Something went wrong making this map again. Sorry!") : null,
    retryable: retryable(job),
    createdAt: job.createdAt, updatedAt: job.updatedAt,
    // under the API root, like every /api path the client asks for
    drawingUrl: `/maps/${job.id}/drawing.png`,
    bundleUrl: bundleUrlOf(job),
    thumbUrl: made(job) ? thumbUrlOf(job) : null,
    readyAt: readyAt(job),
    startedAt: job.status === "running" ? job.claimedAt : null,
    shared: offerable(job),
    public: !job.private,
  };
}

/** How long a map takes to make once claimed: the middle of the last finished ones, or MAP_TYPICAL_MS before any. */
const MAP_TYPICAL_MS = 15 * 60_000;
function typicalMs(): number {
  const took = [...jobs.values()].flatMap((j) => (j.status === "done" && j.doneAt && j.claims.length ? [{ doneAt: j.doneAt, ms: j.doneAt - j.claims[j.claims.length - 1] }] : []))
    .sort((a, b) => b.doneAt - a.doneAt).slice(0, 20).map((t) => t.ms).filter((ms) => ms > 0).sort((a, b) => a - b);
  return took.length ? took[Math.floor(took.length / 2)] : MAP_TYPICAL_MS;
}
/** When a map in line or being made should be ready: being made, its claim plus the usual; in line, behind the ones ahead of it, MAP_SLOTS at a time. */
const MAP_SLOTS = 2;
function readyAt(job: MapJob): number | null {
  const now = Date.now(), typical = typicalMs();
  if (job.status === "running") return Math.max(now + 60_000, job.claimedAt + typical);
  if (job.status !== "queued") return null;
  const ahead = queue.indexOf(job.id);
  return now + (Math.floor(Math.max(0, ahead) / MAP_SLOTS) + 1) * typical;
}

const bundleUrlOf = (job: MapJob): string | null => (job.status === "done" && job.version ? `${genBase}/${job.id}/${job.version}/bundle.json` : null);
/** Made and playable by its maker. */
export const made = (job: MapJob): boolean => job.status === "done" && !!job.version && !job.blocked;
/** Made, and nothing the judges, Ben or its maker said keeps it from other players. */
export const offerable = (job: MapJob): boolean => made(job) && !job.held && !job.private;
const thumbUrlOf = (job: MapJob): string => `/maps/${job.id}/thumb.webp`;
/** A map by id, whatever its state. */
export const mapJob = (id: string): MapJob | undefined => (MAP_ID_RE.test(id) ? jobs.get(id) : undefined);
/** Every map anyone may be offered. */
export const offerableMaps = (): MapJob[] => [...jobs.values()].filter(offerable);
/** A made map as a room offers it. */
export const roomMapOf = (job: MapJob): RoomMap => ({ id: job.id, name: job.name, maker: job.ownerName, bundleUrl: bundleUrlOf(job)!, thumbUrl: thumbUrlOf(job) });


/** The week's map claims, each counted MAP_CLAIM_COST times, for the generator's budget. */
const mapClaims = (): { claims: number[] }[] => [...jobs.values()].map((j) => ({ claims: j.claims.flatMap((t) => Array<number>(MAP_CLAIM_COST).fill(t)) }));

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
  if (moved) { persist(); mapsChanged(from); mapsChanged(to.id); }
}

/** A renamed player's maps carry the new name to the map generator. */
export function renameMapJobsOf(player: Player): void {
  let renamed = false;
  for (const j of jobs.values()) if (j.owner === player.id) { j.ownerName = player.name; renamed = true; }
  if (renamed) { persist(); mapsChanged(player.id); }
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
  mapsChanged(job.owner);
}

/** A new map in line: its drawings and strokes on disk, its job queued. */
function queueMap(owner: Pick<Player, "id" | "name">, name: string, description: string, drawing: Buffer, markup: Buffer, strokes: MapStrokes): string {
  const id = `fmap-${crypto.randomBytes(5).toString("hex")}`, now = Date.now();
  fs.mkdirSync(jobDir(id), { recursive: true });
  fs.writeFileSync(path.join(jobDir(id), "drawing.png"), drawing);
  fs.writeFileSync(path.join(jobDir(id), "markup.png"), markup);
  fs.writeFileSync(path.join(jobDir(id), "strokes.json.gz"), zlib.gzipSync(JSON.stringify(strokes), { level: 9 }));
  const job: MapJob = { id, owner: owner.id, ownerName: owner.name, name, description, status: "queued", stage: "waiting in line", error: null, blocked: false, attempts: 0, retries: 0, claimedAt: 0, claims: [], createdAt: now, updatedAt: now, moderation: null, version: null };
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
  for (const rel of [bundle.stage, bundle.draw, ...(bundle.art as string[]), ...(bundle.thumb ? [bundle.thumb as string] : [])] as string[]) if (!files.has(rel)) throw new Error(`bundle.json names ${rel}, which the payload doesn't have`);
  const version = crypto.randomBytes(4).toString("hex");
  const dir = path.join(genRoot, mapId, version);
  for (const [rel, buf] of files) {
    const out = path.join(dir, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, buf);
  }
  return version;
}

/** `resting`: whether the character generator is resting (server/character-jobs.ts `generatorResting`); maps aren't claimed then. */
export interface MapJobOptions { token: string; dataDir: string; genBase: string; resting: (now: number) => boolean }

/** Mounts the maker's and the worker's map endpoints; serving map-gen/ is index.ts's (`mapGenDir`). */
export function attachMapJobs(api: express.Router, opts: MapJobOptions): string {
  root = path.join(opts.dataDir, "map-drawings");
  genRoot = path.join(opts.dataDir, "map-gen");
  jobsFile = path.join(opts.dataDir, "map-jobs.json");
  genBase = opts.genBase;
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(genRoot, { recursive: true });
  restore();
  spendsTheWeekToo(mapClaims);

  const set = (job: MapJob, status: MapJob["status"], stage: string, error: string | null = null): void => {
    job.status = status; job.stage = stage; job.error = error;
    if (status === "done") job.doneAt = Date.now();
    touch(job);
  };

  // a job the worker claimed but never finished goes back in line once; the worker's own limit runs out first
  setInterval(() => {
    for (const job of jobs.values()) {
      if (job.status !== "running" || Date.now() - job.claimedAt <= (MAP_JOB_MINUTES + 2) * 60_000) continue;
      console.error(`map jobs: ${job.id} claimed ${Math.round((Date.now() - job.claimedAt) / 60_000)} min ago and never finished`);
      if (job.attempts >= 2) set(job, "failed", "", "gave up after two tries");
      else { queue.push(job.id); set(job, "queued", "back in line"); }
    }
  }, 15_000).unref();

  const signedIn = (req: express.Request, res: express.Response): Player | null => {
    const player = playerOf(req);
    if (!player) { res.status(401).json({ error: "not signed in" }); return null; }
    return player;
  };
  const own = (req: express.Request, res: express.Response): MapJob | null => {
    const player = signedIn(req, res);
    if (!player) return null;
    const job = MAP_ID_RE.test(req.params.id) ? jobs.get(req.params.id) : undefined;
    if (!job || job.owner !== player.id) { res.status(404).json({ error: "not one of your maps" }); return null; }
    return job;
  };

  api.get("/maps", (req, res) => {
    const player = signedIn(req, res);
    if (player) res.json({ maps: mapJobsOf(player.id).map(entryOf) });
  });


  api.post("/maps", (req, res) => {
    const player = signedIn(req, res);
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

  api.get("/maps/:id/drawing.png", (req, res) => {
    const job = own(req, res);
    if (job) res.sendFile(path.join(jobDir(job.id), "drawing.png"));
  });

  // what the maker drew and wrote, to start a copy from
  // its maker's (COPY & EDIT) or anyone's offerable map (COPY DRAWING)
  api.get("/maps/:id/source", (req, res) => {
    const player = signedIn(req, res);
    if (!player) return;
    const job = mapJob(req.params.id);
    if (!job || !(job.owner === player.id || offerable(job))) return res.status(404).json({ error: "no such map" });
    const strokes = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(jobDir(job.id), "strokes.json.gz"))).toString("utf8"));
    res.json({ name: job.name, description: job.description, strokes });
  });

  // a map's card in the stage select: anyone's offerable map (a room's members fetch each other's), and the maker's own
  api.get("/maps/:id/thumb.webp", (req, res, next) => {
    const job = MAP_ID_RE.test(req.params.id) ? jobs.get(req.params.id) : undefined;
    if (!job || !(offerable(job) || (made(job) && job.owner === playerOf(req)?.id))) return res.status(404).json({ error: "no such map" });
    // the generator's pick from the map in play (bundle.json's thumb); a map made before it picked one shows its drawing
    const version = path.join(genRoot, job.id, job.version!);
    const picked = (JSON.parse(fs.readFileSync(path.join(version, "bundle.json"), "utf8")) as { thumb?: string }).thumb;
    const file = path.join(jobDir(job.id), picked ? `thumb-${job.version}.webp` : "thumb.webp");
    const ready = fs.existsSync(file) ? Promise.resolve() : sharp(picked ? path.join(version, picked) : path.join(jobDir(job.id), "drawing.png")).resize(THUMB.w, THUMB.h, { fit: "inside" }).webp({ quality: 80 }).toFile(file).then(() => {});
    // asked again each time, so a hold or a delete stops it at once
    ready.then(() => res.sendFile(file, { headers: { "cache-control": "no-cache" } }), next);
  });

  // SHARE WITH EVERYONE: { public: false } keeps it to its maker
  api.post("/maps/:id/public", (req, res) => {
    const job = own(req, res);
    if (!job) return;
    if (typeof req.body?.public !== "boolean") return res.status(400).json({ error: "public: true or false" });
    if (req.body.public) delete job.private; else job.private = true;
    touch(job);
    mapsChanged(job.owner);
    res.json(entryOf(job));
  });

  api.post("/maps/:id/retry", (req, res) => {
    const job = own(req, res);
    if (!job) return;
    if (job.status !== "failed" || job.blocked) return res.status(409).json({ error: "only a failed map can be tried again" });
    if (!retryable(job)) return res.status(409).json({ error: "it was already tried again" });
    job.attempts = 0; job.retries++; queue.push(job.id); set(job, "queued", "waiting in line");
    res.json(entryOf(job));
  });

  api.delete("/maps/:id", (req, res) => {
    const job = own(req, res);
    if (!job) return;
    remove(job);
    res.status(204).end();
  });

  // the worker
  const workerAuth = (req: express.Request, res: express.Response): boolean => requireToken(req, res, opts.token);
  const running = (req: express.Request, res: express.Response): MapJob | null => {
    if (!workerAuth(req, res)) return null;
    const job = jobs.get(req.params.id);
    if (!job || job.status !== "running") { res.status(409).json({ error: "job not running" }); return null; }
    return job;
  };

  api.get("/worker/map-jobs/next", (req, res) => {
    if (!workerAuth(req, res)) return;
    workerPolled();
    if (opts.resting(Date.now())) return res.status(204).end();
    const id = queue.shift();
    const job = id ? jobs.get(id) : undefined;
    if (!job) return res.status(204).end();
    job.claimedAt = Date.now(); job.attempts++;
    job.claims.push(job.claimedAt);
    set(job, "running", job.moderation ? "reading the drawing" : "being judged");
    res.json({ id: job.id, mapId: job.id, name: job.name, description: job.description, playerName: job.ownerName, attempts: job.attempts, moderated: !!job.moderation });
  });
  for (const file of ["drawing.png", "markup.png"]) {
    api.get(`/worker/map-jobs/:id/${file}`, (req, res) => {
      if (!workerAuth(req, res)) return;
      const job = jobs.get(req.params.id);
      if (!job) return res.status(404).end();
      res.sendFile(path.join(jobDir(job.id), file));
    });
  }
  api.get("/worker/map-jobs/:id/strokes.json", (req, res) => {
    if (!workerAuth(req, res)) return;
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).end();
    res.type("json").send(zlib.gunzipSync(fs.readFileSync(path.join(jobDir(job.id), "strokes.json.gz"))));
  });
  api.post("/worker/map-jobs/:id/progress", (req, res) => {
    const job = running(req, res);
    if (!job) return;
    set(job, "running", String(req.body?.stage ?? "").slice(0, 80));
    res.status(204).end();
  });
  api.post("/worker/map-jobs/:id/moderation", (req, res) => {
    const job = running(req, res);
    if (!job) return;
    if (job.moderation) return res.status(409).json({ error: "already moderated" });
    const { harsh, lenient } = req.body ?? {};
    if (!isJudgement(harsh, VERDICTS) || !isJudgement(lenient, VERDICTS)) return res.status(400).json({ error: "harsh and lenient judgements required" });
    job.moderation = { harsh, lenient };
    const d = decide(job.owner, { mapId: job.id }, job.moderation);
    if (d.held) job.held = true;
    if (d.blocked) { job.blocked = true; set(job, "failed", "", blockedError(d.flags).replace("character", "map")); }
    else touch(job);
    res.json({ blocked: d.blocked, held: d.held, before: d.before, after: d.after });
  });
  api.post("/worker/map-jobs/:id/fail", (req, res) => {
    const job = running(req, res);
    if (!job) return;
    const error = String(req.body?.error ?? "couldn't be made").slice(0, 2000);
    console.error(`map jobs: ${job.id} failed: ${error}`);
    set(job, "failed", "", error);
    res.status(204).end();
  });
  api.post("/worker/map-jobs/:id/complete", (req, res) => {
    const job = running(req, res);
    if (!job) return;
    if (!job.moderation) return res.status(409).json({ error: "a map can't be finished before the judges have seen it" });
    try {
      job.version = storeMapFiles(job.id, req.body);
      set(job, "done", "");
      mapsChanged(job.owner);
      res.status(204).end();
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });
  // a finished map's files replaced by hand (the token's holder only), as a new version; the old one goes
  api.post("/worker/map-jobs/:id/revise", (req, res) => {
    if (!workerAuth(req, res)) return;
    const job = jobs.get(req.params.id);
    if (!job || job.status !== "done" || !job.version) return res.status(409).json({ error: "only a finished map can be revised" });
    try {
      const old = job.version;
      job.version = storeMapFiles(job.id, req.body);
      fs.rmSync(path.join(genRoot, job.id, old), { recursive: true, force: true });
      touch(job);
      mapsChanged(job.owner);
      res.json(entryOf(job));
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });
  // a map put back on a maker's account from its files (one deleted by mistake, kept by the worker): the token's
  // holder only; it goes through the judges and the map generator like any new map
  api.post("/worker/map-jobs/import", (req, res) => {
    if (!workerAuth(req, res)) return;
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

  // the worker couldn't make it for a reason that isn't the map's (its agent out of usage, judges that can't run): back
  // to the front of the line as if never claimed. With { until, retryAt } the agent is out of usage, as for characters.
  api.post("/worker/map-jobs/:id/release", (req, res) => {
    const job = running(req, res);
    if (!job) return;
    const { until = null, retryAt } = req.body ?? {};
    if (retryAt !== undefined && ((until !== null && !Number.isFinite(until)) || !Number.isFinite(retryAt))) return res.status(400).json({ error: "until (epoch ms or null) and retryAt (epoch ms), or neither" });
    job.claims.pop();
    job.attempts--;
    queue.unshift(job.id);
    if (retryAt !== undefined) workerUnavailable({ until, retryAt });
    set(job, "queued", "waiting in line");
    res.status(204).end();
  });

  // the auto moderator held it, or Ben: out of every room but its maker's own; Ben's release lets it back in
  for (const [route, held] of [["hold", true], ["release-hold", false]] as const) {
    api.post(`/worker/map-jobs/:id/${route}`, (req, res) => {
      if (!workerAuth(req, res)) return;
      const job = jobs.get(req.params.id);
      if (!job) return res.status(404).json({ error: "no such map" });
      if (held) job.held = true; else delete job.held;
      touch(job);
      mapsChanged(job.owner);
      res.json(entryOf(job));
    });
  }

  // a failure that was the site's fault: the token's holder sends it back for the maker
  api.post("/worker/map-jobs/:id/requeue", (req, res) => {
    if (!workerAuth(req, res)) return;
    const job = jobs.get(req.params.id);
    if (!job || job.status !== "failed" || job.blocked) return res.status(409).json({ error: "only a failed, unblocked map goes back" });
    job.attempts = 0; queue.push(job.id); set(job, "queued", "back in line");
    res.json(entryOf(job));
  });

  return genRoot;
}

