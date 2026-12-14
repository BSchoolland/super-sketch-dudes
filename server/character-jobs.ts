import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type express from "express";
import type { LibraryEntry, Player } from "../shared/account";
import type { CharStatus } from "../shared/account";
import { buildGenerated } from "../shared/gen/load";
import { SPRITE_CELLS } from "../shared/gen/sprite";
import { CHARACTER_JOB_MINUTES } from "../shared/config";
import { STUDY_VERSION, type CpuStudy } from "../shared/cpu-study";
import { setHeld, upsertCharacter } from "./library";
import { carryEvent, finish } from "./events";
import type { WideEvent } from "../shared/wide";
import { isJudgement, VERDICTS, type Judgements } from "../shared/moderation";
import { attachModeration, BLOCKED_ERROR, blockedError, decide } from "./moderation";
import { claimsBetween, claimsOf, currentBudget, ipKeyOf, loadBudget, restingOf, standing, weekOf, type Allowance, type BudgetJob } from "./budget";
import { dayOf, heldOf } from "./bounties";
import { checkWorker, initWorkerWatch, workerPolled, workerState, workerUnavailable, type Alert } from "./worker-watch";
import type { GeneratorStanding } from "../shared/account";
import { forgetStrokes, storeStrokes } from "./strokes";
import { giftOf, loadBonus } from "./bonus";
import { requireToken } from "./worker-auth";

/**
 * The character job queue. A job is one drawing becoming one fighter; it belongs to a player and
 * lands in their library whatever started it. The character generator
 * worker on Ben's machine polls /worker/jobs/next with GENERATOR_TOKEN; nothing here calls out to it (worker-watch.ts
 * notices when it stops).
 */
export interface CharacterJob extends BudgetJob {
  id: string;
  fighterId: string;
  owner: string;
  playerName: string;
  /** Names of the player's other characters so the agent avoids repeats. */
  drawingPath: string;
  status: "queued" | "running" | "done" | "failed";
  stage: string;
  /** When it moved onto `stage`, ms. */
  stageAt: number;
  error: string | null;
  claimedAt: number;
  attempts: number;
  /** The auto moderator blocked it: it can't be retried for free. */
  blocked: boolean;
  /** Times the player sent it back to the character generator with TRY AGAIN. */
  retries: number;
  origin: LibraryEntry["origin"];
  /** What the player typed about it, if anything: the design pass reads it. */
  hint: { name: string; description: string } | null;
  /** Listed in COMMUNITY once it's done. */
  public: boolean;
  createdAt: number;
  /** The auto moderator's judgements, once both judges have answered. */
  moderation: Judgements | null;
  /** Filled in on completion. */
  result: { name: string; tagline: string; description: string; bundleUrl: string; sheetUrl: string | null } | null;
}

const jobs = new Map<string, CharacterJob>();
const queue: string[] = [];
/** Each job's wide event, from queued to done or failed. A restart starts a new one on the same trace. */
const events = new Map<string, WideEvent>();
let genDir = "", genBase = "", jobsFile = "", strokesDir = "";

/** Every job change is written out, so a restart mid-character picks it back up instead of stranding it. */
function persist(): void {
  if (jobsFile) fs.writeFileSync(jobsFile, JSON.stringify([...jobs.values()]));
}
function restore(): void {
  if (!fs.existsSync(jobsFile)) return;
  const saved = JSON.parse(fs.readFileSync(jobsFile, "utf8")) as CharacterJob[];
  const restored: CharacterJob[] = [];
  for (const job of saved) {
    job.public ??= true;
    job.moderation ??= null;
    // jobs from before the budget: one claim if it was ever claimed, sent on a player's allowance
    job.claims = claimsOf(job);
    job.allowance ??= "player";
    job.ipKey ??= null;
    job.blocked ??= job.error?.startsWith(BLOCKED_ERROR) ?? false;
    job.retries ??= 0;
    job.stageAt ??= Date.now();
    jobs.set(job.id, job);
    if (job.status === "queued") { queue.push(job.id); restored.push(job); }
    // the worker outlives a server restart and is still on it: keep it running; the stale-claim
    // timeout below requeues it if the worker really is gone
    if (job.status === "running") { job.claimedAt = Date.now(); restored.push(job); }
  }
  if (restored.length) console.log(`character jobs: picked up ${restored.length} job(s) from before the restart`);
  for (const job of restored) {
    const { event, resumed } = jobEvent(job, null);
    if (!resumed) event.issue("warn", "restored", "open before a restart that didn't hand its event over: this one starts at the restart");
    upsertCharacter(entryOf(job));
  }
}

export const jobOf = (id: string): CharacterJob | undefined => jobs.get(id);
/** The job that made this character, once it's made. */
export const madeJobOf = (fighterId: string): CharacterJob | undefined => [...jobs.values()].find((j) => j.fighterId === fighterId && j.status === "done");

/** Told of every character the character generator finishes (server/polish.ts queues its second pass). */
const madeListeners: ((job: CharacterJob) => void)[] = [];
export const onCharacterMade = (fn: (job: CharacterJob) => void): void => void madeListeners.push(fn);

/** Why the generator can't take on a second pass now (characters come first, and nothing runs while it rests), or null. */
export function busyForPolish(now = Date.now()): string | null {
  if ([...jobs.values()].some((j) => j.status === "queued")) return "a character is waiting in line";
  const resting = restingOf(jobs.values(), now, workerState(now));
  return resting ? `the generator is resting (${resting.kind})` : null;
}
export const drawingUrlOf = (fighterId: string): string => `${genBase}/drawings/${fighterId}.png`;

export function charStatusOf(job: CharacterJob): CharStatus {
  return job.status === "running" ? "generating" : job.status === "done" ? "ready" : job.status;
}

/** A failed generation the player may send back once, free: not one the moderator blocked. */
const RETRIES = 1;
const retryable = (job: CharacterJob): boolean => job.status === "failed" && !job.blocked && job.retries < RETRIES;

/** What a player reads about a failed character: the moderator's reason is written for them, the rest is our plumbing. */
const playerError = (job: CharacterJob): string | null =>
  job.status !== "failed" || !job.error ? job.error : job.blocked ? job.error : "Something went wrong creating this one. Sorry!";

export function entryOf(job: CharacterJob): LibraryEntry {
  return {
    ...(retryable(job) ? { retryable: true } : {}),
    id: job.fighterId, owner: job.owner, status: charStatusOf(job), stage: job.stage,
    ...(job.status === "queued" || job.status === "running" ? { stageAt: job.stageAt } : {}), error: playerError(job),
    name: job.result?.name ?? null, tagline: job.result?.tagline ?? null, description: job.result?.description ?? null,
    drawingUrl: drawingUrlOf(job.fighterId), bundleUrl: job.result?.bundleUrl ?? null, sheetUrl: job.result?.sheetUrl ?? null,
    createdAt: job.createdAt, origin: job.origin, public: job.public,
  };
}

/** The job's event: new when it's queued (or retried), the same one again after a restart. */
function jobEvent(job: CharacterJob, parent: string | null): { event: WideEvent; resumed: boolean } {
  const c = carryEvent(`generation:${job.id}`, "generation", `f-${job.id}`, parent);
  if (!c.resumed) c.event.set("job", { id: job.id, fighterId: job.fighterId, owner: job.owner, player: job.playerName, origin: job.origin, hint: !!job.hint, allowance: job.allowance, retries: job.retries }).set("timeline", []);
  events.set(job.id, c.event);
  return c;
}

function record(job: CharacterJob): void {
  const e = events.get(job.id);
  if (!e) return;
  const timeline = e.business.timeline as { status: string; stage: string; at: number }[];
  const last = timeline[timeline.length - 1];
  if ((!last || last.status !== job.status || last.stage !== job.stage) && timeline.length < 60) timeline.push({ status: job.status, stage: job.stage, at: Date.now() - e.t0 });
  e.set("attempts", job.attempts);
  if (job.claimedAt) e.set("queuedMs", job.claimedAt - job.createdAt);
  if (job.status === "done") {
    e.set("result", { message: `${job.result?.name ?? "?"} made in ${Math.round((Date.now() - job.createdAt) / 1000)} s`, bundleUrl: job.result?.bundleUrl ?? null });
    finish(e); events.delete(job.id);
  } else if (job.status === "failed") {
    e.issue("error", "failed", job.error ?? "no reason given");
    finish(e); events.delete(job.id);
  }
}

function changed(job: CharacterJob, player?: Player): void {
  upsertCharacter(entryOf(job), player);
  persist();
  record(job);
}

/** How many of one player's characters the character generator works on at once: two, or three while nobody else is waiting. */
const PER_PLAYER = 2, PER_PLAYER_QUIET = 3;

/**
 * The job the character generator should take next, while the budget lets it take any. A player with nothing being made
 * goes first (someone drawing one character isn't stuck behind another player's batch); then whoever has had
 * fewer generations this week (so a backlog left while the character generator rested is taken a player at a time, not one
 * player's pile first); then first come, first served. Nobody gets more than their share of the character generator at once.
 */
function nextFairJob(): CharacterJob | null {
  const now = Date.now();
  if (generatorResting(now)) return null;
  for (let i = queue.length - 1; i >= 0; i--) if (jobs.get(queue[i])?.status !== "queued") queue.splice(i, 1);
  const running = new Map<string, number>(), thisWeek = new Map<string, number>();
  const week = weekOf(currentBudget().weekStartsAt, now);
  for (const job of jobs.values()) {
    if (job.status === "running") running.set(job.owner, (running.get(job.owner) ?? 0) + 1);
    const n = job.claims.filter((t) => t >= week.start && t < week.end).length;
    if (n) thisWeek.set(job.owner, (thisWeek.get(job.owner) ?? 0) + n);
  }
  const waiting = queue.map((id) => jobs.get(id)).filter((j): j is CharacterJob => !!j && j.status === "queued");
  const owners = new Set(waiting.map((j) => j.owner));
  const cap = (owner: string) => ([...owners].some((o) => o !== owner) ? PER_PLAYER : PER_PLAYER_QUIET);
  const allowed = waiting.filter((j) => (running.get(j.owner) ?? 0) < cap(j.owner));
  const busy = (j: CharacterJob): number => (running.get(j.owner) ? 1 : 0);
  // a stable sort: queue order breaks ties
  return allowed.sort((a, b) => busy(a) - busy(b) || (thisWeek.get(a.owner) ?? 0) - (thisWeek.get(b.owner) ?? 0))[0] ?? null;
}

/** Why the character generator isn't taking jobs now (budget.ts restingOf), or null; the map generator rests with it. */
export const generatorResting = (now = Date.now()): GeneratorStanding["resting"] => restingOf(jobs.values(), now, workerState(now));

/** Where a player stands with the generator budget; `ip` is their address (the per-network cap on guests). */
export function standingOf(player: Player, ip: string, now = Date.now()): GeneratorStanding {
  return { ...standing(player, ip, [...jobs.values()], now, workerState(now), heldOf(player.id, now), dayOf(now)), gift: giftOf(player.id) };
}

/**
 * Sends a failed character back to the character generator, once, without using up one of the player's generations. Its claims
 * still count toward the week. A string is why it can't be.
 */
export function retryJob(player: Player | null, fighterId: string, parent: string | null): CharacterJob | string {
  // null: the generator token's holder, sending it back for its owner (a failure that was the site's fault)
  const job = [...jobs.values()].find((j) => j.fighterId === fighterId && (player === null || j.owner === player.id));
  if (!job) return player ? "not one of yours" : "no such character";
  if (job.blocked) return "the moderator blocked this one: it can't be retried";
  if (job.status !== "failed") return "it hasn't failed";
  // the player's free retry is capped; the generator token's holder may send back the site's failures any number of times
  if (player !== null && !retryable(job)) return "it was already retried";
  job.retries++;
  job.attempts = 0;
  job.status = "queued"; job.stage = "waiting in line"; job.stageAt = Date.now(); job.error = null;
  queue.push(job.id);
  jobEvent(job, parent).event.set("retry", job.retries);
  changed(job, player ?? undefined);
  return job;
}

/**
 * Stores the drawing (and its strokes, when the pad sent them) and queues the job; the library gets the entry at once,
 * as "queued". Strokes that can't be kept don't stop the character. `parent` is the trace the job came from: the
 * creator's request.
 */
export function enqueueJob(spec: { fighterId: string; player: Player; ip: string; allowance: Allowance; png: Buffer; strokes?: unknown; origin: LibraryEntry["origin"]; hint?: { name: string; description: string } | null; public: boolean; parent: string | null }): CharacterJob {
  const drawingPath = path.join(genDir, "drawings", `${spec.fighterId}.png`);
  fs.mkdirSync(path.dirname(drawingPath), { recursive: true });
  fs.writeFileSync(drawingPath, spec.png);
  const job: CharacterJob = {
    id: crypto.randomBytes(6).toString("hex"), fighterId: spec.fighterId, owner: spec.player.id, playerName: spec.player.name,
    drawingPath, status: "queued", stage: "waiting in line", stageAt: Date.now(), error: null, claimedAt: 0, attempts: 0, claims: [], allowance: spec.allowance,
    ipKey: spec.allowance === "guest" ? ipKeyOf(spec.ip) : null, blocked: false, retries: 0, origin: spec.origin, hint: spec.hint ?? null, public: spec.public, createdAt: Date.now(), moderation: null, result: null,
  };
  jobs.set(job.id, job);
  queue.push(job.id);
  const event = jobEvent(job, spec.parent).event.set("bytes", spec.png.length);
  if (spec.strokes == null) event.issue("warn", "strokes", "the drawing came without its strokes");
  else {
    try { event.set("strokes", storeStrokes(strokesDir, spec.fighterId, spec.strokes)); }
    catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      console.error(`character jobs: ${spec.fighterId}'s strokes weren't kept: ${why}`);
      event.issue("error", "strokes", `strokes weren't kept: ${why}`);
    }
  }
  changed(job, spec.player);
  return job;
}

/** Writes a finished character's files under /gen/<id>/ (validating the module) and returns what the library shows. */
export async function storeCharacter(fighterId: string, b: any): Promise<NonNullable<CharacterJob["result"]>> {
  for (const k of ["name", "tagline", "description", "source"]) if (typeof b[k] !== "string") throw new Error(`${k} must be a string`);
  if (!b.sprite || typeof b.sprite !== "object") throw new Error("sprite missing");
  if (!b.cells || typeof b.cells !== "object") throw new Error("cells missing");
  for (const c of SPRITE_CELLS) if (typeof b.cells[c] !== "string") throw new Error(`cell ${c} missing`);
  // gen files are served immutable, so every version of a character gets its own URLs (re-imports, retries)
  const ver = crypto.createHash("sha1").update(b.source).update(Object.keys(b.cells).sort().map((c) => b.cells[c]).join("")).digest("hex").slice(0, 8);
  const dir = path.join(genDir, fighterId, ver);
  const base = `${genBase}/${fighterId}/${ver}`;
  fs.mkdirSync(dir, { recursive: true });
  const cells: Record<string, string> = {};
  for (const c of Object.keys(b.cells)) {
    if (!/^[\w-]+$/.test(c)) continue;
    fs.writeFileSync(path.join(dir, `${c}.png`), Buffer.from(b.cells[c], "base64")); cells[c] = `${base}/${c}.png`;
  }
  if (typeof b.sheet === "string") fs.writeFileSync(path.join(dir, "sheet.png"), Buffer.from(b.sheet, "base64"));
  const sprite = { px: Number(b.sprite.px), feetPx: Number(b.sprite.feetPx), heightPx: Number(b.sprite.heightPx), anims: b.sprite.anims && typeof b.sprite.anims === "object" ? b.sprite.anims : {}, cells };
  if (!isStudy(b.cpu)) throw new Error("cpu (the character generator's CPU study) missing");
  const bundle = { id: fighterId, description: b.description, source: b.source, sprite, cpu: b.cpu };
  await buildGenerated(bundle); // the character generator already validated; this is the server refusing to serve a broken one
  fs.writeFileSync(path.join(dir, "bundle.json"), JSON.stringify(bundle));
  if (b.report !== undefined) fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(b.report));
  return {
    name: b.name.slice(0, 28), tagline: b.tagline.slice(0, 120), description: b.description.slice(0, 600),
    bundleUrl: `${base}/bundle.json`, sheetUrl: typeof b.sheet === "string" ? `${base}/sheet.png` : null,
  };
}

/** The character generator's CPU study, as far as the server checks one: the version the game reads. */
function isStudy(cpu: unknown): cpu is CpuStudy {
  return !!cpu && typeof cpu === "object" && (cpu as CpuStudy).version === STUDY_VERSION && typeof (cpu as CpuStudy).base === "object";
}

/** A new version of a stored character with its module (and the CPU study of it), its CPU study alone, or its
 * cells (and the idle height they were cut at) replaced; everything else comes along, under a new URL. */
export async function reviseCharacter(entry: LibraryEntry, change: { source?: string; cpu?: unknown; cells?: Record<string, string>; heightPx?: number; sheet?: string }): Promise<{ bundleUrl: string; sheetUrl: string | null }> {
  if (change.source !== undefined && change.cpu === undefined) throw new Error("a new source needs the CPU study of it (cpu)");
  if (change.cpu !== undefined && !isStudy(change.cpu)) throw new Error(`cpu is not a v${STUDY_VERSION} CPU study`);
  if (!entry.bundleUrl) throw new Error(`${entry.id} has no bundle`);
  const oldVer = path.basename(path.dirname(entry.bundleUrl));
  const oldDir = path.join(genDir, entry.id, oldVer);
  const old = JSON.parse(fs.readFileSync(path.join(oldDir, "bundle.json"), "utf8"));
  if (change.cells) for (const c of Object.keys(old.sprite.cells)) if (typeof change.cells[c] !== "string") throw new Error(`cell ${c} missing`);
  const source = change.source ?? old.source;
  const hash = crypto.createHash("sha1").update(source).update(oldVer);
  if (change.cells) hash.update(Object.keys(change.cells).sort().map((c) => change.cells![c]).join(""));
  if (change.cpu) hash.update(JSON.stringify(change.cpu));
  const ver = hash.digest("hex").slice(0, 8);
  const dir = path.join(genDir, entry.id, ver);
  const base = `${genBase}/${entry.id}/${ver}`;
  fs.mkdirSync(dir, { recursive: true });
  const cells: Record<string, string> = {};
  for (const c of Object.keys(old.sprite.cells)) {
    if (change.cells) fs.writeFileSync(path.join(dir, `${c}.png`), Buffer.from(change.cells[c], "base64"));
    else fs.copyFileSync(path.join(oldDir, `${c}.png`), path.join(dir, `${c}.png`));
    cells[c] = `${base}/${c}.png`;
  }
  // new cells come with their own sheet or none: the old sheet shows the cells they replace
  const sheet = change.cells ? typeof change.sheet === "string" : fs.existsSync(path.join(oldDir, "sheet.png"));
  if (change.cells && sheet) fs.writeFileSync(path.join(dir, "sheet.png"), Buffer.from(change.sheet!, "base64"));
  else if (sheet) fs.copyFileSync(path.join(oldDir, "sheet.png"), path.join(dir, "sheet.png"));
  const heightPx = change.heightPx ?? old.sprite.heightPx;
  const bundle = { ...old, source, sprite: { ...old.sprite, heightPx, cells }, cpu: change.cpu ?? old.cpu };
  await buildGenerated(bundle);
  fs.writeFileSync(path.join(dir, "bundle.json"), JSON.stringify(bundle));
  return { bundleUrl: `${base}/bundle.json`, sheetUrl: sheet ? `${base}/sheet.png` : null };
}

/** Characters the character generator has finished, for the count players see. */
export function charactersMade(): number {
  let n = 0;
  for (const job of jobs.values()) if (job.status === "done") n++;
  return n;
}

/** A renamed player's jobs still to finish carry the new name. */
export function renameJobsOf(player: Player): void {
  let renamed = false;
  for (const job of jobs.values()) {
    if (job.owner !== player.id || (job.status !== "queued" && job.status !== "running")) continue;
    job.playerName = player.name;
    renamed = true;
  }
  if (renamed) persist();
}

/** A guest signing in: their jobs, finished or not, are `to`'s; one still to finish lands in `to`'s library. */
export function moveJobs(from: string, to: Player): void {
  let moved = false;
  for (const job of jobs.values()) {
    if (job.owner !== from) continue;
    job.owner = to.id;
    if (job.status === "queued" || job.status === "running") job.playerName = to.name;
    moved = true;
  }
  if (moved) persist();
}

/** Whether the character generator still has work of this owner's queued or running. */
export const hasOpenJobs = (owner: string): boolean => [...jobs.values()].some((j) => j.owner === owner && (j.status === "queued" || j.status === "running"));

/** Deletes an owner's jobs and these characters' drawings, strokes and made files. */
export function forgetGenerated(owner: string, fighterIds: string[]): void {
  if (hasOpenJobs(owner)) throw new Error(`${owner} still has character jobs open`);
  for (const [id, job] of jobs) if (job.owner === owner) { jobs.delete(id); fs.rmSync(job.drawingPath, { force: true }); forgetStrokes(strokesDir, job.fighterId); }
  for (const f of fighterIds) {
    if (!/^gen-[\w-]+$/.test(f)) throw new Error(`not a generated fighter id: ${f}`);
    fs.rmSync(path.join(genDir, f), { recursive: true, force: true });
    fs.rmSync(path.join(genDir, "drawings", `${f}.png`), { force: true });
    forgetStrokes(strokesDir, f);
  }
  persist();
}

export function newFighterId(prefix: string): string {
  return `gen-${prefix}-${crypto.randomBytes(3).toString("hex")}`;
}

/** `alert`: where an outage of the worker is reported (worker-watch.ts), or null for nowhere. */
export interface CharacterJobOptions { token: string; dataDir: string; genBase: string; alert: Alert | null }

export function attachCharacterJobs(api: express.Router, opts: CharacterJobOptions): void {
  genDir = path.join(opts.dataDir, "gen");
  genBase = opts.genBase;
  fs.mkdirSync(genDir, { recursive: true });
  jobsFile = path.join(opts.dataDir, "character-jobs.json");
  strokesDir = path.join(opts.dataDir, "strokes");
  attachModeration(opts.dataDir);
  loadBudget(opts.dataDir);
  loadBonus(opts.dataDir);
  restore();
  initWorkerWatch(opts.dataDir, opts.alert, Date.now());
  setInterval(() => checkWorker(Date.now(), [...jobs.values()].filter((j) => j.status === "queued").length), 15_000).unref();

  const setStatus = (job: CharacterJob, status: CharacterJob["status"], stage: string, error: string | null = null): void => {
    if (stage !== job.stage) job.stageAt = Date.now();
    job.status = status; job.stage = stage; job.error = error;
    changed(job);
  };

  // a job the character generator claimed but never finished goes back on the queue once
  setInterval(() => {
    for (const job of jobs.values()) {
      if (job.status === "running" && Date.now() - job.claimedAt > (CHARACTER_JOB_MINUTES + 2) * 60_000) {
        events.get(job.id)?.issue("warn", "timeout", `claimed ${Math.round((Date.now() - job.claimedAt) / 60_000)} min ago and never finished`);
        if (job.attempts >= 2) setStatus(job, "failed", "", "gave up on this one after two tries");
        else { queue.push(job.id); setStatus(job, "queued", "back in line"); }
      }
    }
  }, 15_000).unref();

  const workerAuth = (req: express.Request, res: express.Response): boolean => {
    if (!requireToken(req, res, opts.token, true)) return false;
    workerPolled();
    return true;
  };
  api.get("/worker/jobs/next", (req, res) => {
    if (!workerAuth(req, res)) return;
    const job = nextFairJob();
    if (job) {
      queue.splice(queue.indexOf(job.id), 1);
      job.claimedAt = Date.now(); job.attempts++;
      job.claims.push(job.claimedAt);
      const week = weekOf(currentBudget().weekStartsAt, job.claimedAt);
      events.get(job.id)?.set("budget", { week: claimsBetween(jobs.values(), week.start, week.end), perWeek: currentBudget().perWeek, claims: job.claims.length });
      setStatus(job, "running", "reading the drawing");
      return res.json({ id: job.id, fighterId: job.fighterId, playerName: job.playerName, attempts: job.attempts, hint: job.hint, moderated: !!job.moderation });
    }
    res.status(204).end();
  });
  api.get("/worker/jobs/:id/drawing.png", (req, res) => {
    if (!workerAuth(req, res)) return;
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).end();
    res.sendFile(job.drawingPath);
  });
  api.post("/worker/jobs/:id/progress", (req, res) => {
    if (!workerAuth(req, res)) return;
    const job = jobs.get(req.params.id);
    if (!job || job.status !== "running") return res.status(409).json({ error: "job not running" });
    setStatus(job, "running", String(req.body?.stage ?? "").slice(0, 80));
    res.status(204).end();
  });
  // { harsh, lenient } -> { blocked }; a blocked job is failed here, with the reason the player sees
  api.post("/worker/jobs/:id/moderation", (req, res) => {
    if (!workerAuth(req, res)) return;
    const job = jobs.get(req.params.id);
    if (!job || job.status !== "running") return res.status(409).json({ error: "job not running" });
    if (job.moderation) return res.status(409).json({ error: "already moderated" });
    const { harsh, lenient } = req.body ?? {};
    if (!isJudgement(harsh, VERDICTS) || !isJudgement(lenient, VERDICTS)) return res.status(400).json({ error: "harsh and lenient judgements required" });
    job.moderation = { harsh, lenient };
    const d = decide(job.owner, { fighterId: job.fighterId }, job.moderation);
    events.get(job.id)?.set("moderation", { harsh: harsh.verdict, lenient: lenient.verdict, blocked: d.blocked, held: d.held, reputation: [d.before, d.after] });
    if (d.held) setHeld(job.fighterId, true);
    if (d.blocked) { job.blocked = true; setStatus(job, "failed", "", blockedError(d.flags)); }
    else changed(job);
    res.json({ blocked: d.blocked, held: d.held, before: d.before, after: d.after });
  });
  // { until: epoch ms | null, retryAt: epoch ms }: the worker's agent ran out of usage. The job goes back to the
  // front of the line as if never claimed (no claim, no attempt, the player's retry untouched), and the character generator is
  // unavailable until the worker claims again.
  api.post("/worker/jobs/:id/release", (req, res) => {
    if (!workerAuth(req, res)) return;
    const job = jobs.get(req.params.id);
    if (!job || job.status !== "running") return res.status(409).json({ error: "job not running" });
    const { until = null, retryAt } = req.body ?? {};
    if ((until !== null && !Number.isFinite(until)) || !Number.isFinite(retryAt)) return res.status(400).json({ error: "until (epoch ms or null) and retryAt (epoch ms) required" });
    job.claims.pop();
    job.attempts--;
    queue.unshift(job.id);
    workerUnavailable({ until, retryAt });
    events.get(job.id)?.issue("warn", "unavailable", `handed back: the generator agent is out of usage until ${new Date(retryAt).toISOString()}`);
    setStatus(job, "queued", "waiting in line");
    res.status(204).end();
  });
  api.post("/worker/jobs/:id/fail", (req, res) => {
    if (!workerAuth(req, res)) return;
    const job = jobs.get(req.params.id);
    if (!job || job.status !== "running") return res.status(409).json({ error: "job not running" });
    setStatus(job, "failed", "", String(req.body?.error ?? "couldn't be made").slice(0, 300));
    res.status(204).end();
  });
  api.post("/worker/jobs/:id/complete", async (req, res) => {
    if (!workerAuth(req, res)) return;
    const job = jobs.get(req.params.id);
    if (!job || job.status !== "running") return res.status(409).json({ error: "job not running" });
    try {
      job.result = await storeCharacter(job.fighterId, req.body ?? {});
      setStatus(job, "done", "");
      res.status(204).end();
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      setStatus(job, "failed", "", error.slice(0, 300));
      res.status(400).json({ error });
      return;
    }
    for (const made of madeListeners) {
      try { made(job); } catch (e) { console.error(`character jobs: after ${job.fighterId} was made: ${e instanceof Error ? e.stack : String(e)}`); }
    }
  });
  api.get("/worker/health", (req, res) => { if (!workerAuth(req, res)) return; res.json({ ok: true, queued: queue.length, jobs: jobs.size }); });
}
