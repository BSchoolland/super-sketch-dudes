import fs from "node:fs";
import path from "node:path";

/**
 * Whether the generator worker is there. It runs on Ben's machine and polls for jobs, names and maps every few seconds;
 * nothing here can reach it, so its polls are its heartbeat. Quiet for OFFLINE_MS, the character generator is offline: players are
 * told so (budget.ts restingOf), and the alert says so once, then once more when the worker has polled for SETTLE_MS
 * without going quiet again (a flap inside that is the same outage).
 *
 * <dataDir>/worker-outage.json holds an outage that was alerted, so a restart during one neither alerts again nor
 * forgets when it began. A server that starts without one gives the worker OFFLINE_MS to show up.
 *
 * A worker that's there may still be unable to work: its agent's account out of usage. It says so when it hands a job
 * back (POST /worker/jobs/:id/release), with when the account resets (`until`, null when it didn't say) and when it
 * will claim again (`retryAt`); <dataDir>/worker-unavailable.json keeps that across a restart.
 */
export const OFFLINE_MS = 5 * 60_000;
export const SETTLE_MS = 2 * 60_000;

/** Posts a message where Ben will see it. */
export type Alert = (text: string) => Promise<void>;

export interface Watch {
  lastPoll: number;
  /** An alerted outage: the last poll before it, and the first poll since (null while it's still quiet). */
  down: { since: number; backAt: number | null } | null;
}

const ctTime = (t: number): string => `${new Date(t).toLocaleTimeString("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" })} CT`;
const lasted = (ms: number): string => {
  const min = Math.max(1, Math.round(ms / 60_000));
  return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ""}`;
};
const drawings = (n: number): string => (n ? `${n} drawing${n === 1 ? "" : "s"} waiting.` : "No drawings waiting.");

export function polled(w: Watch, now: number): Watch {
  return { lastPoll: now, down: w.down && { since: w.down.since, backAt: w.down.backAt ?? now } };
}

/** Where the watch is at `now`, and what to tell Ben about it, if anything. `waiting`: drawings queued for the character generator. */
export function watchStep(w: Watch, now: number, waiting: number): { watch: Watch; say: string | null } {
  const quiet = now - w.lastPoll >= OFFLINE_MS;
  if (!w.down) {
    if (!quiet) return { watch: w, say: null };
    return { watch: { ...w, down: { since: w.lastPoll, backAt: null } }, say: `⚠️ Generator worker offline: no poll for ${OFFLINE_MS / 60_000} min (since ${ctTime(w.lastPoll)}). ${drawings(waiting)}` };
  }
  if (quiet) return { watch: w.down.backAt === null ? w : { ...w, down: { since: w.down.since, backAt: null } }, say: null };
  if (w.down.backAt === null || now - w.down.backAt < SETTLE_MS) return { watch: w, say: null };
  return { watch: { ...w, down: null }, say: `✅ Generator worker back after ${lasted(w.down.backAt - w.down.since)}. ${drawings(waiting)}` };
}

/** The worker hasn't polled since then; null while it's there. */
export const offlineAt = (w: Watch, now: number): number | null => (now - w.lastPoll >= OFFLINE_MS ? w.lastPoll : null);

export const webhookAlert = (url: string): Alert => async (content) => {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content }) });
  if (!res.ok) throw new Error(`generator alert webhook: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
};

/** Whether the worker is there (`offline`: since when it hasn't polled) and able to work. */
export interface WorkerState { offline: number | null; unavailable: Unavailable | null }
export interface Unavailable { until: number | null; retryAt: number }

let watch: Watch = { lastPoll: 0, down: null };
let unavailable: Unavailable | null = null;
let file = "", unavailableFile = "";
let alert: Alert | null = null;

/** `alert` null: no alerts (no webhook configured), though players are still told. */
export function initWorkerWatch(dataDir: string, send: Alert | null, now: number): void {
  file = path.join(dataDir, "worker-outage.json");
  alert = send;
  const down = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as { since: number }) : null;
  if (down && !Number.isFinite(down.since)) throw new Error(`${file}: since must be epoch ms`);
  watch = down ? { lastPoll: down.since, down: { since: down.since, backAt: null } } : { lastPoll: now, down: null };
  unavailableFile = path.join(dataDir, "worker-unavailable.json");
  unavailable = fs.existsSync(unavailableFile) ? (JSON.parse(fs.readFileSync(unavailableFile, "utf8")) as Unavailable) : null;
  if (unavailable && !Number.isFinite(unavailable.retryAt)) throw new Error(`${unavailableFile}: retryAt must be epoch ms`);
}

export function workerUnavailable(u: Unavailable): void {
  unavailable = u;
  fs.writeFileSync(unavailableFile, JSON.stringify(u));
}

export function workerPolled(now = Date.now()): void {
  watch = polled(watch, now);
}

export const workerOfflineSince = (now = Date.now()): number | null => offlineAt(watch, now);
export const workerState = (now = Date.now()): WorkerState => ({ offline: offlineAt(watch, now), unavailable });
export const lastWorkerPoll = (): number => watch.lastPoll;

/** Moves the watch on to `now`, alerting on an outage starting or ending. */
export function checkWorker(now: number, waiting: number): void {
  const step = watchStep(watch, now, waiting);
  if (!step.watch.down !== !watch.down) {
    if (step.watch.down) fs.writeFileSync(file, JSON.stringify({ since: step.watch.down.since }));
    else fs.rmSync(file);
  }
  watch = step.watch;
  if (step.say === null) return;
  console.log(`worker watch: ${step.say}`);
  alert?.(step.say).catch((e) => console.error(`worker watch: the alert didn't go out: ${e instanceof Error ? e.message : String(e)}`));
}
