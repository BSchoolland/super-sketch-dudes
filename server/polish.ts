import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type express from "express";
import type { LibraryEntry } from "../shared/account";
import { buildGenerated, hasOwnSounds, soundSlot, SOUND_SLOT_WORDS, type GeneratedBundle, type SoundCue } from "../shared/gen/load";
import { playChanges } from "../shared/gen/same-play";
import { POLISH_JOB_MINUTES } from "../shared/config";
import type { WideEvent } from "../shared/wide";
import { carryEvent, finish } from "./events";
import { busyForPolish, madeJobOf, onCharacterMade, type CharacterJob } from "./character-jobs";
import { workerPolled, workerUnavailable } from "./worker-watch";
import { findCharacter, savedOf, setPolishing, upsertCharacter } from "./library";
import { requireToken } from "./worker-auth";
import { playerOf } from "./auth";

/**
 * The character generator's second pass: a made character gets its own sounds and a taunt. Every character the character generator
 * finishes is queued here; the worker claims a job only while no character is waiting and the generator isn't resting,
 * so it never takes the generator from making characters. The character plays throughout (`polishing` on its library
 * entry); the pass ends in a new version of it with the same gameplay, or fails and the character stays as it was.
 */
export interface PolishJob {
  id: string;
  fighterId: string;
  /** The character job that made it, whose agent session the pass resumes when the worker still has it. */
  firstPassJobId: string | null;
  /** The version it starts from: one that lands on a character no longer on it (revised, deleted) fails. */
  baseUrl: string;
  /** "asked": its owner asked for it (ADD SOUNDS on a character without its sounds), in line with "made". */
  origin: "made" | "asked" | "backfill";
  status: "queued" | "running" | "done" | "failed";
  stage: string;
  stageAt: number;
  error: string | null;
  createdAt: number;
  claimedAt: number;
  attempts: number;
  result: { bundleUrl: string } | null;
}

/** A finished pass's upload: the module with its taunt, the taunt's cells (base64 PNG), its sounds (base64 MP3). */
export interface PolishPayload {
  source: string;
  cells: Record<string, string>;
  sounds: Record<string, { file: string; on: SoundCue["on"]; gain: number }>;
  /** The cell the win celebration strikes. */
  win?: string;
  report?: unknown;
}

const SOUND_MAX_BYTES = 160_000, SOUNDS_MAX = 24;
/** Each pass draws two or more images; Codex rate-limited them after hours of 16 backfills an hour. */
export const BACKFILL_GAP_MS = 8 * 60_000;

const jobs = new Map<string, PolishJob>();
const events = new Map<string, WideEvent>();
let genDir = "", genBase = "", jobsFile = "";

const isOpen = (j: PolishJob): boolean => j.status === "queued" || j.status === "running";
export const polishJobOf = (id: string): PolishJob | undefined => jobs.get(id);
export const openPolishOf = (fighterId: string): PolishJob | undefined => [...jobs.values()].find((j) => j.fighterId === fighterId && isOpen(j));

function persist(): void {
  if (jobsFile) fs.writeFileSync(jobsFile, JSON.stringify([...jobs.values()]));
}

/** The pass's event: new when it's queued, the same one again after a restart. */
function jobEvent(job: PolishJob, parent: string | null, owner: string | null): { event: WideEvent; resumed: boolean } {
  const c = carryEvent(`polish:${job.id}`, "polish", `polish-${job.id}`, parent);
  if (!c.resumed) c.event.set("job", { id: job.id, fighterId: job.fighterId, firstPassJob: job.firstPassJobId, origin: job.origin, base: job.baseUrl }).set("owner", owner).set("timeline", []);
  events.set(job.id, c.event);
  return c;
}

function record(job: PolishJob): void {
  const e = events.get(job.id);
  if (!e) return;
  const timeline = e.business.timeline as { status: string; stage: string; at: number }[];
  const last = timeline[timeline.length - 1];
  if ((!last || last.status !== job.status || last.stage !== job.stage) && timeline.length < 60) timeline.push({ status: job.status, stage: job.stage, at: Date.now() - e.t0 });
  e.set("attempts", job.attempts);
  if (job.claimedAt) e.set("queuedMs", job.claimedAt - job.createdAt);
  if (job.status === "done") {
    e.set("result", { message: `${job.fighterId} polished in ${Math.round((Date.now() - job.createdAt) / 1000)} s`, bundleUrl: job.result?.bundleUrl ?? null });
    finish(e); events.delete(job.id);
  } else if (job.status === "failed") {
    e.issue("error", "failed", job.error ?? "no reason given");
    finish(e); events.delete(job.id);
  }
}

function setStatus(job: PolishJob, status: PolishJob["status"], stage: string, error: string | null = null): void {
  if (stage !== job.stage) job.stageAt = Date.now();
  job.status = status; job.stage = stage; job.error = error;
  // the flag follows the job; a character gone from every library has none to clear
  if (!isOpen(job) && findCharacter(job.fighterId)?.polishing) setPolishing(job.fighterId, false);
  persist();
  record(job);
}

/** Queues the second pass on a made character; its library entry shows `polishing` until the pass ends. */
export function enqueuePolish(spec: { entry: LibraryEntry; firstPassJobId: string | null; origin: PolishJob["origin"]; parent: string | null }): PolishJob {
  const { entry } = spec;
  if (entry.status !== "ready" || !entry.bundleUrl) throw new Error(`${entry.id} isn't a finished character`);
  if (openPolishOf(entry.id)) throw new Error(`${entry.id} already has its second pass queued or running`);
  const now = Date.now();
  const job: PolishJob = {
    id: crypto.randomBytes(6).toString("hex"), fighterId: entry.id, firstPassJobId: spec.firstPassJobId, baseUrl: entry.bundleUrl, origin: spec.origin,
    status: "queued", stage: "waiting in line", stageAt: now, error: null, createdAt: now, claimedAt: 0, attempts: 0, result: null,
  };
  jobs.set(job.id, job);
  jobEvent(job, spec.parent, entry.owner);
  setPolishing(entry.id, true);
  persist();
  record(job);
  return job;
}

/** The job the worker should take next: made and asked-for characters first come, first served, then backfills, one every BACKFILL_GAP_MS. Null while `busy` says the generator is needed elsewhere. */
export function nextPolishJob(busy: string | null, now: number): PolishJob | null {
  if (busy) return null;
  const waiting = [...jobs.values()].filter((j) => j.status === "queued").sort((a, b) => a.createdAt - b.createdAt);
  const players = waiting.find((j) => j.origin !== "backfill");
  if (players) return players;
  const lastBackfill = Math.max(0, ...[...jobs.values()].filter((j) => j.origin === "backfill").map((j) => j.claimedAt));
  return now - lastBackfill >= BACKFILL_GAP_MS ? waiting[0] ?? null : null;
}

const bundleDir = (fighterId: string, bundleUrl: string): string => path.join(genDir, fighterId, path.basename(path.dirname(bundleUrl)));
const readBundle = (fighterId: string, bundleUrl: string): GeneratedBundle => JSON.parse(fs.readFileSync(path.join(bundleDir(fighterId, bundleUrl), "bundle.json"), "utf8"));

/** Whether a character's current version already has its own sounds. */
function hasSounds(entry: LibraryEntry): boolean {
  return hasOwnSounds(readBundle(entry.id, entry.bundleUrl!));
}

/**
 * The polished version of the character `job` started from: its cells and sheet, the pass's taunt cells, the new module,
 * the same CPU study (the gameplay is the same, which is checked), its sounds under sfx/. Written under a new URL; the
 * library is left to the caller. Throws, writing nothing, when the character moved on or the upload is wrong.
 */
export async function polishCharacter(job: PolishJob, body: unknown): Promise<{ bundleUrl: string; sheetUrl: string | null }> {
  const entry = findCharacter(job.fighterId);
  if (!entry || entry.deleted) throw new Error(`${job.fighterId} was deleted while its second pass ran`);
  if (entry.bundleUrl !== job.baseUrl) throw new Error(`${job.fighterId} changed while its second pass ran (it was ${job.baseUrl}, now ${entry.bundleUrl})`);
  const b = body as Partial<PolishPayload> | null;
  if (!b || typeof b.source !== "string" || !b.source) throw new Error("source required");
  if (!b.cells || typeof b.cells !== "object") throw new Error("cells required (the taunt's, by name)");
  if (!b.sounds || typeof b.sounds !== "object") throw new Error("sounds required");
  for (const [c, v] of Object.entries(b.cells)) {
    if (!/^(taunt(-[\w-]+)?|win)$/.test(c)) throw new Error(`cell ${c}: the second pass only adds taunt cells and a win cell`);
    if (typeof v !== "string" || !isPng(Buffer.from(v, "base64"))) throw new Error(`cell ${c} isn't a PNG`);
  }
  const sounds = Object.entries(b.sounds);
  if (sounds.length > SOUNDS_MAX) throw new Error(`${sounds.length} sounds: ${SOUNDS_MAX} at most`);
  const files: Record<string, Buffer> = {};
  for (const [slot, s] of sounds) {
    if (!soundSlot(slot)) throw new Error(`sound slot ${slot}: not ${SOUND_SLOT_WORDS}`);
    const f = Buffer.from(typeof s?.file === "string" ? s.file : "", "base64");
    if (!isMp3(f)) throw new Error(`sound ${slot} isn't an MP3`);
    if (f.length > SOUND_MAX_BYTES) throw new Error(`sound ${slot} is ${f.length} bytes: ${SOUND_MAX_BYTES} at most`);
    files[slot] = f;
  }

  const oldVer = path.basename(path.dirname(job.baseUrl));
  const oldDir = bundleDir(job.fighterId, job.baseUrl);
  const old = readBundle(job.fighterId, job.baseUrl);
  const hash = crypto.createHash("sha1").update(b.source).update(oldVer);
  for (const c of Object.keys(b.cells).sort()) hash.update(c).update(b.cells[c]);
  if (b.win !== undefined) hash.update(`win:${b.win}`);
  for (const [slot, s] of sounds.sort(([x], [y]) => x.localeCompare(y))) hash.update(slot).update(`${s.on}:${s.gain}`).update(files[slot]);
  const ver = hash.digest("hex").slice(0, 8);
  const dir = path.join(genDir, job.fighterId, ver);
  const base = `${genBase}/${job.fighterId}/${ver}`;
  const cellNames = [...new Set([...Object.keys(old.sprite.cells), ...Object.keys(b.cells)])];
  const bundle: GeneratedBundle = {
    ...old, source: b.source,
    sprite: { ...old.sprite, cells: Object.fromEntries(cellNames.map((c) => [c, `${base}/${c}.png`])) },
    sounds: Object.fromEntries(sounds.map(([slot, s]) => [slot, { url: `${base}/sfx/${slot}.mp3`, on: s.on, gain: s.gain }])),
    ...(b.win !== undefined ? { win: b.win } : {}),
  };
  const after = await buildGenerated(bundle);
  const changes = playChanges(await buildGenerated(old), after);
  if (changes.length) throw new Error(`the second pass changed how it plays: ${changes.join("; ")}`);

  fs.mkdirSync(path.join(dir, "sfx"), { recursive: true });
  for (const c of cellNames) {
    if (b.cells[c] !== undefined) fs.writeFileSync(path.join(dir, `${c}.png`), Buffer.from(b.cells[c], "base64"));
    else fs.copyFileSync(path.join(oldDir, `${c}.png`), path.join(dir, `${c}.png`));
  }
  const sheet = fs.existsSync(path.join(oldDir, "sheet.png"));
  if (sheet) fs.copyFileSync(path.join(oldDir, "sheet.png"), path.join(dir, "sheet.png"));
  for (const [slot, f] of Object.entries(files)) fs.writeFileSync(path.join(dir, "sfx", `${slot}.mp3`), f);
  fs.writeFileSync(path.join(dir, "bundle.json"), JSON.stringify(bundle));
  if (b.report !== undefined) fs.writeFileSync(path.join(dir, "polish-report.json"), JSON.stringify(b.report));
  return { bundleUrl: `${base}/bundle.json`, sheetUrl: sheet ? `${base}/sheet.png` : null };
}

const isPng = (b: Buffer): boolean => b.length > 8 && b.readUInt32BE(0) === 0x89504e47;
const isMp3 = (b: Buffer): boolean => b.length > 4 && (b.subarray(0, 3).toString("latin1") === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0));

/** A pass the worker claimed but never finished goes back in line once, then fails. */
export function reclaimStale(now: number): void {
  for (const job of jobs.values()) {
    if (job.status !== "running" || now - job.claimedAt <= (POLISH_JOB_MINUTES + 2) * 60_000) continue;
    events.get(job.id)?.issue("warn", "timeout", `claimed ${Math.round((now - job.claimedAt) / 60_000)} min ago and never finished`);
    if (job.attempts >= 2) setStatus(job, "failed", "", "gave up on this one after two tries");
    else setStatus(job, "queued", "back in line");
  }
}

function restore(): void {
  if (!fs.existsSync(jobsFile)) return;
  let n = 0;
  for (const job of JSON.parse(fs.readFileSync(jobsFile, "utf8")) as PolishJob[]) {
    jobs.set(job.id, job);
    if (!isOpen(job)) continue;
    // a worker still on it outlives the restart; the stale-claim timeout below takes it back if not
    if (job.status === "running") job.claimedAt = Date.now();
    const { event, resumed } = jobEvent(job, null, findCharacter(job.fighterId)?.owner ?? null);
    if (!resumed) event.issue("warn", "restored", "open before a restart that didn't hand its event over: this one starts at the restart");
    n++;
  }
  if (n) console.log(`polish: picked up ${n} second pass(es) from before the restart`);
}

export interface PolishOptions { token: string; dataDir: string; genBase: string }

export function attachPolish(api: express.Router, opts: PolishOptions): void {
  genDir = path.join(opts.dataDir, "gen");
  genBase = opts.genBase;
  jobsFile = path.join(opts.dataDir, "polish-jobs.json");
  jobs.clear(); events.clear();
  restore();
  onCharacterMade((made: CharacterJob) => {
    const entry = findCharacter(made.fighterId);
    if (!entry) throw new Error(`${made.fighterId} was made but isn't in any library`);
    enqueuePolish({ entry, firstPassJobId: made.id, origin: "made", parent: `f-${made.id}` });
  });

  setInterval(() => reclaimStale(Date.now()), 15_000).unref();

  const auth = (req: express.Request, res: express.Response): boolean => {
    if (!requireToken(req, res, opts.token)) return false;
    workerPolled();
    return true;
  };
  const running = (req: express.Request, res: express.Response): PolishJob | null => {
    const job = jobs.get(req.params.id);
    if (!job || job.status !== "running") { res.status(409).json({ error: "job not running" }); return null; }
    return job;
  };

  api.get("/worker/polish/next", (req, res) => {
    if (!auth(req, res)) return;
    const job = nextPolishJob(busyForPolish(), Date.now());
    if (!job) return res.status(204).end();
    const entry = findCharacter(job.fighterId);
    if (!entry || entry.deleted || entry.bundleUrl !== job.baseUrl) {
      setStatus(job, "failed", "", entry && !entry.deleted ? `${job.fighterId} changed before its second pass started` : `${job.fighterId} was deleted before its second pass started`);
      return res.status(204).end();
    }
    job.claimedAt = Date.now(); job.attempts++;
    setStatus(job, "running", "starting");
    const made = job.firstPassJobId ? madeJobOf(job.fighterId) : undefined;
    res.json({
      id: job.id, fighterId: job.fighterId, firstPassJobId: job.firstPassJobId, attempts: job.attempts, bundleUrl: job.baseUrl, drawingUrl: entry.drawingUrl,
      name: entry.name, tagline: entry.tagline, description: entry.description, hint: made?.hint ?? null,
    });
  });
  api.post("/worker/polish/:id/progress", (req, res) => {
    if (!auth(req, res)) return;
    const job = running(req, res);
    if (!job) return;
    setStatus(job, "running", String(req.body?.stage ?? "").slice(0, 80));
    res.status(204).end();
  });
  // { until, retryAt }: the agent's account ran out of usage. Back in line, the attempt undone, and the generator unavailable until then.
  api.post("/worker/polish/:id/release", (req, res) => {
    if (!auth(req, res)) return;
    const job = running(req, res);
    if (!job) return;
    const { until = null, retryAt } = req.body ?? {};
    if ((until !== null && !Number.isFinite(until)) || !Number.isFinite(retryAt)) return res.status(400).json({ error: "until (epoch ms or null) and retryAt (epoch ms) required" });
    job.attempts--;
    workerUnavailable({ until, retryAt });
    events.get(job.id)?.issue("warn", "unavailable", `handed back: the generator's agent is out of usage until ${new Date(retryAt).toISOString()}`);
    setStatus(job, "queued", "waiting in line");
    res.status(204).end();
  });
  api.post("/worker/polish/:id/fail", (req, res) => {
    if (!auth(req, res)) return;
    const job = running(req, res);
    if (!job) return;
    setStatus(job, "failed", "", String(req.body?.error ?? "no reason given").slice(0, 300));
    res.status(204).end();
  });
  api.post("/worker/polish/:id/complete", async (req, res) => {
    if (!auth(req, res)) return;
    const job = running(req, res);
    if (!job) return;
    try {
      const result = await polishCharacter(job, req.body);
      const entry: LibraryEntry = { ...findCharacter(job.fighterId)!, ...result };
      delete entry.polishing;
      upsertCharacter(entry);
      job.result = { bundleUrl: result.bundleUrl };
      const sounds = Object.keys(req.body.sounds);
      events.get(job.id)?.set("made", { sounds, taunt: Object.keys(req.body.cells), report: req.body.report ?? null });
      setStatus(job, "done", "");
      res.status(204).end();
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      setStatus(job, "failed", "", error.slice(0, 300));
      res.status(400).json({ error });
    }
  });
  // ADD SOUNDS: a player asks for the second pass on a character without its sounds, their own or one they saved
  api.post("/characters/:id/sounds", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    const entry = findCharacter(req.params.id);
    const theirs = !!entry && (entry.owner === player.id || savedOf(player.id).some((s) => s.id === entry.id));
    if (!entry || !theirs || entry.deleted || entry.status !== "ready" || !entry.bundleUrl) return res.status(404).json({ error: "not one of your finished characters or one you saved" });
    if (openPolishOf(entry.id)) return res.status(409).json({ error: "it's already getting its sounds" });
    if (hasSounds(entry)) return res.status(409).json({ error: "it already has its sounds" });
    const job = enqueuePolish({ entry, firstPassJobId: madeJobOf(entry.id)?.id ?? null, origin: "asked", parent: (res.locals.event as WideEvent | undefined)?.trace ?? null });
    res.json({ job: { id: job.id } });
  });
  // the generator token's holder queues the second pass on a character that already exists: { fighterId, firstPassJob?, again? }
  api.post("/worker/polish/queue", (req, res) => {
    if (!auth(req, res)) return;
    const fighterId = String(req.body?.fighterId ?? "");
    const entry = findCharacter(fighterId);
    if (!entry || entry.deleted || entry.status !== "ready" || !entry.bundleUrl) return res.status(404).json({ error: "no such finished character" });
    if (openPolishOf(fighterId)) return res.status(409).json({ error: "its second pass is already queued or running" });
    if (!req.body?.again && hasSounds(entry)) return res.status(409).json({ error: "it already has its sounds (send again: true to redo them)" });
    const firstPassJob = typeof req.body?.firstPassJob === "string" ? req.body.firstPassJob : madeJobOf(fighterId)?.id ?? null;
    const job = enqueuePolish({ entry, firstPassJobId: firstPassJob, origin: "backfill", parent: (res.locals.event as WideEvent | undefined)?.trace ?? null });
    res.json({ job });
  });
}
