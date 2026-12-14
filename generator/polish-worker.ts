// The second-pass half of the generator worker: claims a made character's second pass, runs it, posts the polished
// version back. Its own loop and slots beside the character and map loops; the site only hands one out while no
// character is waiting, so this never takes the generator from making characters.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentLimit } from "./limit";
import { GenerationError } from "./character";
import { LIMIT_BACKOFF_MS, type ClaimPause } from "./claim-pause";
import { fetchLive, runPolish, type PolishJobSpec } from "./polish";
import { draining, drainCounts } from "./drain";

export interface PolishWorkerIO {
  site: string;
  api(p: string, init?: RequestInit, patient?: boolean): Promise<Response>;
  post(p: string, body: unknown): Promise<Response>;
  log(tag: string, line: string): void;
  runs: string;
  /** Shared with the character loop: one account, out of usage for both. */
  pause: ClaimPause;
}

const POLISH_CONCURRENCY = Number(process.env.POLISH_CONCURRENCY ?? 2);
const POLL_MS = 5000;
/** generator/live/update.sh leaves this while it waits for a gap to move the worker to a new build: no new second passes till it's gone. */
export const UPDATE_WAITING = path.join(os.homedir(), ".local/state/sketch-generator/update-waiting");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const active = new Set<string>();

async function handle(io: PolishWorkerIO, job: PolishJobSpec): Promise<void> {
  const tag = `${job.fighterId} pass 2`;
  if (active.has(job.id)) { io.log(tag, `claimed ${job.id} again while still on it: carrying on with the one in progress`); return; }
  active.add(job.id);
  const dir = path.join(io.runs, "polish", job.id);
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  const secs = () => Math.round((Date.now() - t0) / 1000);
  io.log(tag, `claimed second pass ${job.id} of ${job.name ?? job.fighterId} (attempt ${job.attempts})`);
  try {
    const live = path.join(dir, "live");
    await fetchLive(io.site, job, live);
    const { payload, report } = await runPolish(job, live, dir, io.runs, {
      progress: async (stage) => { await io.post(`/polish/${job.id}/progress`, { stage }); },
      log: (line) => io.log(tag, line),
    });
    await io.post(`/polish/${job.id}/complete`, payload);
    io.log(tag, `DONE ${report.mode} in ${secs()}s: ${report.sounds.length} sounds, ${report.taunt.length ? "a taunt" : "no taunt"}, agent $${report.costUsd.toFixed(2)}, images $${report.imageCostUsd.toFixed(2)}`);
  } catch (e) {
    fs.writeFileSync(path.join(dir, "error.txt"), e instanceof Error ? e.stack ?? e.message : String(e));
    if (e instanceof AgentLimit) {
      const retryAt = e.until !== null && e.until > Date.now() ? e.until + 60_000 : Date.now() + LIMIT_BACKOFF_MS;
      io.pause.hold(retryAt, Date.now());
      io.log(tag, `OUT OF USAGE after ${secs()}s, back in line; no claims until ${new Date(io.pause.until).toISOString()}: ${e.message}`);
      await io.post(`/polish/${job.id}/release`, { until: e.until, retryAt: io.pause.until }).catch((err) => io.log(tag, `could not hand the job back: ${err.message}`));
      return;
    }
    const msg = e instanceof GenerationError ? e.message : `something broke: ${e instanceof Error ? e.message : String(e)}`;
    io.log(tag, `FAILED after ${secs()}s: ${msg}`);
    await io.post(`/polish/${job.id}/fail`, { error: msg }).catch((err) => io.log(tag, `could not report the failure: ${err.message}`));
  } finally {
    active.delete(job.id);
  }
}

/** The second-pass loop: its own slots, paused with the character loop, and still while the worker waits to update. */
export async function pollPolish(io: PolishWorkerIO): Promise<void> {
  let running = 0;
  drainCounts(() => running);
  for (;;) {
    if (draining || running >= POLISH_CONCURRENCY || !io.pause.open(Date.now()) || fs.existsSync(UPDATE_WAITING)) { await sleep(1000); continue; }
    let job: PolishJobSpec | null = null;
    try {
      const res = await io.api("/polish/next", undefined, false);
      if (res.status === 200) job = await res.json();
      else if (res.status !== 204) io.log("polish", `poll: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    } catch (e) {
      io.log("polish", `poll failed: ${(e as Error).message}`);
    }
    if (!job) { await sleep(POLL_MS); continue; }
    running++;
    const claim = job;
    void handle(io, claim).finally(() => running--);
  }
}
